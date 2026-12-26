import * as React from 'react';
import { SEND_JOB_LABELS, type MailSharedStore, type SendJobSnapshot } from './types.ts';

export interface SendJobStatusProps {
  jobs: SendJobSnapshot[];
  store: MailSharedStore;
  onJobUpdated: (job: SendJobSnapshot) => void;
}

const NON_TERMINAL_STATES = new Set<SendJobSnapshot['state']>(['pending_undo', 'ready', 'sending']);

export function SendJobStatus({ jobs, store, onJobUpdated }: SendJobStatusProps) {
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [now, setNow] = React.useState(() => Date.now());
  const jobsRef = React.useRef(jobs);
  jobsRef.current = jobs;
  const onJobUpdatedRef = React.useRef(onJobUpdated);
  onJobUpdatedRef.current = onJobUpdated;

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

  const prioritized = [
    ...jobs.filter((j) => NON_TERMINAL_STATES.has(j.state)),
    ...jobs.filter((j) => !NON_TERMINAL_STATES.has(j.state)),
  ];
  const activeJobs = prioritized.slice(0, 3);
  if (activeJobs.length === 0) return null;

  async function refreshSingleJob(job: SendJobSnapshot) {
    const refreshed = await store.apiFetch<SendJobSnapshot>(`/send-jobs/${encodeURIComponent(job.id)}`);
    if (refreshed.ok) {
      onJobUpdated({ ...job, ...refreshed.data });
    }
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
        store.announce('已取消发送');
      } else {
        await refreshSingleJob(job);
        store.announce('撤销窗口已结束或状态已更新');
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
        onJobUpdated({ ...job, state: res.data.state });
        store.announce('已更新发送结果');
      } else {
        await refreshSingleJob(job);
        store.announce('暂无法核对发送结果，请稍后重试');
      }
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }} aria-live="polite">
      {activeJobs.map((job) => {
        const canCancel = job.state === 'pending_undo' && job.cancelBefore && now < Date.parse(job.cancelBefore);
        const remainSec = canCancel && job.cancelBefore
          ? Math.max(1, Math.ceil((Date.parse(job.cancelBefore) - now) / 1000))
          : 0;
        return (
          <div key={job.id} className="fmail-job-bar" role="status">
            <span>
              {SEND_JOB_LABELS[job.state] ?? job.state}
              {canCancel ? `（剩余 ${remainSec} 秒）` : ''}
            </span>
            <div className="fmail-topbar-right">
              {canCancel ? (
                <button type="button" className="fmail-btn" disabled={busyId === job.id} onClick={() => void handleCancel(job)}>
                  撤销发送
                </button>
              ) : null}
              {job.state === 'sent_unknown' ? (
                <button type="button" className="fmail-btn" disabled={busyId === job.id} onClick={() => void handleReconcile(job)}>
                  核对发送结果
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
