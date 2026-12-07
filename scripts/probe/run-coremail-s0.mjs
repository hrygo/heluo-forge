/** Run the synthetic lifecycle fixture through the repository's locked DSH. */
import assert from 'node:assert/strict';
import { execFile, fork, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { findLaunchUrl } from '../../services/forge-desktop/src/launch-url.mjs';
import { APP_ARCHIVE_PARTS, PRIMARY_RUNTIME_DIR, PRIMARY_RUNTIME_VARIABLE, primaryRuntimeNodeParts } from '../../services/forge-desktop/src/layout.mjs';
import { INSTANCE_HEADER, requestService } from './fixtures/coremail-s0/shared-service.mjs';

const fixture = new URL('./fixtures/coremail-s0/', import.meta.url);
const pin = (name) => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8').trim();
const nodeVersion = `v${pin('.node-version')}`;
const dshVersion = pin('.dsh-version');
const profiles = ['web', 'heluo-desktop'];
const exec = promisify(execFile);

function launcherFor(command, desktop) {
  if (!desktop) return { command, prefix: [], env: {}, runtimeNode: process.execPath };
  const resources = process.platform === 'darwin'
    ? resolve(dirname(command), '..', 'Resources')
    : join(dirname(command), 'resources');
  const archive = join(resources, ...APP_ARCHIVE_PARTS);
  assert.ok(existsSync(archive), 'the packaged application is missing app.asar');
  return {
    command,
    prefix: [join(archive, 'src', 'embedded-cli.mjs')],
    runtimeNode: join(resources, ...primaryRuntimeNodeParts()),
    env: { ELECTRON_RUN_AS_NODE: '1', [PRIMARY_RUNTIME_VARIABLE]: join(resources, PRIMARY_RUNTIME_DIR) },
  };
}

function environment(home) {
  const temp = join(home, 'temp');
  mkdirSync(temp, { recursive: true });
  return {
    PATH: [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter),
    HOME: home,
    USERPROFILE: home,
    DSH_HOME: join(home, 'dsh-home'),
    APPDATA: join(home, 'appdata'),
    LOCALAPPDATA: join(home, 'localappdata'),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_STATE_HOME: join(home, 'state'),
    DSH_TELEMETRY_MODE: 'DISABLED',
    DSH_PERMISSION_MODE: 'workspace-write',
    TMPDIR: temp,
    TMP: temp,
    TEMP: temp,
    SystemRoot: process.env.SystemRoot,
  };
}

function probeRuntimeSqlite(node, env) {
  const probe = `
    import { DatabaseSync } from 'node:sqlite';
    const database = new DatabaseSync(':memory:');
    try {
      database.exec('CREATE TABLE probe (value INTEGER); INSERT INTO probe VALUES (42)');
      const result = database.prepare('SELECT value, sqlite_version() AS sqlite FROM probe').get();
      if (result?.value !== 42) throw new Error('SQLite readback mismatch');
      console.log(JSON.stringify({ node: process.version, sqlite: result.sqlite }));
    } finally {
      database.close();
    }
  `;
  const result = spawnSync(node, ['--input-type=module', '--eval', probe], {
    env, encoding: 'utf8', timeout: 30_000, windowsHide: true,
  });
  assert.equal(result.status, 0, 'the selected standalone Node could not run node:sqlite');
  const versions = JSON.parse(result.stdout);
  assert.equal(versions.node, nodeVersion, 'standalone Node differs from the repository pin');
  assert.match(versions.sqlite, /^\d+\.\d+\.\d+$/u, 'the SQLite engine did not report a version');
  return versions.sqlite;
}

function profileFiles(root) {
  return ['package.json', 'cordis.yml', 'cordis.patch.yml'].map((name) =>
    createHash('sha256').update(readFileSync(join(root, name))).digest('hex'));
}

async function withDeadline(promise, timeout, message) {
  const timer = new AbortController();
  try {
    return await Promise.race([
      promise,
      sleep(timeout, undefined, { signal: timer.signal }).then(() => assert.fail(message)),
    ]);
  } finally {
    timer.abort();
  }
}

function observeExit(child) {
  return new Promise((done) => {
    child.once('error', () => done({ spawnFailure: true }));
    child.once('exit', (code, signal) => done({ code, signal }));
  });
}

async function stopChild(child, exited, graceMs = 2_500, signalFirst = true) {
  if (signalFirst && child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  const grace = new AbortController();
  try {
    if (await Promise.race([exited.then(() => false), sleep(graceMs, true, { signal: grace.signal })])) {
      child.kill('SIGKILL');
      await exited;
    }
  } finally {
    grace.abort();
  }
}

async function runBrowserDriver(chromium, args, env, { address, signal } = {}) {
  const driver = fileURLToPath(new URL('browser.py', fixture));
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const browserResult = exec(python, [driver, chromium, ...args], {
    env, signal, timeout: 38_000, windowsHide: true,
  });
  browserResult.child.stdin.on('error', () => {}); // The driver may exit before it reads the address.
  browserResult.child.stdin.end(address === undefined ? '' : `${address.href}\n`);
  try {
    const { stdout } = await browserResult;
    return JSON.parse(stdout);
  } catch (error) {
    const reason = error.stderr?.match(/^Coremail browser probe: ([\w-]+)$/mu)?.[1];
    const diagnostic = error.stderr?.match(/^Coremail launch diagnostic: ([\w -]+)$/mu)?.[1];
    const detail = diagnostic === undefined ? '' : ` (${diagnostic})`;
    throw new Error(`Chromium lifecycle probe failed${reason ? ` at ${reason}` : ''}${detail}`);
  }
}

function probeBrowser(chromium, address, phaseDir, env, signal, verifySurvivor) {
  const flags = verifySurvivor ? ['--peer-withdrawal'] : [];
  return runBrowserDriver(chromium, [phaseDir, ...flags], env, { address, signal });
}

function initializeProfile(launcher, home, profile, chromium, { runtimeHome = home, dshHome, shared, activationGuards } = {}) {
  const cwd = join(home, 'workspace');
  mkdirSync(cwd, { recursive: true });
  const resultFile = join(home, 'result.json');
  const disabledMarker = join(home, 'disabled-executed');
  const phaseDir = chromium === undefined ? undefined : join(home, 'browser-phases');
  if (phaseDir) mkdirSync(phaseDir);
  const env = {
    ...environment(runtimeHome),
    FORGE_COREMAIL_S0_RESULT: resultFile,
    FORGE_COREMAIL_S0_DISABLED_MARKER: disabledMarker,
    FORGE_COREMAIL_S0_BROWSER_PHASES: phaseDir,
    FORGE_COREMAIL_S0_ACTIVATION_GUARDS: activationGuards ? '1' : undefined,
  };
  if (dshHome !== undefined) env.DSH_HOME = dshHome;
  const profileArgs = ['--profile', profile, ...(profile === 'web' ? [] : ['--from-default-profile', 'web'])];
  const setup = spawnSync(launcher.command, [...launcher.prefix, ...profileArgs, '--dump-config'], {
    cwd, env: { ...env, ...launcher.env }, stdio: 'ignore', timeout: 15_000,
  });
  assert.equal(setup.status, 0, `could not initialize ${profile}`);
  const root = join(env.DSH_HOME, 'profiles', profile);
  return { home, cwd, env, profile, root, resultFile, disabledMarker, phaseDir, shared, activationGuards };
}

async function probeProfile(launcher, setup, chromium, signal) {
  const { home, cwd, env, profile, root, resultFile, disabledMarker, phaseDir, shared, activationGuards } = setup;
  const nativePatch = join(root, 'cordis.patch.yml');
  const initialPatch = readFileSync(nativePatch, 'utf8').split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n').trim();
  const row = '- insert:\n    - id: forge-coremail-s0-native-disabled\n' +
    `      name: ${JSON.stringify(new URL('native-disabled.mjs', fixture).href)}\n      disabled: true\n`;
  assert.equal(initialPatch, '[]', 'the isolated DSH profile already has a custom patch');
  writeFileSync(nativePatch, row);
  const overlay = join(home, 'observer.patch.yml');
  writeFileSync(overlay, '- insert:\n    - id: forge-coremail-s0-observer\n' +
    `      name: ${JSON.stringify(new URL('observer.mjs', fixture).href)}\n`);
  const before = profileFiles(root);
  const profileArgs = ['--profile', profile, '--patch', overlay, '--host', '127.0.0.1', '--port', '0', '--no-open'];
  const daemon = spawn(launcher.command, [...launcher.prefix, ...profileArgs], {
    cwd,
    env: { ...env, ...launcher.env, FORGE_COREMAIL_S0_SHARED: shared === undefined ? undefined : JSON.stringify(shared) },
    stdio: ['ignore', chromium === undefined ? 'ignore' : 'pipe', 'ignore'],
  });
  const exited = observeExit(daemon);
  let browser;
  try {
    if (chromium !== undefined) {
      let address;
      let buffer = '';
      daemon.stdout.on('data', (chunk) => {
        if (address) return;
        buffer = (buffer + chunk).slice(-16_384);
        if (!buffer.endsWith('\n')) return;
        try {
          address = findLaunchUrl(buffer);
        } catch {
          // Do not include the authenticated address in diagnostics.
        }
      });
      const launchDeadline = Date.now() + 12_000;
      while (!address && daemon.exitCode === null && Date.now() < launchDeadline) await sleep(25, undefined, { signal });
      assert.ok(address, `${profile} did not announce its loopback browser URL`);
      browser = await probeBrowser(chromium, address, phaseDir, env, signal, shared?.verifySurvivor);
    }
    const deadline = Date.now() + (signal ? 45_000 : 15_000);
    while (!existsSync(resultFile) && daemon.exitCode === null && Date.now() < deadline) await sleep(60, undefined, { signal });
    assert.ok(existsSync(resultFile), `${profile} did not produce a probe result`);
    if (shared?.hostExit) {
      assert.equal(daemon.kill('SIGTERM'), true, `${profile} did not accept the stop request`);
      assert.deepEqual(await withDeadline(exited, 5_000, `${profile} did not stop after SIGTERM`),
        { code: 0, signal: null }, `${profile} did not shut down normally`);
    }
  } finally {
    await stopChild(daemon, exited);
  }
  const result = JSON.parse(readFileSync(resultFile, 'utf8'));
  assert.equal(result.ok, true, result.error);
  if (activationGuards) assert.equal(result.activationGuards?.syntheticPorts, true);
  assert.equal(result.pid, daemon.pid);
  assert.equal(result.node, nodeVersion);
  assert.equal(existsSync(disabledMarker), false);
  assert.deepEqual(profileFiles(root), before);
  const { ok, pid, node, ...facts } = result;
  return {
    profile, ...facts, sameHost: true, profileFilesUnchanged: true, disabledPluginExecuted: false,
    ...(browser === undefined ? {} : { browser }),
  };
}

async function probeSharedProfiles(launcher, temp, chromium, { hostExit, attachmentFailure, lateActivation, managedFixture }) {
  const managed = managedFixture !== undefined;
  const managedRoot = managed ? join(temp, 'managed-fixture') : undefined;
  if (managed) mkdirSync(managedRoot, { mode: 0o700 });
  const service = fork(new URL(managed ? 'managed-service.mjs' : 'shared-service.mjs', fixture),
    managed ? [managedFixture, managedRoot] : [], {
    env: {
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
      ...(managed ? { PATH: [dirname(process.execPath), process.env.PATH].filter(Boolean).join(delimiter) } : {}),
    },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const exited = observeExit(service);
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  if (managed) {
    process.once('SIGINT', cancel);
    process.once('SIGTERM', cancel);
  }
  const tasks = [];
  try {
    const tickets = profiles.map(() => randomUUID());
    const replacementTicket = lateActivation ? randomUUID() : undefined;
    const ready = Promise.race([
      once(service, 'message', { signal }).then(([message]) => message),
      exited.then(() => assert.fail('shared service exited before readiness')),
    ]);
    service.send(lateActivation ? { tickets: [...tickets, replacementTicket], delayedTicket: tickets[0] } : tickets);
    const readiness = await withDeadline(ready, managed ? 30_000 : 5_000, 'shared service did not listen');
    const port = managed ? readiness?.port : readiness;
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'invalid fixture port');
    let dshHome;
    if (managed) {
      dshHome = readiness.dshHome;
      assert.ok(typeof dshHome === 'string' && isAbsolute(dshHome), 'invalid fixture DSH home');
      const inside = relative(realpathSync(managedRoot), dshHome);
      assert.ok(inside && inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside),
        'the fixture DSH home must belong to this run');
    }
    const address = `http://127.0.0.1:${port}/`;
    const runtimeHome = join(temp, 'shared-home');
    const connections = profiles.map((profile, index) => ({
      address,
      ticket: tickets[index],
      checkpoints: join(temp, profile, 'shared-phases'),
      verifySurvivor: index === 1,
      hostExit,
      attachmentFailure,
      failAttachment: attachmentFailure && index === 0,
      ...(managed ? { managed: true } : {}),
      ...(lateActivation && index === 0 ? { lateActivation: true, replacementTicket } : {}),
    }));
    for (const { checkpoints } of connections) mkdirSync(checkpoints, { recursive: true });
    const setups = profiles.map((profile, index) => initializeProfile(
      launcher, join(temp, profile), profile, chromium, { runtimeHome, dshHome, shared: connections[index] },
    ));
    const responseHeld = lateActivation ? once(service, 'message', { signal }) : null;
    const workerStopped = managed ? Promise.race([
      once(service, 'message', { signal }).catch(() => []),
      exited.then(() => []),
    ]) : null;
    for (const setup of setups) tasks.push(probeProfile(launcher, setup, chromium, signal));

    async function waitFor(connection, phase) {
      const path = join(connection.checkpoints, `${phase}.ready`);
      const deadline = Date.now() + 25_000;
      while (!existsSync(path) && Date.now() < deadline) await sleep(25, undefined, { signal });
      assert.ok(existsSync(path), `profile did not reach shared ${phase}`);
    }
    const proceed = (connection, phase) => writeFileSync(join(connection.checkpoints, `${phase}.ack`), '');
    let expectedInstance = managed ? undefined : String(service.pid);
    async function verifyRequest(connection, expected) {
      const response = await requestService(connection);
      const instance = response.headers.get(INSTANCE_HEADER);
      await response.body?.cancel();
      assert.equal(response.status, expected, 'shared service admitted the wrong holder');
      if (expected === 200) {
        if (managed) {
          assert.ok(/^[1-9]\d*$/u.test(instance ?? '') && Number.isSafeInteger(Number(instance)) && instance !== String(service.pid),
            'the managed worker did not report its process identity');
          expectedInstance ??= instance;
        }
        assert.equal(instance, expectedInstance, 'profiles did not reach the same process');
      }
    }

    const [web, desktop] = connections;
    const replacement = { address, ticket: replacementTicket };
    const verify = async () => {
      if (lateActivation) {
        const [message] = await withDeadline(responseHeld, 25_000, 'the old service reply was not held');
        assert.deepEqual(message, { type: 'lease-response-held' });
        await Promise.all([waitFor(web, 'late-pending'), waitFor(desktop, 'mounted')]);
        await Promise.all(connections.map((connection) => verifyRequest(connection, 200)));
        proceed(web, 'late-pending');

        await waitFor(web, 'replacement-mounted');
        await Promise.all([verifyRequest(web, 200), verifyRequest(replacement, 200), verifyRequest(desktop, 200)]);
        service.send({ type: 'release-lease-response' });
        proceed(web, 'replacement-mounted');
        await waitFor(web, 'late-compensated');
        await Promise.all([verifyRequest(web, 403), verifyRequest(replacement, 200), verifyRequest(desktop, 200)]);
        proceed(web, 'late-compensated');
      } else if (attachmentFailure) {
        await Promise.all(connections.map((connection) => waitFor(connection, 'lease-ready')));
        await Promise.all(connections.map((connection) => verifyRequest(connection, 200)));
        proceed(desktop, 'lease-ready');
        await waitFor(desktop, 'mounted');
        proceed(web, 'lease-ready');
      } else {
        await Promise.all(connections.map((connection) => waitFor(connection, 'mounted')));
        await Promise.all(connections.map((connection) => verifyRequest(connection, 200)));
        proceed(web, 'mounted');
      }
      if (hostExit) {
        await waitFor(web, 'disposing');
        proceed(web, 'disposing');
        await tasks[0];
      } else await waitFor(web, 'withdrawn');
      await Promise.all([verifyRequest(web, 403), verifyRequest(desktop, 200)]);
      if (lateActivation) await verifyRequest(replacement, 403);
      proceed(desktop, 'mounted');
      if (hostExit) {
        await waitFor(desktop, 'disposing');
        proceed(desktop, 'disposing');
        await tasks[1];
      } else await waitFor(desktop, 'withdrawn');
      if (managed) {
        const [message] = await withDeadline(workerStopped, 12_000, 'managed worker survived the final release');
        assert.deepEqual(message, { type: 'worker-stopped' });
      } else {
        assert.deepEqual(await withDeadline(exited, 5_000, 'shared service survived the final release'), { code: 0, signal: null });
      }
      await assert.rejects(() => requestService(desktop), 'the stopped synthetic service still accepted a connection');
      if (!hostExit) for (const connection of connections) proceed(connection, 'withdrawn');
    };
    const [evidence] = await Promise.all([Promise.all(tasks), verify()]);
    if (managed) {
      // The fixture owns the shared DSH home and removes it on EOF. Wait
      // for both profile readbacks before allowing it to close.
      service.send({ type: 'finish' });
      assert.deepEqual(await withDeadline(exited, 8_000, 'managed fixture did not close'), { code: 0, signal: null });
      assert.ok(!existsSync(dshHome), 'managed fixture left its DSH home behind');
    }
    const peerPhase = hostExit ? 'peer-exited' : 'peer-withdrawn';
    assert.equal(evidence[1].phases.filter(({ phase }) => phase === peerPhase).length, 1);
    if (attachmentFailure) assert.equal(evidence[0].attachmentFailureCompensated, true);
    if (lateActivation) assert.equal(evidence[0].lateActivationCompensated, true);
    return evidence;
  } finally {
    controller.abort();
    await Promise.allSettled(tasks);
    if (managed) {
      if (service.connected) service.disconnect();
      await stopChild(service, exited, 8_000, false);
      process.removeListener('SIGINT', cancel);
      process.removeListener('SIGTERM', cancel);
    } else {
      await stopChild(service, exited);
    }
  }
}

function managedFixturePath(path) {
  if (path === undefined) return undefined;
  try {
    if (isAbsolute(path) && lstatSync(path).isFile()) return realpathSync(path);
  } catch {
    // Keep the rejected path out of the diagnostic.
  }
  assert.fail('--managed-fixture requires an absolute path to a local fixture file');
}

async function main() {
  assert.equal(process.version, nodeVersion);
  const { values, positionals } = parseArgs({
    options: {
      'browser-preflight': { type: 'boolean' },
      chromium: { type: 'string' },
      desktop: { type: 'boolean' },
      shared: { type: 'boolean' },
      'host-exit': { type: 'boolean' },
      'attachment-failure': { type: 'boolean' },
      'late-activation': { type: 'boolean' },
      'activation-guards': { type: 'boolean' },
      'managed-fixture': { type: 'string' },
    },
    allowPositionals: true,
  });
  const chromium = values.chromium === undefined ? undefined : resolve(values.chromium);
  const hostExit = values['host-exit'] === true;
  const attachmentFailure = values['attachment-failure'] === true;
  const lateActivation = values['late-activation'] === true;
  const activationGuards = values['activation-guards'] === true;
  assert.ok(!activationGuards || (!values.shared && !values['browser-preflight'] && chromium === undefined),
    '--activation-guards requires isolated profiles without shared service or Chromium');
  assert.ok(!hostExit || (values.shared && chromium === undefined && process.platform !== 'win32'),
    '--host-exit requires --shared, no Chromium driver, and a POSIX host with graceful SIGTERM delivery');
  assert.ok(!attachmentFailure || (values.shared && !hostExit && chromium === undefined),
    '--attachment-failure requires --shared without --host-exit or a Chromium driver');
  assert.ok(!lateActivation || (values.shared && !hostExit && !attachmentFailure && chromium === undefined),
    '--late-activation requires --shared and cannot use another fault mode, --host-exit, or a Chromium driver');
  assert.ok(values['managed-fixture'] === undefined || (values.shared && !lateActivation),
    '--managed-fixture requires --shared without --late-activation');
  const managedFixture = managedFixturePath(values['managed-fixture']);
  const temp = mkdtempSync(join(tmpdir(), 'forge-coremail-s0-'));
  try {
    if (values['browser-preflight']) {
      assert.ok(chromium && positionals.length === 0 && !values.desktop && !values.shared,
        'usage: node scripts/probe/run-coremail-s0.mjs --chromium <path> --browser-preflight');
      const result = await runBrowserDriver(chromium, ['--preflight'], environment(temp));
      console.log(JSON.stringify(result));
      return;
    }
    assert.equal(positionals.length, 1, 'usage: node scripts/probe/run-coremail-s0.mjs <path-to-locked-dsh-or-desktop-executable> [--desktop] [--activation-guards|--chromium <path>|--shared [--managed-fixture <path>] [--host-exit|--attachment-failure|--late-activation]]');
    const launcher = launcherFor(resolve(positionals[0]), values.desktop);
    const versionHome = join(temp, 'version');
    mkdirSync(versionHome);
    const versionEnv = environment(versionHome);
    const sqlite = probeRuntimeSqlite(launcher.runtimeNode, versionEnv);
    // The first launch from a freshly mounted disk image can take more than 10 seconds.
    const version = spawnSync(launcher.command, [...launcher.prefix, '--version'], {
      env: { ...versionEnv, ...launcher.env }, encoding: 'utf8', timeout: 30_000,
    });
    assert.equal(version.status, 0, 'unable to query the DSH version');
    assert.equal(version.stdout.trim(), dshVersion, 'DSH differs from the repository pin');
    const evidence = [];
    if (values.shared) {
      evidence.push(...await probeSharedProfiles(launcher, temp, chromium, { hostExit, attachmentFailure, lateActivation, managedFixture }));
    } else {
      for (const profile of profiles) {
        const setup = initializeProfile(launcher, join(temp, profile), profile, chromium, { activationGuards });
        evidence.push(await probeProfile(launcher, setup, chromium));
      }
    }
    const shared = values.shared ? {
      sameServiceProcess: true, withdrawnHolderStatus: 403, serviceExitedAfterFinalRelease: true,
      ...(managedFixture === undefined ? {} : { managedFixture: true }),
      ...(hostExit ? { gracefulHostExit: true } : {}),
      ...(attachmentFailure ? { healthyBeforeAttachmentFailure: true, failureReleasedOnlyItsHolder: true } : {}),
      ...(lateActivation ? { oldResponseAfterReplacementMounted: true, replacementSurvivedCompensation: true } : {}),
    } : undefined;
    const launchMode = values.desktop ? 'desktop' : 'command';
    console.log(JSON.stringify({ schema: 'heluo-coremail-s0/1', launchMode, dsh: dshVersion, node: nodeVersion, sqlite, shared, evidence }, null, 2));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

await main();
