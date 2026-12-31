/**
 * What the workspace may show of the desktop, as the shell wires it: which `media`
 * request is let through to ask for a screen, what the display handler refuses by
 * itself, and how the shell's own picker hands a chosen screen back. Driven through
 * the Electron stand-in; each case is a whole shell world, read from the interface
 * and the log.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ORIGIN, LAUNCH, tick, until, world, toldOf } from './helpers/fake-electron.mjs';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const PICKER = '/brand/display-picker.html';
const PICKER_URL = pathToFileURL(PICKER).href;
const SCREENS = [
  { id: 'screen:0:0', name: '屏幕 1', thumbnail: { toDataURL: () => 'data:image/jpeg;base64,c2NyZWVu' } },
  { id: 'window:123:0', name: '季报 - 文档', thumbnail: { toDataURL: () => 'data:image/png;base64,d2lu' } },
];
const HARDENED = { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, devTools: false };

/** A world whose workspace page has loaded, with the screens the system lists and the macOS it pretends to be. */
async function ready(t, { sources = SCREENS, platform, osRelease = '23.6.0', mediaAccess, setTimer, clearTimer } = {}) {
  const fx = world(t, {
    displayPickerPage: PICKER,
    osRelease,
    ...(setTimer === undefined ? {} : { setTimer, clearTimer }),
    electron: {
      displaySources: sources,
      ...(platform === undefined ? {} : { platform }),
      ...(mediaAccess === undefined ? {} : { mediaAccess }),
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: true, origin: ORIGIN });
  t.after(() => fx.processes[0]?.exit());
  return Object.assign(fx, { window: fx.windows[0], contents: fx.windows[0].page.webContents, session: fx.session.defaultSession });
}

/** A request the workspace's main frame makes with the person behind it. */
function askedOf(contents) {
  return { frame: contents.mainFrame, securityOrigin: ORIGIN, videoRequested: true, audioRequested: false, userGesture: true };
}

/** The last thing the shell told its log about a screen capture. */
const lastTold = (fx) => toldOf(fx, 'window.display-capture').at(-1);
const toldLine = (fields) => `info window.display-capture ${JSON.stringify(fields)}`;

/** The picker the shell opened for a waiting request, once its page is asked for. */
async function pickerWindow(fx) {
  const standing = () => fx.windows.at(-1);
  const opened = await until(() => fx.windows.length > 1 && standing().destroyed !== true && standing().webContents.fileLoads !== undefined, 'the picker window');
  assert.notEqual(opened, null, 'the picker window was never opened');
  return standing();
}

/** The page's answer, as the main process hears it: a same-document navigation of the picker's own page. */
/** What the picker answered with comes back on the next turn: the main process waits on the picker's promise. */
async function answer(picker, hash, { url = PICKER_URL, isMainFrame = true } = {}) {
  picker.webContents.own['did-navigate-in-page']({}, `${url}${hash}`, isMainFrame);
  await tick();
}

test('the permission to start a screen capture goes to the loaded workspace main frame alone; a camera, a microphone and the permission check get nothing', async (t) => {
  const load = Promise.withResolvers();
  const fx = world(t, { electron: { workspaceLoad: load.promise }, displayPickerPage: PICKER });
  assert.equal((await fx.shell.outcome).started, true);
  t.after(() => fx.processes[0]?.exit());
  const [window] = fx.windows;
  const contents = window.page.webContents;
  const session = fx.session.defaultSession;
  const ask = (target, details) => {
    const answers = [];
    session.request(target, 'media', (value) => answers.push(value), details);
    return answers[0];
  };
  const screen = { requestingUrl: LAUNCH, isMainFrame: true, securityOrigin: ORIGIN, mediaTypes: [] };

  contents.currentUrl = LAUNCH;
  contents.emit('did-navigate', {}, LAUNCH, 200);
  assert.equal(ask(contents, screen), false, 'before the workspace finishes loading');

  contents.emit('did-finish-load');
  load.resolve();
  assert.equal(ask(contents, screen), true, 'the launch page');
  contents.currentUrl = `${ORIGIN}/session/1`;
  assert.equal(ask(contents, { ...screen, requestingUrl: contents.getURL() }), true, 'a same-origin conversation');

  // A camera or a microphone is the same permission string, with what it asks for.
  for (const mediaTypes of [['video'], ['audio'], ['audio', 'video'], undefined]) {
    assert.equal(ask(contents, { ...screen, requestingUrl: contents.getURL(), mediaTypes }), false, `mediaTypes ${mediaTypes}`);
  }
  // Not from a sub-frame, another view, a page that is gone, or another address.
  assert.equal(ask(contents, { ...screen, isMainFrame: false }), false, 'same-origin subframe');
  assert.equal(ask(window.webContents, screen), false, 'another view sharing the default session');
  assert.equal(ask(null, screen), false, 'no WebContents');
  for (const url of ['https://elsewhere.corp.example/', 'http://127.0.0.1:9999/', 'file:///brand/status.html', 'about:blank']) {
    assert.equal(ask(contents, { ...screen, requestingUrl: url }), false, url);
  }
  // The check names no media, so it could not tell a screen from a camera: it grants none — not even
  // a check that were to name a screen.
  const check = { embeddingOrigin: ORIGIN, isMainFrame: true, requestingUrl: contents.getURL() };
  assert.equal(session.check(contents, 'media', ORIGIN, check), false);
  assert.equal(session.check(contents, 'media', ORIGIN, { ...check, mediaTypes: [] }), false, 'a screen is handed over by the display handler alone');
  // Nothing is granted while the shell is quitting.
  fx.handlers['before-quit'][0]({ preventDefault() {} });
  assert.equal(ask(contents, screen), false, 'during shutdown');
});

test('the display handler refuses on its own what the permission let through: another frame, another origin, no gesture, no picture, a second request, a shell that is quitting', async (t) => {
  const fx = await ready(t);
  const { contents, session } = fx;
  const asked = askedOf(contents);
  const answers = [];
  const ask = (request) => {
    session.displayMedia(request, (streams) => answers.push(streams));
    return answers.at(-1);
  };

  for (const [reason, request] of [
    ['NO_FRAME', { ...asked, frame: undefined }],
    ['NOT_MAIN_FRAME', { ...asked, frame: { page: 'a sub-frame' } }],
    ['ORIGIN', { ...asked, securityOrigin: 'https://elsewhere.corp.example' }],
    ['NO_GESTURE', { ...asked, userGesture: false }],
    ['NO_VIDEO', { ...asked, videoRequested: false }],
  ]) {
    assert.equal(ask(request), null, reason);
    assert.equal(lastTold(fx), toldLine({ event: 'refused', reason }), reason);
  }
  assert.equal(fx.windows.length, 1, 'no picker was opened for a refused request');
  assert.deepEqual(fx.sourceRequests, [], 'nothing was listed for a refused request');
  // The refusal tells why, and nothing about what was on the screen.
  assert.equal(toldOf(fx, 'window.display-capture').some((line) => line.includes('季报')), false);

  // One at a time: while the picker is open for a request, the next is refused.
  const refused = answers.length;
  session.displayMedia(asked, (streams) => answers.push(streams));
  await pickerWindow(fx);
  assert.equal(lastTold(fx), toldLine({ event: 'asked' }), 'a request that is answered is told as asked, with nothing about the screen');
  assert.equal(ask(asked), null, 'a second request while the first is waiting');
  assert.equal(lastTold(fx), toldLine({ event: 'refused', reason: 'BUSY' }));
  // The first is still waiting, and is answered by the picker when the person gives up.
  assert.equal(answers.length, refused + 1, 'only the second request was answered so far');
  await answer(fx.windows.at(-1), '#heluo-pick-cancel');
  assert.equal(answers.length, refused + 2, 'the first request was not disturbed');
  assert.equal(lastTold(fx), toldLine({ event: 'cancelled', reason: 'cancel' }));

  fx.handlers['before-quit'][0]({ preventDefault() {} });
  assert.equal(ask(asked), null, 'during shutdown');
  assert.equal(lastTold(fx), toldLine({ event: 'refused', reason: 'NOT_READY' }));
});

test('a chosen screen is handed over as its picture alone; the picker is a hardened window that is told the list as text and goes once it has answered', async (t) => {
  const fx = await ready(t);
  const { contents, session, window } = fx;
  const answers = [];
  session.displayMedia(askedOf(contents), (streams) => answers.push(streams));
  const picker = await pickerWindow(fx);

  assert.equal(picker.options.parent, window);
  assert.equal(picker.options.modal, true);
  assert.equal(picker.options.show, false);
  assert.deepEqual(picker.options.webPreferences, HARDENED);
  assert.deepEqual(picker.webContents.fileLoads, [{ path: PICKER, query: undefined }]);
  assert.deepEqual(fx.sourceRequests, [{ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: false }]);
  assert.equal(picker.visible, false, 'nothing is shown before its page is there');
  assert.deepEqual(answers, [], 'nothing is handed over before the person chooses');
  // The page goes nowhere and opens nothing: only its own fragment reaches the main process.
  for (const event of ['will-navigate', 'will-redirect']) {
    const guarded = { prevented: false, preventDefault() { this.prevented = true; } };
    picker.webContents.own[event](guarded, 'https://elsewhere.corp.example/');
    picker.webContents.own[event](guarded, `${PICKER_URL}?next=1`);
    assert.equal(guarded.prevented, true, event);
  }
  assert.deepEqual(picker.webContents.open({ url: 'https://elsewhere.corp.example/' }), { action: 'deny' });

  picker.webContents.own['did-finish-load']();
  assert.equal(picker.visible, true);
  assert.equal(picker.menu, undefined, 'the picker has no menu');
  const script = picker.webContents.probes.find((expression) => expression.startsWith('window.__heluoPickerRender?.('));
  assert.notEqual(script, undefined, 'the page is told what to show');
  assert.deepEqual(JSON.parse(script.slice('window.__heluoPickerRender?.('.length, -1)), {
    mode: 'sources',
    sources: [
      { index: 0, kind: 'screen', name: '屏幕 1', thumbnail: 'data:image/jpeg;base64,c2NyZWVu' },
      { index: 1, kind: 'window', name: '季报 - 文档', thumbnail: 'data:image/png;base64,d2lu' },
    ],
  });

  await answer(picker, '#heluo-pick-1');
  assert.deepEqual(answers, [{ video: SCREENS[1] }], 'the source the person chose, as a picture and nothing else');
  assert.equal(picker.destroyed, true, 'the picker goes once it has answered');
  assert.equal(lastTold(fx), toldLine({ event: 'granted', via: 'shell-picker' }));

  // The way is free again: the next request opens the picker afresh.
  session.displayMedia(askedOf(contents), (streams) => answers.push(streams));
  const again = await pickerWindow(fx);
  assert.notEqual(again, picker);
  await answer(again, '#heluo-pick-0');
  assert.deepEqual(answers.at(-1), { video: SCREENS[0] });
});

test("a picker that is cancelled, escaped or closed hands over nothing; only its own page's main-frame fragment is taken for an answer", async (t) => {
  const fx = await ready(t);
  const { contents, session } = fx;
  const answers = [];
  const open = async () => {
    session.displayMedia(askedOf(contents), (streams) => answers.push(streams));
    const picker = await pickerWindow(fx);
    picker.webContents.own['did-finish-load']();
    return picker;
  };

  // Not from a sub-frame, not from another page, not a fragment the page never writes.
  let picker = await open();
  await answer(picker, '#heluo-pick-1', { isMainFrame: false });
  await answer(picker, '#heluo-pick-1', { url: pathToFileURL('/brand/status.html').href });
  await answer(picker, '#heluo-restart-host');
  assert.deepEqual(answers, [], 'nothing that is not the picker speaking ends the wait');
  assert.equal(picker.destroyed, false);
  await answer(picker, '#heluo-pick-cancel');
  assert.deepEqual(answers, [null]);
  assert.equal(lastTold(fx), toldLine({ event: 'cancelled', reason: 'cancel' }));

  // Escape in the picker: the key is swallowed there, and the request ends.
  picker = await open();
  let swallowed = false;
  picker.webContents.own['before-input-event']({ preventDefault() { swallowed = true; } }, { type: 'keyDown', key: 'Escape' });
  assert.equal(swallowed, true);
  await tick();
  assert.deepEqual(answers, [null, null]);
  // A key with a modifier, or another key, is the page's own.
  picker = await open();
  for (const input of [{ type: 'keyDown', key: 'Escape', meta: true }, { type: 'keyDown', key: 'Tab' }, { type: 'keyUp', key: 'Escape' }]) {
    picker.webContents.own['before-input-event']({ preventDefault() { swallowed = true; } }, input);
  }
  assert.equal(swallowed, true);
  assert.equal(picker.destroyed, false, 'no answer yet');
  // The system closed the window, or its page ended: nothing is handed over, and it is told as the picker's end.
  picker.destroy();
  await tick();
  assert.deepEqual(answers.at(-1), null);
  assert.equal(lastTold(fx), toldLine({ event: 'cancelled', reason: 'PICKER_CLOSED' }));

  picker = await open();
  picker.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  await tick();
  assert.deepEqual(answers.at(-1), null);
  assert.equal(lastTold(fx), toldLine({ event: 'cancelled', reason: 'PICKER_CLOSED' }), 'a page that ended is a picker that chose nothing');

  // A place the picker never listed is not a choice.
  picker = await open();
  await answer(picker, '#heluo-pick-9');
  assert.deepEqual(answers.at(-1), null);
  assert.equal(lastTold(fx), toldLine({ event: 'refused', reason: 'PICK_OUT_OF_RANGE' }));
  assert.equal(answers.length, 5, "every request was answered once: none was left waiting, none twice");
});

test('a picker the package does not carry, or a system that lists nothing, ends the request without a screen', async (t) => {
  // No picker page in the package (an older install): the request is refused, not left waiting.
  const bare = world(t, { osRelease: '23.6.0', electron: { displaySources: SCREENS } });
  assert.deepEqual(await bare.shell.outcome, { started: true, origin: ORIGIN });
  t.after(() => bare.processes[0]?.exit());
  const bareAnswers = [];
  bare.session.defaultSession.displayMedia(askedOf(bare.windows[0].page.webContents), (streams) => bareAnswers.push(streams));
  await until(() => bareAnswers.length === 1, 'the request to end without a picker page');
  assert.deepEqual(bareAnswers, [null]);
  assert.equal(lastTold(bare), toldLine({ event: 'failed', reason: 'PICKER_UNAVAILABLE' }));
  assert.equal(bare.windows.length, 1);

  // The system could not list the screens: nothing to choose, nothing handed over.
  const failing = await ready(t);
  failing.setSourceFailure('no capture');
  const failed = [];
  failing.session.displayMedia(askedOf(failing.contents), (streams) => failed.push(streams));
  await until(() => failed.length === 1, 'the request to end when nothing can be listed');
  assert.deepEqual(failed, [null]);
  assert.equal(lastTold(failing), toldLine({ event: 'failed', reason: 'SOURCES_FAILED' }));
  assert.equal(failing.windows.length, 1, 'no picker was opened');
});

test('on macOS that was told not to let the app record the screen, the picker shows the way to the settings instead of a list', async (t) => {
  for (const status of ['denied', 'restricted']) {
    const fx = await ready(t, { platform: 'darwin', mediaAccess: { screen: status } });
    const answers = [];
    fx.session.displayMedia(askedOf(fx.contents), (streams) => answers.push(streams));
    const picker = await pickerWindow(fx);
    picker.webContents.own['did-finish-load']();
    const script = picker.webContents.probes.find((expression) => expression.startsWith('window.__heluoPickerRender?.('));
    assert.deepEqual(JSON.parse(script.slice('window.__heluoPickerRender?.('.length, -1)), { mode: 'denied' }, status);
    assert.deepEqual(fx.sourceRequests, [], `${status}: nothing is listed`);
    assert.deepEqual(answers, [], `${status}: nothing is handed over while the page is up`);
    // The person asks for the settings: the system's own page is opened, and the request still ends without a screen.
    await answer(picker, '#heluo-pick-settings');
    assert.deepEqual(answers, [null]);
    assert.deepEqual(fx.externals, ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture']);
    assert.equal(lastTold(fx), toldLine({ event: 'refused', reason: 'SCREEN_NOT_ALLOWED' }));
  }
  // Allowed, or never asked: there is a list to choose from.
  for (const status of ['granted', 'not-determined']) {
    const fx = await ready(t, { platform: 'darwin', mediaAccess: { screen: status } });
    fx.session.displayMedia(askedOf(fx.contents), () => {});
    const picker = await pickerWindow(fx);
    assert.equal(fx.sourceRequests.length, 1, status);
    await answer(picker, '#heluo-pick-cancel');
  }
  // Other platforms are not asked, and list at once.
  const linux = await ready(t);
  linux.session.displayMedia(askedOf(linux.contents), () => {});
  await pickerWindow(linux);
  assert.equal(linux.sourceRequests.length, 1);
});

for (const [platform, osRelease, useSystemPicker] of [
  ['darwin', '24.0.0', true],
  ['darwin', '25.1.0', true],
  ['darwin', '23.6.0', false],
  ['win32', '24.6.0', false],
  ['linux', '24.6.0', false],
]) test(`the display handler is registered for ${platform} (${osRelease}) with the system picker ${useSystemPicker ? 'on' : 'off'}`, async (t) => {
  const fx = await ready(t, { platform, osRelease });
  assert.equal(typeof fx.session.displayMedia, 'function');
  assert.deepEqual(fx.session.displayMediaOptions, { useSystemPicker });
  // With the system picker the shell's own is never opened: the system asks the person instead.
  const answers = [];
  fx.session.displayMedia(askedOf(fx.contents), (streams) => answers.push(streams));
  await pickerWindow(fx);
  await answer(fx.windows.at(-1), '#heluo-pick-cancel');
  assert.deepEqual(answers, [null]);
});

test('a request waiting for the picker ends without a screen when the window closes or the page that asked is gone; the handler leaves with the window', async (t) => {
  // The shell's own timers are held: a page that is gone is reloaded on one, and that is not what is asked here.
  const fx = await ready(t, { setTimer: () => ({ unref() {} }), clearTimer: () => {} });
  const { contents, session, window } = fx;
  const answers = [];

  // The window is closed (hidden to the tray): a picker over it would be a window over nothing.
  session.displayMedia(askedOf(contents), (streams) => answers.push(streams));
  const picker = await pickerWindow(fx);
  window.close();
  assert.deepEqual(answers, [null]);
  assert.equal(picker.destroyed, true, 'the picker goes with the window');
  assert.equal(lastTold(fx), toldLine({ event: 'cancelled', reason: 'left' }));

  // The workspace page is gone and is to be reloaded: what it asked for is not kept waiting across the reload.
  session.displayMedia(askedOf(contents), (streams) => answers.push(streams));
  const next = await pickerWindow(fx);
  contents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  assert.equal(toldOf(fx, 'renderer.reload').length, 1, 'the page is on its way back, not failed');
  assert.deepEqual(answers, [null, null]);
  assert.equal(next.destroyed, true, 'the picker goes with the page that asked');
  assert.equal(lastTold(fx), toldLine({ event: 'cancelled', reason: 'left' }));
  // Until the page is back nothing of it is taken as asked.
  const refused = answers.length;
  session.displayMedia(askedOf(contents), (streams) => answers.push(streams));
  assert.equal(answers.length, refused + 1, 'refused at once');
  assert.equal(lastTold(fx), toldLine({ event: 'refused', reason: 'NOT_READY' }));

  // The window is gone for good: nothing answers for it any more.
  window.destroy();
  assert.equal(session.displayMedia, null);
});

test('the picker is loaded when a screen is first chosen, never on the way to the window', async () => {
  const capture = await readFile(join(SRC, 'display-capture.mjs'), 'utf8');
  const controller = await readFile(join(SRC, 'shell', 'window-controller.mjs'), 'utf8');
  assert.match(capture, /import\('\.\/display-picker\.mjs'\)/u);
  for (const source of [capture, controller]) {
    assert.equal(/(?:^|\n)\s*(?:import|export)\s+(?:[^'";]*?\bfrom\s*)?['"][^'"]*display-picker\.mjs['"]/u.test(source), false);
  }
});

test('the loaded workspace may enter fullscreen and open one hardened about:blank meeting popout window, closed when the workspace goes', async (t) => {
  const fx = await ready(t);
  const { contents, session, window } = fx;
  const ask = (target, permission, details) => {
    const answers = [];
    session.request(target, permission, (value) => answers.push(value), details);
    return answers[0];
  };
  const fsDetails = { requestingUrl: contents.getURL(), isMainFrame: true };
  assert.equal(ask(contents, 'fullscreen', fsDetails), true);
  assert.equal(session.check(contents, 'fullscreen', ORIGIN, fsDetails), true);
  assert.equal(ask(contents, 'fullscreen', { ...fsDetails, isMainFrame: false }), false);
  assert.equal(ask(contents, 'fullscreen', { requestingUrl: 'https://elsewhere.corp.example/', isMainFrame: true }), false);

  const open = contents.open;
  assert.deepEqual(open({ frameName: 'other', url: 'about:blank', disposition: 'new-window' }), { action: 'deny' });
  assert.deepEqual(open({ frameName: 'forge-meeting-popout', url: 'https://elsewhere.corp.example/', disposition: 'new-window' }), { action: 'deny' });
  const allowed = open({ frameName: 'forge-meeting-popout', url: 'about:blank', disposition: 'new-window' });
  assert.equal(allowed.action, 'allow');
  assert.equal(allowed.overrideBrowserWindowOptions.fullscreenable, true);
  assert.deepEqual(allowed.overrideBrowserWindowOptions.webPreferences, {
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
    webSecurity: true,
    devTools: false,
    backgroundThrottling: false,
  });

  // Simulate Electron creating the child window and verify singleton + fullscreen + zero media + cleanup on close.
  const childNavBlocked = [];
  let childClosed = false;
  let childFocused = 0;
  let childOpenHandler = null;
  const child = {
    isDestroyed: () => childClosed,
    show: () => {},
    focus: () => { childFocused += 1; },
    close: () => { childClosed = true; childHandlers.closed?.(); },
    on: (name, fn) => { childHandlers[name] = fn; },
    webContents: {
      on: (name, fn) => { childNavBlocked.push([name, fn]); },
      setWindowOpenHandler: (fn) => { childOpenHandler = fn; },
    },
  };
  const childHandlers = {};
  contents.emit('did-create-window', child, { frameName: 'forge-meeting-popout' });

  // Second request focuses the existing singleton instead of creating a duplicate.
  assert.deepEqual(open({ frameName: 'forge-meeting-popout', url: 'about:blank', disposition: 'new-window' }), { action: 'deny' });
  assert.equal(childFocused, 1);
  assert.deepEqual(childOpenHandler?.({ url: 'https://elsewhere.corp.example/' }), { action: 'deny' });
  assert.equal(ask(child.webContents, 'fullscreen', { requestingUrl: 'about:blank', isMainFrame: true }), true);
  assert.equal(ask(child.webContents, 'media', { requestingUrl: 'about:blank', isMainFrame: true, mediaTypes: [] }), false, 'popout never gets display capture');

  // Closing/destroying the main window destroys the popout.
  window.destroy();
  assert.equal(childClosed, true);
});
