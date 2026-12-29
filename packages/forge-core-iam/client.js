window.__ModuleLoader__.load({
  id: '@heluo/forge-core-iam',
  factory(require) {
    // 分区索引（锚点只标职责、不写行号；新增逻辑落到既有分区，跨区改动在评审里说明）
    // 1 包装与共享常量 / 2 样式表 / 3 图标与纯工具 / 4 状态标签 / 5 HTTP 封装
    // 6 网关状态与徽章 / 7 登录窗口 / 8 本地存储 / 9 错误文案 / 10 诊断快照
    // 11 会话轮询 / 12 卡片与旅程条 / 13 模型卡与缓存 / 14 面板 / 15 启动器
    // 16 未登录横幅与引导 / 17 出口
    // §1 包装与共享常量
    const React = require('react');
    const h = React.createElement;
    const ONBOARDING_KEY = 'forge-iam.onboarding.v1';
    const MODEL_OPTIONS_KEY = 'forge-iam.model-options.v1';
    const USER_AVATAR_KEY = 'forge-iam.user-avatar.v1';
    const REQUEST_HEADERS = { 'x-forge-iam-request': '1', 'content-type': 'application/json' };
    // Use the host palette so the embedded controls follow light and dark themes.
    const inputStyle = {
      boxSizing: 'border-box', minWidth: 0, height: 32, padding: '0 10px',
      border: '0.5px solid var(--dsw-alias-border-l4)', borderRadius: 'var(--dsw-radius-md)',
      background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)', font: 'inherit', fontSize: 13,
    };
    const secondaryButton = {
      boxSizing: 'border-box', height: 32, minHeight: 32, padding: '0 12px',
      border: '0.5px solid var(--dsw-alias-border-l3)', borderRadius: 'var(--dsw-radius-md)',
      background: 'transparent', color: 'var(--dsw-alias-label-primary)',
      font: 'inherit', fontSize: 13, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 4,
    };
    const primaryButton = {
      ...secondaryButton, border: 'none',
      background: 'var(--dsw-alias-button-primary-fill)', color: 'var(--dsw-alias-label-primary-foreground)',
    };
    const fieldLabel = { display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, fontSize: 13 };
    // 界面常量不随数据变化，模块级直接引用；不作为渲染入参传递。
    const muted = { color: 'var(--dsw-alias-label-secondary)', font: 'var(--dsw-font-xxs-12)' };
    const button = secondaryButton;
    // §2 样式表（全部 CSS 走 interactionStyles）
    const interactionStyles = `
      .forge-iam-ui {
        --fiam-primary: var(--dsw-alias-state-business-primary, #2563eb);
        --fiam-success: var(--dsw-alias-state-success-primary, #10b981);
        --fiam-warn: var(--dsw-alias-state-warn-primary, #f59e0b);
        --fiam-error: var(--dsw-alias-state-error-primary, #ef4444);
      }
      .forge-iam-ui button:not(:disabled), .forge-iam-ui a {
        cursor: pointer;
        transition: background-color 0.14s ease, border-color 0.14s ease, transform 0.08s ease, box-shadow 0.14s ease, opacity 0.14s ease;
      }
      .forge-iam-ui button:not(:disabled):hover {
        background-color: var(--dsw-alias-button-floating-hover, rgba(255, 255, 255, 0.08));
        border-color: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.24));
      }
      .forge-iam-ui button.forge-iam-primary:not(:disabled):hover { background-color: var(--dsw-alias-button-primary-hover); opacity: 0.94; }
      .forge-iam-ui button:not(:disabled):active { filter: brightness(.9); transform: translateY(1px) scale(0.985); }
      .forge-iam-ui a { color: var(--dsw-alias-state-business-primary); text-decoration: none; }
      .forge-iam-ui a:hover { text-decoration: underline; text-decoration-thickness: 1.5px; text-underline-offset: 3px; }
      .forge-iam-ui input:not(:disabled):hover { border-color: var(--dsw-alias-border-l3); }
      .forge-iam-ui input:focus { outline: none; border-color: var(--dsw-alias-state-business-primary); box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 15%, transparent); }
      .forge-iam-ui :is(button, a):focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: 2px; }
      .forge-iam-ui :is(button, input):disabled { cursor: not-allowed; opacity: .55; }
      .fiam-personal-fold {
        box-sizing: border-box; width: 100%; height: auto; min-height: 40px; margin-top: 12px;
        display: flex; align-items: center; justify-content: flex-start;
        padding: 10px 16px; font: var(--dsw-font-s-14); text-align: left;
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-settings-card-fill);
        border: 0.5px dashed var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-xl);
      }
      .fiam-details { margin-top: 8px; font: var(--dsw-font-xxs-12); color: var(--dsw-alias-label-secondary); }
      .fiam-details > summary { cursor: pointer; padding: 2px 0; transition: color 0.14s ease, opacity 0.1s ease; }
      .fiam-details > summary:hover { color: var(--dsw-alias-label-primary); }
      .fiam-details > summary:active { opacity: 0.78; }
      .fiam-issues { display: flex; flex-direction: column; gap: 6px; }
      @media (prefers-reduced-motion: reduce) { .forge-iam-ui button:active { transform: none; } }

      .fiam-card {
        box-sizing: border-box;
        background: var(--dsw-alias-settings-card-fill);
        border: 0.5px solid var(--dsw-alias-settings-card-stroke);
        border-radius: var(--dsw-radius-xl);
        padding: 14px 16px;
        margin-top: 12px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        transition: border-color 0.15s ease;
      }
      .fiam-card:hover { border-color: var(--dsw-alias-border-l3); }
      .fiam-card-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 2px;
      }
      .fiam-card-title-group {
        display: flex;
        align-items: center;
        gap: 10px;
        min-width: 0;
      }
      .fiam-card-title {
        font-size: 15px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary);
        line-height: 22px;
      }
      .fiam-card-subtitle {
        font-size: var(--dsw-font-xxs-12);
        color: var(--dsw-alias-label-tertiary);
        line-height: 18px;
        margin-top: 1px;
      }
      .fiam-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        padding: 1px 8px;
        border-radius: var(--dsw-radius-xs, 4px);
        font-size: var(--dsw-font-xxs-11);
        font-weight: 500;
        line-height: 16px;
        white-space: nowrap;
        flex-shrink: 0;
        border: 0.5px solid transparent;
      }
      .fiam-badge-dot {
        width: 6px;
        height: 6px;
        border-radius: 50%;
        flex-shrink: 0;
      }
      .fiam-badge-success {
        background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
        color: var(--dsw-alias-state-success-primary);
        border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 22%, transparent);
      }
      .fiam-badge-success .fiam-badge-dot { background: var(--dsw-alias-state-success-primary); }
      .fiam-badge-idle {
        background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.04));
        color: var(--dsw-alias-label-secondary);
        border-color: var(--dsw-alias-border-l4);
      }
      .fiam-badge-idle .fiam-badge-dot { background: var(--dsw-alias-label-tertiary, #9ca3af); }
      .fiam-badge-authenticating {
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
        color: var(--dsw-alias-state-business-primary);
        border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 22%, transparent);
      }
      .fiam-badge-authenticating .fiam-badge-dot {
        background: var(--dsw-alias-state-business-primary);
        animation: fiam-pulse 1.4s ease-in-out infinite;
      }
      .fiam-badge-warn {
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent);
        color: var(--dsw-alias-state-warn-primary);
        border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 22%, transparent);
      }
      .fiam-badge-warn .fiam-badge-dot { background: var(--dsw-alias-state-warn-primary); }
      .fiam-badge-error {
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
        color: var(--dsw-alias-state-error-primary);
        border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 22%, transparent);
      }
      .fiam-badge-error .fiam-badge-dot { background: var(--dsw-alias-state-error-primary); }
      @keyframes fiam-pulse {
        0%, 100% { opacity: 1; transform: scale(1); }
        50% { opacity: 0.35; transform: scale(0.85); }
      }
      .fiam-avatar {
        width: 34px;
        height: 34px;
        border-radius: 50%;
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);
        color: var(--dsw-alias-state-business-primary);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .fiam-callout {
        display: flex;
        align-items: flex-start;
        gap: 8px;
        padding: 10px 12px;
        background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.03));
        border-radius: var(--dsw-radius-sm);
        color: var(--dsw-alias-label-secondary);
        font-size: var(--dsw-font-xxs-12);
        line-height: 18px;
        margin-top: 10px;
      }
      .fiam-callout-icon {
        flex-shrink: 0;
        margin-top: 2px;
        color: var(--dsw-alias-label-tertiary);
      }
      .fiam-notice {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 6px 12px;
        border-radius: var(--dsw-radius-sm);
        font-size: var(--dsw-font-xxs-12);
        line-height: 18px;
        margin-top: 10px;
      }
      .fiam-notice-success {
        background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);
        color: var(--dsw-alias-state-success-primary);
      }
      .fiam-notice-warn {
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);
        color: var(--dsw-alias-state-warn-primary);
      }
      .fiam-notice-error {
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
        color: var(--dsw-alias-state-error-primary);
      }
      .fiam-actions {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin-top: 14px;
      }
      .fiam-spinner {
        width: 20px;
        height: 20px;
        border: 2px solid var(--dsw-alias-border-l3);
        border-top-color: var(--dsw-alias-state-business-primary);
        border-radius: 50%;
        animation: fiam-spin 0.8s linear infinite;
      }
      .fiam-spin {
        animation: fiam-spin 0.8s linear infinite;
      }
      @keyframes fiam-spin {
        to { transform: rotate(360deg); }
      }

      .fiam-model-toolbar {
        position: sticky;
        top: 0;
        z-index: 10;
        background: var(--dsw-alias-settings-card-fill);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding-top: 8px;
        padding-bottom: 8px;
        margin-top: 0;
        margin-bottom: 6px;
        box-shadow: 0 1px 0 var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.06));
      }
      .fiam-model-search {
        flex: 1 1 200px;
        min-width: 0;
        height: 32px;
        box-sizing: border-box;
        border: 0.5px solid var(--dsw-alias-border-l4);
        border-radius: var(--dsw-radius-md);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        padding: 0 10px;
        font-size: 13px;
        line-height: 20px;
      }
      .fiam-model-search:focus {
        border-color: var(--dsw-alias-state-business-primary);
        outline: none;
      }
      .fiam-model-toolbar-controls {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
      }
      .fiam-model-filters {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        padding: 2px;
        background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-module-platform));
        border: 0.5px solid var(--dsw-alias-border-l3);
        border-radius: var(--dsw-radius-md);
        flex-shrink: 0;
      }
      .fiam-model-filters .fiam-chip {
        padding: 3px 10px;
        border-radius: var(--dsw-radius-sm);
        font-size: var(--dsw-font-xxs-12);
        line-height: 18px;
        border: none;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .fiam-model-filters .fiam-chip:hover {
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-interactive-bg-hover);
      }
      .fiam-model-filters .fiam-chip:active {
        transform: scale(0.97);
      }
      .fiam-model-filters .fiam-chip-active {
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        font-weight: 500;
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
      }
      .fiam-batch-btn {
        border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 30%, var(--dsw-alias-border-l3)) !important;
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, var(--dsw-alias-bg-layer-1)) !important;
        color: var(--dsw-alias-state-business-primary) !important;
        font-weight: 500;
      }
      .fiam-batch-btn:hover {
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 15%, var(--dsw-alias-bg-layer-1)) !important;
      }
      .fiam-unsaved-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 8px 12px;
        margin: 4px 0 8px 0;
        border-radius: var(--dsw-radius-md, 8px);
        background: color-mix(in srgb, var(--dsw-alias-state-warning-primary, #e6a23c) 10%, var(--dsw-alias-bg-layer-1));
        border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warning-primary, #e6a23c) 35%, transparent);
      }
      .fiam-model-list {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-top: 8px;
        margin-bottom: 6px;
        min-height: 0;
      }
      .fiam-model-item {
        border: 0.5px solid var(--dsw-alias-border-l4);
        border-radius: var(--dsw-radius-lg);
        background: var(--dsw-alias-bg-layer-1);
        overflow: hidden;
        transition: border-color 0.15s ease, box-shadow 0.15s ease;
        flex-shrink: 0;
      }
      .fiam-model-item:hover {
        border-color: var(--dsw-alias-border-l3);
      }
      .fiam-model-item.fiam-model-item-manual {
        border-left: 2.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 55%, transparent);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 3%, var(--dsw-alias-bg-layer-1));
      }
      .fiam-badge-manual {
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
        color: var(--dsw-alias-state-business-primary);
        border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 28%, transparent);
      }
      .fiam-model-item.fiam-model-item-expanded {
        margin-top: 6px;
        margin-bottom: 14px;
        border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 24%, var(--dsw-alias-border-l3));
        box-shadow: 0 1px 4px rgba(0, 0, 0, 0.12);
        border-radius: var(--dsw-radius-lg, 8px);
      }
      .fiam-model-item.fiam-model-item-expanded > .fiam-model-row {
        background: var(--dsw-alias-bg-layer-1);
        border-bottom: 0.5px solid var(--dsw-alias-border-l3);
      }
      .fiam-model-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 9px 12px;
        gap: 12px;
        min-height: 46px;
      }
      .fiam-model-info {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
        flex: 1 1 auto;
      }
      .fiam-model-header-line {
        display: flex;
        align-items: center;
        gap: 7px;
        min-width: 0;
        flex-wrap: nowrap;
      }
      .fiam-model-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        flex-shrink: 0;
        display: inline-block;
      }
      .fiam-model-dot-enabled {
        background: var(--dsw-alias-state-success-primary);
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-success-primary) 18%, transparent);
      }
      .fiam-model-dot-disabled {
        background: var(--dsw-alias-label-dimmed, var(--dsw-alias-border-l3));
      }
      .fiam-model-name {
        font-weight: 600;
        font-size: 13px;
        color: var(--dsw-alias-label-primary);
        line-height: 19px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        min-width: 0;
        flex: 0 1 auto;
        max-width: 380px;
        letter-spacing: -0.01em;
      }
      .fiam-model-header-line .fiam-badge {
        flex-shrink: 0;
        white-space: nowrap;
      }
      .fiam-model-meta-line {
        display: flex;
        align-items: center;
        gap: 5px;
        flex-wrap: nowrap;
        min-width: 0;
        line-height: 16px;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fiam-model-meta-status,
      .fiam-model-meta-spec,
      .fiam-model-meta-item,
      .fiam-model-meta-id {
        font-size: 11px;
        color: var(--dsw-alias-label-tertiary);
        white-space: nowrap;
        flex-shrink: 0;
      }
      .fiam-model-meta-sep {
        color: var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.18));
        font-size: 10px;
        line-height: 1;
        user-select: none;
        flex-shrink: 0;
      }
      .fiam-model-meta-id {
        font-family: var(--ds-font-family-code, monospace);
        opacity: 0.8;
      }
      .fiam-model-advanced {
        padding: 14px 16px 16px 16px;
        border-top: none;
        background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-module-platform));
        display: flex;
        flex-direction: column;
        gap: 14px;
      }
      .fiam-field-full {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }
      .fiam-field-grid-spec {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
        gap: 14px;
      }
      .fiam-field-col {
        display: flex;
        flex-direction: column;
        gap: 5px;
        min-width: 0;
      }
      .fiam-field-title {
        font-size: 12px;
        font-weight: 500;
        color: var(--dsw-alias-label-secondary);
        line-height: 18px;
      }
      .fiam-field-hint {
        font-size: 11px;
        color: var(--dsw-alias-label-tertiary);
        line-height: 15px;
      }
      .fiam-field-section-title {
        font-size: 12px;
        font-weight: 500;
        color: var(--dsw-alias-label-secondary);
        line-height: 18px;
      }
      .fiam-help-wrap {
        position: relative;
        display: inline-flex;
        align-items: center;
        vertical-align: middle;
      }
      .fiam-help-btn {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 15px;
        height: 15px;
        border-radius: 50%;
        border: 1px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.15));
        background: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04));
        color: var(--dsw-alias-label-tertiary, #888);
        font-size: 10px;
        font-weight: 600;
        line-height: 1;
        padding: 0;
        margin-left: 5px;
        cursor: help;
        transition: all 0.15s ease;
        user-select: none;
        box-sizing: border-box;
      }
      .fiam-help-btn:hover,
      .fiam-help-btn:focus-visible {
        color: var(--dsw-alias-state-business-primary, #1890ff);
        border-color: var(--dsw-alias-state-business-primary, #1890ff);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);
        outline: none;
      }
      .fiam-help-popover {
        position: absolute;
        bottom: calc(100% + 6px);
        left: -8px;
        width: max-content;
        max-width: 260px;
        padding: 6px 10px;
        border-radius: var(--dsw-radius-sm, 6px);
        background: var(--dsw-alias-bg-layer-1, #24292f);
        color: var(--dsw-alias-label-primary, #fff);
        font-size: 11px;
        font-weight: 400;
        line-height: 1.45;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.16);
        border: 0.5px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.15));
        pointer-events: none;
        opacity: 0;
        visibility: hidden;
        transition: opacity 0.15s ease, transform 0.15s ease;
        z-index: 100;
        white-space: normal;
        text-align: left;
      }
      .fiam-help-popover::after {
        content: '';
        position: absolute;
        top: 100%;
        left: 12px;
        border-width: 4px;
        border-style: solid;
        border-color: var(--dsw-alias-bg-layer-1, #24292f) transparent transparent transparent;
      }
      .fiam-help-wrap:hover .fiam-help-popover,
      .fiam-help-wrap:focus-within .fiam-help-popover {
        opacity: 1;
        visibility: visible;
        transform: translateY(-2px);
      }
      .fiam-checkbox-group {
        display: flex;
        align-items: center;
        gap: 16px;
        flex-wrap: wrap;
        margin-top: 2px;
      }
      .fiam-checkbox-item {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: var(--dsw-font-xs-13);
        color: var(--dsw-alias-label-primary);
        cursor: pointer;
      }
      .fiam-checkbox-item input[type="checkbox"] {
        cursor: pointer;
        width: 14px;
        height: 14px;
        accent-color: var(--dsw-alias-state-business-primary);
      }
      .fiam-reasoning-chips {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
        margin-top: 2px;
      }
      .fiam-chip {
        padding: 3px 10px;
        border-radius: var(--dsw-radius-sm, 6px);
        font-size: var(--dsw-font-xxs-12);
        line-height: 18px;
        border: 0.5px solid var(--dsw-alias-border-l3);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .fiam-chip:hover {
        border-color: var(--dsw-alias-border-l2);
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-interactive-bg-hover);
      }
      .fiam-chip-active {
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);
        border-color: var(--dsw-alias-state-business-primary);
        color: var(--dsw-alias-state-business-primary);
        font-weight: 500;
      }
      .fiam-model-advanced-actions {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 10px;
        margin-top: 6px;
        padding-top: 12px;
        border-top: 0.5px solid var(--dsw-alias-border-l3);
        flex-wrap: wrap;
      }
      .fiam-model-actions-left {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .fiam-model-actions-right {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .fiam-journey-bar {
        position: relative;
        display: flex;
        align-items: center;
        gap: 0;
        margin-bottom: 8px;
        padding: 6px;
        border-radius: var(--dsw-radius-lg, 12px);
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l3);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.02);
      }
      .fiam-journey-step {
        position: relative;
        display: flex;
        align-items: center;
        gap: 10px;
        flex: 1;
        min-width: 0;
        padding: 8px 12px;
        border-radius: var(--dsw-radius-md, 8px);
        border: 1px solid transparent;
        background: transparent;
        transition: background-color 0.16s ease, border-color 0.16s ease, transform 0.08s ease, box-shadow 0.16s ease;
      }
      .fiam-journey-step-clickable {
        cursor: pointer;
      }
      .fiam-journey-step-clickable:hover {
        border-color: var(--dsw-alias-border-l2, rgba(255, 255, 255, 0.2));
        background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover, rgba(255, 255, 255, 0.06)) 85%, transparent);
      }
      .fiam-journey-step-clickable:active {
        transform: translateY(1px) scale(0.985);
        filter: brightness(0.93);
      }
      .fiam-journey-step-clickable:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 2px;
      }
      .fiam-journey-step-static {
        cursor: default;
        border-color: transparent !important;
        background: transparent !important;
        box-shadow: none !important;
      }
      .fiam-journey-step + .fiam-journey-step {
        margin-left: 4px;
      }
      .fiam-journey-step-done {
        background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 5%, transparent);
      }
      .fiam-journey-step-active {
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, var(--dsw-alias-bg-layer-1));
        border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 30%, transparent);
        box-shadow: 0 2px 8px color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);
      }
      .fiam-journey-step-warn {
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 8%, var(--dsw-alias-bg-layer-1));
        border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 32%, transparent);
      }
      .fiam-journey-icon {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        border-radius: 50%;
        flex-shrink: 0;
        font-size: 11px;
        font-weight: 700;
        transition: all 0.2s ease;
      }
      .fiam-journey-icon-done {
        background: var(--dsw-alias-state-success-primary);
        color: #fff;
        box-shadow: 0 2px 6px color-mix(in srgb, var(--dsw-alias-state-success-primary) 35%, transparent);
      }
      .fiam-journey-icon-active {
        background: var(--dsw-alias-state-business-primary);
        color: #fff;
        box-shadow: 0 2px 6px color-mix(in srgb, var(--dsw-alias-state-business-primary) 35%, transparent);
      }
      .fiam-journey-icon-warn {
        background: var(--dsw-alias-state-warn-primary);
        color: #fff;
        box-shadow: 0 2px 6px color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent);
      }
      .fiam-journey-icon-idle {
        background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.05));
        color: var(--dsw-alias-label-tertiary);
        border: 0.5px solid var(--dsw-alias-border-l3);
      }
      .fiam-journey-content {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 6px;
        flex: 1;
        min-width: 0;
      }
      .fiam-journey-title {
        font-size: 13px;
        font-weight: 600;
        letter-spacing: -0.01em;
        color: var(--dsw-alias-label-primary);
        white-space: nowrap;
      }
      .fiam-journey-pill {
        font-size: 11px;
        font-weight: 500;
        padding: 2px 8px;
        border-radius: 9999px;
        line-height: 1.3;
        white-space: nowrap;
        flex-shrink: 0;
      }
      .fiam-journey-pill-done {
        color: var(--dsw-alias-state-success-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent);
      }
      .fiam-journey-pill-active {
        color: var(--dsw-alias-state-business-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);
      }
      .fiam-journey-pill-warn {
        color: var(--dsw-alias-state-warn-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent);
      }
      .fiam-journey-pill-idle {
        color: var(--dsw-alias-label-tertiary);
        background: color-mix(in srgb, var(--dsw-alias-label-tertiary) 8%, transparent);
      }
      .fiam-journey-arrow {
        display: flex;
        align-items: center;
        justify-content: center;
        color: var(--dsw-alias-label-tertiary);
        opacity: 0.45;
        flex-shrink: 0;
        margin: 0 -2px;
      }
      .fiam-meta-grid {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px 16px;
        padding: 10px 14px;
        background: var(--dsw-alias-bg-layer-2, var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.02)));
        border: 0.5px solid var(--dsw-alias-border-l4);
        border-radius: var(--dsw-radius-md, 8px);
      }
      .fiam-meta-item {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: var(--dsw-font-xxs-12);
        color: var(--dsw-alias-label-secondary);
        line-height: 18px;
        min-width: 0;
      }
      .fiam-auth-progress {
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 10px;
        padding: 10px 14px;
        border-radius: var(--dsw-radius-md, 8px);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, var(--dsw-alias-bg-layer-1));
        border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 26%, transparent);
        font-size: var(--dsw-font-xxs-12);
        color: var(--dsw-alias-label-primary);
      }
      .fiam-search-wrap {
        position: relative;
        flex: 1 1 200px;
        min-width: 0;
        display: flex;
        align-items: center;
      }
      .fiam-search-wrap .fiam-model-search {
        width: 100%;
        padding-right: 28px;
      }
      .fiam-search-clear {
        position: absolute;
        right: 6px;
        width: 20px;
        height: 20px;
        border: none;
        border-radius: 50%;
        background: transparent;
        color: var(--dsw-alias-label-tertiary);
        font-size: 13px;
        line-height: 1;
        padding: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
      }
      .fiam-search-clear:hover {
        color: var(--dsw-alias-label-primary);
        background: var(--dsw-alias-interactive-bg-hover);
      }
      .fiam-banner {
        position: fixed;
        top: 12px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 900;
        pointer-events: auto;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-wrap: wrap;
        gap: 8px;
        box-sizing: border-box;
        width: max-content;
        max-width: calc(100vw - 24px);
        padding: 6px 14px;
        border-radius: 999px;
        background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--dsw-alias-border-l2);
        color: var(--dsw-alias-label-primary);
        box-shadow: var(--dsw-elevation-prominent);
        font: var(--dsw-font-xs-13);
        backdrop-filter: blur(16px);
      }
      @supports (left: anchor(--forge-iam-conversation center, 50%)) {
        [data-conversation-content][data-conversation-region="chat"] {
          anchor-name: --forge-iam-conversation;
        }
        .fiam-banner {
          left: anchor(--forge-iam-conversation center, 50%);
          max-width: min(calc(100vw - 24px), calc(anchor-size(--forge-iam-conversation width, 100vw) - 24px));
        }
      }
      .fiam-onboarding-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin-bottom: 14px;
      }
      .fiam-onboarding-brand {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        font-size: 13px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary);
      }
      .fiam-onboarding-stepper {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 8px;
        margin-bottom: 22px;
      }
      .fiam-onboarding-key-wrap {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .fiam-onboarding-key-wrap input {
        flex: 1 1 auto;
      }
      .fiam-onboarding-console-card {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px 12px;
        flex-wrap: wrap;
        padding: 12px 14px;
        border-radius: var(--dsw-radius-md, 8px);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 7%, var(--dsw-alias-bg-layer-1));
        border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 26%, transparent);
      }
      .fiam-onboarding-console-card-stacked {
        flex-direction: column;
        align-items: stretch;
        gap: 10px;
      }
      .fiam-onboarding-console-header {
        display: flex;
        align-items: flex-start;
        gap: 9px;
        min-width: 0;
        flex: 1 1 200px;
      }
      .fiam-onboarding-console-icon {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 24px;
        height: 24px;
        border-radius: var(--dsw-radius-sm, 6px);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 13%, var(--dsw-alias-bg-layer-1));
        color: var(--dsw-alias-state-business-primary);
        flex-shrink: 0;
        margin-top: 1px;
      }
      .fiam-onboarding-console-text {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
        flex: 1 1 auto;
      }
      .fiam-onboarding-console-title {
        font-size: 13px;
        font-weight: 600;
        color: var(--dsw-alias-label-primary);
        line-height: 18px;
      }
      .fiam-onboarding-console-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        flex-shrink: 0;
      }
      .fiam-onboarding-console-actions-dual {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(176px, 1fr));
        gap: 8px;
        width: 100%;
      }
      .fiam-onboarding-console-link {
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 32px;
        padding: 0 12px;
        border-radius: var(--dsw-radius-md, 8px);
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 42%, var(--dsw-alias-border-l3));
        color: var(--dsw-alias-state-business-primary);
        font-size: 12px;
        font-weight: 600;
        white-space: nowrap;
        flex-shrink: 0;
        text-decoration: none;
      }
      .fiam-onboarding-console-link:hover {
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, var(--dsw-alias-bg-layer-1));
        border-color: var(--dsw-alias-state-business-primary);
        text-decoration: none;
      }
      .fiam-onboarding-guide-link {
        box-sizing: border-box;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        height: 32px;
        padding: 0 12px;
        border-radius: var(--dsw-radius-md, 8px);
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l3);
        color: var(--dsw-alias-label-primary);
        font-size: 12px;
        font-weight: 500;
        white-space: nowrap;
        flex-shrink: 0;
        text-decoration: none;
      }
      .fiam-onboarding-guide-link:hover {
        background: var(--dsw-alias-button-floating-hover, rgba(0, 0, 0, 0.05));
        border-color: var(--dsw-alias-border-l2);
        text-decoration: none;
      }
      .fiam-onboarding-console-link:focus-visible,
      .fiam-onboarding-guide-link:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 2px;
      }
      .fiam-onboarding-console-actions-dual > * {
        width: 100%;
        min-width: 0;
      }
      .fiam-onboarding-model-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-height: 180px;
        overflow-y: auto;
      }
      .fiam-onboarding-model-card {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        width: 100%;
        box-sizing: border-box;
        padding: 8px 12px;
        border-radius: var(--dsw-radius-md, 8px);
        border: 0.5px solid var(--dsw-alias-border-l3);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        text-align: left;
        cursor: pointer;
      }
      .fiam-onboarding-model-card.is-default {
        border-color: var(--dsw-alias-state-business-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, var(--dsw-alias-bg-layer-1));
      }
      .fiam-onboarding-prompts {
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .fiam-onboarding-prompt-card {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        width: 100%;
        box-sizing: border-box;
        padding: 8px 12px;
        border-radius: var(--dsw-radius-md, 8px);
        border: 0.5px solid var(--dsw-alias-border-l3);
        background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.02));
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 12px;
        line-height: 18px;
        text-align: left;
        cursor: pointer;
      }
      .fiam-onboarding-step-item {
        display: flex;
        flex-direction: column;
        gap: 6px;
        min-width: 0;
      }
      .fiam-onboarding-step-bar {
        height: 4px;
        border-radius: 999px;
        background: var(--dsw-alias-border-l3);
        transition: background-color 0.2s ease;
      }
      .fiam-onboarding-step-bar.done {
        background: var(--dsw-alias-state-success-primary);
      }
      .fiam-onboarding-step-bar.active {
        background: var(--dsw-alias-button-primary-fill);
      }
      .fiam-onboarding-step-label {
        display: flex;
        align-items: center;
        gap: 4px;
        font-size: var(--dsw-font-xxs-12);
        color: var(--dsw-alias-label-tertiary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fiam-onboarding-step-label.active {
        color: var(--dsw-alias-label-primary);
        font-weight: 600;
      }
      .fiam-onboarding-step-label.done {
        color: var(--dsw-alias-state-success-primary);
        font-weight: 500;
      }
      .fiam-onboarding-preview {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-top: 16px;
        padding: 12px 14px;
        border-radius: var(--dsw-radius-md, 8px);
        background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.02));
        border: 0.5px solid var(--dsw-alias-border-l3);
      }
      .fiam-onboarding-preview-row {
        display: flex;
        align-items: center;
        gap: 10px;
        font-size: var(--dsw-font-xxs-12);
        color: var(--dsw-alias-label-secondary);
        line-height: 18px;
      }
      .fiam-onboarding-preview-num {
        width: 20px;
        height: 20px;
        border-radius: 50%;
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);
        color: var(--dsw-alias-state-business-primary);
        font-size: 11px;
        font-weight: 600;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
      .fiam-onboarding-summary {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-top: 16px;
        padding: 12px 14px;
        border-radius: var(--dsw-radius-md, 8px);
        background: var(--dsw-alias-bg-layer-2, rgba(0, 0, 0, 0.02));
        border: 0.5px solid var(--dsw-alias-border-l3);
      }
      .fiam-onboarding-summary-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        font-size: var(--dsw-font-xxs-12);
        line-height: 18px;
      }
      .fiam-model-row-actions {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }
      .fiam-quick-btn {
        box-sizing: border-box;
        min-height: 26px;
        height: 26px;
        padding: 0 10px;
        border-radius: var(--dsw-radius-sm, 6px);
        font-size: 12px;
        font-weight: 500;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        flex-shrink: 0;
      }
      .fiam-capacity-presets {
        display: grid;
        grid-template-columns: repeat(5, 1fr);
        gap: 5px;
        margin-top: 4px;
      }
      .fiam-preset-pill {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        padding: 2px 2px;
        border-radius: var(--dsw-radius-xs, 4px);
        font-size: 11px;
        line-height: 16px;
        border: 0.5px solid var(--dsw-alias-border-l4);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        transition: all 0.12s ease;
        white-space: nowrap;
        min-width: 0;
        text-align: center;
      }
      .fiam-preset-pill:hover:not(:disabled) {
        border-color: var(--dsw-alias-border-l2);
        color: var(--dsw-alias-label-primary);
      }
      .fiam-preset-pill-active {
        border-color: var(--dsw-alias-state-business-primary);
        color: var(--dsw-alias-state-business-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
        font-weight: 500;
      }
      .fiam-preset-pill:disabled,
      .fiam-preset-pill-disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .fiam-reasoning-bounds {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
        gap: 12px;
        margin-top: 4px;
        padding: 10px 12px;
        border-radius: var(--dsw-radius-md, 8px);
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l4);
      }
      .fiam-select {
        box-sizing: border-box;
        height: 32px;
        width: 100%;
        min-width: 0;
        padding: 0 10px;
        border: 0.5px solid var(--dsw-alias-border-l3);
        border-radius: var(--dsw-radius-sm, 6px);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        font: inherit;
        font-size: 13px;
        cursor: pointer;
      }
      .fiam-select:focus {
        outline: none;
        border-color: var(--dsw-alias-state-business-primary);
      }

      /* Launcher in sidebar footArea — 小原守护底座与控制台菜单 */
      @keyframes fiam-menu-in {
        from { opacity: 0; transform: translateY(6px) scale(0.985); }
        to { opacity: 1; transform: translateY(0) scale(1); }
      }
      .fiam-launcher-root {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 4px;
        width: 100%;
        min-width: 0;
        box-sizing: border-box;
        border-radius: var(--dsw-radius-lg, 12px);
        padding: 4px;
        background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 72%, transparent);
        border: 0.5px solid var(--dsw-alias-border-l3);
        user-select: none;
        -webkit-user-select: none;
        transition: border-color 180ms ease, box-shadow 180ms ease, background-color 180ms ease;
      }
      .fiam-launcher-root:hover,
      .fiam-launcher-root[data-menu-open='true'] {
        background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 94%, var(--dsw-alias-state-business-primary) 4%);
        border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 30%, var(--dsw-alias-border-l2));
        box-shadow: 0 4px 14px rgba(15, 46, 116, 0.08);
      }
      .fiam-launcher-btn {
        display: flex;
        align-items: center;
        gap: 9px;
        flex: 1;
        min-width: 0;
        border: none;
        background: transparent;
        padding: 3px 5px;
        border-radius: var(--dsw-radius-md, 8px);
        color: var(--dsw-alias-label-primary);
        font: var(--dsw-font-xs-13);
        text-align: left;
        cursor: pointer;
        transition: background-color 160ms ease;
      }
      .fiam-launcher-btn:hover {
        background-color: var(--dsw-alias-button-floating-hover, rgba(0, 0, 0, 0.04));
      }
      .fiam-launcher-btn:focus-visible,
      .fiam-launcher-gear:focus-visible,
      .fiam-launcher-menu-item:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 1px;
      }
      .fiam-launcher-rail {
        justify-content: center;
        padding: 0;
        background: transparent;
        border-color: transparent;
        box-shadow: none;
      }
      .fiam-launcher-rail:hover,
      .fiam-launcher-rail[data-menu-open='true'] {
        background: transparent;
        border-color: transparent;
        box-shadow: none;
      }
      .fiam-launcher-rail .fiam-launcher-btn {
        justify-content: center;
        padding: 2px;
        flex: none;
        width: 38px;
        height: 38px;
        border-radius: 11px;
      }
      .fiam-launcher-avatar-wrap {
        position: relative;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 32px;
        height: 32px;
        border-radius: 9px;
        flex-shrink: 0;
        transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1), filter 220ms ease;
      }
      .fiam-launcher-btn:hover .fiam-launcher-avatar-wrap {
        transform: translateY(-0.5px) scale(1.04);
      }
      .fiam-launcher-rail .fiam-launcher-avatar-wrap {
        width: 34px;
        height: 34px;
        border-radius: 10px;
      }
      .fiam-launcher-account-avatar {
        box-shadow: 0 2px 8px color-mix(in srgb, var(--dsw-alias-state-business-primary) 26%, transparent);
      }
      .fiam-mosaic-avatar {
        display: block;
        border-radius: 26%;
        flex-shrink: 0;
        transition: filter 220ms ease, opacity 220ms ease, transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
        box-shadow: inset 0 0 0 0.5px color-mix(in srgb, var(--dsw-alias-border-l2) 45%, transparent);
      }
      .fiam-mosaic-avatar-circle {
        border-radius: 50%;
      }
      .fiam-custom-avatar {
        object-fit: cover;
        background: var(--dsw-alias-bg-layer-2);
      }
      .fiam-mosaic-avatar-muted {
        filter: saturate(0.32) brightness(0.96);
        opacity: 0.8;
      }
      .fiam-launcher-btn:hover .fiam-mosaic-avatar-muted {
        filter: none;
        opacity: 1;
      }
      .fiam-launcher-dot {
        position: absolute;
        bottom: -2px;
        right: -2px;
        width: 8px;
        height: 8px;
        border-radius: 50%;
        border: 2px solid var(--dsw-alias-bg-layer-1, #fff);
        box-sizing: border-box;
      }
      .fiam-launcher-dot.idle {
        background: var(--dsw-alias-label-tertiary, #9ca3af);
      }
      .fiam-launcher-dot.success {
        background: var(--dsw-alias-state-success-primary, #10b981);
        box-shadow: 0 0 0 1px color-mix(in srgb, var(--dsw-alias-state-success-primary) 28%, transparent);
      }
      .fiam-launcher-dot.warn {
        background: var(--dsw-alias-state-warn-primary, #f59e0b);
      }
      .fiam-launcher-dot.error {
        background: var(--dsw-alias-state-error-primary, #ef4444);
      }
      .fiam-launcher-dot.authenticating {
        background: var(--dsw-alias-state-business-primary, #2563eb);
        animation: fiam-pulse 1.4s ease-in-out infinite;
      }
      .fiam-launcher-details {
        display: flex;
        flex-direction: column;
        min-width: 0;
        flex: 1;
        gap: 2px;
        line-height: 1.2;
      }
      .fiam-launcher-title {
        font-weight: 600;
        font-size: var(--dsw-font-xs-13);
        color: var(--dsw-alias-label-primary);
        letter-spacing: -0.01em;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fiam-launcher-subtitle {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: var(--dsw-font-xxs-11, 11px);
        color: var(--dsw-alias-label-secondary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fiam-launcher-sep {
        width: 0.5px;
        height: 18px;
        background: var(--dsw-alias-border-l3);
        flex-shrink: 0;
      }
      .fiam-launcher-gear {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 30px;
        height: 30px;
        border-radius: var(--dsw-radius-md, 8px);
        border: none;
        background: transparent;
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        flex-shrink: 0;
        transition: color 160ms ease, background-color 160ms ease;
      }
      .fiam-launcher-gear svg {
        transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      .fiam-launcher-gear:hover {
        background: var(--dsw-alias-button-floating-hover, rgba(0, 0, 0, 0.05));
        color: var(--dsw-alias-label-primary);
      }
      .fiam-launcher-gear:hover svg {
        transform: rotate(30deg);
      }
      .fiam-launcher-menu {
        position: fixed;
        bottom: 72px;
        left: 12px;
        right: auto;
        width: 356px;
        max-width: min(364px, calc(100vw - 24px));
        max-height: calc(100vh - 24px);
        overflow-y: auto;
        overscroll-behavior: contain;
        box-sizing: border-box;
        background: var(--dsw-alias-bg-layer-2);
        border: 0.5px solid var(--dsw-alias-border-l3);
        border-radius: var(--dsw-radius-xl, 18px);
        box-shadow: var(--dsw-elevation-prominent, 0 18px 44px -10px color-mix(in srgb, var(--dsw-alias-label-primary) 20%, transparent), 0 4px 12px color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent));
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        z-index: 1200;
        font: var(--dsw-font-xs-13);
        color: var(--dsw-alias-label-primary);
        backdrop-filter: blur(20px);
        transform-origin: bottom left;
        animation: fiam-menu-in 180ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      .fiam-launcher-menu-header {
        display: flex;
        align-items: center;
        gap: 11px;
        padding: 12px 14px;
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l4);
        border-radius: var(--dsw-radius-lg, 13px);
        box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent);
      }
      .fiam-launcher-header-avatar-btn {
        position: relative;
        border: none;
        padding: 0;
        background: transparent;
        cursor: pointer;
        border-radius: 50%;
        flex-shrink: 0;
        display: inline-flex;
        transition: transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
      }
      .fiam-launcher-header-avatar-btn:hover {
        transform: scale(1.04);
      }
      .fiam-launcher-header-avatar-btn:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 2px;
      }
      .fiam-launcher-header-edit-dot {
        position: absolute;
        right: -2px;
        bottom: -2px;
        width: 17px;
        height: 17px;
        border-radius: 50%;
        background: var(--dsw-alias-bg-layer-1);
        border: 1px solid var(--dsw-alias-border-l3);
        color: var(--dsw-alias-label-secondary);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 1px 4px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
        pointer-events: none;
      }
      .fiam-launcher-zodiac-pill {
        border: none;
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);
        color: var(--dsw-alias-state-business-primary);
        font: var(--dsw-font-xxs-12);
        font-size: 11px;
        font-weight: 600;
        padding: 3px 9px;
        border-radius: 999px;
        white-space: nowrap;
        flex-shrink: 0;
        cursor: pointer;
        transition: background-color 140ms ease;
      }
      .fiam-launcher-zodiac-pill:hover {
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent);
      }
      @keyframes fiam-picker-in {
        from { opacity: 0; transform: translateY(-4px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .fiam-sr-only {
        position: absolute;
        width: 1px;
        height: 1px;
        padding: 0;
        margin: -1px;
        overflow: hidden;
        clip: rect(0, 0, 0, 0);
        white-space: nowrap;
        border: 0;
      }
      .fiam-avatar-toggle-chevron {
        color: var(--dsw-alias-label-tertiary);
        flex-shrink: 0;
        transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms ease;
      }
      .fiam-avatar-toggle-chevron.is-open {
        transform: rotate(180deg);
        color: var(--dsw-alias-state-business-primary);
      }
      .fiam-avatar-picker {
        background: var(--dsw-alias-bg-layer-2);
        border: 0.5px solid var(--dsw-alias-border-l4);
        border-radius: var(--dsw-radius-lg, 12px);
        padding: 11px;
        margin: 4px 4px 6px;
        display: flex;
        flex-direction: column;
        gap: 10px;
        animation: fiam-picker-in 160ms cubic-bezier(0.22, 1, 0.36, 1);
        transition: border-color 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
      }
      .fiam-avatar-picker.is-drag-over {
        border: 1px dashed var(--dsw-alias-state-business-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 8%, var(--dsw-alias-bg-layer-2));
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent);
      }
      .fiam-avatar-preview-bar {
        display: flex;
        align-items: center;
        gap: 11px;
        padding: 8px 10px;
        border-radius: var(--dsw-radius-md, 10px);
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l4);
      }
      .fiam-avatar-preview-thumb {
        width: 44px;
        height: 44px;
        border-radius: 12px;
        flex-shrink: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 2px 8px color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent);
      }
      .fiam-avatar-preview-meta {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
        flex: 1;
      }
      .fiam-avatar-preview-title-row {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .fiam-avatar-preview-title {
        font-size: 13px;
        font-weight: 700;
        color: var(--dsw-alias-label-primary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fiam-avatar-preview-badge {
        display: inline-flex;
        align-items: center;
        padding: 1px 6px;
        border-radius: 999px;
        font-size: 10px;
        font-weight: 600;
        line-height: 1.3;
        color: var(--dsw-alias-state-business-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);
        flex-shrink: 0;
      }
      .fiam-avatar-preview-hint {
        font-size: 11px;
        color: var(--dsw-alias-label-secondary);
        line-height: 1.3;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fiam-avatar-grid {
        display: grid;
        grid-template-columns: repeat(4, 1fr);
        gap: 7px;
      }
      .fiam-avatar-option {
        position: relative;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 4px;
        padding: 6px 4px 5px;
        border-radius: var(--dsw-radius-md, 11px);
        border: 1.5px solid transparent;
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-secondary);
        cursor: pointer;
        transition: border-color 140ms ease, transform 130ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 140ms ease, background-color 140ms ease, color 140ms ease;
      }
      .fiam-avatar-option:hover:not(:disabled) {
        border-color: var(--dsw-alias-border-l2);
        color: var(--dsw-alias-label-primary);
        transform: translateY(-1.5px);
        box-shadow: 0 3px 8px color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
      }
      .fiam-avatar-option:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .fiam-avatar-option:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 1px;
      }
      .fiam-avatar-option.is-active {
        border-color: var(--dsw-alias-state-business-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 6%, var(--dsw-alias-bg-layer-1));
        box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent);
        color: var(--dsw-alias-state-business-primary);
      }
      .fiam-avatar-option-label {
        font-size: 10.5px;
        font-weight: 600;
        line-height: 1.1;
        letter-spacing: 0.02em;
      }
      .fiam-avatar-option-check {
        position: absolute;
        top: 3px;
        right: 3px;
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: var(--dsw-alias-state-business-primary);
        color: var(--dsw-alias-bg-layer-1);
        display: inline-flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 1px 3px color-mix(in srgb, var(--dsw-alias-label-primary) 22%, transparent);
        pointer-events: none;
      }
      .fiam-avatar-upload-btn {
        width: 100%;
        height: 34px;
        border-radius: var(--dsw-radius-md, 9px);
        border: 1px dashed color-mix(in srgb, var(--dsw-alias-state-business-primary) 46%, var(--dsw-alias-border-l2));
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 6%, var(--dsw-alias-bg-layer-1));
        color: var(--dsw-alias-state-business-primary);
        font: var(--dsw-font-xxs-12);
        font-weight: 600;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        padding: 0 10px;
        transition: border-color 140ms ease, background-color 140ms ease, transform 120ms ease;
      }
      .fiam-avatar-upload-btn:hover:not(:disabled) {
        border-style: solid;
        border-color: var(--dsw-alias-state-business-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, var(--dsw-alias-bg-layer-1));
      }
      .fiam-avatar-upload-btn:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 1px;
      }
      .fiam-avatar-upload-btn:disabled {
        opacity: 0.6;
        cursor: wait;
      }
      .fiam-avatar-picker-actions {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .fiam-avatar-picker-btn {
        flex: 1;
        height: 31px;
        border-radius: var(--dsw-radius-sm, 8px);
        border: 0.5px solid var(--dsw-alias-border-l3);
        background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary);
        font: var(--dsw-font-xxs-12);
        font-weight: 500;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        padding: 0 8px;
        transition: border-color 140ms ease, background-color 140ms ease, opacity 140ms ease;
      }
      .fiam-avatar-picker-btn:hover:not(:disabled) {
        border-color: var(--dsw-alias-border-l2);
        background: var(--dsw-alias-button-floating-hover);
      }
      .fiam-avatar-picker-btn:focus-visible {
        outline: 2px solid var(--dsw-alias-state-business-primary);
        outline-offset: 1px;
      }
      .fiam-avatar-picker-btn:disabled {
        opacity: 0.45;
        cursor: not-allowed;
      }
      .fiam-avatar-picker-feedback {
        font-size: 11px;
        line-height: 1.35;
        color: var(--dsw-alias-state-error-primary);
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, var(--dsw-alias-bg-layer-1));
        border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 28%, transparent);
        border-radius: var(--dsw-radius-sm, 6px);
        padding: 5px 8px;
      }
      .fiam-launcher-menu-userinfo {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
        flex: 1;
      }
      .fiam-launcher-menu-username {
        font-size: 15px;
        font-weight: 700;
        letter-spacing: -0.01em;
        color: var(--dsw-alias-label-primary);
        line-height: 1.25;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .fiam-launcher-menu-subtitle {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 11.5px;
        color: var(--dsw-alias-label-secondary);
        line-height: 1.2;
      }
      .fiam-launcher-identity-section {
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l4);
        border-radius: var(--dsw-radius-lg, 13px);
        box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent);
        padding: 10px 14px;
        display: flex;
        flex-direction: column;
        gap: 7px;
      }
      .fiam-launcher-identity-value {
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-label-primary);
        text-align: right;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .fiam-launcher-card-section {
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l4);
        border-radius: var(--dsw-radius-lg, 13px);
        box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent);
        padding: 12px 14px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .fiam-launcher-metrics-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 12px;
      }
      .fiam-launcher-metric {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 0;
      }
      .fiam-launcher-metric-label {
        font-size: 11px;
        color: var(--dsw-alias-label-secondary);
        line-height: 1.3;
      }
      .fiam-launcher-metric-value {
        font-size: 13.5px;
        font-weight: 700;
        font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-label-primary);
        line-height: 1.3;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .fiam-launcher-device-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        padding-top: 8px;
        border-top: 0.5px solid var(--dsw-alias-border-l4);
        font-size: var(--dsw-font-xxs-12);
        line-height: 1.35;
        min-width: 0;
      }
      .fiam-launcher-menu-actions-card {
        background: var(--dsw-alias-bg-layer-1);
        border: 0.5px solid var(--dsw-alias-border-l4);
        border-radius: var(--dsw-radius-lg, 13px);
        box-shadow: 0 1px 2px color-mix(in srgb, var(--dsw-alias-label-primary) 4%, transparent);
        padding: 6px;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .fiam-launcher-menu-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
        font-size: var(--dsw-font-xxs-12);
        line-height: 1.4;
        min-width: 0;
      }
      .fiam-launcher-menu-label {
        color: var(--dsw-alias-label-secondary);
        flex-shrink: 0;
        white-space: nowrap;
      }
      .fiam-launcher-menu-value {
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        color: var(--dsw-alias-label-primary);
        text-align: right;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .fiam-launcher-menu-divider {
        height: 0.5px;
        margin: 4px 10px;
        background: var(--dsw-alias-border-l4);
      }
      .fiam-launcher-menu-item {
        display: flex;
        align-items: center;
        gap: 10px;
        width: 100%;
        box-sizing: border-box;
        padding: 9px 10px;
        border: none;
        background: transparent;
        border-radius: var(--dsw-radius-md, 9px);
        color: var(--dsw-alias-label-primary);
        font: var(--dsw-font-xs-13);
        font-weight: 500;
        cursor: pointer;
        text-align: left;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        transition: background-color 150ms ease, color 150ms ease;
      }
      .fiam-launcher-menu-item:hover {
        background: var(--dsw-alias-button-floating-hover);
      }
      .fiam-launcher-menu-item.danger {
        color: var(--dsw-alias-state-error-primary);
      }
      .fiam-launcher-menu-item.danger:hover {
        background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
      }
      .fiam-launcher-item-label {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .fiam-launcher-item-meta {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        font-size: 12px;
        font-weight: 400;
        color: var(--dsw-alias-label-tertiary);
        flex-shrink: 0;
      }
      .fiam-launcher-item-icon {
        display: flex;
        align-items: center;
        justify-content: center;
        width: 16px;
        height: 16px;
        color: var(--dsw-alias-label-secondary);
        flex-shrink: 0;
      }
      .fiam-launcher-menu-item.danger .fiam-launcher-item-icon {
        color: var(--dsw-alias-state-error-primary);
      }
      @media (prefers-reduced-motion: reduce) {
        .fiam-launcher-menu,
        .fiam-avatar-picker {
          animation: none;
        }
        .fiam-mosaic-avatar,
        .fiam-avatar-toggle-chevron {
          transition: none;
        }
        .fiam-launcher-btn:hover .fiam-launcher-avatar-wrap,
        .fiam-launcher-gear:hover svg,
        .fiam-avatar-option:hover:not(:disabled) {
          transform: none;
        }
      }
      .fiam-gateway-ready-bar {
        display: flex;
        flex-direction: row;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
        padding: 12px 16px;
      }
      .fiam-gateway-ready-main {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        min-width: 0;
        flex: 1 1 auto;
      }
      .fiam-models-blocker {
        margin-bottom: 12px;
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
    `;
    // §2.1 个人统计样式
    const statsStyles = `
      .fiam-stats {
        --accent: var(--dsw-alias-state-business-primary);
        --line: var(--dsw-alias-settings-card-stroke);
        --surface: var(--dsw-alias-settings-card-fill);
        --soft: var(--dsw-alias-label-secondary);
        --stroke: .5px;
        container-type: inline-size;
        max-width: 720px; min-width: 0; padding-bottom: 16px;
        color: var(--dsw-alias-label-primary); font: var(--dsw-font-s-14); font-variant-numeric: tabular-nums;
      }
      .fiam-stats :is(h2,h3,dl,dd,p) { margin: 0; }
      .fiam-stats :is(header,.fiam-stat-pair,.fiam-stat-metrics > div) {
        display: flex; align-items: center; justify-content: space-between; gap: 8px; }
      .fiam-stats header { flex-wrap: wrap; margin-bottom: 16px; }
      .fiam-stat-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 10px; margin-right: auto; }
      .fiam-stats h2 { font: var(--dsw-font-m-18); font-weight: 600; }
      .fiam-stats h3 { font-size: 15px; font-weight: 600; line-height: 22px; }
      .fiam-stats :is(small,time) { font-size: 12px; line-height: 18px; color: var(--soft); }
      .fiam-stat-refresh { color: var(--soft); display: grid; place-items: center; width: 32px; height: 32px;
        border: 0; border-radius: var(--dsw-radius-md); background: transparent; cursor: pointer; }
      .fiam-stat-refresh:hover { background: var(--dsw-alias-button-floating-hover); }
      .fiam-stat-refresh:disabled { opacity: .5; cursor: default; }
      .fiam-stats :is([role=tabpanel],.fiam-stat-details) { display: grid; gap: 12px; grid-template-columns: minmax(0,1fr); }
      .fiam-stats p { font-size: 13px; color: var(--soft); }
      .fiam-stat-card { background: var(--surface); border: var(--stroke) solid var(--line);
        border-radius: var(--dsw-radius-xl); padding: 14px 18px; min-width: 0; }
      .fiam-stat-tokens { display: grid; grid-template-columns: minmax(0,1.55fr) repeat(3,minmax(0,1fr)); align-items: center;
        gap: 12px; background: linear-gradient(110deg,color-mix(in srgb,var(--accent) 7%,var(--surface)),var(--surface) 65%); }
      .fiam-stat-tokens dt { font-size: 13px; color: var(--soft); }
      .fiam-stat-tokens dd { font-size: clamp(15px,3.2cqi,19px); font-weight: 600; line-height: 1.3;
        margin-top: 6px; white-space: nowrap; letter-spacing: -.02em; }
      .fiam-stat-tokens > div:first-child { border-inline-end: var(--stroke) solid var(--line); padding-inline-end: 10px; }
      .fiam-stat-tokens > div:first-child dt { color: inherit; display: flex; align-items: center; gap: 6px; font-weight: 500; }
      .fiam-stat-tokens > div:first-child dd { font-size: clamp(22px,4.7cqi,28px); }
      .fiam-stat-tokens > div:not(:first-child) { text-align: right; }
      .fiam-stat-tokens svg { color: var(--accent); flex-shrink: 0; }
      .fiam-stat-columns { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); padding-inline: 0; }
      .fiam-stat-columns > section { padding-inline: 18px 24px; min-width: 0;
        display: grid; grid-template-rows: auto 1fr; gap: 12px; }
      .fiam-stat-columns > section + section { border-inline-start: var(--stroke) solid var(--line); padding-inline: 24px 18px; }
      .fiam-stat-columns .fiam-stat-pair { flex-wrap: wrap; gap: 2px 8px; }
      .fiam-stat-metrics { display: grid; grid-auto-rows: 1fr; gap: 8px; }
      .fiam-stat-metrics dt { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--soft); }
      .fiam-stat-metrics dd { font-size: 16px; line-height: 22px; font-weight: 600; text-align: right; overflow-wrap: anywhere; }
      .fiam-stat-calendar { width: min(100%, calc(var(--stats-weeks) * 20px - 3px)); align-self: center; }
      .fiam-stat-grid { display: grid; grid-template-columns: repeat(var(--stats-weeks), minmax(0,1fr)); gap: 3px; }
      .fiam-stat-day { padding: 0; appearance: none; aspect-ratio: 1; width: 100%; min-width: 0; border: 0;
        border-radius: var(--dsw-radius-xs); cursor: pointer; background: var(--dsw-alias-border-l4); }
      .fiam-stat-day[data-level="0"], .fiam-stat-day[aria-hidden] {
        background: color-mix(in srgb, var(--dsw-alias-border-l4) 42%, var(--surface)); }
      .fiam-stat-day[aria-hidden] { cursor: default; pointer-events: none; }
      .fiam-stat-day[data-level="1"] { --amount: 20%; }
      .fiam-stat-day[data-level="2"] { --amount: 40%; }
      .fiam-stat-day[data-level="3"] { --amount: 60%; }
      .fiam-stat-day[data-level="4"] { --amount: 80%; }
      .fiam-stat-day[data-level="5"] { --amount: 100%; }
      .fiam-stat-day[data-level]:not([data-level="0"]) { background: color-mix(in srgb,var(--accent) var(--amount),var(--surface)); }
      .fiam-stat-day:hover, .fiam-stats :focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
      .fiam-stat-grid.fiam-stat-months { margin-top: 8px; font-size: 12px; color: var(--soft); white-space: nowrap; }
      .fiam-stat-models table { border-collapse: collapse; width: 100%; text-align: right; font-size: 13px; }
      .fiam-stat-models :is(th,td) { padding: 10px 0 10px 8px; }
      .fiam-stat-models th { font-weight: 400; font-size: 12px; color: var(--soft); }
      .fiam-stat-models th:first-child { color: inherit; }
      .fiam-stat-models th:nth-child(2) { width: 20%; }
      .fiam-stat-models td:last-child { white-space: nowrap; }
      .fiam-stat-models .fiam-stat-pair span { min-width: 6ch; }
      .fiam-stat-models tr > :first-child { padding-left: 0; text-align: left; }
      .fiam-stat-models thead th { padding-top: 0; }
      .fiam-stat-models tr:last-child td { padding-bottom: 0; }
      .fiam-stat-models td { border-top: var(--stroke) solid var(--line); }
      .fiam-stat-models td:first-child { font-weight: 500; }
      .fiam-stat-bar { flex: 1; height: 5px; border-radius: var(--dsw-radius-xs); background: var(--dsw-alias-border-l4); overflow: hidden; }
      .fiam-stat-bar i { display: block; height: 100%; background: var(--accent); border-radius: inherit; }
      .fiam-stat-loading { padding: 26px; align-self: center; text-align: center; color: var(--soft); }
      @media (max-resolution: 1.5dppx) { .fiam-stats { --stroke: 1px; } }
      @container (max-width: 519px) {
        .fiam-stat-tokens { grid-template-columns: repeat(3,minmax(0,1fr)); }
        .fiam-stat-tokens > div:first-child { grid-column: 1 / -1; border: 0; padding: 0; }
        .fiam-stat-tokens > div:not(:first-child) { text-align: left; }
        .fiam-stats header [role=tablist] { order: 1; width: 100%; box-sizing: border-box; }
        .fiam-stats header [role=tab] { padding: 0 4px; }
        .fiam-stat-bar { display: none; }
        .fiam-stat-models .fiam-stat-pair { justify-content: flex-end; }
        .fiam-stat-columns > section, .fiam-stat-columns > section + section { padding-inline: 12px; }
      }
      @container (max-width: 459px) {
        .fiam-stat-columns { grid-template-columns: minmax(0,1fr); }
        .fiam-stat-columns > section + section { border: 0; border-top: var(--stroke) solid var(--line); margin-top: 16px; padding-top: 16px; }
        .fiam-stat-models :is(th,td) { font-size: 12px; padding-left: 4px; overflow-wrap: anywhere; }
        .fiam-stat-models th, .fiam-stat-models th:nth-child(2) { width: 14%; }
        .fiam-stat-models th:first-child { width: 24%; }
        .fiam-stat-models th:last-child { width: 20%; }
        .fiam-stat-models th > span { display: block; }
        .fiam-stat-models td:last-child { white-space: normal; }
        .fiam-stat-models table { table-layout: fixed; }
      }
      @container (max-width: 299px) {
        .fiam-stat-tokens { grid-template-columns: minmax(0,1fr); }
        .fiam-stat-tokens > div:not(:first-child) { display: flex; align-items: center; justify-content: space-between; }
        .fiam-stat-tokens > div:not(:first-child) dd { margin-top: 0; }
      }
      @media (prefers-reduced-motion: no-preference) {
        .fiam-stat-day { transition: outline-color 100ms; }
        .fiam-stat-bar i { transition: width 160ms; }
        .fiam-stats:has([aria-busy=true]) .fiam-stat-refresh svg { animation: fiam-stat-spin 1s linear infinite; }
      }
      @keyframes fiam-stat-spin { to { transform: rotate(1turn); } }
    `;

    // §3 图标与纯工具
    const interactionStyle = () => h('style', null, interactionStyles);

    // 小原静态角色图标，字节与品牌清单 sizes/app-icon-32.png 一致。
    const ASSISTANT_AVATAR = 'data:image/png;base64,'
      + 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAJLklEQVR42oWXa4xdVRXHf2uffc65j5l777w6M860paW0QAnQCvVZBYwR'
      + 'JaIF9IMxxi9Go+GL+ErED/oJNRrjBzXB+IoaeQQxQIISQBSIVVTAWqBQWjp9zLNzZ+Y+zj3n7L38cO9tpzxkJfvk7EfOWvt/1uO/hHWi'
      + 'qoGIuP780OJipRSOhKyt8v/kjXYrg1DIsmx0dHT1jXTYV2/MNxqTAzb6TGCDa0XMRpTIlwYEBQVUe+fXvVd7L167O/11RNREpKvtfMY7'
      + '/+DJxfR2ETn1aiNQ1QBguZnclDmd1zcR3xtOVXNVzVQ186qpV+247kicapKrtl33jKpqq+PmZ+aaN63XKX1rVpvZvsGSvQfAQQYECgKg'
      + 'vm/outFHQEHxZ5FRpQdE70x/hosiG9oAFpc7N0yNFn6vqoGoqsw12DBc5PkwoJqDF+hatw7qvlJexwjtaVuv3ClIdwdVEAHv1MWxMWmu'
      + 'K8tr7Qu3jg/MGxHRUph9LgyoZd479Ro4rziv+L4mzlyVdbPeg3PWUfBAMVSsUUSVYtg9YIwESce5oVJQK0bh50RELSChmOsAFRBrznqx'
      + 'A3wPft+7oV9nk9ezNoj2IBMoBMr9T3see0FIHIyWla99CHIvCEY6Hg1ErgO+ZQ8dWhxEmAbEeTVPzSqLiZCnyt5NQq0oeCA0Z77/GnFO'
      + '6WRKmkOSKgsdj6kZzJTh0QPwwXIO3qNYQE2WIwjTfzu0OGjL5SjS7g4zK54fPimQpCwUY/615PnGHlhJDK0UWh1ltd29eb0Np5vgVTlW'
      + 'h8xB28FKolywyVCeEO5+Fk7MwYeuzjHGoq4Ln3a929bKUWS15zkKDMeet45Z7vrDCn+PKzxaLXJ4wTFRVBbb0MyElRQGQthRhXuPGnaO'
      + 'KCNlePCI4ERJcmgfgXZDIYGPXZlz2biSOHPWqXuO6VXV9n3JA5VYuHjcsXnLIM89s8zqQInfPm0JrSd3Hs09ZJ5IPJ/+hOXb968xsFF4'
      + 'z+6Q3x1oMVCFAeMZs0q5ELBlS5Fb3+aI46ibpGR95KzLhH3/SVzA3k0Z5r2G1lLAI4deYmw0YmgwhgBsSbABGGt4+ESV3WMrtJqGh1cm'
      + '2HFpjLeWTA2ZFxZ9wI2XODbWINUAaxTtW7BOzqRirxBa4YmXAv5yWKlsHaN8OmDr5QXGN5f583OGJIEkgySBJx8H2hvg5BLPtSxkBch7'
      + 'IWM95DkHxgXZKZCDV4PgUOScNG5XgWoPkix33PlPoTZmeeK/OQutEv85Yjje6DB7MAOUgnGMGkc1Ei6aNmzdBjPNecarlmpBGCoq9+1f'
      + '4cljhpFOjY6rErsH0Twmia8m8AloeC4CvhfTBmWsqOQuwDSaREvHqC/CYl7k2ssjvn7jENVKhVo5QPM2w9WIQjyMc46006GdpmwYHaKt'
      + 'MU+0LL4cUsr+TLnza2gewldvI42vAlV6WGH6qUwAp8K+y3PidsYECXkixNPTsOU8zt85zrt3VegsH2Bp9r9smi6RC9SbCbYQcPsvfs4t'
      + 'X74Fp4ANIACX57TSYdKVk6QNpe0mQN05WdSw7n+kznDpRkMhcGy8YILK9FR3L4ajdSVpOyYnxvnlT3/M977/A2oDllq1QCCwWq/zzL+f'
      + 'QrwnCgVBCE1OHl3KfOU2Fjb8BF+4uOsHKq91QgWMgCNgy1jO83XP2JDllaUUSspsA7wIraRNVIzZs+dt7N+/n+MzJ5ic3szeve+ilXRw'
      + 'GJIUNHfEAZSCVdYKV2AMWOmgmF4u0HPDsP/wKmweUYIXlYnhkKOzCXhltim0EijHJb7ypa8zMj7CzCsnCBQuvHgHtjTAnndcQbN5kuVO'
      + 'jSguYQQIoGjSbmHD9MvzmV9g+4W+H55pLkwNC6XAM16zGIXYO+YaAb/4l+M92yZYrsOpoxlTw1MsD0xxxx/h8sp9fGLTzfgUbts5yRd3'
      + 'nI8WL6KxvIsFfR8bh82ZKH3dRNRfyT2MDBomBzLW0iKbRyIOza/BYJkv3xsRBClusc3N11k+sjOg3sjYcFHAZDxNp3Qr0j5OyR1mi30Z'
      + '0j+hfpi7Xr6DG99xGQXbwam8TiJaZ5ERSL3ho7tzfvN4k+t3RbxySvn3kSVeOjCDO73AW0ZTvvPhfRxYFk6shbx3C4TBLlr5LswQtDyk'
      + 'HoZnPkt96WGa+TgFm+O8vIZP2nN4RY+5OG+YGAr5wgdSZudaPHSixJ8Ol6hJgjQP8snrL0CKEb/6q+N0ahi0StnmqHqsQCl0jAwWCZsz'
      + '/P3YNsY3T1AMmqz6CFmPP2CNiPAqtisCTgOiMOLlNcMflwtsf3vExn3XcOr0O9m6Xcjbnr1TQhgoO0eUdm5IcqHRAQh4fsXxYn2C5/z7'
      + 'uWra0XYGs55NAUZErGmmKYOFvF8npEdCIwvH5zxPzVpKA7DYMTx2COqrJdLTjomS8tCM4eoppZFCK1dCA5MleGJR+Op+WG3/jGuGPTfE'
      + 'bZxGZ5RLV1deb6ap2b59dM2pHrcWFXo0EDCirLSVk3XDiZPCs894Gqc87oU1LrQNTneEVqrkHpYTOFKHZ+fg4JLy8IGcoweFzsmUB552'
      + '7H8loGi11zfgrUXVc/zt20fXLKC50wciuHLVqxrTpQ1JClsnwLQ6zB0G5jt0Gg0++s4SN19TZayq7BqBcqh4D9sGoZ0qmRP2DGf8/Pgc'
      + 'zU6ByliByUpA6rqEznvVuIDkK/4BQEVV5eW5xobaQPH5yEo16TgvIkG3OHnmljv85pEWy8uruLVZLtm5jd2XbMA7Ryk2+B5LdCqkuSJB'
      + 'wKP/WOLE4Zdw0Rjv2l3j2isKZN4i4KLYmixzK2nWuXDr+MD8mcbk2GKyb7QW35NnkKRZhhJ4VQFPaBwCLNQd371zCZdmqHpybzBG8BjA'
      + 'IIEl9yFZnvLNT1UYGwrJckhdoIExLorC0IbC0nLrhh1T5W5jsr4vPDrXvGmoWvjRYGzG2g6yrEvLne+Va1GscTTbOVmupJknyz1JqqRZ'
      + 'lxl7FbZOFSjEIbkXbCBEEcQFaDbcwuml1ucvOq9yd1+nvLo5PXi0MTk6HH1GRK5VZaN3GqmqeED9GUfq9Z5nSzlylrJneS/MgkCNIVWR'
      + 'GVH34OxsfvsVFw+culM1+HivOZU3a8/zJAx5E3lN916BwX6iKVSy7aPyhu35/wATNGpEWV8XEgAAAABJRU5ErkJggg==';

    function AssistantAvatar({ size }) {
      return h('img', { src: ASSISTANT_AVATAR, alt: '', width: size, height: size, 'aria-hidden': 'true' });
    }

    // 可爱十二生肖纯矢量 SVG 用户头像预设（内部保留 MOSAIC_AVATAR_PRESETS / UserMosaicAvatar 符号以兼容既有调用）。
    // 全部采用寓意吉祥的非颜色命名。
    const MOSAIC_AVATAR_PRESETS = Object.freeze([
      Object.freeze({ id: 'rat', short: '锦鼠', label: '锦鼠纳吉', blessing: '机敏灵动 · 财源广进', bgFrom: '#FFF3DC', bgTo: '#FFD99E', halo: '#FFFBF0' }),
      Object.freeze({ id: 'ox', short: '勤牛', label: '勤牛耕春', blessing: '笃行致远 · 岁稔年丰', bgFrom: '#FFEBD9', bgTo: '#FFC89C', halo: '#FFF8F0' }),
      Object.freeze({ id: 'tiger', short: '瑞虎', label: '瑞虎生威', blessing: '气势如虹 · 如虎添翼', bgFrom: '#FFF1CE', bgTo: '#FFCA73', halo: '#FFFDF2' }),
      Object.freeze({ id: 'rabbit', short: '玉兔', label: '玉兔呈祥', blessing: '温润安康 · 前程似锦', bgFrom: '#FFE8F0', bgTo: '#FFC2D9', halo: '#FFF7FA' }),
      Object.freeze({ id: 'dragon', short: '祥龙', label: '祥龙腾云', blessing: '鸿运当头 · 龙腾四海', bgFrom: '#DDFBF0', bgTo: '#9BE8CE', halo: '#F2FFF9' }),
      Object.freeze({ id: 'snake', short: '青蛇', label: '青蛇启运', blessing: '睿智通达 · 生生不息', bgFrom: '#E3F8F5', bgTo: '#A7E6DF', halo: '#F5FFFE' }),
      Object.freeze({ id: 'horse', short: '骏马', label: '骏马奔腾', blessing: '马到成功 · 一马当先', bgFrom: '#FDECD8', bgTo: '#F5C493', halo: '#FFF9F2' }),
      Object.freeze({ id: 'goat', short: '喜羊', label: '喜羊开泰', blessing: '三阳开泰 · 祥和顺意', bgFrom: '#EAF7FF', bgTo: '#BAE2FF', halo: '#F7FCFF' }),
      Object.freeze({ id: 'monkey', short: '灵猴', label: '灵猴献桃', blessing: '聪慧敏捷 · 喜乐无忧', bgFrom: '#FFF4D6', bgTo: '#FFD584', halo: '#FFFDF5' }),
      Object.freeze({ id: 'rooster', short: '金鸡', label: '金鸡报晓', blessing: '朝气蓬勃 · 大吉大利', bgFrom: '#FFF0E6', bgTo: '#FFCAA8', halo: '#FFFBF7' }),
      Object.freeze({ id: 'dog', short: '旺犬', label: '旺犬守岁', blessing: '忠厚顺遂 · 兴旺安康', bgFrom: '#FFF3DF', bgTo: '#FFCE8A', halo: '#FFFDF7' }),
      Object.freeze({ id: 'pig', short: '福猪', label: '福猪满堂', blessing: '福气满满 · 诸事顺遂', bgFrom: '#FFEAF1', bgTo: '#FFC2D6', halo: '#FFF9FB' }),
    ]);

    function hashAvatarSeed(input) {
      const str = String(input || 'xiaoyuan');
      let hash = 2166136261;
      for (let i = 0; i < str.length; i += 1) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      return hash >>> 0;
    }

    function buildSeededMosaicSpec(seedText) {
      const state = hashAvatarSeed(seedText) || 1;
      const preset = MOSAIC_AVATAR_PRESETS[state % MOSAIC_AVATAR_PRESETS.length];
      return { ...preset, id: `seed:${seedText}`, zodiacId: preset.id };
    }

    function avatarAccountKey(view) {
      const subject = typeof view?.subject === 'string' ? view.subject.trim() : '';
      if (subject) return subject;
      const principal = typeof view?.principal === 'string' ? view.principal.trim() : '';
      if (principal) return principal;
      const name = identityPrimaryName(view, '');
      return name || 'default';
    }

    const CUSTOM_AVATAR_PREFIX = 'custom:';
    const MAX_CUSTOM_AVATAR_FILE_BYTES = 5 * 1024 * 1024;
    const MAX_CUSTOM_AVATAR_DATA_URL_LENGTH = 260000;
    const CUSTOM_AVATAR_TARGET_PX = 128;
    const CUSTOM_AVATAR_MIME_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    const CUSTOM_AVATAR_ACCEPT = CUSTOM_AVATAR_MIME_TYPES.join(',');
    const CUSTOM_AVATAR_DATA_URL_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/u;
    const CUSTOM_AVATAR_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/iu;

    function isValidCustomAvatarDataUrl(value) {
      return typeof value === 'string'
        && value.length > 0
        && value.length <= MAX_CUSTOM_AVATAR_DATA_URL_LENGTH
        && CUSTOM_AVATAR_DATA_URL_RE.test(value);
    }

    function isSupportedAvatarFile(file) {
      if (!file || typeof file !== 'object') return false;
      const mime = typeof file.type === 'string' ? file.type.trim().toLowerCase() : '';
      if (mime) return CUSTOM_AVATAR_MIME_TYPES.includes(mime);
      const name = typeof file.name === 'string' ? file.name.trim() : '';
      return CUSTOM_AVATAR_EXT_RE.test(name);
    }

    function readFileAsDataUrl(file) {
      const FileReaderCtor = window.FileReader ?? (typeof FileReader !== 'undefined' ? FileReader : null);
      if (typeof FileReaderCtor !== 'function') {
        return Promise.reject(new Error('当前环境不支持读取本地图片'));
      }
      return new Promise((resolve, reject) => {
        const reader = new FileReaderCtor();
        reader.onload = () => {
          if (typeof reader.result === 'string') resolve(reader.result);
          else reject(new Error('图片读取失败，请重新选择'));
        };
        reader.onerror = () => reject(new Error('图片读取失败，请重试'));
        reader.readAsDataURL(file);
      });
    }

    function resizeAvatarDataUrl(rawDataUrl) {
      const ImageCtor = window.Image ?? (typeof Image !== 'undefined' ? Image : null);
      const doc = window.document ?? (typeof document !== 'undefined' ? document : null);
      if (typeof ImageCtor !== 'function' || typeof doc?.createElement !== 'function') {
        return Promise.resolve(rawDataUrl);
      }
      return new Promise((resolve, reject) => {
        const img = new ImageCtor();
        img.onload = () => {
          try {
            const width = img.naturalWidth || img.width || 0;
            const height = img.naturalHeight || img.height || 0;
            if (width <= 0 || height <= 0) {
              reject(new Error('无法解析图片尺寸，请更换其他图片'));
              return;
            }
            const canvas = doc.createElement('canvas');
            if (!canvas || typeof canvas.getContext !== 'function') {
              resolve(rawDataUrl);
              return;
            }
            canvas.width = CUSTOM_AVATAR_TARGET_PX;
            canvas.height = CUSTOM_AVATAR_TARGET_PX;
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              resolve(rawDataUrl);
              return;
            }
            const side = Math.min(width, height);
            const sx = (width - side) / 2;
            const sy = (height - side) / 2;
            ctx.imageSmoothingEnabled = true;
            if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, sx, sy, side, side, 0, 0, CUSTOM_AVATAR_TARGET_PX, CUSTOM_AVATAR_TARGET_PX);
            const candidates = [
              () => canvas.toDataURL('image/webp', 0.88),
              () => canvas.toDataURL('image/jpeg', 0.88),
              () => canvas.toDataURL('image/png'),
            ];
            for (const encode of candidates) {
              try {
                const encoded = encode();
                if (isValidCustomAvatarDataUrl(encoded)) {
                  resolve(encoded);
                  return;
                }
              } catch { }
            }
            resolve(rawDataUrl);
          } catch {
            resolve(rawDataUrl);
          }
        };
        img.onerror = () => reject(new Error('图片已损坏或格式不受支持，请更换图片'));
        img.src = rawDataUrl;
      });
    }

    async function readAvatarImageFile(file) {
      if (!file || typeof file !== 'object') {
        throw new Error('请选择要上传的图片文件');
      }
      if (!isSupportedAvatarFile(file)) {
        throw new Error('仅支持 PNG、JPG、WebP 或 GIF 格式图片');
      }
      if (typeof file.size === 'number' && file.size > MAX_CUSTOM_AVATAR_FILE_BYTES) {
        throw new Error('图片过大，请选择 5 MB 以内的图片');
      }
      const rawDataUrl = await readFileAsDataUrl(file);
      const processed = await resizeAvatarDataUrl(rawDataUrl);
      if (!isValidCustomAvatarDataUrl(processed)) {
        throw new Error('图片格式不受支持或压缩后体积超限，请更换图片');
      }
      return `${CUSTOM_AVATAR_PREFIX}${processed}`;
    }

    function resolveUserAvatarSpec(view, storedChoice) {
      if (typeof storedChoice === 'string' && storedChoice.trim()) {
        const choice = storedChoice.trim();
        if (choice.startsWith(CUSTOM_AVATAR_PREFIX)) {
          const dataUrl = choice.slice(CUSTOM_AVATAR_PREFIX.length);
          if (isValidCustomAvatarDataUrl(dataUrl)) {
            return { id: 'custom', kind: 'custom', label: '自定义图片', src: dataUrl, choice };
          }
        }
        if (choice.startsWith('preset:')) {
          const preset = MOSAIC_AVATAR_PRESETS.find((item) => item.id === choice.slice(7));
          if (preset) return { ...preset, kind: 'preset', zodiacId: preset.id, choice };
        }
        if (choice.startsWith('seed:') && choice.length > 5) {
          return { ...buildSeededMosaicSpec(choice.slice(5)), kind: 'seed', choice };
        }
      }
      const key = avatarAccountKey(view);
      const preset = MOSAIC_AVATAR_PRESETS[hashAvatarSeed(key) % MOSAIC_AVATAR_PRESETS.length];
      return { ...preset, kind: 'preset', zodiacId: preset.id, choice: `preset:${preset.id}`, isDefault: true };
    }

    function generateRandomAvatarChoice(currentChoice) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const rand = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
        const next = `seed:${rand}`;
        if (next !== currentChoice) return next;
      }
      return `seed:${Date.now().toString(16)}`;
    }

    function renderZodiacEyes(lx, rx, y, r = 3.15) {
      return [
        h('ellipse', { key: 'eye-l', cx: lx, cy: y, rx: r, ry: r * 1.12, fill: '#241714' }),
        h('ellipse', { key: 'eye-r', cx: rx, cy: y, rx: r, ry: r * 1.12, fill: '#241714' }),
        h('ellipse', { key: 'eye-rl', cx: lx, cy: y + r * 0.48, rx: r * 0.52, ry: r * 0.24, fill: '#6B4A3E', opacity: 0.55 }),
        h('ellipse', { key: 'eye-rr', cx: rx, cy: y + r * 0.48, rx: r * 0.52, ry: r * 0.24, fill: '#6B4A3E', opacity: 0.55 }),
        h('circle', { key: 'eye-hl1', cx: lx - r * 0.34, cy: y - r * 0.36, r: r * 0.42, fill: '#FFFFFF' }),
        h('circle', { key: 'eye-hr1', cx: rx - r * 0.34, cy: y - r * 0.36, r: r * 0.42, fill: '#FFFFFF' }),
        h('circle', { key: 'eye-hl2', cx: lx + r * 0.36, cy: y + r * 0.32, r: r * 0.19, fill: '#FFFFFF', opacity: 0.9 }),
        h('circle', { key: 'eye-hr2', cx: rx + r * 0.36, cy: y + r * 0.32, r: r * 0.19, fill: '#FFFFFF', opacity: 0.9 }),
      ];
    }

    function renderZodiacCheeks(lx, rx, y, rxR = 4.3, ryR = 2.4, fill = '#FF8FA3', opacity = 0.52) {
      return [
        h('ellipse', { key: 'cheek-l', cx: lx, cy: y, rx: rxR, ry: ryR, fill, opacity }),
        h('ellipse', { key: 'cheek-r', cx: rx, cy: y, rx: rxR, ry: ryR, fill, opacity }),
      ];
    }

    function renderZodiacBell(cx, cy, goldGradUrl) {
      return [
        h('path', { key: 'bell-c', d: `M${cx - 8} ${cy - 2} Q${cx} ${cy + 3.2} ${cx + 8} ${cy - 2}`, fill: 'none', stroke: '#E04848', strokeWidth: 3.4, strokeLinecap: 'round' }),
        h('circle', { key: 'bell-b', cx, cy: cy + 3.2, r: 3.4, fill: goldGradUrl, stroke: '#C27D16', strokeWidth: 0.7 }),
        h('line', { key: 'bell-l', x1: cx - 2.1, y1: cy + 3.7, x2: cx + 2.1, y2: cy + 3.7, stroke: '#A66510', strokeWidth: 0.8, strokeLinecap: 'round' }),
        h('circle', { key: 'bell-d', cx, cy: cy + 4.4, r: 0.8, fill: '#8C510A' }),
        h('circle', { key: 'bell-h', cx: cx - 1.1, cy: cy + 1.9, r: 0.9, fill: '#FFF8D6', opacity: 0.9 }),
      ];
    }

    function renderZodiacSparkles(fill = '#FFFFFF') {
      return [
        h('path', { key: 'sparkle-1', d: 'M11 12l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z', fill, opacity: 0.65 }),
        h('circle', { key: 'sparkle-2', cx: 53, cy: 14, r: 1.4, fill, opacity: 0.55 }),
        h('circle', { key: 'sparkle-3', cx: 55.5, cy: 18.5, r: 0.8, fill, opacity: 0.45 }),
      ];
    }

    function renderZodiacArtwork(zodiacId, goldGradUrl) {
      switch (zodiacId) {
        case 'rat':
          return [
            ...renderZodiacSparkles('#FFFDF5'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56, rx: 15, ry: 4, fill: '#C98A3E', opacity: 0.22 }),
            h('circle', { key: 'el', cx: 17, cy: 20, r: 11, fill: '#A5B4C9', stroke: '#7A8CA6', strokeWidth: 1 }),
            h('circle', { key: 'er', cx: 47, cy: 20, r: 11, fill: '#A5B4C9', stroke: '#7A8CA6', strokeWidth: 1 }),
            h('circle', { key: 'eil', cx: 17.6, cy: 20.6, r: 6.8, fill: '#FFB8C4' }),
            h('circle', { key: 'eir', cx: 46.4, cy: 20.6, r: 6.8, fill: '#FFB8C4' }),
            h('ellipse', { key: 'h1', cx: 32, cy: 36.5, rx: 18.5, ry: 16, fill: '#C4D0E0' }),
            h('ellipse', { key: 'h2', cx: 32, cy: 34.5, rx: 16.5, ry: 13.5, fill: '#DCE5F2' }),
            h('ellipse', { key: 'h3', cx: 32, cy: 41.5, rx: 13.5, ry: 9.8, fill: '#F8FAFC' }),
            h('circle', { key: 'fd1', cx: 32, cy: 25, r: 2.2, fill: '#E54D4D' }),
            h('circle', { key: 'fd2', cx: 32, cy: 25, r: 1, fill: '#FFE082' }),
            ...renderZodiacEyes(24.5, 39.5, 34.5, 3.1),
            ...renderZodiacCheeks(18.5, 45.5, 39.5, 4.4, 2.5),
            h('ellipse', { key: 'n1', cx: 32, cy: 39.5, rx: 2.7, ry: 1.9, fill: '#F47A92' }),
            h('ellipse', { key: 'n2', cx: 31.3, cy: 38.9, rx: 0.9, ry: 0.5, fill: '#FFD1DC' }),
            h('path', { key: 'm', d: 'M29 42.3 Q32 45 35 42.3', fill: 'none', stroke: '#6E5252', strokeWidth: 1.35, strokeLinecap: 'round' }),
            h('path', { key: 'w', d: 'M13 38.5 L18.5 39.5 M13.5 42 L18.5 41.5 M51 38.5 L45.5 39.5 M50.5 42 L45.5 41.5', stroke: '#8A9BB3', strokeWidth: 1.15, strokeLinecap: 'round' }),
            h('path', { key: 'ing1', d: 'M23 51.5 Q32 56.8 41 51.5 L39 48.5 Q32 51 25 48.5 Z', fill: goldGradUrl, stroke: '#C27D16', strokeWidth: 0.8 }),
            h('ellipse', { key: 'ing2', cx: 32, cy: 48.8, rx: 4.2, ry: 2.2, fill: '#FFF0A6', stroke: '#C27D16', strokeWidth: 0.7 }),
          ];
        case 'ox':
          return [
            ...renderZodiacSparkles('#FFF9F0'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56, rx: 16, ry: 4, fill: '#B86B35', opacity: 0.2 }),
            h('path', { key: 'hl', d: 'M18 22 C11 19 10 10.5 15.5 9 C16 14 19 16.5 23 17.5 Z', fill: '#FFF7E6', stroke: '#D9A76A', strokeWidth: 1 }),
            h('path', { key: 'hr', d: 'M46 22 C53 19 54 10.5 48.5 9 C48 14 45 16.5 41 17.5 Z', fill: '#FFF7E6', stroke: '#D9A76A', strokeWidth: 1 }),
            h('ellipse', { key: 'el', cx: 14, cy: 27.5, rx: 6.5, ry: 3.8, transform: 'rotate(-18 14 27.5)', fill: '#B57142' }),
            h('ellipse', { key: 'eil', cx: 14.5, cy: 27.8, rx: 3.8, ry: 1.9, transform: 'rotate(-18 14.5 27.8)', fill: '#FFB9C4' }),
            h('ellipse', { key: 'er', cx: 50, cy: 27.5, rx: 6.5, ry: 3.8, transform: 'rotate(18 50 27.5)', fill: '#B57142' }),
            h('ellipse', { key: 'eir', cx: 49.5, cy: 27.8, rx: 3.8, ry: 1.9, transform: 'rotate(18 49.5 27.8)', fill: '#FFB9C4' }),
            h('rect', { key: 'h1', x: 14.5, y: 17.5, width: 35, height: 33, rx: 16, fill: '#C9824D' }),
            h('ellipse', { key: 'h2', cx: 32, cy: 29, rx: 15, ry: 10.5, fill: '#DC9864' }),
            h('path', { key: 'p1', d: 'M28 17.5 Q32 23 36 17.5', fill: '#9E5B2D' }),
            h('path', { key: 'p2', d: 'M36 18.5 C43 18.5 48 22 47 28 C42 29 37 25 36 18.5 Z', fill: '#9E5B2D', opacity: 0.85 }),
            ...renderZodiacEyes(24, 40, 31.5, 3.0),
            ...renderZodiacCheeks(18.5, 45.5, 36.5, 3.8, 2.2),
            h('ellipse', { key: 'sn1', cx: 32, cy: 42.5, rx: 13.8, ry: 8.5, fill: '#FFD3C9' }),
            h('ellipse', { key: 'sn2', cx: 32, cy: 40.5, rx: 10, ry: 4.5, fill: '#FFE6E0', opacity: 0.7 }),
            h('ellipse', { key: 'nl', cx: 27.5, cy: 41.5, rx: 1.7, ry: 2.2, fill: '#B5655C' }),
            h('ellipse', { key: 'nr', cx: 36.5, cy: 41.5, rx: 1.7, ry: 2.2, fill: '#B5655C' }),
            h('path', { key: 'm', d: 'M29.2 46 Q32 48.2 34.8 46', fill: 'none', stroke: '#9C5048', strokeWidth: 1.35, strokeLinecap: 'round' }),
            ...renderZodiacBell(32, 52, goldGradUrl),
          ];
        case 'tiger':
          return [
            ...renderZodiacSparkles('#FFFDF2'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56, rx: 16, ry: 4, fill: '#C97316', opacity: 0.22 }),
            h('circle', { key: 'el', cx: 17.5, cy: 19.5, r: 7.5, fill: '#F29132' }),
            h('circle', { key: 'er', cx: 46.5, cy: 19.5, r: 7.5, fill: '#F29132' }),
            h('circle', { key: 'eil', cx: 17.8, cy: 19.8, r: 4.2, fill: '#FFE2B3' }),
            h('circle', { key: 'eir', cx: 46.2, cy: 19.8, r: 4.2, fill: '#FFE2B3' }),
            h('ellipse', { key: 'h1', cx: 32, cy: 35, rx: 19.5, ry: 17, fill: '#F79B3B' }),
            h('ellipse', { key: 'h2', cx: 32, cy: 32.5, rx: 17, ry: 13.5, fill: '#FFAE52' }),
            h('ellipse', { key: 'ch1', cx: 24, cy: 42.5, rx: 9, ry: 7.2, fill: '#FFF8EB' }),
            h('ellipse', { key: 'ch2', cx: 40, cy: 42.5, rx: 9, ry: 7.2, fill: '#FFF8EB' }),
            h('ellipse', { key: 'ch3', cx: 32, cy: 44, rx: 11.5, ry: 7, fill: '#FFF8EB' }),
            h('path', { key: 'wang', d: 'M27.5 21.8 H36.5 M28.8 24.8 H35.2 M27.5 27.8 H36.5 M32 21.8 V28.2', stroke: '#6B3510', strokeWidth: 1.65, strokeLinecap: 'round' }),
            h('path', { key: 'st', d: 'M13.5 32.5 L18.5 33.8 M13 36.5 L17.8 37.2 M50.5 32.5 L45.5 33.8 M51 36.5 L46.2 37.2', stroke: '#6B3510', strokeWidth: 1.8, strokeLinecap: 'round' }),
            ...renderZodiacEyes(23.8, 40.2, 34.5, 3.1),
            ...renderZodiacCheeks(18, 46, 39.8, 4.1, 2.3),
            h('path', { key: 'n', d: 'M29.4 38.8 Q32 37.8 34.6 38.8 L32 41.8 Z', fill: '#F27289' }),
            h('path', { key: 'm', d: 'M32 41.8 V43.4 M28.6 44.2 Q30.3 46.2 32 43.8 Q33.7 46.2 35.4 44.2', fill: 'none', stroke: '#6B3510', strokeWidth: 1.4, strokeLinecap: 'round' }),
            ...renderZodiacBell(32, 52.5, goldGradUrl),
          ];
        case 'rabbit':
          return [
            ...renderZodiacSparkles('#FFFFFF'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56.5, rx: 15, ry: 3.8, fill: '#D96B93', opacity: 0.2 }),
            h('ellipse', { key: 'el', cx: 23.5, cy: 17.5, rx: 5.5, ry: 13.5, transform: 'rotate(-10 23.5 17.5)', fill: '#FFFFFF', stroke: '#E8D4DC', strokeWidth: 1 }),
            h('ellipse', { key: 'eil', cx: 23.7, cy: 18.2, rx: 2.9, ry: 9.2, transform: 'rotate(-10 23.7 18.2)', fill: '#FFB3C9' }),
            h('ellipse', { key: 'er', cx: 41.5, cy: 18, rx: 5.5, ry: 13.2, transform: 'rotate(14 41.5 18)', fill: '#FFFFFF', stroke: '#E8D4DC', strokeWidth: 1 }),
            h('ellipse', { key: 'eir', cx: 41.3, cy: 18.7, rx: 2.9, ry: 9, transform: 'rotate(14 41.3 18.7)', fill: '#FFB3C9' }),
            h('ellipse', { key: 'h1', cx: 32, cy: 39, rx: 18.2, ry: 15.2, fill: '#F5EEF2' }),
            h('ellipse', { key: 'h2', cx: 32, cy: 38, rx: 17.2, ry: 14.2, fill: '#FFFFFF' }),
            h('circle', { key: 'fl1', cx: 32, cy: 29.2, r: 1.5, fill: '#F45D7E' }),
            h('circle', { key: 'fl2', cx: 30, cy: 30.2, r: 1.1, fill: '#FF9EB5' }),
            h('circle', { key: 'fl3', cx: 34, cy: 30.2, r: 1.1, fill: '#FF9EB5' }),
            ...renderZodiacEyes(24.5, 39.5, 37.5, 3.15),
            ...renderZodiacCheeks(18.5, 45.5, 42, 4.6, 2.7, '#FF8AA8', 0.56),
            h('ellipse', { key: 'n', cx: 32, cy: 40.8, rx: 2.2, ry: 1.5, fill: '#FF7C9E' }),
            h('path', { key: 'm', d: 'M29.2 43.4 Q30.6 45.2 32 43.2 Q33.4 45.2 34.8 43.4', fill: 'none', stroke: '#855866', strokeWidth: 1.35, strokeLinecap: 'round' }),
            h('path', { key: 'bow', d: 'M25.5 52.8 L32 54.5 L25.5 56.5 Z M38.5 52.8 L32 54.5 L38.5 56.5 Z', fill: '#F25A78' }),
            h('circle', { key: 'bowc', cx: 32, cy: 54.6, r: 2.1, fill: '#FFD166' }),
          ];
        case 'dragon':
          return [
            ...renderZodiacSparkles('#FFFFFF'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56.5, rx: 16, ry: 3.8, fill: '#1D8A6B', opacity: 0.22 }),
            h('path', { key: 'hl', d: 'M22 21 C18.5 14 19 9.5 23 8.5 C22.5 12 24 14 26 15 M20.5 13 L16.5 12', fill: 'none', stroke: '#E5A22E', strokeWidth: 2.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
            h('path', { key: 'hr', d: 'M42 21 C45.5 14 45 9.5 41 8.5 C41.5 12 40 14 38 15 M43.5 13 L47.5 12', fill: 'none', stroke: '#E5A22E', strokeWidth: 2.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
            h('path', { key: 'el', d: 'M15 28 C10 25 10.5 34 16 35 Z', fill: '#32B88E' }),
            h('path', { key: 'er', d: 'M49 28 C54 25 53.5 34 48 35 Z', fill: '#32B88E' }),
            h('ellipse', { key: 'h1', cx: 32, cy: 36.5, rx: 18, ry: 15.8, fill: '#2FB087' }),
            h('ellipse', { key: 'h2', cx: 32, cy: 34.8, rx: 16.4, ry: 13.8, fill: '#46C99E' }),
            h('ellipse', { key: 'jaw', cx: 32, cy: 43.5, rx: 12.5, ry: 7.6, fill: '#FFF7D9' }),
            h('path', { key: 'cr', d: 'M29 24.5 L32 20.5 L35 24.5 L32 26.8 Z', fill: goldGradUrl, stroke: '#C98318', strokeWidth: 0.6 }),
            h('path', { key: 'wh', d: 'M16 41 C11 40.5 10.5 46 15.5 46.5 M48 41 C53 40.5 53.5 46 48.5 46.5', fill: 'none', stroke: '#F0B138', strokeWidth: 2.2, strokeLinecap: 'round' }),
            ...renderZodiacEyes(24.5, 39.5, 34.5, 3.15),
            ...renderZodiacCheeks(19, 45, 39.5, 4.1, 2.3, '#FF8FA3', 0.5),
            h('circle', { key: 'nl', cx: 29.8, cy: 40.2, r: 1.2, fill: '#237D61' }),
            h('circle', { key: 'nr', cx: 34.2, cy: 40.2, r: 1.2, fill: '#237D61' }),
            h('path', { key: 'm', d: 'M27.8 44 Q32 47.4 36.2 44', fill: 'none', stroke: '#237D61', strokeWidth: 1.5, strokeLinecap: 'round' }),
            h('circle', { key: 'pl1', cx: 32, cy: 52.8, r: 3.3, fill: goldGradUrl, stroke: '#C98318', strokeWidth: 0.7 }),
            h('circle', { key: 'pl2', cx: 30.9, cy: 51.7, r: 1, fill: '#FFFCE0' }),
          ];
        case 'snake':
          return [
            ...renderZodiacSparkles('#FFFFFF'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56.5, rx: 17, ry: 4, fill: '#1F8A82', opacity: 0.2 }),
            h('ellipse', { key: 'bd1', cx: 32, cy: 49, rx: 18, ry: 8.5, fill: '#3CC2B4' }),
            h('ellipse', { key: 'bd2', cx: 32, cy: 49.5, rx: 13.5, ry: 5.2, fill: '#FFF6D6' }),
            h('path', { key: 'bd3', d: 'M20 51.5 Q32 55 44 51.5', fill: 'none', stroke: '#2BA397', strokeWidth: 1.3, opacity: 0.6 }),
            h('path', { key: 'cr1', d: 'M27 21 C27 16 30 14.5 32 13 C34 14.5 37 16 37 21 Z', fill: goldGradUrl, stroke: '#C98318', strokeWidth: 0.7 }),
            h('circle', { key: 'cr2', cx: 32, cy: 18, r: 1.4, fill: '#FF6B81' }),
            h('ellipse', { key: 'h1', cx: 32, cy: 33.5, rx: 16.5, ry: 13.8, fill: '#46CFC0' }),
            h('ellipse', { key: 'h2', cx: 32, cy: 31.5, rx: 14.6, ry: 11.4, fill: '#63DFD1' }),
            h('ellipse', { key: 'jaw', cx: 32, cy: 39.5, rx: 11.2, ry: 6.2, fill: '#FFF8E1' }),
            ...renderZodiacEyes(25, 39, 32.5, 3.2),
            ...renderZodiacCheeks(19.5, 44.5, 37, 4.1, 2.3, '#FF8FA3', 0.55),
            h('path', { key: 'm', d: 'M28.5 39.2 Q32 42.2 35.5 39.2', fill: 'none', stroke: '#1E7870', strokeWidth: 1.45, strokeLinecap: 'round' }),
            h('path', { key: 'tg', d: 'M32 40.7 V43.6 M32 43.6 L30.7 45 M32 43.6 L33.3 45', fill: 'none', stroke: '#F46682', strokeWidth: 1.3, strokeLinecap: 'round' }),
          ];
        case 'horse':
          return [
            ...renderZodiacSparkles('#FFFDF8'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56.5, rx: 15, ry: 3.8, fill: '#9E5624', opacity: 0.22 }),
            h('path', { key: 'el', d: 'M18.5 23 L15 11.5 L24.5 17.5 Z', fill: '#B86B3B', stroke: '#8C4B22', strokeWidth: 0.9, strokeLinejoin: 'round' }),
            h('path', { key: 'eil', d: 'M18.6 20.5 L16.8 14.5 L22 17.8 Z', fill: '#FFB9C4' }),
            h('path', { key: 'er', d: 'M45.5 23 L49 11.5 L39.5 17.5 Z', fill: '#B86B3B', stroke: '#8C4B22', strokeWidth: 0.9, strokeLinejoin: 'round' }),
            h('path', { key: 'eir', d: 'M45.4 20.5 L47.2 14.5 L42 17.8 Z', fill: '#FFB9C4' }),
            h('rect', { key: 'h1', x: 16.5, y: 17.5, width: 31, height: 33.5, rx: 15, fill: '#C97B48' }),
            h('ellipse', { key: 'h2', cx: 32, cy: 28, rx: 13.8, ry: 10, fill: '#DB8E5A' }),
            h('path', { key: 'mane', d: 'M23 18.5 C26 11.5 35 11 40 16.5 C36 16.5 35 20.5 32 22.5 C29.5 20 26.5 20.5 23 18.5 Z', fill: '#FFE09E', stroke: '#C98732', strokeWidth: 0.8 }),
            h('path', { key: 'star', d: 'M32 23.5 L34.2 28 L32 30.8 L29.8 28 Z', fill: '#FFF9EE' }),
            ...renderZodiacEyes(24.2, 39.8, 32, 3.0),
            ...renderZodiacCheeks(19.2, 44.8, 36.8, 3.6, 2.1),
            h('ellipse', { key: 'sn', cx: 32, cy: 43.5, rx: 12.2, ry: 8, fill: '#FFE8D4' }),
            h('circle', { key: 'nl', cx: 28.3, cy: 41.8, r: 1.4, fill: '#8C4B22' }),
            h('circle', { key: 'nr', cx: 35.7, cy: 41.8, r: 1.4, fill: '#8C4B22' }),
            h('path', { key: 'm', d: 'M29 46 Q32 48.3 35 46', fill: 'none', stroke: '#8C4B22', strokeWidth: 1.35, strokeLinecap: 'round' }),
            ...renderZodiacBell(32, 52.5, goldGradUrl),
          ];
        case 'goat':
          return [
            ...renderZodiacSparkles('#FFFFFF'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56.5, rx: 15, ry: 3.8, fill: '#3B82B6', opacity: 0.2 }),
            h('path', { key: 'hl', d: 'M21 21 C14.5 18.5 14 11 19.5 11.5 C22.5 11.8 22 15.5 19.5 15.8', fill: 'none', stroke: '#E8B254', strokeWidth: 3.4, strokeLinecap: 'round' }),
            h('path', { key: 'hr', d: 'M43 21 C49.5 18.5 50 11 44.5 11.5 C41.5 11.8 42 15.5 44.5 15.8', fill: 'none', stroke: '#E8B254', strokeWidth: 3.4, strokeLinecap: 'round' }),
            h('ellipse', { key: 'el', cx: 14.5, cy: 32.5, rx: 6, ry: 3.5, transform: 'rotate(-26 14.5 32.5)', fill: '#FFE6D4' }),
            h('ellipse', { key: 'eil', cx: 14.8, cy: 32.8, rx: 3.5, ry: 1.8, transform: 'rotate(-26 14.8 32.8)', fill: '#FFB3C1' }),
            h('ellipse', { key: 'er', cx: 49.5, cy: 32.5, rx: 6, ry: 3.5, transform: 'rotate(26 49.5 32.5)', fill: '#FFE6D4' }),
            h('ellipse', { key: 'eir', cx: 49.2, cy: 32.8, rx: 3.5, ry: 1.8, transform: 'rotate(26 49.2 32.8)', fill: '#FFB3C1' }),
            h('ellipse', { key: 'h1', cx: 32, cy: 37.5, rx: 16.2, ry: 14.5, fill: '#FFF0E3' }),
            h('circle', { key: 'w1', cx: 22.5, cy: 24.5, r: 6.2, fill: '#FFFFFF' }),
            h('circle', { key: 'w2', cx: 32, cy: 21.5, r: 7.4, fill: '#FFFFFF' }),
            h('circle', { key: 'w3', cx: 41.5, cy: 24.5, r: 6.2, fill: '#FFFFFF' }),
            h('circle', { key: 'w4', cx: 27, cy: 26.2, r: 5, fill: '#FFFFFF' }),
            h('circle', { key: 'w5', cx: 37, cy: 26.2, r: 5, fill: '#FFFFFF' }),
            ...renderZodiacEyes(25.2, 38.8, 36.5, 3.0),
            ...renderZodiacCheeks(19.5, 44.5, 41.2, 4.1, 2.3),
            h('path', { key: 'n', d: 'M30 40.5 L34 40.5 L32 42.8 Z', fill: '#F48A9E' }),
            h('path', { key: 'm', d: 'M29 44.2 Q30.5 46 32 44 Q33.5 46 35 44.2', fill: 'none', stroke: '#8C6258', strokeWidth: 1.35, strokeLinecap: 'round' }),
            ...renderZodiacBell(32, 52.5, goldGradUrl),
          ];
        case 'monkey':
          return [
            ...renderZodiacSparkles('#FFFDF5'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56.5, rx: 15, ry: 3.8, fill: '#B57526', opacity: 0.22 }),
            h('circle', { key: 'el', cx: 13.5, cy: 33.5, r: 6.8, fill: '#9E6238' }),
            h('circle', { key: 'eil', cx: 13.8, cy: 33.8, r: 3.9, fill: '#FFD9BE' }),
            h('circle', { key: 'er', cx: 50.5, cy: 33.5, r: 6.8, fill: '#9E6238' }),
            h('circle', { key: 'eir', cx: 50.2, cy: 33.8, r: 3.9, fill: '#FFD9BE' }),
            h('path', { key: 'tuft', d: 'M31 16 C28.5 11.5 34 10 35.5 13.5 C37.5 11.5 39.5 14 36.5 17 Z', fill: '#9E6238' }),
            h('circle', { key: 'h1', cx: 32, cy: 34.5, r: 17.8, fill: '#A8693E' }),
            h('circle', { key: 'f1', cx: 25.5, cy: 32.5, r: 9.2, fill: '#FFE4CC' }),
            h('circle', { key: 'f2', cx: 38.5, cy: 32.5, r: 9.2, fill: '#FFE4CC' }),
            h('ellipse', { key: 'f3', cx: 32, cy: 40.5, rx: 14.5, ry: 10.2, fill: '#FFE4CC' }),
            ...renderZodiacEyes(25, 39, 34, 3.15),
            ...renderZodiacCheeks(19.2, 44.8, 39, 4.2, 2.3),
            h('ellipse', { key: 'n', cx: 32, cy: 38.5, rx: 1.9, ry: 1.2, fill: '#8C4E27' }),
            h('path', { key: 'm', d: 'M27.2 42.2 Q32 46.8 36.8 42.2', fill: 'none', stroke: '#8C4E27', strokeWidth: 1.5, strokeLinecap: 'round' }),
            h('path', { key: 'pc1', d: 'M27 51.5 C27 47.5 30.5 46.5 32 48.2 C33.5 46.5 37 47.5 37 51.5 C37 54.5 33.5 56 32 56.5 C30.5 56 27 54.5 27 51.5 Z', fill: '#FF92A5' }),
            h('path', { key: 'pc2', d: 'M29.5 48.5 C31.5 47.5 34.5 48.5 35 51', fill: 'none', stroke: '#FFD6DF', strokeWidth: 1.2, strokeLinecap: 'round' }),
            h('ellipse', { key: 'lf1', cx: 26.5, cy: 53.5, rx: 2.8, ry: 1.4, transform: 'rotate(-25 26.5 53.5)', fill: '#4CB872' }),
            h('ellipse', { key: 'lf2', cx: 37.5, cy: 53.5, rx: 2.8, ry: 1.4, transform: 'rotate(25 37.5 53.5)', fill: '#4CB872' }),
          ];
        case 'rooster':
          return [
            ...renderZodiacSparkles('#FFFFFF'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56.5, rx: 15, ry: 3.8, fill: '#C96432', opacity: 0.2 }),
            h('circle', { key: 'cb1', cx: 26, cy: 17.5, r: 4.8, fill: '#F05252' }),
            h('circle', { key: 'cb2', cx: 32, cy: 14.5, r: 5.8, fill: '#FA6464' }),
            h('circle', { key: 'cb3', cx: 38, cy: 17.5, r: 4.8, fill: '#F05252' }),
            h('ellipse', { key: 'wl', cx: 14.5, cy: 40.5, rx: 5.2, ry: 7.8, transform: 'rotate(18 14.5 40.5)', fill: '#FFD36B' }),
            h('ellipse', { key: 'wr', cx: 49.5, cy: 40.5, rx: 5.2, ry: 7.8, transform: 'rotate(-18 49.5 40.5)', fill: '#FFD36B' }),
            h('ellipse', { key: 'h1', cx: 32, cy: 37.5, rx: 17.8, ry: 16.2, fill: '#FFE082' }),
            h('ellipse', { key: 'h2', cx: 32, cy: 35.5, rx: 15.8, ry: 13.8, fill: '#FFF0B3' }),
            h('ellipse', { key: 'h3', cx: 32, cy: 44.5, rx: 11.5, ry: 7.2, fill: '#FFFBE6' }),
            ...renderZodiacEyes(24.5, 39.5, 34.5, 3.15),
            ...renderZodiacCheeks(18.8, 45.2, 39.5, 4.3, 2.4),
            h('path', { key: 'bk1', d: 'M28.2 38.8 Q32 37 35.8 38.8 L32 43.2 Z', fill: '#FF9233' }),
            h('path', { key: 'bk2', d: 'M29.6 38.8 Q32 37.8 34.4 38.8', fill: 'none', stroke: '#FFD699', strokeWidth: 0.9 }),
            h('circle', { key: 'wt1', cx: 30.2, cy: 44.5, r: 2.2, fill: '#F05252' }),
            h('circle', { key: 'wt2', cx: 33.8, cy: 44.5, r: 2.2, fill: '#F05252' }),
          ];
        case 'dog':
          return [
            ...renderZodiacSparkles('#FFFDF7'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56.5, rx: 15.5, ry: 3.8, fill: '#B87028', opacity: 0.22 }),
            h('path', { key: 'el', d: 'M16.5 25 L14.5 11.5 L26.5 18 Z', fill: '#E39746', stroke: '#BA7227', strokeWidth: 0.9, strokeLinejoin: 'round' }),
            h('path', { key: 'eil', d: 'M17.5 22 L16.6 14.8 L23.5 18.6 Z', fill: '#FFE3C2' }),
            h('path', { key: 'er', d: 'M47.5 25 L49.5 11.5 L37.5 18 Z', fill: '#E39746', stroke: '#BA7227', strokeWidth: 0.9, strokeLinejoin: 'round' }),
            h('path', { key: 'eir', d: 'M46.5 22 L47.4 14.8 L40.5 18.6 Z', fill: '#FFE3C2' }),
            h('ellipse', { key: 'h1', cx: 32, cy: 36, rx: 18.8, ry: 16, fill: '#E89D4D' }),
            h('ellipse', { key: 'h2', cx: 32, cy: 33.5, rx: 16.5, ry: 13, fill: '#F5AE5E' }),
            h('path', { key: 'msk', d: 'M16.5 39 C16.5 32.5 24 34 32 37.5 C40 34 47.5 32.5 47.5 39 C47.5 47 41 51.5 32 51.5 C23 51.5 16.5 47 16.5 39 Z', fill: '#FFF8EB' }),
            h('ellipse', { key: 'bl', cx: 24.5, cy: 28.2, rx: 2.4, ry: 1.4, fill: '#FFF5DF' }),
            h('ellipse', { key: 'br', cx: 39.5, cy: 28.2, rx: 2.4, ry: 1.4, fill: '#FFF5DF' }),
            ...renderZodiacEyes(24.2, 39.8, 34, 3.1),
            ...renderZodiacCheeks(18.5, 45.5, 39.5, 4.3, 2.4),
            h('ellipse', { key: 'n1', cx: 32, cy: 39, rx: 3.1, ry: 2.2, fill: '#3B241A' }),
            h('ellipse', { key: 'n2', cx: 31.1, cy: 38.2, rx: 1, ry: 0.55, fill: '#9E7E70' }),
            h('path', { key: 'm', d: 'M28.5 43 Q30.3 45.2 32 42.6 Q33.7 45.2 35.5 43', fill: 'none', stroke: '#523326', strokeWidth: 1.4, strokeLinecap: 'round' }),
            h('path', { key: 'tg', d: 'M30.2 44.3 Q32 48.2 33.8 44.3 Z', fill: '#FF7C96' }),
            ...renderZodiacBell(32, 52.5, goldGradUrl),
          ];
        case 'pig':
        default:
          return [
            ...renderZodiacSparkles('#FFFFFF'),
            h('ellipse', { key: 'sh', cx: 32, cy: 56.5, rx: 16, ry: 3.8, fill: '#CC6082', opacity: 0.2 }),
            h('path', { key: 'el', d: 'M16 25 C11 18 16 11.5 23.5 16.5 C21.5 21 19 23.5 16 25 Z', fill: '#FFA8BF', stroke: '#E87C9B', strokeWidth: 0.9 }),
            h('path', { key: 'er', d: 'M48 25 C53 18 48 11.5 40.5 16.5 C42.5 21 45 23.5 48 25 Z', fill: '#FFA8BF', stroke: '#E87C9B', strokeWidth: 0.9 }),
            h('ellipse', { key: 'h1', cx: 32, cy: 36.5, rx: 19, ry: 16.2, fill: '#FFB5C9' }),
            h('ellipse', { key: 'h2', cx: 32, cy: 34.5, rx: 17, ry: 13.8, fill: '#FFC9D8' }),
            h('circle', { key: 'cn1', cx: 32, cy: 24, r: 3, fill: goldGradUrl, stroke: '#C98318', strokeWidth: 0.65 }),
            h('rect', { key: 'cn2', x: 30.9, y: 22.9, width: 2.2, height: 2.2, rx: 0.3, fill: '#FFF3C4' }),
            ...renderZodiacEyes(23.5, 40.5, 33.5, 3.05),
            ...renderZodiacCheeks(17.5, 46.5, 39.2, 4.4, 2.5, '#FF6B93', 0.45),
            h('ellipse', { key: 'sn1', cx: 32, cy: 40.5, rx: 7.6, ry: 5.2, fill: '#FF92B0', stroke: '#E56F90', strokeWidth: 0.8 }),
            h('ellipse', { key: 'sn2', cx: 32, cy: 38.8, rx: 4.5, ry: 1.8, fill: '#FFC7D6', opacity: 0.65 }),
            h('ellipse', { key: 'nl', cx: 29.4, cy: 40.7, rx: 1.45, ry: 2.05, fill: '#A84260' }),
            h('ellipse', { key: 'nr', cx: 34.6, cy: 40.7, rx: 1.45, ry: 2.05, fill: '#A84260' }),
            h('path', { key: 'm', d: 'M28.8 47.4 Q32 49.8 35.2 47.4', fill: 'none', stroke: '#A84260', strokeWidth: 1.45, strokeLinecap: 'round' }),
            ...renderZodiacBell(32, 53, goldGradUrl),
          ];
      }
    }

    function UserMosaicAvatar({ spec, size = 32, grayscale = false, circle = false }) {
      const active = spec || MOSAIC_AVATAR_PRESETS[0];
      const shapeClass = circle ? ' fiam-mosaic-avatar-circle' : '';
      if (active.kind === 'custom' && isValidCustomAvatarDataUrl(active.src)) {
        return h('img', {
          key: 'custom-avatar',
          src: active.src,
          alt: '',
          width: size,
          height: size,
          draggable: false,
          'aria-hidden': 'true',
          'data-avatar-id': 'custom',
          className: `fiam-mosaic-avatar fiam-custom-avatar${shapeClass}${grayscale ? ' fiam-mosaic-avatar-muted' : ''}`,
          style: { width: size, height: size },
        });
      }
      const zodiacId = active.zodiacId || active.id || 'dragon';
      const preset = MOSAIC_AVATAR_PRESETS.find((item) => item.id === zodiacId) || MOSAIC_AVATAR_PRESETS[4];
      const bgId = `fiam-zbg-${preset.id}`;
      const haloId = `fiam-zhalo-${preset.id}`;
      const goldId = `fiam-zgold-${preset.id}`;
      return h('svg', {
        key: `zodiac-${preset.id}`,
        viewBox: '0 0 64 64',
        width: size,
        height: size,
        role: 'img',
        'aria-hidden': 'true',
        'data-avatar-id': active.id || preset.id,
        className: `fiam-mosaic-avatar${shapeClass}${grayscale ? ' fiam-mosaic-avatar-muted' : ''}`,
      },
        h('defs', { key: 'defs' },
          h('linearGradient', { id: bgId, x1: '0%', y1: '0%', x2: '100%', y2: '100%' },
            h('stop', { offset: '0%', stopColor: preset.bgFrom }),
            h('stop', { offset: '100%', stopColor: preset.bgTo }),
          ),
          h('radialGradient', { id: haloId, cx: '50%', cy: '42%', r: '46%' },
            h('stop', { offset: '0%', stopColor: preset.halo, stopOpacity: 0.9 }),
            h('stop', { offset: '100%', stopColor: preset.halo, stopOpacity: 0 }),
          ),
          h('linearGradient', { id: goldId, x1: '0%', y1: '0%', x2: '100%', y2: '100%' },
            h('stop', { offset: '0%', stopColor: '#FFE680' }),
            h('stop', { offset: '55%', stopColor: '#F7B733' }),
            h('stop', { offset: '100%', stopColor: '#D98A1A' }),
          ),
        ),
        h('rect', { key: 'bg', x: 0, y: 0, width: 64, height: 64, fill: `url(#${bgId})` }),
        h('circle', { key: 'halo', cx: 32, cy: 30, r: 28, fill: `url(#${haloId})` }),
        ...renderZodiacArtwork(preset.id, `url(#${goldId})`),
      );
    }

    function GearIcon({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 20 20',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 10, cy: 10, r: 3 }),
        h('path', { d: 'M16.2 12.3a1.4 1.4 0 0 0 .3 1.6l.1.1a1.6 1.6 0 1 1-2.3 2.3l-.1-.1a1.4 1.4 0 0 0-1.6-.3 1.4 1.4 0 0 0-.9 1.3V18a1.6 1.6 0 1 1-3.2 0v-.8a1.4 1.4 0 0 0-.9-1.3 1.4 1.4 0 0 0-1.6.3l-.1.1a1.6 1.6 0 1 1-2.3-2.3l.1-.1a1.4 1.4 0 0 0 .3-1.6 1.4 1.4 0 0 0-1.3-.9H2a1.6 1.6 0 1 1 0-3.2h.8a1.4 1.4 0 0 0 1.3-.9 1.4 1.4 0 0 0-.3-1.6l-.1-.1a1.6 1.6 0 1 1 2.3-2.3l.1.1a1.4 1.4 0 0 0 1.6.3 1.4 1.4 0 0 0 .9-1.3V2a1.6 1.6 0 1 1 3.2 0v.8a1.4 1.4 0 0 0 .9 1.3 1.4 1.4 0 0 0 1.6-.3l.1-.1a1.6 1.6 0 1 1 2.3 2.3l-.1.1a1.4 1.4 0 0 0-.3 1.6 1.4 1.4 0 0 0 1.3.9H18a1.6 1.6 0 1 1 0 3.2h-.8a1.4 1.4 0 0 0-1.3.9z' })
      );
    }

    function IamAccountIcon({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 20 20',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('circle', { cx: 10, cy: 6.5, r: 3 }),
        h('path', { d: 'M4 17v-1.2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4V17' })
      );
    }

    function renderKeyIcon(size = 13) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('circle', { cx: 5.5, cy: 8, r: 2.5 }),
        h('path', { d: 'M8 8h6m-2 0v2m-2-2v1.5' }),
      );
    }

    function renderGuideIcon(size = 13) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        h('path', { d: 'M3 3.5A1.5 1.5 0 0 1 4.5 2H13v11.5H4.5A1.5 1.5 0 0 0 3 15V3.5Z' }),
        h('path', { d: 'M3 13.5A1.5 1.5 0 0 1 4.5 12H13' }),
      );
    }

    function IamModelsIcon({ size = 16 }) {
      return h('svg', {
        viewBox: '0 0 20 20',
        width: size,
        height: size,
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.6,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
      },
        h('path', { d: 'M10 2.8 16.5 6.4 10 10 3.5 6.4 10 2.8Z' }),
        h('path', { d: 'M3.5 10.2 10 13.8l6.5-3.6' }),
        h('path', { d: 'M3.5 13.8 10 17.4l6.5-3.6' })
      );
    }

    const NAV_METHODS = Object.freeze(['openSection', 'selectSection']);

    // ---- 左下角身份展示（issue #877）-------------------------------------
    // 视图里的 identity 来自 Host 白名单投影，只有这六个键；这里再守一次形状，
    // 免得一个非字符串值把 React 渲染成 "[object Object]" 或直接抛错。
    // 顺序即展示顺序。部门路径不进展示白名单（issue #1112）：多级机构串联
    // 可达 60+ 字符撑爆身份卡，profileFields 仍可采集映射，但展示层不消费。
    const IDENTITY_FIELD_LABELS = Object.freeze([
      ['name', '姓名'],
      ['workNo', '工号'],
      ['department', '部门'],
      ['email', '邮箱'],
      ['oaAccount', 'OA 账号'],
    ]);

    function identityFields(view) {
      const identity = view?.identity;
      if (identity === null || typeof identity !== 'object' || Array.isArray(identity)) return null;
      const fields = {};
      for (const [key] of IDENTITY_FIELD_LABELS) {
        const value = identity[key];
        if (typeof value === 'string' && value.trim().length > 0) fields[key] = value.trim();
      }
      return Object.keys(fields).length === 0 ? null : fields;
    }

    /** 主身份显示名：姓名 → 工号 → principal → subject → 调用方兜底文案，逐级回退。 */
    function identityPrimaryName(view, fallback = '企业账号') {
      const fields = identityFields(view);
      if (fields?.name) return fields.name;
      if (fields?.workNo) return fields.workNo;
      const principal = typeof view?.principal === 'string' ? view.principal.trim() : '';
      if (principal) return principal;
      const subject = typeof view?.subject === 'string' ? view.subject.trim() : '';
      if (subject) return subject;
      return fallback;
    }

    /** 浮层头部身份展示名：同时有姓名与工号时展示「姓名（工号）」，否则回退主身份名。 */
    function identityHeaderName(view, fallback = '企业账号') {
      const fields = identityFields(view);
      if (fields?.name && fields?.workNo && fields.name !== fields.workNo) {
        return `${fields.name}（${fields.workNo}）`;
      }
      return identityPrimaryName(view, fallback);
    }

    /** 菜单信息区明细行：只列已采集到的字段，没有就不渲染这一段。 */
    function identityDetailRows(view) {
      const fields = identityFields(view);
      if (!fields) return [];
      return IDENTITY_FIELD_LABELS
        .filter(([key]) => fields[key])
        .map(([key, label]) => ({ key, label, value: fields[key] }));
    }

    /** 收起态 tooltip 与无障碍名称里附带的明细。 */
    function identityTooltipDetail(view) {
      const rows = identityDetailRows(view);
      if (rows.length === 0) return '';
      return rows.map((row) => `${row.label} ${row.value}`).join(' · ');
    }
    // ---- 身份展示结束 ---------------------------------------------------

    function sectionNavigatorOf(ctx) {
      const candidates = [];
      try {
        // Cordis strictContext throws on un-injected service property reads; keep probes in try.
        const service = typeof ctx?.get === 'function' ? ctx.get('settings') : null;
        if (service && typeof service === 'object') candidates.push(service);
        if (ctx?.settings && typeof ctx.settings === 'object') candidates.push(ctx.settings);
      } catch {
        // Navigator is optional capability enhancement; fall back to text instructions.
      }
      for (const service of candidates) {
        for (const method of NAV_METHODS) {
          if (typeof service[method] === 'function') {
            return (id) => {
              try {
                service[method](id);
              } catch {
                // Keep UI resilient if host navigation rejects an unknown section id.
              }
            };
          }
        }
      }
      return null;
    }

    function getLauncherStatus(view, ui, activation) {
      if (ui.verifying || ui.expiredRenewable) {
        const label = ui.verifying ? SESSION_VERIFYING_NOTICE : SESSION_RENEWING_NOTICE;
        const tooltip = !ui.verifying && view?.canSignIn === true ? SESSION_RELOGIN_TOOLTIP : label;
        return { kind: 'checking', dotClass: 'warn', label, tooltip };
      }
      if (ui.signedOut || ui.unconfigured) {
        return { kind: 'signed-out', dotClass: 'idle', label: '企业账号未登录', tooltip: '点击登录企业账号' };
      }
      if (ui.authenticating) {
        return { kind: 'authenticating', dotClass: 'authenticating', label: '等待登录完成', tooltip: '正在等待企业身份授权' };
      }
      if (ui.storageRecovering) {
        return { kind: 'unreachable', dotClass: 'warn', label: '正在恢复企业会话', tooltip: STORAGE_RECOVERY_NOTICE };
      }
      if (ui.unreachable) {
        return { kind: 'unreachable', dotClass: 'warn', label: '连接登录受阻', tooltip: '暂时无法连接登录服务，现有授权保留至到期' };
      }
      if (ui.expiredUnrenewable) {
        return { kind: 'error', dotClass: 'error', label: '会话已过期', tooltip: '长时间未使用，会话已过期，请重新登录' };
      }
      if (ui.expired || ui.failed) {
        return { kind: 'error', dotClass: 'error', label: '授权已失效', tooltip: '登录已失效，请重新登录' };
      }
      if (ui.ready) {
        const name = identityPrimaryName(view);
        if (activation) {
          return { dotClass: 'warn', label: `已登录 · ${activation.label}`, tooltip: `${name} · 已登录 · ${activation.banner ?? activation.label}` };
        }
        return { dotClass: 'success', label: 'AI 服务已就绪', tooltip: `${name} · 已登录 · AI 服务已就绪` };
      }
      return { kind: 'unknown', dotClass: 'idle', label: '登录状态待确认', tooltip: '登录状态待确认，点击重新核验' };
    }

    // Keep in sync with src/model-options.mjs. client-managed-models.test.mjs checks the rendered fallbacks.
    const DEFAULT_CONTEXT_WINDOW = 256000;
    const MAX_USER_CONTEXT_WINDOW = 256000;
    const DEFAULT_MAX_TOKENS = 32000;
    const DEFAULT_COMPACTION_BUDGET = { headroomTokens: 32000, thresholdRatio: 0.8, retainRatio: 0.16 };

    const isBlankCapacity = (raw) => raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '');

    function resolveMaxUserContextWindow(view) {
      const value = view?.modelAccess?.maxContextWindow;
      return Number.isSafeInteger(value) && value > 0
        ? value
        : MAX_USER_CONTEXT_WINDOW;
    }

    function resolveCompactionBudget(view) {
      const raw = view?.modelAccess?.compactionBudget;
      return {
        headroomTokens: Number.isFinite(raw?.headroomTokens) && raw.headroomTokens >= 0
          ? raw.headroomTokens : DEFAULT_COMPACTION_BUDGET.headroomTokens,
        thresholdRatio: Number.isFinite(raw?.thresholdRatio) && raw.thresholdRatio > 0 && raw.thresholdRatio <= 1
          ? raw.thresholdRatio : DEFAULT_COMPACTION_BUDGET.thresholdRatio,
        retainRatio: Number.isFinite(raw?.retainRatio) && raw.retainRatio >= 0 && raw.retainRatio < 1
          ? raw.retainRatio : DEFAULT_COMPACTION_BUDGET.retainRatio,
      };
    }

    function computeCompactionBudget(contextWindow, maxTokens, compactionBudget = DEFAULT_COMPACTION_BUDGET) {
      const headroomTokens = Number.isFinite(compactionBudget?.headroomTokens) && compactionBudget.headroomTokens >= 0
        ? compactionBudget.headroomTokens : DEFAULT_COMPACTION_BUDGET.headroomTokens;
      const thresholdRatio = Number.isFinite(compactionBudget?.thresholdRatio) && compactionBudget.thresholdRatio > 0 && compactionBudget.thresholdRatio <= 1
        ? compactionBudget.thresholdRatio : DEFAULT_COMPACTION_BUDGET.thresholdRatio;
      const retainRatio = Number.isFinite(compactionBudget?.retainRatio) && compactionBudget.retainRatio >= 0 && compactionBudget.retainRatio < 1
        ? compactionBudget.retainRatio : DEFAULT_COMPACTION_BUDGET.retainRatio;
      const messageBudget = contextWindow - maxTokens;
      const pressureBudget = messageBudget - headroomTokens;
      const ratioThreshold = Math.floor(contextWindow * thresholdRatio);
      const threshold = Math.floor(Math.min(ratioThreshold, pressureBudget));
      const retainBudget = Math.floor(messageBudget * retainRatio);
      const solvable = pressureBudget > 0 && retainBudget < threshold;
      const earlyCompaction = solvable && threshold < ratioThreshold;
      return { contextWindow, maxTokens, headroomTokens, thresholdRatio, retainRatio, messageBudget, pressureBudget, threshold, retainBudget, solvable, earlyCompaction };
    }

    function maxSolvableMaxTokens(contextWindow, compactionBudget = DEFAULT_COMPACTION_BUDGET) {
      if (!Number.isSafeInteger(contextWindow) || contextWindow <= 0) return null;
      const headroomTokens = Number.isFinite(compactionBudget?.headroomTokens) && compactionBudget.headroomTokens >= 0
        ? compactionBudget.headroomTokens : DEFAULT_COMPACTION_BUDGET.headroomTokens;
      const thresholdRatio = Number.isFinite(compactionBudget?.thresholdRatio) && compactionBudget.thresholdRatio > 0 && compactionBudget.thresholdRatio <= 1
        ? compactionBudget.thresholdRatio : DEFAULT_COMPACTION_BUDGET.thresholdRatio;
      const retainRatio = Number.isFinite(compactionBudget?.retainRatio) && compactionBudget.retainRatio >= 0 && compactionBudget.retainRatio < 1
        ? compactionBudget.retainRatio : DEFAULT_COMPACTION_BUDGET.retainRatio;
      let high = contextWindow - Math.ceil(headroomTokens) - 1;
      if (high < 1) return null;
      let low = 1;
      if (!computeCompactionBudget(contextWindow, low, compactionBudget).solvable) {
        if (retainRatio <= thresholdRatio) return null;
        const ratioThreshold = Math.floor(contextWindow * thresholdRatio);
        const start = Math.max(1, Math.floor(contextWindow - ratioThreshold / retainRatio));
        let found = null;
        for (let o = start; o <= Math.min(high, start + 2); o += 1) {
          if (computeCompactionBudget(contextWindow, o, compactionBudget).solvable) {
            found = o;
            break;
          }
        }
        if (found === null) return null;
        low = found;
      }
      while (low < high) {
        const mid = low + Math.ceil((high - low) / 2);
        if (computeCompactionBudget(contextWindow, mid, compactionBudget).solvable) low = mid;
        else high = mid - 1;
      }
      return low;
    }

    function defaultMaxTokensForContext(contextWindow, compactionBudget = DEFAULT_COMPACTION_BUDGET) {
      const solvableMax = maxSolvableMaxTokens(contextWindow, compactionBudget);
      if (solvableMax !== null) return Math.min(DEFAULT_MAX_TOKENS, solvableMax);
      return Math.max(1, Math.min(DEFAULT_MAX_TOKENS, contextWindow - 1));
    }

    function baseCapacities(model, maxContextWindow = MAX_USER_CONTEXT_WINDOW, compactionBudget = DEFAULT_COMPACTION_BUDGET) {
      const hasGatewayContext = model && Object.hasOwn(model, 'gatewayContextWindow');
      const hasGatewayMaxTokens = model && Object.hasOwn(model, 'gatewayMaxTokens');
      const fallbackContext = Math.min(DEFAULT_CONTEXT_WINDOW, maxContextWindow);
      const contextWindow = (hasGatewayContext ? model.gatewayContextWindow : model?.contextWindow) ?? fallbackContext;
      const maxTokens = (hasGatewayMaxTokens ? model.gatewayMaxTokens : model?.maxTokens) ?? defaultMaxTokensForContext(contextWindow, compactionBudget);
      return { contextWindow, maxTokens };
    }

    function contextWindowError(value, limit) {
      if (isBlankCapacity(value)) return null;
      if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) return `上下文窗口格式无效，请输入正整数或 K/M（如 ${formatCapacity(limit)}）。`;
      const parsed = parseCapacity(value);
      if (parsed === undefined || !Number.isSafeInteger(parsed) || parsed <= 0) return `上下文窗口格式无效，请输入正整数或 K/M（如 ${formatCapacity(limit)}）。`;
      if (parsed > limit) return `上下文窗口不能大于 ${formatCapacity(limit)}，无法保存。`;
      return null;
    }

    function maxTokensError(value) {
      if (isBlankCapacity(value)) return null;
      if (typeof value === 'number' && (!Number.isSafeInteger(value) || value <= 0)) return '单次最大输出格式无效，请输入正整数或 K/M（如 16K、32K、64K）。';
      const parsed = parseCapacity(value);
      if (parsed === undefined || !Number.isSafeInteger(parsed) || parsed <= 0) return '单次最大输出格式无效，请输入正整数或 K/M（如 16K、32K、64K）。';
      return null;
    }

    // Only restore compatible overrides from an older Host or browser cache.
    // Never repair a live draft on save: invalid input must remain editable.
    function restoredModelOptions(options, limit, models, compactionBudget = DEFAULT_COMPACTION_BUDGET, deferCompaction = false) {
      const baseById = new Map((Array.isArray(models) ? models : []).filter(m => m && typeof m.id === 'string').map(m => [m.id, m]));
      return Object.fromEntries(Object.entries(options).map(([id, opt]) => {
        if (!opt || typeof opt !== 'object' || Array.isArray(opt)) return [id, opt];
        const fields = { ...opt };
        const ctxErr = contextWindowError(fields.contextWindow, limit);
        if (ctxErr) {
          const parsedCtx = parseCapacity(fields.contextWindow);
          const isExceeds = typeof fields.contextWindow !== 'number'
            ? (parsedCtx !== undefined && Number.isSafeInteger(parsedCtx) && parsedCtx > limit)
            : (Number.isSafeInteger(fields.contextWindow) && fields.contextWindow > limit);
          if (isExceeds) fields.contextWindow = formatCapacity(limit) || String(limit);
          else delete fields.contextWindow;
        }
        if (maxTokensError(fields.maxTokens)) delete fields.maxTokens;
        const hasContext = !isBlankCapacity(fields.contextWindow);
        const hasMaxTokens = !isBlankCapacity(fields.maxTokens);
        const model = baseById.get(id);
        if ((hasContext || hasMaxTokens) && (!deferCompaction || model || (hasContext && hasMaxTokens))) {
          const base = baseCapacities(model, limit, compactionBudget);
          const currentW = () => !isBlankCapacity(fields.contextWindow) ? parseCapacity(fields.contextWindow) : base.contextWindow;
          const currentO = () => !isBlankCapacity(fields.maxTokens) ? parseCapacity(fields.maxTokens) : base.maxTokens;
          const isSolvable = () => computeCompactionBudget(currentW(), currentO(), compactionBudget).solvable;
          if (!isSolvable()) {
            if (hasMaxTokens) {
              const clampedO = maxSolvableMaxTokens(currentW(), compactionBudget);
              if (clampedO !== null) fields.maxTokens = formatCapacity(clampedO) || String(clampedO);
              else delete fields.maxTokens;
            }
            if (!isSolvable() && hasContext) {
              delete fields.contextWindow;
              if (!isBlankCapacity(fields.maxTokens) && !isSolvable()) {
                const clampedO = maxSolvableMaxTokens(base.contextWindow, compactionBudget);
                if (clampedO !== null) fields.maxTokens = formatCapacity(clampedO) || String(clampedO);
                else delete fields.maxTokens;
              }
            }
          }
        }
        return [id, fields];
      }));
    }

    function findModelOptionValidationError(options, limit, models, compactionBudget = DEFAULT_COMPACTION_BUDGET) {
      const hasModelsCatalog = Array.isArray(models);
      const list = hasModelsCatalog ? models : [];
      const baseById = new Map(list.filter(m => m && typeof m.id === 'string').map(m => [m.id, m]));
      for (const [id, opt] of Object.entries(options)) {
        if (!opt || typeof opt !== 'object' || Array.isArray(opt)) continue;
        const base = baseById.get(id);
        const name = opt.name || base?.name;
        const label = name && name !== id ? `${name}（${id}）` : id;
        const ctxError = contextWindowError(opt?.contextWindow, limit);
        if (ctxError) {
          const raw = String(opt.contextWindow).trim();
          const shown = raw.length > 32 ? raw.slice(0, 32) + '…' : raw;
          return `${label} 的上下文为 ${shown}。${ctxError}`;
        }
        const outError = maxTokensError(opt?.maxTokens);
        if (outError) {
          const raw = String(opt.maxTokens).trim();
          const shown = raw.length > 32 ? raw.slice(0, 32) + '…' : raw;
          return `${label} 的最大输出为 ${shown}。${outError}`;
        }
        const hasContextOverride = !isBlankCapacity(opt?.contextWindow);
        const hasMaxTokensOverride = !isBlankCapacity(opt?.maxTokens);
        const canEvaluateCompaction = !hasModelsCatalog || Boolean(base) || (hasContextOverride && hasMaxTokensOverride);
        if ((hasContextOverride || hasMaxTokensOverride) && canEvaluateCompaction) {
          const defaults = baseCapacities(base, limit, compactionBudget);
          const effectiveW = hasContextOverride ? parseCapacity(opt.contextWindow) : defaults.contextWindow;
          const effectiveO = hasMaxTokensOverride ? parseCapacity(opt.maxTokens) : defaults.maxTokens;
          const budget = computeCompactionBudget(effectiveW, effectiveO, compactionBudget);
          if (!budget.solvable) {
            const wStr = formatCapacity(effectiveW) || String(effectiveW);
            const oStr = formatCapacity(effectiveO) || String(effectiveO);
            const hStr = formatCapacity(budget.headroomTokens) || String(budget.headroomTokens);
            return `${label} 的生效容量组合（上下文 ${wStr} / 最大输出 ${oStr}）不满足压缩预算要求（扣除 ${hStr} 预留空间后无有效压缩阈值），请调整后再保存。`;
          }
        }
      }
      return null;
    }
    const MODEL_STORAGE_WARNING = '模型配置已在本机生效，但未能写入持久存储，刷新模型目录或重启后可能恢复旧配置，请检查并重新操作。';
    const THINKING_LEVELS = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];
    const REASONING_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];
    const REASONING_LEVEL_LABELS = {
      off: '关闭推理 (Off)',
      low: '轻度 (Low)',
      medium: '中度 (Medium)',
      high: '深度思考 (High)',
      xhigh: '更深 (XHigh)',
      max: '极限 (Max)',
    };
    const REASONING_LEVEL_SHORT = {
      off: 'Off',
      low: 'Low',
      medium: 'Medium',
      high: 'High',
      xhigh: 'XHigh',
      max: 'Max',
    };
    const CAPACITY_PATTERN = /^(\d+(?:\.\d+)?)([km])?$/i;
    const CAPACITY_SCALE = { k: 1000, m: 1000000 };

    function buildReasoningEffortRange(lowerBound, upperBound = lowerBound) {
      const normLower = typeof lowerBound === 'string' ? lowerBound.trim().toLowerCase() : '';
      const normUpper = typeof upperBound === 'string' ? upperBound.trim().toLowerCase() : normLower;
      const startIdx = THINKING_LEVELS.indexOf(normLower);
      const endIdx = THINKING_LEVELS.indexOf(normUpper);
      if (startIdx < 0 && endIdx < 0) return undefined;
      const resolvedStart = startIdx >= 0 ? startIdx : endIdx;
      const resolvedEnd = endIdx >= 0 ? endIdx : startIdx;
      const minIdx = Math.min(resolvedStart, resolvedEnd);
      const maxIdx = Math.max(resolvedStart, resolvedEnd);
      if (maxIdx === 0) return undefined;
      const result = { off: minIdx === 0 ? 'off' : null };
      for (let i = Math.max(1, minIdx); i <= maxIdx; i += 1) {
        const level = THINKING_LEVELS[i];
        result[level] = level;
      }
      return result;
    }

    function resolveReasoningEffortSource(reasoningEfforts) {
      const hasLowerUpper = typeof reasoningEfforts.lower === 'string' || typeof reasoningEfforts.upper === 'string';
      const hasMin = typeof reasoningEfforts.min === 'string';
      const hasOtherLevelKey = THINKING_LEVELS.some(level => level !== 'max' && Object.hasOwn(reasoningEfforts, level));
      const isBareMaxBound = !hasOtherLevelKey
        && typeof reasoningEfforts.max === 'string'
        && reasoningEfforts.max.trim().toLowerCase() !== 'max';
      if (hasLowerUpper || hasMin || isBareMaxBound) {
        const boundLower = reasoningEfforts.lower ?? reasoningEfforts.min;
        const boundUpper = reasoningEfforts.upper ?? reasoningEfforts.max;
        return buildReasoningEffortRange(boundLower, boundUpper) ?? {};
      }
      return reasoningEfforts;
    }

    function getReasoningEffortBounds(reasoningEfforts) {
      if (!reasoningEfforts || typeof reasoningEfforts !== 'object' || Array.isArray(reasoningEfforts)) {
        return { enabled: false, lower: 'off', upper: 'off', levels: [] };
      }
      const source = resolveReasoningEffortSource(reasoningEfforts);
      const activeLevels = REASONING_EFFORT_LEVELS.filter(level => {
        const val = source[level];
        return typeof val === 'string' && val.trim().length > 0;
      });
      if (activeLevels.length === 0) {
        return { enabled: false, lower: 'off', upper: 'off', levels: [] };
      }
      const hasOff = typeof source.off === 'string' && source.off.trim().length > 0;
      const levels = hasOff ? ['off', ...activeLevels] : activeLevels;
      return {
        enabled: true,
        lower: levels[0],
        upper: levels[levels.length - 1],
        levels,
      };
    }

    function parseCapacity(text) {
      if (typeof text === 'number') {
        if (!Number.isFinite(text) || text <= 0) return undefined;
        const rounded = Math.round(text);
        return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : undefined;
      }
      if (typeof text !== 'string') return undefined;
      const trimmed = text.trim();
      if (!trimmed) return undefined;
      const match = CAPACITY_PATTERN.exec(trimmed);
      if (!match) return undefined;
      const suffix = match[2]?.toLowerCase();
      if (!suffix && match[1].includes('.')) return undefined;
      const scale = suffix === 'k' || suffix === 'm' ? CAPACITY_SCALE[suffix] : 1;
      const scaled = Number(match[1]) * scale;
      if (!Number.isFinite(scaled) || scaled <= 0) return undefined;
      const rounded = Math.round(scaled);
      return Number.isSafeInteger(rounded) && rounded > 0 ? rounded : undefined;
    }

    function formatCapacity(value) {
      if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return typeof value === 'string' ? value : '';
      if (value % CAPACITY_SCALE.m === 0) return `${value / CAPACITY_SCALE.m}M`;
      if (value % CAPACITY_SCALE.k === 0) return `${value / CAPACITY_SCALE.k}K`;
      return String(value);
    }

    function formatTime(value) {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      return new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
        hour12: false, timeZoneName: 'short',
      }).format(date);
    }

    // §4 状态标签
    // 一张表同时给出文案与徽章等级：新增状态只改这里，标签与徽章不会各改一处。
    const STATUS = {
      unconfigured: { label: '企业登录尚未设置', badge: 'warn' },
      'signed-out': { label: '未登录', badge: 'idle' },
      authenticating: { label: '等待登录完成', badge: 'authenticating' },
      ready: { label: '已登录', badge: 'success' },
      expired: { label: '授权已过期', badge: 'warn' },
      unreachable: { label: '暂时无法连接登录服务', badge: 'error' },
      error: { label: '需要处理', badge: 'error' },
    };
    const STORAGE_RECOVERY_NOTICE = '本地凭据存储繁忙，正在自动重试';
    const SESSION_VERIFYING_NOTICE = '正在核验企业会话';
    const SESSION_RENEWING_NOTICE = '企业会话待续期';
    const SESSION_RELOGIN_TOOLTIP = `${SESSION_RENEWING_NOTICE}，点击重新登录`;
    const confirmedSessionViews = new WeakSet();
    const projectedSessionDeadlines = new WeakMap();

    // §4.1 会话状态派生
    // view.state 只在这里读一次：其余代码用布尔量判断，新增状态时只改这里。
    function deriveSessionUi(view) {
      const state = typeof view?.state === 'string' ? view.state : null;
      return {
        state,
        known: state !== null && Object.hasOwn(STATUS, state),
        ready: state === 'ready',
        authenticating: state === 'authenticating',
        signedOut: state === 'signed-out',
        expired: state === 'expired',
        // `renewal` is the Host's own answer to "can this session renew itself".
        // Unknown (older Host, or no grant) stays optimistic so nothing regresses.
        renewable: view?.renewal !== 'unavailable',
        expiredRenewable: state === 'expired' && view?.renewal === 'available',
        expiredUnrenewable: state === 'expired' && view?.renewal === 'unavailable',
        unreachable: state === 'unreachable',
        storageRecovering: state === 'unreachable' && view?.error === 'IAM_CREDENTIALS_UNAVAILABLE',
        signOutPending: state === 'error' && view?.canSignOut === true,
        failed: state === 'error',
        unconfigured: state === 'unconfigured',
      };
    }

    function sessionDeadline(view, ui = deriveSessionUi(view)) {
      const value = ui.ready ? view.accessExpiresAt : ui.expiredRenewable ? view.refreshExpiresAt : null;
      // A Host may omit a deadline. Its status still applies, and SSE and
      // foreground reads continue to revalidate it.
      const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
      return Number.isFinite(parsed) ? parsed : null;
    }

    function sessionMonotonicNow() {
      return typeof performance === 'undefined' ? Date.now() : performance.now();
    }

    function projectSampledDeadline(view, from, at = sessionDeadline(view)) {
      const sampledAt = view?.sampledAt;
      if (at !== null && Number.isSafeInteger(sampledAt) && sampledAt >= 0 && sampledAt < at) {
        return from + (at - sampledAt);
      }
    }

    function rememberSampledDeadline(view, startedAt) {
      const projectedAt = projectSampledDeadline(view, startedAt);
      if (projectedAt !== undefined) projectedSessionDeadlines.set(view, projectedAt);
    }

    function presentSession(view) {
      const ui = deriveSessionUi(view);
      const projectedAt = projectedSessionDeadlines.get(view);
      const deadline = sessionDeadline(view, ui);
      const verifying = projectedAt === undefined
        ? deadline !== null && deadline <= Date.now() && !confirmedSessionViews.has(view)
        : projectedAt <= sessionMonotonicNow();
      return { ...ui, verifying, ready: ui.ready && !verifying };
    }

    function accountStatusLabel(ui) {
      if (ui.verifying) return SESSION_VERIFYING_NOTICE;
      if (ui.expiredRenewable) return SESSION_RENEWING_NOTICE;
      if (ui.signOutPending) return '退出结果未确认';
      if (ui.storageRecovering) return '正在恢复会话';
      if (ui.expiredUnrenewable) return '会话已过期，需重新登录';
      return ui.known ? statusLabel(ui.state) : '未知状态';
    }

    // §4.2 模型目录派生
    // modelAccess.state 与 stale/configured 只在这里读；调用方用布尔量组合。
    function deriveModelUi(view) {
      const access = view?.modelAccess;
      const state = typeof access?.state === 'string' ? access.state : null;
      return {
        state,
        configured: access?.configured === true,
        ready: state === 'ready',
        loading: state === 'loading',
        failed: state === 'error',
        stale: access?.stale === true,
        models: Array.isArray(access?.models) ? access.models : [],
        manualTruncated: Number.isInteger(access?.manualTruncated) && access.manualTruncated > 0 ? access.manualTruncated : 0,
        error: access?.error ?? null,
      };
    }

    function onboardingModelCatalogueReady(modelUi) {
      return modelUi.ready && !modelUi.stale && !modelUi.error;
    }

    function onboardingModelSelectable(modelUi, id) {
      const model = modelUi.models.find((entry) => entry?.id === id);
      return model?.enabled === true && model.streaming !== false;
    }

    function confirmedPreferredModelId(view, modelUi = deriveModelUi(view)) {
      const id = view?.modelAccess?.defaultModelId;
      if (!onboardingModelCatalogueReady(modelUi) || view?.modelAccess?.selectionError
        || typeof id !== 'string' || !id.trim()) return null;
      return onboardingModelSelectable(modelUi, id) ? id : null;
    }

    function deriveActivationNotice(view, writeState, modelPending) {
      if (writeState === 'unknown') return { label: '凭证待核对', banner: '个人访问凭证保存结果未确认。' };

      const gateway = deriveGatewayUi(view?.gatewayCredential);
      if (gateway.unconfigured) return { label: '凭证待配置', banner: '尚未保存个人访问凭证。' };
      if (gateway.ownerMismatch) return { label: '凭据账号不匹配', banner: '个人访问凭证属于其他账号。' };
      if (gateway.rebindRequired) return { label: '凭证待更新', banner: '个人访问凭证需要重新录入。' };
      if (gateway.invalid) return { label: '凭据状态需核对', banner: '个人访问凭证信息需要检查，已保留。' };
      if (!gateway.configured) return { label: '凭据状态需核对', banner: '无法确认个人访问凭证状态。' };
      if (writeState === 'pending') return { label: '凭证待确认', banner: '正在确认个人访问凭证保存结果。' };

      if (modelPending) return { label: '模型待核对', banner: '首选企业模型保存结果待核对。' };
      const catalogue = deriveModelUi(view);
      if (catalogue.loading) return { label: '模型同步中' };
      if (catalogue.failed || catalogue.error) return { label: '模型同步异常', banner: '企业模型目录同步失败。' };
      if (catalogue.stale) return { label: '模型待刷新', banner: '企业模型目录需要刷新。' };
      if (!catalogue.ready) return { label: '模型状态待确认', banner: '无法确认企业模型状态。' };
      if (confirmedPreferredModelId(view, catalogue)) return null;
      const hasStreamableModel = catalogue.models.some((model) => typeof model?.id === 'string' && model.id && model.streaming !== false);
      return {
        label: '模型待配置',
        banner: hasStreamableModel ? '请选择首选企业模型。' : '首选企业模型尚未就绪。',
      };
    }

    // §5 HTTP 封装
    async function readJson(response, startedAt) {
      try {
        const body = await response.json();
        // The Host cannot sample before this request starts. Use that bound
        // so time spent waiting for the response does not extend the deadline.
        if (response.ok) rememberSampledDeadline(body?.view ?? body, startedAt);
        return body;
      } catch {
        return null;
      }
    }

    async function fetchView({ signal } = {}) {
      const startedAt = sessionMonotonicNow();
      const response = signal ? await fetch('/api/forge-iam/view', { signal }) : await fetch('/api/forge-iam/view');
      const view = await readJson(response, startedAt);
      if (!response.ok) throw new Error(view?.error?.code ?? 'IAM_VIEW_FAILED');
      return view;
    }

    async function getJson(path, { signal, headers } = {}) {
      const startedAt = sessionMonotonicNow();
      const response = headers || signal ? await fetch(path, { signal, ...(headers ? { headers } : {}) }) : await fetch(path);
      return { ok: response.ok, status: response.status, body: await readJson(response, startedAt) };
    }

    // 请求超时是登录弹窗的护栏：没有它，等待中的请求会让空白窗口永远停住。
    async function postJson(path, { timeoutMs = 0, payload, signal } = {}) {
      const controller = !signal && timeoutMs > 0 && typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
      const requestSignal = signal ?? controller?.signal;
      const body = payload === undefined ? '{}' : JSON.stringify(payload);
      try {
        const startedAt = sessionMonotonicNow();
        const response = await fetch(path, { method: 'POST', headers: REQUEST_HEADERS, body, ...(requestSignal ? { signal: requestSignal } : {}) });
        return { ok: response.ok, status: response.status, body: await readJson(response, startedAt) };
      } catch (error) {
        if (error?.name === 'AbortError') return { ok: false, status: 0, body: { error: { code: 'IAM_REQUEST_TIMEOUT' } } };
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function putJson(path, payload, { signal } = {}) {
      const startedAt = sessionMonotonicNow();
      const response = await fetch(path, { method: 'PUT', headers: REQUEST_HEADERS, body: JSON.stringify(payload), ...(signal ? { signal } : {}) });
      return { ok: response.ok, status: response.status, body: await readJson(response, startedAt) };
    }

    const CREDENTIAL_SAVE_TIMEOUT_MS = 60000;
    const CREDENTIAL_SAVE_UNKNOWN_NOTICE = '保存结果未确认，服务端可能已处理完成。请勿重复操作，关闭并重启小原 Work 后核查当前状态。';
    // A single in-page barrier covers both entry points. An unknown outcome has
    // no safe local resolution; a view refresh cannot attribute a write.
    const credentialWrite = { state: 'idle', listeners: new Set() };
    function setCredentialWriteState(state) {
      credentialWrite.state = state;
      for (const listener of credentialWrite.listeners) listener(state);
    }
    function beginCredentialWrite() {
      if (credentialWrite.state !== 'idle') return false;
      setCredentialWriteState('pending');
      return true;
    }
    function useCredentialWriteState() {
      const [state, setState] = React.useState(credentialWrite.state);
      React.useEffect(() => {
        credentialWrite.listeners.add(setState);
        return () => credentialWrite.listeners.delete(setState);
      }, []);
      return state;
    }

    // Bound the whole operation, including body consumption, even if fetch or
    // response.json() ignores abort. A late result has no path back to the UI.
    async function putCredential(payload) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let timer;
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => { resolve(null); controller?.abort(); }, CREDENTIAL_SAVE_TIMEOUT_MS);
      });
      try {
        const request = (async () => {
          const response = await fetch('/api/forge-iam/credential', {
            method: 'PUT', headers: REQUEST_HEADERS, body: JSON.stringify(payload),
            ...(controller ? { signal: controller.signal } : {}),
          });
          // Unlike general-purpose readJson, a missing or truncated receipt
          // cannot confirm a credential write, even when the status is 200.
          return { ok: response.ok, status: response.status, body: await response.json() };
        })();
        return await Promise.race([request, deadline]);
      } catch {
        // Network and response-body failures can happen after server commit.
        return null;
      } finally {
        clearTimeout(timer);
      }
    }

    async function deleteJson(path) {
      const startedAt = sessionMonotonicNow();
      const response = await fetch(path, { method: 'DELETE', headers: REQUEST_HEADERS });
      return { ok: response.ok, status: response.status, body: await readJson(response, startedAt) };
    }

    // 响应里的错误码只有一个读取口：调用方判断 result.ok 即可，不要再自己解包。
    function resultCode(result) { return result.body?.error?.code ?? 'IAM_REQUEST_FAILED'; }
    function resultNotice(result) { return errorNotice(resultCode(result)); }

    // These errors are raised before the atomic gateway transaction commits.
    // Other error codes can also be raised by post-commit lifecycle checks.
    const CREDENTIAL_PRECOMMIT_ERRORS = new Set([
      'IAM_REQUEST_INVALID', 'IAM_REQUEST_TOO_LARGE', 'IAM_REQUEST_HEADER_REQUIRED',
      'IAM_GATEWAY_KEY_INVALID', 'IAM_GATEWAY_URL_INVALID', 'IAM_GATEWAY_URL_MISMATCH', 'IAM_GATEWAY_OWNER_MISSING',
      'IAM_GATEWAY_ATOMIC_UNVERIFIED', 'IAM_GATEWAY_LEGACY_READ_ONLY', 'IAM_GATEWAY_CHANGED',
      'IAM_UNAUTHENTICATED', 'IAM_CONNECTION_UNAVAILABLE', 'IAM_METHOD_NOT_ALLOWED', 'IAM_NOT_FOUND',
    ]);
    function credentialSaveOutcome(result) {
      if (!result) return 'unknown';
      if (!result.ok) return CREDENTIAL_PRECOMMIT_ERRORS.has(resultCode(result)) ? 'rejected' : 'unknown';
      const view = result.body?.view;
      if (!view || typeof view !== 'object' || Array.isArray(view)
        || !deriveSessionUi(view).ready || !deriveGatewayUi(view.gatewayCredential).configured
        || view.gatewayCredential.matchesAccount === false) return 'unknown';
      return 'saved';
    }

    // §6 网关状态与徽章
    // 每种重录原因对应一句具体指引；未知原因保留通用说法。凭证原文只在创建时
    // 展示一次、本机无法查看，所以出路一律是到网关控制台重新创建（issue #910）。
    const REBIND_ACTION = '请到企业 AI 网关重新创建个人访问凭证，再粘贴到下方。';
    const REBIND_NOTICES = Object.freeze({
      'issuer-changed': `企业身份签发方已变更，无法确认原凭证属于当前企业身份，原凭证不再发送。${REBIND_ACTION}`,
      'legacy-unbound': `该凭证来自旧版本，未记录企业身份签发方，无法确认它属于当前企业身份，原凭证不再发送。${REBIND_ACTION}`,
      'address-missing': `该凭证未记录网关地址，无法确定发送目标，原凭证不再发送。${REBIND_ACTION}`,
      'issuer-missing': `该凭证未记录企业身份签发方，无法确认它属于当前企业身份，原凭证不再发送。${REBIND_ACTION}`,
    });
    const rebindNotice = reason => REBIND_NOTICES[reason]
      ?? `无法确认原凭证属于当前企业身份，原凭证不再发送。${REBIND_ACTION}`;
    const GATEWAY_STATUS = {
      unknown: { label: '凭据状态尚未确认', badge: 'warn' },
      unconfigured: { label: '未保存', badge: 'idle' },
      configured: { label: '已保存', badge: 'success' },
      'owner-mismatch': { label: '属于其他账号，请核对记录', badge: 'error' },
      'rebind-required': { label: '需重新录入', badge: 'warn' },
      invalid: { label: '记录不一致，已保留', badge: 'error' },
    };
    const statusLabel = state => (STATUS[state] ? STATUS[state].label : '未知状态');
    const statusBadge = state => (STATUS[state] ? STATUS[state].badge : 'error');
    const gatewayLabel = (state, fallback) => (GATEWAY_STATUS[state] ? GATEWAY_STATUS[state].label : fallback);
    const gatewayBadge = state => (GATEWAY_STATUS[state] ? GATEWAY_STATUS[state].badge : 'error');

    // §6.1 网关凭据派生
    // 凭据状态只在这里读；fallback 由调用点决定（未确认用 unknown、待配置用 unconfigured）。
    function deriveGatewayUi(credential, fallback = 'unknown') {
      const state = typeof credential?.state === 'string' && Object.hasOwn(GATEWAY_STATUS, credential.state) ? credential.state : fallback;
      return {
        state,
        configured: state === 'configured',
        unconfigured: state === 'unconfigured',
        unknown: state === 'unknown',
        ownerMismatch: state === 'owner-mismatch',
        rebindRequired: state === 'rebind-required',
        rebindReason: typeof credential?.rebindReason === 'string' ? credential.rebindReason : null,
        // 企业配置拥有目标地址时，界面不提供改地址入口（issue #226）。
        addressAuthoritative: credential?.addressAuthoritative === true,
        invalid: state === 'invalid',
      };
    }


    // §7 登录窗口
    const SIGN_IN_TIMEOUT_MS = 15000;
    // Warn before the sliding refresh window ends; the Host renews well ahead of
    // it, so reaching this window means renewal is not happening.
    const RENEWAL_WARNING_MS = 300000;
    // A blank window reads as a broken popup. The window itself cannot be
    // created after the awaited sign-in request (browsers treat that as a
    // blocker), so it is rendered as a quiet spinner page instead of an empty
    // document; it is replaced by the IAM page as soon as the URL arrives.
    const LOGIN_PLACEHOLDER = '<!doctype html><meta charset="utf-8"><title>企业登录</title>'
      + '<style>html,body{height:100%}body{margin:0;display:grid;place-items:center;'
      + 'background:#fff;color:#8b949e;font:12px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}'
      + '.wrap{display:flex;flex-direction:column;align-items:center;gap:12px}'
      + '.spinner{width:18px;height:18px;border:2px solid #e6e8eb;border-top-color:#2563eb;'
      + 'border-radius:50%;animation:heluo-spin .9s linear infinite}'
      + '@media (prefers-color-scheme:dark){body{background:#151517;color:#6e7681}'
      + '.spinner{border-color:#2d2f33;border-top-color:#3b82f6}}'
      + '@media (prefers-reduced-motion:reduce){.spinner{animation:none;border-top-color:#2563eb}}'
      + '@keyframes heluo-spin{to{transform:rotate(360deg)}}</style>'
      + '<div class="wrap"><div class="spinner" role="status" aria-label="正在打开企业登录"></div>'
      + '<p id="heluo-login-message" style="margin:0">正在打开企业登录…</p></div>';

    // The popup is opened before the server answers so that a user gesture
    // exists. Until then it must not look broken: render a readable status page
    // that later becomes the fallback surface when navigation cannot happen.
    function writeLoginMessage(popup, title, detail = '') {
      if (!popup) return;
      try {
        popup.document.open();
        popup.document.write('<!doctype html><meta charset="utf-8"><title>企业登录</title>'
          + '<body style="margin:0;padding:28px;font:13px/1.6 system-ui,-apple-system,sans-serif;color:#1f2328;background:#fff">'
          + `<p style="margin:0 0 6px;font-weight:600">${title}</p>`
          + (detail ? `<p style="margin:0;color:#57606a">${detail}</p>` : '')
          + '</body>');
        popup.document.close();
      } catch { /* cross-origin popup: keep whatever it shows */ }
    }

    function startDesktopLogin(view) {
      if (view?.loginPresentation !== 'desktop') return false;
      window.location.assign('/__heluo_desktop_iam__/sign-in');
      return true;
    }

    function openLoginWindow() {
      try {
        const popup = window.open('', '_blank');
        if (popup) {
          try {
            popup.document.open();
            popup.document.write(LOGIN_PLACEHOLDER);
            popup.document.close();
          } catch { /* about:blank stays usable for navigation */ }
          // Tell the callback page this is a dedicated login window. A name
          // survives the cross-origin round trip and is the only signal that
          // closing is safe: the same callback also runs in the working tab
          // when the popup fallback takes over, and that tab must stay open.
          try { popup.name = 'dsh-iam-login'; } catch { /* name is advisory */ }
          try { popup.opener = null; } catch { /* cross-origin about:blank is still usable */ }
        }
        return popup;
      } catch {
        return null;
      }
    }

    function navigateLoginWindow(popup, url) {
      if (!popup) {
        if (url) {
          try { window.open(url, '_blank', 'noopener,noreferrer'); } catch { /* visible fallback link remains */ }
        }
        return;
      }
      if (!url) {
        writeLoginMessage(popup, '没有收到企业登录地址', '登录服务未返回授权地址。请关闭本页后重试；如果持续出现，请联系管理员检查 IAM 配置。');
        return;
      }
      try {
        popup.location.replace(url);
      } catch {
        writeLoginMessage(popup, '无法自动打开企业登录页', '浏览器阻止了跳转。本页会尝试在当前标签页继续；若仍未跳转，请使用页面上的“打开登录页”链接。');
        try { popup.close(); } catch { /* already closed */ }
        try { window.location.assign(url); } catch { /* fallback link remains */ }
        return;
      }
      // Some embedded browsers keep the pre-opened window on about:blank when
      // the navigation is refused. Detect that and continue in this tab.
      setTimeout(() => {
        try {
          if (popup.closed) return;
          if (popup.location.href === 'about:blank') window.location.assign(url);
        } catch { /* cross-origin means the navigation happened */ }
      }, 1500);
    }

    async function writeClipboardText(text) {
      const clipboard = window.navigator?.clipboard;
      if (typeof clipboard?.writeText !== 'function') throw new Error('unavailable');
      // Invoke before any await to retain the browser's user activation.
      const receipt = clipboard.writeText(text);
      if (!receipt || typeof receipt.then !== 'function') throw new Error('unconfirmed');
      await receipt;
    }

    const COPY_LOGIN_LINK_OK = '登录链接已复制，请粘贴到浏览器（如 Edge / Chrome）打开，勿转发他人。';
    const COPY_LOGIN_LINK_MANUAL = '未能自动复制。请选中下方登录链接，用 Ctrl+C 或 ⌘C 复制后在浏览器打开。';
    const EMPTY_LOGIN_LINK = { authorizationUrl: null, showManualLoginLink: false };

    function loginResponseSuperseded(view, observed) {
      const observedSession = deriveSessionUi(observed);
      // The Host can publish the active attempt before returning its URL.
      if (!observed || observedSession.authenticating) return false;
      if (Number.isSafeInteger(view?.sampledAt) && Number.isSafeInteger(observed.sampledAt)) {
        return observed.sampledAt >= view.sampledAt;
      }
      return observedSession.ready || observed.error === 'IAM_ATTEMPT_EXPIRED' || observed.error === 'IAM_ATTEMPT_CANCELLED';
    }

    function makeCopyLoginLink({ getUrl, isBlocked = () => false, setState }) {
      return async () => {
        const url = getUrl();
        if (!url || isBlocked()) return;
        try {
          await writeClipboardText(url);
          setState((current) => (current.authorizationUrl === url && !isBlocked()
            ? { ...current, notice: COPY_LOGIN_LINK_OK, showManualLoginLink: false }
            : current));
        } catch {
          setState((current) => (current.authorizationUrl === url && !isBlocked()
            ? { ...current, notice: COPY_LOGIN_LINK_MANUAL, showManualLoginLink: true }
            : current));
        }
      };
    }

    function renderManualLoginLink(h, { authorizationUrl, showManualLoginLink }) {
      if (!authorizationUrl || !showManualLoginLink) return null;
      return h('input', {
        type: 'text',
        'aria-label': '登录链接',
        value: authorizationUrl,
        readOnly: true,
        autoComplete: 'off',
        spellCheck: false,
        onFocus: (event) => event.currentTarget.select(),
        style: { ...inputStyle, width: '100%', minWidth: 0 },
      });
    }

    // §8 本地存储
    // 键名、序列化与失败兜底都收在这里，其余代码不直接访问浏览器存储。
    // 存储不可用或配额不足时，读操作返回默认值、写操作捕获异常并返回 false，由需要持久化确认的调用方显式报错。
    function createClientStore() {
      const read = (key) => {
        try { return window.localStorage.getItem(key); } catch { return null; }
      };
      const write = (key, value) => {
        try { window.localStorage.setItem(key, value); return true; } catch { /* localStorage 不可用或配额满时交由调用方处理 */ return false; }
      };
      const remove = (key) => {
        try { window.localStorage.removeItem(key); } catch { /* 同上 */ }
      };
      const readObject = (key, fallback) => {
        try {
          const parsed = JSON.parse(read(key) ?? 'null');
          return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
        } catch {
          return fallback;
        }
      };
      return {
        marker: {
          read: () => read(ONBOARDING_KEY),
          write: (value) => write(ONBOARDING_KEY, value),
        },
        modelOptions: {
          read: () => readObject(MODEL_OPTIONS_KEY, {}),
          write: (next) => write(MODEL_OPTIONS_KEY, JSON.stringify(next)),
        },
        avatar: {
          read: () => readObject(USER_AVATAR_KEY, {}),
          write: (next) => write(USER_AVATAR_KEY, JSON.stringify(next)),
        },
        models: {
          read(key) {
            if (!key) return [];
            try {
              const parsed = JSON.parse(read(key) ?? '[]');
              return Array.isArray(parsed) ? parsed : [];
            } catch {
              return [];
            }
          },
          write(key, models) {
            if (!key) return;
            if (Array.isArray(models) && models.length > 0) write(key, JSON.stringify(models));
          },
          remove,
          // 清掉旧版条目与全部 v2 条目：换账号或网关后不得把上一个身份的目录留给下一个人。
          purge(prefix, legacy) {
            try {
              const stale = [];
              for (let index = 0; index < window.localStorage.length; index += 1) {
                const key = window.localStorage.key(index);
                if (key && (key === legacy || key.startsWith(prefix))) stale.push(key);
              }
              for (const key of stale) remove(key);
            } catch { /* 同上 */ }
          },
        },
      };
    }
    const clientStore = createClientStore();

    function readMarker() { return clientStore.marker.read(); }
    function writeMarker(value) { clientStore.marker.write(value); }
    function readModelOptions() { return clientStore.modelOptions.read(); }
    function writeModelOptions(next) { clientStore.modelOptions.write(next); }

    // §9 错误文案
    // 错误码 → 用户文案。与宿主 MESSAGES（src/managed-models.mjs）同码同句，
    // 由 test/client-error-text.test.mjs 双向比对：宿主新增错误码时这里必须补齐。
    // 用无原型对象承载：码来自服务端，不能让 Object.prototype 上的键被当成文案。
    const ERROR_NOTICE = Object.freeze(Object.assign(Object.create(null), {
      // 会话与登录
      IAM_REQUEST_HEADER_REQUIRED: '操作未完成，请刷新页面后重试。',
      IAM_DESKTOP_PRESENTATION_REQUIRED: '请在小原 Work 内完成企业登录。',
      IAM_UNCONFIGURED: '企业登录尚未设置完成，请联系管理员。',
      IAM_CREDENTIALS_UNAVAILABLE: '凭据存储不可用，暂时无法登录。',
      IAM_CREDENTIALS_CLEAR_FAILED: '无法清除本设备的登录信息，请联系管理员。',
      IAM_REVOCATION_FAILED: '已在此设备退出。服务器拒绝撤销令牌，令牌可能仍然有效。',
      IAM_REVOCATION_UNKNOWN: '令牌撤销结果尚未确认。',
      IAM_EXCLUSIVE_CONFLICT: '登录设置有冲突，请联系管理员。',
      // 视图接口把独占配置冲突作为原始原因（不带 IAM_ 前缀）回传，同一
      // 条件必须与问题清单同句，不能落到兜底文案再显示一遍。
      'exclusive-violation': '登录设置有冲突，请联系管理员。',
      'exclusive-check-unavailable': '暂时无法确认登录设置是否与其他插件冲突，请稍后重试。',
      IAM_UNREACHABLE: '暂时无法连接登录服务，请稍后重试。',
      IAM_REQUEST_TIMEOUT: '登录服务响应超时，请检查网络后重试。',
      IAM_STATE_MISMATCH: '登录未能完成，请重新登录。',
      IAM_CALLBACK_INVALID: '登录未能完成，请重新登录。',
      IAM_ATTEMPT_EXPIRED: '登录尝试已过期，请重新登录。',
      IAM_INVALID_GRANT: '登录已失效，请重新登录。',
      IAM_REAUTH_REQUIRED: '登录已失效，请重新登录。',
      IAM_RENEWAL_UNCONFIRMED: '企业账号续期未确认，请重新登录。',
      IAM_NOT_SIGNED_IN: '请先登录企业账号。',
      IAM_ATTEMPT_CANCELLED: '登录已取消，请重新登录。',
      IAM_CALLBACK_UNAVAILABLE: '登录服务暂不可用，请刷新页面后重试。',
      IAM_CALLBACK_PORT_UNAVAILABLE: '登录回调端口被占用，暂时无法登录，请联系管理员。',
      IAM_CALLBACK_BIND_FAILED: '登录回调地址无法启用，请联系管理员检查登录配置。',
      IAM_CONFIG_INVALID: '企业登录设置有误，请联系管理员。',
      IAM_CLIENT_AUTH_UNVERIFIED: '无法验证本机的企业登录凭据，请联系管理员核对本机预置的客户端密钥。',
      IAM_CLIENT_AUTH_CHANGED: '客户端认证已变化，请刷新登录状态后重新登录。',
      IAM_CLIENT_AUTH_CONTEXT_INVALID: '当前会话与企业登录配置不匹配，请重新登录。',
      // 三个时间类校验码同一句。时钟偏差是最常见的原因，但令牌缺失 iat 或时间声明
      // 类型错误也返回同一组码，所以把对时写成排查的第一步，而不是定论。
      IAM_ID_TOKEN_ISSUED_AT: '登录未完成：企业身份令牌的时间校验未通过。常见原因是本机系统时间与企业认证服务器偏差过大，请先校准系统时间与时区后重新登录；仍失败请联系管理员核对认证服务。',
      IAM_ID_TOKEN_NOT_BEFORE: '登录未完成：企业身份令牌的时间校验未通过。常见原因是本机系统时间与企业认证服务器偏差过大，请先校准系统时间与时区后重新登录；仍失败请联系管理员核对认证服务。',
      IAM_ID_TOKEN_EXPIRED: '登录未完成：企业身份令牌的时间校验未通过。常见原因是本机系统时间与企业认证服务器偏差过大，请先校准系统时间与时区后重新登录；仍失败请联系管理员核对认证服务。',
      IAM_DISPOSED: '登录服务已关闭，请刷新页面。',
      IAM_GRANT_CONTEXT_MISMATCH: '登录状态已变化，请重新登录。',
      IAM_REFRESH_SUBJECT_MISMATCH: '登录状态已变化，请重新登录。',
      IAM_GATEWAY_KEY_INVALID: '个人访问凭证无法保存，请重新粘贴网关提供的凭证。',
      IAM_GATEWAY_CREDENTIAL_REBIND_REQUIRED: '无法确认个人访问凭证属于当前企业身份，请到企业 AI 网关重新创建，并在“设置 → 企业账号”保存。',
      IAM_GATEWAY_URL_MISMATCH: '网关地址与企业配置不一致，凭证未保存。',
      IAM_GATEWAY_BINDING_INCOMPLETE: '缺少可信的企业身份或网关地址，凭证未保存。',
      IAM_GATEWAY_URL_INVALID: '请输入有效的 HTTP 或 HTTPS 网关地址。',
      // 自动获取网关凭证（换票服务）
      IAM_GATEWAY_CLAIM_UNCONFIGURED: '未配置自动获取凭证服务，请前往企业 AI 网关手动创建并粘贴个人访问凭证。',
      IAM_GATEWAY_CLAIM_IDENTITY_MISSING: '无法获取当前企业账号信息，无法自动获取凭证，请重新登录后重试或手动填写。',
      IAM_GATEWAY_CLAIM_NOT_WHITELISTED: '当前账号暂未开通自动获取凭证权限，请联系管理员加入白名单，或前往企业 AI 网关手动创建凭证。',
      IAM_GATEWAY_CLAIM_TEAM_NOT_BOUND: '当前账号尚未绑定可用团队，无法自动获取凭证，请联系管理员配置团队归属，或手动填写凭证。',
      IAM_GATEWAY_CLAIM_KEY_UNAVAILABLE: '系统检测到已有凭证但无法再次下发明文，请使用此前保存的凭证，或联系管理员重置后重新获取。',
      IAM_GATEWAY_CLAIM_EMPTY_KEY: '自动获取凭证服务未返回可用凭证，请稍后重试或前往企业 AI 网关手动创建凭证。',
      IAM_GATEWAY_CLAIM_USER_CONFLICT: '当前账号在网关侧存在身份冲突，请联系管理员处理，或手动填写个人访问凭证。',
      IAM_GATEWAY_CLAIM_UNAUTHORIZED: '自动获取凭证服务鉴权失败，请联系管理员核对客户端配置，或手动填写个人访问凭证。',
      IAM_GATEWAY_CLAIM_GATEWAY_AUTH_FAILED: '自动获取凭证服务访问上游网关鉴权失败，请联系管理员排查，或手动填写个人访问凭证。',
      IAM_GATEWAY_CLAIM_REQUEST_INVALID: '自动获取凭证请求参数不合规，请联系管理员核对配置，或手动填写个人访问凭证。',
      IAM_GATEWAY_CLAIM_IN_PROGRESS: '正在为当前账号生成个人访问凭证，请稍后重试。',
      IAM_GATEWAY_CLAIM_RATE_LIMITED: '自动获取凭证请求过于频繁，请稍后重试或手动填写个人访问凭证。',
      IAM_GATEWAY_CLAIM_UNAVAILABLE: '暂时无法连接自动获取凭证服务，请检查网络后重试，或前往企业 AI 网关手动创建凭证。',
      IAM_GATEWAY_CLAIM_FAILED: '自动获取个人访问凭证未成功，请重试或前往企业 AI 网关手动创建凭证。',
      // 模型门禁与网关：与宿主 MESSAGES 同码同句
      ENTERPRISE_GATEWAY_CREDENTIAL_REJECTED: '网关未接受个人访问凭证，请在“设置 → 企业账号”检查或更换凭证。',
      ENTERPRISE_GATEWAY_CREDENTIAL_UNSENDABLE: '保存的网关凭证无法用于发送请求，请重新粘贴网关提供的凭证。',
      ENTERPRISE_GATEWAY_FORBIDDEN: '当前账号没有此模型的使用权限，请联系管理员。',
      ENTERPRISE_GATEWAY_RATE_LIMIT: '请求过于频繁，请稍后重试。',
      ENTERPRISE_GATEWAY_QUOTA_EXHAUSTED: '所选模型的额度已用尽，请更换模型或联系管理员。',
    ENTERPRISE_GATEWAY_IAM_TOKEN_REJECTED: '企业身份令牌已失效，请重新登录后再试。',
    ENTERPRISE_GATEWAY_CREDENTIAL_REVOKED: '个人访问凭证已被回收，请联系管理员重新申领。',
    ENTERPRISE_GATEWAY_CREDENTIAL_SUSPENDED: '个人访问凭证已被暂停，请联系管理员。',
    ENTERPRISE_GATEWAY_IDENTITY_MISMATCH: '登录身份与凭证绑定账号不一致，请重新登录后重试。',
    ENTERPRISE_GATEWAY_CLIENT_NOT_RECOGNIZED: '当前客户端的标识未被企业网关识别，请升级客户端或联系管理员核准。',
    ENTERPRISE_GATEWAY_BUDGET_EXHAUSTED: '所选模型的预算已用尽，请联系管理员或更换模型。',
      ENTERPRISE_GATEWAY_CALL_FAILED: '本次请求未完成，请重试；持续失败请联系管理员。',
      ENTERPRISE_GATEWAY_UNAVAILABLE: '暂时无法连接企业模型，请稍后重试。',
      ENTERPRISE_GATEWAY_STREAM_START_INTERRUPTED: '企业模型已接收请求，回答开始前连接中断。',
      ENTERPRISE_GATEWAY_STREAM_INTERRUPTED: '企业模型的回答中途断开。',
      ENTERPRISE_GATEWAY_REQUEST_REJECTED: '网关拒绝了本次请求，请检查网关地址或所选模型是否支持当前参数。',
      ENTERPRISE_REQUEST_UNSUPPORTED: '这次请求的内容无法发送：所选模型可能不支持图片，或图片附件已不可用。之后的请求会自动省略图片，也可以更换支持图片的模型。',
      ENTERPRISE_MODEL_REASONING_UNSUPPORTED: '所选模型的推理档位不受支持，请重新选择思考级别。',
      IAM_MANUAL_MODEL_INVALID: '模型 ID 不能为空且长度不得超过 200 个字符。',
      IAM_MANUAL_MODEL_LIMIT: '手动添加的模型数量已达上限（最多 100 个）。',
      IAM_MANUAL_MODEL_NOT_FOUND: '未找到指定的手动模型。',
      IAM_MANUAL_MODEL_CONFLICT: '该模型已在当前目录中，请直接启用，无需重复添加。',
      ENTERPRISE_MODEL_CATALOG_INVALID: '网关返回的模型列表无法识别，请联系管理员检查网关。',
      ENTERPRISE_MODELS_UNAVAILABLE: '企业模型暂不可用，请联系管理员检查配置。',
      ENTERPRISE_MODEL_SYNC_CANCELLED: '模型目录同步被中断，请重试。',
      ENTERPRISE_MODEL_NOT_ALLOWED: '此模型未由企业开放，请选择企业提供的模型。',
      IAM_MODEL_CONTEXT_CHANGED: '账号或凭证已变化，请重新选择模型后再试。',
      IAM_MODEL_PREFERENCE_PENDING: '上一次模型选择仍在保存，请先核对结果。',
      IAM_GATEWAY_BINDING_CHANGED: '网关地址或账号已变化，请重新选择模型后再试。',
      // 认证服务与凭据存储在请求发出前失败：说清楚能做什么，不暴露内部模块名。
      ENTERPRISE_IAM_UNAVAILABLE: '企业认证服务暂不可达，请稍后重试。',
      ENTERPRISE_IAM_RENEWAL_UNCONFIRMED: '企业账号续期未确认，请检查登录状态后重试。',
      ENTERPRISE_CREDENTIAL_STORAGE_UNAVAILABLE: '凭据安全存储暂不可用，请检查系统密钥环或联系管理员。',
      ENTERPRISE_CREDENTIAL_INVALID: '提交的扩展令牌或扩展声明不合规，请检查后重试。',
      ENTERPRISE_CREDENTIAL_OWNER_MISMATCH: '该令牌属于另一个企业账号，请重新登录后再操作。',
      ENTERPRISE_CREDENTIAL_PENDING: '上一次保存尚未完成，请稍后重试。',
      IAM_LOGIN_REQUIRED: '企业账号已退出或登录已过期，请重新登录后再使用模型。',
      IAM_GATEWAY_CREDENTIAL_REQUIRED: '请在“设置 → 企业账号”保存当前账号的个人访问凭证。',
      IAM_GATEWAY_OWNER_MISSING: '请先登录企业账号，再添加个人访问凭证。',
      IAM_GATEWAY_ATOMIC_UNVERIFIED: '暂时无法安全地保存或清除凭证，请联系管理员。',
      // 未匹配文案时这句会退到兜底「操作未完成，请重试」，把可复现的实现缺口说成
      // 临时故障，用户只会反复点。此码表示当前构建没有可信原子存储，重试无用。
      IAM_ATOMIC_STORE_UNVERIFIED: '当前版本不支持在本机保存企业登录状态，重试无法解决；请联系管理员获取可登录的版本。',
      IAM_GATEWAY_LEGACY_READ_ONLY: '现有凭证暂时只能查看，本次没有更改。如需更换，请联系管理员。',
      IAM_GATEWAY_CHANGED: '凭证已发生变化，本次没有更改。请刷新页面后核对。',
      IAM_GATEWAY_WRITE_UNKNOWN: '无法确认凭证是否已更改。请刷新页面查看状态，暂时不要重复操作。',
      IAM_REQUEST_INVALID: '请求内容无效，请重试。',
      IAM_REQUEST_TOO_LARGE: '请求过大，请检查粘贴内容。',
      IAM_UNAUTHENTICATED: '页面会话不可用，请刷新页面后重试。',
      IAM_CONNECTION_UNAVAILABLE: '页面会话不可用，请刷新页面后重试。',
      IAM_METHOD_NOT_ALLOWED: '请求不受支持，请刷新页面。',
      IAM_NOT_FOUND: '请求不受支持，请刷新页面。',
    }));
    // 未列举的码用同一句兜底，不把原始错误码抛给用户。
    function errorNotice(code) {
      return ERROR_NOTICE[code] ?? '操作未完成，请重试；如仍有问题，请联系管理员。';
    }

    const CATALOGUE_ERROR_NOTICE = Object.freeze(Object.assign(Object.create(null), {
      ENTERPRISE_GATEWAY_CREDENTIAL_REJECTED: '当前凭证未通过模型目录接口的鉴权。',
      ENTERPRISE_GATEWAY_FORBIDDEN: '当前账号没有读取模型目录的权限。',
      ENTERPRISE_GATEWAY_RATE_LIMIT: '读取模型目录过于频繁，请稍后刷新。',
      ENTERPRISE_GATEWAY_UNAVAILABLE: '模型目录暂不可达，请稍后刷新。',
      ENTERPRISE_GATEWAY_REQUEST_REJECTED: '网关拒绝了模型目录请求，请检查网关地址。',
    }));
    function catalogueErrorNotice(code) {
      return CATALOGUE_ERROR_NOTICE[code] ?? errorNotice(code);
    }

    // §10 诊断快照
    // Any IAM code is safe to surface: codes are a closed vocabulary and never
    // carry tokens, hostnames or user data. The regex (not a hand-maintained
    // list) is what keeps a new code from silently becoming "unknown".
    const DIAGNOSTIC_ERROR = /^IAM_[A-Z0-9_]+$/u;

    // Build a new scalar object: the original view/state may contain private data.
    function diagnosticSnapshot(state) {
      const view = state.view;
      const session = deriveSessionUi(view);
      const code = view?.error ?? state.error;
      return {
        format: 'forge-iam-diagnostic', version: 1,
        pagePhase: ['loading', 'ready', 'error'].includes(state.phase) ? state.phase : 'unknown',
        iamState: session.known ? session.state : 'unknown',
        configured: typeof view?.configured === 'boolean' ? view.configured : null,
        signedIn: typeof view?.signedIn === 'boolean' ? view.signedIn : null,
        exclusive: view?.exclusive === 'ok' ? 'ok' : typeof view?.exclusive === 'string' && view.exclusive ? 'not-ok' : 'unknown',
        gatewayState: deriveGatewayUi(view?.gatewayCredential).state,
        errorCode: code == null ? null : DIAGNOSTIC_ERROR.test(code) ? code : 'unknown',
        missingConfigCount: Array.isArray(view?.missing) ? view.missing.length : null,
      };
    }

    // §11 会话轮询
    const SESSION_POLL_INTERVAL_MS = 2000;
    const MAX_DEADLINE_READ_ATTEMPTS = 2;

    function sessionClock() {
      return { wall: Date.now(), monotonic: sessionMonotonicNow() };
    }

    function timeUntilSessionDeadline(deadline, clock) {
      return deadline.projectedAt === undefined ? deadline.at - clock.wall : deadline.projectedAt - clock.monotonic;
    }

    function advanceViewEpoch(barrierRef) {
      barrierRef.current.epoch += 1;
      barrierRef.current.restartStream?.();
    }

    // One physical stream per loaded page; each consumer retains its own epoch.
    // A barrier transition replaces the source for every subscriber so queued
    // events from the old physical connection cannot cross that transition.
    const sessionStream = (() => {
      const subscribers = new Set();
      const unsettledReads = new Set();
      let stream = null;
      let streamReady = false;
      let timer = null;
      let inFlight = null;
      let generation = 0;
      let deadlineTimer = null;
      let deadlineRetryTimer = null;

      function calculateDeadline(subscriber, view, sampledAfter, initialProjection = projectedSessionDeadlines.get(view)) {
        const ui = deriveSessionUi(view);
        const at = sessionDeadline(view, ui);
        if (at === null) return null;
        const previous = subscriber.deadline;
        const epoch = subscriber.barrierRef?.current.epoch;
        const same = previous?.at === at && previous.epoch === epoch
          && previous.state === ui.state && previous.view.principal === view.principal;
        const postDeadlineSample = same && previous.reached && sampledAfter
          && timeUntilSessionDeadline(previous, sampledAfter) <= 0;
        let projectedAt = initialProjection ?? projectSampledDeadline(view, sessionMonotonicNow(), at);
        // Same-cutoff data may have been buffered. Only a new observation
        // started after the previous cutoff may grant more presentation time.
        if (same && !postDeadlineSample) {
          if (previous.reached) projectedAt = previous.projectedAt;
          else if (previous.projectedAt !== undefined) projectedAt = Math.min(previous.projectedAt, projectedAt ?? Infinity);
        }
        const confirmed = projectedAt === undefined
          && (at <= sampledAfter?.wall || (same && confirmedSessionViews.has(previous.view)));
        const renewedProjection = postDeadlineSample && projectedAt !== undefined && projectedAt > sessionMonotonicNow();
        const reached = same && previous.reached && !renewedProjection;
        return {
          at, projectedAt, epoch, view, state: ui.state, reached, confirmed,
          attempts: reached ? previous.attempts : 0,
        };
      }

      function adoptDeadline(subscriber, deadline) {
        subscriber.deadline = deadline;
        if (!deadline) return;
        const { view, projectedAt, confirmed } = deadline;
        if (projectedAt !== undefined) projectedSessionDeadlines.set(view, projectedAt);
        else projectedSessionDeadlines.delete(view);
        if (confirmed) confirmedSessionViews.add(view);
      }

      function deadlineNeedsVerification(deadline, clock) {
        return deadline && !deadline.confirmed && timeUntilSessionDeadline(deadline, clock) <= 0;
      }

      function needsDeadlineConfirmation(deadline, clock) {
        return deadline?.reached && timeUntilSessionDeadline(deadline, clock) <= 0
          && (deadline.projectedAt !== undefined || !confirmedSessionViews.has(deadline.view));
      }

      function nextDeadlineAttempts() {
        const clock = sessionClock();
        let attempts = Infinity;
        for (const { deadline } of subscribers) {
          if (needsDeadlineConfirmation(deadline, clock)) attempts = Math.min(attempts, deadline.attempts);
        }
        return attempts;
      }

      function clearDeadlineRetry() {
        clearTimeout(deadlineRetryTimer);
        deadlineRetryTimer = null;
      }

      function flushDeadlineRead(immediate = false) {
        if (inFlight || unsettledReads.size >= 2) return;
        const attempts = nextDeadlineAttempts();
        if (attempts >= MAX_DEADLINE_READ_ATTEMPTS) { clearDeadlineRetry(); return; }
        if (attempts === 0 || immediate) {
          clearDeadlineRetry();
          void poll(true);
        } else if (deadlineRetryTimer === null) {
          deadlineRetryTimer = setTimeout(() => {
            deadlineRetryTimer = null;
            flushDeadlineRead(true);
          }, SESSION_POLL_INTERVAL_MS);
        }
      }

      function scheduleDeadline() {
        clearTimeout(deadlineTimer);
        deadlineTimer = null;
        const clock = sessionClock();
        let next = Infinity;
        for (const subscriber of subscribers) {
          const deadline = subscriber.deadline;
          if (!deadline || deadline.reached || (deadline.projectedAt === undefined && confirmedSessionViews.has(deadline.view))) continue;
          const remaining = timeUntilSessionDeadline(deadline, clock);
          if (remaining > 0) {
            next = Math.min(next, remaining);
            continue;
          }
          deadline.reached = true;
          subscriber.invalidatePresentation();
        }
        if (Number.isFinite(next)) {
          deadlineTimer = setTimeout(() => {
            scheduleDeadline();
            flushDeadlineRead();
          }, Math.min(next, 2_147_483_647));
        }
      }

      function noteView(subscriber, view, { retireStream = false } = {}) {
        if (!subscribers.has(subscriber)) return false;
        const deadline = calculateDeadline(subscriber, view);
        // A directory reply that needs verification cannot replace the
        // current view, the stream, or a shared read that could settle it.
        if (retireStream && deadlineNeedsVerification(deadline, sessionClock())) return false;
        adoptDeadline(subscriber, deadline);
        if (subscriber.revisionRef) subscriber.revisionRef.current += 1;
        if (retireStream) {
          // Invalidate old reads even while the page is polling without SSE.
          inFlight?.cancel();
          restart();
        }
        scheduleDeadline();
        flushDeadlineRead();
        return true;
      }

      function revalidate() {
        scheduleDeadline();
        return poll(true);
      }

      function onWake() {
        if (typeof document === 'undefined' || document.visibilityState !== 'hidden') void revalidate();
      }

      function broadcast(view, pending, sampledAfter) {
        let delivered = false;
        for (const { subscriber, epoch, revision } of pending) {
          if (!subscribers.has(subscriber) || (revision !== undefined && subscriber.revisionRef?.current !== revision)) continue;
          const barrier = subscriber.barrierRef?.current;
          if (!barrier || (!barrier.pending && barrier.epoch === epoch)) {
            deliver(subscriber, view, sampledAfter);
            delivered = true;
          }
        }
        if (delivered) scheduleDeadline();
        return delivered;
      }

      function deliver(subscriber, view, sampledAfter) {
        if (subscriber.revisionRef) subscriber.revisionRef.current += 1;
        // A consumer may already have an earlier cutoff for the same session.
        const snapshot = Number.isFinite(view?.sampledAt) ? { ...view } : view;
        adoptDeadline(subscriber, calculateDeadline(subscriber, snapshot, sampledAfter, projectedSessionDeadlines.get(view)));
        subscriber.updateRef.current(snapshot);
      }

      function closeStream() {
        if (!stream) return;
        const closing = stream;
        stream = null;
        streamReady = false;
        generation += 1;
        try { closing.close(); } catch { /* already closed */ }
      }
      function stopPolling() {
        if (timer === null) return;
        clearInterval(timer);
        timer = null;
      }
      function openStream() {
        if (typeof window === 'undefined' || typeof window.EventSource !== 'function') return false;
        try {
          const openedAt = sessionClock();
          const opened = new window.EventSource('/api/forge-iam/events');
          let firstSample;
          stream = opened;
          streamReady = false;
          const sourceGeneration = ++generation;
          const isCurrent = () => stream === opened && generation === sourceGeneration;
          opened.onmessage = (event) => {
            if (!isCurrent()) return;
            let view;
            try { view = JSON.parse(event.data); } catch { return; }
            if (!view || typeof view !== 'object' || Array.isArray(view) || deriveSessionUi(view).state === null) return;
            const arrival = sessionClock();
            const arrivedAt = arrival.monotonic;
            let sampledAfter = openedAt;
            const hasMonotonicSample = Number.isFinite(view.sampledMonotonicAt) && view.sampledMonotonicAt >= 0;
            const tick = hasMonotonicSample ? view.sampledMonotonicAt : view.sampledAt;
            if (Number.isFinite(tick) && tick >= 0) {
              firstSample ??= { tick, monotonic: hasMonotonicSample };
              const elapsed = tick - firstSample.tick;
              const from = openedAt.monotonic + elapsed;
              const projectedAt = projectSampledDeadline(view, from);
              if (projectedAt !== undefined) {
                // Inconsistent clocks establish no presentation time. A
                // replacement opened after a fresh read can anchor again.
                const consistent = hasMonotonicSample === firstSample.monotonic && elapsed >= 0 && from <= arrivedAt;
                projectedSessionDeadlines.set(view, consistent ? projectedAt : arrivedAt);
                if (consistent) sampledAfter = { wall: openedAt.wall, monotonic: from };
              }
            }
            const pending = [...subscribers].map((subscriber) => ({ subscriber, epoch: subscriber.barrierRef?.current.epoch }));
            const projectedAt = projectedSessionDeadlines.get(view);
            if (inFlight) {
              // Include each subscriber's existing cutoff before retiring
              // the read, including frames without a Host sample time.
              const stillVerifying = ({ subscriber }) => !subscriber.barrierRef?.current.pending
                && deadlineNeedsVerification(calculateDeadline(subscriber, view, sampledAfter, projectedAt), arrival);
              if ((projectedAt !== undefined && projectedAt <= arrivedAt) || pending.some(stillVerifying)) return;
            }
            streamReady = true;
            stopPolling();
            // A read started before this frame cannot replace it when late.
            const interruptedDeadlineRead = inFlight?.checksDeadline;
            inFlight?.cancel();
            // Once admitted, this frame belongs to every current subscriber,
            // even if one callback synchronously replaces the physical stream.
            broadcast(view, pending, sampledAfter);
            const needsFreshSource = interruptedDeadlineRead && Number.isFinite(nextDeadlineAttempts());
            if (needsFreshSource && isCurrent()) {
              // This frame won the view but may have been sampled before the
              // cutoff. Require a fresh source for the outstanding confirmation.
              restart();
            }
            flushDeadlineRead(needsFreshSource);
          };
          opened.onerror = () => {
            if (!isCurrent()) return;
            closeStream();
            startPolling();
          };
          // Construction does not mean the connection has delivered a frame.
          startPolling();
          return true;
        } catch {
          stream = null;
          return false;
        }
      }
      async function poll(isRevalidation = false) {
        if (subscribers.size === 0) return;
        // A stalled view request must not prevent a later stream reconnect.
        // Two unresolved reads are the upper bound even if a nonconforming
        // transport ignores abort; a normal browser fetch releases on abort.
        if (inFlight || unsettledReads.size >= 2) {
          if (!stream) openStream();
          return;
        }
        const readGeneration = generation;
        const startedAt = sessionClock();
        const pending = [...subscribers].map((subscriber) => ({
          subscriber, epoch: subscriber.barrierRef?.current.epoch, revision: subscriber.revisionRef?.current,
        }));
        let checksDeadline = false;
        for (const { subscriber } of pending) {
          const cutoff = subscriber.deadline;
          if (needsDeadlineConfirmation(cutoff, startedAt)) {
            cutoff.attempts = Math.min(cutoff.attempts + 1, MAX_DEADLINE_READ_ATTEMPTS);
            checksDeadline = true;
          }
        }
        if (checksDeadline) clearDeadlineRetry();
        const controller = typeof AbortController === 'function' ? new AbortController() : null;
        let release;
        const cancelled = new Promise((resolve) => { release = resolve; });
        const request = fetchView(controller ? { signal: controller.signal } : {}).then((view) => ({ view }), () => null);
        unsettledReads.add(request);
        void request.then(() => {
          unsettledReads.delete(request);
          flushDeadlineRead();
        });
        const current = {
          checksDeadline,
          cancel() {
            if (inFlight === current) inFlight = null;
            controller?.abort();
            release(null);
          },
        };
        inFlight = current;
        const deadline = setTimeout(() => current.cancel(), 10000);
        try {
          const result = await Promise.race([request, cancelled]);
          if (result?.view && (isRevalidation || checksDeadline || !streamReady) && generation === readGeneration) {
            const delivered = broadcast(result.view, pending, startedAt);
            // Even a ready source may have queued frames older than this read.
            // Retire that generation without disturbing a callback's replacement.
            if (delivered && stream && generation === readGeneration) restart();
          }
        } finally {
          clearTimeout(deadline);
          if (inFlight === current) {
            inFlight = null;
            // Try the stream again after each fallback read, including a failed one.
            if (subscribers.size > 0 && !stream) openStream();
          }
          flushDeadlineRead();
        }
      }
      function startPolling() { if (timer === null) timer = setInterval(poll, SESSION_POLL_INTERVAL_MS); }
      function restart() {
        if (!stream) { generation += 1; return; }
        closeStream();
        if (!openStream()) startPolling();
      }
      function subscribe(subscriber) {
        subscribers.add(subscriber);
        if (subscribers.size === 1) {
          if (typeof window !== 'undefined') window.addEventListener?.('focus', onWake);
          if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onWake);
        }
        if (stream) restart();
        else if (subscribers.size === 1 && timer === null && !openStream()) startPolling();
        return () => {
          subscribers.delete(subscriber);
          if (subscribers.size === 0) {
            if (stream) closeStream(); else generation += 1;
            stopPolling();
            inFlight?.cancel();
            clearTimeout(deadlineTimer);
            deadlineTimer = null;
            clearDeadlineRetry();
            if (typeof window !== 'undefined') window.removeEventListener?.('focus', onWake);
            if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onWake);
          } else {
            scheduleDeadline();
            flushDeadlineRead();
          }
        };
      }
      return { restart, subscribe, revalidate, noteView };
    })();

    function useSessionPoll(enabled, update, barrierRef, revisionRef) {
      // The shared clock wakes render; each component checks its own view.
      const [, invalidate] = React.useState(0);
      const updateRef = React.useRef(update);
      const subscription = React.useRef(null);
      updateRef.current = update;
      React.useEffect(() => {
        if (!enabled) return undefined;
        const restartStream = () => sessionStream.restart();
        const subscriber = {
          updateRef, barrierRef, revisionRef, deadline: null,
          invalidatePresentation: () => invalidate((revision) => revision + 1),
        };
        subscription.current = subscriber;
        if (barrierRef) barrierRef.current.restartStream = restartStream;
        const unsubscribe = sessionStream.subscribe(subscriber);
        return () => {
          subscription.current = null;
          if (barrierRef?.current.restartStream === restartStream) delete barrierRef.current.restartStream;
          unsubscribe();
        };
      }, [enabled]);
      return React.useCallback((view, options) => sessionStream.noteView(subscription.current, view, options), []);
    }

    // §12 卡片与旅程条
    function renderAccountCard(ctx) {
      const { h, ui: input, actions } = ctx;
      const {
        view, label, principal, expiry, missing, issues, exclusive, hostError, notice, loginLink, state, copy, copyTools,
        renewalNotice, sessionUi: ui,
      } = input;
      const { login, cancelLogin, load, signOut, copyLink, copyDiagnostic, isViewCurrent, viewBarrier, linkIdentity } = actions;
      const badge = ui.verifying || ui.expiredRenewable || ui.storageRecovering ? 'warn' : statusBadge(ui.state);
      return h('div', { id: 'fiam-section-account', className: 'fiam-card' },
        h('div', { className: 'fiam-card-header' },
          h('div', { className: 'fiam-card-title-group' },
            h('div', { className: 'fiam-avatar' },
              h('svg', { viewBox: '0 0 20 20', width: 20, height: 20, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 },
                h('path', { d: 'M16 17v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 15.5V17' }),
                h('circle', { cx: 10, cy: 7, r: 3 })
              )
            ),
            h('div', null,
              h('div', { className: 'fiam-card-title' }, ui.ready ? identityPrimaryName(view, '企业账号认证') : '企业账号认证'),
              h('div', { className: 'fiam-card-subtitle' }, ui.ready ? '已登录企业账号' : '单点登录至企业账号'),
            ),
          ),
          h('span', { className: `fiam-badge fiam-badge-${badge}` },
            h('span', { className: 'fiam-badge-dot' }),
            label,
          ),
        ),
        (view.principal || view.accessExpiresAt) ? h('div', { className: 'fiam-meta-grid' },
          principal ? h('div', { className: 'fiam-meta-item' }, principal) : null,
          expiry ? h('div', { className: 'fiam-meta-item' }, expiry) : null,
        ) : null,
        issues,
        renewalNotice,
        hostError,
        notice,
        ui.authenticating
          ? h('div', { className: 'fiam-auth-progress', role: 'status', 'aria-live': 'polite' },
            h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 10 } },
              h('div', { className: 'fiam-spinner', style: { width: 16, height: 16 } }),
              h('span', null, view.loginPresentation === 'desktop' ? '请在小原 Work 内完成企业登录。'
                : (state.authorizationUrl ? '已唤起浏览器授权页，请在浏览器中完成企业登录。' : '请在浏览器中完成登录；如果无法继续，请取消后重试。')),
            ),
            loginLink,
          )
          : loginLink,
        h('div', { className: 'fiam-actions' },
          view.canSignIn ? h('button', { type: 'button', className: 'forge-iam-primary', style: primaryButton, onClick: login }, '登录企业账号') : null,
          ui.authenticating ? h('button', { type: 'button', style: button, onClick: cancelLogin }, '取消登录') : null,
          h('button', { type: 'button', style: button, disabled: viewBarrier.current.pending, onClick: load }, '刷新'),
          view.canSignOut ? h('button', { type: 'button', style: button, onClick: signOut }, ui.signOutPending ? '重试退出' : '退出') : null,
          deriveSessionUi(state.view).authenticating && linkIdentity.current && state.authorizationUrl === linkIdentity.current
            ? h('button', { type: 'button', style: button, disabled: copy.pending || viewBarrier.current.pending, onClick: copyLink }, '复制登录链接') : null,
        ),
        // The account card owns the link-copy feedback; the acknowledgement must
        // be visible while 诊断 is collapsed, not only after opening it.
        copy.notice && copy.url && isViewCurrent(copy.epoch) && copy.url === linkIdentity.current
          ? h('div', { role: 'status', 'aria-live': 'polite', className: 'fiam-notice fiam-notice-success' }, copy.notice) : null,
      );
    }

    function renderGatewayClaimBanner(h, { claim, busy, disabled, onClaim }) {
      if (!claim?.enabled) return null;
      if (busy || claim.state === 'claiming') {
        return h('div', { className: 'fiam-auth-progress', role: 'status', 'aria-live': 'polite', style: { marginTop: 10 } },
          h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 8 } },
            h('div', { className: 'fiam-spinner', style: { width: 16, height: 16 } }),
            h('span', null, '正在自动获取个人访问凭证…'),
          ),
        );
      }
      if (claim.state === 'failed') {
        return h('div', { role: 'status', 'aria-live': 'polite', className: 'fiam-notice fiam-notice-warn', style: { marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8 } },
          h('span', null, errorNotice(claim.code || 'IAM_GATEWAY_CLAIM_FAILED')),
          typeof onClaim === 'function'
            ? h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('button', {
                type: 'button',
                style: { ...secondaryButton, minHeight: 28, height: 28, padding: '0 10px', fontSize: 12 },
                disabled,
                onClick: onClaim,
              }, '重新自动获取'),
            )
            : null,
        );
      }
      if (claim.state === 'idle' && typeof onClaim === 'function') {
        return h('div', { style: { marginTop: 10, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            className: 'forge-iam-primary',
            style: { ...primaryButton, minHeight: 30, height: 30, padding: '0 12px', fontSize: 12 },
            disabled,
            onClick: onClaim,
          }, '自动获取凭证'),
          h('span', { style: muted }, '也可在下方手动粘贴个人访问凭证。'),
        );
      }
      return null;
    }

    // §12.1 网关卡
    function renderGatewayCard(ctx) {
      const { h, ui: input, actions } = ctx;
      const { view, gateway, gatewayStatus, gatewayDetails, storageWarning, credential, collapsed, canCollapse } = input;
      const { setCredential, saveCredential, clearCredential, claimCredential, viewBarrier, onToggleExpand } = actions;
      const gatewayUi = deriveGatewayUi(gateway);
      // A credential the person has to supply: the first one, or the one that
      // replaces a stored value this device can no longer use (issue #910).
      const needsCredential = gatewayUi.unconfigured || gatewayUi.rebindRequired;
      const hasDraftChanges = Boolean(credential.value || (credential.baseURL !== undefined && credential.baseURL !== (gateway.baseURL ?? view.modelAccess?.baseURL ?? '')));
      if (collapsed) {
        return h('div', { id: 'fiam-section-gateway', className: 'fiam-card fiam-gateway-ready-bar' },
          h('div', { className: 'fiam-gateway-ready-main' },
            h('span', { className: 'fiam-badge fiam-badge-success' },
              h('span', { className: 'fiam-badge-dot' }),
              'AI 服务 · 已就绪',
            ),
            gatewayDetails.length
              ? h('span', { style: muted }, gatewayDetails.join(' · '))
              : h('span', { style: muted }, '个人访问凭证已加密保存'),
          ),
          typeof onToggleExpand === 'function'
            ? h('button', {
              type: 'button',
              style: { ...secondaryButton, height: 28, minHeight: 28, padding: '0 10px', fontSize: 12 },
              'aria-expanded': false,
              disabled: viewBarrier.current.pending,
              onClick: () => onToggleExpand(true),
            }, '更换密钥')
            : null,
          storageWarning ? h('div', { style: { flexBasis: '100%' } }, storageWarning) : null,
        );
      }
      return h('div', { id: 'fiam-section-gateway', className: 'fiam-card' },
        h('div', { className: 'fiam-card-header' },
          h('div', { className: 'fiam-card-title-group' },
            h('div', { className: 'fiam-avatar', style: { background: 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent)', color: 'var(--dsw-alias-state-business-primary)' } },
              h('svg', { viewBox: '0 0 20 20', width: 20, height: 20, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 },
                h('path', { d: 'M10 2s6 2.5 6 7c0 4.5-3.5 7.5-6 9-2.5-1.5-6-4.5-6-9 0-4.5 6-7 6-7Z' }),
                h('path', { d: 'm7.5 10 2 2 3.5-3.5' })
              )
            ),
            h('div', null,
              h('div', { className: 'fiam-card-title' }, 'AI 服务'),
              h('div', { className: 'fiam-card-subtitle' }, '填写企业 AI 服务提供的个人访问凭证。'),
            ),
          ),
          h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { className: `fiam-badge fiam-badge-${gatewayBadge(gatewayUi.state)}` },
              h('span', { className: 'fiam-badge-dot' }),
              `个人访问凭证：${gatewayStatus}`,
            ),
            canCollapse && typeof onToggleExpand === 'function'
              ? h('button', {
                type: 'button',
                style: { ...secondaryButton, height: 26, minHeight: 26, padding: '0 8px', fontSize: 12 },
                'aria-expanded': true,
                disabled: credential.saving || viewBarrier.current.pending,
                onClick: () => onToggleExpand(false),
              }, '收起')
              : null,
          ),
        ),
        gatewayDetails.length ? h('div', { className: 'fiam-meta-grid' },
          ...gatewayDetails.map((item, idx) => h('span', { key: idx, className: 'fiam-meta-item' }, item))
        ) : null,
        storageWarning,
        gatewayUi.rebindRequired
          ? h('div', { role: 'status', className: 'fiam-unsaved-banner' },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('span', { className: 'fiam-badge fiam-badge-warn' }, '需重新录入'),
              h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-primary)' } },
                rebindNotice(gatewayUi.rebindReason)),
            ),
          ) : null,
        // 企业配置拥有目标地址时不提供改地址入口：地址由 Host 读取，界面输入改不了真实目标。
        // Only an authoritative address is not editable. Without an enterprise
        // preset the person supplies the address the Key is entered for.
        gatewayUi.addressAuthoritative
          ? h('div', { style: { ...fieldLabel } },
            h('span', { style: { fontWeight: 500, fontSize: 13 } }, '网关地址'),
            h('span', { style: { ...muted, fontFamily: 'monospace' } }, gateway.baseURL ?? view.modelAccess?.baseURL ?? '—'),
            h('span', { style: muted }, '由企业配置统一下发，此处不可修改。'),
          )
          : h('label', { style: fieldLabel },
            h('span', { style: { fontWeight: 500, fontSize: 13 } }, '网关地址'),
            h('input', {
              type: 'url', 'aria-label': '网关地址', autoComplete: 'off',
              value: credential.baseURL ?? gateway.baseURL ?? view.modelAccess?.baseURL ?? '',
              placeholder: 'https://gateway.example', disabled: credential.blocked || credential.saving || viewBarrier.current.pending,
              onChange: (event) => setCredential((current) => ({ ...current, baseURL: event.target.value })), style: inputStyle
            }),
            h('span', { style: muted }, '按网关提供的完整地址填写，包括所需的路径；修改地址时请重新输入对应的个人访问凭证。'),
          ),
        hasDraftChanges
          ? h('div', { role: 'status', className: 'fiam-unsaved-banner' },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('span', { className: 'fiam-badge fiam-badge-warn' }, '待保存'),
              h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-primary)' } }, '有未保存的更改。保存后将重新获取模型列表。'),
            ),
            h('button', {
              type: 'button',
              style: { ...secondaryButton, height: 26, minHeight: 26, padding: '0 10px', fontSize: 12 },
              disabled: credential.blocked || credential.saving || viewBarrier.current.pending,
              onClick: () => setCredential((current) => ({ ...current, value: '', baseURL: undefined })),
            }, '重置输入'),
          ) : null,
        needsCredential && view?.gatewayClaim?.enabled
          ? renderGatewayClaimBanner(h, {
            claim: view.gatewayClaim,
            busy: Boolean(credential.claiming),
            disabled: credential.blocked || credential.saving || viewBarrier.current.pending,
            onClaim: claimCredential,
          })
          : null,
        h('div', { className: 'fiam-callout' },
          h('svg', { className: 'fiam-callout-icon', viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 },
            h('circle', { cx: 8, cy: 8, r: 6 }),
            h('path', { d: 'M8 7v4m0-6h.01' })
          ),
          h('div', null,
            credential.uncertain
              ? '保存结果未确认，请勿重复操作；当前显示不能证明本次写入结果。'
              : gatewayUi.configured
              ? '个人访问凭证已保存且不会显示。保存凭证不代表模型已连接或可用。'
              : gatewayUi.unknown
                ? '请刷新核实；若仍无法确认，请重新保存个人访问凭证。'
                : needsCredential
                  ? '在企业 AI 网关创建个人访问凭证，然后粘贴到下方。'
                  : '请先核对现有凭证；如有疑问，请联系管理员。',
            needsCredential && (view.gatewayConsoleUrl || view.gatewayCredentialGuideUrl)
              ? h('div', { className: 'fiam-onboarding-console-actions', style: { marginTop: 8 } },
                view.gatewayConsoleUrl
                  ? h('a', { className: 'fiam-onboarding-console-link', href: view.gatewayConsoleUrl, target: '_blank', rel: 'noopener noreferrer' },
                    renderKeyIcon(13),
                    '前往企业 AI 网关创建凭证 ↗',
                  )
                  : null,
                view.gatewayCredentialGuideUrl
                  ? h('a', { className: view.gatewayConsoleUrl ? 'fiam-onboarding-guide-link' : 'fiam-onboarding-console-link', href: view.gatewayCredentialGuideUrl, target: '_blank', rel: 'noopener noreferrer' },
                    renderGuideIcon(13),
                    '查看创建凭证教程 ↗',
                  )
                  : null,
              )
              : null
          )
        ),
        h('div', { style: { marginTop: 14, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' } },
          h('label', { style: { ...fieldLabel, flex: '2 1 240px' } },
            h('span', { style: { fontWeight: 500, fontSize: 13 } }, '个人访问凭证'),
            h('input', {
              type: 'password',
              value: credential.value,
              placeholder: gatewayUi.configured ? '已保存，输入新凭证可更换' : '粘贴个人访问凭证',
              'aria-label': '个人访问凭证',
              autoComplete: 'off',
              spellCheck: false,
              disabled: credential.blocked || credential.saving || viewBarrier.current.pending,
              onChange: (event) => setCredential((current) => ({ ...current, value: event.target.value })),
              style: inputStyle,
            })
          ),
          h('label', { style: { ...fieldLabel, flex: '1 1 150px' } },
            h('span', { style: { fontWeight: 500, fontSize: 13 } }, '设备标签（可选）'),
            h('input', {
              type: 'text',
              value: credential.deviceLabel,
              placeholder: '设备标签（可选）',
              'aria-label': '设备标签',
              maxLength: 64,
              disabled: credential.blocked || credential.saving || viewBarrier.current.pending,
              onChange: (event) => setCredential((current) => ({ ...current, deviceLabel: event.target.value })),
              style: inputStyle,
            })
          ),
        ),
        h('div', { className: 'fiam-actions' },
          h('button', { type: 'button', className: 'forge-iam-primary', style: primaryButton, disabled: credential.blocked || credential.saving || viewBarrier.current.pending, onClick: saveCredential }, credential.saving ? '正在处理…' : '保存凭据'),
          (!gatewayUi.unconfigured && !gatewayUi.unknown) || credential.value
            ? h('button', { type: 'button', style: secondaryButton, disabled: credential.blocked || credential.saving || viewBarrier.current.pending, onClick: clearCredential }, '清除凭据')
            : null,
        ),
        credential.notice
          ? h('div', {
            role: 'status',
            'aria-live': 'polite',
            className: `fiam-notice fiam-notice-${credential.notice.includes('已保存') || credential.notice.includes('已清除') || credential.notice.includes('已自动获取') || credential.notice.includes('已存在有效') ? 'success' : 'warn'}`,
          }, credential.notice)
          : null,
      );
    }

    // §12.2 模型条目
    function renderModelItem(ctx) {
      const { h, item, actions } = ctx;
      const { model, idx, isExpanded, opt, modelOptions, modelSaving, manualBusy, removingManualId, viewBarrier, view } = item;
      const {
        toggleModelExpand, updateOptionField, commitOptionField, commitOptionFieldOnBlur, resetModelOption, disableModelOption,
        enableModelOption, enableModelWithDefaults, disableModelWithSave, saveModelOptions, removeManualModel,
      } = actions;
      const isManual = model.source === 'manual';
      const hasManualEntry = isManual || model.hasManualEntry === true;



      const displayName = opt.name || model.name || model.id;
      const maxUserContextWindow = resolveMaxUserContextWindow(view);
      const maxUserContextStr = formatCapacity(maxUserContextWindow) || String(maxUserContextWindow);
      // contextWindow includes the saved override. Compare presets against
      // the original gateway declaration so reselecting one keeps its value.
      const compactionBudget = resolveCompactionBudget(view);
      const gatewayContext = model.gatewayContextWindow;
      const gatewayMaxTokens = model.gatewayMaxTokens;
      const cappedDefaultContext = Math.min(DEFAULT_CONTEXT_WINDOW, maxUserContextWindow);
      const fallbackContext = gatewayContext === undefined ? model.contextWindow : gatewayContext;
      const resolvedDefaultContext = fallbackContext ?? cappedDefaultContext;
      const fallbackMaxTokens = gatewayMaxTokens === undefined ? model.maxTokens : gatewayMaxTokens;
      const resolvedDefaultMaxTokens = fallbackMaxTokens ?? defaultMaxTokensForContext(resolvedDefaultContext, compactionBudget);
      const defaultContextStr = formatCapacity(resolvedDefaultContext);
      const defaultMaxTokensStr = formatCapacity(resolvedDefaultMaxTokens);
      const contextRaw = opt.contextWindow !== undefined && opt.contextWindow !== null ? String(opt.contextWindow).trim() : '';
      const contextVal = contextRaw || (gatewayContext > maxUserContextWindow ? `网关声明 ${defaultContextStr}` : defaultContextStr);
      const maxTokensVal = opt.maxTokens !== undefined && String(opt.maxTokens).trim() !== ''
        ? opt.maxTokens
        : defaultMaxTokensStr;
      const contextError = contextWindowError(opt.contextWindow, maxUserContextWindow);
      const maxTokensInvalid = maxTokensError(opt.maxTokens);
      const hasContextOverride = !isBlankCapacity(opt.contextWindow);
      const hasMaxTokensOverride = !isBlankCapacity(opt.maxTokens);
      const effectiveContextWindow = (!contextError && hasContextOverride)
        ? parseCapacity(opt.contextWindow)
        : resolvedDefaultContext;
      const effectiveMaxTokens = (!maxTokensInvalid && hasMaxTokensOverride)
        ? parseCapacity(opt.maxTokens)
        : resolvedDefaultMaxTokens;
      const maxAllowedMaxTokens = maxSolvableMaxTokens(effectiveContextWindow, compactionBudget);
      const compactionState = computeCompactionBudget(effectiveContextWindow, effectiveMaxTokens, compactionBudget);
      const compactionError = (!contextError && !maxTokensInvalid && (hasContextOverride || hasMaxTokensOverride) && !compactionState.solvable)
        ? `当前容量组合（上下文 ${formatCapacity(effectiveContextWindow)} / 最大输出 ${formatCapacity(effectiveMaxTokens)}）不满足压缩预算要求（预留 ${formatCapacity(compactionState.headroomTokens)}），请调整后再保存。`
        : null;
      const maxTokensInputError = maxTokensInvalid || compactionError;
      const currentModalities = Array.isArray(opt.inputModalities) ? opt.inputModalities : (model.inputModalities ?? ['text']);
      const hasImage = currentModalities.includes('image');
      const reasoningBounds = getReasoningEffortBounds(opt.reasoningEfforts ?? model.reasoningEfforts ?? buildReasoningEffortRange('off', 'high'));
      const hasReasoning = reasoningBounds.enabled || Boolean(model.reasoning);
      // Declared compliance is informational only: it never grants or denies a
      // call, so it is rendered as plain text and cannot be edited (issue #202).
      const declaredCompliance = model.compliance && typeof model.compliance === 'object' ? model.compliance : null;
      const complianceText = declaredCompliance
        ? [typeof declaredCompliance.level === 'string' ? `合规 ${declaredCompliance.level}` : '',
          typeof declaredCompliance.region === 'string' ? `区域 ${declaredCompliance.region}` : ''].filter(Boolean).join(' · ')
        : '';
      const reasoningBadgeText = reasoningBounds.enabled
        ? (reasoningBounds.lower === reasoningBounds.upper
          ? `深度推理 · ${REASONING_LEVEL_SHORT[reasoningBounds.lower]}`
          : `深度推理 · ${REASONING_LEVEL_SHORT[reasoningBounds.lower]}~${REASONING_LEVEL_SHORT[reasoningBounds.upper]}`)
        : '深度推理';
      const hasCustom = Boolean(modelOptions[model.id] && Object.keys(modelOptions[model.id]).length > 0);
      // Presence in the map is what makes a model callable; otherwise it is only
      // listed here so it can be turned on.
      const isEnabled = Object.hasOwn(modelOptions, model.id);
      const actionBusy = Boolean(modelSaving || viewBarrier?.current?.pending);

      return h('div', { key: model.id, className: `fiam-model-item${isManual ? ' fiam-model-item-manual' : ''}${isExpanded ? ' fiam-model-item-expanded' : ''}` },
        h('div', { className: 'fiam-model-row' },
          h('div', { className: 'fiam-model-info' },
            h('div', { className: 'fiam-model-header-line' },
              h('span', { className: `fiam-model-dot ${isEnabled ? 'fiam-model-dot-enabled' : 'fiam-model-dot-disabled'}` }),
              h('span', { className: 'fiam-model-name', title: `${displayName} (${model.id})` }, displayName),
              isEnabled
                ? h('span', { className: 'fiam-badge fiam-badge-success' }, '已启用')
                : null,
              hasManualEntry
                ? h('span', { className: 'fiam-badge fiam-badge-manual', title: isManual ? '手动添加的模型，不随目录刷新移除' : '该网关模型也有手动声明' }, isManual ? '手动' : '有手动声明')
                : null,
            ),
            h('div', { className: 'fiam-model-meta-line' },
              model.streaming === false ? h('span', { className: 'fiam-model-meta-status' }, '不支持流式') : null,
              model.streaming === false ? h('span', { className: 'fiam-model-meta-sep' }, '·') : null,
              !isEnabled ? h('span', { className: 'fiam-model-meta-status' }, '未启用') : null,
              !isEnabled ? h('span', { className: 'fiam-model-meta-sep' }, '·') : null,
              h('span', { className: 'fiam-model-meta-spec' }, `${contextVal} · 输出 ${maxTokensVal}`),
              hasImage ? h('span', { className: 'fiam-model-meta-sep' }, '·') : null,
              hasImage ? h('span', { className: 'fiam-model-meta-item' }, '视觉图片') : null,
              hasReasoning ? h('span', { className: 'fiam-model-meta-sep' }, '·') : null,
              hasReasoning ? h('span', { className: 'fiam-model-meta-item' }, reasoningBadgeText) : null,
              complianceText ? h('span', { className: 'fiam-model-meta-sep' }, '·') : null,
              complianceText ? h('span', { className: 'fiam-model-meta-item', title: '网关声明的合规信息，仅作展示，不参与授权判定' }, complianceText) : null,
              displayName !== model.id ? h('span', { className: 'fiam-model-meta-sep' }, '·') : null,
              displayName !== model.id ? h('span', { className: 'fiam-model-meta-id' }, model.id) : null,
            ),
          ),
          h('div', { className: 'fiam-model-row-actions' },
            isEnabled
              ? h('button', {
                type: 'button',
                style: { ...secondaryButton, minHeight: 26, height: 26, padding: '0 8px', fontSize: 12, flexShrink: 0 },
                disabled: actionBusy,
                title: Object.keys(modelOptions).length === 1
                  ? `停用后立即生效；这是最后一个已启用模型，停用后新对话将无法选择企业模型`
                  : `停用后立即生效，不再出现在对话模型选择中；如当前对话正在使用此模型，请自行选择其他已启用模型`,
                'aria-label': `一键停用 ${model.id}`,
                onClick: () => disableModelWithSave(model.id),
              }, '停用')
              : null,
            !isEnabled && model.streaming !== false
              ? h('button', {
                type: 'button',
                className: 'forge-iam-primary fiam-quick-btn',
                style: { ...primaryButton, minHeight: 26, height: 26, padding: '0 10px', fontSize: 12 },
                disabled: actionBusy,
                title: `采用默认参数（${defaultContextStr} 上下文 · ${defaultMaxTokensStr} 输出）一键启用并保存`,
                'aria-label': `一键启用 ${model.id}`,
                onClick: () => enableModelWithDefaults(model.id),
              }, '一键启用')
              : null,
            h('button', {
              type: 'button',
              style: { ...secondaryButton, minHeight: 26, height: 26, padding: '0 8px', fontSize: 12, flexShrink: 0 },
              'aria-expanded': isExpanded,
              'aria-label': `配置 ${model.id}`,
              onClick: () => toggleModelExpand(model.id),
            }, isExpanded ? '收起配置 ▲' : '精细配置 ▼'),
            hasManualEntry && typeof removeManualModel === 'function'
              ? h('button', {
                type: 'button',
                style: { ...secondaryButton, minHeight: 26, height: 26, padding: '0 8px', fontSize: 12, flexShrink: 0, color: 'var(--dsw-alias-state-error-primary, #b91c1c)' },
                disabled: modelSaving || Boolean(manualBusy) || viewBarrier.current.pending,
                title: isManual ? '删除手动模型会停用模型并移除其配置。' : '删除手动声明会停用此模型并移除其配置；网关模型仍保留。',
                'aria-label': `删除手动模型 ${model.id}`,
                onClick: () => removeManualModel(model.id),
              }, removingManualId === model.id ? '正在删除…' : '删除')
              : null,
          )
        ),
        isExpanded
          ? h('div', { className: 'fiam-model-advanced' },
            h('div', { className: 'fiam-field-full' },
              h('label', { style: fieldLabel },
                h('div', { style: { display: 'flex', alignItems: 'center', marginBottom: 4 } },
                  h('span', { className: 'fiam-field-title' }, '显示名称'),
                  renderHelpTip('模型在对话中展示的友好名称。留空时默认使用模型原生 ID。', `显示名称提示 ${idx + 1}`),
                ),
                h('input', {
                  type: 'text',
                  style: inputStyle,
                  placeholder: model.id,
                  value: opt.name ?? '',
                  'aria-label': `显示名称 ${idx + 1}`,
                  onChange: (e) => updateOptionField(model.id, 'name', e.target.value),
                  onBlur: (e) => commitOptionFieldOnBlur(model.id, 'name', e.target.value),
                }),
              ),
            ),
            h('div', { className: 'fiam-field-grid-spec' },
              h('label', { className: 'fiam-field-col', style: fieldLabel },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 } },
                  h('div', { style: { display: 'flex', alignItems: 'center' } },
                    h('span', { className: 'fiam-field-title' }, '上下文窗口'),
                    renderHelpTip(`单次请求的最大上下文容量。留空时使用${gatewayContext ? '网关声明' : '默认值'} ${defaultContextStr}。手动设置上限为 ${maxUserContextStr}，支持数字或 K/M（如 128K、${maxUserContextStr}）。`, `上下文窗口提示 ${idx + 1}`),
                  ),
                  gatewayContext
                    ? h('span', { className: 'fiam-field-hint' }, gatewayContext > maxUserContextWindow ? `网关声明 ${defaultContextStr}（手动覆盖上限 ${maxUserContextStr}）` : `网关声明 ${defaultContextStr}`)
                    : null,
                ),
                h('input', {
                  type: 'text',
                  style: contextError ? { ...inputStyle, borderColor: 'var(--dsw-alias-state-error-primary)' } : inputStyle,
                  placeholder: defaultContextStr,
                  'aria-invalid': Boolean(contextError),
                  value: opt.contextWindow ?? '',
                  'aria-label': `上下文窗口 ${idx + 1}`,
                  onChange: (e) => updateOptionField(model.id, 'contextWindow', e.target.value),
                  onBlur: (e) => commitOptionFieldOnBlur(model.id, 'contextWindow', e.target.value),
                }),
                contextError
                  ? h('span', { className: 'fiam-field-hint', style: { color: 'var(--dsw-alias-state-error-primary)' } }, contextError)
                  : null,
                h('div', { className: 'fiam-capacity-presets' },
                  ...['64K', '128K', '200K', '256K', '1M'].map(preset => {
                    const presetParsed = parseCapacity(preset);
                    const presetExceedsMax = presetParsed !== undefined && presetParsed > maxUserContextWindow;
                    const presetUnsolvable = presetParsed !== undefined && !presetExceedsMax
                      && !computeCompactionBudget(presetParsed, effectiveMaxTokens, compactionBudget).solvable;
                    const presetDisabled = presetExceedsMax || presetUnsolvable;
                    const active = !presetDisabled && (opt.contextWindow ? String(opt.contextWindow).toUpperCase() : defaultContextStr) === preset;
                    return h('button', {
                      key: preset,
                      type: 'button',
                      disabled: presetDisabled,
                      className: `fiam-preset-pill ${active ? 'fiam-preset-pill-active' : ''}${presetDisabled ? ' fiam-preset-pill-disabled' : ''}`,
                      'aria-label': `上下文预设 ${preset} ${idx + 1}`,
                      title: presetExceedsMax
                        ? `上下文窗口最大支持设置为 ${maxUserContextStr}，${preset} 仅展示不可设置`
                        : (presetUnsolvable
                          ? `当前最大输出 ${formatCapacity(effectiveMaxTokens)} 下选择 ${preset} 不满足压缩预算要求（预留 ${formatCapacity(compactionBudget.headroomTokens)}）`
                          : `预设上下文规格：${preset}${preset === defaultContextStr ? '（推荐默认）' : ''}`),
                      onClick: presetDisabled
                        ? undefined
                        : () => commitOptionField(model.id, 'contextWindow', preset === defaultContextStr ? undefined : preset),
                    }, preset);
                  })
                ),
              ),
              h('label', { className: 'fiam-field-col', style: fieldLabel },
                h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 } },
                  h('div', { style: { display: 'flex', alignItems: 'center' } },
                    h('span', { className: 'fiam-field-title' }, '单次最大输出'),
                    renderHelpTip(`模型单次回复生成的最大 Token 数量。网关未提供可用值时默认 ${formatCapacity(DEFAULT_MAX_TOKENS)}。支持输入数字或 K/M（如 16K、32K、64K）。默认已计入压缩预留空间 ${formatCapacity(compactionBudget.headroomTokens)}${maxAllowedMaxTokens !== null ? `，当前上下文下最大允许 ${formatCapacity(maxAllowedMaxTokens)}` : ''}。`, `单次最大输出提示 ${idx + 1}`),
                  ),
                  gatewayMaxTokens
                    ? h('span', { className: 'fiam-field-hint' }, `网关声明 ${defaultMaxTokensStr}`)
                    : null,
                ),
                h('input', {
                  type: 'text',
                  style: maxTokensInputError ? { ...inputStyle, borderColor: 'var(--dsw-alias-state-error-primary)' } : inputStyle,
                  placeholder: defaultMaxTokensStr,
                  'aria-invalid': Boolean(maxTokensInputError),
                  value: opt.maxTokens ?? '',
                  'aria-label': `最大输出 Token ${idx + 1}`,
                  onChange: (e) => updateOptionField(model.id, 'maxTokens', e.target.value),
                  onBlur: (e) => commitOptionFieldOnBlur(model.id, 'maxTokens', e.target.value),
                }),
                maxTokensInputError
                  ? h('span', { className: 'fiam-field-hint', style: { color: 'var(--dsw-alias-state-error-primary)' } }, maxTokensInputError)
                  : null,
                h('div', { className: 'fiam-capacity-presets' },
                  ...['8K', '16K', '32K', '64K', '128K'].map(preset => {
                    const presetParsed = parseCapacity(preset);
                    const presetDisabled = presetParsed !== undefined && (maxAllowedMaxTokens === null || presetParsed > maxAllowedMaxTokens);
                    const active = !presetDisabled && (opt.maxTokens ? String(opt.maxTokens).toUpperCase() : defaultMaxTokensStr) === preset;
                    return h('button', {
                      key: preset,
                      type: 'button',
                      disabled: presetDisabled,
                      className: `fiam-preset-pill ${active ? 'fiam-preset-pill-active' : ''}${presetDisabled ? ' fiam-preset-pill-disabled' : ''}`,
                      'aria-label': `输出上限预设 ${preset} ${idx + 1}`,
                      title: presetDisabled
                        ? `当前上下文 ${formatCapacity(effectiveContextWindow)} 下选择 ${preset} 不满足压缩预算要求（预留 ${formatCapacity(compactionBudget.headroomTokens)}）`
                        : `预设最大输出：${preset}${preset === defaultMaxTokensStr ? '（推荐默认）' : ''}`,
                      onClick: presetDisabled
                        ? undefined
                        : () => commitOptionField(model.id, 'maxTokens', preset === defaultMaxTokensStr ? undefined : preset),
                    }, preset);
                  })
                ),
                !maxTokensInputError && compactionState.earlyCompaction
                  ? h('span', { className: 'fiam-field-hint' }, `当前组合将提前触发压缩（约 ${formatCapacity(compactionState.threshold)} 时开始压缩${maxAllowedMaxTokens !== null ? `，当前上限 ${formatCapacity(maxAllowedMaxTokens)}` : ''}）`)
                  : null,
              ),
            ),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              h('div', { style: { display: 'flex', alignItems: 'center' } },
                h('span', { className: 'fiam-field-section-title' }, '输入模态'),
                renderHelpTip('勾选模型支持的多模态输入能力。文本默认开启，图片按需勾选。', `输入模态提示 ${idx + 1}`),
              ),
              h('div', { className: 'fiam-checkbox-group' },
                h('label', { className: 'fiam-checkbox-item' },
                  h('input', { type: 'checkbox', checked: true, disabled: true }),
                  h('span', null, '文本 (Text)')
                ),
                h('label', { className: 'fiam-checkbox-item' },
                  h('input', {
                    type: 'checkbox',
                    checked: hasImage,
                    'aria-label': `图片输入模态 ${idx + 1}`,
                    onChange: (e) => {
                      const checked = e.target.checked;
                      const next = checked ? ['text', 'image'] : ['text'];
                      return commitOptionField(model.id, 'inputModalities', next);
                    },
                  }),
                  h('span', null, '图片附件 (Vision / Image)')
                ),
              ),
            ),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
              h('div', { style: { display: 'flex', alignItems: 'center' } },
                h('span', { className: 'fiam-field-section-title' }, '深度推理上下界'),
                renderHelpTip('设置深度思考档位的下界与上界。若下界高于上界将自动对齐；初次未选择时默认采用下界最低档。', `深度推理提示 ${idx + 1}`),
              ),
              h('div', { className: 'fiam-reasoning-bounds' },
                h('label', { style: fieldLabel },
                  h('span', { className: 'fiam-field-title' }, '推理强度下界 (最低档)'),
                  h('select', {
                    className: 'fiam-select',
                    'aria-label': `推理强度下界 ${idx + 1}`,
                    value: reasoningBounds.enabled ? reasoningBounds.lower : 'off',
                    onChange: (e) => {
                      const nextLower = e.target.value;
                      const currentUpper = reasoningBounds.enabled ? reasoningBounds.upper : nextLower;
                      if (nextLower === 'off' && currentUpper === 'off') {
                        return commitOptionField(model.id, 'reasoningEfforts', { off: 'off' });
                      }
                      const lowerIdx = THINKING_LEVELS.indexOf(nextLower);
                      const upperIdx = THINKING_LEVELS.indexOf(currentUpper);
                      const resolvedUpper = upperIdx >= lowerIdx ? currentUpper : nextLower;
                      return commitOptionField(model.id, 'reasoningEfforts', buildReasoningEffortRange(nextLower, resolvedUpper));
                    },
                  },
                    ...THINKING_LEVELS.map(lv => h('option', { key: lv, value: lv }, REASONING_LEVEL_LABELS[lv])),
                  ),
                ),
                h('label', { style: fieldLabel },
                  h('span', { className: 'fiam-field-title' }, '推理强度上界 (最高档)'),
                  h('select', {
                    className: 'fiam-select',
                    'aria-label': `推理强度上界 ${idx + 1}`,
                    value: reasoningBounds.enabled ? reasoningBounds.upper : 'off',
                    onChange: (e) => {
                      const nextUpper = e.target.value;
                      if (nextUpper === 'off') {
                        return commitOptionField(model.id, 'reasoningEfforts', { off: 'off' });
                      }
                      const currentLower = reasoningBounds.enabled ? reasoningBounds.lower : nextUpper;
                      const lowerIdx = THINKING_LEVELS.indexOf(currentLower);
                      const upperIdx = THINKING_LEVELS.indexOf(nextUpper);
                      const resolvedLower = lowerIdx >= 0 && lowerIdx <= upperIdx ? currentLower : nextUpper;
                      return commitOptionField(model.id, 'reasoningEfforts', buildReasoningEffortRange(resolvedLower, nextUpper));
                    },
                  },
                    ...THINKING_LEVELS.map(lv => h('option', { key: lv, value: lv }, REASONING_LEVEL_LABELS[lv])),
                  ),
                ),
              ),
              h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginTop: 2 } },
                h('span', { style: { ...muted, color: reasoningBounds.enabled ? 'var(--dsw-alias-state-business-primary)' : undefined, fontWeight: reasoningBounds.enabled ? 500 : 400 } },
                  reasoningBounds.enabled
                    ? (reasoningBounds.lower === reasoningBounds.upper
                      ? `当前生效：固定单档：${REASONING_LEVEL_SHORT[reasoningBounds.lower]}`
                      : `当前生效：开放区间：${reasoningBounds.levels.map(l => REASONING_LEVEL_SHORT[l]).join(' → ')}（共 ${reasoningBounds.levels.length} 档，未选择时默认 ${REASONING_LEVEL_SHORT[reasoningBounds.lower]}）`)
                    : '当前生效：未开启推理强度（关闭思考，使用标准直出）'),
                reasoningBounds.enabled ? h('button', {
                  type: 'button',
                  style: { ...secondaryButton, height: 22, minHeight: 22, padding: '0 8px', fontSize: 11 },
                  onClick: () => commitOptionField(model.id, 'reasoningEfforts', { off: 'off' }),
                }, '关闭推理') : null,
              ),
            ),
            h('div', { className: 'fiam-model-advanced-actions' },
              h('div', { className: 'fiam-model-actions-left' },
                hasCustom
                  ? h('button', {
                    type: 'button',
                    style: { ...secondaryButton, height: 28, minHeight: 28, padding: '0 10px', fontSize: 12 },
                    disabled: actionBusy,
                    onClick: () => resetModelOption(model.id),
                  }, '恢复默认参数')
                  : null,
                isEnabled
                  ? h('button', {
                    type: 'button',
                    style: { ...secondaryButton, height: 28, minHeight: 28, padding: '0 10px', fontSize: 12 },
                    disabled: actionBusy,
                    'aria-label': `停用 ${model.id}`,
                    onClick: () => disableModelOption(model.id),
                  }, '停用模型')
                  : model.streaming === false
                    ? h('span', { style: { ...muted, fontSize: 12 } }, '该模型不支持流式调用，不可启用')
                    : h('button', {
                      type: 'button',
                      style: { ...secondaryButton, height: 28, minHeight: 28, padding: '0 10px', fontSize: 12 },
                      disabled: actionBusy,
                      'aria-label': `启用 ${model.id}`,
                      onClick: () => enableModelOption(model.id),
                    }, '启用模型')
              ),
              h('div', { className: 'fiam-model-actions-right' },
                h('button', {
                  type: 'button',
                  style: { ...secondaryButton, height: 28, minHeight: 28, padding: '0 10px', fontSize: 12 },
                  disabled: actionBusy,
                  onClick: () => toggleModelExpand(model.id),
                }, '收起'),
                h('button', {
                  type: 'button',
                  className: 'forge-iam-primary',
                  style: { ...primaryButton, height: 28, minHeight: 28, padding: '0 12px', fontSize: 12 },
                  disabled: actionBusy,
                  'aria-label': `保存模型配置`,
                  onClick: () => saveModelOptions(),
                }, modelSaving ? '正在保存…' : '保存模型配置')
              )
            )
          )
          : null
      );
    }

    // §12.3 旅程条
    function journeyIdentityStatus(ui, warn) {
      if (ui.ready) return '已认证';
      if (ui.verifying) return '核验中';
      if (ui.expiredRenewable) return '待续期';
      if (ui.authenticating) return '认证中';
      if (ui.unconfigured) return '待配置登录';
      if (ui.unreachable) return ui.storageRecovering ? '正在恢复' : '连接受阻';
      return warn ? '需重新登录' : '待认证';
    }

    function renderJourneyBar(ctx) {
      const { h, ui: input, model } = ctx;
      const { view, gateway, onNavigateStep, canNavigateModels, sessionUi: ui } = input;
      const gatewayUi = deriveGatewayUi(gateway);
      const catalogue = deriveModelUi(view);
      const step1Done = ui.ready;
      const step1Warn = ui.expired || ui.failed || ui.unconfigured || ui.unreachable;
      const step2Done = step1Done && gatewayUi.configured && gateway.matchesAccount !== false;
      const step2Warn = step1Done && (gatewayUi.ownerMismatch || gatewayUi.invalid || gatewayUi.unknown);
      const step3Loading = step2Done && catalogue.loading;
      const step3Warn = step2Done && (catalogue.failed || (catalogue.ready && model.totalModels === 0));
      const step3Done = step2Done && catalogue.ready && model.enabledCount > 0;
      const steps = [
        {
          num: '1',
          title: '身份',
          targetId: 'fiam-section-account',
          status: journeyIdentityStatus(ui, step1Warn),
          done: step1Done,
          warn: step1Warn,
          active: !step1Done && !step1Warn,
        },
        {
          num: '2',
          title: 'AI 服务',
          targetId: 'fiam-section-gateway',
          status: step2Done ? '已就绪' : (step2Warn ? '需核对' : '待配置'),
          done: step2Done,
          warn: step2Warn,
          active: step1Done && !step2Done && !step2Warn,
        },
        {
          num: '3',
          title: '模型',
          targetId: 'fiam-section-models',
          status: step3Done ? `已启用 ${model.enabledCount}/${model.totalModels}` : (step3Loading ? '同步中…' : (catalogue.failed ? (catalogue.stale ? '目录待刷新' : '同步异常') : (catalogue.ready && model.totalModels === 0 ? '无可用模型' : (step2Done ? '待启用' : '待解锁')))),
          done: step3Done,
          warn: step3Warn,
          active: step2Done && !step3Done && !step3Warn,
        },
      ];

      const checkIcon = h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round',
      }, h('path', { d: 'M3.5 8.5l3 3 6-6' }));

      const chevronIcon = h('svg', {
        viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
      }, h('path', { d: 'M6 3.5l4.5 4.5L6 12.5' }));

      const children = [];
      steps.forEach((s, idx) => {
        if (idx > 0) {
          children.push(h('div', { key: `sep-${idx}`, className: 'fiam-journey-arrow', 'aria-hidden': 'true' }, chevronIcon));
        }
        const stateClass = s.done ? 'done' : (s.warn ? 'warn' : (s.active ? 'active' : 'idle'));
        const clickable = s.targetId !== 'fiam-section-models' || Boolean(canNavigateModels);
        const stepProps = {
          key: s.title,
          className: clickable
            ? `fiam-journey-step fiam-journey-step-${stateClass} fiam-journey-step-clickable`
            : 'fiam-journey-step fiam-journey-step-static',
          style: { cursor: clickable ? 'pointer' : 'default' },
        };
        if (clickable) {
          // 仅对确实可跳转/定位的步骤赋予按钮语义与键盘入口，不可达步骤不误导用户可点击。
          stepProps.role = 'button';
          stepProps.tabIndex = 0;
          stepProps.onClick = () => {
            if (typeof onNavigateStep === 'function') onNavigateStep(s.targetId);
          };
          stepProps.onKeyDown = (event) => {
            if (event?.key !== 'Enter' && event?.key !== ' ' && event?.key !== 'Spacebar') return;
            event.preventDefault?.();
            if (typeof onNavigateStep === 'function') onNavigateStep(s.targetId);
          };
        } else {
          stepProps.title = '请在左侧栏切换至「企业模型」';
        }
        children.push(h('div', stepProps,
          h('div', {
            className: `fiam-journey-icon fiam-journey-icon-${stateClass}`,
            'aria-hidden': 'true',
          }, s.done ? checkIcon : s.num),
          h('div', { className: 'fiam-journey-content', 'aria-current': s.active ? 'step' : undefined },
            h('span', { className: 'fiam-journey-title' }, s.title),
            h('span', { className: `fiam-journey-pill fiam-journey-pill-${stateClass}` }, s.status),
          ),
        ));
      });

      return h('div', { className: 'fiam-journey-bar', role: 'region', 'aria-label': '模型接入进度' },
        ...children
      );
    }

    // §12.4 滚动容器定位
    function findScrollParent(el) {
      if (typeof window === 'undefined' || typeof document === 'undefined') return null;
      let parent = el?.parentElement;
      while (parent && parent !== document.body && parent !== document.documentElement) {
        try {
          const style = window.getComputedStyle?.(parent);
          const overflowY = style?.overflowY;
          if ((overflowY === 'auto' || overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight) {
            return parent;
          }
        } catch { }
        parent = parent.parentElement;
      }
      return document.scrollingElement || document.documentElement || (typeof window !== 'undefined' ? window : null);
    }

    // §12.5 帮助提示：与具体条目无关，提到文件级只定义一次。
    function renderHelpTip(text, ariaLabel) {
      return h('span', { className: 'fiam-help-wrap' },
        h('button', {
          type: 'button',
          className: 'fiam-help-btn',
          'aria-label': ariaLabel || text,
          title: text,
          onClick: (e) => {
            e.preventDefault();
            e.stopPropagation();
          },
        }, '?'),
        h('span', { className: 'fiam-help-popover', role: 'tooltip' }, text)
      );
    }

    // §13 模型卡
    function renderModelsCard(ctx) {
      const { h, ui: input, model, actions } = ctx;
      const { view, credential, viewBarrier, gateway } = input;
      // 目录数据在 model、目录动作在 actions；这里只解出本地名字，函数体不变。
      const {
        list: modelList, visible: visibleModels, enabledCount, options: modelOptions, expanded: expandedModels,
        query: modelQuery, setQuery: setModelQuery, filter: modelFilter, setFilter: setModelFilter,
        toolbarRef, saving: modelSaving, notice: modelNotice, unsaved: hasUnsavedModelChanges,
        manual: manualForm,
      } = model;
      const {
        changeFilter: handleFilterChange, toggleExpand: toggleModelExpand, updateField: updateOptionField,
        commitField: commitOptionField, commitFieldOnBlur: commitOptionFieldOnBlur,
        resetOption: resetModelOption, disableOption: disableModelOption, enableOption: enableModelOption,
        enableWithDefaults: enableModelWithDefaults, enableAllWithDefaults: enableAllModelsWithDefaults,
        disableWithSave: disableModelWithSave,
        discard: discardModelChanges, save: saveModelOptions, refresh: refreshModels,
        openManual: openManualForm, closeManual: closeManualForm, changeManualId: changeManualFormId,
        submitManual: submitManualForm, removeManual: removeManualModel,
      } = actions;
      const manual = manualForm || { open: false, id: '', error: null, pending: false, removingId: null };
      const manualBusy = Boolean(manual.pending || manual.removingId);
      const ui = deriveSessionUi(view);
      const catalogueUi = deriveModelUi(view);
      const gatewayUi = deriveGatewayUi(gateway);
      const unenabledCount = Math.max(0, modelList.length - enabledCount);
      const onFilterSelect = handleFilterChange || setModelFilter;
      return h('section', { id: 'fiam-section-models', className: 'fiam-card', 'aria-label': '企业模型' },
        h('div', { className: 'fiam-card-header' },
          h('div', { className: 'fiam-card-title-group' },
            h('div', { className: 'fiam-avatar', style: { background: 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent)', color: 'var(--dsw-alias-state-business-primary)' } },
              h('svg', { viewBox: '0 0 20 20', width: 20, height: 20, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 },
                h('rect', { x: 3, y: 3, width: 14, height: 14, rx: 2 }),
                h('path', { d: 'M7 8h6M7 12h4' })
              )
            ),
            h('div', null,
              h('div', { className: 'fiam-card-title' }, '企业模型设置'),
              !catalogueUi.configured
                ? h('div', { className: 'fiam-card-subtitle' }, '配置网关地址和凭证后自动同步可用模型')
                : null,
            ),
          ),
          catalogueUi.ready
            ? h('span', { className: `fiam-badge fiam-badge-${modelList.length > 0 ? 'success' : 'warn'}` },
              h('span', { className: 'fiam-badge-dot' }),
              `已同步 ${modelList.length} 个模型`
            )
            : catalogueUi.stale
              ? h('span', { className: 'fiam-badge fiam-badge-warn' },
                h('span', { className: 'fiam-badge-dot' }),
                `已缓存 ${modelList.length} 个模型`
              )
            : catalogueUi.loading
              ? h('span', { className: 'fiam-badge fiam-badge-authenticating' },
                h('span', { className: 'fiam-badge-dot' }),
                '正在同步…'
              )
              : catalogueUi.failed
                ? h('span', { className: 'fiam-badge fiam-badge-error' },
                  h('span', { className: 'fiam-badge-dot' }),
                  '同步异常'
                )
                : null,
        ),
        !catalogueUi.configured
          ? h('p', { style: muted }, '请先保存网关地址和个人访问凭证。')
          : null,
        catalogueUi.stale
          ? h('div', {
            className: 'fiam-notice fiam-notice-warn',
            style: {
              marginTop: 8,
              width: '100%',
              boxSizing: 'border-box',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            },
          },
            h('span', { style: { flex: '1 1 0', minWidth: 200 } },
              `目录未更新：${catalogueErrorNotice(catalogueUi.error)}`
              // A passed or absent retry time means the automatic chain is done;
              // pointing at the retry button or cached availability stays clear.
              + (Math.round((Number(view.modelAccess.retryAt) - Date.now()) / 1000) >= 1
                ? ` 约 ${Math.round((Number(view.modelAccess.retryAt) - Date.now()) / 1000)} 秒后自动重试。`
                : '（已加载本地缓存模型，可继续使用）。')),
            h('button', {
              type: 'button',
              className: 'fiam-quick-btn',
              style: {
                ...secondaryButton,
                minHeight: 24,
                height: 24,
                padding: '0 8px',
                fontSize: 12,
                flexShrink: 0,
                background: 'transparent',
                borderColor: 'color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, transparent)',
                color: 'var(--dsw-alias-state-warn-primary)',
              },
              disabled: credential.saving || modelSaving || viewBarrier.current.pending,
              onClick: refreshModels,
            }, credential.saving ? '正在刷新…' : '立即重试'),
          )
          : null,
        catalogueUi.configured && modelList.length > 0
          ? h('div', { className: 'fiam-callout', style: { marginTop: 6, marginBottom: 8 } },
            h('svg', { className: 'fiam-callout-icon', viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 },
              h('circle', { cx: 8, cy: 8, r: 6 }),
              h('path', { d: 'M8 7v4m0-6h.01' })
            ),
            h('div', null,
              h('strong', { style: { fontWeight: 500, color: 'var(--dsw-alias-label-primary)' } }, '参数配置提示：'),
              '上下文长度和最大输出不要超过模型支持的上限，否则可能导致内容截断或调用失败。'
            )
          )
          : null,
        catalogueUi.configured && modelList.length > 0
          ? h('div', { ref: toolbarRef, className: 'fiam-model-toolbar' },
            h('div', { className: 'fiam-search-wrap' },
              h('input', {
                type: 'search',
                className: 'fiam-model-search',
                style: { ...inputStyle, minHeight: 32, fontSize: 13 },
                placeholder: '搜索模型名称或 ID…',
                'aria-label': '搜索模型',
                value: modelQuery,
                onChange: (e) => setModelQuery(e.target.value),
              }),
              modelQuery.trim() !== ''
                ? h('button', {
                  type: 'button',
                  className: 'fiam-search-clear',
                  'aria-label': '清除搜索',
                  title: '清除搜索关键词',
                  onClick: () => setModelQuery(''),
                }, '×')
                : null,
            ),
            h('div', { className: 'fiam-model-toolbar-controls' },
              h('div', { className: 'fiam-model-filters' },
                h('button', {
                  type: 'button',
                  className: `fiam-chip ${modelFilter === 'all' ? 'fiam-chip-active' : ''}`,
                  onClick: () => onFilterSelect('all'),
                }, `全部 (${modelList.length})`),
                h('button', {
                  type: 'button',
                  className: `fiam-chip ${modelFilter === 'enabled' ? 'fiam-chip-active' : ''}`,
                  onClick: () => onFilterSelect('enabled'),
                }, `已启用 (${enabledCount})`),
              ),
              unenabledCount > 0
                ? h('button', {
                  type: 'button',
                  className: 'fiam-quick-btn fiam-batch-btn',
                  style: { ...secondaryButton, minHeight: 28, height: 28, padding: '0 10px', fontSize: 12 },
                  disabled: modelSaving || manualBusy || viewBarrier.current.pending,
                  title: '以推荐默认参数一次性启用全部未开启的模型（含手动条目）',
                  'aria-label': '全部默认启用',
                  onClick: enableAllModelsWithDefaults,
                }, `全部默认启用 (${unenabledCount})`)
                : null,
              h('button', {
                type: 'button',
                className: 'fiam-quick-btn',
                style: {
                  ...secondaryButton,
                  minHeight: 28,
                  height: 28,
                  padding: '0 8px',
                  fontSize: 12,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                },
                disabled: credential.saving || modelSaving || viewBarrier.current.pending || !ui.ready || !gatewayUi.configured,
                title: '从企业网关重新同步最新模型目录',
                'aria-label': '刷新模型目录',
                onClick: refreshModels,
              },
                h('svg', {
                  key: 'refresh-icon',
                  viewBox: '0 0 16 16',
                  width: 12,
                  height: 12,
                  fill: 'none',
                  stroke: 'currentColor',
                  strokeWidth: 1.6,
                  className: credential.saving ? 'fiam-spin' : '',
                  style: { flexShrink: 0 },
                },
                  h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9l1.6-1.6' }),
                  h('path', { d: 'M13.5 2.5v4h-4' })
                ),
                credential.saving ? '正在刷新…' : '刷新目录',
              ),
            )
          )
          : null,
        h('div', { className: 'fiam-actions', style: { marginTop: 8, marginBottom: 8 } },
          h('button', {
            type: 'button',
            style: secondaryButton,
            disabled: credential.saving || modelSaving || manualBusy || viewBarrier.current.pending || !ui.ready || !gatewayUi.configured,
            onClick: refreshModels,
          }, credential.saving ? '正在处理…' : '刷新模型列表'),
          typeof openManualForm === 'function'
            ? h('button', {
              type: 'button',
              style: secondaryButton,
              disabled: credential.saving || modelSaving || manualBusy || viewBarrier.current.pending || !ui.ready || !gatewayUi.configured,
              'aria-expanded': Boolean(manual.open),
              onClick: () => (manual.open ? closeManualForm?.() : openManualForm()),
            }, '手动添加')
            : null,
          h('button', {
            type: 'button',
            className: 'forge-iam-primary',
            style: primaryButton,
            disabled: modelSaving || viewBarrier.current.pending || !ui.ready || !gatewayUi.configured,
            onClick: saveModelOptions,
          }, modelSaving ? '正在保存…' : '保存模型配置'),
          hasUnsavedModelChanges
            ? h('button', {
              type: 'button',
              style: secondaryButton,
              disabled: modelSaving || viewBarrier.current.pending,
              onClick: discardModelChanges,
            }, '放弃修改')
            : null,
          hasUnsavedModelChanges
            ? h('span', { className: 'fiam-badge fiam-badge-warn' }, '待保存模型配置变更')
            : null,
        ),
        modelNotice
          ? h('div', {
            role: 'status',
            'aria-live': 'polite',
            style: { maxWidth: '100%', overflowWrap: 'anywhere' },
            className: `fiam-notice fiam-notice-${(modelNotice.includes('保存') || modelNotice.includes('生效') || modelNotice.includes('恢复') || modelNotice.includes('已添加') || modelNotice.includes('已删除') || modelNotice.includes('已更新')) && !modelNotice.includes('暂不可用') && !modelNotice.includes('未能') && !modelNotice.includes('无法') && !modelNotice.includes('未保存') && !modelNotice.includes('不能大于') && !modelNotice.includes('无效') && !modelNotice.includes('不满足') && !modelNotice.includes('压缩预算') && !modelNotice.includes('请调整') ? 'success' : 'warn'}`,
          }, modelNotice)
          : null,
        manual.open
          ? h('div', {
            className: 'fiam-panel-subbox',
            style: { marginTop: 8, marginBottom: 8, padding: 12, borderRadius: 8, border: '1px solid var(--dsw-alias-border-subtle, rgba(148,163,184,0.3))' },
          },
            h('label', { style: { display: 'block', fontSize: 12, fontWeight: 500, marginBottom: 6 } }, '手动添加模型'),
            h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } },
              h('input', {
                type: 'text',
                value: manual.id,
                placeholder: '输入模型 ID，例如 deepseek-chat',
                'aria-label': '模型 ID',
                disabled: credential.saving || modelSaving || manualBusy || viewBarrier.current.pending,
                style: { ...inputStyle, flex: '1 1 220px', minWidth: 180 },
                onInput: (e) => changeManualFormId?.(e.target.value),
                onChange: (e) => changeManualFormId?.(e.target.value),
                onKeyDown: (e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault?.();
                    submitManualForm?.();
                  } else if (e.key === 'Escape') {
                    e.preventDefault?.();
                    closeManualForm?.();
                  }
                },
              }),
              h('button', {
                type: 'button',
                className: 'forge-iam-primary',
                style: primaryButton,
                disabled: credential.saving || modelSaving || manualBusy || viewBarrier.current.pending || !ui.ready || !gatewayUi.configured,
                onClick: () => submitManualForm?.(),
              }, manual.pending ? '正在添加…' : '确认添加'),
              h('button', {
                type: 'button',
                style: secondaryButton,
                disabled: manual.pending,
                onClick: () => closeManualForm?.(),
              }, '取消'),
            ),
            h('p', { style: { ...muted, marginTop: 6, marginBottom: 0 } }, '模型 ID 长度不超过 200，不限字符集；能否调用以企业网关权限为准'),
            manual.error
              ? h('div', { role: 'status', 'aria-live': 'polite', className: 'fiam-notice fiam-notice-error', style: { marginTop: 8 } }, manual.error)
              : null,
          )
          : null,
        catalogueUi.configured && modelList.length > 0 && hasUnsavedModelChanges
          ? h('div', { className: 'fiam-unsaved-banner' },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h('span', { className: 'fiam-badge fiam-badge-warn' }, '待保存'),
              h('span', { style: { fontSize: 12, color: 'var(--dsw-alias-label-primary)' } }, '模型配置有未保存的修改'),
            ),
            h('div', { style: { display: 'flex', alignItems: 'center', gap: 6 } },
              h('button', {
                type: 'button',
                className: 'forge-iam-primary',
                style: { ...primaryButton, height: 26, minHeight: 26, padding: '0 10px', fontSize: 12 },
                disabled: modelSaving || viewBarrier.current.pending,
                onClick: saveModelOptions,
              }, modelSaving ? '正在保存…' : '保存模型配置'),
              h('button', {
                type: 'button',
                style: { ...secondaryButton, height: 26, minHeight: 26, padding: '0 10px', fontSize: 12 },
                disabled: modelSaving || viewBarrier.current.pending,
                onClick: discardModelChanges,
              }, '放弃修改'),
            )
          )
          : null,
        catalogueUi.configured && modelList.length > 0
          ? h('div', {
            className: 'fiam-model-list',
            'aria-label': '企业预置模型',
          },
            ...(visibleModels.length === 0
              ? [h('div', { key: 'empty-filter', style: { ...muted, padding: '16px 12px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 } },
                h('span', null, '没有匹配的模型，请调整搜索词或筛选条件。'),
                (modelFilter !== 'all' || modelQuery.trim() !== '')
                  ? h('button', {
                    type: 'button',
                    style: { ...secondaryButton, height: 26, minHeight: 26, padding: '0 10px', fontSize: 12 },
                    onClick: () => { onFilterSelect('all'); setModelQuery(''); },
                  }, '重置筛选条件')
                  : null,
              )]
              : visibleModels.map((model, idx) => {
                const opt = modelOptions[model.id] || {};
                const isExpanded = Boolean(expandedModels[model.id]);
                return renderModelItem({
                  h,
                  item: {
                    model, idx, isExpanded, opt, modelOptions, modelSaving,
                    manualBusy, removingManualId: manual.removingId, viewBarrier, view,
                  },
                  actions: {
                    toggleModelExpand, updateOptionField, commitOptionField, commitOptionFieldOnBlur, resetModelOption, disableModelOption,
                    enableModelOption, enableModelWithDefaults, disableModelWithSave, saveModelOptions, removeManualModel,
                  },
                });
              }))
          )
          : null,
        (catalogueUi.loading && modelList.length === 0)
          ? h('div', { role: 'status', className: 'fiam-auth-progress' },
            h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 8 } },
              h('div', { className: 'fiam-spinner', style: { width: 16, height: 16 } }),
              h('span', null, '正在获取模型列表…'),
            )
          )
          : null,
        catalogueUi.ready && !modelList.length
          ? h('div', { role: 'status', className: 'fiam-notice fiam-notice-warn' }, '网关没有返回可用模型，请检查个人访问凭证的模型权限。') : null,
        catalogueUi.error && !catalogueUi.stale ? h('div', { role: 'status', className: 'fiam-notice fiam-notice-error' }, catalogueErrorNotice(catalogueUi.error)) : null,
        catalogueUi.manualTruncated > 0
          ? h('div', { role: 'status', className: 'fiam-notice fiam-notice-warn' },
            `已保存的手动模型超过展示上限，另有 ${catalogueUi.manualTruncated} 个未加载（最多支持 100 个）；请先删除部分手动条目。`)
          : null,
        h('p', { style: { ...muted, marginTop: 12 } }, !gatewayUi.configured || gateway.matchesAccount === false ? '下一步：在上方保存当前账号的个人凭证。'
          : '已启用模型与保存后的配置将直接用于对话；缺失模型可手动添加。'),
      );
    }

    // One catalogue cache per person and gateway. A shared browser profile must
    // never show another account's model list; a v1 entry has no owner, so it is
    // discarded on mount instead of being adopted by whoever signs in next.
    // §13.1 模型缓存
    const MODEL_CACHE_PREFIX = 'forge-iam.cached-models.v2';
    const MODEL_CACHE_LEGACY = 'forge-iam.cached-models.v1';
    function modelCacheKey(view) {
      const owner = typeof view?.principal === 'string' ? view.principal.trim() : '';
      const baseURL = view?.gatewayCredential?.baseURL ?? view?.modelAccess?.baseURL ?? '';
      if (!owner || !baseURL) return null;
      return `${MODEL_CACHE_PREFIX}:${owner}:${baseURL}`;
    }
    function purgeModelCache() { clientStore.models.purge(MODEL_CACHE_PREFIX, MODEL_CACHE_LEGACY); }
    function readCachedModels(key) { return clientStore.models.read(key); }
    function writeCachedModels(key, models) { clientStore.models.write(key, models); }

    // §14.1 模型目录
    // 目录缓存、参数覆盖、筛选与就地保存是一组自洽状态：只依赖 view 与 viewBarrier，
    // 不跨到会话或凭据状态，因此单独成 hook。返回按 data/actions 分簇，供渲染入口直接接收。
    function useModelCatalogue({ view, viewBarrier, setView }) {
      const contextLimit = resolveMaxUserContextWindow(view);
      const compactionBudget = resolveCompactionBudget(view);
      const initialModels = Array.isArray(view?.modelAccess?.models) ? view.modelAccess.models : [];
      const lastSyncedOptions = React.useRef(null);
      lastSyncedOptions.current ??= restoredModelOptions(readModelOptions(), contextLimit, initialModels, compactionBudget, true);
      const [cachedModels, setCachedModels] = React.useState([]);
      const cacheKeyRef = React.useRef(null);
      const [modelOptions, setModelOptions] = React.useState(lastSyncedOptions.current);
      const [expandedModels, setExpandedModels] = React.useState({});
      const [modelQuery, setModelQuery] = React.useState('');
      const [modelFilter, setModelFilter] = React.useState('all');
      const [modelSaving, setModelSaving] = React.useState(false);
      const [modelNotice, setModelNotice] = React.useState(null);
      // DESIGN §4: signed out, only the login step is expanded. The other two
      // steps stay unmounted until the reader asks for them, so a signed-out
      // panel cannot offer actions that need a session.
      const [revealPersonal, setRevealPersonal] = React.useState(false);
      const [manualForm, setManualForm] = React.useState({ open: false, id: '', error: null, pending: false, removingId: null });
      const manualInFlightRef = React.useRef(false);
      // 草稿的最新值：事件回调里读它，避免闭包里拿到上一帧的状态。
      const optionsRef = React.useRef(modelOptions);
      // 串行队列：一次 PUT 提交整份启用集，后改的不能被先到的应答覆盖。
      const saveQueue = React.useRef({ busy: false, next: null });
      React.useEffect(() => { optionsRef.current = modelOptions; }, [modelOptions]);
      // 事件回调可能先于 effect 触发，写入时同步刷新镜像。
      const applyModelOptions = (next) => { optionsRef.current = next; setModelOptions(next); };
      const toolbarRef = React.useRef(null);
      // 与 Panel 的判定同式：做过期的应答不得回写视图。
      const isCurrentEpoch = (epoch) => !viewBarrier.current.pending && viewBarrier.current.epoch === epoch;

      const liveModels = view?.modelAccess?.models;
      const viewCacheKey = modelCacheKey(view);
      React.useEffect(() => {
        clientStore.models.remove(MODEL_CACHE_LEGACY);
      }, []);
      React.useEffect(() => {
        if (cacheKeyRef.current === viewCacheKey) return;
        const previous = cacheKeyRef.current;
        cacheKeyRef.current = viewCacheKey;
        // Drop the previous identity's list the moment the person or gateway changes.
        if (previous && previous !== viewCacheKey) clientStore.models.remove(previous);
        setCachedModels(readCachedModels(viewCacheKey));
      }, [viewCacheKey]);
      React.useEffect(() => {
        if (Array.isArray(liveModels) && liveModels.length > 0) {
          setCachedModels(liveModels);
          writeCachedModels(cacheKeyRef.current, liveModels);
        }
      }, [liveModels]);

      const handleFilterChange = (nextFilter) => {
        if (nextFilter === modelFilter) return;
        const toolbarEl = toolbarRef.current;
        let rectBefore = null;
        try {
          rectBefore = toolbarEl?.getBoundingClientRect?.();
        } catch { }
        setModelFilter(nextFilter);
        if (toolbarEl && rectBefore && typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            try {
              const rectAfter = toolbarEl.getBoundingClientRect();
              const diff = rectAfter.top - rectBefore.top;
              if (Math.abs(diff) > 0.5) {
                const scrollParent = findScrollParent(toolbarEl);
                if (scrollParent) {
                  if (typeof scrollParent.scrollBy === 'function') {
                    scrollParent.scrollBy({ top: diff, behavior: 'instant' });
                  } else if ('scrollTop' in scrollParent) {
                    scrollParent.scrollTop += diff;
                  }
                }
              }
            } catch { }
          });
        }
      };

      const toggleModelExpand = (id) => {
        setExpandedModels(prev => ({ ...prev, [id]: !prev[id] }));
      };

      const withOptionField = (options, id, field, value) => {
        const modelOpt = { ...(options[id] || {}) };
        if (value === undefined || value === '') {
          delete modelOpt[field];
        } else {
          modelOpt[field] = value;
        }
        return { ...options, [id]: modelOpt };
      };

      // 文本输入只改草稿，失焦时才提交：逐字保存会把一次输入拆成十几个请求。
      const updateOptionField = (id, field, value) => {
        applyModelOptions(withOptionField(optionsRef.current, id, field, value));
      };

      // 离散控件（预设、勾选、档位）一次选定即提交，不需要再点保存。
      const commitOptionField = (id, field, value) => {
        const next = withOptionField(optionsRef.current, id, field, value);
        applyModelOptions(next);
        return persistModelOptions(next, '模型配置已自动保存并生效。');
      };

      // 失焦提交：值没变就不发请求，避免点进点出各写一次。
      const commitOptionFieldOnBlur = (id, field, value) => {
        const next = withOptionField(optionsRef.current, id, field, value);
        if ((next[id]?.[field] ?? undefined) === (lastSyncedOptions.current?.[id]?.[field] ?? undefined)) return;
        applyModelOptions(next);
        return persistModelOptions(next, '模型配置已自动保存并生效。');
      };

      // Clearing the overrides must not disable the model: it stays enabled with
      // catalogue defaults, so "back to defaults" never silently breaks a chat.
      const resetModelOption = (id) => {
        const next = { ...optionsRef.current, [id]: {} };
        applyModelOptions(next);
        return persistModelOptions(next, `已恢复 ${id} 的默认参数（仍启用）。`);
      };

      const enableModelOption = (id) => {
        if (Object.hasOwn(optionsRef.current, id)) return;
        const next = { ...optionsRef.current, [id]: {} };
        applyModelOptions(next);
        return persistModelOptions(next, `已启用 ${id}。`);
      };

      const disableModelOption = (id) => {
        const current = optionsRef.current;
        if (!Object.hasOwn(current, id)) return;
        const next = { ...current };
        delete next[id];
        const remaining = Object.keys(next).length;
        const notice = remaining === 0
          ? `已停用 ${id}，当前没有已启用模型，新对话将无法选择企业模型（可随时一键启用）。`
          : `已停用 ${id}；如当前对话正在使用此模型，请自行选择其他已启用模型。`;
        applyModelOptions(next);
        return persistModelOptions(next, notice);
      };

      // 行上停用立即提交整份启用集；其他未保存的修改也会一并提交。
      // 宿主默认模型不随启用集自动更改；停用最后一个模型会提交空集合。
      const disableModelWithSave = async (id) => {
        if (!Object.hasOwn(modelOptions, id)) return;
        if (modelSaving || viewBarrier.current.pending) return;
        const nextOptions = { ...modelOptions };
        delete nextOptions[id];
        const dirty = JSON.stringify(modelOptions) !== JSON.stringify(lastSyncedOptions.current);
        const remaining = Object.keys(nextOptions).length;
        const notice = remaining === 0
          ? `已停用 ${id}，当前没有已启用模型，新对话将无法选择企业模型（可随时一键启用）。`
          : dirty
            ? `已停用 ${id}，其他未保存的修改一并生效；如当前对话正在使用此模型，请自行选择其他已启用模型。`
            : `已停用 ${id}；如当前对话正在使用此模型，请自行选择其他已启用模型。`;
        applyModelOptions(nextOptions);
        await persistModelOptions(nextOptions, notice);
      };

      const discardModelChanges = () => {
        applyModelOptions(lastSyncedOptions.current);
        setModelNotice('已放弃未保存的模型配置修改。');
      };

      // 一份 PUT 只提交整份启用集；队列保证「后改的」不会被「先发的」应答覆盖。
      const sendModelOptions = async (nextOptions, successMessage) => {
        if (viewBarrier.current.pending) {
          setModelNotice('登录状态已变化，本次模型配置未保存；刷新后请重新设置。');
          return;
        }
        try {
          writeModelOptions(nextOptions);
          const result = await putJson('/api/forge-iam/models', { options: nextOptions });
          if (!result.ok) {
            setModelNotice(resultNotice(result));
            return;
          }
          lastSyncedOptions.current = nextOptions;
          setModelNotice(result.body?.persisted === false
            ? MODEL_STORAGE_WARNING
            : successMessage);
          if (isCurrentEpoch(viewBarrier.current.epoch)) {
            setView(result.body?.view);
            if (result.body?.view) void syncModelOptions(result.body.view);
          }
        } catch {
          setModelNotice('暂时无法连接服务，配置已保存在本地。');
        }
      };

      const persistModelOptions = (nextOptions, successMessage = '模型精细化配置已保存并生效。') => {
        if (findModelOptionValidationError(nextOptions, contextLimit, modelList, compactionBudget)) return Promise.resolve(false);
        const queue = saveQueue.current;
        let settle;
        const job = { options: nextOptions, message: successMessage, done: new Promise(resolve => { settle = resolve; }) };
        // 被后来者覆盖的旧任务视为已完成，等待它的一方不会挂住。
        if (queue.next) queue.next.settle();
        job.settle = settle;
        queue.next = job;
        if (queue.busy) return job.done;
        queue.busy = true;
        setModelSaving(true);
        void (async () => {
          try {
            while (queue.next) {
              const current = queue.next;
              queue.next = null;
              await sendModelOptions(current.options, current.message);
              current.settle();
            }
          } finally {
            queue.busy = false;
            setModelSaving(false);
          }
        })();
        return job.done;
      };

      const saveModelOptions = async () => {
        await persistModelOptions(optionsRef.current, '模型精细化配置已保存并生效。');
      };

      // The view is the single source for optionality: a model that declares no
      // streaming support cannot be enabled even by the bulk action.
      const selectableModel = id => (view?.modelAccess?.models ?? []).find(item => item.id === id)?.streaming !== false;

      const enableModelWithDefaults = async (id) => {
        // A model that declares no streaming support cannot be enabled; the
        // server would drop it and the panel would have claimed success.
        if (!selectableModel(id)) return;
        const nextOptions = { ...modelOptions, [id]: {} };
        applyModelOptions(nextOptions);
        await persistModelOptions(nextOptions, `已采用默认参数启用 ${id} 并生效。`);
      };

      const enableAllModelsWithDefaults = async () => {
        const currentModels = view?.modelAccess?.models ?? [];
        const nextOptions = { ...modelOptions };
        for (const m of currentModels) {
          if (m?.id && selectableModel(m.id) && !Object.hasOwn(nextOptions, m.id)) {
            nextOptions[m.id] = {};
          }
        }
        applyModelOptions(nextOptions);
        await persistModelOptions(nextOptions, `已采用默认参数启用全部 ${currentModels.length} 个模型并生效。`);
      };
      const optionsSync = React.useRef({ signature: null });
      const syncModelOptions = React.useCallback(async (nextView) => {
        const access = nextView?.modelAccess;
        if (!deriveSessionUi(nextView).ready) {
          optionsSync.current.signature = null;
          lastSyncedOptions.current = {};
          applyModelOptions({});
          setExpandedModels((prev) => (Object.keys(prev).length ? {} : prev));
          setManualForm((prev) => (prev.open || prev.id || prev.error || prev.pending || prev.removingId
            ? { open: false, id: '', error: null, pending: false, removingId: null }
            : prev));
          return;
        }
        // The host's enabled set is the authority even while the directory is
        // unavailable. The rows may be restored manual declarations, and a draft
        // that never adopted the saved set would replace choices this panel has
        // not seen with the one row the person just toggled.
        if (!access || !access.modelOptions || typeof access.modelOptions !== 'object' || Array.isArray(access.modelOptions)) return;
        const hostOptions = restoredModelOptions(access.modelOptions, resolveMaxUserContextWindow(nextView), access.models, resolveCompactionBudget(nextView), true);
        const signature = JSON.stringify([nextView.subject ?? nextView.principal, hostOptions]);
        if (optionsSync.current.signature === signature) return;
        optionsSync.current.signature = signature;
        lastSyncedOptions.current = hostOptions;
        applyModelOptions(hostOptions);
        writeModelOptions(hostOptions);
      }, []);

      const current = view ?? {};
      const cachedForRender = cacheKeyRef.current === viewCacheKey ? cachedModels : readCachedModels(viewCacheKey);
      const safeCached = Array.isArray(cachedForRender) ? cachedForRender : [];
      const rawModelList = (Array.isArray(current.modelAccess?.models) && current.modelAccess.models.length > 0)
        ? current.modelAccess.models
        : safeCached;
      const modelList = [...rawModelList].sort((a, b) =>
        String(a?.id ?? '').localeCompare(String(b?.id ?? ''), 'en', { numeric: true, sensitivity: 'base' })
      );
      const enabledCount = modelList.filter(m => Object.hasOwn(modelOptions, m.id)).length;
      const normalizedQuery = modelQuery.trim().toLowerCase();
      const visibleModels = modelList.filter(m => {
        const opt = modelOptions[m.id] || {};
        if (modelFilter === 'enabled' && !Object.hasOwn(modelOptions, m.id)) return false;
        if (!normalizedQuery) return true;
        const displayName = String(opt.name || m.name || m.id).toLowerCase();
        return String(m.id).toLowerCase().includes(normalizedQuery) || displayName.includes(normalizedQuery);
      });

      const hasUnsavedModelChanges = JSON.stringify(modelOptions) !== JSON.stringify(lastSyncedOptions.current);
      const openManualForm = () => {
        setModelNotice(null);
        setManualForm((prev) => ({ ...prev, open: true, error: null }));
      };
      const closeManualForm = () => {
        if (manualInFlightRef.current) return;
        setManualForm((prev) => ({ ...prev, open: false, id: '', error: null }));
      };
      const changeManualFormId = (nextId) => {
        setManualForm((prev) => ({ ...prev, id: typeof nextId === 'string' ? nextId : '', error: null }));
      };
      const submitManualForm = async () => {
        if (manualInFlightRef.current || modelSaving || viewBarrier.current.pending) return;
        const trimmed = String(manualForm.id ?? '').trim();
        if (!trimmed || trimmed.length > 200) {
          setManualForm((prev) => ({ ...prev, error: ERROR_NOTICE.IAM_MANUAL_MODEL_INVALID }));
          return;
        }
        if (modelList.some((item) => item.id === trimmed)) {
          setManualForm((prev) => ({ ...prev, error: ERROR_NOTICE.IAM_MANUAL_MODEL_CONFLICT }));
          return;
        }
        manualInFlightRef.current = true;
        const epoch = viewBarrier.current.epoch;
        setModelNotice(null);
        setManualForm((prev) => ({ ...prev, pending: true, error: null }));
        try {
          const result = await postJson('/api/forge-iam/models/manual', {
            payload: { action: 'add', id: trimmed },
          });
          if (!isCurrentEpoch(epoch)) return;
          if (!result.ok) {
            setManualForm((prev) => ({ ...prev, pending: false, error: resultNotice(result) }));
            return;
          }
          setManualForm({ open: false, id: '', error: null, pending: false, removingId: null });
          if (result.body?.view) setView(result.body.view);
          const addNotice = result.body?.persisted === false
            ? MODEL_STORAGE_WARNING
            : result.body?.rebuildError
              ? `手动模型 ${trimmed} 已保存`
              : `已添加 ${trimmed}，可在列表中配置并启用。`;
          setModelNotice(result.body?.rebuildError
            ? `${addNotice}${result.body?.persisted === false ? ' ' : '，但'}模型路由暂不可用：${errorNotice(result.body.rebuildError)}`
            : addNotice);
        } catch {
          if (!isCurrentEpoch(epoch)) return;
          setManualForm((prev) => ({ ...prev, pending: false, error: errorNotice('IAM_REQUEST_FAILED') }));
        } finally {
          manualInFlightRef.current = false;
          setManualForm((prev) => (prev.pending ? { ...prev, pending: false } : prev));
        }
      };
      const removeManualModel = async (id) => {
        if (manualInFlightRef.current || modelSaving || viewBarrier.current.pending) return;
        manualInFlightRef.current = true;
        const epoch = viewBarrier.current.epoch;
        setModelNotice(null);
        setManualForm((prev) => ({ ...prev, removingId: id }));
        try {
          const result = await postJson('/api/forge-iam/models/manual', {
            payload: { action: 'remove', id },
          });
          if (!isCurrentEpoch(epoch)) return;
          if (!result.ok) {
            setModelNotice(resultNotice(result));
            return;
          }
          if (result.body?.removed === false) {
            if (result.body?.view) setView(result.body.view);
            setModelNotice(`手动模型 ${id} 已不在列表中。`);
            return;
          }
          if (Object.prototype.hasOwnProperty.call(lastSyncedOptions.current, id)) {
            const nextSynced = { ...lastSyncedOptions.current };
            delete nextSynced[id];
            lastSyncedOptions.current = nextSynced;
          }
          if (Object.prototype.hasOwnProperty.call(optionsRef.current, id)) {
            const nextOptions = { ...optionsRef.current };
            delete nextOptions[id];
            applyModelOptions(nextOptions);
          }
          setExpandedModels((prev) => {
            if (!prev[id]) return prev;
            const next = { ...prev };
            delete next[id];
            return next;
          });
          if (result.body?.view) setView(result.body.view);
          const removeNotice = result.body?.persisted === false
            ? MODEL_STORAGE_WARNING
            : `已删除手动模型 ${id}${result.body?.rebuildError ? '' : '。'}`;
          setModelNotice(result.body?.rebuildError
            ? `${removeNotice}${result.body?.persisted === false ? ' ' : '，但'}模型路由暂不可用：${errorNotice(result.body.rebuildError)}`
            : removeNotice);
        } catch {
          if (!isCurrentEpoch(epoch)) return;
          setModelNotice(errorNotice('IAM_REQUEST_FAILED'));
        } finally {
          manualInFlightRef.current = false;
          setManualForm((prev) => (prev.removingId === id ? { ...prev, removingId: null } : prev));
        }
      };
      function resetForSignOut() {
        manualInFlightRef.current = false;
        setCachedModels([]);
        cacheKeyRef.current = null;
        purgeModelCache();
        applyModelOptions({});
        lastSyncedOptions.current = {};
        optionsSync.current.signature = null;
        setExpandedModels({});
        setManualForm({ open: false, id: '', error: null, pending: false, removingId: null });
        setModelNotice(null);
      }

      return {
        data: {
          list: modelList, visible: visibleModels, enabledCount, options: modelOptions, expanded: expandedModels,
          query: modelQuery, setQuery: setModelQuery, filter: modelFilter, setFilter: setModelFilter,
          toolbarRef, saving: modelSaving, unsaved: hasUnsavedModelChanges,
          // Validation is a property of the current draft, including filtered
          // rows. Reverting to a saved value does not trigger a save response.
          notice: findModelOptionValidationError(modelOptions, contextLimit, modelList, compactionBudget) ?? modelNotice,
          revealPersonal, setRevealPersonal, manual: manualForm,
        },
        actions: {
          changeFilter: handleFilterChange, toggleExpand: toggleModelExpand, updateField: updateOptionField,
          commitField: commitOptionField, commitFieldOnBlur: commitOptionFieldOnBlur,
          resetOption: resetModelOption, enableOption: enableModelOption, disableOption: disableModelOption,
          enableWithDefaults: enableModelWithDefaults, enableAllWithDefaults: enableAllModelsWithDefaults,
          disableWithSave: disableModelWithSave,
          discard: discardModelChanges, save: saveModelOptions, syncFromView: syncModelOptions,
          openManual: openManualForm, closeManual: closeManualForm, changeManualId: changeManualFormId,
          submitManual: submitManualForm, removeManual: removeManualModel,
          reset: resetForSignOut, setNotice: setModelNotice, clearNotice: () => setModelNotice(null), collapseAll: () => setExpandedModels({}),
        },
      };
    }

    // §14.2 凭据表单
    // 凭据草稿、保存、清除与目录刷新是一组动作：写入后回写视图、并让目录重新同步。
    // 两个端口是显式的：setView（回写视图）与 catalogue（清除目录提示与展开状态）。
    function useCredentialForm({ view, viewBarrier, setView, catalogue }) {
      const [credential, setCredential] = React.useState({ value: '', deviceLabel: '', saving: false, notice: null });
      const writeState = useCredentialWriteState();
      const activeSave = React.useRef(null);
      const localMutation = React.useRef(false);
      const isCurrentEpoch = (epoch) => !viewBarrier.current.pending && viewBarrier.current.epoch === epoch;
      const pendingNotice = '网关地址和个人访问凭证已保存，正在获取模型列表。';
      // 卸载后不再回写状态：与 copy 的 liveness 同式，但由本 hook 自己持有。
      const live = React.useRef(true);
      React.useEffect(() => {
        live.current = true;
        return () => { live.current = false; };
      }, []);

      // The poll callback observes identity changes before React renders them.
      // An expired session can still show its failure receipt (PR #215), but a
      // different account or an explicit sign-out cannot receive the old one.
      function observeView(next) {
        const request = activeSave.current;
        if (!request || request.stale) return;
        const session = deriveSessionUi(next);
        // A late success cannot revive ready after any loss of readiness. A
        // definite failure still belongs to this attempt and remains visible.
        if (request.startedReady && !session.ready && !request.lostReady) {
          request.lostReady = true;
          request.lossEpoch = viewBarrier.current.epoch;
        }
        const changedAccount = session.ready && request.principal && next?.principal !== request.principal;
        if (!session.signedOut && !session.authenticating && !changedAccount) return;
        request.stale = true;
        advanceViewEpoch(viewBarrier);
        if (live.current) setCredential((current) => ({ ...current, value: '', deviceLabel: '', baseURL: undefined, notice: null }));
      }

      const claimPendingNotice = '已自动获取并保存个人访问凭证，正在获取模型列表。';
      // 保存后目录同步完成时，把「正在获取」换成结果；其余提示原样保留。
      function noteModelsSynced(nextView) {
        setCredential((current) => {
          if (current.notice !== pendingNotice && current.notice !== claimPendingNotice) return current;
          const models = deriveModelUi(nextView);
          if (models.ready) return { ...current, notice: '网关地址和个人访问凭证已保存，模型目录已同步。' };
          if (models.failed) return { ...current, notice: catalogueErrorNotice(models.error) };
          return current;
        });
      }

      const saveCredential = async () => {
        if (viewBarrier.current.pending || localMutation.current || credentialWrite.state !== 'idle') return;
        const value = credential.value.trim();
        if (!value) {
          setCredential((current) => ({ ...current, notice: '请输入个人访问凭证。' }));
          return;
        }
        if (!beginCredentialWrite()) return;
        localMutation.current = true;
        const submittedValue = credential.value;
        const request = { principal: view?.principal ?? null, stale: false,
          startedReady: deriveSessionUi(view).ready, lostReady: false };
        let clearSubmitted = true;
        activeSave.current = request;
        advanceViewEpoch(viewBarrier);
        const epoch = viewBarrier.current.epoch;
        setCredential((current) => ({ ...current, saving: true, notice: null }));
        try {
          const result = await putCredential({
            key: value, deviceLabel: credential.deviceLabel.trim(),
            baseURL: (credential.baseURL ?? view?.gatewayCredential?.baseURL ?? view?.modelAccess?.baseURL ?? '').trim()
          });
          let outcome = credentialSaveOutcome(result);
          if (outcome === 'saved' && request.principal && result.body.view.principal !== request.principal) outcome = 'unknown';
          setCredentialWriteState(outcome === 'unknown' ? 'unknown' : 'idle');
          if (!live.current || request.stale || (!isCurrentEpoch(epoch) && !(request.lostReady && isCurrentEpoch(request.lossEpoch)))) return;
          if (outcome === 'unknown') {
            setCredential((current) => ({ ...current, value: '', saving: false, notice: CREDENTIAL_SAVE_UNKNOWN_NOTICE }));
            return;
          }
          if (outcome === 'rejected') {
            clearSubmitted = false;
            setCredential((current) => ({
              ...current,
              saving: false,
              notice: resultNotice(result),
            }));
            return;
          }
          if (request.lostReady) {
            setCredential((current) => ({ ...current, saving: false, notice: '登录状态已变化，请重新登录后核查凭证状态。' }));
            return;
          }
          // The value is never stored in component state after the write.
          setCredential({ value: '', deviceLabel: credential.deviceLabel, saving: false, notice: '网关地址和个人访问凭证已保存，正在获取模型列表。' });
          setView(result.body.view);
        } finally {
          if (activeSave.current === request) activeSave.current = null;
          localMutation.current = false;
          // Fence reads that began while the write was still in flight.
          if (viewBarrier.current.epoch === epoch) advanceViewEpoch(viewBarrier);
          if (live.current) setCredential((current) => ({
            ...current, saving: false,
            ...(clearSubmitted && current.value === submittedValue ? { value: '' } : {}),
          }));
        }
      };

      const refreshModels = async () => {
        if (viewBarrier.current.pending || credential.saving) return;
        const epoch = viewBarrier.current.epoch;
        setCredential((current) => ({ ...current, saving: true, notice: null }));
        catalogue?.actions?.clearNotice?.();
        try {
          const result = await getJson('/api/forge-iam/models');
          if (!isCurrentEpoch(epoch)) return;
          const notice = result.ok
            ? `模型列表已更新，共 ${result.body?.models?.length ?? 0} 个模型。`
            : catalogueErrorNotice(resultCode(result));
          setCredential((current) => ({ ...current, saving: false, notice }));
          catalogue?.actions?.setNotice?.(notice);
          if (result.ok) setView(result.body?.view);
        } catch {
          if (isCurrentEpoch(epoch)) {
            const notice = '暂时无法获取模型列表，请稍后重试。';
            setCredential((current) => ({ ...current, notice }));
            catalogue?.actions?.setNotice?.(notice);
          }
        }
        finally { if (live.current) setCredential((current) => ({ ...current, saving: false })); }
      };

      const clearCredential = async () => {
        if (viewBarrier.current.pending || localMutation.current || credentialWrite.state !== 'idle') return;
        localMutation.current = true;
        const epoch = viewBarrier.current.epoch;
        setCredential((current) => ({ ...current, saving: true, notice: null }));
        try {
          const result = await deleteJson('/api/forge-iam/credential');
          if (!result.ok) {
            setCredential((current) => ({
              ...current,
              saving: false,
              notice: resultNotice(result),
            }));
            return;
          }
          setCredential((current) => ({ ...current, saving: false, value: '', notice: '网关凭据已清除。' }));
          catalogue.actions.clearNotice();
          catalogue.actions.collapseAll();
          if (isCurrentEpoch(epoch)) setView(result.body?.view);
        } catch {
          setCredential((current) => ({ ...current, saving: false, notice: '暂时无法连接服务，请稍后重试。' }));
        } finally {
          localMutation.current = false;
        }
      };

      const claimCredential = async () => {
        if (viewBarrier.current.pending || localMutation.current || credentialWrite.state !== 'idle') return;
        localMutation.current = true;
        advanceViewEpoch(viewBarrier);
        const epoch = viewBarrier.current.epoch;
        setCredential((current) => ({ ...current, saving: true, claiming: true, notice: null }));
        try {
          const result = await postJson('/api/forge-iam/credential/claim', { payload: {} });
          if (!live.current || !isCurrentEpoch(epoch)) return;
          if (result.body?.view) setView(result.body.view);
          if (!result.ok) {
            setCredential((current) => ({ ...current, saving: false, claiming: false, notice: resultNotice(result) }));
            return;
          }
          setCredential((current) => ({
            ...current,
            value: '',
            saving: false,
            claiming: false,
            notice: result.body?.skipped ? '已存在有效个人访问凭证，无需重复获取。' : claimPendingNotice,
          }));
        } catch {
          if (live.current && isCurrentEpoch(epoch)) {
            setCredential((current) => ({ ...current, saving: false, claiming: false, notice: '暂时无法连接自动获取凭证服务，请稍后重试。' }));
          }
        } finally {
          localMutation.current = false;
          if (viewBarrier.current.epoch === epoch) advanceViewEpoch(viewBarrier);
          if (live.current) setCredential((current) => ({ ...current, saving: false, claiming: false }));
        }
      };

      return {
        credential: { ...credential, blocked: writeState !== 'idle', uncertain: writeState === 'unknown',
          notice: writeState === 'unknown' ? CREDENTIAL_SAVE_UNKNOWN_NOTICE : credential.notice },
        setCredential,
        observeView,
        save: saveCredential,
        claim: claimCredential,
        refresh: refreshModels,
        clear: clearCredential,
        noteModelsSynced,
      };
    }

    // §14.3 会话视图
    // 会话视图由 Panel 持有（单一写者），这里只提供动作与复制通道：加载、轮询、
    // 登录/取消、退出，以及「复制登录链接 / 复制问题信息」。
    function useSessionView({ state, setState, viewBarrier, catalogue, form }) {
      const isCurrentEpoch = (epoch) => !viewBarrier.current.pending && viewBarrier.current.epoch === epoch;
      const viewRevision = React.useRef(0);

      const wakeRef = React.useRef({ at: 0, inFlight: false });
      const viewRef = React.useRef(state.view);
      viewRef.current = state.view;
      React.useEffect(() => {
        if (typeof document === 'undefined' || typeof window === 'undefined') return undefined;
        const kick = () => {
          if (document.visibilityState === 'hidden') return;
          const at = Date.now();
          if (wakeRef.current.inFlight || at - wakeRef.current.at < 30000) return;
          const view = viewRef.current;
          if (!presentSession(view).ready || deriveModelUi(view).loading) return;
          wakeRef.current.at = at;
          wakeRef.current.inFlight = true;
          const epoch = viewBarrier.current.epoch;
          const revision = viewRevision.current;
          void getJson('/api/forge-iam/models')
            .then((result) => {
              if (result?.ok && result.body?.view && isCurrentEpoch(epoch) && viewRevision.current === revision) {
                if (!noteSessionView(result.body.view, { retireStream: true })) return;
                form.observeView(result.body.view);
                setState((current) => ({ ...current, view: result.body.view }));
              }
            })
            .catch(() => { })
            .finally(() => { wakeRef.current.inFlight = false; });
        };
        document.addEventListener('visibilitychange', kick);
        window.addEventListener('focus', kick);
        return () => {
          document.removeEventListener('visibilitychange', kick);
          window.removeEventListener('focus', kick);
        };
      }, []);

      const linkIdentity = React.useRef(null);
      const copyRequest = React.useRef(null);
      const copyLive = React.useRef(true);
      const wasReadyRef = React.useRef(false);
      const [copy, setCopy] = React.useState({ pending: false, notice: null, epoch: null, url: null });
      React.useEffect(() => {
        copyLive.current = true;
        return () => { copyLive.current = false; copyRequest.current = null; };
      }, []);

      const load = React.useCallback(async () => {
        if (viewBarrier.current.pending) return;
        const epoch = viewBarrier.current.epoch;
        const revision = viewRevision.current;
        try {
          const view = await fetchView();
          if (viewBarrier.current.pending || viewBarrier.current.epoch !== epoch || viewRevision.current !== revision) return;
          noteSessionView(view);
          const readyNow = deriveSessionUi(view).ready;
          if (wasReadyRef.current && !readyNow) viewBarrier.current.epoch += 1;
          wasReadyRef.current = readyNow;
          form.observeView(view);
          if (!deriveSessionUi(view).authenticating) linkIdentity.current = null;
          setState((current) => ({ ...current, phase: 'ready', view, error: null, ...(deriveSessionUi(view).authenticating ? {} : { authorizationUrl: null }) }));
          form.noteModelsSynced(view);
          void catalogue.actions.syncFromView(view);
        } catch (error) {
          if (viewBarrier.current.pending || viewBarrier.current.epoch !== epoch || viewRevision.current !== revision) return;
          noteSessionView(null);
          wasReadyRef.current = false;
          linkIdentity.current = null;
          setState({ phase: 'error', view: null, error: error.message, notice: null, authorizationUrl: null });
        }
      }, []);

      React.useEffect(() => { load(); }, [load]);
      const noteSessionView = useSessionPoll(true, (view) => {
        // Invalidate before enqueueing React state, not only on the next render.
        const readyNow = deriveSessionUi(view).ready;
        if (wasReadyRef.current && !readyNow) viewBarrier.current.epoch += 1;
        wasReadyRef.current = readyNow;
        form.observeView(view);
        if (!deriveSessionUi(view).authenticating) linkIdentity.current = null;
        setState((current) => ({
          ...current, phase: 'ready', view, error: null,
          ...(deriveSessionUi(view).authenticating ? {} : { authorizationUrl: null }),
        }));
        form.noteModelsSynced(view);
        void catalogue.actions.syncFromView(view);
      }, viewBarrier, viewRevision);

      const login = async () => {
        if (viewBarrier.current.pending) return;
        linkIdentity.current = null;
        // A new explicit login invalidates acknowledgements of the old view.
        advanceViewEpoch(viewBarrier);
        const epoch = viewBarrier.current.epoch;
        setState((current) => ({ ...current, notice: null }));
        if (startDesktopLogin(state.view)) return;
        const popup = openLoginWindow();
        try {
          const result = await postJson('/api/forge-iam/sign-in', { timeoutMs: SIGN_IN_TIMEOUT_MS });
          if (!isCurrentEpoch(epoch)) {
            try { popup?.close(); } catch { /* already closed */ }
            return;
          }
          if (!result.ok) {
            try { popup?.close(); } catch { /* already closed */ }
            setState((current) => ({ ...current, notice: resultNotice(result) }));
            return;
          }
          const view = result.body?.view ?? null;
          const authorizationUrl = result.body?.authorizationUrl ?? null;
          linkIdentity.current = deriveSessionUi(view).authenticating && typeof authorizationUrl === 'string' && authorizationUrl.trim() ? authorizationUrl : null;
          navigateLoginWindow(popup, authorizationUrl);
          setState((current) => ({ ...current, view, authorizationUrl, notice: null }));
        } catch {
          try { popup?.close(); } catch { /* already closed */ }
          if (isCurrentEpoch(epoch)) setState((current) => ({ ...current, notice: '暂时无法连接服务，请稍后重试。' }));
        }
      };

      const cancelLogin = async () => {
        if (viewBarrier.current.pending) return;
        linkIdentity.current = null;
        const epoch = viewBarrier.current.epoch;
        try {
          const result = await postJson('/api/forge-iam/cancel');
          if (!isCurrentEpoch(epoch)) return;
          if (!result.ok) {
            setState((current) => ({ ...current, notice: resultNotice(result) }));
            return;
          }
          setState((current) => ({ ...current, view: result.body?.view ?? null, authorizationUrl: null, notice: null }));
        } catch {
          if (isCurrentEpoch(epoch)) setState((current) => ({ ...current, notice: '暂时无法连接服务，请稍后重试。' }));
        }
      };

      const signOut = async () => {
        if (viewBarrier.current.pending) return;
        linkIdentity.current = null;
        advanceViewEpoch(viewBarrier);
        viewBarrier.current.pending = true;
        setState((current) => ({ ...current, view: null, authorizationUrl: null, notice: '正在退出…' }));
        try {
          const result = await postJson('/api/forge-iam/sign-out');
          if (!result.ok) {
            setState((current) => ({
              ...current,
              view: result.body?.view ?? null,
              authorizationUrl: null,
              notice: resultNotice(result),
            }));
            return;
          }
          const view = result.body?.view ?? null;
          form.setCredential({ value: '', deviceLabel: '', saving: false, notice: null });
          catalogue.actions.reset();
          const signedOutNotice = result.body?.revocation === 'ok'
            ? '已退出，服务器已确认令牌撤销。'
            : null;
          setState((current) => ({
            ...current,
            view,
            authorizationUrl: null,
            // An unconfirmed revocation must stay attributable after the local
            // session is gone; silently showing "signed out" would overclaim.
            notice: view?.error ? errorNotice(view.error) : signedOutNotice,
          }));
          if (result.body?.logoutUrl && state.view?.loginPresentation !== 'desktop') window.location.assign(result.body.logoutUrl);
        } catch {
          setState((current) => ({ ...current, view: null, authorizationUrl: null, notice: '无法连接服务，退出结果未确认。请刷新页面查看登录状态。' }));
        } finally {
          advanceViewEpoch(viewBarrier);
          viewBarrier.current.pending = false;
        }
      };

      const copyText = async (text, url = null) => {
        if (!copyLive.current || viewBarrier.current.pending || copyRequest.current) return;
        const request = {};
        const epoch = viewBarrier.current.epoch;
        const isCurrent = () => copyLive.current && isCurrentEpoch(epoch)
          && (!url || linkIdentity.current === url);
        copyRequest.current = request;
        setCopy({ pending: true, notice: null, epoch, url });
        try {
          await writeClipboardText(text);
          if (isCurrent()) setCopy((current) => ({
            ...current, notice: url
              ? '登录链接已复制，请勿转发给他人。' : '问题信息已复制，反映复制时的状态，不含账号和凭证。'
          }));
        } catch {
          if (isCurrent()) setCopy((current) => ({ ...current, notice: '未确认复制，请检查浏览器剪贴板权限；页面内容已保留。' }));
        } finally {
          if (copyRequest.current === request) {
            copyRequest.current = null;
            if (copyLive.current) setCopy((current) => ({ ...current, pending: false }));
          }
        }
      };
      const copyLink = () => {
        const url = linkIdentity.current;
        if (!url || url !== state.authorizationUrl || !deriveSessionUi(state.view).authenticating) return;
        return copyText(url, url);
      };
      const copyDiagnostic = () => copyText(JSON.stringify(diagnosticSnapshot(state)));


      return {
        linkIdentity, copy, load, login, cancelLogin, signOut, copyText, copyLink, copyDiagnostic, isViewCurrent: isCurrentEpoch,
      };
    }

    // §14 面板
    function Panel(props) {
      const [state, setState] = React.useState({ phase: 'loading', view: null, error: null, notice: null, authorizationUrl: null });
      const [expandGateway, setExpandGateway] = React.useState(false);

      // Waking a laptop or returning to the tab is when a signed-in session is
      // most likely to have drifted (network moved, gateway restarted). Re-read
      // the catalogue once, throttled so a focus storm cannot hammer the gateway.
      const viewBarrier = React.useRef({ epoch: 0, pending: false });
      const setView = (next) => setState((current) => ({ ...current, view: next ?? current.view }));
      const catalogue = useModelCatalogue({ view: state.view, viewBarrier, setView });
      const form = useCredentialForm({ view: state.view, viewBarrier, setView, catalogue });
      const session = useSessionView({ state, setState, viewBarrier, catalogue, form });

      // The signed-in Host owns the selection, including an explicitly empty
      // set. A browser cache must never restore another account's old choices.
      const box = { padding: '0 0 24px', maxWidth: 720, width: '100%', boxSizing: 'border-box', color: 'var(--dsw-alias-label-primary)', font: 'var(--dsw-font-s-14)' };
      const header = h('div', { style: { marginBottom: 16 } },
        h('div', { style: { font: 'var(--dsw-font-m-18)', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, '企业账号'),
      );
      const copyTools = h('div', { className: 'fiam-actions' },
        deriveSessionUi(state.view).authenticating && session.linkIdentity.current && state.authorizationUrl === session.linkIdentity.current
          ? h('button', { type: 'button', style: button, disabled: session.copy.pending || viewBarrier.current.pending, onClick: session.copyLink }, '复制登录链接') : null,
        h('button', { type: 'button', style: button, disabled: session.copy.pending || viewBarrier.current.pending, onClick: session.copyDiagnostic }, '复制问题信息'),
        session.copy.notice && session.isViewCurrent(session.copy.epoch) && (!session.copy.url || session.copy.url === session.linkIdentity.current)
          ? h('div', { role: 'status', 'aria-live': 'polite', className: 'fiam-notice fiam-notice-success' }, session.copy.notice) : null,
      );

      if (state.phase === 'loading') {
        return h('div', { className: 'forge-iam-ui', style: box }, interactionStyle(),
          header,
          h('div', { className: 'fiam-card', style: { padding: '28px 20px', textAlign: 'center' } },
            h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 } },
              h('div', { className: 'fiam-spinner' }),
              h('div', { style: muted }, '正在读取登录状态…'),
            )
          ),
          copyTools,
        );
      }
      if (state.phase === 'error') {
        return h('div', { className: 'forge-iam-ui', style: box }, interactionStyle(),
          header,
          h('div', { className: 'fiam-card', style: { padding: '24px 20px' } },
            h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 14 } },
              h('div', { className: 'fiam-avatar', style: { background: 'color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent)', color: 'var(--dsw-alias-state-error-primary)' } },
                h('svg', { viewBox: '0 0 20 20', width: 20, height: 20, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 },
                  h('circle', { cx: 10, cy: 10, r: 8 }),
                  h('path', { d: 'M10 6v5m0 3h.01' })
                )
              ),
              h('div', { style: { flex: 1, minWidth: 0 } },
                h('div', { style: { fontWeight: 600, fontSize: 15, marginBottom: 4 } }, '无法读取登录状态。'),
                h('div', { style: muted }, errorNotice(state.error)),
                h('div', { className: 'fiam-actions', style: { marginTop: 14 } },
                  h('button', { type: 'button', className: 'forge-iam-primary', style: primaryButton, onClick: session.load }, '重试'),
                  h('button', { type: 'button', style: button, disabled: session.copy.pending || viewBarrier.current.pending, onClick: session.copyDiagnostic }, '复制问题信息'),
                ),
                session.copy.notice && session.isViewCurrent(session.copy.epoch) && (!session.copy.url || session.copy.url === session.linkIdentity.current)
                  ? h('div', { role: 'status', 'aria-live': 'polite', className: 'fiam-notice fiam-notice-success' }, session.copy.notice) : null,
              )
            )
          ),
        );
      }

      const view = state.view ?? {};
      const sessionUi = presentSession(state.view);
      const label = accountStatusLabel(sessionUi);
      const missing = Array.isArray(view.missing) && view.missing.length
        ? h('div', { className: 'fiam-notice fiam-notice-warn' }, '企业登录设置不完整，请联系管理员。')
        : null;
      // One issue per priority: a conflict hides the weaker "not set up yet"
      // lines; the rest stay in a fold so nothing is silently dropped.
      const conflictIssue = view.exclusive && view.exclusive !== 'ok'
        ? h('div', { className: 'fiam-notice fiam-notice-error' }, '登录设置有冲突，请联系管理员。') : null;
      const incompleteIssue = Array.isArray(view.missing) && view.missing.length
        ? h('div', { className: 'fiam-notice fiam-notice-warn' }, '企业登录设置不完整，请联系管理员。') : null;
      const unsetIssue = sessionUi.state === 'unconfigured' || view.configured === false
        ? h('div', { className: 'fiam-notice fiam-notice-warn' }, '企业登录尚未设置，请联系管理员。') : null;
      const issueList = [conflictIssue, incompleteIssue, unsetIssue].filter(Boolean);
      const issues = issueList.length === 0 ? null : h('div', { className: 'fiam-issues' },
        issueList[0],
        issueList.length > 1
          ? h('details', { className: 'fiam-details' }, h('summary', null, '查看全部问题'), ...issueList.slice(1))
          : null,
      );
      const principal = view.principal ? h('div', { style: muted }, `账号标识：${view.principal}`) : null;
      const expiry = view.accessExpiresAt ? h('div', { style: muted }, `当前访问授权到期：${formatTime(view.accessExpiresAt)}`) : null;
      // A lapsed refresh window is terminal: say so instead of letting the next
      // token request be the first place the user learns it.
      const refreshRemaining = Date.parse(view.refreshExpiresAt) - Date.now();
      const renewalNotice = sessionUi.expiredUnrenewable
        ? h('div', { className: 'fiam-notice fiam-notice-warn' }, '长时间未使用，会话已过期且无法自动续期，请重新登录。')
        : (sessionUi.renewable && refreshRemaining > 0 && refreshRemaining < RENEWAL_WARNING_MS
          ? h('div', { className: 'fiam-notice fiam-notice-warn' }, `会话续期窗口即将结束（${formatTime(view.refreshExpiresAt)}），请及时保存工作并准备重新登录。`)
          : null);
      // The server reports the exclusive-config conflict twice: as the issue
      // reason and as view.error. Render the issue line only, so the page does
      // not also show a generic 操作未完成 for a condition already explained.
      const hostErrorText = sessionUi.storageRecovering ? STORAGE_RECOVERY_NOTICE : view.error ? errorNotice(view.error) : null;
      const hostErrorDuplicatesIssue = Boolean(conflictIssue) && hostErrorText === '登录设置有冲突，请联系管理员。';
      const hostError = hostErrorText && !hostErrorDuplicatesIssue
        ? h('div', { className: `fiam-notice fiam-notice-${sessionUi.storageRecovering ? 'warn' : 'error'}` }, hostErrorText)
        : null;
      const notice = state.notice && (!hostErrorText || state.notice !== hostErrorText)
        ? h('div', { className: 'fiam-notice fiam-notice-warn' }, state.notice) : null;
      const loginLink = state.authorizationUrl
        ? h('div', { style: { marginTop: 8 } }, h('a', { href: state.authorizationUrl, target: '_blank', rel: 'noreferrer' }, '浏览器未打开？点此继续登录'))
        : null;

      const gateway = form.credential.uncertain ? { state: 'unknown' } : (view.gatewayCredential ?? { state: 'unknown' });
      const gatewayUi = deriveGatewayUi(gateway);
      const gatewayStatus = gatewayLabel(gatewayUi.state, '凭据状态尚未确认');
      const gatewayDetails = [
        gateway.deviceLabel ? `设备：${gateway.deviceLabel}` : null,
        gateway.enteredAt ? `录入：${formatTime(gateway.enteredAt)}` : null,
        gateway.suggestedExpiry ? `建议到期：${gateway.suggestedExpiry}` : null,
      ].filter(Boolean);
      const storageWarning = gatewayUi.configured && gateway.storage && gateway.storage !== 'keychain' && gateway.storage !== 'file'
        ? h('div', { className: 'fiam-notice fiam-notice-warn' }, '凭证未使用系统安全存储，请联系管理员。')
        : null;

      // Read the identity's cache during the render that first sees that
      // identity, so a cached list never flashes empty while the effect catches up.
      const revealPersonal = catalogue.data.revealPersonal;
      const setRevealPersonal = catalogue.data.setRevealPersonal;
      const personalVisible = sessionUi.ready || revealPersonal;
      // 保存凭据途中、或回执还没被看到时，个人区不能因为会话过期而收起：卡片一卸载，
      // 失败提示就落在看不见的地方（PR #215 复审 P2）。回执真实可见优先于折叠。
      const credentialFeedback = Boolean(form.credential.saving || form.credential.notice);
      const personalShown = personalVisible || credentialFeedback;
      const hasGatewayDraft = Boolean(form.credential.value
        || (form.credential.baseURL !== undefined && form.credential.baseURL !== (gateway.baseURL ?? view.modelAccess?.baseURL ?? '')));
      const gatewayCollapsed = sessionUi.ready && gatewayUi.configured && !expandGateway
        && !form.credential.saving && !form.credential.notice && !hasGatewayDraft;
      const canCollapseGateway = sessionUi.ready && gatewayUi.configured && !form.credential.saving && !hasGatewayDraft;
      // The journey bar points at the cards in 企业账号, or jumps to 企业模型 for models.
      const navigateStep = (targetId) => {
        if (targetId === 'fiam-section-models') {
          if (typeof props?.navigate === 'function') props.navigate('forge-models');
          return;
        }
        let target = null;
        try { target = document?.getElementById?.(targetId) ?? null; } catch { }
        const scroll = () => {
          try { document?.getElementById?.(targetId)?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }); } catch { }
        };
        if (targetId === 'fiam-section-gateway' && sessionUi.ready && gatewayUi.configured && !expandGateway) {
          setExpandGateway(true);
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scroll);
          else if (typeof setTimeout === 'function') setTimeout(scroll, 0);
          return;
        }
        if (target) { scroll(); return; }
        if (targetId !== 'fiam-section-account' && !personalVisible) {
          setRevealPersonal(true);
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(scroll);
          else if (typeof setTimeout === 'function') setTimeout(scroll, 0);
          return;
        }
        scroll();
      };
      const journeyBar = renderJourneyBar({
        h,
        ui: { view, gateway, sessionUi, onNavigateStep: navigateStep, canNavigateModels: typeof props?.navigate === 'function' },
        model: { enabledCount: catalogue.data.enabledCount, totalModels: catalogue.data.list.length },
      });

      const accountCard = renderAccountCard({
        h,
        ui: { view, sessionUi, label, principal, expiry, missing, issues, hostError, notice, loginLink, state, copy: session.copy, copyTools, renewalNotice },
        actions: {
          login: session.login, cancelLogin: session.cancelLogin, load: session.load, signOut: session.signOut,
          copyLink: session.copyLink, copyDiagnostic: session.copyDiagnostic, isViewCurrent: session.isViewCurrent,
          viewBarrier, linkIdentity: session.linkIdentity,
        },
      });

      const gatewayCard = renderGatewayCard({
        h,
        ui: { view, gateway, gatewayStatus, gatewayDetails, storageWarning, credential: form.credential, collapsed: gatewayCollapsed, canCollapse: canCollapseGateway },
        actions: { setCredential: form.setCredential, saveCredential: form.save, clearCredential: form.clear, claimCredential: form.claim, viewBarrier, onToggleExpand: setExpandGateway },
      });

      // 收起/展开入口在未登录时必须一直在：回执可见时卡片会临时展开，但入口不能跟着消失，
      // 否则纯键盘用户就没有可操作的对象去展开 AI 服务配置（PR #215 复审 P2）。
      const foldLabel = revealPersonal ? '收起个人设置' : (personalShown ? '查看凭证设置' : '登录后可配置');
      const personalFold = sessionUi.ready
        ? null
        : h('button', {
          type: 'button',
          className: 'fiam-personal-fold',
          style: { ...button, width: '100%', justifyContent: 'space-between' },
          'aria-expanded': personalShown,
          onClick: () => setRevealPersonal((current) => !current),
        },
          foldLabel,
        );

      const diagnosticFold = h('details', { className: 'fiam-details fiam-diagnostic' },
        h('summary', null, '诊断'),
        h('div', { className: 'fiam-actions', style: { marginTop: 8 } },
          h('button', { type: 'button', style: button, disabled: session.copy.pending || viewBarrier.current.pending, onClick: session.copyDiagnostic }, '复制问题信息'),
        ),
        // Only the diagnostic copy's own acknowledgement belongs here; the
        // account card renders the link copy's feedback in its visible area.
        session.copy.notice && !session.copy.url && session.isViewCurrent(session.copy.epoch)
          ? h('div', { role: 'status', 'aria-live': 'polite', className: 'fiam-notice fiam-notice-success' }, session.copy.notice) : null,
      );

      return h('div', { className: 'forge-iam-ui', style: box }, interactionStyle(),
        header,
        journeyBar,
        accountCard,
        personalFold,
        personalShown ? gatewayCard : null,
        diagnosticFold,
      );
    }

    // §14.4 使用统计
    const statsLabel = '使用统计';
    const STATS_ERROR_NOTICE = Object.freeze(Object.assign(Object.create(null), {
      STATS_READ_DENIED: '统计账号没有查询权限。请联系管理员。',
      STATS_INDEX_UNAVAILABLE: '请联系管理员检查统计索引和读取权限。',
      STATS_NOT_CONFIGURED: '尚未配置使用概览，当前仅显示本机统计。',
    }));
    const statsRanges = [
      { value: 'today', label: '今天', days: 1 },
      { value: 'last7Days', label: '近 7 天', days: 7 },
      { value: 'last30Days', label: '近 30 天', days: 30 },
    ];
    const statsNumber = n => n.toLocaleString('zh-CN');
    const compactTokens = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumSignificantDigits: 3, useGrouping: false });
    const statsTokens = n => n < 10_000 ? statsNumber(n) : compactTokens.format(n);
    const statsPercent = (n, total) => total > 0 ? (100 * n / total).toFixed(1) + '%' : '—';
    const statsDuration = ms => ms == null ? '—' : (ms / 1000).toFixed(1) + ' 秒';
    const statsModelNames = {
      'deepseek-chat': 'DeepSeek Chat', 'deepseek-reasoner': 'DeepSeek Reasoner',
      'deepseek-v4-pro': 'DeepSeek V4 Pro', 'deepseek-v4-flash': 'DeepSeek V4 Flash',
    };

    function StatsIcon({ size = 16 }) {
      return h('svg', { width: size, height: size, viewBox: '0 0 20 20', stroke: 'currentColor', fill: 'none',
        strokeWidth: 1.6, strokeLinecap: 'round', 'aria-hidden': true },
        h('path', { d: 'M3 16.5h14 M5 13V9 M10 13V3.5 M15 13V6' }));
    }

    // Watch existing IAM notifications for invalidation only. The first confirmed
    // view on entry consumes the one automatic load, including on a login change.
    function usePersonalStats() {
      const [state, setState] = React.useState({ pending: true });
      const [view, setView] = React.useState(null);
      const session = React.useRef(null);
      const request = React.useRef(null);
      const entered = React.useRef(false);
      const revision = React.useRef(0);
      const cancel = () => {
        request.current?.abort();
        request.current = null;
      };
      const refresh = async () => {
        const binding = session.current;
        if (!binding || request.current) return;
        const controller = new AbortController();
        request.current = controller;
        const timer = setTimeout(() => controller.abort(), 5000);
        setState(previous => ({ ...previous, pending: true, notice: null }));
        try {
          const result = await getJson('/api/forge-telemetry/me/summary', {
            signal: controller.signal, headers: { 'x-forge-session-binding': binding },
          });
          if (request.current !== controller) return;
          controller.signal.throwIfAborted();
          if ([401, 403].includes(result.status) || resultCode(result) === 'STATS_CONNECTION') {
            setState({ notice: '请确认企业账号和访问权限后再试。' });
          } else if (result.ok && result.body?.updatedAt && statsRanges.every(({ value }) => result.body[value]?.overview)) {
            setState({ data: result.body, activity: result.body.localActivity });
          } else {
            const reason = STATS_ERROR_NOTICE[resultCode(result)];
            setState(previous => ({
              data: previous.data, activity: result.body?.localActivity,
              notice: previous.data ? (reason ?? '概览刷新失败，') + '仍显示上次查询结果。'
                : reason ?? '暂时无法获取使用概览，请重试。',
            }));
          }
        } catch {
          if (request.current === controller) setState(previous => ({
            pending: false, data: previous.data, activity: previous.activity,
            notice: previous.data ? '刷新失败，仍显示上次查询结果。' : '暂时无法获取统计数据，请重试。',
          }));
        } finally {
          clearTimeout(timer);
          if (request.current === controller) request.current = null;
        }
      };
      function observe(next) {
        const binding = presentSession(next).ready && next?.signedIn ? next.sessionBinding : null;
        setView(next);
        const first = !entered.current;
        entered.current = true;
        if (!first && session.current === binding) return;
        cancel();
        session.current = binding;
        setState({ notice: binding ? '账号状态已变化，请刷新。' : '请先登录企业账号。' });
        if (first && binding) void refresh();
      }
      const note = useSessionPoll(true, observe, undefined, revision);
      React.useEffect(() => {
        const initial = new AbortController();
        const start = revision.current;
        void fetchView({ signal: initial.signal }).then(next => {
          if (initial.signal.aborted || start !== revision.current) return;
          note(next);
          observe(next);
        }).catch(() => {
          if (!initial.signal.aborted && start === revision.current) observe(null);
        });
        return () => { initial.abort(); cancel(); session.current = null; };
      }, []);
      const ready = presentSession(view).ready && Boolean(view?.signedIn && view.sessionBinding);
      React.useEffect(() => {
        if (view && !ready && session.current) observe(null);
      }, [ready, view]);
      return { ...state, data: ready ? state.data : null, activity: ready ? state.activity : null, ready, refresh };
    }

    function statsGlyph(name) {
      const paths = {
        tokens: 'M2 6l8-4 8 4-8 4z M2 10l8 4 8-4 M2 14l8 4 8-4',
        chat: 'M10 3c-4.3 0-7.5 2.8-7.5 6.6 0 1.6.6 3 1.7 4.2L3.5 17l3.9-1.2c.8.3 1.7.4 2.6.4 4.3 0 7.5-2.8 7.5-6.6S14.3 3 10 3z M7 9.5h6m-3-3v6',
        send: 'M2 8.5 18 2l-6.5 16-2.3-7.2z M9.2 10.8 18 2',
        clock: 'M17.5 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0z M10 5.5V10l3 2',
        skills: 'M3 3h5v5H3z M12 3h5v5h-5z M3 12h5v5H3z M12 12h5v5h-5z',
      };
      return h('svg', { width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true }, h('path', { d: paths[name] }));
    }

    const statsTokenTotal = day => day.input + day.output;

    function statsTokenUsage(activity, length) {
      const counts = { input: 0, cacheRead: 0, output: 0 };
      if (activity) {
        // The host supplies Beijing date keys. Do not shift these into the device time zone.
        const first = new Date(Date.parse(activity.today) - (length - 1) * 86400000).toISOString().slice(0, 10);
        for (const [date, day] of Object.entries(activity.days)) {
          if (date < first || date > activity.today) continue;
          counts.input += day.input;
          counts.cacheRead += day.cacheRead;
          counts.output += day.output;
        }
      }
      const metric = (name, value, icon) => h('div', null,
        h('dt', null, icon, name), h('dd', null, activity ? value : '—'));
      // Local input already includes the cached tokens. Weight by the whole period's input.
      return h('dl', { className: 'fiam-stat-card fiam-stat-tokens' },
        metric('本机 Token 用量', statsTokens(statsTokenTotal(counts)), statsGlyph('tokens')),
        metric('输入', statsTokens(counts.input)), metric('输出', statsTokens(counts.output)),
        metric('缓存命中率', statsPercent(counts.cacheRead, counts.input)));
    }

    function statsHeatmap(activity, Tooltip, pending) {
      const heading = h('div', { className: 'fiam-stat-pair' }, h('h3', null, 'Token 活动'), h('small', null, '本机 · 近三个月'));
      if (!activity) return h('section', null, heading, h('p', { role: 'status' },
        pending ? '正在读取本机记录…' : '暂时无法读取本机记录，请刷新。'));
      const { today, days } = activity;
      const last = new Date(today);
      const start = Date.UTC(last.getUTCFullYear(), last.getUTCMonth() - 2, 1);
      const end = Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 1);
      const first = (new Date(start).getUTCDay() + 6) % 7;
      const dayMs = 86400000;
      const count = (end - start) / dayMs;
      const columns = Math.ceil((first + count) / 7);
      const positive = Object.values(days).map(statsTokenTotal).filter(n => n > 0).sort((a, b) => a - b);
      const limits = [1, 2, 3, 4].map(q => positive[Math.ceil(q * positive.length / 5) - 1]);
      const months = [];
      const cells = Array.from({ length: columns * 7 }, (_, index) => {
        const i = index - first;
        const column = Math.floor(index / 7) + 1;
        const style = { gridColumn: column, gridRow: index % 7 + 1 };
        if (i < 0 || i >= count) {
          return h('span', { key: index, className: 'fiam-stat-day', 'aria-hidden': true, style });
        }
        const date = new Date(start + i * dayMs).toISOString().slice(0, 10);
        const value = date <= today && days[date] ? statsTokenTotal(days[date]) : 0;
        const label = date.replace(/^(\d+)-(\d+)-(\d+)$/, '$1年$2月$3日') + '\n' + statsTokens(value) + ' Token';
        const level = !value ? 0 : positive[0] === positive.at(-1) ? 3 : 1 + limits.filter(limit => value > limit).length;
        if (date.endsWith('-01')) months.push(h('span', { key: date, style: { gridColumn: column } }, Number(date.slice(5, 7)) + '月'));
        return h(Tooltip, { key: date, label, portal: true, side: 'top', openOnClick: true },
          h('button', {
            type: 'button', 'aria-label': label, 'aria-current': date === today ? 'date' : undefined,
            className: 'fiam-stat-day', 'data-level': level,
            tabIndex: date === today ? 0 : -1, style,
            onKeyDown: event => {
              const step = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[event.key];
              if (!step) return;
              event.preventDefault();
              event.currentTarget.parentElement.querySelectorAll('button')[i + step]?.focus();
            },
          }));
      });
      return h('section', null, heading,
        h('div', { className: 'fiam-stat-calendar', style: { '--stats-weeks': columns } },
          h('div', { className: 'fiam-stat-grid' }, ...cells),
          h('div', { className: 'fiam-stat-grid fiam-stat-months' }, ...months)));
    }

    function statsMetrics(label, entries, subtitle) {
      return h('section', null,
        h('div', { className: 'fiam-stat-pair' }, h('h3', null, label), subtitle && h('small', null, subtitle)),
        h('dl', { className: 'fiam-stat-metrics' },
          ...entries.map(([name, value, icon]) => h('div', { key: name },
            h('dt', null, icon && statsGlyph(icon), name),
            h('dd', null, typeof value === 'number' ? statsNumber(value) : value)))));
    }

    function statsProcessingTime(ms) {
      if (ms > 0 && ms < 1000) return '不足 1 秒';
      const seconds = Math.floor(ms / 1000);
      const minutes = Math.floor(seconds / 60);
      if (minutes >= 60) return Math.floor(minutes / 60) + ' 小时' + (minutes % 60 ? ' ' + minutes % 60 + ' 分' : '');
      if (minutes) return minutes + ' 分' + (seconds % 60 ? ' ' + seconds % 60 + ' 秒' : '');
      return seconds + ' 秒';
    }

    function statsOverview({ overview, empty }) {
      const { sessions, messages, processingMs, skillKinds } = overview;
      return statsMetrics('使用概览', [
        ['新建会话', sessions, 'chat'], ['发送消息', messages, 'send'],
        ['处理总时长', statsProcessingTime(processingMs), 'clock'], ['技能数', skillKinds, 'skills'],
      ], empty ? '暂无使用记录' : null);
    }

    function statsModels(models) {
      const calls = models.reduce((sum, m) => sum + m.calls, 0);
      const title = h('h3', null, '模型使用');
      if (!calls) return h('section', { className: 'fiam-stat-card' }, title, h('p', null, '暂无模型调用记录'));
      const headings = [[title], ['调用', '占比'], ['调用', '次数'], ['成功率'], ['平均', '首响'], ['平均', '输出速度']];
      return h('section', { className: 'fiam-stat-card fiam-stat-models' },
        h('table', { 'aria-label': '模型使用' },
          h('thead', null, h('tr', null, ...headings.map(([label, detail], i) =>
            h('th', { key: i, scope: 'col' }, detail ? h('span', null, label) : label, detail)))),
          h('tbody', null, ...models.map(model => {
            const share = statsPercent(model.calls, calls);
            const label = model.id == null ? '其他模型'
              : Object.hasOwn(statsModelNames, model.id) ? statsModelNames[model.id] : model.id;
            return h('tr', { key: JSON.stringify(model.id) },
              h('td', { style: { overflowWrap: 'anywhere' } }, label),
              h('td', null, h('div', { className: 'fiam-stat-pair' },
                h('div', { className: 'fiam-stat-bar', 'aria-hidden': true }, h('i', { style: { width: share } })), h('span', null, share))),
              h('td', null, statsNumber(model.calls)),
              h('td', null, statsPercent(model.successful, model.successful + model.failed)),
              h('td', null, statsDuration(model.firstResponseMs)),
              h('td', null, Number.isFinite(model.outputTokensPerSecond) ? model.outputTokensPerSecond.toFixed(1) + ' tok/s' : '—'));
          }))));
    }

    function statsReport({ tasks, models, usage }) {
      const { completed, turns, durationMs, cancelled } = tasks;
      const other = turns - completed - cancelled;
      const incomplete = [cancelled && '已取消 ' + cancelled + ' 轮', other && '其他未完成 ' + other + ' 轮'].filter(Boolean).join('，');
      return h('div', { className: 'fiam-stat-details' },
        statsModels(models),
        h('div', { className: 'fiam-stat-card fiam-stat-columns' },
          statsMetrics('任务表现', [
            ['完成率', statsPercent(completed, turns)], ['完成轮次', completed], ['平均耗时', statsDuration(durationMs)],
          ], incomplete || null),
          statsMetrics('工具与技能', [['工具调用', usage.tools], ['技能触发', usage.skills], ['专家委派', usage.experts]])));
    }

    function StatsPanel({ Tooltip, SegmentedControl }) {
      const [period, setPeriod] = React.useState('last7Days');
      const { ready, pending, notice, data, activity, refresh } = usePersonalStats();
      const length = statsRanges.find(r => r.value === period).days;
      const local = data && new Date(Date.parse(data.updatedAt) + 8 * 3600000).toISOString();
      return h('div', { className: 'fiam-stats' }, h('style', null, statsStyles),
        h('header', null,
          h('div', { className: 'fiam-stat-heading' }, h('h2', null, statsLabel),
            data && h('time', { dateTime: data.updatedAt }, '更新于 ' + local.slice(5, 10) + ' ' + local.slice(11, 16))),
          h(SegmentedControl, { id: 'fiam-period', label: '统计周期', options: statsRanges, value: period, onChange: setPeriod }),
          h(Tooltip, { label: '刷新', portal: true, side: 'bottom' },
            h('button', { type: 'button', className: 'fiam-stat-refresh', 'aria-label': '刷新', disabled: pending || !ready, onClick: refresh },
              h('svg', { width: 16, height: 16, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor',
                strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
                h('path', { d: 'M17 4v5h-5 M17 9a7 7 0 1 0-1.1 5.1' }))))),
        h('div', { role: 'tabpanel', id: 'fiam-period-' + period + '-panel', 'aria-labelledby': 'fiam-period-' + period,
          'aria-busy': Boolean(pending) },
          ready && statsTokenUsage(activity, length),
          notice && (!ready || data) && h('p', { role: 'status' }, notice),
          ready && h('div', { className: 'fiam-stat-card fiam-stat-columns fiam-stat-glance' },
            data ? statsOverview(data[period]) : h('section', null, h('h3', null, '使用概览'),
              h('p', { role: 'status', className: 'fiam-stat-loading' }, pending ? '正在获取统计数据…' : notice)),
            statsHeatmap(activity, Tooltip, pending)),
          data && !data[period].empty && statsReport(data[period])));
    }

    // §14.5 模型面板
    function ModelsPanel(props) {
      const [state, setState] = React.useState({ phase: 'loading', view: null, error: null, notice: null, authorizationUrl: null });
      const viewBarrier = React.useRef({ epoch: 0, pending: false });
      const setView = (next) => setState((current) => ({ ...current, view: next ?? current.view }));
      const catalogue = useModelCatalogue({ view: state.view, viewBarrier, setView });
      const form = useCredentialForm({ view: state.view, viewBarrier, setView, catalogue });
      const session = useSessionView({ state, setState, viewBarrier, catalogue, form });

      const box = { padding: '0 0 24px', maxWidth: 720, width: '100%', boxSizing: 'border-box', color: 'var(--dsw-alias-label-primary)', font: 'var(--dsw-font-s-14)' };
      const header = h('div', { style: { marginBottom: 16 } },
        h('div', { style: { font: 'var(--dsw-font-m-18)', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, '企业模型'),
        h('div', { style: { ...muted, marginTop: 4 } }, '选择并配置可用于对话的企业模型'),
      );

      if (state.phase === 'loading') {
        return h('div', { className: 'forge-iam-ui', style: box }, interactionStyle(),
          header,
          h('div', { className: 'fiam-card', style: { padding: '28px 20px', textAlign: 'center' } },
            h('div', { style: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 } },
              h('div', { className: 'fiam-spinner' }),
              h('div', { style: muted }, '正在读取模型状态…'),
            )
          ),
        );
      }

      if (state.phase === 'error') {
        return h('div', { className: 'forge-iam-ui', style: box }, interactionStyle(),
          header,
          h('div', { className: 'fiam-card', style: { padding: '24px 20px' } },
            h('div', { style: { fontWeight: 600, fontSize: 15, marginBottom: 4 } }, '无法读取企业模型状态。'),
            h('div', { style: muted }, errorNotice(state.error)),
            h('div', { className: 'fiam-actions', style: { marginTop: 14 } },
              h('button', { type: 'button', className: 'forge-iam-primary', style: primaryButton, onClick: session.load }, '重试'),
            ),
          ),
        );
      }

      const view = state.view ?? {};
      const sessionUi = presentSession(state.view);
      const gateway = view.gatewayCredential ?? { state: 'unknown' };
      const gatewayUi = deriveGatewayUi(gateway);
      const blocked = !sessionUi.ready || !gatewayUi.configured;
      const sessionNotice = sessionUi.verifying ? SESSION_VERIFYING_NOTICE
        : sessionUi.expiredRenewable ? SESSION_RENEWING_NOTICE : null;
      const blockerTitle = sessionNotice ?? (!sessionUi.ready ? '请先登录企业账号' : '尚未启用 AI 服务');
      const blockerBody = !sessionUi.ready
        ? '请前往「设置 → 企业账号」登录企业账号并启用 AI 服务后，即可使用企业模型。'
        : (gatewayUi.ownerMismatch
          ? '当前凭证属于其他账号，请前往「设置 → 企业账号」核对。'
          : (gatewayUi.invalid || gatewayUi.unknown
            ? '当前 AI 服务凭证状态需核对，请前往「设置 → 企业账号」检查。'
            : '请前往「设置 → 企业账号」填写 AI 服务访问凭证，保存后将自动同步可用模型。'));

      const blockerCard = blocked
        ? h('div', { id: 'fiam-models-blocker', className: 'fiam-card fiam-models-blocker', role: 'status', 'aria-live': 'polite' },
          h('div', { style: { flex: '1 1 260px', minWidth: 0 } },
            h('div', { className: 'fiam-card-title' }, blockerTitle),
            sessionNotice ? null : h('div', { className: 'fiam-card-subtitle', style: { marginTop: 4 } }, blockerBody),
          ),
          h('div', { className: 'fiam-actions', style: { marginTop: 0 } },
            typeof props?.navigate === 'function'
              ? h('button', {
                type: 'button',
                className: 'forge-iam-primary',
                style: primaryButton,
                onClick: () => props.navigate('forge-iam'),
              }, '前往「企业账号」')
              : null,
            h('button', {
              type: 'button',
              style: button,
              disabled: viewBarrier.current.pending,
              onClick: session.load,
            }, '刷新'),
          ),
        )
        : null;

      const modelsCard = sessionUi.ready
        ? renderModelsCard({
          h,
          ui: { view, credential: form.credential, viewBarrier, gateway },
          model: catalogue.data,
          actions: { ...catalogue.actions, refresh: form.refresh },
        })
        : null;

      return h('div', { className: 'forge-iam-ui', style: box }, interactionStyle(),
        header,
        blockerCard,
        modelsCard,
      );
    }

    // §15 启动器
    // The regular IAM view announces a mounted statistics route. No feature probe or ES read on startup.
    let statsAvailable = false;
    const statsSlots = new Set();
    function syncStats(view) {
      const enabled = view?.personalStats === true && view.signedIn && !!view.sessionBinding && presentSession(view).ready;
      if (enabled === statsAvailable) return;
      statsAvailable = enabled;
      for (const update of statsSlots) update();
    }
    function statsSlot(slots, name, options, component) {
      slots.inject(name, () => {
        let dispose;
        function update() {
          if (statsAvailable && !dispose) dispose = slots.register({ name, id: 'forge-my-stats', ...options }, component);
          if (!statsAvailable && dispose) { dispose(); dispose = undefined; }
        }
        statsSlots.add(update);
        update();
        return () => { statsSlots.delete(update); dispose?.(); };
      });
    }
    function IamLauncherMenu(props) {
      const {
        view, onCopyDiagnostics, onSignOut, confirmSignOut, signingOut, notice, openSettings, onClose,
        menuRef, menuStyle,
        avatarSpec, avatarPickerOpen, avatarError, avatarUploading, avatarDragging, avatarFileInputRef,
        onToggleAvatarPicker, onSelectAvatar, onRandomAvatar, onUploadAvatarFile,
        onTriggerAvatarUpload, onAvatarDragOver, onAvatarDragLeave, onAvatarDrop,
      } = props;
      const isSignedIn = deriveSessionUi(view).ready;
      const principalName = identityPrimaryName(view);
      const headerName = identityHeaderName(view);
      // 菜单头部已直接展示「姓名（工号）」，明细区去掉「姓名」与独立「工号」行。
      const identityRows = identityDetailRows(view).filter(
        (row) => row.key !== 'workNo' && !(row.key === 'name' && row.value === principalName),
      );

      // Professional Feather/Lucide-style micro SVGs
      const avatarGridSvg = h('svg', {
        viewBox: '0 0 16 16', width: 15, height: 15, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', className: 'fiam-launcher-item-icon',
      },
        h('rect', { x: 2.2, y: 2.2, width: 4.8, height: 4.8, rx: 1 }),
        h('rect', { x: 9, y: 2.2, width: 4.8, height: 4.8, rx: 1 }),
        h('rect', { x: 2.2, y: 9, width: 4.8, height: 4.8, rx: 1 }),
        h('rect', { x: 9, y: 9, width: 4.8, height: 4.8, rx: 1 }),
      );
      const settingsSvg = h('svg', {
        viewBox: '0 0 16 16', width: 15, height: 15, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', className: 'fiam-launcher-item-icon',
      },
        h('circle', { cx: 8, cy: 8, r: 2.5 }),
        h('path', { d: 'M13.2 9.8l-.9-.5c-.1-.1-.2-.2-.2-.4.1-.4.1-.7 0-1.1 0-.2.1-.3.2-.4l.9-.5c.4-.2.5-.7.3-1.1l-.8-1.4c-.2-.4-.7-.5-1.1-.3l-.9.5c-.2.1-.3.1-.5 0-.3-.2-.7-.4-1.1-.5-.2 0-.3-.2-.3-.3l-.1-1c0-.4-.4-.8-.9-.8H6.8c-.5 0-.9.4-.9.8l-.1 1c0 .2-.1.3-.3.3-.4.1-.8.3-1.1.5-.2.1-.3.1-.5 0l-.9-.5c-.4-.2-.9-.1-1.1.3l-.8 1.4c-.2.4-.1.9.3 1.1l.9.5c.1.1.2.2.2.4 0 .4-.1.7 0 1.1 0 .2-.1.3-.2.4l-.9.5c-.4.2-.5.7-.3 1.1l.8 1.4c.2.4.7.5 1.1.3l.9-.5c.2-.1.3-.1.5 0 .3.2.7.4 1.1.5.2 0 .3.2.3.3l.1 1c0 .4.4.8.9.8h1.6c.5 0 .9-.4.9-.8l.1-1c0-.2.1-.3.3-.3.4-.1.8-.3 1.1-.5.2-.1.3-.1.5 0l.9.5c.4.2.9.1 1.1-.3l.8-1.4c.2-.4.1-.9-.3-1.1z' })
      );

      const copySvg = h('svg', {
        viewBox: '0 0 16 16', width: 15, height: 15, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', className: 'fiam-launcher-item-icon',
      },
        h('rect', { x: 5.5, y: 5.5, width: 8, height: 8, rx: 1.5 }),
        h('path', { d: 'M3.5 10.5h-1a1 1 0 01-1-1v-6a1 1 0 011-1h6a1 1 0 011 1v1' })
      );

      const logoutSvg = h('svg', {
        viewBox: '0 0 16 16', width: 15, height: 15, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', className: 'fiam-launcher-item-icon',
      },
        h('path', { d: 'M6 13.5H3.5a1.5 1.5 0 01-1.5-1.5V4a1.5 1.5 0 011.5-1.5H6' }),
        h('path', { d: 'M10.5 11l3-3-3-3M13.5 8H6' })
      );

      const dotSvg = (color) => h('span', {
        style: {
          display: 'inline-block', width: 6, height: 6, borderRadius: '50%', backgroundColor: color, flexShrink: 0,
        },
      });

      return h('div', {
        ref: menuRef,
        className: 'fiam-launcher-menu forge-iam-ui',
        style: menuStyle,
        role: 'dialog',
        'aria-label': '企业身份与控制台',
        onClick: (e) => e.stopPropagation(),
      },
        // 卡片 1：顶部身份卡（参考 WorkBuddy 分层头部）
        h('div', { className: 'fiam-launcher-menu-header' },
          isSignedIn ? h('button', {
            type: 'button',
            className: 'fiam-launcher-header-avatar-btn',
            title: '设置头像',
            'aria-label': '设置头像',
            onClick: onToggleAvatarPicker,
          },
            h(UserMosaicAvatar, { spec: avatarSpec, size: 42, circle: true }),
            h('span', { className: 'fiam-launcher-header-edit-dot', 'aria-hidden': 'true' },
              h('svg', { viewBox: '0 0 16 16', width: 9, height: 9, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' },
                h('path', { d: 'M11.2 2.8l2 2L5.8 12.2l-2.6.6.6-2.6z' }),
              ),
            ),
          ) : null,
          h('div', { className: 'fiam-launcher-menu-userinfo' },
            h('div', { className: 'fiam-launcher-menu-username', title: isSignedIn ? headerName : '企业账号' },
              isSignedIn ? headerName : '企业账号'),
            h('div', { className: 'fiam-launcher-menu-subtitle' },
              dotSvg(isSignedIn ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-label-tertiary)'),
              h('span', null, isSignedIn ? '小原守护 · 企业账号已登录' : '小原守护 · 未登录企业账号'),
            ),
          ),
          isSignedIn && avatarSpec?.label ? h('button', {
            type: 'button',
            className: 'fiam-launcher-zodiac-pill',
            title: '点击展开设置头像',
            onClick: onToggleAvatarPicker,
          }, avatarSpec.label) : null,
        ),
        // 已采集到的身份明细；只列实际拿到的其余字段（工号已并入头部），未登录或为空时整段不渲染。
        isSignedIn && identityRows.length > 0 ? h('div', { className: 'fiam-launcher-identity-section' },
          ...identityRows.map((row) => h('div', { className: 'fiam-launcher-menu-row', key: row.key },
            h('span', { className: 'fiam-launcher-menu-label' }, row.label),
            h('span', { className: 'fiam-launcher-identity-value', title: row.value }, row.value),
          )),
        ) : null,
        // 卡片 3：分组功能菜单卡
        h('div', { className: 'fiam-launcher-menu-actions-card' },
          isSignedIn ? h('button', {
            type: 'button',
            className: 'fiam-launcher-menu-item',
            'aria-expanded': Boolean(avatarPickerOpen),
            onClick: onToggleAvatarPicker,
          },
            avatarGridSvg,
            h('span', { className: 'fiam-launcher-item-label' }, '设置头像'),
            h('span', { className: 'fiam-launcher-item-meta' },
              h('span', null, avatarSpec?.label || '默认头像'),
              h('svg', {
                viewBox: '0 0 16 16', width: 13, height: 13, fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
                strokeLinecap: 'round', strokeLinejoin: 'round',
                className: `fiam-avatar-toggle-chevron${avatarPickerOpen ? ' is-open' : ''}`,
                'aria-hidden': 'true',
              }, h('path', { d: 'M4.5 6.5L8 10l3.5-3.5' })),
            ),
          ) : null,
          isSignedIn && avatarPickerOpen ? h('div', {
            className: `fiam-avatar-picker${avatarDragging ? ' is-drag-over' : ''}`,
            role: 'region',
            'aria-label': '设置头像',
            onDragOver: onAvatarDragOver,
            onDragLeave: onAvatarDragLeave,
            onDrop: onAvatarDrop,
          },
            h('input', {
              ref: avatarFileInputRef,
              type: 'file',
              accept: CUSTOM_AVATAR_ACCEPT,
              className: 'fiam-sr-only',
              'aria-label': '上传自定义头像图片',
              disabled: Boolean(avatarUploading),
              onChange: (e) => {
                const file = e?.target?.files?.[0] ?? null;
                if (e?.target) e.target.value = '';
                if (file) onUploadAvatarFile?.(file);
              },
            }),
            h('div', { className: 'fiam-avatar-preview-bar' },
              h('div', { className: 'fiam-avatar-preview-thumb', 'aria-hidden': 'true' },
                h(UserMosaicAvatar, { spec: avatarSpec, size: 44 }),
              ),
              h('div', { className: 'fiam-avatar-preview-meta' },
                h('div', { className: 'fiam-avatar-preview-title-row' },
                  h('span', { className: 'fiam-avatar-preview-title' }, avatarSpec?.label || '默认头像'),
                  avatarSpec?.isDefault ? h('span', { className: 'fiam-avatar-preview-badge' }, '默认生肖')
                    : avatarSpec?.kind === 'custom' ? h('span', { className: 'fiam-avatar-preview-badge' }, '自定义')
                      : avatarSpec?.kind === 'seed' ? h('span', { className: 'fiam-avatar-preview-badge' }, '随机生肖')
                        : h('span', { className: 'fiam-avatar-preview-badge' }, '生肖预设'),
                ),
                h('span', { className: 'fiam-avatar-preview-hint' },
                  avatarDragging ? '松开即可设为当前头像' : '支持生肖头像、随机或拖入图片'),
              ),
            ),
            h('div', { className: 'fiam-avatar-grid' },
              ...MOSAIC_AVATAR_PRESETS.map((preset) => {
                const choice = `preset:${preset.id}`;
                const active = avatarSpec?.choice === choice;
                return h('button', {
                  key: preset.id,
                  type: 'button',
                  className: `fiam-avatar-option${active ? ' is-active' : ''}`,
                  title: `${preset.label} · ${preset.blessing}`,
                  'aria-label': `选择头像：${preset.label}`,
                  'aria-pressed': active,
                  disabled: Boolean(avatarUploading),
                  onClick: () => onSelectAvatar?.(choice),
                },
                  h(UserMosaicAvatar, { spec: preset, size: 38 }),
                  h('span', { className: 'fiam-avatar-option-label' }, preset.short),
                  active ? h('span', { className: 'fiam-avatar-option-check', 'aria-hidden': 'true' },
                    h('svg', { viewBox: '0 0 12 12', width: 8, height: 8, fill: 'none', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' },
                      h('path', { d: 'M2.5 6.2L5 8.7L9.5 3.5' }),
                    ),
                  ) : null,
                );
              }),
            ),
            h('button', {
              type: 'button',
              className: 'fiam-avatar-upload-btn',
              disabled: Boolean(avatarUploading),
              onClick: onTriggerAvatarUpload,
            },
              h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                h('path', { d: 'M8 10.5V3.5M5.2 6.2L8 3.4l2.8 2.8' }),
                h('path', { d: 'M2.5 11.2v1.3a1 1 0 001 1h9a1 1 0 001-1v-1.3' }),
              ),
              h('span', null, avatarUploading ? '正在处理图片…' : (avatarSpec?.kind === 'custom' ? '更换自定义图片' : '上传自定义图片')),
            ),
            h('div', { className: 'fiam-avatar-picker-actions' },
              h('button', {
                type: 'button',
                className: 'fiam-avatar-picker-btn',
                disabled: Boolean(avatarUploading),
                onClick: onRandomAvatar,
              },
                h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('path', { d: 'M11.5 2.5h2v2M2.5 11.5h2.2l5.8-7H13.5M11.5 13.5h2v-2M2.5 4.5h2.2l1.6 2M9.2 9.8l1.3 1.7H13.5' }),
                ),
                h('span', null, '随机换一个'),
              ),
              h('button', {
                type: 'button',
                className: 'fiam-avatar-picker-btn',
                disabled: Boolean(avatarSpec?.isDefault || avatarUploading),
                onClick: () => onSelectAvatar?.(null),
              },
                h('svg', { viewBox: '0 0 16 16', width: 13, height: 13, fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
                  h('path', { d: 'M3.2 7.5A4.8 4.8 0 118 12.8a4.7 4.7 0 01-3.3-1.4' }),
                  h('path', { d: 'M3.2 4.2v3.3h3.3' }),
                ),
                h('span', null, '恢复默认'),
              ),
            ),
            avatarError ? h('div', { className: 'fiam-avatar-picker-feedback', role: 'alert' }, avatarError) : null,
          ) : null,
          statsAvailable && view?.personalStats && isSignedIn && openSettings ? h('button', {
            type: 'button', className: 'fiam-launcher-menu-item',
            onClick: () => { onClose(); openSettings('forge-my-stats'); },
          }, h(StatsIcon, { size: 15 }), h('span', { className: 'fiam-launcher-item-label' }, statsLabel)) : null,
          isSignedIn ? h('div', { className: 'fiam-launcher-menu-divider', 'aria-hidden': 'true' }) : null,
          h('button', {
            type: 'button',
            className: 'fiam-launcher-menu-item',
            onClick: () => {
              onClose();
              if (openSettings) openSettings();
            },
          }, settingsSvg, h('span', { className: 'fiam-launcher-item-label' }, '进入企业设置')),
          h('button', {
            type: 'button',
            className: 'fiam-launcher-menu-item',
            onClick: onCopyDiagnostics,
          }, copySvg, h('span', { className: 'fiam-launcher-item-label' }, '复制排障诊断信息')),
          isSignedIn ? h('div', { className: 'fiam-launcher-menu-divider', 'aria-hidden': 'true' }) : null,
          isSignedIn ? h('button', {
            type: 'button',
            className: 'fiam-launcher-menu-item danger',
            disabled: signingOut,
            onClick: onSignOut,
          }, logoutSvg, h('span', { className: 'fiam-launcher-item-label' }, confirmSignOut ? '确认退出登录？' : '退出当前账号')) : null,
        ),
        notice ? h('div', {
          role: 'status',
          'aria-live': 'polite',
          className: `fiam-notice ${/失败|无法|请/.test(notice) ? 'fiam-notice-warn' : 'fiam-notice-success'}`,
          style: { width: '100%', boxSizing: 'border-box', justifyContent: 'center' },
        }, notice) : null,
      );
    }

    function IamLauncher(props) {
      const { wide, settingsOpen, settingsShortcut, openSettings } = props;
      const [view, updateView] = React.useState(null);
      const setView = next => {
        syncStats(next);
        updateView(next);
      };
      const [menuOpen, setMenuOpen] = React.useState(false);
      const [avatarPickerOpen, setAvatarPickerOpen] = React.useState(false);
      const [avatarMap, setAvatarMap] = React.useState(() => clientStore.avatar.read());
      const avatarMapRef = React.useRef(avatarMap);
      const [avatarError, setAvatarError] = React.useState('');
      const [avatarUploading, setAvatarUploading] = React.useState(false);
      const avatarUploadingRef = React.useRef(false);
      const [avatarDragging, setAvatarDragging] = React.useState(false);
      const avatarFileInputRef = React.useRef(null);
      const [notice, setNotice] = React.useState(null);
      const [confirmSignOut, setConfirmSignOut] = React.useState(false);
      const [signingOut, setSigningOut] = React.useState(false);
      const [menuStyle, setMenuStyle] = React.useState(undefined);
      const rootRef = React.useRef(null);
      const menuRef = React.useRef(null);
      const mainBtnRef = React.useRef(null);
      const noticeTimerRef = React.useRef(null);
      const signingInRef = React.useRef(false);
      const viewRevision = React.useRef(0);

      const showNotice = React.useCallback((message, durationMs = 2500) => {
        if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
        setNotice(message);
        noticeTimerRef.current = setTimeout(() => {
          noticeTimerRef.current = null;
          setNotice(null);
        }, durationMs);
      }, []);

      React.useEffect(() => () => {
        if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
      }, []);

      React.useEffect(() => {
        if (typeof window === 'undefined' || typeof openSettings !== 'function') return undefined;
        const contract = Object.freeze({
          version: 1,
          openSettings() {
            openSettings();
            return { ok: true, version: 1 };
          },
        });
        window.__heluoDesktopCommand = contract;
        return () => {
          if (window.__heluoDesktopCommand === contract) {
            delete window.__heluoDesktopCommand;
          }
        };
      }, [openSettings]);

      React.useEffect(() => {
        let live = true;
        const revision = viewRevision.current;
        fetchView()
          .then((next) => {
            if (!live || viewRevision.current !== revision) return;
            noteSessionView(next);
            setView(next);
          })
          .catch(() => { });
        return () => { live = false; };
      }, []);

      const noteSessionView = useSessionPoll(true, setView, undefined, viewRevision);
      const sessionUi = presentSession(view);
      const writeState = useCredentialWriteState();
      const activation = useActivationNotice(view, sessionUi, writeState);
      const isSignedIn = sessionUi.ready;
      React.useEffect(() => {
        if (isSignedIn) return;
        setMenuOpen(false);
        setAvatarPickerOpen(false);
        setConfirmSignOut(false);
      }, [isSignedIn]);

      React.useEffect(() => {
        if (!menuOpen) return undefined;
        const updateMenuPosition = () => {
          if (typeof window === 'undefined' || !rootRef.current?.getBoundingClientRect) return;
          const rect = rootRef.current.getBoundingClientRect();
          const vw = window.innerWidth || 1280;
          const vh = window.innerHeight || 800;
          const margin = 12;
          const menuWidth = Math.min(356, Math.max(240, vw - margin * 2));
          if (wide) {
            const left = Math.max(margin, Math.min(rect.left, vw - menuWidth - margin));
            const bottom = Math.max(margin, vh - rect.top + 10);
            const maxHeight = Math.max(220, vh - bottom - margin);
            setMenuStyle({ left, bottom, maxHeight });
          } else {
            const left = Math.max(margin, Math.min(rect.right + 10, vw - menuWidth - margin));
            const bottom = Math.max(margin, vh - rect.bottom);
            const maxHeight = Math.max(220, vh - bottom - margin);
            setMenuStyle({ left, bottom, maxHeight });
          }
        };
        updateMenuPosition();
        const onDocClick = (e) => {
          const inRoot = rootRef.current?.contains?.(e.target);
          const inMenu = menuRef.current?.contains?.(e.target);
          if (!inRoot && !inMenu) {
            setMenuOpen(false);
            setAvatarPickerOpen(false);
            setConfirmSignOut(false);
          }
        };
        const onKey = (e) => {
          if (e.key === 'Escape') {
            setMenuOpen(false);
            setAvatarPickerOpen(false);
            setConfirmSignOut(false);
            mainBtnRef.current?.focus?.();
          }
        };
        if (typeof document !== 'undefined') {
          document.addEventListener('mousedown', onDocClick);
          document.addEventListener('keydown', onKey);
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('resize', updateMenuPosition);
          window.addEventListener('scroll', updateMenuPosition, true);
        }
        return () => {
          if (typeof document !== 'undefined') {
            document.removeEventListener('mousedown', onDocClick);
            document.removeEventListener('keydown', onKey);
          }
          if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
            window.removeEventListener('resize', updateMenuPosition);
            window.removeEventListener('scroll', updateMenuPosition, true);
          }
        };
      }, [menuOpen, wide]);

      const status = getLauncherStatus(view, sessionUi, activation);

      const handleMainClick = (e) => {
        e.stopPropagation();
        if (!sessionUi.known || sessionUi.verifying || (sessionUi.expiredRenewable && view?.canSignIn !== true)) {
          void sessionStream.revalidate();
          return;
        }
        if (!isSignedIn) {
          if (signingInRef.current) return;
          if (startDesktopLogin(view)) return;
          signingInRef.current = true;
          const popup = openLoginWindow();
          postJson('/api/forge-iam/sign-in', { timeoutMs: SIGN_IN_TIMEOUT_MS })
            .then((result) => {
              if (!result.ok) {
                try { popup?.close(); } catch { }
                return;
              }
              if (result.body?.view) setView(result.body.view);
              const authorizationUrl = result.body?.authorizationUrl ?? null;
              navigateLoginWindow(popup, authorizationUrl);
            })
            .catch(() => {
              try { popup?.close(); } catch { }
            })
            .finally(() => {
              signingInRef.current = false;
            });
          return;
        }
        setMenuOpen((current) => !current);
        setConfirmSignOut(false);
      };

      const onCopyDiagnostics = async (e) => {
        e?.stopPropagation();
        const payload = diagnosticSnapshot({ phase: 'ready', view });
        try {
          await navigator.clipboard.writeText(JSON.stringify(payload, null, 2));
          showNotice('脱敏诊断信息已复制', 2500);
        } catch {
          showNotice('复制失败', 2000);
        }
      };

      const onSignOut = async (e) => {
        e?.stopPropagation();
        if (!confirmSignOut) {
          setConfirmSignOut(true);
          return;
        }
        setSigningOut(true);
        try {
          const result = await postJson('/api/forge-iam/sign-out');
          if (result.ok) {
            setView(result.body?.view ?? null);
            setMenuOpen(false);
            setConfirmSignOut(false);
            // The catalogue cache is per person; a launcher sign-out is the
            // shortcut people use, so it must clear it exactly like the panel's.
            purgeModelCache();
          } else {
            setConfirmSignOut(false);
            showNotice(resultNotice(result), 3000);
          }
        } catch {
          setConfirmSignOut(false);
          showNotice('暂时无法连接服务，请稍后重试。', 3000);
        }
        finally {
          setSigningOut(false);
        }
      };

      const rootClassName = `fiam-launcher-root forge-iam-ui${wide ? '' : ' fiam-launcher-rail'}`;
      const principalName = identityPrimaryName(view);
      const accountKey = avatarAccountKey(view);
      const avatarSpec = resolveUserAvatarSpec(view, isSignedIn ? avatarMap[accountKey] : null);
      const persistAvatarChoice = (choice) => {
        setAvatarError('');
        const next = { ...avatarMapRef.current };
        if (choice === null) delete next[accountKey];
        else next[accountKey] = choice;
        if (!clientStore.avatar.write(next)) {
          const msg = '本地存储空间不足，头像保存失败';
          setAvatarError(msg);
          showNotice(msg, 3000);
          return false;
        }
        avatarMapRef.current = next;
        setAvatarMap(next);
        const noticeText = choice === null
          ? '已恢复默认头像'
          : (typeof choice === 'string' && choice.startsWith(CUSTOM_AVATAR_PREFIX) ? '已设为自定义头像' : '头像已更新');
        showNotice(noticeText, 1800);
        return true;
      };
      const onSelectAvatar = (choice) => {
        if (avatarUploadingRef.current) return false;
        return persistAvatarChoice(choice);
      };
      const onRandomAvatar = () => {
        onSelectAvatar(generateRandomAvatarChoice(avatarSpec.choice));
      };
      const onUploadAvatarFile = async (file) => {
        if (avatarUploadingRef.current) return;
        avatarUploadingRef.current = true;
        setAvatarError('');
        setAvatarUploading(true);
        try {
          const choice = await readAvatarImageFile(file);
          persistAvatarChoice(choice);
        } catch (err) {
          const msg = err instanceof Error && err.message ? err.message : '图片上传失败，请重试';
          setAvatarError(msg);
          showNotice(msg, 3200);
        } finally {
          avatarUploadingRef.current = false;
          setAvatarUploading(false);
        }
      };
      const onTriggerAvatarUpload = () => {
        if (avatarUploadingRef.current) return;
        setAvatarError('');
        avatarFileInputRef.current?.click?.();
      };
      const onAvatarDragOver = (e) => {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        if (avatarUploadingRef.current) return;
        if (!avatarDragging) setAvatarDragging(true);
      };
      const onAvatarDragLeave = (e) => {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        setAvatarDragging(false);
      };
      const onAvatarDrop = (e) => {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        setAvatarDragging(false);
        if (avatarUploadingRef.current) return;
        const file = e?.dataTransfer?.files?.[0] ?? null;
        if (file) void onUploadAvatarFile(file);
      };
      // 收起态的 tooltip 明细与展开态同一道 isSignedIn 门（评审 P2）：过期会话
      // 的身份不进任何文案，避免「未登录」状态提示与旧画像同屏并存。
      const identityDetail = sessionUi.ready ? identityTooltipDetail(view) : '';
      // 收起态只有图标：身份明细只能进 tooltip；展开态另有文字，不重复塞进 title。
      const launcherTooltip = wide || !identityDetail
        ? status.tooltip
        : `${status.tooltip} · ${identityDetail}`;

      return h('div', {
        ref: rootRef,
        className: rootClassName,
        'data-menu-open': menuOpen ? 'true' : undefined,
      },
        interactionStyle(),
        h('button', {
          ref: mainBtnRef,
          type: 'button',
          className: 'fiam-launcher-btn',
          title: launcherTooltip,
          'aria-label': launcherTooltip,
          'aria-haspopup': isSignedIn ? 'dialog' : undefined,
          'aria-expanded': isSignedIn ? menuOpen : undefined,
          onClick: handleMainClick,
        },
          h('div', {
            className: `fiam-launcher-avatar-wrap${isSignedIn ? ' fiam-launcher-account-avatar' : ''}`,
            'aria-hidden': 'true',
          },
            h(UserMosaicAvatar, { spec: avatarSpec, size: wide ? 32 : 34, grayscale: !isSignedIn }),
            h('span', { className: `fiam-launcher-dot ${status.dotClass}` }),
          ),
          wide ? h('div', { className: 'fiam-launcher-details' },
            h('span', { className: 'fiam-launcher-title', title: isSignedIn ? principalName : undefined },
              isSignedIn ? principalName : '企业账号'),
            // 副标题只显示登录状态（issue #1112）：工号·部门摘要与明细区重复，不再展示。
            h('span', { className: 'fiam-launcher-subtitle' }, status.label),
          ) : null,
        ),
        wide ? h('span', { className: 'fiam-launcher-sep', 'aria-hidden': 'true' }) : null,
        wide ? h('button', {
          type: 'button',
          className: 'fiam-launcher-gear',
          title: '设置',
          'aria-label': '设置',
          'aria-keyshortcuts': settingsShortcut?.aria,
          'aria-haspopup': 'dialog',
          'aria-expanded': settingsOpen,
          onClick: (e) => {
            e.stopPropagation();
            if (openSettings) openSettings();
          },
        },
          h(GearIcon, { size: 16 }),
        ) : null,
        (() => {
          if (!menuOpen || !isSignedIn) return null;
          const menuEl = h(IamLauncherMenu, {
            view,
            menuRef,
            menuStyle,
            onCopyDiagnostics,
            onSignOut,
            confirmSignOut,
            signingOut,
            notice,
            openSettings,
            avatarSpec,
            avatarPickerOpen,
            avatarError,
            avatarUploading,
            avatarDragging,
            avatarFileInputRef,
            onToggleAvatarPicker: () => { setAvatarError(''); setAvatarDragging(false); setAvatarPickerOpen((open) => !open); },
            onSelectAvatar,
            onRandomAvatar,
            onUploadAvatarFile,
            onTriggerAvatarUpload,
            onAvatarDragOver,
            onAvatarDragLeave,
            onAvatarDrop,
            onClose: () => { setMenuOpen(false); setAvatarPickerOpen(false); setAvatarError(''); setAvatarDragging(false); },
          });
          if (typeof document !== 'undefined' && document.body) {
            let portal = null;
            try { portal = require('react-dom')?.createPortal ?? null; } catch { }
            if (typeof portal !== 'function' && typeof globalThis !== 'undefined') {
              portal = globalThis.ReactDOM?.createPortal ?? null;
            }
            if (typeof portal === 'function') return portal(menuEl, document.body);
          }
          return menuEl;
        })(),
      );
    }

    // §16 未登录横幅与引导（16.1 横幅 / 16.2 步骤 / 16.3 流程）
    function BrowserCompatibilityNotice() {
      const [dismissed, setDismissed] = React.useState(false);
      if (dismissed || typeof window.AbortSignal?.any === 'function') return null;
      return h('div', {
        role: 'status',
        style: {
          position: 'fixed', top: 56, right: 16, zIndex: 1100, pointerEvents: 'auto',
          width: 'min(400px, calc(100vw - 32px))', boxSizing: 'border-box', padding: '16px',
          borderRadius: 'var(--dsw-radius-lg)', border: '1px solid var(--dsw-alias-border-l2)',
          background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
          boxShadow: 'var(--dsw-elevation-panel)', font: 'var(--dsw-font-s-14)',
        },
      },
        h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: 12 } },
          h('svg', { width: 20, height: 20, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true',
            style: { flex: '0 0 20px', color: 'var(--dsw-alias-state-warn-primary)' } },
            h('circle', { cx: 12, cy: 12, r: 9, stroke: 'currentColor', strokeWidth: 1.8 }),
            h('path', { d: 'M12 7.5v5.5m0 3.5h.01', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' }),
          ),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontWeight: 600, lineHeight: '20px' } }, '浏览器兼容提示'),
            h('div', { style: { marginTop: 6, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)' } },
              '当前浏览器可能无法打开工作区。请使用新版 Chrome 或 Chromium。'),
          ),
          h('button', { type: 'button', onClick: () => setDismissed(true), style: {
            flex: '0 0 auto', border: 0, padding: '2px 4px', background: 'transparent',
            color: 'var(--dsw-alias-label-secondary)', font: 'inherit', cursor: 'pointer',
          } }, '关闭'),
        ),
      );
    }

    function SignedOutBanner() {
      const [state, setState] = React.useState({ notice: null, view: null, ...EMPTY_LOGIN_LINK });
      const signingInRef = React.useRef(false);
      const viewRevision = React.useRef(0);
      const latestView = React.useRef(null);

      const SESSION_LABEL = {
        unconfigured: '企业登录尚未设置',
        expired: '登录已过期，请重新登录',
        expiredUnrenewable: '长时间未使用，会话已过期，请重新登录',
        unreachable: '暂时无法连接登录服务，现有授权保留至到期',
        error: '登录需要处理',
        authenticating: '等待登录完成',
      };

      React.useEffect(() => {
        let live = true;
        const revision = viewRevision.current;
        fetchView()
          .then((view) => {
            if (!live || viewRevision.current !== revision) return;
            latestView.current = view;
            noteSessionView(view);
            setState((current) => ({ ...current, view }));
          })
          .catch(() => {
            if (live && viewRevision.current === revision) setState((current) => ({ ...current, notice: '无法读取登录状态，正在重试。' }));
          });
        return () => { live = false; };
      }, []);

      // Observe for as long as the banner is mounted: display is derived from
      // the view, so keying the poll on `visible` would stop observing as soon
      // as a session becomes ready and never notice a later sign-out.
      const noteSessionView = useSessionPoll(true, (view) => {
        latestView.current = view;
        setState((current) => ({
          ...current,
          view,
          ...(deriveSessionUi(view).authenticating ? {} : {
            ...EMPTY_LOGIN_LINK,
            ...(deriveSessionUi(current.view).authenticating
              ? { notice: deriveSessionUi(view).failed ? errorNotice(view.error ?? 'IAM_REQUEST_FAILED') : null }
              : current.view ? {} : { notice: null }),
          }),
        }));
      }, undefined, viewRevision);

      const login = async () => {
        if (signingInRef.current) return;
        if (startDesktopLogin(state.view)) return;
        signingInRef.current = true;
        const revision = viewRevision.current;
        const popup = openLoginWindow();
        try {
          const result = await postJson('/api/forge-iam/sign-in', { timeoutMs: SIGN_IN_TIMEOUT_MS });
          if (!result.ok) {
            try { popup?.close(); } catch { /* already closed */ }
            setState((current) => ({ ...current, notice: resultNotice(result) }));
            return;
          }
          const view = result.body?.view;
          if (viewRevision.current !== revision && loginResponseSuperseded(view, latestView.current)) {
            try { popup?.close(); } catch { /* already closed */ }
            return;
          }
          latestView.current = view;
          const authorizationUrl = result.body?.authorizationUrl ?? null;
          navigateLoginWindow(popup, authorizationUrl);
          setState((current) => ({
            ...current,
            view,
            authorizationUrl,
            showManualLoginLink: false,
            notice: deriveSessionUi(view).authenticating
              ? (popup ? '浏览器已打开，等待登录完成。' : '若未自动弹出浏览器，可点击“打开登录页”或“复制链接”到 Edge 等浏览器打开。')
              : null,
          }));
        } catch {
          try { popup?.close(); } catch { /* already closed */ }
          setState((current) => ({ ...current, notice: '暂时无法连接服务，请稍后重试。' }));
        } finally {
          signingInRef.current = false;
        }
      };

      const copyLoginLink = makeCopyLoginLink({
        getUrl: () => state.authorizationUrl,
        setState,
      });

      const cancelLogin = async () => {
        try {
          const result = await postJson('/api/forge-iam/cancel');
          if (!result.ok) {
            setState((current) => ({ ...current, notice: resultNotice(result) }));
            return;
          }
          const view = result.body?.view ?? null;
          latestView.current = view;
          noteSessionView(view);
          setState((current) => ({ ...current, view, ...EMPTY_LOGIN_LINK, notice: null }));
        } catch {
          setState((current) => ({ ...current, notice: '暂时无法连接服务，请稍后重试。' }));
        }
      };

      const sessionUi = presentSession(state.view);
      const writeState = useCredentialWriteState();
      const activation = useActivationNotice(state.view, sessionUi, writeState);
      if ((!state.view && !state.notice) || (sessionUi.ready && !activation?.banner)) return null;
      const dotColor = activation || sessionUi.verifying || sessionUi.expiredRenewable
        ? 'var(--dsw-alias-state-warn-primary)'
        : sessionUi.authenticating
          ? 'var(--dsw-alias-state-business-primary)'
          : (sessionUi.expired || sessionUi.failed)
            ? 'var(--dsw-alias-state-error-primary)'
            : 'var(--dsw-alias-label-tertiary)';
      const message = activation?.banner ?? (sessionUi.verifying ? SESSION_VERIFYING_NOTICE
        : sessionUi.storageRecovering ? STORAGE_RECOVERY_NOTICE
          : sessionUi.expiredRenewable ? SESSION_RENEWING_NOTICE
            : sessionUi.expiredUnrenewable ? SESSION_LABEL.expiredUnrenewable
              : sessionUi.signedOut ? '尚未登录企业账号'
                : (SESSION_LABEL[sessionUi.state] ?? state.notice ?? '企业账号状态待确认'));
      return h('div', {
        className: 'fiam-banner forge-iam-ui',
      },
        interactionStyle(),
        h('span', { role: 'status', style: { display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 500 } },
          h('span', {
            className: 'fiam-badge-dot',
            style: {
              background: dotColor,
              ...(sessionUi.authenticating ? { animation: 'fiam-pulse 1.4s ease-in-out infinite' } : {}),
            },
          }),
          message,
        ),
        activation?.banner && onboardingOpeners.size > 0
          ? h('button', {
            type: 'button',
            className: 'forge-iam-primary',
            style: { ...primaryButton, minHeight: 26, height: 26, padding: '0 10px', fontSize: 12 },
            onClick: () => onboardingOpeners.values().next().value?.(),
          }, '继续配置')
          : null,
        !sessionUi.verifying && !sessionUi.ready && state.view?.canSignIn
          ? h('button', { type: 'button', className: 'forge-iam-primary', style: { ...primaryButton, minHeight: 26, height: 26, padding: '0 10px', fontSize: 12 }, onClick: login }, '登录')
          : null,
        sessionUi.authenticating
          ? h('button', { type: 'button', style: { ...secondaryButton, minHeight: 26, height: 26, padding: '0 10px', fontSize: 12 }, onClick: cancelLogin }, '取消')
          : null,
        state.authorizationUrl
          ? h('a', { href: state.authorizationUrl, target: '_blank', rel: 'noreferrer', style: { fontSize: 12, fontWeight: 500 } }, '打开登录页')
          : null,
        state.authorizationUrl
          ? h('button', { type: 'button', style: { ...secondaryButton, minHeight: 26, height: 26, padding: '0 10px', fontSize: 12 }, onClick: copyLoginLink }, '复制链接')
          : null,
        !sessionUi.ready && state.notice && state.notice !== message
          ? h('span', { role: 'status', style: { color: 'var(--dsw-alias-state-warn-primary)', fontSize: 12 } }, state.notice)
          : null,
        renderManualLoginLink(h, state),
      );
    }

    // 模块内集合式向导召回注册：同一页面由 Onboarding 挂载注册、卸载注销，不引入全局或存储污染。
    const onboardingOpeners = new Set();
    const pendingOnboardingModelSelections = new Map();
    const onboardingModelSelectionListeners = new Set();
    function useActivationNotice(view, sessionUi, writeState) {
      const [, updateSelection] = React.useState(0);
      React.useEffect(() => {
        const update = () => updateSelection((revision) => revision + 1);
        onboardingModelSelectionListeners.add(update);
        return () => { onboardingModelSelectionListeners.delete(update); };
      }, []);
      if (!sessionUi.ready) return null;
      const modelPending = deriveGatewayUi(view?.gatewayCredential).configured
        && pendingOnboardingModelSelections.has(onboardingBindingKey(view));
      return deriveActivationNotice(view, writeState, modelPending);
    }
    const ONBOARDING_MODEL_TIMEOUT_MS = 30_000;
    const MODEL_SAVE_START_NOTICE = '暂时无法开始保存模型，请稍后重试。';
    const MODEL_SAVE_PENDING_NOTICE = '模型保存结果尚未确认，请核对保存结果。';
    const EMPTY_ONBOARDING_CREDENTIAL_DRAFT = {
      keyValue: '', keyPrincipal: null, keyTarget: null, baseURL: undefined, deviceLabel: '', showKey: false,
    };
    const ONBOARDING_CREDENTIAL_CONTEXT_CHANGED = '企业账号或凭证状态已变化。请核对当前账号并重新录入个人访问凭证。';
    const ONBOARDING_CREDENTIAL_RECOVERY = new Map([
      ['IAM_GATEWAY_URL_INVALID', { showAdvanced: true }],
      ['IAM_GATEWAY_URL_MISMATCH', {
        showAdvanced: true,
        presetNotice: '企业网关地址已变化，本次未保存。请核对网关地址并重新录入个人访问凭证。',
      }],
      ['IAM_GATEWAY_BINDING_INCOMPLETE', { showAdvanced: true }],
      ['IAM_GATEWAY_CHANGED', { resetDraft: true }],
    ]);
    const ONBOARDING_ADDRESS_POLICY_CHANGED = {
      keyValue: '', keyPrincipal: null, keyTarget: null, baseURL: undefined, showKey: false, showAdvanced: true,
      notice: '网关地址配置已变化。请核对网关地址并重新录入个人访问凭证。',
    };
    const FIRST_WIN_PROMPTS = Object.freeze([
      { id: 'notice', tag: '写通知', text: '把这句话改成一则简短的工作通知：明天下午三点开项目例会，请带上本周进展。' },
      { id: 'action-items', tag: '整理待办', text: '从这段记录提取待办、负责人和期限：小李周三前汇总测试结果，小王周五前更新发布清单。' },
    ]);

    function onboardingPresetBaseURL(view) {
      return String(view?.gatewayCredential?.baseURL ?? view?.modelAccess?.baseURL ?? '').trim();
    }

    function onboardingCredentialPrincipal(view) {
      return typeof view?.principal === 'string' && view.principal ? view.principal : null;
    }

    function advanceOnboardingAfterCredential(current, view, writeState) {
      if (!current.open || current.step !== 1 || current.saving || current.closing || writeState !== 'idle'
        || !onboardingCredentialPrincipal(view) || !presentSession(view).ready
        || !deriveGatewayUi(view?.gatewayCredential).configured) return current;
      return {
        ...current, view, ...EMPTY_ONBOARDING_CREDENTIAL_DRAFT, ...EMPTY_LOGIN_LINK,
        step: 2, showAdvanced: false, notice: null,
      };
    }

    function onboardingCredentialAddress(state, view) {
      const preset = onboardingPresetBaseURL(view);
      return (deriveGatewayUi(view?.gatewayCredential).addressAuthoritative ? preset : state.baseURL ?? preset).trim();
    }

    function onboardingCredentialAddressChanged(state, view) {
      const next = deriveGatewayUi(view?.gatewayCredential);
      if (!presentSession(view).ready || next.unknown) return false;
      const previous = deriveGatewayUi(state.view?.gatewayCredential);
      // The draft retains its address and policy through transient views.
      const wasAuthoritative = state.keyTarget?.authoritative ?? previous.addressAuthoritative;
      return wasAuthoritative !== next.addressAuthoritative
        || (state.keyTarget !== null && state.keyTarget.baseURL !== onboardingCredentialAddress(state, view));
    }

    function sameOnboardingLogin(first, second) {
      return first?.principal === second?.principal
        && first?.sessionBinding === second?.sessionBinding;
    }

    function sameOnboardingBinding(first, second) {
      return sameOnboardingLogin(first, second)
        && first?.gatewayCredential?.baseURL === second?.gatewayCredential?.baseURL
        && first?.gatewayCredential?.generation === second?.gatewayCredential?.generation;
    }

    function onboardingBindingKey(view) {
      return JSON.stringify([view.principal, view.sessionBinding, view.gatewayCredential.baseURL, view.gatewayCredential.generation]);
    }

    function expectedOnboardingModelBinding(view) {
      const principal = onboardingCredentialPrincipal(view);
      const { baseURL, generation = null } = view?.gatewayCredential ?? {};
      const sessionBinding = view?.sessionBinding;
      if (!principal || typeof sessionBinding !== 'string' || !sessionBinding
        || typeof baseURL !== 'string' || !baseURL.trim()
        || (generation !== null && (typeof generation !== 'string' || !generation.trim()))) return null;
      return { principal, baseURL, generation, sessionBinding };
    }

    async function withOnboardingModelDeadline(request) {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let timer;
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => { resolve(null); controller?.abort(); }, ONBOARDING_MODEL_TIMEOUT_MS);
      });
      try { return await Promise.race([request(controller?.signal), deadline]); }
      finally { clearTimeout(timer); }
    }

    function onboardingAutoStart(view, marker = null) {
      const sessionUi = presentSession(view);
      if (!sessionUi.known || sessionUi.verifying || sessionUi.authenticating || sessionUi.expiredRenewable
        || sessionUi.unreachable || sessionUi.signOutPending) return { open: false, step: 0, waiting: true };
      // 前两步（IAM 登录、网关 Key）为强制必选项，不受历史跳过标记屏蔽。
      if (sessionUi.signedOut || sessionUi.expiredUnrenewable || sessionUi.failed) return { open: true, step: 0 };
      if (sessionUi.ready) {
        const gatewayUi = deriveGatewayUi(view.gatewayCredential, 'unconfigured');
        if (gatewayUi.unknown) return { open: false, step: 1, waiting: true };
        if (gatewayUi.unconfigured || gatewayUi.rebindRequired || gatewayUi.ownerMismatch || gatewayUi.invalid) return { open: true, step: 1 };
        if (gatewayUi.configured && deriveModelUi(view).loading) return { open: false, step: 2, waiting: true };
        if (gatewayUi.configured && !confirmedPreferredModelId(view)) {
          if (marker === 'done' || marker === 'skipped') return { open: false, step: 0 };
          return { open: true, step: 2 };
        }
      }
      return { open: false, step: 0 };
    }

    function pickAutoOnboardingModelId(modelUi) {
      if (!onboardingModelCatalogueReady(modelUi)) return null;
      const streamable = modelUi.models
        .filter((item) => typeof item?.id === 'string' && item.id && item.streaming !== false)
        .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true, sensitivity: 'base' }));
      if (streamable.length === 0) return null;
      const enabledFirst = streamable.find((item) => item.enabled === true);
      return (enabledFirst ?? streamable[0]).id;
    }

    // §16.2 引导步骤详情
    function renderOnboardingStepDetail(ctx) {
      const { h, state, setState, onSelectDefaultModel, onRefreshModels, onCheckModelSelection, onCopyPrompt, onCopyTroubleshoot, onClaimCredential } = ctx;
      if (state.step === 0) {
        return h('div', { style: { marginTop: 14, display: 'flex', flexDirection: 'column', gap: 10 } },
          h('div', { className: 'fiam-onboarding-preview' },
            h('div', { className: 'fiam-onboarding-preview-row' },
              h('span', { className: 'fiam-onboarding-preview-num' }, '1'),
              h('span', null, '登录企业账号（必选）'),
            ),
            h('div', { className: 'fiam-onboarding-preview-row' },
              h('span', { className: 'fiam-onboarding-preview-num' }, '2'),
              h('span', null, '启用 AI 服务（配置网关凭证，必选）'),
            ),
            h('div', { className: 'fiam-onboarding-preview-row' },
              h('span', { className: 'fiam-onboarding-preview-num' }, '3'),
              h('span', null, '自动就绪首选企业模型并开启首日任务'),
            ),
          ),
          h('div', { className: 'fiam-callout', style: { marginTop: 0 } },
            h('svg', { className: 'fiam-callout-icon', viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 },
              h('path', { d: 'M8 1.5s5 2 5 5.8c0 3.8-2.9 6.3-5 7.7-2.1-1.4-5-3.9-5-7.7 0-3.8 5-5.8 5-5.8Z' }),
              h('path', { d: 'm6 8.2 1.5 1.5 3-3' })
            ),
            h('span', null, '企业 IAM 验证你的身份。小原 Work 使用授权结果建立会话。'),
          ),
          deriveSessionUi(state.view).authenticating
            ? h('div', { className: 'fiam-auth-progress', role: 'status', 'aria-live': 'polite' },
              h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 8 } },
                h('div', { className: 'fiam-spinner', style: { width: 16, height: 16 } }),
                h('span', null, '正在等待企业身份授权…'),
              )
            )
            : null,
        );
      }
      if (state.step === 2) {
        const gatewayUi = deriveGatewayUi(credentialWrite.state === 'unknown' ? null : state.view?.gatewayCredential);
        const sessionReady = presentSession(state.view).ready;
        const modelUi = deriveModelUi(state.view);
        const gwState = gatewayUi.state;
        const sortedModels = modelUi.models.filter((item) => typeof item?.id === 'string' && item.id)
          .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true, sensitivity: 'base' }));
        const preferredId = state.modelPersisted ? confirmedPreferredModelId(state.view) : null;
        const canSetupModel = gatewayUi.configured && sessionReady;
        const catalogueReady = onboardingModelCatalogueReady(modelUi);
        const interactiveModels = canSetupModel && catalogueReady && sortedModels.length > 0;
        const hasStreamableModel = sortedModels.some((item) => item.streaming !== false);
        return h('div', { style: { marginTop: 14, display: 'flex', flexDirection: 'column', gap: 12 } },
          h('div', { className: 'fiam-onboarding-summary' },
            h('div', { className: 'fiam-onboarding-summary-row' },
              h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, '企业身份认证'),
              h('span', { className: `fiam-badge fiam-badge-${sessionReady ? 'success' : 'warn'}` },
                sessionReady ? identityPrimaryName(state.view, '已认证') : '待登录'
              ),
            ),
            h('div', { className: 'fiam-onboarding-summary-row' },
              h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, 'AI 服务'),
              h('span', { className: `fiam-badge fiam-badge-${gatewayUi.configured ? 'success' : 'warn'}` },
                gatewayLabel(gwState, '待核实')
              ),
            ),
          ),
          canSetupModel && (modelUi.loading || state.modelAction === 'refresh' || state.modelAction === 'select' || state.modelAction === 'auto-select')
            ? h('div', { className: 'fiam-auth-progress', role: 'status', 'aria-live': 'polite' },
              h('div', { style: { display: 'inline-flex', alignItems: 'center', gap: 8 } },
                h('div', { className: 'fiam-spinner', style: { width: 16, height: 16 } }),
                h('span', null,
                  state.modelAction === 'auto-select' ? '正在为你自动配置首选企业模型…'
                    : state.modelAction === 'select' ? '正在保存首选企业模型…'
                      : '正在同步企业模型目录…'),
              )
            )
            : null,
          canSetupModel && modelUi.error
            ? h('div', { role: 'status', className: 'fiam-notice fiam-notice-warn' }, catalogueErrorNotice(modelUi.error))
            : null,
          canSetupModel && catalogueReady && !hasStreamableModel
            ? h('p', { role: 'status', style: muted }, '暂无可选的流式企业模型，请刷新模型目录。')
            : null,
          interactiveModels
            ? h('div', null,
              h('div', { style: { fontSize: 13, fontWeight: 600, marginBottom: 8 } },
                preferredId ? '首选企业模型' : state.modelSelectionPending ? '请先核对首选企业模型的保存结果。'
                  : (state.modelPersisted && !state.view?.modelAccess?.selectionError
                    ? '请选择一个首选企业模型。' : '请重新选择并保存首选企业模型。')),
              h('div', { className: 'fiam-onboarding-model-list', role: 'radiogroup', 'aria-label': '首选企业模型' },
                ...sortedModels.map((item) => {
                  const selected = item.id === preferredId;
                  const nonStreamable = item.streaming === false;
                  return h('button', {
                    key: item.id, type: 'button', role: 'radio', 'aria-checked': selected,
                    className: `fiam-onboarding-model-card${selected ? ' is-default' : ''}`,
                    disabled: state.closing || Boolean(state.modelAction) || state.modelSelectionPending || nonStreamable,
                    onClick: () => { if (!selected && !nonStreamable) return onSelectDefaultModel(item.id); },
                  },
                    h('span', { style: { fontWeight: selected ? 600 : 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.name || item.id),
                    selected
                      ? h('span', { className: 'fiam-badge fiam-badge-success' }, '已设为首选')
                      : h('span', { style: muted }, nonStreamable ? '不支持流式' : '设为首选'),
                  );
                }),
              ),
            )
            : null,
          canSetupModel && (!preferredId || state.modelNotice)
            ? h('button', {
              type: 'button', style: secondaryButton, disabled: state.closing || Boolean(state.modelAction), onClick: onRefreshModels,
            }, '刷新模型目录')
            : null,
          canSetupModel && state.modelSelectionPending
            ? h('button', {
              type: 'button', style: secondaryButton, disabled: state.closing || Boolean(state.modelAction), onClick: onCheckModelSelection,
            }, state.modelAction === 'check' ? '正在核对…' : '核对保存结果')
            : null,
          state.modelNotice
            ? h('div', { role: 'status', 'aria-live': 'polite', className: 'fiam-notice fiam-notice-warn' }, state.modelNotice)
            : null,
          sessionReady && gatewayUi.configured
            ? h('div', null,
              h('div', { style: { fontSize: 12, fontWeight: 600, marginBottom: 6, color: 'var(--dsw-alias-label-secondary)' } }, '首日任务示例（点击复制）'),
              h('div', { className: 'fiam-onboarding-prompts' },
                ...FIRST_WIN_PROMPTS.map((item) => h('button', {
                  key: item.id,
                  type: 'button',
                  className: 'fiam-onboarding-prompt-card',
                  onClick: () => onCopyPrompt?.(item),
                },
                  h('span', null,
                    h('strong', { style: { marginRight: 6, color: 'var(--dsw-alias-state-business-primary)' } }, `${item.tag}：`),
                    item.text,
                  ),
                  h('span', { style: { ...muted, flexShrink: 0 } }, state.copiedPromptId === item.id ? '已复制' : '复制'),
                ))
              ),
              state.promptCopyNotice
                ? h('div', { role: 'status', 'aria-live': 'polite', style: { ...muted, marginTop: 6 } }, state.promptCopyNotice)
                : null,
            )
            : null,
        );
      }
      if (state.step === 1) {
        const gatewayUi = deriveGatewayUi(state.view?.gatewayCredential);
        const presetBaseURL = onboardingPresetBaseURL(state.view);
        const keyPrincipal = onboardingCredentialPrincipal(state.view);
        const inputDisabled = state.closing || state.saving || !keyPrincipal || gatewayUi.unknown
          || gatewayUi.configured || credentialWrite.state !== 'idle';
        return h('div', { style: { marginTop: 16, display: 'flex', flexDirection: 'column', gap: 12 } },
          keyPrincipal ? h('div', { style: muted }, '当前企业账号 ', h('strong', null, keyPrincipal)) : null,
          gatewayUi.unknown
            ? h('div', { role: 'status', 'aria-live': 'polite', style: muted }, '正在核对当前账号的凭证状态。')
            : null,
          // Why the stored value cannot simply be entered again: the console
          // link below is where its replacement comes from (issue #910).
          gatewayUi.rebindRequired
            ? h('div', { role: 'status', className: 'fiam-notice fiam-notice-warn' }, rebindNotice(gatewayUi.rebindReason))
            : null,
          !gatewayUi.configured && state.view?.gatewayClaim?.enabled
            ? renderGatewayClaimBanner(h, {
              claim: state.view.gatewayClaim,
              busy: Boolean(state.claiming),
              disabled: state.closing || state.saving || Boolean(state.claiming) || !keyPrincipal || gatewayUi.unknown || credentialWrite.state !== 'idle',
              onClaim: onClaimCredential,
            })
            : null,
          (state.view?.gatewayConsoleUrl || state.view?.gatewayCredentialGuideUrl)
            ? (() => {
              const hasConsole = Boolean(state.view?.gatewayConsoleUrl);
              const hasGuide = Boolean(state.view?.gatewayCredentialGuideUrl);
              const stacked = hasGuide;
              return h('div', { className: stacked ? 'fiam-onboarding-console-card fiam-onboarding-console-card-stacked' : 'fiam-onboarding-console-card' },
                h('div', { className: 'fiam-onboarding-console-header' },
                  h('span', { className: 'fiam-onboarding-console-icon' }, renderKeyIcon(14)),
                  h('div', { className: 'fiam-onboarding-console-text' },
                    h('span', { className: 'fiam-onboarding-console-title' }, gatewayUi.rebindRequired ? '需要重新创建个人访问凭证' : '还没有个人访问凭证？'),
                    h('span', { style: muted },
                      hasConsole
                        ? '前往企业 AI 网关创建个人 Key（建议开启隐私保护并设置 90 天有效期），再粘贴到下方。'
                        : '可先查看创建凭证教程，按指引前往企业 AI 网关创建个人 Key（建议开启隐私保护并设置 90 天有效期），再粘贴到下方；如仍未获取控制台地址，请联系管理员。'),
                  ),
                ),
                h('div', { className: stacked ? 'fiam-onboarding-console-actions-dual' : 'fiam-onboarding-console-actions' },
                  hasConsole
                    ? h('a', {
                      className: 'fiam-onboarding-console-link',
                      href: state.view.gatewayConsoleUrl,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                    }, renderKeyIcon(13), '前往企业 AI 网关创建凭证 ↗')
                    : null,
                  hasGuide
                    ? h('a', {
                      className: hasConsole ? 'fiam-onboarding-guide-link' : 'fiam-onboarding-console-link',
                      href: state.view.gatewayCredentialGuideUrl,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                    }, renderGuideIcon(13), '查看创建凭证教程 ↗')
                    : null,
                  !hasConsole
                    ? h('button', {
                      type: 'button',
                      className: 'fiam-onboarding-guide-link',
                      style: { font: 'inherit', fontSize: 12, fontWeight: 500 },
                      onClick: onCopyTroubleshoot,
                    }, state.copiedTroubleshoot ? '已复制排查信息' : '复制排查信息')
                    : null,
                ),
                !hasConsole && state.troubleshootNotice
                  ? h('div', { role: 'status', style: muted }, state.troubleshootNotice)
                  : null,
              );
            })()
            : h('div', { className: 'fiam-callout', style: { marginTop: 0 } },
              h('svg', { className: 'fiam-callout-icon', viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.6 },
                h('circle', { cx: 8, cy: 8, r: 6 }),
                h('path', { d: 'M8 7v4m0-6h.01' }),
              ),
              h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6, flex: '1 1 auto' } },
                h('span', null, '请前往企业 AI 网关控制台创建个人访问凭证（建议开启隐私保护并设置 90 天有效期）后粘贴到下方；如未获取控制台地址，请联系管理员。'),
                h('div', { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                  h('button', {
                    type: 'button',
                    style: { ...secondaryButton, minHeight: 26, height: 26, padding: '0 10px', fontSize: 12 },
                    onClick: onCopyTroubleshoot,
                  }, state.copiedTroubleshoot ? '已复制排查信息' : '复制排查信息'),
                  state.troubleshootNotice
                    ? h('span', { role: 'status', style: muted }, state.troubleshootNotice)
                    : null,
                ),
              ),
            ),
          h('label', { style: fieldLabel },
            h('span', { style: { fontWeight: 500 } }, '个人访问凭证'),
            h('div', { className: 'fiam-onboarding-key-wrap' },
              h('input', {
                type: state.showKey ? 'text' : 'password',
                value: state.keyValue,
                placeholder: '粘贴用于启用 AI 服务的个人访问凭证',
                'aria-label': '个人访问凭证',
                'data-fiam-credential-key': '',
                autoComplete: 'off',
                spellCheck: false,
                disabled: inputDisabled,
                onChange: (event) => {
                  const keyValue = event.target.value;
                  const hasKey = Boolean(keyValue.trim());
                  setState((current) => current.step !== 1 || !keyPrincipal || !sameOnboardingLogin(current.view, state.view) ? current : {
                    ...current, keyValue,
                    keyPrincipal: hasKey ? keyPrincipal : null,
                    keyTarget: hasKey ? current.keyTarget ?? {
                      baseURL: onboardingCredentialAddress(current, state.view),
                      authoritative: gatewayUi.addressAuthoritative,
                    } : null,
                  });
                },
                style: inputStyle,
              }),
              h('button', {
                type: 'button',
                style: { ...secondaryButton, padding: '0 10px', flexShrink: 0 },
                'aria-label': state.showKey ? '隐藏个人访问凭证' : '显示个人访问凭证',
                disabled: inputDisabled,
                onClick: () => setState((current) => ({ ...current, showKey: !current.showKey })),
              }, state.showKey ? '隐藏' : '显示'),
            ),
          ),
          h('details', {
            className: 'fiam-details',
            open: Boolean(state.showAdvanced),
            onToggle: (event) => {
              const isOpen = Boolean(event?.currentTarget?.open ?? event?.target?.open);
              setState((current) => (current.showAdvanced === isOpen ? current : { ...current, showAdvanced: isOpen }));
            },
          },
            h('summary', null, '高级设置（网关地址与设备标签）'),
            h('div', { style: { marginTop: 10, display: 'flex', flexDirection: 'column', gap: 10 } },
              gatewayUi.addressAuthoritative
                ? h('div', { style: fieldLabel },
                  h('span', { style: { fontWeight: 500 } }, '网关地址'),
                  h('span', { style: { ...muted, fontFamily: 'monospace' } }, presetBaseURL || '—'),
                  h('span', { style: muted }, '由企业配置统一下发，此处不可修改。'),
                )
                : h('label', { style: fieldLabel },
                  h('span', { style: { fontWeight: 500 } }, '网关地址'),
                  h('input', {
                    type: 'url', 'aria-label': '网关地址', autoComplete: 'off',
                    value: state.baseURL ?? presetBaseURL,
                    placeholder: 'https://gateway.example', disabled: inputDisabled,
                    onChange: (event) => {
                      const baseURL = event.target.value;
                      setState((current) => !sameOnboardingLogin(current.view, state.view) ? current : {
                        ...current, baseURL,
                        keyTarget: current.keyTarget?.authoritative === false
                          ? { ...current.keyTarget, baseURL: baseURL.trim() } : current.keyTarget,
                      });
                    },
                    style: inputStyle,
                  }),
                  h('span', { style: muted }, '按网关提供的完整地址填写，包括所需的路径。'),
                ),
              h('label', { style: fieldLabel },
                h('span', { style: { fontWeight: 500 } }, '设备标签（可选）'),
                h('input', {
                  type: 'text',
                  value: state.deviceLabel,
                  placeholder: '设备标签（可选，例如 工作站-01）',
                  'aria-label': '设备标签',
                  maxLength: 64,
                  disabled: inputDisabled,
                  onChange: (event) => setState((current) => ({ ...current, deviceLabel: event.target.value })),
                  style: inputStyle,
                }),
              ),
            ),
          ),
        );
      }
      return null;
    }

    // §16.3 引导流程
    function Onboarding() {
      const [state, setState] = React.useState({
        phase: 'loading', view: null, step: 0, notice: null, modelNotice: null, open: false,
        ...EMPTY_ONBOARDING_CREDENTIAL_DRAFT, ...EMPTY_LOGIN_LINK, showAdvanced: false,
        saving: false, closing: false, canceling: false, modelAction: null, modelPersisted: true, modelSelectionPending: false,
        copiedPromptId: null, promptCopyNotice: null, copiedTroubleshoot: false, troubleshootNotice: null,
      });
      const savingRef = React.useRef(false);
      const signingInRef = React.useRef(false);
      const closingRef = React.useRef(false);
      const cancelingRef = React.useRef(false);
      const modelRequestRef = React.useRef(null);
      const modelUnconfirmedRef = React.useRef(false);
      const modelBindingRef = React.useRef(null);
      const autoSelectedBindingRef = React.useRef(null);
      const copyRequestRef = React.useRef(0);
      const openGenerationRef = React.useRef(0);
      const primaryActionRef = React.useRef({ disabled: true, run: () => {} });
      const writeState = useCredentialWriteState();
      const sessionRef = React.useRef({ view: null, epoch: 0 });
      const viewBarrier = React.useRef({ epoch: 0, pending: false });
      const viewRevision = React.useRef(0);
      const initialized = React.useRef(false);
      const live = React.useRef(true);
      React.useEffect(() => {
        live.current = true;
        return () => { live.current = false; sessionRef.current.epoch += 1; };
      }, []);

      function observeOnboardingView(view) {
        const previous = sessionRef.current.view;
        if (deriveSessionUi(previous).ready && (!deriveSessionUi(view).ready
          || !sameOnboardingLogin(previous, view))) sessionRef.current.epoch += 1;
        sessionRef.current.view = view;
        const sessionUi = presentSession(view);
        const gatewayUi = deriveGatewayUi(view?.gatewayCredential);
        const bindingEnded = sessionUi.signedOut || sessionUi.expiredUnrenewable
          || (sessionUi.ready && (!gatewayUi.unknown || previous?.principal !== view?.principal));
        const binding = sessionUi.ready && gatewayUi.configured
          ? onboardingBindingKey(view) : bindingEnded ? null : modelBindingRef.current;
        if (binding === modelBindingRef.current) return;
        modelBindingRef.current = binding;
        // Transient views keep the current binding. A confirmed switch detaches the old UI task,
        // while its pending write remains fenced if that binding is opened again.
        modelRequestRef.current = null;
        const modelSelectionPending = pendingOnboardingModelSelections.has(binding);
        modelUnconfirmedRef.current = modelSelectionPending;
        setState((current) => ({
          ...current, modelAction: null, modelSelectionPending, modelPersisted: !modelSelectionPending,
          modelNotice: modelSelectionPending ? MODEL_SAVE_PENDING_NOTICE : null,
        }));
      }

      const recall = React.useCallback(async () => {
        if (!sessionRef.current.view) await sessionStream.revalidate();
        if (!live.current || closingRef.current || savingRef.current || modelRequestRef.current) return;
        const nextView = sessionRef.current.view;
        const sessionUi = presentSession(nextView);
        if (!sessionUi.ready && !sessionUi.signedOut) return;
        const credentialReady = credentialWrite.state === 'idle' && deriveGatewayUi(nextView?.gatewayCredential).configured;
        const step = sessionUi.ready ? (credentialReady ? 2 : 1) : 0;
        initialized.current = true;
        openGenerationRef.current += 1;
        closingRef.current = false;
        const presetUrl = onboardingPresetBaseURL(nextView);
        const modelSelectionPending = pendingOnboardingModelSelections.has(modelBindingRef.current);
        modelUnconfirmedRef.current = modelSelectionPending;
        setState((current) => ({
          ...current,
          phase: 'ready',
          view: nextView,
          step,
          open: true,
          closing: false,
          saving: false,
          notice: null,
          ...EMPTY_LOGIN_LINK,
          modelNotice: modelSelectionPending ? MODEL_SAVE_PENDING_NOTICE : null,
          modelAction: null,
          modelPersisted: !modelSelectionPending,
          modelSelectionPending,
          ...EMPTY_ONBOARDING_CREDENTIAL_DRAFT,
          copiedPromptId: null,
          promptCopyNotice: null,
          showAdvanced: step === 1 ? !presetUrl : false,
        }));
      }, []);

      React.useEffect(() => {
        onboardingOpeners.add(recall);
        return () => { onboardingOpeners.delete(recall); };
      }, [recall]);

      const close = async (marker) => {
        if (!live.current || savingRef.current || closingRef.current) return;
        closingRef.current = true;
        const gen = openGenerationRef.current;
        setState((current) => ({ ...current, closing: true }));
        sessionRef.current.epoch += 1;
        advanceViewEpoch(viewBarrier);
        try {
          if (marker !== 'done') {
            modelRequestRef.current = null;
            try { await postJson('/api/forge-iam/cancel', { timeoutMs: SIGN_IN_TIMEOUT_MS }); } catch { /* best effort */ }
          }
          if (live.current && openGenerationRef.current === gen && marker) writeMarker(marker);
        } finally {
          closingRef.current = false;
          if (live.current) {
            setState((current) => ({
              ...current,
              closing: false,
              ...(openGenerationRef.current === gen ? { open: false, ...EMPTY_LOGIN_LINK } : {}),
            }));
          }
        }
      };
      const dialogRef = React.useRef(null);

      React.useEffect(() => {
        if (!state.open) return undefined;
        const node = dialogRef.current;
        const focusTarget = state.step === 1
          ? (node?.querySelector?.('[data-fiam-credential-key]:not(:disabled)') ?? node)
          : node;
        focusTarget?.focus?.();
        const onKey = (event) => {
          if (event.key === 'Escape') {
            // 前两步（IAM 登录、网关 Key）强制不可通过 Esc 关闭跳过。
            if (state.step < 2) return;
            event.preventDefault();
            close('skipped');
            return;
          }
          if (event.key === 'Enter') {
            if (event.isComposing || event.keyCode === 229) return;
            if (event.target?.closest?.('textarea, a[href], summary, button, select, [role="button"]')) return;
            const input = event.target?.closest?.('input');
            if (input && !input.hasAttribute('data-fiam-credential-key')) return;
            if (primaryActionRef.current?.disabled) return;
            event.preventDefault();
            primaryActionRef.current.run();
            return;
          }
          if (event.key !== 'Tab' || !node) return;
          const focusable = [...node.querySelectorAll('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
            .filter((element) => !element.disabled);
          if (focusable.length === 0) return;
          const first = focusable[0];
          const last = focusable[focusable.length - 1];
          if (event.shiftKey && (document.activeElement === first || document.activeElement === node)) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
      }, [state.open, state.step, deriveSessionUi(state.view).state]);

      React.useEffect(() => {
        let mounted = true;
        let timer = null;
        const attempt = () => {
          if (initialized.current) return;
          const revision = viewRevision.current;
          fetchView()
            .then((view) => {
              if (!mounted || viewRevision.current !== revision) return;
              noteSessionView(view);
              observeOnboardingView(view);
              const next = onboardingAutoStart(view, readMarker());
              initialized.current = !next.waiting;
              setState((current) => ({
                ...current,
                phase: 'ready',
                view,
                step: next.step,
                showAdvanced: next.step === 1 ? !onboardingPresetBaseURL(view) : false,
                notice: null,
                open: next.open,
                ...EMPTY_LOGIN_LINK,
              }));
            })
            .catch(() => {
              if (!mounted || viewRevision.current !== revision) return;
              // A transient failure at first paint must not silently disable
              // onboarding (and its completion marker) for the whole page load.
              setState((current) => ({ ...current, phase: 'ready' }));
              timer = setTimeout(attempt, 3000);
            });
        };
        attempt();
        return () => { mounted = false; if (timer) clearTimeout(timer); };
      }, []);

      const noteSessionView = useSessionPoll(true, (view) => {
        const hadModelBinding = modelBindingRef.current !== null;
        observeOnboardingView(view);
        const initializing = !initialized.current;
        const initialStart = initializing ? onboardingAutoStart(view, readMarker()) : null;
        initialized.current = !initialStart?.waiting;
        setState((current) => {
          if (initializing) return {
            ...current,
            phase: 'ready',
            view,
            step: initialStart.step,
            showAdvanced: initialStart.step === 1 ? !onboardingPresetBaseURL(view) : false,
            notice: null,
            open: initialStart.open,
            ...EMPTY_LOGIN_LINK,
          };
          const sessionUi = deriveSessionUi(view);
          const gatewayUi = deriveGatewayUi(view?.gatewayCredential);
          if (!current.open) {
            // 运行期签发方变更或凭证强制失效时自动弹回第 2 步，避免用户忽略顶部横幅。
            if (sessionUi.ready && gatewayUi.rebindRequired && !current.closing && !closingRef.current) {
              return {
                ...current,
                view,
                open: true,
                step: 1,
                showAdvanced: !onboardingPresetBaseURL(view),
                notice: null,
                copiedTroubleshoot: false,
                troubleshootNotice: null,
                ...EMPTY_ONBOARDING_CREDENTIAL_DRAFT,
                ...EMPTY_LOGIN_LINK,
              };
            }
            return { ...current, view };
          }
          const advanced = advanceOnboardingAfterCredential(current, view, credentialWrite.state);
          if (advanced !== current) return advanced;
          const editingCredential = current.step === 1;
          const settingUpModel = current.step === 2;
          const changedLogin = current.step > 0 && sessionUi.ready && !sameOnboardingLogin(current.view, view);
          const lostSession = (editingCredential && !sessionUi.ready)
            || (settingUpModel && (sessionUi.signedOut || sessionUi.expiredUnrenewable || sessionUi.failed));
          // 第 2 步已为必选项，第 3 步只要确认网关凭证不再有效，即自动回退第 2 步。
          const lostCredential = settingUpModel && sessionUi.ready
            && (gatewayUi.unconfigured || gatewayUi.rebindRequired || gatewayUi.ownerMismatch || gatewayUi.invalid
              || (hadModelBinding && !gatewayUi.configured && !gatewayUi.unknown));
          const resetCredential = lostSession || changedLogin || lostCredential;
          const newCredentialStep = gatewayUi.configured ? 2 : 1;
          return {
            ...current,
            view,
            ...(sessionUi.authenticating ? {} : EMPTY_LOGIN_LINK),
            ...(sessionUi.ready && (current.step === 0 || changedLogin || lostCredential)
              ? {
                step: newCredentialStep,
                showAdvanced: newCredentialStep === 1 && !onboardingPresetBaseURL(view),
                notice: resetCredential && newCredentialStep === 1 ? ONBOARDING_CREDENTIAL_CONTEXT_CHANGED : null,
              }
              : {}),
            ...(lostSession ? { step: 0, ...EMPTY_LOGIN_LINK, notice: '登录状态已变化，请重新登录企业账号。' } : {}),
            ...(resetCredential ? EMPTY_ONBOARDING_CREDENTIAL_DRAFT : {}),
            ...(editingCredential && !changedLogin && onboardingCredentialAddressChanged(current, view)
              ? ONBOARDING_ADDRESS_POLICY_CHANGED : {}),
            ...(sessionUi.failed ? { notice: errorNotice(view.error ?? 'IAM_REQUEST_FAILED') } : {}),
          };
        });
      }, viewBarrier, viewRevision);

      React.useEffect(() => {
        if (writeState !== 'idle') return;
        // The configured Host view can arrive before a write from Settings settles.
        setState((current) => advanceOnboardingAfterCredential(current, current.view, credentialWrite.state));
      }, [writeState, state.saving]);

      const startLogin = async () => {
        if (signingInRef.current || closingRef.current) return;
        if (startDesktopLogin(sessionRef.current.view)) return;
        signingInRef.current = true;
        const { epoch } = sessionRef.current;
        const revision = viewRevision.current;
        const popup = openLoginWindow();
        try {
          const result = await postJson('/api/forge-iam/sign-in', { timeoutMs: SIGN_IN_TIMEOUT_MS });
          if (!live.current || closingRef.current || sessionRef.current.epoch !== epoch) {
            try { popup?.close(); } catch { /* already closed */ }
            return;
          }
          if (!result.ok) {
            try { popup?.close(); } catch { /* already closed */ }
            setState((current) => ({ ...current, notice: resultNotice(result) }));
            return;
          }
          const view = result.body?.view;
          if (viewRevision.current !== revision && loginResponseSuperseded(view, sessionRef.current.view)) {
            try { popup?.close(); } catch { /* already closed */ }
            return;
          }
          observeOnboardingView(view);
          navigateLoginWindow(popup, result.body?.authorizationUrl);
          const nextStep = deriveSessionUi(view).ready
            ? (deriveGatewayUi(view.gatewayCredential).configured ? 2 : 1)
            : state.step;
          setState((current) => ({
            ...current,
            view,
            step: nextStep,
            ...(nextStep === 1 ? { showAdvanced: !onboardingPresetBaseURL(view) } : {}),
            authorizationUrl: result.body?.authorizationUrl,
            showManualLoginLink: false,
            notice: deriveSessionUi(view).ready
              ? null
              : '若未自动打开浏览器，可点击下方链接或“复制链接”到 Edge 等浏览器访问。',
          }));
        } catch {
          try { popup?.close(); } catch { /* already closed */ }
          if (!closingRef.current) setState((current) => ({ ...current, notice: '暂时无法连接服务，请稍后重试。' }));
        } finally {
          signingInRef.current = false;
        }
      };

      const cancelLogin = async () => {
        if (!live.current || closingRef.current || cancelingRef.current) return;
        cancelingRef.current = true;
        setState((current) => ({ ...current, canceling: true }));
        const { epoch } = sessionRef.current;
        try {
          const result = await postJson('/api/forge-iam/cancel', { timeoutMs: SIGN_IN_TIMEOUT_MS });
          if (!live.current || closingRef.current || sessionRef.current.epoch !== epoch) return;
          if (!result.ok) {
            setState((current) => ({ ...current, notice: resultNotice(result) }));
            return;
          }
          const view = result.body?.view ?? null;
          if (view) {
            observeOnboardingView(view);
            noteSessionView(view);
          }
          setState((current) => ({ ...current, ...(view ? { view } : {}), ...EMPTY_LOGIN_LINK, notice: null }));
        } catch {
          if (live.current && !closingRef.current && sessionRef.current.epoch === epoch) {
            setState((current) => ({ ...current, notice: '暂时无法连接服务，请稍后重试。' }));
          }
        } finally {
          cancelingRef.current = false;
          if (live.current) setState((current) => ({ ...current, canceling: false }));
        }
      };

      const copyLoginLink = makeCopyLoginLink({
        getUrl: () => state.authorizationUrl,
        isBlocked: () => closingRef.current,
        setState,
      });

      const renderedSessionEpoch = sessionRef.current.epoch;
      const saveCredential = async () => {
        if (!live.current || closingRef.current || savingRef.current || credentialWrite.state !== 'idle') return;
        const { epoch, view: currentView } = sessionRef.current;
        const principal = onboardingCredentialPrincipal(state.view);
        if (!principal || !sameOnboardingLogin(state.view, currentView) || !presentSession(currentView).ready || epoch !== renderedSessionEpoch) return;
        const currentGateway = deriveGatewayUi(currentView.gatewayCredential);
        if (currentGateway.unknown || currentGateway.configured) return;
        if (onboardingCredentialAddressChanged(state, currentView)) {
          setState((current) => ({ ...current, ...ONBOARDING_ADDRESS_POLICY_CHANGED }));
          return;
        }
        const value = state.keyValue.trim();
        if (!value) {
          setState((current) => ({ ...current, notice: '请输入个人访问凭证。' }));
          return;
        }
        if (state.keyPrincipal !== principal || state.keyTarget === null || !beginCredentialWrite()) return;
        savingRef.current = true;
        advanceViewEpoch(viewBarrier);
        const viewEpoch = viewBarrier.current.epoch;
        const isCurrent = () => live.current && sessionRef.current.epoch === epoch;
        let saved = false;
        setState((current) => ({ ...current, saving: true, notice: null }));
        try {
          const payload = {
            key: value,
            expectedPrincipal: state.keyPrincipal,
            expectedSessionBinding: currentView.sessionBinding,
            deviceLabel: state.deviceLabel.trim(),
            baseURL: state.keyTarget.baseURL,
          };
          const result = await putCredential(payload);
          let outcome = credentialSaveOutcome(result);
          if (outcome === 'saved' && !sameOnboardingLogin(result.body.view, currentView)) outcome = 'unknown';
          setCredentialWriteState(outcome === 'unknown' ? 'unknown' : 'idle');
          if (!isCurrent()) return;
          if (outcome === 'unknown') {
            setState((current) => ({ ...current, saving: false, keyValue: '', keyPrincipal: null, keyTarget: null, notice: CREDENTIAL_SAVE_UNKNOWN_NOTICE }));
            return;
          }
          if (outcome === 'rejected') {
            const recovery = ONBOARDING_CREDENTIAL_RECOVERY.get(resultCode(result));
            const presetNotice = state.keyTarget.authoritative ? recovery?.presetNotice : undefined;
            if (recovery?.resetDraft) sessionRef.current.epoch += 1;
            setState((current) => ({
              ...current,
              saving: false,
              notice: recovery?.resetDraft ? ONBOARDING_CREDENTIAL_CONTEXT_CHANGED : presetNotice ?? resultNotice(result),
              ...(recovery?.resetDraft ? EMPTY_ONBOARDING_CREDENTIAL_DRAFT : {}),
              ...(presetNotice ? { keyValue: '', keyPrincipal: null, keyTarget: null, showKey: false } : {}),
              ...(recovery?.showAdvanced ? { showAdvanced: true } : {}),
            }));
            return;
          }
          // Do not keep the pasted value in component state once stored.
          const nextView = result.body.view;
          observeOnboardingView(nextView);
          noteSessionView(nextView);
          saved = true;
          const modelSelectionPending = pendingOnboardingModelSelections.has(modelBindingRef.current);
          modelUnconfirmedRef.current = modelSelectionPending;
          setState((current) => ({
            ...current,
            saving: false,
            keyValue: '',
            keyPrincipal: null,
            keyTarget: null,
            showKey: false,
            view: nextView,
            step: 2,
            notice: null,
            modelNotice: modelSelectionPending ? MODEL_SAVE_PENDING_NOTICE : null,
            modelPersisted: !modelSelectionPending,
            modelSelectionPending,
          }));
        } finally {
          savingRef.current = false;
          if (viewBarrier.current.epoch === viewEpoch) advanceViewEpoch(viewBarrier);
          if (live.current) setState((current) => ({ ...current, saving: false, ...(isCurrent() ? {} : { keyValue: '', keyPrincipal: null, keyTarget: null }) }));
        }
        if (saved) void refreshModels();
      };

      const claimCredential = async () => {
        if (savingRef.current || closingRef.current || credentialWrite.state !== 'idle') return;
        const { epoch, view: currentView } = sessionRef.current;
        if (!presentSession(currentView).ready) return;
        savingRef.current = true;
        advanceViewEpoch(viewBarrier);
        const viewEpoch = viewBarrier.current.epoch;
        const isCurrent = () => live.current && sessionRef.current.epoch === epoch && !closingRef.current;
        let readyForModels = false;
        setState((current) => ({ ...current, claiming: true, notice: null }));
        try {
          const result = await postJson('/api/forge-iam/credential/claim', { payload: {} });
          if (!isCurrent()) return;
          const nextView = result.body?.view;
          if (nextView) {
            observeOnboardingView(nextView);
            noteSessionView(nextView);
          }
          if (!result.ok) {
            setState((current) => ({ ...current, claiming: false, ...(nextView ? { view: nextView } : {}), notice: resultNotice(result) }));
            return;
          }
          readyForModels = Boolean(nextView && deriveGatewayUi(nextView.gatewayCredential).configured);
          setState((current) => ({
            ...current,
            claiming: false,
            ...(nextView ? { view: nextView } : {}),
            ...(readyForModels ? { step: 2, notice: null, ...EMPTY_ONBOARDING_CREDENTIAL_DRAFT } : {}),
          }));
        } catch {
          if (isCurrent()) setState((current) => ({ ...current, claiming: false, notice: '暂时无法连接自动获取凭证服务，请稍后重试。' }));
        } finally {
          savingRef.current = false;
          if (viewBarrier.current.epoch === viewEpoch) advanceViewEpoch(viewBarrier);
          if (live.current) setState((current) => ({ ...current, claiming: false }));
        }
        if (readyForModels) void refreshModels();
      };

      const runModelAction = async (action, run) => {
        if (!live.current || closingRef.current || modelRequestRef.current
          || savingRef.current || credentialWrite.state !== 'idle' || modelBindingRef.current === null) return;
        const request = Symbol(action);
        modelRequestRef.current = request;
        const gen = openGenerationRef.current;
        const { epoch, view: startingView } = sessionRef.current;
        const revision = viewRevision.current;
        const isCurrent = () => modelRequestRef.current === request && live.current && openGenerationRef.current === gen
          && sessionRef.current.epoch === epoch && !closingRef.current
          && sameOnboardingBinding(startingView, sessionRef.current.view);
        const adopt = (view) => {
          if (!view || !isCurrent() || viewRevision.current !== revision
            || !sameOnboardingBinding(startingView, view)
            || !noteSessionView(view, { retireStream: true })) return false;
          observeOnboardingView(view);
          setState((current) => ({ ...current, view }));
          return true;
        };
        setState((current) => ({ ...current, modelAction: action, modelNotice: null }));
        try { await run({ isCurrent, adopt }); }
        finally {
          if (modelRequestRef.current === request) {
            modelRequestRef.current = null;
            if (live.current && openGenerationRef.current === gen) {
              setState((current) => ({ ...current, modelAction: null }));
            }
          }
        }
      };

      const refreshModels = () => runModelAction('refresh', async ({ isCurrent, adopt }) => {
        try {
          const result = await withOnboardingModelDeadline((signal) => getJson('/api/forge-iam/models', { signal }));
          if (!isCurrent()) return;
          const notice = !result ? '模型目录同步超时，可再次刷新。'
            : result.ok ? null : catalogueErrorNotice(resultCode(result));
          if (notice) setState((current) => ({ ...current, modelNotice: notice }));
          if (result?.ok) adopt(result.body?.view);
        } catch {
          if (isCurrent()) setState((current) => ({ ...current, modelNotice: '暂时无法获取模型目录，请稍后刷新。' }));
        }
      });

      const recordModelSave = (confirmed, notice, pending = null) => {
        modelUnconfirmedRef.current = !confirmed;
        const binding = modelBindingRef.current;
        const previous = pendingOnboardingModelSelections.get(binding);
        if (pending) pendingOnboardingModelSelections.set(binding, pending);
        else pendingOnboardingModelSelections.delete(binding);
        if (Boolean(previous) !== Boolean(pending)) for (const notify of onboardingModelSelectionListeners) notify();
        setState((current) => ({ ...current, modelPersisted: confirmed, modelNotice: notice, modelSelectionPending: Boolean(pending) }));
      };

      const checkModelSelection = () => runModelAction('check', async ({ isCurrent, adopt }) => {
        const pending = pendingOnboardingModelSelections.get(modelBindingRef.current);
        if (!pending) return;
        try {
          const result = await withOnboardingModelDeadline((signal) => postJson('/api/forge-iam/models/preference/check', {
            signal, payload: { attemptId: pending.attemptId },
          }));
          if (!isCurrent()) return;
          const view = result?.ok ? result.body?.view : null;
          if (sameOnboardingBinding(pending.view, view)) {
            adopt(view);
            const { state: outcome, persistedDefaultModelId } = result.body;
            if (outcome === 'not-applied') {
              recordModelSave(false, '此次模型选择未保存，可以重新选择。');
              return;
            }
            if ((outcome === 'applied' || outcome === 'inactive') && persistedDefaultModelId === pending.id) {
              const ready = (snapshot) => presentSession(snapshot).ready && sameOnboardingBinding(pending.view, snapshot)
                && deriveGatewayUi(snapshot.gatewayCredential).configured && confirmedPreferredModelId(snapshot) === pending.id;
              if (ready(view) && ready(sessionRef.current.view)) {
                recordModelSave(true, null);
                return;
              }
              if (outcome === 'applied') {
                const currentCatalogue = deriveModelUi(sessionRef.current.view);
                if (presentSession(sessionRef.current.view).ready && onboardingModelCatalogueReady(currentCatalogue)
                  && !onboardingModelSelectable(currentCatalogue, pending.id)) {
                  recordModelSave(false, '首选企业模型当前不可用，请重新选择。');
                  return;
                }
                recordModelSave(false, '已核对保存记录，请刷新模型目录后再次核对。', pending);
                return;
              }
            }
            if (outcome === 'inactive' && (persistedDefaultModelId === null || typeof persistedDefaultModelId === 'string')) {
              recordModelSave(false, '此次保存尝试已结束，可以重新选择。');
              return;
            }
          }
        } catch { /* A failed read cannot resolve this model write. */ }
        if (isCurrent()) recordModelSave(false, MODEL_SAVE_PENDING_NOTICE, pending);
      });

      const selectDefaultModel = (modelId, { auto = false } = {}) => !pendingOnboardingModelSelections.has(modelBindingRef.current) && runModelAction(auto ? 'auto-select' : 'select', async ({ isCurrent, adopt }) => {
        const viewAtSelection = sessionRef.current.view;
        if (!sameOnboardingBinding(state.view, viewAtSelection) || !presentSession(viewAtSelection).ready
          || !deriveGatewayUi(viewAtSelection.gatewayCredential).configured) return;
        const expectedBinding = expectedOnboardingModelBinding(state.view);
        if (!expectedBinding) {
          setState((current) => ({ ...current, modelNotice: '正在重新核对企业账号与网关。请确认当前状态后再选模型。' }));
          void sessionStream.revalidate();
          return;
        }
        let pending;
        try {
          const result = await withOnboardingModelDeadline(async (signal) => {
            const issued = await postJson('/api/forge-iam/models/preference', { signal, payload: { defaultModelId: modelId, expectedBinding } });
            if (!isCurrent() || signal?.aborted || !issued.ok) return issued;
            const attemptId = issued.body?.attemptId;
            if (typeof attemptId !== 'string' || !attemptId.trim()) return null;
            // Keep the ticket if the tour closes or temporarily loses session readiness after dispatch.
            pending = { id: modelId, attemptId, view: viewAtSelection };
            recordModelSave(false, null, pending);
            return putJson('/api/forge-iam/models', { defaultModelId: modelId, attemptId }, { signal });
          });
          if (!isCurrent()) return;
          if (!pending) {
            const modelNotice = result && !result.ok ? resultNotice(result) : MODEL_SAVE_START_NOTICE;
            setState((current) => ({ ...current, modelNotice }));
            if (result?.status === 409 && resultCode(result) === 'IAM_MODEL_CONTEXT_CHANGED') void sessionStream.revalidate();
            return;
          }
          if (!result) {
            recordModelSave(false, '模型保存超时，结果未确认。请核对保存结果。', pending);
            return;
          }
          if (!result.ok) {
            recordModelSave(false, resultNotice(result), pending);
            return;
          }
          const view = result.body?.view;
          if (!sameOnboardingBinding(pending.view, view) || typeof result.body?.persisted !== 'boolean') {
            recordModelSave(false, MODEL_SAVE_PENDING_NOTICE, pending);
            return;
          }
          adopt(view);
          if (result.body.persisted && confirmedPreferredModelId(view) === modelId && confirmedPreferredModelId(sessionRef.current.view) === modelId) {
            recordModelSave(true, null);
          } else recordModelSave(false, MODEL_SAVE_PENDING_NOTICE, pending);
        } catch {
          if (!isCurrent()) return;
          if (pending) recordModelSave(false, MODEL_SAVE_PENDING_NOTICE, pending);
          else setState((current) => ({ ...current, modelNotice: MODEL_SAVE_START_NOTICE }));
        }
      });

      const copyPrompt = async (item) => {
        const gen = openGenerationRef.current;
        const epoch = sessionRef.current.epoch;
        const request = ++copyRequestRef.current;
        const canUpdate = () => live.current && openGenerationRef.current === gen
          && sessionRef.current.epoch === epoch && copyRequestRef.current === request;
        try {
          const clipboard = window.navigator?.clipboard;
          if (typeof clipboard?.writeText !== 'function') throw new Error('clipboard unavailable');
          await clipboard.writeText(item.text);
          if (canUpdate()) setState((current) => ({ ...current, copiedPromptId: item.id, promptCopyNotice: null }));
        } catch {
          if (canUpdate()) setState((current) => ({ ...current, copiedPromptId: null, promptCopyNotice: '复制失败，请手动选中上方场景文案复制。' }));
        }
      };

      const copyTroubleshoot = async () => {
        const principal = onboardingCredentialPrincipal(state.view) || '未确认';
        const baseURL = onboardingPresetBaseURL(state.view) || state.baseURL || '未配置';
        const gwState = deriveGatewayUi(state.view?.gatewayCredential).state;
        const summary = `企业账号：${principal}\n网关地址：${baseURL}\n凭证状态：${gwState}`;
        try {
          const clipboard = window.navigator?.clipboard;
          if (typeof clipboard?.writeText !== 'function') throw new Error('clipboard unavailable');
          await clipboard.writeText(summary);
          if (live.current) setState((current) => ({ ...current, copiedTroubleshoot: true, troubleshootNotice: null }));
        } catch {
          if (live.current) setState((current) => ({ ...current, copiedTroubleshoot: false, troubleshootNotice: '复制失败，请截图联系管理员。' }));
        }
      };

      const gatewayUi = deriveGatewayUi(writeState === 'unknown' ? null : state.view?.gatewayCredential);
      const sessionReady = presentSession(state.view).ready;
      const preferredId = confirmedPreferredModelId(state.view);
      const canSetupModel = writeState === 'idle' && sessionReady && gatewayUi.configured;
      const onboardingComplete = canSetupModel && state.modelPersisted && Boolean(preferredId);
      const autoModelId = state.open && state.step === 2 && canSetupModel && !preferredId
        && !state.closing && !state.saving && !state.modelAction && !state.modelSelectionPending
        && !state.modelNotice && state.modelPersisted && !state.view?.modelAccess?.selectionError
        ? pickAutoOnboardingModelId(deriveModelUi(state.view))
        : null;
      const autoModelBinding = modelBindingRef.current;
      React.useEffect(() => {
        if (!autoModelId || !autoModelBinding) return;
        if (autoSelectedBindingRef.current === autoModelBinding) return;
        autoSelectedBindingRef.current = autoModelBinding;
        void selectDefaultModel(autoModelId, { auto: true });
      }, [autoModelId, autoModelBinding]);
      const finish = () => runModelAction('verify', async ({ isCurrent, adopt }) => {
        const currentView = sessionRef.current.view;
        if (!onboardingComplete || modelUnconfirmedRef.current || confirmedPreferredModelId(currentView) !== preferredId
          || !presentSession(currentView).ready || !deriveGatewayUi(currentView?.gatewayCredential).configured
          || !sameOnboardingBinding(state.view, currentView)) return;
        try {
          const initialize = readMarker() !== 'done';
          const result = await withOnboardingModelDeadline((signal) => initialize
            ? postJson('/api/forge-iam/models/preference/finish', {
              signal, payload: { defaultModelId: preferredId, expectedBinding: expectedOnboardingModelBinding(currentView) },
            })
            : getJson('/api/forge-iam/models/preference', { signal }));
          if (!isCurrent()) return;
          const view = result?.ok ? result.body?.view : null;
          const sameBinding = sameOnboardingBinding(currentView, view);
          // Advancing the shared revision fences an older SSE frame or poll.
          if (view && adopt(view) && sameBinding && presentSession(view).ready
            && deriveGatewayUi(view.gatewayCredential).configured && confirmedPreferredModelId(view) === preferredId) {
            if (result.body.persistedDefaultModelId === preferredId) {
              if (initialize && !['aligned', 'kept'].includes(result.body.hostDefaultModel)) {
                setState((current) => ({
                  ...current, modelNotice: '首选企业模型已保存，未能确认对话默认模型。请重试，或稍后在对话框中手动选择。',
                }));
                return;
              }
              await close('done');
              return;
            }
            if (result.body.persistedDefaultModelId === null || typeof result.body.persistedDefaultModelId === 'string') {
              recordModelSave(false, '当前首选企业模型的保存记录已变化，请刷新目录或重新选择。');
              return;
            }
          }
        } catch { /* The Host view could not be confirmed. */ }
        if (isCurrent()) setState((current) => ({
          ...current, modelNotice: '企业模型尚未确认就绪，请刷新模型目录后重试。',
        }));
      });
      const completionTitle = gatewayUi.configured
        ? (sessionReady ? (onboardingComplete ? '准备就绪' : '配置企业模型') : '请先登录企业账号')
        : gatewayUi.unconfigured
          ? (sessionReady ? '登录完成，尚未配置凭据' : '尚未保存个人访问凭证')
          : '请检查凭证状态';
      const completionBody = writeState === 'unknown'
        ? '暂时无法确认本次保存，请先核查当前状态。'
        : gatewayUi.configured
        ? (sessionReady
          ? (onboardingComplete
            ? '首选企业模型已就绪。首次完成配置后，新对话将使用首选模型，已有的模型选择会保留。'
            : '个人访问凭证已保存。确认首选企业模型后，可在新对话的模型选择器中使用。')
          : '个人访问凭证已保存。请前往“设置 → 企业账号”登录后继续。')
        : gatewayUi.unconfigured
          ? '个人访问凭证尚未保存，模型暂不可用。可稍后前往“设置 → 企业账号”登录并启用 AI 服务。'
          : gatewayUi.ownerMismatch
            ? '现有凭证属于其他账号，已为你保留。请前往“设置 → 企业账号”核对。'
            : gatewayUi.invalid
              ? '现有凭证信息需要检查，已为你保留。请前往“设置 → 企业账号”核对。'
              : '无法确认凭证是否已保存。请前往“设置 → 企业账号”刷新后查看。';
      const steps = [
        {
          title: '登录企业账号',
          body: '登录企业账号后，即可配置 AI 服务凭证并自动就绪企业模型。为保障企业安全与服务可用，请先完成登录。',
          primary: '登录企业账号',
          onPrimary: startLogin,
        },
        {
          title: '启用 AI 服务',
          body: '填写企业 AI 网关签发的个人访问凭证，仅在本机安全存储，不会回显。配置完成后即可使用企业模型。',
          primary: '保存并继续',
          onPrimary: saveCredential,
        },
        {
          title: completionTitle,
          body: completionBody,
          primary: onboardingComplete ? '开始使用小原 Work' : canSetupModel ? null : '完成',
          onPrimary: onboardingComplete ? finish : () => close('skipped'),
        },
      ];
      const step = steps[state.step] ?? steps[0];
      const authenticating = deriveSessionUi(state.view).authenticating;
      const primaryDisabled = !step.primary || state.closing || state.saving || Boolean(state.modelAction)
        || (state.step === 0 && authenticating)
        || (state.step === 1 && (!onboardingCredentialPrincipal(state.view) || !sessionReady || gatewayUi.unknown
          || gatewayUi.configured || writeState !== 'idle'));
      React.useEffect(() => {
        primaryActionRef.current = { disabled: primaryDisabled, run: step.onPrimary };
      }, [primaryDisabled, step.onPrimary]);
      if (!state.open) return null;
      const overlay = {
        position: 'fixed', inset: 0, zIndex: 1000, background: 'var(--dsw-alias-bg-mask-1)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
        // shell.overlay is click-through; an interactive surface must opt back
        // into pointer events or every click falls through to the app below.
        pointerEvents: 'auto',
      };
      const card = {
        boxSizing: 'border-box', width: 'min(520px, 100%)', maxHeight: 'calc(100vh - 48px)', overflowY: 'auto',
        background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
        border: '1px solid var(--dsw-alias-border-l1)', borderRadius: 'var(--dsw-radius-lg)', padding: 28,
        boxShadow: 'var(--dsw-elevation-panel)', font: 'var(--dsw-font-s-14)',
      };

      return h('div', { className: 'forge-iam-ui', style: overlay, role: 'presentation' }, interactionStyle(),
        h('div', { ref: dialogRef, tabIndex: -1, style: card, role: 'dialog', 'aria-modal': 'true', 'aria-label': step.title },
          h('div', { className: 'fiam-onboarding-header' },
            h('div', { className: 'fiam-onboarding-brand' },
              h(AssistantAvatar, { size: 20 }),
              h('span', null, '你好，我是小原，你的 AI 助手。'),
            ),
            h('span', { className: 'fiam-badge fiam-badge-authenticating' }, `步骤 ${state.step + 1} / 3`),
          ),
          h('div', { className: 'fiam-onboarding-stepper', 'aria-hidden': 'true' },
            ...['登录企业账号', '启用 AI 服务', '完成设置'].map((label, index) => {
              const stateCls = index < state.step ? 'done' : (index === state.step ? 'active' : '');
              return h('div', { key: label, className: 'fiam-onboarding-step-item' },
                h('div', { className: `fiam-onboarding-step-bar ${stateCls}` }),
                h('span', { className: `fiam-onboarding-step-label ${stateCls}` }, `${index + 1}. ${label}`),
              );
            })
          ),
          h('h2', { style: { margin: '0 0 10px', font: 'var(--dsw-font-l-20)' } }, step.title),
          h('p', { style: { margin: 0, color: 'var(--dsw-alias-label-secondary)', maxWidth: '42em' } }, step.body),
          renderOnboardingStepDetail({
            h, state, setState, onSelectDefaultModel: selectDefaultModel, onRefreshModels: refreshModels,
            onCheckModelSelection: checkModelSelection, onCopyPrompt: copyPrompt, onCopyTroubleshoot: copyTroubleshoot,
            onClaimCredential: claimCredential,
          }),
          (writeState === 'unknown' || state.notice) ? h('p', { role: 'status', 'aria-live': 'polite', style: { margin: '12px 0 0', color: 'var(--dsw-alias-state-warn-primary)' } }, writeState === 'unknown' ? CREDENTIAL_SAVE_UNKNOWN_NOTICE : state.notice) : null,
          state.authorizationUrl && !state.closing
            ? h('p', { style: { marginTop: 10, display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 10 } },
              h('a', { href: state.authorizationUrl, target: '_blank', rel: 'noreferrer' }, '浏览器未打开？点此继续登录'),
              h('button', { type: 'button', style: { ...secondaryButton, minHeight: 26, height: 26, padding: '0 10px', fontSize: 12 }, onClick: copyLoginLink }, '复制链接'),
            )
            : null,
          state.closing ? null : renderManualLoginLink(h, state),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 24 } },
            step.primary ? h('button', {
              type: 'button', className: 'forge-iam-primary', style: primaryButton, disabled: primaryDisabled, onClick: step.onPrimary,
            }, state.saving ? '正在保存…' : state.modelAction === 'verify' ? '正在核验…' : (state.step === 0 && authenticating) ? '等待登录完成…' : step.primary) : null,
            state.step === 0 && authenticating
              ? h('button', { type: 'button', style: secondaryButton, disabled: state.closing || state.canceling, onClick: cancelLogin }, state.canceling ? '正在取消…' : '取消本次登录')
              : null,
            state.step === 2 && canSetupModel && (!onboardingComplete || state.modelAction === 'verify' || state.modelNotice)
              ? h('button', { type: 'button', style: secondaryButton, disabled: state.closing, onClick: () => close('skipped') }, '稍后设置')
              : null,
          ),
        ),
      );
    }

    // §17 出口（inject / apply）
    return {
      inject: ['slots'],
      apply(ctx) {
        const navigate = sectionNavigatorOf(ctx);
        statsSlot(ctx.slots, 'settings.section.icon', {}, StatsIcon);
        statsSlot(ctx.slots, 'settings.section', {
          order: -5, label: () => statsLabel,
          inject: () => {
            const { Tooltip, SegmentedControl } = require('@deepseek-ai/dsh-client-ui-primitives');
            return { Tooltip, SegmentedControl };
          },
        }, StatsPanel);
        ctx.slots.inject('settings.launcher', () => ctx.slots.register({
          name: 'settings.launcher',
          id: 'forge-iam-launcher',
        }, IamLauncher));
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'forge-iam',
        }, IamAccountIcon));
        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'forge-models',
        }, IamModelsIcon));
        // 设计矩阵（enterprise-menu-and-token-unification §3）：
        // 企业账号 -10，企业模型 10。
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'forge-iam',
          order: -10,
          label: () => '企业账号',
          inject: navigate ? () => ({ navigate }) : undefined,
        }, Panel));
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'forge-models',
          order: 10,
          label: () => '企业模型',
          inject: navigate ? () => ({ navigate }) : undefined,
        }, ModelsPanel));
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'forge-iam-browser-compatibility',
        }, BrowserCompatibilityNotice));
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'forge-iam-banner',
        }, SignedOutBanner));
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'forge-iam-onboarding',
        }, Onboarding));
      },
    };
  },
});
