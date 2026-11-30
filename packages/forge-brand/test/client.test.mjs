import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(here, '..');

function loadBrandClient() {
  let loaded = null;
  const context = {
    window: {
      __ModuleLoader__: {
        load(entry) {
          loaded = entry;
        },
      },
    },
  };
  vm.createContext(context);
  return readFile(join(PKG_ROOT, 'client.js'), 'utf8').then((source) => {
    vm.runInContext(source, context, { filename: 'client.js' });
    assert.ok(loaded && typeof loaded.factory === 'function');
    return loaded.factory();
  });
}

function makeElement(tag, { id = '', className = '', attrs = {}, text = '', children = [], excluded = false, brandContainer = false } = {}) {
  const attributes = new Map(Object.entries(attrs));
  if (id) attributes.set('id', id);
  if (className) attributes.set('class', className);
  const el = {
    tagName: tag.toUpperCase(),
    id,
    className,
    textContent: text,
    children,
    parentElement: null,
    _replacedWith: null,
    _excluded: excluded,
    _brandContainer: brandContainer,
    setAttribute(k, v) {
      attributes.set(k, String(v));
      if (k === 'class') this.className = String(v);
      if (k === 'id') this.id = String(v);
    },
    getAttribute(k) {
      return attributes.get(k) ?? null;
    },
    hasAttribute(k) {
      return attributes.has(k);
    },
    appendChild(child) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    replaceWith(next) {
      this._replacedWith = next;
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx !== -1) {
          next.parentElement = this.parentElement;
          this.parentElement.children[idx] = next;
        }
      }
    },
    closest(selector) {
      if (selector.includes('message') && this._excluded) return this;
      return this.parentElement ? this.parentElement.closest(selector) : null;
    },
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    },
    querySelectorAll(selector) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (matchesSelector(child, selector)) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    },
  };
  for (const child of children) child.parentElement = el;
  return el;
}

function matchesSelector(el, selector) {
  if (selector.includes('data-heluo-branded') && el.hasAttribute('data-heluo-branded')) {
    if (selector.includes(':not([data-heluo-branded])')) return false;
  }
  if (selector.startsWith('*:not')) return true;
  if (selector.includes('img[alt*="DeepSeek"') || selector.includes('svg[aria-label*="DeepSeek"')) {
    const alt = el.getAttribute('alt') ?? '';
    const src = el.getAttribute('src') ?? '';
    const aria = el.getAttribute('aria-label') ?? '';
    return (
      (el.tagName === 'IMG' && (/deepseek/i.test(alt) || /deepseek/i.test(src))) ||
      (el.tagName === 'SVG' && /deepseek/i.test(aria))
    );
  }
  if (selector.includes('.dcu-sb-root')) return el._brandContainer;
  if (selector.includes('svg:not') || selector.includes('img:not')) {
    return (el.tagName === 'SVG' || el.tagName === 'IMG') && !el.hasAttribute('data-heluo-branded');
  }
  return false;
}

function makeDocument({ title = 'DeepSeek Harness', children = [] } = {}) {
  const body = makeElement('body', { children });
  const head = makeElement('head');
  const doc = {
    title,
    head,
    body,
    documentElement: body,
    createElement: (tag) => makeElement(tag),
    createElementNS: (_ns, tag) => makeElement(tag),
    getElementById: (id) => (head.children.find((c) => c.id === id) ?? body.children.find((c) => c.id === id) ?? null),
  };
  return doc;
}

test('package.json exposes ./client and registers immediate web client load', async () => {
  const pkg = JSON.parse(await readFile(join(PKG_ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.exports['./client'], './client.js');
  assert.equal(pkg.files.includes('client.js'), true);
  assert.deepEqual(pkg.dsh?.client, { platform: 'web', immediately: true, inject: [] });
});

test('client replaces DeepSeek Harness title, sidebar logo/text, and standalone logos without touching chat messages', async () => {
  const mod = await loadBrandClient();
  const { applyBranding } = mod.__test__;

  const oldLogo = makeElement('svg');
  const brandLabel = makeElement('span', { text: 'DeepSeek Harness' });
  const sidebarHeader = makeElement('div', { className: 'dcu-sb-root', brandContainer: true, children: [oldLogo, brandLabel] });
  const standaloneImg = makeElement('img', { attrs: { alt: 'DeepSeek Harness' } });
  standaloneImg.getBoundingClientRect = () => ({ width: 160, height: 28 });
  const chatText = makeElement('span', { text: 'DeepSeek Harness', excluded: true });
  const chatMessage = makeElement('div', { className: 'message-content', excluded: true, children: [chatText] });

  const doc = makeDocument({ title: 'DeepSeek Harness', children: [sidebarHeader, standaloneImg, chatMessage] });
  applyBranding(doc);

  assert.equal(doc.title, '河洛 Forge 企业版');
  assert.equal(brandLabel.textContent, '河洛 Forge');
  assert.equal(brandLabel.getAttribute('data-heluo-branded'), '1');
  assert.equal(oldLogo._replacedWith?.getAttribute('class'), 'heluo-brand-icon');
  assert.equal(standaloneImg._replacedWith?.className, 'heluo-brand-mark');
  // Chat content is untouched.
  assert.equal(chatText.textContent, 'DeepSeek Harness');
  assert.equal(chatText.hasAttribute('data-heluo-branded'), false);

  // Idempotent on second run.
  const replacedIcon = sidebarHeader.children[0];
  applyBranding(doc);
  assert.equal(sidebarHeader.children[0], replacedIcon);
});
