import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FAILURE_CODES } from '../src/client/failures.ts';
import { en, zh } from '../src/client/locales.ts';
import { ROOM_ID_EXAMPLE } from '../src/client/protocol.ts';
import { CAPSULE_ORDER, Capsule, ComposerEntry, SHARE_BAR_ORDER, ShareBar, ShareBarLayer, createBarState, pressCapsule, startAndShare } from '../src/client/composer.ts';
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

test('the conversation entry says what one press does, or where the meeting stands, and is pressed only when there is something to do', () => {
  const capsule = (state, expanded = false) => Capsule({ state, t, expanded, actions: { press() {} } });
  const face = (state) => {
    const tree = capsule(state);
    return {
      text: textOf(renderToStaticMarkup(tree)),
      disabled: byType(tree, 'button')[0].props.disabled,
      tone: byType(tree, 'span').at(-1).props['data-tone'],
    };
  };
  assert.deepEqual(face(snap({ lobby: 'ready' })), { text: '共享屏幕', disabled: false, tone: 'idle' });
  assert.deepEqual(face(snap({ lobby: 'checking', account: null })), { text: '小原会议', disabled: true, tone: 'idle' }, 'nothing is known yet');
  for (const lobby of ['iam-required', 'config-incomplete', 'host-unavailable', 'forbidden']) {
    const blocked = face(snap({ lobby, account: null }));
    assert.equal(blocked.text, '小原会议', lobby);
    assert.equal(blocked.disabled, false, `${lobby}: a press says what is missing`);
    assert.equal(blocked.tone, 'warn', lobby);
  }
  assert.deepEqual(face(snap({ busy: 'join' })), { text: '正在发起…', disabled: true, tone: 'idle' });
  assert.deepEqual(face(meeting()), { text: '会议中', disabled: false, tone: 'ok' });
  assert.deepEqual(face(meeting({ localSharing: true })), { text: '共享中', disabled: false, tone: 'live' });
  const [button] = byType(capsule(meeting(), true), 'button');
  assert.equal(button.props['aria-expanded'], true);
  assert.equal(button.type, 'button');
  const english = (state) => textOf(renderToStaticMarkup(Capsule({ state, t: translate(en), expanded: false, actions: { press() {} } })));
  assert.equal(english(snap({ lobby: 'ready' })), 'Share screen');
  assert.equal(english(meeting()), 'In a meeting');
  assert.equal(english(meeting({ localSharing: true })), 'Sharing');
  assert.equal(english(snap({ busy: 'join' })), 'Starting…');
});

/** An engine whose state moves as its actions are answered: `start` reaches the meeting, `share` puts a share on. */
function steppingEngine(state, { startReaches = true } = {}) {
  const calls = [];
  const lobby = state;
  let current = state;
  const reached = () => ({ ...state, phase: 'in-meeting', roomId: 'ABC-123-DEF', me: 'socket-1' });
  return {
    calls,
    getSnapshot: () => current,
    subscribe: () => () => {},
    refreshAccount: async () => { calls.push('refreshAccount'); },
    start: async () => { calls.push('start'); if (startReaches) current = reached(); },
    join: async () => { calls.push('join'); },
    share: async () => { calls.push('share'); current = { ...current, localSharing: true }; },
    stopShare: async () => { calls.push('stopShare'); },
    copyInvite: async () => { calls.push('copyInvite'); },
    leave: async () => { calls.push('leave'); current = lobby; },
    dispose() { calls.push('dispose'); },
    remoteStream: () => null, localStream: () => null,
    inviteLink: () => (current.phase === 'in-meeting' ? 'http://meeting.corp.example:3000/?roomId=ABC-123-DEF' : ''),
    openAccountSettings: undefined,
    lobby,
  };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

test('one press starts a meeting and shares at once; in a meeting it shows or hides the bar, and otherwise it only says what is missing', async () => {
  const engine = steppingEngine(snap({ lobby: 'ready' }));
  const bar = createBarState();
  pressCapsule(engine, bar);
  assert.equal(bar.getOpen(), true, 'the bar is up before anything is answered');
  assert.deepEqual(engine.calls, ['start']);
  await settled();
  assert.deepEqual(engine.calls, ['start', 'share'], 'the share is asked for as soon as the meeting is reached');
  assert.equal(bar.getOpen(), true, 'the bar stays up to say the meeting is under way');

  const inMeeting = steppingEngine(meeting());
  pressCapsule(inMeeting, bar);
  assert.equal(bar.getOpen(), false, 'a press in a meeting hides the bar that was up');
  pressCapsule(inMeeting, bar);
  assert.equal(bar.getOpen(), true);
  assert.deepEqual(inMeeting.calls, [], 'a meeting already under way is left alone');

  for (const state of [snap({ lobby: 'iam-required', account: null }), snap({ busy: 'join' }), snap({ lobby: 'config-incomplete', account: null })]) {
    const blocked = steppingEngine(state);
    const closed = createBarState();
    pressCapsule(blocked, closed);
    await settled();
    assert.equal(closed.getOpen(), true, 'the bar says what is missing');
    assert.deepEqual(blocked.calls, [], 'nothing is started');
  }
});

test('starting and sharing keeps a meeting already under way, asks for no share twice, and shares nothing after a start that failed', async () => {
  const fromLobby = steppingEngine(snap({ lobby: 'ready' }));
  await startAndShare(fromLobby);
  assert.deepEqual(fromLobby.calls, ['start', 'share']);

  const ongoing = steppingEngine(meeting());
  await startAndShare(ongoing);
  assert.deepEqual(ongoing.calls, ['share'], 'a meeting already under way is not started again');

  const sharing = steppingEngine(meeting({ localSharing: true }));
  await startAndShare(sharing);
  assert.deepEqual(sharing.calls, [], 'a share already on is not asked for again');

  const failed = steppingEngine(snap({ lobby: 'ready' }), { startReaches: false });
  await startAndShare(failed);
  assert.deepEqual(failed.calls, ['start'], 'nothing is shared outside a meeting');
});

const barCalls = () => {
  const calls = [];
  const actions = ['copyInvite', 'share', 'startShare', 'stopShare', 'leave', 'recheck', 'openSettings', 'openPanel', 'close'];
  return { calls, actions: Object.fromEntries(actions.map((name) => [name, () => calls.push(name)])) };
};
const renderBar = (state, { calls = [], canOpenSettings = false, canOpenPanel = false, over = {} } = {}) => {
  const made = barCalls();
  for (const call of calls) made.calls.push(call);
  const tree = ShareBar({ state, engine: fakeEngine(state), t, canOpenSettings, canOpenPanel, actions: made.actions, ...over });
  return { tree, calls: made.calls };
};
const barHtml = (state, options) => renderToStaticMarkup(renderBar(state, options).tree);
const buttonTexts = (tree) => byType(tree, 'button').map((button) => textOf(renderToStaticMarkup(button)));

test('the bar says where the meeting stands, and offers the invite, the share, the way out and the panel', () => {
  const idle = renderBar(meeting(), { canOpenPanel: true });
  has(barHtml(meeting(), { canOpenPanel: true }), '小原会议');
  has(barHtml(meeting(), { canOpenPanel: true }), '会议号 ABC-123-DEF');
  has(barHtml(meeting(), { canOpenPanel: true }), '还没有共享。点「共享屏幕」选择要共享的屏幕或窗口。');
  has(barHtml(meeting(), { canOpenPanel: true }), '把会议号或邀请链接发给同事，对方在「小原会议」里加入即可观看。');
  assert.deepEqual(buttonTexts(idle.tree), ['×', '复制邀请链接', '共享屏幕', '离开会议', '展开面板']);
  assert.deepEqual(buttonTexts(renderBar(meeting()).tree), ['×', '复制邀请链接', '共享屏幕', '离开会议'], 'no panel to open, no button for it');
  // The close button is named for what it does, not for the sign it shows.
  assert.equal(byType(renderBar(meeting()).tree, 'button')[0].props['aria-label'], '收起');

  has(barHtml(meeting({ localSharing: true })), '你正在共享所选的屏幕或窗口。');
  assert.deepEqual(buttonTexts(renderBar(meeting({ localSharing: true }), { canOpenPanel: true }).tree), ['×', '复制邀请链接', '停止共享', '离开会议', '展开面板']);
  assert.match(barHtml(meeting({ localSharing: true })), /fmeet-capsule-dot" data-tone="live"/u);
  assert.match(barHtml(meeting()), /fmeet-capsule-dot" data-tone="idle"/u, 'in a meeting where nothing is shared');
  assert.match(barHtml(meeting({ sharer: { id: 'socket-2', name: '李四' } })), /fmeet-capsule-dot" data-tone="ok"/u, 'someone else is sharing');
  has(barHtml(meeting({ connection: 'reconnecting' })), '正在重连…');
  assert.match(barHtml(meeting({ connection: 'reconnecting' })), /fmeet-status-warning" role="status"/u);
  has(barHtml(meeting({ media: false })), '当前环境无法收发共享画面。');
  has(barHtml(meeting({ sharer: { id: 'socket-2', name: '李四' } })), '李四 正在共享');
  has(barHtml(meeting({ sharer: { id: 'socket-9', name: '' } })), '参会人 正在共享');
  has(barHtml(meeting({ busy: 'share' })), '请选择要共享的内容…');
  has(barHtml(meeting({ invite: 'copied' })), '已复制');
  const manual = barHtml(meeting({ invite: 'manual' }));
  has(manual, '复制失败，请选中下面的链接手动复制。');
  assert.match(manual, /readOnly=""[^>]*value="http:\/\/meeting\.corp\.example:3000\/\?roomId=ABC-123-DEF"/u);
  assert.equal(barHtml(meeting()).includes('fmeet-bar-manual'), false);
  // A share is offered only when it can start, as in the panel.
  const shareButton = (state) => byType(renderBar(state).tree, 'button').find((button) => textOf(renderToStaticMarkup(button)) === '共享屏幕')?.props.disabled;
  assert.equal(shareButton(meeting()), false);
  assert.equal(shareButton(meeting({ media: false })), true);
  assert.equal(shareButton(meeting({ connection: 'reconnecting' })), true);
  assert.equal(shareButton(meeting({ busy: 'share' })), undefined, 'the share on its way is named, not offered');
});

test('outside a meeting the bar says what is missing and offers the way past it', () => {
  const signedOut = renderBar(snap({ lobby: 'iam-required', account: null }), { canOpenPanel: true });
  has(barHtml(snap({ lobby: 'iam-required', account: null })), '请先在「设置 → 企业账号」登录后使用会议。');
  assert.deepEqual(buttonTexts(signedOut.tree), ['×', '重新检查', '展开面板'], 'no settings to open, no share to start');
  const withSettings = renderBar(snap({ lobby: 'iam-required', account: null }), { canOpenSettings: true });
  assert.deepEqual(buttonTexts(withSettings.tree), ['×', '打开设置', '重新检查']);
  const ready = renderBar(snap({ lobby: 'ready' }), { canOpenPanel: true });
  has(barHtml(snap({ lobby: 'ready' })), '当前账号：张三');
  assert.deepEqual(buttonTexts(ready.tree), ['×', '共享屏幕', '展开面板'], 'outside a meeting the share starts one');
  assert.deepEqual(buttonTexts(renderBar(snap({ lobby: 'checking', account: null })).tree), ['×'], 'nothing is known yet');
  assert.equal(barHtml(snap({ lobby: 'ready' })).includes('fmeet-bar-code'), false, 'no meeting, no code');
});

test('every button of the bar does the one thing it says', () => {
  const ongoing = renderBar(meeting({ localSharing: true }), { canOpenPanel: true, canOpenSettings: true });
  for (const button of byType(ongoing.tree, 'button')) button.props.onClick(event());
  assert.deepEqual(ongoing.calls, ['close', 'copyInvite', 'stopShare', 'leave', 'openPanel']);

  const outside = renderBar(snap({ lobby: 'iam-required', account: null }), { canOpenPanel: true, canOpenSettings: true });
  for (const button of byType(outside.tree, 'button')) button.props.onClick(event());
  assert.deepEqual(outside.calls, ['close', 'openSettings', 'recheck', 'openPanel']);

  const ready = renderBar(snap({ lobby: 'ready' }), { canOpenPanel: true });
  for (const button of byType(ready.tree, 'button')) button.props.onClick(event());
  assert.deepEqual(ready.calls, ['close', 'startShare', 'openPanel']);
});

test('the bar layer is nothing while the bar is closed, and the bar over the input while it is open', () => {
  const engine = steppingEngine(meeting());
  const bar = createBarState();
  const layer = () => renderToStaticMarkup(h(ShareBarLayer, { engine, bar, t, openPanel: () => {} }));
  assert.equal(layer(), '');
  let changed = 0;
  const off = bar.subscribe(() => { changed += 1; });
  bar.setOpen(true);
  assert.equal(changed, 1);
  assert.equal(bar.getOpen(), true);
  assert.match(layer(), /^<div class="fmeet-bar-layer"><div class="fmeet-sharebar" role="dialog" aria-label="小原会议">/u);
  has(layer(), '还没有共享');
  has(layer(), '展开面板');
  bar.setOpen(false);
  assert.equal(changed, 2);
  assert.equal(layer(), '');
  off();
  bar.setOpen(true);
  assert.equal(changed, 2, 'a listener that is let go hears no more');

  // Without a layout service there is no panel to open, and the bar does without the button.
  const bare = renderToStaticMarkup(h(ShareBarLayer, { engine, bar, t }));
  assert.equal(bare.includes('展开面板'), false);
});

test('the capsule on the page follows the engine and the bar', () => {
  const engine = steppingEngine(snap({ lobby: 'ready' }));
  const bar = createBarState();
  const html = () => renderToStaticMarkup(h(ComposerEntry, { engine, bar, t }));
  assert.match(html(), /^<button type="button" class="fmeet-capsule" aria-expanded="false" title="共享屏幕">/u);
  assert.match(html(), /<svg[^>]*width="14" height="14"[^>]*aria-hidden="true"[^>]*>/u);
  assert.match(html(), /<\/svg><span>共享屏幕<\/span><span class="fmeet-capsule-dot" data-tone="idle" aria-hidden="true"><\/span><\/button>$/u);
  bar.setOpen(true);
  assert.match(html(), /aria-expanded="true"/u);
  assert.equal(CAPSULE_ORDER, 26);
  assert.equal(SHARE_BAR_ORDER, 85);
});

test('the words exist in both languages, with the same placeholders, and every one the views ask for', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/gu)].map(([, name]) => name).sort();
  for (const [key, chinese] of Object.entries(zh)) {
    assert.equal(chinese.trim().length > 0, true, key);
    assert.equal(en[key].trim().length > 0, true, key);
    assert.deepEqual(placeholders(en[key]), placeholders(chinese), key);
  }
  const sources = ['views.ts', 'composer.ts'].map((name) => readFileSync(new URL(`../src/client/${name}`, import.meta.url), 'utf8'));
  const asked = new Set(sources.flatMap((source) => [...source.matchAll(/\bt\('([^']+)'/gu)].map(([, key]) => key)));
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
