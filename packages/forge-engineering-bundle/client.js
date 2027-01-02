/**
 * @heluo/forge-engineering-bundle — 纯 UI 容器：设置分区「企业研发工具」（order: 30）。
 *
 * 定位与解耦原则（CORP-DSH-DESIGN-018 §3 / CORP-DSH-DESIGN-019 / CORP-DSH-ENG-003 P1）：
 *   1. 本文件只负责注册一级设置分区 `forge-engineering`（order: 30）、声明子槽位
 *      `heluo.engineering.tab`（供 `@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-gitee` 注册各自条目）
 *      以及该分区的 `settings.section.icon` 图标。
 *   2. 纯 UI 容器：不 import `src/*.mjs`，不持有业务状态，不读取任何凭据、密钥或环境变量。
 *      Teamflow 的安装与更新状态全部经宿主同源接口取得，页面不拼装安装命令。
 *   3. 顶部提供统一的「版本与更新」控制条（自动更新开关、检查更新、立即更新与重试），
 *      页首提供轻量「重新检测」入口联动子槽位刷新，每个工具仅保留单一状态胶囊。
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
    const RECHECK_EVENT = 'heluo:engineering:recheck';

    const TEAMFLOW_PACKAGE = 'dsh-plugin-teamflow';
    const TEAMFLOW_API = '/api/forge-engineering/teamflow';
    const RUNTIME_DEPS_API = '/api/forge-enterprise/runtime-deps';
    const IAM_CLI_API = '/api/forge-engineering/iam-cli';
    const IAM_CLI_STATES = new Set(['available', 'missing']);

    const CSS = `
.heluo-engineering-section{box-sizing:border-box;width:100%;max-width:720px;padding:0 0 24px;display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-14);container-type:inline-size}
.heluo-engineering-header{margin:0;display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.heluo-engineering-header-main{min-width:0;flex:1 1 auto}
.heluo-engineering-header h2{margin:0;font:var(--dsw-font-m-18);font-weight:600;color:var(--dsw-alias-label-primary)}
.heluo-engineering-header p{margin:6px 0 0;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12)}
.heluo-engineering-recheck{appearance:none;flex:0 0 auto;display:inline-flex;align-items:center;gap:6px;min-height:26px;padding:0 10px;border-radius:var(--dsw-radius-md,8px);border:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);font-weight:500;cursor:pointer;transition:background-color 100ms var(--ds-ease-in-out),color 100ms var(--ds-ease-in-out)}
.heluo-engineering-recheck:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-button-floating-hover)}
.heluo-engineering-recheck:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.heluo-engineering-recheck:disabled{opacity:0.6;cursor:not-allowed}
.heluo-engineering-update-bar{box-sizing:border-box;display:flex;flex-direction:column;gap:10px;padding:12px 16px;border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2));border:0.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l4))}
.heluo-engineering-update-bar[data-update-state="update-available"]{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 45%,transparent)}
.heluo-engineering-update-bar[data-update-state="error"]{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent)}
.heluo-engineering-update-row{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px}
.heluo-engineering-update-info{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 200px}
.heluo-engineering-update-title-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.heluo-engineering-update-title{margin:0;font:var(--dsw-font-s-14);font-weight:600;color:var(--dsw-alias-label-primary)}
.heluo-engineering-update-pill{display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;font:var(--dsw-font-xxs-12);font-weight:500;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.heluo-engineering-update-pill[data-tone="ok"]{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);color:var(--dsw-alias-state-success-primary)}
.heluo-engineering-update-pill[data-tone="accent"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 14%,transparent);color:var(--dsw-alias-state-business-primary)}
.heluo-engineering-update-pill[data-tone="error"]{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-state-error-primary)}
.heluo-engineering-update-sub{margin:0;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);line-height:1.5}
.heluo-engineering-update-controls{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.heluo-engineering-switch-label{display:inline-flex;align-items:center;gap:6px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-label-secondary);cursor:pointer;user-select:none}
.heluo-engineering-switch{position:relative;appearance:none;width:32px;height:18px;padding:0;border:0.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-2);cursor:pointer;transition:background-color 160ms var(--ds-ease-in-out),border-color 160ms var(--ds-ease-in-out)}
.heluo-engineering-switch[aria-checked="true"]{background:var(--dsw-alias-button-primary-fill);border-color:var(--dsw-alias-button-primary-fill)}
.heluo-engineering-switch-thumb{position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:999px;background:var(--dsw-alias-label-primary-foreground);transition:transform 160ms var(--ds-ease-in-out)}
.heluo-engineering-switch[aria-checked="true"] .heluo-engineering-switch-thumb{transform:translateX(14px)}
.heluo-engineering-switch:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.heluo-engineering-switch:disabled{opacity:0.6;cursor:not-allowed}
.heluo-engineering-progress{width:100%;height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.heluo-engineering-progress-fill{height:100%;width:60%;border-radius:999px;background:var(--dsw-alias-state-business-primary)}
.heluo-engineering-update-error{display:flex;flex-direction:column;gap:4px;font:var(--dsw-font-xxs-12);color:var(--dsw-alias-state-error-primary)}
.heluo-engineering-update-error details{color:var(--dsw-alias-label-secondary)}
.heluo-engineering-update-error summary{cursor:pointer;user-select:none}
.heluo-engineering-slot{display:flex;flex-direction:column;gap:14px;min-width:0}
.heluo-engineering-empty{margin:0;padding:16px;border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);border:0.5px solid var(--dsw-alias-settings-card-stroke);color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12)}
.heluo-engineering-teamflow{box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:14px 16px;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2));border:0.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l4))}
.heluo-engineering-teamflow[data-teamflow-state="failed"]{border-color:var(--dsw-alias-state-error-primary)}
.heluo-engineering-teamflow[data-teamflow-state="incompatible"]{border-color:var(--dsw-alias-state-warn-primary)}
.heluo-engineering-teamflow-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
.heluo-engineering-teamflow-title{margin:0;font:var(--dsw-font-s-14);font-weight:600;color:var(--dsw-alias-label-primary)}
.heluo-engineering-teamflow-status{display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;margin:0;padding:2px 9px;border-radius:999px;font:var(--dsw-font-xxs-12);line-height:1.5;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-weight:500}
.heluo-engineering-teamflow[data-teamflow-state="installed"] .heluo-engineering-teamflow-status{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);color:var(--dsw-alias-state-success-primary)}
.heluo-engineering-teamflow[data-teamflow-state="failed"] .heluo-engineering-teamflow-status{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-state-error-primary)}
.heluo-engineering-teamflow[data-teamflow-state="incompatible"] .heluo-engineering-teamflow-status,.heluo-engineering-teamflow[data-teamflow-state="not-installed"] .heluo-engineering-teamflow-status{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent);color:var(--dsw-alias-state-warn-primary)}
.heluo-engineering-teamflow-detail{margin:0;font:var(--dsw-font-xxs-12);line-height:1.6;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.heluo-engineering-iam[data-iam-state="available"] .heluo-engineering-teamflow-status{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 14%,transparent);color:var(--dsw-alias-state-success-primary)}
.heluo-engineering-iam:not([data-iam-state="available"]):not([data-iam-state="loading"]) .heluo-engineering-teamflow-status{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 14%,transparent);color:var(--dsw-alias-state-warn-primary)}
.heluo-engineering-teamflow-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:2px}
.heluo-engineering-teamflow-button{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:var(--dsw-font-xxs-12);font-weight:500;padding:0 12px;cursor:pointer;transition:background-color 100ms var(--ds-ease-in-out),border-color 100ms var(--ds-ease-in-out)}
.heluo-engineering-teamflow-button:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover)}
.heluo-engineering-teamflow-button.primary{border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font-weight:600}
.heluo-engineering-teamflow-button.primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.heluo-engineering-teamflow-button.restart{border-color:var(--dsw-alias-state-warn-primary)}
.heluo-engineering-teamflow-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.heluo-engineering-teamflow-button:disabled{opacity:0.6;cursor:not-allowed}
.heluo-engineering-teamflow-banner{position:fixed;top:auto;bottom:56px;right:16px;left:auto;transform:none;z-index:20;pointer-events:auto;display:flex;align-items:center;justify-content:flex-start;flex-wrap:wrap;gap:8px;box-sizing:border-box;width:max-content;max-width:min(440px,calc(100vw - 32px));padding:8px 14px;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);font:var(--dsw-font-xs-13,13px/1.5 sans-serif)}
.heluo-engineering-teamflow-banner[data-teamflow-state="failed"]{border-color:var(--dsw-alias-state-error-primary)}
.heluo-engineering-teamflow-banner[data-teamflow-state="installing"]{border-color:var(--dsw-alias-state-business-primary)}
.heluo-engineering-teamflow-banner-text{font-weight:500}
.heluo-engineering-teamflow-banner-detail{color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12);overflow-wrap:anywhere}
@media (prefers-reduced-motion:reduce){.heluo-engineering-recheck,.heluo-engineering-switch,.heluo-engineering-switch-thumb,.heluo-engineering-teamflow-button{transition:none}}
`;

    const zh = {
      nav: '企业研发工具',
      title: '企业研发工具',
      subtitle: '自动管理本机研发套件与访问凭据，通常无需手动配置。',
      recheck: '重新检测',
      rechecking: '检测中…',
      updateBarTitle: '版本与更新',
      updateUpToDate: '已是最新版本',
      updateChecking: '正在检查更新…',
      updateAvailable: '发现新版本',
      updateUpdating: '正在更新…',
      updateError: '检查更新失败',
      updateAutoLabel: '自动更新',
      updateAutoOnHint: '发现兼容新版本时自动保持最新',
      updateAutoOffHint: '已关闭自动更新，可随时手动检查',
      updateCheckAction: '检查更新',
      updateCheckingAction: '检查中…',
      updateNowAction: '立即更新',
      updateUpdatingAction: '更新中…',
      updateRetryAction: '重试',
      updateErrorDetailToggle: '查看失败原因',
      updateLastChecked: '上次检查',
      updateRestartHint: '新版本已安装，重启后生效。',
      updateDepsPendingHint: '以下研发工具可安装或更新：',
      updateDepsListSep: '、',
      updateDepsInstallFailed: '研发工具更新失败',
      empty: '当前未启用任何研发扩展工具，可在插件市场启用后使用。',
      teamflowTitle: 'Teamflow',
      teamflowInstalledLabel: '已就绪',
      teamflowNotInstalledLabel: '未安装',
      teamflowInstallingLabel: '正在安装…',
      teamflowFailedLabel: '安装失败',
      teamflowDisabledLabel: '已停用',
      teamflowIncompatibleLabel: '版本不兼容',
      teamflowUnknownLabel: '无法确认',
      teamflowLoadingLabel: '检测中…',
      teamflowResolvedLabel: '已解析版本',
      teamflowInstall: '安装 Teamflow',
      teamflowRetry: '重试安装',
      teamflowInstallingAction: '正在安装…',
      teamflowRestartRequired: 'Teamflow 已安装。重新加载宿主后生效，请点击一键重启。',
      teamflowRestart: '一键重启',
      teamflowRestartUnavailable: '当前页面无法直接重启宿主，请在桌面应用中打开本页后重试。',
      teamflowInstalledDetail: '已启用，Issue 交付流程可直接使用。',
      teamflowNotInstalledDetail: 'Issue 交付流程需要 Teamflow，点击即可自动安装。',
      teamflowInstallingDetail: '正在自动下载并完成校验，请稍候。',
      teamflowDisabledDetail: '你已停用该组件，如需使用请先在插件管理中启用。',
      teamflowIncompatibleDetail: '当前版本不在兼容范围内，请按团队指引处理。',
      teamflowUnknownDetail: '暂无法确认安装状态，可点击上方「重新检测」重试。',
      teamflowErrorRegistry: '无法从软件源取得 Teamflow',
      teamflowErrorNoVersion: '软件源中暂无兼容的 Teamflow 版本',
      teamflowErrorInvalid: 'Teamflow 软件包校验未通过',
      teamflowErrorUnavailable: '安装服务暂不可用',
      teamflowErrorInstall: 'Teamflow 安装或核验失败',
      teamflowErrorUnsupported: '当前平台不支持此 Teamflow 版本',
      teamflowErrorExisting: '检测到已有安装目录，请在插件管理中检查处理',
      teamflowErrorGeneric: 'Teamflow 安装失败',
      teamflowErrorNetwork: '无法连接到本地安装服务',
      teamflowBannerAria: 'Teamflow 安装状态',
      teamflowBannerDismiss: '暂时关闭',
      iamTitle: 'IAM 工具',
      'iam.state.loading': '检测中…',
      'iam.state.available': '可用',
      'iam.state.missing': '缺失',
      'iam.state.error': '状态不可用',
      'iam.state.unknown': '状态未知',
      iamVersion: '版本',
      iamSource: '来源',
      'iam.source.runtimeDeps': '运行期依赖托管',
      iamEntry: '位置',
      'iam.fix.missing': '运行期依赖尚未就绪；请点击上方「检查更新」，发现可安装项后点击「立即更新」。',
    };

    const en = {
      nav: 'Enterprise Engineering',
      title: 'Enterprise Engineering Tools',
      subtitle: 'Automatically manages local engineering tools and access credentials with minimal setup.',
      recheck: 'Recheck',
      rechecking: 'Checking…',
      updateBarTitle: 'Version & Updates',
      updateUpToDate: 'Up to date',
      updateChecking: 'Checking for updates…',
      updateAvailable: 'Update available',
      updateUpdating: 'Updating…',
      updateError: 'Update check failed',
      updateAutoLabel: 'Auto-update',
      updateAutoOnHint: 'Automatically keeps compatible versions up to date',
      updateAutoOffHint: 'Auto-update is off; check manually anytime',
      updateCheckAction: 'Check for updates',
      updateCheckingAction: 'Checking…',
      updateNowAction: 'Update now',
      updateUpdatingAction: 'Updating…',
      updateRetryAction: 'Retry',
      updateErrorDetailToggle: 'View error details',
      updateLastChecked: 'Last checked',
      updateRestartHint: 'New version installed. Restart to apply.',
      updateDepsPendingHint: 'Engineering tools ready to install or update: ',
      updateDepsListSep: ', ',
      updateDepsInstallFailed: 'Engineering tool update failed',
      empty: 'No engineering extensions are currently active. Enable DevOps or Gitee modules in Plugin Manager to configure them.',
      teamflowTitle: 'Teamflow',
      teamflowInstalledLabel: 'Ready',
      teamflowNotInstalledLabel: 'Not installed',
      teamflowInstallingLabel: 'Installing…',
      teamflowFailedLabel: 'Install failed',
      teamflowDisabledLabel: 'Disabled',
      teamflowIncompatibleLabel: 'Incompatible',
      teamflowUnknownLabel: 'Unavailable',
      teamflowLoadingLabel: 'Checking…',
      teamflowResolvedLabel: 'Resolved version',
      teamflowInstall: 'Install Teamflow',
      teamflowRetry: 'Retry installation',
      teamflowInstallingAction: 'Installing…',
      teamflowRestartRequired: 'Teamflow is installed. Restart the host to activate it. Click to restart.',
      teamflowRestart: 'Restart now',
      teamflowRestartUnavailable: 'This page cannot restart the host directly. Reopen it in the desktop app and try again.',
      teamflowInstalledDetail: 'Enabled and ready for the Issue delivery flow.',
      teamflowNotInstalledDetail: 'Required for the Issue delivery flow. Click to install automatically.',
      teamflowInstallingDetail: 'Downloading and verifying a compatible version. Please wait.',
      teamflowDisabledDetail: 'You disabled this component. Enable it in Plugin Manager when needed.',
      teamflowIncompatibleDetail: 'The installed version is outside the compatible range. Follow your team guidance to resolve it.',
      teamflowUnknownDetail: 'Status cannot be confirmed right now. Click Recheck to try again.',
      teamflowErrorRegistry: 'Teamflow could not be obtained from the software source',
      teamflowErrorNoVersion: 'No compatible Teamflow version is available',
      teamflowErrorInvalid: 'Teamflow package verification failed',
      teamflowErrorUnavailable: 'The installation service is unavailable',
      teamflowErrorInstall: 'Teamflow installation or verification failed',
      teamflowErrorUnsupported: 'This platform does not support this Teamflow version',
      teamflowErrorExisting: 'An existing installation directory was found. Check it in Plugin Manager.',
      teamflowErrorGeneric: 'Teamflow installation failed',
      teamflowErrorNetwork: 'Cannot reach the local installation service',
      teamflowBannerAria: 'Teamflow installation status',
      teamflowBannerDismiss: 'Dismiss for now',
      iamTitle: 'IAM tools',
      'iam.state.loading': 'Checking…',
      'iam.state.available': 'Available',
      'iam.state.missing': 'Missing',
      'iam.state.error': 'Status unavailable',
      'iam.state.unknown': 'Unknown',
      iamVersion: 'Version',
      iamSource: 'Source',
      'iam.source.runtimeDeps': 'Managed runtime deps',
      iamEntry: 'Location',
      'iam.fix.missing': 'Managed runtime dependency is not ready yet. Click Check for updates above, then click Update now.',
    };

    /** 通知所有子槽位工具同步重新检测本机状态。 */
    function dispatchEngineeringRecheck() {
      try {
        if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return false;
        const event = typeof CustomEvent === 'function'
          ? new CustomEvent(RECHECK_EVENT)
          : { type: RECHECK_EVENT };
        window.dispatchEvent(event);
        return true;
      } catch {
        return false;
      }
    }

    /** The child slot renders through the component props face; no enumeration exists. */
    function renderTabArea(props, t) {
      const renderSlot = props?.renderSlot;
      const empty = h('p', { className: 'heluo-engineering-empty' }, t('empty'));
      if (typeof renderSlot !== 'function') return empty;
      return renderSlot(ENGINEERING_TAB_SLOT, {}, { fallback: empty });
    }

    // ---------------------------------------------------------------------
    // Teamflow 宿主状态、受管安装与统一更新控制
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

    /** 同源请求宿主安装与更新接口；仅使用固定路径，不发送任意包名。 */
    async function teamflowRequest(method, subpath = '', bodyPayload = undefined) {
      try {
        if (typeof fetch !== 'function') {
          return { status: 'unknown', error: { code: 'status-unavailable', retryable: true } };
        }
        const url = subpath ? `${TEAMFLOW_API}/${subpath}` : TEAMFLOW_API;
        const hasBody = method === 'POST';
        const response = await fetch(url, {
          method,
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            accept: 'application/json',
            ...(hasBody ? { 'content-type': 'application/json' } : {}),
          },
          ...(hasBody ? { body: JSON.stringify(bodyPayload ?? {}) } : {}),
        });
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        const normalized = normalizeTeamflowState(payload);
        if (normalized !== null) return normalized;
        if (payload && typeof payload === 'object' && subpath !== '') return payload;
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
          status: method === 'POST' && subpath === '' ? 'failed' : 'unknown',
          ok: false,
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
     * 页面级共享状态：让全局横幅（Banner）、版本更新条（UpdateBar）与设置页卡片（TeamflowCard）
     * 使用同一份状态；单测传入自定义 request 时仍隔离。
     */
    const sharedTeamflow = {
      state: { status: 'loading', autoUpdate: true, updateAvailable: false },
      pending: false,
      updatePhase: 'idle', // 'idle' | 'up-to-date' | 'checking' | 'update-available' | 'updating' | 'error'
      updateError: null,
      autoUpdateBusy: false,
      restartRequired: false,
      restartFailed: false,
      listeners: new Set(),
    };

    function updateSharedTeamflow(patch) {
      Object.assign(sharedTeamflow, patch);
      for (const listener of sharedTeamflow.listeners) listener();
    }

    function deriveUpdatePhase(state, currentPhase = 'idle') {
      if (currentPhase === 'checking' || currentPhase === 'updating' || currentPhase === 'error') return currentPhase;
      if (state?.status !== 'installed') return 'idle';
      if (state?.updateAvailable === true) return 'update-available';
      return 'up-to-date';
    }

    /**
     * 控制器 hook：GET 读取状态，POST 安装/重试/检查更新/立即更新/自动更新开关。
     */
    function useTeamflowController(options = {}) {
      const customRequest = typeof options.request === 'function';
      const request = customRequest ? options.request : teamflowRequest;
      const [local, setLocal] = React.useState(() => (customRequest ? {
        state: { status: 'loading', autoUpdate: true, updateAvailable: false },
        pending: false,
        updatePhase: 'idle',
        updateError: null,
        autoUpdateBusy: false,
        restartRequired: false,
        restartFailed: false,
      } : {
        state: sharedTeamflow.state,
        pending: sharedTeamflow.pending,
        updatePhase: sharedTeamflow.updatePhase,
        updateError: sharedTeamflow.updateError,
        autoUpdateBusy: sharedTeamflow.autoUpdateBusy,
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
            updatePhase: sharedTeamflow.updatePhase,
            updateError: sharedTeamflow.updateError,
            autoUpdateBusy: sharedTeamflow.autoUpdateBusy,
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
            updatePhase: deriveUpdatePhase(stateResult, prev.updatePhase === 'error' ? 'idle' : prev.updatePhase),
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
            autoUpdate: current?.state?.autoUpdate !== false,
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
            updatePhase: deriveUpdatePhase(next, 'idle'),
            updateError: null,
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
            updatePhase: 'idle',
          });
        });
      };

      const checkUpdate = () => {
        const snapshot = customRequest ? local : sharedTeamflow;
        if (snapshot.updatePhase === 'checking' || snapshot.updatePhase === 'updating' || snapshot.pending) {
          return Promise.resolve();
        }
        applyPatch({ updatePhase: 'checking', updateError: null });
        return Promise.resolve(request('POST', 'check-update')).then((result) => {
          if (result && result.ok === true) {
            const nextState = normalizeTeamflowState(result) ?? snapshot.state;
            applyPatch({
              state: {
                ...nextState,
                latestVersion: result.latestVersion ?? nextState.latestVersion,
                updateAvailable: result.updateAvailable === true,
                lastCheckedAt: result.lastCheckedAt ?? nextState.lastCheckedAt,
              },
              updatePhase: result.updateAvailable === true
                ? 'update-available'
                : (nextState.status === 'installed' ? 'up-to-date' : 'idle'),
              updateError: null,
            });
            return result;
          }
          applyPatch({
            updatePhase: 'error',
            updateError: result?.error ?? { code: 'registry-unavailable', retryable: true },
          });
          return result;
        }, (error) => {
          applyPatch({
            updatePhase: 'error',
            updateError: { code: 'network-error', detail: String(error?.message ?? '').slice(0, 160), retryable: true },
          });
        });
      };

      const runUpdate = () => {
        const snapshot = customRequest ? local : sharedTeamflow;
        if (snapshot.updatePhase === 'updating' || snapshot.pending) return Promise.resolve();
        applyPatch({ updatePhase: 'updating', updateError: null, restartFailed: false });
        return Promise.resolve(request('POST', 'update')).then((result) => {
          if (result && result.ok === true) {
            const nextState = normalizeTeamflowState(result) ?? snapshot.state;
            applyPatch({
              state: {
                ...nextState,
                updateAvailable: false,
                latestVersion: result.latestVersion ?? nextState.installedVersion,
                lastCheckedAt: result.lastCheckedAt ?? nextState.lastCheckedAt,
              },
              updatePhase: nextState.status === 'installed' ? 'up-to-date' : 'idle',
              updateError: null,
              restartRequired: result.restartRequired === true,
              restartFailed: false,
            });
            return result;
          }
          applyPatch({
            updatePhase: 'error',
            updateError: result?.error ?? { code: 'install-failed', retryable: true },
          });
          return result;
        }, (error) => {
          applyPatch({
            updatePhase: 'error',
            updateError: { code: 'network-error', detail: String(error?.message ?? '').slice(0, 160), retryable: true },
          });
        });
      };

      const toggleAutoUpdate = (nextEnabled) => {
        const snapshot = customRequest ? local : sharedTeamflow;
        if (snapshot.autoUpdateBusy) return Promise.resolve();
        const enabled = typeof nextEnabled === 'boolean' ? nextEnabled : snapshot.state?.autoUpdate === false;
        applyPatch((prev) => ({
          autoUpdateBusy: true,
          state: { ...prev.state, autoUpdate: enabled },
        }));
        return Promise.resolve(request('POST', 'auto-update', { enabled })).then((result) => {
          applyPatch((prev) => ({
            autoUpdateBusy: false,
            state: {
              ...prev.state,
              autoUpdate: typeof result?.autoUpdate === 'boolean' ? result.autoUpdate : enabled,
            },
          }));
          return result;
        }, () => {
          applyPatch((prev) => ({
            autoUpdateBusy: false,
            state: { ...prev.state, autoUpdate: !enabled },
          }));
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
        updatePhase: local.updatePhase,
        updateError: local.updateError,
        autoUpdate: local.state?.autoUpdate !== false,
        autoUpdateBusy: local.autoUpdateBusy,
        restartRequired: local.restartRequired,
        restartFailed: local.restartFailed,
        install,
        checkUpdate,
        runUpdate,
        toggleAutoUpdate,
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

    /** 同源请求 runtime-deps 接口（支持刷新、手动检查更新与全局自动更新开关）。 */
    async function runtimeDepsRequest(method, subpath = '', bodyPayload = undefined) {
      try {
        if (typeof fetch !== 'function') return { ok: false };
        const url = subpath
          ? (subpath.startsWith('?') ? `${RUNTIME_DEPS_API}${subpath}` : `${RUNTIME_DEPS_API}/${subpath}`)
          : RUNTIME_DEPS_API;
        const hasBody = method === 'POST';
        const response = await fetch(url, {
          method,
          credentials: 'same-origin',
          cache: 'no-store',
          headers: {
            accept: 'application/json',
            ...(hasBody ? { 'content-type': 'application/json' } : {}),
          },
          ...(hasBody ? { body: JSON.stringify(bodyPayload ?? {}) } : {}),
        });
        if (!response || typeof response.json !== 'function') return { ok: false };
        return await response.json();
      } catch {
        return { ok: false };
      }
    }

    function prunePendingUpdates(pending, items) {
      if (!Array.isArray(pending) || pending.length === 0) return [];
      if (!Array.isArray(items) || items.length === 0) return pending;
      const byId = new Map(items.filter((item) => item && typeof item.id === 'string').map((item) => [item.id, item]));
      return pending.filter((entry) => {
        if (!entry || typeof entry.id !== 'string') return false;
        const item = byId.get(entry.id);
        if (!item || item.ready !== true) return true;
        if (entry.status === 'missing') return false;
        if (typeof entry.latestVersion === 'string' && entry.latestVersion !== '' && item.version === entry.latestVersion) {
          return false;
        }
        return true;
      });
    }

    /** runtime-deps 控制器：联动顶部检查更新（先提示再确认下载）、自动更新开关与页首重新检测。 */
    function useRuntimeDepsController(options = {}) {
      const request = typeof options.request === 'function' ? options.request : runtimeDepsRequest;
      const [state, setState] = React.useState({
        loading: false,
        checking: false,
        updating: false,
        autoUpdateBusy: false,
        updateError: null,
        items: [],
        pendingUpdates: [],
      });
      const pendingRef = typeof React.useRef === 'function' ? React.useRef([]) : { current: [] };

      const refresh = (forceRefresh = false) => {
        setState((prev) => ({ ...prev, loading: true }));
        return Promise.resolve(request('GET', forceRefresh ? '?refresh=1' : '')).then((result) => {
          const nextItems = Array.isArray(result?.items) ? result.items : null;
          if (nextItems) {
            pendingRef.current = prunePendingUpdates(pendingRef.current, nextItems);
          }
          setState((prev) => ({
            ...prev,
            loading: false,
            items: nextItems ?? prev.items,
            pendingUpdates: nextItems ? pendingRef.current : prev.pendingUpdates,
            ...(nextItems && pendingRef.current.length === 0 ? { updateError: null } : {}),
          }));
          return result;
        }, () => {
          setState((prev) => ({ ...prev, loading: false }));
          return { ok: false };
        });
      };

      const checkUpdates = () => {
        setState((prev) => ({ ...prev, checking: true, updateError: null }));
        return Promise.resolve(request('POST', 'check', { forceCheck: true, autoEnqueue: false, priority: 'high' })).then((result) => {
          const pendingUpdates = Array.isArray(result?.results)
            ? result.results.filter((entry) => entry && (entry.status === 'update-available' || entry.status === 'missing'))
            : [];
          pendingRef.current = pendingUpdates;
          setState((prev) => ({
            ...prev,
            checking: false,
            updateError: null,
            items: Array.isArray(result?.items) ? result.items : prev.items,
            pendingUpdates,
          }));
          dispatchEngineeringRecheck();
          return result;
        }, () => {
          setState((prev) => ({ ...prev, checking: false }));
          return { ok: false };
        });
      };

      const applyUpdates = async () => {
        const targets = pendingRef.current;
        if (!Array.isArray(targets) || targets.length === 0) return { ok: true, error: null, results: [] };
        setState((prev) => ({ ...prev, updating: true, updateError: null }));
        const remaining = [];
        const failureDetails = [];
        let latestItems = null;
        const outcomes = [];
        try {
          for (const entry of targets) {
            let outcome;
            try {
              outcome = await Promise.resolve(request('POST', `${encodeURIComponent(entry.id)}/install`));
            } catch (error) {
              outcome = { ok: false, reason: 'network-error', message: typeof error?.message === 'string' ? error.message : 'network-error' };
            }
            outcomes.push(outcome);
            if (Array.isArray(outcome?.items)) latestItems = outcome.items;
            if (!outcome || outcome.ok !== true) {
              remaining.push(entry);
              const detail = typeof outcome?.message === 'string' && outcome.message !== ''
                ? outcome.message
                : (typeof outcome?.reason === 'string' && outcome.reason !== '' ? outcome.reason : 'install-failed');
              failureDetails.push(`${entry.id}: ${detail}`);
            }
          }
        } finally {
          const errorSummary = failureDetails.length > 0 ? failureDetails.join('; ') : null;
          pendingRef.current = remaining;
          setState((prev) => ({
            ...prev,
            updating: false,
            updateError: errorSummary,
            items: latestItems ?? prev.items,
            pendingUpdates: remaining,
          }));
          dispatchEngineeringRecheck();
        }
        const errorSummary = failureDetails.length > 0 ? failureDetails.join('; ') : null;
        return { ok: remaining.length === 0, error: errorSummary, results: outcomes };
      };

      const setAutoUpdate = (enabled) => {
        if (typeof enabled !== 'boolean') return Promise.resolve();
        setState((prev) => ({ ...prev, autoUpdateBusy: true }));
        return Promise.resolve(request('POST', 'auto-update', { enabled })).then((result) => {
          setState((prev) => ({
            ...prev,
            autoUpdateBusy: false,
            items: Array.isArray(result?.items) ? result.items : prev.items,
          }));
          return result;
        }, () => {
          setState((prev) => ({ ...prev, autoUpdateBusy: false }));
          return { ok: false };
        });
      };

      return {
        loading: state.loading,
        checking: state.checking,
        updating: state.updating,
        autoUpdateBusy: state.autoUpdateBusy,
        updateError: state.updateError,
        items: state.items,
        pendingUpdates: state.pendingUpdates,
        refresh,
        checkUpdates,
        applyUpdates,
        setAutoUpdate,
      };
    }

    function formatPendingDeps(pendingUpdates, separator = '、') {
      if (!Array.isArray(pendingUpdates) || pendingUpdates.length === 0) return '';
      return pendingUpdates
        .map((entry) => (typeof entry?.latestVersion === 'string' && entry.latestVersion !== ''
          ? `${entry.id} (v${entry.latestVersion})`
          : String(entry?.id ?? '')))
        .filter((text) => text !== '')
        .join(separator);
    }

    /** 顶部统一「版本与更新」条展示模型（完整覆盖 5 种更新状态与 runtime-deps 联动）。 */
    function updateBarView(t, controller, runtimeDeps) {
      const state = normalizeTeamflowState(controller?.state) ?? { status: 'unknown' };
      const rawPhase = typeof controller?.updatePhase === 'string'
        ? controller.updatePhase
        : (state.status !== 'installed' ? 'idle' : (state.updateAvailable === true ? 'update-available' : 'up-to-date'));
      const pendingDeps = Array.isArray(runtimeDeps?.pendingUpdates) ? runtimeDeps.pendingUpdates : [];
      const hasDepsUpdates = pendingDeps.length > 0;
      const teamflowHasUpdate = state.updateAvailable === true || rawPhase === 'update-available';
      const teamflowUpdating = rawPhase === 'updating';
      const depsError = typeof runtimeDeps?.updateError === 'string' && runtimeDeps.updateError !== ''
        ? runtimeDeps.updateError
        : '';
      const phase = runtimeDeps?.updating === true
        ? 'updating'
        : (runtimeDeps?.checking === true && !teamflowUpdating
          ? 'checking'
          : (depsError !== '' && !teamflowUpdating && rawPhase !== 'error'
            ? 'error'
            : (hasDepsUpdates && !teamflowUpdating && rawPhase !== 'error' ? 'update-available' : rawPhase)));
      const autoUpdate = controller?.autoUpdate !== undefined
        ? controller.autoUpdate !== false
        : state.autoUpdate !== false;
      const latestVersion = typeof state.latestVersion === 'string' ? state.latestVersion : '';
      const installedVersion = typeof state.installedVersion === 'string' ? state.installedVersion : '';
      const lastCheckedAt = typeof state.lastCheckedAt === 'string' ? state.lastCheckedAt : '';
      const showRestart = controller?.restartRequired === true && state.status === 'installed';
      let pillText = t('updateUpToDate');
      let pillTone = 'ok';
      if (phase === 'checking') {
        pillText = t('updateChecking');
        pillTone = 'neutral';
      } else if (phase === 'update-available') {
        pillText = teamflowHasUpdate && latestVersion !== '' ? `${t('updateAvailable')} v${latestVersion}` : t('updateAvailable');
        pillTone = 'accent';
      } else if (phase === 'updating') {
        pillText = teamflowUpdating && latestVersion !== '' ? `${t('updateUpdating')} v${latestVersion}` : t('updateUpdating');
        pillTone = 'accent';
      } else if (phase === 'error') {
        pillText = rawPhase === 'error' ? t('updateError') : t('updateDepsInstallFailed');
        pillTone = 'error';
      } else if (state.status !== 'installed') {
        const nonInstalledLabels = {
          loading: 'teamflowLoadingLabel',
          'not-installed': 'teamflowNotInstalledLabel',
          installing: 'teamflowInstallingLabel',
          failed: 'teamflowFailedLabel',
          disabled: 'teamflowDisabledLabel',
          incompatible: 'teamflowIncompatibleLabel',
          unknown: 'teamflowUnknownLabel',
        };
        pillText = t(nonInstalledLabels[state.status] ?? 'teamflowUnknownLabel');
        pillTone = state.status === 'failed' || state.status === 'incompatible'
          ? 'error'
          : (state.status === 'installing' ? 'accent' : 'neutral');
      }
      let errorText = '';
      if (phase === 'error') {
        const parts = [];
        if (rawPhase === 'error') parts.push(teamflowReasonText(t, controller?.updateError));
        if (depsError !== '') parts.push(depsError);
        errorText = parts.join('; ');
      }
      const rawSep = t('updateDepsListSep');
      const listSep = typeof rawSep === 'string' && rawSep !== '' && rawSep !== 'updateDepsListSep' ? rawSep : '、';
      const pendingDepsText = formatPendingDeps(pendingDeps, listSep);
      const subText = showRestart
        ? t('updateRestartHint')
        : (phase === 'update-available' && pendingDepsText !== ''
          ? `${t('updateDepsPendingHint')}${pendingDepsText}`
          : (autoUpdate ? t('updateAutoOnHint') : t('updateAutoOffHint')));
      return {
        phase,
        autoUpdate,
        latestVersion,
        installedVersion,
        lastCheckedAt,
        pillText,
        pillTone,
        subText,
        errorText,
        showRestart,
        busy: phase === 'checking' || phase === 'updating' || controller?.pending === true || runtimeDeps?.checking === true || runtimeDeps?.updating === true,
      };
    }

    /** 顶部统一「版本与更新」控制条组件（联动 Teamflow 与 runtime-deps）。 */
    function UpdateBar(props) {
      const t = props?.t ?? ((key) => zh[key] ?? key);
      const controller = props?.controller ?? {};
      const runtimeDeps = props?.runtimeDeps ?? null;
      const view = props?.view ?? updateBarView(t, controller, runtimeDeps);
      const triggerCheckAll = () => {
        controller?.checkUpdate?.();
        runtimeDeps?.checkUpdates?.();
      };
      const triggerToggleAutoUpdate = (nextEnabled) => {
        controller?.toggleAutoUpdate?.(nextEnabled);
        runtimeDeps?.setAutoUpdate?.(nextEnabled);
      };
      let actionButton = null;
      if (view.showRestart) {
        actionButton = h(
          'button',
          {
            type: 'button',
            className: 'heluo-engineering-teamflow-button restart',
            onClick: () => { controller?.restart?.(); },
          },
          t('teamflowRestart'),
        );
      } else if (view.phase === 'update-available') {
        actionButton = h(
          'button',
          {
            type: 'button',
            className: 'heluo-engineering-teamflow-button primary',
            disabled: view.busy,
            onClick: () => {
              if (controller?.state?.updateAvailable === true || controller?.updatePhase === 'update-available') {
                controller?.runUpdate?.();
              }
              if (typeof runtimeDeps?.applyUpdates === 'function') {
                runtimeDeps.applyUpdates();
              } else {
                runtimeDeps?.checkUpdates?.();
              }
            },
          },
          t('updateNowAction'),
        );
      } else if (view.phase === 'updating') {
        actionButton = h(
          'button',
          {
            type: 'button',
            className: 'heluo-engineering-teamflow-button primary',
            disabled: true,
            'aria-busy': 'true',
          },
          t('updateUpdatingAction'),
        );
      } else if (view.phase === 'error') {
        actionButton = h(
          'button',
          {
            type: 'button',
            className: 'heluo-engineering-teamflow-button',
            onClick: () => {
              const retryTeamflow = controller?.state?.updateAvailable === true;
              const retryDeps = Array.isArray(runtimeDeps?.pendingUpdates) && runtimeDeps.pendingUpdates.length > 0
                && typeof runtimeDeps?.applyUpdates === 'function';
              if (retryTeamflow) controller?.runUpdate?.();
              if (retryDeps) runtimeDeps.applyUpdates();
              if (!retryTeamflow && !retryDeps) triggerCheckAll();
            },
          },
          t('updateRetryAction'),
        );
      } else {
        actionButton = h(
          'button',
          {
            type: 'button',
            className: 'heluo-engineering-teamflow-button',
            disabled: view.busy,
            'aria-busy': view.phase === 'checking' ? 'true' : undefined,
            onClick: triggerCheckAll,
          },
          view.phase === 'checking' ? t('updateCheckingAction') : t('updateCheckAction'),
        );
      }
      return h(
        'div',
        {
          className: 'heluo-engineering-update-bar',
          'data-update-state': view.phase,
        },
        h(
          'div',
          { className: 'heluo-engineering-update-row' },
          h(
            'div',
            { className: 'heluo-engineering-update-info' },
            h(
              'div',
              { className: 'heluo-engineering-update-title-row' },
              h('span', { className: 'heluo-engineering-update-title' }, t('updateBarTitle')),
              h(
                'span',
                {
                  className: 'heluo-engineering-update-pill',
                  'data-tone': view.pillTone,
                  role: 'status',
                  'aria-live': 'polite',
                },
                view.pillText,
              ),
            ),
            h('p', { className: 'heluo-engineering-update-sub' }, view.subText),
          ),
          h(
            'div',
            { className: 'heluo-engineering-update-controls' },
            h(
              'label',
              { className: 'heluo-engineering-switch-label' },
              h('span', null, t('updateAutoLabel')),
              h(
                'button',
                {
                  type: 'button',
                  role: 'switch',
                  className: 'heluo-engineering-switch',
                  'aria-checked': view.autoUpdate ? 'true' : 'false',
                  'aria-label': t('updateAutoLabel'),
                  disabled: controller?.autoUpdateBusy === true || runtimeDeps?.autoUpdateBusy === true,
                  onClick: () => { triggerToggleAutoUpdate(!view.autoUpdate); },
                },
                h('span', { className: 'heluo-engineering-switch-thumb', 'aria-hidden': 'true' }),
              ),
            ),
            actionButton,
          ),
        ),
        view.phase === 'updating'
          ? h(
            'div',
            {
              className: 'heluo-engineering-progress',
              role: 'progressbar',
              'aria-valuetext': view.pillText,
            },
            h('div', { className: 'heluo-engineering-progress-fill' }),
          )
          : null,
        view.phase === 'error' && view.errorText !== ''
          ? h(
            'div',
            { className: 'heluo-engineering-update-error', role: 'alert' },
            h(
              'details',
              null,
              h('summary', null, t('updateErrorDetailToggle')),
              h('span', null, view.errorText),
            ),
          )
          : null,
      );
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

    /** 设置页常驻卡片：单一状态胶囊 + 简洁描述 + 按需动作；不展示任何安装命令。 */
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
        h(
          'div',
          { className: 'heluo-engineering-teamflow-head' },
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
     * 全局窄条提示：仅对“安装失败 / 用户主动安装中 / 需重启生效”展示。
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

    async function iamCliRequest() {
      try {
        if (typeof fetch !== 'function') return null;
        const response = await fetch(IAM_CLI_API, { credentials: 'same-origin' });
        if (!response || typeof response.json !== 'function') return null;
        return await response.json();
      } catch {
        return null;
      }
    }

    /** IAM CLI 状态控制器：进入页面即探测；页首「重新检测」事件与全局刷新都会重读。 */
    function useIamCliController(options = {}) {
      const request = typeof options.request === 'function' ? options.request : iamCliRequest;
      const [state, setState] = React.useState({ loading: true, data: null, error: false });
      const [tick, setTick] = React.useState(0);
      React.useEffect(() => {
        let cancelled = false;
        setState((prev) => ({ ...prev, loading: true, error: false }));
        Promise.resolve()
          .then(() => request())
          .then((response) => {
            if (cancelled) return;
            if (response !== null && typeof response === 'object' && response.ok === true
              && response.iamCli !== null && typeof response.iamCli === 'object' && typeof response.iamCli.state === 'string') {
              setState({ loading: false, data: response.iamCli, error: false });
            } else {
              setState({ loading: false, data: null, error: true });
            }
          })
          .catch(() => {
            if (cancelled) return;
            setState({ loading: false, data: null, error: true });
          });
        return () => { cancelled = true; };
      }, [request, tick]);
      React.useEffect(() => {
        if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
        const onRecheck = () => setTick((value) => value + 1);
        window.addEventListener(RECHECK_EVENT, onRecheck);
        return () => window.removeEventListener(RECHECK_EVENT, onRecheck);
      }, []);
      return { ...state, refresh: () => setTick((value) => value + 1) };
    }

    function iamCliView(t, controller) {
      const data = controller?.data ?? null;
      const state = controller?.loading === true
        ? 'loading'
        : (controller?.error === true || data === null ? 'error' : (IAM_CLI_STATES.has(data.state) ? data.state : 'unknown'));
      const ready = state === 'available' && data?.ready === true;
      const fix = ready
        ? null
        : (state === 'missing' ? t('iam.fix.missing') : (typeof data?.fix === 'string' && data.fix !== '' ? data.fix : null));
      return { state, ready, title: t(`iam.state.${state}`), data, fix };
    }

    function IamCliCard(props) {
      const t = props?.t ?? ((key) => zh[key] ?? key);
      const view = iamCliView(t, props?.controller ?? {});
      const data = view.data;
      const details = [];
      if (data !== null && typeof data === 'object') {
        if (typeof data.version === 'string' && data.version !== '') details.push(`${t('iamVersion')} ${data.version}`);
        if (data.source === 'runtime-deps') details.push(`${t('iamSource')} ${t('iam.source.runtimeDeps')}`);
        if (typeof data.entry === 'string' && data.entry !== '') details.push(`${t('iamEntry')} ${data.entry}`);
      }
      return h(
        'div',
        {
          className: 'heluo-engineering-teamflow heluo-engineering-iam',
          'data-iam-state': view.state,
          'data-iam-ready': view.ready ? 'true' : 'false',
        },
        h(
          'div',
          { className: 'heluo-engineering-teamflow-head' },
          h('h3', { className: 'heluo-engineering-teamflow-title' }, t('iamTitle')),
          h(
            'p',
            {
              className: 'heluo-engineering-teamflow-status',
              role: 'status',
              'aria-live': 'polite',
              'aria-busy': view.state === 'loading' ? 'true' : undefined,
            },
            view.title,
          ),
        ),
        details.length > 0 ? h('p', { className: 'heluo-engineering-teamflow-detail' }, details.join(' · ')) : null,
        view.fix !== null ? h('p', { className: 'heluo-engineering-teamflow-detail', role: 'alert' }, view.fix) : null,
      );
    }

    function EngineeringSection(props) {
      const t = props?.t ?? ((k) => zh[k] ?? k);
      const controller = useTeamflowController(props);
      const runtimeDeps = useRuntimeDepsController(props?.runtimeDepsOptions);
      const iamCliController = useIamCliController();
      const onRecheck = () => {
        controller.refresh();
        runtimeDeps.refresh(true);
        dispatchEngineeringRecheck();
      };
      return h(
        'section',
        { className: 'heluo-engineering-section', 'data-section-id': SECTION_ID },
        h('style', { key: 'style' }, CSS),
        h(
          'header',
          { className: 'heluo-engineering-header' },
          h(
            'div',
            { className: 'heluo-engineering-header-main' },
            h('h2', null, t('title')),
            h('p', null, t('subtitle')),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'heluo-engineering-recheck',
              disabled: controller.pending === true || runtimeDeps.checking === true,
              onClick: onRecheck,
            },
            controller.state?.status === 'loading' || runtimeDeps.loading === true ? t('rechecking') : t('recheck'),
          ),
        ),
        h(UpdateBar, { t, controller, runtimeDeps }),
        h(TeamflowCard, { t, controller }),
        h(IamCliCard, { t, controller: iamCliController }),
        h('div', { className: 'heluo-engineering-slot' }, renderTabArea(props, t)),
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
      RECHECK_EVENT,
      TEAMFLOW_PACKAGE,
      TEAMFLOW_API,
      RUNTIME_DEPS_API,
      dispatchEngineeringRecheck,
      normalizeTeamflowState,
      teamflowView,
      teamflowReasonText,
      updateBarView,
      useTeamflowController,
      useRuntimeDepsController,
      useIamCliController,
      iamCliView,
      IamCliCard,
      restartTeamflowHost,
      UpdateBar,
      TeamflowCard,
      TeamflowActionButtons,
      renderTeamflowBanner,
      EngineeringSection,
      EngineeringIcon,
      Banner,
    };
  },
});
