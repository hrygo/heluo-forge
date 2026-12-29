/**
 * `@heluo/forge-plugin-wps` — 浏览器单文件客户端插件。
 *
 * 严格约束：
 *   1. 零相对 ESM import/export，只用 `require('react')` 取宿主 React；单文件，无构建。
 *   2. **卡片数据只来自 `block.meta`**（Host 侧 `presentationMeta` 的快照）。渲染时
 *      不读文件、不读时钟、不发请求——这段数据会进会话日志，历史回放要按它重建卡片。
 *   3. 菜单与设置页只操作**草稿**与本地端点，绝不直接调工具、绝不自动发送消息。
 *      绕过模型拉数据会让用户看不到"模型查了什么"，历史也无法复现。
 *   4. 不写侧栏常驻面板（v2 再做），不在 `conversation.input.overlay` 上挂东西
 *      （那个槽位被斜杠命令弹窗占用，key 为 `command-popup`）。
 */
window.__ModuleLoader__.load({
  id: '@heluo/forge-plugin-wps',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useCallback, useRef } = React;

    const PLUGIN_ID = '@heluo/forge-plugin-wps';
    const NS = 'forgeDocs';
    const API = '/api/forge-docs';
    const STYLE_ID = '@heluo/forge-plugin-wps/client.css';
    const SLOT_TOOLVIEW = 'tool.call.toolview';
    const SLOT_TURN_TAIL = 'conversation.chat.turnTail';
    const SLOT_SETTINGS = 'settings.section';
    /** 轮次尾卡片的读取键：宿主会话引擎把本轮认证错误挂到 turn.data 上。 */
    const AUTH_TURN_KEY = 'forge-docs-auth';
    const AUTH_CODES = new Set(['DOCS_NOT_LOGGED_IN', 'DOCS_NEED_REAUTH']);
    const AUTH_REASONS = new Set(['NOT_LOGGED_IN', 'NEED_REAUTH']);
    /** 宿主内置浏览器页签的 kind（`@deepseek-ai/dsh-client-ui-sidebar-browser` 注册的那个）。 */
    const BROWSER_TAB = 'browser';

    /** turnTail 与 uiConversation 都就绪时，授权按钮只出现在回答下方，过程区不再重复。 */
    let turnTailReady = false;
    let uiConversationReady = false;
    const toolShowsLoginButton = () => !(turnTailReady && uiConversationReady);

    /** apply 时记下来：宿主未用壳内登录会话打开授权页时，回退链要靠它开右侧浏览器页签。 */
    let hostCtx = null;
    /** sidebarRight 只能从 inject 回调里取，直接读 ctx 在严格代理下会抛。 */
    let sidebarRightRef = null;
    /** 页签注册表：用它判断宿主内置的 `browser` 页签在不在。 */
    let sidebarTabsRef = null;

    const zh = {
      'nav': '云文档',
      'card.loading': '正在查询云文档…',
      'card.empty': '没有找到匹配的文档',
      'card.total': '共 {n} 条',
      'card.more': '仅显示前 3 条',
      'card.shareLink': '分享链接',
      'card.dir': '文件夹',
      'card.open': '在浏览器打开',
      'card.notShared': '未开启分享',
      'turn.auth.hint': '尚未连接云文档，请完成授权后重试',
      'card.copyPath': '复制路径',
      'card.copied': '已复制',
      'card.savedTo': '已保存到',
      'card.owner': '创建者',
      'card.mtime': '更新时间',
      'card.path': '位置',
      'card.revision': '版本',
      'account.title': '云文档',
      'account.subtitle': '连接企业云文档，查看、下载与上传文件',
      'account.site': '站点',
      'account.user': '账号',
      'account.status': '状态',
      'account.expires': '有效期至',
      'account.login': '云文档授权',
      'account.relogin': '重新授权',
      'account.disconnect': '彻底断开',
      'account.connected': '已连接',
      'account.disconnected': '未连接',
      'account.expired': '授权已失效',
      'account.mismatch': '账号不一致',
      'account.identity': '身份',
      'account.binding.verified': '已核验（工号一致）',
      'account.binding.tagged': '未核验（该实例不返回工号）',
      'account.binding.unverified': '未接入统一身份',
      'account.openedTrusted': '已复用企业登录会话，授权窗口已打开。完成后回到这里即可。',
      'account.openedTab': '授权页已在内置浏览器页签打开（通常在右侧）。若没看到，请先关闭本设置页。',
      'account.openedExternal': '已在系统默认浏览器打开授权页，完成后回到这里。',
      'account.openBlocked': '无法自动打开授权页，请手动复制下面的链接到浏览器打开：',
      'account.openHere': '点这里打开授权页',
      'account.useExternal': '改用系统浏览器打开',
      'account.hint': '断开只删除本机保存的授权，不会撤销服务端会话。',
      'account.env': '云文档暂时无法连接，请联系管理员检查企业部署后重试。',
      'upload.done': '已上传',
      'upload.mode.new': '新建',
      'upload.mode.overwrite': '覆盖（生成新版本）',
      'upload.mode.copy': '保留两者',
      'upload.conflict.title': '云端已有同名文件',
      'upload.conflict.version': '云端版本',
      'upload.conflict.mtime': '最后修改',
      'upload.conflict.count': '版本数',
      'upload.conflict.choose': '请选择处理方式，然后把下面这句话发给助手：',
      'upload.option.overwrite': '覆盖',
      'upload.option.copy': '保留两者',
      'upload.ask.overwrite': '覆盖云端那份，用我本地的 {name}',
      'upload.ask.copy': '保留两者，把我这份另存为副本',
      'upload.copy': '复制',
      'upload.copied': '已复制',
      'upload.size': '大小',
      'upload.mode': '方式',
      'upload.link': '文档链接',
    };

    const en = {
      'nav': 'Cloud Docs',
      'card.loading': 'Querying cloud docs…',
      'card.empty': 'No matching documents',
      'card.total': '{n} results',
      'card.more': 'Showing first 3',
      'card.shareLink': 'Share link',
      'card.dir': 'Folder',
      'card.open': 'Open in browser',
      'card.notShared': 'Sharing not enabled',
      'turn.auth.hint': 'Not connected to cloud docs. Authorize to continue.',
      'card.copyPath': 'Copy path',
      'card.copied': 'Copied',
      'card.savedTo': 'Saved to',
      'card.owner': 'Owner',
      'card.mtime': 'Updated',
      'card.path': 'Location',
      'card.revision': 'Revision',
      'account.title': 'Cloud Docs',
      'account.subtitle': 'Connect to enterprise cloud docs to view, download, and upload files',
      'account.site': 'Site',
      'account.user': 'Account',
      'account.status': 'Status',
      'account.expires': 'Valid until',
      'account.login': 'Authorize',
      'account.relogin': 'Re-authorize',
      'account.disconnect': 'Disconnect',
      'account.connected': 'Connected',
      'account.disconnected': 'Not connected',
      'account.expired': 'Authorization expired',
      'account.mismatch': 'Different account',
      'account.identity': 'Identity',
      'account.binding.verified': 'Verified (employee ID matches)',
      'account.binding.tagged': 'Unverified (no employee ID returned)',
      'account.binding.unverified': 'No enterprise identity',
      'account.openedTrusted': 'The authorization window opened reusing your enterprise sign-in session. Come back here when done.',
      'account.openedTab': 'The authorization page opened in the built-in browser tab (usually on the right). Close this settings page if you do not see it.',
      'account.openedExternal': 'The authorization page opened in your default browser; come back here when done.',
      'account.openBlocked': 'The authorization page could not be opened automatically. Copy this link into a browser:',
      'account.openHere': 'Open the authorization page',
      'account.useExternal': 'Open in the system browser instead',
      'account.hint': 'Disconnecting only removes the local grant; the server session stays alive.',
      'account.env': 'Cloud Docs cannot connect right now. Ask your administrator to check the enterprise deployment and try again.',
      'upload.done': 'Uploaded',
      'upload.mode.new': 'New file',
      'upload.mode.overwrite': 'Overwritten (new version)',
      'upload.mode.copy': 'Both kept',
      'upload.conflict.title': 'A file with this name already exists',
      'upload.conflict.version': 'Cloud version',
      'upload.conflict.mtime': 'Last modified',
      'upload.conflict.count': 'Versions',
      'upload.conflict.choose': 'Choose how to proceed, then send the line below to the assistant:',
      'upload.option.overwrite': 'Overwrite',
      'upload.option.copy': 'Keep both',
      'upload.ask.overwrite': 'Overwrite the cloud copy with my local {name}',
      'upload.ask.copy': 'Keep both and save mine as a copy',
      'upload.copy': 'Copy',
      'upload.copied': 'Copied',
      'upload.size': 'Size',
      'upload.mode': 'Mode',
      'upload.link': 'Document link',
    };

    const CSS = `
.hfd-card{display:flex;flex-direction:column;gap:8px;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary)}
.hfd-head{display:flex;align-items:baseline;gap:8px;font-weight:500}
.hfd-sub{font-size:12px;opacity:.66;font-weight:400}
.hfd-list{display:flex;flex-direction:column;gap:2px;margin:0;padding:0;list-style:none}
.hfd-row{display:flex;align-items:baseline;gap:8px;padding:5px 0;border-top:0.5px solid var(--dsw-alias-border-l4)}
.hfd-row:first-child{border-top:0}
.hfd-name{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hfd-meta{flex:0 0 auto;font-size:12px;opacity:.66;font-variant-numeric:tabular-nums}
.hfd-note{font-size:12px;color:var(--dsw-alias-label-secondary)}
.hfd-fallback{margin-top:2px}
.hfd-link{color:var(--dsw-alias-state-business-primary);text-decoration:underline;word-break:break-all;overflow-wrap:anywhere}
.hfd-error{font-size:12px;color:var(--dsw-alias-state-error-primary)}
.hfd-btn{font:inherit;font-size:12px;padding:3px 10px;border-radius:var(--dsw-radius-md,8px);border:0.5px solid var(--dsw-alias-border-l3);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}
.hfd-btn:hover{border-color:var(--dsw-alias-border-l2)}
.hfd-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.hfd-btn[disabled]{opacity:.45;cursor:default}
.hfd-btn-primary{border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary) 55%,transparent);color:var(--dsw-alias-state-business-primary)}
.hfd-share{flex:0 1 auto;min-width:60px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px}
.hfd-url{word-break:break-all}
.hfd-state{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.hfd-dot{width:7px;height:7px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-state-idle-primary)}
.hfd-dot.on{background:var(--dsw-alias-state-success-primary)}
.hfd-dot.warn{background:var(--dsw-alias-state-warn-primary)}
.hfd-sec{display:flex;flex-direction:column;gap:12px;font-size:13px}
.hfd-kv{display:grid;grid-template-columns:88px 1fr;gap:6px 12px;font-size:13px}
.hfd-k{opacity:.6}
.hfd-v{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hfd-actions{display:flex;gap:8px;flex-wrap:wrap}
.hfd-btn-mini{font-size:11px;padding:1px 7px;border-radius:var(--dsw-radius-sm,6px)}
.hfd-set-root{box-sizing:border-box;width:100%;max-width:720px;display:flex;flex-direction:column;gap:12px;color:var(--dsw-alias-label-primary);font:var(--dsw-font-s-14,14px/1.5 sans-serif);container-type:inline-size}
.hfd-set-card{box-sizing:border-box;display:flex;flex-direction:column;gap:12px;padding:14px 16px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl,16px);background:var(--dsw-alias-settings-card-fill);transition:border-color 100ms var(--ds-ease-in-out,ease)}
.hfd-set-card:hover{border-color:var(--dsw-alias-border-l3)}
.hfd-set-header{display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0}
.hfd-set-title-group{display:flex;align-items:center;gap:10px;min-width:0}
.hfd-set-avatar{width:34px;height:34px;border-radius:50%;corner-shape:round;flex:none;display:inline-flex;align-items:center;justify-content:center;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);color:var(--dsw-alias-state-business-primary)}
.hfd-set-title{margin:0;font-size:15px;font-weight:500;line-height:22px;color:var(--dsw-alias-label-primary)}
.hfd-set-subtitle{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.hfd-set-badge{display:inline-flex;align-items:center;gap:5px;flex:none;height:20px;padding:1px 8px;border-radius:var(--dsw-radius-xs,4px);border:0.5px solid transparent;font-size:11px;font-weight:500;line-height:16px;white-space:nowrap}
.hfd-set-badge-dot{width:6px;height:6px;border-radius:50%;corner-shape:round;flex:none}
.hfd-set-badge-success{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 22%,transparent);color:var(--dsw-alias-state-success-primary)}
.hfd-set-badge-success .hfd-set-badge-dot{background:var(--dsw-alias-state-success-primary)}
.hfd-set-badge-warn{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 22%,transparent);color:var(--dsw-alias-state-warn-primary)}
.hfd-set-badge-warn .hfd-set-badge-dot{background:var(--dsw-alias-state-warn-primary)}
.hfd-set-badge-error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 22%,transparent);color:var(--dsw-alias-state-error-primary)}
.hfd-set-badge-error .hfd-set-badge-dot{background:var(--dsw-alias-state-error-primary)}
.hfd-set-badge-idle{background:color-mix(in srgb,var(--dsw-alias-label-secondary) 8%,transparent);border-color:var(--dsw-alias-border-l4);color:var(--dsw-alias-label-secondary)}
.hfd-set-badge-idle .hfd-set-badge-dot{background:var(--dsw-alias-label-tertiary)}
.hfd-set-kv{display:flex;flex-direction:column;min-width:0}
.hfd-set-row{display:grid;grid-template-columns:104px minmax(0,1fr);gap:12px;align-items:baseline;padding:8px 0;border-top:0.5px solid var(--dsw-alias-border-l4);font-size:13px;line-height:20px}
.hfd-set-row:first-child{border-top:0;padding-top:0}
.hfd-set-k{color:var(--dsw-alias-label-secondary)}
.hfd-set-v{min-width:0;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.hfd-set-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.hfd-set-primary{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 16px;border:0 none;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font:inherit;font-size:13px;font-weight:500;line-height:1;cursor:pointer;transition:background-color 100ms var(--ds-ease-in-out,ease)}
.hfd-set-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.hfd-set-primary:active:not(:disabled){opacity:.9}
.hfd-set-primary:disabled{cursor:default;opacity:.45}
.hfd-set-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:32px;padding:0 12px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;font-weight:500;line-height:1;cursor:pointer;transition:background-color 100ms var(--ds-ease-in-out,ease),border-color 100ms var(--ds-ease-in-out,ease)}
.hfd-set-btn:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover);border-color:var(--dsw-alias-border-l2)}
.hfd-set-btn:disabled{cursor:default;opacity:.45}
.hfd-set-primary:focus-visible,.hfd-set-btn:focus-visible,.hfd-set-link:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.hfd-set-notice{display:flex;align-items:flex-start;gap:6px;padding:6px 12px;border-radius:var(--dsw-radius-sm,6px);font-size:12px;line-height:18px;background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 8%,transparent);color:var(--dsw-alias-label-primary)}
.hfd-set-notice-warn{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 12%,transparent);color:var(--dsw-alias-state-warn-primary)}
.hfd-set-notice-error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);color:var(--dsw-alias-state-error-primary)}
.hfd-set-link{appearance:none;margin:0;padding:0;border:0;background:none;cursor:pointer;font:inherit;font-size:12px;line-height:18px;color:var(--dsw-alias-state-business-primary);text-decoration:underline;overflow-wrap:anywhere}
.hfd-set-callout{padding:10px 12px;border-radius:var(--dsw-radius-sm,6px);background:color-mix(in srgb,var(--dsw-alias-label-secondary) 6%,transparent);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.hfd-set-skeleton{height:14px;border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-skeleton);animation:hfd-set-pulse 1200ms var(--ds-ease-in-out,ease) infinite}
@keyframes hfd-set-pulse{0%,100%{opacity:1}50%{opacity:.55}}
@media (max-resolution: 1.5dppx){.hfd-set-card,.hfd-set-btn,.hfd-btn{border-width:1px}.hfd-row,.hfd-set-row{border-top-width:1px}}
@media (prefers-reduced-motion: reduce){.hfd-set-root *{animation:none!important;transition:none!important}}
@container (max-width: 519px){.hfd-set-header{flex-wrap:wrap}.hfd-set-row{grid-template-columns:minmax(0,1fr);gap:4px}}
`;

    /** 设置卡头与设置侧栏共用的描边文档图标（CORP-DSH-DESIGN-036 §4.2：stroke="currentColor"）。 */
    const SETTINGS_DOC_ICON = h('svg', {
      viewBox: '0 0 20 20', width: 20, height: 20, fill: 'none',
      stroke: 'currentColor', strokeWidth: 1.6, 'aria-hidden': 'true',
    },
      h('path', { d: 'M5 2.75h6.5L16 7.25V17a.75.75 0 0 1-.75.75h-10A.75.75 0 0 1 4.5 17V3.5A.75.75 0 0 1 5.25 2.75Z' }),
      h('path', { d: 'M11.5 2.75v4.5h4.5' }),
      h('path', { d: 'M7.25 11.5h5.5M7.25 14.25h3.5' }));

    /**
     * 从块里取卡片数据：优先 `meta`（Host 快照），退回到 content 里的 JSON。
     * 回退分支只在对方宿主版本不提供 `presentationMeta` 时走，不能作为常态。
     */
    function viewOf(block) {
      if (block && block.meta && typeof block.meta === 'object') return block.meta;
      const content = block && block.content;
      if (Array.isArray(content)) {
        for (const part of content) {
          if (part && part.type === 'text' && typeof part.text === 'string') {
            try {
              return JSON.parse(part.text);
            } catch {
              return null;
            }
          }
        }
      }
      return null;
    }

    function fmtSize(bytes) {
      const n = Number(bytes ?? 0);
      if (!Number.isFinite(n) || n <= 0) return '';
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
      return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
    }

    /** 时间只格式化 Host 已经给好的字符串，不在渲染期读时钟（会话回放要可复现）。 */
    function fmtTime(raw) {
      const text = String(raw ?? '');
      if (text === '') return '';
      const ms = Date.parse(text);
      if (!Number.isFinite(ms)) return text.length > 16 ? text.slice(0, 16) : text;
      const d = new Date(ms);
      const pad = (v) => String(v).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    /**
     * 错误行。认证类错误（首次未登录 / 授权失效）就地给一个「云文档授权」直达按钮：
     * 用户在对话框里查云文档撞到未登录时，不必自己猜去哪点。
     * 按钮点击才请求 `/login`，不违反「渲染期不读文件、不读时钟、不发请求」。
     */
    function ErrorLine({ message, code, reason, t, showLoginButton = true }) {
      const [busy, setBusy] = useState(false);
      const [note, setNote] = useState('');
      const [blockedUrl, setBlockedUrl] = useState('');
      const needLogin = code === 'DOCS_NOT_LOGGED_IN'
        || code === 'DOCS_NEED_REAUTH'
        || reason === 'NOT_LOGGED_IN'
        || reason === 'NEED_REAUTH';
      const onLogin = async () => {
        setBusy(true);
        setNote('');
        setBlockedUrl('');
        try {
          const res = await apiCall('/login', 'POST');
          if (res.ok && res.value?.authorizeUrl) {
            // 与设置页同一条落点链：壳内受信打开优先，否则走内置页签/系统浏览器。
            const where = authorizePlacement(res.value);
            if (where === 'blocked') setBlockedUrl(res.value.authorizeUrl);
            setNote(
              where === 'trusted' ? t('account.openedTrusted')
                : where === 'tab' ? t('account.openedTab')
                  : where === 'external' ? t('account.openedExternal')
                    : t('account.openBlocked'),
            );
          } else {
            setNote(res.error?.message || t('account.env'));
          }
        } catch (err) {
          setNote(String(err?.message || err));
        } finally {
          setBusy(false);
        }
      };
      return h('div', { className: 'hfd-error' },
        message || t('card.empty'),
        needLogin && showLoginButton
          ? h('div', { className: 'hfd-actions' },
            h('button', {
              className: 'hfd-btn hfd-btn-primary',
              type: 'button',
              disabled: busy,
              onClick: onLogin,
            }, t('account.login')))
          : null,
        note ? h('div', { className: 'hfd-note' }, note) : null,
        blockedUrl !== ''
          ? h('div', { className: 'hfd-note' },
            h('a', { href: blockedUrl, target: '_blank', rel: 'noopener noreferrer' }, t('account.openHere')))
          : null);
    }

    /**
     * 连接状态卡：模型查连接状态通常先调 forge_docs_whoami。
     * 未登录/授权失效时给同一条带「云文档授权」按钮的错误行，避免对话里只有一段纯文字指引。
     */
    function WhoamiCard(props) {
      const t = props.t;
      const view = viewOf(props.block);
      if (!view || view.ok === false || view.kind === 'doc-error' || view.connected === false) {
        return h('div', { className: 'hfd-card' },
          h(ErrorLine, { message: view?.message, code: view?.code, reason: view?.reason, t, showLoginButton: props.showLoginButton }));
      }
      return h('div', { className: 'hfd-card' },
        h('div', { className: 'hfd-head' }, t('account.title'),
          h('span', { className: 'hfd-state' },
            h('span', { className: 'hfd-dot on' }), t('account.connected'))),
        h('div', { className: 'hfd-kv' },
          view.account ? h(React.Fragment, { key: 'account' },
            h('span', { className: 'hfd-k' }, t('account.user')),
            h('span', { className: 'hfd-v' }, String(view.account))) : null,
          h(React.Fragment, { key: 'binding' },
            h('span', { className: 'hfd-k' }, t('account.status')),
            h('span', { className: 'hfd-v' },
              t(view.binding === 'verified' ? 'account.binding.verified'
                : view.binding === 'tagged' ? 'account.binding.tagged'
                  : 'account.binding.unverified')))));
    }

    const eventDataOf = (event) => (event?.data && typeof event.data === 'object' ? event.data : {});

    /** 只认本插件 presentationMeta 产出的认证类错误，不误收网络错误或其他插件的结果。 */
    function authErrorOf(meta) {
      if (!meta || typeof meta !== 'object' || meta.kind !== 'doc-error') return null;
      const code = typeof meta.code === 'string' ? meta.code : '';
      const reason = typeof meta.reason === 'string' ? meta.reason : '';
      if (!AUTH_CODES.has(code) && !AUTH_REASONS.has(reason)) return null;
      return { kind: 'doc-error', code, reason, message: typeof meta.message === 'string' ? meta.message : '' };
    }

    function applyAuthEvent(state, event) {
      const error = authErrorOf(eventDataOf(event).meta);
      return error === null ? state : { turn: state.turn, error };
    }

    /**
     * 宿主会话引擎的节点定义：累计本轮认证错误并挂到 turn.data，供回答下方的入口读取。
     * 只从 tool/result 的 meta 快照取值，不回看思考过程里的行，也不含 path/query/code/state。
     */
    const authTurnDefinition = {
      kind: AUTH_TURN_KEY,
      match(event) {
        const data = eventDataOf(event);
        if (event?.type !== 'tool/result') return null;
        if (typeof data.turn !== 'number' || !Number.isFinite(data.turn)) return null;
        return { id: String(data.turn), role: 'start' };
      },
      start(_context, match) {
        return applyAuthEvent({ turn: Number(eventDataOf(match.event).turn), error: null }, match.event);
      },
      update(context, match) {
        return applyAuthEvent(context.state ?? { turn: Number(eventDataOf(match.event).turn), error: null }, match.event);
      },
      buildLocationData(context, scope, previous) {
        if (scope !== 'turn' || !context.state?.error) return null;
        const value = { error: context.state.error };
        if (previous?.kind === 'turn' && previous.turn === context.state.turn
          && previous.key === AUTH_TURN_KEY && previous.value?.error === value.error) return previous;
        return { kind: 'turn', turn: context.state.turn, key: AUTH_TURN_KEY, value };
      },
    };

    /** 回答下方、操作栏之前的唯一授权入口；无认证错误时不渲染。 */
    function AuthTurnCard(props) {
      const t = props.t;
      const store = props.turn?.data;
      const value = store && typeof store.get === 'function' ? store.get(AUTH_TURN_KEY) : null;
      const error = authErrorOf(value?.error);
      if (!error) return null;
      return h('div', { className: 'hfd-card' },
        h(ErrorLine, { message: t('turn.auth.hint'), code: error.code, reason: error.reason, t }));
    }

    function DocListCard(props) {
      const t = props.t;
      const phase = props.phase;
      const view = viewOf(props.block);
      if (phase !== 'result') {
        return h('div', { className: 'hfd-card' }, h('div', { className: 'hfd-note' }, t('card.loading')));
      }
      if (!view || view.ok === false || view.kind === 'doc-error') {
        return h('div', { className: 'hfd-card' }, h(ErrorLine, { message: view?.message, code: view?.code, reason: view?.reason, t, showLoginButton: props.showLoginButton }));
      }
      const items = Array.isArray(view.items) ? view.items : [];
      const source = String(view.source ?? '');
      const total = Number(view.total ?? items.length);
      if (items.length === 0) {
        return h('div', { className: 'hfd-card' },
          h('div', { className: 'hfd-head' }, t('nav'), source ? h('span', { className: 'hfd-sub' }, source) : null),
          h('div', { className: 'hfd-note' }, t('card.empty')));
      }
      return h('div', { className: 'hfd-card' },
        h('div', { className: 'hfd-head' },
          t('nav'),
          source ? h('span', { className: 'hfd-sub' }, source) : null,
          h('span', { className: 'hfd-sub' }, t('card.total').replace('{n}', String(total)))),
        h('ul', { className: 'hfd-list' },
          items.map((item, index) => h('li', { key: `${item.id || index}`, className: 'hfd-row' },
            h('span', { className: 'hfd-name' }, item.name || ''),
            h('span', { className: 'hfd-meta' },
              item.isDir ? t('card.dir') : fmtSize(item.size) || '',
              item.mtime ? ` · ${fmtTime(item.mtime)}` : ''),
            item.url
              ? h('a', {
                className: 'hfd-link hfd-share',
                href: item.url,
                target: '_blank',
                rel: 'noreferrer noopener',
                title: item.url,
              }, item.url)
              : null,
            item.url
              ? h('a', {
                className: 'hfd-btn hfd-btn-mini',
                href: item.url,
                target: '_blank',
                rel: 'noreferrer noopener',
              }, t('card.open'))
              : item.shared === false
                ? h('span', { className: 'hfd-sub' }, t('card.notShared'))
                : null))),
        (total > items.length || view.hasMore)
          ? h('div', { className: 'hfd-note' }, t('card.more'))
          : null);
    }

    function DocCard(props) {
      const t = props.t;
      const phase = props.phase;
      const view = viewOf(props.block);
      if (phase !== 'result') {
        return h('div', { className: 'hfd-card' }, h('div', { className: 'hfd-note' }, t('card.loading')));
      }
      if (!view || view.ok === false || view.kind === 'doc-error') {
        return h('div', { className: 'hfd-card' }, h(ErrorLine, { message: view?.message, code: view?.code, reason: view?.reason, t, showLoginButton: props.showLoginButton }));
      }
      const rows = [
        [t('card.path'), view.path],
        [t('card.owner'), view.owner],
        [t('card.mtime'), view.mtime ? fmtTime(view.mtime) : ''],
        [t('card.revision'), view.revision],
      ].filter(([, value]) => value);
      return h('div', { className: 'hfd-card' },
        h('div', { className: 'hfd-head' },
          String(view.name ?? ''),
          view.size ? h('span', { className: 'hfd-sub' }, fmtSize(view.size)) : null),
        h('div', { className: 'hfd-kv' },
          rows.map(([key, value]) => h(React.Fragment, { key },
            h('span', { className: 'hfd-k' }, key),
            h('span', { className: 'hfd-v', title: String(value) }, String(value))))),
        view.url
          ? h('div', { className: 'hfd-actions' },
            h('a', { className: 'hfd-btn', href: String(view.url), target: '_blank', rel: 'noreferrer noopener' }, t('card.open')))
          : view.shared === false
            ? h('div', { className: 'hfd-actions' }, h('span', { className: 'hfd-sub' }, t('card.notShared')))
            : null);
    }

    function DownloadCard(props) {
      const t = props.t;
      const phase = props.phase;
      const view = viewOf(props.block);
      const [copied, setCopied] = useState(false);
      if (phase !== 'result') {
        return h('div', { className: 'hfd-card' }, h('div', { className: 'hfd-note' }, t('card.loading')));
      }
      if (!view || view.ok === false || view.kind === 'doc-error') {
        return h('div', { className: 'hfd-card' }, h(ErrorLine, { message: view?.message, code: view?.code, reason: view?.reason, t, showLoginButton: props.showLoginButton }));
      }
      const onCopy = () => {
        const path = String(view.filePath ?? '');
        if (path === '') return;
        try {
          globalThis.navigator?.clipboard?.writeText(path);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          setCopied(false);
        }
      };
      return h('div', { className: 'hfd-card' },
        h('div', { className: 'hfd-head' },
          String(view.name ?? ''),
          view.bytes ? h('span', { className: 'hfd-sub' }, fmtSize(view.bytes)) : null),
        h('div', { className: 'hfd-kv' },
          h('span', { className: 'hfd-k' }, t('card.savedTo')),
          h('span', { className: 'hfd-v', title: String(view.filePath ?? '') }, String(view.filePath ?? ''))),
        h('div', { className: 'hfd-actions' },
          h('button', { className: 'hfd-btn', onClick: onCopy, type: 'button' },
            copied ? t('card.copied') : t('card.copyPath'))));
    }

    /**
     * 上传结果卡。两种形态：
     *
     *   - `uploaded`：一行结论（新建 / 覆盖 / 副本）+ 落点。
     *   - `conflict`：**不是错误**，是需要用户拍板。卡片把「云端那份是什么状态」摆出来，
     *     再给两个选项，每个选项配一句可直接发出去的话。
     *
     * 为什么不放「覆盖 / 保留两者」两个真按钮：工具卡片槽位拿不到 `sessionId`，
     * 写不进会话草稿；而伪造一次工具调用等于让界面绕过模型直接改云端数据，
     * 与设计 §5.5「界面不代理云文档操作」冲突。所以按钮只做「复制这句话」，
     * 用户粘进输入框发出去，模型再带着 decisionToken 重调工具——决定权始终在用户手上，
     * 而且这次决定会留在会话历史里。
     */
    function UploadCard(props) {
      const t = props.t;
      const phase = props.phase;
      const view = viewOf(props.block);
      const [copied, setCopied] = useState('');
      if (phase !== 'result') {
        return h('div', { className: 'hfd-card' }, h('div', { className: 'hfd-note' }, t('card.loading')));
      }
      if (!view || view.ok === false || view.kind === 'doc-error') {
        return h('div', { className: 'hfd-card' }, h(ErrorLine, { message: view?.message, code: view?.code, reason: view?.reason, t, showLoginButton: props.showLoginButton }));
      }

      const name = String(view.fileName ?? '');
      const conflict = view.conflict && typeof view.conflict === 'object' ? view.conflict : null;

      const copyAsk = (action) => {
        const text = t(action === 'overwrite' ? 'upload.ask.overwrite' : 'upload.ask.copy')
          .replace('{name}', name);
        try {
          globalThis.navigator?.clipboard?.writeText(text);
          setCopied(action);
          setTimeout(() => setCopied(''), 1500);
        } catch {
          setCopied('');
        }
      };

      if (String(view.status ?? '') === 'conflict' && conflict) {
        const high = String(conflict.level ?? '') === 'others_after_download';
        const rows = [
          [t('upload.conflict.version'), conflict.existingVersion === null || conflict.existingVersion === undefined
            ? '—'
            : String(conflict.existingVersion)],
          [t('upload.conflict.mtime'), conflict.existingMtime ? fmtTime(conflict.existingMtime) : '—'],
          [t('upload.conflict.count'), String(conflict.versionCount ?? 0)],
        ];
        return h('div', { className: 'hfd-card' },
          h('div', { className: 'hfd-head' },
            t('upload.conflict.title'),
            h('span', { className: 'hfd-sub' }, name)),
          // 冲突结论单独一行，用 error 色只在「别人改过」这一档：把最危险的情况显眼标出来，
          // 其余档位用普通注释色，避免"到处都是红的"导致用户脱敏。
          high
            ? h('div', { className: 'hfd-error' }, String(conflict.message ?? ''))
            : h('div', { className: 'hfd-note' }, String(conflict.message ?? '')),
          h('div', { className: 'hfd-kv' },
            rows.map(([key, value]) => h(React.Fragment, { key },
              h('span', { className: 'hfd-k' }, key),
              h('span', { className: 'hfd-v' }, value)))),
          h('div', { className: 'hfd-note' }, t('upload.conflict.choose')),
          h('div', { className: 'hfd-actions' },
            h('button', { className: 'hfd-btn', type: 'button', onClick: () => copyAsk('overwrite') },
              copied === 'overwrite' ? t('upload.copied') : `${t('upload.option.overwrite')} · ${t('upload.copy')}`),
            h('button', { className: 'hfd-btn hfd-btn-primary', type: 'button', onClick: () => copyAsk('copy') },
              copied === 'copy' ? t('upload.copied') : `${t('upload.option.copy')} · ${t('upload.copy')}`)));
      }

      const mode = String(view.mode ?? '');
      const modeLabel = mode === 'overwrite'
        ? t('upload.mode.overwrite')
        : mode === 'copy' ? t('upload.mode.copy') : t('upload.mode.new');
      const docUrl = String(view.url ?? '');
      return h('div', { className: 'hfd-card' },
        h('div', { className: 'hfd-head' },
          t('upload.done'),
          h('span', { className: 'hfd-sub' }, name)),
        h('div', { className: 'hfd-kv' },
          h('span', { className: 'hfd-k' }, t('upload.size')),
          h('span', { className: 'hfd-v' }, fmtSize(view.bytes) || '—'),
          h('span', { className: 'hfd-k' }, t('upload.mode')),
          h('span', { className: 'hfd-v' }, modeLabel),
          docUrl !== '' ? h('span', { className: 'hfd-k' }, t('upload.link')) : null,
          docUrl !== '' ? h('span', { className: 'hfd-v hfd-url' },
            h('a', {
              className: 'hfd-link',
              href: docUrl,
              target: '_blank',
              rel: 'noreferrer noopener',
              title: docUrl,
            }, docUrl)) : null));
    }

    /**
     * 回退打开授权页：**优先壳内浏览器页签**，其次系统浏览器，最后把链接交给用户手动打开。
     * 只在 Host 没有用壳内登录会话打开授权窗口（`openedVia !== 'trusted'`）时调用，
     * 见 `authorizePlacement`。
     *
     * 为什么不能只写 `window.open`：桌面壳把工作区发出的 `window.open` 一律拒掉
     * （`setWindowOpenHandler` 返回 deny），再按目标分类判成 external 交给
     * `electron.shell.openExternal`。也就是说在壳里 `window.open` 的**唯一**结局
     * 就是系统默认浏览器——内网精简镜像上没登记默认浏览器时表现为"点了没反应"，
     * 用户看不到任何提示，日志里只有一句 external.open-failed。
     *
     * 壳内页签走宿主内置 browser 页签（`sidebarRight.openTab('browser', { params: { url } })`），
     * 不新增宿主协议、不依赖宿主版本。**不退回自建 iframe 页签**：授权页是顶层导航，
     * 放进 iframe 会被站点拒绝，看着"打开了"其实是空白，比不开更糟。
     *
     * @returns {'tab'|'external'|'blocked'} 实际落在哪里，界面据此说不同的话
     */
    function openAuthorization(url) {
      const target = String(url ?? '');
      if (target === '') return 'blocked';

      const right = sidebarRightRef ?? safeService(hostCtx, 'sidebarRight');
      const tabs = sidebarTabsRef ?? safeService(hostCtx, 'sidebarRightTabs');
      if (right && typeof right.openTab === 'function'
          && hasTab(tabs, BROWSER_TAB) && tryOpen(right, BROWSER_TAB, { params: { url: target } })) {
        return 'tab';
      }

      try {
        const opened = globalThis.open?.(target, '_blank', 'noopener,noreferrer');
        if (opened !== null && opened !== undefined) return 'external';
      } catch {
        // 弹窗被拦
      }
      return 'blocked';
    }

    /**
     * 授权入口的落点决策：
     *   - Host 已通过桌面壳的保留会话打开授权窗口（`openedVia: 'trusted'`）→ 不再开第二个浏览器；
     *   - 其余（壳未开启会话复用、未登记或旧宿主）→ 走既有浏览器回退链。
     *
     * @returns {'trusted'|'tab'|'external'|'blocked'}
     */
    function authorizePlacement(result) {
      if (result?.openedVia === 'trusted') return 'trusted';
      return openAuthorization(result?.authorizeUrl);
    }

    /** 严格注入代理下读未注入的服务会抛，统一吞掉。 */
    function safeService(ctx, key) {
      try {
        return ctx?.[key] ?? null;
      } catch {
        return null;
      }
    }

    /** 页签类型是否已注册。拿不到注册表时按"有"处理，让 openTab 自己给结论。 */
    function hasTab(tabs, kind) {
      if (!tabs || typeof tabs.get !== 'function') return true;
      try {
        return tabs.get(kind) !== undefined;
      } catch {
        return true;
      }
    }

    function tryOpen(right, kind, options) {
      try {
        if (options) right.openTab(kind, options);
        else right.openTab(kind);
        return true;
      } catch {
        return false;
      }
    }

    async function apiCall(path, method = 'GET') {
      const res = await fetch(`${API}${path}`, { method, headers: { 'content-type': 'application/json' } });
      let body = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      if (!body) return { ok: false, error: { message: `HTTP ${res.status}` } };
      return body;
    }

    /** 设置侧栏矢量描边图标，经 settings.section.icon 门控注册。 */
    function SettingsNavIcon() {
      return SETTINGS_DOC_ICON;
    }

    function AccountSection(props) {
      const t = props.t;
      const [state, setState] = useState({ loading: true });
      const [busy, setBusy] = useState('');
      const [message, setMessage] = useState('');
      /** 自动打开失败时留着的授权地址：界面就地渲染成可点链接，不能让"点了没反应"发生。 */
      const [blockedUrl, setBlockedUrl] = useState('');
      /**
       * 已在壳内页签打开时的备用出口。
       *
       * 企业统一认证不一定肯在 Electron 内置浏览会话里跑（要求指定浏览器、客户端证书、
       * 桌面 SSO 插件都会让页面停住）。这类问题只能在使用现场发现，所以给用户一个
       * 一键切系统浏览器的退路，而不是让他去改配置或找 IT。
       */
      const [fallbackUrl, setFallbackUrl] = useState('');
      const aliveRef = useRef(true);

      const refresh = useCallback(async () => {
        const res = await apiCall('/status');
        if (!aliveRef.current) return;
        if (res.ok) setState({ loading: false, ...res.value });
        else setState({ loading: false, error: res.error });
      }, []);

      useEffect(() => {
        aliveRef.current = true;
        refresh();
        return () => {
          aliveRef.current = false;
        };
      }, [refresh]);

      // 授权是浏览器里的动作，Host 侧靠回调收尾；这里做一个温和的轮询，等用户回来。
      useEffect(() => {
        if (!state.pending) return undefined;
        const timer = setInterval(refresh, 1500);
        return () => clearInterval(timer);
      }, [state.pending, refresh]);

      const onLogin = async () => {
        setBusy('login');
        setMessage('');
        setBlockedUrl('');
        setFallbackUrl('');
        try {
          const res = await apiCall('/login', 'POST');
          if (res.ok && res.value?.authorizeUrl) {
            // Host 已用壳内登录会话打开时不再开浏览器；否则走原有回退链。
            // 壳内优先：桌面壳会把 window.open 转成"系统默认浏览器"，而内网终端
            // 常常没有默认浏览器——那种机器上"登录"按钮就是死的。见 authorizePlacement。
            const where = authorizePlacement(res.value);
            if (where === 'blocked') setBlockedUrl(res.value.authorizeUrl);
            if (where === 'tab' || where === 'trusted') setFallbackUrl(res.value.authorizeUrl);
            setMessage(
              where === 'trusted' ? t('account.openedTrusted')
                : where === 'tab' ? t('account.openedTab')
                  : where === 'external' ? t('account.openedExternal')
                    : t('account.openBlocked'),
            );
            await refresh();
          } else {
            setMessage(res.error?.message || t('account.env'));
          }
        } catch (err) {
          setMessage(String(err?.message || err));
        } finally {
          setBusy('');
        }
      };

      const onDisconnect = async () => {
        setBusy('logout');
        setMessage('');
        try {
          await apiCall('/logout', 'POST');
          await refresh();
        } finally {
          setBusy('');
        }
      };

      const skeleton = (width, key) => h('div', { key, className: 'hfd-set-skeleton', style: { width } });

      // 与真实内容同构的骨架屏，避免状态就绪时页面跳动（CORP-DSH-DESIGN-036 §5.2）。
      if (state.loading) {
        return h('div', { className: 'hfd-set-root', role: 'status', 'aria-live': 'polite', 'aria-label': t('card.loading') },
          h('div', { className: 'hfd-set-card' },
            h('div', { className: 'hfd-set-header' },
              h('div', { className: 'hfd-set-title-group' },
                h('div', { className: 'hfd-set-avatar' }, SETTINGS_DOC_ICON),
                h('div', null,
                  h('div', { className: 'hfd-set-title' }, t('account.title')),
                  skeleton('180px', 'subtitle'))),
              skeleton('84px', 'badge')),
            h('div', { className: 'hfd-set-kv' },
              ['42%', '36%', '52%', '30%'].map((width, index) => h('div', { key: index, className: 'hfd-set-row' },
                skeleton('104px', 'k'), skeleton(width, 'v')))),
            h('div', { className: 'hfd-set-actions' }, skeleton('112px', 'action'))));
      }

      const connected = state.connected === true;
      const statusText = connected
        ? t('account.connected')
        : state.state === 'mismatch' ? t('account.mismatch')
          : state.state === 'expired' ? t('account.expired')
            : t('account.disconnected');
      const badge = connected ? 'success'
        : state.state === 'expired' || state.state === 'mismatch' || state.error ? 'warn'
          : 'idle';

      return h('div', { className: 'hfd-set-root' },
        h('div', { className: 'hfd-set-card' },
          h('div', { className: 'hfd-set-header' },
            h('div', { className: 'hfd-set-title-group' },
              h('div', { className: 'hfd-set-avatar' }, SETTINGS_DOC_ICON),
              h('div', null,
                h('div', { className: 'hfd-set-title' }, t('account.title')),
                h('div', { className: 'hfd-set-subtitle' }, t('account.subtitle')))),
            h('span', { className: `hfd-set-badge hfd-set-badge-${badge}` },
              h('span', { className: 'hfd-set-badge-dot' }), statusText)),
          h('div', { className: 'hfd-set-kv' },
            h('div', { className: 'hfd-set-row' },
              h('span', { className: 'hfd-set-k' }, t('account.site')),
              h('span', { className: 'hfd-set-v', title: String(state.site ?? '') }, String(state.site ?? '—'))),
            // 姓名优先（人最直观），没有就用脱敏工号，再没有才落到内部 id。
            h('div', { className: 'hfd-set-row' },
              h('span', { className: 'hfd-set-k' }, t('account.user')),
              h('span', { className: 'hfd-set-v' }, state.userName || state.account || state.userId || '—')),
            // 这一行是 issue #260 的落地：把「核验到什么程度」直接摆给用户，
            // 而不是用一个「已连接」把「没核验」也盖过去。
            h('div', { className: 'hfd-set-row' },
              h('span', { className: 'hfd-set-k' }, t('account.identity')),
              h('span', { className: 'hfd-set-v' }, t(`account.binding.${state.binding || 'unverified'}`))),
            h('div', { className: 'hfd-set-row' },
              h('span', { className: 'hfd-set-k' }, t('account.expires')),
              h('span', { className: 'hfd-set-v' }, state.expiresAt ? fmtTime(new Date(state.expiresAt).toISOString()) : '—'))),
          h('div', { className: 'hfd-set-actions' },
            h('button', {
              className: 'hfd-set-primary',
              type: 'button',
              disabled: busy !== '',
              onClick: onLogin,
            }, connected ? t('account.relogin') : t('account.login')),
            connected
              ? h('button', { className: 'hfd-set-btn', type: 'button', disabled: busy !== '', onClick: onDisconnect }, t('account.disconnect'))
              : null),
          message ? h('div', { className: 'hfd-set-notice', role: 'status', 'aria-live': 'polite' }, message) : null,
          // 自动打开全失败时，链接必须就地露出来：这是"点了没反应"的唯一出口。
          blockedUrl !== ''
            ? h('div', { className: 'hfd-set-notice hfd-set-notice-warn' },
              h('a', { className: 'hfd-set-link', href: blockedUrl, target: '_blank', rel: 'noopener noreferrer' }, t('account.openHere')))
            : null,
          // 壳内页签已经打开，但认证站可能在壳里跑不起来；给一个不改配置的退路。
          fallbackUrl !== ''
            ? h('div', { className: 'hfd-set-actions' },
              h('button', {
                className: 'hfd-set-btn',
                type: 'button',
                onClick: () => {
                  try {
                    globalThis.open?.(fallbackUrl, '_blank', 'noopener,noreferrer');
                  } catch {
                    // 弹窗被拦时上面的链接仍在，不额外报错
                  }
                },
              }, t('account.useExternal')))
            : null,
          state.error
            ? h('div', { className: 'hfd-set-notice hfd-set-notice-error', role: 'alert' },
              h(ErrorLine, { message: state.error.message, code: state.error.code, reason: state.error.reason, t, showLoginButton: false }))
            : null,
          h('div', { className: 'hfd-set-callout' }, t('account.hint'))));
    }

    function apply(ctx) {
      hostCtx = ctx;
      const t = ctx.locale.bind(NS);
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'forge-docs: dictionaries');
      ctx.effect(() => {
        if (typeof document === 'undefined') return () => {};
        const existing = document.querySelector(`style[data-plugin-css="${STYLE_ID}"]`);
        if (existing) return () => {};
        const tag = document.createElement('style');
        tag.dataset.plugin = PLUGIN_ID;
        tag.dataset.pluginCss = STYLE_ID;
        tag.textContent = CSS;
        document.head.appendChild(tag);
        return () => tag.remove();
      }, 'forge-docs: styles');

      // 回答下方的授权入口：先注册会话节点定义与轮次尾卡片，再让过程区卡片按就绪状态决定是否重复按钮。
      if (typeof ctx.inject === 'function') {
        ctx.inject(['uiConversation'], (scoped) => {
          const events = scoped?.uiConversation?.events;
          if (!events || typeof events.register !== 'function') return;
          const register = () => {
            const dispose = events.register(authTurnDefinition);
            uiConversationReady = true;
            return () => {
              uiConversationReady = false;
              if (typeof dispose === 'function') dispose();
            };
          };
          if (typeof scoped.effect === 'function') scoped.effect(register, 'forge-docs: auth turn definition');
          else register();
        });
      }
      ctx.effect(
        () => ctx.slots.inject(SLOT_TURN_TAIL, () => {
          const dispose = ctx.slots.register({
            name: SLOT_TURN_TAIL,
            id: AUTH_TURN_KEY,
            order: 40,
            locale: NS,
          }, AuthTurnCard);
          turnTailReady = true;
          return () => {
            turnTailReady = false;
            if (typeof dispose === 'function') dispose();
          };
        }),
        'forge-docs: auth turn card',
      );

      const cards = [
        ['forge_docs_whoami', WhoamiCard],
        ['forge_docs_search', DocListCard],
        ['forge_docs_list', DocListCard],
        ['forge_docs_meta', DocCard],
        ['forge_docs_download', DownloadCard],
        ['forge_docs_upload', UploadCard],
      ];

      for (const [key, Component] of cards) {
        ctx.effect(
          () => ctx.slots.inject(SLOT_TOOLVIEW, () => ctx.slots.register({
            name: SLOT_TOOLVIEW,
            key,
            locale: NS,
            inject: () => ({ t, showLoginButton: toolShowsLoginButton() }),
          }, Component)),
          `forge-docs: card ${key}`,
        );
      }

      ctx.effect(
        () => ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'forge-docs',
          locale: NS,
        }, SettingsNavIcon)),
        'forge-docs: settings nav icon',
      );

      ctx.effect(
        () => ctx.slots.inject(SLOT_SETTINGS, () => ctx.slots.register({
          name: SLOT_SETTINGS,
          id: 'forge-docs',
          order: 56,
          label: () => t('nav'),
          locale: NS,
          inject: () => ({ t }),
        }, AccountSection)),
        'forge-docs: settings section',
      );

      // 授权页回退链：宿主未用壳内登录会话打开时，优先在壳体内置的 browser 页签打开；这里只记录服务引用。
      if (typeof ctx.inject === 'function') {
        ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
          sidebarRightRef = scope.sidebarRight ?? null;
          sidebarTabsRef = scope.sidebarRightTabs ?? null;
          return () => {
            if (sidebarRightRef === scope.sidebarRight) sidebarRightRef = null;
            if (sidebarTabsRef === scope.sidebarRightTabs) sidebarTabsRef = null;
          };
        });
      }
    }

    const inject = ['slots', 'locale'];

    // `openAuthorization` / `authorizePlacement` 导出：登录落在哪个窗口是用户可感知的行为，必须可测。
    return {
      apply, inject, openAuthorization, authorizePlacement, WhoamiCard, DocListCard, DocCard, DownloadCard, UploadCard,
      AccountSection, SettingsNavIcon, ErrorLine, AuthTurnCard, authTurnDefinition,
    };
  },
});
