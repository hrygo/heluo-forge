import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { RUNTIME_PID_SCHEMA, createRuntimePidStore, isOwnedOrphanCommandLine, parseRuntimePidRecord } from '../src/runtime-pid.mjs';

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'heluo-runtime-pid-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

/** The command line the shell's own profile process carries on macOS, with and without the foundation patch. */
const MACOS_CMDLINE = '/apps/Heluo Forge Enterprise.app/Contents/MacOS/heluo-forge-enterprise /apps/Heluo Forge Enterprise.app/Contents/Resources/app.asar/embedded-cli.mjs --profile heluo-desktop --host 127.0.0.1 --port 30810 --no-open';
/** The command line Win32_Process reports for the same process. */
const WINDOWS_CMDLINE = '"C:\\Program Files\\Heluo Forge Enterprise\\heluo-forge-enterprise.exe" "C:\\Program Files\\Heluo Forge Enterprise\\resources\\app.asar\\embedded-cli.mjs" --profile heluo-desktop --host 127.0.0.1 --port 30810 --no-open';
const OWNERSHIP = { profile: 'heluo-desktop', port: '30810', entryBasename: 'embedded-cli.mjs', execBasename: 'heluo-forge-enterprise' };

test('only a complete record of the current schema reads as a lease', () => {
  const record = { schema: RUNTIME_PID_SCHEMA, pid: 12345, profile: 'heluo-desktop', port: '30810', execPath: '/apps/heluo-forge-enterprise', startedAt: '2026-12-09T08:00:00.000Z' };
  assert.deepEqual(parseRuntimePidRecord(JSON.stringify(record)), record);
  for (const text of [
    'not json',
    'null',
    '[]',
    JSON.stringify({ ...record, schema: 2 }),
    JSON.stringify({ ...record, pid: 0 }),
    JSON.stringify({ ...record, pid: -1 }),
    JSON.stringify({ ...record, pid: 1.5 }),
    JSON.stringify({ ...record, pid: '12345' }),
    JSON.stringify({ ...record, profile: '' }),
    JSON.stringify({ ...record, port: '' }),
    JSON.stringify({ ...record, execPath: null }),
    JSON.stringify({ ...record, startedAt: '' }),
    JSON.stringify({ schema: RUNTIME_PID_SCHEMA, pid: 12345 }),
  ]) {
    assert.equal(parseRuntimePidRecord(text), null, text);
  }
});

test('a lease is written atomically, readable by its owner only, and read back', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'nested', 'runtime-pid.json');
  const now = () => new Date('2026-12-09T08:00:00.000Z');
  const store = createRuntimePidStore({ path, now });

  assert.equal(store.load(), null);
  assert.equal(store.save({ pid: 12345, profile: 'heluo-desktop', port: '30810', execPath: '/apps/heluo-forge-enterprise' }), true);
  assert.deepEqual(store.load(), {
    schema: RUNTIME_PID_SCHEMA, pid: 12345, profile: 'heluo-desktop', port: '30810',
    execPath: '/apps/heluo-forge-enterprise', startedAt: '2026-12-09T08:00:00.000Z',
  });
  // The temporary file is gone; the record is its owner's alone.
  assert.deepEqual(readdirSync(join(directory, 'nested')), ['runtime-pid.json']);
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('a corrupt record reads as no lease and is replaced on the next save', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'runtime-pid.json');
  writeFileSync(path, '{"schema":1,"pid":');
  const store = createRuntimePidStore({ path });

  assert.equal(store.load(), null);
  assert.equal(store.save({ pid: 42, profile: 'heluo-desktop', port: '30810', execPath: '/apps/app' }), true);
  assert.equal(store.load().pid, 42);
});

test('an invalid record is never written', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'runtime-pid.json');
  const store = createRuntimePidStore({ path });

  for (const record of [
    null, {},
    { pid: 0, profile: 'p', port: '30810', execPath: '/apps/app' },
    { pid: 1.5, profile: 'p', port: '30810', execPath: '/apps/app' },
    { pid: 42, profile: '', port: '30810', execPath: '/apps/app' },
    { pid: 42, profile: 'p', port: '', execPath: '/apps/app' },
    { pid: 42, profile: 'p', port: '30810', execPath: '' },
  ]) {
    assert.equal(store.save(record), false, JSON.stringify(record));
  }
  assert.throws(() => statSync(path), { code: 'ENOENT' });
});

test('an unwritable lease reports one controlled code and keeps the startup going', (t) => {
  const directory = temporary(t);
  const blocker = join(directory, 'not-a-directory');
  writeFileSync(blocker, 'occupied');
  const codes = [];
  const store = createRuntimePidStore({ path: join(blocker, 'runtime-pid.json'), onError: (code) => codes.push(code) });

  assert.equal(store.save({ pid: 42, profile: 'p', port: '30810', execPath: '/apps/app' }), false);
  assert.deepEqual(codes, ['RUNTIME_PID_UNWRITABLE']);
  assert.equal(store.load(), null);
  assert.equal(store.clear(), false);
  assert.deepEqual(codes, ['RUNTIME_PID_UNWRITABLE', 'RUNTIME_PID_UNWRITABLE']);
});

test('a store without a path reads nothing and writes nothing', () => {
  const codes = [];
  const store = createRuntimePidStore({ path: '', onError: (code) => codes.push(code) });

  assert.equal(store.load(), null);
  assert.equal(store.save({ pid: 42, profile: 'p', port: '30810', execPath: '/apps/app' }), false);
  assert.equal(store.clear(), true);
  assert.deepEqual(codes, []);
});

test('clearing removes the lease and answers true when there was none', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'runtime-pid.json');
  const store = createRuntimePidStore({ path });

  assert.equal(store.clear(), true);
  assert.equal(store.save({ pid: 42, profile: 'p', port: '30810', execPath: '/apps/app' }), true);
  assert.equal(store.clear(), true);
  assert.equal(store.load(), null);
  assert.throws(() => statSync(path), { code: 'ENOENT' });
});

test('the command line of the profile process this shell spawned proves ownership', () => {
  assert.equal(isOwnedOrphanCommandLine(MACOS_CMDLINE, OWNERSHIP), true);
  assert.equal(isOwnedOrphanCommandLine(`${MACOS_CMDLINE.slice(0, MACOS_CMDLINE.indexOf('--host'))}--patch /apps/app.asar/foundation-web.patch.yml --host 127.0.0.1 --port 30810 --no-open`, OWNERSHIP), true);
  assert.equal(isOwnedOrphanCommandLine(WINDOWS_CMDLINE, { ...OWNERSHIP, execBasename: 'heluo-forge-enterprise.exe' }), true);
  // Token order of the two flags does not matter; the values do.
  assert.equal(isOwnedOrphanCommandLine('/apps/Heluo Forge Enterprise.app/Contents/MacOS/heluo-forge-enterprise --port 30810 --profile heluo-desktop /apps/app.asar/embedded-cli.mjs', OWNERSHIP), true);
});

test('a process that is not the leftover of this shell fails the ownership proof', () => {
  const refuses = (cmdline, ownership = OWNERSHIP) => assert.equal(isOwnedOrphanCommandLine(cmdline, ownership), false, cmdline);
  // A terminal `dsh web` on its own port.
  refuses('node /opt/dsh/lib/bin.js web --profile web --port 3080');
  // A third-party program that happens to listen on the same port.
  refuses('python3 -m http.server 30810 --bind 127.0.0.1');
  refuses('/usr/sbin/some-proxy --config /etc/proxy.conf --port 30810');
  // Right port, wrong profile, and the other way round.
  refuses(MACOS_CMDLINE.replace('heluo-desktop', 'web'));
  refuses(MACOS_CMDLINE.replace('--port 30810', '--port 3080'));
  // The values the shell spawns never carry `=`.
  refuses(MACOS_CMDLINE.replace('--port 30810', '--port=30810'));
  // Missing the shell's entry, or missing the shell's own binary.
  refuses(MACOS_CMDLINE.replace('app.asar/embedded-cli.mjs', 'other.mjs'));
  refuses(MACOS_CMDLINE, { ...OWNERSHIP, execBasename: 'another-binary' });
  refuses(MACOS_CMDLINE.replace('heluo-forge-enterprise', 'another-binary'));
  // Empty and malformed input.
  refuses('', OWNERSHIP);
  refuses(MACOS_CMDLINE, { ...OWNERSHIP, profile: '', port: '' });
});
