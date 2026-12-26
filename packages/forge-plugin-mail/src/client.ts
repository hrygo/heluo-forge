import * as React from 'react';
import { App } from './ui/App.tsx';
import { Settings } from './ui/Settings.tsx';
import type { BootstrapSnapshot, MailSharedStore, MailStoreSnapshot } from './ui/types.ts';
import tokensCss from './ui/styles/tokens.css';
import layoutCss from './ui/styles/layout.css';
import listReaderCss from './ui/styles/list-reader.css';
import composeCss from './ui/styles/compose.css';
import overlaysCss from './ui/styles/overlays.css';

export const PLUGIN_ID = '@heluo/forge-plugin-mail';
export const MAIN_PANEL_KEY = 'forge-mail';
export const SETTINGS_SECTION_ORDER = 58;
const STYLE_ID = 'heluo-forge-mail-style';
const API_PREFIX = '/mail/v1';

export function injectMailStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = [tokensCss, layoutCss, listReaderCss, composeCss, overlaysCss].join('\n');
  document.head.appendChild(style);
}

export function createMailStore(apiBase = API_PREFIX): MailSharedStore {
  let snapshot: MailStoreSnapshot = {
    initialized: false,
    iamDenied: false,
    bootstrap: null,
    statusMessage: '',
  };
  const listeners = new Set<() => void>();

  function emit(patch: Partial<MailStoreSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  }

  async function apiFetch<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; code: string }> {
    const method = (init.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {
      ...(init.headers as Record<string, string> | undefined),
    };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['content-type'] = 'application/json';
      headers['x-heluo-mail'] = '1';
    }
    const response = await fetch(`${apiBase}${path}`, {
      ...init,
      method,
      headers,
      credentials: 'same-origin',
    });
    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
    }
    if (!response.ok) {
      const errObj = parsed.error as { code?: string } | undefined;
      const code = typeof errObj?.code === 'string' ? errObj.code : 'TRANSPORT_UNAVAILABLE';
      if (code === 'IAM_DENIED') {
        emit({ iamDenied: true });
      } else if (code === 'SESSION_EXPIRED' && snapshot.bootstrap) {
        emit({
          bootstrap: {
            ...snapshot.bootstrap,
            bound: false,
            auth: {
              ...snapshot.bootstrap.auth,
              state: 'needs-login',
              reason: 'session-expired',
            },
          },
        });
      }
      return { ok: false, status: response.status, code };
    }
    return { ok: true, status: response.status, data: parsed as T };
  }

  async function refreshBootstrap(): Promise<BootstrapSnapshot | null> {
    const res = await apiFetch<BootstrapSnapshot>('/bootstrap');
    if (!res.ok) {
      emit({ initialized: true });
      return null;
    }
    emit({ initialized: true, iamDenied: false, bootstrap: res.data });
    return res.data;
  }

  async function startAuth(): Promise<void> {
    const res = await apiFetch<{ auth: BootstrapSnapshot['auth'] }>('/auth/start', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (res.ok && snapshot.bootstrap) {
      emit({
        bootstrap: {
          ...snapshot.bootstrap,
          bound: res.data.auth.state === 'connected',
          auth: res.data.auth,
        },
      });
    } else {
      await refreshBootstrap();
    }
  }

  async function cancelAuth(): Promise<void> {
    const res = await apiFetch<{ auth: BootstrapSnapshot['auth'] }>('/auth/cancel', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (res.ok && snapshot.bootstrap) {
      emit({
        bootstrap: {
          ...snapshot.bootstrap,
          bound: res.data.auth.state === 'connected',
          auth: res.data.auth,
        },
      });
    } else {
      await refreshBootstrap();
    }
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refreshBootstrap,
    startAuth,
    cancelAuth,
    announce(message) {
      emit({ statusMessage: message });
    },
    apiFetch,
  };
}

interface SlotContext {
  slots?: {
    register?: (slot: string, entry: Record<string, unknown>) => unknown;
  };
  layout?: {
    openPanel?: (key: string) => void;
    openSettings?: (sectionId: string) => void;
  };
  effect?: (callback: () => void | (() => void)) => unknown;
  on?: (event: string, listener: () => void) => unknown;
}

interface AvailabilitySnapshot {
  visible?: boolean;
  reachable?: boolean;
  reason?: string;
}

export function apply(ctx: SlotContext): void {
  const register = ctx?.slots?.register;
  if (typeof register !== 'function') return;

  const store = createMailStore(API_PREFIX);
  let mounted = false;
  let disposed = false;
  let checking = false;
  let slotDisposers: Array<() => void> = [];

  function SidebarExpiredBadge() {
    const [snap, setSnap] = React.useState(() => store.getSnapshot());
    React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), []);
    const auth = snap.bootstrap?.auth;
    if (auth?.state === 'needs-login' && auth.reason === 'session-expired') {
      return React.createElement('span', { className: 'fmail-badge' }, '需验证');
    }
    return null;
  }

  function recordDisposer(handle: unknown): void {
    if (typeof handle === 'function') {
      slotDisposers.push(handle as () => void);
    }
  }

  function mountSlots(): void {
    if (mounted || disposed) return;
    mounted = true;
    injectMailStyles();

    recordDisposer(register('sidebar.panellist', {
      id: MAIN_PANEL_KEY,
      panelId: MAIN_PANEL_KEY,
      label: '小原邮件',
      onSelect: () => ctx.layout?.openPanel?.(MAIN_PANEL_KEY),
    }));

    recordDisposer(register('main', {
      key: MAIN_PANEL_KEY,
      panelId: MAIN_PANEL_KEY,
      render: (props?: { active?: boolean }) => React.createElement(App, {
        store,
        panelActive: props?.active ?? true,
        onOpenSettings: () => ctx.layout?.openSettings?.(MAIN_PANEL_KEY),
      }),
    }));

    recordDisposer(register('settings.section', {
      id: MAIN_PANEL_KEY,
      order: SETTINGS_SECTION_ORDER,
      title: '小原邮件',
      render: () => React.createElement(Settings, { store }),
    }));

    try {
      recordDisposer(register('sidebar.panellist.trailing', {
        id: MAIN_PANEL_KEY,
        render: () => React.createElement(SidebarExpiredBadge),
      }));
    } catch {
      // Optional slot unavailable on this host.
    }
  }

  function unmountSlots(): void {
    if (!mounted) return;
    mounted = false;
    const toDispose = slotDisposers.splice(0).reverse();
    for (const dispose of toDispose) {
      try {
        dispose();
      } catch {
        // Ignore host slot disposal errors.
      }
    }
  }

  async function refreshAvailability(force = false): Promise<void> {
    if (disposed || checking) return;
    checking = true;
    try {
      const res = await store.apiFetch<AvailabilitySnapshot>(
        force ? '/availability?refresh=1' : '/availability',
      );
      if (disposed) return;
      if (res.ok && res.data.visible === true && res.data.reachable === true) {
        mountSlots();
      } else {
        unmountSlots();
      }
    } catch {
      if (!disposed) unmountSlots();
    } finally {
      checking = false;
    }
  }

  // Fail-closed: zero UI slots or styles until webmail reachability is confirmed.
  void refreshAvailability(false);

  const cleanupListeners: Array<() => void> = [];
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const onOnline = () => { void refreshAvailability(true); };
    const onOffline = () => { unmountSlots(); };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    cleanupListeners.push(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    });
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const onVisibility = () => {
      if (!document.hidden) void refreshAvailability(false);
    };
    document.addEventListener('visibilitychange', onVisibility);
    cleanupListeners.push(() => {
      document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  const teardown = () => {
    disposed = true;
    for (const cleanup of cleanupListeners.splice(0)) {
      try {
        cleanup();
      } catch {
        // Ignore.
      }
    }
    unmountSlots();
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => teardown);
  } else if (typeof ctx.on === 'function') {
    ctx.on('dispose', teardown);
  }
}

export { App, Settings };
