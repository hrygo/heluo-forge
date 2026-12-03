import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
  const children = source.slice(source.indexOf('        - id:'));
  const basePatch = readFileSync(new URL('../../packages/forge-enterprise/cordis.patch.yml', import.meta.url), 'utf8');
  const policy = /^ {4}- id: heluo-policy\n(?: {6}[^\n]+\n)+/mu.exec(basePatch)?.[0];
  assert.ok(policy, 'legacy engineering carried its own copy of the shared policy row');
  const legacy = `- insert:\n${policy}${children.replace(/^ {4}/gmu, '')}`;
  writeFileSync(patch, legacy);
  const output = join(dir, 'legacy-engineering.tgz');
  assert.equal(spawnSync('tar', ['-czf', output, '-C', destination, 'package']).status, 0);
  return output;
}

function runHost(t, { desktop = true, base = 'enabled', disabledIam = false, startupOnly = false, legacyOrder } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-managed-plugins-host-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const expectEngineeringBlocked = base !== 'enabled' || disabledIam;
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
  const managerOverride = desktop && base === 'enabled' ? `- id: plugin-manager
  name: '@deepseek-ai/dsh-plugin-manager'
  disabled: false
` : '';
  const hmrOverride = startupOnly ? '- id: hmr\n  disabled: true\n' : '';
  writeFileSync(patch, `${managerOverride}${hmrOverride}- insert:
    - id: heluo-test-managed-plugins
      name: ./probe.mjs
`);
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: join(dir, 'home'),
    USERPROFILE: join(dir, 'home'),
    DSH_HOME: join(dir, 'home'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    HELUO_FORGE_STORE_DIRECTORY: join(dir, 'credentials'),
    XDG_CONFIG_HOME: join(dir, 'config'),
    XDG_CACHE_HOME: join(dir, 'cache'),
    XDG_DATA_HOME: join(dir, 'data'),
    pnpm_config_userconfig: join(dir, 'npmrc'),
    pnpm_config_store_dir: join(dir, 'store'),
    pnpm_config_registry: 'http://127.0.0.1:9',
    FORGE_MANAGED_TEST_TARBALL: legacyOrder ? legacyEngineeringArchive(dir, tarball) : tarball,
    FORGE_MANAGED_LEGACY_SELECTED: legacyOrder ? '1' : '0',
    FORGE_MANAGED_TEST_RESULT: resultPath,
    FORGE_MANAGED_ENGINEERING_BLOCKED: expectEngineeringBlocked ? '1' : '0',
    FORGE_MANAGED_STARTUP_ONLY: startupOnly ? '1' : '0',
    FORGE_MANAGED_PERSONAL_BUNDLE: packageDir,
  };
  const run = (...args) => {
    const result = spawnSync(dsh, args, { env, timeout: 35_000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    assert.ifError(result.error);
    return result;
  };
  const profile = desktop ? 'heluo-desktop' : 'web';
  const initialize = desktop ? ['--from-default-profile', 'web'] : [];
  assert.equal(run('--profile', profile, ...initialize, '--dump-config').status, 0);
  const profileDir = join(env.DSH_HOME, 'profiles', profile);
  const iamOverride = disabledIam ? '- id: heluo-iam\n  disabled: true\n' : '';
  const policyOverride = base === 'enabled' ? `- id: heluo-policy
  name: '@heluo/forge-policy'
  config:
    audit:
      sink: file
      keepDays: 17
` : '';
  writeFileSync(join(profileDir, 'cordis.patch.yml'), `${iamOverride}${policyOverride}- insert:
    - id: heluo-test-personal
      name: ${JSON.stringify(pathToFileURL(personalPath).href)}
`);
  const selectEngineering = () => {
    const result = run('plugin', '--profile', profile, 'add', env.FORGE_MANAGED_TEST_TARBALL);
    assert.equal(result.status, 0, result.stderr);
  };
  if (legacyOrder === 'engineering-first') selectEngineering();
  if (base !== 'absent') {
    const enterprise = buildBundle({ destination: join(dir, 'enterprise') });
    assert.equal(run('plugin', '--profile', profile, 'add', enterprise.tarball).status, 0);
    if (base === 'unselected') {
      const manifestPath = join(profileDir, 'package.json');
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter(name => name !== '@heluo/forge-enterprise');
      writeFileSync(manifestPath, JSON.stringify(manifest));
    }
  }
  if (legacyOrder === 'enterprise-first') selectEngineering();
  if (expectEngineeringBlocked) {
    selectEngineering();
  } else {
    const { status, stdout } = run('--profile', profile, '--dump-config');
    assert.equal(status, 0);
    const policy = stdout.split(/\r?\n(?=- id: |# == )/u).findLast(row => /^- id: heluo-policy\r?\n/u.test(row));
    assert.match(policy ?? '', /^ {4,}sink: file$/mu, 'the saved name-guarded audit sink survives upgrades');
    assert.match(policy ?? '', /^ {4,}keepDays: 17$/mu);
    env.FORGE_MANAGED_REPLACEMENT = buildBundle({ destination: join(dir, 'other-release'), version: '0.1.1' }).tarball;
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
  if (result.status !== 0) {
    const diagnostic = existsSync(resultPath) ? readFileSync(resultPath, 'utf8') : result.stderr;
    assert.fail(diagnostic);
  }
  assert.equal(readFileSync(resultPath, 'utf8'), 'ok');
  if (startupOnly) {
    assert.equal(run('plugin', '--profile', profile, 'remove', '@heluo/forge-enterprise').status, 0);
    assert.equal(run('plugin', '--profile', profile, 'add', env.FORGE_MANAGED_REPLACEMENT).status, 0);
    const installed = JSON.parse(readFileSync(join(profileDir, 'node_modules/@heluo/forge-enterprise/package.json'), 'utf8'));
    assert.equal(installed.version, '0.1.1', 'terminal maintenance can replace a bundle after the app stops');
  }
}

test('the employee profile protects its base and allows deferred engineering activation', hostOptions, (t) => {
  runHost(t);
});

test('the native manager rejects replacement in a profile without HMR', hostOptions, (t) => {
  runHost(t, { startupOnly: true });
});

test('legacy engineering selected before the base shares the saved policy', hostOptions, (t) => {
  runHost(t, { legacyOrder: 'engineering-first' });
});

test('legacy engineering selected after the base shares the saved policy', hostOptions, (t) => {
  runHost(t, { desktop: false, legacyOrder: 'enterprise-first' });
});

test('the web profile enables engineering and protects it when the base is active', hostOptions, (t) => {
  runHost(t, { desktop: false });
});

test('a saved engineering bundle cannot start without the enterprise base', hostOptions, (t) => {
  runHost(t, { desktop: false, base: 'absent' });
});

test('a saved engineering bundle cannot start with the enterprise base installed but unselected', hostOptions, (t) => {
  runHost(t, { base: 'unselected' });
});

test('a saved engineering bundle cannot start when the enterprise IAM row is disabled', hostOptions, (t) => {
  runHost(t, { disabledIam: true });
});
