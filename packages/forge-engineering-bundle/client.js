/**
 * @heluo/forge-engineering-bundle — 纯 UI 容器：设置分区「企业研发工具」（order: 30）。
 *
 * 定位与解耦原则（CORP-DSH-DESIGN-018 §3 / CORP-DSH-DESIGN-019 / CORP-DSH-ENG-003 P1）：
 *   1. 本文件只负责注册一级设置分区 `forge-engineering`（order: 30）、声明子槽位
 *      `heluo.engineering.tab`（供 `@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-gitee` 注册各自条目）
 *      以及该分区的 `settings.section.icon` 图标。
 *   2. 纯 UI 容器：不 import `src/*.mjs`，不持有业务状态，不读取任何凭据、密钥或环境变量。
 *      Teamflow 的安装状态与安装动作全部经宿主同源接口取得，页面不拼装安装命令。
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

    const TEAMFLOW_PACKAGE = 'dsh-plugin-teamflow';
    const TEAMFLOW_API = '/api/forge-engineering/teamflow';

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
.heluo-engineering-teamflow[data-teamflow-state="failed"]{border-color:var(--dsw-alias-state-error-primary)}
.heluo-engineering-teamflow[data-teamflow-state="incompatible"]{border-color:var(--dsw-alias-state-warn-primary)}
.heluo-engineering-teamflow-title{margin:0;font:var(--dsw-font-s-14);font-weight:600;color:var(--dsw-alias-label-primary)}
.heluo-engineering-teamflow-status{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0;font:var(--dsw-font-xxs-12);line-height:1.6;color:var(--dsw-alias-label-primary);font-weight:600}
.heluo-engineering-teamflow[data-teamflow-state="failed"] .heluo-engineering-teamflow-status{color:var(--dsw-alias-state-error-primary)}
.heluo-engineering-teamflow[data-teamflow-state="incompatible"] .heluo-engineering-teamflow-status{color:var(--dsw-alias-state-warn-primary)}
.heluo-engineering-teamflow-detail{margin:0;font:var(--dsw-font-xxs-12);line-height:1.6;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.heluo-engineering-teamflow-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:2px}
.heluo-engineering-teamflow-button{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:28px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);font-weight:500;padding:4px 12px;cursor:pointer}
.heluo-engineering-teamflow-button.primary{border-color:var(--dsw-alias-state-business-primary);font-weight:600}
.heluo-engineering-teamflow-button.restart{border-color:var(--dsw-alias-state-warn-primary)}
.heluo-engineering-teamflow-button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,var(--dsw-alias-bg-layer-2))}
.heluo-engineering-teamflow-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.heluo-engineering-teamflow-button:disabled{opacity:0.6;cursor:not-allowed}
.heluo-engineering-teamflow-banner{position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:20;pointer-events:auto;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:8px;box-sizing:border-box;width:max-content;max-width:calc(100vw - 24px);padding:8px 14px;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);font:var(--dsw-font-xs-13,13px/1.5 sans-serif)}
.heluo-engineering-teamflow-banner[data-teamflow-state="failed"]{border-color:var(--dsw-alias-state-error-primary)}
.heluo-engineering-teamflow-banner[data-teamflow-state="installing"]{border-color:var(--dsw-alias-state-business-primary)}
.heluo-engineering-teamflow-banner-text{font-weight:500}
.heluo-engineering-teamflow-banner-detail{color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);overflow-wrap:anywhere}
`;

    const zh = {
      nav: '企业研发工具',
      title: '企业研发工具',
      subtitle: '调整本机研发平台与代码托管工具的执行路径、超时时间与访问凭据。',
      empty: '当前未启用任何研发扩展工具，可在插件市场启用后使用。',
      diagSummary: '工作方式与常见调整',
      diagNote: '各研发工具默认跟随企业策略与本机登录状态自动运行，通常无需手动配置。仅当需要指定特定工具路径、调整超时时间或单独设置访问凭据时再展开对应项调整。',
      teamflowTitle: '研发套件的 Issue 交付流程依赖 Teamflow',
      teamflowInstalledLabel: '已安装 Teamflow',
      teamflowNotInstalledLabel: '尚未安装 Teamflow',
      teamflowInstallingLabel: '正在安装 Teamflow…',
      teamflowFailedLabel: 'Teamflow 安装失败',
      teamflowDisabledLabel: 'Teamflow 已停用',
      teamflowIncompatibleLabel: 'Teamflow 版本不满足兼容范围',
      teamflowUnknownLabel: '无法确认 Teamflow 安装状态',
      teamflowLoadingLabel: '正在读取 Teamflow 状态…',
      teamflowResolvedLabel: '已解析版本',
      teamflowInstall: '安装 Teamflow',
      teamflowRetry: '重试安装',
      teamflowInstallingAction: '正在安装…',
      teamflowRestartRequired: 'Teamflow 已安装。重新加载宿主后生效，请点击一键重启。',
      teamflowRestart: '一键重启',
      teamflowRestartUnavailable: '当前页面无法直接重启宿主，请在桌面应用中打开本页后重试。',
      teamflowInstalledDetail: '当前已启用，研发套件的 Issue 交付流程可直接使用。',
      teamflowNotInstalledDetail: '可点击按钮由宿主立即从已配置的软件源解析并安装兼容版本。',
      teamflowInstallingDetail: '正在从已配置的软件源解析兼容版本并核验安装，请稍候。',
      teamflowDisabledDetail: '你已停用该插件，系统不会自动重新安装或启用；如需使用请先在插件管理中启用。',
      teamflowIncompatibleDetail: '当前已安装版本不在研发套件声明的兼容范围内，系统不会覆盖现有版本；请按团队指引处理。',
      teamflowUnknownDetail: '宿主服务暂不可用，无法确认 Teamflow 是否已安装。可稍后重试。',
      teamflowErrorRegistry: '无法从已配置的软件源取得 Teamflow',
      teamflowErrorNoVersion: '软件源中没有与当前宿主兼容的 Teamflow 版本',
      teamflowErrorInvalid: 'Teamflow 软件包校验未通过',
      teamflowErrorUnavailable: '宿主安装服务暂不可用',
      teamflowErrorInstall: 'Teamflow 安装或核验失败',
      teamflowErrorUnsupported: '当前平台不支持安装此 Teamflow 版本',
      teamflowErrorExisting: '检测到已有 Teamflow 安装目录，未自动覆盖；请在插件管理中检查处理',
      teamflowErrorGeneric: 'Teamflow 安装失败',
      teamflowErrorNetwork: '无法连接到宿主安装服务',
      teamflowBannerAria: 'Teamflow 安装状态',
      teamflowBannerDismiss: '暂时关闭',
    };

    const en = {
      nav: 'Enterprise Engineering',
      title: 'Enterprise Engineering Tools',
      subtitle: 'Adjust local DevOps and Gitee tool paths, timeouts, and access credentials.',
      empty: 'No engineering extensions are currently active. Enable DevOps or Gitee modules in Plugin Manager to configure them.',
      diagSummary: 'How settings work',
      diagNote: 'Engineering tools follow organization defaults and your existing local sign-in automatically. Adjust tool paths, timeouts, or dedicated credentials below only when needed.',
      teamflowTitle: 'The engineering suite Issue delivery flow depends on Teamflow',
      teamflowInstalledLabel: 'Teamflow installed',
      teamflowNotInstalledLabel: 'Teamflow is not installed',
      teamflowInstallingLabel: 'Installing Teamflow…',
      teamflowFailedLabel: 'Teamflow installation failed',
      teamflowDisabledLabel: 'Teamflow is disabled',
      teamflowIncompatibleLabel: 'The installed Teamflow version is outside the compatible range',
      teamflowUnknownLabel: 'Cannot confirm whether Teamflow is installed',
      teamflowLoadingLabel: 'Reading Teamflow status…',
      teamflowResolvedLabel: 'Resolved version',
      teamflowInstall: 'Install Teamflow',
      teamflowRetry: 'Retry installation',
      teamflowInstallingAction: 'Installing…',
      teamflowRestartRequired: 'Teamflow is installed. Restart the host to activate it. Click to restart.',
      teamflowRestart: 'Restart now',
      teamflowRestartUnavailable: 'This page cannot restart the host directly. Reopen it in the desktop app and try again.',
      teamflowInstalledDetail: 'Enabled and ready. The engineering suite Issue delivery flow can use it now.',
      teamflowNotInstalledDetail: 'Use the button to have the host resolve and install a compatible version from the configured software source now.',
      teamflowInstallingDetail: 'Resolving a compatible version from the configured software source and verifying the installation. Please wait.',
      teamflowDisabledDetail: 'You disabled this plugin. It will not be reinstalled or enabled automatically; enable it in Plugin Manager when needed.',
      teamflowIncompatibleDetail: 'The installed version is outside the range declared by the engineering suite and will not be overwritten automatically. Follow your team guidance to resolve it.',
      teamflowUnknownDetail: 'The host service is unavailable, so Teamflow status cannot be confirmed. Try again later.',
      teamflowErrorRegistry: 'Teamflow could not be obtained from the configured software source',
      teamflowErrorNoVersion: 'The software source has no Teamflow version compatible with this host',
      teamflowErrorInvalid: 'Teamflow package verification failed',
      teamflowErrorUnavailable: 'The host installation service is unavailable',
      teamflowErrorInstall: 'Teamflow installation or verification failed',
      teamflowErrorUnsupported: 'This platform does not support the Teamflow version',
      teamflowErrorExisting: 'An existing Teamflow installation directory was found and left untouched. Check it in Plugin Manager.',
      teamflowErrorGeneric: 'Teamflow installation failed',
      teamflowErrorNetwork: 'Cannot reach the host installation service',
      teamflowBannerAria: 'Teamflow installation status',
      teamflowBannerDismiss: 'Dismiss for now',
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
    // Teamflow 宿主状态与受管安装
    //
    // 页面只调用同一 profile 的宿主接口：GET 读取由 PluginManager 判定的真实状态，
    // POST 请求宿主按套件声明范围安装或重试。页面不接收包名/版本输入，也不拼装
    // 安装命令；未注入服务或宿主返回未知时只显示“无法确认”，不误报为未安装。
    // ---------------------------------------------------------------------

    const TEAMFLOW_STATUSES = new Set([
      'loading', 'not-installed', 'installing', 'installed', 'failed', 'disabled', 'incompatible', 'unknown',
    ]);

    /** 校验接口载荷的最小形状；任何异常响应都视为未知，不当作缺失。 */
    function normalizeTeamflowState(value) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
      if (typeof value.status !== 'string' || !TEAMFLOW_STATUSES.has(value.status)) return null;
      return value;
    }

    /** 同源请求宿主安装接口；仅使用固定地址，不发送用户输入。 */
    async function teamflowRequest(method) {
      try {
        if (typeof fetch !== 'function') {
          return { status: 'unknown', error: { code: 'status-unavailable', retryable: true } };
        }
        const response = await fetch(TEAMFLOW_API, {
          method,
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            accept: 'application/json',
            ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
          },
          ...(method === 'POST' ? { body: '{}' } : {}),
        });
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        const normalized = normalizeTeamflowState(payload);
        if (normalized !== null) return normalized;
        return {
          status: 'unknown',
          error: {
            code: method === 'POST' ? 'install-failed' : 'status-unavailable',
            ...(response.ok ? {} : { detail: `HTTP ${response.status}` }),
            retryable: true,
          },
        };
      } catch (error) {
        return {
          status: method === 'POST' ? 'failed' : 'unknown',
          error: {
            code: 'network-error',
            ...(typeof error?.message === 'string' && error.message !== '' ? { detail: error.message.slice(0, 160) } : {}),
            retryable: true,
          },
          retryable: true,
        };
      }
    }

    /**
     * 页面级共享状态：让全局横幅（Banner）与设置页卡片（TeamflowCard）使用同一份状态，
     * 避免两边各自发请求或一侧点击安装后另一侧滞后；单测传入自定义 request 时仍隔离。
     */
    const sharedTeamflow = {
      state: { status: 'loading' },
      pending: false,
      restartRequired: false,
      restartFailed: false,
      listeners: new Set(),
    };

    function updateSharedTeamflow(patch) {
      Object.assign(sharedTeamflow, patch);
      for (const listener of sharedTeamflow.listeners) listener();
    }

    /**
     * 控制器 hook：GET 读取状态，POST 安装/重试；安装中锁定按钮并继续轮询宿主状态。
     * 安装成功时直接采纳 POST 返回的已验证状态与 restartRequired，避免紧接 GET 冲掉重启提示。
     */
    function useTeamflowController(options = {}) {
      const customRequest = typeof options.request === 'function';
      const request = customRequest ? options.request : teamflowRequest;
      const [local, setLocal] = React.useState(() => (customRequest ? {
        state: { status: 'loading' },
        pending: false,
        restartRequired: false,
        restartFailed: false,
      } : {
        state: sharedTeamflow.state,
        pending: sharedTeamflow.pending,
        restartRequired: sharedTeamflow.restartRequired,
        restartFailed: sharedTeamflow.restartFailed,
      }));
      const [refreshToken, setRefreshToken] = React.useState(0);

      const applyPatch = (patch) => {
        if (customRequest) {
          setLocal((prev) => ({ ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) }));
        } else {
          const resolved = typeof patch === 'function' ? patch(sharedTeamflow) : patch;
          updateSharedTeamflow(resolved);
        }
      };

      React.useEffect(() => {
        if (customRequest) return undefined;
        const sync = () => {
          setLocal({
            state: sharedTeamflow.state,
            pending: sharedTeamflow.pending,
            restartRequired: sharedTeamflow.restartRequired,
            restartFailed: sharedTeamflow.restartFailed,
          });
        };
        sharedTeamflow.listeners.add(sync);
        sync();
        return () => { sharedTeamflow.listeners.delete(sync); };
      }, [customRequest]);

      React.useEffect(() => {
        let cancelled = false;
        Promise.resolve(request('GET')).then((result) => {
          if (cancelled) return;
          const stateResult = normalizeTeamflowState(result) ?? {
            status: 'unknown', error: { code: 'status-unavailable', retryable: true },
          };
          applyPatch((prev) => ({
            state: stateResult,
            restartRequired: stateResult.status === 'installed'
              ? (stateResult.restartRequired === true || (prev.restartRequired === true && stateResult.restartRequired !== false))
              : false,
            ...(stateResult.status === 'installed' ? { restartFailed: false } : {}),
          }));
        }, () => {
          if (cancelled) return;
          applyPatch({ state: { status: 'unknown', error: { code: 'status-unavailable', retryable: true } } });
        });
        return () => { cancelled = true; };
      }, [refreshToken]);

      React.useEffect(() => {
        if (local.state.status !== 'installing' || typeof setTimeout !== 'function') return undefined;
        const timer = setTimeout(() => { setRefreshToken((value) => value + 1); }, 1500);
        return () => { clearTimeout(timer); };
      }, [local.state.status, refreshToken]);

      const install = () => {
        const snapshot = customRequest ? local : sharedTeamflow;
        if (snapshot.pending || snapshot.state.status === 'installing' || snapshot.state.status === 'installed'
          || snapshot.state.status === 'disabled' || snapshot.state.status === 'incompatible') return Promise.resolve();
        applyPatch((current) => ({
          pending: true,
          restartFailed: false,
          state: {
            status: 'installing',
            ...(typeof current?.state?.installedVersion === 'string' ? { installedVersion: current.state.installedVersion } : {}),
          },
        }));
        return Promise.resolve(request('POST')).then((result) => {
          const next = normalizeTeamflowState(result) ?? {
            status: 'failed',
            error: { code: 'install-failed', detail: 'invalid-response', retryable: true },
            retryable: true,
          };
          applyPatch({
            pending: false,
            state: next,
            ...(next.status === 'installed'
              ? { restartRequired: next.restartRequired === true, restartFailed: false }
              : (next.status !== 'installing' ? { restartRequired: false } : {})),
          });
        }, () => {
          applyPatch({
            pending: false,
            state: {
              status: 'failed',
              error: { code: 'network-error', retryable: true },
              retryable: true,
            },
          });
        });
      };

      const restart = () => {
        const restarted = restartTeamflowHost();
        applyPatch({ restartFailed: !restarted });
        return restarted;
      };

      return {
        state: local.state,
        pending: local.pending,
        restartRequired: local.restartRequired,
        restartFailed: local.restartFailed,
        install,
        refresh: () => setRefreshToken((value) => value + 1),
        restart,
      };
    }

    /** 宿主需要重启时的一键入口：只调用桌面壳提供的受信任重启桥，不把页面刷新当作宿主重启。 */
    function restartTeamflowHost() {
      try {
        const bridge = typeof window !== 'undefined' ? window.heluoDesktop : undefined;
        if (bridge && typeof bridge.restartWorkspace === 'function') {
          bridge.restartWorkspace();
          return true;
        }
      } catch {
        // 宿主桥不可用时保持页面可操作，让用户稍后重试重启。
      }
      return false;
    }

    function teamflowReasonText(t, error) {
      const code = typeof error?.code === 'string' ? error.code : '';
      let key = 'teamflowErrorGeneric';
      if (code === 'network-error') key = 'teamflowErrorNetwork';
      else if (code === 'registry-unavailable' || code === 'registry-auth' || code === 'registry-query-failed'
        || code === 'authentication-failed' || code === 'auth-failed') key = 'teamflowErrorRegistry';
      else if (code === 'no-compatible-version' || code === 'no-matching-version') key = 'teamflowErrorNoVersion';
      else if (code === 'package-integrity' || code === 'invalid-package' || code === 'invalid-package-metadata'
        || code === 'invalid-spec' || code === 'package-mismatch') key = 'teamflowErrorInvalid';
      else if (code === 'manager-unavailable' || code === 'profile-unavailable' || code === 'status-unavailable') key = 'teamflowErrorUnavailable';
      else if (code === 'install-failed' || code === 'verification-failed' || code === 'install-cancelled') key = 'teamflowErrorInstall';
      else if (code === 'unsupported-platform') key = 'teamflowErrorUnsupported';
      else if (code === 'existing-installation') key = 'teamflowErrorExisting';
      const base = t(key);
      const detail = typeof error?.detail === 'string' && error.detail !== ''
        ? error.detail
        : (typeof error?.reason === 'string' && error.reason !== '' ? error.reason : '');
      return detail === '' ? base : `${base}: ${detail}`;
    }

    /** 状态展示模型：由宿主返回的状态生成文案、版本、错误与可用动作。 */
    function teamflowView(t, controller) {
      const state = normalizeTeamflowState(controller?.state) ?? { status: 'unknown' };
      const status = controller?.pending === true ? 'installing' : state.status;
      const version = typeof state.installedVersion === 'string' && state.installedVersion !== ''
        ? state.installedVersion
        : (typeof state.resolvedVersion === 'string' && state.resolvedVersion !== ''
          ? state.resolvedVersion
          : (status === 'installed' && typeof state.version === 'string' && state.version !== '' ? state.version : ''));
      const retryable = status !== 'failed' || (state.retryable !== false && state.error?.retryable !== false);
      const labels = {
        loading: 'teamflowLoadingLabel',
        'not-installed': 'teamflowNotInstalledLabel',
        installing: 'teamflowInstallingLabel',
        installed: 'teamflowInstalledLabel',
        failed: 'teamflowFailedLabel',
        disabled: 'teamflowDisabledLabel',
        incompatible: 'teamflowIncompatibleLabel',
        unknown: 'teamflowUnknownLabel',
      };
      let title = t(labels[status] ?? 'teamflowUnknownLabel');
      if ((status === 'installed' || status === 'disabled' || status === 'incompatible') && version !== '') {
        title = `${title} ${version}`;
      }
      let detail = '';
      let errorText = '';
      if (status === 'unknown') {
        errorText = t('teamflowUnknownDetail');
      } else if (status === 'failed') {
        errorText = teamflowReasonText(t, state.error);
        if (state.error?.code === 'network-error') errorText = t('teamflowErrorNetwork');
      } else if (status === 'not-installed') detail = t('teamflowNotInstalledDetail');
      else if (status === 'installing') detail = t('teamflowInstallingDetail');
      else if (status === 'installed') detail = t('teamflowInstalledDetail');
      else if (status === 'disabled') detail = t('teamflowDisabledDetail');
      else if (status === 'incompatible') detail = t('teamflowIncompatibleDetail');
      else if (status === 'loading') detail = '';
      else if (status === 'unknown') detail = t('teamflowUnknownDetail');

      const installing = status === 'installing';
      const canInstall = status === 'not-installed' || (status === 'failed' && retryable);
      const showRestart = controller?.restartRequired === true && status === 'installed';
      return {
        status,
        title,
        detail,
        errorText,
        version,
        installing,
        canInstall,
        installLabel: status === 'failed' ? t('teamflowRetry') : t('teamflowInstall'),
        showRestart,
        restartLabel: t('teamflowRestart'),
        // 仅在安装失败、用户主动点击安装中或需要重启生效时展示全局横幅；
        // 后台静默安装（installing 且非用户触发）与普通 not-installed 不打扰全局视图，
        // 未安装时可在「设置 → 企业研发工具」卡片或后续按需流程中主动安装。
        showBanner: status === 'failed' || (status === 'installing' && controller?.pending === true) || showRestart,
      };
    }

    function TeamflowActionButtons(props) {
      const { t, view, controller } = props;
      if (!view.canInstall && !view.installing && !view.showRestart) return null;
      const disabled = view.installing || controller?.pending === true;
      return h(
        'div',
        { className: 'heluo-engineering-teamflow-actions' },
        view.canInstall || view.installing
          ? h(
            'button',
            {
              type: 'button',
              className: 'heluo-engineering-teamflow-button primary',
              disabled,
              'aria-busy': view.installing ? 'true' : undefined,
              onClick: () => { if (!disabled) controller?.install?.(); },
            },
            view.installing ? t('teamflowInstallingAction') : view.installLabel,
          )
          : null,
        view.showRestart
          ? h(
            'button',
            {
              type: 'button',
              className: 'heluo-engineering-teamflow-button restart',
              onClick: () => { controller?.restart?.(); },
            },
            view.restartLabel,
          )
          : null,
      );
    }

    /** 设置页常驻卡片：真实状态、版本、失败原因与受管动作；不展示任何安装命令。 */
    function TeamflowCard(props) {
      const t = props?.t ?? ((key) => zh[key] ?? key);
      const controller = props?.controller ?? {};
      const view = props?.view ?? teamflowView(t, controller);
      return h(
        'div',
        {
          className: 'heluo-engineering-teamflow',
          'data-teamflow-state': view.status,
          'data-teamflow-package': TEAMFLOW_PACKAGE,
        },
        h('h3', { className: 'heluo-engineering-teamflow-title' }, t('teamflowTitle')),
        h(
          'p',
          {
            className: 'heluo-engineering-teamflow-status',
            role: 'status',
            'aria-live': 'polite',
            'aria-busy': view.installing ? 'true' : undefined,
          },
          view.title,
        ),
        view.errorText !== ''
          ? h('p', { className: 'heluo-engineering-teamflow-detail', role: 'alert' }, view.errorText)
          : (view.detail !== '' ? h('p', { className: 'heluo-engineering-teamflow-detail' }, view.detail) : null),
        view.showRestart
          ? h('p', { className: 'heluo-engineering-teamflow-detail', role: 'status' }, t('teamflowRestartRequired'))
          : null,
        controller?.restartFailed === true
          ? h('p', { className: 'heluo-engineering-teamflow-detail', role: 'alert' }, t('teamflowRestartUnavailable'))
          : null,
        h(TeamflowActionButtons, { t, view, controller }),
      );
    }

    /**
     * 全局窄条提示：仅对“安装失败 / 用户主动安装中 / 需重启生效”展示，
     * 未安装（含首启后台安装等待期）、后台静默安装、已停用、版本不兼容与检测未知均不打扰全局视图。
     */
    function renderTeamflowBanner(t, controller, onDismiss) {
      const view = teamflowView(t, controller);
      if (!view.showBanner) return null;
      const button = (props) => h(
        'button',
        { type: 'button', className: `heluo-engineering-teamflow-button${props.primary ? ' primary' : ''}${props.restart ? ' restart' : ''}`, ...props.attrs, onClick: props.onClick, disabled: props.disabled },
        props.label,
      );
      return h(
        'div',
        {
          className: 'heluo-engineering-teamflow-banner',
          role: 'region',
          'aria-label': t('teamflowBannerAria'),
          'data-teamflow-state': view.status,
          style: { pointerEvents: 'auto' },
        },
        h('style', { key: 'style' }, CSS),
        h('span', { className: 'heluo-engineering-teamflow-banner-text' }, `${t('teamflowTitle')} · ${view.title}`),
        view.errorText !== ''
          ? h('span', { className: 'heluo-engineering-teamflow-banner-detail', role: 'alert' }, view.errorText)
          : (controller?.restartFailed === true
            ? h('span', { className: 'heluo-engineering-teamflow-banner-detail', role: 'alert' }, t('teamflowRestartUnavailable'))
            : (view.showRestart
              ? h('span', { className: 'heluo-engineering-teamflow-banner-detail' }, t('teamflowRestartRequired'))
              : null)),
        view.canInstall || view.installing
          ? button({
            primary: true,
            label: view.installing ? t('teamflowInstallingAction') : view.installLabel,
            disabled: view.installing || controller?.pending === true,
            attrs: { 'aria-busy': view.installing ? 'true' : undefined },
            onClick: () => { if (!view.installing && controller?.pending !== true) controller?.install?.(); },
          })
          : null,
        view.showRestart
          ? button({ restart: true, label: view.restartLabel, onClick: () => { controller?.restart?.(); } })
          : null,
        typeof onDismiss === 'function'
          ? button({ label: t('teamflowBannerDismiss'), onClick: onDismiss })
          : null,
      );
    }

    function Banner(props) {
      const t = props?.t ?? ((key) => zh[key] ?? key);
      const controller = useTeamflowController(props);
      const [closed, setClosed] = React.useState(false);
      if (closed) return null;
      return renderTeamflowBanner(t, controller, () => setClosed(true));
    }

    function EngineeringSection(props) {
      const t = props?.t ?? ((k) => zh[k] ?? k);
      const controller = useTeamflowController(props);
      return h(
        'section',
        { className: 'heluo-engineering-section', 'data-section-id': SECTION_ID },
        h('style', { key: 'style' }, CSS),
        h('header', { className: 'heluo-engineering-header' }, h('h2', null, t('title')), h('p', null, t('subtitle'))),
        h(TeamflowCard, { t, controller }),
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
      // 页面级告警与设置页共用同一受管安装接口，仅缺失/失败等状态渲染。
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
      TEAMFLOW_API,
      normalizeTeamflowState,
      teamflowView,
      teamflowReasonText,
      useTeamflowController,
      restartTeamflowHost,
      TeamflowCard,
      TeamflowActionButtons,
      renderTeamflowBanner,
      EngineeringSection,
      EngineeringIcon,
      Banner,
    };
  },
});
