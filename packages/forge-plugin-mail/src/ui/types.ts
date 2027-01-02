export type AuthState = 'needs-login' | 'authorizing' | 'connected' | 'unavailable';
export type AuthReason =
  | 'initial'
  | 'session-expired'
  | 'cancelled'
  | 'timeout'
  | 'network'
  | 'email-unmapped'
  | 'config-missing'
  | 'transport-unavailable'
  | 'account-mismatch';

export interface AuthSnapshot {
  state: AuthState;
  email: string | null;
  reason?: AuthReason;
  lastVerifiedAt: string | null;
}

export interface BootstrapSnapshot {
  visible?: boolean;
  reachability?: { reachable: boolean; reason?: string };
  account: { accountId: string; email: string } | null;
  bound: boolean;
  localReadOnly?: boolean;
  auth: AuthSnapshot;
  transport: { available: boolean; reason?: string };
  capabilities: {
    supportsFolderRole: boolean;
    supportsSentLookup: boolean;
    supportsOab: boolean;
    supportsReadState?: boolean;
    supportsAttachmentDownload?: boolean;
    supportsNativeFileActions?: boolean;
    supportsRecall?: boolean;
    supportsScheduledBriefing?: boolean;
    supportsMailWorkspace?: boolean;
  };
  settings: MailSettings | null;
  effectiveInternalDomains?: string[];
  sync: { inFlight: boolean };
  unreadCount?: number | null;
  priorityUnreadCount?: number;
  outstandingCommitmentsCount?: number;
  relayBanner?: RelayBannerSnapshot | null;
  activeDraftCount?: number;
  legacyConflict?: { detected: boolean; pluginId: string | null };
}

export type MailWorkspaceTab = 'mail' | 'today' | 'todos' | 'knowledge';

export interface MailPendingNavigation {
  view?: MailWorkspaceTab;
  messageId?: string;
  draftId?: string;
  folderId?: string;
  todoId?: string;
  cardId?: string;
  todaySubTab?: 'today' | 'waiting' | 'following';
  openBriefing?: boolean;
  composeReplyMessageId?: string;
  openComposeNew?: boolean;
  openDrafts?: boolean;
  openReconcile?: boolean;
  openGlobalSearch?: boolean;
}

export interface QuickSummaryItem {
  id: string;
  folderId: string;
  subject: string;
  from: { name: string; email: string };
  toSummary?: string;
  receivedAt: string;
  isRead: boolean;
  priority?: MailPriority;
  hasAttachment?: boolean;
  replied?: boolean;
  direction?: 'inbound' | 'outbound';
}

export interface RelayBannerSnapshot {
  kind: 'confirmation' | 'job';
  id: string;
  draftId: string;
  state: string;
  label: string;
  cancelBefore: string | null;
  recipientSummary?: string | null;
  undoWindowMs?: number | null;
}

export interface MailToastItem {
  id: string;
  kind: 'info' | 'sync' | 'undo';
  message: string;
  actionLabel?: string;
  expiresAt?: number | null;
  onAction?: () => void;
}

export interface QuickSummaryDraftHint {
  draftId: string;
  subject: string;
  toSummary: string;
}

export interface QuickSummarySnapshot {
  counts: {
    inboxUnread?: number;
    unreadClean: number;
    cachedInboxUnread?: number;
    unreadSource?: 'folder' | 'mixed' | 'local';
    inboxHasMore?: boolean;
    priorityUnread?: number;
    activeDrafts: number;
    openTodos?: number;
    pendingConfirmations: number;
    activeJobs: number;
    outstandingCommitments?: number;
  };
  briefingHeadline?: string;
  relayBanner: RelayBannerSnapshot | null;
  latestDraft?: QuickSummaryDraftHint | null;
  totalMatching?: number;
  items: QuickSummaryItem[];
}

export interface ScheduleDeliveryReceipt {
  scheduledAt: string;
  deliveredAt: string;
  messageId: string;
  targetSessionId: string;
}

export interface BriefingScheduleTask {
  id: string;
  active: boolean;
  status: 'active' | 'paused' | 'ended' | string;
  executionActive: boolean;
  kind: 'weekly' | 'daily';
  time: string;
  timeZone: string;
  weekdays: number[];
  targetSessionId: string | null;
  workspaceId?: string | null;
  updatedAt: string | null;
  lastDelivery: ScheduleDeliveryReceipt | null;
  lastDeliveredAt: string | null;
}

export interface BriefingScheduleSnapshot {
  supported: boolean;
  task: BriefingScheduleTask | null;
}

export interface MailSettings {
  syncIntervalSec: number;
  oabSyncIntervalSec: number;
  undoDelayMs: number;
  autoDownloadMaxBytes?: number;
  signatureText?: string;
  internalDomains?: string[];
  trustedImageSenders?: string[];
  embeddedChatEnabled?: boolean;
  updatedAt: string | null;
}

export interface MailAttachmentCacheState {
  status: 'pending' | 'downloading' | 'ready' | 'failed';
  receivedBytes: number;
  totalBytes: number | null;
  byteSize: number | null;
  sniffedMime: string | null;
  errorCode: string | null;
  manualRequired: boolean;
  dangerousOpen: boolean;
  nativeActionsAvailable: boolean;
}

export interface MailAttachmentCacheStats {
  usedBytes: number;
  quotaBytes: number;
  readyCount: number;
  downloadingCount: number;
  failedCount: number;
  protectedCount: number;
  autoDownloadMaxBytes: number;
  freeDiskBytes?: number | null;
  diskLow?: boolean;
}

export interface MailFolder {
  id: string;
  name: string;
  role: string;
  unreadCount?: number;
  totalCount?: number | null;
  cachedCount?: number;
  depth?: number;
  syncCursor?: string | null;
}

export interface MailAttachmentMeta {
  id: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
  isInline: boolean;
  kind: 'attachment' | 'inline' | 'trs';
  contentId?: string;
  cache?: MailAttachmentCacheState;
}

export interface DocxTextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

export interface DocxTableCell {
  text: string;
  colSpan: number;
}

export type DocxPreviewBlock =
  | { type: 'heading'; level?: number; runs: DocxTextRun[] }
  | { type: 'paragraph'; runs: DocxTextRun[] }
  | { type: 'list_item'; listKind?: 'bullet' | 'ordered'; runs: DocxTextRun[] }
  | { type: 'table'; rows: DocxTableCell[][] };

export interface DocxPreviewPayload {
  kind: 'docx';
  blocks: DocxPreviewBlock[];
  truncated: boolean;
  stats: { paragraphCount: number; tableCount: number; charCount: number };
}

export interface XlsxSheetPreview {
  name: string;
  rows: string[][];
  totalRows: number;
  totalCols: number;
  truncatedRows: boolean;
  truncatedCols: boolean;
}

export interface XlsxPreviewPayload {
  kind: 'xlsx';
  sheets: XlsxSheetPreview[];
  totalSheets: number;
  truncatedSheets: boolean;
}

export interface PptxSlidePreview {
  index: number;
  title: string;
  paragraphs: Array<{ text: string; level: number }>;
  tables: string[][][];
  notes: string;
}

export interface PptxPreviewPayload {
  kind: 'pptx';
  slides: PptxSlidePreview[];
  totalSlides: number;
  truncatedSlides: boolean;
}

export interface CsvPreviewPayload {
  kind: 'csv';
  delimiter: string;
  headers: string[];
  rows: string[][];
  totalRows: number;
  totalCols: number;
  truncatedRows: boolean;
  truncatedCols: boolean;
}

export interface MarkdownPreviewPayload {
  kind: 'markdown';
  sanitizedHtml: string;
  truncated: boolean;
  stats: { charCount: number; lineCount: number };
}

export type AttachmentDocumentPreview =
  | DocxPreviewPayload
  | XlsxPreviewPayload
  | PptxPreviewPayload
  | CsvPreviewPayload
  | MarkdownPreviewPayload;

export type MailPriority = 'P0' | 'P1' | 'P2';
export type MailPriorityFilter = '' | 'P0' | 'P1' | 'P2' | 'P0,P1';
export type MailTriageState = 'open' | 'done' | 'snoozed' | 'archived';

export interface MailPriorityRule {
  id: string;
  mode: 'fixed' | 'watch';
  targetPriority: MailPriority;
  ordinal: number;
  enabled: boolean;
  match: {
    fromDomains: string[];
    fromEmails: string[];
    subjectKeywords: string[];
    toOnly: boolean;
  };
  label: string;
  hitCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface MailThreadItem {
  id: string;
  folderId: string;
  from: { name: string; email: string };
  subject: string;
  snippet: string;
  receivedAt: string;
  isRead: boolean;
  spamState: 'clean' | 'spam' | 'unknown';
  direction: 'inbound' | 'outbound';
  priority: MailPriority;
  triageState: MailTriageState;
}

export interface MailRecallRecipientResult {
  emailAddress: string;
  status: number;
  label?: string;
}

export interface MailRecallRequest {
  id: string;
  messageId: string;
  state: 'pending_approval' | 'submitting' | 'recalled' | 'failed' | 'failed_known' | 'recall_unverified' | 'cancelled';
  recipientsResult: MailRecallRecipientResult[];
  errorCode: string | null;
  subject?: string | null;
  toSummary?: string | null;
  createdAt?: string;
  requestedAt?: string;
  updatedAt: string;
}

export interface MailTemplateItem {
  id: string;
  name: string;
  description: string;
  category?: string;
  subjectPrefix?: string;
  bodyTemplate?: string;
  version?: number;
  source: 'builtin' | 'custom';
  updatedAt?: string;
}

export interface MailListItem {
  id: string;
  folderId: string;
  spamState: 'clean' | 'spam' | 'unknown';
  direction?: 'inbound' | 'outbound';
  isRead: boolean;
  from: { name: string; email: string };
  toSummary?: string;
  hasAttachment?: boolean;
  subject: string;
  snippet: string;
  receivedAt: string;
  hasHtml: boolean;
  priority?: MailPriority;
  prioritySource?: string;
  triageState?: MailTriageState;
  snoozeUntil?: string | null;
  threadId?: string | null;
  threadCount?: number;
  replied?: boolean;
}

export interface MailDetail {
  id: string;
  folderId: string;
  folderName?: string | null;
  spamState: 'clean' | 'spam' | 'unknown';
  direction?: 'inbound' | 'outbound';
  isRead: boolean;
  from: { name: string; email: string };
  to: unknown[];
  cc: unknown[];
  subject: string;
  receivedAt: string;
  bodyView: { kind: 'html'; sanitizedHtml: string } | { kind: 'text'; text: string };
  bodyHydrated?: boolean;
  bodyUnavailableReason?: 'remote_deleted' | 'offline_uncached' | null;
  hasAttachment?: boolean;
  attachments?: MailAttachmentMeta[];
  priority?: MailPriority;
  prioritySource?: string;
  triageState?: MailTriageState;
  snoozeUntil?: string | null;
  undoExpiresAt?: string | null;
  threadId?: string | null;
  replied?: boolean;
  recall?: MailRecallRequest | null;
}

export interface MailCommitmentReceipt {
  id: string;
  commitmentId: string;
  recipientEmail: string;
  recipientName: string;
  status: 'pending' | 'pending_confirmation' | 'confirmed' | 'waived';
  receiptMessageId: string | null;
  receiptSubject: string | null;
  receiptReceivedAt: string | null;
  matchedBy: 'manual' | 'direct_reply' | 'delegate_cc' | 'references_thread';
  note: string;
  updatedAt: string;
}

export interface MailCommitmentItem {
  id: string;
  sourceMessageId: string | null;
  sourceSubject: string | null;
  sourceFolderId: string | null;
  title: string;
  status: 'active' | 'waiting' | 'completed' | 'cancelled';
  deadlineDate: string | null;
  nextFollowUpAt: string | null;
  notes: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  reminderTier: 'overdue' | 'due_today' | 'd1' | 'd3' | 'd7' | 'scheduled' | 'none';
  receipts: MailCommitmentReceipt[];
  counts: {
    total: number;
    confirmed: number;
    pendingConfirmation: number;
    pending: number;
    waived: number;
  };
  canComplete: boolean;
}

export interface MailBriefingInsight {
  available: boolean;
  runId?: string;
  reportDate?: string;
  batchSeq?: number;
  level?: MailPriority;
  hasRisk?: boolean;
  hasGap?: boolean;
  summary?: string;
  risk?: string;
  evidenceGaps?: string[];
  deadlines?: string[];
}

export interface MailSafeEntity {
  kind: 'dop_req' | 'gitee_ref';
  value: string;
  label: string;
  repo?: string;
  number?: number;
}

export interface MailSenderDomainScope {
  scope: 'internal' | 'external' | 'unconfigured';
  domain: string;
  label: string;
}

export interface SuggestCandidate {
  email: string;
  name: string;
  dept: string;
  duty: string;
  orgRelation: 'same_dept' | 'child_dept' | 'parent_dept' | 'sibling_dept' | 'none';
  badges: Array<'bound' | 'cooccurring' | 'frequent'>;
  ambiguousName: boolean;
  disambiguationLabel: string | null;
  highlightRanges: { name: Array<[number, number]>; email: Array<[number, number]> };
}

export interface SendChallenge {
  kind: 'dlp_confirm' | 'protected_recipients';
  ruleIds?: string[];
  redactedExcerpts?: string[];
  matchedAddresses?: string[];
  count?: number;
}

export type SendJobResolution = 'mark_sent' | 'mark_failed' | 'unlock_draft' | 'retry_edit' | 'discard_draft';

export interface SendJobSnapshot {
  id: string;
  state: 'pending_undo' | 'ready' | 'cancelled' | 'expired_unsent' | 'sending' | 'failed_known' | 'sent' | 'sent_unknown';
  cancelBefore: string | null;
  dispatchBefore?: string;
  draftId: string;
  revision: number;
  errorCode: string | null;
  sentAt?: string | null;
  sentMessageId?: string | null;
  subject?: string;
  recipientCount?: number;
  reconcile?: { checkedAt: string | null; evidence: string | null; reason?: string | null } | null;
}

export interface DraftAttachmentMeta {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  sourceKind: 'upload' | 'forward_source';
  sourceMessageId?: string;
  sourceAttachmentId?: string;
  createdAt?: string;
}

export interface DraftSnapshot {
  draftId: string;
  kind: 'new' | 'reply' | 'reply_all' | 'forward';
  revision: number;
  state: 'active' | 'cancelled';
  sourceMessageId?: string | null;
  from?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html?: string;
  attachments?: DraftAttachmentMeta[];
  sourceAttachments?: MailAttachmentMeta[];
  draftDigest: string;
  lockedByJobId?: string | null;
  lockedByJobState?: SendJobSnapshot['state'] | null;
}

export interface DraftListItem {
  draftId: string;
  kind: 'new' | 'reply' | 'reply_all' | 'forward';
  revision: number;
  state: 'active' | 'cancelled';
  lockedByJobId?: string | null;
  lockedByJobState?: SendJobSnapshot['state'] | null;
  subject: string;
  toSummary?: string;
  snippet?: string;
  attachmentCount?: number;
  updatedAt: string;
}

export interface ContactBinding {
  normalizedName: string;
  displayName: string;
  email: string;
  updatedAt: string;
}

export const SEND_JOB_LABELS: Record<SendJobSnapshot['state'], string> = {
  pending_undo: '待发送（可撤销）',
  ready: '准备投递',
  cancelled: '已取消发送',
  expired_unsent: '已过期未发送',
  sending: '投递中',
  failed_known: '发送失败（未发出）',
  sent: '已交邮件服务器',
  sent_unknown: '发送结果待确认',
};

export function authCopyFor(auth: AuthSnapshot | null, iamDenied: boolean): { text: string; actionLabel: string | null; mode: 'none' | 'start' | 'refresh' | 'iam' } {
  if (iamDenied) {
    return { text: '请先登录小原 Work 企业账号后再使用小原邮件。', actionLabel: '先登录小原 Work 企业账号', mode: 'iam' };
  }
  if (!auth) {
    return { text: '正在检查邮箱连接…', actionLabel: null, mode: 'none' };
  }
  if (auth.state === 'authorizing') {
    return { text: '已打开登录窗口，请在官方页面输入密码并完成身份验证。', actionLabel: '取消', mode: 'none' };
  }
  if (auth.state === 'connected') {
    return { text: '企业邮箱已连接。', actionLabel: null, mode: 'none' };
  }
  if (auth.state === 'needs-login') {
    switch (auth.reason) {
      case 'session-expired':
        return { text: '邮箱连接已过期，重新验证后继续。', actionLabel: '重新验证', mode: 'start' };
      case 'cancelled':
        return { text: '已取消登录，可随时重新连接。', actionLabel: '登录企业邮箱', mode: 'start' };
      case 'timeout':
        return { text: '登录窗口已超时，请重新尝试。', actionLabel: '重新登录', mode: 'start' };
      case 'network':
        return { text: '暂时无法连接企业邮箱，请检查办公网络或 VPN 后重试。', actionLabel: '重试', mode: 'start' };
      case 'transport-unavailable':
        return { text: '邮箱连接校验或本地会话保存失败，请重试；如持续失败请重启应用。', actionLabel: '重试', mode: 'start' };
      default:
        return { text: '连接企业邮箱，开始查看企业邮件。', actionLabel: '登录企业邮箱', mode: 'start' };
    }
  }
  switch (auth.reason) {
    case 'config-missing':
      return { text: '企业邮箱连接尚未配置完成，请联系管理员。', actionLabel: null, mode: 'none' };
    case 'email-unmapped':
      return { text: '当前企业账号尚未关联企业邮箱，请联系管理员。', actionLabel: null, mode: 'none' };
    case 'account-mismatch':
      return {
        text: '当前账号与邮箱归属不一致，请重新登录企业邮箱；如仍无法连接，请联系管理员核对。',
        actionLabel: '重新登录企业邮箱',
        mode: 'start',
      };
    default:
      return { text: '邮箱连接服务暂不可用，请稍后重试。', actionLabel: '重新检查连接', mode: 'refresh' };
  }
}

export interface MailAccessState {
  mode: 'connected' | 'local-readonly' | 'locked';
  isConnected: boolean;
  isLocalReadOnly: boolean;
  canBrowseLocal: boolean;
  isHardUnavailable: boolean;
  accountId: string | null;
}

export function resolveMailAccess(
  snap: Pick<MailStoreSnapshot, 'iamDenied' | 'bootstrap'>,
): MailAccessState {
  const auth = snap.bootstrap?.auth ?? null;
  const isHardUnavailable = Boolean(
    auth?.state === 'unavailable' && auth.reason !== 'transport-unavailable',
  );
  const isConnected = !snap.iamDenied && auth?.state === 'connected';
  const isLocalReadOnly = !snap.iamDenied
    && !isConnected
    && snap.bootstrap?.localReadOnly === true
    && !isHardUnavailable;
  const canBrowseLocal = isConnected || isLocalReadOnly;
  return {
    mode: isConnected ? 'connected' : (isLocalReadOnly ? 'local-readonly' : 'locked'),
    isConnected,
    isLocalReadOnly,
    canBrowseLocal,
    isHardUnavailable,
    accountId: canBrowseLocal ? (snap.bootstrap?.account?.accountId ?? null) : null,
  };
}

export interface HandoffGuidance {
  text: string;
  messageId?: string;
  folderId?: string;
}

export interface RightPaneTarget {
  mode: 'read' | 'reply' | 'compose';
  messageId?: string;
  draftId?: string;
  subject?: string;
  folderId?: string;
  prefillReplyText?: string;
  prefillSource?: 'assistant' | 'manual';
  prefillNonce?: number;
}

export type ChatSendCardPhase = 'draft' | 'undo_countdown' | 'sending' | 'sent' | 'sent_unknown' | 'blocked';

export interface ChatSendCardState {
  phase: ChatSendCardPhase;
  draftId?: string;
  revision?: number;
  draftDigest?: string;
  sourceMessageId?: string | null;
  sourceFolderId?: string | null;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  attachmentCount?: number;
  attachments?: Array<{ fileName: string; byteSize?: number }>;
  sendJobId?: string;
  sentMessageId?: string | null;
  sentAt?: string | null;
  cancelBefore?: string | null;
  undoWindowMs?: number | null;
  errorCode?: string | null;
  reasonText?: string | null;
  challenges?: SendChallenge[];
  confirmationId?: string | null;
  updatedAt: number;
}

export interface MailReferenceInsert {
  source: string;
  ref: string;
  label: string;
  appearance?: 'session' | 'file' | 'folder';
  clipboardText?: string;
}

export interface MailHandoffPayload {
  [key: string]: unknown;
  prompt: string;
  shortPrompt?: string;
  reference?: MailReferenceInsert | null;
  messageId?: string;
  folderId?: string;
  subject?: string;
  spamState?: 'clean' | 'spam' | 'unknown';
  guidanceText?: string;
  mode?: 'read' | 'reply';
  forceNewSession?: boolean;
  sessionPolicy?: 'auto' | 'new' | 'append_current';
  source?: string;
}

export type MailWorkspaceBindingState = 'ready' | 'uninitialized' | 'deleted_by_user' | 'unavailable';

export interface MailWorkspaceStatus {
  supported: boolean;
  status: MailWorkspaceBindingState;
  workspaceId: string | null;
  previousWorkspaceId?: string | null;
  environmentId?: string | null;
  title: string;
  directory: string;
  displayDirectory: string;
  defaultDirectory: string;
  directoryAvailable: boolean;
}

export interface MailWorkspaceSessionSummary {
  sessionId: string;
  title: string;
  blank: boolean;
  updatedAt?: string | null;
  running?: boolean;
}

export interface MailMessageSessionLink {
  messageId: string;
  sessionId: string;
  workspaceId: string;
  subjectSnapshot: string;
  updatedAt: string;
}

export interface MailSessionReference {
  sessionId: string;
  ready?: Promise<unknown>;
  release: () => void;
  [key: string]: unknown;
}

export interface MailEmbeddedChatState {
  open: boolean;
  sessionId: string | null;
  workspaceId: string | null;
  workspaceTitle: string;
  linkedMessageId: string | null;
  linkedFolderId: string | null;
  linkedSubject: string | null;
  pendingPrompt: string | null;
  pendingShortPrompt?: string | null;
  pendingReference?: MailReferenceInsert | null;
  pendingPromptNonce: number;
  resumed: boolean;
  sessionBlank?: boolean;
  status: 'idle' | 'loading' | 'ready' | 'recovery' | 'unavailable' | 'error';
  error: string | null;
}

export interface MailEmbeddedChatBridge {
  isAvailable(): boolean;
  retainSession(sessionId: string): MailSessionReference;
  releaseActiveSession(target?: MailSessionReference | null): void;
  connectWorkspace(workspaceId: string): Promise<string>;
  createSession(workspaceId: string): Promise<string>;
  openInMain(sessionId: string): boolean;
  editWorkspace(workspaceId: string): boolean;
  listWorkspaceSessions(workspaceId: string): MailWorkspaceSessionSummary[];
  getWorkspaceMeta(workspaceId: string): { title: string; directory: string | null } | null;
  subscribeWorkspaceSessions(listener: () => void): () => void;
  fillSessionDraft(
    reference: MailSessionReference,
    prompt: string | { prompt: string; shortPrompt?: string; reference?: MailReferenceInsert | null },
  ): Promise<'draft' | 'unavailable'>;
}

export type MailMessageMenuActionId =
  | 'toggle_read'
  | 'toggle_done'
  | 'snooze'
  | 'snooze_2h'
  | 'snooze_tomorrow9'
  | 'snooze_nextmon9'
  | 'handoff_new'
  | 'handoff_current'
  | 'extract_todos'
  | 'create_todo'
  | 'create_knowledge'
  | 'archive';

export type MailContextMenuDispatch = (actionId: MailMessageMenuActionId, item: MailListItem) => void;

export interface MailShortcutCatalogEntry {
  id: string;
  label: string;
  keys: string;
  scope: string;
  note?: string;
}

export interface MailLinkedContext {
  messageId: string;
  folderId?: string;
  subject: string;
  spamState?: 'clean' | 'spam' | 'unknown';
  fromEmail?: string | null;
}

export interface MailStoreSnapshot {
  initialized: boolean;
  iamDenied: boolean;
  offline: boolean;
  bootstrap: BootstrapSnapshot | null;
  safeListsVersion?: number;
  statusMessage: string;
  statusNonce?: number;
  toastItem?: MailToastItem | null;
  syncInFlight?: boolean;
  quickOverlayOpen?: boolean;
  pendingNavigation?: MailPendingNavigation | null;
  priorityUnreadCount?: number;
  outstandingCommitmentsCount?: number;
  relayBanner?: RelayBannerSnapshot | null;
  chatTurnTailReady?: boolean;
  globalToastMounted?: boolean;
  inputDockMounted?: boolean;
  handoffGuidance?: HandoffGuidance | null;
  linkedContext?: MailLinkedContext | null;
  rightPaneTarget?: RightPaneTarget | null;
  rightPaneOpen?: boolean;
  linkedContextBySession?: Record<string, MailLinkedContext>;
  rightPaneTargetBySession?: Record<string, RightPaneTarget>;
  handoffGuidanceBySession?: Record<string, HandoffGuidance>;
  rightPaneOpenBySession?: Record<string, boolean>;
  chatSendCard?: ChatSendCardState | null;
  chatSendCardBySession?: Record<string, ChatSendCardState>;
  mailWorkspace?: MailWorkspaceStatus | null;
  embeddedChat?: MailEmbeddedChatState;
}

/**
 * Pure P13 session-scoped selectors: when a non-empty `sessionId` is provided,
 * strictly read that session's entry without leaking state from other sessions.
 */
export function selectLinkedContext(
  snap: Pick<MailStoreSnapshot, 'linkedContext' | 'linkedContextBySession'>,
  sessionId?: string | null,
): MailLinkedContext | null {
  const sid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;
  if (sid) return snap.linkedContextBySession?.[sid] ?? null;
  return snap.linkedContext ?? null;
}

export function selectRightPaneTarget(
  snap: Pick<MailStoreSnapshot, 'rightPaneTarget' | 'rightPaneTargetBySession'>,
  sessionId?: string | null,
): RightPaneTarget | null {
  const sid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;
  if (sid) return snap.rightPaneTargetBySession?.[sid] ?? null;
  return snap.rightPaneTarget ?? null;
}

export function selectHandoffGuidance(
  snap: Pick<MailStoreSnapshot, 'handoffGuidance' | 'handoffGuidanceBySession'>,
  sessionId?: string | null,
): HandoffGuidance | null {
  const sid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;
  if (sid) return snap.handoffGuidanceBySession?.[sid] ?? null;
  return snap.handoffGuidance ?? null;
}

export function selectRightPaneOpen(
  snap: Pick<MailStoreSnapshot, 'rightPaneOpen' | 'rightPaneOpenBySession'>,
  sessionId?: string | null,
): boolean {
  const sid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;
  if (sid) return Boolean(snap.rightPaneOpenBySession?.[sid]);
  return Boolean(snap.rightPaneOpen);
}

export function selectChatSendCard(
  snap: Pick<MailStoreSnapshot, 'chatSendCard' | 'chatSendCardBySession'>,
  sessionId?: string | null,
): ChatSendCardState | null {
  const sid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : null;
  if (sid) return snap.chatSendCardBySession?.[sid] ?? null;
  return snap.chatSendCard ?? null;
}

export interface MailSharedStore {
  getSnapshot(): MailStoreSnapshot;
  subscribe(listener: () => void): () => void;
  refreshBootstrap(options?: { force?: boolean }): Promise<BootstrapSnapshot | null>;
  startAuth(revalidate?: boolean): Promise<void>;
  cancelAuth(): Promise<void>;
  announce(message: string): void;
  showToast?(item: Omit<MailToastItem, 'id'> | null): void;
  setSyncInFlight?(inFlight: boolean): void;
  setOffline(offline: boolean): void;
  setUnreadCount?(count: number | null): void;
  setActiveDraftCount?(count: number): void;
  setSummaryCounts?(counts: {
    priorityUnreadCount?: number;
    outstandingCommitmentsCount?: number;
    relayBanner?: RelayBannerSnapshot | null;
  }): void;
  setQuickOverlayOpen?(open: boolean): void;
  abortInFlightRequests?(): void;
  handleIamStateChange?(next: { signedIn: boolean; principalKey: string | null }): void;
  requestNavigation?(nav: MailPendingNavigation): void;
  consumeNavigation?(): MailPendingNavigation | null;
  openMailPanel?(): boolean;
  openChatView?(): boolean;
  openPeerPanel?(panelId: string): boolean;
  openRightPane?(target: RightPaneTarget, sessionId?: string | null, options?: { fallbackToMailPanel?: boolean }): boolean;
  toggleRightPane?(sessionId?: string | null): boolean;
  setRightPaneOpen?(open: boolean, sessionId?: string | null): void;
  getActiveSessionId?(): string | null;
  setLinkedContext?(ctx: MailLinkedContext | null, sessionId?: string | null): void;
  clearLinkedContext?(sessionId?: string | null): void;
  setChatSendCard?(card: ChatSendCardState | null, sessionId?: string | null): void;
  clearChatSendCard?(sessionId?: string | null): void;
  setGlobalToastMounted?(mounted: boolean): void;
  setInputDockMounted?(mounted: boolean): void;
  setHandoffGuidance?(guidance: HandoffGuidance | null, sessionId?: string | null): void;
  handoffToChatDraft?(
    input: string | { prompt: string; shortPrompt?: string; reference?: MailReferenceInsert | null },
  ): Promise<'draft' | 'clipboard' | 'unavailable'>;
  handoffToSession?(payload: MailHandoffPayload): Promise<'embedded' | 'session' | 'draft' | 'clipboard' | 'unavailable'>;
  refreshMailWorkspace?(): Promise<MailWorkspaceStatus | null>;
  ensureMailWorkspace?(): Promise<MailWorkspaceStatus | null>;
  recreateMailWorkspace?(): Promise<MailWorkspaceStatus | null>;
  openMailWorkspaceDirectory?(): Promise<boolean>;
  editMailWorkspaceProject?(workspaceId?: string | null): boolean;
  getMessageSessionLink?(messageId: string): Promise<MailMessageSessionLink | null>;
  bindMessageSessionLink?(input: {
    messageId: string;
    sessionId: string;
    workspaceId: string;
    subjectSnapshot?: string;
  }): Promise<MailMessageSessionLink | null>;
  setEmbeddedChatOpen?(open: boolean): void;
  notifySafeListsChanged?(): void;
  notifyResourceInvalidated?(scope?: {
    readonly kind?: 'message' | 'thread' | 'attachments' | 'summary';
    readonly messageId?: string;
  } | null): void;
  setEmbeddedChatState?(patch: Partial<MailEmbeddedChatState>): void;
  closeEmbeddedChat?(): void;
  updateEmbeddedLinkedContext?(ctx: MailLinkedContext | null): void;
  clearEmbeddedLinkedContext?(): void;
  claimSessionHandoff?(sessionId: string | null | undefined): MailHandoffPayload | null;
  consumeSessionHandoff?(sessionId: string | null | undefined): MailHandoffPayload | null;
  resolveAssistantTurnText?(
    sessionId: string | null | undefined,
    messageId: string,
  ): { text: string; isMailRelated: boolean } | null;
  openMessageContextMenu?(item: MailListItem, point: { x: number; y: number }): boolean;
  registerContextMenuDispatcher?(dispatch: MailContextMenuDispatch | null): () => void;
  getShortcutCatalog?(): MailShortcutCatalogEntry[];
  apiFetch<T>(
    path: string,
    init?: RequestInit,
  ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; code: string; details?: Record<string, unknown> }>;
  apiUpload?<T>(
    path: string,
    file: { name: string; type?: string; data: Blob | ArrayBuffer | Uint8Array },
  ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; code: string; details?: Record<string, unknown> }>;
}
