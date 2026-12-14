window.__ModuleLoader__.load({
  id: '@heluo/forge-experts',
  factory(require) {
    // 分区索引（P1 单 bundle 边界锚点：纯函数与常量 ← IO 边界 ← 状态投影 ← 视图与出口）
    // §1 常量与文案 / §2 唯一错误码解包 / §3 同源 HTTP 与 SSE / §4 状态派生 / §5 管理页视图 / §6 出口

    // §1 常量与文案
    const React = require('react');
    const h = React.createElement;
    const useMemo = typeof React.useMemo === 'function' ? React.useMemo : (fn) => fn();
    const API_BASE = '/api/forge-experts';
    const EDIT_TOKEN_HEADER = 'x-forge-experts-edit-token';
    const REQUEST_HEADERS = Object.freeze({
      'x-forge-experts-request': '1',
      'content-type': 'application/json',
    });

    const ACCEPTING_LABELS = Object.freeze(Object.assign(Object.create(null), {
      accepting: '可接单',
      paused: '暂不接单',
      unavailable: '暂不可用',
    }));

    const TASK_STATUS_LABELS = Object.freeze(Object.assign(Object.create(null), {
      accepted: '已受理（尚未完成）',
      queued: '排队中（尚未完成）',
      running: '执行中',
      waiting_user: '等待补充输入',
      completed: '已完成',
      succeeded: '已完成',
      failed: '执行失败',
      cancelling: '取消请求已提交',
      cancelled: '已取消',
      pending_delivery: '受理状态未知（请对账）',
      unknown: '受理状态未知（请对账）',
      not_found: '任务不可访问',
    }));

    const TERMINAL_TASK_STATUSES = new Set(['completed', 'succeeded', 'failed', 'cancelled', 'not_found']);

    const ERROR_NOTICE = Object.freeze(Object.assign(Object.create(null), {
      EXPERT_MANAGEMENT_DISABLED: '专家智能体管理入口当前未开放。',
      EXPERT_MENTIONS_DISABLED: '专家 @ 候选投影当前未开放。',
      EXPERT_DISPATCH_DISABLED: '专家任务委派入口当前未开放。',
      EXPERT_RATE_LIMITED: '当前专家确认请求过多，请稍后重试，草稿已保留。',
      EXPERT_UNAUTHENTICATED: '请先登录企业账号后再查看专家目录。',
      EXPERT_AUTH_INVALID: '企业登录状态无效，请重新登录。',
      EXPERT_AUTH_REVOKED: '企业授权已撤销，请重新登录。',
      EXPERT_ORG_FORBIDDEN: '当前账号无权访问所选组织的专家目录。',
      EXPERT_CALL_FORBIDDEN: '当前账号仅具备查看权限，无法启停或委派该专家。',
      EXPERT_POLICY_DENIED: '当前外发委派已被企业策略拒绝，草稿已保留。',
      EXPERT_POLICY_CONFIRMATION_REQUIRED: '当前委派需要人工确认后方可发送，草稿已保留。',
      EXPERT_NOT_FOUND: '未找到该专家或当前无权访问。',
      EXPERT_TASK_NOT_FOUND: '未找到该专家任务或当前无权查看。',
      EXPERT_SCOPE_MISMATCH: '账号或组织范围已变化，正在刷新目录。',
      EXPERT_SCOPE_UNVERIFIED: '当前会话委派范围尚未确认，已暂停专家候选。',
      EXPERT_SELECTION_INVALID: '专家选择已失效或草稿已变更，请重新选择专家后再发送。',
      EXPERT_NOT_ACCEPTING: '该专家当前暂不接单，已保留您的草稿。',
      EXPERT_IDEMPOTENCY_CONFLICT: '同一请求标识对应了不同的任务内容，请核对原任务状态。',
      EXPERT_TASK_STATE_CONFLICT: '任务状态已变更，正在同步服务端最新状态。',
      EXPERT_CURSOR_STALE: '目录版本已更新，请重新加载列表。',
      EXPERT_EDIT_TOKEN_INVALID: '页面状态已过期，请刷新后重试。',
      EXPERT_EDIT_TOKEN_EXPIRED: '操作凭证已过期，请刷新后重试。',
      EXPERT_REVISION_CONFLICT: '该专家状态已在其他窗口更新，请核对最新状态。',
      EXPERT_DIRECTORY_UNAVAILABLE: '专家目录服务暂不可达，已保留您原有的个人设置。',
      EXPERT_STORAGE_UNAVAILABLE: '本地偏好存储暂不可用，请稍后重试。',
      EXPERT_PREF_SAVE_UNKNOWN: '保存结果尚未确认，正在回读服务端最新状态，请勿重复点击。',
      EXPERT_ISOLATION_UNVERIFIED: '目标运行环境隔离尚未验证，已暂停专家委派。',
      EXPERT_ACCEPTANCE_UNKNOWN: '任务受理结果暂未确认，请通过原请求号对账，切勿重复发送。',
      EXPERT_REQUEST_FAILED: '操作未完成，请稍后重试。',
    }));

    const PICKER_STATES = Object.freeze({
      UNBOUND: 'UNBOUND',
      IDLE_LOCAL: 'IDLE_LOCAL',
      MENU_OPEN: 'MENU_OPEN',
      SELECTED_EXPERT: 'SELECTED_EXPERT',
      SELECTION_STALE: 'SELECTION_STALE',
      PREPARING_SUBMIT: 'PREPARING_SUBMIT',
      LOCKED_BOUND: 'LOCKED_BOUND',
    });

    const PICKER_DEFAULT_OPTION = Object.freeze({
      expertId: null,
      label: '默认助手',
      sublabel: 'local / main',
      description: '不使用专家智能体，由本地主会话直接处理',
    });

    const FORGE_EXPERTS_STYLE_ID = 'forge-experts-dsw-styles';
    const FORGE_EXPERTS_CSS = `
.fexp-picker {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
}
.fexp-picker > button[data-testid="fexp-picker-trigger"] {
  height: 32px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-border-default, #cfd6e3);
  background: var(--dsw-bg-subtle, #f1f4f9);
  color: var(--dsw-text-secondary, #4f596b);
  font-size: 12.5px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.fexp-picker[data-picker-phase="SELECTED_EXPERT"] > button[data-testid="fexp-picker-trigger"] {
  background: var(--dsw-accent-soft, #eff6ff);
  border-color: var(--dsw-accent-border, #bfdbfe);
  color: var(--dsw-accent, #2563eb);
  font-weight: 600;
}
.fexp-picker[data-picker-phase="SELECTION_STALE"] > button[data-testid="fexp-picker-trigger"] {
  background: var(--dsw-warning-soft, #fffbeb);
  border-color: var(--dsw-warning-border, #fde68a);
  color: var(--dsw-warning, #d97706);
  font-weight: 600;
}
.fexp-picker[data-picker-phase="LOCKED_BOUND"] > button[data-testid="fexp-picker-trigger"] {
  background: var(--dsw-success-soft, #ecfdf5);
  border-color: var(--dsw-success-border, #a7f3d0);
  color: var(--dsw-success, #059669);
}
.fexp-picker-stale-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.fexp-picker-stale-actions > button {
  height: 26px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-warning-border, #fde68a);
  background: var(--dsw-bg-surface, #ffffff);
  color: var(--dsw-text-primary, #1e293b);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}
.fexp-picker-menu {
  background: var(--dsw-bg-surface, #ffffff);
  border: 1px solid var(--dsw-border-default, #cfd6e3);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16);
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  overflow-y: auto;
}
.fexp-picker-menu > input[type="search"] {
  height: 30px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-border-default, #cfd6e3);
  background: var(--dsw-bg-subtle, #f1f4f9);
  color: var(--dsw-text-primary, #1e293b);
  font-size: 12.5px;
}
.fexp-picker-menu > button {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-text-primary, #1e293b);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.fexp-picker-menu [data-active-option="true"] {
  background: var(--dsw-accent-soft, #eff6ff);
  outline: 1px solid var(--dsw-accent-border, #bfdbfe);
}
.fexp-task-card {
  border: 1px solid var(--dsw-border-default, #cfd6e3);
  border-radius: 10px;
  background: var(--dsw-bg-surface, #ffffff);
  overflow: hidden;
}
.fexp-task-card[data-task-status="accepted"],
.fexp-task-card[data-task-status="queued"],
.fexp-task-card[data-task-status="running"] {
  border-top: 3px solid var(--dsw-accent, #2563eb);
}
.fexp-task-card[data-task-status="waiting_user"] {
  border-top: 3px solid var(--dsw-warning, #d97706);
}
.fexp-task-card[data-task-status="pending_delivery"],
.fexp-task-card[data-task-status="unknown"] {
  border-top: 3px solid var(--dsw-warning, #ea580c);
}
.fexp-task-card[data-task-status="completed"],
.fexp-task-card[data-task-status="succeeded"] {
  border-top: 3px solid var(--dsw-success, #059669);
}
.fexp-task-card[data-task-status="failed"],
.fexp-task-card[data-task-status="cancelled"],
.fexp-task-card[data-task-status="not_found"] {
  border-top: 3px solid var(--dsw-danger, #dc2626);
}
.fexp-task-stages {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
  padding: 6px 0;
}
.fexp-task-stage {
  font-size: 11px;
  padding: 3px 6px;
  border-radius: 5px;
  text-align: center;
  background: var(--dsw-bg-subtle, #f1f4f9);
  color: var(--dsw-text-muted, #7f8a9e);
}
.fexp-task-stage[data-stage-state="done"] {
  background: var(--dsw-success-soft, #ecfdf5);
  color: var(--dsw-success, #059669);
}
.fexp-task-stage[data-stage-state="active"] {
  background: var(--dsw-accent-soft, #eff6ff);
  color: var(--dsw-accent, #2563eb);
  font-weight: 600;
}
.fexp-task-stage[data-stage-state="warn"] {
  background: var(--dsw-warning-soft, #fffbeb);
  color: var(--dsw-warning, #d97706);
  font-weight: 600;
}
@media (max-width: 780px) {
  .fexp-picker > button[data-testid="fexp-picker-trigger"] {
    max-width: 96px;
    padding: 0 8px;
  }
}
`;

    // §2 唯一错误码解包（P5：全文件唯一读取口）
    function resultCode(result) {
      return result?.body?.error?.code ?? 'EXPERT_REQUEST_FAILED';
    }

    function resultNotice(result) {
      return ERROR_NOTICE[resultCode(result)] ?? ERROR_NOTICE.EXPERT_REQUEST_FAILED;
    }

    // §3 同源 HTTP 与 SSE（P7：只读投影与经 Host 提交，绝不反向回写配置）
    async function readJson(response) {
      try {
        return await response.json();
      } catch {
        return null;
      }
    }

    async function fetchCatalog({ view = 'callable', query = '', cursor = null, signal } = {}) {
      const params = new URLSearchParams({ view });
      if (query.trim()) params.set('query', query.trim());
      if (cursor) params.set('cursor', cursor);
      const response = await fetch(`${API_BASE}/catalog?${params.toString()}`, signal ? { signal } : undefined);
      return { ok: response.ok, status: response.status, body: await readJson(response) };
    }

    async function fetchMentions({ sessionId, query = '', previewOnly = false, signal }) {
      const params = new URLSearchParams({ sessionId });
      if (query.trim()) params.set('query', query.trim());
      if (previewOnly) params.set('previewOnly', '1');
      const response = await fetch(`${API_BASE}/mentions?${params.toString()}`, signal ? { signal } : undefined);
      return { ok: response.ok, status: response.status, body: await readJson(response) };
    }

    async function putPreference(expertId, { enabled, editToken }) {
      const response = await fetch(`${API_BASE}/preferences/${encodeURIComponent(expertId)}`, {
        method: 'PUT',
        headers: REQUEST_HEADERS,
        body: JSON.stringify({ enabled, editToken }),
      });
      return { ok: response.ok, status: response.status, body: await readJson(response) };
    }

    async function reconcilePreference(expertId, editToken) {
      const init = editToken ? { headers: { [EDIT_TOKEN_HEADER]: editToken } } : undefined;
      const response = await fetch(`${API_BASE}/preferences/${encodeURIComponent(expertId)}`, init);
      return { ok: response.ok, status: response.status, body: await readJson(response) };
    }

    async function requestJson(method, path, body) {
      const init = body === undefined
        ? { method }
        : { method, headers: REQUEST_HEADERS, body: JSON.stringify(body) };
      const response = await fetch(`${API_BASE}${path}`, init);
      return { ok: response.ok, status: response.status, body: await readJson(response) };
    }

    function postSelectionPrepare(payload) {
      return requestJson('POST', '/selections', payload);
    }

    function fetchTaskStatus(taskId) {
      return requestJson('GET', `/tasks/${encodeURIComponent(taskId)}`);
    }

    function fetchTaskResult(taskId) {
      return requestJson('GET', `/tasks/${encodeURIComponent(taskId)}/result`);
    }

    function reconcileTaskByRequest(requestId) {
      return requestJson('GET', `/tasks/by-request/${encodeURIComponent(requestId)}`);
    }

    function postReconcilePending() {
      return requestJson('POST', '/tasks/reconcile', {});
    }

    function fetchRecentFinalizedTurns() {
      return requestJson('GET', '/turns/finalized');
    }

    function generateClientRequestId() {
      if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        return `fexp-fu-${globalThis.crypto.randomUUID()}`;
      }
      return `fexp-fu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    }

    function postTaskFollowup(taskId, { taskText, reuseRefs = [], requestId = null }) {
      return requestJson('POST', `/tasks/${encodeURIComponent(taskId)}/followups`, {
        taskText,
        ...(Array.isArray(reuseRefs) && reuseRefs.length > 0 ? { reuseRefs } : {}),
        ...(typeof requestId === 'string' && requestId.trim() ? { requestId: requestId.trim() } : {}),
      });
    }

    function postTaskCancel(taskId) {
      return requestJson('POST', `/tasks/${encodeURIComponent(taskId)}/cancel`, {});
    }

    function openEventStream(onMessage, onError) {
      if (typeof window === 'undefined' || typeof window.EventSource !== 'function') return () => {};
      const EventSource = window.EventSource;
      const closedState = EventSource.CLOSED ?? 2;
      const retryDelayMs = 5_000;
      let source = null;
      let retryTimer = null;
      let disposed = false;

      function closeSource() {
        const current = source;
        source = null;
        if (!current) return;
        current.onmessage = null;
        current.onerror = null;
        try { current.close(); } catch { /* closing */ }
      }

      function connect() {
        const current = new EventSource(`${API_BASE}/events`);
        source = current;
        current.onmessage = (event) => {
          if (source !== current) return;
          let payload;
          try { payload = JSON.parse(event.data); } catch { return; }
          if (!payload || typeof payload !== 'object') return;
          onMessage(payload);
        };
        current.onerror = () => {
          if (source !== current) return;
          // A non-retryable HTTP response can permanently close the native stream.
          if (current.readyState === closedState) {
            closeSource();
            retryTimer = setTimeout(() => {
              retryTimer = null;
              if (!disposed) connect();
            }, retryDelayMs);
          }
          if (typeof onError === 'function') onError();
        };
      }

      connect();
      return () => {
        disposed = true;
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        closeSource();
      };
    }

    // §4 状态派生
    function ensureForgeExpertsStyles() {
      if (typeof document === 'undefined' || !document.head || typeof document.createElement !== 'function') return;
      if (typeof document.getElementById === 'function' && document.getElementById(FORGE_EXPERTS_STYLE_ID)) return;
      const styleEl = document.createElement('style');
      styleEl.id = FORGE_EXPERTS_STYLE_ID;
      styleEl.setAttribute?.('data-forge-experts-style', '1');
      styleEl.textContent = FORGE_EXPERTS_CSS;
      document.head.appendChild?.(styleEl);
    }

    function computePortalMenuPosition(triggerRect, viewport, menuWidth = 340) {
      if (!triggerRect || !viewport) return null;
      const vw = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1024;
      const vh = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 768;
      const top = Number.isFinite(triggerRect.top) ? triggerRect.top : vh - 60;
      const triggerBottom = Number.isFinite(triggerRect.bottom) ? triggerRect.bottom : top + 32;
      const leftRaw = Number.isFinite(triggerRect.left) ? triggerRect.left : 12;
      const clampedWidth = Math.min(menuWidth, Math.max(220, vw - 24));
      const left = Math.max(12, Math.min(leftRaw, vw - clampedWidth - 12));
      const spaceAbove = top - 16;
      const spaceBelow = vh - triggerBottom - 16;
      if (spaceAbove < 180 && spaceBelow > spaceAbove) {
        const topPos = Math.max(12, Math.min(triggerBottom + 6, vh - 172));
        const maxHeight = Math.max(160, Math.min(340, spaceBelow - 6));
        return {
          position: 'fixed',
          left: `${Math.round(left)}px`,
          top: `${Math.round(topPos)}px`,
          width: `${Math.round(clampedWidth)}px`,
          maxHeight: `${Math.round(maxHeight)}px`,
          zIndex: 9999,
        };
      }
      const bottom = Math.max(12, vh - top + 6);
      const maxHeight = Math.max(160, Math.min(340, top - 24));
      return {
        position: 'fixed',
        left: `${Math.round(left)}px`,
        bottom: `${Math.round(bottom)}px`,
        width: `${Math.round(clampedWidth)}px`,
        maxHeight: `${Math.round(maxHeight)}px`,
        zIndex: 9999,
      };
    }

    function deriveTaskStageProgress(status) {
      const s = typeof status === 'string' ? status : 'unknown';
      if (s === 'completed' || s === 'succeeded') {
        return [
          { key: 'accepted', label: '1. 云端受理', state: 'done' },
          { key: 'executing', label: '2. 沙箱执行', state: 'done' },
          { key: 'completed', label: '3. 结果回传', state: 'done' },
        ];
      }
      if (s === 'waiting_user') {
        return [
          { key: 'accepted', label: '1. 云端受理', state: 'done' },
          { key: 'executing', label: '2. 等待补充输入', state: 'warn' },
          { key: 'completed', label: '3. 结果回传', state: 'pending' },
        ];
      }
      if (s === 'running') {
        return [
          { key: 'accepted', label: '1. 云端受理', state: 'done' },
          { key: 'executing', label: '2. 沙箱执行', state: 'active' },
          { key: 'completed', label: '3. 结果回传', state: 'pending' },
        ];
      }
      if (s === 'accepted' || s === 'queued') {
        return [
          { key: 'accepted', label: '1. 云端受理', state: 'done' },
          { key: 'executing', label: '2. 排队待执行', state: 'active' },
          { key: 'completed', label: '3. 结果回传', state: 'pending' },
        ];
      }
      if (s === 'pending_delivery' || s === 'unknown') {
        return [
          { key: 'accepted', label: '1. 受理未知（请对账）', state: 'warn' },
          { key: 'executing', label: '2. 沙箱执行', state: 'pending' },
          { key: 'completed', label: '3. 结果回传', state: 'pending' },
        ];
      }
      return [
        { key: 'accepted', label: '1. 云端受理', state: s === 'not_found' ? 'warn' : 'done' },
        { key: 'executing', label: '2. 沙箱执行', state: 'warn' },
        { key: 'completed', label: '3. 已终止', state: 'warn' },
      ];
    }

    function deriveRowStatus(item) {
      const pref = item?.preference;
      const accepting = item?.availability?.acceptingTasks ?? 'unknown';
      const pending = pref?.pending === true;
      const enabled = pref?.enabled === true;
      return {
        callable: item?.access?.callableInOrg === true,
        pending,
        enabled,
        acceptingLabel: ACCEPTING_LABELS[accepting] ?? '接单状态未知',
      };
    }

    function formatSummaryText(summary) {
      if (summary?.disclosureState === 'available') {
        return summary.responsibility ?? '已获准披露能力摘要';
      }
      return '能力与权限摘要暂不可披露或未提供';
    }

    function formatActionLabel(busy, enabled) {
      if (busy) return '待确认…';
      return enabled ? '停用' : '启用';
    }

    function filterAuthorizedCardItems(items) {
      if (!Array.isArray(items)) return [];
      return items.filter((item) => Boolean(item) && typeof item === 'object' && !Array.isArray(item) && item.authorized === true);
    }

    function normalizeCardId(value) {
      return typeof value === 'string' ? value.trim() || null : null;
    }

    function deriveTaskCardModel(task) {
      const status = typeof task?.status === 'string' && TASK_STATUS_LABELS[task.status]
        ? task.status
        : 'unknown';
      const taskId = normalizeCardId(task?.taskId);
      const requestId = normalizeCardId(task?.requestId);
      const isTerminal = TERMINAL_TASK_STATUSES.has(status);
      const isCompleted = status === 'completed' || status === 'succeeded';
      const isWaitingUser = status === 'waiting_user';
      const isUnknown = status === 'unknown' || status === 'pending_delivery';
      const isInaccessible = status === 'not_found';
      const canReconcile = Boolean(requestId && (isUnknown || isInaccessible || !taskId));
      const isCancelled = status === 'cancelled' || status === 'cancelling' || task?.cancelRequested === true;
      const authorizedSources = filterAuthorizedCardItems(task?.sources);
      const authorizedArtifacts = filterAuthorizedCardItems(task?.artifacts);
      const waitingNotice = isWaitingUser
        ? (task?.waitingUserNotice?.message ?? '该任务正在等待您的补充输入（只读提示），请显式发送追问后继续。')
        : null;
      const cancellationNotice = isCancelled
        ? '取消请求已提交；专家已经执行的外部动作不会被自动撤销。'
        : null;
      return {
        taskId,
        requestId,
        expertName: typeof task?.expertName === 'string' && task.expertName.trim() ? task.expertName.trim() : (task?.expertId ?? '专家智能体'),
        status,
        statusLabel: TASK_STATUS_LABELS[status] ?? TASK_STATUS_LABELS.unknown,
        completed: isCompleted,
        isTerminal,
        isUnknown,
        isWaitingUser,
        cancelRequested: isCancelled,
        canReconcile,
        showReconcileAction: canReconcile,
        canRefresh: Boolean(taskId && !isUnknown && !isInaccessible),
        showFollowupInput: Boolean(isWaitingUser && taskId),
        canCancel: Boolean(taskId && !isTerminal && !isCancelled),
        showCancelAction: Boolean(taskId && !isTerminal && !isCancelled),
        runId: typeof task?.runId === 'string' ? task.runId : null,
        runGeneration: Number.isInteger(task?.runGeneration) ? task.runGeneration : null,
        resultVersion: Number.isInteger(task?.resultVersion) ? task.resultVersion : null,
        waitingNotice,
        waitingUserNotice: waitingNotice,
        cancellationNotice,
        rawResultCollapsedDefault: true,
        rawResult: typeof task?.rawResult === 'string' && task.rawResult.length > 0 ? task.rawResult : null,
        summary: typeof task?.summary === 'string' && task.summary.length > 0 ? task.summary : null,
        result: task?.result ?? null,
        sources: authorizedSources,
        artifacts: authorizedArtifacts,
        authorizedSources,
        authorizedArtifacts,
      };
    }

    function normalizeSearchText(value) {
      return typeof value === 'string' ? value.normalize('NFKC').toLowerCase().trim() : '';
    }

    // 匹配语义：term 的每个字符必须按序消耗；命中某个 token 首字符后可在该 token 内连续消耗，
    // 不支持跨 token 拼接中途字符（即「词首子序列」模糊匹配）。
    function isWordStartSubsequence(text, term) {
      if (!text || !term) return false;
      const tokens = text.split(/[\s\-_/.·:]+/u).filter(Boolean);
      if (tokens.length === 0) return false;
      let termIdx = 0;
      for (const token of tokens) {
        if (termIdx >= term.length) break;
        if (token[0] === term[termIdx]) {
          let ti = 0;
          while (ti < token.length && termIdx < term.length && token[ti] === term[termIdx]) {
            ti += 1;
            termIdx += 1;
          }
        }
      }
      return termIdx === term.length;
    }

    function rankCandidateMatch(nameNorm, descNorm, terms) {
      if (terms.length === 0) return 0;
      let worstRank = 0;
      for (const term of terms) {
        let termRank = -1;
        if (nameNorm.startsWith(term)) termRank = 0;
        else if (nameNorm.includes(term)) termRank = 1;
        else if (isWordStartSubsequence(nameNorm, term)) termRank = 2;
        else if (descNorm.includes(term)) termRank = 3;
        if (termRank < 0) return -1;
        if (termRank > worstRank) worstRank = termRank;
      }
      return worstRank;
    }

    function filterAndRankExperts(candidates, rawQuery = '') {
      if (!Array.isArray(candidates)) return [];
      const valid = candidates.filter((item) => Boolean(item) && typeof item === 'object' && typeof item.expertId === 'string' && item.expertId.trim().length > 0);
      const nameCounts = Object.create(null);
      for (const item of valid) {
        const trimmedName = typeof item.displayName === 'string' ? item.displayName.trim() : '';
        if (trimmedName) {
          nameCounts[trimmedName] = (nameCounts[trimmedName] ?? 0) + 1;
        }
      }
      const terms = normalizeSearchText(rawQuery).split(/\s+/u).filter(Boolean);
      const scored = [];
      for (let index = 0; index < valid.length; index += 1) {
        const item = valid[index];
        const trimmedName = typeof item.displayName === 'string' ? item.displayName.trim() : '';
        const displayName = trimmedName || item.expertId;
        const duplicateName = Boolean(trimmedName) && nameCounts[trimmedName] > 1;
        const disambiguation = typeof item.disambiguation === 'string' ? item.disambiguation.trim() : '';
        const suffix = disambiguation || (duplicateName ? (item.responsibility || item.expertId) : '');
        const label = suffix ? `${displayName} · ${suffix}` : displayName;
        const description = typeof item.responsibility === 'string' ? item.responsibility : '';
        const descSearchText = disambiguation ? `${disambiguation} ${description}` : description;
        const rank = rankCandidateMatch(normalizeSearchText(displayName), normalizeSearchText(descSearchText), terms);
        if (rank < 0) continue;
        scored.push({
          rank,
          index,
          option: {
            expertId: item.expertId,
            displayName,
            label,
            description,
            scopeEpoch: item.scopeEpoch,
            viewVersion: item.viewVersion,
          },
        });
      }
      scored.sort((a, b) => (a.rank - b.rank) || (a.index - b.index));
      return scored.map((entry) => entry.option);
    }

    function createPickerInitialState(sessionId, boundExpert = null) {
      const cleanId = normalizeCardId(sessionId);
      if (cleanId && boundExpert?.expertId) {
        return {
          phase: PICKER_STATES.LOCKED_BOUND,
          sessionId: cleanId,
          selected: {
            expertId: boundExpert.expertId,
            label: boundExpert.label ?? boundExpert.displayName ?? boundExpert.expertId,
            scopeEpoch: boundExpert.scopeEpoch,
            viewVersion: boundExpert.viewVersion,
          },
          previousPhase: null,
          staleReason: null,
          pendingToken: null,
          notice: null,
        };
      }
      return {
        phase: cleanId ? PICKER_STATES.IDLE_LOCAL : PICKER_STATES.UNBOUND,
        sessionId: cleanId,
        selected: null,
        previousPhase: null,
        staleReason: null,
        pendingToken: null,
        notice: null,
      };
    }

    function reducePickerState(state, event) {
      const current = state ?? createPickerInitialState(null);
      switch (event?.type) {
        case 'SESSION_CHANGED':
          return createPickerInitialState(event.sessionId, event.boundExpert ?? null);
        case 'HOST_BOUND':
          if (!current.sessionId || !event.expert?.expertId) return current;
          return createPickerInitialState(current.sessionId, event.expert);
        case 'HOST_UNBOUND':
          if (!current.sessionId || current.phase !== PICKER_STATES.LOCKED_BOUND) return current;
          return createPickerInitialState(current.sessionId, null);
        case 'OPEN_MENU':
          if (current.phase === PICKER_STATES.UNBOUND || current.phase === PICKER_STATES.PREPARING_SUBMIT || current.phase === PICKER_STATES.LOCKED_BOUND) {
            return current;
          }
          if (current.phase === PICKER_STATES.MENU_OPEN) return current;
          return { ...current, phase: PICKER_STATES.MENU_OPEN, previousPhase: current.phase };
        case 'CLOSE_MENU':
          if (current.phase !== PICKER_STATES.MENU_OPEN) return current;
          return {
            ...current,
            phase: current.previousPhase ?? (current.selected ? PICKER_STATES.SELECTED_EXPERT : PICKER_STATES.IDLE_LOCAL),
            previousPhase: null,
          };
        case 'SELECT_LOCAL':
          if (current.phase === PICKER_STATES.UNBOUND || current.phase === PICKER_STATES.PREPARING_SUBMIT || current.phase === PICKER_STATES.LOCKED_BOUND) {
            return current;
          }
          if (current.phase === PICKER_STATES.IDLE_LOCAL && current.selected === null) return current;
          return { ...current, phase: PICKER_STATES.IDLE_LOCAL, selected: null, previousPhase: null, staleReason: null, pendingToken: null, notice: null };
        case 'SELECT_EXPERT':
          if (!event.expert?.expertId || current.phase === PICKER_STATES.UNBOUND || current.phase === PICKER_STATES.PREPARING_SUBMIT || current.phase === PICKER_STATES.LOCKED_BOUND) {
            return current;
          }
          return {
            ...current,
            phase: PICKER_STATES.SELECTED_EXPERT,
            selected: {
              expertId: event.expert.expertId,
              label: event.expert.label ?? event.expert.displayName ?? event.expert.expertId,
              scopeEpoch: event.expert.scopeEpoch,
              viewVersion: event.expert.viewVersion,
            },
            previousPhase: null,
            staleReason: null,
            pendingToken: null,
            notice: null,
          };
        case 'INVALIDATE': {
          const nextReason = event.reason === 'sse-disconnected' && current.staleReason !== 'invalidated'
            ? 'sse-disconnected'
            : 'invalidated';
          // Once a selectionToken has been delivered to native submit in the same scope, keep PREPARING_SUBMIT
          // locked while awaiting authoritative acceptance/rejection, recording invalidation for reject.
          // A scope-changed event invalidates the old Host/scope boundary and must exit PREPARING_SUBMIT.
          if (current.phase === PICKER_STATES.PREPARING_SUBMIT && current.pendingToken && event.reason !== 'scope-changed') {
            const nextNotice = event.notice ?? current.notice ?? ERROR_NOTICE.EXPERT_SELECTION_INVALID;
            if (current.staleReason === nextReason && current.notice === nextNotice) return current;
            return { ...current, staleReason: nextReason, notice: nextNotice };
          }
          // On scope-changed, even a previously LOCKED_BOUND session must leave the old scope's binding
          // fail-closed (never continue returning mode:'bound' or silently fall back to IDLE_LOCAL).
          if (current.selected && (current.phase !== PICKER_STATES.LOCKED_BOUND || event.reason === 'scope-changed')) {
            return {
              ...current,
              phase: PICKER_STATES.SELECTION_STALE,
              previousPhase: null,
              staleReason: nextReason,
              pendingToken: null,
              notice: event.notice ?? (event.reason === 'scope-changed' ? ERROR_NOTICE.EXPERT_SCOPE_MISMATCH : ERROR_NOTICE.EXPERT_SELECTION_INVALID),
            };
          }
          return current;
        }
        case 'RECONNECT_READY':
          // Recover only when stale was caused solely by a transient SSE disconnect in the same scopeEpoch.
          if (event.scopeChanged !== true
            && current.staleReason === 'sse-disconnected'
            && current.selected
            && current.selected.scopeEpoch === event.scopeEpoch) {
            if (current.phase === PICKER_STATES.SELECTION_STALE) {
              return { ...current, phase: PICKER_STATES.SELECTED_EXPERT, staleReason: null, notice: null };
            }
            if (current.phase === PICKER_STATES.PREPARING_SUBMIT && current.pendingToken) {
              return { ...current, staleReason: null, notice: null };
            }
          }
          return current;
        case 'SUBMIT_START':
          if (current.phase !== PICKER_STATES.SELECTED_EXPERT || !current.selected) return current;
          return { ...current, phase: PICKER_STATES.PREPARING_SUBMIT, pendingToken: null, staleReason: null, notice: null };
        case 'TOKEN_ISSUED':
          if (current.phase !== PICKER_STATES.PREPARING_SUBMIT) return current;
          return { ...current, pendingToken: event.selectionToken ?? null };
        case 'NATIVE_ACCEPTED':
          if (current.phase !== PICKER_STATES.PREPARING_SUBMIT) return current;
          if (!current.pendingToken || event.selectionToken !== current.pendingToken) return current;
          return { ...current, phase: PICKER_STATES.LOCKED_BOUND, pendingToken: null, staleReason: null, notice: null };
        case 'SUBMIT_SUCCEEDED':
          if (current.phase !== PICKER_STATES.PREPARING_SUBMIT) return current;
          return { ...current, phase: PICKER_STATES.LOCKED_BOUND, pendingToken: null, staleReason: null, notice: null };
        case 'NATIVE_REJECTED': {
          if (current.phase !== PICKER_STATES.PREPARING_SUBMIT) return current;
          if (current.pendingToken && event.selectionToken !== current.pendingToken) return current;
          const invalidated = event.stale === true || Boolean(current.staleReason);
          return invalidated
            ? { ...current, phase: PICKER_STATES.SELECTION_STALE, staleReason: current.staleReason ?? 'invalidated', pendingToken: null, notice: event.notice ?? current.notice ?? ERROR_NOTICE.EXPERT_SELECTION_INVALID }
            : { ...current, phase: PICKER_STATES.SELECTED_EXPERT, staleReason: null, pendingToken: null, notice: event.notice ?? null };
        }
        case 'SUBMIT_FAILED':
          if (current.phase !== PICKER_STATES.PREPARING_SUBMIT) return current;
          return {
            ...current,
            phase: PICKER_STATES.SELECTION_STALE,
            staleReason: 'invalidated',
            pendingToken: null,
            notice: event.notice ?? ERROR_NOTICE.EXPERT_SELECTION_INVALID,
          };
        default:
          return current;
      }
    }

    // §5 管理页与异步任务状态/恢复卡片视图（#246 / #247）
    function pickTaskFields(body, keys) {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
      const picked = {};
      for (const key of keys) {
        if (body[key] !== undefined) picked[key] = body[key];
      }
      return picked;
    }

    function pickTaskResultFields(body) {
      return pickTaskFields(body, ['summary', 'rawResult', 'result', 'sources', 'artifacts', 'runId', 'runGeneration', 'resultVersion', 'waitingUserNotice']);
    }

    function pickTaskReconcileFields(body, prev) {
      const picked = pickTaskFields(body, ['status', 'runId', 'runGeneration', 'resultVersion', 'acceptedAt', 'waitingUserNotice', 'summary', 'rawResult', 'result', 'sources', 'artifacts']);
      // Preserve existing authoritative taskId/requestId; only adopt taskId when previously unknown.
      const taskId = normalizeCardId(body?.taskId);
      if (!normalizeCardId(prev?.taskId) && taskId) picked.taskId = taskId;
      return picked;
    }

    function pickTaskMutationFields(body) {
      return pickTaskFields(body, ['status', 'runId', 'runGeneration', 'resultVersion', 'cancelRequested', 'waitingUserNotice', 'summary']);
    }

    function isStaleGeneration(prev, patch) {
      const prevGen = Number.isInteger(prev?.runGeneration) ? prev.runGeneration : null;
      const nextGen = Number.isInteger(patch?.runGeneration) ? patch.runGeneration : null;
      return prevGen !== null && nextGen !== null && nextGen < prevGen;
    }

    function advancesTaskGeneration(prev, patch) {
      return Number.isInteger(prev?.runGeneration) && Number.isInteger(patch?.runGeneration)
        && patch.runGeneration > prev.runGeneration;
    }

    function sameCardTask(left, right) {
      const leftTaskId = normalizeCardId(left?.taskId);
      const rightTaskId = normalizeCardId(right?.taskId);
      if (leftTaskId && rightTaskId) return leftTaskId === rightTaskId;
      const requestId = normalizeCardId(left?.requestId);
      return Boolean(requestId && requestId === normalizeCardId(right?.requestId));
    }

    function mergeTaskGeneration(prev, patch, { resetPreviousResult = false } = {}) {
      if (isStaleGeneration(prev, patch)) return prev;
      const generationChanged = advancesTaskGeneration(prev, patch);
      const base = { ...(prev ?? {}) };
      if (resetPreviousResult || generationChanged) {
        base.summary = null;
        base.rawResult = null;
        base.result = null;
        base.sources = [];
        base.artifacts = [];
        base.waitingUserNotice = null;
      }
      return { ...base, ...patch };
    }

    const taskReconciledListeners = new Set();
    const taskScopeChangedListeners = new Set();
    const taskAccessDeniedListeners = new Set();
    const pickerInvalidationListeners = new Set();
    const pickerReconnectedListeners = new Set();
    const pickerSettlementListeners = new Set();
    const activePickerControllers = new Map();
    const MAX_BOUND_PICKER_SESSIONS = 64;
    const MAX_PENDING_PICKER_SUBMISSIONS = 64;
    const boundPickerSessions = new Map();
    const pendingPickerSubmissions = new Map();
    const settledRejectedPickerSessions = new Map();
    const ctxStreamStates = new WeakMap();
    // Fail-closed fallback for standalone component mounts without apply(ctx); apply(ctx) mounts read
    // exclusively from per-ctx ctxStreamStates via props.isStreamReady.
    let pickerStreamReady = false;
    let taskScopeRevision = 0;
    function rememberBoundedSessionEntry(store, sessionId, entry) {
      const cleanId = normalizeCardId(sessionId);
      if (!cleanId || !entry) return;
      store.delete(cleanId);
      store.set(cleanId, entry);
      while (store.size > MAX_BOUND_PICKER_SESSIONS) {
        const oldest = store.keys().next().value;
        if (oldest === undefined) break;
        store.delete(oldest);
      }
    }
    function rememberBoundPickerSession(sessionId, selected) {
      const cleanId = normalizeCardId(sessionId);
      if (!cleanId || !selected?.expertId) return;
      pendingPickerSubmissions.delete(cleanId);
      settledRejectedPickerSessions.delete(cleanId);
      rememberBoundedSessionEntry(boundPickerSessions, cleanId, { ...selected });
    }
    function rememberPendingPickerSubmission(sessionId, { selected, selectionToken, scopeRevision }) {
      const cleanId = normalizeCardId(sessionId);
      if (!cleanId || !selected?.expertId || typeof selectionToken !== 'string' || !selectionToken) return false;
      // Never silently evict an unsettled pending submission; fail closed if at capacity.
      if (!pendingPickerSubmissions.has(cleanId) && pendingPickerSubmissions.size >= MAX_PENDING_PICKER_SUBMISSIONS) {
        return false;
      }
      settledRejectedPickerSessions.delete(cleanId);
      pendingPickerSubmissions.set(cleanId, {
        selected: { ...selected },
        selectionToken,
        scopeRevision,
        staleReason: null,
        notice: null,
      });
      return true;
    }
    function notifyPickerSettled(payload) {
      if (!payload || typeof payload !== 'object') return false;
      let handled = false;
      for (const listener of pickerSettlementListeners) {
        try {
          if (listener(payload) === true) handled = true;
        } catch { /* best effort */ }
      }
      return handled;
    }
    function notifyTaskReconciled(entry) {
      if (!entry || typeof entry !== 'object') return;
      for (const listener of taskReconciledListeners) {
        try { listener(entry); } catch { /* best effort */ }
      }
    }
    function notifyPickerInvalidated(payload = {}) {
      if (payload?.reason === 'sse-disconnected') pickerStreamReady = false;
      for (const entry of pendingPickerSubmissions.values()) {
        const nextReason = payload?.reason === 'sse-disconnected' && entry.staleReason !== 'invalidated'
          ? 'sse-disconnected'
          : 'invalidated';
        entry.staleReason = nextReason;
        entry.notice = payload?.notice ?? entry.notice ?? ERROR_NOTICE.EXPERT_SELECTION_INVALID;
      }
      for (const entry of settledRejectedPickerSessions.values()) {
        const nextReason = payload?.reason === 'sse-disconnected' && entry.staleReason !== 'invalidated'
          ? 'sse-disconnected'
          : 'invalidated';
        entry.phase = PICKER_STATES.SELECTION_STALE;
        entry.staleReason = nextReason;
        entry.notice = payload?.notice ?? entry.notice ?? ERROR_NOTICE.EXPERT_SELECTION_INVALID;
      }
      for (const listener of pickerInvalidationListeners) {
        try { listener(payload); } catch { /* best effort */ }
      }
    }
    function notifyPickerReconnected(payload = {}) {
      pickerStreamReady = true;
      if (payload?.scopeChanged !== true) {
        for (const entry of pendingPickerSubmissions.values()) {
          if (entry.staleReason === 'sse-disconnected' && entry.selected?.scopeEpoch === payload?.scopeEpoch) {
            entry.staleReason = null;
            entry.notice = null;
          }
        }
        for (const entry of settledRejectedPickerSessions.values()) {
          if (entry.staleReason === 'sse-disconnected' && entry.selected?.scopeEpoch === payload?.scopeEpoch) {
            entry.phase = PICKER_STATES.SELECTED_EXPERT;
            entry.staleReason = null;
            entry.notice = null;
          }
        }
      }
      for (const listener of pickerReconnectedListeners) {
        try { listener(payload); } catch { /* best effort */ }
      }
    }

    function ExpertTaskStatusCard(props = {}) {
      const initial = props.initialTask ?? props.task ?? null;
      const [task, setTask] = React.useState(initial);
      const initialRef = React.useRef(initial);
      const [rawExpanded, setRawExpanded] = React.useState(false);
      const [followupText, setFollowupText] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState(null);
      const pendingFollowupRef = React.useRef(null);
      const taskRef = React.useRef(initial);
      const operationRef = React.useRef(null);
      const reconcileVersionRef = React.useRef(0);
      const resultAccessDeniedRef = React.useRef(false);
      const resultAccessRevisionRef = React.useRef(0);
      const scopeInvalidatedRef = React.useRef(false);
      const switchedTask = initial !== initialRef.current
        && !sameCardTask(initialRef.current, initial)
        && !sameCardTask(taskRef.current, initial);
      const model = deriveTaskCardModel(switchedTask ? initial : task);
      const stages = deriveTaskStageProgress(model.status);
      const activeRequestId = model.requestId;
      const showRetainedDraft = !switchedTask && model.status === 'not_found'
        && pendingFollowupRef.current?.requestId === activeRequestId;
      const showRaw = rawExpanded && !switchedTask;

      // Keep the latest committed card data available to async callbacks before React renders it.
      function updateTask(next) {
        const visible = next && resultAccessDeniedRef.current
          ? mergeTaskGeneration(next, {}, { resetPreviousResult: true })
          : next;
        taskRef.current = visible;
        setTask(visible);
      }

      function beginOperation() {
        if (scopeInvalidatedRef.current || switchedTask || operationRef.current) return null;
        const operation = {
          taskId: model.taskId,
          requestId: model.requestId,
          reconcileVersion: reconcileVersionRef.current,
          resultAccessRevision: resultAccessRevisionRef.current,
        };
        operationRef.current = operation;
        setBusy(true);
        setNotice(null);
        return operation;
      }

      function isCurrentOperation(operation) {
        const current = taskRef.current;
        return operationRef.current === operation
          && normalizeCardId(current?.requestId) === operation.requestId
          && (!operation.taskId || normalizeCardId(current?.taskId) === operation.taskId);
      }

      function finishOperation(operation) {
        if (operationRef.current !== operation) return;
        operationRef.current = null;
        setBusy(false);
      }

      function isSupersededRead(operation, patch) {
        const current = taskRef.current;
        return isStaleGeneration(current, patch)
          || (operation.reconcileVersion !== reconcileVersionRef.current && !advancesTaskGeneration(current, patch));
      }

      function clearResultAccess(notice) {
        resultAccessDeniedRef.current = true;
        resultAccessRevisionRef.current += 1;
        updateTask(taskRef.current);
        setRawExpanded(false);
        setNotice(notice);
      }

      function clearDeniedResult(response) {
        const taskNotFound = response?.status === 404 && resultCode(response) === 'EXPERT_TASK_NOT_FOUND';
        if (!taskNotFound && response?.status !== 401 && response?.status !== 403) return false;
        clearResultAccess(resultNotice(response));
        return true;
      }

      function applyNotFound() {
        const current = taskRef.current;
        if (current?.status === 'not_found') return false;
        if (normalizeCardId(current?.taskId) && current.status !== 'unknown' && current.status !== 'pending_delivery') {
          // A request-level denial has no run version. Clear the result while preserving known task state.
          clearResultAccess(ERROR_NOTICE.EXPERT_TASK_NOT_FOUND);
          return true;
        }
        // A by-request 404 can be an ACL denial even after a follow-up was accepted.
        if (pendingFollowupRef.current) resultAccessDeniedRef.current = true;
        updateTask(mergeTaskGeneration(current, { status: 'not_found' }, { resetPreviousResult: true }));
        setRawExpanded(false);
        setNotice(ERROR_NOTICE.EXPERT_TASK_NOT_FOUND);
        return true;
      }

      React.useEffect(() => {
        ensureForgeExpertsStyles();
        const invalidateCard = () => {
          scopeInvalidatedRef.current = true;
          operationRef.current = null;
          pendingFollowupRef.current = null;
          updateTask(null);
          setRawExpanded(false);
          setFollowupText('');
          setNotice(null);
          setBusy(false);
        };
        const onAccessDenied = (response) => {
          if (!scopeInvalidatedRef.current) clearDeniedResult(response);
        };
        taskScopeChangedListeners.add(invalidateCard);
        taskAccessDeniedListeners.add(onAccessDenied);
        return () => {
          taskScopeChangedListeners.delete(invalidateCard);
          taskAccessDeniedListeners.delete(onAccessDenied);
        };
      }, []);

      React.useEffect(() => {
        if (scopeInvalidatedRef.current || initial === initialRef.current) return;
        initialRef.current = initial;
        if (switchedTask) {
          operationRef.current = null;
          resultAccessDeniedRef.current = false;
          pendingFollowupRef.current = null;
          updateTask(initial);
          setBusy(false);
          setFollowupText('');
          setRawExpanded(false);
          setNotice(null);
        } else if (!pendingFollowupRef.current
          && (taskRef.current?.status !== 'not_found' || (initial?.status !== 'unknown' && initial?.status !== 'pending_delivery'))) {
          updateTask(mergeTaskGeneration(taskRef.current, initial));
        }
      }, [initial]);

      React.useEffect(() => {
        if (!activeRequestId) return undefined;
        const onReconciled = (entry) => {
          const current = taskRef.current;
          if (entry?.requestId !== activeRequestId || normalizeCardId(current?.requestId) !== activeRequestId) return;
          if (entry.notFound === true) {
            if (applyNotFound()) reconcileVersionRef.current += 1;
            return;
          }
          if (isStaleGeneration(current, entry)) return;
          const patch = pickTaskReconcileFields(entry, current);
          const pendingFollowup = pendingFollowupRef.current;
          const acceptedFollowup = pendingFollowup?.requestId === activeRequestId;
          // The Host can announce the same projection in both SSE and the batch reply.
          if (!acceptedFollowup && Object.entries(patch).every(([key, value]) => Object.is(current[key], value))) return;
          reconcileVersionRef.current += 1;
          if (acceptedFollowup) {
            pendingFollowupRef.current = null;
            setFollowupText((curr) => (curr === pendingFollowup.submittedText ? '' : curr));
          }
          setRawExpanded(false);
          updateTask(mergeTaskGeneration(current, patch));
          setNotice('已按原请求号完成权威状态对账。');
        };
        taskReconciledListeners.add(onReconciled);
        return () => {
          taskReconciledListeners.delete(onReconciled);
        };
      }, [activeRequestId]);

      const handleReconcile = async () => {
        if (!model.canReconcile) return;
        const operation = beginOperation();
        if (!operation) return;
        try {
          const res = await reconcileTaskByRequest(model.requestId);
          if (!isCurrentOperation(operation)) return;
          if (res.status === 401 || res.status === 403) {
            clearDeniedResult(res);
            return;
          }
          if (isSupersededRead(operation, res.body)) return;
          if (!res.ok) {
            if (resultCode(res) !== 'EXPERT_TASK_NOT_FOUND' || !applyNotFound()) {
              setNotice(resultNotice(res));
            }
            return;
          }
          const current = taskRef.current;
          const currentTaskId = normalizeCardId(current?.taskId);
          const returnedTaskId = normalizeCardId(res.body?.taskId);
          if (currentTaskId && returnedTaskId && currentTaskId !== returnedTaskId) return;

          if (pendingFollowupRef.current?.requestId === model.requestId) {
            const acceptedText = pendingFollowupRef.current.submittedText;
            pendingFollowupRef.current = null;
            setFollowupText((curr) => (curr === acceptedText ? '' : curr));
          }
          setRawExpanded(false);
          updateTask(mergeTaskGeneration(current, pickTaskReconcileFields(res.body, current)));
          setNotice('已按原请求号完成权威状态对账。');
        } catch {
          if (isCurrentOperation(operation)) setNotice(ERROR_NOTICE.EXPERT_ACCEPTANCE_UNKNOWN);
        } finally {
          finishOperation(operation);
        }
      };

      const handleRefresh = async () => {
        if (!model.canRefresh) return;
        const operation = beginOperation();
        if (!operation) return;
        const targetTaskId = model.taskId;
        try {
          const statusRes = await fetchTaskStatus(targetTaskId);
          if (!isCurrentOperation(operation) || clearDeniedResult(statusRes)) return;
          if (!statusRes.ok) {
            setNotice(resultNotice(statusRes));
            return;
          }
          const statusPatch = pickTaskMutationFields(statusRes.body);
          let finalPatch = statusPatch;
          let resetPreviousResult = false;
          let readAuthorizedResult = false;
          const candidateStatus = statusPatch.status ?? taskRef.current?.status;
          if (candidateStatus === 'completed' || candidateStatus === 'succeeded' || candidateStatus === 'waiting_user') {
            const resultRes = await fetchTaskResult(targetTaskId).catch(() => null);
            if (!isCurrentOperation(operation) || clearDeniedResult(resultRes)) return;
            if (resultRes?.ok && resultRes.body) {
              const statusGen = Number.isInteger(statusPatch.runGeneration) ? statusPatch.runGeneration : null;
              const resultGen = Number.isInteger(resultRes.body.runGeneration) ? resultRes.body.runGeneration : null;
              if (statusGen !== null && resultGen !== null && resultGen !== statusGen) {
                // Generation advanced between /tasks/:id and /tasks/:id/result: re-read authoritative status instead of mixing snapshots.
                const retryStatus = await fetchTaskStatus(targetTaskId).catch(() => null);
                if (!isCurrentOperation(operation) || clearDeniedResult(retryStatus)) return;
                if (retryStatus?.ok && retryStatus.body) {
                  finalPatch = pickTaskMutationFields(retryStatus.body);
                  resetPreviousResult = true;
                } else {
                  setNotice(ERROR_NOTICE.EXPERT_TASK_STATE_CONFLICT);
                  return;
                }
              } else {
                // Only merge allowlisted presentation fields so /result never clobbers authoritative status/taskId.
                finalPatch = { ...statusPatch, ...pickTaskResultFields(resultRes.body) };
                readAuthorizedResult = true;
              }
            }
          }
          if (operation.resultAccessRevision !== resultAccessRevisionRef.current
            || pendingFollowupRef.current || isSupersededRead(operation, finalPatch)) return;
          const current = taskRef.current;
          if (advancesTaskGeneration(current, finalPatch)) setRawExpanded(false);
          if (readAuthorizedResult) resultAccessDeniedRef.current = false;
          updateTask(mergeTaskGeneration(current, finalPatch, { resetPreviousResult }));
        } catch {
          if (isCurrentOperation(operation)) setNotice(ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE);
        } finally {
          finishOperation(operation);
        }
      };

      const handleFollowup = async () => {
        if (!model.showFollowupInput || !followupText.trim()) return;
        const operation = beginOperation();
        if (!operation) return;
        const submittedText = followupText;
        const followupRequestId = generateClientRequestId();
        const markFollowupUnknown = (requestId) => {
          pendingFollowupRef.current = { requestId, submittedText };
          updateTask({ ...taskRef.current, status: 'unknown', requestId });
        };
        try {
          const res = await postTaskFollowup(model.taskId, { taskText: submittedText, requestId: followupRequestId });
          if (!isCurrentOperation(operation) || clearDeniedResult(res)) return;
          if (!res.ok) {
            if (resultCode(res) === 'EXPERT_ACCEPTANCE_UNKNOWN') {
              const pendingReqId = typeof res?.body?.error?.details?.requestId === 'string' && res.body.error.details.requestId.trim()
                ? res.body.error.details.requestId.trim()
                : followupRequestId;
              markFollowupUnknown(pendingReqId);
            }
            setNotice(resultNotice(res));
            return;
          }
          pendingFollowupRef.current = null;
          setFollowupText((curr) => (curr === submittedText ? '' : curr));
          setRawExpanded(false);
          updateTask(mergeTaskGeneration(taskRef.current, { ...pickTaskMutationFields(res.body), requestId: followupRequestId }, { resetPreviousResult: true }));
        } catch {
          if (!isCurrentOperation(operation)) return;
          markFollowupUnknown(followupRequestId);
          setNotice(ERROR_NOTICE.EXPERT_ACCEPTANCE_UNKNOWN);
        } finally {
          finishOperation(operation);
        }
      };

      const handleCancel = async () => {
        if (!model.canCancel) return;
        const operation = beginOperation();
        if (!operation) return;
        try {
          const res = await postTaskCancel(model.taskId);
          if (!isCurrentOperation(operation) || clearDeniedResult(res)) return;
          if (!res.ok) {
            setNotice(resultNotice(res));
            return;
          }
          const patch = pickTaskMutationFields(res.body);
          updateTask(mergeTaskGeneration(taskRef.current, patch));
          const nextStatus = patch.status ?? taskRef.current?.status;
          if (nextStatus === 'cancelling' || nextStatus === 'cancelled' || patch.cancelRequested === true) {
            setNotice('取消请求已提交；专家已经执行的外部动作不会被自动撤销。');
          } else {
            setNotice('已同步服务端最新任务状态。');
          }
        } catch {
          if (isCurrentOperation(operation)) setNotice(ERROR_NOTICE.EXPERT_REQUEST_FAILED);
        } finally {
          finishOperation(operation);
        }
      };

      if (scopeInvalidatedRef.current) return null;
      return h('div', {
        className: 'fexp-task-card',
        'data-testid': 'fexp-task-card',
        'data-task-status': model.status,
      },
        h('div', { className: 'fexp-task-card-header' },
          h('strong', null, model.expertName),
          h('span', { 'data-testid': 'fexp-task-status-badge' }, model.statusLabel),
        ),
        h('div', { className: 'fexp-task-card-meta' },
          model.taskId ? h('span', null, `任务号：${model.taskId}`) : null,
          model.requestId ? h('span', null, `请求号：${model.requestId}`) : null,
          model.runGeneration !== null ? h('span', null, `代次：g${model.runGeneration}`) : null,
        ),
        h('div', { className: 'fexp-task-stages', 'data-testid': 'fexp-task-stages' },
          ...stages.map((stage) => h('span', {
            key: stage.key,
            className: 'fexp-task-stage',
            'data-stage-key': stage.key,
            'data-stage-state': stage.state,
          }, stage.label)),
        ),
        model.summary ? h('div', { 'data-testid': 'fexp-task-summary' }, model.summary) : null,
        model.waitingNotice ? h('div', { role: 'status', 'data-testid': 'fexp-task-waiting-notice' }, model.waitingNotice) : null,
        model.cancellationNotice ? h('div', { role: 'status', 'data-testid': 'fexp-task-cancel-notice' }, model.cancellationNotice) : null,
        !switchedTask && notice ? h('div', { role: 'status', 'data-testid': 'fexp-task-notice' }, notice) : null,
        model.result !== null ? h('div', { 'data-testid': 'fexp-task-result' }, typeof model.result === 'string' ? model.result : JSON.stringify(model.result)) : null,
        model.sources.length > 0 ? h('ul', { 'data-testid': 'fexp-task-sources' },
          ...model.sources.map((src, idx) => h('li', { key: src?.id ?? idx }, src?.title ?? src?.uri ?? '已授权来源')),
        ) : null,
        model.artifacts.length > 0 ? h('ul', { 'data-testid': 'fexp-task-artifacts' },
          ...model.artifacts.map((art, idx) => h('li', { key: art?.id ?? idx }, art?.label ?? art?.name ?? art?.id ?? '产物')),
        ) : null,
        model.rawResult ? h('div', { 'data-testid': 'fexp-raw-drawer' },
          h('button', {
            type: 'button',
            'data-testid': 'fexp-raw-toggle',
            'aria-expanded': showRaw,
            onClick: () => setRawExpanded((prev) => !prev),
          }, showRaw ? '收起专家原文' : '展开专家原文'),
          showRaw ? h('pre', { 'data-testid': 'fexp-raw-content' }, model.rawResult) : null,
        ) : null,
        model.showFollowupInput || showRetainedDraft ? h('div', { 'data-testid': 'fexp-followup-box' },
          h('input', {
            type: 'text',
            value: switchedTask ? '' : followupText,
            disabled: busy,
            readOnly: showRetainedDraft,
            'aria-label': showRetainedDraft ? '待对账的追问草稿' : '补充说明',
            placeholder: '输入补充说明…',
            onChange: (e) => setFollowupText(e.target.value),
          }),
          model.showFollowupInput
            ? h('button', { type: 'button', disabled: busy, 'data-testid': 'fexp-followup-btn', onClick: handleFollowup }, '发送追问')
            : null,
        ) : null,
        h('div', { className: 'fexp-task-card-actions' },
          model.canReconcile ? h('button', { type: 'button', disabled: busy, 'data-testid': 'fexp-task-reconcile', onClick: handleReconcile }, '按原请求号对账') : null,
          model.canRefresh ? h('button', { type: 'button', disabled: busy, 'data-testid': 'fexp-task-refresh', onClick: handleRefresh }, '刷新状态') : null,
          model.canCancel ? h('button', { type: 'button', disabled: busy, 'data-testid': 'fexp-task-cancel', onClick: handleCancel }, '请求取消') : null,
        ),
      );
    }

    function ExpertsManagementPanel(props = {}) {
      const dispatchEnabled = props?.dispatchEnabled === true;
      const [view, setView] = React.useState('callable');
      const [query, setQuery] = React.useState('');
      const [state, setState] = React.useState({
        phase: 'loading',
        items: [],
        completeness: 'unknown',
        scopeEpoch: 0,
        viewVersion: 0,
        notice: null,
        savingIds: {},
      });
      const requestSeq = React.useRef(0);

      const load = React.useCallback(async (nextView = view, nextQuery = query) => {
        const seq = ++requestSeq.current;
        setState((prev) => ({ ...prev, phase: prev.items.length ? 'ready' : 'loading', notice: null }));
        try {
          const result = await fetchCatalog({ view: nextView, query: nextQuery });
          if (seq !== requestSeq.current) return;
          if (!result.ok) {
            setState((prev) => ({ ...prev, phase: 'error', items: [], notice: resultNotice(result) }));
            return;
          }
          setState((prev) => ({
            ...prev,
            phase: 'ready',
            items: Array.isArray(result.body?.items) ? result.body.items : [],
            completeness: result.body?.completeness ?? 'unknown',
            scopeEpoch: result.body?.scopeEpoch ?? prev.scopeEpoch,
            viewVersion: result.body?.viewVersion ?? prev.viewVersion,
            notice: result.body?.completeness && result.body.completeness !== 'complete'
              ? '当前目录覆盖范围不完整，展示结果仅反映已返回部分。'
              : null,
          }));
        } catch {
          if (seq !== requestSeq.current) return;
          setState((prev) => ({ ...prev, phase: 'error', notice: ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE }));
        }
      }, [view, query]);

      // Latest view/query for the stream callback: an SSE frame must refresh the
      // current query without re-subscribing the stream on every keystroke.
      const viewRef = React.useRef(view);
      const queryRef = React.useRef(query);
      viewRef.current = view;
      queryRef.current = query;

      React.useEffect(() => {
        // Typing filters the loaded snapshot immediately (§3.3); the directory
        // query is debounced so one keystroke never becomes one remote read.
        const timer = setTimeout(() => { load(view, query); }, query ? 250 : 0);
        return () => clearTimeout(timer);
      }, [view, query, load]);

      React.useEffect(() => openEventStream((payload) => {
        if (payload.type === 'ready' || payload.type === 'scope-changed' || payload.type === 'catalog-invalidated' || payload.type === 'preference-updated') {
          load(viewRef.current, queryRef.current);
        }
      }), []);

      const toggleExpert = async (item) => {
        const pref = item?.preference;
        if (!item?.access?.callableInOrg || !pref?.editToken || state.savingIds[item.expertId]) return;
        const nextEnabled = !pref.enabled;
        setState((prev) => ({ ...prev, savingIds: { ...prev.savingIds, [item.expertId]: true }, notice: null }));
        try {
          const result = await putPreference(item.expertId, { enabled: nextEnabled, editToken: pref.editToken });
          if (!result.ok) {
            const code = resultCode(result);
            setState((prev) => ({ ...prev, notice: resultNotice(result) }));
            if (code === 'EXPERT_PREF_SAVE_UNKNOWN') {
              // Same edit token: the Host answers saved / not_executed / pending.
              const settled = await reconcilePreference(item.expertId, pref.editToken).catch(() => null);
              const settlement = settled?.body?.settlement;
              if (settlement === 'saved') {
                setState((prev) => ({ ...prev, notice: '服务端已确认保存，已回读最新状态。' }));
              } else if (settlement === 'not_executed') {
                setState((prev) => ({ ...prev, notice: '该次保存未执行，已保持上次确认的启用状态。' }));
              }
            }
            await load(view, query);
            return;
          }
          await load(view, query);
        } catch {
          setState((prev) => ({ ...prev, notice: ERROR_NOTICE.EXPERT_PREF_SAVE_UNKNOWN }));
          await reconcilePreference(item.expertId, pref.editToken).catch(() => {});
          await load(view, query);
        } finally {
          setState((prev) => {
            const next = { ...prev.savingIds };
            delete next[item.expertId];
            return { ...prev, savingIds: next };
          });
        }
      };

      let listBody;
      if (state.phase === 'loading') {
        listBody = h('div', { 'data-testid': 'fexp-loading' }, '正在加载专家目录…');
      } else if (state.items.length === 0) {
        const emptyText = view === 'callable' ? '暂无可用的专家。' : '暂无可见专家。';
        listBody = h('div', { 'data-testid': 'fexp-empty' }, emptyText);
      } else {
        listBody = h('ul', { className: 'fexp-list' },
          ...state.items.map((item) => {
            const row = deriveRowStatus(item);
            const busy = Boolean(state.savingIds[item.expertId]) || row.pending;
            const actionNode = row.callable
              ? h('button', {
                type: 'button',
                disabled: busy || !item.preference?.editToken,
                onClick: () => toggleExpert(item),
              }, formatActionLabel(busy, row.enabled))
              : h('span', null, '仅可查看');
            return h('li', { key: item.expertId, 'data-expert-id': item.expertId },
              h('div', null,
                h('strong', null, item.displayName),
                item.disambiguation ? h('span', null, ` · ${item.disambiguation}`) : null,
                h('span', null, ` (${row.acceptingLabel})`),
              ),
              h('div', null, formatSummaryText(item.summary)),
              actionNode,
            );
          }),
        );
      }

      return h('div', { className: 'forge-experts-ui', 'data-testid': 'forge-experts-panel' },
        h('div', { className: 'fexp-header' },
          h('h2', null, '专家智能体'),
          h('p', { 'data-testid': 'fexp-dispatch-notice' }, dispatchEnabled
            ? '聊天 @ 专家委派已开放，可在此维护个人启用列表；未启用的专家不会出现在聊天 @ 候选中。'
            : '聊天 @ 专家委派尚未开放，当前可在管理页提前维护个人启用列表。'),
        ),
        h('div', { className: 'fexp-toolbar' },
          h('button', { type: 'button', onClick: () => setView('callable'), 'aria-pressed': view === 'callable' }, '我的专家'),
          h('button', { type: 'button', onClick: () => setView('directory'), 'aria-pressed': view === 'directory' }, '专家目录'),
          h('input', {
            type: 'search',
            value: query,
            placeholder: '搜索专家名称或职责…',
            'aria-label': '搜索专家',
            onChange: (event) => setQuery(event.target.value),
          }),
        ),
        state.notice ? h('div', { role: 'status', 'data-testid': 'fexp-notice' }, state.notice) : null,
        listBody,
      );
    }

    function renderInPortal(node, portalFn) {
      if (typeof portalFn === 'function') return portalFn(node);
      if (typeof document !== 'undefined' && document.body && typeof globalThis !== 'undefined' && typeof globalThis.ReactDOM?.createPortal === 'function') {
        return globalThis.ReactDOM.createPortal(node, document.body);
      }
      // Inline fallback when no portal host is available (e.g. headless test runtime);
      // host CSS must provide a positioning context for .fexp-picker in fallback mode.
      return h('div', { className: 'fexp-picker-portal-fallback', 'data-portal-fallback': 'true' }, node);
    }

    function ExpertSessionPicker(props = {}) {
      const cleanSessionId = normalizeCardId(props.sessionId);
      const resolveSessionState = (sid) => {
        if (sid && props.bindingStatus === 'ready' && !props.boundExpert?.expertId) {
          boundPickerSessions.delete(sid);
        }
        const allowCachedBound = props.bindingStatus !== 'ready' && props.bindingStatus !== 'loading';
        const bound = sid ? (props.boundExpert ?? (allowCachedBound ? boundPickerSessions.get(sid) : null) ?? null) : null;
        if (bound?.expertId) return createPickerInitialState(sid, bound);
        const pending = sid ? pendingPickerSubmissions.get(sid) : null;
        if (pending?.selectionToken && pending.selected?.expertId && pending.scopeRevision === taskScopeRevision) {
          return {
            phase: PICKER_STATES.PREPARING_SUBMIT,
            sessionId: sid,
            selected: { ...pending.selected },
            previousPhase: null,
            staleReason: pending.staleReason ?? null,
            pendingToken: pending.selectionToken,
            notice: pending.notice ?? null,
          };
        }
        const rejected = sid ? settledRejectedPickerSessions.get(sid) : null;
        if (rejected?.selected?.expertId && rejected.scopeRevision === taskScopeRevision) {
          return {
            phase: rejected.phase,
            sessionId: sid,
            selected: { ...rejected.selected },
            previousPhase: null,
            staleReason: rejected.staleReason ?? null,
            pendingToken: null,
            notice: rejected.notice ?? null,
          };
        }
        return createPickerInitialState(sid);
      };
      const [picker, setPicker] = React.useState(() => resolveSessionState(cleanSessionId));
      const [candidates, setCandidates] = React.useState([]);
      const [query, setQuery] = React.useState('');
      const [loading, setLoading] = React.useState(false);
      const [loadError, setLoadError] = React.useState(null);
      const [activeIndex, setActiveIndex] = React.useState(0);
      const [menuStyle, setMenuStyle] = React.useState(null);
      const pickerRef = React.useRef(picker);
      const sessionRef = React.useRef(cleanSessionId);
      const dispatchEnabledRef = React.useRef(props.dispatchEnabled === true);
      const bindingStatusRef = React.useRef(props.bindingStatus);
      const isStreamReadyRef = React.useRef(props.isStreamReady);
      const mountedRef = React.useRef(true);
      const inFlightRef = React.useRef(picker.phase === PICKER_STATES.PREPARING_SUBMIT);
      const fetchSeqRef = React.useRef(0);
      const submitSeqRef = React.useRef(0);
      const rootRef = React.useRef(null);
      const triggerRef = React.useRef(null);
      const searchInputRef = React.useRef(null);
      const menuRef = React.useRef(null);

      const checkStreamReady = () => (typeof isStreamReadyRef.current === 'function' ? isStreamReadyRef.current() : pickerStreamReady);

      const dispatchPicker = (event) => {
        if (!mountedRef.current) return pickerRef.current;
        const prev = pickerRef.current;
        const next = reducePickerState(prev, event);
        if (next !== prev) {
          // Leaving PREPARING_SUBMIT (e.g. via pre-token INVALIDATE, NATIVE_ACCEPTED/REJECTED, or SUBMIT_FAILED)
          // invalidates the previous submission sequence and releases its single-flight lock.
          if (prev.phase === PICKER_STATES.PREPARING_SUBMIT && next.phase !== PICKER_STATES.PREPARING_SUBMIT) {
            submitSeqRef.current += 1;
            inFlightRef.current = false;
          }
          pickerRef.current = next;
          setPicker(next);
        }
        return next;
      };

      const loadCandidates = async () => {
        const targetSessionId = sessionRef.current;
        if (!targetSessionId || !mountedRef.current) return;
        if (!checkStreamReady()) {
          setCandidates([]);
          setLoading(false);
          setLoadError(ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE);
          return;
        }
        const seq = ++fetchSeqRef.current;
        setLoading(true);
        setLoadError(null);
        try {
          const res = await fetchMentions({ sessionId: targetSessionId, query: '' });
          if (!mountedRef.current || seq !== fetchSeqRef.current || sessionRef.current !== targetSessionId || !checkStreamReady()) return;
          if (!res.ok) {
            setCandidates([]);
            setLoadError(resultNotice(res));
            return;
          }
          setCandidates(Array.isArray(res.body?.candidates) ? res.body.candidates : []);
        } catch {
          if (!mountedRef.current || seq !== fetchSeqRef.current || sessionRef.current !== targetSessionId) return;
          setCandidates([]);
          setLoadError(ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE);
        } finally {
          if (mountedRef.current && seq === fetchSeqRef.current) setLoading(false);
        }
      };

      // Mark unmounted and invalidate any in-flight fetch/submission sequence so late responses cannot deliver tokens.
      React.useEffect(() => {
        ensureForgeExpertsStyles();
        mountedRef.current = true;
        return () => {
          mountedRef.current = false;
          fetchSeqRef.current += 1;
          submitSeqRef.current += 1;
          inFlightRef.current = false;
        };
      }, []);

      React.useEffect(() => {
        dispatchEnabledRef.current = props.dispatchEnabled === true;
        bindingStatusRef.current = props.bindingStatus;
        isStreamReadyRef.current = props.isStreamReady;
      }, [props.dispatchEnabled, props.bindingStatus, props.isStreamReady]);

      // Single authoritative session reset path (no render-phase ref mutation).
      // Preserves bound or pending-reconciliation state across A -> B -> A session switches.
      React.useEffect(() => {
        if (sessionRef.current === cleanSessionId && pickerRef.current.sessionId === cleanSessionId) return;
        sessionRef.current = cleanSessionId;
        fetchSeqRef.current += 1;
        submitSeqRef.current += 1;
        const reset = resolveSessionState(cleanSessionId);
        inFlightRef.current = reset.phase === PICKER_STATES.PREPARING_SUBMIT;
        pickerRef.current = reset;
        setPicker(reset);
        setCandidates([]);
        setQuery('');
        setActiveIndex(0);
        setLoadError(null);
        setLoading(false);
      }, [cleanSessionId]);

      // Sync asynchronous authoritative binding updates from Host for the same session (§3.7).
      React.useEffect(() => {
        if (!cleanSessionId) return;
        if (props.boundExpert?.expertId) {
          rememberBoundPickerSession(cleanSessionId, props.boundExpert);
          if (pickerRef.current.phase === PICKER_STATES.LOCKED_BOUND
            && pickerRef.current.selected?.expertId === props.boundExpert.expertId) {
            return;
          }
          dispatchPicker({ type: 'HOST_BOUND', expert: props.boundExpert });
          return;
        }
        if (props.bindingStatus === 'ready') {
          boundPickerSessions.delete(cleanSessionId);
          if (pickerRef.current.phase === PICKER_STATES.LOCKED_BOUND) {
            dispatchPicker({ type: 'HOST_UNBOUND' });
          }
        }
      }, [
        cleanSessionId,
        props.bindingStatus,
        props.boundExpert?.expertId,
        props.boundExpert?.label,
        props.boundExpert?.displayName,
        props.boundExpert?.scopeEpoch,
        props.boundExpert?.viewVersion,
      ]);

      React.useEffect(() => {
        const onInvalidated = (payload) => {
          if (!mountedRef.current) return;
          fetchSeqRef.current += 1;
          setCandidates([]);
          setLoading(false);
          const next = dispatchPicker({ type: 'INVALIDATE', reason: payload?.reason, notice: payload?.notice });
          if (next.phase === PICKER_STATES.MENU_OPEN) {
            if (payload?.reason === 'sse-disconnected' || !checkStreamReady()) {
              setLoadError(ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE);
            } else {
              loadCandidates();
            }
          }
        };
        const onReconnected = (payload) => {
          if (!mountedRef.current) return;
          const next = dispatchPicker({
            type: 'RECONNECT_READY',
            scopeEpoch: payload?.scopeEpoch,
            scopeChanged: payload?.scopeChanged === true,
          });
          if (next.phase === PICKER_STATES.MENU_OPEN) {
            loadCandidates();
          }
        };
        const onSettled = (event) => {
          if (!mountedRef.current || !event || event.sessionId !== sessionRef.current) return false;
          if (pickerRef.current.phase !== PICKER_STATES.PREPARING_SUBMIT) return false;
          if (event.outcome === 'accepted') {
            dispatchPicker({ type: 'NATIVE_ACCEPTED', selectionToken: event.selectionToken });
            return true;
          } else if (event.outcome === 'rejected') {
            dispatchPicker({
              type: 'NATIVE_REJECTED',
              selectionToken: event.selectionToken,
              stale: event.stale,
              notice: event.notice,
            });
            return true;
          }
          return false;
        };
        pickerInvalidationListeners.add(onInvalidated);
        pickerReconnectedListeners.add(onReconnected);
        pickerSettlementListeners.add(onSettled);
        return () => {
          pickerInvalidationListeners.delete(onInvalidated);
          pickerReconnectedListeners.delete(onReconnected);
          pickerSettlementListeners.delete(onSettled);
        };
      }, []);

      // Dismiss menu on Escape or outside pointerdown, and keep Portal anchored within viewport (§3.7.2 / §3.7.3).
      React.useEffect(() => {
        if (picker.phase !== PICKER_STATES.MENU_OPEN) {
          setMenuStyle(null);
          return undefined;
        }
        setActiveIndex(0);
        const updateMenuPosition = () => {
          const anchor = triggerRef.current ?? rootRef.current;
          if (!anchor || typeof anchor.getBoundingClientRect !== 'function' || typeof window === 'undefined') return;
          const nextStyle = computePortalMenuPosition(anchor.getBoundingClientRect(), {
            width: window.innerWidth,
            height: window.innerHeight,
          });
          if (nextStyle) setMenuStyle(nextStyle);
        };
        updateMenuPosition();
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('resize', updateMenuPosition);
          window.addEventListener('scroll', updateMenuPosition, true);
        }
        const onKeyDown = (event) => {
          if (event?.key === 'Escape') {
            dispatchPicker({ type: 'CLOSE_MENU' });
            triggerRef.current?.focus?.();
          }
        };
        const onPointerDown = (event) => {
          const target = event?.target;
          if (rootRef.current?.contains?.(target) || menuRef.current?.contains?.(target)) return;
          dispatchPicker({ type: 'CLOSE_MENU' });
        };
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
          document.addEventListener('keydown', onKeyDown);
          document.addEventListener('pointerdown', onPointerDown);
        }
        return () => {
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('resize', updateMenuPosition);
            window.removeEventListener('scroll', updateMenuPosition, true);
          }
          if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
            document.removeEventListener('keydown', onKeyDown);
            document.removeEventListener('pointerdown', onPointerDown);
          }
        };
      }, [picker.phase]);

      // Move focus into the menu unconditionally on open so keyboard navigation & aria-activedescendant
      // work for any candidate count (<= 6 focuses menu container; > 6 focuses search input, §3.7.1 / #246).
      React.useEffect(() => {
        if (picker.phase !== PICKER_STATES.MENU_OPEN) return;
        if (candidates.length > 6) {
          searchInputRef.current?.focus?.();
        } else {
          menuRef.current?.focus?.();
        }
      }, [picker.phase, candidates.length]);

      const handleToggleMenu = () => {
        if (props.locked === true || bindingStatusRef.current === 'loading') return;
        const cur = pickerRef.current;
        if (cur.phase === PICKER_STATES.MENU_OPEN) {
          dispatchPicker({ type: 'CLOSE_MENU' });
          triggerRef.current?.focus?.();
          return;
        }
        const next = dispatchPicker({ type: 'OPEN_MENU' });
        if (next.phase === PICKER_STATES.MENU_OPEN) {
          setQuery('');
          setActiveIndex(0);
          loadCandidates();
        }
      };

      const handleSelectLocal = () => {
        const prev = pickerRef.current;
        const next = dispatchPicker({ type: 'SELECT_LOCAL' });
        if (next !== prev && next.phase === PICKER_STATES.IDLE_LOCAL && next.selected === null) {
          if (sessionRef.current) settledRejectedPickerSessions.delete(sessionRef.current);
          props.onSelectionChange?.(null);
        }
      };

      const handleSelectExpert = (option) => {
        const next = dispatchPicker({ type: 'SELECT_EXPERT', expert: option });
        if (next.phase === PICKER_STATES.SELECTED_EXPERT) {
          if (sessionRef.current) settledRejectedPickerSessions.delete(sessionRef.current);
          props.onSelectionChange?.(next.selected);
        }
      };

      const confirmNativeAccepted = (selectionToken = null, targetSessionId = null, expectedScopeRevision = null) => {
        if (typeof selectionToken !== 'string' || !selectionToken) return false;
        if (expectedScopeRevision !== null && expectedScopeRevision !== taskScopeRevision) return false;
        const sid = normalizeCardId(targetSessionId) ?? sessionRef.current;
        const pending = sid ? pendingPickerSubmissions.get(sid) : null;
        const pendingMatches = Boolean(pending && pending.selectionToken === selectionToken && pending.scopeRevision === taskScopeRevision);
        // Once a token was delivered to native submit in the current scope, accept authoritative confirmation
        // even after A -> B -> A switch or unmount/remount, notifying any mounted instance for that session.
        if (pendingMatches) {
          rememberBoundPickerSession(sid, pending.selected);
          notifyPickerSettled({ outcome: 'accepted', sessionId: sid, selectionToken });
          return true;
        }
        return false;
      };

      const confirmNativeRejected = ({ selectionToken = null, stale = false, notice = null } = {}, targetSessionId = null, expectedScopeRevision = null) => {
        if (expectedScopeRevision !== null && expectedScopeRevision !== taskScopeRevision) return false;
        const sid = normalizeCardId(targetSessionId) ?? sessionRef.current;
        const pending = sid ? pendingPickerSubmissions.get(sid) : null;
        const pendingMatches = Boolean(pending && pending.scopeRevision === taskScopeRevision && (!selectionToken || pending.selectionToken === selectionToken));
        if (pendingMatches) {
          const effectiveStale = stale === true || Boolean(pending.staleReason);
          const effectiveNotice = notice ?? pending.notice ?? null;
          pendingPickerSubmissions.delete(sid);
          // Always persist the rejected selection (or stale fail-closed state) regardless of whether
          // a picker instance is currently mounted so switching away and back (A -> B -> A) or
          // remounting never silently falls back to IDLE_LOCAL.
          rememberBoundedSessionEntry(settledRejectedPickerSessions, sid, {
            selected: { ...pending.selected },
            phase: effectiveStale ? PICKER_STATES.SELECTION_STALE : PICKER_STATES.SELECTED_EXPERT,
            staleReason: effectiveStale ? (pending.staleReason ?? 'invalidated') : null,
            notice: effectiveNotice ?? (effectiveStale ? ERROR_NOTICE.EXPERT_SELECTION_INVALID : null),
            scopeRevision: taskScopeRevision,
          });
          notifyPickerSettled({
            outcome: 'rejected',
            sessionId: sid,
            selectionToken: pending.selectionToken,
            stale: effectiveStale,
            notice: effectiveNotice,
          });
          return true;
        }
        return false;
      };

      const handlePrepareSubmit = async ({ taskText = '', draftVersion = null, reuseRefs = [] } = {}) => {
        let cur = pickerRef.current;
        const draft = { taskText: typeof taskText === 'string' ? taskText : '', draftVersion, reuseRefs: Array.isArray(reuseRefs) ? [...reuseRefs] : [] };
        if (!mountedRef.current) {
          return {
            ok: false,
            mode: 'expert',
            code: 'EXPERT_SELECTION_INVALID',
            preserveDraft: true,
            draft,
            notice: ERROR_NOTICE.EXPERT_SELECTION_INVALID,
          };
        }
        // If menu is open when user submits, close it first so the underlying selection phase applies.
        if (cur.phase === PICKER_STATES.MENU_OPEN) {
          cur = dispatchPicker({ type: 'CLOSE_MENU' });
        }
        if (bindingStatusRef.current === 'loading' && cur.phase !== PICKER_STATES.LOCKED_BOUND) {
          return {
            ok: false,
            mode: 'binding_pending',
            code: 'EXPERT_SCOPE_UNVERIFIED',
            preserveDraft: true,
            draft,
            notice: ERROR_NOTICE.EXPERT_SCOPE_UNVERIFIED,
          };
        }
        if (cur.phase === PICKER_STATES.IDLE_LOCAL) {
          return { ok: true, mode: 'local', preserveDraft: false };
        }
        if (cur.phase === PICKER_STATES.LOCKED_BOUND) {
          return { ok: true, mode: 'bound', expertId: cur.selected?.expertId ?? null, preserveDraft: false };
        }
        if (cur.phase === PICKER_STATES.PREPARING_SUBMIT || inFlightRef.current) {
          return { ok: false, mode: 'expert', inFlight: true, preserveDraft: true, draft };
        }
        if (dispatchEnabledRef.current !== true) {
          return {
            ok: false,
            mode: 'expert',
            code: 'EXPERT_DISPATCH_DISABLED',
            preserveDraft: true,
            draft,
            notice: ERROR_NOTICE.EXPERT_DISPATCH_DISABLED,
          };
        }
        if (!checkStreamReady()) {
          return {
            ok: false,
            mode: 'expert',
            code: 'EXPERT_SELECTION_INVALID',
            preserveDraft: true,
            draft,
            notice: ERROR_NOTICE.EXPERT_SELECTION_INVALID,
          };
        }
        if (cur.phase === PICKER_STATES.SELECTION_STALE) {
          return {
            ok: false,
            mode: 'expert',
            code: 'EXPERT_SELECTION_INVALID',
            preserveDraft: true,
            draft,
            notice: cur.notice ?? ERROR_NOTICE.EXPERT_SELECTION_INVALID,
          };
        }
        if (cur.phase !== PICKER_STATES.SELECTED_EXPERT || !cur.selected) {
          return {
            ok: false,
            mode: 'expert',
            code: 'EXPERT_SELECTION_INVALID',
            preserveDraft: true,
            draft,
            notice: ERROR_NOTICE.EXPERT_SELECTION_INVALID,
          };
        }
        const submitSessionId = cur.sessionId;
        const selected = cur.selected;
        if (!pendingPickerSubmissions.has(submitSessionId) && pendingPickerSubmissions.size >= MAX_PENDING_PICKER_SUBMISSIONS) {
          return {
            ok: false,
            mode: 'expert',
            code: 'EXPERT_RATE_LIMITED',
            preserveDraft: true,
            draft,
            notice: ERROR_NOTICE.EXPERT_RATE_LIMITED,
          };
        }
        const submitSeq = ++submitSeqRef.current;
        const submitScopeRevision = taskScopeRevision;
        inFlightRef.current = true;
        dispatchPicker({ type: 'SUBMIT_START' });
        try {
          const res = await postSelectionPrepare({
            expertId: selected.expertId,
            sessionId: submitSessionId,
            scopeEpoch: selected.scopeEpoch,
            viewVersion: selected.viewVersion,
            taskText: draft.taskText,
            ...(Number.isInteger(draft.draftVersion) ? { draftVersion: draft.draftVersion } : {}),
            ...(draft.reuseRefs.length > 0 ? { reuseRefs: draft.reuseRefs } : {}),
          });
          // Isolate late responses across unmount, scope changes, and A -> B -> A session switches.
          if (!mountedRef.current || submitScopeRevision !== taskScopeRevision || submitSeq !== submitSeqRef.current || sessionRef.current !== submitSessionId || pickerRef.current.phase !== PICKER_STATES.PREPARING_SUBMIT) {
            return {
              ok: false,
              mode: 'expert',
              code: 'EXPERT_SELECTION_INVALID',
              preserveDraft: true,
              draft,
              notice: ERROR_NOTICE.EXPERT_SELECTION_INVALID,
            };
          }
          if (!res.ok || !res.body?.selectionToken) {
            const notice = resultNotice(res);
            dispatchPicker({ type: 'SUBMIT_FAILED', notice });
            return {
              ok: false,
              mode: 'expert',
              code: resultCode(res),
              preserveDraft: true,
              draft,
              notice,
            };
          }
          const token = res.body.selectionToken;
          if (!rememberPendingPickerSubmission(submitSessionId, { selected, selectionToken: token, scopeRevision: submitScopeRevision })) {
            dispatchPicker({ type: 'SUBMIT_FAILED', notice: ERROR_NOTICE.EXPERT_RATE_LIMITED });
            return {
              ok: false,
              mode: 'expert',
              code: 'EXPERT_RATE_LIMITED',
              preserveDraft: true,
              draft,
              notice: ERROR_NOTICE.EXPERT_RATE_LIMITED,
            };
          }
          dispatchPicker({ type: 'TOKEN_ISSUED', selectionToken: token });
          return {
            ok: true,
            mode: 'expert',
            selectionToken: token,
            expertId: res.body.expertId,
            sessionId: res.body.sessionId,
            draftDigest: res.body.draftDigest,
            expiresAt: res.body.expiresAt,
            preserveDraft: false,
            confirmAccepted: () => confirmNativeAccepted(token, submitSessionId, submitScopeRevision),
            confirmRejected: (opts) => confirmNativeRejected({ ...(opts ?? {}), selectionToken: token }, submitSessionId, submitScopeRevision),
          };
        } catch {
          if (mountedRef.current && submitSeq === submitSeqRef.current) {
            if (sessionRef.current === submitSessionId && pickerRef.current.phase === PICKER_STATES.PREPARING_SUBMIT) {
              dispatchPicker({ type: 'SUBMIT_FAILED', notice: ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE });
            } else {
              inFlightRef.current = false;
            }
          }
          return {
            ok: false,
            mode: 'expert',
            code: 'EXPERT_DIRECTORY_UNAVAILABLE',
            preserveDraft: true,
            draft,
            notice: ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE,
          };
        }
      };

      // Commit-phase controller & native-submission bridge registration (no render-phase mutation).
      React.useEffect(() => {
        const controller = {
          prepareSubmit: handlePrepareSubmit,
          confirmAccepted: (token) => confirmNativeAccepted(token, cleanSessionId, taskScopeRevision),
          confirmRejected: (opts) => confirmNativeRejected(opts, cleanSessionId, taskScopeRevision),
          getState: () => pickerRef.current,
          closeMenu: () => dispatchPicker({ type: 'CLOSE_MENU' }),
        };
        if (props.controllerRef && typeof props.controllerRef === 'object') {
          props.controllerRef.current = controller;
        }
        if (cleanSessionId) {
          if (activePickerControllers.has(cleanSessionId) && activePickerControllers.get(cleanSessionId) !== controller && typeof console !== 'undefined') {
            console.warn('[forge-experts] duplicate ExpertSessionPicker mounted for session:', cleanSessionId);
          }
          activePickerControllers.set(cleanSessionId, controller);
        }
        return () => {
          if (cleanSessionId && activePickerControllers.get(cleanSessionId) === controller) {
            activePickerControllers.delete(cleanSessionId);
          }
          if (props.controllerRef && typeof props.controllerRef === 'object' && props.controllerRef.current === controller) {
            props.controllerRef.current = null;
          }
        };
      }, [cleanSessionId, props.controllerRef]);

      const filteredOptions = useMemo(() => filterAndRankExperts(candidates, query), [candidates, query]);
      const optionCount = filteredOptions.length + 1;
      const boundedActiveIndex = activeIndex >= 0 && activeIndex < optionCount ? activeIndex : 0;
      const activeDescendantId = boundedActiveIndex === 0
        ? 'fexp-picker-opt-local'
        : `fexp-picker-opt-${filteredOptions[boundedActiveIndex - 1]?.expertId ?? 'local'}`;

      const handleMenuKeyDown = (event) => {
        if (event?.isComposing || event?.keyCode === 229) return;
        const key = event?.key;
        if (!key) return;
        if (key === 'Escape') {
          event.preventDefault?.();
          event.stopPropagation?.();
          dispatchPicker({ type: 'CLOSE_MENU' });
          triggerRef.current?.focus?.();
          return;
        }
        if (key === 'ArrowDown') {
          event.preventDefault?.();
          setActiveIndex((prev) => ((prev >= 0 && prev < optionCount ? prev : 0) + 1) % optionCount);
          return;
        }
        if (key === 'ArrowUp') {
          event.preventDefault?.();
          setActiveIndex((prev) => ((prev >= 0 && prev < optionCount ? prev : 0) - 1 + optionCount) % optionCount);
          return;
        }
        if (key === 'Home') {
          if (searchInputRef.current && event?.target === searchInputRef.current && query.length > 0) return;
          event.preventDefault?.();
          setActiveIndex(0);
          return;
        }
        if (key === 'End') {
          if (searchInputRef.current && event?.target === searchInputRef.current && query.length > 0) return;
          event.preventDefault?.();
          setActiveIndex(optionCount - 1);
          return;
        }
        if (key === 'Enter') {
          event.preventDefault?.();
          if (boundedActiveIndex === 0) {
            handleSelectLocal();
          } else {
            const target = filteredOptions[boundedActiveIndex - 1];
            if (target) handleSelectExpert(target);
          }
        }
      };

      if (picker.phase === PICKER_STATES.UNBOUND) return null;

      const isLocked = props.locked === true || props.bindingStatus === 'loading' || picker.phase === PICKER_STATES.PREPARING_SUBMIT || picker.phase === PICKER_STATES.LOCKED_BOUND;
      const isSelected = Boolean(picker.selected);
      const isStale = picker.phase === PICKER_STATES.SELECTION_STALE;
      const triggerLabel = isSelected ? picker.selected.label : PICKER_DEFAULT_OPTION.label;

      const menuNode = picker.phase === PICKER_STATES.MENU_OPEN
        ? renderInPortal(h('div', {
          ref: menuRef,
          className: 'fexp-picker-menu',
          role: 'menu',
          tabIndex: -1,
          'aria-activedescendant': activeDescendantId,
          style: menuStyle ?? undefined,
          'data-testid': 'fexp-picker-menu',
          onKeyDown: handleMenuKeyDown,
        },
          h('input', {
            ref: searchInputRef,
            type: 'search',
            value: query,
            placeholder: '搜索专家名称或职责…',
            'aria-label': '搜索会话专家',
            'aria-activedescendant': activeDescendantId,
            'data-testid': 'fexp-picker-search',
            onChange: (e) => {
              setQuery(e?.target?.value ?? '');
              setActiveIndex(0);
            },
          }),
          h('button', {
            id: 'fexp-picker-opt-local',
            type: 'button',
            role: 'menuitemradio',
            'aria-checked': !isSelected,
            'data-active-option': boundedActiveIndex === 0 ? 'true' : 'false',
            'data-testid': 'fexp-picker-option-local',
            onMouseEnter: () => setActiveIndex(0),
            onClick: handleSelectLocal,
          }, `${PICKER_DEFAULT_OPTION.label} (${PICKER_DEFAULT_OPTION.sublabel})`),
          loading ? h('div', { 'data-testid': 'fexp-picker-loading' }, '正在加载可用专家…') : null,
          loadError ? h('div', { role: 'status', 'data-testid': 'fexp-picker-load-error' }, loadError) : null,
          !loading && !loadError && filteredOptions.length === 0
            ? h('div', { 'data-testid': 'fexp-picker-empty' }, '当前会话暂无可选专家')
            : null,
          ...filteredOptions.map((option, idx) => {
            const optionIndex = idx + 1;
            return h('button', {
              key: option.expertId,
              id: `fexp-picker-opt-${option.expertId}`,
              type: 'button',
              role: 'menuitemradio',
              'aria-checked': picker.selected?.expertId === option.expertId,
              'data-active-option': boundedActiveIndex === optionIndex ? 'true' : 'false',
              'data-testid': 'fexp-picker-option',
              'data-expert-id': option.expertId,
              onMouseEnter: () => setActiveIndex(optionIndex),
              onClick: () => handleSelectExpert(option),
            },
              h('span', { className: 'fexp-picker-option-label' }, option.label),
              option.description ? h('span', { className: 'fexp-picker-option-desc', 'data-testid': 'fexp-picker-option-desc' }, option.description) : null,
            );
          }),
          // onOpenSettings is optional and supplied by host shells exposing settings navigation.
          typeof props.onOpenSettings === 'function'
            ? h('button', {
              type: 'button',
              'data-testid': 'fexp-picker-manage',
              onClick: () => {
                dispatchPicker({ type: 'CLOSE_MENU' });
                props.onOpenSettings();
              },
            }, '管理专家…')
            : null,
        ), props.renderPortal)
        : null;

      return h('div', {
        ref: rootRef,
        className: 'fexp-picker',
        'data-testid': 'fexp-picker-root',
        'data-picker-phase': picker.phase,
        'data-expert-id': picker.selected?.expertId ?? 'local',
      },
        h('button', {
          ref: triggerRef,
          type: 'button',
          disabled: isLocked,
          'aria-haspopup': 'menu',
          'aria-expanded': picker.phase === PICKER_STATES.MENU_OPEN,
          'aria-activedescendant': picker.phase === PICKER_STATES.MENU_OPEN ? activeDescendantId : undefined,
          'data-testid': 'fexp-picker-trigger',
          title: picker.phase === PICKER_STATES.LOCKED_BOUND
            ? '新建会话可更换专家'
            : (isSelected ? triggerLabel : PICKER_DEFAULT_OPTION.description),
          onClick: handleToggleMenu,
          onKeyDown: picker.phase === PICKER_STATES.MENU_OPEN ? handleMenuKeyDown : undefined,
        }, triggerLabel),
        isSelected && !isLocked
          ? h('button', {
            type: 'button',
            'aria-label': '恢复默认助手',
            'data-testid': 'fexp-picker-clear',
            onClick: handleSelectLocal,
          }, '×')
          : null,
        isStale && picker.notice
          ? h('span', { role: 'status', 'data-testid': 'fexp-picker-notice' }, picker.notice)
          : null,
        isStale && !isLocked
          ? h('div', { className: 'fexp-picker-stale-actions', 'data-testid': 'fexp-picker-stale-actions' },
            h('button', {
              type: 'button',
              'data-testid': 'fexp-picker-reselect',
              onClick: handleToggleMenu,
            }, '重新选择'),
            h('button', {
              type: 'button',
              'data-testid': 'fexp-picker-reset-local',
              onClick: handleSelectLocal,
            }, '切回默认助手'),
          )
          : null,
        menuNode,
      );
    }

    // §6 出口（管理包默认只注册设置页；隔离预览仅挂载候选组，dispatchEnabled 开放生产 @ 选择绑定与草稿保护）
    function createReconcileTrigger() {
      const RECONCILE_COOLDOWN_MS = 5_000;
      let reconcileInFlight = false;
      let lastReconcileAt = 0;
      let trailingTimer = null;
      let queuedWhileInFlight = false;
      let disposed = false;

      const runNow = () => {
        if (disposed || reconcileInFlight) return;
        reconcileInFlight = true;
        lastReconcileAt = Date.now();
        const scopeAtStart = taskScopeRevision;
        // 启动/重连后按原 requestId 对账未终态任务，绝不盲目重发（#247）；加在途去重、冷却与合并补跑，失败时重置冷却以允许下次重连重试。
        postReconcilePending().then((res) => {
          if (disposed || scopeAtStart !== taskScopeRevision) return;
          if (res && !res.ok) {
            lastReconcileAt = 0;
            if (res.status === 401 || res.status === 403) {
              for (const listener of taskAccessDeniedListeners) {
                try { listener(res); } catch { /* observer isolation */ }
              }
            }
            if (typeof console !== 'undefined') {
              console.warn('[forge-experts] pending task reconciliation failed:', resultCode(res));
            }
            return;
          }
          if (Array.isArray(res?.body?.reconciled)) {
            for (const entry of res.body.reconciled) {
              notifyTaskReconciled(entry);
            }
          }
          if (Array.isArray(res?.body?.notFound)) {
            for (const requestId of res.body.notFound) {
              if (typeof requestId === 'string' && requestId.trim()) {
                notifyTaskReconciled({ requestId: requestId.trim(), notFound: true });
              }
            }
          }
        }).catch(() => {
          lastReconcileAt = 0;
          if (typeof console !== 'undefined') {
            console.warn('[forge-experts] pending task reconciliation failed');
          }
        }).finally(() => {
          reconcileInFlight = false;
          if (!disposed && queuedWhileInFlight) {
            queuedWhileInFlight = false;
            trigger();
          }
        });
      };

      const trigger = () => {
        if (disposed) return;
        if (reconcileInFlight) {
          queuedWhileInFlight = true;
          return;
        }
        const nowMs = Date.now();
        const elapsed = lastReconcileAt === 0 ? RECONCILE_COOLDOWN_MS : (nowMs - lastReconcileAt);
        if (elapsed < RECONCILE_COOLDOWN_MS) {
          if (!trailingTimer) {
            trailingTimer = setTimeout(() => {
              trailingTimer = null;
              runNow();
            }, RECONCILE_COOLDOWN_MS - elapsed);
          }
          return;
        }
        if (trailingTimer) {
          clearTimeout(trailingTimer);
          trailingTimer = null;
        }
        runNow();
      };

      const dispose = () => {
        disposed = true;
        queuedWhileInFlight = false;
        if (trailingTimer) {
          clearTimeout(trailingTimer);
          trailingTimer = null;
        }
      };

      return { trigger, dispose };
    }

    function isScopeEpoch(epoch) {
      return Number.isSafeInteger(epoch) && epoch > 0;
    }

    function createScopeTracker(onChange) {
      let epoch = 0;
      let hostInstanceId = null;

      function update(value, { scopeChanged = false, hostInstanceId: nextHost = null } = {}) {
        const nextEpoch = isScopeEpoch(value) ? value : 0;
        const hostChanged = Boolean(nextHost && hostInstanceId && nextHost !== hostInstanceId);
        if (nextHost) hostInstanceId = nextHost;
        if (!hostChanged && ((!nextEpoch && !scopeChanged) || (nextEpoch && nextEpoch === epoch))) return false;
        const changed = hostChanged || epoch !== 0 || scopeChanged;
        epoch = nextEpoch;
        if (changed) {
          taskScopeRevision += 1;
          boundPickerSessions.clear();
          pendingPickerSubmissions.clear();
          settledRejectedPickerSessions.clear();
          for (const listener of taskScopeChangedListeners) {
            try { listener(); } catch { /* observer isolation */ }
          }
          onChange?.();
        }
        return changed;
      }

      return { update, get epoch() { return epoch; }, get hostInstanceId() { return hostInstanceId; } };
    }

    // 存量任务恢复流（§9.2）：即使停用新委派（dispatchEnabled: false），重连 ready 后仍自动按原 requestId 对账并通知卡片，不开放新委派。
    function mountTaskReconcileStream() {
      const reconciler = createReconcileTrigger();
      const scope = createScopeTracker();
      const closeStream = openEventStream((payload) => {
        if (payload.type === 'ready') {
          const hostInstanceId = normalizeCardId(payload.hostInstanceId);
          if (hostInstanceId && hostInstanceId === scope.hostInstanceId && payload.scopeEpoch < scope.epoch) return;
          scope.update(payload.scopeEpoch, { hostInstanceId });
          reconciler.trigger();
          return;
        }
        if (payload.type === 'scope-changed') {
          scope.update(payload.scopeEpoch, { scopeChanged: true });
          notifyPickerInvalidated({ reason: 'scope-changed' });
          return;
        }
        if (payload.type === 'task-reconciled') {
          notifyTaskReconciled(payload);
        }
      });
      return () => {
        closeStream();
        reconciler.dispose();
      };
    }

    function mountMentionsSource(ctx, { enableSelectionBinding }) {
      const triggers = typeof ctx.get === 'function' ? ctx.get('inputTriggers') : ctx.inputTriggers;
      if (!triggers || typeof triggers.registerSource !== 'function') return mountTaskReconcileStream();
      const streamState = ctx && typeof ctx === 'object' ? (ctxStreamStates.get(ctx) ?? null) : null;

      let unregister = null;
      let generation = 0;
      let activeEpoch = 0;
      let activeVersion = 0;
      let scopeGeneration = 0;
      let pollGeneration = 0;
      let streamConnected = true;
      let disposed = false;
      if (streamState) streamState.ready = false;
      pickerStreamReady = false;
      const MAX_PENDING_DRAFTS = 32;
      // Reconnect and candidate invalidation retain drafts for the same verified scope.
      const pendingDrafts = new Map();
      const pendingRecoveries = [];
      let draftRecoveryListener = null;
      const reconciler = createReconcileTrigger();
      const triggerReconcile = reconciler.trigger;

      const clearRecovery = () => {
        pendingDrafts.clear();
        pendingRecoveries.length = 0;
        draftRecoveryListener = null;
      };

      const recoveryScope = createScopeTracker(() => {
        scopeGeneration += 1;
        clearRecovery();
      });

      const draftBufferKey = (sessionId, { draftRecoveryId, draftDigest } = {}) => {
        const recoveryId = normalizeCardId(draftRecoveryId);
        if (recoveryId) return JSON.stringify([sessionId, 'recovery', recoveryId]);
        const digest = normalizeCardId(draftDigest);
        return digest ? JSON.stringify([sessionId, 'digest', digest]) : JSON.stringify([sessionId]);
      };

      const rememberPendingDraft = (key, draft) => {
        pendingDrafts.delete(key);
        pendingDrafts.set(key, draft);
        while (pendingDrafts.size > MAX_PENDING_DRAFTS) {
          const oldest = pendingDrafts.keys().next().value;
          if (oldest === undefined) break;
          pendingDrafts.delete(oldest);
        }
      };

      const dropGroup = () => {
        generation += 1;
        activeEpoch = 0;
        activeVersion = 0;
        if (typeof unregister === 'function') {
          const fn = unregister;
          unregister = null;
          try { fn(); } catch { /* best effort */ }
        }
      };

      const registerGroup = () => {
        if (unregister) return;
        const mountedGen = ++generation;
        const sourceSpec = {
          id: 'forge-experts-mentions',
          trigger: '@',
          label: '专家智能体',
          async query(text, queryCtx) {
            const sessionId = typeof queryCtx?.sessionId === 'string' ? queryCtx.sessionId : '';
            if (!sessionId || disposed || mountedGen !== generation) return [];
            const result = await fetchMentions({ sessionId, query: typeof text === 'string' ? text : '' });
            if (disposed || mountedGen !== generation || !result.ok) return [];
            const epoch = result.body?.scopeEpoch;
            if (isScopeEpoch(epoch) && epoch < recoveryScope.epoch) return [];
            if (recoveryScope.update(epoch)) {
              dropGroup();
              registerGroup();
              return [];
            }
            activeEpoch = result.body?.scopeEpoch ?? activeEpoch;
            activeVersion = result.body?.viewVersion ?? activeVersion;
            const list = Array.isArray(result.body?.candidates) ? result.body.candidates : [];
            const nameCounts = Object.create(null);
            for (const item of list) {
              if (typeof item?.displayName === 'string') {
                nameCounts[item.displayName] = (nameCounts[item.displayName] ?? 0) + 1;
              }
            }
            return list.map((item) => {
              const duplicateName = typeof item?.displayName === 'string' && nameCounts[item.displayName] > 1;
              const suffix = item.disambiguation
                ? item.disambiguation
                : (duplicateName ? (item.responsibility || item.expertId) : '');
              return {
                id: item.expertId,
                label: suffix ? `${item.displayName} · ${suffix}` : item.displayName,
                description: item.responsibility ?? '',
                expertId: item.expertId,
                scopeEpoch: item.scopeEpoch,
                viewVersion: item.viewVersion,
              };
            });
          },
          onPick(picked) {
            if (disposed || mountedGen !== generation || !picked || picked.scopeEpoch !== activeEpoch || picked.viewVersion !== activeVersion) {
              return { accepted: false, reason: 'EXPERT_SCOPE_MISMATCH' };
            }
            return { accepted: true, expertId: picked.expertId, scopeEpoch: picked.scopeEpoch, viewVersion: picked.viewVersion };
          },
        };

        if (enableSelectionBinding) {
          // 生产 @ 选择绑定：仅在用户显式点选且未失效时向 Host 申请单次 selectionToken；
          // 任何失效、撤权或网络异常均保留草稿并给出明确提示，不静默发送（#245 / #246）。
          sourceSpec.onDraftRecovery = (listener) => {
            if (disposed || mountedGen !== generation) return () => {};
            const registration = typeof listener === 'function' ? { notify: listener } : null;
            draftRecoveryListener = registration;
            while (registration && draftRecoveryListener === registration && pendingRecoveries.length > 0) {
              const event = pendingRecoveries.shift();
              try { registration.notify(event); } catch { /* best effort */ }
            }
            return () => {
              if (draftRecoveryListener === registration) draftRecoveryListener = null;
            };
          };
          sourceSpec.prepareSubmit = async ({ picked, sessionId, taskText, draftVersion, reuseRefs = [] } = {}) => {
            // Native submission bridge (§3.7): when no inline @-mention was picked, consult the mounted session picker.
            if (!picked) {
              const cleanSession = normalizeCardId(sessionId);
              const pickerController = cleanSession ? activePickerControllers.get(cleanSession) : null;
              if (pickerController && typeof pickerController.prepareSubmit === 'function') {
                return pickerController.prepareSubmit({ taskText, draftVersion, reuseRefs });
              }
            }
            const draft = { taskText: typeof taskText === 'string' ? taskText : '', draftVersion: draftVersion ?? null, reuseRefs: Array.isArray(reuseRefs) ? [...reuseRefs] : [] };
            const submitEpoch = recoveryScope.epoch;
            const submitScopeGeneration = scopeGeneration;
            const isSameScope = () => !disposed && submitEpoch !== 0 && submitEpoch === recoveryScope.epoch
              && submitScopeGeneration === scopeGeneration;
            const isCurrentSubmit = () => isSameScope() && mountedGen === generation;
            const staleSelection = (includeDraft = true) => ({
              ok: false,
              code: 'EXPERT_SELECTION_INVALID',
              preserveDraft: true,
              ...(includeDraft ? { draft } : {}),
              notice: ERROR_NOTICE.EXPERT_SELECTION_INVALID,
            });
            if (!isCurrentSubmit() || !picked || picked.scopeEpoch !== submitEpoch
              || picked.scopeEpoch !== activeEpoch || picked.viewVersion !== activeVersion || !picked.expertId) return staleSelection();
            try {
              const result = await postSelectionPrepare({
                expertId: picked.expertId,
                sessionId,
                scopeEpoch: picked.scopeEpoch,
                viewVersion: picked.viewVersion,
                taskText: draft.taskText,
                ...(Number.isInteger(draft.draftVersion) ? { draftVersion: draft.draftVersion } : {}),
                ...(draft.reuseRefs.length > 0 ? { reuseRefs: draft.reuseRefs } : {}),
              });
              // Only the original editor retains the draft when the browser has moved to another scope.
              if (!isCurrentSubmit()) return staleSelection(isSameScope());
              if (!result.ok || !result.body?.selectionToken) {
                return {
                  ok: false,
                  code: resultCode(result),
                  preserveDraft: true,
                  draft,
                  notice: resultNotice(result),
                };
              }
              if (result.body.scopeEpoch !== undefined && result.body.scopeEpoch !== submitEpoch) return staleSelection(false);
              const cleanSession = normalizeCardId(sessionId);
              if (cleanSession) {
                rememberPendingDraft(draftBufferKey(cleanSession, result.body), draft);
                if (!normalizeCardId(result.body.draftRecoveryId) && normalizeCardId(result.body.draftDigest)) {
                  rememberPendingDraft(draftBufferKey(cleanSession), draft);
                }
              }
              return {
                ok: true,
                selectionToken: result.body.selectionToken,
                expertId: result.body.expertId,
                sessionId: result.body.sessionId,
                draftDigest: result.body.draftDigest,
                expiresAt: result.body.expiresAt,
                preserveDraft: false,
              };
            } catch {
              if (!isCurrentSubmit()) return staleSelection(isSameScope());
              return {
                ok: false,
                code: 'EXPERT_DIRECTORY_UNAVAILABLE',
                preserveDraft: true,
                draft,
                notice: ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE,
              };
            }
          };
        }

        unregister = triggers.registerSource(sourceSpec);
      };

      registerGroup();
      const handleTurnFinalized = (payload, { requireBufferedMatch = false } = {}) => {
        if (disposed || !recoveryScope.epoch) return;
        if (payload?.scopeEpoch !== undefined) {
          if (payload.scopeEpoch !== recoveryScope.epoch) return;
        } else if (!requireBufferedMatch && scopeGeneration !== 0) {
          // Legacy SSE frames cannot prove ownership after an identity change.
          return;
        }
        // An expired attempt can still receive a definite outcome. Keep its draft for that outcome.
        if (payload?.status === 'acceptance_unknown') return;
        const sessionKey = normalizeCardId(payload?.sessionId);
        const recoveryId = normalizeCardId(payload?.draftRecoveryId);
        const key = sessionKey ? draftBufferKey(sessionKey, payload) : null;
        const recoveredDraft = pendingDrafts.get(key) ?? null;
        if (recoveredDraft) {
          pendingDrafts.delete(key);
          if (!recoveryId) {
            const legacySessionKey = draftBufferKey(sessionKey);
            if (pendingDrafts.get(legacySessionKey) === recoveredDraft) pendingDrafts.delete(legacySessionKey);
          }
        }
        if ((recoveryId || requireBufferedMatch) && !recoveredDraft) return;
        if (payload?.preserveDraft !== true) return;
        const notice = typeof payload.notice === 'string' && payload.notice
          ? payload.notice
          : (ERROR_NOTICE[payload.code] ?? ERROR_NOTICE.EXPERT_SELECTION_INVALID);
        const recoveryEvent = {
          sessionId: sessionKey || null,
          expertId: payload.expertId ?? null,
          status: payload.status ?? 'failed',
          code: payload.code ?? null,
          preserveDraft: true,
          draft: recoveredDraft,
          notice,
        };
        if (draftRecoveryListener) {
          try { draftRecoveryListener.notify(recoveryEvent); } catch { /* best effort */ }
        } else {
          pendingRecoveries.push(recoveryEvent);
          while (pendingRecoveries.length > MAX_PENDING_DRAFTS) pendingRecoveries.shift();
        }
      };

      const closeStream = openEventStream(
        (payload) => {
          if (disposed) return;
          if (payload.type === 'ready') {
            if (!isScopeEpoch(payload.scopeEpoch)) return;
            const hostInstanceId = normalizeCardId(payload.hostInstanceId);
            if (hostInstanceId && hostInstanceId === recoveryScope.hostInstanceId && payload.scopeEpoch < recoveryScope.epoch) return;
            streamConnected = true;
            const scopeChanged = recoveryScope.update(payload.scopeEpoch, { hostInstanceId });
            if (scopeChanged) {
              notifyPickerInvalidated({ reason: 'scope-changed' });
              if (streamState) streamState.ready = true;
              pickerStreamReady = true;
              notifyPickerReconnected({ scopeEpoch: recoveryScope.epoch, scopeChanged: true });
              dropGroup();
            } else {
              if (streamState) streamState.ready = true;
              notifyPickerReconnected({ scopeEpoch: recoveryScope.epoch, scopeChanged: false });
            }
            registerGroup();
            if (enableSelectionBinding) {
              triggerReconcile();
              if (recoveryScope.epoch && pendingDrafts.size > 0) {
                const epoch = recoveryScope.epoch;
                const generationAtStart = scopeGeneration;
                const poll = ++pollGeneration;
                const isCurrentPoll = () => !disposed && poll === pollGeneration
                  && generationAtStart === scopeGeneration && epoch === recoveryScope.epoch;
                fetchRecentFinalizedTurns().then((res) => {
                  if (!isCurrentPoll() || !res?.ok || res.body?.scopeEpoch !== epoch || !Array.isArray(res.body.items)) return;
                  for (const item of res.body.items) {
                    if (!isCurrentPoll()) break;
                    handleTurnFinalized(item, { requireBufferedMatch: true });
                  }
                }).catch(() => {});
              }
            }
            return;
          }
          if (payload.type === 'task-reconciled') {
            notifyTaskReconciled(payload);
            return;
          }
          if (payload.type === 'turn-finalized' && enableSelectionBinding && streamConnected) {
            handleTurnFinalized(payload);
            return;
          }
          if (payload.type === 'scope-changed' || payload.type === 'preference-updated' || payload.type === 'mentions-invalidated') {
            if (payload.type === 'scope-changed') recoveryScope.update(payload.scopeEpoch, { scopeChanged: true });
            notifyPickerInvalidated({ reason: payload.type });
            dropGroup();
            registerGroup();
          }
        },
        () => {
          if (disposed) return;
          streamConnected = false;
          if (streamState) streamState.ready = false;
          pollGeneration += 1;
          notifyPickerInvalidated({ reason: 'sse-disconnected' });
          // SSE 断开时立即撤下旧专家组，待重连 ready 后恢复，防止过期候选留驻已开菜单。
          dropGroup();
        },
      );

      return () => {
        disposed = true;
        if (streamState) streamState.ready = false;
        pickerStreamReady = false;
        closeStream();
        reconciler.dispose();
        clearRecovery();
        dropGroup();
      };
    }

    function mountNativeMentionsPreview(ctx) {
      const entries = new Map();
      const listeners = new Set();
      let generation = 0;
      let connected = true;
      let disposed = false;
      const publish = () => { for (const listener of listeners) listener(); };
      const scope = createScopeTracker(() => {
        generation += 1;
        entries.clear();
        publish();
      });
      const isCurrent = (entry) => !disposed && entries.get(entry.sessionId) === entry
        && entry.generation === generation;
      const finalize = (payload) => {
        const entry = entries.get(payload?.sessionId);
        if (!entry || !isCurrent(entry) || payload.scopeEpoch !== entry.scopeEpoch
          || !entry.draftRecoveryId || payload.draftRecoveryId !== entry.draftRecoveryId) return;
        entry.status = payload.status;
        entry.recoverable = payload.preserveDraft === true && payload.status !== 'acceptance_unknown';
        entry.notice = payload.notice ?? (entry.recoverable
          ? '主助手未完成专家委派，原任务草稿可取回后重新选择专家。'
          : payload.status === 'acceptance_unknown' ? ERROR_NOTICE.EXPERT_ACCEPTANCE_UNKNOWN : '专家委派已提交，请查看任务卡。');
        entry.settled = payload.status !== 'acceptance_unknown';
        publish();
      };
      const reconciler = createReconcileTrigger();
      const closeStream = openEventStream((payload) => {
        if (payload.type === 'ready') {
          const hostInstanceId = normalizeCardId(payload.hostInstanceId);
          if (hostInstanceId && hostInstanceId === scope.hostInstanceId && payload.scopeEpoch < scope.epoch) return;
          connected = true;
          scope.update(payload.scopeEpoch, { hostInstanceId });
          reconciler.trigger();
          if (entries.size > 0) {
            const pollGeneration = generation;
            fetchRecentFinalizedTurns().then((result) => {
              if (disposed || pollGeneration !== generation || !result.ok || result.body?.scopeEpoch !== scope.epoch) return;
              for (const item of result.body.items ?? []) finalize(item);
            }).catch(() => {});
          }
        } else if (payload.type === 'scope-changed') {
          scope.update(payload.scopeEpoch, { scopeChanged: true });
        } else if (payload.type === 'turn-finalized') {
          finalize(payload);
        } else if (payload.type === 'task-reconciled') {
          notifyTaskReconciled(payload);
        } else if (payload.type === 'mentions-invalidated' || payload.type === 'preference-updated'
          || payload.type === 'catalog-invalidated') {
          generation += 1;
          for (const entry of entries.values()) entry.generation = generation;
        }
      }, () => { connected = false; });
      ctx.inject?.(['inputTriggers'], (triggerCtx) => {
        const triggers = triggerCtx.get('inputTriggers');
        const selections = new WeakMap();
        const unavailable = new WeakSet();
        triggerCtx.effect(() => triggers.registerSource({
          name: '专家智能体',
          trigger: '@',
          async candidates({ sessionId }, { query, quoted, position, signal }) {
            if (!sessionId || quoted || disposed || !connected) return [];
            const candidateGeneration = generation;
            const result = await fetchMentions({ sessionId, query, previewOnly: true, signal });
            if (!result.ok || signal?.aborted || disposed || !connected || candidateGeneration !== generation) return [];
            if (result.body?.dispatchEnabled === true && position === 'inline') return [];
            if (result.body?.dispatchEnabled === true && scope.update(result.body.scopeEpoch)) return [];
            return (result.body?.candidates ?? []).map((item) => {
              const candidate = {
                name: item.expertId,
                label: item.disambiguation ? `${item.displayName} · ${item.disambiguation}` : item.displayName,
                ...(item.responsibility ? { description: item.responsibility } : {}),
              };
              if (result.body?.readOnly) {
                candidate.label += '（仅查看，请新建会话委派）';
                unavailable.add(candidate);
              } else if (result.body?.dispatchEnabled === true) {
                selections.set(candidate, {
                  expertId: item.expertId, sessionId,
                  scopeEpoch: item.scopeEpoch ?? result.body.scopeEpoch,
                  viewVersion: item.viewVersion ?? result.body.viewVersion,
                  generation,
                });
              }
              return candidate;
            });
          },
          onPick({ candidate, session, position } = {}) {
            if (unavailable.has(candidate)) return undefined;
            const label = candidate?.label || candidate?.name;
            const selection = candidate && selections.get(candidate);
            if (selection) {
              if (disposed || !connected || selection.generation !== generation
                || position !== 'leading' || session?.sessionId !== selection.sessionId) return undefined;
              return {
                claim: {
                  name: 'forge-experts',
                  token: `@${selection.expertId} `,
                  hint: '输入交给专家的任务',
                  async submit(taskText, actx, attachments = []) {
                    if (attachments.length > 0) throw new Error('Expert attachments are not supported; remove attachments before sending');
                    if (typeof taskText !== 'string' || !taskText.trim()) throw new Error('请输入交给专家的任务');
                    const sessions = actx?.get?.('sessions');
                    const assertSession = () => {
                      if (disposed || !connected || selection.generation !== generation
                        || sessions?.scopeOf?.(actx) !== selection.sessionId) throw new Error(ERROR_NOTICE.EXPERT_SELECTION_INVALID);
                    };
                    assertSession();
                    const conversation = actx?.get?.('conversation');
                    if (typeof conversation?.send !== 'function') throw new Error('DSH 会话发送服务不可用，任务尚未发送');
                    if (entries.get(selection.sessionId)?.settled === false) throw new Error(ERROR_NOTICE.EXPERT_ACCEPTANCE_UNKNOWN);
                    if (!entries.has(selection.sessionId) && entries.size >= 32) throw new Error(ERROR_NOTICE.EXPERT_RATE_LIMITED);
                    const entry = { sessionId: selection.sessionId, expertId: selection.expertId,
                      scopeEpoch: selection.scopeEpoch, generation, taskText, actx, settled: false,
                      status: 'preparing', notice: '正在确认专家与任务，尚未发送。', recoverable: false };
                    entries.set(selection.sessionId, entry);
                    publish();
                    let prepared;
                    try {
                      prepared = await postSelectionPrepare({ expertId: selection.expertId,
                        sessionId: selection.sessionId, scopeEpoch: selection.scopeEpoch,
                        viewVersion: selection.viewVersion, taskText });
                      assertSession();
                      if (!isCurrent(entry)) throw new Error(ERROR_NOTICE.EXPERT_SELECTION_INVALID);
                      if (!prepared.ok) throw new Error(resultNotice(prepared));
                      if (!/^[a-f0-9]{48}$/u.test(prepared.body?.selectionToken ?? '')
                        || prepared.body?.sessionId !== selection.sessionId
                        || prepared.body?.expertId !== selection.expertId
                        || prepared.body?.scopeEpoch !== selection.scopeEpoch) throw new Error(ERROR_NOTICE.EXPERT_SELECTION_INVALID);
                    } catch (error) {
                      if (isCurrent(entry)) {
                        entry.settled = true;
                        entry.status = 'failed';
                        entry.notice = error.message;
                        publish();
                      }
                      throw error;
                    }
                    entry.draftRecoveryId = prepared.body.draftRecoveryId;
                    entry.status = 'submitting';
                    entry.notice = '正在提交主助手，等待会话受理。';
                    publish();
                    try {
                      await conversation.send(`<forge-experts-selection token="${prepared.body.selectionToken}">\n${taskText}`);
                    } catch (error) {
                      if (isCurrent(entry) && !entry.settled) {
                        entry.status = 'acceptance_unknown';
                        entry.notice = ERROR_NOTICE.EXPERT_ACCEPTANCE_UNKNOWN;
                        publish();
                      }
                      throw new Error(ERROR_NOTICE.EXPERT_ACCEPTANCE_UNKNOWN, { cause: error });
                    }
                    if (isCurrent(entry) && entry.status === 'submitting') {
                      entry.status = 'awaiting';
                      entry.notice = '主助手已受理，等待专家委派；尚未确认云端任务完成。';
                      publish();
                    }
                    return { kind: 'success' };
                  },
                },
              };
            }
            return typeof label === 'string' && label ? { text: `@${label} ` } : undefined;
          },
        }));
      });
      return {
        rows(sessionId) { const entry = entries.get(sessionId); return entry ? [entry] : []; },
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        recover(entry) {
          if (!isCurrent(entry) || !entry.recoverable) return;
          const sessions = entry.actx?.get?.('sessions');
          if (sessions?.scopeOf?.(entry.actx) !== entry.sessionId) return;
          const binding = sessions.binding?.(entry.sessionId);
          const conversation = entry.actx.get('conversation');
          if (!binding || typeof conversation?.input?.requestDraftInitialization !== 'function') return;
          const result = conversation.input.requestDraftInitialization(binding, { prompt: entry.taskText, whenDraftExists: 'append' });
          if (result === 'applied') {
            entry.recoverable = false;
            entry.notice = '原任务已追加至草稿，请重新选择专家后发送。';
            publish();
          }
        },
        dispose() {
          disposed = true;
          entries.clear();
          closeStream();
          reconciler.dispose();
          publish();
          listeners.clear();
        },
      };
    }

    function NativeSubmissionDock(props, runtime) {
      const sessionId = typeof props.useSession === 'function'
        ? props.useSession((snapshot) => snapshot.sessionId) : props.sessionId;
      const [, setRevision] = React.useState(0);
      React.useEffect(() => runtime.subscribe(() => setRevision((revision) => revision + 1)), [runtime]);
      const entries = runtime.rows(sessionId);
      if (entries.length === 0) return null;
      return h('div', { 'data-testid': 'fexp-native-status', role: 'status' }, ...entries.map((entry) => h('div', {
        key: entry.sessionId, 'data-request-status': entry.status,
      }, h('span', null, entry.notice), entry.recoverable ? h('button', {
        type: 'button', 'data-testid': 'fexp-native-recover', onClick: () => runtime.recover(entry),
      }, '取回任务草稿') : null)));
    }

    function NativeExpertToolCard(props = {}) {
      if (props.phase !== 'result') return h('div', { role: 'status' }, '主助手正在请求专家委派…');
      if (props.block?.isError) return h('div', { role: 'status' }, '专家请求未获确认，请查看会话请求状态。');
      let task = null;
      for (const part of props.block?.content ?? []) {
        if (part.type !== 'text') continue;
        try { task = JSON.parse(part.text); } catch { continue; }
        if (task && typeof task === 'object' && (normalizeCardId(task.taskId) || normalizeCardId(task.requestId))) break;
        task = null;
      }
      return task ? h(ExpertTaskStatusCard, { initialTask: task })
        : h('div', { role: 'status' }, '专家请求已返回，未提供可查询的任务号。');
    }

    function mountIsolatedMentionsSource(ctx) {
      return mountMentionsSource(ctx, { enableSelectionBinding: false });
    }

    function mountProductionMentionsSource(ctx) {
      return mountMentionsSource(ctx, { enableSelectionBinding: true });
    }

    return {
      inject: ['slots'],
      deriveTaskCardModel,
      // Compatibility alias retained for existing callers and tests.
      deriveTaskCardState: deriveTaskCardModel,
      deriveTaskStageProgress,
      computePortalMenuPosition,
      ExpertTaskStatusCard,
      PICKER_STATES,
      createPickerInitialState,
      reducePickerState,
      filterAndRankExperts,
      ExpertSessionPicker,
      apply(ctx, options = {}) {
        const disposers = [];
        const nativeRuntime = options?.isolatedMentionsPreview !== true && options?.dispatchEnabled !== true
          ? mountNativeMentionsPreview(ctx) : null;
        if (nativeRuntime) disposers.push(() => nativeRuntime.dispose());
        const streamState = { ready: false };
        if (ctx && typeof ctx === 'object') ctxStreamStates.set(ctx, streamState);
        if (ctx.slots && typeof ctx.slots.inject === 'function') {
          const dispatchEnabled = options?.dispatchEnabled === true;
          const pickerEnabled = options?.isolatedMentionsPreview === true || dispatchEnabled;
          const BoundManagementPanel = (props) => h(ExpertsManagementPanel, { ...(props ?? {}), dispatchEnabled });
          const disposeSection = ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: 'forge-experts',
            order: 25,
            label: () => '专家智能体',
          }, BoundManagementPanel));
          if (typeof disposeSection === 'function') disposers.push(disposeSection);

          // 异步任务状态与恢复卡片（#247）：按 §9.2 即使停用新委派也保持存量任务权威回查、对账与取消可用。
          for (const [key, id] of [
            ['forge_experts.delegate', 'forge-experts-task-card'],
            ['forge_experts_delegate', 'forge-experts-native-task-card'],
          ]) {
            const disposeTaskCard = ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
              name: 'tool.call.toolview',
              key,
              id,
              order: 25,
              label: () => '专家任务状态',
            }, NativeExpertToolCard));
            if (typeof disposeTaskCard === 'function') disposers.push(disposeTaskCard);
          }
          if (nativeRuntime) {
            const disposeDock = ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
              name: 'conversation.composer.dock', id: 'forge-experts-native-status', order: 25,
            }, (props = {}) => NativeSubmissionDock(props, nativeRuntime)));
            if (typeof disposeDock === 'function') disposers.push(disposeDock);
          }

          // 新建会话非阻塞专家选择器（§3.7）：仅在隔离预览或生产委派启用时注册到模型选择器左侧。
          if (pickerEnabled) {
            const isStreamReady = () => streamState.ready;
            const BoundExpertPicker = (props) => h(ExpertSessionPicker, { ...(props ?? {}), dispatchEnabled, isStreamReady });
            const disposePicker = ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
              name: 'conversation.input.right',
              id: 'forge-experts-picker',
              order: 10,
              label: () => '专家选择器',
            }, BoundExpertPicker));
            if (typeof disposePicker === 'function') disposers.push(disposePicker);
          }
        }
        if (options?.isolatedMentionsPreview === true) {
          disposers.push(mountIsolatedMentionsSource(ctx));
        } else if (options?.dispatchEnabled === true) {
          disposers.push(mountProductionMentionsSource(ctx));
        } else {
          if (!nativeRuntime) disposers.push(mountTaskReconcileStream());
        }
        // Cordis collects cleanup through `ctx.effect`; it never emits a
        // `dispose` event, so registering one leaks every slot subscription.
        ctx.effect?.(() => () => {
          for (const dispose of disposers.splice(0)) {
            try { dispose(); } catch { /* best effort */ }
          }
        });
      },
    };
  },
});
