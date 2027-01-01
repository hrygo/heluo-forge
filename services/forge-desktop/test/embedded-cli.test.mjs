/**
 * Entry tests of the desktop shell: how the embedded dsh is handed the pnpm
 * the app ships — the one of the bundled runtime, run by its own Node — which
 * is what lets a machine without Node or pnpm install the enterprise plugin.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { EMBEDDED_ENTRY, packageManagerFor, resolveEmbeddedTargetDshVersion, runEmbeddedCli } from '../src/embedded-cli.mjs';
import { ShellError } from '../src/errors.mjs';
import { DSH_ENTRY_PARTS, PRIMARY_RUNTIME_PNPM_PARTS, primaryRuntimeNodeParts } from '../src/layout.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

test('the entry is this module itself, the file the shell starts', () => {
  assert.equal(EMBEDDED_ENTRY, join(HERE, '..', 'src', 'embedded-cli.mjs'));
  assert.equal(existsSync(EMBEDDED_ENTRY), true);
});

test('the package manager is the bundled runtime Node, running the pnpm of the same payload, and nothing more', () => {
  const manager = packageManagerFor({ nodeEntry: '/apps/Resources/primary-runtime/dependencies/node/bin/node', pnpmEntry: '/apps/Resources/primary-runtime/dependencies/pnpm/bin/pnpm.mjs' });
  // Exactly what dsh runs for every package operation: the payload's own
  // interpreter and its pnpm, no PATH lookup, no Electron switch to merge.
  assert.deepEqual(manager, {
    command: '/apps/Resources/primary-runtime/dependencies/node/bin/node',
    args: ['/apps/Resources/primary-runtime/dependencies/pnpm/bin/pnpm.mjs'],
    env: {},
  });
  assert.deepEqual(Object.keys(manager.env), []);
});

test('反向：缺载荷 Node 或缺 pnpm 入口时不给出包管理器', () => {
  const valid = { nodeEntry: '/apps/Resources/primary-runtime/dependencies/node/bin/node', pnpmEntry: '/apps/Resources/primary-runtime/dependencies/pnpm/bin/pnpm.mjs' };
  for (const missing of [{ nodeEntry: undefined }, { nodeEntry: '' }, { pnpmEntry: undefined }, { pnpmEntry: '' }]) {
    assert.throws(
      () => packageManagerFor({ ...valid, ...missing }),
      (error) => error instanceof ShellError && error.code === 'BAD_ARGUMENT',
    );
  }
  // The same two values, given whole, are accepted: it is the missing one that is refused.
  assert.deepEqual(Object.keys(packageManagerFor(valid)), ['command', 'args', 'env']);
});

test('the dsh command line is run once, with the package manager as its only option', async () => {
  const calls = [];
  const loaded = [];
  const runCli = async (options) => {
    calls.push(options);
  };
  await runEmbeddedCli({
    dshEntry: '/apps/Resources/dsh/lib/bin.js',
    nodeEntry: '/apps/Resources/primary-runtime/dependencies/node/bin/node',
    pnpmEntry: '/apps/Resources/primary-runtime/dependencies/pnpm/bin/pnpm.mjs',
    load: async (path) => {
      loaded.push(path);
      return { runCli };
    },
  });
  assert.deepEqual(loaded, ['/apps/Resources/dsh/lib/bin.js']);
  // dsh reads the arguments itself; the only thing added is where pnpm comes from.
  assert.deepEqual(calls, [{
    packageManager: {
      command: '/apps/Resources/primary-runtime/dependencies/node/bin/node',
      args: ['/apps/Resources/primary-runtime/dependencies/pnpm/bin/pnpm.mjs'],
      env: {},
    },
  }]);
});

test('the paired workspace probe loads DSH once and runs both real CLI invocations in order', async (t) => {
  const argv = process.argv;
  const exitCode = process.exitCode;
  t.after(() => { process.argv = argv; process.exitCode = exitCode; });
  const dump = ['--profile', 'heluo-desktop', '--patch', '/fixture/web.yml', '--dump-config'];
  const incoming = [...argv.slice(0, 2), '--heluo-verify', ...dump];
  process.argv = incoming;
  const calls = [];
  const markers = [];
  let loads = 0;
  const input = {
    dshEntry: '/apps/Resources/dsh/lib/bin.js', nodeEntry: 'node', pnpmEntry: 'pnpm',
    load: async () => {
      loads++;
      return { runCli() { calls.push(process.argv.slice(2)); } };
    },
    writeProbe: (marker) => markers.push(marker),
  };
  await runEmbeddedCli(input);
  assert.equal(loads, 1);
  assert.deepEqual(calls, [['--version'], dump]);
  assert.match(markers.join(''), /^heluo-version-ms=\d+\n\nheluo-dump-ms=\d+\n$/u);
  assert.equal(process.argv, incoming);
  input.load = async () => ({ runCli() { process.exitCode = 1; } });
  await assert.rejects(runEmbeddedCli(input), { code: 'HOST_VERSION_UNVERIFIED' });
  assert.equal(process.argv, incoming);
  process.argv = [...argv.slice(0, 2), '--heluo-verify', 'plugin', 'add'];
  await assert.rejects(runEmbeddedCli(input), { code: 'BAD_ARGUMENT' });
});

test('only the IPC workspace Host reports the entry import duration and actual compile cache state', async (t) => {
  const saved = process.argv;
  t.after(() => { process.argv = saved; });
  const sent = [];
  const ipc = Object.assign(new EventEmitter(), { connected: true, send(message, done) { sent.push(message); done(); } });
  const input = {
    dshEntry: '/apps/Resources/dsh/lib/bin.js', nodeEntry: 'node', pnpmEntry: 'pnpm', ipc,
    load: async () => ({ runCli() {} }),
  };
  process.argv = [...saved.slice(0, 2), '--profile', 'heluo-desktop', '--dump-config'];
  await runEmbeddedCli(input);
  assert.deepEqual(sent, []);
  process.argv = [...saved.slice(0, 2), '--profile', 'heluo-desktop', '--no-open'];
  await runEmbeddedCli(input);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'module-loaded');
  assert.equal(typeof sent[0].compileCacheEnabled, 'boolean');
  assert.ok(Number.isSafeInteger(sent[0].hostModuleLoadUs) && sent[0].hostModuleLoadUs >= 0);
  assert.ok(Number.isSafeInteger(sent[0].hostProcessInitMs) && sent[0].hostProcessInitMs >= 0);
  assert.ok(Number.isSafeInteger(sent[0].hostHookSetupMs) && sent[0].hostHookSetupMs >= 0);
});

test('反向：dsh 入口加载失败或不提供命令行入口时拒绝；dsh 自己的失败原样上抛，不被改写', async () => {
  const input = {
    dshEntry: '/apps/Resources/dsh/lib/bin.js',
    nodeEntry: '/apps/Resources/primary-runtime/dependencies/node/bin/node',
    pnpmEntry: '/apps/Resources/primary-runtime/dependencies/pnpm/bin/pnpm.mjs',
  };
  const loading = Object.assign(new Error('Cannot find module'), { code: 'ERR_MODULE_NOT_FOUND' });
  await assert.rejects(runEmbeddedCli({ ...input, load: async () => { throw loading; } }), (error) => error === loading);

  for (const entry of [{}, { runCli: 'function' }, undefined]) {
    await assert.rejects(
      runEmbeddedCli({ ...input, load: async () => entry }),
      (error) => error instanceof ShellError && error.code === 'EMBEDDED_RUNTIME_MISSING',
    );
  }

  // A failure inside dsh keeps its code and its message: it is not turned into a shell code.
  const startup = Object.assign(new Error('profile is locked'), { code: 'ELOCKED' });
  await assert.rejects(runEmbeddedCli({ ...input, load: async () => ({ runCli: async () => { throw startup; } }) }), (error) => error === startup);

  // dsh is loaded before the package manager is checked, and never run without one.
  let loads = 0;
  const runs = [];
  await assert.rejects(
    runEmbeddedCli({ ...input, pnpmEntry: '', load: async () => { loads += 1; return { runCli: (...args) => { runs.push(args); } }; } }),
    (error) => error instanceof ShellError && error.code === 'BAD_ARGUMENT',
  );
  assert.equal(loads, 1);
  assert.deepEqual(runs, []);
});

test('a runtime loaded from inside the archive installs the physical path layer and lazy Office engine hook first, keyed to that archive', async () => {
  const runtime = {
    nodeEntry: '/apps/Resources/primary-runtime/dependencies/node/bin/node',
    pnpmEntry: '/apps/Resources/primary-runtime/dependencies/pnpm/bin/pnpm.mjs',
  };
  const events = [];
  const record = {
    install: (input) => { events.push(['install', input]); },
    installOfficeEngine: (input) => { events.push(['office', input]); },
    load: async () => { events.push(['load']); return { runCli() {} }; },
  };
  await runEmbeddedCli({ ...runtime, dshEntry: '/apps/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js', ...record });
  assert.deepEqual(events, [
    ['install', { archiveRoot: '/apps/Resources/app.asar' }],
    ['office', { resourcesPath: '/apps/Resources' }],
    ['load'],
  ]);

  // A staged tree outside any archive has nothing to translate: physical paths are not installed,
  // and explicit resourcesPath still wires the lazy Office engine hook before loading dsh.
  events.length = 0;
  await runEmbeddedCli({ ...runtime, dshEntry: '/apps/Resources/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js', resourcesPath: '/apps/Resources', ...record });
  assert.deepEqual(events, [['office', { resourcesPath: '/apps/Resources' }], ['load']]);
});

test('importing the entry starts nothing; only the packaged app can run it as a command', async () => {
  // The module was imported by this file: nothing ran, or the test process would have left.
  const source = readFileSync(EMBEDDED_ENTRY, 'utf8');
  assert.match(source, /if \(import\.meta\.main\)/u);
  // Started as a command outside the app there is no resources directory: it refuses, and says why.
  const run = spawnSync(process.execPath, [EMBEDDED_ENTRY, 'plugin', '--profile', 'web', 'add', 'x.tgz'], { encoding: 'utf8', timeout: 20_000 });
  assert.notEqual(run.status, 0, 'the command must not report success');
  assert.match(run.stderr, /ShellError: this entry runs only from the packaged application/u);
  // Both resource paths are the layout's, for this platform and for Windows.
  assert.deepEqual(PRIMARY_RUNTIME_PNPM_PARTS, ['primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs']);
  assert.deepEqual(primaryRuntimeNodeParts('linux'), ['primary-runtime', 'dependencies', 'node', 'bin', 'node']);
  assert.deepEqual(primaryRuntimeNodeParts('win32'), ['primary-runtime', 'dependencies', 'node', 'bin', 'node.exe']);
  assert.deepEqual(DSH_ENTRY_PARTS, ['dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js']);
});

test('upgrade state gate runs before load() and runCli(), snapshots v2 state, and blocks loading on failure', async (t) => {
  const prevExitCode = process.exitCode;
  t.after(() => { process.exitCode = prevExitCode; });

  const dshHome = mkdtempSync(join(tmpdir(), 'heluo-embedded-upgrade-'));
  t.after(() => rmSync(dshHome, { recursive: true, force: true }));
  mkdirSync(join(dshHome, 'storages'), { recursive: true });
  writeFileSync(
    join(dshHome, 'storages', 'workspace.json'),
    JSON.stringify({ unit: { name: 'workspace', version: 2 }, records: { w: 1 } }),
  );

  const order = [];
  const stderrLines = [];
  await runEmbeddedCli({
    dshEntry: '/apps/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js',
    nodeEntry: '/apps/Resources/primary-runtime/dependencies/node/bin/node',
    pnpmEntry: '/apps/Resources/primary-runtime/dependencies/pnpm/bin/pnpm.mjs',
    dshHome,
    targetDshVersion: '0.4.0-rc.2',
    install: () => { order.push('install'); },
    installOfficeEngine: () => { order.push('office'); },
    checkUpgradeState: async (opts) => {
      order.push(`gate:${opts.profile}:${opts.targetDshVersion}`);
    },
    writeStderr: (line) => stderrLines.push(line),
    load: async () => {
      order.push('load');
      return {
        runCli: async () => {
          order.push('runCli');
        },
      };
    },
  });
  assert.deepEqual(order, ['install', 'office', 'gate:heluo-desktop:0.4.0-rc.2', 'load', 'runCli']);
  assert.deepEqual(stderrLines, []);

  // Real default ensureUpgradeState creates verified snapshot before load() runs.
  let snapshotExistedDuringLoad = false;
  await runEmbeddedCli({
    dshEntry: '/apps/Resources/dsh/lib/bin.js',
    nodeEntry: 'node',
    pnpmEntry: 'pnpm',
    dshHome,
    targetDshVersion: '0.4.0-rc.2',
    load: async () => {
      snapshotExistedDuringLoad = existsSync(join(dshHome, 'enterprise-archives', 'dsh-state', 'current.json'));
      return { runCli() {} };
    },
  });
  assert.equal(snapshotExistedDuringLoad, true);

  // Gate failure writes UPGRADE_STATE_FAILED marker to stderr, sets exitCode=1, and never calls load().
  let loadCalledOnFailure = false;
  const failureStderr = [];
  process.exitCode = 0;
  await assert.rejects(
    runEmbeddedCli({
      dshEntry: '/apps/Resources/dsh/lib/bin.js',
      nodeEntry: 'node',
      pnpmEntry: 'pnpm',
      dshHome,
      targetDshVersion: '0.4.0-rc.2',
      checkUpgradeState: async () => {
        throw new ShellError('UPGRADE_STATE_SNAPSHOT_NO_SPACE', 'disk full before DSH load');
      },
      writeStderr: (line) => failureStderr.push(line),
      load: async () => {
        loadCalledOnFailure = true;
        return { runCli() {} };
      },
    }),
    (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_SNAPSHOT_NO_SPACE',
  );
  assert.equal(loadCalledOnFailure, false, 'DSH entry must not be loaded when upgrade gate fails');
  assert.equal(process.exitCode, 1);
  assert.deepEqual(failureStderr, ['UPGRADE_STATE_FAILED UPGRADE_STATE_SNAPSHOT_NO_SPACE: disk full before DSH load\n']);

  // Empty or whitespace-only error message still emits a non-empty UPGRADE_STATE_FAILED detail line.
  const emptyMsgStderr = [];
  process.exitCode = 0;
  await assert.rejects(
    runEmbeddedCli({
      dshEntry: '/apps/Resources/dsh/lib/bin.js',
      nodeEntry: 'node',
      pnpmEntry: 'pnpm',
      dshHome,
      targetDshVersion: '0.4.0-rc.2',
      checkUpgradeState: async () => {
        throw new ShellError('UPGRADE_STATE_UNREADABLE', '   \n  ');
      },
      writeStderr: (line) => emptyMsgStderr.push(line),
      load: async () => ({ runCli() {} }),
    }),
    (error) => error instanceof ShellError && error.code === 'UPGRADE_STATE_UNREADABLE',
  );
  assert.deepEqual(emptyMsgStderr, [
    'UPGRADE_STATE_FAILED UPGRADE_STATE_UNREADABLE: upgrade state snapshot failed; existing data has not been migrated\n',
  ]);
});

test('gate errors with raw filesystem codes are normalized to UPGRADE_STATE_FAILED before stderr and throw', async (t) => {
  const prevExitCode = process.exitCode;
  t.after(() => { process.exitCode = prevExitCode; });
  const cases = [
    [Object.assign(new Error('EACCES: permission denied, open storages/workspace.json'), { code: 'EACCES' }), 'raw error'],
    [new ShellError('EIO', 'disk failure while writing snapshot'), 'ShellError with non-gate code'],
  ];
  for (const [failure, label] of cases) {
    let loadCalled = false;
    const stderr = [];
    process.exitCode = 0;
    await assert.rejects(
      runEmbeddedCli({
        dshEntry: '/apps/Resources/dsh/lib/bin.js',
        nodeEntry: 'node',
        pnpmEntry: 'pnpm',
        dshHome: '/isolated/dsh-home',
        targetDshVersion: '0.4.0-rc.2',
        checkUpgradeState: async () => { throw failure; },
        writeStderr: (line) => stderr.push(line),
        load: async () => {
          loadCalled = true;
          return { runCli() {} };
        },
      }),
      (error) => {
        assert.ok(error instanceof ShellError, label);
        assert.equal(error.code, 'UPGRADE_STATE_FAILED', label);
        assert.equal(error.message, failure.message.replace(/[\r\n]+/gu, ' ').trim(), label);
        return true;
      },
    );
    assert.equal(loadCalled, false, label);
    assert.equal(process.exitCode, 1, label);
    assert.deepEqual(stderr, [`UPGRADE_STATE_FAILED UPGRADE_STATE_FAILED: ${failure.message}\n`], label);
  }
});

test('the default upgrade-state gate runs before an injected load whenever the embedded entry exists', async (t) => {
  const prevExitCode = process.exitCode;
  const prevDshHome = process.env.DSH_HOME;
  const scratch = mkdtempSync(join(tmpdir(), 'heluo-embedded-gate-default-'));
  t.after(() => {
    process.exitCode = prevExitCode;
    if (prevDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDshHome;
    rmSync(scratch, { recursive: true, force: true });
  });
  const dshDir = join(scratch, 'dsh');
  mkdirSync(join(dshDir, 'lib'), { recursive: true });
  const dshEntry = join(dshDir, 'lib', 'bin.js');
  writeFileSync(dshEntry, '// synthetic embedded entry\n');
  writeFileSync(join(dshDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.4.0-rc.2' }));
  const dshHome = join(scratch, 'dsh-home');
  mkdirSync(join(dshHome, 'storages'), { recursive: true });
  writeFileSync(
    join(dshHome, 'storages', 'workspace.json'),
    JSON.stringify({ unit: { name: 'workspace', version: 2 }, records: { w: 1 } }),
  );
  process.env.DSH_HOME = dshHome;
  const order = [];
  await runEmbeddedCli({
    dshEntry,
    nodeEntry: 'node',
    pnpmEntry: 'pnpm',
    installOfficeEngine: () => { order.push('office'); },
    load: async () => {
      order.push(`load:${existsSync(join(dshHome, 'enterprise-archives', 'dsh-state', 'current.json'))}`);
      return { runCli() { order.push('runCli'); } };
    },
  });
  assert.deepEqual(order, [`load:true`, 'runCli']);
  assert.equal(process.exitCode, prevExitCode);
});

test('embedded target DSH version prefers the explicit value, then the adjacent package, then the runtime lock', (t) => {
  const scratch = mkdtempSync(join(tmpdir(), 'heluo-embedded-version-'));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const lockVersion = JSON.parse(readFileSync(join(HERE, '..', 'runtime-lock.json'), 'utf8')).dsh.version;
  const dshDir = join(scratch, 'dsh');
  mkdirSync(join(dshDir, 'lib'), { recursive: true });
  const dshEntry = join(dshDir, 'lib', 'bin.js');

  // No adjacent package and no explicit input: runtime lock is the last resort.
  assert.equal(resolveEmbeddedTargetDshVersion(dshEntry, undefined), lockVersion);
  assert.equal(resolveEmbeddedTargetDshVersion('', '  '), lockVersion);

  // Explicit target always wins over a readable adjacent package.
  writeFileSync(join(dshDir, 'package.json'), JSON.stringify({ version: '0.4.0-rc.2' }));
  assert.equal(resolveEmbeddedTargetDshVersion(dshEntry, ' 0.5.0-exp.1 '), '0.5.0-exp.1');

  // Adjacent package version is used when no explicit target was given.
  writeFileSync(join(dshDir, 'package.json'), JSON.stringify({ version: '0.4.0-rc.2' }));
  assert.equal(resolveEmbeddedTargetDshVersion(dshEntry, undefined), '0.4.0-rc.2');

  // Missing or invalid adjacent version falls back to the runtime lock.
  writeFileSync(join(dshDir, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh' }));
  assert.equal(resolveEmbeddedTargetDshVersion(dshEntry, undefined), lockVersion);
  writeFileSync(join(dshDir, 'package.json'), JSON.stringify({ version: '   ' }));
  assert.equal(resolveEmbeddedTargetDshVersion(dshEntry, undefined), lockVersion);
  writeFileSync(join(dshDir, 'package.json'), '{ not json');
  assert.equal(resolveEmbeddedTargetDshVersion(dshEntry, undefined), lockVersion);
});

