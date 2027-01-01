/**
 * Contract between the unified build and the desktop shell.
 *
 * The two are tested separately against their own fixtures. These cases make
 * them meet: the shell must accept the package the build really produces, call
 * the installer the package really ships with arguments that installer really
 * understands, and reach the embedded runtime through the executor the shell
 * really provides.
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { EMPLOYEE_MANIFEST_FILE, EMPLOYEE_PACKAGE_SCHEMA as BUILT_SCHEMA, buildEmployeePackage } from '../scripts/build-employee-package.mjs';
import {
  CAPABILITIES, cliRegistrationCurrent, DESKTOP_PROFILE, ENTRY_PACKAGE, exposeCli, prepareStartupCli, parseArgs as installerArgs, provisionClientSecret, readPrivateRelease, readSecretsDelivery,
  reconcileCliToolchain, repairCli, resolveDshLaunch, runInit,
  SECRETS_DELIVERY_FILE as INSTALLER_DELIVERY_FILE, SECRETS_DELIVERY_SCHEMA as INSTALLER_DELIVERY_SCHEMA, SECRETS_DIRECTORY as INSTALLER_SECRETS_DIRECTORY,
} from '../scripts/init-enterprise-plugin.mjs';
import { EMBEDDED_ENTRY } from '../services/forge-desktop/src/embedded-cli.mjs';
import {
  EMPLOYEE_PACKAGE_SCHEMA as SHELL_SCHEMA,
  firstRunNeeded,
  identifyEmployeePackage,
  initializeProfile,
  inspectEmployeePackage,
  INSTALLER_PATH,
  manifestDigestOf,
  SECRETS_DELIVERY_FILE as SHELL_DELIVERY_FILE,
  SECRETS_DELIVERY_SCHEMA as SHELL_DELIVERY_SCHEMA,
  SECRETS_DIRECTORY as SHELL_SECRETS_DIRECTORY,
  writeFirstRunMarker,
} from '../services/forge-desktop/src/first-run.mjs';
import { readDiagnosisTarget } from '../services/forge-desktop/src/diagnostic.mjs';
import { embeddedExec, embeddedScriptExec } from '../services/forge-desktop/src/process.mjs';
import { copyExtensionSources, recordOf, fakeCliLaunchers, fakePublicBuilder, selectionOf, sha256Of, sourceRepo, temp, TOOL_ROOT, VALUES, XIAOYUAN_LISTED } from './support/employee-package-fixture.mjs';

const TAG = 'v1.2.3';
const IAM_SECRET_PLUGIN = '@heluo/forge-core-iam';
/** A secret of Xiaoyuan, as the build receives it: by owning plugin, namespace and field. */
const pulsarSecretOf = (field, value) => Object.freeze({ plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', field, value });
/** The two tokens of Xiaoyuan: the extension is delivered whole, both tokens or none. */
const PULSAR_SECRETS = Object.freeze([
  pulsarSecretOf('dev.pulsarToken', 'synthetic-pulsar-token-5c8e-2d1f'),
  pulsarSecretOf('office.pulsarToken', 'synthetic-oa-pulsar-token-7b3e-9a51'),
]);

/**
 * An employee package exactly as the unified build writes it. `extensions` are the roles of
 * the extension list it carries; with Xiaoyuan among them, its two tokens are handed over as
 * the build receives a delivered secret.
 */
function builtPackage(t, { extensions = [] } = {}) {
  const { root, commit } = sourceRepo(t);
  const out = temp(t, 'forge-contract-out-');
  const xiaoyuan = extensions.includes('forge-plugin-xiaoyuan');
  if (xiaoyuan) copyExtensionSources(root);
  return buildEmployeePackage({
    repoRoot: root,
    tag: TAG,
    output: join(out, 'heluo-forge-employee-1.2.3-assets'),
    // The document through the environment, the way the staging step hands it to the build.
    document: recordOf({
      ...VALUES,
      ...(xiaoyuan ? XIAOYUAN_LISTED : {}),
    }),
    // Which extensions the package carries is the repository's build configuration; a document carries none of it.
    buildConfig: selectionOf(extensions.length === 0 ? {} : { 'common.build.desktopExtensions': extensions.join(', ') }),
    ...(xiaoyuan ? { secrets: [...PULSAR_SECRETS] } : {}),
    buildPublicReleaseImpl: fakePublicBuilder({ commit }),
    buildCliLaunchersImpl: fakeCliLaunchers,
  });
}

/** The encrypted files of the secrets a built package delivers, read as the installer reads them. */
function deliveredSecretFiles(output) {
  const delivery = readSecretsDelivery(output);
  assert.notEqual(delivery?.entries, undefined, 'the package carries a trusted secrets manifest');
  return delivery.entries.map(({ plugin, ref, path }) => ({ plugin, ref, path }));
}

/**
 * The profile the shell names in `main.mjs`: the profile it installs into on
 * its first run and then starts. The entry needs Electron and is not run here,
 * so its one constant is read from the source.
 */
function shellProfile() {
  const main = readFileSync(join(TOOL_ROOT, 'services', 'forge-desktop', 'src', 'main.mjs'), 'utf8');
  const declared = /^const PROFILE = '([^']+)';$/mu.exec(main);
  assert.notEqual(declared, null, 'main.mjs names the profile it owns');
  return declared[1];
}

test('the shell and the build name the package and its installer the same way', () => {
  assert.equal(SHELL_SCHEMA, BUILT_SCHEMA);
  assert.equal(INSTALLER_PATH, 'installer/init-enterprise-plugin.mjs');
  // The shell loads `runInit` from the script inside the package at run time.
  assert.equal(typeof runInit, 'function');
  assert.equal(typeof reconcileCliToolchain, 'function');
  assert.equal(CAPABILITIES.includes('defer-toolchain'), true);
  assert.equal(CAPABILITIES.includes('runtime-patch'), true);
});

test('the shell names the package\'s secrets manifest, its directory and its schema as the build writes them', () => {
  // The shell ships inside the application and cannot import the build's scripts,
  // so it declares these names once more; this is where the two declarations meet.
  assert.equal(SHELL_SECRETS_DIRECTORY, INSTALLER_SECRETS_DIRECTORY);
  assert.equal(SHELL_DELIVERY_FILE, INSTALLER_DELIVERY_FILE);
  assert.equal(SHELL_DELIVERY_SCHEMA, INSTALLER_DELIVERY_SCHEMA);
  // What the build writes under these names is what each side reads back: the
  // installer's reader and the shell's inspection agree on the same package above.
});

test('the shell accepts the finished employee package and matches its first-run marker', (t) => {
  // With and without the engineering suite: one plugin directory of the list, like any other.
  for (const extensions of [[], ['forge-engineering-bundle']]) {
    const built = builtPackage(t, { extensions });
    const inspected = inspectEmployeePackage(built.output);
    assert.equal(inspected.ok, true, inspected.problems?.join('\n'));
    assert.equal(inspected.manifestDigest, sha256Of(readFileSync(join(built.output, EMPLOYEE_MANIFEST_FILE))));
    assert.equal(inspected.manifestDigest, manifestDigestOf(built.output));
    // The installer the shell will run is the repository's, byte for byte.
    assert.equal(inspected.installerPath, join(built.output, INSTALLER_PATH));
    assert.deepEqual(readFileSync(inspected.installerPath), readFileSync(join(TOOL_ROOT, 'scripts', 'init-enterprise-plugin.mjs')));
    assert.equal(inspected.pluginDirectory, join(built.output, 'enterprise-plugin'));

    // The secrets sit where the package's manifest says, each in one encrypted
    // file, and the shell has verified the manifest against the digest list.
    const [iam] = deliveredSecretFiles(built.output);
    assert.equal(iam.plugin, IAM_SECRET_PLUGIN);
    assert.equal(iam.ref, VALUES['plugin.iam.clientSecretRef']);
    assert.equal(iam.path, join(built.output, SHELL_SECRETS_DIRECTORY, 'iam-client-secret.txt'));
    assert.deepEqual(inspected.secretFiles, [`${SHELL_SECRETS_DIRECTORY}/iam-client-secret.txt`]);
    assert.equal(typeof inspected.secretDeliveryDigest, 'string');

    // The installer removes each secret file once its secret is in the
    // credential store, and treats its absence as done. The shell lets the
    // files the manifest names go for the same reason: a first run that
    // completed but was not recorded can then be run again, instead of
    // blocking every start. The delivery keeps its identity.
    const markerPath = join(temp(t, 'forge-contract-state-'), 'first-run.json');
    rmSync(iam.path);
    const consumed = inspectEmployeePackage(built.output);
    assert.equal(consumed.ok, true, consumed.problems?.join('\n'));
    assert.equal(consumed.secretDeliveryDigest, inspected.secretDeliveryDigest);
    assert.equal(manifestDigestOf(built.output), inspected.manifestDigest);
    // What the shell identifies as the package is what it just verified.
    assert.deepEqual(identifyEmployeePackage({ candidates: [built.output] }), { directory: built.output, manifestDigest: inspected.manifestDigest });
    assert.equal(firstRunNeeded({ markerPath, manifestDigest: manifestDigestOf(built.output), profile: 'heluo-desktop' }), true);
    writeFirstRunMarker(markerPath, { manifestDigest: inspected.manifestDigest, profile: 'heluo-desktop' });
    assert.equal(firstRunNeeded({ markerPath, manifestDigest: manifestDigestOf(built.output), profile: 'heluo-desktop' }), false);

    // A link where a file of the package should be is refused, even one that
    // leads to the very same bytes.
    const kept = join(temp(t, 'forge-contract-kept-'), 'kept.mjs');
    writeFileSync(kept, readFileSync(inspected.installerPath));
    rmSync(inspected.installerPath);
    try {
      symlinkSync(kept, inspected.installerPath);
      assert.equal(inspectEmployeePackage(built.output).ok, false);
    } catch (error) {
      if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
    }
  }
});

/** An executable file standing in for the Electron binary the shell names as `--dsh`. */
function electronStandIn(t, prefix = 'forge-contract-home-') {
  const home = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const electron = join(home, 'app', 'electron');
  mkdirSync(join(home, 'app'), { recursive: true });
  writeFileSync(electron, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  chmodSync(electron, 0o755);
  return { home, electron };
}

test('the shell calls the installer with arguments it understands, through an exec that reaches the embedded runtime', async (t) => {
  const built = builtPackage(t);
  const inspected = inspectEmployeePackage(built.output);
  // What the shell passes as `--dsh`: an executable file, here standing in for the Electron binary.
  const { home, electron } = electronStandIn(t);
  assert.deepEqual(resolveDshLaunch(electron, 'linux'), { bin: electron, prefix: [] });
  // The profile is the one the shell really names: the desktop application's own
  // name, the only one the installer manages. Finding no such profile, the
  // installer creates it from the official web template.
  const profile = shellProfile();
  assert.equal(profile, DESKTOP_PROFILE, 'the shell names the profile the installer manages');

  // The real installer, on the real package, with an isolated home and the
  // shell's real executor, which records what it would start, then stops.
  const started = [];
  const exec = embeddedExec({
    command: electron,
    entry: EMBEDDED_ENTRY,
    spawn: (command, args, options) => {
      started.push({ command, args, env: options.env });
      throw Object.assign(new Error('the test stops every command'), { code: 'ESTOP' });
    },
  });
  // The arguments are the shell's own, not a copy of them: its first-run
  // initializer runs against the real installer behind a recorder, and what it
  // handed over is what gets checked.
  const env = { HOME: home, DSH_HOME: join(home, 'dsh-home'), PATH: '/usr/bin' };
  let handed;
  let outcome;
  await initializeProfile({
    assets: { pluginDirectory: inspected.pluginDirectory },
    installer: { runInit: async (input) => {
      handed = input;
      outcome = await runInit({ ...input, home });
      return outcome;
    }, CAPABILITIES },
    env,
    exec,
    profile,
    dsh: electron,
  }).catch(() => undefined);
  const parsed = installerArgs(handed.argv);
  assert.equal(parsed.release, inspected.pluginDirectory);
  assert.equal(parsed.profile, profile);
  assert.equal(parsed.dsh, electron);
  // The shell's dsh carries its own pnpm, so it tells the installer not to look for one.
  assert.equal(parsed.pnpmFromHost, true);
  // The shell owns its profile, so it lets the installer clear that profile's
  // `node_modules` when pnpm refuses it for coming from another store.
  assert.equal(parsed.reinstallOnStoreMismatch, true);
  assert.equal(parsed.json, true);
  assert.equal(handed.env, env);
  assert.equal(handed.exec, exec);

  // Stopped on purpose: what matters is what it tried to run first.
  assert.equal(outcome.code, 1);
  assert.ok(started.length >= 1, 'the installer ran no command');
  assert.equal(started[0].command, electron, 'only the embedded runtime is started');
  // The profile is absent in the isolated home, so the first command creates it
  // from the web template. The shell's entry comes first: it is what hands dsh
  // the bundled pnpm.
  assert.deepEqual(started[0].args, [EMBEDDED_ENTRY, '--profile', profile, '--from-default-profile', 'web', '--dump-config']);
  assert.equal(started[0].env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(started.every((call) => call.command === electron), true);
  assert.notEqual(outcome.result?.error?.code, 'PNPM_REQUIRED', 'the installer did not stop for a pnpm it was not asked to find');
  // Nothing was written outside the isolated home.
  assert.equal(inspectEmployeePackage(built.output).ok, true);
});

/** What pnpm prints when it refuses a `node_modules` that another pnpm linked from another store. */
const STORE_MISMATCH = [
  'Error: ERR_PNPM_UNEXPECTED_STORE',
  '  ╰─▶ Unexpected store location',
  '  help: The dependencies are currently linked from another store. If you want to use the new store location, reinstall your dependencies with "pnpm install".',
].join('\n');

test("the shell's first run gets past a profile that another pnpm linked: it has told the installer it owns the profile", async (t) => {
  const built = builtPackage(t);
  const inspected = inspectEmployeePackage(built.output);
  // No secret in this test: without the secret file the installer skips
  // provisioning, the way it does on a second run after a successful one.
  for (const { path } of deliveredSecretFiles(built.output)) rmSync(path);
  const { home, electron } = electronStandIn(t, 'forge-contract-foreign-');
  const dshHome = join(home, 'dsh-home');
  const profile = shellProfile();
  // The shell's profile as another pnpm left it: that pnpm's record, and another plugin.
  const profileDir = join(dshHome, 'profiles', profile);
  const modules = join(profileDir, 'node_modules');
  const manifestPath = join(profileDir, 'package.json');
  mkdirSync(modules, { recursive: true });
  writeFileSync(manifestPath, JSON.stringify({ name: `dsh-profile-${profile}`, private: true, dependencies: {}, dsh: { profile: { bundles: [] } } }));
  writeFileSync(join(modules, '.modules.yaml'), JSON.stringify({ storeDir: join(home, 'another-store', 'v10') }));
  mkdirSync(join(modules, 'other-plugin'), { recursive: true });
  const installed = join(modules, ...ENTRY_PACKAGE.split('/'));
  // A host that refuses every package operation while that record is there, and installs otherwise.
  const commands = [];
  const exec = async (bin, args) => {
    assert.equal(bin, electron);
    commands.push(args.join(' '));
    if (args[0] !== 'plugin') return { code: 0, stdout: JSON.stringify({ plugins: [{ name: ENTRY_PACKAGE }] }), stderr: '' };
    if (existsSync(join(modules, '.modules.yaml'))) return { code: 1, stdout: '', stderr: STORE_MISMATCH };
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dependencies = { ...manifest.dependencies, [ENTRY_PACKAGE]: `file:${args[4]}` };
    manifest.dsh.profile.bundles = [...manifest.dsh.profile.bundles, ENTRY_PACKAGE];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: ENTRY_PACKAGE, version: readPrivateRelease(inspected.pluginDirectory).version }));
    return { code: 0, stdout: 'added', stderr: '' };
  };

  const outcome = await initializeProfile({
    assets: { pluginDirectory: inspected.pluginDirectory },
    installer: { runInit: (input) => runInit({ ...input, home }), CAPABILITIES },
    env: { HOME: home, DSH_HOME: dshHome, PATH: '/usr/bin' },
    exec,
    profile,
    dsh: electron,
  });

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  // The same command twice: refused, then let through once the directory was cleared.
  const adds = commands.filter((command) => command.startsWith('plugin'));
  assert.equal(adds.length, 2);
  assert.equal(existsSync(join(modules, '.modules.yaml')), false, "the other pnpm's record is gone");
  assert.equal(existsSync(join(modules, 'other-plugin')), false, 'what that pnpm left was cleared with it');
  assert.equal(existsSync(join(installed, 'package.json')), true, 'the enterprise plugin is installed');
  assert.ok(outcome.warnings.some((line) => line.includes('--reinstall-on-store-mismatch')), 'the conclusion says the directory was cleared');
});

test('every installer capability has a matching argument or desktop entry point', () => {
  // The shell passes only what the list names; a list naming an argument the
  // parser refuses would turn a capability into a BAD_ARGUMENT at first run.
  const base = ['--release', '/release', '--profile', DESKTOP_PROFILE, '--dsh', '/apps/electron'];
  const forms = {
    'pnpm-from-host': [...base, '--pnpm-from-host'],
    'reinstall-on-store-mismatch': [...base, '--reinstall-on-store-mismatch'],
    'pnpm-store': [...base, '--pnpm-store', '/store/v10'],
    engineering: [...base, '--engineering', '/engineering'],
    maintenance: [...base, '--maintenance'],
    'preserve-engineering-state': [...base, '--engineering', '/engineering', '--preserve-engineering-state'],
    'reinstall-without-rollback': [...base, '--maintenance', '--reinstall-without-rollback'],
    'restore-dsh-state': ['--restore-dsh-state', '/snapshot', '--profile', DESKTOP_PROFILE, '--maintenance'],
  };
  // Desktop entry points also cover deferred IAM, CLI registration, deferred toolchain, runtime patch, timings, optional Xiaoyuan, extensions, network zone, setup progress, and toolchain executor.
  assert.deepEqual([...CAPABILITIES], [...Object.keys(forms), 'iam-cli-registration', 'login-path', 'defer-iam-discovery', 'defer-cli', 'split-cli-registration', 'defer-toolchain', 'runtime-patch', 'timings', 'desktop-xiaoyuan', 'extensions', 'network-zone', 'progress', 'toolchain-exec', 'startup-cli']);
  assert.equal(installerArgs([...base, '--network-zone', 'office']).networkZone, 'office');
  assert.equal(typeof repairCli, 'function', 'desktop CLI registration provides a repair entry point');
  assert.equal(typeof exposeCli, 'function', 'desktop CLI registration provides a PATH-only expose entry point');
  assert.equal(typeof prepareStartupCli, 'function', 'the startup CLI entry defers PATH until the verified workspace loads');
  assert.equal(typeof cliRegistrationCurrent, 'function', 'desktop CLI registration provides a read-only readiness probe');
  for (const [capability, argv] of Object.entries(forms)) {
    const parsed = installerArgs(argv);
    assert.ok(parsed !== undefined, `${capability} parses`);
  }
  assert.equal(installerArgs(forms['restore-dsh-state']).restoreDshState, '/snapshot');
  assert.equal(installerArgs(forms['preserve-engineering-state']).preserveEngineeringState, true);
  assert.equal(installerArgs(forms.engineering).preserveEngineeringState, false);
  // The valued capability is validated like every other valued argument.
  assert.throws(() => installerArgs([...base, '--pnpm-store', 'relative/store']), (error) => error.code === 'BAD_ARGUMENT');
  assert.throws(() => installerArgs([...base, '--pnpm-store']), (error) => error.code === 'BAD_ARGUMENT' && /需要一个值/u.test(error.message));
});

test('a store the shell has named is compared before any package operation: the mismatch is healed up front, not reacted to', async (t) => {
  const built = builtPackage(t);
  const inspected = inspectEmployeePackage(built.output);
  for (const { path } of deliveredSecretFiles(built.output)) rmSync(path);
  const { home, electron } = electronStandIn(t, 'forge-contract-preflight-');
  const dshHome = join(home, 'dsh-home');
  const profile = shellProfile();
  const profileDir = join(dshHome, 'profiles', profile);
  const modules = join(profileDir, 'node_modules');
  const manifestPath = join(profileDir, 'package.json');
  // The same foreign profile as the reactive case: another pnpm's record and another plugin.
  mkdirSync(modules, { recursive: true });
  writeFileSync(manifestPath, JSON.stringify({ name: `dsh-profile-${profile}`, private: true, dependencies: {}, dsh: { profile: { bundles: [] } } }));
  writeFileSync(join(modules, '.modules.yaml'), JSON.stringify({ storeDir: join(home, 'another-store', 'v10') }));
  mkdirSync(join(modules, 'other-plugin'), { recursive: true });
  const installed = join(modules, ...ENTRY_PACKAGE.split('/'));
  // A host that would refuse a package operation while the record is there: with the
  // pre-check it never gets the chance, and the test can see that in the commands.
  const commands = [];
  const exec = async (bin, args) => {
    assert.equal(bin, electron);
    commands.push(args.join(' '));
    if (args[0] !== 'plugin') return { code: 0, stdout: JSON.stringify({ plugins: [{ name: ENTRY_PACKAGE }] }), stderr: '' };
    assert.equal(existsSync(join(modules, '.modules.yaml')), false, 'a package operation ran before the mismatch was healed');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    manifest.dependencies = { ...manifest.dependencies, [ENTRY_PACKAGE]: `file:${args[4]}` };
    manifest.dsh.profile.bundles = [...manifest.dsh.profile.bundles, ENTRY_PACKAGE];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, 'package.json'), JSON.stringify({ name: ENTRY_PACKAGE, version: readPrivateRelease(inspected.pluginDirectory).version }));
    return { code: 0, stdout: 'added', stderr: '' };
  };

  const outcome = await initializeProfile({
    assets: { pluginDirectory: inspected.pluginDirectory },
    installer: { runInit: (input) => runInit({ ...input, home }), CAPABILITIES },
    env: { HOME: home, DSH_HOME: dshHome, PATH: '/usr/bin' },
    exec,
    profile,
    dsh: electron,
    // What the shell's probe would have named: a store other than the one the profile records.
    pnpmStore: join(home, 'host-store', 'v10'),
  });

  assert.equal(outcome.code, 0, JSON.stringify(outcome.result));
  // Not one package operation met the foreign record: the healing happened before the first.
  const adds = commands.filter((command) => command.startsWith('plugin'));
  assert.equal(adds.length, 1, 'a single, already-healthy install command');
  assert.match(adds[0], /^plugin --profile heluo-desktop add /u, adds[0]);
  assert.equal(existsSync(join(modules, '.modules.yaml')), false, 'the other pnpm record is gone');
  assert.equal(existsSync(join(modules, 'other-plugin')), false, 'what that pnpm left was cleared with it');
  assert.equal(existsSync(join(installed, 'package.json')), true, 'the enterprise plugin is installed');
  // The conclusion says the pre-check did the healing, so the log reads as what it was.
  assert.ok(outcome.lines.some((line) => line.startsWith('store 预检：profile「heluo-desktop」的 node_modules 由另一个 pnpm store 装入')), outcome.lines.join('\n'));
  assert.ok(outcome.lines.includes(`store 预检：先清空 profiles/${profile}/node_modules（--reinstall-on-store-mismatch）`), outcome.lines.join('\n'));
  assert.ok(outcome.warnings.some((line) => line.startsWith(`warn: store 预检发现不一致，已按 --reinstall-on-store-mismatch 先行清空 profiles/${profile}/node_modules`)), outcome.warnings.join('\n'));
});

test('a verified installer failure reports the configured Discovery target to the shell', async (t) => {
  const built = builtPackage(t);
  const inspected = inspectEmployeePackage(built.output);
  assert.equal(inspected.ok, true);
  const release = readPrivateRelease(inspected.pluginDirectory);
  await assert.rejects(provisionClientSecret({
    profile: { dir: temp(t, 'forge-contract-discovery-') },
    release,
    lines: [],
    fetchImpl: async () => new Response(null, { status: 503 }),
    exec: async () => assert.fail('failed Discovery must stop before provisioning'),
  }), (error) => {
    assert.equal(error.code, 'IAM_DISCOVERY_FAILED');
    assert.deepEqual(readDiagnosisTarget({ reason: error.message }), { url: release.secret.binding.discoveryUrl });
    return true;
  });
});

/** A stand-in of the plugin's own CLI: it writes down what reached it, on its command line and on stdin. */
function witnessingCli(t, home, cli) {
  mkdirSync(dirname(cli), { recursive: true });
  const witnessed = join(home, 'witness.json');
  process.env.FORGE_WITNESS = witnessed;
  t.after(() => { delete process.env.FORGE_WITNESS; });
  writeFileSync(cli, "import { appendFileSync } from 'node:fs';\nlet stdin = '';\nprocess.stdin.setEncoding('utf8');\nprocess.stdin.on('data', (chunk) => { stdin += chunk; });\nprocess.stdin.on('end', () => { appendFileSync(process.env.FORGE_WITNESS, JSON.stringify({ argv: process.argv.slice(1), stdin, store: process.env.HELUO_FORGE_STORE_DIRECTORY }) + '\\n'); if (process.argv.includes('--deliver-secrets')) { for (const entry of JSON.parse(stdin).entries) process.stdout.write(JSON.stringify({ ref: entry.ref, status: 'written' }) + '\\n'); } });\n");
  return witnessed;
}

test('the provisioning command the shell hands the plugin CLI is that CLI itself, not a dsh command line', async (t) => {
  const built = builtPackage(t);
  const inspected = inspectEmployeePackage(built.output);
  const release = readPrivateRelease(inspected.pluginDirectory);
  assert.notEqual(release.secret, null, 'the package the build produces carries an embedded secret');
  assert.deepEqual(release.credentials, [], 'and no secret of another extension');
  const secretPath = release.secret.path;
  const secretBytes = release.secret.bytes;

  const home = mkdtempSync(join(tmpdir(), 'forge-contract-secret-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profileDir = join(home, 'profiles', 'heluo-desktop');
  const cli = join(profileDir, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  const witnessed = witnessingCli(t, home, cli);
  const store = join(home, 'store');

  const status = await provisionClientSecret({
    scriptExec: embeddedScriptExec({ command: process.execPath, profileDir, env: {} }),
    profile: { dir: profileDir },
    release,
    lines: [],
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ issuer: 'http://127.0.0.1:18931', token_endpoint_auth_methods_supported: ['client_secret_post'] }) }),
    storeDirectory: store,
  });

  assert.equal(status.status, 'provisioned');
  assert.equal(Object.hasOwn(status, 'secrets'), false, 'a package with the IAM client secret alone concludes as it always did');
  assert.equal(existsSync(secretPath), false, 'provisioned: the secret file is removed');
  const witness = JSON.parse(readFileSync(witnessed, 'utf8'));
  // The plugin's CLI saw itself first: no dsh entry, no profile name in front of it.
  assert.equal(witness.argv[0], cli);
  assert.deepEqual(witness.argv.slice(1, 3), ['client-secret', 'set']);
  assert.equal(witness.argv.includes(EMBEDDED_ENTRY), false, 'the dsh entry must not reach the plugin CLI');
  assert.equal(witness.argv[witness.argv.indexOf('--issuer') + 1], 'http://127.0.0.1:18931');
  assert.equal(witness.argv[witness.argv.indexOf('--ref') + 1], release.secret.binding.clientSecretRef);
  // The secret reached the CLI as it was shipped, on stdin, byte for byte.
  assert.equal(witness.stdin, secretBytes.toString());
  assert.equal(witness.store, store);
});

test('a secret of another extension reaches the plugin CLI by its reference, after the IAM client secret, through the same executor', async (t) => {
  const built = builtPackage(t, { extensions: ['forge-plugin-xiaoyuan'] });
  const inspected = inspectEmployeePackage(built.output);
  assert.equal(inspected.ok, true, inspected.problems?.join('\n'));
  assert.deepEqual(inspected.secretFiles, [
    `${SHELL_SECRETS_DIRECTORY}/iam-client-secret.txt`,
    `${SHELL_SECRETS_DIRECTORY}/xiaoyuan-dev-pulsar-token.txt`,
    `${SHELL_SECRETS_DIRECTORY}/xiaoyuan-office-pulsar-token.txt`,
  ]);
  assert.deepEqual(inspected.manifest.deliveredSecrets, ['iam.clientSecret', 'xiaoyuan.dev.pulsarToken', 'xiaoyuan.office.pulsarToken']);
  const release = readPrivateRelease(inspected.pluginDirectory);
  assert.notEqual(release.secret, null);
  assert.deepEqual(release.credentials.map(({ ref }) => ref), ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token']);
  const files = [...deliveredSecretFiles(built.output).map(({ path }) => path)];

  const home = mkdtempSync(join(tmpdir(), 'forge-contract-secrets-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const profileDir = join(home, 'profiles', DESKTOP_PROFILE);
  const cli = join(profileDir, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  const witnessed = witnessingCli(t, home, cli);
  const lines = [];
  const store = join(home, 'store');

  const status = await provisionClientSecret({
    scriptExec: embeddedScriptExec({ command: process.execPath, profileDir, env: {} }),
    profile: { dir: profileDir },
    release,
    lines,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ issuer: 'http://127.0.0.1:18931', token_endpoint_auth_methods_supported: ['client_secret_post'] }) }),
    storeDirectory: store,
  });

  assert.equal(status.status, 'provisioned');
  assert.deepEqual(status.secrets, [
    { ref: release.secret.binding.clientSecretRef, status: 'provisioned' },
    { ref: 'xiaoyuan_dev_pulsar_token', status: 'provisioned' },
    { ref: 'xiaoyuan_office_pulsar_token', status: 'provisioned' },
  ]);
  // The IAM client secret keeps its own command; the delivered secrets of this package
  // are written together by one internal batch call through the same executor and store.
  const witnesses = readFileSync(witnessed, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(witnesses.map(({ argv }) => [argv[0], ...argv.slice(1, 3)]), [
    [cli, 'client-secret', 'set'],
    [cli, '--deliver-secrets', '--if-unchanged'],
  ]);
  assert.equal(witnesses[0].argv[witnesses[0].argv.indexOf('--ref') + 1], release.secret.binding.clientSecretRef);
  assert.equal(witnesses[0].stdin, VALUES['plugin.iam.secrets.clientSecret']);
  assert.ok(witnesses[1].argv.includes('--if-unchanged'));
  const delivered = JSON.parse(witnesses[1].stdin);
  assert.equal(delivered.schema, 'heluo-delivered-secrets/1');
  assert.deepEqual(delivered.entries.map(({ ref, valueBase64 }) => [ref, Buffer.from(valueBase64, 'base64').toString('utf8')]), [
    ['xiaoyuan_dev_pulsar_token', PULSAR_SECRETS[0].value],
    ['xiaoyuan_office_pulsar_token', PULSAR_SECRETS[1].value],
  ]);
  // One credential store for all of them, the one the caller named.
  assert.deepEqual([...new Set(witnesses.map(({ store: at }) => at))], [store]);
  assert.equal(files.some(existsSync), false, 'the file of every stored secret is removed');
  for (const ref of ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token']) {
    assert.ok(lines.includes(`密钥「${ref}」：已写入本机凭据库，交付目录内密钥文件已删除`), lines.join('\n'));
  }

  // The shell lets the consumed files go and still identifies the delivery; the installer's reader reports each as consumed.
  const consumed = inspectEmployeePackage(built.output);
  assert.equal(consumed.ok, true, consumed.problems?.join('\n'));
  assert.equal(consumed.secretDeliveryDigest, inspected.secretDeliveryDigest);
  assert.deepEqual(readSecretsDelivery(built.output).entries.map(({ path }) => path), [null, null, null]);
});

test('the shell refuses a secrets directory that is not what its manifest says', (t) => {
  const problemOf = (mutate) => {
    const built = builtPackage(t, { extensions: ['forge-plugin-xiaoyuan'] });
    mutate(built.output);
    const inspected = inspectEmployeePackage(built.output);
    assert.equal(inspected.ok, false, 'the package was accepted');
    return inspected.problems.join('\n');
  };
  // A file under `secrets/` that the manifest does not name.
  assert.match(problemOf((output) => writeFileSync(join(output, SHELL_SECRETS_DIRECTORY, 'extra.txt'), 'smuggled')), /secrets\/extra\.txt is not named by secrets\/secrets-delivery\.json/u);
  // A secret file altered after the digest list was made.
  assert.match(problemOf((output) => writeFileSync(join(output, SHELL_SECRETS_DIRECTORY, 'xiaoyuan-dev-pulsar-token.txt'), 'tampered')), /secrets\/xiaoyuan-dev-pulsar-token\.txt does not match its digest/u);
  // The manifest itself altered.
  assert.match(problemOf((output) => writeFileSync(join(output, SHELL_SECRETS_DIRECTORY, SHELL_DELIVERY_FILE), '{}\n')), /secrets\/secrets-delivery\.json does not match its digest/u);
  // The manifest not covered by the digest list.
  const uncovered = builtPackage(t, { extensions: ['forge-plugin-xiaoyuan'] });
  const sums = join(uncovered.output, 'SHA256SUMS');
  writeFileSync(sums, `${readFileSync(sums, 'utf8').trimEnd().split('\n').filter((line) => !line.endsWith(`  ${SHELL_SECRETS_DIRECTORY}/${SHELL_DELIVERY_FILE}`)).join('\n')}\n`);
  assert.match(inspectEmployeePackage(uncovered.output).problems.join('\n'), /secrets\/secrets-delivery\.json is not covered by SHA256SUMS/u);
  // A secret file named by the manifest but missing from the digest list.
  const unlisted = builtPackage(t, { extensions: ['forge-plugin-xiaoyuan'] });
  const unlistedSums = join(unlisted.output, 'SHA256SUMS');
  writeFileSync(unlistedSums, `${readFileSync(unlistedSums, 'utf8').trimEnd().split('\n').filter((line) => !line.endsWith(`  ${SHELL_SECRETS_DIRECTORY}/xiaoyuan-dev-pulsar-token.txt`)).join('\n')}\n`);
  assert.match(inspectEmployeePackage(unlisted.output).problems.join('\n'), /secrets\/xiaoyuan-dev-pulsar-token\.txt is not covered by SHA256SUMS/u);
});
