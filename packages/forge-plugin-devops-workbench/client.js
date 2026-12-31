/**
 * `@heluo/forge-plugin-devops-workbench` — Browser 单文件客户端插件（CORP-DSH-ENG-003 P1–P9）。
 *
 * 严格约束：
 *   1. 零相对 ESM import/export，零内置 Mock，仅通过 require('react') 获取宿主 React；
 *   2. 点击左侧 sidebar.footer.action 时优先 openTab('forge-devops-workbench') 打开右侧多页签，
 *      基线宿主不支持或无当前会话时优雅降级为 shell.overlay 抽屉；
 *   3. 顶栏提供待办[N]▾、基于 myProfile 轻量化全量投影的分队下拉框（展示默认/归属徽标与所属小组）、只读回环端点提示与定制入口；
 *   4. 一期卡片动作只生成工程提示词，二次确认后填入草稿箱或剪贴板，绝不调用 send()/submit()。
 */
window.__ModuleLoader__.load({
  id: '@heluo/forge-plugin-devops-workbench',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { useState, useEffect, useRef, useCallback, useMemo } = React;

    // §1 Constants & Styles
    const PLUGIN_ID = '@heluo/forge-plugin-devops-workbench';
    const TAB_KIND = 'forge-devops-workbench';
    const NS = 'forgeDevopsWorkbench';
    const STYLE_ID = 'heluo-forge-devops-workbench-style';
    const API_PREFIX = '/api/forge-devops-workbench';
    const REQUEST_HEADER = 'x-forge-workbench-request';
    const SECTION_FORGE_IAM = 'forge-iam';
    const NAV_METHODS = Object.freeze(['openSection', 'selectSection']);
    const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const DLV_STYLE_ID = 'heluo-forge-devops-workbench-dlv-style';

    const CFG_CSS = `
.heluo-wb-cfg-wrap{
  box-sizing:border-box;background:var(--dsw-alias-settings-card-fill);border:1px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl,12px);
  padding:14px 16px;display:flex;flex-direction:column;gap:12px;color:var(--dsw-alias-label-primary);
  font:var(--dsw-font-s-14,13px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",Roboto,sans-serif);
}
.heluo-wb-cfg-wrap *,.heluo-wb-cfg-wrap *::before,.heluo-wb-cfg-wrap *::after{box-sizing:border-box}
.heluo-wb-cfg-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.heluo-wb-cfg-heading{margin:0;font-size:14px;font-weight:700;color:var(--dsw-alias-label-primary)}
.heluo-wb-cfg-sub{margin:0;font-size:12px;color:var(--dsw-alias-label-secondary)}
.heluo-wb-cfg-field{display:flex;flex-direction:column;gap:5px}
.heluo-wb-cfg-label{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);display:flex;align-items:center;justify-content:space-between;gap:6px}
.heluo-wb-cfg-hint{font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.heluo-wb-cfg-input{
  width:100%;height:34px;border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md,8px);padding:0 10px;
  font:inherit;font-size:12.5px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);outline:none;transition:border-color .14s,box-shadow .14s;
}
.heluo-wb-cfg-input:focus{border-color:var(--dsw-alias-state-business-primary);box-shadow:0 0 0 2px color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent)}
.heluo-wb-cfg-seg{display:inline-flex;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l4);padding:3px;border-radius:var(--dsw-radius-md,8px);gap:3px;align-self:flex-start}
.heluo-wb-cfg-seg-btn{
  height:26px;padding:0 12px;border-radius:var(--dsw-radius-sm,6px);border:none;background:transparent;color:var(--dsw-alias-label-secondary);
  font-size:12px;font-weight:500;cursor:pointer;transition:all .13s;
}
.heluo-wb-cfg-seg-btn.active{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-business-primary);font-weight:700;box-shadow:0 1px 2px color-mix(in srgb,black 10%,transparent)}
.heluo-wb-cfg-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end;margin-top:2px}
.heluo-wb-cfg-btn{
  height:30px;padding:0 12px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);
  font-size:12.5px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:5px;transition:all .14s;
}
.heluo-wb-cfg-btn:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover);border-color:var(--dsw-alias-border-l2)}
.heluo-wb-cfg-btn.solid{background:var(--dsw-alias-button-primary-fill);border-color:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);font-weight:600}
.heluo-wb-cfg-btn.solid:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover);border-color:var(--dsw-alias-button-primary-hover);color:var(--dsw-alias-label-primary-foreground)}
.heluo-wb-cfg-btn:focus-visible,.heluo-wb-cfg-seg-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.heluo-wb-cfg-btn:disabled{opacity:.52;cursor:not-allowed}
.heluo-wb-cfg-msg{padding:7px 10px;border-radius:var(--dsw-radius-md,8px);font-size:12px;line-height:1.45}
.heluo-wb-cfg-msg.ok{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-state-success-primary) 26%,transparent);color:var(--dsw-alias-state-success-primary)}
.heluo-wb-cfg-msg.err{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 26%,transparent);color:var(--dsw-alias-state-error-primary)}
@media (prefers-reduced-motion:reduce){.heluo-wb-cfg-wrap,.heluo-wb-cfg-wrap *{transition:none!important;animation:none!important}}
`;

    const CSS = `
.heluo-wb-root{
  --wb-bg:var(--dsw-alias-bg-layer-2);--wb-surface:var(--dsw-alias-bg-layer-1);--wb-sub-bg:var(--dsw-alias-bg-layer-2);--wb-sub-border:var(--dsw-alias-border-l4);
  --wb-blue:var(--dsw-alias-state-business-primary);--wb-blue-hover:var(--dsw-alias-button-primary-hover);--wb-blue-soft:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent);--wb-blue-border:color-mix(in srgb,var(--dsw-alias-state-business-primary) 26%,transparent);
  --wb-text:var(--dsw-alias-label-primary);--wb-text-sub:var(--dsw-alias-label-secondary);--wb-text-muted:var(--dsw-alias-label-secondary);--wb-text-light:var(--dsw-alias-label-tertiary);
  --wb-on-primary:var(--dsw-alias-label-primary-foreground);
  --wb-border:var(--dsw-alias-border-l3);--wb-border-hover:var(--dsw-alias-border-l2);--wb-border-soft:var(--dsw-alias-border-l4);
  --wb-hover-fill:var(--dsw-alias-button-floating-hover);--wb-idle:var(--dsw-alias-state-idle-primary);
  --wb-green:var(--dsw-alias-state-success-primary);--wb-green-soft:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent);--wb-green-border:color-mix(in srgb,var(--dsw-alias-state-success-primary) 26%,transparent);
  --wb-amber:var(--dsw-alias-state-warn-primary);--wb-amber-soft:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 10%,transparent);--wb-amber-border:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 26%,transparent);
  --wb-red:var(--dsw-alias-state-error-primary);--wb-red-soft:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent);--wb-red-border:color-mix(in srgb,var(--dsw-alias-state-error-primary) 26%,transparent);
  --wb-purple:color-mix(in srgb,var(--dsw-alias-state-business-primary) 72%,var(--dsw-alias-state-error-primary));--wb-purple-soft:color-mix(in srgb,var(--wb-purple) 10%,transparent);--wb-purple-border:color-mix(in srgb,var(--wb-purple) 26%,transparent);
  --wb-mono:var(--dsw-font-mono,ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace);
  box-sizing:border-box;display:flex;flex-direction:column;height:100%;overflow:hidden;
  background:var(--wb-bg);color:var(--wb-text);
  font:var(--dsw-font-s-14,13px/1.45 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",Roboto,sans-serif);
}
.heluo-wb-root *,.heluo-wb-root *::before,.heluo-wb-root *::after{box-sizing:border-box}
.heluo-wb-topbar{
  height:48px;padding:0 12px;background:var(--wb-surface);border-bottom:1px solid var(--wb-border);
  display:flex;align-items:center;justify-content:space-between;gap:8px;flex-shrink:0;position:relative;z-index:40;
}
.heluo-wb-top-left{display:flex;align-items:center;gap:7px;min-width:0;flex:1}
.heluo-wb-top-right{display:flex;align-items:center;gap:5px;flex-shrink:0}
.heluo-wb-todo-wrap{position:relative;flex-shrink:0}
.heluo-wb-todo-capsule{
  height:30px;padding:0 9px;border-radius:var(--dsw-radius-md,9px);border:1px solid var(--wb-red-border);background:var(--wb-red-soft);color:var(--wb-red);
  font-size:12.5px;font-weight:600;display:inline-flex;align-items:center;gap:5px;cursor:pointer;transition:all .14s;white-space:nowrap;
}
.heluo-wb-todo-capsule:hover,.heluo-wb-todo-capsule.open{background:color-mix(in srgb,var(--wb-red) 16%,transparent);border-color:color-mix(in srgb,var(--wb-red) 40%,transparent)}
.heluo-wb-team-wrap{position:relative;flex-shrink:1;min-width:0;max-width:172px}
.heluo-wb-team-select{
  height:28px;max-width:100%;min-width:76px;padding:0 8px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--wb-border);
  background:var(--wb-sub-bg);color:var(--wb-text);font-size:12px;font-weight:500;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:space-between;gap:5px;transition:all .14s;
}
.heluo-wb-team-select:hover:not(:disabled),.heluo-wb-team-select.open{border-color:var(--wb-blue-border);background:var(--wb-surface)}
.heluo-wb-team-select:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--wb-blue);outline-offset:1px}
.heluo-wb-team-select:disabled{opacity:.65;cursor:not-allowed}
.heluo-wb-team-trigger-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.heluo-wb-team-caret{flex-shrink:0;font-size:10px;color:var(--wb-text-muted)}
.heluo-wb-team-pop{
  position:absolute;top:calc(100% + 7px);left:0;width:min(288px,calc(100vw - 32px));max-height:min(380px,65vh);
  display:flex;flex-direction:column;background:var(--wb-surface);border:1px solid var(--wb-border);
  border-radius:var(--dsw-radius-xl,12px);box-shadow:var(--dsw-elevation-panel,0 14px 36px color-mix(in srgb,black 18%,transparent));z-index:160;overflow:hidden;
}
.heluo-wb-team-search-wrap{
  padding:8px;background:var(--wb-sub-bg);border-bottom:1px solid var(--wb-border-soft);
  display:flex;align-items:center;gap:6px;flex-shrink:0;
}
.heluo-wb-team-search{
  flex:1;min-width:0;height:28px;padding:0 8px;border-radius:var(--dsw-radius-sm,7px);border:1px solid var(--wb-border);
  background:var(--wb-surface);color:var(--wb-text);font:inherit;font-size:12px;outline:none;
}
.heluo-wb-team-search:focus{border-color:var(--wb-blue)}
.heluo-wb-team-count{flex-shrink:0;font-family:var(--wb-mono);font-size:11px;color:var(--wb-text-light)}
.heluo-wb-team-list{padding:5px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;min-height:0}
.heluo-wb-team-option{
  width:100%;text-align:left;padding:7px 9px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;
  color:var(--wb-text);cursor:pointer;display:flex;flex-direction:column;gap:2px;transition:background .12s;font:inherit;
}
.heluo-wb-team-option:hover{background:var(--wb-hover-fill)}
.heluo-wb-team-option.selected{background:var(--wb-blue-soft)}
.heluo-wb-team-opt-main{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0}
.heluo-wb-team-opt-title{display:inline-flex;align-items:center;gap:5px;min-width:0;flex-wrap:wrap}
.heluo-wb-team-opt-name{font-size:12.5px;font-weight:500;color:var(--wb-text);line-height:1.35;word-break:break-word}
.heluo-wb-team-option.selected .heluo-wb-team-opt-name{color:var(--wb-blue);font-weight:700}
.heluo-wb-team-badge{font-size:10.5px;font-weight:600;padding:0 5px;height:18px;line-height:16px;border-radius:var(--dsw-radius-xs,4px)}
.heluo-wb-team-opt-check{flex-shrink:0;font-size:12px;font-weight:700;color:var(--wb-blue)}
.heluo-wb-team-opt-group{font-size:11px;color:var(--wb-text-muted);line-height:1.3;word-break:break-word}
.heluo-wb-team-empty{padding:14px 10px;text-align:center;font-size:12px;color:var(--wb-text-light)}
.heluo-wb-todo-badge{
  background:var(--wb-red);color:var(--wb-on-primary);font-family:var(--wb-mono);font-size:11px;font-weight:700;
  padding:0 6px;height:17px;line-height:17px;border-radius:99px;
}
.heluo-wb-badge-local{
  display:inline-flex;align-items:center;height:22px;padding:0 7px;border-radius:99px;font-size:11px;font-weight:600;
  background:var(--wb-amber-soft);color:var(--wb-amber);border:1px solid var(--wb-amber-border);white-space:nowrap;
}
.heluo-wb-todo-pop{
  position:absolute;top:calc(100% + 7px);left:0;width:min(420px,calc(100vw - 24px));max-height:74vh;overflow:hidden;
  display:flex;flex-direction:column;
  background:var(--wb-surface);border:1px solid var(--wb-border);border-radius:var(--dsw-radius-xl,13px);
  box-shadow:var(--dsw-elevation-panel,0 14px 36px color-mix(in srgb,black 18%,transparent));z-index:150;
}
.heluo-wb-todo-head{
  padding:9px 12px;background:var(--wb-sub-bg);border-bottom:1px solid var(--wb-border);flex:none;
  display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;font-weight:600;color:var(--wb-text-sub);
}
.heluo-wb-todo-tabs{
  display:flex;align-items:center;gap:4px;padding:6px 8px;border-bottom:1px solid var(--wb-border);
  background:var(--wb-surface);overflow-x:auto;flex:none;
}
.heluo-wb-todo-tab{
  display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 8px;border-radius:var(--dsw-radius-md,8px);
  border:1px solid transparent;background:transparent;color:var(--wb-text-sub);font-size:11.5px;font-weight:600;
  cursor:pointer;white-space:nowrap;flex:none;transition:all .13s;
}
.heluo-wb-todo-tab:hover{background:var(--wb-sub-bg);color:var(--wb-text)}
.heluo-wb-todo-tab.active{background:var(--wb-blue-soft);border-color:color-mix(in srgb,var(--wb-blue) 28%,transparent);color:var(--wb-blue)}
.heluo-wb-todo-filter{
  display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:1px solid var(--wb-border);
  background:var(--wb-sub-bg);flex:none;
}
.heluo-wb-todo-input{
  flex:1;min-width:0;height:26px;padding:0 8px;border-radius:var(--dsw-radius-sm,6px);
  border:1px solid var(--wb-border);background:var(--wb-surface);color:var(--wb-text);font-size:11.5px;
}
.heluo-wb-todo-select{
  max-width:132px;height:26px;padding:0 6px;border-radius:var(--dsw-radius-sm,6px);
  border:1px solid var(--wb-border);background:var(--wb-surface);color:var(--wb-text);font-size:11.5px;
}
.heluo-wb-todo-list{padding:6px;display:flex;flex-direction:column;gap:4px;overflow-y:auto;flex:1;min-height:120px}
.heluo-wb-todo-row{
  padding:7px 9px;border-radius:var(--dsw-radius-md,8px);border:1px solid transparent;
  display:flex;flex-direction:column;gap:4px;transition:background .13s,border-color .13s;
}
.heluo-wb-todo-row:hover{background:var(--wb-blue-soft);border-color:color-mix(in srgb,var(--wb-blue) 16%,transparent)}
.heluo-wb-todo-row-top{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:12px;font-weight:600;color:var(--wb-text)}
.heluo-wb-todo-num{font-family:var(--wb-mono);font-size:11px;font-weight:700;padding:0 6px;height:16px;line-height:16px;border-radius:99px}
.heluo-wb-todo-num.has{background:var(--wb-red-soft);color:var(--wb-red)}
.heluo-wb-todo-num.zero{background:var(--wb-sub-bg);color:var(--wb-idle)}
.heluo-wb-todo-meta{
  display:flex;align-items:center;flex-wrap:wrap;gap:6px;font-size:11px;color:var(--wb-text-light);
}
.heluo-wb-todo-foot{
  padding:7px 10px;border-top:1px solid var(--wb-border);background:var(--wb-sub-bg);flex:none;
  display:flex;align-items:center;justify-content:center;gap:8px;font-size:11.5px;color:var(--wb-text-light);
}
.heluo-wb-todo-more{
  height:26px;padding:0 12px;border-radius:var(--dsw-radius-sm,6px);border:1px solid var(--wb-border);
  background:var(--wb-surface);color:var(--wb-blue);font-size:11.5px;font-weight:600;cursor:pointer;
}
.heluo-wb-todo-more:hover:not(:disabled){background:var(--wb-blue-soft)}
.heluo-wb-todo-more:disabled{opacity:.6;cursor:not-allowed}
.heluo-wb-todo-sub{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;color:var(--wb-text-muted);padding-left:2px}
.heluo-wb-custom-btn{
  height:29px;padding:0 9px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--wb-border);background:var(--wb-surface);
  color:var(--wb-text-sub);font-size:12px;font-weight:600;display:inline-flex;align-items:center;gap:4px;cursor:pointer;transition:all .14s;white-space:nowrap;
}
.heluo-wb-custom-btn:hover{border-color:var(--wb-blue-border);background:var(--wb-blue-soft);color:var(--wb-blue)}
.heluo-wb-icon-btn{
  width:29px;height:29px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--wb-border);background:var(--wb-surface);color:var(--wb-text-muted);
  font-size:13px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;transition:all .14s;
}
.heluo-wb-icon-btn:hover:not(:disabled){border-color:var(--wb-blue-border);background:var(--wb-blue-soft);color:var(--wb-blue)}
.heluo-wb-icon-btn:disabled{opacity:.5;cursor:not-allowed}
.heluo-wb-banner{
  margin:8px 12px 0;padding:7px 10px;border-radius:var(--dsw-radius-md,9px);font-size:12px;line-height:1.45;
  border:1px solid var(--wb-border);background:var(--wb-sub-bg);color:var(--wb-text-sub);
  display:flex;justify-content:space-between;align-items:center;gap:8px;flex-shrink:0;
}
.heluo-wb-banner-warn{background:var(--wb-amber-soft);border-color:var(--wb-amber-border);color:var(--wb-amber)}
.heluo-wb-banner-err{background:var(--wb-red-soft);border-color:var(--wb-red-border);color:var(--wb-red)}
.heluo-wb-prog-sec{padding:10px 12px 9px;background:var(--wb-surface);border-bottom:1px solid var(--wb-border);flex-shrink:0}
.heluo-wb-prog-card{background:var(--wb-sub-bg);border:1px solid var(--wb-sub-border);border-radius:var(--dsw-radius-xl,12px);padding:9px 11px 11px}
.heluo-wb-prog-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
.heluo-wb-prog-pills{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.heluo-wb-prog-pill{
  height:25px;padding:0 9px;border-radius:var(--dsw-radius-sm,7px);border:none;background:transparent;color:var(--wb-text-muted);
  font-size:12px;font-weight:600;cursor:pointer;transition:all .14s ease;white-space:nowrap;
}
.heluo-wb-prog-pill:hover{background:var(--wb-blue-soft);color:var(--wb-text)}
.heluo-wb-prog-pill.active{background:var(--dsw-alias-button-primary-fill);color:var(--wb-on-primary);box-shadow:0 2px 6px color-mix(in srgb,var(--wb-blue) 24%,transparent)}
.heluo-wb-prog-pill.active:hover{background:var(--wb-blue-hover);color:var(--wb-on-primary)}
.heluo-wb-prog-collapse{
  height:24px;padding:0 7px;border-radius:var(--dsw-radius-sm,6px);border:none;background:transparent;color:var(--wb-text-muted);
  font-size:11.5px;cursor:pointer;white-space:nowrap;
}
.heluo-wb-prog-collapse:hover{background:var(--wb-hover-fill);color:var(--wb-text)}
.heluo-wb-prog-body{margin-top:8px;padding-top:8px;border-top:1px solid var(--wb-border-soft);display:flex;flex-direction:column;gap:9px}
.heluo-wb-prog-sub{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;color:var(--wb-text-muted)}
.heluo-wb-seg{display:inline-flex;background:var(--wb-surface);border:1px solid var(--wb-border-soft);padding:2px;border-radius:var(--dsw-radius-sm,7px);gap:2px}
.heluo-wb-seg-btn{
  height:20px;padding:0 8px;border-radius:var(--dsw-radius-xs,5px);border:none;background:transparent;color:var(--wb-text-muted);
  font-size:11px;font-weight:500;cursor:pointer;transition:all .13s;white-space:nowrap;
}
.heluo-wb-seg-btn.active{background:var(--wb-blue-soft);color:var(--wb-blue);font-weight:700;box-shadow:0 1px 2px color-mix(in srgb,black 8%,transparent)}
.heluo-wb-kpi-4{display:grid;grid-template-columns:repeat(4,1fr);gap:4px}
.heluo-wb-kpi-lite{border-radius:var(--dsw-radius-md,8px);padding:5px 4px;display:flex;flex-direction:column;align-items:center;transition:all .14s ease}
.heluo-wb-kpi-lite.heluo-wb-clickable:hover{background:color-mix(in srgb,var(--wb-blue) 9%,transparent);transform:translateY(-1px)}
.heluo-wb-kpi-lite.danger.heluo-wb-clickable:hover{background:color-mix(in srgb,var(--wb-red) 9%,transparent)}
.heluo-wb-kpi-top{display:inline-flex;align-items:center;gap:4px}
.heluo-wb-kpi-val{font-family:var(--wb-mono);font-size:14px;font-weight:800;color:var(--wb-text);line-height:1.2}
.heluo-wb-kpi-lite.danger .heluo-wb-kpi-val{color:var(--wb-red)}
.heluo-wb-kpi-lbl{font-size:10.5px;color:var(--wb-text-muted);margin-top:2px;white-space:nowrap}
.heluo-wb-sym-u{display:flex;align-items:stretch;gap:8px;padding:2px 0}
.heluo-wb-inprog-pill{
  width:50px;flex-shrink:0;background:var(--wb-blue-soft);border-radius:var(--dsw-radius-lg,10px);display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:2px;transition:all .14s ease;
}
.heluo-wb-inprog-num{font-family:var(--wb-mono);font-size:15px;font-weight:800;color:var(--wb-blue);line-height:1.15}
.heluo-wb-inprog-txt{font-size:10.5px;font-weight:600;color:var(--wb-blue)}
.heluo-wb-u-212{
  flex:1;min-width:0;position:relative;display:grid;grid-template-columns:1fr 1fr 78px;grid-template-rows:1fr 1fr;
  gap:10px 8px;align-items:center;padding:2px 4px;
}
.heluo-wb-s-333{
  width:100%;position:relative;display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,auto);
  gap:14px 10px;align-items:center;padding:4px 16px;
}
.heluo-wb-u-rail{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:0}
.heluo-wb-u-node{
  position:relative;z-index:1;border-radius:var(--dsw-radius-md,8px);padding:5px 10px;width:fit-content;min-width:68px;justify-self:center;
  background:var(--wb-surface);border:1px solid var(--wb-border-soft);display:flex;flex-direction:column;align-items:center;justify-content:center;transition:all .14s ease;
}
.heluo-wb-s-333 .heluo-wb-u-node{min-width:76px;padding:6px 9px}
.heluo-wb-proj-foot{font-size:10.5px;color:var(--wb-text-light);line-height:1.35;padding-left:2px}
.heluo-wb-u-node.lit{background:color-mix(in srgb,var(--wb-blue) 12%,var(--wb-surface));border-color:var(--wb-blue-border);box-shadow:0 2px 6px color-mix(in srgb,var(--wb-blue) 12%,transparent)}
.heluo-wb-u-node.heluo-wb-clickable:hover{background:color-mix(in srgb,var(--wb-blue) 18%,var(--wb-surface));transform:translateY(-1px)}
.heluo-wb-u-node-top{display:inline-flex;align-items:center;gap:3px}
.heluo-wb-u-node-num{font-family:var(--wb-mono);font-size:13px;font-weight:800;color:var(--wb-idle);line-height:1.15}
.heluo-wb-u-node.lit .heluo-wb-u-node-num{color:var(--wb-blue)}
.heluo-wb-u-node-name{font-size:11px;color:var(--wb-text-muted);white-space:nowrap;margin-top:2px}
.heluo-wb-u-node.lit .heluo-wb-u-node-name{color:var(--wb-text);font-weight:600}
.heluo-wb-impl-lbl{font-size:11px;font-weight:600;color:var(--wb-text-muted);margin-bottom:5px;display:flex;align-items:center;justify-content:space-between}
.heluo-wb-rail-5{display:grid;grid-template-columns:repeat(5,1fr);gap:4px}
.heluo-wb-rail-tile{border-radius:var(--dsw-radius-md,8px);padding:5px 2px;display:flex;flex-direction:column;align-items:center;transition:all .14s ease}
.heluo-wb-rail-tile.lit{background:var(--wb-blue-soft)}
.heluo-wb-rail-tile.lit-warn{background:var(--wb-red-soft)}
.heluo-wb-rail-tile.heluo-wb-clickable:hover{background:color-mix(in srgb,var(--wb-blue) 16%,transparent);transform:translateY(-1px)}
.heluo-wb-rail-top{display:inline-flex;align-items:center;gap:3px}
.heluo-wb-rail-num{font-family:var(--wb-mono);font-size:13.5px;font-weight:800;color:var(--wb-idle);line-height:1.15}
.heluo-wb-rail-tile.lit .heluo-wb-rail-num{color:var(--wb-blue)}
.heluo-wb-rail-tile.lit-warn .heluo-wb-rail-num{color:var(--wb-red)}
.heluo-wb-rail-lbl{font-size:10px;color:var(--wb-text-muted);margin-top:2px;white-space:nowrap}
.heluo-wb-rail-tile.lit .heluo-wb-rail-lbl,.heluo-wb-rail-tile.lit-warn .heluo-wb-rail-lbl{color:var(--wb-text);font-weight:600}
.heluo-wb-hbar{width:100%;height:6px;border-radius:99px;background:var(--wb-border);overflow:hidden;display:flex;gap:1.5px;margin-bottom:6px}
.heluo-wb-hb-seg{height:100%;transition:width .25s ease}
.heluo-wb-hlegend-4{display:grid;grid-template-columns:repeat(4,1fr);gap:3px}
.heluo-wb-hl-item{border-radius:var(--dsw-radius-sm,7px);padding:3px 2px;display:flex;flex-direction:column;align-items:center;transition:all .14s ease}
.heluo-wb-hl-item.heluo-wb-clickable:hover{background:color-mix(in srgb,var(--wb-blue) 9%,transparent);transform:translateY(-1px)}
.heluo-wb-hl-top{display:inline-flex;align-items:center;gap:4px}
.heluo-wb-hl-dot{width:7px;height:7px;border-radius:99px;flex-shrink:0}
.heluo-wb-hl-num{font-family:var(--wb-mono);font-size:13px;font-weight:800;color:var(--wb-text);line-height:1.15}
.heluo-wb-hl-lbl{font-size:10px;color:var(--wb-text-muted);margin-top:1px;white-space:nowrap}
.heluo-wb-tabs{display:flex;align-items:center;background:var(--wb-surface);border-bottom:1px solid var(--wb-border);padding:0 8px;flex-shrink:0}
.heluo-wb-tab{
  flex:1;height:36px;border:none;background:transparent;color:var(--wb-text-muted);font-size:13px;font-weight:500;
  cursor:pointer;position:relative;transition:color .14s;white-space:nowrap;
}
.heluo-wb-tab:hover{color:var(--wb-text)}
.heluo-wb-tab.active{color:var(--wb-blue);font-weight:700}
.heluo-wb-tab.active::after{
  content:"";position:absolute;left:10px;right:10px;bottom:0;height:2px;background:var(--wb-blue);border-radius:2px;
}
.heluo-wb-body{flex:1;min-height:0;overflow-y:auto;padding:11px 12px 18px;display:flex;flex-direction:column;gap:9px}
.heluo-wb-quick-grid{display:grid;grid-template-columns:1fr 1fr;gap:7px}
.heluo-wb-quick-btn{
  height:34px;border-radius:var(--dsw-radius-md,9px);border:1px solid var(--wb-blue-border);background:var(--wb-blue-soft);color:var(--wb-blue);
  font-size:12.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:4px;transition:all .14s;
}
.heluo-wb-quick-btn:hover{background:var(--dsw-alias-button-primary-fill);color:var(--wb-on-primary)}
.heluo-wb-subtabs{display:flex;background:var(--wb-sub-bg);border:1px solid var(--wb-border-soft);padding:3px;border-radius:var(--dsw-radius-md,8px);gap:3px}
.heluo-wb-subtab{
  flex:1;height:26px;border-radius:var(--dsw-radius-sm,6px);border:none;background:transparent;color:var(--wb-text-muted);
  font-size:12px;font-weight:500;cursor:pointer;transition:all .14s;white-space:nowrap;
}
.heluo-wb-subtab.active{background:var(--wb-surface);color:var(--wb-text);font-weight:600;box-shadow:0 1px 2px color-mix(in srgb,black 8%,transparent)}
.heluo-wb-filter-bar{display:flex;flex-direction:column;gap:6px}
.heluo-wb-search-row{display:flex;gap:6px;align-items:center}
.heluo-wb-item{
  background:var(--wb-surface);border:1px solid var(--wb-border);border-radius:var(--dsw-radius-lg,10px);padding:10px 11px;
  display:flex;flex-direction:column;gap:6px;transition:all .15s ease;
}
.heluo-wb-item:hover{border-color:var(--wb-border-hover);box-shadow:0 3px 10px color-mix(in srgb,black 8%,transparent)}
.heluo-wb-item.selected{border-color:var(--wb-blue);background:var(--wb-blue-soft)}
.heluo-wb-oa-batch{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:7px 9px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--wb-blue-border);background:var(--wb-blue-soft);font-size:11.5px;color:var(--wb-text)}
.heluo-wb-doc-chk{margin:0;width:14px;height:14px;accent-color:var(--wb-blue);cursor:pointer;flex-shrink:0}
.heluo-wb-upload-zone{border:1.5px dashed var(--wb-border-hover);border-radius:var(--dsw-radius-md,8px);padding:12px;text-align:center;background:var(--wb-sub-bg);cursor:pointer;display:flex;flex-direction:column;gap:4px;align-items:center}
.heluo-wb-upload-zone.has-file{border-color:var(--wb-blue);background:var(--wb-blue-soft)}
.heluo-wb-folder-box{display:flex;flex-direction:column;gap:6px}
.heluo-wb-folder-cur{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--wb-border);background:var(--wb-sub-bg);font-size:12px;color:var(--wb-text)}
.heluo-wb-folder-tree{max-height:180px;overflow-y:auto;border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);background:var(--wb-surface);padding:5px;display:flex;flex-direction:column;gap:2px}
.heluo-wb-folder-node{width:100%;text-align:left;border:none;background:transparent;color:var(--wb-text);border-radius:var(--dsw-radius-sm,6px);padding:4px 7px;font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:6px;cursor:pointer}
.heluo-wb-folder-node:hover:not(:disabled){background:var(--wb-hover-fill)}
.heluo-wb-folder-node.selected{background:var(--wb-blue-soft);color:var(--wb-blue);font-weight:600}
.heluo-wb-folder-node.disabled,.heluo-wb-folder-node:disabled{color:var(--wb-text-muted);opacity:.65;cursor:not-allowed}
.heluo-wb-ver-summary{display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding:7px 9px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--wb-border);background:var(--wb-sub-bg);font-size:12px;color:var(--wb-text)}
.heluo-wb-ver-list{max-height:190px;overflow-y:auto;border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);background:var(--wb-surface);padding:6px;display:flex;flex-direction:column;gap:6px}
.heluo-wb-ver-row{padding:6px 8px;border-radius:var(--dsw-radius-sm,6px);border:1px solid var(--wb-border-soft);background:var(--wb-sub-bg);display:flex;flex-direction:column;gap:3px;font-size:11.5px;color:var(--wb-text)}
.heluo-wb-ver-row-head{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.heluo-wb-ver-desc{font-size:11px;color:var(--wb-text-muted);line-height:1.45;white-space:pre-line;word-break:break-word}
.heluo-wb-item-top{display:flex;align-items:center;justify-content:space-between;gap:6px}
.heluo-wb-item-code{font-family:var(--wb-mono);font-size:11.5px;font-weight:700;color:var(--wb-blue)}
.heluo-wb-item-title{font-size:13px;font-weight:600;color:var(--wb-text);line-height:1.4;word-break:break-word}
.heluo-wb-item-meta{display:flex;flex-wrap:wrap;gap:5px;font-size:11.5px;color:var(--wb-text-muted)}
.heluo-wb-item-actions{
  padding-top:7px;border-top:1px dashed var(--wb-border-soft);display:flex;flex-wrap:wrap;align-items:center;gap:6px;
}
.heluo-wb-sso-link{
  margin-left:auto;height:25px;padding:0 7px;border-radius:var(--dsw-radius-sm,6px);border:none;background:transparent;
  color:var(--wb-text-muted);font-size:11.5px;font-weight:500;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;
}
.heluo-wb-sso-link:hover{background:var(--wb-hover-fill);color:var(--wb-blue)}
.heluo-wb-tag{font-size:11px;font-weight:500;padding:1.5px 6px;border-radius:var(--dsw-radius-xs,5px);display:inline-flex;align-items:center;white-space:nowrap}
.heluo-wb-tag-gray{background:var(--wb-sub-bg);color:var(--wb-text-sub);border:1px solid var(--wb-border-soft)}
.heluo-wb-tag-blue{background:var(--wb-blue-soft);color:var(--wb-blue);border:1px solid var(--wb-blue-border)}
.heluo-wb-tag-green{background:var(--wb-green-soft);color:var(--wb-green);border:1px solid var(--wb-green-border)}
.heluo-wb-tag-amber{background:var(--wb-amber-soft);color:var(--wb-amber);border:1px solid var(--wb-amber-border)}
.heluo-wb-tag-red{background:var(--wb-red-soft);color:var(--wb-red);border:1px solid var(--wb-red-border)}
.heluo-wb-tag-purple{background:var(--wb-purple-soft);color:var(--wb-purple);border:1px solid var(--wb-purple-border)}
.heluo-wb-btn-sm,.heluo-wb-btn{
  height:26px;padding:0 9px;border-radius:var(--dsw-radius-sm,7px);font-size:12px;font-weight:500;cursor:pointer;
  display:inline-flex;align-items:center;gap:4px;border:1px solid var(--wb-border);background:var(--wb-surface);
  color:var(--wb-text-sub);transition:all .14s;white-space:nowrap;
}
.heluo-wb-btn-sm:hover:not(:disabled),.heluo-wb-btn:hover:not(:disabled){background:var(--wb-hover-fill);border-color:var(--wb-border-hover);color:var(--wb-text)}
.heluo-wb-btn-sm.primary{background:var(--wb-blue-soft);border-color:var(--wb-blue-border);color:var(--wb-blue);font-weight:600}
.heluo-wb-btn-sm.primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-fill);border-color:var(--dsw-alias-button-primary-fill);color:var(--wb-on-primary)}
.heluo-wb-btn-sm.solid,.heluo-wb-btn-primary{background:var(--dsw-alias-button-primary-fill);border-color:var(--dsw-alias-button-primary-fill);color:var(--wb-on-primary);font-weight:600}
.heluo-wb-btn-sm.solid:hover:not(:disabled),.heluo-wb-btn.heluo-wb-btn-primary:hover:not(:disabled),.heluo-wb-btn-primary:hover:not(:disabled){background:var(--wb-blue-hover);border-color:var(--wb-blue-hover);color:var(--wb-on-primary)}
.heluo-wb-btn-sm:disabled,.heluo-wb-btn:disabled{opacity:.52;cursor:not-allowed}
.heluo-wb-card{border:1px solid var(--wb-border);border-radius:var(--dsw-radius-lg,10px);background:var(--wb-surface);padding:12px;display:flex;flex-direction:column;gap:8px}
.heluo-wb-card-hdr{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.heluo-wb-card-title{margin:0;font-size:13px;font-weight:600;color:var(--wb-text)}
.heluo-wb-empty{text-align:center;padding:24px 12px;font-size:12px;color:var(--wb-text-light);background:var(--wb-surface);border:1px dashed var(--wb-border);border-radius:var(--dsw-radius-lg,10px)}
.heluo-wb-input,.heluo-wb-textarea,.heluo-wb-select{
  width:100%;border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);padding:6px 9px;font:inherit;font-size:12.5px;
  background:var(--wb-surface);color:var(--wb-text);transition:border-color .14s,box-shadow .14s;
}
.heluo-wb-select{
  height:32px;padding:4px 24px 4px 9px;cursor:pointer;line-height:1.3;
  text-overflow:ellipsis;
}
.heluo-wb-select:hover:not(:disabled),.heluo-wb-input:hover:not(:disabled),.heluo-wb-textarea:hover:not(:disabled){
  border-color:color-mix(in srgb,var(--wb-blue) 45%,var(--wb-border));
}
.heluo-wb-input:focus,.heluo-wb-textarea:focus,.heluo-wb-select:focus{
  outline:none;border-color:var(--wb-blue);
  box-shadow:0 0 0 2px color-mix(in srgb,var(--wb-blue) 14%,transparent);
}
.heluo-wb-select:disabled,.heluo-wb-input:disabled,.heluo-wb-textarea:disabled{
  opacity:.65;cursor:not-allowed;background:var(--wb-bg-soft);
}
.heluo-wb-combo{position:relative;width:100%;min-width:0}
.heluo-wb-combo-box{
  position:relative;display:flex;align-items:center;width:100%;min-height:32px;
  border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);
  background:var(--wb-surface);transition:border-color .14s,box-shadow .14s;
}
.heluo-wb-combo-box:hover:not(.disabled){border-color:color-mix(in srgb,var(--wb-blue) 45%,var(--wb-border))}
.heluo-wb-combo-box.open{
  border-color:var(--wb-blue);
  box-shadow:0 0 0 2px color-mix(in srgb,var(--wb-blue) 14%,transparent);
}
.heluo-wb-combo-box.disabled{opacity:.65;cursor:not-allowed;background:var(--wb-bg-soft)}
.heluo-wb-combo-input{
  width:100%;min-width:0;height:30px;border:none;outline:none;background:transparent;
  padding:4px 42px 4px 9px;font:inherit;font-size:12.5px;color:var(--wb-text);
  text-overflow:ellipsis;
}
.heluo-wb-combo-input::placeholder{color:var(--wb-text-muted)}
.heluo-wb-combo-box.has-val.open .heluo-wb-combo-input::placeholder{color:var(--wb-text-sub)}
.heluo-wb-combo-actions{
  position:absolute;right:6px;top:50%;transform:translateY(-50%);
  display:inline-flex;align-items:center;gap:2px;pointer-events:none;color:var(--wb-text-muted);
}
.heluo-wb-combo-clear{
  pointer-events:auto;border:none;background:transparent;color:var(--wb-text-muted);
  cursor:pointer;font-size:13px;line-height:1;padding:2px 3px;border-radius:4px;
}
.heluo-wb-combo-clear:hover{color:var(--wb-text);background:var(--wb-bg-soft)}
.heluo-wb-combo-caret{display:inline-flex;align-items:center;transition:transform .15s}
.heluo-wb-combo-box.open .heluo-wb-combo-caret{transform:rotate(180deg);color:var(--wb-blue)}
.heluo-wb-combo-menu{
  position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:80;
  max-height:220px;overflow-y:auto;padding:4px;
  border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);
  background:var(--wb-surface);
  box-shadow:0 8px 24px color-mix(in srgb,var(--wb-text) 14%,transparent);
  display:flex;flex-direction:column;gap:2px;
}
.heluo-wb-combo-opt{
  display:flex;align-items:center;justify-content:space-between;gap:8px;
  width:100%;text-align:left;border:none;background:transparent;
  padding:6px 8px;border-radius:6px;font:inherit;font-size:12px;color:var(--wb-text);
  cursor:pointer;transition:background .1s;
}
.heluo-wb-combo-opt:hover{background:var(--wb-bg-soft)}
.heluo-wb-combo-opt.selected{
  background:color-mix(in srgb,var(--wb-blue) 11%,var(--wb-surface));
  color:var(--wb-blue);font-weight:600;
}
.heluo-wb-combo-opt-sub{font-size:11px;color:var(--wb-text-muted);font-weight:400;margin-left:4px}
.heluo-wb-combo-empty{padding:10px 8px;text-align:center;font-size:11.5px;color:var(--wb-text-muted)}
.heluo-wb-textarea{min-height:110px;resize:vertical;font-family:var(--wb-mono);line-height:1.55}
.heluo-wb-modal-backdrop{position:fixed;inset:0;z-index:1200;background:var(--dsw-alias-bg-mask-1,color-mix(in srgb,black 42%,transparent));display:flex;align-items:center;justify-content:center;padding:16px}
.heluo-wb-modal{
  width:min(510px,100%);max-height:88vh;background:var(--wb-surface);color:var(--wb-text);border:1px solid var(--wb-border);border-radius:var(--dsw-radius-xl,16px);
  overflow:hidden;display:flex;flex-direction:column;box-shadow:var(--dsw-elevation-prominent,0 24px 64px color-mix(in srgb,black 28%,transparent));
}
.heluo-wb-modal-head{
  padding:14px 18px;border-bottom:1px solid var(--wb-border);display:flex;align-items:center;
  justify-content:space-between;font-size:15px;font-weight:700;background:var(--wb-surface);
}
.heluo-wb-modal-close{
  width:28px;height:28px;border-radius:var(--dsw-radius-sm,7px);border:none;background:transparent;color:var(--wb-text-muted);font-size:16px;cursor:pointer;
}
.heluo-wb-modal-close:hover{background:var(--wb-hover-fill);color:var(--wb-text)}
.heluo-wb-modal-body{padding:15px 18px;overflow-y:auto;display:flex;flex-direction:column;gap:12px}
.heluo-wb-modal-foot{padding:11px 18px;border-top:1px solid var(--wb-border);background:var(--wb-sub-bg);display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap}
.heluo-wb-cfg-title{font-size:12.5px;font-weight:700;color:var(--wb-text);margin-bottom:6px;display:flex;align-items:center;justify-content:space-between}
.heluo-wb-role-grid{display:flex;flex-wrap:wrap;gap:6px}
.heluo-wb-role-chip{
  height:30px;padding:0 11px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--wb-border);background:var(--wb-sub-bg);
  color:var(--wb-text-sub);font-size:12.5px;font-weight:500;cursor:pointer;transition:all .13s;
}
.heluo-wb-role-chip:hover{border-color:var(--wb-border-hover);background:var(--wb-hover-fill)}
.heluo-wb-role-chip.active{background:var(--wb-blue-soft);border-color:var(--wb-blue);color:var(--wb-blue);font-weight:700}
.heluo-wb-drawer-backdrop{position:fixed;inset:0;z-index:1100;background:var(--dsw-alias-bg-mask-1,color-mix(in srgb,black 28%,transparent));display:flex;justify-content:flex-end}
.heluo-wb-drawer{width:min(440px,100%);height:100%;background:var(--wb-bg);border-left:1px solid var(--wb-border);display:flex;flex-direction:column;box-shadow:var(--dsw-elevation-prominent,-8px 0 28px color-mix(in srgb,black 18%,transparent))}
.heluo-wb-entry-btn{
  appearance:none;border:0;background:transparent;color:var(--dsw-alias-label-primary);display:flex;
  align-items:center;gap:8px;width:100%;padding:6px 10px;border-radius:var(--dsw-radius-md,8px);cursor:pointer;font-size:13px;text-align:left;
}
.heluo-wb-entry-btn:hover{background:var(--dsw-alias-button-floating-hover)}
.heluo-wb-entry-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--wb-blue)}
.heluo-wb-link{color:var(--wb-blue);text-decoration:none;font-weight:700;cursor:pointer;background:transparent;border:0;padding:0;font-family:inherit;font-size:inherit}
.heluo-wb-link:hover{text-decoration:underline}
.heluo-wb-clickable{cursor:pointer}
.heluo-wb-clickable:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--wb-blue);outline-offset:1px}
.heluo-wb-quick-single{display:flex}
.heluo-wb-quick-single .heluo-wb-quick-btn{width:100%}
.heluo-wb-clarify-chips{display:flex;flex-wrap:wrap;gap:6px}
.heluo-wb-clarify-chip{
  display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:var(--dsw-radius-sm,7px);font-size:11.5px;font-weight:500;
  background:var(--wb-blue-soft);color:var(--wb-blue);border:1px solid var(--wb-blue-border);max-width:100%;
}
.heluo-wb-clarify-chip button{border:none;background:transparent;color:inherit;cursor:pointer;padding:0 2px;font-size:12px;line-height:1}
.heluo-wb-clarify-list{max-height:176px;overflow-y:auto;display:flex;flex-direction:column;gap:5px;border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);padding:6px;background:var(--wb-bg)}
.heluo-wb-clarify-row{
  display:flex;flex-direction:column;gap:5px;padding:6px 8px;border-radius:var(--dsw-radius-sm,7px);background:var(--wb-surface);border:1px solid var(--wb-border-soft);
}
.heluo-wb-clarify-row.checked{border-color:var(--wb-blue-border);background:var(--wb-blue-soft)}
.heluo-wb-clarify-sub{padding-left:20px;display:flex;flex-direction:column;gap:3px}
.heluo-wb-clarify-hint{
  font-size:11.5px;color:var(--wb-text-muted);line-height:1.45;padding:7px 10px;border-radius:var(--dsw-radius-md,8px);
  background:var(--wb-sub-bg);border:1px dashed var(--wb-border);
}
.heluo-wb-clarify-dropzone{
  display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;text-align:center;
  font-size:12px;color:var(--wb-text-sub);line-height:1.45;padding:12px 14px;border-radius:var(--dsw-radius-md,9px);
  background:var(--wb-sub-bg);border:1.5px dashed var(--wb-blue-border);cursor:pointer;transition:all .15s;
}
.heluo-wb-clarify-dropzone:hover,.heluo-wb-clarify-dropzone:focus-visible{
  border-color:var(--wb-blue);background:var(--wb-blue-soft);outline:none;
}
.heluo-wb-clarify-dropzone.dragging{
  border-color:var(--wb-blue);background:color-mix(in srgb,var(--wb-blue) 18%,transparent);color:var(--wb-blue);box-shadow:0 0 0 2px color-mix(in srgb,var(--wb-blue) 16%,transparent);
}
.heluo-wb-clarify-file-chips{display:flex;flex-wrap:wrap;gap:6px}
.heluo-wb-clarify-file-chip{
  display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:var(--dsw-radius-sm,6px);
  background:var(--wb-sub-bg);border:1px solid var(--wb-border);font-size:11.5px;color:var(--wb-text-sub);max-width:100%;
}
.heluo-wb-clarify-file-chip button{
  border:none;background:none;color:var(--wb-text-muted);cursor:pointer;padding:0;font-size:13px;line-height:1;
}
.heluo-wb-clarify-foot{justify-content:space-between;align-items:center}
.heluo-wb-clarify-foot-left{display:inline-flex;align-items:center;gap:6px;min-width:0}
.heluo-wb-clarify-foot-actions{display:inline-flex;align-items:center;gap:8px;margin-left:auto}
.heluo-wb-new-sess-opt{
  display:inline-flex;align-items:center;gap:5px;font-size:12px;color:var(--wb-text-sub);cursor:pointer;user-select:none;
}
.heluo-wb-new-sess-opt.disabled{opacity:.55;cursor:not-allowed}
.heluo-wb-help-tip-wrap{position:relative;display:inline-flex;align-items:center}
.heluo-wb-help-tip{
  width:16px;height:16px;padding:0;border-radius:999px;border:1px solid var(--wb-border);background:var(--wb-surface);
  color:var(--wb-text-muted);font-size:11px;font-weight:700;line-height:1;display:inline-flex;align-items:center;
  justify-content:center;cursor:help;transition:all .14s;
}
.heluo-wb-help-tip:hover,.heluo-wb-help-tip:focus-visible{border-color:var(--wb-blue);color:var(--wb-blue);background:var(--wb-blue-soft);outline:none}
.heluo-wb-help-bubble{
  position:absolute;left:0;bottom:calc(100% + 8px);width:240px;padding:7px 10px;border-radius:var(--dsw-radius-md,8px);
  background:var(--wb-surface);color:var(--wb-text);border:1px solid var(--wb-border);font-size:11.5px;line-height:1.45;font-weight:400;
  box-shadow:var(--dsw-elevation-panel,0 8px 20px color-mix(in srgb,black 22%,transparent));opacity:0;visibility:hidden;pointer-events:none;
  transition:opacity .14s ease;z-index:20;
}
.heluo-wb-help-tip-wrap:hover .heluo-wb-help-bubble,
.heluo-wb-help-tip-wrap:focus-within .heluo-wb-help-bubble,
.heluo-wb-help-tip-wrap.open .heluo-wb-help-bubble{opacity:1;visibility:visible}
.heluo-wb-dev-wrap{display:flex;flex-direction:column;gap:8px}
.heluo-wb-dev-toolbar{display:flex;flex-direction:column;gap:6px}
.heluo-wb-dev-roles{display:flex;flex-wrap:wrap;gap:4px}
.heluo-wb-dev-role-btn{
  height:25px;padding:0 8px;border-radius:var(--dsw-radius-sm,6px);border:1px solid var(--wb-border-soft);
  background:var(--wb-surface);color:var(--wb-text-muted);font-size:11.5px;font-weight:500;cursor:pointer;
  display:inline-flex;align-items:center;gap:4px;transition:all .13s;white-space:nowrap;
}
.heluo-wb-dev-role-btn:hover{border-color:var(--wb-border-hover);background:var(--wb-hover-fill);color:var(--wb-text)}
.heluo-wb-dev-role-btn.active{background:var(--wb-blue-soft);border-color:var(--wb-blue-border);color:var(--wb-blue);font-weight:700}
.heluo-wb-dev-role-cnt{font-family:var(--wb-mono);font-size:11px;opacity:.88}
.heluo-wb-dev-search-row{display:flex;align-items:center;gap:6px}
.heluo-wb-dev-list{display:flex;flex-direction:column;gap:8px}
.heluo-wb-dev-group{display:flex;flex-direction:column;gap:5px}
.heluo-wb-dev-story{
  background:var(--wb-surface);border:1px solid var(--wb-border);border-left:3px solid var(--wb-green);
  border-radius:var(--dsw-radius-md,8px);padding:6px 9px;display:flex;align-items:center;
  flex-wrap:wrap;gap:4px 6px;transition:border-color .14s;
}
.heluo-wb-dev-story:hover{border-color:var(--wb-border-hover);border-left-color:var(--wb-green)}
.heluo-wb-dev-story-main{
  display:inline-flex;align-items:center;flex-wrap:wrap;gap:4px 6px;min-width:0;flex:1 1 150px;
}
.heluo-wb-dev-story-right{margin-left:auto;display:inline-flex;align-items:center;gap:4px;flex-shrink:0}
.heluo-wb-dev-story-title{
  font-size:12.5px;font-weight:600;color:var(--wb-text);line-height:1.38;word-break:break-word;
}
.heluo-wb-dev-toggle{
  height:22px;padding:0 6px;border-radius:var(--dsw-radius-xs,5px);border:1px solid var(--wb-border-soft);
  background:var(--wb-sub-bg);color:var(--wb-text-sub);font-size:11px;font-weight:500;cursor:pointer;
  display:inline-flex;align-items:center;gap:3px;white-space:nowrap;transition:all .13s;
}
.heluo-wb-dev-toggle:hover{border-color:var(--wb-blue-border);background:var(--wb-blue-soft);color:var(--wb-blue)}
.heluo-wb-dev-toggle:focus-visible,.heluo-wb-dev-role-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--wb-blue);outline-offset:1px}
.heluo-wb-dev-children{
  margin-left:14px;padding-left:8px;border-left:1.5px solid var(--wb-border-soft);
  display:flex;flex-direction:column;gap:7px;
}
.heluo-wb-dev-change{
  background:var(--wb-surface);border:1px solid var(--wb-border);border-left:3px solid var(--wb-amber);
  border-radius:var(--dsw-radius-lg,10px);padding:10px 11px;display:flex;flex-direction:column;gap:6px;transition:all .15s ease;
}
.heluo-wb-dev-change:hover{border-color:var(--wb-border-hover);border-left-color:var(--wb-amber);box-shadow:0 3px 10px color-mix(in srgb,black 8%,transparent)}
.heluo-wb-dev-change-code-wrap{display:inline-flex;align-items:center;gap:5px;min-width:0}
.heluo-wb-dev-ac-sec{display:flex;flex-direction:column;gap:5px}
.heluo-wb-dev-ac-label{font-size:12px;font-weight:700;color:var(--wb-text);display:flex;align-items:center;gap:6px}
.heluo-wb-dev-ac-box{
  padding:9px 11px;border-radius:var(--dsw-radius-md,8px);background:var(--wb-sub-bg);
  border:1px solid var(--wb-border-soft);font-size:12.5px;color:var(--wb-text);
  line-height:1.58;white-space:pre-wrap;word-break:break-word;
}
.heluo-wb-dev-ac-empty{
  padding:12px;border-radius:var(--dsw-radius-md,8px);background:var(--wb-sub-bg);
  border:1px dashed var(--wb-border);font-size:12px;color:var(--wb-text-muted);line-height:1.5;
}
.heluo-wb-dev-child-msg{
  padding:7px 10px;border-radius:var(--dsw-radius-sm,6px);background:var(--wb-sub-bg);border:1px dashed var(--wb-border);
  font-size:11.5px;color:var(--wb-text-muted);display:flex;align-items:center;justify-content:space-between;gap:8px;
}
.heluo-wb-dev-child-msg.err{background:var(--wb-red-soft);border-color:var(--wb-red-border);color:var(--wb-red)}
.heluo-wb-dev-badge-icon{width:15px;height:15px;border-radius:var(--dsw-radius-xs,4px);display:inline-flex;align-items:center;justify-content:center;flex-shrink:0}
.heluo-wb-dev-badge-icon.story{background:var(--wb-green-soft);color:var(--wb-green);border:1px solid var(--wb-green-border)}
.heluo-wb-dev-badge-icon.change{background:var(--wb-amber-soft);color:var(--wb-amber);border:1px solid var(--wb-amber-border)}
@keyframes heluo-wb-spin{to{transform:rotate(360deg)}}
@keyframes heluo-wb-indeterminate{0%{transform:translateX(-100%)}100%{transform:translateX(300%)}}
.heluo-wb-top-progress{
  position:absolute;left:0;right:0;bottom:0;height:2px;overflow:hidden;pointer-events:none;
  background:var(--wb-blue-soft);
}
.heluo-wb-top-progress-bar{
  width:34%;height:100%;background:var(--wb-blue);border-radius:99px;
  animation:heluo-wb-indeterminate 1.15s ease-in-out infinite;
}
.heluo-wb-spinner{
  width:12px;height:12px;border-radius:999px;flex-shrink:0;display:inline-block;
  border:1.8px solid var(--wb-blue-border);border-top-color:var(--wb-blue);
  animation:heluo-wb-spin .75s linear infinite;
}
.heluo-wb-spinner.sm{width:10px;height:10px;border-width:1.6px}
.heluo-wb-loading-bar{
  display:flex;align-items:center;gap:7px;padding:6px 10px;border-radius:var(--dsw-radius-md,8px);
  background:var(--wb-blue-soft);border:1px solid var(--wb-blue-border);color:var(--wb-blue);
  font-size:12px;font-weight:500;line-height:1.35;
}
.heluo-wb-loading-bar.compact{padding:5px 8px;font-size:11.5px}
.heluo-wb-prog-loading{
  display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:500;color:var(--wb-blue);white-space:nowrap;
}
.heluo-wb-dimmed{opacity:.56;transition:opacity .15s ease}
.heluo-wb-icon-btn.spinning .heluo-wb-refresh-glyph{display:inline-block;animation:heluo-wb-spin .85s linear infinite}
.heluo-wb-dg-wrap{display:flex;flex-direction:column;gap:9px}
.heluo-wb-dg-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.heluo-wb-dg-title{font-size:13.5px;font-weight:700;color:var(--wb-text);display:flex;align-items:center;gap:6px}
.heluo-wb-dg-steps{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px}
.heluo-wb-dg-step{
  border:1px solid var(--wb-border);border-radius:var(--dsw-radius-sm,6px);background:var(--wb-surface);
  color:var(--wb-text-sub);padding:5px 4px;font-size:11px;font-weight:600;cursor:pointer;text-align:center;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:all .14s;
}
.heluo-wb-dg-step.active{background:var(--wb-blue);border-color:var(--wb-blue);color:var(--wb-on-primary)}
.heluo-wb-dg-step.done{
  background:color-mix(in srgb,var(--wb-green) 12%,var(--wb-surface));
  border-color:color-mix(in srgb,var(--wb-green) 36%,transparent);color:var(--wb-green);
}
.heluo-wb-dg-step:disabled{opacity:.46;cursor:not-allowed;color:var(--wb-text-muted);background:var(--wb-bg-soft)}
.heluo-wb-dg-prog-card{
  border:1px solid var(--wb-blue-border);border-radius:var(--dsw-radius-md,8px);
  background:color-mix(in srgb,var(--wb-blue) 6%,var(--wb-surface));padding:8px 10px;
  display:flex;flex-direction:column;gap:6px;
}
.heluo-wb-dg-prog-top{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;min-width:0}
.heluo-wb-dg-prog-label{flex:1;font-weight:600;color:var(--wb-text);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.heluo-wb-dg-prog-pct{font-weight:700;color:var(--wb-blue);flex-shrink:0}
.heluo-wb-dg-prog-track{height:6px;border-radius:99px;background:var(--wb-bg-soft);overflow:hidden}
.heluo-wb-dg-prog-fill{height:100%;border-radius:99px;background:var(--wb-blue);transition:width .25s ease}
.heluo-wb-dg-prog-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:11px;color:var(--wb-text-muted)}
.heluo-wb-dg-outline-row{
  display:flex;align-items:center;gap:5px;padding:5px 7px;border-radius:var(--dsw-radius-sm,6px);
  border:1px solid var(--wb-border);background:var(--wb-surface);
}
.heluo-wb-dg-outline-input{
  flex:1;min-width:0;height:26px;padding:0 6px;border:1px solid var(--wb-border);
  border-radius:var(--dsw-radius-xs,5px);background:var(--wb-bg);color:var(--wb-text);font-size:12px;
}
.heluo-wb-dg-ch-card{
  border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);
  background:var(--wb-surface);padding:9px 10px;display:flex;flex-direction:column;gap:6px;
}
.heluo-wb-dg-ch-card.generating{
  border-color:var(--wb-blue);
  background:color-mix(in srgb,var(--wb-blue) 5%,var(--wb-surface));
}
.heluo-wb-dg-ch-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
.heluo-wb-dg-ch-title{font-size:12.5px;font-weight:700;color:var(--wb-text);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.heluo-wb-dg-ch-body{font-size:12px;color:var(--wb-text-sub);line-height:1.5;white-space:pre-wrap;word-break:break-word}
.heluo-wb-dg-polish-bar{display:flex;flex-wrap:wrap;gap:4px;padding-top:4px;border-top:1px dashed var(--wb-border)}
.heluo-wb-dg-folder-tree{
  max-height:160px;overflow:auto;border:1px solid var(--wb-border);border-radius:var(--dsw-radius-sm,6px);
  background:var(--wb-bg);padding:6px;display:flex;flex-direction:column;gap:3px;
}
.heluo-wb-dg-folder-btn{
  display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;text-align:left;
  border:1px solid transparent;border-radius:var(--dsw-radius-xs,5px);background:transparent;
  color:var(--wb-text);font-size:12px;padding:4px 6px;cursor:pointer;
}
.heluo-wb-dg-folder-btn.selected{
  background:var(--wb-blue-soft);border-color:var(--wb-blue-border);color:var(--wb-blue);font-weight:600;
}
.heluo-wb-dg-folder-btn:disabled{color:var(--wb-text-muted);cursor:not-allowed;opacity:.65}
.heluo-wb-dg-land-step{
  display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;
  padding:5px 8px;border-radius:var(--dsw-radius-xs,5px);border:1px solid var(--wb-border);background:var(--wb-bg);
}
.heluo-wb-ai-tech-btn{
  height:28px;padding:0 10px;border-radius:var(--dsw-radius-md,8px);cursor:pointer;
  display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:700;letter-spacing:.2px;
  color:var(--wb-on-primary);
  border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 75%,var(--wb-on-primary));
  background:linear-gradient(
    135deg,
    var(--dsw-alias-state-business-primary) 0%,
    color-mix(in srgb,var(--dsw-alias-state-business-primary) 78%,var(--wb-purple)) 100%
  );
  box-shadow:0 1px 6px color-mix(in srgb,var(--dsw-alias-state-business-primary) 28%,transparent);
  transition:transform .14s ease,box-shadow .16s ease,filter .14s ease;white-space:nowrap;
}
.heluo-wb-ai-tech-btn:hover:not(:disabled){
  transform:translateY(-1px);filter:brightness(1.06);color:var(--wb-on-primary);
  box-shadow:0 3px 10px color-mix(in srgb,var(--dsw-alias-state-business-primary) 38%,transparent);
}
.heluo-wb-ai-tech-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.heluo-wb-ai-tech-btn:disabled{opacity:.55;cursor:not-allowed;transform:none}
@keyframes heluoWbCueIn{
  0%{opacity:.4;transform:translateX(10px);box-shadow:0 0 0 3px color-mix(in srgb,var(--dsw-alias-state-business-primary) 26%,transparent)}
  100%{opacity:1;transform:translateX(0);box-shadow:0 0 0 0 transparent}
}
@keyframes heluoWbArrowLeft{
  0%,100%{transform:translateX(0);opacity:1}
  50%{transform:translateX(-5px);opacity:.45}
}
.heluo-wb-handoff-banner{
  border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 42%,transparent);
  border-radius:var(--dsw-radius-md,8px);
  background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 9%,var(--wb-surface));
  padding:6px 9px;display:flex;align-items:center;justify-content:space-between;gap:8px;
  font-size:12px;line-height:1.35;color:var(--wb-text);
  animation:heluoWbCueIn .24s ease-out;
}
.heluo-wb-cue-anchor{position:relative;display:inline-flex;align-items:center}
.heluo-wb-handoff-banner.floating{
  position:absolute;z-index:28;width:max-content;max-width:280px;
  padding:4px 8px;gap:6px;font-size:11.5px;
  background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,var(--wb-surface));
  box-shadow:0 4px 14px color-mix(in srgb,var(--wb-text) 14%,transparent);
  backdrop-filter:blur(6px);
}
.heluo-wb-handoff-banner.floating.pos-left{
  right:calc(100% + 8px);top:50%;transform:translateY(-50%);
}
.heluo-wb-handoff-banner.floating.pos-bottom-right{
  top:calc(100% + 6px);right:0;
}
.heluo-wb-handoff-banner.floating.pos-top-right{
  bottom:calc(100% + 6px);right:0;
}
.heluo-wb-handoff-main{display:inline-flex;align-items:center;gap:6px;min-width:0;flex:1}
.heluo-wb-handoff-arrows{
  display:inline-flex;align-items:center;flex:none;color:var(--dsw-alias-state-business-primary);
  animation:heluoWbArrowLeft 1.05s ease-in-out infinite;
}
.heluo-wb-handoff-title{
  font-weight:700;color:var(--dsw-alias-state-business-primary);
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.heluo-wb-dg-para-row{position:relative;display:flex;align-items:flex-start;gap:4px}
.heluo-wb-dg-para-row>.heluo-wb-dg-rich-para{flex:1;min-width:0}
.heluo-wb-dg-para-rm{
  flex:none;margin-top:4px;height:20px;padding:0 6px;border-radius:var(--dsw-radius-xs,4px);
  border:1px solid var(--wb-border);background:var(--wb-surface);color:var(--wb-text-muted);
  font-size:10.5px;cursor:pointer;white-space:nowrap;
}
.heluo-wb-dg-para-rm:hover{border-color:var(--wb-red-border);color:var(--wb-red);background:var(--wb-red-soft)}
.heluo-wb-help-wrap{position:relative;display:inline-flex;align-items:center}
.heluo-wb-help-btn{
  width:17px;height:17px;border-radius:99px;padding:0;border:1px solid var(--wb-border);
  background:var(--wb-surface);color:var(--wb-text-muted);font-size:10.5px;font-weight:700;
  line-height:1;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;
}
.heluo-wb-help-btn:hover,.heluo-wb-help-btn[aria-expanded="true"]{
  border-color:var(--wb-blue-border);color:var(--wb-blue);background:var(--wb-blue-soft);
}
.heluo-wb-help-pop{
  position:absolute;z-index:20;width:250px;padding:8px 10px;border-radius:var(--dsw-radius-md,8px);
  border:1px solid var(--wb-blue-border);background:var(--wb-surface);color:var(--wb-text);
  font-size:11.5px;line-height:1.5;font-weight:400;text-align:left;white-space:normal;
  box-shadow:0 6px 18px color-mix(in srgb,var(--wb-text) 14%,transparent);
}
.heluo-wb-help-pop.down{top:calc(100% + 5px);left:0}
.heluo-wb-help-pop.up{bottom:calc(100% + 5px);left:0}
.heluo-wb-help-pop-title{font-weight:700;color:var(--wb-text);margin-bottom:3px;display:flex;justify-content:space-between;align-items:center}
.heluo-wb-dg-toc{
  display:flex;flex-wrap:wrap;gap:4px;padding:6px 8px;border-radius:var(--dsw-radius-sm,6px);
  border:1px solid var(--wb-border);background:var(--wb-bg-soft);
}
.heluo-wb-dg-toc-pill{
  border:1px solid var(--wb-border);background:var(--wb-surface);color:var(--wb-text-sub);
  border-radius:99px;padding:2px 8px;font-size:11px;cursor:pointer;max-width:160px;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.heluo-wb-dg-toc-pill.active,.heluo-wb-dg-toc-pill:hover{
  border-color:var(--wb-blue-border);background:var(--wb-blue-soft);color:var(--wb-blue);font-weight:600;
}
.heluo-wb-dg-paper{
  border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);
  background:var(--wb-surface);padding:10px 12px;display:flex;flex-direction:column;gap:12px;
}
.heluo-wb-dg-sec{
  padding:8px 9px;border-radius:var(--dsw-radius-sm,6px);border:1px solid transparent;
  border-bottom:1px dashed var(--wb-border);display:flex;flex-direction:column;gap:6px;transition:all .14s;
}
.heluo-wb-dg-sec:last-child{border-bottom-color:transparent}
.heluo-wb-dg-sec.compact-collapsed{padding:5px 9px;gap:0}
.heluo-wb-dg-sec.group-heading.compact-collapsed{
  border-left:3px solid var(--dsw-alias-state-business-primary);
  border-bottom:1px solid var(--wb-border-soft);
  border-radius:var(--dsw-radius-xs,4px);
  background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 4%,var(--wb-bg-soft));
  margin-top:4px;
}
.heluo-wb-dg-sec:hover{border-color:var(--wb-blue-border);background:color-mix(in srgb,var(--wb-blue) 3%,var(--wb-surface))}
.heluo-wb-dg-sec.targeted{
  border-color:var(--dsw-alias-state-business-primary);
  background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 6%,var(--wb-surface));
}
.heluo-wb-dg-sec.fresh{
  border-color:var(--wb-blue-border);
  background:color-mix(in srgb,var(--wb-blue) 6%,var(--wb-surface));
}
.heluo-wb-dg-sec-head{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.heluo-wb-dg-sec-h1{font-size:13.5px;font-weight:700;color:var(--wb-text)}
.heluo-wb-dg-sec-h2{font-size:12.5px;font-weight:700;color:var(--wb-text);padding-left:8px}
.heluo-wb-dg-sec-h3{font-size:12px;font-weight:600;color:var(--wb-text-sub);padding-left:16px}
.heluo-wb-dg-sec-tools{display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap}
.heluo-wb-dg-table{width:100%;border-collapse:collapse;font-size:11.5px;margin:4px 0}
.heluo-wb-dg-table th,.heluo-wb-dg-table td{
  border:1px solid var(--wb-border);padding:4px 6px;text-align:left;vertical-align:top;word-break:break-word;
}
.heluo-wb-dg-table th{background:var(--wb-bg-soft);font-weight:600;color:var(--wb-text)}
.heluo-wb-dg-recent-chip{
  border:1px solid var(--wb-border);border-radius:var(--dsw-radius-xs,5px);background:var(--wb-bg);
  color:var(--wb-text-sub);font-size:11.5px;padding:3px 7px;cursor:pointer;text-align:left;
  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%;
}
.heluo-wb-dg-recent-chip:hover{border-color:var(--wb-blue-border);color:var(--wb-blue);background:var(--wb-blue-soft)}
.heluo-wb-dg-sec.dirty{border-color:var(--wb-amber-border);background:color-mix(in srgb,var(--wb-amber) 5%,var(--wb-surface))}
.heluo-wb-dg-heading-input{
  flex:1;min-width:72px;border:1px solid transparent;border-radius:var(--dsw-radius-xs,5px);
  background:transparent;color:var(--wb-text);font-weight:700;padding:2px 4px;line-height:1.35;
}
.heluo-wb-dg-heading-input:hover,.heluo-wb-dg-heading-input:focus{
  border-color:var(--wb-blue-border);background:var(--wb-bg);outline:none;
}
.heluo-wb-dg-heading-input.h1{font-size:14px}
.heluo-wb-dg-heading-input.h2{font-size:13px;padding-left:8px}
.heluo-wb-dg-heading-input.h3{font-size:12.5px;padding-left:14px;color:var(--wb-text-sub)}
.heluo-wb-dg-wysiwyg-body{
  width:100%;box-sizing:border-box;border:1px solid transparent;border-radius:var(--dsw-radius-xs,5px);
  background:transparent;color:var(--wb-text-sub);font:inherit;font-size:12.5px;line-height:1.65;
  padding:4px 6px;resize:vertical;min-height:48px;white-space:pre-wrap;word-break:break-word;
}
.heluo-wb-dg-wysiwyg-body:hover,.heluo-wb-dg-wysiwyg-body:focus{
  border-color:var(--wb-blue-border);background:var(--wb-bg);color:var(--wb-text);outline:none;
}
.heluo-wb-dg-rich-para{
  width:100%;box-sizing:border-box;border:1px solid transparent;border-radius:var(--dsw-radius-xs,5px);
  background:transparent;color:var(--wb-text-sub);font:inherit;font-size:12.5px;line-height:1.68;
  padding:4px 6px;min-height:32px;white-space:pre-wrap;word-break:break-word;outline:none;cursor:text;
}
.heluo-wb-dg-rich-para:hover,.heluo-wb-dg-rich-para:focus{
  border-color:var(--wb-blue-border);background:var(--wb-bg);color:var(--wb-text);
}
.heluo-wb-dg-rich-para:empty::before{
  content:attr(data-placeholder);color:var(--wb-text-muted);pointer-events:none;
}
.heluo-wb-dg-rich-para strong,.heluo-wb-dg-rich-para b{font-weight:700;color:var(--wb-text)}
.heluo-wb-dg-blocks{display:flex;flex-direction:column;gap:4px}
.heluo-wb-dg-regen-inline{
  margin:2px 0 4px;padding-bottom:6px;border-bottom:1px dashed var(--wb-blue-border);
}
.heluo-wb-dg-sticky-top{
  position:sticky;top:-11px;z-index:7;
  background:var(--wb-bg);padding:8px 0 6px;margin:-8px 0 0;
  display:flex;flex-direction:column;gap:7px;
  border-bottom:1px solid var(--wb-border-soft);
  box-shadow:0 4px 10px color-mix(in srgb,var(--wb-text) 5%,transparent);
}
.heluo-wb-dg-prog-mini{
  display:flex;align-items:center;justify-content:space-between;gap:8px;
  padding:4px 8px;border:1px solid var(--wb-blue-border);border-radius:var(--dsw-radius-sm,6px);
  background:color-mix(in srgb,var(--wb-blue) 5%,var(--wb-surface));font-size:11.5px;color:var(--wb-text-sub);
}
.heluo-wb-dg-prog-mini-track{
  width:56px;height:4px;border-radius:99px;background:var(--wb-border-soft);overflow:hidden;flex:none;
}
.heluo-wb-dg-sticky-foot{
  position:sticky;bottom:0;z-index:6;
  background:var(--wb-surface);border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);
  padding:8px 10px;display:flex;flex-direction:column;gap:7px;
  box-shadow:0 -4px 14px color-mix(in srgb,var(--wb-text) 9%,transparent),0 14px 0 4px var(--wb-bg);
}
.heluo-wb-dg-fmt-bar{
  display:flex;align-items:center;gap:4px;flex-wrap:wrap;padding:3px 6px;
  border-radius:var(--dsw-radius-xs,5px);background:var(--wb-bg-soft);border:1px solid var(--wb-border-soft);
}
.heluo-wb-dg-save-pill{
  height:22px;padding:0 9px;border-radius:99px;border:1px solid var(--wb-amber-border);
  background:var(--wb-amber-soft);color:var(--wb-amber);font-size:11px;font-weight:700;cursor:pointer;
}
.heluo-wb-dg-save-pill:hover:not(:disabled){background:var(--wb-amber);color:var(--wb-on-primary)}
.heluo-wb-dg-tbl-wrap{
  margin:4px 0;padding:6px;border-radius:var(--dsw-radius-xs,5px);
  border:1px solid var(--wb-border-soft);background:var(--wb-bg);display:flex;flex-direction:column;gap:4px;
}
.heluo-wb-dg-tbl-cap{
  width:100%;box-sizing:border-box;border:1px solid transparent;border-radius:var(--dsw-radius-xs,4px);
  background:transparent;color:var(--wb-text-sub);font-size:11.5px;font-weight:600;padding:2px 4px;
}
.heluo-wb-dg-tbl-cap:hover,.heluo-wb-dg-tbl-cap:focus{border-color:var(--wb-blue-border);background:var(--wb-surface);outline:none}
.heluo-wb-dg-tbl-cell{
  width:100%;box-sizing:border-box;border:1px solid transparent;background:transparent;color:inherit;
  font:inherit;font-size:11.5px;padding:2px 3px;min-width:56px;
}
.heluo-wb-dg-tbl-cell:focus{border-color:var(--wb-blue-border);background:var(--wb-surface);outline:none;border-radius:3px}
.heluo-wb-dg-tbl-ops{display:flex;align-items:center;justify-content:flex-end;gap:4px;flex-wrap:wrap}
.heluo-wb-dg-img-list{display:flex;flex-direction:column;gap:6px;margin:4px 0}
.heluo-wb-dg-img-card{
  border:1px solid var(--wb-border);border-radius:var(--dsw-radius-sm,6px);background:var(--wb-bg);
  padding:6px;display:flex;flex-direction:column;gap:4px;align-items:center;
}
.heluo-wb-dg-img-card img{max-width:100%;max-height:220px;border-radius:var(--dsw-radius-xs,4px);object-fit:contain}
.heluo-wb-dg-regen-panel{
  border:1.5px solid var(--wb-blue-border);border-radius:var(--dsw-radius-md,8px);
  background:var(--wb-surface);padding:9px 10px;display:flex;flex-direction:column;gap:8px;
  box-shadow:0 4px 14px color-mix(in srgb,var(--wb-blue) 12%,transparent);
}
.heluo-wb-dg-regen-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12.5px;font-weight:700;color:var(--wb-text)}
.heluo-wb-dg-regen-box{
  border:1px solid var(--wb-border);border-radius:var(--dsw-radius-sm,6px);background:var(--wb-bg);
  padding:7px 8px;display:flex;flex-direction:column;gap:6px;
}
.heluo-wb-dg-regen-result{
  max-height:220px;overflow-y:auto;font-size:12px;line-height:1.55;color:var(--wb-text);
  white-space:pre-wrap;word-break:break-word;
}
.heluo-wb-dg-live-foot{
  display:inline-flex;align-items:center;gap:5px;font-size:11.5px;color:var(--wb-blue);font-weight:600;
  padding:4px 2px;
}
.heluo-wb-dg-live-foot.done{color:var(--wb-text-muted);font-weight:500}
.heluo-wb-dg-follow-bar{
  display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;
  font-size:11px;color:var(--wb-blue);
}
.heluo-wb-dg-land-bar{
  display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px;
  padding:8px;border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);background:var(--wb-bg-soft);
}
.heluo-wb-ss-wrap{display:flex;flex-direction:column;gap:10px;padding-bottom:64px}
.heluo-wb-ss-sticky-steps{
  position:sticky;top:0;z-index:20;
  background:var(--wb-bg);padding:4px 0 6px;margin:-4px 0 -2px;
  border-bottom:1px solid var(--wb-border);
}
.heluo-wb-rev-tabs{
  display:inline-flex;align-items:center;gap:2px;padding:2px;
  border-radius:var(--dsw-radius-sm,6px);background:var(--wb-surface-2);border:1px solid var(--wb-border);
}
.heluo-wb-rev-tab{
  border:none;background:transparent;color:var(--wb-text-sub);font:inherit;font-size:11px;font-weight:600;
  padding:2px 8px;border-radius:4px;cursor:pointer;transition:background .12s,color .12s;
}
.heluo-wb-rev-tab.active{background:var(--wb-surface);color:var(--wb-blue);box-shadow:0 1px 2px color-mix(in srgb,var(--wb-text) 8%,transparent)}
.heluo-wb-ss-card{
  border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);
  background:var(--wb-surface);padding:10px 11px;display:flex;flex-direction:column;gap:8px;
}
.heluo-wb-ss-card.err{border-color:var(--wb-red)}
.heluo-wb-ss-card.created{border-color:var(--wb-green-border);background:var(--wb-green-soft)}
.heluo-wb-ss-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.heluo-wb-ss-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px}
.heluo-wb-ss-field{display:flex;flex-direction:column;gap:3px;min-width:0}
.heluo-wb-ss-field label{font-size:11px;font-weight:600;color:var(--wb-text-sub)}
.heluo-wb-ss-field-head{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap}
.heluo-wb-ss-field-hint{font-size:10.5px;font-weight:500;color:var(--wb-text-muted);background:var(--wb-surface-2);border:1px dashed var(--wb-border);border-radius:4px;padding:1px 6px}
.heluo-wb-ss-draft-zone{
  display:flex;flex-direction:column;gap:4px;
  margin-top:2px;padding:7px 8px;border-radius:8px;
  border:1px dashed var(--wb-border);background:var(--wb-surface-2);
}
.heluo-wb-ss-scope-ref{
  font-size:11.5px;line-height:1.45;color:var(--wb-text-sub);
  background:var(--wb-surface-2);border:1px dashed var(--wb-border);
  border-radius:7px;padding:6px 8px;
}
.heluo-wb-ss-scope-ref strong{color:var(--wb-text);font-weight:600}
.heluo-wb-ss-img-grid{
  display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:6px;margin-top:4px;
}
.heluo-wb-ss-img-card{
  position:relative;border:1px solid var(--wb-border);border-radius:var(--dsw-radius-sm,6px);
  background:var(--wb-bg);padding:5px;display:flex;flex-direction:column;gap:4px;
}
.heluo-wb-ss-img-card img{
  width:100%;height:78px;object-fit:contain;border-radius:4px;background:var(--wb-surface-2);
}
.heluo-wb-ss-img-meta{
  font-size:10.5px;color:var(--wb-text-sub);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
}
.heluo-wb-ss-img-del{
  position:absolute;top:3px;right:3px;width:18px;height:18px;border-radius:999px;
  border:1px solid var(--wb-border);background:var(--wb-surface);color:var(--wb-text-sub);
  font-size:11px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;
}
.heluo-wb-ss-img-del:hover{color:var(--wb-red);border-color:var(--wb-red-border);background:var(--wb-red-soft)}
.heluo-wb-re-wrap{
  border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);
  background:var(--wb-surface);overflow:hidden;transition:border-color .14s,box-shadow .14s;
}
.heluo-wb-re-wrap:focus-within{
  border-color:var(--wb-blue);
  box-shadow:0 0 0 2px color-mix(in srgb,var(--wb-blue) 14%,transparent);
}
.heluo-wb-re-wrap.disabled{opacity:.72;background:var(--wb-bg-soft)}
.heluo-wb-re-toolbar{
  display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;
  padding:4px 8px;border-bottom:1px solid var(--wb-border);background:var(--wb-surface-2);
}
.heluo-wb-re-tools{display:inline-flex;align-items:center;gap:3px;flex-wrap:wrap}
.heluo-wb-re-tbtn{
  border:1px solid transparent;background:transparent;color:var(--wb-text-sub);
  border-radius:5px;padding:2px 7px;min-height:24px;font:inherit;font-size:12px;font-weight:600;
  cursor:pointer;display:inline-flex;align-items:center;gap:4px;transition:background .12s,color .12s,border-color .12s;
}
.heluo-wb-re-tbtn:hover:not(:disabled){background:var(--wb-surface);color:var(--wb-text);border-color:var(--wb-border)}
.heluo-wb-re-tbtn:disabled{opacity:.45;cursor:not-allowed}
.heluo-wb-re-sep{width:1px;height:14px;background:var(--wb-border);margin:0 2px}
.heluo-wb-re-stage{position:relative;overflow-y:auto;max-height:380px}
.heluo-wb-re-body{
  min-height:136px;padding:9px 11px;outline:none;font-size:12.5px;line-height:1.65;color:var(--wb-text);
  word-break:break-word;
}
.heluo-wb-re-body:empty::before{
  content:attr(data-placeholder);color:var(--wb-text-muted);white-space:pre-line;pointer-events:none;
}
.heluo-wb-re-body p{margin:0 0 5px}
.heluo-wb-re-body p:last-child{margin-bottom:0}
.heluo-wb-re-body h4{margin:6px 0 4px;font-size:13px;font-weight:700;color:var(--wb-text)}
.heluo-wb-re-body ul,.heluo-wb-re-body ol{margin:3px 0 6px;padding-left:20px}
.heluo-wb-re-body img{
  max-width:100%;height:auto;border-radius:4px;cursor:pointer;display:inline-block;
  vertical-align:middle;margin:4px 0;transition:outline-color .1s,filter .1s;
}
.heluo-wb-re-body img.heluo-wb-re-img-selected{
  outline:2px solid var(--wb-blue);outline-offset:2px;
  filter:brightness(.88);
}
.heluo-wb-re-img-bar{
  position:absolute;z-index:25;display:inline-flex;align-items:center;gap:2px;
  padding:3px 6px;border-radius:6px;background:var(--wb-text);color:var(--wb-surface);
  font-size:11.5px;box-shadow:0 4px 12px color-mix(in srgb,var(--wb-text) 24%,transparent);
  user-select:none;white-space:nowrap;
}
.heluo-wb-re-img-bar button{
  border:none;background:transparent;color:inherit;font:inherit;font-size:11.5px;font-weight:600;
  padding:2px 6px;border-radius:4px;cursor:pointer;transition:background .1s;
}
.heluo-wb-re-img-bar button:hover{background:color-mix(in srgb,var(--wb-surface) 18%,transparent)}
.heluo-wb-re-img-bar button.active{background:var(--wb-blue);color:var(--wb-surface)}
.heluo-wb-re-img-bar button.danger:hover{background:var(--wb-red);color:var(--wb-surface)}
.heluo-wb-re-img-dim{
  position:absolute;z-index:24;pointer-events:none;user-select:none;
  padding:1px 6px;border-radius:4px;font-size:10.5px;font-family:var(--wb-mono);font-weight:600;
  background:color-mix(in srgb,var(--wb-text) 76%,transparent);color:var(--wb-surface);
  white-space:nowrap;
}
.heluo-wb-re-body table{
  width:100%;border-collapse:collapse;margin:8px 0;font-size:12px;table-layout:auto;
  border:1px solid var(--wb-border);background:var(--wb-surface);
}
.heluo-wb-re-body th,.heluo-wb-re-body td{
  border:1px solid var(--wb-border);padding:5px 8px;min-width:56px;vertical-align:top;
  text-align:left;line-height:1.45;word-break:break-word;
}
.heluo-wb-re-body th{
  background:var(--wb-surface-2);font-weight:600;color:var(--wb-text);
}
.heluo-wb-re-body td:focus,.heluo-wb-re-body th:focus{
  outline:1.5px solid var(--wb-blue);outline-offset:-1px;
}
.heluo-wb-re-tbl-bar{
  position:absolute;z-index:25;display:inline-flex;align-items:center;gap:2px;
  padding:3px 6px;border-radius:6px;background:var(--wb-text);color:var(--wb-surface);
  font-size:11px;box-shadow:0 4px 12px color-mix(in srgb,var(--wb-text) 24%,transparent);
  user-select:none;white-space:nowrap;
}
.heluo-wb-re-tbl-bar button{
  border:none;background:transparent;color:inherit;font:inherit;font-size:11px;font-weight:600;
  padding:2px 6px;border-radius:4px;cursor:pointer;transition:background .1s;
}
.heluo-wb-re-tbl-bar button:hover{background:color-mix(in srgb,var(--wb-surface) 18%,transparent)}
.heluo-wb-re-tbl-bar button.danger:hover{background:var(--wb-red);color:var(--wb-surface)}
.heluo-wb-ss-list{
  max-height:210px;overflow-y:auto;border:1px solid var(--wb-border);
  border-radius:var(--dsw-radius-sm,6px);background:var(--wb-bg);padding:4px;
  display:flex;flex-direction:column;gap:3px;
}
.heluo-wb-ss-checkrow{
  display:flex;align-items:flex-start;gap:7px;padding:5px 7px;border-radius:var(--dsw-radius-xs,4px);
  font-size:12px;color:var(--wb-text);cursor:pointer;
}
.heluo-wb-ss-checkrow:hover{background:var(--wb-bg-soft)}
.heluo-wb-ss-checkrow.linked{opacity:.72}
.heluo-wb-ss-assist-row{
  display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:6px;align-items:center;
  padding:6px 7px;border:1px dashed var(--wb-border);border-radius:var(--dsw-radius-sm,6px);background:var(--wb-bg-soft);
}
.heluo-wb-ss-err-list{
  display:flex;flex-direction:column;gap:3px;padding:6px 8px;border-radius:var(--dsw-radius-sm,6px);
  background:var(--wb-red-soft);border:1px solid var(--wb-red-border);font-size:11.5px;color:var(--wb-red);
}
.heluo-wb-ss-foot{
  position:sticky;bottom:0;z-index:20;
  background:var(--wb-surface);border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);
  padding:8px 10px;margin-top:4px;display:flex;flex-direction:column;gap:7px;
  box-shadow:0 -4px 14px color-mix(in srgb,var(--wb-text) 9%,transparent),0 14px 0 4px var(--wb-bg);
}
.heluo-wb-ss-foot-row{
  display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;
}
@media (max-width:340px){.heluo-wb-kpi-4{grid-template-columns:repeat(2,minmax(0,1fr))}.heluo-wb-rail-5{grid-template-columns:repeat(3,minmax(0,1fr))}.heluo-wb-dg-steps{grid-template-columns:repeat(2,minmax(0,1fr))}.heluo-wb-ss-row,.heluo-wb-ss-assist-row{grid-template-columns:minmax(0,1fr)}}
@media (prefers-reduced-motion:reduce){.heluo-wb-root,.heluo-wb-root *{transition:none!important;animation:none!important}}
${CFG_CSS}`;

    const DELIVERABLE_CARD_CSS = `
.heluo-wb-dlv-wrap{display:flex;flex-direction:column;gap:8px;margin-top:8px}
.heluo-wb-dlv-card{
  box-sizing:border-box;border:1px solid var(--dsw-alias-border-l3);
  border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-bg-layer-1);
  padding:12px 14px;display:flex;flex-direction:column;gap:8px;color:var(--dsw-alias-label-primary);
  font:var(--dsw-font-s-14,13px/1.45 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei","Segoe UI",Roboto,sans-serif);
}
.heluo-wb-dlv-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap}
.heluo-wb-dlv-title-box{display:flex;align-items:center;gap:8px;min-width:200px;flex:1 1 200px}
.heluo-wb-dlv-badge-doc{
  flex:none;width:28px;height:28px;border-radius:var(--dsw-radius-md,8px);
  background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent);
  border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 26%,transparent);
  color:var(--dsw-alias-state-business-primary);display:inline-flex;align-items:center;justify-content:center;font-size:11px;font-weight:800;
}
.heluo-wb-dlv-title{font-size:13.5px;font-weight:700;color:var(--dsw-alias-label-primary);word-break:break-word}
.heluo-wb-dlv-sub{font-size:12px;color:var(--dsw-alias-label-secondary);display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.heluo-wb-dlv-pill{
  font-size:11px;font-weight:600;padding:2px 7px;border-radius:99px;max-width:100%;overflow:hidden;text-overflow:ellipsis;
  background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 10%,transparent);
  color:var(--dsw-alias-state-business-primary);
  border:1px solid color-mix(in srgb,var(--dsw-alias-state-business-primary) 26%,transparent);white-space:nowrap;
}
.heluo-wb-dlv-refs{display:flex;flex-wrap:wrap;gap:5px}
.heluo-wb-dlv-ref{
  font-size:11px;padding:1.5px 7px;border-radius:var(--dsw-radius-xs,5px);
  background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);
  border:1px solid var(--dsw-alias-border-l4);white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis;
}
.heluo-wb-dlv-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding-top:4px;border-top:1px dashed var(--dsw-alias-border-l4)}
.heluo-wb-dlv-btn{
  height:30px;padding:0 12px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--dsw-alias-border-l3);
  background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);
  font-size:12.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:5px;transition:all .14s;
}
.heluo-wb-dlv-btn:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover);border-color:var(--dsw-alias-border-l2)}
.heluo-wb-dlv-btn.primary{background:var(--dsw-alias-button-primary-fill);border-color:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.heluo-wb-dlv-btn.primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover);border-color:var(--dsw-alias-button-primary-hover);color:var(--dsw-alias-label-primary-foreground)}
.heluo-wb-dlv-btn:focus-visible,.heluo-wb-toolrow-btn:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.heluo-wb-dlv-btn:disabled{opacity:.55;cursor:not-allowed}
.heluo-wb-dlv-status{font-size:12px;color:var(--dsw-alias-state-success-primary)}
.heluo-wb-dlv-status.err{color:var(--dsw-alias-state-error-primary)}
.heluo-wb-dlv-link{font-size:12px;color:var(--dsw-alias-state-business-primary);text-decoration:none;font-weight:600;cursor:pointer}
.heluo-wb-dlv-link:hover{text-decoration:underline}
.heluo-wb-dlv-rdp-panel{margin-top:4px;padding:9px 10px;border-radius:var(--dsw-radius-md,8px);border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2);display:flex;flex-direction:column;gap:7px}
.heluo-wb-dlv-folder-cur{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 8px;border-radius:var(--dsw-radius-sm,6px);border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);font-size:12px;color:var(--dsw-alias-label-primary)}
.heluo-wb-dlv-folder-tree{max-height:160px;overflow-y:auto;border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-1);padding:4px;display:flex;flex-direction:column;gap:2px}
.heluo-wb-dlv-folder-node{width:100%;text-align:left;border:none;background:transparent;color:var(--dsw-alias-label-primary);border-radius:var(--dsw-radius-xs,5px);padding:4px 7px;font-size:12px;display:flex;align-items:center;justify-content:space-between;gap:6px;cursor:pointer}
.heluo-wb-dlv-folder-node:hover:not(:disabled){background:var(--dsw-alias-button-floating-hover)}
.heluo-wb-dlv-folder-node.selected{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);color:var(--dsw-alias-state-business-primary);font-weight:600}
.heluo-wb-dlv-folder-node:disabled{color:var(--dsw-alias-label-secondary);opacity:.6;cursor:not-allowed}
.heluo-wb-dlv-input{width:100%;box-sizing:border-box;height:28px;padding:0 8px;border-radius:var(--dsw-radius-sm,6px);border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px}
.heluo-wb-toolrow{
  border-radius:var(--dsw-radius-md,8px);border:1px solid var(--dsw-alias-border-l3);
  background:var(--dsw-alias-bg-layer-1);padding:7px 10px;font-size:12.5px;
  color:var(--dsw-alias-label-primary);display:flex;flex-direction:column;gap:5px;
}
.heluo-wb-toolrow-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.heluo-wb-toolrow-btn{border:none;background:transparent;color:var(--dsw-alias-state-business-primary);font-size:11.5px;cursor:pointer;padding:0 4px}
.heluo-wb-oa-card{
  border-radius:var(--dsw-radius-md,10px);
  border:1px solid var(--dsw-alias-border-l2);
  background:var(--dsw-alias-bg-layer-2);
  padding:12px 14px;display:flex;flex-direction:column;gap:10px;
  color:var(--dsw-alias-label-primary);font-size:12.5px;
}
.heluo-wb-oa-card-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.heluo-wb-oa-card-title{font-size:13.5px;font-weight:600;display:inline-flex;align-items:center;gap:6px}
.heluo-wb-oa-badge{
  font-size:11px;font-weight:500;padding:2px 8px;border-radius:999px;
  border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);
}
.heluo-wb-oa-badge.ok{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.heluo-wb-oa-badge.pending{border-color:var(--dsw-alias-state-business-primary);color:var(--dsw-alias-state-business-primary)}
.heluo-wb-oa-sec{display:flex;flex-direction:column;gap:7px}
.heluo-wb-oa-sec-hdr{display:flex;align-items:center;justify-content:space-between;gap:8px}
.heluo-wb-oa-sec-title{
  font-size:12.5px;font-weight:600;color:var(--dsw-alias-label-primary);
  padding-left:8px;border-left:3px solid var(--dsw-alias-state-business-primary);line-height:1.2;
}
.heluo-wb-oa-tbl-wrap{
  width:100%;overflow-x:auto;border:1px solid var(--dsw-alias-border-l3);
  border-radius:var(--dsw-radius-sm,6px);background:var(--dsw-alias-bg-layer-1);
}
.heluo-wb-oa-tbl{width:100%;border-collapse:collapse;font-size:11.5px;text-align:left}
.heluo-wb-oa-tbl th,.heluo-wb-oa-tbl td{padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l3);vertical-align:middle}
.heluo-wb-oa-tbl th{font-weight:600;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);white-space:nowrap}
.heluo-wb-oa-tbl tr:last-child td{border-bottom:none}
.heluo-wb-oa-form{display:flex;flex-direction:column;gap:8px}
.heluo-wb-oa-row2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.heluo-wb-oa-field{display:flex;flex-direction:column;gap:4px}
.heluo-wb-oa-label{font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary);display:inline-flex;align-items:center;gap:3px}
.heluo-wb-oa-star{color:var(--dsw-alias-state-error-primary)}
.heluo-wb-oa-input,.heluo-wb-oa-textarea{
  width:100%;box-sizing:border-box;border-radius:var(--dsw-radius-sm,6px);
  border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);
  color:var(--dsw-alias-label-primary);font-size:12.5px;font-family:inherit;outline:none;
}
.heluo-wb-oa-input{height:30px;padding:0 9px}
.heluo-wb-oa-textarea{padding:7px 9px;line-height:1.5;resize:vertical;min-height:66px}
.heluo-wb-oa-input:focus,.heluo-wb-oa-textarea:focus{border-color:var(--dsw-alias-state-business-primary)}
.heluo-wb-oa-input[readonly]{opacity:.85;cursor:default}
.heluo-wb-oa-field-err{font-size:11px;color:var(--dsw-alias-state-error-primary)}
.heluo-wb-oa-picker{
  border:1px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm,6px);
  padding:8px 10px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:6px;
}
.heluo-wb-oa-picker-list{max-height:150px;overflow-y:auto;display:flex;flex-direction:column;gap:4px}
.heluo-wb-oa-picker-item{
  display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 6px;
  border-radius:var(--dsw-radius-xs,5px);font-size:12px;cursor:pointer;
}
.heluo-wb-oa-picker-item:hover{background:var(--dsw-alias-bg-layer-2)}
.heluo-wb-oa-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-top:4px;border-top:1px solid var(--dsw-alias-border-l3)}
@media (prefers-reduced-motion:reduce){.heluo-wb-dlv-wrap,.heluo-wb-dlv-wrap *,.heluo-wb-toolrow,.heluo-wb-toolrow *{transition:none!important;animation:none!important}}
`;

    function ensureDeliverableStyle() {
      if (typeof document === 'undefined' || !document?.head) return () => {};
      if (typeof document.getElementById === 'function' && document.getElementById(DLV_STYLE_ID)) return () => {};
      if (typeof document.createElement !== 'function') return () => {};
      const el = document.createElement('style');
      el.id = DLV_STYLE_ID;
      el.textContent = DELIVERABLE_CARD_CSS;
      document.head.appendChild(el);
      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        el.remove?.();
      };
    }

    // §2 Locales & Icons
    const zh = {
      entry: {
        buttonLabel: 'DOP 工作台',
        buttonTooltip: '打开 DOP 工作台（右侧多页签）',
        tabTitle: 'DOP 工作台',
      },
      banner: {
        localLoopback: '本地联调',
        drawerFallback: '正在独立抽屉中展示 DOP 工作台。',
      },
      status: {
        loading: '正在加载 DOP 工作台数据...',
        configMissingTitle: '未配置 DOP 服务地址',
        configMissingDesc: '请设置环境变量 FORGE_DEVOPS_DOP_ENDPOINT，或在下方「连接配置」填写 DOP 服务地址（apiBaseUrl）并保存生效。',
        unauthorizedTitle: '尚未登录企业账号',
        unauthorizedDesc: '请先前往「设置 → 企业账号」完成统一认证登录，然后刷新状态。',
        unauthorizedSignInGuide: '请依次进入「设置 → 企业账号」完成企业账号登录，完成后点击「刷新状态」。',
        goToSignIn: '前往企业账号登录',
        refreshStatus: '刷新状态',
        openConnectionSettings: '打开连接设置',
        retry: '重试',
        phase2Notice: '二期待澄清：该领域业务接口与提示词动作将在二期评审对齐后接入，一期暂不发起上游查询或写操作。',
      },
      topbar: {
        refresh: '刷新',
        todos: '待办',
        customize: '定制',
      },
    };

    const en = {
      entry: {
        buttonLabel: 'DOP Workbench',
        buttonTooltip: 'Open DOP Workbench (Right Sidebar Tab)',
        tabTitle: 'DOP Workbench',
      },
      banner: {
        localLoopback: 'Local Endpoint',
        drawerFallback: 'Showing DOP Workbench in standalone drawer.',
      },
      status: {
        loading: 'Loading DOP Workbench...',
        configMissingTitle: 'DOP Base URL Required',
        configMissingDesc: 'Set FORGE_DEVOPS_DOP_ENDPOINT or save your DOP service URL (apiBaseUrl) in Connection Settings below.',
        unauthorizedTitle: 'Sign-In Required',
        unauthorizedDesc: 'Please sign in under Settings → Enterprise Account (IAM), then click Refresh Status.',
        unauthorizedSignInGuide: 'Open Settings → Enterprise Account to complete corporate sign-in, then click Refresh Status.',
        goToSignIn: 'Go to Enterprise Account',
        refreshStatus: 'Refresh Status',
        openConnectionSettings: 'Open Connection Settings',
        retry: 'Retry',
        phase2Notice: 'Phase 2 pending clarification: domain APIs and prompt actions for this domain will be added after Phase 2 alignment.',
      },
      topbar: {
        refresh: 'Refresh',
        todos: 'Todos',
        customize: 'Customize',
      },
    };

    function lookupLocaleKey(dict, key) {
      if (!dict || typeof dict !== 'object') return undefined;
      if (Object.prototype.hasOwnProperty.call(dict, key) && typeof dict[key] === 'string') {
        return dict[key];
      }
      const parts = String(key).split('.');
      let cur = dict;
      for (const part of parts) {
        if (cur && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, part)) {
          cur = cur[part];
        } else {
          return undefined;
        }
      }
      return typeof cur === 'string' ? cur : undefined;
    }

    function createTranslator(ctx) {
      const rawBind = typeof ctx?.locale?.bind === 'function' ? ctx.locale.bind(NS) : null;
      return (key) => {
        if (rawBind) {
          const bound = rawBind(key);
          if (typeof bound === 'string' && bound !== key) return bound;
        }
        return lookupLocaleKey(zh, key) ?? String(key);
      };
    }

    function sectionNavigatorOf(ctx) {
      const candidates = [];
      try {
        const service = typeof ctx?.get === 'function' ? ctx.get('settings') : null;
        if (service && typeof service === 'object') candidates.push(service);
        if (ctx?.settings && typeof ctx.settings === 'object') candidates.push(ctx.settings);
      } catch {
        // 探测失败按未提供设置导航服务处理，降级展示人工引导文案。
      }
      for (const service of candidates) {
        for (const method of NAV_METHODS) {
          if (typeof service[method] === 'function') {
            return (id) => {
              try {
                service[method](id);
                return true;
              } catch {
                return false;
              }
            };
          }
        }
      }
      return null;
    }

    /** 左侧栏与入口共用单色线框小火箭图标（与同仓侧栏插件统一使用 currentColor / 24x24 线框规范）。 */
    function WorkbenchIcon(props) {
      const size = Number.isFinite(props?.size) ? props.size : 16;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          'data-icon': 'rocket',
          style: {
            width: `${size}px`,
            height: `${size}px`,
            display: 'block',
            flexShrink: 0,
          },
        },
        h('path', { d: 'M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z' }),
        h('path', { d: 'm12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z' }),
        h('path', { d: 'M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0' }),
        h('path', { d: 'M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5' }),
      );
    }

    const DUOTONE_PALETTE = {
      blue: 'var(--wb-blue, var(--dsw-alias-state-business-primary))',
      red: 'var(--wb-red, var(--dsw-alias-state-error-primary))',
      cyan: 'var(--dsw-alias-state-business-primary)',
      amber: 'var(--wb-amber, var(--dsw-alias-state-warn-primary))',
      green: 'var(--wb-green, var(--dsw-alias-state-success-primary))',
      muted: 'var(--wb-idle, var(--dsw-alias-state-idle-primary))',
    };

    function DuotoneIcon({ name, tone = 'blue', size = 14 }) {
      const c = DUOTONE_PALETTE[tone] || DUOTONE_PALETTE.blue;
      const body = (() => {
        switch (name) {
          case 'alertTri':
            return [
              h('path', { key: '1', d: 'M10 3L18 17H2L10 3Z', fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.7, strokeLinejoin: 'round' }),
              h('path', { key: '2', d: 'M10 8v4M10 14.5h.01', stroke: c, strokeWidth: 1.8, strokeLinecap: 'round' }),
            ];
          case 'clock':
            return [
              h('circle', { key: '1', cx: 10, cy: 10, r: 7, fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.7 }),
              h('path', { key: '2', d: 'M10 6.5V10l2.5 1.5', stroke: c, strokeWidth: 1.7, strokeLinecap: 'round' }),
            ];
          case 'searchDoc':
            return [
              h('circle', { key: '1', cx: 9, cy: 9, r: 5.5, fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.7 }),
              h('path', { key: '2', d: 'M13.5 13.5L17 17', stroke: c, strokeWidth: 1.8, strokeLinecap: 'round' }),
            ];
          case 'inbox':
            return [
              h('path', { key: '1', d: 'M3 12l2-7h10l2 7v5H3v-5z', fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6, strokeLinejoin: 'round' }),
              h('path', { key: '2', d: 'M3 12h4l1.5 2h3L13 12h4', stroke: c, strokeWidth: 1.5 }),
            ];
          case 'clipboard':
            return [
              h('rect', { key: '1', x: 5, y: 4, width: 10, height: 13, rx: 2, fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6 }),
              h('path', { key: '2', d: 'M8 4V3h4v1M7.5 10l2 2 3.5-3.5', stroke: c, strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
            ];
          case 'shield':
            return [
              h('path', { key: '1', d: 'M10 2.5L16.5 5v5c0 4.2-2.8 6.8-6.5 7.8C6.3 16.8 3.5 14.2 3.5 10V5L10 2.5z', fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6 }),
              h('path', { key: '2', d: 'M7.5 10l1.8 1.8 3.5-3.5', stroke: c, strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
            ];
          case 'gear':
            return [
              h('circle', { key: '1', cx: 10, cy: 10, r: 3, fill: c, fillOpacity: 0.24, stroke: c, strokeWidth: 1.6 }),
              h('path', { key: '2', d: 'M10 3v2M10 15v2M3 10h2M15 10h2M5.1 5.1l1.4 1.4M13.5 13.5l1.4 1.4M14.9 5.1l-1.4 1.4M6.5 13.5l-1.4 1.4', stroke: c, strokeWidth: 1.5, strokeLinecap: 'round' }),
            ];
          case 'rocket':
            return [
              h('path', { key: '1', d: 'M10 3c3.5 1.5 5 5 5 8.5l-2.5 2.5h-5L5 11.5C5 8 6.5 4.5 10 3z', fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6, strokeLinejoin: 'round' }),
              h('circle', { key: '2', cx: 10, cy: 9, r: 1.4, fill: c }),
            ];
          case 'calendar':
            return [
              h('rect', { key: '1', x: 3.5, y: 4.5, width: 13, height: 12, rx: 2, fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6 }),
              h('path', { key: '2', d: 'M7 3v3M13 3v3M3.5 8.5h13', stroke: c, strokeWidth: 1.6, strokeLinecap: 'round' }),
            ];
          case 'plane':
            return [h('path', { key: '1', d: 'M16.5 4.5L3.5 9.5l4.5 2 2 4.5 6.5-11.5z', fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6, strokeLinejoin: 'round' })];
          case 'flame':
            return [h('path', { key: '1', d: 'M10.5 3c1.5 2.5 4.5 4.2 4.5 8a5 5 0 0 1-10 0c0-2.2 1.2-4 2.5-5.2-.2 1.5.8 2.4 1.8 2.4.8 0 1.2-.8 1.2-2.2V3z', fill: c, fillOpacity: 0.2, stroke: c, strokeWidth: 1.6, strokeLinejoin: 'round' })];
          case 'refresh':
            return [
              h('path', { key: '1', d: 'M4.5 9.5A5.5 5.5 0 0 1 14 6l1.5 1.5M15.5 10.5A5.5 5.5 0 0 1 6 14l-1.5-1.5', stroke: c, strokeWidth: 1.7, strokeLinecap: 'round' }),
              h('circle', { key: '2', cx: 10, cy: 10, r: 2.2, fill: c, fillOpacity: 0.22 }),
            ];
          case 'radio':
            return [
              h('circle', { key: '1', cx: 10, cy: 10, r: 2.2, fill: c }),
              h('path', { key: '2', d: 'M6.2 6.2a5.4 5.4 0 0 0 0 7.6M13.8 6.2a5.4 5.4 0 0 1 0 7.6M3.8 3.8a8.8 8.8 0 0 0 0 12.4M16.2 3.8a8.8 8.8 0 0 1 0 12.4', stroke: c, strokeWidth: 1.5, strokeLinecap: 'round' }),
            ];
          case 'folderProj':
            return [h('path', { key: '1', d: 'M3 6a2 2 0 0 1 2-2h3.5l1.8 2H15a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6z', fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.7 })];
          case 'filePlus':
            return [
              h('rect', { key: '1', x: 4.5, y: 3, width: 11, height: 14, rx: 2, fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6 }),
              h('path', { key: '2', d: 'M10 7.5v5M7.5 10h5', stroke: c, strokeWidth: 1.6, strokeLinecap: 'round' }),
            ];
          case 'compass':
            return [
              h('circle', { key: '1', cx: 10, cy: 10, r: 6.8, fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6 }),
              h('polygon', { key: '2', points: '12.5,7.5 11,11 7.5,12.5 9,9', fill: c }),
            ];
          case 'codeBox':
            return [
              h('rect', { key: '1', x: 3.5, y: 4, width: 13, height: 12, rx: 2, fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6 }),
              h('path', { key: '2', d: 'M8 8l-2 2 2 2M12 8l2 2-2 2', stroke: c, strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
            ];
          case 'flask':
            return [h('path', { key: '1', d: 'M8 3h4M9 3v4.5L5.5 14.5A1.5 1.5 0 0 0 6.8 16.5h6.4a1.5 1.5 0 0 0 1.3-2L11 7.5V3', fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6, strokeLinejoin: 'round' })];
          case 'checkCircle':
            return [
              h('circle', { key: '1', cx: 10, cy: 10, r: 6.8, fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.6 }),
              h('path', { key: '2', d: 'M7.2 10.2l1.9 1.9 3.8-4', stroke: c, strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
            ];
          case 'repeat':
            return [
              h('path', { key: '1', d: 'M4 8h11l-2.5-2.5M16 12H5l2.5 2.5', stroke: c, strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' }),
              h('rect', { key: '2', x: 6, y: 8, width: 8, height: 4, rx: 1, fill: c, fillOpacity: 0.18 }),
            ];
          case 'flag':
            return [h('path', { key: '1', d: 'M5 3v14M5 4h9.5l-1.8 3 1.8 3H5', fill: c, fillOpacity: 0.2, stroke: c, strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round' })];
          case 'docTotal':
          default:
            return [
              h('rect', { key: '1', x: 4, y: 3, width: 12, height: 15, rx: 2, fill: c, fillOpacity: 0.18, stroke: c, strokeWidth: 1.7 }),
              h('path', { key: '2', d: 'M8 7h5M8 11h5M8 15h3', stroke: c, strokeWidth: 1.6, strokeLinecap: 'round' }),
            ];
        }
      })();
      return h('svg', { width: size, height: size, viewBox: '0 0 20 20', fill: 'none', 'aria-hidden': 'true' }, ...body);
    }

    const BOARD_LABELS = {
      requirement: '需求进展',
      implementation: '实施进展',
      project: '项目进展',
    };

    const DOMAIN_TABS = [
      { key: 'requirement', label: '需求', phase1: true, exposed: true },
      { key: 'project', label: '项目', phase1: false, exposed: false },
      { key: 'dev', label: '研发', phase1: true, exposed: true },
      { key: 'test', label: '测试', phase1: false, exposed: false },
      { key: 'delivery', label: '交付', phase1: false, exposed: true },
      { key: 'insight', label: '洞察', phase1: false, exposed: true },
    ];
    const IMPLEMENTED_DOMAINS = Object.freeze(DOMAIN_TABS.filter((d) => d.phase1).map((d) => d.key));
    const EXPOSED_DOMAINS = Object.freeze(DOMAIN_TABS.filter((d) => d.exposed).map((d) => d.key));

    const ROLE_LABELS = {
      req_mgr: '需求经理',
      biz_mgr: '业务经理',
      dev_owner: '研发负责',
      tech_lead: '技术主管',
      custom: '自定义',
    };

    function formatNullable(val) {
      return val === null || val === undefined || val === '' ? '--' : String(val);
    }

    // §2.5 Brand UI Labels Reactive Store
    const DEFAULT_BRAND_LABELS = Object.freeze({
      workbenchTitle: 'DOP 工作台',
      dopPlatformName: 'DOP',
      rdpPlatformName: 'RDP',
    });

    function createBrandStore() {
      let current = DEFAULT_BRAND_LABELS;
      const listeners = new Set();
      return {
        get: () => current,
        update(nextLabels) {
          if (!nextLabels || typeof nextLabels !== 'object') return;
          const merged = {
            workbenchTitle: typeof nextLabels.workbenchTitle === 'string' && nextLabels.workbenchTitle.trim()
              ? nextLabels.workbenchTitle.trim()
              : current.workbenchTitle,
            dopPlatformName: typeof nextLabels.dopPlatformName === 'string' && nextLabels.dopPlatformName.trim()
              ? nextLabels.dopPlatformName.trim()
              : current.dopPlatformName,
            rdpPlatformName: typeof nextLabels.rdpPlatformName === 'string' && nextLabels.rdpPlatformName.trim()
              ? nextLabels.rdpPlatformName.trim()
              : current.rdpPlatformName,
          };
          if (
            merged.workbenchTitle === current.workbenchTitle
            && merged.dopPlatformName === current.dopPlatformName
            && merged.rdpPlatformName === current.rdpPlatformName
          ) {
            return;
          }
          current = Object.freeze(merged);
          for (const fn of listeners) {
            try {
              fn(current);
            } catch {
              // ignore
            }
          }
        },
        subscribe(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      };
    }

    const brandStore = createBrandStore();

    function useBrandLabels() {
      const [labels, setLabels] = useState(brandStore.get);
      useEffect(() => brandStore.subscribe(setLabels), []);
      return labels;
    }

    // §3 Same-Origin HTTP Client
    async function apiRequest(subPath, { method = 'GET', query = null, body = undefined, signal } = {}) {
      const params = new URLSearchParams();
      if (query && typeof query === 'object') {
        for (const [k, v] of Object.entries(query)) {
          if (v === undefined || v === null || v === '') continue;
          params.set(k, String(v));
        }
      }
      const qs = params.toString();
      const url = `${API_PREFIX}${subPath}${qs ? `?${qs}` : ''}`;
      const headers = {
        [REQUEST_HEADER]: '1',
        accept: 'application/json',
      };
      const init = { method, headers, credentials: 'same-origin' };
      if (signal) init.signal = signal;
      if (body !== undefined) {
        headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const fetchFn = globalThis.fetch;
      if (typeof fetchFn !== 'function') {
        throw new Error('Browser fetch is unavailable');
      }
      const res = await fetchFn(url, init);
      const data = await res.json().catch(() => null);
      if (!res.ok || (data && data.ok === false)) {
        const msg = data?.error?.message || `HTTP ${res.status}`;
        const err = new Error(msg);
        err.code = data?.error?.code || 'HTTP_ERROR';
        err.httpStatus = res.status;
        throw err;
      }
      return data;
    }

    const workbenchApi = {
      getBootstrap: (opts = {}) => apiRequest('/bootstrap', opts),
      getConfig: (opts = {}) => apiRequest('/config', opts),
      updateConfig: (body, opts = {}) => apiRequest('/config', { ...opts, method: 'PUT', body }),
      getSummary: (query, opts = {}) => apiRequest('/summary', { ...opts, query }),
      listTodos: (query, opts = {}) => apiRequest('/todos', { ...opts, query }),
      listProcessConfigs: (opts = {}) => apiRequest('/todos/process-configs', opts),
      getRequirements: (query, opts = {}) => apiRequest('/requirements', { ...opts, query }),
      getDevStories: (query, opts = {}) => apiRequest('/dev/stories', { ...opts, query }),
      getDevStoryChanges: (storyId, opts = {}) =>
        apiRequest(`/dev/stories/${encodeURIComponent(String(storyId ?? ''))}/changes`, opts),
      getDevChangeDetail: (changeId, query = null, opts = {}) =>
        apiRequest(`/dev/changes/${encodeURIComponent(String(changeId ?? ''))}/detail`, { ...opts, query }),
      listMyReqDocs: (query, opts = {}) => apiRequest('/rmp/my-docs', { ...opts, query }),
      listProposableOaDocs: (query, opts = {}) => apiRequest('/rmp/oa/proposable', { ...opts, query }),
      submitOaProposal: (body, opts = {}) => apiRequest('/rmp/oa/propose', { ...opts, method: 'POST', body }),
      getRmpUploadMeta: (opts = {}) => apiRequest('/rmp/upload-meta', opts),
      async uploadBusinessReqDoc({ file, fileName, folderId = '', aiDocFlag = false, docTitle = '', signal } = {}) {
        const fetchFn = globalThis.fetch;
        if (typeof fetchFn !== 'function') {
          throw new Error('Browser fetch is unavailable');
        }
        const params = new URLSearchParams();
        if (fileName) params.set('fileName', String(fileName));
        if (folderId) params.set('folderId', String(folderId));
        if (aiDocFlag) params.set('aiDocFlag', '1');
        if (docTitle) params.set('docTitle', String(docTitle));
        const qs = params.toString();
        const url = `${API_PREFIX}/rmp/docs/upload${qs ? `?${qs}` : ''}`;
        const init = {
          method: 'POST',
          headers: {
            [REQUEST_HEADER]: '1',
            'content-type': 'application/octet-stream',
          },
          body: file,
          credentials: 'same-origin',
        };
        if (signal) init.signal = signal;
        const res = await fetchFn(url, init);
        const data = typeof res.json === 'function' ? await res.json().catch(() => null) : null;
        if (!res.ok || data?.ok === false) {
          const msg = data?.error?.message || `HTTP ${res.status}`;
          const err = new Error(msg);
          err.code = data?.error?.code || 'HTTP_ERROR';
          err.httpStatus = res.status;
          throw err;
        }
        return data;
      },
      uploadDeliverableToRdp: (deliveryId, body = {}, opts = {}) =>
        apiRequest(`/deliverables/${encodeURIComponent(String(deliveryId ?? ''))}/upload-rdp`, {
          ...opts,
          method: 'POST',
          body,
        }),
      getRmpDocVersions: (docId, opts = {}) =>
        apiRequest(`/rmp/docs/${encodeURIComponent(String(docId ?? ''))}/versions`, opts),
      publishRmpDocVersion: (docId, body = {}, opts = {}) =>
        apiRequest(`/rmp/docs/${encodeURIComponent(String(docId ?? ''))}/publish`, {
          ...opts,
          method: 'POST',
          body,
        }),
      listTemplates: (opts = {}) => apiRequest('/templates', opts),
      listRequirementAttachments: (requirementId, opts = {}) =>
        apiRequest(`/requirements/${encodeURIComponent(String(requirementId ?? ''))}/attachments`, opts),
      searchRmpDocs: (query, opts = {}) => apiRequest('/rmp/docs', { ...opts, query }),
      getRmpOutline: (query, opts = {}) => apiRequest('/rmp/outline', { ...opts, query }),
      buildPrompt: (body, opts = {}) => apiRequest('/prompt/build', { ...opts, method: 'POST', body }),
      savePreferences: (body, opts = {}) => apiRequest('/preferences', { ...opts, method: 'PUT', body }),
      listDocgenSessions: (opts = {}) => apiRequest('/docgen/sessions', opts),
      createDocgenSession: (body, opts = {}) => apiRequest('/docgen/sessions', { ...opts, method: 'POST', body }),
      getDocgenSession: (sessionId = 'latest', query = null, opts = {}) =>
        apiRequest(`/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}`, { ...opts, query }),
      setDocgenAnalysis: (sessionId, body, opts = {}) =>
        apiRequest(`/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/analysis`, { ...opts, method: 'PUT', body }),
      updateDocgenOutline: (sessionId, body, opts = {}) =>
        apiRequest(`/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/outline`, { ...opts, method: 'PUT', body }),
      saveDocgenSection: (sessionId, scope, sectionId, body, opts = {}) =>
        apiRequest(
          `/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/sections/${encodeURIComponent(String(scope || 'chapter'))}/${encodeURIComponent(String(sectionId || ''))}`,
          { ...opts, method: 'PUT', body },
        ),
      saveManualDocgenChapter: (sessionId, chapterId, body, opts = {}) =>
        apiRequest(
          `/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/chapters/${encodeURIComponent(String(chapterId || ''))}`,
          { ...opts, method: 'PUT', body },
        ),
      buildDocgenStepTransition: (sessionId, body, opts = {}) =>
        apiRequest(`/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/step-transition`, { ...opts, method: 'POST', body }),
      buildDocgenChapterAction: (sessionId, body, opts = {}) =>
        apiRequest(`/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/chapter-action`, { ...opts, method: 'POST', body }),
      applyDocgenRevision: (sessionId, scope, sectionId, body = {}, opts = {}) =>
        apiRequest(
          `/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/revisions/${encodeURIComponent(String(scope || 'chapter'))}/${encodeURIComponent(String(sectionId || ''))}/apply`,
          { ...opts, method: 'POST', body },
        ),
      dismissDocgenRevision: (sessionId, scope, sectionId, opts = {}) =>
        apiRequest(
          `/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/revisions/${encodeURIComponent(String(scope || 'chapter'))}/${encodeURIComponent(String(sectionId || ''))}/dismiss`,
          { ...opts, method: 'POST', body: {} },
        ),
      getStorySplitContext: (requirementId, query = null, opts = {}) =>
        apiRequest(`/requirements/${encodeURIComponent(String(requirementId ?? ''))}/story-split-context`, { ...opts, query }),
      listUamTeams: (opts = {}) => apiRequest('/uam/teams', opts),
      listUamTeamUsers: (teamId, opts = {}) =>
        apiRequest(`/uam/teams/${encodeURIComponent(String(teamId ?? ''))}/users`, opts),
      searchUamUsers: (query, opts = {}) => apiRequest('/uam/members/search', { ...opts, query }),
      listUamUserTeams: (loginCode, opts = {}) =>
        apiRequest(`/uam/members/${encodeURIComponent(String(loginCode ?? ''))}/teams`, opts),
      getStorygenSession: (sessionId = 'latest', query = null, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}`, { ...opts, query }),
      updateStorygenContext: (sessionId, body, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/context`, { ...opts, method: 'PUT', body }),
      buildStorygenStepTransition: (sessionId, body, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/step-transition`, { ...opts, method: 'POST', body }),
      buildStorygenStoryAction: (sessionId, body, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/story-action`, { ...opts, method: 'POST', body }),
      addManualStorygenStory: (sessionId, body = {}, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/stories`, { ...opts, method: 'POST', body }),
      saveManualStorygenStory: (sessionId, storyKey, body, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/stories/${encodeURIComponent(String(storyKey || ''))}`, { ...opts, method: 'PUT', body }),
      removeStorygenStory: (sessionId, storyKey, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/stories/${encodeURIComponent(String(storyKey || ''))}`, { ...opts, method: 'DELETE' }),
      batchAssignStorygenSchedule: (sessionId, body, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/batch-assign`, { ...opts, method: 'POST', body }),
      applyStorygenRevision: (sessionId, storyKey, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/revisions/${encodeURIComponent(String(storyKey || ''))}/apply`, { ...opts, method: 'POST', body: {} }),
      dismissStorygenRevision: (sessionId, storyKey, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/revisions/${encodeURIComponent(String(storyKey || ''))}/dismiss`, { ...opts, method: 'POST', body: {} }),
      precheckStorygenSession: (sessionId, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/precheck`, { ...opts, method: 'POST', body: {} }),
      commitStorygenSession: (sessionId, body = {}, opts = {}) =>
        apiRequest(`/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/commit`, { ...opts, method: 'POST', body }),
      async uploadStorygenImage(sessionId, storyKey, { file, fileName = '', caption = '', signal } = {}) {
        const fetchFn = globalThis.fetch;
        if (typeof fetchFn !== 'function') throw new Error('Browser fetch is unavailable');
        const params = new URLSearchParams();
        if (fileName) params.set('fileName', String(fileName));
        if (caption) params.set('caption', String(caption));
        const qs = params.toString();
        const url = `${API_PREFIX}/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/stories/${encodeURIComponent(String(storyKey || ''))}/images${qs ? `?${qs}` : ''}`;
        const init = {
          method: 'POST',
          headers: {
            [REQUEST_HEADER]: '1',
            'content-type': 'application/octet-stream',
          },
          body: file,
          credentials: 'same-origin',
        };
        if (signal) init.signal = signal;
        const res = await fetchFn(url, init);
        const data = typeof res.json === 'function' ? await res.json().catch(() => null) : null;
        if (!res.ok || data?.ok === false) {
          const err = new Error(data?.error?.message || `HTTP ${res.status}`);
          err.code = data?.error?.code || 'HTTP_ERROR';
          throw err;
        }
        return data;
      },
      removeStorygenImage: (sessionId, storyKey, imageId, opts = {}) =>
        apiRequest(
          `/storygen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/stories/${encodeURIComponent(String(storyKey || ''))}/images/${encodeURIComponent(String(imageId || ''))}`,
          { ...opts, method: 'DELETE' },
        ),
      async uploadDocgenAsset(sessionId, { file, fileName = '', caption = '', signal } = {}) {
        const fetchFn = globalThis.fetch;
        if (typeof fetchFn !== 'function') throw new Error('Browser fetch is unavailable');
        const params = new URLSearchParams();
        if (fileName) params.set('fileName', String(fileName));
        if (caption) params.set('caption', String(caption));
        const qs = params.toString();
        const url = `${API_PREFIX}/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/assets${qs ? `?${qs}` : ''}`;
        const init = {
          method: 'POST',
          headers: {
            [REQUEST_HEADER]: '1',
            'content-type': 'application/octet-stream',
          },
          body: file,
          credentials: 'same-origin',
        };
        if (signal) init.signal = signal;
        const res = await fetchFn(url, init);
        const data = typeof res.json === 'function' ? await res.json().catch(() => null) : null;
        if (!res.ok || data?.ok === false) {
          const err = new Error(data?.error?.message || `HTTP ${res.status}`);
          err.code = data?.error?.code || 'HTTP_ERROR';
          throw err;
        }
        return data;
      },
      async fetchDocgenAssetBlobUrl(sessionId, assetId, { signal } = {}) {
        const fetchFn = globalThis.fetch;
        if (typeof fetchFn !== 'function') return '';
        const url = `${API_PREFIX}/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/assets/${encodeURIComponent(String(assetId || ''))}`;
        const init = {
          method: 'GET',
          headers: { [REQUEST_HEADER]: '1' },
          credentials: 'same-origin',
        };
        if (signal) init.signal = signal;
        const res = await fetchFn(url, init);
        if (!res.ok || typeof res.blob !== 'function') return '';
        const blob = await res.blob();
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          return URL.createObjectURL(blob);
        }
        return '';
      },
      renderDocgenSession: (sessionId, body = {}, opts = {}) =>
        apiRequest(`/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/render`, { ...opts, method: 'POST', body }),
      listRdpFolders: (opts = {}) => apiRequest('/rdp/folders', opts),
      landDocgenSessionToRdp: (sessionId, body, opts = {}) =>
        apiRequest(`/docgen/sessions/${encodeURIComponent(String(sessionId || 'latest'))}/land-rdp`, { ...opts, method: 'POST', body }),
      resolveItsmOpenUrl: (wjbiid, opts = {}) => apiRequest('/itsm/open-url', { ...opts, query: { wjbiid } }),
      async downloadDeliverableBlob(deliveryId, { signal } = {}) {
        const fetchFn = globalThis.fetch;
        if (typeof fetchFn !== 'function') {
          throw new Error('Browser fetch is unavailable');
        }
        const url = `${API_PREFIX}/deliverables/${encodeURIComponent(String(deliveryId ?? ''))}/download`;
        const init = {
          method: 'GET',
          headers: { [REQUEST_HEADER]: '1' },
          credentials: 'same-origin',
        };
        if (signal) init.signal = signal;
        const res = await fetchFn(url, init);
        if (!res.ok) {
          const errJson = typeof res.json === 'function' ? await res.json().catch(() => null) : null;
          const msg = errJson?.error?.message || `HTTP ${res.status}`;
          const err = new Error(msg);
          err.code = errJson?.error?.code || 'HTTP_ERROR';
          err.httpStatus = res.status;
          throw err;
        }
        const blob = typeof res.blob === 'function' ? await res.blob() : null;
        if (!blob) {
          throw new Error('响应不支持 Blob 下载');
        }
        const contentDisposition = typeof res.headers?.get === 'function'
          ? (res.headers.get('content-disposition') || '')
          : '';
        return { blob, contentDisposition };
      },
      /**
       * 读取 `@heluo/forge-plugin-devops` 同源变更提示词模板，与输入区下拉「插入变更提示词」共用唯一真源。
       */
      async getDevopsChangePromptTemplate({ signal } = {}) {
        const fetchFn = globalThis.fetch;
        if (typeof fetchFn !== 'function') {
          return { ok: false, code: 'unreachable', message: '浏览器 fetch 不可用，无法读取变更提示词模板' };
        }
        let res;
        try {
          res = await fetchFn('/api/forge-devops/prompt', {
            method: 'GET',
            headers: { accept: 'application/json' },
            credentials: 'same-origin',
            cache: 'no-store',
            ...(signal ? { signal } : {}),
          });
        } catch (err) {
          if (err?.name === 'AbortError') return { ok: false, code: 'aborted', message: '' };
          return {
            ok: false,
            code: 'unreachable',
            message: '未能连接到企业 DevOps 插件提示词服务，请确认 @heluo/forge-plugin-devops 已安装并启用。',
          };
        }
        const payload = typeof res.json === 'function' ? await res.json().catch(() => null) : null;
        if (res.status === 404 || res.status === 503) {
          return {
            ok: false,
            code: 'plugin-unavailable',
            message: '未检测到企业 DevOps 插件（@heluo/forge-plugin-devops）或变更提示词服务未就绪，请先安装并启用后再试。',
          };
        }
        if (!res.ok || !payload || payload.ok !== true || typeof payload.template !== 'string' || !payload.template.trim()) {
          return {
            ok: false,
            code: 'failed',
            message: payload?.message || '变更提示词模板读取失败，请确认企业 DevOps 插件配置正常。',
          };
        }
        return {
          ok: true,
          template: payload.template,
          placeholder: typeof payload.placeholder === 'string' && payload.placeholder ? payload.placeholder : '{code}',
          source: payload.source === 'config' ? 'config' : 'default',
        };
      },
    };

    // §4 Host Conversation Draft Bridge
    /**
     * 通用「新会话来源页面承接表」：
     * 任意工作台入口通过 writeDraftInNewSession 开启新会话时，可登记来源视图、是否自动收起顶部进展板
     * 及待发送引导提示，确保新会话右侧工作台挂载时精准回到来源页面并提示用户核对提示词后点击发送。
     */
    const SESSION_HANDOFF_TTL_MS = 120 * 1000;
    const sessionHandoffMap = new Map();

    function registerSessionHandoff(targetSessionId, spec) {
      if (!spec || typeof spec !== 'object') return;
      const nowMs = Date.now();
      for (const [k, v] of sessionHandoffMap.entries()) {
        if (!v || nowMs - v.createdAtMs > SESSION_HANDOFF_TTL_MS) {
          sessionHandoffMap.delete(k);
        }
      }
      const key = String(targetSessionId ?? '').trim() || '__next__';
      const normalizedStorySplitTarget = spec.storySplitTarget && typeof spec.storySplitTarget === 'object'
        ? {
          requirementId: String(spec.storySplitTarget.requirementId ?? '').trim(),
          requirementNo: String(spec.storySplitTarget.requirementNo ?? '').trim(),
          requirementName: String(spec.storySplitTarget.requirementName ?? '').trim(),
          step: String(spec.storySplitTarget.step ?? '').trim() || 'context',
        }
        : null;
      // 通用透传子页面承接上下文，禁止白名单漏丢新增子工作区的定位字段（见 DSH 插件高阶规范 P13）
      sessionHandoffMap.set(key, {
        ...spec,
        domain: spec.domain || 'requirement',
        subTab: spec.subTab || 'docs',
        openDocgenWorkspace: normalizedStorySplitTarget ? false : Boolean(spec.openDocgenWorkspace),
        storySplitTarget: normalizedStorySplitTarget,
        docgenSessionId: String(spec.docgenSessionId ?? '').trim(),
        docgenStep: String(spec.docgenStep ?? '').trim(),
        collapseProgress: spec.collapseProgress !== false,
        awaitingSendTip: String(spec.awaitingSendTip ?? '').trim()
          || '提示词已填入左侧对话框，请查看提示词并点击发送开始对话。',
        createdAtMs: nowMs,
      });
    }

    function consumeSessionHandoff(currentSessionId) {
      const nowMs = Date.now();
      const cleanId = String(currentSessionId ?? '').trim();
      const lookupKeys = cleanId ? [cleanId, '__next__'] : ['__next__'];
      for (const key of lookupKeys) {
        const entry = sessionHandoffMap.get(key);
        if (!entry) continue;
        sessionHandoffMap.delete(key);
        if (nowMs - entry.createdAtMs <= SESSION_HANDOFF_TTL_MS) {
          return entry;
        }
      }
      return null;
    }

    // 按 sessionId 持久保存工作台视图状态：当用户点开 .md 文件等其他右侧页签导致工作台临时卸载、
    // 再切回工作台重新挂载时，自动还原回「智能生成业需文档」与原步骤，不重置回首页。
    const MAX_UI_STATE_SESSIONS = 30;
    const workbenchUiStateBySession = new Map();

    function uiStateKeyOf(sessionId) {
      return String(sessionId ?? '').trim() || '__default__';
    }

    function readSessionUiState(sessionId) {
      return workbenchUiStateBySession.get(uiStateKeyOf(sessionId)) || null;
    }

    function writeSessionUiState(sessionId, patch) {
      if (!patch || typeof patch !== 'object') return;
      const key = uiStateKeyOf(sessionId);
      const prev = workbenchUiStateBySession.get(key) || {};
      workbenchUiStateBySession.delete(key);
      workbenchUiStateBySession.set(key, { ...prev, ...patch, updatedAtMs: Date.now() });
      while (workbenchUiStateBySession.size > MAX_UI_STATE_SESSIONS) {
        const oldest = workbenchUiStateBySession.keys().next().value;
        workbenchUiStateBySession.delete(oldest);
      }
    }

    function sanitizePortalHref(rawUrl) {
      if (typeof rawUrl !== 'string' || rawUrl.trim() === '') return '';
      const trimmed = rawUrl.trim();
      if (typeof URL === 'function') {
        try {
          const baseOrigin = typeof globalThis.location?.origin === 'string' && globalThis.location.origin !== 'null'
            ? globalThis.location.origin
            : undefined;
          const parsed = new URL(trimmed, baseOrigin);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
          if (parsed.username !== '' || parsed.password !== '') return '';
          return parsed.toString();
        } catch {
          return '';
        }
      }
      return /^https?:\/\/[^@\s]+$/iu.test(trimmed) ? trimmed : '';
    }

    function openExternalUrl(rawUrl) {
      const safeUrl = sanitizePortalHref(rawUrl);
      if (!safeUrl) return false;
      const win = globalThis.window ?? globalThis;
      if (win && typeof win.open === 'function') {
        win.open(safeUrl, '_blank', 'noopener,noreferrer');
        return true;
      }
      return false;
    }

    function resolveTargetWorkspaceId(workspacesSvc, sessionsSvc, currentSessionId) {
      const wsList = workspacesSvc?.list?.getSnapshot?.();
      const items = Array.isArray(wsList?.items) ? wsList.items : [];
      if (items.length === 0) return null;
      if (currentSessionId) {
        const matched = items.find((w) => Array.isArray(w?.sessionIds) && w.sessionIds.includes(currentSessionId));
        if (matched?.workspaceId) return matched.workspaceId;
      }
      const sessById = sessionsSvc?.list?.getSnapshot?.()?.byId ?? {};
      let bestId = null;
      let bestTime = Number.NEGATIVE_INFINITY;
      for (const w of items) {
        if (!w?.workspaceId) continue;
        let latest = Number.NEGATIVE_INFINITY;
        const sids = Array.isArray(w.sessionIds) ? w.sessionIds : [];
        for (const sid of sids) {
          const updatedAt = sessById[sid]?.updatedAt;
          if (Number.isFinite(updatedAt)) latest = Math.max(latest, updatedAt);
        }
        if (latest === Number.NEGATIVE_INFINITY && w.createdAt) {
          const parsed = Date.parse(w.createdAt);
          if (Number.isFinite(parsed)) latest = parsed;
        }
        if (bestId === null || latest > bestTime) {
          bestId = w.workspaceId;
          bestTime = latest;
        }
      }
      return bestId ?? items[0]?.workspaceId ?? null;
    }

    function attachFilesToSession(convSvc, binding, targetSessionId, face, files) {
      const fileList = Array.isArray(files) ? files.filter(Boolean) : [];
      if (fileList.length === 0) return { attachedCount: 0, warning: '' };
      if (!targetSessionId || typeof convSvc?.createDrafts !== 'function' || typeof face?.addAttachments !== 'function') {
        return {
          attachedCount: 0,
          warning: '当前宿主未暴露编程式附件挂载接口，请在输入框中手动拖入这批本地文件。',
        };
      }
      try {
        const ordinary = binding?.session?.getSnapshot?.()?.subagent == null;
        const drafts = convSvc.createDrafts(targetSessionId, fileList, ordinary);
        const ids = Array.isArray(drafts) ? drafts.map((d) => d.id).filter(Boolean) : [];
        if (ids.length === 0) {
          return { attachedCount: 0, warning: '未能创建本地文件草稿，请在输入框中手动拖入。' };
        }
        const accepted = face.addAttachments(ids);
        if (!accepted) {
          convSvc.releaseDraftAttachments?.(drafts);
          return { attachedCount: 0, warning: '目标会话输入框当前忙碌，请稍后手动拖入附件。' };
        }
        return { attachedCount: ids.length, warning: '' };
      } catch (err) {
        return {
          attachedCount: 0,
          warning: err?.message ? `部分附件未能自动带入（${err.message}），请手动拖入。` : '附件自动带入失败，请手动拖入。',
        };
      }
    }

    function resolveDraftBridge(ctxOrOptions, actxArg = null) {
      const isOpts = ctxOrOptions && typeof ctxOrOptions === 'object'
        && (
          'ctx' in ctxOrOptions
          || 'sessionId' in ctxOrOptions
          || 'conversation' in ctxOrOptions
          || 'sessions' in ctxOrOptions
          || 'uiWorkspace' in ctxOrOptions
          || 'workspaces' in ctxOrOptions
        );
      const ctx = isOpts ? ctxOrOptions.ctx : ctxOrOptions;
      const convSvc = (isOpts ? ctxOrOptions.conversation : null) ?? ctx?.conversation ?? null;
      const sessSvc = (isOpts ? ctxOrOptions.sessions : null) ?? ctx?.sessions ?? null;
      const uiWorkspaceSvc = (isOpts ? ctxOrOptions.uiWorkspace : null) ?? ctx?.uiWorkspace ?? ctx?.get?.('uiWorkspace') ?? null;
      const workspacesSvc = (isOpts ? ctxOrOptions.workspaces : null) ?? ctx?.workspaces ?? ctx?.get?.('workspaces') ?? null;
      const onNewSessionOpened = isOpts && typeof ctxOrOptions.onNewSessionOpened === 'function'
        ? ctxOrOptions.onNewSessionOpened
        : null;
      const sessionId = isOpts ? ctxOrOptions.sessionId : null;
      const resolver = convSvc?.input ?? ctx?.sessionInput ?? null;

      let face = null;
      let currentBinding = null;
      if (resolver && typeof resolver.for === 'function') {
        if (sessionId && typeof sessSvc?.binding === 'function') {
          try {
            currentBinding = sessSvc.binding(sessionId);
            if (currentBinding?.ctx) {
              face = resolver.for(currentBinding.ctx);
            }
          } catch {
            face = null;
          }
        }
        if (!face && actxArg) {
          try {
            face = resolver.for(actxArg);
          } catch {
            face = null;
          }
        }
      } else if (resolver && typeof resolver.setDraft === 'function') {
        face = resolver;
      }

      const canSetDraft = Boolean(face && typeof face.setDraft === 'function');
      const canAppendDraft = Boolean(canSetDraft && typeof face.state?.getSnapshot === 'function');
      const canOpenNewSession = Boolean(
        uiWorkspaceSvc
        && (typeof uiWorkspaceSvc.openWorkspace === 'function' || typeof uiWorkspaceSvc.startSession === 'function'),
      );
      const canAttachFiles = Boolean(convSvc && typeof convSvc.createDrafts === 'function');

      const resolveLiveContext = () => {
        let liveBinding = currentBinding;
        let liveFace = face;
        if ((!liveBinding || !liveFace) && resolver && typeof resolver.for === 'function') {
          if (!liveBinding && sessionId && typeof sessSvc?.binding === 'function') {
            try {
              liveBinding = sessSvc.binding(sessionId);
            } catch {
              liveBinding = null;
            }
          }
          if (!liveFace && liveBinding?.ctx) {
            try {
              liveFace = resolver.for(liveBinding.ctx);
            } catch {
              liveFace = null;
            }
          }
          if (!liveFace && actxArg) {
            try {
              liveFace = resolver.for(actxArg);
            } catch {
              liveFace = null;
            }
          }
        }
        return { liveBinding, liveFace };
      };

      const ACTIVE_SESSION_STATES = new Set([
        'running',
        'streaming',
        'busy',
        'generating',
        'thinking',
        'responding',
        'in_progress',
      ]);

      const readDraftText = (targetFace) => {
        if (!targetFace) return null;
        try {
          const snap = typeof targetFace.state?.getSnapshot === 'function'
            ? targetFace.state.getSnapshot()
            : null;
          if (snap && typeof snap.draft === 'string') return snap.draft;
          if (typeof targetFace.getDraft === 'function') {
            const val = targetFace.getDraft();
            if (typeof val === 'string') return val;
          }
        } catch {
          return null;
        }
        return null;
      };

      const readSessionSignal = (binding) => {
        try {
          const snap = typeof binding?.session?.getSnapshot === 'function'
            ? binding.session.getSnapshot()
            : null;
          if (!snap || typeof snap !== 'object') return null;
          const status = String(snap.status ?? snap.state ?? snap.phase ?? '').toLowerCase();
          const running = Boolean(
            ACTIVE_SESSION_STATES.has(status)
            || snap.streaming === true
            || snap.isStreaming === true
            || snap.running === true
            || snap.isRunning === true
            || snap.busy === true,
          );
          const msgCount = Array.isArray(snap.messages)
            ? snap.messages.length
            : (Array.isArray(snap.turns)
              ? snap.turns.length
              : (typeof snap.messageCount === 'number' ? snap.messageCount : null));
          return { running, msgCount };
        } catch {
          return null;
        }
      };

      return {
        canWriteDraft: canSetDraft,
        canAppendDraft,
        canOpenNewSession,
        canAttachFiles,
        watchDraftConsumed(onConsumed) {
          if (typeof onConsumed !== 'function') return () => {};
          let stopped = false;
          let sawNonEmptyDraft = false;
          let baselineSignal = null;
          let unsubFace = null;
          let unsubSession = null;
          let pollTimer = null;

          const cleanup = () => {
            if (stopped) return;
            stopped = true;
            if (pollTimer && typeof clearInterval === 'function') {
              clearInterval(pollTimer);
              pollTimer = null;
            }
            if (typeof unsubFace === 'function') {
              try { unsubFace(); } catch {}
              unsubFace = null;
            }
            if (typeof unsubSession === 'function') {
              try { unsubSession(); } catch {}
              unsubSession = null;
            }
          };

          const trigger = () => {
            if (stopped) return;
            cleanup();
            onConsumed();
          };

          const evaluate = () => {
            if (stopped) return;
            const { liveBinding, liveFace } = resolveLiveContext();
            if (!unsubFace && typeof liveFace?.state?.subscribe === 'function') {
              try {
                const off = liveFace.state.subscribe(() => evaluate());
                if (typeof off === 'function') unsubFace = off;
              } catch {}
            }
            if (!unsubSession && typeof liveBinding?.session?.subscribe === 'function') {
              try {
                const off = liveBinding.session.subscribe(() => evaluate());
                if (typeof off === 'function') unsubSession = off;
              } catch {}
            }
            const hasFaceSubOrUnneeded = Boolean(unsubFace || !liveFace?.state?.getSnapshot);
            const hasSessSubOrUnneeded = Boolean(unsubSession || !liveBinding?.session?.getSnapshot);
            if (pollTimer && (unsubFace || unsubSession) && hasFaceSubOrUnneeded && hasSessSubOrUnneeded && typeof clearInterval === 'function') {
              clearInterval(pollTimer);
              pollTimer = null;
            }

            const draftText = readDraftText(liveFace);
            if (typeof draftText === 'string') {
              if (draftText.trim().length > 0) {
                sawNonEmptyDraft = true;
              } else if (sawNonEmptyDraft) {
                trigger();
                return;
              }
            }

            const sig = readSessionSignal(liveBinding);
            if (sig) {
              if (!baselineSignal) {
                baselineSignal = sig;
              } else {
                const hasNewMessage = baselineSignal.msgCount !== null
                  && sig.msgCount !== null
                  && sig.msgCount > baselineSignal.msgCount;
                const enteredRunning = !baselineSignal.running && sig.running;
                if (hasNewMessage || enteredRunning) {
                  trigger();
                  return;
                }
              }
            }
          };

          evaluate();
          if (!stopped && (!unsubFace && !unsubSession) && typeof setInterval === 'function') {
            pollTimer = setInterval(evaluate, 250);
          }
          return cleanup;
        },
        writeDraft(promptText, mode = 'replace', files = []) {
          if (!canSetDraft) return { ok: false, target: 'unsupported' };
          let nextText = String(promptText ?? '');
          if (mode === 'append') {
            if (!canAppendDraft) {
              return { ok: false, target: 'append-unsupported' };
            }
            const currentDraft = String(face.state.getSnapshot()?.draft ?? '');
            if (currentDraft.trim() !== '') {
              nextText = `${currentDraft.replace(/\s+$/u, '')}\n\n${nextText}`;
            }
          }
          // 只写入草稿并聚焦输入框，一期严格绝不自动发送消息
          face.setDraft(nextText);
          const attOutcome = attachFilesToSession(convSvc, currentBinding, sessionId, face, files);
          if (typeof face.focus === 'function') face.focus();
          // 不调用宿主通知接口写入 info 提示，避免输入栏上方残留无法自动消失的持久状态灰条
          return {
            ok: true,
            target: 'draft',
            attachedCount: attOutcome.attachedCount,
            attachmentWarning: attOutcome.warning,
          };
        },
        async writeDraftInNewSession(promptText, files = [], handoffSpec = null) {
          if (!canOpenNewSession) {
            return { ok: false, target: 'new-session-unsupported', attachedCount: 0, attachmentWarning: '' };
          }
          const nextText = String(promptText ?? '');
          const fileList = Array.isArray(files) ? files.filter(Boolean) : [];
          if (typeof uiWorkspaceSvc.openWorkspace === 'function') {
            const targetWorkspaceId = resolveTargetWorkspaceId(workspacesSvc, sessSvc, sessionId);
            if (!targetWorkspaceId) {
              if (fileList.length === 0 && typeof uiWorkspaceSvc.startSession === 'function') {
                if (handoffSpec) registerSessionHandoff('__next__', handoffSpec);
                uiWorkspaceSvc.startSession(undefined, { prompt: nextText, whenDraftExists: 'replace' });
                if (onNewSessionOpened) onNewSessionOpened(null);
                return { ok: true, target: 'new-session', sessionId: null, attachedCount: 0, attachmentWarning: '' };
              }
              return {
                ok: false,
                target: 'workspace-missing',
                reason: '未检测到可用工作区，请先在左侧选择工作区，或改用「写入当前会话」/「复制提示词」。',
                attachedCount: 0,
                attachmentWarning: '',
              };
            }
            let openedSessionId = null;
            let attachedCount = 0;
            let attachmentWarning = '';
            try {
              await uiWorkspaceSvc.openWorkspace(targetWorkspaceId, (newSessionId) => {
                openedSessionId = newSessionId;
                if (handoffSpec) registerSessionHandoff(newSessionId, handoffSpec);
                const binding = typeof sessSvc?.binding === 'function' ? sessSvc.binding(newSessionId) : null;
                if (typeof resolver?.requestDraftInitialization === 'function' && binding) {
                  const initStatus = resolver.requestDraftInitialization(binding, {
                    prompt: nextText,
                    whenDraftExists: 'replace',
                  });
                  if (initStatus === 'blocked') {
                    throw new Error('新会话草稿初始化被阻塞');
                  }
                }
                const newFace = binding?.ctx && typeof resolver?.for === 'function'
                  ? resolver.for(binding.ctx)
                  : null;
                if (typeof resolver?.requestDraftInitialization !== 'function' && typeof newFace?.setDraft === 'function') {
                  newFace.setDraft(nextText);
                }
                if (fileList.length > 0) {
                  const attOutcome = attachFilesToSession(convSvc, binding, newSessionId, newFace, fileList);
                  attachedCount = attOutcome.attachedCount;
                  attachmentWarning = attOutcome.warning;
                }
                if (typeof newFace?.focus === 'function') newFace.focus();
                // 不调用宿主通知接口写入 info 提示，改为工作台自身 5 秒自动消失横幅提示
              });
            } catch (err) {
              return {
                ok: false,
                target: 'new-session-failed',
                reason: err?.message || '打开新会话失败',
                attachedCount: 0,
                attachmentWarning: '',
              };
            }
            if (!openedSessionId) {
              return {
                ok: false,
                target: 'new-session-callback-missed',
                reason: '宿主未能打开新会话草稿，请改用「写入当前会话」或「复制提示词」。',
                attachedCount: 0,
                attachmentWarning: '',
              };
            }
            if (onNewSessionOpened) onNewSessionOpened(openedSessionId);
            return {
              ok: true,
              target: 'new-session',
              sessionId: openedSessionId,
              attachedCount,
              attachmentWarning,
            };
          }

          if (handoffSpec) registerSessionHandoff('__next__', handoffSpec);
          uiWorkspaceSvc.startSession(undefined, { prompt: nextText, whenDraftExists: 'replace' });
          if (onNewSessionOpened) onNewSessionOpened(null);
          return {
            ok: true,
            target: 'new-session',
            sessionId: null,
            attachedCount: 0,
            attachmentWarning: fileList.length > 0
              ? '当前宿主仅支持打开新会话并写入文本，请在输入框中手动拖入本地附件。'
              : '',
          };
        },
      };
    }

    async function copyTextToClipboard(text) {
      const value = String(text ?? '');
      if (typeof globalThis.navigator?.clipboard?.writeText === 'function') {
        await globalThis.navigator.clipboard.writeText(value);
        return true;
      }
      if (typeof globalThis.document?.createElement === 'function') {
        const el = globalThis.document.createElement('textarea');
        el.value = value;
        el.setAttribute('readonly', 'readonly');
        el.style.position = 'fixed';
        el.style.opacity = '0';
        globalThis.document.body?.appendChild(el);
        el.select?.();
        const copied = Boolean(globalThis.document.execCommand?.('copy'));
        el.remove?.();
        if (copied) return true;
      }
      return false;
    }

    // §5 Progress Boards & Top Bar Components
    function LoadingSpinner({ small = false } = {}) {
      return h('span', {
        className: `heluo-wb-spinner${small ? ' sm' : ''}`,
        'aria-hidden': 'true',
      });
    }

    function LoadingBar({ text = '正在加载...', compact = false, testId = 'wb-loading-bar' } = {}) {
      return h(
        'div',
        {
          className: `heluo-wb-loading-bar${compact ? ' compact' : ''}`,
          role: 'status',
          'aria-live': 'polite',
          'data-testid': testId,
        },
        h(LoadingSpinner, { small: compact }),
        h('span', null, text),
      );
    }

    function makePortalClickProps(url, titleText) {
      const safe = sanitizePortalHref(url);
      if (!safe) return {};
      const dopName = brandStore.get().dopPlatformName || 'DOP';
      const trigger = () => openExternalUrl(safe);
      return {
        role: 'button',
        tabIndex: 0,
        title: titleText ? `${titleText}（点击打开 ${dopName} 页面）` : `点击打开 ${dopName} 页面`,
        onClick: trigger,
        onKeyDown: (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            trigger();
          }
        },
      };
    }

    function TodosPopover({ summary, onClose }) {
      const popoverRef = useRef(null);
      useDialogA11y({ open: true, onClose, busy: false, containerRef: popoverRef, trapFocus: false });
      useEffect(() => {
        if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
        const onDocMouseDown = (e) => {
          const target = e?.target;
          if (!target) return;
          if (popoverRef.current?.contains?.(target)) return;
          if (typeof target.closest === 'function' && target.closest('[data-testid="wb-todos-btn"]')) return;
          onClose?.();
        };
        document.addEventListener('mousedown', onDocMouseDown);
        return () => document.removeEventListener?.('mousedown', onDocMouseDown);
      }, [onClose]);

      const categories = useMemo(
        () => (summary?.todos?.categories ? Object.values(summary.todos.categories) : []),
        [summary],
      );
      const total = summary?.todos?.totalCount ?? 0;

      const defaultTabKey = useMemo(() => {
        const firstNonZero = categories.find((c) => Number(c?.count || 0) > 0);
        return firstNonZero?.key || categories[0]?.key || 'oldFlow';
      }, [categories]);

      const [activeTab, setActiveTab] = useState(defaultTabKey);
      const [tabData, setTabData] = useState({});
      const [searchInputs, setSearchInputs] = useState({});
      const [defKeyFilter, setDefKeyFilter] = useState('');
      const [processConfigs, setProcessConfigs] = useState([]);
      const processConfigsLoadedRef = useRef(false);

      useEffect(() => {
        if (categories.length > 0 && !categories.some((c) => c.key === activeTab)) {
          setActiveTab(defaultTabKey);
        }
      }, [categories, activeTab, defaultTabKey]);

      useEffect(() => {
        if (activeTab !== 'newFlow' || processConfigsLoadedRef.current) return;
        processConfigsLoadedRef.current = true;
        let cancelled = false;
        workbenchApi.listProcessConfigs()
          .then((res) => {
            if (!cancelled && Array.isArray(res?.items)) {
              setProcessConfigs(res.items);
            }
          })
          .catch(() => {
            // 流程类型下拉失败不阻塞新版流程列表
          });
        return () => {
          cancelled = true;
        };
      }, [activeTab]);

      const baseCat = categories.find((c) => c.key === activeTab) || categories[0] || null;
      const override = baseCat ? tabData[baseCat.key] : null;
      const curItems = override?.items ?? (Array.isArray(baseCat?.items) ? baseCat.items : []);
      const curCount = override?.count ?? Number(baseCat?.count ?? 0);
      const curPage = override?.page ?? Number(baseCat?.page ?? 1);
      const curPageSize = override?.pageSize ?? Number(baseCat?.pageSize ?? 10);
      const curHasMore = override ? Boolean(override.hasMore) : Boolean(baseCat?.hasMore);
      const curLoading = Boolean(override?.loading);
      const curError = override?.error ?? (baseCat?.degraded ? baseCat.error : null);
      const curSearchInput = baseCat ? String(searchInputs[baseCat.key] ?? '') : '';

      const fetchTabPage = async (tabKey, { page = 1, append = false, search = '', definitionKey = '' } = {}) => {
        const prev = tabData[tabKey];
        const fallbackCat = categories.find((c) => c.key === tabKey);
        const prevItems = append
          ? (prev?.items ?? (Array.isArray(fallbackCat?.items) ? fallbackCat.items : []))
          : [];
        setTabData((state) => ({
          ...state,
          [tabKey]: {
            ...(state[tabKey] ?? {
              items: prevItems,
              count: Number(fallbackCat?.count ?? 0),
              page: Number(fallbackCat?.page ?? 1),
              pageSize: Number(fallbackCat?.pageSize ?? 10),
              hasMore: Boolean(fallbackCat?.hasMore),
            }),
            loading: true,
            error: null,
          },
        }));
        try {
          const query = { tab: tabKey, page, pageSize: curPageSize || 10 };
          if (search.trim()) query.search = search.trim();
          if (tabKey === 'newFlow' && definitionKey.trim()) query.definitionKey = definitionKey.trim();
          const res = await workbenchApi.listTodos(query);
          const incoming = Array.isArray(res?.items) ? res.items : [];
          const merged = append ? [...prevItems] : [];
          if (append) {
            const seen = new Set(prevItems.map((it) => `${it?.id || ''}|${it?.code || ''}|${it?.title || ''}`));
            for (const it of incoming) {
              const sig = `${it?.id || ''}|${it?.code || ''}|${it?.title || ''}`;
              if (!seen.has(sig)) {
                seen.add(sig);
                merged.push(it);
              }
            }
          } else {
            merged.push(...incoming);
          }
          setTabData((state) => ({
            ...state,
            [tabKey]: {
              items: merged,
              count: Number(res?.count ?? merged.length),
              page: Number(res?.page ?? page),
              pageSize: Number(res?.pageSize ?? 10),
              hasMore: Boolean(res?.hasMore),
              search: search.trim(),
              definitionKey: tabKey === 'newFlow' ? definitionKey.trim() : '',
              loading: false,
              error: null,
            },
          }));
        } catch (err) {
          setTabData((state) => ({
            ...state,
            [tabKey]: {
              ...(state[tabKey] ?? {}),
              items: prevItems,
              loading: false,
              error: { code: err?.code || 'ERR', message: err?.message || '加载待处理流程失败' },
            },
          }));
        }
      };

      const handleSearchSubmit = (e) => {
        e?.preventDefault?.();
        if (!baseCat) return;
        void fetchTabPage(baseCat.key, {
          page: 1,
          append: false,
          search: curSearchInput,
          definitionKey: baseCat.key === 'newFlow' ? defKeyFilter : '',
        });
      };

      const handleDefKeyChange = (nextKey) => {
        setDefKeyFilter(nextKey);
        if (!baseCat || baseCat.key !== 'newFlow') return;
        void fetchTabPage('newFlow', {
          page: 1,
          append: false,
          search: curSearchInput,
          definitionKey: nextKey,
        });
      };

      const handleLoadMore = () => {
        if (!baseCat || curLoading || !curHasMore) return;
        void fetchTabPage(baseCat.key, {
          page: curPage + 1,
          append: true,
          search: override?.search ?? '',
          definitionKey: baseCat.key === 'newFlow' ? (override?.definitionKey ?? defKeyFilter) : '',
        });
      };

      const handleTodoItemOpen = async (catKey, item) => {
        if (catKey === 'itsm' && item?.wjbiid) {
          try {
            const res = await workbenchApi.resolveItsmOpenUrl(item.wjbiid);
            if (res?.url && openExternalUrl(res.url)) return;
          } catch {
            // 降级使用静态构造的外链
          }
        }
        if (item?.portalUrl) openExternalUrl(item.portalUrl);
      };

      return h(
        'div',
        {
          ref: popoverRef,
          tabIndex: -1,
          className: 'heluo-wb-todo-pop',
          role: 'dialog',
          'aria-label': '待处理流程',
          onClick: (e) => e.stopPropagation(),
        },
        h(
          'div',
          { className: 'heluo-wb-todo-head' },
          h('span', null, '待处理流程（点击直跳）'),
          h(
            'div',
            { style: { display: 'inline-flex', alignItems: 'center', gap: '8px' } },
            h('span', { style: { color: 'var(--wb-blue)', fontFamily: 'var(--wb-mono)' } }, `共 ${total} 项`),
            h(
              'button',
              { type: 'button', className: 'heluo-wb-prog-collapse', style: { height: '22px' }, onClick: onClose },
              '收起',
            ),
          ),
        ),
        h(
          'div',
          { className: 'heluo-wb-todo-tabs', role: 'tablist', 'aria-label': '待处理流程分类' },
          categories.map((cat) => {
            const isActive = baseCat?.key === cat.key;
            const badgeNum = Number(cat.count ?? 0);
            return h(
              'button',
              {
                key: cat.key,
                type: 'button',
                role: 'tab',
                'aria-selected': isActive,
                'data-testid': `wb-todo-tab-${cat.key}`,
                className: `heluo-wb-todo-tab${isActive ? ' active' : ''}`,
                onClick: () => setActiveTab(cat.key),
              },
              h('span', null, cat.label),
              h('span', { className: `heluo-wb-todo-num ${badgeNum > 0 ? 'has' : 'zero'}` }, String(badgeNum)),
            );
          }),
        ),
        baseCat && (baseCat.supportsSearch || baseCat.supportsDefinitionFilter)
          ? h(
            'form',
            { className: 'heluo-wb-todo-filter', onSubmit: handleSearchSubmit },
            baseCat.supportsSearch
              ? h('input', {
                type: 'text',
                className: 'heluo-wb-todo-input',
                placeholder: `搜索${baseCat.label}标题...`,
                value: curSearchInput,
                onChange: (e) => {
                  const val = e?.target?.value ?? '';
                  setSearchInputs((prev) => ({ ...prev, [baseCat.key]: val }));
                },
              })
              : null,
            baseCat.supportsDefinitionFilter
              ? h(
                'select',
                {
                  className: 'heluo-wb-todo-select',
                  'aria-label': '筛选流程类型',
                  value: defKeyFilter,
                  onChange: (e) => handleDefKeyChange(e?.target?.value ?? ''),
                },
                h('option', { value: '' }, '全部流程类型'),
                processConfigs.map((cfg) => h('option', { key: cfg.key, value: cfg.key }, cfg.name)),
              )
              : null,
            h(
              'button',
              { type: 'submit', className: 'heluo-wb-todo-more', disabled: curLoading },
              curLoading ? '查询中' : '搜索',
            ),
          )
          : null,
        h(
          'div',
          { className: 'heluo-wb-todo-list' },
          curError
            ? h(
              'div',
              { style: { padding: '8px', fontSize: '11.5px', color: 'var(--wb-text-sub)' } },
              h('span', { className: 'heluo-wb-tag heluo-wb-tag-amber' }, `局部降级: ${curError.code || 'ERR'}`),
              curError.message ? ` ${curError.message}` : '',
            )
            : null,
          curItems.length > 0
            ? curItems.map((it, idx) =>
              h(
                'div',
                { key: it.id || `${baseCat?.key || 'row'}-${idx}`, className: 'heluo-wb-todo-row' },
                h(
                  'div',
                  { className: 'heluo-wb-todo-row-top' },
                  h(
                    'span',
                    {
                      style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                      title: it.title,
                    },
                    it.code ? `[${it.code}] ` : '',
                    it.title,
                  ),
                  (it.portalUrl || (baseCat?.key === 'itsm' && it.wjbiid))
                    ? h(
                      'a',
                      {
                        href: sanitizePortalHref(it.portalUrl) || '#',
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        className: 'heluo-wb-link',
                        style: { flex: 'none', fontSize: '11px' },
                        onClick: (e) => {
                          e.preventDefault();
                          void handleTodoItemOpen(baseCat?.key, it);
                        },
                      },
                      '查看 ↗',
                    )
                    : null,
                ),
                h(
                  'div',
                  { className: 'heluo-wb-todo-meta' },
                  it.flowName ? h('span', null, it.flowName) : null,
                  it.state ? h('span', { className: 'heluo-wb-tag' }, it.state) : null,
                  it.applicant ? h('span', null, `发起：${it.applicant}`) : null,
                  it.arriveTime ? h('span', null, `停留：${it.arriveTime}`) : null,
                  !it.arriveTime && it.date ? h('span', null, it.date) : null,
                ),
              ),
            )
            : (!curLoading && !curError
              ? h(
                'div',
                { style: { padding: '18px 8px', textAlign: 'center', fontSize: '12px', color: 'var(--wb-text-light)' } },
                `当前「${baseCat?.label || '待处理流程'}」暂无待办项`,
              )
              : null),
        ),
        baseCat && !curError && (curItems.length > 0 || curLoading)
          ? h(
            'div',
            { className: 'heluo-wb-todo-foot' },
            curHasMore
              ? h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-todo-more',
                  'data-testid': 'wb-todo-load-more',
                  disabled: curLoading,
                  onClick: handleLoadMore,
                },
                curLoading ? '加载中...' : `加载更多（已显示 ${curItems.length} / ${curCount}）`,
              )
              : h('span', null, `已加载全部 ${curItems.length} / ${curCount} 项`),
          )
          : null,
      );
    }

    function TeamDropdown({
      teams,
      selectedTeamId,
      disabled,
      forceClose,
      onOpen,
      onTeamChange,
    }) {
      const [open, setOpen] = useState(false);
      const [query, setQuery] = useState('');
      const popRef = useRef(null);

      const close = useCallback(() => {
        setOpen(false);
        setQuery('');
      }, []);

      useEffect(() => {
        if (forceClose) close();
      }, [forceClose, close]);

      useDialogA11y({ open, onClose: close, busy: false, containerRef: popRef, trapFocus: false });

      useEffect(() => {
        if (!open || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return undefined;
        const onDocMouseDown = (e) => {
          const target = e?.target;
          if (!target) return;
          if (popRef.current?.contains?.(target)) return;
          if (typeof target.closest === 'function' && target.closest('[data-testid="wb-team-select"]')) return;
          close();
        };
        document.addEventListener('mousedown', onDocMouseDown);
        return () => document.removeEventListener?.('mousedown', onDocMouseDown);
      }, [open, close]);

      const selectedTeam = teams.find((item) => item.id === selectedTeamId) ?? teams[0] ?? null;
      const normalizedQuery = query.trim().toLowerCase();
      const filteredTeams = useMemo(() => {
        if (!normalizedQuery) return teams;
        return teams.filter((item) => {
          const nameHit = String(item.name ?? '').toLowerCase().includes(normalizedQuery);
          const groupHit = String(item.parentName ?? '').toLowerCase().includes(normalizedQuery);
          return nameHit || groupHit;
        });
      }, [teams, normalizedQuery]);

      const triggerTitle = selectedTeam
        ? (selectedTeam.parentName ? `${selectedTeam.name} · ${selectedTeam.parentName}` : selectedTeam.name)
        : '切换当前分队';

      const handleToggle = () => {
        if (disabled) return;
        setOpen((prev) => {
          const next = !prev;
          if (next) {
            onOpen?.();
          } else {
            setQuery('');
          }
          return next;
        });
      };

      const handleSelect = (teamId) => {
        close();
        if (typeof onTeamChange === 'function' && teamId !== selectedTeamId) {
          onTeamChange(teamId);
        }
      };

      return h(
        'div',
        { className: 'heluo-wb-team-wrap' },
        h(
          'button',
          {
            type: 'button',
            className: `heluo-wb-team-select${open ? ' open' : ''}`,
            'aria-label': '切换分队',
            'aria-haspopup': 'listbox',
            'aria-expanded': open,
            'data-testid': 'wb-team-select',
            'data-value': selectedTeamId,
            disabled: Boolean(disabled),
            title: triggerTitle,
            onClick: handleToggle,
          },
          h('span', { className: 'heluo-wb-team-trigger-name' }, selectedTeam?.name || '选择分队'),
          h('span', { className: 'heluo-wb-team-caret', 'aria-hidden': 'true' }, open ? '▴' : '▾'),
        ),
        open
          ? h(
            'div',
            {
              ref: popRef,
              tabIndex: -1,
              className: 'heluo-wb-team-pop',
              role: 'listbox',
              'aria-label': '分队列表',
              'data-testid': 'wb-team-dropdown',
              onClick: (e) => e.stopPropagation(),
            },
            teams.length > 8
              ? h(
                'div',
                { className: 'heluo-wb-team-search-wrap' },
                h('input', {
                  type: 'search',
                  className: 'heluo-wb-team-search',
                  'data-testid': 'wb-team-search',
                  'aria-label': '搜索分队或小组',
                  placeholder: '搜索分队或小组…',
                  value: query,
                  onChange: (e) => setQuery(e.target.value),
                }),
                h(
                  'span',
                  { className: 'heluo-wb-team-count' },
                  normalizedQuery ? `${filteredTeams.length}/${teams.length}` : `${teams.length}`,
                ),
              )
              : null,
            h(
              'div',
              { className: 'heluo-wb-team-list' },
              filteredTeams.length > 0
                ? filteredTeams.map((team) => {
                  const isSelected = team.id === selectedTeamId;
                  return h(
                    'button',
                    {
                      key: team.id,
                      type: 'button',
                      role: 'option',
                      'aria-selected': isSelected,
                      'data-testid': `wb-team-option-${team.id}`,
                      className: `heluo-wb-team-option${isSelected ? ' selected' : ''}`,
                      onClick: () => handleSelect(team.id),
                    },
                    h(
                      'div',
                      { className: 'heluo-wb-team-opt-main' },
                      h(
                        'div',
                        { className: 'heluo-wb-team-opt-title' },
                        h('span', { className: 'heluo-wb-team-opt-name' }, team.name),
                        team.preferred
                          ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue heluo-wb-team-badge' }, '默认')
                          : null,
                        team.belongTo
                          ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-green heluo-wb-team-badge' }, '归属')
                          : null,
                      ),
                      isSelected ? h('span', { className: 'heluo-wb-team-opt-check', 'aria-hidden': 'true' }, '✓') : null,
                    ),
                    team.parentName
                      ? h('div', { className: 'heluo-wb-team-opt-group' }, team.parentName)
                      : null,
                  );
                })
                : h('div', { className: 'heluo-wb-team-empty' }, '未找到匹配的分队或小组'),
            ),
          )
          : null,
      );
    }

    function TopBar({
      bootstrap,
      summary,
      showTodos,
      onToggleTodos,
      onCloseTodos,
      onTeamChange,
      onOpenCustomize,
      onRefresh,
      loading,
      busyAction,
      t,
    }) {
      const isReady = Boolean(bootstrap?.ready);
      const isConfigMissing = bootstrap?.reason === 'CONFIG_MISSING';
      const totalTodos = summary?.todos?.totalCount ?? 0;
      const teams = Array.isArray(bootstrap?.profile?.teams) ? bootstrap.profile.teams : [];
      const defaultTeamId = String(bootstrap?.profile?.defaultTeamId ?? '');
      const selectedTeamId = String(
        bootstrap?.activeTeam?.id
        || bootstrap?.preferences?.activeTeamId
        || defaultTeamId
        || teams[0]?.id
        || '',
      );
      return h(
        'div',
        { className: 'heluo-wb-topbar' },
        h(
          'div',
          { className: 'heluo-wb-top-left' },
          isReady
            ? h(
              'div',
              { className: 'heluo-wb-todo-wrap' },
              h(
                'button',
                {
                  type: 'button',
                  className: `heluo-wb-todo-capsule${showTodos ? ' open' : ''}`,
                  onClick: onToggleTodos,
                  'aria-expanded': showTodos,
                  'data-testid': 'wb-todos-btn',
                  title: '点击查看待处理流程（5 个平台汇聚）',
                },
                h('span', null, t('topbar.todos')),
                h('span', { className: 'heluo-wb-todo-badge' }, String(totalTodos)),
                h('span', { style: { fontSize: '10px' } }, '▾'),
              ),
              showTodos && summary ? h(TodosPopover, { summary, onClose: onCloseTodos }) : null,
            )
            : null,
          isReady && teams.length > 0
            ? h(TeamDropdown, {
              teams,
              selectedTeamId,
              disabled: Boolean(busyAction),
              forceClose: showTodos,
              onOpen: onCloseTodos,
              onTeamChange,
            })
            : null,
          bootstrap?.isLoopbackEndpoint
            ? h('span', { className: 'heluo-wb-badge-local', title: '127.0.0.1 / localhost' }, t('banner.localLoopback'))
            : null,
        ),
        h(
          'div',
          { className: 'heluo-wb-top-right' },
          h(
            'button',
            {
              type: 'button',
              className: `heluo-wb-icon-btn${loading ? ' spinning' : ''}`,
              onClick: onRefresh,
              disabled: loading,
              'data-testid': 'wb-refresh-btn',
              'aria-label': loading ? '正在刷新' : t('topbar.refresh'),
              title: loading ? '正在刷新...' : t('topbar.refresh'),
            },
            h('span', { className: 'heluo-wb-refresh-glyph', 'aria-hidden': 'true' }, '↻'),
          ),
          (isReady || isConfigMissing)
            ? h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-custom-btn',
                onClick: onOpenCustomize,
                'data-testid': 'wb-customize-btn',
                title: '按角色预设或自定义进展看板与业务域页签',
              },
              '⚙ ',
              t('topbar.customize'),
            )
            : null,
        ),
        loading
          ? h(
            'div',
            {
              className: 'heluo-wb-top-progress',
              role: 'status',
              'aria-label': '工作台正在加载',
              'data-testid': 'wb-top-loading-bar',
            },
            h('div', { className: 'heluo-wb-top-progress-bar' }),
          )
          : null,
      );
    }

    function SegmentedSwitch({ options, value, onChange, testIdPrefix }) {
      return h(
        'div',
        { className: 'heluo-wb-seg', role: 'tablist' },
        options.map((opt) =>
          h(
            'button',
            {
              key: opt.key,
              type: 'button',
              role: 'tab',
              'aria-selected': value === opt.key,
              'data-testid': testIdPrefix ? `${testIdPrefix}-${opt.key}` : undefined,
              className: `heluo-wb-seg-btn${value === opt.key ? ' active' : ''}`,
              onClick: () => onChange(opt.key),
            },
            opt.label,
          ),
        ),
      );
    }

    function RequirementBoard({ data, view, onViewChange }) {
      const p = data?.progress;
      const ip = data?.inProgress;
      const links = data?.links || {};
      const hasAbnormal = p && (p.unAnalyzed != null || p.notAccepted != null || p.notCompleteAcceptance != null);
      const unAnalyzed = Number(p?.unAnalyzed ?? 0);
      const notAccepted = Number(p?.notAccepted ?? 0);
      const notCompleteAcceptance = Number(p?.notCompleteAcceptance ?? 0);
      const abnormalSum = unAnalyzed + notAccepted + notCompleteAcceptance;
      const abnormalTotal = hasAbnormal ? String(abnormalSum) : '--';
      const abnormalDanger = hasAbnormal && abnormalSum > 0;
      const acceptDaysText = p?.averageAcceptDays != null ? `${formatNullable(p.averageAcceptDays)}天` : '--';
      const analyzeDaysText = p?.averageAnalyzeDays != null ? `${formatNullable(p.averageAnalyzeDays)}天` : '--';

      const uNode = (val, label, icon, style, linkUrl) => {
        const num = Number(val ?? 0);
        const lit = num > 0;
        const clickProps = makePortalClickProps(linkUrl, `需求进展 · ${label}`);
        return h(
          'div',
          {
            key: label,
            className: `heluo-wb-u-node${lit ? ' lit' : ''}${linkUrl ? ' heluo-wb-clickable' : ''}`,
            style,
            ...clickProps,
          },
          h(
            'div',
            { className: 'heluo-wb-u-node-top' },
            h(DuotoneIcon, { name: icon, tone: lit ? 'blue' : 'muted', size: 14 }),
            h('span', { className: 'heluo-wb-u-node-num' }, formatNullable(val)),
          ),
          h('span', { className: 'heluo-wb-u-node-name' }, label),
        );
      };

      return h(
        'section',
        { 'aria-label': '需求进展板', style: { display: 'flex', flexDirection: 'column', gap: '9px' } },
        h(
          'div',
          { className: 'heluo-wb-prog-sub' },
          h('span', null, '统计口径'),
          h(SegmentedSwitch, {
            options: [
              { key: 'manager', label: '需求经理' },
              { key: 'business', label: '业务负责' },
            ],
            value: view,
            onChange: onViewChange,
            testIdPrefix: 'wb-req-view',
          }),
        ),
        data?.errors?.length > 0
          ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-warn', style: { margin: 0 } }, `部分需求看板指标加载受限：${data.errors[0].message}`)
          : null,
        h(
          'div',
          { className: 'heluo-wb-kpi-4' },
          h(
            'div',
            {
              className: `heluo-wb-kpi-lite${links.total ? ' heluo-wb-clickable' : ''}`,
              'data-testid': 'wb-kpi-req-total',
              ...makePortalClickProps(links.total, '需求总数'),
            },
            h('div', { className: 'heluo-wb-kpi-top' }, h(DuotoneIcon, { name: 'docTotal', tone: 'blue' }), h('span', { className: 'heluo-wb-kpi-val' }, formatNullable(p?.total))),
            h('span', { className: 'heluo-wb-kpi-lbl' }, '需求总数'),
          ),
          h(
            'div',
            {
              className: `heluo-wb-kpi-lite${abnormalDanger ? ' danger' : ''}${links.abnormal ? ' heluo-wb-clickable' : ''}`,
              ...makePortalClickProps(links.abnormal, hasAbnormal ? `未分析 ${unAnalyzed} · 未受理 ${notAccepted} · 未完结验收 ${notCompleteAcceptance}` : '未分析 / 未受理 / 未完结验收'),
            },
            h('div', { className: 'heluo-wb-kpi-top' }, h(DuotoneIcon, { name: 'alertTri', tone: abnormalDanger ? 'red' : 'muted' }), h('span', { className: 'heluo-wb-kpi-val' }, abnormalTotal)),
            h('span', { className: 'heluo-wb-kpi-lbl' }, '异常需求'),
          ),
          h(
            'div',
            {
              className: `heluo-wb-kpi-lite${links.avgAccept ? ' heluo-wb-clickable' : ''}`,
              ...makePortalClickProps(links.avgAccept, '平均受理'),
            },
            h('div', { className: 'heluo-wb-kpi-top' }, h(DuotoneIcon, { name: 'clock', tone: 'cyan' }), h('span', { className: 'heluo-wb-kpi-val', style: { fontSize: '13px' } }, acceptDaysText)),
            h('span', { className: 'heluo-wb-kpi-lbl' }, '平均受理'),
          ),
          h(
            'div',
            {
              className: `heluo-wb-kpi-lite${links.avgAnalyze ? ' heluo-wb-clickable' : ''}`,
              ...makePortalClickProps(links.avgAnalyze, '平均分析'),
            },
            h('div', { className: 'heluo-wb-kpi-top' }, h(DuotoneIcon, { name: 'searchDoc', tone: 'amber' }), h('span', { className: 'heluo-wb-kpi-val', style: { fontSize: '13px' } }, analyzeDaysText)),
            h('span', { className: 'heluo-wb-kpi-lbl' }, '平均分析'),
          ),
        ),
        h(
          'div',
          { className: 'heluo-wb-sym-u' },
          h(
            'div',
            {
              className: 'heluo-wb-inprog-pill',
              'data-testid': 'wb-kpi-req-inprogress',
            },
            h('span', { className: 'heluo-wb-inprog-num' }, formatNullable(ip?.progressTotal)),
            h('span', { className: 'heluo-wb-inprog-txt' }, '进行中'),
          ),
          h(
            'div',
            { className: 'heluo-wb-u-212' },
            h(
              'svg',
              { className: 'heluo-wb-u-rail', viewBox: '0 0 280 106', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
              h('path', { d: 'M 46 25 H 214 C 234 25 244 37 244 53 C 244 69 234 81 214 81 H 46', stroke: 'var(--wb-blue-border)', strokeWidth: 1.6, fill: 'none', strokeLinecap: 'round' }),
              h('polyline', { points: '106,21.5 111,25 106,28.5', stroke: 'var(--wb-blue)', strokeWidth: 1.7, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' }),
              h('polyline', { points: '111,77.5 106,81 111,84.5', stroke: 'var(--wb-blue)', strokeWidth: 1.7, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' }),
            ),
            uNode(ip?.pending, '待受理', 'inbox', { gridColumn: '1', gridRow: '1' }, links.pending),
            uNode(ip?.reviewed, '已评审', 'shield', { gridColumn: '2', gridRow: '1' }, links.reviewed),
            uNode(ip?.inOperation, '实施中', 'gear', { gridColumn: '3', gridRow: '1 / 3', justifySelf: 'center', width: '72px' }, links.inOperation),
            uNode(ip?.accepted, '已受理', 'clipboard', { gridColumn: '2', gridRow: '2' }, links.accepted),
            uNode(ip?.released, '上线完成', 'rocket', { gridColumn: '1', gridRow: '2' }, links.released),
          ),
        ),
      );
    }

    function ImplementationBoard({ data, view, onViewChange }) {
      const rel = data?.release;
      const st = data?.story;
      const links = data?.links || {};
      const nNormal = Number(st?.normalNum ?? 0);
      const nPause = Number(st?.pauseNum ?? 0);
      const nRelDelay = Number(st?.releaseDelayNum ?? 0);
      const nSchedDelay = Number(st?.scheduleDelayNum ?? 0);
      const rawTotalSt = nNormal + nPause + nRelDelay + nSchedDelay;
      const denom = Math.max(1, rawTotalSt);

      const relTiles = [
        { key: 'approving', label: '审批中', val: rel?.approvingNum, icon: 'calendar', warn: false },
        { key: 'changing', label: '变更中', val: rel?.changingNum, icon: 'refresh', warn: false },
        { key: 'waitReleasing', label: '待发布', val: rel?.waitReleasingNum, icon: 'plane', warn: false },
        { key: 'releasing', label: '发布中', val: rel?.releasingNum, icon: 'radio', warn: false },
        { key: 'delayed', label: '已延期', val: rel?.delayedNum, icon: 'flame', warn: true },
      ];

      const storyLegend = [
        { key: 'normal', label: '正常', val: st?.normalNum, count: nNormal, color: 'var(--wb-green)' },
        { key: 'pause', label: '暂停', val: st?.pauseNum, count: nPause, color: 'var(--wb-idle)' },
        { key: 'releaseDelay', label: '发布延期', val: st?.releaseDelayNum, count: nRelDelay, color: 'var(--wb-amber)' },
        { key: 'scheduleDelay', label: '排期延期', val: st?.scheduleDelayNum, count: nSchedDelay, color: 'var(--wb-red)' },
      ];

      return h(
        'section',
        { 'aria-label': '实施进展板', style: { display: 'flex', flexDirection: 'column', gap: '9px' } },
        h(
          'div',
          { className: 'heluo-wb-prog-sub' },
          h('span', null, '统计范围'),
          h(SegmentedSwitch, {
            options: [
              { key: 'responsible', label: '我负责' },
              { key: 'participate', label: '我参与' },
              { key: 'creator', label: '我创建' },
            ],
            value: view,
            onChange: onViewChange,
            testIdPrefix: 'wb-impl-view',
          }),
        ),
        data?.errors?.length > 0
          ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-warn', style: { margin: 0 } }, `部分实施指标加载受限：${data.errors[0].message}`)
          : null,
        h(
          'div',
          null,
          h('div', { className: 'heluo-wb-impl-lbl' }, h('span', null, '排期进行时')),
          h(
            'div',
            { className: 'heluo-wb-rail-5' },
            relTiles.map((rd) => {
              const num = Number(rd.val ?? 0);
              const litCls = num > 0 ? (rd.warn ? ' lit-warn' : ' lit') : '';
              const tone = num > 0 ? (rd.warn ? 'red' : 'blue') : 'muted';
              const linkUrl = links?.release?.[rd.key];
              return h(
                'div',
                {
                  key: rd.label,
                  className: `heluo-wb-rail-tile${litCls}${linkUrl ? ' heluo-wb-clickable' : ''}`,
                  ...makePortalClickProps(linkUrl, `排期进行时 · ${rd.label}`),
                },
                h(
                  'div',
                  { className: 'heluo-wb-rail-top' },
                  h(DuotoneIcon, { name: rd.icon, tone, size: 14 }),
                  h('span', { className: 'heluo-wb-rail-num' }, formatNullable(rd.val)),
                ),
                h('span', { className: 'heluo-wb-rail-lbl' }, rd.label),
              );
            }),
          ),
        ),
        h(
          'div',
          null,
          h(
            'div',
            { className: 'heluo-wb-impl-lbl' },
            h('span', null, '故事进行时'),
            h(
              'span',
              {
                className: links?.story?.total ? 'heluo-wb-clickable' : undefined,
                style: { fontFamily: 'var(--wb-mono)' },
                ...makePortalClickProps(links?.story?.total, '故事进行时总数'),
              },
              `共 ${st ? rawTotalSt : '--'}`,
            ),
          ),
          h(
            'div',
            { className: 'heluo-wb-hbar', title: '故事健康度分布' },
            storyLegend.map((seg) =>
              seg.count > 0
                ? h('div', { key: seg.label, className: 'heluo-wb-hb-seg', style: { width: `${((seg.count / denom) * 100).toFixed(1)}%`, background: seg.color } })
                : null,
            ),
          ),
          h(
            'div',
            { className: 'heluo-wb-hlegend-4' },
            storyLegend.map((seg) => {
              const linkUrl = links?.story?.[seg.key];
              return h(
                'div',
                {
                  key: seg.label,
                  className: `heluo-wb-hl-item${linkUrl ? ' heluo-wb-clickable' : ''}`,
                  ...makePortalClickProps(linkUrl, `故事进行时 · ${seg.label}`),
                },
                h(
                  'div',
                  { className: 'heluo-wb-hl-top' },
                  h('span', { className: 'heluo-wb-hl-dot', style: { background: seg.color } }),
                  h('span', { className: 'heluo-wb-hl-num' }, formatNullable(seg.val)),
                ),
                h('span', { className: 'heluo-wb-hl-lbl' }, seg.label),
              );
            }),
          ),
        ),
      );
    }

    function ProjectBoard({ data, view, onViewChange }) {
      const p = data?.progress;
      const links = data?.links || {};
      const stageVals = [
        p?.newCreateNum,
        p?.requirementAnalysisNum,
        p?.projectApplicationNum,
        p?.projectPlanningNum,
        p?.designAndDevelopmentNum,
        p?.systemTestingNum,
        p?.acceptanceTestingNum,
        p?.regressionTestingNum,
        p?.releaseNum,
      ];
      const totalProj = p ? stageVals.reduce((acc, v) => acc + Number(v ?? 0), 0) : null;
      const delayCount = Number(p?.delayNum ?? 0);

      const pNode = (val, label, icon, style, linkUrl) => {
        const lit = Number(val ?? 0) > 0;
        return h(
          'div',
          {
            key: label,
            className: `heluo-wb-u-node${lit ? ' lit' : ''}${linkUrl ? ' heluo-wb-clickable' : ''}`,
            style,
            ...makePortalClickProps(linkUrl, `项目进展 · ${label}`),
          },
          h(
            'div',
            { className: 'heluo-wb-u-node-top' },
            h(DuotoneIcon, { name: icon, tone: lit ? 'blue' : 'muted', size: 14 }),
            h('span', { className: 'heluo-wb-u-node-num' }, formatNullable(val)),
          ),
          h('span', { className: 'heluo-wb-u-node-name' }, label),
        );
      };

      return h(
        'section',
        { 'aria-label': '项目进展板', style: { display: 'flex', flexDirection: 'column', gap: '9px' } },
        h(
          'div',
          { className: 'heluo-wb-prog-sub' },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '12px' } },
            h(
              'span',
              {
                className: links.total ? 'heluo-wb-clickable' : undefined,
                style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 600, color: 'var(--wb-text)' },
                ...makePortalClickProps(links.total, '项目总数'),
              },
              h(DuotoneIcon, { name: 'folderProj', tone: 'blue' }),
              h('span', null, '项目总数'),
              h('strong', { style: { color: 'var(--wb-blue)', fontFamily: 'var(--wb-mono)', fontSize: '13.5px' } }, formatNullable(totalProj)),
            ),
            h(
              'span',
              {
                className: links.delay ? 'heluo-wb-clickable' : undefined,
                style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: 600, color: delayCount > 0 ? 'var(--wb-red)' : 'var(--wb-text-muted)' },
                ...makePortalClickProps(links.delay, '延期项目'),
              },
              h(DuotoneIcon, { name: 'flame', tone: delayCount > 0 ? 'red' : 'muted' }),
              h('span', null, '延期数'),
              h('strong', { style: { fontFamily: 'var(--wb-mono)', fontSize: '13.5px' } }, formatNullable(p?.delayNum)),
            ),
          ),
          h(SegmentedSwitch, {
            options: [
              { key: 'responsible', label: '我负责' },
              { key: 'participant', label: '我参与' },
            ],
            value: view,
            onChange: onViewChange,
            testIdPrefix: 'wb-proj-view',
          }),
        ),
        data?.errors?.length > 0
          ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-warn', style: { margin: 0 } }, `项目进展加载受限：${data.errors[0].message}`)
          : null,
        h(
          'div',
          { className: 'heluo-wb-s-333' },
          h(
            'svg',
            { className: 'heluo-wb-u-rail', viewBox: '0 0 360 180', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
            h('path', {
              d: 'M 66 28 H 342 C 351 28 355 40 355 59 C 355 78 351 90 342 90 H 18 C 9 90 5 102 5 121 C 5 140 9 152 18 152 H 294',
              stroke: 'var(--wb-blue-border)',
              strokeWidth: 1.6,
              fill: 'none',
              strokeLinecap: 'round',
            }),
            h('polyline', { points: '121,24.5 126,28 121,31.5', stroke: 'var(--wb-blue)', strokeWidth: 1.7, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' }),
            h('polyline', { points: '235,24.5 240,28 235,31.5', stroke: 'var(--wb-blue)', strokeWidth: 1.7, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' }),
            h('polyline', { points: '240,86.5 235,90 240,93.5', stroke: 'var(--wb-blue)', strokeWidth: 1.7, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' }),
            h('polyline', { points: '126,86.5 121,90 126,93.5', stroke: 'var(--wb-blue)', strokeWidth: 1.7, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' }),
            h('polyline', { points: '121,148.5 126,152 121,155.5', stroke: 'var(--wb-blue)', strokeWidth: 1.7, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' }),
            h('polyline', { points: '235,148.5 240,152 235,155.5', stroke: 'var(--wb-blue)', strokeWidth: 1.7, fill: 'none', strokeLinecap: 'round', strokeLinejoin: 'round' }),
          ),
          pNode(p?.newCreateNum, '新建', 'filePlus', { gridColumn: '1', gridRow: '1' }, links.newCreate),
          pNode(p?.requirementAnalysisNum, '需求分析', 'searchDoc', { gridColumn: '2', gridRow: '1' }, links.requirementAnalysis),
          pNode(p?.projectApplicationNum, '立项申请', 'clipboard', { gridColumn: '3', gridRow: '1' }, links.projectApplication),
          pNode(p?.projectPlanningNum, '项目规划', 'compass', { gridColumn: '3', gridRow: '2' }, links.projectPlanning),
          pNode(p?.designAndDevelopmentNum, '设计开发', 'codeBox', { gridColumn: '2', gridRow: '2' }, links.designAndDevelopment),
          pNode(p?.systemTestingNum, '系统测试', 'flask', { gridColumn: '1', gridRow: '2' }, links.systemTesting),
          pNode(p?.acceptanceTestingNum, '验收测试', 'checkCircle', { gridColumn: '1', gridRow: '3' }, links.acceptanceTesting),
          pNode(p?.regressionTestingNum, '回归测试', 'repeat', { gridColumn: '2', gridRow: '3' }, links.regressionTesting),
          pNode(p?.releaseNum, '投产实施', 'flag', { gridColumn: '3', gridRow: '3' }, links.release),
        ),
        h('div', { className: 'heluo-wb-proj-foot' }, '*以上数据统计已排除最终状态下（完成、关闭）的项目'),
      );
    }

    // §5.5 Shared Modals & Connection Settings
    const DIALOG_FOCUSABLE_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

    function getDialogFocusableElements(container) {
      if (!container || typeof container.querySelectorAll !== 'function') return [];
      const nodes = Array.from(container.querySelectorAll(DIALOG_FOCUSABLE_SELECTOR) || []);
      return nodes.filter((el) => el && !el.hidden && el.getAttribute?.('aria-hidden') !== 'true');
    }

    function createBackdropMouseDown(onClose, busy = false) {
      return (e) => {
        if (!busy && e && e.target === e.currentTarget) {
          onClose?.();
        }
      };
    }

    function useDialogA11y({ open = true, onClose, busy = false, containerRef, trapFocus = true } = {}) {
      const onCloseRef = useRef(onClose);
      const busyRef = useRef(busy);
      onCloseRef.current = onClose;
      busyRef.current = Boolean(busy);

      useEffect(() => {
        if (!open) return undefined;
        const doc = typeof document !== 'undefined' ? document : null;
        const prevActive = doc?.activeElement ?? null;
        const container = containerRef?.current ?? null;
        const focusables = getDialogFocusableElements(container);
        if (focusables.length > 0 && typeof focusables[0]?.focus === 'function') {
          focusables[0].focus();
        } else if (container && typeof container.focus === 'function') {
          container.focus();
        }

        const onKeyDown = (e) => {
          if (!e) return;
          if (e.key === 'Escape') {
            e.preventDefault?.();
            e.stopPropagation?.();
            if (!busyRef.current) onCloseRef.current?.();
            return;
          }
          if (trapFocus && e.key === 'Tab') {
            const list = getDialogFocusableElements(containerRef?.current ?? container);
            if (list.length === 0) {
              e.preventDefault?.();
              (containerRef?.current ?? container)?.focus?.();
              return;
            }
            const active = doc?.activeElement ?? null;
            const first = list[0];
            const last = list[list.length - 1];
            if (e.shiftKey) {
              if (active === first || !list.includes(active)) {
                e.preventDefault?.();
                last?.focus?.();
              }
            } else if (active === last || !list.includes(active)) {
              e.preventDefault?.();
              first?.focus?.();
            }
          }
        };

        if (doc && typeof doc.addEventListener === 'function') {
          doc.addEventListener('keydown', onKeyDown);
        }
        return () => {
          if (doc && typeof doc.removeEventListener === 'function') {
            doc.removeEventListener('keydown', onKeyDown);
          }
          try {
            prevActive?.focus?.();
          } catch {
            // 原触发节点若已卸载则静默忽略
          }
        };
      }, [open, trapFocus]);
    }

    function stateTagClass(name) {
      if (!name) return 'heluo-wb-tag-gray';
      if (/延期|超时|阻塞|失败|异常/.test(name)) return 'heluo-wb-tag-red';
      if (/完成|已发布|已验收|上线|已澄清/.test(name)) return 'heluo-wb-tag-green';
      if (/实施|进行|分析|评审|开发|测试/.test(name)) return 'heluo-wb-tag-blue';
      return 'heluo-wb-tag-gray';
    }

    function ConnectionSettingsForm({ onSaved, compact = false }) {
      const [apiBaseUrl, setApiBaseUrl] = useState('');
      const [placeholderUrl, setPlaceholderUrl] = useState('https://dop.corp.example');
      const [requestTimeoutMs, setRequestTimeoutMs] = useState('10000');
      const [configSource, setConfigSource] = useState('unconfigured');
      const [inheritedEnvKey, setInheritedEnvKey] = useState('');
      const [inheritedApiBaseUrl, setInheritedApiBaseUrl] = useState('');
      const [hasOverride, setHasOverride] = useState(false);
      const [loadingCfg, setLoadingCfg] = useState(true);
      const [savingCfg, setSavingCfg] = useState(false);
      const [okMsg, setOkMsg] = useState('');
      const [errMsg, setErrMsg] = useState('');

      const syncFromRes = (res) => {
        if (!res?.config) return;
        setApiBaseUrl(res.config.apiBaseUrl ?? '');
        setRequestTimeoutMs(String(res.config.requestTimeoutMs ?? 10000));
        if (res.placeholderApiBaseUrl) setPlaceholderUrl(res.placeholderApiBaseUrl);
        setConfigSource(res.configSource || 'unconfigured');
        setInheritedEnvKey(res.inheritedEnvKey || '');
        setInheritedApiBaseUrl(res.inheritedApiBaseUrl || '');
        setHasOverride(Boolean(res.hasOverride));
      };

      useEffect(() => {
        let alive = true;
        setLoadingCfg(true);
        workbenchApi.getConfig()
          .then((res) => {
            if (alive) syncFromRes(res);
          })
          .catch((e) => {
            if (alive) setErrMsg(e?.message || '读取连接配置失败');
          })
          .finally(() => {
            if (alive) setLoadingCfg(false);
          });
        return () => { alive = false; };
      }, []);

      const handleSave = async () => {
        setSavingCfg(true);
        setOkMsg('');
        setErrMsg('');
        try {
          const res = await workbenchApi.updateConfig({
            apiBaseUrl: apiBaseUrl.trim(),
            requestTimeoutMs: Number(requestTimeoutMs) || 10000,
          });
          syncFromRes(res);
          setOkMsg('连接配置已保存并立即生效');
          if (typeof onSaved === 'function') await onSaved(res);
        } catch (e) {
          setErrMsg(e?.message || '保存失败，请检查输入格式');
        } finally {
          setSavingCfg(false);
        }
      };

      const handleReset = async () => {
        setSavingCfg(true);
        setOkMsg('');
        setErrMsg('');
        try {
          const res = await workbenchApi.updateConfig({ resetToDefault: true });
          syncFromRes(res);
          setOkMsg(
            res?.inheritedApiBaseUrl
              ? `已清除本机覆写，恢复为继承地址 (${res.inheritedApiBaseUrl})`
              : '已清除本机覆写（如需切换内网，请填写地址或设置 FORGE_DEVOPS_DOP_ENDPOINT）',
          );
          if (typeof onSaved === 'function') await onSaved(res);
        } catch (e) {
          setErrMsg(e?.message || '恢复默认失败');
        } finally {
          setSavingCfg(false);
        }
      };

      const sourceLabel = (() => {
        if (configSource === 'local-override') return '本机覆写';
        if (configSource === 'plugin-config') return '企业包预置';
        if (configSource === 'env') return `环境变量 (${inheritedEnvKey || 'FORGE_DEVOPS_DOP_ENDPOINT'})`;
        if (configSource === 'network-zone') return '网络区域入口（安装时判定）';
        return '未配置';
      })();

      return h(
        'div',
        { className: 'heluo-wb-cfg-wrap', 'data-testid': 'wb-connection-settings', style: compact ? { padding: '10px 12px' } : undefined },
        h(
          'div',
          { className: 'heluo-wb-cfg-head' },
          h(
            'div',
            null,
            h('h3', { className: 'heluo-wb-cfg-heading' }, '连接配置'),
            h(
              'p',
              { className: 'heluo-wb-cfg-sub', 'data-testid': 'wb-cfg-source' },
              `当前生效来源：${sourceLabel}${hasOverride && inheritedApiBaseUrl ? `（已覆写默认 ${inheritedApiBaseUrl}）` : ''}`,
            ),
          ),
        ),
        loadingCfg
          ? h('div', { className: 'heluo-wb-cfg-hint' }, '正在读取连接配置...')
          : h(
            React.Fragment,
            null,
            h(
              'div',
              { className: 'heluo-wb-cfg-field' },
              h('label', { className: 'heluo-wb-cfg-label' }, h('span', null, 'DOP 服务地址 (apiBaseUrl)')),
              h('input', {
                type: 'url',
                className: 'heluo-wb-cfg-input',
                'data-testid': 'wb-cfg-apiBaseUrl',
                placeholder: placeholderUrl,
                value: apiBaseUrl,
                onChange: (e) => setApiBaseUrl(e.target.value),
              }),
              h('span', { className: 'heluo-wb-cfg-hint' }, '公版默认不内置内网域名；内网可通过企业私版预置、环境变量 FORGE_DEVOPS_DOP_ENDPOINT 自动生效，也可在此保存热切换'),
            ),
            h(
              'div',
              { className: 'heluo-wb-cfg-field' },
              h('span', { className: 'heluo-wb-cfg-label' }, '认证方式'),
              h(
                'div',
                {
                  'data-testid': 'wb-cfg-auth-readonly',
                  style: {
                    padding: '7px 10px',
                    borderRadius: 'var(--dsw-radius-md,8px)',
                    background: 'var(--dsw-alias-bg-layer-2)',
                    border: '1px solid var(--dsw-alias-border-l4)',
                    fontSize: '12px',
                    color: 'var(--dsw-alias-label-secondary)',
                  },
                },
                '企业账号 (IAM) · 自动复用当前已登录的企业账号会话（与 @heluo/forge-core-iam 一致）',
              ),
            ),
            h(
              'div',
              { className: 'heluo-wb-cfg-field' },
              h('label', { className: 'heluo-wb-cfg-label' }, h('span', null, '请求超时（毫秒，1000–60000）')),
              h('input', {
                type: 'number',
                min: 1000,
                max: 60000,
                step: 500,
                className: 'heluo-wb-cfg-input',
                style: { maxWidth: '180px' },
                value: requestTimeoutMs,
                onChange: (e) => setRequestTimeoutMs(e.target.value),
              }),
            ),
            okMsg ? h('div', { className: 'heluo-wb-cfg-msg ok' }, okMsg) : null,
            errMsg ? h('div', { className: 'heluo-wb-cfg-msg err' }, errMsg) : null,
            h(
              'div',
              { className: 'heluo-wb-cfg-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-cfg-btn',
                  disabled: savingCfg,
                  onClick: handleReset,
                },
                '恢复默认',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-cfg-btn solid',
                  'data-testid': 'wb-cfg-save-btn',
                  disabled: savingCfg,
                  onClick: handleSave,
                },
                savingCfg ? '保存中...' : '保存并生效',
              ),
            ),
          ),
      );
    }

    function CustomPreferencesModal({ initialPrefs, onClose, onSave, onConfigUpdated, busy }) {
      const dialogRef = useRef(null);
      useDialogA11y({ open: true, onClose, busy, containerRef: dialogRef });
      const [modalTab, setModalTab] = useState('layout');
      const [prefs, setPrefs] = useState(() => ({
        rolePreset: initialPrefs.rolePreset,
        visibleBoards: [...initialPrefs.visibleBoards],
        boardOrder: [...initialPrefs.boardOrder],
        visibleDomains: [...initialPrefs.visibleDomains],
        domainOrder: [...initialPrefs.domainOrder],
      }));
      const [err, setErr] = useState('');

      const applyRole = async (role) => {
        if (role === 'custom') {
          setPrefs((prev) => ({ ...prev, rolePreset: 'custom' }));
          return;
        }
        try {
          const saved = await onSave({ rolePreset: role }, { closeAfter: false });
          if (saved) setPrefs(saved);
        } catch (e) {
          setErr(e.message);
        }
      };

      const toggleBoard = (key, checked) => {
        setPrefs((prev) => {
          const next = checked
            ? Array.from(new Set([...prev.visibleBoards, key]))
            : prev.visibleBoards.filter((k) => k !== key);
          return { ...prev, rolePreset: 'custom', visibleBoards: next };
        });
      };

      const toggleDomain = (key, checked) => {
        setPrefs((prev) => {
          const next = checked
            ? Array.from(new Set([...prev.visibleDomains, key]))
            : prev.visibleDomains.filter((k) => k !== key);
          if (!next.some((k) => EXPOSED_DOMAINS.includes(k))) return prev;
          return { ...prev, rolePreset: 'custom', visibleDomains: next };
        });
      };

      const moveDomain = (key, delta) => {
        setPrefs((prev) => {
          const visibleExposedOrder = prev.domainOrder.filter((k) => EXPOSED_DOMAINS.includes(k));
          const curIdx = visibleExposedOrder.indexOf(key);
          const targetIdx = curIdx + delta;
          if (curIdx < 0 || targetIdx < 0 || targetIdx >= visibleExposedOrder.length) return prev;
          const neighborKey = visibleExposedOrder[targetIdx];
          const fullIdx = prev.domainOrder.indexOf(key);
          const fullTargetIdx = prev.domainOrder.indexOf(neighborKey);
          if (fullIdx < 0 || fullTargetIdx < 0) return prev;
          const next = [...prev.domainOrder];
          [next[fullIdx], next[fullTargetIdx]] = [next[fullTargetIdx], next[fullIdx]];
          return { ...prev, rolePreset: 'custom', domainOrder: next };
        });
      };

      return h(
        'div',
        {
          className: 'heluo-wb-modal-backdrop',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '定制工作台',
          onMouseDown: createBackdropMouseDown(onClose, busy),
        },
        h(
          'div',
          { ref: dialogRef, tabIndex: -1, className: 'heluo-wb-modal' },
          h(
            'div',
            { className: 'heluo-wb-modal-head' },
            h('span', null, '工作台设置'),
            h('button', { type: 'button', className: 'heluo-wb-modal-close', onClick: onClose, 'aria-label': '关闭' }, '✕'),
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-body' },
            h(
              'div',
              { className: 'heluo-wb-subtabs', role: 'tablist' },
              h(
                'button',
                { type: 'button', className: `heluo-wb-subtab${modalTab === 'layout' ? ' active' : ''}`, onClick: () => setModalTab('layout') },
                '布局定制',
              ),
              h(
                'button',
                { type: 'button', className: `heluo-wb-subtab${modalTab === 'connection' ? ' active' : ''}`, onClick: () => setModalTab('connection') },
                '连接设置',
              ),
            ),
            modalTab === 'connection'
              ? h(ConnectionSettingsForm, { compact: true, onSaved: onConfigUpdated })
              : h(
                React.Fragment,
                null,
                h(
                  'div',
                  null,
                  h('div', { className: 'heluo-wb-cfg-title' }, h('span', null, '角色预设')),
                  h(
                    'div',
                    { className: 'heluo-wb-role-grid' },
                    Object.entries(ROLE_LABELS).map(([k, lbl]) =>
                      h(
                        'button',
                        {
                          key: k,
                          type: 'button',
                          className: `heluo-wb-role-chip${prefs.rolePreset === k ? ' active' : ''}`,
                          onClick: () => applyRole(k),
                        },
                        lbl,
                      ),
                    ),
                  ),
                ),
                h(
                  'div',
                  null,
                  h('div', { className: 'heluo-wb-cfg-title' }, h('span', null, '显示进展板')),
                  h(
                    'div',
                    { style: { display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: '6px' } },
                    Object.entries(BOARD_LABELS).map(([k, lbl]) =>
                      h(
                        'label',
                        {
                          key: k,
                          style: {
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '5px',
                            fontSize: '12px',
                            padding: '7px 6px',
                            borderRadius: '8px',
                            border: '1px solid var(--wb-border)',
                            background: prefs.visibleBoards.includes(k) ? 'var(--wb-blue-soft)' : 'var(--wb-bg)',
                            cursor: 'pointer',
                          },
                        },
                        h('input', {
                          type: 'checkbox',
                          checked: prefs.visibleBoards.includes(k),
                          onChange: (e) => toggleBoard(k, e.target.checked),
                        }),
                        lbl,
                      ),
                    ),
                  ),
                ),
                EXPOSED_DOMAINS.length > 1
                  ? h(
                    'div',
                    null,
                    h('div', { className: 'heluo-wb-cfg-title' }, h('span', null, '领域页签显示与排序（至少保留 1 项）')),
                    h(
                      'div',
                      { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
                      prefs.domainOrder.filter((key) => EXPOSED_DOMAINS.includes(key)).map((key, idx, list) => {
                        const meta = DOMAIN_TABS.find((d) => d.key === key);
                        return h(
                          'div',
                          {
                            key,
                            className: 'heluo-wb-card-hdr',
                            style: { padding: '6px 9px', borderRadius: 'var(--dsw-radius-md,8px)', background: 'var(--wb-sub-bg)', border: '1px solid var(--wb-border)' },
                          },
                          h(
                            'label',
                            { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 500 } },
                            h('input', {
                              type: 'checkbox',
                              'data-testid': `wb-cfg-domain-toggle-${key}`,
                              checked: prefs.visibleDomains.includes(key),
                              onChange: (e) => toggleDomain(key, e.target.checked),
                            }),
                            meta?.label || key,
                          ),
                          h(
                            'div',
                            { style: { display: 'flex', gap: '4px' } },
                            h('button', { type: 'button', className: 'heluo-wb-btn-sm', 'data-testid': `wb-cfg-domain-up-${key}`, disabled: idx === 0, onClick: () => moveDomain(key, -1) }, '↑'),
                            h('button', { type: 'button', className: 'heluo-wb-btn-sm', 'data-testid': `wb-cfg-domain-down-${key}`, disabled: idx === list.length - 1, onClick: () => moveDomain(key, 1) }, '↓'),
                          ),
                        );
                      }),
                    ),
                  )
                  : null,
                err ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-err', style: { margin: 0 } }, err) : null,
              ),
          ),
          modalTab === 'layout'
            ? h(
              'div',
              { className: 'heluo-wb-modal-foot' },
              h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: onClose }, '取消'),
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm solid',
                  disabled: busy,
                  onClick: async () => {
                    try {
                      await onSave(prefs, { closeAfter: true });
                    } catch (e) {
                      setErr(e.message);
                    }
                  },
                },
                busy ? '保存中...' : '保存设置',
              ),
            )
            : h(
              'div',
              { className: 'heluo-wb-modal-foot' },
              h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: onClose }, '关闭'),
            ),
        ),
      );
    }

    function formatLocalFileSize(bytes) {
      const n = Number(bytes);
      if (!Number.isFinite(n) || n <= 0) return '0 KB';
      if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
      return `${Math.max(1, Math.round(n / 1024))} KB`;
    }

    function PromptConfirmModal({
      result,
      localFiles = [],
      onRemoveLocalFile,
      draftBridge,
      onClose,
      onDelivered,
    }) {
      const dialogRef = useRef(null);
      const [editedPrompt, setEditedPrompt] = useState(result.prompt);
      const [copyFeedback, setCopyFeedback] = useState('');
      const [deliverError, setDeliverError] = useState('');
      const [delivering, setDelivering] = useState(false);
      useDialogA11y({ open: true, onClose, busy: delivering, containerRef: dialogRef });
      const meta = result.meta || {};
      const fileList = Array.isArray(localFiles) ? localFiles : [];

      const handleDeliverCurrentDraft = (mode) => {
        setDeliverError('');
        const outcome = draftBridge.writeDraft(editedPrompt, mode, fileList);
        if (outcome.ok) {
          const attPart = outcome.attachedCount > 0 ? `并带入 ${outcome.attachedCount} 个附件` : '';
          const warnPart = outcome.attachmentWarning ? `（注意：${outcome.attachmentWarning}）` : '';
          onDelivered(`已写入当前会话草稿箱${attPart}（未自动发送）${warnPart}`);
        } else {
          setDeliverError(
            outcome.target === 'append-unsupported'
              ? '当前宿主未暴露草稿读取接口，无法安全追加，请改用「写入草稿」或「复制提示词」。'
              : '写入草稿箱失败，请改用「复制提示词」。',
          );
        }
      };

      const handleDeliverNewSession = async () => {
        if (delivering || typeof draftBridge.writeDraftInNewSession !== 'function') return;
        setDeliverError('');
        setDelivering(true);
        try {
          const outcome = await draftBridge.writeDraftInNewSession(editedPrompt, fileList);
          if (outcome.ok) {
            const attPart = outcome.attachedCount > 0 ? `并带入 ${outcome.attachedCount} 个附件` : '';
            const warnPart = outcome.attachmentWarning ? `（注意：${outcome.attachmentWarning}）` : '';
            onDelivered(`已在新会话草稿箱写入提示词${attPart}（未自动发送）${warnPart}`);
          } else {
            setDeliverError(outcome.reason || '写入新会话失败，请改用「写入当前会话」或「复制提示词」。');
          }
        } catch (err) {
          setDeliverError(err?.message || '写入新会话失败，请改用「写入当前会话」或「复制提示词」。');
        } finally {
          setDelivering(false);
        }
      };

      const handleCopy = async () => {
        const ok = await copyTextToClipboard(editedPrompt);
        setCopyFeedback(ok ? '已复制到剪贴板，请自行粘贴发送' : '剪贴板权限受限，请全选手动复制');
      };

      return h(
        'div',
        {
          className: 'heluo-wb-modal-backdrop',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '提示词二次确认',
          onMouseDown: createBackdropMouseDown(onClose, delivering),
        },
        h(
          'div',
          { ref: dialogRef, tabIndex: -1, className: 'heluo-wb-modal' },
          h(
            'div',
            { className: 'heluo-wb-modal-head' },
            h('span', null, `二次确认 · ${meta.title || '工程提示词'}`),
            h('button', { type: 'button', className: 'heluo-wb-modal-close', onClick: onClose, 'aria-label': '关闭' }, '✕'),
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-body' },
            h(
              'div',
              { className: 'heluo-wb-item-meta' },
              h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, `来源：${meta.sourceSummary || '--'}`),
              h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, `长度：${editedPrompt.length} 字符`),
              fileList.length > 0
                ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-green' }, `本地附件：${fileList.length} 个`)
                : null,
              meta.truncated ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-amber' }, '已触发 16 KiB 截断') : null,
            ),
            meta.warnings?.length > 0
              ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-warn', style: { margin: 0 } }, meta.warnings.join('；'))
              : null,
            h('textarea', {
              className: 'heluo-wb-textarea',
              style: { minHeight: '200px' },
              value: editedPrompt,
              onChange: (e) => setEditedPrompt(e.target.value),
            }),
            fileList.length > 0
              ? h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '5px' }, 'data-testid': 'wb-confirm-local-files' },
                h('div', { style: { fontSize: '11.5px', color: 'var(--wb-text-sub)', fontWeight: 600 } }, `待同步带入对话框的本地文件（${fileList.length} 个）：`),
                h(
                  'div',
                  { className: 'heluo-wb-clarify-file-chips' },
                  fileList.map((f, idx) =>
                    h(
                      'span',
                      { key: `${f.name}-${f.size}-${idx}`, className: 'heluo-wb-clarify-file-chip' },
                      h('span', null, `${f.name} (${formatLocalFileSize(f.size)})`),
                      typeof onRemoveLocalFile === 'function'
                        ? h(
                          'button',
                          { type: 'button', 'aria-label': `移除 ${f.name}`, onClick: () => onRemoveLocalFile(idx) },
                          '×',
                        )
                        : null,
                    ),
                  ),
                ),
              )
              : null,
            copyFeedback ? h('div', { className: 'heluo-wb-banner', style: { margin: 0 } }, copyFeedback) : null,
            deliverError ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-err', style: { margin: 0 } }, deliverError) : null,
            !draftBridge.canOpenNewSession && !draftBridge.canWriteDraft
              ? h('div', { className: 'heluo-wb-banner', style: { margin: 0 } }, '当前宿主视图未暴露直写草稿接口，请使用「复制提示词」后粘贴至新会话输入框。')
              : null,
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-foot' },
            h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: onClose }, '取消'),
            h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: handleCopy, 'data-testid': 'wb-copy-prompt-btn' }, '复制提示词'),
            draftBridge.canOpenNewSession
              ? h(
                React.Fragment,
                null,
                draftBridge.canWriteDraft
                  ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm',
                      'data-testid': 'wb-deliver-current-btn',
                      disabled: delivering,
                      onClick: () => handleDeliverCurrentDraft('replace'),
                    },
                    '写入当前会话',
                  )
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm solid',
                    'data-testid': 'wb-deliver-new-session-btn',
                    disabled: delivering,
                    onClick: handleDeliverNewSession,
                  },
                  delivering
                    ? '正在写入新会话...'
                    : (fileList.length > 0 ? `写入新会话并带入 ${fileList.length} 个附件（不自动发送）` : '写入新会话（不自动发送）'),
                ),
              )
              : h(
                React.Fragment,
                null,
                draftBridge.canWriteDraft && draftBridge.canAppendDraft
                  ? h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => handleDeliverCurrentDraft('append') }, '追加到草稿')
                  : null,
                draftBridge.canWriteDraft
                  ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm solid',
                      'data-testid': 'wb-deliver-draft-btn',
                      onClick: () => handleDeliverCurrentDraft('replace'),
                    },
                    '写入草稿（不自动发送）',
                  )
                  : null,
              ),
          ),
        ),
      );
    }

    // §6.1 Requirement Domain & Modals
    /** 旧需求澄清模态框代码级静默：保留 ReqClarifyModal 源码不删除，默认切入方案 A 业务需求文档工作区。 */
    const LEGACY_REQ_CLARIFY_UI_ENABLED = false;

    const DEFAULT_CLARIFY_TEMPLATE = Object.freeze({
      templateId: 'business-req-v1.6',
      name: '（适用需求分析阶段）业务需求说明书V1.6',
      isDefault: true,
    });
    const DEFAULT_CLARIFY_TEMPLATES = Object.freeze([
      DEFAULT_CLARIFY_TEMPLATE,
      Object.freeze({
        templateId: 'business-req-initiation-v1.6',
        name: '（适用项目立项阶段）业务需求方案V1.6',
        isDefault: false,
      }),
    ]);

    const NON_BUSINESS_REQ_TEMPLATE_RE = /软件需求|详细设计|概要设计|测试方案|software-req|detail-design/iu;

    function clarifyTemplateRank(tpl) {
      const id = String(tpl?.templateId ?? '');
      const name = String(tpl?.name ?? '');
      if (id === 'business-req-v1.6' || /需求分析|业务需求说明书/u.test(name)) return 0;
      if (id === 'business-req-initiation-v1.6' || /项目立项|立项阶段|业务需求方案/u.test(name)) return 1;
      return 2;
    }

    function filterBusinessReqTemplates(rawItems) {
      const filtered = (Array.isArray(rawItems) ? rawItems : [])
        .filter((it) => it && it.templateId && !NON_BUSINESS_REQ_TEMPLATE_RE.test(`${String(it.templateId)} ${String(it.name ?? '')}`));
      if (filtered.length === 0) return [...DEFAULT_CLARIFY_TEMPLATES];
      const sorted = filtered
        .map((it, idx) => ({ item: { ...it }, rank: clarifyTemplateRank(it), idx }))
        .sort((a, b) => (a.rank - b.rank) || (a.idx - b.idx))
        .map((entry) => entry.item);
      const firstDefaultIdx = sorted.findIndex((it) => Boolean(it.isDefault));
      const defaultIdx = firstDefaultIdx >= 0 ? firstDefaultIdx : 0;
      return sorted.map((it, idx) => ({ ...it, isDefault: idx === defaultIdx }));
    }

    const BIZ_DOC_UPLOAD_EXTS = ['.doc', '.docx', '.wps'];

    function flattenFolderNodesForUi(rootNode, depth = 0, out = []) {
      if (!rootNode || typeof rootNode !== 'object') return out;
      out.push({ node: rootNode, depth });
      const children = Array.isArray(rootNode.childFolders) ? rootNode.childFolders : [];
      for (const child of children) {
        flattenFolderNodesForUi(child, depth + 1, out);
      }
      return out;
    }

    function RdpFolderPicker({
      folderTree,
      selectedFolder,
      onSelect,
      loading = false,
      error = '',
      onRetry,
      compact = false,
      disabled = false,
      testIdPrefix = 'wb-rdp-folder',
    }) {
      const [expanded, setExpanded] = useState(false);
      const [keyword, setKeyword] = useState('');
      const allRows = useMemo(() => flattenFolderNodesForUi(folderTree), [folderTree]);
      const cleanKw = keyword.trim().toLowerCase();
      const visibleRows = useMemo(() => {
        if (!cleanKw) return allRows;
        return allRows.filter(({ node }) => {
          const name = String(node.name ?? '').toLowerCase();
          const path = String(node.path ?? '').toLowerCase();
          return name.includes(cleanKw) || path.includes(cleanKw);
        });
      }, [allRows, cleanKw]);

      const curClass = compact ? 'heluo-wb-dlv-folder-cur' : 'heluo-wb-folder-cur';
      const treeClass = compact ? 'heluo-wb-dlv-folder-tree' : 'heluo-wb-folder-tree';
      const nodeClass = compact ? 'heluo-wb-dlv-folder-node' : 'heluo-wb-folder-node';
      const inputClass = compact ? 'heluo-wb-dlv-input' : 'heluo-wb-input';
      const toggleBtnClass = compact ? 'heluo-wb-dlv-btn' : 'heluo-wb-btn-sm';

      return h(
        'div',
        { className: 'heluo-wb-folder-box', 'data-testid': `${testIdPrefix}-picker` },
        h(
          'div',
          { className: curClass },
          h(
            'span',
            { 'data-testid': `${testIdPrefix}-current`, style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
            loading
              ? '正在加载目录树…'
              : (selectedFolder?.path || selectedFolder?.name || '/业务需求文档'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: toggleBtnClass,
              style: compact ? { height: '24px', padding: '0 8px', fontSize: '11px' } : undefined,
              'data-testid': `${testIdPrefix}-toggle`,
              disabled: disabled || loading || !folderTree,
              onClick: () => setExpanded((v) => !v),
            },
            expanded ? '收起目录 ▴' : '更改目录 ▾',
          ),
        ),
        error
          ? h(
            'div',
            { className: compact ? 'heluo-wb-dlv-status err' : 'heluo-wb-banner heluo-wb-banner-err', style: { margin: 0 } },
            h('span', null, error),
            onRetry
              ? h('button', { type: 'button', className: toggleBtnClass, onClick: onRetry }, '重试')
              : null,
          )
          : null,
        expanded && folderTree
          ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '5px' }, 'data-testid': `${testIdPrefix}-tree-wrap` },
            h('input', {
              type: 'search',
              className: inputClass,
              'data-testid': `${testIdPrefix}-search`,
              placeholder: '筛选文件夹名称或路径…',
              value: keyword,
              onChange: (e) => setKeyword(e.target.value),
            }),
            h(
              'div',
              { className: treeClass, role: 'listbox', 'aria-label': 'RDP 文件夹列表', 'data-testid': `${testIdPrefix}-tree` },
              visibleRows.length === 0
                ? h('div', { style: { padding: '8px', fontSize: '11.5px', opacity: 0.7, textAlign: 'center' } }, '未找到匹配的文件夹')
                : visibleRows.map(({ node, depth }) => {
                  const canPick = Boolean(node.selectable);
                  const isSel = Boolean(selectedFolder?.id && selectedFolder.id === node.id);
                  const padLeft = cleanKw ? 8 : Math.min(8 + depth * 14, 72);
                  return h(
                    'button',
                    {
                      key: node.id || node.path,
                      type: 'button',
                      role: 'option',
                      'aria-selected': isSel,
                      disabled: !canPick || disabled,
                      className: `${nodeClass}${isSel ? ' selected' : ''}${!canPick ? ' disabled' : ''}`,
                      style: { paddingLeft: `${padLeft}px` },
                      'data-testid': `${testIdPrefix}-node-${node.id}`,
                      onClick: () => {
                        if (!canPick || disabled) return;
                        onSelect({ id: node.id, name: node.name, path: node.path });
                        setExpanded(false);
                      },
                    },
                    h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, cleanKw ? (node.path || node.name) : node.name),
                    h(
                      'span',
                      { style: { fontSize: '10.5px', opacity: 0.72, flexShrink: 0 } },
                      isSel ? '已选' : (canPick ? '' : '无权'),
                    ),
                  );
                }),
            ),
          )
          : null,
      );
    }

    function RdpDocUploadModal({ onClose, onUploaded }) {
      const dialogRef = useRef(null);
      const fileInputRef = useRef(null);
      const [metaLoading, setMetaLoading] = useState(true);
      const [metaError, setMetaError] = useState('');
      const [uploadMeta, setUploadMeta] = useState(null);
      const [selectedFolder, setSelectedFolder] = useState({ id: '', name: '业务需求文档', path: '/业务需求文档' });
      const [selectedFile, setSelectedFile] = useState(null);
      const [uploading, setUploading] = useState(false);
      const [errorMsg, setErrorMsg] = useState('');

      useDialogA11y({ open: true, onClose, busy: uploading, containerRef: dialogRef });

      const loadMeta = useCallback(async () => {
        setMetaLoading(true);
        setMetaError('');
        try {
          const res = await workbenchApi.getRmpUploadMeta();
          setUploadMeta(res);
          if (res?.defaultFolder) {
            setSelectedFolder(res.defaultFolder);
          }
        } catch (err) {
          setMetaError(err?.message || '读取 RDP 目录树失败');
        } finally {
          setMetaLoading(false);
        }
      }, []);

      useEffect(() => {
        void loadMeta();
      }, [loadMeta]);

      const maxMb = Number(uploadMeta?.maxFileSizeMb) || 100;
      const maxBytes = Number(uploadMeta?.maxFileSizeBytes) || (maxMb * 1024 * 1024);

      const handlePickFile = (file) => {
        setErrorMsg('');
        if (!file) return;
        const name = String(file.name ?? '').trim();
        const dotIdx = name.lastIndexOf('.');
        const ext = dotIdx >= 0 ? name.slice(dotIdx).toLowerCase() : '';
        if (!BIZ_DOC_UPLOAD_EXTS.includes(ext)) {
          setSelectedFile(null);
          setErrorMsg(`业务需求说明书仅支持 ${BIZ_DOC_UPLOAD_EXTS.join(' / ')} 格式`);
          return;
        }
        const size = Number(file.size ?? 0);
        if (size <= 0) {
          setSelectedFile(null);
          setErrorMsg('所选文档为空文件（0 字节），请重新选择');
          return;
        }
        if (size > maxBytes) {
          setSelectedFile(null);
          setErrorMsg(`文档体积超过上限（最大 ${maxMb} MB）`);
          return;
        }
        setSelectedFile(file);
      };

      const handleSubmit = async () => {
        if (!selectedFile || uploading) return;
        setUploading(true);
        setErrorMsg('');
        try {
          const res = await workbenchApi.uploadBusinessReqDoc({
            file: selectedFile,
            fileName: selectedFile.name,
            folderId: selectedFolder?.id || '',
            aiDocFlag: false,
          });
          if (typeof onUploaded === 'function') {
            onUploaded(res);
          }
          if (typeof onClose === 'function') {
            onClose();
          }
        } catch (err) {
          setErrorMsg(err?.message || '上传失败，请稍后重试');
        } finally {
          setUploading(false);
        }
      };

      return h(
        'div',
        {
          className: 'heluo-wb-modal-backdrop',
          'data-testid': 'wb-rdp-upload-modal',
          onMouseDown: (e) => {
            if (e.target === e.currentTarget && !uploading) onClose();
          },
        },
        h(
          'div',
          { ref: dialogRef, tabIndex: -1, className: 'heluo-wb-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '上传业务需求文档' },
          h(
            'div',
            { className: 'heluo-wb-modal-head' },
            h('span', null, '上传业务需求文档'),
            h('button', { type: 'button', className: 'heluo-wb-modal-close', disabled: uploading, onClick: onClose, 'aria-label': '关闭' }, '×'),
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-body' },
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h(
                'div',
                { style: { fontSize: '12px', fontWeight: 600, color: 'var(--wb-text)', display: 'flex', justifyContent: 'space-between', gap: '6px' } },
                h('span', null, '选择本地文档 *'),
                h('span', { style: { fontWeight: 400, fontSize: '11px', color: 'var(--wb-text-muted)' } }, `支持 .doc/.docx/.wps（上限 ${maxMb} MB）`),
              ),
              h('input', {
                ref: fileInputRef,
                type: 'file',
                accept: '.doc,.docx,.wps',
                style: { display: 'none' },
                'data-testid': 'wb-rdp-upload-file-input',
                onChange: (e) => {
                  const f = e?.target?.files?.[0] ?? null;
                  handlePickFile(f);
                },
              }),
              h(
                'div',
                {
                  className: `heluo-wb-upload-zone${selectedFile ? ' has-file' : ''}`,
                  'data-testid': 'wb-rdp-upload-dropzone',
                  onClick: () => {
                    if (!uploading) fileInputRef.current?.click?.();
                  },
                  onDragOver: (e) => {
                    e?.preventDefault?.();
                  },
                  onDrop: (e) => {
                    e?.preventDefault?.();
                    if (uploading) return;
                    const f = e?.dataTransfer?.files?.[0] ?? null;
                    handlePickFile(f);
                  },
                },
                selectedFile
                  ? h(
                    React.Fragment,
                    null,
                    h('strong', { style: { fontSize: '12.5px', color: 'var(--wb-text)' } }, selectedFile.name),
                    h('span', { style: { fontSize: '11px', color: 'var(--wb-text-muted)' } }, `${formatByteSize(selectedFile.size)} · 点击可重新选择`),
                  )
                  : h(
                    React.Fragment,
                    null,
                    h('span', { style: { fontSize: '12.5px', fontWeight: 600, color: 'var(--wb-text)' } }, '点击选择或拖拽业务需求文档至此'),
                    h('span', { style: { fontSize: '11px', color: 'var(--wb-text-muted)' } }, '上传前请确认 Word 未开启修订模式'),
                  ),
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('div', { style: { fontSize: '12px', fontWeight: 600, color: 'var(--wb-text)' } }, '所属文件夹 *（默认 /业务需求文档，可更改）'),
              h(RdpFolderPicker, {
                folderTree: uploadMeta?.folderTree ?? null,
                selectedFolder,
                onSelect: setSelectedFolder,
                loading: metaLoading,
                error: metaError,
                onRetry: () => void loadMeta(),
                disabled: uploading,
                testIdPrefix: 'wb-rdp-upload-folder',
              }),
            ),
            errorMsg
              ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-err', style: { margin: 0 }, 'data-testid': 'wb-rdp-upload-error' }, errorMsg)
              : null,
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-foot' },
            h(
              'button',
              { type: 'button', className: 'heluo-wb-btn-sm', disabled: uploading, onClick: onClose },
              '取消',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-btn-sm heluo-wb-btn-primary',
                'data-testid': 'wb-rdp-upload-submit',
                disabled: uploading || metaLoading || !selectedFile,
                onClick: handleSubmit,
              },
              uploading ? '上传中…' : '确认上传',
            ),
          ),
        ),
      );
    }

    function formatRdpCompactTime(raw) {
      const s = String(raw ?? '').trim();
      const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})/u.exec(s);
      if (m) return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
      return s;
    }

    function RdpDocPublishModal({ doc, onClose, onPublished }) {
      const dialogRef = useRef(null);
      const [loadingVersions, setLoadingVersions] = useState(true);
      const [versionsError, setVersionsError] = useState('');
      const [versionInfo, setVersionInfo] = useState(null);
      const [descr, setDescr] = useState('');
      const [publishing, setPublishing] = useState(false);
      const [errorMsg, setErrorMsg] = useState('');

      useDialogA11y({ open: true, onClose, busy: publishing, containerRef: dialogRef });

      const docId = String(doc?.docId ?? '').trim();
      const reqDocId = String(doc?.iid ?? '').trim();

      const loadVersions = useCallback(async () => {
        if (!docId) return;
        setLoadingVersions(true);
        setVersionsError('');
        try {
          const res = await workbenchApi.getRmpDocVersions(docId);
          setVersionInfo(res);
        } catch (err) {
          setVersionsError(err?.message || '读取文档版本历史失败');
        } finally {
          setLoadingVersions(false);
        }
      }, [docId]);

      useEffect(() => {
        void loadVersions();
      }, [loadVersions]);

      const handlePublish = async () => {
        if (!docId || publishing) return;
        setPublishing(true);
        setErrorMsg('');
        try {
          const res = await workbenchApi.publishRmpDocVersion(docId, {
            reqDocId,
            docverdescr: descr.trim(),
          });
          if (typeof onPublished === 'function') {
            onPublished(res, doc);
          }
          if (typeof onClose === 'function') {
            onClose();
          }
        } catch (err) {
          setErrorMsg(err?.message || '文档发版失败，请稍后重试');
        } finally {
          setPublishing(false);
        }
      };

      const versions = Array.isArray(versionInfo?.versions) ? versionInfo.versions : [];
      const draftVer = versionInfo?.draft?.version || '0.0.1';
      const latestPubVer = versionInfo?.latestPublishedVersion || doc?.lastPubVersion || '';

      return h(
        'div',
        {
          className: 'heluo-wb-modal-backdrop',
          'data-testid': 'wb-rdp-publish-modal',
          onMouseDown: (e) => {
            if (e.target === e.currentTarget && !publishing) onClose();
          },
        },
        h(
          'div',
          { ref: dialogRef, tabIndex: -1, className: 'heluo-wb-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '业务需求文档发版' },
          h(
            'div',
            { className: 'heluo-wb-modal-head' },
            h('span', null, '文档发版'),
            h('button', { type: 'button', className: 'heluo-wb-modal-close', disabled: publishing, onClick: onClose, 'aria-label': '关闭' }, '×'),
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-body' },
            h(
              'div',
              { className: 'heluo-wb-ver-summary', 'data-testid': 'wb-rdp-publish-summary' },
              h('strong', { style: { fontSize: '12.5px', flex: '1 1 100%' } }, doc?.name || '未命名需求文档'),
              doc?.code ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, doc.code) : null,
              doc?.statusName ? h('span', { className: `heluo-wb-tag ${stateTagClass(doc.statusName)}` }, doc.statusName) : null,
              h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, `草稿 v${draftVer}`),
              latestPubVer
                ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue', 'data-testid': 'wb-rdp-publish-latest-ver' }, `最新已发 v${latestPubVer}`)
                : h('span', { className: 'heluo-wb-tag heluo-wb-tag-amber' }, '尚未发版（首版 0.1.0）'),
            ),
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h(
                'div',
                { style: { fontSize: '12px', fontWeight: 600, color: 'var(--wb-text)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
                h('span', null, `历史发版记录（${versions.length}）`),
                versionsError
                  ? h('button', { type: 'button', className: 'heluo-wb-btn-sm', disabled: loadingVersions, onClick: () => void loadVersions() }, '重试')
                  : null,
              ),
              loadingVersions
                ? h('div', { className: 'heluo-wb-empty', style: { padding: '10px' }, 'data-testid': 'wb-rdp-publish-loading' }, '正在加载版本记录…')
                : (versionsError
                  ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-warn', style: { margin: 0 } }, versionsError)
                  : (versions.length === 0
                    ? h('div', { className: 'heluo-wb-empty', style: { padding: '10px' }, 'data-testid': 'wb-rdp-publish-empty-vers' }, '暂无历史发版记录，确认后将按标准规则发布 0.1.0 正式版本并解锁 OA审批。')
                    : h(
                      'div',
                      { className: 'heluo-wb-ver-list', 'data-testid': 'wb-rdp-publish-ver-list' },
                      versions.map((ver, idx) =>
                        h(
                          'div',
                          { key: ver.docVerId || `${ver.version}-${idx}`, className: 'heluo-wb-ver-row', 'data-testid': `wb-rdp-ver-row-${ver.version || idx}` },
                          h(
                            'div',
                            { className: 'heluo-wb-ver-row-head' },
                            h(
                              'div',
                              { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                              h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, `v${ver.version || '--'}`),
                              ver.distributeTypeLabel ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, ver.distributeTypeLabel) : null,
                            ),
                            h(
                              'span',
                              { style: { fontSize: '11px', color: 'var(--wb-text-muted)' } },
                              [ver.creatorName, formatRdpCompactTime(ver.createdTime)].filter(Boolean).join(' · '),
                            ),
                          ),
                          ver.distributeDes ? h('div', { className: 'heluo-wb-ver-desc' }, ver.distributeDes) : null,
                          ver.description ? h('div', { className: 'heluo-wb-ver-desc' }, `说明：${ver.description}`) : null,
                        ),
                      ),
                    ))),
            ),
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('label', { style: { fontSize: '12px', fontWeight: 600, color: 'var(--wb-text)' } }, '版本说明（选填）'),
              h('textarea', {
                className: 'heluo-wb-textarea',
                rows: 3,
                maxLength: 500,
                disabled: publishing,
                'data-testid': 'wb-rdp-publish-descr',
                placeholder: '选填：记录本次发版的核心变更点，留空也可直接发版',
                value: descr,
                onChange: (e) => setDescr(e?.target?.value ?? ''),
              }),
            ),
            errorMsg
              ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-err', style: { margin: 0 }, 'data-testid': 'wb-rdp-publish-error' }, errorMsg)
              : null,
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-foot' },
            h(
              'button',
              { type: 'button', className: 'heluo-wb-btn-sm', disabled: publishing, onClick: onClose },
              '取消',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-btn-sm heluo-wb-btn-primary',
                'data-testid': 'wb-rdp-publish-submit',
                disabled: publishing || !docId,
                onClick: handlePublish,
              },
              publishing ? '发版中…' : '确认发版',
            ),
          ),
        ),
      );
    }

    function isBusinessReqDocItem(doc) {
      if (!doc || typeof doc !== 'object') return false;
      const dtCode = String(doc.docTypeCode ?? doc.idoc_typevpval ?? '').trim();
      if (dtCode === '1') return true;
      const dt = String(doc.docType ?? doc.idoc_type ?? '').trim();
      return /业务需求/u.test(dt);
    }

    const oaSubmittedListeners = new Set();
    const oaSubmittedByDraftId = new Map();

    function notifyOaSubmitted(payload) {
      for (const fn of [...oaSubmittedListeners]) {
        try { fn(payload); } catch {}
      }
    }

    function subscribeOaSubmitted(fn) {
      if (typeof fn !== 'function') return () => {};
      oaSubmittedListeners.add(fn);
      return () => oaSubmittedListeners.delete(fn);
    }

    function rememberOaSubmitted(draftId, result) {
      const key = String(draftId ?? '').trim();
      if (!key) return;
      if (oaSubmittedByDraftId.size >= 100) {
        const oldest = oaSubmittedByDraftId.keys().next().value;
        if (oldest !== undefined) oaSubmittedByDraftId.delete(oldest);
      }
      oaSubmittedByDraftId.set(key, result);
    }

    function extractBusReqIdFromError(err) {
      const direct = String(err?.busReqId ?? err?.details?.busReqId ?? '').trim();
      if (direct) return direct;
      const msg = String(err?.message ?? '');
      const m = msg.match(/busReqId[:：\s]+([A-Za-z0-9_-]+)/u);
      return m ? m[1] : '';
    }

    function RequirementDomain({
      reqData,
      myDocsData,
      subTab,
      onSubTabChange,
      myDocScope,
      myDocSearch,
      onMyDocScopeChange,
      onMyDocSearchChange,
      onMyDocSearchSubmit,
      onMyDocSearchClear,
      onMyDocLoadMore,
      onMyDocRetry,
      selectedOaDocs = [],
      onToggleOaDocSelect,
      onClearOaDocSelection,
      onTriggerOaApprove,
      handoffTip = '',
      handoffAnchor = null,
      onDismissHandoffTip,
      onOpenDocUpload,
      onOpenDocPublish,
      busyAction = false,
      reqListView,
      search,
      onSearchChange,
      onSearchSubmit,
      onReqListViewChange,
      onOpenClarify,
      onTriggerReqAction,
      onTriggerStoryAction,
      brandLabels = DEFAULT_BRAND_LABELS,
      loading,
    }) {
      const dopLabel = brandLabels?.dopPlatformName || 'DOP';
      const reqItems = Array.isArray(reqData?.requirements?.items) ? reqData.requirements.items : [];
      const storyItems = Array.isArray(reqData?.stories?.items) ? reqData.stories.items : [];
      const rawDocItems = Array.isArray(myDocsData?.items) ? myDocsData.items : [];
      const docItems = rawDocItems.filter(isBusinessReqDocItem);
      const filteredOutDocCount = rawDocItems.length - docItems.length;
      const docHasMore = Boolean(myDocsData?.hasMore);
      const rawDocTotal = Number.isFinite(Number(myDocsData?.totalRows)) ? Number(myDocsData.totalRows) : rawDocItems.length;
      const docTotal = docHasMore
        ? Math.max(docItems.length, rawDocTotal - filteredOutDocCount)
        : docItems.length;
      const [batchOaMode, setBatchOaMode] = useState(false);
      const proposableDocs = docItems.filter((doc) => Boolean(doc?.oaProposable && doc?.docId));
      const handleToggleBatchOaMode = () => {
        setBatchOaMode((prev) => {
          if (prev && typeof onClearOaDocSelection === 'function') {
            onClearOaDocSelection();
          }
          return !prev;
        });
      };
      const handleSelectAllProposable = () => {
        if (typeof onToggleOaDocSelect !== 'function') return;
        const selectedSet = new Set((selectedOaDocs || []).map((d) => d.docId));
        for (const doc of proposableDocs) {
          if (!selectedSet.has(doc.docId)) onToggleOaDocSelect(doc);
        }
      };
      const rawReqTotal = Number(reqData?.requirements?.totalItems);
      const rawReqPages = Number(reqData?.requirements?.totalPages);
      const reqHasMore = Number.isFinite(rawReqTotal) && rawReqTotal > reqItems.length && (!Number.isFinite(rawReqPages) || rawReqPages > 1);
      const reqTotal = reqHasMore ? rawReqTotal : reqItems.length;

      const rawStoryTotal = Number(reqData?.stories?.totalItems);
      const rawStoryPages = Number(reqData?.stories?.totalPages);
      const storyHasMore = Number.isFinite(rawStoryTotal) && rawStoryTotal > storyItems.length && (!Number.isFinite(rawStoryPages) || rawStoryPages > 1);
      const storyTotal = storyHasMore ? rawStoryTotal : storyItems.length;
      const rdpPortalHref = sanitizePortalHref(myDocsData?.portalUrl);
      const docLoading = Boolean(myDocsData?.loading);
      const docLoadingMore = Boolean(myDocsData?.loadingMore);
      const docError = String(myDocsData?.error ?? '');

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '9px' } },
        h(
          'div',
          { className: 'heluo-wb-subtabs', role: 'tablist', 'aria-label': '需求子页签' },
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': subTab === 'docs',
              'data-testid': 'wb-subtab-docs',
              className: `heluo-wb-subtab${subTab === 'docs' ? ' active' : ''}`,
              onClick: () => onSubTabChange('docs'),
            },
            `我的需求文档 (${docTotal})`,
          ),
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': subTab === 'reqs',
              'data-testid': 'wb-subtab-reqs',
              className: `heluo-wb-subtab${subTab === 'reqs' ? ' active' : ''}`,
              onClick: () => onSubTabChange('reqs'),
            },
            `我的需求 (${reqTotal})`,
          ),
          h(
            'button',
            {
              type: 'button',
              role: 'tab',
              'aria-selected': subTab === 'stories',
              'data-testid': 'wb-subtab-stories',
              className: `heluo-wb-subtab${subTab === 'stories' ? ' active' : ''}`,
              onClick: () => onSubTabChange('stories'),
            },
            `我的用户故事 (${storyTotal})`,
          ),
        ),
        subTab === 'docs'
          ? h(
            React.Fragment,
            null,
            h(
              'div',
              { className: 'heluo-wb-filter-bar', style: { position: 'relative' } },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' } },
                h(SegmentedSwitch, {
                  options: [
                    { key: 'mine', label: '我负责的' },
                    { key: 'assigned', label: '分给我的' },
                    { key: 'all', label: '全部' },
                  ],
                  value: myDocScope,
                  onChange: onMyDocScopeChange,
                  testIdPrefix: 'wb-mydoc-scope',
                }),
                h(
                  'div',
                  { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-ai-tech-btn',
                      'data-testid': 'wb-req-clarify-btn',
                      onClick: onOpenClarify,
                    },
                    h(
                      'svg',
                      { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
                      h('path', {
                        d: 'M8 1.5l1.45 3.95L13.5 7l-4.05 1.55L8 12.5l-1.45-3.95L2.5 7l4.05-1.55L8 1.5zm4.6 8.3l.65 1.75 1.75.65-1.75.65-.65 1.75-.65-1.75-1.75-.65 1.75-.65.65-1.75z',
                        fill: 'currentColor',
                      }),
                    ),
                    '智能生成业需文档',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm',
                      'data-testid': 'wb-mydoc-upload-btn',
                      onClick: onOpenDocUpload,
                    },
                    '上传文档',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: `heluo-wb-btn-sm${batchOaMode ? ' primary' : ''}`,
                      'data-testid': 'wb-mydoc-batch-oa-toggle',
                      disabled: busyAction,
                      onClick: handleToggleBatchOaMode,
                    },
                    batchOaMode ? '取消批量' : '批量OA审批',
                  ),
                ),
              ),
              h(
                'div',
                { className: 'heluo-wb-search-row' },
                h('input', {
                  type: 'search',
                  className: 'heluo-wb-input',
                  'data-testid': 'wb-mydoc-search',
                  placeholder: '输入需求文档名称…',
                  value: myDocSearch,
                  onChange: (e) => onMyDocSearchChange(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter') onMyDocSearchSubmit();
                  },
                }),
                myDocSearch
                  ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm',
                      style: { height: '30px' },
                      'data-testid': 'wb-mydoc-search-clear',
                      'aria-label': '清空文档搜索',
                      disabled: docLoading,
                      onClick: onMyDocSearchClear,
                    },
                    '清空',
                  )
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm',
                    style: { height: '30px' },
                    'data-testid': 'wb-mydoc-search-btn',
                    onClick: onMyDocSearchSubmit,
                    disabled: docLoading,
                  },
                  '搜索',
                ),
              ),
              handoffTip && handoffAnchor?.target === 'batch-oa'
                ? h(DraftHandoffCue, {
                  text: handoffTip,
                  pulseKey: `${handoffAnchor?.seq || 0}:${handoffTip}`,
                  testId: 'wb-handoff-banner',
                  floating: true,
                  placement: 'bottom-right',
                  autoFadeMs: 4500,
                  onDismiss: onDismissHandoffTip,
                })
                : null,
            ),
            docError
              ? h(
                'div',
                { className: 'heluo-wb-banner heluo-wb-banner-err', style: { margin: 0 }, 'data-testid': 'wb-mydoc-error' },
                h('span', null, docError),
                h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: onMyDocRetry }, '重试'),
              )
              : null,
            batchOaMode
              ? h(
                'div',
                { className: 'heluo-wb-oa-batch', 'data-testid': 'wb-mydoc-oa-batch-bar' },
                h(
                  'span',
                  null,
                  selectedOaDocs.length > 0
                    ? `已选 ${selectedOaDocs.length} 份文档`
                    : `请勾选待提交文档（当前页可提 ${proposableDocs.length} 份）`,
                ),
                h(
                  'div',
                  { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                  proposableDocs.length > 0 && selectedOaDocs.length < proposableDocs.length
                    ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-btn-sm',
                        'data-testid': 'wb-mydoc-oa-batch-select-all',
                        disabled: busyAction,
                        onClick: handleSelectAllProposable,
                      },
                      '全选',
                    )
                    : null,
                  selectedOaDocs.length > 0
                    ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-btn-sm',
                        'data-testid': 'wb-mydoc-oa-batch-clear',
                        disabled: busyAction,
                        onClick: onClearOaDocSelection,
                      },
                      '清空',
                    )
                    : null,
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm heluo-wb-btn-primary',
                      'data-testid': 'wb-mydoc-oa-batch-submit',
                      disabled: busyAction || selectedOaDocs.length === 0,
                      onClick: async () => {
                        if (onTriggerOaApprove) {
                          await onTriggerOaApprove(selectedOaDocs, { target: 'batch-oa' });
                        }
                        setBatchOaMode(false);
                      },
                    },
                    selectedOaDocs.length > 0 ? `提交批量OA审批 (${selectedOaDocs.length})` : '提交批量OA审批',
                  ),
                ),
              )
              : null,
            docLoading && docItems.length === 0
              ? h('div', { className: 'heluo-wb-empty' }, '正在加载需求文档…')
              : (docItems.length === 0
                ? h(
                  'div',
                  { className: 'heluo-wb-empty', 'data-testid': 'wb-mydoc-empty' },
                  myDocScope === 'assigned'
                    ? '当前暂无分给我的在办编写任务文档'
                    : '暂无符合条件的需求文档',
                )
                : h(
                  React.Fragment,
                  null,
                  docItems.map((doc, idx) => {
                    const docHref = sanitizePortalHref(doc.portalUrl);
                    const rowKey = doc.docId || doc.iid || doc.code || `doc-${idx}`;
                    const ownerLabel = doc.ownerName || doc.currentHandler;
                    const canProposeOa = Boolean(doc.oaProposable && doc.docId);
                    const isSelected = canProposeOa
                      && Array.isArray(selectedOaDocs)
                      && selectedOaDocs.some((item) => item.docId === doc.docId);
                    const publishLabel = (() => {
                      const explicit = String(doc.publishStatusLabel ?? '').trim();
                      if (explicit && explicit !== '已入库') return explicit;
                      const raw = String(doc.statusName ?? '').trim();
                      const lastPub = String(doc.lastPubVersion ?? '').trim();
                      const ver = String(doc.version ?? '').trim();
                      if (raw === '已发版' || lastPub !== '') return '已发版';
                      if (raw === '草稿' || raw === '编写中' || raw === '已入库' || ver === '0.0.1') return '草稿';
                      return raw;
                    })();
                    const oaLabel = (() => {
                      const raw = String(doc.oaStateLabel ?? '').trim();
                      if (!raw) return '';
                      if (raw === '未提出') return 'OA未提出';
                      if (raw === '已提出') return 'OA已提出';
                      return raw;
                    })();
                    const oaTagCls = oaLabel === 'OA已提出'
                      ? 'heluo-wb-tag-green'
                      : (oaLabel === 'OA未提出' ? 'heluo-wb-tag-amber' : 'heluo-wb-tag-gray');
                    const pubTagCls = publishLabel === '已发版'
                      ? 'heluo-wb-tag-blue'
                      : (publishLabel === '草稿' ? 'heluo-wb-tag-purple' : 'heluo-wb-tag-gray');
                    return h(
                      'div',
                      {
                        key: rowKey,
                        className: `heluo-wb-item${isSelected ? ' selected' : ''}`,
                        'data-testid': `wb-mydoc-item-${rowKey}`,
                      },
                      h(
                        'div',
                        { className: 'heluo-wb-item-top' },
                        h(
                          'div',
                          { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
                          batchOaMode && canProposeOa
                            ? h('input', {
                              type: 'checkbox',
                              className: 'heluo-wb-doc-chk',
                              'data-testid': `wb-mydoc-chk-${rowKey}`,
                              'aria-label': `选择文档 ${doc.name || rowKey}`,
                              checked: isSelected,
                              onChange: () => onToggleOaDocSelect && onToggleOaDocSelect(doc),
                            })
                            : null,
                          h('span', { className: 'heluo-wb-item-code' }, doc.code || doc.docId || '--'),
                        ),
                        h(
                          'div',
                          { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap', justifyContent: 'flex-end' } },
                          oaLabel
                            ? h('span', { className: `heluo-wb-tag ${oaTagCls}`, 'data-testid': `wb-mydoc-oa-tag-${rowKey}` }, oaLabel)
                            : null,
                          publishLabel
                            ? h('span', { className: `heluo-wb-tag ${pubTagCls}`, 'data-testid': `wb-mydoc-pub-tag-${rowKey}` }, publishLabel)
                            : null,
                        ),
                      ),
                      h(
                        'div',
                        { className: 'heluo-wb-item-title' },
                        docHref
                          ? h(
                            'a',
                            {
                              href: docHref,
                              target: '_blank',
                              rel: 'noopener noreferrer',
                              className: 'heluo-wb-link',
                              'data-testid': `wb-mydoc-link-${rowKey}`,
                              onClick: (e) => {
                                e.preventDefault();
                                openExternalUrl(docHref);
                              },
                            },
                            doc.name || '未命名需求文档',
                            ' ↗',
                          )
                          : (doc.name || '未命名需求文档'),
                      ),
                      h(
                        'div',
                        { className: 'heluo-wb-item-meta' },
                        doc.version ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, `v${doc.version}`) : null,
                        ownerLabel ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-purple' }, `负责人: ${ownerLabel}`) : null,
                        doc.departmentName ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, doc.departmentName) : null,
                        doc.modifiedDate ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, doc.modifiedDate) : null,
                      ),
                      canProposeOa
                        ? h(
                          'div',
                          { className: 'heluo-wb-item-actions', style: { justifyContent: 'flex-end' } },
                          h(
                            'span',
                            { className: 'heluo-wb-cue-anchor' },
                            handoffTip && handoffAnchor?.target === 'doc-oa' && handoffAnchor?.key === doc.docId
                              ? h(DraftHandoffCue, {
                                text: handoffTip,
                                pulseKey: `${handoffAnchor?.seq || 0}:${doc.docId}`,
                                testId: 'wb-handoff-banner',
                                floating: true,
                                placement: 'left',
                                autoFadeMs: 4500,
                                onDismiss: onDismissHandoffTip,
                              })
                              : null,
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'heluo-wb-btn-sm',
                                'data-testid': `wb-mydoc-oa-btn-${rowKey}`,
                                disabled: busyAction,
                                onClick: () => onTriggerOaApprove && onTriggerOaApprove([doc], { target: 'doc-oa', key: doc.docId }),
                              },
                              'OA审批',
                            ),
                          ),
                        )
                        : null,
                    );
                  }),
                  docHasMore
                    ? h(
                      'div',
                      { style: { display: 'flex', justifyContent: 'center', paddingTop: '2px' } },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'heluo-wb-btn-sm',
                          'data-testid': 'wb-mydoc-load-more',
                          disabled: docLoadingMore,
                          onClick: onMyDocLoadMore,
                        },
                        docLoadingMore
                          ? '正在加载…'
                          : (myDocScope === 'assigned' ? '继续扫描更多' : '加载更多'),
                      ),
                    )
                    : null,
                )),
          )
          : (subTab === 'reqs'
          ? h(
            React.Fragment,
            null,
            h(
              'div',
              { className: 'heluo-wb-filter-bar' },
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' } },
                h(SegmentedSwitch, {
                  options: [
                    { key: 'managedByMe', label: '我负责' },
                    { key: 'acceptanceByMe', label: '待我验收' },
                    { key: 'appliedByMe', label: '我申请' },
                    { key: 'participantHasMe', label: '我参与' },
                  ],
                  value: reqListView,
                  onChange: onReqListViewChange,
                  testIdPrefix: 'wb-myreq-view',
                }),
              ),
              h(
                'div',
                { className: 'heluo-wb-search-row' },
                h('input', {
                  type: 'search',
                  className: 'heluo-wb-input',
                  placeholder: '按需求号或标题检索...',
                  value: search,
                  onChange: (e) => onSearchChange(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter') onSearchSubmit();
                  },
                }),
                h('button', { type: 'button', className: 'heluo-wb-btn-sm', style: { height: '30px' }, onClick: onSearchSubmit, disabled: loading }, loading ? '查询中...' : '搜索'),
              ),
            ),
            loading
              ? h(LoadingBar, { text: '正在加载需求列表...', compact: true, testId: 'wb-req-loading-bar' })
              : null,
            reqItems.length === 0
              ? (loading ? null : h('div', { className: 'heluo-wb-empty' }, '当前视角暂无需求记录'))
              : h(
                'div',
                {
                  className: loading ? 'heluo-wb-dimmed' : '',
                  style: { display: 'flex', flexDirection: 'column', gap: '9px' },
                },
                reqItems.map((req) => {
                const stateLabel = `${req.stage?.name ?? '--'} · ${req.state?.name ?? '--'}`;
                return h(
                  'div',
                  { key: req.requirementId || req.requirementNo, className: 'heluo-wb-item' },
                  h(
                    'div',
                    { className: 'heluo-wb-item-top' },
                    req.portalUrl
                      ? h(
                        'a',
                        {
                          href: sanitizePortalHref(req.portalUrl) || '#',
                          target: '_blank',
                          rel: 'noopener noreferrer',
                          className: 'heluo-wb-link heluo-wb-item-code',
                          onClick: (e) => {
                            e.preventDefault();
                            openExternalUrl(req.portalUrl);
                          },
                        },
                        req.requirementNo || req.requirementId,
                        ' ↗',
                      )
                      : h('span', { className: 'heluo-wb-item-code' }, req.requirementNo || req.requirementId),
                    h('span', { className: `heluo-wb-tag ${stateTagClass(req.state?.name || req.stage?.name)}` }, stateLabel),
                  ),
                  h('div', { className: 'heluo-wb-item-title' }, req.requirementName || '未命名需求'),
                  h(
                    'div',
                    { className: 'heluo-wb-item-meta' },
                    req.projectName ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, req.projectName) : null,
                    req.managerUser?.name ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, `经理: ${req.managerUser.name}`) : null,
                    req.businessOwnerUser?.name ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-purple' }, `业务: ${req.businessOwnerUser.name}`) : null,
                  ),
                  h(
                    'div',
                    { className: 'heluo-wb-item-actions' },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-btn-sm primary',
                        onClick: () => onTriggerReqAction(req.requirementId, 'split'),
                      },
                      '拆解用户故事',
                    ),
                  ),
                );
              }),
                reqHasMore
                  ? h(
                    'div',
                    { style: { textAlign: 'center', fontSize: '11.5px', color: 'var(--wb-text-muted)', padding: '2px 0' } },
                    `当前已展示 ${reqItems.length} / 共 ${reqTotal} 条（可输入关键词缩小检索范围）`,
                  )
                  : null,
              ),
          )
          : h(
            React.Fragment,
            null,
            loading
              ? h(LoadingBar, { text: '正在加载用户故事...', compact: true, testId: 'wb-req-loading-bar' })
              : null,
            storyItems.length === 0
              ? (loading ? null : h('div', { className: 'heluo-wb-empty' }, '暂无待处理用户故事'))
              : h(
                'div',
                {
                  className: loading ? 'heluo-wb-dimmed' : '',
                  style: { display: 'flex', flexDirection: 'column', gap: '9px' },
                },
                storyItems.map((st) => {
              const delayed = Boolean(st.scheduleDelay || st.releaseDelay);
              const stateText = st.state?.name ?? '--';
              return h(
                'div',
                { key: st.id || st.code, className: 'heluo-wb-item' },
                h(
                  'div',
                  { className: 'heluo-wb-item-top' },
                  st.portalUrl
                    ? h(
                      'a',
                      {
                        href: sanitizePortalHref(st.portalUrl) || '#',
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        className: 'heluo-wb-link heluo-wb-item-code',
                        onClick: (e) => {
                          e.preventDefault();
                          openExternalUrl(st.portalUrl);
                        },
                      },
                      st.code || st.id,
                      ' ↗',
                    )
                    : h('span', { className: 'heluo-wb-item-code' }, st.code || st.id),
                  h('span', { className: `heluo-wb-tag ${delayed ? 'heluo-wb-tag-red' : stateTagClass(stateText)}` }, stateText),
                ),
                h('div', { className: 'heluo-wb-item-title' }, st.summary || '未命名故事'),
                h(
                  'div',
                  { className: 'heluo-wb-item-meta' },
                  st.assignee?.name ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, `经办: ${st.assignee.name}`) : null,
                  st.planOnlineDate ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, `计划上线: ${String(st.planOnlineDate).slice(0, 10)}`) : null,
                  delayed ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-red' }, st.scheduleDelay ? '排期延期' : '发布延期') : null,
                ),
                h(
                  'div',
                  { className: 'heluo-wb-item-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm primary',
                      onClick: () => onTriggerStoryAction(st.id || st.code),
                    },
                    'AC / 设计澄清',
                  ),
                  st.portalUrl
                    ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-sso-link',
                        'data-testid': 'wb-open-story-portal',
                        onClick: () => openExternalUrl(st.portalUrl),
                      },
                      `${dopLabel} ↗`,
                    )
                    : null,
                ),
              );
            }),
                storyHasMore
                  ? h(
                    'div',
                    { style: { textAlign: 'center', fontSize: '11.5px', color: 'var(--wb-text-muted)', padding: '2px 0' } },
                    `当前已展示 ${storyItems.length} / 共 ${storyTotal} 条（更多故事可在 ${dopLabel} 平台查看）`,
                  )
                  : null,
              ),
          )),
      );
    }

    function ReqClarifyModal({
      initialRequirements = [],
      canOpenNewSession = true,
      brandLabels = DEFAULT_BRAND_LABELS,
      onClose,
      onBuildPrompt,
      busy,
    }) {
      const rdpLabel = brandLabels?.rdpPlatformName || 'RDP';
      const dopLabel = brandLabels?.dopPlatformName || 'DOP';
      const [templates, setTemplates] = useState([...DEFAULT_CLARIFY_TEMPLATES]);
      const [selectedTplId, setSelectedTplId] = useState(DEFAULT_CLARIFY_TEMPLATE.templateId);
      const [tplLoading, setTplLoading] = useState(false);

      const [idea, setIdea] = useState('');
      const [refTab, setRefTab] = useState('rmp');
      const [localFiles, setLocalFiles] = useState([]);
      const [dragActive, setDragActive] = useState(false);
      const [useNewSession, setUseNewSession] = useState(Boolean(canOpenNewSession));
      const [showNewSessionTip, setShowNewSessionTip] = useState(false);

      const [quickSearch, setQuickSearch] = useState('');
      const [latestOnly, setLatestOnly] = useState(true);
      const [rmpList, setRmpList] = useState([]);
      const [rmpSearching, setRmpSearching] = useState(false);
      const [expandedDocId, setExpandedDocId] = useState('');
      const [outlinesByDoc, setOutlinesByDoc] = useState({});

      const [reqKeyword, setReqKeyword] = useState('');
      const [reqList, setReqList] = useState(() => (Array.isArray(initialRequirements) ? initialRequirements : []));
      const [reqSearching, setReqSearching] = useState(false);
      const [attachmentsByReq, setAttachmentsByReq] = useState({});
      const [loadingAttReqIds, setLoadingAttReqIds] = useState({});

      const [selectedRmpDocs, setSelectedRmpDocs] = useState([]);
      const [selectedReqs, setSelectedReqs] = useState([]);
      const [statusErr, setStatusErr] = useState('');

      const dialogRef = useRef(null);
      useDialogA11y({ open: true, onClose, busy, containerRef: dialogRef });
      const fileInputRef = useRef(null);
      const rmpAbortRef = useRef(null);
      const rmpSeqRef = useRef(0);
      const reqAbortRef = useRef(null);
      const reqSeqRef = useRef(0);
      const outlineAbortRef = useRef(null);
      const outlineSeqRef = useRef(0);

      useEffect(() => {
        if (Array.isArray(initialRequirements) && initialRequirements.length > 0 && !reqKeyword.trim()) {
          setReqList((prev) => (prev.length === 0 ? initialRequirements : prev));
        }
      }, [initialRequirements, reqKeyword]);

      useEffect(() => {
        if (!canOpenNewSession) setUseNewSession(false);
      }, [canOpenNewSession]);

      useEffect(() => {
        const ac = new AbortController();
        setTplLoading(true);
        workbenchApi.listTemplates({ signal: ac.signal })
          .then((res) => {
            if (ac.signal.aborted) return;
            const items = filterBusinessReqTemplates(res?.items);
            setTemplates(items);
            const defItem = items.find((it) => it.isDefault) ?? items[0];
            setSelectedTplId(String(defItem.templateId));
          })
          .catch(() => {
            // 在线模板不可用时保持内置 V1.6 默认选项
          })
          .finally(() => {
            if (!ac.signal.aborted) setTplLoading(false);
          });
        return () => ac.abort();
      }, []);

      const searchRmp = useCallback(async () => {
        const mySeq = ++rmpSeqRef.current;
        if (rmpAbortRef.current) rmpAbortRef.current.abort();
        const ac = new AbortController();
        rmpAbortRef.current = ac;
        setRmpSearching(true);
        setStatusErr('');
        try {
          const res = await workbenchApi.searchRmpDocs({ quickSearch, latestOnly }, { signal: ac.signal });
          if (mySeq === rmpSeqRef.current) {
            setRmpList(Array.isArray(res?.items) ? res.items : []);
          }
        } catch (err) {
          if (err?.name !== 'AbortError' && mySeq === rmpSeqRef.current) {
            setStatusErr(err?.message || `检索 ${rdpLabel} 文档失败`);
          }
        } finally {
          if (mySeq === rmpSeqRef.current) setRmpSearching(false);
        }
      }, [quickSearch, latestOnly, rdpLabel]);

      const searchReqs = useCallback(async () => {
        const mySeq = ++reqSeqRef.current;
        if (reqAbortRef.current) reqAbortRef.current.abort();
        const ac = new AbortController();
        reqAbortRef.current = ac;
        setReqSearching(true);
        setStatusErr('');
        try {
          const res = await workbenchApi.getRequirements(
            { view: 'managedByMe', search: reqKeyword.trim() },
            { signal: ac.signal },
          );
          if (mySeq === reqSeqRef.current) {
            setReqList(Array.isArray(res?.requirements?.items) ? res.requirements.items : []);
          }
        } catch (err) {
          if (err?.name !== 'AbortError' && mySeq === reqSeqRef.current) {
            setStatusErr(err?.message || `查询 ${dopLabel} 需求失败`);
          }
        } finally {
          if (mySeq === reqSeqRef.current) setReqSearching(false);
        }
      }, [reqKeyword, dopLabel]);

      useEffect(() => {
        if (refTab !== 'rmp') return undefined;
        const timer = setTimeout(() => {
          void searchRmp();
        }, 300);
        return () => {
          clearTimeout(timer);
          if (rmpAbortRef.current) rmpAbortRef.current.abort();
        };
      }, [refTab, searchRmp]);

      useEffect(() => () => {
        if (reqAbortRef.current) reqAbortRef.current.abort();
        if (outlineAbortRef.current) outlineAbortRef.current.abort();
      }, []);

      const toggleRmpDoc = (doc) => {
        const id = String(doc?.docid ?? doc?.iid ?? doc?.docId ?? '').trim();
        if (!id) return;
        setSelectedRmpDocs((prev) => {
          if (prev.some((d) => d.docId === id)) {
            return prev.filter((d) => d.docId !== id);
          }
          if (prev.length >= 10) return prev;
          return [
            ...prev,
            {
              docId: id,
              docName: String(doc.docname ?? doc.docName ?? doc.name ?? id),
              docVer: String(doc.docver ?? doc.docVer ?? ''),
              sections: [],
            },
          ];
        });
      };

      const toggleRmpSectionsOpen = async (docId) => {
        if (expandedDocId === docId) {
          setExpandedDocId('');
          return;
        }
        setExpandedDocId(docId);
        if (outlinesByDoc[docId]) return;
        const mySeq = ++outlineSeqRef.current;
        if (outlineAbortRef.current) outlineAbortRef.current.abort();
        const ac = new AbortController();
        outlineAbortRef.current = ac;
        try {
          const res = await workbenchApi.getRmpOutline({ docId }, { signal: ac.signal });
          if (mySeq === outlineSeqRef.current) {
            setOutlinesByDoc((prev) => ({ ...prev, [docId]: Array.isArray(res?.nodes) ? res.nodes : [] }));
          }
        } catch (err) {
          if (err?.name !== 'AbortError') {
            setStatusErr(err?.message || '读取文档章节失败');
          }
        }
      };

      const toggleRmpSectionNode = (docId, node) => {
        const nodeIid = String(node?.idoc_id ?? node?.doc_outline_id ?? node?.iid ?? '').trim();
        if (!nodeIid) return;
        setSelectedRmpDocs((prev) => prev.map((doc) => {
          if (doc.docId !== docId) return doc;
          const exists = doc.sections.some((s) => s.iid === nodeIid);
          if (exists) {
            return { ...doc, sections: doc.sections.filter((s) => s.iid !== nodeIid) };
          }
          if (doc.sections.length >= 12) return doc;
          return {
            ...doc,
            sections: [
              ...doc.sections,
              { iid: nodeIid, scode: String(node.scode ?? ''), sname: String(node.sname ?? '') },
            ],
          };
        }));
      };

      const ensureReqAttachments = async (reqId) => {
        if (!reqId || attachmentsByReq[reqId] || loadingAttReqIds[reqId]) return;
        setLoadingAttReqIds((prev) => ({ ...prev, [reqId]: true }));
        try {
          const res = await workbenchApi.listRequirementAttachments(reqId);
          setAttachmentsByReq((prev) => ({
            ...prev,
            [reqId]: Array.isArray(res?.items) ? res.items : [],
          }));
        } catch {
          setAttachmentsByReq((prev) => ({ ...prev, [reqId]: [] }));
        } finally {
          setLoadingAttReqIds((prev) => ({ ...prev, [reqId]: false }));
        }
      };

      const toggleRequirement = (req) => {
        const reqId = String(req?.requirementId ?? req?.id ?? '').trim();
        if (!reqId) return;
        const already = selectedReqs.some((r) => r.requirementId === reqId);
        if (already) {
          setSelectedReqs((prev) => prev.filter((r) => r.requirementId !== reqId));
          return;
        }
        if (selectedReqs.length >= 10) return;
        setSelectedReqs((prev) => [
          ...prev,
          {
            requirementId: reqId,
            no: String(req.requirementNo ?? req.no ?? ''),
            name: String(req.requirementName ?? req.name ?? reqId),
            attachments: [],
          },
        ]);
        void ensureReqAttachments(reqId);
      };

      const toggleReqAttachment = (reqId, att) => {
        const attId = String(att?.attachmentId ?? att?.id ?? '').trim();
        if (!attId) return;
        const fileName = String(att?.fileName ?? att?.name ?? attId);
        setSelectedReqs((prev) => prev.map((r) => {
          if (r.requirementId !== reqId) return r;
          const exists = r.attachments.some((a) => a.attachmentId === attId);
          if (exists) {
            return { ...r, attachments: r.attachments.filter((a) => a.attachmentId !== attId) };
          }
          if (r.attachments.length >= 8) return r;
          return { ...r, attachments: [...r.attachments, { attachmentId: attId, fileName }] };
        }));
      };

      const selectedTemplate = templates.find((t) => String(t.templateId) === String(selectedTplId))
        ?? templates[0]
        ?? DEFAULT_CLARIFY_TEMPLATE;
      const isInitiationTemplate = String(selectedTemplate.templateId || '').includes('initiation')
        || String(selectedTemplate.name || '').includes('立项')
        || String(selectedTemplate.name || '').includes('业务需求方案');
      const effectiveNewSession = Boolean(useNewSession && canOpenNewSession);
      const newSessionTipText = canOpenNewSession
        ? '推荐开启新会话，可避免当前对话历史上下文干扰，需求澄清与文档生成效果更好。'
        : '当前宿主版本暂不支持自动新建会话，将直接写入当前会话草稿箱。';

      const appendLocalFiles = (rawList) => {
        const incoming = Array.from(rawList || []).filter((f) => f && typeof f.name === 'string' && f.name.trim() !== '');
        if (incoming.length === 0) return;
        const MAX_FILES = 10;
        const MAX_FILE_BYTES = 20 * 1024 * 1024;
        const rejectedNames = [];
        let overCap = false;
        const next = [...localFiles];
        const seen = new Set(localFiles.map((x) => `${x.name}::${x.size ?? 0}::${x.lastModified ?? 0}`));
        for (const f of incoming) {
          if ((f.size ?? 0) > MAX_FILE_BYTES) {
            rejectedNames.push(`${f.name}(超过 20 MB)`);
            continue;
          }
          const k = `${f.name}::${f.size ?? 0}::${f.lastModified ?? 0}`;
          if (seen.has(k)) continue;
          if (next.length >= MAX_FILES) {
            overCap = true;
            break;
          }
          seen.add(k);
          next.push(f);
        }
        setLocalFiles(next);
        if (rejectedNames.length > 0 || overCap) {
          const msgs = [];
          if (rejectedNames.length > 0) msgs.push(`已跳过超限文件：${rejectedNames.join('、')}`);
          if (overCap) msgs.push(`单次最多附加 ${MAX_FILES} 个本地文件`);
          setStatusErr(msgs.join('；'));
        } else {
          setStatusErr('');
        }
      };

      const handleSubmit = async () => {
        setStatusErr('');
        const trimmedIdea = idea.trim();
        if (!trimmedIdea && selectedRmpDocs.length === 0 && selectedReqs.length === 0 && localFiles.length === 0) {
          setStatusErr('请填写业务诉求、选择平台参考资料，或拖入本地文件');
          return;
        }
        try {
          await onBuildPrompt(
            {
              actionKey: 'req.clarify.start',
              templateId: String(selectedTemplate.templateId),
              templateName: String(selectedTemplate.name),
              idea: trimmedIdea,
              rmpDocs: selectedRmpDocs,
              requirements: selectedReqs,
              localFiles: localFiles.map((f) => ({
                name: String(f.name || ''),
                size: Number.isFinite(Number(f.size)) ? Number(f.size) : 0,
                type: String(f.type || ''),
              })),
            },
            localFiles,
            { openNewSession: effectiveNewSession },
          );
        } catch (err) {
          setStatusErr(err?.message || '生成提示词失败');
        }
      };

      return h(
        'div',
        {
          className: 'heluo-wb-modal-backdrop',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '需求澄清与编写',
          'data-testid': 'wb-req-clarify-modal',
          onMouseDown: createBackdropMouseDown(onClose, busy),
        },
        h(
          'div',
          { ref: dialogRef, tabIndex: -1, className: 'heluo-wb-modal' },
          h(
            'div',
            { className: 'heluo-wb-modal-head' },
            h('span', null, '需求澄清与编写'),
            h('button', { type: 'button', className: 'heluo-wb-modal-close', onClick: onClose, 'aria-label': '关闭' }, '✕'),
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-body' },
            h(
              'div',
              { className: 'heluo-wb-cfg-field' },
              h(
                'label',
                { className: 'heluo-wb-cfg-label', htmlFor: 'wb-clarify-tpl-select' },
                h('span', null, '目标文档模板'),
                tplLoading ? h('span', { className: 'heluo-wb-cfg-hint' }, '加载目录中...') : null,
              ),
              h(
                'select',
                {
                  id: 'wb-clarify-tpl-select',
                  className: 'heluo-wb-input',
                  'data-testid': 'wb-clarify-template-select',
                  value: String(selectedTplId),
                  onChange: (e) => setSelectedTplId(e.target.value),
                },
                templates.map((tpl) =>
                  h(
                    'option',
                    { key: tpl.templateId, value: String(tpl.templateId) },
                    `${tpl.name}${tpl.isDefault ? '（默认推荐）' : ''}`,
                  ),
                ),
              ),
              h(
                'span',
                { className: 'heluo-wb-cfg-hint', 'data-testid': 'wb-clarify-template-stage-hint' },
                isInitiationTemplate
                  ? '适用新项目立项与整体方案申报（项目概述、总体范围、效益规划等）'
                  : '适用常规业务需求分析与存量系统功能优化（完整 V1.6 规则、要素与异常处理）',
              ),
            ),
            h(
              'div',
              { className: 'heluo-wb-cfg-field' },
              h(
                'label',
                { className: 'heluo-wb-cfg-label', htmlFor: 'wb-clarify-idea-input' },
                h('span', null, '业务诉求 / 澄清说明'),
                h('span', { className: 'heluo-wb-cfg-hint' }, `${idea.length} / 4000`),
              ),
              h('textarea', {
                id: 'wb-clarify-idea-input',
                className: 'heluo-wb-textarea',
                style: { minHeight: '86px' },
                maxLength: 4000,
                'data-testid': 'wb-clarify-idea',
                placeholder: '填写新需求想法或澄清焦点（可不选下方参考资料直接发起“一句话需求”）...',
                value: idea,
                onChange: (e) => setIdea(e.target.value),
              }),
            ),
            h(
              'div',
              { className: 'heluo-wb-cfg-field' },
              h(
                'div',
                { className: 'heluo-wb-cfg-label' },
                h('span', null, '参考资料（可选，支持多来源任意组合）'),
                h('span', { className: 'heluo-wb-cfg-hint' }, `已选 ${selectedRmpDocs.length + selectedReqs.length} 项`),
              ),
              (selectedRmpDocs.length > 0 || selectedReqs.length > 0)
                ? h(
                  'div',
                  { className: 'heluo-wb-clarify-chips', 'data-testid': 'wb-clarify-selected-chips' },
                  selectedRmpDocs.map((doc) =>
                    h(
                      'span',
                      { key: `chip-rmp-${doc.docId}`, className: 'heluo-wb-clarify-chip' },
                      `${rdpLabel}《${doc.docName}》${doc.sections.length > 0 ? `(${doc.sections.length}章)` : ''}`,
                      h(
                        'button',
                        {
                          type: 'button',
                          'aria-label': `移除 ${doc.docName}`,
                          onClick: () => setSelectedRmpDocs((prev) => prev.filter((x) => x.docId !== doc.docId)),
                        },
                        '×',
                      ),
                    ),
                  ),
                  selectedReqs.map((req) =>
                    h(
                      'span',
                      { key: `chip-req-${req.requirementId}`, className: 'heluo-wb-clarify-chip' },
                      `${req.no || req.name}${req.attachments.length > 0 ? `(+${req.attachments.length}附件)` : ''}`,
                      h(
                        'button',
                        {
                          type: 'button',
                          'aria-label': `移除 ${req.no || req.name}`,
                          onClick: () => setSelectedReqs((prev) => prev.filter((x) => x.requirementId !== req.requirementId)),
                        },
                        '×',
                      ),
                    ),
                  ),
                )
                : null,
              h(
                'div',
                { className: 'heluo-wb-subtabs', role: 'tablist', 'aria-label': '参考资料来源' },
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'tab',
                    'aria-selected': refTab === 'rmp',
                    'data-testid': 'wb-clarify-reftab-rmp',
                    className: `heluo-wb-subtab${refTab === 'rmp' ? ' active' : ''}`,
                    onClick: () => setRefTab('rmp'),
                  },
                  `${rdpLabel} 文档 (${selectedRmpDocs.length})`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'tab',
                    'aria-selected': refTab === 'req',
                    'data-testid': 'wb-clarify-reftab-req',
                    className: `heluo-wb-subtab${refTab === 'req' ? ' active' : ''}`,
                    onClick: () => setRefTab('req'),
                  },
                  `${dopLabel} 需求与附件 (${selectedReqs.length})`,
                ),
              ),
              refTab === 'rmp'
                ? h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  h(
                    'div',
                    { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
                    h('input', {
                      type: 'search',
                      className: 'heluo-wb-input',
                      style: { flex: 1 },
                      placeholder: `检索 ${rdpLabel} 文档名称或编号...`,
                      value: quickSearch,
                      onChange: (e) => setQuickSearch(e.target.value),
                    }),
                    h(
                      'label',
                      { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px' } },
                      h('input', { type: 'checkbox', checked: latestOnly, onChange: (e) => setLatestOnly(e.target.checked) }),
                      '仅最新版',
                    ),
                    h(
                      'button',
                      { type: 'button', className: 'heluo-wb-btn-sm', style: { height: '30px' }, onClick: searchRmp, disabled: rmpSearching },
                      rmpSearching ? '检索中...' : '检索',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'heluo-wb-clarify-list' },
                    rmpList.length === 0
                      ? h('div', { style: { fontSize: '12px', color: 'var(--wb-text-muted)', textAlign: 'center', padding: '12px 0' } }, rmpSearching ? `正在检索 ${rdpLabel} 文档...` : `暂无匹配 ${rdpLabel} 文档`)
                      : rmpList.map((doc) => {
                        const docId = String(doc?.docid ?? doc?.iid ?? '');
                        const picked = selectedRmpDocs.find((d) => d.docId === docId);
                        const nodes = outlinesByDoc[docId] || [];
                        return h(
                          'div',
                          { key: docId || doc.code, className: `heluo-wb-clarify-row${picked ? ' checked' : ''}` },
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
                            h(
                              'label',
                              { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', flex: 1, minWidth: 0, cursor: 'pointer' } },
                              h('input', {
                                type: 'checkbox',
                                checked: Boolean(picked),
                                onChange: () => toggleRmpDoc(doc),
                              }),
                              h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${doc.docname || doc.docName || docId} (v${doc.docver || '--'})`),
                            ),
                            picked
                              ? h(
                                'button',
                                {
                                  type: 'button',
                                  className: 'heluo-wb-btn-sm',
                                  style: { height: '22px', fontSize: '11px' },
                                  onClick: () => toggleRmpSectionsOpen(docId),
                                },
                                expandedDocId === docId ? '收起章节' : `选章节(${picked.sections.length})`,
                              )
                              : null,
                          ),
                          picked && expandedDocId === docId
                            ? h(
                              'div',
                              { className: 'heluo-wb-clarify-sub' },
                              nodes.length === 0
                                ? h('span', { style: { fontSize: '11.5px', color: 'var(--wb-text-muted)' } }, '正在读取或暂无章节节点（不勾选则全篇参考）')
                                : nodes.map((node) => {
                                  const nid = String(node.idoc_id || node.doc_outline_id || '');
                                  return h(
                                    'label',
                                    { key: nid, style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11.5px' } },
                                    h('input', {
                                      type: 'checkbox',
                                      checked: picked.sections.some((s) => s.iid === nid),
                                      onChange: () => toggleRmpSectionNode(docId, node),
                                    }),
                                    h('span', null, `${node.scode || ''} ${node.sname || ''}`),
                                  );
                                }),
                            )
                            : null,
                        );
                      }),
                  ),
                )
                : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  h(
                    'div',
                    { style: { display: 'flex', gap: '6px', alignItems: 'center' } },
                    h('input', {
                      type: 'search',
                      className: 'heluo-wb-input',
                      style: { flex: 1 },
                      placeholder: `按需求编号或标题筛选 ${dopLabel} 需求...`,
                      value: reqKeyword,
                      onChange: (e) => setReqKeyword(e.target.value),
                      onKeyDown: (e) => {
                        if (e.key === 'Enter') void searchReqs();
                      },
                    }),
                    h(
                      'button',
                      { type: 'button', className: 'heluo-wb-btn-sm', style: { height: '30px' }, onClick: searchReqs, disabled: reqSearching },
                      reqSearching ? '查询中...' : '筛选',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'heluo-wb-clarify-list' },
                    reqList.length === 0
                      ? h('div', { style: { fontSize: '12px', color: 'var(--wb-text-muted)', textAlign: 'center', padding: '12px 0' } }, `暂无可选 ${dopLabel} 需求`)
                      : reqList.map((req) => {
                        const reqId = String(req?.requirementId ?? req?.id ?? '');
                        const picked = selectedReqs.find((r) => r.requirementId === reqId);
                        const atts = attachmentsByReq[reqId];
                        return h(
                          'div',
                          { key: reqId || req.requirementNo, className: `heluo-wb-clarify-row${picked ? ' checked' : ''}` },
                          h(
                            'label',
                            { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', cursor: 'pointer' } },
                            h('input', {
                              type: 'checkbox',
                              checked: Boolean(picked),
                              onChange: () => toggleRequirement(req),
                            }),
                            h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, `${req.requirementNo || req.no || ''} ${req.requirementName || req.name || reqId}`),
                          ),
                          picked
                            ? h(
                              'div',
                              { className: 'heluo-wb-clarify-sub' },
                              loadingAttReqIds[reqId]
                                ? h('span', { style: { fontSize: '11.5px', color: 'var(--wb-text-muted)' } }, '正在读取关联附件...')
                                : (!atts || atts.length === 0
                                  ? h('span', { style: { fontSize: '11.5px', color: 'var(--wb-text-muted)' } }, '该需求暂无挂载附件')
                                  : atts.map((att) => {
                                    const attId = String(att.attachmentId ?? att.id ?? '');
                                    return h(
                                      'label',
                                      { key: attId, style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11.5px' } },
                                      h('input', {
                                        type: 'checkbox',
                                        checked: picked.attachments.some((a) => a.attachmentId === attId),
                                        onChange: () => toggleReqAttachment(reqId, att),
                                      }),
                                      h('span', null, `附件：${att.fileName || att.name || attId}`),
                                    );
                                  })),
                            )
                            : null,
                        );
                      }),
                  ),
                ),
            ),
            h(
              'div',
              { className: 'heluo-wb-cfg-field' },
              h(
                'div',
                { className: 'heluo-wb-cfg-label' },
                h('span', null, '本地参考文件 / 原型图（可选）'),
                h('span', { className: 'heluo-wb-cfg-hint' }, `已选 ${localFiles.length} 个`),
              ),
              h('input', {
                ref: fileInputRef,
                type: 'file',
                multiple: true,
                accept: '.doc,.docx,.pdf,.md,.markdown,.txt,.png,.jpg,.jpeg,.webp,.gif,.xlsx,.xls,.csv,.json,.yaml,.yml',
                style: { display: 'none' },
                'data-testid': 'wb-clarify-file-input',
                onChange: (e) => {
                  appendLocalFiles(e?.target?.files);
                  if (e?.target) e.target.value = '';
                },
              }),
              h(
                'div',
                {
                  className: `heluo-wb-clarify-dropzone${dragActive ? ' dragging' : ''}`,
                  role: 'button',
                  tabIndex: 0,
                  'data-testid': 'wb-clarify-file-dropzone',
                  onClick: () => fileInputRef.current?.click?.(),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      fileInputRef.current?.click?.();
                    }
                  },
                  onDragEnter: (e) => {
                    e.preventDefault?.();
                    e.stopPropagation?.();
                    setDragActive(true);
                  },
                  onDragOver: (e) => {
                    e.preventDefault?.();
                    e.stopPropagation?.();
                    setDragActive(true);
                  },
                  onDragLeave: (e) => {
                    e.preventDefault?.();
                    e.stopPropagation?.();
                    setDragActive(false);
                  },
                  onDrop: (e) => {
                    e.preventDefault?.();
                    e.stopPropagation?.();
                    setDragActive(false);
                    appendLocalFiles(e.dataTransfer?.files);
                  },
                },
                h('strong', { style: { color: 'var(--wb-blue)', fontWeight: 600 } }, dragActive ? '松手即可加入本次文件清单' : '点击选择文件或直接拖拽到此处'),
                h('span', { style: { fontSize: '11.5px', color: 'var(--wb-text-muted)' } }, `支持 Word、PDF、Markdown、界面原型图（生成后自动带入${effectiveNewSession ? '新会话' : '当前会话'}附件栏）`),
              ),
              localFiles.length > 0
                ? h(
                  'div',
                  { className: 'heluo-wb-clarify-file-chips', 'data-testid': 'wb-clarify-local-files' },
                  localFiles.map((file, idx) =>
                    h(
                      'span',
                      { key: `${file.name}-${file.size ?? 0}-${idx}`, className: 'heluo-wb-clarify-file-chip' },
                      h('span', null, `${file.name} (${formatLocalFileSize(file.size)})`),
                      h(
                        'button',
                        {
                          type: 'button',
                          'data-testid': 'wb-clarify-remove-file-btn',
                          'aria-label': `移除 ${file.name}`,
                          onClick: (ev) => {
                            ev.stopPropagation?.();
                            setLocalFiles((prev) => prev.filter((_, i) => i !== idx));
                          },
                        },
                        '×',
                      ),
                    ),
                  ),
                )
                : null,
            ),
            statusErr ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-err', style: { margin: 0 } }, statusErr) : null,
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-foot heluo-wb-clarify-foot' },
            h(
              'div',
              { className: 'heluo-wb-clarify-foot-left' },
              h(
                'label',
                {
                  className: `heluo-wb-new-sess-opt${canOpenNewSession ? '' : ' disabled'}`,
                  htmlFor: 'wb-clarify-new-session-checkbox',
                },
                h('input', {
                  id: 'wb-clarify-new-session-checkbox',
                  type: 'checkbox',
                  'data-testid': 'wb-clarify-new-session-checkbox',
                  checked: effectiveNewSession,
                  disabled: !canOpenNewSession || busy,
                  onChange: (e) => setUseNewSession(Boolean(e?.target?.checked)),
                }),
                h('span', null, '开启新会话'),
              ),
              h(
                'span',
                { className: `heluo-wb-help-tip-wrap${showNewSessionTip ? ' open' : ''}` },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-help-tip',
                    'data-testid': 'wb-clarify-new-session-tip',
                    'aria-label': newSessionTipText,
                    title: newSessionTipText,
                    onClick: () => setShowNewSessionTip((v) => !v),
                    onBlur: () => setShowNewSessionTip(false),
                  },
                  '?',
                ),
                h(
                  'span',
                  { role: 'tooltip', className: 'heluo-wb-help-bubble' },
                  newSessionTipText,
                ),
              ),
            ),
            h(
              'div',
              { className: 'heluo-wb-clarify-foot-actions' },
              h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: onClose }, '取消'),
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm solid',
                  'data-testid': 'wb-clarify-submit-btn',
                  onClick: handleSubmit,
                  disabled: busy,
                },
                busy ? '生成中...' : '生成提示词',
              ),
            ),
          ),
        ),
      );
    }

    function formatDurationCompact(ms) {
      const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
      if (sec < 60) return `${sec}s`;
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return s > 0 ? `${m}分${s}秒` : `${m}分钟`;
    }

    function flattenFolderNodes(nodes, depth = 0, out = []) {
      if (!Array.isArray(nodes)) return out;
      for (const n of nodes) {
        if (!n || typeof n !== 'object') continue;
        out.push({ ...n, depth });
        const kids = Array.isArray(n.children) ? n.children : (Array.isArray(n.childFolders) ? n.childFolders : []);
        if (kids.length > 0) {
          flattenFolderNodes(kids, depth + 1, out);
        }
      }
      return out;
    }

    const DOCGEN_STEP_META = Object.freeze([
      { key: 'define', label: '1.定义主题' },
      { key: 'analyze', label: '2.需求分析' },
      { key: 'outline', label: '3.构建大纲' },
      { key: 'draft', label: '4.生成初稿' },
    ]);

    const DOCGEN_REGEN_QUICK_ACTIONS = Object.freeze([
      { mode: 'expand', label: '扩写' },
      { mode: 'shorten', label: '精简' },
      { mode: 'polish', label: '润色' },
      { mode: 'proofread', label: '纠错' },
      { mode: 'add_table', label: '补充表格' },
    ]);

    const DOCGEN_GENERIC_THEME_SKELETON = [
      '请作为资深业务产品经理，为我编写一份【业务/产品名称】业务需求说明书。关键诉求包含：',
      '1、基本信息：产品名称【XX】、适用渠道【移动端/Web端/服务台等】、面向客群【XX】、关联系统【XX】；',
      '2、背景与目标：明确当前业务痛点，业务目标需可量化（如通过率提升至 XX%、处理时长缩短至 XX）；',
      '3、核心功能：按用户操作流程拆分功能点（如申请、校验、审批、签约、执行、查询与异常处理）；',
      '4、专项与非功能要求：综合考虑收费/凭证/核算规则、数据埋点指标、合规风控、性能、安全与多端兼容性。',
    ].join('\n');

    const RECENT_THEMES_STORAGE_KEY = 'heluo.wb.docgen.recentThemes.v1';
    const recentDocgenThemes = (() => {
      try {
        const raw = globalThis.localStorage?.getItem?.(RECENT_THEMES_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed)
          ? parsed.map((s) => String(s ?? '').trim()).filter(Boolean).slice(0, 5)
          : [];
      } catch {
        return [];
      }
    })();

    function pushRecentDocgenTheme(text) {
      const clean = String(text ?? '').trim();
      if (!clean) return;
      const idx = recentDocgenThemes.indexOf(clean);
      if (idx >= 0) recentDocgenThemes.splice(idx, 1);
      recentDocgenThemes.unshift(clean);
      if (recentDocgenThemes.length > 5) recentDocgenThemes.length = 5;
      try {
        globalThis.localStorage?.setItem?.(RECENT_THEMES_STORAGE_KEY, JSON.stringify(recentDocgenThemes));
      } catch {
        // 无 localStorage 时退回进程内存
      }
    }

    function normalizeDocgenStepKey(raw) {
      const s = String(raw ?? '').trim();
      if (s === 'define' || s === 'analyze' || s === 'outline' || s === 'draft') return s;
      if (s === 'clarify_outline') return 'outline';
      if (s === 'draft_polish' || s === 'deliver_land') return 'draft';
      return 'define';
    }

    function cloneTablesForEdit(rawTables) {
      if (!Array.isArray(rawTables)) return [];
      return rawTables
        .filter((t) => t && typeof t === 'object')
        .map((t) => ({
          caption: String(t.caption ?? ''),
          headers: Array.isArray(t.headers) ? t.headers.map((x) => String(x ?? '')) : [],
          rows: Array.isArray(t.rows)
            ? t.rows.map((r) => (Array.isArray(r) ? r.map((c) => String(c ?? '')) : [String(r ?? '')]))
            : [],
        }));
    }

    function cloneImagesForEdit(rawImages) {
      if (!Array.isArray(rawImages)) return [];
      return rawImages
        .filter((img) => img && typeof img === 'object' && img.assetId)
        .map((img) => ({
          assetId: String(img.assetId),
          caption: String(img.caption ?? ''),
          fileName: String(img.fileName ?? ''),
          mimeType: String(img.mimeType ?? 'image/png'),
          widthPx: Number(img.widthPx) || 0,
          heightPx: Number(img.heightPx) || 0,
        }));
    }

    function renderChapterTable(tbl, keyPrefix) {
      if (!tbl || typeof tbl !== 'object') return null;
      const headers = Array.isArray(tbl.headers) ? tbl.headers : [];
      const rows = Array.isArray(tbl.rows) ? tbl.rows : [];
      if (headers.length === 0 && rows.length === 0) return null;
      return h(
        'div',
        { key: keyPrefix, style: { overflowX: 'auto' } },
        tbl.caption ? h('div', { style: { fontSize: '11.5px', fontWeight: 600, color: 'var(--wb-text-sub)', marginBottom: '3px' } }, tbl.caption) : null,
        h(
          'table',
          { className: 'heluo-wb-dg-table' },
          headers.length > 0
            ? h('thead', null, h('tr', null, headers.map((col, ci) => h('th', { key: `${keyPrefix}-h-${ci}` }, String(col ?? '')))))
            : null,
          rows.length > 0
            ? h(
              'tbody',
              null,
              rows.map((row, ri) =>
                h(
                  'tr',
                  { key: `${keyPrefix}-r-${ri}` },
                  (Array.isArray(row) ? row : [row]).map((cell, ci) => h('td', { key: `${keyPrefix}-c-${ri}-${ci}` }, String(cell ?? ''))),
                ),
              ),
            )
            : null,
        ),
      );
    }

    const docgenAssetUrlCache = new Map();

    function DocgenAssetImage({
      sessionId,
      image,
      canMoveUp = false,
      canMoveDown = false,
      onMoveUp,
      onMoveDown,
      onChangeCaption,
      onRemove,
    }) {
      const cacheKey = `${sessionId}:${image.assetId}`;
      const [blobUrl, setBlobUrl] = useState(() => docgenAssetUrlCache.get(cacheKey) || '');

      useEffect(() => {
        if (!sessionId || !image?.assetId) return undefined;
        if (docgenAssetUrlCache.has(cacheKey)) {
          setBlobUrl(docgenAssetUrlCache.get(cacheKey));
          return undefined;
        }
        let cancelled = false;
        void workbenchApi.fetchDocgenAssetBlobUrl(sessionId, image.assetId)
          .then((url) => {
            if (!cancelled && url) {
              docgenAssetUrlCache.set(cacheKey, url);
              setBlobUrl(url);
            }
          })
          .catch(() => {});
        return () => { cancelled = true; };
      }, [sessionId, image?.assetId, cacheKey]);

      return h(
        'div',
        { className: 'heluo-wb-dg-img-card', 'data-testid': `wb-dg-img-${image.assetId}` },
        blobUrl
          ? h('img', { src: blobUrl, alt: image.caption || image.fileName || '需求插图' })
          : h('div', { style: { fontSize: '11.5px', color: 'var(--wb-text-muted)', padding: '10px' } }, `🖼 ${image.fileName || image.assetId}`),
        h(
          'div',
          { style: { width: '100%', display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' } },
          h('input', {
            className: 'heluo-wb-dg-tbl-cap',
            style: { flex: 1, textAlign: 'center', minWidth: '120px' },
            placeholder: '输入图注（例如：图 3-1 业务流程示意图）...',
            value: image.caption || '',
            onChange: (e) => onChangeCaption && onChangeCaption(e.target.value),
          }),
          canMoveUp && onMoveUp
            ? h('button', { type: 'button', className: 'heluo-wb-btn-sm', style: { height: '20px', fontSize: '10.5px', padding: '0 5px' }, title: '上移图片位置', onClick: onMoveUp }, '↑')
            : null,
          canMoveDown && onMoveDown
            ? h('button', { type: 'button', className: 'heluo-wb-btn-sm', style: { height: '20px', fontSize: '10.5px', padding: '0 5px' }, title: '下移图片位置', onClick: onMoveDown }, '↓')
            : null,
          onRemove
            ? h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-btn-sm',
                style: { height: '20px', fontSize: '10.5px', padding: '0 6px' },
                onClick: onRemove,
              },
              '删图',
            )
            : null,
        ),
      );
    }

    let docgenBlockUidSeq = 1;
    function nextBlockUid(prefix = 'blk') {
      docgenBlockUidSeq += 1;
      return `${prefix}_${docgenBlockUidSeq}`;
    }

    function escapeHtmlSafe(raw) {
      return String(raw ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
    }

    function markdownInlineToSafeHtml(rawText) {
      const escaped = escapeHtmlSafe(rawText);
      return escaped
        .replace(/\*\*([^*\r\n]+?)\*\*/gu, '<strong>$1</strong>')
        .replace(/\r?\n/gu, '<br>');
    }

    function domNodeToMarkdownInline(rootEl) {
      if (!rootEl) return '';
      if (typeof rootEl.childNodes === 'undefined') {
        return String(rootEl.textContent ?? rootEl.innerText ?? '');
      }
      const walk = (node) => {
        if (!node) return '';
        if (node.nodeType === 3) return String(node.nodeValue ?? '');
        if (node.nodeType !== 1) return '';
        const tag = String(node.tagName || '').toUpperCase();
        if (tag === 'BR') return '\n';
        let inner = '';
        for (const child of Array.from(node.childNodes || [])) {
          inner += walk(child);
        }
        const fw = node.style?.fontWeight;
        const isBold = tag === 'STRONG' || tag === 'B' || fw === 'bold' || Number(fw) >= 600;
        if (isBold) {
          const trimmed = inner.replace(/^\*\*|\*\*$/gu, '');
          return trimmed ? `**${trimmed}**` : '';
        }
        if (tag === 'DIV' || tag === 'P' || tag === 'LI') {
          return `\n${inner}`;
        }
        return inner;
      };
      let out = '';
      for (const child of Array.from(rootEl.childNodes || [])) {
        out += walk(child);
      }
      return out.replace(/^\n/u, '').replace(/\u00A0/gu, ' ').replace(/\n{3,}/gu, '\n\n');
    }

    function getSelectionTextOffset(el) {
      try {
        const win = typeof window !== 'undefined' ? window : null;
        const sel = win?.getSelection?.();
        if (!el || !sel || sel.rangeCount === 0) return null;
        const range = sel.getRangeAt(0);
        if (typeof el.contains === 'function' && !el.contains(range.startContainer)) return null;
        const preRange = range.cloneRange();
        preRange.selectNodeContents(el);
        preRange.setEnd(range.startContainer, range.startOffset);
        return preRange.toString().length;
      } catch {
        return null;
      }
    }

    function buildEditableBlocksFromSection(section, scope = 'chapter') {
      const rawBlocks = Array.isArray(section?.blocks) && section.blocks.length > 0
        ? section.blocks
        : null;
      const out = [];
      if (rawBlocks) {
        for (const blk of rawBlocks) {
          if (!blk || typeof blk !== 'object') continue;
          if (blk.type === 'paragraph') {
            out.push({ uid: nextBlockUid('p'), type: 'paragraph', text: String(blk.text ?? blk.content ?? '') });
          } else if (blk.type === 'table') {
            const cloned = cloneTablesForEdit([blk])[0];
            if (cloned) out.push({ uid: nextBlockUid('t'), type: 'table', ...cloned });
          } else if (blk.type === 'image' && blk.assetId) {
            const cloned = cloneImagesForEdit([blk])[0];
            if (cloned) out.push({ uid: nextBlockUid('i'), type: 'image', ...cloned });
          }
        }
      } else {
        // 仅 STEP 3 大纲作用域将 guidance 作为编写说明内容；STEP 4 初稿绝不拿上一步大纲 guidance 冒充正文
        const paras = Array.isArray(section?.paragraphs) && section.paragraphs.length > 0
          ? section.paragraphs
          : (scope === 'outline' && section?.guidance ? [String(section.guidance)] : []);
        for (const p of paras) {
          out.push({ uid: nextBlockUid('p'), type: 'paragraph', text: String(p ?? '') });
        }
        for (const tbl of cloneTablesForEdit(section?.tables)) {
          out.push({ uid: nextBlockUid('t'), type: 'table', ...tbl });
        }
        for (const img of cloneImagesForEdit(section?.images)) {
          out.push({ uid: nextBlockUid('i'), type: 'image', ...img });
        }
      }
      if (!out.some((b) => b.type === 'paragraph')) {
        out.push({ uid: nextBlockUid('p'), type: 'paragraph', text: '' });
      }
      return out;
    }

    function blocksToSavePayload(blocks) {
      const cleanBlocks = [];
      const paragraphs = [];
      const tables = [];
      const images = [];
      for (const blk of Array.isArray(blocks) ? blocks : []) {
        if (!blk || typeof blk !== 'object') continue;
        if (blk.type === 'paragraph') {
          const text = String(blk.text ?? '').trim();
          if (!text) continue;
          cleanBlocks.push({ type: 'paragraph', text });
          paragraphs.push(text);
        } else if (blk.type === 'table') {
          const tbl = {
            caption: String(blk.caption ?? ''),
            headers: Array.isArray(blk.headers) ? [...blk.headers] : [],
            rows: Array.isArray(blk.rows) ? blk.rows.map((r) => (Array.isArray(r) ? [...r] : [])) : [],
          };
          cleanBlocks.push({ type: 'table', ...tbl });
          tables.push(tbl);
        } else if (blk.type === 'image' && blk.assetId) {
          const img = {
            assetId: String(blk.assetId),
            caption: String(blk.caption ?? ''),
            fileName: String(blk.fileName ?? ''),
            mimeType: String(blk.mimeType ?? 'image/png'),
            widthPx: Number(blk.widthPx) || 0,
            heightPx: Number(blk.heightPx) || 0,
          };
          cleanBlocks.push({ type: 'image', ...img });
          images.push(img);
        }
      }
      return { blocks: cleanBlocks, paragraphs, tables, images };
    }

    function InlineHelpTip({ title, body, placement = 'down', testId }) {
      const [pinned, setPinned] = useState(false);
      const [hovered, setHovered] = useState(false);
      const open = pinned || hovered;
      return h(
        'span',
        {
          className: 'heluo-wb-help-wrap',
          onMouseEnter: () => setHovered(true),
          onMouseLeave: () => setHovered(false),
        },
        h(
          'button',
          {
            type: 'button',
            className: 'heluo-wb-help-btn',
            'aria-label': `${title || '说明'}`,
            'aria-expanded': open,
            'data-testid': testId,
            onClick: (e) => {
              e?.stopPropagation?.();
              setPinned((v) => !v);
            },
          },
          '?',
        ),
        open
          ? h(
            'div',
            {
              className: `heluo-wb-help-pop ${placement === 'up' ? 'up' : 'down'}`,
              role: 'tooltip',
              'data-testid': testId ? `${testId}-pop` : undefined,
            },
            h(
              'div',
              { className: 'heluo-wb-help-pop-title' },
              h('span', null, title),
              h('button', {
                type: 'button',
                className: 'heluo-wb-modal-close',
                style: { fontSize: '13px', padding: 0 },
                onClick: (e) => {
                  e?.stopPropagation?.();
                  setPinned(false);
                  setHovered(false);
                },
                'aria-label': '关闭说明',
              }, '×'),
            ),
            h('div', { style: { color: 'var(--wb-text-sub)' } }, body),
          )
          : null,
      );
    }

    function DraftHandoffCue({
      text = '已填入左侧对话框，请点击发送',
      pulseKey = '',
      testId = 'wb-docgen-awaiting-send',
      floating = false,
      placement = 'left',
      variant = 'handoff',
      style,
      onDismiss,
    }) {
      const compact = String(text ?? '').trim() || '已填入左侧对话框，请点击发送';
      const isWaiting = variant === 'waiting';

      const cls = [
        'heluo-wb-handoff-banner',
        floating ? `floating pos-${placement}` : '',
        isWaiting ? 'waiting' : '',
      ].filter(Boolean).join(' ');

      return h(
        'div',
        {
          key: pulseKey ? `cue-${pulseKey}` : undefined,
          className: cls,
          style,
          role: isWaiting ? 'status' : undefined,
          'aria-live': isWaiting ? 'polite' : undefined,
          'data-testid': testId,
          'data-floating': floating ? 'true' : 'false',
          'data-variant': variant,
        },
        h(
          'div',
          { className: 'heluo-wb-handoff-main' },
          isWaiting
            ? h(LoadingSpinner, { small: true })
            : h(
              'span',
              { className: 'heluo-wb-handoff-arrows', 'aria-hidden': 'true' },
              h(
                'svg',
                { width: 16, height: 12, viewBox: '0 0 18 14', fill: 'none' },
                h('path', { d: 'M8.5 2.5L4 7l4.5 4.5', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }),
                h('path', { d: 'M14 2.5L9.5 7l4.5 4.5', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', opacity: 0.55 }),
              ),
            ),
          h('span', { className: 'heluo-wb-handoff-title', title: compact }, compact),
        ),
        !floating && !isWaiting && onDismiss
          ? h(
            'button',
            {
              type: 'button',
              className: 'heluo-wb-btn-sm',
              style: { height: '20px', fontSize: '11px', padding: '0 6px', flex: 'none' },
              'aria-label': '关闭提示',
              onClick: onDismiss,
            },
            '×',
          )
          : null,
      );
    }

    function RichParagraphBlock({
      value,
      placeholder,
      testId,
      blockIndex,
      canRemoveEmpty = false,
      onChange,
      onCaretChange,
      onPasteImages,
      onRemoveEmpty,
    }) {
      const editorRef = useRef(null);
      const lastSyncedTextRef = useRef(null);
      const composingRef = useRef(false);
      const latestValueRef = useRef(value);
      latestValueRef.current = value;

      const syncHtmlToDom = useCallback((el, rawValue) => {
        if (!el || typeof el.innerHTML !== 'string') return;
        const normalized = String(rawValue ?? '');
        if (lastSyncedTextRef.current === normalized) return;
        const curText = domNodeToMarkdownInline(el);
        if (curText !== normalized || lastSyncedTextRef.current === null) {
          el.innerHTML = markdownInlineToSafeHtml(normalized);
        }
        lastSyncedTextRef.current = normalized;
      }, []);

      // 回调 ref 引用必须跨渲染恒定（绝不依赖 value），防止 React 每次重渲染触发 ref(null)->ref(el) 重写 innerHTML
      const bindEditorRef = useCallback((el) => {
        editorRef.current = el;
        if (!el) {
          lastSyncedTextRef.current = null;
          return;
        }
        if (lastSyncedTextRef.current === null) {
          syncHtmlToDom(el, latestValueRef.current);
        }
      }, [syncHtmlToDom]);

      useEffect(() => {
        if (composingRef.current) return;
        syncHtmlToDom(editorRef.current, value);
      }, [value, syncHtmlToDom]);

      const reportCaret = () => {
        const el = editorRef.current;
        const offset = getSelectionTextOffset(el);
        const fallbackOffset = String(value ?? '').length;
        onCaretChange?.(blockIndex, offset === null ? fallbackOffset : offset, el);
      };

      const syncFromDom = (e) => {
        if (composingRef.current) return;
        const el = editorRef.current || e?.currentTarget;
        const nextText = typeof e?.target?.value === 'string'
          ? e.target.value
          : domNodeToMarkdownInline(el);
        lastSyncedTextRef.current = nextText;
        onChange?.(nextText);
        const offset = getSelectionTextOffset(el);
        onCaretChange?.(blockIndex, offset === null ? nextText.length : offset, el);
      };

      const handleCompositionStart = () => {
        composingRef.current = true;
      };

      const handleCompositionEnd = (e) => {
        composingRef.current = false;
        syncFromDom(e);
      };

      const handleBlur = (e) => {
        if (composingRef.current) {
          composingRef.current = false;
          syncFromDom(e);
        }
      };

      const handleKeyDown = (e) => {
        if (composingRef.current) return;
        const key = String(e?.key || '').toLowerCase();
        if ((key === 'backspace' || key === 'delete') && canRemoveEmpty) {
          const domText = editorRef.current ? domNodeToMarkdownInline(editorRef.current) : String(value ?? '');
          if (domText.trim() === '' && String(value ?? '').trim() === '') {
            e?.preventDefault?.();
            onRemoveEmpty?.(blockIndex);
            return;
          }
        }
        if ((e?.ctrlKey || e?.metaKey) && key === 'b') {
          e?.preventDefault?.();
          if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
            document.execCommand('bold', false);
            syncFromDom({ currentTarget: editorRef.current });
          } else {
            const cur = String(value ?? '');
            const next = cur ? `${cur}**重点**` : '**重点**';
            lastSyncedTextRef.current = next;
            onChange?.(next);
          }
        }
      };

      const handlePaste = (e) => {
        const items = Array.from(e?.clipboardData?.items || []);
        const imgFiles = items
          .filter((it) => it && it.kind === 'file' && String(it.type || '').startsWith('image/'))
          .map((it) => it.getAsFile?.())
          .filter(Boolean);
        if (imgFiles.length > 0) {
          e?.preventDefault?.();
          const offset = getSelectionTextOffset(editorRef.current);
          onPasteImages?.(blockIndex, offset === null ? String(value ?? '').length : offset, imgFiles);
          return;
        }
        const plain = e?.clipboardData?.getData?.('text/plain');
        if (typeof plain === 'string' && typeof document !== 'undefined' && typeof document.execCommand === 'function') {
          e?.preventDefault?.();
          document.execCommand('insertText', false, plain);
          syncFromDom({ currentTarget: editorRef.current });
        }
      };

      // 严禁在 contentEditable 上同时传 dangerouslySetInnerHTML：每次用户输入重渲染都会覆写 innerHTML，导致光标跳回开头
      return h('div', {
        ref: bindEditorRef,
        className: 'heluo-wb-dg-rich-para',
        contentEditable: true,
        suppressContentEditableWarning: true,
        role: 'textbox',
        'aria-multiline': 'true',
        'data-testid': testId,
        'data-block-index': String(blockIndex),
        'data-placeholder': placeholder,
        'data-value': String(value ?? ''),
        onInput: syncFromDom,
        onChange: syncFromDom,
        onCompositionStart: handleCompositionStart,
        onCompositionEnd: handleCompositionEnd,
        onBlur: handleBlur,
        onFocus: reportCaret,
        onKeyUp: reportCaret,
        onMouseUp: reportCaret,
        onKeyDown: handleKeyDown,
        onPaste: handlePaste,
      });
    }

    function WysiwygSectionCard({
      sessionId,
      scope,
      section,
      isGroupHeading = false,
      isGenerating = false,
      isTargeted = false,
      isFresh = false,
      hasPendingRevision = false,
      isRegenOpen = false,
      inlineRegenPanel = null,
      allowOutlineOps = false,
      outlineCount = 1,
      onOutlineRelative,
      onDeleteOutline,
      onSaveSection,
      onRegisterDirtySaver,
      onOpenRegenerate,
      onUploadAsset,
      busy = false,
    }) {
      const [heading, setHeading] = useState(() => String(section?.heading ?? ''));
      const [blocks, setBlocks] = useState(() => buildEditableBlocksFromSection(section, scope));
      const [assetUrls, setAssetUrls] = useState({});
      const [dirty, setDirty] = useState(false);
      const [resetEpoch, setResetEpoch] = useState(0);
      const [expandedWhenEmpty, setExpandedWhenEmpty] = useState(false);

      const serverStamp = `${section?.updatedAtMs || 0}:${section?.revisionCount || 0}:${(section?.blocks || []).length}:${(section?.paragraphs || []).length}:${(section?.tables || []).length}:${(section?.images || []).length}:${section?.heading || ''}:${section?.guidance || ''}`;
      const lastStampRef = useRef(serverStamp);
      useEffect(() => {
        if (lastStampRef.current === serverStamp) return;
        lastStampRef.current = serverStamp;
        if (!dirty) {
          setHeading(String(section?.heading ?? ''));
          setBlocks(buildEditableBlocksFromSection(section, scope));
          setResetEpoch((n) => n + 1);
        }
      }, [serverStamp, dirty, section, scope]);

      // 为章节内嵌图片按需异步拉取本地隔离预览 Blob URL（不打断用户输入光标）
      const imageIdsKey = useMemo(
        () => blocks.filter((b) => b?.type === 'image' && b.assetId).map((b) => b.assetId).join(','),
        [blocks],
      );
      useEffect(() => {
        if (!sessionId || !imageIdsKey) return undefined;
        let cancelled = false;
        const ids = imageIdsKey.split(',').filter(Boolean);
        for (const assetId of ids) {
          if (assetUrls[assetId]) continue;
          void workbenchApi.fetchDocgenAssetBlobUrl(sessionId, assetId).then((url) => {
            if (!cancelled && url) {
              setAssetUrls((prev) => (prev[assetId] ? prev : { ...prev, [assetId]: url }));
            }
          }).catch(() => {});
        }
        return () => { cancelled = true; };
      }, [sessionId, imageIdsKey]);

      const markDirty = () => {
        if (!dirty) setDirty(true);
      };

      const handleDiscard = () => {
        setHeading(String(section?.heading ?? ''));
        setBlocks(buildEditableBlocksFromSection(section, scope));
        setDirty(false);
        setResetEpoch((n) => n + 1);
      };

      const handleSave = async () => {
        if (typeof onSaveSection !== 'function') return false;
        const payload = blocksToSavePayload(blocks);
        const ok = await onSaveSection(scope, section.id, {
          heading: heading.trim() || section.heading,
          ...payload,
        });
        if (ok) setDirty(false);
        return Boolean(ok);
      };

      const saveLatestRef = useRef(handleSave);
      saveLatestRef.current = handleSave;
      useEffect(() => {
        if (typeof onRegisterDirtySaver !== 'function') return undefined;
        const key = `${scope}:${section.id}`;
        if (dirty) {
          onRegisterDirtySaver(key, () => saveLatestRef.current());
        } else {
          onRegisterDirtySaver(key, null);
        }
        return () => onRegisterDirtySaver(key, null);
      }, [dirty, scope, section.id, onRegisterDirtySaver]);

      const handleUploadDocgenImage = useCallback(async (file) => {
        if (typeof onUploadAsset !== 'function' || !file) return null;
        const rawName = String(file.name || '').trim();
        const isGenericPasteName = !rawName || /^(?:image|blob|clipboard|pasted)(?:\.[a-z0-9]+)?$/iu.test(rawName);
        const defaultCaption = isGenericPasteName ? '' : rawName.replace(/\.[a-z0-9]+$/iu, '');
        const asset = await onUploadAsset(file, defaultCaption);
        if (!asset?.assetId) return null;
        let liveUrl = '';
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && file instanceof Blob) {
          try { liveUrl = URL.createObjectURL(file); } catch { liveUrl = ''; }
        }
        if (!liveUrl && sessionId) {
          liveUrl = await workbenchApi.fetchDocgenAssetBlobUrl(sessionId, asset.assetId).catch(() => '');
        }
        if (liveUrl) {
          setAssetUrls((prev) => ({ ...prev, [asset.assetId]: liveUrl }));
        }
        return {
          id: asset.assetId,
          assetId: asset.assetId,
          dataUrl: liveUrl,
          fileName: asset.fileName || rawName || `${asset.assetId}.png`,
          caption: asset.caption || defaultCaption,
          mimeType: asset.mimeType || file.type || 'image/png',
          widthPx: asset.widthPx || 0,
          heightPx: asset.heightPx || 0,
        };
      }, [onUploadAsset, sessionId]);

      const editorImages = useMemo(
        () => blocks
          .filter((b) => b?.type === 'image' && b.assetId)
          .map((b) => ({
            id: b.assetId,
            assetId: b.assetId,
            fileName: b.fileName || `${b.assetId}.png`,
            caption: b.caption || '',
            mimeType: b.mimeType || 'image/png',
            widthPx: b.widthPx || 0,
            heightPx: b.heightPx || 0,
            displayWidthPx: Number(b.displayWidthPx) || 0,
            widthScale: b.widthScale || '',
            widthPct: b.widthPct || '',
            dataUrl: assetUrls[b.assetId] || '',
          })),
        [blocks, assetUrls],
      );

      const richHtmlFromBlocks = useMemo(
        () => docgenBlocksToRichHtml(blocks, assetUrls),
        [blocks, assetUrls],
      );

      const firstParaPreview = useMemo(() => {
        const firstP = blocks.find((b) => b?.type === 'paragraph');
        return String(firstP?.text ?? '');
      }, [blocks]);

      const lvl = Math.min(3, Math.max(1, Number(section?.level) || 1));
      const hInputCls = `heluo-wb-dg-heading-input h${lvl}`;
      const hasBodyContent = blocks.some((b) => (
        (b?.type === 'paragraph' && String(b.text || '').trim().length > 0)
        || b?.type === 'table'
        || (b?.type === 'image' && Boolean(b.assetId))
      ));
      const isPendingChapter = scope === 'chapter'
        && !isGenerating
        && section?.status === 'pending'
        && (section?.paragraphs || []).length === 0
        && (section?.tables || []).length === 0
        && (section?.images || []).length === 0;
      const isCompactCollapsed = !hasBodyContent
        && !expandedWhenEmpty
        && !isGenerating
        && !isRegenOpen
        && !dirty
        && (isGroupHeading || isPendingChapter);
      const canCollapseEmpty = !hasBodyContent
        && expandedWhenEmpty
        && !dirty
        && !isGenerating
        && !isRegenOpen
        && (isGroupHeading || isPendingChapter);

      const editorPlaceholder = scope === 'outline'
        ? '点击编写大纲说明（支持 H 标题、Ctrl+B 加粗、⊞ 内联表格、Ctrl+V 光标处贴图）...'
        : (isPendingChapter
          ? '本章尚未生成：请在左侧发送指令，大模型将逐章填充正文与表格（也可直接点击手工编写）...'
          : '点击原地编辑正文、表格与配图（Ctrl+B 加粗，⊞ 插表，Ctrl+V 贴图，点图可缩放/删除）...');

      return h(
        'div',
        {
          className: `heluo-wb-dg-sec${isGroupHeading ? ' group-heading' : ''}${isCompactCollapsed ? ' compact-collapsed' : ''}${isTargeted || isGenerating || isRegenOpen ? ' targeted' : ''}${isFresh ? ' fresh' : ''}${dirty ? ' dirty' : ''}`,
          'data-testid': `wb-docgen-sec-${scope}-${section.id}`,
          'data-collapsed': isCompactCollapsed ? 'true' : 'false',
        },
        h(
          'div',
          { className: 'heluo-wb-dg-sec-head' },
          allowOutlineOps ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, `H${section.level || 1}`) : null,
          h('input', {
            className: hInputCls,
            'data-testid': `wb-dg-heading-${scope}-${section.id}`,
            value: heading,
            onChange: (e) => {
              setHeading(e.target.value);
              markDirty();
            },
          }),
          h(
            'div',
            { className: 'heluo-wb-dg-sec-tools' },
            isGenerating ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, '撰写中...') : null,
            isPendingChapter ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray', 'data-testid': `wb-dg-pending-${section.id}` }, '待生成') : null,
            hasPendingRevision ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, '有新结果') : null,
            dirty
              ? h(
                React.Fragment,
                null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-dg-save-pill',
                    'data-testid': `wb-dg-save-${scope}-${section.id}`,
                    disabled: busy,
                    onClick: handleSave,
                  },
                  '保存',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm',
                    style: { height: '22px', fontSize: '11px', padding: '0 6px' },
                    title: '放弃未保存修改',
                    'data-testid': `wb-dg-discard-${scope}-${section.id}`,
                    onClick: handleDiscard,
                  },
                  '×',
                ),
              )
              : null,
            isCompactCollapsed
              ? h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm',
                  style: { height: '22px', fontSize: '11px', padding: '0 7px' },
                  'data-testid': `wb-dg-expand-${scope}-${section.id}`,
                  onClick: () => setExpandedWhenEmpty(true),
                },
                isGroupHeading ? '+ 添加正文' : '手工编写',
              )
              : h(
                React.Fragment,
                null,
                canCollapseEmpty
                  ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm',
                      style: { height: '22px', fontSize: '11px', padding: '0 7px' },
                      'data-testid': `wb-dg-collapse-${scope}-${section.id}`,
                      onClick: () => setExpandedWhenEmpty(false),
                    },
                    '收起',
                  )
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: `heluo-wb-btn-sm ${isRegenOpen ? 'solid' : 'primary'}`,
                    style: { height: '22px', fontSize: '11px', padding: '0 7px' },
                    'data-testid': `wb-dg-regen-${scope}-${section.id}`,
                    onClick: () => onOpenRegenerate && onOpenRegenerate(scope, section),
                  },
                  isRegenOpen ? '收起重新生成' : '重新生成',
                ),
              ),
            allowOutlineOps
              ? h(
                React.Fragment,
                null,
                h('button', { type: 'button', className: 'heluo-wb-btn-sm', style: { height: '22px', fontSize: '10.5px', padding: '0 5px' }, title: '上方添加同级节点', onClick: () => onOutlineRelative && onOutlineRelative('above') }, '+上'),
                h('button', { type: 'button', className: 'heluo-wb-btn-sm', style: { height: '22px', fontSize: '10.5px', padding: '0 5px' }, title: '下方添加同级节点', onClick: () => onOutlineRelative && onOutlineRelative('below') }, '+下'),
                h('button', { type: 'button', className: 'heluo-wb-btn-sm', style: { height: '22px', fontSize: '10.5px', padding: '0 5px' }, title: '添加子节点', onClick: () => onOutlineRelative && onOutlineRelative('child') }, '+子'),
                h('button', { type: 'button', className: 'heluo-wb-btn-sm', style: { height: '22px', fontSize: '10.5px', padding: '0 5px' }, disabled: outlineCount <= 1, onClick: () => onDeleteOutline && onDeleteOutline() }, '删'),
              )
              : null,
          ),
        ),
        inlineRegenPanel
          ? h('div', { className: 'heluo-wb-dg-regen-inline', 'data-testid': `wb-dg-regen-inline-${scope}-${section.id}` }, inlineRegenPanel)
          : null,
        !isCompactCollapsed
          ? h(
            'div',
            { className: 'heluo-wb-dg-blocks', 'data-testid': `wb-dg-blocks-${scope}-${section.id}` },
            h(UnifiedRichEditor, {
              htmlValue: richHtmlFromBlocks,
              plainValue: firstParaPreview,
              images: editorImages,
              sourceBlocks: blocks,
              blocksMode: true,
              enableTable: true,
              defaultTableCaption: `表：${heading.slice(0, 14) || '业务规则'}`,
              resetEpoch,
              disabled: false,
              busy,
              testId: `wb-dg-editor-${scope}-${section.id}`,
              bodyTestId: `wb-dg-body-${scope}-${section.id}`,
              addTableTestId: `wb-dg-add-tbl-${scope}-${section.id}`,
              addImageTestId: `wb-dg-add-img-${scope}-${section.id}`,
              dataValue: firstParaPreview,
              placeholder: editorPlaceholder,
              onUploadImage: handleUploadDocgenImage,
              onBlocksChange: (nextBlocks) => {
                setBlocks(nextBlocks);
                markDirty();
              },
            }),
          )
          : null,
      );
    }

    function RegeneratePanel({
      target,
      pendingRevision,
      awaitingBanner = null,
      busy = false,
      onClose,
      onSendInstruction,
      onCopyResult,
      onReplaceResult,
    }) {
      const [instruction, setInstruction] = useState('');
      const [manualResult, setManualResult] = useState('');
      const hasAiResult = Boolean(pendingRevision && pendingRevision.status === 'ready');
      const displayPlainText = manualResult || pendingRevision?.plainText || '';

      useEffect(() => {
        setManualResult('');
      }, [target?.scope, target?.sectionId, pendingRevision?.revisionId]);

      if (!target) return null;

      return h(
        'div',
        { className: 'heluo-wb-dg-regen-panel', 'data-testid': 'wb-docgen-regen-panel' },
        h(
          'div',
          { className: 'heluo-wb-dg-regen-head' },
          h('span', null, `重新生成 · ${target.heading}`),
          h('button', { type: 'button', className: 'heluo-wb-modal-close', onClick: onClose, 'aria-label': '关闭重新生成' }, '×'),
        ),
        h(
          'div',
          { className: 'heluo-wb-dg-regen-box' },
          h('div', { style: { fontSize: '11.5px', fontWeight: 600, color: 'var(--wb-text)' } }, '用户需求'),
          h(
            'div',
            { style: { display: 'flex', flexWrap: 'wrap', gap: '4px' } },
            DOCGEN_REGEN_QUICK_ACTIONS.map((act) =>
              h(
                'button',
                {
                  key: act.mode,
                  type: 'button',
                  className: 'heluo-wb-btn-sm',
                  style: { height: '21px', fontSize: '11px', padding: '0 7px' },
                  disabled: busy,
                  onClick: () => onSendInstruction(act.mode, instruction),
                },
                act.label,
              ),
            ),
          ),
          h('textarea', {
            className: 'heluo-wb-textarea',
            style: { minHeight: '62px' },
            'data-testid': 'wb-regen-input',
            placeholder: '输入您的修改要求（例如：扩展写一下、补充异常场景表、精简到 300 字）...',
            value: instruction,
            onChange: (e) => setInstruction(e.target.value),
          }),
          h(
            'div',
            { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' } },
            h('span', { style: { fontSize: '11px', color: 'var(--wb-text-muted)' } }, '将定向指令填入左侧对话，结果返回至下方框对比后替换'),
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-btn-sm solid',
                'data-testid': 'wb-regen-send',
                disabled: busy || !instruction.trim(),
                onClick: () => onSendInstruction('custom', instruction),
              },
              '发送到左侧生成',
            ),
          ),
          awaitingBanner,
        ),
        h(
          'div',
          { className: 'heluo-wb-dg-regen-box' },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' } },
            h('span', { style: { fontSize: '11.5px', fontWeight: 600, color: 'var(--wb-text)' } }, '生成结果'),
            h(
              'div',
              { style: { display: 'inline-flex', gap: '5px' } },
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm',
                  style: { height: '22px', fontSize: '11px', padding: '0 8px' },
                  'data-testid': 'wb-regen-copy',
                  disabled: !displayPlainText,
                  onClick: () => onCopyResult && onCopyResult(displayPlainText),
                },
                '复制',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm solid',
                  style: { height: '22px', fontSize: '11px', padding: '0 8px' },
                  'data-testid': 'wb-regen-replace',
                  disabled: busy || (!hasAiResult && !manualResult.trim()),
                  onClick: () => onReplaceResult && onReplaceResult(manualResult.trim() ? { content: manualResult } : {}),
                },
                '替换',
              ),
            ),
          ),
          hasAiResult && !manualResult
            ? h(
              'div',
              { className: 'heluo-wb-dg-regen-result', 'data-testid': 'wb-regen-result-preview' },
              pendingRevision.paragraphs?.length > 0
                ? h('div', null, pendingRevision.paragraphs.join('\n\n'))
                : null,
              Array.isArray(pendingRevision.tables) && pendingRevision.tables.length > 0
                ? pendingRevision.tables.map((t, ti) => renderChapterTable(t, `rev-tbl-${ti}`))
                : null,
            )
            : h('textarea', {
              className: 'heluo-wb-textarea',
              style: { minHeight: '88px' },
              'data-testid': 'wb-regen-result-input',
              placeholder: pendingRevision?.status === 'pending'
                ? '等待左侧大模型发送并推送新结果（也可直接粘贴左侧回复内容后点「替换」）...'
                : '发送需求后将在此实时显示生成结果；也可直接粘贴内容点击「替换」...',
              value: manualResult,
              onChange: (e) => setManualResult(e.target.value),
            }),
        ),
      );
    }

    function RdpLandingProgressModal({
      rdpLabel = 'RDP',
      docName = '',
      folderName = '',
      landing,
      busyLabel = '',
      errMsg = '',
      onClose,
      onRetry,
      onDownloadWord,
      onCopyDocId,
      onBackToMyDocs,
    }) {
      const dialogRef = useRef(null);
      const isRunning = Boolean(busyLabel) || landing?.status === 'running';
      const isDone = landing?.status === 'done' && Boolean(landing?.result);
      const isError = !isRunning && (landing?.status === 'error' || Boolean(errMsg));
      const steps = Array.isArray(landing?.steps) ? landing.steps : [];

      useDialogA11y({ open: true, onClose, busy: isRunning, containerRef: dialogRef });

      return h(
        'div',
        {
          className: 'heluo-wb-modal-backdrop',
          'data-testid': 'wb-docgen-land-modal-backdrop',
          onMouseDown: (e) => {
            if (!isRunning && e.target === e.currentTarget) onClose?.();
          },
        },
        h(
          'div',
          {
            ref: dialogRef,
            className: 'heluo-wb-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': '保存至需求平台进度与结果',
            tabIndex: -1,
            'data-testid': 'wb-docgen-land-modal',
            style: { maxWidth: '480px', width: '92%' },
          },
          h(
            'div',
            { className: 'heluo-wb-modal-hdr' },
            h(
              'span',
              { className: 'heluo-wb-modal-title' },
              isDone
                ? '✓ 已成功保存至需求平台'
                : (isError ? '保存至需求平台失败' : '正在保存至需求平台...'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-modal-close',
                'data-testid': 'wb-docgen-land-modal-close',
                disabled: isRunning,
                onClick: onClose,
                'aria-label': '关闭保存弹窗',
              },
              '×',
            ),
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-body', style: { display: 'flex', flexDirection: 'column', gap: '9px' } },
            h(
              'div',
              { style: { fontSize: '12px', color: 'var(--wb-text-sub)', lineHeight: 1.5 } },
              h('div', null, `文档名称：${docName || '--'}`),
              folderName ? h('div', null, `目标目录：${folderName}`) : null,
            ),
            isRunning && steps.length === 0
              ? h('div', { className: 'heluo-wb-dg-live-foot', 'data-testid': 'wb-docgen-land-modal-running' }, `✦ ${busyLabel || '正在生成高保真 Word 并保存至需求平台...'}`)
              : null,
            steps.length > 0
              ? h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '5px' }, 'data-testid': 'wb-docgen-land-modal-steps' },
                steps.map((step) => {
                  const badge = step.status === 'done'
                    ? '✓ 完成'
                    : (step.status === 'running' ? `${step.percent || 0}%` : (step.status === 'error' ? '✕ 失败' : '等待'));
                  return h(
                    'div',
                    { key: step.key, className: 'heluo-wb-dg-land-step' },
                    h('span', null, `${step.label}${step.detail ? ` · ${step.detail}` : ''}`),
                    h('span', { className: `heluo-wb-tag ${step.status === 'done' ? 'heluo-wb-tag-green' : (step.status === 'error' ? 'heluo-wb-tag-red' : 'heluo-wb-tag-blue')}` }, badge),
                  );
                }),
              )
              : null,
            isError
              ? h(
                'div',
                { className: 'heluo-wb-banner heluo-wb-banner-err', style: { margin: 0 }, 'data-testid': 'wb-docgen-land-modal-error' },
                errMsg || landing?.error || '保存至需求平台失败，请重试或下载本地 Word',
              )
              : null,
            isDone
              ? h(
                'div',
                { className: 'heluo-wb-banner', style: { margin: 0, flexDirection: 'column', alignItems: 'stretch', gap: '4px' }, 'data-testid': 'wb-docgen-land-modal-success' },
                h('div', { style: { fontWeight: 700, color: 'var(--wb-green)' } }, `已成功保存至需求平台并发布 v${landing.result.version || '0.1.0'} 版本`),
                h('div', { style: { fontSize: '11.5px', color: 'var(--wb-text-sub)' } }, `docId: ${landing.result.docId} · reqDocId: ${landing.result.reqDocId || '--'}`),
              )
              : null,
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-foot', style: { display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' } },
            h(
              'div',
              { style: { display: 'inline-flex', gap: '6px', flexWrap: 'wrap' } },
              isDone && landing.result.editorUrl
                ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm solid',
                    'data-testid': 'wb-docgen-land-modal-open-editor',
                    onClick: () => openExternalUrl(landing.result.editorUrl),
                  },
                  landing.result.editorLinkMode === 'rid' ? `打开 ${rdpLabel} 在线编辑 ↗` : `打开 ${rdpLabel} 文档查看 ↗`,
                )
                : null,
              isDone
                ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm',
                    'data-testid': 'wb-docgen-land-modal-copy-docid',
                    onClick: () => onCopyDocId?.(landing.result.docId),
                  },
                  '复制 docId',
                )
                : null,
              isDone && onBackToMyDocs
                ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm primary',
                    'data-testid': 'wb-docgen-land-modal-my-docs',
                    onClick: onBackToMyDocs,
                  },
                  '返回我的需求文档',
                )
                : null,
              isError
                ? h(
                  React.Fragment,
                  null,
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm solid',
                      'data-testid': 'wb-docgen-land-modal-retry',
                      onClick: onRetry,
                    },
                    '重试保存',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm',
                      onClick: onDownloadWord,
                    },
                    '下载本地 Word',
                  ),
                )
                : null,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-btn-sm',
                disabled: isRunning,
                onClick: onClose,
              },
              isRunning ? '执行中...' : '关闭',
            ),
          ),
        ),
      );
    }

    function DocgenWorkspace({
      brandLabels = DEFAULT_BRAND_LABELS,
      canOpenNewSession = true,
      handoffTip = '',
      initialStepHint = '',
      initialDismissedTipKey = '',
      watchDraftConsumed = null,
      hostSessionId = null,
      hostSessions = null,
      workspaceFiles = null,
      fileActions = null,
      downloadBlob = workbenchApi.downloadDeliverableBlob,
      onStepChange,
      onDismissTipKeyChange,
      onDismissHandoffTip,
      onBack,
      onDeliverDraft,
      onNotice,
      onLanded,
    }) {
      const rdpLabel = brandLabels?.rdpPlatformName || 'RDP';
      const [session, setSession] = useState(null);
      const [activeStep, setActiveStepRaw] = useState(() => normalizeDocgenStepKey(initialStepHint || 'define'));
      const setActiveStep = useCallback((next) => {
        const clean = normalizeDocgenStepKey(next);
        setActiveStepRaw(clean);
        onStepChange?.(clean);
      }, [onStepChange]);
      const [templateId, setTemplateId] = useState('business-req-v1.6');
      const [docTitleInput, setDocTitleInput] = useState('');
      const [themeInput, setThemeInput] = useState('');
      const [recentThemes, setRecentThemes] = useState(() => [...recentDocgenThemes]);
      const [localFiles, setLocalFiles] = useState([]);
      const [dragActive, setDragActive] = useState(false);
      const [useNewSession, setUseNewSession] = useState(Boolean(canOpenNewSession));
      const [newHeadingText, setNewHeadingText] = useState('');
      const [focusedSecId, setFocusedSecId] = useState('');
      const [regenTarget, setRegenTarget] = useState(null);
      const [fuseKbAssets, setFuseKbAssets] = useState(true);
      const [showFolderPicker, setShowFolderPicker] = useState(false);
      const [folders, setFolders] = useState([]);
      const [foldersLoading, setFoldersLoading] = useState(false);
      const [landSname, setLandSname] = useState('');
      const [selectedFolderId, setSelectedFolderId] = useState('');
      const [busyLabel, setBusyLabel] = useState('');
      const [errMsg, setErrMsg] = useState('');
      const [dismissedTipKey, setDismissedTipKey] = useState(() => String(initialDismissedTipKey || ''));
      const [sentWaitingLabel, setSentWaitingLabel] = useState('');
      const [cuePulseSeq, setCuePulseSeq] = useState(1);
      const [progressCollapsed, setProgressCollapsed] = useState(false);
      const [showLandModal, setShowLandModal] = useState(false);
      const [followPaused, setFollowPaused] = useState(false);
      const [freshSecIds, setFreshSecIds] = useState(() => []);
      const [tickNow, setTickNow] = useState(() => Date.now());
      const fileInputRef = useRef(null);
      const wrapRef = useRef(null);
      const dirtySaversRef = useRef(new Map());
      const lastSeqRef = useRef(0);
      const prevOutlineIdsRef = useRef([]);
      const prevAnalysisIdsRef = useRef([]);
      const autoFollowRef = useRef(true);
      const lastScrollTopRef = useRef(0);
      const programmaticScrollUntilRef = useRef(0);

      const findScrollContainer = useCallback(() => {
        let cur = wrapRef.current?.parentElement || null;
        while (cur) {
          const cls = String(cur.className || '');
          if (cls.includes('heluo-wb-body')) return cur;
          if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
            const oy = window.getComputedStyle(cur)?.overflowY;
            if ((oy === 'auto' || oy === 'scroll') && cur.scrollHeight > cur.clientHeight + 2) {
              return cur;
            }
          }
          cur = cur.parentElement;
        }
        return null;
      }, []);

      const scrollToLatest = useCallback((targetChapterId = '') => {
        const scroller = findScrollContainer();
        if (!scroller) return;
        programmaticScrollUntilRef.current = Date.now() + 520;
        const doScroll = () => {
          if (targetChapterId && typeof wrapRef.current?.querySelector === 'function') {
            const targetEl = wrapRef.current.querySelector(`[data-testid="wb-docgen-sec-chapter-${targetChapterId}"]`);
            if (targetEl && typeof targetEl.scrollIntoView === 'function') {
              targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
              lastScrollTopRef.current = scroller.scrollTop;
              return;
            }
          }
          const targetTop = Math.max(0, (scroller.scrollHeight || 0) - (scroller.clientHeight || 0));
          if (typeof scroller.scrollTo === 'function') {
            scroller.scrollTo({ top: targetTop, behavior: 'smooth' });
          } else {
            scroller.scrollTop = targetTop;
          }
          lastScrollTopRef.current = targetTop;
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(doScroll);
        } else {
          doScroll();
        }
      }, [findScrollContainer]);

      useEffect(() => {
        const scroller = findScrollContainer();
        if (!scroller || typeof scroller.addEventListener !== 'function') return undefined;
        lastScrollTopRef.current = scroller.scrollTop || 0;
        const handleScroll = () => {
          const curTop = scroller.scrollTop || 0;
          const distToBottom = (scroller.scrollHeight || 0) - curTop - (scroller.clientHeight || 0);
          const scrolledUpByUser = curTop < lastScrollTopRef.current - 12;
          if (distToBottom <= 90) {
            autoFollowRef.current = true;
            setFollowPaused(false);
          } else if (scrolledUpByUser || Date.now() > programmaticScrollUntilRef.current) {
            autoFollowRef.current = false;
            setFollowPaused(true);
          }
          lastScrollTopRef.current = curTop;
        };
        scroller.addEventListener('scroll', handleScroll, { passive: true });
        return () => scroller.removeEventListener('scroll', handleScroll);
      }, [findScrollContainer, activeStep, Boolean(session?.sessionId)]);

      const syncSessionState = useCallback((nextSess, { followPhase = false, fromPoll = false } = {}) => {
        if (!nextSess) return;
        const prevSeq = lastSeqRef.current;
        const nextSeq = Number(nextSess.revisionSeq) || prevSeq;
        setSession(nextSess);
        lastSeqRef.current = nextSeq;
        if (nextSess.templateId) setTemplateId(nextSess.templateId);
        if (nextSess.docTitle) {
          setLandSname((prev) => prev || nextSess.docTitle);
        }
        if (nextSess.progress?.activityState === 'running' || nextSess.progress?.activityState === 'done') {
          setSentWaitingLabel('');
          if (typeof onDismissHandoffTip === 'function') {
            onDismissHandoffTip();
          }
        }
        if (followPhase && nextSess.phase) {
          if (nextSess.progress?.activityState !== 'awaiting_send') {
            setActiveStep(normalizeDocgenStepKey(nextSess.phase));
          }
        }

        // 记录本轮新增同步的节点以便视觉高亮并按需自动跟随滚到底部/最新章节
        const nextOutlineIds = Array.isArray(nextSess.outline) ? nextSess.outline.map((n) => n.id) : [];
        const nextAnaIds = Array.isArray(nextSess.analysisSections) ? nextSess.analysisSections.map((s) => s.id) : [];
        if (fromPoll && nextSeq > prevSeq) {
          const prevOutlineSet = new Set(prevOutlineIdsRef.current);
          const prevAnaSet = new Set(prevAnalysisIdsRef.current);
          const addedIds = [
            ...nextOutlineIds.filter((id) => !prevOutlineSet.has(id)),
            ...nextAnaIds.filter((id) => !prevAnaSet.has(id)),
          ];
          if (nextSess.progress?.activeChapterId) {
            addedIds.push(nextSess.progress.activeChapterId);
          } else if (nextSess.progress?.lastUpdatedChapterId) {
            addedIds.push(nextSess.progress.lastUpdatedChapterId);
          }
          if (addedIds.length > 0) {
            setFreshSecIds(addedIds.slice(-8));
          }
          if (autoFollowRef.current && !focusedSecId) {
            const targetCh = nextSess.phase === 'draft'
              ? (nextSess.progress?.activeChapterId || nextSess.progress?.lastUpdatedChapterId || '')
              : '';
            scrollToLatest(targetCh);
          }
        }
        prevOutlineIdsRef.current = nextOutlineIds;
        prevAnalysisIdsRef.current = nextAnaIds;
      }, [onDismissHandoffTip, focusedSecId, scrollToLatest]);

      const refreshActiveSession = useCallback(async ({ followPhase = false } = {}) => {
        try {
          const res = await workbenchApi.listDocgenSessions();
          if (res?.activeSession) {
            syncSessionState(res.activeSession, { followPhase });
          }
        } catch {
          // 忽略初始无会话状态
        }
      }, [syncSessionState]);

      useEffect(() => {
        void refreshActiveSession({ followPhase: !initialStepHint });
      }, [refreshActiveSession, initialStepHint]);

      // 800ms 差量 sinceSeq 实时同步：仅在会话 revisionSeq 变更时回传完整数据，亚秒级呈现左侧模型写入结果
      useEffect(() => {
        if (!session?.sessionId || typeof setInterval !== 'function' || typeof clearInterval !== 'function') {
          return undefined;
        }
        const isRunning = session?.progress?.activityState === 'running' || session?.landing?.status === 'running';
        const clockTimer = isRunning ? setInterval(() => setTickNow(Date.now()), 1000) : null;
        const pollTimer = setInterval(() => {
          void workbenchApi.getDocgenSession(session.sessionId, { sinceSeq: lastSeqRef.current })
            .then((res) => {
              if (res?.unchanged) return;
              if (res?.session) {
                syncSessionState(res.session, { followPhase: true, fromPoll: true });
              }
            })
            .catch(() => {});
        }, 800);
        return () => {
          if (clockTimer) clearInterval(clockTimer);
          clearInterval(pollTimer);
        };
      }, [session?.sessionId, session?.progress?.activityState, session?.landing?.status, syncSessionState]);

      const loadRdpFolders = useCallback(async () => {
        setFoldersLoading(true);
        setErrMsg('');
        try {
          const res = await workbenchApi.getRmpUploadMeta();
          const rootNodes = res?.folderTree ? [res.folderTree] : [];
          const flat = flattenFolderNodes(rootNodes);
          setFolders(flat);
          if (!selectedFolderId && res?.defaultFolder?.id) {
            setSelectedFolderId(res.defaultFolder.id);
          }
        } catch (err) {
          setErrMsg(err?.message || `加载 ${rdpLabel} 授权文件夹树失败`);
        } finally {
          setFoldersLoading(false);
        }
      }, [rdpLabel, selectedFolderId]);

      useEffect(() => {
        if (activeStep === 'draft' && folders.length === 0 && !foldersLoading) {
          void loadRdpFolders();
        }
      }, [activeStep, folders.length, foldersLoading, loadRdpFolders]);

      const appendFiles = (rawList) => {
        const incoming = Array.from(rawList || []).filter((f) => f && typeof f.name === 'string' && f.name.trim() !== '');
        if (incoming.length === 0) return;
        setLocalFiles((prev) => [...prev, ...incoming].slice(0, 10));
      };

      const handleStartDocgen = async () => {
        const cleanTheme = themeInput.trim();
        if (!cleanTheme && localFiles.length === 0) {
          setErrMsg('请填写业务需求主题，或先拖入本地参考文档');
          return;
        }
        setBusyLabel('正在准备需求分析与澄清上下文...');
        setErrMsg('');
        try {
          if (cleanTheme) {
            pushRecentDocgenTheme(cleanTheme);
            setRecentThemes([...recentDocgenThemes]);
          }
          const res = await workbenchApi.createDocgenSession({
            templateId,
            docTitle: docTitleInput.trim(),
            themeSummary: cleanTheme,
            localFiles: localFiles.map((f) => ({ name: f.name, size: Number(f.size) || 0 })),
          });
          if (res?.session) {
            syncSessionState(res.session);
            setLandSname(res.session.docTitle || '');
            // 严禁在用户尚未点击左侧发送前提前跳到空白 STEP 2；停留在 STEP 1 展示待发送提示，待模型回写后由轮询自动切入 STEP 2
          }
          if (res?.launchPrompt) {
            await onDeliverDraft(
              {
                ok: true,
                prompt: res.launchPrompt,
                meta: {
                  title: `智能生成业需文档 · ${res.session?.docTitle || '新建会话'}`,
                  deliveryNote: '提示词已填入左侧对话框，请核对后点击发送开始需求分析。',
                },
              },
              localFiles,
              {
                openNewSession: Boolean(useNewSession && canOpenNewSession),
                openDocgenWorkspace: true,
                docgenSessionId: res.session?.sessionId || '',
                docgenStep: 'define',
                handoffTip: '「需求分析」已填入左侧对话框，请点击发送',
              },
            );
            setSentWaitingLabel('');
            setDismissedTipKey('');
            onDismissTipKeyChange?.('');
            setCuePulseSeq((n) => n + 1);
          }
        } catch (err) {
          setErrMsg(err?.message || '启动业务需求会话失败');
        } finally {
          setBusyLabel('');
        }
      };

      const handleSaveSection = async (scope, sectionId, payload) => {
        if (!session?.sessionId || !sectionId) return false;
        setBusyLabel('正在保存章节修改...');
        setErrMsg('');
        try {
          const res = await workbenchApi.saveDocgenSection(session.sessionId, scope, sectionId, payload);
          if (res?.session) {
            syncSessionState(res.session);
          }
          onNotice?.('章节修改已保存');
          return true;
        } catch (err) {
          setErrMsg(err?.message || '保存章节修改失败');
          return false;
        } finally {
          setBusyLabel('');
        }
      };

      const convertDocgenImageToPngIfNeeded = async (file) => {
        if (!file) return file;
        const mime = String(file.type || '').toLowerCase();
        const name = String(file.name || '').toLowerCase();
        const needsConvert = mime === 'image/webp' || mime === 'image/gif' || /\.(?:webp|gif)$/u.test(name);
        if (!needsConvert || typeof document === 'undefined' || typeof document.createElement !== 'function') {
          return file;
        }
        try {
          const bmp = typeof createImageBitmap === 'function' ? await createImageBitmap(file) : null;
          if (!bmp) return file;
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, bmp.width);
          canvas.height = Math.max(1, bmp.height);
          const ctx2d = canvas.getContext?.('2d');
          if (!ctx2d) {
            bmp.close?.();
            return file;
          }
          ctx2d.drawImage(bmp, 0, 0);
          bmp.close?.();
          const pngBlob = await new Promise((resolveBlob) => {
            canvas.toBlob((b) => resolveBlob(b || null), 'image/png');
          });
          if (!pngBlob) return file;
          const pngName = (file.name || 'image.png').replace(/\.[a-z0-9]+$/iu, '') + '.png';
          return typeof File === 'function' ? new File([pngBlob], pngName, { type: 'image/png' }) : pngBlob;
        } catch {
          return file;
        }
      };

      const handleUploadAsset = async (file, caption = '') => {
        if (!session?.sessionId || !file) return null;
        setErrMsg('');
        try {
          const normalizedFile = await convertDocgenImageToPngIfNeeded(file);
          const uploadName = normalizedFile?.name || file.name || 'image.png';
          const res = await workbenchApi.uploadDocgenAsset(session.sessionId, {
            file: normalizedFile,
            fileName: uploadName,
            caption,
          });
          if (res?.asset) {
            onNotice?.(`已插入图片：${res.asset.fileName}`);
            return res.asset;
          }
          return null;
        } catch (err) {
          setErrMsg(err?.message || '图片上传失败');
          return null;
        }
      };

      const handleOutlineRelative = async (idx, position) => {
        if (!session?.sessionId) return;
        const current = Array.isArray(session.outline) ? session.outline : [];
        const target = current[idx];
        if (!target) return;
        const baseLevel = Number(target.level) || 1;
        const nextLevel = position === 'child' ? Math.min(5, baseLevel + 1) : baseLevel;
        const created = {
          id: `sec-u-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
          level: nextLevel,
          heading: position === 'child' ? `${target.heading} · 子节` : '新增业务需求章节',
          guidance: '编写说明：补充本节核心业务规则与边界要求。',
          paragraphs: ['编写说明：补充本节核心业务规则与边界要求。'],
          tables: [],
          images: [],
        };
        const insertAt = position === 'above' ? idx : idx + 1;
        const next = [...current];
        next.splice(insertAt, 0, created);
        setBusyLabel('正在更新大纲结构...');
        try {
          const res = await workbenchApi.updateDocgenOutline(session.sessionId, { outline: next, phase: 'outline' });
          if (res?.session) syncSessionState(res.session);
        } catch (err) {
          setErrMsg(err?.message || '更新大纲失败');
        } finally {
          setBusyLabel('');
        }
      };

      const handleDeleteOutline = async (idx) => {
        if (!session?.sessionId) return;
        const current = Array.isArray(session.outline) ? session.outline : [];
        if (current.length <= 1) return;
        const next = current.filter((_, i) => i !== idx);
        setBusyLabel('正在删除大纲章节...');
        try {
          const res = await workbenchApi.updateDocgenOutline(session.sessionId, { outline: next, phase: 'outline' });
          if (res?.session) syncSessionState(res.session);
        } catch (err) {
          setErrMsg(err?.message || '删除大纲章节失败');
        } finally {
          setBusyLabel('');
        }
      };

      const handleAppendOutline = async () => {
        const clean = newHeadingText.trim();
        if (!clean || !session?.sessionId) return;
        const next = [
          ...(session.outline || []),
          {
            id: `sec-u-${Date.now()}`,
            level: 1,
            heading: clean,
            guidance: '编写说明：补充本节业务规则与要点。',
            paragraphs: ['编写说明：补充本节业务规则与要点。'],
            tables: [],
            images: [],
          },
        ];
        setNewHeadingText('');
        setBusyLabel('正在追加大纲章节...');
        try {
          const res = await workbenchApi.updateDocgenOutline(session.sessionId, { outline: next, phase: 'outline' });
          if (res?.session) syncSessionState(res.session);
        } catch (err) {
          setErrMsg(err?.message || '追加大纲失败');
        } finally {
          setBusyLabel('');
        }
      };

      const registerDirtySaver = useCallback((key, fn) => {
        if (typeof fn === 'function') {
          dirtySaversRef.current.set(key, fn);
        } else {
          dirtySaversRef.current.delete(key);
        }
      }, []);

      const flushDirtySections = useCallback(async () => {
        const savers = [...dirtySaversRef.current.values()];
        for (const fn of savers) {
          await fn();
        }
      }, []);

      const handleStepTransition = async (targetStep) => {
        if (!session?.sessionId) return;
        setBusyLabel(targetStep === 'outline' ? '正在保存修改并构造大纲生成指令...' : '正在保存修改并构造初稿生成指令...');
        setErrMsg('');
        try {
          // 切到下一步前自动把画布上尚未点「保存」的文字/表格/插图全部落库，确保下一步 100% 参考与继承
          await flushDirtySections();
          const res = await workbenchApi.buildDocgenStepTransition(session.sessionId, {
            targetStep,
            templateId,
            fuseKbAssets,
          });
          // 严禁在用户尚未点击左侧发送前提前跳步；停留在当前步骤展示待发送提示，待模型回写后由轮询自动切步
          if (res?.session) syncSessionState(res.session);
          setFocusedSecId('');
          setRegenTarget(null);
          autoFollowRef.current = true;
          setFollowPaused(false);
          await onDeliverDraft(res, [], {
            openNewSession: false,
            handoffTip: res?.session?.progress?.awaitingSendTip || '已填入左侧对话框，请点击发送',
          });
          setSentWaitingLabel('');
          setDismissedTipKey('');
          onDismissTipKeyChange?.('');
          setCuePulseSeq((n) => n + 1);
        } catch (err) {
          setErrMsg(err?.message || '推进阶段失败');
        } finally {
          setBusyLabel('');
        }
      };

      const handleSendRegen = async (mode, instruction = '') => {
        if (!session?.sessionId || !regenTarget) return;
        setBusyLabel('正在构造重新生成指令...');
        setErrMsg('');
        try {
          const res = await workbenchApi.buildDocgenChapterAction(session.sessionId, {
            mode,
            scope: regenTarget.scope,
            sectionId: regenTarget.sectionId,
            chapterId: regenTarget.sectionId,
            instruction,
            previewOnly: true,
          });
          if (res?.session) syncSessionState(res.session);
          await onDeliverDraft(res, [], {
            openNewSession: false,
            handoffTip: res?.session?.progress?.awaitingSendTip
              || '「重新生成」已填入左侧对话框，请点击发送',
          });
          setDismissedTipKey('');
          onDismissTipKeyChange?.('');
          setCuePulseSeq((n) => n + 1);
        } catch (err) {
          setErrMsg(err?.message || '生成重新生成指令失败');
        } finally {
          setBusyLabel('');
        }
      };

      const handleReplaceRevision = async (overridePayload = {}) => {
        if (!session?.sessionId || !regenTarget) return;
        setBusyLabel('正在替换章节内容...');
        setErrMsg('');
        try {
          const res = await workbenchApi.applyDocgenRevision(
            session.sessionId,
            regenTarget.scope,
            regenTarget.sectionId,
            overridePayload,
          );
          if (res?.session) syncSessionState(res.session);
          setRegenTarget(null);
          onNotice?.(`已替换为最新生成结果：${regenTarget.heading}`);
        } catch (err) {
          setErrMsg(err?.message || '替换章节内容失败');
        } finally {
          setBusyLabel('');
        }
      };

      const handleTriggerEgm = async (mode) => {
        if (!session?.sessionId) return;
        setBusyLabel('正在准备金鱼独立评审指令...');
        setErrMsg('');
        try {
          const res = await workbenchApi.buildDocgenChapterAction(session.sessionId, { mode });
          if (res?.session) syncSessionState(res.session);
          await onDeliverDraft(res, [], {
            openNewSession: false,
            handoffTip: res?.session?.progress?.awaitingSendTip || '「金鱼评审」已填入左侧对话框，请点击发送',
          });
          setDismissedTipKey('');
          onDismissTipKeyChange?.('');
          setCuePulseSeq((n) => n + 1);
        } catch (err) {
          setErrMsg(err?.message || '发起金鱼评审失败');
        } finally {
          setBusyLabel('');
        }
      };

      const handleRenderDocx = async () => {
        if (!session?.sessionId) return null;
        setBusyLabel('正在套用 V1.6 母版渲染高保真 Word...');
        setErrMsg('');
        try {
          const res = await workbenchApi.renderDocgenSession(session.sessionId, {
            docTitle: landSname.trim() || session.docTitle,
            templateId,
          });
          if (res?.session) {
            syncSessionState(res.session);
            setLandSname(res.session.docTitle || landSname);
          }
          onNotice?.('高保真 Word (.docx) 已生成，可下载或点击「保存至需求平台」');
          return res?.delivery ?? res?.session?.delivery ?? null;
        } catch (err) {
          setErrMsg(err?.message || '高保真 Word 渲染失败');
          return null;
        } finally {
          setBusyLabel('');
        }
      };

      const handleDownloadLocalDocx = async () => {
        let dlv = session?.delivery;
        if (!dlv?.deliveryId) {
          dlv = await handleRenderDocx();
        }
        if (!dlv?.deliveryId) return;
        setBusyLabel('正在下载本地 Word...');
        try {
          const targetSessionId = hostSessionId || session?.chatSessionId || null;
          const hostId = resolveSessionHostId(hostSessions, targetSessionId);
          const outcome = await downloadDeliverableFile({
            delivery: dlv,
            sessionId: targetSessionId,
            hostId,
            sessions: hostSessions,
            workspaceFiles,
            fileActions,
            downloadBlob,
          });
          onNotice?.(outcome?.cancelled ? '已取消保存' : '已触发高保真 Word (.docx) 下载');
        } catch (err) {
          setErrMsg(err?.message || '下载 Word 失败');
        } finally {
          setBusyLabel('');
        }
      };

      const handleLandToRdp = async () => {
        if (!session?.sessionId) return;
        if (!selectedFolderId) {
          setShowFolderPicker(true);
          setErrMsg(`请先选择一个有写权限的 ${rdpLabel} 所属文件夹`);
          return;
        }
        const cleanSname = landSname.trim() || session.docTitle;
        if (!cleanSname) {
          setErrMsg('请填写落库文档名称');
          return;
        }
        setShowLandModal(true);
        setErrMsg('');
        setBusyLabel('正在保存修改并渲染最新高保真 Word...');
        let deliveryId = '';
        try {
          await flushDirtySections();
          const dlv = await handleRenderDocx();
          deliveryId = dlv?.deliveryId || '';
        } catch (err) {
          setErrMsg(err?.message || '渲染高保真 Word 失败');
          setBusyLabel('');
          return;
        }
        if (!deliveryId) {
          setBusyLabel('');
          return;
        }

        setBusyLabel('正在保存至需求平台（上传→建档→解析→发版）...');
        setErrMsg('');
        try {
          const res = await workbenchApi.landDocgenSessionToRdp(session.sessionId, {
            deliveryId,
            sname: cleanSname,
            rfolder: selectedFolderId,
          });
          if (res?.session) syncSessionState(res.session);
          const landedVer = res?.landing?.result?.version || '0.1.0';
          onNotice?.(`文档已成功保存至需求平台并自动发布 v${landedVer} 版本`);
          onLanded?.(res?.landing?.result);
        } catch (err) {
          setErrMsg(err?.message || '保存至需求平台失败，本地 Word 仍可正常下载');
        } finally {
          setBusyLabel('');
        }
      };

      const progress = session?.progress;
      const isAwaitingSend = Boolean(handoffTip || (progress && progress.activityState === 'awaiting_send'));
      const awaitingBannerText = handoffTip || progress?.awaitingSendTip || '';
      const awaitingTipKey = `${session?.revisionSeq || 0}:${awaitingBannerText}`;
      const showAwaitingBanner = Boolean(isAwaitingSend && awaitingBannerText && dismissedTipKey !== awaitingTipKey);
      const isActivelyRunning = Boolean(
        progress && (progress.activityState === 'running' || session?.landing?.status === 'running'),
      );
      const sinceLastSyncMs = session?.updatedAtMs
        ? Math.max(0, tickNow - session.updatedAtMs)
        : 0;
      const isAnalyzeStreaming = Boolean(
        isActivelyRunning && session?.phase === 'analyze' && sinceLastSyncMs <= 30000,
      );
      const isOutlineStreaming = Boolean(
        isActivelyRunning && session?.phase === 'outline' && sinceLastSyncMs <= 30000,
      );
      const isDraftStreaming = Boolean(
        isActivelyRunning
        && session?.phase === 'draft'
        && (progress?.totalChapters === 0 || (progress?.completedChapters || 0) < (progress?.totalChapters || 0))
        && (Boolean(progress?.activeChapterId) || sinceLastSyncMs <= 30000),
      );
      const isAnyStreaming = isAnalyzeStreaming || isOutlineStreaming || isDraftStreaming || session?.landing?.status === 'running';
      const liveElapsedMs = progress && isAnyStreaming
        ? Math.max(progress.elapsedMs, tickNow - progress.startedAtMs)
        : (progress?.elapsedMs || 0);
      const freshIdSet = new Set(freshSecIds);
      const resumeFollowBanner = (followPaused && isAnyStreaming)
        ? h(
          'div',
          { className: 'heluo-wb-dg-follow-bar', 'data-testid': 'wb-docgen-resume-follow-bar' },
          h('span', null, '已暂停自动跟随（您正在浏览上方章节）'),
          h(
            'button',
            {
              type: 'button',
              className: 'heluo-wb-btn-sm primary',
              style: { height: '21px', fontSize: '11px', padding: '0 8px' },
              'data-testid': 'wb-docgen-resume-follow-btn',
              onClick: () => {
                autoFollowRef.current = true;
                setFollowPaused(false);
                scrollToLatest(activeStep === 'draft' ? (progress?.activeChapterId || '') : '');
              },
            },
            '↓ 回到最新生成',
          ),
        )
        : null;
      const phaseIdx = progress?.phaseIndex ?? 1;
      const analysisSections = Array.isArray(session?.analysisSections) ? session.analysisSections : [];
      const outlineNodes = Array.isArray(session?.outline) ? session.outline : [];
      const chapters = Array.isArray(session?.chapters) ? session.chapters : [];
      const isAnalysisDone = Boolean(session && (session.analysisReady || phaseIdx >= 3));
      const isOutlineDone = Boolean(
        session && outlineNodes.length > 0 && (session.outlineReady || phaseIdx >= 4 || (progress?.completedChapters || 0) > 0),
      );
      const stepUnlockMeta = {
        define: { unlocked: true, reason: '' },
        analyze: { unlocked: Boolean(session), reason: '请先在「1.定义主题」点击「开始需求分析」' },
        outline: { unlocked: isAnalysisDone, reason: '请先完成「2.需求分析」再进入构建大纲' },
        draft: { unlocked: isOutlineDone && (phaseIdx >= 4 || (progress?.completedChapters || 0) > 0), reason: '请先在「3.构建大纲」确认并点击「生成文档初稿」' },
      };
      const pendingRevs = session?.pendingRevisions || {};
      const activeRegenRev = regenTarget ? pendingRevs[`${regenTarget.scope}:${regenTarget.sectionId}`] : null;
      const landing = session?.landing;
      const selectedFolderObj = folders.find((f) => f.id === selectedFolderId) || null;
      const egmBadgeText = session?.egmReview?.status === 'done'
        ? '🐟 金鱼已终审'
        : (session?.egmReview?.outlineStatus === 'done' ? '🐟 金鱼已审大纲' : '');

      const handleDismissAwaitingTip = useCallback(() => {
        setDismissedTipKey(awaitingTipKey);
        onDismissTipKeyChange?.(awaitingTipKey);
        onDismissHandoffTip?.();
      }, [awaitingTipKey, onDismissTipKeyChange, onDismissHandoffTip]);

      // 用户点击左侧发送按钮后（输入框草稿由非空变为清空，或会话开始流式回复/新增消息）立即自动消除待发送提示并展示轻量等待状态
      useEffect(() => {
        if (!showAwaitingBanner || typeof watchDraftConsumed !== 'function') return undefined;
        return watchDraftConsumed(() => {
          handleDismissAwaitingTip();
          setSentWaitingLabel(
            activeStep !== 'draft'
              ? '已发送，等待响应后自动进入下一步...'
              : '已发送，等待模型响应...',
          );
        });
      }, [showAwaitingBanner, watchDraftConsumed, handleDismissAwaitingTip, activeStep]);

      const awaitingCueFloatingEl = showAwaitingBanner
        ? h(DraftHandoffCue, {
          text: awaitingBannerText,
          pulseKey: `${cuePulseSeq}:${awaitingTipKey}`,
          testId: 'wb-docgen-awaiting-send',
          floating: true,
          placement: 'left',
          onDismiss: handleDismissAwaitingTip,
        })
        : (sentWaitingLabel
          ? h(DraftHandoffCue, {
            text: sentWaitingLabel,
            testId: 'wb-docgen-awaiting-model',
            floating: true,
            placement: 'left',
            variant: 'waiting',
          })
          : null);

      const awaitingCueInlineEl = showAwaitingBanner
        ? h(DraftHandoffCue, {
          text: awaitingBannerText,
          pulseKey: `${cuePulseSeq}:${awaitingTipKey}`,
          testId: 'wb-docgen-awaiting-send',
          floating: false,
          onDismiss: handleDismissAwaitingTip,
        })
        : null;

      const isRegenAwaiting = Boolean(
        showAwaitingBanner
        && regenTarget
        && (activeRegenRev?.status === 'pending' || progress?.pendingChapterId === regenTarget.sectionId),
      );
      const footerAwaitingCue = isRegenAwaiting ? null : awaitingCueFloatingEl;

      const toggleRegenTarget = (sc, targetSec) => {
        setRegenTarget((prev) => (
          prev && prev.scope === sc && prev.sectionId === targetSec.id
            ? null
            : { scope: sc, sectionId: targetSec.id, heading: targetSec.heading }
        ));
      };

      const renderInlineRegen = (sc, sec) => {
        if (!regenTarget || regenTarget.scope !== sc || regenTarget.sectionId !== sec.id) {
          return null;
        }
        return h(RegeneratePanel, {
          target: regenTarget,
          pendingRevision: activeRegenRev,
          awaitingBanner: isRegenAwaiting ? awaitingCueInlineEl : null,
          busy: Boolean(busyLabel),
          onClose: () => {
            if (session?.sessionId && regenTarget) {
              void workbenchApi.dismissDocgenRevision(session.sessionId, regenTarget.scope, regenTarget.sectionId).catch(() => {});
            }
            setRegenTarget(null);
          },
          onSendInstruction: handleSendRegen,
          onCopyResult: (text) => {
            void copyTextToClipboard(text).then((ok) => onNotice?.(ok ? '已复制生成结果' : '复制失败'));
          },
          onReplaceResult: handleReplaceRevision,
        });
      };

      return h(
        'div',
        { ref: wrapRef, className: 'heluo-wb-dg-wrap', 'data-testid': 'wb-docgen-workspace' },
        h(
          'div',
          { className: 'heluo-wb-dg-sticky-top', 'data-testid': 'wb-docgen-sticky-top' },
          h(
            'div',
            { className: 'heluo-wb-dg-hdr' },
            h(
              'div',
              { className: 'heluo-wb-dg-title' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm',
                  'data-testid': 'wb-docgen-back-btn',
                  onClick: onBack,
                  style: { display: 'inline-flex', alignItems: 'center', gap: '4px' },
                },
                h(
                  'svg',
                  { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
                  h('path', { d: 'M10 3.5L5.5 8 10 12.5', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round' }),
                ),
                '返回',
              ),
              h('span', null, '智能生成业需文档'),
              session && egmBadgeText
                ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-purple', 'data-testid': 'wb-docgen-role-badge' }, egmBadgeText)
                : null,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-btn-sm',
                style: { height: '24px', fontSize: '11px' },
                onClick: () => {
                  setSession(null);
                  setActiveStep('define');
                  setFocusedSecId('');
                  setRegenTarget(null);
                  setErrMsg('');
                },
              },
              '+ 新建文档',
            ),
          ),
          h(
            'div',
            { className: 'heluo-wb-dg-steps', role: 'tablist', 'aria-label': '业务需求生成阶段' },
            DOCGEN_STEP_META.map((st, idx) => {
              const isCur = activeStep === st.key;
              const isDone = session && idx + 1 < phaseIdx;
              const lockInfo = stepUnlockMeta[st.key] || { unlocked: true, reason: '' };
              return h(
                'button',
                {
                  key: st.key,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': isCur,
                  disabled: !lockInfo.unlocked,
                  title: lockInfo.unlocked ? st.label : lockInfo.reason,
                  'data-testid': `wb-docgen-step-${st.key}`,
                  className: `heluo-wb-dg-step${isCur ? ' active' : (isDone ? ' done' : '')}`,
                  onClick: () => {
                    if (!lockInfo.unlocked) return;
                    setActiveStep(st.key);
                    setFocusedSecId('');
                  },
                },
                st.label,
              );
            }),
          ),
          session && progress && !isAwaitingSend
            ? (progressCollapsed
              ? h(
                'div',
                { className: 'heluo-wb-dg-prog-mini', 'data-testid': 'wb-docgen-progress-mini' },
                h(
                  'div',
                  { style: { display: 'inline-flex', alignItems: 'center', gap: '7px', minWidth: 0, overflow: 'hidden' } },
                  h(
                    'div',
                    { className: 'heluo-wb-dg-prog-mini-track' },
                    h('div', { className: 'heluo-wb-dg-prog-fill', style: { width: `${Math.min(100, Math.max(4, progress.percent))}%` } }),
                  ),
                  h('strong', { style: { color: 'var(--wb-blue)', flex: 'none' } }, `${progress.percent}%`),
                  h(
                    'span',
                    { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                    `章节 ${progress.completedChapters}/${progress.totalChapters} · ${progress.estimatedRemainingMs > 0 ? `预计 ~${formatDurationCompact(progress.estimatedRemainingMs)}` : '当前阶段已就绪'}`,
                  ),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm',
                    style: { height: '20px', fontSize: '10.5px', padding: '0 6px', flex: 'none' },
                    'data-testid': 'wb-docgen-progress-toggle',
                    onClick: () => setProgressCollapsed(false),
                  },
                  '展开 ▼',
                ),
              )
              : h(
                'div',
                { className: 'heluo-wb-dg-prog-card', 'data-testid': 'wb-docgen-progress' },
                h(
                  'div',
                  { className: 'heluo-wb-dg-prog-top' },
                  h('span', { className: 'heluo-wb-dg-prog-label' }, busyLabel || progress.stepLabel),
                  h(
                    'div',
                    { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flex: 'none' } },
                    h('span', { className: 'heluo-wb-dg-prog-pct' }, `${progress.percent}%`),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-btn-sm',
                        style: { height: '20px', fontSize: '10.5px', padding: '0 6px' },
                        'data-testid': 'wb-docgen-progress-toggle',
                        onClick: () => setProgressCollapsed(true),
                      },
                      '收起 ▲',
                    ),
                  ),
                ),
                h(
                  'div',
                  { className: 'heluo-wb-dg-prog-track' },
                  h('div', { className: 'heluo-wb-dg-prog-fill', style: { width: `${Math.min(100, Math.max(4, progress.percent))}%` } }),
                ),
                h(
                  'div',
                  { className: 'heluo-wb-dg-prog-meta' },
                  h('span', null, `章节 ${progress.completedChapters}/${progress.totalChapters}`),
                  h('span', null, liveElapsedMs > 0 ? `已耗时 ${formatDurationCompact(liveElapsedMs)}` : '同步就绪'),
                  h(
                    'span',
                    { 'data-testid': 'wb-docgen-eta' },
                    progress.estimatedRemainingMs > 0
                      ? `预计剩余 ~${formatDurationCompact(progress.estimatedRemainingMs)}`
                      : '当前阶段已就绪',
                  ),
                ),
              ))
            : null,
        ),
        errMsg ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-err', style: { margin: 0 } }, errMsg) : null,

        activeStep === 'define'
          ? h(
            'div',
            { className: 'heluo-wb-card', 'data-testid': 'wb-docgen-panel-define' },
            h(
              'div',
              { className: 'heluo-wb-cfg-field' },
              h('label', { className: 'heluo-wb-cfg-label', htmlFor: 'wb-dg-title' }, h('span', null, '文档标题（可选）')),
              h('input', {
                id: 'wb-dg-title',
                className: 'heluo-wb-input',
                'data-testid': 'wb-docgen-title-input',
                placeholder: '例如：移动端方案变动主动提醒_业务需求说明书',
                value: docTitleInput,
                onChange: (e) => setDocTitleInput(e.target.value),
              }),
            ),
            h(
              'div',
              { className: 'heluo-wb-cfg-field' },
              h(
                'div',
                { className: 'heluo-wb-cfg-label' },
                h('label', { htmlFor: 'wb-dg-theme' }, '业务需求主题与关键诉求'),
                h(
                  'div',
                  { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm',
                      style: { height: '22px', fontSize: '11px' },
                      'data-testid': 'wb-docgen-fill-skeleton-btn',
                      onClick: () => setThemeInput(DOCGEN_GENERIC_THEME_SKELETON),
                    },
                    '填入通用诉求骨架',
                  ),
                  h('span', { className: 'heluo-wb-cfg-hint' }, `${themeInput.length}/4000`),
                ),
              ),
              h('textarea', {
                id: 'wb-dg-theme',
                className: 'heluo-wb-textarea',
                style: { minHeight: '98px' },
                maxLength: 4000,
                'data-testid': 'wb-docgen-theme-input',
                placeholder: '描述产品/业务目标、适用渠道、核心功能点、量化指标与合规要求；或点右上角「填入通用诉求骨架」...',
                value: themeInput,
                onChange: (e) => setThemeInput(e.target.value),
              }),
            ),
            recentThemes.length > 0
              ? h(
                'div',
                { className: 'heluo-wb-cfg-field', 'data-testid': 'wb-docgen-recent-themes' },
                h('div', { className: 'heluo-wb-cfg-label' }, h('span', null, '近期主题（点击回填，本机自动保存）')),
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
                  recentThemes.map((item, idx) =>
                    h(
                      'button',
                      {
                        key: `recent-${idx}`,
                        type: 'button',
                        className: 'heluo-wb-dg-recent-chip',
                        onClick: () => setThemeInput(item),
                      },
                      `${idx + 1}. ${item.replace(/\s+/gu, ' ').slice(0, 72)}`,
                    ),
                  ),
                ),
              )
              : null,
            h(
              'div',
              { className: 'heluo-wb-cfg-field' },
              h('div', { className: 'heluo-wb-cfg-label' }, h('span', null, '本地参考文件 / 原型图（可选）'), h('span', { className: 'heluo-wb-cfg-hint' }, `已选 ${localFiles.length} 个`)),
              h('input', {
                ref: fileInputRef,
                type: 'file',
                multiple: true,
                accept: '.doc,.docx,.pdf,.md,.markdown,.txt,.png,.jpg,.jpeg,.webp',
                style: { display: 'none' },
                'data-testid': 'wb-clarify-file-input',
                onChange: (e) => {
                  appendFiles(e?.target?.files);
                  if (e?.target) e.target.value = '';
                },
              }),
              h(
                'div',
                {
                  className: `heluo-wb-clarify-dropzone${dragActive ? ' dragging' : ''}`,
                  role: 'button',
                  tabIndex: 0,
                  'data-testid': 'wb-clarify-file-dropzone',
                  onClick: () => fileInputRef.current?.click?.(),
                  onDragOver: (e) => { e.preventDefault?.(); setDragActive(true); },
                  onDragLeave: () => setDragActive(false),
                  onDrop: (e) => {
                    e.preventDefault?.();
                    setDragActive(false);
                    appendFiles(e.dataTransfer?.files);
                  },
                },
                h('strong', { style: { color: 'var(--wb-blue)' } }, dragActive ? '松手加入参考文件' : '点击选择或拖拽 Word / PDF / 原型图'),
                h('span', { style: { fontSize: '11.5px', color: 'var(--wb-text-muted)' } }, '将随主对话附件栏带入，结合企业知识库进行多轮澄清'),
              ),
              localFiles.length > 0
                ? h(
                  'div',
                  { className: 'heluo-wb-clarify-file-chips' },
                  localFiles.map((f, idx) =>
                    h(
                      'span',
                      { key: `${f.name}-${idx}`, className: 'heluo-wb-clarify-file-chip' },
                      h('span', null, `${f.name} (${formatLocalFileSize(f.size)})`),
                      h('button', { type: 'button', onClick: () => setLocalFiles((prev) => prev.filter((_, i) => i !== idx)) }, '×'),
                    ),
                  ),
                )
                : null,
            ),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
              h(
                'label',
                { className: `heluo-wb-new-sess-opt${canOpenNewSession ? '' : ' disabled'}` },
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(useNewSession && canOpenNewSession),
                  disabled: !canOpenNewSession || Boolean(busyLabel),
                  onChange: (e) => setUseNewSession(Boolean(e?.target?.checked)),
                }),
                h('span', null, '开启新会话'),
              ),
              h(
                'div',
                { style: { position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                footerAwaitingCue,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-ai-tech-btn',
                    'data-testid': 'wb-docgen-start-btn',
                    disabled: Boolean(busyLabel),
                    onClick: handleStartDocgen,
                  },
                  busyLabel ? '准备中...' : '开始需求分析 →',
                ),
              ),
            ),
          )
          : null,

        activeStep === 'analyze'
          ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '8px' }, 'data-testid': 'wb-docgen-panel-analyze' },
            !session
              ? h('div', { className: 'heluo-wb-empty' }, '请先在「1.定义主题」发起业务需求分析')
              : h(
                React.Fragment,
                null,
                session.clarification && (session.clarification.understood.length > 0 || session.clarification.openQuestions.length > 0)
                  ? h(
                    'div',
                    { className: 'heluo-wb-card', 'data-testid': 'wb-docgen-clarify-summary' },
                    h(
                      'div',
                      { className: 'heluo-wb-card-hdr' },
                      h('span', { className: 'heluo-wb-card-title' }, `澄清共识（第 ${session.clarification.round || 1} 轮）`),
                      h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, `已确认 ${session.clarification.understood.length} 项`),
                    ),
                    session.clarification.understood.length > 0
                      ? h('div', { style: { fontSize: '11.5px', color: 'var(--wb-text-sub)', lineHeight: 1.5 } }, session.clarification.understood.map((u) => `✓ ${u}`).join('；'))
                      : null,
                    session.clarification.openQuestions.length > 0
                      ? h('div', { style: { fontSize: '11.5px', color: 'var(--wb-amber)', lineHeight: 1.5 } }, `待澄清：${session.clarification.openQuestions.join('；')}`)
                      : null,
                  )
                  : null,
                h(
                  'div',
                  { className: 'heluo-wb-dg-paper', 'data-testid': 'wb-docgen-analyze-paper' },
                  !isAnalysisDone
                    ? h(
                      'div',
                      { className: 'heluo-wb-empty', 'data-testid': 'wb-docgen-analyze-pending' },
                      '⏳ 需求分析尚未生成：请在左侧对话框点击发送，完成澄清后将逐节实时呈现在此。',
                    )
                    : analysisSections.map((sec) =>
                      h(WysiwygSectionCard, {
                        key: sec.id,
                        sessionId: session.sessionId,
                        scope: 'analysis',
                        section: sec,
                        isTargeted: progress?.pendingChapterId === sec.id,
                        isFresh: freshIdSet.has(sec.id),
                        hasPendingRevision: pendingRevs[`analysis:${sec.id}`]?.status === 'ready',
                        isRegenOpen: Boolean(regenTarget && regenTarget.scope === 'analysis' && regenTarget.sectionId === sec.id),
                        inlineRegenPanel: renderInlineRegen('analysis', sec),
                        onSaveSection: handleSaveSection,
                        onRegisterDirtySaver: registerDirtySaver,
                        onUploadAsset: handleUploadAsset,
                        onOpenRegenerate: toggleRegenTarget,
                        busy: Boolean(busyLabel),
                      }),
                    ),
                  isAnalyzeStreaming
                    ? h('div', { className: 'heluo-wb-dg-live-foot', 'data-testid': 'wb-docgen-analyze-streaming' }, '✦ 需求分析正在逐节实时同步中...')
                    : null,
                ),
                h(
                  'div',
                  { className: 'heluo-wb-dg-sticky-foot', 'data-testid': 'wb-docgen-sticky-foot-analyze' },
                  resumeFollowBanner,
                  h(
                    'div',
                    { className: 'heluo-wb-cfg-field' },
                    h('label', { className: 'heluo-wb-cfg-label', htmlFor: 'wb-dg-tpl-step2' }, h('span', null, '选择需求文档模板（用于生成大纲）')),
                    h(
                      'select',
                      {
                        id: 'wb-dg-tpl-step2',
                        className: 'heluo-wb-input',
                        'data-testid': 'wb-docgen-template-select',
                        value: templateId,
                        onChange: (e) => setTemplateId(e.target.value),
                      },
                      DEFAULT_CLARIFY_TEMPLATES.map((tpl) =>
                        h('option', { key: tpl.templateId, value: tpl.templateId }, tpl.name),
                      ),
                    ),
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
                    h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => setActiveStep('define') }, '← 上一步'),
                    h(
                      'div',
                      { style: { position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                      footerAwaitingCue,
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'heluo-wb-btn-sm solid',
                          'data-testid': 'wb-docgen-to-outline-btn',
                          disabled: Boolean(busyLabel) || !isAnalysisDone,
                          title: isAnalysisDone ? '基于当前需求分析形成大纲文档' : '请先在左侧发送并完成需求分析',
                          onClick: () => handleStepTransition('outline'),
                        },
                        '形成大纲文档 →',
                      ),
                    ),
                  ),
                ),
              ),
          )
          : null,

        activeStep === 'outline'
          ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '8px' }, 'data-testid': 'wb-docgen-panel-outline' },
            !session
              ? h('div', { className: 'heluo-wb-empty' }, '请先完成「1.定义主题」与「2.需求分析」')
              : h(
                React.Fragment,
                null,
                isOutlineDone && outlineNodes.length > 0
                  ? h(
                    'div',
                    { className: 'heluo-wb-dg-toc', 'data-testid': 'wb-docgen-outline-toc' },
                    outlineNodes.map((n) =>
                      h(
                        'button',
                        {
                          key: `otoc-${n.id}`,
                          type: 'button',
                          className: `heluo-wb-dg-toc-pill${focusedSecId === n.id ? ' active' : ''}`,
                          onClick: () => setFocusedSecId((prev) => (prev === n.id ? '' : n.id)),
                        },
                        n.heading,
                      ),
                    ),
                  )
                  : null,
                h(
                  'div',
                  { className: 'heluo-wb-dg-paper', 'data-testid': 'wb-docgen-outline-paper' },
                  !isOutlineDone
                    ? h(
                      'div',
                      { className: 'heluo-wb-empty', 'data-testid': 'wb-docgen-outline-pending' },
                      '⏳ 大纲文档尚未生成：请在左侧对话框点击发送，分级大纲与参考示例表将分批实时呈现在此。',
                    )
                    : outlineNodes
                      .map((node, idx) => ({
                        node,
                        idx,
                        isGroupHeading: idx + 1 < outlineNodes.length
                          && (Number(outlineNodes[idx + 1]?.level) || 1) > (Number(node?.level) || 1),
                      }))
                      .filter(({ node }) => !focusedSecId || node.id === focusedSecId)
                      .map(({ node, idx, isGroupHeading }) =>
                        h(WysiwygSectionCard, {
                          key: node.id,
                          sessionId: session.sessionId,
                          scope: 'outline',
                          section: node,
                          isGroupHeading,
                          isTargeted: progress?.pendingChapterId === node.id,
                          isFresh: freshIdSet.has(node.id),
                          hasPendingRevision: pendingRevs[`outline:${node.id}`]?.status === 'ready',
                          isRegenOpen: Boolean(regenTarget && regenTarget.scope === 'outline' && regenTarget.sectionId === node.id),
                          inlineRegenPanel: renderInlineRegen('outline', node),
                          allowOutlineOps: true,
                          outlineCount: outlineNodes.length,
                          onOutlineRelative: (pos) => handleOutlineRelative(idx, pos),
                          onDeleteOutline: () => handleDeleteOutline(idx),
                          onSaveSection: handleSaveSection,
                          onRegisterDirtySaver: registerDirtySaver,
                          onUploadAsset: handleUploadAsset,
                          onOpenRegenerate: toggleRegenTarget,
                          busy: Boolean(busyLabel),
                        }),
                      ),
                  isOutlineStreaming
                    ? h('div', { className: 'heluo-wb-dg-live-foot', 'data-testid': 'wb-docgen-outline-streaming' }, '✦ 大纲正在实时同步生成中...')
                    : (isOutlineDone && outlineNodes.length > 0 && !isAwaitingSend
                      ? h('div', { className: 'heluo-wb-dg-live-foot done', 'data-testid': 'wb-docgen-outline-done' }, `✓ 已同步 ${outlineNodes.length} 节大纲 · 可直接编辑或点击下方「生成文档初稿」`)
                      : null),
                ),
                h(
                  'div',
                  { className: 'heluo-wb-dg-sticky-foot', 'data-testid': 'wb-docgen-sticky-foot-outline' },
                  resumeFollowBanner,
                  h(
                    'div',
                    { style: { display: 'flex', gap: '6px' } },
                    h('input', {
                      className: 'heluo-wb-input',
                      style: { flex: 1 },
                      placeholder: '末尾追加大纲章节标题（例如：9 监管合规与风控要求）...',
                      value: newHeadingText,
                      onChange: (e) => setNewHeadingText(e.target.value),
                    }),
                    h('button', { type: 'button', className: 'heluo-wb-btn-sm', disabled: Boolean(busyLabel) || !newHeadingText.trim(), onClick: handleAppendOutline }, '+ 追加章节'),
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' } },
                    h(
                      'div',
                      { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'heluo-wb-btn-sm',
                          'data-testid': 'wb-docgen-outline-prev-btn',
                          onClick: () => setActiveStep('analyze'),
                        },
                        '← 上一步',
                      ),
                      h(
                        'label',
                        { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: 'var(--wb-text-sub)', cursor: 'pointer' } },
                        h('input', { type: 'checkbox', checked: fuseKbAssets, onChange: (e) => setFuseKbAssets(Boolean(e?.target?.checked)) }),
                        h('span', null, '融合知识库与参考资产'),
                      ),
                    ),
                    h(
                      'div',
                      { style: { position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                      footerAwaitingCue,
                      h(
                        'span',
                        { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'heluo-wb-btn-sm',
                            'data-testid': 'wb-docgen-egm-outline-btn',
                            disabled: Boolean(busyLabel) || !isOutlineDone,
                            title: isOutlineDone ? '发起金鱼独立评审大纲' : '请先等待大纲生成完成',
                            onClick: () => handleTriggerEgm('egm_outline_review'),
                          },
                          '🐟 金鱼审大纲',
                        ),
                        h(InlineHelpTip, {
                          title: '🐟 金鱼审大纲说明',
                          body: '自动导出当前大纲快照，由无前序上下文记忆的独立评审员平行检查：是否遗漏关键业务场景、异常分支、核算/合规/埋点章节及表样口径冲突；不会擅自改写你的大纲，由你确认后再采纳。',
                          placement: 'up',
                          testId: 'wb-docgen-egm-outline-help',
                        }),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'heluo-wb-btn-sm solid',
                          'data-testid': 'wb-docgen-to-draft-btn',
                          disabled: Boolean(busyLabel) || !isOutlineDone,
                          title: isOutlineDone ? '按当前审定大纲逐章生成文档初稿' : '请先在左侧发送并完成大纲生成',
                          onClick: () => handleStepTransition('draft'),
                        },
                        '生成文档初稿 →',
                      ),
                    ),
                  ),
                ),
              ),
          )
          : null,

        activeStep === 'draft'
          ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '8px' }, 'data-testid': 'wb-docgen-panel-draft' },
            !session
              ? h('div', { className: 'heluo-wb-empty' }, '尚无活跃业务需求会话，请先在「1.定义主题」发起')
              : h(
                React.Fragment,
                null,
                h(
                  'div',
                  { className: 'heluo-wb-dg-land-bar', 'data-testid': 'wb-docgen-land-bar' },
                  h(
                    'div',
                    { className: 'heluo-wb-cfg-field' },
                    h('label', { className: 'heluo-wb-cfg-label', htmlFor: 'wb-dg-land-sname' }, h('span', null, '文档名称')),
                    h('input', {
                      id: 'wb-dg-land-sname',
                      className: 'heluo-wb-input',
                      'data-testid': 'wb-docgen-land-sname',
                      value: landSname,
                      placeholder: '输入落库文档名称',
                      onChange: (e) => setLandSname(e.target.value),
                    }),
                  ),
                  h(
                    'div',
                    { className: 'heluo-wb-cfg-field' },
                    h(
                      'div',
                      { className: 'heluo-wb-cfg-label' },
                      h('span', null, `所属文件夹（${rdpLabel}）`),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'heluo-wb-btn-sm',
                          style: { height: '19px', fontSize: '10.5px', padding: '0 5px' },
                          disabled: foldersLoading,
                          onClick: () => {
                            setShowFolderPicker((v) => !v);
                            if (folders.length === 0) void loadRdpFolders();
                          },
                        },
                        showFolderPicker ? '收起' : '选择目录',
                      ),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-input',
                        style: { textAlign: 'left', cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
                        'data-testid': 'wb-docgen-folder-trigger',
                        onClick: () => {
                          setShowFolderPicker((v) => !v);
                          if (folders.length === 0) void loadRdpFolders();
                        },
                      },
                      selectedFolderObj ? (selectedFolderObj.path || selectedFolderObj.name) : (foldersLoading ? '加载目录中...' : '请选择授权文件夹'),
                    ),
                  ),
                ),
                showFolderPicker
                  ? h(
                    'div',
                    { className: 'heluo-wb-dg-folder-tree', 'data-testid': 'wb-docgen-folder-tree' },
                    folders.length === 0
                      ? h('div', { style: { fontSize: '12px', color: 'var(--wb-text-muted)', padding: '6px', textAlign: 'center' } }, foldersLoading ? '正在加载授权文件夹树...' : '暂无可用目录')
                      : folders.map((f) =>
                        h(
                          'button',
                          {
                            key: f.id,
                            type: 'button',
                            className: `heluo-wb-dg-folder-btn${selectedFolderId === f.id ? ' selected' : ''}`,
                            style: { paddingLeft: `${6 + f.depth * 14}px` },
                            disabled: !f.selectable,
                            'data-testid': `wb-docgen-folder-${f.id}`,
                            onClick: () => {
                              setSelectedFolderId(f.id);
                              setShowFolderPicker(false);
                            },
                          },
                          h('span', null, `${f.selectable ? '📁' : '🔒'} ${f.name}`),
                          h('span', { style: { fontSize: '11px', color: 'var(--wb-text-muted)' } }, f.selectable ? '可选' : '只读'),
                        ),
                      ),
                  )
                  : null,
                chapters.length > 0
                  ? h(
                    'div',
                    { className: 'heluo-wb-dg-toc', 'data-testid': 'wb-docgen-toc' },
                    chapters.map((ch) =>
                      h(
                        'button',
                        {
                          key: `toc-${ch.id}`,
                          type: 'button',
                          className: `heluo-wb-dg-toc-pill${focusedSecId === ch.id ? ' active' : ''}`,
                          onClick: () => setFocusedSecId((prev) => (prev === ch.id ? '' : ch.id)),
                        },
                        ch.heading,
                      ),
                    ),
                  )
                  : null,
                h(
                  'div',
                  { className: 'heluo-wb-dg-paper', 'data-testid': 'wb-docgen-paper' },
                  chapters.length > 0 && (progress?.completedChapters || 0) === 0
                    ? h(
                      'div',
                      { className: 'heluo-wb-banner', style: { margin: 0 }, 'data-testid': 'wb-docgen-draft-awaiting-notice' },
                      `⏳ 尚未开始生成初稿（0/${chapters.length} 章）：请在左侧对话框点击发送，各章正文与表格将逐章实时写入下方。`,
                    )
                    : null,
                  chapters
                    .map((ch, idx) => ({
                      ch,
                      isGroupHeading: idx + 1 < chapters.length
                        && (Number(chapters[idx + 1]?.level) || 1) > (Number(ch?.level) || 1),
                    }))
                    .filter(({ ch }) => !focusedSecId || ch.id === focusedSecId)
                    .map(({ ch, isGroupHeading }) =>
                      h(WysiwygSectionCard, {
                        key: ch.id,
                        sessionId: session.sessionId,
                        scope: 'chapter',
                        section: ch,
                        isGroupHeading,
                        isGenerating: ch.status === 'generating',
                        isTargeted: progress?.pendingChapterId === ch.id,
                        isFresh: freshIdSet.has(ch.id),
                        hasPendingRevision: pendingRevs[`chapter:${ch.id}`]?.status === 'ready',
                        isRegenOpen: Boolean(regenTarget && regenTarget.scope === 'chapter' && regenTarget.sectionId === ch.id),
                        inlineRegenPanel: renderInlineRegen('chapter', ch),
                        onSaveSection: handleSaveSection,
                        onRegisterDirtySaver: registerDirtySaver,
                        onUploadAsset: handleUploadAsset,
                        onOpenRegenerate: toggleRegenTarget,
                        busy: Boolean(busyLabel),
                      }),
                    ),
                  isDraftStreaming
                    ? h('div', { className: 'heluo-wb-dg-live-foot', 'data-testid': 'wb-docgen-draft-streaming' }, '✦ 文档正在逐章实时同步生成中...')
                    : (progress && progress.totalChapters > 0 && progress.completedChapters >= progress.totalChapters
                      ? h('div', { className: 'heluo-wb-dg-live-foot done', 'data-testid': 'wb-docgen-draft-done' }, `✓ 全文 ${progress.totalChapters} 章已同步完成 · 可发起金鱼终审、下载 Word 或保存至需求平台`)
                      : null),
                ),
                h(
                  'div',
                  { className: 'heluo-wb-dg-sticky-foot', 'data-testid': 'wb-docgen-sticky-foot-draft' },
                  resumeFollowBanner,
                  h(
                    'div',
                    { style: { display: 'flex', flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', alignItems: 'center', gap: '6px' } },
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-btn-sm',
                        'data-testid': 'wb-docgen-draft-prev-btn',
                        onClick: () => setActiveStep('outline'),
                      },
                      '← 上一步',
                    ),
                    h(
                      'div',
                      { style: { position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }, 'data-testid': 'wb-docgen-draft-foot-actions' },
                      footerAwaitingCue,
                      h(
                        'span',
                        { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'heluo-wb-btn-sm',
                            'data-testid': 'wb-docgen-egm-review-btn',
                            disabled: Boolean(busyLabel),
                            onClick: () => handleTriggerEgm('egm_review'),
                          },
                          '🐟 金鱼终审',
                        ),
                        h(InlineHelpTip, {
                          title: '🐟 金鱼终审说明',
                          body: '系统会毫秒级导出当前全文初稿快照，派发 3 位无上下文记忆的独立盲审员（极简范围、业务口径边界、落地合规）交叉挑刺并给出 P0/P1/P2 清单，由你勾选确认后再精准修订对应章节。',
                          placement: 'up',
                          testId: 'wb-docgen-egm-review-help',
                        }),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'heluo-wb-btn-sm',
                          'data-testid': 'wb-docgen-download-docx-btn',
                          disabled: Boolean(busyLabel),
                          onClick: handleDownloadLocalDocx,
                        },
                        session.delivery ? '下载 Word (.docx)' : '生成并下载 Word',
                      ),
                      landing?.status === 'done' && landing.result
                        ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'heluo-wb-btn-sm primary',
                            'data-testid': 'wb-docgen-view-land-result-btn',
                            onClick: () => setShowLandModal(true),
                          },
                          `✓ 已保存 v${landing.result.version || '0.1.0'}`,
                        )
                        : null,
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'heluo-wb-btn-sm solid',
                          'data-testid': 'wb-docgen-land-submit',
                          disabled: Boolean(busyLabel) || !landSname.trim(),
                          onClick: handleLandToRdp,
                        },
                        busyLabel ? '保存中...' : (landing?.status === 'done' ? '重新保存至需求平台' : '保存至需求平台'),
                      ),
                    ),
                  ),
                ),
                showLandModal
                  ? h(RdpLandingProgressModal, {
                    rdpLabel,
                    docName: landSname.trim() || session.docTitle,
                    folderName: selectedFolderObj ? (selectedFolderObj.path || selectedFolderObj.name) : '',
                    landing,
                    busyLabel,
                    errMsg,
                    onClose: () => setShowLandModal(false),
                    onRetry: handleLandToRdp,
                    onDownloadWord: handleDownloadLocalDocx,
                    onCopyDocId: (docId) => {
                      void copyTextToClipboard(docId).then((ok) => {
                        onNotice?.(ok ? `已复制 docId: ${docId}` : `docId: ${docId}`);
                      });
                    },
                    onBackToMyDocs: () => {
                      setShowLandModal(false);
                      onBack?.();
                    },
                  })
                  : null,
                landing && Array.isArray(landing.steps) && landing.steps.length > 0
                  ? h(
                    'div',
                    { className: 'heluo-wb-card', style: { gap: '5px' }, 'data-testid': 'wb-docgen-land-steps' },
                    landing.steps.map((step) => {
                      const badge = step.status === 'done'
                        ? '✓ 完成'
                        : (step.status === 'running' ? `${step.percent || 0}%` : (step.status === 'error' ? '✕ 失败' : '等待'));
                      return h(
                        'div',
                        { key: step.key, className: 'heluo-wb-dg-land-step' },
                        h('span', null, `${step.label}${step.detail ? ` · ${step.detail}` : ''}`),
                        h('span', { className: `heluo-wb-tag ${step.status === 'done' ? 'heluo-wb-tag-green' : (step.status === 'error' ? 'heluo-wb-tag-red' : 'heluo-wb-tag-blue')}` }, badge),
                      );
                    }),
                  )
                  : null,
                landing?.status === 'done' && landing.result
                  ? h(
                    'div',
                    { className: 'heluo-wb-banner', style: { flexDirection: 'column', alignItems: 'stretch', gap: '6px' }, 'data-testid': 'wb-docgen-land-result' },
                    h('div', { style: { fontWeight: 700 } }, `已成功保存至需求平台并发布 v${landing.result.version || '0.1.0'}`),
                    h('div', { style: { fontSize: '11.5px', color: 'var(--wb-text-sub)' } }, `docId: ${landing.result.docId} · reqDocId: ${landing.result.reqDocId}`),
                    h(
                      'div',
                      { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
                      landing.result.editorUrl
                        ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'heluo-wb-btn-sm solid',
                            'data-testid': 'wb-docgen-open-editor-btn',
                            onClick: () => openExternalUrl(landing.result.editorUrl),
                          },
                          landing.result.editorLinkMode === 'rid' ? `打开 ${rdpLabel} 在线编辑 ↗` : `打开 ${rdpLabel} 文档查看 ↗`,
                        )
                        : null,
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'heluo-wb-btn-sm',
                          'data-testid': 'wb-docgen-copy-docid-btn',
                          onClick: () => {
                            void copyTextToClipboard(landing.result.docId).then((ok) => {
                              onNotice?.(ok ? `已复制 docId: ${landing.result.docId}` : `docId: ${landing.result.docId}`);
                            });
                          },
                        },
                        '复制 docId',
                      ),
                    ),
                  )
                  : null,
              ),
          )
          : null,
      );
    }

    // §6.2 Project Domain (Phase 2 Reserved)
    // 二期「项目」域视图组件与专属弹窗占位：请仅在此区块编写并在 §6.7 注册 project。

    // §6.3 Dev Domain
    const DEV_ROLE_OPTIONS = Object.freeze([
      Object.freeze({ key: 'assignedToMe', label: '我经办的' }),
      Object.freeze({ key: 'managedByMe', label: '我负责的' }),
      Object.freeze({ key: 'acceptanceByMe', label: '我验收的' }),
      Object.freeze({ key: 'createdByMe', label: '我创建的' }),
    ]);
    const DEV_AUTO_EXPAND_LIMIT = 3;

    function DevStoryGlyph() {
      return h(
        'span',
        { className: 'heluo-wb-dev-badge-icon story', 'aria-hidden': 'true' },
        h(
          'svg',
          { width: 10, height: 10, viewBox: '0 0 16 16', fill: 'none' },
          h('path', {
            d: 'M4 2.5h8a1 1 0 0 1 1 1v10.2l-5-2.7-5 2.7V3.5a1 1 0 0 1 1-1Z',
            stroke: 'currentColor',
            strokeWidth: 1.6,
            strokeLinejoin: 'round',
          }),
        ),
      );
    }

    function DevChangeGlyph() {
      return h(
        'span',
        { className: 'heluo-wb-dev-badge-icon change', 'aria-hidden': 'true' },
        h(
          'svg',
          { width: 10, height: 10, viewBox: '0 0 16 16', fill: 'none' },
          h('path', {
            d: 'M3 5h10M10.5 2.5 13 5l-2.5 2.5M13 11H3m2.5-2.5L3 11l2.5 2.5',
            stroke: 'currentColor',
            strokeWidth: 1.6,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
          }),
        ),
      );
    }

    function renderDevopsChangePromptText(template, code, placeholder = '{code}') {
      const token = typeof placeholder === 'string' && placeholder ? placeholder : '{code}';
      return String(template ?? '').split(token).join(String(code ?? '').trim());
    }

    function DevChangeDetailModal({
      change,
      story,
      brandLabels = DEFAULT_BRAND_LABELS,
      startingChangeId = '',
      onStartChangeDev,
      onClose,
    }) {
      const dopLabel = brandLabels?.dopPlatformName || 'DOP';
      const [detailLoading, setDetailLoading] = useState(true);
      const [detailError, setDetailError] = useState('');
      const [detail, setDetail] = useState(null);
      const [reloadSeq, setReloadSeq] = useState(0);
      const [storyAcExpanded, setStoryAcExpanded] = useState(false);
      const dialogRef = useRef(null);

      const isStarting = Boolean(startingChangeId && startingChangeId === (change?.id || change?.code));
      useDialogA11y({ open: true, onClose, busy: isStarting, containerRef: dialogRef });

      useEffect(() => {
        const changeId = String(change?.id ?? '').trim();
        if (!changeId) {
          setDetailLoading(false);
          setDetailError('缺少系统变更标识，无法读取验收标准');
          return undefined;
        }
        const ac = new AbortController();
        setDetailLoading(true);
        setDetailError('');
        workbenchApi.getDevChangeDetail(
          changeId,
          story?.id ? { storyId: story.id } : null,
          { signal: ac.signal },
        )
          .then((res) => {
            if (!ac.signal.aborted) {
              setDetail(res);
            }
          })
          .catch((err) => {
            if (!ac.signal.aborted && err?.name !== 'AbortError') {
              setDetailError(err?.message || '验收标准读取失败');
            }
          })
          .finally(() => {
            if (!ac.signal.aborted) {
              setDetailLoading(false);
            }
          });
        return () => ac.abort();
      }, [change?.id, story?.id, reloadSeq]);

      const resolvedChange = detail?.change ?? change;
      const acceptanceSections = Array.isArray(detail?.acceptance?.sections) ? detail.acceptance.sections : [];
      const subSystems = Array.isArray(resolvedChange?.subSystems) ? resolvedChange.subSystems : [];
      const portalUrl = resolvedChange?.portalUrl || change?.portalUrl || '';
      const storyCtx = detail?.storyContext ?? null;
      const storyAcText = String(storyCtx?.storyAc ?? '').trim();

      return h(
        'div',
        {
          className: 'heluo-wb-modal-backdrop',
          'data-testid': 'wb-dev-ac-modal-backdrop',
          onMouseDown: createBackdropMouseDown(onClose, isStarting),
        },
        h(
          'div',
          {
            ref: dialogRef,
            className: 'heluo-wb-modal',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': `${resolvedChange?.code || '系统变更'} 验收标准`,
            'data-testid': 'wb-dev-ac-modal',
            tabIndex: -1,
            onClick: (e) => e.stopPropagation(),
          },
          h(
            'div',
            { className: 'heluo-wb-modal-head' },
            h(
              'span',
              { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
              h(DevChangeGlyph, null),
              portalUrl
                ? h(
                  'a',
                  {
                    href: sanitizePortalHref(portalUrl) || '#',
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'heluo-wb-link',
                    style: { fontFamily: 'var(--wb-mono)', fontSize: '13.5px' },
                    title: `在 ${dopLabel} 中打开系统变更详情`,
                    onClick: (e) => {
                      e.preventDefault();
                      openExternalUrl(portalUrl);
                    },
                  },
                  resolvedChange?.code || '--',
                  ' ↗',
                )
                : h('span', { style: { fontFamily: 'var(--wb-mono)', color: 'var(--wb-blue)', fontSize: '13.5px' } }, resolvedChange?.code || '--'),
              h('span', null, '验收标准'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-modal-close',
                'data-testid': 'wb-dev-ac-close-x',
                'aria-label': '关闭验收标准弹窗',
                onClick: onClose,
              },
              '×',
            ),
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-body' },
            h(
              'div',
              { className: 'heluo-wb-item-title', style: { fontSize: '13.5px' } },
              resolvedChange?.summary || '未命名系统变更',
            ),
            h(
              'div',
              { className: 'heluo-wb-item-meta' },
              resolvedChange?.state?.name
                ? h('span', { className: `heluo-wb-tag ${stateTagClass(resolvedChange.state.name)}` }, resolvedChange.state.name)
                : null,
              resolvedChange?.mode?.name
                ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-amber' }, resolvedChange.mode.name)
                : null,
              resolvedChange?.assignee?.name
                ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, `经办: ${resolvedChange.assignee.name}`)
                : null,
              resolvedChange?.manager?.name
                ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-purple' }, `负责: ${resolvedChange.manager.name}`)
                : null,
              subSystems.map((sub, idx) =>
                h(
                  'span',
                  { key: sub.id || `${sub.name}-${idx}`, className: 'heluo-wb-tag heluo-wb-tag-gray' },
                  sub.description ? `${sub.name}（${sub.description}）` : sub.name,
                ),
              ),
            ),
            detailLoading
              ? h(LoadingBar, { text: '正在加载系统变更 AC...', compact: true, testId: 'wb-dev-ac-loading' })
              : null,
            detailError
              ? h(
                'div',
                { className: 'heluo-wb-dev-child-msg err', 'data-testid': 'wb-dev-ac-error' },
                h('span', null, detailError),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm',
                    onClick: () => setReloadSeq((n) => n + 1),
                  },
                  '重试',
                ),
              )
              : null,
            !detailLoading && !detailError
              ? h(
                React.Fragment,
                null,
                acceptanceSections.length > 0
                  ? acceptanceSections.map((sec) =>
                    h(
                      'div',
                      { key: sec.key, className: 'heluo-wb-dev-ac-sec', 'data-testid': `wb-dev-ac-sec-${sec.key}` },
                      h('div', { className: 'heluo-wb-dev-ac-label' }, sec.label),
                      h('div', { className: 'heluo-wb-dev-ac-box' }, sec.text),
                    ),
                  )
                  : h(
                    'div',
                    { className: 'heluo-wb-dev-ac-empty', 'data-testid': 'wb-dev-ac-empty' },
                    '当前系统变更暂未维护 AC。',
                  ),
                storyAcText
                  ? h(
                    'div',
                    { className: 'heluo-wb-dev-ac-sec', 'data-testid': 'wb-dev-ac-story-sec' },
                    h(
                      'div',
                      { className: 'heluo-wb-dev-ac-label', style: { justifyContent: 'space-between' } },
                      h(
                        'span',
                        { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                        '所属故事 AC',
                        storyCtx?.code
                          ? (storyCtx.portalUrl
                            ? h(
                              'a',
                              {
                                href: sanitizePortalHref(storyCtx.portalUrl) || '#',
                                target: '_blank',
                                rel: 'noopener noreferrer',
                                className: 'heluo-wb-link',
                                style: { fontFamily: 'var(--wb-mono)', fontSize: '11.5px', fontWeight: 600 },
                                onClick: (e) => {
                                  e.preventDefault();
                                  openExternalUrl(storyCtx.portalUrl);
                                },
                              },
                              storyCtx.code,
                              ' ↗',
                            )
                            : h('span', { style: { fontFamily: 'var(--wb-mono)', fontSize: '11.5px', color: 'var(--wb-text-muted)' } }, storyCtx.code))
                          : null,
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'heluo-wb-dev-toggle',
                          'aria-expanded': storyAcExpanded,
                          'data-testid': 'wb-dev-ac-story-toggle',
                          onClick: () => setStoryAcExpanded((v) => !v),
                        },
                        storyAcExpanded ? '收起 ▴' : '展开对照 ▾',
                      ),
                    ),
                    storyAcExpanded
                      ? h('div', { className: 'heluo-wb-dev-ac-box', 'data-testid': 'wb-dev-ac-story-box' }, storyAcText)
                      : null,
                  )
                  : null,
              )
              : null,
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-foot', style: { justifyContent: 'flex-start' } },
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-btn-sm solid',
                'data-testid': 'wb-dev-ac-start-btn',
                disabled: Boolean(startingChangeId),
                onClick: async () => {
                  await onStartChangeDev?.(change);
                  onClose?.();
                },
              },
              isStarting ? '插入中...' : '开始开发',
            ),
          ),
        ),
      );
    }

    function DevDomain({
      onStartChangeDev,
      startingChangeId = '',
      refreshToken = 0,
      onLoadingChange = null,
      brandLabels = DEFAULT_BRAND_LABELS,
    }) {
      const dopLabel = brandLabels?.dopPlatformName || 'DOP';
      const [activeRole, setActiveRole] = useState('assignedToMe');
      const [roleCounts, setRoleCounts] = useState({
        assignedToMe: null,
        managedByMe: null,
        acceptanceByMe: null,
        createdByMe: null,
      });
      const [stories, setStories] = useState([]);
      const [loadingStories, setLoadingStories] = useState(true);
      const [storiesError, setStoriesError] = useState('');
      const [searchText, setSearchText] = useState('');

      // 每个故事独立展开态与变更懒加载状态（不互斥，支持同时展开多个故事）
      const [expandedMap, setExpandedMap] = useState({});
      const [changesByStory, setChangesByStory] = useState({});
      const [acModalTarget, setAcModalTarget] = useState(null);

      const storiesSeqRef = useRef(0);
      const storiesAbortRef = useRef(null);
      const changesAbortMapRef = useRef(new Map());
      const changesByStoryRef = useRef(changesByStory);
      changesByStoryRef.current = changesByStory;
      const prevRefreshTokenRef = useRef(refreshToken);
      const onLoadingChangeRef = useRef(onLoadingChange);
      onLoadingChangeRef.current = onLoadingChange;

      const loadStoryChanges = useCallback(async (storyId, { force = false } = {}) => {
        const cleanId = String(storyId ?? '').trim();
        if (!cleanId) return;
        const current = changesByStoryRef.current[cleanId];
        if (!force && (current?.status === 'loading' || current?.status === 'loaded')) {
          return;
        }
        const prevAc = changesAbortMapRef.current.get(cleanId);
        if (prevAc) prevAc.abort();
        const ac = new AbortController();
        changesAbortMapRef.current.set(cleanId, ac);

        setChangesByStory((prev) => ({
          ...prev,
          [cleanId]: {
            status: 'loading',
            items: Array.isArray(prev[cleanId]?.items) ? prev[cleanId].items : [],
            error: '',
          },
        }));

        try {
          const res = await workbenchApi.getDevStoryChanges(cleanId, { signal: ac.signal });
          if (changesAbortMapRef.current.get(cleanId) !== ac) return;
          const items = Array.isArray(res?.items) ? res.items : [];
          setChangesByStory((prev) => ({
            ...prev,
            [cleanId]: { status: 'loaded', items, error: '' },
          }));
        } catch (err) {
          if (err?.name === 'AbortError' || changesAbortMapRef.current.get(cleanId) !== ac) return;
          setChangesByStory((prev) => ({
            ...prev,
            [cleanId]: {
              status: 'error',
              items: [],
              error: err?.message || '变更清单读取失败',
            },
          }));
        }
      }, []);

      const loadStories = useCallback(async (role, { includeRoleCounts = true, clearChanges = false } = {}) => {
        const mySeq = ++storiesSeqRef.current;
        if (storiesAbortRef.current) storiesAbortRef.current.abort();
        const ac = new AbortController();
        storiesAbortRef.current = ac;

        if (clearChanges) {
          for (const childAc of changesAbortMapRef.current.values()) {
            childAc.abort();
          }
          changesAbortMapRef.current.clear();
          setChangesByStory({});
        }

        setLoadingStories(true);
        setStoriesError('');
        try {
          const res = await workbenchApi.getDevStories(
            { role, includeRoleCounts: includeRoleCounts ? '1' : '0' },
            { signal: ac.signal },
          );
          if (mySeq !== storiesSeqRef.current) return;
          const list = Array.isArray(res?.stories?.items) ? res.stories.items : [];
          setStories(list);
          if (res?.roleCounts && typeof res.roleCounts === 'object') {
            setRoleCounts((prev) => ({
              assignedToMe: res.roleCounts.assignedToMe ?? prev.assignedToMe,
              managedByMe: res.roleCounts.managedByMe ?? prev.managedByMe,
              acceptanceByMe: res.roleCounts.acceptanceByMe ?? prev.acceptanceByMe,
              createdByMe: res.roleCounts.createdByMe ?? prev.createdByMe,
            }));
          }

          // 自动展开前 DEV_AUTO_EXPAND_LIMIT 条故事以便首屏直接呈现父子层级卡片，用户可随时单独或批量折叠
          const autoIds = list.slice(0, DEV_AUTO_EXPAND_LIMIT).map((st) => st.id).filter(Boolean);
          const nextExpanded = {};
          for (const sid of autoIds) nextExpanded[sid] = true;
          setExpandedMap(nextExpanded);
          for (const sid of autoIds) {
            void loadStoryChanges(sid, { force: clearChanges });
          }
        } catch (err) {
          if (err?.name !== 'AbortError' && mySeq === storiesSeqRef.current) {
            setStoriesError(err?.message || '研发故事列表加载失败');
          }
        } finally {
          if (mySeq === storiesSeqRef.current) {
            setLoadingStories(false);
          }
        }
      }, [loadStoryChanges]);

      const loadStoriesRef = useRef(loadStories);
      loadStoriesRef.current = loadStories;

      useEffect(() => {
        const isForceRefresh = prevRefreshTokenRef.current !== refreshToken;
        prevRefreshTokenRef.current = refreshToken;
        void loadStoriesRef.current(activeRole, {
          includeRoleCounts: true,
          clearChanges: isForceRefresh,
        });
      }, [activeRole, refreshToken]);

      const anyChangesLoading = useMemo(
        () => Object.values(changesByStory).some((st) => st?.status === 'loading'),
        [changesByStory],
      );

      useEffect(() => {
        onLoadingChangeRef.current?.(Boolean(loadingStories || anyChangesLoading));
      }, [loadingStories, anyChangesLoading]);

      useEffect(() => () => {
        onLoadingChangeRef.current?.(false);
        if (storiesAbortRef.current) storiesAbortRef.current.abort();
        for (const childAc of changesAbortMapRef.current.values()) {
          childAc.abort();
        }
        changesAbortMapRef.current.clear();
      }, []);

      const toggleStory = (storyId) => {
        const cleanId = String(storyId ?? '').trim();
        if (!cleanId) return;
        const willOpen = !expandedMap[cleanId];
        setExpandedMap((prev) => ({ ...prev, [cleanId]: willOpen }));
        if (willOpen) {
          void loadStoryChanges(cleanId);
        }
      };

      const allExpanded = stories.length > 0 && stories.every((st) => Boolean(expandedMap[st.id]));

      const handleToggleAll = () => {
        if (allExpanded) {
          setExpandedMap({});
          return;
        }
        const next = {};
        for (const st of stories) {
          if (!st.id) continue;
          next[st.id] = true;
          void loadStoryChanges(st.id);
        }
        setExpandedMap(next);
      };

      const trimmedKw = searchText.trim().toLowerCase();
      const filteredEntries = useMemo(() => {
        if (!trimmedKw) {
          return stories.map((story) => ({ story, matchedChanges: null }));
        }
        const out = [];
        for (const story of stories) {
          const storyHay = `${story.code} ${story.summary} ${story.state?.name ?? ''} ${story.type?.name ?? ''}`.toLowerCase();
          const childState = changesByStory[story.id];
          const childItems = Array.isArray(childState?.items) ? childState.items : [];
          if (storyHay.includes(trimmedKw)) {
            out.push({ story, matchedChanges: null });
            continue;
          }
          const matched = childItems.filter((chg) =>
            `${chg.code} ${chg.summary} ${chg.state?.name ?? ''} ${chg.assignee?.name ?? ''}`
              .toLowerCase()
              .includes(trimmedKw),
          );
          if (matched.length > 0) {
            out.push({ story, matchedChanges: matched });
          }
        }
        return out;
      }, [stories, changesByStory, trimmedKw]);

      return h(
        'div',
        { className: 'heluo-wb-dev-wrap', 'data-testid': 'wb-dev-domain' },
        h(
          'div',
          { className: 'heluo-wb-dev-toolbar' },
          h(
            'div',
            { className: 'heluo-wb-dev-roles', role: 'tablist', 'aria-label': '研发故事角色筛选' },
            DEV_ROLE_OPTIONS.map((opt) => {
              const cnt = roleCounts[opt.key];
              const isActive = activeRole === opt.key;
              return h(
                'button',
                {
                  key: opt.key,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': isActive,
                  'data-testid': `wb-dev-role-${opt.key}`,
                  className: `heluo-wb-dev-role-btn${isActive ? ' active' : ''}`,
                  onClick: () => setActiveRole(opt.key),
                },
                opt.label,
                cnt !== null && cnt !== undefined
                  ? h('span', { className: 'heluo-wb-dev-role-cnt' }, `(${cnt})`)
                  : null,
              );
            }),
          ),
          h(
            'div',
            { className: 'heluo-wb-dev-search-row' },
            h('input', {
              type: 'search',
              className: 'heluo-wb-input',
              'data-testid': 'wb-dev-search-input',
              placeholder: '筛选编号、概要或经办人...',
              value: searchText,
              onChange: (e) => setSearchText(e.target.value),
            }),
            stories.length > 0
              ? h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm',
                  'data-testid': 'wb-dev-toggle-all',
                  onClick: handleToggleAll,
                },
                allExpanded ? '全部收起' : '全部展开',
              )
              : null,
          ),
        ),
        storiesError
          ? h(
            'div',
            { className: 'heluo-wb-dev-child-msg err', 'data-testid': 'wb-dev-stories-error' },
            h('span', null, storiesError),
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-btn-sm',
                onClick: () => loadStories(activeRole, { includeRoleCounts: true }),
              },
              '重试',
            ),
          )
          : null,
        loadingStories
          ? h(LoadingBar, { text: '正在加载研发工作项...', compact: true, testId: 'wb-dev-loading' })
          : null,
        loadingStories && stories.length === 0
          ? null
          : (filteredEntries.length === 0
            ? h(
              'div',
              { className: 'heluo-wb-empty', 'data-testid': 'wb-dev-empty' },
              trimmedKw ? '未找到匹配的用户故事或系统变更' : '当前角色暂无研发用户故事',
            )
            : h(
              'div',
              { className: `heluo-wb-dev-list${loadingStories ? ' heluo-wb-dimmed' : ''}`, 'data-testid': 'wb-dev-story-list' },
              filteredEntries.map(({ story, matchedChanges }) => {
                const isAssist = story.type?.id === 'assistance_story';
                const roleTagLabel = story.type?.name
                  ? (story.type.name === '主办故事' ? '主办' : (story.type.name === '辅办故事' ? '辅办' : story.type.name))
                  : (isAssist ? '辅办' : '主办');
                const progressText = String(story.progressState?.name ?? '').trim();
                const isProgressAbnormal = Boolean(progressText && progressText !== '正常');
                const isDelayed = Boolean(story.scheduleDelay || story.releaseDelay || isProgressAbnormal);
                const stateLabel = story.state?.name || progressText || '--';
                const isExpanded = Boolean(expandedMap[story.id]) || Boolean(matchedChanges);
                const childState = changesByStory[story.id];
                const rawItems = Array.isArray(childState?.items) ? childState.items : [];
                const displayItems = matchedChanges ?? rawItems;
                const toggleLabel = childState?.status === 'loaded'
                  ? `变更(${rawItems.length}) ${isExpanded ? '▴' : '▾'}`
                  : (isExpanded ? '收起 ▴' : '展开变更 ▾');

                return h(
                  'div',
                  { key: story.id || story.code, className: 'heluo-wb-dev-group', 'data-testid': `wb-dev-story-${story.code || story.id}` },
                  h(
                    'div',
                    { className: 'heluo-wb-dev-story' },
                    h(
                      'div',
                      { className: 'heluo-wb-dev-story-main' },
                      h(DevStoryGlyph, null),
                      story.portalUrl
                        ? h(
                          'a',
                          {
                            href: sanitizePortalHref(story.portalUrl) || '#',
                            target: '_blank',
                            rel: 'noopener noreferrer',
                            className: 'heluo-wb-link heluo-wb-item-code',
                            'data-testid': 'wb-dev-story-link',
                            title: `在 ${dopLabel} 中打开故事详情`,
                            onClick: (e) => {
                              e.preventDefault();
                              openExternalUrl(story.portalUrl);
                            },
                          },
                          story.code || story.id,
                          ' ↗',
                        )
                        : h('span', { className: 'heluo-wb-item-code' }, story.code || story.id),
                      h(
                        'span',
                        { className: 'heluo-wb-dev-story-title', title: story.summary || '' },
                        story.summary || '未命名故事',
                      ),
                    ),
                    h(
                      'div',
                      { className: 'heluo-wb-dev-story-right' },
                      h(
                        'span',
                        { className: `heluo-wb-tag ${isAssist ? 'heluo-wb-tag-purple' : 'heluo-wb-tag-green'}` },
                        roleTagLabel,
                      ),
                      h(
                        'span',
                        { className: `heluo-wb-tag ${isDelayed ? 'heluo-wb-tag-red' : stateTagClass(stateLabel)}` },
                        isProgressAbnormal ? progressText : stateLabel,
                      ),
                      isDelayed && !isProgressAbnormal
                        ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-red' }, story.releaseDelay ? '发布延期' : '延期')
                        : null,
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'heluo-wb-dev-toggle',
                          'aria-expanded': isExpanded,
                          'data-testid': `wb-dev-expand-${story.code || story.id}`,
                          onClick: () => toggleStory(story.id),
                        },
                        toggleLabel,
                      ),
                    ),
                  ),
                  isExpanded
                    ? h(
                      'div',
                      { className: 'heluo-wb-dev-children', 'data-testid': `wb-dev-children-${story.code || story.id}` },
                      childState?.status === 'loading'
                        ? h(LoadingBar, { text: '正在加载关联系统变更...', compact: true, testId: 'wb-dev-changes-loading' })
                        : null,
                      childState?.status === 'loading' && rawItems.length === 0
                        ? null
                        : (childState?.status === 'error'
                          ? h(
                            'div',
                            { className: 'heluo-wb-dev-child-msg err', 'data-testid': 'wb-dev-changes-error' },
                            h('span', null, childState.error || '变更清单读取失败'),
                            h(
                              'button',
                              {
                                type: 'button',
                                className: 'heluo-wb-btn-sm',
                                onClick: () => loadStoryChanges(story.id, { force: true }),
                              },
                              '重试',
                            ),
                          )
                          : (displayItems.length === 0
                            ? h('div', { className: 'heluo-wb-dev-child-msg', 'data-testid': 'wb-dev-changes-empty' }, '该故事下暂无系统变更')
                            : displayItems.map((chg) => {
                              const isStarting = startingChangeId === (chg.id || chg.code);
                              const chgStateName = chg.state?.name || '--';
                              const chgDelayed = Boolean(chg.scheduleDelay || chg.releaseDelay);
                              return h(
                                'div',
                                {
                                  key: chg.id || chg.code,
                                  className: 'heluo-wb-dev-change',
                                  'data-testid': `wb-dev-change-${chg.code || chg.id}`,
                                },
                                h(
                                  'div',
                                  { className: 'heluo-wb-item-top' },
                                  h(
                                    'div',
                                    { className: 'heluo-wb-dev-change-code-wrap' },
                                    h(DevChangeGlyph, null),
                                    chg.portalUrl
                                      ? h(
                                        'a',
                                        {
                                          href: sanitizePortalHref(chg.portalUrl) || '#',
                                          target: '_blank',
                                          rel: 'noopener noreferrer',
                                          className: 'heluo-wb-link heluo-wb-item-code',
                                          'data-testid': 'wb-dev-change-link',
                                          title: `在 ${dopLabel} 中打开系统变更详情`,
                                          onClick: (e) => {
                                            e.preventDefault();
                                            openExternalUrl(chg.portalUrl);
                                          },
                                        },
                                        chg.code || chg.id,
                                        ' ↗',
                                      )
                                      : h('span', { className: 'heluo-wb-item-code' }, chg.code || chg.id),
                                  ),
                                  h(
                                    'span',
                                    { className: `heluo-wb-tag ${chgDelayed ? 'heluo-wb-tag-red' : stateTagClass(chgStateName)}` },
                                    chgStateName,
                                  ),
                                ),
                                h('div', { className: 'heluo-wb-item-title' }, chg.summary || '未命名系统变更'),
                                (chg.mode?.name || chg.assignee?.name || chg.planOnlineDate)
                                  ? h(
                                    'div',
                                    { className: 'heluo-wb-item-meta', 'data-testid': 'wb-dev-change-meta' },
                                    chg.mode?.name
                                      ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-amber' }, chg.mode.name)
                                      : null,
                                    chg.assignee?.name
                                      ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, `经办: ${chg.assignee.name}`)
                                      : null,
                                    chg.planOnlineDate
                                      ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, `计划上线: ${String(chg.planOnlineDate).slice(0, 10)}`)
                                      : null,
                                  )
                                  : null,
                                h(
                                  'div',
                                  { className: 'heluo-wb-item-actions', 'data-testid': 'wb-dev-change-actions' },
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'heluo-wb-btn-sm primary',
                                      'data-testid': 'wb-dev-start-btn',
                                      disabled: Boolean(startingChangeId),
                                      onClick: () => onStartChangeDev?.(chg),
                                    },
                                    isStarting ? '插入中...' : '开始开发',
                                  ),
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'heluo-wb-btn-sm',
                                      'data-testid': 'wb-dev-ac-btn',
                                      onClick: () => setAcModalTarget({ change: chg, story }),
                                    },
                                    '验收标准',
                                  ),
                                ),
                              );
                            }))),
                    )
                    : null,
                );
              }),
            )),
        acModalTarget
          ? h(DevChangeDetailModal, {
            change: acModalTarget.change,
            story: acModalTarget.story,
            brandLabels,
            startingChangeId,
            onStartChangeDev,
            onClose: () => setAcModalTarget(null),
          })
          : null,
      );
    }

    // §6.4 Testing Domain (Phase 2 Reserved)
    // 二期「测试」域视图组件与专属弹窗占位：请仅在此区块编写并在 §6.7 注册 test。

    // §6.5 Delivery (CICD) Domain (Phase 2 Reserved)
    // 二期「交付（CICD）」域视图组件与专属弹窗占位：请仅在此区块编写并在 §6.7 注册 delivery。

    // §6.6 Insight Domain (Phase 2 Reserved)
    // 二期「洞察」域视图组件与专属弹窗占位：请仅在此区块编写并在 §6.7 注册 insight。

    // §6.7 Domain View Registry
    function renderPhase2Placeholder(t, domainMeta) {
      return h(
        'div',
        { className: 'heluo-wb-card', 'data-testid': 'wb-phase2-placeholder', 'data-domain-key': domainMeta?.key || '' },
        domainMeta?.label
          ? h(
            'div',
            { className: 'heluo-wb-card-hdr' },
            h('span', { className: 'heluo-wb-card-title' }, domainMeta.label),
            h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, '规划建设中'),
          )
          : null,
        h('div', { style: { fontSize: '12.5px', color: 'var(--wb-text-muted)', lineHeight: 1.55 } }, t('status.phase2Notice')),
      );
    }

    const STORY_SPLIT_STEPS = Object.freeze([
      { key: 'context', num: 1, label: '1.选范围' },
      { key: 'skeleton', num: 2, label: '2.定摘要' },
      { key: 'ac_detail', num: 3, label: '3.细化AC' },
      { key: 'schedule_commit', num: 4, label: '4.排期落库' },
    ]);

    function escapeRichAttr(s) {
      return String(s ?? '')
        .replace(/&/gu, '&amp;')
        .replace(/</gu, '&lt;')
        .replace(/>/gu, '&gt;')
        .replace(/"/gu, '&quot;');
    }

    /**
     * 按图片自身尺寸比例计算目标显示像素宽（30% / 50% / 100%）：
     * - 小图（naturalWidth <= containerWidth）：严格以图片原始像素宽为 100%，绝不强行拉伸铺满画布；
     * - 超宽截图（naturalWidth > containerWidth）：以当前画布可见最大宽为 100% 基准，确保点 50% / 30% 立竿见影缩小。
     */
    function computeImageScaleWidthPx(naturalWidth, containerWidth, scaleLabel) {
      const ratioMap = { '30%': 0.3, '50%': 0.5, '100%': 1 };
      const ratio = ratioMap[String(scaleLabel || '').trim()];
      if (!ratio) return 0;
      const natW = Math.max(0, Number(naturalWidth) || 0);
      const boxW = Math.max(0, Number(containerWidth) || 0);
      const baseW = natW > 0
        ? (boxW > 0 ? Math.min(natW, boxW) : natW)
        : boxW;
      if (baseW <= 0) return 0;
      return Math.max(24, Math.round(baseW * ratio));
    }

    function docgenBlocksToRichHtml(blocks = [], assetUrls = {}) {
      const list = Array.isArray(blocks) ? blocks : [];
      const parts = [];
      for (const blk of list) {
        if (!blk || typeof blk !== 'object') continue;
        if (blk.type === 'paragraph') {
          const raw = String(blk.text ?? '').replace(/\r\n/gu, '\n');
          if (!raw.trim()) continue;
          const lines = raw.split('\n');
          for (const line of lines) {
            if (!line.trim()) continue;
            // 保留中文全角缩进 \u3000，做到所见即所得，用户可直接在画布按 Backspace/Tab 增删缩进
            const cleanLine = line.replace(/^[ \t]+/u, '').replace(/[ \t\u3000]+$/u, '');
            if (!cleanLine) continue;
            const inlineHtml = escapeRichAttr(cleanLine).replace(/\*\*([^*\n]+)\*\*/gu, '<strong>$1</strong>');
            parts.push(`<p>${inlineHtml}</p>`);
          }
        } else if (blk.type === 'table') {
          const headers = Array.isArray(blk.headers) ? blk.headers : [];
          const rows = Array.isArray(blk.rows) ? blk.rows : [];
          const capAttr = blk.caption ? ` data-tbl-caption="${escapeRichAttr(blk.caption)}"` : '';
          let tHtml = `<table${capAttr}>`;
          if (headers.length > 0) {
            tHtml += `<thead><tr>${headers.map((c) => `<th>${escapeRichAttr(c)}</th>`).join('')}</tr></thead>`;
          }
          tHtml += '<tbody>';
          const effectiveRows = rows.length > 0 ? rows : [Array(Math.max(1, headers.length || 3)).fill('')];
          for (const row of effectiveRows) {
            const cells = Array.isArray(row) ? row : [];
            tHtml += `<tr>${cells.map((c) => `<td>${escapeRichAttr(c)}</td>`).join('')}</tr>`;
          }
          tHtml += '</tbody></table>';
          parts.push(tHtml);
        } else if (blk.type === 'image' && blk.assetId) {
          const src = assetUrls[blk.assetId] || `ac-img://${blk.assetId}`;
          const displayW = Math.round(Number(blk.displayWidthPx) || 0);
          const wStyle = displayW >= 24
            ? ` style="width:${displayW}px;"`
            : (blk.widthPct ? ` style="width:${escapeRichAttr(blk.widthPct)};"` : '');
          const scaleAttr = blk.widthScale ? ` data-img-scale="${escapeRichAttr(blk.widthScale)}"` : '';
          const altText = (blk.caption && !/^image\.(?:png|jpe?g|gif|webp)$/iu.test(String(blk.caption).trim()))
            ? blk.caption
            : '文档配图';
          parts.push(`<p><img data-img-id="${escapeRichAttr(blk.assetId)}"${scaleAttr} src="${escapeRichAttr(src)}" alt="${escapeRichAttr(altText)}"${wStyle} /></p>`);
        }
      }
      return parts.join('');
    }

    function richDomToDocgenBlocks(rootEl, existingImages = []) {
      const imgMetaById = new Map((Array.isArray(existingImages) ? existingImages : []).map((im) => [String(im.assetId || im.id || ''), im]));
      const out = [];
      let pendingParaLines = [];

      const cleanPreserveIndent = (s) => {
        const str = String(s ?? '').replace(/\u00a0/gu, ' ');
        if (!str.trim()) return '';
        return str.replace(/^[ \t]+/u, '').replace(/[ \t\u3000]+$/u, '');
      };

      const flushPara = () => {
        const text = pendingParaLines.map(cleanPreserveIndent).filter(Boolean).join('\n');
        pendingParaLines = [];
        if (text) {
          out.push({ uid: nextBlockUid('p'), type: 'paragraph', text });
        }
      };

      const pushImageFromEl = (imgEl) => {
        flushPara();
        const id = imgEl.getAttribute?.('data-img-id') || '';
        const meta = imgMetaById.get(id) || {};
        const rawW = String(imgEl.style?.width || '').trim();
        const pxMatch = /^(\d+(?:\.\d+)?)px$/u.exec(rawW);
        const displayWidthPx = pxMatch ? Math.round(Number(pxMatch[1])) : 0;
        const widthPct = /^(?:100|[1-9]\d?)%$/u.test(rawW) ? rawW : '';
        const rawScale = String(imgEl.getAttribute?.('data-img-scale') || '').trim();
        const widthScale = /^(?:30|50|100)%$/u.test(rawScale) ? rawScale : '';
        if (!id) return;
        const rawAlt = String(imgEl.getAttribute?.('alt') || '').trim();
        const cleanCaption = rawAlt && rawAlt !== '文档配图' && !/^image\.(?:png|jpe?g|gif|webp)$/iu.test(rawAlt)
          ? rawAlt
          : (meta.caption || '');
        out.push({
          uid: nextBlockUid('i'),
          type: 'image',
          assetId: id,
          caption: cleanCaption,
          fileName: meta.fileName || `${id}.png`,
          mimeType: meta.mimeType || 'image/png',
          widthPx: Number(meta.widthPx) || Number(imgEl.naturalWidth) || 0,
          heightPx: Number(meta.heightPx) || Number(imgEl.naturalHeight) || 0,
          ...(displayWidthPx >= 24 ? { displayWidthPx } : {}),
          ...(widthScale ? { widthScale } : {}),
          ...(widthPct ? { widthPct } : {}),
        });
      };

      const pushTableFromEl = (tblEl) => {
        flushPara();
        const caption = tblEl.getAttribute?.('data-tbl-caption') || '';
        const headers = [];
        const rows = [];
        const allRows = typeof tblEl.querySelectorAll === 'function' ? Array.from(tblEl.querySelectorAll('tr')) : [];
        for (let ri = 0; ri < allRows.length; ri += 1) {
          const tr = allRows[ri];
          const ths = typeof tr.querySelectorAll === 'function' ? Array.from(tr.querySelectorAll('th')) : [];
          const tds = typeof tr.querySelectorAll === 'function' ? Array.from(tr.querySelectorAll('td')) : [];
          if (ri === 0 && ths.length > 0 && headers.length === 0) {
            for (const th of ths) headers.push(String(th.textContent || '').replace(/\u00a0/gu, ' ').trim());
          } else {
            const cells = ths.length > 0 ? ths : tds;
            if (cells.length === 0) continue;
            const vals = cells.map((c) => String(c.textContent || '').replace(/\u00a0/gu, ' ').trim());
            if (ri === 0 && headers.length === 0) {
              headers.push(...vals);
            } else {
              rows.push(vals);
            }
          }
        }
        const colCount = Math.max(1, headers.length, ...rows.map((r) => r.length));
        while (headers.length < colCount) headers.push(`列${headers.length + 1}`);
        const normRows = rows.map((r) => {
          const copy = r.slice(0, colCount);
          while (copy.length < colCount) copy.push('');
          return copy;
        });
        out.push({
          uid: nextBlockUid('t'),
          type: 'table',
          caption,
          headers,
          rows: normRows,
        });
      };

      const serializeInline = (node) => {
        if (!node) return '';
        if (node.nodeType === 3) return String(node.nodeValue ?? '').replace(/\u00a0/gu, ' ');
        if (node.nodeType !== 1) return '';
        const tag = String(node.tagName || '').toUpperCase();
        if (tag === 'BR') return '\n';
        if (tag === 'IMG') return '';
        const inner = Array.from(node.childNodes || []).map(serializeInline).join('');
        if ((tag === 'STRONG' || tag === 'B') && inner.trim()) {
          return `**${inner.trim()}**`;
        }
        return inner;
      };

      const walkBlockChildren = (parent) => {
        const children = Array.from(parent?.childNodes || []);
        for (const child of children) {
          if (!child) continue;
          if (child.nodeType === 3) {
            const txt = cleanPreserveIndent(child.nodeValue);
            if (txt) pendingParaLines.push(txt);
            continue;
          }
          if (child.nodeType !== 1) continue;
          const tag = String(child.tagName || '').toUpperCase();
          if (tag === 'TABLE') {
            pushTableFromEl(child);
            continue;
          }
          if (tag === 'IMG') {
            pushImageFromEl(child);
            continue;
          }
          if (tag === 'UL' || tag === 'OL') {
            const lis = typeof child.querySelectorAll === 'function' ? Array.from(child.querySelectorAll(':scope > li')) : Array.from(child.childNodes || []);
            let idx = 1;
            for (const li of lis) {
              const liText = serializeInline(li).trim();
              if (liText) {
                pendingParaLines.push(tag === 'OL' ? `${idx}. ${liText}` : `- ${liText}`);
                idx += 1;
              }
            }
            continue;
          }
          // 若容器内部嵌套了 table 或 img，拆开按顺序遍历
          const hasNestedMedia = typeof child.querySelector === 'function' && Boolean(child.querySelector('table,img'));
          if (hasNestedMedia) {
            walkBlockChildren(child);
            continue;
          }
          const line = cleanPreserveIndent(serializeInline(child));
          if (line) {
            if (/^H[1-6]$/u.test(tag) && !line.trim().startsWith('**')) {
              pendingParaLines.push(`**${line.trim()}**`);
            } else {
              pendingParaLines.push(line);
            }
          }
        }
      };

      walkBlockChildren(rootEl);
      flushPara();
      return out.length > 0 ? out : [{ uid: nextBlockUid('p'), type: 'paragraph', text: '' }];
    }

    function plainTextToRichHtml(rawText, images = []) {
      const esc = (s) => String(s ?? '')
        .replace(/&/gu, '&amp;')
        .replace(/</gu, '&lt;')
        .replace(/>/gu, '&gt;')
        .replace(/"/gu, '&quot;');
      const imgList = Array.isArray(images) ? images : [];
      const imgById = new Map(imgList.map((im) => [String(im.id ?? ''), im]));
      const used = new Set();
      const mkImg = (im) => {
        const src = im.dataUrl || im.remoteFilePath || '';
        if (!src) return '';
        return `<p><img data-img-id="${esc(im.id)}" src="${esc(src)}" alt="${esc(im.caption || im.fileName || 'AC配图')}" /></p>`;
      };
      const lines = String(rawText ?? '').replace(/\r\n/gu, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
      let html = lines.map((line) => {
        const m = /^\[\[IMG:([a-zA-Z0-9_-]+)\]\]$/u.exec(line);
        if (m) {
          const hit = imgById.get(m[1]);
          if (hit) {
            used.add(hit.id);
            return mkImg(hit);
          }
          return '';
        }
        return /^【[^】]{2,20}】$/u.test(line)
          ? `<p><strong>${esc(line)}</strong></p>`
          : `<p>${esc(line)}</p>`;
      }).filter(Boolean).join('');
      for (const im of imgList) {
        if (!used.has(im.id)) html += mkImg(im);
      }
      return html;
    }

    function hydrateRichHtmlImages(dehydratedHtml, images = []) {
      const html = String(dehydratedHtml ?? '').trim();
      if (!html) return '';
      const imgById = new Map((Array.isArray(images) ? images : []).map((im) => [String(im.id ?? ''), im]));
      return html.replace(/<img\b([^>]*)>/giu, (full, attrs) => {
        const idM = /\bdata-img-id\s*=\s*["']([^"']+)["']/iu.exec(attrs)
          || /\bsrc\s*=\s*["']ac-img:\/\/([^"']+)["']/iu.exec(attrs);
        if (!idM) return full;
        const hit = imgById.get(idM[1]);
        const liveSrc = hit?.dataUrl || hit?.remoteFilePath || '';
        if (!liveSrc) return full;
        if (/\bsrc\s*=\s*["'][^"']*["']/iu.test(attrs)) {
          return `<img${attrs.replace(/\bsrc\s*=\s*["'][^"']*["']/iu, `src="${liveSrc}"`)}>`;
        }
        return `<img data-img-id="${idM[1]}" src="${liveSrc}"${attrs}>`;
      });
    }

    function dehydrateAndExtractFromDom(rootEl) {
      if (!rootEl) return { dehydratedHtml: '', plainText: '', imgCount: 0 };
      const clone = rootEl.cloneNode(true);
      // 去除选中态类名并将大体积 dataUrl 脱水为 ac-img://<id>，防止 JSON body 超 128KB
      const imgs = clone.querySelectorAll('img');
      let imgCount = 0;
      for (const img of imgs) {
        img.classList.remove('heluo-wb-re-img-selected');
        if (img.classList.length === 0) img.removeAttribute('class');
        const id = img.getAttribute('data-img-id') || '';
        if (id) {
          img.setAttribute('src', `ac-img://${id}`);
        }
        // 只保留干净的 width 样式与 data-img-scale
        const w = img.style?.width || '';
        if (/^[0-9.]+(?:%|px)$/u.test(w)) {
          img.setAttribute('style', `width:${w};`);
        } else {
          img.removeAttribute('style');
        }
        const sc = String(img.getAttribute('data-img-scale') || '').trim();
        if (!/^(?:30|50|100)%$/u.test(sc)) {
          img.removeAttribute('data-img-scale');
        }
        imgCount += 1;
      }
      // 移除任何非白名单潜在危险标签
      for (const bad of clone.querySelectorAll('script,style,iframe,object,embed')) {
        bad.remove();
      }
      const dehydratedHtml = clone.innerHTML.trim();

      // 提取同步给大模型/金鱼/字数统计的纯文本（保留 [[IMG:id]] 位置标记）
      const textClone = clone.cloneNode(true);
      for (const img of textClone.querySelectorAll('img')) {
        const id = img.getAttribute('data-img-id') || '';
        const span = document.createTextNode(id ? `\n[[IMG:${id}]]\n` : '');
        img.replaceWith(span);
      }
      for (const br of textClone.querySelectorAll('br')) {
        br.replaceWith(document.createTextNode('\n'));
      }
      for (const blk of textClone.querySelectorAll('p,div,h1,h2,h3,h4,h5,h6,li')) {
        blk.appendChild(document.createTextNode('\n'));
      }
      const plainText = String(textClone.textContent || '')
        .replace(/\u00a0/gu, ' ')
        .replace(/\r\n/gu, '\n')
        .replace(/\n{3,}/gu, '\n\n')
        .trim();

      return { dehydratedHtml, plainText, imgCount };
    }

    /**
     * 通用单一连续富文本编辑器（零第三方依赖），同时服务于：
     * - 故事拆分 STEP 3 AC（enableTable=false）：标题/加粗/列表/光标处内联插图与缩放删除
     * - 智能生成业需文档 STEP 2/3/4（enableTable=true, blocksMode=true）：同画布内联原生表格（悬浮 +行/+列/删行/删列/删表）+ 图片缩放像素角标
     */
    function UnifiedRichEditor({
      htmlValue = '',
      plainValue = '',
      images = [],
      sourceBlocks = null,
      blocksMode = false,
      enableTable = false,
      defaultTableCaption = '表：业务规则',
      resetEpoch = 0,
      disabled = false,
      busy = false,
      placeholder = '',
      testId = '',
      bodyTestId = '',
      addTableTestId = '',
      addImageTestId = '',
      dataValue,
      onUploadImage,
      onRemoveImage,
      onChange,
      onBlocksChange,
    }) {
      const stageRef = useRef(null);
      const editorRef = useRef(null);
      const fileInputRef = useRef(null);
      const savedRangeRef = useRef(null);
      const composingRef = useRef(false);
      const lastEmittedKeyRef = useRef('');
      const lastResetEpochRef = useRef(resetEpoch);
      const selectedImgElRef = useRef(null);
      const activeTableCellRef = useRef(null);
      const historyRef = useRef({ stack: [], index: -1 });
      const typingTimerRef = useRef(null);
      const [selectedImgBox, setSelectedImgBox] = useState(null);
      const [selectedTblBox, setSelectedTblBox] = useState(null);
      const [historyNav, setHistoryNav] = useState({ canUndo: false, canRedo: false });
      const [uploading, setUploading] = useState(false);

      useEffect(() => () => {
        if (typingTimerRef.current) {
          clearTimeout(typingTimerRef.current);
          typingTimerRef.current = null;
        }
      }, []);

      const captureCleanHtml = useCallback((el) => {
        if (!el) return '';
        if (typeof el.cloneNode === 'function') {
          const clone = el.cloneNode(true);
          if (typeof clone.querySelectorAll === 'function') {
            for (const img of clone.querySelectorAll('img.heluo-wb-re-img-selected')) {
              img.classList.remove('heluo-wb-re-img-selected');
              if (img.classList.length === 0) img.removeAttribute('class');
            }
          }
          return String(clone.innerHTML ?? '');
        }
        return String(el.innerHTML ?? '');
      }, []);

      const syncHistoryNav = useCallback(() => {
        const hState = historyRef.current;
        const canUndo = hState.index > 0;
        const canRedo = hState.index >= 0 && hState.index < hState.stack.length - 1;
        setHistoryNav((prev) => (prev.canUndo === canUndo && prev.canRedo === canRedo ? prev : { canUndo, canRedo }));
      }, []);

      const resetHistory = useCallback((initialHtml) => {
        if (typingTimerRef.current) {
          clearTimeout(typingTimerRef.current);
          typingTimerRef.current = null;
        }
        historyRef.current = { stack: [String(initialHtml ?? '')], index: 0 };
        syncHistoryNav();
      }, [syncHistoryNav]);

      const pushHistorySnapshot = useCallback((el, { force = false } = {}) => {
        if (typingTimerRef.current) {
          clearTimeout(typingTimerRef.current);
          typingTimerRef.current = null;
        }
        const snap = captureCleanHtml(el);
        const hState = historyRef.current;
        if (hState.index < 0 || hState.stack.length === 0) {
          hState.stack = [snap];
          hState.index = 0;
          syncHistoryNav();
          return;
        }
        if (!force && hState.stack[hState.index] === snap) {
          syncHistoryNav();
          return;
        }
        const nextStack = hState.stack.slice(0, hState.index + 1);
        nextStack.push(snap);
        if (nextStack.length > 60) nextStack.shift();
        hState.stack = nextStack;
        hState.index = nextStack.length - 1;
        syncHistoryNav();
      }, [captureCleanHtml, syncHistoryNav]);

      const flushPendingTypingHistory = useCallback((el) => {
        const target = el || editorRef.current;
        if (!target) return;
        if (typingTimerRef.current) {
          clearTimeout(typingTimerRef.current);
          typingTimerRef.current = null;
        }
        const snap = captureCleanHtml(target);
        const hState = historyRef.current;
        if (hState.index < 0 || hState.stack[hState.index] !== snap) {
          pushHistorySnapshot(target);
        }
      }, [captureCleanHtml, pushHistorySnapshot]);

      const scheduleTypingHistory = useCallback((el) => {
        const target = el || editorRef.current;
        if (!target) return;
        // 若当前已偏离栈顶且尚未开启可撤销态，立刻点亮撤销按钮（无需等 350ms）
        const hState = historyRef.current;
        const curSnap = captureCleanHtml(target);
        if (hState.index >= 0 && hState.stack[hState.index] !== curSnap) {
          setHistoryNav((prev) => (prev.canUndo ? prev : { ...prev, canUndo: true }));
        }
        if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
        typingTimerRef.current = setTimeout(() => {
          typingTimerRef.current = null;
          if (editorRef.current && !composingRef.current) {
            pushHistorySnapshot(editorRef.current);
          }
        }, 350);
      }, [captureCleanHtml, pushHistorySnapshot]);

      const effectiveDehydrated = useMemo(() => {
        if (String(htmlValue ?? '').trim()) return String(htmlValue).trim();
        return blocksMode ? '' : plainTextToRichHtml(plainValue, images);
      }, [htmlValue, plainValue, images, blocksMode]);

      const effectiveLiveHtml = useMemo(
        () => hydrateRichHtmlImages(effectiveDehydrated, images),
        [effectiveDehydrated, images],
      );

      const latestLiveHtmlRef = useRef(effectiveLiveHtml);
      latestLiveHtmlRef.current = effectiveLiveHtml;
      const latestSyncKeyRef = useRef('');

      const syncSelectedImgOverlay = useCallback((imgEl) => {
        const stage = stageRef.current;
        if (!imgEl || !stage || !editorRef.current?.contains?.(imgEl)) {
          if (selectedImgElRef.current) {
            selectedImgElRef.current.classList?.remove?.('heluo-wb-re-img-selected');
            selectedImgElRef.current = null;
          }
          setSelectedImgBox(null);
          return;
        }
        const stageRect = stage.getBoundingClientRect();
        const imgRect = imgEl.getBoundingClientRect();
        const top = Math.max(4, imgRect.top - stageRect.top + stage.scrollTop);
        const left = Math.max(4, imgRect.left - stageRect.left + stage.scrollLeft);
        const widthPx = Math.round(imgRect.width || imgEl.naturalWidth || 0);
        const heightPx = Math.round(imgRect.height || imgEl.naturalHeight || 0);
        const curScale = String(imgEl.getAttribute?.('data-img-scale') || '').trim();
        const curWidthStyle = String(imgEl.style?.width || '').trim();
        const scale = /^(?:30|50|100)%$/u.test(curScale)
          ? curScale
          : (/^(?:30|50|100)%$/u.test(curWidthStyle) ? curWidthStyle : '');
        setSelectedImgBox({
          imgId: imgEl.getAttribute('data-img-id') || '',
          top,
          left,
          widthPx,
          heightPx,
          scale,
        });
      }, []);

      const clearImgSelection = useCallback(() => {
        if (selectedImgElRef.current) {
          selectedImgElRef.current.classList?.remove?.('heluo-wb-re-img-selected');
          selectedImgElRef.current = null;
        }
        setSelectedImgBox(null);
      }, []);

      const selectImgEl = useCallback((imgEl) => {
        if (selectedImgElRef.current && selectedImgElRef.current !== imgEl) {
          selectedImgElRef.current.classList?.remove?.('heluo-wb-re-img-selected');
        }
        selectedImgElRef.current = imgEl;
        if (imgEl) {
          imgEl.classList?.add?.('heluo-wb-re-img-selected');
          syncSelectedImgOverlay(imgEl);
        } else {
          setSelectedImgBox(null);
        }
      }, [syncSelectedImgOverlay]);

      const syncActiveTableOverlay = useCallback((cellEl) => {
        if (!enableTable) return;
        const stage = stageRef.current;
        const tblEl = cellEl?.closest?.('table') || null;
        if (!tblEl || !stage || !editorRef.current?.contains?.(tblEl)) {
          activeTableCellRef.current = null;
          setSelectedTblBox(null);
          return;
        }
        activeTableCellRef.current = cellEl;
        const stageRect = stage.getBoundingClientRect();
        const tblRect = tblEl.getBoundingClientRect();
        setSelectedTblBox({
          top: Math.max(4, tblRect.top - stageRect.top + stage.scrollTop - 30),
          left: Math.max(4, tblRect.left - stageRect.left + stage.scrollLeft),
        });
      }, [enableTable]);

      const clearTableSelection = useCallback(() => {
        activeTableCellRef.current = null;
        setSelectedTblBox(null);
      }, []);

      const imgKeyStr = (images || []).map((i) => `${i.id || i.assetId}:${i.dataUrl ? 1 : 0}`).join(',');
      const currentSyncKey = `${resetEpoch}||${effectiveDehydrated}||${imgKeyStr}`;
      latestSyncKeyRef.current = currentSyncKey;

      // 稳定回调 ref：跨渲染保持引用恒等，仅首次挂载写入初始 HTML，避免 React 重渲染重置光标
      const bindEditorRef = useCallback((node) => {
        const prev = editorRef.current;
        editorRef.current = node;
        if (node && node !== prev) {
          node.innerHTML = latestLiveHtmlRef.current;
          lastEmittedKeyRef.current = latestSyncKeyRef.current;
          resetHistory(latestLiveHtmlRef.current);
        }
      }, [resetHistory]);

      // 仅当外部值真正变更（模型推送/撤销/切换版本）且不在输入法组合态时同步 DOM
      useEffect(() => {
        const el = editorRef.current;
        if (!el || composingRef.current) return;
        const forceReset = lastResetEpochRef.current !== resetEpoch;
        lastResetEpochRef.current = resetEpoch;
        if (!forceReset && currentSyncKey === lastEmittedKeyRef.current) return;
        // 若只是异步拉取到了图片的 blobUrl，直接原地给对应 <img> 补 src，不重写整段 innerHTML 避免打断输入
        if (!forceReset && el.querySelectorAll && lastEmittedKeyRef.current.split('||')[1] === effectiveDehydrated) {
          const imgMap = new Map((images || []).map((im) => [String(im.id || im.assetId || ''), im.dataUrl || im.remoteFilePath || '']));
          for (const imgEl of el.querySelectorAll('img')) {
            const id = imgEl.getAttribute('data-img-id') || '';
            const liveUrl = imgMap.get(id);
            if (liveUrl && imgEl.getAttribute('src') !== liveUrl) {
              imgEl.setAttribute('src', liveUrl);
            }
          }
          lastEmittedKeyRef.current = currentSyncKey;
          const hState = historyRef.current;
          if (hState.index >= 0 && hState.stack.length > 0) {
            hState.stack[hState.index] = captureCleanHtml(el);
          }
          return;
        }
        el.innerHTML = effectiveLiveHtml;
        lastEmittedKeyRef.current = currentSyncKey;
        resetHistory(effectiveLiveHtml);
        clearImgSelection();
        clearTableSelection();
      }, [currentSyncKey, effectiveDehydrated, effectiveLiveHtml, images, resetEpoch, clearImgSelection, clearTableSelection, resetHistory, captureCleanHtml]);

      const emitChange = useCallback((overrideEl = null) => {
        const el = overrideEl || editorRef.current;
        if (!el) return;
        if (blocksMode && typeof onBlocksChange === 'function') {
          const nextBlocks = richDomToDocgenBlocks(el, images);
          const nextHtml = docgenBlocksToRichHtml(nextBlocks, Object.fromEntries(
            (images || []).filter((i) => i.dataUrl).map((i) => [i.id || i.assetId, i.dataUrl]),
          ));
          const nextImgKey = (images || []).map((i) => `${i.id || i.assetId}:${i.dataUrl ? 1 : 0}`).join(',');
          lastEmittedKeyRef.current = `${resetEpoch}||${nextHtml}||${nextImgKey}`;
          onBlocksChange(nextBlocks);
          return;
        }
        const { dehydratedHtml, plainText } = dehydrateAndExtractFromDom(el);
        lastEmittedKeyRef.current = `${resetEpoch}||${dehydratedHtml}||${imgKeyStr}`;
        onChange?.({ descriptionHtml: dehydratedHtml, acText: plainText });
      }, [blocksMode, onBlocksChange, images, resetEpoch, imgKeyStr, onChange]);

      const saveCurrentRange = useCallback(() => {
        const el = editorRef.current;
        const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null;
        if (!el || !sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        if (el.contains?.(range.commonAncestorContainer)) {
          savedRangeRef.current = range.cloneRange();
          if (enableTable) {
            const anchorEl = range.commonAncestorContainer.nodeType === 1
              ? range.commonAncestorContainer
              : range.commonAncestorContainer.parentElement;
            const cellEl = anchorEl?.closest?.('td,th') || null;
            if (cellEl && el.contains?.(cellEl)) {
              syncActiveTableOverlay(cellEl);
            } else {
              clearTableSelection();
            }
          }
        }
      }, [enableTable, syncActiveTableOverlay, clearTableSelection]);

      const restoreRangeOrFocusEnd = useCallback(() => {
        const el = editorRef.current;
        if (!el) return null;
        el.focus?.();
        const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null;
        if (!sel || typeof document?.createRange !== 'function') return null;
        if (savedRangeRef.current && el.contains?.(savedRangeRef.current.commonAncestorContainer)) {
          sel.removeAllRanges();
          sel.addRange(savedRangeRef.current);
          return savedRangeRef.current;
        }
        const range = document.createRange();
        range.selectNodeContents(el);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
        return range;
      }, []);

      const insertUploadedImagesAtCaret = useCallback(async (fileList) => {
        if (disabled || typeof onUploadImage !== 'function') return;
        const files = Array.from(fileList || []).filter((f) => f && typeof f.size === 'number' && f.size > 0);
        if (files.length === 0) return;
        setUploading(true);
        try {
          const el = editorRef.current;
          flushPendingTypingHistory(el);
          let range = restoreRangeOrFocusEnd();
          const newlyAdded = [];
          for (const file of files) {
            const uploaded = await onUploadImage(file);
            const imgId = uploaded?.id || uploaded?.assetId;
            if (!imgId || !el) continue;
            newlyAdded.push(uploaded);
            const img = document.createElement('img');
            img.setAttribute('data-img-id', imgId);
            if (uploaded.dataUrl) img.setAttribute('src', uploaded.dataUrl);
            const rawCaption = String(uploaded.caption || '').trim();
            img.setAttribute('alt', rawCaption && !/^image\.(?:png|jpe?g|gif|webp)$/iu.test(rawCaption) ? rawCaption : '文档配图');
            if (range && el.contains?.(range.commonAncestorContainer)) {
              range.deleteContents();
              range.insertNode(img);
              const afterRange = document.createRange();
              afterRange.setStartAfter(img);
              afterRange.collapse(true);
              const sel = window.getSelection?.();
              if (sel) {
                sel.removeAllRanges();
                sel.addRange(afterRange);
              }
              savedRangeRef.current = afterRange.cloneRange();
              range = afterRange;
            } else {
              const p = document.createElement('p');
              p.appendChild(img);
              el.appendChild(p);
            }
          }
          if (el && newlyAdded.length > 0) {
            pushHistorySnapshot(el);
          }
          if (blocksMode && typeof onBlocksChange === 'function' && el) {
            const mergedMeta = [...(images || []), ...newlyAdded];
            const nextBlocks = richDomToDocgenBlocks(el, mergedMeta);
            const nextUrlMap = Object.fromEntries(
              mergedMeta.filter((i) => i.dataUrl).map((i) => [i.id || i.assetId, i.dataUrl]),
            );
            const nextHtml = docgenBlocksToRichHtml(nextBlocks, nextUrlMap);
            const nextImgKey = mergedMeta.map((i) => `${i.id || i.assetId}:${i.dataUrl ? 1 : 0}`).join(',');
            lastEmittedKeyRef.current = `${resetEpoch}||${nextHtml}||${nextImgKey}`;
            onBlocksChange(nextBlocks);
          } else {
            emitChange();
          }
        } finally {
          setUploading(false);
        }
      }, [disabled, onUploadImage, flushPendingTypingHistory, pushHistorySnapshot, restoreRangeOrFocusEnd, blocksMode, onBlocksChange, images, resetEpoch, emitChange]);

      const handleInsertTableAtCaret = useCallback(() => {
        if (disabled || !enableTable) return;
        const el = editorRef.current;
        if (typeof document === 'undefined' || !el || typeof document.createElement !== 'function') {
          if (blocksMode && typeof onBlocksChange === 'function') {
            const curBlocks = Array.isArray(sourceBlocks)
              ? sourceBlocks.slice()
              : (el ? richDomToDocgenBlocks(el, images) : []);
            const firstParaIdx = curBlocks.findIndex((b) => b.type === 'paragraph');
            const newTbl = {
              uid: nextBlockUid('t'),
              type: 'table',
              caption: defaultTableCaption,
              headers: ['项目', '规则说明', '备注'],
              rows: [['', '', ''], ['', '', '']],
            };
            const next = firstParaIdx >= 0
              ? [...curBlocks.slice(0, firstParaIdx + 1), newTbl, ...curBlocks.slice(firstParaIdx + 1)]
              : [...curBlocks, newTbl];
            onBlocksChange(next);
          }
          return;
        }
        flushPendingTypingHistory(el);
        const range = restoreRangeOrFocusEnd();
        const tbl = document.createElement('table');
        if (defaultTableCaption) tbl.setAttribute('data-tbl-caption', defaultTableCaption);
        const thead = document.createElement('thead');
        const htr = document.createElement('tr');
        for (const hLabel of ['项目', '规则说明', '备注']) {
          const th = document.createElement('th');
          th.textContent = hLabel;
          htr.appendChild(th);
        }
        thead.appendChild(htr);
        tbl.appendChild(thead);
        const tbody = document.createElement('tbody');
        for (let r = 0; r < 2; r += 1) {
          const tr = document.createElement('tr');
          for (let c = 0; c < 3; c += 1) {
            const td = document.createElement('td');
            td.appendChild(document.createElement('br'));
            tr.appendChild(td);
          }
          tbody.appendChild(tr);
        }
        tbl.appendChild(tbody);
        const afterP = document.createElement('p');
        afterP.appendChild(document.createElement('br'));

        if (range && el.contains?.(range.commonAncestorContainer)) {
          // 如果光标在段落内部，插入到该块级节点之后避免产生非法嵌套 <p><table>
          let anchor = range.commonAncestorContainer;
          if (anchor.nodeType === 3) anchor = anchor.parentNode;
          while (anchor && anchor.parentNode && anchor.parentNode !== el) {
            anchor = anchor.parentNode;
          }
          if (anchor && anchor.parentNode === el) {
            anchor.after(tbl, afterP);
          } else {
            el.appendChild(tbl);
            el.appendChild(afterP);
          }
        } else {
          el.appendChild(tbl);
          el.appendChild(afterP);
        }
        const firstTd = tbl.querySelector('tbody td');
        if (firstTd) {
          const r = document.createRange();
          r.selectNodeContents(firstTd);
          r.collapse(true);
          const sel = window.getSelection?.();
          if (sel) {
            sel.removeAllRanges();
            sel.addRange(r);
          }
          savedRangeRef.current = r.cloneRange();
          syncActiveTableOverlay(firstTd);
        }
        pushHistorySnapshot(el);
        emitChange();
      }, [disabled, enableTable, blocksMode, onBlocksChange, sourceBlocks, images, defaultTableCaption, flushPendingTypingHistory, pushHistorySnapshot, restoreRangeOrFocusEnd, syncActiveTableOverlay, emitChange]);

      const mutateActiveTable = useCallback((op) => {
        const cell = activeTableCellRef.current;
        const tbl = cell?.closest?.('table');
        if (!tbl || disabled) return;
        flushPendingTypingHistory(editorRef.current);
        const row = cell.closest('tr');
        const allRows = Array.from(tbl.querySelectorAll('tr'));
        const colIdx = row ? Array.from(row.children).indexOf(cell) : 0;
        const colCount = Math.max(1, allRows[0]?.children?.length || 3);

        if (op === 'addRow') {
          const newTr = document.createElement('tr');
          for (let c = 0; c < colCount; c += 1) {
            const td = document.createElement('td');
            td.appendChild(document.createElement('br'));
            newTr.appendChild(td);
          }
          if (row && row.parentNode?.tagName === 'THEAD') {
            const tbody = tbl.querySelector('tbody') || tbl.appendChild(document.createElement('tbody'));
            tbody.insertBefore(newTr, tbody.firstChild);
          } else if (row) {
            row.after(newTr);
          } else {
            (tbl.querySelector('tbody') || tbl).appendChild(newTr);
          }
        } else if (op === 'addCol') {
          const insertAt = Math.max(0, colIdx + 1);
          for (const tr of allRows) {
            const isHead = tr.parentNode?.tagName === 'THEAD' || tr.children[0]?.tagName === 'TH';
            const newCell = document.createElement(isHead ? 'th' : 'td');
            if (isHead) newCell.textContent = `列${tr.children.length + 1}`;
            else newCell.appendChild(document.createElement('br'));
            if (insertAt < tr.children.length) {
              tr.insertBefore(newCell, tr.children[insertAt]);
            } else {
              tr.appendChild(newCell);
            }
          }
        } else if (op === 'delRow') {
          if (allRows.length <= 1) return;
          if (row) row.remove();
          clearTableSelection();
        } else if (op === 'delCol') {
          if (colCount <= 1) return;
          for (const tr of allRows) {
            if (tr.children[colIdx]) tr.children[colIdx].remove();
          }
          clearTableSelection();
        } else if (op === 'delTable') {
          tbl.remove();
          clearTableSelection();
        }
        pushHistorySnapshot(editorRef.current);
        emitChange();
        if (op === 'addRow' || op === 'addCol') {
          requestAnimationFrame(() => syncActiveTableOverlay(activeTableCellRef.current));
        }
      }, [disabled, flushPendingTypingHistory, pushHistorySnapshot, clearTableSelection, emitChange, syncActiveTableOverlay]);

      const applyHistoryAt = useCallback((nextIdx) => {
        const el = editorRef.current;
        const hState = historyRef.current;
        if (!el || nextIdx < 0 || nextIdx >= hState.stack.length) return;
        hState.index = nextIdx;
        el.innerHTML = hState.stack[nextIdx];
        clearImgSelection();
        clearTableSelection();
        emitChange(el);
        syncHistoryNav();
        el.focus?.();
      }, [clearImgSelection, clearTableSelection, emitChange, syncHistoryNav]);

      const handleUndo = useCallback(() => {
        const el = editorRef.current;
        if (disabled || !el) return;
        if (typingTimerRef.current) {
          clearTimeout(typingTimerRef.current);
          typingTimerRef.current = null;
        }
        const hState = historyRef.current;
        const curSnap = captureCleanHtml(el);
        if (hState.index >= 0 && hState.stack[hState.index] !== curSnap) {
          pushHistorySnapshot(el);
        }
        if (hState.index <= 0) return;
        applyHistoryAt(hState.index - 1);
      }, [disabled, captureCleanHtml, pushHistorySnapshot, applyHistoryAt]);

      const handleRedo = useCallback(() => {
        const el = editorRef.current;
        if (disabled || !el) return;
        if (typingTimerRef.current) {
          clearTimeout(typingTimerRef.current);
          typingTimerRef.current = null;
        }
        const hState = historyRef.current;
        if (hState.index < 0 || hState.index >= hState.stack.length - 1) return;
        applyHistoryAt(hState.index + 1);
      }, [disabled, applyHistoryAt]);

      const execFormat = (cmd, arg = null) => {
        if (disabled) return;
        flushPendingTypingHistory(editorRef.current);
        restoreRangeOrFocusEnd();
        try {
          document.execCommand?.(cmd, false, arg);
        } catch { /* ignore */ }
        saveCurrentRange();
        pushHistorySnapshot(editorRef.current);
        emitChange();
      };

      const toggleParagraphIndent = (mode = 'toggle') => {
        const el = editorRef.current;
        if (disabled || !el) return;
        flushPendingTypingHistory(el);
        const range = restoreRangeOrFocusEnd();
        let block = range?.commonAncestorContainer || null;
        if (block && block.nodeType === 3) block = block.parentNode;
        while (block && block.parentNode && block.parentNode !== el && !/^(?:P|DIV|LI)$/u.test(String(block.tagName || '').toUpperCase())) {
          block = block.parentNode;
        }
        const targetBlock = (block && block !== el && el.contains?.(block)) ? block : null;
        const findFirstTextNode = (node) => {
          if (!node) return null;
          if (node.nodeType === 3 && String(node.nodeValue || '').length > 0) return node;
          for (const ch of Array.from(node.childNodes || [])) {
            const hit = findFirstTextNode(ch);
            if (hit) return hit;
          }
          return null;
        };
        if (targetBlock) {
          const firstTxt = findFirstTextNode(targetBlock);
          const curVal = String(firstTxt?.nodeValue || '');
          const hasIndent = /^\u3000/u.test(curVal);
          if (mode === 'outdent' || (mode === 'toggle' && hasIndent)) {
            if (firstTxt && hasIndent) {
              firstTxt.nodeValue = curVal.replace(/^\u3000{1,2}/u, '');
            }
          } else if (firstTxt) {
            firstTxt.nodeValue = `\u3000\u3000${curVal}`;
          } else if (typeof document?.createTextNode === 'function') {
            targetBlock.insertBefore(document.createTextNode('\u3000\u3000'), targetBlock.firstChild);
          }
        } else if (mode !== 'outdent') {
          try {
            document.execCommand?.('insertText', false, '\u3000\u3000');
          } catch { /* ignore */ }
        }
        saveCurrentRange();
        pushHistorySnapshot(el);
        emitChange(el);
      };

      const handleResizeSelectedImg = (scaleLabel) => {
        const img = selectedImgElRef.current;
        if (!img || disabled) return;
        flushPendingTypingHistory(editorRef.current);
        if (scaleLabel) {
          const imgId = img.getAttribute?.('data-img-id') || '';
          const meta = (images || []).find((im) => String(im.id || im.assetId || '') === imgId);
          const natW = Number(img.naturalWidth) || Number(meta?.widthPx) || Math.round(img.getBoundingClientRect?.().width || 0);
          const bodyRect = editorRef.current?.getBoundingClientRect?.();
          const containerW = bodyRect ? Math.max(0, Math.round(bodyRect.width - 24)) : 0;
          const targetPx = computeImageScaleWidthPx(natW, containerW, scaleLabel);
          if (targetPx > 0) {
            img.style.width = `${targetPx}px`;
            img.setAttribute('data-img-scale', scaleLabel);
          }
        } else {
          img.style.removeProperty('width');
          img.removeAttribute('data-img-scale');
        }
        pushHistorySnapshot(editorRef.current);
        emitChange();
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => syncSelectedImgOverlay(img));
        }
      };

      const handleDeleteSelectedImg = () => {
        const img = selectedImgElRef.current;
        if (!img || disabled) return;
        flushPendingTypingHistory(editorRef.current);
        img.remove();
        clearImgSelection();
        pushHistorySnapshot(editorRef.current);
        emitChange();
      };

      const handlePaste = (e) => {
        if (disabled) return;
        const items = Array.from(e?.clipboardData?.items || []);
        const imgFiles = items
          .filter((it) => it && it.kind === 'file' && /^image\//iu.test(String(it.type || '')))
          .map((it) => it.getAsFile?.())
          .filter(Boolean);
        if (imgFiles.length > 0) {
          e.preventDefault();
          saveCurrentRange();
          void insertUploadedImagesAtCaret(imgFiles);
          return;
        }
        const plain = e?.clipboardData?.getData?.('text/plain');
        if (typeof plain === 'string') {
          e.preventDefault();
          flushPendingTypingHistory(editorRef.current);
          try {
            document.execCommand?.('insertText', false, plain);
          } catch {
            // fallback
          }
          pushHistorySnapshot(editorRef.current);
          emitChange();
        }
      };

      const handleKeyDown = (e) => {
        if (disabled) return;
        const lowerKey = String(e.key || '').toLowerCase();
        if ((e.ctrlKey || e.metaKey) && !e.altKey) {
          if (lowerKey === 'z' && !e.shiftKey) {
            e.preventDefault?.();
            handleUndo();
            return;
          }
          if ((lowerKey === 'y' && !e.shiftKey) || (lowerKey === 'z' && e.shiftKey)) {
            e.preventDefault?.();
            handleRedo();
            return;
          }
        }
        if (selectedImgElRef.current) {
          if (e.key === 'Backspace' || e.key === 'Delete') {
            e.preventDefault();
            handleDeleteSelectedImg();
            return;
          }
          if (e.key === 'Escape') {
            clearImgSelection();
            return;
          }
        }
        if (enableTable && e.key === 'Tab' && activeTableCellRef.current) {
          const tbl = activeTableCellRef.current.closest?.('table');
          if (tbl) {
            const cells = Array.from(tbl.querySelectorAll('th,td'));
            const idx = cells.indexOf(activeTableCellRef.current);
            if (idx >= 0) {
              e.preventDefault();
              let nextCell = cells[e.shiftKey ? idx - 1 : idx + 1];
              if (!nextCell && !e.shiftKey) {
                mutateActiveTable('addRow');
                const updated = Array.from(tbl.querySelectorAll('th,td'));
                nextCell = updated[idx + 1] || null;
              }
              if (nextCell && typeof document?.createRange === 'function') {
                const r = document.createRange();
                r.selectNodeContents(nextCell);
                r.collapse(false);
                const sel = window.getSelection?.();
                if (sel) {
                  sel.removeAllRanges();
                  sel.addRange(r);
                }
                savedRangeRef.current = r.cloneRange();
                syncActiveTableOverlay(nextCell);
              }
              return;
            }
          }
        }
        if (e.key === 'Tab' && (!enableTable || !activeTableCellRef.current) && blocksMode) {
          e.preventDefault?.();
          if (e.shiftKey) {
            toggleParagraphIndent('outdent');
          } else {
            flushPendingTypingHistory(editorRef.current);
            try {
              document.execCommand?.('insertText', false, '\u3000\u3000');
            } catch {
              toggleParagraphIndent('indent');
            }
            saveCurrentRange();
            pushHistorySnapshot(editorRef.current);
            emitChange();
          }
          return;
        }
        if ((e.ctrlKey || e.metaKey) && lowerKey === 'b') {
          e.preventDefault();
          execFormat('bold');
        }
      };

      const barTop = selectedImgBox ? Math.max(4, selectedImgBox.top - 34) : 4;
      const barLeft = selectedImgBox ? Math.max(4, selectedImgBox.left) : 4;

      return h(
        'div',
        { className: `heluo-wb-re-wrap${disabled ? ' disabled' : ''}`, 'data-testid': testId || undefined },
        h(
          'div',
          { className: 'heluo-wb-re-toolbar' },
          h(
            'div',
            { className: 'heluo-wb-re-tools' },
            h('button', {
              type: 'button',
              className: 'heluo-wb-re-tbtn',
              title: '撤销 (Ctrl+Z)',
              disabled: disabled || !historyNav.canUndo,
              'data-testid': testId ? `${testId}-undo-btn` : undefined,
              onMouseDown: (e) => { e?.preventDefault?.(); },
              onClick: handleUndo,
            }, '↶'),
            h('button', {
              type: 'button',
              className: 'heluo-wb-re-tbtn',
              title: '恢复 (Ctrl+Y / Ctrl+Shift+Z)',
              disabled: disabled || !historyNav.canRedo,
              'data-testid': testId ? `${testId}-redo-btn` : undefined,
              onMouseDown: (e) => { e?.preventDefault?.(); },
              onClick: handleRedo,
            }, '↷'),
            h('span', { className: 'heluo-wb-re-sep' }),
            h('button', { type: 'button', className: 'heluo-wb-re-tbtn', title: '小标题', disabled, onMouseDown: (e) => { e.preventDefault(); execFormat('formatBlock', 'H4'); } }, 'H'),
            h('button', { type: 'button', className: 'heluo-wb-re-tbtn', title: '加粗 (Ctrl+B)', disabled, onMouseDown: (e) => { e.preventDefault(); execFormat('bold'); } }, 'B'),
            h('button', { type: 'button', className: 'heluo-wb-re-tbtn', title: '无序列表', disabled, onMouseDown: (e) => { e.preventDefault(); execFormat('insertUnorderedList'); } }, '• 列表'),
            h('button', { type: 'button', className: 'heluo-wb-re-tbtn', title: '有序列表', disabled, onMouseDown: (e) => { e.preventDefault(); execFormat('insertOrderedList'); } }, '1. 列表'),
            blocksMode
              ? h('button', {
                type: 'button',
                className: 'heluo-wb-re-tbtn',
                title: '切换首行缩进 2 字符（也可在段首按 Tab / Backspace 增删）',
                disabled,
                'data-testid': testId ? `${testId}-indent-btn` : undefined,
                onMouseDown: (e) => { e.preventDefault(); toggleParagraphIndent('toggle'); },
              }, '⇥ 缩进')
              : null,
            h('span', { className: 'heluo-wb-re-sep' }),
            enableTable
              ? h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-re-tbtn',
                  title: '在光标处插入可编辑表格',
                  disabled: disabled || busy,
                  'data-testid': addTableTestId || (testId ? `${testId}-tbl-btn` : undefined),
                  onMouseDown: (e) => {
                    e?.preventDefault?.();
                    saveCurrentRange();
                  },
                  onClick: handleInsertTableAtCaret,
                },
                '⊞ 插入表格',
              )
              : null,
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-re-tbtn',
                title: '在光标处插入图片（也支持直接 Ctrl+V 贴图）',
                disabled: disabled || busy || uploading,
                'data-testid': addImageTestId || (testId ? `${testId}-img-btn` : undefined),
                onMouseDown: (e) => {
                  e?.preventDefault?.();
                  saveCurrentRange();
                  fileInputRef.current?.click?.();
                },
              },
              uploading ? '上传中...' : '🖼 插入图片',
            ),
            h('input', {
              ref: fileInputRef,
              type: 'file',
              accept: 'image/png,image/jpeg,image/gif,image/webp',
              multiple: true,
              style: { display: 'none' },
              onChange: (e) => {
                const fl = e?.target?.files;
                if (fl && fl.length > 0) void insertUploadedImagesAtCaret(fl);
                if (e?.target) e.target.value = '';
              },
            }),
          ),
        ),
        h(
          'div',
          {
            ref: stageRef,
            className: 'heluo-wb-re-stage',
            onScroll: () => {
              if (selectedImgElRef.current) syncSelectedImgOverlay(selectedImgElRef.current);
              if (activeTableCellRef.current) syncActiveTableOverlay(activeTableCellRef.current);
            },
          },
          selectedTblBox && !selectedImgBox && !disabled
            ? h(
              'div',
              {
                className: 'heluo-wb-re-tbl-bar',
                style: { top: `${selectedTblBox.top}px`, left: `${selectedTblBox.left}px` },
                'data-testid': testId ? `${testId}-tbl-bar` : undefined,
                onMouseDown: (e) => e.preventDefault(),
              },
              h('button', { type: 'button', onClick: () => mutateActiveTable('addRow') }, '+行'),
              h('button', { type: 'button', onClick: () => mutateActiveTable('addCol') }, '+列'),
              h('button', { type: 'button', onClick: () => mutateActiveTable('delRow') }, '删行'),
              h('button', { type: 'button', onClick: () => mutateActiveTable('delCol') }, '删列'),
              h('button', { type: 'button', className: 'danger', onClick: () => mutateActiveTable('delTable') }, '🗑 删表'),
            )
            : null,
          selectedImgBox && !disabled
            ? h(
              'div',
              {
                className: 'heluo-wb-re-img-bar',
                style: { top: `${barTop}px`, left: `${barLeft}px` },
                'data-testid': testId ? `${testId}-img-bar` : undefined,
                onMouseDown: (e) => e.preventDefault(),
              },
              h('button', { type: 'button', className: 'danger', title: '删除图片', onClick: handleDeleteSelectedImg }, '🗑'),
              h('button', { type: 'button', className: selectedImgBox.scale === '30%' ? 'active' : '', title: '缩放到图片尺寸 30%', onClick: () => handleResizeSelectedImg('30%') }, '30%'),
              h('button', { type: 'button', className: selectedImgBox.scale === '50%' ? 'active' : '', title: '缩放到图片尺寸 50%', onClick: () => handleResizeSelectedImg('50%') }, '50%'),
              h('button', { type: 'button', className: selectedImgBox.scale === '100%' ? 'active' : '', title: '恢复图片 100% 原始尺寸', onClick: () => handleResizeSelectedImg('100%') }, '100%'),
              h('button', { type: 'button', className: !selectedImgBox.scale ? 'active' : '', title: '重置默认尺寸', onClick: () => handleResizeSelectedImg('') }, '重置'),
            )
            : null,
          selectedImgBox
            ? h(
              'div',
              {
                className: 'heluo-wb-re-img-dim',
                style: { top: `${selectedImgBox.top + 6}px`, left: `${selectedImgBox.left + 6}px` },
                'data-testid': testId ? `${testId}-img-dim` : undefined,
              },
              `${selectedImgBox.widthPx}px × ${selectedImgBox.heightPx}px`,
            )
            : null,
          h('div', {
            ref: bindEditorRef,
            className: 'heluo-wb-re-body',
            contentEditable: !disabled,
            suppressContentEditableWarning: true,
            role: 'textbox',
            'aria-multiline': 'true',
            'data-testid': bodyTestId || undefined,
            'data-value': dataValue !== undefined ? String(dataValue) : undefined,
            'data-placeholder': placeholder,
            onCompositionStart: () => { composingRef.current = true; },
            onCompositionEnd: (e) => {
              composingRef.current = false;
              const target = e?.currentTarget || editorRef.current;
              emitChange(target);
              pushHistorySnapshot(target);
            },
            onInput: (e) => {
              if (!composingRef.current) {
                const target = e?.currentTarget || editorRef.current;
                emitChange(target);
                scheduleTypingHistory(target);
                if (selectedImgElRef.current && !editorRef.current?.contains?.(selectedImgElRef.current)) {
                  clearImgSelection();
                }
              }
            },
            onClick: (e) => {
              const target = e?.target;
              if (target && target.tagName === 'IMG') {
                e.stopPropagation();
                clearTableSelection();
                selectImgEl(target);
              } else {
                clearImgSelection();
                const cell = enableTable ? target?.closest?.('td,th') : null;
                if (cell && editorRef.current?.contains?.(cell)) {
                  syncActiveTableOverlay(cell);
                } else {
                  clearTableSelection();
                }
                saveCurrentRange();
              }
            },
            onKeyUp: saveCurrentRange,
            onMouseUp: saveCurrentRange,
            onBlur: (e) => {
              if (composingRef.current) {
                composingRef.current = false;
                emitChange(e?.currentTarget || editorRef.current);
              }
              saveCurrentRange();
            },
            onKeyDown: handleKeyDown,
            onPaste: handlePaste,
          }),
        ),
      );
    }

    function SearchableSelect({
      options = [],
      selectedValue = '',
      selectedLabel = '',
      placeholder = '请选择或输入关键字搜索',
      emptyText = '无匹配项',
      loading = false,
      disabled = false,
      clearable = true,
      testId = '',
      onQueryChange = null,
      onSelect,
    }) {
      const [open, setOpen] = useState(false);
      const [query, setQuery] = useState('');
      const rootRef = useRef(null);

      useEffect(() => {
        if (!open) return undefined;
        const onDocMouseDown = (ev) => {
          if (rootRef.current && !rootRef.current.contains(ev.target)) {
            setOpen(false);
            setQuery('');
          }
        };
        document.addEventListener('mousedown', onDocMouseDown);
        return () => document.removeEventListener('mousedown', onDocMouseDown);
      }, [open]);

      const filtered = useMemo(() => {
        const kw = query.trim().toLowerCase();
        if (!kw) return options;
        return options.filter((opt) => {
          const hay = `${opt.label || ''} ${opt.subLabel || ''} ${opt.searchText || ''} ${opt.value || ''}`.toLowerCase();
          return hay.includes(kw);
        });
      }, [options, query]);

      const handleInputChange = (e) => {
        const nextQ = e.target.value;
        setQuery(nextQ);
        if (!open) setOpen(true);
        if (typeof onQueryChange === 'function') onQueryChange(nextQ);
      };

      const handlePick = (opt) => {
        setOpen(false);
        setQuery('');
        if (typeof onQueryChange === 'function') onQueryChange('');
        onSelect?.(opt ? opt.raw : null);
      };

      const displayValue = open ? query : selectedLabel;
      const inputPlaceholder = open ? (selectedLabel || placeholder) : placeholder;

      return h(
        'div',
        { ref: rootRef, className: 'heluo-wb-combo' },
        h(
          'div',
          { className: `heluo-wb-combo-box${open ? ' open' : ''}${disabled ? ' disabled' : ''}${selectedLabel ? ' has-val' : ''}` },
          h('input', {
            type: 'text',
            className: 'heluo-wb-combo-input',
            disabled,
            'data-testid': testId || undefined,
            value: displayValue,
            placeholder: inputPlaceholder,
            autoComplete: 'off',
            onFocus: () => {
              if (!disabled) setOpen(true);
            },
            onClick: () => {
              if (!disabled) setOpen(true);
            },
            onChange: handleInputChange,
            onKeyDown: (e) => {
              if (e.key === 'Escape') {
                setOpen(false);
                setQuery('');
              } else if (e.key === 'Enter' && open && filtered.length > 0) {
                e.preventDefault();
                handlePick(filtered[0]);
              }
            },
          }),
          h(
            'div',
            { className: 'heluo-wb-combo-actions' },
            clearable && !disabled && (selectedValue || (open && query))
              ? h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-combo-clear',
                  title: '清空',
                  onMouseDown: (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (open && query) {
                      setQuery('');
                      if (typeof onQueryChange === 'function') onQueryChange('');
                    } else {
                      handlePick(null);
                    }
                  },
                },
                '×',
              )
              : null,
            h(
              'span',
              { className: 'heluo-wb-combo-caret', 'aria-hidden': 'true' },
              h(
                'svg',
                { width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' },
                h('path', { d: 'M6 9l6 6 6-6' }),
              ),
            ),
          ),
        ),
        open && !disabled
          ? h(
            'div',
            { className: 'heluo-wb-combo-menu', role: 'listbox' },
            loading
              ? h('div', { className: 'heluo-wb-combo-empty' }, '正在搜索匹配员工...')
              : (filtered.length === 0
                ? h('div', { className: 'heluo-wb-combo-empty' }, emptyText)
                : filtered.slice(0, 80).map((opt) => {
                  const isSel = Boolean(selectedValue && opt.value === selectedValue);
                  return h(
                    'button',
                    {
                      key: opt.value,
                      type: 'button',
                      role: 'option',
                      'aria-selected': isSel ? 'true' : 'false',
                      className: `heluo-wb-combo-opt${isSel ? ' selected' : ''}`,
                      onMouseDown: (e) => {
                        e.preventDefault();
                        handlePick(opt);
                      },
                    },
                    h(
                      'span',
                      { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                      opt.label,
                      opt.subLabel ? h('span', { className: 'heluo-wb-combo-opt-sub' }, opt.subLabel) : null,
                    ),
                    isSel ? h('span', { style: { flexShrink: 0, fontSize: '11px' } }, '✓') : null,
                  );
                })),
          )
          : null,
      );
    }

    function StoryTeamPicker({
      teams = [],
      valueId = '',
      valueName = '',
      excludeIds = [],
      disabled = false,
      placeholder = '输入分队名搜索或点选',
      testId = '',
      onSelectTeam,
    }) {
      const excludeSet = useMemo(() => new Set(excludeIds.filter(Boolean)), [excludeIds]);
      const optionItems = useMemo(() => {
        const list = [];
        const seen = new Set();
        for (const tm of teams) {
          if (!tm?.id || excludeSet.has(tm.id) || seen.has(tm.id)) continue;
          seen.add(tm.id);
          list.push({
            value: tm.id,
            label: tm.name,
            subLabel: tm.parentName ? `（${tm.parentName}）` : '',
            searchText: `${tm.name} ${tm.parentName || ''} ${tm.id}`,
            raw: tm,
          });
        }
        if (valueId && !seen.has(valueId)) {
          list.unshift({
            value: valueId,
            label: valueName || valueId,
            subLabel: '',
            searchText: `${valueName || ''} ${valueId}`,
            raw: { id: valueId, name: valueName || valueId },
          });
        }
        return list;
      }, [teams, excludeSet, valueId, valueName]);

      const currentOpt = optionItems.find((o) => o.value === valueId);
      const selectedLabel = currentOpt
        ? (currentOpt.subLabel ? `${currentOpt.label} ${currentOpt.subLabel}` : currentOpt.label)
        : (valueName || '');

      return h(SearchableSelect, {
        options: optionItems,
        selectedValue: valueId || '',
        selectedLabel,
        placeholder,
        emptyText: '未找到匹配分队',
        disabled,
        testId,
        onSelect: (tm) => onSelectTeam?.(tm || null),
      });
    }

    function StoryManagerPicker({
      teamId,
      value,
      teamUsersMap,
      onEnsureTeamUsers,
      onSelectUser,
      onSearchRemote,
      disabled = false,
      placeholder = '输入姓名/工号搜索或点选',
      testId = '',
    }) {
      const [remoteUsers, setRemoteUsers] = useState([]);
      const [searching, setSearching] = useState(false);
      const timerRef = useRef(null);
      const seqRef = useRef(0);
      const teamUsers = teamId && Array.isArray(teamUsersMap[teamId]) ? teamUsersMap[teamId] : [];

      useEffect(() => {
        if (teamId && !teamUsersMap[teamId] && typeof onEnsureTeamUsers === 'function') {
          onEnsureTeamUsers(teamId);
        }
      }, [teamId, teamUsersMap, onEnsureTeamUsers]);

      useEffect(() => () => {
        if (timerRef.current) clearTimeout(timerRef.current);
      }, []);

      const mergedOptions = useMemo(() => {
        const map = new Map();
        for (const u of [...teamUsers, ...remoteUsers]) {
          if (u && u.loginCode && !map.has(u.loginCode)) {
            map.set(u.loginCode, u);
          }
        }
        if (value?.loginCode && !map.has(value.loginCode)) {
          map.set(value.loginCode, value);
        }
        return [...map.values()].map((u) => ({
          value: u.loginCode,
          label: u.name || u.loginCode,
          subLabel: `（${u.loginCode}）`,
          searchText: `${u.name || ''} ${u.loginCode || ''} ${u.teamName || ''}`,
          raw: u,
        }));
      }, [teamUsers, remoteUsers, value]);

      const handleQueryChange = useCallback((rawKw) => {
        const kw = String(rawKw ?? '').trim();
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (!kw || typeof onSearchRemote !== 'function') {
          setSearching(false);
          if (!kw) setRemoteUsers([]);
          return;
        }
        const reqSeq = seqRef.current + 1;
        seqRef.current = reqSeq;
        setSearching(true);
        timerRef.current = setTimeout(async () => {
          try {
            const list = await onSearchRemote(kw);
            if (seqRef.current === reqSeq) {
              setRemoteUsers(Array.isArray(list) ? list : []);
            }
          } finally {
            if (seqRef.current === reqSeq) setSearching(false);
          }
        }, 220);
      }, [onSearchRemote]);

      const selectedLabel = value?.loginCode
        ? `${value.name || value.loginCode}（${value.loginCode}）`
        : '';

      return h(SearchableSelect, {
        options: mergedOptions,
        selectedValue: value?.loginCode || '',
        selectedLabel,
        placeholder,
        emptyText: '未找到匹配的正式员工，可输入姓名或工号跨分队检索',
        loading: searching,
        disabled,
        testId,
        onQueryChange: handleQueryChange,
        onSelect: (u) => onSelectUser?.(u || null),
      });
    }

    function StorySplitWorkspace({
      target,
      activeTeam,
      canOpenNewSession = true,
      handoffTip = '',
      watchDraftConsumed,
      onStepChange,
      onDismissHandoffTip,
      onBack,
      onDeliverDraft,
      onNotice,
      onStoriesCommitted,
    }) {
      const reqId = String(target?.requirementId ?? '').trim();
      const [session, setSession] = useState(null);
      const [useNewSession, setUseNewSession] = useState(Boolean(canOpenNewSession));
      const [options, setOptions] = useState({
        categories: [{ id: 'requirement', name: '需求类' }],
        priorities: [
          { id: 'highest', name: '极高' },
          { id: 'high', name: '高' },
          { id: 'medium', name: '中' },
          { id: 'low', name: '低' },
          { id: 'lowest', name: '极低' },
        ],
      });
      const [allTeams, setAllTeams] = useState([]);
      const [teamUsersMap, setTeamUsersMap] = useState({});
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const [committing, setCommitting] = useState(false);

      const [activeStep, setActiveStep] = useState(() => String(target?.step || 'context'));
      const [itemFilter, setItemFilter] = useState('');
      const [onlyUnlinkedItems, setOnlyUnlinkedItems] = useState(false);
      const [showExistingList, setShowExistingList] = useState(false);

      // 局部重新生成展开面板
      const [regenOpenKey, setRegenOpenKey] = useState('');
      const [regenInstruction, setRegenInstruction] = useState('');
      const [regenCue, setRegenCue] = useState(null);
      const [revTabByKey, setRevTabByKey] = useState({});
      const [stepCue, setStepCue] = useState(() => (
        handoffTip ? { text: handoffTip, key: `handoff-${Date.now()}`, anchor: 'to_skeleton' } : null
      ));
      const [sentWaitingLabel, setSentWaitingLabel] = useState('');

      // STEP 4 批量设置栏状态
      const [batchPlanDate, setBatchPlanDate] = useState('');
      const [batchTeamId, setBatchTeamId] = useState('');
      const [batchManager, setBatchManager] = useState(null);
      const [batchPriorityId, setBatchPriorityId] = useState('medium');
      const [batchCategoryId, setBatchCategoryId] = useState('requirement');

      // 本地编辑缓冲（防止打字跳光标）
      const [draftEdits, setDraftEdits] = useState({});
      const saveTimersRef = useRef({});
      const seqRef = useRef(0);
      const sessionIdRef = useRef('');

      const syncSessionState = useCallback((nextSess, { adoptPhase = false, fromPoll = false } = {}) => {
        if (!nextSess) return;
        sessionIdRef.current = nextSess.sessionId;
        seqRef.current = Number(nextSess.revisionSeq ?? 0) || 0;
        setSession(nextSess);
        const actState = nextSess.progress?.activityState || 'idle';
        if (actState === 'running' || actState === 'done') {
          setStepCue(null);
          setSentWaitingLabel('');
          onDismissHandoffTip?.();
        }
        // 仅在初始化/复用，或轮询收到大模型真实开始回写（running/done）时自动切到对应阶段；awaiting_send 期间严禁提前跳页！
        if (nextSess.phase && actState !== 'awaiting_send') {
          if (adoptPhase || (fromPoll && (actState === 'running' || actState === 'done'))) {
            setActiveStep(nextSess.phase);
          }
        }
        if (nextSess.defaultSchedule) {
          setBatchTeamId((prev) => prev || nextSess.defaultSchedule.team?.id || '');
          setBatchManager((prev) => prev || nextSess.defaultSchedule.manager || null);
          setBatchPlanDate((prev) => prev || nextSess.defaultSchedule.planOnlineDate || '');
          setBatchPriorityId((prev) => prev || nextSess.defaultSchedule.priority?.id || 'medium');
          setBatchCategoryId((prev) => prev || nextSess.defaultSchedule.category?.id || 'requirement');
        }
      }, []);

      const ensureTeamUsers = useCallback(async (teamId) => {
        const cleanId = String(teamId ?? '').trim();
        if (!cleanId) return [];
        try {
          const res = await workbenchApi.listUamTeamUsers(cleanId);
          const list = Array.isArray(res?.items) ? res.items : [];
          setTeamUsersMap((prev) => ({ ...prev, [cleanId]: list }));
          return list;
        } catch {
          return [];
        }
      }, []);

      const handleSearchRemoteUsers = useCallback(async (kw) => {
        try {
          const res = await workbenchApi.searchUamUsers({ search: kw, pageNum: 1, pageSize: 20 });
          return Array.isArray(res?.items) ? res.items : [];
        } catch {
          return [];
        }
      }, []);

      // 初始加载需求拆分上下文与全量分队
      useEffect(() => {
        let cancelled = false;
        async function init() {
          if (!reqId) {
            setError('缺少需求标识，无法启动智能拆分故事工作区');
            setLoading(false);
            return;
          }
          setLoading(true);
          setError('');
          try {
            const [ctxRes, teamsRes] = await Promise.all([
              workbenchApi.getStorySplitContext(reqId, activeTeam?.id ? { teamId: activeTeam.id } : null),
              workbenchApi.listUamTeams().catch(() => ({ items: [] })),
            ]);
            if (cancelled) return;
            if (ctxRes?.options) {
              setOptions({
                categories: ctxRes.options.categories?.length ? ctxRes.options.categories : options.categories,
                priorities: ctxRes.options.priorities?.length ? ctxRes.options.priorities : options.priorities,
              });
              if (ctxRes.session?.defaultSchedule?.team?.id && Array.isArray(ctxRes.options.defaultTeamUsers)) {
                setTeamUsersMap((prev) => ({
                  ...prev,
                  [ctxRes.session.defaultSchedule.team.id]: ctxRes.options.defaultTeamUsers,
                }));
              }
            }
            const loadedTeams = Array.isArray(teamsRes?.items) ? teamsRes.items : [];
            if (loadedTeams.length > 0) {
              setAllTeams(loadedTeams);
            } else if (ctxRes?.session?.defaultSchedule?.team?.id) {
              setAllTeams([ctxRes.session.defaultSchedule.team]);
            }
            syncSessionState(ctxRes.session, { adoptPhase: !target?.step || Boolean(ctxRes.reused) });
          } catch (err) {
            if (!cancelled) {
              setError(err?.message || '加载用户故事拆分上下文失败');
            }
          } finally {
            if (!cancelled) setLoading(false);
          }
        }
        void init();
        return () => {
          cancelled = true;
          for (const t of Object.values(saveTimersRef.current)) {
            clearTimeout(t);
          }
          saveTimersRef.current = {};
        };
      }, [reqId, activeTeam?.id]);

      useEffect(() => {
        if (typeof onStepChange === 'function' && activeStep) {
          onStepChange(activeStep);
        }
      }, [activeStep, onStepChange]);

      // 800ms 差量轮询同步大模型推送的故事摘要/AC/候选修订（模型开始回写时自动切到对应步骤）
      useEffect(() => {
        const sid = session?.sessionId;
        if (!sid || committing) return undefined;
        let stopped = false;
        const timer = setInterval(async () => {
          if (stopped) return;
          try {
            const res = await workbenchApi.getStorygenSession(sid, { sinceSeq: seqRef.current });
            if (!stopped && res?.ok && !res.unchanged && res.session) {
              syncSessionState(res.session, { adoptPhase: false, fromPoll: true });
              setDraftEdits({});
            }
          } catch {
            // 静默忽略单次轮询抖动
          }
        }, 800);
        return () => {
          stopped = true;
          clearInterval(timer);
        };
      }, [session?.sessionId, committing, syncSessionState]);

      const triggerCueWithAutoHide = useCallback((setter, text, anchor = 'step', onSent = null) => {
        const payload = { text, key: `${anchor}-${Date.now()}`, anchor };
        setter(payload);
        if (typeof watchDraftConsumed === 'function') {
          watchDraftConsumed(() => {
            setter((cur) => (cur?.key === payload.key ? null : cur));
            onDismissHandoffTip?.();
            if (typeof onSent === 'function') onSent();
          });
        }
      }, [watchDraftConsumed, onDismissHandoffTip]);

      // 同实例切换 sessionId 或新会话承接进来后若外部传入新 handoffTip，同步激活按钮旁提示
      useEffect(() => {
        const cleanTip = String(handoffTip ?? '').trim();
        if (!cleanTip) return;
        setStepCue((prev) => (prev?.text === cleanTip ? prev : {
          text: cleanTip,
          key: `handoff-${Date.now()}`,
          anchor: activeStep === 'skeleton' ? 'to_ac_detail' : 'to_skeleton',
        }));
      }, [handoffTip]);

      // 统一监听 stepCue 对应的左侧发送动作：发送后自动收起悬浮气泡并在底部悬浮条内切出轻量等待提示
      useEffect(() => {
        if (!stepCue || typeof watchDraftConsumed !== 'function') return undefined;
        const capturedKey = stepCue.key;
        const anchor = stepCue.anchor;
        return watchDraftConsumed(() => {
          setStepCue((cur) => (cur?.key === capturedKey ? null : cur));
          onDismissHandoffTip?.();
          if (anchor === 'to_skeleton' || anchor === 'to_ac_detail') {
            setSentWaitingLabel('已发送，等待响应后自动进入下一步...');
          } else {
            setSentWaitingLabel('已发送，等待模型响应...');
          }
        });
      }, [stepCue?.key, watchDraftConsumed, onDismissHandoffTip]);

      const patchContext = useCallback(async (patch) => {
        if (!session?.sessionId) return;
        try {
          const res = await workbenchApi.updateStorygenContext(session.sessionId, patch);
          if (res?.session) syncSessionState(res.session);
        } catch (err) {
          setError(err?.message || '保存拆分配置失败');
        }
      }, [session?.sessionId, syncSessionState]);

      const handleStepTransition = async (action, cueAnchor) => {
        if (!session?.sessionId) return;
        setBusy(true);
        setError('');
        setSentWaitingLabel('');
        try {
          const res = await workbenchApi.buildStorygenStepTransition(session.sessionId, { action });
          if (res?.session) {
            // 严禁在用户尚未点击左侧发送前提前跳步；停留在当前页展示按钮旁引导，待模型回写后由轮询自动切步
            syncSessionState(res.session, { adoptPhase: false });
          }
          if (res?.prompt && typeof onDeliverDraft === 'function') {
            const labelMap = {
              to_skeleton: '生成故事摘要',
              to_ac_detail: '逐个细化 AC',
              egm_review: '金鱼审故事',
              egm_review_skeleton: '金鱼审摘要',
              egm_review_ac: '金鱼审 AC',
            };
            const tip = `「${labelMap[action] || '拆分任务'}」已填入左侧对话框，请点击发送`;
            const shouldOpenNew = action === 'to_skeleton' && Boolean(useNewSession && canOpenNewSession);
            await onDeliverDraft(
              { prompt: res.prompt },
              [],
              {
                openNewSession: shouldOpenNew,
                openDocgenWorkspace: false,
                subTab: 'reqs',
                storySplitTarget: shouldOpenNew
                  ? {
                    requirementId: session.requirementId,
                    requirementNo: session.requirementNo,
                    requirementName: session.requirementName,
                    step: 'context',
                  }
                  : null,
                handoffTip: tip,
              },
            );
            setStepCue({ text: tip, key: `${cueAnchor || action}-${Date.now()}`, anchor: cueAnchor || action });
          }
        } catch (err) {
          setError(err?.message || '生成提示词失败');
        } finally {
          setBusy(false);
        }
      };

      const scheduleStorySave = useCallback((storyKey, fieldPatch) => {
        if (!sessionIdRef.current) return;
        setDraftEdits((prev) => ({
          ...prev,
          [storyKey]: { ...(prev[storyKey] || {}), ...fieldPatch },
        }));
        if (saveTimersRef.current[storyKey]) {
          clearTimeout(saveTimersRef.current[storyKey]);
        }
        saveTimersRef.current[storyKey] = setTimeout(async () => {
          delete saveTimersRef.current[storyKey];
          try {
            const res = await workbenchApi.saveManualStorygenStory(sessionIdRef.current, storyKey, fieldPatch);
            if (res?.session) syncSessionState(res.session);
          } catch (err) {
            setError(err?.message || '保存故事修改失败');
          }
        }, 350);
      }, [syncSessionState]);

      const saveStoryImmediate = useCallback(async (storyKey, fieldPatch) => {
        if (!sessionIdRef.current) return;
        if (saveTimersRef.current[storyKey]) {
          clearTimeout(saveTimersRef.current[storyKey]);
          delete saveTimersRef.current[storyKey];
        }
        try {
          const res = await workbenchApi.saveManualStorygenStory(sessionIdRef.current, storyKey, fieldPatch);
          if (res?.session) syncSessionState(res.session);
        } catch (err) {
          setError(err?.message || '保存故事修改失败');
        }
      }, [syncSessionState]);

      const handleAddStory = async () => {
        if (!session?.sessionId) return;
        setBusy(true);
        try {
          const res = await workbenchApi.addManualStorygenStory(session.sessionId, {});
          if (res?.session) syncSessionState(res.session);
        } catch (err) {
          setError(err?.message || '新增用户故事失败');
        } finally {
          setBusy(false);
        }
      };

      const handleRemoveStory = async (storyKey) => {
        if (!session?.sessionId) return;
        try {
          const res = await workbenchApi.removeStorygenStory(session.sessionId, storyKey);
          if (res?.session) syncSessionState(res.session);
        } catch (err) {
          setError(err?.message || '删除用户故事失败');
        }
      };

      const handleUploadSingleAcImage = async (storyKey, file) => {
        if (!sessionIdRef.current || !file) return null;
        setError('');
        try {
          const res = await workbenchApi.uploadStorygenImage(sessionIdRef.current, storyKey, {
            file,
            fileName: file.name || `ac-screenshot-${Date.now()}.png`,
          });
          if (res?.session) {
            syncSessionState(res.session);
          }
          return res?.image || null;
        } catch (err) {
          setError(err?.message || '添加 AC 配图失败');
          return null;
        }
      };

      const handleRemoveAcImage = async (storyKey, imageId) => {
        if (!sessionIdRef.current) return;
        try {
          const res = await workbenchApi.removeStorygenImage(sessionIdRef.current, storyKey, imageId);
          if (res?.session) syncSessionState(res.session);
        } catch (err) {
          setError(err?.message || '删除 AC 配图失败');
        }
      };

      const handleRegenerateStory = async (storyKey, mode) => {
        if (!session?.sessionId) return;
        setBusy(true);
        setError('');
        try {
          const res = await workbenchApi.buildStorygenStoryAction(session.sessionId, {
            storyKey,
            mode,
            instruction: regenInstruction,
          });
          if (res?.prompt && typeof onDeliverDraft === 'function') {
            const tip = '「重新生成」已填入左侧对话框，请点击发送';
            await onDeliverDraft({ prompt: res.prompt }, [], { openNewSession: false, handoffTip: '', suppressRootTip: true });
            triggerCueWithAutoHide(setRegenCue, tip, `${mode}:${storyKey}`);
          }
        } catch (err) {
          setError(err?.message || '生成改写提示词失败');
        } finally {
          setBusy(false);
        }
      };

      const handleApplyRevision = async (storyKey) => {
        if (!session?.sessionId) return;
        try {
          const res = await workbenchApi.applyStorygenRevision(session.sessionId, storyKey);
          if (res?.session) syncSessionState(res.session);
          setDraftEdits((prev) => {
            const next = { ...prev };
            delete next[storyKey];
            return next;
          });
          onNotice?.('已用候选版本替换该用户故事');
        } catch (err) {
          setError(err?.message || '替换候选版本失败');
        }
      };

      const handleDismissRevision = async (storyKey) => {
        if (!session?.sessionId) return;
        try {
          const res = await workbenchApi.dismissStorygenRevision(session.sessionId, storyKey);
          if (res?.session) syncSessionState(res.session);
        } catch {
          // 忽略关闭失败
        }
      };

      const handleCopyRevision = (rev) => {
        const text = [rev?.summary, rev?.acText].filter(Boolean).join('\n\n');
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(text).then(() => onNotice?.('已复制候选内容'));
        } else {
          onNotice?.('请直接选中下方候选内容复制');
        }
      };

      const handleBatchApply = async () => {
        if (!session?.sessionId) return;
        setBusy(true);
        setError('');
        try {
          const pickedTeam = allTeams.find((t) => t.id === batchTeamId)
            || (session.defaultSchedule?.team?.id === batchTeamId ? session.defaultSchedule.team : null);
          const pickedPriority = options.priorities.find((p) => p.id === batchPriorityId) || null;
          const pickedCategory = options.categories.find((c) => c.id === batchCategoryId) || null;
          const body = {};
          if (batchPlanDate) body.planOnlineDate = batchPlanDate;
          if (pickedTeam) body.team = pickedTeam;
          if (batchManager?.loginCode) body.manager = batchManager;
          if (pickedPriority) body.priority = pickedPriority;
          if (pickedCategory) body.category = pickedCategory;
          const res = await workbenchApi.batchAssignStorygenSchedule(session.sessionId, body);
          if (res?.session) syncSessionState(res.session);
          onNotice?.(`已批量应用排期与人员设置到 ${res?.updatedCount ?? 0} 条待建故事`);
        } catch (err) {
          setError(err?.message || '批量应用设置失败');
        } finally {
          setBusy(false);
        }
      };

      const handleCommit = async ({ retryFailedOnly = false } = {}) => {
        if (!session?.sessionId) return;
        setCommitting(true);
        setError('');
        try {
          const storyKeys = retryFailedOnly
            ? (session.stories || []).filter((s) => s.selected !== false && s.commitStatus === 'failed').map((s) => s.storyKey)
            : [];
          const res = await workbenchApi.commitStorygenSession(session.sessionId, storyKeys.length ? { storyKeys } : {});
          if (res?.session) syncSessionState(res.session);
          if (res?.createdCount > 0) {
            onStoriesCommitted?.();
          }
          if (res?.failedCount > 0) {
            setError(`已创建 ${res.createdCount} 条，失败 ${res.failedCount} 条，请修正失败卡片后重试。`);
          } else {
            onNotice?.(`已成功在 DOP 创建 ${res?.createdCount ?? 0} 个用户故事`);
          }
        } catch (err) {
          setError(err?.message || '批量创建用户故事失败');
        } finally {
          setCommitting(false);
        }
      };

      const mergedStoryValue = (st, field) => {
        const buf = draftEdits[st.storyKey];
        if (buf && buf[field] !== undefined) return buf[field];
        return st[field] ?? '';
      };

      const handleSelectStep = (stepKey) => {
        if (!session) return;
        const gates = session.gates || {};
        if (stepKey === 'skeleton' && !gates.canEnterStep2) {
          setError('请先在 STEP 1 至少选择 1 条需求条目，或切换为「按需求内容与已有故事补拆」模式。');
          return;
        }
        if (stepKey === 'ac_detail' && !gates.canEnterStep3) {
          setError('请先在 STEP 2 确认至少 1 条无重名故事摘要，再进入 STEP 3 细化 AC。');
          return;
        }
        if (stepKey === 'schedule_commit' && !gates.canEnterStep4) {
          setError('请先在 STEP 3 完成全部勾选故事的 AC（有效字数 ≥ 11 字且无重名），再进入 STEP 4 排期落库。');
          return;
        }
        setError('');
        setActiveStep(stepKey);
      };

      if (loading) {
        return h(
          'div',
          { className: 'heluo-wb-ss-wrap', 'data-testid': 'wb-story-split-workspace' },
          h(LoadingBar, { text: '正在加载需求条目、已有故事与分队上下文...', testId: 'wb-ss-loading' }),
        );
      }

      if (!session) {
        return h(
          'div',
          { className: 'heluo-wb-ss-wrap', 'data-testid': 'wb-story-split-workspace' },
          h(
            'div',
            { className: 'heluo-wb-ss-card err' },
            h('div', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--wb-red)' } }, error || '无法初始化拆分工作区'),
            h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: onBack }, '‹ 返回需求列表'),
          ),
        );
      }

      const gates = session.gates || {};
      const counts = session.counts || {};
      const availableItems = Array.isArray(session.availableReqItems) ? session.availableReqItems : [];
      const unlinkedItems = availableItems.filter((it) => !it.linked);
      const selectedItemSet = new Set(session.selectedReqItemIds || []);
      const visibleReqItems = availableItems.filter((it) => {
        if (onlyUnlinkedItems && it.linked) return false;
        const kw = itemFilter.trim().toLowerCase();
        if (!kw) return true;
        return String(it.name || '').toLowerCase().includes(kw) || String(it.code || '').toLowerCase().includes(kw);
      });

      const renderStep1 = () => h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '10px' }, 'data-testid': 'wb-ss-step-context' },
        h(
          'div',
          { className: 'heluo-wb-ss-card' },
          h('div', { style: { fontSize: '12.5px', fontWeight: 700, color: 'var(--wb-text)' } }, '选择拆分依据'),
          h(
            'div',
            { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
            h(
              'button',
              {
                type: 'button',
                className: `heluo-wb-btn-sm${session.mode === 'req_items' ? ' solid' : ''}`,
                'data-testid': 'wb-ss-mode-items',
                onClick: () => void patchContext({ mode: 'req_items' }),
              },
              `按需求条目拆分（未关联 ${unlinkedItems.length} / 共 ${availableItems.length}）`,
            ),
            h(
              'button',
              {
                type: 'button',
                className: `heluo-wb-btn-sm${session.mode === 'req_content' ? ' solid' : ''}`,
                'data-testid': 'wb-ss-mode-content',
                onClick: () => void patchContext({ mode: 'req_content' }),
              },
              '按需求内容与已有故事补拆',
            ),
          ),
          session.mode === 'req_items'
            ? (
              availableItems.length === 0
                ? h(
                  'div',
                  { className: 'heluo-wb-banner heluo-wb-banner-warn', style: { margin: 0 } },
                  h('span', null, '当前需求在需求平台暂无需求条目，建议切换为「按需求内容与已有故事补拆」。'),
                  h(
                    'button',
                    { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => void patchContext({ mode: 'req_content' }) },
                    '立即切换',
                  ),
                )
                : h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  h(
                    'div',
                    { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
                    h('input', {
                      type: 'search',
                      className: 'heluo-wb-input',
                      style: { flex: 1, minWidth: '140px', height: '28px' },
                      placeholder: '过滤需求条目编号或名称...',
                      value: itemFilter,
                      onChange: (e) => setItemFilter(e.target.value),
                    }),
                    h(
                      'label',
                      { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11.5px', color: 'var(--wb-text-sub)' } },
                      h('input', {
                        type: 'checkbox',
                        checked: onlyUnlinkedItems,
                        onChange: (e) => setOnlyUnlinkedItems(e.target.checked),
                      }),
                      '仅看未关联',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-btn-sm',
                        onClick: () => void patchContext({ selectedReqItemIds: unlinkedItems.map((it) => it.id || it.initId || it.code) }),
                      },
                      '全选未关联',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-btn-sm',
                        onClick: () => void patchContext({ selectedReqItemIds: [] }),
                      },
                      '清空',
                    ),
                  ),
                  h(
                    'div',
                    { className: 'heluo-wb-ss-list', 'data-testid': 'wb-ss-reqitems-list' },
                    visibleReqItems.map((it) => {
                      const key = it.id || it.initId || it.code;
                      const checked = selectedItemSet.has(key);
                      return h(
                        'label',
                        { key, className: `heluo-wb-ss-checkrow${it.linked ? ' linked' : ''}` },
                        h('input', {
                          type: 'checkbox',
                          checked,
                          onChange: (e) => {
                            const next = new Set(selectedItemSet);
                            if (e.target.checked) next.add(key);
                            else next.delete(key);
                            void patchContext({ selectedReqItemIds: [...next] });
                          },
                        }),
                        h(
                          'div',
                          { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' } },
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' } },
                            h('span', { style: { fontWeight: 600 } }, it.name),
                            it.code ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, it.code) : null,
                            it.linked
                              ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-amber' }, `已关联 ${it.linkedStoryCode || '故事'}`)
                              : h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, '未关联'),
                          ),
                          it.linked && it.linkedStoryName
                            ? h('span', { style: { fontSize: '11px', color: 'var(--wb-text-muted)' } }, `关联故事：${it.linkedStoryName}`)
                            : null,
                        ),
                      );
                    }),
                  ),
                  h('div', { style: { fontSize: '11.5px', color: 'var(--wb-text-sub)' } }, `已选 ${selectedItemSet.size} 条需求条目（模型将读取所选条目正文，不再仅看标题）`),
                )
            )
            : h(
              'div',
              { style: { fontSize: '12px', color: 'var(--wb-text-sub)', lineHeight: 1.5 } },
              '将结合需求背景、需求描述、下方勾选的参考文档附件，并自动对比需求下全部已有用户故事，仅补拆尚未覆盖的剩余故事。',
            ),
        ),
        // 参考文档与已有故事摘要
        h(
          'div',
          { className: 'heluo-wb-ss-card' },
          h(
            'div',
            { className: 'heluo-wb-ss-card-head' },
            h('span', { style: { fontSize: '12px', fontWeight: 700 } }, `已有用户故事（${session.existingStories.length} 条 · 自动去重）`),
            session.existingStories.length > 0
              ? h(
                'button',
                { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => setShowExistingList((v) => !v) },
                showExistingList ? '收起' : '查看已有故事',
              )
              : null,
          ),
          showExistingList && session.existingStories.length > 0
            ? h(
              'div',
              { className: 'heluo-wb-ss-list', style: { maxHeight: '140px' } },
              session.existingStories.map((es) =>
                h(
                  'div',
                  { key: es.id || es.code || es.summary, style: { fontSize: '11.5px', padding: '3px 6px', display: 'flex', gap: '6px', alignItems: 'center' } },
                  es.code ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, es.code) : null,
                  h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: es.summary }, es.summary),
                  es.stateName ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, es.stateName) : null,
                ),
              ),
            )
            : null,
          session.attachments.length > 0
            ? h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '5px', marginTop: '4px' } },
              h('div', { style: { fontSize: '12px', fontWeight: 600 } }, `需求附件参考（共 ${session.attachments.length} 份，可多选）`),
              h(
                'div',
                { className: 'heluo-wb-ss-list', style: { maxHeight: '130px' } },
                session.attachments.map((att) => {
                  const selAtt = (session.selectedAttachmentIds || []).includes(att.id);
                  return h(
                    'label',
                    { key: att.id, className: 'heluo-wb-ss-checkrow' },
                    h('input', {
                      type: 'checkbox',
                      checked: selAtt,
                      onChange: (e) => {
                        const next = new Set(session.selectedAttachmentIds || []);
                        if (e.target.checked) next.add(att.id);
                        else next.delete(att.id);
                        void patchContext({ selectedAttachmentIds: [...next] });
                      },
                    }),
                    h('span', { style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: att.fileName }, att.fileName),
                  );
                }),
              ),
            )
            : null,
        ),
        // 拆分数与补充要求
        h(
          'div',
          { className: 'heluo-wb-ss-card' },
          h('div', { style: { fontSize: '12px', fontWeight: 700 } }, '拆分数量与补充说明'),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h(
              'label',
              { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px' } },
              h('input', {
                type: 'radio',
                name: 'wb-ss-count-mode',
                checked: session.targetCountMode !== 'fixed',
                onChange: () => void patchContext({ targetCountMode: 'auto' }),
              }),
              '由 AI 自动推荐数量',
            ),
            h(
              'label',
              { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px' } },
              h('input', {
                type: 'radio',
                name: 'wb-ss-count-mode',
                checked: session.targetCountMode === 'fixed',
                onChange: () => void patchContext({ targetCountMode: 'fixed' }),
              }),
              '指定拆分为',
            ),
            session.targetCountMode === 'fixed'
              ? h('input', {
                type: 'number',
                min: 1,
                max: 15,
                className: 'heluo-wb-input',
                style: { width: '64px', height: '26px', textAlign: 'center' },
                'data-testid': 'wb-ss-target-count',
                value: session.targetCount,
                onChange: (e) => void patchContext({ targetCount: Number(e.target.value) || 1 }),
              })
              : null,
            session.targetCountMode === 'fixed' ? h('span', { style: { fontSize: '12px' } }, '个用户故事') : null,
          ),
          h('textarea', {
            className: 'heluo-wb-textarea',
            rows: 2,
            placeholder: '可选：补充拆分偏好，例如「按查询与配置拆开」「前后端不拆分，按端到端用户价值拆分」...',
            value: session.extraInstruction || '',
            onChange: (e) => void patchContext({ extraInstruction: e.target.value }),
          }),
        ),
        // 底部悬浮栏（与需求文档工作区统一：发送前引导与发送后等待均紧贴操作按钮左侧原位切换，不另占一行）
        h(
          'div',
          { className: 'heluo-wb-ss-foot' },
          h(
            'div',
            { className: 'heluo-wb-ss-foot-row' },
            h(
              'div',
              { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: onBack }, '‹ 返回'),
              h(
                'label',
                { className: `heluo-wb-new-sess-opt${canOpenNewSession ? '' : ' disabled'}` },
                h('input', {
                  type: 'checkbox',
                  'data-testid': 'wb-ss-new-session-checkbox',
                  checked: Boolean(useNewSession && canOpenNewSession),
                  disabled: !canOpenNewSession || busy,
                  onChange: (e) => setUseNewSession(Boolean(e?.target?.checked)),
                }),
                h('span', null, '开启新会话'),
              ),
            ),
            h(
              'div',
              { style: { position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '6px' } },
              stepCue?.anchor === 'to_skeleton'
                ? h(DraftHandoffCue, { text: stepCue.text, pulseKey: stepCue.key, floating: true, placement: 'left', onDismiss: () => setStepCue(null) })
                : (sentWaitingLabel && activeStep === 'context'
                  ? h(DraftHandoffCue, { text: sentWaitingLabel, testId: 'wb-ss-awaiting-model', floating: true, placement: 'left', variant: 'waiting' })
                  : null),
              session.stories.length > 0
                ? h(
                  'button',
                  { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => handleSelectStep('skeleton') },
                  `查看已有摘要 (${session.stories.length})`,
                )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm solid',
                  'data-testid': 'wb-ss-to-skeleton-btn',
                  disabled: busy || !gates.canEnterStep2,
                  onClick: () => void handleStepTransition('to_skeleton', 'to_skeleton'),
                },
                busy ? '准备中...' : (stepCue?.anchor === 'to_skeleton' ? '已填入左侧，请点击发送' : '生成故事摘要 →'),
              ),
            ),
          ),
        ),
      );

      const renderStep2 = () => h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '9px' }, 'data-testid': 'wb-ss-step-skeleton' },
        session.progress?.syncing
          ? h(LoadingBar, { text: session.progress.stepLabel || '正在同步故事摘要...', compact: true })
          : null,
        session.egmReview?.skeletonStatus === 'done'
          ? h(
            'div',
            { className: 'heluo-wb-banner', style: { margin: 0 }, 'data-testid': 'wb-ss-egm-skeleton-banner' },
            `🐟 金鱼已审摘要（发现 ${session.egmReview.findingsCount} 项建议）：${session.egmReview.summary}`,
          )
          : null,
        session.uncoveredReqItems?.length > 0
          ? h(
            'div',
            { className: 'heluo-wb-banner heluo-wb-banner-warn', style: { margin: 0 } },
            `提示：仍有 ${session.uncoveredReqItems.length} 条已选需求条目尚未分配到故事：${session.uncoveredReqItems.slice(0, 4).map((i) => i.name).join('、')}`,
          )
          : null,
        session.overlaps?.length > 0
          ? h(
            'div',
            { className: 'heluo-wb-banner', style: { margin: 0 } },
            `去重提醒：${session.overlaps.join('；')}`,
          )
          : null,
        session.stories.length === 0
          ? h(
            'div',
            { className: 'heluo-wb-ss-card', style: { alignItems: 'center', padding: '18px 12px', textAlign: 'center' } },
            h('div', { style: { fontSize: '12.5px', color: 'var(--wb-text-sub)' } }, '等待左侧对话发送指令后自动同步故事摘要，也可以手动添加空白故事卡片。'),
            h(
              'div',
              { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' } },
              h('button', { type: 'button', className: 'heluo-wb-btn-sm solid', disabled: busy, onClick: () => void handleStepTransition('to_skeleton', 'to_skeleton_retry') }, '重新填充摘要提示词'),
              h('button', { type: 'button', className: 'heluo-wb-btn-sm', disabled: busy, onClick: () => void handleAddStory() }, '+ 手动新增故事'),
            ),
          )
          : session.stories.map((st, idx) => {
            const skIssues = st.validation?.skeletonIssues || [];
            const locked = st.commitStatus === 'created';
            const skRevision = st.pendingRevision && st.pendingRevision.targetStage !== 'ac_detail'
              ? st.pendingRevision
              : null;
            const showSkRegen = regenOpenKey === `skeleton:${st.storyKey}` || Boolean(skRevision);
            const skRevTab = revTabByKey[`skeleton:${st.storyKey}`] || 'candidate';
            return h(
              'div',
              {
                key: st.storyKey,
                className: `heluo-wb-ss-card${locked ? ' created' : (skIssues.length ? ' err' : '')}`,
                'data-testid': `wb-ss-skeleton-card-${st.storyKey}`,
              },
              h(
                'div',
                { className: 'heluo-wb-ss-card-head' },
                h(
                  'label',
                  { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 700 } },
                  h('input', {
                    type: 'checkbox',
                    checked: st.selected !== false,
                    disabled: locked,
                    onChange: (e) => void saveStoryImmediate(st.storyKey, { selected: e.target.checked }),
                  }),
                  `故事 #${idx + 1}`,
                  locked ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-green' }, `已创建 ${st.createdStoryCode}`) : null,
                ),
                h(
                  'div',
                  { style: { display: 'inline-flex', gap: '5px' } },
                  !locked
                    ? h(
                      'button',
                      {
                        type: 'button',
                        className: `heluo-wb-btn-sm${regenOpenKey === `skeleton:${st.storyKey}` ? ' primary' : ''}`,
                        'data-testid': `wb-ss-regen-sk-btn-${st.storyKey}`,
                        onClick: () => {
                          const targetKey = `skeleton:${st.storyKey}`;
                          setRegenOpenKey((cur) => (cur === targetKey ? '' : targetKey));
                          setRegenInstruction('');
                        },
                      },
                      '重新生成',
                    )
                    : null,
                  !locked
                    ? h(
                      'button',
                      { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => void handleRemoveStory(st.storyKey) },
                      '删除',
                    )
                    : null,
                ),
              ),
              showSkRegen
                ? h(
                  'div',
                  { className: 'heluo-wb-dg-regen-panel', 'data-testid': `wb-ss-regen-sk-panel-${st.storyKey}` },
                  h(
                    'div',
                    { className: 'heluo-wb-dg-regen-head' },
                    h('span', null, '重新生成该故事摘要（仅调摘要，不生成 AC）'),
                    h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => setRegenOpenKey('') }, '收起'),
                  ),
                  h('input', {
                    type: 'text',
                    className: 'heluo-wb-input',
                    placeholder: '输入调整建议（如：缩小范围、合并某子功能、突出岗位职责）...',
                    value: regenInstruction,
                    onChange: (e) => setRegenInstruction(e.target.value),
                  }),
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' } },
                    regenCue?.anchor === `regenerate_skeleton:${st.storyKey}`
                      ? h(DraftHandoffCue, { text: regenCue.text, pulseKey: regenCue.key, floating: false, onDismiss: () => setRegenCue(null) })
                      : null,
                    h(
                      'button',
                      { type: 'button', className: 'heluo-wb-btn-sm solid', disabled: busy, onClick: () => void handleRegenerateStory(st.storyKey, 'regenerate_skeleton') },
                      '生成候选摘要',
                    ),
                  ),
                  skRevision
                    ? h(
                      'div',
                      { className: 'heluo-wb-dg-regen-box', 'data-testid': `wb-ss-sk-revision-box-${st.storyKey}` },
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' } },
                        h('span', { style: { fontSize: '11.5px', fontWeight: 700, color: 'var(--wb-blue)' } }, `候选摘要${skRevision.notes ? ` · ${skRevision.notes}` : ''}`),
                        h(
                          'div',
                          { className: 'heluo-wb-rev-tabs', role: 'tablist' },
                          h(
                            'button',
                            {
                              type: 'button',
                              role: 'tab',
                              'aria-selected': skRevTab === 'candidate',
                              className: `heluo-wb-rev-tab${skRevTab === 'candidate' ? ' active' : ''}`,
                              onClick: () => setRevTabByKey((prev) => ({ ...prev, [`skeleton:${st.storyKey}`]: 'candidate' })),
                            },
                            '候选版本',
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              role: 'tab',
                              'aria-selected': skRevTab === 'current',
                              className: `heluo-wb-rev-tab${skRevTab === 'current' ? ' active' : ''}`,
                              onClick: () => setRevTabByKey((prev) => ({ ...prev, [`skeleton:${st.storyKey}`]: 'current' })),
                            },
                            '当前原文',
                          ),
                        ),
                      ),
                      skRevTab === 'candidate'
                        ? h(
                          'div',
                          { className: 'heluo-wb-dg-regen-result' },
                          `标题：${skRevision.summary || st.summary}\n`
                            + (skRevision.descAsA ? `作为：${skRevision.descAsA}\n` : '')
                            + (skRevision.descIWant ? `我想要：${skRevision.descIWant}\n` : '')
                            + (skRevision.descSoThat ? `以便于：${skRevision.descSoThat}\n` : '')
                            + (skRevision.scopeBrief ? `说明：${skRevision.scopeBrief}` : ''),
                        )
                        : h(
                          'div',
                          { className: 'heluo-wb-dg-regen-result' },
                          `标题：${st.summary || '—'}\n`
                            + (st.descAsA ? `作为：${st.descAsA}\n` : '')
                            + (st.descIWant ? `我想要：${st.descIWant}\n` : '')
                            + (st.descSoThat ? `以便于：${st.descSoThat}\n` : '')
                            + (st.scopeBrief ? `说明：${st.scopeBrief}` : ''),
                        ),
                      h(
                        'div',
                        { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px' } },
                        h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => void handleDismissRevision(st.storyKey) }, '弃用'),
                        h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => handleCopyRevision(skRevision) }, '复制'),
                        h('button', { type: 'button', className: 'heluo-wb-btn-sm solid', onClick: () => void handleApplyRevision(st.storyKey) }, '替换原文'),
                      ),
                    )
                    : null,
                )
                : null,
              h(
                'div',
                { className: 'heluo-wb-ss-field' },
                h('label', null, '用户故事标题（同需求不可重名，≤500字）'),
                h('input', {
                  type: 'text',
                  className: 'heluo-wb-input',
                  disabled: locked,
                  'data-testid': `wb-ss-title-${st.storyKey}`,
                  value: mergedStoryValue(st, 'summary'),
                  onChange: (e) => scheduleStorySave(st.storyKey, { summary: e.target.value }),
                }),
              ),
              h(
                'div',
                { className: 'heluo-wb-ss-row' },
                h(
                  'div',
                  { className: 'heluo-wb-ss-field' },
                  h('label', null, '作为'),
                  h('input', {
                    type: 'text',
                    className: 'heluo-wb-input',
                    disabled: locked,
                    value: mergedStoryValue(st, 'descAsA'),
                    onChange: (e) => scheduleStorySave(st.storyKey, { descAsA: e.target.value }),
                  }),
                ),
                h(
                  'div',
                  { className: 'heluo-wb-ss-field' },
                  h('label', null, '我想要'),
                  h('input', {
                    type: 'text',
                    className: 'heluo-wb-input',
                    disabled: locked,
                    value: mergedStoryValue(st, 'descIWant'),
                    onChange: (e) => scheduleStorySave(st.storyKey, { descIWant: e.target.value }),
                  }),
                ),
              ),
              h(
                'div',
                { className: 'heluo-wb-ss-field' },
                h('label', null, '以便于'),
                h('input', {
                  type: 'text',
                  className: 'heluo-wb-input',
                  disabled: locked,
                  value: mergedStoryValue(st, 'descSoThat'),
                  onChange: (e) => scheduleStorySave(st.storyKey, { descSoThat: e.target.value }),
                }),
              ),
              h(
                'div',
                { className: 'heluo-wb-ss-draft-zone', 'data-testid': `wb-ss-scope-zone-${st.storyKey}` },
                h(
                  'div',
                  { className: 'heluo-wb-ss-field' },
                  h(
                    'div',
                    { className: 'heluo-wb-ss-field-head' },
                    h('label', null, '用户故事说明'),
                    h('span', { className: 'heluo-wb-ss-field-hint' }, '不直接入库，下一步将细化为验收标准 AC'),
                  ),
                  h('textarea', {
                    className: 'heluo-wb-textarea',
                    rows: 2,
                    disabled: locked,
                    placeholder: '列出本故事包含的核心要点与边界，下一步将据此细化为用户故事验收标准 AC...',
                    value: mergedStoryValue(st, 'scopeBrief'),
                    onChange: (e) => scheduleStorySave(st.storyKey, { scopeBrief: e.target.value }),
                  }),
                ),
              ),
              st.reqItems?.length > 0
                ? h(
                  'div',
                  { style: { display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center' } },
                  h('span', { style: { fontSize: '11px', color: 'var(--wb-text-sub)' } }, '关联条目：'),
                  st.reqItems.map((ri) =>
                    h('span', { key: ri.id || ri.code, className: 'heluo-wb-tag heluo-wb-tag-blue' }, `${ri.code || ''} ${ri.name}`.trim()),
                  ),
                )
                : null,
              skIssues.length > 0
                ? h('div', { className: 'heluo-wb-ss-err-list' }, skIssues.map((iss, i) => h('div', { key: i }, `• ${iss.message}`)))
                : null,
            );
          }),
        h(
          'div',
          { className: 'heluo-wb-ss-foot' },
          h(
            'div',
            { className: 'heluo-wb-ss-foot-row' },
            h(
              'div',
              { style: { display: 'inline-flex', gap: '6px', flexWrap: 'wrap' } },
              h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => setActiveStep('context') }, '← 上一步'),
              h('button', { type: 'button', className: 'heluo-wb-btn-sm', disabled: busy, onClick: () => void handleAddStory() }, '+ 新增故事'),
            ),
            h(
              'div',
              { style: { position: 'relative', display: 'inline-flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
              stepCue?.anchor === 'to_ac_detail' || stepCue?.anchor === 'egm_review_skeleton'
                ? h(DraftHandoffCue, { text: stepCue.text, pulseKey: stepCue.key, floating: true, placement: 'left', onDismiss: () => setStepCue(null) })
                : (sentWaitingLabel && activeStep === 'skeleton'
                  ? h(DraftHandoffCue, { text: sentWaitingLabel, testId: 'wb-ss-awaiting-model', floating: true, placement: 'left', variant: 'waiting' })
                  : null),
              h(
                'span',
                { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm',
                    'data-testid': 'wb-ss-egm-btn',
                    disabled: busy || counts.selectedCount === 0,
                    onClick: () => void handleStepTransition('egm_review_skeleton', 'egm_review_skeleton'),
                  },
                  '🐟 金鱼审摘要',
                ),
                h(InlineHelpTip, {
                  title: '🐟 金鱼审摘要说明',
                  body: '自动毫秒导出当前待建故事摘要与原需求/已有故事快照，通过 /egm-review 派发零上下文独立金鱼视角检查：是否漏掉未关联条目、是否与已有故事重叠、INVEST 粒度是否合理；本阶段不苛责尚未编写的 AC。',
                  placement: 'up',
                  testId: 'wb-ss-egm-skeleton-help',
                }),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm solid',
                  'data-testid': 'wb-ss-to-ac-btn',
                  disabled: busy || !gates.canEnterStep3,
                  onClick: () => void handleStepTransition('to_ac_detail', 'to_ac_detail'),
                },
                busy ? '准备中...' : (stepCue?.anchor === 'to_ac_detail' ? '已填入左侧，请点击发送' : `逐个细化 AC (${counts.selectedCount}) →`),
              ),
            ),
          ),
        ),
      );

      const renderStep3 = () => {
        const selectedStories = session.stories.filter((s) => s.selected !== false);
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '9px' }, 'data-testid': 'wb-ss-step-ac' },
          session.progress?.syncing
            ? h(LoadingBar, { text: session.progress.stepLabel || `正在细化 AC（${counts.acReadyCount}/${counts.selectedCount}）...`, compact: true })
            : null,
          session.egmReview?.acStatus === 'done' || (session.egmReview?.status === 'done' && session.egmReview?.skeletonStatus !== 'done')
            ? h(
              'div',
              { className: 'heluo-wb-banner', style: { margin: 0 }, 'data-testid': 'wb-ss-egm-ac-banner' },
              `🐟 金鱼已审 AC（发现 ${session.egmReview.findingsCount} 项建议）：${session.egmReview.summary}`,
            )
            : null,
          selectedStories.map((st, idx) => {
            const acIssues = st.validation?.acIssues || [];
            const locked = st.commitStatus === 'created';
            const acVal = mergedStoryValue(st, 'acText');
            const acImgs = Array.isArray(st.acImages) ? st.acImages : [];
            const liveLen = String(acVal || '').replace(/\[\[IMG:[a-zA-Z0-9_-]+\]\]/gu, '').replace(/\s+/gu, '').length + acImgs.length;
            const acRevision = st.pendingRevision && st.pendingRevision.targetStage === 'ac_detail'
              ? st.pendingRevision
              : null;
            const showAcRegen = regenOpenKey === `ac:${st.storyKey}` || Boolean(acRevision);
            const acRevTab = revTabByKey[`ac:${st.storyKey}`] || 'candidate';
            return h(
              'div',
              {
                key: st.storyKey,
                className: `heluo-wb-ss-card${locked ? ' created' : (acIssues.length ? ' err' : '')}`,
                'data-testid': `wb-ss-ac-card-${st.storyKey}`,
              },
              h(
                'div',
                { className: 'heluo-wb-ss-card-head' },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flex: 1 } },
                  h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, `#${idx + 1}`),
                  h('strong', { style: { fontSize: '12.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: st.summary }, st.summary || '未命名故事'),
                ),
                h(
                  'div',
                  { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                  h('span', { className: `heluo-wb-tag ${liveLen >= 11 ? 'heluo-wb-tag-green' : 'heluo-wb-tag-amber'}` }, acImgs.length > 0 ? `${liveLen} 字 · ${acImgs.length} 图` : `${liveLen} 字`),
                  !locked
                    ? h(
                      'button',
                      {
                        type: 'button',
                        className: `heluo-wb-btn-sm${regenOpenKey === `ac:${st.storyKey}` ? ' primary' : ''}`,
                        'data-testid': `wb-ss-regen-ac-btn-${st.storyKey}`,
                        onClick: () => {
                          const targetKey = `ac:${st.storyKey}`;
                          setRegenOpenKey((cur) => (cur === targetKey ? '' : targetKey));
                          setRegenInstruction('');
                        },
                      },
                      '重新生成',
                    )
                    : null,
                ),
              ),
              showAcRegen
                ? h(
                  'div',
                  { className: 'heluo-wb-dg-regen-panel', 'data-testid': `wb-ss-regen-panel-${st.storyKey}` },
                  h(
                    'div',
                    { className: 'heluo-wb-dg-regen-head' },
                    h('span', null, '重新生成该故事 AC'),
                    h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => setRegenOpenKey('') }, '收起'),
                  ),
                  h('input', {
                    type: 'text',
                    className: 'heluo-wb-input',
                    placeholder: '输入细化方向（如：补充并发与失败重试规则、细化字段长度校验）...',
                    value: regenInstruction,
                    onChange: (e) => setRegenInstruction(e.target.value),
                  }),
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' } },
                    regenCue?.anchor === `regenerate_ac:${st.storyKey}`
                      ? h(DraftHandoffCue, { text: regenCue.text, pulseKey: regenCue.key, floating: false, onDismiss: () => setRegenCue(null) })
                      : null,
                    h(
                      'button',
                      { type: 'button', className: 'heluo-wb-btn-sm solid', disabled: busy, onClick: () => void handleRegenerateStory(st.storyKey, 'regenerate_ac') },
                      '生成新 AC 候选',
                    ),
                  ),
                  acRevision
                    ? h(
                      'div',
                      { className: 'heluo-wb-dg-regen-box', 'data-testid': `wb-ss-revision-box-${st.storyKey}` },
                      h(
                        'div',
                        { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap' } },
                        h('span', { style: { fontSize: '11.5px', fontWeight: 700, color: 'var(--wb-blue)' } }, `候选 AC${acRevision.notes ? ` · ${acRevision.notes}` : ''}`),
                        h(
                          'div',
                          { className: 'heluo-wb-rev-tabs', role: 'tablist' },
                          h(
                            'button',
                            {
                              type: 'button',
                              role: 'tab',
                              'aria-selected': acRevTab === 'candidate',
                              className: `heluo-wb-rev-tab${acRevTab === 'candidate' ? ' active' : ''}`,
                              onClick: () => setRevTabByKey((prev) => ({ ...prev, [`ac:${st.storyKey}`]: 'candidate' })),
                            },
                            '候选 AC',
                          ),
                          h(
                            'button',
                            {
                              type: 'button',
                              role: 'tab',
                              'aria-selected': acRevTab === 'current',
                              className: `heluo-wb-rev-tab${acRevTab === 'current' ? ' active' : ''}`,
                              onClick: () => setRevTabByKey((prev) => ({ ...prev, [`ac:${st.storyKey}`]: 'current' })),
                            },
                            '当前 AC',
                          ),
                        ),
                      ),
                      h('div', { className: 'heluo-wb-dg-regen-result' }, acRevTab === 'candidate' ? (acRevision.acText || '') : (acVal || '（当前 AC 为空）')),
                      h(
                        'div',
                        { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px' } },
                        h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => void handleDismissRevision(st.storyKey) }, '弃用'),
                        h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => handleCopyRevision(acRevision) }, '复制'),
                        h(
                          'button',
                          { type: 'button', className: 'heluo-wb-btn-sm solid', 'data-testid': `wb-ss-apply-rev-${st.storyKey}`, onClick: () => void handleApplyRevision(st.storyKey) },
                          '替换原文',
                        ),
                      ),
                    )
                    : null,
                )
                : null,
              st.scopeBrief
                ? h(
                  'div',
                  { className: 'heluo-wb-ss-scope-ref', 'data-testid': `wb-ss-scope-ref-${st.storyKey}` },
                  h('strong', null, '用户故事说明（上一步约定，供对照核验 AC）：'),
                  st.scopeBrief,
                )
                : null,
              h(
                'div',
                { className: 'heluo-wb-ss-field' },
                h('label', null, '验收标准 AC（必填，有效内容 ≥ 11 字，落库时内联图片自动上传至 DOP）'),
                h(UnifiedRichEditor, {
                  htmlValue: mergedStoryValue(st, 'descriptionHtml'),
                  plainValue: acVal,
                  images: acImgs,
                  disabled: locked,
                  busy,
                  testId: `wb-ss-ac-input-${st.storyKey}`,
                  placeholder: '【主流程场景】\n1、场景名：前置「...」；当「...」时；系统「可观测结果」\n【规则与边界】\n2、关键数据口径、默认/可配置策略与不做范围...\n【异常与权限】\n3、失败降级/重试与无权限拒绝行为...（支持直接 Ctrl+V 在光标处贴图）',
                  onUploadImage: (file) => handleUploadSingleAcImage(st.storyKey, file),
                  onRemoveImage: (imageId) => handleRemoveAcImage(st.storyKey, imageId),
                  onChange: ({ descriptionHtml, acText }) => scheduleStorySave(st.storyKey, { descriptionHtml, acText }),
                }),
              ),
              h(
                'details',
                null,
                h('summary', { style: { fontSize: '11.5px', color: 'var(--wb-text-sub)', cursor: 'pointer' } }, '展开补充：作为 / 我想要 / 以便于 / 会计准则（可选）'),
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: '7px', marginTop: '8px' } },
                  h(
                    'div',
                    { className: 'heluo-wb-ss-row' },
                    h(
                      'div',
                      { className: 'heluo-wb-ss-field' },
                      h('label', null, '作为'),
                      h('input', {
                        type: 'text',
                        className: 'heluo-wb-input',
                        placeholder: '如：运营值班人员',
                        disabled: locked,
                        value: mergedStoryValue(st, 'descAsA'),
                        onChange: (e) => scheduleStorySave(st.storyKey, { descAsA: e.target.value }),
                      }),
                    ),
                    h(
                      'div',
                      { className: 'heluo-wb-ss-field' },
                      h('label', null, '我想要'),
                      h('input', {
                        type: 'text',
                        className: 'heluo-wb-input',
                        placeholder: '如：在指标命中阈值时收到站内信与邮件告警',
                        disabled: locked,
                        value: mergedStoryValue(st, 'descIWant'),
                        onChange: (e) => scheduleStorySave(st.storyKey, { descIWant: e.target.value }),
                      }),
                    ),
                  ),
                  h(
                    'div',
                    { className: 'heluo-wb-ss-field' },
                    h('label', null, '以便于'),
                    h('input', {
                      type: 'text',
                      className: 'heluo-wb-input',
                      placeholder: '如：及时发现并处置指标异常',
                      disabled: locked,
                      value: mergedStoryValue(st, 'descSoThat'),
                      onChange: (e) => scheduleStorySave(st.storyKey, { descSoThat: e.target.value }),
                    }),
                  ),
                  h(
                    'div',
                    { className: 'heluo-wb-ss-field' },
                    h(
                      'div',
                      { className: 'heluo-wb-ss-field-head' },
                      h('label', null, '会计准则（选填，≤4000字）'),
                      h('span', { className: 'heluo-wb-ss-field-hint' }, '仅涉及账务/核算分录类故事填写，普通故事留空'),
                    ),
                    h('textarea', {
                      className: 'heluo-wb-textarea',
                      rows: 2,
                      style: { minHeight: '64px' },
                      placeholder: '仅财务记账/科目核算类故事填写；普通业务功能故事请保持留空...',
                      disabled: locked,
                      value: mergedStoryValue(st, 'accountingRule'),
                      onChange: (e) => scheduleStorySave(st.storyKey, { accountingRule: e.target.value }),
                    }),
                  ),
                ),
              ),
              acIssues.length > 0
                ? h('div', { className: 'heluo-wb-ss-err-list' }, acIssues.map((iss, i) => h('div', { key: i }, `• ${iss.message}`)))
                : null,
            );
          }),
          h(
            'div',
            { className: 'heluo-wb-ss-foot' },
            h(
              'div',
              { className: 'heluo-wb-ss-foot-row' },
              h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => setActiveStep('skeleton') }, '← 上一步'),
              h(
                'div',
                { style: { position: 'relative', display: 'inline-flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
                stepCue?.anchor === 'egm_review_ac'
                  ? h(DraftHandoffCue, { text: stepCue.text, pulseKey: stepCue.key, floating: true, placement: 'left', onDismiss: () => setStepCue(null) })
                  : (sentWaitingLabel && activeStep === 'ac_detail'
                    ? h(DraftHandoffCue, { text: sentWaitingLabel, testId: 'wb-ss-awaiting-model', floating: true, placement: 'left', variant: 'waiting' })
                    : null),
                h(
                  'span',
                  { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm',
                      'data-testid': 'wb-ss-egm-ac-btn',
                      disabled: busy || selectedStories.length === 0,
                      onClick: () => void handleStepTransition('egm_review_ac', 'egm_review_ac'),
                    },
                    '🐟 金鱼审 AC',
                  ),
                  h(InlineHelpTip, {
                    title: '🐟 金鱼审 AC 说明',
                    body: '自动毫秒导出全部待建故事的完整 AC 与需求快照，通过 /egm-review 派发零上下文独立盲审员逐条核查可测试性、模糊表述、边界/异常/权限缺口与口径一致性。',
                    placement: 'up',
                    testId: 'wb-ss-egm-ac-help',
                  }),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm solid',
                    'data-testid': 'wb-ss-to-schedule-btn',
                    disabled: !gates.canEnterStep4,
                    onClick: () => handleSelectStep('schedule_commit'),
                  },
                  '下一步：配置排期与人员 →',
                ),
              ),
            ),
          ),
        );
      };

      const renderStep4 = () => {
        const selectedStories = session.stories.filter((s) => s.selected !== false);
        const pendingCommitCount = selectedStories.filter((s) => s.commitStatus !== 'created').length;
        const failedCommitCount = selectedStories.filter((s) => s.commitStatus === 'failed').length;
        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '10px' }, 'data-testid': 'wb-ss-step-schedule' },
          // 顶部批量应用工具卡
          h(
            'div',
            { className: 'heluo-wb-ss-card', style: { background: 'var(--wb-bg-soft)' } },
            h(
              'div',
              { className: 'heluo-wb-ss-card-head' },
              h('span', { style: { fontSize: '12.5px', fontWeight: 700 } }, '批量默认配置（可一键应用到全部待建故事，下方仍可逐条微调）'),
            ),
            h(
              'div',
              { className: 'heluo-wb-ss-row' },
              h(
                'div',
                { className: 'heluo-wb-ss-field' },
                h('label', null, '计划上线时间（≥ 今日）'),
                h('input', {
                  type: 'date',
                  className: 'heluo-wb-input',
                  min: session.todayIso,
                  'data-testid': 'wb-ss-batch-date',
                  value: batchPlanDate,
                  onChange: (e) => setBatchPlanDate(e.target.value),
                }),
              ),
              h(
                'div',
                { className: 'heluo-wb-ss-field' },
                h('label', null, '优先级 / 故事分类'),
                h(
                  'div',
                  { style: { display: 'flex', gap: '4px' } },
                  h(
                    'select',
                    {
                      className: 'heluo-wb-select',
                      value: batchPriorityId,
                      onChange: (e) => setBatchPriorityId(e.target.value),
                    },
                    options.priorities.map((p) => h('option', { key: p.id, value: p.id }, p.name)),
                  ),
                  h(
                    'select',
                    {
                      className: 'heluo-wb-select',
                      value: batchCategoryId,
                      onChange: (e) => setBatchCategoryId(e.target.value),
                    },
                    options.categories.map((c) => h('option', { key: c.id, value: c.id }, c.name)),
                  ),
                ),
              ),
            ),
            h(
              'div',
              { className: 'heluo-wb-ss-row' },
              h(
                'div',
                { className: 'heluo-wb-ss-field' },
                h('label', null, '主办分队'),
                h(StoryTeamPicker, {
                  teams: allTeams,
                  valueId: batchTeamId,
                  valueName: allTeams.find((x) => x.id === batchTeamId)?.name || '',
                  testId: 'wb-ss-batch-team',
                  placeholder: '输入分队名搜索或选择主办分队',
                  onSelectTeam: (tm) => {
                    const nextId = tm?.id || '';
                    setBatchTeamId(nextId);
                    if (nextId) void ensureTeamUsers(nextId);
                  },
                }),
              ),
              h(
                'div',
                { className: 'heluo-wb-ss-field' },
                h('label', null, '主办开发经理'),
                h(StoryManagerPicker, {
                  teamId: batchTeamId,
                  value: batchManager,
                  teamUsersMap,
                  onEnsureTeamUsers: ensureTeamUsers,
                  onSearchRemote: handleSearchRemoteUsers,
                  testId: 'wb-ss-batch-manager',
                  onSelectUser: async (u) => {
                    setBatchManager(u);
                    if (u?.loginCode && !batchTeamId) {
                      try {
                        const ut = await workbenchApi.listUamUserTeams(u.loginCode);
                        if (ut?.items?.[0]?.id) {
                          setBatchTeamId(ut.items[0].id);
                          void ensureTeamUsers(ut.items[0].id);
                        }
                      } catch { /* ignore */ }
                    }
                  },
                }),
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', justifyContent: 'flex-end' } },
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm primary',
                  'data-testid': 'wb-ss-batch-apply-btn',
                  disabled: busy || pendingCommitCount === 0,
                  onClick: () => void handleBatchApply(),
                },
                '一键应用到全部待建故事',
              ),
            ),
          ),
          // 逐条精调卡片
          selectedStories.map((st, idx) => {
            const commitIssues = st.validation?.commitIssues || [];
            const locked = st.commitStatus === 'created';
            const isFailed = st.commitStatus === 'failed';
            const assistList = Array.isArray(st.assistanceStories) ? st.assistanceStories : [];

            const updateAssistRow = (rowIdx, nextRow) => {
              const next = assistList.map((r, i) => (i === rowIdx ? nextRow : r));
              void saveStoryImmediate(st.storyKey, { assistanceStories: next });
            };
            const removeAssistRow = (rowIdx) => {
              const next = assistList.filter((_, i) => i !== rowIdx);
              void saveStoryImmediate(st.storyKey, { assistanceStories: next });
            };
            const addAssistRow = () => {
              const next = [...assistList, { team: { id: '', name: '' }, manager: { loginCode: '', name: '', typeId: 'employee' } }];
              void saveStoryImmediate(st.storyKey, { assistanceStories: next });
            };

            return h(
              'div',
              {
                key: st.storyKey,
                className: `heluo-wb-ss-card${locked ? ' created' : (isFailed || commitIssues.length ? ' err' : '')}`,
                'data-testid': `wb-ss-commit-card-${st.storyKey}`,
              },
              h(
                'div',
                { className: 'heluo-wb-ss-card-head' },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0, flex: 1 } },
                  h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, `#${idx + 1}`),
                  h('strong', { style: { fontSize: '12.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, title: st.summary }, st.summary),
                ),
                locked
                  ? h(
                    'a',
                    {
                      href: sanitizePortalHref(st.createdPortalUrl) || '#',
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      className: 'heluo-wb-link',
                      style: { fontSize: '12px' },
                      onClick: (e) => {
                        e.preventDefault();
                        if (st.createdPortalUrl) openExternalUrl(st.createdPortalUrl);
                      },
                    },
                    `✓ ${st.createdStoryCode || '已创建'} ↗`,
                  )
                  : (st.commitStatus === 'creating'
                    ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, '创建中...')
                    : (isFailed
                      ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-red' }, '创建失败')
                      : h('span', { className: `heluo-wb-tag ${commitIssues.length === 0 ? 'heluo-wb-tag-green' : 'heluo-wb-tag-amber'}` }, commitIssues.length === 0 ? '预检通过' : `待补 ${commitIssues.length} 项`))),
              ),
              h(
                'div',
                { className: 'heluo-wb-ss-row' },
                h(
                  'div',
                  { className: 'heluo-wb-ss-field' },
                  h('label', null, '计划上线时间'),
                  h('input', {
                    type: 'date',
                    className: 'heluo-wb-input',
                    min: session.todayIso,
                    disabled: locked,
                    value: st.planOnlineDate || '',
                    onChange: (e) => void saveStoryImmediate(st.storyKey, { planOnlineDate: e.target.value }),
                  }),
                ),
                h(
                  'div',
                  { className: 'heluo-wb-ss-field' },
                  h('label', null, '优先级 / 估点'),
                  h(
                    'div',
                    { style: { display: 'flex', gap: '4px' } },
                    h(
                      'select',
                      {
                        className: 'heluo-wb-select',
                        disabled: locked,
                        value: st.priority?.id || 'medium',
                        onChange: (e) => {
                          const p = options.priorities.find((x) => x.id === e.target.value);
                          void saveStoryImmediate(st.storyKey, { priority: p || { id: e.target.value, name: e.target.value } });
                        },
                      },
                      options.priorities.map((p) => h('option', { key: p.id, value: p.id }, p.name)),
                    ),
                    h('input', {
                      type: 'number',
                      min: 0.5,
                      max: 100,
                      step: 0.5,
                      className: 'heluo-wb-input',
                      style: { width: '64px' },
                      placeholder: '估点',
                      disabled: locked,
                      value: st.storyPoint ?? '',
                      onChange: (e) => void saveStoryImmediate(st.storyKey, { storyPoint: e.target.value === '' ? null : Number(e.target.value) }),
                    }),
                  ),
                ),
              ),
              h(
                'div',
                { className: 'heluo-wb-ss-row' },
                h(
                  'div',
                  { className: 'heluo-wb-ss-field' },
                  h('label', null, '主办分队 *'),
                  h(StoryTeamPicker, {
                    teams: allTeams,
                    valueId: st.team?.id || '',
                    valueName: st.team?.name || '',
                    disabled: locked,
                    placeholder: '输入分队名搜索或选择主办分队',
                    onSelectTeam: (tm) => {
                      if (tm?.id) void ensureTeamUsers(tm.id);
                      void saveStoryImmediate(st.storyKey, { team: tm || null });
                    },
                  }),
                ),
                h(
                  'div',
                  { className: 'heluo-wb-ss-field' },
                  h('label', null, '主办开发经理 *'),
                  h(StoryManagerPicker, {
                    teamId: st.team?.id || '',
                    value: st.manager,
                    teamUsersMap,
                    onEnsureTeamUsers: ensureTeamUsers,
                    onSearchRemote: handleSearchRemoteUsers,
                    disabled: locked,
                    onSelectUser: async (u) => {
                      await saveStoryImmediate(st.storyKey, { manager: u });
                      if (u?.loginCode && !st.team?.id) {
                        try {
                          const ut = await workbenchApi.listUamUserTeams(u.loginCode);
                          if (ut?.items?.[0]?.id) {
                            await saveStoryImmediate(st.storyKey, { team: ut.items[0], manager: u });
                            void ensureTeamUsers(ut.items[0].id);
                          }
                        } catch { /* ignore */ }
                      }
                    },
                  }),
                ),
              ),
              // 辅办分队动态行
              h(
                'div',
                { style: { display: 'flex', flexDirection: 'column', gap: '5px' } },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between' } },
                  h('span', { style: { fontSize: '11.5px', fontWeight: 600, color: 'var(--wb-text-sub)' } }, `辅办分队（${assistList.length}）`),
                  !locked
                    ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-btn-sm',
                        'data-testid': `wb-ss-add-assist-${st.storyKey}`,
                        onClick: addAssistRow,
                      },
                      '+ 添加辅办',
                    )
                    : null,
                ),
                assistList.map((as, aIdx) =>
                  h(
                    'div',
                    { key: aIdx, className: 'heluo-wb-ss-assist-row' },
                    h(StoryTeamPicker, {
                      teams: allTeams,
                      valueId: as.team?.id || '',
                      valueName: as.team?.name || '',
                      excludeIds: [st.team?.id || ''],
                      disabled: locked,
                      placeholder: '输入搜索辅办分队',
                      onSelectTeam: (tm) => {
                        const nextTeam = tm || { id: '', name: '' };
                        if (nextTeam.id) void ensureTeamUsers(nextTeam.id);
                        updateAssistRow(aIdx, { ...as, team: nextTeam });
                      },
                    }),
                    h(StoryManagerPicker, {
                      teamId: as.team?.id || '',
                      value: as.manager,
                      teamUsersMap,
                      onEnsureTeamUsers: ensureTeamUsers,
                      onSearchRemote: handleSearchRemoteUsers,
                      disabled: locked,
                      placeholder: '选择辅办经理',
                      onSelectUser: (u) => updateAssistRow(aIdx, { ...as, manager: u || { loginCode: '', name: '', typeId: 'employee' } }),
                    }),
                    !locked
                      ? h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => removeAssistRow(aIdx) }, '×')
                      : null,
                  ),
                ),
              ),
              isFailed && st.commitError
                ? h('div', { className: 'heluo-wb-ss-err-list' }, `创建失败：${st.commitError}`)
                : null,
              !locked && commitIssues.length > 0
                ? h('div', { className: 'heluo-wb-ss-err-list' }, commitIssues.map((iss, i) => h('div', { key: i }, `• ${iss.message}`)))
                : null,
            );
          }),
          h(
            'div',
            { className: 'heluo-wb-ss-foot' },
            h(
              'div',
              { className: 'heluo-wb-ss-foot-row' },
              h('button', { type: 'button', className: 'heluo-wb-btn-sm', disabled: committing, onClick: () => setActiveStep('ac_detail') }, '← 上一步'),
              h(
                'div',
                { style: { display: 'inline-flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
                failedCommitCount > 0
                  ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm primary',
                      disabled: committing,
                      onClick: () => void handleCommit({ retryFailedOnly: true }),
                    },
                    committing ? '重试中...' : `重试失败项 (${failedCommitCount})`,
                  )
                  : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-btn-sm solid',
                    'data-testid': 'wb-ss-commit-btn',
                    disabled: committing || !gates.canCommit || pendingCommitCount === 0,
                    onClick: () => void handleCommit({ retryFailedOnly: false }),
                  },
                  committing
                    ? '正在批量创建至 DOP...'
                    : (pendingCommitCount === 0 ? `已全部创建 (${counts.createdCount})` : `确认批量创建至 DOP (${pendingCommitCount} 条)`),
                ),
              ),
            ),
          ),
        );
      };

      return h(
        'div',
        { className: 'heluo-wb-ss-wrap', 'data-testid': 'wb-story-split-workspace' },
        // 顶部标题条
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' } },
          h(
            'div',
            { style: { display: 'inline-flex', alignItems: 'center', gap: '8px', minWidth: 0 } },
            h(
              'button',
              { type: 'button', className: 'heluo-wb-btn-sm', 'data-testid': 'wb-ss-back-btn', onClick: onBack },
              '‹ 返回',
            ),
            h('strong', { style: { fontSize: '13.5px', color: 'var(--wb-text)' } }, '智能拆分用户故事'),
          ),
          session.requirementNo
            ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, session.requirementNo)
            : null,
        ),
        // 需求摘要头
        h(
          'div',
          { style: { fontSize: '12px', color: 'var(--wb-text-sub)', padding: '6px 9px', borderRadius: 'var(--dsw-radius-sm,6px)', background: 'var(--wb-bg-soft)', border: '1px solid var(--wb-border)' } },
          h('div', { style: { fontWeight: 700, color: 'var(--wb-text)' } }, session.requirementName),
          h(
            'div',
            { style: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '3px', fontSize: '11px' } },
            session.requirementMeta?.modeName ? h('span', null, `模式：${session.requirementMeta.modeName}`) : null,
            session.requirementMeta?.stageName ? h('span', null, `阶段：${session.requirementMeta.stageName}`) : null,
            session.requirementMeta?.managerName ? h('span', null, `需求经理：${session.requirementMeta.managerName}`) : null,
          ),
        ),
        // 门禁告警条（不阻断拆解与草稿编辑，仅在 STEP 4 阻断落库）
        session.controlCheck?.allowed === false
          ? h(
            'div',
            { className: 'heluo-wb-ss-err-list', 'data-testid': 'wb-ss-control-blocked' },
            `DOP 建故事门禁提示：${session.controlCheck.reason}（可先在工作区完成拆分草稿，待需求满足条件后再落库）`,
          )
          : null,
        error
          ? h(
            'div',
            { className: 'heluo-wb-ss-err-list' },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
              h('span', null, error),
              h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => setError('') }, '×'),
            ),
          )
          : null,
        // 4 步吸顶导航条
        h(
          'div',
          { className: 'heluo-wb-ss-sticky-steps' },
          h(
            'div',
            { className: 'heluo-wb-dg-steps', role: 'tablist', 'aria-label': '智能拆分故事四步流程' },
          STORY_SPLIT_STEPS.map((st) => {
            const isActive = activeStep === st.key;
            const unlocked = st.key === 'context'
              || (st.key === 'skeleton' && gates.canEnterStep2)
              || (st.key === 'ac_detail' && gates.canEnterStep3)
              || (st.key === 'schedule_commit' && gates.canEnterStep4);
            return h(
              'button',
              {
                key: st.key,
                type: 'button',
                role: 'tab',
                'aria-selected': isActive,
                'data-testid': `wb-ss-tab-${st.key}`,
                className: `heluo-wb-dg-step${isActive ? ' active' : (unlocked ? ' done' : '')}`,
                onClick: () => handleSelectStep(st.key),
              },
              st.label,
            );
          }),
          ),
        ),
        activeStep === 'context' ? renderStep1() : null,
        activeStep === 'skeleton' ? renderStep2() : null,
        activeStep === 'ac_detail' ? renderStep3() : null,
        activeStep === 'schedule_commit' ? renderStep4() : null,
      );
    }

    const DOMAIN_VIEW_RENDERERS = {
      requirement(ctx) {
        if (ctx.storySplitTarget) {
          return h(StorySplitWorkspace, {
            target: ctx.storySplitTarget,
            activeTeam: ctx.activeTeam,
            canOpenNewSession: ctx.canOpenNewSession,
            handoffTip: ctx.handoffTip,
            watchDraftConsumed: ctx.watchDraftConsumed,
            onStepChange: (step) => ctx.setStorySplitTarget((prev) => (prev ? { ...prev, step } : prev)),
            onDismissHandoffTip: () => ctx.setHandoffTip(''),
            onBack: () => {
              ctx.setStorySplitTarget(null);
              ctx.setHandoffTip('');
            },
            onDeliverDraft: ctx.handleDeliverDraftDirect,
            onNotice: ctx.setNotice,
            onStoriesCommitted: () => void ctx.loadAll({ refresh: true }),
          });
        }
        if (ctx.showDocgenWorkspace) {
          return h(DocgenWorkspace, {
            brandLabels: ctx.brandLabels,
            canOpenNewSession: ctx.canOpenNewSession,
            handoffTip: ctx.handoffTip,
            initialStepHint: ctx.handoffDocgenStep,
            initialDismissedTipKey: ctx.dismissedAwaitingTipKey,
            watchDraftConsumed: ctx.watchDraftConsumed,
            hostSessionId: ctx.hostSessionId ?? null,
            hostSessions: ctx.hostSessions ?? null,
            workspaceFiles: ctx.workspaceFiles ?? null,
            fileActions: ctx.fileActions ?? null,
            downloadBlob: ctx.downloadBlob ?? workbenchApi.downloadDeliverableBlob,
            onStepChange: ctx.setHandoffDocgenStep,
            onDismissTipKeyChange: ctx.setDismissedAwaitingTipKey,
            onDismissHandoffTip: () => ctx.setHandoffTip(''),
            onBack: () => {
              ctx.setShowDocgenWorkspace(false);
              ctx.setHandoffTip('');
            },
            onDeliverDraft: ctx.handleDeliverDraftDirect,
            onNotice: ctx.setNotice,
            onLanded: ctx.handleDocgenLanded,
          });
        }
        return h(RequirementDomain, {
          reqData: ctx.reqData,
          myDocsData: ctx.myDocsData,
          subTab: ctx.reqSubTab,
          onSubTabChange: ctx.setReqSubTab,
          myDocScope: ctx.myDocScope,
          myDocSearch: ctx.myDocSearch,
          onMyDocScopeChange: ctx.handleMyDocScopeChange,
          onMyDocSearchChange: ctx.setMyDocSearch,
          onMyDocSearchSubmit: ctx.handleMyDocSearchSubmit,
          onMyDocSearchClear: ctx.handleMyDocSearchClear,
          onMyDocLoadMore: ctx.handleMyDocLoadMore,
          onMyDocRetry: ctx.handleMyDocRetry,
          selectedOaDocs: ctx.selectedOaDocs,
          onToggleOaDocSelect: ctx.handleToggleOaDocSelect,
          onClearOaDocSelection: ctx.handleClearOaDocSelection,
          onTriggerOaApprove: ctx.handleTriggerOaApprove,
          handoffTip: ctx.handoffTip,
          handoffAnchor: ctx.handoffAnchor,
          onDismissHandoffTip: ctx.clearHandoffTip,
          onOpenDocUpload: () => ctx.setShowUploadDocModal(true),
          onOpenDocPublish: (doc) => ctx.setPublishTargetDoc(doc),
          busyAction: ctx.busyAction,
          reqListView: ctx.reqListView,
          search: ctx.reqSearch,
          onSearchChange: ctx.setReqSearch,
          onSearchSubmit: () => ctx.loadAll(),
          onReqListViewChange: ctx.setReqListView,
          onOpenClarify: () => {
            if (LEGACY_REQ_CLARIFY_UI_ENABLED) {
              ctx.setShowClarifyModal(true);
            } else {
              ctx.setProgressCollapsed(true);
              ctx.setShowDocgenWorkspace(true);
            }
          },
          onTriggerReqAction: (requirementId, mode) => {
            if (mode === 'split') {
              const reqRow = (ctx.reqData?.requirements?.items || []).find((r) => r.requirementId === requirementId) || null;
              ctx.setProgressCollapsed(true);
              ctx.setStorySplitTarget({
                requirementId,
                requirementNo: reqRow?.requirementNo || '',
                requirementName: reqRow?.requirementName || '',
                step: 'context',
              });
              return;
            }
            ctx.handleBuildPrompt({ actionKey: 'req.card.clarify_and_split', requirementId, mode });
          },
          onTriggerStoryAction: (storyId) =>
            ctx.handleBuildPrompt({ actionKey: 'story.card.design_and_prep', storyId }),
          brandLabels: ctx.brandLabels,
          activeTeam: ctx.activeTeam,
          loading: ctx.loading,
        });
      },
      dev(ctx) {
        return h(DevDomain, {
          onStartChangeDev: ctx.handleStartChangeDev,
          startingChangeId: ctx.startingChangeId,
          refreshToken: ctx.devRefreshToken,
          onLoadingChange: ctx.setDomainLoading,
          brandLabels: ctx.brandLabels,
        });
      },
    };

    // §6.8 Conversation Deliverables & ToolView
    const DELIVERABLE_KEY = 'forge-req-deliverables';
    const DELIVERABLE_TOOL_NAME = 'forge_workbench_doc_deliver';
    const RENDER_TOOL_NAME = 'forge_workbench_doc_render';
    const OA_PROPOSE_TOOL_NAME = 'forge_workbench_oa_req_propose';
    const DELIVERABLE_TOOL_NAMES = new Set([DELIVERABLE_TOOL_NAME, RENDER_TOOL_NAME]);

    function formatByteSize(bytes) {
      const n = Number(bytes ?? 0);
      if (!Number.isFinite(n) || n <= 0) return '0 B';
      if (n < 1024) return `${n} B`;
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
      return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    }

    function extractToolResultText(content) {
      if (typeof content === 'string') return content;
      if (!Array.isArray(content)) return '';
      return content
        .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
        .map((item) => item.text)
        .join('');
    }

    function parseDeliveryPayload(rawText) {
      if (typeof rawText !== 'string' || rawText.trim() === '') return null;
      try {
        const parsed = JSON.parse(rawText);
        const dlv = parsed?.ok === true ? parsed.delivery : null;
        if (!dlv || typeof dlv !== 'object') return null;
        if (typeof dlv.deliveryId !== 'string' || !dlv.deliveryId) return null;
        if (typeof dlv.fileName !== 'string' || !dlv.fileName) return null;
        return dlv;
      } catch {
        return null;
      }
    }

    function parseRenderAppendPayload(rawText) {
      if (typeof rawText !== 'string' || rawText.trim() === '') return null;
      try {
        const parsed = JSON.parse(rawText);
        if (parsed?.ok !== true || parsed?.stage !== 'append') return null;
        if (typeof parsed.draftId !== 'string' || !parsed.draftId) return null;
        return {
          draftId: parsed.draftId,
          docTitle: typeof parsed.docTitle === 'string' ? parsed.docTitle : '',
          chunkIndex: Number(parsed.chunkIndex) || 1,
          addedSections: Number(parsed.addedSections) || 0,
          totalSections: Number(parsed.totalSections) || 0,
        };
      } catch {
        return null;
      }
    }

    function parseOaDraftPayload(rawText) {
      if (typeof rawText !== 'string' || rawText.trim() === '') return null;
      try {
        const parsed = JSON.parse(rawText);
        if (parsed?.ok !== true || parsed?.mode !== 'draft') return null;
        const draft = parsed?.oaDraft;
        if (!draft || typeof draft !== 'object') return null;
        if (typeof draft.draftId !== 'string' || !draft.draftId) return null;
        if (!Array.isArray(draft.docs) || draft.docs.length === 0) return null;
        return draft;
      } catch {
        return null;
      }
    }

    const forgeReqDeliverablesDefinition = {
      kind: DELIVERABLE_KEY,
      match(event) {
        if (!event || typeof event !== 'object') return null;
        const turn = event.data?.turn;
        if (turn === undefined || turn === null) return null;
        if (event.type === 'turn/start') return { id: String(turn), role: 'start' };
        if (event.type === 'tool/call') return { id: String(turn), role: 'update' };
        if (event.type === 'tool/result' && event.surfaceOp === 'append') {
          return { id: String(turn), role: 'update' };
        }
        return null;
      },
      start(_context, match) {
        return {
          turn: match.event.data.turn,
          callNames: new Map(),
          deliveries: [],
          oaDrafts: [],
        };
      },
      update(context, match) {
        const event = match.event;
        const state = context.state;
        if (event.type === 'tool/call') {
          const callNames = new Map(state.callNames);
          callNames.set(String(event.data?.callId ?? ''), String(event.data?.name ?? ''));
          return { ...state, callNames };
        }
        if (event.type !== 'tool/result') return state;
        const message = event.data?.message;
        if (!message || message.isError === true) return state;
        const callId = String(message.source?.callId ?? '');
        const toolName = state.callNames.get(callId);
        const rawText = extractToolResultText(message.content);
        if (toolName === OA_PROPOSE_TOOL_NAME) {
          const oaDraft = parseOaDraftPayload(rawText);
          if (!oaDraft) return state;
          const prevDrafts = Array.isArray(state.oaDrafts) ? state.oaDrafts : [];
          const idx = prevDrafts.findIndex((item) => item.draftId === oaDraft.draftId);
          const nextOaDrafts = idx >= 0
            ? prevDrafts.map((item, i) => (i === idx ? oaDraft : item))
            : [...prevDrafts, oaDraft];
          return { ...state, oaDrafts: nextOaDrafts };
        }
        if (!DELIVERABLE_TOOL_NAMES.has(toolName)) return state;
        const delivery = parseDeliveryPayload(rawText);
        if (!delivery) return state;
        const key = delivery.docxPath || delivery.deliveryId;
        const idx = state.deliveries.findIndex((item) => (item.docxPath || item.deliveryId) === key);
        const nextDeliveries = idx >= 0
          ? state.deliveries.map((item, i) => (i === idx ? delivery : item))
          : [...state.deliveries, delivery];
        return { ...state, deliveries: nextDeliveries };
      },
      buildLocationData(context, scope, previous) {
        if (scope !== 'turn' || !context.state) return null;
        if (
          previous?.kind === 'turn'
          && previous.turn === context.state.turn
          && previous.key === DELIVERABLE_KEY
          && previous.value?.deliveries === context.state.deliveries
          && previous.value?.oaDrafts === context.state.oaDrafts
        ) {
          return previous;
        }
        return {
          kind: 'turn',
          turn: context.state.turn,
          key: DELIVERABLE_KEY,
          value: {
            deliveries: context.state.deliveries,
            oaDrafts: Array.isArray(context.state.oaDrafts) ? context.state.oaDrafts : [],
          },
        };
      },
    };

    function isAbsoluteFilePath(value) {
      if (typeof value !== 'string' || value.length === 0) return false;
      if (/[\u0000-\u001f\u007f]/u.test(value)) return false;
      // POSIX absolute path (/...) — reject bare or malformed // prefixes
      if (value.startsWith('/')) {
        return !value.startsWith('//');
      }
      // Windows drive-letter absolute path (X:\... or X:/...)
      if (/^[A-Za-z]:[/\\]/u.test(value)) return true;
      // Windows UNC path (\\server\share\... or \\server\share)
      if (/^\\\\[^/\\]+\\[^/\\]+/u.test(value)) return true;
      return false;
    }

    function resolveSessionHostId(sessions, sessionId) {
      if (typeof sessionId !== 'string' || !sessionId.trim()) return undefined;
      if (typeof sessions?.binding !== 'function') {
        console.debug?.('[forge-devops-workbench] sessions.binding unavailable; treating workingDirectoryHost as local');
        return undefined;
      }
      try {
        const binding = sessions.binding(sessionId);
        if (!binding) {
          console.debug?.('[forge-devops-workbench] open session binding absent; treating workingDirectoryHost as local');
          return undefined;
        }
        const face = binding?.session?.projections?.faceOf?.('workingDirectoryHost');
        if (typeof face?.getSnapshot !== 'function') {
          console.debug?.('[forge-devops-workbench] workingDirectoryHost projection face unavailable; treating as local');
          return undefined;
        }
        const snapshot = face.getSnapshot();
        if (snapshot && typeof snapshot === 'object' && typeof snapshot.id === 'string' && snapshot.id.trim() !== '') {
          return snapshot.id.trim();
        }
        return undefined;
      } catch (err) {
        console.debug?.('[forge-devops-workbench] failed reading workingDirectoryHost snapshot; treating as local', err?.message || err);
        return undefined;
      }
    }

    async function downloadDeliverableFile(options = {}) {
      const {
        delivery,
        sessionId = null,
        hostId = undefined,
        sessions = null,
        workspaceFiles = null,
        fileActions = null,
        downloadBlob = workbenchApi.downloadDeliverableBlob,
        signal,
      } = options ?? {};
      const hasExplicitHostId = Boolean(options && typeof options === 'object' && Object.hasOwn(options, 'hostId'));
      if (!delivery || !delivery.deliveryId) {
        throw new Error('缺少有效交付记录标识');
      }
      if (signal?.aborted) {
        throw signal.reason ?? Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
      }
      const BlobCtor = globalThis.Blob;
      const toBlob = (bytes) => (
        typeof BlobCtor === 'function'
          ? new BlobCtor([bytes], { type: DOCX_MIME })
          : { size: bytes.byteLength, type: DOCX_MIME, bytes }
      );
      const effectiveHostId = typeof hostId === 'string' && hostId.trim() !== ''
        ? hostId.trim()
        : (!hasExplicitHostId ? resolveSessionHostId(sessions, sessionId) : undefined);
      let channel1Failure = null;

      // 通道 1：优先走宿主 workspaceFiles.readBytes + fileActions.save（仅接受绝对路径）
      if (
        sessionId
        && isAbsoluteFilePath(delivery.docxPath)
        && typeof workspaceFiles?.readBytes === 'function'
        && typeof fileActions?.save === 'function'
      ) {
        try {
          const location = effectiveHostId
            ? { path: delivery.docxPath, hostId: effectiveHostId }
            : { path: delivery.docxPath };
          const readRes = await workspaceFiles.readBytes(sessionId, location, {}, signal);
          if (readRes?.ok && readRes.value?.data) {
            const bytes = new Uint8Array(readRes.value.data);
            const saveOutcome = await fileActions.save(
              {
                url: delivery.downloadUrl || `${API_PREFIX}/deliverables/${encodeURIComponent(delivery.deliveryId)}/download`,
                name: delivery.fileName,
                mediaType: DOCX_MIME,
                read: async () => toBlob(bytes),
              },
              'download',
            );
            if (saveOutcome?.status === 'cancelled') {
              return { ok: false, cancelled: true, channel: 'workspace-file-actions' };
            }
            return { ok: true, channel: 'workspace-file-actions', saveOutcome };
          }
          channel1Failure = readRes?.error?.message || readRes?.error?.code || 'workspaceFiles.readBytes 未返回有效数据';
        } catch (err) {
          if (err?.name === 'AbortError' || signal?.aborted) throw err;
          channel1Failure = err?.message || String(err);
        }
      }

      // 通道 2：同源受控 HTTP 二进制下载端点
      let blob;
      try {
        const res = await downloadBlob(delivery.deliveryId, { signal });
        blob = res?.blob;
        if (!blob) {
          throw new Error('未获取到有效文档二进制流');
        }
      } catch (err2) {
        if (err2?.name === 'AbortError' || signal?.aborted) throw err2;
        if (channel1Failure !== null) {
          throw new Error(
            `下载交付文件失败（工作区文件通道：${channel1Failure}；同源 HTTP 通道：${err2?.message || String(err2)}）`,
            { cause: err2 },
          );
        }
        throw err2;
      }
      if (typeof fileActions?.save === 'function') {
        const saveOutcome = await fileActions.save(
          {
            url: delivery.downloadUrl || `${API_PREFIX}/deliverables/${encodeURIComponent(delivery.deliveryId)}/download`,
            name: delivery.fileName,
            mediaType: DOCX_MIME,
            read: async () => blob,
          },
          'download',
        );
        if (saveOutcome?.status === 'cancelled') {
          return { ok: false, cancelled: true, channel: 'same-origin-http' };
        }
        return { ok: true, channel: 'same-origin-http', saveOutcome };
      }

      if (typeof globalThis.URL?.createObjectURL === 'function' && typeof document?.createElement === 'function') {
        const objUrl = globalThis.URL.createObjectURL(blob);
        try {
          const anchor = document.createElement('a');
          anchor.href = objUrl;
          anchor.download = delivery.fileName;
          anchor.style.display = 'none';
          document.body?.appendChild?.(anchor);
          anchor.click?.();
          anchor.remove?.();
        } finally {
          globalThis.URL.revokeObjectURL?.(objUrl);
        }
      }
      return { ok: true, channel: 'same-origin-http' };
    }

    function OaProposeDraftCard({ draft }) {
      const [docs, setDocs] = useState(() => (Array.isArray(draft?.docs) ? draft.docs : []));
      const [requirementName, setRequirementName] = useState(() => String(draft?.requirementName ?? ''));
      const [assignDate, setAssignDate] = useState(() => String(draft?.assignDate ?? ''));
      const [demandBackground, setDemandBackground] = useState(() => String(draft?.demandBackground ?? ''));
      const [description, setDescription] = useState(() => String(draft?.description ?? ''));
      const [submitting, setSubmitting] = useState(false);
      const [validationTouched, setValidationTouched] = useState(false);
      const [errorMsg, setErrorMsg] = useState('');
      const [retryBusReqId, setRetryBusReqId] = useState('');
      const [submittedResult, setSubmittedResult] = useState(() => oaSubmittedByDraftId.get(draft?.draftId) ?? null);
      const [pickerOpen, setPickerOpen] = useState(false);
      const [pickerLoading, setPickerLoading] = useState(false);
      const [pickerError, setPickerError] = useState('');
      const [pickerItems, setPickerItems] = useState([]);

      useEffect(() => {
        ensureDeliverableStyle();
      }, []);

      const isDone = Boolean(submittedResult);
      const applicantName = String(draft?.applicantName ?? '').trim() || '当前登录人';

      const handleOpenPicker = async () => {
        if (pickerOpen) {
          setPickerOpen(false);
          return;
        }
        setPickerOpen(true);
        setPickerLoading(true);
        setPickerError('');
        try {
          const res = await workbenchApi.listProposableOaDocs();
          setPickerItems(Array.isArray(res?.items) ? res.items : []);
        } catch (err) {
          setPickerError(err?.message || '读取可关联的需求文档失败');
        } finally {
          setPickerLoading(false);
        }
      };

      const handleTogglePickerDoc = (item) => {
        if (!item?.docId || isDone) return;
        setDocs((prev) => {
          const exists = prev.some((d) => d.docId === item.docId);
          if (exists) return prev.filter((d) => d.docId !== item.docId);
          if (prev.length >= 20) return prev;
          return [...prev, item];
        });
      };

      const handleSendOa = async () => {
        if (submitting || isDone) return;
        setValidationTouched(true);
        setErrorMsg('');
        const cleanName = requirementName.trim();
        const cleanBg = demandBackground.trim();
        const cleanDesc = description.trim();
        if (docs.length === 0) {
          setErrorMsg('请至少关联 1 份需求文档后再发送 OA 审批');
          return;
        }
        if (!retryBusReqId && (!cleanName || !cleanBg || !cleanDesc)) {
          setErrorMsg('请补全必填字段（需求名称、需求背景及必要性分析、需求概述）');
          return;
        }
        setSubmitting(true);
        try {
          const res = await workbenchApi.submitOaProposal({
            confirmed: true,
            docs,
            requirementName: cleanName,
            demandBackground: cleanBg,
            description: cleanDesc,
            assignDate: assignDate.trim(),
            busReqId: retryBusReqId,
          });
          const outcome = {
            busReqId: String(res?.busReqId ?? retryBusReqId ?? ''),
            requirementName: String(res?.requirementName ?? cleanName),
            docCount: Number(res?.docCount ?? docs.length) || docs.length,
            assignTime: String(res?.assignTime ?? assignDate),
          };
          rememberOaSubmitted(draft?.draftId, outcome);
          setSubmittedResult(outcome);
          setRetryBusReqId('');
          setPickerOpen(false);
          notifyOaSubmitted(outcome);
        } catch (err) {
          const recoveredId = extractBusReqIdFromError(err);
          if (recoveredId) setRetryBusReqId(recoveredId);
          setErrorMsg(err?.message || '发送 OA 审批失败，请稍后重试');
        } finally {
          setSubmitting(false);
        }
      };

      const draftId = String(draft?.draftId ?? 'oa');

      return h(
        'div',
        { className: 'heluo-wb-oa-card', 'data-testid': `wb-oa-card-${draftId}` },
        h(
          'div',
          { className: 'heluo-wb-oa-card-hdr' },
          h('div', { className: 'heluo-wb-oa-card-title' }, 'OA 需求提出审批单'),
          h(
            'span',
            { className: `heluo-wb-oa-badge ${isDone ? 'ok' : 'pending'}` },
            isDone ? '✓ 已发送 OA 审批' : `待您确认发送 · ${docs.length} 份文档`,
          ),
        ),
        h(
          'div',
          { className: 'heluo-wb-oa-sec' },
          h(
            'div',
            { className: 'heluo-wb-oa-sec-hdr' },
            h('span', { className: 'heluo-wb-oa-sec-title' }, '需求文档'),
            !isDone
              ? h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-dlv-btn',
                  style: { height: '24px', fontSize: '11.5px', padding: '0 8px' },
                  'data-testid': `wb-oa-card-add-doc-${draftId}`,
                  disabled: submitting,
                  onClick: () => void handleOpenPicker(),
                },
                pickerOpen ? '收起选文' : '+ 关联需求文档',
              )
              : null,
          ),
          pickerOpen && !isDone
            ? h(
              'div',
              { className: 'heluo-wb-oa-picker', 'data-testid': `wb-oa-card-picker-${draftId}` },
              pickerLoading
                ? h('div', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' } }, '正在加载可关联的未提出文档…')
                : (pickerError
                  ? h('div', { className: 'heluo-wb-oa-field-err' }, pickerError)
                  : (pickerItems.length === 0
                    ? h('div', { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' } }, '暂无更多可关联的「OA未提出」文档')
                    : h(
                      'div',
                      { className: 'heluo-wb-oa-picker-list' },
                      pickerItems.map((it) => {
                        const selected = docs.some((d) => d.docId === it.docId);
                        return h(
                          'label',
                          { key: it.docId, className: 'heluo-wb-oa-picker-item' },
                          h(
                            'span',
                            { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', minWidth: 0 } },
                            h('input', {
                              type: 'checkbox',
                              checked: selected,
                              onChange: () => handleTogglePickerDoc(it),
                            }),
                            h('span', null, it.name || it.docId),
                          ),
                          it.version
                            ? h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' } }, `v${it.version}`)
                            : null,
                        );
                      }),
                    ))),
            )
            : null,
          h(
            'div',
            { className: 'heluo-wb-oa-tbl-wrap' },
            h(
              'table',
              { className: 'heluo-wb-oa-tbl' },
              h(
                'thead',
                null,
                h(
                  'tr',
                  null,
                  h('th', null, '序号'),
                  h('th', null, '文档名称'),
                  h('th', null, '提出部门'),
                  h('th', null, '负责人'),
                  h('th', null, '版本'),
                  h('th', null, '创建日期'),
                  !isDone ? h('th', null, '操作') : null,
                ),
              ),
              h(
                'tbody',
                null,
                docs.length === 0
                  ? h('tr', null, h('td', { colSpan: isDone ? 6 : 7, style: { textAlign: 'center', color: 'var(--dsw-alias-label-secondary)' } }, '暂无关联文档'))
                  : docs.map((doc, idx) => h(
                    'tr',
                    { key: doc.docId || `row-${idx}` },
                    h('td', null, String(idx + 1)),
                    h('td', null, doc.name || doc.docId),
                    h('td', null, doc.departmentName || '--'),
                    h('td', null, doc.ownerName || '--'),
                    h('td', null, doc.version ? `v${doc.version}` : '--'),
                    h('td', null, doc.createdDate || '--'),
                    !isDone
                      ? h(
                        'td',
                        null,
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'heluo-wb-toolrow-btn',
                            disabled: submitting,
                            onClick: () => setDocs((prev) => prev.filter((d) => d.docId !== doc.docId)),
                          },
                          '移除',
                        ),
                      )
                      : null,
                  )),
              ),
            ),
          ),
        ),
        h(
          'div',
          { className: 'heluo-wb-oa-sec' },
          h('span', { className: 'heluo-wb-oa-sec-title' }, '基本信息'),
          h(
            'div',
            { className: 'heluo-wb-oa-form' },
            h(
              'div',
              { className: 'heluo-wb-oa-field' },
              h('label', { className: 'heluo-wb-oa-label' }, h('span', { className: 'heluo-wb-oa-star' }, '*'), '需求名称'),
              h('input', {
                type: 'text',
                className: 'heluo-wb-oa-input',
                'data-testid': `wb-oa-card-name-${draftId}`,
                placeholder: '请输入需求名称',
                value: requirementName,
                readOnly: isDone || submitting,
                onChange: (e) => setRequirementName(e.target.value),
              }),
              validationTouched && !requirementName.trim()
                ? h('span', { className: 'heluo-wb-oa-field-err' }, '输入内容不能为空！')
                : null,
            ),
            h(
              'div',
              { className: 'heluo-wb-oa-row2' },
              h(
                'div',
                { className: 'heluo-wb-oa-field' },
                h('label', { className: 'heluo-wb-oa-label' }, h('span', { className: 'heluo-wb-oa-star' }, '*'), '申请人'),
                h('input', {
                  type: 'text',
                  className: 'heluo-wb-oa-input',
                  'data-testid': `wb-oa-card-applicant-${draftId}`,
                  value: applicantName,
                  readOnly: true,
                }),
              ),
              h(
                'div',
                { className: 'heluo-wb-oa-field' },
                h('label', { className: 'heluo-wb-oa-label' }, '申请时间'),
                h('input', {
                  type: 'date',
                  className: 'heluo-wb-oa-input',
                  'data-testid': `wb-oa-card-date-${draftId}`,
                  value: assignDate,
                  readOnly: isDone || submitting,
                  disabled: isDone || submitting,
                  onChange: (e) => setAssignDate(e.target.value),
                }),
              ),
            ),
            h(
              'div',
              { className: 'heluo-wb-oa-field' },
              h('label', { className: 'heluo-wb-oa-label' }, h('span', { className: 'heluo-wb-oa-star' }, '*'), '需求背景及必要性分析'),
              h('textarea', {
                className: 'heluo-wb-oa-textarea',
                rows: 3,
                'data-testid': `wb-oa-card-bg-${draftId}`,
                placeholder: '请输入需求背景及必要性分析',
                value: demandBackground,
                readOnly: isDone || submitting,
                onChange: (e) => setDemandBackground(e.target.value),
              }),
              validationTouched && !demandBackground.trim()
                ? h('span', { className: 'heluo-wb-oa-field-err' }, '输入内容不能为空！')
                : null,
            ),
            h(
              'div',
              { className: 'heluo-wb-oa-field' },
              h('label', { className: 'heluo-wb-oa-label' }, h('span', { className: 'heluo-wb-oa-star' }, '*'), '需求概述'),
              h('textarea', {
                className: 'heluo-wb-oa-textarea',
                rows: 3,
                'data-testid': `wb-oa-card-desc-${draftId}`,
                placeholder: '请输入需求概述',
                value: description,
                readOnly: isDone || submitting,
                onChange: (e) => setDescription(e.target.value),
              }),
              validationTouched && !description.trim()
                ? h('span', { className: 'heluo-wb-oa-field-err' }, '输入内容不能为空！')
                : null,
            ),
          ),
        ),
        errorMsg
          ? h('div', { className: 'heluo-wb-oa-field-err', 'data-testid': `wb-oa-card-err-${draftId}` }, errorMsg)
          : null,
        isDone
          ? h(
            'div',
            {
              className: 'heluo-wb-dlv-status ok',
              'data-testid': `wb-oa-card-success-${draftId}`,
              style: { fontSize: '12px' },
            },
            `✓ 已发送 OA 审批（申请单号：${submittedResult.busReqId || '--'} · 关联 ${submittedResult.docCount} 份文档），请前往 OA 待办完成后续审批`,
          )
          : h(
            'div',
            { className: 'heluo-wb-oa-foot' },
            h(
              'span',
              { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' } },
              retryBusReqId
                ? `已创建申请单（busReqId: ${retryBusReqId}），点击右侧重试同步 OA 不会重复建单`
                : '支持直接修改上方字段，核对无误后点击发送',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-dlv-btn primary',
                'data-testid': `wb-oa-card-submit-${draftId}`,
                disabled: submitting,
                onClick: () => handleSendOa(),
              },
              submitting
                ? '正在发送 OA 审批…'
                : (retryBusReqId ? '重试同步 OA' : '发送 OA 审批'),
            ),
          ),
      );
    }

    function ReqDeliverableTailCard(props) {
      const data = props?.turn?.data?.get?.(DELIVERABLE_KEY);
      const deliveries = Array.isArray(data?.deliveries) ? data.deliveries : [];
      const oaDrafts = Array.isArray(data?.oaDrafts) ? data.oaDrafts : [];
      const [busyId, setBusyId] = useState('');
      const [statusById, setStatusById] = useState({});
      const [rdpOpenId, setRdpOpenId] = useState('');
      const [rdpMeta, setRdpMeta] = useState(null);
      const [rdpMetaLoading, setRdpMetaLoading] = useState(false);
      const [rdpMetaError, setRdpMetaError] = useState('');
      const [rdpFolderById, setRdpFolderById] = useState({});
      const [rdpUploadedById, setRdpUploadedById] = useState({});
      const busyRef = useRef(false);

      useEffect(() => {
        ensureDeliverableStyle();
      }, []);

      if (deliveries.length === 0 && oaDrafts.length === 0) return null;

      const hostSvcs = typeof props?.getDeliverableHostServices === 'function'
        ? props.getDeliverableHostServices()
        : {};
      const sessions = props?.sessions ?? hostSvcs?.sessions ?? null;
      const workspaceFiles = props?.workspaceFiles ?? hostSvcs?.workspaceFiles ?? null;
      const fileActions = props?.fileActions ?? hostSvcs?.fileActions ?? null;
      const downloadBlob = props?.downloadBlob ?? workbenchApi.downloadDeliverableBlob;

      const loadRdpUploadMeta = async (deliveryId) => {
        setRdpMetaLoading(true);
        setRdpMetaError('');
        try {
          const meta = await workbenchApi.getRmpUploadMeta();
          setRdpMeta(meta);
          if (meta?.defaultFolder) {
            setRdpFolderById((prev) => (prev[deliveryId] ? prev : { ...prev, [deliveryId]: meta.defaultFolder }));
          }
        } catch (err) {
          setRdpMetaError(err?.message || '读取 RDP 目录树失败');
        } finally {
          setRdpMetaLoading(false);
        }
      };

      const handleOpenRdpPanel = async (dlv) => {
        if (rdpOpenId === dlv.deliveryId) {
          setRdpOpenId('');
          return;
        }
        setRdpOpenId(dlv.deliveryId);
        if (!rdpMeta) {
          await loadRdpUploadMeta(dlv.deliveryId);
        } else if (rdpMeta?.defaultFolder && !rdpFolderById[dlv.deliveryId]) {
          setRdpFolderById((prev) => ({ ...prev, [dlv.deliveryId]: rdpMeta.defaultFolder }));
        }
      };

      const handleConfirmUploadToRdp = async (dlv) => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusyId(`rdp:${dlv.deliveryId}`);
        setStatusById((prev) => ({ ...prev, [dlv.deliveryId]: { tone: 'info', text: '' } }));
        try {
          const chosenFolder = rdpFolderById[dlv.deliveryId] ?? rdpMeta?.defaultFolder ?? null;
          const res = await workbenchApi.uploadDeliverableToRdp(dlv.deliveryId, {
            folderId: chosenFolder?.id || '',
          });
          setRdpUploadedById((prev) => ({ ...prev, [dlv.deliveryId]: res }));
          setRdpOpenId('');
          setStatusById((prev) => ({
            ...prev,
            [dlv.deliveryId]: {
              tone: 'ok',
              text: `已上传至 ${res?.folder?.path || '/业务需求文档'}`,
            },
          }));
        } catch (err) {
          setStatusById((prev) => ({
            ...prev,
            [dlv.deliveryId]: { tone: 'err', text: err?.message || '上传至需求平台失败，请重试' },
          }));
        } finally {
          busyRef.current = false;
          setBusyId('');
        }
      };

      const handleDownload = async (dlv) => {
        if (busyRef.current) return;
        busyRef.current = true;
        setBusyId(dlv.deliveryId);
        setStatusById((prev) => ({ ...prev, [dlv.deliveryId]: { tone: 'info', text: '' } }));
        try {
          const currentSessionId = props?.sessionId ?? null;
          const hostId = props?.hostId !== undefined ? props.hostId : resolveSessionHostId(sessions, currentSessionId);
          const outcome = await downloadDeliverableFile({
            delivery: dlv,
            sessionId: currentSessionId,
            hostId,
            sessions,
            workspaceFiles,
            fileActions,
            downloadBlob,
          });
          setStatusById((prev) => ({
            ...prev,
            [dlv.deliveryId]: outcome.cancelled
              ? { tone: 'info', text: '已取消保存' }
              : { tone: 'ok', text: '已触发 Word 下载' },
          }));
        } catch (err) {
          setStatusById((prev) => ({
            ...prev,
            [dlv.deliveryId]: { tone: 'err', text: err?.message || '下载失败，请重试' },
          }));
        } finally {
          busyRef.current = false;
          setBusyId('');
        }
      };

      return h(
        'div',
        { className: 'heluo-wb-dlv-wrap', 'data-testid': 'wb-req-deliverable-list' },
        deliveries.map((dlv) => {
          const isBusy = busyId === dlv.deliveryId;
          const isUploadingRdp = busyId === `rdp:${dlv.deliveryId}`;
          const isRdpPanelOpen = rdpOpenId === dlv.deliveryId;
          const st = statusById[dlv.deliveryId];
          const uploadedRdp = rdpUploadedById[dlv.deliveryId] ?? null;
          const uploadedHref = sanitizePortalHref(uploadedRdp?.portalUrl);
          const selectedFolder = rdpFolderById[dlv.deliveryId]
            ?? rdpMeta?.defaultFolder
            ?? { id: '', name: '业务需求文档', path: '/业务需求文档' };
          const refs = [
            ...(dlv.reqCode ? [`需求:${dlv.reqCode}`] : []),
            ...(Array.isArray(dlv.sourceRefs) ? dlv.sourceRefs : []),
          ];
          const shownRefs = refs.slice(0, 4);
          const extraRefCount = refs.length - shownRefs.length;

          return h(
            'div',
            {
              key: dlv.deliveryId,
              className: 'heluo-wb-dlv-card',
              'data-testid': 'wb-req-deliverable-card',
              'data-delivery-id': dlv.deliveryId,
            },
            h(
              'div',
              { className: 'heluo-wb-dlv-head' },
              h(
                'div',
                { className: 'heluo-wb-dlv-title-box' },
                h('span', { className: 'heluo-wb-dlv-badge-doc', 'aria-hidden': 'true' }, 'W'),
                h(
                  'div',
                  { style: { minWidth: 0, flex: 1 } },
                  h('div', { className: 'heluo-wb-dlv-title' }, dlv.docTitle || dlv.fileName),
                  h(
                    'div',
                    { className: 'heluo-wb-dlv-sub' },
                    h('span', null, dlv.fileName),
                    h('span', null, `· ${formatByteSize(dlv.byteSize)}`),
                    dlv.sectionCount > 0 ? h('span', null, `· ${dlv.sectionCount} 节`) : null,
                  ),
                ),
              ),
              dlv.templateName
                ? h('span', { className: 'heluo-wb-dlv-pill' }, dlv.templateName)
                : null,
            ),
            shownRefs.length > 0
              ? h(
                'div',
                { className: 'heluo-wb-dlv-refs' },
                shownRefs.map((ref, idx) => h('span', { key: `${dlv.deliveryId}-ref-${idx}`, className: 'heluo-wb-dlv-ref' }, ref)),
                extraRefCount > 0 ? h('span', { className: 'heluo-wb-dlv-ref' }, `+${extraRefCount}`) : null,
              )
              : null,
            h(
              'div',
              { className: 'heluo-wb-dlv-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-dlv-btn primary',
                  'data-testid': 'wb-dlv-download-btn',
                  disabled: Boolean(busyId),
                  onClick: () => handleDownload(dlv),
                },
                isBusy ? '下载中...' : '下载 Word (.docx)',
              ),
              typeof props?.openFile === 'function' && dlv.docxPath
                ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'heluo-wb-dlv-btn',
                    'data-testid': 'wb-dlv-preview-btn',
                    onClick: () => props.openFile(dlv.docxPath),
                  },
                  '侧边栏预览',
                )
                : null,
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-dlv-btn',
                  'data-testid': 'wb-dlv-upload-rdp-btn',
                  disabled: Boolean(busyId),
                  onClick: () => void handleOpenRdpPanel(dlv),
                },
                isUploadingRdp ? '上传中...' : (uploadedRdp ? '再次上传至需求平台' : '上传至需求平台'),
              ),
              st?.text
                ? h('span', { className: `heluo-wb-dlv-status${st.tone === 'err' ? ' err' : ''}`, 'data-testid': 'wb-dlv-status' }, st.text)
                : null,
              uploadedHref
                ? h(
                  'a',
                  {
                    href: uploadedHref,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'heluo-wb-dlv-link',
                    'data-testid': 'wb-dlv-rdp-open-link',
                    onClick: (e) => {
                      e.preventDefault();
                      openExternalUrl(uploadedHref);
                    },
                  },
                  '查看文档 ↗',
                )
                : null,
            ),
            isRdpPanelOpen
              ? h(
                'div',
                { className: 'heluo-wb-dlv-rdp-panel', 'data-testid': 'wb-dlv-rdp-panel' },
                h('div', { style: { fontSize: '11.5px', fontWeight: 600 } }, '选择归档目录（业务需求说明书 · 默认 /业务需求文档）'),
                h(RdpFolderPicker, {
                  folderTree: rdpMeta?.folderTree ?? null,
                  selectedFolder,
                  onSelect: (folder) => setRdpFolderById((prev) => ({ ...prev, [dlv.deliveryId]: folder })),
                  loading: rdpMetaLoading,
                  error: rdpMetaError,
                  onRetry: () => void loadRdpUploadMeta(dlv.deliveryId),
                  compact: true,
                  disabled: Boolean(busyId),
                  testIdPrefix: 'wb-dlv-folder',
                }),
                h(
                  'div',
                  { style: { display: 'flex', justifyContent: 'flex-end', gap: '6px' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-dlv-btn',
                      style: { height: '26px', fontSize: '11.5px' },
                      disabled: Boolean(busyId),
                      onClick: () => setRdpOpenId(''),
                    },
                    '取消',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-dlv-btn primary',
                      style: { height: '26px', fontSize: '11.5px' },
                      'data-testid': 'wb-dlv-rdp-confirm-btn',
                      disabled: Boolean(busyId) || rdpMetaLoading,
                      onClick: () => void handleConfirmUploadToRdp(dlv),
                    },
                    isUploadingRdp ? '上传中…' : '确认上传',
                  ),
                ),
              )
              : null,
          );
        }),
        ...oaDrafts.map((draft) => h(OaProposeDraftCard, { key: draft.draftId, draft })),
      );
    }

    function ReqDeliverToolRow(props) {
      const [expanded, setExpanded] = useState(false);
      useEffect(() => {
        ensureDeliverableStyle();
      }, []);

      const block = props?.block ?? {};
      const toolName = String(props?.toolName || block?.name || DELIVERABLE_TOOL_NAME);
      const isRenderTool = toolName === RENDER_TOOL_NAME;
      const isOaTool = toolName === OA_PROPOSE_TOOL_NAME;

      if (props?.phase === 'preparing') {
        return h(
          'div',
          { className: 'heluo-wb-toolrow', 'data-tool': toolName, 'data-state': 'preparing' },
          h(
            'div',
            { className: 'heluo-wb-toolrow-head' },
            h(
              'span',
              null,
              isOaTool
                ? '正在整理 OA 需求提出审批表单...'
                : (isRenderTool ? '正在按模板套壳渲染需求 Word 文档...' : '正在准备交付需求 Word 文档...'),
            ),
          ),
        );
      }

      const settled = 'kind' in block;
      const isErr = Boolean(settled && block.isError);
      const state = !settled ? 'running' : (isErr ? 'error' : 'ok');
      const rawText = settled ? extractToolResultText(block.content) : '';
      const dlv = state === 'ok' && !isOaTool ? parseDeliveryPayload(rawText) : null;
      const appendInfo = state === 'ok' && !isOaTool && !dlv ? parseRenderAppendPayload(rawText) : null;
      const oaDraft = state === 'ok' && isOaTool ? parseOaDraftPayload(rawText) : null;

      let summaryText = isOaTool
        ? '正在生成 OA 需求提出审批表单...'
        : (isRenderTool ? '正在按母版样式渲染 .docx 并生成交付卡片...' : '正在校验 .docx 结构并登记交付卡片...');
      if (state === 'error') {
        summaryText = `${isOaTool ? 'OA 审批表单处理失败' : (isRenderTool ? '模板渲染失败' : '交付校验未通过')}：${block.error?.message || rawText || '未知错误'}`;
      } else if (state === 'ok') {
        if (oaDraft) {
          summaryText = `已生成 OA 需求提出审批单 · 《${oaDraft.requirementName || '待补充名称'}》（关联 ${oaDraft.docs.length} 份文档，可在下方直接修改并发送）`;
        } else if (isOaTool) {
          summaryText = '已完成 OA 审批提交流程';
        } else if (dlv) {
          summaryText = `已生成交付卡片 · 《${dlv.docTitle}》 · ${dlv.templateName || '标准模板'}`;
        } else if (appendInfo) {
          summaryText = `已暂存文档草稿（第 ${appendInfo.chunkIndex} 批，+${appendInfo.addedSections} 节，累计 ${appendInfo.totalSections} 节）${appendInfo.docTitle ? ` · 《${appendInfo.docTitle}》` : ''}`;
        } else {
          summaryText = isRenderTool ? '已完成模板套壳渲染与交付' : '已完成需求文档交付校验';
        }
      }

      return h(
        'div',
        { className: 'heluo-wb-toolrow', 'data-tool': toolName, 'data-state': state },
        h(
          'div',
          { className: 'heluo-wb-toolrow-head' },
          h('span', { style: { color: state === 'error' ? 'var(--dsw-alias-state-error-primary)' : undefined } }, summaryText),
          dlv
            ? h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-toolrow-btn',
                onClick: () => setExpanded((v) => !v),
              },
              expanded ? '收起' : '详情',
            )
            : null,
        ),
        expanded && dlv
          ? h(
            'div',
            { style: { fontSize: '11.5px', color: 'var(--dsw-alias-label-secondary)' } },
            `文件：${dlv.fileName} · 体积：${formatByteSize(dlv.byteSize)} · 引用来源：${Array.isArray(dlv.sourceRefs) ? dlv.sourceRefs.length : 0} 项`,
          )
          : null,
      );
    }

    // §7 Workbench Root & Fallback Drawer
    function WorkbenchRoot(props) {
      const {
        ctx,
        sessionId = null,
        getHostServices = null,
        fallbackMode = false,
        onCloseFallback,
      } = props;
      const t = useMemo(() => createTranslator(ctx), [ctx]);
      const brandLabels = useBrandLabels();
      const navToSection = useMemo(() => sectionNavigatorOf(ctx), [ctx]);

      const [bootstrap, setBootstrap] = useState(null);
      const [summary, setSummary] = useState(null);
      const [reqData, setReqData] = useState(null);
      const [loading, setLoading] = useState(true);
      const [busyAction, setBusyAction] = useState(false);
      const [globalError, setGlobalError] = useState('');
      const [notice, setNotice] = useState('');

      const [showTodos, setShowTodos] = useState(false);
      const [showCustomize, setShowCustomize] = useState(false);
      const [showClarifyModal, setShowClarifyModal] = useState(false);
      const [initialHandoff] = useState(() => consumeSessionHandoff(sessionId));
      const [restoredUiState] = useState(() => readSessionUiState(sessionId));
      const [showDocgenWorkspace, setShowDocgenWorkspace] = useState(() => Boolean(
        initialHandoff?.openDocgenWorkspace ?? restoredUiState?.showDocgenWorkspace,
      ));
      const [storySplitTarget, setStorySplitTarget] = useState(() => (
        initialHandoff?.storySplitTarget ?? restoredUiState?.storySplitTarget ?? null
      ));
      const [handoffTip, setHandoffTip] = useState(() => String(initialHandoff?.awaitingSendTip ?? ''));
      const [handoffAnchor, setHandoffAnchor] = useState(null);
      const handoffSeqRef = useRef(0);
      const clearHandoffTip = useCallback(() => {
        setHandoffTip('');
        setHandoffAnchor(null);
      }, []);
      const [handoffDocgenStep, setHandoffDocgenStep] = useState(() => String(
        initialHandoff?.docgenStep || restoredUiState?.docgenStep || '',
      ));
      const [dismissedAwaitingTipKey, setDismissedAwaitingTipKey] = useState(() => (
        initialHandoff?.awaitingSendTip ? '' : String(restoredUiState?.dismissedAwaitingTipKey || '')
      ));
      const [showUploadDocModal, setShowUploadDocModal] = useState(false);
      const [publishTargetDoc, setPublishTargetDoc] = useState(null);
      const [pendingPrompt, setPendingPrompt] = useState(null);
      const [pendingLocalFiles, setPendingLocalFiles] = useState([]);
      const [showManualSignInGuide, setShowManualSignInGuide] = useState(false);

      const [activeBoardTab, setActiveBoardTab] = useState('requirement');
      const [progressCollapsed, setProgressCollapsed] = useState(() => Boolean(
        initialHandoff?.collapseProgress ?? restoredUiState?.progressCollapsed,
      ));
      const [reqView, setReqView] = useState('manager');
      const [implView, setImplView] = useState('responsible');
      const [projView, setProjView] = useState('responsible');
      const [activeDomain, setActiveDomain] = useState(() => initialHandoff?.domain || restoredUiState?.activeDomain || 'requirement');
      const [reqSubTab, setReqSubTab] = useState(() => initialHandoff?.subTab || restoredUiState?.reqSubTab || 'docs');

      // 实时记忆当前会话的视图与步骤，避免切换去预览 .md 等右侧页签后再切回工作台时重置回首页
      useEffect(() => {
        writeSessionUiState(sessionId, {
          showDocgenWorkspace,
          storySplitTarget,
          docgenStep: handoffDocgenStep,
          dismissedAwaitingTipKey,
          activeDomain,
          reqSubTab,
          progressCollapsed,
        });
      }, [sessionId, showDocgenWorkspace, storySplitTarget, handoffDocgenStep, dismissedAwaitingTipKey, activeDomain, reqSubTab, progressCollapsed]);

      // 若同一挂载实例切换了 sessionId，也消费对应新会话的来源承接上下文或恢复已记忆视图
      const prevSessionIdRef = useRef(sessionId);
      useEffect(() => {
        if (prevSessionIdRef.current === sessionId) return;
        prevSessionIdRef.current = sessionId;
        const handoff = consumeSessionHandoff(sessionId);
        if (handoff) {
          if (handoff.domain) setActiveDomain(handoff.domain);
          if (handoff.subTab) setReqSubTab(handoff.subTab);
          if (handoff.storySplitTarget) {
            setStorySplitTarget(handoff.storySplitTarget);
            setShowDocgenWorkspace(false);
          } else if (handoff.openDocgenWorkspace) {
            setShowDocgenWorkspace(true);
            setStorySplitTarget(null);
          }
          if (handoff.docgenStep) setHandoffDocgenStep(handoff.docgenStep);
          if (handoff.collapseProgress) setProgressCollapsed(true);
          if (handoff.awaitingSendTip) {
            setHandoffTip(handoff.awaitingSendTip);
            setDismissedAwaitingTipKey('');
          }
          return;
        }
        const saved = readSessionUiState(sessionId);
        if (saved) {
          setShowDocgenWorkspace(Boolean(saved.showDocgenWorkspace));
          setStorySplitTarget(saved.storySplitTarget || null);
          setHandoffDocgenStep(String(saved.docgenStep || ''));
          setDismissedAwaitingTipKey(String(saved.dismissedAwaitingTipKey || ''));
          if (saved.activeDomain) setActiveDomain(saved.activeDomain);
          if (saved.reqSubTab) setReqSubTab(saved.reqSubTab);
          setProgressCollapsed(Boolean(saved.progressCollapsed));
        }
      }, [sessionId]);
      const [myDocScope, setMyDocScope] = useState('mine');
      const [myDocSearch, setMyDocSearch] = useState('');
      const [selectedOaDocs, setSelectedOaDocs] = useState([]);
      const [myDocsData, setMyDocsData] = useState({
        items: [],
        totalRows: 0,
        totalPages: 0,
        currentPage: 1,
        nextPage: null,
        hasMore: false,
        portalUrl: '',
        loading: false,
        loadingMore: false,
        error: '',
      });
      const [reqListView, setReqListView] = useState('managedByMe');
      const [reqSearch, setReqSearch] = useState('');
      const [devRefreshToken, setDevRefreshToken] = useState(0);
      const [startingChangeId, setStartingChangeId] = useState('');
      const [domainLoading, setDomainLoading] = useState(false);

      useEffect(() => {
        if (activeDomain !== 'dev') setDomainLoading(false);
      }, [activeDomain]);

      const summarySeqRef = useRef(0);
      const summaryAbortRef = useRef(null);
      const myDocsSeqRef = useRef(0);
      const myDocsAbortRef = useRef(null);
      const myDocScopeRef = useRef(myDocScope);
      myDocScopeRef.current = myDocScope;
      const myDocSearchRef = useRef(myDocSearch);
      myDocSearchRef.current = myDocSearch;
      const myDocsDataRef = useRef(myDocsData);
      myDocsDataRef.current = myDocsData;
      const reqSearchRef = useRef(reqSearch);
      reqSearchRef.current = reqSearch;

      const loadMyReqDocs = useCallback(async ({
        scope = myDocScopeRef.current,
        search = myDocSearchRef.current,
        page = 1,
        append = false,
      } = {}) => {
        const mySeq = ++myDocsSeqRef.current;
        if (myDocsAbortRef.current) myDocsAbortRef.current.abort();
        const ac = new AbortController();
        myDocsAbortRef.current = ac;

        setMyDocsData((prev) => ({
          ...prev,
          loading: !append,
          loadingMore: append,
          error: '',
          ...(append ? {} : { items: [], hasMore: false, nextPage: null }),
        }));
        try {
          const res = await workbenchApi.listMyReqDocs(
            { scope, search: String(search ?? '').trim(), currentPage: page, numPerPage: 10 },
            { signal: ac.signal },
          );
          if (mySeq !== myDocsSeqRef.current) return;
          const nextItems = Array.isArray(res?.items) ? res.items : [];
          setMyDocsData((prev) => {
            const mergedItems = append ? [...prev.items, ...nextItems] : nextItems;
            const totalRows = scope === 'assigned'
              ? mergedItems.length
              : Number(res?.totalRows ?? mergedItems.length);
            return {
              ...prev,
              items: mergedItems,
              totalRows,
              totalPages: Number(res?.totalPages ?? 0),
              currentPage: Number(res?.currentPage ?? page),
              nextPage: res?.nextPage ?? null,
              hasMore: Boolean(res?.hasMore),
              portalUrl: String(res?.portalUrl ?? prev.portalUrl ?? ''),
              loading: false,
              loadingMore: false,
              error: '',
            };
          });
        } catch (err) {
          if (err?.name !== 'AbortError' && mySeq === myDocsSeqRef.current) {
            setMyDocsData((prev) => ({
              ...prev,
              loading: false,
              loadingMore: false,
              error: err?.message || '需求文档列表加载失败',
            }));
          }
        }
      }, []);

      useEffect(() => {
        if (!showTodos || typeof document === 'undefined') return undefined;
        const onDocDown = (e) => {
          if (e.target && typeof e.target.closest === 'function' && !e.target.closest('.heluo-wb-todo-wrap')) {
            setShowTodos(false);
          }
        };
        document.addEventListener('mousedown', onDocDown);
        return () => document.removeEventListener('mousedown', onDocDown);
      }, [showTodos]);

      useEffect(() => {
        if (!notice) return undefined;
        const timer = setTimeout(() => setNotice(''), 5000);
        return () => clearTimeout(timer);
      }, [notice]);

      const loadMyReqDocsRef = useRef(loadMyReqDocs);
      loadMyReqDocsRef.current = loadMyReqDocs;

      const loadAll = useCallback(async ({ refresh = false } = {}) => {
        const mySeq = ++summarySeqRef.current;
        if (summaryAbortRef.current) summaryAbortRef.current.abort();
        const ac = new AbortController();
        summaryAbortRef.current = ac;

        setLoading(true);
        setGlobalError('');
        try {
          const boot = await workbenchApi.getBootstrap(
            refresh ? { query: { refresh: '1' }, signal: ac.signal } : { signal: ac.signal },
          );
          if (mySeq !== summarySeqRef.current) return;
          if (boot?.brand?.uiLabels) {
            brandStore.update(boot.brand.uiLabels);
          }
          setBootstrap(boot);
          if (!boot?.ready) {
            setSummary(null);
            setReqData(null);
            setMyDocsData((prev) => ({ ...prev, items: [], totalRows: 0, hasMore: false, loading: false, loadingMore: false, error: '' }));
            return;
          }
          setShowManualSignInGuide(false);

          void loadMyReqDocsRef.current({ scope: myDocScopeRef.current, search: myDocSearchRef.current, page: 1, append: false });
          const [sumRes, reqRes] = await Promise.all([
            workbenchApi.getSummary(
              { reqView, implView, projView, ...(refresh ? { refresh: '1' } : {}) },
              { signal: ac.signal },
            ),
            workbenchApi.getRequirements(
              { view: reqListView, search: reqSearchRef.current },
              { signal: ac.signal },
            ),
          ]);
          if (mySeq === summarySeqRef.current) {
            setSummary(sumRes);
            setReqData(reqRes);
          }
        } catch (err) {
          if (err?.name !== 'AbortError' && mySeq === summarySeqRef.current) {
            setGlobalError(err?.message || '工作台加载失败');
          }
        } finally {
          if (mySeq === summarySeqRef.current) {
            setLoading(false);
          }
        }
      }, [reqView, implView, projView, reqListView]);

      useEffect(() => {
        void loadAll();
        const unsubOa = subscribeOaSubmitted(() => {
          void loadMyReqDocsRef.current({ scope: myDocScopeRef.current, search: myDocSearchRef.current, page: 1, append: false });
        });
        return () => {
          unsubOa();
          if (summaryAbortRef.current) summaryAbortRef.current.abort();
          if (myDocsAbortRef.current) myDocsAbortRef.current.abort();
        };
      }, [loadAll]);

      const handleMyDocScopeChange = useCallback((nextScope) => {
        setMyDocScope(nextScope);
        myDocScopeRef.current = nextScope;
        void loadMyReqDocs({ scope: nextScope, search: myDocSearchRef.current, page: 1, append: false });
      }, [loadMyReqDocs]);

      const handleMyDocSearchSubmit = useCallback(() => {
        void loadMyReqDocs({ scope: myDocScopeRef.current, search: myDocSearchRef.current, page: 1, append: false });
      }, [loadMyReqDocs]);

      const handleMyDocSearchClear = useCallback(() => {
        setMyDocSearch('');
        myDocSearchRef.current = '';
        void loadMyReqDocs({ scope: myDocScopeRef.current, search: '', page: 1, append: false });
      }, [loadMyReqDocs]);

      const handleMyDocLoadMore = useCallback(() => {
        const cur = myDocsDataRef.current;
        if (!cur?.hasMore || cur.loading || cur.loadingMore) return;
        const nextPage = Number(cur.nextPage || (cur.currentPage + 1));
        void loadMyReqDocs({ scope: myDocScopeRef.current, search: myDocSearchRef.current, page: nextPage, append: true });
      }, [loadMyReqDocs]);

      const handleMyDocRetry = useCallback(() => {
        void loadMyReqDocs({ scope: myDocScopeRef.current, search: myDocSearchRef.current, page: 1, append: false });
      }, [loadMyReqDocs]);

      const handleToggleOaDocSelect = useCallback((doc) => {
        const docId = String(doc?.docId ?? '').trim();
        if (!docId) return;
        setSelectedOaDocs((prev) => {
          const list = Array.isArray(prev) ? prev : [];
          if (list.some((item) => item.docId === docId)) {
            return list.filter((item) => item.docId !== docId);
          }
          if (list.length >= 20) {
            setGlobalError('单次 OA审批 最多勾选 20 份需求文档');
            return list;
          }
          return [...list, doc];
        });
      }, []);

      const handleClearOaDocSelection = useCallback(() => {
        setSelectedOaDocs([]);
      }, []);

      const handleBodyScroll = useCallback((e) => {
        if (activeDomain !== 'requirement' || reqSubTab !== 'docs') return;
        const target = e?.currentTarget;
        if (!target) return;
        const remaining = Number(target.scrollHeight) - Number(target.scrollTop) - Number(target.clientHeight);
        if (Number.isFinite(remaining) && remaining <= 48) {
          handleMyDocLoadMore();
        }
      }, [activeDomain, reqSubTab, handleMyDocLoadMore]);

      const prefs = bootstrap?.preferences || {
        rolePreset: 'req_mgr',
        visibleBoards: ['requirement', 'implementation', 'project'],
        boardOrder: ['requirement', 'implementation', 'project'],
        visibleDomains: ['requirement', 'dev', 'delivery', 'insight'],
        domainOrder: ['requirement', 'project', 'dev', 'test', 'delivery', 'insight'],
      };

      const hostServices = typeof getHostServices === 'function' ? getHostServices() : {};
      const resolvedSessionId = sessionId ?? hostServices.activeSessionId ?? null;
      const draftBridge = useMemo(
        () => resolveDraftBridge({
          ctx,
          conversation: hostServices.conversation,
          sessions: hostServices.sessions,
          uiWorkspace: hostServices.uiWorkspace,
          workspaces: hostServices.workspaces,
          sessionId: resolvedSessionId,
          onNewSessionOpened: hostServices.openWorkbenchInSession,
        }),
        [
          ctx,
          hostServices.conversation,
          hostServices.sessions,
          hostServices.uiWorkspace,
          hostServices.workspaces,
          resolvedSessionId,
          hostServices.openWorkbenchInSession,
        ],
      );

      // 非智能生成工作区（如 OA 审批）展示左侧发送提示时，用户一点发送即自动清除
      useEffect(() => {
        if (!handoffTip || showDocgenWorkspace || typeof draftBridge.watchDraftConsumed !== 'function') {
          return undefined;
        }
        return draftBridge.watchDraftConsumed(() => {
          clearHandoffTip();
        });
      }, [handoffTip, showDocgenWorkspace, draftBridge, clearHandoffTip]);

      const handleTeamChange = async (nextTeamId) => {
        const cleanId = String(nextTeamId ?? '').trim();
        const teams = Array.isArray(bootstrap?.profile?.teams) ? bootstrap.profile.teams : [];
        const matchedTeam = teams.find((tItem) => tItem.id === cleanId) ?? null;
        setBootstrap((prev) => (prev ? { ...prev, activeTeam: matchedTeam, preferences: { ...prev.preferences, activeTeamId: cleanId } } : prev));
        try {
          const res = await workbenchApi.savePreferences({ activeTeamId: cleanId });
          setBootstrap((prev) => (prev ? { ...prev, preferences: res.preferences } : prev));
        } catch (err) {
          setGlobalError(err?.message || '切换分队保存失败');
        }
      };

      const handleSavePreferences = async (patch, { closeAfter = true } = {}) => {
        setBusyAction(true);
        try {
          const res = await workbenchApi.savePreferences(patch);
          setBootstrap((prev) => (prev ? { ...prev, preferences: res.preferences } : prev));
          if (closeAfter) setShowCustomize(false);
          return res.preferences;
        } finally {
          setBusyAction(false);
        }
      };

      const handleBuildPrompt = async (payload, rawLocalFiles = []) => {
        setBusyAction(true);
        setGlobalError('');
        try {
          const result = await workbenchApi.buildPrompt(payload);
          setShowClarifyModal(false);
          setPendingLocalFiles(Array.isArray(rawLocalFiles) ? rawLocalFiles : []);
          setPendingPrompt(result);
        } catch (err) {
          setGlobalError(err?.message || '生成提示词失败');
        } finally {
          setBusyAction(false);
        }
      };

      const handleStartChangeDev = async (change) => {
        const code = String(change?.code ?? '').trim();
        const key = String(change?.id || code);
        if (!code) {
          setGlobalError('当前变更缺少编号，无法插入变更提示词');
          return;
        }
        setStartingChangeId(key);
        setGlobalError('');
        try {
          const tplRes = await workbenchApi.getDevopsChangePromptTemplate();
          if (!tplRes.ok) {
            if (tplRes.code !== 'aborted') {
              setGlobalError(tplRes.message || '变更提示词模板读取失败');
            }
            return;
          }
          const promptText = renderDevopsChangePromptText(tplRes.template, code, tplRes.placeholder);
          if (draftBridge.canWriteDraft) {
            const out = draftBridge.writeDraft(promptText, 'replace');
            if (out.ok) {
              setNotice(`已插入变更 ${code} 的开发提示词至当前草稿箱（未自动发送）`);
              return;
            }
          }
          const copied = await copyTextToClipboard(promptText).catch(() => false);
          if (copied) {
            setNotice(`当前编辑器暂不可写，已复制变更 ${code} 的开发提示词到剪贴板`);
            return;
          }
          setGlobalError('当前编辑器不可用，无法插入变更提示词');
        } finally {
          setStartingChangeId('');
        }
      };

      const handleDeliverDraftDirect = async (result, rawLocalFiles = [], options = {}) => {
        const fileList = Array.isArray(rawLocalFiles) ? rawLocalFiles : [];
        const preferNewSession = options?.openNewSession === true && draftBridge.canOpenNewSession;
        const tipText = String(options?.handoffTip ?? '').trim()
          || '提示词已填入左侧对话框，请核对提示词与附件后点击发送，大模型回复后右侧工作区将自动同步。';
        if (preferNewSession) {
          const out = await draftBridge.writeDraftInNewSession(result.prompt, fileList, {
            domain: 'requirement',
            subTab: options?.subTab || 'docs',
            openDocgenWorkspace: options?.storySplitTarget ? false : (options?.openDocgenWorkspace !== false),
            storySplitTarget: options?.storySplitTarget || null,
            docgenSessionId: options?.docgenSessionId || '',
            docgenStep: options?.docgenStep || '',
            collapseProgress: true,
            awaitingSendTip: tipText,
          });
          if (out.ok) {
            setHandoffTip(tipText);
            const attPart = out.attachedCount > 0 ? `并带入 ${out.attachedCount} 个附件` : '';
            setNotice(`已在新会话草稿箱填入提示词${attPart}（未自动发送）`);
            return;
          }
          setPendingLocalFiles(fileList);
          setPendingPrompt(result);
          return;
        }
        if (draftBridge.canWriteDraft) {
          const out = draftBridge.writeDraft(result.prompt, 'replace', fileList);
          if (out.ok) {
            if (!options?.suppressRootTip) {
              setHandoffTip(tipText);
            }
            const attPart = out.attachedCount > 0 ? `并带入 ${out.attachedCount} 个附件` : '';
            setNotice(`已写入当前会话草稿箱${attPart}（未自动发送）`);
            return;
          }
        }
        setPendingLocalFiles(fileList);
        setPendingPrompt(result);
      };

      const handleDocgenLanded = () => {
        void loadMyReqDocs({ scope: myDocScopeRef.current, search: myDocSearchRef.current, page: 1, append: false });
      };

      const handleClarifyDirectSubmit = async (payload, rawLocalFiles = [], options = {}) => {
        setBusyAction(true);
        setGlobalError('');
        try {
          const result = await workbenchApi.buildPrompt(payload);
          const fileList = Array.isArray(rawLocalFiles) ? rawLocalFiles : [];
          const preferNewSession = options?.openNewSession !== false && draftBridge.canOpenNewSession;
          const handoffSpec = options?.handoffSpec ?? (payload?.actionKey === 'req.oa.propose'
            ? {
              domain: 'requirement',
              subTab: 'docs',
              openDocgenWorkspace: false,
              collapseProgress: true,
              awaitingSendTip: '已填入左侧对话框，请点击发送',
            }
            : null);
          if (preferNewSession) {
            const out = await draftBridge.writeDraftInNewSession(result.prompt, fileList, handoffSpec);
            setShowClarifyModal(false);
            if (out.ok) {
              const attPart = out.attachedCount > 0 ? `并带入 ${out.attachedCount} 个附件` : '';
              const warnPart = out.attachmentWarning ? `（注意：${out.attachmentWarning}）` : '';
              setNotice(`已在新会话草稿箱填入提示词${attPart}（未自动发送）${warnPart}`);
              return;
            }
            setPendingLocalFiles(fileList);
            setPendingPrompt(result);
            setGlobalError(out.reason || '未能自动新建会话，请在下方确认并复制或写入当前会话');
            return;
          }
          if (draftBridge.canWriteDraft) {
            const out = draftBridge.writeDraft(result.prompt, 'replace', fileList);
            setShowClarifyModal(false);
            if (out.ok) {
              if (handoffSpec?.awaitingSendTip) {
                handoffSeqRef.current += 1;
                setHandoffTip(handoffSpec.awaitingSendTip);
                setHandoffAnchor(options?.cueAnchor
                  ? { ...options.cueAnchor, seq: handoffSeqRef.current }
                  : null);
              }
              return;
            }
            setPendingLocalFiles(fileList);
            setPendingPrompt(result);
            return;
          }
          setShowClarifyModal(false);
          setPendingLocalFiles(fileList);
          setPendingPrompt(result);
        } finally {
          setBusyAction(false);
        }
      };

      const handleTriggerOaApprove = async (docs, cueAnchor = { target: 'batch-oa' }) => {
        const cleanDocs = (Array.isArray(docs) ? docs : []).filter((d) => d && d.docId);
        if (cleanDocs.length === 0) return;
        await handleClarifyDirectSubmit(
          {
            actionKey: 'req.oa.propose',
            docs: cleanDocs.map((d) => ({
              docId: d.docId,
              iid: d.iid,
              code: d.code,
              name: d.name,
              version: d.version,
              lastPubVersion: d.lastPubVersion,
              departmentName: d.departmentName,
              ownerName: d.ownerName,
              docType: d.docType,
              createdDate: d.createdDate,
            })),
          },
          [],
          { openNewSession: false, cueAnchor },
        );
        setSelectedOaDocs([]);
      };

      const renderNotReady = () => {
        const isConfigMissing = bootstrap?.reason === 'CONFIG_MISSING';
        if (isConfigMissing) {
          return h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
            h(
              'div',
              { className: 'heluo-wb-card', 'data-testid': 'wb-fail-closed-card' },
              h('strong', null, t('status.configMissingTitle')),
              h(
                'p',
                { style: { margin: 0, fontSize: '12px', color: 'var(--wb-text-sub)' } },
                t('status.configMissingDesc'),
              ),
              h(
                'div',
                { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                h(
                  'button',
                  { type: 'button', className: 'heluo-wb-btn-sm solid', onClick: () => loadAll({ refresh: true }) },
                  t('status.retry'),
                ),
                h(
                  'button',
                  { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => setShowCustomize(true) },
                  t('status.openConnectionSettings'),
                ),
              ),
            ),
            h(ConnectionSettingsForm, { compact: true, onSaved: () => loadAll({ refresh: true }) }),
          );
        }

        const handleGoToSignIn = () => {
          if (navToSection && navToSection(SECTION_FORGE_IAM)) {
            setShowManualSignInGuide(false);
            return;
          }
          setShowManualSignInGuide(true);
        };

        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
          h(
            'div',
            { className: 'heluo-wb-card', 'data-testid': 'wb-fail-closed-card' },
            h('strong', null, t('status.unauthorizedTitle')),
            h(
              'p',
              { style: { margin: 0, fontSize: '12px', color: 'var(--wb-text-sub)' } },
              bootstrap?.error?.message || t('status.unauthorizedDesc'),
            ),
            h(
              'div',
              { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm solid',
                  'data-testid': 'wb-goto-signin-btn',
                  onClick: handleGoToSignIn,
                },
                t('status.goToSignIn'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'heluo-wb-btn-sm',
                  'data-testid': 'wb-refresh-status-btn',
                  onClick: () => loadAll({ refresh: true }),
                },
                t('status.refreshStatus'),
              ),
            ),
            showManualSignInGuide
              ? h(
                'div',
                { className: 'heluo-wb-banner', style: { margin: 0 }, 'data-testid': 'wb-signin-manual-guide' },
                t('status.unauthorizedSignInGuide'),
              )
              : null,
          ),
        );
      };

      const orderedVisibleBoards = prefs.boardOrder.filter((k) => prefs.visibleBoards.includes(k));
      const exposedVisibleDomains = prefs.domainOrder.filter(
        (k) => EXPOSED_DOMAINS.includes(k) && prefs.visibleDomains.includes(k),
      );
      const orderedVisibleDomains = exposedVisibleDomains.length > 0
        ? exposedVisibleDomains
        : [...EXPOSED_DOMAINS];
      const effectiveBoardTab = orderedVisibleBoards.includes(activeBoardTab)
        ? activeBoardTab
        : (orderedVisibleBoards[0] || null);
      const effectiveDomain = orderedVisibleDomains.includes(activeDomain)
        ? activeDomain
        : (orderedVisibleDomains[0] || 'requirement');
      const effectiveDomainMeta = DOMAIN_TABS.find((d) => d.key === effectiveDomain)
        || { key: effectiveDomain, label: effectiveDomain, phase1: false };

      const renderActiveBoard = () => {
        if (effectiveBoardTab === 'requirement') {
          return h(RequirementBoard, {
            data: summary?.boards?.requirement,
            view: reqView,
            onViewChange: setReqView,
          });
        }
        if (effectiveBoardTab === 'implementation') {
          return h(ImplementationBoard, {
            data: summary?.boards?.implementation,
            view: implView,
            onViewChange: setImplView,
          });
        }
        if (effectiveBoardTab === 'project') {
          return h(ProjectBoard, {
            data: summary?.boards?.project,
            view: projView,
            onViewChange: setProjView,
          });
        }
        return null;
      };

      return h(
        'div',
        { className: 'heluo-wb-root', 'data-plugin-id': PLUGIN_ID },
        h('style', { id: STYLE_ID }, CSS),
        fallbackMode
          ? h(
            'div',
            { className: 'heluo-wb-banner heluo-wb-banner-warn' },
            h('span', null, t('banner.drawerFallback')),
            onCloseFallback ? h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: onCloseFallback }, '关闭') : null,
          )
          : null,
        h(TopBar, {
          bootstrap,
          summary,
          showTodos,
          onToggleTodos: () => setShowTodos((v) => !v),
          onCloseTodos: () => setShowTodos(false),
          onTeamChange: handleTeamChange,
          onOpenCustomize: () => setShowCustomize(true),
          onRefresh: () => {
            setDevRefreshToken((v) => v + 1);
            void loadAll({ refresh: true });
          },
          loading: Boolean(loading || domainLoading),
          busyAction,
          t,
        }),
        handoffTip && !showDocgenWorkspace && !storySplitTarget && !handoffAnchor
          ? h(DraftHandoffCue, {
            text: handoffTip,
            pulseKey: handoffTip,
            testId: 'wb-handoff-banner',
            autoFadeMs: 4500,
            style: { margin: '6px 10px 0' },
            onDismiss: clearHandoffTip,
          })
          : null,
        notice
          ? h(
            'div',
            { className: 'heluo-wb-banner' },
            h('span', null, notice),
            h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: () => setNotice('') }, '×'),
          )
          : null,
        globalError ? h('div', { className: 'heluo-wb-banner heluo-wb-banner-err' }, globalError) : null,
        loading && !bootstrap
          ? h('div', { className: 'heluo-wb-body' }, h(LoadingBar, { text: t('status.loading'), testId: 'wb-init-loading' }))
          : null,
        bootstrap && !bootstrap.ready
          ? h('div', { className: 'heluo-wb-body' }, renderNotReady())
          : (bootstrap?.ready
            ? h(
              React.Fragment,
              null,
              orderedVisibleBoards.length > 0
                ? h(
                  'div',
                  { className: 'heluo-wb-prog-sec' },
                  h(
                    'div',
                    { className: 'heluo-wb-prog-card' },
                    h(
                      'div',
                      { className: 'heluo-wb-prog-head' },
                      h(
                        'div',
                        { className: 'heluo-wb-prog-pills', role: 'tablist', 'aria-label': '进展看板切换' },
                        orderedVisibleBoards.map((boardKey) =>
                          h(
                            'button',
                            {
                              key: boardKey,
                              type: 'button',
                              role: 'tab',
                              'aria-selected': effectiveBoardTab === boardKey && !progressCollapsed,
                              'data-testid': `wb-prog-pill-${boardKey}`,
                              className: `heluo-wb-prog-pill${effectiveBoardTab === boardKey ? ' active' : ''}`,
                              onClick: () => {
                                setActiveBoardTab(boardKey);
                                setProgressCollapsed(false);
                              },
                            },
                            BOARD_LABELS[boardKey] || boardKey,
                          ),
                        ),
                      ),
                      h(
                        'div',
                        { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0 } },
                        loading
                          ? h(
                            'span',
                            { className: 'heluo-wb-prog-loading', role: 'status', 'aria-live': 'polite', 'data-testid': 'wb-prog-loading' },
                            h(LoadingSpinner, { small: true }),
                            '更新中',
                          )
                          : null,
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'heluo-wb-prog-collapse',
                            'data-testid': 'wb-prog-collapse',
                            onClick: () => setProgressCollapsed((c) => !c),
                          },
                          progressCollapsed ? '展开 ▾' : '收起 ▴',
                        ),
                      ),
                    ),
                    !progressCollapsed
                      ? h('div', { className: `heluo-wb-prog-body${loading ? ' heluo-wb-dimmed' : ''}` }, renderActiveBoard())
                      : null,
                  ),
                )
                : null,
              orderedVisibleDomains.length > 1
                ? h(
                  'div',
                  { className: 'heluo-wb-tabs', role: 'tablist', 'aria-label': '工作台领域页签' },
                  orderedVisibleDomains.map((key) => {
                    const meta = DOMAIN_TABS.find((d) => d.key === key) || { key, label: key, phase1: false };
                    return h(
                      'button',
                      {
                        key,
                        type: 'button',
                        role: 'tab',
                        'aria-selected': effectiveDomain === key,
                        'data-testid': `wb-domain-tab-${key}`,
                        title: meta.phase1 ? meta.label : `${meta.label}（二期待澄清）`,
                        className: `heluo-wb-tab${effectiveDomain === key ? ' active' : ''}`,
                        onClick: () => setActiveDomain(key),
                      },
                      meta.label,
                    );
                  }),
                )
                : null,
              h(
                'div',
                { className: 'heluo-wb-body', onScroll: handleBodyScroll },
                typeof DOMAIN_VIEW_RENDERERS[effectiveDomain] === 'function'
                  ? DOMAIN_VIEW_RENDERERS[effectiveDomain]({
                    reqData,
                    myDocsData,
                    reqSubTab,
                    setReqSubTab,
                    myDocScope,
                    myDocSearch,
                    handleMyDocScopeChange,
                    setMyDocSearch,
                    handleMyDocSearchSubmit,
                    handleMyDocSearchClear,
                    handleMyDocLoadMore,
                    handleMyDocRetry,
                    selectedOaDocs,
                    handleToggleOaDocSelect,
                    handleClearOaDocSelection,
                    handleTriggerOaApprove,
                    setShowUploadDocModal,
                    setPublishTargetDoc,
                    busyAction,
                    reqListView,
                    reqSearch,
                    setReqSearch,
                    loadAll,
                    setReqListView,
                    setShowClarifyModal,
                    showDocgenWorkspace,
                    setShowDocgenWorkspace,
                    storySplitTarget,
                    setStorySplitTarget,
                    setProgressCollapsed,
                    handoffTip,
                    setHandoffTip,
                    handoffAnchor,
                    clearHandoffTip,
                    handoffDocgenStep,
                    setHandoffDocgenStep,
                    dismissedAwaitingTipKey,
                    setDismissedAwaitingTipKey,
                    watchDraftConsumed: draftBridge.watchDraftConsumed,
                    canOpenNewSession: draftBridge.canOpenNewSession,
                    hostSessionId: sessionId || (typeof getHostServices === 'function' ? getHostServices()?.activeSessionId : null) || null,
                    hostSessions: props?.sessions ?? (typeof getHostServices === 'function' ? getHostServices()?.sessions : null) ?? null,
                    workspaceFiles: props?.workspaceFiles ?? (typeof getHostServices === 'function' ? getHostServices()?.workspaceFiles : null) ?? null,
                    fileActions: props?.fileActions ?? (typeof getHostServices === 'function' ? getHostServices()?.fileActions : null) ?? null,
                    downloadBlob: props?.downloadBlob ?? workbenchApi.downloadDeliverableBlob,
                    handleDeliverDraftDirect,
                    handleDocgenLanded,
                    setNotice,
                    handleBuildPrompt,
                    handleStartChangeDev,
                    startingChangeId,
                    devRefreshToken,
                    setDomainLoading,
                    activeTeam: bootstrap?.activeTeam ?? null,
                    teams: bootstrap?.profile?.teams ?? [],
                    brandLabels,
                    loading,
                    t,
                  })
                  : renderPhase2Placeholder(t, effectiveDomainMeta),
              ),
            )
            : null),
        showCustomize
          ? h(CustomPreferencesModal, {
            initialPrefs: prefs,
            onClose: () => setShowCustomize(false),
            onSave: handleSavePreferences,
            onConfigUpdated: () => loadAll({ refresh: true }),
            busy: busyAction,
          })
          : null,
        LEGACY_REQ_CLARIFY_UI_ENABLED && showClarifyModal
          ? h(ReqClarifyModal, {
            initialRequirements: reqData?.requirements?.items || [],
            canOpenNewSession: draftBridge.canOpenNewSession,
            brandLabels,
            onClose: () => setShowClarifyModal(false),
            onBuildPrompt: handleClarifyDirectSubmit,
            busy: busyAction,
          })
          : null,
        showUploadDocModal
          ? h(RdpDocUploadModal, {
            onClose: () => setShowUploadDocModal(false),
            onUploaded: (res) => {
              setNotice(`已上传业务需求文档至 ${res?.folder?.path || '/业务需求文档'}`);
              void loadMyReqDocs({ scope: myDocScopeRef.current, search: myDocSearchRef.current, page: 1, append: false });
            },
          })
          : null,
        publishTargetDoc
          ? h(RdpDocPublishModal, {
            doc: publishTargetDoc,
            onClose: () => setPublishTargetDoc(null),
            onPublished: (res, docItem) => {
              const verLabel = res?.lastPubVersion ? `（v${res.lastPubVersion}）` : '';
              setNotice(`文档《${docItem?.name || '需求文档'}》已发版${verLabel}`);
              void loadMyReqDocs({ scope: myDocScopeRef.current, search: myDocSearchRef.current, page: 1, append: false });
            },
          })
          : null,
        pendingPrompt
          ? h(PromptConfirmModal, {
            result: pendingPrompt,
            localFiles: pendingLocalFiles,
            onRemoveLocalFile: (idx) => setPendingLocalFiles((prev) => prev.filter((_, i) => i !== idx)),
            draftBridge,
            onClose: () => {
              setPendingPrompt(null);
              setPendingLocalFiles([]);
            },
            onDelivered: (msg) => {
              setPendingPrompt(null);
              setPendingLocalFiles([]);
              setNotice(msg);
            },
          })
          : null,
      );
    }

    function createDrawerStore() {
      let open = false;
      const listeners = new Set();
      return {
        isOpen: () => open,
        setOpen(next) {
          open = Boolean(next);
          for (const fn of listeners) fn();
        },
        toggle() {
          open = !open;
          for (const fn of listeners) fn();
        },
        subscribe(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      };
    }

    function BundleConfigPanel() {
      return h(
        'div',
        null,
        h('style', { id: 'heluo-forge-devops-workbench-cfg-style' }, CFG_CSS),
        h(ConnectionSettingsForm, { compact: false }),
      );
    }

    // §8 Cordis Client Registration
    const inject = ['slots', 'locale'];

    function apply(ctx) {
      const drawerStore = createDrawerStore();
      let sidebarRightRef = null;
      let layoutRef = null;
      let conversationRef = null;
      let sessionsRef = null;
      let uiWorkspaceRef = null;
      let workspacesRef = null;
      let fileActionsRef = null;
      let workspaceFilesRef = null;
      let footerEntryDisposer = null;
      let hasTopSidebarSlot = false;
      let pendingOpenCleanup = null;
      let pendingSessionOpenCleanup = null;
      let keepWorkbenchAcrossNewSessions = false;
      let lastMountedSessionId = null;

      const tryOpenRightTab = () => {
        if (!sidebarRightRef || typeof sidebarRightRef.openTab !== 'function') return false;
        try {
          sidebarRightRef.openTab(TAB_KIND);
          return true;
        } catch {
          return false;
        }
      };

      const openWorkbenchInSession = (targetSessionId = null) => {
        if (pendingSessionOpenCleanup) {
          pendingSessionOpenCleanup();
          pendingSessionOpenCleanup = null;
        }
        if (!sidebarRightRef || typeof sidebarRightRef.openTab !== 'function') return false;
        keepWorkbenchAcrossNewSessions = true;

        const baselineSessionId = lastMountedSessionId;
        const isTargetAlreadyOpen = (curSid) => {
          if (targetSessionId && curSid !== targetSessionId) return false;
          if (!targetSessionId && (!curSid || curSid === baselineSessionId)) return false;
          const expanded = typeof sidebarRightRef.isExpanded === 'function' ? sidebarRightRef.isExpanded() : true;
          if (typeof sidebarRightRef.active === 'function') {
            return sidebarRightRef.active()?.kind === TAB_KIND && expanded;
          }
          if (typeof sidebarRightRef.tabsIn === 'function' && curSid) {
            return (sidebarRightRef.tabsIn(curSid) || []).some((tab) => tab?.kind === TAB_KIND) && expanded;
          }
          return false;
        };

        const tryOpenTarget = () => {
          if (!sidebarRightRef) return false;
          const curSid = sidebarRightRef.mounted?.getSnapshot?.() ?? null;
          if (targetSessionId && curSid !== targetSessionId) return false;
          if (!targetSessionId && (!curSid || curSid === baselineSessionId)) return false;
          if (isTargetAlreadyOpen(curSid)) return true;
          return tryOpenRightTab();
        };

        if (tryOpenTarget()) return 'tab';

        let settled = false;
        let unsubMounted = null;
        let fallbackTimer = null;
        const retryTimers = [];
        const cleanupWait = () => {
          if (typeof unsubMounted === 'function') unsubMounted();
          for (const tid of retryTimers) clearTimeout(tid);
          retryTimers.length = 0;
          if (fallbackTimer) clearTimeout(fallbackTimer);
          unsubMounted = null;
          fallbackTimer = null;
        };
        pendingSessionOpenCleanup = cleanupWait;

        const attempt = () => {
          if (settled) return;
          if (tryOpenTarget()) {
            settled = true;
            cleanupWait();
            if (pendingSessionOpenCleanup === cleanupWait) pendingSessionOpenCleanup = null;
          }
        };

        if (typeof sidebarRightRef.mounted?.subscribe === 'function') {
          unsubMounted = sidebarRightRef.mounted.subscribe(attempt);
        }
        for (const delayMs of [25, 70, 150, 280, 480, 800]) {
          retryTimers.push(setTimeout(attempt, delayMs));
        }
        fallbackTimer = setTimeout(() => {
          if (!settled) {
            settled = true;
            tryOpenTarget();
            cleanupWait();
            if (pendingSessionOpenCleanup === cleanupWait) pendingSessionOpenCleanup = null;
          }
        }, 1100);
        return 'tab-pending';
      };

      const getHostServices = () => ({
        conversation: conversationRef,
        sessions: sessionsRef,
        uiWorkspace: uiWorkspaceRef,
        workspaces: workspacesRef,
        fileActions: fileActionsRef,
        workspaceFiles: workspaceFilesRef,
        activeSessionId: sidebarRightRef?.mounted?.getSnapshot?.() ?? null,
        openWorkbenchInSession,
      });

      const getDeliverableHostServices = () => ({
        sessions: sessionsRef,
        fileActions: fileActionsRef,
        workspaceFiles: workspaceFilesRef,
      });

      function BoundReqDeliverableTailCard(tailProps) {
        return h(ReqDeliverableTailCard, {
          ...tailProps,
          getDeliverableHostServices,
        });
      }

      const t = createTranslator(ctx);

      if (typeof ctx?.locale?.register === 'function') {
        ctx.effect(
          () => ctx.locale.register(NS, { zh, en }),
          'forge-devops-workbench: locale',
        );
      }

      const openWorkbench = () => {
        if (pendingOpenCleanup) {
          pendingOpenCleanup();
          pendingOpenCleanup = null;
        }
        if (pendingSessionOpenCleanup) {
          pendingSessionOpenCleanup();
          pendingSessionOpenCleanup = null;
        }

        // 若当前停留在全屏面板（如「插件」「自动化任务」），先切回对话视图使右侧栏恢复挂载
        const currentPanelId = layoutRef?.panelInfo?.getSnapshot?.()?.activePanelId ?? null;
        const switchedFromPanel = currentPanelId !== null && typeof layoutRef?.selectPanel === 'function';
        if (switchedFromPanel) {
          layoutRef.selectPanel(null);
        }

        if (tryOpenRightTab()) {
          keepWorkbenchAcrossNewSessions = true;
          drawerStore.setOpen(false);
          return 'tab';
        }

        // 当宿主支持 sidebarRight（尤其从全屏页切回对话后 sidebarRight.mounted 正在重新挂载），等待短暂挂载再打开页签
        if (sidebarRightRef && typeof sidebarRightRef.openTab === 'function') {
          let settled = false;
          let unsubMounted = null;
          let fallbackTimer = null;
          const retryTimers = [];
          const cleanupWait = () => {
            if (typeof unsubMounted === 'function') unsubMounted();
            for (const tid of retryTimers) clearTimeout(tid);
            retryTimers.length = 0;
            if (fallbackTimer) clearTimeout(fallbackTimer);
            unsubMounted = null;
            fallbackTimer = null;
          };
          pendingOpenCleanup = cleanupWait;

          const attempt = () => {
            if (settled) return;
            if (tryOpenRightTab()) {
              settled = true;
              keepWorkbenchAcrossNewSessions = true;
              drawerStore.setOpen(false);
              cleanupWait();
              pendingOpenCleanup = null;
            }
          };

          if (typeof sidebarRightRef.mounted?.subscribe === 'function') {
            unsubMounted = sidebarRightRef.mounted.subscribe(attempt);
          }
          for (const delayMs of [30, 80, 160, 300, 500]) {
            retryTimers.push(setTimeout(attempt, delayMs));
          }
          fallbackTimer = setTimeout(() => {
            if (!settled) {
              settled = true;
              cleanupWait();
              pendingOpenCleanup = null;
              if (tryOpenRightTab()) {
                keepWorkbenchAcrossNewSessions = true;
              } else {
                drawerStore.setOpen(true);
              }
            }
          }, 800);
          return 'tab-pending';
        }

        drawerStore.setOpen(true);
        return 'drawer';
      };

      function MainPanelRedirect() {
        useEffect(() => {
          openWorkbench();
        }, []);
        return null;
      }

      function SidebarPanelIcon(props) {
        const size = Number.isFinite(props?.size) ? props.size : 16;
        return h(
          'span',
          {
            'data-testid': 'sidebar-workbench-entry',
            style: { display: 'inline-flex', alignItems: 'center', justifyContent: 'center' },
          },
          h(WorkbenchIcon, { size }),
        );
      }

      function SidebarEntryButton(props) {
        const wide = props?.wide !== false;
        const brandLabels = useBrandLabels();
        const label = brandLabels.workbenchTitle || t('entry.buttonLabel');
        return h(
          'button',
          {
            type: 'button',
            className: 'heluo-wb-entry-btn',
            title: `${label}（右侧多页签）`,
            'aria-label': label,
            'data-testid': 'sidebar-workbench-entry',
            onClick: openWorkbench,
          },
          h(WorkbenchIcon, { size: 16 }),
          wide ? h('span', null, label) : null,
        );
      }

      function WorkbenchPaneBody(props) {
        const paneSessionId = props?.sessionId ?? null;
        useEffect(() => {
          if (!paneSessionId) return undefined;
          keepWorkbenchAcrossNewSessions = true;
          return () => {
            const curMounted = sidebarRightRef?.mounted?.getSnapshot?.() ?? null;
            if (curMounted !== paneSessionId) return;
            const hasTabsApi = typeof sidebarRightRef?.tabsIn === 'function';
            const tabs = hasTabsApi ? (sidebarRightRef.tabsIn(paneSessionId) || []) : null;
            const expanded = typeof sidebarRightRef?.isExpanded === 'function' ? sidebarRightRef.isExpanded() : true;
            const stillOpen = hasTabsApi
              ? tabs.some((tab) => tab?.kind === TAB_KIND) && expanded
              : (sidebarRightRef?.active?.()?.kind === TAB_KIND && expanded);
            if (!stillOpen) {
              keepWorkbenchAcrossNewSessions = false;
            }
          };
        }, [paneSessionId]);
        return h(WorkbenchRoot, {
          ctx,
          sessionId: paneSessionId,
          getHostServices,
          fallbackMode: false,
        });
      }

      function WorkbenchPaneTitle() {
        const brandLabels = useBrandLabels();
        return h('span', null, brandLabels.workbenchTitle || t('entry.tabTitle'));
      }

      function FallbackDrawer() {
        const [isOpen, setIsOpen] = useState(drawerStore.isOpen);
        const drawerRef = useRef(null);
        const brandLabels = useBrandLabels();
        const closeDrawer = useCallback(() => drawerStore.setOpen(false), []);
        useEffect(() => drawerStore.subscribe(() => setIsOpen(drawerStore.isOpen())), []);
        useDialogA11y({ open: isOpen, onClose: closeDrawer, busy: false, containerRef: drawerRef });
        if (!isOpen) return null;
        return h(
          'div',
          {
            className: 'heluo-wb-drawer-backdrop',
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': brandLabels.workbenchTitle || t('entry.tabTitle'),
            onMouseDown: createBackdropMouseDown(closeDrawer, false),
          },
          h(
            'div',
            { ref: drawerRef, tabIndex: -1, className: 'heluo-wb-drawer' },
            h(WorkbenchRoot, {
              ctx,
              getHostServices,
              fallbackMode: true,
              onCloseFallback: closeDrawer,
            }),
          ),
        );
      }

      if (typeof ctx?.inject === 'function') {
        ctx.inject(['layout'], (scope) => {
          layoutRef = scope.layout;
          const onPanelChange = () => {
            const activeId = layoutRef?.panelInfo?.getSnapshot?.()?.activePanelId;
            if (activeId === TAB_KIND) {
              openWorkbench();
            }
          };
          const unsubPanel = typeof layoutRef?.panelInfo?.subscribe === 'function'
            ? layoutRef.panelInfo.subscribe(onPanelChange)
            : null;
          onPanelChange();

          let disposeMainSlot = null;
          if (typeof ctx?.slots?.inject === 'function') {
            disposeMainSlot = ctx.slots.inject('main', () => ctx.slots.register(
              {
                name: 'main',
                key: TAB_KIND,
              },
              MainPanelRedirect,
            ));
          }

          let disposeTopSlot = null;
          if (typeof ctx?.slots?.inject === 'function') {
            disposeTopSlot = ctx.slots.inject('sidebar.panellist', () => {
              hasTopSidebarSlot = true;
              if (typeof footerEntryDisposer === 'function') {
                footerEntryDisposer();
                footerEntryDisposer = null;
              }
              return ctx.slots.register(
                {
                  name: 'sidebar.panellist',
                  id: TAB_KIND,
                  order: 20,
                  label: () => brandStore.get().workbenchTitle || t('entry.buttonLabel'),
                  locale: NS,
                },
                SidebarPanelIcon,
              );
            });
          }

          return () => {
            if (typeof disposeMainSlot === 'function') disposeMainSlot();
            if (typeof disposeTopSlot === 'function') disposeTopSlot();
            hasTopSidebarSlot = false;
            if (typeof unsubPanel === 'function') unsubPanel();
            if (layoutRef === scope.layout) layoutRef = null;
          };
        });
      }

      // 仅在基线宿主未提供 sidebar.panellist 或未注入 layout 时，回退注册底部入口，避免同一界面出现重复入口
      ctx.effect(
        () => ctx.slots.inject('sidebar.footer.action', () => {
          if (hasTopSidebarSlot) return () => {};
          const reg = ctx.slots.register(
            {
              name: 'sidebar.footer.action',
              id: TAB_KIND,
              order: 10,
              locale: NS,
            },
            SidebarEntryButton,
          );
          footerEntryDisposer = reg;
          return () => {
            if (footerEntryDisposer === reg) footerEntryDisposer = null;
            reg?.();
          };
        }),
        'forge-devops-workbench: sidebar-footer-fallback',
      );

      ctx.effect(
        () => ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
          {
            name: 'plugins.bundle.config',
            key: PLUGIN_ID,
            locale: NS,
          },
          BundleConfigPanel,
        )),
        'forge-devops-workbench: plugin-config-slot',
      );

      ctx.effect(
        () => ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          {
            name: 'shell.overlay',
            id: `${TAB_KIND}-drawer`,
          },
          FallbackDrawer,
        )),
        'forge-devops-workbench: fallback-drawer',
      );

      if (typeof ctx?.inject === 'function') {
        ctx.inject(['conversation', 'sessions'], (scope) => {
          conversationRef = scope.conversation;
          sessionsRef = scope.sessions;
          return () => {
            if (conversationRef === scope.conversation) conversationRef = null;
            if (sessionsRef === scope.sessions) sessionsRef = null;
          };
        });

        ctx.inject(['uiWorkspace'], (scope) => {
          uiWorkspaceRef = scope.uiWorkspace;
          return () => {
            if (uiWorkspaceRef === scope.uiWorkspace) uiWorkspaceRef = null;
          };
        });

        ctx.inject(['workspaces'], (scope) => {
          workspacesRef = scope.workspaces;
          return () => {
            if (workspacesRef === scope.workspaces) workspacesRef = null;
          };
        });

        ctx.inject(['fileActions'], (scope) => {
          fileActionsRef = scope.fileActions;
          return () => {
            if (fileActionsRef === scope.fileActions) fileActionsRef = null;
          };
        });

        ctx.inject(['remote', 'remote:workspaceFiles'], (scope) => {
          const bound = scope?.remote?.workspaceFiles ?? null;
          workspaceFilesRef = bound;
          return () => {
            if (workspaceFilesRef === bound) workspaceFilesRef = null;
          };
        });

        ctx.inject(['uiConversation'], (scope) => {
          const eventReg = scope.uiConversation?.events?.register?.(forgeReqDeliverablesDefinition);
          const slotsSvc = scope.slots ?? ctx.slots;
          let disposeTailSlot = null;
          const disposeToolRowSlots = [];
          if (typeof slotsSvc?.inject === 'function' && typeof slotsSvc?.register === 'function') {
            disposeTailSlot = slotsSvc.inject('conversation.chat.turnTail', () => slotsSvc.register(
              {
                name: 'conversation.chat.turnTail',
                id: `${PLUGIN_ID}:req-deliverable`,
                locale: NS,
              },
              BoundReqDeliverableTailCard,
            ));
            for (const key of [DELIVERABLE_TOOL_NAME, RENDER_TOOL_NAME, OA_PROPOSE_TOOL_NAME]) {
              const d = slotsSvc.inject('tool.call.toolview', () => slotsSvc.register(
                {
                  name: 'tool.call.toolview',
                  key,
                  locale: NS,
                },
                (rowProps) => h(ReqDeliverToolRow, { ...rowProps, toolName: key }),
              ));
              if (typeof d === 'function') disposeToolRowSlots.push(d);
            }
          }
          return () => {
            if (typeof disposeTailSlot === 'function') disposeTailSlot();
            for (const d of disposeToolRowSlots) d();
            if (typeof eventReg === 'function') eventReg();
          };
        });

        ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scope) => {
          sidebarRightRef = scope.sidebarRight;
          lastMountedSessionId = scope.sidebarRight?.mounted?.getSnapshot?.() ?? null;
          if (lastMountedSessionId && typeof scope.sidebarRight?.tabsIn === 'function') {
            const initTabs = scope.sidebarRight.tabsIn(lastMountedSessionId) || [];
            const initExpanded = typeof scope.sidebarRight.isExpanded === 'function' ? scope.sidebarRight.isExpanded() : true;
            if (initTabs.some((tab) => tab?.kind === TAB_KIND) && initExpanded) {
              keepWorkbenchAcrossNewSessions = true;
            }
          }
          scope.effect(
            () => scope.sidebarRightTabs.register({
              id: PLUGIN_ID,
              kind: TAB_KIND,
              multiple: false,
              priority: 'extension',
              title: () => brandStore.get().workbenchTitle || t('entry.tabTitle'),
            }),
            'forge-devops-workbench: right-tab-def',
          );
          scope.effect(
            () => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register(
              {
                name: 'sidebar.right.pane.tab',
                key: PLUGIN_ID,
                locale: NS,
                inject: (sessionId) => ({ sessionId }),
              },
              WorkbenchPaneBody,
            )),
            'forge-devops-workbench: right-tab-body',
          );
          scope.effect(
            () => scope.slots.inject('sidebar.right.pane.tab.title', () => scope.slots.register(
              {
                name: 'sidebar.right.pane.tab.title',
                key: PLUGIN_ID,
              },
              WorkbenchPaneTitle,
            )),
            'forge-devops-workbench: right-tab-title',
          );
          if (typeof scope.sidebarRight?.mounted?.subscribe === 'function') {
            scope.effect(
              () => scope.sidebarRight.mounted.subscribe(() => {
                const nextSid = scope.sidebarRight.mounted?.getSnapshot?.() ?? null;
                if (!nextSid || nextSid === lastMountedSessionId) return;
                const prevSid = lastMountedSessionId;
                lastMountedSessionId = nextSid;
                if (!prevSid) return;
                const hasTabsApi = typeof scope.sidebarRight.tabsIn === 'function';
                const prevHadTab = hasTabsApi
                  ? (scope.sidebarRight.tabsIn(prevSid) || []).some((tab) => tab?.kind === TAB_KIND)
                  : true;
                const nextTabs = hasTabsApi ? (scope.sidebarRight.tabsIn(nextSid) || []) : [];
                const nextIsFreshEmpty = nextTabs.length === 0;
                if (keepWorkbenchAcrossNewSessions && prevHadTab && nextIsFreshEmpty) {
                  openWorkbenchInSession(nextSid);
                }
              }),
              'forge-devops-workbench: right-tab-follow-session',
            );
          }
          return () => {
            lastMountedSessionId = null;
            keepWorkbenchAcrossNewSessions = false;
            if (sidebarRightRef === scope.sidebarRight) sidebarRightRef = null;
          };
        });
      }

      ctx.effect?.(() => ensureDeliverableStyle(), 'forge-devops-workbench: dlv-style');
      ctx.effect?.(() => () => {
        if (pendingOpenCleanup) {
          pendingOpenCleanup();
          pendingOpenCleanup = null;
        }
        if (pendingSessionOpenCleanup) {
          pendingSessionOpenCleanup();
          pendingSessionOpenCleanup = null;
        }
      });

      return { openWorkbench, openWorkbenchInSession, drawerStore };
    }

    return {
      name: TAB_KIND,
      PLUGIN_ID,
      TAB_KIND,
      IMPLEMENTED_DOMAINS,
      EXPOSED_DOMAINS,
      inject,
      apply,
      workbenchApi,
      filterBusinessReqTemplates,
      docgenBlocksToRichHtml,
      richDomToDocgenBlocks,
      computeImageScaleWidthPx,
      registerSessionHandoff,
      consumeSessionHandoff,
      resolveDraftBridge,
      sanitizePortalHref,
      openExternalUrl,
      copyTextToClipboard,
      brandStore,
      useDialogA11y,
      WorkbenchRoot,
      DevDomain,
      DevChangeDetailModal,
      LoadingBar,
      LoadingSpinner,
      renderDevopsChangePromptText,
      TodosPopover,
      CustomPreferencesModal,
      PromptConfirmModal,
      ReqClarifyModal,
      RdpDocUploadModal,
      RdpDocPublishModal,
      forgeReqDeliverablesDefinition,
      ReqDeliverableTailCard,
      ReqDeliverToolRow,
      DocgenWorkspace,
      isAbsoluteFilePath,
      resolveSessionHostId,
      downloadDeliverableFile,
    };
  },
});
