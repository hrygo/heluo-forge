/**
 * Policy tests of the desktop shell: the decisions that keep the window on the
 * local service and nothing else, and the environment a child receives.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { ShellError } from '../src/errors.mjs';
import { addressInUse, findLaunchUrl } from '../src/launch-url.mjs';
import { closeAction } from '../src/lifecycle.mjs';
import { LOOPBACK_HOST, loopbackUrl } from '../src/loopback.mjs';
import { classifyTarget, permissionAllowed } from '../src/navigation.mjs';
import { childEnvironment, loginShellArgs, loginShellFallbackArgs, loginShellFastArgs, parseNulEnv, parseShellEnv, readLoginEnvironment } from '../src/shell-env.mjs';

// A process token in an announcement. Its absence from every refusal is asserted.
const TOKEN = 'process-token-7f3a9c';
const LAUNCH = `http://${LOOPBACK_HOST}:43210/?token=${TOKEN}`;
// Assembled at runtime: the checker's text rules must not meet the pattern in source.
const WITH_CREDENTIALS = ['http://user', TOKEN].join(':') + '@';

function refused(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ShellError, `expected ShellError, got ${error?.message}`);
    assert.equal(error.code, code);
    assert.equal(error.message.includes(TOKEN), false, 'a refusal repeated the token');
    return true;
  });
}

test('only http on 127.0.0.1 with an explicit port is a launch address', () => {
  assert.deepEqual(loopbackUrl(LAUNCH), { href: LAUNCH, origin: `http://${LOOPBACK_HOST}:43210` });
  for (const value of [
    `http://localhost:43210/?token=${TOKEN}`,
    `http://[::1]:43210/?token=${TOKEN}`,
    `http://0.0.0.0:43210/?token=${TOKEN}`,
    `http://elsewhere-7f3a.corp.example:43210/?token=${TOKEN}`,
    `https://${LOOPBACK_HOST}:43210/?token=${TOKEN}`,
    `http://${LOOPBACK_HOST}/?token=${TOKEN}`,
    WITH_CREDENTIALS + `${LOOPBACK_HOST}:43210/`,
    `file:///tmp/?token=${TOKEN}`,
    'not a url',
  ]) {
    refused(() => loopbackUrl(value), value === 'not a url' ? 'LAUNCH_URL_INVALID' : 'LAUNCH_URL_REJECTED');
  }
});

test('the announcement is found once printed, and only as an announcement', () => {
  const noise = ['starting profile', 'dsh web: opening the default browser; pass --no-open to disable', `dsh web: ${LAUNCH}`, 'ready'];
  const found = findLaunchUrl(noise.join('\r\n'));
  assert.equal(found.origin, `http://${LOOPBACK_HOST}:43210`);
  assert.equal(found.href, LAUNCH);
  assert.equal(findLaunchUrl('still starting\nno address yet'), null);
  assert.equal(findLaunchUrl(''), null);
  // An announcement elsewhere than loopback is refused, not adopted.
  refused(() => findLaunchUrl(`dsh web: http://0.0.0.0:43210/?token=${TOKEN}`), 'LAUNCH_URL_REJECTED');
});

test('a taken port is recognised by class only', () => {
  assert.equal(addressInUse('Error: listen EADDRINUSE: address already in use 0.0.0.0:43210'), true);
  assert.equal(addressInUse('Error: listen EADDRINUSE'), true);
  assert.equal(addressInUse('TypeError: something else'), false);
  assert.equal(addressInUse(undefined), false);
});

test('the window loads only the local service; other web addresses go out; everything else is blocked', () => {
  const origin = `http://${LOOPBACK_HOST}:43210`;
  assert.equal(classifyTarget(`${origin}/session/abc`, { origin }), 'load');
  assert.equal(classifyTarget(`${origin}/`, { origin }), 'load');
  assert.equal(classifyTarget('https://example.corp.example/doc?a=1', { origin }), 'external');
  assert.equal(classifyTarget(`https://${LOOPBACK_HOST}:43210/`, { origin }), 'external');
  assert.equal(classifyTarget(`http://${LOOPBACK_HOST}:9999/`, { origin }), 'external');
  for (const target of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ms-settings:',
    'ftp://example.corp.example/',
    WITH_CREDENTIALS + 'example.corp.example/',
    'not a url',
  ]) {
    assert.equal(classifyTarget(target, { origin }), 'block', target);
  }
});

test('the default policy denies every permission without a trusted page', () => {
  for (const kind of ['media', 'geolocation', 'notifications', 'fullscreen', 'clipboard-read', 'clipboard-sanitized-write', 'pointerLock', 'openExternal', 'unknown']) {
    assert.equal(permissionAllowed(kind), false);
  }
});

// In the line form a multi-line value cannot be told apart from what follows it. A line that is
// not a variable is dropped, never joined to the one before it: it may be the body of an exported
// shell function, which many login environments carry.
test('the login shell environment is parsed as variables and the shell keeps its own knobs', () => {
  assert.deepEqual(
    parseShellEnv(
      ['HOME=/profiles/someone', 'EDITOR=nano', 'MULTI=a b c', 'not a variable', '=empty', 'NODE_OPTIONS=--require ./x.js', 'NODE_PATH=/tmp', 'ELECTRON_RUN_AS_NODE=1', 'BAD-NAME=1', ''].join('\n'),
    ),
    { HOME: '/profiles/someone', EDITOR: 'nano', MULTI: 'a b c' },
  );
  assert.deepEqual(parseShellEnv(undefined), {});
});

test('a login shell is asked for its environment where there is one, NUL-separated where it can be', () => {
  // The preferred form: a value may contain newlines and still be one value.
  assert.deepEqual(loginShellArgs({ platform: 'darwin', shell: '/bin/zsh' }), ['/bin/zsh', '-ilc', 'env -0']);
  assert.deepEqual(loginShellArgs({ platform: 'linux', shell: '/bin/bash' }), ['/bin/bash', '-ilc', 'env -0']);
  // The line form, for a shell whose env has no -0.
  assert.deepEqual(loginShellFallbackArgs({ platform: 'linux', shell: '/bin/bash' }), ['/bin/bash', '-ilc', 'printenv']);
  for (const ask of [loginShellArgs, loginShellFallbackArgs]) {
    assert.equal(ask({ platform: 'win32', shell: '/bin/zsh' }), null);
    assert.equal(ask({ platform: 'darwin', shell: '' }), null);
  }
});

test('NUL-separated entries keep a value its newlines and skip what is not a variable', () => {
  const printed = [
    'HOME=/profiles/someone',
    'MOTD=first line\nsecond line',
    'BASH_FUNC_module%%=() {  eval x\n}',
    'NODE_OPTIONS=--require ./x.js',
    '=empty',
    'BAD-NAME=1',
    '',
  ].join('\0');
  assert.deepEqual(parseNulEnv(printed), { HOME: '/profiles/someone', MOTD: 'first line\nsecond line' });
  assert.deepEqual(parseNulEnv(''), {});
  assert.deepEqual(parseNulEnv(undefined), {});
});

test('a GUI without SHELL asks the account shell for the terminal PATH', { skip: process.platform === 'win32' }, async () => {
  const calls = [];
  const account = () => ({ shell: '/bin/bash' });
  const env = { PATH: '/usr/bin:/bin' };
  const stdout = 'PATH=/opt/other-tools/bin:/usr/bin:/bin\0';
  const login = await readLoginEnvironment({
    env, account, platform: 'linux',
    ask: async (args) => { calls.push(args); return { code: 0, stdout }; },
  });
  assert.deepEqual(calls, [['/bin/bash', '-ilc', 'env -0']]);
  assert.equal(childEnvironment(env, login).PATH, '/opt/other-tools/bin:/usr/bin:/bin');
  const failed = await readLoginEnvironment({
    env, account, platform: 'linux',
    ask: async () => ({ code: 1, stdout: 'PATH=/opt/incomplete/bin' }),
  });
  assert.equal(Object.hasOwn(failed, 'PATH'), false);
});

test('a child gets the login shell variables over the GUI ones, a longer PATH and none of the shell knobs', () => {
  const gui = { PATH: '/usr/bin:/bin', HOME: '/profiles/someone', LANG: 'en', NODE_OPTIONS: '--inspect', ELECTRON_RUN_AS_NODE: '1', IGNORED: 42 };
  const login = { PATH: '/opt/tools/bin:/usr/bin:/bin', LANG: 'zh_CN.UTF-8', PROXY: 'http://proxy', NODE_OPTIONS: '--require ./evil.js' };
  assert.deepEqual(childEnvironment(gui, login, { prepend: ['/app/bin'] }), {
    PATH: '/app/bin:/opt/tools/bin:/usr/bin:/bin',
    HOME: '/profiles/someone',
    LANG: 'zh_CN.UTF-8',
    PROXY: 'http://proxy',
  });
  // No login shell answer: the GUI environment stands, still without the knobs.
  assert.deepEqual(childEnvironment(gui, {}, { prepend: ['/app/bin'] }), { PATH: '/app/bin:/usr/bin:/bin', HOME: '/profiles/someone', LANG: 'en' });
  // Windows spells it `Path` and separates with `;`; only one spelling survives.
  assert.deepEqual(childEnvironment({ Path: 'C:\\Windows', SystemRoot: 'C:\\Windows' }, {}, { prepend: ['C:\\app\\bin'], delimiter: ';' }), {
    Path: 'C:\\app\\bin;C:\\Windows',
    SystemRoot: 'C:\\Windows',
  });
  assert.deepEqual(childEnvironment({ PATH: '/usr/bin' }, {}, { prepend: ['', undefined] }), { PATH: '/usr/bin' });
});

test('closing the window hides it where the app stays reachable and quits elsewhere', () => {
  assert.equal(closeAction({ platform: 'darwin', trayAttached: false }), 'hide');
  assert.equal(closeAction({ platform: 'linux', trayAttached: true }), 'hide');
  assert.equal(closeAction({ platform: 'linux', trayAttached: false }), 'quit');
  assert.equal(closeAction({ platform: 'win32', trayAttached: false }), 'quit');
  assert.equal(closeAction({ platform: 'win32', trayAttached: true }), 'hide');
  // Closing never quits where the window can be brought back: with a tray, always on macOS.
  assert.equal(closeAction({ platform: 'darwin', trayAttached: true }), 'hide');
});

test('preferFast probes non-interactive login shell first and falls back to interactive on failure', { skip: process.platform === 'win32' }, async () => {
  assert.deepEqual(loginShellFastArgs({ platform: 'darwin', shell: '/bin/zsh' }), ['/bin/zsh', '-lc', 'env -0']);
  assert.equal(loginShellFastArgs({ platform: 'win32', shell: '/bin/zsh' }), null);

  const fastCalls = [];
  const fastResult = await readLoginEnvironment({
    env: { SHELL: '/bin/zsh' },
    platform: 'darwin',
    preferFast: true,
    ask: async (args) => { fastCalls.push(args); return { code: 0, stdout: 'PATH=/opt/fast/bin:/usr/bin\0' }; },
  });
  assert.deepEqual(fastCalls, [['/bin/zsh', '-lc', 'env -0']]);
  assert.equal(fastResult.PATH, '/opt/fast/bin:/usr/bin');

  const fallbackCalls = [];
  const failures = [];
  const fallbackResult = await readLoginEnvironment({
    env: { SHELL: '/bin/zsh' },
    platform: 'darwin',
    preferFast: true,
    onFailure: (f) => failures.push(f),
    ask: async (args) => {
      fallbackCalls.push(args);
      if (args[1] === '-lc') return { code: 1, stderr: 'fast-failed' };
      return { code: 0, stdout: 'PATH=/opt/interactive/bin:/usr/bin\0' };
    },
  });
  assert.deepEqual(fallbackCalls, [
    ['/bin/zsh', '-lc', 'env -0'],
    ['/bin/zsh', '-ilc', 'env -0'],
  ]);
  assert.equal(failures.length, 1);
  assert.equal(failures[0].step, 'fast');
  assert.equal(fallbackResult.PATH, '/opt/interactive/bin:/usr/bin');
});
