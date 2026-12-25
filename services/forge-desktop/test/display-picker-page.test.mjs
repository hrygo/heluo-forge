import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

/** The screen picker page, run as the shell shows it: one load, then what the shell tells it to show. */
function loadPicker() {
  const page = readFileSync(new URL('../resources/display-picker.html', import.meta.url), 'utf8');
  const script = /<script>([\s\S]+)<\/script>/u.exec(page)[1];
  const elements = new Map();
  const made = [];
  const signals = [];
  const element = (tag = 'div') => {
    const listeners = new Map();
    return {
      tag, hidden: false, textContent: '', src: '', title: '', type: '', className: '', draggable: true, children: [], attributes: {}, focused: false,
      setAttribute(name, value) { this.attributes[name] = String(value); },
      getAttribute(name) { return this.attributes[name] ?? null; },
      addEventListener(type, listener) {
        const list = listeners.get(type) ?? [];
        list.push(listener);
        listeners.set(type, list);
      },
      dispatch(type, event = {}) {
        for (const listener of listeners.get(type) ?? []) listener(event);
      },
      click() { this.dispatch('click'); },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      focus() { this.focused = true; },
      querySelector(selector) { return this.children.find((child) => selector === `.${child.className}`) ?? null; },
      set innerHTML(_) { assert.fail('The page renders as text'); },
      set innerText(_) { assert.fail('The page renders as text'); },
    };
  };
  for (const [, id, attributes] of page.matchAll(/ id="([\w-]+)"([^>]*)>/gu)) {
    elements.set(id, Object.assign(element(), { hidden: /\bhidden\b/u.test(attributes) }));
  }
  const document = {
    getElementById: (id) => elements.get(id) ?? null,
    createElement: (tag) => {
      const created = element(tag);
      made.push(created);
      return created;
    },
    addEventListener() {},
  };
  const location = {
    pathname: '/brand/display-picker.html',
    _hash: '',
    get hash() { return this._hash; },
    set hash(value) { this._hash = value; signals.push(['hash', value]); },
  };
  const history = { replaceState: (_state, _title, url) => signals.push(['replace', url]) };
  const window = {};
  runInNewContext(script, { document, location, history, window });
  return { page, window, elements, made, signals };
}

const SOURCES = [
  { index: 0, kind: 'screen', name: '屏幕 1', thumbnail: 'data:image/jpeg;base64,c2NyZWVu' },
  { index: 1, kind: 'window', name: '<img src=x onerror=alert(1)> - 季报', thumbnail: 'data:image/png;base64,d2lu' },
  { index: 2, kind: 'window', name: '没有缩略图的窗口', thumbnail: '' },
];
const cards = (picker) => picker.elements.get('sources').children;

test('the picker page is the shell\'s own: nothing from outside, no preload, a policy that allows only its own script, style and pictures', () => {
  const { page } = loadPicker();
  const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/u.exec(page)?.[1];
  assert.equal(
    policy,
    "default-src 'none'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
  );
  assert.equal(/<link\b|<iframe\b|<script src=|<preload>|preload=|@import|url\(/u.test(page), false);
  assert.equal(/https?:\/\//u.test(page), false, 'the page names no address');
  assert.equal(/<meta\b[^>]*http-equiv="refresh"/u.test(page), false);
  assert.equal(/小芳|小原办公|XiaoFang/u.test(page), false, 'the product is named as everywhere but the root README');
  assert.match(page, /<title>选择要共享的内容<\/title>/u);
});

test('the page lists what the shell sends, each source as text, and answers with a fragment of its own page', () => {
  const picker = loadPicker();
  assert.equal(typeof picker.window.__heluoPickerRender, 'function');
  picker.window.__heluoPickerRender({ mode: 'sources', sources: SOURCES });

  const [first, second, third] = cards(picker);
  assert.equal(cards(picker).length, 3);
  for (const [card, source] of [[first, SOURCES[0]], [second, SOURCES[1]], [third, SOURCES[2]]]) {
    assert.equal(card.tag, 'button');
    assert.equal(card.type, 'button');
    assert.equal(card.className, 'source');
  }
  assert.equal(first.getAttribute('aria-label'), '共享屏幕：屏幕 1');
  assert.equal(second.getAttribute('aria-label'), '共享窗口：<img src=x onerror=alert(1)> - 季报');
  const [thumb, row] = first.children;
  assert.equal(thumb.tag, 'img');
  assert.equal(thumb.src, 'data:image/jpeg;base64,c2NyZWVu');
  assert.equal(thumb.draggable, false);
  const [name, kind] = row.children;
  assert.equal(name.textContent, '屏幕 1');
  assert.equal(name.title, '屏幕 1');
  assert.equal(kind.textContent, '屏幕');
  // A name is shown as it is, never read as markup.
  assert.equal(second.children[1].children[0].textContent, SOURCES[1].name);
  assert.equal(second.children[1].children[1].textContent, '窗口');
  // No picture: the place is kept and nothing is loaded for it.
  assert.equal(third.children[0].hidden, true);
  assert.equal(third.children[0].src, '');

  assert.equal(picker.elements.get('empty').hidden, true);
  assert.equal(picker.elements.get('denied').hidden, true);
  assert.equal(picker.elements.get('settings').hidden, true);
  assert.equal(picker.elements.get('cancel').textContent, '取消');
  assert.equal(first.focused, true, 'the first source can be chosen from the keyboard at once');

  // Choosing is one navigation of the page's own; the fragment is dropped again so the next choice can use it.
  second.click();
  assert.deepEqual(picker.signals, [['hash', '#heluo-pick-1'], ['replace', '/brand/display-picker.html']]);
  picker.elements.get('cancel').click();
  assert.deepEqual(picker.signals.slice(2), [['hash', '#heluo-pick-cancel'], ['replace', '/brand/display-picker.html']]);
  // The shell's signal is not among the page's.
  assert.equal(picker.signals.some(([, value]) => value === '#heluo-restart-host' || value === '#heluo-retry'), false);
});

test('the page never reads what it is shown as markup', () => {
  const { page } = loadPicker();
  const script = /<script>([\s\S]+)<\/script>/u.exec(page)[1];
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/u.test(script), false);
  assert.deepEqual([...script.matchAll(/\.src\s*=\s*([^;]+);/gu)].map((match) => match[1].trim()), ['source.thumbnail'], 'a picture is the only address a source gives the page');
});

test('with nothing to choose the page says so, and a shell that tells it nothing is shown nothing', () => {
  const picker = loadPicker();
  picker.window.__heluoPickerRender({ mode: 'sources', sources: [] });
  assert.equal(cards(picker).length, 0);
  assert.equal(picker.elements.get('empty').hidden, false);
  assert.equal(picker.elements.get('denied').hidden, true);
  for (const model of [undefined, null, {}, { mode: 'sources' }, { mode: 'sources', sources: 'screen' }]) {
    picker.window.__heluoPickerRender(model);
    assert.equal(cards(picker).length, 0, JSON.stringify(model));
  }
});

test('where macOS was told not to let the app record the screen, the page says where to change that and offers the way there', () => {
  const picker = loadPicker();
  picker.window.__heluoPickerRender({ mode: 'sources', sources: SOURCES });
  picker.window.__heluoPickerRender({ mode: 'denied' });
  assert.equal(cards(picker).length, 0, 'nothing is listed');
  assert.equal(picker.elements.get('sources').hidden, true);
  assert.equal(picker.elements.get('empty').hidden, true, 'this is not "nothing found"');
  assert.equal(picker.elements.get('denied').hidden, false);
  assert.match(picker.page, /系统设置 → 隐私与安全性 → 屏幕录制/u, 'the page names where the setting is');
  assert.equal(picker.elements.get('settings').hidden, false);
  assert.equal(picker.elements.get('cancel').textContent, '以后再说');
  assert.match(picker.elements.get('hint').textContent, /无法共享你的屏幕/u);
  picker.elements.get('settings').click();
  assert.deepEqual(picker.signals.at(-2), ['hash', '#heluo-pick-settings']);
  picker.elements.get('cancel').click();
  assert.deepEqual(picker.signals.at(-2), ['hash', '#heluo-pick-cancel']);
  // Back to a list, in the same page: the way to the settings goes.
  picker.window.__heluoPickerRender({ mode: 'sources', sources: SOURCES });
  assert.equal(picker.elements.get('settings').hidden, true);
  assert.equal(picker.elements.get('denied').hidden, true);
  assert.equal(cards(picker).length, 3);
});
