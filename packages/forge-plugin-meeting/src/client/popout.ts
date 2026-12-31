import type { MeetingEngine, Snapshot } from './room.ts';
import { isElementFullscreen, meetingTitleOf, shareButtonState, toggleElementFullscreen, type Translate } from './views.ts';

/** The fixed frame name whitelisted by the desktop shell (`navigation.mjs`). */
export const MEETING_POPOUT_FRAME_NAME = 'forge-meeting-popout';
const POPOUT_FEATURES = 'popup=yes,width=960,height=640';

/** Attributes mirrored from the main document so light/dark tokens match in the popout. */
const THEME_ATTRS = ['class', 'data-theme', 'data-ds-theme-source', 'data-ds-dark-theme', 'lang'] as const;

export interface MeetingPopout {
  isOpen(): boolean;
  subscribe(listener: () => void): () => void;
  /** Opens or focuses the singleton meeting window. Returns false when popups are blocked or unavailable. */
  open(): boolean;
  focus(): void;
  /** Closes the popout window without leaving the meeting. */
  close(): void;
}

export interface PopoutOptions {
  engine: MeetingEngine;
  t: Translate;
  styles: string;
  openWindow?: () => Window | null;
  hostWindow?: () => Window | null;
}

function defaultOpenPopout(): Window | null {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
  // Single whitelisted call site: empty `about:blank` document under fixed frame name, never an external URL.
  return window.open('about:blank', MEETING_POPOUT_FRAME_NAME, POPOUT_FEATURES);
}

function syncThemeAttrs(source: Element | null, target: Element | null): void {
  if (source === null || target === null) return;
  for (const attr of THEME_ATTRS) {
    const value = source.getAttribute(attr);
    if (value === null) target.removeAttribute(attr);
    else target.setAttribute(attr, value);
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Imperative DOM controller for the independent meeting window.
 *
 * Uses zero `react-dom` (the Host only shares `react`) and zero `innerHTML`:
 * the meeting engine, signaling socket, and `MediaStream` stay inside the main
 * window while the popout renders the shared picture and minimal controls.
 */
export function createMeetingPopout(options: PopoutOptions): MeetingPopout {
  const { engine, t, styles } = options;
  const openWin = options.openWindow ?? defaultOpenPopout;
  const getHostWin = options.hostWindow ?? (() => (typeof window === 'undefined' ? null : window));

  let child: Window | null = null;
  let cleanup: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  function isOpen(): boolean {
    return child !== null && !child.closed;
  }

  function teardown(): void {
    const stop = cleanup;
    cleanup = null;
    const prev = child;
    child = null;
    stop?.();
    if (prev !== null && !prev.closed) {
      try { prev.close(); } catch { /* window already closed */ }
    }
    notify();
  }

  function mount(win: Window): void {
    const doc = win.document;
    const hostWin = getHostWin();
    const hostRoot = hostWin?.document?.documentElement ?? null;
    syncThemeAttrs(hostRoot, doc.documentElement);
    doc.title = t('title');

    const styleNode = doc.createElement('style');
    styleNode.textContent = styles;
    doc.head.appendChild(styleNode);

    const root = el(doc, 'div', 'fmeet-popout fui-scope');
    root.setAttribute('data-fui-scope', 'forge-meeting');
    doc.body.replaceChildren(root);

    // Header
    const head = el(doc, 'header', 'fmeet-popout-head');
    const titleEl = el(doc, 'h1', 'fmeet-popout-title');
    const headRight = el(doc, 'div', 'fmeet-topbar-group');

    const invitePill = el(doc, 'div', 'fmeet-invite-pill');
    const codeBtn = el(doc, 'button', 'fmeet-invite-code');
    codeBtn.type = 'button';
    codeBtn.title = t('copy.code.title');
    codeBtn.addEventListener('click', () => { void engine.copyCode(); });

    const sep = el(doc, 'span', 'fmeet-invite-sep');
    sep.setAttribute('aria-hidden', 'true');

    const copyBtn = el(doc, 'button', 'fmeet-invite-copy');
    copyBtn.type = 'button';
    copyBtn.addEventListener('click', () => { void engine.copyInvite(); });
    invitePill.append(codeBtn, sep, copyBtn);

    const peopleChip = el(doc, 'span', 'fmeet-popout-count');
    const fsBtn = el(doc, 'button', 'fmeet-btn fmeet-btn-sm');
    fsBtn.type = 'button';
    const backBtn = el(doc, 'button', 'fmeet-btn fmeet-btn-sm', t('popout.close'));
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => { teardown(); });

    headRight.append(invitePill, peopleChip, fsBtn, backBtn);
    head.append(titleEl, headRight);

    // Stage
    const stage = el(doc, 'div', 'fmeet-stage fmeet-popout-stage');
    const picture = el(doc, 'div', 'fmeet-picture');
    const video = doc.createElement('video');
    video.className = 'fmeet-video';
    video.autoplay = true;
    video.playsInline = true;
    video.muted = true;
    video.addEventListener('loadedmetadata', () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        picture.style.setProperty('--fmeet-ratio', String(video.videoWidth / video.videoHeight));
      }
    });

    const caption = el(doc, 'p', 'fmeet-caption');
    caption.setAttribute('role', 'status');
    const dot = el(doc, 'span', 'fmeet-dot');
    dot.setAttribute('aria-hidden', 'true');
    const captionText = el(doc, 'span');
    caption.append(dot, captionText);
    picture.append(video, caption);

    const empty = el(doc, 'div', 'fmeet-stage-empty');
    empty.setAttribute('role', 'status');
    const emptyText = el(doc, 'p', 'fmeet-stage-title', t('stage.waiting'));
    const emptyCode = el(doc, 'span', 'fmeet-stage-code');
    const emptyShare = el(doc, 'button', 'fmeet-btn fmeet-btn-primary');
    emptyShare.type = 'button';
    emptyShare.addEventListener('click', () => { void engine.share(); });
    empty.append(emptyText, emptyCode, emptyShare);

    stage.append(picture, empty);

    // Controls
    const controls = el(doc, 'footer', 'fmeet-controls fmeet-popout-controls');
    const shareBtn = el(doc, 'button', 'fmeet-btn');
    shareBtn.type = 'button';
    const leaveBtn = el(doc, 'button', 'fmeet-btn fmeet-btn-quiet', t('leave'));
    leaveBtn.type = 'button';
    leaveBtn.addEventListener('click', () => { void engine.leave(); });
    controls.append(shareBtn, leaveBtn);

    root.append(head, stage, controls);

    let filled = false;
    const syncFullscreenLabel = () => {
      const active = isElementFullscreen(stage) || isElementFullscreen(doc.documentElement) || filled;
      fsBtn.textContent = active ? t('stage.fullscreen.exit') : t('stage.fullscreen');
      root.classList.toggle('fmeet-popout-filled', filled && !isElementFullscreen(stage) && !isElementFullscreen(doc.documentElement));
    };
    const onToggleFullscreen = () => {
      void toggleElementFullscreen(doc.documentElement, () => {
        filled = !filled;
        syncFullscreenLabel();
      }).then(syncFullscreenLabel);
    };
    fsBtn.addEventListener('click', onToggleFullscreen);
    picture.addEventListener('dblclick', onToggleFullscreen);

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && filled) {
        filled = false;
        syncFullscreenLabel();
      }
    };
    doc.addEventListener('fullscreenchange', syncFullscreenLabel);
    doc.addEventListener('keydown', onKeyDown);

    const render = (state: Snapshot) => {
      if (state.phase !== 'in-meeting') {
        teardown();
        return;
      }
      const title = meetingTitleOf(state, t);
      titleEl.textContent = title;
      doc.title = title;
      codeBtn.textContent = state.invite === 'code-copied' ? t('copy.code.copied') : (state.roomId ?? '');
      copyBtn.textContent = state.invite === 'copied' ? t('copy.copied') : t('copy.invite');
      peopleChip.textContent = `${t('people.short')} ${state.participants.length}`;

      const local = state.localSharing ? engine.localStream() : null;
      const remote = state.localSharing ? null : engine.remoteStream();
      const stream = local ?? remote;
      const shareAction = shareButtonState(state, t);

      if (stream !== null) {
        picture.style.display = '';
        empty.style.display = 'none';
        if (video.srcObject !== stream) video.srcObject = stream;
        if (typeof video.play === 'function') video.play().catch(() => undefined);
        if (state.connection === 'reconnecting') {
          dot.setAttribute('data-tone', 'warn');
          captionText.textContent = t('connection.reconnecting');
        } else if (state.localSharing) {
          dot.setAttribute('data-tone', 'live');
          captionText.textContent = `${t('stage.mine')} · ${state.roomId ?? ''}`;
        } else if (state.sharer !== null) {
          dot.setAttribute('data-tone', 'ok');
          const name = state.sharer.name === '' ? t('people.unnamed') : state.sharer.name;
          captionText.textContent = t('stage.remote', { name });
        } else {
          dot.setAttribute('data-tone', 'idle');
          captionText.textContent = t('stage.unavailable');
        }
      } else {
        picture.style.display = 'none';
        empty.style.display = '';
        video.srcObject = null;
        emptyCode.textContent = state.roomId ?? '';
        emptyShare.textContent = shareAction.label;
        emptyShare.disabled = shareAction.disabled;
      }

      if (state.localSharing) {
        shareBtn.style.display = '';
        shareBtn.className = 'fmeet-btn fmeet-btn-danger-quiet';
        shareBtn.textContent = t('share.stop');
        shareBtn.disabled = state.busy === 'share';
        shareBtn.onclick = () => { void engine.stopShare(); };
      } else if (stream !== null) {
        shareBtn.style.display = '';
        shareBtn.className = 'fmeet-btn';
        shareBtn.textContent = shareAction.label;
        shareBtn.disabled = shareAction.disabled;
        shareBtn.onclick = () => { void engine.share(); };
      } else {
        shareBtn.style.display = 'none';
      }
      syncFullscreenLabel();
    };

    const unsubscribe = engine.subscribe(() => render(engine.getSnapshot()));
    render(engine.getSnapshot());

    const onUnload = () => {
      if (child === win) teardown();
    };
    win.addEventListener('beforeunload', onUnload);
    win.addEventListener('pagehide', onUnload);
    hostWin?.addEventListener?.('beforeunload', onUnload);

    let observer: MutationObserver | null = null;
    if (hostRoot !== null && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => syncThemeAttrs(hostRoot, doc.documentElement));
      observer.observe(hostRoot, { attributes: true, attributeFilter: [...THEME_ATTRS] });
    }

    cleanup = () => {
      unsubscribe();
      observer?.disconnect();
      doc.removeEventListener('fullscreenchange', syncFullscreenLabel);
      doc.removeEventListener('keydown', onKeyDown);
      win.removeEventListener('beforeunload', onUnload);
      win.removeEventListener('pagehide', onUnload);
      hostWin?.removeEventListener?.('beforeunload', onUnload);
      video.srcObject = null;
    };
  }

  function open(): boolean {
    if (engine.getSnapshot().phase !== 'in-meeting') return false;
    if (isOpen()) {
      child?.focus?.();
      return true;
    }
    const opened = openWin();
    if (opened === null) return false;
    child = opened;
    mount(opened);
    opened.focus?.();
    notify();
    return true;
  }

  function focus(): void {
    if (isOpen()) child?.focus?.();
  }

  function close(): void {
    if (!isOpen() && cleanup === null) return;
    teardown();
  }

  return {
    isOpen,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    open,
    focus,
    close,
  };
}
