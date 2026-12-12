window.__ModuleLoader__.load({
  id: '@heluo/forge-enterprise-bundle',
  factory(require) {
    const React = require('react');
    const MODULE_ID = 'dsh-coremail';
    const DISCOVERY = '/api/forge-coremail/client';
    const MANAGED_PATH = /^\/api\/dsh-mail\/managed-client\/[a-f0-9]{48}\.js$/u;
    const SETUP_URL = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/coremail\/connect#[a-f0-9]{64}$/u;
    const SETUP_TTL_MS = 5 * 60_000;
    const POLL_MS = 3_000;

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

    // §3. First connection and session-expired repair login
    const COPY = {
      zh: { connect: '连接 Coremail', reconnect: '重新登录 Coremail', pending: '正在准备连接…',
        resuming: '正在检查连接…', cancelling: '正在取消…',
        open: '打开连接页', resume: '完成后继续', cancel: '取消' },
      en: { connect: 'Connect Coremail', reconnect: 'Reconnect Coremail', pending: 'Preparing connection…',
        resuming: 'Checking connection…', cancelling: 'Cancelling…',
        open: 'Open connection page', resume: 'Continue after connecting', cancel: 'Cancel' },
    };
    const BUTTON_STYLE = {
      font: 'inherit', color: 'inherit', background: 'transparent', border: '1px solid currentColor',
      borderRadius: '8px', padding: '3px 7px', cursor: 'pointer',
    };

    function setupEntry(locale, subscribe, getSnapshot, submit, open) {
      const subscribeLocale = listener => locale?.subscribe?.(listener) ?? (() => {});
      const language = () => locale?.getLocale?.()?.active?.startsWith('en') ? 'en' : 'zh';
      const h = React.createElement;
      return function CoremailSetupEntry({ sessionId }) {
        const view = React.useSyncExternalStore(subscribe, getSnapshot);
        const copy = COPY[React.useSyncExternalStore(subscribeLocale, language)];
        if (!view || view.sessionId !== sessionId) return null;
        const button = (label, onClick) => h('button', { type: 'button', style: BUTTON_STYLE, onClick }, label);
        const status = view.action === 'resume' ? copy.resuming : view.action === 'cancel' ? copy.cancelling : copy.pending;
        if (view.kind === 'ready') return button(view.repair ? copy.reconnect : copy.connect, () => submit('connect', view));
        return h('div', { role: 'group', 'aria-label': 'Coremail',
          style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' } },
        view.kind === 'link'
          ? h(React.Fragment, null,
            button(copy.open, () => open(view)),
            button(copy.resume, () => submit('resume', view)))
          : h('span', { role: 'status' }, status),
        !view.action && button(copy.cancel, () => submit('cancel', view)));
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
        layout?.selectPanel?.(COREMAIL_PANEL_ID);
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
            const resolved = resolveComposerFace({ sidebarRight, conversation, sessions });
            if (resolved.face) {
              finish({ status: 'ready', face: resolved.face });
              return;
            }
            if (!resolved.activeSessionId && !sessionCreateAttempted && typeof sessions?.create === 'function') {
              sessionCreateAttempted = true;
              try {
                await Promise.resolve(sessions.create());
              } catch {
                // Ignore session creation errors and continue waiting for mount.
              }
              if (settled) return;
              if (signal.aborted || !isActive()) {
                finish({ status: 'revoked', face: null });
                return;
              }
              const retryResolved = resolveComposerFace({ sidebarRight, conversation, sessions });
              if (retryResolved.face) {
                finish({ status: 'ready', face: retryResolved.face });
              }
            }
          };

          unsubMount = sidebarRight?.mounted?.subscribe?.(() => { void attempt(); }) ?? null;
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
          const initialResolved = resolveComposerFace({ sidebarRight, conversation, sessions });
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
          layout?.selectPanel?.(null);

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

    function handoffOverlayComponent(controller) {
      const h = React.createElement;
      return function CoremailHandoffOverlay() {
        const view = React.useSyncExternalStore(controller.subscribeOverlay, controller.getOverlaySnapshot);
        if (!view) return null;
        if (view.kind === 'toast') {
          return h('div', { role: 'status', 'data-coremail-handoff-toast': '1' },
            h('span', null, view.message),
            view.canReturnToMail && h('button', { type: 'button', onClick: view.onReturnToMail }, '返回邮件'),
            h('button', { type: 'button', onClick: view.onDismiss }, '关闭'));
        }
        if (view.kind === 'manual_copy') {
          return h('div', { role: 'dialog', 'aria-modal': 'true', 'data-coremail-manual-copy': '1' },
            h('p', null, '剪贴板不可用，请手动复制以下提示词：'),
            h('textarea', { readOnly: true, value: view.prompt, autoFocus: true }),
            h('button', { type: 'button', onClick: view.onClose }, '关闭'));
        }
        if (view.kind === 'confirm') {
          return h('div', { role: 'dialog', 'aria-modal': 'true', 'data-coremail-handoff-confirm': '1' },
            h('p', null, view.canReadDraft ? '当前对话已有未发送草稿' : '无法检测当前草稿内容，继续将覆盖现有输入'),
            view.title && h('p', null, view.title),
            view.canReadDraft && view.existingPreview && h('p', null, view.existingPreview),
            view.canReadDraft
              ? h(React.Fragment, null,
                h('button', { type: 'button', onClick: () => view.onChoose('replace') }, '替换'),
                h('button', { type: 'button', onClick: () => view.onChoose('append') }, '追加'))
              : h(React.Fragment, null,
                h('button', { type: 'button', onClick: () => view.onChoose('replace') }, '确认覆盖'),
                h('button', { type: 'button', onClick: () => view.onChoose('clipboard') }, '复制到剪贴板')),
            h('button', { type: 'button', onClick: () => view.onChoose('cancel') }, '取消'));
        }
        return null;
      };
    }

    // §5. Main-session selection and Client lifetime
    return {
      name: '@heluo/forge-enterprise-bundle',
      inject: ['modules', 'uiSession', 'slots', 'locale'],
      __createAgentHandoffController: createAgentHandoffController,
      apply(ctx) {
        const main = ctx.uiSession?.adapter.current;
        const modules = ctx.modules;
        if (!main || !modules) return;
        const ownedByGraph = () => modules.manifest.modules.some(({ id }) => id === MODULE_ID);
        const clearRegistration = () => {
          if (!ownedByGraph()) modules.invalidate(MODULE_ID);
        };
        const report = () => ctx.logger.warn('Coremail Client lifecycle failed');

        ctx.effect(() => {
          let selection;
          let mounted;
          let unloading;
          let queue = Promise.resolve();
          let setupView = null;
          let expiration;
          const setupListeners = new Set();

          const handoffController = createAgentHandoffController({
            getIframeWindow: () => (typeof document !== 'undefined'
              ? document.querySelector?.('iframe[data-coremail-panel]')?.contentWindow ?? null
              : null),
            isActive: () => Boolean(mounted && !mounted.controller.signal.aborted),
            layout: ctx.layout ?? null,
            sidebarRight: ctx.sidebarRight ?? null,
            conversation: ctx.conversation ?? null,
            sessions: ctx.sessions ?? null,
            bridge: ctx.mailPanelBridge ?? ctx.bridge ?? null,
          });
          const onWindowMessage = (event) => {
            handoffController.handleMessage(event);
          };
          if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('message', onWindowMessage);
          }
          const disposeOverlaySlot = ctx.slots?.inject?.('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay', id: 'coremail-agent-handoff', order: 50,
          }, handoffOverlayComponent(handoffController))) ?? (() => {});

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
            for (const listener of setupListeners) listener();
            if (state?.kind === 'link' && current.autoOpenPending && current.openedUrl !== state.url) {
              current.autoOpenPending = false;
              current.openedUrl = state.url;
              window.open(state.url, '_blank', 'noopener,noreferrer');
            }
          }

          const SetupEntry = setupEntry(ctx.locale, listener => {
            setupListeners.add(listener);
            return () => { setupListeners.delete(listener); };
          }, () => setupView, submit, (view) => {
            if (view === setupView && view.expiresAt > Date.now()) {
              window.open(view.url, '_blank', 'noopener,noreferrer');
            }
          });
          const disposeSetupSlot = ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
            name: 'conversation.input.left', id: 'coremail-first-connection', order: 25,
          }, SetupEntry));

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
            }).finally(() => { unloading = undefined; });
            controller.abort();
            return unloading;
          }

          async function refresh(current) {
            const reply = await request(current.id, 'GET', current.controller.signal);
            if (selection !== current) return;
            const payload = reply?.status === 200 ? await reply.json() : null;
            if (selection !== current || current.action) return;
            const url = payload?.url;
            const setup = setupState(payload);
            if (payload?.setup === true || typeof url !== 'string' || !MANAGED_PATH.test(url)) {
              await unload();
              if (!current.action) publishSetup(current, setup);
              return;
            }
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
              await fiber.await();
              if (fiber.error) throw fiber.error;
            } finally {
              if (!mounted) clearRegistration();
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
                    publishSetup(current, null);
                    return;
                  }
                }
                if (selection === current) await refresh(current);
              } catch {
                // Invalid payloads, script failures, or Cordis errors leave the entry closed.
                if (action) current.action = undefined;
                publishSetup(current, null);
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
            publishSetup(selection, null);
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
            handoffController.dispose();
            disposeOverlaySlot();
            unsubscribe();
            select(undefined);
            disposeSetupSlot();
            return queue.then(unload);
          };
        }, 'Coremail Client session');
      },
    };
  },
});
