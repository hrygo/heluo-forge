/**
 * The look of the meeting, under `.fmeet-` and with the Host's design tokens
 * alone: nothing here names a colour, a font or a size the Host does not state.
 */
export const STYLE_ID = 'fmeet-styles';

export const styles = `
.fmeet-panel{box-sizing:border-box;display:flex;flex-direction:column;min-height:0;height:100%;overflow-y:auto;padding:24px clamp(16px,4vw,40px) 32px;color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px}
.fmeet-panel :is(button,input,video):focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.fmeet-lobby{display:flex;flex-direction:column;gap:16px;width:100%;max-width:520px;margin:0 auto}
.fmeet-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:0 0 8px}
.fmeet-title{margin:0;font-size:18px;font-weight:600;line-height:26px}
.fmeet-subtitle{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.fmeet-code{font-weight:600;letter-spacing:0.04em;color:var(--dsw-alias-label-primary)}
.fmeet-status{flex-basis:100%;margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.fmeet-status-warning{color:var(--dsw-alias-state-warn-primary)}
.fmeet-card{display:flex;flex-direction:column;gap:10px;box-sizing:border-box;margin:0;padding:16px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2)}
.fmeet-card-title{margin:0;font-size:14px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary)}
.fmeet-hint{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.fmeet-input{box-sizing:border-box;width:100%;min-width:0;min-height:36px;padding:0 12px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);color:inherit;font:inherit}
.fmeet-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.fmeet-input:disabled{color:var(--dsw-alias-label-tertiary)}
.fmeet-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px}
.fmeet-btn{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;gap:4px;min-height:32px;padding:0 14px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px;white-space:nowrap;cursor:pointer}
.fmeet-btn-primary{border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.fmeet-panel .fmeet-btn:enabled:hover{background:var(--dsw-alias-interactive-bg-hover)}
.fmeet-panel .fmeet-btn-primary:enabled:hover{background:var(--dsw-alias-button-primary-fill)}
.fmeet-panel .fmeet-btn:disabled{color:var(--dsw-alias-label-tertiary);cursor:not-allowed}
.fmeet-panel .fmeet-btn-primary:disabled{background:var(--dsw-alias-bg-layer-2)}
.fmeet-notice{box-sizing:border-box;margin:0;padding:8px 12px;border-radius:var(--dsw-radius-md);font-size:13px;line-height:20px}
.fmeet-notice-info{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.fmeet-notice-error{border:0.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-state-warn-primary)}
.fmeet-notice-success{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.fmeet-room{display:flex;flex-direction:column;gap:12px;flex:1 1 auto;min-height:0;width:100%;max-width:1280px;margin:0 auto}
.fmeet-room .fmeet-head{justify-content:space-between;margin:0}
.fmeet-stage{position:relative;display:flex;align-items:center;justify-content:center;flex:1 1 240px;min-height:240px;overflow:hidden;border:0.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-module-platform)}
.fmeet-video{display:block;width:100%;height:100%;max-height:100%;object-fit:contain}
.fmeet-caption{position:absolute;left:0;right:0;bottom:0;margin:0;padding:8px 16px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;text-align:center}
.fmeet-video+.fmeet-caption{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.fmeet-people{display:flex;flex-direction:column;gap:6px}
.fmeet-people-list{display:flex;flex-wrap:wrap;gap:6px;margin:0;padding:0;list-style:none}
.fmeet-person{display:inline-flex;align-items:center;gap:6px;max-width:100%;box-sizing:border-box;padding:2px 10px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2);font-size:13px;line-height:20px}
.fmeet-person-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.fmeet-tag{display:inline-flex;align-items:center;padding:0 6px;border-radius:var(--dsw-radius-xs);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px}
.fmeet-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding-top:12px;border-top:0.5px solid var(--dsw-alias-border-l2)}
.fmeet-space{flex:1 1 auto}
.fmeet-capsule{box-sizing:border-box;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px 0 9px;border:0.5px solid var(--dsw-alias-border-l3);border-radius:999px;corner-shape:round;background:var(--dsw-alias-settings-card-fill);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-weight:500;line-height:16px;white-space:nowrap;cursor:pointer}
.fmeet-capsule:enabled:hover{background:var(--dsw-alias-interactive-bg-hover)}
.fmeet-capsule:disabled{color:var(--dsw-alias-label-tertiary);cursor:default}
.fmeet-capsule-dot{flex:0 0 auto;width:6px;height:6px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-state-idle-primary)}
.fmeet-capsule-dot[data-tone="live"]{background:var(--dsw-alias-state-error-primary)}
.fmeet-capsule-dot[data-tone="ok"]{background:var(--dsw-alias-state-success-primary)}
.fmeet-capsule-dot[data-tone="warn"]{background:var(--dsw-alias-state-warn-primary)}
.fmeet-bar-layer{position:fixed;inset:0;z-index:500;display:flex;align-items:flex-end;justify-content:flex-start;padding:0 16px 68px 240px;box-sizing:border-box;pointer-events:none;font-size:14px;line-height:22px}
.fmeet-sharebar{box-sizing:border-box;display:flex;flex-direction:column;gap:8px;width:min(520px,100%);margin:0;padding:10px 12px;border:0;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-panel);pointer-events:auto}
.fmeet-bar-layer :is(button,input):focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.fmeet-bar-head{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.fmeet-bar-title{font-weight:600}
.fmeet-bar-code{display:inline-flex;gap:4px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.fmeet-bar-state{margin:0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}
.fmeet-bar-close{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:24px;height:24px;padding:0;border:0;border-radius:50%;corner-shape:round;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:16px;line-height:1;cursor:pointer}
.fmeet-bar-close:enabled:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.fmeet-bar-manual{display:flex;flex-direction:column;gap:6px}
.fmeet-bar-actions{display:flex;flex-wrap:wrap;gap:8px}
.fmeet-bar-layer .fmeet-btn-compact{min-height:26px;padding:0 10px;font-size:12px;line-height:18px}
.fmeet-bar-layer .fmeet-btn:enabled:hover{background:var(--dsw-alias-interactive-bg-hover)}
.fmeet-bar-layer .fmeet-btn-primary:enabled:hover{background:var(--dsw-alias-button-primary-fill)}
.fmeet-bar-layer .fmeet-btn:disabled{color:var(--dsw-alias-label-tertiary);cursor:not-allowed}
.fmeet-bar-layer .fmeet-btn-primary:disabled{background:var(--dsw-alias-bg-layer-1)}
`;

/**
 * Puts the style on the page once, and returns what takes it down again —
 * nothing to do when it was already there.
 */
export function ensureStyles(): () => void {
  if (typeof document === 'undefined') return () => undefined;
  const root = document.head ?? document.documentElement;
  if (root === null || document.getElementById(STYLE_ID) !== null) return () => undefined;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = styles;
  root.appendChild(style);
  return () => {
    if (style.parentNode === root) style.remove();
  };
}
