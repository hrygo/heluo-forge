export const COREMAIL_BRIDGE_PROTOCOL = 'heluo-dsh-mail/v1';

function isValidClearance(value) {
  return Number.isInteger(value) && value >= 0 && value <= 120;
}

/**
 * Host-side bridge for `heluo-dsh-mail/v1` `sync` and `navigate` messages.
 * Observes `[data-slot="sidebar"]` collapse state with edge deduplication,
 * enforces strict same-origin `targetOrigin` on every `postMessage`, and
 * handles one-shot `pendingReturnContext` delivery after iframe `ready`.
 */
export function createMailPanelBridge({
  getIframeWindow = () => null,
  getTargetOrigin = () => (typeof window !== 'undefined' ? window.location.origin : ''),
  getTheme = () => 'light',
  getLocale = () => 'zh-CN',
  getTopClearancePx = () => 0,
  isActive = () => true,
  doc = typeof document !== 'undefined' ? document : null,
  MutationObserverCtor = typeof MutationObserver !== 'undefined' ? MutationObserver : null,
  ResizeObserverCtor = typeof ResizeObserver !== 'undefined' ? ResizeObserver : null,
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
    if (!targetWindow || typeof targetWindow.postMessage !== 'function' || !targetOrigin) {
      return false;
    }
    targetWindow.postMessage(payload, targetOrigin);
    return true;
  }

  function pushSync({ force = false } = {}) {
    if (disposed || !isActive()) return false;
    const collapsed = readSidebarCollapsed();
    const theme = getTheme() === 'dark' ? 'dark' : 'light';
    const locale = typeof getLocale() === 'string' && getLocale() ? getLocale() : 'zh-CN';
    const rawClearance = getTopClearancePx();
    const topClearancePx = isValidClearance(rawClearance) ? rawClearance : 0;
    if (!force && lastSyncedState
        && lastSyncedState.hostSidebarCollapsed === collapsed
        && lastSyncedState.theme === theme
        && lastSyncedState.locale === locale
        && lastSyncedState.topClearancePx === topClearancePx) {
      return false;
    }
    const sent = postToIframe({
      protocol: COREMAIL_BRIDGE_PROTOCOL,
      type: 'sync',
      theme,
      locale,
      topClearancePx,
      hostSidebarCollapsed: collapsed,
      capabilities: {
        agentHandoff: true,
      },
    });
    if (sent) {
      lastSyncedState = { theme, locale, topClearancePx, hostSidebarCollapsed: collapsed };
    }
    return sent;
  }

  function setPendingReturnContext(context) {
    if (!context || context.emailId == null) {
      pendingReturnContext = null;
      return;
    }
    pendingReturnContext = { emailId: context.emailId };
  }

  function clearPendingReturnContext() {
    pendingReturnContext = null;
  }

  function navigateToMail({ emailId } = {}) {
    if (disposed || !isActive() || emailId == null) return false;
    const sent = postToIframe({
      protocol: COREMAIL_BRIDGE_PROTOCOL,
      type: 'navigate',
      view: 'mail',
      mailId: emailId,
    });
    if (!sent) {
      setPendingReturnContext({ emailId });
      return false;
    }
    clearPendingReturnContext();
    return true;
  }

  function handleMessage(event) {
    if (disposed) return false;
    const targetOrigin = getTargetOrigin();
    const iframeWindow = getIframeWindow();
    if (!targetOrigin || event?.origin !== targetOrigin || event?.source !== iframeWindow) {
      return false;
    }
    const data = event?.data;
    if (!data || data.protocol !== COREMAIL_BRIDGE_PROTOCOL) {
      return false;
    }
    if (data.type === 'ready') {
      pushSync({ force: true });
      if (pendingReturnContext?.emailId != null && isActive()) {
        const mailId = pendingReturnContext.emailId;
        clearPendingReturnContext();
        postToIframe({
          protocol: COREMAIL_BRIDGE_PROTOCOL,
          type: 'navigate',
          view: 'mail',
          mailId,
        });
      }
      return true;
    }
    return false;
  }

  function observeSidebar() {
    if (disposed || !doc) return;
    if (MutationObserverCtor && !themeObserver && doc.documentElement) {
      themeObserver = new MutationObserverCtor(() => {
        pushSync({ force: false });
      });
      themeObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['class'] });
    }
    if (typeof doc.querySelector !== 'function') return;
    const sidebar = doc.querySelector('[data-slot="sidebar"]');
    if (!sidebar) return;

    if (MutationObserverCtor && !mutationObserver) {
      mutationObserver = new MutationObserverCtor(() => {
        pushSync({ force: false });
      });
      mutationObserver.observe(sidebar, { attributes: true, attributeFilter: ['data-state'] });
    }
    if (ResizeObserverCtor && !resizeObserver) {
      resizeObserver = new ResizeObserverCtor(() => {
        pushSync({ force: false });
      });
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

  return {
    observeSidebar,
    pushSync,
    handleMessage,
    navigateToMail,
    setPendingReturnContext,
    clearPendingReturnContext,
    getPendingReturnContext: () => pendingReturnContext,
    dispose,
  };
}
