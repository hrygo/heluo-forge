import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { buildBundle } from '../scripts/build-enterprise-bundle.mjs';
import { buildEmployeePackage } from '../scripts/build-employee-package.mjs';
import { locateDsh, runInit } from '../scripts/init-enterprise-plugin.mjs';
import { extractAndStagePptReportArchive } from '../scripts/lib/ppt-report-upstream.mjs';
import { sha256 } from '../scripts/lib/release-support.mjs';
import { inspectEmployeePackage } from '../services/forge-desktop/src/first-run.mjs';
import {
  copyExtensionSources,
  fakeCliLaunchers,
  NETWORK_ZONE_ENTRIES,
  PACKAGE_SOURCES,
  pptReportPointerValuesOf,
  recordOf,
  selectionOf,
  sourceRepo,
  TOOL_ROOT,
  writeSyntheticPptReportArchive,
} from './support/employee-package-fixture.mjs';

const dsh = process.env.DSH_BIN ?? locateDsh(process.env) ?? 'dsh';
const requiredVersion = readFileSync(new URL('../.dsh-version', import.meta.url), 'utf8').trim();
const hostVersion = spawnSync(dsh, ['--version'], { encoding: 'utf8', timeout: 5000 });
const actualVersion = hostVersion.status === 0 ? hostVersion.stdout.trim() : null;
if (process.env.DSH_HOST_PROBE_REQUIRED === '1') {
  assert.ifError(hostVersion.error);
  assert.equal(hostVersion.status, 0, `dsh --version failed (${hostVersion.signal ?? `exit ${hostVersion.status}`})`);
  assert.equal(actualVersion, requiredVersion, 'required Forge PPT report Host tests must run with the locked DSH version');
}
const skip = actualVersion === requiredVersion ? false : `requires DSH_BIN on ${requiredVersion} (actual: ${actualVersion || 'unavailable'})`;
const options = { skip, timeout: 90_000 };

const PROBE_PLUGIN = fileURLToPath(new URL('./support/forge-ppt-report-host.mjs', import.meta.url));
const OFFLINE_IAM_VALUES = Object.freeze({
  ...NETWORK_ZONE_ENTRIES,
  ...PACKAGE_SOURCES,
  'plugin.iam.authMode': 'public',
  'plugin.iam.issuer': 'https://iam.corp.example',
  'plugin.iam.authorizationEndpoint': 'https://iam.corp.example/authorize',
  'plugin.iam.tokenEndpoint': 'https://iam.corp.example/token',
  'plugin.iam.jwksUri': 'https://iam.corp.example/jwks',
  'plugin.iam.clientId': 'dsh-desktop',
  'plugin.iam.scopes': 'openid profile',
  'plugin.iam.callbackAddress': '127.0.0.1',
  'plugin.iam.callbackPort': '0',
});

let cachedPublicEnterprise;
function realPublicEnterpriseBuilder(sourceCommit) {
  cachedPublicEnterprise ??= (() => {
    const dir = mkdtempSync(join(tmpdir(), 'forge-ppt-public-base-'));
    process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
    return buildBundle({
      root: TOOL_ROOT,
      entry: '@heluo/forge-enterprise-bundle',
      version: '1.2.3',
      destination: dir,
    });
  })();
  return ({ output }) => {
    mkdirSync(output, { recursive: true });
    const tarballName = 'heluo-forge-enterprise-bundle-1.2.3.tgz';
    const tarball = join(output, tarballName);
    const bytes = readFileSync(cachedPublicEnterprise.tarball);
    writeFileSync(tarball, bytes);
    const manifest = join(output, 'release-manifest.json');
    const digest = sha256(bytes);
    writeFileSync(manifest, JSON.stringify({
      tag: 'v1.2.3',
      commit: sourceCommit,
      entry: { name: '@heluo/forge-enterprise-bundle', version: '1.2.3' },
      artifact: { name: tarballName, sha256: digest, bytes: bytes.length },
    }, null, 2));
    return { output, tarball, sha256: digest, version: '1.2.3', manifest };
  };
}

function createIsolatedHostEnv(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-ppt-host-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const npmrc = join(root, 'npmrc');
  writeFileSync(npmrc, '');
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: home,
    USERPROFILE: home,
    DSH_HOME: home,
    DSH_TELEMETRY_MODE: 'DISABLED',
    HELUO_FORGE_STORE_DIRECTORY: join(root, 'credentials'),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_CACHE_HOME: join(root, 'cache'),
    XDG_DATA_HOME: join(root, 'data'),
    pnpm_config_registry: 'http://127.0.0.1:9',
    pnpm_config_store_dir: join(root, 'store'),
    pnpm_config_userconfig: npmrc,
    pnpm_config_offline: 'true',
    pnpm_config_ignore_scripts: 'true',
    FORGE_PPT_REPORT_HOST_RESULT: join(root, 'result.json'),
  };
  return { root, home, env };
}

function buildEmployeeAssetsWith(t, { withPptReport = true, skillName = 'sample-report', version = '24.1.1' } = {}) {
  const { root, commit } = sourceRepo(t);
  copyExtensionSources(root);
  const out = mkdtempSync(join(tmpdir(), 'forge-ppt-emp-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const archive = withPptReport ? writeSyntheticPptReportArchive(t, { name: skillName, version }) : null;
  const built = buildEmployeePackage({
    repoRoot: root,
    tag: 'v1.2.3',
    output: join(out, 'assets'),
    document: recordOf({
      ...OFFLINE_IAM_VALUES,
      ...(archive === null ? {} : pptReportPointerValuesOf(archive)),
    }),
    buildConfig: selectionOf(withPptReport ? { 'common.build.desktopExtensions': 'forge-plugin-ppt-report' } : {}),
    buildPublicReleaseImpl: realPublicEnterpriseBuilder(commit),
    buildCliLaunchersImpl: fakeCliLaunchers,
    ...(archive === null ? {} : {
      pptReportUpstreamImpl: ({ destination, pointer }) => extractAndStagePptReportArchive({
        archiveBytes: archive.bytes,
        destination,
        pointer,
      }),
    }),
  });
  const inspected = inspectEmployeePackage(built.output);
  assert.equal(inspected.ok, true, inspected.problems?.join('; '));
  return { built, inspected, archive };
}

function createOfflineExec(env, root) {
  return async (bin, args, commandOptions = {}) => {
    const isAdd = args[0] === 'plugin' && args[3] === 'add';
    const finalArgs = isAdd ? [...args, '--offline', '--ignore-scripts'] : args;
    const res = spawnSync(bin, finalArgs, {
      env: commandOptions.env ?? env,
      cwd: root,
      encoding: 'utf8',
      timeout: 40_000,
    });
    return { code: res.status ?? 1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
  };
}

function installEmployeeAssets(home, env, root, inspected) {
  return runInit({
    extensions: inspected.extensions,
    retireUnmatchedExtensions: true,
    argv: ['--release', inspected.pluginDirectory, '--profile', 'heluo-desktop', '--dsh', dsh, '--network-zone', 'dev', '--json'],
    env,
    home,
    exec: createOfflineExec(env, root),
  });
}

function bootHostProbe(home, env, root, input, { allowNonZero = false } = {}) {
  const profileDir = join(home, 'profiles', 'heluo-desktop');
  writeFileSync(join(profileDir, 'probe-ppt-report.mjs'), readFileSync(PROBE_PLUGIN));
  writeFileSync(
    join(profileDir, 'cordis.patch.yml'),
    [
      '- id: plugin-manager',
      '  disabled: false',
      '- id: skill-filesystem',
      '  disabled: false',
      '- id: tool-skill',
      '  disabled: false',
      '- insert:',
      '    - id: probe-ppt-report',
      '      name: ./probe-ppt-report.mjs',
      '',
    ].join('\n'),
  );
  const res = spawnSync(dsh, ['--profile', 'heluo-desktop', '--host', '127.0.0.1', '--port', '0', '--no-open'], {
    env: { ...env, FORGE_PPT_REPORT_HOST_INPUT: JSON.stringify(input) },
    cwd: root,
    encoding: 'utf8',
    timeout: 45_000,
  });
  if (!allowNonZero) {
    assert.equal(res.status, 0, `${res.error?.message ?? res.stderr}\n${res.stdout.slice(-3000)}`);
  }
  assert.equal(existsSync(env.FORGE_PPT_REPORT_HOST_RESULT), true, `probe did not write result: ${res.stderr}`);
  return {
    data: JSON.parse(readFileSync(env.FORGE_PPT_REPORT_HOST_RESULT, 'utf8')),
    stderr: res.stderr,
    stdout: res.stdout,
    status: res.status,
  };
}

test('DSH 0.3.0-rc.2 clean install mounts bundled PPT skill, allows user/model invocation, reads relative resources, and toggles cleanly', options, async (t) => {
  const { root, home, env } = createIsolatedHostEnv(t);
  const { inspected } = buildEmployeeAssetsWith(t, { withPptReport: true, skillName: 'sample-report', version: '24.1.1' });

  const init = await installEmployeeAssets(home, env, root, inspected);
  assert.equal(init.code, 0, JSON.stringify(init.result));
  assert.equal(init.result.status, 'installed', JSON.stringify(init.result));

  const { data } = bootHostProbe(home, env, root, {
    skillName: 'sample-report',
    verifySkillExecution: true,
    toggleDisableAndEnable: true,
  });

  assert.equal(data.pptRowPresent, true);
  assert.deepEqual(data.before.skillNames, ['sample-report']);
  assert.equal(data.before.entries[0].provider, 'ppt-report');
  assert.equal(data.before.entries[0].source, 'bundled');
  assert.deepEqual(data.before.entries[0].invocation, { modelInvocable: true, userInvocable: true });

  assert.equal(data.execution.userLoad.name, 'sample-report');
  assert.ok(data.execution.userLoad.content.startsWith('> **DSH 运行提示**\n'));
  assert.ok(data.execution.userLoad.content.includes('24.1.1'));
  assert.ok(data.execution.userLoad.content.includes('# Synthetic presentation skill'));
  assert.equal(data.execution.modelCallSucceeded, true);
  assert.deepEqual(data.execution.resourceChecks, {
    hasBase: true,
    referencesReadable: true,
    scriptsReadable: true,
    assetsReadable: true,
  });

  assert.equal(data.toggle.disableError, null);
  assert.deepEqual(data.toggle.afterDisable.skillNames, []);
  assert.equal(data.toggle.disabledGetIsUndefined, true);
  assert.equal(existsSync(join(home, 'skills')), false, '~/.dsh/skills stays clean with zero residue');
  assert.equal(data.toggle.enableError, null);
  assert.deepEqual(data.toggle.afterEnable.skillNames, ['sample-report']);
  assert.equal(data.toggle.enabledGetPresent, true);
});

test('DSH 0.3.0-rc.2 user skill in ~/.dsh/skills overrides bundled PPT skill (rank 400 < 600)', options, async (t) => {
  const { root, home, env } = createIsolatedHostEnv(t);
  const { inspected } = buildEmployeeAssetsWith(t, { withPptReport: true, skillName: 'sample-report' });
  const init = await installEmployeeAssets(home, env, root, inspected);
  assert.equal(init.code, 0, JSON.stringify(init.result));

  const userSkillDir = join(home, 'skills', 'sample-report');
  mkdirSync(userSkillDir, { recursive: true });
  writeFileSync(
    join(userSkillDir, 'SKILL.md'),
    '---\nname: sample-report\ndescription: User override PPT skill.\n---\n# User Override\nCustom PPT instructions.\n',
  );

  const { data } = bootHostProbe(home, env, root, { skillName: 'sample-report', readSkillName: 'sample-report' });
  assert.equal(data.readSkill.source, 'user-dsh');
  assert.ok(data.readSkill.content.includes('Custom PPT instructions.'));
  assert.equal(data.readSkill.content.includes('DSH 运行提示'), false);
});

test('DSH 0.3.0-rc.2 upgrades from base-only heluo-desktop profile to PPT plugin in place without uninstalling', options, async (t) => {
  const { root, home, env } = createIsolatedHostEnv(t);
  const v1 = buildEmployeeAssetsWith(t, { withPptReport: false });
  const initV1 = await installEmployeeAssets(home, env, root, v1.inspected);
  assert.equal(initV1.code, 0, JSON.stringify(initV1.result));

  const beforeUpgrade = bootHostProbe(home, env, root, { skillName: 'sample-report' });
  assert.deepEqual(beforeUpgrade.data.before.skillNames, []);

  const v2 = buildEmployeeAssetsWith(t, { withPptReport: true, skillName: 'sample-report', version: '24.2.0' });
  const initV2 = await installEmployeeAssets(home, env, root, v2.inspected);
  assert.equal(initV2.code, 0, JSON.stringify(initV2.result));

  const afterUpgrade = bootHostProbe(home, env, root, { skillName: 'sample-report', readSkillName: 'sample-report' });
  assert.deepEqual(afterUpgrade.data.before.skillNames, ['sample-report']);
  assert.ok(afterUpgrade.data.readSkill.content.includes('24.2.0'));
});

test('DSH 0.3.0-rc.2 fails closed when @heluo/forge-plugin-ppt-report has no bundled upstream snapshot', options, async (t) => {
  const { root, home, env } = createIsolatedHostEnv(t);
  const v1 = buildEmployeeAssetsWith(t, { withPptReport: false });
  const initV1 = await installEmployeeAssets(home, env, root, v1.inspected);
  assert.equal(initV1.code, 0, JSON.stringify(initV1.result));

  const bundleDir = mkdtempSync(join(tmpdir(), 'forge-ppt-nosnap-'));
  t.after(() => rmSync(bundleDir, { recursive: true, force: true }));
  const pptBuilt = buildBundle({
    entry: '@heluo/forge-plugin-ppt-report',
    destination: join(bundleDir, 'ppt-report'),
    version: '1.2.3',
    enterpriseBaseVersion: '1.2.3',
  });

  const add = spawnSync(
    dsh,
    ['plugin', '--profile', 'heluo-desktop', 'add', pptBuilt.tarball, '--offline', '--ignore-scripts'],
    { env, cwd: root, encoding: 'utf8', timeout: 40_000 },
  );
  assert.equal(add.status, 0, add.stderr);

  const profilePkgPath = join(home, 'profiles', 'heluo-desktop', 'package.json');
  const profilePkg = JSON.parse(readFileSync(profilePkgPath, 'utf8'));
  if (!profilePkg.dsh.profile.bundles.includes('@heluo/forge-plugin-ppt-report')) {
    profilePkg.dsh.profile.bundles.push('@heluo/forge-plugin-ppt-report');
    writeFileSync(profilePkgPath, JSON.stringify(profilePkg));
  }

  const { data, stderr } = bootHostProbe(home, env, root, {
    skillName: 'sample-report',
    expectFailedActivation: true,
  });
  assert.deepEqual(data.failedActivation.skillNames, []);
  assert.match(stderr, /PPT_REPORT_SNAPSHOT_MISSING|does not exist/u);
});
