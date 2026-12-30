import * as React from 'react';
import { IconClock } from './icons.tsx';
import {
  resolveMailAccess,
  type BriefingScheduleSnapshot,
  type BriefingScheduleTask,
  type MailSharedStore,
} from './types.ts';

export interface BriefingScheduleCardProps {
  store: MailSharedStore;
  compact?: boolean;
}

const WEEKDAY_LABELS: ReadonlyArray<{ day: number; label: string }> = [
  { day: 1, label: '一' },
  { day: 2, label: '二' },
  { day: 3, label: '三' },
  { day: 4, label: '四' },
  { day: 5, label: '五' },
  { day: 6, label: '六' },
  { day: 7, label: '日' },
];

const DEFAULT_WEEKDAYS = [1, 2, 3, 4, 5];

/**
 * Controlled daily/weekday briefing schedule manager (`F10` / `F19`).
 * When `capabilities.supportsScheduledBriefing` is false, renders the honest
 * degraded notice with zero fake save buttons. Always reminds the user that
 * scheduled runs only produce read-only summaries and never send mail.
 */
export function BriefingScheduleCard({ store, compact = false }: BriefingScheduleCardProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [task, setTask] = React.useState<BriefingScheduleTask | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [kind, setKind] = React.useState<'weekly' | 'daily'>('weekly');
  const [time, setTime] = React.useState('08:50');
  const [weekdays, setWeekdays] = React.useState<number[]>(DEFAULT_WEEKDAYS);
  const [active, setActive] = React.useState(true);
  const [notice, setNotice] = React.useState('');
  const [noticeTone, setNoticeTone] = React.useState<'idle' | 'ok' | 'error'>('idle');

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const access = resolveMailAccess(snap);
  const supported = access.isConnected && snap.bootstrap?.capabilities?.supportsScheduledBriefing === true;

  const hydrateFromTask = React.useCallback((next: BriefingScheduleTask | null) => {
    setTask(next);
    if (!next) return;
    setKind(next.kind);
    setTime(next.time.slice(0, 5) || '08:50');
    setWeekdays(next.weekdays.length > 0 ? next.weekdays : DEFAULT_WEEKDAYS);
    setActive(next.active);
  }, []);

  React.useEffect(() => {
    if (!supported) {
      setTask(null);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      const res = await store.apiFetch<BriefingScheduleSnapshot>('/briefing/schedule');
      if (cancelled) return;
      if (res.ok) {
        hydrateFromTask(res.data.task ?? null);
      } else {
        setNotice('读取定时晨报计划失败，请稍后重试');
        setNoticeTone('error');
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [hydrateFromTask, store, supported]);

  if (!supported) {
    return (
      <div className="fmail-schedule-guide" role="note" data-testid="fmail-briefing-schedule-guide">
        定时晨报：当前宿主版本暂不支持自动定时调度，可随时点击「生成新一期晨报」手动汇总。
      </div>
    );
  }

  const toggleWeekday = (day: number) => {
    setWeekdays((prev) => {
      if (prev.includes(day)) {
        return prev.length > 1 ? prev.filter((d) => d !== day) : prev;
      }
      return [...prev, day].sort((a, b) => a - b);
    });
  };

  const handleSave = async () => {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      const res = await store.apiFetch<BriefingScheduleSnapshot>('/briefing/schedule', {
        method: 'PUT',
        body: JSON.stringify({
          kind,
          time,
          ...(kind === 'weekly' ? { weekdays } : {}),
          active,
          timeZone: task?.timeZone || 'Asia/Shanghai',
        }),
      });
      if (res.ok) {
        hydrateFromTask(res.data.task ?? null);
        setNotice(active ? '已保存定时晨报计划（只读汇总，零自动发信）' : '已暂停定时晨报计划');
        setNoticeTone('ok');
        store.announce('已更新定时晨报计划');
      } else {
        setNotice('保存定时晨报计划失败，请检查时间格式后重试');
        setNoticeTone('error');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRunNow = async () => {
    if (busy || !task) return;
    setBusy(true);
    setNotice('');
    try {
      const res = await store.apiFetch<{ ok?: boolean; status?: string }>('/briefing/schedule/run', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setNotice('已触发一次只读晨报汇总');
        setNoticeTone('ok');
        store.announce('已触发定时晨报立即执行');
      } else {
        setNotice('立即执行失败，请稍后重试');
        setNoticeTone('error');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (busy || !task) return;
    setBusy(true);
    setNotice('');
    try {
      const res = await store.apiFetch<BriefingScheduleSnapshot>('/briefing/schedule', {
        method: 'DELETE',
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setTask(null);
        setNotice('已删除定时晨报计划');
        setNoticeTone('ok');
        store.announce('已删除定时晨报计划');
      } else {
        setNotice('删除定时晨报计划失败，请稍后重试');
        setNoticeTone('error');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      className={compact ? 'fmail-schedule-card fmail-schedule-card-compact' : 'fmail-settings-card fmail-schedule-card'}
      aria-label="定时晨报计划"
      data-testid="fmail-briefing-schedule-card"
    >
      <div className="fmail-settings-card-head">
        <div className="fmail-settings-label-col">
          <h3 className="fmail-settings-card-title">
            <IconClock size={15} />
            <span>定时晨报计划</span>
          </h3>
          <span className="fmail-settings-hint">按时生成近 24 小时正常来信摘要</span>
        </div>
        <span className="fmail-badge" data-tone="ok">只读汇总 · 零自动发信</span>
      </div>

      {loading ? (
        <div className="fmail-settings-hint">正在读取当前计划…</div>
      ) : (
        <div className="fmail-schedule-controls">
          <div className="fmail-schedule-row">
            <label className="fmail-settings-hint" htmlFor={compact ? 'fmail-sched-time-compact' : 'fmail-sched-time'}>
              汇总频率
            </label>
            <div className="fmail-batch-actions">
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                data-variant={kind === 'weekly' ? 'primary' : undefined}
                onClick={() => setKind('weekly')}
              >
                按周（工作日）
              </button>
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                data-variant={kind === 'daily' ? 'primary' : undefined}
                onClick={() => setKind('daily')}
              >
                每天
              </button>
            </div>
          </div>

          {kind === 'weekly' ? (
            <div className="fmail-schedule-row">
              <span className="fmail-settings-hint">运行日</span>
              <div className="fmail-schedule-days" role="group" aria-label="选择运行日">
                {WEEKDAY_LABELS.map(({ day, label }) => {
                  const selected = weekdays.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      className="fmail-schedule-day-btn"
                      data-active={selected ? 'true' : undefined}
                      aria-pressed={selected}
                      onClick={() => toggleWeekday(day)}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="fmail-schedule-row">
            <label className="fmail-settings-hint" htmlFor={compact ? 'fmail-sched-time-compact' : 'fmail-sched-time'}>
              触发时间（北京时间）
            </label>
            <div className="fmail-batch-actions">
              <input
                id={compact ? 'fmail-sched-time-compact' : 'fmail-sched-time'}
                type="time"
                className="fmail-schedule-time-input"
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                aria-pressed={active}
                data-variant={active ? 'primary' : undefined}
                onClick={() => setActive((prev) => !prev)}
              >
                {active ? '已启用' : '已暂停'}
              </button>
            </div>
          </div>

          <div className="fmail-schedule-actions">
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              data-variant="primary"
              disabled={busy}
              onClick={() => void handleSave()}
            >
              {busy ? '保存中…' : (task ? '保存计划' : '创建计划')}
            </button>
            {task ? (
              <>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  disabled={busy}
                  onClick={() => void handleRunNow()}
                >
                  立即执行
                </button>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  data-variant="danger"
                  disabled={busy}
                  onClick={() => void handleDelete()}
                >
                  删除计划
                </button>
              </>
            ) : null}
          </div>
        </div>
      )}

      {notice ? (
        <div
          role="status"
          className={noticeTone === 'error' ? 'fmail-danger-note' : 'fmail-settings-hint'}
        >
          {notice}
        </div>
      ) : null}
    </section>
  );
}
