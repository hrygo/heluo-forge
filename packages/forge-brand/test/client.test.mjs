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
    get isConnected() {
      if (this.tagName === 'BODY' || this.tagName === 'HEAD') return true;
      return this.parentElement ? this.parentElement.isConnected : false;
    },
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
      if (selector.includes('button') && (this.tagName === 'BUTTON' || this.tagName === 'A' || this.getAttribute('role') === 'button')) {
        return this;
      }
      return this.parentElement ? this.parentElement.closest(selector) : null;
    },
    removeAttribute(k) {
      attributes.delete(k);
    },
    remove() {
      if (this.parentElement) {
        const idx = this.parentElement.children.indexOf(this);
        if (idx !== -1) this.parentElement.children.splice(idx, 1);
        this.parentElement = null;
      }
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
  if (selector.includes('.heluo-brand-icon')) {
    return el.className === 'heluo-brand-icon' || el.className === 'heluo-brand-mark' || el.getAttribute('class') === 'heluo-brand-icon';
  }
  if (selector.includes('data-heluo-branded') && el.hasAttribute('data-heluo-branded')) {
    if (selector.includes(':not([data-heluo-branded])')) return false;
  }
  if (selector === '*' || selector.startsWith('*:not')) return true;
  if (selector.includes('img[alt*="DeepSeek Harness"') || selector.includes('svg[aria-label*="DeepSeek Harness"')) {
    const alt = el.getAttribute('alt') ?? '';
    const aria = el.getAttribute('aria-label') ?? '';
    return (
      (el.tagName === 'IMG' && /deepseek harness/i.test(alt)) ||
      (el.tagName === 'SVG' && /deepseek harness/i.test(aria))
    );
  }
  if (selector.includes('link[rel*="icon"]')) {
    const rel = el.getAttribute('rel') ?? '';
    return el.tagName === 'LINK' && rel.includes('icon');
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

  assert.equal(doc.title, '河洛');
  assert.equal(brandLabel.textContent, '河洛');
  assert.equal(brandLabel.getAttribute('data-heluo-branded'), '1');
  const injectedFavicon = doc.head.querySelectorAll('link[rel*="icon"]')[0];
  assert.ok(injectedFavicon, 'favicon link should be created when absent');
  assert.match(injectedFavicon.getAttribute('href'), /^data:image\/svg\+xml,/u);
  // Host-owned logo remains in parent DOM (hidden visually) and replacement sits right after it.
  assert.equal(sidebarHeader.children[0], oldLogo);
  assert.equal(oldLogo.getAttribute('data-heluo-brand-hidden'), '1');
  assert.equal(sidebarHeader.children[1]?.getAttribute('class'), 'heluo-brand-icon');
  assert.equal(standaloneImg.getAttribute('data-heluo-brand-hidden'), '1');
  assert.equal(doc.body.children[2]?.className, 'heluo-brand-mark');
  // Chat content is untouched.
  assert.equal(chatText.textContent, 'DeepSeek Harness');
  assert.equal(chatText.hasAttribute('data-heluo-branded'), false);

  // Idempotent on second run.
  const replacedIcon = sidebarHeader.children[1];
  applyBranding(doc);
  assert.equal(sidebarHeader.children[1], replacedIcon);
});

test('client leaves model names and interactive button icons untouched, and restores on dispose', async () => {
  const toggleSvg = makeElement('svg');
  const toggleBtn = makeElement('button', { children: [toggleSvg] });
  const brandLogo = makeElement('svg');
  const brandLabel = makeElement('span', { text: 'DeepSeek Harness' });
  const header = makeElement('header', { brandContainer: true, children: [toggleBtn, brandLogo, brandLabel] });
  const modelLabel = makeElement('span', { text: 'DeepSeek' });
  const modelHeader = makeElement('header', { brandContainer: true, children: [modelLabel] });
  const doc = makeDocument({ title: 'DeepSeek Harness', children: [header, modelHeader] });

  let disposeEffect = null;
  let rafQueue = [];
  const context = {
    document: doc,
    requestAnimationFrame: (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame: () => {
      rafQueue = [];
    },
    window: {
      __ModuleLoader__: {
        load(entry) {
          context._loaded = entry;
        },
      },
    },
  };
  vm.createContext(context);
  const source = await readFile(join(PKG_ROOT, 'client.js'), 'utf8');
  vm.runInContext(source, context, { filename: 'client.js' });
  context._loaded.factory().apply({
    effect(fn) {
      disposeEffect = fn();
    },
  });

  // Toggle button SVG and model label "DeepSeek" are untouched; brand logo & label are replaced.
  assert.equal(toggleBtn.children[0], toggleSvg);
  assert.equal(modelLabel.textContent, 'DeepSeek');
  assert.equal(brandLabel.textContent, '河洛');
  assert.equal(header.children[1], brandLogo);
  assert.equal(brandLogo.getAttribute('data-heluo-brand-hidden'), '1');
  assert.equal(header.children[2].getAttribute('class'), 'heluo-brand-icon');
  assert.equal(doc.title, '河洛');

  // Disposing restores original title, text, favicon, and unhides host logo while removing injected icon.
  disposeEffect();
  assert.equal(doc.title, 'DeepSeek Harness');
  assert.equal(brandLabel.textContent, 'DeepSeek Harness');
  assert.equal(brandLabel.hasAttribute('data-heluo-branded'), false);
  assert.equal(brandLogo.hasAttribute('data-heluo-brand-hidden'), false);
  assert.equal(doc.head.querySelectorAll('link[rel*="icon"]').length, 0);
  assert.deepEqual(header.children, [toggleBtn, brandLogo, brandLabel]);
});

test('client protects labeled button icons, coexisting status icons, re-brands reused nodes, and prunes detached restorers', async () => {
  const mod = await loadBrandClient();
  const { applyBranding } = mod.__test__;

  const labeledBtnIcon = makeElement('svg', { attrs: { 'aria-label': 'DeepSeek Harness' } });
  const labeledBtn = makeElement('button', { children: [labeledBtnIcon] });
  const brandLogo = makeElement('svg');
  const statusBadge = makeElement('svg');
  const brandLabel = makeElement('span', { text: 'DeepSeek Harness' });
  const header = makeElement('header', { brandContainer: true, children: [brandLogo, brandLabel, statusBadge] });
  const doc = makeDocument({ title: 'DeepSeek Harness', children: [labeledBtn, header] });

  const restorers = new Map();
  applyBranding(doc, restorers);

  // Labeled button icon is untouched.
  assert.equal(labeledBtn.children[0], labeledBtnIcon);
  // Brand logo kept hidden in place with replacement next to it; status badge untouched.
  assert.equal(header.children[0], brandLogo);
  assert.equal(brandLogo.getAttribute('data-heluo-brand-hidden'), '1');
  assert.equal(header.children[1].getAttribute('class'), 'heluo-brand-icon');
  assert.equal(header.children[3], statusBadge);

  // Host overwrites text on reused node -> re-branded, status badge still untouched, restorer count unchanged.
  const sizeBefore = restorers.size;
  brandLabel.textContent = 'DeepSeek Harness';
  applyBranding(doc, restorers);
  assert.equal(brandLabel.textContent, '河洛');
  assert.equal(header.children[3], statusBadge);
  assert.equal(restorers.size, sizeBefore);

  // Repeatedly detach and rebuild header -> detached restorers are pruned.
  let activeHeader = header;
  for (let i = 0; i < 5; i += 1) {
    activeHeader.remove();
    const nextHeader = makeElement('header', {
      brandContainer: true,
      children: [makeElement('svg'), makeElement('span', { text: 'DeepSeek Harness' })],
    });
    doc.body.appendChild(nextHeader);
    activeHeader = nextHeader;
    applyBranding(doc, restorers);
  }
  assert.ok(restorers.size <= 4, `expected pruned restorers <= 4, got ${restorers.size}`);
});

test('syncFavicon replaces existing host favicon and restores original href/type on dispose', async () => {
  const mod = await loadBrandClient();
  const { syncFavicon } = mod.__test__;
  const doc = makeDocument({ title: 'DeepSeek Harness' });
  const existing = makeElement('link', { attrs: { rel: 'icon', type: 'image/png', href: '/upstream.png' } });
  doc.head.appendChild(existing);
  const restorers = new Map();

  syncFavicon(doc, restorers);
  assert.equal(existing.getAttribute('type'), 'image/svg+xml');
  assert.match(existing.getAttribute('href'), /^data:image\/svg\+xml,/u);
  assert.equal(existing.getAttribute('data-heluo-branded'), '1');

  // Idempotent on second call.
  syncFavicon(doc, restorers);
  assert.equal(restorers.size, 1);

  for (const restore of restorers.values()) restore();
  assert.equal(existing.getAttribute('href'), '/upstream.png');
  assert.equal(existing.getAttribute('type'), 'image/png');
  assert.equal(existing.hasAttribute('data-heluo-branded'), false);
});
