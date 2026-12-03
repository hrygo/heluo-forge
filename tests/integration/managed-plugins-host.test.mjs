import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { buildBundle } from '../../scripts/build-enterprise-bundle.mjs';

const dsh = process.env.DSH_BIN;

test('the native manager protects engineering plugins immediately after app install', {
  skip: dsh ? false : 'set DSH_BIN to run against the installed DSH host',
  timeout: 45_000,
}, (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-managed-plugins-host-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { tarball } = buildBundle({ entry: '@heluo/forge-engineering', destination: join(dir, 'bundle') });
  const patch = join(dir, 'cordis.patch.yml');
  const resultPath = join(dir, 'result.txt');
  writeFileSync(join(dir, 'npmrc'), '');
  writeFileSync(join(dir, 'personal.mjs'), 'export function apply() {}\n');
  writeFileSync(join(dir, 'probe.mjs'), readFileSync(new URL('../support/managed-plugins-host.mjs', import.meta.url)));
  writeFileSync(patch, `- insert:
    - id: heluo-test-personal
      name: ./personal.mjs
    - id: heluo-test-managed-plugins
      name: ./probe.mjs
`);
  const env = {
    ...process.env,
    DSH_HOME: join(dir, 'home'),
    DSH_DISABLE_TELEMETRY: '1',
    npm_config_userconfig: join(dir, 'npmrc'),
    npm_config_cache: join(dir, 'cache'),
    npm_config_store_dir: join(dir, 'store'),
    npm_config_registry: 'http://127.0.0.1:9',
    FORGE_MANAGED_TEST_TARBALL: tarball,
    FORGE_MANAGED_TEST_RESULT: resultPath,
  };
  delete env.DSH_PROFILE;
  delete env.DSH_PROFILE_DIR;
  const result = spawnSync(dsh, ['--profile', 'web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    env, timeout: 35_000, stdio: 'ignore',
  });
  assert.ifError(result.error);
  assert.equal(readFileSync(resultPath, 'utf8'), 'ok');
  assert.equal(result.status, 0);
});
