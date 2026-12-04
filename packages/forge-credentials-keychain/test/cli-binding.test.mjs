import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { prepareCliBinding } from '../src/cli-binding.mjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'forge-cli-binding-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, 'profiles', 'web');
  const enterprise = join(dir, 'node_modules', '@heluo', 'forge-enterprise');
  const entry = join(enterprise, 'node_modules', '@heluo', 'forge-credentials-keychain', 'src', 'index.mjs');
  mkdirSync(dirname(entry), { recursive: true });
  const bundles = ['@deepseek-ai/dsh-base', '@heluo/forge-enterprise'];
  const patchPath = join(dir, 'cordis.patch.yml');
  const releaseRecord = '{"schema":1}';
  const target = join(dir, '.heluo-iam-cli-target.json');
  const receipt = join(dir, '.heluo-iam-cli-binding.json');
  writeFileSync(entry, '');
  writeFileSync(patchPath, '# defaults describe !!js expressions\n[]\n');
  writeFileSync(join(dir, 'cordis.yml'), '# generated DSH root\n[]\n');
  writeFileSync(join(enterprise, 'cordis.patch.yml'), '[]\n');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ dsh: { profile: { bundles } } }));
  writeFileSync(join(dir, '.heluo-enterprise-install.json'), releaseRecord);
  const registration = { schema: 1, session: 'web', profileDir: dir, installId: 'fixture-install', installRecordSha256: hash(releaseRecord) };
  writeFileSync(target, JSON.stringify(registration));
  const profile = { name: 'web', dir, home, patchPath, overlays: [], startedBundles: bundles };
  const binding = { directory: join(home, 'store'), service: 'fixture-service', accountPrefix: 'fixture-prefix' };
  return { home, profile, entry, receipt, target, registration, binding };
}

test('managed Host receipt captures the mounted namespace and tracks missing and present inputs', (t) => {
  const f = fixture(t);
  const prepare = () => prepareCliBinding(f.profile, { entry: f.entry, desktop: false, bootTime: Date.now() + 1000 });
  const publish = prepare();
  assert.equal(existsSync(f.receipt), false);
  assert.equal(publish(f.binding), true);
  const actual = JSON.parse(readFileSync(f.receipt, 'utf8'));
  assert.equal(actual.installId, f.registration.installId);
  assert.equal(actual.directory, f.binding.directory);
  assert.equal(actual.service, f.binding.service);
  assert.equal(actual.accountPrefix, f.binding.accountPrefix);
  assert.equal(actual.inputs[f.profile.patchPath], hash('# defaults describe !!js expressions\n[]\n'));
  assert.equal(actual.inputs[join(f.home, 'cordis.patch.yml')], null);

  const next = prepare();
  assert.equal(existsSync(f.receipt), false);
  assert.equal(next({ ...f.binding, accountPrefix: 'next-prefix' }), true);
  const updated = JSON.parse(readFileSync(f.receipt, 'utf8'));
  assert.equal(updated.accountPrefix, 'next-prefix');
  assert.notEqual(updated.bindingId, actual.bindingId);
});

test('overlays and stale files revoke the offline binding without selecting a different store', (t) => {
  const f = fixture(t);
  const options = { entry: f.entry, desktop: false, bootTime: Date.now() + 1000 };
  assert.equal(prepareCliBinding(f.profile, options)(f.binding), true);
  assert.equal(prepareCliBinding({ ...f.profile, overlays: [{}] }, options), null);
  assert.equal(existsSync(f.receipt), false);
  const publish = prepareCliBinding(f.profile, options);
  writeFileSync(f.profile.patchPath, '# edited after startup\n[]\n');
  assert.equal(publish(f.binding), false);
  assert.equal(existsSync(f.receipt), false);
  const restart = prepareCliBinding(f.profile, options);
  writeFileSync(f.target, JSON.stringify({ ...f.registration, installId: 'replaced-install' }));
  assert.equal(restart(f.binding), false);
  assert.equal(existsSync(f.receipt), false);
  writeFileSync(f.profile.patchPath, 'config: !!js function () {}\n');
  assert.equal(prepareCliBinding(f.profile, options), null);
});

test('a config changed between DSH reading it and credential activation cannot authorize offline reads', (t) => {
  const f = fixture(t);
  const bootTime = Date.now() - 1000;
  assert.equal(prepareCliBinding(f.profile, { entry: f.entry, desktop: false, bootTime }), null);
  assert.equal(existsSync(f.receipt), false);
  assert.equal(prepareCliBinding(f.profile, { entry: f.entry, desktop: false, bootTime: Date.now() + 1000 })(f.binding), true);
});
