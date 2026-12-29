/**
 * Desktop OS notifications for Agent user-confirmation requests: channel
 * validation, background-only suppression, click-to-reveal, auto-dismiss on
 * settle/focus/quit, per-session coalescing, and graceful degradation when
 * Notification is unsupported.
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { NOTIFY_CHANNEL, createNotifyChannel } from '../src/notify-channel.mjs';
import { tick, world } from './helpers/fake-electron.mjs';

function hostOn(channel) {
  const handle = Object.assign(new EventEmitter(), {
    connected: true,
    send(_message, callback) {
      callback?.(null);
    },
  });
  channel.attach(handle);
  return {
    handle,
    request(payload) {
      handle.emit('message', { channel: NOTIFY_CHANNEL, type: 'confirm-requested', ...payload });
    },
    settle(id) {
      handle.emit('message', { channel: NOTIFY_CHANNEL, type: 'confirm-settled', id });
    },
  };
}

test('notify channel ignores unrelated channels, malformed payloads, and detached handles', () => {
  const received = [];
  const settled = [];
  const channel = createNotifyChannel();
  channel.serve({
    onRequested: (req) => received.push(req),
    onSettled: (evt) => settled.push(evt),
  });
  const first = hostOn(channel);
  // Duplicate attach of the same handle must not double-deliver.
  channel.attach(first.handle);

  first.handle.emit('message', null);
  first.handle.emit('message', { channel: 'heluo-telemetry/1', type: 'confirm-requested', id: 'x', body: 'hi' });
  first.handle.emit('message', { channel: NOTIFY_CHANNEL, type: 'confirm-requested', id: '', body: 'hi' });
  first.handle.emit('message', { channel: NOTIFY_CHANNEL, type: 'confirm-requested', id: 'a'.repeat(129), body: 'hi' });
  first.handle.emit('message', { channel: NOTIFY_CHANNEL, type: 'confirm-requested', id: '1', body: '' });
  first.handle.emit('message', { channel: NOTIFY_CHANNEL, type: 'confirm-requested', id: '2', body: 'ok', sessionId: 42 });
  assert.deepEqual(received, []);

  first.request({ id: 'req-1', kind: 'approval', title: '小原 Work · 等待确认', body: '工具 bash 请求执行确认', sessionId: 's-1' });
  first.settle('req-1');
  assert.equal(received.length, 1);
  assert.deepEqual(settled, [{ id: 'req-1' }]);

  const second = hostOn(channel);
  first.request({ id: 'stale', body: 'should be ignored' });
  assert.equal(received.length, 1, 'replaced handle is detached');
  second.request({ id: 'req-2', body: 'from second' });
  assert.equal(received.length, 2);
});

test('suppresses notification in foreground, shows in background, and reveals main window on click', async (t) => {
  const notifyChannel = createNotifyChannel();
  const fx = world(t, { electron: { platform: 'darwin', foreground: true }, notifyChannel });
  const base = hostOn(notifyChannel);
  assert.equal((await fx.shell.outcome).started, true);

  const win = fx.windows[0];
  // Foreground: visible, not minimized, focused -> no OS notification.
  base.request({ id: 'fg-1', kind: 'approval', title: '小原 Work · 等待确认', body: '工具 bash 请求执行确认', sessionId: 's-1' });
  assert.equal(fx.notifications.length, 0);

  // Background (unfocused): raises OS notification and bounces macOS dock.
  win.focused = false;
  base.request({ id: 'bg-1', kind: 'approval', title: '小原 Work · 等待确认', body: '工具 bash 请求执行确认', sessionId: 's-1' });
  assert.equal(fx.notifications.length, 1);
  assert.equal(fx.notifications[0].shown, true);
  assert.equal(fx.notifications[0].options.title, '小原 Work · 等待确认');
  assert.equal(fx.notifications[0].options.body, '工具 bash 请求执行确认');
  assert.equal(fx.notifications[0].options.timeoutType, 'never');
  assert.deepEqual(fx.dockBounces, ['informational']);

  // Clicking the notification restores and focuses the main window.
  win.minimize();
  assert.equal(win.isMinimized(), true);
  fx.notifications[0].emit('click');
  assert.equal(win.isMinimized(), false);
  assert.equal(win.isVisible(), true);
  assert.equal(win.isFocused(), true);
});

test('dismisses notification on settle, window focus, session coalescing, and quit', async (t) => {
  const notifyChannel = createNotifyChannel();
  const fx = world(t, { electron: { foreground: false }, notifyChannel });
  const base = hostOn(notifyChannel);
  assert.equal((await fx.shell.outcome).started, true);
  const win = fx.windows[0];
  win.focused = false;

  // Coalescing: a second notification for the same session closes the first.
  base.request({ id: 'n-1', kind: 'question', body: '第一个问题', sessionId: 'sess-a' });
  base.request({ id: 'n-2', kind: 'question', body: '第二个问题', sessionId: 'sess-a' });
  assert.equal(fx.notifications.length, 2);
  assert.equal(fx.notifications[0].closed, true);
  assert.equal(fx.notifications[1].closed, false);

  // Settling closes the matching active notification.
  base.settle('n-2');
  assert.equal(fx.notifications[1].closed, true);

  // Focusing the main window clears all active notifications.
  base.request({ id: 'n-3', kind: 'policy-confirm', body: '受控写入确认', sessionId: 'sess-b' });
  assert.equal(fx.notifications[2].closed, false);
  win.own.focus?.();
  assert.equal(fx.notifications[2].closed, true);

  // Quitting closes any active notification and blocks further ones.
  win.focused = false;
  base.request({ id: 'n-4', kind: 'plan-review', body: '计划评审确认', sessionId: 'sess-c' });
  assert.equal(fx.notifications[3].closed, false);
  fx.handlers['before-quit']?.[0]?.({ preventDefault() {} });
  await tick();
  assert.equal(fx.notifications[3].closed, true);
  base.request({ id: 'n-5', kind: 'approval', body: '退出后不应弹出', sessionId: 'sess-d' });
  assert.equal(fx.notifications.length, 4);
});

test('degrades gracefully when Electron Notification is unsupported', async (t) => {
  const notifyChannel = createNotifyChannel();
  const fx = world(t, { electron: { foreground: false, notificationsSupported: false }, notifyChannel });
  const base = hostOn(notifyChannel);
  assert.equal((await fx.shell.outcome).started, true);
  fx.windows[0].focused = false;

  base.request({ id: 'u-1', kind: 'approval', body: '工具 bash 请求执行确认', sessionId: 's-1' });
  base.request({ id: 'u-2', kind: 'approval', body: '工具 bash 请求执行确认', sessionId: 's-1' });
  assert.equal(fx.notifications.length, 0);
  const warnings = fx.entries.filter(([level, event]) => level === 'warn' && event === 'notify.unsupported');
  assert.equal(warnings.length, 1, 'logs unsupported warning only once');
});
