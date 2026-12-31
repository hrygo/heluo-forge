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
import { classifyTarget, displayCaptureAllowed, fullscreenAllowed, isDisplayCaptureRequest, isTrustedNavigation, MEETING_POPOUT_FRAME_NAME, meetingPopoutAllowed, permissionAllowed } from '../src/navigation.mjs';
import { childEnvironment, loginShellArgs, loginShellFallbackArgs, parseNulEnv, parseShellEnv, readLoginEnvironment } from '../src/shell-env.mjs';

// A process token in an announcement. Its absence from every refusal is asserted.
const TOKEN = 'process-token-7f3a9c';
const WORKSPACE = `http://${LOOPBACK_HOST}:43210`;
const LAUNCH = `${WORKSPACE}/?token=${TOKEN}`;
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
  const mail = (local) => `${local}@corp.example`;
  assert.equal(classifyTarget(`mailto:${mail('alice')}`, { origin }), 'external');
  assert.equal(classifyTarget(`mailto:${mail('alice')},${mail('bob')}?subject=Hello&cc=${mail('carol')}`, { origin }), 'external');
  for (const target of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ms-settings:',
    'ftp://example.corp.example/',
    WITH_CREDENTIALS + 'example.corp.example/',
    'not a url',
    'mailto:',
    'mailto:not-an-email',
    `mailto:${mail('alice')}?attach=/etc/passwd`,
    `mailto:${mail('alice')}?subject=Hi\r\nBcc:${mail('evil')}`,
    `mailto:${mail('alice')}?cc=invalid`,
    `mailto:${mail('alice')}?body=${'a'.repeat(520)}`,
  ]) {
    assert.equal(classifyTarget(target, { origin }), 'block', target);
  }
});

test('the default policy denies every permission without a trusted page', () => {
  for (const kind of ['media', 'geolocation', 'notifications', 'fullscreen', 'clipboard-read', 'clipboard-sanitized-write', 'pointerLock', 'openExternal', 'unknown']) {
    assert.equal(permissionAllowed(kind), false);
  }
  // Nor is a screen: a request that says all the right things of itself is still not trusted.
  assert.equal(displayCaptureAllowed('media', { isMainFrame: true, requestingUrl: `${WORKSPACE}/`, mediaTypes: [] }), false);
  assert.equal(displayCaptureAllowed('media'), false);
});

test('a media request is a screen capture only by its empty media list', () => {
  assert.equal(isDisplayCaptureRequest({ mediaTypes: [] }), true);
  for (const details of [{ mediaTypes: ['video'] }, { mediaTypes: ['audio'] }, { mediaTypes: ['audio', 'video'] }, {}, { mediaTypes: undefined }, { mediaTypes: null }, { mediaTypes: '' }, { mediaTypes: {} }, undefined, null]) {
    assert.equal(isDisplayCaptureRequest(details), false, JSON.stringify(details));
  }
});

test('the loaded workspace may ask for its screen; a camera, a microphone, another page or another permission may not', () => {
  const isWorkspacePage = (url) => typeof url === 'string' && url.startsWith(`${WORKSPACE}/`);
  const screen = { isMainFrame: true, requestingUrl: `${WORKSPACE}/session/abc`, mediaTypes: [] };
  assert.equal(displayCaptureAllowed('media', screen, isWorkspacePage), true);
  // The same permission string with a list is a camera or a microphone.
  for (const mediaTypes of [['video'], ['audio'], ['audio', 'video']]) {
    assert.equal(displayCaptureAllowed('media', { ...screen, mediaTypes }, isWorkspacePage), false, mediaTypes.join('+'));
  }
  // Only the main frame of the page the shell loaded.
  assert.equal(displayCaptureAllowed('media', { ...screen, isMainFrame: false }, isWorkspacePage), false);
  assert.equal(displayCaptureAllowed('media', { ...screen, isMainFrame: undefined }, isWorkspacePage), false);
  for (const requestingUrl of ['https://elsewhere.corp.example/', `${WORKSPACE}:9999/`, 'file:///brand/status.html', undefined]) {
    assert.equal(displayCaptureAllowed('media', { ...screen, requestingUrl }, isWorkspacePage), false, String(requestingUrl));
  }
  // Only this permission: the clipboard rules did not grow a screen.
  for (const kind of ['clipboard-sanitized-write', 'clipboard-read', 'geolocation', 'fullscreen', 'unknown']) {
    assert.equal(displayCaptureAllowed(kind, screen, isWorkspacePage), false, kind);
  }
  assert.equal(permissionAllowed('media', screen, isWorkspacePage), false, 'the check handler, which has no media list, grants no screen');
  // Without a page to trust nothing is trusted.
  assert.equal(displayCaptureAllowed('media', screen), false);
  assert.equal(displayCaptureAllowed('media', screen, null), false);
});

test('only a trusted main-frame document may enter fullscreen, and only the fixed about:blank meeting popout is allowed', () => {
  const isWorkspacePage = (url) => typeof url === 'string' && url.startsWith(`${WORKSPACE}/`);
  const fsDetails = { isMainFrame: true, requestingUrl: `${WORKSPACE}/session/abc` };
  assert.equal(fullscreenAllowed('fullscreen', fsDetails, isWorkspacePage), true);
  assert.equal(fullscreenAllowed('fullscreen', { ...fsDetails, isMainFrame: false }, isWorkspacePage), false);
  assert.equal(fullscreenAllowed('fullscreen', { ...fsDetails, requestingUrl: 'https://elsewhere.corp.example/' }, isWorkspacePage), false);
  assert.equal(fullscreenAllowed('media', fsDetails, isWorkspacePage), false);

  assert.equal(meetingPopoutAllowed({ frameName: MEETING_POPOUT_FRAME_NAME, url: 'about:blank', disposition: 'new-window' }, { ready: true }), true);
  assert.equal(meetingPopoutAllowed({ frameName: MEETING_POPOUT_FRAME_NAME, url: '', disposition: 'new-window' }, { ready: true }), true);
  assert.equal(meetingPopoutAllowed({ frameName: MEETING_POPOUT_FRAME_NAME, url: 'about:blank', disposition: 'new-window' }, { ready: false }), false);
  assert.equal(meetingPopoutAllowed({ frameName: 'other', url: 'about:blank', disposition: 'new-window' }, { ready: true }), false);
  assert.equal(meetingPopoutAllowed({ frameName: MEETING_POPOUT_FRAME_NAME, url: 'https://elsewhere.corp.example/', disposition: 'new-window' }, { ready: true }), false);
  assert.equal(meetingPopoutAllowed({ frameName: MEETING_POPOUT_FRAME_NAME, url: 'about:blank', postBody: { data: [] } }, { ready: true }), false);
  assert.equal(meetingPopoutAllowed({ frameName: MEETING_POPOUT_FRAME_NAME, url: 'about:blank', disposition: 'background-tab' }, { ready: true }), false);
});

test('a trusted open window loads only its registered origins and its own registered callback, by origin and path', () => {
  const policy = {
    origins: ['https://docs.corp.example', 'https://iam.corp.example'],
    callbacks: ['http://127.0.0.1:53682/callback', 'http://[::1]:53682/callback'],
  };
  assert.equal(isTrustedNavigation('https://docs.corp.example/openapi/oauth2/auth?client_id=x', policy), 'origin');
  assert.equal(isTrustedNavigation('https://iam.corp.example/login', policy), 'origin');
  // A registered site's own routing is its own: the path and the fragment are not judged.
  assert.equal(isTrustedNavigation('https://iam.corp.example/#/login?redirect=1', policy), 'origin');
  assert.equal(isTrustedNavigation('http://docs.corp.example/', policy), null, 'the scheme is part of an origin');
  // The callback's query is the protocol's: the one-time code and the state are not looked at.
  assert.equal(isTrustedNavigation('http://127.0.0.1:53682/callback?code=opaque&state=s', policy), 'callback');
  assert.equal(isTrustedNavigation('http://[::1]:53682/callback?code=opaque', policy), 'callback');
  for (const [target, why] of [
    ['https://a.docs.corp.example/', 'a subdomain is another origin'],
    ['https://docs.corp.example:8443/', 'a port is part of an origin'],
    ['http://127.0.0.1:53682/', 'the callback is one path'],
    ['http://127.0.0.1:53682/callback/other', 'not a prefix'],
    ['http://127.0.0.1:53683/callback', 'another port is another address'],
    ['http://localhost:53682/callback', 'a name is not the literal'],
    ['http://127.0.0.1:53682/callback#frag', 'a fragment is not the protocol'],
    ['file:///etc/passwd', 'not a web address'],
    'javascript:alert(1)',
    WITH_CREDENTIALS + 'docs.corp.example/',
    'not a url',
  ]) {
    assert.equal(isTrustedNavigation(target, policy), null, `${target}: ${why}`);
  }
  // Without a policy nothing is trusted, and nothing is trusted by default.
  assert.equal(isTrustedNavigation('https://docs.corp.example/', { origins: [], callbacks: [] }), null);
  assert.equal(isTrustedNavigation('https://docs.corp.example/'), null);
  assert.equal(isTrustedNavigation('https://docs.corp.example/', null), null);
  // A callback listed on an origin that is registered too is still recognised as the callback.
  const sameOrigin = { origins: ['http://127.0.0.1:53682'], callbacks: ['http://127.0.0.1:53682/callback'] };
  assert.equal(isTrustedNavigation('http://127.0.0.1:53682/callback?code=x', sameOrigin), 'callback');
  assert.equal(isTrustedNavigation('http://127.0.0.1:53682/other', sameOrigin), 'origin');
  assert.equal(isTrustedNavigation('http://127.0.0.1:53682/callback#frag', sameOrigin), 'origin');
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
