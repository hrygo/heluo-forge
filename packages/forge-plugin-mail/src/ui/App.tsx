import * as React from 'react';
import { CountText, UnifiedBannerSlot, type BannerItem } from '@heluo/forge-ui/patterns';
import { applySignatureToText } from '../domain/signature.mjs';
import { AttachmentLightbox } from './AttachmentLightbox.tsx';
import { BriefingDrawer } from './BriefingDrawer.tsx';
import { Compose } from './Compose.tsx';
import { ConnectCard } from './ConnectCard.tsx';
import { formatDlpRuleLabel } from './dlp-labels.ts';
import { DraftsPanel } from './DraftsPanel.tsx';
import { FolderPicker } from './FolderPicker.tsx';
import { GlobalSearchModal, clearRecentGlobalSearches } from './GlobalSearchModal.tsx';
import {
  IconBookRules,
  IconBriefing,
  IconCheckCircle,
  IconCompose,
  IconDrafts,
  IconFilter,
  IconInbox,
  IconKeyboard,
  IconMail,
  IconRefresh,
  IconSearch,
  IconSettings,
  IconSparkles,
  IconSunFocus,
} from './icons.tsx';
import { KnowledgeWorkbench } from './KnowledgeWorkbench.tsx';
import { MailEmbeddedChatPane } from './MailEmbeddedChatPane.tsx';
import { MailList } from './MailList.tsx';
import { type MailPriorityFilter } from './priority-labels.ts';
import { Reader, type LinkedTodoItem } from './Reader.tsx';
import { RecallModal } from './RecallModal.tsx';
import { SendJobStatus } from './SendJobStatus.tsx';
import { TodayWorkbench } from './TodayWorkbench.tsx';
import { TodosPanel } from './TodosPanel.tsx';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useAuthorizingPolling } from './use-authorizing-polling.ts';
import { useFixedPopoverStyle } from './use-fixed-popover-style.ts';
import { useModalFocus } from './use-modal-focus.ts';
import { useSegmentedIndicator } from './use-segmented-indicator.tsx';
import {
  authCopyFor,
  resolveMailAccess,
  type DraftListItem,
  type DraftSnapshot,
  type MailAttachmentMeta,
  type MailBriefingInsight,
  type MailContextMenuDispatch,
  type MailDetail,
  type MailEmbeddedChatBridge,
  type MailFolder,
  type MailListItem,
  type MailMessageMenuActionId,
  type MailRecallRequest,
  type MailSafeEntity,
  type MailSenderDomainScope,
  type MailSessionReference,
  type MailSharedStore,
  type MailThreadItem,
  type MailTriageState,
  type MailWorkspaceTab,
  type SendJobSnapshot,
} from './types.ts';

export interface AppProps {
  store: MailSharedStore;
  panelActive?: boolean;
  onOpenSettings?: () => void;
  useContextMenu?: () => {
    getTriggerProps?: (target: unknown, handlers?: Record<string, unknown>) => Record<string, unknown>;
  };
  SessionProvider?: React.ComponentType<{ session: MailSessionReference; children?: React.ReactNode }>;
  renderSlot?: (name: string, props?: Record<string, unknown>) => React.ReactNode;
  embeddedChatBridge?: MailEmbeddedChatBridge | null;
}

const SERVER_ACTIVE_JOB_STATES = new Set<SendJobSnapshot['state']>([
  'pending_undo',
  'ready',
  'sending',
  'sent_unknown',
]);
const NON_TERMINAL_JOB_STATES = new Set<SendJobSnapshot['state']>([
  'pending_undo',
  'ready',
  'sending',
]);

function isServerActiveJob(job: SendJobSnapshot): boolean {
  return SERVER_ACTIVE_JOB_STATES.has(job.state);
}

const SHORTCUT_ITEMS: Array<{ keys: string; desc: string }> = [
  { keys: '⌥⌘M', desc: '打开小原邮件工作台（宿主可改）' },
  { keys: '⌥⌘E', desc: '展开 / 收起邮件速览浮窗（宿主可改）' },
  { keys: 'j / ↓', desc: '下一封邮件' },
  { keys: 'k / ↑', desc: '上一封邮件' },
  { keys: '/', desc: '收发箱聚焦搜索框，其他页打开全局检索' },
  { keys: '⇧⌘F / ⌥⇧⌘F（Web）', desc: '打开全局检索（邮件 · 待办 · 知识）' },
  { keys: 'u', desc: '切换当前邮件已读 / 未读' },
  { keys: '⌘A / Ctrl+A', desc: '列表本页全选/取消全选' },
  { keys: 'c', desc: '写新邮件' },
  { keys: 'r / a / f', desc: '回复 / 全部回复 / 转发' },
  { keys: '⌘Enter / Ctrl+Enter', desc: '写信区内仅保存草稿（不发送）' },
  { keys: '⌘S / Ctrl+S', desc: '手动保存草稿' },
  { keys: 'Esc', desc: '依次关闭弹窗 / 退出全屏 / 收起写信' },
  { keys: '?', desc: '打开或关闭快捷键说明' },
];

function computeInboxUnreadCount(folders: MailFolder[]): number | null {
  let known = 0;
  let total = 0;
  for (const folder of folders) {
    if (folder.role !== 'inbox') continue;
    if (typeof folder.unreadCount === 'number' && Number.isFinite(folder.unreadCount)) {
      known += 1;
      total += Math.max(0, Math.trunc(folder.unreadCount));
    }
  }
  return known > 0 ? total : null;
}

function formatUpdatedClock(ms: number): string {
  return new Date(ms).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
}

function readSavedTab(accountId: string | undefined): MailWorkspaceTab | null {
  if (!accountId) return null;
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(`fmail_active_tab:${accountId}`);
    if (raw === 'mail' || raw === 'today' || raw === 'todos' || raw === 'knowledge') return raw;
    return null;
  } catch {
    return null;
  }
}

function saveActiveTab(accountId: string | undefined, tab: MailWorkspaceTab): void {
  if (!accountId) return;
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(`fmail_active_tab:${accountId}`, tab);
  } catch {
    // Ignore restricted storage environments.
  }
}

function InlineToast({
  message,
  kind,
  expiresAt,
  actionLabel,
  onAction,
}: {
  message: string;
  kind?: string;
  expiresAt?: number;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const toastRef = React.useRef<HTMLDivElement | null>(null);
  const lastMessageRef = React.useRef('');
  if (message) lastMessageRef.current = message;
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const hasCountdown = Boolean(message && kind === 'undo' && typeof expiresAt === 'number' && Number.isFinite(expiresAt));
  React.useEffect(() => {
    if (!hasCountdown || !expiresAt) return undefined;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      const curr = Date.now();
      setNowMs(curr);
      if (curr >= expiresAt) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [expiresAt, hasCountdown]);
  const presence = useAnimatedPresence(Boolean(message), { exitMs: 100, elementRef: toastRef });
  const display = message || lastMessageRef.current;
  if (!presence.mounted || !display) return null;
  const remainSec = hasCountdown && expiresAt ? Math.max(0, Math.ceil((expiresAt - nowMs) / 1000)) : null;
  const resolvedActionLabel = actionLabel && remainSec !== null
    ? `${actionLabel.replace(/[（(]\s*\d+\s*s\s*[）)]|[（(]\s*\d+\s*秒\s*[）)]/giu, '').trim()}（${remainSec}s）`
    : actionLabel;
  return (
    <div
      ref={toastRef}
      className="fmail-toast"
      data-interactive={actionLabel && onAction ? 'true' : undefined}
      data-motion={presence.phase}
      role="status"
      aria-live="polite"
    >
      <span>{display}</span>
      {resolvedActionLabel && onAction ? (
        <button
          type="button"
          className="fmail-btn fmail-btn-compact"
          onClick={onAction}
        >
          {resolvedActionLabel}
        </button>
      ) : null}
    </div>
  );
}

function HandoffConfirmDialog({
  open,
  hitCodes,
  findings,
  busy,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  hitCodes: string[];
  findings: Array<Record<string, unknown>>;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const cancelRef = React.useRef<HTMLButtonElement | null>(null);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });
  useModalFocus(open, dialogRef, cancelRef, () => {
    if (!busy) onCancel();
  });
  if (!presence.mounted) return null;
  return (
    <div
      ref={backdropRef}
      className="fmail-modal-backdrop"
      data-motion={presence.phase}
      role="dialog"
      aria-modal="true"
      aria-label="敏感内容交接确认"
      onClick={(event) => {
        if (!busy && event.target === event.currentTarget) onCancel();
      }}
    >
      <div className="fmail-modal" data-motion={presence.phase} ref={dialogRef} tabIndex={-1}>
        <div className="fmail-modal-head">
          <h3 className="fmail-title">敏感内容交接确认</h3>
        </div>
        <div className="fmail-modal-body">
          <p className="fmail-auth-copy">该邮件包含需要确认的敏感信息。确认后仅将脱敏纯文本填入小原对话输入框，不会自动发送。</p>
          {hitCodes.length > 0 || findings.length > 0 ? (
            <div className="fmail-banner fmail-confirm-challenge">
              {hitCodes.length > 0 ? (
                <span>命中规则：{hitCodes.map(formatDlpRuleLabel).join('、')}</span>
              ) : null}
              {findings.length > 0 ? (
                <span>
                  命中摘要：{findings.slice(0, 4).map((f) => String(f.ruleId ? formatDlpRuleLabel(String(f.ruleId)) : (f.label ?? f.code ?? '敏感项'))).join('、')}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="fmail-modal-foot">
          <button
            ref={cancelRef}
            type="button"
            className="fmail-btn"
            data-variant="primary"
            disabled={busy}
            onClick={onCancel}
          >
            取消
          </button>
          <button
            type="button"
            className="fmail-btn"
            data-variant="danger"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? '处理中…' : '确认填入草稿'}
          </button>
        </div>
      </div>
    </div>
  );
}

function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });
  useModalFocus(open, dialogRef, closeRef, onClose);
  if (!presence.mounted) return null;
  return (
    <div
      ref={backdropRef}
      className="fmail-modal-backdrop"
      data-motion={presence.phase}
      role="dialog"
      aria-modal="true"
      aria-label="快捷键说明"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="fmail-modal fmail-shortcuts-modal" data-motion={presence.phase} ref={dialogRef} tabIndex={-1}>
        <div className="fmail-modal-head">
          <h3 className="fmail-title fmail-title-brand"><IconKeyboard size={16} /><span>快捷键</span></h3>
          <button ref={closeRef} type="button" className="fmail-btn" onClick={onClose}>关闭</button>
        </div>
        <div className="fmail-modal-body">
          <dl className="fmail-shortcuts-list">
            {SHORTCUT_ITEMS.map((item) => (
              <div key={item.keys} className="fmail-shortcuts-row">
                <dt><kbd className="fmail-kbd">{item.keys}</kbd></dt>
                <dd>{item.desc}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </div>
  );
}

export function App({
  store,
  panelActive = true,
  onOpenSettings,
  useContextMenu,
  SessionProvider,
  renderSlot,
  embeddedChatBridge = null,
}: AppProps) {
  const [snap, setSnap] = React.useState(() => store.getSnapshot());
  const [folders, setFolders] = React.useState<MailFolder[]>([]);
  const [activeFolderId, setActiveFolderId] = React.useState<string>('');
  const [messages, setMessages] = React.useState<MailListItem[]>([]);
  const [nextCursor, setNextCursor] = React.useState<string | null>(null);
  const [loadingMore, setLoadingMore] = React.useState(false);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<MailDetail | null>(null);
  const [loadingList, setLoadingList] = React.useState(false);
  const [loadingDetail, setLoadingDetail] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [togglingRead, setTogglingRead] = React.useState(false);
  const [searchInput, setSearchInput] = React.useState('');
  const [debouncedQuery, setDebouncedQuery] = React.useState('');
  const [unreadOnly, setUnreadOnly] = React.useState(false);
  const [hasAttachmentOnly, setHasAttachmentOnly] = React.useState(false);
  const [lastSyncedLabel, setLastSyncedLabel] = React.useState('');
  const [mobileView, setMobileView] = React.useState<'list' | 'reader'>('list');
  const [composeDraft, setComposeDraft] = React.useState<DraftSnapshot | null>(null);
  const [jobs, setJobs] = React.useState<SendJobSnapshot[]>([]);
  const [draftsOpen, setDraftsOpen] = React.useState(false);
  const [shortcutsOpen, setShortcutsOpen] = React.useState(false);
  const [drafts, setDrafts] = React.useState<DraftListItem[]>([]);
  const [loadingDrafts, setLoadingDrafts] = React.useState(false);
  const [draftsError, setDraftsError] = React.useState('');
  const [discardingDraftId, setDiscardingDraftId] = React.useState<string | null>(null);
  const [legacyBannerDismissed, setLegacyBannerDismissed] = React.useState(false);
  const [dismissedBannerIds, setDismissedBannerIds] = React.useState<Set<string>>(() => new Set());
  const [reconcileDrawerOpen, setReconcileDrawerOpen] = React.useState(false);
  const [linkedDialogRequest, setLinkedDialogRequest] = React.useState<{ messageId: string; nonce: number } | null>(null);
  const [activeTab, setActiveTabState] = React.useState<MailWorkspaceTab>('mail');
  const workspaceTabIndicator = useSegmentedIndicator<HTMLElement>(activeTab);
  const [todaySubTab, setTodaySubTab] = React.useState<'today' | 'waiting' | 'following'>('today');
  const [todaySubTabNonce, setTodaySubTabNonce] = React.useState(0);
  const [knowledgeInitialSubTab, setKnowledgeInitialSubTab] = React.useState<'knowledge' | 'rules' | 'templates' | undefined>(undefined);
  const [focusTodoId, setFocusTodoId] = React.useState<string | null>(null);
  const [focusCardId, setFocusCardId] = React.useState<string | null>(null);
  const restoredAccountRef = React.useRef<string | null>(null);
  const accountIdForPrefs = snap.bootstrap?.account?.accountId ?? '';
  const setActiveTab = React.useCallback((next: MailWorkspaceTab, persist = true) => {
    setActiveTabState(next);
    if (persist && accountIdForPrefs) saveActiveTab(accountIdForPrefs, next);
  }, [accountIdForPrefs]);
  React.useEffect(() => {
    if (!accountIdForPrefs || restoredAccountRef.current === accountIdForPrefs) return;
    restoredAccountRef.current = accountIdForPrefs;
    const saved = readSavedTab(accountIdForPrefs);
    if (saved) setActiveTabState(saved);
  }, [accountIdForPrefs]);
  const [composeReturnContext, setComposeReturnContext] = React.useState<{
    tab: MailWorkspaceTab;
    todaySubTab?: 'today' | 'waiting' | 'following';
    commitmentId?: string;
  } | null>(null);
  const [highlightedCommitmentId, setHighlightedCommitmentId] = React.useState<string | null>(null);
  const [syncVersion, setSyncVersion] = React.useState(0);
  const [matchedTotal, setMatchedTotal] = React.useState<number | null>(null);
  const [filterMenuOpen, setFilterMenuOpen] = React.useState(false);
  const [globalSearchInitialQuery, setGlobalSearchInitialQuery] = React.useState('');
  const [briefingOpen, setBriefingOpen] = React.useState(false);
  const [briefingInitialMode, setBriefingInitialMode] = React.useState<'briefing' | 'plan'>('briefing');
  const openBriefingDrawer = React.useCallback((mode: 'briefing' | 'plan' = 'briefing') => {
    if (typeof window !== 'undefined' && window.innerWidth < 1440 && store.getSnapshot().embeddedChat?.open) {
      store.closeEmbeddedChat?.();
    }
    setBriefingInitialMode(mode);
    setBriefingOpen(true);
  }, [store]);
  const [globalSearchOpen, setGlobalSearchOpen] = React.useState(false);
  const [lightboxState, setLightboxState] = React.useState<{ messageId: string; attachment: MailAttachmentMeta } | null>(null);
  const [recallOpen, setRecallOpen] = React.useState(false);
  const [unverifiedRecalls, setUnverifiedRecalls] = React.useState<MailRecallRequest[]>([]);
  const [priorityFilter, setPriorityFilter] = React.useState<MailPriorityFilter>('');
  const [triageFilter, setTriageFilter] = React.useState<MailTriageState | ''>('');
  const [selectedBatchIds, setSelectedBatchIds] = React.useState<string[]>([]);
  const selectedBatchIdsRef = React.useRef<string[]>([]);
  selectedBatchIdsRef.current = selectedBatchIds;
  const [batchBusy, setBatchBusy] = React.useState(false);
  const [triageBusy, setTriageBusy] = React.useState(false);
  const [undoState, setUndoState] = React.useState<{ messageId: string; label: string; targetState: MailTriageState; removedFromList: boolean } | null>(null);
  const [resolvingDraftId, setResolvingDraftId] = React.useState<string | null>(null);
  const resolvingDraftRef = React.useRef<string | null>(null);
  const [threadItems, setThreadItems] = React.useState<MailThreadItem[]>([]);
  const [handoffBusy, setHandoffBusy] = React.useState(false);
  const [handoffConfirmState, setHandoffConfirmState] = React.useState<{
    message: MailDetail;
    hitCodes: string[];
    findings: Array<Record<string, unknown>>;
    mode?: 'new' | 'current';
    forceNewSession?: boolean;
    intent?: string;
    sessionId?: string | null;
  } | null>(null);
  const [hasLinkedSession, setHasLinkedSession] = React.useState(false);
  const [briefingInsight, setBriefingInsight] = React.useState<MailBriefingInsight | null>(null);
  const [linkedOpenTodos, setLinkedOpenTodos] = React.useState<LinkedTodoItem[]>([]);
  const [entityShelf, setEntityShelf] = React.useState<{
    entities: MailSafeEntity[];
    truncated: boolean;
    senderDomain: MailSenderDomainScope | null;
    peers: { dop: boolean; gitee: boolean };
  }>({
    entities: [],
    truncated: false,
    senderDomain: null,
    peers: { dop: false, gitee: false },
  });
  const undoTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const headingRef = React.useRef<HTMLHeadingElement | null>(null);
  const loginButtonRef = React.useRef<HTMLButtonElement | null>(null);
  const lastHandoffConfirmRef = React.useRef<{
    message: MailDetail;
    hitCodes: string[];
    findings: Array<Record<string, unknown>>;
  } | null>(null);
  if (handoffConfirmState) lastHandoffConfirmRef.current = handoffConfirmState;
  const searchInputRef = React.useRef<HTMLInputElement | null>(null);
  const filterPopoverRef = React.useRef<HTMLDivElement | null>(null);
  const filterTriggerRef = React.useRef<HTMLButtonElement | null>(null);
  const filterMenuRef = React.useRef<HTMLDivElement | null>(null);
  const { style: filterPopoverStyle, placement: filterPopoverPlacement } = useFixedPopoverStyle(
    filterMenuOpen,
    filterTriggerRef,
    {
      align: 'right',
      minWidth: 296,
      maxWidth: 316,
      maxHeight: 420,
      zIndex: 100,
      gap: 6,
      popoverRef: filterMenuRef,
    },
  );
  const loadingMoreRef = React.useRef(false);
  const messagesRef = React.useRef<MailListItem[]>(messages);
  messagesRef.current = messages;
  const prevAuthState = React.useRef<string | null>(null);
  const composeDraftRef = React.useRef<DraftSnapshot | null>(null);
  const filterMountedRef = React.useRef(false);

  React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);

  React.useEffect(() => {
    void store.refreshBootstrap();
  }, [store]);

  React.useEffect(() => {
    if (activeTab !== 'today' && highlightedCommitmentId !== null) {
      setHighlightedCommitmentId(null);
    }
  }, [activeTab, highlightedCommitmentId]);

  React.useEffect(() => {
    if (!highlightedCommitmentId) return undefined;
    const timer = window.setTimeout(() => setHighlightedCommitmentId(null), 6000);
    return () => window.clearTimeout(timer);
  }, [highlightedCommitmentId]);

  React.useEffect(() => {
    if (!snap.statusMessage) return undefined;
    // Let GlobalToast drive expiry when mounted; otherwise respect toastItem.expiresAt (e.g. 15s undo).
    if (snap.globalToastMounted && snap.toastItem) return undefined;
    const delayMs = snap.toastItem?.expiresAt
      ? Math.max(1000, snap.toastItem.expiresAt - Date.now())
      : 3500;
    const timer = window.setTimeout(() => store.announce(''), delayMs);
    return () => window.clearTimeout(timer);
  }, [snap.globalToastMounted, snap.statusMessage, snap.toastItem, store]);

  composeDraftRef.current = composeDraft;

  const auth = snap.bootstrap?.auth ?? null;
  const access = resolveMailAccess(snap);
  const { isConnected, isLocalReadOnly, canBrowseLocal, isHardUnavailable } = access;
  const currentAccountId = access.accountId;
  const rawAccountId = snap.bootstrap?.account?.accountId ?? null;
  const rawAuthEmail = (snap.bootstrap?.auth?.email ?? snap.bootstrap?.account?.email ?? '').trim().toLowerCase() || null;
  const composeOwnerRef = React.useRef<{ accountId: string | null; email: string | null } | null>(null);
  if (!composeDraft) {
    composeOwnerRef.current = null;
  } else if (!composeOwnerRef.current) {
    composeOwnerRef.current = { accountId: currentAccountId ?? rawAccountId, email: rawAuthEmail };
  }
  const draftOwnerSwitched = Boolean(
    composeOwnerRef.current
    && (
      (composeOwnerRef.current.accountId && rawAccountId && composeOwnerRef.current.accountId !== rawAccountId)
      || (composeOwnerRef.current.email && rawAuthEmail && composeOwnerRef.current.email !== rawAuthEmail)
    ),
  );
  const draftMustWipe = snap.iamDenied
    || isHardUnavailable
    || draftOwnerSwitched
    || (auth?.state === 'needs-login' && auth.reason === 'initial' && !isLocalReadOnly);
  const canBrowseLocalRef = React.useRef(canBrowseLocal);
  canBrowseLocalRef.current = canBrowseLocal;
  const selectedIdRef = React.useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const prevConnectedRef = React.useRef(isConnected);
  const isExpired = !snap.iamDenied && auth?.state === 'needs-login' && auth.reason === 'session-expired';
  const isReachabilityOffline = snap.offline || snap.bootstrap?.reachability?.reachable === false;
  const effectiveTab: MailWorkspaceTab = isConnected ? activeTab : 'mail';
  const supportsReadState = snap.bootstrap?.capabilities?.supportsReadState === true;
  const supportsAttachmentDownload = snap.bootstrap?.capabilities?.supportsAttachmentDownload === true;
  const supportsNativeFileActions = snap.bootstrap?.capabilities?.supportsNativeFileActions === true;
  const supportsRecall = snap.bootstrap?.capabilities?.supportsRecall === true;
  const trustedImageSenders = React.useMemo(
    () => (Array.isArray(snap.bootstrap?.settings?.trustedImageSenders) ? snap.bootstrap.settings.trustedImageSenders : []),
    [snap.bootstrap?.settings?.trustedImageSenders],
  );
  const activeDraftCount = Number(snap.bootstrap?.activeDraftCount ?? 0);
  const hasFacetFilter = unreadOnly || hasAttachmentOnly || Boolean(priorityFilter) || Boolean(triageFilter);
  const hasActiveFilter = debouncedQuery.trim() !== '' || hasFacetFilter;
  const activeFolder = folders.find((f) => f.id === activeFolderId) ?? null;
  const isSentFolder = activeFolder?.role === 'sent';
  const secondaryFilterCount = isSentFolder
    ? (priorityFilter ? 1 : 0)
    : (hasAttachmentOnly ? 1 : 0) + (priorityFilter && priorityFilter !== 'P0,P1' ? 1 : 0) + (triageFilter && triageFilter !== 'open' ? 1 : 0);
  const displayFolderTotal = hasActiveFilter
    ? (matchedTotal ?? messages.length)
    : (typeof activeFolder?.totalCount === 'number' && Number.isFinite(activeFolder.totalCount)
      ? Math.max(activeFolder.totalCount, activeFolder.cachedCount ?? 0, messages.length)
      : (matchedTotal ?? messages.length));
  const displayCountLabel = hasActiveFilter
    ? `匹配 ${displayFolderTotal} 封`
    : `共 ${displayFolderTotal} 封`;
  const hasMoreMessages = Boolean(nextCursor)
    || (isConnected && !hasActiveFilter && Boolean(activeFolder?.syncCursor) && (
      activeFolder?.totalCount == null || messages.length < activeFolder.totalCount
    ));
  const selectedIndex = selectedId ? messages.findIndex((m) => m.id === selectedId) : -1;
  const hasPrevMessage = selectedIndex > 0;
  const hasNextMessage = selectedIndex >= 0 && selectedIndex < messages.length - 1;

  useAuthorizingPolling(auth?.state, store);

  const sessionJobIdsRef = React.useRef<Set<string>>(new Set());
  const pendingTrackReceiptsRef = React.useRef<Map<string, { title: string; recipients: string[] }>>(new Map());
  const jobsRef = React.useRef<SendJobSnapshot[]>(jobs);
  jobsRef.current = jobs;
  const prevAccountIdRef = React.useRef<string | null>(null);
  const loadedAccountIdRef = React.useRef<string | null>(null);

  // Clear in-memory message body & workspace lists on IAM denial, account mismatch,
  // principal switch, or unbound state. Same-account `localReadOnly` degradation keeps
  // cached mail visible while clearing mutating/transient UI controls.
  React.useEffect(() => {
    const prevAcct = prevAccountIdRef.current;
    const switchedAccount = prevAcct !== null && currentAccountId !== null && prevAcct !== currentAccountId;
    prevAccountIdRef.current = currentAccountId;

    if (!canBrowseLocal || switchedAccount) {
      detailReqIdRef.current += 1;
      listReqIdRef.current += 1;
      sessionJobIdsRef.current.clear();
      pendingTrackReceiptsRef.current.clear();
      loadedAccountIdRef.current = null;
      setSelectedId(null);
      setDetail(null);
      setLinkedOpenTodos([]);
      setMessages([]);
      setMatchedTotal(null);
      setNextCursor(null);
      setFolders([]);
      setJobs([]);
      setSelectedBatchIds([]);
      setThreadItems([]);
      setUndoState(null);
      setHandoffConfirmState(null);
      setDrafts([]);
      setDraftsOpen(false);
      setBriefingOpen(false);
      setGlobalSearchOpen(false);
      setLightboxState(null);
      setRecallOpen(false);
      clearRecentGlobalSearches();
    } else if (isLocalReadOnly) {
      setSelectedBatchIds([]);
      setUndoState(null);
      setHandoffConfirmState(null);
      setDraftsOpen(false);
      setBriefingOpen(false);
      setRecallOpen(false);
      setActiveTabState((prev) => (prev === 'mail' ? prev : 'mail'));
    }
    if (draftMustWipe || switchedAccount) {
      composeOwnerRef.current = null;
      setComposeDraft(null);
      clearRecentGlobalSearches();
    }
  }, [auth?.reason, canBrowseLocal, currentAccountId, draftMustWipe, isLocalReadOnly, snap.iamDenied]);

  // Focus & screen-reader announcements on auth state transitions (040K §8.3).
  React.useEffect(() => {
    const nextState = auth?.state ?? null;
    if (prevAuthState.current === 'authorizing' && nextState === 'connected') {
      store.announce('企业邮箱已连接');
      if (!composeDraftRef.current) headingRef.current?.focus();
    } else if (prevAuthState.current === 'authorizing' && nextState === 'needs-login' && auth?.reason === 'cancelled') {
      store.announce('已取消登录');
      if (!composeDraftRef.current) loginButtonRef.current?.focus();
    }
    prevAuthState.current = nextState;
  }, [auth?.reason, auth?.state, store]);

  const activeFolderIdRef = React.useRef(activeFolderId);
  activeFolderIdRef.current = activeFolderId;
  const foldersRef = React.useRef<MailFolder[]>(folders);
  foldersRef.current = folders;
  const nextCursorRef = React.useRef<string | null>(null);
  const listReqIdRef = React.useRef(0);
  const detailReqIdRef = React.useRef(0);
  const readStateSeqRef = React.useRef<Map<string, number>>(new Map());
  const creatingDraftRef = React.useRef(false);
  const syncingRef = React.useRef(false);
  const autoSyncRef = React.useRef(false);
  const draftsSeqRef = React.useRef(0);

  React.useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === '') {
      setDebouncedQuery('');
      return undefined;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const queryRef = React.useRef(debouncedQuery);
  queryRef.current = debouncedQuery;
  const unreadOnlyRef = React.useRef(unreadOnly);
  unreadOnlyRef.current = unreadOnly;
  const hasAttachmentOnlyRef = React.useRef(hasAttachmentOnly);
  hasAttachmentOnlyRef.current = hasAttachmentOnly;
  const priorityFilterRef = React.useRef(priorityFilter);
  priorityFilterRef.current = priorityFilter;
  const triageFilterRef = React.useRef(triageFilter);
  triageFilterRef.current = triageFilter;

  const loadFolderMessages = React.useCallback(async (
    folderId: string,
    cursor: string | null = null,
    append = false,
    limit = 50,
  ): Promise<{ ok: boolean; count: number; nextCursor: string | null }> => {
    const reqId = append ? listReqIdRef.current : ++listReqIdRef.current;
    if (!append) setLoadingList(true);
    try {
      const params = new URLSearchParams({ limit: String(limit) });
      if (folderId) params.set('folder', folderId);
      if (cursor) params.set('cursor', cursor);
      const q = queryRef.current.trim();
      if (q) params.set('q', q);
      const activeTargetFolder = foldersRef.current.find((f) => f.id === folderId);
      const isSentTarget = activeTargetFolder?.role === 'sent';
      const isArchiveOrSpam = activeTargetFolder?.role === 'archive' || activeTargetFolder?.role === 'spam';
      if (!isSentTarget && unreadOnlyRef.current) params.set('unreadOnly', '1');
      if (hasAttachmentOnlyRef.current) params.set('hasAttachment', '1');
      if (priorityFilterRef.current) params.set('priority', priorityFilterRef.current);
      if (!isSentTarget && triageFilterRef.current) params.set('triageState', triageFilterRef.current);
      else if (!isSentTarget && !isArchiveOrSpam) params.set('excludeArchived', '1');
      const res = await store.apiFetch<{ items: MailListItem[]; nextCursor?: string | null; totalCount?: number }>(
        `/messages?${params.toString()}`,
      );
      if (reqId !== listReqIdRef.current) return { ok: false, count: 0, nextCursor: null };
      if (res.ok) {
        const page = res.data.items ?? [];
        setMessages((prev) => {
          if (!append) return page;
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...page.filter((item) => !seen.has(item.id))];
        });
        if (!append) {
          setMatchedTotal(typeof res.data.totalCount === 'number' && Number.isFinite(res.data.totalCount)
            ? res.data.totalCount
            : page.length);
        } else if (typeof res.data.totalCount === 'number' && Number.isFinite(res.data.totalCount)) {
          setMatchedTotal(res.data.totalCount);
        }
        const next = res.data.nextCursor ?? null;
        nextCursorRef.current = next;
        setNextCursor(next);
        return { ok: true, count: page.length, nextCursor: next };
      }
      store.announce(append ? '加载更多邮件失败，请稍后重试' : '邮件列表加载失败，请稍后重试');
      return { ok: false, count: 0, nextCursor: null };
    } finally {
      if (reqId === listReqIdRef.current && !append) {
        setLoadingList(false);
      }
    }
  }, [store]);

  React.useEffect(() => {
    if (!filterMountedRef.current) {
      filterMountedRef.current = true;
      return;
    }
    if (!canBrowseLocalRef.current) return;
    setSelectedBatchIds([]);
    nextCursorRef.current = null;
    setNextCursor(null);
    void loadFolderMessages(activeFolderIdRef.current);
  }, [debouncedQuery, hasAttachmentOnly, loadFolderMessages, priorityFilter, triageFilter, unreadOnly]);

  const mergeActiveJobsFromServer = React.useCallback((
    serverItems: SendJobSnapshot[],
    { resolvedJobId }: { resolvedJobId?: string } = {},
  ) => {
    const filteredServer = serverItems.filter((j) => isServerActiveJob(j) && j.id !== resolvedJobId);
    for (const item of filteredServer) {
      if (NON_TERMINAL_JOB_STATES.has(item.state)) {
        sessionJobIdsRef.current.add(item.id);
      }
    }
    const serverIds = new Set(filteredServer.map((j) => j.id));
    const vanishedNonTerminalIds = jobsRef.current
      .filter((job) => (
        !serverIds.has(job.id)
        && job.id !== resolvedJobId
        && sessionJobIdsRef.current.has(job.id)
        && NON_TERMINAL_JOB_STATES.has(job.state)
      ))
      .map((job) => job.id);

    setJobs((prev) => {
      const keptSession = prev.filter((job) => (
        !serverIds.has(job.id)
        && job.id !== resolvedJobId
        && sessionJobIdsRef.current.has(job.id)
      ));
      return [...filteredServer, ...keptSession];
    });
    for (const jobId of vanishedNonTerminalIds) {
      void store.apiFetch<SendJobSnapshot>(`/send-jobs/${encodeURIComponent(jobId)}`).then((detailRes) => {
        if (!detailRes.ok) return;
        const settled = detailRes.data;
        if (!sessionJobIdsRef.current.has(jobId)) return;
        setJobs((prev) => prev.map((j) => (j.id === jobId ? { ...j, ...settled } : j)));
      }).catch(() => {
        // Ignore transient detail fetch failures during background refresh.
      });
    }
  }, [store]);

  React.useEffect(() => {
    if (!isConnected || !supportsRecall) {
      setUnverifiedRecalls([]);
      return undefined;
    }
    let cancelled = false;
    void store.apiFetch<{ items?: MailRecallRequest[] }>('/recall-requests?limit=20')
      .then((res) => {
        if (cancelled || !res.ok || !Array.isArray(res.data?.items)) return;
        setUnverifiedRecalls(res.data.items.filter((item) => item?.state === 'recall_unverified'));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isConnected, store, supportsRecall, syncVersion]);

  const refreshActiveJobs = React.useCallback(async ({ resolvedJobId }: { resolvedJobId?: string } = {}): Promise<boolean> => {
    if (!isConnected) return false;
    const jRes = await store.apiFetch<{ items: SendJobSnapshot[] }>('/send-jobs?activeOnly=1&limit=5');
    if (jRes.ok) {
      mergeActiveJobsFromServer(jRes.data.items, { resolvedJobId });
      return true;
    }
    return false;
  }, [isConnected, mergeActiveJobsFromServer, store]);

  const loadMailbox = React.useCallback(async (preserveLoaded = false): Promise<number | null> => {
    const [fRes, jRes] = await Promise.all([
      store.apiFetch<{ folders: MailFolder[]; inboxUnreadCount?: number | null }>('/folders'),
      isConnected
        ? store.apiFetch<{ items: SendJobSnapshot[] }>('/send-jobs?activeOnly=1&limit=5')
        : Promise.resolve(null),
    ]);
    if (fRes.ok) {
      foldersRef.current = fRes.data.folders;
      setFolders(fRes.data.folders);
      const nextUnread = fRes.data.inboxUnreadCount !== undefined
        ? fRes.data.inboxUnreadCount
        : computeInboxUnreadCount(fRes.data.folders);
      store.setUnreadCount?.(nextUnread);
      const currentFolderId = activeFolderIdRef.current;
      const preferred = fRes.data.folders.find((f) => f.id === currentFolderId)
        ?? fRes.data.folders.find((f) => f.role === 'inbox')
        ?? fRes.data.folders[0];
      const nextId = preferred?.id ?? '';
      activeFolderIdRef.current = nextId;
      setActiveFolderId(nextId);
      const reloadLimit = preserveLoaded ? Math.min(100, Math.max(50, messagesRef.current.length)) : 50;
      await loadFolderMessages(nextId, null, false, reloadLimit);
      setLastSyncedLabel(formatUpdatedClock(Date.now()));
      if (jRes?.ok) mergeActiveJobsFromServer(jRes.data.items);
      return fRes.data.folders.length;
    }
    store.announce('文件夹加载失败，请稍后重试');
    return null;
  }, [isConnected, loadFolderMessages, mergeActiveJobsFromServer, store]);

  React.useEffect(() => {
    if (!canBrowseLocal) {
      autoSyncRef.current = false;
      loadedAccountIdRef.current = null;
      return undefined;
    }
    if (loadedAccountIdRef.current === currentAccountId && currentAccountId !== null && !isConnected) {
      return undefined;
    }
    let cancelled = false;
    void (async () => {
      const folderCount = await loadMailbox();
      if (cancelled) return;
      loadedAccountIdRef.current = currentAccountId;
      if (!isConnected || folderCount !== 0 || autoSyncRef.current) return;
      autoSyncRef.current = true;
      const syncRes = await store.apiFetch<{ addedCount?: number; updatedCount?: number }>('/sync', { method: 'POST', body: JSON.stringify({}) });
      if (cancelled) return;
      if (!syncRes.ok) {
        store.announce('首次同步失败，请点击“刷新同步”重试');
        return;
      }
      await loadMailbox();
      if (!cancelled) {
        setLastSyncedLabel(formatUpdatedClock(Date.now()));
        setSyncVersion((v) => v + 1);
        const added = Number(syncRes.data?.addedCount ?? 0);
        const updated = Number(syncRes.data?.updatedCount ?? 0);
        if (store.showToast) {
          store.showToast({
            kind: 'sync',
            message: `增量同步完成 · 新增 ${added} 封，更新 ${updated} 封`,
            actionLabel: '查看详情',
            expiresAt: Date.now() + 4500,
            onAction: () => {
              setActiveTab('mail');
              setSyncVersion((v) => v + 1);
            },
          });
        } else {
          store.announce('邮箱同步完成');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canBrowseLocal, currentAccountId, isConnected, loadMailbox, store]);

  const toggleReadState = React.useCallback(async (id: string, nextIsRead: boolean, silent = false) => {
    if (!supportsReadState || !isConnected) return;
    const seq = (readStateSeqRef.current.get(id) ?? 0) + 1;
    readStateSeqRef.current.set(id, seq);
    if (!silent) setTogglingRead(true);
    try {
      const res = await store.apiFetch<{
        id: string;
        isRead: boolean;
        folderId: string;
        folderUnreadCount: number | null;
        inboxUnreadCount: number | null;
      }>(`/messages/${encodeURIComponent(id)}/read-state`, {
        method: 'POST',
        body: JSON.stringify({ isRead: nextIsRead }),
      });
      if (readStateSeqRef.current.get(id) !== seq) return;
      if (res.ok) {
        setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, isRead: res.data.isRead } : m)));
        setDetail((prev) => (prev && prev.id === id ? { ...prev, isRead: res.data.isRead } : prev));
        setFolders((prev) => prev.map((f) => (
          f.id === res.data.folderId && res.data.folderUnreadCount !== null
            ? { ...f, unreadCount: res.data.folderUnreadCount }
            : f
        )));
        store.setUnreadCount?.(res.data.inboxUnreadCount);
        if (!silent) store.announce(nextIsRead ? '已标为已读' : '已标为未读');
      } else if (!silent) {
        store.announce('更新已读状态失败，请稍后重试');
      }
    } finally {
      if (!silent && readStateSeqRef.current.get(id) === seq) setTogglingRead(false);
    }
  }, [isConnected, store, supportsReadState]);

  const handleAttachmentsUpdated = React.useCallback((msgId: string, nextAttachments: MailAttachmentMeta[]) => {
    setDetail((prev) => (prev && prev.id === msgId ? { ...prev, attachments: nextAttachments } : prev));
  }, []);

  const openMessage = React.useCallback(async (id: string) => {
    const reqId = ++detailReqIdRef.current;
    setSelectedId(id);
    setMobileView('reader');
    setLoadingDetail(true);
    try {
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(id)}`);
      if (reqId !== detailReqIdRef.current) return;
      if (res.ok) {
        const prevThreadId = detail?.threadId ?? null;
        setDetail(res.data);
        if (!res.data.threadId || res.data.threadId !== prevThreadId) {
          setThreadItems([]);
        }
        if (isConnected && supportsReadState && !res.data.isRead && res.data.spamState !== 'spam') {
          void toggleReadState(id, true, true);
        }
        if (res.data.threadId) {
          void store.apiFetch<{ items: MailThreadItem[] }>(`/messages/${encodeURIComponent(id)}/thread`)
            .then((tRes) => {
              if (reqId === detailReqIdRef.current && tRes.ok) {
                setThreadItems(tRes.data.items ?? []);
              }
            })
            .catch(() => {});
        }
      } else {
        setDetail(null);
        const isSessionExpired = res.code === 'SESSION_EXPIRED'
          || (res.code === 'MAIL_NOT_BOUND' && res.details?.reason === 'session-expired');
        store.announce(
          isSessionExpired
            ? '邮箱会话已过期，请重新登录企业邮箱'
            : res.code === 'NOT_FOUND'
              ? '该邮件在云端已删除或不可用'
              : '打开邮件失败，请稍后重试',
        );
      }
    } finally {
      if (reqId === detailReqIdRef.current) setLoadingDetail(false);
    }
  }, [isConnected, store, supportsReadState, toggleReadState]);

  React.useEffect(() => {
    const wasConnected = prevConnectedRef.current;
    prevConnectedRef.current = isConnected;
    if (!wasConnected && isConnected && selectedIdRef.current && loadedAccountIdRef.current === currentAccountId) {
      void openMessage(selectedIdRef.current);
    }
  }, [currentAccountId, isConnected, openMessage]);

  const clearFilters = React.useCallback(() => {
    setSearchInput('');
    setDebouncedQuery('');
    setUnreadOnly(false);
    setHasAttachmentOnly(false);
    setPriorityFilter('');
    setTriageFilter('');
  }, []);

  const clearFacetFilters = React.useCallback(() => {
    setUnreadOnly(false);
    setHasAttachmentOnly(false);
    setPriorityFilter('');
    setTriageFilter('');
  }, []);

  React.useEffect(() => () => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, []);

  const handleToggleBatchId = React.useCallback((id: string) => {
    setSelectedBatchIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id].slice(0, 50)));
  }, []);

  const handleSelectAllPage = React.useCallback(() => {
    const pageIds = messagesRef.current.map((item) => item.id).slice(0, 50);
    if (pageIds.length === 0) return;
    const prevSet = new Set(selectedBatchIdsRef.current);
    const allSelected = pageIds.every((id) => prevSet.has(id));
    const next = allSelected ? [] : pageIds;
    selectedBatchIdsRef.current = next;
    setSelectedBatchIds(next);
    store.announce(allSelected ? '已取消本页全选' : `已全选本页 ${pageIds.length} 封邮件`);
  }, [store]);

  const handleBatchAction = React.useCallback(async (action: 'mark_read' | 'mark_unread' | 'triage_done' | 'triage_archive') => {
    if (batchBusy || selectedBatchIds.length === 0) return;
    setBatchBusy(true);
    try {
      const res = await store.apiFetch<{ succeeded: string[]; failed: Array<{ id: string }> }>('/messages/batch', {
        method: 'POST',
        body: JSON.stringify({ messageIds: selectedBatchIds, action }),
      });
      if (res.ok) {
        const isReadMutation = action === 'mark_read' || action === 'mark_unread';
        const okIds = new Set(res.data.succeeded);
        const failCount = Array.isArray(res.data.failed) ? res.data.failed.length : 0;
        if (isReadMutation) {
          const nextIsRead = action === 'mark_read';
          setDetail((prev) => (prev && okIds.has(prev.id) ? { ...prev, isRead: nextIsRead } : prev));
          const fRes = await store.apiFetch<{ folders: MailFolder[]; inboxUnreadCount?: number | null }>('/folders');
          if (fRes.ok) {
            foldersRef.current = fRes.data.folders;
            setFolders(fRes.data.folders);
            const nextUnread = fRes.data.inboxUnreadCount !== undefined
              ? fRes.data.inboxUnreadCount
              : computeInboxUnreadCount(fRes.data.folders);
            store.setUnreadCount?.(nextUnread);
          }
        } else {
          const nextTriageState: MailTriageState = action === 'triage_archive' ? 'archived' : 'done';
          setDetail((prev) => (prev && okIds.has(prev.id) ? { ...prev, triageState: nextTriageState } : prev));
        }
        setSelectedBatchIds([]);
        const reloadLimit = Math.min(100, Math.max(50, messagesRef.current.length));
        await loadFolderMessages(activeFolderIdRef.current, null, false, reloadLimit);
        store.announce(
          failCount > 0
            ? `批量处理完成：成功 ${res.data.succeeded.length} 封，失败 ${failCount} 封`
            : `批量处理完成：成功 ${res.data.succeeded.length} 封`,
        );
      } else {
        store.announce('批量操作失败，请稍后重试');
      }
    } finally {
      setBatchBusy(false);
    }
  }, [batchBusy, loadFolderMessages, selectedBatchIds, store]);

  const handleUpdateTriage = React.useCallback(async (message: MailDetail, nextState: MailTriageState) => {
    setTriageBusy(true);
    try {
      const body = nextState === 'snoozed'
        ? { state: nextState, snoozeUntil: new Date(Date.now() + 3_600_000 * 4).toISOString() }
        : { state: nextState };
      const res = await store.apiFetch<{ triageState: MailTriageState }>(`/messages/${encodeURIComponent(message.id)}/triage`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const currentFolder = foldersRef.current.find((f) => f.id === activeFolderIdRef.current);
        const effectiveState = res.data.triageState ?? nextState;
        const activeTriageFilter = triageFilterRef.current;
        const shouldRemoveFromCurrentList = activeTriageFilter
          ? effectiveState !== activeTriageFilter
          : (effectiveState === 'archived' && currentFolder?.role !== 'archive' && currentFolder?.role !== 'spam');
        if (shouldRemoveFromCurrentList) {
          setSelectedBatchIds((prev) => prev.filter((id) => id !== message.id));
        }
        setDetail((prev) => (prev && prev.id === message.id ? { ...prev, triageState: effectiveState } : prev));
        store.notifyResourceInvalidated?.({ kind: 'message', messageId: message.id });
        setMessages((prev) => {
          if (!shouldRemoveFromCurrentList) {
            return prev.map((m) => (m.id === message.id ? { ...m, triageState: effectiveState } : m));
          }
          const filtered = prev.filter((m) => m.id !== message.id);
          if (filtered.length < prev.length) {
            setMatchedTotal((mt) => (mt !== null ? Math.max(filtered.length, mt - 1) : mt));
            if (nextCursorRef.current !== null && /^\d+$/u.test(nextCursorRef.current)) {
              const adjusted = String(Math.max(0, Number(nextCursorRef.current) - 1));
              nextCursorRef.current = adjusted;
              setNextCursor(adjusted);
            }
          }
          return filtered;
        });
        const label = effectiveState === 'done' ? '已标为已完成' : effectiveState === 'archived' ? '已归档' : effectiveState === 'snoozed' ? '已延后 4 小时' : '已恢复待处理';
        const subjectSnippet = message.subject ? `「${message.subject.slice(0, 24)}」` : '';
        setUndoState({ messageId: message.id, label, targetState: effectiveState, removedFromList: shouldRemoveFromCurrentList });
        if (store.showToast) {
          store.showToast({
            kind: 'undo',
            message: `${label}${subjectSnippet}`,
            actionLabel: '撤销（15s）',
            expiresAt: Date.now() + 15_000,
            onAction: () => void handleUndoTriage({ id: message.id } as MailDetail),
          });
        } else {
          store.announce?.(`${label}（15 秒内可撤销，也可随时在筛选中恢复）`);
        }
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        undoTimerRef.current = setTimeout(() => setUndoState(null), 15_000);
      } else {
        store.announce('更新状态失败，请稍后重试');
      }
    } finally {
      setTriageBusy(false);
    }
  }, [store]);

  const handleUndoTriage = React.useCallback(async (message: MailDetail) => {
    setTriageBusy(true);
    try {
      const res = await store.apiFetch<{ triageState: MailTriageState }>(`/messages/${encodeURIComponent(message.id)}/triage/undo`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (res.ok) {
        setDetail((prev) => (prev && prev.id === message.id ? { ...prev, triageState: res.data.triageState } : prev));
        store.notifyResourceInvalidated?.({ kind: 'message', messageId: message.id });
        setMessages((prev) => prev.map((m) => (m.id === message.id ? { ...m, triageState: res.data.triageState } : m)));
        setUndoState(null);
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        store.announce('已撤销状态变更');
        const reloadLimit = Math.min(100, Math.max(50, messagesRef.current.length + 1));
        void loadFolderMessages(activeFolderIdRef.current, null, false, reloadLimit);
      } else {
        setUndoState(null);
        store.announce('撤销窗口已过期');
      }
    } finally {
      setTriageBusy(false);
    }
  }, [store]);

  const handleHandoffToChat = React.useCallback(async (message: MailDetail, confirmDlp = false, forceNewSession = false) => {
    setHandoffBusy(true);
    try {
      const res = await store.apiFetch<{
        prompt: string;
        shortPrompt?: string;
        reference?: { source: string; ref: string; label: string; appearance?: 'session' | 'file' | 'folder'; clipboardText?: string };
      }>(`/messages/${encodeURIComponent(message.id)}/handoff-draft`, {
        method: 'POST',
        body: JSON.stringify({ confirmDlp }),
      });
      if (res.ok) {
        setHandoffConfirmState(null);
        const handoffPayload = {
          prompt: res.data.prompt,
          ...(res.data.shortPrompt ? { shortPrompt: res.data.shortPrompt } : {}),
          ...(res.data.reference ? { reference: res.data.reference } : {}),
        };
        const outcome = typeof store.handoffToSession === 'function'
          ? await store.handoffToSession({
            ...handoffPayload,
            messageId: message.id,
            ...(message.folderId ? { folderId: message.folderId } : {}),
            subject: message.subject || '（无主题）',
            spamState: message.spamState,
            guidanceText: '已附带邮件引用并填入提问草稿 · 请确认后发送',
            mode: 'read',
            sessionPolicy: forceNewSession ? 'new' : 'auto',
            ...(forceNewSession ? { forceNewSession: true } : {}),
          })
          : await store.handoffToChatDraft?.(handoffPayload) ?? 'unavailable';
        store.announce(
          outcome === 'embedded'
            ? (store.getSnapshot().embeddedChat?.resumed
              ? '已续聊该邮件关联的小原对话，并填入草稿（不自动发送）'
              : '已在右侧小原对话填入分析草稿，确认后发送')
            : outcome === 'session'
              ? '已在新对话填入分析草稿，确认后发送'
              : outcome === 'draft'
                ? '已填入主对话输入框，确认后发送'
                : outcome === 'clipboard'
                  ? '已复制分析提示语到剪贴板'
                  : '请手动复制内容前往主对话',
        );
      } else if (res.code === 'DLP_CONFIRM_REQUIRED') {
        const hitCodes = Array.isArray(res.details?.hitCodes) ? res.details.hitCodes.map(String) : [];
        const findings = Array.isArray(res.details?.confirmFindings)
          ? res.details.confirmFindings.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          : [];
        setHandoffConfirmState({ message, hitCodes, findings, mode: 'new', forceNewSession });
      } else if (res.code === 'DLP_BLOCKED') {
        store.announce('邮件命中敏感安全阻断规则，无法发送给小原分析');
      } else {
        store.announce('安全检查不可用或交接失败，请稍后重试');
      }
    } finally {
      setHandoffBusy(false);
    }
  }, [store]);

  const openMessageFromOtherView = React.useCallback((folderId: string, messageId: string) => {
    setActiveTab('mail');
    setBriefingOpen(false);
    if (folderId && folderId !== activeFolderIdRef.current) {
      activeFolderIdRef.current = folderId;
      setActiveFolderId(folderId);
      void loadFolderMessages(folderId);
    }
    void openMessage(messageId);
  }, [loadFolderMessages, openMessage]);

  const handleSync = React.useCallback(async (silent = false) => {
    if (syncingRef.current || !isConnected) return;
    syncingRef.current = true;
    store.setSyncInFlight?.(true);
    if (!silent) setSyncing(true);
    try {
      const res = await store.apiFetch<{ addedCount?: number; updatedCount?: number }>('/sync', { method: 'POST', body: JSON.stringify({}) });
      if (res.ok) {
        await loadMailbox(true);
        setLastSyncedLabel(formatUpdatedClock(Date.now()));
        setSyncVersion((v) => v + 1);
        if (!silent) {
          const added = Number(res.data?.addedCount ?? 0);
          const updated = Number(res.data?.updatedCount ?? 0);
          const inboxFolder = foldersRef.current.find((f) => f.role === 'inbox');
          const needsResetToInbox = Boolean(inboxFolder && activeFolderIdRef.current !== inboxFolder.id);
          if (store.showToast) {
            store.showToast({
              kind: 'sync',
              message: `增量同步完成 · 新增 ${added} 封，更新 ${updated} 封`,
              ...(needsResetToInbox ? {
                actionLabel: '查看收件箱',
                onAction: () => {
                  setActiveTab('mail');
                  if (inboxFolder) changeFolder(inboxFolder.id);
                },
              } : (added + updated > 0 ? {
                actionLabel: '查看详情',
                onAction: () => {
                  setActiveTab('mail');
                  if (activeFolderIdRef.current) void loadFolderMessages(activeFolderIdRef.current, null, false);
                },
              } : {})),
              expiresAt: Date.now() + 4500,
            });
          } else {
            store.announce('同步完成');
          }
        }
      } else if (!silent) {
        store.announce('同步失败，请检查网络后重试');
      }
    } finally {
      syncingRef.current = false;
      store.setSyncInFlight?.(false);
      if (!silent) setSyncing(false);
    }
  }, [isConnected, loadMailbox, store]);

  // Background auto-sync honoring user's syncIntervalSec setting (D-06).
  const syncIntervalSec = snap.bootstrap?.settings?.syncIntervalSec ?? 60;
  React.useEffect(() => {
    if (!isConnected || !panelActive) return undefined;
    const clampedSec = Math.min(3600, Math.max(15, Number.isFinite(syncIntervalSec) ? syncIntervalSec : 60));
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (composeDraftRef.current || syncingRef.current) return;
      void handleSync(true);
    }, clampedSec * 1000);
    return () => window.clearInterval(timer);
  }, [handleSync, isConnected, panelActive, syncIntervalSec]);

  const openDraftById = React.useCallback(async (draftId: string): Promise<boolean> => {
    if (composeDraftRef.current) {
      store.announce('请先保存或收起当前草稿');
      return false;
    }
    const res = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(draftId)}`);
    if (!res.ok) {
      store.announce('草稿加载失败，请稍后重试');
      return false;
    }
    if (res.data.state !== 'active') {
      store.announce('该草稿已取消或已舍弃，无法继续编辑');
      return false;
    }
    if (res.data.lockedByJobId) {
      store.announce('该草稿正在发送处理中，暂不可编辑');
      return false;
    }
    if (store.getSnapshot().embeddedChat?.open) {
      store.closeEmbeddedChat?.();
    }
    setComposeDraft(res.data);
    return true;
  }, [store]);

  const openDraftFor = React.useCallback(async (kind: 'new' | 'reply' | 'reply_all' | 'forward', sourceMessageId?: string) => {
    if (composeDraftRef.current) {
      store.announce('请先保存或收起当前草稿');
      return;
    }
    if (store.getSnapshot().embeddedChat?.open) {
      store.closeEmbeddedChat?.();
    }
    if (kind === 'new' && !sourceMessageId) {
      // Lazy creation: never persist blank drafts on opening compose via button or 'c' shortcut.
      const sigText = (store.getSnapshot?.().bootstrap?.settings?.signatureText ?? '').trim();
      setComposeDraft({
        draftId: '',
        kind: 'new',
        revision: 0,
        state: 'active',
        from: store.getSnapshot?.().bootstrap?.auth?.email ?? '',
        to: [],
        cc: [],
        bcc: [],
        subject: '',
        text: sigText ? applySignatureToText('', sigText) : '',
        draftDigest: '',
      });
      return;
    }
    if (creatingDraftRef.current) return;
    creatingDraftRef.current = true;
    try {
      const createRes = await store.apiFetch<{ draftId: string; revision: number; draftDigest: string }>('/drafts', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          ...(sourceMessageId ? { sourceMessageId } : {}),
          to: [],
          cc: [],
          bcc: [],
          subject: '',
          text: '',
        }),
      });
      if (!createRes.ok) {
        store.announce('创建草稿失败，请稍后重试');
        return;
      }
      const getRes = await store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(createRes.data.draftId)}`);
      if (getRes.ok) {
        setComposeDraft(getRes.data);
        if (kind === 'new' || sourceMessageId) {
          store.setActiveDraftCount?.(Number(store.getSnapshot().bootstrap?.activeDraftCount ?? 0) + 1);
        }
      } else {
        store.announce('加载新草稿失败，请稍后重试');
      }
    } finally {
      creatingDraftRef.current = false;
    }
  }, [store]);

  const refreshDrafts = React.useCallback(async () => {
    if (!isConnected) {
      setDrafts([]);
      setDraftsError('');
      setLoadingDrafts(false);
      return;
    }
    const seq = ++draftsSeqRef.current;
    setLoadingDrafts(true);
    setDraftsError('');
    const res = await store.apiFetch<{ items: DraftListItem[] }>('/drafts?state=active&limit=50');
    if (seq !== draftsSeqRef.current) return;
    if (res.ok) {
      const items = res.data.items ?? [];
      setDrafts(items);
      setDraftsError('');
      store.setActiveDraftCount?.(items.filter((d) => !d.lockedByJobId).length);
    } else {
      setDraftsError('草稿列表加载失败，请稍后重试');
    }
    setLoadingDrafts(false);
  }, [isConnected, store]);

  const discardDraftFromPanel = React.useCallback(async (draft: DraftListItem) => {
    if (discardingDraftId) return;
    setDiscardingDraftId(draft.draftId);
    try {
      const res = await store.apiFetch(`/drafts/${encodeURIComponent(draft.draftId)}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ expectedRevision: draft.revision }),
      });
      if (res.ok) {
        store.announce('已舍弃草稿');
        await refreshDrafts();
      } else {
        store.announce('舍弃草稿失败，请稍后重试');
      }
    } finally {
      setDiscardingDraftId(null);
    }
  }, [discardingDraftId, refreshDrafts, store]);

  const syncSentFolderSilently = React.useCallback(async (switchToSent = false) => {
    const sentFolder = folders.find((f) => f.role === 'sent');
    if (switchToSent && sentFolder) {
      detailReqIdRef.current += 1;
      activeFolderIdRef.current = sentFolder.id;
      setActiveFolderId(sentFolder.id);
      setSelectedId(null);
      setDetail(null);
      setMessages([]);
      nextCursorRef.current = null;
      setNextCursor(null);
      await loadFolderMessages(sentFolder.id);
    }
    if (!sentFolder || syncingRef.current || !isConnected) return;
    syncingRef.current = true;
    try {
      const res = await store.apiFetch('/sync', {
        method: 'POST',
        body: JSON.stringify({ folderId: sentFolder.id }),
      });
      if (res.ok && activeFolderIdRef.current === sentFolder.id) {
        await loadFolderMessages(sentFolder.id);
      }
    } finally {
      syncingRef.current = false;
    }
  }, [folders, isConnected, loadFolderMessages, store]);

  const showDrafts = React.useCallback(() => {
    setDraftsOpen(true);
    void refreshDrafts();
  }, [refreshDrafts]);

  const changeFolder = React.useCallback((nextId: string) => {
    if (nextId === activeFolderIdRef.current) return;
    detailReqIdRef.current += 1;
    activeFolderIdRef.current = nextId;
    const isSent = foldersRef.current.find((f) => f.id === nextId)?.role === 'sent';
    if (isSent) {
      unreadOnlyRef.current = false;
      triageFilterRef.current = '';
      setUnreadOnly(false);
      setTriageFilter('');
    }
    setActiveFolderId(nextId);
    setSelectedBatchIds([]);
    setMobileView('list');
    setSelectedId(null);
    setDetail(null);
    setMessages([]);
    nextCursorRef.current = null;
    setNextCursor(null);
    void loadFolderMessages(nextId);
  }, [loadFolderMessages]);

  const loadMoreMessages = React.useCallback(async () => {
    if (loadingMoreRef.current || !canBrowseLocal) return;
    const folderId = activeFolderIdRef.current;
    if (!folderId) return;
    const reqId = listReqIdRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const PAGE_STEP = 50;
      const startLen = messagesRef.current.length;
      const firstCursor = nextCursorRef.current ?? String(startLen);
      const firstLocal = await loadFolderMessages(folderId, firstCursor, true, PAGE_STEP);
      if (!firstLocal.ok || reqId !== listReqIdRef.current) return;

      const remaining = PAGE_STEP - firstLocal.count;
      const activeFiltering = queryRef.current.trim() !== ''
        || unreadOnlyRef.current
        || hasAttachmentOnlyRef.current
        || Boolean(priorityFilterRef.current)
        || Boolean(triageFilterRef.current);
      const currentFolder = foldersRef.current.find((f) => f.id === folderId);
      const serverCursor = currentFolder?.syncCursor;

      if (isConnected && remaining > 0 && !activeFiltering && serverCursor && !syncingRef.current) {
        syncingRef.current = true;
        try {
          const syncRes = await store.apiFetch('/sync', {
            method: 'POST',
            body: JSON.stringify({ folderId, cursor: serverCursor }),
          });
          if (syncRes.ok && reqId === listReqIdRef.current) {
            const fRes = await store.apiFetch<{ folders: MailFolder[]; inboxUnreadCount?: number | null }>('/folders');
            if (fRes.ok && reqId === listReqIdRef.current) {
              foldersRef.current = fRes.data.folders;
              setFolders(fRes.data.folders);
              const nextUnread = fRes.data.inboxUnreadCount !== undefined
                ? fRes.data.inboxUnreadCount
                : computeInboxUnreadCount(fRes.data.folders);
              store.setUnreadCount?.(nextUnread);
            }
            const nextOffset = startLen + firstLocal.count;
            await loadFolderMessages(folderId, String(nextOffset), true, remaining);
          } else if (!syncRes.ok) {
            store.announce('加载更多邮件失败，请稍后重试');
          }
        } finally {
          syncingRef.current = false;
        }
      }
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [canBrowseLocal, isConnected, loadFolderMessages, store]);

  const handleTrustImageSender = React.useCallback(async (senderEmail: string) => {
    const clean = senderEmail.trim().toLowerCase();
    if (!clean) return;
    const current = Array.isArray(snap.bootstrap?.settings?.trustedImageSenders)
      ? snap.bootstrap.settings.trustedImageSenders
      : [];
    if (current.some((s) => s.toLowerCase() === clean)) return;
    const res = await store.apiFetch('/settings', {
      method: 'PATCH',
      body: JSON.stringify({ trustedImageSenders: [...current, clean].slice(-200) }),
    });
    if (res.ok) {
      store.announce(`已始终信任 ${clean} 的外部图片`);
      void store.refreshBootstrap();
    } else {
      store.announce('保存信任发件人失败，请稍后重试');
    }
  }, [snap.bootstrap?.settings?.trustedImageSenders, store]);

  React.useEffect(() => {
    if (!filterMenuOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (!filterPopoverRef.current?.contains(event.target as Node)) {
        setFilterMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setFilterMenuOpen(false);
        filterTriggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [filterMenuOpen]);

  const handleCreateTodoFromMessage = React.useCallback(async (msg: MailDetail) => {
    const res = await store.apiFetch('/todos', {
      method: 'POST',
      body: JSON.stringify({
        title: (msg.subject || '跟进邮件事项').slice(0, 180),
        messageId: msg.id,
        priority: msg.priority === 'P0' ? 'high' : msg.priority === 'P1' ? 'normal' : 'low',
        provenance: 'manual',
      }),
    });
    if (res.ok) setSyncVersion((v) => v + 1);
    store.announce(res.ok ? '已转为邮件待办' : '转为待办失败，请稍后重试');
  }, [store]);

  const handleCreateKnowledgeFromMessage = React.useCallback(async (msg: MailDetail) => {
    const res = await store.apiFetch('/knowledge/from-message', {
      method: 'POST',
      body: JSON.stringify({ messageId: msg.id, kind: 'summary' }),
    });
    store.announce(res.ok ? '已生成知识卡片草稿（确认后进入检索）' : '沉淀知识失败，请稍后重试');
  }, [store]);

  const handleSnoozeWithPresetRef = React.useRef<((msg: MailDetail, snoozeUntilIso: string) => Promise<void>) | null>(null);

  const handleHandoffCurrentToChat = React.useCallback(async (
    msg: MailDetail,
    confirmDlp = false,
    intent?: string,
    targetSessionId?: string | null,
  ) => {
    setHandoffBusy(true);
    try {
      const res = await store.apiFetch<{
        prompt: string;
        shortPrompt?: string;
        reference?: { source: string; ref: string; label: string; appearance?: 'session' | 'file' | 'folder'; clipboardText?: string };
      }>(`/messages/${encodeURIComponent(msg.id)}/handoff-draft`, {
        method: 'POST',
        body: JSON.stringify({ confirmDlp, ...(intent ? { intent } : {}) }),
      });
      if (res.ok) {
        setHandoffConfirmState(null);
        const handoffPayload = {
          prompt: res.data.prompt,
          ...(res.data.shortPrompt ? { shortPrompt: res.data.shortPrompt } : {}),
          ...(res.data.reference ? { reference: res.data.reference } : {}),
        };
        const resolvedSid = targetSessionId ?? store.getActiveSessionId?.() ?? null;
        if (msg.spamState === 'clean') {
          store.setLinkedContext?.({
            messageId: msg.id,
            ...(msg.folderId ? { folderId: msg.folderId } : {}),
            subject: msg.subject || '（无主题）',
            spamState: msg.spamState,
            fromEmail: msg.from?.email ?? null,
          }, resolvedSid);
        }
        const embeddedEnabled = store.getSnapshot().bootstrap?.settings?.embeddedChatEnabled !== false;
        const curEmbedded = store.getSnapshot().embeddedChat;
        const canEmbed = Boolean(panelActive && embeddedEnabled && embeddedChatBridge?.isAvailable() && typeof store.handoffToSession === 'function');
        let outcome: 'embedded' | 'session' | 'draft' | 'clipboard' | 'unavailable';
        if (canEmbed && curEmbedded?.open && curEmbedded.sessionId && curEmbedded.status !== 'recovery') {
          store.setEmbeddedChatState?.({
            open: true,
            ...(msg.spamState === 'clean' ? {
              linkedMessageId: msg.id,
              linkedFolderId: msg.folderId ?? null,
              linkedSubject: msg.subject || '（无主题）',
            } : {}),
            pendingPrompt: handoffPayload.prompt,
            pendingShortPrompt: handoffPayload.shortPrompt ?? null,
            pendingReference: handoffPayload.reference ?? null,
            pendingPromptNonce: (curEmbedded.pendingPromptNonce ?? 0) + 1,
            status: 'ready',
            error: null,
          });
          outcome = 'embedded';
        } else {
          outcome = canEmbed
            ? await store.handoffToSession!({
              ...handoffPayload,
              messageId: msg.id,
              ...(msg.folderId ? { folderId: msg.folderId } : {}),
              subject: msg.subject || '（无主题）',
              spamState: msg.spamState,
              guidanceText: '已附带邮件引用并填入提问草稿 · 请确认后发送',
              mode: 'read',
              sessionPolicy: 'append_current',
              source: 'context-menu',
            })
            : await store.handoffToChatDraft?.(handoffPayload) ?? 'unavailable';
        }
        if (outcome === 'draft') {
          store.openChatView?.();
        }
        store.announce(
          outcome === 'embedded'
            ? (store.getSnapshot().embeddedChat?.resumed
              ? '已续聊该邮件关联的小原对话，并填入草稿（不自动发送）'
              : '已在右侧小原对话填入草稿，确认后发送')
            : outcome === 'session'
              ? '已在新对话填入草稿，确认后发送'
              : outcome === 'draft'
                ? '已填入当前对话草稿，确认后发送'
                : outcome === 'clipboard'
                  ? '已复制内容到剪贴板'
                  : '请手动复制内容前往对话',
        );
      } else if (res.code === 'DLP_CONFIRM_REQUIRED') {
        const hitCodes = Array.isArray(res.details?.hitCodes) ? res.details.hitCodes.map(String) : [];
        const findings = Array.isArray(res.details?.confirmFindings)
          ? res.details.confirmFindings.filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
          : [];
        setHandoffConfirmState({
          message: msg,
          hitCodes,
          findings,
          mode: 'current',
          ...(intent ? { intent } : {}),
          sessionId: targetSessionId ?? store.getActiveSessionId?.() ?? null,
        });
      } else if (res.code === 'DLP_BLOCKED') {
        store.announce('邮件命中敏感安全阻断规则，无法发送给小原分析');
      } else {
        store.announce('安全检查不可用或交接失败，请稍后重试');
      }
    } finally {
      setHandoffBusy(false);
    }
  }, [store]);

  const handleContextMenuAction = React.useCallback(async (actionId: MailMessageMenuActionId, item: MailListItem) => {
    if (!isConnected) {
      store.announce('当前为本机只读模式，重新验证邮箱后可操作');
      return;
    }
    if (actionId === 'toggle_read') {
      await toggleReadState(item.id, !item.isRead, false);
      return;
    }
    const fetchMessageDetail = async (): Promise<MailDetail | null> => {
      if (detail?.id === item.id) return detail;
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(item.id)}`);
      if (!res.ok) {
        store.announce('加载邮件详情失败，请稍后重试');
        return null;
      }
      return res.data;
    };
    const msg = await fetchMessageDetail();
    if (!msg) return;
    if (actionId === 'toggle_done') {
      if (item.triageState !== 'done' && item.spamState === 'clean') {
        try {
          const tdRes = await store.apiFetch<{ items?: LinkedTodoItem[] }>(
            `/todos?status=open&messageId=${encodeURIComponent(msg.id)}`,
          );
          const openLinked = tdRes.ok && Array.isArray(tdRes.data?.items)
            ? tdRes.data.items.filter((t) => t.messageId === msg.id && t.status === 'open')
            : [];
          if (openLinked.length > 0) {
            await openMessage(msg.id);
            setLinkedOpenTodos(openLinked);
            setLinkedDialogRequest({ messageId: msg.id, nonce: Date.now() });
            store.announce('该邮件有关联待办，请在阅读器中确认是否一并完成');
            return;
          }
        } catch {
          // Fall through to standard triage update when todos query fails.
        }
      }
      await handleUpdateTriage(msg, item.triageState === 'done' ? 'open' : 'done');
      return;
    }
    if (actionId === 'snooze') {
      await handleUpdateTriage(msg, 'snoozed');
      return;
    }
    if (actionId === 'snooze_2h' || actionId === 'snooze_tomorrow9' || actionId === 'snooze_nextmon9') {
      const nowMs = Date.now();
      const cstMs = 8 * 3_600_000;
      const cst = new Date(nowMs + cstMs);
      const y = cst.getUTCFullYear();
      const m = cst.getUTCMonth();
      const d = cst.getUTCDate();
      const dow = cst.getUTCDay();
      const toUtcIso = (year: number, month: number, day: number, hour: number) =>
        new Date(Date.UTC(year, month, day, hour, 0) - cstMs).toISOString();
      const targetIso = actionId === 'snooze_2h'
        ? new Date(nowMs + 2 * 3_600_000).toISOString()
        : actionId === 'snooze_tomorrow9'
          ? toUtcIso(y, m, d + 1, 9)
          : toUtcIso(y, m, d + (dow === 0 ? 1 : 8 - dow), 9);
      await handleSnoozeWithPresetRef.current?.(msg, targetIso);
      return;
    }
    if (actionId === 'archive') {
      await handleUpdateTriage(msg, item.triageState === 'archived' ? 'open' : 'archived');
      return;
    }
    if (msg.spamState === 'spam' || msg.spamState === 'unknown') {
      store.announce('垃圾或未判级邮件不支持此操作');
      return;
    }
    if (actionId === 'create_todo') {
      await handleCreateTodoFromMessage(msg);
      return;
    }
    if (actionId === 'create_knowledge') {
      await handleCreateKnowledgeFromMessage(msg);
      return;
    }
    if (actionId === 'handoff_new') {
      await handleHandoffToChat(msg, false, true);
      return;
    }
    if (actionId === 'handoff_current' || actionId === 'extract_todos') {
      const intent = actionId === 'extract_todos'
        ? '请从这封邮件中提取可执行待办事项、责任人与截止日期。'
        : undefined;
      await handleHandoffCurrentToChat(msg, false, intent, store.getActiveSessionId?.() ?? null);
    }
  }, [detail, handleCreateKnowledgeFromMessage, handleCreateTodoFromMessage, handleHandoffCurrentToChat, handleHandoffToChat, handleUpdateTriage, isConnected, openMessage, store, toggleReadState]);

  React.useEffect(() => {
    const dispatch: MailContextMenuDispatch = (actionId, item) => {
      void handleContextMenuAction(actionId, item);
    };
    return store.registerContextMenuDispatcher?.(dispatch);
  }, [handleContextMenuAction, store]);

  React.useEffect(() => {
    if (!canBrowseLocal || !detail?.id || detail.spamState !== 'clean') {
      setBriefingInsight(null);
      setEntityShelf({ entities: [], truncated: false, senderDomain: null, peers: { dop: false, gitee: false } });
      return undefined;
    }
    let cancelled = false;
    const msgId = detail.id;
    void (async () => {
      const [insightRes, entRes] = await Promise.all([
        store.apiFetch<MailBriefingInsight>(`/messages/${encodeURIComponent(msgId)}/briefing-insight`),
        store.apiFetch<{
          entities: MailSafeEntity[];
          truncated: boolean;
          senderDomain: MailSenderDomainScope | null;
          peers: { dop: boolean; gitee: boolean };
        }>(`/messages/${encodeURIComponent(msgId)}/entities`),
      ]);
      if (cancelled) return;
      setBriefingInsight(insightRes.ok ? insightRes.data : null);
      setEntityShelf(entRes.ok ? entRes.data : { entities: [], truncated: false, senderDomain: null, peers: { dop: false, gitee: false } });
    })();
    return () => {
      cancelled = true;
    };
  }, [canBrowseLocal, detail?.id, detail?.spamState, store]);

  React.useEffect(() => {
    if (!isConnected || !detail?.id || detail.spamState !== 'clean') {
      setLinkedOpenTodos([]);
      return undefined;
    }
    let cancelled = false;
    const msgId = detail.id;
    void (async () => {
      try {
        const res = await store.apiFetch<{ items?: LinkedTodoItem[] }>(
          `/todos?status=open&messageId=${encodeURIComponent(msgId)}`,
        );
        if (cancelled) return;
        const items = res.ok && Array.isArray(res.data?.items) ? res.data.items : [];
        setLinkedOpenTodos(items.filter((item) => item.messageId === msgId && item.status === 'open'));
      } catch {
        if (!cancelled) setLinkedOpenTodos([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isConnected, detail?.id, detail?.spamState, store, syncVersion]);

  React.useEffect(() => {
    if (!isConnected || !detail?.id || detail.spamState !== 'clean' || typeof store.getMessageSessionLink !== 'function') {
      setHasLinkedSession(false);
      return undefined;
    }
    let cancelled = false;
    const msgId = detail.id;
    void store.getMessageSessionLink(msgId)
      .then((link) => {
        if (!cancelled) setHasLinkedSession(Boolean(link?.sessionId));
      })
      .catch(() => {
        if (!cancelled) setHasLinkedSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isConnected, detail?.id, detail?.spamState, snap.embeddedChat?.sessionId, store]);

  const handleConfirmLinkedTodos = React.useCallback(async (
    msg: MailDetail,
    selectedTodos: LinkedTodoItem[],
    markMailDone: boolean,
  ): Promise<boolean> => {
    let doneCount = 0;
    let failCount = 0;
    const completedIds = new Set<string>();
    for (const todo of selectedTodos) {
      try {
        const res = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ expectedVersion: todo.version, status: 'done' }),
        });
        if (res.ok) {
          doneCount += 1;
          completedIds.add(todo.id);
        } else {
          failCount += 1;
        }
      } catch {
        failCount += 1;
      }
    }
    if (completedIds.size > 0) {
      setLinkedOpenTodos((prev) => prev.filter((item) => !completedIds.has(item.id)));
      setSyncVersion((v) => v + 1);
    }
    if (markMailDone && msg.triageState !== 'done') {
      await handleUpdateTriage(msg, 'done');
    }
    if (failCount > 0) {
      store.announce(`已完成 ${doneCount} 项待办，${failCount} 项更新失败，请刷新重试`);
      return false;
    }
    store.announce(markMailDone ? `已完成 ${doneCount} 项关联待办并标为已处理` : `已完成 ${doneCount} 项关联待办`);
    return true;
  }, [handleUpdateTriage, store]);

  const createAutoTrackedCommitment = React.useCallback(async (jobId: string) => {
    const entry = pendingTrackReceiptsRef.current.get(jobId);
    if (!entry) return;
    pendingTrackReceiptsRef.current.delete(jobId);
    const followUp = new Date();
    let workdaysAdded = 0;
    while (workdaysAdded < 2) {
      followUp.setUTCDate(followUp.getUTCDate() + 1);
      const day = followUp.getUTCDay();
      if (day !== 0 && day !== 6) workdaysAdded += 1;
    }
    try {
      const res = await store.apiFetch('/commitments', {
        method: 'POST',
        body: JSON.stringify({
          title: entry.title,
          recipients: entry.recipients,
          nextFollowUpAt: followUp.toISOString(),
        }),
      });
      if (res.ok) {
        setSyncVersion((v) => v + 1);
        store.announce('已自动开启外发回执追踪（可在今日聚焦 → 等待中查看）');
      } else {
        store.announce('自动创建回执追踪失败，可在已发送邮件中手动开启');
      }
    } catch {
      store.announce('自动创建回执追踪失败，可在已发送邮件中手动开启');
    }
  }, [store]);

  const nonTerminalJobIds = jobs
    .filter((j) => NON_TERMINAL_JOB_STATES.has(j.state))
    .map((j) => j.id)
    .join(',');
  const prevJobStateByIdRef = React.useRef<Map<string, SendJobSnapshot['state']>>(new Map());
  React.useEffect(() => {
    const prevMap = prevJobStateByIdRef.current;
    for (const job of jobs) {
      prevMap.set(job.id, job.state);
    }
  }, [jobs]);

  React.useEffect(() => {
    if (!nonTerminalJobIds || isLocalReadOnly || !snap.globalToastMounted || reconcileDrawerOpen) return undefined;
    let disposed = false;
    let polling = false;
    const poll = async () => {
      if (disposed || polling || document.hidden) return;
      polling = true;
      try {
        const targets = jobsRef.current.filter((j) => NON_TERMINAL_JOB_STATES.has(j.state)).slice(0, 3);
        for (const job of targets) {
          if (disposed) break;
          const res = await store.apiFetch<SendJobSnapshot>(`/send-jobs/${encodeURIComponent(job.id)}`);
          if (!disposed && res.ok && (
            res.data.state !== job.state
            || res.data.cancelBefore !== job.cancelBefore
            || (res.data.errorCode ?? null) !== (job.errorCode ?? null)
            || (res.data.subject ?? '') !== (job.subject ?? '')
          )) {
            const nextJob = { ...job, ...res.data };
            const prevState = prevJobStateByIdRef.current.get(job.id) ?? job.state;
            prevJobStateByIdRef.current.set(job.id, nextJob.state);
            if (NON_TERMINAL_JOB_STATES.has(nextJob.state)) {
              sessionJobIdsRef.current.add(nextJob.id);
            }
            if (nextJob.state === 'cancelled' || nextJob.state === 'expired_unsent') {
              pendingTrackReceiptsRef.current.delete(nextJob.id);
            }
            setJobs((prev) => prev.map((j) => (j.id === nextJob.id ? nextJob : j)));
            if (NON_TERMINAL_JOB_STATES.has(prevState) && nextJob.state === 'sent') {
              void createAutoTrackedCommitment(nextJob.id);
              setSyncVersion((v) => v + 1);
              void syncSentFolderSilently(false);
              void store.refreshBootstrap();
            } else if (NON_TERMINAL_JOB_STATES.has(prevState) && !NON_TERMINAL_JOB_STATES.has(nextJob.state)) {
              void store.refreshBootstrap();
            }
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
  }, [createAutoTrackedCommitment, isLocalReadOnly, nonTerminalJobIds, reconcileDrawerOpen, snap.globalToastMounted, store, syncSentFolderSilently]);

  const handleLookupEntity = React.useCallback(async (entity: MailSafeEntity): Promise<Record<string, unknown> | null> => {
    if (!detail?.id) return null;
    if (entity.kind === 'dop_req') {
      const res = await store.apiFetch<Record<string, unknown>>('/entities/dop/lookup', {
        method: 'POST',
        body: JSON.stringify({ messageId: detail.id, reqId: entity.value }),
      });
      return res.ok ? res.data : null;
    }
    const res = await store.apiFetch<Record<string, unknown>>('/entities/gitee/lookup', {
      method: 'POST',
      body: JSON.stringify({ messageId: detail.id, repo: entity.repo, number: entity.number, kind: 'auto' }),
    });
    return res.ok ? res.data : null;
  }, [detail?.id, store]);

  const handleInsertEntityFactDraft = React.useCallback(async (msg: MailDetail, factText: string): Promise<boolean> => {
    if (composeDraftRef.current) {
      store.announce('请先保存或收起当前草稿');
      return false;
    }
    if (creatingDraftRef.current) return false;
    creatingDraftRef.current = true;
    try {
      const createRes = await store.apiFetch<{ draftId: string }>('/drafts', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'reply',
          sourceMessageId: msg.id,
          to: [],
          cc: [],
          bcc: [],
          subject: '',
          text: `${factText}\n\n`,
        }),
      });
      if (!createRes.ok) {
        store.announce('创建回复草稿失败，请稍后重试');
        return false;
      }
      const opened = await openDraftById(createRes.data.draftId);
      if (opened) {
        store.setActiveDraftCount?.(Number(store.getSnapshot().bootstrap?.activeDraftCount ?? 0) + 1);
      }
      return opened;
    } catch {
      store.announce('创建回复草稿失败，请稍后重试');
      return false;
    } finally {
      creatingDraftRef.current = false;
    }
  }, [openDraftById, store]);

  const handleCreateCommitmentFromMessage = React.useCallback(async (msg: MailDetail) => {
    const res = await store.apiFetch('/commitments', {
      method: 'POST',
      body: JSON.stringify({
        sourceMessageId: msg.id,
        title: (msg.subject || '外发派单回执追踪').slice(0, 180),
      }),
    });
    if (res.ok) {
      store.announce('已加入外发派单追踪（可在今日聚焦 → 等待中查看）');
    } else {
      store.announce('创建回执追踪失败，请确认邮件为正常已发邮件');
    }
  }, [store]);

  const loadMoreUnreadMessages = React.useCallback(async () => {
    if (loadingMoreRef.current || !isConnected) return;
    const folderId = activeFolderIdRef.current;
    const currentFolder = foldersRef.current.find((f) => f.id === folderId);
    if (!folderId) return;
    if (nextCursorRef.current) {
      await loadMoreMessages();
      return;
    }
    if (!currentFolder?.syncCursor || syncingRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    syncingRef.current = true;
    try {
      const syncRes = await store.apiFetch('/sync', {
        method: 'POST',
        body: JSON.stringify({ folderId, cursor: currentFolder.syncCursor }),
      });
      if (syncRes.ok) {
        const fRes = await store.apiFetch<{ folders: MailFolder[]; inboxUnreadCount?: number | null }>('/folders');
        if (fRes.ok) {
          foldersRef.current = fRes.data.folders;
          setFolders(fRes.data.folders);
          const nextUnread = fRes.data.inboxUnreadCount !== undefined
            ? fRes.data.inboxUnreadCount
            : computeInboxUnreadCount(fRes.data.folders);
          store.setUnreadCount?.(nextUnread);
        }
        await loadFolderMessages(folderId, null, false, Math.min(100, Math.max(50, messagesRef.current.length + 50)));
      } else {
        store.announce('拉取更多未读邮件失败，请稍后重试');
      }
    } finally {
      syncingRef.current = false;
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [isConnected, loadFolderMessages, loadMoreMessages, store]);

  const handleSnoozeWithPreset = React.useCallback(async (msg: MailDetail, snoozeUntilIso: string) => {
    setTriageBusy(true);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(msg.id)}/triage`, {
        method: 'PATCH',
        body: JSON.stringify({ state: 'snoozed', snoozeUntil: snoozeUntilIso }),
      });
      if (res.ok) {
        const shouldRemoveSnoozed = Boolean(triageFilterRef.current && triageFilterRef.current !== 'snoozed');
        setDetail((prev) => (prev && prev.id === msg.id ? { ...prev, triageState: 'snoozed', snoozeUntil: snoozeUntilIso } : prev));
        store.notifyResourceInvalidated?.({ kind: 'message', messageId: msg.id });
        setMessages((prev) => {
          if (!shouldRemoveSnoozed) {
            return prev.map((m) => (m.id === msg.id ? { ...m, triageState: 'snoozed' } : m));
          }
          const filtered = prev.filter((m) => m.id !== msg.id);
          if (filtered.length < prev.length) {
            setMatchedTotal((mt) => (mt !== null ? Math.max(filtered.length, mt - 1) : mt));
            if (nextCursorRef.current !== null && /^\d+$/u.test(nextCursorRef.current)) {
              const adjusted = String(Math.max(0, Number(nextCursorRef.current) - 1));
              nextCursorRef.current = adjusted;
              setNextCursor(adjusted);
            }
          }
          return filtered;
        });
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        setUndoState({ messageId: msg.id, label: '已延后提醒', targetState: 'snoozed', removedFromList: shouldRemoveSnoozed });
        if (shouldRemoveSnoozed) {
          setSelectedBatchIds((prev) => prev.filter((id) => id !== msg.id));
        }
        undoTimerRef.current = setTimeout(() => setUndoState(null), 15_000);
        if (store.showToast) {
          store.showToast({
            kind: 'undo',
            message: '已延后提醒',
            actionLabel: '撤销（15s）',
            expiresAt: Date.now() + 15_000,
            onAction: () => void handleUndoTriage({ id: msg.id } as MailDetail),
          });
        } else {
          store.announce('已延后提醒（15 秒内可撤销，也可在阅读区取消延后）');
        }
      } else {
        store.announce('延后提醒失败，请稍后重试');
      }
    } finally {
      setTriageBusy(false);
    }
  }, [store]);
  handleSnoozeWithPresetRef.current = handleSnoozeWithPreset;

  // Panel-scoped keyboard shortcuts (040A §5.2 & 040D §5: never hijack host Cmd/Ctrl+K).
  // One-shot navigation consumer from capsule / quick overlay / chat cards.
  React.useEffect(() => {
    if (!canBrowseLocal || !snap.pendingNavigation) return;
    const nav = store.consumeNavigation?.() ?? null;
    if (!nav) return;
    if (!isConnected) {
      if (nav.openGlobalSearch) {
        setGlobalSearchOpen(true);
      } else if (nav.messageId && !nav.composeReplyMessageId && !nav.openComposeNew && !nav.openDrafts && !nav.draftId && !nav.openBriefing && (!nav.view || nav.view === 'mail')) {
        openMessageFromOtherView(nav.folderId ?? '', nav.messageId);
      } else {
        store.announce('当前为本机只读模式，重新验证邮箱后可使用该功能');
      }
      return;
    }
    if (nav.view) setActiveTab(nav.view);
    if (nav.todoId) setFocusTodoId(nav.todoId);
    if (nav.cardId) setFocusCardId(nav.cardId);
    if (nav.todaySubTab) {
      setTodaySubTab(nav.todaySubTab);
      setTodaySubTabNonce((n) => n + 1);
    }
    if (nav.openBriefing) openBriefingDrawer('briefing');
    if (nav.openGlobalSearch) {
      setGlobalSearchOpen(true);
      return;
    }
    if (nav.openComposeNew) {
      setActiveTab('mail');
      void openDraftFor('new');
      return;
    }
    if (nav.openDrafts) {
      setActiveTab('mail');
      showDrafts();
      return;
    }
    if (nav.openReconcile) {
      setActiveTab('mail');
      setReconcileDrawerOpen(true);
      return;
    }
    if (nav.composeReplyMessageId) {
      setActiveTab('mail');
      void openDraftFor('reply', nav.composeReplyMessageId);
      return;
    }
    if (nav.draftId) {
      setActiveTab('mail');
      void openDraftById(nav.draftId);
      return;
    }
    if (nav.messageId) {
      openMessageFromOtherView(nav.folderId ?? '', nav.messageId);
    }
  }, [canBrowseLocal, isConnected, openDraftById, openDraftFor, openMessageFromOtherView, showDrafts, snap.pendingNavigation, store]);

  React.useEffect(() => {
    setLightboxState(null);
    setRecallOpen(false);
  }, [detail?.id]);

  // Independent global-search shortcut (⇧⌘F / Opt+⇧⌘F) so it works in readOnly and toggles closed cleanly.
  React.useEffect(() => {
    if (!panelActive || !canBrowseLocal) return undefined;
    const onSearchKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'f') {
        const isWebAvoid = typeof navigator !== 'undefined' && !/electron/iu.test(String(navigator.userAgent ?? ''));
        if (isWebAvoid && !event.altKey) return;
        event.preventDefault();
        setGlobalSearchOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onSearchKey);
    return () => window.removeEventListener('keydown', onSearchKey);
  }, [canBrowseLocal, panelActive]);

  React.useEffect(() => {
    if (
      !panelActive
      || !canBrowseLocal
      || composeDraft
      || draftsOpen
      || briefingOpen
      || globalSearchOpen
      || Boolean(handoffConfirmState)
      || Boolean(lightboxState)
      || recallOpen
      || filterMenuOpen
    ) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      if (typeof document !== 'undefined' && typeof document.querySelector === 'function' && document.querySelector('[role="dialog"][aria-modal="true"]')) {
        return;
      }
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const isEditable = tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(target?.isContentEditable);
      if (
        (event.metaKey || event.ctrlKey)
        && !event.shiftKey
        && !event.altKey
        && event.key.toLowerCase() === 'a'
        && effectiveTab === 'mail'
        && isConnected
        && messages.length > 0
        && !shortcutsOpen
        && !isEditable
        && typeof target?.closest === 'function'
        && Boolean(target.closest('.fmail-list-col'))
      ) {
        event.preventDefault();
        handleSelectAllPage();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditable) return;

      if (event.key === '?') {
        event.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }
      if (shortcutsOpen) return;

      if (event.key === '/') {
        event.preventDefault();
        if (effectiveTab === 'mail' && searchInputRef.current) {
          searchInputRef.current.focus();
        } else {
          setGlobalSearchOpen(true);
        }
        return;
      }

      const key = event.key.toLowerCase();
      if (key === 'c' && isConnected) {
        event.preventDefault();
        void openDraftFor('new');
        return;
      }
      // List/reader single-key navigation and mutations only apply inside the mail tab.
      if (effectiveTab !== 'mail') return;
      const inListOrBody = !target
        || (typeof document !== 'undefined' && target === document.body)
        || (typeof target.closest === 'function' && Boolean(target.closest('.fmail-list-col')));
      if ((key === 'j' || (key === 'arrowdown' && inListOrBody)) && messages.length > 0) {
        event.preventDefault();
        const idx = messages.findIndex((m) => m.id === selectedId);
        const next = messages[Math.min(messages.length - 1, idx + 1)];
        if (next) void openMessage(next.id);
      } else if ((key === 'k' || (key === 'arrowup' && inListOrBody)) && messages.length > 0) {
        event.preventDefault();
        const idx = messages.findIndex((m) => m.id === selectedId);
        const next = messages[Math.max(0, (idx < 0 ? 1 : idx) - 1)];
        if (next) void openMessage(next.id);
      } else if (key === 'u' && isConnected && detail && supportsReadState) {
        event.preventDefault();
        void toggleReadState(detail.id, !detail.isRead, false);
      } else if (key === 'r' && isConnected && detail && detail.spamState !== 'spam') {
        event.preventDefault();
        void openDraftFor('reply', detail.id);
      } else if (key === 'a' && isConnected && detail && detail.spamState !== 'spam') {
        event.preventDefault();
        void openDraftFor('reply_all', detail.id);
      } else if (key === 'f' && isConnected && detail && detail.spamState !== 'spam') {
        event.preventDefault();
        void openDraftFor('forward', detail.id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    briefingOpen,
    canBrowseLocal,
    composeDraft,
    detail,
    draftsOpen,
    effectiveTab,
    filterMenuOpen,
    globalSearchOpen,
    handleSelectAllPage,
    handoffConfirmState,
    isConnected,
    lightboxState,
    messages,
    openDraftFor,
    openMessage,
    panelActive,
    recallOpen,
    selectedId,
    shortcutsOpen,
    supportsReadState,
    toggleReadState,
  ]);

  // Local skeleton before first GET /bootstrap returns (never flashes login screen).
  if (!snap.initialized) {
    return (
      <ConnectCard
        initialized={false}
        auth={null}
        iamDenied={false}
        offline={false}
        headingRef={headingRef}
        loginButtonRef={loginButtonRef}
        onStartAuth={() => store.startAuth()}
        onCancelAuth={() => void store.cancelAuth()}
        onRefresh={() => void store.refreshBootstrap()}
      />
    );
  }

  // Non-connected view (first login, authorizing, unavailable, IAM denied).
  // Keep the workspace mounted whenever a local draft is open so a re-auth /
  // authorizing transition can never discard unsaved text.
  const keepWorkspaceForDraft = Boolean(composeDraft) && !draftMustWipe;
  if (!canBrowseLocal && !keepWorkspaceForDraft) {
    return (
      <ConnectCard
        initialized
        auth={auth}
        iamDenied={snap.iamDenied}
        offline={snap.offline}
        headingRef={headingRef}
        loginButtonRef={loginButtonRef}
        onStartAuth={() => store.startAuth()}
        onCancelAuth={() => void store.cancelAuth()}
        onRefresh={() => void store.refreshBootstrap()}
      />
    );
  }

  const authCopy = authCopyFor(auth, snap.iamDenied);
  const showLegacyConflict = snap.bootstrap?.legacyConflict?.detected === true && !legacyBannerDismissed;
  const offlineReadOnlyMode = !isConnected && isLocalReadOnly && isReachabilityOffline;
  const banners: BannerItem[] = [];
  if (!isConnected) {
    const bannerMessage = isLocalReadOnly
      ? (
        <span data-testid="fmail-local-readonly-banner">
          {auth?.state === 'authorizing'
            ? '已打开登录窗口，请在官方页面完成验证（验证期间可继续只读浏览本机邮件）。'
            : offlineReadOnlyMode
              ? '当前无法连接企业邮箱服务，已进入本机只读模式（可查阅已缓存邮件与附件）。'
              : isExpired
                ? '邮箱连接已过期，当前处于本机只读模式（可查阅已缓存邮件与附件），重新验证后恢复同步与收发。'
                : `${authCopy.text} 当前处于本机只读模式，可查阅已缓存邮件与附件。`}
        </span>
      )
      : authCopy.text;
    banners.push({
      id: 'auth-status',
      level: 'p1',
      message: bannerMessage,
      action: auth?.state === 'authorizing' ? (
        <button type="button" className="fmail-btn" onClick={() => void store.cancelAuth()}>
          取消
        </button>
      ) : offlineReadOnlyMode ? (
        <button type="button" className="fmail-btn" onClick={() => void store.refreshBootstrap()}>
          重新检测连接
        </button>
      ) : authCopy.mode === 'start' && authCopy.actionLabel ? (
        <button type="button" className="fmail-btn" data-variant="primary" onClick={() => void store.startAuth()}>
          {authCopy.actionLabel}
        </button>
      ) : authCopy.mode === 'refresh' && authCopy.actionLabel ? (
        <button type="button" className="fmail-btn" onClick={() => void store.refreshBootstrap()}>
          {authCopy.actionLabel}
        </button>
      ) : undefined,
    });
  }
  const unverifiedJobs = jobs.filter((j) => j.state === 'sent_unknown' || j.state === 'failed_known');
  const activeUnverifiedRecalls = unverifiedRecalls.filter((r) => r.state === 'recall_unverified');
  const totalReconcileCount = unverifiedJobs.length + activeUnverifiedRecalls.length;
  const reconcileSig = [
    ...unverifiedJobs.map((j) => `j:${j.id}:${j.state}`),
    ...activeUnverifiedRecalls.map((r) => `r:${r.id}`),
  ].sort().join('|');
  const reconcileBannerId = `send-reconcile:${reconcileSig}`;
  if (snap.offline && !banners.some((b) => b.id === 'auth-status' && offlineReadOnlyMode)) {
    banners.push({
      id: 'offline',
      level: 'p3',
      message: '当前网络不可用，正在保留当前编辑内容并自动重连。',
    });
  }
  if (totalReconcileCount > 0 && !dismissedBannerIds.has(reconcileBannerId)) {
    const hasUnknown = unverifiedJobs.some((j) => j.state === 'sent_unknown');
    const bannerMessage = activeUnverifiedRecalls.length > 0 && unverifiedJobs.length === 0
      ? `最近撤回结果待核验（${activeUnverifiedRecalls.length} 封），已暂停自动重试。`
      : hasUnknown || activeUnverifiedRecalls.length > 0
        ? `投递或撤回结果待核验（${totalReconcileCount} 项），已暂停自动重试。`
        : `最近投递存在失败记录（${unverifiedJobs.length} 封），请人工核对处置。`;
    banners.push({
      id: reconcileBannerId,
      level: 'p2',
      message: bannerMessage,
      action: (
        <button
          type="button"
          className="fmail-btn fmail-btn-compact"
          onClick={() => setReconcileDrawerOpen((prev) => !prev)}
        >
          {reconcileDrawerOpen ? '收起对账' : '打开对账台'}
        </button>
      ),
      dismissible: true,
    });
  }
  if (showLegacyConflict && !dismissedBannerIds.has('legacy-conflict')) {
    banners.push({
      id: 'legacy-conflict',
      level: 'p4',
      message: (
        <span data-testid="fmail-legacy-conflict-banner">
          检测到旧版外部邮件扩展仍在运行，建议在插件管理中停用旧版以启用原生对话快捷入口。
        </span>
      ),
      action: (
        <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => void store.refreshBootstrap()}>
          重新检测
        </button>
      ),
      dismissible: true,
    });
  }
  const visibleBanners = banners.filter((b) => !dismissedBannerIds.has(b.id));
  const showInlineJobs = !snap.globalToastMounted || reconcileDrawerOpen;

  const todayAlertCount = (snap.priorityUnreadCount ?? 0) + (snap.outstandingCommitmentsCount ?? 0);
  return (
    <div className="fmail-root" data-fui-scope="">
      {!snap.globalToastMounted ? (
        <InlineToast
          message={snap.toastItem?.message || snap.statusMessage}
          kind={snap.toastItem?.kind}
          expiresAt={snap.toastItem?.expiresAt ?? undefined}
          actionLabel={snap.toastItem?.actionLabel}
          onAction={snap.toastItem?.onAction
            ? () => {
              const fn = snap.toastItem?.onAction;
              store.showToast?.(null);
              store.announce('');
              fn?.();
            }
            : undefined}
        />
      ) : null}

      <header className="fmail-topbar">
        <div className="fmail-topbar-left">
          <div className="fmail-title-brand" data-compact-sr={canBrowseLocal ? 'true' : undefined}>
            <span className="fmail-brand-mark" aria-hidden="true">
              <IconMail size={14} />
              <span
                className="fmail-brand-status-dot"
                data-tone={isConnected ? 'ok' : isLocalReadOnly ? 'idle' : 'warn'}
                aria-hidden="true"
              />
            </span>
            <h1 className="fmail-title" ref={headingRef} tabIndex={-1}>小原邮件</h1>
          </div>
          {canBrowseLocal ? (
            <nav ref={workspaceTabIndicator.containerRef} className="fmail-workspace-tabs" aria-label="工作台视图切换">
              {workspaceTabIndicator.indicator}
              {([
                ['mail', '收发箱', IconInbox, 0],
                ['today', '今日聚焦', IconSunFocus, todayAlertCount],
                ['todos', '待办', IconCheckCircle, 0],
                ['knowledge', '知识与规则', IconBookRules, 0],
              ] as const).map(([key, label, NavIcon, badgeCount]) => (
                <button
                  key={key}
                  type="button"
                  className="fmail-workspace-tab"
                  disabled={!isConnected && key !== 'mail'}
                  title={!isConnected && key !== 'mail' ? '重新验证邮箱后可用' : undefined}
                  aria-current={effectiveTab === key ? 'page' : undefined}
                  data-active={effectiveTab === key ? 'true' : 'false'}
                  onClick={() => setActiveTab(key)}
                >
                  <NavIcon size={13} />
                  <span>{label}</span>
                  {badgeCount > 0 ? (
                    <span className="fmail-workspace-tab-badge" aria-label={`${badgeCount} 项需关注`}>
                      {badgeCount > 99 ? '99+' : badgeCount}
                    </span>
                  ) : null}
                </button>
              ))}
            </nav>
          ) : null}
        </div>
        <div className="fmail-topbar-spacer" aria-hidden="true" />
        <div className="fmail-topbar-right">
          {lastSyncedLabel ? (
            <span className="fmail-sync-clock" aria-live="polite">
              <span className="fmail-sync-dot" data-tone={isConnected ? 'ok' : 'idle'} aria-hidden="true" />
              <span>{isConnected ? '已同步' : '本地只读'} · {lastSyncedLabel}</span>
            </span>
          ) : null}
          {totalReconcileCount > 0 ? (
            <button
              type="button"
              className="fmail-btn fmail-btn-toolbar"
              data-variant="danger"
              aria-label={`待核验 ${totalReconcileCount} 项`}
              title="查看并核对投递或撤回状态"
              onClick={() => setReconcileDrawerOpen((prev) => !prev)}
            >
              <span>待核验 {totalReconcileCount} 项</span>
            </button>
          ) : null}
          {isConnected ? (
            <button
              type="button"
              className="fmail-btn fmail-btn-toolbar"
              aria-label="晨报与规划"
              title="晨报重点与规划今天"
              onClick={() => openBriefingDrawer('briefing')}
            >
              <IconBriefing size={14} />
              <span className="fmail-topbar-secondary-label">晨报 · 规划</span>
            </button>
          ) : null}
          {canBrowseLocal ? (
            <button
              type="button"
              className="fmail-btn fmail-btn-toolbar fmail-topbar-search-btn"
              aria-label="全局检索"
              title="全局检索（⇧⌘F / Ctrl+Shift+F）"
              onClick={() => setGlobalSearchOpen(true)}
            >
              <IconSearch size={13} />
              <span>全局检索</span>
              <kbd className="fmail-topbar-kbd" aria-hidden="true">⇧⌘F</kbd>
            </button>
          ) : null}
          <button
            type="button"
            className="fmail-btn fmail-btn-toolbar"
            aria-label={activeDraftCount > 0 ? `本地草稿（${activeDraftCount} 份待编辑）` : '本地草稿'}
            title="本地草稿（独立于企业邮箱服务器草稿箱）"
            disabled={!isConnected}
            onClick={showDrafts}
          >
            <IconDrafts size={14} />
            <span className="fmail-topbar-secondary-label">草稿</span>
            {activeDraftCount > 0 ? (
              <CountText scope="total" value={activeDraftCount} className="fmail-btn-count" ariaLabel={`${activeDraftCount} 份待编辑`} />
            ) : null}
          </button>
          <button
            type="button"
            className="fmail-btn"
            data-variant="brand"
            disabled={!isConnected || Boolean(composeDraft)}
            onClick={() => void openDraftFor('new')}
          >
            <IconCompose size={13} />
            <span>写邮件</span>
          </button>
          <span className="fmail-toolbar-divider" aria-hidden="true" />
          {canBrowseLocal ? (
            <button
              type="button"
              className="fmail-btn fmail-btn-toolbar fmail-topbar-ai-btn"
              data-active={snap.embeddedChat?.open ? 'true' : 'false'}
              aria-pressed={Boolean(snap.embeddedChat?.open)}
              aria-label={snap.embeddedChat?.open ? '收起小原对话' : '展开小原对话'}
              title={!isConnected ? '重新验证邮箱后可使用小原对话' : (snap.embeddedChat?.open ? '收起小原对话' : '展开小原对话')}
              disabled={!isConnected}
              data-testid="fmail-topbar-embedded-chat-btn"
              onClick={() => {
                const cur = store.getSnapshot().embeddedChat;
                if (cur?.open) {
                  store.closeEmbeddedChat?.();
                  return;
                }
                if (composeDraftRef.current && typeof window !== 'undefined' && window.innerWidth < 1440) {
                  store.announce('请先保存或收起当前草稿，再展开小原对话');
                  return;
                }
                if (cur?.sessionId && cur?.workspaceId && cur?.status !== 'recovery') {
                  if (typeof window !== 'undefined' && window.innerWidth < 1440 && briefingOpen) setBriefingOpen(false);
                  store.setEmbeddedChatOpen?.(true);
                  return;
                }
                if (typeof window !== 'undefined' && window.innerWidth < 1440 && briefingOpen) setBriefingOpen(false);
                void (async () => {
                  const ws = await store.ensureMailWorkspace?.();
                  if (!ws || ws.status === 'deleted_by_user') {
                    store.setEmbeddedChatState?.({
                      open: true,
                      status: ws?.status === 'deleted_by_user' ? 'recovery' : 'unavailable',
                      sessionId: null,
                      workspaceId: null,
                      workspaceTitle: ws?.title || '小原邮件工作区',
                      error: null,
                    });
                    return;
                  }
                  if (ws.status === 'ready' && ws.workspaceId && embeddedChatBridge?.isAvailable()) {
                    store.setEmbeddedChatState?.({
                      open: true,
                      status: 'loading',
                      workspaceId: ws.workspaceId,
                      workspaceTitle: ws.title,
                      error: null,
                    });
                    try {
                      const wsSessions = embeddedChatBridge.listWorkspaceSessions(ws.workspaceId);
                      let preferredSid: string | null = null;
                      let resumed = false;
                      const activeCleanDetail = detail && detail.spamState === 'clean' ? detail : null;
                      if (activeCleanDetail) {
                        const link = await store.getMessageSessionLink?.(activeCleanDetail.id);
                        if (link?.sessionId && wsSessions.some((s) => s.sessionId === link.sessionId)) {
                          preferredSid = link.sessionId;
                          resumed = true;
                        }
                      }
                      const nextSid = preferredSid ?? await embeddedChatBridge.connectWorkspace(ws.workspaceId);
                      const matchedSummary = wsSessions.find((s) => s.sessionId === nextSid);
                      const attachDetail = activeCleanDetail && (resumed || matchedSummary?.blank === true);
                      store.setEmbeddedChatState?.({
                        open: true,
                        sessionId: nextSid,
                        workspaceId: ws.workspaceId,
                        workspaceTitle: ws.title,
                        ...(attachDetail ? {
                          linkedMessageId: activeCleanDetail.id,
                          linkedFolderId: activeCleanDetail.folderId ?? null,
                          linkedSubject: activeCleanDetail.subject || '（无主题）',
                        } : {}),
                        resumed,
                        status: 'ready',
                        error: null,
                      });
                    } catch {
                      store.setEmbeddedChatState?.({
                        open: true,
                        status: 'error',
                        error: '无法连接小原默认工作区会话，请重试。',
                      });
                    }
                    return;
                  }
                  store.setEmbeddedChatState?.({
                    open: true,
                    status: 'unavailable',
                    workspaceId: ws.workspaceId,
                    workspaceTitle: ws.title || '小原邮件工作区',
                  });
                })();
              }}
            >
              <IconSparkles size={13} />
              <span className="fmail-topbar-secondary-label">小原</span>
            </button>
          ) : null}
          <button
            type="button"
            className="fmail-btn fmail-btn-icon fmail-btn-toolbar"
            aria-label={syncing ? '同步中' : '刷新同步'}
            title={syncing ? '正在同步…' : lastSyncedLabel ? `刷新同步（更新于 ${lastSyncedLabel}）` : '刷新同步'}
            disabled={syncing || !isConnected}
            aria-busy={syncing || undefined}
            onClick={() => void handleSync(false)}
          >
            <IconRefresh size={14} className={syncing ? 'fmail-icon-spin' : undefined} />
          </button>
          <button
            type="button"
            className="fmail-btn fmail-btn-icon fmail-btn-toolbar"
            aria-label="快捷键说明"
            title="快捷键说明（?）"
            disabled={!canBrowseLocal}
            onClick={() => setShortcutsOpen(true)}
          >
            <IconKeyboard size={15} />
          </button>
          {onOpenSettings ? (
            <button
              type="button"
              className="fmail-btn fmail-btn-icon fmail-btn-toolbar"
              aria-label="设置"
              title="设置"
              onClick={onOpenSettings}
            >
              <IconSettings size={15} />
            </button>
          ) : null}
        </div>
      </header>

      <UnifiedBannerSlot
        items={visibleBanners}
        onDismiss={(id) => {
          if (id === 'legacy-conflict') setLegacyBannerDismissed(true);
          if (id.startsWith('send-reconcile:')) setReconcileDrawerOpen(false);
          setDismissedBannerIds((prev) => new Set([...prev, id]));
        }}
      />

      {showInlineJobs ? (
      <SendJobStatus
        key={snap.bootstrap?.account?.accountId ?? 'none'}
        jobs={jobs}
        store={store}
        readOnly={isLocalReadOnly}
        supportsSentLookup={isConnected && snap.bootstrap?.capabilities?.supportsSentLookup === true}
        unverifiedRecalls={unverifiedRecalls}
        onRecallUpdated={(recall) => {
          setUnverifiedRecalls((prev) => (
            recall.state === 'recall_unverified'
              ? [recall, ...prev.filter((item) => item.id !== recall.id)]
              : prev.filter((item) => item.id !== recall.id)
          ));
          setDetail((prev) => (prev && prev.id === recall.messageId ? { ...prev, recall } : prev));
        }}
        onJobUpdated={(updated) => {
          if (NON_TERMINAL_JOB_STATES.has(updated.state)) {
            sessionJobIdsRef.current.add(updated.id);
          }
          if (updated.state === 'cancelled' || updated.state === 'expired_unsent') {
            pendingTrackReceiptsRef.current.delete(updated.id);
          }
          setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
        }}
        onJobResolved={async (resolvedJob, resolution) => {
          sessionJobIdsRef.current.delete(resolvedJob.id);
          if (resolution === 'mark_sent') {
            void createAutoTrackedCommitment(resolvedJob.id);
          } else {
            pendingTrackReceiptsRef.current.delete(resolvedJob.id);
          }
          await refreshActiveJobs({ resolvedJobId: resolvedJob.id });
          setSyncVersion((v) => v + 1);
          void refreshDrafts();
          void store.refreshBootstrap();
        }}
        onDraftReopen={isConnected ? openDraftById : undefined}
        onOpenSentFolder={folders.some((f) => f.role === 'sent') ? () => void syncSentFolderSilently(true) : undefined}
        onJobSettledSent={(job) => {
          if (job.state === 'sent') {
            void createAutoTrackedCommitment(job.id);
          }
          setSyncVersion((v) => v + 1);
          void syncSentFolderSilently(false);
          void store.refreshBootstrap();
        }}
      />
      ) : null}

      <div className="fmail-workspace-shell" data-embedded-chat-open={snap.embeddedChat?.open ? 'true' : 'false'}>
      <div className="fmail-workspace-primary">
      {effectiveTab === 'today' ? (
        <TodayWorkbench
          store={store}
          initialSubTab={todaySubTab}
          subTabNonce={todaySubTabNonce}
          syncVersion={syncVersion}
          highlightedCommitmentId={highlightedCommitmentId}
          onOpenMessage={openMessageFromOtherView}
          onOpenDraft={(draftId, context) => {
            void openDraftById(draftId).then((opened) => {
              if (!opened) return;
              if (context?.commitmentId) {
                setComposeReturnContext({ tab: 'today', todaySubTab: 'waiting', commitmentId: context.commitmentId });
              } else {
                setComposeReturnContext(null);
              }
            });
          }}
          onOpenBriefing={() => openBriefingDrawer('briefing')}
          onOpenPlan={() => openBriefingDrawer('plan')}
          onOpenTodos={() => setActiveTab('todos')}
          onGoMail={() => setActiveTab('mail')}
          onGoDrafts={showDrafts}
          onHandoffToChat={isConnected ? ((msg, forceNewSession = false) => void handleHandoffToChat(msg, false, forceNewSession)) : undefined}
        />
      ) : effectiveTab === 'todos' ? (
        <TodosPanel
          store={store}
          focusTodoId={focusTodoId}
          syncVersion={syncVersion}
          onOpenMessage={openMessageFromOtherView}
          onPlanChanged={() => setSyncVersion((v) => v + 1)}
          onHandoffToChat={isConnected ? ((msg, forceNewSession = false) => void handleHandoffToChat(msg, false, forceNewSession)) : undefined}
          onComposeFollowUp={isConnected ? ((msg) => void openDraftFor('reply', msg.id)) : undefined}
        />
      ) : effectiveTab === 'knowledge' ? (
        <KnowledgeWorkbench
          store={store}
          initialSubTab={knowledgeInitialSubTab}
          focusCardId={focusCardId}
          currentMailSubject={detail?.subject}
          currentMailSender={detail?.from?.name || detail?.from?.email}
          onOpenMessage={openMessageFromOtherView}
          onOpenSettings={onOpenSettings}
          onHandoffToChat={isConnected ? ((msg, forceNewSession = false) => void handleHandoffToChat(msg, false, forceNewSession)) : undefined}
          onTryTemplateInCompose={isConnected ? ((tpl) => {
            if (composeDraftRef.current) {
              store.announce('请先保存或收起当前草稿');
              return;
            }
            const sigText = (store.getSnapshot?.().bootstrap?.settings?.signatureText ?? '').trim();
            setComposeDraft({
              draftId: '',
              kind: 'new',
              revision: 0,
              state: 'active',
              from: store.getSnapshot?.().bootstrap?.auth?.email ?? '',
              to: [],
              cc: [],
              bcc: [],
              subject: tpl.subjectPrefix ? `${tpl.subjectPrefix} ` : '',
              text: sigText ? applySignatureToText(tpl.text, sigText) : tpl.text,
              draftDigest: '',
            });
          }) : undefined}
        />
      ) : (
        <main className="fmail-main-grid" data-mobile-view={mobileView} data-compose-open={composeDraft ? 'true' : 'false'}>
        <section className="fmail-list-col" aria-label="邮件列表栏">
          {((effectiveTab === 'mail' && folders.length > 0) || canBrowseLocal) ? (
            <div className="fmail-list-toolbar" role="search" aria-label="邮件筛选">
              <div className="fmail-list-header fmail-list-subnav" data-testid="fmail-list-subnav">
                {effectiveTab === 'mail' && folders.length > 0 ? (
                  <FolderPicker folders={folders} activeFolderId={activeFolderId} onSelect={changeFolder} />
                ) : null}
                {canBrowseLocal ? (
                  <div className="fmail-list-filter-row" data-testid="fmail-single-filter-row">
                    <div className="fmail-list-filter-pills" role="group" aria-label="快捷筛选">
                      <button
                        type="button"
                        className="fmail-filter-pill"
                        aria-pressed={!hasFacetFilter}
                        data-active={!hasFacetFilter ? 'true' : 'false'}
                        onClick={clearFacetFilters}
                      >
                        全部
                      </button>
                      {!isSentFolder ? (
                        <>
                          <button
                            type="button"
                            className="fmail-filter-pill"
                            aria-label="仅看未读"
                            aria-pressed={unreadOnly}
                            data-active={unreadOnly ? 'true' : 'false'}
                            onClick={() => setUnreadOnly((prev) => !prev)}
                          >
                            <span>未读</span>
                            {(activeFolder?.unreadCount ?? 0) > 0 ? (
                              <span className="fmail-pill-count">{' '}{activeFolder!.unreadCount}</span>
                            ) : null}
                          </button>
                          <button
                            type="button"
                            className="fmail-filter-pill"
                            aria-pressed={priorityFilter === 'P0,P1'}
                            data-active={priorityFilter === 'P0,P1' ? 'true' : 'false'}
                            onClick={() => setPriorityFilter((prev) => (prev === 'P0,P1' ? '' : 'P0,P1'))}
                          >
                            重要
                          </button>
                          <button
                            type="button"
                            className="fmail-filter-pill"
                            aria-pressed={triageFilter === 'open'}
                            data-active={triageFilter === 'open' ? 'true' : 'false'}
                            onClick={() => setTriageFilter((prev) => (prev === 'open' ? '' : 'open'))}
                          >
                            待处理
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="fmail-filter-pill"
                          aria-pressed={hasAttachmentOnly}
                          data-active={hasAttachmentOnly ? 'true' : 'false'}
                          onClick={() => setHasAttachmentOnly((prev) => !prev)}
                        >
                          有附件
                        </button>
                      )}
                    </div>
                    <div className="fmail-filter-popover-wrap" ref={filterPopoverRef}>
                      <button
                        ref={filterTriggerRef}
                        type="button"
                        className="fmail-filter-trigger"
                        data-compact="icon"
                        aria-haspopup="dialog"
                        aria-expanded={filterMenuOpen}
                        aria-label="筛选条件"
                        title="筛选条件"
                        data-active={secondaryFilterCount > 0 || filterMenuOpen ? 'true' : 'false'}
                        onClick={() => setFilterMenuOpen((prev) => !prev)}
                      >
                        <IconFilter size={13} />
                        <span className="fmail-sr-only">筛选</span>
                        {secondaryFilterCount > 0 ? (
                          <span className="fmail-filter-trigger-badge">{secondaryFilterCount}</span>
                        ) : null}
                      </button>
                      {filterMenuOpen ? (
                        <div
                          ref={filterMenuRef}
                          className="fmail-filter-popover"
                          style={filterPopoverStyle}
                          data-placement={filterPopoverPlacement}
                          role="dialog"
                          aria-label="更多筛选条件"
                          data-testid="fmail-filter-popover"
                        >
                      <div className="fmail-filter-popover-head">
                        <div className="fmail-filter-popover-title-group">
                          <span className="fmail-filter-popover-title">筛选条件</span>
                          {secondaryFilterCount > 0 ? (
                            <span className="fmail-filter-trigger-badge">{secondaryFilterCount}</span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="fmail-search-clear"
                          aria-label="关闭筛选条件"
                          onClick={() => {
                            setFilterMenuOpen(false);
                            filterTriggerRef.current?.focus();
                          }}
                        >
                          ×
                        </button>
                      </div>

                      <div className="fmail-filter-section">
                        <span className="fmail-filter-section-title">重要程度</span>
                        <div className="fmail-filter-seg-grid" role="group" aria-label="重要程度">
                          {([
                            ['', '全部', ''],
                            ['P0,P1', '重要及以上', 'warn'],
                            ['P0', '紧急', 'danger'],
                            ['P1', '重要', 'warn'],
                            ['P2', '普通', 'muted'],
                          ] as const).map(([val, label, dotTone]) => (
                            <button
                              key={val || 'all'}
                              type="button"
                              className="fmail-filter-seg-btn"
                              aria-pressed={priorityFilter === val}
                              data-active={priorityFilter === val ? 'true' : 'false'}
                              onClick={() => setPriorityFilter(val)}
                            >
                              {dotTone ? <span className="fmail-filter-dot" data-tone={dotTone} aria-hidden="true" /> : null}
                              <span>{label}</span>
                            </button>
                          ))}
                        </div>
                      </div>

                      {!isSentFolder ? (
                        <div className="fmail-filter-section">
                          <span className="fmail-filter-section-title">处理状态</span>
                          <div className="fmail-filter-state-grid" role="group" aria-label="处理状态">
                            {([
                              ['', '全部'],
                              ['open', '待处理'],
                              ['snoozed', '已延后'],
                              ['done', '已完成'],
                              ['archived', '已归档'],
                            ] as const).map(([val, label]) => (
                              <button
                                key={val || 'all'}
                                type="button"
                                className="fmail-filter-seg-btn"
                                aria-pressed={triageFilter === val}
                                data-active={triageFilter === val ? 'true' : 'false'}
                                onClick={() => setTriageFilter(val)}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      <div className="fmail-filter-section">
                        <span className="fmail-filter-section-title">快速开关</span>
                        <div className="fmail-filter-switches">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={hasAttachmentOnly}
                            className="fmail-filter-switch-row"
                            data-checked={hasAttachmentOnly ? 'true' : 'false'}
                            onClick={() => setHasAttachmentOnly((prev) => !prev)}
                          >
                            <span>仅看含附件</span>
                            <span className="fmail-switch-track" aria-hidden="true">
                              <span className="fmail-switch-thumb" />
                            </span>
                          </button>
                          {!isSentFolder ? (
                            <button
                              type="button"
                              role="switch"
                              aria-checked={unreadOnly}
                              className="fmail-filter-switch-row"
                              data-checked={unreadOnly ? 'true' : 'false'}
                              onClick={() => setUnreadOnly((prev) => !prev)}
                            >
                              <span>仅看未读</span>
                              <span className="fmail-switch-track" aria-hidden="true">
                                <span className="fmail-switch-thumb" />
                              </span>
                            </button>
                          ) : null}
                        </div>
                      </div>

                      <div className="fmail-filter-popover-footer">
                        <button
                          type="button"
                          className="fmail-inline-link"
                          onClick={() => {
                            clearFilters();
                            setFilterMenuOpen(false);
                            filterTriggerRef.current?.focus();
                          }}
                        >
                          重置全部筛选
                        </button>
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          data-variant="primary"
                          onClick={() => {
                            setFilterMenuOpen(false);
                            filterTriggerRef.current?.focus();
                          }}
                        >
                          完成
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
                </div>
                ) : null}
              </div>
              {canBrowseLocal ? (
                <div className="fmail-list-search-row">
                  <div className="fmail-search-box">
                    <IconSearch size={13} className="fmail-search-icon" />
                    <input
                      ref={searchInputRef}
                      type="search"
                      className="fmail-search-input"
                      aria-label="搜索邮件"
                      placeholder="搜索邮件…"
                      value={searchInput}
                      onChange={(event) => setSearchInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          if (searchInput) {
                            setSearchInput('');
                            setDebouncedQuery('');
                          } else {
                            event.currentTarget.blur();
                          }
                        }
                      }}
                    />
                    {searchInput ? (
                      <button
                        type="button"
                        className="fmail-search-clear"
                        aria-label="清空搜索"
                        onClick={() => {
                          setSearchInput('');
                          setDebouncedQuery('');
                        }}
                      >
                        ×
                      </button>
                    ) : (
                      <kbd className="fmail-search-kbd" aria-hidden="true">/</kbd>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
          {!snap.globalToastMounted && undoState && (!detail || detail.id !== undoState.messageId) ? (
            <div className="fmail-undo-bar" role="status" data-testid="fmail-list-triage-undo-bar">
              <span>{undoState.label}{undoState.removedFromList || !messages.some((m) => m.id === undoState.messageId) ? '（已移出当前列表）' : ''}</span>
              <div className="fmail-batch-actions">
                <button
                  type="button"
                  className="fmail-btn fmail-btn-compact"
                  onClick={() => void handleUndoTriage({ id: undoState.messageId } as MailDetail)}
                >
                  撤销（15 秒）
                </button>
                {undoState.targetState === 'archived' && triageFilter !== 'archived' ? (
                  <button
                    type="button"
                    className="fmail-inline-link"
                    onClick={() => setTriageFilter('archived')}
                  >
                    查看已归档
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          <MailList
            store={store}
            useContextMenu={useContextMenu}
            items={messages}
            selectedId={selectedId}
            activeFolderRole={activeFolder?.role}
            searchQuery={debouncedQuery}
            onSelect={(id) => void openMessage(id)}
            onMenuAction={isConnected ? ((actionId, item) => void handleContextMenuAction(actionId, item)) : undefined}
            supportsReadState={isConnected && supportsReadState}
            togglingRead={togglingRead}
            onToggleRead={isConnected ? ((item, nextIsRead) => void toggleReadState(item.id, nextIsRead, false)) : undefined}
            selectedBatchIds={selectedBatchIds}
            onToggleBatchId={isConnected ? handleToggleBatchId : undefined}
            onSelectAllPage={isConnected && messages.length > 0 ? handleSelectAllPage : undefined}
            onClearBatch={() => setSelectedBatchIds([])}
            onBatchAction={isConnected ? ((action) => void handleBatchAction(action)) : undefined}
            batchBusy={batchBusy}
            loading={loadingList}
            totalCount={displayFolderTotal}
            totalCountLabel={displayCountLabel}
            hasMore={hasMoreMessages}
            loadingMore={loadingMore}
            onLoadMore={() => void loadMoreMessages()}
            hasActiveFilter={hasActiveFilter}
            onClearFilters={clearFilters}
            onSync={isConnected ? (() => void handleSync()) : undefined}
            syncing={syncing}
            connected={isConnected}
            readOnly={isLocalReadOnly}
            unreadReconcileBanner={
              unreadOnly
              && activeFolder?.role === 'inbox'
              && typeof activeFolder.unreadCount === 'number'
              && activeFolder.unreadCount > messages.filter((m) => !m.isRead).length
                ? {
                  loaded: messages.filter((m) => !m.isRead).length,
                  total: activeFolder.unreadCount,
                  canLoadMore: isConnected ? Boolean(nextCursor || activeFolder?.syncCursor) : Boolean(nextCursor),
                  onLoadMore: isConnected ? () => void loadMoreUnreadMessages() : (nextCursor ? () => void loadMoreMessages() : undefined),
                  onSync: isConnected ? () => void handleSync(false) : undefined,
                }
                : null
            }
            emptyHint={
              isConnected && activeFolder && (activeFolder.id === '2' || activeFolder.name === '草稿箱') ? (
                <div className="fmail-empty-local-draft-hint" data-testid="fmail-server-drafts-hint">
                  <span>此处为企业邮箱服务器「草稿箱」，未发送草稿保存在顶栏「本地草稿」中。</span>
                  <button type="button" className="fmail-inline-link" onClick={showDrafts}>
                    查看本地草稿{activeDraftCount > 0 ? `（${activeDraftCount}）` : ''}
                  </button>
                </div>
              ) : hasActiveFilter ? (
                <div className="fmail-empty-local-draft-hint">
                  <button
                    type="button"
                    className="fmail-inline-link"
                    onClick={() => {
                      setGlobalSearchInitialQuery(searchInput);
                      setGlobalSearchOpen(true);
                    }}
                  >
                    跨全部文件夹检索（⇧⌘F）
                  </button>
                </div>
              ) : null
            }
          />
        </section>
        <section className="fmail-reader-col" aria-label="邮件阅读区">
          <Reader
            store={store}
            message={detail}
            loading={loadingDetail}
            readOnly={isLocalReadOnly}
            folderEmpty={!loadingList && messages.length === 0}
            supportsReadState={isConnected && supportsReadState}
            supportsAttachmentDownload={isConnected && supportsAttachmentDownload}
            supportsNativeFileActions={supportsNativeFileActions}
            supportsRecall={isConnected && supportsRecall}
            positionIndex={selectedIndex >= 0 ? selectedIndex + 1 : undefined}
            positionTotal={displayFolderTotal}
            hasLinkedSession={hasLinkedSession}
            trustedImageSenders={trustedImageSenders}
            onTrustImageSender={isConnected ? ((email) => void handleTrustImageSender(email)) : undefined}
            togglingRead={togglingRead}
            onToggleRead={isConnected ? ((msg, nextIsRead) => void toggleReadState(msg.id, nextIsRead, false)) : undefined}
            onRecallUpdated={(recall) => {
              setDetail((prev) => (prev && prev.id === recall.messageId ? { ...prev, recall } : prev));
            }}
            triageBusy={triageBusy}
            onUpdateTriage={isConnected ? ((msg, state) => void handleUpdateTriage(msg, state)) : undefined}
            onSnoozePreset={isConnected ? ((msg, snoozeUntilIso) => void handleSnoozeWithPreset(msg, snoozeUntilIso)) : undefined}
            onCreateTodo={isConnected ? ((msg) => void handleCreateTodoFromMessage(msg)) : undefined}
            onCreateKnowledge={isConnected ? ((msg) => void handleCreateKnowledgeFromMessage(msg)) : undefined}
            onCreateCommitment={isConnected ? ((msg) => void handleCreateCommitmentFromMessage(msg)) : undefined}
            linkedTodos={isConnected ? linkedOpenTodos : []}
            linkedDialogRequest={linkedDialogRequest}
            onConfirmLinkedTodos={isConnected ? handleConfirmLinkedTodos : undefined}
            briefingInsight={briefingInsight}
            onOpenBriefing={isConnected ? (() => openBriefingDrawer('briefing')) : undefined}
            senderDomain={entityShelf.senderDomain}
            entities={entityShelf.entities}
            entitiesTruncated={entityShelf.truncated}
            peerAvailability={entityShelf.peers}
            onLookupEntity={isConnected ? handleLookupEntity : undefined}
            onInsertEntityFactDraft={isConnected ? ((msg, text) => void handleInsertEntityFactDraft(msg, text)) : undefined}
            onQuickReplyDraft={isConnected ? ((msg, text) => handleInsertEntityFactDraft(msg, text)) : undefined}
            onOpenPeerPanel={(panelId) => {
              store.openPeerPanel?.(panelId);
            }}
            undoVisible={!snap.globalToastMounted && Boolean(undoState && detail && undoState.messageId === detail.id)}
            undoLabel={undoState?.label}
            onUndoTriage={isConnected ? ((msg) => void handleUndoTriage(msg)) : undefined}
            threadItems={threadItems}
            onSelectThreadMessage={(id) => void openMessage(id)}
            handoffBusy={handoffBusy}
            onHandoffToChat={isConnected ? ((msg, forceNewSession = false) => void handleHandoffToChat(msg, false, forceNewSession)) : undefined}
            hasPrev={hasPrevMessage}
            hasNext={hasNextMessage}
            onPrev={hasPrevMessage ? () => {
              const prevMsg = messages[selectedIndex - 1];
              if (prevMsg) void openMessage(prevMsg.id);
            } : undefined}
            onNext={hasNextMessage ? () => {
              const nextMsg = messages[selectedIndex + 1];
              if (nextMsg) void openMessage(nextMsg.id);
            } : undefined}
            onCopyEmail={(msg) => store.announce(msg || '已复制发件人邮箱')}
            onNotify={(msg) => store.announce(msg)}
            onBack={() => setMobileView('list')}
            onReply={(kind, msg) => void openDraftFor(kind, msg.id)}
            onRequestPreviewAttachment={(messageId, attachment) => setLightboxState({ messageId, attachment })}
            onAttachmentsUpdated={handleAttachmentsUpdated}
            onRequestRecall={() => setRecallOpen(true)}
          />
        </section>
      </main>
      )}
      {composeDraft ? (
        <Compose
          key={composeDraft.draftId || 'new-unsaved'}
          draft={composeDraft}
          store={store}
          sessionExpired={!isConnected}
          clearBackup={draftMustWipe}
          supportsOab={snap.bootstrap?.capabilities?.supportsOab}
          panelActive={panelActive}
          hasSiblingModal={draftsOpen || briefingOpen || globalSearchOpen || shortcutsOpen || filterMenuOpen || Boolean(handoffConfirmState) || Boolean(lightboxState) || recallOpen}
          onManageTemplates={() => {
            setComposeDraft(null);
            setKnowledgeInitialSubTab('templates');
            setActiveTab('knowledge');
          }}
          onSwitchDraft={(nextDraftId) => {
            void store.apiFetch<DraftSnapshot>(`/drafts/${encodeURIComponent(nextDraftId)}`).then((res) => {
              if (!res.ok) {
                store.announce('切换草稿失败，请稍后重试');
                return;
              }
              if (res.data.state !== 'active' || res.data.lockedByJobId) {
                store.announce('该草稿已取消或正在发送处理中');
                return;
              }
              setComposeDraft(res.data);
            });
          }}
          onClose={() => {
            setComposeDraft(null);
            if (composeReturnContext) {
              setActiveTab(composeReturnContext.tab);
              if (composeReturnContext.todaySubTab) {
                setTodaySubTab(composeReturnContext.todaySubTab);
                setTodaySubTabNonce((n) => n + 1);
              }
              if (composeReturnContext.commitmentId) {
                setHighlightedCommitmentId(composeReturnContext.commitmentId);
              }
              setComposeReturnContext(null);
            }
            void store.refreshBootstrap();
          }}
          onJobCreated={(job, options) => {
            sessionJobIdsRef.current.add(job.id);
            setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
            if (job.state === 'pending_undo') {
              const recips = (options?.recipients ?? [])
                .map((r) => (typeof r === 'string' ? r.trim() : ''))
                .filter(Boolean);
              const firstRaw = recips[0] ?? '';
              const lt = firstRaw.lastIndexOf('<');
              const gt = firstRaw.lastIndexOf('>');
              const firstLabel = lt > 0 && gt > lt
                ? (firstRaw.slice(0, lt).trim().replace(/^["']|["']$/gu, '').trim() || firstRaw.slice(lt + 1, gt).trim())
                : firstRaw;
              const recipientSummary = firstLabel
                ? (recips.length > 1 ? `${firstLabel} 等 ${recips.length} 人` : firstLabel)
                : '';
              store.setSummaryCounts?.({
                relayBanner: {
                  kind: 'job',
                  id: job.id,
                  draftId: job.draftId,
                  state: 'pending_undo',
                  label: '待发送（可撤销）',
                  cancelBefore: job.cancelBefore ?? null,
                  recipientSummary,
                  undoWindowMs: snap.bootstrap?.settings?.undoDelayMs ?? 4500,
                },
              });
            }
            if (options?.trackReceipt) {
              const cleanRecipients = (options.recipients ?? [])
                .map((r) => (typeof r === 'string' ? r.trim() : ''))
                .filter((r) => r.includes('@'));
              if (cleanRecipients.length > 0) {
                pendingTrackReceiptsRef.current.set(job.id, {
                  title: (job.subject?.trim() || '外发派单回执追踪').slice(0, 180),
                  recipients: cleanRecipients,
                });
                if (job.state === 'sent') {
                  void createAutoTrackedCommitment(job.id);
                } else {
                  store.announce('已加入发送队列，投递完成后将自动开启回执追踪');
                }
              } else {
                store.announce('已加入发送队列，投递完成后可在已发送邮件中开启「回执追踪」');
              }
            }
            setSyncVersion((v) => v + 1);
            void store.refreshBootstrap();
          }}
        />
      ) : null}
      </div>
      <MailEmbeddedChatPane
        store={store}
        bridge={embeddedChatBridge}
        SessionProvider={SessionProvider}
        renderSlot={renderSlot}
        activeMessage={detail ? {
          id: detail.id,
          folderId: detail.folderId,
          subject: detail.subject,
          spamState: detail.spamState,
        } : null}
      />
      </div>

      <BriefingDrawer
        open={briefingOpen}
        store={store}
        initialMode={briefingInitialMode}
        onClose={() => setBriefingOpen(false)}
        onOpenMessage={openMessageFromOtherView}
        onPlanChanged={() => setSyncVersion((v) => v + 1)}
        onOpenWaiting={() => {
          setActiveTab('today');
          setTodaySubTab('waiting');
          setTodaySubTabNonce((n) => n + 1);
        }}
      />

      <GlobalSearchModal
        open={globalSearchOpen}
        store={store}
        readOnly={isLocalReadOnly}
        initialQuery={globalSearchInitialQuery}
        onClose={() => {
          setGlobalSearchOpen(false);
          setGlobalSearchInitialQuery('');
        }}
        onOpenMessage={openMessageFromOtherView}
        onOpenTodos={(todoId) => {
          setActiveTab('todos');
          setFocusTodoId(todoId ?? null);
        }}
        onOpenKnowledge={(cardId) => {
          setActiveTab('knowledge');
          setFocusCardId(cardId ?? null);
        }}
        onHandoffToChat={isConnected ? ((msg, forceNewSession = false) => void handleHandoffToChat(msg, false, forceNewSession)) : undefined}
        onReply={isConnected ? ((messageId) => void openDraftFor('reply', messageId)) : undefined}
      />

      <HandoffConfirmDialog
        open={Boolean(handoffConfirmState)}
        hitCodes={handoffConfirmState?.hitCodes ?? lastHandoffConfirmRef.current?.hitCodes ?? []}
        findings={handoffConfirmState?.findings ?? lastHandoffConfirmRef.current?.findings ?? []}
        busy={handoffBusy}
        onCancel={() => setHandoffConfirmState(null)}
        onConfirm={() => {
          const st = handoffConfirmState;
          if (!st?.message) return;
          if (st.mode === 'current') {
            void handleHandoffCurrentToChat(st.message, true, st.intent, st.sessionId);
          } else {
            void handleHandoffToChat(st.message, true, Boolean(st.forceNewSession));
          }
        }}
      />

      <DraftsPanel
        open={draftsOpen}
        items={drafts}
        loading={loadingDrafts}
        error={draftsError}
        discardingId={discardingDraftId}
        resolvingId={resolvingDraftId}
        onOpen={(draftId) => {
          void openDraftById(draftId).then((opened) => {
            if (opened) setDraftsOpen(false);
          });
        }}
        onDiscard={(draft) => void discardDraftFromPanel(draft)}
        onResolveLockedDraft={async (draft, resolution) => {
          if (!draft.lockedByJobId || resolvingDraftRef.current) return;
          resolvingDraftRef.current = draft.draftId;
          setResolvingDraftId(draft.draftId);
          try {
            const res = await store.apiFetch<SendJobSnapshot>(
              `/send-jobs/${encodeURIComponent(draft.lockedByJobId)}/resolve`,
              { method: 'POST', body: JSON.stringify({ resolution, confirm: true }) },
            );
            if (res.ok) {
              sessionJobIdsRef.current.delete(res.data.id);
              if (resolution === 'mark_sent') {
                void createAutoTrackedCommitment(res.data.id);
              } else {
                pendingTrackReceiptsRef.current.delete(res.data.id);
              }
              const refreshed = await refreshActiveJobs({ resolvedJobId: res.data.id });
              if (!refreshed) {
                setJobs((prev) => prev.filter((j) => j.id !== res.data.id));
              }
              setSyncVersion((v) => v + 1);
              await refreshDrafts();
              void store.refreshBootstrap();
              if (resolution === 'retry_edit') {
                const opened = await openDraftById(draft.draftId);
                if (opened) setDraftsOpen(false);
              }
              store.announce(
                resolution === 'mark_sent'
                  ? '已标记为已发送'
                  : resolution === 'discard_draft'
                    ? '已关闭作业并舍弃本地草稿'
                    : '已解锁草稿（不会自动重发）',
              );
            } else {
              store.announce('处置失败，请刷新草稿列表重试');
            }
          } finally {
            resolvingDraftRef.current = null;
            setResolvingDraftId(null);
          }
        }}
        onNewDraft={() => {
          setDraftsOpen(false);
          void openDraftFor('new');
        }}
        onClose={() => setDraftsOpen(false)}
        onRetry={() => void refreshDrafts()}
      />

      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <AttachmentLightbox
        store={store}
        messageId={lightboxState?.messageId ?? ''}
        attachment={lightboxState?.attachment ?? null}
        attachments={detail && lightboxState?.messageId === detail.id ? detail.attachments : undefined}
        onSelectAttachment={(nextAtt) => {
          if (lightboxState) setLightboxState({ messageId: lightboxState.messageId, attachment: nextAtt });
        }}
        supportsNativeFileActions={supportsNativeFileActions}
        supportsAttachmentDownload={isConnected && supportsAttachmentDownload}
        onAskInChat={isConnected && detail && lightboxState?.messageId === detail.id && detail.spamState === 'clean'
          ? (forceNew = false) => void handleHandoffToChat(detail, false, forceNew)
          : undefined}
        onOpenSettings={onOpenSettings}
        onNotify={(msg) => store.announce(msg)}
        onCacheStale={(msgId) => {
          void store.apiFetch<{ attachments: MailAttachmentMeta[] }>(`/messages/${encodeURIComponent(msgId)}/attachments`)
            .then((res) => {
              if (!res.ok || !Array.isArray(res.data?.attachments)) return;
              handleAttachmentsUpdated(msgId, res.data.attachments);
            })
            .catch(() => {});
        }}
        onClose={() => setLightboxState(null)}
      />

      {isConnected && supportsRecall && detail ? (
        <RecallModal
          open={recallOpen}
          message={detail}
          store={store}
          onClose={() => setRecallOpen(false)}
          onRecallUpdated={(recall) => {
            setUnverifiedRecalls((prev) => (
              recall.state === 'recall_unverified'
                ? [recall, ...prev.filter((item) => item.id !== recall.id)]
                : prev.filter((item) => item.id !== recall.id)
            ));
            setDetail((prev) => (prev && prev.id === recall.messageId ? { ...prev, recall } : prev));
          }}
        />
      ) : null}
    </div>
  );
}
