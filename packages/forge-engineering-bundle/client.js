/**
 * @heluo/forge-engineering-bundle — 纯 UI 容器：设置分区「企业研发工具」（order: 30）。
 *
 * 定位与解耦原则（CORP-DSH-DESIGN-018 §3 / CORP-DSH-DESIGN-019 / CORP-DSH-ENG-003 P1）：
 *   1. 本文件只负责注册一级设置分区 `forge-engineering`（order: 30）、声明子槽位
 *      `heluo.engineering.tab`（供 `@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-gitee` 注册各自条目）
 *      以及该分区的 `settings.section.icon` 图标。
 *   2. 纯 UI 容器：不 import `src/*.mjs`，不持有业务状态，不读取任何凭据、密钥或环境变量。
 *   3. 子槽位条目按 `order` 纵向排列（宿主只向容器暴露 `renderSlot(key, owner)`，不暴露条目
 *      枚举），页首只有标题与一句本机配置说明，底部折叠展示「工具配置如何生效」。
 *   4. 在同一 profile 的企业底座服务就绪后装载。
 */
window.__ModuleLoader__.load({
  id: '@heluo/forge-engineering-bundle',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'engineering';
    const SECTION_ID = 'forge-engineering';
    const SECTION_ORDER = 30;
    const ENGINEERING_TAB_SLOT = 'heluo.engineering.tab';
    const ICON_SLOT = 'settings.section.icon';
    const OVERLAY_SLOT = 'shell.overlay';
    const BANNER_ID = 'forge-engineering-teamflow';

    // 依赖版本是跨仓库契约：另一处的伴随安装清单与文档核对同一组常量。
    const TEAMFLOW_PACKAGE = 'dsh-plugin-teamflow';
    const TEAMFLOW_VERSION = '0.3.5';
    // 命令只在这里拼一次，卡片与横幅共用，避免两处手写后漂移。
    const TEAMFLOW_COMMAND = `dsh plugin add ${TEAMFLOW_PACKAGE}@${TEAMFLOW_VERSION}`;
    const TEAMFLOW_BANNER_KEY = 'heluo.forge-engineering.teamflow.banner';


    const CSS = `
.heluo-engineering-section{box-sizing:border-box;width:100%;max-width:720px;padding:0 0 24px;display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-14)}
.heluo-engineering-header{margin:0}
.heluo-engineering-header h2{margin:0;font:var(--dsw-font-m-18);font-weight:600;color:var(--dsw-alias-label-primary)}
.heluo-engineering-header p{margin:6px 0 0;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12)}
.heluo-engineering-slot{display:flex;flex-direction:column;gap:14px;min-width:0}
.heluo-engineering-empty{margin:0;padding:16px;border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);border:0.5px solid var(--dsw-alias-settings-card-stroke);color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12)}
.heluo-engineering-diagnostics{padding:10px 14px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2);border:0.5px solid var(--dsw-alias-border-l4);font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
.heluo-engineering-diagnostics summary{cursor:pointer;list-style:none;display:inline-flex;align-items:center;gap:6px;font-weight:500;color:var(--dsw-alias-label-secondary);user-select:none}
.heluo-engineering-diagnostics summary::-webkit-details-marker{display:none}
.heluo-engineering-diagnostics summary:hover{color:var(--dsw-alias-label-primary)}
.heluo-engineering-diagnostics summary:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px;border-radius:var(--dsw-radius-sm)}
.heluo-engineering-diagnostics p{margin:8px 0 0;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.heluo-engineering-teamflow{box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:14px 16px;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2));border:0.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l4))}
.heluo-engineering-teamflow-title{margin:0;font:var(--dsw-font-s-14);font-weight:600;color:var(--dsw-alias-label-primary)}
.heluo-engineering-teamflow-body{margin:0;font:var(--dsw-font-xxs-12);line-height:1.6;color:var(--dsw-alias-label-secondary)}
.heluo-engineering-teamflow-label{margin:0;font:var(--dsw-font-xxs-12);font-weight:500;color:var(--dsw-alias-label-secondary)}
.heluo-engineering-teamflow-command{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.heluo-engineering-teamflow-code{flex:1 1 auto;min-width:0;padding:6px 10px;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-2);border:0.5px solid var(--dsw-alias-border-l4);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-primary);user-select:all;overflow-x:auto;white-space:nowrap}
.heluo-engineering-teamflow-copy{display:inline-flex;align-items:center;gap:8px;flex:none}
.heluo-engineering-teamflow-copy-status{font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
.heluo-engineering-teamflow-copy-button{appearance:none;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);font-weight:500;padding:5px 10px;cursor:pointer}
.heluo-engineering-teamflow-copy-button:hover{background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}
.heluo-engineering-teamflow-copy-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.heluo-engineering-teamflow-hint{margin:0;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
.heluo-engineering-teamflow-state{margin:0;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary)}
`;

    const zh = {
      nav: '企业研发工具',
      title: '企业研发工具',
      subtitle: '调整本机研发平台与代码托管工具的执行路径、超时时间与访问凭据。',
      empty: '当前未启用任何研发扩展工具，可在插件市场启用后使用。',
      diagSummary: '工作方式与常见调整',
      diagNote: '各研发工具默认跟随企业策略与本机登录状态自动运行，通常无需手动配置。仅当需要指定特定工具路径、调整超时时间或单独设置访问凭据时再展开对应项调整。',
      teamflowTitle: '研发套件的 Issue 交付流程需要 Teamflow',
      teamflowBody: '通过插件市场或 dsh plugin add 手动安装研发套件时，不会自动安装 Teamflow。请先安装它，Issue 交付流程才能正常使用。',
      teamflowCommand: '安装命令',
      teamflowCopy: '复制命令',
      teamflowCopied: '已复制安装命令',
      teamflowCopyFailed: '复制失败，请手动选中命令复制',
      teamflowRestartHint: '装完请重启 DeepSeek Harness',
      teamflowStatePresent: '已检测到 Teamflow 插件。',
      teamflowStateMissing: '未检测到 Teamflow，请按上方命令安装。',
      teamflowStateUnknown: '无法确认是否已安装，可点上方命令自查',
      teamflowBannerDismiss: '关闭',
      teamflowBannerAck: '重启后不再提示',
    };

    const en = {
      nav: 'Enterprise Engineering',
      title: 'Enterprise Engineering Tools',
      subtitle: 'Adjust local DevOps and Gitee tool paths, timeouts, and access credentials.',
      empty: 'No engineering extensions are currently active. Enable DevOps or Gitee modules in Plugin Manager to configure them.',
      diagSummary: 'How settings work',
      diagNote: 'Engineering tools follow organization defaults and your existing local sign-in automatically. Adjust tool paths, timeouts, or dedicated credentials below only when needed.',
      teamflowTitle: 'The engineering suite Issue delivery flow needs Teamflow',
      teamflowBody: 'Installing the engineering suite from the plugin market or with dsh plugin add does not install Teamflow automatically. Install it first so Issue delivery keeps working.',
      teamflowCommand: 'Install command',
      teamflowCopy: 'Copy command',
      teamflowCopied: 'Install command copied',
      teamflowCopyFailed: 'Copy failed. Select the command above and copy it manually',
      teamflowRestartHint: 'Restart DeepSeek Harness after installing',
      teamflowStatePresent: 'Teamflow is installed.',
      teamflowStateMissing: 'Teamflow is not installed. Run the command above to install it.',
      teamflowStateUnknown: 'Cannot confirm whether Teamflow is installed. Run the command above to check.',
      teamflowBannerDismiss: 'Dismiss',
      teamflowBannerAck: "Don't show again after restart",
    };

    /** The child slot renders through the component props face; no enumeration exists. */
    function renderTabArea(props, t) {
      const renderSlot = props?.renderSlot;
      const empty = h('p', { className: 'heluo-engineering-empty' }, t('empty'));
      if (typeof renderSlot !== 'function') return empty;
      // `renderSlot` 返回的是 `<SlotOutlet>` 元素，不是条目数组：空集只能靠第三个
      // 参数里的 `fallback` 表达，否则没有子条目时是一片无法解释的空白。
      return renderSlot(ENGINEERING_TAB_SLOT, {}, { fallback: empty });
    }

    // ---------------------------------------------------------------------
    // Teamflow 依赖引导
    //
    // 检测必须诚实：宿主是否暴露插件清单、清单里是否有目标包，是两件不同的事。
    // 只有「宿主确实给了可识别清单且其中没有 Teamflow」才判定 missing（据此显示横幅）；
    // 拿不到清单（宿主未注入 __DSH_BOOT__、形状不识别、读取抛错）一律 unknown，
    // 宁可不提示也不能误报缺失。
    // ---------------------------------------------------------------------

    /** 读取宿主注入的启动清单；只读一个字段，不做序列化（boot 可能巨大且有环）。 */
    function readBoot() {
      try {
        return typeof window !== 'undefined' ? window.__DSH_BOOT__ : undefined;
      } catch {
        return undefined;
      }
    }

    /** 清单条目既可能是字符串，也可能是带 name/id 等字段的对象。 */
    function teamflowNameOf(entry) {
      if (typeof entry === 'string') return entry;
      if (entry === null || typeof entry !== 'object') return '';
      for (const key of ['name', 'id', 'package', 'packageName', 'spec']) {
        if (typeof entry[key] === 'string' && entry[key]) return entry[key];
      }
      return '';
    }

    /** 兼容 `pkg`、`pkg@0.3.5`、`npm:pkg@0.3.5`、`pkg/subpath` 这类清单写法。 */
    function namesTeamflow(raw) {
      if (typeof raw !== 'string') return false;
      const trimmed = raw.trim();
      const value = trimmed.startsWith('npm:') ? trimmed.slice(4) : trimmed;
      return value === TEAMFLOW_PACKAGE
        || value.startsWith(`${TEAMFLOW_PACKAGE}@`)
        || value.startsWith(`${TEAMFLOW_PACKAGE}/`);
    }

    /**
     * 判定 Teamflow 的三态：`present` / `missing` / `unknown`。
     * 纯函数（不读 window），boot 由调用方传入，便于单测覆盖各种清单形状。
     */
    function detectTeamflow(boot) {
      try {
        if (boot === null || typeof boot !== 'object') return 'unknown';
        const lists = [boot.modules, boot.bundles, boot.clientModules, boot.profile?.bundles]
          .filter((list) => Array.isArray(list));
        if (lists.length === 0) return 'unknown';
        for (const list of lists) {
          for (const entry of list) {
            if (namesTeamflow(teamflowNameOf(entry))) return 'present';
          }
        }
        return 'missing';
      } catch {
        return 'unknown';
      }
    }

    /** 剪贴板不可用时的降级：临时 textarea 选中 + execCommand('copy')。 */
    function copyFallback(text) {
      try {
        if (typeof document === 'undefined' || !document.body) return false;
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.top = '-1000px';
        area.style.opacity = '0';
        document.body.appendChild(area);
        let ok = false;
        try {
          area.focus();
          area.select();
          if (typeof area.setSelectionRange === 'function') area.setSelectionRange(0, text.length);
          ok = typeof document.execCommand === 'function' && document.execCommand('copy') === true;
        } finally {
          document.body.removeChild(area);
        }
        return ok;
      } catch {
        return false;
      }
    }

    /** 复制安装命令：优先异步剪贴板，失败/不可用再走降级；两者都失败则 reject。 */
    function copyTeamflowCommand(text) {
      const fallback = () => (copyFallback(text)
        ? Promise.resolve()
        : Promise.reject(new Error('copy-unavailable')));
      try {
        const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
        if (clipboard && typeof clipboard.writeText === 'function') {
          return Promise.resolve(clipboard.writeText(text)).then(() => undefined, fallback);
        }
      } catch {
        return fallback();
      }
      return fallback();
    }

    function useCopyFeedback() {
      const [status, setStatus] = React.useState('idle');
      const copy = () => {
        copyTeamflowCommand(TEAMFLOW_COMMAND).then(
          () => setStatus('copied'),
          () => setStatus('failed'),
        );
      };
      return [status, copy];
    }

    function teamflowStateText(t, state) {
      if (state === 'present') return t('teamflowStatePresent');
      if (state === 'missing') return t('teamflowStateMissing');
      return t('teamflowStateUnknown');
    }

    function copyStatusText(t, status) {
      if (status === 'copied') return t('teamflowCopied');
      if (status === 'failed') return t('teamflowCopyFailed');
      return '';
    }

    /** 卡片里的复制按钮与状态行；复制结果通过 aria-live 播报。 */
    function TeamflowCopyControl(props) {
      const t = props?.t ?? ((key) => zh[key] ?? key);
      const [status, copy] = useCopyFeedback();
      return h(
        'span',
        { className: 'heluo-engineering-teamflow-copy' },
        h(
          'button',
          {
            type: 'button',
            className: 'heluo-engineering-teamflow-copy-button',
            'aria-label': t('teamflowCopy'),
            onClick: copy,
          },
          t('teamflowCopy'),
        ),
        h(
          'span',
          { className: 'heluo-engineering-teamflow-copy-status', role: 'status', 'aria-live': 'polite' },
          copyStatusText(t, status),
        ),
      );
    }

    /**
     * 设置面板内的常驻卡片：无论检测结果如何都渲染，只切换状态说明。
     * 不阻断、不模态；命令始终可见且可手动选中，复制失败也有出路。
     */
    function renderTeamflowCard(t, state) {
      return h(
        'div',
        { className: 'heluo-engineering-teamflow', 'data-teamflow-state': state },
        h('h3', { className: 'heluo-engineering-teamflow-title' }, t('teamflowTitle')),
        h('p', { className: 'heluo-engineering-teamflow-body' }, t('teamflowBody')),
        h('p', { className: 'heluo-engineering-teamflow-label' }, t('teamflowCommand')),
        h(
          'div',
          { className: 'heluo-engineering-teamflow-command' },
          h('code', { className: 'heluo-engineering-teamflow-code' }, TEAMFLOW_COMMAND),
          h(TeamflowCopyControl, { key: 'copy', t }),
        ),
        h('p', { className: 'heluo-engineering-teamflow-hint' }, t('teamflowRestartHint')),
        h('p', { className: 'heluo-engineering-teamflow-state', role: 'status' }, teamflowStateText(t, state)),
      );
    }

    function readBannerDismissed() {
      try {
        return typeof window !== 'undefined'
          && window.localStorage?.getItem(TEAMFLOW_BANNER_KEY) === 'dismissed';
      } catch {
        return false;
      }
    }

    function writeBannerDismissed() {
      try {
        if (typeof window === 'undefined') return;
        window.localStorage?.setItem(TEAMFLOW_BANNER_KEY, 'dismissed');
      } catch {
        // 隐私模式等存储不可用：仅当次生效，不打断界面。
      }
    }

    /**
     * 首启横幅：`shell.overlay` 默认 click-through，交互面必须自己 opt-in pointer-events。
     * 只在检测结果为 missing 时渲染；present/unknown 一律返回 null，不打扰已装或无法判定的环境。
     */
    function Banner(props) {
      const t = props?.t ?? ((key) => zh[key] ?? key);
      // 测试可显式注入判定结果；真实宿主只注 t，此时现场探测 boot。
      const state = props?.teamflowState ?? detectTeamflow(readBoot());
      const [closed, setClosed] = React.useState(false);
      const [copyStatus, copy] = useCopyFeedback();
      if (state !== 'missing' || closed || readBannerDismissed()) return null;

      const bannerStyle = {
        position: 'fixed',
        top: 12,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 20,
        // shell.overlay 是点击穿透层：交互区域必须显式 opt-in，否则点击会落到下层应用。
        pointerEvents: 'auto',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexWrap: 'wrap',
        gap: 8,
        boxSizing: 'border-box',
        width: 'max-content',
        maxWidth: 'calc(100vw - 24px)',
        padding: '8px 14px',
        borderRadius: 'var(--dsw-radius-lg, 12px)',
        background: 'var(--dsw-alias-bg-layer-1)',
        border: '1px solid var(--dsw-alias-border-l2)',
        color: 'var(--dsw-alias-label-primary)',
        boxShadow: 'var(--dsw-elevation-prominent)',
        font: 'var(--dsw-font-xs-13, 13px/1.5 sans-serif)',
      };
      const codeStyle = {
        fontFamily: 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
        fontSize: 12,
        padding: '3px 8px',
        borderRadius: 'var(--dsw-radius-md, 8px)',
        background: 'var(--dsw-alias-bg-layer-2)',
        color: 'var(--dsw-alias-label-primary)',
        userSelect: 'text',
        overflowX: 'auto',
        whiteSpace: 'nowrap',
      };
      const buttonStyle = {
        appearance: 'none',
        border: '0.5px solid var(--dsw-alias-border-l2)',
        borderRadius: 'var(--dsw-radius-md, 8px)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        font: 'var(--dsw-font-xxs-12, 12px/1.5 sans-serif)',
        fontWeight: 500,
        padding: '4px 9px',
        cursor: 'pointer',
      };
      return h(
        'div',
        {
          className: 'heluo-engineering-teamflow-banner',
          role: 'region',
          'aria-label': t('teamflowTitle'),
          style: bannerStyle,
        },
        h('span', null, t('teamflowTitle')),
        h('code', { style: codeStyle }, TEAMFLOW_COMMAND),
        h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, t('teamflowRestartHint')),
        h(
          'button',
          { type: 'button', style: buttonStyle, 'aria-label': t('teamflowCopy'), onClick: copy },
          t('teamflowCopy'),
        ),
        h(
          'span',
          { role: 'status', 'aria-live': 'polite', style: { font: 'inherit' } },
          copyStatusText(t, copyStatus),
        ),
        h(
          'button',
          {
            type: 'button',
            style: buttonStyle,
            onClick: () => {
              writeBannerDismissed();
              setClosed(true);
            },
          },
          t('teamflowBannerAck'),
        ),
        h(
          'button',
          {
            type: 'button',
            style: buttonStyle,
            'aria-label': t('teamflowBannerDismiss'),
            onClick: () => setClosed(true),
          },
          t('teamflowBannerDismiss'),
        ),
      );
    }

    function EngineeringSection(props) {
      const t = props?.t ?? ((k) => zh[k] ?? k);
      // 卡片始终渲染；判定只影响状态说明，不做任何阻断。
      const teamflowState = props?.teamflowState ?? detectTeamflow(readBoot());
      return h(
        'section',
        { className: 'heluo-engineering-section', 'data-section-id': SECTION_ID },
        h('style', { key: 'style' }, CSS),
        h('header', { className: 'heluo-engineering-header' }, h('h2', null, t('title')), h('p', null, t('subtitle'))),
        renderTeamflowCard(t, teamflowState),
        h('div', { className: 'heluo-engineering-slot' }, renderTabArea(props, t)),
        h(
          'details',
          { className: 'heluo-engineering-diagnostics' },
          h('summary', null, t('diagSummary')),
          h('p', null, t('diagNote')),
        ),
      );
    }

    /** Settings navigation icon (玄螭矩尺 L-square & datum block), addressed by the matching section id. */
    function EngineeringIcon(props) {
      const size = Number.isFinite(props?.size) && props.size > 0 ? props.size : 16;
      return h(
        'svg',
        {
          className: 'heluo-engineering-icon',
          viewBox: '0 0 16 16',
          width: size,
          height: size,
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: props?.active === true ? 1.9 : 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', { d: 'M3 2.5v10a1 1 0 0 0 1 1h9.5' }),
        h('path', { d: 'M3 6h1.5M3 9.25h1.5M9.25 13.5V12' }),
        h('rect', { x: 7.75, y: 2.75, width: 5.25, height: 5.25, rx: 1.2 }),
      );
    }

    function apply(ctx) {
      const t = ctx.locale.bind(NS);
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'forge-engineering: copy');
      ctx.effect(
        () =>
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id: SECTION_ID,
                order: SECTION_ORDER,
                label: () => t('nav'),
                locale: NS,
                // Child slots are declared in the registration's children table;
                // a `slots` array here would be ignored (that option is factory-only).
                children: { [ENGINEERING_TAB_SLOT]: { kind: 'list', scope: 'root' } },
                inject: () => ({ t }),
              },
              EngineeringSection,
            ),
          ),
        'forge-engineering: section',
      );
      ctx.effect(
        () =>
          ctx.slots.inject(ICON_SLOT, () =>
            ctx.slots.register(
              { name: ICON_SLOT, id: SECTION_ID },
              EngineeringIcon,
            ),
          ),
        'forge-engineering: icon',
      );
      // 非受管通道的依赖引导：页面级窄条提示，与 IAM 的登录横幅同一类接触点。
      // 组件自己判断三态（仅 missing 渲染），注册本身不读取任何状态。
      ctx.effect(
        () =>
          ctx.slots.inject(OVERLAY_SLOT, () =>
            ctx.slots.register(
              { name: OVERLAY_SLOT, id: BANNER_ID, inject: () => ({ t }) },
              Banner,
            ),
          ),
        'forge-engineering: banner',
      );
    }

    const inject = ['slots', 'locale'];

    return {
      apply,
      inject,
      SECTION_ID,
      SECTION_ORDER,
      ENGINEERING_TAB_SLOT,
      ICON_SLOT,
      OVERLAY_SLOT,
      TEAMFLOW_PACKAGE,
      TEAMFLOW_VERSION,
      TEAMFLOW_COMMAND,
      detectTeamflow,
      EngineeringSection,
      EngineeringIcon,
      TeamflowCopyControl,
      Banner,
    };
  },
});
