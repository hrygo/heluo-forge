import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  AUTOSTART_FILE,
  GLOBAL_HOTKEY,
  buildContextMenuTemplate,
  isHiddenStartArgv,
  linuxAutostartEntry,
  linuxAutostartPath,
  loginItemSettings,
  matchZoomShortcut,
  nextZoomFactor,
  normalizeZoomFactor,
} from '../src/native-ux.mjs';
import { classifyTarget } from '../src/navigation.mjs';

const ORIGIN = 'http://127.0.0.1:43210';

function labels(template) {
  return template.map((item) => item.label ?? item.type);
}

function clickItem(template, label) {
  const item = template.find((entry) => entry.label === label);
  assert.notEqual(item, undefined, `missing menu item ${label}`);
  item.click();
}

test('editable context menu is Chinese and follows editFlags', () => {
  const template = buildContextMenuTemplate({
    isEditable: true,
    editFlags: { canUndo: true, canRedo: false, canCut: false, canCopy: true, canPaste: true, canSelectAll: true },
  });
  assert.deepEqual(labels(template), ['撤销', '重做', 'separator', '剪切', '复制', '粘贴', '粘贴为纯文本', '全选']);
  assert.deepEqual(template.filter((item) => item.label).map((item) => [item.label, item.enabled]), [
    ['撤销', true],
    ['重做', false],
    ['剪切', false],
    ['复制', true],
    ['粘贴', true],
    ['粘贴为纯文本', true],
    ['全选', true],
  ]);
  assert.equal(template.some((item) => item.label === '检查元素'), false);
});

test('selected text offers copy and select all; empty areas produce no menu', () => {
  const selected = buildContextMenuTemplate({
    selectionText: '  synthetic text ',
    editFlags: { canCopy: true, canSelectAll: false },
  });
  assert.deepEqual(labels(selected), ['复制', '全选']);
  assert.deepEqual(selected.map((item) => item.enabled), [true, false]);
  assert.deepEqual(buildContextMenuTemplate({ selectionText: '   ', editFlags: {} }), []);
  assert.deepEqual(buildContextMenuTemplate({}), []);
});

test('external links are opened only after classifyTarget; blocked schemes never get an open or copy item', () => {
  const opened = [];
  const copied = [];
  const options = {
    classifyTarget,
    origin: ORIGIN,
    onOpenExternal: (url) => opened.push(url),
    onCopyLink: (url) => copied.push(url),
  };
  const external = buildContextMenuTemplate({ linkURL: 'https://docs.corp.example/guide?token=secret' }, options);
  assert.deepEqual(labels(external), ['在默认浏览器中打开', '复制链接地址']);
  clickItem(external, '在默认浏览器中打开');
  clickItem(external, '复制链接地址');
  assert.deepEqual(opened, ['https://docs.corp.example/guide?token=secret']);
  assert.deepEqual(copied, ['https://docs.corp.example/guide?token=secret']);

  const sameOrigin = buildContextMenuTemplate({ linkURL: `${ORIGIN}/chat/1` }, options);
  assert.deepEqual(labels(sameOrigin), ['复制链接地址']);
  clickItem(sameOrigin, '复制链接地址');
  assert.deepEqual(copied, ['https://docs.corp.example/guide?token=secret', `${ORIGIN}/chat/1`]);
  assert.deepEqual(opened, ['https://docs.corp.example/guide?token=secret']);

  for (const blocked of [
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'https://iam.corp.example/authorize?redirect_uri=http%3A%2F%2F127.0.0.1%3A43211%2Fcb&response_type=code&state=s&nonce=n&code_challenge=c&code_challenge_method=S256',
  ]) {
    assert.deepEqual(buildContextMenuTemplate({ linkURL: blocked }, options), [], blocked);
  }
  assert.deepEqual(opened, ['https://docs.corp.example/guide?token=secret']);
});

test('devtools entry appears only when explicitly allowed', () => {
  const inspected = [];
  const template = buildContextMenuTemplate(
    { selectionText: 'text', editFlags: { canCopy: true, canSelectAll: true }, x: 12, y: 34 },
    { allowDevTools: true, onInspectElement: (x, y) => inspected.push([x, y]) },
  );
  assert.deepEqual(labels(template), ['复制', '全选', 'separator', '检查元素']);
  clickItem(template, '检查元素');
  assert.deepEqual(inspected, [[12, 34]]);
  const production = buildContextMenuTemplate(
    { selectionText: 'text', editFlags: { canCopy: true, canSelectAll: true } },
    { allowDevTools: false, onInspectElement: () => assert.fail('must not inspect') },
  );
  assert.equal(production.some((item) => item.label === '检查元素'), false);
});

test('zoom steps by 0.1 and clamps to [0.8, 1.5]; reset returns to 1', () => {
  assert.equal(normalizeZoomFactor('1.2'), 1);
  assert.equal(normalizeZoomFactor(0.75), 0.8);
  assert.equal(normalizeZoomFactor(9), 1.5);
  assert.equal(nextZoomFactor(1, 'in'), 1.1);
  assert.equal(nextZoomFactor(1.4, 'in'), 1.5);
  assert.equal(nextZoomFactor(1.5, 'in'), 1.5);
  assert.equal(nextZoomFactor(0.9, 'out'), 0.8);
  assert.equal(nextZoomFactor(0.8, 'out'), 0.8);
  assert.equal(nextZoomFactor(1.3, 'reset'), 1);
});

test('zoom shortcut matches platform modifier only and leaves Alt shortcuts alone', () => {
  const input = (overrides = {}) => ({ type: 'keyDown', key: '=', code: 'Equal', meta: false, control: false, alt: false, ...overrides });
  assert.equal(matchZoomShortcut(input({ meta: true }), 'darwin'), 'in');
  assert.equal(matchZoomShortcut(input({ control: true }), 'darwin'), null);
  assert.equal(matchZoomShortcut(input({ control: true }), 'win32'), 'in');
  assert.equal(matchZoomShortcut(input({ meta: true }), 'linux'), null);
  assert.equal(matchZoomShortcut(input({ control: true, key: '+', code: 'Equal' }), 'win32'), 'in');
  assert.equal(matchZoomShortcut(input({ control: true, key: '-', code: 'Minus' }), 'win32'), 'out');
  assert.equal(matchZoomShortcut(input({ control: true, key: '_', code: 'Minus' }), 'win32'), 'out');
  assert.equal(matchZoomShortcut(input({ control: true, key: '0', code: 'Digit0' }), 'win32'), 'reset');
  assert.equal(matchZoomShortcut(input({ control: true, shift: true, key: ')', code: 'Digit0' }), 'win32'), null);
  assert.equal(matchZoomShortcut(input({ meta: true, control: true, key: '=', code: 'Equal' }), 'darwin'), null);
  assert.equal(matchZoomShortcut(input({ meta: true, control: true, key: '0', code: 'Digit0' }), 'win32'), null);
  assert.equal(matchZoomShortcut(input({ control: true, alt: true, key: 'u', code: 'KeyU' }), 'win32'), null);
  assert.equal(matchZoomShortcut(input({ control: true, type: 'keyUp' }), 'win32'), null);
});

test('login item settings carry --hidden; Linux autostart path honours XDG and falls back to ~/.config', (t) => {
  assert.deepEqual(loginItemSettings(true), { openAtLogin: true, openAsHidden: true, args: ['--hidden'] });
  assert.deepEqual(loginItemSettings(false), { openAtLogin: false, openAsHidden: true, args: ['--hidden'] });
  assert.equal(isHiddenStartArgv(['electron', '--hidden']), true);
  assert.equal(isHiddenStartArgv(['electron']), false);
  assert.equal(isHiddenStartArgv(undefined), false);

  const root = mkdtempSync(join(tmpdir(), 'heluo-native-ux-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const xdg = join(root, 'xdg');
  assert.equal(linuxAutostartPath({ env: { XDG_CONFIG_HOME: xdg }, home }), join(xdg, 'autostart', AUTOSTART_FILE));
  assert.equal(linuxAutostartPath({ env: { XDG_CONFIG_HOME: 'relative' }, home }), join(home, '.config', 'autostart', AUTOSTART_FILE));
  assert.equal(linuxAutostartPath({ env: {}, home }), join(home, '.config', 'autostart', AUTOSTART_FILE));

  const execPath = join('opt', '小原 Work', 'app "bin"$');
  const entry = linuxAutostartEntry({ execPath });
  assert.match(entry, /^\[Desktop Entry\]\n/u);
  assert.match(entry, /^Name=小原 Work$/mu);
  assert.match(entry, /^Exec="opt\/小原 Work\/app \\"bin\\"\\\$" --hidden$/mu);
  assert.match(entry, /^Terminal=false$/mu);
  assert.equal(GLOBAL_HOTKEY, 'CommandOrControl+Shift+X');
});
