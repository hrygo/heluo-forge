import * as React from 'react';
import { IconCheck } from './icons.tsx';
import { useAnimatedPresence } from './use-animated-presence.ts';
import type { MailSharedStore } from './types.ts';

export interface GlobalToastProps {
  store: MailSharedStore;
}

/**
 * Host-level toast & send-undo primary channel mounted inside `shell.overlay`.
 * Survives switching away from the mail panel so the 4.5s undo-send countdown,
 * action undo bar, and sync summary stay visible and interactive.
 */
export function GlobalToast({ store }: GlobalToastProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [now, setNow] = React.useState(() => Date.now());
  const [cancellingJobId, setCancellingJobId] = React.useState<string | null>(null);
  const refreshedJobRef = React.useRef<string | null>(null);
  const toastRef = React.useRef<HTMLDivElement | null>(null);
  const lastMessageRef = React.useRef('');
  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  React.useEffect(() => {
    store.setGlobalToastMounted?.(true);
    return () => {
      store.setGlobalToastMounted?.(false);
    };
  }, [store]);

  const relayJob = !snap.iamDenied && !snap.offline
    && snap.relayBanner?.kind === 'job'
    && snap.relayBanner.state === 'pending_undo'
    ? snap.relayBanner
    : null;
  const cancelMs = relayJob?.cancelBefore ? Date.parse(relayJob.cancelBefore) : NaN;
  const totalUndoMs = Math.max(1000, Number(relayJob?.undoWindowMs ?? 4500) || 4500);
  const isUndoCountdownActive = Boolean(relayJob && Number.isFinite(cancelMs) && now < cancelMs);
  const toastItem = snap.toastItem ?? null;

  React.useEffect(() => {
    if (!relayJob || !Number.isFinite(cancelMs)) return undefined;
    const initNow = Date.now();
    setNow(initNow);
    if (initNow >= cancelMs) return undefined;
    const timer = window.setInterval(() => {
      const curr = Date.now();
      setNow(curr);
      if (curr >= cancelMs) window.clearInterval(timer);
    }, 100);
    return () => window.clearInterval(timer);
  }, [relayJob?.id, cancelMs]);

  React.useEffect(() => {
    if (!relayJob || !Number.isFinite(cancelMs)) return;
    if (now >= cancelMs && refreshedJobRef.current !== relayJob.id) {
      refreshedJobRef.current = relayJob.id;
      void store.refreshBootstrap();
    }
  }, [now, cancelMs, relayJob, store]);

  React.useEffect(() => {
    if (toastItem?.kind === 'undo' && typeof toastItem.expiresAt === 'number') {
      const tick = () => setNow(Date.now());
      tick();
      const timer = window.setInterval(tick, 500);
      return () => window.clearInterval(timer);
    }
    return undefined;
  }, [toastItem?.id, toastItem?.kind, toastItem?.expiresAt]);

  React.useEffect(() => {
    if (!snap.statusMessage && !toastItem) return undefined;
    const expiresAt = toastItem?.expiresAt;
    const delay = typeof expiresAt === 'number'
      ? Math.max(100, expiresAt - Date.now())
      : (toastItem?.kind === 'undo' ? 15_000 : 3500);
    const timer = setTimeout(() => {
      if (store.showToast) store.showToast(null);
      else store.announce('');
    }, delay);
    return () => clearTimeout(timer);
  }, [snap.statusMessage, snap.statusNonce, toastItem?.id, toastItem?.expiresAt, toastItem?.kind, store]);

  const handleCancelSend = async () => {
    if (!relayJob || cancellingJobId === relayJob.id) return;
    setCancellingJobId(relayJob.id);
    try {
      const res = await store.apiFetch(`/send-jobs/${encodeURIComponent(relayJob.id)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (res.ok) {
        store.setSummaryCounts?.({ relayBanner: null });
        store.announce('已撤销发送，草稿已恢复到编辑框');
        void store.refreshBootstrap();
        store.requestNavigation?.({ view: 'mail', draftId: relayJob.draftId });
        store.openMailPanel?.();
      } else {
        store.announce('撤销窗口已过，请打开邮件工作台核对发送结果');
        void store.refreshBootstrap();
      }
    } finally {
      setCancellingJobId(null);
    }
  };

  const handleViewDetails = () => {
    if (!relayJob) return;
    store.requestNavigation?.({ view: 'mail', openReconcile: true });
    store.openMailPanel?.();
  };

  const hasVisibleToast = Boolean(isUndoCountdownActive || snap.statusMessage || toastItem);
  const currentMessage = toastItem?.message || snap.statusMessage;
  if (hasVisibleToast && !isUndoCountdownActive && currentMessage) {
    lastMessageRef.current = currentMessage;
  }
  const presence = useAnimatedPresence(hasVisibleToast, {
    exitMs: 100,
    elementRef: toastRef,
  });

  if (!presence.mounted) return null;

  if (isUndoCountdownActive && relayJob) {
    const remainMs = Math.max(0, cancelMs - now);
    const effectiveTotalMs = Math.max(totalUndoMs, remainMs);
    const remainSec = (remainMs / 1000).toFixed(1);
    const totalSec = (effectiveTotalMs / 1000).toFixed(1);
    const pct = Math.max(0, Math.min(100, (remainMs / effectiveTotalMs) * 100));
    const recipient = relayJob.recipientSummary ? ` · 致 ${relayJob.recipientSummary}` : '';
    return (
      <div
        ref={toastRef}
        className="fmail-global-toast fmail-global-toast-interactive"
        data-tone="warn"
        data-motion={presence.phase}
        role="alert"
        aria-live="polite"
        data-testid="fmail-global-toast"
      >
        <span className="fmail-global-toast-msg">
          待发送（可撤销）{recipient} · 剩余 <span className="fmail-global-toast-num">{remainSec} / {totalSec}</span> 秒
        </span>
        <div className="fmail-global-toast-actions">
          <button type="button" className="fmail-global-toast-btn" onClick={handleViewDetails}>
            查看详情
          </button>
          <button
            type="button"
            className="fmail-global-toast-btn"
            data-variant="warn"
            disabled={cancellingJobId === relayJob.id}
            onClick={() => void handleCancelSend()}
          >
            {cancellingJobId === relayJob.id ? '撤销中…' : '立即撤销发送'}
          </button>
        </div>
        <span
          className="fmail-global-toast-progress"
          aria-hidden="true"
          style={{ transform: `scaleX(${(pct / 100).toFixed(3)})` }}
        />
      </div>
    );
  }

  const displayMessage = toastItem?.message || snap.statusMessage || lastMessageRef.current;
  if (!displayMessage) return null;
  const isInteractive = Boolean(toastItem?.actionLabel && toastItem?.onAction);
  const undoRemainSec = toastItem?.kind === 'undo' && typeof toastItem.expiresAt === 'number'
    ? Math.max(0, Math.ceil((toastItem.expiresAt - now) / 1000))
    : null;
  const actionText = toastItem?.actionLabel
    ? (undoRemainSec !== null && toastItem.kind === 'undo' ? `撤销（${undoRemainSec}s）` : toastItem.actionLabel)
    : '';

  return (
    <div
      ref={toastRef}
      className={isInteractive ? 'fmail-global-toast fmail-global-toast-interactive' : 'fmail-global-toast'}
      data-tone={toastItem?.kind === 'undo' ? 'undo' : toastItem?.kind === 'sync' ? 'sync' : 'info'}
      data-motion={presence.phase}
      role="status"
      aria-live="polite"
      data-testid="fmail-global-toast"
    >
      <span className="fmail-global-toast-msg">
        {toastItem?.kind === 'sync' ? <IconCheck size={14} className="fmail-global-toast-icon" /> : null}
        <span>{displayMessage}</span>
      </span>
      {isInteractive ? (
        <button
          type="button"
          className="fmail-global-toast-btn"
          onClick={() => {
            const fn = toastItem?.onAction;
            if (store.showToast) store.showToast(null);
            else store.announce('');
            fn?.();
          }}
        >
          {actionText}
        </button>
      ) : null}
    </div>
  );
}
