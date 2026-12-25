import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FAILURE_CODES } from '../src/client/failures.ts';
import { en, zh } from '../src/client/locales.ts';
import { ROOM_ID_EXAMPLE } from '../src/client/protocol.ts';
import { STYLE_ID, ensureStyles, styles } from '../src/client/styles.ts';
import { InMeetingView, Lobby, LobbyView, MeetingIcon, MeetingPanel, PANEL_ID, Room } from '../src/client/views.ts';

const h = React.createElement;

/** The Host's translate, as far as the words go: a key of the dictionary, its `{name}` filled in; a missing key shows as itself. */
function translate(dictionary) {
  return (key, params) => (dictionary[key] ?? key).replace(/\{(\w+)\}/gu, (_, name) => String(params?.[name] ?? ''));
}
const t = translate(zh);

function snap(over = {}) {
  return {
    phase: 'lobby', lobby: 'ready', account: '张三', busy: '', roomId: null, meetingTitle: '', participants: [], me: null,
    sharer: null, localSharing: false, connection: 'connected', media: true, invite: 'idle', notice: null, streams: 0, ...over,
  };
}

function meeting(over = {}) {
  return snap({
    phase: 'in-meeting', roomId: 'ABC-123-DEF', meetingTitle: '周会', me: 'socket-1', sharer: null, media: true,
    participants: [{ id: 'socket-1', name: '张三' }, { id: 'socket-2', name: '李四' }], ...over,
  });
}

function fakeEngine(state, stream = null) {
  const calls = [];
  const name = (method) => (...args) => { calls.push([method, ...args]); return Promise.resolve(); };
  return {
    calls, state,
    getSnapshot: () => state,
    subscribe: () => () => {},
    refreshAccount: name('refreshAccount'), start: name('start'), join: name('join'), share: name('share'),
    stopShare: name('stopShare'), copyInvite: name('copyInvite'), leave: name('leave'), dispose: name('dispose'),
    remoteStream: () => stream, localStream: () => stream, inviteLink: () => 'http://meeting.corp.example:3000/?roomId=ABC-123-DEF',
    openAccountSettings: undefined,
  };
}

/** The elements of a tree the view returned, in document order, without rendering the components inside it. */
function nodes(element) {
  if (Array.isArray(element)) return element.flatMap(nodes);
  if (element === null || element === undefined || typeof element === 'string' || typeof element === 'number' || typeof element === 'boolean') return [];
  if (!element.props) return [];
  return [element, ...nodes(element.props.children)];
}
const byType = (tree, type) => nodes(tree).filter((element) => element.type === type);
const textOf = (html) => html.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
const has = (html, text) => assert.ok(textOf(html).includes(text), `expected the text "${text}" in: ${textOf(html).slice(0, 200)}`);
/** A React event as the handlers read it. */
const event = (target = {}) => ({ currentTarget: target, preventDefault() { this.prevented = true; } });

const lobbyHtml = (state, engine = fakeEngine(state), dictionary = zh) => renderToStaticMarkup(h(LobbyView, { state, engine, t: translate(dictionary) }));
const roomHtml = (state, engine = fakeEngine(state)) => renderToStaticMarkup(h(InMeetingView, { state, engine, t }));
const noActions = { setTopic() {}, setCode() {}, start() {}, join() {}, recheck() {}, openSettings() {} };
const renderLobby = (state, over = {}) => Lobby({ state, t, topic: '', code: '', canOpenSettings: false, actions: noActions, ...over });
const roomActions = { togglePeople() {}, copyInvite() {}, share() {}, stopShare() {}, leave() {} };
const renderRoom = (state, engine = fakeEngine(state), over = {}) => Room({ state, engine, t, showPeople: true, actions: roomActions, ...over });

test('the lobby states who is signed in and whether a meeting can start, in the words of the dictionary', () => {
  const ready = lobbyHtml(snap({ lobby: 'ready' }));
  has(ready, '小原会议');
  has(ready, '当前账号：张三');
  assert.doesNotMatch(ready, /fmeet-status-warning/u);
  assert.equal((ready.match(/<button/gu) ?? []).length, 2, 'no buttons but start and join');
  assert.doesNotMatch(ready, /disabled/u, 'both are available');

  has(lobbyHtml(snap({ lobby: 'checking', account: null })), '正在确认登录状态…');
  for (const [lobby, words] of [
    ['iam-required', '请先在「设置 → 企业账号」登录后使用会议。'], ['config-incomplete', '会议服务地址未配置，请联系管理员。'],
    ['host-unavailable', '本机服务暂不可用，请稍后重试。'], ['forbidden', '当前登录无权使用会议功能。'],
  ]) {
    const html = lobbyHtml(snap({ lobby, account: null }));
    has(html, words);
    assert.match(html, /fmeet-status-warning/u, lobby);
    has(html, '重新检查');
    assert.equal((html.match(/disabled/gu) ?? []).length, 2, `${lobby}: start and join are not available`);
    assert.doesNotMatch(html, /当前账号/u, `${lobby}: no employee is claimed`);
  }
  const english = lobbyHtml(snap({ lobby: 'ready' }), fakeEngine(snap({ lobby: 'ready' })), en);
  has(english, 'XiaoYuan Meeting');
  has(english, 'Signed in as 张三');
  assert.equal(/\{[a-z]+\}/u.test(english), false, 'every placeholder is filled');
});

test('the lobby offers to open the settings only when the Host can, and says why a code was not taken', () => {
  const blocked = snap({ lobby: 'iam-required', account: null });
  assert.equal(lobbyHtml(blocked).includes('打开设置'), false);
  const opener = fakeEngine(blocked);
  opener.openAccountSettings = () => {};
  has(lobbyHtml(blocked, opener), '打开设置');
  const refused = lobbyHtml(snap({ notice: { code: 'MEETING_BAD_INPUT', params: { example: ROOM_ID_EXAMPLE }, tone: 'error' } }));
  has(refused, `请输入正确的会议号（如 ${ROOM_ID_EXAMPLE}）或邀请链接。`);
  assert.match(refused, /class="fmeet-notice fmeet-notice-error" role="alert"/u);
  const quiet = lobbyHtml(snap({ notice: { code: 'MEETING_LEFT', tone: 'info' } }));
  has(quiet, '已离开会议。');
  assert.match(quiet, /role="status"/u);
  assert.doesNotMatch(quiet, /role="alert"/u);
  const joining = lobbyHtml(snap({ busy: 'join' }));
  has(joining, '正在加入会议…');
  assert.equal((joining.match(/disabled/gu) ?? []).length, 4, 'nothing can be started while a join is on its way');
});

test('in the lobby, what is typed reaches the actions, and each button does the one thing it says', () => {
  const calls = [];
  const actions = {
    setTopic: (value) => calls.push(['topic', value]), setCode: (value) => calls.push(['code', value]),
    start: () => calls.push(['start']), join: () => calls.push(['join']), recheck: () => calls.push(['recheck']), openSettings: () => calls.push(['settings']),
  };
  const tree = Lobby({ state: snap({ lobby: 'iam-required', account: null }), t, topic: '周会', code: 'ABC-123-DEF', canOpenSettings: true, actions });
  const [topic, code] = byType(tree, 'input');
  assert.equal(topic.props.value, '周会');
  assert.equal(code.props.value, 'ABC-123-DEF');
  assert.equal(topic.props['aria-label'], '会议主题（可选）');
  topic.props.onChange(event({ value: '评审' }));
  code.props.onChange(event({ value: 'xyz' }));
  const buttons = byType(tree, 'button');
  assert.deepEqual(buttons.map((button) => textOf(renderToStaticMarkup(button))), ['打开设置', '重新检查', '发起会议', '加入']);
  // The join button is the form's submit: it has no handler of its own.
  for (const button of buttons) if (typeof button.props.onClick === 'function') button.props.onClick(event());
  const [form] = byType(tree, 'form');
  const submitted = event();
  form.props.onSubmit(submitted);
  assert.equal(submitted.prevented, true, 'the form does not post the page');
  assert.deepEqual(calls, [['topic', '评审'], ['code', 'xyz'], ['settings'], ['recheck'], ['start'], ['join']]);
});

test('the lobby keeps start and join from a lobby that is not ready, and from nothing else', () => {
  for (const lobby of ['checking', 'ready']) {
    const tree = renderLobby(snap({ lobby }));
    assert.equal(byType(tree, 'button').every((button) => button.props.disabled === false), true, lobby);
  }
  for (const lobby of ['iam-required', 'config-incomplete', 'host-unavailable', 'forbidden']) {
    const tree = renderLobby(snap({ lobby, account: null }));
    const primary = byType(tree, 'button').filter((button) => button.props.className.includes('fmeet-btn-primary'));
    assert.equal(primary.length, 2);
    assert.equal(primary.every((button) => button.props.disabled === true), true, lobby);
  }
  const busy = renderLobby(snap({ busy: 'share' }));
  assert.equal(byType(busy, 'button').every((button) => button.props.disabled === true), true);
  assert.equal(byType(busy, 'input').every((input) => input.props.disabled === true), true);
});

test('the meeting shows its title, its code and the way to invite others', () => {
  const html = roomHtml(meeting());
  has(html, '周会');
  has(html, '会议号 ABC-123-DEF');
  has(html, '复制邀请链接');
  assert.match(html, /class="fmeet-code">ABC-123-DEF</u);
  has(roomHtml(meeting({ invite: 'copied' })), '已复制');
  // When the clipboard is not to be had, the link is there to be copied by hand.
  const manual = roomHtml(meeting({ invite: 'manual' }));
  has(manual, '复制失败，请选中下面的链接手动复制。');
  assert.match(manual, /readOnly=""[^>]*value="http:\/\/meeting\.corp\.example:3000\/\?roomId=ABC-123-DEF"/u);
  has(roomHtml(meeting({ meetingTitle: '' })), '未命名会议');
});

test('the stage says what is on it: nothing, this side, someone else, a lost connection, or no media at all', () => {
  has(roomHtml(meeting()), '暂无共享。会议中的任何人都可以共享自己的屏幕或窗口。');
  has(roomHtml(meeting({ localSharing: true })), '你正在共享所选的屏幕或窗口。');
  has(roomHtml(meeting({ sharer: { id: 'socket-2', name: '李四' } })), '李四 正在共享');
  has(roomHtml(meeting({ sharer: { id: 'socket-9', name: '' } })), '参会人 正在共享');
  has(roomHtml(meeting({ connection: 'reconnecting' })), '正在重连…');
  has(roomHtml(meeting({ media: false })), '当前环境无法收发共享画面。');
  const stream = { id: 'stream' };
  const watching = roomHtml(meeting({ sharer: { id: 'socket-2', name: '李四' } }), fakeEngine(meeting({}), stream));
  assert.match(watching, /<video[^>]*class="fmeet-video"[^>]*muted=""/u);
  assert.match(watching, /autoPlay=""/u);
  assert.match(watching, /playsInline=""/u);
  assert.equal((roomHtml(meeting()).match(/<video/gu) ?? []).length, 0, 'no element without a picture');
});

test('the participants are listed with who is this side and who is sharing, and can be hidden', () => {
  const html = roomHtml(meeting({ localSharing: true }));
  has(html, '参会人员 · 2 人');
  assert.match(html, /class="fmeet-person-name">张三<\/span><span class="fmeet-tag">我<\/span><span class="fmeet-tag">共享中<\/span>/u);
  assert.match(html, /class="fmeet-person-name">李四<\/span><\/li>/u);
  const watching = roomHtml(meeting({ sharer: { id: 'socket-2', name: '李四' } }));
  assert.match(watching, /李四<\/span><span class="fmeet-tag">共享中<\/span>/u);
  assert.match(watching, /张三<\/span><span class="fmeet-tag">我<\/span><\/li>/u, 'this side is not marked as sharing');
  const hidden = renderRoom(meeting(), fakeEngine(meeting()), { showPeople: false });
  assert.equal(byType(hidden, 'ul').length, 0);
  assert.equal(byType(hidden, 'section').length, 0);
  has(roomHtml(meeting({ participants: [{ id: 'socket-3', name: '' }] })), '参会人');
});

test('the bar offers to share, or to stop sharing, and to leave; each does the one thing it says', () => {
  const calls = [];
  const actions = { togglePeople: () => calls.push('togglePeople'), copyInvite: () => calls.push('copyInvite'), share: () => calls.push('share'), stopShare: () => calls.push('stopShare'), leave: () => calls.push('leave') };
  const tree = renderRoom(meeting(), fakeEngine(meeting()), { actions });
  const buttons = byType(tree, 'button');
  assert.deepEqual(buttons.map((button) => textOf(renderToStaticMarkup(button))), ['复制邀请链接', '共享屏幕', '参会人员', '离开会议']);
  assert.equal(buttons[1].props.disabled, false);
  assert.equal(buttons[2].props['aria-pressed'], true);
  for (const button of buttons) button.props.onClick(event());
  assert.deepEqual(calls, ['copyInvite', 'share', 'togglePeople', 'leave']);

  const stopping = [];
  const stopTree = renderRoom(meeting({ localSharing: true }), fakeEngine(meeting({ localSharing: true })), { actions: { ...actions, stopShare: () => stopping.push('stopShare') } });
  const stop = byType(stopTree, 'button');
  assert.equal(textOf(renderToStaticMarkup(stop[1])), '停止共享');
  assert.equal(stop[1].props.className.includes('fmeet-btn-primary'), false);
  stop[1].props.onClick(event());
  assert.deepEqual(stopping, ['stopShare']);
  has(roomHtml(meeting({ busy: 'share' })), '请选择要共享的内容…');
});

test('a share is offered only when it can start', () => {
  const shareButton = (state) => byType(renderRoom(state), 'button')[1].props.disabled;
  assert.equal(shareButton(meeting()), false);
  assert.equal(shareButton(meeting({ media: false })), true, 'no media');
  assert.equal(shareButton(meeting({ connection: 'reconnecting' })), true, 'no connection');
  assert.equal(shareButton(meeting({ busy: 'share' })), true, 'already asking');
  assert.equal(shareButton(meeting({ busy: 'join' })), true);
  // Someone else sharing is no reason to hide the button: the click says who is sharing.
  assert.equal(shareButton(meeting({ sharer: { id: 'socket-2', name: '李四' } })), false);
});

test('notices in the meeting read by their tone', () => {
  const html = roomHtml(meeting({ notice: { code: 'MEETING_SHARE_BUSY', params: { name: '李四' }, tone: 'error' } }));
  has(html, '李四 正在共享，请等对方停止后再共享。');
  assert.match(html, /fmeet-notice-error" role="alert"/u);
  const reconnected = roomHtml(meeting({ notice: { code: 'MEETING_RECONNECTED', tone: 'success' } }));
  has(reconnected, '已重新连接。');
  assert.match(reconnected, /fmeet-notice-success" role="status"/u);
});

test('the panel shows the lobby or the meeting by the engine, and asks the Host who is signed in when the lobby is shown', async () => {
  const { createMeetingEngine } = await import('../src/client/room.ts');
  const asked = [];
  const engine = createMeetingEngine({
    fetchSession: async () => { asked.push(1); return { displayName: '张三', serverUrl: 'http://meeting.corp.example:3000' }; },
    connect: () => { throw new Error('no meeting is started here'); },
    createDevice: () => { throw new Error('no media here'); },
    displayMedia: async () => { throw new Error('no screen here'); },
    captureAvailable: () => false,
  });
  // A server render does not run effects, so the ask is made the way the panel makes it.
  await engine.refreshAccount();
  assert.equal(asked.length, 1);
  const html = renderToStaticMarkup(h(MeetingPanel, { engine, t }));
  has(html, '小原会议');
  has(html, '当前账号：张三');
  assert.equal(html.includes('fmeet-stage'), false);
  assert.equal(PANEL_ID, 'meeting');
});

test('the icon of the sidebar entry is a screen with a picture, drawn with the colour around it', () => {
  const html = renderToStaticMarkup(h(MeetingIcon, { size: 16 }));
  assert.match(html, /<svg[^>]*viewBox="0 0 16 16"[^>]*stroke="currentColor"/u);
  assert.match(html, /aria-hidden="true"/u);
  assert.match(html, /<rect[^>]*width="13" height="9"/u);
  assert.match(renderToStaticMarkup(h(MeetingIcon)), /width="16" height="16"/u);
});

test('the style is the Host\x27s tokens under the plugin\x27s own names, put on the page once', () => {
  const selectors = styles.split('}').map((rule) => rule.split('{')[0].replace(/:[a-z-]+\([^)]*\)/gu, '')).join(',').split(',').map((selector) => selector.trim()).filter(Boolean);
  assert.ok(selectors.length > 20);
  for (const selector of selectors) assert.match(selector, /^\.fmeet-[a-z-]+/u, selector);
  for (const [, token] of styles.matchAll(/var\((--[\w-]+)/gu)) assert.match(token, /^--dsw-/u, token);
  assert.doesNotMatch(styles, /#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|url\(|@import|!important|font-family|expression\(/iu);
  assert.equal(styles.includes(STYLE_ID), false);

  const made = [];
  const root = { children: [], appendChild(node) { this.children.push(node); node.parentNode = root; } };
  globalThis.document = { head: root, getElementById: () => made.find((node) => node.id === STYLE_ID && node.parentNode !== null) ?? null, createElement: () => { const node = { parentNode: null, remove() { root.children = root.children.filter((child) => child !== node); node.parentNode = null; } }; made.push(node); return node; } };
  try {
    const first = ensureStyles();
    const second = ensureStyles();
    assert.equal(made.length, 1);
    assert.equal(made[0].textContent, styles);
    assert.equal(root.children.length, 1);
    assert.equal(typeof second, 'function');
    first();
    assert.equal(root.children.length, 0);
    ensureStyles();
    assert.equal(root.children.length, 1, 'put back when asked again');
  } finally {
    delete globalThis.document;
  }
});

test('the words exist in both languages, with the same placeholders, and every one the views ask for', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/gu)].map(([, name]) => name).sort();
  for (const [key, chinese] of Object.entries(zh)) {
    assert.equal(chinese.trim().length > 0, true, key);
    assert.equal(en[key].trim().length > 0, true, key);
    assert.deepEqual(placeholders(en[key]), placeholders(chinese), key);
  }
  const views = readFileSync(new URL('../src/client/views.ts', import.meta.url), 'utf8');
  const asked = new Set([...views.matchAll(/\bt\('([^']+)'/gu)].map(([, key]) => key));
  for (const lobby of ['checking', 'iam-required', 'config-incomplete', 'host-unavailable', 'forbidden']) asked.add(`lobby.${lobby}`);
  for (const code of FAILURE_CODES) asked.add(`notice.${code}`);
  for (const key of asked) assert.equal(typeof zh[key], 'string', `${key} is in the dictionaries`);
  // The words the interface shows are all asked for somewhere: none is left over.
  const used = new Set([...asked]);
  for (const key of Object.keys(zh)) assert.equal(used.has(key), true, `${key} is used`);
  for (const text of [...Object.values(zh), ...Object.values(en)]) assert.doesNotMatch(text, /小芳|小原Work|小原办公|小原work/u);
  assert.equal(zh.title, '小原会议');
  assert.equal(en.title, 'XiaoYuan Meeting');
});
