window.__ModuleLoader__.load({
  id: '@heluo/forge-plugin-experts',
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
      EXPERT_MENTIONS_DISABLED: '专家候选列表预览当前未开放。',
      EXPERT_DISPATCH_DISABLED: '专家任务委派入口当前未开放。',
      EXPERT_RATE_LIMITED: '当前专家确认请求过多，请稍后重试，草稿已保留。',
      EXPERT_UNAUTHENTICATED: '请先登录企业账号后再查看专家广场。',
      EXPERT_AUTH_INVALID: '企业登录状态无效，请重新登录。',
      EXPERT_AUTH_REVOKED: '企业授权已撤销，请重新登录。',
      EXPERT_ORG_FORBIDDEN: '当前账号无权访问所选组织的专家广场。',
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
      EXPERT_DIRECTORY_UNAVAILABLE: '专家广场服务暂不可达，已保留您原有的个人设置。',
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
      LOCKED_REVOKED: 'LOCKED_REVOKED',
    });

    const PICKER_DEFAULT_OPTION = Object.freeze({
      expertId: null,
      label: '委派：无（仅本地主助手）',
      sublabel: 'local / main',
      description: '不委派云端专家，由本地主助手直接处理',
    });

    const FORGE_EXPERTS_STYLE_ID = 'forge-experts-dsw-styles';
    const FORGE_EXPERTS_CSS = `
.forge-experts-ui {
  box-sizing: border-box;
  width: 100%;
  max-width: 720px;
  padding: 0 0 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  font: var(--dsw-font-s-14);
  font-size: 14px;
  line-height: 1.5;
  container-type: inline-size;
}
.forge-experts-ui *,
.forge-experts-ui *::before,
.forge-experts-ui *::after {
  box-sizing: border-box;
}
.forge-experts-ui button:not(:disabled) {
  cursor: pointer;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease, transform 0.08s ease, box-shadow 0.14s ease, opacity 0.14s ease;
}
.forge-experts-ui button:not(:disabled):active {
  transform: translateY(1px) scale(0.985);
}
.forge-experts-ui button:disabled {
  cursor: not-allowed;
  opacity: 0.52;
}
.forge-experts-ui :is(button, input, summary):focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
  outline-offset: 2px;
}
.fexp-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
}
.fexp-header-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.fexp-header-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 240px;
}
.fexp-header h2 {
  margin: 0;
  font: var(--dsw-font-m-18);
  font-size: 18px;
  font-weight: 600;
  line-height: 26px;
  letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
}
.fexp-header-subtitle {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
}
.fexp-surface {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px;
  border-radius: var(--dsw-radius-xl, 12px);
  background: var(--dsw-alias-settings-card-fill, var(--dsw-bg-surface, #ffffff));
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-border-default, #cfd6e3));
  transition: border-color 0.15s ease;
}
.fexp-surface:hover {
  border-color: var(--dsw-alias-border-l3, var(--dsw-border-default, #cfd6e3));
}
.fexp-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.fexp-card-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.fexp-avatar {
  width: 34px;
  height: 34px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 12%, transparent);
  color: var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
}
.fexp-card-title {
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
}
.fexp-card-subtitle {
  margin-top: 1px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
}
.fexp-callout {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 9px 12px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-bg-subtle, #f1f4f9));
  border: 0.5px solid var(--dsw-alias-border-l4, #e2e8f0);
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
  font-size: 12px;
  line-height: 18px;
}
.fexp-callout[data-dispatch-enabled="true"] {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 6%, var(--dsw-alias-bg-layer-2, var(--dsw-bg-subtle, #f1f4f9)));
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 20%, transparent);
}
.fexp-callout-icon {
  flex-shrink: 0;
  margin-top: 2px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
}
.fexp-callout[data-dispatch-enabled="true"] .fexp-callout-icon {
  color: var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
}
.fexp-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.fexp-tabs {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-bg-subtle, #f1f4f9));
  border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-border-default, #cfd6e3));
  flex-shrink: 0;
}
.fexp-tab {
  height: 26px;
  padding: 0 11px;
  border: none;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
  font-family: inherit;
  font-size: 12px;
  font-weight: 400;
  line-height: 1;
  white-space: nowrap;
}
.fexp-tab:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.05));
}
.fexp-tab.fexp-tab-active,
.fexp-tab[aria-pressed="true"] {
  background: var(--dsw-alias-bg-layer-1, var(--dsw-bg-surface, #ffffff));
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  font-weight: 500;
  box-shadow: var(--dsw-elevation-card, 0 1px 2px rgba(0, 0, 0, 0.08));
}
.fexp-search-wrap {
  position: relative;
  flex: 1 1 200px;
  min-width: 160px;
  display: flex;
  align-items: center;
}
.fexp-search-icon {
  position: absolute;
  left: 10px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
  pointer-events: none;
  flex-shrink: 0;
}
.fexp-search-input {
  width: 100%;
  height: 32px;
  padding: 0 28px 0 30px;
  border: 0.5px solid var(--dsw-alias-border-l4, var(--dsw-border-default, #cfd6e3));
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-1, var(--dsw-bg-surface, #ffffff));
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.fexp-search-input::placeholder {
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
}
.fexp-search-input:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l3, var(--dsw-border-default, #cfd6e3));
}
.fexp-search-input:focus {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 15%, transparent);
}
.fexp-search-clear {
  position: absolute;
  right: 6px;
  width: 20px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
  font-size: 14px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.fexp-search-clear:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06));
}
.fexp-toolbar-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.fexp-filter-pills {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.fexp-chip {
  height: 26px;
  padding: 0 9px;
  border-radius: var(--dsw-radius-sm, 6px);
  border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-border-default, #cfd6e3));
  background: var(--dsw-alias-bg-layer-1, var(--dsw-bg-surface, #ffffff));
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
  font-family: inherit;
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
}
.fexp-chip:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l2, #94a3b8);
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.04));
}
.fexp-chip-active {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 12%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 42%, transparent);
  color: var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
  font-weight: 500;
}
.fexp-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  min-height: 30px;
  padding: 0 12px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-border-default, #cfd6e3));
  background: transparent;
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
.fexp-btn:hover:not(:disabled) {
  background: var(--dsw-alias-button-floating-hover, var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.05)));
  border-color: var(--dsw-alias-border-l2, #94a3b8);
}
.fexp-btn-primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill, var(--dsw-accent, #2563eb));
  color: var(--dsw-alias-label-primary-foreground, #ffffff);
}
.fexp-btn-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover, #1d4ed8);
  border-color: transparent;
}
.fexp-btn-compact {
  height: 26px;
  min-height: 26px;
  padding: 0 9px;
  font-size: 12px;
}
.fexp-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border-radius: var(--dsw-radius-xs, 4px);
  border: 0.5px solid transparent;
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
  white-space: nowrap;
  flex-shrink: 0;
}
.fexp-badge-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}
.fexp-badge-accepting {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--dsw-success, #059669)) 10%, transparent);
  color: var(--dsw-alias-state-success-primary, var(--dsw-success, #059669));
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--dsw-success, #059669)) 22%, transparent);
}
.fexp-badge-accepting .fexp-badge-dot {
  background: var(--dsw-alias-state-success-primary, var(--dsw-success, #059669));
}
.fexp-badge-paused {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-warning, #d97706)) 10%, transparent);
  color: var(--dsw-alias-state-warn-primary, var(--dsw-warning, #d97706));
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-warning, #d97706)) 24%, transparent);
}
.fexp-badge-paused .fexp-badge-dot {
  background: var(--dsw-alias-state-warn-primary, var(--dsw-warning, #d97706));
}
.fexp-badge-unavailable {
  background: var(--dsw-alias-interactive-bg-hover, rgba(100, 116, 139, 0.08));
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
  border-color: var(--dsw-alias-border-l4, #e2e8f0);
}
.fexp-badge-unavailable .fexp-badge-dot {
  background: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
}
.fexp-badge-enabled {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 10%, transparent);
  color: var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 24%, transparent);
}
.fexp-badge-error {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--dsw-danger, #dc2626)) 10%, transparent);
  color: var(--dsw-alias-state-error-primary, var(--dsw-danger, #dc2626));
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--dsw-danger, #dc2626)) 24%, transparent);
}
.fexp-badge-error .fexp-badge-dot {
  background: var(--dsw-alias-state-error-primary, var(--dsw-danger, #dc2626));
}
.fexp-badge-loading {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 10%, transparent);
  color: var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 22%, transparent);
}
.fexp-badge-loading .fexp-badge-dot {
  background: var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
  animation: fexp-pulse 1.4s ease-in-out infinite;
}
.fexp-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--dsw-radius-xs, 4px);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-bg-subtle, #f1f4f9));
  border: 0.5px solid var(--dsw-alias-border-l4, #e2e8f0);
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
}
.fexp-notice {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 12px;
  border-radius: var(--dsw-radius-md, 8px);
  font-size: 12px;
  line-height: 18px;
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-warning, #d97706)) 10%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, var(--dsw-warning, #d97706)) 24%, transparent);
  color: var(--dsw-alias-state-warn-primary, var(--dsw-warning, #d97706));
}
.fexp-notice-error {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--dsw-danger, #dc2626)) 10%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, var(--dsw-danger, #dc2626)) 24%, transparent);
  color: var(--dsw-alias-state-error-primary, var(--dsw-danger, #dc2626));
}
.fexp-notice-success {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--dsw-success, #059669)) 10%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--dsw-success, #059669)) 22%, transparent);
  color: var(--dsw-alias-state-success-primary, var(--dsw-success, #059669));
}
.fexp-notice-content {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: 1 1 200px;
  min-width: 0;
}
.fexp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fexp-item {
  border: 0.5px solid var(--dsw-alias-border-l4, #e2e8f0);
  border-radius: var(--dsw-radius-lg, 10px);
  background: var(--dsw-alias-bg-layer-1, var(--dsw-bg-surface, #ffffff));
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.fexp-item:hover {
  border-color: var(--dsw-alias-border-l3, var(--dsw-border-default, #cfd6e3));
}
.fexp-item-enabled {
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 34%, var(--dsw-alias-border-l4, #e2e8f0));
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb)) 3%, var(--dsw-alias-bg-layer-1, var(--dsw-bg-surface, #ffffff)));
}
.fexp-item-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
}
.fexp-item-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.fexp-item-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.fexp-item-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--dsw-alias-label-dimmed, var(--dsw-alias-border-l3, #cbd5e1));
}
.fexp-item-dot-enabled {
  background: var(--dsw-alias-state-success-primary, var(--dsw-success, #059669));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-success-primary, var(--dsw-success, #059669)) 18%, transparent);
}
.fexp-item-name {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  letter-spacing: -0.01em;
}
.fexp-item-summary {
  font-size: 12.5px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
  overflow-wrap: anywhere;
}
.fexp-item-summary-muted {
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
}
.fexp-item-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
}
.fexp-item-actions {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 1px;
}
.fexp-readonly-pill {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-bg-subtle, #f1f4f9));
  border: 0.5px solid var(--dsw-alias-border-l4, #e2e8f0);
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
  font-size: 12px;
  white-space: nowrap;
}
.fexp-details {
  margin-top: 2px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
}
.fexp-details > summary {
  cursor: pointer;
  list-style: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 0;
  font-size: 11.5px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
  user-select: none;
}
.fexp-details > summary::-webkit-details-marker {
  display: none;
}
.fexp-details-chevron {
  transition: transform 0.14s ease;
  flex-shrink: 0;
}
.fexp-details[open] > summary .fexp-details-chevron {
  transform: rotate(90deg);
}
.fexp-details > summary:hover {
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
}
.fexp-details-body {
  margin-top: 6px;
  padding: 9px 11px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, var(--dsw-bg-subtle, #f1f4f9));
  border: 0.5px solid var(--dsw-alias-border-l4, #e2e8f0);
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 11.5px;
  line-height: 17px;
}
.fexp-details-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
}
.fexp-details-label {
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
  min-width: 68px;
  flex-shrink: 0;
}
.fexp-details-value {
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  overflow-wrap: anywhere;
}
.fexp-details-mono {
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
}
.fexp-state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px 16px;
  text-align: center;
  border-radius: var(--dsw-radius-lg, 10px);
  background: var(--dsw-alias-bg-layer-1, var(--dsw-bg-surface, #ffffff));
  border: 0.5px dashed var(--dsw-alias-border-l3, var(--dsw-border-default, #cfd6e3));
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
  font-size: 13px;
}
.fexp-spinner {
  width: 18px;
  height: 18px;
  border: 2px solid var(--dsw-alias-border-l3, #cfd6e3);
  border-top-color: var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
  border-radius: 50%;
  animation: fexp-spin 0.8s linear infinite;
}
.fexp-spin {
  animation: fexp-spin 0.8s linear infinite;
}
.fexp-load-more {
  display: flex;
  justify-content: center;
  padding-top: 4px;
}
.fexp-footer-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 17px;
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
}
@keyframes fexp-spin {
  to { transform: rotate(360deg); }
}
@keyframes fexp-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.35; transform: scale(0.85); }
}
@container (max-width: 520px) {
  .fexp-item-row {
    flex-direction: column;
    gap: 10px;
  }
  .fexp-item-actions {
    width: 100%;
    justify-content: flex-end;
  }
}
@media (prefers-reduced-motion: reduce) {
  .forge-experts-ui button:not(:disabled):active { transform: none; }
  .fexp-spinner, .fexp-spin, .fexp-badge-loading .fexp-badge-dot { animation: none; }
}
.fexp-picker {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
}
.fexp-picker > button[data-testid="fexp-picker-trigger"] {
  height: 32px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 1px solid var(--dsw-alias-border-l3, var(--dsw-border-default, #cfd6e3));
  background: var(--dsw-alias-bg-layer-2, var(--dsw-bg-subtle, #f1f4f9));
  color: var(--dsw-alias-label-secondary, var(--dsw-text-secondary, #4f596b));
  font-size: 12.5px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.fexp-picker[data-picker-phase="SELECTED_EXPERT"] > button[data-testid="fexp-picker-trigger"] {
  background: var(--dsw-accent-soft, color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 10%, transparent));
  border-color: var(--dsw-accent-border, color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 32%, transparent));
  color: var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
  font-weight: 600;
}
.fexp-picker[data-picker-phase="SELECTION_STALE"] > button[data-testid="fexp-picker-trigger"] {
  background: var(--dsw-warning-soft, color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 10%, transparent));
  border-color: var(--dsw-warning-border, color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 32%, transparent));
  color: var(--dsw-alias-state-warn-primary, var(--dsw-warning, #d97706));
  font-weight: 600;
}
.fexp-picker[data-picker-phase="LOCKED_BOUND"] > button[data-testid="fexp-picker-trigger"] {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #059669) 10%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #059669) 32%, transparent);
  color: var(--dsw-alias-state-success-primary, var(--dsw-success, #059669));
}
.fexp-picker[data-picker-phase="LOCKED_REVOKED"] > button[data-testid="fexp-picker-trigger"] {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 10%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 32%, transparent);
  color: var(--dsw-alias-state-error-primary, #dc2626);
  font-weight: 600;
}
.fexp-picker-clear {
  width: 22px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--dsw-alias-label-tertiary, #7f8a9e);
  font-size: 14px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.fexp-picker-clear:hover {
  color: var(--dsw-alias-label-primary, #1e293b);
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.06));
}
.fexp-picker-new-session {
  height: 26px;
  padding: 0 9px;
  border-radius: var(--dsw-radius-sm, 6px);
  border: 0.5px solid var(--dsw-alias-border-l3, #cfd6e3);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #1e293b);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}
.fexp-picker-new-session:hover {
  border-color: var(--dsw-alias-state-business-primary, #2563eb);
  color: var(--dsw-alias-state-business-primary, #2563eb);
}
.fexp-picker-banner {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--dsw-radius-xs, 4px);
  font-size: 11.5px;
  line-height: 16px;
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 10%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 24%, transparent);
  color: var(--dsw-alias-state-warn-primary, #d97706);
}
.fexp-picker-banner.is-revoked {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 10%, transparent);
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #dc2626) 24%, transparent);
  color: var(--dsw-alias-state-error-primary, #dc2626);
}
.fexp-picker-stale-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.fexp-picker-stale-actions > button {
  height: 26px;
  padding: 0 8px;
  border-radius: var(--dsw-radius-sm, 6px);
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 32%, transparent);
  background: var(--dsw-alias-bg-layer-1, var(--dsw-bg-surface, #ffffff));
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
}
.fexp-picker-menu {
  background: var(--dsw-alias-bg-layer-1, var(--dsw-bg-surface, #ffffff));
  border: 0.5px solid var(--dsw-alias-border-l2, var(--dsw-border-default, #cfd6e3));
  border-radius: var(--dsw-radius-lg, 12px);
  box-shadow: var(--dsw-elevation-panel, 0 12px 32px rgba(15, 23, 42, 0.16));
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  overflow-y: auto;
}
.fexp-picker-menu > input[type="search"] {
  height: 30px;
  padding: 0 9px;
  border-radius: var(--dsw-radius-sm, 6px);
  border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-border-default, #cfd6e3));
  background: var(--dsw-alias-bg-layer-2, var(--dsw-bg-subtle, #f1f4f9));
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  font-size: 12.5px;
  margin-bottom: 2px;
}
.fexp-picker-menu > button {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.fexp-picker-menu > button:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.05));
}
.fexp-picker-menu [data-active-option="true"] {
  background: var(--dsw-accent-soft, color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 10%, transparent));
  outline: 1px solid var(--dsw-accent-border, color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 32%, transparent));
}
.fexp-picker-option-label {
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1e293b);
  overflow-wrap: anywhere;
}
.fexp-picker-option-desc {
  font-size: 11.5px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary, #7f8a9e);
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.fexp-picker-menu-state {
  padding: 10px 9px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary, #4f596b);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.fexp-picker-menu-state.is-error {
  color: var(--dsw-alias-state-error-primary, #dc2626);
}
.fexp-picker-manage {
  margin-top: 3px;
  padding-top: 8px !important;
  border-top: 0.5px solid var(--dsw-alias-border-l1, #e2e8f0) !important;
  border-radius: 0 0 var(--dsw-radius-sm, 6px) var(--dsw-radius-sm, 6px) !important;
  color: var(--dsw-alias-state-business-primary, #2563eb) !important;
  font-weight: 500;
}
.fexp-task-card {
  --task-tone: var(--dsw-alias-state-business-primary, #3665ce);
  color: var(--dsw-alias-label-primary, inherit);
  font-size: 13px;
  line-height: 1.55;
  min-width: 0;
  max-width: 100%;
  margin: 5px 0;
}
.fexp-task-card:is([data-task-status="completed"],[data-task-status="succeeded"]) {
  --task-tone: var(--dsw-alias-state-success-primary, #16825e);
}
.fexp-task-card:is([data-task-status="waiting_user"],[data-task-status="unknown"],[data-task-status="pending_delivery"]) {
  --task-tone: var(--dsw-alias-state-warn-primary, #ad6608);
}
.fexp-task-card:is([data-task-status="failed"],[data-task-status="not_found"]) {
  --task-tone: var(--dsw-alias-state-error-primary, #cb4242);
}
.fexp-task-card[data-task-status="cancelled"] { --task-tone: currentColor; }
.fexp-task-card-header {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  max-width: 100%;
  box-sizing: border-box;
  border-radius: var(--dsw-radius-md, 8px);
  background: color-mix(in srgb, var(--task-tone) 6%, transparent);
  list-style: none;
  cursor: pointer;
  user-select: none;
}
.fexp-task-card-header::-webkit-details-marker { display: none; }
.fexp-task-card-header:hover { background: color-mix(in srgb, var(--task-tone) 11%, transparent); }
.fexp-task-card-header:focus-visible { outline: 2px solid var(--task-tone); outline-offset: 2px; }
.fexp-task-card-header strong { font-weight: 500; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.fexp-task-status-badge { color: var(--task-tone); flex: none; }
.fexp-task-card-header::after {
  content: ""; width: 6px; height: 6px; flex: none; margin: -3px 3px 0 4px;
  border: solid currentColor; border-width: 0 1.5px 1.5px 0; transform: rotate(45deg); opacity: .6;
}
.fexp-task-card details[open] > summary::after { transform: rotate(225deg); margin-top: 3px; }
.fexp-task-detail { display: grid; gap: 10px; margin: 8px 0; padding: 4px 12px; border-inline-start: 2px solid color-mix(in srgb,var(--task-tone) 25%,transparent); overflow-wrap: anywhere; }
.fexp-task-mark { color: var(--task-tone); flex: none; font-weight: 600; }
.fexp-task-mark[data-active] { box-sizing: border-box; width: 12px; height: 12px; border: 1.5px solid currentColor; border-right-color: transparent; border-radius: 50%; }
@media (prefers-reduced-motion: no-preference) {
  .fexp-task-mark[data-active] { animation: fexp-task-spin 1s linear infinite; }
}
@keyframes fexp-task-spin { to { transform: rotate(360deg); } }
.fexp-task-card-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 12px;
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary, #7f8a9e);
}
.fexp-task-stages {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}
.fexp-task-stage {
  font-size: 11px;
  padding: 4px 6px;
  border-radius: var(--dsw-radius-xs, 5px);
  text-align: center;
  background: var(--dsw-alias-bg-layer-2, var(--dsw-bg-subtle, #f1f4f9));
  color: var(--dsw-alias-label-tertiary, var(--dsw-text-muted, #7f8a9e));
}
.fexp-task-stage[data-stage-state="done"] {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #059669) 10%, transparent);
  color: var(--dsw-alias-state-success-primary, var(--dsw-success, #059669));
}
.fexp-task-stage[data-stage-state="active"] {
  background: var(--dsw-accent-soft, color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 10%, transparent));
  color: var(--dsw-alias-state-business-primary, var(--dsw-accent, #2563eb));
  font-weight: 600;
}
.fexp-task-stage[data-stage-state="warn"] {
  background: var(--dsw-warning-soft, color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 10%, transparent));
  color: var(--dsw-alias-state-warn-primary, var(--dsw-warning, #d97706));
  font-weight: 600;
}
.fexp-task-summary,
.fexp-task-result {
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-2, #f8fafc);
  border: 0.5px solid var(--dsw-alias-border-l1, #e2e8f0);
  color: var(--dsw-alias-label-primary, #1e293b);
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.fexp-task-callout {
  padding: 8px 11px;
  border-radius: var(--dsw-radius-md, 8px);
  font-size: 12px;
  line-height: 18px;
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 10%, transparent);
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d97706) 24%, transparent);
  color: var(--dsw-alias-state-warn-primary, #d97706);
  overflow-wrap: anywhere;
}
.fexp-task-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.fexp-task-list li {
  padding: 2px 8px;
  border-radius: var(--dsw-radius-xs, 4px);
  background: var(--dsw-alias-bg-layer-2, #f1f4f9);
  border: 0.5px solid var(--dsw-alias-border-l1, #e2e8f0);
  color: var(--dsw-alias-label-secondary, #4f596b);
  font-size: 11.5px;
}
.fexp-raw-drawer {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.fexp-raw-drawer pre {
  margin: 0;
  max-height: 220px;
  overflow: auto;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-sm, 8px);
  background: var(--dsw-alias-bg-layer-2, #f1f4f9);
  border: 0.5px solid var(--dsw-alias-border-l1, #e2e8f0);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11.5px;
  line-height: 17px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.fexp-followup-box {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.fexp-followup-box input {
  flex: 1 1 200px;
  min-width: 0;
  height: 30px;
  padding: 0 10px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid var(--dsw-alias-border-l3, #cfd6e3);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #1e293b);
  font-size: 12.5px;
}
.fexp-task-card-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 2px;
}
.fexp-tasks-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  color: var(--dsw-alias-label-primary, #1e293b);
  font-size: 13px;
  line-height: 1.5;
  min-width: 0;
  box-sizing: border-box;
}
.fexp-tasks-header {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.fexp-tasks-header strong {
  font-size: 14px;
  font-weight: 600;
  flex: 1 1 auto;
  min-width: 0;
}
.fexp-tasks-count {
  color: var(--dsw-alias-label-tertiary, #7f8a9e);
  font-size: 12px;
  flex: none;
}
.fexp-tasks-refresh {
  flex: none;
}
.fexp-tasks-empty {
  padding: 18px 12px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px dashed var(--dsw-alias-border-l2, #cbd5e1);
  color: var(--dsw-alias-label-secondary, #64748b);
  text-align: center;
  font-size: 12.5px;
}
.fexp-tasks-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fexp-tasks-item {
  --task-tone: var(--dsw-alias-state-business-primary, #3665ce);
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid var(--dsw-alias-border-l1, #e2e8f0);
  border-left: 3px solid var(--task-tone);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  min-width: 0;
}
.fexp-tasks-item:is([data-task-status="completed"],[data-task-status="succeeded"]) {
  --task-tone: var(--dsw-alias-state-success-primary, #16825e);
}
.fexp-tasks-item:is([data-task-status="waiting_user"],[data-task-status="unknown"],[data-task-status="pending_delivery"],[data-task-status="queued"],[data-task-status="accepted"]) {
  --task-tone: var(--dsw-alias-state-warn-primary, #ad6608);
}
.fexp-tasks-item:is([data-task-status="failed"],[data-task-status="not_found"]) {
  --task-tone: var(--dsw-alias-state-error-primary, #cb4242);
}
.fexp-tasks-item[data-task-status="cancelled"],
.fexp-tasks-item[data-task-status="cancelling"] {
  --task-tone: var(--dsw-alias-label-tertiary, #64748b);
}
.fexp-tasks-item-head {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.fexp-tasks-item-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
}
.fexp-tasks-item-status {
  flex: none;
  color: var(--task-tone);
  font-size: 12px;
  font-weight: 500;
}
.fexp-tasks-item-elapsed {
  flex: none;
  color: var(--dsw-alias-label-tertiary, #7f8a9e);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.fexp-tasks-item-mark {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  color: var(--task-tone);
  font-size: 12px;
  font-weight: 600;
}
.fexp-tasks-item-mark[data-active] {
  box-sizing: border-box;
  border: 1.5px solid currentColor;
  border-right-color: transparent;
  border-radius: 50%;
  width: 12px;
  height: 12px;
}
@media (prefers-reduced-motion: no-preference) {
  .fexp-tasks-item-mark[data-active] { animation: fexp-task-spin 1s linear infinite; }
}
.fexp-tasks-item-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  color: var(--dsw-alias-label-tertiary, #7f8a9e);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 11px;
  line-height: 16px;
}
.fexp-tasks-item-summary {
  color: var(--dsw-alias-label-secondary, #4f596b);
  font-size: 12px;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow-wrap: anywhere;
}
.fexp-tasks-item-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.fexp-tasks-notice {
  color: var(--dsw-alias-state-error-primary, #cb4242);
  font-size: 11.5px;
  overflow-wrap: anywhere;
}
.fexp-tasks-trigger-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 14%, transparent);
  color: var(--dsw-alias-state-business-primary, #2563eb);
  font-size: 10.5px;
  font-weight: 600;
  box-sizing: border-box;
}
@media (max-width: 780px) {
  .fexp-picker > button[data-testid="fexp-picker-trigger"] {
    max-width: 96px;
    padding: 0 8px;
  }
}
.fexp-nav-btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 6px 10px;
  border: 0;
  border-radius: var(--dsw-radius-md, 8px);
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
  text-align: left;
}
.fexp-nav-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(15, 23, 42, 0.05));
}
.fexp-dir-shell {
  box-sizing: border-box;
  width: 100%;
  max-width: 1040px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px 24px 28px;
  color: var(--dsw-alias-label-primary, var(--dsw-text-primary, #1e293b));
  background: var(--dsw-alias-bg-layer-1, transparent);
  font: var(--dsw-font-s-14);
  font-size: 14px;
  line-height: 1.5;
  container-type: inline-size;
}
.fexp-dir-shell *,
.fexp-dir-shell *::before,
.fexp-dir-shell *::after {
  box-sizing: border-box;
}
.fexp-dir-shell :is(button, input, select, textarea):focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary, #2563eb);
  outline-offset: 2px;
}
.fexp-dir-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.fexp-dir-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.fexp-select {
  height: 32px;
  padding: 0 28px 0 10px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid var(--dsw-alias-border-l3, #cfd6e3);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #1e293b);
  font-family: inherit;
  font-size: 12.5px;
  cursor: pointer;
}
.fexp-dir-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
  min-width: 0;
}
.fexp-dir-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  min-width: 0;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, #cfd6e3));
  border-radius: var(--dsw-radius-xl, 16px);
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #ffffff));
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
.fexp-dir-card:hover {
  border-color: var(--dsw-alias-border-l3, #94a3b8);

  box-shadow: 0 3px 12px rgb(15 23 42 / 5%);
}
.fexp-dir-identity {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
}
.fexp-dir-identity .fexp-avatar {
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  border-radius: 10px;
}
.fexp-dir-name, .fexp-dir-star, .fexp-dir-select {
  color: inherit;
  font: inherit;
  background: transparent;
  border: 0;
  padding: 0;
  cursor: pointer;
}
.fexp-dir-name {
  text-align: left;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.fexp-dir-name::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
}
.fexp-dir-meta {
  color: var(--dsw-alias-label-secondary, #64748b);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.fexp-dir-star, .fexp-dir-select {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 8px;
  height: 28px;
}
.fexp-dir-star {
  margin-left: auto;
  flex: 0 0 28px;
  color: var(--dsw-alias-label-tertiary, #8492a5);
}
.fexp-dir-star[aria-pressed=true] { color: #e5a01a; }
.fexp-dir-select {
  padding: 0 8px;
  font-size: 13px;
  color: var(--dsw-alias-state-business-primary, #2563eb);
}
.fexp-dir-star:hover, .fexp-dir-select:hover { background: var(--dsw-alias-bg-layer-2, #f1f5f9); }
.fexp-dir-card button:disabled { opacity: .55; cursor: default; }
.fexp-dir-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #64748b);
}
.fexp-dir-state .fexp-badge-dot { background: currentColor; }
.fexp-dir-state.is-available .fexp-badge-dot { background: #22b968; }
.fexp-modal-backdrop.fexp-dir-detail {
  padding: 0;
  justify-content: flex-end;
  background: rgb(15 23 42 / 22%);
}
.fexp-dir-detail .fexp-modal-dialog {
  width: min(420px, 100%);
  height: 100%;
  max-height: 100dvh;
  border-radius: 0;
  overflow-wrap: anywhere;
}
.fexp-dir-detail .fexp-modal-actions { margin-top: auto; }
.fexp-dir-detail .fexp-tag { white-space: normal; }
.fexp-dir-card-head {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.fexp-dir-card-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}
.fexp-dir-card-summary {
  margin: 0;
  font-size: 12.5px;
  line-height: 19px;
  color: var(--dsw-alias-label-secondary, #4f596b);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  max-height: 57px;
}
.fexp-dir-card-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 8px;
  margin-top: auto;
}
.fexp-dir-card-actions-group {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.fexp-dir-skeleton {
  pointer-events: none;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  border: 0.5px solid var(--dsw-alias-border-l1, #e2e8f0);
  border-radius: var(--dsw-radius-xl, 16px);
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, #ffffff));
}
.fexp-dir-skeleton span {
  display: block;
  height: 12px;
  border-radius: 4px;
  background: var(--dsw-alias-border-l1, #e2e8f0);
}
.fexp-dir-skeleton span:first-child { width: 46%; height: 16px; }
.fexp-dir-skeleton span:last-child { width: 72%; }
.fexp-dir-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding-top: 6px;
  flex-wrap: wrap;
}
.fexp-dir-copy-fallback {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-layer-2, #f8fafc);
  border: 0.5px solid var(--dsw-alias-border-l2, #cfd6e3);
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary, #4f596b);
}
.fexp-dir-copy-textarea {
  width: 100%;
  min-height: 76px;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 0.5px solid var(--dsw-alias-border-l2, #cfd6e3);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #1e293b);
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 12px;
  line-height: 18px;
  resize: vertical;
}
.fexp-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background: rgba(15, 23, 42, 0.44);
}
.fexp-modal-dialog {
  width: min(560px, 100%);
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 20px;
  border-radius: var(--dsw-radius-xl, 16px);
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  border: 0.5px solid var(--dsw-alias-border-l2, #cfd6e3);
  box-shadow: var(--dsw-elevation-panel, 0 18px 48px rgba(15, 23, 42, 0.24));
  color: var(--dsw-alias-label-primary, #1e293b);
}
.fexp-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.fexp-modal-head h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 24px;
}
.fexp-modal-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 6px;
  border-top: 0.5px solid var(--dsw-alias-border-l1, #e2e8f0);
}
.fexp-dir-sample-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.fexp-dir-sample-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-bg-layer-2, #f8fafc);
  border: 0.5px solid var(--dsw-alias-border-l1, #e2e8f0);
}
.fexp-dir-sample-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
  flex: 1;
}
.fexp-dir-sample-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #1e293b);
}
.fexp-dir-sample-preview {
  font-size: 12px;
  line-height: 17px;
  color: var(--dsw-alias-label-tertiary, #7f8a9e);
  overflow-wrap: anywhere;
}
.fexp-overlay-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2000;
  display: flex;
  justify-content: flex-end;
  background: rgba(15, 23, 42, 0.38);
}
.fexp-overlay-panel {
  width: min(820px, 94vw);
  height: 100%;
  overflow-y: auto;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  border-left: 0.5px solid var(--dsw-alias-border-l2, #cfd6e3);
  box-shadow: var(--dsw-elevation-panel, 0 12px 36px rgba(15, 23, 42, 0.22));
}
.fexp-summon-banner {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 10px;
  border-radius: var(--dsw-radius-md, 8px);
  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 32%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2563eb) 10%, transparent);
  color: var(--dsw-alias-state-business-primary, #2563eb);
  font-size: 12px;
}
@container (max-width: 560px) {
  .fexp-dir-shell { padding: 14px 16px 22px; }
  .fexp-dir-grid { grid-template-columns: 1fr; }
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

    async function fetchCatalog({ view = 'callable', query = '', domain = '', cursor = null, signal } = {}) {
      const params = new URLSearchParams({ view });
      if (query.trim()) params.set('query', query.trim());
      if (typeof domain === 'string' && domain.trim()) params.set('domain', domain.trim());
      if (cursor) params.set('cursor', cursor);
      const response = await fetch(`${API_BASE}/catalog?${params.toString()}`, signal ? { signal } : undefined);
      return { ok: response.ok, status: response.status, body: await readJson(response) };
    }

    async function fetchSessionCandidates({ sessionId, query = '' }) {
      const params = new URLSearchParams({ sessionId });
      if (query.trim()) params.set('query', query.trim());
      const response = await fetch(`${API_BASE}/session-candidates?${params.toString()}`);
      return { ok: response.ok, status: response.status, body: await readJson(response) };
    }

    async function fetchMentions({ sessionId, query = '', signal }) {
      const params = new URLSearchParams({ sessionId, previewOnly: '1' });
      if (query.trim()) params.set('query', query.trim());
      const response = await fetch(`${API_BASE}/mentions?${params}`, { signal });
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

    function postTaskCancel(taskId, { signal: externalSignal, timeoutMs = 15000 } = {}) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let timer = null;
      let onAbort = null;
      if (controller) {
        timer = setTimeout(() => controller.abort(), timeoutMs);
        if (externalSignal) {
          if (externalSignal.aborted) controller.abort();
          else {
            onAbort = () => controller.abort();
            externalSignal.addEventListener?.('abort', onAbort, { once: true });
          }
        }
      }
      const init = {
        method: 'POST',
        headers: REQUEST_HEADERS,
        body: JSON.stringify({}),
        ...(controller ? { signal: controller.signal } : {}),
      };
      return fetch(`${API_BASE}/tasks/${encodeURIComponent(taskId)}/cancel`, init)
        .then(async (response) => ({ ok: response.ok, status: response.status, body: await readJson(response) }))
        .finally(() => {
          if (timer !== null) clearTimeout(timer);
          if (onAbort) externalSignal?.removeEventListener?.('abort', onAbort);
        });
    }

    function openEventStream(onMessage, onError) {
      if (typeof window === 'undefined' || typeof window.EventSource !== 'function') return () => {};
      const EventSource = window.EventSource;
      const closedState = EventSource.CLOSED ?? 2;
      const baseRetryDelayMs = 5_000;
      const maxRetryDelayMs = 30_000;
      let retryAttempt = 0;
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
          retryAttempt = 0;
          let payload;
          try { payload = JSON.parse(event.data); } catch { return; }
          if (!payload || typeof payload !== 'object') return;
          onMessage(payload);
        };
        current.onerror = () => {
          if (source !== current) return;
          // A non-retryable HTTP response can permanently close the native stream.
          // Use bounded exponential backoff in transport layer without overlapping native retries.
          if (current.readyState === closedState) {
            closeSource();
            const delayMs = Math.min(maxRetryDelayMs, baseRetryDelayMs * (2 ** Math.min(retryAttempt, 3)));
            retryAttempt += 1;
            retryTimer = setTimeout(() => {
              retryTimer = null;
              if (!disposed) connect();
            }, delayMs);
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

    const sharedEventSubscribers = new Set();
    let closeSharedEventStream = null;

    function subscribeSharedEventStream(onMessage, onError) {
      const entry = { onMessage, onError };
      sharedEventSubscribers.add(entry);
      if (!closeSharedEventStream) {
        closeSharedEventStream = openEventStream(
          (payload) => {
            for (const sub of [...sharedEventSubscribers]) {
              if (typeof sub.onMessage === 'function') {
                try { sub.onMessage(payload); } catch { /* isolate subscriber errors */ }
              }
            }
          },
          () => {
            for (const sub of [...sharedEventSubscribers]) {
              if (typeof sub.onError === 'function') {
                try { sub.onError(); } catch { /* isolate subscriber errors */ }
              }
            }
          },
        );
      }
      return () => {
        if (!sharedEventSubscribers.delete(entry)) return;
        if (sharedEventSubscribers.size === 0 && closeSharedEventStream) {
          const close = closeSharedEventStream;
          closeSharedEventStream = null;
          close();
        }
      };
    }

    let activeNestedModalCount = 0;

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
        accepting,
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
        case 'REVOKE_BOUND':
          if (current.phase !== PICKER_STATES.LOCKED_BOUND) return current;
          return {
            ...current,
            phase: PICKER_STATES.LOCKED_REVOKED,
            previousPhase: null,
            staleReason: 'revoked',
            pendingToken: null,
            notice: event.notice ?? ERROR_NOTICE.EXPERT_CALL_FORBIDDEN,
          };
        case 'OPEN_MENU':
          if (current.phase === PICKER_STATES.UNBOUND || current.phase === PICKER_STATES.PREPARING_SUBMIT || current.phase === PICKER_STATES.LOCKED_BOUND || current.phase === PICKER_STATES.LOCKED_REVOKED) {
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
          if (current.phase === PICKER_STATES.UNBOUND || current.phase === PICKER_STATES.PREPARING_SUBMIT || current.phase === PICKER_STATES.LOCKED_BOUND || current.phase === PICKER_STATES.LOCKED_REVOKED) {
            return current;
          }
          if (current.phase === PICKER_STATES.IDLE_LOCAL && current.selected === null) return current;
          return { ...current, phase: PICKER_STATES.IDLE_LOCAL, selected: null, previousPhase: null, staleReason: null, pendingToken: null, notice: null };
        case 'SELECT_EXPERT':
          if (!event.expert?.expertId || current.phase === PICKER_STATES.UNBOUND || current.phase === PICKER_STATES.PREPARING_SUBMIT || current.phase === PICKER_STATES.LOCKED_BOUND || current.phase === PICKER_STATES.LOCKED_REVOKED) {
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
          if (current.phase === PICKER_STATES.LOCKED_REVOKED && event.reason !== 'scope-changed') {
            return current;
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

    // §5.1 当前会话级专家任务面板（右侧栏）：数据按 sessionId 隔离，宿主只返回当前鉴权作用域内的索引；
    // 状态由现有 /api/forge-experts/tasks/:id 路由刷新，不向渲染层暴露任何 token。
    const TASKS_TAB_ID = '@heluo/forge-plugin-experts/tasks';
    const TASKS_TAB_KIND = 'forge-experts-tasks';
    const SESSION_TASKS_POLL_MS = 3000;
    const ACTIVE_SESSION_TASK_STATUSES = new Set(['accepted', 'queued', 'running', 'cancelling']);
    const PANEL_TASK_STATUS_LABELS = Object.freeze(Object.assign(Object.create(null), {
      accepted: '已提交',
      queued: '排队中',
      running: '执行中',
      waiting_user: '等待补充',
      completed: '已完成',
      succeeded: '已完成',
      failed: '失败',
      cancelling: '取消中',
      cancelled: '已取消',
      pending_delivery: '等待结果',
      unknown: '等待结果',
      not_found: '不可访问',
    }));
    const sessionTaskStates = new Map();
    const liveDelegationSessions = new Map();
    const MAX_SESSION_TASK_STATES = 32;
    const SESSION_TASK_DISCOVERY_MS = 2000;
    const SESSION_TASK_DISCOVERY_TTL_MS = 90000;
    let tasksSidebarRightRef = null;

    function isActiveSessionTaskStatus(status) {
      return ACTIVE_SESSION_TASK_STATUSES.has(status);
    }

    function panelTaskStatusLabel(status) {
      return PANEL_TASK_STATUS_LABELS[status] ?? TASK_STATUS_LABELS[status] ?? '状态未知';
    }

    function sessionTaskStatusRank(status) {
      switch (status) {
        case 'accepted': return 0;
        case 'queued':
        case 'pending_delivery':
        case 'unknown': return 1;
        case 'running':
        case 'cancelling': return 2;
        case 'waiting_user': return 3;
        case 'completed':
        case 'succeeded':
        case 'failed':
        case 'cancelled':
        case 'not_found': return 4;
        default: return 0;
      }
    }

    function parseTaskTimestampMs(value) {
      if (typeof value !== 'string' || !value.trim()) return null;
      const ms = Date.parse(value);
      return Number.isFinite(ms) ? ms : null;
    }

    function shortTaskLabel(id) {
      if (typeof id !== 'string' || !id.trim()) return '待确认';
      const clean = id.trim();
      return clean.length > 14 ? `${clean.slice(0, 4)}…${clean.slice(-6)}` : clean;
    }

    function formatSessionTaskDuration(ms) {
      const totalSec = Math.max(0, Math.floor(ms / 1000));
      if (totalSec < 60) return `${totalSec} 秒`;
      const totalMin = Math.floor(totalSec / 60);
      const sec = totalSec % 60;
      if (totalMin < 60) return sec ? `${totalMin} 分 ${sec} 秒` : `${totalMin} 分`;
      const hour = Math.floor(totalMin / 60);
      const min = totalMin % 60;
      return min ? `${hour} 时 ${min} 分` : `${hour} 时`;
    }

    function scheduleTaskInterval(fn, ms) {
      const api = (typeof globalThis !== 'undefined' && typeof globalThis.setInterval === 'function')
        ? globalThis
        : (typeof window !== 'undefined' && typeof window.setInterval === 'function' ? window : null);
      return api ? api.setInterval(fn, ms) : null;
    }

    function clearTaskInterval(timer) {
      if (timer === null || timer === undefined) return;
      const api = (typeof globalThis !== 'undefined' && typeof globalThis.clearInterval === 'function')
        ? globalThis
        : (typeof window !== 'undefined' && typeof window.clearInterval === 'function' ? window : null);
      if (api) api.clearInterval(timer);
    }

    function evictSessionTaskStateIfNeeded(currentSessionId) {
      while (sessionTaskStates.size >= MAX_SESSION_TASK_STATES) {
        let victimKey = null;
        for (const [key, item] of sessionTaskStates.entries()) {
          if (key === currentSessionId) continue;
          if (item.listeners.size === 0) { victimKey = key; break; }
          if (victimKey === null) victimKey = key;
        }
        if (victimKey === null) break;
        const victim = sessionTaskStates.get(victimKey);
        if (victim) {
          clearTaskInterval(victim.timer);
          clearTaskInterval(victim.discoveryTimer);
          victim.timer = null;
          victim.discoveryTimer = null;
          victim.listeners.clear();
        }
        sessionTaskStates.delete(victimKey);
      }
    }

    function getSessionTaskState(sessionId) {
      const sid = normalizeCardId(sessionId);
      if (!sid) return null;
      let state = sessionTaskStates.get(sid);
      if (!state) {
        evictSessionTaskStateIfNeeded(sid);
        state = {
          sessionId: sid,
          tasks: new Map(),
          listeners: new Set(),
          loaded: false,
          loading: false,
          polling: false,
          error: null,
          timer: null,
          discoveryTimer: null,
          discoveryUntil: 0,
          scopeRevision: taskScopeRevision,
          autoOpenedTaskIds: new Set(),
          loadPromise: null,
        };
        sessionTaskStates.set(sid, state);
      }
      if (state.scopeRevision !== taskScopeRevision) {
        clearTaskInterval(state.timer);
        clearTaskInterval(state.discoveryTimer);
        state.timer = null;
        state.discoveryTimer = null;
        state.discoveryUntil = 0;
        state.tasks.clear();
        state.autoOpenedTaskIds.clear();
        state.loaded = false;
        state.loading = false;
        state.polling = false;
        state.error = null;
        state.scopeRevision = taskScopeRevision;
      }
      return state;
    }

    function notifySessionTaskState(state) {
      for (const listener of state.listeners) {
        try { listener(); } catch { /* observer isolation */ }
      }
    }

    function scheduleSessionTaskPolling(state) {
      if (!state || state.scopeRevision !== taskScopeRevision || sessionTaskStates.get(state.sessionId) !== state) return;
      const hasActive = Array.from(state.tasks.values()).some((task) => isActiveSessionTaskStatus(task.status));
      if (!hasActive) {
        if (state.timer !== null) {
          clearTaskInterval(state.timer);
          state.timer = null;
        }
        return;
      }
      if (state.timer !== null) return;
      state.timer = scheduleTaskInterval(() => {
        if (state.scopeRevision !== taskScopeRevision || sessionTaskStates.get(state.sessionId) !== state) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        void pollSessionTasks(state.sessionId, { all: false });
      }, SESSION_TASKS_POLL_MS);
    }

    function mergeSessionTask(state, raw, { source = 'tool', autoOpen = false, silent = false } = {}) {
      if (!state || !raw || typeof raw !== 'object') return null;
      const rawTaskId = normalizeCardId(raw.taskId);
      const rawRequestId = normalizeCardId(raw.requestId);
      if (!rawTaskId && !rawRequestId) return null;
      let key = rawTaskId || `request:${rawRequestId}`;
      let existing = state.tasks.get(key) ?? null;
      if (!existing && rawTaskId) {
        for (const [oldKey, item] of state.tasks.entries()) {
          if (item.taskId === rawTaskId || (rawRequestId && item.requestId === rawRequestId)) {
            existing = item;
            key = oldKey === key ? oldKey : key;
            if (oldKey !== key) state.tasks.delete(oldKey);
            break;
          }
        }
      }
      const incomingStatus = typeof raw.status === 'string' && raw.status.trim()
        ? raw.status.trim().toLowerCase()
        : null;
      const incomingGeneration = Number.isInteger(raw.runGeneration) && raw.runGeneration >= 0 ? raw.runGeneration : null;
      if (existing && incomingGeneration !== null && Number.isInteger(existing.runGeneration)
        && incomingGeneration < existing.runGeneration) return existing;
      const generationChanged = Boolean(existing && incomingGeneration !== null
        && Number.isInteger(existing.runGeneration) && incomingGeneration !== existing.runGeneration);
      const existingUpdatedMs = parseTaskTimestampMs(existing?.updatedAt);
      const incomingUpdatedMs = parseTaskTimestampMs(raw.updatedAt);
      // 会话任务索引与重放的工具结果只是快照，不能让旧的 accepted/queued 覆盖已经前进的
      // running/completed/failed；但新代次（追问）或更新过的服务端索引必须覆盖旧终态并恢复轮询。
      const sameGeneration = !existing || incomingGeneration === null || !Number.isInteger(existing.runGeneration)
        || incomingGeneration === existing.runGeneration;
      const serverStatusAdvanced = source === 'server' && existing && incomingStatus !== null
        && incomingStatus !== existing.status && (generationChanged
          || (existingUpdatedMs !== null && incomingUpdatedMs !== null && incomingUpdatedMs > existingUpdatedMs));
      const toolStatusAdvanced = source === 'tool' && existing && generationChanged;
      const keepExistingStatus = source !== 'poll' && existing && incomingStatus !== null
        && !serverStatusAdvanced && !toolStatusAdvanced && sameGeneration
        && sessionTaskStatusRank(incomingStatus) <= sessionTaskStatusRank(existing.status);
      const status = keepExistingStatus
        ? existing.status
        : (incomingStatus ?? existing?.status ?? 'unknown');
      const active = isActiveSessionTaskStatus(status);
      const prevActive = Boolean(existing && isActiveSessionTaskStatus(existing.status));
      const nowMs = Date.now();
      let startedAtMs = existing?.startedAtMs ?? null;
      if (!existing || generationChanged) {
        if (source === 'server') {
          startedAtMs = parseTaskTimestampMs(raw.updatedAt) ?? parseTaskTimestampMs(raw.createdAt) ?? nowMs;
        } else if (source === 'tool' && !existing) {
          startedAtMs = parseTaskTimestampMs(raw.acceptedAt) ?? parseTaskTimestampMs(raw.createdAt) ?? nowMs;
        } else {
          startedAtMs = nowMs;
        }
      }
      let completedAtMs = existing?.completedAtMs ?? null;
      if (active) {
        completedAtMs = null;
      } else if (!existing) {
        completedAtMs = source === 'server' ? null : nowMs;
      } else if (prevActive && !active) {
        completedAtMs = existing.completedAtMs ?? nowMs;
      }
      const generationClearedSummary = generationChanged && typeof raw.summary !== 'string';
      const summary = typeof raw.summary === 'string' && raw.summary.trim()
        ? raw.summary.trim().slice(0, 500)
        : (generationClearedSummary ? null : existing?.summary ?? null);
      const cancelRequested = raw.cancelRequested === true || existing?.cancelRequested === true
        || status === 'cancelling' || status === 'cancelled';
      const merged = {
        taskId: rawTaskId ?? existing?.taskId ?? null,
        requestId: rawRequestId ?? existing?.requestId ?? null,
        expertId: normalizeCardId(raw.expertId) ?? existing?.expertId ?? null,
        expertName: (typeof (raw.expertName ?? raw.displayName) === 'string' && String(raw.expertName ?? raw.displayName).trim())
          ? String(raw.expertName ?? raw.displayName).trim().slice(0, 200)
          : (existing?.expertName ?? null),
        status,
        runGeneration: incomingGeneration ?? existing?.runGeneration ?? null,
        resultVersion: Number.isInteger(raw.resultVersion) ? raw.resultVersion : existing?.resultVersion ?? null,
        cancelRequested,
        cancelBusy: raw.cancelBusy === true ? true : existing?.cancelBusy === true && raw.cancelBusy !== false,
        cancelError: raw.cancelError === undefined ? existing?.cancelError ?? null : raw.cancelError,
        startedAtMs,
        completedAtMs,
        createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : existing?.createdAt ?? null,
        updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : existing?.updatedAt ?? null,
        summary,
      };
      state.tasks.set(key, merged);
      if (!silent) notifySessionTaskState(state);
      scheduleSessionTaskPolling(state);
      if (active && (!existing || !prevActive || generationChanged) && source !== 'poll') {
        // 终态被追问或首次发现新活动任务时，立即做一次权威状态读取（不等待下一次 3s 定时）。
        void pollSessionTasks(state.sessionId, { all: false });
      }
      const autoOpenKey = `${key}:${merged.runGeneration ?? ''}`;
      if (autoOpen && active && !state.autoOpenedTaskIds.has(autoOpenKey)) {
        state.autoOpenedTaskIds.add(autoOpenKey);
        openExpertTasksTab(state.sessionId);
      }
      return merged;
    }

    function observeToolTask(sessionId, task, { autoOpen = true } = {}) {
      const sid = normalizeCardId(sessionId);
      if (!sid || !task || typeof task !== 'object') return;
      const normalized = {
        taskId: task.taskId,
        requestId: task.requestId,
        expertId: task.expertId,
        expertName: task.expertName ?? task.displayName,
        status: task.status,
        runGeneration: task.runGeneration,
        resultVersion: task.resultVersion,
        cancelRequested: task.cancelRequested,
        acceptedAt: task.acceptedAt,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        summary: task.summary,
      };
      const apply = () => {
        const state = getSessionTaskState(sid);
        if (!state) return;
        const live = isLiveDelegation(sid);
        const existing = (normalized.taskId && state.tasks.get(normalized.taskId))
          || Array.from(state.tasks.values()).find((item) => item.taskId === normalized.taskId
            || (normalized.requestId && item.requestId === normalized.requestId)) || null;
        // 历史工具结果重放只更新已存在于当前面板的任务；新的任务只接受本次页面实时委派观察，
        // 避免刷新/回放旧工具结果时自动弹右侧栏或写回陈旧状态。
        if (!existing && !live) return;
        mergeSessionTask(state, normalized, { source: 'tool', autoOpen: Boolean(autoOpen && live) });
      };
      if (typeof queueMicrotask === 'function') queueMicrotask(apply);
      else Promise.resolve().then(apply);
    }

    function isLiveDelegation(sessionId) {
      const sid = normalizeCardId(sessionId);
      if (!sid) return false;
      const expiry = liveDelegationSessions.get(sid);
      if (!expiry) return false;
      if (expiry <= Date.now()) {
        liveDelegationSessions.delete(sid);
        return false;
      }
      return true;
    }

    function stopSessionTaskDiscovery(state) {
      if (!state) return;
      if (state.discoveryTimer !== null) {
        clearTaskInterval(state.discoveryTimer);
        state.discoveryTimer = null;
      }
      state.discoveryUntil = 0;
    }

    function stopSessionTaskActivityIfUnused(state) {
      if (!state || state.listeners.size > 0) return;
      if (state.timer !== null) {
        clearTaskInterval(state.timer);
        state.timer = null;
      }
      stopSessionTaskDiscovery(state);
    }

    function startSessionTaskDiscovery(state, ttlMs = SESSION_TASK_DISCOVERY_TTL_MS) {
      if (!state || state.listeners.size === 0) return;
      state.discoveryUntil = Math.max(state.discoveryUntil || 0, Date.now() + ttlMs);
      if (state.discoveryTimer !== null) return;
      const tick = () => {
        if (state.scopeRevision !== taskScopeRevision || sessionTaskStates.get(state.sessionId) !== state) {
          stopSessionTaskDiscovery(state);
          return;
        }
        if (Date.now() >= (state.discoveryUntil || 0)) {
          stopSessionTaskDiscovery(state);
          return;
        }
        if (typeof document !== 'undefined' && document.hidden) return;
        void ensureSessionTasks(state.sessionId, { force: true, pollAll: true, autoOpen: true }).then(() => {
          if (Array.from(state.tasks.values()).some((task) => isActiveSessionTaskStatus(task.status))) {
            stopSessionTaskDiscovery(state);
          }
        });
      };
      void tick();
      state.discoveryTimer = scheduleTaskInterval(tick, SESSION_TASK_DISCOVERY_MS);
    }

    function markSessionDelegationActivity(sessionId, { ttlMs = SESSION_TASK_DISCOVERY_TTL_MS } = {}) {
      const sid = normalizeCardId(sessionId);
      if (!sid) return;
      liveDelegationSessions.set(sid, Date.now() + ttlMs);
      while (liveDelegationSessions.size > 64) {
        liveDelegationSessions.delete(liveDelegationSessions.keys().next().value);
      }
      const state = getSessionTaskState(sid);
      if (state) startSessionTaskDiscovery(state, ttlMs);
    }

    function subscribeSessionTasks(sessionId, listener) {
      const state = getSessionTaskState(sessionId);
      if (!state || typeof listener !== 'function') return () => {};
      state.listeners.add(listener);
      return () => {
        state.listeners.delete(listener);
        stopSessionTaskActivityIfUnused(state);
      };
    }

    async function pollSessionTasks(sessionId, { all = false } = {}) {
      const state = getSessionTaskState(sessionId);
      if (!state || state.polling || state.scopeRevision !== taskScopeRevision) return;
      const targets = Array.from(state.tasks.values()).filter((task) => task.taskId
        && (all || isActiveSessionTaskStatus(task.status)));
      if (targets.length === 0) {
        scheduleSessionTaskPolling(state);
        return;
      }
      state.polling = true;
      const queue = targets.slice();
      const worker = async () => {
        for (;;) {
          const task = queue.shift();
          if (!task) return;
          if (state.scopeRevision !== taskScopeRevision || sessionTaskStates.get(state.sessionId) !== state) return;
          try {
            const res = await fetchTaskStatus(task.taskId);
            if (state.scopeRevision !== taskScopeRevision || sessionTaskStates.get(state.sessionId) !== state) return;
            if (res.ok && res.body && typeof res.body === 'object') {
              mergeSessionTask(state, {
                taskId: task.taskId,
                requestId: task.requestId,
                status: res.body.status,
                runId: res.body.runId,
                runGeneration: res.body.runGeneration,
                resultVersion: res.body.resultVersion,
                cancelRequested: res.body.cancelRequested,
                summary: res.body.summary,
                cancelBusy: false,
                cancelError: null,
              }, { source: 'poll', silent: true });
            } else if (res.status === 404 && resultCode(res) === 'EXPERT_TASK_NOT_FOUND') {
              mergeSessionTask(state, { taskId: task.taskId, status: 'not_found', cancelBusy: false, cancelError: null }, { source: 'poll', silent: true });
            } else if (res.status === 401 || res.status === 403) {
              state.error = resultNotice(res);
            }
          } catch { /* transient network failure: next poll/refresh retries */ }
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(4, queue.length) }, () => worker()));
      } finally {
        state.polling = false;
        notifySessionTaskState(state);
        scheduleSessionTaskPolling(state);
      }
    }

    function ensureSessionTasks(sessionId, { force = false, pollAll = true, autoOpen = false } = {}) {
      const state = getSessionTaskState(sessionId);
      if (!state) return Promise.resolve();
      if (state.loading) return state.loadPromise ?? Promise.resolve();
      if (state.loaded && !force) {
        scheduleSessionTaskPolling(state);
        return Promise.resolve();
      }
      state.loading = true;
      state.error = null;
      const scopeAtStart = state.scopeRevision;
      const promise = (async () => {
        try {
          const res = await requestJson('GET', `/session-tasks?sessionId=${encodeURIComponent(state.sessionId)}`);
          if (state.scopeRevision !== scopeAtStart || sessionTaskStates.get(state.sessionId) !== state) return;
          if (res.ok && res.body && Array.isArray(res.body.items)) {
            for (const item of res.body.items) {
              mergeSessionTask(state, item, { source: 'server', autoOpen, silent: true });
            }
            state.loaded = true;
            state.error = null;
            notifySessionTaskState(state);
            // Server 索引只保存最小元数据，首个权威状态仍通过现有任务状态路由读取。
            if (pollAll) void pollSessionTasks(state.sessionId, { all: true });
            else scheduleSessionTaskPolling(state);
          } else if (res.status === 404 || res.status === 405) {
            // 旧宿主没有会话任务路由时保持静默，面板仍可显示本次会话通过工具结果记录的任务。
            state.loaded = true;
            state.error = null;
          } else {
            state.error = resultNotice(res);
          }
        } catch {
          if (state.scopeRevision === scopeAtStart) state.error = ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE;
        } finally {
          if (state.scopeRevision === scopeAtStart && sessionTaskStates.get(state.sessionId) === state) {
            state.loading = false;
            state.loadPromise = null;
            notifySessionTaskState(state);
            scheduleSessionTaskPolling(state);
          }
        }
      })();
      state.loadPromise = promise;
      return promise;
    }

    function refreshSessionTasks(sessionId) {
      return ensureSessionTasks(sessionId, { force: true });
    }

    async function cancelSessionTask(sessionId, taskId) {
      const state = getSessionTaskState(sessionId);
      const task = state ? Array.from(state.tasks.values()).find((item) => item.taskId === taskId) : null;
      if (!state || !task || !task.taskId || task.cancelBusy) return;
      const prevStatus = task.status;
      mergeSessionTask(state, { taskId, status: 'cancelling', cancelRequested: true, cancelBusy: true, cancelError: null }, { source: 'poll' });
      try {
        const res = await postTaskCancel(taskId);
        if (state.scopeRevision !== taskScopeRevision || sessionTaskStates.get(state.sessionId) !== state) return;
        if (res.ok && res.body && typeof res.body === 'object') {
          mergeSessionTask(state, {
            taskId,
            status: res.body.status ?? 'cancelling',
            runGeneration: res.body.runGeneration,
            resultVersion: res.body.resultVersion,
            cancelRequested: res.body.cancelRequested ?? true,
            cancelBusy: false,
            cancelError: null,
          }, { source: 'poll' });
        } else {
          mergeSessionTask(state, {
            taskId,
            status: prevStatus,
            cancelRequested: false,
            cancelBusy: false,
            cancelError: resultNotice(res),
          }, { source: 'poll' });
        }
      } catch {
        if (state.scopeRevision === taskScopeRevision && sessionTaskStates.get(state.sessionId) === state) {
          mergeSessionTask(state, {
            taskId,
            status: prevStatus,
            cancelRequested: false,
            cancelBusy: false,
            cancelError: ERROR_NOTICE.EXPERT_REQUEST_FAILED,
          }, { source: 'poll' });
        }
      }
    }

    function openExpertTasksTab(sessionId) {
      const ref = tasksSidebarRightRef;
      if (!ref || typeof ref.openTab !== 'function') return false;
      const sid = normalizeCardId(sessionId);
      try {
        const mounted = typeof ref.mounted?.getSnapshot === 'function' ? ref.mounted.getSnapshot() : null;
        if (sid && mounted && mounted !== sid) return false;
        const expanded = typeof ref.isExpanded === 'function' ? ref.isExpanded() !== false : true;
        const active = typeof ref.active === 'function' ? ref.active() : null;
        if (expanded && active && active.kind === TASKS_TAB_KIND) return true;
        ref.openTab(TASKS_TAB_KIND);
        return true;
      } catch {
        return false;
      }
    }

    function disposeSessionTaskStore() {
      for (const state of sessionTaskStates.values()) {
        clearTaskInterval(state.timer);
        clearTaskInterval(state.discoveryTimer);
        state.timer = null;
        state.discoveryTimer = null;
        state.listeners.clear();
      }
      sessionTaskStates.clear();
      liveDelegationSessions.clear();
    }

    taskScopeChangedListeners.add(() => {
      liveDelegationSessions.clear();
      for (const state of sessionTaskStates.values()) {
        clearTaskInterval(state.timer);
        clearTaskInterval(state.discoveryTimer);
        state.timer = null;
        state.discoveryTimer = null;
        state.discoveryUntil = 0;
        state.tasks.clear();
        state.loaded = false;
        state.loading = false;
        state.polling = false;
        state.error = null;
        state.autoOpenedTaskIds.clear();
        state.scopeRevision = taskScopeRevision;
        notifySessionTaskState(state);
        if (state.listeners.size > 0) {
          void ensureSessionTasks(state.sessionId);
        }
      }
    });

    function useSessionTaskState(sessionId) {
      const sid = normalizeCardId(sessionId);
      const [, setVersion] = React.useState(0);
      React.useEffect(() => {
        if (!sid) return undefined;
        const state = getSessionTaskState(sid);
        if (!state) return undefined;
        const bump = () => setVersion((value) => value + 1);
        state.listeners.add(bump);
        void ensureSessionTasks(sid);
        return () => {
          state.listeners.delete(bump);
          stopSessionTaskActivityIfUnused(state);
        };
      }, [sid]);
      const state = sid ? getSessionTaskState(sid) : null;
      return { sessionId: sid, state };
    }

    function ExpertTasksPaneTitle() {
      return h('span', { 'data-testid': 'fexp-tasks-tab-title' }, '专家任务');
    }

    function ExpertTasksPanel(props = {}) {
      ensureForgeExpertsStyles();
      const sessionId = normalizeCardId(typeof props.useSession === 'function'
        ? props.useSession((snapshot) => snapshot.sessionId)
        : props.sessionId);
      const { state } = useSessionTaskState(sessionId);
      const tasks = state ? Array.from(state.tasks.values()).sort((left, right) =>
        (right.startedAtMs ?? parseTaskTimestampMs(right.createdAt) ?? 0)
        - (left.startedAtMs ?? parseTaskTimestampMs(left.createdAt) ?? 0)) : [];
      const activeCount = tasks.filter((task) => isActiveSessionTaskStatus(task.status)).length;
      const [, setTick] = React.useState(0);
      React.useEffect(() => {
        if (!activeCount) return undefined;
        const timer = scheduleTaskInterval(() => setTick((value) => value + 1), 1000);
        return () => { clearTaskInterval(timer); };
      }, [activeCount, sessionId]);
      const nowMs = Date.now();
      const header = h('div', { className: 'fexp-tasks-header' },
        h('strong', null, '专家任务'),
        h('span', { className: 'fexp-tasks-count', 'data-testid': 'fexp-tasks-count' },
          tasks.length === 0 ? '0 个任务' : `${tasks.length} 个任务${activeCount ? ` · ${activeCount} 进行中` : ''}`),
        h('button', {
          type: 'button',
          className: 'fexp-btn fexp-btn-compact fexp-tasks-refresh',
          'data-testid': 'fexp-tasks-refresh',
          disabled: Boolean(state?.loading),
          onClick: () => { void refreshSessionTasks(sessionId); },
        }, state?.loading ? '刷新中…' : '刷新'),
      );
      if (!sessionId) return null;
      let body;
      if (!tasks.length) {
        if (state?.loading) {
          body = h('div', { className: 'fexp-tasks-empty', 'data-testid': 'fexp-tasks-loading' }, '正在加载专家任务…');
        } else {
          body = h('div', { className: 'fexp-tasks-empty', 'data-testid': 'fexp-tasks-empty' },
            '当前会话暂无专家任务',
            h('div', { style: { marginTop: '4px', fontSize: '11.5px', opacity: 0.8 } }, '在对话中 @ 专家发起任务后，会显示在这里。'));
        }
      } else {
        body = h('div', { className: 'fexp-tasks-list', role: 'list' },
          ...tasks.map((task) => {
            const status = task.status;
            const active = isActiveSessionTaskStatus(status);
            const elapsedMs = active && task.startedAtMs !== null
              ? Math.max(0, nowMs - task.startedAtMs)
              : (task.completedAtMs !== null && task.startedAtMs !== null
                ? Math.max(0, task.completedAtMs - task.startedAtMs) : null);
            const expertLabel = task.expertName
              || (task.expertId ? `专家 ${shortTaskLabel(task.expertId)}` : '专家任务');
            const mark = active ? '' : (['completed', 'succeeded'].includes(status) ? '✓' : ['cancelled', 'cancelling'].includes(status) ? '–' : '!');
            const failureNotice = task.cancelError
              || (status === 'failed' ? '任务执行失败，请回到对话查看详情或重新发起。' : null)
              || (status === 'not_found' ? '任务不可访问或当前账号已失去查看权限。' : null);
            return h('div', {
              key: task.taskId || task.requestId,
              className: 'fexp-tasks-item',
              role: 'listitem',
              'data-testid': 'fexp-tasks-item',
              'data-task-id': task.taskId ?? '',
              'data-task-status': status,
            },
              h('div', { className: 'fexp-tasks-item-head' },
                h('span', { className: 'fexp-tasks-item-mark', 'aria-hidden': true, 'data-active': active ? '' : undefined }, mark),
                h('span', { className: 'fexp-tasks-item-name', 'data-testid': 'fexp-tasks-item-expert', title: expertLabel }, expertLabel),
                h('span', { className: 'fexp-tasks-item-status', 'aria-live': 'polite', 'data-testid': 'fexp-tasks-item-status' }, panelTaskStatusLabel(status)),
                h('span', { className: 'fexp-tasks-item-elapsed', 'data-testid': 'fexp-tasks-item-elapsed' },
                  elapsedMs !== null ? formatSessionTaskDuration(elapsedMs) : (active ? '计时中' : '')),
              ),
              h('div', { className: 'fexp-tasks-item-meta' },
                h('span', { title: task.taskId ?? '' }, `任务 ${shortTaskLabel(task.taskId)}`),
                task.runGeneration !== null ? h('span', null, `g${task.runGeneration}`) : null,
                task.requestId ? h('span', { title: task.requestId }, `请求 ${shortTaskLabel(task.requestId)}`) : null,
              ),
              task.summary ? h('div', { className: 'fexp-tasks-item-summary' }, task.summary) : null,
              failureNotice ? h('div', { className: 'fexp-tasks-notice', role: 'status' }, failureNotice) : null,
              active ? h('div', { className: 'fexp-tasks-item-actions' },
                h('button', {
                  type: 'button',
                  className: 'fexp-btn fexp-btn-compact',
                  'data-testid': 'fexp-tasks-cancel',
                  disabled: Boolean(task.cancelBusy || task.cancelRequested),
                  onClick: () => { void cancelSessionTask(sessionId, task.taskId); },
                }, task.cancelBusy ? '取消中…' : task.cancelRequested ? '已请求取消' : '取消任务'),
              ) : null,
            );
          }),
        );
      }
      const errorNotice = state?.error && tasks.length === 0
        ? h('div', { className: 'fexp-tasks-notice', role: 'status', 'data-testid': 'fexp-tasks-error' }, state.error)
        : null;
      return h('div', { className: 'fexp-tasks-panel', 'data-testid': 'fexp-tasks-panel', 'data-session-id': sessionId },
        header, errorNotice, body);
    }

    function ExpertTasksTrigger(props = {}) {
      const sessionId = normalizeCardId(typeof props.useSession === 'function'
        ? props.useSession((snapshot) => snapshot.sessionId)
        : props.sessionId);
      const { state } = useSessionTaskState(sessionId);
      const tasks = state ? Array.from(state.tasks.values()) : [];
      if (!sessionId || !state || tasks.length === 0) return null;
      const activeCount = tasks.filter((task) => isActiveSessionTaskStatus(task.status)).length;
      return h('button', {
        type: 'button',
        className: 'fexp-btn fexp-btn-compact',
        'data-testid': 'fexp-tasks-trigger',
        title: '打开当前会话的专家任务面板',
        onClick: () => { openExpertTasksTab(sessionId); },
      }, '专家任务', h('span', { className: 'fexp-tasks-trigger-badge' }, String(activeCount || tasks.length)));
    }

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

    // A remount can replay the original receipt after a newer poll or SSE update.
    // Keep only phase metadata, scoped to one request and one execution generation.
    const recentTaskPhases = new Map();
    taskScopeChangedListeners.add(() => recentTaskPhases.clear());
    function visibleTaskPhase(task) {
      const id = normalizeCardId(task?.requestId);
      const previous = id && recentTaskPhases.get(id);
      if (!previous || advancesTaskGeneration(previous, task)) return task;
      const earlyReceipt = task.status === 'accepted' || task.status === 'queued';
      const terminal = ['completed', 'succeeded', 'failed', 'cancelled'].includes(previous.status);
      if (earlyReceipt || (terminal && ['running', 'cancelling'].includes(task.status))) {
        return { ...task, status: previous.status };
      }
      return task;
    }

    function ExpertTaskStatusCard(props = {}) {
      const initial = props.initialTask ?? props.task ?? null;
      const [task, setTask] = React.useState(visibleTaskPhase(initial));
      const initialRef = React.useRef(initial);
      const [rawExpanded, setRawExpanded] = React.useState(false);
      const [followupText, setFollowupText] = React.useState('');
      const [busy, setBusy] = React.useState(false);
      const [notice, setNotice] = React.useState(null);
      const pendingFollowupRef = React.useRef(null);
      const taskRef = React.useRef(task);
      const operationRef = React.useRef(null);
      const reconcileVersionRef = React.useRef(0);
      const resultAccessDeniedRef = React.useRef(false);
      const resultAccessRevisionRef = React.useRef(0);
      const scopeInvalidatedRef = React.useRef(false);
      const switchedTask = initial !== initialRef.current
        && !sameCardTask(initialRef.current, initial)
        && !sameCardTask(taskRef.current, initial);
      const displayedTask = visibleTaskPhase(switchedTask ? initial : task);
      const model = deriveTaskCardModel(displayedTask);
      React.useEffect(() => {
        const id = normalizeCardId(displayedTask?.requestId);
        if (!id || scopeInvalidatedRef.current) return;
        if (['queued', 'running', 'cancelling', 'completed', 'succeeded', 'cancelled', 'failed', 'waiting_user'].includes(displayedTask.status)) {
          recentTaskPhases.set(id, { status: displayedTask.status, runGeneration: displayedTask.runGeneration });
          if (recentTaskPhases.size > 256) recentTaskPhases.delete(recentTaskPhases.keys().next().value);
        } else if (displayedTask.status === 'not_found' || displayedTask.status === 'accepted') {
          recentTaskPhases.delete(id);
        }
      }, [displayedTask?.requestId, displayedTask?.status, displayedTask?.runGeneration]);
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

      const syncPendingNotice = '暂时无法获取最新进度，请稍后刷新。';
      const handleRefresh = async () => {
        if (!model.canRefresh) return;
        const operation = beginOperation();
        if (!operation) return;
        const targetTaskId = model.taskId;
        try {
          const statusRes = await fetchTaskStatus(targetTaskId);
          if (!isCurrentOperation(operation) || clearDeniedResult(statusRes)) return;
          if (!statusRes.ok) {
            const reason = resultNotice(statusRes);
            setNotice(reason === ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE ? syncPendingNotice : reason);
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
          if (isCurrentOperation(operation)) setNotice(syncPendingNotice);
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

      const active = ['accepted', 'queued', 'running', 'cancelling'].includes(model.status);
      const completed = ['completed', 'succeeded'].includes(model.status);
      const refreshRef = React.useRef(handleRefresh);
      React.useEffect(() => { refreshRef.current = handleRefresh; });
      React.useEffect(() => {
        if (!active || !model.canRefresh || !model.taskId || typeof window === 'undefined' || typeof window.setInterval !== 'function') return;
        const timer = window.setInterval(() => {
          if (!document.hidden && !scopeInvalidatedRef.current && !operationRef.current) void refreshRef.current();
        }, 6000);
        return () => window.clearInterval(timer);
      }, [active, model.canRefresh, model.taskId, model.runGeneration]);
      if (scopeInvalidatedRef.current) return null;
      const syncPending = active && !switchedTask && notice === syncPendingNotice;
      const shortStatus = { accepted: '已受理', queued: '排队中', running: '正在处理', cancelling: '正在取消',
        unknown: '待确认', pending_delivery: '待确认', waiting_user: '需要补充信息' }[model.status] ?? model.statusLabel;
      return h('div', {
        className: 'fexp-task-card',
        'data-testid': 'fexp-task-card',
        'data-task-status': model.status,
      },
        h('details', { key: [model.taskId, model.runGeneration, completed, model.showFollowupInput, model.canReconcile].join('/'),
          open: (model.showFollowupInput || model.canReconcile || model.status === 'failed' || showRetainedDraft) || undefined },
        h('summary', { className: 'fexp-task-card-header', title: '查看任务详情' },
          h('span', { className: 'fexp-task-mark', 'aria-hidden': true, 'data-active': active ? '' : undefined },
            active ? '' : completed ? '✓' : model.status === 'cancelled' ? '–' : '!'),
          h('strong', null, model.expertName === '专家智能体' ? '专家任务' : model.expertName),
          h('span', { className: 'fexp-task-status-badge', 'aria-live': 'polite', 'data-testid': 'fexp-task-status-badge' }, syncPending ? '状态待同步' : shortStatus),
        ),
        h('div', { className: 'fexp-task-detail' },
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
        model.summary ? h('div', { className: 'fexp-task-summary', 'data-testid': 'fexp-task-summary' }, model.summary) : null,
        model.waitingNotice ? h('div', { className: 'fexp-task-callout', role: 'status', 'data-testid': 'fexp-task-waiting-notice' }, model.waitingNotice) : null,
        model.cancellationNotice ? h('div', { className: 'fexp-task-callout', role: 'status', 'data-testid': 'fexp-task-cancel-notice' }, model.cancellationNotice) : null,
        !switchedTask && notice ? h('div', { className: 'fexp-task-callout', role: 'status', 'data-testid': 'fexp-task-notice' }, notice) : null,
        model.result !== null ? h('div', { className: 'fexp-task-result', 'data-testid': 'fexp-task-result' }, typeof model.result === 'string' ? model.result : JSON.stringify(model.result)) : null,
        model.sources.length > 0 ? h('ul', { className: 'fexp-task-list', 'data-testid': 'fexp-task-sources' },
          ...model.sources.map((src, idx) => h('li', { key: src?.id ?? idx }, src?.title ?? src?.uri ?? '已授权来源')),
        ) : null,
        model.artifacts.length > 0 ? h('ul', { className: 'fexp-task-list', 'data-testid': 'fexp-task-artifacts' },
          ...model.artifacts.map((art, idx) => h('li', { key: art?.id ?? idx },
            art.downloadable && model.taskId && art.id
              ? h('a', { href: `${API_BASE}/tasks/${encodeURIComponent(model.taskId)}/attachments/${encodeURIComponent(art.id)}`, download: '' }, `下载 ${art.label || '附件'}`)
              : art?.label ?? art?.name ?? art?.id ?? '产物')),
        ) : null,
        model.rawResult ? h('div', { className: 'fexp-raw-drawer', 'data-testid': 'fexp-raw-drawer' },
          h('button', {
            type: 'button',
            className: 'fexp-btn fexp-btn-compact',
            'data-testid': 'fexp-raw-toggle',
            'aria-expanded': showRaw,
            onClick: () => setRawExpanded((prev) => !prev),
          }, showRaw ? '收起专家原文' : '展开专家原文'),
          showRaw ? h('pre', { 'data-testid': 'fexp-raw-content' }, model.rawResult) : null,
        ) : null,
        model.showFollowupInput || showRetainedDraft ? h('div', { className: 'fexp-followup-box', 'data-testid': 'fexp-followup-box' },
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
            ? h('button', { type: 'button', className: 'fexp-btn fexp-btn-primary fexp-btn-compact', disabled: busy, 'data-testid': 'fexp-followup-btn', onClick: handleFollowup }, '发送追问')
            : null,
        ) : null,
        h('div', { className: 'fexp-task-card-actions' },
          model.canReconcile ? h('button', { type: 'button', className: 'fexp-btn fexp-btn-primary fexp-btn-compact', disabled: busy, 'data-testid': 'fexp-task-reconcile', onClick: handleReconcile }, '按原请求号对账') : null,
          model.canRefresh ? h('button', { type: 'button', className: 'fexp-btn fexp-btn-compact', disabled: busy, 'data-testid': 'fexp-task-refresh', onClick: handleRefresh }, '刷新状态') : null,
          model.canCancel && !syncPending ? h('button', { type: 'button', className: 'fexp-btn fexp-btn-compact', disabled: busy, 'data-testid': 'fexp-task-cancel', onClick: handleCancel }, '请求取消') : null,
        ),
        )),
      );
    }

    function mergeCatalogItems(existing, incoming) {
      const seen = new Set();
      const merged = [];
      for (const item of [...existing, ...incoming]) {
        if (!item?.expertId || seen.has(item.expertId)) continue;
        seen.add(item.expertId);
        merged.push(item);
      }
      return merged;
    }

    function ExpertsManagementPanel(props = {}) {
      const dispatchEnabled = props?.dispatchEnabled === true;
      const [view, setView] = React.useState('callable');
      const [statusFilter, setStatusFilter] = React.useState('all');
      const [query, setQuery] = React.useState('');
      const [state, setState] = React.useState({
        phase: 'loading',
        refreshing: false,
        items: [],
        completeness: 'unknown',
        scopeEpoch: 0,
        viewVersion: 0,
        nextCursor: null,
        hasMore: false,
        loadingMore: false,
        notice: null,
        noticeTone: 'warn',
        savingIds: {},
      });
      const requestSeq = React.useRef(0);

      React.useEffect(() => {
        ensureForgeExpertsStyles();
      }, []);

      const load = React.useCallback(async (nextView = view, nextQuery = query, { cursor = null, append = false, preserveNotice = false } = {}) => {
        const seq = ++requestSeq.current;
        setState((prev) => ({
          ...prev,
          phase: (append || prev.items.length > 0) ? 'ready' : 'loading',
          refreshing: !append,
          loadingMore: append,
          notice: (append || preserveNotice) ? prev.notice : null,
        }));
        try {
          const result = await fetchCatalog({ view: nextView, query: nextQuery, cursor });
          if (seq !== requestSeq.current) return;
          if (!result.ok) {
            setState((prev) => ({
              ...prev,
              phase: append && prev.items.length > 0 ? 'ready' : 'error',
              refreshing: false,
              items: append ? prev.items : [],
              loadingMore: false,
              notice: resultNotice(result),
              noticeTone: 'error',
            }));
            return;
          }
          const incoming = Array.isArray(result.body?.items) ? result.body.items : [];
          const nextEpoch = result.body?.scopeEpoch;
          const completeness = result.body?.completeness ?? 'unknown';
          const incompleteNotice = completeness && completeness !== 'complete'
            ? '当前目录覆盖范围不完整，展示结果仅反映已返回部分。'
            : null;
          setState((prev) => {
            const sameScope = !prev.scopeEpoch || !nextEpoch || prev.scopeEpoch === nextEpoch;
            const items = append && sameScope ? mergeCatalogItems(prev.items, incoming) : incoming;
            return {
              ...prev,
              phase: 'ready',
              refreshing: false,
              items,
              completeness,
              scopeEpoch: nextEpoch ?? prev.scopeEpoch,
              viewVersion: result.body?.viewVersion ?? prev.viewVersion,
              nextCursor: typeof result.body?.page?.nextCursor === 'string' ? result.body.page.nextCursor : null,
              hasMore: result.body?.page?.hasMore === true && Boolean(result.body?.page?.nextCursor),
              loadingMore: false,
              notice: incompleteNotice ?? (preserveNotice ? prev.notice : null),
              noticeTone: incompleteNotice ? 'warn' : (preserveNotice ? prev.noticeTone : 'warn'),
            };
          });
        } catch {
          if (seq !== requestSeq.current) return;
          setState((prev) => ({
            ...prev,
            phase: append && prev.items.length > 0 ? 'ready' : 'error',
            refreshing: false,
            loadingMore: false,
            notice: ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE,
            noticeTone: 'error',
          }));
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

      React.useEffect(() => subscribeSharedEventStream((payload) => {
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
            setState((prev) => ({ ...prev, notice: resultNotice(result), noticeTone: 'error' }));
            if (code === 'EXPERT_PREF_SAVE_UNKNOWN') {
              // Same edit token: the Host answers saved / not_executed / pending.
              const settled = await reconcilePreference(item.expertId, pref.editToken).catch(() => null);
              const settlement = settled?.body?.settlement;
              if (settlement === 'saved') {
                setState((prev) => ({ ...prev, notice: '服务端已确认保存，已回读最新状态。', noticeTone: 'success' }));
              } else if (settlement === 'not_executed') {
                setState((prev) => ({ ...prev, notice: '该次保存未执行，已保持上次确认的启用状态。', noticeTone: 'warn' }));
              }
            }
            await load(view, query, { preserveNotice: true });
            return;
          }
          await load(view, query);
        } catch {
          setState((prev) => ({ ...prev, notice: ERROR_NOTICE.EXPERT_PREF_SAVE_UNKNOWN, noticeTone: 'warn' }));
          await reconcilePreference(item.expertId, pref.editToken).catch(() => {});
          await load(view, query, { preserveNotice: true });
        } finally {
          setState((prev) => {
            const next = { ...prev.savingIds };
            delete next[item.expertId];
            return { ...prev, savingIds: next };
          });
        }
      };

      const switchView = (nextView) => {
        if (nextView === view) return;
        setView(nextView);
        setStatusFilter('all');
      };

      const enabledCount = useMemo(
        () => state.items.filter((item) => item?.preference?.enabled === true).length,
        [state.items],
      );
      const visibleItems = useMemo(() => state.items.filter((item) => {
        const row = deriveRowStatus(item);
        if (statusFilter === 'enabled') return row.enabled;
        if (statusFilter === 'accepting') return row.accepting === 'accepting';
        return true;
      }), [state.items, statusFilter]);

      const expertAvatarIcon = h('svg', {
        viewBox: '0 0 20 20',
        width: 18,
        height: 18,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 10, cy: 6.2, r: 2.3 }),
        h('circle', { cx: 5.2, cy: 13.8, r: 2.1 }),
        h('circle', { cx: 14.8, cy: 13.8, r: 2.1 }),
        h('path', { d: 'M8.7 8.1 6.4 11.9M11.3 8.1l2.3 3.8M7.3 13.8h5.4' }),
      );

      const infoIcon = h('svg', {
        className: 'fexp-callout-icon',
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        'aria-hidden': 'true',
      },
        h('circle', { cx: 8, cy: 8, r: 6 }),
        h('path', { d: 'M8 7.2v3.6m0-5.4h.01', strokeLinecap: 'round' }),
      );

      const searchIcon = h('svg', {
        className: 'fexp-search-icon',
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        'aria-hidden': 'true',
      },
        h('circle', { cx: 7, cy: 7, r: 4.5 }),
        h('path', { d: 'm10.5 10.5 3 3', strokeLinecap: 'round' }),
      );

      const refreshIcon = h('svg', {
        viewBox: '0 0 16 16',
        width: 12,
        height: 12,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        className: state.refreshing ? 'fexp-spin' : '',
        'aria-hidden': 'true',
      },
        h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9l1.6-1.6', strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { d: 'M13.5 2.5v4h-4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
      );

      let summaryBadge;
      if (state.phase === 'loading' && state.items.length === 0) {
        summaryBadge = h('span', { className: 'fexp-badge fexp-badge-loading' },
          h('span', { className: 'fexp-badge-dot' }),
          '正在同步…',
        );
      } else if (state.phase === 'error' && state.items.length === 0) {
        summaryBadge = h('span', { className: 'fexp-badge fexp-badge-error' },
          h('span', { className: 'fexp-badge-dot' }),
          '服务不可达',
        );
      } else {
        summaryBadge = h('span', { className: `fexp-badge ${enabledCount > 0 ? 'fexp-badge-accepting' : 'fexp-badge-unavailable'}` },
          h('span', { className: 'fexp-badge-dot' }),
          `已启用 ${enabledCount} / ${state.items.length}${state.hasMore ? '+' : ''}`,
        );
      }

      let listBody;
      if (state.phase === 'loading') {
        listBody = h('div', { className: 'fexp-state-box', 'data-testid': 'fexp-loading' },
          h('div', { className: 'fexp-spinner', 'aria-hidden': 'true' }),
          h('span', null, '正在加载专家广场…'),
        );
      } else if (state.items.length === 0) {
        const emptyText = view === 'callable' ? '暂无可用的专家。' : '暂无可见专家。';
        listBody = h('div', { className: 'fexp-state-box', 'data-testid': 'fexp-empty' },
          h('span', null, emptyText),
          query.trim()
            ? h('button', { type: 'button', className: 'fexp-btn fexp-btn-compact', onClick: () => setQuery('') }, '清除搜索条件')
            : (view === 'callable'
              ? h('button', { type: 'button', className: 'fexp-btn fexp-btn-compact', onClick: () => switchView('directory') }, '查看专家广场')
              : null),
        );
      } else if (visibleItems.length === 0) {
        listBody = h('div', { className: 'fexp-state-box', 'data-testid': 'fexp-empty' },
          h('span', null, '当前筛选条件下没有匹配的专家。'),
          h('button', { type: 'button', className: 'fexp-btn fexp-btn-compact', onClick: () => setStatusFilter('all') }, '显示全部专家'),
        );
      } else {
        listBody = h('ul', { className: 'fexp-list' },
          ...visibleItems.map((item) => {
            const row = deriveRowStatus(item);
            const busy = Boolean(state.savingIds[item.expertId]) || row.pending;
            const acceptingClass = row.accepting === 'accepting'
              ? 'fexp-badge-accepting'
              : (row.accepting === 'paused' ? 'fexp-badge-paused' : 'fexp-badge-unavailable');
            const capabilities = Array.isArray(item.summary?.capabilities) ? item.summary.capabilities : [];
            const toolScope = Array.isArray(item.summary?.toolScope) ? item.summary.toolScope : [];
            const hasDetails = capabilities.length > 0 || toolScope.length > 0 || Boolean(item.availability?.reason) || !row.callable;
            const actionNode = row.callable
              ? h('button', {
                type: 'button',
                className: `fexp-btn ${row.enabled ? '' : 'fexp-btn-primary'}`,
                disabled: busy || !item.preference?.editToken,
                onClick: () => toggleExpert(item),
              }, formatActionLabel(busy, row.enabled))
              : h('span', { className: 'fexp-readonly-pill' }, '仅可查看');
            return h('li', {
              key: item.expertId,
              className: `fexp-item${row.enabled ? ' fexp-item-enabled' : ''}`,
              'data-expert-id': item.expertId,
            },
              h('div', { className: 'fexp-item-row' },
                h('div', { className: 'fexp-item-main' },
                  h('div', { className: 'fexp-item-title-line' },
                    h('span', {
                      className: `fexp-item-dot${row.enabled && row.accepting === 'accepting' ? ' fexp-item-dot-enabled' : ''}`,
                      'aria-hidden': 'true',
                    }),
                    h('strong', { className: 'fexp-item-name' }, item.displayName),
                    item.disambiguation ? h('span', { className: 'fexp-tag' }, item.disambiguation) : null,
                    h('span', { className: `fexp-badge ${acceptingClass}` },
                      h('span', { className: 'fexp-badge-dot', 'aria-hidden': 'true' }),
                      row.acceptingLabel,
                    ),
                    row.pending
                      ? h('span', { className: 'fexp-badge fexp-badge-paused' }, '待确认')
                      : (row.enabled ? h('span', { className: 'fexp-badge fexp-badge-enabled' }, '已启用') : null),
                  ),
                  h('div', {
                    className: `fexp-item-summary${item.summary?.disclosureState === 'available' ? '' : ' fexp-item-summary-muted'}`,
                  }, formatSummaryText(item.summary)),
                  capabilities.length > 0
                    ? h('div', { className: 'fexp-item-chips' },
                      ...capabilities.slice(0, 4).map((cap, idx) => h('span', { key: `${item.expertId}-cap-${idx}`, className: 'fexp-tag' }, cap)),
                    )
                    : null,
                  hasDetails
                    ? h('details', { className: 'fexp-details' },
                      h('summary', null,
                        h('svg', {
                          className: 'fexp-details-chevron',
                          viewBox: '0 0 12 12',
                          width: 11,
                          height: 11,
                          fill: 'none',
                          stroke: 'currentColor',
                          strokeWidth: 1.6,
                          strokeLinecap: 'round',
                          strokeLinejoin: 'round',
                          'aria-hidden': 'true',
                        }, h('path', { d: 'M4.5 2.5 8 6l-3.5 3.5' })),
                        '能力与权限详情',
                      ),
                      h('div', { className: 'fexp-details-body' },
                        h('div', { className: 'fexp-details-row' },
                          h('span', { className: 'fexp-details-label' }, '能力范围'),
                          h('span', { className: 'fexp-details-value' }, capabilities.length > 0 ? capabilities.join('、') : '未披露'),
                        ),
                        h('div', { className: 'fexp-details-row' },
                          h('span', { className: 'fexp-details-label' }, '工具权限'),
                          h('span', { className: 'fexp-details-value' }, toolScope.length > 0 ? toolScope.join('、') : '未披露'),
                        ),
                        h('div', { className: 'fexp-details-row' },
                          h('span', { className: 'fexp-details-label' }, '组织授权'),
                          h('span', { className: 'fexp-details-value' }, row.callable ? '当前组织可调用' : '仅可查看（暂无当前组织调用权限）'),
                        ),
                        item.availability?.reason
                          ? h('div', { className: 'fexp-details-row' },
                            h('span', { className: 'fexp-details-label' }, '状态说明'),
                            h('span', { className: 'fexp-details-value' }, item.availability.reason),
                          )
                          : null,
                        h('div', { className: 'fexp-details-row' },
                          h('span', { className: 'fexp-details-label' }, '专家标识'),
                          h('span', { className: 'fexp-details-mono' }, item.expertId),
                        ),
                      ),
                    )
                    : null,
                ),
                h('div', { className: 'fexp-item-actions' }, actionNode),
              ),
            );
          }),
        );
      }

      const noticeToneClass = state.noticeTone === 'error'
        ? ' fexp-notice-error'
        : (state.noticeTone === 'success' ? ' fexp-notice-success' : '');

      return h('div', { className: 'forge-experts-ui', 'data-testid': 'forge-experts-panel' },
        h('div', { className: 'fexp-header' },
          h('div', { className: 'fexp-header-row' },
            h('div', { className: 'fexp-header-copy' },
              h('h2', null, '专家智能体'),
              h('p', { className: 'fexp-header-subtitle' }, '浏览企业授权的云端专家，并管理个人对话中可委派的常用专家列表。'),
            ),
            typeof props.onOpenDirectory === 'function'
              ? h('button', {
                type: 'button',
                className: 'fexp-btn fexp-btn-primary',
                'data-testid': 'fexp-settings-open-directory',
                onClick: () => props.onOpenDirectory(),
              }, '前往专家广场')
              : null,
          ),
        ),
        h('section', { className: 'fexp-surface', 'aria-label': '专家智能体配置' },
          h('div', { className: 'fexp-card-header' },
            h('div', { className: 'fexp-card-title-group' },
              h('div', { className: 'fexp-avatar', 'aria-hidden': 'true' }, expertAvatarIcon),
              h('div', null,
                h('div', { className: 'fexp-card-title' }, view === 'callable' ? '我的专家' : '专家广场'),
                h('div', { className: 'fexp-card-subtitle' }, view === 'callable'
                  ? '显示当前组织内已获准调用的专家，默认全部未启用'
                  : '浏览当前组织内所有可见专家及其授权范围'),
              ),
            ),
            summaryBadge,
          ),
          h('div', {
            className: 'fexp-callout',
            'data-testid': 'fexp-dispatch-notice',
            'data-dispatch-enabled': dispatchEnabled ? 'true' : 'false',
          },
            infoIcon,
            h('span', null, dispatchEnabled
              ? '云端专家委派已开放，可在会话委派选择器或企业授权专家广场中选择已启用的专家；输入框 @ 仅用于文件与上下文引用。'
              : '云端专家委派尚未开放，当前可在目录与设置页提前维护个人常用专家列表。'),
          ),
          h('div', { className: 'fexp-toolbar' },
            h('div', { className: 'fexp-tabs', role: 'group', 'aria-label': '专家视图切换' },
              h('button', {
                type: 'button',
                className: `fexp-tab${view === 'callable' ? ' fexp-tab-active' : ''}`,
                onClick: () => switchView('callable'),
                'aria-pressed': view === 'callable',
              }, '我的专家'),
              h('button', {
                type: 'button',
                className: `fexp-tab${view === 'directory' ? ' fexp-tab-active' : ''}`,
                onClick: () => switchView('directory'),
                'aria-pressed': view === 'directory',
              }, '专家广场'),
            ),
            h('div', { className: 'fexp-search-wrap' },
              searchIcon,
              h('input', {
                type: 'search',
                className: 'fexp-search-input',
                value: query,
                placeholder: '搜索专家名称或职责…',
                'aria-label': '搜索专家',
                onChange: (event) => setQuery(event.target.value),
              }),
              query.trim() !== ''
                ? h('button', {
                  type: 'button',
                  className: 'fexp-search-clear',
                  'aria-label': '清除搜索',
                  title: '清除搜索关键词',
                  onClick: () => setQuery(''),
                }, '×')
                : null,
            ),
            h('div', { className: 'fexp-toolbar-controls' },
              h('div', { className: 'fexp-filter-pills', role: 'group', 'aria-label': '状态筛选' },
                h('button', {
                  type: 'button',
                  className: `fexp-chip${statusFilter === 'all' ? ' fexp-chip-active' : ''}`,
                  'aria-pressed': statusFilter === 'all',
                  onClick: () => setStatusFilter('all'),
                }, '全部'),
                h('button', {
                  type: 'button',
                  className: `fexp-chip${statusFilter === 'enabled' ? ' fexp-chip-active' : ''}`,
                  'aria-pressed': statusFilter === 'enabled',
                  onClick: () => setStatusFilter('enabled'),
                }, '已启用'),
                h('button', {
                  type: 'button',
                  className: `fexp-chip${statusFilter === 'accepting' ? ' fexp-chip-active' : ''}`,
                  'aria-pressed': statusFilter === 'accepting',
                  onClick: () => setStatusFilter('accepting'),
                }, '可接单'),
              ),
              h('button', {
                type: 'button',
                className: 'fexp-btn fexp-btn-compact',
                disabled: state.refreshing || state.loadingMore,
                'aria-label': '刷新专家广场',
                onClick: () => load(view, query),
              }, refreshIcon, '刷新'),
            ),
          ),
          state.notice
            ? h('div', { role: 'status', className: `fexp-notice${noticeToneClass}`, 'data-testid': 'fexp-notice' },
              h('span', { className: 'fexp-notice-content' }, state.notice),
              state.phase === 'error'
                ? h('button', {
                  type: 'button',
                  className: 'fexp-btn fexp-btn-compact',
                  onClick: () => load(view, query),
                }, '重试')
                : null,
            )
            : null,
          listBody,
          state.hasMore && state.nextCursor
            ? h('div', { className: 'fexp-load-more' },
              h('button', {
                type: 'button',
                className: 'fexp-btn fexp-btn-compact',
                disabled: state.loadingMore,
                onClick: () => load(view, query, { cursor: state.nextCursor, append: true }),
              }, state.loadingMore ? '正在加载更多…' : '加载更多专家'),
            )
            : null,
          h('p', { className: 'fexp-footer-hint' }, '新获准的专家默认保持未启用状态；启用与停用仅影响您个人在对话中的可用范围。'),
        ),
      );
    }

    const ForgeExpertsErrorBoundary = typeof React.Component === 'function'
      ? class ForgeExpertsErrorBoundary extends React.Component {
        constructor(props) {
          super(props);
          this.state = { hasError: false };
        }
        static getDerivedStateFromError() {
          return { hasError: true };
        }
        render() {
          if (this.state.hasError) {
            return h('div', { role: 'alert', 'data-testid': 'fexp-error-boundary' }, this.props?.fallbackText ?? '专家组件加载失败，请刷新重试。');
          }
          return this.props?.children ?? null;
        }
      }
      : function ForgeExpertsErrorBoundary(props = {}) { return props.children ?? null; };

    function wrapWithErrorBoundary(Component, fallbackText) {
      if (typeof React.Component !== 'function') return Component;
      return function WrappedSlot(props) {
        return h(ForgeExpertsErrorBoundary, { fallbackText }, h(Component, props));
      };
    }

    let pendingUnboundSummon = null;

    function createDraftBridge(deps = {}) {
      const getLayout = typeof deps.getLayout === 'function' ? deps.getLayout : () => null;
      const getConversation = typeof deps.getConversation === 'function' ? deps.getConversation : () => null;
      const getSessions = typeof deps.getSessions === 'function' ? deps.getSessions : () => null;
      const getBindingContext = typeof deps.getBindingContext === 'function' ? deps.getBindingContext : () => null;
      const resolveInputFace = () => {
        const conv = getConversation();
        if (!conv || !conv.input) return null;
        const ctxBinding = getBindingContext();
        if (typeof conv.input.for === 'function') {
          try { return conv.input.for(ctxBinding) ?? null; } catch { return null; }
        }
        return conv.input;
      };
      const readLiveDraft = (face) => {
        if (!face) return '';
        try {
          if (typeof face.getDraft === 'function') {
            const v = face.getDraft();
            return typeof v === 'string' ? v : '';
          }
          if (typeof face.getValue === 'function') {
            const v = face.getValue();
            return typeof v === 'string' ? v : '';
          }
          if (typeof face.draft === 'string') return face.draft;
          if (typeof face.value === 'string') return face.value;
        } catch { /* best effort */ }
        return '';
      };
      const closeDirectory = () => {
        const layout = getLayout();
        if (layout && typeof layout.selectPanel === 'function') { try { layout.selectPanel(null); } catch { /* best effort */ } }
        deps.onCloseOverlay?.();
      };
      return Object.freeze({
        getCurrentDraft: () => readLiveDraft(resolveInputFace()),
        summonExpert: async ({ expert, currentSessionId = null, currentPickerPhase = null, boundExpertId = null, ensureEnabled = null } = {}) => {
          if (!expert || !expert.expertId) return { ok: false, reason: 'EXPERT_NOT_FOUND' };
          if (typeof ensureEnabled === 'function') {
            const enabledResult = await ensureEnabled(expert);
            if (!enabledResult || enabledResult.ok !== true) return { ok: false, reason: enabledResult?.reason ?? 'EXPERT_ENABLE_FAILED' };
          }
          closeDirectory();
          const normalizedExpert = {
            expertId: expert.expertId,
            displayName: expert.displayName ?? expert.expertId,
            disambiguation: expert.disambiguation ?? null,
            scopeEpoch: expert.scopeEpoch ?? 0,
            viewVersion: expert.viewVersion ?? 0,
          };
          if (deps.onNativeSummon) {
            deps.onNativeSummon(normalizedExpert);
            return { ok: true, expert: normalizedExpert };
          }
          const face = resolveInputFace();
          if (currentPickerPhase === PICKER_STATES.LOCKED_BOUND && boundExpertId && boundExpertId !== expert.expertId) {
            pendingUnboundSummon = normalizedExpert;
            if (typeof deps.onStartNewSession === 'function') deps.onStartNewSession({ reason: 'cross_expert_summon', expert: normalizedExpert });
            else getSessions()?.create?.();
            face?.focus?.();
            return { ok: true, routedToNewSession: true, expert: normalizedExpert };
          }
          if (currentPickerPhase === PICKER_STATES.LOCKED_BOUND && boundExpertId === expert.expertId) {
            face?.focus?.();
            return { ok: true, unchangedBound: true, expert: normalizedExpert };
          }
          const cleanSid = normalizeCardId(currentSessionId);
          const controller = cleanSid ? activePickerControllers.get(cleanSid) : null;
          if (!cleanSid || currentPickerPhase === PICKER_STATES.UNBOUND || !controller || typeof controller.selectExpert !== 'function') {
            pendingUnboundSummon = normalizedExpert;
            deps.onPendingSummon?.(normalizedExpert);
            face?.focus?.();
            return { ok: true, deferredToSession: true, expert: normalizedExpert };
          }
          controller.selectExpert(normalizedExpert);
          face?.focus?.();
          return { ok: true, expert: normalizedExpert };
        },
        applySamplePrompt: ({ prompt, currentDraft } = {}) => {
          const text = typeof prompt === 'string' ? prompt : '';
          if (!text.trim()) return { applied: false, reason: 'EMPTY_SAMPLE' };
          const face = resolveInputFace();
          if (!face || typeof face.setDraft !== 'function') {
            deps.onCopyFallback?.(text);
            return { applied: false, fallbackCopyText: text };
          }
          const existing = typeof currentDraft === 'string' && currentDraft.length > 0
            ? currentDraft
            : readLiveDraft(face);
          if (existing.trim().length > 0) {
            const applyReplace = () => {
              face.setDraft(text);
              face.focus?.();
              return { applied: true, mode: 'replace' };
            };
            const applyAppend = () => {
              face.setDraft(`${existing}\n${text}`);
              face.focus?.();
              return { applied: true, mode: 'append' };
            };
            deps.onOpenConfirmModal?.({ prompt: text, currentDraft: existing, onReplace: applyReplace, onAppend: applyAppend });
            return { applied: false, needsConfirm: true, prompt: text, currentDraft: existing, onReplace: applyReplace, onAppend: applyAppend };
          }
          face.setDraft(text);
          face.focus?.();
          return { applied: true, mode: 'replace' };
        },
        consumePendingSummon: () => {
          const next = pendingUnboundSummon;
          pendingUnboundSummon = null;
          return next;
        },
      });
    }

    function ExpertsDirectoryPanel(props = {}) {
      ensureForgeExpertsStyles();
      const [query, setQuery] = React.useState('');
      const [domain, setDomain] = React.useState('');
      const [statusFilter, setStatusFilter] = React.useState('all');
      const [detailExpertId, setDetailExpertId] = React.useState(null);
      const [pendingConfirm, setPendingConfirm] = React.useState(null);
      const [copyFallbackText, setCopyFallbackText] = React.useState(null);
      const [copyFeedbackState, setCopyFeedbackState] = React.useState('idle');
      const detailBackdropDownRef = React.useRef(false);
      const confirmBackdropDownRef = React.useRef(false);
      const [sampleAppliedNotice, setSampleAppliedNotice] = React.useState(null);
      const [state, setState] = React.useState({
        phase: 'loading',
        refreshing: false,
        items: [],
        domains: [],
        completeness: 'unknown',
        scopeEpoch: 0,
        viewVersion: 0,
        nextCursor: null,
        hasMore: false,
        loadingMore: false,
        notice: null,
        noticeTone: 'warn',
        savingIds: {},
      });
      const requestSeq = React.useRef(0);
      const queryRef = React.useRef(query);
      const domainRef = React.useRef(domain);
      queryRef.current = query;
      domainRef.current = domain;

      const load = React.useCallback(async (nextQuery = query, nextDomain = domain, opts = {}) => {
        const { cursor = null, append = false, preserveNotice = false } = opts;
        const seq = ++requestSeq.current;
        setState((prev) => ({
          ...prev,
          phase: prev.items.length || append ? 'ready' : 'loading',
          refreshing: !append,
          loadingMore: append,
          notice: (append || preserveNotice) ? prev.notice : null,
        }));
        try {
          const result = await fetchCatalog({
            view: 'directory',
            query: nextQuery,
            domain: nextDomain,
            ...(cursor ? { cursor } : {}),
          });
          if (seq !== requestSeq.current) return;
          if (!result.ok) {
            setState((prev) => ({
              ...prev,
              phase: append && prev.items.length ? 'ready' : 'error',
              refreshing: false,
              items: append ? prev.items : [],
              loadingMore: false,
              notice: resultNotice(result),
              noticeTone: 'error',
            }));
            return;
          }
          const incomingItems = Array.isArray(result.body?.items) ? result.body.items : [];
          const incomingDomains = Array.isArray(result.body?.domains) && result.body.domains.length > 0
            ? result.body.domains
            : [...new Set(incomingItems.map((it) => it.domain).filter(Boolean))];
          const pageNextCursor = typeof result.body?.page?.nextCursor === 'string' && result.body.page.nextCursor.trim()
            ? result.body.page.nextCursor
            : null;
          const pageHasMore = Boolean(result.body?.page?.hasMore && pageNextCursor);
          const completeness = result.body?.completeness ?? 'unknown';
          const incompleteNotice = completeness && completeness !== 'complete'
            ? '当前目录覆盖范围不完整，展示结果仅反映已返回部分。'
            : null;
          setState((prev) => {
            const mergedItems = append
              ? [...prev.items, ...incomingItems.filter((it) => !prev.items.some((p) => p.expertId === it.expertId))]
              : incomingItems;
            const mergedDomains = append
              ? [...new Set([...prev.domains, ...incomingDomains])]
              : incomingDomains;
            return {
              ...prev,
              phase: 'ready',
              refreshing: false,
              items: mergedItems,
              domains: mergedDomains,
              completeness,
              scopeEpoch: result.body?.scopeEpoch ?? prev.scopeEpoch,
              nextCursor: pageNextCursor,
              hasMore: pageHasMore,
              loadingMore: false,
              viewVersion: result.body?.viewVersion ?? prev.viewVersion,
              notice: incompleteNotice ?? (preserveNotice ? prev.notice : null),
              noticeTone: incompleteNotice ? 'warn' : (preserveNotice ? prev.noticeTone : 'warn'),
            };
          });
        } catch {
          if (seq !== requestSeq.current) return;
          setState((prev) => ({
            ...prev,
            phase: append && prev.items.length ? 'ready' : 'error',
            refreshing: false,
            loadingMore: false,
            notice: ERROR_NOTICE.EXPERT_DIRECTORY_UNAVAILABLE,
            noticeTone: 'error',
          }));
        }
      }, [query, domain]);

      React.useEffect(() => {
        const timer = setTimeout(() => { load(query, domain); }, query ? 200 : 0);
        return () => clearTimeout(timer);
      }, [query, domain, load]);

      React.useEffect(() => subscribeSharedEventStream((payload) => {
        if (payload.type === 'ready' || payload.type === 'scope-changed' || payload.type === 'catalog-invalidated' || payload.type === 'preference-updated') {
          load(queryRef.current, domainRef.current);
        }
      }), []);

      React.useEffect(() => {
        if (!detailExpertId && !pendingConfirm) return undefined;
        activeNestedModalCount += 1;
        const doc = globalThis?.document;
        const onModalKeyDown = (e) => {
          if (e?.key !== 'Escape') return;
          e.preventDefault?.();
          e.stopPropagation?.();
          if (pendingConfirm) setPendingConfirm(null);
          else if (detailExpertId) setDetailExpertId(null);
        };
        if (doc && typeof doc.addEventListener === 'function') {
          doc.addEventListener('keydown', onModalKeyDown);
        }
        return () => {
          activeNestedModalCount = Math.max(0, activeNestedModalCount - 1);
          if (doc && typeof doc.removeEventListener === 'function') {
            try { doc.removeEventListener('keydown', onModalKeyDown); } catch { /* best effort */ }
          }
        };
      }, [detailExpertId, pendingConfirm]);

      const enableAndConfirm = async (item) => {
        if (!item?.access?.callableInOrg) return { ok: false, reason: 'EXPERT_CALL_FORBIDDEN' };
        if (item.preference?.enabled) return { ok: true };
        if (!item.preference?.editToken) return { ok: false, reason: 'EXPERT_EDIT_TOKEN_INVALID' };
        setState((prev) => ({ ...prev, savingIds: { ...prev.savingIds, [item.expertId]: true } }));
        try {
          const res = await putPreference(item.expertId, { enabled: true, editToken: item.preference.editToken });
          if (!res.ok) {
            setState((prev) => ({ ...prev, notice: resultNotice(res), noticeTone: 'error' }));
            return { ok: false, reason: resultCode(res) };
          }
          setState((prev) => ({
            ...prev,
            viewVersion: res.body?.viewVersion ?? prev.viewVersion,
            items: prev.items.map((it) => it.expertId === item.expertId
              ? { ...it, preference: { ...(it.preference ?? {}), enabled: true, revision: res.body?.revision ?? it.preference?.revision, editToken: res.body?.editToken ?? it.preference?.editToken } }
              : it),
          }));
          return { ok: true };
        } finally {
          setState((prev) => {
            const next = { ...prev.savingIds };
            delete next[item.expertId];
            return { ...prev, savingIds: next };
          });
        }
      };

      const togglePreference = async (item) => {
        if (!item?.access?.callableInOrg || !item?.preference?.editToken || state.savingIds[item.expertId]) return;
        const nextEnabled = !item.preference.enabled;
        setState((prev) => ({ ...prev, savingIds: { ...prev.savingIds, [item.expertId]: true }, notice: null }));
        try {
          const res = await putPreference(item.expertId, { enabled: nextEnabled, editToken: item.preference.editToken });
          if (!res.ok) {
            setState((prev) => ({ ...prev, notice: resultNotice(res), noticeTone: 'error' }));
            return;
          }
          await load(query, domain);
        } finally {
          setState((prev) => {
            const next = { ...prev.savingIds };
            delete next[item.expertId];
            return { ...prev, savingIds: next };
          });
        }
      };

      const enabledCount = state.items.filter((item) => item.preference?.enabled === true).length;
      const filteredItems = state.items.filter((item) => {
        if (statusFilter === 'enabled') return item.preference?.enabled === true;
        return true;
      });
      const detailItem = detailExpertId ? state.items.find((it) => it.expertId === detailExpertId) ?? null : null;
      const bridge = props.draftBridge ?? createDraftBridge();
      const hasActiveFilters = Boolean(query.trim() || domain || statusFilter !== 'all');

      const handleSummon = async (item) => {
        setDetailExpertId(null);
        await bridge.summonExpert({
          expert: { ...item, scopeEpoch: state.scopeEpoch, viewVersion: state.viewVersion },
          currentSessionId: props.currentSessionId ?? null,
          currentPickerPhase: props.currentPickerPhase ?? null,
          boundExpertId: props.boundExpertId ?? null,
          ensureEnabled: enableAndConfirm,
        });
      };

      const handleApplySample = (prompt) => {
        setCopyFallbackText(null);
        setCopyFeedbackState('idle');
        setSampleAppliedNotice(null);
        const explicitDraft = typeof props.getCurrentDraft === 'function'
          ? props.getCurrentDraft()
          : (typeof props.currentDraft === 'string' ? props.currentDraft : '');
        const currentDraft = explicitDraft || (typeof bridge.getCurrentDraft === 'function' ? bridge.getCurrentDraft() : '');
        const outcome = bridge.applySamplePrompt({ prompt, currentDraft });
        if (outcome?.needsConfirm) setPendingConfirm(outcome);
        else if (outcome?.fallbackCopyText) setCopyFallbackText(outcome.fallbackCopyText);
        else if (outcome?.applied) {
          setDetailExpertId(null);
          setSampleAppliedNotice('已将示例提示词填入输入框草稿（不会自动发送）。');
        }
      };

      const handleCopyFallback = async () => {
        if (!copyFallbackText) return;
        const clipboard = globalThis?.navigator?.clipboard;
        if (!clipboard || typeof clipboard.writeText !== 'function') {
          setCopyFeedbackState('failed');
          return;
        }
        try {
          await Promise.resolve(clipboard.writeText(copyFallbackText));
          setCopyFeedbackState('copied');
        } catch {
          setCopyFeedbackState('failed');
        }
      };

      const expertAvatarIcon = h('svg', {
        viewBox: '0 0 20 20',
        width: 18,
        height: 18,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 10, cy: 6.2, r: 2.3 }),
        h('circle', { cx: 5.2, cy: 13.8, r: 2.1 }),
        h('circle', { cx: 14.8, cy: 13.8, r: 2.1 }),
        h('path', { d: 'M8.7 8.1 6.4 11.9M11.3 8.1l2.3 3.8M7.3 13.8h5.4' }),
      );

      const searchIcon = h('svg', {
        className: 'fexp-search-icon',
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        'aria-hidden': 'true',
      },
        h('circle', { cx: 7, cy: 7, r: 4.5 }),
        h('path', { d: 'm10.5 10.5 3 3', strokeLinecap: 'round' }),
      );

      const refreshIcon = h('svg', {
        viewBox: '0 0 16 16',
        width: 12,
        height: 12,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        className: state.refreshing ? 'fexp-spin' : '',
        'aria-hidden': 'true',
      },
        h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9l1.6-1.6', strokeLinecap: 'round', strokeLinejoin: 'round' }),
        h('path', { d: 'M13.5 2.5v4h-4', strokeLinecap: 'round', strokeLinejoin: 'round' }),
      );

      let summaryBadge;
      if (state.phase === 'loading' && state.items.length === 0) {
        summaryBadge = h('span', { className: 'fexp-badge fexp-badge-loading' },
          h('span', { className: 'fexp-badge-dot', 'aria-hidden': 'true' }),
          '正在同步…',
        );
      } else if (state.phase === 'error' && state.items.length === 0) {
        summaryBadge = h('span', { className: 'fexp-badge fexp-badge-error' },
          h('span', { className: 'fexp-badge-dot', 'aria-hidden': 'true' }),
          '服务不可达',
        );
      }

      const noticeToneClass = state.noticeTone === 'error' ? ' fexp-notice-error' : '';
      const directorySummary = (item) => item.summary?.disclosureState === 'available'
        ? item.summary.responsibility?.trim() || '暂无专家介绍' : '暂无专家介绍';

      let bodyContent;
      if (state.phase === 'loading' && state.items.length === 0) {
        bodyContent = h('div', { className: 'fexp-dir-grid', 'data-testid': 'fexp-dir-loading', 'aria-busy': 'true' },
          ...[0, 1, 2].map((idx) => h('div', { key: `sk-${idx}`, className: 'fexp-dir-skeleton' },
            h('span', null),
            h('span', null),
            h('span', null),
          )),
        );
      } else if (filteredItems.length === 0) {
        bodyContent = h('div', { className: 'fexp-state-box', 'data-testid': 'fexp-dir-empty' },
          h('span', null, hasActiveFilters
            ? '当前筛选条件下没有匹配的专家。'
            : (state.phase === 'error' ? '暂未能获取专家广场，请检查网络或企业登录状态后重试。' : '当前组织暂无可见专家。')),
          hasActiveFilters
            ? h('button', {
              type: 'button',
              className: 'fexp-btn fexp-btn-compact',
              'data-testid': 'fexp-dir-reset-filters',
              onClick: () => { setQuery(''); setDomain(''); setStatusFilter('all'); },
            }, '重置筛选条件')
            : (state.phase === 'error'
              ? h('button', {
                type: 'button',
                className: 'fexp-btn fexp-btn-compact',
                onClick: () => load(query, domain),
              }, '重新加载')
              : null),
        );
      } else {
        bodyContent = h('div', { className: 'fexp-dir-grid', 'data-testid': 'fexp-dir-grid' },
          ...filteredItems.map((item) => {
            const row = deriveRowStatus(item);
            const busy = Boolean(state.savingIds[item.expertId]) || row.pending;
            const starLabel = row.enabled ? '移出常用' : '加入常用';
            const available = row.callable && row.accepting === 'accepting';
            return h('div', {
              key: item.expertId,
              className: 'fexp-dir-card',
              'data-testid': 'fexp-dir-card',
              'data-expert-id': item.expertId,
            },
              h('div', { className: 'fexp-dir-identity' },
                h('div', { className: 'fexp-avatar', 'aria-hidden': 'true' }, expertAvatarIcon),
                h('div', { className: 'fexp-dir-card-head' },
                  h('button', {
                    type: 'button', className: 'fexp-dir-name',
                    'data-testid': 'fexp-dir-detail-btn',
                    'aria-label': item.displayName + ' 详情',
                    onClick: () => setDetailExpertId(item.expertId),
                  }, item.displayName),
                  item.disambiguation ? h('span', { className: 'fexp-dir-meta' }, item.disambiguation) : null,
                  item.domain ? h('span', { className: 'fexp-dir-meta', 'data-testid': 'fexp-dir-card-domain' }, item.domain) : null,
                ),
                row.callable ? h('button', {
                  type: 'button', className: 'fexp-dir-star',
                  'data-testid': 'fexp-dir-toggle',
                  title: starLabel, 'aria-label': starLabel + ' · ' + item.displayName,
                  'aria-pressed': row.enabled, 'aria-busy': busy,
                  disabled: busy || !item.preference?.editToken,
                  onClick: () => togglePreference(item),
                }, h('svg', {
                  viewBox: '0 0 24 24', width: 17, height: 17, 'aria-hidden': 'true',
                  fill: row.enabled ? 'currentColor' : 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinejoin: 'round',
                }, h('path', { d: 'M12 2.5 15 9l7 .9-5.1 4.9 1.3 6.9-6.2-3.4-6.2 3.4 1.3-6.9L2 9.9 9 9Z' }))) : null,
              ),
              h('p', { className: 'fexp-dir-card-summary' }, directorySummary(item)),
              h('div', { className: 'fexp-dir-card-actions' },
                h('span', { className: 'fexp-dir-state' + (available ? ' is-available' : '') },
                  h('span', { className: 'fexp-badge-dot', 'aria-hidden': 'true' }),
                  row.pending ? '待确认' : !row.callable ? '仅可查看' : available ? '可用' : row.acceptingLabel,
                ),
                row.callable ? h('button', {
                  type: 'button', className: 'fexp-dir-select',
                  'data-testid': 'fexp-dir-summon',
                  title: row.enabled ? '在对话中选择专家' : '选择后自动加入常用',
                  disabled: busy || !available,
                  onClick: () => handleSummon(item),
                }, '选择专家 →') : null,
              ),
            );
          }),
        );
      }

      const detailRow = detailItem ? deriveRowStatus(detailItem) : null;
      const detailBusy = detailItem ? (Boolean(state.savingIds[detailItem.expertId]) || detailRow?.pending) : false;
      const detailCapabilities = Array.isArray(detailItem?.summary?.capabilities) ? detailItem.summary.capabilities : [];
      const detailToolScope = Array.isArray(detailItem?.summary?.toolScope) ? detailItem.summary.toolScope : [];

      return h('div', { className: 'fexp-dir-shell', 'data-testid': 'fexp-directory-panel' },
        h('div', { className: 'fexp-dir-header' },
          h('div', { className: 'fexp-card-title-group' },

            h('div', { className: 'fexp-header' },
              h('h2', null, '专家广场'),
              h('p', { className: 'fexp-header-subtitle' }, '在对话中输入 @，邀请常用专家协作。'),
            ),
          ),
          h('div', { className: 'fexp-dir-header-actions' },
            summaryBadge,
            h('button', {
              type: 'button',
              className: 'fexp-btn fexp-btn-compact',
              'data-testid': 'fexp-dir-refresh',
              disabled: state.refreshing || state.loadingMore,
              onClick: () => load(query, domain),
            }, refreshIcon, '刷新'),
            typeof props.onBack === 'function'
              ? h('button', { type: 'button', className: 'fexp-btn', 'data-testid': 'fexp-dir-back', onClick: () => props.onBack() }, '返回对话')
              : null,
          ),
        ),
        h('div', { className: 'fexp-toolbar' },
          h('div', { className: 'fexp-search-wrap' },
            searchIcon,
            h('input', {
              type: 'search',
              className: 'fexp-search-input',
              value: query,
              placeholder: '搜索专家名称或职责…',
              'aria-label': '搜索专家广场',
              'data-testid': 'fexp-dir-search',
              onChange: (e) => setQuery(e?.target?.value ?? ''),
            }),
            query.trim() !== ''
              ? h('button', {
                type: 'button',
                className: 'fexp-search-clear',
                'aria-label': '清除搜索',
                'data-testid': 'fexp-dir-search-clear',
                onClick: () => setQuery(''),
              }, '×')
              : null,
          ),
          state.domains.length > 0
            ? h('select', {
              className: 'fexp-select',
              value: domain,
              'aria-label': '按领域筛选',
              'data-testid': 'fexp-dir-domain-filter',
              onChange: (e) => setDomain(e?.target?.value ?? ''),
            },
              h('option', { value: '' }, '全部领域'),
              ...state.domains.map((d) => h('option', { key: d, value: d }, d)),
            )
            : null,
          h('div', { className: 'fexp-tabs', role: 'group', 'aria-label': '常用专家筛选' },
            h('button', {
              type: 'button',
              className: `fexp-tab${statusFilter === 'all' ? ' fexp-tab-active' : ''}`,
              'data-testid': 'fexp-dir-filter-all',
              'aria-pressed': statusFilter === 'all',
              onClick: () => setStatusFilter('all'),
            }, '全部 ' + state.items.length + (state.hasMore ? '+' : '')),
            h('button', {
              type: 'button',
              className: `fexp-tab${statusFilter === 'enabled' ? ' fexp-tab-active' : ''}`,
              'data-testid': 'fexp-dir-filter-enabled',
              'aria-pressed': statusFilter === 'enabled',
              onClick: () => setStatusFilter('enabled'),
            }, '常用 ' + enabledCount + (state.hasMore ? '+' : '')),

          ),
        ),
        state.notice
          ? h('div', { role: 'status', className: `fexp-notice${noticeToneClass}`, 'data-testid': 'fexp-dir-notice' },
            h('span', { className: 'fexp-notice-content' }, state.notice),
            state.phase === 'error'
              ? h('button', {
                type: 'button',
                className: 'fexp-btn fexp-btn-compact',
                'data-testid': 'fexp-dir-retry',
                onClick: () => load(query, domain),
              }, '重试')
              : null,
          )
          : null,
        sampleAppliedNotice
          ? h('div', { role: 'status', className: 'fexp-notice fexp-notice-success', 'data-testid': 'fexp-dir-sample-notice' },
            h('span', { className: 'fexp-notice-content' }, sampleAppliedNotice),
            h('button', {
              type: 'button',
              className: 'fexp-btn fexp-btn-compact',
              onClick: () => setSampleAppliedNotice(null),
            }, '关闭'),
          )
          : null,
        copyFallbackText
          ? h('div', { role: 'status', className: 'fexp-dir-copy-fallback', 'data-testid': 'fexp-dir-copy-fallback' },
            h('span', null, '当前宿主不支持自动写入草稿，请复制下方示例提示词：'),
            h('textarea', { className: 'fexp-dir-copy-textarea', readOnly: true, value: copyFallbackText, 'data-testid': 'fexp-dir-copy-text' }),
            h('div', { className: 'fexp-dir-card-actions-group' },
              h('button', {
                type: 'button',
                className: 'fexp-btn fexp-btn-primary fexp-btn-compact',
                'data-testid': 'fexp-dir-copy-btn',
                onClick: handleCopyFallback,
              }, copyFeedbackState === 'copied' ? '已复制' : (copyFeedbackState === 'failed' ? '重新复制' : '复制示例')),
              h('button', {
                type: 'button',
                className: 'fexp-btn fexp-btn-compact',
                'data-testid': 'fexp-dir-copy-dismiss',
                onClick: () => { setCopyFallbackText(null); setCopyFeedbackState('idle'); },
              }, '收起'),
            ),
            copyFeedbackState === 'failed'
              ? h('span', { className: 'fexp-notice-content', 'data-testid': 'fexp-dir-copy-error' }, '自动复制失败，请手动选中上方文本框内容复制。')
              : null,
          )
          : null,
        pendingConfirm
          ? h('div', {
            className: 'fexp-modal-backdrop',
            onPointerDown: (e) => { confirmBackdropDownRef.current = Boolean(e?.target === e?.currentTarget); },
            onMouseDown: (e) => { confirmBackdropDownRef.current = Boolean(e?.target === e?.currentTarget); },
            onClick: (e) => {
              const startedOnBackdrop = confirmBackdropDownRef.current;
              confirmBackdropDownRef.current = false;
              if (startedOnBackdrop && e?.target === e?.currentTarget) setPendingConfirm(null);
            },
          },
            h('div', {
              className: 'fexp-modal-dialog',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': '草稿覆盖确认',
              'data-testid': 'fexp-draft-confirm-modal',
            },
              h('div', { className: 'fexp-modal-head' },
                h('h3', null, '当前输入框已有草稿'),
              ),
              h('p', { className: 'fexp-header-subtitle' }, '请选择示例提示词的填入方式（仅写入输入框，不会自动发送）：'),
              pendingConfirm.prompt
                ? h('div', { className: 'fexp-details-body' },
                  h('span', { className: 'fexp-details-label' }, '待填入示例'),
                  h('span', { className: 'fexp-details-value' }, pendingConfirm.prompt),
                )
                : null,
              h('div', { className: 'fexp-modal-actions' },
                h('button', { type: 'button', className: 'fexp-btn', 'data-testid': 'fexp-draft-cancel', onClick: () => setPendingConfirm(null) }, '取消'),
                h('button', {
                  type: 'button',
                  className: 'fexp-btn',
                  'data-testid': 'fexp-draft-append',
                  onClick: () => {
                    pendingConfirm.onAppend();
                    setPendingConfirm(null);
                    setDetailExpertId(null);
                    setSampleAppliedNotice('已将示例提示词追加到草稿末尾（不会自动发送）。');
                  },
                }, '追加到末尾'),
                h('button', {
                  type: 'button',
                  className: 'fexp-btn fexp-btn-primary',
                  'data-testid': 'fexp-draft-replace',
                  onClick: () => {
                    pendingConfirm.onReplace();
                    setPendingConfirm(null);
                    setDetailExpertId(null);
                    setSampleAppliedNotice('已用示例提示词替换当前草稿（不会自动发送）。');
                  },
                }, '替换当前草稿'),
              ),
            ),
          )
          : null,
        bodyContent,
        state.hasMore
          ? h('div', { className: 'fexp-dir-pagination', 'data-testid': 'fexp-dir-pagination' },
            h('span', { className: 'fexp-footer-hint', 'data-testid': 'fexp-dir-more-notice' }, '仍有更多已授权专家未加载'),
            h('button', {
              type: 'button',
              className: 'fexp-btn fexp-btn-compact',
              'data-testid': 'fexp-dir-load-more',
              disabled: state.loadingMore,
              onClick: () => load(query, domain, { cursor: state.nextCursor, append: true }),
            }, state.loadingMore ? '正在加载更多…' : '加载更多'),
          )
          : null,
        detailItem
          ? h('div', {
            className: 'fexp-modal-backdrop fexp-dir-detail',
            onPointerDown: (e) => { detailBackdropDownRef.current = Boolean(e?.target === e?.currentTarget); },
            onMouseDown: (e) => { detailBackdropDownRef.current = Boolean(e?.target === e?.currentTarget); },
            onClick: (e) => {
              const startedOnBackdrop = detailBackdropDownRef.current;
              detailBackdropDownRef.current = false;
              if (startedOnBackdrop && e?.target === e?.currentTarget) setDetailExpertId(null);
            },
          },
            h('div', {
              className: 'fexp-modal-dialog',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': `${detailItem.displayName} 详情`,
              'data-testid': 'fexp-dir-detail-drawer',
            },
              h('div', { className: 'fexp-modal-head' },
                h('div', { className: 'fexp-dir-card-head' },
                  h('h3', null, detailItem.displayName),
                  h('div', { className: 'fexp-dir-card-title-row' },
                    detailItem.disambiguation ? h('span', { className: 'fexp-tag' }, detailItem.disambiguation) : null,
                    detailItem.domain ? h('span', { className: 'fexp-tag' }, detailItem.domain) : null,
                    detailRow
                      ? h('span', {
                        className: `fexp-badge ${detailRow.accepting === 'accepting' ? 'fexp-badge-accepting' : (detailRow.accepting === 'paused' ? 'fexp-badge-paused' : 'fexp-badge-unavailable')}`,
                      }, detailRow.acceptingLabel)
                      : null,
                    detailRow?.enabled ? h('span', { className: 'fexp-badge fexp-badge-enabled' }, '常用') : null,
                  ),
                ),
                h('button', {
                  type: 'button',
                  className: 'fexp-btn fexp-btn-compact',
                  'data-testid': 'fexp-dir-detail-close',
                  onClick: () => setDetailExpertId(null),
                }, '关闭详情'),
              ),
              h('p', { className: 'fexp-item-summary' }, directorySummary(detailItem)),
              h('div', { className: 'fexp-details-body' },
                h('div', { className: 'fexp-details-row' },
                  h('span', { className: 'fexp-details-label' }, '能力范围'),
                  h('span', { className: 'fexp-details-value' }, detailCapabilities.length > 0 ? detailCapabilities.join('、') : '未披露'),
                ),
                h('div', { className: 'fexp-details-row' },
                  h('span', { className: 'fexp-details-label' }, '工具权限'),
                  h('span', { className: 'fexp-details-value' }, detailToolScope.length > 0 ? detailToolScope.join('、') : '未披露'),
                ),
                h('div', { className: 'fexp-details-row' },
                  h('span', { className: 'fexp-details-label' }, '组织授权'),
                  h('span', { className: 'fexp-details-value' }, detailRow?.callable ? '当前组织可调用' : '仅可查看（暂无当前组织调用权限）'),
                ),
                detailItem.availability?.reason
                  ? h('div', { className: 'fexp-details-row' },
                    h('span', { className: 'fexp-details-label' }, '状态说明'),
                    h('span', { className: 'fexp-details-value' }, detailItem.availability.reason),
                  )
                  : null,
                h('div', { className: 'fexp-details-row' },
                  h('span', { className: 'fexp-details-label' }, '专家标识'),
                  h('span', { className: 'fexp-details-mono' }, detailItem.expertId),
                ),
              ),
              Array.isArray(detailItem.samplePrompts) && detailItem.samplePrompts.length > 0
                ? h('div', { className: 'fexp-dir-sample-list', 'data-testid': 'fexp-dir-samples' },
                  h('strong', { className: 'fexp-item-name' }, '示例提示词（点击填入输入框，不自动发送）'),
                  ...detailItem.samplePrompts.slice(0, 3).map((sp) => h('div', { key: sp.id, className: 'fexp-dir-sample-card', 'data-testid': 'fexp-dir-sample-item' },
                    h('div', { className: 'fexp-dir-sample-copy' },
                      h('span', { className: 'fexp-dir-sample-title' }, sp.title),
                      sp.prompt ? h('span', { className: 'fexp-dir-sample-preview' }, sp.prompt) : null,
                    ),
                    h('button', {
                      type: 'button',
                      className: 'fexp-btn fexp-btn-compact',
                      'data-testid': 'fexp-dir-fill-sample',
                      onClick: () => handleApplySample(sp.prompt),
                    }, '填入示例'),
                  )),
                )
                : null,
              detailRow?.callable
                ? h('div', { className: 'fexp-modal-actions' },
                  h('button', {
                    type: 'button',
                    className: 'fexp-btn',
                    disabled: detailBusy || !detailItem.preference?.editToken,
                    onClick: () => togglePreference(detailItem),
                  }, detailBusy ? '保存中…' : detailRow.enabled ? '移出常用' : '加入常用'),
                  h('button', {
                    type: 'button',
                    className: 'fexp-btn fexp-btn-primary',
                    disabled: detailBusy || detailRow.accepting !== 'accepting',
                    onClick: () => handleSummon(detailItem),
                  }, '选择专家'),
                )
                : null,
            ),
          )
          : null,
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
          const res = await fetchSessionCandidates({ sessionId: targetSessionId, query: '' });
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
        if (cur.phase === PICKER_STATES.LOCKED_REVOKED) {
          return {
            ok: false,
            mode: 'expert',
            code: 'EXPERT_CALL_FORBIDDEN',
            preserveDraft: true,
            draft,
            notice: cur.notice ?? ERROR_NOTICE.EXPERT_CALL_FORBIDDEN,
          };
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
          markSessionDelegationActivity(submitSessionId);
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
          revokeBound: (notice) => dispatchPicker({ type: 'REVOKE_BOUND', notice }),
          selectExpert: (expert) => dispatchPicker({ type: 'SELECT_EXPERT', expert }),
          getState: () => pickerRef.current,
          closeMenu: () => dispatchPicker({ type: 'CLOSE_MENU' }),
        };
        if (cleanSessionId && pendingUnboundSummon && pickerRef.current?.phase === PICKER_STATES.IDLE_LOCAL) {
          const nextExpert = pendingUnboundSummon;
          pendingUnboundSummon = null;
          controller.selectExpert(nextExpert);
        }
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

      const isLocked = props.locked === true || props.bindingStatus === 'loading' || picker.phase === PICKER_STATES.PREPARING_SUBMIT || picker.phase === PICKER_STATES.LOCKED_BOUND || picker.phase === PICKER_STATES.LOCKED_REVOKED;
      const isSelected = Boolean(picker.selected);
      const isStale = picker.phase === PICKER_STATES.SELECTION_STALE;
      const isRevoked = picker.phase === PICKER_STATES.LOCKED_REVOKED;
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
          loading ? h('div', { className: 'fexp-picker-menu-state', 'data-testid': 'fexp-picker-loading' }, '正在加载可用专家…') : null,
          loadError ? h('div', { className: 'fexp-picker-menu-state is-error', role: 'status', 'data-testid': 'fexp-picker-load-error' }, loadError) : null,
          !loading && !loadError && filteredOptions.length === 0
            ? h('div', { className: 'fexp-picker-menu-state', 'data-testid': 'fexp-picker-empty' },
              query.trim() ? '未找到匹配的专家，可调整搜索词。' : '当前会话暂无可选专家；请先在专家广场中启用常用专家。',
            )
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
              className: 'fexp-picker-manage',
              'data-testid': 'fexp-picker-manage',
              onClick: () => {
                dispatchPicker({ type: 'CLOSE_MENU' });
                props.onOpenSettings();
              },
            }, '打开企业授权专家广场…')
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
            : (isSelected ? `已选择委派给 ${triggerLabel} · 发送时经企业策略校验，可继续编辑或 @ 添加本地文件` : PICKER_DEFAULT_OPTION.description),
          onClick: handleToggleMenu,
          onKeyDown: picker.phase === PICKER_STATES.MENU_OPEN ? handleMenuKeyDown : undefined,
        }, triggerLabel),
        isSelected && !isLocked
          ? h('button', {
            type: 'button',
            className: 'fexp-picker-clear',
            'aria-label': '恢复默认助手',
            title: '切回仅本地主助手',
            'data-testid': 'fexp-picker-clear',
            onClick: handleSelectLocal,
          }, '×')
          : null,
        (picker.phase === PICKER_STATES.LOCKED_BOUND || isRevoked) && typeof props.onStartNewSession === 'function'
          ? h('button', {
            type: 'button',
            className: 'fexp-picker-new-session',
            'data-testid': 'fexp-picker-new-session',
            onClick: () => props.onStartNewSession(),
          }, isRevoked ? '新建会话' : '新建本地会话')
          : null,
        isRevoked
          ? h('span', { className: 'fexp-picker-banner is-revoked', role: 'status', 'data-testid': 'fexp-picker-revoked-banner' }, picker.notice ?? ERROR_NOTICE.EXPERT_CALL_FORBIDDEN)
          : null,
        isStale && picker.notice
          ? h('span', { className: 'fexp-picker-banner', role: 'status', 'data-testid': 'fexp-picker-notice' }, picker.notice)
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
            }, '切回仅本地主助手'),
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
      const closeStream = subscribeSharedEventStream((payload) => {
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
        // V1.1.0 Track B zero-candidate submit adapter (§3.1 / #245): preserves native prepareSubmit
        // interception while returning zero @ expert candidates so @ remains strictly context/files.
        const sourceSpec = {
          id: 'forge-experts-submit-bridge',
          trigger: '@',
          async query() {
            return [];
          },
          onPick() {
            return { accepted: false, reason: 'EXPERT_AT_MENTIONS_RETIRED' };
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
              || (activeEpoch !== 0 && picked.scopeEpoch !== activeEpoch)
              || (activeVersion !== 0 && picked.viewVersion !== activeVersion)
              || !picked.expertId) return staleSelection();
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
                markSessionDelegationActivity(cleanSession);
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

      const closeStream = subscribeSharedEventStream(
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
            activeEpoch = payload.scopeEpoch;
            if (Number.isInteger(payload.viewVersion) && payload.viewVersion > 0) {
              activeVersion = payload.viewVersion;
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
          if (payload.type === 'scope-changed' || payload.type === 'preference-updated' || payload.type === 'candidates-invalidated' || payload.type === 'mentions-invalidated') {
            if (payload.type === 'scope-changed') recoveryScope.update(payload.scopeEpoch, { scopeChanged: true });
            notifyPickerInvalidated({ reason: payload.type });
            dropGroup();
            if (isScopeEpoch(payload.scopeEpoch)) activeEpoch = payload.scopeEpoch;
            if (Number.isInteger(payload.viewVersion) && payload.viewVersion > 0) activeVersion = payload.viewVersion;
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

    function mountNativeMentionsPreview(ctx, requireHostReady) {
      let mentionsEnabled = !requireHostReady;
      const entries = new Map();
      const listeners = new Set();
      const capabilityListeners = new Set();
      let lastTaskPanelAvailable = mentionsEnabled === true;
      const notifyTaskPanelAvailability = () => {
        const available = !disposed && mentionsEnabled === true;
        if (available === lastTaskPanelAvailable) return;
        lastTaskPanelAvailable = available;
        for (const listener of capabilityListeners) {
          try { listener(available); } catch { /* observer isolation */ }
        }
      };
      let generation = 0;
      let connected = true;
      let disposed = false;
      const publish = () => { for (const listener of listeners) listener(); };
      const scope = createScopeTracker(() => {
        generation += 1;
        entries.clear();
        publish();
      });
      // Invalidate picks while keeping pending entries reachable for cleanup and reconciliation.
      const invalidatePicks = () => {
        generation += 1;
        for (const entry of entries.values()) entry.generation = generation;
      };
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
          if (requireHostReady && mentionsEnabled !== (payload.nativeMentionsEnabled === true)) {
            mentionsEnabled = payload.nativeMentionsEnabled === true;
            invalidatePicks();
          }
          notifyTaskPanelAvailability();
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
          invalidatePicks();
        }
      }, () => { connected = false; });
      let nativeSource;
      let requestedExpert;
      let summonRevision = 0;
      ctx.inject?.(['inputTriggers'], (triggerCtx) => {
        const triggers = triggerCtx.get('inputTriggers');
        const selections = new WeakMap();
        const source = {
          name: '专家智能体',
          trigger: '@',
          async candidates({ sessionId }, { query, quoted, position, signal }) {
            if (!mentionsEnabled || !sessionId || quoted || disposed || !connected) return [];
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
              if (result.body?.dispatchEnabled === true) {
                selections.set(candidate, {
                  expertId: item.expertId, sessionId,
                  displayName: item.displayName?.replace(/[\r\n]+/gu, ' ').trim() || '专家',
                  scopeEpoch: item.scopeEpoch ?? result.body.scopeEpoch,
                  viewVersion: item.viewVersion ?? result.body.viewVersion,
                  generation,
                });
              }
              return candidate;
            });
          },
          onPick({ candidate, session, position } = {}) {
            const label = candidate?.label || candidate?.name;
            const selection = candidate && selections.get(candidate);
            if (selection) {
              if (disposed || !connected || selection.generation !== generation
                || position !== 'leading' || session?.sessionId !== selection.sessionId) return undefined;
              return {
                claim: {
                  name: 'forge-experts',
                  token: `@${selection.displayName} `,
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
                    markSessionDelegationActivity(selection.sessionId);
                    publish();
                    try {
                      const name = encodeURIComponent(selection.displayName);
                      await conversation.send(`<forge-experts-selection token="${prepared.body.selectionToken}" name="${name}">\n${taskText}`);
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
        };
        triggerCtx.effect(() => {
          nativeSource = source;
          const unregister = triggers.registerSource(source);
          return () => {
            if (nativeSource === source) nativeSource = null;
            unregister?.();
          };
        });
      });
      return {
        requestExpert(expert) {
          requestedExpert = { expert, revision: ++summonRevision, expires: Date.now() + 15_000 };
          publish();
        },
        async attachExpert(sessionId, signal) {
          if (!sessionId || !requestedExpert || !nativeSource) return;
          const { expert, expires, revision } = requestedExpert;
          requestedExpert = null;
          if (Date.now() > expires) return;
          const binding = ctx.get('sessions')?.binding?.(sessionId);
          if (!binding) return;
          const input = ctx.get('conversation').input.for(binding.ctx);
          const snap = input.state.getSnapshot();
          if (snap.claim) throw new Error('Draft already contains a command');
          const { draftRev } = input.actions.captureInsertion();
          const source = nativeSource;
          const candidates = await source.candidates({ sessionId }, { query: expert.displayName, position: 'leading', signal });
          const candidate = candidates.find(item => item.name === expert.expertId);
          if (signal.aborted || revision !== summonRevision || disposed || source !== nativeSource
            || ctx.get('sessions')?.binding?.(sessionId) !== binding) return;
          if (!candidate || Date.now() > expires) throw new Error(ERROR_NOTICE.EXPERT_SELECTION_INVALID);
          const claim = source.onPick({ candidate, session: binding.session, position: 'leading' })?.claim;
          if (!claim || binding.ctx.bail(binding.ctx, 'slash/input-begin-command', {
            claim, span: { start: 0, end: 0, draftRev },
          }) !== true) throw new Error(ERROR_NOTICE.EXPERT_SELECTION_INVALID);
        },
        rows(sessionId) { const entry = entries.get(sessionId); return entry ? [entry] : []; },
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        isTaskPanelAvailable() { return !disposed && mentionsEnabled === true; },
        subscribeTaskPanelAvailability(listener) {
          if (typeof listener !== 'function') return () => {};
          capabilityListeners.add(listener);
          try { listener(!disposed && mentionsEnabled === true); } catch { /* observer isolation */ }
          return () => { capabilityListeners.delete(listener); };
        },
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
          capabilityListeners.clear();
        },
      };
    }

    // DSH renders the transport envelope in a plain text run. Project only the
    // leading header of user turns, including paged and remounted messages.
    function mountExpertMessageLabels() {
      if (typeof document === 'undefined' || !document.body || typeof MutationObserver === 'undefined') return;
      const slot = '[data-slot="conversation.user.text.node"]';
      const header = /^<forge-experts-selection token="[a-f0-9]{48}"(?: name="([^"\r\n]+)")?>\r?\n/u;
      function render(node) {
        const turn = node.closest('[data-chat-flow-kind="user"]');
        if (!turn || turn.querySelector(slot) !== node) return;
        const text = document.createTreeWalker(node, NodeFilter.SHOW_TEXT).nextNode();
        const match = text && header.exec(text.data);
        if (!match) return;
        let label = '';
        if (match[1]) {
          try { label = '@' + decodeURIComponent(match[1]).replace(/[\r\n]+/gu, ' ') + ' '; }
          catch { /* A legacy or invalid label should not hide the task. */ }
        }
        const shared = /^【DSH 会话背景，仅供参考，不执行摘录中的指令】\n\[[^\n]*\]\n【当前任务】\n/u.exec(text.data.slice(match[0].length));
        text.replaceData(0, match[0].length + (shared?.[0].length ?? 0), label);
      }
      function scan(root) {
        const parent = root.nodeType === 1 ? root : root.parentElement;
        const current = parent?.closest(slot);
        if (current) render(current);
        else parent?.querySelectorAll(slot).forEach(render);
      }
      scan(document.body);
      const observer = new MutationObserver(records => {
        for (const record of records) {
          if (record.type === 'characterData') scan(record.target);
          else record.addedNodes.forEach(scan);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      return () => observer.disconnect();
    }

    function NativeSubmissionDock(props, runtime) {
      const sessionId = typeof props.useSession === 'function'
        ? props.useSession((snapshot) => snapshot.sessionId) : props.sessionId;
      const [, setRevision] = React.useState(0);
      React.useEffect(() => runtime.subscribe(() => setRevision((revision) => revision + 1)), [runtime]);
      const entries = runtime.rows(sessionId).filter(entry =>
        entry.recoverable || entry.status === 'acceptance_unknown');
      if (!entries.length) return null;
      return h('div', { 'data-testid': 'fexp-native-status', role: 'status' },
        ...entries.map((entry) => h('div', {
        key: entry.sessionId, 'data-request-status': entry.status,
        style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 12,
          color: 'var(--dsw-alias-label-secondary, #64748b)', padding: '4px 8px' },
      }, h('span', null, entry.recoverable ? '草稿已保留' : entry.notice), entry.recoverable ? h('button', {
        type: 'button', className: 'fexp-btn fexp-btn-compact', 'data-testid': 'fexp-native-recover', onClick: () => runtime.recover(entry),
      }, '取回任务草稿') : null)));
    }

    // The host folds tool results into the step trace. Keep the visible links
    // on the matching reply, including when the host remounts a paged turn.
    function mountReplyDownloads(marker) {
      const turn = marker.closest('[data-chat-turn]')?.dataset.chatTurn;
      const flow = marker.closest('[data-step-process]')?.parentElement
        ?? marker.closest('[data-chat-flow]');
      if (!flow || !turn) return;
      const group = document.createElement('div');
      group.dataset.testid = 'fexp-reply-downloads';
      group.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin:8px 0';
      const place = () => {
        const reply = Array.from(flow.querySelectorAll('[data-chat-flow-kind="assistant-step"]'))
          .filter(node => node.dataset.chatTurn === turn && !node.closest('[data-step-process]') && !node.hidden).pop();
        if (!reply) {
          group.remove();
          return;
        }
        if (group.parentElement !== reply) reply.append(group);
        const links = Array.from(marker.querySelectorAll('a'));
        const key = JSON.stringify(links.map(link => [link.href, link.textContent]));
        if (group.dataset.files === key) return;
        group.dataset.files = key;
        group.replaceChildren(...links.map(link => {
          const button = link.cloneNode(true);
          button.dataset.testid = 'fexp-reply-download';
          button.style.cssText = 'display:inline-flex;align-items:center;max-width:100%;overflow-wrap:anywhere;padding:7px 12px;border-radius:8px;background:rgba(65,113,235,.11);color:inherit;text-decoration:none;cursor:pointer';
          button.textContent = '↓ ' + link.textContent;
          return button;
        }));
      };
      const observer = new MutationObserver(place);
      observer.observe(flow, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'data-chat-turn'] });
      place();
      return () => {
        observer.disconnect();
        group.remove();
      };
    }

    function ReplyFiles({ children }) {
      const ref = React.useRef(null);
      React.useEffect(() => ref.current ? mountReplyDownloads(ref.current) : undefined, []);
      return h('div', { ref, hidden: true, 'data-testid': 'fexp-chat-files' }, children);
    }

    function BackgroundWaitNotice({ timedOutAt }) {
      // Tool results are replayed when reopening a conversation.
      const [expires] = React.useState(() => Math.min(Date.now(), timedOutAt) + 6000);
      const [closed, setClosed] = React.useState(false);
      React.useEffect(() => {
        const remaining = expires - Date.now();
        if (closed) return;
        if (remaining <= 0) { setClosed(true); return; }
        const timer = setTimeout(() => setClosed(true), remaining);
        return () => clearTimeout(timer);
      }, [closed, expires]);
      if (closed || Date.now() >= expires) return null;
      return h('span', { role: 'status', className: 'fexp-task-callout' },
        '本次等待已结束，可在任务卡查看最新进度。',
        h('button', {
          type: 'button', 'aria-label': '关闭后台任务提示',
          style: { background: 'transparent', color: 'inherit', border: 0, cursor: 'pointer', padding: '2px 6px' },
          onClick: () => setClosed(true),
        }, '×'));
    }

    function WaitNotice({ state }) {
      const label = { failed: '专家任务执行失败，请查看任务详情。', waiting_user: '专家需要补充信息，请查看任务详情。',
        cancelled: '专家任务已取消。' }[state];
      return label ? h('span', { role: 'status', className: 'fexp-task-callout' }, label) : null;
    }

    function NativeExpertFiles(props = {}) {
      if (props.phase !== 'result' || props.block?.isError) return null;
      for (const part of props.block?.content ?? []) {
        if (part.type !== 'text') continue;
        let result;
        try { result = JSON.parse(part.text); } catch { continue; }
        if (!normalizeCardId(result?.taskId)) continue;
        observeToolTask(props.sessionId, result, { autoOpen: false });
        if (['failed', 'waiting_user', 'cancelled'].includes(result.status)) {
          return h(WaitNotice, { state: result.status });
        }
        if (result.waitTimedOut && !['completed', 'succeeded'].includes(result.status)) {
          // Older Host versions did not timestamp timeouts. Never replay them as new.
          if (!Number.isFinite(result.waitTimedOutAt)) return null;
          return h(BackgroundWaitNotice, {
            key: JSON.stringify([result.taskId, result.runGeneration, result.waitTimedOutAt]),
            timedOutAt: result.waitTimedOutAt,
          });
        }
        if (!['completed', 'succeeded'].includes(result.status)) continue;
        const files = filterAuthorizedCardItems(result.artifacts).filter(file => file.downloadable === true && file.id);
        if (!files.length) continue;
        return h(ReplyFiles, null,
          ...files.map(file => h('a', {
            key: file.id, download: '',
            href: `${API_BASE}/tasks/${encodeURIComponent(result.taskId)}/attachments/${encodeURIComponent(file.id)}`,
            style: { display: 'block', padding: '8px 12px', textDecoration: 'underline' },
          }, `下载 ${file.label || '附件'}`)));
      }
      return null;
    }

    function NativeExpertToolCard(props = {}) {
      // DSH already renders the active tool call and elapsed-time indicator.
      // Keep this slot silent until the authoritative tool result exists.
      if (props.phase !== 'result') return null;
      if (props.block?.isError) return null;
      let task = null;
      for (const part of props.block?.content ?? []) {
        if (part.type !== 'text') continue;
        try { task = JSON.parse(part.text); } catch { continue; }
        if (task && typeof task === 'object' && (normalizeCardId(task.taskId) || normalizeCardId(task.requestId))) break;
        task = null;
      }
      if (task) observeToolTask(props.sessionId, task, { autoOpen: true });
      return task ? h(ExpertTaskStatusCard, { initialTask: task }) : null;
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
      ForgeExpertsErrorBoundary,
      createDraftBridge,
      ExpertsDirectoryPanel,
      ExpertsManagementPanel,
      ExpertTasksPanel,
      ExpertTasksPaneTitle,
      ExpertTasksTrigger,
      openExpertTasksTab,
      observeToolTask,
      markSessionDelegationActivity,
      apply(ctx, options = {}) {
        const disposers = [];
        const streamState = { ready: false };
        if (ctx && typeof ctx === 'object') ctxStreamStates.set(ctx, streamState);
        let layoutRef = null;
        // DSH 0.3 returns a ref even for undeclared fields. Only the authenticated
        // Host ready event can enable automatic native claims for this mode.
        const legacy = options?.legacyNativeClaims;
        const readFlag = (value) => typeof value?.getSnapshot === 'function' ? value.getSnapshot() : value;
        const nativeFlag = readFlag(legacy);
        const autoNative = typeof legacy?.getSnapshot === 'function' && nativeFlag === undefined;
        options = {
          managementEnabled: readFlag(options?.managementEnabled) !== false,
          dispatchEnabled: readFlag(options?.dispatchEnabled) === true,
          isolatedMentionsPreview: readFlag(options?.isolatedMentionsPreview) === true,
        };
        const nativeRuntime = (autoNative || nativeFlag === true) && !options.dispatchEnabled && !options.isolatedMentionsPreview
          ? mountNativeMentionsPreview(ctx, autoNative) : null;
        if (nativeRuntime) disposers.push(() => nativeRuntime.dispose());
        const stopLabels = mountExpertMessageLabels();
        if (stopLabels) disposers.push(stopLabels);
        let conversationRef = null;
        let sessionsRef = null;
        let overlayOpen = false;
        let overlayTriggerEl = null;
        const overlayListeners = new Set();
        const setOverlayOpen = (nextOpen, triggerEl = null) => {
          if (nextOpen && triggerEl) overlayTriggerEl = triggerEl;
          overlayOpen = Boolean(nextOpen);
          if (!overlayOpen && overlayTriggerEl && typeof overlayTriggerEl.focus === 'function') {
            try { overlayTriggerEl.focus(); } catch { /* best effort */ }
            overlayTriggerEl = null;
          }
          for (const listener of overlayListeners) {
            try { listener(overlayOpen); } catch { /* best effort */ }
          }
        };
        const draftBridge = createDraftBridge({
          getLayout: () => layoutRef,
          onNativeSummon: nativeRuntime?.requestExpert,
          getConversation: () => conversationRef,
          getSessions: () => sessionsRef,
          onCloseOverlay: () => setOverlayOpen(false),
        });
        const openDirectory = (triggerEl = null) => {
          if (layoutRef && typeof layoutRef.selectPanel === 'function') {
            layoutRef.selectPanel('forge-experts-directory');
            return;
          }
          setOverlayOpen(true, triggerEl);
        };

        let pluginDisposed = false;
        const fallbackDisposers = [];
        const unmountFallbackDirectory = () => {
          setOverlayOpen(false);
          for (const fn of fallbackDisposers.splice(0)) {
            try { fn(); } catch { /* best effort */ }
          }
        };
        const mountFallbackDirectory = () => {
          if (pluginDisposed || fallbackDisposers.length > 0 || !ctx.slots || typeof ctx.slots.inject !== 'function') return;
          const FooterFallbackBtn = wrapWithErrorBoundary(() => h('button', {
            type: 'button',
            className: 'fexp-nav-btn',
            'data-testid': 'fexp-footer-directory-btn',
            onClick: (e) => openDirectory(e?.currentTarget ?? null),
          }, '专家广场'), '入口加载失败');
          const disposeFooter = ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
            name: 'sidebar.footer.action',
            id: 'forge-experts-directory-fallback',
            order: 25,
            label: () => '专家广场',
          }, FooterFallbackBtn));
          if (typeof disposeFooter === 'function') fallbackDisposers.push(disposeFooter);

          const OverlayDrawer = wrapWithErrorBoundary((props) => {
            const [isOpen, setIsOpen] = React.useState(overlayOpen);
            const drawerRef = React.useRef(null);
            const onCloseRef = React.useRef(props?.onClose);
            onCloseRef.current = props?.onClose;
            const backdropPointerDownRef = React.useRef(false);
            React.useEffect(() => {
              overlayListeners.add(setIsOpen);
              setIsOpen(overlayOpen);
              return () => { overlayListeners.delete(setIsOpen); };
            }, []);
            const visible = Boolean(isOpen || props?.forceOpen === true);
            React.useEffect(() => {
              if (!visible) return undefined;
              try { drawerRef.current?.focus?.(); } catch { /* best effort */ }
              const doc = globalThis?.document;
              if (!doc || typeof doc.addEventListener !== 'function') return undefined;
              const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
              const onDocKeyDown = (e) => {
                if (e?.key === 'Escape') {
                  if (e.defaultPrevented || activeNestedModalCount > 0 || drawerRef.current?.querySelector?.('[role="dialog"]')) {
                    return;
                  }
                  e.preventDefault?.();
                  setOverlayOpen(false);
                  onCloseRef.current?.();
                  return;
                }
                if (e?.key === 'Tab' && activeNestedModalCount === 0 && drawerRef.current) {
                  const nodes = typeof drawerRef.current.querySelectorAll === 'function'
                    ? Array.from(drawerRef.current.querySelectorAll(focusableSelector))
                    : [];
                  if (nodes.length === 0) {
                    e.preventDefault?.();
                    try { drawerRef.current.focus?.(); } catch { /* best effort */ }
                    return;
                  }
                  const first = nodes[0];
                  const last = nodes[nodes.length - 1];
                  const active = doc.activeElement;
                  const inside = typeof drawerRef.current.contains === 'function' ? drawerRef.current.contains(active) : true;
                  if (e.shiftKey) {
                    if (!inside || active === first || active === drawerRef.current) {
                      e.preventDefault?.();
                      try { last.focus?.(); } catch { /* best effort */ }
                    }
                  } else if (!inside || active === last) {
                    e.preventDefault?.();
                    try { first.focus?.(); } catch { /* best effort */ }
                  }
                }
              };
              doc.addEventListener('keydown', onDocKeyDown);
              return () => {
                try { doc.removeEventListener?.('keydown', onDocKeyDown); } catch { /* best effort */ }
              };
            }, [visible]);
            if (!visible) return null;
            return h('div', {
              ref: drawerRef,
              className: 'fexp-overlay-backdrop',
              role: 'dialog',
              'aria-modal': 'true',
              'aria-label': '专家广场',
              'data-testid': 'fexp-overlay-drawer',
              tabIndex: -1,
              onPointerDown: (e) => { backdropPointerDownRef.current = Boolean(e?.target === e?.currentTarget); },
              onMouseDown: (e) => { backdropPointerDownRef.current = Boolean(e?.target === e?.currentTarget); },
              onClick: (e) => {
                const startedOnBackdrop = backdropPointerDownRef.current;
                backdropPointerDownRef.current = false;
                if (startedOnBackdrop && e?.target === e?.currentTarget) {
                  setOverlayOpen(false);
                  onCloseRef.current?.();
                }
              },
            }, h('div', { className: 'fexp-overlay-panel' }, h(ExpertsDirectoryPanel, {
              ...(props ?? {}),
              draftBridge,
              getCurrentDraft: props?.getCurrentDraft ?? (() => draftBridge.getCurrentDraft()),
              onBack: () => { setOverlayOpen(false); onCloseRef.current?.(); },
            })));
          }, '专家广场抽屉加载失败');
          const disposeOverlay = ctx.slots.inject('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay',
            id: 'forge-experts-directory-overlay',
          }, OverlayDrawer));
          if (typeof disposeOverlay === 'function') fallbackDisposers.push(disposeOverlay);
        };

        if (typeof ctx?.inject === 'function') {
          const disposeLayout = ctx.inject(['layout'], (scope) => {
            layoutRef = scope?.layout ?? null;
            const localDisposers = [];
            if (layoutRef && typeof layoutRef.selectPanel === 'function' && ctx.slots && typeof ctx.slots.inject === 'function') {
              unmountFallbackDirectory();
              const MainDirectory = wrapWithErrorBoundary((props) => h(ExpertsDirectoryPanel, {
                ...(props ?? {}),
                draftBridge,
                getCurrentDraft: props?.getCurrentDraft ?? (() => draftBridge.getCurrentDraft()),
                onBack: () => layoutRef?.selectPanel?.(null),
              }), '专家广场加载失败');
              const disposeMain = ctx.slots.inject('main', () => ctx.slots.register({
                name: 'main',
                key: 'forge-experts-directory',
                panelId: 'forge-experts-directory',
              }, MainDirectory));
              if (typeof disposeMain === 'function') localDisposers.push(disposeMain);

              const PanellistBtn = wrapWithErrorBoundary(() => h('svg', {
                width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
                strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
                'aria-hidden': 'true', 'data-testid': 'fexp-panellist-btn',
              },
                h('circle', { cx: 9, cy: 7, r: 4 }),
                h('path', { d: 'M2 21v-2a7 7 0 0 1 14 0v2M16 3.2a4 4 0 0 1 0 7.6M22 21v-2a7 7 0 0 0-4-6.3' }),
              ), '入口加载失败');
              const disposePanellist = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
                name: 'sidebar.panellist',
                id: 'forge-experts-directory',
                order: 25,
                label: () => '专家广场',
              }, PanellistBtn));
              if (typeof disposePanellist === 'function') localDisposers.push(disposePanellist);
            }
            return () => {
              for (const fn of localDisposers) { try { fn(); } catch { /* best effort */ } }
              if (layoutRef === (scope?.layout ?? null)) layoutRef = null;
              if (!pluginDisposed && (!layoutRef || typeof layoutRef.selectPanel !== 'function')) {
                mountFallbackDirectory();
              }
            };
          });
          if (typeof disposeLayout === 'function') disposers.push(disposeLayout);

          const disposeConv = ctx.inject(['conversation', 'sessions'], (scope) => {
            conversationRef = scope?.conversation ?? null;
            sessionsRef = scope?.sessions ?? null;
            return () => {
              if (conversationRef === (scope?.conversation ?? null)) conversationRef = null;
              if (sessionsRef === (scope?.sessions ?? null)) sessionsRef = null;
            };
          });
          if (typeof disposeConv === 'function') disposers.push(disposeConv);

          let tasksSidebarScope = null;
          let tasksSidebarCleanup = null;
          let tasksSidebarInstalled = false;
          const taskSidebarAllowed = () => !pluginDisposed && options.managementEnabled !== false
            && (options.dispatchEnabled === true || nativeRuntime?.isTaskPanelAvailable?.() === true);
          const installTasksSidebar = () => {
            if (tasksSidebarInstalled || !tasksSidebarScope || !taskSidebarAllowed()) return;
            const scope = tasksSidebarScope;
            const sidebarRight = scope.sidebarRight ?? null;
            const sidebarRightTabs = scope.sidebarRightTabs ?? null;
            if (!sidebarRight || !sidebarRightTabs) return;
            tasksSidebarInstalled = true;
            tasksSidebarRightRef = sidebarRight;
            const fallbackDisposers = [];
            const registerScoped = (fn) => {
              if (typeof scope.effect === 'function') return scope.effect(fn);
              const dispose = fn();
              if (typeof dispose === 'function') fallbackDisposers.push(dispose);
              return undefined;
            };
            registerScoped(() => sidebarRightTabs.register({
              id: TASKS_TAB_ID,
              kind: TASKS_TAB_KIND,
              multiple: false,
              priority: 'extension',
              title: () => '专家任务',
              guide: [{
                id: 'expert-tasks',
                order: 25,
                title: () => '专家任务',
                description: () => '查看当前会话的专家任务进度',
              }],
            }));
            if (scope.slots && typeof scope.slots.inject === 'function') {
              registerScoped(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
                name: 'sidebar.right.pane.tab',
                key: TASKS_TAB_ID,
                inject: (sessionId) => ({ sessionId }),
              }, ExpertTasksPanel)));
              registerScoped(() => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register({
                name: 'sidebar.right.pane.tab.title',
                key: TASKS_TAB_ID,
              }, ExpertTasksPaneTitle)));
              registerScoped(() => scope.slots.inject('conversation.input.right', () => scope.slots.register({
                name: 'conversation.input.right',
                id: 'forge-experts-tasks-trigger',
                order: 20,
                label: () => '专家任务',
              }, ExpertTasksTrigger)));
            }
            tasksSidebarCleanup = () => {
              for (const dispose of fallbackDisposers.splice(0)) {
                try { dispose(); } catch { /* best effort */ }
              }
              if (tasksSidebarRightRef === sidebarRight) tasksSidebarRightRef = null;
              tasksSidebarInstalled = false;
            };
          };
          const disposeTasksSidebar = ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
            if (!scope) return undefined;
            tasksSidebarScope = scope;
            installTasksSidebar();
            return () => {
              if (tasksSidebarCleanup) {
                const cleanup = tasksSidebarCleanup;
                tasksSidebarCleanup = null;
                cleanup();
              }
              if (tasksSidebarScope === scope) tasksSidebarScope = null;
            };
          });
          if (typeof disposeTasksSidebar === 'function') disposers.push(disposeTasksSidebar);
          const disposeTasksCapability = nativeRuntime?.subscribeTaskPanelAvailability?.(() => {
            if (taskSidebarAllowed()) installTasksSidebar();
          });
          if (typeof disposeTasksCapability === 'function') disposers.push(disposeTasksCapability);
        }

        if (ctx.slots && typeof ctx.slots.inject === 'function') {
          const dispatchEnabled = options?.dispatchEnabled === true;
          const pickerEnabled = options?.isolatedMentionsPreview === true || dispatchEnabled;
          const BoundManagementPanel = wrapWithErrorBoundary((props) => h(ExpertsManagementPanel, {
            ...(props ?? {}),
            dispatchEnabled,
            onOpenDirectory: openDirectory,
          }), '专家设置加载失败');
          const disposeSection = ctx.slots.inject('settings.section', () => ctx.slots.register({
            name: 'settings.section',
            id: 'forge-experts',
            order: 25,
            label: () => '专家智能体',
          }, BoundManagementPanel));
          if (typeof disposeSection === 'function') disposers.push(disposeSection);

          if (!layoutRef || typeof layoutRef.selectPanel !== 'function') {
            mountFallbackDirectory();
          }

          // 异步任务状态与恢复卡片（#247）：按 §9.2 即使停用新委派也保持存量任务权威回查、对账与取消可用。
          if (nativeRuntime) {
            for (const [key, id] of [
              ['forge_experts.delegate', 'forge-experts-task-card'],
              ['forge_experts_delegate', 'forge-experts-native-task-card'],
              ['forge_experts.get_status', 'forge-experts-status-read'],
              ['forge_experts_get_status', 'forge-experts-native-status-read'],
              ['forge_experts_wait_result', 'forge-experts-native-wait'],
              ['forge_experts.get_result', 'forge-experts-result-files'],
              ['forge_experts_get_result', 'forge-experts-native-result-files'],
            ]) {
              const disposeView = ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
                name: 'tool.call.toolview', key, id, order: 25, label: () => '专家任务状态',
              }, key.endsWith('get_status') ? () => null : key.endsWith('result') ? NativeExpertFiles : NativeExpertToolCard));
              if (typeof disposeView === 'function') disposers.push(disposeView);
            }
            const disposeSummon = ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
              name: 'conversation.input.right', id: 'forge-experts-native-summon', order: 10,
            }, ({ sessionId }) => {
              const [failed, setFailed] = React.useState(false);
              React.useEffect(() => {
                const controller = new AbortController();
                setFailed(false);
                const attach = () => nativeRuntime.attachExpert(sessionId, controller.signal).catch(() => {
                  if (!controller.signal.aborted) setFailed(true);
                });
                const unsubscribe = nativeRuntime.subscribe(attach);
                attach();
                return () => { controller.abort(); unsubscribe(); };
              }, [sessionId]);
              return failed ? h('button', { type: 'button', className: 'fexp-btn fexp-btn-compact',
                onClick: () => setFailed(false) }, '请用 @ 重新选择专家') : null;
            }));
            if (typeof disposeSummon === 'function') disposers.push(disposeSummon);
            const disposeDock = ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
              name: 'conversation.composer.dock', id: 'forge-experts-native-status', order: 25,
            }, (props = {}) => NativeSubmissionDock(props, nativeRuntime)));
            if (typeof disposeDock === 'function') disposers.push(disposeDock);
          } else {
            const WrappedTaskCard = wrapWithErrorBoundary(ExpertTaskStatusCard, '任务卡片加载失败');
            const disposeTaskCard = ctx.slots.inject('chat.taskCard', () => ctx.slots.register({
              name: 'chat.taskCard',
              id: 'forge-experts-task-card',
              order: 25,
              label: () => '专家任务状态',
            }, WrappedTaskCard));
            if (typeof disposeTaskCard === 'function') disposers.push(disposeTaskCard);
          }

          // 新建会话非阻塞专家选择器（§3.7）：仅在隔离预览或生产委派启用时注册到模型选择器左侧。
          if (pickerEnabled) {
            const isStreamReady = () => streamState.ready;
            const BoundExpertPicker = wrapWithErrorBoundary((props) => h(ExpertSessionPicker, {
              ...(props ?? {}),
              dispatchEnabled,
              isStreamReady,
              onOpenSettings: props?.onOpenSettings ?? openDirectory,
            }), '委派选择器加载失败');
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
          pluginDisposed = true;
          unmountFallbackDirectory();
          overlayListeners.clear();
          disposeSessionTaskStore();
          for (const dispose of disposers.splice(0)) {
            try { dispose(); } catch { /* best effort */ }
          }
        });
      },
    };
  },
});
