import * as React from 'react';
import { SEND_JOB_LABELS, type MailRecallRequest, type MailSharedStore, type SendJobResolution, type SendJobSnapshot } from './types.ts';
import { useUndoCountdown } from './use-undo-countdown.ts';

export interface SendJobStatusProps {
  jobs: SendJobSnapshot[];
  store: MailSharedStore;
  readOnly?: boolean;
  supportsSentLookup?: boolean;
  unverifiedRecalls?: MailRecallRequest[];
  onRecallUpdated?: (recall: MailRecallRequest) => void;
  onJobUpdated: (job: SendJobSnapshot) => void;
  onJobResolved?: (job: SendJobSnapshot, resolution: SendJobResolution) => Promise<void> | void;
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

function reconcileReasonHint(reason: string | null | undefined): string {
  switch (reason) {
    case 'lookup_unsupported':
      return '当前邮件服务不支持自动关联核对，请先查看「已发送」文件夹，再选择下方人工处置方式';
    case 'lookup_error':
      return '核对时连接邮件服务超时或失败，请先查看「已发送」文件夹，再选择人工处置方式';
    case 'not_found':
      return '未在已发送记录中找到唯一匹配邮件，请人工核实后再处置';
    default:
      return '邮件服务未返回确认回执，系统不会自动重发；请先核实「已发送」后再选择人工处置方式';
  }
}

function resolutionConfirmCopy(jobState: SendJobSnapshot['state'], resolution: SendJobResolution): { detail: string; confirmLabel: string } {
  if (resolution === 'retry_edit') {
    if (jobState === 'failed_known') {
      return {
        detail: '上次投递已确认未发出，解锁后可继续编辑并重新发起发送（不会自动重发）。',
        confirmLabel: '确认解锁并编辑',
      };
    }
    return {
      detail: '警示：若原邮件已发出，再次发送可能导致重复投递。系统不会自动重发，仅解除锁定并打开草稿。',
      confirmLabel: '确认解锁并编辑',
    };
  }
  if (resolution === 'mark_sent') {
    return {
      detail: '仅在您已于「已发送」或收件人处确认邮件送达后执行；确认后本条发送任务将关闭并保留操作记录。',
      confirmLabel: '确认标记已发送',
    };
  }
  if (resolution === 'mark_failed') {
    return {
      detail: '仅在您确认该邮件未发出后执行；本条发送任务将标记为发送失败，不会自动重发。',
      confirmLabel: '确认标记失败',
    };
  }
  if (resolution === 'discard_draft') {
    return {
      detail: '将关闭本条发送任务并舍弃对应本地草稿，不会自动撤回或重发邮件。',
      confirmLabel: '确认关闭并舍弃',
    };
  }
  return {
    detail: '将关闭当前发送任务并解除草稿锁定，不会自动重发。',
    confirmLabel: '确认解锁',
  };
}

function sendJobDisplayLabel(job: SendJobSnapshot): string {
  if (job.state === 'pending_undo') return '待发送 · 可撤销';
  if (job.state === 'cancelled') {
    if (job.errorCode === 'MANUAL_DISCARD') return '已关闭并舍弃草稿';
    if (job.errorCode === 'MANUAL_UNLOCK' || job.errorCode === 'MANUAL_RETRY_UNLOCK') return '已关闭发送任务并解锁草稿';
  }
  return SEND_JOB_LABELS[job.state] ?? job.state;
}

export function SendJobStatus({
  jobs,
  store,
  readOnly = false,
  supportsSentLookup = true,
  unverifiedRecalls = [],
  onRecallUpdated,
  onJobUpdated,
  onJobResolved,
  onDraftReopen,
  onOpenSentFolder,
  onJobSettledSent,
}: SendJobStatusProps) {
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [dismissedIds, setDismissedIds] = React.useState<string[]>([]);
  const [reconcileReasonById, setReconcileReasonById] = React.useState<Record<string, string>>({});
  const [pendingResolve, setPendingResolve] = React.useState<{ jobId: string; resolution: SendJobResolution } | null>(null);
  const [pendingRecallResolve, setPendingRecallResolve] = React.useState<{ recallId: string; resolution: 'mark_delivered' | 'mark_recalled' } | null>(null);
  const busyRef = React.useRef<string | null>(null);
  const cancelResolveBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const jobsRef = React.useRef(jobs);
  jobsRef.current = jobs;
  const onJobUpdatedRef = React.useRef(onJobUpdated);
  onJobUpdatedRef.current = onJobUpdated;
  const onJobSettledSentRef = React.useRef(onJobSettledSent);
  onJobSettledSentRef.current = onJobSettledSent;
  const prevStateByJobRef = React.useRef<Map<string, SendJobSnapshot['state']>>(new Map());
  const undoDurationRef = React.useRef<Map<string, number>>(new Map());

  const dismissJob = React.useCallback((jobId: string) => {
    if (!jobId) return;
    setDismissedIds((prev) => (prev.includes(jobId) ? prev : [...prev, jobId]));
  }, []);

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
    setPendingResolve((prev) => {
      if (readOnly || !prev) return null;
      const target = jobs.find((j) => j.id === prev.jobId);
      if (!target) return null;
      if (target.state === 'sent_unknown') return prev;
      if (target.state === 'failed_known' && prev.resolution !== 'mark_sent') return prev;
      return null;
    });
  }, [jobs, readOnly]);

  const nonTerminalIds = jobs
    .filter((j) => NON_TERMINAL_STATES.has(j.state))
    .map((j) => j.id)
    .join(',');

  const latestPendingCancelIso = React.useMemo(() => {
    let maxMs = -Infinity;
    let best: string | null = null;
    for (const job of jobs) {
      if (job.state !== 'pending_undo' || !job.cancelBefore) continue;
      const ms = Date.parse(job.cancelBefore);
      if (Number.isFinite(ms) && ms > maxMs) {
        maxMs = ms;
        best = job.cancelBefore;
      }
    }
    return best;
  }, [jobs]);
  const { nowMs: now } = useUndoCountdown(latestPendingCancelIso, Boolean(latestPendingCancelIso));

  React.useEffect(() => {
    if (!nonTerminalIds || readOnly) return;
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
  }, [nonTerminalIds, readOnly, store]);

  React.useEffect(() => {
    if (pendingResolve || pendingRecallResolve) cancelResolveBtnRef.current?.focus?.();
  }, [pendingRecallResolve, pendingResolve]);

  const visibleJobs = jobs.filter((j) => !dismissedIds.includes(j.id));
  const nonTerminalJobs = visibleJobs.filter((j) => NON_TERMINAL_STATES.has(j.state));
  const unknownJobsAll = visibleJobs.filter((j) => j.state === 'sent_unknown');
  const otherJobs = visibleJobs.filter((j) => !NON_TERMINAL_STATES.has(j.state) && j.state !== 'sent_unknown');
  const otherLimit = Math.max(0, 3 - unknownJobsAll.length);
  // Never truncate sent_unknown reconciliation items!
  const activeJobs = [...nonTerminalJobs.slice(0, 3), ...unknownJobsAll, ...otherJobs.slice(0, otherLimit)];
  const activeUnverifiedRecalls = unverifiedRecalls.filter((r) => r.state === 'recall_unverified');
  if (activeJobs.length === 0 && activeUnverifiedRecalls.length === 0) return null;

  async function refreshSingleJob(job: SendJobSnapshot): Promise<boolean> {
    const refreshed = await store.apiFetch<SendJobSnapshot>(`/send-jobs/${encodeURIComponent(job.id)}`);
    if (refreshed.ok) {
      onJobUpdated({ ...job, ...refreshed.data });
      return true;
    }
    return false;
  }

  async function handleCancel(job: SendJobSnapshot) {
    if (busyRef.current) return;
    busyRef.current = job.id;
    setBusyId(job.id);
    try {
      const res = await store.apiFetch<{ id: string; state: SendJobSnapshot['state'] }>(
        `/send-jobs/${encodeURIComponent(job.id)}/cancel`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (res.ok) {
        store.setSummaryCounts?.({ relayBanner: null });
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
      busyRef.current = null;
      setBusyId(null);
    }
  }

  async function handleReconcile(job: SendJobSnapshot) {
    if (busyRef.current) return;
    busyRef.current = job.id;
    setBusyId(job.id);
    try {
      const res = await store.apiFetch<{ state: SendJobSnapshot['state']; reason?: string | null; checkedAt?: string }>(
        `/send-jobs/${encodeURIComponent(job.id)}/reconcile`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (res.ok) {
        onJobUpdated({ ...job, ...res.data });
        if (res.data.state === 'sent_unknown') {
          const reason = res.data.reason ?? 'not_found';
          setReconcileReasonById((prev) => ({ ...prev, [job.id]: reason }));
          store.announce(reconcileReasonHint(reason));
        } else if (res.data.state === 'sent') {
          setPendingResolve((prev) => (prev?.jobId === job.id ? null : prev));
          store.announce('已确认邮件发送成功');
        } else {
          store.announce('已更新发送结果');
        }
      } else {
        const refreshed = await refreshSingleJob(job);
        const message = res.code === 'RATE_LIMITED'
          ? '核对过于频繁，请稍后再试或直接选择人工处置'
          : (refreshed ? '暂无法自动核对发送结果，请查看「已发送」后人工处置' : '暂时无法刷新发送状态，请稍后重试');
        store.announce(message);
      }
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  }

  async function handleResolve(job: SendJobSnapshot, resolution: SendJobResolution) {
    if (busyRef.current) return;
    busyRef.current = job.id;
    setBusyId(job.id);
    try {
      const res = await store.apiFetch<SendJobSnapshot & { draftUnlocked?: boolean; draftDiscarded?: boolean }>(
        `/send-jobs/${encodeURIComponent(job.id)}/resolve`,
        { method: 'POST', body: JSON.stringify({ resolution, confirm: true }) },
      );
      if (res.ok) {
        setPendingResolve(null);
        dismissJob(job.id);
        onJobUpdated({ ...job, ...res.data });
        if (resolution === 'retry_edit' && typeof onDraftReopen === 'function') {
          try {
            await onDraftReopen(job.draftId);
          } catch {
            // Keep announcement visible even if draft reopen fails; user can retry from DraftsPanel.
          }
        }
        try {
          await onJobResolved?.({ ...job, ...res.data }, resolution);
        } catch {
          // Keep announcement visible if follow-up refresh fails.
        }
        const msg = resolution === 'mark_sent'
          ? '已人工标记为已发送'
          : resolution === 'mark_failed'
            ? '已人工标记为发送失败（不会自动重发）'
            : resolution === 'discard_draft'
              ? '已关闭发送任务并舍弃本地草稿'
              : '已关闭发送任务并解锁草稿（不会自动重发）';
        store.announce(msg);
      } else {
        await refreshSingleJob(job);
        store.announce('人工处置失败，请刷新状态后重试');
      }
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  }

  const handleReconcileRecall = async (recall: MailRecallRequest) => {
    if (busyRef.current) return;
    busyRef.current = recall.id;
    setBusyId(recall.id);
    try {
      const res = await store.apiFetch<MailRecallRequest & { verified?: boolean }>(
        `/recall-requests/${encodeURIComponent(recall.id)}/reconcile`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      if (res.ok) {
        onRecallUpdated?.(res.data);
        store.announce(res.data.verified ? '已复核并更新撤回状态' : '暂无法自动核验撤回结果，请人工确认');
      } else {
        store.announce('复核撤回状态失败，请稍后重试');
      }
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  };

  const handleResolveRecall = async (recall: MailRecallRequest, resolution: 'mark_delivered' | 'mark_recalled') => {
    if (busyRef.current) return;
    busyRef.current = recall.id;
    setBusyId(recall.id);
    try {
      const res = await store.apiFetch<MailRecallRequest>(
        `/recall-requests/${encodeURIComponent(recall.id)}/resolve`,
        { method: 'POST', body: JSON.stringify({ resolution, confirm: true }) },
      );
      if (res.ok) {
        setPendingRecallResolve(null);
        onRecallUpdated?.(res.data);
        store.announce(resolution === 'mark_recalled' ? '已标记撤回成功' : '已标记仍已送达');
      } else {
        store.announce('人工核验撤回失败，请刷新重试');
      }
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  };

  const unknownJobsCount = unknownJobsAll.length;
  const pendingVerifyTotal = unknownJobsCount + activeUnverifiedRecalls.length;

  return (
    <div className="fmail-job-stack">
      {pendingVerifyTotal > 0 ? (
        <div className="fmail-job-reconcile-header" role="status" data-testid="fmail-reconcile-desk">
          <span>投递与撤回待核验对账台</span>
          <span className="fmail-badge" data-tone="warn">待核验 {pendingVerifyTotal} 项</span>
          <span className="fmail-wb-item-meta">绝不自动重试发信或撤回，请人工核对后处置</span>
        </div>
      ) : null}
      {activeUnverifiedRecalls.map((recall) => {
        const confirming = pendingRecallResolve?.recallId === recall.id ? pendingRecallResolve.resolution : null;
        const recallMeta = [
          recall.subject ? `「${recall.subject}」` : '',
          recall.toSummary ? `致 ${recall.toSummary}` : '',
        ].filter(Boolean).join(' · ');
        return (
          <div key={recall.id} className="fmail-job-bar" data-tone="warn" role="status">
            <span className="fmail-job-copy">
              <span>撤回结果待核验{recallMeta ? ` · ${recallMeta}` : ' — 请在企业邮箱确认'}</span>
              <span className="fmail-job-hint">系统不会自动重复触发撤回，请先核实再人工标记。</span>
            </span>
            {!readOnly ? (
              <div className="fmail-job-actions">
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  disabled={busyId === recall.id}
                  onClick={() => void handleReconcileRecall(recall)}
                >
                  复核状态
                </button>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  disabled={busyId === recall.id}
                  onClick={() => setPendingRecallResolve({ recallId: recall.id, resolution: 'mark_delivered' })}
                >
                  标记仍已送达
                </button>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  disabled={busyId === recall.id}
                  onClick={() => setPendingRecallResolve({ recallId: recall.id, resolution: 'mark_recalled' })}
                >
                  标记已撤回
                </button>
              </div>
            ) : null}
            {confirming ? (
              <div className="fmail-job-confirm" role="group" aria-label="撤回人工核验确认">
                <span>
                  {confirming === 'mark_recalled'
                    ? '请确认已在企业邮箱核实原邮件已被撤回。'
                    : '请确认已在企业邮箱核实原邮件仍已送达。'}
                </span>
                <div className="fmail-batch-actions">
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-variant={confirming === 'mark_recalled' ? 'danger' : 'primary'}
                    disabled={busyId === recall.id}
                    onClick={() => void handleResolveRecall(recall, confirming)}
                  >
                    {confirming === 'mark_recalled' ? '确认标记已撤回' : '确认标记仍已送达'}
                  </button>
                  <button ref={cancelResolveBtnRef} type="button" className="fmail-btn fmail-btn-compact" onClick={() => setPendingRecallResolve(null)}>
                    取消
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        );
      })}
      {activeJobs.map((job) => {
        const cancelMs = job.cancelBefore ? Date.parse(job.cancelBefore) : NaN;
        const canCancel = job.state === 'pending_undo' && Number.isFinite(cancelMs) && now < cancelMs;
        const remainMs = canCancel ? Math.max(0, cancelMs - now) : 0;
        const totalUndoMs = undoDurationRef.current.get(job.id) ?? 4500;
        const remainSec = canCancel ? (remainMs / 1000).toFixed(1) : '0.0';
        const totalSec = (totalUndoMs / 1000).toFixed(1);
        const progressPct = canCancel ? Math.max(0, Math.min(100, (remainMs / totalUndoMs) * 100)) : 0;
        const canDismiss = DISMISSIBLE_STATES.has(job.state);
        const canReedit = ((job.state === 'cancelled' && job.errorCode !== 'MANUAL_DISCARD') || job.state === 'expired_unsent')
          && typeof onDraftReopen === 'function';
        const isUnknown = job.state === 'sent_unknown';
        const isFailedKnown = job.state === 'failed_known';
        const isSubmittingAfterUndo = job.state === 'pending_undo' && !canCancel;
        const failureHint = isFailedKnown
          ? sendFailureHint(job.errorCode)
          : isUnknown
            ? reconcileReasonHint(supportsSentLookup === false ? 'lookup_unsupported' : (reconcileReasonById[job.id] ?? job.reconcile?.reason))
            : isSubmittingAfterUndo
              ? '撤销窗口已结束，正在提交发送…'
              : canCancel
                ? '撤销窗口结束后将提交投递'
                : '';
        const rawConfirm = pendingResolve?.jobId === job.id ? pendingResolve.resolution : null;
        const activeConfirm = rawConfirm && (isUnknown || (isFailedKnown && rawConfirm !== 'mark_sent'))
          ? rawConfirm
          : null;
        const confirmCopy = activeConfirm ? resolutionConfirmCopy(job.state, activeConfirm) : null;
        return (
          <div
            key={job.id}
            className="fmail-job-bar"
            data-tone={jobTone(job.state)}
            role={canCancel ? 'alert' : 'status'}
            aria-live={canCancel ? 'assertive' : 'polite'}
          >
            <span className="fmail-job-copy">
              <span>
                {isSubmittingAfterUndo ? '正在提交发送…' : sendJobDisplayLabel(job)}
                {canCancel ? <span aria-live="off"> · 剩余 {remainSec} / {totalSec} 秒</span> : null}
              </span>
              {job.subject ? <span className="fmail-job-subject">「{job.subject}」</span> : null}
              {failureHint ? <span className="fmail-job-hint">{failureHint}</span> : null}
            </span>
            <div className="fmail-job-actions">
              {!readOnly && canCancel ? (
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  data-variant="accent"
                  disabled={busyId === job.id}
                  onClick={() => void handleCancel(job)}
                >
                  立即撤销发送
                </button>
              ) : null}
              {(job.state === 'sent' || isUnknown) && onOpenSentFolder ? (
                <button type="button" className="fmail-btn fmail-btn-compact" onClick={onOpenSentFolder}>
                  查看已发送
                </button>
              ) : null}
              {!readOnly && canReedit ? (
                <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => void onDraftReopen?.(job.draftId)}>
                  重新编辑
                </button>
              ) : null}
              {!readOnly && isUnknown && supportsSentLookup !== false ? (
                <button type="button" className="fmail-btn fmail-btn-compact" disabled={busyId === job.id} onClick={() => void handleReconcile(job)}>
                  核对发送结果
                </button>
              ) : null}
              {!readOnly && isUnknown ? (
                <>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={busyId === job.id}
                    onClick={() => setPendingResolve({ jobId: job.id, resolution: 'mark_sent' })}
                  >
                    标记已发送
                  </button>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={busyId === job.id}
                    onClick={() => setPendingResolve({ jobId: job.id, resolution: 'mark_failed' })}
                  >
                    标记失败
                  </button>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={busyId === job.id}
                    onClick={() => setPendingResolve({ jobId: job.id, resolution: 'retry_edit' })}
                  >
                    解锁并重新编辑
                  </button>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-variant="ghost"
                    disabled={busyId === job.id}
                    onClick={() => setPendingResolve({ jobId: job.id, resolution: 'discard_draft' })}
                  >
                    关闭并舍弃草稿
                  </button>
                </>
              ) : null}
              {!readOnly && isFailedKnown ? (
                <>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={busyId === job.id}
                    onClick={() => setPendingResolve({ jobId: job.id, resolution: 'retry_edit' })}
                  >
                    解锁并重新编辑
                  </button>
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-variant="ghost"
                    disabled={busyId === job.id}
                    onClick={() => setPendingResolve({ jobId: job.id, resolution: 'discard_draft' })}
                  >
                    关闭并舍弃草稿
                  </button>
                </>
              ) : null}
              {canDismiss ? (
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  data-variant="ghost"
                  aria-label="关闭此条发送状态"
                  onClick={() => dismissJob(job.id)}
                >
                  关闭
                </button>
              ) : null}
            </div>
            {activeConfirm && confirmCopy ? (
              <div className="fmail-job-confirm" role="group" aria-label="人工处置二次确认" data-testid="fmail-job-resolve-confirm">
                <span>{confirmCopy.detail}</span>
                <div className="fmail-batch-actions">
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-variant={activeConfirm === 'discard_draft' ? 'danger' : 'primary'}
                    disabled={busyId === job.id}
                    onClick={() => void handleResolve(job, activeConfirm)}
                  >
                    {confirmCopy.confirmLabel}
                  </button>
                  <button
                    ref={cancelResolveBtnRef}
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    disabled={busyId === job.id}
                    onClick={() => setPendingResolve(null)}
                  >
                    取消
                  </button>
                </div>
              </div>
            ) : null}
            {canCancel ? (
              <div
                className="fmail-job-progress"
                data-progress={Math.round(progressPct)}
                style={{ transform: `scaleX(${(progressPct / 100).toFixed(4)})` }}
                aria-hidden="true"
              />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
