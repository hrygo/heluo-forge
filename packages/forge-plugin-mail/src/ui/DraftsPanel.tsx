import * as React from 'react';
import { IconDrafts } from './icons.tsx';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useInlineConfirm } from './use-inline-confirm.ts';
import { useModalFocus } from './use-modal-focus.ts';
import type { DraftListItem, SendJobResolution } from './types.ts';

export interface DraftsPanelProps {
  open?: boolean;
  items: DraftListItem[];
  loading: boolean;
  error: string;
  discardingId?: string | null;
  resolvingId?: string | null;
  onOpen: (draftId: string) => void;
  onDiscard?: (draft: DraftListItem) => void;
  onResolveLockedDraft?: (draft: DraftListItem, resolution: SendJobResolution) => Promise<void> | void;
  onNewDraft?: () => void;
  onClose: () => void;
  onRetry: () => void;
}

const KIND_LABEL: Record<DraftListItem['kind'], string> = {
  new: '新邮件',
  reply: '回复',
  reply_all: '全部回复',
  forward: '转发',
};

function formatUpdatedAt(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? '' : new Date(time).toLocaleString('zh-CN');
}

export function DraftsPanel({
  open = true,
  items,
  loading,
  error,
  discardingId = null,
  resolvingId = null,
  onOpen,
  onDiscard,
  onResolveLockedDraft,
  onNewDraft,
  onClose,
  onRetry,
}: DraftsPanelProps) {
  const [expandedRecipients, setExpandedRecipients] = React.useState<Record<string, boolean>>({});
  const [pendingResolve, setPendingResolve] = React.useState<{ draftId: string; resolution: SendJobResolution } | null>(null);
  const confirmDiscard = useInlineConfirm<string>(6000);
  const [localResolvingId, setLocalResolvingId] = React.useState<string | null>(null);
  const resolveInFlightRef = React.useRef<string | null>(null);
  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });
  useModalFocus(open, dialogRef, closeRef, onClose);

  React.useEffect(() => {
    if (!open) {
      setExpandedRecipients({});
      setPendingResolve(null);
    }
  }, [open]);

  if (!presence.mounted) return null;

  return (
    <div
      ref={backdropRef}
      className="fmail-modal-backdrop"
      data-motion={presence.phase}
      role="dialog"
      aria-modal="true"
      aria-label="本地草稿列表"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="fmail-modal fmail-drafts-modal" data-motion={presence.phase} ref={dialogRef} tabIndex={-1}>
        <div className="fmail-modal-head">
          <div>
            <h3 className="fmail-title fmail-title-brand"><IconDrafts size={16} /><span>本地草稿</span></h3>
            <p className="fmail-drafts-subtitle">暂存于本机的未发送草稿，独立于企业邮箱“草稿箱”。</p>
          </div>
          <button ref={closeRef} type="button" className="fmail-btn" onClick={onClose}>关闭</button>
        </div>
        <div className="fmail-modal-body">
        {loading ? (
          <div className="fmail-drafts-skeleton" aria-busy="true" aria-label="正在加载草稿">
            <div className="fmail-skeleton-line" />
            <div className="fmail-skeleton-line" />
          </div>
        ) : error ? (
          <div role="alert" className="fmail-danger-note">
            {error}
            <button type="button" className="fmail-btn fmail-inline-action" onClick={onRetry}>
              重试
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="fmail-empty fmail-empty-state">
            <IconDrafts size={26} className="fmail-empty-icon" />
            <span>还没有可继续编辑的本地草稿。</span>
            {onNewDraft ? (
              <button type="button" className="fmail-btn" data-variant="primary" onClick={onNewDraft}>
                写新邮件
              </button>
            ) : null}
          </div>
        ) : (
          <ul className="fmail-drafts-list" role="list">
            {items.map((item) => {
              const locked = Boolean(item.lockedByJobId);
              const lockState = item.lockedByJobState ?? null;
              const isUnknownLock = locked && lockState === 'sent_unknown';
              const isFailedLock = locked && lockState === 'failed_known';
              const canResolveLock = Boolean((isUnknownLock || isFailedLock) && onResolveLockedDraft);
              const lockLabel = lockState === 'sent_unknown'
                ? '发送结果待确认（需人工处置）'
                : lockState === 'failed_known'
                  ? '上次发送失败（未发出）'
                  : lockState === 'sent'
                    ? '已发送'
                    : '发送处理中';
              const busyDiscard = discardingId === item.draftId
                || resolvingId === item.draftId
                || localResolvingId === item.draftId;
              const multiRecipients = Boolean(item.toSummary && /\s等\s\d+\s人/u.test(item.toSummary));
              const expandedToText = Array.isArray((item as DraftListItem & { toList?: string[] }).toList)
                && (item as DraftListItem & { toList?: string[] }).toList!.length > 0
                ? (item as DraftListItem & { toList?: string[] }).toList!.join('、')
                : item.toSummary;
              const recipientsOpen = Boolean(expandedRecipients[item.draftId]);
              const activeConfirm = pendingResolve?.draftId === item.draftId ? pendingResolve.resolution : null;
              return (
                <li key={item.draftId} className="fmail-draft-row fmail-draft-row-wrap">
                  <button
                    type="button"
                    className="fmail-draft-item"
                    disabled={locked || busyDiscard}
                    onClick={() => onOpen(item.draftId)}
                  >
                    <span className="fmail-draft-item-head">
                      <strong>{item.subject || '（无主题）'}</strong>
                      <span className="fmail-draft-time">{formatUpdatedAt(item.updatedAt)}</span>
                    </span>
                    {item.snippet ? <span className="fmail-draft-snippet">{item.snippet}</span> : null}
                    <span className="fmail-draft-meta">
                      <span className="fmail-badge">{KIND_LABEL[item.kind] ?? item.kind}</span>{' '}
                      {(item.attachmentCount ?? 0) > 0 ? <span className="fmail-badge">附件 {item.attachmentCount}</span> : null}{' '}
                      {locked ? <span className="fmail-badge" data-tone={isFailedLock ? 'danger' : 'warn'}>{lockLabel}</span> : null}
                      {item.toSummary ? ` 致：${recipientsOpen ? expandedToText : item.toSummary}` : ''}
                      {locked ? (canResolveLock ? ' · 可人工解锁或清理' : ' · 暂不可编辑') : ' · 点击继续编辑'}
                    </span>
                  </button>
                  <div className="fmail-batch-actions">
                    {multiRecipients ? (
                      <button
                        type="button"
                        className="fmail-inline-link"
                        aria-expanded={recipientsOpen}
                        onClick={() => setExpandedRecipients((prev) => ({ ...prev, [item.draftId]: !prev[item.draftId] }))}
                      >
                        {recipientsOpen ? '收起详情' : item.toSummary?.match(/等\s\d+\s人/u)?.[0] ?? '收件人'}
                      </button>
                    ) : null}
                    {canResolveLock ? (
                      <>
                        {isUnknownLock ? (
                          <>
                            <button
                              type="button"
                              className="fmail-btn fmail-btn-compact"
                              disabled={busyDiscard}
                              onClick={() => setPendingResolve({ draftId: item.draftId, resolution: 'mark_sent' })}
                            >
                              标记已发送
                            </button>
                            <button
                              type="button"
                              className="fmail-btn fmail-btn-compact"
                              disabled={busyDiscard}
                              onClick={() => setPendingResolve({ draftId: item.draftId, resolution: 'mark_failed' })}
                            >
                              标记失败
                            </button>
                          </>
                        ) : null}
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          disabled={busyDiscard}
                          onClick={() => setPendingResolve({ draftId: item.draftId, resolution: 'retry_edit' })}
                        >
                          解锁并编辑
                        </button>
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant="ghost"
                          disabled={busyDiscard}
                          onClick={() => setPendingResolve({ draftId: item.draftId, resolution: 'discard_draft' })}
                        >
                          舍弃草稿
                        </button>
                      </>
                    ) : null}
                    {!locked && onDiscard ? (
                      confirmDiscard.isArmed(item.draftId) ? (
                        <>
                          <button
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            data-variant="danger"
                            disabled={busyDiscard}
                            onClick={() => {
                              confirmDiscard.disarm();
                              onDiscard(item);
                            }}
                          >
                            {discardingId === item.draftId ? '舍弃中…' : '确认舍弃'}
                          </button>
                          <button
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            disabled={busyDiscard}
                            onClick={() => confirmDiscard.disarm()}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant="ghost"
                          disabled={busyDiscard}
                          aria-label={`舍弃草稿：${item.subject || '（无主题）'}`}
                          onClick={() => confirmDiscard.arm(item.draftId)}
                        >
                          {discardingId === item.draftId ? '舍弃中…' : '舍弃草稿'}
                        </button>
                      )
                    ) : null}
                  </div>
                  {activeConfirm && onResolveLockedDraft ? (
                    <div className="fmail-job-confirm" role="group" aria-label="锁定草稿处置确认">
                      <span>
                        {activeConfirm === 'mark_sent'
                          ? '请确认邮件已在「已发送」或对方处送达，标记后将关闭该作业。'
                          : activeConfirm === 'discard_draft'
                            ? '将关闭关联作业并舍弃此本地草稿。'
                            : isFailedLock
                              ? '上次投递已确认未发出，解锁后可继续编辑并重新发起发送（不会自动重发）。'
                              : '警示：若原邮件已发出，再次发送可能导致重复投递。仅解锁不自动重发。'}
                      </span>
                      <div className="fmail-batch-actions">
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant={activeConfirm === 'discard_draft' ? 'danger' : 'primary'}
                          disabled={busyDiscard}
                          onClick={() => {
                            if (resolveInFlightRef.current) return;
                            resolveInFlightRef.current = item.draftId;
                            setLocalResolvingId(item.draftId);
                            void Promise.resolve(onResolveLockedDraft(item, activeConfirm))
                              .finally(() => {
                                resolveInFlightRef.current = null;
                                setLocalResolvingId(null);
                                setPendingResolve((prev) => (prev?.draftId === item.draftId ? null : prev));
                              });
                          }}
                        >
                          {busyDiscard ? '处理中…' : '确认执行'}
                        </button>
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          disabled={busyDiscard}
                          onClick={() => setPendingResolve(null)}
                        >
                          取消
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
        </div>
      </div>
    </div>
  );
}
