import * as React from 'react';
import {
  createSessionHandoffStore,
  injectPluginStyles,
  NEXT_SESSION_HANDOFF_KEY,
  PluginErrorBoundary,
  writeComposerDraft,
} from '@heluo/forge-ui/runtime';
import fuiTokensCss from '@heluo/forge-ui/tokens.css';
import fuiPatternsCss from '@heluo/forge-ui/patterns.css';
import MAIL_TOOL_NAMES_RAW from './shared/tool-names.json' with { type: 'json' };
import { App } from './ui/App.tsx';
import { AttachmentLightbox } from './ui/AttachmentLightbox.tsx';
import { BriefingDrawer } from './ui/BriefingDrawer.tsx';
import { BriefingScheduleCard } from './ui/BriefingScheduleCard.tsx';
import { Compose } from './ui/Compose.tsx';
import { ComposerCapsule } from './ui/ComposerCapsule.tsx';
import { DraftsPanel } from './ui/DraftsPanel.tsx';
import { FolderPicker } from './ui/FolderPicker.tsx';
import { GlobalSearchModal } from './ui/GlobalSearchModal.tsx';
import { GlobalToast } from './ui/GlobalToast.tsx';
import { IconBookRules, IconCheckCircle } from './ui/icons.tsx';
import { KnowledgeWorkbench, stripRawMarkdownSyntax } from './ui/KnowledgeWorkbench.tsx';
import { MailAuthOnboardingCard } from './ui/MailAuthOnboardingCard.tsx';
import {
  MAIL_CREATE_TODO_ACTION,
  MailActionCardBody,
  type MailActionCardBodyProps,
} from './ui/MailActionCardBody.tsx';
import {
  createMailAuthTurnDefinition,
  MAIL_AUTH_TURN_KEY,
  MailAuthTurnCard,
  mailAuthTurnDefinition,
  MailToolViewCard,
} from './ui/MailChatCards.tsx';
import { MailAssistantActions } from './ui/MailAssistantActions.tsx';
import { MailCompanionHeaderButton } from './ui/MailCompanionHeaderButton.tsx';
import { MailComposerDock } from './ui/MailComposerDock.tsx';
import { MailEmbeddedChatPane } from './ui/MailEmbeddedChatPane.tsx';
import { MailInputDock } from './ui/MailInputDock.tsx';
import { MailList } from './ui/MailList.tsx';
import { MailRightPane } from './ui/MailRightPane.tsx';
import { MailSendLifecycleCard } from './ui/MailSendLifecycleCard.tsx';
import {
  createMailCommandContribution,
  MAIL_COMMAND_NAME,
} from './ui/native-commands.ts';
import {
  MAIL_MESSAGE_MENU_TARGET,
  registerMailContextMenuProvider,
  type HostContextMenusService,
} from './ui/native-context-menu.ts';
import {
  readMailPanelReadonlyShortcuts,
  readMailShortcutCatalog,
  registerMailShortcuts,
  type HostShortcutsService,
} from './ui/native-shortcuts.ts';
import { purgeMailBrowserStorage } from './ui/storage-hygiene.ts';
import { createMailReferenceTriggerSource, MAIL_TRIGGER_SOURCE_NAME } from './ui/native-triggers.ts';
import {
  buildMailAttachmentsResourceUri,
  buildMailMessageResourceUri,
  buildMailThreadResourceUri,
  createMailResourceProvider,
  MAIL_RESOURCE_PROTOCOL,
  MAIL_SUMMARY_RESOURCE_URI,
  parseMailResourceUri,
  type MailResourceInvalidation,
  type MailResourceProvider,
} from './ui/mail-resources.ts';
import {
  MAIL_USER_TEXT_RULE_ID,
  MailUserTextReference,
  mailReferenceUserTextRule,
} from './ui/MailUserTextReference.tsx';
import {
  measureQuickOverlayAnchorElementRect,
  QuickOverlay,
  resolveQuickOverlayAnchorRect,
} from './ui/QuickOverlay.tsx';
import { Reader } from './ui/Reader.tsx';
import { RecallModal } from './ui/RecallModal.tsx';
import { RecipientPicker } from './ui/RecipientPicker.tsx';
import { Settings } from './ui/Settings.tsx';
import { SendJobStatus } from './ui/SendJobStatus.tsx';
import { TemplatesPanel } from './ui/TemplatesPanel.tsx';
import { TodayWorkbench } from './ui/TodayWorkbench.tsx';
import { TodosPanel } from './ui/TodosPanel.tsx';
import { useAnimatedPresence } from './ui/use-animated-presence.ts';
import { useFixedPopoverStyle } from './ui/use-fixed-popover-style.ts';
import { useInlineConfirm } from './ui/use-inline-confirm.ts';
import {
  resolveMailAccess,
  selectLinkedContext,
  selectRightPaneOpen,
  type BootstrapSnapshot,
  type ChatSendCardState,
  type HandoffGuidance,
  type MailContextMenuDispatch,
  type MailEmbeddedChatBridge,
  type MailEmbeddedChatState,
  type MailHandoffPayload,
  type MailLinkedContext,
  type MailListItem,
  type MailMessageSessionLink,
  type MailPendingNavigation,
  type MailReferenceInsert,
  type MailSessionReference,
  type MailSharedStore,
  type MailShortcutCatalogEntry,
  type MailStoreSnapshot,
  type MailWorkspaceSessionSummary,
  type MailWorkspaceStatus,
  type RightPaneTarget,
} from './ui/types.ts';
import tokensCss from './ui/styles/tokens.css';
import layoutCss from './ui/styles/layout.css';
import listReaderCss from './ui/styles/list-reader.css';
import composeCss from './ui/styles/compose.css';
import overlaysCss from './ui/styles/overlays.css';
import capsuleOverlayCss from './ui/styles/capsule-overlay.css';
import workbenchCss from './ui/styles/workbench.css';
import chatCardsCss from './ui/styles/chat-cards.css';

export const PLUGIN_ID = '@heluo/forge-plugin-mail';
export const MAIN_PANEL_KEY = 'forge-mail';
export const SETTINGS_SECTION_ORDER = 58;
export const SIDEBAR_ENTRY_ORDER = 30;
export const COMPOSER_CAPSULE_ORDER = 25;
export const INPUT_DOCK_ORDER = 10;
export const COMPOSER_DOCK_ORDER = 28;
export const HEADER_UTILITY_ORDER = 20;
export const ASSISTANT_ACTIONS_ORDER = 30;
export const QUICK_OVERLAY_ORDER = 80;
export const MAIL_AUTH_TURN_TAIL_ORDER = 42;
export const MAIL_INPUT_DOCK_ID = 'forge-mail-input-dock';
export const MAIL_DOCK_ID = 'forge-mail-dock';
export const HEADER_UTILITY_ID = 'forge-mail-companion';
export const ASSISTANT_ACTIONS_ID = 'forge-mail-assistant-actions';
export const MAIL_REF_ICON_SLOT = 'conversation.input.reference.icon';
export const MAIL_EMBEDDED_CONVERSATION_SLOT = 'forge.mail.embedded.conversation';
export const MAIL_WORKSPACE_MARK_SLOT = 'conversation.hero.workspace.mark';
export const MAIL_LOCALE_NS = 'forge-mail';
export const MAIL_LOCALE_DICT = {
  zh: {
    'entry.title': '小原邮件',
    'rightPane.title': '小原邮件',
    'dock.linkedPrefix': '关联：',
    'dock.removeLinked': '移除关联邮件',
  },
  en: {
    'entry.title': 'XiaoYuan Mail',
    'rightPane.title': 'XiaoYuan Mail',
    'dock.linkedPrefix': 'Linked: ',
    'dock.removeLinked': 'Remove linked message',
  },
};
export const MAIL_TOOL_NAMES = MAIL_TOOL_NAMES_RAW as unknown as readonly [
  'forge_mail_query',
  'forge_mail_read_context',
];
export const STYLE_PLUGIN_CSS = '@heluo/forge-plugin-mail/client.css';
const API_PREFIX = '/mail/v1';
const REACHABILITY_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000] as const;

/** Cordis service dependencies for the browser half. */
export const inject = ['slots', 'locale'];

/**
 * Insert the single plugin stylesheet. Returns its disposer only when this
 * module created the tag, so a co-mounted instance never removes a tag it does
 * not own. The `data-plugin-css` marker is the host-wide stylesheet contract.
 */
export function injectMailStyles(): (() => void) | null {
  return injectPluginStyles(
    PLUGIN_ID,
    STYLE_PLUGIN_CSS,
    [fuiTokensCss, fuiPatternsCss, tokensCss, layoutCss, listReaderCss, composeCss, overlaysCss, capsuleOverlayCss, workbenchCss, chatCardsCss].join('\n'),
  );
}

const NON_VISIBLE_ASSISTANT_PART_KINDS = new Set([
  'reasoning',
  'thinking',
  'thought',
  'redacted_thinking',
  'redacted-thinking',
  'tool_use',
  'tool-use',
  'tool_call',
  'tool-call',
  'tool_result',
  'tool-result',
  'step-start',
  'step_start',
]);

/**
 * Extract only user-visible assistant reply prose from DSH message content
 * parts or chat node blocks, strictly excluding model reasoning/thinking and
 * tool-call blocks.
 */
export function extractAssistantVisibleTextFromParts(parts: unknown): string {
  if (!Array.isArray(parts)) return '';
  return parts
    .map((part) => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object') return '';
      const rec = part as {
        type?: unknown;
        kind?: unknown;
        text?: unknown;
        content?: unknown;
        reasoning?: unknown;
        thinking?: unknown;
      };
      const rawKind = String(rec.kind ?? rec.type ?? '').trim().toLowerCase();
      if (rawKind && NON_VISIBLE_ASSISTANT_PART_KINDS.has(rawKind)) return '';
      if (!rawKind && (rec.reasoning === true || typeof rec.thinking === 'string')) return '';
      if (
        (rawKind === '' || rawKind === 'text' || rawKind === 'output_text')
        && typeof rec.text === 'string'
      ) {
        return rec.text;
      }
      if (Array.isArray(rec.content)) {
        return extractAssistantVisibleTextFromParts(rec.content);
      }
      return '';
    })
    .filter(Boolean)
    .join('\n')
    .trim();
}

/**
 * Normalize DSH ChatSnapshot into an iterable node list.
 * Supports ChatSnapshot where `snapshot.nodes` is a `Map`, as well
 * as array/entries/Map test fixtures.
 */
function toNodeArray(collection: unknown): unknown[] | null {
  if (Array.isArray(collection)) return collection;
  if (collection && typeof collection === 'object' && typeof (collection as { values?: unknown }).values === 'function') {
    try {
      return Array.from((collection as { values: () => Iterable<unknown> }).values());
    } catch {
      return null;
    }
  }
  return null;
}

export function extractChatSnapshotNodes(snap: unknown): unknown[] {
  const direct = toNodeArray(snap);
  if (direct) return direct;
  if (!snap || typeof snap !== 'object') return [];
  const rec = snap as { nodes?: unknown; entries?: unknown };
  return toNodeArray(rec.nodes) ?? toNodeArray(rec.entries) ?? [];
}

export interface MailSessionTargetDecisionInput {
  policy: 'auto' | 'new' | 'append_current';
  inMailPanel: boolean;
  messageId: string | null;
  linkedSessionId: string | null;
  currentEmbeddedSessionId: string | null;
  activeHostSessionId: string | null;
  workspaceSessions: MailWorkspaceSessionSummary[];
  hostSessionsById?: Record<string, { blank?: boolean } | undefined>;
}

export type MailSessionTargetDecision =
  | { action: 'reuse'; sessionId: string; resumed: boolean; bindMessageLink: boolean }
  | { action: 'reuse_active_draft'; sessionId: string; resumed: boolean; bindMessageLink: boolean }
  | { action: 'create_new'; bindMessageLink: boolean };

/**
 * Unified 3-tier session selection policy for all "小原" entry points:
 * 1. Explicit `new` -> always create a fresh session.
 * 2. Explicit `append_current` -> reuse active session when available.
 * 3. Default `auto`:
 *    - Same email with existing unarchived linked session -> resume it.
 *    - Current/latest blank session (`blank === true`) -> reuse in place (zero orphan blanks).
 *    - Different email or global prompt while existing sessions are non-blank -> create clean new session.
 */
export function resolveMailSessionTargetDecision(
  input: MailSessionTargetDecisionInput,
): MailSessionTargetDecision {
  const {
    policy,
    inMailPanel,
    messageId,
    linkedSessionId,
    currentEmbeddedSessionId,
    activeHostSessionId,
    workspaceSessions,
    hostSessionsById,
  } = input;
  const hasMessage = Boolean(messageId);
  const wsById = new Map<string, MailWorkspaceSessionSummary>();
  for (const s of workspaceSessions) {
    if (s?.sessionId) wsById.set(s.sessionId, s);
  }
  const isBlankSession = (sid: string | null): boolean => {
    if (!sid) return false;
    const fromWs = wsById.get(sid);
    if (fromWs) return Boolean(fromWs.blank);
    const fromHost = hostSessionsById?.[sid];
    return Boolean(fromHost?.blank);
  };

  if (policy === 'new') {
    return { action: 'create_new', bindMessageLink: hasMessage };
  }

  if (policy === 'append_current') {
    if (inMailPanel) {
      if (currentEmbeddedSessionId && wsById.has(currentEmbeddedSessionId)) {
        return {
          action: 'reuse',
          sessionId: currentEmbeddedSessionId,
          resumed: !isBlankSession(currentEmbeddedSessionId),
          bindMessageLink: false,
        };
      }
    } else if (activeHostSessionId) {
      return {
        action: 'reuse_active_draft',
        sessionId: activeHostSessionId,
        resumed: !isBlankSession(activeHostSessionId),
        bindMessageLink: false,
      };
    }
  }

  // Tier 1: Same-message continuity across workbench and overlay.
  if (hasMessage && linkedSessionId && wsById.has(linkedSessionId)) {
    return {
      action: 'reuse',
      sessionId: linkedSessionId,
      resumed: true,
      bindMessageLink: false,
    };
  }

  // Tier 2: Reuse an already-open or workspace blank session in place.
  if (inMailPanel) {
    if (currentEmbeddedSessionId && isBlankSession(currentEmbeddedSessionId)) {
      return {
        action: 'reuse',
        sessionId: currentEmbeddedSessionId,
        resumed: false,
        bindMessageLink: hasMessage,
      };
    }
    const existingBlank = workspaceSessions.find((s) => s?.blank === true && Boolean(s.sessionId));
    if (existingBlank) {
      return {
        action: 'reuse',
        sessionId: existingBlank.sessionId,
        resumed: false,
        bindMessageLink: hasMessage,
      };
    }
  } else if (activeHostSessionId && isBlankSession(activeHostSessionId)) {
    return {
      action: 'reuse_active_draft',
      sessionId: activeHostSessionId,
      resumed: false,
      bindMessageLink: hasMessage,
    };
  }

  // Tier 3: Isolate new email or global prompt in a clean new session.
  return { action: 'create_new', bindMessageLink: hasMessage };
}

export function createMailStore(
  apiBase = API_PREFIX,
  hooks: {
    openMailPanel?: () => boolean;
    openChatView?: () => boolean;
    openPeerPanel?: (panelId: string) => boolean;
    openRightPane?: (target: RightPaneTarget, sessionId?: string | null) => boolean;
    scheduleOpenRightPane?: (target: RightPaneTarget, sessionId: string) => boolean;
    getActiveSessionId?: () => string | null;
    toggleRightPane?: (sessionId?: string | null) => boolean;
    handoffToChatDraft?: (
      input: string | { prompt: string; shortPrompt?: string; reference?: MailReferenceInsert | null },
    ) => Promise<'draft' | 'clipboard' | 'unavailable'>;
    handoffToSession?: (payload: MailHandoffPayload) => Promise<'embedded' | 'session' | 'draft' | 'clipboard' | 'unavailable'>;
    consumeSessionHandoff?: (sessionId: string | null | undefined) => MailHandoffPayload | null;
    editMailWorkspaceProject?: (workspaceId: string) => boolean;
    onEmbeddedChatTeardown?: () => void;
    onResourcesTeardown?: () => void;
    onResourcesSync?: () => void;
    onResourcesChanged?: (scope?: MailResourceInvalidation | null) => void;
    resolveAssistantTurnText?: (sessionId: string | null | undefined, messageId: string) => { text: string; isMailRelated: boolean } | null;
    openMessageContextMenu?: (item: MailListItem, point: { x: number; y: number }) => boolean;
    registerContextMenuDispatcher?: (dispatch: MailContextMenuDispatch | null) => () => void;
    getShortcutCatalog?: () => MailShortcutCatalogEntry[];
  } = {},
): MailSharedStore {
  const fallbackHandoffStore = createSessionHandoffStore<MailHandoffPayload>();
  const emptyEmbeddedChatState: MailEmbeddedChatState = {
    open: false,
    sessionId: null,
    workspaceId: null,
    workspaceTitle: '小原邮件工作区',
    linkedMessageId: null,
    linkedFolderId: null,
    linkedSubject: null,
    pendingPrompt: null,
    pendingShortPrompt: null,
    pendingReference: null,
    pendingPromptNonce: 0,
    resumed: false,
    sessionBlank: false,
    status: 'idle',
    error: null,
  };
  let snapshot: MailStoreSnapshot = {
    initialized: false,
    iamDenied: false,
    offline: false,
    bootstrap: null,
    statusMessage: '',
    statusNonce: 0,
    toastItem: null,
    syncInFlight: false,
    quickOverlayOpen: false,
    pendingNavigation: null,
    globalToastMounted: false,
    inputDockMounted: false,
    handoffGuidance: null,
    linkedContext: null,
    rightPaneTarget: null,
    rightPaneOpen: false,
    linkedContextBySession: {},
    rightPaneTargetBySession: {},
    handoffGuidanceBySession: {},
    rightPaneOpenBySession: {},
    chatSendCard: null,
    chatSendCardBySession: {},
    mailWorkspace: null,
    embeddedChat: { ...emptyEmbeddedChatState },
  };
  const listeners = new Set<() => void>();
  const emptySessionState = {
    linkedContext: null,
    rightPaneTarget: null,
    handoffGuidance: null,
    rightPaneOpen: false,
    linkedContextBySession: {} as Record<string, MailLinkedContext>,
    rightPaneTargetBySession: {} as Record<string, RightPaneTarget>,
    handoffGuidanceBySession: {} as Record<string, HandoffGuidance>,
    rightPaneOpenBySession: {} as Record<string, boolean>,
    chatSendCard: null as ChatSendCardState | null,
    chatSendCardBySession: {} as Record<string, ChatSendCardState>,
    mailWorkspace: null as MailWorkspaceStatus | null,
    embeddedChat: { ...emptyEmbeddedChatState },
  };
  const normSid = (sid: string | null | undefined): string | null => (
    typeof sid === 'string' && sid.trim() ? sid.trim() : null
  );

  function emit(patch: Partial<MailStoreSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  }

  function clampRemoteCapabilities(caps: BootstrapSnapshot['capabilities']): BootstrapSnapshot['capabilities'] {
    return {
      ...caps,
      supportsSentLookup: false,
      supportsOab: false,
      supportsReadState: false,
      supportsAttachmentDownload: false,
      supportsRecall: false,
    };
  }

  let bootstrapInFlight: Promise<BootstrapSnapshot | null> | null = null;
  let bootstrapSeq = 0;
  let inputDockMountCount = 0;
  const activeFetchControllers = new Set<AbortController>();

  function abortInFlightRequests() {
    bootstrapSeq += 1;
    bootstrapInFlight = null;
    for (const controller of [...activeFetchControllers]) {
      try {
        controller.abort();
      } catch {
        // Ignore abort errors.
      }
    }
    activeFetchControllers.clear();
  }

  function applyApiErrorState(code: string, details?: Record<string, unknown>) {
    if (code === 'IAM_DENIED') {
      abortInFlightRequests();
      hooks.onEmbeddedChatTeardown?.();
      hooks.onResourcesTeardown?.();
      fallbackHandoffStore.clear();
      purgeMailBrowserStorage(null);
      emit({
        iamDenied: true,
        statusMessage: '',
        ...emptySessionState,
        pendingNavigation: null,
        quickOverlayOpen: false,
        priorityUnreadCount: 0,
        outstandingCommitmentsCount: 0,
        relayBanner: null,
        ...(snapshot.bootstrap
          ? {
            bootstrap: {
              ...snapshot.bootstrap,
              bound: false,
              localReadOnly: false,
              account: null,
              settings: null,
              unreadCount: null,
              activeDraftCount: 0,
              capabilities: clampRemoteCapabilities(snapshot.bootstrap.capabilities),
              auth: {
                state: 'needs-login',
                email: null,
                reason: 'initial',
                lastVerifiedAt: null,
              },
            },
          }
          : {}),
      });
      return;
    }
    if (!snapshot.bootstrap) return;
    if (code === 'SESSION_EXPIRED') {
      emit({
        bootstrap: {
          ...snapshot.bootstrap,
          bound: false,
          localReadOnly: Boolean(snapshot.bootstrap.bound || snapshot.bootstrap.localReadOnly),
          capabilities: clampRemoteCapabilities(snapshot.bootstrap.capabilities),
          auth: {
            ...snapshot.bootstrap.auth,
            state: 'needs-login',
            reason: 'session-expired',
          },
        },
      });
      void refreshBootstrap();
      return;
    }
    if (code === 'MAIL_NOT_BOUND') {
      const reason = typeof details?.reason === 'string' ? details.reason : null;
      if (reason === 'account-mismatch' || reason === 'email-unmapped' || reason === 'config-missing') {
        hooks.onResourcesTeardown?.();
        fallbackHandoffStore.clear();
        purgeMailBrowserStorage(null);
      }
      if (
        reason === 'account-mismatch'
        || reason === 'email-unmapped'
        || reason === 'config-missing'
      ) {
        emit({
          statusMessage: '',
          ...emptySessionState,
          pendingNavigation: null,
          quickOverlayOpen: false,
          priorityUnreadCount: 0,
          outstandingCommitmentsCount: 0,
          relayBanner: null,
          bootstrap: {
            ...snapshot.bootstrap,
            bound: false,
            localReadOnly: false,
            account: null,
            settings: null,
            unreadCount: null,
            activeDraftCount: 0,
            capabilities: clampRemoteCapabilities(snapshot.bootstrap.capabilities),
            auth: {
              ...snapshot.bootstrap.auth,
              state: 'unavailable',
              reason,
              lastVerifiedAt: null,
            },
          },
        });
      } else if (reason === 'initial') {
        if (!snapshot.bootstrap.bound && snapshot.bootstrap.localReadOnly === true) {
          // Stay in local read-only mode without tearing down resources or looping /bootstrap.
          return;
        }
        hooks.onResourcesTeardown?.();
        emit({
          ...emptySessionState,
          pendingNavigation: null,
          quickOverlayOpen: false,
          priorityUnreadCount: 0,
          outstandingCommitmentsCount: 0,
          relayBanner: null,
          bootstrap: {
            ...snapshot.bootstrap,
            bound: false,
            localReadOnly: false,
            account: null,
            settings: null,
            unreadCount: null,
            activeDraftCount: 0,
            capabilities: clampRemoteCapabilities(snapshot.bootstrap.capabilities),
            auth: {
              ...snapshot.bootstrap.auth,
              state: 'needs-login',
              reason: 'initial',
            },
          },
        });
        void refreshBootstrap();
      } else if (reason === 'transport-unavailable') {
        const nextState = details?.authState === 'needs-login' ? 'needs-login' : 'unavailable';
        emit({
          bootstrap: {
            ...snapshot.bootstrap,
            bound: false,
            localReadOnly: Boolean(snapshot.bootstrap.bound || snapshot.bootstrap.localReadOnly),
            capabilities: clampRemoteCapabilities(snapshot.bootstrap.capabilities),
            auth: {
              ...snapshot.bootstrap.auth,
              state: nextState,
              reason,
              lastVerifiedAt: null,
            },
          },
        });
        void refreshBootstrap();
      } else if (
        reason === 'session-expired'
        || reason === 'cancelled'
        || reason === 'timeout'
        || reason === 'network'
      ) {
        emit({
          bootstrap: {
            ...snapshot.bootstrap,
            bound: false,
            localReadOnly: Boolean(snapshot.bootstrap.bound || snapshot.bootstrap.localReadOnly),
            capabilities: clampRemoteCapabilities(snapshot.bootstrap.capabilities),
            auth: {
              ...snapshot.bootstrap.auth,
              state: 'needs-login',
              reason,
            },
          },
        });
        void refreshBootstrap();
      }
    }
  }

  async function apiFetch<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; code: string; details?: Record<string, unknown> }> {
    const method = (init.method ?? 'GET').toUpperCase();
    const headers: Record<string, string> = {
      ...(init.headers as Record<string, string> | undefined),
    };
    if (method !== 'GET' && method !== 'HEAD') {
      headers['content-type'] = 'application/json';
      headers['x-heluo-mail'] = '1';
    }
    let response: Response;
    let text: string;
    const reqController = typeof AbortController === 'function' ? new AbortController() : null;
    const callerSignal = init.signal ?? null;
    const onCallerAbort = () => {
      try { reqController?.abort(callerSignal?.reason); } catch { /* ignore */ }
    };
    if (reqController) {
      activeFetchControllers.add(reqController);
      if (callerSignal?.aborted) onCallerAbort();
      else callerSignal?.addEventListener?.('abort', onCallerAbort, { once: true });
    }
    try {
      response = await fetch(`${apiBase}${path}`, {
        ...init,
        method,
        headers,
        credentials: 'same-origin',
        ...(reqController ? { signal: reqController.signal } : {}),
      });
      text = await response.text();
    } catch {
      return { ok: false, status: 0, code: reqController?.signal.aborted ? 'ABORTED' : 'TRANSPORT_UNAVAILABLE' };
    } finally {
      if (reqController) {
        activeFetchControllers.delete(reqController);
        callerSignal?.removeEventListener?.('abort', onCallerAbort);
      }
    }
    let parsed: Record<string, unknown> = {};
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = {};
      }
    }
    if (!response.ok) {
      const errObj = parsed.error as { code?: string; details?: Record<string, unknown> } | undefined;
      const code = typeof errObj?.code === 'string' ? errObj.code : 'TRANSPORT_UNAVAILABLE';
      const details = errObj?.details && typeof errObj.details === 'object' ? errObj.details : undefined;
      applyApiErrorState(code, details);
      return { ok: false, status: response.status, code, ...(details ? { details } : {}) };
    }
    return { ok: true, status: response.status, data: parsed as T };
  }

  async function refreshBootstrap(options?: { force?: boolean }): Promise<BootstrapSnapshot | null> {
    if (bootstrapInFlight && !options?.force) return bootstrapInFlight;
    const seq = ++bootstrapSeq;
    const run = (async (): Promise<BootstrapSnapshot | null> => {
      const prevAccountId = snapshot.bootstrap?.account?.accountId ?? null;
      const res = await apiFetch<BootstrapSnapshot>('/bootstrap');
      if (seq !== bootstrapSeq) return null;
      if (!res.ok) {
        emit({ initialized: true });
        return null;
      }
      const nextAccess = resolveMailAccess({ iamDenied: false, bootstrap: res.data });
      const accountChanged = prevAccountId !== null && prevAccountId !== nextAccess.accountId;
      if (!nextAccess.canBrowseLocal || accountChanged) {
        hooks.onEmbeddedChatTeardown?.();
        hooks.onResourcesTeardown?.();
        fallbackHandoffStore.clear();
        if (accountChanged) purgeMailBrowserStorage(prevAccountId);
        if (!nextAccess.canBrowseLocal) purgeMailBrowserStorage(null);
      }
      const nextPatch: Partial<MailStoreSnapshot> = {
        initialized: true,
        iamDenied: false,
        bootstrap: res.data,
        ...(!nextAccess.canBrowseLocal || accountChanged
          ? {
            ...emptySessionState,
            pendingNavigation: null,
            quickOverlayOpen: false,
          }
          : {}),
      };
      if (typeof res.data.priorityUnreadCount === 'number') {
        nextPatch.priorityUnreadCount = Math.max(0, Math.trunc(res.data.priorityUnreadCount));
      }
      if (typeof res.data.outstandingCommitmentsCount === 'number') {
        nextPatch.outstandingCommitmentsCount = Math.max(0, Math.trunc(res.data.outstandingCommitmentsCount));
      }
      if (res.data.relayBanner !== undefined) {
        nextPatch.relayBanner = res.data.relayBanner ?? null;
      }
      emit(nextPatch);
      if (nextAccess.canBrowseLocal) {
        hooks.onResourcesSync?.();
        hooks.onResourcesChanged?.({ kind: 'summary' });
      }
      return res.data;
    })();
    bootstrapInFlight = run;
    try {
      return await run;
    } finally {
      if (bootstrapInFlight === run) bootstrapInFlight = null;
    }
  }

  async function postAuthAction(path: '/auth/start' | '/auth/cancel', body: Record<string, unknown> = {}): Promise<void> {
    const res = await apiFetch<{ auth: BootstrapSnapshot['auth'] }>(path, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (res.ok && snapshot.bootstrap) {
      const nextAuth = res.data.auth;
      const isHardUnavailable = nextAuth.state === 'unavailable' && nextAuth.reason !== 'transport-unavailable';
      if (nextAuth.state === 'connected') {
        emit({
          bootstrap: {
            ...snapshot.bootstrap,
            bound: true,
            localReadOnly: false,
            auth: nextAuth,
          },
        });
        await refreshBootstrap();
        return;
      }
      if (isHardUnavailable) {
        hooks.onEmbeddedChatTeardown?.();
        hooks.onResourcesTeardown?.();
        fallbackHandoffStore.clear();
        purgeMailBrowserStorage(null);
      }
      emit({
        ...(isHardUnavailable
          ? {
            statusMessage: '',
            ...emptySessionState,
            pendingNavigation: null,
            quickOverlayOpen: false,
            priorityUnreadCount: 0,
            outstandingCommitmentsCount: 0,
            relayBanner: null,
          }
          : {}),
        bootstrap: {
          ...snapshot.bootstrap,
          bound: false,
          localReadOnly: isHardUnavailable ? false : Boolean(snapshot.bootstrap.localReadOnly),
          ...(isHardUnavailable ? { account: null, settings: null, unreadCount: null, activeDraftCount: 0 } : {}),
          capabilities: clampRemoteCapabilities(snapshot.bootstrap.capabilities),
          auth: nextAuth,
        },
      });
      await refreshBootstrap();
    } else {
      if (!res.ok && path === '/auth/start' && res.code === 'TRANSPORT_UNAVAILABLE') {
        emit({
          statusMessage: '当前网络或邮件服务暂不可用，请检查办公网络或 VPN 后重试。',
          statusNonce: (snapshot.statusNonce ?? 0) + 1,
        });
      }
      await refreshBootstrap();
    }
  }

  const startAuth = (revalidate = false): Promise<void> => postAuthAction(
    '/auth/start',
    revalidate ? { revalidate: true } : {},
  );
  const cancelAuth = (): Promise<void> => postAuthAction('/auth/cancel');

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refreshBootstrap,
    startAuth,
    cancelAuth,
    announce(message) {
      emit({
        statusMessage: message,
        statusNonce: (snapshot.statusNonce ?? 0) + 1,
        toastItem: message
          ? { id: `toast_${(snapshot.statusNonce ?? 0) + 1}`, kind: 'info', message, expiresAt: Date.now() + 3500 }
          : null,
      });
    },
    showToast(item) {
      const nonce = (snapshot.statusNonce ?? 0) + 1;
      if (!item) {
        emit({ statusMessage: '', toastItem: null, statusNonce: nonce });
        return;
      }
      emit({
        statusMessage: item.message,
        statusNonce: nonce,
        toastItem: {
          ...item,
          id: `toast_${nonce}`,
        },
      });
    },
    setSyncInFlight(inFlight) {
      const next = Boolean(inFlight);
      if (Boolean(snapshot.syncInFlight) !== next) {
        emit({ syncInFlight: next });
        if (!next) hooks.onResourcesChanged?.();
      }
    },
    setOffline(offline) {
      if (snapshot.offline !== offline) emit({ offline });
    },
    setUnreadCount(count) {
      if (!snapshot.bootstrap) return;
      if (snapshot.bootstrap.unreadCount === count) return;
      emit({
        bootstrap: {
          ...snapshot.bootstrap,
          unreadCount: count,
        },
      });
      hooks.onResourcesChanged?.({ kind: 'summary' });
    },
    setActiveDraftCount(count) {
      if (!snapshot.bootstrap) return;
      const safeCount = Math.max(0, Math.trunc(Number.isFinite(count) ? count : 0));
      if (snapshot.bootstrap.activeDraftCount === safeCount) return;
      emit({
        bootstrap: {
          ...snapshot.bootstrap,
          activeDraftCount: safeCount,
        },
      });
      hooks.onResourcesChanged?.({ kind: 'summary' });
    },
    setSummaryCounts(counts) {
      const patch: Partial<MailStoreSnapshot> = {};
      if (typeof counts.priorityUnreadCount === 'number' && Number.isFinite(counts.priorityUnreadCount)) {
        const nextPrio = Math.max(0, Math.trunc(counts.priorityUnreadCount));
        if (snapshot.priorityUnreadCount !== nextPrio) patch.priorityUnreadCount = nextPrio;
      }
      if (typeof counts.outstandingCommitmentsCount === 'number' && Number.isFinite(counts.outstandingCommitmentsCount)) {
        const nextCommit = Math.max(0, Math.trunc(counts.outstandingCommitmentsCount));
        if (snapshot.outstandingCommitmentsCount !== nextCommit) patch.outstandingCommitmentsCount = nextCommit;
      }
      if (counts.relayBanner !== undefined) {
        const prevKey = snapshot.relayBanner ? `${snapshot.relayBanner.kind}:${snapshot.relayBanner.id}:${snapshot.relayBanner.state}` : '';
        const nextKey = counts.relayBanner ? `${counts.relayBanner.kind}:${counts.relayBanner.id}:${counts.relayBanner.state}` : '';
        if (prevKey !== nextKey) patch.relayBanner = counts.relayBanner ?? null;
      }
      if (Object.keys(patch).length > 0) {
        emit(patch);
        hooks.onResourcesChanged?.({ kind: 'summary' });
      }
    },
    setQuickOverlayOpen(open) {
      const next = Boolean(open);
      if (Boolean(snapshot.quickOverlayOpen) === next) return;
      emit({ quickOverlayOpen: next });
    },
    abortInFlightRequests,
    handleIamStateChange(next) {
      if (!next?.signedIn) {
        applyApiErrorState('IAM_DENIED');
      }
    },
    requestNavigation(nav: MailPendingNavigation) {
      emit({ pendingNavigation: nav ?? null });
    },
    consumeNavigation() {
      const current = snapshot.pendingNavigation ?? null;
      if (current !== null) emit({ pendingNavigation: null });
      return current;
    },
    openMailPanel() {
      if (typeof hooks.openMailPanel === 'function' && hooks.openMailPanel()) return true;
      emit({ statusMessage: '请点击左侧栏“小原邮件”入口查看' });
      return false;
    },
    openChatView() {
      if (typeof hooks.openChatView === 'function' && hooks.openChatView()) return true;
      emit({ statusMessage: '请点击左侧栏主对话入口返回' });
      return false;
    },
    openPeerPanel(panelId: string) {
      if (typeof hooks.openPeerPanel === 'function' && hooks.openPeerPanel(panelId)) return true;
      emit({ statusMessage: '目标工作台暂未启用或无法跳转' });
      return false;
    },
    openRightPane(target, sessionId, options) {
      const sid = normSid(sessionId) ?? normSid(hooks.getActiveSessionId?.());
      if (sid) {
        emit({
          rightPaneTargetBySession: { ...(snapshot.rightPaneTargetBySession ?? {}), [sid]: target },
        });
      } else {
        emit({ rightPaneTarget: target });
      }
      if (typeof hooks.openRightPane === 'function' && hooks.openRightPane(target, sid)) {
        return true;
      }
      if (options?.fallbackToMailPanel === false) {
        if (sid && typeof hooks.scheduleOpenRightPane === 'function' && hooks.scheduleOpenRightPane(target, sid)) {
          return false;
        }
        emit({ statusMessage: '目标对话暂不可用，请切换至对应会话或打开“小原邮件”工作台查看' });
        return false;
      }
      emit({
        pendingNavigation: target.mode === 'compose'
          ? (target.draftId ? { view: 'mail', draftId: target.draftId } : { view: 'mail', openComposeNew: true })
          : target.mode === 'reply' && target.messageId
            ? { view: 'mail', composeReplyMessageId: target.messageId }
            : (target.messageId
              ? { view: 'mail', messageId: target.messageId, ...(target.folderId ? { folderId: target.folderId } : {}) }
              : { view: 'mail' }),
      });
      if (typeof hooks.openMailPanel === 'function' && hooks.openMailPanel()) return false;
      emit({ statusMessage: '请点击左侧栏“小原邮件”入口查看' });
      return false;
    },
    toggleRightPane(sessionId) {
      const sid = normSid(sessionId) ?? normSid(hooks.getActiveSessionId?.());
      const scopedTarget = sid ? snapshot.rightPaneTargetBySession?.[sid] : snapshot.rightPaneTarget;
      const linked = selectLinkedContext(snapshot, sid);
      if (!selectRightPaneOpen(snapshot, sid) && !scopedTarget && linked?.messageId) {
        const seeded: RightPaneTarget = {
          mode: 'read',
          messageId: linked.messageId,
          ...(linked.folderId ? { folderId: linked.folderId } : {}),
        };
        if (sid) {
          emit({ rightPaneTargetBySession: { ...(snapshot.rightPaneTargetBySession ?? {}), [sid]: seeded } });
        } else {
          emit({ rightPaneTarget: seeded });
        }
      }
      if (typeof hooks.toggleRightPane === 'function' && hooks.toggleRightPane(sid)) return true;
      if (typeof hooks.openMailPanel === 'function' && hooks.openMailPanel()) {
        emit({ statusMessage: '右侧伴读栏暂不可用，已切换至“小原邮件”工作台' });
        return true;
      }
      emit({ statusMessage: '请点击左侧栏“小原邮件”入口查看' });
      return false;
    },
    setRightPaneOpen(open, sessionId) {
      const next = Boolean(open);
      const sid = normSid(sessionId);
      if (sid) {
        if (Boolean(snapshot.rightPaneOpenBySession?.[sid]) === next) return;
        emit({ rightPaneOpenBySession: { ...(snapshot.rightPaneOpenBySession ?? {}), [sid]: next } });
        return;
      }
      if (Boolean(snapshot.rightPaneOpen) !== next) emit({ rightPaneOpen: next });
    },
    getActiveSessionId() {
      return typeof hooks.getActiveSessionId === 'function' ? (hooks.getActiveSessionId() ?? null) : null;
    },
    setLinkedContext(ctx, sessionId) {
      const sid = normSid(sessionId);
      if (sid) {
        const nextMap = { ...(snapshot.linkedContextBySession ?? {}) };
        if (ctx) nextMap[sid] = ctx;
        else delete nextMap[sid];
        emit({ linkedContextBySession: nextMap });
        return;
      }
      emit({ linkedContext: ctx ?? null });
    },
    clearLinkedContext(sessionId) {
      const sid = normSid(sessionId);
      if (sid) {
        if (!snapshot.linkedContextBySession?.[sid]) return;
        const nextMap = { ...snapshot.linkedContextBySession };
        delete nextMap[sid];
        emit({ linkedContextBySession: nextMap });
        return;
      }
      if (snapshot.linkedContext !== null) emit({ linkedContext: null });
    },
    setChatSendCard(card, sessionId) {
      const sid = normSid(sessionId) ?? normSid(hooks.getActiveSessionId?.());
      if (sid) {
        const nextMap = { ...(snapshot.chatSendCardBySession ?? {}) };
        if (card) nextMap[sid] = card;
        else delete nextMap[sid];
        emit({ chatSendCardBySession: nextMap });
        return;
      }
      emit({ chatSendCard: card ?? null });
    },
    clearChatSendCard(sessionId) {
      const sid = normSid(sessionId) ?? normSid(hooks.getActiveSessionId?.());
      if (sid) {
        if (!snapshot.chatSendCardBySession?.[sid]) return;
        const nextMap = { ...snapshot.chatSendCardBySession };
        delete nextMap[sid];
        emit({ chatSendCardBySession: nextMap });
        return;
      }
      if (snapshot.chatSendCard !== null) emit({ chatSendCard: null });
    },
    setGlobalToastMounted(mounted) {
      const next = Boolean(mounted);
      if (Boolean(snapshot.globalToastMounted) !== next) emit({ globalToastMounted: next });
    },
    setInputDockMounted(mounted) {
      inputDockMountCount = Math.max(0, inputDockMountCount + (mounted ? 1 : -1));
      const next = inputDockMountCount > 0;
      if (Boolean(snapshot.inputDockMounted) !== next) emit({ inputDockMounted: next });
    },
    setHandoffGuidance(guidance, sessionId) {
      const next = guidance && guidance.text ? guidance : null;
      const sid = normSid(sessionId);
      if (sid) {
        const prev = snapshot.handoffGuidanceBySession?.[sid] ?? null;
        if (prev === next) return;
        if (prev && next && prev.text === next.text && prev.messageId === next.messageId && prev.folderId === next.folderId) {
          return;
        }
        const nextMap = { ...(snapshot.handoffGuidanceBySession ?? {}) };
        if (next) nextMap[sid] = next;
        else delete nextMap[sid];
        emit({ handoffGuidanceBySession: nextMap });
        return;
      }
      const prev = snapshot.handoffGuidance ?? null;
      if (prev === next) return;
      if (prev && next && prev.text === next.text && prev.messageId === next.messageId && prev.folderId === next.folderId) {
        return;
      }
      emit({ handoffGuidance: next });
    },
    async handoffToChatDraft(
      input: string | { prompt: string; shortPrompt?: string; reference?: MailReferenceInsert | null },
    ) {
      if (typeof hooks.handoffToChatDraft === 'function') {
        return hooks.handoffToChatDraft(input);
      }
      const text = typeof input === 'string' ? input : String(input?.prompt ?? '');
      return writeComposerDraft(null, text);
    },
    async handoffToSession(payload: MailHandoffPayload) {
      if (typeof hooks.handoffToSession === 'function') {
        return hooks.handoffToSession(payload);
      }
      if (!payload?.prompt || snapshot.iamDenied) return 'unavailable';
      fallbackHandoffStore.register(NEXT_SESSION_HANDOFF_KEY, payload);
      if (payload.guidanceText) emit({ handoffGuidance: { text: payload.guidanceText, ...(payload.messageId ? { messageId: payload.messageId } : {}), ...(payload.folderId ? { folderId: payload.folderId } : {}) } });
      return writeComposerDraft(null, payload.prompt);
    },
    async refreshMailWorkspace() {
      const res = await apiFetch<MailWorkspaceStatus>('/workspace');
      if (!res.ok) return null;
      emit({
        mailWorkspace: res.data,
        embeddedChat: {
          ...(snapshot.embeddedChat ?? emptyEmbeddedChatState),
          workspaceId: res.data.workspaceId,
          workspaceTitle: res.data.title || '小原邮件工作区',
          ...(res.data.status === 'deleted_by_user' ? { status: 'recovery' as const, sessionId: null } : {}),
        },
      });
      return res.data;
    },
    async ensureMailWorkspace() {
      const res = await apiFetch<MailWorkspaceStatus>('/workspace/ensure', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!res.ok) return null;
      emit({
        mailWorkspace: res.data,
        embeddedChat: {
          ...(snapshot.embeddedChat ?? emptyEmbeddedChatState),
          workspaceId: res.data.workspaceId,
          workspaceTitle: res.data.title || '小原邮件工作区',
          ...(res.data.status === 'deleted_by_user' ? { status: 'recovery' as const, sessionId: null } : {}),
        },
      });
      return res.data;
    },
    async recreateMailWorkspace() {
      const res = await apiFetch<MailWorkspaceStatus>('/workspace/recreate', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!res.ok) return null;
      emit({
        mailWorkspace: res.data,
        embeddedChat: {
          ...(snapshot.embeddedChat ?? emptyEmbeddedChatState),
          workspaceId: res.data.workspaceId,
          workspaceTitle: res.data.title || '小原邮件工作区',
          status: res.data.status === 'ready' ? 'idle' : 'unavailable',
          error: null,
        },
      });
      return res.data;
    },
    async openMailWorkspaceDirectory() {
      const res = await apiFetch<{ ok: boolean }>('/workspace/open-directory', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      return res.ok && res.data.ok === true;
    },
    editMailWorkspaceProject(workspaceId) {
      const targetId = normSid(workspaceId) ?? normSid(snapshot.mailWorkspace?.workspaceId);
      if (!targetId || typeof hooks.editMailWorkspaceProject !== 'function') return false;
      return hooks.editMailWorkspaceProject(targetId);
    },
    async getMessageSessionLink(messageId: string) {
      const mid = typeof messageId === 'string' ? messageId.trim() : '';
      if (!mid) return null;
      const res = await apiFetch<{ item: MailMessageSessionLink | null }>(`/workspace/sessions?messageId=${encodeURIComponent(mid)}`);
      return res.ok ? (res.data.item ?? null) : null;
    },
    async bindMessageSessionLink(input) {
      const res = await apiFetch<{ item: MailMessageSessionLink }>('/workspace/sessions', {
        method: 'POST',
        body: JSON.stringify(input),
      });
      return res.ok ? (res.data.item ?? null) : null;
    },
    setEmbeddedChatOpen(open) {
      const next = Boolean(open);
      const cur = snapshot.embeddedChat ?? emptyEmbeddedChatState;
      if (!next) hooks.onEmbeddedChatTeardown?.();
      emit({ embeddedChat: { ...cur, open: next } });
    },
    notifySafeListsChanged() {
      emit({ safeListsVersion: (snapshot.safeListsVersion ?? 0) + 1 });
      hooks.onResourcesChanged?.();
    },
    notifyResourceInvalidated(scope) {
      hooks.onResourcesChanged?.(scope);
    },
    setEmbeddedChatState(patch) {
      const cur = snapshot.embeddedChat ?? emptyEmbeddedChatState;
      emit({ embeddedChat: { ...cur, ...patch } });
    },
    closeEmbeddedChat() {
      hooks.onEmbeddedChatTeardown?.();
      const cur = snapshot.embeddedChat ?? emptyEmbeddedChatState;
      emit({ embeddedChat: { ...cur, open: false } });
    },
    updateEmbeddedLinkedContext(linkedCtx) {
      const cur = snapshot.embeddedChat ?? emptyEmbeddedChatState;
      if (!linkedCtx) {
        emit({
          embeddedChat: {
            ...cur,
            linkedMessageId: null,
            linkedFolderId: null,
            linkedSubject: null,
          },
        });
        return;
      }
      emit({
        embeddedChat: {
          ...cur,
          linkedMessageId: linkedCtx.messageId,
          linkedFolderId: linkedCtx.folderId ?? null,
          linkedSubject: linkedCtx.subject,
        },
      });
    },
    clearEmbeddedLinkedContext() {
      const cur = snapshot.embeddedChat ?? emptyEmbeddedChatState;
      emit({
        embeddedChat: {
          ...cur,
          linkedMessageId: null,
          linkedFolderId: null,
          linkedSubject: null,
        },
      });
    },
    claimSessionHandoff(sessionId) {
      const sid = normSid(sessionId);
      const handoff = typeof hooks.consumeSessionHandoff === 'function'
        ? hooks.consumeSessionHandoff(sessionId)
        : fallbackHandoffStore.consume(sessionId);
      if (!handoff) return null;
      if (handoff.guidanceText) {
        const guidance = {
          text: handoff.guidanceText,
          ...(handoff.messageId ? { messageId: handoff.messageId } : {}),
          ...(handoff.folderId ? { folderId: handoff.folderId } : {}),
        };
        if (sid) {
          emit({ handoffGuidanceBySession: { ...(snapshot.handoffGuidanceBySession ?? {}), [sid]: guidance } });
        } else {
          emit({ handoffGuidance: guidance });
        }
      }
      if (handoff.messageId) {
        if (handoff.spamState !== 'spam') {
          const ctx: MailLinkedContext = {
            messageId: handoff.messageId,
            ...(handoff.folderId ? { folderId: handoff.folderId } : {}),
            subject: handoff.subject || '关联邮件',
            ...(handoff.spamState ? { spamState: handoff.spamState } : {}),
          };
          if (sid) {
            emit({ linkedContextBySession: { ...(snapshot.linkedContextBySession ?? {}), [sid]: ctx } });
          } else {
            emit({ linkedContext: ctx });
          }
        }
        const target: RightPaneTarget = {
          mode: handoff.mode === 'reply' ? 'reply' : 'read',
          messageId: handoff.messageId,
          ...(handoff.folderId ? { folderId: handoff.folderId } : {}),
        };
        if (sid) {
          emit({ rightPaneTargetBySession: { ...(snapshot.rightPaneTargetBySession ?? {}), [sid]: target } });
        } else {
          emit({ rightPaneTarget: target });
        }
        if (typeof hooks.openRightPane === 'function') {
          hooks.openRightPane(target, sid);
        }
      }
      return handoff;
    },
    consumeSessionHandoff(sessionId) {
      if (typeof hooks.consumeSessionHandoff === 'function') {
        return hooks.consumeSessionHandoff(sessionId);
      }
      return fallbackHandoffStore.consume(sessionId);
    },
    resolveAssistantTurnText(sessionId, messageId) {
      if (typeof hooks.resolveAssistantTurnText === 'function') {
        return hooks.resolveAssistantTurnText(sessionId, messageId);
      }
      return null;
    },
    openMessageContextMenu(item, point) {
      if (typeof hooks.openMessageContextMenu === 'function') {
        return hooks.openMessageContextMenu(item, point);
      }
      return false;
    },
    registerContextMenuDispatcher(dispatch) {
      if (typeof hooks.registerContextMenuDispatcher === 'function') {
        return hooks.registerContextMenuDispatcher(dispatch);
      }
      return () => {};
    },
    getShortcutCatalog() {
      if (typeof hooks.getShortcutCatalog === 'function') {
        return hooks.getShortcutCatalog();
      }
      return readMailShortcutCatalog();
    },
    apiFetch,
    async apiUpload<T>(
      path: string,
      file: { name: string; type?: string; data: Blob | ArrayBuffer | Uint8Array },
    ): Promise<{ ok: true; status: number; data: T } | { ok: false; status: number; code: string; details?: Record<string, unknown> }> {
      if (snapshot.iamDenied) return { ok: false, status: 401, code: 'IAM_DENIED' };
      const headers = new Headers();
      headers.set('x-heluo-mail', '1');
      headers.set('content-type', 'application/octet-stream');
      headers.set('x-fmail-filename', encodeURIComponent(file.name || 'attachment'));
      if (file.type) headers.set('x-fmail-mime', file.type);
      let body: BodyInit;
      if (typeof Blob !== 'undefined' && file.data instanceof Blob) {
        body = file.data;
      } else if (file.data instanceof Uint8Array) {
        body = new Uint8Array(file.data);
      } else {
        body = file.data;
      }
      let response: Response;
      const reqController = typeof AbortController === 'function' ? new AbortController() : null;
      if (reqController) activeFetchControllers.add(reqController);
      try {
        response = await fetch(`${API_PREFIX}${path}`, {
          method: 'POST',
          headers,
          body,
          credentials: 'same-origin',
          ...(reqController ? { signal: reqController.signal } : {}),
        });
      } catch {
        if (reqController?.signal.aborted) {
          return { ok: false, status: 0, code: 'ABORTED' };
        }
        emit({ offline: true });
        return { ok: false, status: 0, code: 'TRANSPORT_UNAVAILABLE' };
      } finally {
        if (reqController) activeFetchControllers.delete(reqController);
      }
      let parsed: unknown = null;
      try {
        parsed = await response.json();
      } catch {
        parsed = null;
      }
      if (!response.ok) {
        const errObj = (parsed && typeof parsed === 'object' && 'error' in parsed)
          ? (parsed as { error?: { code?: string; details?: Record<string, unknown> } }).error
          : null;
        const code = typeof errObj?.code === 'string' ? errObj.code : `HTTP_${response.status}`;
        const details = errObj?.details && typeof errObj.details === 'object' ? errObj.details : undefined;
        applyApiErrorState(code, details);
        return { ok: false, status: response.status, code, ...(details ? { details } : {}) };
      }
      return { ok: true, status: response.status, data: parsed as T };
    },
  };
}

interface SlotRegistrationOptions {
  name: string;
  id?: string;
  key?: string;
  order?: number;
  label?: string | (() => string);
  children?: Record<string, { kind: 'single' | 'list' | 'keyed' | 'chain' | 'hoc'; scope: string }>;
  inject?: (sessionId: string) => Record<string, unknown>;
}

interface SlotService {
  inject(name: string, callback: () => void | (() => void)): (() => void) | void;
  register(options: SlotRegistrationOptions, component: React.ComponentType<any>): (() => void) | void;
}

interface SettingsNavigationService {
  open?: (target: { readonly section: string }) => void;
}

interface SlotContext {
  slots?: SlotService;
  layout?: {
    selectPanel?: (panelId: string | null) => void;
  };
  locale?: {
    register?: (namespace: string, dict: Record<string, unknown>) => (() => void) | void;
  };
  resources?: {
    register: (provider: MailResourceProvider) => () => void;
    pin?: (address: string, signal: AbortSignal) => void;
    source?: (address: string) => unknown;
  };
  inject?: (services: string[], callback: (scope: SlotContext) => void | (() => void)) => unknown;
  get?: (name: string) => unknown;
  effect?: (callback: () => void | (() => void)) => unknown;
  on?: (event: string, listener: () => void) => unknown;
}

interface AvailabilitySnapshot {
  visible?: boolean;
  reachable?: boolean;
  reason?: string;
}

function settingsOpenerForService(service: unknown): ((sectionId: string) => void) | null {
  if (!service || typeof service !== 'object') return null;
  const candidate = service as SettingsNavigationService;
  if (typeof candidate.open !== 'function') return null;
  const openFn = candidate.open;
  return (sectionId: string) => {
    try {
      openFn.call(service, { section: sectionId });
    } catch {
      // The topbar fallback stays hidden when the host refuses navigation.
    }
  };
}

function readOptionalService(ctx: SlotContext, name: string): unknown {
  try {
    return typeof ctx.get === 'function' ? ctx.get(name) : null;
  } catch {
    return null;
  }
}

function extractIamPrincipalKey(view: Record<string, unknown>): string | null {
  if (typeof view.principal === 'string' && view.principal.trim()) return view.principal.trim();
  if (view.principal && typeof view.principal === 'object') {
    const p = view.principal as { issuer?: unknown; subject?: unknown };
    if (typeof p.issuer === 'string' && typeof p.subject === 'string' && p.issuer && p.subject) {
      return `${p.issuer}:${p.subject}`;
    }
  }
  if (typeof view.sessionBinding === 'string' && view.sessionBinding.trim()) return view.sessionBinding.trim();
  const ident = view.identity as { email?: unknown; workNo?: unknown } | null | undefined;
  if (typeof ident?.email === 'string' && ident.email.trim()) return ident.email.trim().toLowerCase();
  if (typeof ident?.workNo === 'string' && ident.workNo.trim()) return ident.workNo.trim();
  return null;
}

export function apply(ctx: SlotContext): void {
  if (typeof ctx?.slots?.register !== 'function' || typeof ctx?.slots?.inject !== 'function') return;

  let layoutRef: SlotContext['layout'] | null = null;
  type ComposerInputFace = {
    getDraft?: () => unknown;
    readDraft?: () => unknown;
    setDraft?: (text: string) => unknown;
    persistDraft?: () => unknown;
    focus?: () => unknown;
    captureInsertion?: () => unknown;
    insertText?: (text: string, span: unknown) => boolean;
    addReferences?: (refs: MailReferenceInsert[]) => boolean;
    actions?: ComposerInputFace;
    requestDraftInitialization?: (p: { prompt: string; whenDraftExists?: 'replace' | 'append' | 'keep' }) => unknown;
  };
  let conversationRef: {
    input?: {
      for?: (target: unknown) => unknown;
      requestDraftInitialization?: (binding: unknown, payload: { prompt: string; whenDraftExists?: 'replace' | 'append' | 'keep' }) => unknown;
      setDraft?: (text: string) => unknown;
    };
  } | null = null;
  let sessionsRef: {
    getActiveSessionId?: () => string | null;
    activeSessionId?: string | null;
    binding?: (sid: string) => { ctx?: unknown } | null | undefined;
    scope?: (sid: string) => { get?: (name: string) => unknown } | null | undefined;
    retain?: (sid: string, options?: { source?: string; facets?: { conversation?: boolean } }) => MailSessionReference;
    create?: (request: { workspaceId?: string; sessionId?: string }) => Promise<string>;
    list?: {
      getSnapshot?: () => {
        ids?: string[];
        byId?: Record<string, { id?: string; title?: string; blank?: boolean; updatedAt?: string; running?: boolean }>;
      };
      subscribe?: (listener: () => void) => (() => void) | void;
    };
  } | null = null;
  let activeEmbeddedRef: MailSessionReference | null = null;
  const releasedEmbeddedRefs = new WeakSet<MailSessionReference>();
  const releaseActiveEmbeddedRef = (target?: MailSessionReference | null) => {
    const held = target ?? activeEmbeddedRef;
    if (!target || target === activeEmbeddedRef) {
      activeEmbeddedRef = null;
    }
    if (!held || typeof held.release !== 'function' || releasedEmbeddedRefs.has(held)) return;
    releasedEmbeddedRefs.add(held);
    try {
      held.release();
    } catch {
      // Ignore already-released session handle.
    }
  };
  let embeddedSlotReady = false;
  let embeddedHostProvidersReady = false;
  let sidebarRightRef: {
    mounted?: { getSnapshot?: () => string | undefined | null; subscribe?: (cb: () => void) => (() => void) | void };
    openTabs?: { getSnapshot?: () => unknown; subscribe?: (cb: () => void) => (() => void) | void };
    openTab?: (kind: string, options?: Record<string, unknown>) => void;
    openTabIn?: (sessionId: string, kind: string, options?: Record<string, unknown>) => string | undefined;
    isShowingIn?: (sessionId: string, tabId: string) => boolean;
    flashOf?: (sessionId: string) => { getSnapshot?: () => { paneId?: string; serial?: number } | undefined } | undefined;
    isExpanded?: () => boolean;
    toggleExpanded?: () => void;
    active?: () => { id?: string; kind?: string } | undefined;
    hide?: (tabId: string) => void;
  } | null = null;
  const openedTabIdBySession = new Map<string, string>();
  const RIGHT_PANE_OPEN_RETRY_DELAYS_MS = [40, 120, 260, 500, 900] as const;
  let pendingRightPaneCancel: (() => void) | null = null;
  const cancelPendingRightPaneOpen = (): void => {
    const cancel = pendingRightPaneCancel;
    pendingRightPaneCancel = null;
    cancel?.();
  };
  let settingsNavigationRef: unknown = readOptionalService(ctx, 'settingsNavigation');
  const settingsNavListeners = new Set<() => void>();
  const notifySettingsNav = () => {
    for (const listener of settingsNavListeners) listener();
  };
  const getSettingsOpener = (): ((sectionId: string) => void) | null => (
    settingsOpenerForService(settingsNavigationRef)
  );
  let workspacesRef: {
    activeWorkspaceId?: string | null;
    getActiveWorkspaceId?: () => string | null;
    current?: { id?: string | null; workspaceId?: string | null } | null;
    environments?: {
      getSnapshot?: () => Array<{ environmentId?: string; resources?: Array<{ kind?: string; path?: string }> }>;
      subscribe?: (listener: () => void) => (() => void) | void;
    };
    list?: (() => Array<{ id?: string | null; workspaceId?: string | null; title?: string; defaultEnvironmentId?: string; path?: string; sessionIds?: string[] }>) | {
      getSnapshot?: () => {
        items?: Array<{ id?: string | null; workspaceId?: string | null; title?: string; defaultEnvironmentId?: string; path?: string; sessionIds?: string[] }>;
        archivedSessionIds?: string[];
      };
      subscribe?: (listener: () => void) => (() => void) | void;
    };
  } | null = null;
  let uiWorkspaceRef: {
    openWorkspace?: (workspaceId: string, beforeOpen?: (sessionId?: string) => unknown, options?: Record<string, unknown>) => unknown;
    startSession?: (workspaceId?: string, options?: Record<string, unknown>) => unknown;
    connectWorkspace?: (workspaceId: string, options?: Record<string, unknown>) => Promise<string>;
    openSession?: (sessionId: string) => void;
    editProject?: (workspaceId: string) => void;
  } | null = null;
  const turnMetaById = new Map<string, { text: string; isMailRelated: boolean }>();
  const TURN_META_CAP = 200;
  const recordTurnMeta = (messageId: string, text: string, isMailRelated: boolean) => {
    if (!messageId) return;
    if (turnMetaById.has(messageId)) turnMetaById.delete(messageId);
    turnMetaById.set(messageId, { text, isMailRelated });
    while (turnMetaById.size > TURN_META_CAP) {
      const oldest = turnMetaById.keys().next().value;
      if (oldest === undefined) break;
      turnMetaById.delete(oldest);
    }
  };
  let uiConversationRef: {
    binding?: (sessionId: string) => {
      target?: (name: string) => { getSnapshot?: () => unknown } | null | undefined;
    } | null | undefined;
  } | null = null;

  const sessionHandoffStore = createSessionHandoffStore<MailHandoffPayload>();
  let sidebarRightTabsRef: {
    register?: (def: Record<string, unknown>) => (() => void) | void;
  } | null = null;
  let sidebarRightScopeSlots: SlotService | null = null;
  let inputTriggersRef: { registerSource?: (source: unknown) => (() => void) | void } | null = null;
  let commandUiRef: { register?: (contribution: unknown) => (() => void) | void } | null = null;
  let contextMenusRef: HostContextMenusService | null = null;
  let shortcutsRef: HostShortcutsService | null = null;
  let actionCardsRef: {
    register?: (entry: {
      action: string;
      locale?: string;
      Body: React.ComponentType<MailActionCardBodyProps>;
    }) => (() => void) | void;
  } | null = null;
  let resourcesRef: SlotContext['resources'] | null = null;
  const resourceInvalidationListeners = new Set<(scope?: MailResourceInvalidation | null) => void>();
  let inputTriggerDisposer: (() => void) | null = null;
  let commandUiDisposer: (() => void) | null = null;
  let contextMenuDisposer: (() => void) | null = null;
  let shortcutsDisposer: (() => void) | null = null;
  let actionCardDisposer: (() => void) | null = null;
  let resourcesDisposer: (() => void) | null = null;
  let contextMenuDispatcher: MailContextMenuDispatch | null = null;
  let currentActivePanelId: string | null = null;
  const rightPaneDisposers: Array<() => void> = [];
  let sidebarRightTabRegistered = false;
  let bgSyncTimer: ReturnType<typeof setTimeout> | null = null;
  let toolRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let activeInputActions: ComposerInputFace | null = null;
  let activeSessionIdFromCapsule: string | null = null;
  let lastCapsuleSessionId: string | null = null;
  let turnTailReady = false;
  let uiConversationReady = false;
  const syncChatTurnTailReady = () => {
    const nextReady = turnTailReady && uiConversationReady;
    if (Boolean(store.getSnapshot().chatTurnTailReady) !== nextReady) {
      // Emit via internal store notify? Set via setSummaryCounts isn't for this; we'll update store after creation.
      notifyTurnTailRef?.(nextReady);
    }
  };
  let notifyTurnTailRef: ((ready: boolean) => void) | null = null;

  const openPeerPanel = (panelId: string | null): boolean => {
    const candidate = layoutRef ?? (typeof ctx.get === 'function' ? (() => {
      try {
        return ctx.get('layout') as SlotContext['layout'] | null;
      } catch {
        return null;
      }
    })() : null);
    if (candidate && typeof candidate.selectPanel === 'function') {
      try {
        candidate.selectPanel(panelId);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };
  const openMailPanel = (): boolean => openPeerPanel(MAIN_PANEL_KEY);
  const openChatView = (): boolean => openPeerPanel(null);

  const tryWriteFace = (face: ComposerInputFace | null | undefined, payload: string): boolean => {
    if (!face) return false;
    if (typeof face.setDraft === 'function') {
      const existingRaw = typeof face.getDraft === 'function'
        ? face.getDraft()
        : (typeof face.readDraft === 'function' ? face.readDraft() : '');
      const existing = typeof existingRaw === 'string' ? existingRaw : '';
      const nextText = existing.trim() !== ''
        ? `${existing.replace(/\s+$/u, '')}\n\n${payload}`
        : payload;
      face.setDraft(nextText);
      if (typeof face.persistDraft === 'function') face.persistDraft();
      if (typeof face.focus === 'function') face.focus();
      return true;
    }
    if (typeof face.captureInsertion === 'function' && typeof face.insertText === 'function') {
      const span = face.captureInsertion();
      if (face.insertText(payload, span) === true) {
        if (typeof face.persistDraft === 'function') face.persistDraft();
        if (typeof face.focus === 'function') face.focus();
        return true;
      }
    }
    return false;
  };

  const normalizeHandoffInput = (
    input: string | { prompt: string; shortPrompt?: string; reference?: MailReferenceInsert | null },
  ): { prompt: string; shortPrompt: string; reference: MailReferenceInsert | null } => {
    if (typeof input === 'string') {
      return { prompt: String(input ?? ''), shortPrompt: '', reference: null };
    }
    const prompt = String(input?.prompt ?? '');
    const shortPrompt = typeof input?.shortPrompt === 'string' ? input.shortPrompt.trim() : '';
    const ref = input?.reference && typeof input.reference.ref === 'string' && input.reference.ref
      ? input.reference
      : null;
    return { prompt, shortPrompt, reference: ref };
  };

  /**
   * Authoritative draft-only composer writer:
   * When DSH exposes `addReferences`, inserts a native ReferenceChipNode plus
   * concise prompt text (never raw email body, never calling `.submit()`).
   * Otherwise writes the concise link+prompt fallback string.
   */
  const writeComposerReferenceAndPrompt = async (
    target: ComposerInputFace | null | undefined,
    spec: { prompt: string; shortPrompt: string; reference: MailReferenceInsert | null },
  ): Promise<'draft' | 'unavailable'> => {
    if (!target) return 'unavailable';
    const actionFace = target.actions ?? target;
    if (spec.reference && typeof target.addReferences === 'function') {
      const inserted = target.addReferences([spec.reference]);
      if (inserted === true) {
        if (spec.shortPrompt) {
          let wrote = false;
          if (typeof actionFace.captureInsertion === 'function' && typeof actionFace.insertText === 'function') {
            const span = actionFace.captureInsertion();
            wrote = actionFace.insertText(spec.shortPrompt, span) === true;
          }
          if (!wrote && typeof actionFace.requestDraftInitialization === 'function') {
            actionFace.requestDraftInitialization({ prompt: spec.shortPrompt, whenDraftExists: 'append' });
            wrote = true;
          }
          if (!wrote) {
            await writeComposerDraft(actionFace, spec.shortPrompt, { whenDraftExists: 'append', clipboard: null });
          }
        }
        if (typeof actionFace.persistDraft === 'function') actionFace.persistDraft();
        if (typeof target.focus === 'function') target.focus();
        else if (typeof actionFace.focus === 'function') actionFace.focus();
        return 'draft';
      }
    }
    const fallbackText = spec.prompt || spec.shortPrompt;
    if (!fallbackText) return 'unavailable';
    if (tryWriteFace(actionFace, fallbackText)) return 'draft';
    const outcome = await writeComposerDraft(actionFace, fallbackText, { whenDraftExists: 'append', clipboard: null });
    if (outcome === 'draft') {
      if (typeof target.focus === 'function') target.focus();
      else if (typeof actionFace.focus === 'function') actionFace.focus();
      return 'draft';
    }
    return 'unavailable';
  };

  // Draft-only handoff: strictly forbidden to call .submit() / requestSubmit() / send().
  const handoffToChatDraft = async (
    input: string | { prompt: string; shortPrompt?: string; reference?: MailReferenceInsert | null },
  ): Promise<'draft' | 'clipboard' | 'unavailable'> => {
    const spec = normalizeHandoffInput(input);
    const payload = spec.prompt || spec.shortPrompt;
    if (!payload && !spec.reference) return 'unavailable';
    try {
      const liveHostSid = typeof sessionsRef?.getActiveSessionId === 'function'
        ? sessionsRef.getActiveSessionId()
        : (sessionsRef?.activeSessionId ?? null);
      const activeSid = activeSessionIdFromCapsule
        ?? sidebarRightRef?.mounted?.getSnapshot?.()
        ?? liveHostSid
        ?? lastCapsuleSessionId;
      const inputSvc = conversationRef?.input;
      // Prefer native ReferenceChipNode insertion via SessionInputShell when handing off an email reference.
      if (spec.reference && inputSvc && activeSid) {
        const binding = typeof sessionsRef?.binding === 'function' ? sessionsRef.binding(activeSid) : null;
        if (binding?.ctx && typeof inputSvc.for === 'function') {
          const boundFace = inputSvc.for(binding.ctx) as ComposerInputFace | null;
          if ((await writeComposerReferenceAndPrompt(boundFace, spec)) === 'draft') {
            return 'draft';
          }
        }
      }
      if (activeInputActions && (await writeComposerReferenceAndPrompt(activeInputActions, spec)) === 'draft') {
        return 'draft';
      }
      if (inputSvc && activeSid) {
        const binding = typeof sessionsRef?.binding === 'function' ? sessionsRef.binding(activeSid) : null;
        if (binding?.ctx && typeof inputSvc.for === 'function') {
          const boundFace = inputSvc.for(binding.ctx) as ComposerInputFace | null;
          if ((await writeComposerReferenceAndPrompt(boundFace, spec)) === 'draft') {
            return 'draft';
          }
        }
        if (binding && typeof inputSvc.requestDraftInitialization === 'function') {
          const initResult = inputSvc.requestDraftInitialization(binding, {
            prompt: payload,
            whenDraftExists: 'append',
          });
          if (initResult !== 'blocked') {
            return 'draft';
          }
        }
        if (typeof inputSvc.for === 'function') {
          const target = inputSvc.for(activeSid) as ComposerInputFace | null;
          if ((await writeComposerReferenceAndPrompt(target, spec)) === 'draft') {
            return 'draft';
          }
          if (target && typeof target.requestDraftInitialization === 'function') {
            target.requestDraftInitialization({ prompt: payload, whenDraftExists: 'append' });
            return 'draft';
          }
        }
      }
      if (inputSvc && typeof inputSvc.setDraft === 'function') {
        inputSvc.setDraft(payload);
        return 'draft';
      }
    } catch {
      // Fall through to clipboard fallback.
    }
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(payload);
        return 'clipboard';
      } catch {
        return 'unavailable';
      }
    }
    return 'unavailable';
  };

  const normHostSid = (sid: string | null | undefined): string | null => (
    typeof sid === 'string' && sid.trim() ? sid.trim() : null
  );

  const syncRightPaneMirror = (fallbackSid?: string | null): boolean | null => {
    if (!sidebarRightRef) return null;
    if (typeof sidebarRightRef.isExpanded !== 'function' || typeof sidebarRightRef.active !== 'function') {
      return null;
    }
    try {
      const onScreenSid = normHostSid(sidebarRightRef.mounted?.getSnapshot?.() ?? null);
      const targetSid = onScreenSid ?? normHostSid(fallbackSid);
      const activeRec = sidebarRightRef.active();
      const actualOpen = sidebarRightRef.isExpanded() === true && activeRec?.kind === MAIN_PANEL_KEY;
      if (targetSid && activeRec?.kind === MAIN_PANEL_KEY && typeof activeRec.id === 'string' && activeRec.id) {
        openedTabIdBySession.set(targetSid, activeRec.id);
      }
      store.setRightPaneOpen?.(actualOpen, targetSid);
      return actualOpen;
    } catch {
      return null;
    }
  };

  const openRightPaneHook = (_target?: unknown, sessionId?: string | null): boolean => {
    if (!sidebarRightTabRegistered || !sidebarRightRef) {
      return false;
    }
    try {
      const onScreenSid = normHostSid(sidebarRightRef.mounted?.getSnapshot?.() ?? null);
      const reqSid = normHostSid(sessionId);
      if (reqSid && reqSid !== onScreenSid) {
        if (typeof sidebarRightRef.openTabIn !== 'function') return false;
        const tabId = sidebarRightRef.openTabIn(reqSid, MAIN_PANEL_KEY);
        if (typeof tabId === 'string' && tabId) {
          cancelPendingRightPaneOpen();
          openedTabIdBySession.set(reqSid, tabId);
          store.setRightPaneOpen?.(true, reqSid);
          return true;
        }
        return false;
      }
      if (typeof sidebarRightRef.openTab !== 'function') return false;
      cancelPendingRightPaneOpen();
      sidebarRightRef.openTab(MAIN_PANEL_KEY);
      const synced = syncRightPaneMirror(reqSid ?? onScreenSid);
      if (synced === null) {
        store.setRightPaneOpen?.(true, reqSid ?? onScreenSid);
      }
      return true;
    } catch {
      return false;
    }
  };

  const scheduleOpenRightPaneHook = (_target: RightPaneTarget, sessionId: string): boolean => {
    cancelPendingRightPaneOpen();
    const reqSid = normHostSid(sessionId);
    if (!reqSid || disposed || !mounted || !sidebarRightTabRegistered || !sidebarRightRef) {
      return false;
    }
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubMounted: (() => void) | null = null;
    const stop = () => {
      if (finished) return;
      finished = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (unsubMounted) {
        const fn = unsubMounted;
        unsubMounted = null;
        try {
          fn();
        } catch {
          // Ignore host subscription teardown errors.
        }
      }
      if (pendingRightPaneCancel === stop) {
        pendingRightPaneCancel = null;
      }
    };
    const tryOpen = (): boolean => {
      if (finished || disposed || !mounted || !sidebarRightTabRegistered || !sidebarRightRef) {
        stop();
        return false;
      }
      try {
        const onScreenSid = normHostSid(sidebarRightRef.mounted?.getSnapshot?.() ?? null);
        if (onScreenSid === reqSid && typeof sidebarRightRef.openTab === 'function') {
          sidebarRightRef.openTab(MAIN_PANEL_KEY);
          const synced = syncRightPaneMirror(reqSid);
          if (synced === null) {
            store.setRightPaneOpen?.(true, reqSid);
          }
          stop();
          return true;
        }
        if (typeof sidebarRightRef.openTabIn === 'function') {
          const tabId = sidebarRightRef.openTabIn(reqSid, MAIN_PANEL_KEY);
          if (typeof tabId === 'string' && tabId) {
            openedTabIdBySession.set(reqSid, tabId);
            store.setRightPaneOpen?.(true, reqSid);
            stop();
            return true;
          }
        }
      } catch {
        // Keep bounded retry running until deadline expires.
      }
      return false;
    };
    pendingRightPaneCancel = stop;
    if (typeof sidebarRightRef.mounted?.subscribe === 'function') {
      try {
        const res = sidebarRightRef.mounted.subscribe(() => {
          if (finished || disposed || !mounted || !sidebarRightRef) return;
          const onScreenSid = normHostSid(sidebarRightRef.mounted?.getSnapshot?.() ?? null);
          if (onScreenSid === reqSid) {
            void tryOpen();
          }
        });
        if (typeof res === 'function') unsubMounted = res;
      } catch {
        // Fall back to bounded timer retries below.
      }
    }
    const scheduleStep = (idx: number) => {
      if (finished) return;
      timer = setTimeout(() => {
        timer = null;
        if (finished) return;
        if (tryOpen()) return;
        if (idx + 1 < RIGHT_PANE_OPEN_RETRY_DELAYS_MS.length) {
          scheduleStep(idx + 1);
        } else {
          stop();
          if (!disposed && mounted) {
            store.announce('目标对话暂不可用，请切换至对应会话或打开“小原邮件”工作台查看');
          }
        }
      }, RIGHT_PANE_OPEN_RETRY_DELAYS_MS[idx]);
    };
    scheduleStep(0);
    return true;
  };

  const toggleRightPaneHook = (sessionId?: string | null): boolean => {
    if (!sidebarRightTabRegistered || !sidebarRightRef) return false;
    try {
      const onScreenSid = normHostSid(sidebarRightRef.mounted?.getSnapshot?.() ?? null);
      const reqSid = normHostSid(sessionId);
      if (reqSid && reqSid !== onScreenSid) {
        const knownTabId = openedTabIdBySession.get(reqSid);
        if (selectRightPaneOpen(store.getSnapshot(), reqSid) && knownTabId && typeof sidebarRightRef.hide === 'function') {
          sidebarRightRef.hide(knownTabId);
          store.setRightPaneOpen?.(false, reqSid);
          return true;
        }
        return openRightPaneHook(undefined, reqSid);
      }
      const expanded = typeof sidebarRightRef.isExpanded === 'function' ? sidebarRightRef.isExpanded() === true : null;
      const activeRec = typeof sidebarRightRef.active === 'function' ? sidebarRightRef.active() : undefined;
      if (expanded === true && activeRec?.kind === MAIN_PANEL_KEY) {
        if (typeof sidebarRightRef.toggleExpanded === 'function') {
          sidebarRightRef.toggleExpanded();
          const synced = syncRightPaneMirror(onScreenSid);
          if (synced === null) store.setRightPaneOpen?.(false, onScreenSid);
          return true;
        }
        if (typeof activeRec.id === 'string' && activeRec.id && typeof sidebarRightRef.hide === 'function') {
          sidebarRightRef.hide(activeRec.id);
          const synced = syncRightPaneMirror(onScreenSid);
          if (synced === null) store.setRightPaneOpen?.(false, onScreenSid);
          return true;
        }
        return false;
      }
      return openRightPaneHook(undefined, reqSid);
    } catch {
      return false;
    }
  };

  const resolveActiveWorkspaceId = (): string | null => {
    if (!workspacesRef) return null;
    try {
      if (typeof workspacesRef.getActiveWorkspaceId === 'function') {
        const id = workspacesRef.getActiveWorkspaceId();
        if (typeof id === 'string' && id.trim()) return id.trim();
      }
    } catch {
      // Ignore optional workspace accessor error.
    }
    if (typeof workspacesRef.activeWorkspaceId === 'string' && workspacesRef.activeWorkspaceId.trim()) {
      return workspacesRef.activeWorkspaceId.trim();
    }
    if (typeof workspacesRef.current?.workspaceId === 'string' && workspacesRef.current.workspaceId.trim()) {
      return workspacesRef.current.workspaceId.trim();
    }
    if (typeof workspacesRef.current?.id === 'string' && workspacesRef.current.id.trim()) {
      return workspacesRef.current.id.trim();
    }
    try {
      const activeSid = activeSessionIdFromCapsule
        ?? (typeof sessionsRef?.getActiveSessionId === 'function' ? sessionsRef.getActiveSessionId() : sessionsRef?.activeSessionId)
        ?? lastCapsuleSessionId;
      const listVal = workspacesRef.list;
      const items = typeof listVal === 'function'
        ? listVal()
        : (listVal && typeof listVal.getSnapshot === 'function' ? listVal.getSnapshot()?.items : null);
      if (Array.isArray(items) && items.length > 0) {
        if (activeSid) {
          const matched = items.find((item) => Array.isArray(item?.sessionIds) && item.sessionIds.includes(activeSid));
          const matchedId = matched?.workspaceId ?? matched?.id;
          if (typeof matchedId === 'string' && matchedId.trim()) return matchedId.trim();
        }
        const firstId = items[0]?.workspaceId ?? items[0]?.id;
        if (typeof firstId === 'string' && firstId.trim()) return firstId.trim();
      }
    } catch {
      // Ignore optional workspace list error.
    }
    return null;
  };

  const writeDraftToSessionId = async (
    targetSid: string | null,
    input: string | { prompt: string; shortPrompt?: string; reference?: MailReferenceInsert | null },
  ): Promise<'draft' | 'clipboard' | 'unavailable'> => {
    if (!targetSid) return 'unavailable';
    const spec = normalizeHandoffInput(input);
    const inputSvc = conversationRef?.input;
    if (!inputSvc) return 'unavailable';
    try {
      const binding = typeof sessionsRef?.binding === 'function' ? sessionsRef.binding(targetSid) : null;
      if (binding?.ctx && typeof inputSvc.for === 'function') {
        const boundFace = inputSvc.for(binding.ctx) as ComposerInputFace | null;
        if ((await writeComposerReferenceAndPrompt(boundFace, spec)) === 'draft') return 'draft';
      }
      if (binding && typeof inputSvc.requestDraftInitialization === 'function') {
        const res = inputSvc.requestDraftInitialization(binding, { prompt: spec.prompt, whenDraftExists: 'append' });
        if (res !== 'blocked') return 'draft';
      }
      if (typeof inputSvc.for === 'function') {
        const face = inputSvc.for(targetSid) as ComposerInputFace | null;
        if ((await writeComposerReferenceAndPrompt(face, spec)) === 'draft') return 'draft';
      }
    } catch {
      // Ignore draft write error on unmounted session.
    }
    return 'unavailable';
  };

  const readWorkspaceListSnapshot = () => {
    const listVal = workspacesRef?.list;
    if (!listVal) return { items: [], archivedSessionIds: [] as string[] };
    if (typeof listVal === 'function') {
      const items = listVal();
      return { items: Array.isArray(items) ? items : [], archivedSessionIds: [] as string[] };
    }
    const snap = listVal.getSnapshot?.();
    return {
      items: Array.isArray(snap?.items) ? snap.items : [],
      archivedSessionIds: Array.isArray(snap?.archivedSessionIds) ? snap.archivedSessionIds : [],
    };
  };

  const embeddedChatBridge: MailEmbeddedChatBridge = {
    isAvailable() {
      return Boolean(
        embeddedSlotReady
        && embeddedHostProvidersReady
        && typeof sessionsRef?.retain === 'function'
        && (typeof uiWorkspaceRef?.connectWorkspace === 'function' || typeof sessionsRef?.create === 'function'),
      );
    },
    retainSession(sessionId: string) {
      if (typeof sessionsRef?.retain !== 'function') {
        throw new Error('session retain unavailable');
      }
      if (activeEmbeddedRef?.sessionId === sessionId && !releasedEmbeddedRefs.has(activeEmbeddedRef)) {
        return activeEmbeddedRef;
      }
      releaseActiveEmbeddedRef();
      const retained = sessionsRef.retain(sessionId, { source: 'forgeMail', facets: { conversation: true } });
      activeEmbeddedRef = retained;
      return retained;
    },
    releaseActiveSession: releaseActiveEmbeddedRef,
    async connectWorkspace(workspaceId: string) {
      if (typeof uiWorkspaceRef?.connectWorkspace === 'function') {
        return await uiWorkspaceRef.connectWorkspace(workspaceId);
      }
      if (typeof sessionsRef?.create === 'function') {
        return await sessionsRef.create({ workspaceId });
      }
      throw new Error('workspace connect unavailable');
    },
    async createSession(workspaceId: string) {
      if (typeof sessionsRef?.create === 'function') {
        return await sessionsRef.create({ workspaceId });
      }
      if (typeof uiWorkspaceRef?.connectWorkspace === 'function') {
        return await uiWorkspaceRef.connectWorkspace(workspaceId);
      }
      throw new Error('session create unavailable');
    },
    openInMain(sessionId: string) {
      if (typeof uiWorkspaceRef?.openSession !== 'function') return false;
      try {
        uiWorkspaceRef.openSession(sessionId);
        return true;
      } catch {
        return false;
      }
    },
    editWorkspace(workspaceId: string) {
      if (typeof uiWorkspaceRef?.editProject !== 'function') return false;
      try {
        uiWorkspaceRef.editProject(workspaceId);
        return true;
      } catch {
        return false;
      }
    },
    listWorkspaceSessions(workspaceId: string): MailWorkspaceSessionSummary[] {
      const wsSnap = readWorkspaceListSnapshot();
      const ws = wsSnap.items.find((item) => (item?.workspaceId ?? item?.id) === workspaceId);
      if (!ws || !Array.isArray(ws.sessionIds)) return [];
      const archived = new Set(wsSnap.archivedSessionIds);
      const sessSnap = sessionsRef?.list?.getSnapshot?.();
      const byId = sessSnap?.byId ?? {};
      const out: MailWorkspaceSessionSummary[] = [];
      for (const sid of ws.sessionIds) {
        if (!sid || archived.has(sid)) continue;
        const meta = byId[sid];
        out.push({
          sessionId: sid,
          title: typeof meta?.title === 'string' && meta.title.trim() ? meta.title.trim() : (meta?.blank ? '新对话' : '邮件对话'),
          blank: Boolean(meta?.blank),
          updatedAt: typeof meta?.updatedAt === 'string' ? meta.updatedAt : null,
          running: meta?.running === true,
        });
      }
      return out;
    },
    getWorkspaceMeta(workspaceId: string) {
      const wsSnap = readWorkspaceListSnapshot();
      const ws = wsSnap.items.find((item) => (item?.workspaceId ?? item?.id) === workspaceId);
      if (!ws) return null;
      let directory: string | null = typeof ws.path === 'string' && ws.path ? ws.path : null;
      const envId = ws.defaultEnvironmentId;
      if (envId && typeof workspacesRef?.environments?.getSnapshot === 'function') {
        const rawEnvs = workspacesRef.environments.getSnapshot() as unknown;
        const envList = Array.isArray(rawEnvs)
          ? rawEnvs
          : (rawEnvs && typeof rawEnvs === 'object' && Array.isArray((rawEnvs as { items?: unknown[] }).items)
            ? (rawEnvs as { items: Array<Record<string, unknown>> }).items
            : []);
        const env = envList.find((item) => {
          const rec = item as { environmentId?: unknown; id?: unknown };
          return (rec?.environmentId ?? rec?.id) === envId;
        }) as { resources?: Array<{ kind?: string; path?: string }> } | undefined;
        const dirRes = env?.resources?.find((r) => (!r?.kind || r.kind === 'dir') && typeof r.path === 'string' && r.path);
        const firstPath = dirRes?.path ?? env?.resources?.[0]?.path;
        if (typeof firstPath === 'string' && firstPath) directory = firstPath;
      }
      return {
        title: typeof ws.title === 'string' && ws.title.trim() ? ws.title.trim() : '小原邮件工作区',
        directory,
      };
    },
    subscribeWorkspaceSessions(listener: () => void) {
      const unsubs: Array<() => void> = [];
      const listObj = workspacesRef?.list;
      if (listObj && typeof listObj === 'object' && typeof listObj.subscribe === 'function') {
        const u = listObj.subscribe(listener);
        if (typeof u === 'function') unsubs.push(u);
      }
      if (typeof workspacesRef?.environments?.subscribe === 'function') {
        const u = workspacesRef.environments.subscribe(listener);
        if (typeof u === 'function') unsubs.push(u);
      }
      if (typeof sessionsRef?.list?.subscribe === 'function') {
        const u = sessionsRef.list.subscribe(listener);
        if (typeof u === 'function') unsubs.push(u);
      }
      return () => {
        for (const u of unsubs.splice(0)) {
          try { u(); } catch { /* ignore */ }
        }
      };
    },
    async fillSessionDraft(
      reference: MailSessionReference,
      input: string | { prompt: string; shortPrompt?: string; reference?: MailReferenceInsert | null },
    ) {
      const spec = normalizeHandoffInput(input);
      if (!spec.prompt && !spec.shortPrompt && !spec.reference) return 'unavailable';
      try {
        if (reference.ready) await reference.ready;
      } catch {
        return 'unavailable';
      }
      const inputSvc = conversationRef?.input;
      if (!inputSvc) return 'unavailable';
      try {
        const scope = typeof sessionsRef?.scope === 'function' ? sessionsRef.scope(reference.sessionId) : null;
        const binding = typeof sessionsRef?.binding === 'function' ? sessionsRef.binding(reference.sessionId) : null;
        const convFromScope = scope?.get?.('conversation') as { input?: typeof inputSvc } | null | undefined;
        const effectiveInput = convFromScope?.input ?? inputSvc;
        if (scope && typeof effectiveInput.for === 'function') {
          const face = effectiveInput.for(scope) as ComposerInputFace | null;
          if ((await writeComposerReferenceAndPrompt(face, spec)) === 'draft') {
            return 'draft';
          }
        }
        if (binding?.ctx && typeof effectiveInput.for === 'function') {
          const boundFace = effectiveInput.for(binding.ctx) as ComposerInputFace | null;
          if ((await writeComposerReferenceAndPrompt(boundFace, spec)) === 'draft') {
            return 'draft';
          }
        }
        if (binding && typeof effectiveInput.requestDraftInitialization === 'function') {
          const res = effectiveInput.requestDraftInitialization(binding, {
            prompt: spec.prompt || spec.shortPrompt,
            whenDraftExists: 'append',
          });
          if (res !== 'blocked') {
            if (scope && typeof effectiveInput.for === 'function') {
              (effectiveInput.for(scope) as ComposerInputFace | null)?.focus?.();
            }
            return 'draft';
          }
        }
      } catch {
        // Fall through to unavailable when session scope is detached.
      }
      return 'unavailable';
    },
  };

  // Cross-session handoff: unified 3-tier session policy across embedded pane & main chat.
  const handoffToSessionHook = async (
    payload: MailHandoffPayload,
  ): Promise<'embedded' | 'session' | 'draft' | 'clipboard' | 'unavailable'> => {
    const prompt = String(payload?.prompt ?? '');
    if (!prompt || store.getSnapshot().iamDenied) return 'unavailable';
    const clonedPayload: MailHandoffPayload = { ...payload, prompt };
    const snap = store.getSnapshot();
    const embeddedEnabled = snap.bootstrap?.settings?.embeddedChatEnabled !== false;
    const inMailPanel = currentActivePanelId === MAIN_PANEL_KEY;
    const isCleanMessage = Boolean(clonedPayload.messageId && clonedPayload.spamState !== 'spam');
    const policy: 'auto' | 'new' | 'append_current' = clonedPayload.sessionPolicy
      ?? (clonedPayload.forceNewSession === true ? 'new' : 'auto');
    const hostSessionsById = sessionsRef?.list?.getSnapshot?.()?.byId;
    const activeHostSid = activeSessionIdFromCapsule
      ?? (typeof sessionsRef?.getActiveSessionId === 'function' ? sessionsRef.getActiveSessionId() : sessionsRef?.activeSessionId)
      ?? lastCapsuleSessionId
      ?? null;

    if (inMailPanel && embeddedEnabled && embeddedChatBridge.isAvailable()) {
      const wsStatus = await store.ensureMailWorkspace?.();
      if (wsStatus?.status === 'deleted_by_user') {
        const cur = store.getSnapshot().embeddedChat;
        store.setEmbeddedChatState?.({
          open: true,
          status: 'recovery',
          sessionId: null,
          workspaceId: null,
          workspaceTitle: wsStatus.title || '小原邮件工作区',
          linkedMessageId: isCleanMessage ? (clonedPayload.messageId ?? null) : null,
          linkedFolderId: isCleanMessage ? (clonedPayload.folderId ?? null) : null,
          linkedSubject: isCleanMessage ? (clonedPayload.subject ?? '关联邮件') : null,
          pendingPrompt: prompt,
          pendingShortPrompt: clonedPayload.shortPrompt ?? null,
          pendingReference: clonedPayload.reference ?? null,
          pendingPromptNonce: (cur?.pendingPromptNonce ?? 0) + 1,
          resumed: false,
          error: null,
        });
        return 'embedded';
      }
      if (wsStatus?.status === 'ready' && wsStatus.workspaceId) {
        const workspaceId = wsStatus.workspaceId;
        const liveMeta = embeddedChatBridge.getWorkspaceMeta(workspaceId);
        const workspaceTitle = liveMeta?.title || wsStatus.title || '小原邮件工作区';
        const cur = store.getSnapshot().embeddedChat;
        const nextNonce = (cur?.pendingPromptNonce ?? 0) + 1;
        store.setEmbeddedChatState?.({
          open: true,
          status: 'loading',
          workspaceId,
          workspaceTitle,
          linkedMessageId: isCleanMessage ? (clonedPayload.messageId ?? null) : null,
          linkedFolderId: isCleanMessage ? (clonedPayload.folderId ?? null) : null,
          linkedSubject: isCleanMessage ? (clonedPayload.subject ?? '关联邮件') : null,
          error: null,
        });

        const wsSessions = embeddedChatBridge.listWorkspaceSessions(workspaceId);
        let linkedSessionId: string | null = null;
        if (isCleanMessage && clonedPayload.messageId && policy === 'auto') {
          const link = await store.getMessageSessionLink?.(clonedPayload.messageId);
          if (link?.sessionId) linkedSessionId = link.sessionId;
        }
        const decision = resolveMailSessionTargetDecision({
          policy,
          inMailPanel: true,
          messageId: isCleanMessage ? (clonedPayload.messageId ?? null) : null,
          linkedSessionId,
          currentEmbeddedSessionId: cur?.sessionId ?? null,
          activeHostSessionId: activeHostSid,
          workspaceSessions: wsSessions,
          hostSessionsById,
        });
        try {
          let targetSessionId: string;
          let resumed = false;
          if (decision.action === 'reuse') {
            targetSessionId = decision.sessionId;
            resumed = decision.resumed;
          } else {
            // Never use connectWorkspace when existing sessions are non-blank — create a clean session.
            targetSessionId = wsSessions.length === 0 && policy !== 'new'
              ? await embeddedChatBridge.connectWorkspace(workspaceId)
              : await embeddedChatBridge.createSession(workspaceId);
            resumed = false;
          }
          if (decision.bindMessageLink && isCleanMessage && clonedPayload.messageId && targetSessionId) {
            void store.bindMessageSessionLink?.({
              messageId: clonedPayload.messageId,
              sessionId: targetSessionId,
              workspaceId,
              subjectSnapshot: clonedPayload.subject || '',
            });
          }
          store.setEmbeddedChatState?.({
            open: true,
            sessionId: targetSessionId,
            workspaceId,
            workspaceTitle,
            linkedMessageId: isCleanMessage ? (clonedPayload.messageId ?? null) : null,
            linkedFolderId: isCleanMessage ? (clonedPayload.folderId ?? null) : null,
            linkedSubject: isCleanMessage ? (clonedPayload.subject ?? '关联邮件') : null,
            pendingPrompt: prompt,
            pendingShortPrompt: clonedPayload.shortPrompt ?? null,
            pendingReference: clonedPayload.reference ?? null,
            pendingPromptNonce: nextNonce,
            resumed,
            status: 'ready',
            error: null,
          });
          return 'embedded';
        } catch {
          store.setEmbeddedChatState?.({
            open: true,
            status: 'error',
            error: '无法打开小原邮件默认工作区会话，请重试。',
          });
        }
      }
    }

    const guidanceText = clonedPayload.guidanceText || '已在新对话填入邮件分析草稿 · 请确认后发送';
    const bindSessionState = (sid: string | null) => {
      if (clonedPayload.messageId && clonedPayload.spamState !== 'spam') {
        store.setLinkedContext?.({
          messageId: clonedPayload.messageId,
          ...(clonedPayload.folderId ? { folderId: clonedPayload.folderId } : {}),
          subject: clonedPayload.subject || '关联邮件',
          ...(clonedPayload.spamState ? { spamState: clonedPayload.spamState } : {}),
        }, sid);
        store.openRightPane?.({
          mode: clonedPayload.mode === 'reply' ? 'reply' : 'read',
          messageId: clonedPayload.messageId,
          ...(clonedPayload.folderId ? { folderId: clonedPayload.folderId } : {}),
        }, sid, { fallbackToMailPanel: false });
      }
      store.setHandoffGuidance?.({
        text: guidanceText,
        ...(clonedPayload.messageId ? { messageId: clonedPayload.messageId } : {}),
        ...(clonedPayload.folderId ? { folderId: clonedPayload.folderId } : {}),
      }, sid);
    };

    let workspaceId = store.getSnapshot().mailWorkspace?.status === 'ready'
      ? store.getSnapshot().mailWorkspace?.workspaceId ?? null
      : null;
    if (!workspaceId && store.ensureMailWorkspace) {
      const wsStatus = await store.ensureMailWorkspace();
      if (wsStatus?.status === 'ready' && wsStatus.workspaceId) {
        workspaceId = wsStatus.workspaceId;
      }
    }
    if (!workspaceId) workspaceId = resolveActiveWorkspaceId();

    const wsSessions = workspaceId ? embeddedChatBridge.listWorkspaceSessions(workspaceId) : [];
    let linkedSessionId: string | null = null;
    if (isCleanMessage && clonedPayload.messageId && policy === 'auto') {
      const link = await store.getMessageSessionLink?.(clonedPayload.messageId);
      if (link?.sessionId) linkedSessionId = link.sessionId;
    }
    const crossDecision = resolveMailSessionTargetDecision({
      policy,
      inMailPanel: false,
      messageId: isCleanMessage ? (clonedPayload.messageId ?? null) : null,
      linkedSessionId,
      currentEmbeddedSessionId: null,
      activeHostSessionId: activeHostSid,
      workspaceSessions: wsSessions,
      hostSessionsById,
    });

    // Reuse existing linked session in main chat view.
    if (crossDecision.action === 'reuse' && typeof uiWorkspaceRef?.openSession === 'function') {
      try {
        sessionHandoffStore.register(crossDecision.sessionId, clonedPayload);
        uiWorkspaceRef.openSession(crossDecision.sessionId);
        bindSessionState(crossDecision.sessionId);
        await writeDraftToSessionId(crossDecision.sessionId, {
          prompt,
          shortPrompt: clonedPayload.shortPrompt,
          reference: clonedPayload.reference ?? null,
        });
        return 'session';
      } catch {
        // Fall through to workspace open/create fallback.
      }
    }

    // Reuse currently active blank main-chat session in place (or append_current).
    if (crossDecision.action === 'reuse_active_draft' && !inMailPanel) {
      const activeOutcome = await handoffToChatDraft({
        prompt,
        shortPrompt: clonedPayload.shortPrompt,
        reference: clonedPayload.reference ?? null,
      });
      if (activeOutcome === 'draft') {
        bindSessionState(crossDecision.sessionId);
        if (crossDecision.bindMessageLink && isCleanMessage && clonedPayload.messageId && workspaceId) {
          void store.bindMessageSessionLink?.({
            messageId: clonedPayload.messageId,
            sessionId: crossDecision.sessionId,
            workspaceId,
            subjectSnapshot: clonedPayload.subject || '',
          });
        }
        return 'draft';
      }
    }

    // When creating a clean new session in a workspace that already has non-blank sessions,
    // prefer sessions.create + openSession so we never collide with a previous email's session.
    const shouldForceFreshViaCreate = Boolean(
      workspaceId
      && typeof sessionsRef?.create === 'function'
      && typeof uiWorkspaceRef?.openSession === 'function'
      && (policy === 'new' || (wsSessions.length > 0 && !wsSessions.some((s) => s.blank))),
    );
    if (shouldForceFreshViaCreate && workspaceId && sessionsRef?.create && uiWorkspaceRef?.openSession) {
      try {
        const newSid = await sessionsRef.create({ workspaceId });
        if (typeof newSid === 'string' && newSid.trim()) {
          const cleanSid = newSid.trim();
          sessionHandoffStore.register(cleanSid, clonedPayload);
          uiWorkspaceRef.openSession(cleanSid);
          bindSessionState(cleanSid);
          if (isCleanMessage && clonedPayload.messageId) {
            void store.bindMessageSessionLink?.({
              messageId: clonedPayload.messageId,
              sessionId: cleanSid,
              workspaceId,
              subjectSnapshot: clonedPayload.subject || '',
            });
          }
          await writeDraftToSessionId(cleanSid, {
            prompt,
            shortPrompt: clonedPayload.shortPrompt,
            reference: clonedPayload.reference ?? null,
          });
          return 'session';
        }
      } catch {
        // Fall through to openWorkspace / startSession fallback.
      }
    }

    if (uiWorkspaceRef && workspaceId && typeof uiWorkspaceRef.openWorkspace === 'function') {
      try {
        let capturedSid: string | null = null;
        let registered = false;
        const result = await uiWorkspaceRef.openWorkspace(workspaceId, (newSessionId) => {
          const sid = typeof newSessionId === 'string' && newSessionId.trim() ? newSessionId.trim() : null;
          capturedSid = sid;
          sessionHandoffStore.register(sid ?? NEXT_SESSION_HANDOFF_KEY, clonedPayload);
          if (sid) bindSessionState(sid);
          registered = true;
        });
        const resultSid = result && typeof result === 'object' && typeof (result as { sessionId?: unknown }).sessionId === 'string'
          ? ((result as { sessionId: string }).sessionId).trim() || null
          : (typeof result === 'string' && result.trim() ? result.trim() : null);
        const effectiveSid = resultSid ?? capturedSid;
        if (!registered || (resultSid && resultSid !== capturedSid)) {
          sessionHandoffStore.register(effectiveSid ?? NEXT_SESSION_HANDOFF_KEY, clonedPayload);
          if (effectiveSid) bindSessionState(effectiveSid);
        }
        if (!effectiveSid) bindSessionState(null);
        if (effectiveSid) {
          if (isCleanMessage && clonedPayload.messageId) {
            void store.bindMessageSessionLink?.({
              messageId: clonedPayload.messageId,
              sessionId: effectiveSid,
              workspaceId,
              subjectSnapshot: clonedPayload.subject || '',
            });
          }
          await writeDraftToSessionId(effectiveSid, {
            prompt,
            shortPrompt: clonedPayload.shortPrompt,
            reference: clonedPayload.reference ?? null,
          });
        }
        return 'session';
      } catch {
        // Fall through to startSession or current-session draft fallback.
      }
    }
    if (uiWorkspaceRef && typeof uiWorkspaceRef.startSession === 'function') {
      try {
        sessionHandoffStore.register(NEXT_SESSION_HANDOFF_KEY, clonedPayload);
        const started = await uiWorkspaceRef.startSession(workspaceId ?? undefined, {
          prompt,
          whenDraftExists: 'append',
        });
        const startedSid = started && typeof started === 'object' && typeof (started as { sessionId?: unknown }).sessionId === 'string'
          ? ((started as { sessionId: string }).sessionId).trim() || null
          : (typeof started === 'string' && started.trim() ? started.trim() : null);
        if (startedSid) {
          sessionHandoffStore.register(startedSid, clonedPayload);
          bindSessionState(startedSid);
          if (isCleanMessage && clonedPayload.messageId && workspaceId) {
            void store.bindMessageSessionLink?.({
              messageId: clonedPayload.messageId,
              sessionId: startedSid,
              workspaceId,
              subjectSnapshot: clonedPayload.subject || '',
            });
          }
        } else {
          bindSessionState(null);
        }
        return 'session';
      } catch {
        // Fall through to current-session draft fallback.
      }
    }
    const fallbackOutcome = await handoffToChatDraft({
      prompt,
      shortPrompt: clonedPayload.shortPrompt,
      reference: clonedPayload.reference ?? null,
    });
    if (fallbackOutcome === 'draft') {
      bindSessionState(activeSessionIdFromCapsule ?? lastCapsuleSessionId ?? null);
    }
    return fallbackOutcome;
  };

  const resolveAssistantTurnTextHook = (
    sessionId: string | null | undefined,
    messageId: string,
  ): { text: string; isMailRelated: boolean } | null => {
    if (!sessionId || !messageId) return null;
    const storeSnap = store.getSnapshot();
    const sessionLinked = Boolean(selectLinkedContext(storeSnap, sessionId)?.messageId);
    try {
      const snap = uiConversationRef?.binding?.(sessionId)?.target?.('chat')?.getSnapshot?.();
      const rawItems = extractChatSnapshotNodes(snap);
      const extractBlocksText = (blocks: unknown): string => extractAssistantVisibleTextFromParts(blocks);
      const hasMailToolInValue = (val: unknown): boolean => {
        if (!val) return false;
        if (typeof val === 'string') return val.includes('forge-mail:');
        if (Array.isArray(val)) return val.some(hasMailToolInValue);
        if (typeof val !== 'object') return false;
        const r = val as {
          name?: unknown;
          toolName?: unknown;
          toolCalls?: unknown;
          subCalls?: unknown;
          root?: unknown;
          blocks?: unknown;
          content?: unknown;
          text?: unknown;
          data?: unknown;
        };
        const t = r.toolName ?? r.name;
        if (typeof t === 'string' && (MAIL_TOOL_NAMES as readonly string[]).includes(t)) return true;
        return hasMailToolInValue(r.toolCalls)
          || hasMailToolInValue(r.subCalls)
          || hasMailToolInValue(r.root)
          || hasMailToolInValue(r.blocks)
          || hasMailToolInValue(r.content)
          || hasMailToolInValue(r.text)
          || hasMailToolInValue(r.data);
      };

      const mailTurns = new Set<number | string>();
      let targetTurn: number | string | null = null;
      let foundText = '';
      let sawMailTool = false;

      for (const node of rawItems) {
        if (!node || typeof node !== 'object') continue;
        const rec = node as {
          turn?: unknown;
          location?: { turn?: unknown };
          data?: {
            turn?: unknown;
            finalNode?: { messageId?: string };
            closing?: { finalNode?: { messageId?: string }; blocks?: unknown[] };
            blocks?: unknown[];
            name?: string;
            toolName?: string;
            content?: unknown;
            text?: string;
          };
          messageId?: string;
          name?: string;
          toolName?: string;
          toolCalls?: unknown;
          finalNode?: { messageId?: string };
          closing?: { finalNode?: { messageId?: string }; blocks?: unknown[] };
          blocks?: unknown[];
          content?: unknown;
          text?: string;
        };
        const rawTurn = rec.data?.turn ?? rec.location?.turn ?? rec.turn;
        const turnNum = typeof rawTurn === 'number' || typeof rawTurn === 'string' ? rawTurn : null;
        if (turnNum !== null && (hasMailToolInValue(rec) || hasMailToolInValue(rec.data))) {
          mailTurns.add(turnNum);
        }
        const matchedId = rec.data?.closing?.finalNode?.messageId
          ?? rec.data?.finalNode?.messageId
          ?? rec.closing?.finalNode?.messageId
          ?? rec.finalNode?.messageId
          ?? rec.messageId;
        if (matchedId !== messageId) continue;
        if (turnNum !== null) targetTurn = turnNum;
        if (hasMailToolInValue(rec) || hasMailToolInValue(rec.data) || hasMailToolInValue(rec.closing?.blocks) || hasMailToolInValue(rec.data?.closing?.blocks)) {
          sawMailTool = true;
        }
        const extracted = extractBlocksText(rec.data?.closing?.blocks)
          || extractBlocksText(rec.data?.blocks)
          || extractBlocksText(rec.closing?.blocks)
          || extractBlocksText(rec.blocks)
          || (Array.isArray(rec.content) ? extractBlocksText(rec.content) : '')
          || (typeof rec.data?.text === 'string' ? rec.data.text.trim() : '')
          || (typeof rec.text === 'string' ? rec.text.trim() : '');
        if (extracted) foundText = extracted;
      }

      if (foundText) {
        const turnTracked = turnMetaById.get(messageId);
        const isMailRelated = sawMailTool
          || (targetTurn !== null && mailTurns.has(targetTurn))
          || Boolean(turnTracked?.isMailRelated)
          || sessionLinked
          || foundText.includes('forge-mail:');
        return { text: foundText, isMailRelated };
      }
    } catch {
      // Fall through to uiConversation.events tracker below.
    }
    const tracked = turnMetaById.get(messageId);
    if (!tracked) return null;
    return {
      text: tracked.text,
      isMailRelated: tracked.isMailRelated || sessionLinked || tracked.text.includes('forge-mail:'),
    };
  };

  const store = createMailStore(API_PREFIX, {
    openMailPanel,
    openChatView,
    openPeerPanel,
    openRightPane: openRightPaneHook,
    scheduleOpenRightPane: scheduleOpenRightPaneHook,
    toggleRightPane: toggleRightPaneHook,
    getActiveSessionId: () => activeSessionIdFromCapsule
      ?? (typeof sessionsRef?.getActiveSessionId === 'function' ? sessionsRef.getActiveSessionId() : sessionsRef?.activeSessionId)
      ?? lastCapsuleSessionId
      ?? null,
    handoffToChatDraft,
    handoffToSession: handoffToSessionHook,
    consumeSessionHandoff: (sid) => sessionHandoffStore.consume(sid),
    editMailWorkspaceProject: (workspaceId) => embeddedChatBridge.editWorkspace(workspaceId),
    onEmbeddedChatTeardown: releaseActiveEmbeddedRef,
    onResourcesTeardown: () => {
      cancelPendingRightPaneOpen();
      disposeResources();
    },
    onResourcesSync: () => syncResourcesRegistration(),
    onResourcesChanged: (scope) => notifyResourcesChanged(scope),
    resolveAssistantTurnText: resolveAssistantTurnTextHook,
    openMessageContextMenu: (item, point) => {
      if (!contextMenusRef || !contextMenuDisposer || typeof contextMenusRef.open !== 'function') {
        return false;
      }
      const snap = store.getSnapshot();
      const access = resolveMailAccess(snap);
      try {
        contextMenusRef.open({
          kind: MAIL_MESSAGE_MENU_TARGET,
          value: {
            item,
            readOnly: !access.isConnected,
            supportsReadState: Boolean(snap.bootstrap?.capabilities?.supportsReadState),
          },
        }, point);
        return true;
      } catch {
        return false;
      }
    },
    registerContextMenuDispatcher: (dispatch) => {
      contextMenuDispatcher = dispatch;
      return () => {
        if (contextMenuDispatcher === dispatch) contextMenuDispatcher = null;
      };
    },
    getShortcutCatalog: () => readMailShortcutCatalog(),
  });
  const chatReadyListeners = new Set<() => void>();
  let currentChatTurnTailReady = false;
  notifyTurnTailRef = (ready: boolean) => {
    currentChatTurnTailReady = ready;
    for (const fn of chatReadyListeners) fn();
  };
  const cleanupListeners: Array<() => void> = [
    store.subscribe(() => {
      if (store.getSnapshot().iamDenied) {
        releaseActiveEmbeddedRef();
        activeInputActions = null;
        activeSessionIdFromCapsule = null;
        lastCapsuleSessionId = null;
        openedTabIdBySession.clear();
        sessionHandoffStore.clear();
        turnMetaById.clear();
      }
    }),
  ];
  const IAM_SSE_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000] as const;
  let iamEventSource: EventSource | null = null;
  let iamSseTimer: ReturnType<typeof setTimeout> | null = null;
  let iamSseFailures = 0;
  let lastIamSignedIn: boolean | null = null;
  let lastIamPrincipalKey: string | null = null;
  let sidebarMirrorUnsubscribes: Array<() => void> = [];

  const clearSidebarMirrorSubs = () => {
    for (const unsub of sidebarMirrorUnsubscribes.splice(0)) {
      try { unsub(); } catch { /* ignore */ }
    }
  };

  const bindSidebarMirrorSubs = (rightSvc: typeof sidebarRightRef) => {
    clearSidebarMirrorSubs();
    if (!rightSvc) return;
    if (typeof rightSvc.mounted?.subscribe === 'function') {
      const unsub = rightSvc.mounted.subscribe(() => { syncRightPaneMirror(); });
      if (typeof unsub === 'function') sidebarMirrorUnsubscribes.push(unsub);
    }
    if (typeof rightSvc.openTabs?.subscribe === 'function') {
      const unsub = rightSvc.openTabs.subscribe(() => { syncRightPaneMirror(); });
      if (typeof unsub === 'function') sidebarMirrorUnsubscribes.push(unsub);
    }
    syncRightPaneMirror();
  };

  const closeIamEventStream = () => {
    if (iamSseTimer !== null) {
      clearTimeout(iamSseTimer);
      iamSseTimer = null;
    }
    if (iamEventSource) {
      const closing = iamEventSource;
      iamEventSource = null;
      try { closing.close(); } catch { /* already closed */ }
    }
  };

  const ensureIamEventStream = (opts?: { resetBackoff?: boolean }) => {
    if (disposed) return;
    if (opts?.resetBackoff) {
      iamSseFailures = 0;
      if (iamSseTimer !== null) {
        clearTimeout(iamSseTimer);
        iamSseTimer = null;
      }
    }
    if (!iamEventSource) openIamEventStream();
  };

  const openIamEventStream = () => {
    if (disposed || typeof window === 'undefined' || typeof window.EventSource !== 'function') return;
    if (iamEventSource) return;
    let source: EventSource;
    try {
      source = new window.EventSource('/api/forge-iam/events');
    } catch {
      return;
    }
    iamEventSource = source;
    source.onmessage = (event) => {
      if (disposed || iamEventSource !== source) return;
      let view: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(String(event.data ?? ''));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          view = parsed as Record<string, unknown>;
        }
      } catch {
        return;
      }
      if (!view) return;
      iamSseFailures = 0;
      const isReady = view.signedIn === true && view.state === 'ready';
      const principalKey = isReady ? extractIamPrincipalKey(view) : null;
      if (!isReady) {
        const shouldClean = lastIamSignedIn === true || lastIamPrincipalKey !== null || !store.getSnapshot().iamDenied;
        lastIamSignedIn = false;
        lastIamPrincipalKey = null;
        if (shouldClean) {
          clearBgSync();
          clearToolRefresh();
          store.handleIamStateChange?.({ signedIn: false, principalKey: null });
        }
        return;
      }
      const switchedPrincipal = lastIamPrincipalKey !== null && principalKey !== null && principalKey !== lastIamPrincipalKey;
      const recoveredFromSignedOut = lastIamSignedIn === false;
      lastIamSignedIn = true;
      lastIamPrincipalKey = principalKey;
      if (switchedPrincipal) {
        clearBgSync();
        clearToolRefresh();
        store.handleIamStateChange?.({ signedIn: false, principalKey: null });
        if (mounted && !store.getSnapshot().offline) {
          void store.refreshBootstrap({ force: true });
          scheduleBgSync();
        }
      } else if (recoveredFromSignedOut) {
        if (mounted && !store.getSnapshot().offline) {
          void store.refreshBootstrap({ force: true });
          scheduleBgSync();
        } else if (!mounted) {
          void refreshAvailability(true);
        }
      }
    };
    source.onerror = () => {
      if (iamEventSource !== source) return;
      try { source.close(); } catch { /* ignore */ }
      iamEventSource = null;
      if (disposed) return;
      const delayIdx = Math.min(iamSseFailures, IAM_SSE_RETRY_DELAYS_MS.length - 1);
      const baseDelay = IAM_SSE_RETRY_DELAYS_MS[delayIdx];
      iamSseFailures += 1;
      const jitter = Math.floor(Math.random() * Math.min(1_000, Math.round(baseDelay * 0.1)));
      if (iamSseTimer !== null) clearTimeout(iamSseTimer);
      iamSseTimer = setTimeout(() => {
        iamSseTimer = null;
        if (disposed) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        openIamEventStream();
      }, baseDelay + jitter);
    };
  };
  try {
    const disposeLocale = ctx.locale?.register?.(MAIL_LOCALE_NS, MAIL_LOCALE_DICT);
    if (typeof disposeLocale === 'function') cleanupListeners.push(disposeLocale);
  } catch {
    // Optional locale registration failed; fall back to built-in Chinese labels.
  }

  let mounted = false;
  let disposed = false;
  let checking = false;
  let configMissing = false;
  let chatCardsMounted = false;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryAttempt = 0;
  let styleDisposer: (() => void) | null = null;
  const slotDisposers: Array<() => void> = [];
  const chatCardSlotDisposers: Array<() => void> = [];

  function clearBgSync(): void {
    if (bgSyncTimer !== null) clearTimeout(bgSyncTimer);
    bgSyncTimer = null;
  }

  function clearToolRefresh(): void {
    if (toolRefreshTimer !== null) clearTimeout(toolRefreshTimer);
    toolRefreshTimer = null;
  }

  function scheduleBgSync(): void {
    if (disposed || !mounted || bgSyncTimer !== null) return;
    const rawSec = Number(store.getSnapshot().bootstrap?.settings?.syncIntervalSec ?? 60);
    const delayMs = Math.min(3_600, Math.max(120, Number.isFinite(rawSec) ? rawSec : 120)) * 1000;
    bgSyncTimer = setTimeout(() => {
      bgSyncTimer = null;
      if (disposed || !mounted) return;
      const snap = store.getSnapshot();
      if (!(typeof document !== 'undefined' && document.hidden) && !snap.offline && !snap.iamDenied) {
        void store.refreshBootstrap();
      }
      scheduleBgSync();
    }, delayMs);
  }

  function scheduleToolRefresh(): void {
    if (disposed || !mounted) return;
    clearToolRefresh();
    toolRefreshTimer = setTimeout(() => {
      toolRefreshTimer = null;
      if (disposed || !mounted) return;
      const snap = store.getSnapshot();
      if (!snap.offline && !snap.iamDenied) void store.refreshBootstrap();
    }, 800);
  }

  const runtimeAuthTurnDefinition = createMailAuthTurnDefinition(scheduleToolRefresh);
  const mailTriggerSource = createMailReferenceTriggerSource({
    store,
    icon: MailIcon,
    isAvailable: () => mounted && !disposed,
  });
  const mailCommandContribution = createMailCommandContribution({
    store,
    icon: MailIcon,
    isAvailable: () => mounted && !disposed,
  });

  function disposeInputTrigger(): void {
    const fn = inputTriggerDisposer;
    inputTriggerDisposer = null;
    if (typeof fn === 'function') {
      try {
        fn();
      } catch {
        // Ignore host trigger disposal errors.
      }
    }
  }

  function syncInputTriggerRegistration(): void {
    if (!mounted || disposed || !inputTriggersRef || typeof inputTriggersRef.registerSource !== 'function') {
      disposeInputTrigger();
      return;
    }
    if (inputTriggerDisposer) return;
    try {
      const unregister = inputTriggersRef.registerSource(mailTriggerSource);
      inputTriggerDisposer = typeof unregister === 'function' ? unregister : () => {};
    } catch {
      inputTriggerDisposer = null;
    }
  }

  function disposeCommandUi(): void {
    const fn = commandUiDisposer;
    commandUiDisposer = null;
    if (typeof fn === 'function') {
      try {
        fn();
      } catch {
        // Ignore host command disposal errors.
      }
    }
  }

  function syncCommandUiRegistration(): void {
    if (!mounted || disposed || !commandUiRef || typeof commandUiRef.register !== 'function') {
      disposeCommandUi();
      return;
    }
    if (commandUiDisposer) return;
    try {
      const unregister = commandUiRef.register(mailCommandContribution);
      commandUiDisposer = typeof unregister === 'function' ? unregister : () => {};
    } catch {
      commandUiDisposer = null;
    }
  }

  function disposeContextMenus(): void {
    const fn = contextMenuDisposer;
    contextMenuDisposer = null;
    if (typeof fn === 'function') {
      try {
        fn();
      } catch {
        // Ignore context menu disposal errors.
      }
    }
  }

  function syncContextMenuRegistration(): void {
    if (!mounted || disposed || !contextMenusRef || typeof contextMenusRef.register !== 'function') {
      disposeContextMenus();
      return;
    }
    if (contextMenuDisposer) return;
    try {
      contextMenuDisposer = registerMailContextMenuProvider({
        contextMenus: contextMenusRef,
        getDispatch: () => contextMenuDispatcher,
      });
    } catch {
      contextMenuDisposer = null;
    }
  }

  function disposeShortcuts(): void {
    const fn = shortcutsDisposer;
    shortcutsDisposer = null;
    if (typeof fn === 'function') {
      try {
        fn();
      } catch {
        // Ignore shortcut disposal errors.
      }
    }
  }

  function notifyResourcesChanged(scope?: MailResourceInvalidation | null): void {
    for (const listener of [...resourceInvalidationListeners]) {
      try {
        listener(scope);
      } catch {
        // Ignore subscriber errors.
      }
    }
  }

  function disposeResources(): void {
    const fn = resourcesDisposer;
    resourcesDisposer = null;
    if (typeof fn === 'function') {
      try {
        fn();
      } catch {
        // Ignore resource provider disposal errors.
      }
    }
  }

  function syncResourcesRegistration(): void {
    const snap = store.getSnapshot();
    const canExpose = mounted && !disposed && !snap.iamDenied && resolveMailAccess(snap).canBrowseLocal;
    if (!canExpose || !resourcesRef || typeof resourcesRef.register !== 'function') {
      disposeResources();
      return;
    }
    if (resourcesDisposer) return;
    try {
      const dispose = resourcesRef.register(createMailResourceProvider({
        store,
        subscribeInvalidations: (listener) => {
          resourceInvalidationListeners.add(listener);
          return () => {
            resourceInvalidationListeners.delete(listener);
          };
        },
      }));
      resourcesDisposer = typeof dispose === 'function' ? dispose : () => {};
    } catch {
      resourcesDisposer = null;
    }
  }

  function disposeActionCard(): void {
    const fn = actionCardDisposer;
    actionCardDisposer = null;
    if (typeof fn === 'function') {
      try {
        fn();
      } catch {
        // Ignore action card disposal errors.
      }
    }
  }

  function syncActionCardRegistration(): void {
    if (!mounted || disposed || !actionCardsRef || typeof actionCardsRef.register !== 'function') {
      disposeActionCard();
      return;
    }
    if (actionCardDisposer) return;
    try {
      const dispose = actionCardsRef.register({
        action: MAIL_CREATE_TODO_ACTION,
        locale: MAIL_LOCALE_NS,
        Body: (props: MailActionCardBodyProps) => React.createElement(MailActionCardBody, { ...props, store }),
      });
      actionCardDisposer = typeof dispose === 'function' ? dispose : () => {};
    } catch {
      actionCardDisposer = null;
    }
  }

  function syncShortcutsRegistration(): void {
    if (!mounted || disposed || !shortcutsRef || typeof shortcutsRef.register !== 'function') {
      disposeShortcuts();
      return;
    }
    if (shortcutsDisposer) return;
    try {
      shortcutsDisposer = registerMailShortcuts({
        shortcuts: shortcutsRef,
        getActivePanelId: () => currentActivePanelId,
        handlers: {
          open: () => {
            store.openMailPanel?.();
          },
          quickOverlay: () => {
            const snap = store.getSnapshot();
            store.setQuickOverlayOpen?.(!snap.quickOverlayOpen);
          },
          globalSearch: () => {
            store.requestNavigation?.({ openGlobalSearch: true });
            store.openMailPanel?.();
          },
          compose: () => {
            store.requestNavigation?.({ view: 'mail', openComposeNew: true });
            store.openMailPanel?.();
          },
        },
      });
    } catch {
      shortcutsDisposer = null;
    }
  }

  function mountRightPaneTab(): void {
    if (!mounted || disposed || sidebarRightTabRegistered) return;
    const tabsSvc = sidebarRightTabsRef;
    if (!tabsSvc || typeof tabsSvc.register !== 'function') return;
    const scopeSlots = sidebarRightScopeSlots ?? ctx.slots;
    try {
      const disposeDef = tabsSvc.register({
        id: PLUGIN_ID,
        kind: MAIN_PANEL_KEY,
        multiple: false,
        priority: 'extension',
        title: () => '小原邮件',
      });
      if (typeof disposeDef === 'function') rightPaneDisposers.push(disposeDef);
      sidebarRightTabRegistered = true;
    } catch {
      // Host refused tab registration; openRightPane falls back to main workbench.
      return;
    }
    if (scopeSlots && typeof scopeSlots.inject === 'function' && typeof scopeSlots.register === 'function') {
      try {
        const disposePane = scopeSlots.inject('sidebar.right.pane.tab', () => scopeSlots.register({
          name: 'sidebar.right.pane.tab',
          key: PLUGIN_ID,
          inject: (sessionId: string) => ({ sessionId }),
        }, RightPaneEntry));
        if (typeof disposePane === 'function') rightPaneDisposers.push(disposePane);
      } catch {
        // Optional slot unavailable.
      }
      try {
        const disposeTitle = scopeSlots.inject('sidebar.right.pane.tab.title', () => scopeSlots.register({
          name: 'sidebar.right.pane.tab.title',
          key: PLUGIN_ID,
        }, RightPaneTitle));
        if (typeof disposeTitle === 'function') rightPaneDisposers.push(disposeTitle);
      } catch {
        // Optional slot unavailable.
      }
    }
  }

  function unmountRightPaneTab(): void {
    sidebarRightTabRegistered = false;
    for (const dispose of rightPaneDisposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
        // Ignore host tab disposal errors.
      }
    }
  }

  if (typeof ctx.inject === 'function') {
    try {
      const disposeLayout = ctx.inject(['layout'], (scope) => {
        layoutRef = scope?.layout ?? null;
        return () => {
          if (layoutRef === (scope?.layout ?? null)) layoutRef = null;
        };
      });
      if (typeof disposeLayout === 'function') cleanupListeners.push(disposeLayout as () => void);
    } catch {
      // Optional layout service missing: keep graceful fallback.
    }
    try {
      const disposeSettingsNav = ctx.inject(['settingsNavigation'], (scope) => {
        const svc = (scope as unknown as { settingsNavigation?: unknown })?.settingsNavigation ?? null;
        settingsNavigationRef = svc;
        notifySettingsNav();
        return () => {
          if (settingsNavigationRef === svc) {
            settingsNavigationRef = null;
            notifySettingsNav();
          }
        };
      });
      if (typeof disposeSettingsNav === 'function') cleanupListeners.push(disposeSettingsNav as () => void);
    } catch {
      // Optional settingsNavigation service unavailable.
    }
    try {
      const disposeSidebarRightTabs = ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
        const s = scope as unknown as {
          sidebarRight?: typeof sidebarRightRef;
          sidebarRightTabs?: { register?: (def: Record<string, unknown>) => (() => void) | void };
          slots?: SlotService;
        };
        const rightSvc = s?.sidebarRight ?? null;
        const tabsSvc = s?.sidebarRightTabs ?? null;
        const scopeSlots = s?.slots ?? null;
        if (rightSvc) {
          sidebarRightRef = rightSvc;
          bindSidebarMirrorSubs(rightSvc);
        }
        sidebarRightTabsRef = tabsSvc;
        sidebarRightScopeSlots = scopeSlots;
        if (mounted) mountRightPaneTab();
        return () => {
          unmountRightPaneTab();
          if (sidebarRightTabsRef === tabsSvc) sidebarRightTabsRef = null;
          if (sidebarRightScopeSlots === scopeSlots) sidebarRightScopeSlots = null;
          if (sidebarRightRef === rightSvc) {
            clearSidebarMirrorSubs();
            sidebarRightRef = null;
          }
        };
      });
      if (typeof disposeSidebarRightTabs === 'function') cleanupListeners.push(disposeSidebarRightTabs as () => void);
    } catch {
      // Optional sidebarRightTabs service unavailable.
    }
    try {
      const disposeSidebarRight = ctx.inject(['sidebarRight'], (scope) => {
        const s = scope as unknown as { sidebarRight?: typeof sidebarRightRef };
        const owned = s?.sidebarRight ?? null;
        if (!sidebarRightRef && owned) {
          sidebarRightRef = owned;
          bindSidebarMirrorSubs(owned);
        }
        return () => {
          if (sidebarRightRef === owned) {
            clearSidebarMirrorSubs();
            sidebarRightRef = null;
          }
        };
      });
      if (typeof disposeSidebarRight === 'function') cleanupListeners.push(disposeSidebarRight as () => void);
    } catch {
      // Optional sidebarRight service unavailable.
    }
    try {
      const disposeConv = ctx.inject(['conversation', 'sessions'], (scope) => {
        const s = scope as unknown as { conversation?: typeof conversationRef; sessions?: typeof sessionsRef };
        conversationRef = s?.conversation ?? null;
        sessionsRef = s?.sessions ?? null;
        return () => {
          if (conversationRef === (s?.conversation ?? null)) conversationRef = null;
          if (sessionsRef === (s?.sessions ?? null)) sessionsRef = null;
        };
      });
      if (typeof disposeConv === 'function') cleanupListeners.push(disposeConv as () => void);
    } catch {
      // Optional conversation draft bridge unavailable.
    }
    try {
      const disposeUiConv = ctx.inject(['uiConversation'], (scope) => {
        const uiConv = (scope as unknown as {
          uiConversation?: {
            events?: { register?: (def: unknown) => unknown };
            userText?: { register?: (rule: unknown) => (() => void) | void };
            binding?: (sid: string) => { target?: (name: string) => { getSnapshot?: () => unknown } | null | undefined } | null | undefined;
          };
        })?.uiConversation ?? null;
        uiConversationRef = uiConv;
        let disposeUserText: (() => void) | null = null;
        if (typeof uiConv?.userText?.register === 'function') {
          try {
            const ret = uiConv.userText.register(mailReferenceUserTextRule);
            if (typeof ret === 'function') disposeUserText = ret;
          } catch {
            // Optional userText registry rejected duplicate or unsupported rule.
          }
        }
        const events = uiConv?.events;
        if (!events || typeof events.register !== 'function') {
          return () => {
            if (disposeUserText) disposeUserText();
            if (uiConversationRef === uiConv) uiConversationRef = null;
          };
        }
        const disposeNode = events.register(runtimeAuthTurnDefinition);
        const turnMetaDef = {
          kind: 'forge-mail-turn-meta',
          match(event: { type?: string; data?: Record<string, unknown> }) {
            const t = event?.type;
            const d = event?.data ?? {};
            if (t !== 'turn/start' && t !== 'user/message' && t !== 'tool/call' && t !== 'tool/result' && t !== 'assistant/message') {
              return null;
            }
            const turn = d.turn;
            if (typeof turn !== 'number' || !Number.isFinite(turn)) return null;
            return { id: String(turn), role: t === 'turn/start' ? 'start' as const : 'update' as const };
          },
          start() {
            return { isMailRelated: false };
          },
          update(
            context: { state?: { isMailRelated: boolean } },
            match: { event: { type?: string; data?: Record<string, unknown> } },
          ) {
            const prev = context.state ?? { isMailRelated: false };
            const ev = match.event;
            const d = ev?.data ?? {};
            let isMailRelated = prev.isMailRelated;
            if (ev.type === 'tool/call' || ev.type === 'tool/result') {
              const name = typeof d.toolName === 'string' ? d.toolName : (typeof d.name === 'string' ? d.name : '');
              if (name && (MAIL_TOOL_NAMES as readonly string[]).includes(name)) isMailRelated = true;
            } else if (ev.type === 'user/message') {
              const raw = typeof d.text === 'string' ? d.text : JSON.stringify(d.content ?? d.message ?? '');
              if (raw.includes('forge-mail:')) isMailRelated = true;
            } else if (ev.type === 'assistant/message') {
              const msg = (d.message && typeof d.message === 'object') ? d.message as { id?: unknown; content?: unknown } : null;
              const msgId = typeof msg?.id === 'string' ? msg.id : '';
              const text = extractAssistantVisibleTextFromParts(msg?.content);
              if (msgId && text) {
                recordTurnMeta(msgId, text, isMailRelated || text.includes('forge-mail:'));
              }
            }
            return isMailRelated === prev.isMailRelated ? prev : { isMailRelated };
          },
          buildLocationData: () => null,
        };
        let disposeTurnMeta: (() => void) | null = null;
        try {
          const retMeta = events.register(turnMetaDef);
          if (typeof retMeta === 'function') disposeTurnMeta = retMeta as () => void;
        } catch {
          // Optional turn-meta tracker rejected on older host contract.
        }
        uiConversationReady = true;
        syncChatTurnTailReady();
        return () => {
          uiConversationReady = false;
          syncChatTurnTailReady();
          if (disposeUserText) disposeUserText();
          if (disposeTurnMeta) disposeTurnMeta();
          turnMetaById.clear();
          if (uiConversationRef === uiConv) uiConversationRef = null;
          if (typeof disposeNode === 'function') (disposeNode as () => void)();
        };
      });
      if (typeof disposeUiConv === 'function') cleanupListeners.push(disposeUiConv as () => void);
    } catch {
      // Optional uiConversation service unavailable.
    }
    try {
      const disposeWorkspaces = ctx.inject(['workspaces'], (scope) => {
        const ws = (scope as unknown as { workspaces?: typeof workspacesRef })?.workspaces ?? null;
        workspacesRef = ws;
        return () => {
          if (workspacesRef === ws) workspacesRef = null;
        };
      });
      if (typeof disposeWorkspaces === 'function') cleanupListeners.push(disposeWorkspaces as () => void);
    } catch {
      // Optional workspaces service unavailable (e.g. office mode).
    }
    try {
      const disposeUiWorkspace = ctx.inject(['uiWorkspace'], (scope) => {
        const uiWs = (scope as unknown as { uiWorkspace?: typeof uiWorkspaceRef })?.uiWorkspace ?? null;
        uiWorkspaceRef = uiWs;
        return () => {
          if (uiWorkspaceRef === uiWs) uiWorkspaceRef = null;
        };
      });
      if (typeof disposeUiWorkspace === 'function') cleanupListeners.push(disposeUiWorkspace as () => void);
    } catch {
      // Optional uiWorkspace cross-session handoff unavailable.
    }
    try {
      const disposeTriggers = ctx.inject(['inputTriggers'], (scope) => {
        const owned = (scope as unknown as { inputTriggers?: typeof inputTriggersRef })?.inputTriggers ?? null;
        inputTriggersRef = owned;
        syncInputTriggerRegistration();
        return () => {
          if (inputTriggersRef === owned) {
            inputTriggersRef = null;
            disposeInputTrigger();
          }
        };
      });
      if (typeof disposeTriggers === 'function') cleanupListeners.push(disposeTriggers as () => void);
    } catch {
      // Optional inputTriggers service unavailable.
    }
    try {
      const disposeCommands = ctx.inject(['commandUi'], (scope) => {
        const owned = (scope as unknown as { commandUi?: typeof commandUiRef })?.commandUi ?? null;
        commandUiRef = owned;
        syncCommandUiRegistration();
        return () => {
          if (commandUiRef === owned) {
            commandUiRef = null;
            disposeCommandUi();
          }
        };
      });
      if (typeof disposeCommands === 'function') cleanupListeners.push(disposeCommands as () => void);
    } catch {
      // Optional commandUi service unavailable.
    }
    try {
      const disposeMenus = ctx.inject(['contextMenus'], (scope) => {
        const owned = (scope as unknown as { contextMenus?: HostContextMenusService })?.contextMenus ?? null;
        contextMenusRef = owned;
        syncContextMenuRegistration();
        return () => {
          if (contextMenusRef === owned) {
            contextMenusRef = null;
            disposeContextMenus();
          }
        };
      });
      if (typeof disposeMenus === 'function') cleanupListeners.push(disposeMenus as () => void);
    } catch {
      // Optional contextMenus service unavailable.
    }
    try {
      const disposeShortcutSvc = ctx.inject(['shortcuts'], (scope) => {
        const owned = (scope as unknown as { shortcuts?: HostShortcutsService })?.shortcuts ?? null;
        shortcutsRef = owned;
        syncShortcutsRegistration();
        return () => {
          if (shortcutsRef === owned) {
            shortcutsRef = null;
            disposeShortcuts();
          }
        };
      });
      if (typeof disposeShortcutSvc === 'function') cleanupListeners.push(disposeShortcutSvc as () => void);
    } catch {
      // Optional shortcuts service unavailable.
    }
    try {
      const disposeActionCardsSvc = ctx.inject(['actionCards'], (scope) => {
        const owned = (scope as unknown as { actionCards?: typeof actionCardsRef })?.actionCards ?? null;
        actionCardsRef = owned;
        syncActionCardRegistration();
        return () => {
          if (actionCardsRef === owned) {
            actionCardsRef = null;
            disposeActionCard();
          }
        };
      });
      if (typeof disposeActionCardsSvc === 'function') cleanupListeners.push(disposeActionCardsSvc as () => void);
    } catch {
      // Optional actionCards service unavailable.
    }
    try {
      const disposeResourcesSvc = ctx.inject(['resources'], (scope) => {
        const owned = (scope as unknown as { resources?: SlotContext['resources'] })?.resources ?? null;
        resourcesRef = owned;
        syncResourcesRegistration();
        return () => {
          if (resourcesRef === owned) {
            resourcesRef = null;
            disposeResources();
          }
        };
      });
      if (typeof disposeResourcesSvc === 'function') cleanupListeners.push(disposeResourcesSvc as () => void);
    } catch {
      // Optional resources service unavailable.
    }
  }

  function MailIcon({ size = 16 }: { size?: number; active?: boolean }) {
    return React.createElement(
      'svg',
      {
        xmlns: 'http://www.w3.org/2000/svg',
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
      React.createElement('rect', { key: 'body', x: 2, y: 3.25, width: 12, height: 9.5, rx: 1.5 }),
      React.createElement('path', { key: 'flap', d: 'M2.5 4.25 8 8.5l5.5-4.25' }),
    );
  }

  function SidebarTrailingBadge() {
    const [snap, setSnap] = React.useState(() => store.getSnapshot());
    React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), []);
    const access = resolveMailAccess(snap);
    if (snap.iamDenied || snap.offline || access.isHardUnavailable) return null;
    const auth = snap.bootstrap?.auth;
    if (auth?.state === 'needs-login' && (auth.reason === 'session-expired' || access.isLocalReadOnly)) {
      return React.createElement(
        'span',
        { className: 'fmail-sidebar-badge', 'data-tone': 'warn' },
        '需验证',
      );
    }
    const unread = snap.bootstrap?.unreadCount;
    if (access.isConnected && typeof unread === 'number' && unread > 0) {
      return React.createElement(
        'span',
        {
          className: 'fmail-sidebar-badge',
          'data-tone': 'unread',
          'aria-label': `${unread} 封未读`,
        },
        unread > 99 ? '99+' : String(unread),
      );
    }
    return null;
  }

  function MailMain(props: {
    usePanelInfo?: (selector: (info: { activePanelId: string | null }) => string | null) => string | null;
    useContextMenu?: () => {
      getTriggerProps?: (target: unknown, handlers?: Record<string, unknown>) => Record<string, unknown>;
    };
    SessionProvider?: React.ComponentType<{ session: MailSessionReference; children?: React.ReactNode }>;
    renderSlot?: (name: string, props?: Record<string, unknown>) => React.ReactNode;
  }) {
    const activePanelId = typeof props?.usePanelInfo === 'function'
      ? props.usePanelInfo((info) => info.activePanelId)
      : null;
    const active = typeof props?.usePanelInfo === 'function'
      ? activePanelId === MAIN_PANEL_KEY
      : true;
    const hasEmbeddedProviders = Boolean(props?.SessionProvider && props?.renderSlot);
    React.useEffect(() => {
      embeddedHostProvidersReady = hasEmbeddedProviders;
      return () => {
        embeddedHostProvidersReady = false;
      };
    }, [hasEmbeddedProviders]);
    const [settingsOpener, setSettingsOpener] = React.useState<(() => void) | undefined>(() => {
      const opener = getSettingsOpener();
      return opener ? () => opener(MAIN_PANEL_KEY) : undefined;
    });
    React.useEffect(() => {
      const update = () => {
        const opener = getSettingsOpener();
        setSettingsOpener(() => (opener ? () => opener(MAIN_PANEL_KEY) : undefined));
      };
      settingsNavListeners.add(update);
      update();
      return () => {
        settingsNavListeners.delete(update);
      };
    }, []);
    React.useEffect(() => {
      currentActivePanelId = active ? MAIN_PANEL_KEY : activePanelId;
      return () => {
        if (currentActivePanelId === MAIN_PANEL_KEY) currentActivePanelId = null;
      };
    }, [active, activePanelId]);
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件界面加载异常，请重试' },
      React.createElement(App, {
        store,
        panelActive: active,
        onOpenSettings: settingsOpener,
        useContextMenu: props?.useContextMenu,
        SessionProvider: props?.SessionProvider,
        renderSlot: props?.renderSlot,
        embeddedChatBridge,
      }),
    );
  }

  function MailEmbeddedChatView(viewProps: {
    renderSlot?: (name: string, props?: Record<string, unknown>) => React.ReactNode;
  }) {
    return typeof viewProps?.renderSlot === 'function'
      ? viewProps.renderSlot('conversation.session', { view: 'chat' })
      : null;
  }

  function MailEmbeddedConversationEntry(props: {
    sessionId?: string;
    useSession?: (selector: (s: { blank?: boolean; awaitingFirstTurn?: boolean; running?: boolean; promptAttempted?: boolean; openState?: string }) => unknown) => {
      blank?: boolean;
      awaitingFirstTurn?: boolean;
      running?: boolean;
      promptAttempted?: boolean;
      openState?: string;
    };
    useConversation?: (selector: (c: { activeTargets?: { size?: number } }) => unknown) => { activeTargets?: { size?: number } };
    useSessions?: (selector: (s: { byId?: Record<string, { blank?: boolean }> }) => boolean | undefined) => boolean | undefined;
    renderFactorySlot?: (
      name: string,
      input: Record<string, unknown>,
      options?: { slots?: Record<string, React.ComponentType<any>> },
    ) => React.ReactNode;
    headline?: string;
    onWorkspaceSelected?: (workspaceId: string, adopt: (sessionId: string) => void) => Promise<void> | void;
  }) {
    const session = typeof props?.useSession === 'function'
      ? props.useSession((value) => value)
      : { blank: true, openState: 'open' };
    const conversation = typeof props?.useConversation === 'function'
      ? props.useConversation((value) => value)
      : { activeTargets: { size: 0 } };
    const blankSummary = typeof props?.useSessions === 'function' && props.sessionId
      ? props.useSessions((state) => state?.byId?.[props.sessionId!]?.blank)
      : undefined;
    const active = (conversation?.activeTargets?.size ?? 0) > 0
      || (!session?.blank && !session?.awaitingFirstTurn)
      || session?.running === true;
    const settling = !active && !session?.promptAttempted && session?.openState === 'loading' && blankSummary !== true;
    const hero = !active && !session?.promptAttempted && (session?.openState === 'open' || blankSummary === true);
    const phase = settling ? 'settling' : (hero ? 'hero' : 'active');
    if (typeof props?.renderFactorySlot !== 'function') return null;
    return React.createElement(
      'div',
      {
        className: 'fmail-embedded-conversation-slot',
        'data-fmail-embedded-session': props.sessionId ?? '',
        'data-fmail-embedded-phase': phase,
      },
      props.renderFactorySlot(
        'conversation.content',
        {
          variant: 'embedded',
          phase,
          hero,
          ...(props.headline ? { headline: props.headline } : {}),
          ...(props.onWorkspaceSelected ? { onWorkspaceSelected: props.onWorkspaceSelected } : {}),
        },
        { slots: { views: MailEmbeddedChatView } },
      ),
    );
  }

  function WorkspaceMarkEntry(props: { sessionId?: string | null }) {
    const [snap, setSnap] = React.useState(() => store.getSnapshot());
    React.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), []);
    if (snap.iamDenied || !props?.sessionId) return null;
    const boundWsId = snap.mailWorkspace?.status === 'ready' ? snap.mailWorkspace.workspaceId : null;
    if (!boundWsId) return null;
    const wsSnap = readWorkspaceListSnapshot();
    const matched = wsSnap.items.find((item) => (item?.workspaceId ?? item?.id) === boundWsId);
    if (!matched || !Array.isArray(matched.sessionIds) || !matched.sessionIds.includes(props.sessionId)) {
      return null;
    }
    return React.createElement(
      'span',
      { className: 'fmail-ws-mark', 'aria-hidden': true },
      React.createElement(MailIcon, { size: 12 }),
    );
  }

  function SettingsSection() {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件设置加载异常，请重试' },
      React.createElement(Settings, { store }),
    );
  }

  function CapsuleEntry(props: { inputActions?: ComposerInputFace; sessionId?: string | null }) {
    const inputActions = props?.inputActions ?? null;
    const sessionId = typeof props?.sessionId === 'string' && props.sessionId ? props.sessionId : null;
    React.useEffect(() => {
      if (inputActions) activeInputActions = inputActions;
      if (sessionId) {
        activeSessionIdFromCapsule = sessionId;
        lastCapsuleSessionId = sessionId;
      }
      return () => {
        if (inputActions && activeInputActions === inputActions) activeInputActions = null;
        if (sessionId && activeSessionIdFromCapsule === sessionId) activeSessionIdFromCapsule = null;
      };
    }, [inputActions, sessionId]);
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件' },
      React.createElement(ComposerCapsule, { store, sessionId }),
    );
  }

  function QuickOverlayEntry() {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件速览加载异常' },
      React.createElement(QuickOverlay, { store }),
      React.createElement(GlobalToast, { store }),
    );
  }

  function ComposerDockEntry(props: { sessionId?: string | null }) {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件上下文提示异常' },
      React.createElement(MailComposerDock, { store, sessionId: props?.sessionId ?? null }),
    );
  }

  function InputDockEntry(props: { sessionId?: string | null }) {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件提示条异常' },
      React.createElement(MailInputDock, { store, sessionId: props?.sessionId ?? null }),
    );
  }

  function MailRefIconEntry(props: { size?: number; className?: string; ref?: string; reference?: { ref?: string } }) {
    const rawRef = String(props?.reference?.ref ?? props?.ref ?? '');
    const iconSize = props?.size ?? 14;
    const iconNode = rawRef.includes(':todo:')
      ? React.createElement(IconCheckCircle, { size: iconSize })
      : rawRef.includes(':knowledge:')
        ? React.createElement(IconBookRules, { size: iconSize })
        : React.createElement(MailIcon, { size: iconSize });
    return React.createElement(
      'span',
      { className: props?.className ? `fmail-ref-icon ${props.className}` : 'fmail-ref-icon' },
      iconNode,
    );
  }

  function UserTextRefEntry(props: {
    sessionId?: string | null;
    node?: { data?: { ref?: string; kind?: 'msg' | 'todo' | 'knowledge'; targetId?: string; label?: string } };
    raw?: string;
    interactive?: boolean;
  }) {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件引用' },
      React.createElement(MailUserTextReference, {
        store,
        sessionId: props?.sessionId ?? null,
        node: props?.node,
        raw: props?.raw,
        interactive: props?.interactive,
      }),
    );
  }

  function CompanionHeaderUtilityEntry(props: { sessionId?: string | null }) {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件伴读开关异常' },
      React.createElement(MailCompanionHeaderButton, { store, sessionId: props?.sessionId ?? null }),
    );
  }

  function AssistantActionsEntry(props: { sessionId?: string | null; messageId?: string | null }) {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件回复动作异常' },
      React.createElement(MailAssistantActions, {
        store,
        sessionId: props?.sessionId ?? null,
        messageId: props?.messageId ?? null,
      }),
    );
  }

  function RightPaneEntry(props: { sessionId?: string | null }) {
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件侧栏加载异常，请重试' },
      React.createElement(MailRightPane, { store, sessionId: props?.sessionId ?? null }),
    );
  }

  function RightPaneTitle() {
    return React.createElement('span', null, '小原邮件');
  }

  const latestTurnSeqBySession = new Map<string, number>();
  const turnSeqListeners = new Set<() => void>();

  function AuthTurnTailEntry(props: { turn?: { data?: { get?: (key: string) => unknown } }; sessionId?: string | null; isLast?: boolean; seq?: number }) {
    const sid = typeof props?.sessionId === 'string' && props.sessionId.trim() ? props.sessionId.trim() : null;
    const seq = typeof props?.seq === 'number' && Number.isFinite(props.seq) ? props.seq : null;
    const [maxSeq, setMaxSeq] = React.useState<number | null>(() => (sid ? (latestTurnSeqBySession.get(sid) ?? seq) : seq));
    React.useEffect(() => {
      if (!sid || seq === null) return undefined;
      const prev = latestTurnSeqBySession.get(sid);
      if (prev === undefined || seq > prev) {
        latestTurnSeqBySession.delete(sid);
        latestTurnSeqBySession.set(sid, seq);
        if (latestTurnSeqBySession.size > 128) {
          const oldestKey = latestTurnSeqBySession.keys().next().value;
          if (oldestKey !== undefined) latestTurnSeqBySession.delete(oldestKey);
        }
        for (const fn of turnSeqListeners) fn();
      }
      const listener = () => setMaxSeq(latestTurnSeqBySession.get(sid) ?? seq);
      turnSeqListeners.add(listener);
      listener();
      return () => {
        turnSeqListeners.delete(listener);
      };
    }, [seq, sid]);
    const isLatestBySeq = sid === null || seq === null || maxSeq === null || seq >= maxSeq;
    const showSendCard = props?.isLast !== false && isLatestBySeq;
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件登录引导加载异常' },
      React.createElement(MailAuthTurnCard, { store, turn: props?.turn }),
      showSendCard
        ? React.createElement(MailSendLifecycleCard, { store, sessionId: sid })
        : null,
    );
  }

  function ToolViewEntry(props: { block?: { meta?: unknown; content?: Array<{ type?: string; text?: string }> }; phase?: string; sessionId?: string }) {
    const [tailReady, setTailReady] = React.useState(currentChatTurnTailReady);
    React.useEffect(() => {
      const listener = () => setTailReady(currentChatTurnTailReady);
      chatReadyListeners.add(listener);
      listener();
      return () => {
        chatReadyListeners.delete(listener);
      };
    }, []);
    return React.createElement(
      PluginErrorBoundary,
      { title: '小原邮件卡片加载异常' },
      React.createElement(MailToolViewCard, {
        store,
        block: props?.block,
        phase: props?.phase,
        showLoginButton: !tailReady,
        sessionId: props?.sessionId,
      }),
    );
  }

  function injectSlot(name: string, setup: () => void | (() => void), optional = false): void {
    try {
      const dispose = ctx.slots!.inject(name, setup);
      if (typeof dispose === 'function') slotDisposers.push(dispose);
    } catch (error) {
      if (!optional) throw error;
    }
  }

  function injectChatCardSlot(name: string, setup: () => void | (() => void), optional = false): void {
    try {
      const dispose = ctx.slots!.inject(name, () => {
        if (!styleDisposer) styleDisposer = injectMailStyles();
        return setup();
      });
      if (typeof dispose === 'function') chatCardSlotDisposers.push(dispose);
    } catch (error) {
      if (!optional) throw error;
    }
  }

  function mountChatCardSlots(): void {
    if (chatCardsMounted || disposed) return;
    chatCardsMounted = true;
    injectChatCardSlot('conversation.chat.turnTail', () => {
      const dispose = ctx.slots!.register({
        name: 'conversation.chat.turnTail',
        id: MAIL_AUTH_TURN_KEY,
        order: MAIL_AUTH_TURN_TAIL_ORDER,
        inject: (sessionId: string) => ({ sessionId }),
      }, AuthTurnTailEntry);
      turnTailReady = true;
      syncChatTurnTailReady();
      return () => {
        turnTailReady = false;
        syncChatTurnTailReady();
        if (typeof dispose === 'function') dispose();
      };
    }, true);

    for (const toolName of MAIL_TOOL_NAMES) {
      injectChatCardSlot('tool.call.toolview', () => ctx.slots!.register({
        name: 'tool.call.toolview',
        key: toolName,
        inject: (sessionId: string) => ({ sessionId }),
      }, ToolViewEntry), true);
    }
  }

  function disposeChatCardSlots(): void {
    if (!chatCardsMounted && chatCardSlotDisposers.length === 0) return;
    chatCardsMounted = false;
    turnTailReady = false;
    syncChatTurnTailReady();
    const toDispose = chatCardSlotDisposers.splice(0).reverse();
    for (const dispose of toDispose) {
      try {
        dispose();
      } catch {
        // Ignore host slot disposal errors.
      }
    }
  }

  function mountSlots(): void {
    if (mounted || disposed) return;
    mounted = true;
    if (!styleDisposer) styleDisposer = injectMailStyles();

    // The list id addresses the matching keyed `main` slot: the host owns
    // selection, so no private layout call is needed to open the panel.
    injectSlot('sidebar.panellist', () => ctx.slots!.register({
      name: 'sidebar.panellist',
      id: MAIN_PANEL_KEY,
      order: SIDEBAR_ENTRY_ORDER,
      label: '小原邮件',
    }, MailIcon));

    injectSlot('main', () => ctx.slots!.register({
      name: 'main',
      key: MAIN_PANEL_KEY,
      children: {
        [MAIL_EMBEDDED_CONVERSATION_SLOT]: { kind: 'single', scope: 'session' },
      },
    }, MailMain));

    injectSlot(MAIL_EMBEDDED_CONVERSATION_SLOT, () => {
      const dispose = ctx.slots!.register({
        name: MAIL_EMBEDDED_CONVERSATION_SLOT,
        locale: MAIL_LOCALE_NS,
      } as SlotRegistrationOptions, MailEmbeddedConversationEntry);
      embeddedSlotReady = true;
      return () => {
        embeddedSlotReady = false;
        if (typeof dispose === 'function') dispose();
      };
    }, true);

    injectSlot(MAIL_WORKSPACE_MARK_SLOT, () => ctx.slots!.register({
      name: MAIL_WORKSPACE_MARK_SLOT,
      id: MAIN_PANEL_KEY,
      order: SIDEBAR_ENTRY_ORDER,
      inject: (sessionId: string) => ({ sessionId }),
    }, WorkspaceMarkEntry), true);

    injectSlot('settings.section', () => ctx.slots!.register({
      name: 'settings.section',
      id: MAIN_PANEL_KEY,
      order: SETTINGS_SECTION_ORDER,
      label: '小原邮件',
    }, SettingsSection));

    injectSlot('settings.section.icon', () => ctx.slots!.register({
      name: 'settings.section.icon',
      id: MAIN_PANEL_KEY,
    }, MailIcon), true);

    injectSlot('sidebar.panellist.trailing', () => ctx.slots!.register({
      name: 'sidebar.panellist.trailing',
      id: MAIN_PANEL_KEY,
    }, SidebarTrailingBadge), true);

    injectSlot('conversation.input.left', () => ctx.slots!.register({
      name: 'conversation.input.left',
      id: MAIN_PANEL_KEY,
      order: COMPOSER_CAPSULE_ORDER,
      label: '小原邮件',
    }, CapsuleEntry), true);

    injectSlot('conversation.input.dock', () => ctx.slots!.register({
      name: 'conversation.input.dock',
      id: MAIL_INPUT_DOCK_ID,
      order: INPUT_DOCK_ORDER,
      inject: (sessionId: string) => ({ sessionId }),
    }, InputDockEntry), true);

    injectSlot('conversation.composer.dock', () => ctx.slots!.register({
      name: 'conversation.composer.dock',
      id: MAIL_DOCK_ID,
      order: COMPOSER_DOCK_ORDER,
      inject: (sessionId: string) => ({ sessionId }),
    }, ComposerDockEntry), true);

    injectSlot(MAIL_REF_ICON_SLOT, () => ctx.slots!.register({
      name: MAIL_REF_ICON_SLOT,
      key: MAIL_TRIGGER_SOURCE_NAME,
    }, MailRefIconEntry), true);

    injectSlot('conversation.user.text.node', () => ctx.slots!.register({
      name: 'conversation.user.text.node',
      key: MAIL_USER_TEXT_RULE_ID,
      priority: 100,
      inject: (sessionId: string) => ({ sessionId }),
    } as SlotRegistrationOptions, UserTextRefEntry), true);

    injectSlot('conversation.session.header.utilities', () => ctx.slots!.register({
      name: 'conversation.session.header.utilities',
      id: HEADER_UTILITY_ID,
      order: HEADER_UTILITY_ORDER,
      inject: (sessionId: string) => ({ sessionId }),
    }, CompanionHeaderUtilityEntry), true);

    injectSlot('conversation.chat.assistant-actions', () => ctx.slots!.register({
      name: 'conversation.chat.assistant-actions',
      id: ASSISTANT_ACTIONS_ID,
      order: ASSISTANT_ACTIONS_ORDER,
      inject: (sessionId: string) => ({ sessionId }),
    }, AssistantActionsEntry), true);

    injectSlot('shell.overlay', () => ctx.slots!.register({
      name: 'shell.overlay',
      id: MAIN_PANEL_KEY,
      order: QUICK_OVERLAY_ORDER,
    }, QuickOverlayEntry), true);

    mountChatCardSlots();
    mountRightPaneTab();
    syncInputTriggerRegistration();
    syncCommandUiRegistration();
    syncContextMenuRegistration();
    syncShortcutsRegistration();
    syncActionCardRegistration();
    syncResourcesRegistration();
    // Fetch live /bootstrap immediately after mounting so capsule/overlay confirm
    // absence of legacy dsh-mail conflict before rendering (CORP-DSH-PLAN-051 §4.3).
    void store.refreshBootstrap();
    scheduleBgSync();
  }

  function unmountSlots(): void {
    if (!mounted) return;
    mounted = false;
    embeddedSlotReady = false;
    embeddedHostProvidersReady = false;
    releaseActiveEmbeddedRef();
    disposeInputTrigger();
    disposeCommandUi();
    disposeContextMenus();
    disposeShortcuts();
    disposeActionCard();
    disposeResources();
    cancelPendingRightPaneOpen();
    unmountRightPaneTab();
    clearBgSync();
    clearToolRefresh();
    activeInputActions = null;
    activeSessionIdFromCapsule = null;
    lastCapsuleSessionId = null;
    const toDispose = slotDisposers.splice(0).reverse();
    for (const dispose of toDispose) {
      try {
        dispose();
      } catch {
        // Ignore host slot disposal errors.
      }
    }
  }

  function clearRetry(): void {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  }

  function scheduleRetry(): void {
    if (disposed || retryTimer !== null) return;
    const delay = REACHABILITY_RETRY_DELAYS_MS[Math.min(retryAttempt, REACHABILITY_RETRY_DELAYS_MS.length - 1)];
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (disposed) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshAvailability(true);
    }, delay);
  }

  async function refreshAvailability(force = false): Promise<void> {
    if (disposed || checking) return;
    checking = true;
    let reachable = false;
    try {
      const wasOffline = store.getSnapshot().offline;
      const res = await store.apiFetch<AvailabilitySnapshot>(
        force ? '/availability?refresh=1' : '/availability',
      );
      if (disposed) return;
      configMissing = res.ok && res.data.reason === 'config-missing';
      const visible = res.ok && res.data.visible === true;
      reachable = visible && res.data.reachable === true;
      store.setOffline(!reachable);
      if (res.ok && !configMissing) {
        mountChatCardSlots();
      }
      if (configMissing) {
        disposeChatCardSlots();
        clearRetry();
      }
      if (reachable) {
        retryAttempt = 0;
        clearRetry();
        ensureIamEventStream({ resetBackoff: true });
      }
      if (visible) {
        if (!mounted) {
          mountSlots();
        } else if (reachable && wasOffline) {
          void store.refreshBootstrap();
        }
      }
    } finally {
      checking = false;
      if (!disposed && !reachable && !configMissing) scheduleRetry();
    }
  }

  // Fail-closed: zero UI slots or styles until webmail reachability is confirmed.
  openIamEventStream();
  void refreshAvailability(false);

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    const onOnline = () => {
      ensureIamEventStream({ resetBackoff: true });
      if (configMissing) return;
      clearRetry();
      void refreshAvailability(true);
    };
    // Never tear down a mounted workspace on a transient browser offline event:
    // the draft may hold the user's only copy of unsaved text.
    const onOffline = () => {
      store.setOffline(true);
      scheduleRetry();
    };
    const onFocus = () => {
      ensureIamEventStream({ resetBackoff: true });
      syncRightPaneMirror();
      if (mounted && !store.getSnapshot().offline) void store.refreshBootstrap();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('focus', onFocus);
    cleanupListeners.push(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('focus', onFocus);
    });
  }
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const onVisibility = () => {
      if (!document.hidden) {
        ensureIamEventStream({ resetBackoff: true });
        if (!configMissing) void refreshAvailability(!mounted || store.getSnapshot().offline);
        if (mounted && !store.getSnapshot().offline) void store.refreshBootstrap();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    cleanupListeners.push(() => {
      document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  const teardown = () => {
    disposed = true;
    embeddedSlotReady = false;
    embeddedHostProvidersReady = false;
    releaseActiveEmbeddedRef();
    closeIamEventStream();
    clearSidebarMirrorSubs();
    settingsNavListeners.clear();
    openedTabIdBySession.clear();
    store.abortInFlightRequests?.();
    activeInputActions = null;
    activeSessionIdFromCapsule = null;
    lastCapsuleSessionId = null;
    disposeInputTrigger();
    mailTriggerSource.dispose?.();
    disposeCommandUi();
    disposeContextMenus();
    disposeShortcuts();
    disposeActionCard();
    disposeResources();
    cancelPendingRightPaneOpen();
    resourceInvalidationListeners.clear();
    contextMenuDispatcher = null;
    currentActivePanelId = null;
    unmountRightPaneTab();
    clearRetry();
    clearBgSync();
    clearToolRefresh();
    store.clearLinkedContext?.();
    store.setHandoffGuidance?.(null);
    sessionHandoffStore.clear();
    turnMetaById.clear();
    latestTurnSeqBySession.clear();
    turnSeqListeners.clear();
    for (const cleanup of cleanupListeners.splice(0)) {
      try {
        cleanup();
      } catch {
        // Ignore.
      }
    }
    unmountSlots();
    disposeChatCardSlots();
    if (styleDisposer) {
      try {
        styleDisposer();
      } catch {
        // Ignore.
      }
      styleDisposer = null;
    }
  };

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => teardown);
  } else if (typeof ctx.on === 'function') {
    ctx.on('dispose', teardown);
  }
}

export {
  App,
  AttachmentLightbox,
  BriefingDrawer,
  BriefingScheduleCard,
  Compose,
  ComposerCapsule,
  DraftsPanel,
  FolderPicker,
  GlobalSearchModal,
  GlobalToast,
  KnowledgeWorkbench,
  MailAuthOnboardingCard,
  MailActionCardBody,
  MailAssistantActions,
  MailAuthTurnCard,
  MailCompanionHeaderButton,
  MailComposerDock,
  MailEmbeddedChatPane,
  MailInputDock,
  MailList,
  MailRightPane,
  MailSendLifecycleCard,
  MailToolViewCard,
  MailUserTextReference,
  MAIL_COMMAND_NAME,
  MAIL_CREATE_TODO_ACTION,
  MAIL_MESSAGE_MENU_TARGET,
  MAIL_RESOURCE_PROTOCOL,
  MAIL_SUMMARY_RESOURCE_URI,
  MAIL_TRIGGER_SOURCE_NAME,
  MAIL_USER_TEXT_RULE_ID,
  buildMailAttachmentsResourceUri,
  buildMailMessageResourceUri,
  buildMailThreadResourceUri,
  createMailResourceProvider,
  parseMailResourceUri,
  QuickOverlay,
  measureQuickOverlayAnchorElementRect,
  resolveQuickOverlayAnchorRect,
  stripRawMarkdownSyntax,
  Reader,
  RecallModal,
  RecipientPicker,
  SendJobStatus,
  Settings,
  TemplatesPanel,
  TodayWorkbench,
  TodosPanel,
  createMailCommandContribution,
  createMailReferenceTriggerSource,
  mailAuthTurnDefinition,
  mailReferenceUserTextRule,
  readMailPanelReadonlyShortcuts,
  readMailShortcutCatalog,
  useAnimatedPresence,
  useFixedPopoverStyle,
  useInlineConfirm,
};
