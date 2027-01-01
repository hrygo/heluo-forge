import * as React from 'react';
import { IconClock } from './icons.tsx';
import { useInlineConfirm } from './use-inline-confirm.ts';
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

function formatSchedulePlan(task: BriefingScheduleTask): string {
  const timeLabel = task.time.slice(0, 5) || '08:50';
  if (task.kind === 'daily') return `每天 ${timeLabel}`;
  const days = [...task.weekdays].sort((a, b) => a - b);
  if (days.length === 5 && days.every((d, i) => d === i + 1)) {
    return `每个工作日 ${timeLabel}`;
  }
  if (days.length === 7) return `每天 ${timeLabel}`;
  const labels = days
    .map((d) => WEEKDAY_LABELS.find((w) => w.day === d)?.label ?? '')
    .filter(Boolean);
  return labels.length > 0 ? `每周${labels.join('、')} ${timeLabel}` : `按周 ${timeLabel}`;
}

function formatLastDelivery(task: BriefingScheduleTask): string {
  const deliveredAt = task.lastDelivery?.deliveredAt ?? task.lastDeliveredAt ?? null;
  if (!deliveredAt) {
    return task.executionActive ? '投递处理中（尚未确认完成执行）' : '尚未投递';
  }
  const ts = Date.parse(deliveredAt);
  const clock = Number.isNaN(ts)
    ? deliveredAt
    : new Date(ts).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  return task.executionActive ? `${clock} · 已投递至会话（排队/运行中）` : `${clock} · 已投递至会话`;
}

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
  const [editing, setEditing] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [kind, setKind] = React.useState<'weekly' | 'daily'>('weekly');
  const [time, setTime] = React.useState('08:50');
  const [weekdays, setWeekdays] = React.useState<number[]>(DEFAULT_WEEKDAYS);
  const [active, setActive] = React.useState(true);
  const [notice, setNotice] = React.useState('');
  const [noticeTone, setNoticeTone] = React.useState<'idle' | 'ok' | 'error'>('idle');
  const confirmDelete = useInlineConfirm<'delete'>(6000);
  const mountedRef = React.useRef(true);
  const reqSeqRef = React.useRef(0);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqSeqRef.current += 1;
    };
  }, []);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  const access = resolveMailAccess(snap);
  const accountId = access.accountId;
  const [serverSupported, setServerSupported] = React.useState<boolean | null>(null);
  const supported = access.isConnected && snap.bootstrap?.capabilities?.supportsScheduledBriefing === true && serverSupported !== false;

  const hydrateFromTask = React.useCallback((next: BriefingScheduleTask | null) => {
    setTask(next);
    if (!next) return;
    setKind(next.kind);
    setTime(next.time.slice(0, 5) || '08:50');
    setWeekdays(next.weekdays.length > 0 ? next.weekdays : DEFAULT_WEEKDAYS);
    setActive(next.active);
  }, []);

  React.useEffect(() => {
    if (!access.isConnected || snap.bootstrap?.capabilities?.supportsScheduledBriefing !== true) {
      setTask(null);
      setServerSupported(null);
      setLoading(false);
      return undefined;
    }
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const res = await store.apiFetch<BriefingScheduleSnapshot & { supported?: boolean }>('/briefing/schedule');
        if (cancelled) return;
        if (res.ok) {
          if (res.data.supported === false) {
            setServerSupported(false);
            setTask(null);
          } else {
            setServerSupported(true);
            hydrateFromTask(res.data.task ?? null);
          }
        } else {
          setNotice('读取定时晨报计划失败，请稍后重试');
          setNoticeTone('error');
        }
      } catch {
        if (!cancelled) {
          setNotice('读取定时晨报计划失败，请稍后重试');
          setNoticeTone('error');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [access.isConnected, accountId, hydrateFromTask, snap.bootstrap?.capabilities?.supportsScheduledBriefing, store]);

  if (!supported) {
    const content = (
      <div className="fmail-schedule-guide" role="note" data-testid="fmail-briefing-schedule-guide">
        当前环境未开启自动定时时，仍可在晨报抽屉随时一键手动生成（只读汇总，零自动发信）。
      </div>
    );
    if (compact) return content;
    return (
      <section className="fmail-settings-card fmail-schedule-card" aria-label="晨报定时设置">
        <div className="fmail-settings-card-head">
          <h3 className="fmail-settings-card-title"><IconClock size={15} /><span>晨报定时设置</span></h3>
          <span className="fmail-badge">未启用</span>
        </div>
        {content}
      </section>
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
    const seq = ++reqSeqRef.current;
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
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      if (res.ok) {
        hydrateFromTask(res.data.task ?? null);
        setEditing(false);
        setNotice(active ? '已保存定时晨报计划（只读汇总，零自动发信）' : '已暂停定时晨报计划');
        setNoticeTone('ok');
        store.announce('已更新定时晨报计划');
      } else {
        setNotice('保存定时晨报计划失败，请检查时间格式后重试');
        setNoticeTone('error');
      }
    } catch {
      if (mountedRef.current && seq === reqSeqRef.current) {
        setNotice('保存定时晨报计划失败，请稍后重试');
        setNoticeTone('error');
      }
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setBusy(false);
    }
  };

  const handleRunNow = async () => {
    if (busy || !task) return;
    const seq = ++reqSeqRef.current;
    setBusy(true);
    setNotice('');
    try {
      const res = await store.apiFetch<{ ok?: boolean; status?: string }>('/briefing/schedule/run', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      if (res.ok) {
        setNotice('已触发一次只读晨报汇总');
        setNoticeTone('ok');
        store.announce('已触发定时晨报立即执行');
        const refreshRes = await store.apiFetch<BriefingScheduleSnapshot>('/briefing/schedule');
        if (mountedRef.current && seq === reqSeqRef.current && refreshRes.ok && refreshRes.data?.task !== undefined) {
          hydrateFromTask(refreshRes.data.task);
        }
      } else {
        setNotice('立即执行失败，请稍后重试');
        setNoticeTone('error');
      }
    } catch {
      if (mountedRef.current && seq === reqSeqRef.current) {
        setNotice('立即执行失败，请稍后重试');
        setNoticeTone('error');
      }
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setBusy(false);
    }
  };

  const handleToggleActive = async () => {
    if (busy || !task) return;
    const seq = ++reqSeqRef.current;
    setBusy(true);
    setNotice('');
    try {
      const res = await store.apiFetch<BriefingScheduleSnapshot>('/briefing/schedule', {
        method: 'PUT',
        body: JSON.stringify({
          kind: task.kind,
          time: task.time,
          weekdays: task.weekdays,
          active: !task.active,
          timeZone: task.timeZone,
        }),
      });
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      if (res.ok) {
        const nextTask = res.data.task ?? { ...task, active: !task.active };
        hydrateFromTask(nextTask);
        setNotice(!task.active ? '已开启定时晨报' : '已暂停定时晨报');
        setNoticeTone('ok');
        store.announce(!task.active ? '已开启定时晨报' : '已暂停定时晨报');
      } else {
        setNotice('切换定时晨报开关失败，请稍后重试');
        setNoticeTone('error');
      }
    } catch {
      if (mountedRef.current && seq === reqSeqRef.current) {
        setNotice('切换定时晨报开关失败，请稍后重试');
        setNoticeTone('error');
      }
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (busy || !task) return;
    const seq = ++reqSeqRef.current;
    setBusy(true);
    setNotice('');
    try {
      const res = await store.apiFetch<BriefingScheduleSnapshot>('/briefing/schedule', {
        method: 'DELETE',
        body: JSON.stringify({}),
      });
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      if (res.ok) {
        setTask(null);
        setEditing(false);
        setNotice('已删除定时晨报计划');
        setNoticeTone('ok');
        store.announce('已删除定时晨报计划');
      } else {
        setNotice('删除定时晨报计划失败，请稍后重试');
        setNoticeTone('error');
      }
    } catch {
      if (mountedRef.current && seq === reqSeqRef.current) {
        setNotice('删除定时晨报计划失败，请稍后重试');
        setNoticeTone('error');
      }
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setBusy(false);
    }
  };

  const handleOpenSchedules = () => {
    const ok = store.openPeerPanel?.('schedules');
    if (ok === false) {
      setNotice('当前宿主暂不支持直接打开定时任务管理，请从侧边栏手动进入。');
      setNoticeTone('idle');
    }
  };

  const showEditor = !task || editing;

  return (
    <section
      className={compact ? 'fmail-schedule-card fmail-schedule-card-compact' : 'fmail-settings-card fmail-schedule-card'}
      aria-label="晨报定时设置（联动系统定时任务）"
      data-testid="fmail-briefing-schedule-card"
    >
      <div className="fmail-settings-card-head">
        <div className="fmail-settings-label-col">
          {compact ? (
            <h4 className="fmail-settings-card-title">
              <IconClock size={15} />
              <span>晨报定时设置（联动系统定时任务）</span>
            </h4>
          ) : (
            <h3 className="fmail-settings-card-title">
              <IconClock size={15} />
              <span>晨报定时设置（联动系统定时任务）</span>
            </h3>
          )}
          <span className="fmail-settings-hint">按设定时间自动汇总近 24 小时正常来信，生成晨报并投递到指定对话。</span>
        </div>
        <div className="fmail-batch-actions">
          <span className="fmail-badge" data-tone="ok">只读汇总 · 零自动发信</span>
          {task ? (
            <button
              type="button"
              role="switch"
              aria-checked={task.active}
              className="fmail-rules-switch"
              data-checked={task.active ? 'true' : 'false'}
              disabled={busy}
              onClick={() => void handleToggleActive()}
            >
              {task.active ? '已开启' : '已暂停'}
            </button>
          ) : null}
        </div>
      </div>

      {loading ? (
        <div className="fmail-settings-hint">正在读取当前计划…</div>
      ) : (
        <div className="fmail-schedule-controls">
          {task ? (
            <div className="fmail-schedule-summary" data-testid="fmail-briefing-schedule-summary">
              <div className="fmail-schedule-summary-row">
                <span className="fmail-settings-hint">执行计划</span>
                <span>{formatSchedulePlan(task)}{task.active ? '' : '（已暂停）'}</span>
              </div>
              <div className="fmail-schedule-summary-row">
                <span className="fmail-settings-hint">投递目标</span>
                <span>
                  {task.targetSessionId ? '每日晨报固定对话' : '新建晨报对话'}
                  {task.workspaceId ? `（工作区 ${task.workspaceId.slice(0, 8)}）` : ''}
                </span>
              </div>
              <div className="fmail-schedule-summary-row">
                <span className="fmail-settings-hint">目标会话状态</span>
                <span className="fmail-schedule-status">
                  <span className="fmail-schedule-dot" data-tone={task.executionActive ? 'warn' : 'ok'} aria-hidden="true" />
                  <span>{task.executionActive ? '队列执行中' : '空闲'}</span>
                </span>
              </div>
              <div className="fmail-schedule-summary-row">
                <span className="fmail-settings-hint">最近投递</span>
                <span>{formatLastDelivery(task)}</span>
              </div>
              <span className="fmail-settings-hint">仅展示本地调度状态；若小原 Work 未运行或邮箱会话过期，将跳过本次汇总且不自动发信。</span>
            </div>
          ) : null}

          {task ? (
            <div className="fmail-schedule-actions">
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                data-variant="primary"
                disabled={busy}
                onClick={() => void handleRunNow()}
              >
                立即执行
              </button>
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                disabled={busy}
                onClick={() => {
                  if (editing && task) hydrateFromTask(task);
                  setEditing((prev) => !prev);
                }}
              >
                {editing ? '收起编辑' : '编辑计划'}
              </button>
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                data-testid="fmail-open-schedules-btn"
                onClick={handleOpenSchedules}
              >
                前往定时任务管理
              </button>
            </div>
          ) : null}

          {showEditor ? (
            <>
              <div className="fmail-schedule-row">
                <span className="fmail-settings-hint">汇总频率</span>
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
                    {active ? '已开启' : '已暂停'}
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
                  confirmDelete.isArmed('delete') ? (
                    <>
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        data-variant="danger"
                        disabled={busy}
                        onClick={() => {
                          confirmDelete.disarm();
                          void handleDelete();
                        }}
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        disabled={busy}
                        onClick={() => confirmDelete.disarm()}
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-compact"
                      data-variant="danger"
                      disabled={busy}
                      onClick={() => confirmDelete.arm('delete')}
                    >
                      删除计划
                    </button>
                  )
                ) : (
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact"
                    data-testid="fmail-open-schedules-btn"
                    onClick={handleOpenSchedules}
                  >
                    前往定时任务管理
                  </button>
                )}
              </div>
            </>
          ) : null}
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
