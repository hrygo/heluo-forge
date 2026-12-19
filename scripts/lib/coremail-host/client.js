window.__ModuleLoader__.load({
  id: '@heluo/forge-enterprise-bundle',
  factory(require) {
    const React = require('react');
    const MODULE_ID = 'dsh-coremail';
    const DISCOVERY = '/api/forge-coremail/client';
    const ONBOARDING_STATUS_ENDPOINT = '/api/forge-coremail/status';
    const ONBOARDING_CONNECT_ENDPOINT = '/api/forge-coremail/connect';
    const MANAGED_PATH = /^\/api\/dsh-mail\/managed-client\/[a-f0-9]{48}\.js$/u;
    const SETUP_URL = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/coremail\/connect#[a-f0-9]{64}$/u;
    const SETUP_TTL_MS = 5 * 60_000;
    const POLL_MS = 3_000;
    const ONBOARDING_POLL_MS = 1_500;

    // §1. Same-origin transport and the vendor's Client registration
    async function request(sessionId, method, signal, action) {
      try {
        const query = new URLSearchParams({ session: sessionId });
        if (action) query.set('action', action);
        return await fetch(`${DISCOVERY}?${query}`, {
          method,
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(POLL_MS)])
            : AbortSignal.timeout(POLL_MS),
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          headers: { 'x-forge-coremail-session': '1', accept: 'application/json' },
        });
      } catch (error) {
        // The optional service can be unreachable, timed out, or superseded by navigation.
        if (signal?.aborted || error instanceof TypeError || error?.name === 'TimeoutError') return null;
        throw error;
      }
    }

    async function fetchOnboardingJson(url, { method = 'GET', body, signal } = {}) {
      try {
        const response = await fetch(url, {
          method,
          signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(POLL_MS)])
            : AbortSignal.timeout(POLL_MS),
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          headers: {
            'x-forge-coremail-session': '1',
            accept: 'application/json',
            ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (!response.ok) return null;
        return await response.json().catch(() => null);
      } catch (error) {
        if (signal?.aborted || error instanceof TypeError || error?.name === 'TimeoutError') return null;
        return null;
      }
    }

    function setupState(payload) {
      if (payload?.setup !== true) return null;
      const repair = payload.repair === true;
      if (payload.url === undefined) {
        return { kind: payload.pending === true ? 'pending' : 'ready', repair };
      }
      const { expiresAt, url } = payload;
      const address = typeof url === 'string' && SETUP_URL.exec(url);
      if (!address || Number(address[1]) > 65_535 || !Number.isSafeInteger(expiresAt)) return null;
      const remaining = expiresAt - Date.now();
      if (remaining <= 0 || remaining > SETUP_TTL_MS) return null;
      return { kind: 'link', url, expiresAt, repair };
    }

    function loadScript(url, cancellation) {
      const signal = AbortSignal.any([cancellation, AbortSignal.timeout(POLL_MS)]);
      return new Promise((resolve, reject) => {
        if (signal.aborted) { resolve(false); return; }
        const script = document.createElement('script');
        script.src = url;
        const cleanup = () => {
          signal.removeEventListener('abort', abort);
          script.onload = script.onerror = null;
          script.remove();
        };
        function abort() {
          // The browser skips execution when the script no longer belongs to its preparation document.
          document.implementation.createHTMLDocument().adoptNode(script);
          cleanup();
          resolve(false);
        }
        script.onload = () => { cleanup(); resolve(true); };
        script.onerror = () => { cleanup(); reject(new Error('Coremail Client unavailable')); };
        signal.addEventListener('abort', abort, { once: true });
        document.head.append(script);
      });
    }

    // §2. Session-owned slot effects
    function sessionPlugin(plugin, sessionId, main, signal) {
      const subscribe = (listener) => {
        signal.addEventListener('abort', listener, { once: true });
        return () => signal.removeEventListener('abort', listener);
      };
      const isActive = () => !signal.aborted;
      return {
        name: 'coremail-managed-client',
        inject: plugin.inject,
        apply(scoped) {
          // The composer slot also appears in embedded conversations in the same window.
          const slots = scoped.slots;
          plugin.apply({
            effect: scoped.effect.bind(scoped),
            locale: scoped.locale,
            slots: {
              inject: slots.inject.bind(slots),
              register(options, Component) {
                return slots.register(options, function CoremailSessionEntry(props) {
                  const selected = React.useSyncExternalStore(main.subscribe, main.getSnapshot);
                  const active = React.useSyncExternalStore(subscribe, isActive);
                  const inSession = options.name !== 'conversation.input.left' || props.sessionId === sessionId;
                  return active && selected.key === sessionId && inSession ? React.createElement(Component, props) : null;
                });
              },
            },
          });
        },
      };
    }

    // §3. First connection, onboarding step 3 card, and main workspace panel
    const COPY = {
      zh: {
        nav: '邮件',
        connectTitle: '连接企业邮箱',
        reconnectTitle: '重新登录企业邮箱',
        connectDesc: '完成首次登录后，即可在小原 Work 内直接收发邮件、查看日程并一键将邮件交给小原分析。',
        reconnectDesc: '企业邮箱会话已失效或需要重新验证，点击下方按钮在内置登录窗口完成验证后将自动恢复。',
        connect: '连接企业邮箱',
        reconnect: '重新登录企业邮箱',
        pending: '正在连接企业邮箱，请在弹出的登录窗口中完成验证…',
        activating: '正在启动企业邮箱工作台…',
        standbyDesc: '点击下方按钮或左侧「邮件」即可按需激活企业邮箱工作台。',
        activate: '打开企业邮箱',
        resuming: '正在检查连接…',
        cancelling: '正在取消…',
        open: '打开连接页',
        resume: '完成后继续',
        cancel: '取消',
        onboardingTitle: '企业邮箱',
        onboardingPrompt: '检测到企业邮箱可访问，是否同时连接邮件系统？',
        onboardingConnected: '企业邮箱已连接，进入工作区后可直接使用左侧「邮件」工作台。',
        onboardingConnecting: '请在弹出的企业邮箱登录窗口中完成验证，完成后将自动保存会话。',
        onboardingBadgeReady: '已连接',
        onboardingBadgeConnecting: '连接中…',
        onboardingBadgePending: '待连接',
        onboardingBadgeRepair: '需重登',
        onboardingCancel: '取消连接',
        onboardingError: '连接请求暂时无法完成，可稍后在工作区左侧「邮件」中连接。',
      },
      en: {
        nav: 'Mail',
        connectTitle: 'Connect Enterprise Mail',
        reconnectTitle: 'Sign in to Enterprise Mail Again',
        connectDesc: 'Connect your mailbox to read, send, and hand off emails to XiaoYuan directly inside XiaoYuan Work.',
        reconnectDesc: 'Your mailbox session expired or requires verification. Sign in again in the built-in login window to resume.',
        connect: 'Connect Enterprise Mail',
        reconnect: 'Sign in Again',
        pending: 'Connecting enterprise mail, please finish signing in…',
        activating: 'Starting enterprise mail workspace…',
        standbyDesc: 'Click below to activate the enterprise mail workspace on demand.',
        activate: 'Open Enterprise Mail',
        resuming: 'Checking connection…',
        cancelling: 'Cancelling…',
        open: 'Open connection page',
        resume: 'Continue after connecting',
        cancel: 'Cancel',
        onboardingTitle: 'Enterprise Mail',
        onboardingPrompt: 'Enterprise mail is reachable. Connect your mailbox now?',
        onboardingConnected: 'Enterprise mail is connected and ready in the left Mail workspace.',
        onboardingConnecting: 'Finish signing in within the enterprise mail login window to save your session.',
        onboardingBadgeReady: 'Connected',
        onboardingBadgeConnecting: 'Connecting…',
        onboardingBadgePending: 'Not connected',
        onboardingBadgeRepair: 'Sign in required',
        onboardingCancel: 'Cancel',
        onboardingError: 'Unable to connect right now. You can connect later from the Mail tab.',
      },
    };
    const BUTTON_STYLE = {
      font: 'inherit', color: 'inherit', background: 'transparent', border: '1px solid currentColor',
      borderRadius: '8px', padding: '3px 7px', cursor: 'pointer',
    };
    const PRIMARY_BUTTON_STYLE = {
      appearance: 'none',
      border: '1px solid transparent',
      borderRadius: 'var(--dsw-radius-md, 8px)',
      background: 'var(--dsw-alias-state-business-primary, #2563eb)',
      color: '#ffffff',
      font: 'inherit',
      fontWeight: 600,
      padding: '8px 16px',
      cursor: 'pointer',
    };
    const SECONDARY_BUTTON_STYLE = {
      appearance: 'none',
      border: '1px solid var(--dsw-alias-border-l2, #cbd5e1)',
      borderRadius: 'var(--dsw-radius-md, 8px)',
      background: 'var(--dsw-alias-bg-layer-1, transparent)',
      color: 'var(--dsw-alias-label-primary, inherit)',
      font: 'inherit',
      fontWeight: 500,
      padding: '8px 14px',
      cursor: 'pointer',
    };

    function onboardingCardComponent(locale) {
      const subscribeLocale = (listener) => locale?.subscribe?.(listener) ?? (() => {});
      const language = () => (locale?.getLocale?.()?.active?.startsWith('en') ? 'en' : 'zh');
      const h = React.createElement;
      return function CoremailOnboardingCard(props) {
        const sessionReady = props?.sessionReady === true;
        const closing = props?.closing === true;
        const copy = COPY[React.useSyncExternalStore(subscribeLocale, language)];
        const [status, setStatus] = React.useState(null);
        const [busy, setBusy] = React.useState(false);
        const [errorNotice, setErrorNotice] = React.useState(null);

        React.useEffect(() => {
          if (!sessionReady) return undefined;
          let active = true;
          const controller = new AbortController();
          const load = async () => {
            const payload = await fetchOnboardingJson(ONBOARDING_STATUS_ENDPOINT, { signal: controller.signal });
            if (active && payload) setStatus(payload);
          };
          void load();
          return () => {
            active = false;
            controller.abort();
          };
        }, [sessionReady]);

        React.useEffect(() => {
          if (!sessionReady || status?.state !== 'connecting') return undefined;
          let active = true;
          const controller = new AbortController();
          const timer = setInterval(() => {
            void fetchOnboardingJson(ONBOARDING_STATUS_ENDPOINT, { signal: controller.signal }).then((payload) => {
              if (active && payload) setStatus(payload);
            });
          }, ONBOARDING_POLL_MS);
          return () => {
            active = false;
            controller.abort();
            clearInterval(timer);
          };
        }, [sessionReady, status?.state]);

        if (!sessionReady || !status?.available || !status?.reachable) return null;

        const isConnected = status.state === 'connected';
        const isConnecting = status.state === 'connecting';
        const isRepair = status.state === 'login_required';
        const badgeText = isConnected
          ? copy.onboardingBadgeReady
          : isConnecting
            ? copy.onboardingBadgeConnecting
            : isRepair
              ? copy.onboardingBadgeRepair
              : copy.onboardingBadgePending;

        const onConnect = async () => {
          if (busy || closing || isConnecting) return;
          setBusy(true);
          setErrorNotice(null);
          const reply = await fetchOnboardingJson(ONBOARDING_CONNECT_ENDPOINT, {
            method: 'POST',
            body: { action: 'connect' },
          });
          setBusy(false);
          if (!reply?.ok) {
            setErrorNotice(copy.onboardingError);
            return;
          }
          setStatus((current) => ({ ...(current ?? {}), state: 'connecting' }));
        };

        const onCancel = async () => {
          if (busy || closing) return;
          setBusy(true);
          setErrorNotice(null);
          await fetchOnboardingJson(ONBOARDING_CONNECT_ENDPOINT, {
            method: 'POST',
            body: { action: 'cancel' },
          });
          const refreshed = await fetchOnboardingJson(`${ONBOARDING_STATUS_ENDPOINT}?refresh=1`);
          setBusy(false);
          if (refreshed) setStatus(refreshed);
        };

        const hintSuffix = !isConnected && typeof status.accountHint === 'string' && status.accountHint
          ? ` (${status.accountHint})`
          : '';

        return h('div', {
          'data-coremail-onboarding-card': '1',
          style: {
            border: '1px solid var(--dsw-alias-border-l1, #e2e8f0)',
            borderRadius: 'var(--dsw-radius-md, 10px)',
            background: 'var(--dsw-alias-bg-layer-2, rgba(148, 163, 184, 0.08))',
            padding: '12px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          },
        },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
          h('span', { style: { fontWeight: 600, fontSize: '13px' } }, copy.onboardingTitle),
          h('span', {
            className: `fiam-badge fiam-badge-${isConnected ? 'success' : isConnecting ? 'authenticating' : 'warn'}`,
          }, badgeText)),
        h('p', { style: { margin: 0, fontSize: '12px', color: 'var(--dsw-alias-label-secondary, inherit)' } },
          (isConnected ? copy.onboardingConnected : isConnecting ? copy.onboardingConnecting : copy.onboardingPrompt) + hintSuffix),
        !isConnected && h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          isConnecting
            ? h('button', {
              type: 'button',
              disabled: busy || closing,
              style: { ...SECONDARY_BUTTON_STYLE, padding: '5px 12px', fontSize: '12px' },
              onClick: onCancel,
            }, copy.onboardingCancel)
            : h('button', {
              type: 'button',
              className: 'forge-iam-primary',
              disabled: busy || closing,
              style: { ...PRIMARY_BUTTON_STYLE, padding: '6px 14px', fontSize: '12px' },
              onClick: onConnect,
            }, isRepair ? copy.reconnect : copy.connect)),
        errorNotice && h('div', {
          role: 'status',
          style: { fontSize: '12px', color: 'var(--dsw-alias-state-warn-primary, #b45309)' },
        }, errorNotice));
      };
    }

    function mainPanelComponent(locale, subscribe, getSnapshot, submit, open, onIframeLoad, onActivateStandby) {
      const subscribeLocale = (listener) => locale?.subscribe?.(listener) ?? (() => {});
      const language = () => (locale?.getLocale?.()?.active?.startsWith('en') ? 'en' : 'zh');
      const h = React.createElement;
      return function CoremailMainPanel() {
        const panel = React.useSyncExternalStore(subscribe, getSnapshot);
        const copy = COPY[React.useSyncExternalStore(subscribeLocale, language)];
        if (!panel || panel.mode === 'hidden') return null;
        if (panel.mode === 'standby') {
          return h('div', {
            'data-coremail-standby-panel': '1',
            style: {
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '24px',
              boxSizing: 'border-box',
            },
          },
          h('div', {
            style: {
              width: 'min(480px, 100%)',
              background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
              color: 'var(--dsw-alias-label-primary, inherit)',
              border: '1px solid var(--dsw-alias-border-l1, #e2e8f0)',
              borderRadius: 'var(--dsw-radius-lg, 14px)',
              padding: '28px',
              boxShadow: 'var(--dsw-elevation-panel, 0 8px 24px rgba(15, 23, 42, 0.08))',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            },
          },
          h('h2', { style: { margin: 0, fontSize: '20px', fontWeight: 600 } }, copy.nav),
          h('p', { style: { margin: 0, fontSize: '14px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary, inherit)' } },
            panel.standbyActivating ? copy.activating : copy.standbyDesc),
          panel.standbyActivating
            ? h('span', { role: 'status', style: { fontSize: '13px', color: 'var(--dsw-alias-label-secondary, inherit)' } }, copy.activating)
            : h('div', { style: { display: 'flex', gap: '10px', marginTop: '4px' } },
              h('button', {
                type: 'button',
                className: 'forge-iam-primary',
                style: PRIMARY_BUTTON_STYLE,
                onClick: onActivateStandby,
              }, copy.activate))));
        }
        if (panel.mode === 'connected') {
          return h('div', {
            'data-coremail-workspace': '1',
            style: { position: 'relative', width: '100%', height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column' },
          },
          panel.repairConnecting && h('div', {
            role: 'status',
            style: {
              padding: '8px 14px',
              fontSize: '12px',
              background: 'var(--dsw-alias-bg-layer-2, #f8fafc)',
              borderBottom: '1px solid var(--dsw-alias-border-l1, #e2e8f0)',
            },
          }, copy.pending),
          h('iframe', {
            'data-coremail-panel': '1',
            title: copy.nav,
            src: '/api/dsh-mail/app/?embed=dsh',
            onLoad: onIframeLoad,
            style: {
              width: '100%',
              height: '100%',
              flex: 1,
              border: 0,
              display: 'block',
              background: 'var(--dsw-alias-bg-layer-1, transparent)',
            },
          }));
        }
        const view = panel.setupView;
        if (!view) return null;
        const status = view.action === 'resume' ? copy.resuming : view.action === 'cancel' ? copy.cancelling : copy.pending;
        return h('div', {
          'data-coremail-setup-panel': '1',
          style: {
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
            boxSizing: 'border-box',
          },
        },
        h('div', {
          style: {
            width: 'min(480px, 100%)',
            background: 'var(--dsw-alias-bg-layer-1, #ffffff)',
            color: 'var(--dsw-alias-label-primary, inherit)',
            border: '1px solid var(--dsw-alias-border-l1, #e2e8f0)',
            borderRadius: 'var(--dsw-radius-lg, 14px)',
            padding: '28px',
            boxShadow: 'var(--dsw-elevation-panel, 0 8px 24px rgba(15, 23, 42, 0.08))',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
          },
        },
        h('h2', { style: { margin: 0, fontSize: '20px', fontWeight: 600 } }, view.repair ? copy.reconnectTitle : copy.connectTitle),
        h('p', { style: { margin: 0, fontSize: '14px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary, inherit)' } },
          view.repair ? copy.reconnectDesc : copy.connectDesc),
        view.kind === 'ready'
          ? h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '4px' } },
            h('button', {
              type: 'button',
              className: 'forge-iam-primary',
              style: PRIMARY_BUTTON_STYLE,
              onClick: () => submit('connect', view),
            }, view.repair ? copy.reconnect : copy.connect))
          : h('div', {
            role: 'group',
            'aria-label': copy.nav,
            style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px', marginTop: '4px' },
          },
          view.kind === 'link'
            ? h(React.Fragment, null,
              h('button', { type: 'button', style: PRIMARY_BUTTON_STYLE, onClick: () => open(view) }, copy.open),
              h('button', { type: 'button', style: SECONDARY_BUTTON_STYLE, onClick: () => submit('resume', view) }, copy.resume))
            : h('span', { role: 'status', style: { fontSize: '13px', color: 'var(--dsw-alias-label-secondary, inherit)' } }, status),
          !view.action && h('button', { type: 'button', style: SECONDARY_BUTTON_STYLE, onClick: () => submit('cancel', view) }, copy.cancel))));
      };
    }

    // §4. Agent handoff controller (CORP-DSH-DESIGN-032H)
    const COREMAIL_PANEL_ID = 'coremail-host';
    const HANDOFF_PROTOCOL = 'heluo-dsh-mail/v1';
    const HANDOFF_SOURCE_KINDS = new Set(['email', 'thread', 'attachment', 'all_attachments', 'daily_schedule']);
    const MAX_HANDOFF_PROMPT_CHARS = 16_384;
    const MAX_HANDOFF_TITLE_CHARS = 120;
    const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069]/gu;
    const MOUNT_RETRY_DELAYS_MS = [30, 80, 160, 300, 500];
    const MOUNT_HARD_TIMEOUT_MS = 800;
    const TOAST_DISMISS_MS = 3_500;

    function stripBidi(text) {
      return String(text ?? '').replace(BIDI_CONTROL_RE, '');
    }

    function sanitizeTitle(raw) {
      return stripBidi(raw).trim().slice(0, MAX_HANDOFF_TITLE_CHARS);
    }

    function isPlainObject(value) {
      return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
    }

    function readDraftFromFace(face) {
      const candidates = [
        face?.state?.getSnapshot?.()?.draft,
        face?.getDraft?.(),
        face?.getValue?.(),
        face?.draft,
        face?.value,
      ];
      for (const candidate of candidates) {
        if (typeof candidate === 'string') {
          return { canReadDraft: true, existing: candidate };
        }
      }
      return { canReadDraft: false, existing: '' };
    }

    function resolveComposerFace({ sidebarRight, conversation, sessions }) {
      const activeSessionId = sidebarRight?.mounted?.getSnapshot?.() ?? null;
      if (typeof conversation?.input?.for === 'function' && activeSessionId) {
        const binding = sessions?.binding?.(activeSessionId);
        if (binding?.ctx) {
          const face = conversation.input.for(binding.ctx);
          if (typeof face?.setDraft === 'function') {
            return { face, activeSessionId };
          }
        }
      }
      if (typeof conversation?.input?.setDraft === 'function') {
        return { face: conversation.input, activeSessionId };
      }
      return { face: null, activeSessionId };
    }

    function createAgentHandoffController({
      getIframeWindow = () => null,
      getTargetOrigin = () => (typeof window !== 'undefined' ? window.location.origin : ''),
      isActive = () => true,
      layout = null,
      sidebarRight = null,
      conversation = null,
      sessions = null,
      getLayout = null,
      getSidebarRight = null,
      getConversation = null,
      getSessions = null,
      bridge = null,
      writeClipboard = async (text) => navigator.clipboard.writeText(text),
      scheduleTimer = setTimeout,
      cancelTimer = clearTimeout,
      requestFrame = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (cb) => scheduleTimer(cb, 16),
      cancelFrame = typeof cancelAnimationFrame === 'function'
        ? cancelAnimationFrame
        : (id) => cancelTimer(id),
    } = {}) {
      const readLayout = () => (typeof getLayout === 'function' ? getLayout() : layout);
      const readSidebarRight = () => (typeof getSidebarRight === 'function' ? getSidebarRight() : sidebarRight);
      const readConversation = () => (typeof getConversation === 'function' ? getConversation() : conversation);
      const readSessions = () => (typeof getSessions === 'function' ? getSessions() : sessions);
      let disposed = false;
      let inFlight = false;
      let lastMailContext = null;
      let overlayState = null;
      let toastTimer = null;
      let activeAbort = null;
      const overlayListeners = new Set();

      function emitOverlay(next) {
        overlayState = next;
        for (const listener of overlayListeners) listener();
      }

      function clearToastTimer() {
        if (toastTimer !== null) {
          cancelTimer(toastTimer);
          toastTimer = null;
        }
      }

      function postToIframe(payload) {
        const targetWindow = getIframeWindow();
        const targetOrigin = getTargetOrigin();
        if (!targetWindow || typeof targetWindow.postMessage !== 'function' || !targetOrigin) return false;
        targetWindow.postMessage(payload, targetOrigin);
        return true;
      }

      function postResult(requestId, result) {
        postToIframe({
          protocol: HANDOFF_PROTOCOL,
          type: 'handoffToAgentResult',
          requestId,
          ...result,
        });
      }

      function returnToMail() {
        readLayout()?.selectPanel?.(COREMAIL_PANEL_ID);
        if (lastMailContext?.emailId != null) {
          bridge?.navigateToMail?.({ emailId: lastMailContext.emailId });
        }
        clearToastTimer();
        if (overlayState?.kind === 'toast') {
          emitOverlay(null);
        }
      }

      function showToast(message) {
        clearToastTimer();
        emitOverlay({
          kind: 'toast',
          message,
          canReturnToMail: true,
          onReturnToMail: returnToMail,
          onDismiss: () => {
            clearToastTimer();
            if (overlayState?.kind === 'toast') emitOverlay(null);
          },
        });
        toastTimer = scheduleTimer(() => {
          toastTimer = null;
          if (overlayState?.kind === 'toast') emitOverlay(null);
        }, TOAST_DISMISS_MS);
      }

      async function fallbackToClipboardOrBox(prompt, { signal }) {
        if (signal.aborted || !isActive()) return 'revoked';
        try {
          await writeClipboard(prompt);
          if (signal.aborted || !isActive()) return 'revoked';
          showToast('对话输入框暂不可用，已复制到剪贴板');
          return 'clipboard';
        } catch {
          if (signal.aborted || !isActive()) return 'revoked';
          return await new Promise((resolve) => {
            const onAbort = () => {
              if (overlayState?.kind === 'manual_copy') emitOverlay(null);
              resolve('revoked');
            };
            signal.addEventListener('abort', onAbort, { once: true });
            emitOverlay({
              kind: 'manual_copy',
              prompt,
              onClose: () => {
                signal.removeEventListener('abort', onAbort);
                emitOverlay(null);
                resolve('manual_closed');
              },
            });
          });
        }
      }

      function askConflictChoice({ canReadDraft, existing, title }, signal) {
        return new Promise((resolve) => {
          if (signal.aborted || !isActive()) {
            resolve('revoked');
            return;
          }
          const onAbort = () => {
            if (overlayState?.kind === 'confirm') emitOverlay(null);
            resolve('revoked');
          };
          signal.addEventListener('abort', onAbort, { once: true });
          emitOverlay({
            kind: 'confirm',
            canReadDraft,
            canAppendDraft: canReadDraft,
            title: sanitizeTitle(title),
            existingPreview: stripBidi(existing).slice(0, 120),
            onChoose: (choice) => {
              signal.removeEventListener('abort', onAbort);
              emitOverlay(null);
              resolve(choice);
            },
          });
        });
      }

      function waitForComposerFace(signal) {
        return new Promise((resolve) => {
          if (signal.aborted || !isActive()) {
            resolve({ status: 'revoked', face: null });
            return;
          }
          const timers = [];
          let rafId = null;
          let unsubMount = null;
          let sessionCreateAttempted = false;
          let settled = false;

          const finish = (outcome) => {
            if (settled) return;
            settled = true;
            signal.removeEventListener('abort', onAbort);
            if (rafId !== null) cancelFrame(rafId);
            for (const t of timers) cancelTimer(t);
            unsubMount?.();
            resolve(outcome);
          };

          const onAbort = () => finish({ status: 'revoked', face: null });
          signal.addEventListener('abort', onAbort, { once: true });

          const attempt = async () => {
            if (settled) return;
            if (signal.aborted || !isActive()) {
              finish({ status: 'revoked', face: null });
              return;
            }
            const currentSidebarRight = readSidebarRight();
            const currentConversation = readConversation();
            const currentSessions = readSessions();
            const resolved = resolveComposerFace({
              sidebarRight: currentSidebarRight,
              conversation: currentConversation,
              sessions: currentSessions,
            });
            if (resolved.face) {
              finish({ status: 'ready', face: resolved.face });
              return;
            }
            if (!resolved.activeSessionId && !sessionCreateAttempted && typeof currentSessions?.create === 'function') {
              sessionCreateAttempted = true;
              try {
                await Promise.resolve(currentSessions.create());
              } catch {
                // Ignore session creation errors and continue waiting for mount.
              }
              if (settled) return;
              if (signal.aborted || !isActive()) {
                finish({ status: 'revoked', face: null });
                return;
              }
              const retryResolved = resolveComposerFace({
                sidebarRight: readSidebarRight(),
                conversation: readConversation(),
                sessions: readSessions(),
              });
              if (retryResolved.face) {
                finish({ status: 'ready', face: retryResolved.face });
              }
            }
          };

          unsubMount = readSidebarRight()?.mounted?.subscribe?.(() => { void attempt(); }) ?? null;
          rafId = requestFrame(() => {
            rafId = null;
            void attempt();
          });
          for (const delay of MOUNT_RETRY_DELAYS_MS) {
            timers.push(scheduleTimer(() => { void attempt(); }, delay));
          }
          timers.push(scheduleTimer(() => {
            finish({ status: 'timeout', face: null });
          }, MOUNT_HARD_TIMEOUT_MS));
        });
      }

      async function runHandoff(requestId, prompt, meta) {
        const abortController = new AbortController();
        activeAbort = abortController;
        const { signal } = abortController;

        try {
          let chosenMode = null;
          const initialResolved = resolveComposerFace({
            sidebarRight: readSidebarRight(),
            conversation: readConversation(),
            sessions: readSessions(),
          });
          if (initialResolved.face) {
            const draftInfo = readDraftFromFace(initialResolved.face);
            if (!draftInfo.canReadDraft || draftInfo.existing.trim().length > 0) {
              postToIframe({
                protocol: HANDOFF_PROTOCOL,
                type: 'handoffToAgentAck',
                requestId,
                status: 'awaiting_confirmation',
              });
              const choice = await askConflictChoice({
                canReadDraft: draftInfo.canReadDraft,
                existing: draftInfo.existing,
                title: meta.title ?? '',
              }, signal);
              if (choice === 'revoked' || !isActive() || signal.aborted) {
                postResult(requestId, { ok: false, delivery: 'rejected', reason: 'GRANT_REVOKED' });
                return;
              }
              if (choice === 'cancel') {
                postResult(requestId, { ok: false, delivery: 'cancelled', reason: 'USER_CANCELLED' });
                return;
              }
              if (choice === 'clipboard') {
                const fb = await fallbackToClipboardOrBox(prompt, { signal });
                if (fb === 'revoked') {
                  postResult(requestId, { ok: false, delivery: 'rejected', reason: 'GRANT_REVOKED' });
                } else {
                  postResult(requestId, { ok: true, delivery: 'clipboard_fallback' });
                }
                return;
              }
              chosenMode = choice === 'append' && draftInfo.canReadDraft ? 'append' : 'replace';
            } else {
              chosenMode = 'replace';
              postToIframe({
                protocol: HANDOFF_PROTOCOL,
                type: 'handoffToAgentAck',
                requestId,
                status: 'accepted',
              });
            }
          } else {
            postToIframe({
              protocol: HANDOFF_PROTOCOL,
              type: 'handoffToAgentAck',
              requestId,
              status: 'accepted',
            });
          }

          if (!isActive() || signal.aborted) {
            postResult(requestId, { ok: false, delivery: 'rejected', reason: 'GRANT_REVOKED' });
            return;
          }

          lastMailContext = meta.emailId != null || meta.threadId
            ? { emailId: meta.emailId, threadId: meta.threadId }
            : null;
          readLayout()?.selectPanel?.(null);

          const waitResult = await waitForComposerFace(signal);
          if (waitResult.status === 'revoked' || !isActive() || signal.aborted) {
            postResult(requestId, { ok: false, delivery: 'rejected', reason: 'GRANT_REVOKED' });
            return;
          }
          if (!waitResult.face) {
            const fb = await fallbackToClipboardOrBox(prompt, { signal });
            if (fb === 'revoked') {
              postResult(requestId, { ok: false, delivery: 'rejected', reason: 'GRANT_REVOKED' });
            } else {
              postResult(requestId, {
                ok: true,
                delivery: 'clipboard_fallback',
                reason: 'COMPOSER_UNAVAILABLE',
              });
            }
            return;
          }

          const face = waitResult.face;
          const postMountDraft = readDraftFromFace(face);
          if (chosenMode === null) {
            if (!postMountDraft.canReadDraft || postMountDraft.existing.trim().length > 0) {
              const choice = await askConflictChoice({
                canReadDraft: postMountDraft.canReadDraft,
                existing: postMountDraft.existing,
                title: meta.title ?? '',
              }, signal);
              if (choice === 'revoked' || !isActive() || signal.aborted) {
                postResult(requestId, { ok: false, delivery: 'rejected', reason: 'GRANT_REVOKED' });
                return;
              }
              if (choice === 'cancel') {
                showToast('已取消填入草稿');
                postResult(requestId, { ok: false, delivery: 'cancelled', reason: 'USER_CANCELLED' });
                return;
              }
              if (choice === 'clipboard') {
                const fb = await fallbackToClipboardOrBox(prompt, { signal });
                if (fb === 'revoked') {
                  postResult(requestId, { ok: false, delivery: 'rejected', reason: 'GRANT_REVOKED' });
                } else {
                  postResult(requestId, { ok: true, delivery: 'clipboard_fallback' });
                }
                return;
              }
              chosenMode = choice === 'append' && postMountDraft.canReadDraft ? 'append' : 'replace';
            } else {
              chosenMode = 'replace';
            }
          }

          if (!isActive() || signal.aborted) {
            postResult(requestId, { ok: false, delivery: 'rejected', reason: 'GRANT_REVOKED' });
            return;
          }

          const nextText = chosenMode === 'append' && postMountDraft.canReadDraft
            ? `${postMountDraft.existing.replace(/\s+$/u, '')}\n\n${prompt}`
            : prompt;

          face.setDraft(nextText);
          face.persistDraft?.();
          face.focus?.();

          const feedback = '已将邮件分析指令填入草稿箱，请确认目标会话并审阅后手动发送';
          face.notify?.('info', feedback);
          showToast(feedback);
          postResult(requestId, { ok: true, delivery: 'draft', mode: chosenMode });
        } finally {
          if (activeAbort === abortController) {
            activeAbort = null;
            inFlight = false;
          }
        }
      }

      function handleMessage(event) {
        if (disposed) return false;
        const targetOrigin = getTargetOrigin();
        const iframeWindow = getIframeWindow();
        if (!targetOrigin || event?.origin !== targetOrigin || event?.source !== iframeWindow) {
          return false;
        }
        const data = event?.data;
        if (!data || data.protocol !== HANDOFF_PROTOCOL || data.type !== 'handoffToAgent') {
          return false;
        }

        const boundedRequestId = typeof data.requestId === 'string' ? data.requestId.slice(0, 64) : '';
        if (!isActive()) {
          postResult(boundedRequestId, { ok: false, delivery: 'rejected', reason: 'GRANT_REVOKED' });
          return true;
        }

        const validId = typeof data.requestId === 'string'
          && data.requestId.trim().length > 0
          && data.requestId.length <= 64;
        const validKind = HANDOFF_SOURCE_KINDS.has(data.sourceKind);
        const validPrompt = typeof data.prompt === 'string' && data.prompt.trim().length > 0;
        if (!validId || !validKind || !validPrompt) {
          postResult(boundedRequestId, { ok: false, delivery: 'rejected', reason: 'INVALID_PAYLOAD' });
          return true;
        }

        if (data.prompt.length > MAX_HANDOFF_PROMPT_CHARS) {
          postResult(data.requestId, { ok: false, delivery: 'rejected', reason: 'PAYLOAD_TOO_LARGE' });
          return true;
        }

        if (inFlight) {
          postResult(data.requestId, { ok: false, delivery: 'rejected', reason: 'DUPLICATE_IN_FLIGHT' });
          return true;
        }

        const meta = isPlainObject(data.meta)
          ? {
            title: typeof data.meta.title === 'string' ? sanitizeTitle(data.meta.title) : '',
            ...(Number.isSafeInteger(data.meta.emailId) ? { emailId: data.meta.emailId } : {}),
            ...(typeof data.meta.threadId === 'string' ? { threadId: data.meta.threadId } : {}),
            ...(Number.isSafeInteger(data.meta.attachmentId) && data.meta.attachmentId > 0 ? { attachmentId: data.meta.attachmentId } : {}),
          }
          : {};

        inFlight = true;
        void runHandoff(data.requestId, data.prompt, meta);
        return true;
      }

      function revoke() {
        activeAbort?.abort();
        activeAbort = null;
        clearToastTimer();
        lastMailContext = null;
        bridge?.clearPendingReturnContext?.();
        emitOverlay(null);
        inFlight = false;
      }

      function dispose() {
        if (disposed) return;
        disposed = true;
        revoke();
        overlayListeners.clear();
      }

      return {
        handleMessage,
        revoke,
        dispose,
        returnToMail,
        subscribeOverlay: (listener) => {
          overlayListeners.add(listener);
          return () => { overlayListeners.delete(listener); };
        },
        getOverlaySnapshot: () => overlayState,
        isInFlight: () => inFlight,
        getLastMailContext: () => lastMailContext,
      };
    }

    const OVERLAY_BACKDROP_STYLE = {
      position: 'fixed', inset: 0, zIndex: 9999,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      background: 'rgba(15, 23, 42, 0.45)', padding: '16px',
    };
    const OVERLAY_DIALOG_STYLE = {
      width: 'min(480px, 100%)', background: 'var(--popover, #ffffff)',
      color: 'var(--popover-foreground, #0f172a)', border: '1px solid var(--border, #e2e8f0)',
      borderRadius: '12px', padding: '16px', boxShadow: '0 12px 32px rgba(15, 23, 42, 0.24)',
      display: 'flex', flexDirection: 'column', gap: '12px',
    };
    const OVERLAY_TOAST_STYLE = {
      position: 'fixed', right: '20px', bottom: '20px', zIndex: 9999,
      display: 'flex', alignItems: 'center', gap: '8px',
      maxWidth: 'min(480px, calc(100vw - 32px))',
      background: 'var(--popover, #0f172a)', color: 'var(--popover-foreground, #f8fafc)',
      border: '1px solid var(--border, #334155)', borderRadius: '10px',
      padding: '10px 14px', boxShadow: '0 8px 24px rgba(15, 23, 42, 0.28)',
    };
    const OVERLAY_TEXTAREA_STYLE = {
      width: '100%', minHeight: '140px', resize: 'vertical', font: 'inherit',
      padding: '8px', borderRadius: '8px', border: '1px solid var(--border, #cbd5e1)',
      background: 'var(--muted, #f8fafc)', color: 'inherit', boxSizing: 'border-box',
    };
    const OVERLAY_ACTIONS_STYLE = {
      display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '8px',
    };

    function createRuntimeMailPanelBridge({
      getIframeWindow = () => null,
      getTargetOrigin = () => (typeof window !== 'undefined' ? window.location.origin : ''),
      getTheme = () => 'light',
      getLocale = () => 'zh-CN',
      getTopClearancePx = () => 0,
      isActive = () => true,
      doc = typeof document !== 'undefined' ? document : null,
    } = {}) {
      let disposed = false;
      let lastSyncedState = null;
      let pendingReturnContext = null;
      let mutationObserver = null;
      let themeObserver = null;
      let resizeObserver = null;

      function readSidebarCollapsed() {
        if (!doc || typeof doc.querySelector !== 'function') return false;
        const sidebar = doc.querySelector('[data-slot="sidebar"]');
        if (!sidebar) return false;
        const state = sidebar.getAttribute?.('data-state');
        if (state === 'collapsed') return true;
        if (state === 'expanded') return false;
        const rect = sidebar.getBoundingClientRect?.();
        return Boolean(rect && typeof rect.width === 'number' && rect.width > 0 && rect.width < 120);
      }

      function postToIframe(payload) {
        if (disposed || !isActive()) return false;
        const targetWindow = getIframeWindow();
        const targetOrigin = getTargetOrigin();
        if (!targetWindow || typeof targetWindow.postMessage !== 'function' || !targetOrigin) return false;
        targetWindow.postMessage(payload, targetOrigin);
        return true;
      }

      function pushSync({ force = false } = {}) {
        if (disposed || !isActive()) return false;
        const collapsed = readSidebarCollapsed();
        const theme = getTheme() === 'dark' ? 'dark' : 'light';
        const locale = typeof getLocale() === 'string' && getLocale() ? getLocale() : 'zh-CN';
        const rawClearance = getTopClearancePx();
        const topClearancePx = Number.isInteger(rawClearance) && rawClearance >= 0 && rawClearance <= 120 ? rawClearance : 0;
        if (!force && lastSyncedState
            && lastSyncedState.hostSidebarCollapsed === collapsed
            && lastSyncedState.theme === theme
            && lastSyncedState.locale === locale
            && lastSyncedState.topClearancePx === topClearancePx) {
          return false;
        }
        const sent = postToIframe({
          protocol: HANDOFF_PROTOCOL,
          type: 'sync',
          theme,
          locale,
          topClearancePx,
          hostSidebarCollapsed: collapsed,
          capabilities: { agentHandoff: true },
        });
        if (sent) {
          lastSyncedState = { theme, locale, topClearancePx, hostSidebarCollapsed: collapsed };
        }
        return sent;
      }

      function clearPendingReturnContext() {
        pendingReturnContext = null;
      }

      function navigateToMail({ emailId } = {}) {
        if (disposed || !isActive() || emailId == null) return false;
        const sent = postToIframe({
          protocol: HANDOFF_PROTOCOL,
          type: 'navigate',
          view: 'mail',
          mailId: emailId,
        });
        if (!sent) {
          pendingReturnContext = { emailId };
          return false;
        }
        clearPendingReturnContext();
        return true;
      }

      function handleMessage(event) {
        if (disposed) return false;
        const targetOrigin = getTargetOrigin();
        const iframeWindow = getIframeWindow();
        if (!targetOrigin || event?.origin !== targetOrigin || event?.source !== iframeWindow) return false;
        const data = event?.data;
        if (!data || data.protocol !== HANDOFF_PROTOCOL || data.type !== 'ready') return false;
        pushSync({ force: true });
        if (pendingReturnContext?.emailId != null && isActive()) {
          const mailId = pendingReturnContext.emailId;
          clearPendingReturnContext();
          postToIframe({
            protocol: HANDOFF_PROTOCOL,
            type: 'navigate',
            view: 'mail',
            mailId,
          });
        }
        return true;
      }

      function observeSidebar() {
        if (disposed || !doc) return;
        if (typeof MutationObserver === 'function' && !themeObserver && doc.documentElement) {
          themeObserver = new MutationObserver(() => { pushSync({ force: false }); });
          themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['class'] });
        }
        if (typeof doc.querySelector !== 'function') return;
        const sidebar = doc.querySelector('[data-slot="sidebar"]');
        if (!sidebar) return;
        if (typeof MutationObserver === 'function' && !mutationObserver) {
          mutationObserver = new MutationObserver(() => { pushSync({ force: false }); });
          mutationObserver.observe(sidebar, { attributes: true, attributeFilter: ['data-state'] });
        }
        if (typeof ResizeObserver === 'function' && !resizeObserver) {
          resizeObserver = new ResizeObserver(() => { pushSync({ force: false }); });
          resizeObserver.observe(sidebar);
        }
      }

      function dispose() {
        if (disposed) return;
        disposed = true;
        pendingReturnContext = null;
        lastSyncedState = null;
        mutationObserver?.disconnect?.();
        themeObserver?.disconnect?.();
        resizeObserver?.disconnect?.();
        mutationObserver = null;
        themeObserver = null;
        resizeObserver = null;
      }

      return { observeSidebar, pushSync, handleMessage, navigateToMail, clearPendingReturnContext, dispose };
    }

    function handoffOverlayComponent(controller) {
      const h = React.createElement;
      return function CoremailHandoffOverlay() {
        const view = React.useSyncExternalStore(controller.subscribeOverlay, controller.getOverlaySnapshot);
        const textareaRef = React.useRef?.(null) ?? { current: null };

        React.useEffect?.(() => {
          if (!view || (view.kind !== 'confirm' && view.kind !== 'manual_copy')) return undefined;
          if (view.kind === 'manual_copy') {
            textareaRef.current?.select?.();
          }
          if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return undefined;
          const onKeyDown = (event) => {
            if (event?.key !== 'Escape') return;
            event.preventDefault?.();
            if (view.kind === 'confirm') view.onChoose('cancel');
            else if (view.kind === 'manual_copy') view.onClose();
          };
          window.addEventListener('keydown', onKeyDown);
          return () => window.removeEventListener('keydown', onKeyDown);
        }, [view]);

        if (!view) return null;
        if (view.kind === 'toast') {
          return h('div', { role: 'status', 'data-coremail-handoff-toast': '1', style: OVERLAY_TOAST_STYLE },
            h('span', { style: { flex: 1 } }, view.message),
            view.canReturnToMail && h('button', { type: 'button', style: BUTTON_STYLE, onClick: view.onReturnToMail }, '返回邮件'),
            h('button', { type: 'button', style: BUTTON_STYLE, onClick: view.onDismiss }, '关闭'));
        }
        if (view.kind === 'manual_copy') {
          return h('div', { style: OVERLAY_BACKDROP_STYLE, 'data-coremail-overlay-backdrop': '1' },
            h('div', { role: 'dialog', 'aria-modal': 'true', 'data-coremail-manual-copy': '1', style: OVERLAY_DIALOG_STYLE },
              h('p', { style: { margin: 0, fontWeight: 600 } }, '剪贴板不可用，请手动复制以下提示词：'),
              h('textarea', {
                ref: textareaRef,
                readOnly: true,
                value: view.prompt,
                autoFocus: true,
                style: OVERLAY_TEXTAREA_STYLE,
                onFocus: (event) => event.target?.select?.(),
              }),
              h('div', { style: OVERLAY_ACTIONS_STYLE },
                h('button', { type: 'button', style: BUTTON_STYLE, onClick: view.onClose }, '关闭'))));
        }
        if (view.kind === 'confirm') {
          return h('div', { style: OVERLAY_BACKDROP_STYLE, 'data-coremail-overlay-backdrop': '1' },
            h('div', { role: 'dialog', 'aria-modal': 'true', 'data-coremail-handoff-confirm': '1', style: OVERLAY_DIALOG_STYLE },
              h('p', { style: { margin: 0, fontWeight: 600 } }, view.canReadDraft ? '当前对话已有未发送草稿' : '无法检测当前草稿内容，继续将覆盖现有输入'),
              view.title && h('p', { style: { margin: 0, opacity: 0.85 } }, view.title),
              view.canReadDraft && view.existingPreview && h('p', { style: { margin: 0, opacity: 0.75, fontSize: '0.9em' } }, view.existingPreview),
              h('div', { style: OVERLAY_ACTIONS_STYLE },
                view.canReadDraft
                  ? h(React.Fragment, null,
                    h('button', { type: 'button', style: BUTTON_STYLE, onClick: () => view.onChoose('replace') }, '替换'),
                    h('button', { type: 'button', style: BUTTON_STYLE, onClick: () => view.onChoose('append') }, '追加'))
                  : h(React.Fragment, null,
                    h('button', { type: 'button', style: BUTTON_STYLE, onClick: () => view.onChoose('replace') }, '确认覆盖'),
                    h('button', { type: 'button', style: BUTTON_STYLE, onClick: () => view.onChoose('clipboard') }, '复制到剪贴板')),
                h('button', { type: 'button', style: BUTTON_STYLE, onClick: () => view.onChoose('cancel') }, '取消'))));
        }
        return null;
      };
    }

    // §5. Main-session selection and Client lifetime
    return {
      name: '@heluo/forge-enterprise-bundle',
      inject: ['modules', 'uiSession', 'slots', 'locale'],
      __createAgentHandoffController: createAgentHandoffController,
      __handoffOverlayComponent: handoffOverlayComponent,
      apply(ctx) {
        const main = ctx.uiSession?.adapter.current;
        const modules = ctx.modules;
        if (!main || !modules) return;
        const ownedByGraph = () => modules.manifest.modules.some(({ id }) => id === MODULE_ID);
        const clearRegistration = () => {
          if (!ownedByGraph()) modules.invalidate(MODULE_ID);
        };
        const report = () => ctx.logger.warn('Coremail Client lifecycle failed');

        let injectedLayout = ctx.layout ?? null;
        let injectedSidebarRight = ctx.sidebarRight ?? null;
        let injectedConversation = ctx.conversation ?? null;
        let injectedSessions = ctx.sessions ?? null;
        if (typeof ctx.inject === 'function') {
          ctx.inject(['layout'], (scope) => {
            injectedLayout = scope.layout ?? null;
            scope.effect?.(() => () => { injectedLayout = ctx.layout ?? null; });
          });
          ctx.inject(['sidebarRight'], (scope) => {
            injectedSidebarRight = scope.sidebarRight ?? null;
            scope.effect?.(() => () => { injectedSidebarRight = ctx.sidebarRight ?? null; });
          });
          ctx.inject(['conversation', 'sessions'], (scope) => {
            injectedConversation = scope.conversation ?? null;
            injectedSessions = scope.sessions ?? null;
            scope.effect?.(() => () => {
              injectedConversation = ctx.conversation ?? null;
              injectedSessions = ctx.sessions ?? null;
            });
          });
        }

        ctx.effect(() => {
          let selection;
          let mounted;
          let unloading;
          let queue = Promise.resolve();
          let setupView = null;
          let expiration;
          const getIframeWindow = () => (typeof document !== 'undefined'
            ? document.querySelector?.('iframe[data-coremail-panel]')?.contentWindow ?? null
            : null);
          const isActive = () => Boolean(mounted && !mounted.controller.signal.aborted);
          const providedBridge = ctx.mailPanelBridge ?? ctx.bridge ?? null;
          const ownedBridge = providedBridge ? null : createRuntimeMailPanelBridge({
            getIframeWindow,
            isActive,
            getLocale: () => ctx.locale?.getLocale?.()?.active ?? 'zh-CN',
            getTheme: () => (typeof document !== 'undefined' && document.documentElement?.classList?.contains?.('dark') ? 'dark' : 'light'),
          });
          const mailPanelBridge = providedBridge ?? ownedBridge;
          mailPanelBridge?.observeSidebar?.();
          const unsubscribeBridgeLocale = typeof ctx.locale?.subscribe === 'function'
            ? ctx.locale.subscribe(() => { mailPanelBridge?.pushSync?.({ force: false }); })
            : null;

          const handoffController = createAgentHandoffController({
            getIframeWindow,
            isActive,
            getLayout: () => injectedLayout ?? ctx.layout ?? null,
            getSidebarRight: () => injectedSidebarRight ?? ctx.sidebarRight ?? null,
            getConversation: () => injectedConversation ?? ctx.conversation ?? null,
            getSessions: () => injectedSessions ?? ctx.sessions ?? null,
            bridge: mailPanelBridge,
          });
          let repairInFlight = false;
          let standbyAvailable = false;
          let standbyActivating = false;
          let panelSnapshot = { mode: 'hidden', setupView: null, mountUrl: null, repairConnecting: false, standbyActivating: false };
          const panelListeners = new Set();
          let disposePanellist = null;
          let disposeMain = null;
          const currentLanguage = () => (ctx.locale?.getLocale?.()?.active?.startsWith('en') ? 'en' : 'zh');
          const activateStandby = () => {
            const current = selection;
            if (!current || !standbyAvailable || standbyActivating || current.action) return;
            standbyActivating = true;
            syncPanelState();
            clearTimeout(current.timer);
            enqueue(current, 'activate');
          };
          const PanellistButton = () => React.createElement('button', {
            type: 'button',
            'data-testid': 'coremail-panellist-btn',
            onClick: () => {
              (injectedLayout ?? ctx.layout)?.selectPanel?.(COREMAIL_PANEL_ID);
              if (panelSnapshot.mode === 'standby') activateStandby();
            },
          }, COPY[currentLanguage()].nav);
          const MainPanel = mainPanelComponent(
            ctx.locale,
            (listener) => {
              panelListeners.add(listener);
              return () => { panelListeners.delete(listener); };
            },
            () => panelSnapshot,
            submit,
            (view) => {
              if (view === setupView && view.expiresAt > Date.now()) {
                window.open(view.url, '_blank', 'noopener,noreferrer');
              }
            },
            () => { mailPanelBridge?.pushSync?.({ force: true }); },
            activateStandby,
          );
          const unmountPanelSlots = (wasConnected) => {
            if (disposePanellist) {
              try { disposePanellist(); } catch { /* best effort */ }
              disposePanellist = null;
            }
            if (disposeMain) {
              try { disposeMain(); } catch { /* best effort */ }
              disposeMain = null;
            }
            if (wasConnected) {
              (injectedLayout ?? ctx.layout)?.selectPanel?.(null);
            }
          };
          const syncPanelState = () => {
            const nextMode = mounted && !mounted.controller.signal.aborted
              ? 'connected'
              : setupView
                ? 'setup'
                : standbyAvailable
                  ? 'standby'
                  : 'hidden';
            const nextMountUrl = nextMode === 'connected' ? mounted.url : null;
            const nextSetupView = nextMode === 'setup' ? setupView : null;
            const nextRepair = nextMode === 'connected' ? repairInFlight : false;
            const nextStandbyActivating = nextMode === 'standby' ? standbyActivating : false;
            const prevMode = panelSnapshot.mode;
            if (prevMode === nextMode
                && panelSnapshot.mountUrl === nextMountUrl
                && panelSnapshot.setupView === nextSetupView
                && panelSnapshot.repairConnecting === nextRepair
                && panelSnapshot.standbyActivating === nextStandbyActivating) {
              return;
            }
            panelSnapshot = {
              mode: nextMode,
              setupView: nextSetupView,
              mountUrl: nextMountUrl,
              repairConnecting: nextRepair,
              standbyActivating: nextStandbyActivating,
            };
            if (nextMode !== 'hidden') {
              if (!disposeMain) {
                disposeMain = ctx.slots?.inject?.('main', () => ctx.slots.register({
                  name: 'main',
                  key: COREMAIL_PANEL_ID,
                  panelId: COREMAIL_PANEL_ID,
                }, MainPanel)) ?? null;
              }
              if (!disposePanellist) {
                disposePanellist = ctx.slots?.inject?.('sidebar.panellist', () => ctx.slots.register({
                  name: 'sidebar.panellist',
                  id: COREMAIL_PANEL_ID,
                  order: 5,
                  label: () => COPY[currentLanguage()].nav,
                }, PanellistButton)) ?? null;
              }
            } else {
              unmountPanelSlots(prevMode === 'connected');
            }
            for (const listener of panelListeners) listener();
          };

          const onWindowMessage = (event) => {
            if (mailPanelBridge?.handleMessage?.(event)) return;
            const origin = typeof window !== 'undefined' ? window.location?.origin : '';
            if (origin && event?.origin === origin && event?.source === getIframeWindow()
                && event?.data?.protocol === HANDOFF_PROTOCOL && event?.data?.type === 'requestRepairLogin') {
              if (!repairInFlight) {
                repairInFlight = true;
                syncPanelState();
                void fetchOnboardingJson(ONBOARDING_CONNECT_ENDPOINT, {
                  method: 'POST',
                  body: { action: 'connect' },
                }).finally(() => {
                  repairInFlight = false;
                  syncPanelState();
                });
              }
              return;
            }
            handoffController.handleMessage(event);
          };
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('message', onWindowMessage);
          }
          const disposeOverlaySlot = ctx.slots?.inject?.('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay', id: 'coremail-agent-handoff', order: 50,
          }, handoffOverlayComponent(handoffController))) ?? (() => {});
          const OnboardingCard = onboardingCardComponent(ctx.locale);
          const disposeOnboardingSlot = ctx.slots?.inject?.('forge-iam.onboarding.step3', () => ctx.slots.register({
            name: 'forge-iam.onboarding.step3', id: 'coremail-onboarding-connect', order: 10,
          }, OnboardingCard)) ?? (() => {});

          function publishSetup(current, state) {
            if (selection !== current) return;
            if (state === null && setupView === null) return;
            if (state && setupView?.sessionId === current.id && setupView.kind === state.kind
                && setupView.url === state.url && setupView.expiresAt === state.expiresAt
                && setupView.action === state.action && setupView.repair === state.repair) return;
            clearTimeout(expiration);
            setupView = state && { sessionId: current.id, ...state };
            if (state?.kind === 'link') {
              expiration = setTimeout(() => publishSetup(current, null), state.expiresAt - Date.now());
            }
            syncPanelState();
            if (state?.kind === 'link' && current.autoOpenPending && current.openedUrl !== state.url) {
              current.autoOpenPending = false;
              current.openedUrl = state.url;
              window.open(state.url, '_blank', 'noopener,noreferrer');
            }
          }

          function unload() {
            handoffController.revoke();
            if (!mounted || unloading) return unloading ?? Promise.resolve();
            const { fiber, plugin, controller } = mounted;
            const removed = () => ctx.registry?.has(plugin) === false;
            unloading = Promise.resolve().then(async () => {
              // Cordis can unregister a fiber before its effects finish. Its
              // single-shot disposer cannot confirm cleanup on a second call.
              if (removed()) await fiber.await();
              else await fiber.dispose();
              if (!removed()) throw new Error('Coremail Client cleanup is incomplete');
              clearRegistration();
              mounted = undefined;
              syncPanelState();
            }).finally(() => { unloading = undefined; });
            controller.abort();
            return unloading;
          }

          async function refresh(current) {
            const reply = await request(current.id, 'GET', current.controller.signal);
            if (selection !== current) return;
            const nextStandby = reply?.status === 204 && reply.headers?.get?.('x-forge-coremail-standby') === '1';
            const payload = reply?.status === 200 ? await reply.json() : null;
            if (selection !== current || current.action) return;
            const url = payload?.url;
            const setup = setupState(payload);
            if (payload?.setup === true || typeof url !== 'string' || !MANAGED_PATH.test(url)) {
              standbyAvailable = nextStandby;
              if (!nextStandby) standbyActivating = false;
              await unload();
              if (!current.action) publishSetup(current, setup);
              syncPanelState();
              return;
            }
            standbyAvailable = false;
            standbyActivating = false;
            publishSetup(current, null);
            if (mounted?.url === url && !mounted.controller.signal.aborted) return;
            await unload();
            if (selection !== current || ownedByGraph()) return;
            try {
              const loaded = await loadScript(url, current.controller.signal);
              if (!loaded || selection !== current || ownedByGraph()) return;
              const imported = await modules.import(MODULE_ID, '', {});
              if (selection !== current) return;
              const controller = new AbortController();
              const plugin = sessionPlugin(imported, current.id, main, controller.signal);
              const fiber = ctx.plugin(plugin);
              mounted = { url, fiber, plugin, controller };
              syncPanelState();
              await fiber.await();
              if (fiber.error) throw fiber.error;
            } finally {
              if (!mounted) clearRegistration();
              syncPanelState();
            }
          }

          function enqueue(current, action) {
            queue = queue.then(async () => {
              if (selection !== current) return;
              try {
                if (!current.announced) {
                  // Let the prior announcement settle before writing a newer selection.
                  const reply = await request(current.id, 'POST');
                  if (selection !== current) return;
                  if (!reply?.ok) {
                    if (action) current.action = undefined;
                    publishSetup(current, null);
                    return;
                  }
                  current.announced = true;
                }
                if (action) {
                  const reply = await request(current.id, 'POST', undefined, action);
                  current.action = undefined;
                  if (reply?.status !== 202) {
                    if (action === 'activate') standbyActivating = false;
                    publishSetup(current, null);
                    syncPanelState();
                    return;
                  }
                }
                if (selection === current) await refresh(current);
              } catch {
                // Invalid payloads, script failures, or Cordis errors leave the entry closed.
                if (action) current.action = undefined;
                if (action === 'activate') standbyActivating = false;
                publishSetup(current, null);
                syncPanelState();
                if (selection === current && mounted && !mounted.controller.signal.aborted) await unload().catch(report);
                report();
              } finally {
                if (selection === current) {
                  clearTimeout(current.timer);
                  current.timer = setTimeout(() => enqueue(current), POLL_MS);
                }
              }
            });
          }

          function submit(action, view) {
            const current = selection;
            if (!current || current.action || view !== setupView
                || (view.kind === 'link' && view.expiresAt <= Date.now())) return;
            current.action = action;
            if (action === 'connect') current.autoOpenPending = true;
            clearTimeout(current.timer);
            publishSetup(current, { kind: 'pending', action, repair: view.repair === true });
            enqueue(current, action);
          }

          function select(id) {
            if (selection?.id === id) return;
            selection?.controller.abort();
            clearTimeout(selection?.timer);
            selection = id ? { id, controller: new AbortController(), timer: undefined } : undefined;
            standbyAvailable = false;
            standbyActivating = false;
            publishSetup(selection, null);
            syncPanelState();
            void unload().catch(report);
            if (selection) enqueue(selection);
          }

          const sync = () => select(main.getSnapshot().key);
          const unsubscribe = main.subscribe(sync);
          sync();
          return () => {
            if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
              window.removeEventListener('message', onWindowMessage);
            }
            unsubscribeBridgeLocale?.();
            handoffController.dispose();
            ownedBridge?.dispose?.();
            disposeOverlaySlot();
            disposeOnboardingSlot();
            unsubscribe();
            select(undefined);
            unmountPanelSlots(panelSnapshot.mode === 'connected');
            return queue.then(unload);
          };
        }, 'Coremail Client session');
      },
    };
  },
});
