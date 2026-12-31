import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FAILURE_CODES } from '../src/client/failures.ts';
import { en, zh } from '../src/client/locales.ts';
import { ROOM_ID_EXAMPLE } from '../src/client/protocol.ts';
import { loadClient } from './support/client-bundle.mjs';

const h = React.createElement;
const {
  CAPSULE_ORDER, SHARE_BAR_ORDER, Capsule, ComposerEntry, Lobby, MeetingIcon, MeetingPanel, MeetingTopbar, PANEL_ID, Room, ShareBar, ShareBarLayer,
  createBarState, pressCapsule,
} = loadClient().exported;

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
    phase: 'in-meeting', roomId: 'ABC-123-DEF', meetingTitle: '张三预定的会议', me: 'socket-1', sharer: null, media: true,
    participants: [{ id: 'socket-1', name: '张三' }, { id: 'socket-2', name: '李四' }, { id: 'socket-3', name: '王五' }], ...over,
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
    stopShare: name('stopShare'), copyInvite: name('copyInvite'), copyCode: name('copyCode'), leave: name('leave'), dispose: name('dispose'),
    remoteStream: () => stream, localStream: () => stream,
    inviteText: () => '张三 邀请你加入小原会议\n会议主题：张三预定的会议\n会议号：ABC-123-DEF\n打开「小原 Work → 小原会议」，输入会议号加入',
    openAccountSettings: undefined,
  };
}

/** The elements of a tree, in document order: everything the view built itself, through every prop and not only `children`; what it handed other components stays as it is. */
function nodes(element) {
  if (Array.isArray(element)) return element.flatMap(nodes);
  if (element === null || element === undefined || typeof element !== 'object') return [];
  if (!element.props) return [];
  const found = [element];
  for (const value of Object.values(element.props)) {
    if (Array.isArray(value) || (value !== null && typeof value === 'object' && value.props)) found.push(...nodes(value));
  }
  return found;
}
const byType = (tree, type) => nodes(tree).filter((element) => element.type === type);
const textOf = (html) => html.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
const has = (html, text) => assert.ok(textOf(html).includes(text), `expected the text "${text}" in: ${textOf(html).slice(0, 260)}`);
/** A React event as the handlers read it. */
const event = (target = {}) => ({ currentTarget: target, preventDefault() { this.prevented = true; } });

const panelHtml = (state, engine = fakeEngine(state), dictionary = zh) => renderToStaticMarkup(h(MeetingPanel, { engine, t: translate(dictionary) }));
const lobbyHtml = (state, engine = fakeEngine(state), dictionary = zh) => panelHtml(state, engine, dictionary);
const roomHtml = (state, engine = fakeEngine(state)) => panelHtml(state, engine);
const noActions = { setTopic() {}, setCode() {}, toggleTopic() {}, start() {}, join() {}, recheck() {}, openSettings() {} };
const renderLobby = (state, over = {}) => Lobby({ state, t, topic: '', code: '', showTopic: false, canOpenSettings: false, actions: noActions, ...over });
const roomActions = { togglePeople() {}, copyInvite() {}, share() {}, stopShare() {}, leave() {} };
const renderRoom = (state, engine = fakeEngine(state), over = {}) => Room({ state, engine, t, showPeople: false, actions: roomActions, ...over });

const blocked = ['iam-required', 'config-incomplete', 'host-unavailable', 'forbidden'];

test('the lobby is a single focused column that defaults to the employee meeting title and hides blocked states behind a calm monochrome screen', () => {
  const ready = lobbyHtml(snap({ lobby: 'ready' }));
  assert.match(ready, /^<div class="fui-shell fmeet-shell" data-fui-scope=""><header class="fui-topbar">/u, 'the page shell every panel of the Host shares');
  has(ready, '小原会议');
  has(ready, '张三');
  assert.doesNotMatch(ready, /当前账号/u, 'the top bar shows the name cleanly beside the status dot');
  has(ready, '默认以「张三预定的会议」发起，可随时邀请同事观看屏幕');
  has(ready, '发起会议');
  has(ready, '+ 自定义主题');
  has(ready, '加入');
  assert.equal((ready.match(/fmeet-btn-primary/gu) ?? []).length, 1, 'one primary action on the page');
  // Empty join input keeps the Join button disabled so clicking cannot cause an avoidable error banner.
  assert.match(ready, /class="fmeet-btn fmeet-btn-sm fmeet-join-btn" disabled=""/u);
  assert.equal(ready.includes('aria-label="会议主题"'), false, 'custom topic is collapsed until asked for');

  const checking = lobbyHtml(snap({ lobby: 'checking', account: null }));
  has(checking, '正在确认登录状态…');
  assert.equal(checking.includes('发起会议'), false, 'no flashing disabled forms while checking sign-in');

  for (const [lobby, words, kind] of [
    ['iam-required', '请先在「设置 → 企业账号」登录后使用会议', 'auth-required'],
    ['config-incomplete', '会议服务地址未配置，请联系管理员', 'unavailable'],
    ['host-unavailable', '本机服务暂不可用，请稍后重试', 'degraded'],
    ['forbidden', '当前登录无权使用会议功能', 'error'],
  ]) {
    const html = lobbyHtml(snap({ lobby, account: null }));
    has(html, words);
    assert.ok(html.includes(`data-state="${kind}"`), `${lobby}: the page says what holds the lobby up`);
    has(html, '重新检查');
    assert.equal(html.includes('发起会议'), false, `${lobby}: nothing can be started, so nothing offers to`);
    assert.equal(html.includes('fmeet-status'), false, `${lobby}: no employee is claimed`);
  }

  const english = lobbyHtml(snap({ lobby: 'ready' }), fakeEngine(snap({ lobby: 'ready' })), en);
  has(english, 'XiaoYuan Meeting');
  has(english, 'Start meeting');
  assert.equal(/\{[a-z]+\}/u.test(english), false, 'every placeholder is filled');
});

test('the lobby offers to open the settings only when the Host can, and shows notices under the top bar', () => {
  const signedOut = snap({ lobby: 'iam-required', account: null });
  assert.equal(lobbyHtml(signedOut).includes('打开设置'), false);
  const opener = fakeEngine(signedOut);
  opener.openAccountSettings = () => {};
  has(lobbyHtml(signedOut, opener), '打开设置');

  const refused = lobbyHtml(snap({ notice: { code: 'MEETING_BAD_INPUT', params: { example: ROOM_ID_EXAMPLE }, tone: 'error' } }));
  has(refused, `请输入正确的 9 位会议号（如 ${ROOM_ID_EXAMPLE}）`);
  assert.match(refused, /class="fui-banner-slot" data-level="p2" role="alert"/u);

  const quiet = lobbyHtml(snap({ notice: { code: 'MEETING_LEFT', tone: 'info' } }));
  has(quiet, '已离开会议');
  assert.match(quiet, /class="fui-banner-slot" data-level="p4" role="status"/u);
  assert.doesNotMatch(quiet, /role="alert"/u);

  const joining = lobbyHtml(snap({ busy: 'join' }));
  has(joining, '正在加入会议…');
  assert.equal(byType(renderLobby(snap({ busy: 'join' })), 'button').every((b) => b.props.disabled === true), true);
});

test('in the lobby, both custom topic and join support Enter with IME guards, and join unlocks only for valid input', () => {
  const calls = [];
  const actions = {
    setTopic: (value) => calls.push(['topic', value]),
    setCode: (value) => calls.push(['code', value]),
    toggleTopic: () => calls.push('toggleTopic'),
    start: () => calls.push('start'),
    join: () => calls.push('join'),
    recheck: () => calls.push('recheck'),
    openSettings: () => calls.push('settings'),
  };
  const tree = Lobby({ state: snap({ lobby: 'ready' }), t, topic: '周会', code: '张三 邀请你加入小原会议\n会议号：ABC-123-DEF', showTopic: true, canOpenSettings: false, actions });
  const [topic, code] = byType(tree, 'input');
  assert.equal(topic.props.value, '周会');
  assert.equal(topic.props['aria-label'], '会议主题');
  topic.props.onChange(event({ value: '评审' }));
  code.props.onChange(event({ value: 'xyz' }));

  for (const input of [topic, code]) {
    const kept = Object.assign(event(), { key: 'Enter', nativeEvent: { isComposing: true } });
    input.props.onKeyDown(kept);
    assert.equal(kept.prevented, true, 'IME candidate Enter must not submit');
    const typed = Object.assign(event(), { key: 'Enter', nativeEvent: { isComposing: false } });
    input.props.onKeyDown(typed);
    assert.equal(typed.prevented, undefined);
  }

  const [startForm, joinForm] = byType(tree, 'form');
  const startSubmit = event();
  startForm.props.onSubmit(startSubmit);
  assert.equal(startSubmit.prevented, true);
  const joinSubmit = event();
  joinForm.props.onSubmit(joinSubmit);
  assert.equal(joinSubmit.prevented, true);

  const joinBtn = byType(tree, 'button').find((button) => textOf(renderToStaticMarkup(button)) === '加入');
  assert.equal(joinBtn.props.disabled, false, 'multi-line invite message enables join');
  assert.deepEqual(calls, [['topic', '评审'], ['code', 'xyz'], 'start', 'join']);

  const badInputTree = renderLobby(snap({ lobby: 'ready' }), { code: 'not-a-code' });
  const badJoinBtn = byType(badInputTree, 'button').find((button) => textOf(renderToStaticMarkup(button)) === '加入');
  assert.equal(badJoinBtn.props.disabled, true, 'invalid input keeps join disabled');
});

test('a blocked lobby only offers recovery actions and renders no forms', () => {
  const calls = [];
  const actions = { ...noActions, recheck: () => calls.push('recheck'), openSettings: () => calls.push('settings') };
  const tree = Lobby({ state: snap({ lobby: 'iam-required', account: null }), t, topic: '', code: '', canOpenSettings: true, actions });
  const buttons = byType(tree, 'button');
  assert.deepEqual(buttons.map((button) => textOf(renderToStaticMarkup(button))), ['打开设置', '重新检查']);
  for (const button of buttons) button.props.onClick(event());
  assert.deepEqual(calls, ['settings', 'recheck']);
  assert.equal(byType(tree, 'input').length, 0);
});

test('the meeting topbar combines meeting code and copy invite into one neutral pill, with participant toggle collapsed by default', () => {
  const html = roomHtml(meeting());
  has(html, '张三预定的会议');
  has(html, 'ABC-123-DEF');
  has(html, '复制邀请');
  assert.match(html, /class="fmeet-invite-pill"/u);
  assert.match(html, /class="fmeet-btn fmeet-btn-sm fmeet-people-toggle" aria-pressed="false"/u, 'participants rail starts collapsed');
  has(roomHtml(meeting({ invite: 'copied' })), '已复制');
  has(roomHtml(meeting({ invite: 'code-copied' })), '已复制会议号');
  // Fallback title never says "未命名会议".
  const untitled = roomHtml(meeting({ meetingTitle: '' }));
  has(untitled, '小原会议');
  assert.equal(untitled.includes('未命名会议'), false);

  const manual = roomHtml(meeting({ invite: 'manual' }));
  has(manual, '复制失败，请选中下面的内容手动复制');
  assert.match(manual, /class="fmeet-manual-text" readOnly="" rows="4"/u);
  has(manual, 'ABC-123-DEF');

  const topbarCalls = [];
  const topbar = MeetingTopbar({
    state: meeting(),
    engine: {
      ...fakeEngine(meeting()),
      copyCode: () => { topbarCalls.push('copyCode'); return Promise.resolve(); },
      copyInvite: () => { topbarCalls.push('copyInvite'); return Promise.resolve(); },
    },
    t,
    showPeople: false,
    onTogglePeople: () => topbarCalls.push('togglePeople'),
  });
  for (const button of byType(topbar, 'button')) button.props.onClick(event());
  assert.deepEqual(topbarCalls, ['copyCode', 'copyInvite', 'togglePeople']);
});

test('the empty stage groups title, code, copy invite, and share screen together, and indicates preparing while media loads', () => {
  const idle = roomHtml(meeting());
  has(idle, '张三预定的会议');
  has(idle, 'ABC-123-DEF');
  has(idle, '复制邀请');
  has(idle, '共享屏幕');
  assert.equal((idle.match(/fmeet-btn-primary/gu) ?? []).length, 1, 'one primary button in empty room');
  assert.equal((idle.match(/<video/gu) ?? []).length, 0, 'no video element without a stream');

  const preparing = roomHtml(meeting({ media: false }));
  has(preparing, '准备中…');
  assert.match(preparing, /class="fmeet-btn fmeet-btn-primary" disabled=""/u);

  const unavailable = roomHtml(meeting({ media: false, notice: { code: 'MEETING_MEDIA_UNAVAILABLE', tone: 'error' } }));
  has(unavailable, '当前环境无法收发共享画面');

  const reconnecting = roomHtml(meeting({ connection: 'reconnecting' }));
  has(reconnecting, '正在重连…');

  const stream = { id: 'stream' };
  const sharing = roomHtml(meeting({ localSharing: true }), fakeEngine(meeting({ localSharing: true }), stream));
  assert.match(sharing, /<div class="fmeet-picture" style="--fmeet-ratio:1\.7777777777777777"><video[^>]*class="fmeet-video"[^>]*muted=""/u);
  has(sharing, '你正在共享屏幕 · ABC-123-DEF');
  assert.match(sharing, /class="fmeet-caption" role="status"/u);
  assert.match(sharing, /aria-label="全屏"/u);
  has(sharing, '停止共享');
  assert.equal(sharing.includes('fmeet-btn-primary'), false, 'no primary action while sharing');

  const popped = renderToStaticMarkup(renderRoom(meeting({ localSharing: true }), fakeEngine(meeting({ localSharing: true }), stream), {
    poppedOut: true,
    actions: { ...roomActions, focusPopout: () => {}, closePopout: () => {} },
  }));
  has(popped, '会议已在独立窗口中打开');
  has(popped, '切换到窗口');
  has(popped, '收回主窗口');
  assert.equal(popped.includes('<video'), false, 'main panel renders no duplicate video while popped out');

  const watchingState = meeting({ sharer: { id: 'socket-2', name: '李四' } });
  const watching = roomHtml(watchingState, fakeEngine(watchingState, stream));
  has(watching, '李四 正在共享');
  const unnamedState = meeting({ sharer: { id: 'socket-9', name: '' } });
  has(roomHtml(unnamedState, fakeEngine(unnamedState, stream)), '参会人 正在共享');
});

test('the participant rail expands on demand, shows no fake host badge, and reveals search at 10+ participants', () => {
  const closed = renderToStaticMarkup(renderRoom(meeting({ localSharing: true }), fakeEngine(meeting({ localSharing: true })), { showPeople: false }));
  assert.equal(closed.includes('fmeet-people-list'), false, 'collapsed by default');

  const openTree = renderRoom(meeting({ localSharing: true }), fakeEngine(meeting({ localSharing: true })), { showPeople: true });
  const open = renderToStaticMarkup(openTree);
  assert.match(open, /<aside class="fmeet-people" aria-label="参会人员">/u);
  has(open, '张三');
  has(open, '我');
  has(open, '共享中');
  has(open, '李四');
  assert.equal(open.includes('主持人'), false, 'signaling carries no host role, so no fake host badge is rendered');
  assert.equal(open.includes('fmeet-people-search'), false, 'search stays hidden for small meetings');

  const many = Array.from({ length: 12 }, (_, index) => ({ id: `socket-${index + 1}`, name: `成员${index + 1}` }));
  const largeTree = renderRoom(meeting({ participants: many }), fakeEngine(meeting({ participants: many })), { showPeople: true, peopleQuery: '成员12' });
  const large = renderToStaticMarkup(largeTree);
  assert.equal(large.includes('fmeet-people-search'), true, 'search appears at 10+ participants');
  has(large, '成员12');
  assert.equal(large.includes('成员2'), false, 'search filters list');

  const none = renderToStaticMarkup(renderRoom(meeting({ participants: many }), fakeEngine(meeting({ participants: many })), { showPeople: true, peopleQuery: '不存在' }));
  has(none, '没有匹配的参会人');
});

test('notices in the meeting read by their tone', () => {
  const html = roomHtml(meeting({ notice: { code: 'MEETING_SHARE_BUSY', params: { name: '李四' }, tone: 'error' } }));
  has(html, '李四 正在共享，请等对方停止后再共享');
  assert.match(html, /class="fui-banner-slot" data-level="p2" role="alert"/u);
  const reconnected = roomHtml(meeting({ notice: { code: 'MEETING_RECONNECTED', tone: 'success' } }));
  has(reconnected, '已重新连接');
  assert.match(reconnected, /class="fui-banner-slot" data-level="p4" role="status"/u);
});

test('the panel shows the lobby or the meeting by the engine, and asks the Host who is signed in', async () => {
  const { createMeetingEngine } = await import('../src/client/room.ts');
  const asked = [];
  const engine = createMeetingEngine({
    fetchSession: async () => { asked.push(1); return { displayName: '张三', serverUrl: 'http://meeting.corp.example:3000' }; },
    connect: () => { throw new Error('no meeting is started here'); },
    createDevice: () => { throw new Error('no media here'); },
    displayMedia: async () => { throw new Error('no screen here'); },
    captureAvailable: () => false,
  });
  await engine.refreshAccount();
  assert.equal(asked.length, 1);
  const html = renderToStaticMarkup(h(MeetingPanel, { engine, t }));
  has(html, '小原会议');
  has(html, '张三');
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

function barCalls() {
  const calls = [];
  const actions = ['copyInvite', 'copyCode', 'share', 'stopShare', 'leave', 'close'];
  return { calls, actions: Object.fromEntries(actions.map((name) => [name, () => calls.push(name)])) };
}
const renderBar = (state, over = {}) => {
  const made = barCalls();
  const tree = ShareBar({ state, engine: fakeEngine(state), t, actions: made.actions, ...over });
  return { tree, calls: made.calls };
};
const barHtml = (state, over) => renderToStaticMarkup(renderBar(state, over).tree);
const buttonTexts = (tree) => byType(tree, 'button').map((button) => textOf(renderToStaticMarkup(button)) || button.props['aria-label']);

test('the composer capsule and overlay render ONLY while in a meeting, strictly showing 参会中 or 共享中 with no extra panel link', () => {
  const bar = createBarState();
  // Outside a meeting (ready or blocked), nothing renders in the chat composer or overlay layer.
  for (const state of [snap({ lobby: 'ready' }), snap({ lobby: 'checking', account: null }), ...blocked.map((lobby) => snap({ lobby, account: null }))]) {
    assert.equal(renderToStaticMarkup(h(ComposerEntry, { engine: fakeEngine(state), bar, t })), '');
    bar.setOpen(true);
    assert.equal(renderToStaticMarkup(h(ShareBarLayer, { engine: fakeEngine(state), bar, t })), '');
    assert.equal(barHtml(state), '');
  }

  // Pressing capsule outside a meeting closes the bar without starting anything.
  const outsideEngine = fakeEngine(snap({ lobby: 'ready' }));
  pressCapsule(outsideEngine, bar);
  assert.equal(bar.getOpen(), false);
  assert.deepEqual(outsideEngine.calls, []);

  // In a meeting without sharing: green dot `参会中`.
  const joinedEngine = fakeEngine(meeting());
  const joinedCapsule = renderToStaticMarkup(h(ComposerEntry, { engine: joinedEngine, bar, t }));
  assert.match(joinedCapsule, /^<button type="button" class="fui-scope fmeet-capsule" aria-expanded="false" title="参会中"><span class="fmeet-dot" data-tone="ok" aria-hidden="true"><\/span><span>参会中<\/span><\/button>$/u);
  pressCapsule(joinedEngine, bar);
  assert.equal(bar.getOpen(), true);
  const joinedBarTree = renderBar(meeting()).tree;
  const joinedBar = renderToStaticMarkup(joinedBarTree);
  has(joinedBar, '参会中');
  has(joinedBar, 'ABC-123-DEF');
  has(joinedBar, '复制邀请');
  has(joinedBar, '张三预定的会议');
  assert.deepEqual(buttonTexts(joinedBarTree), ['ABC-123-DEF', '复制邀请', '收起', '共享屏幕', '离开']);
  assert.equal(joinedBar.includes('展开面板'), false, 'no redundant open-panel button');

  // In a meeting while sharing: red dot `共享中`.
  const sharingEngine = fakeEngine(meeting({ localSharing: true }));
  const sharingCapsule = renderToStaticMarkup(h(ComposerEntry, { engine: sharingEngine, bar, t }));
  assert.match(sharingCapsule, /class="fmeet-dot" data-tone="live".*<span>共享中<\/span>/u);
  const sharingBarTree = renderBar(meeting({ localSharing: true })).tree;
  const sharingBar = renderToStaticMarkup(sharingBarTree);
  has(sharingBar, '共享中');
  has(sharingBar, '张三预定的会议');
  assert.deepEqual(buttonTexts(sharingBarTree), ['ABC-123-DEF', '复制邀请', '收起', '停止共享', '离开']);
  assert.equal(sharingBar.includes('展开面板'), false);

  assert.equal(CAPSULE_ORDER, 26);
  assert.equal(SHARE_BAR_ORDER, 85);
});

test('the floating bar anchors 12px above the capsule rect when measured, and every button triggers its action', () => {
  const engine = fakeEngine(meeting({ localSharing: true }));
  const bar = createBarState();
  bar.setAnchor({ left: 312, top: 680, width: 76, height: 28 });
  bar.setOpen(true);
  const html = renderToStaticMarkup(h(ShareBarLayer, { engine, bar, t }));
  // Default viewport in Node is 1280x720: bottom = 720 - 680 + 12 = 52px.
  assert.match(html, /style="position:fixed;left:312px;bottom:52px;max-height:540px"/u);

  const made = renderBar(meeting({ localSharing: true }));
  for (const button of byType(made.tree, 'button')) button.props.onClick(event());
  assert.deepEqual(made.calls, ['copyCode', 'copyInvite', 'close', 'stopShare', 'leave']);

  const joined = renderBar(meeting());
  for (const button of byType(joined.tree, 'button')) button.props.onClick(event());
  assert.deepEqual(joined.calls, ['copyCode', 'copyInvite', 'close', 'share', 'leave']);

  // Leaving via capsule bar hides the bar.
  bar.setOpen(true);
  assert.equal(bar.getOpen(), true);
  bar.setOpen(false);
  assert.equal(renderToStaticMarkup(h(ShareBarLayer, { engine, bar, t })), '');
});

test('the words exist in both languages, with the same placeholders, and every one the views ask for', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/gu)].map(([, name]) => name).sort();
  for (const [key, chinese] of Object.entries(zh)) {
    assert.equal(chinese.trim().length > 0, true, key);
    assert.equal(en[key].trim().length > 0, true, key);
    assert.deepEqual(placeholders(en[key]), placeholders(chinese), key);
    assert.equal(chinese.endsWith('。'), false, `${key} ends in a full stop`);
  }
  const sources = ['views.ts', 'composer.ts', 'popout.ts', 'index.ts'].map((name) => readFileSync(new URL(`../src/client/${name}`, import.meta.url), 'utf8'));
  const asked = new Set(sources.flatMap((source) => [...source.matchAll(/\bt\('([^']+)'/gu)].map(([, key]) => key)));
  for (const lobby of ['checking', ...blocked]) asked.add(`lobby.${lobby}`);
  for (const code of FAILURE_CODES) asked.add(`notice.${code}`);
  for (const key of asked) assert.equal(typeof zh[key], 'string', `${key} is in the dictionaries`);
  for (const key of Object.keys(zh)) assert.equal(asked.has(key), true, `${key} is used`);
  for (const text of [...Object.values(zh), ...Object.values(en)]) assert.doesNotMatch(text, /小芳|小原Work|小原办公|小原work/u);
  assert.equal(zh.title, '小原会议');
  assert.equal(en.title, 'XiaoYuan Meeting');
});
