import test from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliSessionForProfile, prepareCliBinding, withCliManagement } from '../src/cli-binding.mjs';
import { prepareCliStore } from '../src/cli-store-binding.mjs';
import { apply, createMemoryBackend, setManagedIamClientSecret } from '../src/index.mjs';

function fixture(t, name = 'heluo-desktop') {
  const home = mkdtempSync(join(tmpdir(), 'forge-cli-binding-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'profiles', name);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, '.heluo-iam-cli-target.json');
  const activation = join(dir, '.heluo-iam-cli-binding.json');
  function receiptPath() {
    const { bindingId } = JSON.parse(readFileSync(activation, 'utf8'));
    return join(dir, `.heluo-iam-cli-binding-${bindingId}.json`);
  }
  const hasReceipt = () => existsSync(activation) && existsSync(receiptPath());
  const registration = { schema: 2, session: name === 'web' ? 'web' : 'desktop', installId: 'fixture-install' };
  writeFileSync(target, JSON.stringify(registration));
  const profile = { name, dir, home };
  const binding = {
    directory: join(home, 'store'),
    service: 'fixture-service',
    accountPrefix: 'fixture-prefix',
  };
  binding.store = prepareCliStore(binding.directory);
  return { home, profile, hasReceipt, receiptPath, target, activation, registration, binding };
}

function hostContext(profile) {
  const services = new Map([['profileContext', profile]]);
  const warnings = [];
  const ctx = {
    get: (key) => services.get(key),
    provide(key, value) { services.set(key, value); return () => services.delete(key); },
    effect: (publish) => publish(),
    logger: { warn: (message) => warnings.push(message) },
  };
  return { services, ctx, warnings };
}

test('prepareCliBinding publishes store-location receipt and cleans up superseded receipts', (t) => {
  const f = fixture(t);
  const publish = prepareCliBinding(f.profile);
  assert.equal(typeof publish, 'function');
  assert.equal(f.hasReceipt(), false);
  assert.equal(publish(f.binding), true);
  assert.equal(f.hasReceipt(), true);
  const firstPath = f.receiptPath();
  const actual = JSON.parse(readFileSync(firstPath, 'utf8'));
  assert.equal(actual.installId, f.registration.installId);
  assert.equal(actual.directory, f.binding.directory);
  assert.deepEqual(actual.dataDirectory, f.binding.store.dataDirectory);
  assert.deepEqual(actual.keyDirectory, f.binding.store.keyDirectory);
  assert.equal(actual.service, f.binding.service);
  assert.equal(actual.accountPrefix, f.binding.accountPrefix);
  assert.deepEqual(actual.inputs, {});

  const next = prepareCliBinding(f.profile);
  assert.equal(existsSync(firstPath), false);
  assert.equal(next({ ...f.binding, accountPrefix: 'next-prefix' }), true);
  const updated = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
  assert.equal(updated.accountPrefix, 'next-prefix');
  assert.notEqual(updated.bindingId, actual.bindingId);
});

test('prepareCliBinding still publishes when target marker or config files are absent or modified', (t) => {
  const f = fixture(t);
  rmSync(f.target);
  writeFileSync(join(f.profile.dir, 'cordis.patch.yml'), '# modified at runtime\n[]\n');
  const publish = prepareCliBinding(f.profile);
  assert.equal(typeof publish, 'function');
  assert.equal(publish(f.binding), true);
  const actual = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
  assert.equal(actual.installId, '');
  assert.equal(actual.directory, f.binding.directory);
});

test('prepareCliBinding returns null for non-managed profiles', (t) => {
  const f = fixture(t, 'custom-profile');
  assert.equal(prepareCliBinding(f.profile), null);
  assert.equal(prepareCliBinding(undefined), null);
  // 桌面壳是唯一登录形态（issue #1192）：退役的 web profile 不再发布命令行绑定，也不再有受管凭据目录。
  const web = fixture(t, 'web');
  assert.equal(cliSessionForProfile(web.profile), null);
  assert.equal(prepareCliBinding(web.profile), null);
});

test('apply publishes store receipt immediately for built-in backend and never blocks startup on activation error', async (t) => {
  const f = fixture(t);
  const { services, ctx } = hostContext(f.profile);
  const close = apply(ctx, { storeDirectory: f.binding.directory, service: f.binding.service, accountPrefix: f.binding.accountPrefix });
  try {
    assert.ok(services.has('credentials'));
    assert.equal(f.hasReceipt(), true);
    const receipt = JSON.parse(readFileSync(f.receiptPath(), 'utf8'));
    assert.equal(receipt.service, f.binding.service);
    assert.equal(receipt.accountPrefix, f.binding.accountPrefix);
  } finally {
    await close();
  }

  // Simulate an unwritable activation file: Host credentials must still mount cleanly.
  const originalRename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (...args) => {
    if (args[1] === f.activation) {
      throw Object.assign(new Error('fixture rename unavailable'), { code: 'EACCES' });
    }
    return originalRename(...args);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const { services: s2, ctx: ctx2, warnings } = hostContext(f.profile);
  const close2 = apply(ctx2, { backend: createMemoryBackend(), allowEphemeral: true });
  try {
    assert.ok(s2.has('credentials'));
    assert.ok(warnings.some((message) => message.includes('activation-unavailable')));
  } finally {
    await close2();
  }
});

test('withCliManagement validates management payload shape without static file-hash checks', async (t) => {
  const f = fixture(t);
  const options = { directory: f.binding.store.dataDirectory.path, service: f.binding.service, accountPrefix: f.binding.accountPrefix };
  const scope = { issuer: 'https://iam.corp.example', clientId: 'fixture', method: 'client_secret_basic', ref: 'oidc' };

  await assert.rejects(withCliManagement('not-json', options, async () => {}), { code: 'IAM_CLI_BINDING_MISMATCH' });
  await assert.rejects(withCliManagement(JSON.stringify({ session: 'unknown' }), options, async () => {}), { code: 'IAM_CLI_BINDING_MISMATCH' });
  await assert.rejects(withCliManagement(JSON.stringify({ session: 'web' }), options, async () => {}), { code: 'IAM_CLI_BINDING_MISMATCH' });

  const validContext = JSON.stringify({ session: 'desktop', bindingId: '' });
  await setManagedIamClientSecret(scope, 'synthetic-value', options, validContext);
});
