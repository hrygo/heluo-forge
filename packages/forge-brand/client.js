window.__ModuleLoader__.load({
  id: '@heluo/forge-brand',
  factory() {
    const STYLE_ID = 'heluo-forge-brand-style';
    const BRANDED_ATTR = 'data-heluo-branded';
    const HIDDEN_ATTR = 'data-heluo-brand-hidden';
    const PRODUCT_TITLE = '河洛';
    const PRODUCT_SHORT = '河洛';
    const DEEPSEEK_RE = /deepseek\s*harness/i;
    const BRAND_TEXT_RE = /^deepseek\s+harness$/i;
    const EXCLUDED_ANCESTORS =
      'pre, code, textarea, input, select, [contenteditable="true"], [role="listbox"], [role="option"], [role="combobox"], [class*="message" i], [class*="markdown" i], [class*="prose" i], [class*="model" i]';
    const INTERACTIVE_ANCESTORS = 'button, a, [role="button"], [role="menuitem"], [role="tab"]';
    const BRAND_CONTAINERS =
      'header, aside, nav, .dcu-sb-root, .dcu-sidebar-nav-root, [class*="sidebar" i], [class*="brand" i], [class*="logo" i], [class*="welcome" i], [class*="empty" i], [class*="hero" i]';

    const CYBER_LONG_PATH =
      'm3441 2750 c102 -64 184 -104 339 -165 183 -73 304 -108 500 -144 215 ' +
      '-41 361 -54 600 -54 312 1 562 35 1000 138 262 61 353 77 486 82 220 10 346 ' +
      '-26 531 -151 129 -87 153 -96 251 -96 125 0 279 40 579 151 103 38 185 17 259 ' +
      '-63 62 -67 85 -127 91 -233 5 -95 -14 -245 -43 -332 -25 -76 -109 -243 -153 ' +
      '-305 -41 -56 -41 -56 -113 -68 -349 -55 -696 -215 -1001 -463 -56 -45 -156 ' +
      '-127 -222 -182 -296 -247 -626 -406 -986 -474 -219 -42 -669 -70 -669 -42 0 5 ' +
      '37 24 82 41 121 47 265 122 335 175 78 58 187 176 232 249 157 260 147 604 ' +
      '-23 835 -136 183 -333 278 -656 316 -283 34 -489 79 -690 152 -157 57 -246 ' +
      '101 -384 193 -162 107 -292 240 -387 395 -60 99 -55 105 42 45z m864 -895 ' +
      'c126 -41 297 -76 500 -104 166 -24 249 -48 330 -96 148 -89 238 -228 260 -400 ' +
      '17 -136 -51 -313 -162 -424 -88 -87 -187 -135 -399 -196 -206 -58 -541 -176 ' +
      '-611 -214 -10 -6 -72 -35 -138 -66 -191 -89 -457 -252 -557 -342 -30 -26 -87 ' +
      '-75 -127 -108 -61 -51 -129 -125 -268 -296 -34 -41 -170 -280 -194 -341 -34 ' +
      '-86 -70 -207 -91 -303 -24 -113 -35 -390 -19 -490 44 -276 91 -408 229 -639 ' +
      '58 -95 89 -133 222 -267 85 -86 178 -175 205 -198 65 -56 41 -49 -140 39 -246 ' +
      '120 -477 305 -696 560 -71 82 -108 137 -191 280 -114 196 -167 325 -228 555 ' +
      '-168 629 -59 1290 303 1835 304 458 820 880 1392 1138 125 57 251 110 265 111 ' +
      '3 0 55 -15 115 -34z m-629 -2116 c-76 -161 -95 -231 -110 -409 -13 -158 -6 ' +
      '-256 29 -387 36 -138 78 -230 158 -350 130 -195 301 -345 517 -453 138 -69 ' +
      '177 -84 335 -125 140 -36 256 -49 430 -48 189 1 272 11 460 59 293 74 485 166 ' +
      '770 370 121 87 244 204 382 364 64 75 207 301 264 418 33 67 62 122 66 122 20 ' +
      '0 -32 -303 -82 -473 -27 -96 -117 -309 -169 -401 -196 -350 -497 -666 -836 ' +
      '-877 -330 -205 -724 -331 -1074 -346 -402 -16 -798 87 -1093 284 -196 131 ' +
      '-268 196 -376 339 -150 197 -195 291 -254 524 -25 96 -27 122 -27 300 0 148 4 ' +
      '212 17 266 19 80 76 249 111 327 22 50 142 250 176 294 30 39 184 206 226 246 ' +
      '50 46 138 107 142 98 1 -4 -26 -68 -62 -142z';

    const brandCss = `
      :root {
        --heluo-brand-accent: #2563eb;
      }
      [data-heluo-brand-hidden="1"] {
        display: none !important;
      }
      .heluo-brand-mark {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
        color: var(--dsw-alias-label-primary, currentColor);
        font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      .heluo-brand-icon {
        flex: none;
        display: block;
      }
      .heluo-brand-wordmark {
        font-size: 14px;
        font-weight: 700;
        letter-spacing: -0.01em;
        line-height: 1.2;
        white-space: nowrap;
        color: var(--dsw-alias-label-primary, currentColor);
      }
    `;

    function ensureStyle(doc) {
      if (!doc || doc.getElementById(STYLE_ID)) return null;
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = brandCss;
      (doc.head || doc.documentElement).appendChild(style);
      return () => style.remove();
    }

    function createCyberLongIcon(doc, size = 22) {
      const ns = 'http://www.w3.org/2000/svg';
      const svg = doc.createElementNS(ns, 'svg');
      svg.setAttribute('viewBox', '0 0 320 320');
      svg.setAttribute('width', String(size));
      svg.setAttribute('height', String(size));
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', PRODUCT_TITLE);
      svg.setAttribute('class', 'heluo-brand-icon');
      svg.setAttribute(BRANDED_ATTR, '1');

      const defs = doc.createElementNS(ns, 'defs');
      const grad = doc.createElementNS(ns, 'linearGradient');
      grad.setAttribute('id', 'heluoCyberLongGrad');
      grad.setAttribute('x1', '15%');
      grad.setAttribute('y1', '90%');
      grad.setAttribute('x2', '85%');
      grad.setAttribute('y2', '10%');
      for (const [offset, color] of [
        ['0%', '#1D4ED8'],
        ['35%', '#2563EB'],
        ['70%', '#00D2FE'],
        ['100%', '#00F5FF'],
      ]) {
        const stop = doc.createElementNS(ns, 'stop');
        stop.setAttribute('offset', offset);
        stop.setAttribute('stop-color', color);
        grad.appendChild(stop);
      }
      defs.appendChild(grad);
      svg.appendChild(defs);

      const g = doc.createElementNS(ns, 'g');
      g.setAttribute('transform', 'translate(160, 160) scale(0.04241491363092184, -0.04241491363092184) translate(-5153.5, 23.5)');
      g.setAttribute('fill', 'url(#heluoCyberLongGrad)');
      const path = doc.createElementNS(ns, 'path');
      path.setAttribute('d', CYBER_LONG_PATH);
      g.appendChild(path);
      svg.appendChild(g);

      return svg;
    }

    function createBrandMark(doc, { withWordmark = true, size = 22 } = {}) {
      if (!withWordmark) return createCyberLongIcon(doc, size);
      const wrap = doc.createElement('span');
      wrap.className = 'heluo-brand-mark';
      wrap.setAttribute(BRANDED_ATTR, '1');
      wrap.appendChild(createCyberLongIcon(doc, size));
      const label = doc.createElement('span');
      label.className = 'heluo-brand-wordmark';
      label.textContent = PRODUCT_SHORT;
      wrap.appendChild(label);
      return wrap;
    }

    function isExcluded(el) {
      return typeof el?.closest === 'function' && Boolean(el.closest(EXCLUDED_ANCESTORS));
    }

    function isInsideInteractive(el) {
      return typeof el?.closest === 'function' && Boolean(el.closest(INTERACTIVE_ANCESTORS));
    }

    function isRestorerMap(restorers) {
      return Boolean(
        restorers &&
          typeof restorers.set === 'function' &&
          typeof restorers.has === 'function' &&
          typeof restorers.delete === 'function',
      );
    }

    function pruneDisconnectedRestorers(restorers) {
      if (!isRestorerMap(restorers)) return;
      for (const [node] of restorers) {
        if (node && node !== 'title' && node.isConnected === false) {
          restorers.delete(node);
        }
      }
    }

    function syncTitle(doc, restorers) {
      if (!doc) return;
      if (!doc.title || DEEPSEEK_RE.test(doc.title)) {
        const prevTitle = doc.title;
        if (prevTitle !== PRODUCT_TITLE) {
          if (isRestorerMap(restorers) && !restorers.has('title')) {
            restorers.set('title', () => {
              if (doc.title === PRODUCT_TITLE) doc.title = prevTitle;
            });
          }
          doc.title = PRODUCT_TITLE;
        }
      }
    }

    const FAVICON_DATA_URI =
      'data:image/svg+xml,' +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320"><defs><linearGradient id="g" x1="15%" y1="90%" x2="85%" y2="10%"><stop offset="0%" stop-color="#003584"/><stop offset="35%" stop-color="#1D4ED8"/><stop offset="70%" stop-color="#2563EB"/><stop offset="100%" stop-color="#00D2FE"/></linearGradient></defs><g transform="translate(160,160) scale(0.04241491363092184,-0.04241491363092184) translate(-5153.5,23.5)" fill="url(#g)"><path d="${CYBER_LONG_PATH}"/></g><path d="M 198 94 C 204 90 215 93 222 98 C 215 103 204 100 198 94 Z" fill="#090E1A"/></svg>`,
      );

    function syncFavicon(doc, restorers) {
      const head = doc?.head || doc?.documentElement;
      if (!head || typeof head.querySelectorAll !== 'function') return;
      const icons = [...head.querySelectorAll('link[rel*="icon"]')];
      if (icons.length === 0) {
        if (typeof doc.createElement !== 'function' || typeof head.appendChild !== 'function') return;
        const link = doc.createElement('link');
        link.setAttribute('rel', 'icon');
        link.setAttribute('type', 'image/svg+xml');
        link.setAttribute('href', FAVICON_DATA_URI);
        link.setAttribute(BRANDED_ATTR, '1');
        head.appendChild(link);
        if (isRestorerMap(restorers)) {
          restorers.set(link, () => {
            link.remove?.();
          });
        }
        return;
      }
      for (const link of icons) {
        if (link.getAttribute?.(BRANDED_ATTR) === '1' && link.getAttribute?.('href') === FAVICON_DATA_URI) continue;
        const prevHref = link.getAttribute?.('href') ?? null;
        const prevType = link.getAttribute?.('type') ?? null;
        if (isRestorerMap(restorers) && !restorers.has(link)) {
          restorers.set(link, () => {
            if (prevHref === null) link.removeAttribute?.('href');
            else link.setAttribute?.('href', prevHref);
            if (prevType === null) link.removeAttribute?.('type');
            else link.setAttribute?.('type', prevType);
            link.removeAttribute?.(BRANDED_ATTR);
          });
        }
        link.setAttribute?.('type', 'image/svg+xml');
        link.setAttribute?.('href', FAVICON_DATA_URI);
        link.setAttribute?.(BRANDED_ATTR, '1');
      }
    }

    function mountReplacement(hostEl, replacement, restorers) {
      // Keep the host-owned node in its parent DOM so React/framework unmounts never hit NotFoundError.
      hostEl.setAttribute(HIDDEN_ATTR, '1');
      hostEl.setAttribute(BRANDED_ATTR, '1');
      if (typeof hostEl.insertAdjacentElement === 'function') {
        hostEl.insertAdjacentElement('afterend', replacement);
      } else if (hostEl.parentElement) {
        const siblings = hostEl.parentElement.children;
        const idx = siblings.indexOf(hostEl);
        replacement.parentElement = hostEl.parentElement;
        if (idx === -1) siblings.push(replacement);
        else siblings.splice(idx + 1, 0, replacement);
      }
      if (isRestorerMap(restorers)) {
        restorers.set(replacement, () => {
          replacement.remove?.();
          hostEl.removeAttribute?.(HIDDEN_ATTR);
          hostEl.removeAttribute?.(BRANDED_ATTR);
        });
      }
    }

    function replaceSiblingLogo(doc, textEl, restorers) {
      const parent = textEl?.parentElement;
      if (!parent || isExcluded(parent)) return false;
      // Do not replace a second icon if this container already has a branded logo.
      if (parent.querySelector('.heluo-brand-icon, .heluo-brand-mark')) return false;
      for (const logo of parent.querySelectorAll(`svg:not([${BRANDED_ATTR}]), img:not([${BRANDED_ATTR}])`)) {
        if (isExcluded(logo) || isInsideInteractive(logo)) continue;
        const rect = typeof logo.getBoundingClientRect === 'function' ? logo.getBoundingClientRect() : null;
        const size = rect && rect.height >= 16 && rect.height <= 48 ? Math.round(rect.height) : 22;
        const replacement = createCyberLongIcon(doc, size);
        mountReplacement(logo, replacement, restorers);
        return true;
      }
      return false;
    }

    function applyBranding(doc, restorers) {
      if (!doc) return;
      pruneDisconnectedRestorers(restorers);
      syncTitle(doc, restorers);
      syncFavicon(doc, restorers);
      const root = doc.body || doc.documentElement;
      if (!root) return;

      for (const el of root.querySelectorAll(
        `img[alt*="DeepSeek Harness" i]:not([${BRANDED_ATTR}]), svg[aria-label*="DeepSeek Harness" i]:not([${BRANDED_ATTR}])`,
      )) {
        if (isExcluded(el) || isInsideInteractive(el)) continue;
        const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        const wide = rect ? rect.width > rect.height * 1.8 : false;
        const size = rect && rect.height >= 16 && rect.height <= 48 ? Math.round(rect.height) : 22;
        const replacement = createBrandMark(doc, { withWordmark: wide, size });
        mountReplacement(el, replacement, restorers);
      }

      for (const container of root.querySelectorAll(BRAND_CONTAINERS)) {
        if (isExcluded(container)) continue;
        for (const el of container.querySelectorAll('*')) {
          if (isExcluded(el)) continue;
          if (el.children && el.children.length > 0) continue;
          const prevText = el.textContent || '';
          if (!BRAND_TEXT_RE.test(prevText.trim())) continue;
          el.textContent = PRODUCT_SHORT;
          el.setAttribute(BRANDED_ATTR, '1');
          if (isRestorerMap(restorers) && !restorers.has(el)) {
            restorers.set(el, () => {
              if (el.textContent === PRODUCT_SHORT) el.textContent = prevText;
              el.removeAttribute?.(BRANDED_ATTR);
            });
          }
          replaceSiblingLogo(doc, el, restorers);
        }
      }
    }

    function apply(ctx) {
      if (typeof document === 'undefined') return;
      const doc = document;
      const restorers = new Map();
      let disposeStyle = null;
      let rafId = null;
      let disposed = false;

      const schedule = () => {
        if (disposed || rafId !== null) return;
        if (typeof requestAnimationFrame === 'function') {
          rafId = requestAnimationFrame(() => {
            rafId = null;
            if (!disposed) applyBranding(doc, restorers);
          });
        } else {
          rafId = 1;
          Promise.resolve().then(() => {
            rafId = null;
            if (!disposed) applyBranding(doc, restorers);
          });
        }
      };

      const start = () => {
        disposeStyle = ensureStyle(doc);
        applyBranding(doc, restorers);
        const observer =
          typeof MutationObserver === 'function'
            ? new MutationObserver(() => schedule())
            : null;
        observer?.observe(doc.documentElement, { childList: true, subtree: true, characterData: true });
        return () => {
          disposed = true;
          if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
          rafId = null;
          observer?.disconnect();
          const fns = [...restorers.values()];
          restorers.clear();
          while (fns.length > 0) {
            try {
              fns.pop()();
            } catch {
              // Best-effort restore on dispose.
            }
          }
          disposeStyle?.();
        };
      };

      if (typeof ctx?.effect === 'function') {
        ctx.effect(() => start(), 'forge-brand: ui');
      } else {
        start();
      }
    }

    return {
      name: 'forge-brand',
      apply,
      __test__: { applyBranding, syncTitle, syncFavicon, createBrandMark, createCyberLongIcon },
    };
  },
});
