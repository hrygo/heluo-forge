import * as React from 'react';
import { SEND_JOB_LABELS, type MailSharedStore, type SendJobSnapshot } from './types.ts';

export interface SendJobStatusProps {
  jobs: SendJobSnapshot[];
  store: MailSharedStore;
  onJobUpdated: (job: SendJobSnapshot) => void;
}

export function SendJobStatus({ jobs, store, onJobUpdated }: SendJobStatusProps) {
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [now, setNow] = React.useState(() => Date.now());

  React.useEffect(() => {
    const hasPending = jobs.some((j) => j.state === 'pending_undo');
    if (!hasPending) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [jobs]);

  const activeJobs = jobs.slice(0, 3);
  if (activeJobs.length === 0) return null;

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
