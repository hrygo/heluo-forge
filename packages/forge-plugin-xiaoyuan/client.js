window.__ModuleLoader__.load({
  id: '@heluo/forge-plugin-xiaoyuan',
  factory(require) {
    // §1 Constants and presentation
    const { createElement: h, useEffect, useRef, useState } = require('react');
    const {
      Button, Input, Menu, StateDot, IconChevronDownOutlineRegular, IconPaperPlaneOutlineMedium,
    } = require('@deepseek-ai/dsh-client-ui-primitives');
    const namespace = 'forge-xiaoyuan';
    const api = '/api/forge-xiaoyuan';
    const zh = {
      title: '小原AI助手', workspace: '工作区', choose: '选择工作区',
      connection: '连接设置', phone: '手机绑定', scanning: '等待扫码确认',
      workspaceHint: '手机上交办的新任务将在此工作区执行',
      connectionEnvironment: '当前网络', DEV: '开发网', OA: '办公网', networkUnknown: '未判定', testConnection: '测试连接',
      chooseEnvironment: '连接环境', restart: '重启 DSH 后切换环境。', configure: '当前环境尚未配置。',
      environmentError: '当前环境配置不可用。', storageError: '通道记录不可用。',
      testing: '测试中…', bindingService: '绑定服务', pulsarPort: 'Pulsar TCP 端口',
      reachable: '可达', unreachable: '不可达', unexpectedResponse: '响应异常',
      bindingStatus: '绑定状态',
      userId: '用户标识（userId）', botId: '机器人编号（botId）',
      enterUserId: '工号（userId）', manualUserRequired: '请输入工号后扫码绑定。',
      manualBindingExists: '该工号已有绑定，请解除原绑定后重新扫码。',
      connect: '连接手机', reconnect: '重新连接', cancel: '取消扫码',
      revoke: '解绑', revokeConfirm: '确认解绑当前机器人？解绑后需要重新扫码。',
      review: '核对上次任务',
      scan: '请用小原AI助手扫描二维码并确认。',
      loading: '正在读取连接状态', online: '机器人在线', bound: '已绑定，连接未就绪', unbound: '未绑定',
      error: '无法完成操作，请稍后重试。',
      disabled: '当前 DSH Profile 未启用小原AI助手通道。',
      signIn: '请先在 DSH 登录企业账号。',
      workNo: '当前 DSH 登录没有可用的工号或用户名，请检查企业登录配置。',
      unknown: '上次任务的结果待核对。请在 DSH 会话中查看执行情况。',
      offline: '暂时无法建立连接。',
      bindingToken: '无法获取企业绑定所需的登录令牌。',
      noWorkspace: '请选择可用的 DSH 工作区。',
      credential: '无法读取通道凭据，请检查插件配置。',
    };
    const en = {
      title: 'XiaoYuan AI Assistant', workspace: 'Workspace', choose: 'Select a workspace',
      connection: 'Connection settings', phone: 'Phone pairing', scanning: 'Awaiting confirmation',
      workspaceHint: 'New tasks from your phone run in this workspace.',
      connectionEnvironment: 'Current network', DEV: 'Development network', OA: 'Office network', networkUnknown: 'Undetermined', testConnection: 'Test connection',
      chooseEnvironment: 'Connection environment', restart: 'Restart DSH to switch environments.', configure: 'The current network has not been provisioned.',
      environmentError: 'The current network configuration is unavailable.', storageError: 'Channel records are unavailable.',
      testing: 'Testing…', bindingService: 'Binding service', pulsarPort: 'Pulsar TCP port',
      reachable: 'Reachable', unreachable: 'Unreachable', unexpectedResponse: 'Unexpected response',
      bindingStatus: 'Pairing status',
      userId: 'User ID (userId)', botId: 'Robot ID (botId)',
      enterUserId: 'Employee ID (userId)', manualUserRequired: 'Enter your employee ID, then scan the QR code.',
      manualBindingExists: 'This employee ID is already paired. Remove the existing pairing before scanning again.',
      connect: 'Connect phone', reconnect: 'Reconnect', cancel: 'Cancel pairing',
      revoke: 'Unpair', revokeConfirm: 'Unpair this robot? You will need to scan the QR code to connect again.',
      review: 'Check last task',
      scan: 'Scan the QR code in XiaoYuan AI Assistant and confirm.',
      loading: 'Checking connection', online: 'Robot online', bound: 'Paired, connection pending', unbound: 'Not paired',
      error: 'The operation failed. Try again.',
      disabled: 'The XiaoYuan channel is disabled in this DSH Profile.',
      signIn: 'Sign in to your enterprise account in DSH.',
      workNo: 'Your DSH sign-in did not provide a usable employee ID or username.',
      unknown: 'The last task needs review. Open its session in DSH to check what ran.',
      offline: 'The connection is currently unavailable.',
      bindingToken: 'Could not obtain an enterprise sign-in token for pairing.',
      noWorkspace: 'Select an available DSH workspace.',
      credential: 'Channel credentials are unavailable. Check the plugin configuration.',
    };
    const errorMessages = {
      SIGN_IN_REQUIRED: 'signIn', WORK_NO_UNAVAILABLE: 'workNo',
      MANUAL_USER_REQUIRED: 'manualUserRequired', MANUAL_BINDING_EXISTS: 'manualBindingExists',
      OUTCOME_UNKNOWN: 'unknown', WORKSPACE_UNAVAILABLE: 'noWorkspace',
      CREDENTIALS_UNAVAILABLE: 'credential', DISABLED: 'disabled', BINDING_OFFLINE: 'offline',
      BINDING_TOKEN_UNAVAILABLE: 'bindingToken',
      BROKER_OFFLINE: 'offline', CONFIG_INVALID: 'environmentError', STORE_UNAVAILABLE: 'storageError',
    };
    const settingsStyle = `
      .forge-xiaoyuan-settings {
        container-type: inline-size;
        display: flex;
        flex-direction: column;
        gap: 28px;
        width: 100%;
        max-width: 720px;
        min-width: 0;
        padding: 8px 0;
        overflow-wrap: anywhere;
        color: var(--dsw-alias-label-primary);
        font: var(--dsw-font-s-14);
      }
      .forge-xiaoyuan-settings h2 {
        margin: 0 0 -4px;
        font-size: 18px;
        line-height: 28px;
        font-weight: 500;
      }
      .forge-xiaoyuan-settings h3 {
        margin: 0 0 10px;
        font-size: 13px;
        line-height: 22px;
        font-weight: 500;
      }
      .forge-xiaoyuan-settings .xiaoyuan-card {
        padding: 0 16px;
        border: 0.5px solid var(--dsw-alias-settings-card-stroke);
        border-radius: var(--dsw-radius-xl);
        background: var(--dsw-alias-settings-card-fill);
      }
      .forge-xiaoyuan-settings .xiaoyuan-card > * {
        padding: 16px 0;
        margin: 0;
      }
      .forge-xiaoyuan-settings .xiaoyuan-card > * + * {
        border-top: 0.5px solid var(--dsw-alias-border-l2);
      }
      .forge-xiaoyuan-settings .xiaoyuan-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px 16px;
      }
      .forge-xiaoyuan-settings .xiaoyuan-label {
        display: flex;
        flex-direction: column;
        flex: 1;
        min-width: 0;
        gap: 4px;
      }
      .forge-xiaoyuan-settings .xiaoyuan-caption {
        font: var(--dsw-font-xxs-12);
        color: var(--dsw-alias-label-tertiary);
      }
      .forge-xiaoyuan-settings .xiaoyuan-controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        min-width: 0;
        max-width: 100%;
      }
      .forge-xiaoyuan-settings .xiaoyuan-controls:empty { display: none; }
      .forge-xiaoyuan-settings button:focus-visible,
      .forge-xiaoyuan-settings .xiaoyuan-input:focus-within {
        outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
        outline-offset: 2px;
      }
      .forge-xiaoyuan-settings .xiaoyuan-input {
        box-sizing: border-box;
        width: min(100%, 220px);
      }
      .forge-xiaoyuan-settings .xiaoyuan-select {
        min-width: 0;
        max-width: 100%;
      }
      .forge-xiaoyuan-settings .xiaoyuan-trigger {
        justify-content: space-between;
        gap: 12px;
        min-width: 0;
        width: 100%;
        background: var(--dsw-alias-bg-module-platform);
      }
      .forge-xiaoyuan-settings .xiaoyuan-trigger svg { flex: none; }
      .forge-xiaoyuan-settings .xiaoyuan-trigger span {
        overflow: hidden;
        white-space: nowrap;
        text-overflow: ellipsis;
      }
      .forge-xiaoyuan-settings .xiaoyuan-workspace .xiaoyuan-select { max-width: 48%; }
      .forge-xiaoyuan-settings .xiaoyuan-identities {
        display: grid;
        grid-template-columns: fit-content(40%) minmax(0, 1fr);
        gap: 12px 16px;
      }
      .forge-xiaoyuan-settings .xiaoyuan-identities dd {
        margin: 0;
        text-align: end;
        color: var(--dsw-alias-label-secondary);
        user-select: text;
      }
      .forge-xiaoyuan-settings code {
        font-family: var(--ds-font-family-code);
        font-size: 13px;
      }
      .forge-xiaoyuan-settings .xiaoyuan-pairing {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 12px;
        text-align: center;
        color: var(--dsw-alias-label-secondary);
      }
      .forge-xiaoyuan-settings .xiaoyuan-pairing img {
        width: min(100%, 240px);
        height: auto;
        aspect-ratio: 1;
        border-radius: var(--dsw-radius-md);
        image-rendering: pixelated;
      }
      .forge-xiaoyuan-settings .xiaoyuan-checks {
        margin: 12px 0 0;
        padding: 0;
        list-style: none;
        font-size: 13px;
        color: var(--dsw-alias-label-secondary);
      }
      .forge-xiaoyuan-settings .xiaoyuan-checks li + li { margin-top: 6px; }
      .forge-xiaoyuan-settings .xiaoyuan-status {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 13px;
        color: var(--dsw-alias-label-secondary);
      }
      .forge-xiaoyuan-settings .xiaoyuan-hint {
        margin: 8px 0 0;
        font-size: 13px;
        color: var(--dsw-alias-label-secondary);
      }
      .forge-xiaoyuan-settings [role='alert'] {
        flex: 1 1 240px;
        padding: 10px 12px;
        border-radius: var(--dsw-radius-md);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
        color: var(--dsw-alias-label-primary);
        font-size: 13px;
      }
      .forge-xiaoyuan-settings .xiaoyuan-loading {
        height: 136px;
        border-radius: var(--dsw-radius-xl);
        background: var(--dsw-alias-bg-skeleton);
      }
      .forge-xiaoyuan-settings .xiaoyuan-modal-backdrop {
        position: fixed;
        inset: 0;
        z-index: 1000;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
        background: var(--dsw-alias-bg-mask-1);
      }
      .forge-xiaoyuan-settings .xiaoyuan-modal {
        width: min(400px, 100%);
        padding: 20px;
        border: 0;
        border-radius: var(--dsw-radius-xl);
        background: var(--dsw-alias-bg-layer-2);
        box-shadow: var(--dsw-elevation-prominent);
        color: var(--dsw-alias-label-primary);
      }
      .forge-xiaoyuan-settings .xiaoyuan-modal h4 {
        margin: 0 0 8px;
        font: var(--dsw-font-s-strong-14);
        font-weight: 500;
      }
      .forge-xiaoyuan-settings .xiaoyuan-modal p {
        margin: 0 0 16px;
        font: var(--dsw-font-xs-13);
        color: var(--dsw-alias-label-secondary);
      }
      @media (max-resolution: 1.5dppx) {
        .forge-xiaoyuan-settings .xiaoyuan-card { border-width: 1px; }
        .forge-xiaoyuan-settings .xiaoyuan-card > * + * { border-top-width: 1px; }
      }
      @media (prefers-reduced-motion: reduce) {
        .forge-xiaoyuan-settings *,
        .forge-xiaoyuan-settings *::before,
        .forge-xiaoyuan-settings *::after {
          animation-duration: 0.01ms !important;
          animation-iteration-count: 1 !important;
          transition-duration: 0.01ms !important;
        }
      }
      @container (max-width: 519px) {
        .forge-xiaoyuan-settings .xiaoyuan-field {
          flex-direction: column;
          align-items: stretch;
        }
        .forge-xiaoyuan-settings .xiaoyuan-controls { justify-content: flex-start; }
        .forge-xiaoyuan-settings .xiaoyuan-workspace .xiaoyuan-select { max-width: 100%; }
        .forge-xiaoyuan-settings .xiaoyuan-input { width: 100%; }
        .forge-xiaoyuan-settings .xiaoyuan-identities { grid-template-columns: minmax(0, 1fr); gap: 4px; }
        .forge-xiaoyuan-settings .xiaoyuan-identities dd { text-align: start; }
        .forge-xiaoyuan-settings .xiaoyuan-identities dd + dt { margin-top: 8px; }
      }
    `;

    // §2 Host I/O and current native workspace
    async function request(path, body, signal) {
      const headers = { 'x-forge-xiaoyuan-request': '1' };
      const options = { headers, signal, credentials: 'same-origin', cache: 'no-store' };
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
        options.method = 'POST';
        options.body = JSON.stringify(body);
      }
      const response = await fetch(api + path, options);
      const data = await response.json();
      if (!response.ok) throw new Error(data.code ?? 'INTERNAL_ERROR');
      return data;
    }

    function workspaceHint(ctx) {
      const sessions = ctx.get('sessions')?.list?.getSnapshot?.();
      const workspaces = ctx.get('workspaces')?.list?.getSnapshot?.();
      const current = sessions?.ids?.filter((id) => sessions.byId[id]?.retainedBy?.mainView > 0);
      if (current?.length !== 1) return undefined;
      return workspaces?.items?.find((entry) => entry.sessionIds.includes(current[0]))?.workspaceId;
    }

    // §3 One authoritative Host snapshot
    function useChannel() {
      const [view, setView] = useState();
      const [failure, setFailure] = useState();
      const [busy, setBusy] = useState(false);
      const lifetime = useRef();
      const mutation = useRef(false);
      const revision = useRef(0);

      useEffect(() => {
        const controller = new AbortController();
        lifetime.current = controller;
        async function refresh() {
          if (mutation.current) return;
          const current = ++revision.current;
          try {
            const next = await request('', undefined, controller.signal);
            if (!controller.signal.aborted && current === revision.current) setView(next);
          } catch {
            if (!controller.signal.aborted && current === revision.current) setView({ enabled: true, code: 'INTERNAL_ERROR' });
          }
        }
        void refresh();
        const timer = setInterval(() => { void refresh(); }, 1500);
        return () => {
          controller.abort();
          clearInterval(timer);
        };
      }, []);

      async function act(path, data = {}) {
        const signal = lifetime.current?.signal;
        if (!signal || signal.aborted || mutation.current) return;
        mutation.current = true;
        revision.current += 1;
        setBusy(true);
        setFailure(undefined);
        try {
          const next = await request(path, data, signal);
          if (signal.aborted) return;
          if (path !== '/test-connection') setView(next);
          return next;
        } catch (error) {
          if (!signal.aborted) setFailure(error.message);
        } finally {
          mutation.current = false;
          if (!signal.aborted) setBusy(false);
        }
      }
      return { view, busy, failure, act };
    }

    // §4 Settings view and registration
    function settingsPage(t, ...groups) {
      return h('section', { className: 'forge-xiaoyuan-settings', 'aria-label': t('title') },
        h('h2', null, t('title')),
        ...groups,
        h('style', null, settingsStyle),
      );
    }

    function settingsGroup(title, ...rows) {
      if (!rows.some(Boolean)) return null;
      return h('section', { 'aria-label': title },
        h('h3', null, title),
        h('div', { className: 'xiaoyuan-card' }, ...rows),
      );
    }

    function ChoiceMenu({ id, items, value, placeholder, disabled, onSelect }) {
      const [open, setOpen] = useState(false);
      const label = items.find((item) => item.id === value)?.label ?? placeholder;
      return h(Menu, {
        className: 'xiaoyuan-select', portal: true, align: 'end', open, items, selectedId: value,
        onClose: () => setOpen(false),
        onSelect: (next) => {
          setOpen(false);
          if (!disabled && next !== value) onSelect(next);
        },
        anchor: h(Button, {
          id, className: 'xiaoyuan-trigger', disabled, title: label,
          'aria-haspopup': 'menu', 'aria-expanded': open, 'aria-describedby': id + '-value',
          onClick: () => setOpen(!open),
        }, h('span', { id: id + '-value' }, label), h(IconChevronDownOutlineRegular, { size: 14 })),
      });
    }

    function checkRow(label, status, ok, detail) {
      return h('li', { className: 'xiaoyuan-row' },
        h('span', null, label),
        h('span', { className: 'xiaoyuan-status' },
          h(StateDot, { state: ok ? 'done' : 'error' }),
          status, detail && ' · ' + detail,
        ),
      );
    }

    function ConnectionSettings({ t, settings, busy, act }) {
      const [checks, setChecks] = useState();
      const [testing, setTesting] = useState(false);
      const { environment, environments, restartRequired, configured, code } = settings;
      const environmentId = 'forge-xiaoyuan-environment';
      const locked = busy || testing;
      const canTest = environments ? environments.includes(environment) : configured;
      const result = checks?.environment === environment ? checks : undefined;
      const bindingHttpError = result && !result.binding.ok && result.binding.httpStatus;
      return h('div', null,
        h('div', { className: 'xiaoyuan-row xiaoyuan-field' },
          environments
            ? h('label', { htmlFor: environmentId }, t('chooseEnvironment'))
            : h('span', null, t('connectionEnvironment')),
          h('div', { className: 'xiaoyuan-controls' },
            environments ? h(ChoiceMenu, {
              id: environmentId, value: environment ?? '', disabled: locked,
              placeholder: t('networkUnknown'),
              items: ['DEV', 'OA'].map((id) => ({ id, label: t(id), disabled: !environments.includes(id) })),
              onSelect: (selected) => {
                setChecks(undefined);
                void act('/environment', { environment: selected });
              },
            }) : h('span', null, t(environment ?? 'networkUnknown')),
            h(Button, {
              variant: 'outline', disabled: locked || !canTest, 'aria-busy': testing,
              onClick: async () => {
                setChecks(undefined);
                setTesting(true);
                try {
                  const next = await act('/test-connection');
                  if (next) setChecks(next);
                } finally {
                  setTesting(false);
                }
              },
            }, t(testing ? 'testing' : 'testConnection')),
          ),
        ),
        restartRequired && h('p', { role: 'status', className: 'xiaoyuan-hint' }, t('restart')),
        code && h('p', { role: 'alert', className: 'xiaoyuan-hint' }, t(errorMessages[code] ?? 'error')),
        h('div', { role: 'status', 'aria-live': 'polite' },
          result && h('ul', { role: 'list', className: 'xiaoyuan-checks' },
            checkRow(t('bindingService'),
              t(bindingHttpError ? 'unexpectedResponse' : result.binding.ok ? 'reachable' : 'unreachable'),
              result.binding.ok, bindingHttpError && `HTTP ${bindingHttpError}`),
            checkRow(t('pulsarPort'), t(result.pulsar.ok ? 'reachable' : 'unreachable'), result.pulsar.ok,
              result.pulsar.total > 1 && `${result.pulsar.reachable}/${result.pulsar.total}`),
          ),
        ),
      );
    }

    function Settings({ t, getWorkspaceHint }) {
      const { view, busy, failure, act } = useChannel();
      const [manualId, setManualId] = useState();
      const [workspaceDraft, setWorkspaceDraft] = useState();
      const [confirmRevoke, setConfirmRevoke] = useState(false);
      const confirmDialogRef = useRef(null);
      const confirmCancelRef = useRef(null);
      useEffect(() => {
        if (!confirmRevoke || typeof document === 'undefined') return undefined;
        const previous = typeof HTMLElement === 'function' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
        (confirmCancelRef.current ?? confirmDialogRef.current)?.focus?.();
        const onKeyDown = (event) => {
          if (event.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape') {
            if (busy) return;
            event.preventDefault();
            setConfirmRevoke(false);
            return;
          }
          if (event.key !== 'Tab' || !confirmDialogRef.current) return;
          const focusable = Array.from(
            confirmDialogRef.current.querySelectorAll('button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
          );
          if (focusable.length === 0) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          const inside = confirmDialogRef.current.contains(document.activeElement);
          if (event.shiftKey && (!inside || document.activeElement === first || document.activeElement === confirmDialogRef.current)) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
            event.preventDefault();
            first.focus();
          }
        };
        document.addEventListener('keydown', onKeyDown, true);
        return () => {
          document.removeEventListener('keydown', onKeyDown, true);
          if (previous?.isConnected) previous.focus();
        };
      }, [confirmRevoke, busy]);
      if (!view) return settingsPage(t,
        h('div', { className: 'xiaoyuan-loading', role: 'status', 'aria-label': t('loading') }),
      );
      const connection = view.connectionSettings;
      const form = connection && h(ConnectionSettings, { t, settings: connection, busy, act });
      if (!view.enabled || connection?.configured === false || connection?.restartRequired) {
        return settingsPage(t, settingsGroup(t('connection'), form,
          !connection?.code && !connection?.restartRequired
            && h('p', { className: 'xiaoyuan-hint' }, t(view.enabled ? 'configure' : 'disabled')),
          failure && h('div', { className: 'xiaoyuan-row' },
            h('span', { role: 'alert' }, t(errorMessages[failure] ?? 'error')),
          ),
        ));
      }

      const beforeManualPairing = view.manualUserIdAllowed && !view.userId;
      const showManualId = view.manualUserIdAllowed && !view.bound && !view.pairing;
      const enteredUserId = (manualId ?? view.userId ?? '').trim();
      const workspaceId = view.workspaceId ?? (beforeManualPairing ? workspaceDraft : undefined) ?? getWorkspaceHint() ?? '';
      const code = failure ?? view.code;
      const [status, dot] = view.pairing ? ['scanning', 'warning']
        : view.online ? ['online', 'done'] : view.bound ? ['bound', 'warning'] : ['unbound', 'idle'];
      const canConnect = !busy && workspaceId !== '' && code !== 'OUTCOME_UNKNOWN'
        && (!showManualId || enteredUserId !== '');
      const choices = view.workspaces ?? [];
      const showStatus = !code || view.botName || view.bound || view.pairing || choices.length > 0;
      const workspace = choices.length > 0 && h('div', { className: 'xiaoyuan-row xiaoyuan-field xiaoyuan-workspace' },
        h('div', { className: 'xiaoyuan-label' },
          h('label', { htmlFor: 'forge-xiaoyuan-workspace' }, t('workspace')),
          h('span', { className: 'xiaoyuan-caption' }, t('workspaceHint')),
        ),
        h(ChoiceMenu, {
          id: 'forge-xiaoyuan-workspace', value: workspaceId, disabled: busy,
          placeholder: t('choose'), items: choices.map(({ id, title }) => ({ id, label: title })),
          onSelect: (selected) => {
            if (beforeManualPairing) setWorkspaceDraft(selected);
            else void act('/workspace', { workspaceId: selected });
          },
        }),
      );

      return settingsPage(t,
        settingsGroup(t('connection'), form, workspace),
        settingsGroup(t('phone'),
          showManualId && h('label', { className: 'xiaoyuan-row xiaoyuan-field' },
            t('enterUserId'),
            h(Input, {
              className: 'xiaoyuan-input', type: 'text', required: true, maxLength: 128, disabled: busy, autoComplete: 'off',
              value: manualId ?? view.userId ?? '',
              onChange: (event) => setManualId(event.target.value),
            }),
          ),
          showStatus && h('div', { className: 'xiaoyuan-row xiaoyuan-field' },
            h('div', { className: 'xiaoyuan-label' },
              view.botName || t('bindingStatus'),
              h('span', { role: 'status', 'aria-label': t('bindingStatus'), className: 'xiaoyuan-status' },
                h(StateDot, { state: dot }),
                t(status),
              ),
            ),
            h('div', { className: 'xiaoyuan-controls' },
              view.pairing && h(Button, {
                variant: 'outline', disabled: busy, onClick: () => { void act('/cancel-pairing'); },
              }, t('cancel')),
              !view.pairing && !view.online && choices.length > 0 && h(Button, {
                variant: 'primary', disabled: !canConnect,
                onClick: async () => {
                  const body = showManualId ? { workspaceId, userId: enteredUserId } : { workspaceId };
                  if (await act('/bind', body)) setManualId(undefined);
                },
              }, t(view.bound ? 'reconnect' : 'connect')),
              view.bound && h(Button, {
                variant: 'outline', disabled: busy,
                onClick: () => setConfirmRevoke(true),
              }, t('revoke')),
            ),
          ),
          confirmRevoke && h('div', {
            className: 'xiaoyuan-modal-backdrop',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': t('revoke'),
            onClick: (event) => {
              if (event.target === event.currentTarget && !busy) setConfirmRevoke(false);
            },
          },
            h('div', { ref: confirmDialogRef, className: 'xiaoyuan-modal', tabIndex: -1 },
              h('h4', null, t('revoke')),
              h('p', null, t('revokeConfirm')),
              h('div', { className: 'xiaoyuan-controls' },
                h(Button, {
                  ref: confirmCancelRef, variant: 'outline', disabled: busy,
                  onClick: () => setConfirmRevoke(false),
                }, t('cancel')),
                h(Button, {
                  variant: 'primary', disabled: busy,
                  onClick: async () => {
                    await act('/revoke');
                    setConfirmRevoke(false);
                  },
                }, t('revoke')),
              ),
            ),
          ),
          code && h('div', { className: 'xiaoyuan-row' },
            h('span', { role: 'alert' }, t(errorMessages[code] ?? 'error')),
            view.code === 'OUTCOME_UNKNOWN' && h(Button, {
              variant: 'outline', disabled: busy, onClick: () => { void act('/review'); },
            }, t('review')),
          ),
          view.pairing && h('div', { className: 'xiaoyuan-pairing' },
            h('img', { src: view.pairing.image, width: 240, height: 240, alt: t('scan') }),
            h('span', null, t('scan')),
          ),
          view.userId && view.botId && h('dl', { className: 'xiaoyuan-identities' },
            !showManualId && h('dt', null, t('userId')),
            !showManualId && h('dd', null, h('code', null, view.userId)),
            h('dt', null, t('botId')),
            h('dd', null, h('code', null, view.botId)),
          ),
        ),
      );
    }

    function apply(ctx) {
      const t = ctx.locale.bind(namespace);
      ctx.effect(() => ctx.locale.register(namespace, { zh, en }), 'forge-xiaoyuan labels');
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'xiaoyuan', order: 55,
        label: () => t('title'), locale: namespace,
        inject: () => ({ t, getWorkspaceHint: () => workspaceHint(ctx) }),
      }, Settings));
      ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
        name: 'settings.section.icon', id: 'xiaoyuan',
      }, ({ size }) => h(IconPaperPlaneOutlineMedium, { size })));
    }

    const inject = ['slots', 'locale'];
    return { apply, inject };
  },
});
