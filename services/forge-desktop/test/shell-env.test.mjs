/**
 * Tests of the login shell's kept answer (`shell-env.mjs`): when a start uses
 * it, what makes it stale, what is never written down, and what a start that
 * asks again leaves behind. The shell is a stand-in that answers from a script,
 * so every case says exactly how often it was asked.
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { childEnvironment, createLoginEnvironment, heluoForgeCliBinDir, loginStartupFiles, parseNulEnv, shellOverrides } from '../src/shell-env.mjs';

const DAY = 24 * 60 * 60 * 1000;
const TOKEN = 'synthetic-token-7f3a9c';
const CACHE_FILE = 'shell-env-cache.bin';
const KEY_FILE = 'shell-env-cache.key';
const RC = 'export PATH="/opt/tools/bin:$PATH"\n';
// What the shell prints: its own files' PATH, a token and a proxy, the rest as the GUI process gave it.
const PRINTED = [
  `HOME=/profiles/someone/.dsh-keep`,
  'PATH=/opt/tools/bin:/usr/bin:/bin',
  `GITHUB_TOKEN=${TOKEN}`,
  'HTTPS_PROXY=http://proxy.corp.example:8080',
  'MOTD=first line\nsecond line',
  'NODE_OPTIONS=--require ./x.js',
  'NODE_COMPILE_CACHE=/tmp/external-compile-cache',
].join('\0') + '\0';
// Another answer, for a start or a refresh that is told something new.
const PRINTED_AGAIN = PRINTED.replace('/opt/tools/bin:/usr/bin:/bin', '/opt/other-tools/bin:/usr/bin:/bin');

/** A home directory with whatever startup files the case gives, and the application's user data beside it. */
function desktop(t, rc = {}) {
  const root = mkdtempSync(join(tmpdir(), 'forge-shell-env-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const userData = join(root, 'userData');
  mkdirSync(home);
  mkdirSync(userData);
  for (const [name, text] of Object.entries(rc)) writeFileSync(join(home, name), text);
  /** A startup file written as an editor leaves it: longer, and with a time of its own whatever the file system's resolution. */
  const write = (name, text, at = new Date('2031-01-02T03:04:05.000Z')) => {
    const file = join(home, name);
    writeFileSync(file, text);
    utimesSync(file, at, at);
  };
  return {
    home,
    userData,
    cachePath: join(userData, CACHE_FILE),
    keyPath: join(userData, KEY_FILE),
    write,
    /** The environment of the GUI process of this start. */
    gui: (extra = {}) => ({ HOME: home, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin', LANG: 'en', ...extra }),
    kept: () => readdirSync(userData).sort(),
  };
}

/** A login shell that answers from `answers`, in order, and remembers each time it was asked. */
function scripted(...answers) {
  const calls = [];
  const ask = async (args, options = {}) => {
    calls.push({ args, options });
    const answer = answers.shift();
    if (answer === undefined) assert.fail('the shell was asked more often than the case allows');
    return typeof answer === 'function' ? answer() : answer;
  };
  return { ask, calls };
}

const answering = (stdout = PRINTED) => ({ code: 0, stdout, stderr: '' });
const silent = { code: 1, stdout: '', stderr: 'synthetic: nothing printed' };

/** One start: a login environment over `desk`, asking `shell`. */
function start(desk, shell, {
  gui = desk.gui(), platform = 'darwin', now = () => Date.now(), useCache, ttlMs, onFailure = () => {}, account = () => ({ shell: '/bin/bash' }),
} = {}) {
  return createLoginEnvironment({
    env: gui, platform, ask: shell.ask, account,
    cachePath: desk.cachePath, keyPath: desk.keyPath, now, useCache, ttlMs, onFailure,
  });
}

const layerOf = (gui, printed) => shellOverrides(gui, parseNulEnv(printed));

test('only what the login shell adds to or changes in the GUI environment is its layer', () => {
  assert.deepEqual(shellOverrides({ A: '1', B: '2' }, { A: '1', B: '3', C: '4' }), { B: '3', C: '4' });
  assert.deepEqual(shellOverrides({}, { A: '1' }), { A: '1' });
  assert.deepEqual(shellOverrides({ A: '1' }, {}), {});
  assert.deepEqual(shellOverrides({}, { A: undefined, B: 42 }), {});
  assert.deepEqual(shellOverrides(undefined, undefined), {});
});

test('the startup files an answer depends on are known for zsh and bash, and for no other shell', () => {
  const files = (shell, env) => loginStartupFiles(shell, env)?.files;
  assert.deepEqual(files('/bin/zsh', { HOME: '/profiles/someone' }), [
    '/etc/zshenv', '/etc/zprofile', '/etc/zshrc', '/etc/zlogin',
    '/profiles/someone/.zshenv', '/profiles/someone/.zprofile', '/profiles/someone/.zshrc', '/profiles/someone/.zlogin',
  ]);
  assert.deepEqual(files('/bin/bash', { HOME: '/profiles/someone' }), [
    '/etc/profile', '/etc/bash.bashrc',
    '/profiles/someone/.bash_profile', '/profiles/someone/.bash_login', '/profiles/someone/.profile', '/profiles/someone/.bashrc',
  ]);
  // zsh reads its own files from ZDOTDIR: one the GUI process carries is followed.
  assert.deepEqual(files('/bin/zsh', { HOME: '/profiles/someone', ZDOTDIR: '/profiles/someone/config/zsh' }).slice(4), [
    '/profiles/someone/config/zsh/.zshenv', '/profiles/someone/config/zsh/.zprofile', '/profiles/someone/config/zsh/.zshrc', '/profiles/someone/config/zsh/.zlogin',
  ]);
  // A relative ZDOTDIR is no place to look: the home directory stands.
  assert.equal(files('/bin/zsh', { HOME: '/profiles/someone', ZDOTDIR: 'config' }).at(-1), '/profiles/someone/.zlogin');
  // Any other shell, or no home directory: nothing can be kept.
  for (const other of ['/usr/bin/fish', '/bin/sh', '/bin/dash', '/bin/zsh-5.9', '/opt/homebrew/bin/nushell']) {
    assert.equal(loginStartupFiles(other, { HOME: '/profiles/someone' }), null, other);
  }
  assert.equal(loginStartupFiles('/bin/zsh', {}), null);
  assert.equal(loginStartupFiles('/bin/zsh', { HOME: '' }), null);
});

test('the first start asks the shell and keeps its answer; the next uses it and asks nothing', async (t) => {
  const desk = desktop(t, { '.zshrc': RC });
  const gui = desk.gui();
  const shell = scripted(answering());
  const first = await start(desk, shell, { gui }).resolve();
  assert.deepEqual(first, { layer: layerOf(gui, PRINTED), source: 'live' }, 'what the shell changed is the layer, and it is had live');
  assert.equal(shell.calls.length, 1);
  const second = await start(desk, shell, { gui }).resolve();
  assert.equal(second.source, 'cache');
  assert.deepEqual(second.layer, first.layer, 'the kept layer is the one the shell gave');
  assert.equal(shell.calls.length, 1, 'the second start asked nothing');
  // The children of the second start get what the shell would have given them.
  assert.deepEqual(childEnvironment(gui, second.layer, { prepend: ['/app/bin'] }), childEnvironment(gui, parseNulEnv(PRINTED), { prepend: ['/app/bin'] }));
  assert.equal(childEnvironment(gui, second.layer).GITHUB_TOKEN, TOKEN, 'what a terminal has, the children have');
  assert.equal(childEnvironment(gui, second.layer).NODE_OPTIONS, undefined, 'the shell keeps its own knobs');
  assert.equal(childEnvironment(gui, second.layer).NODE_COMPILE_CACHE, undefined, 'the shell owns its own compile cache');
  assert.equal(childEnvironment({ NODE_COMPILE_CACHE: '/roaming/cache' }, { NODE_COMPILE_CACHE: '/login/cache' }).NODE_COMPILE_CACHE, undefined);
  assert.deepEqual(desk.kept(), [CACHE_FILE, KEY_FILE], 'two files, and no temporary one left behind');
});

test('the kept answer is sealed: nothing of it is in the clear, and only its owner reads it', async (t) => {
  const desk = desktop(t);
  await start(desk, scripted(answering())).resolve();
  const sealed = readFileSync(desk.cachePath);
  assert.equal(sealed.subarray(0, 16).toString('latin1'), 'heluo-login-env\0', 'the file says what it is');
  const text = sealed.toString('latin1');
  for (const plain of [TOKEN, 'GITHUB_TOKEN', 'proxy.corp.example', '/opt/tools/bin', 'MOTD', 'first line', desk.home]) {
    assert.equal(text.includes(plain), false, `${plain} would be read off the file`);
  }
  assert.equal(statSync(desk.cachePath).mode & 0o777, 0o600, 'the answer is its owner\u2019s alone');
  assert.equal(statSync(desk.keyPath).mode & 0o777, 0o600, 'and so is the key');
  assert.equal(readFileSync(desk.keyPath).length, 32);
  assert.equal(text.includes(readFileSync(desk.keyPath).toString('latin1')), false, 'the key is not in the answer file');
});

test('a startup file written since makes the kept answer stale: the shell is asked again and the new answer kept', async (t) => {
  const desk = desktop(t, { '.zshrc': RC });
  const gui = desk.gui();
  const shell = scripted(answering(), answering(PRINTED_AGAIN));
  assert.equal((await start(desk, shell, { gui }).resolve()).source, 'live');
  desk.write('.zshrc', `${RC}export EXTRA=1\n`);
  const asked = await start(desk, shell, { gui }).resolve();
  assert.deepEqual(asked, { layer: layerOf(gui, PRINTED_AGAIN), source: 'live' });
  assert.deepEqual(shell.calls.map(({ args }) => args), [
    ['/bin/zsh', '-ilc', 'env -0'],
    ['/bin/zsh', '-ilc', 'env -0'],
  ]);
  const after = await start(desk, shell, { gui }).resolve();
  assert.equal(after.source, 'cache');
  assert.deepEqual(after.layer, asked.layer, 'the new answer is the one kept now');
});

test('a startup file only touched, or one that appears, is a change too', async (t) => {
  // Touched: the same bytes, a later time.
  const touched = desktop(t, { '.zshrc': RC });
  const shell = scripted(answering(), answering());
  await start(touched, shell).resolve();
  touched.write('.zshrc', RC, new Date('2032-06-07T08:09:10.000Z'));
  assert.equal((await start(touched, shell).resolve()).source, 'live');
  assert.equal(shell.calls.length, 2);
  // Appeared: each of the other files zsh reads, one at a time.
  for (const name of ['.zshenv', '.zprofile', '.zlogin']) {
    const desk = desktop(t, { '.zshrc': RC });
    const asking = scripted(answering(), answering());
    await start(desk, asking).resolve();
    assert.equal((await start(desk, asking).resolve()).source, 'cache', `${name}: nothing changed yet`);
    desk.write(name, 'export LATE=1\n');
    assert.equal((await start(desk, asking).resolve()).source, 'live', `${name} appeared`);
    assert.equal(asking.calls.length, 2);
  }
});

test('another shell, another home directory or another place for the files finds no answer that stands', async (t) => {
  const desk = desktop(t, { '.zshrc': RC });
  const shell = scripted(...Array.from({ length: 6 }, () => answering()));
  await start(desk, shell).resolve();
  // Another binary of the same shell reads the same files, and still is not the shell that answered.
  assert.equal((await start(desk, shell, { gui: desk.gui({ SHELL: '/opt/homebrew/bin/zsh' }) }).resolve()).source, 'live', 'another shell');
  assert.equal((await start(desk, shell, { gui: desk.gui({ SHELL: '/bin/bash' }) }).resolve()).source, 'live', 'the files of another shell are not these');
  const otherHome = join(desk.home, 'elsewhere');
  mkdirSync(otherHome);
  const zdotdir = join(desk.home, 'config');
  assert.equal((await start(desk, shell, { gui: desk.gui({ ZDOTDIR: zdotdir }) }).resolve()).source, 'live', 'nor those of another place for them');
  // The same files under another home directory: where the shell was asked from is part of the answer.
  assert.equal((await start(desk, shell, { gui: desk.gui({ ZDOTDIR: zdotdir, HOME: otherHome }) }).resolve()).source, 'live', 'another home directory, the same files');
  assert.equal((await start(desk, shell, { gui: desk.gui({ HOME: otherHome }) }).resolve()).source, 'live', 'nor those of another home directory');
  assert.equal(shell.calls.length, 6);
});

test('an answer a day old, or one from a clock ahead of now, is not used', async (t) => {
  const desk = desktop(t);
  let clock = Date.parse('2026-12-09T08:00:00.000Z');
  const shell = scripted(answering(), answering(), answering(), answering());
  await start(desk, shell, { now: () => clock }).resolve();
  clock += DAY - 1_000;
  assert.equal((await start(desk, shell, { now: () => clock }).resolve()).source, 'cache', 'a day is not over');
  clock += 2_000;
  assert.equal((await start(desk, shell, { now: () => clock }).resolve()).source, 'live', 'a day is over');
  // The answer kept just now was made by a clock that is ahead of the next start's.
  clock -= 3 * DAY;
  assert.equal((await start(desk, shell, { now: () => clock }).resolve()).source, 'live', 'an answer from the future says nothing about now');
  assert.equal(shell.calls.length, 3);
});

test('an answer that cannot be unsealed or trusted is not used: the shell is asked and its answer kept over it', async (t) => {
  const cases = [
    ['the file is cut short', (desk) => writeFileSync(desk.cachePath, readFileSync(desk.cachePath).subarray(0, 20))],
    ['a byte of it is changed', (desk) => {
      const sealed = readFileSync(desk.cachePath);
      sealed[sealed.length - 5] ^= 0x01;
      writeFileSync(desk.cachePath, sealed);
    }],
    ['it is another file altogether', (desk) => writeFileSync(desk.cachePath, '{"schema":1,"overrides":{"PATH":"/elsewhere/bin"}}')],
    ['the key is gone', (desk) => rmSync(desk.keyPath)],
    ['the key is not whole', (desk) => writeFileSync(desk.keyPath, readFileSync(desk.keyPath).subarray(0, 16))],
    ['the key belongs to another answer', (desk) => writeFileSync(desk.keyPath, Buffer.alloc(32, 0x5a))],
  ];
  for (const [label, damage] of cases) {
    const desk = desktop(t);
    const gui = desk.gui();
    const shell = scripted(answering(), answering(PRINTED_AGAIN), answering());
    await start(desk, shell, { gui }).resolve();
    damage(desk);
    const asked = await start(desk, shell, { gui }).resolve();
    assert.equal(asked.source, 'live', label);
    assert.deepEqual(asked.layer, layerOf(gui, PRINTED_AGAIN), label);
    assert.equal((await start(desk, shell, { gui }).resolve()).source, 'cache', `${label}: what was asked since is kept`);
    assert.equal(shell.calls.length, 2, label);
  }
});

test('a start told to ask anyway does, and its answer is the one kept', async (t) => {
  const desk = desktop(t);
  const gui = desk.gui();
  const shell = scripted(answering(), answering(PRINTED_AGAIN), answering());
  await start(desk, shell, { gui }).resolve();
  const forced = await start(desk, shell, { gui, useCache: false }).resolve();
  assert.equal(forced.source, 'live');
  assert.deepEqual(forced.layer, layerOf(gui, PRINTED_AGAIN));
  assert.deepEqual(shell.calls.length, 2);
  assert.deepEqual(await start(desk, shell, { gui }).resolve(), { layer: forced.layer, source: 'cache' });
});

test('asking again keeps the new answer for the next start', async (t) => {
  const desk = desktop(t);
  const gui = desk.gui();
  const shell = scripted(answering(), answering(PRINTED_AGAIN));
  const login = start(desk, shell, { gui });
  await login.resolve();
  assert.deepEqual(await login.refresh(), layerOf(gui, PRINTED_AGAIN));
  assert.deepEqual(shell.calls.map(({ args }) => args[1]), ['-ilc', '-ilc'], 'asked in the same way as at a start');
  const next = await start(desk, shell, { gui }).resolve();
  assert.deepEqual(next, { layer: layerOf(gui, PRINTED_AGAIN), source: 'cache' });
  assert.equal(shell.calls.length, 2);
});

test('asking again with no answer leaves the kept answer as it was', async (t) => {
  const desk = desktop(t);
  const gui = desk.gui();
  const shell = scripted(answering(), silent, silent);
  const failures = [];
  const login = start(desk, shell, { gui, onFailure: (failure) => failures.push(failure) });
  await login.resolve();
  failures.length = 0;
  assert.equal(await login.refresh(), null);
  assert.deepEqual(failures.map(({ step }) => step), ['primary', 'fallback'], 'both forms were tried and each failure told');
  assert.deepEqual(await start(desk, shell, { gui }).resolve(), { layer: layerOf(gui, PRINTED), source: 'cache' });
});

test('an answer gathered while a startup file was being written is not kept', async (t) => {
  const desk = desktop(t, { '.zshrc': RC });
  const gui = desk.gui();
  const shell = scripted(
    () => { desk.write('.zshrc', `${RC}export LATE=1\n`); return answering(); },
    answering(PRINTED_AGAIN),
  );
  assert.deepEqual(await start(desk, shell, { gui }).resolve(), { layer: layerOf(gui, PRINTED), source: 'live' }, 'the start itself is had');
  assert.deepEqual(desk.kept(), [], 'but nothing is kept of it: the files say it was gathered across a change');
  assert.deepEqual(await start(desk, shell, { gui }).resolve(), { layer: layerOf(gui, PRINTED_AGAIN), source: 'live' });
});

test('an answer cancelled for whoever asked it is no failure of the shell, and the kept answer stands', async (t) => {
  const desk = desktop(t);
  const gui = desk.gui();
  const controller = new AbortController();
  const shell = scripted(
    answering(),
    () => { controller.abort(); return { code: 1, stdout: '', stderr: 'the command was cancelled' }; },
  );
  const failures = [];
  const login = start(desk, shell, { gui, onFailure: (failure) => failures.push(failure) });
  await login.resolve();
  assert.equal(await login.refresh({ signal: controller.signal }), null);
  assert.deepEqual(failures, [], 'a cancelled answer is not an unavailable shell');
  assert.equal(shell.calls.length, 2, 'the other form was not tried');
  assert.equal(shell.calls[1].options.signal, controller.signal, 'whoever asked can end it');
  assert.deepEqual(await start(desk, shell, { gui }).resolve(), { layer: layerOf(gui, PRINTED), source: 'cache' });
});

test('what the shell only passed on is not given again: each start has the GUI environment of its own', async (t) => {
  // The shell inherits what the GUI process carried. A start from a terminal, or a verification run,
  // carries values of its own; the next start must not be given them again.
  const printed = 'PATH=/opt/tools/bin:/usr/bin:/bin\0DSH_HOME=/tmp/sandbox-of-an-earlier-start\0HELUO_DESKTOP_IAM_MOCK=1\0';
  const desk = desktop(t);
  const shell = scripted({ code: 0, stdout: printed, stderr: '' });
  const earlier = await start(desk, shell, {
    gui: desk.gui({ DSH_HOME: '/tmp/sandbox-of-an-earlier-start', HELUO_DESKTOP_IAM_MOCK: '1' }),
  }).resolve();
  assert.deepEqual(earlier.layer, { PATH: '/opt/tools/bin:/usr/bin:/bin' }, 'only the shell\u2019s own change is kept');
  // The next start from the desktop.
  const later = await start(desk, shell).resolve();
  assert.equal(later.source, 'cache');
  const children = childEnvironment(desk.gui(), later.layer);
  assert.equal(children.DSH_HOME, undefined);
  assert.equal(children.HELUO_DESKTOP_IAM_MOCK, undefined);
  // And one from a terminal with other values.
  assert.equal(childEnvironment(desk.gui({ DSH_HOME: '/tmp/sandbox-of-a-later-start' }), later.layer).DSH_HOME, '/tmp/sandbox-of-a-later-start');
});

test('a shell whose startup files are not known is asked every time and keeps nothing', async (t) => {
  const desk = desktop(t);
  const gui = desk.gui({ SHELL: '/usr/bin/fish' });
  const shell = scripted(answering(), answering(), answering());
  for (let start_ = 0; start_ < 2; start_ += 1) {
    assert.deepEqual(await start(desk, shell, { gui }).resolve(), { layer: layerOf(gui, PRINTED), source: 'live' });
  }
  assert.deepEqual(desk.kept(), []);
  const login = start(desk, shell, { gui });
  await login.resolve();
  assert.equal(await login.refresh(), null, 'there is nothing kept to ask again for');
  assert.equal(shell.calls.length, 3);
});

test('where the answer cannot be kept it is still had, and nothing fails', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
  const desk = desktop(t);
  const gui = desk.gui();
  chmodSync(desk.userData, 0o500);
  const shell = scripted(answering(), answering());
  try {
    assert.deepEqual(await start(desk, shell, { gui }).resolve(), { layer: layerOf(gui, PRINTED), source: 'live' });
    assert.deepEqual(desk.kept(), []);
    assert.equal((await start(desk, shell, { gui }).resolve()).source, 'live', 'nothing was kept, so the shell is asked again');
  } finally {
    chmodSync(desk.userData, 0o700);
  }
});

test('a start with no login shell, or one that answers nothing, has no answer to keep and says so', async (t) => {
  // No shell to ask.
  const none = desktop(t);
  const failures = [];
  const quiet = scripted();
  assert.deepEqual(await start(none, quiet, { gui: none.gui({ SHELL: '' }), onFailure: (failure) => failures.push(failure), account: () => ({}) }).resolve(), { layer: {}, source: 'fallback' });
  assert.deepEqual(failures, [{ step: 'none', detail: 'login shell unavailable' }]);
  assert.deepEqual(quiet.calls, []);
  assert.deepEqual(none.kept(), []);
  assert.equal(await start(none, quiet, { gui: none.gui({ SHELL: '' }), account: () => ({}) }).refresh(), null);
  // A shell that answers neither form.
  const broken = desktop(t);
  const silentShell = scripted(silent, silent);
  failures.length = 0;
  const login = start(broken, silentShell, { onFailure: (failure) => failures.push(failure) });
  assert.deepEqual(await login.resolve(), { layer: {}, source: 'fallback' });
  assert.deepEqual(failures.map(({ step, exit }) => [step, exit]), [['primary', 1], ['fallback', 1]]);
  assert.deepEqual(broken.kept(), [], 'an empty answer is not kept');
});

test('Windows has no login shell: nothing is asked, nothing is kept, and no source is named', async (t) => {
  const desk = desktop(t);
  const shell = scripted();
  const failures = [];
  const login = start(desk, shell, { platform: 'win32', onFailure: (failure) => failures.push(failure) });
  assert.deepEqual(await login.resolve(), { layer: {}, source: null });
  assert.equal(await login.refresh(), null);
  assert.deepEqual(shell.calls, []);
  assert.deepEqual(failures, []);
  assert.deepEqual(desk.kept(), []);
});

test('childEnvironment appends PATH entries after existing PATH without duplicating existing entries', () => {
  const posix = childEnvironment(
    { PATH: '/usr/bin:/bin' },
    { PATH: '/opt/tools/bin:/usr/bin:/bin' },
    { prepend: ['/app/bin'], append: ['/profiles/someone/.dsh/runtime-deps/bin', '/usr/bin'], delimiter: ':' },
  );
  assert.equal(posix.PATH, '/app/bin:/opt/tools/bin:/usr/bin:/bin:/profiles/someone/.dsh/runtime-deps/bin');

  const win = childEnvironment(
    { Path: 'C:\\Windows\\System32;C:\\Tools\\.dsh\\runtime-deps\\bin' },
    {},
    {
      prepend: ['C:\\App\\bin'],
      append: ['c:\\tools\\.dsh\\runtime-deps\\bin', 'C:\\Extra\\bin'],
      delimiter: ';',
    },
  );
  assert.equal(win.Path, 'C:\\App\\bin;C:\\Windows\\System32;C:\\Tools\\.dsh\\runtime-deps\\bin;C:\\Extra\\bin');
});

test('heluoForgeCliBinDir resolves platform launcher bin dir and integrates with childEnvironment', () => {
  assert.equal(
    heluoForgeCliBinDir({ env: { HOME: '/profiles/someone' }, home: '/profiles/fallback', platform: 'darwin' }),
    '/profiles/someone/.local/bin',
  );
  assert.equal(
    heluoForgeCliBinDir({ env: {}, home: '/profiles/fallback', platform: 'linux' }),
    '/profiles/fallback/.local/bin',
  );
  assert.equal(heluoForgeCliBinDir({ env: {}, home: '', platform: 'darwin' }), null);
  assert.equal(heluoForgeCliBinDir({ env: {}, home: 'relative/home', platform: 'linux' }), null);

  assert.equal(
    heluoForgeCliBinDir({ env: { LocalAppData: 'C:\\Profiles\\someone\\AppData\\Local' }, platform: 'win32' }),
    'C:\\Profiles\\someone\\AppData\\Local\\HeluoForge-CLI\\bin',
  );
  assert.equal(heluoForgeCliBinDir({ env: {}, platform: 'win32' }), null);
  assert.equal(heluoForgeCliBinDir({ env: { LOCALAPPDATA: '\\relative\\local' }, platform: 'win32' }), null);
  assert.equal(heluoForgeCliBinDir({ env: { HOME: '/profiles/someone' }, platform: 'freebsd' }), null);

  const cliBin = heluoForgeCliBinDir({ env: { HOME: '/profiles/someone' }, platform: 'darwin' });
  const combined = childEnvironment(
    { PATH: '/usr/bin:/bin' },
    {},
    { prepend: ['/app/bin'], append: ['/profiles/someone/.dsh/runtime-deps/bin', cliBin, null], delimiter: ':' },
  );
  assert.equal(combined.PATH, '/app/bin:/usr/bin:/bin:/profiles/someone/.dsh/runtime-deps/bin:/profiles/someone/.local/bin');
});
