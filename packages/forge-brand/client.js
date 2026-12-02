/**
 * `@heluo/forge-brand` — Browser 单文件客户端插件（CORP-DSH-DESIGN-006）。
 *
 * 做两件事：
 *   1. 品牌位：在侧栏品牌标、品牌名与首页品牌位三个 single 槽显示小原办公主图标与名称。
 *      走宿主的正式插槽（`ctx.slots`），不扫描、不改写宿主组件渲染出来的节点。
 *   2. 页面身份：把文档标题、图标链接与 Web 应用清单接到小原办公身份上，卸载时原样还原。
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
    const PRODUCT_NAME_STEM = '小原';
    const PRODUCT_NAME_SUFFIX = '办公';
    const PRODUCT_NAME = PRODUCT_NAME_STEM + PRODUCT_NAME_SUFFIX;
    const DEEPSEEK_RE = /deepseek\s*harness/i;

    // 小原办公产品主图标取自品牌资产 sizes/app-icon-192.png，内联以便离线显示。
    const PRODUCT_ICON = Object.freeze({
      type: 'image/png',
      sizes: '192x192',
      src: 'data:image/png;base64,' + [
        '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',
      ].join(''),
    });

    const brandCss = `
      :root {
        --heluo-brand-accent: #2563eb;
      }
      .heluo-brand-name {
        display: inline-flex;
        align-items: baseline;
        gap: 0.16em;
        white-space: nowrap;
        font-weight: 700;
      }
      .heluo-brand-name-suffix {
        font-size: 0.72em;
        font-weight: 600;
      }
    `;

    /**
     * 小原办公清单。`start_url` 与 `scope` 取宿主清单所在的应用根（上游写的是 `./`）：浏览器只能按绝对地址
     * 解析 data: 清单里的相对引用，解析成绝对地址后，从任何路由安装都从应用根启动，与宿主清单一致；
     * 拿不到应用根时省略这两项，浏览器取当前页面。
     */
    function manifestDataUri(appRoot) {
      const webApp = {
        name: PRODUCT_NAME,
        short_name: PRODUCT_NAME,
        display: 'standalone',
        background_color: '#FFFFFF',
        theme_color: '#2563EB',
        icons: [{ ...PRODUCT_ICON, purpose: 'any' }],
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
        if (prevTitle !== PRODUCT_NAME) {
          if (isRestorerMap(restorers) && !restorers.has('title')) {
            restorers.set('title', () => {
              if (doc.title === PRODUCT_NAME) doc.title = prevTitle;
            });
          }
          doc.title = PRODUCT_NAME;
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

    /** 一类链接接成什么：图标类接小原办公主图标，manifest 接小原办公清单。 */
    function linkTakeover(kind, appRoot = null) {
      if (kind === 'manifest') return { href: manifestDataUri(appRoot) };
      return { href: PRODUCT_ICON.src, type: PRODUCT_ICON.type };
    }

    /** 文档 → 最近一次按宿主清单地址算出的应用根；只缓存解析成功的结果。 */
    const appRootByDocument = new WeakMap();

    /**
     * 宿主清单链接相对文档解析后所在的目录。应用根跟着宿主清单的地址走：链接已被接管（指向小原办公清单的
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

    /** 承载安装身份的 `meta`：iOS 主屏标题与应用名，接成「小原办公」。 */
    const APP_TITLE_METAS = Object.freeze(['apple-mobile-web-app-title', 'application-name']);
    const metaTakeover = (name) => (APP_TITLE_METAS.includes(String(name ?? '').toLowerCase()) ? PRODUCT_NAME : null);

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
        // 应用根要在改写链接之前读：改写之后链接指向的已是小原办公清单。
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
      // 宿主没有图标链接时补一条，供标签页与快捷方式使用。
      const link = doc.createElement('link');
      link.setAttribute('rel', 'icon');
      link.setAttribute('type', PRODUCT_ICON.type);
      link.setAttribute('href', PRODUCT_ICON.src);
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

    function ProductBrandMark({ size = 24, className } = {}) {
      return h('img', {
        src: PRODUCT_ICON.src,
        alt: '',
        'aria-hidden': 'true',
        width: size,
        height: size,
        className,
        draggable: false,
        style: { objectFit: 'contain' },
      });
    }

    /** `sidebar.brand.mark`：宿主传 `{ size }`，展开态与折叠态渲染的是同一个槽。 */
    function SidebarBrandMark({ size } = {}) {
      return h(ProductBrandMark, { size });
    }

    /** `sidebar.brand.name`：宿主不传值，容器已给好 24px 行高与 18px 字号。 */
    function SidebarBrandName() {
      return h(
        'span',
        { className: 'heluo-brand-name', role: 'img', 'aria-label': PRODUCT_NAME, title: PRODUCT_NAME },
        h('span', null, PRODUCT_NAME_STEM),
        h('span', { className: 'heluo-brand-name-suffix' }, PRODUCT_NAME_SUFFIX),
      );
    }

    /** `conversation.hero.brand.mark`：宿主传 `{ size, className }`，类名维持品牌位的几何与悬停动效。 */
    function HeroBrandMark({ size, className } = {}) {
      return h(ProductBrandMark, { size, className });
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
     * 一个占不上就两个都不占，侧栏不会出现一半小原办公一半上游。某一位冲突只影响它自己。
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
      __test__: { applyBranding, linkKind, linkTakeover, metaTakeover, manifestDataUri },
    };
  },
});
