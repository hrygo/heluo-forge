/**
 * The screen the workspace may show, decided without Electron: which request
 * is answered, what the picker is told, what the page's answer may be, and
 * what is handed over.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

import { DISPLAY_REFUSALS, displayRequestAllowed, pickerSources, screenAccess, screenBlocked, streamsFor, systemPickerAvailable } from '../src/display-capture.mjs';
import { parsePickSignal, pickerBounds } from '../src/display-picker.mjs';

const FRAME = {};
const ORIGIN = 'http://127.0.0.1:43210';
const ASKED = { frame: FRAME, securityOrigin: ORIGIN, videoRequested: true, audioRequested: false, userGesture: true };
const allowed = (request = ASKED, state = {}) => displayRequestAllowed(request, {
  workspaceFrame: FRAME, origin: ORIGIN, ready: true, busy: false, ...state,
});
const asked = (request) => displayRequestAllowed(request, { workspaceFrame: FRAME, origin: ORIGIN, ready: true, busy: false });

test('the workspace may ask for its screen, one request at a time, and each rule that refuses it stands alone', () => {
  assert.equal(allowed(), null);
  // Electron names the request's origin with a trailing slash: it is the same origin.
  assert.equal(allowed({ ...ASKED, securityOrigin: `${ORIGIN}/` }), null);
  assert.equal(allowed({ ...ASKED, securityOrigin: `${ORIGIN}/session/1?x=1#y` }), null);
  // What is asked for: the sound is simply never handed over, so asking for it is not a refusal.
  assert.equal(allowed({ ...ASKED, audioRequested: true }), null);
  const refusals = [
    ['NOT_READY', allowed(ASKED, { ready: false })],
    ['NO_FRAME', allowed({ ...ASKED, frame: undefined })],
    ['NO_FRAME', asked(undefined)],
    ['NO_FRAME', asked(null)],
    ['NO_FRAME', asked({})],
    ['NOT_MAIN_FRAME', allowed({ ...ASKED, frame: {} })],
    ['ORIGIN', allowed({ ...ASKED, securityOrigin: 'https://elsewhere.corp.example' })],
    // Another port, another scheme, a path on another origin, an opaque origin or no address at all.
    ['ORIGIN', allowed({ ...ASKED, securityOrigin: 'http://127.0.0.1:9999/' })],
    ['ORIGIN', allowed({ ...ASKED, securityOrigin: 'https://127.0.0.1:43210/' })],
    ['ORIGIN', allowed({ ...ASKED, securityOrigin: 'http://elsewhere.corp.example/127.0.0.1:43210/' })],
    ['ORIGIN', allowed({ ...ASKED, securityOrigin: 'null' })],
    ['ORIGIN', allowed({ ...ASKED, securityOrigin: undefined })],
    ['ORIGIN', allowed({ ...ASKED, securityOrigin: '' })],
    ['NO_GESTURE', allowed({ ...ASKED, userGesture: false })],
    ['NO_GESTURE', allowed({ ...ASKED, userGesture: undefined })],
    ['NO_VIDEO', allowed({ ...ASKED, videoRequested: false })],
    ['NO_VIDEO', allowed({ ...ASKED, videoRequested: undefined })],
    ['BUSY', allowed(ASKED, { busy: true })],
  ];
  for (const [reason, verdict] of refusals) {
    assert.equal(verdict, DISPLAY_REFUSALS[reason], reason);
  }
  // A workspace frame or an origin the shell does not have refuses everything.
  assert.equal(allowed(ASKED, { workspaceFrame: null }), DISPLAY_REFUSALS.NOT_MAIN_FRAME);
  assert.equal(allowed(ASKED, { origin: null }), DISPLAY_REFUSALS.ORIGIN);
  // When several rules are broken the first one in line is the reason that is told.
  assert.equal(allowed({ frame: undefined, userGesture: false }, { ready: false, busy: true }), DISPLAY_REFUSALS.NOT_READY);
  assert.equal(allowed({ ...ASKED, frame: {}, userGesture: false }, { busy: true }), DISPLAY_REFUSALS.NOT_MAIN_FRAME);
  assert.equal(allowed({ ...ASKED, userGesture: false }, { busy: true }), DISPLAY_REFUSALS.NO_GESTURE);
});

test('the system picker answers on macOS 15 and later, and nowhere else', () => {
  for (const release of ['24.0.0', '24.6.0', '25.1.0', '26.0']) {
    assert.equal(systemPickerAvailable('darwin', release), true, release);
  }
  for (const [platform, release] of [['darwin', '23.6.0'], ['darwin', '15.0'], ['darwin', '9'], ['darwin', ''], ['darwin', undefined], ['darwin', 'macOS 24'], ['win32', '24.0.0'], ['linux', '24.0.0'], [undefined, '24.0.0']]) {
    assert.equal(systemPickerAvailable(platform, release), false, `${platform} ${release}`);
  }
});

test('a chosen source is handed over as a picture, never as sound', () => {
  const source = { id: 'screen:0:0', name: 'Screen 1' };
  const streams = streamsFor(source);
  assert.deepEqual(streams, { video: source });
  assert.equal(Object.hasOwn(streams, 'audio'), false);
});

test('the picker is told each source by its place, the kind the system names for it and its picture as text', () => {
  const sources = [
    { id: 'screen:0:0', name: '屏幕 1', thumbnail: { toDataURL: () => 'data:image/jpeg;base64,c2NyZWVu' } },
    { id: 'window:123:0', name: '<b>季度报表</b> - 浏览器', thumbnail: { toDataURL: () => 'data:image/png;base64,d2lu' } },
    { id: 'window:456:0' },
    { name: 'no id' },
  ];
  assert.deepEqual(pickerSources(sources), [
    { index: 0, kind: 'screen', name: '屏幕 1', thumbnail: 'data:image/jpeg;base64,c2NyZWVu' },
    { index: 1, kind: 'window', name: '<b>季度报表</b> - 浏览器', thumbnail: 'data:image/png;base64,d2lu' },
    { index: 2, kind: 'window', name: '', thumbnail: '' },
    { index: 3, kind: 'window', name: 'no id', thumbnail: '' },
  ]);
  assert.deepEqual(pickerSources([]), []);
});

test('only macOS says whether the app may record the screen, and only denied or restricted blocks the choice', () => {
  assert.equal(screenAccess({ systemPreferences: { getMediaAccessStatus: () => 'granted' } }, 'linux'), null);
  assert.equal(screenAccess({}, 'darwin'), null);
  assert.equal(screenAccess({ systemPreferences: {} }, 'darwin'), null);
  assert.equal(screenAccess({ systemPreferences: { getMediaAccessStatus: () => 'denied' } }, 'darwin'), 'denied');
  assert.equal(screenAccess({ systemPreferences: { getMediaAccessStatus: () => 42 } }, 'darwin'), null);
  assert.equal(screenAccess({ systemPreferences: { getMediaAccessStatus() { throw new Error('no answer'); } } }, 'darwin'), null);
  for (const status of ['denied', 'restricted']) assert.equal(screenBlocked(status), true, status);
  for (const status of ['granted', 'not-determined', null, undefined]) assert.equal(screenBlocked(status), false, String(status));
});

const PAGE = '/brand/display-picker.html';
const pageUrl = pathToFileURL(PAGE).href;
const at = (hash, search = '') => `${pageUrl}${search}${hash}`;

test("the picker's answer is a fragment of its own page, and nothing else is taken for one", () => {
  assert.deepEqual(parsePickSignal(at('#heluo-pick-0'), PAGE), { action: 'pick', index: 0 });
  assert.deepEqual(parsePickSignal(at('#heluo-pick-12'), PAGE), { action: 'pick', index: 12 });
  assert.deepEqual(parsePickSignal(at('#heluo-pick-cancel'), PAGE), { action: 'cancel' });
  assert.deepEqual(parsePickSignal(at('#heluo-pick-settings'), PAGE), { action: 'settings' });
  for (const [url, why] of [
    [at(''), 'no answer'],
    [at('#'), 'an empty answer'],
    [at('#heluo-pick-'), 'no place named'],
    [at('#heluo-pick--1'), 'a negative place'],
    [at('#heluo-pick-1.5'), 'not a whole place'],
    [at('#heluo-pick-12345'), 'more places than the picker lists'],
    [at('#heluo-pick-1x'), 'trailing text'],
    [at('#heluo-pick-cancel', '?src=other'), 'a query the page never writes'],
    [at('#cancel'), 'another page\'s signal'],
    [at('#heluo-restart-host'), 'the workspace\'s signal'],
    [pathToFileURL('/brand/status.html').href + '#heluo-pick-1', 'the status page'],
    [pathToFileURL('/brand/other/display-picker.html').href + '#heluo-pick-1', 'a look-alike in another folder'],
    ['https://corp.example/brand/display-picker.html#heluo-pick-1', 'not a file'],
    ['not a url', 'not an address'],
  ]) {
    assert.equal(parsePickSignal(url, PAGE), null, why);
  }
  // Without the page's own path nothing can be told to be it.
  assert.equal(parsePickSignal(at('#heluo-pick-1'), ''), null);
  assert.equal(parsePickSignal(at('#heluo-pick-1'), undefined), null);
});

test('the picker sits inside the work area, centred on its owner; a small work area wins and Linux names no place', () => {
  const owner = { x: 100, y: 50, width: 1200, height: 800 };
  const large = { x: 0, y: 25, width: 2560, height: 1400 };
  assert.deepEqual(pickerBounds({ owner, workArea: large, platform: 'darwin' }), { width: 760, height: 560, minWidth: 520, minHeight: 360, x: 320, y: 170 });
  assert.deepEqual(pickerBounds({ owner, workArea: large, platform: 'win32' }).x, 320);
  const linux = pickerBounds({ owner, workArea: large, platform: 'linux' });
  assert.equal(Object.hasOwn(linux, 'x'), false);
  assert.equal(Object.hasOwn(linux, 'y'), false);
  assert.deepEqual(
    pickerBounds({ owner, workArea: { x: 0, y: 0, width: 640, height: 400 }, platform: 'darwin' }),
    { width: 640, height: 400, minWidth: 520, minHeight: 360, x: 380, y: 250 },
  );
  // No display named, or an owner without a place: the window is still given a size, and no place is invented.
  const unnamed = pickerBounds({ owner: {}, workArea: null, platform: 'darwin' });
  assert.deepEqual(unnamed, { width: 760, height: 560, minWidth: 520, minHeight: 360 });
  assert.deepEqual(pickerBounds({ platform: 'darwin' }), unnamed);
});
