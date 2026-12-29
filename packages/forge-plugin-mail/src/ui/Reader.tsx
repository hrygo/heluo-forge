import * as React from 'react';
import { AvatarBadge } from '@heluo/forge-ui/patterns';
import { AttachmentLightbox, isPreviewableAttachment } from './AttachmentLightbox.tsx';
import {
  IconArchive,
  IconBookmark,
  IconCheck,
  IconChevronDown,
  IconChevronUp,
  IconClock,
  IconCopy,
  IconDownload,
  IconEye,
  IconForward,
  IconListPlus,
  IconMail,
  IconMailRead,
  IconMailUnread,
  IconPaperclip,
  IconReply,
  IconReplyAll,
  IconShieldCheck,
  IconSparkles,
  IconThread,
  IconTrackReceipt,
  IconUndoRecall,
} from './icons.tsx';
import { RecallModal } from './RecallModal.tsx';
import { useHostTheme } from './use-host-theme.ts';
import type {
  MailAttachmentMeta,
  MailBriefingInsight,
  MailDetail,
  MailRecallRequest,
  MailSafeEntity,
  MailSenderDomainScope,
  MailSharedStore,
  MailThreadItem,
  MailTriageState,
} from './types.ts';

export interface ReaderProps {
  store?: MailSharedStore;
  message: MailDetail | null;
  loading: boolean;
  folderEmpty?: boolean;
  supportsReadState?: boolean;
  supportsAttachmentDownload?: boolean;
  supportsRecall?: boolean;
  togglingRead?: boolean;
  onToggleRead?: (message: MailDetail, nextIsRead: boolean) => void;
  onRecallUpdated?: (recall: MailRecallRequest) => void;
  triageBusy?: boolean;
  onUpdateTriage?: (message: MailDetail, state: MailTriageState) => void;
  onSnoozePreset?: (message: MailDetail, snoozeUntilIso: string) => void;
  onCreateTodo?: (message: MailDetail) => void;
  onCreateKnowledge?: (message: MailDetail) => void;
  onCreateCommitment?: (message: MailDetail) => void;
  briefingInsight?: MailBriefingInsight | null;
  onOpenBriefing?: () => void;
  senderDomain?: MailSenderDomainScope | null;
  entities?: MailSafeEntity[];
  entitiesTruncated?: boolean;
  peerAvailability?: { dop: boolean; gitee: boolean };
  onLookupEntity?: (entity: MailSafeEntity) => Promise<Record<string, unknown> | null>;
  onInsertEntityFactDraft?: (message: MailDetail, text: string) => void;
  onOpenPeerPanel?: (panelId: string) => void;
  undoVisible?: boolean;
  undoLabel?: string;
  onUndoTriage?: (message: MailDetail) => void;
  threadItems?: MailThreadItem[];
  onSelectThreadMessage?: (messageId: string) => void;
  handoffBusy?: boolean;
  onHandoffToChat?: (message: MailDetail) => void;
  hasPrev?: boolean;
  hasNext?: boolean;
  onPrev?: () => void;
  onNext?: () => void;
  onCopyEmail?: (email: string) => void;
  onBack: () => void;
  onReply: (kind: 'reply' | 'reply_all' | 'forward', message: MailDetail) => void;
}

function buildSnoozePresets(nowMs = Date.now()): Array<{ key: string; label: string; iso: string }> {
  const CST_MS = 8 * 3_600_000;
  const cstNow = new Date(nowMs + CST_MS);
  const y = cstNow.getUTCFullYear();
  const m = cstNow.getUTCMonth();
  const d = cstNow.getUTCDate();
  const dow = cstNow.getUTCDay();
  const toUtcIsoFromCst = (year: number, month: number, day: number, hour: number, minute: number) =>
    new Date(Date.UTC(year, month, day, hour, minute) - CST_MS).toISOString();
  const today18 = toUtcIsoFromCst(y, m, d, 18, 0);
  const tomorrow9 = toUtcIsoFromCst(y, m, d + 1, 9, 0);
  const daysToMon = dow === 0 ? 1 : 8 - dow;
  const nextMon9 = toUtcIsoFromCst(y, m, d + daysToMon, 9, 0);
  const presets = [
    { key: '2h', label: '2 小时后', iso: new Date(nowMs + 2 * 3_600_000).toISOString() },
  ];
  if (Date.parse(today18) > nowMs + 15 * 60_000) {
    presets.push({ key: 'today18', label: '今天 18:00', iso: today18 });
  }
  presets.push(
    { key: 'tomorrow9', label: '明天 09:00', iso: tomorrow9 },
    { key: 'nextmon9', label: '下周一 09:00', iso: nextMon9 },
  );
  return presets;
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const RECIPIENT_COLLAPSE_THRESHOLD = 3;

function formatReceivedAt(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function applyPaperMode(sanitizedHtml: string, mode: 'light' | 'dark'): string {
  if (/<html(?:\s+[^>]*?)?>/iu.test(sanitizedHtml)) {
    return sanitizedHtml.replace(
      /<html(?:\s+[^>]*?)?>/iu,
      `<html lang="zh-CN" data-fmail-paper="${mode}">`,
    );
  }
  return sanitizedHtml;
}

interface RecipientRowProps {
  label: string;
  items: string[];
  expanded: boolean;
  onToggle: () => void;
}

function RecipientRow({ label, items, expanded, onToggle }: RecipientRowProps) {
  if (items.length === 0) return null;
  const shouldCollapse = items.length > RECIPIENT_COLLAPSE_THRESHOLD;
  const visible = shouldCollapse && !expanded ? items.slice(0, RECIPIENT_COLLAPSE_THRESHOLD) : items;
  return (
    <div className="fmail-recipient-line">
      <span className="fmail-recipient-text">
        {label}：{visible.join('、')}
        {shouldCollapse && !expanded ? ` 等 ${items.length} 人` : ''}
      </span>
      {shouldCollapse ? (
        <button
          type="button"
          className="fmail-inline-link"
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {expanded ? '收起' : `展开全部 ${items.length} 人`}
        </button>
      ) : null}
    </div>
  );
}

const RECALL_BADGE_MAP: Record<MailRecallRequest['state'], { label: string; tone?: 'ok' | 'warn' | 'danger' }> = {
  pending_approval: { label: '撤回待确认', tone: 'warn' },
  submitting: { label: '撤回中…', tone: 'warn' },
  recalled: { label: '已撤回', tone: 'ok' },
  failed: { label: '撤回失败', tone: 'danger' },
  recall_unverified: { label: '撤回待核验', tone: 'warn' },
  cancelled: { label: '已取消撤回' },
};

export function Reader({
  store,
  message,
  loading,
  folderEmpty = false,
  supportsReadState = false,
  supportsAttachmentDownload = false,
  supportsRecall = false,
  togglingRead = false,
  onToggleRead,
  onRecallUpdated,
  triageBusy = false,
  onUpdateTriage,
  onSnoozePreset,
  onCreateTodo,
  onCreateKnowledge,
  onCreateCommitment,
  briefingInsight = null,
  onOpenBriefing,
  senderDomain = null,
  entities = [],
  entitiesTruncated = false,
  peerAvailability = { dop: false, gitee: false },
  onLookupEntity,
  onInsertEntityFactDraft,
  onOpenPeerPanel,
  undoVisible = false,
  undoLabel = '已更新状态',
  onUndoTriage,
  threadItems = [],
  onSelectThreadMessage,
  handoffBusy = false,
  onHandoffToChat,
  hasPrev = false,
  hasNext = false,
  onPrev,
  onNext,
  onCopyEmail,
  onBack,
  onReply,
}: ReaderProps) {
  const hostTheme = useHostTheme();
  const [toExpanded, setToExpanded] = React.useState(false);
  const [ccExpanded, setCcExpanded] = React.useState(false);
  const [securityExpanded, setSecurityExpanded] = React.useState(false);
  const [threadExpanded, setThreadExpanded] = React.useState(false);
  const [insightExpanded, setInsightExpanded] = React.useState(false);
  const [snoozeOpen, setSnoozeOpen] = React.useState(false);
  const [activeEntity, setActiveEntity] = React.useState<{ entity: MailSafeEntity; loading: boolean; data: Record<string, unknown> | null } | null>(null);
  const [paperOverride, setPaperOverride] = React.useState<'light' | 'dark' | null>(null);
  const [lightboxAttachment, setLightboxAttachment] = React.useState<MailAttachmentMeta | null>(null);
  const [recallOpen, setRecallOpen] = React.useState(false);
  const [copiedSender, setCopiedSender] = React.useState(false);
  const copyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const messageId = message?.id ?? null;

  React.useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  React.useEffect(() => {
    setToExpanded(false);
    setCcExpanded(false);
    setSecurityExpanded(false);
    setThreadExpanded(false);
    setInsightExpanded(false);
    setSnoozeOpen(false);
    setActiveEntity(null);
    setLightboxAttachment(null);
    setRecallOpen(false);
    setCopiedSender(false);
  }, [messageId]);

  React.useEffect(() => {
    if (!snoozeOpen) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSnoozeOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [snoozeOpen]);

  if (loading && !message) {
    return (
      <div className="fmail-reader-body" aria-busy="true" aria-label="正在加载邮件正文">
        <div className="fmail-reader-skeleton">
          <div className="fmail-skeleton-line fmail-skeleton-md" />
          <div className="fmail-skeleton-line fmail-skeleton-sm" />
          <div className="fmail-skeleton-line" />
          <div className="fmail-skeleton-line fmail-skeleton-snippet" />
          <div className="fmail-skeleton-line fmail-skeleton-subject" />
        </div>
      </div>
    );
  }

  if (!message) {
    if (folderEmpty) {
      return <div className="fmail-reader-body" aria-hidden="true" />;
    }
    return (
      <div className="fmail-reader-body">
        <div className="fmail-empty fmail-empty-reader">
          <IconMail size={30} className="fmail-empty-icon" />
          <span>选择一封邮件查看内容</span>
          <p className="fmail-shortcut-hint">j / k 切换 · / 搜索 · u 已读 · c 写信 · r / a / f 回复转发 · ? 全部快捷键</p>
        </div>
      </div>
    );
  }

  const isSpam = message.spamState === 'spam';
  const isUnknown = message.spamState === 'unknown';
  const receivedLabel = formatReceivedAt(message.receivedAt);
  const toList = Array.isArray(message.to) ? message.to.map(String).filter(Boolean) : [];
  const ccList = Array.isArray(message.cc) ? message.cc.map(String).filter(Boolean) : [];
  const attachments = message.attachments ?? [];
  const effectivePaper = paperOverride ?? hostTheme;
  const oppositePaper: 'light' | 'dark' = hostTheme === 'dark' ? 'light' : 'dark';
  const paperToggleLabel = paperOverride
    ? '跟随主题'
    : (hostTheme === 'dark' ? '浅色纸面' : '深色纸面');
  const htmlBody = message.bodyView.kind === 'html' ? message.bodyView.sanitizedHtml : '';
  const hasBlockedAssets = htmlBody.includes('data-fmail-blocked-img="1"')
    || htmlBody.includes('data-fmail-blocked-link="1"');
  const senderEmail = message.from.email || '';

  const handleCopySender = () => {
    if (!senderEmail) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      void navigator.clipboard.writeText(senderEmail).catch(() => {});
    }
    setCopiedSender(true);
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    copyTimerRef.current = setTimeout(() => setCopiedSender(false), 1500);
    onCopyEmail?.(senderEmail);
  };

  return (
    <>
      <div className="fmail-reader-head">
        {loading ? <div className="fmail-reader-loading-bar" aria-hidden="true" /> : null}
        <div className="fmail-reader-toolbar">
          <div className="fmail-reader-actions">
            <button type="button" className="fmail-btn fmail-back-btn" onClick={onBack}>
              返回列表
            </button>
            <button
              type="button"
              className="fmail-btn fmail-btn-compact"
              data-variant="accent"
              disabled={isSpam}
              onClick={() => onReply('reply', message)}
            >
              <IconReply size={13} />
              回复
            </button>
            <button
              type="button"
              className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
              disabled={isSpam}
              onClick={() => onReply('reply_all', message)}
            >
              <IconReplyAll size={13} />
              全部回复
            </button>
            <button
              type="button"
              className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
              disabled={isSpam}
              onClick={() => onReply('forward', message)}
            >
              <IconForward size={13} />
              转发
            </button>
            {(supportsReadState && onToggleRead) || onUpdateTriage || (!isSpam && !isUnknown && (onCreateTodo || onCreateKnowledge || onHandoffToChat)) ? (
              <span className="fmail-toolbar-divider" aria-hidden="true" />
            ) : null}
            {supportsReadState && onToggleRead ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                disabled={togglingRead}
                onClick={() => onToggleRead(message, !message.isRead)}
              >
                {message.isRead ? <IconMailUnread size={13} /> : <IconMailRead size={13} />}
                {message.isRead ? '标为未读' : '标为已读'}
              </button>
            ) : null}
            {onUpdateTriage ? (
              <>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                  disabled={triageBusy}
                  onClick={() => onUpdateTriage(message, message.triageState === 'done' ? 'open' : 'done')}
                >
                  <IconCheck size={13} />
                  {message.triageState === 'done' ? '重新打开' : '已完成'}
                </button>
                <div className="fmail-snooze-wrap">
                  <button
                    type="button"
                    className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                    disabled={triageBusy}
                    aria-expanded={snoozeOpen}
                    onClick={() => {
                      if (onSnoozePreset) setSnoozeOpen((prev) => !prev);
                      else onUpdateTriage(message, 'snoozed');
                    }}
                  >
                    <IconClock size={13} />
                    延后
                  </button>
                  {snoozeOpen && onSnoozePreset ? (
                    <div className="fmail-snooze-popover" role="menu" aria-label="选择延后时间">
                      {buildSnoozePresets().map((preset) => (
                        <button
                          key={preset.key}
                          type="button"
                          role="menuitem"
                          className="fmail-snooze-option"
                          onClick={() => {
                            setSnoozeOpen(false);
                            onSnoozePreset(message, preset.iso);
                          }}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                  disabled={triageBusy}
                  onClick={() => onUpdateTriage(message, 'archived')}
                >
                  <IconArchive size={13} />
                  归档
                </button>
              </>
            ) : null}
            {!isSpam && !isUnknown && onCreateTodo ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                onClick={() => onCreateTodo(message)}
              >
                <IconListPlus size={13} />
                转待办
              </button>
            ) : null}
            {!isSpam && !isUnknown && onCreateKnowledge ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                onClick={() => onCreateKnowledge(message)}
              >
                <IconBookmark size={13} />
                沉淀知识
              </button>
            ) : null}
            {!isSpam && !isUnknown && message.direction === 'outbound' && onCreateCommitment ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                onClick={() => onCreateCommitment(message)}
              >
                <IconTrackReceipt size={13} />
                追踪回执
              </button>
            ) : null}
            {!isSpam && !isUnknown && message.direction === 'outbound' && supportsRecall && store ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                data-variant={message.recall?.state === 'recalled' ? undefined : 'danger'}
                disabled={message.recall?.state === 'recalled' || message.recall?.state === 'recall_unverified'}
                onClick={() => setRecallOpen(true)}
              >
                <IconUndoRecall size={13} />
                撤回邮件
              </button>
            ) : null}
            {onHandoffToChat && !isSpam && !isUnknown ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact fmail-btn-toolbar"
                disabled={handoffBusy}
                onClick={() => onHandoffToChat(message)}
              >
                <IconSparkles size={13} />
                {handoffBusy ? '检查中…' : '交给小原分析'}
              </button>
            ) : null}
          </div>
          {(onPrev || onNext) ? (
            <div className="fmail-reader-nav" aria-label="邮件步进">
              <button
                type="button"
                className="fmail-btn fmail-btn-icon fmail-btn-toolbar"
                aria-label="上一封"
                title="上一封（k）"
                disabled={!hasPrev}
                onClick={onPrev}
              >
                <IconChevronUp size={14} />
              </button>
              <button
                type="button"
                className="fmail-btn fmail-btn-icon fmail-btn-toolbar"
                aria-label="下一封"
                title="下一封（j）"
                disabled={!hasNext}
                onClick={onNext}
              >
                <IconChevronDown size={14} />
              </button>
            </div>
          ) : null}
        </div>
        <h2 className="fmail-reader-subject">
          {message.subject || '（无主题）'}
          {message.replied ? (
            <>
              {' '}
              <span className="fmail-badge" data-tone="ok">已回复</span>
            </>
          ) : null}
          {message.triageState === 'snoozed' && message.snoozeUntil ? (
            <>
              {' '}
              <span className="fmail-badge" data-tone="warn" data-testid="fmail-reader-snooze-badge">
                已延后至 {formatReceivedAt(message.snoozeUntil)}
              </span>
            </>
          ) : null}
          {message.recall && RECALL_BADGE_MAP[message.recall.state] ? (
            <>
              {' '}
              <span
                className="fmail-badge"
                data-tone={RECALL_BADGE_MAP[message.recall.state].tone}
                data-testid="fmail-reader-recall-badge"
              >
                {RECALL_BADGE_MAP[message.recall.state].label}
              </span>
            </>
          ) : null}
        </h2>
        <div className="fmail-reader-identity">
          <AvatarBadge name={message.from.name} seed={senderEmail || message.from.name} className="fmail-avatar" />
          <div className="fmail-reader-identity-main">
            <div className="fmail-reader-meta">
              <span className="fmail-reader-sender-group">
                <span className="fmail-reader-sender">
                  {message.from.name || senderEmail || '未知发件人'}
                </span>
                {message.from.name && senderEmail ? (
                  <span className="fmail-reader-sender-email">&lt;{senderEmail}&gt;</span>
                ) : null}
                {senderEmail ? (
                  <button
                    type="button"
                    className="fmail-copy-btn"
                    data-copied={copiedSender ? 'true' : 'false'}
                    aria-label={copiedSender ? '已复制发件人邮箱' : '复制发件人邮箱'}
                    title={copiedSender ? '已复制' : '复制发件人邮箱'}
                    onClick={handleCopySender}
                  >
                    {copiedSender ? <IconCheck size={12} /> : <IconCopy size={12} />}
                  </button>
                ) : null}
              </span>
              <span className="fmail-list-time">{receivedLabel}</span>
            </div>
            {toList.length > 0 || ccList.length > 0 ? (
              <div className="fmail-reader-recipients">
                <RecipientRow
                  label="收件人"
                  items={toList}
                  expanded={toExpanded}
                  onToggle={() => setToExpanded((prev) => !prev)}
                />
                <RecipientRow
                  label="抄送"
                  items={ccList}
                  expanded={ccExpanded}
                  onToggle={() => setCcExpanded((prev) => !prev)}
                />
              </div>
            ) : null}
          </div>
        </div>
        {briefingInsight?.available && !isSpam && !isUnknown ? (
          <div className="fmail-insight-card" data-testid="fmail-reader-insight-card">
            <div className="fmail-wb-item-head">
              <div className="fmail-batch-actions">
                <span className="fmail-prio-badge" data-prio={briefingInsight.level ?? 'P2'}>{briefingInsight.level ?? 'P2'}</span>
                <strong>晨报研判（{briefingInsight.reportDate}{(briefingInsight.batchSeq ?? 1) > 1 ? ` 第 ${briefingInsight.batchSeq} 批` : ''}）</strong>
                {briefingInsight.hasRisk ? <span className="fmail-badge" data-tone="danger">风险</span> : null}
                {briefingInsight.hasGap ? <span className="fmail-badge" data-tone="warn">待跟进</span> : null}
              </div>
              <div className="fmail-batch-actions">
                <button
                  type="button"
                  className="fmail-inline-link"
                  aria-expanded={insightExpanded}
                  onClick={() => setInsightExpanded((prev) => !prev)}
                >
                  {insightExpanded ? '收起' : '展开详情'}
                </button>
                {onOpenBriefing ? (
                  <button type="button" className="fmail-inline-link" onClick={onOpenBriefing}>
                    查看完整晨报
                  </button>
                ) : null}
              </div>
            </div>
            {insightExpanded ? (
              <div>
                {briefingInsight.summary ? <p>{briefingInsight.summary}</p> : null}
                {briefingInsight.risk ? <p>风险提示：{briefingInsight.risk}</p> : null}
                {(briefingInsight.evidenceGaps?.length ?? 0) > 0 ? (
                  <p>缺口：{briefingInsight.evidenceGaps?.join('；')}</p>
                ) : null}
                {(briefingInsight.deadlines?.length ?? 0) > 0 ? (
                  <p>提取截止日：{briefingInsight.deadlines?.join('、')}</p>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {!isSpam && !isUnknown && (senderDomain || entities.length > 0) ? (
          <div className="fmail-entity-shelf" data-testid="fmail-entity-shelf">
            <div className="fmail-entity-row">
              {senderDomain ? (
                <span className="fmail-entity-pill" data-scope={senderDomain.scope} title={senderDomain.label}>
                  {senderDomain.domain ? `${senderDomain.domain} · ` : ''}{senderDomain.label}
                </span>
              ) : null}
              {entities.map((entity) => {
                const peerReady = entity.kind === 'dop_req' ? peerAvailability.dop : peerAvailability.gitee;
                return (
                  <button
                    key={`${entity.kind}:${entity.value}`}
                    type="button"
                    className="fmail-entity-pill"
                    disabled={!onLookupEntity || !peerReady}
                    title={peerReady ? '点击发起单次只读查询' : '对应协同插件未启用'}
                    onClick={async () => {
                      if (!onLookupEntity) return;
                      setActiveEntity({ entity, loading: true, data: null });
                      const data = await onLookupEntity(entity);
                      setActiveEntity({ entity, loading: false, data });
                    }}
                  >
                    {entity.kind === 'dop_req' ? `查看 DOP：${entity.value}` : `查看 Gitee：${entity.value}`}
                  </button>
                );
              })}
              {entitiesTruncated ? <span className="fmail-wb-item-meta">仅检查了前段，未列出全部</span> : null}
            </div>
            {activeEntity ? (
              <div className="fmail-entity-popover" role="region" aria-label="协同只读查询结果">
                <div className="fmail-wb-item-head">
                  <strong>{activeEntity.entity.value}</strong>
                  <button type="button" className="fmail-inline-link" onClick={() => setActiveEntity(null)}>关闭</button>
                </div>
                {activeEntity.loading ? (
                  <span>查询中…</span>
                ) : activeEntity.data ? (
                  <>
                    <span>标题：{String(activeEntity.data.title ?? '未提供')}</span>
                    <span>状态：{String(activeEntity.data.status ?? '未提供')}</span>
                    {activeEntity.data.owner ? <span>负责人：{String(activeEntity.data.owner)}</span> : null}
                    {Array.isArray(activeEntity.data.partialErrors) && activeEntity.data.partialErrors.length > 0 ? (
                      <span>结果不完整：{activeEntity.data.partialErrors.map(String).join('；')}</span>
                    ) : null}
                    <div className="fmail-batch-actions">
                      {onInsertEntityFactDraft ? (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          onClick={() => {
                            const lines = [
                              `引用协同对象：${activeEntity.entity.value}`,
                              `标题：${String(activeEntity.data?.title ?? '未提供')}`,
                              `状态：${String(activeEntity.data?.status ?? '未提供')}`,
                            ];
                            onInsertEntityFactDraft(message, lines.join('\n'));
                          }}
                        >
                          带入回复草稿
                        </button>
                      ) : null}
                      {activeEntity.entity.kind === 'dop_req' && onOpenPeerPanel ? (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          onClick={() => onOpenPeerPanel('forge-devops-workbench')}
                        >
                          在 DOP 工作台查看
                        </button>
                      ) : null}
                    </div>
                  </>
                ) : (
                  <span>未查询到匹配记录或协同服务暂不可用。</span>
                )}
              </div>
            ) : null}
          </div>
        ) : null}
        {undoVisible && onUndoTriage ? (
          <div className="fmail-undo-bar" role="status" data-testid="fmail-triage-undo-bar">
            <span>{undoLabel}</span>
            <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => onUndoTriage(message)}>
              撤销（5 秒）
            </button>
          </div>
        ) : null}
        {threadItems.length > 1 && onSelectThreadMessage ? (
          <div className="fmail-thread-panel">
            <button
              type="button"
              className="fmail-inline-link fmail-wb-card-title-row"
              aria-expanded={threadExpanded}
              onClick={() => setThreadExpanded((prev) => !prev)}
            >
              <IconThread size={13} />
              <span>{threadExpanded ? '收起往来线索' : `查看往来线索（${threadItems.length} 封）`}</span>
            </button>
            {threadExpanded ? (
              <ul className="fmail-thread-list" role="list">
                {threadItems.map((entry) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      className="fmail-thread-row fmail-thread-row-rich"
                      data-active={entry.id === message.id ? 'true' : 'false'}
                      onClick={() => onSelectThreadMessage(entry.id)}
                    >
                      <AvatarBadge
                        name={entry.from.name || entry.from.email}
                        seed={entry.from.email || entry.from.name}
                        className="fmail-thread-avatar"
                        size={26}
                      />
                      <div className="fmail-thread-main">
                        <div className="fmail-thread-head">
                          <span className="fmail-thread-sender">
                            <span className="fmail-badge">{entry.direction === 'outbound' ? '发件' : '来信'}</span>{' '}
                            {entry.priority === 'P0' || entry.priority === 'P1' ? (
                              <>
                                <span className="fmail-prio-badge" data-prio={entry.priority}>{entry.priority}</span>{' '}
                              </>
                            ) : null}
                            {entry.from.name || entry.from.email || '未知发件人'}
                          </span>
                          <span className="fmail-list-time">{formatReceivedAt(entry.receivedAt)}</span>
                        </div>
                        <span className="fmail-thread-subject">{entry.subject || '（无主题）'}</span>
                        {entry.snippet ? <span className="fmail-thread-snippet">{entry.snippet}</span> : null}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {isSpam ? (
          <div className="fmail-danger-note">此邮件位于垃圾邮件夹，已禁用回复与转发。</div>
        ) : null}
        {isUnknown ? (
          <div className="fmail-banner">此邮件尚未完成垃圾邮件判级，请谨慎确认发件人后再回复或转发。</div>
        ) : null}
        {attachments.length > 0 || message.hasAttachment ? (
          <div className="fmail-attachments-bar" aria-label="附件列表">
            <div className="fmail-attachments-head">
              <span className="fmail-attachments-title">
                {attachments.length > 0 ? `附件（${attachments.length}）` : '附件'}
              </span>
              {!supportsAttachmentDownload || isSpam || isUnknown ? (
                <span className="fmail-attachment-hint">附件下载与原图查看请前往企业邮箱网页版</span>
              ) : (
                <span className="fmail-attachment-hint">点击预览或下载安全附件（受当前企业会话保护）</span>
              )}
            </div>
            <div className="fmail-attachments-list">
              {attachments.length > 0 ? (
                attachments.map((att) => {
                  const sizeLabel = formatByteSize(att.byteSize);
                  const canDownload = supportsAttachmentDownload && !isSpam && !isUnknown;
                  const canPreview = canDownload && isPreviewableAttachment(att);
                  const downloadHref = `/mail/v1/messages/${encodeURIComponent(message.id)}/attachments/${encodeURIComponent(att.id)}/download`;
                  return (
                    <span key={att.id} className="fmail-attachment-chip" title={att.fileName}>
                      <IconPaperclip size={12} />
                      <span className="fmail-attachment-name">{att.fileName}</span>
                      {sizeLabel ? <span className="fmail-attachment-meta">{sizeLabel}</span> : null}
                      {att.kind === 'inline' ? <span className="fmail-badge">内联</span> : null}
                      {att.kind === 'trs' ? <span className="fmail-badge">超大</span> : null}
                      {canPreview ? (
                        <button
                          type="button"
                          className="fmail-inline-link fmail-wb-card-title-row"
                          onClick={() => setLightboxAttachment(att)}
                        >
                          <IconEye size={12} />
                          <span>预览</span>
                        </button>
                      ) : null}
                      {canDownload ? (
                        <a
                          className="fmail-inline-link fmail-wb-card-title-row"
                          href={downloadHref}
                          download={att.fileName}
                        >
                          <IconDownload size={12} />
                          <span>下载</span>
                        </a>
                      ) : null}
                    </span>
                  );
                })
              ) : (
                <span className="fmail-attachment-meta">此邮件包含附件</span>
              )}
            </div>
          </div>
        ) : null}
      </div>

      <div className="fmail-reader-body">
        {message.bodyView.kind === 'html' ? (
          <>
            <div className="fmail-security-bar">
              <div className="fmail-security-bar-main">
                <IconShieldCheck size={13} className="fmail-security-shield" />
                <span className="fmail-security-summary">
                  {hasBlockedAssets ? '已拦截外部图片与链接' : '安全沙箱视图'}
                </span>
                <button
                  type="button"
                  className="fmail-inline-link"
                  aria-expanded={securityExpanded}
                  onClick={() => setSecurityExpanded((prev) => !prev)}
                >
                  {securityExpanded ? '收起说明' : '说明'}
                </button>
              </div>
              <button
                type="button"
                className="fmail-inline-link fmail-paper-toggle"
                onClick={() => setPaperOverride((prev) => (prev ? null : oppositePaper))}
              >
                {paperToggleLabel}
              </button>
            </div>
            {securityExpanded ? (
              <p className="fmail-security-detail">
                为保护邮箱安全，外部链接点击与远程/内联图片加载已禁用，仅展示安全文本、表格及图片占位；如需查看原图或附件，请前往企业邮箱网页版。
              </p>
            ) : null}
            <iframe
              className="fmail-reader-iframe"
              title={message.subject || '邮件正文'}
              sandbox=""
              srcDoc={applyPaperMode(htmlBody, effectivePaper)}
              referrerPolicy="no-referrer"
            />
          </>
        ) : (
          <pre className="fmail-reader-text">{message.bodyView.text}</pre>
        )}
      </div>

      {supportsAttachmentDownload && lightboxAttachment ? (
        <AttachmentLightbox
          messageId={message.id}
          attachment={lightboxAttachment}
          onClose={() => setLightboxAttachment(null)}
        />
      ) : null}

      {supportsRecall && store && onRecallUpdated ? (
        <RecallModal
          open={recallOpen}
          message={message}
          store={store}
          onClose={() => setRecallOpen(false)}
          onRecallUpdated={(recall) => onRecallUpdated(recall)}
        />
      ) : null}
    </>
  );
}
