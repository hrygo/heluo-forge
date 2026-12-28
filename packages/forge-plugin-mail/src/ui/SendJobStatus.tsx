import * as React from 'react';
import { SEND_JOB_LABELS, type MailSharedStore, type SendJobSnapshot } from './types.ts';

export interface SendJobStatusProps {
  jobs: SendJobSnapshot[];
  store: MailSharedStore;
  onJobUpdated: (job: SendJobSnapshot) => void;
  onDraftReopen?: (draftId: string) => Promise<boolean> | boolean;
  onOpenSentFolder?: () => void;
  onJobSettledSent?: (job: SendJobSnapshot) => void;
}

const NON_TERMINAL_STATES = new Set<SendJobSnapshot['state']>(['pending_undo', 'ready', 'sending']);
const DISMISSIBLE_STATES = new Set<SendJobSnapshot['state']>(['sent', 'cancelled', 'failed_known', 'expired_unsent']);

function jobTone(state: SendJobSnapshot['state']): 'success' | 'warn' | 'danger' | 'pending' {
  if (state === 'sent') return 'success';
  if (state === 'sent_unknown') return 'warn';
  if (state === 'failed_known' || state === 'expired_unsent') return 'danger';
  return 'pending';
}

function sendFailureHint(errorCode: string | null): string {
  switch (errorCode) {
    case 'IAM_DENIED':
      return '企业登录态已失效，重新登录后可重发';
    case 'MAIL_NOT_BOUND':
      return '邮箱连接已断开，重新验证后可重发';
    case 'CONFIRMATION_STALE':
      return '安全策略已更新，请重新确认后发送';
    case 'SAFETY_UNAVAILABLE':
      return '安全检查暂不可用，本次未发出';
    case 'TRANSPORT_UNAVAILABLE':
    case 'RATE_LIMITED':
      return '暂无法连接邮件服务，本次未发出';
    case 'STALE_REVISION':
      return '草稿已变更，请重新打开核对';
    default:
      return errorCode ? '投递未完成，可重新编辑后发送' : '';
  }
}

export function SendJobStatus({
  jobs,
  store,
  onJobUpdated,
  onDraftReopen,
  onOpenSentFolder,
  onJobSettledSent,
}: SendJobStatusProps) {
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [dismissedIds, setDismissedIds] = React.useState<string[]>([]);
  const [now, setNow] = React.useState(() => Date.now());
  const jobsRef = React.useRef(jobs);
  jobsRef.current = jobs;
  const onJobUpdatedRef = React.useRef(onJobUpdated);
  onJobUpdatedRef.current = onJobUpdated;
  const onJobSettledSentRef = React.useRef(onJobSettledSent);
  onJobSettledSentRef.current = onJobSettledSent;
  const prevStateByJobRef = React.useRef<Map<string, SendJobSnapshot['state']>>(new Map());
  const undoDurationRef = React.useRef<Map<string, number>>(new Map());

  React.useEffect(() => {
    const prevMap = prevStateByJobRef.current;
    for (const job of jobs) {
      const prev = prevMap.get(job.id);
      if (job.state === 'pending_undo' && job.cancelBefore && !undoDurationRef.current.has(job.id)) {
        const remain = Math.max(1000, Date.parse(job.cancelBefore) - Date.now());
        undoDurationRef.current.set(job.id, remain);
      }
      if (prev && NON_TERMINAL_STATES.has(prev) && job.state === 'sent') {
        onJobSettledSentRef.current?.(job);
      }
      prevMap.set(job.id, job.state);
    }
  }, [jobs]);

  const nonTerminalIds = jobs
    .filter((j) => NON_TERMINAL_STATES.has(j.state))
    .map((j) => j.id)
    .join(',');

  React.useEffect(() => {
    const hasPending = jobs.some((j) => j.state === 'pending_undo');
    if (!hasPending) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [jobs]);

  React.useEffect(() => {
    if (!nonTerminalIds) return;
    let disposed = false;
    let polling = false;
    const poll = async () => {
      if (disposed || polling || document.hidden) return;
      polling = true;
      try {
        const targets = jobsRef.current.filter((j) => NON_TERMINAL_STATES.has(j.state)).slice(0, 3);
        for (const job of targets) {
          if (disposed) break;
          const res = await store.apiFetch<SendJobSnapshot>(`/send-jobs/${encodeURIComponent(job.id)}`);
          if (
            !disposed
            && res.ok
            && (
              res.data.state !== job.state
              || res.data.cancelBefore !== job.cancelBefore
              || (res.data.errorCode ?? null) !== (job.errorCode ?? null)
              || (res.data.subject ?? '') !== (job.subject ?? '')
            )
          ) {
            onJobUpdatedRef.current({ ...job, ...res.data });
          }
        }
      } finally {
        polling = false;
      }
    };
    const timer = window.setInterval(() => void poll(), 1500);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [nonTerminalIds, store]);

  const visibleJobs = jobs.filter((j) => !dismissedIds.includes(j.id));
  const prioritized = [
    ...visibleJobs.filter((j) => NON_TERMINAL_STATES.has(j.state)),
    ...visibleJobs.filter((j) => !NON_TERMINAL_STATES.has(j.state)),
  ];
  const activeJobs = prioritized.slice(0, 3);
  if (activeJobs.length === 0) return null;

  async function refreshSingleJob(job: SendJobSnapshot): Promise<boolean> {
    const refreshed = await store.apiFetch<SendJobSnapshot>(`/send-jobs/${encodeURIComponent(job.id)}`);
    if (refreshed.ok) {
      onJobUpdated({ ...job, ...refreshed.data });
      return true;
    }
    return false;
  }

  async function handleCancel(job: SendJobSnapshot) {
    setBusyId(job.id);
    try {
      const res = await store.apiFetch<{ id: string; state: SendJobSnapshot['state'] }>(
        `/send-jobs/${encodeURIComponent(job.id)}/cancel`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (res.ok) {
        onJobUpdated({ ...job, state: res.data.state });
        let restored = false;
        if (typeof onDraftReopen === 'function') {
          try {
            restored = Boolean(await onDraftReopen(job.draftId));
          } catch {
            restored = false;
          }
        }
        store.announce(restored ? '已撤销发送，草稿已恢复到编辑框' : '已取消发送，可在草稿列表中继续编辑');
      } else {
        const refreshed = await refreshSingleJob(job);
        store.announce(refreshed ? '撤销窗口已结束或状态已更新' : '暂时无法刷新发送状态，请稍后重试');
      }
    } finally {
      setBusyId(null);
    }
  }

  async function handleReconcile(job: SendJobSnapshot) {
    setBusyId(job.id);
    try {
      const res = await store.apiFetch<{ state: SendJobSnapshot['state'] }>(
        `/send-jobs/${encodeURIComponent(job.id)}/reconcile`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (res.ok) {
        onJobUpdated({ ...job, ...res.data });
        if (res.data.state === 'sent_unknown') {
          store.announce('仍无法确认发送结果，请稍后再核对');
        } else if (res.data.state === 'sent') {
          store.announce('已确认邮件发送成功');
        } else {
          store.announce('已更新发送结果');
        }
      } else {
        const refreshed = await refreshSingleJob(job);
        store.announce(refreshed ? '暂无法核对发送结果，请稍后重试' : '暂时无法刷新发送状态，请稍后重试');
      }
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="fmail-job-stack" aria-live="polite">
      {activeJobs.map((job) => {
        const cancelMs = job.cancelBefore ? Date.parse(job.cancelBefore) : NaN;
        const canCancel = job.state === 'pending_undo' && Number.isFinite(cancelMs) && now < cancelMs;
        const remainMs = canCancel ? Math.max(0, cancelMs - now) : 0;
        const remainSec = canCancel ? Math.max(1, Math.ceil(remainMs / 1000)) : 0;
        const totalUndoMs = undoDurationRef.current.get(job.id) ?? 4500;
        const progressPct = canCancel ? Math.max(0, Math.min(100, (remainMs / totalUndoMs) * 100)) : 0;
        const canDismiss = DISMISSIBLE_STATES.has(job.state);
        const canReedit = (job.state === 'cancelled' || job.state === 'expired_unsent') && typeof onDraftReopen === 'function';
        const failureHint = job.state === 'failed_known' ? sendFailureHint(job.errorCode) : '';
        return (
          <div key={job.id} className="fmail-job-bar" data-tone={jobTone(job.state)} role="status">
            <span className="fmail-job-copy">
              <span>
                {SEND_JOB_LABELS[job.state] ?? job.state}
                {canCancel ? `（剩余 ${remainSec} 秒）` : ''}
              </span>
              {job.subject ? <span className="fmail-job-subject">「{job.subject}」</span> : null}
              {failureHint ? <span className="fmail-job-hint">{failureHint}</span> : null}
            </span>
            <div className="fmail-topbar-right">
              {canCancel ? (
                <button type="button" className="fmail-btn fmail-btn-compact" disabled={busyId === job.id} onClick={() => void handleCancel(job)}>
                  撤销发送
                </button>
              ) : null}
              {job.state === 'sent' && onOpenSentFolder ? (
                <button type="button" className="fmail-btn fmail-btn-compact" onClick={onOpenSentFolder}>
                  查看已发送
                </button>
              ) : null}
              {canReedit ? (
                <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => void onDraftReopen?.(job.draftId)}>
                  重新编辑
                </button>
              ) : null}
              {job.state === 'sent_unknown' ? (
                <button type="button" className="fmail-btn fmail-btn-compact" disabled={busyId === job.id} onClick={() => void handleReconcile(job)}>
                  核对发送结果
                </button>
              ) : null}
              {canDismiss ? (
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  data-variant="ghost"
                  aria-label="关闭此条发送状态"
                  onClick={() => setDismissedIds((prev) => (prev.includes(job.id) ? prev : [...prev, job.id]))}
                >
                  关闭
                </button>
              ) : null}
            </div>
            {canCancel ? (
              <div className="fmail-job-progress" style={{ width: `${progressPct}%` }} aria-hidden="true" />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
