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
.heluo-wb-input,.heluo-wb-textarea{
  width:100%;border:1px solid var(--wb-border);border-radius:var(--dsw-radius-md,8px);padding:6px 9px;font:inherit;font-size:12.5px;
  background:var(--wb-surface);color:var(--wb-text);transition:border-color .14s;
}
.heluo-wb-input:focus,.heluo-wb-textarea:focus{outline:none;border-color:var(--wb-blue)}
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
@media (max-width:340px){.heluo-wb-kpi-4{grid-template-columns:repeat(2,minmax(0,1fr))}.heluo-wb-rail-5{grid-template-columns:repeat(3,minmax(0,1fr))}}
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
@media (prefers-reduced-motion:reduce){.heluo-wb-dlv-wrap,.heluo-wb-dlv-wrap *,.heluo-wb-toolrow,.heluo-wb-toolrow *{transition:none!important;animation:none!important}}
`;

    function ensureDeliverableStyle() {
      if (typeof document === 'undefined' || !document?.head) return;
      if (typeof document.getElementById === 'function' && document.getElementById(DLV_STYLE_ID)) return;
      if (typeof document.createElement !== 'function') return;
      const el = document.createElement('style');
      el.id = DLV_STYLE_ID;
      el.textContent = DELIVERABLE_CARD_CSS;
      document.head.appendChild(el);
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

    // 原始图标坐标 1254x1254，经 translate(0,1254) scale(0.1,-0.1) 后再整体缩放至 320 viewBox
    const CYBER_LONG_VIEWBOX_SCALE = 320 / 1254;
    const CYBER_LONG_GRADIENT_STOPS = Object.freeze([
      Object.freeze({ offset: '0%', stopColor: '#1D4ED8' }),
      Object.freeze({ offset: '35%', stopColor: '#2563EB' }),
      Object.freeze({ offset: '70%', stopColor: '#00D2FE' }),
      Object.freeze({ offset: '100%', stopColor: '#00F5FF' }),
    ]);
    let workbenchIconGradSeq = 0;

    function WorkbenchIcon(props) {
      const size = Number.isFinite(props?.size) ? props.size : 16;
      const gradSuffix = useMemo(() => String(++workbenchIconGradSeq), []);
      const dragonGradId = `heluoWbDragonGrad-${gradSuffix}`;
      const motifGradId = `heluoWbMotifGrad-${gradSuffix}`;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 320 320',
          fill: 'none',
          'aria-hidden': 'true',
          style: {
            width: `${size}px`,
            height: `${size}px`,
            display: 'block',
            flexShrink: 0,
          },
        },
        h(
          'defs',
          null,
          h(
            'linearGradient',
            { id: dragonGradId, x1: '15%', y1: '10%', x2: '85%', y2: '90%' },
            ...CYBER_LONG_GRADIENT_STOPS.map((stop) => h('stop', { key: stop.offset, ...stop })),
          ),
          h(
            'linearGradient',
            { id: motifGradId, gradientUnits: 'userSpaceOnUse', x1: '115', y1: '240', x2: '235', y2: '115' },
            ...CYBER_LONG_GRADIENT_STOPS.map((stop) => h('stop', { key: stop.offset, ...stop })),
          ),
        ),
        h(
          'g',
          { transform: `scale(${CYBER_LONG_VIEWBOX_SCALE})` },
          h(
            'g',
            { transform: 'translate(0.000000,1254.000000) scale(0.100000,-0.100000)', fill: `url(#${dragonGradId})` },
            h('path', { d: 'M3820 10723 c0 -25 141 -291 205 -387 223 -336 569 -610 1015 -804 242 -106 454 -172 890 -277 654 -157 1015 -413 1151 -816 155 -460 -154 -876 -1048 -1409 -51 -30 -93 -59 -93 -64 0 -14 475 1 630 19 542 64 931 221 1429 574 67 47 188 134 269 192 463 334 836 476 1275 486 231 6 227 3 369 212 276 405 271 879 -9 1029 -89 47 -128 44 -304 -22 -409 -155 -656 -129 -925 96 -409 343 -792 428 -1504 334 -679 -90 -1316 -61 -1889 85 -553 141 -1020 376 -1388 697 -40 35 -73 60 -73 55z m4180 -1403 c102 -14 161 -34 254 -89 76 -44 256 -205 256 -228 0 -12 -237 -52 -355 -60 -158 -11 -258 28 -384 150 -92 88 -174 138 -274 167 -78 22 -70 25 133 49 191 22 266 24 370 11z' }),
            h('path', { d: 'M5135 9070 c-965 -286 -1833 -965 -2195 -1715 -54 -113 -125 -295 -115 -295 3 0 74 39 157 87 206 116 384 202 558 267 80 30 147 53 149 51 1 -2 -30 -41 -71 -87 -439 -495 -710 -1094 -784 -1733 -20 -174 -14 -574 11 -730 198 -1234 1137 -2234 2395 -2550 484 -122 998 -134 1482 -35 1413 290 2442 1444 2495 2800 3 85 2 187 -2 225 -7 70 -7 70 -55 -70 -394 -1172 -1486 -1856 -2600 -1629 -1158 235 -1940 1442 -1646 2542 19 69 11 66 -55 -26 -302 -418 -469 -936 -444 -1377 4 -66 5 -118 2 -115 -12 12 -69 264 -82 367 -119 905 504 1934 1463 2417 95 48 263 119 427 181 226 84 315 134 411 230 264 263 182 651 -184 869 -138 82 -225 111 -657 215 -115 28 -279 73 -363 101 -84 27 -156 50 -160 49 -4 0 -65 -18 -137 -39z' }),
          ),
        ),
        h(
          'g',
          { fill: `url(#${motifGradId})` },
          h('path', { d: 'M154 156 L164 156 A6 6 0 0 1 170 162 L170 204 A6 6 0 0 1 164 210 L154 210 A6 6 0 0 1 148 204 L148 162 A6 6 0 0 1 154 156 Z' }),
          h('path', { d: 'M183 156 L201 156 A6 6 0 0 1 207 162 L207 173 A6 6 0 0 1 201 179 L183 179 A6 6 0 0 1 177 173 L177 162 A6 6 0 0 1 183 156 Z' }),
          h('path', { d: 'M183 187 L201 187 A6 6 0 0 1 207 193 L207 204 A6 6 0 0 1 201 210 L183 210 A6 6 0 0 1 177 204 L177 193 A6 6 0 0 1 183 187 Z' }),
        ),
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
      listTemplates: (opts = {}) => apiRequest('/templates', opts),
      listRequirementAttachments: (requirementId, opts = {}) =>
        apiRequest(`/requirements/${encodeURIComponent(String(requirementId ?? ''))}/attachments`, opts),
      searchRmpDocs: (query, opts = {}) => apiRequest('/rmp/docs', { ...opts, query }),
      getRmpOutline: (query, opts = {}) => apiRequest('/rmp/outline', { ...opts, query }),
      buildPrompt: (body, opts = {}) => apiRequest('/prompt/build', { ...opts, method: 'POST', body }),
      savePreferences: (body, opts = {}) => apiRequest('/preferences', { ...opts, method: 'PUT', body }),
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

      return {
        canWriteDraft: canSetDraft,
        canAppendDraft,
        canOpenNewSession,
        canAttachFiles,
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
        async writeDraftInNewSession(promptText, files = []) {
          if (!canOpenNewSession) {
            return { ok: false, target: 'new-session-unsupported', attachedCount: 0, attachmentWarning: '' };
          }
          const nextText = String(promptText ?? '');
          const fileList = Array.isArray(files) ? files.filter(Boolean) : [];
          if (typeof uiWorkspaceSvc.openWorkspace === 'function') {
            const targetWorkspaceId = resolveTargetWorkspaceId(workspacesSvc, sessSvc, sessionId);
            if (!targetWorkspaceId) {
              if (fileList.length === 0 && typeof uiWorkspaceSvc.startSession === 'function') {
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
      const [uploadedResult, setUploadedResult] = useState(null);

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
        setUploadedResult(null);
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
          setUploadedResult(res);
          if (typeof onUploaded === 'function') {
            onUploaded(res);
          }
        } catch (err) {
          setErrorMsg(err?.message || '上传失败，请稍后重试');
        } finally {
          setUploading(false);
        }
      };

      const uploadedHref = sanitizePortalHref(uploadedResult?.portalUrl);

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
              h('div', { style: { fontSize: '12px', fontWeight: 600, color: 'var(--wb-text)' } }, '文档类型'),
              h(
                'div',
                { className: 'heluo-wb-folder-cur', 'data-testid': 'wb-rdp-upload-doctype' },
                h('span', null, '业务需求说明书'),
                h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue' }, '固定类型'),
              ),
            ),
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
            uploadedResult
              ? h(
                'div',
                { className: 'heluo-wb-banner', style: { margin: 0 }, 'data-testid': 'wb-rdp-upload-success' },
                h('span', null, `已上传至 ${uploadedResult.folder?.path || '/业务需求文档'}（v0.1.0）`),
                uploadedHref
                  ? h(
                    'a',
                    {
                      href: uploadedHref,
                      target: '_blank',
                      rel: 'noopener noreferrer',
                      className: 'heluo-wb-link',
                      'data-testid': 'wb-rdp-upload-open-link',
                      onClick: (e) => {
                        e.preventDefault();
                        openExternalUrl(uploadedHref);
                      },
                    },
                    '查看文档 ↗',
                  )
                  : null,
              )
              : null,
          ),
          h(
            'div',
            { className: 'heluo-wb-modal-foot' },
            h(
              'button',
              { type: 'button', className: 'heluo-wb-btn-sm', disabled: uploading, onClick: onClose },
              uploadedResult ? '完成' : '取消',
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'heluo-wb-btn-sm heluo-wb-btn-primary',
                'data-testid': 'wb-rdp-upload-submit',
                disabled: uploading || metaLoading || !selectedFile,
                onClick: () => void handleSubmit(),
              },
              uploading ? '上传中…' : '确认上传',
            ),
          ),
        ),
      );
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
      onOpenDocUpload,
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
      const docItems = Array.isArray(myDocsData?.items) ? myDocsData.items : [];
      const docTotal = Number.isFinite(Number(myDocsData?.totalRows)) ? Number(myDocsData.totalRows) : docItems.length;
      const reqTotal = reqData?.requirements?.totalItems ?? reqItems.length;
      const storyTotal = reqData?.stories?.totalItems ?? storyItems.length;
      const rdpPortalHref = sanitizePortalHref(myDocsData?.portalUrl);
      const docLoading = Boolean(myDocsData?.loading);
      const docLoadingMore = Boolean(myDocsData?.loadingMore);
      const docHasMore = Boolean(myDocsData?.hasMore);
      const docError = String(myDocsData?.error ?? '');

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '9px' } },
        h(
          'div',
          { className: 'heluo-wb-quick-single' },
          h(
            'button',
            {
              type: 'button',
              className: 'heluo-wb-quick-btn',
              onClick: onOpenClarify,
              'data-testid': 'wb-req-clarify-btn',
            },
            '需求澄清与编写',
          ),
        ),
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
              { className: 'heluo-wb-filter-bar' },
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
                  { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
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
                  rdpPortalHref
                    ? h(
                      'a',
                      {
                        href: rdpPortalHref,
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        className: 'heluo-wb-sso-link',
                        'data-testid': 'wb-mydoc-portal-btn',
                        onClick: (e) => {
                          e.preventDefault();
                          openExternalUrl(rdpPortalHref);
                        },
                      },
                      '需求平台 ↗',
                    )
                    : null,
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
            ),
            docError
              ? h(
                'div',
                { className: 'heluo-wb-banner heluo-wb-banner-err', style: { margin: 0 }, 'data-testid': 'wb-mydoc-error' },
                h('span', null, docError),
                h('button', { type: 'button', className: 'heluo-wb-btn-sm', onClick: onMyDocRetry }, '重试'),
              )
              : null,
            Array.isArray(selectedOaDocs) && selectedOaDocs.length > 0
              ? h(
                'div',
                { className: 'heluo-wb-oa-batch', 'data-testid': 'wb-mydoc-oa-batch-bar' },
                h('span', null, `已选 ${selectedOaDocs.length} 份文档`),
                h(
                  'div',
                  { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm',
                      'data-testid': 'wb-mydoc-oa-batch-clear',
                      disabled: busyAction,
                      onClick: onClearOaDocSelection,
                    },
                    '清空',
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'heluo-wb-btn-sm heluo-wb-btn-primary',
                      'data-testid': 'wb-mydoc-oa-batch-submit',
                      disabled: busyAction,
                      onClick: () => onTriggerOaApprove && onTriggerOaApprove(selectedOaDocs),
                    },
                    'OA审批',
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
                          canProposeOa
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
                          doc.writingTask
                            ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-amber' }, '编写中任务')
                            : null,
                          doc.oaStateLabel
                            ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-blue', 'data-testid': `wb-mydoc-oa-tag-${rowKey}` }, doc.oaStateLabel)
                            : null,
                          doc.docType
                            ? h('span', { className: 'heluo-wb-tag heluo-wb-tag-gray' }, doc.docType)
                            : null,
                          doc.statusName
                            ? h('span', { className: `heluo-wb-tag ${stateTagClass(doc.statusName)}` }, doc.statusName)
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
                            'button',
                            {
                              type: 'button',
                              className: 'heluo-wb-btn-sm',
                              'data-testid': `wb-mydoc-oa-btn-${rowKey}`,
                              disabled: busyAction,
                              onClick: () => onTriggerOaApprove && onTriggerOaApprove([doc]),
                            },
                            'OA审批',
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
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'heluo-wb-btn-sm',
                        onClick: () => onTriggerReqAction(req.requirementId, 'qa'),
                      },
                      '需求问答',
                    ),
                  ),
                );
              }),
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

    const DOMAIN_VIEW_RENDERERS = {
      requirement(ctx) {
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
          onOpenDocUpload: () => ctx.setShowUploadDocModal(true),
          busyAction: ctx.busyAction,
          reqListView: ctx.reqListView,
          search: ctx.reqSearch,
          onSearchChange: ctx.setReqSearch,
          onSearchSubmit: () => ctx.loadAll(),
          onReqListViewChange: ctx.setReqListView,
          onOpenClarify: () => ctx.setShowClarifyModal(true),
          onTriggerReqAction: (requirementId, mode) =>
            ctx.handleBuildPrompt({ actionKey: 'req.card.clarify_and_split', requirementId, mode }),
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
        if (!DELIVERABLE_TOOL_NAMES.has(state.callNames.get(callId))) return state;
        const delivery = parseDeliveryPayload(extractToolResultText(message.content));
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
        ) {
          return previous;
        }
        return {
          kind: 'turn',
          turn: context.state.turn,
          key: DELIVERABLE_KEY,
          value: { deliveries: context.state.deliveries },
        };
      },
    };

    async function downloadDeliverableFile({
      delivery,
      sessionId = null,
      workspaceFiles = null,
      fileActions = null,
      downloadBlob = workbenchApi.downloadDeliverableBlob,
      signal,
    } = {}) {
      if (!delivery || !delivery.deliveryId) {
        throw new Error('缺少有效交付记录标识');
      }
      const BlobCtor = globalThis.Blob;
      const toBlob = (bytes) => (
        typeof BlobCtor === 'function'
          ? new BlobCtor([bytes], { type: DOCX_MIME })
          : { size: bytes.byteLength, type: DOCX_MIME, bytes }
      );

      // 通道 1：优先走宿主 workspaceFiles.readBytes + fileActions.save
      if (
        sessionId
        && delivery.docxPath
        && typeof workspaceFiles?.readBytes === 'function'
        && typeof fileActions?.save === 'function'
      ) {
        try {
          const readRes = await workspaceFiles.readBytes(sessionId, delivery.docxPath, {}, signal);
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
        } catch (err) {
          if (err?.name === 'AbortError') throw err;
          // 路径未在工作区白名单等情况自动平滑降级同源下载接口
        }
      }

      // 通道 2：同源受控 HTTP 二进制下载端点
      const res = await downloadBlob(delivery.deliveryId, { signal });
      const blob = res?.blob;
      if (!blob) {
        throw new Error('未获取到有效文档二进制流');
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

    function ReqDeliverableTailCard(props) {
      const data = props?.turn?.data?.get?.(DELIVERABLE_KEY);
      const deliveries = Array.isArray(data?.deliveries) ? data.deliveries : [];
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

      if (deliveries.length === 0) return null;

      const hostSvcs = typeof props?.getDeliverableHostServices === 'function'
        ? props.getDeliverableHostServices()
        : {};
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
          const outcome = await downloadDeliverableFile({
            delivery: dlv,
            sessionId: props?.sessionId ?? null,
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
                  onClick: () => void handleDownload(dlv),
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

      if (props?.phase === 'preparing') {
        return h(
          'div',
          { className: 'heluo-wb-toolrow', 'data-tool': toolName, 'data-state': 'preparing' },
          h('div', { className: 'heluo-wb-toolrow-head' }, h('span', null, isRenderTool ? '正在按模板套壳渲染需求 Word 文档...' : '正在准备交付需求 Word 文档...')),
        );
      }

      const settled = 'kind' in block;
      const isErr = Boolean(settled && block.isError);
      const state = !settled ? 'running' : (isErr ? 'error' : 'ok');
      const rawText = settled ? extractToolResultText(block.content) : '';
      const dlv = state === 'ok' ? parseDeliveryPayload(rawText) : null;
      const appendInfo = state === 'ok' && !dlv ? parseRenderAppendPayload(rawText) : null;

      let summaryText = isRenderTool ? '正在按母版样式渲染 .docx 并生成交付卡片...' : '正在校验 .docx 结构并登记交付卡片...';
      if (state === 'error') {
        summaryText = `${isRenderTool ? '模板渲染失败' : '交付校验未通过'}：${block.error?.message || rawText || '未知错误'}`;
      } else if (state === 'ok') {
        if (dlv) {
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
      const [showUploadDocModal, setShowUploadDocModal] = useState(false);
      const [pendingPrompt, setPendingPrompt] = useState(null);
      const [pendingLocalFiles, setPendingLocalFiles] = useState([]);
      const [showManualSignInGuide, setShowManualSignInGuide] = useState(false);

      const [activeBoardTab, setActiveBoardTab] = useState('requirement');
      const [progressCollapsed, setProgressCollapsed] = useState(false);
      const [reqView, setReqView] = useState('manager');
      const [implView, setImplView] = useState('responsible');
      const [projView, setProjView] = useState('responsible');
      const [activeDomain, setActiveDomain] = useState('requirement');
      const [reqSubTab, setReqSubTab] = useState('docs');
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
        return () => {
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

      const handleClarifyDirectSubmit = async (payload, rawLocalFiles = [], options = {}) => {
        setBusyAction(true);
        setGlobalError('');
        try {
          const result = await workbenchApi.buildPrompt(payload);
          const fileList = Array.isArray(rawLocalFiles) ? rawLocalFiles : [];
          const preferNewSession = options?.openNewSession !== false && draftBridge.canOpenNewSession;
          if (preferNewSession) {
            const out = await draftBridge.writeDraftInNewSession(result.prompt, fileList);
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
              const attPart = out.attachedCount > 0 ? `并带入 ${out.attachedCount} 个附件` : '';
              const warnPart = out.attachmentWarning ? `（注意：${out.attachmentWarning}）` : '';
              setNotice(`已写入当前会话草稿箱${attPart}（未自动发送）${warnPart}`);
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

      const handleTriggerOaApprove = async (docs) => {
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
          { openNewSession: true },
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
                    busyAction,
                    reqListView,
                    reqSearch,
                    setReqSearch,
                    loadAll,
                    setReqListView,
                    setShowClarifyModal,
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
        showClarifyModal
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
        activeSessionId: sidebarRightRef?.mounted?.getSnapshot?.() ?? null,
        openWorkbenchInSession,
      });

      const getDeliverableHostServices = () => ({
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

        ctx.inject(['remote.workspaceFiles'], (scope) => {
          workspaceFilesRef = scope?.remote?.workspaceFiles ?? scope?.['remote.workspaceFiles'] ?? null;
          return () => {
            workspaceFilesRef = null;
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
            for (const key of [DELIVERABLE_TOOL_NAME, RENDER_TOOL_NAME]) {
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
      forgeReqDeliverablesDefinition,
      ReqDeliverableTailCard,
      ReqDeliverToolRow,
      downloadDeliverableFile,
    };
  },
});
