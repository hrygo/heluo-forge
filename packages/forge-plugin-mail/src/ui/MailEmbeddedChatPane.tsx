import * as React from 'react';
import {
  IconAlertTriangle,
  IconChevronDown,
  IconExternalLink,
  IconMail,
  IconPlus,
  IconSparkles,
  IconX,
} from './icons.tsx';
import type {
  MailEmbeddedChatBridge,
  MailSessionReference,
  MailSharedStore,
  MailWorkspaceSessionSummary,
} from './types.ts';

export interface MailEmbeddedChatPaneProps {
  store: MailSharedStore;
  bridge?: MailEmbeddedChatBridge | null;
  SessionProvider?: React.ComponentType<{ session: MailSessionReference; children?: React.ReactNode }>;
  renderSlot?: (name: string, props?: Record<string, unknown>) => React.ReactNode;
  activeMessage?: { id: string; folderId?: string; subject?: string; spamState?: 'clean' | 'spam' | 'unknown' } | null;
  onHandoffDraft?: (prompt: string) => void;
}

const MIN_WIDTH = 340;
const MAX_WIDTH = 560;
const DEFAULT_WIDTH = 420;
const WIDTH_STORAGE_KEY = 'fmail_embedded_chat_width';

const STARTER_PROMPTS: Array<{ id: string; label: string; desc: string; prompt: string }> = [
  { id: 'summary', label: '总结要点', desc: '提炼核心结论与时间节点', prompt: '请提炼当前邮件的核心结论与关键时间节点，并列出需要我确认的事项。' },
  { id: 'reply', label: '起草回复', desc: '生成简洁回复草稿不自动发送', prompt: '请基于当前邮件帮我拟一封简洁得体的回复草稿（仅草稿，不自动发送）。' },
  { id: 'todos', label: '提取待办', desc: '列出行动项、责任人与期限', prompt: '请识别当前邮件中需要跟进的行动项，列出负责人、截止时间与建议优先级。' },
];

function readSavedWidth(): number {
  try {
    if (typeof localStorage === 'undefined') return DEFAULT_WIDTH;
    const parsed = Number(localStorage.getItem(WIDTH_STORAGE_KEY));
    if (Number.isFinite(parsed) && parsed >= MIN_WIDTH && parsed <= MAX_WIDTH) return Math.round(parsed);
  } catch {
    // Ignore restricted storage environments.
  }
  return DEFAULT_WIDTH;
}

function saveWidth(width: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch {
    // Ignore restricted storage environments.
  }
}

export function MailEmbeddedChatPane({
  store,
  bridge = null,
  SessionProvider,
  renderSlot,
  activeMessage = null,
}: MailEmbeddedChatPaneProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [width, setWidth] = React.useState<number>(() => readSavedWidth());
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [sessions, setSessions] = React.useState<MailWorkspaceSessionSummary[]>([]);
  const [heldRef, setHeldRef] = React.useState<MailSessionReference | null>(null);
  const [busyAction, setBusyAction] = React.useState(false);
  const [copyFallbackPrompt, setCopyFallbackPrompt] = React.useState<string | null>(null);
  const filledNonceRef = React.useRef<number>(0);
  const draggingRef = React.useRef<{ startX: number; startWidth: number } | null>(null);
  const paneRef = React.useRef<HTMLElement | null>(null);
  const closeBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const heldRefMutable = React.useRef<MailSessionReference | null>(null);
  const bridgeRef = React.useRef(bridge);
  bridgeRef.current = bridge;
  const latestStateRef = React.useRef(snap.embeddedChat);
  latestStateRef.current = snap.embeddedChat;
  const [isNarrow, setIsNarrow] = React.useState<boolean>(() => (
    typeof window !== 'undefined' ? window.innerWidth <= 920 : false
  ));

  const releaseHeld = React.useCallback((target: MailSessionReference | null) => {
    if (!target) return;
    if (bridgeRef.current?.releaseActiveSession) {
      bridgeRef.current.releaseActiveSession(target);
      return;
    }
    try { target.release(); } catch { /* ignore */ }
  }, []);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const embedded = snap.embeddedChat;
  const open = Boolean(embedded?.open);
  const workspaceId = embedded?.workspaceId ?? snap.mailWorkspace?.workspaceId ?? null;
  const sessionId = embedded?.sessionId ?? null;
  const status = embedded?.status ?? 'idle';
  const liveWorkspaceMeta = React.useMemo(
    () => (workspaceId && bridge ? bridge.getWorkspaceMeta(workspaceId) : null),
    [bridge, workspaceId, sessions],
  );
  const workspaceTitle = liveWorkspaceMeta?.title || embedded?.workspaceTitle || snap.mailWorkspace?.title || '小原邮件工作区';
  const currentSessionSummary = React.useMemo(
    () => sessions.find((s) => s.sessionId === sessionId) ?? null,
    [sessions, sessionId],
  );
  const sessionLabel = currentSessionSummary?.title || (sessionId ? '新对话' : '未选择对话');

  // Keep workspace session list synced with live workspace/session stores.
  React.useEffect(() => {
    if (!open || !bridge || !workspaceId) {
      setSessions([]);
      return undefined;
    }
    const refresh = () => {
      try {
        setSessions(bridge.listWorkspaceSessions(workspaceId));
      } catch {
        setSessions([]);
      }
    };
    refresh();
    return bridge.subscribeWorkspaceSessions(refresh);
  }, [bridge, open, workspaceId]);

  // Retain active session while the embedded pane is open and release cleanly on switch/close/unmount.
  React.useEffect(() => {
    if (!open || !bridge || !sessionId || !SessionProvider || !renderSlot || snap.iamDenied) {
      if (heldRefMutable.current) {
        releaseHeld(heldRefMutable.current);
        heldRefMutable.current = null;
        setHeldRef(null);
      }
      return undefined;
    }
    if (heldRefMutable.current?.sessionId === sessionId) {
      return undefined;
    }
    if (heldRefMutable.current) {
      releaseHeld(heldRefMutable.current);
      heldRefMutable.current = null;
      setHeldRef(null);
    }
    try {
      const nextRef = bridge.retainSession(sessionId);
      heldRefMutable.current = nextRef;
      setHeldRef(nextRef);
    } catch {
      store.setEmbeddedChatState?.({
        status: 'error',
        error: '无法连接当前对话，请点击「新建对话」重试。',
      });
    }
    return undefined;
  }, [SessionProvider, bridge, open, releaseHeld, renderSlot, sessionId, snap.iamDenied, store]);

  React.useEffect(() => () => {
    if (heldRefMutable.current) {
      releaseHeld(heldRefMutable.current);
      heldRefMutable.current = null;
      setHeldRef(null);
    }
  }, [releaseHeld]);

  // Fill draft once per pendingPromptNonce after retained session is mounted (strictly draft-only, zero auto-send).
  React.useEffect(() => {
    const prompt = embedded?.pendingPrompt;
    const nonce = embedded?.pendingPromptNonce ?? 0;
    if (!open || !bridge || !heldRef || (!prompt && !embedded?.pendingReference) || !nonce) return undefined;
    if (filledNonceRef.current === nonce) return undefined;
    if (heldRef.sessionId !== sessionId) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const retryDelays = [80, 200, 500];
    setCopyFallbackPrompt(null);

    const attemptFill = async (attemptIdx: number) => {
      if (cancelled) return;
      const outcome = await bridge.fillSessionDraft(heldRef, {
        prompt: prompt ?? '',
        ...(embedded?.pendingShortPrompt ? { shortPrompt: embedded.pendingShortPrompt } : {}),
        ...(embedded?.pendingReference ? { reference: embedded.pendingReference } : {}),
      });
      if (cancelled) return;
      if (outcome === 'draft') {
        filledNonceRef.current = nonce;
        setCopyFallbackPrompt(null);
        store.setEmbeddedChatState?.({
          pendingPrompt: null,
          pendingShortPrompt: null,
          pendingReference: null,
        });
        return;
      }
      if (outcome === 'unavailable' && attemptIdx < retryDelays.length) {
        timer = setTimeout(() => {
          timer = null;
          void attemptFill(attemptIdx + 1);
        }, retryDelays[attemptIdx]);
        return;
      }
      setCopyFallbackPrompt(prompt ?? embedded?.pendingShortPrompt ?? '');
    };
    void attemptFill(0);
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [bridge, embedded?.pendingPrompt, embedded?.pendingPromptNonce, embedded?.pendingReference, embedded?.pendingShortPrompt, heldRef, open, sessionId, store]);

  // Close session menu on outside click.
  React.useEffect(() => {
    if (!menuOpen) return undefined;
    const onDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // Track container width (`.fmail-root`) to align narrow-drawer behavior with CSS `@container`.
  React.useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const rootEl = paneRef.current?.closest?.('.fmail-root') as HTMLElement | null;
    const measure = () => {
      const w = rootEl ? rootEl.getBoundingClientRect().width : window.innerWidth;
      if (w > 0) setIsNarrow(w <= 920);
      else setIsNarrow(window.innerWidth <= 920);
    };
    measure();
    if (rootEl && typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(measure);
      ro.observe(rootEl);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);

  // Move focus into the narrow drawer when opened.
  React.useEffect(() => {
    if (open && isNarrow) {
      closeBtnRef.current?.focus?.();
    }
  }, [isNarrow, open]);

  // Close narrow-screen drawer on Escape.
  React.useEffect(() => {
    if (!open || !isNarrow) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !menuOpen) {
        event.preventDefault();
        store.closeEmbeddedChat?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isNarrow, menuOpen, open, store]);

  // Drag resize handlers.
  React.useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = draggingRef.current;
      if (!drag) return;
      const next = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, drag.startWidth + (drag.startX - event.clientX)));
      setWidth(next);
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = null;
      setWidth((current) => {
        saveWidth(current);
        return current;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, []);

  // When the currently open embedded session is still blank (no messages sent yet),
  // smoothly follow the newly selected clean email so the user doesn't have to click manually.
  React.useEffect(() => {
    if (!open || status !== 'ready' || !currentSessionSummary?.blank) return;
    if (!activeMessage || !activeMessage.id || activeMessage.spamState === 'spam') return;
    if (activeMessage.id === embedded?.linkedMessageId) return;
    store.setEmbeddedChatState?.({
      linkedMessageId: activeMessage.id,
      linkedFolderId: activeMessage.folderId ?? null,
      linkedSubject: activeMessage.subject || '（无主题）',
    });
  }, [activeMessage, currentSessionSummary?.blank, embedded?.linkedMessageId, open, status, store]);

  if (!open || snap.iamDenied) return null;

  const canRenderNative = Boolean(
    status !== 'recovery'
    && status !== 'unavailable'
    && bridge
    && SessionProvider
    && renderSlot
    && heldRef
    && heldRef.sessionId === sessionId,
  );

  const handleRecreateWorkspace = async () => {
    if (busyAction) return;
    setBusyAction(true);
    try {
      const nextWs = await store.recreateMailWorkspace?.();
      if (!nextWs || nextWs.status !== 'ready' || !nextWs.workspaceId) {
        store.announce('重新创建默认工作区失败，请稍后重试');
        return;
      }
      store.announce(`已重新创建并绑定「${nextWs.title}」`);
      if (bridge?.isAvailable()) {
        const nextSid = await bridge.connectWorkspace(nextWs.workspaceId);
        const cur = latestStateRef.current;
        if (cur?.linkedMessageId && nextSid) {
          void store.bindMessageSessionLink?.({
            messageId: cur.linkedMessageId,
            sessionId: nextSid,
            workspaceId: nextWs.workspaceId,
            subjectSnapshot: cur.linkedSubject || '',
          });
        }
        store.setEmbeddedChatState?.({
          open: true,
          workspaceId: nextWs.workspaceId,
          workspaceTitle: nextWs.title,
          sessionId: nextSid,
          status: 'ready',
          error: null,
        });
      }
    } finally {
      setBusyAction(false);
    }
  };

  const handleNewSession = async () => {
    if (busyAction || !bridge || !workspaceId) return;
    setBusyAction(true);
    setMenuOpen(false);
    try {
      const nextSid = await bridge.createSession(workspaceId);
      const linkedId = embedded?.linkedMessageId;
      if (linkedId && nextSid) {
        void store.bindMessageSessionLink?.({
          messageId: linkedId,
          sessionId: nextSid,
          workspaceId,
          subjectSnapshot: embedded?.linkedSubject || '',
        });
      }
      store.setEmbeddedChatState?.({
        open: true,
        sessionId: nextSid,
        resumed: false,
        status: 'ready',
        error: null,
      });
    } catch {
      store.setEmbeddedChatState?.({
        status: 'error',
        error: '新建对话失败，请稍后重试。',
      });
    } finally {
      setBusyAction(false);
    }
  };

  const handleSelectSession = (nextSid: string) => {
    setMenuOpen(false);
    if (!nextSid || nextSid === sessionId) return;
    store.setEmbeddedChatState?.({
      open: true,
      sessionId: nextSid,
      resumed: true,
      status: 'ready',
      error: null,
    });
  };

  const handleOpenInMain = () => {
    if (!sessionId || !bridge) return;
    const opened = bridge.openInMain(sessionId);
    if (opened && embedded?.linkedMessageId) {
      store.openRightPane?.({
        mode: 'read',
        messageId: embedded.linkedMessageId,
        ...(embedded.linkedFolderId ? { folderId: embedded.linkedFolderId } : {}),
      }, sessionId, { fallbackToMailPanel: false });
    }
    if (!opened) {
      store.announce('无法在全屏对话中打开，请点击左侧栏工作区查看');
    }
  };

  const handleStarterPrompt = (promptText: string) => {
    if (!heldRef || !bridge) return;
    if (embedded?.linkedMessageId) {
      const wireTitle = String(embedded.linkedSubject || '（无主题）')
        .replace(/[\r\n]+/gu, ' ')
        .replace(/\[/gu, '(')
        .replace(/\]/gu, ')')
        .trim()
        .slice(0, 120) || '（无主题）';
      const mailRef = `forge-mail:msg:${embedded.linkedMessageId}`;
      void bridge.fillSessionDraft(heldRef, {
        prompt: `@[${wireTitle}](${mailRef}) ${promptText}`,
        shortPrompt: promptText,
        reference: {
          source: 'forge-mail',
          ref: mailRef,
          label: wireTitle,
          appearance: 'file',
          clipboardText: `邮件：${wireTitle}`,
        },
      }).then((outcome) => {
        if (outcome !== 'draft') {
          store.announce('当前会话尚未就绪，请稍后再试');
        }
      });
      return;
    }
    void bridge.fillSessionDraft(heldRef, promptText).then((outcome) => {
      if (outcome !== 'draft') {
        store.announce('当前会话尚未就绪，请稍后再试');
      }
    });
  };

  const handleWorkspaceSelected = async (nextWorkspaceId: string, adopt: (sid: string) => void) => {
    if (!bridge) return;
    const nextSid = await bridge.connectWorkspace(nextWorkspaceId);
    if (!nextSid || nextSid === sessionId) return;
    const nextMeta = bridge.getWorkspaceMeta(nextWorkspaceId);
    adopt(nextSid);
    store.setEmbeddedChatState?.({
      workspaceId: nextWorkspaceId,
      workspaceTitle: nextMeta?.title || workspaceTitle,
      sessionId: nextSid,
      resumed: false,
      status: 'ready',
      error: null,
    });
  };

  const canSwitchToActiveMessage = Boolean(
    activeMessage
    && activeMessage.spamState !== 'spam'
    && activeMessage.id
    && activeMessage.id !== embedded?.linkedMessageId,
  );
  const compactSubject = embedded?.linkedSubject
    ? (embedded.linkedSubject.length > 24 ? `${embedded.linkedSubject.slice(0, 24)}…` : embedded.linkedSubject)
    : '';
  const headline = compactSubject
    ? `围绕「${compactSubject}」开始对话`
    : '围绕当前邮件开始对话';

  return (
    <>
      <div
        className="fmail-embedded-chat-scrim"
        aria-hidden="true"
        onClick={() => store.closeEmbeddedChat?.()}
      />
      <aside
        ref={paneRef}
        className="fmail-embedded-chat-pane"
        role={isNarrow ? 'dialog' : undefined}
        aria-modal={isNarrow ? 'true' : undefined}
        aria-label="小原伴读对话栏"
        data-narrow={isNarrow ? 'true' : undefined}
        data-testid="fmail-embedded-chat-pane"
        style={{ '--fmail-embedded-chat-width': `${width}px` } as React.CSSProperties}
      >
        <div
          className="fmail-embedded-chat-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整小原对话栏宽度"
          aria-valuemin={MIN_WIDTH}
          aria-valuemax={MAX_WIDTH}
          aria-valuenow={Math.round(width)}
          tabIndex={0}
          onPointerDown={(event) => {
            draggingRef.current = { startX: event.clientX, startWidth: width };
            (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') {
              event.preventDefault();
              setWidth((prev) => {
                const next = Math.min(MAX_WIDTH, prev + 20);
                saveWidth(next);
                return next;
              });
            } else if (event.key === 'ArrowRight') {
              event.preventDefault();
              setWidth((prev) => {
                const next = Math.max(MIN_WIDTH, prev - 20);
                saveWidth(next);
                return next;
              });
            }
          }}
        />

        <header className="fmail-embedded-chat-header">
          <div className="fmail-embedded-chat-title-group">
            <span className="fmail-embedded-chat-brand">
              <IconSparkles size={13} />
              <span>小原</span>
            </span>
            <span className="fmail-embedded-chat-ws-pill" title={workspaceTitle}>
              {workspaceTitle}
            </span>
            {status !== 'recovery' && status !== 'unavailable' ? (
              <div className="fmail-embedded-chat-session-wrap" ref={menuRef}>
                <button
                  type="button"
                  className="fmail-embedded-chat-session-btn"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  data-testid="fmail-embedded-session-picker"
                  onClick={() => setMenuOpen((prev) => !prev)}
                >
                  <span className="fmail-embedded-chat-session-label">{sessionLabel}</span>
                  <IconChevronDown size={12} />
                </button>
                {menuOpen ? (
                  <div className="fmail-embedded-chat-session-menu" role="menu">
                    {sessions.length === 0 ? (
                      <div className="fmail-embedded-chat-session-empty">暂无历史对话</div>
                    ) : sessions.map((item) => (
                      <button
                        key={item.sessionId}
                        type="button"
                        role="menuitem"
                        className="fmail-embedded-chat-session-item"
                        data-active={item.sessionId === sessionId ? 'true' : 'false'}
                        onClick={() => handleSelectSession(item.sessionId)}
                      >
                        <span className="fmail-embedded-chat-session-item-title">{item.title}</span>
                        {item.running ? <span className="fmail-embedded-chat-running-dot" aria-label="进行中" /> : null}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="fmail-embedded-chat-actions">
            {status !== 'recovery' && status !== 'unavailable' && workspaceId && bridge ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-icon fmail-btn-compact"
                aria-label="新建对话"
                title="新建对话"
                disabled={busyAction}
                data-testid="fmail-embedded-new-session"
                onClick={() => void handleNewSession()}
              >
                <IconPlus size={13} />
              </button>
            ) : null}
            {sessionId && bridge ? (
              <button
                type="button"
                className={isNarrow ? 'fmail-btn fmail-btn-compact' : 'fmail-btn fmail-btn-icon fmail-btn-compact'}
                aria-label="全屏打开"
                title="在完整对话页中打开"
                data-testid="fmail-embedded-open-main"
                onClick={handleOpenInMain}
              >
                <IconExternalLink size={13} />
                {isNarrow ? <span>全屏</span> : null}
              </button>
            ) : null}
            <button
              ref={closeBtnRef}
              type="button"
              className={isNarrow ? 'fmail-btn fmail-btn-compact' : 'fmail-btn fmail-btn-icon fmail-btn-compact'}
              aria-label="收起小原对话栏"
              title="收起"
              data-testid="fmail-embedded-close"
              onClick={() => store.closeEmbeddedChat?.()}
            >
              <IconX size={13} />
              {isNarrow ? <span>收起</span> : null}
            </button>
          </div>
        </header>

        {embedded?.linkedMessageId ? (
          <div className="fmail-embedded-chat-context" data-testid="fmail-embedded-context-bar">
            <span className="fmail-embedded-chat-context-label" title={embedded.linkedSubject || ''}>
              <IconMail size={12} />
              <span>当前关联 · {embedded.linkedSubject || '关联邮件'}</span>
            </span>
            <div className="fmail-embedded-chat-context-actions">
              {embedded.resumed ? <span className="fmail-embedded-chat-resumed-pill">已续聊</span> : null}
              {canSwitchToActiveMessage && activeMessage ? (
                <button
                  type="button"
                  className="fmail-inline-link"
                  onClick={() => store.updateEmbeddedLinkedContext?.({
                    messageId: activeMessage.id,
                    ...(activeMessage.folderId ? { folderId: activeMessage.folderId } : {}),
                    subject: activeMessage.subject || '（无主题）',
                    spamState: activeMessage.spamState,
                  })}
                >
                  切换
                </button>
              ) : null}
              <button
                type="button"
                className="fmail-inline-link"
                onClick={() => store.clearEmbeddedLinkedContext?.()}
              >
                取消关联
              </button>
            </div>
          </div>
        ) : null}

        {copyFallbackPrompt ? (
          <div className="fmail-reader-utility-bar" role="status" data-testid="fmail-embedded-copy-fallback">
            <span>输入框暂未就绪，未能自动填入草稿。</span>
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              onClick={() => {
                void navigator?.clipboard?.writeText?.(copyFallbackPrompt);
                store.announce?.('已复制草稿内容，可手动粘贴到输入框');
              }}
            >
              复制草稿
            </button>
            <button
              type="button"
              className="fmail-inline-link"
              onClick={() => setCopyFallbackPrompt(null)}
            >
              关闭提示
            </button>
          </div>
        ) : null}

        <div className="fmail-embedded-chat-body">
          {status === 'recovery' ? (
            <div className="fmail-embedded-chat-recovery" role="status" data-testid="fmail-embedded-recovery-card">
              <div className="fmail-embedded-chat-recovery-head">
                <IconAlertTriangle size={15} />
                <span>未检测到绑定的默认工作区</span>
              </div>
              <p className="fmail-embedded-chat-recovery-copy">
                未检测到绑定的默认工作区「{workspaceTitle}」（可能已被你从侧栏移除），历史邮件不受影响。
              </p>
              <button
                type="button"
                className="fmail-btn"
                data-variant="primary"
                disabled={busyAction}
                data-testid="fmail-embedded-recreate-btn"
                onClick={() => void handleRecreateWorkspace()}
              >
                {busyAction ? '正在恢复…' : '重新创建并绑定小原邮件工作区'}
              </button>
            </div>
          ) : status === 'error' ? (
            <div className="fmail-embedded-chat-empty" role="alert">
              <p>{embedded?.error || '对话加载失败，请稍后重试。'}</p>
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                disabled={busyAction || !workspaceId || !bridge}
                onClick={() => void handleNewSession()}
              >
                重试新建对话
              </button>
            </div>
          ) : status === 'unavailable' || !bridge || !SessionProvider || !renderSlot ? (
            <div className="fmail-embedded-chat-empty" role="status">
              <p>当前环境暂不支持页内直接对话，你可以前往左侧栏「新对话」继续围绕邮件沟通。</p>
            </div>
          ) : status === 'loading' && !canRenderNative ? (
            <div className="fmail-embedded-chat-empty" role="status">
              <p>正在连接「{workspaceTitle}」对话…</p>
            </div>
          ) : canRenderNative && heldRef ? (
            <>
              <div className="fmail-embedded-chat-slot-wrap">
                <SessionProvider session={heldRef}>
                  {renderSlot('forge.mail.embedded.conversation', {
                    headline,
                    onWorkspaceSelected: handleWorkspaceSelected,
                  })}
                </SessionProvider>
              </div>
              {(currentSessionSummary?.blank || !currentSessionSummary) ? (
                <div className="fmail-embedded-chat-starter-grid" aria-label="快捷起始卡片">
                  {STARTER_PROMPTS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="fmail-embedded-chat-starter-card"
                      onClick={() => handleStarterPrompt(item.prompt)}
                    >
                      <span className="fmail-embedded-chat-starter-title">{item.label}</span>
                      <span className="fmail-embedded-chat-starter-desc">{item.desc}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {embedded?.linkedMessageId && currentSessionSummary && !currentSessionSummary.blank ? (
                <div className="fmail-embedded-chat-starters fmail-embedded-chat-anchored-chips" aria-label="快捷提问">
                  {STARTER_PROMPTS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="fmail-embedded-chat-starter-pill"
                      onClick={() => handleStarterPrompt(item.prompt)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              ) : null}
              <div className="fmail-embedded-chat-foot-hint">
                仅生成草稿建议，发信须由你确认
              </div>
            </>
          ) : (
            <div className="fmail-embedded-chat-empty" role="status">
              <p>点击任意邮件上的「小原」或右上角「+」，即可在此直接展开对话。</p>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
