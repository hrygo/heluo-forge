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

    // §4. Main-session selection and Client lifetime
    return {
      name: '@heluo/forge-enterprise-bundle',
      inject: ['modules', 'uiSession', 'slots', 'locale'],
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
