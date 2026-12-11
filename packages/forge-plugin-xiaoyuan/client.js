window.__ModuleLoader__.load({
  id: '@heluo/forge-plugin-xiaoyuan',
  factory(require) {
    // §1 Constants and presentation
    const { createElement: h, useEffect, useRef, useState } = require('react');
    const namespace = 'forge-xiaoyuan';
    const api = '/api/forge-xiaoyuan';
    const zh = {
      title: '小原AI助手', workspace: '工作区', choose: '选择工作区',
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
    const sectionStyle = { display: 'grid', gap: '12px', justifyItems: 'start', alignContent: 'start' };
    const settingsStyle = `
      .forge-xiaoyuan-settings {
        display: grid;
        justify-items: start;
        min-width: 0;
        color: var(--dsw-alias-label-primary);
        font-size: 14px;
        line-height: 22px;
      }
      .forge-xiaoyuan-settings :is(.xiaoyuan-connection, .xiaoyuan-row, .xiaoyuan-identities) {
        box-sizing: border-box;
        width: 100%;
        margin: 0;
        padding: 16px 0;
        border-bottom: 0.5px solid var(--dsw-alias-border-l2);
      }
      .forge-xiaoyuan-settings .xiaoyuan-row {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px 16px;
      }
      .forge-xiaoyuan-settings .xiaoyuan-connection > .xiaoyuan-row { padding: 0; border: 0; }
      .forge-xiaoyuan-settings .xiaoyuan-controls {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        max-width: 100%;
      }
      .forge-xiaoyuan-settings :is(select, input, button) {
        box-sizing: border-box;
        max-width: 100%;
        min-height: 36px;
        padding: 0 14px;
        border: 0;
        border-radius: var(--dsw-radius-md);
        background: var(--dsw-alias-bg-module-platform);
        color: inherit;
        font: inherit;
      }
      .forge-xiaoyuan-settings button {
        border: 0.5px solid var(--dsw-alias-border-l4);
        background: transparent;
      }
      .forge-xiaoyuan-settings > button {
        justify-self: end;
        margin-top: 12px;
      }
      .forge-xiaoyuan-settings :is(select, button):enabled { cursor: pointer; }
      .forge-xiaoyuan-settings :is(select, button):enabled:hover {
        background: var(--dsw-alias-interactive-bg-hover);
      }
      .forge-xiaoyuan-settings :is(select, input, button):focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 2px;
      }
      .forge-xiaoyuan-settings :is(select, input, button):disabled {
        color: var(--dsw-alias-label-tertiary);
      }
      .forge-xiaoyuan-settings .xiaoyuan-select {
        position: relative;
        display: inline-flex;
        min-width: 0;
        max-width: 100%;
      }
      .forge-xiaoyuan-settings .xiaoyuan-select::after {
        content: '';
        position: absolute;
        inset-inline-end: 16px;
        top: 50%;
        width: 6px;
        height: 6px;
        border: solid currentColor;
        border-width: 0 1px 1px 0;
        transform: translateY(-75%) rotate(45deg);
        pointer-events: none;
      }
      .forge-xiaoyuan-settings select {
        appearance: none;
        width: 100%;
        padding-inline-end: 36px;
      }
      .forge-xiaoyuan-settings label.xiaoyuan-row > :is(input, .xiaoyuan-select) { width: min(100%, 220px); }
      .forge-xiaoyuan-settings .xiaoyuan-identities {
        display: grid;
        grid-template-columns: max-content minmax(0, 1fr);
        gap: 6px 16px;
      }
      .forge-xiaoyuan-settings .xiaoyuan-identities dd {
        margin: 0;
        text-align: end;
        overflow-wrap: anywhere;
      }
      .forge-xiaoyuan-settings .xiaoyuan-muted { color: var(--dsw-alias-label-secondary); }
      .forge-xiaoyuan-settings .xiaoyuan-message { margin: 12px 0 0; }
      .forge-xiaoyuan-settings .xiaoyuan-checks {
        margin: 12px 0 0;
        padding: 0 14px;
        border-radius: var(--dsw-radius-md);
        background: var(--dsw-alias-bg-module-platform);
        list-style: none;
        font-size: 13px;
      }
      .forge-xiaoyuan-settings .xiaoyuan-check {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 4px 12px;
        padding: 9px 0;
      }
      .forge-xiaoyuan-settings .xiaoyuan-check + .xiaoyuan-check {
        border-top: 0.5px solid var(--dsw-alias-border-l2);
      }
      .forge-xiaoyuan-settings .xiaoyuan-check-outcome {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        color: var(--dsw-alias-label-secondary);
      }
      .forge-xiaoyuan-settings .xiaoyuan-check-outcome::before {
        content: '';
        width: 6px;
        height: 6px;
        border-radius: 50%;
        background: var(--dsw-alias-state-error-primary);
      }
      .forge-xiaoyuan-settings .xiaoyuan-check-outcome[data-reachable='true']::before {
        background: var(--dsw-alias-state-success-primary);
      }
      .forge-xiaoyuan-settings .xiaoyuan-hint {
        margin: 8px 0 0;
        font-size: 12px;
        color: var(--dsw-alias-label-secondary);
      }
      .forge-xiaoyuan-settings [role='alert'] { color: var(--dsw-alias-state-error-primary); }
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
    function checkRow(label, status, ok, detail) {
      return h('li', { className: 'xiaoyuan-check' },
        h('span', null, label),
        h('span', { className: 'xiaoyuan-check-outcome', 'data-reachable': ok },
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
      return h('div', { className: 'xiaoyuan-connection' },
        h('div', { className: 'xiaoyuan-row' },
          environments
            ? h('label', { htmlFor: environmentId }, t('chooseEnvironment'))
            : h('span', null, t('connectionEnvironment')),
          h('div', { className: 'xiaoyuan-controls' },
            environments ? h('span', { className: 'xiaoyuan-select' },
              h('select', {
                id: environmentId, value: environment ?? '', disabled: locked,
                onChange: (event) => {
                  setChecks(undefined);
                  void act('/environment', { environment: event.target.value });
                },
              },
              ...(environment === null ? [h('option', { value: '', disabled: true }, t('networkUnknown'))] : []),
              ...['DEV', 'OA'].map((id) => h('option', {
                key: id, value: id, disabled: !environments.includes(id),
              }, t(id)))),
            ) : h('span', null, t(environment ?? 'networkUnknown')),
            h('button', {
              type: 'button', disabled: locked || !canTest,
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
        h('div', { role: 'status' },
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
      if (!view) return h('p', { role: 'status' }, t('loading'));
      const connection = view.connectionSettings;
      const form = connection && h(ConnectionSettings, { t, settings: connection, busy, act });
      const section = { className: 'forge-xiaoyuan-settings', 'aria-label': t('title') };
      if (!view.enabled || connection?.configured === false || connection?.restartRequired) {
        return h('section', section,
          form,
          !connection?.code && !connection?.restartRequired
            && h('p', { className: 'xiaoyuan-message' }, t(view.enabled ? 'configure' : 'disabled')),
          failure && h('p', { role: 'alert', className: 'xiaoyuan-message' }, t(errorMessages[failure] ?? 'error')),
          h('style', null, settingsStyle),
        );
      }

      const beforeManualPairing = view.manualUserIdAllowed && !view.userId;
      const showManualId = view.manualUserIdAllowed && !view.bound && !view.pairing;
      const enteredUserId = (manualId ?? view.userId ?? '').trim();
      const workspaceId = view.workspaceId ?? (beforeManualPairing ? workspaceDraft : undefined) ?? getWorkspaceHint() ?? '';
      const code = failure ?? view.code;
      const status = view.online ? 'online' : view.bound ? 'bound' : 'unbound';
      const canConnect = !busy && workspaceId !== '' && code !== 'OUTCOME_UNKNOWN'
        && (!showManualId || enteredUserId !== '');
      const choices = view.workspaces ?? [];
      return h('section', section,
        form,
        view.botName && h('strong', { className: 'xiaoyuan-message' }, view.botName),
        h('p', { role: 'status', className: 'xiaoyuan-row' },
          h('span', null, t('bindingStatus')),
          h('span', { className: 'xiaoyuan-muted' }, t(status)),
        ),
        view.userId && view.botId && h('dl', { className: 'xiaoyuan-identities' },
          !showManualId && h('dt', null, t('userId')),
          !showManualId && h('dd', null, h('code', null, view.userId)),
          h('dt', null, t('botId')),
          h('dd', null, h('code', null, view.botId)),
        ),
        code && h('p', { role: 'alert', className: 'xiaoyuan-message' }, t(errorMessages[code] ?? 'error')),
        view.code === 'OUTCOME_UNKNOWN' && h('button', {
          type: 'button', disabled: busy,
          onClick: () => { void act('/review'); },
        }, t('review')),
        showManualId && h('label', { className: 'xiaoyuan-row' },
          t('enterUserId'),
          h('input', {
            type: 'text', required: true, maxLength: 128, disabled: busy, autoComplete: 'off',
            value: manualId ?? view.userId ?? '',
            onChange: (event) => setManualId(event.target.value),
          }),
        ),
        choices.length > 0 && h('label', { className: 'xiaoyuan-row' },
          t('workspace'),
          h('span', { className: 'xiaoyuan-select' },
            h('select', {
              value: workspaceId, disabled: busy,
              onChange: (event) => {
                const selected = event.target.value;
                if (beforeManualPairing) setWorkspaceDraft(selected);
                else void act('/workspace', { workspaceId: selected });
              },
            }, h('option', { value: '', disabled: true }, t('choose')),
            ...choices.map(({ id, title }) => h('option', { key: id, value: id }, title))),
          ),
        ),
        view.pairing && h('div', { style: sectionStyle, className: 'xiaoyuan-message' },
          h('img', { src: view.pairing.image, width: 180, height: 180, alt: t('scan') }),
          h('span', null, t('scan')),
          h('button', { type: 'button', disabled: busy, onClick: () => { void act('/cancel-pairing'); } }, t('cancel')),
        ),
        !view.pairing && !view.online && choices.length > 0 && h('button', {
          type: 'button', disabled: !canConnect,
          onClick: async () => {
            const body = showManualId ? { workspaceId, userId: enteredUserId } : { workspaceId };
            if (await act('/bind', body)) setManualId(undefined);
          },
        }, t(view.bound ? 'reconnect' : 'connect')),
        view.bound && h('button', {
          type: 'button', disabled: busy,
          onClick: async () => {
            if (window.confirm(t('revokeConfirm'))) await act('/revoke');
          },
        }, t('revoke')),
        h('style', null, settingsStyle),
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
    }

    const inject = ['slots', 'locale'];
    return { apply, inject };
  },
});
