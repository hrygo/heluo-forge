/**
 * `@heluo/forge-brand` — Browser 单文件客户端插件（CORP-DSH-DESIGN-006）。
 *
 * 做两件事：
 *   1. 品牌位：把侧栏品牌标、品牌名与首页品牌位三个 single 槽占成河洛苍螭与「小原」。
 *      走宿主的正式插槽（`ctx.slots`），不扫描、不改写宿主组件渲染出来的节点。
 *   2. 页面身份：把文档标题、图标链接与 Web 应用清单接到小原身份上，卸载时原样还原。
 *
 * 严格约束：单文件、零相对 ESM import/export、无构建步骤，只 `require('react')` 取宿主 React。
 */
window.__ModuleLoader__.load({
  id: '@heluo/forge-brand',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    // §1 品牌常量
    const PLUGIN_ID = '@heluo/forge-brand';
    const STYLE_ID = 'heluo-forge-brand-style';
    const BRANDED_ATTR = 'data-heluo-branded';
    const PRODUCT_TITLE = '小原';
    const PRODUCT_SHORT = '小原';
    const DEEPSEEK_RE = /deepseek\s*harness/i;

    // 苍螭主标：路径、变换与眼隙取自随包 icon.svg（品牌源 primary/symbol-color.svg）。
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
    const CYBER_LONG_TRANSFORM = 'translate(160, 160) scale(0.04241491363092184, -0.04241491363092184) translate(-5153.5, 23.5)';
    const CYBER_LONG_EYE_PATH = 'M 198 94 C 204 90 215 93 222 98 C 215 103 204 100 198 94 Z';
    const CYBER_LONG_EYE_FILL = '#070C16';
    const EMBLEM_VIEWBOX = '0 0 320 320';
    // 品牌位与 Favicon 共用这一组渐变：品牌 palette 的 navyAnchor → royalBlue → electricBlue → cyan，
    // 与 IAM 回调页、桌面引导页的内联主标同一组色标。
    const EMBLEM_GRADIENT = Object.freeze([
      ['0%', '#003584'],
      ['40%', '#1D4ED8'],
      ['75%', '#2563EB'],
      ['100%', '#00D2FE'],
    ]);

    const brandCss = `
      :root {
        --heluo-brand-accent: #2563eb;
      }
      .heluo-brand-name {
        display: inline-block;
        white-space: nowrap;
        font-weight: 700;
      }
    `;

    const FAVICON_DATA_URI =
      'data:image/svg+xml,' +
      encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${EMBLEM_VIEWBOX}"><defs><linearGradient id="heluoCangchi" x1="15%" y1="90%" x2="85%" y2="10%">${EMBLEM_GRADIENT.map(
          ([offset, stopColor]) => `<stop offset="${offset}" stop-color="${stopColor}"/>`,
        ).join('')}</linearGradient></defs><g transform="${CYBER_LONG_TRANSFORM}" fill="url(#heluoCangchi)"><path d="${CYBER_LONG_PATH}"/></g><path d="${CYBER_LONG_EYE_PATH}" fill="${CYBER_LONG_EYE_FILL}"/></svg>`,
      );

    /**
     * 小原清单。`start_url` 与 `scope` 取宿主清单所在的应用根（上游写的是 `./`）：浏览器只能按绝对地址
     * 解析 data: 清单里的相对引用，解析成绝对地址后，从任何路由安装都从应用根启动，与宿主清单一致；
     * 拿不到应用根时省略这两项，浏览器取当前页面。
     */
    function manifestDataUri(appRoot) {
      const webApp = {
        name: PRODUCT_TITLE,
        short_name: PRODUCT_SHORT,
        display: 'standalone',
        background_color: '#FFFFFF',
        theme_color: '#2563EB',
        icons: [{ src: FAVICON_DATA_URI, sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
        ...(appRoot ? { start_url: appRoot, scope: appRoot } : {}),
      };
      return 'data:application/manifest+json,' + encodeURIComponent(JSON.stringify(webApp));
    }

    // §2 页面身份：标题、图标链接、Web 应用清单与安装名
    function ensureStyle(doc) {
      if (!doc || doc.getElementById(STYLE_ID)) return null;
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = brandCss;
      (doc.head || doc.documentElement).appendChild(style);
      return () => style.remove();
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

    /** 按 rel 词元判定一条链接是哪一类：图标类、manifest，或与页面身份无关。 */
    function linkKind(rel) {
      const tokens = String(rel ?? '')
        .toLowerCase()
        .split(/\s+/);
      if (tokens.includes('manifest')) return 'manifest';
      if (tokens.includes('icon') || tokens.includes('apple-touch-icon')) return 'icon';
      return null;
    }

    /** 一类链接接成什么：图标类接苍螭 Favicon，manifest 接小原清单。 */
    function linkTakeover(kind, appRoot = null) {
      if (kind === 'manifest') return { href: manifestDataUri(appRoot) };
      return { href: FAVICON_DATA_URI, type: 'image/svg+xml' };
    }

    /** 文档 → 最近一次按宿主清单地址算出的应用根；只缓存解析成功的结果。 */
    const appRootByDocument = new WeakMap();

    /**
     * 宿主清单链接相对文档解析后所在的目录。应用根跟着宿主清单的地址走：链接已被接管（指向小原清单的
     * `data:` 地址）时沿用接管那一刻算出的值，链接换成别的地址时重算，地址失效时作废。
     * 文档没有地址或链接地址无法解析时为 null。
     */
    function appRootOf(doc, link) {
      const href = link?.getAttribute?.('href');
      if (typeof href === 'string' && /^data:/iu.test(href)) return appRootByDocument.get(doc) ?? null;
      let root = null;
      try {
        if (typeof href === 'string' && href !== '' && typeof doc.baseURI === 'string') {
          root = new URL('./', new URL(href, doc.baseURI)).href;
        }
      } catch (error) {
        // 只吞 URL 解析失败（`new URL` 对非法地址抛 TypeError），其余错误照常暴露。
        if (error?.name !== 'TypeError') throw error;
      }
      // 宿主清单地址失效时连同先前的应用根一并作废：之后链接已是 data: 地址，不会把过期的根写回清单。
      if (root !== null) appRootByDocument.set(doc, root);
      else appRootByDocument.delete(doc);
      return root;
    }

    /** 承载安装身份的 `meta`：iOS 主屏标题与应用名，接成「小原」。 */
    const APP_TITLE_METAS = Object.freeze(['apple-mobile-web-app-title', 'application-name']);
    const metaTakeover = (name) => (APP_TITLE_METAS.includes(String(name ?? '').toLowerCase()) ? PRODUCT_SHORT : null);

    /** 节点 → 卸载时写回的宿主原值（按属性）。 */
    const hostValues = new WeakMap();
    /** 节点 → 本插件最近一次写入的值（按属性）。 */
    const ownValues = new WeakMap();

    /**
     * 记下节点各属性的宿主原值并交给还原器，之后调用方直接改写这些属性。`own` 是本插件即将写入的值。
     * 再次接管时，与上次写入值不同的当前值是宿主后来写入的新值，取代先前记下的原值。
     * 卸载时只还原当前值仍是本插件写入值的属性：宿主在最后一次同步之后改过的，保留宿主的值。
     */
    function preserveForRestore(node, own, restorers) {
      let saved = hostValues.get(node);
      const mine = ownValues.get(node) ?? new Map();
      if (saved === undefined) {
        saved = new Map(Object.keys(own).map((name) => [name, node.getAttribute?.(name) ?? null]));
        hostValues.set(node, saved);
      } else {
        for (const name of Object.keys(own)) {
          const current = node.getAttribute?.(name) ?? null;
          if (current !== mine.get(name)) saved.set(name, current);
        }
      }
      for (const [name, value] of Object.entries(own)) mine.set(name, value);
      ownValues.set(node, mine);
      if (!isRestorerMap(restorers) || restorers.has(node)) return;
      restorers.set(node, () => {
        for (const [name, value] of saved) {
          if ((node.getAttribute?.(name) ?? null) !== mine.get(name)) continue;
          if (value === null) node.removeAttribute?.(name);
          else node.setAttribute?.(name, value);
        }
        node.removeAttribute?.(BRANDED_ATTR);
        hostValues.delete(node);
        ownValues.delete(node);
      });
    }

    function syncHead(doc, restorers) {
      const head = doc?.head;
      if (!head || typeof head.querySelectorAll !== 'function') return;
      let iconTaken = false;
      for (const link of [...head.querySelectorAll('link')]) {
        const kind = linkKind(link.getAttribute?.('rel'));
        if (kind === null) continue;
        // 应用根要在改写链接之前读：改写之后链接指向的已是小原清单。
        const takeover = linkTakeover(kind, kind === 'manifest' ? appRootOf(doc, link) : null);
        if (kind === 'icon') iconTaken = true;
        // 宿主动了已接管链接的任一属性（href 或图标的 type）都要重新同步。
        const unchanged =
          link.getAttribute?.(BRANDED_ATTR) === '1' &&
          link.getAttribute?.('href') === takeover.href &&
          (kind !== 'icon' || link.getAttribute?.('type') === takeover.type);
        if (unchanged) continue;
        preserveForRestore(link, kind === 'icon' ? { href: takeover.href, type: takeover.type } : { href: takeover.href }, restorers);
        if (kind === 'icon') link.setAttribute?.('type', takeover.type);
        link.setAttribute?.('href', takeover.href);
        link.setAttribute?.(BRANDED_ATTR, '1');
      }
      for (const meta of [...head.querySelectorAll('meta')]) {
        const content = metaTakeover(meta.getAttribute?.('name'));
        if (content === null) continue;
        if (meta.getAttribute?.(BRANDED_ATTR) === '1' && meta.getAttribute?.('content') === content) continue;
        preserveForRestore(meta, { content }, restorers);
        meta.setAttribute?.('content', content);
        meta.setAttribute?.(BRANDED_ATTR, '1');
      }
      if (iconTaken || typeof doc.createElement !== 'function') return;
      // 宿主没有图标链接时补一条，标签页与快捷方式才有苍螭图标。
      const link = doc.createElement('link');
      link.setAttribute('rel', 'icon');
      link.setAttribute('type', 'image/svg+xml');
      link.setAttribute('href', FAVICON_DATA_URI);
      link.setAttribute(BRANDED_ATTR, '1');
      head.appendChild(link);
      if (isRestorerMap(restorers)) restorers.set(link, () => link.remove?.());
    }

    function applyBranding(doc, restorers) {
      if (!doc) return;
      pruneDisconnectedRestorers(restorers);
      syncTitle(doc, restorers);
      syncHead(doc, restorers);
    }

    function applyPageIdentity(ctx) {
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
        // 只观察 head：标题与链接都在这里；对话正文每帧都在变，与页面身份无关。
        // 连属性一起看：宿主复用同一个节点、只改 href 或 content 时也要重新同步；
        // 写入前先比对原值，自己触发的通知不会再产生写入，不会成环。
        observer?.observe(doc.head ?? doc.documentElement, {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: true,
          attributeFilter: ['href', 'content', 'rel', 'type'],
        });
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
              // 卸载时的尽力还原：单条还原器失败不拦住其余还原。
            }
          }
          disposeStyle?.();
        };
      };

      if (typeof ctx?.effect === 'function') {
        ctx.effect(() => start(), 'forge-brand: page identity');
      } else {
        start();
      }
    }

    // §3 品牌位占位：上游声明的三个 single 槽
    const inject = ['slots'];

    /**
     * 遮蔽优先级。single 槽按 priority 升序渲染第一个，缺省为 0，同一优先级重复注册会直接抛错。
     * 取小于 0 的值，上游官方占位（`@deepseek-ai/dsh-client-ui-brand-official`，缺省优先级）
     * 即使仍在组合里，也是被遮蔽而不是让本插件激活失败。
     */
    const SEAT_PRIORITY = -10;

    /**
     * 渐变 id 逐实例唯一：同一页里侧栏、折叠栏与首页的主标各引用自己的定义。宿主 React 按 peer 约定不低于 18，自带 useId。
     * useId 的返回值带标点（18 为 `:r1:`，19 为 `«r1»`），逐字符无损转义而不是删掉：删标点会让只差标点的两个 id 撞在一起。
     */
    const useEmblemKey = React.useId;
    const emblemGradientId = (key) =>
      `heluo-cangchi-${String(key).replace(/[^A-Za-z0-9_-]/gu, (char) => `_${char.codePointAt(0).toString(16)}_`)}`;

    function CangchiEmblem({ size = 24, className } = {}) {
      const gradientId = emblemGradientId(useEmblemKey());
      return h(
        'svg',
        { className, width: size, height: size, viewBox: EMBLEM_VIEWBOX, fill: 'none', 'aria-hidden': 'true' },
        h(
          'defs',
          null,
          h('linearGradient', { id: gradientId, x1: '15%', y1: '90%', x2: '85%', y2: '10%' }, gradientStops()),
        ),
        h('g', { transform: CYBER_LONG_TRANSFORM, fill: `url(#${gradientId})` }, h('path', { d: CYBER_LONG_PATH })),
        h('path', { d: CYBER_LONG_EYE_PATH, fill: CYBER_LONG_EYE_FILL }),
      );
    }

    function gradientStops() {
      return EMBLEM_GRADIENT.map(([offset, stopColor]) => h('stop', { key: offset, offset, stopColor }));
    }

    /** `sidebar.brand.mark`：宿主传 `{ size }`，展开态与折叠态渲染的是同一个槽。 */
    function SidebarBrandMark({ size } = {}) {
      return h(CangchiEmblem, { size });
    }

    /** `sidebar.brand.name`：宿主不传值，容器已给好 24px 行高与 18px 字号。 */
    function SidebarBrandName() {
      return h('span', { className: 'heluo-brand-name' }, PRODUCT_SHORT);
    }

    /** `conversation.hero.brand.mark`：宿主传 `{ size, className }`，类名维持品牌位的几何与悬停动效。 */
    function HeroBrandMark({ size, className } = {}) {
      return h(CangchiEmblem, { size, className });
    }

    /** 已报告过的席位注册失败：同步路径上内外两层都会遇到同一个错误，只报一次。 */
    const reportedSeatFailures = new WeakSet();

    /**
     * 把席位注册失败的原因留在控制台，再原样抛出。宿主照常回滚该效果的安装，
     * 其余席位与页面身份不受影响。声明稍后才到时，注册发生在最初那次调用返回之后，
     * 只有在回调内部报告才能看到原因。
     */
    function reportSeatFailure(error) {
      if (error !== null && typeof error === 'object') {
        if (reportedSeatFailures.has(error)) return;
        reportedSeatFailures.add(error);
      }
      console.warn(`${PLUGIN_ID}: brand seat not taken (${error?.message ?? error})`);
    }

    /**
     * 每个位都经 `slots.inject` 等宿主声明该槽之后再注册。侧栏两个位成对注册：生成器效果是事务安装，
     * 一个占不上就两个都不占，侧栏不会出现一半小原一半上游。某一位冲突只影响它自己。
     */
    function registerBrandSeats(slots) {
      const seats = [
        () =>
          slots.inject('sidebar.brand.mark', () =>
            slots.inject(
              'sidebar.brand.name',
              function* () {
                try {
                  yield slots.register({ name: 'sidebar.brand.mark', priority: SEAT_PRIORITY }, SidebarBrandMark);
                  yield slots.register({ name: 'sidebar.brand.name', priority: SEAT_PRIORITY }, SidebarBrandName);
                } catch (error) {
                  reportSeatFailure(error);
                  throw error;
                }
              },
            ),
          ),
        () =>
          slots.inject('conversation.hero.brand.mark', () => {
            try {
              return slots.register({ name: 'conversation.hero.brand.mark', priority: SEAT_PRIORITY }, HeroBrandMark);
            } catch (error) {
              reportSeatFailure(error);
              throw error;
            }
          }),
      ];
      for (const register of seats) {
        try {
          register();
        } catch (error) {
          // 走到这里说明宿主在这次调用里就同步执行了回调：品牌位注册失败不能让整个插件激活失败。
          reportSeatFailure(error);
        }
      }
    }

    // §4 装配
    function apply(ctx) {
      if (typeof ctx?.slots?.inject === 'function') registerBrandSeats(ctx.slots);
      if (typeof document !== 'undefined') applyPageIdentity(ctx);
    }

    return {
      name: 'forge-brand',
      inject,
      apply,
      __test__: { applyBranding, linkKind, linkTakeover, metaTakeover, manifestDataUri, FAVICON_DATA_URI },
    };
  },
});
