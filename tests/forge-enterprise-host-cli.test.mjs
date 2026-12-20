import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { cliLayout } from '../scripts/lib/cli-registration.mjs';
import { INSTALL_RECORD_FILE } from '../scripts/init-enterprise-plugin.mjs';

import {
  base, options, runtimePatch, setup,
} from './support/forge-enterprise-host-suite.mjs';

async function verifyNativeDesktopIdentity(fixture, dir, registration, receipt) {
  const env = { ...fixture.env, LOCALAPPDATA: join(fixture.root, 'local-app-data') };
  delete env.HELUO_IAM_DESKTOP;
  delete env.HELUO_FORGE_STORE_DIRECTORY;
  const layout = cliLayout(env, env.HOME);
  mkdirSync(layout.bin, { recursive: true });
  mkdirSync(layout.root, { recursive: true });
  writeFileSync(join(layout.root, 'desktop.json'), registration);
  const build = spawnSync('go', ['build', '-trimpath', '-o', layout.commandPath, '.'], {
    cwd: fileURLToPath(new URL('../services/forge-cli-launcher', import.meta.url)),
    env: { ...process.env, CGO_ENABLED: '0' }, encoding: 'utf8', timeout: 60_000,
  });
  assert.ifError(build.error);
  assert.equal(build.status, 0, build.stderr);

  const modules = join(dir, 'node_modules', base, 'node_modules', '@heluo');
  const { createCredentialStore, createKeychainProvider } = await import(pathToFileURL(join(modules, 'forge-core-credentials-keychain', 'src', 'index.mjs')));
  const { DESKTOP_GRANT_KEY } = await import(pathToFileURL(join(modules, 'forge-core-iam', 'src', 'store.mjs')));
  const { directory, service, accountPrefix } = JSON.parse(readFileSync(receipt));
  const credentials = createKeychainProvider(createCredentialStore({ directory }), { service, accountPrefix });
  const subject = 'synthetic-desktop-user';
  const issuer = 'https://iam.corp.example';
  try {
    await credentials.modifyRecord(DESKTOP_GRANT_KEY, () => ({ kind: 'grant', payload: {
      version: 1, sessionInstanceId: Buffer.alloc(32, 7).toString('base64url'),
      issuer, subject, clientId: 'fixture', scope: 'openid',
      accessToken: 'synthetic-access', refreshToken: 'synthetic-refresh',
      obtainedAt: new Date().toISOString(), accessExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    } }));
  } finally {
    await credentials.close();
  }
  const whoami = (args, cliEnv) => {
    const result = spawnSync(layout.commandPath, [...args, 'auth', 'whoami', '--json'], {
      env: cliEnv, cwd: fixture.root, encoding: 'utf8', timeout: 10_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    const session = JSON.parse(result.stdout);
    assert.equal(session.status, 'ready');
    assert.equal(session.signedIn, true);
    assert.deepEqual(session.principal, { issuer, subject });
  };
  // The launcher serves the desktop session only: it needs no selector, and the
  // option that used to name it is refused as a usage error before anything starts.
  whoami([], env);
  whoami([], { ...env, HELUO_IAM_DESKTOP: '1', HELUO_FORGE_STORE_DIRECTORY: directory });
  const refused = spawnSync(layout.commandPath, ['--session', 'desktop', 'auth', 'whoami', '--json'], {
    env, cwd: fixture.root, encoding: 'utf8', timeout: 10_000,
  });
  assert.ifError(refused.error);
  assert.equal(refused.status, 64);
  assert.equal(refused.stdout, '');
}

for (const { name, profile, overlay, installed = [], allowTelemetry = false, disabledIam = false, obstruct = false, busy = false, bound, verifyLocation = false } of [
  { name: 'Web before sign-in', profile: 'web', bound: true, verifyLocation: process.platform !== 'win32' },
  { name: 'Web with IAM disabled', profile: 'web', disabledIam: true, bound: false },
  { name: 'managed desktop', profile: 'heluo-desktop', overlay: 'foundation', bound: true },
  { name: 'managed desktop with optional extension bundles and runtime home writes', profile: 'heluo-desktop', overlay: 'foundation', installed: ['forge-engineering-bundle', 'forge-plugin-experts'], allowTelemetry: true, bound: true },
  { name: 'desktop with an unrelated overlay', profile: 'heluo-desktop', overlay: 'other', bound: false },
  { name: 'Web with an unusable generation path and custom store', profile: 'web', obstruct: true, bound: false, verifyLocation: process.platform !== 'win32' },
  { name: 'Web retries after a busy first activation', profile: 'web', busy: true, bound: true },
]) {
  test(`real Host CLI binding: ${name}`, options, async (t) => {
    const fixture = setup(t, { managed: true, installed, profile, disabledIam });
    const dir = realpathSync(fixture.dir);
    if (allowTelemetry) {
      delete fixture.env.DSH_TELEMETRY_MODE;
      writeFileSync(join(dir, 'anonymous.mjs'), 'export function apply() {}\n');
      appendFileSync(join(dir, 'cordis.patch.yml'), [
        '- insert:',
        '    - name: ./anonymous.mjs',
        '    - id: fixture-group',
        '      name: cordis:group',
        '      group: true',
        '      config:',
        '        - name: ./anonymous.mjs',
        '',
      ].join('\n'));
    }
    const desktop = profile === 'heluo-desktop';
    const installId = 'synthetic-host-install';
    fixture.env.HELUO_IAM_DESKTOP = desktop ? '1' : '0';
    const marker = join(dir, '.heluo-iam-cli-target.json');
    const activation = join(dir, '.heluo-iam-cli-binding.json');
    const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
    const { dev, ino } = lstatSync(dirname(dirname(dir)), { bigint: true });
    const registration = JSON.stringify({
      schema: 2, session: desktop ? 'desktop' : 'web', profileDir: dir, installId,
      profileRootIdentity: `${BigInt.asUintN(64, dev)}:${BigInt.asUintN(64, ino)}`,
      installRecordSha256: hash(join(dir, INSTALL_RECORD_FILE)),
      node: process.execPath,
      entrySha256: hash(join(dir, 'node_modules', base, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs')),
    });
    writeFileSync(marker, registration);
    if (obstruct) mkdirSync(activation);
    if (busy) {
      const lock = join(dir, '.heluo-iam-cli-write.lock');
      mkdirSync(lock);
      writeFileSync(join(lock, `${process.pid}-abcdef`), '');
      assert.throws(() => fixture.boot({ waitForReady: true }), {
        actual: 1, message: /CLI credential binding could not be confirmed inactive/u,
      });
      assert.equal(existsSync(marker), true);
      assert.equal(existsSync(activation), false);
      rmSync(lock, { recursive: true });
    }
    const otherPatch = join(fixture.root, 'unrelated.patch.yml');
    if (overlay === 'other') writeFileSync(otherPatch, '- id: heluo-policy\n  config:\n    audit:\n      keepDays: 17\n');
    const args = overlay ? ['--patch', overlay === 'foundation' ? runtimePatch : otherPatch] : [];
    const first = join(fixture.root, 'mounted volume');
    const next = join(fixture.root, 'replacement volume');
    const alias = join(fixture.root, 'credential volume');
    const directory = join(alias, 'credentials');
    if (verifyLocation) {
      mkdirSync(first);
      mkdirSync(join(next, 'credentials'), { recursive: true, mode: 0o700 });
      mkdirSync(join(next, 'credentials.keys'), { mode: 0o700 });
      symlinkSync(first, alias, 'dir');
      delete fixture.env.HELUO_FORGE_STORE_DIRECTORY;
      appendFileSync(join(dir, 'cordis.patch.yml'), `- id: heluo-credentials-keychain\n  config:\n    storeDirectory: ${JSON.stringify(directory)}\n`);
    }
    const result = fixture.boot({ waitForReady: true, ...(verifyLocation ? { moveStoreAlias: { alias, next } } : {}) }, ...args);
    assert.equal(result.credentialsMounted, true);
    assert.equal(existsSync(marker), true);
    if (disabledIam) {
      assert.equal(result.before.policyMounted, true, 'the policy alone does not establish readiness');
      assert.equal(result.before.base, null);
      assert.equal(result.iamSignedIn, null, 'the Host has no IAM service');
    } else if (bound) {
      assert.equal(result.before.base?.profile, profile);
      assert.equal(result.iamSignedIn, false, 'publishing does not require a signed-in user');
    }
    if (!obstruct) {
      const { bindingId } = JSON.parse(readFileSync(activation));
      const receipt = join(dir, `.heluo-iam-cli-binding-${bindingId}.json`);
      assert.equal(existsSync(receipt), bound);
      if (bound) {
        const proof = JSON.parse(readFileSync(receipt));
        const pipeline = join(dir, 'node_modules', base, 'node_modules', '@heluo/forge-core-policy', 'src', 'pipeline.mjs');
        assert.equal(proof.installId, installId);
        assert.equal(proof.bindingId, bindingId);
        assert.equal(proof.inputs[pipeline], hash(pipeline));
        if (installed.includes('forge-plugin-experts')) {
          const expertsDir = join(dir, 'node_modules', '@heluo', 'forge-plugin-experts');
          assert.equal(proof.inputs[join(expertsDir, 'package.json')], hash(join(expertsDir, 'package.json')));
          assert.equal(proof.inputs[join(expertsDir, 'cordis.patch.yml')], hash(join(expertsDir, 'cordis.patch.yml')));
          assert.equal(proof.inputs[join(dirname(dirname(dir)), 'cordis.patch.yml')], null);
          assert.ok(existsSync(join(fixture.root, 'home', '.anonymous-user-id')));
          const go = spawnSync('go', ['version'], { timeout: 5000 });
          const skipCli = process.env.DSH_HOST_PROBE_REQUIRED !== '1' && go.error?.code === 'ENOENT'
            ? 'Go is unavailable for the native CLI probe' : false;
          await t.test('native CLI reads the persisted synthetic desktop identity', { skip: skipCli }, async () => {
            await verifyNativeDesktopIdentity(fixture, dir, registration, receipt);
          });
        }
        if (verifyLocation) assert.equal(proof.directory, directory, 'the CLI receipt continues to validate the configured alias');
      }
    }
    if (verifyLocation) {
      const mounted = realpathSync(first);
      assert.deepEqual(result.storeLocation, ['credentials', 'credentials.keys'].map((name) => join(mounted, name)));
      assert.deepEqual(result.protectedStoreLocation, result.storeLocation);
    }
  });
}
