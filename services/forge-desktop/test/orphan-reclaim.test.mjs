import assert from 'node:assert/strict';
import test from 'node:test';

import { createOrphanReclaimer } from '../src/orphan-reclaim.mjs';

/** The command line of the shell's own profile process, as `ps -o command=` reports it. */
const MACOS_CMDLINE = '/apps/Heluo Forge Enterprise.app/Contents/MacOS/heluo-forge-enterprise /apps/Heluo Forge Enterprise.app/Contents/Resources/app.asar/embedded-cli.mjs --profile heluo-desktop --host 127.0.0.1 --port 30810 --no-open';
/** A stranger on the same port, and a PID the operating system handed out again. */
const THIRD_PARTY_CMDLINE = 'python3 -m http.server 30810 --bind 127.0.0.1';
const REUSED_PID_CMDLINE = '/usr/sbin/some-proxy --config /etc/proxy.conf --profile web --port 30810';
const WINDOWS_CMDLINE = '"C:\\Program Files\\Heluo Forge Enterprise\\heluo-forge-enterprise.exe" "C:\\Program Files\\Heluo Forge Enterprise\\resources\\app.asar\\embedded-cli.mjs" --profile heluo-desktop --host 127.0.0.1 --port 30810 --no-open';
const WINDOWS_EXEC_PATH = 'C:\\Program Files\\Heluo Forge Enterprise\\heluo-forge-enterprise.exe';
const OWNERSHIP = { profile: 'heluo-desktop', port: '30810', entryBasename: 'embedded-cli.mjs', execBasename: 'heluo-forge-enterprise' };
const LEASE = (pid) => ({ schema: 1, pid, profile: 'heluo-desktop', port: '30810', execPath: '/apps/heluo-forge-enterprise', startedAt: '2026-12-09T08:00:00.000Z' });

/** A lease store the tests hold the record of. */
function leaseStore(initial = null) {
  const state = { record: initial, clears: 0 };
  return {
    state,
    load: () => state.record,
    save: (record) => {
      state.record = record;
      return true;
    },
    clear: () => {
      state.clears += 1;
      state.record = null;
      return true;
    },
  };
}

/** A signal probe that records every signal and models a process that dies on SIGTERM unless it ignores it. */
function fakeSignal({ surviveTerm = false, eperm = false } = {}) {
  const signals = [];
  let alive = true;
  return {
    signals,
    alive: () => (alive ? 'alive' : 'gone'),
    signal: (pid, sig) => {
      signals.push([pid, sig]);
      if (sig === 0) {
        if (!alive) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
        if (eperm) throw Object.assign(new Error('not permitted'), { code: 'EPERM' });
        return;
      }
      if (sig === 'SIGTERM' && !surviveTerm) alive = false;
      if (sig === 'SIGKILL') alive = false;
    },
  };
}

/** Answers for the POSIX probes: who listens, and what each pid's command line is. */
function fakeRunPosix({ listeners = null, processes = {} } = {}, calls = []) {
  return {
    calls,
    run: async (command, args) => {
      calls.push([command, ...args]);
      if (command === 'lsof') {
        if (typeof listeners === 'string') return { code: 0, stdout: listeners, stderr: '' };
        return listeners ?? { code: 1, stdout: '', stderr: '' };
      }
      if (command === 'ss') {
        if (typeof listeners === 'string') return { code: 0, stdout: listeners, stderr: '' };
        return { code: 1, stdout: '', stderr: '' };
      }
      if (command === 'ps') {
        const answer = processes[args[1]];
        return answer ?? { code: 1, stdout: '', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  };
}

/** Answers for the Windows probes: the PowerShell scripts and the taskkill call. */
function fakeRunWindows({ listeners = '', processes = {}, taskkill = { code: 0, stdout: '', stderr: '' } } = {}, calls = []) {
  return {
    calls,
    run: async (command, args) => {
      calls.push([command, ...args]);
      if (command.endsWith('taskkill.exe')) return taskkill;
      const script = args.at(-1);
      if (script.includes('Get-NetTCPConnection')) return { code: 0, stdout: listeners, stderr: '' };
      if (script.includes('Get-CimInstance')) {
        const answer = processes[script.match(/ProcessId=(\d+)/u)?.[1]];
        return answer ?? { code: 1, stdout: '', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  };
}

const NOWAIT = { setTimer: (fn) => fn() };

function reclaimer(input) {
  return createOrphanReclaimer({ profile: 'heluo-desktop', port: '30810', entryBasename: 'embedded-cli.mjs', execBasename: 'heluo-forge-enterprise', ...input });
}

test('a lease that names nothing to act on is answered without any probe', async () => {
  for (const store of [leaseStore(null), leaseStore({ ...LEASE(1) }), leaseStore({ ...LEASE(process.pid), profile: 'heluo-desktop' })]) {
    const outcome = await reclaimer({ store, alive: () => 'alive' }).reclaimFromLease();
    assert.equal(outcome.status, 'none');
  }
  const probed = [];
  const outcome = await reclaimer({
    store: leaseStore({ ...LEASE(4321), profile: 'web' }), alive: () => 'alive',
    run: async (...args) => {
      probed.push(args);
      return { code: 0, stdout: MACOS_CMDLINE, stderr: '' };
    },
  }).reclaimFromLease();
  assert.equal(outcome.status, 'none', 'a lease of another profile is not this module\'s to act on');
  assert.deepEqual(probed, []);
});

test('a stale lease is dropped without any signal', async () => {
  const store = leaseStore(LEASE(1234));
  const sig = fakeSignal();
  const outcome = await reclaimer({ store, alive: () => 'gone', signal: sig.signal }).reclaimFromLease();
  assert.deepEqual(outcome, { status: 'gone', pid: 1234, source: 'lease' });
  assert.equal(store.state.clears, 1);
  assert.deepEqual(sig.signals, []);
});

test('a PID the operating system reused is never signalled, and its lease record goes', async () => {
  const store = leaseStore(LEASE(1234));
  const sig = fakeSignal();
  const { run, calls } = fakeRunPosix({ processes: { 1234: { code: 0, stdout: REUSED_PID_CMDLINE, stderr: '' } } });
  const outcome = await reclaimer({ store, alive: () => 'alive', signal: sig.signal, run, ...NOWAIT }).reclaimFromLease();
  assert.deepEqual(outcome, { status: 'not-owned', pid: 1234, source: 'lease' });
  assert.equal(store.state.clears, 1);
  assert.deepEqual(sig.signals, [], 'no signal of any kind may be sent on a reused PID');
  assert.deepEqual(calls, [['ps', '-p', '1234', '-o', 'command=']]);
});

test('a verified leftover is asked to leave, and its lease is dropped once it is gone', async () => {
  const store = leaseStore(LEASE(1234));
  const sig = fakeSignal();
  const outcome = await reclaimer({
    store, alive: sig.alive, signal: sig.signal,
    run: fakeRunPosix({ processes: { 1234: { code: 0, stdout: MACOS_CMDLINE, stderr: '' } } }).run,
    terminateGraceMs: 300, pollStepMs: 150, ...NOWAIT,
  }).reclaimFromLease();
  assert.deepEqual(outcome, { status: 'reclaimed', pid: 1234, source: 'lease' });
  assert.deepEqual(sig.signals, [[1234, 'SIGTERM']]);
  assert.equal(store.state.clears, 1);
});

test('a leftover that ignores SIGTERM is escalated to SIGKILL within the grace budget', async () => {
  const sig = fakeSignal({ surviveTerm: true });
  const outcome = await reclaimer({
    store: leaseStore(LEASE(1234)), alive: sig.alive, signal: sig.signal,
    run: fakeRunPosix({ processes: { 1234: { code: 0, stdout: MACOS_CMDLINE, stderr: '' } } }).run,
    terminateGraceMs: 300, pollStepMs: 150, forceGraceMs: 300, ...NOWAIT,
  }).reclaimFromLease();
  assert.equal(outcome.status, 'reclaimed');
  assert.deepEqual(sig.signals, [[1234, 'SIGTERM'], [1234, 'SIGKILL']]);
});

test('a leftover that survives both signals is reported, and the conflict stands', async () => {
  const store = leaseStore(LEASE(1234));
  const signals = [];
  const outcome = await reclaimer({
    store, alive: () => 'alive', signal: (pid, s) => { signals.push([pid, s]); },
    run: fakeRunPosix({ processes: { 1234: { code: 0, stdout: MACOS_CMDLINE, stderr: '' } } }).run,
    terminateGraceMs: 300, pollStepMs: 150, forceGraceMs: 300, ...NOWAIT,
  }).reclaimFromLease();
  assert.deepEqual(outcome, { status: 'timeout', pid: 1234, source: 'lease' });
  assert.deepEqual(signals, [[1234, 'SIGTERM'], [1234, 'SIGKILL']]);
  assert.equal(store.state.clears, 0, 'the lease stays: a retry may yet reclaim it');
});

test('a process that cannot be signalled is reported and left alone', async () => {
  const store = leaseStore(LEASE(1234));
  const outcome = await reclaimer({ store, alive: () => 'denied' }).reclaimFromLease();
  assert.deepEqual(outcome, { status: 'denied', pid: 1234, source: 'lease' });
  assert.equal(store.state.clears, 0);
});

test('a leftover whose command line cannot be read is reported and left alone', async () => {
  const store = leaseStore(LEASE(1234));
  const sig = fakeSignal();
  const outcome = await reclaimer({
    store, alive: sig.alive, signal: sig.signal, run: fakeRunPosix({}).run, ...NOWAIT,
  }).reclaimFromLease();
  assert.deepEqual(outcome, { status: 'unavailable', pid: 1234, source: 'lease' });
  assert.equal(store.state.clears, 0);
  assert.deepEqual(sig.signals, []);
});

test('whoever listens on the fixed port is reclaimed when the ownership proof passes', async () => {
  const sig = fakeSignal();
  const { run, calls } = fakeRunPosix({
    listeners: '1234\n1234\n',
    processes: { 1234: { code: 0, stdout: MACOS_CMDLINE, stderr: '' } },
  });
  const outcome = await reclaimer({ alive: sig.alive, signal: sig.signal, run, terminateGraceMs: 300, pollStepMs: 150, ...NOWAIT }).reclaimByPort();
  assert.deepEqual(outcome, { status: 'reclaimed', pid: 1234, source: 'port' });
  assert.deepEqual(sig.signals, [[1234, 'SIGTERM']]);
  assert.ok(calls.some(([command]) => command === 'lsof'));
});

test('a third-party program on the port is never signalled', async () => {
  const sig = fakeSignal();
  const outcome = await reclaimer({
    alive: sig.alive, signal: sig.signal,
    run: fakeRunPosix({
      listeners: '4242',
      processes: { 4242: { code: 0, stdout: THIRD_PARTY_CMDLINE, stderr: '' } },
    }).run, ...NOWAIT,
  }).reclaimByPort();
  assert.deepEqual(outcome, { status: 'not-owned', pid: 4242, source: 'port' });
  assert.deepEqual(sig.signals, []);
});

test('a listener the shell cannot identify is reported, and a stranger is still named first', async () => {
  const sig = fakeSignal();
  const outcome = await reclaimer({
    alive: sig.alive, signal: sig.signal,
    run: fakeRunPosix({
      listeners: '4242\n7777',
      processes: { 4242: { code: 0, stdout: THIRD_PARTY_CMDLINE, stderr: '' }, 7777: { code: 1, stdout: '', stderr: '' } },
    }).run, ...NOWAIT,
  }).reclaimByPort();
  assert.deepEqual(outcome, { status: 'not-owned', pid: 4242, source: 'port' });
});

test('an empty port and an unusable probe are answered apart', async () => {
  const sig = fakeSignal();
  const empty = await reclaimer({ alive: sig.alive, signal: sig.signal, run: fakeRunPosix({ listeners: '' }).run, ...NOWAIT }).reclaimByPort();
  assert.deepEqual(empty, { status: 'none', source: 'port' });

  const broken = await reclaimer({
    alive: sig.alive, signal: sig.signal,
    run: fakeRunPosix({ listeners: { code: 1, stdout: '', stderr: 'lsof: permission denied' } }).run, ...NOWAIT,
  }).reclaimByPort();
  assert.deepEqual(broken, { status: 'unavailable', source: 'port' });
});

test('the shell never probes or signals its own process ID', async () => {
  const sig = fakeSignal();
  const probed = [];
  const outcome = await reclaimer({
    alive: sig.alive, signal: sig.signal, ownPid: 1234,
    run: fakeRunPosix({
      listeners: '1234\n4242',
      processes: { 4242: { code: 0, stdout: THIRD_PARTY_CMDLINE, stderr: '' } },
    }, probed).run, ...NOWAIT,
  }).reclaimByPort();
  assert.deepEqual(outcome, { status: 'not-owned', pid: 4242, source: 'port' });
  assert.ok(!probed.some(([, , pid]) => pid === '1234'), 'the shell must not inspect itself');
  assert.deepEqual(sig.signals, []);
});

test('on Linux, ss takes over when lsof is missing', async () => {
  const sig = fakeSignal();
  const ssOutput = [
    'State  Recv-Q Send-Q Local Address:Port  Peer Address:Port  Process',
    'LISTEN 0      128        127.0.0.1:30810     0.0.0.0:*          users:(("node",pid=1234,fd=18))',
  ].join('\n');
  const { run, calls } = fakeRunPosix({ listeners: { code: 1, stdout: '', stderr: 'lsof: not found' } });
  // The ss answer arrives through the same stand-in key as lsof would on darwin; the platform picks the tool.
  const outcome = await reclaimer({
    platform: 'linux', alive: sig.alive, signal: sig.signal,
    run: async (command, args) => {
      calls.push([command, ...args]);
      if (command === 'lsof') return { code: 1, stdout: '', stderr: 'lsof: not found' };
      if (command === 'ss') return { code: 0, stdout: ssOutput, stderr: '' };
      if (command === 'ps') return { code: 0, stdout: MACOS_CMDLINE, stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
    terminateGraceMs: 300, pollStepMs: 150, ...NOWAIT,
  }).reclaimByPort();
  assert.deepEqual(outcome, { status: 'reclaimed', pid: 1234, source: 'port' });
  assert.ok(calls.some(([command]) => command === 'ss'));
});

test('on Windows the owning process is verified through Win32_Process and force-terminated as a tree', async () => {
  const state = { alive: true };
  const signals = [];
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args]);
    if (command.endsWith('taskkill.exe')) {
      state.alive = false;
      return { code: 0, stdout: '', stderr: '' };
    }
    const script = args.at(-1);
    if (script.includes('Get-NetTCPConnection')) return { code: 0, stdout: '1234\n', stderr: '' };
    if (script.includes('Get-CimInstance')) {
      return { code: 0, stdout: JSON.stringify({ ProcessId: 1234, ExecutablePath: WINDOWS_EXEC_PATH, CommandLine: WINDOWS_CMDLINE }), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const outcome = await reclaimer({
    platform: 'win32', execBasename: 'heluo-forge-enterprise.exe',
    alive: () => (state.alive ? 'alive' : 'gone'),
    signal: (pid, s) => {
      signals.push([pid, s]);
      if (s === 0 && !state.alive) throw Object.assign(new Error('no such process'), { code: 'ESRCH' });
    },
    run, terminateGraceMs: 300, pollStepMs: 150, forceGraceMs: 300, ...NOWAIT,
  }).reclaimByPort();
  assert.deepEqual(outcome, { status: 'reclaimed', pid: 1234, source: 'port' });
  assert.deepEqual(signals, [[1234, 'SIGTERM']]);
  assert.ok(calls.some(([command, ...args]) => command.endsWith('taskkill.exe') && args.join(' ') === '/PID 1234 /T /F'));
});

test('on Windows a process whose executable is not this application is never signalled', async () => {
  const sig = fakeSignal();
  const outcome = await reclaimer({
    platform: 'win32', execBasename: 'heluo-forge-enterprise.exe', alive: sig.alive, signal: sig.signal,
    run: fakeRunWindows({
      listeners: '4242\n',
      processes: {
        4242: { code: 0, stdout: JSON.stringify({ ProcessId: 4242, ExecutablePath: 'C:\\Windows\\System32\\cmd.exe', CommandLine: THIRD_PARTY_CMDLINE }), stderr: '' },
      },
    }).run, ...NOWAIT,
  }).reclaimByPort();
  assert.deepEqual(outcome, { status: 'not-owned', pid: 4242, source: 'port' });
  assert.deepEqual(sig.signals, []);
});
