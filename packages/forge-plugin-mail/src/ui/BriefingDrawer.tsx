import * as React from 'react';
import { useModalFocus } from './use-modal-focus.ts';
import type { MailSharedStore } from './types.ts';

interface BriefingAction {
  messageId: string;
  folderId: string;
  title: string;
  level: 'P0' | 'P1' | 'P2';
  priority: string;
  deadlineDisplay: { deadline: string | null; hasConflict: boolean; conflicts: Array<{ dates: string[] }> };
}

interface BriefingPreview {
  mode: string;
  sinceHours: number;
  emptyWindow: boolean;
  headline: string;
  counts: { total: number; p0: number; p1: number; p2: number };
  signals: {
    risk_count: number;
    action_create_count: number;
    action_relate_count: number;
    action_suggest_count: number;
    gap_count: number;
  };
  promotedP2Risks: Array<{ id: string; folderId: string; subject: string; risk: string }>;
  actions: BriefingAction[];
}

export interface BriefingDrawerProps {
  open: boolean;
  store: MailSharedStore;
  onClose: () => void;
  onOpenMessage: (folderId: string, messageId: string) => void;
}

export function BriefingDrawer({ open, store, onClose, onOpenMessage }: BriefingDrawerProps) {
  const [sinceHours, setSinceHours] = React.useState(24);
  const [data, setData] = React.useState<BriefingPreview | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const drawerRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);

  useModalFocus(open, drawerRef, closeRef, onClose);

  const loadPreview = React.useCallback(async (hours: number) => {
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<BriefingPreview>(`/briefing-preview?sinceHours=${hours}`);
      if (res.ok) setData(res.data);
      else setErrorText('生成晨报摘要失败');
    } finally {
      setLoading(false);
    }
  }, [store]);

  React.useEffect(() => {
    if (open) void loadPreview(sinceHours);
  }, [loadPreview, open, sinceHours]);

  if (!open) return null;

  const handleConvertTodo = async (action: BriefingAction) => {
    const res = await store.apiFetch('/todos', {
      method: 'POST',
      body: JSON.stringify({
        title: action.title.slice(0, 180),
        messageId: action.messageId,
        priority: action.level === 'P0' ? 'high' : action.level === 'P1' ? 'normal' : 'low',
        ...(action.deadlineDisplay.deadline ? { dueDate: action.deadlineDisplay.deadline } : {}),
        provenance: 'briefing',
      }),
    });
    if (res.ok) store.announce('已转为待办事项');
    else setErrorText('转为待办失败');
  };

  const handleSendToChatDraft = async () => {
    if (!data) return;
    const summaryLines = [
      `请结合以下小原邮件晨报摘要帮我梳理今日优先行动：`,
      data.headline,
      ...data.actions.slice(0, 6).map((a) => `- [${a.level}] ${a.title}${a.deadlineDisplay.deadline ? `（截止 ${a.deadlineDisplay.deadline}）` : ''}`),
    ];
    const outcome = await store.handoffToChatDraft?.(summaryLines.join('\n')) ?? 'unavailable';
    store.announce(
      outcome === 'draft'
        ? '已填入主对话草稿箱，确认后发送'
        : outcome === 'clipboard'
          ? '已复制晨报摘要到剪贴板'
          : '请手动复制摘要内容到对话中',
    );
  };

  return (
    <div
      className="fmail-wb-drawer-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="确定性邮件晨报摘要"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="fmail-wb-drawer" ref={drawerRef} tabIndex={-1} data-testid="fmail-briefing-drawer">
        <div className="fmail-wb-card-head">
          <div>
            <h3 className="fmail-wb-card-title">邮件晨报摘要（确定性）</h3>
            <p className="fmail-wb-item-meta">零额外模型调用 · 严格排除垃圾邮件与未判级邮件</p>
          </div>
          <button ref={closeRef} type="button" className="fmail-btn fmail-btn-compact" onClick={onClose}>关闭</button>
        </div>

        <div className="fmail-batch-actions">
          {([24, 72, 168] as const).map((h) => (
            <button
              key={h}
              type="button"
              className="fmail-prio-chip"
              data-active={sinceHours === h ? 'true' : 'false'}
              onClick={() => setSinceHours(h)}
            >
              近 {h} 小时
            </button>
          ))}
          <button type="button" className="fmail-btn fmail-btn-compact" disabled={!data || data.emptyWindow} onClick={() => void handleSendToChatDraft()}>
            填入对话草稿深挖
          </button>
        </div>

        {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

        {loading && !data ? (
          <p className="fmail-wb-item-meta">正在整理晨报…</p>
        ) : data?.emptyWindow ? (
          <p className="fmail-wb-item-meta">本窗口无新增正常邮件。</p>
        ) : data ? (
          <>
            <div className="fmail-wb-card">
              <strong>{data.headline}</strong>
              <span className="fmail-wb-item-meta">
                P0 {data.counts.p0} · P1 {data.counts.p1} · P2 {data.counts.p2} · 风险 {data.signals.risk_count} · 缺口 {data.signals.gap_count}
              </span>
            </div>

            {data.promotedP2Risks.length > 0 ? (
              <div className="fmail-wb-conflict">
                <strong>P2 隐性风险提级（不重复计入 P2 总数）：</strong>
                <ul className="fmail-wb-list" role="list">
                  {data.promotedP2Risks.map((item) => (
                    <li key={item.id} className="fmail-wb-item">
                      <span className="fmail-wb-item-title">{item.subject || '（无主题）'}：{item.risk}</span>
                      <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(item.folderId, item.id)}>查看</button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <section className="fmail-wb-card" aria-label="排序后的行动项">
              <h4 className="fmail-wb-card-title">建议跟进行动（{data.actions.length}）</h4>
              {data.actions.length === 0 ? (
                <p className="fmail-wb-item-meta">当前窗口未提取到明确行动项。</p>
              ) : (
                <ul className="fmail-wb-list" role="list">
                  {data.actions.map((action) => (
                    <li key={action.messageId} className="fmail-wb-item">
                      <div className="fmail-wb-item-main">
                        <span className="fmail-wb-item-title">
                          <span className="fmail-prio-badge" data-prio={action.level}>{action.level}</span>{' '}
                          {action.title}
                        </span>
                        <span className="fmail-wb-item-meta">
                          {action.deadlineDisplay.hasConflict
                            ? '检测到多口径期限冲突，请核对原邮件'
                            : action.deadlineDisplay.deadline
                              ? `截止 ${action.deadlineDisplay.deadline}`
                              : '未标注明确截止日'}
                        </span>
                      </div>
                      <div className="fmail-batch-actions">
                        <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onOpenMessage(action.folderId, action.messageId)}>原邮件</button>
                        <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => void handleConvertTodo(action)}>转待办</button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        ) : null}
      </div>
    </div>
  );
}
