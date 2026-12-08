export const gitReposCss = `
.dssm-git{display:flex;flex-direction:column;gap:14px;min-width:0;container-type:inline-size}
.dssm-git-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dssm-git-heading h3{margin:0;font-size:16px;line-height:24px;font-weight:600}
.dssm-git-subtitle{margin:3px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dssm-git-head-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dssm-git-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.dssm-git-search{flex:1 1 200px;min-width:0;display:flex;align-items:center;gap:6px}
.dssm-git-search>span,.dssm-git-search>div{flex:1;min-width:0}
.dssm-git-search input{box-sizing:border-box;width:100%;min-width:0;font-size:13px}
.dssm-git-filter{flex:none}
.dssm-git-notice{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-bg-layer-1);border:0.5px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:19px;overflow-wrap:anywhere}
.dssm-git-notice.is-error{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary,#ef7272)}
.dssm-git-notice.is-warning{color:var(--dsw-alias-state-warn-primary,#d49245);border-color:var(--dsw-alias-state-warn-primary,#d49245)}
.dssm-git-notice button{flex:none}
.dssm-git-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px 16px;text-align:center;border:0.5px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xl,16px);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:21px;overflow-wrap:anywhere}
.dssm-git-state strong{font-size:14px;color:var(--dsw-alias-label-primary)}
.dssm-git-state p{margin:0}
.dssm-git-list{display:flex;flex-direction:column;gap:12px;min-width:0}
.dssm-git-repo{box-sizing:border-box;display:flex;flex-direction:column;min-width:0;background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2));border:0.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl,16px);overflow:hidden}
.dssm-git-repo-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;min-width:0}
.dssm-git-repo-toggle{display:flex;align-items:center;gap:8px;flex:1;min-width:0;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}
.dssm-git-repo-toggle:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.dssm-git-repo-info{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.dssm-git-repo-title-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.dssm-git-repo-name{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.dssm-git-pill{display:inline-flex;align-items:center;padding:1px 6px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-xs,4px);font-size:11px;line-height:17px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);white-space:nowrap}
.dssm-git-pill.is-mono{font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.dssm-git-pill.is-installed{color:var(--dsw-alias-state-success-primary,#51b976);border-color:var(--dsw-alias-state-success-primary,#51b976)}
.dssm-git-pill.is-update{color:var(--dsw-alias-state-business-primary,#3b82f6);border-color:var(--dsw-alias-state-business-primary,#3b82f6)}
.dssm-git-pill.is-modified,.dssm-git-pill.is-conflict{color:var(--dsw-alias-state-warn-primary,#d49245);border-color:var(--dsw-alias-state-warn-primary,#d49245)}
.dssm-git-pill.is-invalid{color:var(--dsw-alias-state-error-primary,#ef7272);border-color:var(--dsw-alias-state-error-primary,#ef7272)}
.dssm-git-repo-meta{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dssm-git-repo-actions{display:flex;align-items:center;gap:6px;flex:none}
.dssm-git-repo-error{margin:0 14px 10px;padding:8px 10px;border-radius:var(--dsw-radius-sm,8px);border:0.5px solid var(--dsw-alias-state-error-primary,#ef7272);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-error-primary,#ef7272);font-size:12px;line-height:18px;overflow-wrap:anywhere}
.dssm-git-skills{display:flex;flex-direction:column;border-top:0.5px solid var(--dsw-alias-border-l1)}
.dssm-git-skill{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:12px 14px;border-top:0.5px solid var(--dsw-alias-border-l1);min-width:0}
.dssm-git-skill:first-child{border-top:0}
.dssm-git-skill-main{display:flex;flex-direction:column;gap:5px;min-width:0;flex:1}
.dssm-git-skill-head{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0}
.dssm-git-skill-name{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.dssm-git-skill-path{font-size:11px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.dssm-git-skill-desc{margin:0;font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dssm-git-skill-actions{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap}
.dssm-git-copies{display:flex;flex-direction:column;gap:6px;margin-top:4px}
.dssm-git-copy{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 8px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-1);border:0.5px solid var(--dsw-alias-border-l1);font-size:12px}
.dssm-git-copy-info{display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;color:var(--dsw-alias-label-secondary)}
.dssm-git-copy-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dssm-git-manage-list{display:flex;flex-direction:column;gap:10px}
.dssm-git-manage-row{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:var(--dsw-radius-md,12px);border:0.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dssm-git-manage-info{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.dssm-git-manage-actions{display:flex;align-items:center;gap:6px;flex:none}
.dssm-git-diff-list{display:flex;flex-direction:column;gap:4px;max-height:240px;overflow:auto;padding:8px 10px;border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-1);border:0.5px solid var(--dsw-alias-border-l1);font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:18px}
.dssm-git-diff-item{display:flex;align-items:center;gap:8px;overflow-wrap:anywhere}
.dssm-git-diff-added{color:var(--dsw-alias-state-success-primary,#51b976)}
.dssm-git-diff-modified{color:var(--dsw-alias-state-warn-primary,#d49245)}
.dssm-git-diff-removed{color:var(--dsw-alias-state-error-primary,#ef7272)}
.dssm-git-overwrite-check{display:flex;align-items:flex-start;gap:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-primary);cursor:pointer}
.dssm-git-overwrite-check input{margin-top:3px}
.dssm-git-skeleton{pointer-events:none;padding:16px;display:flex;flex-direction:column;gap:10px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-xl,16px)}
.dssm-git-skeleton span{display:block;height:12px;border-radius:4px;background:var(--dsw-alias-border-l1)}
.dssm-git-skeleton span:first-child{width:42%;height:16px}
.dssm-git-skeleton span:last-child{width:68%}
.dssm-modal.dssm-git-dialog{width:640px!important;max-width:calc(100vw - 32px)!important;max-height:calc(100dvh - 32px)!important;min-width:0;box-sizing:border-box;display:flex;flex-direction:column}
.dssm-git-dialog-content{display:flex;flex-direction:column;min-height:0;overflow:hidden!important;flex:1}
.dssm-git-dialog-content>div{min-width:0}
.dssm-git-dialog-content>[class*="header"]{min-width:0;flex:none}
.dssm-git-dialog-content>[class*="body"]{min-height:0;overflow:auto;overscroll-behavior:contain;flex:1}
.dssm-git-dialog>[class*="footer"]{flex:none}
.dssm-git-detail{display:flex;flex-direction:column;gap:16px;min-width:0;color:var(--dsw-alias-label-primary)}
.dssm-git-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;width:100%}
.dssm-git-footer-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-left:auto}
.dssm-git-note{margin:0;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.dssm-git-destination{display:flex;flex-direction:column;gap:10px;border-top:0.5px solid var(--dsw-alias-border-l1);padding-top:14px}
.dssm-git-destination h3{margin:0;font-size:14px;font-weight:600}
.dssm-git-scope{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dssm-git-project{display:flex;flex-direction:column;gap:6px}
.dssm-git-resources,.dssm-git-path{font-size:12px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dssm-git-resources summary,.dssm-git-path summary{cursor:pointer;width:fit-content}
.dssm-git-resources ul{margin:8px 0 0;padding-left:20px;max-height:160px;overflow:auto}
.dssm-git-resources code,.dssm-git-path code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;overflow-wrap:anywhere;white-space:pre-wrap}
.dssm-git-path code{display:block;margin-top:6px}
.dssm-git-detail .dssm-nacos-markdown{font-size:13px;line-height:1.7;overflow-wrap:anywhere;min-width:0}
.dssm-git-detail .dssm-nacos-markdown>:first-child{margin-top:0}
.dssm-git-detail .dssm-nacos-markdown>:last-child{margin-bottom:0}
.dssm-git-detail .dssm-nacos-markdown :is(h1,h2,h3,h4,h5,h6){font-weight:600;line-height:1.45;margin:18px 0 8px}
.dssm-git-detail .dssm-nacos-markdown :is(p,ul,ol,pre,blockquote){margin:8px 0}
.dssm-git-detail .dssm-nacos-markdown :is(ul,ol){padding-left:22px}
.dssm-git-detail .dssm-nacos-markdown code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px}
.dssm-git-detail .dssm-nacos-markdown :not(pre)>code{padding:2px 4px;border-radius:4px;background:var(--dsw-alias-bg-layer-1)}
.dssm-git-detail .dssm-nacos-markdown pre{overflow:auto;max-width:100%;padding:12px;border:0.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-sm,8px);background:var(--dsw-alias-bg-layer-1);white-space:pre;box-sizing:border-box}
.dssm-git-detail .dssm-nacos-markdown blockquote{margin-left:0;padding-left:12px;border-left:2px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.dssm-git-detail .dssm-nacos-markdown a{color:var(--dsw-alias-state-business-primary);text-decoration:underline}
.dssm-git-detail .dssm-nacos-table{max-width:100%;overflow:auto}
.dssm-git-detail .dssm-nacos-table table{border-collapse:collapse;font-size:12px}
.dssm-git-detail .dssm-nacos-table :is(th,td){padding:6px 10px;border:0.5px solid var(--dsw-alias-border-l2);text-align:left}
@media(max-width:520px){.dssm-git-skill{flex-direction:column}.dssm-git-repo-head{flex-wrap:wrap}}
`;
