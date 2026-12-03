import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { buildBundle } from '../../scripts/build-enterprise-bundle.mjs';

const dsh = process.env.DSH_BIN;
const hostOptions = {
  skip: dsh ? false : 'set DSH_BIN to run against the installed DSH host',
  timeout: 60_000,
};

function legacyEngineeringArchive(dir, tarball) {
  const destination = join(dir, 'legacy');
  mkdirSync(destination);
  assert.equal(spawnSync('tar', ['-xzf', tarball, '-C', destination]).status, 0);
  const patch = join(destination, 'package', 'cordis.patch.yml');
  const source = readFileSync(patch, 'utf8');
  const legacy = source.slice(source.indexOf('- insert:\n'))
    .replace(/^    - id: heluo-engineering-plugin-protection\n      name: [^\n]+\n/mu, '')
    .replace('@heluo/forge-engineering/policy', '@heluo/forge-policy');
  writeFileSync(patch, legacy);
  const output = join(dir, 'legacy-engineering.tgz');
  assert.equal(spawnSync('tar', ['-czf', output, '-C', destination, 'package']).status, 0);
  return output;
}

function runHost(t, { employeeProfile = false, startupOnly = false, legacyEngineering = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-managed-plugins-host-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { tarball } = buildBundle({ entry: '@heluo/forge-engineering', destination: join(dir, 'bundle') });
  const patch = join(dir, 'cordis.patch.yml');
  const resultPath = join(dir, 'result.txt');
  writeFileSync(join(dir, 'npmrc'), '');
  const packageDir = join(dir, 'personal-bundle');
  mkdirSync(packageDir);
  writeFileSync(join(packageDir, 'package.json'), JSON.stringify({
    name: 'forge-test-personal-bundle',
    version: '1.0.0',
    dsh: { bundle: { patch: './cordis.patch.yml' } },
  }));
  writeFileSync(join(packageDir, 'cordis.patch.yml'), '[]\n');
  const personalPath = join(dir, 'personal.mjs');
  writeFileSync(personalPath, 'export function apply() {}\n');
  writeFileSync(join(dir, 'probe.mjs'), readFileSync(new URL('../support/managed-plugins-host.mjs', import.meta.url)));
  const managerOverride = employeeProfile ? `- id: plugin-manager
  name: '@deepseek-ai/dsh-plugin-manager'
  disabled: false
` : '';
  const hmrOverride = startupOnly ? '- id: hmr\n  disabled: true\n' : '';
  writeFileSync(patch, `${managerOverride}${hmrOverride}- insert:
    - id: heluo-test-managed-plugins
      name: ./probe.mjs
`);
  const env = {
    ...process.env,
    DSH_HOME: join(dir, 'home'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    npm_config_userconfig: join(dir, 'npmrc'),
    npm_config_cache: join(dir, 'cache'),
    npm_config_store_dir: join(dir, 'store'),
    npm_config_registry: 'http://127.0.0.1:9',
    FORGE_MANAGED_TEST_TARBALL: legacyEngineering ? legacyEngineeringArchive(dir, tarball) : tarball,
    FORGE_MANAGED_TEST_RESULT: resultPath,
    FORGE_MANAGED_EMPLOYEE_PROFILE: employeeProfile ? '1' : '0',
    FORGE_MANAGED_STARTUP_ONLY: startupOnly ? '1' : '0',
    FORGE_MANAGED_LEGACY_ENGINEERING: legacyEngineering ? '1' : '0',
    FORGE_MANAGED_PERSONAL_BUNDLE: packageDir,
  };
  delete env.DSH_PROFILE;
  delete env.DSH_PROFILE_DIR;
  const run = (...args) => {
    const result = spawnSync(dsh, args, { env, timeout: 35_000, stdio: 'ignore' });
    assert.ifError(result.error);
    return result;
  };
  const profile = employeeProfile ? 'heluo-desktop' : 'web';
  const initialize = employeeProfile ? ['--from-default-profile', 'web'] : [];
  assert.equal(run('--profile', profile, ...initialize, '--dump-config').status, 0);
  const profileDir = join(env.DSH_HOME, 'profiles', profile);
  writeFileSync(join(profileDir, 'cordis.patch.yml'), `- insert:
    - id: heluo-test-personal
      name: ${JSON.stringify(pathToFileURL(personalPath).href)}
`);
  if (employeeProfile) {
    const enterprise = buildBundle({ destination: join(dir, 'enterprise') });
    env.FORGE_MANAGED_REPLACEMENT = buildBundle({ destination: join(dir, 'other-release'), version: '0.1.1' }).tarball;
    assert.equal(run('plugin', '--profile', profile, 'add', enterprise.tarball).status, 0);
    const localHook = join(realpathSync(profileDir), '.pnpmfile.cjs');
    env.pnpm_config_global_pnpmfile = startupOnly ? localHook : join(dir, 'global-hook.cjs');
    env.FORGE_MANAGED_HOOK_LOG = join(dir, 'hook.log');
    const contents = name => `module.exports.finders = { ${name}: () => false };
module.exports.hooks = { afterAllResolved(lockfile) {
  require('node:fs').appendFileSync(process.env.FORGE_MANAGED_HOOK_LOG, ${JSON.stringify(`${name}\n`)});
  return lockfile;
} };\n`;
    writeFileSync(env.pnpm_config_global_pnpmfile, contents('global'));
    if (!startupOnly) writeFileSync(localHook, contents('local'));
  }
  const result = run('--profile', profile, '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open');
  assert.equal(readFileSync(resultPath, 'utf8'), 'ok');
  assert.equal(result.status, 0);
  if (startupOnly) {
    assert.equal(run('plugin', '--profile', profile, 'remove', '@heluo/forge-enterprise').status, 0);
    assert.equal(run('plugin', '--profile', profile, 'add', env.FORGE_MANAGED_REPLACEMENT).status, 0);
    const installed = JSON.parse(readFileSync(join(profileDir, 'node_modules/@heluo/forge-enterprise/package.json'), 'utf8'));
    assert.equal(installed.version, '0.1.1', 'terminal maintenance can replace a bundle after the app stops');
  }
}

test('the native manager protects engineering plugins immediately after app install', hostOptions, (t) => {
  runHost(t);
});

test('the employee profile protects its base and allows deferred engineering activation', hostOptions, (t) => {
  runHost(t, { employeeProfile: true });
});

test('the native manager rejects replacement in a profile without HMR', hostOptions, (t) => {
  runHost(t, { employeeProfile: true, startupOnly: true });
});

test('a legacy engineering bundle remains available for first activation and becomes protected', hostOptions, (t) => {
  runHost(t, { employeeProfile: true, legacyEngineering: true });
});
