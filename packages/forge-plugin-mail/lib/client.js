window.__ModuleLoader__.load({ id: "@heluo/forge-plugin-mail", factory: (require) => {
var module = { exports: {} }; var exports = module.exports;
"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/client.ts
var client_exports = {};
__export(client_exports, {
  App: () => App,
  AttachmentLightbox: () => AttachmentLightbox,
  BriefingDrawer: () => BriefingDrawer,
  COMPOSER_CAPSULE_ORDER: () => COMPOSER_CAPSULE_ORDER,
  COMPOSER_DOCK_ORDER: () => COMPOSER_DOCK_ORDER,
  Compose: () => Compose,
  ComposerCapsule: () => ComposerCapsule,
  DraftsPanel: () => DraftsPanel,
  FolderPicker: () => FolderPicker,
  GlobalSearchModal: () => GlobalSearchModal,
  GlobalToast: () => GlobalToast,
  KnowledgeWorkbench: () => KnowledgeWorkbench,
  MAIL_AUTH_TURN_TAIL_ORDER: () => MAIL_AUTH_TURN_TAIL_ORDER,
  MAIL_DOCK_ID: () => MAIL_DOCK_ID,
  MAIL_LOCALE_DICT: () => MAIL_LOCALE_DICT,
  MAIL_LOCALE_NS: () => MAIL_LOCALE_NS,
  MAIL_TOOL_NAMES: () => MAIL_TOOL_NAMES,
  MAIN_PANEL_KEY: () => MAIN_PANEL_KEY,
  MailAuthOnboardingCard: () => MailAuthOnboardingCard,
  MailAuthTurnCard: () => MailAuthTurnCard,
  MailComposerDock: () => MailComposerDock,
  MailList: () => MailList,
  MailRightPane: () => MailRightPane,
  MailToolViewCard: () => MailToolViewCard,
  PLUGIN_ID: () => PLUGIN_ID,
  QUICK_OVERLAY_ORDER: () => QUICK_OVERLAY_ORDER,
  QuickOverlay: () => QuickOverlay,
  Reader: () => Reader,
  RecallModal: () => RecallModal,
  RecipientPicker: () => RecipientPicker,
  SETTINGS_SECTION_ORDER: () => SETTINGS_SECTION_ORDER,
  SIDEBAR_ENTRY_ORDER: () => SIDEBAR_ENTRY_ORDER,
  STYLE_PLUGIN_CSS: () => STYLE_PLUGIN_CSS,
  SendJobStatus: () => SendJobStatus,
  Settings: () => Settings,
  TemplatesPanel: () => TemplatesPanel,
  TodayWorkbench: () => TodayWorkbench,
  apply: () => apply,
  createMailStore: () => createMailStore,
  inject: () => inject,
  injectMailStyles: () => injectMailStyles,
  mailAuthTurnDefinition: () => mailAuthTurnDefinition,
  useAnimatedPresence: () => useAnimatedPresence,
  useFixedPopoverStyle: () => useFixedPopoverStyle,
  useInlineConfirm: () => useInlineConfirm
});
module.exports = __toCommonJS(client_exports);
var React31 = __toESM(require("react"), 1);

// src/runtime.ts
var React = __toESM(require("react"), 1);
var FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])'
].join(",");
function injectPluginStyles(pluginId, styleKey, cssText) {
  if (typeof document === "undefined" || !document.head) return null;
  const existing = typeof document.querySelector === "function" ? document.querySelector(`style[data-plugin-css="${styleKey}"]`) : null;
  if (existing) return null;
  const style = document.createElement("style");
  style.dataset.plugin = pluginId;
  style.dataset.pluginCss = styleKey;
  style.textContent = cssText;
  document.head.appendChild(style);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    style.remove?.();
  };
}
function detectHostTheme() {
  if (typeof document === "undefined") return "light";
  const body = document.body;
  if (body && typeof body.hasAttribute === "function" && body.hasAttribute("data-ds-dark-theme")) {
    return "dark";
  }
  const hasExplicitHostTheme = Boolean(document.documentElement?.dataset?.dsThemeSource);
  if (!hasExplicitHostTheme && typeof window !== "undefined" && typeof window.matchMedia === "function") {
    if (window.matchMedia("(prefers-color-scheme: dark)").matches) return "dark";
  }
  return "light";
}
function useHostTheme() {
  const [theme, setTheme] = React.useState(() => detectHostTheme());
  React.useEffect(() => {
    const sync = () => {
      setTheme((prev) => {
        const next = detectHostTheme();
        return prev === next ? prev : next;
      });
    };
    sync();
    let observer = null;
    if (typeof MutationObserver === "function" && typeof document !== "undefined" && document.body) {
      observer = new MutationObserver(sync);
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ["data-ds-dark-theme"]
      });
    }
    const mq = typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    if (mq) {
      if (typeof mq.addEventListener === "function") mq.addEventListener("change", sync);
      else if (typeof mq.addListener === "function") {
        mq.addListener(sync);
      }
    }
    return () => {
      observer?.disconnect();
      if (mq) {
        if (typeof mq.removeEventListener === "function") mq.removeEventListener("change", sync);
        else if (typeof mq.removeListener === "function") {
          mq.removeListener(sync);
        }
      }
    };
  }, []);
  return theme;
}
function isImeEvent(event) {
  if (!event) return false;
  return Boolean(event.isComposing) || event.keyCode === 229;
}
function useModalFocus(active, containerRef, initialFocusRef, onEscape) {
  const onEscapeRef = React.useRef(onEscape);
  onEscapeRef.current = onEscape;
  React.useEffect(() => {
    if (!active || typeof document === "undefined") return void 0;
    const previous = typeof HTMLElement === "function" && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const initial = initialFocusRef.current ?? containerRef.current;
    initial?.focus();
    const onKeyDown = (event) => {
      if (isImeEvent(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onEscapeRef.current();
        return;
      }
      if (event.key !== "Tab") return;
      const container = containerRef.current;
      if (!container) return;
      const focusable = Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR));
      if (focusable.length === 0) {
        event.preventDefault();
        container.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const current = document.activeElement;
      if (event.shiftKey && (current === first || !container.contains(current))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (current === last || !container.contains(current))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      if (previous?.isConnected) previous.focus();
    };
  }, [active, containerRef, initialFocusRef]);
}
var useIsoLayoutEffect = typeof window !== "undefined" && typeof React.useLayoutEffect === "function" ? React.useLayoutEffect : React.useEffect;
function useAnimatedPresence(open, options = {}) {
  const exitMs = options.exitMs ?? 120;
  const elementRef = options.elementRef;
  const [mounted, setMounted] = React.useState(open);
  useIsoLayoutEffect(() => {
    if (open) {
      if (!mounted) setMounted(true);
      return void 0;
    }
    if (!mounted) return void 0;
    const prefersReduced = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const el = elementRef?.current ?? null;
    if (prefersReduced || !el || typeof el.getAnimations !== "function") {
      setMounted(false);
      return void 0;
    }
    let cancelled = false;
    let rafId = null;
    let timerId = null;
    const finish = () => {
      if (cancelled) return;
      cancelled = true;
      if (timerId !== null && typeof window !== "undefined") {
        window.clearTimeout(timerId);
        timerId = null;
      }
      setMounted(false);
    };
    const scheduleCheck = () => {
      if (cancelled) return;
      let animations = [];
      try {
        animations = el.getAnimations({ subtree: true });
      } catch {
        try {
          animations = el.getAnimations();
        } catch {
          animations = [];
        }
      }
      const active = animations.filter((anim) => anim.playState !== "finished" && anim.playState !== "idle");
      if (active.length === 0) {
        finish();
        return;
      }
      void Promise.allSettled(active.map((anim) => anim.finished)).then(() => finish());
      if (typeof window !== "undefined") {
        timerId = window.setTimeout(finish, exitMs + 40);
      }
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      rafId = window.requestAnimationFrame(scheduleCheck);
    } else if (typeof window !== "undefined") {
      timerId = window.setTimeout(scheduleCheck, 0);
    } else {
      finish();
    }
    return () => {
      cancelled = true;
      if (rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
      if (timerId !== null && typeof window !== "undefined") {
        window.clearTimeout(timerId);
      }
    };
  }, [elementRef, exitMs, mounted, open]);
  return {
    mounted: open || mounted,
    phase: open ? "open" : "closing"
  };
}
function isFixedContainingBlock(el) {
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") return false;
  const cs = window.getComputedStyle(el);
  if (!cs) return false;
  const hasTransform = Boolean(cs.transform && cs.transform !== "none");
  const hasPerspective = Boolean(cs.perspective && cs.perspective !== "none");
  const hasFilter = Boolean(cs.filter && cs.filter !== "none");
  const backdrop = cs.backdropFilter;
  const hasBackdrop = Boolean(backdrop && backdrop !== "none");
  const containerType = cs.containerType;
  const hasContainer = Boolean(containerType && containerType !== "normal");
  const contain = cs.contain ?? "";
  const hasContain = /\b(layout|paint|strict|content)\b/u.test(contain);
  const willChange = cs.willChange ?? "";
  const hasWillChange = /\b(transform|perspective|filter|backdrop-filter)\b/u.test(willChange);
  return hasTransform || hasPerspective || hasFilter || hasBackdrop || hasContainer || hasContain || hasWillChange;
}
function resolveFixedContainingBlock(el) {
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    let anc = el.parentElement;
    while (anc && anc !== document.documentElement) {
      if (isFixedContainingBlock(anc)) return anc;
      anc = anc.parentElement;
    }
  }
  if (typeof el.closest === "function") {
    return el.closest(".fmail-root") ?? el.closest("[data-fui-scope]");
  }
  return null;
}
function useFixedPopoverStyle(open, anchorRef, {
  align = "left",
  minWidth = 140,
  maxWidth = 320,
  maxHeight = 280,
  zIndex = 100,
  gap = 4,
  matchAnchorWidth = false,
  popoverRef
} = {}) {
  const defaultPlacement = `bottom-${align}`;
  const [state, setState] = React.useState({
    style: void 0,
    placement: defaultPlacement
  });
  useIsoLayoutEffect(() => {
    if (!open) {
      setState({ style: void 0, placement: defaultPlacement });
      return void 0;
    }
    const updatePosition = () => {
      const el = anchorRef.current;
      if (!el || typeof el.getBoundingClientRect !== "function") {
        setState({ style: void 0, placement: defaultPlacement });
        return;
      }
      const rect = el.getBoundingClientRect();
      if (!rect || rect.width === 0 && rect.height === 0) {
        setState({ style: void 0, placement: defaultPlacement });
        return;
      }
      const fixedBlock2 = resolveFixedContainingBlock(el);
      const blockRect = fixedBlock2 && typeof fixedBlock2.getBoundingClientRect === "function" ? fixedBlock2.getBoundingClientRect() : null;
      const hasBlockRect = Boolean(blockRect && (blockRect.width > 0 || blockRect.height > 0));
      const offsetX = hasBlockRect ? blockRect.left : 0;
      const offsetY = hasBlockRect ? blockRect.top : 0;
      const containerWidth = hasBlockRect ? blockRect.width : typeof window !== "undefined" && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280;
      const containerHeight = hasBlockRect ? blockRect.height : typeof window !== "undefined" && Number.isFinite(window.innerHeight) ? window.innerHeight : 760;
      const maxAllowedWidth = Math.max(minWidth, Math.min(maxWidth, containerWidth - 16));
      const matchedWidth = Math.min(Math.max(minWidth, rect.width), maxAllowedWidth);
      const popEl = popoverRef?.current ?? null;
      const popRect = !matchAnchorWidth && popEl && typeof popEl.getBoundingClientRect === "function" ? popEl.getBoundingClientRect() : null;
      const effectiveWidth = matchAnchorWidth ? matchedWidth : popRect && popRect.width > 0 ? Math.min(popRect.width, maxAllowedWidth) : matchedWidth;
      const rawLeft = align === "right" ? rect.right - offsetX - effectiveWidth : rect.left - offsetX;
      const relLeft = Math.max(8, Math.min(rawLeft, Math.max(8, containerWidth - effectiveWidth - 8)));
      const relTop = rect.top - offsetY;
      const relBottom = rect.bottom - offsetY;
      const spaceBelow = Math.max(0, containerHeight - relBottom - 12);
      const spaceAbove = Math.max(0, relTop - 12);
      const openUpward = spaceBelow < 160 && spaceAbove > spaceBelow;
      const placement = `${openUpward ? "top" : "bottom"}-${align}`;
      const availMaxHeight = Math.max(96, Math.min(maxHeight, openUpward ? spaceAbove : spaceBelow));
      setState({
        placement,
        style: {
          position: "fixed",
          left: `${relLeft}px`,
          right: "auto",
          ...matchAnchorWidth ? { width: `${matchedWidth}px` } : { minWidth: `${minWidth}px`, maxWidth: `${maxAllowedWidth}px` },
          marginTop: 0,
          ...openUpward ? { top: "auto", bottom: `${Math.max(8, containerHeight - relTop + gap)}px` } : { top: `${relBottom + gap}px`, bottom: "auto" },
          maxHeight: `${availMaxHeight}px`,
          zIndex
        }
      });
    };
    updatePosition();
    const cleanups = [];
    if (typeof window !== "undefined") {
      window.addEventListener("resize", updatePosition);
      window.addEventListener("scroll", updatePosition, true);
      cleanups.push(() => {
        window.removeEventListener("resize", updatePosition);
        window.removeEventListener("scroll", updatePosition, true);
      });
    }
    const anchorEl = anchorRef.current;
    const popoverEl = popoverRef?.current ?? null;
    const fixedBlock = anchorEl ? resolveFixedContainingBlock(anchorEl) : null;
    const rootEl = anchorEl && typeof anchorEl.closest === "function" ? anchorEl.closest(".fmail-root") ?? anchorEl.closest("[data-fui-scope]") : null;
    if (anchorEl && typeof document !== "undefined" && typeof anchorEl.parentElement === "object") {
      const animatedAncestors = /* @__PURE__ */ new Set();
      let anc = anchorEl.parentElement;
      while (anc && anc !== document.documentElement) {
        let shouldListen = anc === fixedBlock || typeof anc.classList?.contains === "function" && anc.classList.contains("fmail-compose-panel");
        if (!shouldListen && typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
          const cs = window.getComputedStyle(anc);
          if (cs && (cs.transform && cs.transform !== "none" || cs.animationName && cs.animationName !== "none")) {
            shouldListen = true;
          }
        }
        if (shouldListen && typeof anc.addEventListener === "function") {
          animatedAncestors.add(anc);
        }
        anc = anc.parentElement;
      }
      for (const node of animatedAncestors) {
        node.addEventListener("animationend", updatePosition);
        cleanups.push(() => node.removeEventListener("animationend", updatePosition));
      }
    }
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(updatePosition);
      const observed = /* @__PURE__ */ new Set();
      for (const node of [anchorEl, popoverEl, fixedBlock, rootEl]) {
        if (node && !observed.has(node)) {
          observed.add(node);
          ro.observe(node);
        }
      }
      if (observed.size > 0) {
        cleanups.push(() => ro.disconnect());
      } else {
        ro.disconnect();
      }
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, [align, anchorRef, defaultPlacement, gap, matchAnchorWidth, maxHeight, maxWidth, minWidth, open, popoverRef, zIndex]);
  return open ? state : { style: void 0, placement: defaultPlacement };
}
function useInlineConfirm(timeoutMs = 6e3) {
  const [armed, setArmed] = React.useState(null);
  const arm = React.useCallback((target) => {
    setArmed(target);
  }, []);
  const disarm = React.useCallback(() => {
    setArmed(null);
  }, []);
  const isArmed = React.useCallback((target) => {
    if (armed === null) return false;
    if (Object.is(armed, target)) return true;
    if (typeof armed === "object" && typeof target === "object" && target !== null) {
      const a = armed;
      const b = target;
      const aKeys = Object.keys(a);
      const bKeys = Object.keys(b);
      return aKeys.length === bKeys.length && aKeys.every((key) => Object.is(a[key], b[key]));
    }
    return false;
  }, [armed]);
  React.useEffect(() => {
    if (armed === null) return void 0;
    let timerId = null;
    if (timeoutMs > 0 && typeof window !== "undefined" && typeof window.setTimeout === "function") {
      timerId = window.setTimeout(() => setArmed(null), timeoutMs);
    }
    const onKeyDown = (event) => {
      if (isImeEvent(event)) return;
      if (event.key === "Escape") {
        setArmed(null);
      }
    };
    const hasDoc = typeof document !== "undefined" && typeof document.addEventListener === "function";
    if (hasDoc) {
      document.addEventListener("keydown", onKeyDown);
    }
    return () => {
      if (timerId !== null && typeof window !== "undefined" && typeof window.clearTimeout === "function") {
        window.clearTimeout(timerId);
      }
      if (hasDoc) {
        document.removeEventListener("keydown", onKeyDown);
      }
    };
  }, [armed, timeoutMs]);
  return { armed, arm, disarm, isArmed };
}
var ReactComponentBase = typeof React.Component === "function" ? React.Component : class FallbackReactBase {
  props;
  state = { hasError: false, diagnostic: "" };
  constructor(props) {
    this.props = props;
  }
  setState(patch) {
    this.state = { ...this.state, ...patch };
  }
};
var PluginErrorBoundary = class extends ReactComponentBase {
  constructor(props) {
    super(props);
    this.state = { hasError: false, diagnostic: "" };
  }
  static getDerivedStateFromError(error) {
    const diagnostic = error instanceof Error ? `${error.name}: ${error.message}` : String(error ?? "unknown");
    return { hasError: true, diagnostic };
  }
  componentDidCatch(_error) {
  }
  handleRetry = () => {
    this.setState({ hasError: false, diagnostic: "" });
  };
  render() {
    if (!this.state.hasError) return this.props.children ?? null;
    return React.createElement(
      "div",
      { className: "fui-error-boundary", role: "alert" },
      React.createElement("p", { className: "fui-error-boundary-title" }, this.props.title ?? "\u754C\u9762\u52A0\u8F7D\u9047\u5230\u95EE\u9898\uFF0C\u8BF7\u91CD\u8BD5"),
      React.createElement(
        "div",
        { className: "fui-error-boundary-actions" },
        React.createElement(
          "button",
          { type: "button", className: "fui-btn", onClick: this.handleRetry },
          "\u91CD\u8BD5"
        )
      ),
      this.state.diagnostic ? React.createElement(
        "details",
        { className: "fui-diagnostic" },
        React.createElement("summary", null, "\u67E5\u770B\u6280\u672F\u8BE6\u60C5"),
        React.createElement("pre", { className: "fui-code" }, this.state.diagnostic)
      ) : null
    );
  }
};

// src/tokens.css
var tokens_default = "/* @heluo/forge-ui dual-theme semantic token layer (CORP-DSH-DESIGN-043).\n * Scoped strictly under .fui-scope / [data-fui-scope]. Zero bare colors,\n * zero invented --dsw-* aliases, zero dark-mode border-l4 shadow halos. */\n.fui-scope,\n[data-fui-scope] {\n  --fui-surface-base: var(--dsw-alias-bg-base);\n  --fui-surface-recessed: color-mix(in srgb, var(--dsw-alias-label-primary) 2.5%, var(--dsw-alias-bg-base));\n  --fui-surface-subtle: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, var(--dsw-alias-bg-layer-1));\n  --fui-surface-card: var(--dsw-alias-settings-card-fill);\n  --fui-surface-hover: var(--dsw-alias-interactive-bg-hover);\n  --fui-surface-active: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, var(--dsw-alias-bg-layer-1));\n  --fui-surface-elevated: var(--dsw-alias-bg-layer-2);\n  --fui-surface-skeleton: var(--dsw-alias-bg-skeleton);\n\n  --fui-border-subtle: var(--dsw-alias-border-l2);\n  --fui-border: var(--dsw-alias-border-l3);\n  --fui-border-strong: var(--dsw-alias-border-l4);\n  --fui-card-border: var(--dsw-alias-settings-card-stroke);\n  --fui-hairline: 0.5px;\n\n  --fui-ink-primary: var(--dsw-alias-label-primary);\n  --fui-ink-secondary: color-mix(in srgb, var(--dsw-alias-label-primary) 78%, var(--dsw-alias-label-secondary));\n  --fui-ink-tertiary: color-mix(in srgb, var(--dsw-alias-label-secondary) 72%, var(--dsw-alias-label-tertiary));\n  --fui-ink-muted: var(--dsw-alias-label-tertiary);\n  --fui-ink-on-primary: var(--dsw-alias-label-primary-foreground);\n\n  --fui-ink-accent: color-mix(in srgb, var(--dsw-alias-state-business-primary) 72%, var(--dsw-alias-label-primary));\n  --fui-tint-accent: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);\n  --fui-border-accent: color-mix(in srgb, var(--dsw-alias-state-business-primary) 28%, transparent);\n\n  --fui-ink-success: color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, var(--dsw-alias-label-primary));\n  --fui-tint-success: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);\n  --fui-border-success: color-mix(in srgb, var(--dsw-alias-state-success-primary) 34%, transparent);\n\n  --fui-ink-warn: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 52%, var(--dsw-alias-label-primary));\n  --fui-tint-warn: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);\n  --fui-border-warn: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 36%, transparent);\n\n  --fui-ink-danger: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary));\n  --fui-tint-danger: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);\n  --fui-border-danger: color-mix(in srgb, var(--dsw-alias-state-error-primary) 36%, transparent);\n\n  --fui-avatar-0-bg: color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, var(--dsw-alias-bg-layer-1));\n  --fui-avatar-0-fg: color-mix(in srgb, var(--dsw-alias-state-business-primary) 50%, var(--dsw-alias-label-primary));\n  --fui-avatar-1-bg: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, var(--dsw-alias-bg-layer-1));\n  --fui-avatar-1-fg: color-mix(in srgb, var(--dsw-alias-state-success-primary) 46%, var(--dsw-alias-label-primary));\n  --fui-avatar-2-bg: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, var(--dsw-alias-bg-layer-1));\n  --fui-avatar-2-fg: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 48%, var(--dsw-alias-label-primary));\n  --fui-avatar-3-bg: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, var(--dsw-alias-bg-layer-1));\n  --fui-avatar-3-fg: color-mix(in srgb, var(--dsw-alias-state-error-primary) 52%, var(--dsw-alias-label-primary));\n  --fui-avatar-4-bg: color-mix(in srgb, color-mix(in srgb, var(--dsw-alias-state-business-primary) 50%, var(--dsw-alias-state-success-primary)) 14%, var(--dsw-alias-bg-layer-1));\n  --fui-avatar-4-fg: color-mix(in srgb, color-mix(in srgb, var(--dsw-alias-state-business-primary) 50%, var(--dsw-alias-state-success-primary)) 48%, var(--dsw-alias-label-primary));\n  --fui-avatar-5-bg: color-mix(in srgb, color-mix(in srgb, var(--dsw-alias-state-business-primary) 50%, var(--dsw-alias-state-error-primary)) 14%, var(--dsw-alias-bg-layer-1));\n  --fui-avatar-5-fg: color-mix(in srgb, color-mix(in srgb, var(--dsw-alias-state-business-primary) 50%, var(--dsw-alias-state-error-primary)) 52%, var(--dsw-alias-label-primary));\n\n  --fui-backdrop: var(--dsw-alias-bg-mask-1);\n  --fui-shadow-sm: 0 1px 3px color-mix(in srgb, var(--dsw-alias-bg-mask-1) 28%, transparent);\n  --fui-shadow: 0 16px 36px color-mix(in srgb, var(--dsw-alias-bg-mask-1) 62%, transparent),\n    0 4px 12px color-mix(in srgb, var(--dsw-alias-bg-mask-1) 36%, transparent);\n  --fui-elevation-panel: var(--dsw-elevation-panel);\n  --fui-elevation-prominent: var(--dsw-elevation-prominent);\n  --fui-elevation-soft: var(--dsw-elevation-soft);\n  --fui-elevated-rim: inset 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);\n  interpolate-size: allow-keywords;\n\n  --fui-radius-xs: var(--dsw-radius-xs);\n  --fui-radius-sm: var(--dsw-radius-sm);\n  --fui-radius-md: var(--dsw-radius-md);\n  --fui-radius-lg: var(--dsw-radius-lg);\n  --fui-radius-xl: var(--dsw-radius-xl);\n  --fui-radius-panel: var(--dsw-radius-panel);\n\n  --fui-z-sticky: 10;\n  --fui-z-local-overlay: 30;\n  --fui-z-popover: 100;\n  --fui-z-drawer: 500;\n  --fui-z-drawer-popover: 520;\n  --fui-z-modal: 1000;\n  --fui-z-toast: 1100;\n  --fui-z-lightbox: 1200;\n\n  --fui-ease: var(--ds-ease-in-out);\n  --fui-dur-instant: 80ms;\n  --fui-dur-fast: 110ms;\n  --fui-dur-base: 150ms;\n  --fui-dur-sheet: 180ms;\n  --fui-dur-skeleton: 1600ms;\n  --fui-dur-spin: 800ms;\n  --fui-dur-delay-loader: 150ms;\n  --fui-ease-enter: cubic-bezier(0.16, 1, 0.3, 1);\n  --fui-ease-exit: cubic-bezier(0.4, 0, 1, 1);\n  --fui-ease-state: var(--ds-ease-in-out);\n  --fui-font-title: var(--dsw-font-m-18);\n  --fui-font-heading: var(--dsw-font-base-strong-16);\n  --fui-font: var(--dsw-font-s-14);\n  --fui-font-strong: var(--dsw-font-s-strong-14);\n  --fui-font-ui: var(--dsw-font-xs-13);\n  --fui-font-ui-strong: var(--dsw-font-xs-strong-13);\n  --fui-font-meta: var(--dsw-font-xxs-12);\n  --fui-font-meta-strong: var(--dsw-font-xxs-strong-12);\n  --fui-font-caption: var(--dsw-font-xxxs-11);\n  --fui-font-caption-strong: var(--dsw-font-xxxs-strong-11);\n  --fui-font-mono: var(--ds-font-family-code);\n  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);\n}\n\n@keyframes fui-fade-in {\n  from { opacity: 0; }\n  to { opacity: 1; }\n}\n\n@keyframes fui-fade-out {\n  from { opacity: 1; }\n  to { opacity: 0; }\n}\n\n@keyframes fui-modal-in {\n  from { opacity: 0; transform: translateY(6px) scale(0.985); }\n  to { opacity: 1; transform: translateY(0) scale(1); }\n}\n\n@keyframes fui-modal-out {\n  from { opacity: 1; transform: translateY(0) scale(1); }\n  to { opacity: 0; transform: translateY(4px) scale(0.985); }\n}\n\n@keyframes fui-drawer-in {\n  from { opacity: 0; transform: translateX(24px); }\n  to { opacity: 1; transform: translateX(0); }\n}\n\n@keyframes fui-drawer-out {\n  from { opacity: 1; transform: translateX(0); }\n  to { opacity: 0; transform: translateX(24px); }\n}\n\n@media (max-resolution: 1.5dppx) {\n  .fui-scope,\n  [data-fui-scope] {\n    --fui-hairline: 1px;\n    --fui-border: var(--dsw-alias-border-l2);\n    --fui-border-strong: var(--dsw-alias-border-l3);\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .fui-scope,\n  [data-fui-scope] {\n    --fui-dur-fast: 0.01ms;\n    --fui-dur-base: 0.01ms;\n    --fui-dur-sheet: 0.01ms;\n  }\n  .fui-scope,\n  .fui-scope *,\n  [data-fui-scope],\n  [data-fui-scope] * {\n    scroll-behavior: auto !important;\n  }\n  .fui-scope *,\n  .fui-scope *::before,\n  .fui-scope *::after,\n  [data-fui-scope] *,\n  [data-fui-scope] *::before,\n  [data-fui-scope] *::after {\n    animation-duration: 0.01ms;\n    animation-iteration-count: 1;\n  }\n}\n";

// src/patterns.css
var patterns_default = '/* @heluo/forge-ui pattern styles (CORP-DSH-DESIGN-043).\n * Strict rules: scoped under .fui-scope / [data-fui-scope], zero bare colors,\n * zero 100vw/100vh/100dvh, corner-shape: round on circular/pill shapes,\n * elevated surfaces use border: 0 + elevation shadow, :hover inside @media (hover: hover). */\n.fui-scope .fui-shell,\n[data-fui-scope] .fui-shell {\n  container-type: inline-size;\n  box-sizing: border-box;\n  display: flex;\n  flex-direction: column;\n  height: 100%;\n  min-height: 0;\n  width: 100%;\n  background: var(--fui-surface-base);\n  color: var(--fui-ink-primary);\n  font: var(--fui-font);\n  overflow: hidden;\n}\n\n.fui-scope .fui-topbar,\n[data-fui-scope] .fui-topbar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px 12px;\n  min-height: 44px;\n  padding-top: var(--dsh-frame-top-clearance, 0px);\n  padding-left: var(--dsh-frame-leading-clearance, 16px);\n  padding-right: 16px;\n  border-bottom: var(--fui-hairline) solid var(--fui-border-subtle);\n  -webkit-app-region: drag;\n}\n\n.fui-scope .fui-topbar button,\n.fui-scope .fui-topbar a,\n.fui-scope .fui-topbar input,\n[data-fui-scope] .fui-topbar button,\n[data-fui-scope] .fui-topbar a,\n[data-fui-scope] .fui-topbar input {\n  -webkit-app-region: no-drag;\n}\n\n.fui-scope .fui-split,\n[data-fui-scope] .fui-split {\n  display: flex;\n  flex: 1;\n  min-height: 0;\n  min-width: 0;\n  overflow: hidden;\n}\n\n.fui-scope .fui-split-list,\n[data-fui-scope] .fui-split-list {\n  width: clamp(276px, 26cqi, 328px);\n  flex-shrink: 0;\n  display: flex;\n  flex-direction: column;\n  min-height: 0;\n  border-right: var(--fui-hairline) solid var(--fui-border);\n  background: var(--fui-surface-recessed);\n  overscroll-behavior: contain;\n  scrollbar-gutter: stable;\n}\n\n.fui-scope .fui-split-detail,\n[data-fui-scope] .fui-split-detail {\n  flex: 1;\n  min-width: 0;\n  min-height: 0;\n  display: flex;\n  flex-direction: column;\n  background: var(--fui-surface-base);\n  overscroll-behavior: contain;\n}\n\n@container (max-width: 920px) {\n  .fui-scope .fui-split-list,\n  [data-fui-scope] .fui-split-list {\n    width: 100%;\n    border-right: 0;\n  }\n  .fui-scope .fui-split[data-view="detail"] .fui-split-list,\n  [data-fui-scope] .fui-split[data-view="detail"] .fui-split-list,\n  .fui-scope .fui-split[data-view="list"] .fui-split-detail,\n  [data-fui-scope] .fui-split[data-view="list"] .fui-split-detail {\n    display: none;\n  }\n}\n\n.fui-scope .fui-canvas-wrap,\n[data-fui-scope] .fui-canvas-wrap {\n  flex: 1;\n  min-height: 0;\n  overflow-y: auto;\n  display: flex;\n  justify-content: center;\n  padding: 20px 16px 32px;\n  overscroll-behavior: contain;\n  scrollbar-gutter: stable;\n}\n\n.fui-scope .fui-canvas,\n[data-fui-scope] .fui-canvas {\n  width: 100%;\n  min-width: 0;\n}\n\n.fui-scope .fui-canvas[data-size="sm"],\n[data-fui-scope] .fui-canvas[data-size="sm"] {\n  max-width: 760px;\n}\n\n.fui-scope .fui-canvas[data-size="md"],\n[data-fui-scope] .fui-canvas[data-size="md"] {\n  max-width: 920px;\n}\n\n.fui-scope .fui-canvas[data-size="lg"],\n[data-fui-scope] .fui-canvas[data-size="lg"] {\n  max-width: 960px;\n}\n\n.fui-scope .fui-subtoolbar,\n[data-fui-scope] .fui-subtoolbar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  height: 40px;\n  min-height: 40px;\n  padding: 0 12px;\n  border-bottom: var(--fui-hairline) solid var(--fui-border-subtle);\n  background: var(--fui-surface-recessed);\n}\n\n.fui-scope .fui-subtoolbar-group,\n[data-fui-scope] .fui-subtoolbar-group {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  min-width: 0;\n}\n\n.fui-scope .fui-filter-wrap,\n[data-fui-scope] .fui-filter-wrap {\n  position: relative;\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n}\n\n.fui-scope .fui-filter-popover,\n[data-fui-scope] .fui-filter-popover {\n  position: absolute;\n  top: calc(100% + 6px);\n  right: 0;\n  z-index: var(--fui-z-popover);\n  min-width: 220px;\n  padding: 12px;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  border: 0;\n  border-radius: var(--fui-radius-md);\n  background: var(--fui-surface-elevated);\n  box-shadow: var(--fui-elevation-panel), var(--fui-elevated-rim);\n  animation: fui-fade-in var(--fui-dur-fast) var(--fui-ease-enter);\n}\n\n.fui-scope .fui-drawer-backdrop,\n[data-fui-scope] .fui-drawer-backdrop {\n  position: fixed;\n  inset: 0;\n  z-index: var(--fui-z-drawer);\n  display: flex;\n  justify-content: flex-end;\n  overflow: hidden;\n  overscroll-behavior: contain;\n  background: var(--fui-backdrop);\n  -webkit-backdrop-filter: blur(4px);\n  backdrop-filter: blur(4px);\n  animation: fui-fade-in var(--fui-dur-sheet) var(--fui-ease-enter);\n}\n\n.fui-scope .fui-drawer-backdrop[data-motion="closing"],\n[data-fui-scope] .fui-drawer-backdrop[data-motion="closing"] {\n  pointer-events: none;\n  animation: fui-fade-out 130ms var(--fui-ease-exit) forwards;\n}\n\n.fui-scope .fui-drawer,\n[data-fui-scope] .fui-drawer {\n  height: 100%;\n  width: clamp(340px, 34vw, 440px);\n  max-width: 100%;\n  display: flex;\n  flex-direction: column;\n  overscroll-behavior: contain;\n  border: 0;\n  background: var(--fui-surface-elevated);\n  box-shadow: var(--fui-elevation-prominent), var(--fui-elevated-rim);\n  animation: fui-drawer-in var(--fui-dur-sheet) var(--fui-ease-enter);\n}\n\n.fui-scope .fui-drawer[data-motion="closing"],\n[data-fui-scope] .fui-drawer[data-motion="closing"] {\n  animation: fui-drawer-out 130ms var(--fui-ease-exit) forwards;\n}\n\n.fui-scope .fui-drawer[data-width="wide"],\n[data-fui-scope] .fui-drawer[data-width="wide"] {\n  width: clamp(360px, 46vw, 620px);\n}\n\n.fui-scope .fui-banner-slot,\n[data-fui-scope] .fui-banner-slot {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 8px 14px;\n  font: var(--fui-font-meta);\n  border-bottom: var(--fui-hairline) solid var(--fui-border-subtle);\n  background: var(--fui-surface-subtle);\n  color: var(--fui-ink-primary);\n}\n\n.fui-scope .fui-banner-slot[data-level="p1"],\n[data-fui-scope] .fui-banner-slot[data-level="p1"],\n.fui-scope .fui-banner-slot[data-level="p2"],\n[data-fui-scope] .fui-banner-slot[data-level="p2"] {\n  background: var(--fui-tint-danger);\n  color: var(--fui-ink-danger);\n  border-bottom-color: var(--fui-border-danger);\n}\n\n.fui-scope .fui-banner-slot[data-level="p3"],\n[data-fui-scope] .fui-banner-slot[data-level="p3"] {\n  background: var(--fui-tint-warn);\n  color: var(--fui-ink-warn);\n  border-bottom-color: var(--fui-border-warn);\n}\n\n.fui-scope .fui-workspace-state,\n[data-fui-scope] .fui-workspace-state {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  gap: 8px;\n  padding: 28px 20px;\n  text-align: center;\n  color: var(--fui-ink-secondary);\n  font: var(--fui-font-ui);\n}\n\n.fui-scope .fui-count,\n[data-fui-scope] .fui-count {\n  font-variant-numeric: tabular-nums;\n  color: var(--fui-ink-tertiary);\n  font: var(--fui-font-meta);\n}\n\n.fui-scope .fui-status-pill,\n[data-fui-scope] .fui-status-pill {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  padding: 2px 8px;\n  border-radius: 999px;\n  corner-shape: round;\n  font: var(--fui-font-caption-strong);\n  font-weight: 500;\n  white-space: nowrap;\n  background: var(--fui-surface-subtle);\n  color: var(--fui-ink-secondary);\n}\n\n.fui-scope .fui-status-pill[data-tone="accent"],\n[data-fui-scope] .fui-status-pill[data-tone="accent"] {\n  background: var(--fui-tint-accent);\n  color: var(--fui-ink-accent);\n}\n\n.fui-scope .fui-status-pill[data-tone="success"],\n[data-fui-scope] .fui-status-pill[data-tone="success"] {\n  background: var(--fui-tint-success);\n  color: var(--fui-ink-success);\n}\n\n.fui-scope .fui-status-pill[data-tone="warn"],\n[data-fui-scope] .fui-status-pill[data-tone="warn"] {\n  background: var(--fui-tint-warn);\n  color: var(--fui-ink-warn);\n}\n\n.fui-scope .fui-status-pill[data-tone="danger"],\n[data-fui-scope] .fui-status-pill[data-tone="danger"] {\n  background: var(--fui-tint-danger);\n  color: var(--fui-ink-danger);\n}\n\n.fui-scope .fui-avatar,\n[data-fui-scope] .fui-avatar {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n  width: 32px;\n  height: 32px;\n  border-radius: 50%;\n  corner-shape: round;\n  font: var(--fui-font-meta-strong);\n  font-weight: 500;\n  user-select: none;\n}\n\n.fui-scope .fui-avatar[data-hue="0"],\n[data-fui-scope] .fui-avatar[data-hue="0"] {\n  background: var(--fui-avatar-0-bg);\n  color: var(--fui-avatar-0-fg);\n}\n\n.fui-scope .fui-avatar[data-hue="1"],\n[data-fui-scope] .fui-avatar[data-hue="1"] {\n  background: var(--fui-avatar-1-bg);\n  color: var(--fui-avatar-1-fg);\n}\n\n.fui-scope .fui-avatar[data-hue="2"],\n[data-fui-scope] .fui-avatar[data-hue="2"] {\n  background: var(--fui-avatar-2-bg);\n  color: var(--fui-avatar-2-fg);\n}\n\n.fui-scope .fui-avatar[data-hue="3"],\n[data-fui-scope] .fui-avatar[data-hue="3"] {\n  background: var(--fui-avatar-3-bg);\n  color: var(--fui-avatar-3-fg);\n}\n\n.fui-scope .fui-avatar[data-hue="4"],\n[data-fui-scope] .fui-avatar[data-hue="4"] {\n  background: var(--fui-avatar-4-bg);\n  color: var(--fui-avatar-4-fg);\n}\n\n.fui-scope .fui-avatar[data-hue="5"],\n[data-fui-scope] .fui-avatar[data-hue="5"] {\n  background: var(--fui-avatar-5-bg);\n  color: var(--fui-avatar-5-fg);\n}\n\n.fui-scope .fui-settings-card,\n[data-fui-scope] .fui-settings-card {\n  padding: 14px 16px;\n  border-radius: var(--fui-radius-xl);\n  border: var(--fui-hairline) solid var(--fui-card-border);\n  background: var(--fui-surface-card);\n}\n\n.fui-scope .fui-settings-card-head,\n[data-fui-scope] .fui-settings-card-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  margin-bottom: 10px;\n}\n\n.fui-scope .fui-settings-card-title,\n[data-fui-scope] .fui-settings-card-title {\n  margin: 0;\n  font: var(--fui-font-strong);\n  font-weight: 500;\n  color: var(--fui-ink-primary);\n}\n\n.fui-scope .fui-diagnostic,\n[data-fui-scope] .fui-diagnostic {\n  margin-top: 8px;\n  font: var(--fui-font-meta);\n  color: var(--fui-ink-tertiary);\n}\n\n.fui-scope .fui-capsule,\n[data-fui-scope] .fui-capsule {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  height: 28px;\n  padding: 0 10px;\n  border-radius: 999px;\n  corner-shape: round;\n  border: var(--fui-hairline) solid var(--fui-border);\n  background: var(--fui-surface-card);\n  color: var(--fui-ink-primary);\n  font: var(--fui-font-meta-strong);\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n  cursor: pointer;\n  transition: background-color var(--fui-dur-fast) var(--fui-ease-state), transform var(--fui-dur-instant) var(--fui-ease-enter);\n}\n\n.fui-scope .fui-capsule:active:not(:disabled),\n[data-fui-scope] .fui-capsule:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fui-scope .fui-quick-overlay-layer,\n[data-fui-scope] .fui-quick-overlay-layer {\n  position: fixed;\n  inset: 0;\n  z-index: var(--fui-z-drawer);\n  pointer-events: none;\n  overflow: hidden;\n  overscroll-behavior: contain;\n  display: flex;\n  align-items: flex-end;\n  justify-content: flex-end;\n  padding: 16px;\n}\n\n.fui-scope .fui-quick-overlay-layer[data-motion="closing"],\n[data-fui-scope] .fui-quick-overlay-layer[data-motion="closing"] {\n  animation: fui-fade-out var(--fui-dur-fast) var(--fui-ease-exit) forwards;\n}\n\n.fui-scope .fui-quick-overlay-card,\n[data-fui-scope] .fui-quick-overlay-card {\n  pointer-events: auto;\n  width: min(380px, 100%);\n  border: 0;\n  border-radius: var(--fui-radius-lg);\n  background: var(--fui-surface-elevated);\n  box-shadow: var(--fui-elevation-panel), var(--fui-elevated-rim);\n  overflow: hidden;\n  display: flex;\n  flex-direction: column;\n  animation: fui-modal-in var(--fui-dur-base) var(--fui-ease-enter);\n}\n\n.fui-scope .fui-quick-overlay-card[data-motion="closing"],\n[data-fui-scope] .fui-quick-overlay-card[data-motion="closing"] {\n  animation: fui-modal-out var(--fui-dur-fast) var(--fui-ease-exit) forwards;\n}\n\n.fui-scope .fui-modal-backdrop,\n[data-fui-scope] .fui-modal-backdrop {\n  position: fixed;\n  inset: 0;\n  z-index: var(--fui-z-modal);\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  padding: 16px;\n  overflow: hidden;\n  overscroll-behavior: contain;\n  background: var(--fui-backdrop);\n  -webkit-backdrop-filter: blur(4px);\n  backdrop-filter: blur(4px);\n  animation: fui-fade-in var(--fui-dur-base) var(--fui-ease-enter);\n}\n\n.fui-scope .fui-modal-backdrop[data-motion="closing"],\n[data-fui-scope] .fui-modal-backdrop[data-motion="closing"] {\n  pointer-events: none;\n  animation: fui-fade-out var(--fui-dur-fast) var(--fui-ease-exit) forwards;\n}\n\n.fui-scope .fui-modal,\n[data-fui-scope] .fui-modal {\n  width: min(460px, 100%);\n  padding: 20px;\n  overscroll-behavior: contain;\n  border: 0;\n  border-radius: var(--fui-radius-xl);\n  background: var(--fui-surface-elevated);\n  box-shadow: var(--fui-elevation-prominent), var(--fui-elevated-rim);\n  color: var(--fui-ink-primary);\n  animation: fui-modal-in var(--fui-dur-base) var(--fui-ease-enter);\n}\n\n.fui-scope .fui-modal[data-motion="closing"],\n[data-fui-scope] .fui-modal[data-motion="closing"] {\n  animation: fui-modal-out var(--fui-dur-fast) var(--fui-ease-exit) forwards;\n}\n\n.fui-scope .fui-collapse,\n[data-fui-scope] .fui-collapse {\n  display: grid;\n  grid-template-rows: 0fr;\n  transition: grid-template-rows var(--fui-dur-base) var(--fui-ease-enter);\n}\n\n.fui-scope .fui-collapse[data-open="true"],\n[data-fui-scope] .fui-collapse[data-open="true"] {\n  grid-template-rows: 1fr;\n}\n\n.fui-scope .fui-collapse-inner,\n[data-fui-scope] .fui-collapse-inner {\n  overflow: hidden;\n  min-height: 0;\n}\n\n.fui-scope .fui-modal-title,\n[data-fui-scope] .fui-modal-title {\n  margin: 0 0 8px;\n  font: var(--fui-font-heading);\n  font-weight: 500;\n}\n\n.fui-scope .fui-modal-actions,\n[data-fui-scope] .fui-modal-actions {\n  display: flex;\n  justify-content: flex-end;\n  gap: 8px;\n  margin-top: 16px;\n}\n\n.fui-scope .fui-error-boundary,\n[data-fui-scope] .fui-error-boundary {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding: 16px;\n  border-radius: var(--fui-radius-lg);\n  background: var(--fui-tint-danger);\n  color: var(--fui-ink-danger);\n  font: var(--fui-font-ui);\n}\n\n.fui-scope .fui-error-boundary-title,\n[data-fui-scope] .fui-error-boundary-title {\n  margin: 0;\n  font-weight: 500;\n}\n\n.fui-scope .fui-btn,\n[data-fui-scope] .fui-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 5px;\n  min-height: 28px;\n  padding: 0 10px;\n  border-radius: var(--fui-radius-sm);\n  border: var(--fui-hairline) solid var(--fui-border);\n  background: var(--fui-surface-base);\n  color: var(--fui-ink-primary);\n  font: var(--fui-font-meta-strong);\n  white-space: nowrap;\n  cursor: pointer;\n  transition: background-color var(--fui-dur-fast) var(--fui-ease-state), border-color var(--fui-dur-fast) var(--fui-ease-state), transform var(--fui-dur-instant) var(--fui-ease-enter);\n}\n\n.fui-scope .fui-btn:active:not(:disabled),\n[data-fui-scope] .fui-btn:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fui-scope .fui-btn[data-variant="primary"],\n[data-fui-scope] .fui-btn[data-variant="primary"] {\n  background: var(--dsw-alias-button-primary-fill);\n  border-color: var(--dsw-alias-button-primary-fill);\n  color: var(--fui-ink-on-primary);\n}\n\n.fui-scope .fui-btn[data-variant="danger"],\n[data-fui-scope] .fui-btn[data-variant="danger"] {\n  background: var(--fui-tint-danger);\n  border-color: var(--fui-border-danger);\n  color: var(--fui-ink-danger);\n}\n\n.fui-scope .fui-btn:disabled,\n[data-fui-scope] .fui-btn:disabled {\n  opacity: 0.48;\n  cursor: not-allowed;\n}\n\n.fui-scope .fui-btn:focus-visible,\n[data-fui-scope] .fui-btn:focus-visible {\n  outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);\n  outline-offset: 2px;\n}\n\n@media (hover: hover) {\n  .fui-scope .fui-btn:hover:not(:disabled),\n  [data-fui-scope] .fui-btn:hover:not(:disabled) {\n    background: var(--fui-surface-hover);\n    border-color: var(--fui-border-strong);\n  }\n  .fui-scope .fui-btn[data-variant="primary"]:hover:not(:disabled),\n  [data-fui-scope] .fui-btn[data-variant="primary"]:hover:not(:disabled) {\n    background: var(--dsw-alias-button-primary-hover);\n    border-color: var(--dsw-alias-button-primary-hover);\n  }\n  .fui-scope .fui-capsule:hover,\n  [data-fui-scope] .fui-capsule:hover {\n    background: var(--fui-surface-hover);\n  }\n}\n\n@media (pointer: coarse) {\n  .fui-scope .fui-btn,\n  [data-fui-scope] .fui-btn,\n  .fui-scope .fui-capsule,\n  [data-fui-scope] .fui-capsule {\n    min-height: 44px;\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .fui-scope .fui-btn:active:not(:disabled),\n  [data-fui-scope] .fui-btn:active:not(:disabled),\n  .fui-scope .fui-capsule:active:not(:disabled),\n  [data-fui-scope] .fui-capsule:active:not(:disabled) {\n    transform: none !important;\n  }\n}\n';

// src/ui/App.tsx
var React22 = __toESM(require("react"), 1);

// src/patterns.tsx
var React2 = __toESM(require("react"), 1);
var BANNER_PRIORITY = { p1: 1, p2: 2, p3: 3, p4: 4 };
function UnifiedBannerSlot(props) {
  const [index, setIndex] = React2.useState(0);
  if (!props.items.length) return null;
  const sorted = [...props.items].sort((a, b) => BANNER_PRIORITY[a.level] - BANNER_PRIORITY[b.level]);
  const safeIndex = index < sorted.length ? index : 0;
  const active = sorted[safeIndex];
  const remaining = sorted.length - 1;
  return React2.createElement(
    "div",
    {
      className: ["fui-banner-slot", props.className].filter(Boolean).join(" "),
      "data-level": active.level,
      role: active.level === "p1" || active.level === "p2" ? "alert" : "status",
      "aria-live": "polite"
    },
    React2.createElement("span", { className: "fui-banner-msg" }, active.message),
    React2.createElement(
      "span",
      { className: "fui-subtoolbar-group" },
      active.action ?? null,
      remaining > 0 ? React2.createElement(
        "button",
        {
          type: "button",
          className: "fui-btn",
          onClick: () => setIndex((prev) => (prev + 1) % sorted.length)
        },
        `+${remaining}`
      ) : null
    )
  );
}
function WorkspaceState(props) {
  return React2.createElement(
    "div",
    {
      className: "fui-workspace-state",
      "data-state": props.kind,
      role: props.kind === "error" ? "alert" : "status",
      "aria-busy": props.kind === "loading" ? "true" : void 0
    },
    React2.createElement("strong", null, props.title),
    props.description ? React2.createElement("p", { className: "fui-workspace-desc" }, props.description) : null,
    props.action ?? null,
    props.requestId ? React2.createElement(
      "details",
      { className: "fui-diagnostic" },
      React2.createElement("summary", null, "\u8BCA\u65AD\u4FE1\u606F"),
      React2.createElement("code", null, props.requestId)
    ) : null
  );
}
function CountText(props) {
  const isKnown = typeof props.value === "number" && Number.isFinite(props.value);
  const label = isKnown ? `${props.value}${props.unit ? ` ${props.unit}` : ""}` : "\u6570\u91CF\u672A\u77E5";
  return React2.createElement(
    "span",
    {
      className: ["fui-count", props.className].filter(Boolean).join(" "),
      "data-scope": props.scope ?? "total",
      "aria-label": props.ariaLabel
    },
    label
  );
}
function hashAvatarSeed(seed) {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash << 5) - hash + seed.charCodeAt(i) | 0;
  }
  return Math.abs(hash) % 6;
}
function AvatarBadge(props) {
  const display = (props.name ?? props.seed ?? "?").trim();
  const initial = [...display][0]?.toUpperCase() ?? "?";
  const hue = hashAvatarSeed((props.seed ?? display) || "?");
  const style = props.size ? { width: props.size, height: props.size } : void 0;
  return React2.createElement(
    "span",
    {
      className: ["fui-avatar", props.className].filter(Boolean).join(" "),
      "data-hue": String(hue),
      "aria-hidden": "true",
      style
    },
    initial
  );
}
function resolveQuickOverlayLayout(availableHeight, bannerCount = 0) {
  const height = Number.isFinite(availableHeight) ? Math.max(240, availableHeight) : 720;
  const clampedBanners = Math.max(0, Math.min(2, Math.trunc(bannerCount)));
  if (height >= 680) {
    return {
      tier: "normal",
      maxHeight: Math.min(540, height - 140 - clampedBanners * 36),
      showSecondaryMeta: true,
      bannerBudget: clampedBanners
    };
  }
  if (height >= 520) {
    return {
      tier: "compact",
      maxHeight: Math.min(380, height - 120 - clampedBanners * 32),
      showSecondaryMeta: false,
      bannerBudget: Math.min(1, clampedBanners)
    };
  }
  return {
    tier: "minimal",
    maxHeight: Math.max(180, height - 96),
    showSecondaryMeta: false,
    bannerBudget: 0
  };
}

// src/domain/signature.mjs
var SIGNATURE_DELIMITER = "\n\n-- \n";
function stripSignatureFromText(rawText) {
  const text = String(rawText ?? "");
  const idx = text.indexOf(SIGNATURE_DELIMITER);
  if (idx < 0) return text;
  const quoteMarkerIdx = text.indexOf("\n\n---------- ", idx);
  if (quoteMarkerIdx >= 0) {
    return `${text.slice(0, idx)}${text.slice(quoteMarkerIdx)}`;
  }
  return text.slice(0, idx);
}
function applySignatureToText(rawText, signatureText = "") {
  const cleanSig = String(signatureText ?? "").trim().slice(0, 2e3);
  const base = stripSignatureFromText(rawText);
  if (!cleanSig) return base;
  const quoteMarkerIdx = base.indexOf("\n\n---------- ");
  if (quoteMarkerIdx >= 0) {
    const before = base.slice(0, quoteMarkerIdx).trimEnd();
    const quoted = base.slice(quoteMarkerIdx);
    return `${before}${SIGNATURE_DELIMITER}${cleanSig}${quoted}`;
  }
  const trimmedBase = base.trimEnd();
  return trimmedBase ? `${trimmedBase}${SIGNATURE_DELIMITER}${cleanSig}` : `${SIGNATURE_DELIMITER}${cleanSig}`;
}

// src/ui/AttachmentLightbox.tsx
var React3 = __toESM(require("react"), 1);

// src/domain/attachment-preview.mjs
var MAX_ATTACHMENT_DOWNLOAD_BYTES = 25 * 1024 * 1024;
var MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024;
var MAX_MEDIA_PREVIEW_BYTES = 25 * 1024 * 1024;
var RASTER_IMAGE_MIMES = /* @__PURE__ */ new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
  "image/avif"
]);
var TEXT_PREVIEW_MIMES = /* @__PURE__ */ new Set([
  "text/plain",
  "text/csv",
  "text/markdown",
  "text/xml",
  "text/yaml",
  "text/x-yaml",
  "text/tab-separated-values",
  "text/javascript",
  "text/css",
  "application/json",
  "application/xml",
  "application/yaml",
  "application/x-yaml"
]);
var INLINE_PREVIEW_MIMES = /* @__PURE__ */ new Set([
  ...RASTER_IMAGE_MIMES,
  "application/pdf",
  ...TEXT_PREVIEW_MIMES
]);
var FORBIDDEN_PREVIEW_MIMES = /* @__PURE__ */ new Set([
  "image/svg+xml",
  "text/html",
  "application/xhtml+xml"
]);
var MIME_ALIASES = /* @__PURE__ */ new Map([
  ["image/jpg", "image/jpeg"],
  ["image/pjpeg", "image/jpeg"],
  ["image/x-png", "image/png"],
  ["image/x-ms-bmp", "image/bmp"],
  ["text/x-markdown", "text/markdown"],
  ["text/x-csv", "text/csv"],
  ["application/x-javascript", "text/javascript"],
  ["application/javascript", "text/javascript"],
  ["text/x-log", "text/plain"]
]);
var MIME_BY_EXTENSION = /* @__PURE__ */ new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".bmp", "image/bmp"],
  [".avif", "image/avif"],
  [".pdf", "application/pdf"],
  [".csv", "text/csv"],
  [".tsv", "text/tab-separated-values"],
  [".json", "application/json"],
  [".md", "text/markdown"],
  [".markdown", "text/markdown"],
  [".xml", "text/xml"],
  [".yml", "text/yaml"],
  [".yaml", "text/yaml"],
  [".txt", "text/plain"],
  [".log", "text/plain"],
  [".sql", "text/plain"],
  [".ini", "text/plain"],
  [".conf", "text/plain"],
  [".cfg", "text/plain"],
  [".properties", "text/plain"],
  [".toml", "text/plain"],
  [".sh", "text/plain"],
  [".py", "text/plain"],
  [".java", "text/plain"],
  [".js", "text/plain"],
  [".mjs", "text/plain"],
  [".cjs", "text/plain"],
  [".ts", "text/plain"],
  [".tsx", "text/plain"],
  [".jsx", "text/plain"],
  [".css", "text/plain"],
  [".diff", "text/plain"],
  [".patch", "text/plain"]
]);
function extractLowerExt(fileName) {
  const name = String(fileName ?? "").trim().toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "";
  return name.slice(dot);
}
function inferAttachmentMime(fileName, declaredMime = "") {
  const rawBase = String(declaredMime ?? "").split(";", 1)[0].trim().toLowerCase();
  const normalized = MIME_ALIASES.get(rawBase) ?? rawBase;
  if (FORBIDDEN_PREVIEW_MIMES.has(normalized)) {
    return normalized;
  }
  if (normalized && normalized !== "application/octet-stream" && normalized !== "binary/octet-stream") {
    return normalized;
  }
  const ext = extractLowerExt(fileName);
  return MIME_BY_EXTENSION.get(ext) ?? "application/octet-stream";
}
function classifyAttachmentPreview({ fileName = "", mimeType = "", byteSize = 0 } = {}) {
  const mime = inferAttachmentMime(fileName, mimeType);
  const size = Number.isFinite(byteSize) && byteSize > 0 ? byteSize : 0;
  if (size > MAX_ATTACHMENT_DOWNLOAD_BYTES) {
    return { previewable: false, kind: "none", mime, reason: "exceeds_download_limit" };
  }
  if (FORBIDDEN_PREVIEW_MIMES.has(mime)) {
    return { previewable: false, kind: "none", mime, reason: "unsupported_type" };
  }
  if (RASTER_IMAGE_MIMES.has(mime)) {
    if (size > MAX_MEDIA_PREVIEW_BYTES) {
      return { previewable: false, kind: "none", mime, reason: "exceeds_download_limit" };
    }
    return { previewable: true, kind: "image", mime, reason: null };
  }
  if (mime === "application/pdf") {
    if (size > MAX_MEDIA_PREVIEW_BYTES) {
      return { previewable: false, kind: "none", mime, reason: "exceeds_download_limit" };
    }
    return { previewable: true, kind: "pdf", mime, reason: null };
  }
  if (TEXT_PREVIEW_MIMES.has(mime)) {
    if (size > MAX_TEXT_PREVIEW_BYTES) {
      return { previewable: false, kind: "none", mime, reason: "too_large_for_preview" };
    }
    return { previewable: true, kind: "text", mime, reason: null };
  }
  return { previewable: false, kind: "none", mime, reason: "unsupported_type" };
}

// src/client-jsx-runtime.ts
var import_react = require("react");
function jsx(type, props, key) {
  const raw = props ?? {};
  const hasChildren = Object.prototype.hasOwnProperty.call(raw, "children");
  const rest = { ...raw };
  delete rest.children;
  if (key !== void 0) rest.key = key;
  if (hasChildren && Array.isArray(raw.children)) {
    return (0, import_react.createElement)(type, rest, ...raw.children);
  }
  if (hasChildren) {
    return (0, import_react.createElement)(type, rest, raw.children);
  }
  return (0, import_react.createElement)(type, rest);
}
var jsxs = jsx;

// src/ui/icons.tsx
var DEFAULT_STROKE = 1.5;
function Svg({
  size = 14,
  className,
  children
}) {
  return /* @__PURE__ */ jsx(
    "svg",
    {
      className: className ? `fmail-icon ${className}` : "fmail-icon",
      width: size,
      height: size,
      viewBox: "0 0 16 16",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: DEFAULT_STROKE,
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      children
    }
  );
}
function IconMail(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("rect", { x: "2", y: "3.25", width: "12", height: "9.5", rx: "2", fill: "currentColor", fillOpacity: "0.10", stroke: "none" }),
    /* @__PURE__ */ jsx("rect", { x: "2", y: "3.25", width: "12", height: "9.5", rx: "2" }),
    /* @__PURE__ */ jsx("path", { d: "m2.6 4.4 5.4 4.1 5.4-4.1" })
  ] });
}
function IconInbox(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M2.5 9.2 4.1 3.7a1 1 0 0 1 .96-.7h5.88a1 1 0 0 1 .96.7l1.6 5.5v3a1.3 1.3 0 0 1-1.3 1.3H3.8a1.3 1.3 0 0 1-1.3-1.3v-3Z", fill: "currentColor", fillOpacity: "0.10", stroke: "none" }),
    /* @__PURE__ */ jsx("path", { d: "M2.5 9.2 4.1 3.7a1 1 0 0 1 .96-.7h5.88a1 1 0 0 1 .96.7l1.6 5.5v3a1.3 1.3 0 0 1-1.3 1.3H3.8a1.3 1.3 0 0 1-1.3-1.3v-3Z" }),
    /* @__PURE__ */ jsx("path", { d: "M2.6 9.2h3.1l.95 1.55h2.7l.95-1.55h3.1" })
  ] });
}
function IconSent(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("rect", { x: "2", y: "4.5", width: "9.5", height: "8", rx: "1.6", fill: "currentColor", fillOpacity: "0.10", stroke: "none" }),
    /* @__PURE__ */ jsx("path", { d: "M11.5 9.2v1.8a1.5 1.5 0 0 1-1.5 1.5H3.5A1.5 1.5 0 0 1 2 11V6a1.5 1.5 0 0 1 1.5-1.5h3.4" }),
    /* @__PURE__ */ jsx("path", { d: "m2.5 5.4 4.2 3.1 1.8-1.35" }),
    /* @__PURE__ */ jsx("path", { d: "M9.6 6.4 13.8 2.2M10.8 2.2h3v3" })
  ] });
}
function IconDrafts(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M9.4 2.25H4.2a1.2 1.2 0 0 0-1.2 1.2v9.1a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2V6.1L9.4 2.25Z" }),
    /* @__PURE__ */ jsx("path", { d: "M9.2 2.4V6h3.6" }),
    /* @__PURE__ */ jsx("path", { d: "M5.5 9.2h5M5.5 11.4h3.2" })
  ] });
}
function IconTrash(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M3 4.5h10M6.2 4.5V3.1a.6.6 0 0 1 .6-.6h2.4a.6.6 0 0 1 .6.6v1.4" }),
    /* @__PURE__ */ jsx("path", { d: "M4.5 4.5 5.1 12.6a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.1" })
  ] });
}
function IconSpamShield(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M8 2 13 3.9v3.8c0 3-2.05 5.2-5 6.3-2.95-1.1-5-3.3-5-6.3V3.9L8 2Z", fill: "currentColor", fillOpacity: "0.10", stroke: "none" }),
    /* @__PURE__ */ jsx("path", { d: "M8 2 13 3.9v3.8c0 3-2.05 5.2-5 6.3-2.95-1.1-5-3.3-5-6.3V3.9L8 2Z" }),
    /* @__PURE__ */ jsx("path", { d: "M8 5.75v3.1M8 11h.01" })
  ] });
}
function IconFolder(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M2.25 4.5a1 1 0 0 1 1-1h3.2l1.2 1.5h5.1a1 1 0 0 1 1 1v5.75a1 1 0 0 1-1 1H3.25a1 1 0 0 1-1-1V4.5Z", fill: "currentColor", fillOpacity: "0.10", stroke: "none" }),
    /* @__PURE__ */ jsx("path", { d: "M2.25 4.5a1 1 0 0 1 1-1h3.2l1.2 1.5h5.1a1 1 0 0 1 1 1v5.75a1 1 0 0 1-1 1H3.25a1 1 0 0 1-1-1V4.5Z" })
  ] });
}
function IconSunFocus(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M4.5 10.5a3.5 3.5 0 0 1 7 0", fill: "currentColor", fillOpacity: "0.12", stroke: "none" }),
    /* @__PURE__ */ jsx("path", { d: "M4.5 10.5a3.5 3.5 0 0 1 7 0" }),
    /* @__PURE__ */ jsx("path", { d: "M2 10.5h12M4.5 13h7M8 3.1v1.7M3.9 5.1l1.15 1.15M12.1 5.1l-1.15 1.15" })
  ] });
}
function IconCheckCircle(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("circle", { cx: "8", cy: "8", r: "5.75" }),
    /* @__PURE__ */ jsx("path", { d: "m5.5 8.1 1.75 1.75 3.35-3.5" })
  ] });
}
function IconBookRules(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M3 3.25A1.25 1.25 0 0 1 4.25 2h8A1.25 1.25 0 0 1 13.5 3.25v9.5a1.25 1.25 0 0 1-1.25 1.25h-8A1.25 1.25 0 0 1 3 12.75v-9.5Z" }),
    /* @__PURE__ */ jsx("path", { d: "M5.75 2v12M8.1 5.6h3M8.1 8.2h2.2" })
  ] });
}
function IconBriefing(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("rect", { x: "2.2", y: "2.6", width: "11.6", height: "10.8", rx: "1.6", fill: "currentColor", fillOpacity: "0.10", stroke: "none" }),
    /* @__PURE__ */ jsx("rect", { x: "2.2", y: "2.6", width: "11.6", height: "10.8", rx: "1.6" }),
    /* @__PURE__ */ jsx("path", { d: "M4.6 5.2h6.8M4.6 7.8h3.1v3.1H4.6V7.8ZM9.3 8h2.1M9.3 10.4h2.1" })
  ] });
}
function IconSearch(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("circle", { cx: "7.1", cy: "7.1", r: "4.6" }),
    /* @__PURE__ */ jsx("path", { d: "m10.5 10.5 3 3" })
  ] });
}
function IconRefresh(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M13.25 8a5.25 5.25 0 1 1-1.54-3.71" }),
    /* @__PURE__ */ jsx("path", { d: "M13.3 2.75V6h-3.25" })
  ] });
}
function IconKeyboard(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("rect", { x: "1.75", y: "3.75", width: "12.5", height: "8.5", rx: "1.6" }),
    /* @__PURE__ */ jsx("path", { d: "M4.2 6.5h.01M6.7 6.5h.01M9.2 6.5h.01M11.7 6.5h.01M5 9.6h6" })
  ] });
}
function IconCompose(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M10.9 2.35 13.65 5.1 6.3 12.45H3.55V9.7L10.9 2.35Z" }),
    /* @__PURE__ */ jsx("path", { d: "M9.6 3.65 12.35 6.4" })
  ] });
}
function IconSettings(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M6.85 2.1h2.3l.32 1.66a4.4 4.4 0 0 1 1.13.47l1.4-.94 1.62 1.62-.94 1.4c.2.36.35.74.47 1.13l1.66.32v2.3l-1.66.32c-.12.39-.27.77-.47 1.13l.94 1.4-1.62 1.62-1.4-.94c-.36.2-.74.35-1.13.47l-.32 1.66h-2.3l-.32-1.66a4.4 4.4 0 0 1-1.13-.47l-1.4.94-1.62-1.62.94-1.4a4.4 4.4 0 0 1-.47-1.13L1.2 9.15v-2.3l1.66-.32c.12-.39.27-.77.47-1.13l-.94-1.4 1.62-1.62 1.4.94c.36-.2.74-.35 1.13-.47L6.85 2.1Z", transform: "scale(0.86) translate(1.3 1.3)" }),
    /* @__PURE__ */ jsx("circle", { cx: "8", cy: "8", r: "2.1" })
  ] });
}
function IconReply(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M6.2 4.1 2.4 7.9l3.8 3.8" }),
    /* @__PURE__ */ jsx("path", { d: "M2.8 7.9h6.8a3.9 3.9 0 0 1 3.9 3.9v1" })
  ] });
}
function IconReplyAll(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M5.4 4.2 1.9 7.7l3.5 3.5" }),
    /* @__PURE__ */ jsx("path", { d: "M8.1 4.2 4.6 7.7l3.5 3.5" }),
    /* @__PURE__ */ jsx("path", { d: "M5.1 7.7h5.3a3.6 3.6 0 0 1 3.6 3.6v1.2" })
  ] });
}
function IconForward(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "m9.8 4.1 3.8 3.8-3.8 3.8" }),
    /* @__PURE__ */ jsx("path", { d: "M13.2 7.9H6.4a3.9 3.9 0 0 0-3.9 3.9v1" })
  ] });
}
function IconMailRead(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M2.25 6.4 8 2.6l5.75 3.8v6a1.35 1.35 0 0 1-1.35 1.35H3.6a1.35 1.35 0 0 1-1.35-1.35v-6Z" }),
    /* @__PURE__ */ jsx("path", { d: "m2.7 6.8 5.3 3.4 5.3-3.4" })
  ] });
}
function IconMailUnread(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("rect", { x: "2", y: "3.5", width: "12", height: "9", rx: "1.6" }),
    /* @__PURE__ */ jsx("path", { d: "m2.6 4.6 5.4 3.9 5.4-3.9" })
  ] });
}
function IconCheck(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "m3.4 8.3 3 3 6.2-6.5" }) });
}
function IconClock(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("circle", { cx: "8", cy: "8", r: "5.75" }),
    /* @__PURE__ */ jsx("path", { d: "M8 4.8v3.35l2.2 1.35" })
  ] });
}
function IconArchive(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("rect", { x: "2", y: "2.8", width: "12", height: "2.9", rx: "0.9" }),
    /* @__PURE__ */ jsx("path", { d: "M3.1 5.7v6.2a1.3 1.3 0 0 0 1.3 1.3h7.2a1.3 1.3 0 0 0 1.3-1.3V5.7" }),
    /* @__PURE__ */ jsx("path", { d: "M6.4 8.5h3.2" })
  ] });
}
function IconListPlus(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M2.5 4.4h7.5M2.5 8h5.2M2.5 11.6h5.2" }),
    /* @__PURE__ */ jsx("path", { d: "M11.75 8.1v4.7M9.4 10.45h4.7" })
  ] });
}
function IconBookmark(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "M4.25 2.5h7.5a.9.9 0 0 1 .9.9v10.2L8 10.8l-4.65 2.8V3.4a.9.9 0 0 1 .9-.9Z" }) });
}
function IconTrackReceipt(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M3.4 2.4h9.2v11.1L10.3 12l-2.3 1.5L5.7 12l-2.3 1.5V2.4Z" }),
    /* @__PURE__ */ jsx("path", { d: "m5.8 7.1 1.5 1.5 3-3.1" })
  ] });
}
function IconUndoRecall(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M5.5 4.2 2.4 7.3l3.1 3.1" }),
    /* @__PURE__ */ jsx("path", { d: "M2.8 7.3h6.4a4.1 4.1 0 1 1 0 8.2", transform: "translate(0 -1.9)" })
  ] });
}
function IconSparkles(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M8 1.9 9.35 5.9 13.3 7.25 9.35 8.6 8 12.6 6.65 8.6 2.7 7.25 6.65 5.9 8 1.9Z" }),
    /* @__PURE__ */ jsx("path", { d: "M12.7 2.4v2M11.7 3.4h2" })
  ] });
}
function IconChevronUp(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "m4.2 9.8 3.8-3.8 3.8 3.8" }) });
}
function IconChevronDown(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "m4.2 6.2 3.8 3.8 3.8-3.8" }) });
}
function IconCopy(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("rect", { x: "5.6", y: "5.6", width: "7.9", height: "7.9", rx: "1.6" }),
    /* @__PURE__ */ jsx("path", { d: "M10.4 5.6V4a1.5 1.5 0 0 0-1.5-1.5H4A1.5 1.5 0 0 0 2.5 4v4.9A1.5 1.5 0 0 0 4 10.4h1.6" })
  ] });
}
function IconPaperclip(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "M10.4 4.5 5.45 9.45a1.75 1.75 0 0 0 2.48 2.48l5.2-5.2a3 3 0 0 0-4.24-4.24L3.6 7.78a4.25 4.25 0 0 0 6.01 6.01l3.3-3.3" }) });
}
function IconThread(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M2.6 4.4a1.4 1.4 0 0 1 1.4-1.4h8a1.4 1.4 0 0 1 1.4 1.4v4.9a1.4 1.4 0 0 1-1.4 1.4H6.8l-3 2.5v-2.5H4a1.4 1.4 0 0 1-1.4-1.4V4.4Z" }),
    /* @__PURE__ */ jsx("path", { d: "M5.6 6.85h4.8" })
  ] });
}
function IconShieldCheck(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M8 1.9 13 3.75v3.95c0 2.95-2.05 5.2-5 6.35-2.95-1.15-5-3.4-5-6.35V3.75L8 1.9Z", fill: "currentColor", fillOpacity: "0.10", stroke: "none" }),
    /* @__PURE__ */ jsx("path", { d: "M8 1.9 13 3.75v3.95c0 2.95-2.05 5.2-5 6.35-2.95-1.15-5-3.4-5-6.35V3.75L8 1.9Z" }),
    /* @__PURE__ */ jsx("path", { d: "m5.8 8.05 1.55 1.55 3-3.15" })
  ] });
}
function IconSend(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M13.5 2.5 7.4 8.6" }),
    /* @__PURE__ */ jsx("path", { d: "m13.5 2.5-4 11-2.1-4.9-4.9-2.1 11-4Z" })
  ] });
}
function IconMaximize(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "M9.75 2.5h3.75v3.75M6.25 13.5H2.5V9.75M13.5 2.5 9.2 6.8M2.5 13.5l4.3-4.3" }) });
}
function IconMinimize(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "M9.5 6.5h3.75M9.5 6.5V2.75M6.5 9.5H2.75M6.5 9.5v3.75M13.25 2.75 9.5 6.5M2.75 13.25 6.5 9.5" }) });
}
function IconEye(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M1.8 8s2.3-4.2 6.2-4.2S14.2 8 14.2 8s-2.3 4.2-6.2 4.2S1.8 8 1.8 8Z" }),
    /* @__PURE__ */ jsx("circle", { cx: "8", cy: "8", r: "1.8" })
  ] });
}
function IconDownload(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M8 2.5v7.6M5.2 7.5 8 10.3l2.8-2.8" }),
    /* @__PURE__ */ jsx("path", { d: "M2.6 11.4v1.1a1.2 1.2 0 0 0 1.2 1.2h8.4a1.2 1.2 0 0 0 1.2-1.2v-1.1" })
  ] });
}
function IconAlertTriangle(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M8 2.3 14 13H2L8 2.3Z" }),
    /* @__PURE__ */ jsx("path", { d: "M8 6.4v3M8 11.2h.01" })
  ] });
}
function IconHourglass(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M4.2 2.4h7.6M4.2 13.6h7.6" }),
    /* @__PURE__ */ jsx("path", { d: "M5 2.4c0 2.6 1.6 4.2 3 5.6 1.4-1.4 3-3 3-5.6M5 13.6c0-2.6 1.6-4.2 3-5.6 1.4 1.4 3 3 3 5.6" })
  ] });
}
function IconSliders(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M2.5 4.3h4.2M9.5 4.3h4M2.5 8h7.2M12.5 8h1M2.5 11.7h2.4M7.7 11.7h5.8" }),
    /* @__PURE__ */ jsx("circle", { cx: "8.1", cy: "4.3", r: "1.4" }),
    /* @__PURE__ */ jsx("circle", { cx: "11.1", cy: "8", r: "1.4" }),
    /* @__PURE__ */ jsx("circle", { cx: "6.3", cy: "11.7", r: "1.4" })
  ] });
}
function IconFileTemplate(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M9.4 2.25H4.2a1.2 1.2 0 0 0-1.2 1.2v9.1a1.2 1.2 0 0 0 1.2 1.2h7.6a1.2 1.2 0 0 0 1.2-1.2V6L9.4 2.25Z" }),
    /* @__PURE__ */ jsx("path", { d: "M9.2 2.4V6h3.6" }),
    /* @__PURE__ */ jsx("path", { d: "M5.4 8.7h1.8M8.8 8.7h1.8M5.4 11.1h4.1" })
  ] });
}
function IconCard(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("rect", { x: "2", y: "3", width: "12", height: "10", rx: "1.8" }),
    /* @__PURE__ */ jsx("path", { d: "M4.8 6.4h6.4M4.8 9.2h4" })
  ] });
}
function IconUsers(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("circle", { cx: "6.2", cy: "5.5", r: "2.2" }),
    /* @__PURE__ */ jsx("path", { d: "M2.4 12.8a3.8 3.8 0 0 1 7.6 0" }),
    /* @__PURE__ */ jsx("path", { d: "M10.7 3.8a2 2 0 0 1 0 3.7M11.6 9.3a3.3 3.3 0 0 1 2 3.5" })
  ] });
}
function IconActivity(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "M1.9 8h2.6l1.7-4.4 2.8 8.8 1.9-4.4h3.2" }) });
}
function IconPin(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "M9.7 2.4 13.6 6.3l-1.9 1.9-2.9-2.9-2.5 2.5.6 3.5-1.2 1.2-2.6-2.6-1.9 1.9 1.9-1.9-2.6-2.6 1.2-1.2 3.5.6 2.5-2.5-2.9-2.9 1.9-1.9Z" }) });
}
function IconPlus(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "M8 3.2v9.6M3.2 8h9.6" }) });
}
function IconX(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "m4 4 8 8M12 4l-8 8" }) });
}
function IconExternalLink(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M6.8 3.2h6v6M12.6 3.4 6.4 9.6" }),
    /* @__PURE__ */ jsx("path", { d: "M12.6 9.8v2.1a1.3 1.3 0 0 1-1.3 1.3H4.1a1.3 1.3 0 0 1-1.3-1.3V4.7a1.3 1.3 0 0 1 1.3-1.3h2.1" })
  ] });
}
function IconFilter(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "M2.2 3.4h11.6L9.4 8.5v3.9l-2.8-1.4V8.5L2.2 3.4Z" }) });
}
function IconImage(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("rect", { x: "2.2", y: "3", width: "11.6", height: "10", rx: "1.6" }),
    /* @__PURE__ */ jsx("circle", { cx: "5.7", cy: "6.2", r: "1.1" }),
    /* @__PURE__ */ jsx("path", { d: "m2.6 11 3.3-3.1 2.4 2.2 2-1.8 3.1 2.7" })
  ] });
}
function IconSun(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("circle", { cx: "8", cy: "8", r: "2.75" }),
    /* @__PURE__ */ jsx("path", { d: "M8 1.9v1.35M8 12.75v1.35M1.9 8h1.35M12.75 8h1.35M3.68 3.68l.95.95M11.37 11.37l.95.95M12.32 3.68l-.95.95M4.63 11.37l-.95.95" })
  ] });
}
function IconMoon(props) {
  return /* @__PURE__ */ jsx(Svg, { ...props, children: /* @__PURE__ */ jsx("path", { d: "M12.9 9.75A5.4 5.4 0 0 1 6.25 3.1a5.4 5.4 0 1 0 6.65 6.65Z" }) });
}
function IconLock(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("rect", { x: "3.25", y: "7.25", width: "9.5", height: "6.5", rx: "1.5" }),
    /* @__PURE__ */ jsx("path", { d: "M5.5 7.25V5.25a2.5 2.5 0 0 1 5 0v2" })
  ] });
}
function IconWifiOff(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("path", { d: "M2.2 2.2 13.8 13.8" }),
    /* @__PURE__ */ jsx("path", { d: "M1.8 6.1a9.4 9.4 0 0 1 3.7-2m3.4-.3a9.4 9.4 0 0 1 5.3 2.3" }),
    /* @__PURE__ */ jsx("path", { d: "M4.2 8.7a5.7 5.7 0 0 1 2.1-1.1m3.3.2a5.7 5.7 0 0 1 2.2 1" }),
    /* @__PURE__ */ jsx("circle", { cx: "8", cy: "12.2", r: "0.9", fill: "currentColor", stroke: "none" })
  ] });
}
function IconInfo(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("circle", { cx: "8", cy: "8", r: "6" }),
    /* @__PURE__ */ jsx("path", { d: "M8 7.3v3.2" }),
    /* @__PURE__ */ jsx("circle", { cx: "8", cy: "5.1", r: "0.65", fill: "currentColor", stroke: "none" })
  ] });
}
function IconXCircle(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("circle", { cx: "8", cy: "8", r: "6" }),
    /* @__PURE__ */ jsx("path", { d: "m5.8 5.8 4.4 4.4m0-4.4-4.4 4.4" })
  ] });
}
function IconMoreHorizontal(props) {
  return /* @__PURE__ */ jsxs(Svg, { ...props, children: [
    /* @__PURE__ */ jsx("circle", { cx: "3.5", cy: "8", r: "1", fill: "currentColor", stroke: "none" }),
    /* @__PURE__ */ jsx("circle", { cx: "8", cy: "8", r: "1", fill: "currentColor", stroke: "none" }),
    /* @__PURE__ */ jsx("circle", { cx: "12.5", cy: "8", r: "1", fill: "currentColor", stroke: "none" })
  ] });
}
function EmptyMailboxIllustration({ size = 56, className }) {
  return /* @__PURE__ */ jsxs(
    "svg",
    {
      className: className ? `fmail-illustration ${className}` : "fmail-illustration",
      width: size,
      height: size,
      viewBox: "0 0 64 64",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: "1.5",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      children: [
        /* @__PURE__ */ jsx("rect", { x: "10", y: "20", width: "44", height: "30", rx: "6", fill: "currentColor", fillOpacity: "0.06", strokeOpacity: "0.35" }),
        /* @__PURE__ */ jsx("path", { d: "M10 34h14l4 5h8l4-5h14", strokeOpacity: "0.55" }),
        /* @__PURE__ */ jsx("rect", { x: "19", y: "13", width: "26", height: "17", rx: "3", fill: "currentColor", fillOpacity: "0.08", strokeOpacity: "0.65" }),
        /* @__PURE__ */ jsx("path", { d: "m21 15.5 11 8 11-8", strokeOpacity: "0.65" })
      ]
    }
  );
}
function EmptyReaderIllustration({ size = 60, className }) {
  return /* @__PURE__ */ jsxs(
    "svg",
    {
      className: className ? `fmail-illustration ${className}` : "fmail-illustration",
      width: size,
      height: size,
      viewBox: "0 0 64 64",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: "1.5",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      children: [
        /* @__PURE__ */ jsx("path", { d: "M38 11H19a4 4 0 0 0-4 4v34a4 4 0 0 0 4 4h26a4 4 0 0 0 4-4V22L38 11Z", fill: "currentColor", fillOpacity: "0.06", strokeOpacity: "0.45" }),
        /* @__PURE__ */ jsx("path", { d: "M38 11v11h11", strokeOpacity: "0.45" }),
        /* @__PURE__ */ jsx("path", { d: "M23 29h18M23 36h18M23 43h11", strokeOpacity: "0.6" })
      ]
    }
  );
}
function EmptyTodayIllustration({ size = 56, className }) {
  return /* @__PURE__ */ jsxs(
    "svg",
    {
      className: className ? `fmail-illustration ${className}` : "fmail-illustration",
      width: size,
      height: size,
      viewBox: "0 0 64 64",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: "1.5",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      "aria-hidden": "true",
      children: [
        /* @__PURE__ */ jsx("path", { d: "M18 39a14 14 0 0 1 28 0", fill: "currentColor", fillOpacity: "0.08", strokeOpacity: "0.55" }),
        /* @__PURE__ */ jsx("path", { d: "M10 39h44M18 47h28", strokeOpacity: "0.35" }),
        /* @__PURE__ */ jsx("circle", { cx: "32", cy: "18", r: "7", fill: "currentColor", fillOpacity: "0.10", strokeOpacity: "0.7" }),
        /* @__PURE__ */ jsx("path", { d: "m28.7 18.2 2.2 2.2 4.5-4.7", strokeOpacity: "0.85" })
      ]
    }
  );
}

// src/ui/AttachmentLightbox.tsx
function inferPreviewMime(att) {
  return inferAttachmentMime(att.fileName, att.mimeType);
}
function formatDownloadErrorMessage(status, code) {
  if (code === "SESSION_EXPIRED" || status === 401) {
    return "\u90AE\u7BB1\u4F1A\u8BDD\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u540E\u518D\u4E0B\u8F7D\u3002";
  }
  if (code === "INVALID_INPUT" || status === 400) {
    return "\u9644\u4EF6\u8D85\u8FC7 25 MB \u4E0A\u9650\u6216\u53D7\u5B89\u5168\u7B56\u7565\u9650\u5236\uFF0C\u65E0\u6CD5\u4E0B\u8F7D\u3002";
  }
  if (code === "NOT_FOUND" || status === 404) {
    return "\u672A\u627E\u5230\u8BE5\u9644\u4EF6\u6216\u90AE\u4EF6\u5DF2\u53D8\u66F4\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5\u3002";
  }
  if (code === "TRANSPORT_UNAVAILABLE" || status === 503) {
    return "\u9644\u4EF6\u4E0B\u8F7D\u901A\u9053\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5\u3002";
  }
  return "\u4E0B\u8F7D\u9644\u4EF6\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002";
}
async function downloadAttachmentSafely({
  messageId,
  attachment
}) {
  const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/download`;
  let res;
  try {
    res = await fetch(url, { credentials: "same-origin" });
  } catch {
    return { ok: false, message: "\u4E0B\u8F7D\u9644\u4EF6\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u540E\u91CD\u8BD5\u3002" };
  }
  if (!res.ok) {
    let code = "";
    try {
      const payload = await res.json();
      if (typeof payload?.error?.code === "string") code = payload.error.code;
      else if (typeof payload?.code === "string") code = payload.code;
    } catch {
      code = "";
    }
    return { ok: false, message: formatDownloadErrorMessage(res.status, code) };
  }
  try {
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = attachment.fileName || "attachment";
    link.style.display = "none";
    document.body?.appendChild?.(link);
    link.click();
    link.remove?.();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1e3);
    return { ok: true };
  } catch {
    return { ok: false, message: "\u4FDD\u5B58\u9644\u4EF6\u5230\u672C\u5730\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002" };
  }
}
function decodeTextWithFallback(buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder("gb18030").decode(buffer);
    } catch {
      return new TextDecoder("utf-8").decode(buffer);
    }
  }
}
function formatPreviewByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function AttachmentLightbox({ messageId, attachment, onClose }) {
  const [zoom, setZoom] = React3.useState(100);
  const [loading, setLoading] = React3.useState(false);
  const [downloading, setDownloading] = React3.useState(false);
  const [errorText, setErrorText] = React3.useState("");
  const [blobUrl, setBlobUrl] = React3.useState(null);
  const [textContent, setTextContent] = React3.useState(null);
  const backdropRef = React3.useRef(null);
  const dialogRef = React3.useRef(null);
  const closeRef = React3.useRef(null);
  const lastDisplayRef = React3.useRef(null);
  const activeObjectUrlRef = React3.useRef(null);
  const open = Boolean(attachment);
  if (attachment) {
    lastDisplayRef.current = { messageId, attachment };
  }
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });
  useModalFocus(open, dialogRef, closeRef, onClose);
  const displayAttachment = attachment ?? lastDisplayRef.current?.attachment ?? null;
  const displayMessageId = attachment ? messageId : lastDisplayRef.current?.messageId ?? messageId;
  const classification = displayAttachment ? classifyAttachmentPreview(displayAttachment) : null;
  const resolvedMime = displayAttachment ? inferPreviewMime(displayAttachment) : "";
  const isImage = resolvedMime.startsWith("image/");
  const isPdf = resolvedMime === "application/pdf";
  const exceedsDownloadLimit = classification?.reason === "exceeds_download_limit";
  React3.useEffect(() => {
    if (!attachment) {
      return void 0;
    }
    setZoom(100);
    setErrorText("");
    setTextContent(null);
    setDownloading(false);
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
    const previewInfo = classifyAttachmentPreview(attachment);
    if (previewInfo.reason === "exceeds_download_limit") {
      setLoading(false);
      setBlobUrl(null);
      setErrorText("\u8BE5\u9644\u4EF6\u8D85\u8FC7 25 MB \u4E0A\u9650\uFF0C\u6682\u4E0D\u652F\u6301\u7AEF\u5185\u9884\u89C8\u6216\u76F4\u63A5\u4E0B\u8F7D\u3002");
      return void 0;
    }
    if (previewInfo.reason === "too_large_for_preview") {
      setLoading(false);
      setBlobUrl(null);
      setErrorText("\u8BE5\u6587\u672C\u6587\u4EF6\u8D85\u8FC7 2 MB\uFF0C\u8BF7\u76F4\u63A5\u4E0B\u8F7D\u67E5\u770B\u3002");
      return void 0;
    }
    const mime = previewInfo.mime;
    const kindImage = previewInfo.kind === "image";
    const kindPdf = previewInfo.kind === "pdf";
    const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment.id)}/download?inline=1`;
    const controller = new AbortController();
    let cancelled = false;
    setLoading(true);
    setBlobUrl(null);
    void (async () => {
      try {
        const res = await fetch(url, { credentials: "same-origin", signal: controller.signal });
        if (!res.ok) {
          let code = "";
          try {
            const payload = await res.json();
            if (typeof payload?.error?.code === "string") code = payload.error.code;
            else if (typeof payload?.code === "string") code = payload.code;
          } catch {
            code = "";
          }
          if (!cancelled) {
            if (code === "SESSION_EXPIRED" || res.status === 401) {
              setErrorText("\u90AE\u7BB1\u4F1A\u8BDD\u5DF2\u8FC7\u671F\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u540E\u518D\u9884\u89C8\u3002");
            } else if (code === "INVALID_INPUT" || res.status === 400) {
              setErrorText("\u8BE5\u9644\u4EF6\u8D85\u8FC7 25 MB \u4E0A\u9650\u6216\u53D7\u5B89\u5168\u7B56\u7565\u9650\u5236\uFF0C\u6682\u65E0\u6CD5\u9884\u89C8\u3002");
            } else {
              setErrorText("\u6682\u65E0\u6CD5\u9884\u89C8\u8BE5\u9644\u4EF6\uFF0C\u8BF7\u5C1D\u8BD5\u76F4\u63A5\u4E0B\u8F7D\u67E5\u770B\u3002");
            }
          }
          return;
        }
        if (kindImage || kindPdf) {
          const respMime = String(res.headers?.get?.("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
          if (respMime && (kindPdf && respMime !== "application/pdf" || kindImage && !respMime.startsWith("image/"))) {
            if (!cancelled) {
              setErrorText("\u8BE5\u9644\u4EF6\u5185\u5BB9\u4E0E\u58F0\u660E\u683C\u5F0F\u4E0D\u7B26\uFF0C\u5DF2\u51FA\u4E8E\u5B89\u5168\u7B56\u7565\u62E6\u622A\u9884\u89C8\uFF0C\u8BF7\u786E\u8BA4\u6765\u6E90\u540E\u4E0B\u8F7D\u3002");
            }
            return;
          }
          const rawBlob = await res.blob();
          if (cancelled) return;
          const targetMime = kindPdf ? "application/pdf" : respMime && respMime !== "application/octet-stream" && respMime.startsWith("image/") ? respMime : mime.startsWith("image/") ? mime : "";
          const typedBlob = targetMime && (!rawBlob.type || rawBlob.type === "application/octet-stream" || rawBlob.type !== targetMime) ? new Blob([rawBlob], { type: targetMime }) : rawBlob;
          const createdObjectUrl = URL.createObjectURL(typedBlob);
          activeObjectUrlRef.current = createdObjectUrl;
          setBlobUrl(createdObjectUrl);
        } else {
          const buf = typeof res.arrayBuffer === "function" ? await res.arrayBuffer() : null;
          if (cancelled) return;
          if (buf) {
            if (buf.byteLength > MAX_TEXT_PREVIEW_BYTES) {
              setErrorText("\u8BE5\u6587\u672C\u6587\u4EF6\u8D85\u8FC7 2 MB\uFF0C\u8BF7\u76F4\u63A5\u4E0B\u8F7D\u67E5\u770B\u3002");
              return;
            }
            setTextContent(decodeTextWithFallback(buf));
          } else {
            const txt = await res.text();
            if (!cancelled) {
              if (txt.length > MAX_TEXT_PREVIEW_BYTES) {
                setErrorText("\u8BE5\u6587\u672C\u6587\u4EF6\u8D85\u8FC7 2 MB\uFF0C\u8BF7\u76F4\u63A5\u4E0B\u8F7D\u67E5\u770B\u3002");
                return;
              }
              setTextContent(txt);
            }
          }
        }
      } catch (err) {
        if (cancelled || err instanceof Error && err.name === "AbortError") return;
        setErrorText("\u52A0\u8F7D\u9644\u4EF6\u9884\u89C8\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u8FDE\u63A5\u540E\u91CD\u8BD5\u3002");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [attachment, messageId]);
  React3.useEffect(() => {
    if (presence.mounted) return;
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
    setBlobUrl(null);
    setTextContent(null);
    setErrorText("");
    setLoading(false);
  }, [presence.mounted]);
  React3.useEffect(() => () => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);
  if (!presence.mounted || !displayAttachment) return null;
  const sizeLabel = formatPreviewByteSize(displayAttachment.byteSize);
  const handleDownload = async () => {
    if (downloading || exceedsDownloadLimit || !attachment) return;
    setDownloading(true);
    try {
      const outcome = await downloadAttachmentSafely({ messageId: displayMessageId, attachment });
      if (!outcome.ok) {
        setErrorText(outcome.message);
      }
    } finally {
      setDownloading(false);
    }
  };
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: backdropRef,
      className: "fmail-modal-backdrop fmail-lightbox-backdrop",
      "data-motion": presence.phase,
      role: "dialog",
      "aria-modal": "true",
      "aria-label": `\u9644\u4EF6\u9884\u89C8\uFF1A${displayAttachment.fileName}`,
      "data-testid": "fmail-attachment-lightbox",
      onClick: (event) => {
        if (event.target === event.currentTarget) onClose();
      },
      children: /* @__PURE__ */ jsxs("div", { className: "fmail-modal fmail-lightbox-modal", "data-motion": presence.phase, ref: dialogRef, tabIndex: -1, children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-modal-head", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-lightbox-title-group", children: [
            /* @__PURE__ */ jsxs("h3", { className: "fmail-title fmail-title-brand fmail-lightbox-title", title: displayAttachment.fileName, children: [
              /* @__PURE__ */ jsx(IconPaperclip, { size: 15 }),
              /* @__PURE__ */ jsx("span", { children: displayAttachment.fileName })
            ] }),
            /* @__PURE__ */ jsx("span", { className: "fmail-attachment-meta", children: [
              resolvedMime === "application/pdf" ? "PDF \u6587\u6863" : resolvedMime.startsWith("image/") ? "\u56FE\u7247" : resolvedMime === "text/plain" ? "\u7EAF\u6587\u672C" : resolvedMime ? "\u6587\u4EF6" : "\u672A\u77E5\u7C7B\u578B",
              sizeLabel
            ].filter(Boolean).join(" \xB7 ") })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-right", children: [
            isImage ? /* @__PURE__ */ jsxs("div", { className: "fmail-lightbox-zoom", role: "group", "aria-label": "\u7F29\u653E\u63A7\u5236", children: [
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  "aria-label": "\u7F29\u5C0F",
                  disabled: zoom <= 50,
                  onClick: () => setZoom((z) => Math.max(50, z - 25)),
                  children: "\u2212"
                }
              ),
              /* @__PURE__ */ jsxs(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  "aria-label": "\u91CD\u7F6E\u7F29\u653E",
                  onClick: () => setZoom(100),
                  children: [
                    zoom,
                    "%"
                  ]
                }
              ),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  "aria-label": "\u653E\u5927",
                  disabled: zoom >= 250,
                  onClick: () => setZoom((z) => Math.min(250, z + 25)),
                  children: "+"
                }
              )
            ] }) : null,
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                disabled: downloading || exceedsDownloadLimit || !attachment,
                title: exceedsDownloadLimit ? "\u8D85\u8FC7 25 MB \u6682\u4E0D\u652F\u6301\u76F4\u4F20" : void 0,
                onClick: () => void handleDownload(),
                children: [
                  /* @__PURE__ */ jsx(IconDownload, { size: 13 }),
                  /* @__PURE__ */ jsx("span", { children: downloading ? "\u4E0B\u8F7D\u4E2D\u2026" : "\u4E0B\u8F7D" })
                ]
              }
            ),
            /* @__PURE__ */ jsx("button", { ref: closeRef, type: "button", className: "fmail-btn fmail-btn-compact", onClick: onClose, children: "\u5173\u95ED" })
          ] })
        ] }),
        /* @__PURE__ */ jsx("div", { className: "fmail-modal-body fmail-lightbox-body-wrap", children: /* @__PURE__ */ jsx("div", { className: "fmail-lightbox-body", "data-kind": isPdf ? "pdf" : isImage ? "image" : "text", children: loading ? /* @__PURE__ */ jsx("div", { className: "fmail-empty", role: "status", children: "\u6B63\u5728\u5B89\u5168\u52A0\u8F7D\u9884\u89C8\u2026" }) : errorText ? /* @__PURE__ */ jsx("div", { className: "fmail-danger-note", role: "alert", children: errorText }) : isImage && blobUrl ? /* @__PURE__ */ jsx(
          "img",
          {
            className: "fmail-lightbox-img",
            "data-zoom": zoom,
            src: blobUrl,
            alt: displayAttachment.fileName,
            style: { width: `${zoom}%` }
          }
        ) : isPdf && blobUrl ? (
          // Intentionally omit `sandbox` on the PDF viewer iframe: Chromium/Electron's built-in
          // MimeHandlerView blocks blob: PDFs inside opaque-origin sandboxed frames, while
          // `allow-scripts allow-same-origin` would neutralize sandboxing. Defense-in-depth relies
          // on Host %PDF magic-byte + active-markup checks, Client Content-Type check, and forced Blob MIME.
          /* @__PURE__ */ jsx(
            "iframe",
            {
              className: "fmail-lightbox-pdf",
              title: displayAttachment.fileName,
              src: blobUrl,
              referrerPolicy: "no-referrer"
            }
          )
        ) : textContent !== null ? /* @__PURE__ */ jsx("pre", { className: "fmail-lightbox-text", children: textContent }) : null }) })
      ] })
    }
  );
}

// src/ui/BriefingDrawer.tsx
var React4 = __toESM(require("react"), 1);

// src/ui/priority-labels.ts
var PRIORITY_LABEL = {
  P0: "\u7D27\u6025",
  P1: "\u91CD\u8981",
  P2: "\u666E\u901A"
};
function formatPriorityLabel(priority) {
  if (priority === "P0") return PRIORITY_LABEL.P0;
  if (priority === "P1") return PRIORITY_LABEL.P1;
  if (priority === "P2") return PRIORITY_LABEL.P2;
  return "";
}
function isImportantPriority(priority) {
  return priority === "P0" || priority === "P1";
}

// src/ui/BriefingDrawer.tsx
function BriefingDrawer({ open, store, onClose, onOpenMessage, onOpenWaiting }) {
  const [sinceHours, setSinceHours] = React4.useState(24);
  const [history, setHistory] = React4.useState([]);
  const [selectedRunId, setSelectedRunId] = React4.useState("live");
  const [data, setData] = React4.useState(null);
  const [loading, setLoading] = React4.useState(false);
  const [running, setRunning] = React4.useState(false);
  const [convertingId, setConvertingId] = React4.useState(null);
  const [convertedIds, setConvertedIds] = React4.useState(() => /* @__PURE__ */ new Set());
  const [errorText, setErrorText] = React4.useState("");
  const [handoffFeedback, setHandoffFeedback] = React4.useState(null);
  const backdropRef = React4.useRef(null);
  const drawerRef = React4.useRef(null);
  const closeRef = React4.useRef(null);
  const presence = useAnimatedPresence(open, { exitMs: 130, elementRef: backdropRef });
  useModalFocus(open, drawerRef, closeRef, onClose);
  const loadHistory = React4.useCallback(async () => {
    const res = await store.apiFetch("/briefings?limit=20");
    if (res.ok) setHistory(res.data.items ?? []);
  }, [store]);
  const loadPreview = React4.useCallback(async (hours) => {
    setLoading(true);
    setErrorText("");
    try {
      const res = await store.apiFetch(`/briefing-preview?sinceHours=${hours}`);
      if (res.ok) setData(res.data);
      else setErrorText("\u751F\u6210\u6668\u62A5\u6458\u8981\u5931\u8D25");
    } finally {
      setLoading(false);
    }
  }, [store]);
  const loadRun = React4.useCallback(async (runId) => {
    setLoading(true);
    setErrorText("");
    try {
      const res = await store.apiFetch(`/briefings/${encodeURIComponent(runId)}`);
      if (res.ok) setData(res.data);
      else setErrorText("\u52A0\u8F7D\u5386\u53F2\u6668\u62A5\u5931\u8D25");
    } finally {
      setLoading(false);
    }
  }, [store]);
  React4.useEffect(() => {
    if (!open) {
      setHandoffFeedback(null);
      return;
    }
    setHandoffFeedback(null);
    void loadHistory();
    if (selectedRunId === "live") void loadPreview(sinceHours);
    else void loadRun(selectedRunId);
  }, [loadHistory, loadPreview, loadRun, open, selectedRunId, sinceHours]);
  if (!presence.mounted) return null;
  const latestRunId = history[0]?.runId ?? null;
  const isHistoricalArchive = selectedRunId !== "live" && latestRunId !== null && selectedRunId !== latestRunId;
  const handleRunPersist = async () => {
    setRunning(true);
    setErrorText("");
    try {
      const res = await store.apiFetch("/briefings/run", {
        method: "POST",
        body: JSON.stringify({ mode: "incremental", sinceHours })
      });
      if (res.ok && res.data.runId) {
        setData(res.data);
        setSelectedRunId(res.data.runId);
        await loadHistory();
        store.announce(res.data.emptyWindow ? "\u672C\u589E\u91CF\u7A97\u53E3\u65E0\u65B0\u589E\u6B63\u5E38\u90AE\u4EF6\uFF0C\u5DF2\u8BB0\u5F55\u7A7A\u7A97\u53E3\u5FEB\u7167" : "\u5DF2\u751F\u6210\u5E76\u5F52\u6863\u65B0\u4E00\u671F\u6668\u62A5");
      } else {
        setErrorText("\u5F52\u6863\u65B0\u4E00\u671F\u6668\u62A5\u5931\u8D25");
      }
    } finally {
      setRunning(false);
    }
  };
  const handleConvertTodo = async (action) => {
    if (convertingId || convertedIds.has(action.messageId)) return;
    setConvertingId(action.messageId);
    try {
      const res = await store.apiFetch("/todos", {
        method: "POST",
        body: JSON.stringify({
          title: action.title.slice(0, 180),
          messageId: action.messageId,
          priority: action.level === "P0" ? "high" : action.level === "P1" ? "normal" : "low",
          ...action.deadlineDisplay.deadline ? { dueDate: action.deadlineDisplay.deadline } : {},
          provenance: "briefing"
        })
      });
      if (res.ok) {
        setConvertedIds((prev) => {
          const next = new Set(prev);
          next.add(action.messageId);
          return next;
        });
        store.announce("\u5DF2\u8F6C\u4E3A\u5F85\u529E\u4E8B\u9879");
      } else {
        setErrorText("\u8F6C\u4E3A\u5F85\u529E\u5931\u8D25");
      }
    } finally {
      setConvertingId(null);
    }
  };
  const copyBriefingText = async (text) => {
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        setHandoffFeedback({ outcome: "clipboard", text, notice: "\u5DF2\u590D\u5236\u6668\u62A5\u6458\u8981\u5230\u526A\u8D34\u677F\uFF0C\u8BF7\u524D\u5F80\u4E3B\u5BF9\u8BDD\u7C98\u8D34\u3002" });
        return;
      } catch {
      }
    }
    setHandoffFeedback({ outcome: "unavailable", text, notice: "\u5F53\u524D\u65E0\u6CD5\u8BBF\u95EE\u526A\u8D34\u677F\uFF0C\u8BF7\u9009\u4E2D\u4E0B\u65B9\u6587\u672C\u624B\u52A8\u590D\u5236\u3002" });
  };
  const handleSendToChatDraft = async () => {
    if (!data) return;
    const summaryLines = [
      "\u8BF7\u7ED3\u5408\u4EE5\u4E0B\u5C0F\u539F\u90AE\u4EF6\u6668\u62A5\u6458\u8981\u5E2E\u6211\u68B3\u7406\u4ECA\u65E5\u4F18\u5148\u884C\u52A8\uFF1A",
      data.headline,
      ...data.actions.slice(0, 6).map((a) => {
        const conflictDates = a.deadlineDisplay.hasConflict ? (a.deadlineDisplay.conflicts ?? []).flatMap((c) => c.dates ?? []).filter(Boolean).join(" / ") : "";
        const suffix = conflictDates ? `\uFF08\u591A\u53E3\u5F84\u671F\u9650\u51B2\u7A81\uFF1A${conflictDates}\uFF09` : a.deadlineDisplay.deadline ? `\uFF08\u622A\u6B62 ${a.deadlineDisplay.deadline}\uFF09` : "";
        return `- [${formatPriorityLabel(a.level)}] ${a.title}${suffix}`;
      })
    ];
    if (data.promotedP2Risks.length > 0) {
      summaryLines.push("\u9690\u6027\u98CE\u9669\u63D0\u793A\uFF1A");
      for (const risk of data.promotedP2Risks.slice(0, 4)) {
        summaryLines.push(`- ${risk.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09"}\uFF1A${risk.risk}`);
      }
    }
    const openCommitments = data.outstandingCommitments ?? [];
    if (openCommitments.length > 0) {
      summaryLines.push("\u672A\u95ED\u73AF\u5916\u53D1\u6D3E\u5355\uFF1A");
      for (const item of openCommitments.slice(0, 4)) {
        summaryLines.push(`- ${item.title}\uFF08\u5DF2\u56DE ${item.counts.confirmed}/${item.counts.total}${item.deadlineDate ? ` \xB7 \u622A\u6B62 ${item.deadlineDate}` : ""}\uFF09`);
      }
    }
    const text = summaryLines.join("\n");
    const outcome = await store.handoffToChatDraft?.(text) ?? "unavailable";
    const notice = outcome === "draft" ? "\u5DF2\u586B\u5165\u4E3B\u5BF9\u8BDD\u8F93\u5165\u6846\uFF08\u4E0D\u81EA\u52A8\u53D1\u9001\uFF09\u3002" : outcome === "clipboard" ? "\u5F53\u524D\u65E0\u6CD5\u76F4\u63A5\u586B\u5165\u8F93\u5165\u6846\uFF0C\u5DF2\u590D\u5236\u6668\u62A5\u6458\u8981\u5230\u526A\u8D34\u677F\uFF0C\u8BF7\u524D\u5F80\u4E3B\u5BF9\u8BDD\u7C98\u8D34\u3002" : "\u5F53\u524D\u65E0\u6CD5\u76F4\u63A5\u586B\u5165\u4E3B\u5BF9\u8BDD\u8F93\u5165\u6846\uFF0C\u8BF7\u590D\u5236\u4E0B\u65B9\u6458\u8981\u6587\u672C\u540E\u524D\u5F80\u4E3B\u5BF9\u8BDD\u7C98\u8D34\u3002";
    setHandoffFeedback({ outcome, text, notice });
    store.announce(notice);
  };
  const commitments = data?.outstandingCommitments ?? [];
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: backdropRef,
      className: "fmail-wb-drawer-backdrop",
      "data-motion": presence.phase,
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "\u90AE\u4EF6\u6668\u62A5",
      onClick: (e) => {
        if (e.target === e.currentTarget) onClose();
      },
      children: /* @__PURE__ */ jsxs("div", { className: "fmail-wb-drawer", "data-motion": presence.phase, ref: drawerRef, tabIndex: -1, "data-testid": "fmail-briefing-drawer", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-wb-drawer-head", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head fmail-wb-head-top", children: [
            /* @__PURE__ */ jsxs("div", { children: [
              /* @__PURE__ */ jsxs("h3", { className: "fmail-wb-card-title fmail-wb-card-title-row", children: [
                /* @__PURE__ */ jsx(IconBriefing, { size: 16 }),
                /* @__PURE__ */ jsx("span", { children: "\u90AE\u4EF6\u6668\u62A5" })
              ] }),
              /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u672C\u5730\u5373\u65F6\u6C47\u603B\uFF0C\u4E0D\u6D88\u8017\u6A21\u578B\u989D\u5EA6 \xB7 \u81EA\u52A8\u6392\u9664\u5783\u573E\u4E0E\u672A\u5224\u7EA7\u90AE\u4EF6" })
            ] }),
            /* @__PURE__ */ jsx("button", { ref: closeRef, type: "button", className: "fmail-btn fmail-btn-compact", onClick: onClose, children: "\u5173\u95ED" })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-workspace-tabs", role: "tablist", "aria-label": "\u6668\u62A5\u89C6\u56FE\u6A21\u5F0F", children: [
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  role: "tab",
                  "aria-selected": selectedRunId === "live",
                  className: "fmail-workspace-tab",
                  "data-active": selectedRunId === "live" ? "true" : "false",
                  onClick: () => setSelectedRunId("live"),
                  children: "\u5B9E\u65F6\u7A97\u53E3\u9884\u89C8"
                }
              ),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  role: "tab",
                  "aria-selected": selectedRunId !== "live",
                  className: "fmail-workspace-tab",
                  "data-active": selectedRunId !== "live" ? "true" : "false",
                  disabled: history.length === 0,
                  onClick: () => {
                    if (history[0]?.runId) setSelectedRunId(history[0].runId);
                  },
                  children: "\u5F52\u6863\u6279\u6B21"
                }
              )
            ] }),
            /* @__PURE__ */ jsxs(
              "select",
              {
                className: "fmail-wb-select",
                "aria-label": "\u5207\u6362\u5386\u53F2\u6668\u62A5",
                value: selectedRunId,
                onChange: (e) => setSelectedRunId(e.target.value),
                children: [
                  /* @__PURE__ */ jsx("option", { value: "live", children: "\u5B9E\u65F6\u7A97\u53E3\u9884\u89C8" }),
                  history.map((item) => /* @__PURE__ */ jsxs("option", { value: item.runId, children: [
                    item.reportDate,
                    item.batchSeq > 1 ? `\uFF08\u7B2C ${item.batchSeq} \u6279\uFF09` : "",
                    " \xB7 ",
                    item.status === "empty" ? "\u7A7A\u7A97\u53E3" : `${item.counts.total} \u5C01`
                  ] }, item.runId))
                ]
              }
            ),
            /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-btn", "data-variant": "accent", disabled: running, onClick: () => void handleRunPersist(), children: [
              /* @__PURE__ */ jsx(IconSparkles, { size: 13 }),
              /* @__PURE__ */ jsx("span", { children: running ? "\u751F\u6210\u4E2D\u2026" : "\u751F\u6210\u65B0\u4E00\u671F\u6668\u62A5" })
            ] }),
            /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-btn", disabled: !data || data.emptyWindow, onClick: () => void handleSendToChatDraft(), children: [
              /* @__PURE__ */ jsx(IconSend, { size: 13 }),
              /* @__PURE__ */ jsx("span", { children: "\u586B\u5165\u5BF9\u8BDD\u8349\u7A3F\u6DF1\u6316" })
            ] })
          ] }),
          /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: selectedRunId === "live" ? "\u5B9E\u65F6\u7A97\u53E3\u4EC5\u6309\u65F6\u95F4\u8303\u56F4\u5373\u65F6\u9884\u89C8\uFF0C\u4E0D\u63A8\u8FDB\u5F52\u6863\u6E38\u6807\uFF1B\u70B9\u51FB\u300C\u751F\u6210\u65B0\u4E00\u671F\u6668\u62A5\u300D\u624D\u4F1A\u6309\u589E\u91CF\u6E38\u6807\u843D\u6863\u3002" : "\u5F52\u6863\u6279\u6B21\u6309\u589E\u91CF\u6E38\u6807\u8BB0\u5F55\u65B0\u589E\u90AE\u4EF6\u5FEB\u7167\uFF0C\u907F\u514D\u91CD\u590D\u7EDF\u8BA1\u3002" }),
          selectedRunId === "live" ? /* @__PURE__ */ jsx("div", { className: "fmail-batch-actions", children: [24, 72, 168].map((h) => /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "fmail-prio-chip",
              "data-active": sinceHours === h ? "true" : "false",
              onClick: () => setSinceHours(h),
              children: [
                "\u8FD1 ",
                h,
                " \u5C0F\u65F6"
              ]
            },
            h
          )) }) : null
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-wb-drawer-body", children: [
          isHistoricalArchive ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-conflict", role: "status", "data-testid": "fmail-briefing-archive-banner", children: [
            "\u6B63\u5728\u67E5\u770B\u5386\u53F2\u6668\u62A5\u5F52\u6863\uFF08",
            data?.reportDate,
            (data?.batchSeq ?? 1) > 1 ? ` \u7B2C ${data?.batchSeq} \u6279` : "",
            "\uFF09\xB7 \u975E\u4ECA\u65E5\u6700\u65B0\u5FEB\u7167"
          ] }) : null,
          errorText ? /* @__PURE__ */ jsx("div", { className: "fmail-danger-note", role: "alert", children: errorText }) : null,
          handoffFeedback ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card fmail-briefing-handoff", role: "status", "aria-live": "polite", "data-testid": "fmail-briefing-handoff-status", children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-head", children: [
              /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: handoffFeedback.notice }),
              /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
                handoffFeedback.outcome !== "draft" ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => void copyBriefingText(handoffFeedback.text), children: "\u590D\u5236\u6458\u8981" }) : null,
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    "data-variant": "accent",
                    onClick: () => {
                      store.openChatView?.();
                      onClose();
                    },
                    children: "\u524D\u5F80\u4E3B\u5BF9\u8BDD"
                  }
                ),
                /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => setHandoffFeedback(null), children: "\u6536\u8D77" })
              ] })
            ] }),
            handoffFeedback.outcome === "unavailable" ? /* @__PURE__ */ jsx(
              "textarea",
              {
                readOnly: true,
                className: "fmail-wb-textarea",
                "aria-label": "\u5F85\u590D\u5236\u6668\u62A5\u6458\u8981",
                value: handoffFeedback.text,
                onFocus: (e) => e.currentTarget.select?.()
              }
            ) : null
          ] }) : null,
          loading && !data ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-loading", "aria-busy": "true", "aria-label": "\u6B63\u5728\u6574\u7406\u6668\u62A5", children: [
            /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-md" }),
            /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line" }),
            /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-sm" })
          ] }) : data?.emptyWindow ? /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u672C\u7A97\u53E3\u65E0\u65B0\u589E\u6B63\u5E38\u90AE\u4EF6\u3002" }) : data ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card", children: [
              /* @__PURE__ */ jsx("strong", { children: data.headline }),
              /* @__PURE__ */ jsxs("div", { className: "fmail-briefing-kpis", "aria-label": "\u6668\u62A5\u5206\u7EA7\u7EDF\u8BA1", children: [
                /* @__PURE__ */ jsxs("span", { className: "fmail-briefing-kpi", "data-tone": data.counts.p0 > 0 ? "danger" : void 0, children: [
                  "\u7D27\u6025 ",
                  data.counts.p0
                ] }),
                /* @__PURE__ */ jsxs("span", { className: "fmail-briefing-kpi", "data-tone": data.counts.p1 > 0 ? "warn" : void 0, children: [
                  "\u91CD\u8981 ",
                  data.counts.p1
                ] }),
                /* @__PURE__ */ jsxs("span", { className: "fmail-briefing-kpi", children: [
                  "\u666E\u901A ",
                  data.counts.p2
                ] }),
                /* @__PURE__ */ jsxs("span", { className: "fmail-briefing-kpi", "data-tone": data.signals.risk_count > 0 ? "danger" : void 0, children: [
                  "\u98CE\u9669 ",
                  data.signals.risk_count
                ] }),
                /* @__PURE__ */ jsxs("span", { className: "fmail-briefing-kpi", "data-tone": data.signals.gap_count > 0 ? "warn" : void 0, children: [
                  "\u7F3A\u53E3 ",
                  data.signals.gap_count
                ] })
              ] })
            ] }),
            data.promotedP2Risks.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-conflict", children: [
              /* @__PURE__ */ jsx("strong", { children: "\u666E\u901A\u90AE\u4EF6\u9690\u6027\u98CE\u9669\u63D0\u793A\uFF08\u4E0D\u91CD\u590D\u8BA1\u5165\u603B\u6570\uFF09\uFF1A" }),
              /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: data.promotedP2Risks.map((item) => /* @__PURE__ */ jsxs("li", { className: "fmail-wb-item", children: [
                /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-title", children: [
                  item.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09",
                  "\uFF1A",
                  item.risk
                ] }),
                /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => onOpenMessage(item.folderId, item.id), children: "\u67E5\u770B\u539F\u90AE\u4EF6" })
              ] }, item.id)) })
            ] }) : null,
            /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card", "aria-label": "\u6392\u5E8F\u540E\u7684\u884C\u52A8\u9879", children: [
              /* @__PURE__ */ jsxs("h4", { className: "fmail-wb-card-title", children: [
                "\u5EFA\u8BAE\u8DDF\u8FDB\u884C\u52A8\uFF08",
                data.actions.length,
                "\uFF09"
              ] }),
              data.actions.length === 0 ? /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u5F53\u524D\u7A97\u53E3\u672A\u63D0\u53D6\u5230\u660E\u786E\u884C\u52A8\u9879\u3002" }) : /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: data.actions.map((action) => /* @__PURE__ */ jsxs("li", { className: "fmail-wb-item", children: [
                /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
                  /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-title", children: [
                    /* @__PURE__ */ jsx("span", { className: "fmail-prio-badge", "data-prio": action.level, children: formatPriorityLabel(action.level) }),
                    " ",
                    action.title
                  ] }),
                  /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: action.deadlineDisplay.hasConflict ? `\u68C0\u6D4B\u5230\u591A\u53E3\u5F84\u671F\u9650\u51B2\u7A81${(action.deadlineDisplay.conflicts ?? []).flatMap((c) => c.dates ?? []).filter(Boolean).length > 0 ? `\uFF08${(action.deadlineDisplay.conflicts ?? []).flatMap((c) => c.dates ?? []).filter(Boolean).join(" / ")}\uFF09` : ""}\uFF0C\u8BF7\u6838\u5BF9\u539F\u90AE\u4EF6` : action.deadlineDisplay.deadline ? `\u622A\u6B62 ${action.deadlineDisplay.deadline}` : "\u672A\u6807\u6CE8\u660E\u786E\u622A\u6B62\u65E5" })
                ] }),
                /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
                  /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => onOpenMessage(action.folderId, action.messageId), children: "\u67E5\u770B\u539F\u90AE\u4EF6" }),
                  /* @__PURE__ */ jsx(
                    "button",
                    {
                      type: "button",
                      className: "fmail-btn fmail-btn-compact",
                      disabled: convertingId === action.messageId || convertedIds.has(action.messageId),
                      onClick: () => void handleConvertTodo(action),
                      children: convertedIds.has(action.messageId) ? "\u5DF2\u8F6C\u5F85\u529E" : convertingId === action.messageId ? "\u8F6C\u6362\u4E2D\u2026" : "\u8F6C\u5F85\u529E"
                    }
                  )
                ] })
              ] }, action.messageId)) })
            ] }),
            Array.isArray(data.groups) && data.groups.length > 0 || Array.isArray(data.connections) && data.connections.length > 0 ? /* @__PURE__ */ jsxs("details", { className: "fmail-diag-drawer", children: [
              /* @__PURE__ */ jsx("summary", { className: "fmail-diag-summary", children: "\u67E5\u770B\u4E3B\u9898\u5206\u7EC4\u4E0E\u8DE8\u90AE\u4EF6\u5173\u8054" }),
              /* @__PURE__ */ jsxs("div", { className: "fmail-diag-body", children: [
                (data.groups ?? []).map((g, idx) => /* @__PURE__ */ jsxs("div", { className: "fmail-diag-row", children: [
                  /* @__PURE__ */ jsx("span", { children: g.label ?? "\u4E3B\u9898\u5206\u7EC4" }),
                  /* @__PURE__ */ jsx("span", { children: typeof g.count === "number" ? `${g.count} \u5C01` : `${(g.items ?? []).length} \u9879` })
                ] }, g.key ?? idx)),
                (data.connections ?? []).map((c, idx) => /* @__PURE__ */ jsxs("div", { className: "fmail-diag-row", children: [
                  /* @__PURE__ */ jsx("span", { children: c.label ?? "\u5173\u8054" }),
                  /* @__PURE__ */ jsx("span", { children: c.summary ?? "" })
                ] }, idx))
              ] })
            ] }) : null
          ] }) : null,
          commitments.length > 0 ? /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card", "aria-label": "\u672A\u95ED\u73AF\u5916\u53D1\u6D3E\u5355", children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head", children: [
              /* @__PURE__ */ jsxs("h4", { className: "fmail-wb-card-title", children: [
                "\u672A\u95ED\u73AF\u5916\u53D1\u6D3E\u5355\uFF08",
                commitments.length,
                "\uFF09"
              ] }),
              onOpenWaiting ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: () => {
                onClose();
                onOpenWaiting();
              }, children: "\u524D\u5F80\u7B49\u5F85\u4E2D" }) : null
            ] }),
            /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: commitments.slice(0, 5).map((item) => /* @__PURE__ */ jsx("li", { className: "fmail-wb-item", children: /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
              /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-title", children: item.title }),
              /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-meta", children: [
                "\u5DF2\u56DE ",
                item.counts.confirmed,
                "/",
                item.counts.total,
                item.deadlineDate ? ` \xB7 \u622A\u6B62 ${item.deadlineDate}` : ""
              ] })
            ] }) }, item.id)) }),
            commitments.length > 5 ? /* @__PURE__ */ jsxs("p", { className: "fmail-wb-item-meta", children: [
              "\u5176\u4F59 ",
              commitments.length - 5,
              " \u9879\u8BF7\u524D\u5F80\u300C\u7B49\u5F85\u4E2D\u300D\u67E5\u770B\u3002"
            ] }) : null
          ] }) : null
        ] })
      ] })
    }
  );
}

// src/ui/Compose.tsx
var React6 = __toESM(require("react"), 1);

// src/ui/dlp-labels.ts
var DLP_RULE_LABELS = {
  "BUILTIN-PRIVATE-KEY": "\u7591\u4F3C\u79C1\u94A5\u5185\u5BB9",
  "BUILTIN-CLOUD-ACCESS-KEY": "\u7591\u4F3C\u4E91\u670D\u52A1\u5BC6\u94A5",
  "BUILTIN-CREDENTIAL-URL": "\u542B\u51ED\u636E\u7684\u8FDE\u63A5\u5730\u5740",
  "BUILTIN-TOKEN": "\u7591\u4F3C\u8BBF\u95EE\u4EE4\u724C",
  "BUILTIN-ENV-COMMIT": "\u7591\u4F3C\u73AF\u5883\u914D\u7F6E\u63D0\u4EA4",
  "BUILTIN-INTERNAL-ADDRESS": "\u5185\u90E8\u7F51\u7EDC\u5730\u5740",
  "BUILTIN-ABSOLUTE-HOME": "\u672C\u673A\u7528\u6237\u76EE\u5F55\u8DEF\u5F84",
  "BUILTIN-LONG-BASE64": "\u7591\u4F3C\u957F\u7F16\u7801\u51ED\u636E",
  "BUILTIN-ENV-FILE": "\u7591\u4F3C\u73AF\u5883\u914D\u7F6E\u6587\u4EF6",
  "SECRET": "\u7591\u4F3C\u654F\u611F\u51ED\u636E",
  "CREDENTIAL": "\u7591\u4F3C\u8D26\u53F7\u51ED\u636E",
  "PII": "\u7591\u4F3C\u4E2A\u4EBA\u654F\u611F\u4FE1\u606F"
};
function formatDlpRuleLabel(ruleId) {
  return DLP_RULE_LABELS[ruleId] ?? ruleId;
}

// src/ui/RecipientPicker.tsx
var React5 = __toESM(require("react"), 1);

// src/ui/recipient-utils.ts
var EMAIL_DOMAIN_RE = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;
var EMAIL_LOCAL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/u;
function normalizeRecipientAddress(raw) {
  const email = String(raw ?? "").trim().toLowerCase();
  if (!email || email.length > 254 || /\s/u.test(email)) return null;
  const parts = email.split("@");
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith(".") || local.endsWith(".") || local.includes("..") || !EMAIL_LOCAL_RE.test(local)) return null;
  if (!domain || !EMAIL_DOMAIN_RE.test(domain)) return null;
  return email;
}
function parseRecipientInput(raw) {
  const tokens = String(raw ?? "").split(/[\s,;，；]+/u).map((token) => token.trim()).filter(Boolean);
  const valid = [];
  const invalid = [];
  for (const token of tokens) {
    const normalized = normalizeRecipientAddress(token);
    if (normalized) valid.push(normalized);
    else invalid.push(token);
  }
  return { valid, invalid };
}
function mergeRecipientValues(existing, incoming) {
  const seen = new Set(existing.map((a) => String(a ?? "").trim().toLowerCase()));
  const next = [...existing];
  for (const address of incoming) {
    const key = String(address ?? "").trim().toLowerCase();
    if (key && !seen.has(key)) {
      seen.add(key);
      next.push(address);
    }
  }
  return next;
}

// src/ui/RecipientPicker.tsx
var BADGE_LABEL = {
  bound: "\u5DF2\u7ED1\u5B9A",
  cooccurring: "\u5E38\u534F\u4F5C",
  frequent: "\u5E38\u7528"
};
var ORG_LABEL = {
  same_dept: "\u540C\u90E8\u95E8",
  child_dept: "\u4E0B\u7EA7\u90E8\u95E8",
  parent_dept: "\u4E0A\u7EA7\u90E8\u95E8",
  sibling_dept: "\u5E73\u7EA7\u90E8\u95E8",
  none: ""
};
var CHIP_COLLAPSE_THRESHOLD = 4;
var CHIP_PREVIEW_COUNT = 3;
function renderHighlighted(text, ranges) {
  if (!ranges || ranges.length === 0) return text;
  const parts = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(/* @__PURE__ */ jsx("mark", { children: text.slice(start, end) }, `${start}-${end}`));
    cursor = end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}
var RecipientPicker = React5.forwardRef(function RecipientPicker2({
  label,
  values,
  contextEmails,
  otherFieldRecipients = [],
  supportsOab,
  onChange,
  store,
  inputId
}, ref) {
  const [query, setQuery] = React5.useState("");
  const [open, setOpen] = React5.useState(false);
  const [composing, setComposing] = React5.useState(false);
  const [loading, setLoading] = React5.useState(false);
  const [chipsExpanded, setChipsExpanded] = React5.useState(false);
  const [candidates, setCandidates] = React5.useState([]);
  const [activeIndex, setActiveIndex] = React5.useState(0);
  const [error, setError] = React5.useState("");
  const queryRef = React5.useRef(query);
  const inputRef = React5.useRef(null);
  const pickerWrapRef = React5.useRef(null);
  const menuRef = React5.useRef(null);
  const requestSeqRef = React5.useRef(0);
  const blurTimerRef = React5.useRef(null);
  const visibleCandidates = React5.useMemo(() => {
    const selectedKeys = new Set(values.map((v) => String(v ?? "").trim().toLowerCase()));
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const cand of candidates) {
      const key = String(cand.email ?? "").trim().toLowerCase();
      if (!key || seen.has(key) || selectedKeys.has(key)) continue;
      seen.add(key);
      out.push(cand);
    }
    return out;
  }, [candidates, values]);
  React5.useEffect(() => {
    if (activeIndex >= visibleCandidates.length) {
      setActiveIndex(0);
    }
  }, [activeIndex, visibleCandidates.length]);
  const showEmptyHint = open && query.trim() !== "" && !loading && visibleCandidates.length === 0;
  const { style: menuStyle, placement: menuPlacement } = useFixedPopoverStyle(
    open && (visibleCandidates.length > 0 || showEmptyHint),
    pickerWrapRef,
    {
      align: "left",
      minWidth: 200,
      maxWidth: 640,
      maxHeight: 260,
      zIndex: 100,
      gap: 4,
      matchAnchorWidth: true,
      popoverRef: menuRef
    }
  );
  React5.useEffect(() => {
    if (!open) return;
    const activeEl = menuRef.current?.querySelector('[data-active="true"]');
    activeEl?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open]);
  React5.useEffect(() => () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
  }, []);
  const otherFieldMap = React5.useMemo(() => {
    const map = /* @__PURE__ */ new Map();
    for (const entry of otherFieldRecipients) {
      const normalized = normalizeRecipientAddress(entry.email);
      if (normalized && !map.has(normalized)) map.set(normalized, entry.label);
    }
    return map;
  }, [otherFieldRecipients]);
  const commitText = React5.useCallback((raw, showError) => {
    const parsed = parseRecipientInput(raw);
    const duplicatesOther = [];
    const accepted = [];
    for (const email of parsed.valid) {
      const otherLabel = otherFieldMap.get(email);
      if (otherLabel) {
        duplicatesOther.push({ email, label: otherLabel });
      } else {
        accepted.push(email);
      }
    }
    const nextValues = accepted.length > 0 ? mergeRecipientValues(values, accepted) : values;
    if (accepted.length > 0) onChange(nextValues);
    const remainingInvalid = parsed.invalid.join(" ");
    setQuery(remainingInvalid);
    queryRef.current = remainingInvalid;
    if (parsed.invalid.length > 0) {
      if (showError) {
        setError(`\u90AE\u7BB1\u683C\u5F0F\u4E0D\u6B63\u786E\uFF1A${parsed.invalid[0]}`);
        inputRef.current?.focus();
      }
    } else if (duplicatesOther.length > 0) {
      const first = duplicatesOther[0];
      setError(`\u8BE5\u5730\u5740\u5DF2\u5728${first.label}\u4E2D\uFF0C\u65E0\u9700\u91CD\u590D\u6DFB\u52A0`);
      setOpen(false);
    } else {
      setError("");
      setOpen(false);
    }
    return { values: nextValues, invalid: parsed.invalid };
  }, [onChange, otherFieldMap, values]);
  React5.useImperativeHandle(ref, () => ({
    commitPending() {
      return commitText(queryRef.current, true);
    },
    focus() {
      inputRef.current?.focus();
    }
  }), [commitText]);
  const loadSuggestions = React5.useCallback(async (q) => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set("query", q.trim());
      params.set("limit", "20");
      if (contextEmails.length > 0) params.set("context", contextEmails.slice(0, 20).join(","));
      const res = await store.apiFetch(`/contacts/suggest?${params.toString()}`);
      if (seq !== requestSeqRef.current) return;
      if (res.ok) {
        setCandidates(res.data.candidates ?? []);
        setActiveIndex(0);
      }
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [contextEmails, store]);
  React5.useEffect(() => {
    if (!open || composing) return;
    const timer = window.setTimeout(() => {
      void loadSuggestions(query);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [composing, loadSuggestions, open, query]);
  function addAddress(raw) {
    const email = normalizeRecipientAddress(raw);
    if (!email) {
      setError("\u8BF7\u9009\u62E9\u5EFA\u8BAE\u6536\u4EF6\u4EBA\u6216\u8F93\u5165\u5B8C\u6574\u90AE\u7BB1\u5730\u5740");
      return;
    }
    const otherLabel = otherFieldMap.get(email);
    if (otherLabel) {
      setError(`\u8BE5\u5730\u5740\u5DF2\u5728${otherLabel}\u4E2D\uFF0C\u65E0\u9700\u91CD\u590D\u6DFB\u52A0`);
      setOpen(false);
      return;
    }
    if (!values.some((item) => item.trim().toLowerCase() === email)) onChange([...values, email]);
    setQuery("");
    queryRef.current = "";
    setError("");
    setActiveIndex(0);
    setOpen(false);
  }
  function removeAddress(email) {
    onChange(values.filter((item) => item !== email));
    setError("");
  }
  const listboxId = `${inputId}-listbox`;
  const errorId = `${inputId}-error`;
  const safeActiveIndex = activeIndex < visibleCandidates.length ? activeIndex : 0;
  const activeCandidate = open && visibleCandidates[safeActiveIndex] ? visibleCandidates[safeActiveIndex] : null;
  const menuVisible = Boolean(activeCandidate) || showEmptyHint;
  function handleKeyDown(event) {
    if (composing || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" && visibleCandidates.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev + 1) % visibleCandidates.length);
    } else if (event.key === "ArrowUp" && visibleCandidates.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev - 1 + visibleCandidates.length) % visibleCandidates.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (open && visibleCandidates[safeActiveIndex]) {
        addAddress(visibleCandidates[safeActiveIndex].email);
      } else {
        commitText(queryRef.current, true);
      }
    } else if (event.key === "Escape" && menuVisible) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === "Backspace" && query === "" && values.length > 0) {
      removeAddress(values[values.length - 1]);
    }
  }
  function handlePaste(event) {
    const pasted = event.clipboardData?.getData("text") ?? "";
    if (!pasted) return;
    if (/[\s,;，；]/u.test(pasted.trim())) {
      event.preventDefault();
      commitText(queryRef.current ? `${queryRef.current} ${pasted}` : pasted, true);
    }
  }
  const shouldCollapseChips = values.length > CHIP_COLLAPSE_THRESHOLD && !chipsExpanded && !open;
  const visibleValues = shouldCollapseChips ? values.slice(0, CHIP_PREVIEW_COUNT) : values;
  const hiddenCount = values.length - visibleValues.length;
  return /* @__PURE__ */ jsxs("div", { className: "fmail-field-row", children: [
    /* @__PURE__ */ jsx("label", { className: "fmail-field-label", htmlFor: inputId, children: label }),
    /* @__PURE__ */ jsxs("div", { className: "fmail-picker", ref: pickerWrapRef, children: [
      /* @__PURE__ */ jsxs(
        "div",
        {
          className: "fmail-chip-list",
          onClick: (event) => {
            if (event.target === event.currentTarget) inputRef.current?.focus();
          },
          children: [
            visibleValues.map((email) => /* @__PURE__ */ jsxs("span", { className: "fmail-chip", children: [
              /* @__PURE__ */ jsx("span", { className: "fmail-chip-text", title: email, children: email }),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-chip-remove",
                  "aria-label": `\u79FB\u9664 ${email}`,
                  title: `\u79FB\u9664 ${email}`,
                  onClick: () => removeAddress(email),
                  children: /* @__PURE__ */ jsx(IconX, { size: 12 })
                }
              )
            ] }, email)),
            hiddenCount > 0 ? /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-chip-more",
                onClick: () => setChipsExpanded(true),
                children: [
                  "+",
                  hiddenCount,
                  " \u4EBA \xB7 \u5C55\u5F00"
                ]
              }
            ) : values.length > CHIP_COLLAPSE_THRESHOLD && chipsExpanded ? /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-chip-more",
                onClick: () => setChipsExpanded(false),
                children: "\u6536\u8D77"
              }
            ) : null,
            /* @__PURE__ */ jsx(
              "input",
              {
                ref: inputRef,
                id: inputId,
                type: "text",
                className: "fmail-chip-input",
                value: query,
                placeholder: supportsOab === false ? "\u8F93\u5165\u90AE\u7BB1\u6216\u534F\u4F5C\u8054\u7CFB\u4EBA" : "\u8F93\u5165\u59D3\u540D\u3001\u62FC\u97F3\u6216\u90AE\u7BB1",
                autoComplete: "off",
                role: "combobox",
                "aria-haspopup": "listbox",
                "aria-autocomplete": "list",
                "aria-expanded": menuVisible,
                "aria-controls": listboxId,
                "aria-activedescendant": activeCandidate ? `${inputId}-option-${safeActiveIndex}` : void 0,
                "aria-invalid": error ? true : void 0,
                "aria-describedby": error ? errorId : void 0,
                onFocus: () => setOpen(true),
                onBlur: () => {
                  if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
                  blurTimerRef.current = window.setTimeout(() => {
                    blurTimerRef.current = null;
                    if (typeof document !== "undefined" && typeof document.hasFocus === "function" && !document.hasFocus()) {
                      return;
                    }
                    const parsed = parseRecipientInput(queryRef.current);
                    const rawPending = queryRef.current.trim();
                    if (parsed.valid.length > 0 && parsed.invalid.length === 0) {
                      commitText(queryRef.current, false);
                    } else if (parsed.invalid.length > 0 && rawPending.includes("@")) {
                      setError("\u90AE\u7BB1\u683C\u5F0F\u4E0D\u6B63\u786E\uFF0C\u8BF7\u68C0\u67E5\u5730\u5740\u540E\u91CD\u8BD5");
                    } else if (rawPending !== "") {
                      setError("\u672A\u9009\u4E2D\u8054\u7CFB\u4EBA\uFF0C\u8BF7\u4ECE\u5217\u8868\u9009\u62E9\u6216\u8F93\u5165\u5B8C\u6574\u90AE\u7BB1");
                    }
                    setOpen(false);
                  }, 150);
                },
                onChange: (event) => {
                  setQuery(event.target.value);
                  queryRef.current = event.target.value;
                  setError("");
                  setOpen(true);
                },
                onCompositionStart: () => setComposing(true),
                onCompositionEnd: (event) => {
                  setComposing(false);
                  setQuery(event.currentTarget.value);
                  queryRef.current = event.currentTarget.value;
                },
                onKeyDown: handleKeyDown,
                onPaste: handlePaste
              }
            )
          ]
        }
      ),
      activeCandidate ? /* @__PURE__ */ jsx("div", { ref: menuRef, className: "fmail-suggest-menu", style: menuStyle, "data-placement": menuPlacement, id: listboxId, role: "listbox", "aria-label": `${label}\u5019\u9009`, children: visibleCandidates.map((cand, index) => {
        const trimmedName = cand.name?.trim() ?? "";
        const trimmedEmail = cand.email?.trim() ?? "";
        const hasDistinctName = Boolean(trimmedName && trimmedName.toLowerCase() !== trimmedEmail.toLowerCase());
        const tagText = otherFieldMap.has(trimmedEmail.toLowerCase()) ? `\u5DF2\u5728${otherFieldMap.get(trimmedEmail.toLowerCase())}` : cand.badges.map((b) => BADGE_LABEL[b]).filter(Boolean).join(" \xB7 ");
        const metaText = cand.ambiguousName && cand.disambiguationLabel ? cand.disambiguationLabel : ORG_LABEL[cand.orgRelation] || cand.dept;
        const fullTitle = [hasDistinctName ? `${trimmedName} <${trimmedEmail}>` : trimmedEmail, tagText, metaText].filter(Boolean).join(" \xB7 ");
        return /* @__PURE__ */ jsxs(
          "div",
          {
            id: `${inputId}-option-${index}`,
            role: "option",
            "aria-selected": index === safeActiveIndex,
            "data-active": index === safeActiveIndex ? "true" : "false",
            className: "fmail-suggest-item fmail-suggest-item-single",
            title: fullTitle,
            onMouseDown: (event) => {
              event.preventDefault();
              addAddress(cand.email);
            },
            children: [
              /* @__PURE__ */ jsx("span", { className: "fmail-suggest-primary", children: hasDistinctName ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
                /* @__PURE__ */ jsx("strong", { children: renderHighlighted(trimmedName, cand.highlightRanges.name) }),
                /* @__PURE__ */ jsx("span", { className: "fmail-suggest-email", children: renderHighlighted(trimmedEmail, cand.highlightRanges.email) })
              ] }) : /* @__PURE__ */ jsx("strong", { children: renderHighlighted(trimmedEmail, cand.highlightRanges.email) }) }),
              /* @__PURE__ */ jsxs("span", { className: "fmail-suggest-meta", children: [
                otherFieldMap.has(trimmedEmail.toLowerCase()) ? /* @__PURE__ */ jsx("span", { className: "fmail-suggest-tag-existing", children: tagText }) : tagText ? /* @__PURE__ */ jsx("span", { children: tagText }) : null,
                metaText ? /* @__PURE__ */ jsx("span", { children: metaText }) : null
              ] })
            ]
          },
          trimmedEmail.toLowerCase()
        );
      }) }) : showEmptyHint ? /* @__PURE__ */ jsxs("div", { ref: menuRef, className: "fmail-suggest-menu fmail-suggest-empty", style: menuStyle, "data-placement": menuPlacement, role: "status", children: [
        "\u672A\u627E\u5230\u5339\u914D\u8054\u7CFB\u4EBA\uFF0C\u53EF\u76F4\u63A5\u8F93\u5165\u5B8C\u6574\u90AE\u7BB1\u540E\u56DE\u8F66",
        supportsOab === false ? "\uFF08\u5F53\u524D\u4EC5\u8054\u60F3\u6700\u8FD1\u534F\u4F5C\u8054\u7CFB\u4EBA\uFF09" : ""
      ] }) : null,
      error ? /* @__PURE__ */ jsx("div", { className: "fmail-field-error", id: errorId, role: "alert", children: error }) : null
    ] })
  ] });
});

// src/domain/draft-warnings.mjs
var ATTACHMENT_HINT_RE = /附件|附上|请查收|\battached\b|\battachment\b/iu;
function extractDomain(raw) {
  const s = String(raw ?? "").trim().toLowerCase();
  const lt = s.lastIndexOf("<");
  const gt = s.lastIndexOf(">");
  const addr = lt >= 0 && gt > lt ? s.slice(lt + 1, gt).trim() : s;
  const at = addr.lastIndexOf("@");
  if (at < 0) return "";
  return addr.slice(at + 1).trim();
}
function isInternalDomain(domain, internalDomains) {
  if (!domain) return false;
  return internalDomains.some((suffix) => {
    const clean = String(suffix ?? "").trim().toLowerCase().replace(/^\./u, "");
    if (!clean) return false;
    return domain === clean || domain.endsWith(`.${clean}`);
  });
}
function evaluateDraftWarnings({
  to = [],
  cc = [],
  bcc = [],
  subject = "",
  text = "",
  kind = "new",
  hasAttachments = false,
  internalDomains = []
}) {
  const warnings = [];
  const cleanSubject = String(subject ?? "").trim();
  const cleanText = String(text ?? "");
  const allRecipients = [...to, ...cc, ...bcc].map((r) => String(r ?? "").trim()).filter(Boolean);
  if (!cleanSubject) {
    warnings.push({
      code: "EMPTY_SUBJECT",
      severity: "warn",
      message: "\u90AE\u4EF6\u4E3B\u9898\u4E3A\u7A7A\uFF0C\u5EFA\u8BAE\u8865\u5145\u6E05\u6670\u4E3B\u9898\u540E\u518D\u53D1\u9001\u3002"
    });
  }
  if (!hasAttachments && (ATTACHMENT_HINT_RE.test(cleanSubject) || ATTACHMENT_HINT_RE.test(cleanText))) {
    warnings.push({
      code: "MISSING_ATTACHMENT",
      severity: "warn",
      message: "\u6B63\u6587\u6216\u4E3B\u9898\u63D0\u53CA\u201C\u9644\u4EF6\u201D\uFF0C\u5F53\u524D\u5199\u4FE1\u6682\u4E0D\u652F\u6301\u6DFB\u52A0\u9644\u4EF6\uFF0C\u8BF7\u6539\u7528\u4F01\u4E1A\u7F51\u76D8\u94FE\u63A5\u6216\u524D\u5F80\u4F01\u4E1A\u90AE\u7BB1\u7F51\u9875\u7AEF\u53D1\u9001\u3002"
    });
  }
  if (allRecipients.length >= 5) {
    warnings.push({
      code: "LARGE_AUDIENCE",
      severity: "warn",
      message: kind === "reply_all" ? `\u5F53\u524D\u4E3A\u201C\u5168\u90E8\u56DE\u590D\u201D\uFF0C\u5171 ${allRecipients.length} \u4F4D\u6536\u4EF6\u4EBA\uFF0C\u8BF7\u786E\u8BA4\u662F\u5426\u9700\u8981\u5168\u90E8\u6284\u9001\u3002` : `\u6536\u4EF6\u4EBA\u8F83\u591A\uFF08\u5171 ${allRecipients.length} \u4EBA\uFF09\uFF0C\u53D1\u9001\u524D\u8BF7\u590D\u6838\u8303\u56F4\u3002`
    });
  }
  const normalizedInternal = Array.isArray(internalDomains) ? internalDomains.map((d) => String(d ?? "").trim().toLowerCase()).filter(Boolean) : [];
  if (normalizedInternal.length > 0 && allRecipients.length > 0) {
    const externalDomains = [];
    const seen = /* @__PURE__ */ new Set();
    let externalCount = 0;
    for (const addr of allRecipients) {
      const domain = extractDomain(addr);
      if (domain && !isInternalDomain(domain, normalizedInternal)) {
        externalCount += 1;
        if (!seen.has(domain)) {
          seen.add(domain);
          externalDomains.push(domain);
        }
      }
    }
    if (externalCount > 0) {
      warnings.push({
        code: "EXTERNAL_RECIPIENT",
        severity: "warn",
        count: externalCount,
        sampleDomain: externalDomains[0] ?? "",
        message: `\u5305\u542B ${externalCount} \u4F4D\u5916\u90E8\u57DF\u540D\u6536\u4EF6\u4EBA\uFF08\u5982 ${externalDomains[0]}\uFF09\uFF0C\u8BF7\u590D\u6838\u8131\u654F\u4E0E\u6536\u4EF6\u8303\u56F4\u3002`
      });
    }
  }
  return warnings;
}

// src/ui/Compose.tsx
var AUTOSAVE_IDLE_MS = 1e3;
var MAX_DRAFT_BYTES = 262144;
var DRAFT_BACKUP_PREFIX = "fmail_draft_backup:";
function readDraftBackup(draftId) {
  if (!draftId) return null;
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(`${DRAFT_BACKUP_PREFIX}${draftId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.to) || !Array.isArray(parsed.cc) || !Array.isArray(parsed.bcc)) return null;
    return {
      to: parsed.to.map(String),
      cc: parsed.cc.map(String),
      bcc: parsed.bcc.map(String),
      subject: String(parsed.subject ?? ""),
      text: String(parsed.text ?? ""),
      savedAt: String(parsed.savedAt ?? "")
    };
  } catch {
    return null;
  }
}
function writeDraftBackup(draftId, fields) {
  if (!draftId) return;
  try {
    if (typeof sessionStorage === "undefined") return;
    const payload = { ...fields, savedAt: (/* @__PURE__ */ new Date()).toISOString() };
    sessionStorage.setItem(`${DRAFT_BACKUP_PREFIX}${draftId}`, JSON.stringify(payload));
  } catch {
  }
}
function clearDraftBackup(draftId) {
  if (!draftId) return;
  try {
    if (typeof sessionStorage === "undefined") return;
    sessionStorage.removeItem(`${DRAFT_BACKUP_PREFIX}${draftId}`);
  } catch {
  }
}
function renderSafePlainPreview(rawText) {
  const normalized = rawText.replace(/\r\n/gu, "\n");
  const quoteIdx = normalized.indexOf("\n\n---------- ");
  const mainPart = quoteIdx >= 0 ? normalized.slice(0, quoteIdx) : normalized;
  const quotePart = quoteIdx >= 0 ? normalized.slice(quoteIdx + 2) : "";
  const sigIdx = mainPart.indexOf(SIGNATURE_DELIMITER);
  const bodyPart = sigIdx >= 0 ? mainPart.slice(0, sigIdx) : mainPart;
  const sigPart = sigIdx >= 0 ? mainPart.slice(sigIdx + SIGNATURE_DELIMITER.length) : "";
  const paragraphs = bodyPart.split(/\n{2,}/u).filter((p) => p.length > 0);
  return /* @__PURE__ */ jsxs("div", { className: "fmail-compose-preview", "data-testid": "fmail-compose-preview", children: [
    paragraphs.length > 0 ? paragraphs.map((para, idx) => /* @__PURE__ */ jsx("p", { className: "fmail-compose-preview-para", children: para }, idx)) : /* @__PURE__ */ jsx("p", { className: "fmail-compose-preview-empty", children: "\u6682\u65E0\u6B63\u6587\u5185\u5BB9" }),
    sigPart ? /* @__PURE__ */ jsxs("div", { className: "fmail-compose-preview-sig", children: [
      /* @__PURE__ */ jsx("div", { className: "fmail-compose-preview-divider", "aria-hidden": "true" }),
      /* @__PURE__ */ jsx("pre", { className: "fmail-compose-preview-pre", children: sigPart })
    ] }) : null,
    quotePart ? /* @__PURE__ */ jsx("blockquote", { className: "fmail-compose-preview-quote", children: quotePart }) : null
  ] });
}
function estimateUtf8Bytes(input) {
  if (typeof TextEncoder === "function") return new TextEncoder().encode(input).length;
  return input.length * 3;
}
var COMPOSE_TITLE = {
  new: "\u5199\u90AE\u4EF6",
  reply: "\u56DE\u590D\u90AE\u4EF6",
  reply_all: "\u5168\u90E8\u56DE\u590D",
  forward: "\u8F6C\u53D1\u90AE\u4EF6"
};
function fieldsOf(draft) {
  return {
    to: [...draft.to],
    cc: [...draft.cc],
    bcc: [...draft.bcc],
    subject: draft.subject,
    text: draft.text
  };
}
function sameFields(left, right) {
  const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
  return left.subject === right.subject && left.text === right.text && sameList(left.to, right.to) && sameList(left.cc, right.cc) && sameList(left.bcc, right.bcc);
}
function nextIdempotencyKey(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}
function formatSavedTime(ms) {
  return new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}
function saveErrorNotice(code) {
  if (code === "INVALID_INPUT") return "\u4FDD\u5B58\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u6536\u4EF6\u4EBA\u5730\u5740\u6216\u5185\u5BB9\u957F\u5EA6";
  if (code === "STALE_REVISION") return "\u8349\u7A3F\u5DF2\u5728\u522B\u5904\u53D8\u66F4\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u540E\u518D\u7F16\u8F91";
  if (code === "TRANSPORT_UNAVAILABLE" || code === "RATE_LIMITED") return "\u6682\u65F6\u65E0\u6CD5\u8FDE\u63A5\u90AE\u4EF6\u670D\u52A1\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5";
  return "\u4FDD\u5B58\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5";
}
function Compose({
  draft: initialDraft,
  store,
  sessionExpired = false,
  supportsOab,
  panelActive = true,
  hasSiblingModal = false,
  onManageTemplates,
  onClose,
  onJobCreated
}) {
  const [draftId, setDraftId] = React6.useState(initialDraft.draftId);
  const [revision, setRevision] = React6.useState(initialDraft.revision);
  const [to, setTo] = React6.useState(initialDraft.to);
  const [cc, setCc] = React6.useState(initialDraft.cc);
  const [bcc, setBcc] = React6.useState(initialDraft.bcc);
  const [showCc, setShowCc] = React6.useState(initialDraft.cc.length > 0);
  const [showBcc, setShowBcc] = React6.useState(initialDraft.bcc.length > 0);
  const [fullscreen, setFullscreen] = React6.useState(false);
  const [subject, setSubject] = React6.useState(initialDraft.subject);
  const [subjectTouched, setSubjectTouched] = React6.useState(false);
  const [sendAttempted, setSendAttempted] = React6.useState(false);
  const [text, setText] = React6.useState(initialDraft.text);
  const [savedFields, setSavedFields] = React6.useState(() => fieldsOf(initialDraft));
  const [lastSavedLabel, setLastSavedLabel] = React6.useState("");
  const [saving, setSaving] = React6.useState(false);
  const [submitting, setSubmitting] = React6.useState(false);
  const [autoSavePaused, setAutoSavePaused] = React6.useState(false);
  const [attachmentHintDismissed, setAttachmentHintDismissed] = React6.useState(false);
  const [notice, setNotice] = React6.useState("");
  const [noticeTone, setNoticeTone] = React6.useState("idle");
  const [confirmation, setConfirmation] = React6.useState(null);
  const [selectedTemplateId, setSelectedTemplateId] = React6.useState("");
  const [applyingTemplate, setApplyingTemplate] = React6.useState(false);
  const [pendingTemplate, setPendingTemplate] = React6.useState(null);
  const [templateUndo, setTemplateUndo] = React6.useState(null);
  const [templatePreviewMode, setTemplatePreviewMode] = React6.useState("replace");
  const [templatePreviewExpanded, setTemplatePreviewExpanded] = React6.useState(false);
  const [viewMode, setViewMode] = React6.useState("write");
  const [includeSignature, setIncludeSignature] = React6.useState(() => initialDraft.text.includes(SIGNATURE_DELIMITER));
  const [builtinTemplates, setBuiltinTemplates] = React6.useState([]);
  const [customTemplates, setCustomTemplates] = React6.useState([]);
  const templatesLoadedRef = React6.useRef(false);
  const unsavedBackupKey = React6.useMemo(() => {
    const accountId = store.getSnapshot?.()?.bootstrap?.account?.accountId ?? "";
    const scope = String(accountId || initialDraft.from || "default").trim().toLowerCase();
    return `unsaved:${scope || "default"}`;
  }, [initialDraft.from, store]);
  const activeBackupKey = draftId || (initialDraft.kind === "new" ? unsavedBackupKey : "");
  const [pendingBackup, setPendingBackup] = React6.useState(() => {
    const initKey = initialDraft.draftId || (initialDraft.kind === "new" ? unsavedBackupKey : "");
    if (!initKey) return null;
    const existing = readDraftBackup(initKey);
    if (!existing) return null;
    return sameFields(existing, fieldsOf(initialDraft)) ? null : existing;
  });
  const toPickerRef = React6.useRef(null);
  const ccPickerRef = React6.useRef(null);
  const bccPickerRef = React6.useRef(null);
  const panelRef = React6.useRef(null);
  const textareaRef = React6.useRef(null);
  const confirmBackdropRef = React6.useRef(null);
  const dialogRef = React6.useRef(null);
  const cancelButtonRef = React6.useRef(null);
  const lastConfirmRef = React6.useRef(null);
  if (confirmation) lastConfirmRef.current = confirmation;
  const confirmPresence = useAnimatedPresence(Boolean(confirmation), {
    exitMs: 110,
    elementRef: confirmBackdropRef
  });
  const displayConfirmation = confirmation ?? lastConfirmRef.current;
  const mountedRef = React6.useRef(true);
  const initialBodyRef = React6.useRef(initialDraft.text);
  React6.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  React6.useEffect(() => {
    if (initialDraft.to.length === 0) toPickerRef.current?.focus();
    else textareaRef.current?.focus();
  }, []);
  const fields = { to, cc, bcc, subject, text };
  const dirty = !sameFields(fields, savedFields);
  const bodyBytes = estimateUtf8Bytes(subject) + estimateUtf8Bytes(text);
  const overCapacity = bodyBytes > MAX_DRAFT_BYTES;
  const nearCapacity = bodyBytes > MAX_DRAFT_BYTES * 0.8;
  const fromAddress = initialDraft.from || store.getSnapshot?.().bootstrap?.auth?.email || "";
  const signatureText = (store.getSnapshot?.().bootstrap?.settings?.signatureText ?? "").trim();
  const totalRecipients = to.length + cc.length + bcc.length;
  const ensureTemplatesLoaded = React6.useCallback(() => {
    if (templatesLoadedRef.current) return;
    templatesLoadedRef.current = true;
    void store.apiFetch("/templates").then((res) => {
      if (!mountedRef.current) return;
      if (!res.ok) {
        templatesLoadedRef.current = false;
        return;
      }
      const builtins = res.data.builtin ?? (res.data.templates ?? []).map((t) => ({ ...t, source: "builtin" }));
      setBuiltinTemplates(builtins);
      setCustomTemplates(res.data.custom ?? []);
    }).catch(() => {
      templatesLoadedRef.current = false;
    });
  }, [store]);
  const isBlankUnsaved = React6.useCallback((f) => f.to.length === 0 && f.cc.length === 0 && f.bcc.length === 0 && f.subject.trim() === "" && (f.text.trim() === "" || f.text === initialBodyRef.current), []);
  React6.useEffect(() => {
    if (sessionExpired) {
      clearDraftBackup(draftId);
      clearDraftBackup(unsavedBackupKey);
      setPendingBackup(null);
      return;
    }
    if (dirty && !pendingBackup && activeBackupKey) {
      const current = { to, cc, bcc, subject, text };
      if (!draftId && isBlankUnsaved(current)) return;
      writeDraftBackup(activeBackupKey, current);
    }
  }, [activeBackupKey, bcc, cc, dirty, draftId, isBlankUnsaved, pendingBackup, sessionExpired, subject, text, to, unsavedBackupKey]);
  function setStatus(message, tone = "idle") {
    setNotice(message);
    setNoticeTone(tone);
  }
  const saveDraft = React6.useCallback(async (fieldsToSave, silent = false) => {
    if (saving) return { ok: false, code: "BUSY" };
    setSaving(true);
    try {
      let effectiveDraftId = draftId;
      let res;
      if (!effectiveDraftId) {
        res = await store.apiFetch("/drafts", {
          method: "POST",
          body: JSON.stringify({
            kind: initialDraft.kind,
            to: fieldsToSave.to,
            cc: fieldsToSave.cc,
            bcc: fieldsToSave.bcc,
            subject: fieldsToSave.subject,
            text: fieldsToSave.text,
            includeSignature
          })
        });
        if (res.ok && res.data.draftId) {
          effectiveDraftId = res.data.draftId;
          store.setActiveDraftCount?.(Number(store.getSnapshot?.().bootstrap?.activeDraftCount ?? 0) + 1);
        }
      } else {
        res = await store.apiFetch(`/drafts/${encodeURIComponent(effectiveDraftId)}`, {
          method: "PATCH",
          body: JSON.stringify({
            expectedRevision: revision,
            patch: {
              to: fieldsToSave.to,
              cc: fieldsToSave.cc,
              bcc: fieldsToSave.bcc,
              subject: fieldsToSave.subject,
              text: fieldsToSave.text
            }
          })
        });
      }
      if (!mountedRef.current) return { ok: false, code: "UNMOUNTED" };
      if (res.ok) {
        if (!draftId && effectiveDraftId) setDraftId(effectiveDraftId);
        setRevision(res.data.revision);
        setSavedFields({
          to: [...fieldsToSave.to],
          cc: [...fieldsToSave.cc],
          bcc: [...fieldsToSave.bcc],
          subject: fieldsToSave.subject,
          text: fieldsToSave.text
        });
        setLastSavedLabel(formatSavedTime(Date.now()));
        setAutoSavePaused(false);
        clearDraftBackup(unsavedBackupKey);
        if (effectiveDraftId) clearDraftBackup(effectiveDraftId);
        setPendingBackup(null);
        setStatus(silent ? "" : "\u5DF2\u4FDD\u5B58\u8349\u7A3F", silent ? "idle" : "success");
        return { ok: true, draftId: effectiveDraftId, revision: res.data.revision, digest: res.data.draftDigest };
      }
      setAutoSavePaused(true);
      setStatus(saveErrorNotice(res.code), "error");
      return { ok: false, code: res.code };
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, [draftId, includeSignature, initialDraft.kind, revision, saving, store, unsavedBackupKey]);
  React6.useEffect(() => {
    if (autoSavePaused) setAutoSavePaused(false);
  }, [to, cc, bcc, subject, text]);
  React6.useEffect(() => {
    if (!dirty || saving || submitting || sessionExpired || confirmation || pendingTemplate || autoSavePaused) return void 0;
    const snapshot = { to: [...to], cc: [...cc], bcc: [...bcc], subject, text };
    if (!draftId && isBlankUnsaved(snapshot)) return void 0;
    const timer = window.setTimeout(() => {
      void saveDraft(snapshot, true);
    }, AUTOSAVE_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [autoSavePaused, bcc, cc, confirmation, dirty, draftId, isBlankUnsaved, pendingTemplate, saveDraft, saving, sessionExpired, subject, submitting, text, to]);
  function invalidRecipientMessage(invalid) {
    const first = invalid[0] ?? "";
    return `\u8BF7\u68C0\u67E5\u6536\u4EF6\u4EBA\u90AE\u7BB1\u683C\u5F0F${first ? `\uFF1A${first}` : ""}`;
  }
  function collectFieldsFromPickers() {
    const toResult = toPickerRef.current?.commitPending() ?? { values: to, invalid: [] };
    const ccResult = ccPickerRef.current?.commitPending() ?? { values: cc, invalid: [] };
    const bccResult = bccPickerRef.current?.commitPending() ?? { values: bcc, invalid: [] };
    const invalid = [...toResult.invalid, ...ccResult.invalid, ...bccResult.invalid];
    return {
      fieldsToUse: {
        to: toResult.values,
        cc: ccResult.values,
        bcc: bccResult.values,
        subject,
        text
      },
      invalid
    };
  }
  async function handleSaveDraft() {
    if (submitting || saving || sessionExpired) return;
    const collected = collectFieldsFromPickers();
    if (collected.invalid.length > 0) {
      setStatus(invalidRecipientMessage(collected.invalid), "error");
      return;
    }
    setTo(collected.fieldsToUse.to);
    setCc(collected.fieldsToUse.cc);
    setBcc(collected.fieldsToUse.bcc);
    await saveDraft(collected.fieldsToUse, false);
  }
  async function handleCollapse() {
    if (saving || submitting) return;
    const collected = collectFieldsFromPickers();
    if (collected.invalid.length > 0) {
      setStatus(invalidRecipientMessage(collected.invalid), "error");
      return;
    }
    setTo(collected.fieldsToUse.to);
    setCc(collected.fieldsToUse.cc);
    setBcc(collected.fieldsToUse.bcc);
    if (!draftId && isBlankUnsaved(collected.fieldsToUse)) {
      onClose();
      return;
    }
    if (!sameFields(collected.fieldsToUse, savedFields)) {
      const saved = await saveDraft(collected.fieldsToUse, false);
      if (!saved.ok) return;
    }
    store.announce?.("\u8349\u7A3F\u5DF2\u4FDD\u5B58\u81F3\u9876\u680F\u300C\u672C\u5730\u8349\u7A3F\u300D\uFF0C\u53EF\u968F\u65F6\u7EE7\u7EED\u7F16\u8F91");
    onClose();
  }
  async function handleSend() {
    if (submitting || saving || sessionExpired) return;
    setSendAttempted(true);
    const collected = collectFieldsFromPickers();
    const { fieldsToUse: fieldsToSend, invalid } = collected;
    if (invalid.length > 0) {
      setStatus(invalidRecipientMessage(invalid), "error");
      return;
    }
    if (fieldsToSend.to.length === 0 && fieldsToSend.cc.length === 0 && fieldsToSend.bcc.length === 0) {
      setStatus("\u8BF7\u81F3\u5C11\u586B\u5199\u4E00\u4E2A\u6536\u4EF6\u4EBA", "error");
      return;
    }
    if (estimateUtf8Bytes(fieldsToSend.subject) + estimateUtf8Bytes(fieldsToSend.text) > MAX_DRAFT_BYTES) {
      setStatus("\u6B63\u6587\u8D85\u8FC7 256 KB \u4E0A\u9650\uFF0C\u8BF7\u7CBE\u7B80\u540E\u518D\u53D1\u9001\u3002", "error");
      return;
    }
    setTo(fieldsToSend.to);
    setCc(fieldsToSend.cc);
    setBcc(fieldsToSend.bcc);
    setSubmitting(true);
    setStatus("", "idle");
    try {
      const saved = await saveDraft(fieldsToSend, false);
      if (!saved.ok || !saved.draftId) return;
      const targetDraftId = saved.draftId;
      const idempotencyKey = nextIdempotencyKey("idk");
      const res = await store.apiFetch(`/drafts/${encodeURIComponent(targetDraftId)}/send`, {
        method: "POST",
        body: JSON.stringify({
          expectedRevision: saved.revision,
          expectedDigest: saved.digest,
          idempotencyKey
        })
      });
      if (!res.ok) {
        if (res.code === "DLP_BLOCKED") setStatus("\u5185\u5BB9\u547D\u4E2D\u963B\u65AD\u89C4\u5219\uFF0C\u65E0\u6CD5\u53D1\u9001\u3002", "error");
        else if (res.code === "SAFETY_UNAVAILABLE") setStatus("\u5B89\u5168\u68C0\u67E5\u6682\u4E0D\u53EF\u7528\uFF0C\u5DF2\u963B\u65AD\u53D1\u9001\u3002", "error");
        else setStatus("\u5F53\u524D\u65E0\u6CD5\u53D1\u8D77\u53D1\u9001\uFF0C\u8BF7\u68C0\u67E5\u5185\u5BB9\u540E\u91CD\u8BD5\u3002", "error");
        return;
      }
      if (res.data.kind === "confirmation") {
        setConfirmation({
          confirmationId: res.data.confirmationId,
          challenges: res.data.challenges,
          digest: saved.digest
        });
      } else {
        clearDraftBackup(targetDraftId);
        clearDraftBackup(unsavedBackupKey);
        onJobCreated({
          id: res.data.sendJobId,
          state: res.data.state,
          cancelBefore: res.data.cancelBefore,
          draftId: targetDraftId,
          revision: saved.revision,
          errorCode: null,
          subject: fieldsToSend.subject,
          recipientCount: fieldsToSend.to.length + fieldsToSend.cc.length + fieldsToSend.bcc.length
        });
        onClose();
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }
  async function handleConfirmSend() {
    if (!confirmation || submitting) return;
    setSubmitting(true);
    try {
      const idempotencyKey = nextIdempotencyKey("cnf_idk");
      const res = await store.apiFetch(
        `/confirmations/${encodeURIComponent(confirmation.confirmationId)}/confirm`,
        {
          method: "POST",
          body: JSON.stringify({ expectedDigest: confirmation.digest, idempotencyKey })
        }
      );
      if (res.ok) {
        clearDraftBackup(draftId);
        clearDraftBackup(unsavedBackupKey);
        setConfirmation(null);
        onJobCreated({
          id: res.data.sendJobId,
          state: res.data.state,
          cancelBefore: res.data.cancelBefore,
          draftId,
          revision,
          errorCode: null,
          subject,
          recipientCount: totalRecipients
        });
        onClose();
      } else {
        setConfirmation(null);
        setStatus("\u53D1\u9001\u786E\u8BA4\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u53D1\u8D77\u3002", "error");
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }
  async function handleCancelConfirmation() {
    if (!confirmation || submitting) return;
    setSubmitting(true);
    try {
      const res = await store.apiFetch(`/confirmations/${encodeURIComponent(confirmation.confirmationId)}/cancel`, {
        method: "POST",
        body: JSON.stringify({})
      });
      if (!res.ok) {
        setStatus("\u53D6\u6D88\u786E\u8BA4\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002", "error");
        return;
      }
      setConfirmation(null);
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }
  async function handleDiscardDraft() {
    if (submitting || saving) return;
    if (!draftId) {
      clearDraftBackup(unsavedBackupKey);
      setPendingBackup(null);
      onClose();
      return;
    }
    setSubmitting(true);
    try {
      const res = await store.apiFetch(`/drafts/${encodeURIComponent(draftId)}/cancel`, {
        method: "POST",
        body: JSON.stringify({ expectedRevision: revision })
      });
      if (!res.ok) {
        setStatus("\u820D\u5F03\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002", "error");
        return;
      }
      clearDraftBackup(draftId);
      clearDraftBackup(unsavedBackupKey);
      onClose();
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  }
  function handlePanelKeyDown(event) {
    if (confirmation) return;
    if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void handleSaveDraft();
    } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      void handleSaveDraft();
    } else if (event.key === "Escape" && !event.defaultPrevented) {
      event.preventDefault();
      if (pendingTemplate) setPendingTemplate(null);
      else if (fullscreen) setFullscreen(false);
      else void handleCollapse();
    }
  }
  useModalFocus(Boolean(confirmation), dialogRef, cancelButtonRef, () => {
    void handleCancelConfirmation();
  });
  const bootstrapSnap = store.getSnapshot?.().bootstrap;
  const fromDomain = (() => {
    const clean = fromAddress.trim().toLowerCase();
    const at = clean.lastIndexOf("@");
    return at >= 0 ? clean.slice(at + 1).trim().replace(/^\./u, "") : "";
  })();
  const internalDomains = [...new Set([
    ...Array.isArray(bootstrapSnap?.effectiveInternalDomains) ? bootstrapSnap.effectiveInternalDomains : [],
    ...fromDomain ? [fromDomain] : [],
    ...Array.isArray(bootstrapSnap?.settings?.internalDomains) ? bootstrapSnap.settings.internalDomains : []
  ].map((d) => String(d ?? "").trim().toLowerCase().replace(/^\./u, "")).filter(Boolean))];
  const draftWarnings = evaluateDraftWarnings({
    to,
    cc,
    bcc,
    subject,
    text,
    kind: initialDraft.kind,
    hasAttachments: false,
    internalDomains
  }).filter((w) => {
    if (attachmentHintDismissed && w.code === "MISSING_ATTACHMENT") return false;
    if (w.code === "EMPTY_SUBJECT" && !subjectTouched && !sendAttempted) return false;
    return true;
  });
  const escapeStateRef = React6.useRef({
    confirmation: false,
    pendingTemplate: false,
    fullscreen: false,
    panelActive: true,
    hasSiblingModal: false,
    onExitFullscreen: () => {
    },
    onCollapse: () => {
    }
  });
  escapeStateRef.current = {
    confirmation: Boolean(confirmation),
    pendingTemplate: Boolean(pendingTemplate),
    fullscreen,
    panelActive,
    hasSiblingModal,
    onExitFullscreen: () => setFullscreen(false),
    onCollapse: () => {
      void handleCollapse();
    }
  };
  React6.useEffect(() => {
    if (!panelActive || hasSiblingModal || typeof document === "undefined") return void 0;
    const onDocKeyDown = (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const st = escapeStateRef.current;
      if (!st.panelActive || st.hasSiblingModal || st.confirmation || st.pendingTemplate) return;
      const target = event.target;
      if (panelRef.current && target && typeof panelRef.current.contains === "function" && panelRef.current.contains(target)) {
        return;
      }
      if (target && typeof target.closest === "function") {
        if (target.closest('[role="dialog"], .fmail-filter-popover, .fmail-snooze-popover, .fmail-more-menu, .fmail-folder-menu')) return;
        const rootEl = panelRef.current && typeof panelRef.current.closest === "function" ? panelRef.current.closest(".fmail-root") : null;
        if (rootEl && target !== document.body && !rootEl.contains(target)) return;
      }
      event.preventDefault();
      if (st.fullscreen) st.onExitFullscreen();
      else st.onCollapse();
    };
    document.addEventListener("keydown", onDocKeyDown);
    return () => document.removeEventListener("keydown", onDocKeyDown);
  }, [hasSiblingModal, panelActive]);
  async function handleApplyTemplate(templateId) {
    setSelectedTemplateId("");
    if (templateId === "__manage_templates__") {
      onManageTemplates?.();
      return;
    }
    if (!templateId || applyingTemplate) return;
    setTemplatePreviewExpanded(false);
    setApplyingTemplate(true);
    try {
      const res = await store.apiFetch("/templates/apply", {
        method: "POST",
        body: JSON.stringify({
          templateId,
          text,
          includeSignature,
          mode: "preview",
          context: { sender: fromAddress }
        })
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        const allTpls = [...builtinTemplates, ...customTemplates];
        const tplName = allTpls.find((t) => t.id === templateId)?.name ?? "\u529E\u516C\u6A21\u677F";
        const replaceText = typeof res.data.replaceText === "string" ? res.data.replaceText : res.data.text;
        const insertText = typeof res.data.insertText === "string" ? res.data.insertText : "";
        setTemplatePreviewMode(insertText && text.trim() !== "" ? "insert" : "replace");
        setPendingTemplate({
          templateId,
          templateName: tplName,
          replaceText,
          insertText,
          subjectPrefix: res.data.subjectPrefix ?? ""
        });
      } else {
        setStatus("\u52A0\u8F7D\u6A21\u677F\u9884\u89C8\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5", "error");
      }
    } finally {
      if (mountedRef.current) setApplyingTemplate(false);
    }
  }
  function applyPendingTemplateChoice(choice) {
    if (!pendingTemplate) return;
    if (choice === "insert" && !pendingTemplate.insertText) {
      setStatus("\u5F53\u524D\u65E0\u6CD5\u751F\u6210\u63D2\u5165\u7247\u6BB5\uFF0C\u8BF7\u6539\u4E3A\u66FF\u6362\u6B63\u6587\u6216\u91CD\u8BD5", "error");
      return;
    }
    setTemplateUndo({ text, subject });
    if (choice === "replace") {
      setText(pendingTemplate.replaceText);
    } else {
      const snippet = pendingTemplate.insertText;
      const el = textareaRef.current;
      const start = el && typeof el.selectionStart === "number" ? el.selectionStart : null;
      const end = el && typeof el.selectionEnd === "number" ? el.selectionEnd : start;
      const sigIdx = text.indexOf(SIGNATURE_DELIMITER);
      const quoteIdx = text.indexOf("\n\n---------- ");
      const tailCut = [sigIdx, quoteIdx].filter((i) => i >= 0).sort((a, b) => a - b)[0] ?? -1;
      if (start !== null && end !== null && (tailCut < 0 || start <= tailCut)) {
        const before = text.slice(0, start);
        const after = text.slice(end);
        const sepBefore = before && !before.endsWith("\n") ? "\n\n" : "";
        const sepAfter = after && !after.startsWith("\n") ? "\n\n" : "";
        setText(`${before}${sepBefore}${snippet}${sepAfter}${after}`);
      } else if (tailCut >= 0) {
        const head = text.slice(0, tailCut).replace(/\s+$/u, "");
        const tail = text.slice(tailCut);
        setText(head ? `${head}

${snippet}

${tail.replace(/^\n+/u, "")}` : `${snippet}

${tail.replace(/^\n+/u, "")}`);
      } else {
        setText(text.trim() ? `${text.replace(/\s+$/u, "")}

${snippet}` : snippet);
      }
    }
    if (pendingTemplate.subjectPrefix && !subject.startsWith(pendingTemplate.subjectPrefix)) {
      setSubject(`${pendingTemplate.subjectPrefix}${subject}`);
    }
    setPendingTemplate(null);
    setStatus(choice === "replace" ? "\u5DF2\u66FF\u6362\u6B63\u6587\u5E76\u5957\u7528\u6A21\u677F\uFF08\u53EF\u64A4\u9500\uFF09" : "\u5DF2\u63D2\u5165\u529E\u516C\u6A21\u677F\u5185\u5BB9\uFF08\u53EF\u64A4\u9500\uFF09", "success");
  }
  function handleUndoTemplate() {
    if (!templateUndo) return;
    setText(templateUndo.text);
    setSubject(templateUndo.subject);
    setTemplateUndo(null);
    setStatus("\u5DF2\u64A4\u9500\u6A21\u677F\u5957\u7528\uFF0C\u6062\u590D\u539F\u6709\u6B63\u6587", "success");
  }
  function handleToggleSignature(nextChecked) {
    setIncludeSignature(nextChecked);
    if (!signatureText) return;
    setText((prev) => nextChecked ? applySignatureToText(prev, signatureText) : stripSignatureFromText(prev));
  }
  function handleRestoreBackup() {
    if (!pendingBackup) return;
    setTo(pendingBackup.to);
    setCc(pendingBackup.cc);
    setBcc(pendingBackup.bcc);
    if (pendingBackup.cc.length > 0) setShowCc(true);
    if (pendingBackup.bcc.length > 0) setShowBcc(true);
    setSubject(pendingBackup.subject);
    setText(pendingBackup.text);
    setIncludeSignature(pendingBackup.text.includes(SIGNATURE_DELIMITER));
    setPendingBackup(null);
    setStatus("\u5DF2\u6062\u590D\u672C\u5730\u6682\u5B58\u5185\u5BB9", "success");
  }
  const contextEmails = [...to, ...cc];
  const footerTone = notice ? noticeTone : dirty ? "dirty" : "idle";
  const statusText = saving ? "\u6B63\u5728\u4FDD\u5B58\u2026" : notice || (dirty ? "\u6709\u672A\u4FDD\u5B58\u66F4\u6539" : lastSavedLabel ? `\u5DF2\u4FDD\u5B58 \xB7 ${lastSavedLabel}` : "\u8349\u7A3F\u5DF2\u5C31\u7EEA");
  const composeTitle = COMPOSE_TITLE[initialDraft.kind] ?? "\u5199\u90AE\u4EF6";
  const undoDelayMs = Number(store.getSnapshot?.().bootstrap?.settings?.undoDelayMs ?? 4500);
  const undoSecLabel = undoDelayMs > 0 ? `${Number((undoDelayMs / 1e3).toFixed(1))} \u79D2` : "";
  return /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
    /* @__PURE__ */ jsxs(
      "section",
      {
        ref: panelRef,
        className: "fmail-compose-panel",
        "data-fullscreen": fullscreen ? "true" : "false",
        "aria-label": composeTitle,
        onKeyDown: handlePanelKeyDown,
        children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-compose-head", children: [
            /* @__PURE__ */ jsx("div", { className: "fmail-compose-title-group", children: /* @__PURE__ */ jsxs("h2", { className: "fmail-title fmail-title-brand", children: [
              /* @__PURE__ */ jsx(IconCompose, { size: 15 }),
              /* @__PURE__ */ jsx("span", { children: composeTitle })
            ] }) }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-right", children: [
              /* @__PURE__ */ jsxs(
                "select",
                {
                  className: "fmail-wb-select",
                  "aria-label": "\u5957\u7528\u529E\u516C\u6A21\u677F",
                  value: selectedTemplateId,
                  disabled: applyingTemplate || saving || submitting || sessionExpired,
                  onFocus: ensureTemplatesLoaded,
                  onPointerDown: ensureTemplatesLoaded,
                  onChange: (e) => void handleApplyTemplate(e.target.value),
                  children: [
                    /* @__PURE__ */ jsx("option", { value: "", children: "\u529E\u516C\u6A21\u677F\u2026" }),
                    /* @__PURE__ */ jsx("optgroup", { label: "\u5185\u7F6E\u6A21\u677F", children: (builtinTemplates.length > 0 ? builtinTemplates : [
                      { id: "office-standard", name: "\u65E5\u5E38\u6B63\u5F0F\u529E\u516C" },
                      { id: "office-notice", name: "\u901A\u77E5\u4E0E\u63D0\u9192" },
                      { id: "office-minutes", name: "\u4F1A\u8BAE\u7EAA\u8981\u4E0E\u8FDB\u5C55" },
                      { id: "business-formal", name: "\u6B63\u5F0F\u5546\u52A1\u90AE\u4EF6" }
                    ]).map((tpl) => /* @__PURE__ */ jsx("option", { value: tpl.id, children: tpl.name }, tpl.id)) }),
                    customTemplates.length > 0 ? /* @__PURE__ */ jsx("optgroup", { label: "\u81EA\u5B9A\u4E49\u6A21\u677F", children: customTemplates.map((tpl) => /* @__PURE__ */ jsx("option", { value: tpl.id, children: tpl.name }, tpl.id)) }) : null,
                    onManageTemplates ? /* @__PURE__ */ jsx("option", { value: "__manage_templates__", children: "\u7BA1\u7406\u6A21\u677F\u2026" }) : null
                  ]
                }
              ),
              /* @__PURE__ */ jsxs(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact fmail-btn-toolbar fmail-compose-expand-btn",
                  "aria-pressed": fullscreen,
                  onClick: () => setFullscreen((prev) => !prev),
                  children: [
                    fullscreen ? /* @__PURE__ */ jsx(IconMinimize, { size: 13 }) : /* @__PURE__ */ jsx(IconMaximize, { size: 13 }),
                    /* @__PURE__ */ jsx("span", { children: fullscreen ? "\u9000\u51FA\u5168\u5C4F" : "\u5168\u5C4F" })
                  ]
                }
              ),
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact fmail-btn-toolbar", disabled: saving || submitting || sessionExpired, onClick: () => void handleSaveDraft(), children: saving ? "\u4FDD\u5B58\u4E2D\u2026" : "\u4FDD\u5B58\u8349\u7A3F" }),
              /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-btn fmail-btn-compact fmail-btn-toolbar", disabled: saving || submitting, onClick: () => void handleCollapse(), children: [
                /* @__PURE__ */ jsx(IconX, { size: 13 }),
                /* @__PURE__ */ jsx("span", { children: "\u6536\u8D77" })
              ] })
            ] })
          ] }),
          pendingTemplate ? /* @__PURE__ */ jsxs("div", { className: "fmail-compose-hint-bar fmail-compose-tpl-preview", role: "region", "aria-label": "\u6A21\u677F\u5957\u7528\u9884\u89C8", "data-testid": "fmail-template-preview-bar", children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-compose-tpl-head", children: [
              /* @__PURE__ */ jsxs("strong", { children: [
                "\u6A21\u677F\u9884\u89C8\uFF1A\u300C",
                pendingTemplate.templateName,
                "\u300D"
              ] }),
              /* @__PURE__ */ jsxs("span", { className: "fmail-batch-actions", children: [
                pendingTemplate.insertText ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
                  /* @__PURE__ */ jsx(
                    "button",
                    {
                      type: "button",
                      className: "fmail-inline-link",
                      "aria-pressed": templatePreviewMode === "insert",
                      onClick: () => setTemplatePreviewMode("insert"),
                      children: "\u63D2\u5165\u7247\u6BB5\u9884\u89C8"
                    }
                  ),
                  /* @__PURE__ */ jsx(
                    "button",
                    {
                      type: "button",
                      className: "fmail-inline-link",
                      "aria-pressed": templatePreviewMode === "replace",
                      onClick: () => setTemplatePreviewMode("replace"),
                      children: "\u66FF\u6362\u5168\u6587\u9884\u89C8"
                    }
                  )
                ] }) : null,
                /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", "data-variant": "accent", disabled: !pendingTemplate.insertText, onClick: () => applyPendingTemplateChoice("insert"), children: "\u63D2\u5165 / \u8FFD\u52A0" }),
                /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => applyPendingTemplateChoice("replace"), children: "\u66FF\u6362\u6B63\u6587" }),
                /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", "data-variant": "ghost", onClick: () => setPendingTemplate(null), children: "\u53D6\u6D88" })
              ] })
            ] }),
            /* @__PURE__ */ jsx("pre", { className: "fmail-compose-preview-pre", children: (() => {
              const previewBody = templatePreviewMode === "insert" && pendingTemplate.insertText ? pendingTemplate.insertText : pendingTemplate.replaceText;
              if (templatePreviewExpanded || previewBody.length <= 220) return previewBody;
              return `${previewBody.slice(0, 220)}\u2026`;
            })() }),
            (() => {
              const previewBody = templatePreviewMode === "insert" && pendingTemplate.insertText ? pendingTemplate.insertText : pendingTemplate.replaceText;
              if (previewBody.length <= 220) return null;
              return /* @__PURE__ */ jsx("div", { children: /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-inline-link",
                  onClick: () => setTemplatePreviewExpanded((prev) => !prev),
                  children: templatePreviewExpanded ? "\u6536\u8D77\u9884\u89C8" : "\u5C55\u5F00\u5168\u6587\u9884\u89C8"
                }
              ) });
            })()
          ] }) : null,
          templateUndo && !pendingTemplate ? /* @__PURE__ */ jsxs("div", { className: "fmail-compose-hint-bar", role: "status", "data-testid": "fmail-template-undo-bar", children: [
            /* @__PURE__ */ jsx("span", { children: "\u5DF2\u5957\u7528\u529E\u516C\u6A21\u677F\uFF0C\u5982\u9700\u8FD8\u539F\u539F\u6709\u6B63\u6587\u53EF\u7ACB\u5373\u64A4\u9500\u3002" }),
            /* @__PURE__ */ jsxs("span", { className: "fmail-batch-actions", children: [
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: handleUndoTemplate, children: "\u64A4\u9500\u5957\u7528" }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: () => setTemplateUndo(null), children: "\u77E5\u9053\u4E86" })
            ] })
          ] }) : null,
          pendingBackup ? /* @__PURE__ */ jsxs("div", { className: "fmail-compose-hint-bar", role: "status", "data-testid": "fmail-compose-restore-banner", children: [
            /* @__PURE__ */ jsx("span", { children: "\u68C0\u6D4B\u5230\u672A\u540C\u6B65\u7684\u672C\u5730\u6682\u5B58\u8349\u7A3F\uFF0C\u662F\u5426\u6062\u590D\uFF1F" }),
            /* @__PURE__ */ jsxs("span", { className: "fmail-batch-actions", children: [
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: handleRestoreBackup, children: "\u6062\u590D\u672C\u5730\u6682\u5B58" }),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-inline-link",
                  onClick: () => {
                    clearDraftBackup(activeBackupKey);
                    setPendingBackup(null);
                  },
                  children: "\u5FFD\u7565"
                }
              )
            ] })
          ] }) : null,
          draftWarnings.length > 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-warning-banner", role: "status", "data-testid": "fmail-compose-presend-warnings", children: draftWarnings.map((w) => /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-head", children: [
            /* @__PURE__ */ jsxs("span", { children: [
              "\u2022 ",
              w.message
            ] }),
            w.code === "MISSING_ATTACHMENT" ? /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-inline-link",
                onClick: () => setAttachmentHintDismissed(true),
                children: "\u77E5\u9053\u4E86"
              }
            ) : null
          ] }, w.code)) }) : null,
          /* @__PURE__ */ jsxs("div", { className: "fmail-compose-fields", children: [
            fromAddress ? /* @__PURE__ */ jsx("div", { className: "fmail-compose-from-row", children: /* @__PURE__ */ jsxs("span", { className: "fmail-compose-from", children: [
              "\u53D1\u4EF6\u4EBA\uFF1A",
              fromAddress
            ] }) }) : null,
            /* @__PURE__ */ jsx(
              RecipientPicker,
              {
                ref: toPickerRef,
                label: "\u6536\u4EF6\u4EBA",
                inputId: "fmail-to",
                values: to,
                contextEmails,
                otherFieldRecipients: [
                  ...cc.map((email) => ({ email, label: "\u6284\u9001" })),
                  ...bcc.map((email) => ({ email, label: "\u5BC6\u9001" }))
                ],
                supportsOab,
                onChange: setTo,
                store
              }
            ),
            showCc ? /* @__PURE__ */ jsx(
              RecipientPicker,
              {
                ref: ccPickerRef,
                label: "\u6284\u9001",
                inputId: "fmail-cc",
                values: cc,
                contextEmails,
                otherFieldRecipients: [
                  ...to.map((email) => ({ email, label: "\u6536\u4EF6\u4EBA" })),
                  ...bcc.map((email) => ({ email, label: "\u5BC6\u9001" }))
                ],
                supportsOab,
                onChange: setCc,
                store
              }
            ) : null,
            showBcc ? /* @__PURE__ */ jsx(
              RecipientPicker,
              {
                ref: bccPickerRef,
                label: "\u5BC6\u9001",
                inputId: "fmail-bcc",
                values: bcc,
                contextEmails,
                otherFieldRecipients: [
                  ...to.map((email) => ({ email, label: "\u6536\u4EF6\u4EBA" })),
                  ...cc.map((email) => ({ email, label: "\u6284\u9001" }))
                ],
                supportsOab,
                onChange: setBcc,
                store
              }
            ) : null,
            !showCc || !showBcc ? /* @__PURE__ */ jsxs("div", { className: "fmail-cc-toggle-row", children: [
              !showCc ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-link-btn", onClick: () => setShowCc(true), children: "\u6DFB\u52A0\u6284\u9001" }) : null,
              !showBcc ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-link-btn", onClick: () => setShowBcc(true), children: "\u6DFB\u52A0\u5BC6\u9001" }) : null
            ] }) : null,
            /* @__PURE__ */ jsxs("div", { className: "fmail-field-row", children: [
              /* @__PURE__ */ jsx("label", { className: "fmail-field-label", htmlFor: "fmail-subject", children: "\u4E3B\u9898" }),
              /* @__PURE__ */ jsx(
                "input",
                {
                  id: "fmail-subject",
                  type: "text",
                  className: "fmail-input",
                  value: subject,
                  onBlur: () => setSubjectTouched(true),
                  onChange: (event) => {
                    setSubject(event.target.value);
                    if (templateUndo) setTemplateUndo(null);
                    if (pendingTemplate) setPendingTemplate(null);
                  },
                  placeholder: "\u586B\u5199\u90AE\u4EF6\u4E3B\u9898"
                }
              )
            ] })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-compose-mode-bar", children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-workspace-tabs", role: "tablist", "aria-label": "\u6B63\u6587\u7F16\u8F91\u6A21\u5F0F", children: [
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  role: "tab",
                  "aria-selected": viewMode === "write",
                  className: "fmail-workspace-tab",
                  "data-active": viewMode === "write" ? "true" : "false",
                  onClick: () => setViewMode("write"),
                  children: "\u7F16\u8F91"
                }
              ),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  role: "tab",
                  "aria-selected": viewMode === "preview",
                  className: "fmail-workspace-tab",
                  "data-active": viewMode === "preview" ? "true" : "false",
                  onClick: () => setViewMode("preview"),
                  children: "\u9884\u89C8"
                }
              )
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-compose-mode-right", children: [
              /* @__PURE__ */ jsxs("span", { className: "fmail-compose-char-count", "aria-label": "\u6B63\u6587\u5B57\u6570", children: [
                text.length,
                " \u5B57"
              ] }),
              signatureText ? /* @__PURE__ */ jsxs("label", { className: "fmail-compose-sig-toggle", children: [
                /* @__PURE__ */ jsx(
                  "input",
                  {
                    type: "checkbox",
                    checked: includeSignature,
                    onChange: (e) => handleToggleSignature(e.target.checked)
                  }
                ),
                "\u9644\u5E26\u7B7E\u540D"
              ] }) : null
            ] })
          ] }),
          viewMode === "write" ? /* @__PURE__ */ jsx(
            "textarea",
            {
              ref: textareaRef,
              className: "fmail-compose-textarea",
              "aria-label": "\u90AE\u4EF6\u6B63\u6587",
              value: text,
              onChange: (event) => {
                setText(event.target.value);
                if (templateUndo) setTemplateUndo(null);
                if (pendingTemplate) setPendingTemplate(null);
              },
              placeholder: "\u8F93\u5165\u7EAF\u6587\u672C\u6B63\u6587\u2026"
            }
          ) : renderSafePlainPreview(text),
          /* @__PURE__ */ jsxs("div", { className: "fmail-compose-foot", children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-compose-status-group", children: [
              /* @__PURE__ */ jsxs("span", { role: "status", "aria-live": "polite", className: "fmail-compose-status", "data-tone": footerTone, children: [
                /* @__PURE__ */ jsx("span", { className: "fmail-compose-status-dot", "aria-hidden": "true" }),
                statusText
              ] }),
              nearCapacity ? /* @__PURE__ */ jsxs("span", { className: "fmail-compose-capacity", "data-tone": overCapacity ? "danger" : "warn", children: [
                Math.ceil(bodyBytes / 1024),
                " / 256 KB"
              ] }) : null,
              /* @__PURE__ */ jsx("span", { className: "fmail-compose-shortcut-note", children: undoSecLabel ? `\u2318/Ctrl+Enter \u4FDD\u5B58 \xB7 \u53D1\u9001\u540E ${undoSecLabel}\u5185\u53EF\u64A4\u9500` : "\u2318/Ctrl+Enter \u4FDD\u5B58\u8349\u7A3F" })
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-right", children: [
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: saving || submitting || sessionExpired, onClick: () => void handleDiscardDraft(), children: "\u820D\u5F03\u8349\u7A3F" }),
              /* @__PURE__ */ jsxs(
                "button",
                {
                  type: "button",
                  className: "fmail-btn",
                  "data-variant": "primary",
                  title: undoSecLabel ? `\u70B9\u51FB\u53D1\u9001\u540E ${undoSecLabel}\u5185\u53EF\u64A4\u9500\uFF1B\u547D\u4E2D\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u6216\u5B89\u5168\u89C4\u5219\u5C06\u5148\u786E\u8BA4` : "\u547D\u4E2D\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u6216\u5B89\u5168\u89C4\u5219\u5C06\u5148\u786E\u8BA4",
                  disabled: saving || submitting || sessionExpired || overCapacity,
                  onMouseDown: (event) => event.preventDefault(),
                  onClick: () => void handleSend(),
                  children: [
                    /* @__PURE__ */ jsx(IconSend, { size: 13 }),
                    /* @__PURE__ */ jsx("span", { children: "\u53D1\u9001" })
                  ]
                }
              )
            ] })
          ] })
        ]
      }
    ),
    confirmPresence.mounted && displayConfirmation ? /* @__PURE__ */ jsx(
      "div",
      {
        ref: confirmBackdropRef,
        className: "fmail-modal-backdrop",
        "data-motion": confirmPresence.phase,
        role: "dialog",
        "aria-modal": "true",
        "aria-label": "\u53D1\u9001\u524D\u786E\u8BA4",
        onClick: (event) => {
          if (!submitting && event.target === event.currentTarget) void handleCancelConfirmation();
        },
        children: /* @__PURE__ */ jsxs("div", { className: "fmail-modal", "data-motion": confirmPresence.phase, ref: dialogRef, tabIndex: -1, children: [
          /* @__PURE__ */ jsx("div", { className: "fmail-modal-head", children: /* @__PURE__ */ jsx("h3", { className: "fmail-title", children: "\u53D1\u9001\u524D\u8BF7\u786E\u8BA4" }) }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-modal-body", children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-confirm-summary", children: [
              /* @__PURE__ */ jsxs("span", { children: [
                "\u4E3B\u9898\uFF1A",
                /* @__PURE__ */ jsx("strong", { children: subject || "\uFF08\u65E0\u4E3B\u9898\uFF09" })
              ] }),
              /* @__PURE__ */ jsxs("span", { children: [
                "\u6536\u4EF6\u4EBA\uFF1A\u5171 ",
                totalRecipients,
                " \u4F4D\uFF08\u6536\u4EF6 ",
                to.length,
                cc.length > 0 ? ` \xB7 \u6284\u9001 ${cc.length}` : "",
                bcc.length > 0 ? ` \xB7 \u5BC6\u9001 ${bcc.length}` : "",
                "\uFF09"
              ] })
            ] }),
            displayConfirmation.challenges.map((ch, idx) => /* @__PURE__ */ jsx("div", { className: "fmail-banner fmail-confirm-challenge", children: ch.kind === "protected_recipients" ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              /* @__PURE__ */ jsxs("strong", { children: [
                "\u5305\u542B\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\uFF08",
                ch.count ?? ch.matchedAddresses?.length ?? 0,
                " \u4F4D\uFF09"
              ] }),
              /* @__PURE__ */ jsx("span", { children: (ch.matchedAddresses ?? []).join("\u3001") })
            ] }) : /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              /* @__PURE__ */ jsx("strong", { children: "\u5185\u5BB9\u98CE\u9669\u63D0\u9192" }),
              /* @__PURE__ */ jsxs("span", { children: [
                "\u547D\u4E2D\u89C4\u5219\uFF1A",
                (ch.ruleIds ?? []).map(formatDlpRuleLabel).join("\u3001")
              ] }),
              (ch.redactedExcerpts ?? []).length > 0 ? /* @__PURE__ */ jsxs("span", { children: [
                "\u8131\u654F\u6458\u5F55\uFF1A",
                (ch.redactedExcerpts ?? []).join("\uFF1B")
              ] }) : null
            ] }) }, `${ch.kind}-${idx}`))
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-modal-foot", children: [
            /* @__PURE__ */ jsx(
              "button",
              {
                ref: cancelButtonRef,
                type: "button",
                className: "fmail-btn",
                "data-variant": "primary",
                disabled: submitting,
                onClick: () => void handleCancelConfirmation(),
                children: "\u53D6\u6D88\u53D1\u9001"
              }
            ),
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn",
                "data-variant": "danger",
                disabled: submitting,
                onClick: () => void handleConfirmSend(),
                children: "\u786E\u8BA4\u53D1\u9001"
              }
            )
          ] })
        ] })
      }
    ) : null
  ] });
}

// src/ui/ConnectCard.tsx
var React7 = __toESM(require("react"), 1);

// src/ui/types.ts
var SEND_JOB_LABELS = {
  pending_undo: "\u5F85\u53D1\u9001\uFF08\u53EF\u64A4\u9500\uFF09",
  ready: "\u51C6\u5907\u6295\u9012",
  cancelled: "\u5DF2\u53D6\u6D88\u53D1\u9001",
  expired_unsent: "\u5DF2\u8FC7\u671F\u672A\u53D1\u9001",
  sending: "\u6295\u9012\u4E2D",
  failed_known: "\u53D1\u9001\u5931\u8D25\uFF08\u672A\u53D1\u51FA\uFF09",
  sent: "\u5DF2\u4EA4\u90AE\u4EF6\u670D\u52A1\u5668",
  sent_unknown: "\u53D1\u9001\u7ED3\u679C\u5F85\u786E\u8BA4"
};
function authCopyFor(auth, iamDenied) {
  if (iamDenied) {
    return { text: "\u8BF7\u5148\u767B\u5F55\u4F01\u4E1A\u8D26\u53F7\u3002", actionLabel: null, mode: "iam" };
  }
  if (!auth) {
    return { text: "\u6B63\u5728\u68C0\u67E5\u90AE\u7BB1\u8FDE\u63A5\u2026", actionLabel: null, mode: "none" };
  }
  if (auth.state === "authorizing") {
    return { text: "\u5DF2\u6253\u5F00\u767B\u5F55\u7A97\u53E3\uFF0C\u8BF7\u5728\u5B98\u65B9\u9875\u9762\u8F93\u5165\u5BC6\u7801\u5E76\u5B8C\u6210\u9996\u767B\u9A8C\u8BC1\u3002", actionLabel: "\u53D6\u6D88", mode: "none" };
  }
  if (auth.state === "connected") {
    return { text: "\u4F01\u4E1A\u90AE\u7BB1\u5DF2\u8FDE\u63A5\u3002", actionLabel: null, mode: "none" };
  }
  if (auth.state === "needs-login") {
    switch (auth.reason) {
      case "session-expired":
        return { text: "\u90AE\u7BB1\u8FDE\u63A5\u5DF2\u8FC7\u671F\uFF0C\u91CD\u65B0\u9A8C\u8BC1\u540E\u7EE7\u7EED\u3002", actionLabel: "\u91CD\u65B0\u9A8C\u8BC1", mode: "start" };
      case "cancelled":
        return { text: "\u5DF2\u53D6\u6D88\u767B\u5F55\uFF0C\u53EF\u968F\u65F6\u91CD\u65B0\u8FDE\u63A5\u3002", actionLabel: "\u767B\u5F55\u4F01\u4E1A\u90AE\u7BB1", mode: "start" };
      case "timeout":
        return { text: "\u767B\u5F55\u7A97\u53E3\u5DF2\u8D85\u65F6\uFF0C\u8BF7\u91CD\u65B0\u5C1D\u8BD5\u3002", actionLabel: "\u91CD\u65B0\u767B\u5F55", mode: "start" };
      case "network":
        return { text: "\u6682\u65F6\u65E0\u6CD5\u8FDE\u63A5\u4F01\u4E1A\u90AE\u7BB1\uFF0C\u8BF7\u68C0\u67E5\u529E\u516C\u7F51\u7EDC\u6216 VPN \u540E\u91CD\u8BD5\u3002", actionLabel: "\u91CD\u8BD5", mode: "start" };
      case "transport-unavailable":
        return { text: "\u90AE\u7BB1\u8FDE\u63A5\u6821\u9A8C\u6216\u672C\u5730\u4F1A\u8BDD\u4FDD\u5B58\u5931\u8D25\uFF0C\u8BF7\u91CD\u8BD5\uFF1B\u5982\u6301\u7EED\u5931\u8D25\u8BF7\u91CD\u542F\u5E94\u7528\u3002", actionLabel: "\u91CD\u8BD5", mode: "start" };
      default:
        return { text: "\u8FDE\u63A5\u4F01\u4E1A\u90AE\u7BB1\uFF0C\u5F00\u59CB\u67E5\u770B\u4F01\u4E1A\u90AE\u4EF6\u3002", actionLabel: "\u767B\u5F55\u4F01\u4E1A\u90AE\u7BB1", mode: "start" };
    }
  }
  switch (auth.reason) {
    case "config-missing":
      return { text: "\u4F01\u4E1A\u90AE\u7BB1\u8FDE\u63A5\u5C1A\u672A\u914D\u7F6E\u5B8C\u6210\uFF0C\u8BF7\u8054\u7CFB\u7BA1\u7406\u5458\u3002", actionLabel: null, mode: "none" };
    case "email-unmapped":
      return { text: "\u5F53\u524D\u4F01\u4E1A\u8D26\u53F7\u5C1A\u672A\u5173\u8054\u4F01\u4E1A\u90AE\u7BB1\uFF0C\u8BF7\u8054\u7CFB\u7BA1\u7406\u5458\u3002", actionLabel: null, mode: "none" };
    case "account-mismatch":
      return {
        text: "\u5F53\u524D\u8D26\u53F7\u4E0E\u90AE\u7BB1\u5F52\u5C5E\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u4F01\u4E1A\u90AE\u7BB1\uFF1B\u5982\u4ECD\u65E0\u6CD5\u8FDE\u63A5\uFF0C\u8BF7\u8054\u7CFB\u7BA1\u7406\u5458\u6838\u5BF9\u3002",
        actionLabel: "\u91CD\u65B0\u767B\u5F55\u4F01\u4E1A\u90AE\u7BB1",
        mode: "start"
      };
    default:
      return { text: "\u90AE\u7BB1\u8FDE\u63A5\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002", actionLabel: "\u91CD\u8BD5\u72B6\u6001", mode: "refresh" };
  }
}

// src/ui/ConnectCard.tsx
function resolveStatusTone(auth, iamDenied) {
  if (iamDenied) return "neutral";
  if (!auth) return "neutral";
  if (auth.state === "authorizing") return "info";
  if (auth.state === "needs-login") {
    if (auth.reason === "cancelled" || auth.reason === "timeout" || auth.reason === "network" || auth.reason === "session-expired" || auth.reason === "transport-unavailable") {
      return "warn";
    }
    return "neutral";
  }
  if (auth.reason === "account-mismatch") return "danger";
  if (auth.reason === "config-missing" || auth.reason === "email-unmapped") return "warn";
  return "neutral";
}
function BrandMailMark({ authorizing = false }) {
  const gradId = React7.useId();
  return /* @__PURE__ */ jsxs("div", { className: "fmail-auth-brand", "data-authorizing": authorizing ? "true" : void 0, "aria-hidden": "true", children: [
    authorizing ? /* @__PURE__ */ jsx("span", { className: "fmail-auth-brand-pulse" }) : null,
    /* @__PURE__ */ jsxs(
      "svg",
      {
        xmlns: "http://www.w3.org/2000/svg",
        width: "30",
        height: "30",
        viewBox: "0 0 320 320",
        fill: "none",
        className: "fmail-auth-brand-svg",
        children: [
          /* @__PURE__ */ jsx("defs", { children: /* @__PURE__ */ jsxs("linearGradient", { id: gradId, x1: "15%", y1: "10%", x2: "85%", y2: "90%", children: [
            /* @__PURE__ */ jsx("stop", { offset: "0%", style: { stopColor: "var(--dsw-alias-state-business-primary)" } }),
            /* @__PURE__ */ jsx("stop", { offset: "100%", style: { stopColor: "var(--dsw-alias-state-success-primary)" } })
          ] }) }),
          /* @__PURE__ */ jsx(
            "rect",
            {
              x: "34",
              y: "66",
              width: "252",
              height: "188",
              rx: "30",
              stroke: `url(#${gradId})`,
              strokeWidth: "24",
              strokeLinejoin: "round"
            }
          ),
          /* @__PURE__ */ jsx(
            "path",
            {
              d: "M44 90L160 176L276 90",
              stroke: `url(#${gradId})`,
              strokeWidth: "24",
              strokeLinecap: "round",
              strokeLinejoin: "round"
            }
          )
        ]
      }
    )
  ] });
}
function IconStatus({ tone }) {
  if (tone === "info") return /* @__PURE__ */ jsx(IconInfo, { size: 14 });
  if (tone === "danger") return /* @__PURE__ */ jsx(IconXCircle, { size: 14 });
  return /* @__PURE__ */ jsx(IconAlertTriangle, { size: 14 });
}
function ConnectCard({
  initialized,
  auth,
  iamDenied,
  offline,
  headingRef,
  loginButtonRef,
  onStartAuth,
  onCancelAuth,
  onRefresh
}) {
  const [submitting, setSubmitting] = React7.useState(false);
  const mountedRef = React7.useRef(true);
  React7.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  React7.useEffect(() => {
    setSubmitting(false);
  }, [auth?.state, auth?.reason, iamDenied]);
  if (!initialized) {
    return /* @__PURE__ */ jsx("div", { className: "fmail-root fmail-auth-stage", "data-fui-scope": "", children: /* @__PURE__ */ jsxs("div", { className: "fmail-auth-card fmail-auth-card-skeleton", "aria-busy": "true", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-auth-header", children: [
        /* @__PURE__ */ jsx(BrandMailMark, {}),
        /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-title" }),
        /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-sm" })
      ] }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-block" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-btn" }),
      /* @__PURE__ */ jsx("span", { role: "status", "aria-live": "polite", className: "fmail-auth-checking-label", children: "\u6B63\u5728\u68C0\u67E5\u90AE\u7BB1\u8FDE\u63A5\u2026" })
    ] }) });
  }
  const copy = authCopyFor(auth, iamDenied);
  const isInitial = !iamDenied && auth?.state === "needs-login" && (!auth.reason || auth.reason === "initial");
  const isAuthorizing = !iamDenied && auth?.state === "authorizing";
  const showStatusCallout = !isInitial && !isAuthorizing;
  const tone = resolveStatusTone(auth, iamDenied);
  const showIdentity = Boolean(auth?.email && !iamDenied);
  const showTrustFooter = !iamDenied && (auth?.state === "needs-login" || auth?.state === "authorizing");
  const handleStart = () => {
    if (submitting) return;
    setSubmitting(true);
    void Promise.resolve(onStartAuth()).catch(() => {
    }).finally(() => {
      if (mountedRef.current) setSubmitting(false);
    });
  };
  return /* @__PURE__ */ jsx("div", { className: "fmail-root fmail-auth-stage", "data-fui-scope": "", children: /* @__PURE__ */ jsxs("section", { className: "fmail-auth-card", "aria-labelledby": "fmail-connect-heading", children: [
    /* @__PURE__ */ jsxs("header", { className: "fmail-auth-header", children: [
      /* @__PURE__ */ jsx(BrandMailMark, { authorizing: isAuthorizing }),
      /* @__PURE__ */ jsx("h1", { id: "fmail-connect-heading", className: "fmail-auth-title", ref: headingRef, tabIndex: -1, children: "\u8FDE\u63A5\u4F01\u4E1A\u90AE\u7BB1" }),
      isAuthorizing ? /* @__PURE__ */ jsxs("p", { role: "status", "aria-live": "polite", className: "fmail-auth-subtitle fmail-auth-subtitle-live", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-auth-live-dot", "aria-hidden": "true" }),
        /* @__PURE__ */ jsx("span", { children: "\u5DF2\u6253\u5F00\u767B\u5F55\u7A97\u53E3\uFF0C\u6B63\u5728\u7B49\u5F85\u9A8C\u8BC1" }),
        /* @__PURE__ */ jsxs("span", { className: "fmail-sr-only", children: [
          "\u3002",
          copy.text
        ] })
      ] }) : /* @__PURE__ */ jsx(
        "p",
        {
          role: isInitial ? "status" : void 0,
          "aria-live": isInitial ? "polite" : void 0,
          className: "fmail-auth-subtitle",
          children: "\u4F7F\u7528\u5F53\u524D\u4F01\u4E1A\u8EAB\u4EFD\u5B89\u5168\u63A5\u5165\u4E2A\u4EBA\u5DE5\u4F5C\u90AE\u7BB1\u3002"
        }
      )
    ] }),
    showIdentity && auth?.email ? /* @__PURE__ */ jsxs("div", { className: "fmail-auth-identity", "aria-label": "\u5DF2\u81EA\u52A8\u5339\u914D\u7684\u4F01\u4E1A\u90AE\u7BB1\u8D26\u53F7", children: [
      /* @__PURE__ */ jsx("span", { className: "fmail-auth-identity-icon", children: /* @__PURE__ */ jsx(IconMail, { size: 15 }) }),
      /* @__PURE__ */ jsx("span", { className: "fmail-auth-identity-email", children: auth.email }),
      /* @__PURE__ */ jsxs("span", { className: "fmail-auth-identity-tag", children: [
        /* @__PURE__ */ jsx(IconLock, { size: 12 }),
        /* @__PURE__ */ jsx("span", { children: "\u5DF2\u81EA\u52A8\u5339\u914D" })
      ] })
    ] }) : null,
    showStatusCallout ? /* @__PURE__ */ jsxs("div", { className: "fmail-auth-status", "data-tone": tone, role: "status", "aria-live": "polite", children: [
      /* @__PURE__ */ jsx("span", { className: "fmail-auth-status-icon", children: /* @__PURE__ */ jsx(IconStatus, { tone }) }),
      /* @__PURE__ */ jsx("span", { className: "fmail-auth-status-text", children: copy.text })
    ] }) : null,
    isAuthorizing ? /* @__PURE__ */ jsxs("ol", { className: "fmail-auth-steps fmail-auth-steps-horizontal", "aria-label": "\u767B\u5F55\u6B65\u9AA4", children: [
      /* @__PURE__ */ jsxs("li", { className: "fmail-auth-step", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-auth-step-dot", children: "1" }),
        /* @__PURE__ */ jsx("span", { children: "\u6253\u5F00\u5B98\u65B9\u767B\u5F55\u9875" })
      ] }),
      /* @__PURE__ */ jsxs("li", { className: "fmail-auth-step", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-auth-step-dot", children: "2" }),
        /* @__PURE__ */ jsx("span", { children: "\u8EAB\u4EFD\u4E0E\u4E8C\u6B21\u9A8C\u8BC1" })
      ] }),
      /* @__PURE__ */ jsxs("li", { className: "fmail-auth-step", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-auth-step-dot", children: "3" }),
        /* @__PURE__ */ jsx("span", { children: "\u81EA\u52A8\u8FD4\u56DE\u90AE\u7BB1" })
      ] })
    ] }) : null,
    offline ? /* @__PURE__ */ jsxs("p", { role: "status", className: "fmail-offline-note", children: [
      /* @__PURE__ */ jsx(IconWifiOff, { size: 13 }),
      /* @__PURE__ */ jsx("span", { children: "\u5F53\u524D\u7F51\u7EDC\u4E0D\u53EF\u7528\uFF0C\u8FDE\u63A5\u6062\u590D\u540E\u4F1A\u81EA\u52A8\u91CD\u65B0\u68C0\u67E5\u3002" })
    ] }) : null,
    /* @__PURE__ */ jsx("div", { className: "fmail-auth-actions", children: isAuthorizing ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-auth-cta", onClick: onCancelAuth, children: "\u53D6\u6D88" }) : copy.mode === "start" && copy.actionLabel ? /* @__PURE__ */ jsx(
      "button",
      {
        ref: loginButtonRef,
        type: "button",
        className: "fmail-btn fmail-auth-cta",
        "data-variant": "primary",
        disabled: submitting,
        onClick: handleStart,
        children: submitting ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-btn-spinner", "aria-hidden": "true" }),
          /* @__PURE__ */ jsx("span", { children: "\u6B63\u5728\u6253\u5F00\u767B\u5F55\u7A97\u53E3\u2026" })
        ] }) : copy.actionLabel
      }
    ) : copy.mode === "refresh" && copy.actionLabel ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-auth-cta", onClick: onRefresh, children: copy.actionLabel }) : !auth && !iamDenied ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-auth-cta", onClick: onRefresh, children: "\u91CD\u8BD5" }) : null }),
    showTrustFooter && !isAuthorizing ? /* @__PURE__ */ jsxs("footer", { className: "fmail-auth-trust", "aria-label": "\u5B89\u5168\u8BF4\u660E", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-auth-trust-row", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-auth-trust-icon", children: /* @__PURE__ */ jsx(IconShieldCheck, { size: 14 }) }),
        /* @__PURE__ */ jsx("span", { children: "\u90AE\u7BB1\u8D26\u53F7\u7531\u4F01\u4E1A\u8EAB\u4EFD\u81EA\u52A8\u786E\u5B9A\uFF0C\u767B\u5F55\u53EA\u5728\u5B98\u65B9\u9875\u9762\u8FDB\u884C" })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-auth-trust-row", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-auth-trust-icon", children: /* @__PURE__ */ jsx(IconLock, { size: 12 }) }),
        /* @__PURE__ */ jsxs("span", { children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-nowrap", children: "\u5C0F\u539F Work" }),
          " \u4E0D\u8BFB\u53D6\u3001\u4E0D\u4F20\u8F93\u4E5F\u4E0D\u4FDD\u5B58\u4F60\u7684\u90AE\u7BB1\u5BC6\u7801"
        ] })
      ] })
    ] }) : null
  ] }) });
}

// src/ui/DraftsPanel.tsx
var React8 = __toESM(require("react"), 1);
var KIND_LABEL = {
  new: "\u65B0\u90AE\u4EF6",
  reply: "\u56DE\u590D",
  reply_all: "\u5168\u90E8\u56DE\u590D",
  forward: "\u8F6C\u53D1"
};
function formatUpdatedAt(iso) {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? "" : new Date(time).toLocaleString("zh-CN");
}
function DraftsPanel({
  open = true,
  items,
  loading,
  error,
  discardingId = null,
  resolvingId = null,
  onOpen,
  onDiscard,
  onResolveLockedDraft,
  onNewDraft,
  onClose,
  onRetry
}) {
  const [expandedRecipients, setExpandedRecipients] = React8.useState({});
  const [pendingResolve, setPendingResolve] = React8.useState(null);
  const confirmDiscard = useInlineConfirm(6e3);
  const [localResolvingId, setLocalResolvingId] = React8.useState(null);
  const resolveInFlightRef = React8.useRef(null);
  const backdropRef = React8.useRef(null);
  const dialogRef = React8.useRef(null);
  const closeRef = React8.useRef(null);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });
  useModalFocus(open, dialogRef, closeRef, onClose);
  if (!presence.mounted) return null;
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: backdropRef,
      className: "fmail-modal-backdrop",
      "data-motion": presence.phase,
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "\u672C\u5730\u8349\u7A3F\u5217\u8868",
      onClick: (event) => {
        if (event.target === event.currentTarget) onClose();
      },
      children: /* @__PURE__ */ jsxs("div", { className: "fmail-modal fmail-drafts-modal", "data-motion": presence.phase, ref: dialogRef, tabIndex: -1, children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-modal-head", children: [
          /* @__PURE__ */ jsxs("div", { children: [
            /* @__PURE__ */ jsxs("h3", { className: "fmail-title fmail-title-brand", children: [
              /* @__PURE__ */ jsx(IconDrafts, { size: 16 }),
              /* @__PURE__ */ jsx("span", { children: "\u672C\u5730\u8349\u7A3F" })
            ] }),
            /* @__PURE__ */ jsx("p", { className: "fmail-drafts-subtitle", children: "\u6682\u5B58\u4E8E\u672C\u673A\u7684\u672A\u53D1\u9001\u8349\u7A3F\uFF0C\u72EC\u7ACB\u4E8E\u4F01\u4E1A\u90AE\u7BB1\u201C\u8349\u7A3F\u7BB1\u201D\u3002" })
          ] }),
          /* @__PURE__ */ jsx("button", { ref: closeRef, type: "button", className: "fmail-btn", onClick: onClose, children: "\u5173\u95ED" })
        ] }),
        /* @__PURE__ */ jsx("div", { className: "fmail-modal-body", children: loading ? /* @__PURE__ */ jsxs("div", { className: "fmail-drafts-skeleton", "aria-busy": "true", "aria-label": "\u6B63\u5728\u52A0\u8F7D\u8349\u7A3F", children: [
          /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line" }),
          /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line" })
        ] }) : error ? /* @__PURE__ */ jsxs("div", { role: "alert", className: "fmail-danger-note", children: [
          error,
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-inline-action", onClick: onRetry, children: "\u91CD\u8BD5" })
        ] }) : items.length === 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-empty fmail-empty-state", children: [
          /* @__PURE__ */ jsx(IconDrafts, { size: 26, className: "fmail-empty-icon" }),
          /* @__PURE__ */ jsx("span", { children: "\u8FD8\u6CA1\u6709\u53EF\u7EE7\u7EED\u7F16\u8F91\u7684\u672C\u5730\u8349\u7A3F\u3002" }),
          onNewDraft ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", "data-variant": "primary", onClick: onNewDraft, children: "\u5199\u65B0\u90AE\u4EF6" }) : null
        ] }) : /* @__PURE__ */ jsx("ul", { className: "fmail-drafts-list", role: "list", children: items.map((item) => {
          const locked = Boolean(item.lockedByJobId);
          const lockState = item.lockedByJobState ?? null;
          const isUnknownLock = locked && lockState === "sent_unknown";
          const isFailedLock = locked && lockState === "failed_known";
          const canResolveLock = Boolean((isUnknownLock || isFailedLock) && onResolveLockedDraft);
          const lockLabel = lockState === "sent_unknown" ? "\u53D1\u9001\u7ED3\u679C\u5F85\u786E\u8BA4\uFF08\u9700\u4EBA\u5DE5\u5904\u7F6E\uFF09" : lockState === "failed_known" ? "\u4E0A\u6B21\u53D1\u9001\u5931\u8D25\uFF08\u672A\u53D1\u51FA\uFF09" : lockState === "sent" ? "\u5DF2\u53D1\u9001" : "\u53D1\u9001\u5904\u7406\u4E2D";
          const busyDiscard = discardingId === item.draftId || resolvingId === item.draftId || localResolvingId === item.draftId;
          const multiRecipients = Boolean(item.toSummary && /\s等\s\d+\s人/u.test(item.toSummary));
          const recipientsOpen = Boolean(expandedRecipients[item.draftId]);
          const activeConfirm = pendingResolve?.draftId === item.draftId ? pendingResolve.resolution : null;
          return /* @__PURE__ */ jsxs("li", { className: "fmail-draft-row fmail-draft-row-wrap", children: [
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-draft-item",
                disabled: locked || busyDiscard,
                onClick: () => onOpen(item.draftId),
                children: [
                  /* @__PURE__ */ jsxs("span", { className: "fmail-draft-item-head", children: [
                    /* @__PURE__ */ jsx("strong", { children: item.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09" }),
                    /* @__PURE__ */ jsx("span", { className: "fmail-draft-time", children: formatUpdatedAt(item.updatedAt) })
                  ] }),
                  item.snippet ? /* @__PURE__ */ jsx("span", { className: "fmail-draft-snippet", children: item.snippet }) : null,
                  /* @__PURE__ */ jsxs("span", { className: "fmail-draft-meta", children: [
                    /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: KIND_LABEL[item.kind] ?? item.kind }),
                    " ",
                    locked ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": isFailedLock ? "danger" : "warn", children: lockLabel }) : null,
                    item.toSummary ? ` \u81F4\uFF1A${recipientsOpen ? item.toSummary : item.toSummary}` : "",
                    locked ? canResolveLock ? " \xB7 \u53EF\u4EBA\u5DE5\u89E3\u9501\u6216\u6E05\u7406" : " \xB7 \u6682\u4E0D\u53EF\u7F16\u8F91" : " \xB7 \u70B9\u51FB\u7EE7\u7EED\u7F16\u8F91"
                  ] })
                ]
              }
            ),
            /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
              multiRecipients ? /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-inline-link",
                  "aria-expanded": recipientsOpen,
                  onClick: () => setExpandedRecipients((prev) => ({ ...prev, [item.draftId]: !prev[item.draftId] })),
                  children: recipientsOpen ? "\u6536\u8D77\u8BE6\u60C5" : item.toSummary?.match(/等\s\d+\s人/u)?.[0] ?? "\u6536\u4EF6\u4EBA"
                }
              ) : null,
              canResolveLock ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
                isUnknownLock ? /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    disabled: busyDiscard,
                    onClick: () => setPendingResolve({ draftId: item.draftId, resolution: "mark_sent" }),
                    children: "\u6807\u8BB0\u5DF2\u53D1\u9001"
                  }
                ) : null,
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    disabled: busyDiscard,
                    onClick: () => setPendingResolve({ draftId: item.draftId, resolution: "retry_edit" }),
                    children: "\u89E3\u9501\u5E76\u7F16\u8F91"
                  }
                ),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    "data-variant": "ghost",
                    disabled: busyDiscard,
                    onClick: () => setPendingResolve({ draftId: item.draftId, resolution: "discard_draft" }),
                    children: "\u820D\u5F03\u8349\u7A3F"
                  }
                )
              ] }) : null,
              !locked && onDiscard ? confirmDiscard.isArmed(item.draftId) ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    "data-variant": "danger",
                    disabled: busyDiscard,
                    onClick: () => {
                      confirmDiscard.disarm();
                      onDiscard(item);
                    },
                    children: discardingId === item.draftId ? "\u820D\u5F03\u4E2D\u2026" : "\u786E\u8BA4\u820D\u5F03"
                  }
                ),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    disabled: busyDiscard,
                    onClick: () => confirmDiscard.disarm(),
                    children: "\u53D6\u6D88"
                  }
                )
              ] }) : /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  "data-variant": "ghost",
                  disabled: busyDiscard,
                  "aria-label": `\u820D\u5F03\u8349\u7A3F\uFF1A${item.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09"}`,
                  onClick: () => confirmDiscard.arm(item.draftId),
                  children: discardingId === item.draftId ? "\u820D\u5F03\u4E2D\u2026" : "\u820D\u5F03\u8349\u7A3F"
                }
              ) : null
            ] }),
            activeConfirm && onResolveLockedDraft ? /* @__PURE__ */ jsxs("div", { className: "fmail-job-confirm", role: "group", "aria-label": "\u9501\u5B9A\u8349\u7A3F\u5904\u7F6E\u786E\u8BA4", children: [
              /* @__PURE__ */ jsx("span", { children: activeConfirm === "mark_sent" ? "\u8BF7\u786E\u8BA4\u90AE\u4EF6\u5DF2\u5728\u300C\u5DF2\u53D1\u9001\u300D\u6216\u5BF9\u65B9\u5904\u9001\u8FBE\uFF0C\u6807\u8BB0\u540E\u5C06\u5173\u95ED\u8BE5\u4F5C\u4E1A\u3002" : activeConfirm === "discard_draft" ? "\u5C06\u5173\u95ED\u5173\u8054\u4F5C\u4E1A\u5E76\u820D\u5F03\u6B64\u672C\u5730\u8349\u7A3F\u3002" : isFailedLock ? "\u4E0A\u6B21\u6295\u9012\u5DF2\u786E\u8BA4\u672A\u53D1\u51FA\uFF0C\u89E3\u9501\u540E\u53EF\u7EE7\u7EED\u7F16\u8F91\u5E76\u91CD\u65B0\u53D1\u8D77\u53D1\u9001\uFF08\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\uFF09\u3002" : "\u8B66\u793A\uFF1A\u82E5\u539F\u90AE\u4EF6\u5DF2\u53D1\u51FA\uFF0C\u518D\u6B21\u53D1\u9001\u53EF\u80FD\u5BFC\u81F4\u91CD\u590D\u6295\u9012\u3002\u4EC5\u89E3\u9501\u4E0D\u81EA\u52A8\u91CD\u53D1\u3002" }),
              /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    "data-variant": activeConfirm === "discard_draft" ? "danger" : "primary",
                    disabled: busyDiscard,
                    onClick: () => {
                      if (resolveInFlightRef.current) return;
                      resolveInFlightRef.current = item.draftId;
                      setLocalResolvingId(item.draftId);
                      void Promise.resolve(onResolveLockedDraft(item, activeConfirm)).finally(() => {
                        resolveInFlightRef.current = null;
                        setLocalResolvingId(null);
                        setPendingResolve((prev) => prev?.draftId === item.draftId ? null : prev);
                      });
                    },
                    children: busyDiscard ? "\u5904\u7406\u4E2D\u2026" : "\u786E\u8BA4\u6267\u884C"
                  }
                ),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    disabled: busyDiscard,
                    onClick: () => setPendingResolve(null),
                    children: "\u53D6\u6D88"
                  }
                )
              ] })
            ] }) : null
          ] }, item.draftId);
        }) }) })
      ] })
    }
  );
}

// src/ui/FolderPicker.tsx
var React9 = __toESM(require("react"), 1);
function folderLabel(folder) {
  return typeof folder.unreadCount === "number" && folder.unreadCount > 0 ? `${folder.name} (${folder.unreadCount})` : folder.name;
}
function isTrashOrSpam(folder) {
  return folder.role === "spam" || folder.id === "4" || folder.name === "\u5DF2\u5220\u9664";
}
function FolderGlyph({ folder }) {
  if (folder.role === "inbox") return /* @__PURE__ */ jsx(IconInbox, { size: 14, className: "fmail-folder-icon" });
  if (folder.role === "sent") return /* @__PURE__ */ jsx(IconSent, { size: 14, className: "fmail-folder-icon" });
  if (folder.id === "2" || folder.name === "\u8349\u7A3F\u7BB1") return /* @__PURE__ */ jsx(IconDrafts, { size: 14, className: "fmail-folder-icon" });
  if (folder.id === "4" || folder.name === "\u5DF2\u5220\u9664") return /* @__PURE__ */ jsx(IconTrash, { size: 14, className: "fmail-folder-icon" });
  if (folder.role === "spam") return /* @__PURE__ */ jsx(IconSpamShield, { size: 14, className: "fmail-folder-icon" });
  return /* @__PURE__ */ jsx(IconFolder, { size: 14, className: "fmail-folder-icon" });
}
function FolderPicker({ folders, activeFolderId, onSelect }) {
  const [open, setOpen] = React9.useState(false);
  const rootRef = React9.useRef(null);
  const triggerRef = React9.useRef(null);
  const menuRef = React9.useRef(null);
  const listboxId = React9.useId();
  const { style: menuStyle, placement: menuPlacement } = useFixedPopoverStyle(open, triggerRef, {
    align: "left",
    minWidth: 210,
    maxWidth: 320,
    zIndex: 100,
    gap: 4,
    popoverRef: menuRef
  });
  const active = folders.find((folder) => folder.id === activeFolderId) ?? folders[0];
  const options = folders;
  React9.useEffect(() => {
    if (!open) return void 0;
    const timer = window.setTimeout(() => {
      const selected = menuRef.current?.querySelector('[role="option"][aria-selected="true"]');
      const first = menuRef.current?.querySelector('[role="option"]');
      (selected ?? first)?.focus();
    }, 0);
    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);
  function closeAndReturnFocus() {
    setOpen(false);
    triggerRef.current?.focus();
  }
  function onMenuKeyDown(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeAndReturnFocus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const nodes = Array.from(menuRef.current?.querySelectorAll('[role="option"]') ?? []);
    if (nodes.length === 0) return;
    const currentIndex = nodes.indexOf(document.activeElement);
    let nextIndex = 0;
    if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = nodes.length - 1;
    else if (event.key === "ArrowDown") nextIndex = (currentIndex + 1) % nodes.length;
    else nextIndex = (currentIndex - 1 + nodes.length) % nodes.length;
    event.preventDefault();
    nodes[nextIndex]?.focus();
  }
  function choose(folderId) {
    setOpen(false);
    onSelect(folderId);
    triggerRef.current?.focus();
  }
  return /* @__PURE__ */ jsxs("div", { className: "fmail-folder-picker", ref: rootRef, children: [
    /* @__PURE__ */ jsxs(
      "button",
      {
        ref: triggerRef,
        type: "button",
        className: "fmail-btn fmail-folder-trigger",
        "data-open": open ? "true" : "false",
        "aria-haspopup": "listbox",
        "aria-expanded": open,
        "aria-controls": open ? listboxId : void 0,
        onClick: () => setOpen((value) => !value),
        onKeyDown: (event) => {
          if (event.key === "Escape" && open) {
            event.preventDefault();
            closeAndReturnFocus();
          }
        },
        children: [
          /* @__PURE__ */ jsxs("span", { className: "fmail-folder-option-label", children: [
            active ? /* @__PURE__ */ jsx(FolderGlyph, { folder: active }) : /* @__PURE__ */ jsx(IconFolder, { size: 14, className: "fmail-folder-icon" }),
            /* @__PURE__ */ jsx("span", { className: "fmail-folder-trigger-text", children: active ? folderLabel(active) : "\u9009\u62E9\u6587\u4EF6\u5939" })
          ] }),
          /* @__PURE__ */ jsx(IconChevronDown, { size: 12, className: open ? "fmail-folder-chevron fmail-chevron-rotated" : "fmail-folder-chevron" })
        ]
      }
    ),
    open ? /* @__PURE__ */ jsx(
      "div",
      {
        ref: menuRef,
        id: listboxId,
        className: "fmail-folder-menu",
        style: menuStyle,
        "data-placement": menuPlacement,
        role: "listbox",
        "aria-label": "\u9009\u62E9\u6587\u4EF6\u5939",
        onKeyDown: onMenuKeyDown,
        children: options.map((folder, index) => {
          const showDivider = index > 0 && isTrashOrSpam(folder) && !isTrashOrSpam(options[index - 1]);
          const showUnread = typeof folder.unreadCount === "number" && folder.unreadCount > 0;
          const selected = folder.id === activeFolderId;
          const depth = typeof folder.depth === "number" && folder.depth > 0 ? Math.min(4, Math.trunc(folder.depth)) : 0;
          return /* @__PURE__ */ jsxs(React9.Fragment, { children: [
            showDivider ? /* @__PURE__ */ jsx("div", { className: "fmail-folder-divider", role: "separator" }) : null,
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                role: "option",
                "aria-selected": selected,
                className: "fmail-folder-option",
                "data-selected": selected ? "true" : "false",
                style: depth > 0 ? { paddingLeft: `${8 + depth * 14}px` } : void 0,
                onClick: () => choose(folder.id),
                children: [
                  /* @__PURE__ */ jsxs("span", { className: "fmail-folder-option-label", children: [
                    /* @__PURE__ */ jsx(FolderGlyph, { folder }),
                    /* @__PURE__ */ jsx("span", { children: folder.name })
                  ] }),
                  /* @__PURE__ */ jsxs("span", { className: "fmail-folder-option-trailing", children: [
                    showUnread ? /* @__PURE__ */ jsx("span", { className: "fmail-count", children: folder.unreadCount }) : null,
                    selected ? /* @__PURE__ */ jsx(IconCheck, { size: 12, className: "fmail-folder-check" }) : null
                  ] })
                ]
              }
            )
          ] }, folder.id);
        })
      }
    ) : null
  ] });
}

// src/ui/GlobalSearchModal.tsx
var React10 = __toESM(require("react"), 1);
function formatSearchTime(iso) {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const d = new Date(ts);
  const now = /* @__PURE__ */ new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const hhmm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return hhmm;
  const sameYear = d.getFullYear() === now.getFullYear();
  if (sameYear) {
    return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${hhmm}`;
  }
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}
function highlightSearchText(text, query) {
  const needle = query.trim();
  if (!needle || !text) return text;
  const lower = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts = [];
  let cursor = 0;
  while (cursor < text.length) {
    const idx = lower.indexOf(lowerNeedle, cursor);
    if (idx < 0) {
      parts.push(text.slice(cursor));
      break;
    }
    if (idx > cursor) parts.push(text.slice(cursor, idx));
    parts.push(/* @__PURE__ */ jsx("mark", { className: "fmail-match-mark", children: text.slice(idx, idx + needle.length) }, idx));
    cursor = idx + needle.length;
  }
  return parts;
}
var MAX_RECENT_SEARCHES = 6;
var recentSearchesMemory = [];
function clearRecentGlobalSearches() {
  recentSearchesMemory = [];
}
function recordRecentSearch(raw) {
  const clean = raw.trim();
  if (!clean) return recentSearchesMemory;
  recentSearchesMemory = [clean, ...recentSearchesMemory.filter((item) => item !== clean)].slice(0, MAX_RECENT_SEARCHES);
  return recentSearchesMemory;
}
function GlobalSearchModal({
  open,
  store,
  initialQuery = "",
  onClose,
  onOpenMessage,
  onOpenTodos,
  onOpenKnowledge
}) {
  const [query, setQuery] = React10.useState("");
  const [scope, setScope] = React10.useState("all");
  const [unreadOnly, setUnreadOnly] = React10.useState(false);
  const [hasAttachment, setHasAttachment] = React10.useState(false);
  const [priority, setPriority] = React10.useState("");
  const [direction, setDirection] = React10.useState("");
  const [triageState, setTriageState] = React10.useState("");
  const [showAdvanced, setShowAdvanced] = React10.useState(false);
  const [sender, setSender] = React10.useState("");
  const [since, setSince] = React10.useState("");
  const [until, setUntil] = React10.useState("");
  const [result, setResult] = React10.useState(null);
  const [errorText, setErrorText] = React10.useState("");
  const [loading, setLoading] = React10.useState(false);
  const [activeIndex, setActiveIndex] = React10.useState(0);
  const [recentList, setRecentList] = React10.useState(recentSearchesMemory);
  const backdropRef = React10.useRef(null);
  const dialogRef = React10.useRef(null);
  const inputRef = React10.useRef(null);
  const activeOptionRef = React10.useRef(null);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });
  useModalFocus(open, dialogRef, inputRef, onClose);
  React10.useEffect(() => {
    if (!open) return;
    setRecentList(recentSearchesMemory);
    if (initialQuery.trim()) setQuery(initialQuery.trim());
  }, [initialQuery, open]);
  const showMailFilters = scope === "all" || scope === "mail";
  const hasFilters = showMailFilters && (unreadOnly || hasAttachment || priority !== "" || direction !== "" || triageState !== "" || sender.trim() !== "" || since !== "" || until !== "");
  React10.useEffect(() => {
    if (!open) return void 0;
    const trimmed = query.trim();
    if (!trimmed && !hasFilters) {
      setResult(null);
      setErrorText("");
      setActiveIndex(0);
      return void 0;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setErrorText("");
      try {
        const params = new URLSearchParams({ scope, limit: "12" });
        if (trimmed) params.set("q", trimmed);
        if (showMailFilters) {
          if (unreadOnly) params.set("unreadOnly", "1");
          if (hasAttachment) params.set("hasAttachment", "1");
          if (priority) params.set("priority", priority);
          if (direction) params.set("direction", direction);
          if (triageState) params.set("triageState", triageState);
          if (sender.trim()) params.set("sender", sender.trim());
          if (since) params.set("since", since);
          if (until) params.set("until", until);
        }
        const res = await store.apiFetch(`/search?${params.toString()}`);
        if (cancelled) return;
        if (res.ok) {
          setResult(res.data);
          setActiveIndex(0);
        } else {
          setResult(null);
          setErrorText("\u5168\u5C40\u68C0\u7D22\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [direction, hasAttachment, hasFilters, open, priority, query, scope, sender, showMailFilters, since, store, triageState, unreadOnly, until]);
  React10.useEffect(() => {
    if (open) activeOptionRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open]);
  const flatEntries = React10.useMemo(() => {
    if (!result) return [];
    const list = [];
    for (const m of result.mail) list.push({ kind: "mail", id: m.id, folderId: m.folderId });
    for (const t of result.todos) list.push({ kind: "todo", id: t.id });
    for (const k of result.knowledge) list.push({ kind: "knowledge", id: k.id });
    return list;
  }, [result]);
  const openEntry = (entry) => {
    if (!entry) return;
    if (query.trim()) setRecentList(recordRecentSearch(query));
    if (entry.kind === "mail") onOpenMessage(entry.folderId ?? "", entry.id);
    else if (entry.kind === "todo") onOpenTodos();
    else onOpenKnowledge();
    onClose();
  };
  const handleKeyDown = (event) => {
    if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
    if (event.key === "ArrowDown" && flatEntries.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % flatEntries.length);
    } else if (event.key === "ArrowUp" && flatEntries.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + flatEntries.length) % flatEntries.length);
    } else if (event.key === "Enter" && flatEntries[activeIndex]) {
      const target = event.target;
      if (target?.tagName?.toLowerCase() === "button") return;
      event.preventDefault();
      openEntry(flatEntries[activeIndex]);
    }
  };
  if (!presence.mounted) return null;
  let mailOffset = 0;
  const todoOffset = result ? result.mail.length : 0;
  const knowledgeOffset = result ? result.mail.length + result.todos.length : 0;
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: backdropRef,
      className: "fmail-modal-backdrop",
      "data-align": "top",
      "data-motion": presence.phase,
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "\u5168\u5C40\u68C0\u7D22",
      onClick: (e) => {
        if (e.target === e.currentTarget) onClose();
      },
      children: /* @__PURE__ */ jsxs(
        "div",
        {
          className: "fmail-modal fmail-search-modal",
          "data-motion": presence.phase,
          ref: dialogRef,
          tabIndex: -1,
          "data-testid": "fmail-global-search-modal",
          onKeyDown: handleKeyDown,
          children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-modal-head fmail-modal-head-stack", children: [
              /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head", children: [
                /* @__PURE__ */ jsxs("h3", { className: "fmail-wb-card-title fmail-wb-card-title-row", children: [
                  /* @__PURE__ */ jsx(IconSearch, { size: 15 }),
                  /* @__PURE__ */ jsx("span", { children: "\u5168\u5C40\u68C0\u7D22\uFF08\u90AE\u4EF6 \xB7 \u5F85\u529E \xB7 \u77E5\u8BC6\uFF09" })
                ] }),
                /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: onClose, children: "\u5173\u95ED" })
              ] }),
              /* @__PURE__ */ jsxs("div", { className: "fmail-search-box", children: [
                /* @__PURE__ */ jsx(IconSearch, { size: 13, className: "fmail-search-icon" }),
                /* @__PURE__ */ jsx(
                  "input",
                  {
                    ref: inputRef,
                    type: "search",
                    className: "fmail-search-input",
                    placeholder: "\u641C\u7D22\u90AE\u4EF6\u3001\u5F85\u529E\u6216\u77E5\u8BC6\u2026",
                    "aria-label": "\u5168\u5C40\u68C0\u7D22\u5173\u952E\u8BCD",
                    value: query,
                    maxLength: 100,
                    onChange: (e) => setQuery(e.target.value)
                  }
                ),
                query ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-search-clear", "aria-label": "\u6E05\u7A7A\u68C0\u7D22\u8BCD", onClick: () => setQuery(""), children: "\xD7" }) : null
              ] }),
              /* @__PURE__ */ jsxs("div", { className: "fmail-search-controls", children: [
                /* @__PURE__ */ jsx("div", { className: "fmail-workspace-tabs", role: "tablist", "aria-label": "\u68C0\u7D22\u8303\u56F4", children: [
                  ["all", "\u5168\u90E8"],
                  ["mail", "\u90AE\u4EF6"],
                  ["todo", "\u5F85\u529E"],
                  ["knowledge", "\u77E5\u8BC6"]
                ].map(([key, label]) => /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    role: "tab",
                    "aria-selected": scope === key,
                    className: "fmail-workspace-tab",
                    "data-active": scope === key ? "true" : "false",
                    onClick: () => setScope(key),
                    children: label
                  },
                  key
                )) }),
                showMailFilters ? /* @__PURE__ */ jsxs("div", { className: "fmail-list-filter-pills", role: "group", "aria-label": "\u5FEB\u6377\u68C0\u7D22\u7B5B\u9009", children: [
                  /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-prio-chip", "data-active": unreadOnly ? "true" : "false", onClick: () => setUnreadOnly((v) => !v), children: "\u672A\u8BFB" }),
                  /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-prio-chip", "data-active": hasAttachment ? "true" : "false", onClick: () => setHasAttachment((v) => !v), children: "\u6709\u9644\u4EF6" }),
                  /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-prio-chip", "data-active": priority === "P0" ? "true" : "false", onClick: () => setPriority((v) => v === "P0" ? "" : "P0"), children: "\u7D27\u6025" }),
                  /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-prio-chip", "data-active": priority === "P1" ? "true" : "false", onClick: () => setPriority((v) => v === "P1" ? "" : "P1"), children: "\u91CD\u8981" }),
                  /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-prio-chip", "data-active": direction === "inbound" ? "true" : "false", onClick: () => setDirection((v) => v === "inbound" ? "" : "inbound"), children: "\u6765\u4FE1" }),
                  /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-prio-chip", "data-active": direction === "outbound" ? "true" : "false", onClick: () => setDirection((v) => v === "outbound" ? "" : "outbound"), children: "\u5DF2\u53D1\u9001" }),
                  /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-prio-chip", "data-active": triageState === "open" ? "true" : "false", onClick: () => setTriageState((v) => v === "open" ? "" : "open"), children: "\u5F85\u5904\u7406" }),
                  /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-prio-chip", "data-active": triageState === "archived" ? "true" : "false", onClick: () => setTriageState((v) => v === "archived" ? "" : "archived"), children: "\u5DF2\u5F52\u6863" }),
                  /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", "aria-expanded": showAdvanced, onClick: () => setShowAdvanced((v) => !v), children: showAdvanced ? "\u6536\u8D77\u9AD8\u7EA7" : "\u9AD8\u7EA7\u7B5B\u9009" }),
                  hasFilters || query.trim() !== "" ? /* @__PURE__ */ jsx(
                    "button",
                    {
                      type: "button",
                      className: "fmail-inline-link",
                      onClick: () => {
                        setQuery("");
                        setUnreadOnly(false);
                        setHasAttachment(false);
                        setPriority("");
                        setDirection("");
                        setTriageState("");
                        setSender("");
                        setSince("");
                        setUntil("");
                      },
                      children: "\u6E05\u7A7A\u7B5B\u9009"
                    }
                  ) : null
                ] }) : null
              ] }),
              /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u652F\u6301\u5FEB\u6377\u7B5B\u9009\u6216\u8BED\u6CD5\u53C2\u8003\uFF1Afrom: / has:attachment / is:unread / p:0 / after:YYYY-MM-DD" }),
              showMailFilters && showAdvanced ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-form", "data-testid": "fmail-search-advanced", children: [
                /* @__PURE__ */ jsx(
                  "input",
                  {
                    type: "text",
                    className: "fmail-wb-input",
                    placeholder: "\u53D1\u4EF6\u4EBA\u5173\u952E\u8BCD\u6216\u90AE\u7BB1",
                    "aria-label": "\u53D1\u4EF6\u4EBA\u7B5B\u9009",
                    value: sender,
                    onChange: (e) => setSender(e.target.value)
                  }
                ),
                /* @__PURE__ */ jsx(
                  "input",
                  {
                    type: "date",
                    className: "fmail-wb-input",
                    "aria-label": "\u5F00\u59CB\u65E5\u671F",
                    value: since,
                    onChange: (e) => setSince(e.target.value)
                  }
                ),
                /* @__PURE__ */ jsx(
                  "input",
                  {
                    type: "date",
                    className: "fmail-wb-input",
                    "aria-label": "\u7ED3\u675F\u65E5\u671F",
                    value: until,
                    onChange: (e) => setUntil(e.target.value)
                  }
                )
              ] }) : null
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-modal-body", children: [
              !query.trim() && !hasFilters && recentList.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-list-filter-pills", "aria-label": "\u6700\u8FD1\u68C0\u7D22", children: [
                /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: "\u6700\u8FD1\uFF1A" }),
                recentList.map((term) => /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-prio-chip", onClick: () => setQuery(term), children: term }, term)),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-inline-link",
                    onClick: () => {
                      clearRecentGlobalSearches();
                      setRecentList([]);
                    },
                    children: "\u6E05\u7A7A\u5386\u53F2"
                  }
                )
              ] }) : null,
              errorText ? /* @__PURE__ */ jsx("div", { className: "fmail-danger-note", role: "alert", children: errorText }) : null,
              loading ? /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u68C0\u7D22\u4E2D\u2026" }) : null,
              result ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-scroll fmail-search-results", role: "listbox", "aria-label": "\u68C0\u7D22\u7ED3\u679C", children: [
                /* @__PURE__ */ jsx("div", { className: "fmail-wb-item-meta", children: "\u672C\u5730\u5168\u6587\u68C0\u7D22 \xB7 \u2191\u2193 \u9009\u62E9 \xB7 Enter \u6253\u5F00" }),
                result.mail.length > 0 ? /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "presentation", children: result.mail.map((m, idx) => {
                  const isActive = activeIndex === mailOffset + idx;
                  const excerpt = m.excerpt || m.snippet || "";
                  const timeLabel = formatSearchTime(m.receivedAt);
                  const peerLabel = m.direction === "outbound" && m.toSummary ? `\u81F4\uFF1A${m.toSummary}` : m.from.name || m.from.email;
                  return /* @__PURE__ */ jsx("li", { role: "presentation", children: /* @__PURE__ */ jsx(
                    "button",
                    {
                      ref: isActive ? (el) => {
                        activeOptionRef.current = el;
                      } : void 0,
                      type: "button",
                      role: "option",
                      "aria-selected": isActive,
                      className: "fmail-wb-item fmail-wb-item-clickable",
                      "data-active": isActive ? "true" : "false",
                      onClick: () => openEntry({ kind: "mail", id: m.id, folderId: m.folderId }),
                      children: /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
                        /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-title", children: [
                          m.priority === "P0" || m.priority === "P1" ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
                            /* @__PURE__ */ jsx("span", { className: "fmail-prio-badge", "data-prio": m.priority, children: formatPriorityLabel(m.priority) }),
                            " "
                          ] }) : null,
                          m.direction === "outbound" ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: "\u5DF2\u53D1\u9001" }) : null,
                          " ",
                          highlightSearchText(m.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09", query)
                        ] }),
                        /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: [peerLabel, timeLabel, m.hasAttachment ? "\u542B\u9644\u4EF6" : ""].filter(Boolean).join(" \xB7 ") }),
                        excerpt ? /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta fmail-search-excerpt", children: highlightSearchText(excerpt, query) }) : null
                      ] })
                    }
                  ) }, m.id);
                }) }) : null,
                result.todos.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card", children: [
                  /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head", children: [
                    /* @__PURE__ */ jsxs("strong", { className: "fmail-wb-item-meta", children: [
                      "\u5339\u914D\u5F85\u529E\uFF08",
                      result.todos.length,
                      "\uFF09"
                    ] }),
                    /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: () => {
                      onOpenTodos();
                      onClose();
                    }, children: "\u67E5\u770B\u5168\u90E8" })
                  ] }),
                  /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "presentation", children: result.todos.map((t, idx) => {
                    const isActive = activeIndex === todoOffset + idx;
                    return /* @__PURE__ */ jsx("li", { role: "presentation", children: /* @__PURE__ */ jsxs(
                      "button",
                      {
                        ref: isActive ? (el) => {
                          activeOptionRef.current = el;
                        } : void 0,
                        type: "button",
                        role: "option",
                        "aria-selected": isActive,
                        className: "fmail-wb-item fmail-wb-item-clickable",
                        "data-active": isActive ? "true" : "false",
                        onClick: () => openEntry({ kind: "todo", id: t.id }),
                        children: [
                          /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-title", children: t.title }),
                          t.dueDate ? /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-meta", children: [
                            "\u622A\u6B62 ",
                            t.dueDate
                          ] }) : null
                        ]
                      }
                    ) }, t.id);
                  }) })
                ] }) : null,
                result.knowledge.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card", children: [
                  /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head", children: [
                    /* @__PURE__ */ jsxs("strong", { className: "fmail-wb-item-meta", children: [
                      "\u5339\u914D\u77E5\u8BC6\uFF08",
                      result.knowledge.length,
                      "\uFF09"
                    ] }),
                    /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: () => {
                      onOpenKnowledge();
                      onClose();
                    }, children: "\u67E5\u770B\u5168\u90E8" })
                  ] }),
                  /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "presentation", children: result.knowledge.map((k, idx) => {
                    const isActive = activeIndex === knowledgeOffset + idx;
                    return /* @__PURE__ */ jsx("li", { role: "presentation", children: /* @__PURE__ */ jsx(
                      "button",
                      {
                        ref: isActive ? (el) => {
                          activeOptionRef.current = el;
                        } : void 0,
                        type: "button",
                        role: "option",
                        "aria-selected": isActive,
                        className: "fmail-wb-item fmail-wb-item-clickable",
                        "data-active": isActive ? "true" : "false",
                        onClick: () => openEntry({ kind: "knowledge", id: k.id }),
                        children: /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-title", children: k.title })
                      }
                    ) }, k.id);
                  }) })
                ] }) : null,
                result.mail.length >= 12 || result.todos.length >= 12 || result.knowledge.length >= 12 ? /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u7ED3\u679C\u5DF2\u622A\u65AD\uFF0C\u6BCF\u7C7B\u6700\u591A\u5C55\u793A\u524D 12 \u6761\uFF0C\u53EF\u589E\u52A0\u5173\u952E\u8BCD\u6216\u65E5\u671F\u8303\u56F4\u7F29\u5C0F\u68C0\u7D22\u3002" }) : null,
                result.mail.length === 0 && result.todos.length === 0 && result.knowledge.length === 0 ? /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u672A\u627E\u5230\u5339\u914D\u5185\u5BB9\u3002" }) : null
              ] }) : /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u652F\u6301\u6309\u4E3B\u9898\u3001\u53D1\u4EF6\u4EBA\u3001\u6B63\u6587\u5173\u952E\u8BCD\u68C0\u7D22\uFF0C\u4E5F\u53EF\u914D\u5408\u4E0A\u65B9\u7B5B\u9009\u5FEB\u901F\u7F29\u5C0F\u8303\u56F4\uFF08\u4EC5\u68C0\u7D22\u6B63\u5E38\u90AE\u4EF6\u3001\u5F85\u529E\u4E0E\u77E5\u8BC6\u5361\u7247\uFF09\u3002" })
            ] })
          ]
        }
      )
    }
  );
}

// src/ui/KnowledgeWorkbench.tsx
var React13 = __toESM(require("react"), 1);

// src/ui/PriorityRulesPanel.tsx
var React11 = __toESM(require("react"), 1);
function splitKeywords(raw) {
  return raw.split(/[,，\n]/u).map((s) => s.trim()).filter(Boolean);
}
function PriorityRulesPanel({ store }) {
  const [rules, setRules] = React11.useState([]);
  const [latestReceipt, setLatestReceipt] = React11.useState(null);
  const [loading, setLoading] = React11.useState(false);
  const [errorText, setErrorText] = React11.useState("");
  const [label, setLabel] = React11.useState("");
  const [mode, setMode] = React11.useState("watch");
  const [targetPriority, setTargetPriority] = React11.useState("P1");
  const [fromDomains, setFromDomains] = React11.useState("");
  const [fromEmails, setFromEmails] = React11.useState("");
  const [subjectKeywords, setSubjectKeywords] = React11.useState("");
  const [toOnly, setToOnly] = React11.useState(false);
  const [preview, setPreview] = React11.useState(null);
  const [pendingDeleteId, setPendingDeleteId] = React11.useState(null);
  const [editingRule, setEditingRule] = React11.useState(null);
  const [editLabel, setEditLabel] = React11.useState("");
  const [editDomains, setEditDomains] = React11.useState("");
  const [editEmails, setEditEmails] = React11.useState("");
  const [editKeywords, setEditKeywords] = React11.useState("");
  const [editToOnly, setEditToOnly] = React11.useState(false);
  const [busy, setBusy] = React11.useState(false);
  const guardImeEnter = (e) => {
    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
      e.preventDefault();
    }
  };
  const loadRules = React11.useCallback(async () => {
    setLoading(true);
    setErrorText("");
    try {
      const res = await store.apiFetch("/priority-rules");
      if (res.ok) {
        setRules(res.data.rules);
        setLatestReceipt(res.data.latestReceipt ?? null);
      } else {
        setErrorText("\u52A0\u8F7D\u4F18\u5148\u7EA7\u89C4\u5219\u5931\u8D25");
      }
    } finally {
      setLoading(false);
    }
  }, [store]);
  React11.useEffect(() => {
    void loadRules();
  }, [loadRules]);
  const handleCreate = async (event) => {
    event.preventDefault();
    const match = {
      fromDomains: splitKeywords(fromDomains),
      fromEmails: splitKeywords(fromEmails),
      subjectKeywords: splitKeywords(subjectKeywords),
      toOnly
    };
    if (!label.trim()) {
      setErrorText("\u8BF7\u586B\u5199\u89C4\u5219\u540D\u79F0");
      return;
    }
    if (match.fromDomains.length === 0 && match.fromEmails.length === 0 && match.subjectKeywords.length === 0) {
      setErrorText("\u8BF7\u81F3\u5C11\u586B\u5199\u57DF\u540D\u3001\u53D1\u4EF6\u4EBA\u6216\u4E3B\u9898\u5173\u952E\u8BCD\u4E4B\u4E00");
      return;
    }
    setBusy(true);
    setErrorText("");
    try {
      const res = await store.apiFetch("/priority-rules", {
        method: "POST",
        body: JSON.stringify({
          label: label.trim(),
          mode,
          targetPriority: mode === "watch" ? "P1" : targetPriority,
          enabled: true,
          match: mode === "fixed" && targetPriority === "P0" ? { ...match, toOnly: true } : match
        })
      });
      if (res.ok) {
        setLabel("");
        setFromDomains("");
        setFromEmails("");
        setSubjectKeywords("");
        setToOnly(false);
        setPreview(null);
        await loadRules();
        store.announce("\u5DF2\u65B0\u589E\u4F18\u5148\u7EA7\u89C4\u5219");
      } else {
        setErrorText("\u65B0\u589E\u89C4\u5219\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u8F93\u5165\u683C\u5F0F");
      }
    } finally {
      setBusy(false);
    }
  };
  const handleToggle = async (rule) => {
    setBusy(true);
    try {
      const res = await store.apiFetch(`/priority-rules/${encodeURIComponent(rule.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !rule.enabled })
      });
      if (res.ok) {
        setPreview(null);
        await loadRules();
      }
    } finally {
      setBusy(false);
    }
  };
  const handleDelete = async (rule) => {
    setBusy(true);
    try {
      const res = await store.apiFetch(`/priority-rules/${encodeURIComponent(rule.id)}`, { method: "DELETE" });
      if (res.ok) {
        setPendingDeleteId(null);
        setPreview(null);
        await loadRules();
        store.announce("\u5DF2\u5220\u9664\u4F18\u5148\u7EA7\u89C4\u5219");
      } else {
        setErrorText("\u5220\u9664\u89C4\u5219\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      setBusy(false);
    }
  };
  const handleMove = async (rule, direction) => {
    const group = rules.filter((r) => r.mode === rule.mode).sort((a, b) => a.ordinal - b.ordinal);
    const idx = group.findIndex((r) => r.id === rule.id);
    const nextIdx = idx + direction;
    if (idx < 0 || nextIdx < 0 || nextIdx >= group.length) return;
    const ids = group.map((r) => r.id);
    [ids[idx], ids[nextIdx]] = [ids[nextIdx], ids[idx]];
    setBusy(true);
    try {
      const res = await store.apiFetch("/priority-rules/reorder", {
        method: "POST",
        body: JSON.stringify({ mode: rule.mode, orderedIds: ids })
      });
      if (res.ok) {
        setPreview(null);
        await loadRules();
      }
    } finally {
      setBusy(false);
    }
  };
  const beginEditRule = (rule) => {
    setEditingRule(rule);
    setEditLabel(rule.label);
    setEditDomains(rule.match.fromDomains.join(", "));
    setEditEmails(rule.match.fromEmails.join(", "));
    setEditKeywords(rule.match.subjectKeywords.join(", "));
    setEditToOnly(rule.mode === "fixed" && rule.targetPriority === "P0" ? true : rule.match.toOnly);
    setPendingDeleteId(null);
    setErrorText("");
  };
  const handleSaveRuleEdit = async (event) => {
    event.preventDefault();
    if (!editingRule) return;
    const match = {
      fromDomains: splitKeywords(editDomains),
      fromEmails: splitKeywords(editEmails),
      subjectKeywords: splitKeywords(editKeywords),
      toOnly: editingRule.mode === "fixed" && editingRule.targetPriority === "P0" ? true : editToOnly
    };
    if (!editLabel.trim()) {
      setErrorText("\u8BF7\u586B\u5199\u89C4\u5219\u540D\u79F0");
      return;
    }
    if (match.fromDomains.length === 0 && match.fromEmails.length === 0 && match.subjectKeywords.length === 0) {
      setErrorText("\u8BF7\u81F3\u5C11\u586B\u5199\u57DF\u540D\u3001\u53D1\u4EF6\u4EBA\u6216\u4E3B\u9898\u5173\u952E\u8BCD\u4E4B\u4E00");
      return;
    }
    setBusy(true);
    setErrorText("");
    try {
      const res = await store.apiFetch(`/priority-rules/${encodeURIComponent(editingRule.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ label: editLabel.trim(), match })
      });
      if (res.ok) {
        setEditingRule(null);
        setPreview(null);
        await loadRules();
        store.announce("\u5DF2\u66F4\u65B0\u4F18\u5148\u7EA7\u89C4\u5219");
      } else {
        setErrorText("\u66F4\u65B0\u89C4\u5219\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u8F93\u5165\u683C\u5F0F");
      }
    } finally {
      setBusy(false);
    }
  };
  const handleRecalc = async (dryRun) => {
    setBusy(true);
    setErrorText("");
    try {
      const res = await store.apiFetch("/priority-rules/recalculate", {
        method: "POST",
        body: JSON.stringify({ dryRun })
      });
      if (res.ok) {
        setPreview(res.data);
        if (!dryRun) {
          await loadRules();
          store.announce(`\u5DF2\u5B8C\u6210\u5386\u53F2\u91CD\u7B97\uFF0C\u66F4\u65B0 ${res.data.changedCount} \u5C01\u90AE\u4EF6`);
        }
      } else {
        setErrorText(dryRun ? "\u9884\u89C8\u5F71\u54CD\u5931\u8D25" : "\u5E94\u7528\u91CD\u7B97\u5931\u8D25");
      }
    } finally {
      setBusy(false);
    }
  };
  return /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card", "data-testid": "fmail-priority-rules-panel", children: [
    /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head", children: [
      /* @__PURE__ */ jsxs("div", { children: [
        /* @__PURE__ */ jsxs("h3", { className: "fmail-wb-card-title fmail-wb-card-title-row", children: [
          /* @__PURE__ */ jsx(IconSliders, { size: 15 }),
          /* @__PURE__ */ jsx("span", { children: "\u4F18\u5148\u7EA7\u89C4\u5219" })
        ] }),
        /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u56FA\u5B9A\u89C4\u5219\u4F18\u5148\uFF08\u201C\u7D27\u6025\u201D\u4EC5\u5728\u4E3B\u9001\u672C\u4EBA\u65F6\u751F\u6548\uFF09\uFF1B\u5173\u6CE8\u89C4\u5219\u4EC5\u5C06\u201C\u666E\u901A\u201D\u90AE\u4EF6\u63D0\u7EA7\u4E3A\u201C\u91CD\u8981\u201D\u3002" })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => void handleRecalc(true), children: "\u9884\u89C8\u5F71\u54CD" }),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn fmail-btn-compact",
            "data-variant": "accent",
            disabled: busy || !preview || !preview.dryRun,
            onClick: () => void handleRecalc(false),
            children: "\u786E\u8BA4\u5E94\u7528\u91CD\u7B97"
          }
        )
      ] })
    ] }),
    latestReceipt ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-meta", children: [
      "\u4E0A\u6B21\u91CD\u7B97\uFF1A\u626B\u63CF ",
      latestReceipt.evaluatedCount,
      " \u5C01\uFF0C\u66F4\u65B0 ",
      latestReceipt.changedCount,
      " \u5C01\uFF08",
      new Date(latestReceipt.appliedAt).toLocaleString("zh-CN"),
      "\uFF09"
    ] }) : null,
    preview ? /* @__PURE__ */ jsx("div", { className: preview.dryRun ? "fmail-wb-conflict" : "fmail-wb-item", role: "status", children: /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
      /* @__PURE__ */ jsxs("strong", { children: [
        preview.dryRun ? "\u91CD\u7B97\u9884\u89C8\uFF1A" : "\u5DF2\u5E94\u7528\u91CD\u7B97\uFF1A",
        "\u8BC4\u4F30 ",
        preview.evaluatedCount,
        " \u5C01\uFF0C\u53D8\u66F4 ",
        preview.changedCount,
        " \u5C01\uFF08\u7D27\u6025 ",
        preview.breakdown.P0,
        " / \u91CD\u8981 ",
        preview.breakdown.P1,
        " / \u666E\u901A ",
        preview.breakdown.P2,
        "\uFF09"
      ] }),
      preview.samples && preview.samples.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-meta", children: [
        "\u793A\u4F8B\uFF1A",
        preview.samples.slice(0, 3).map((s) => `${s.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09"}(${formatPriorityLabel(s.fromPriority) || "\u65B0"}\u2192${formatPriorityLabel(s.toPriority) || s.toPriority})`).join("\uFF1B")
      ] }) : null
    ] }) }) : null,
    errorText ? /* @__PURE__ */ jsx("div", { className: "fmail-danger-note", role: "alert", children: errorText }) : null,
    /* @__PURE__ */ jsxs("form", { className: "fmail-wb-form fmail-wb-edit-form", onSubmit: (e) => void handleCreate(e), children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-form-row-stretch", children: [
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input fmail-wb-grow",
            placeholder: "\u89C4\u5219\u540D\u79F0",
            "aria-label": "\u89C4\u5219\u540D\u79F0",
            value: label,
            onKeyDown: guardImeEnter,
            onChange: (e) => setLabel(e.target.value)
          }
        ),
        /* @__PURE__ */ jsxs(
          "select",
          {
            className: "fmail-wb-select",
            "aria-label": "\u89C4\u5219\u6A21\u5F0F",
            value: mode,
            onChange: (e) => {
              const next = e.target.value === "fixed" ? "fixed" : "watch";
              setMode(next);
              if (next === "watch") setTargetPriority("P1");
            },
            children: [
              /* @__PURE__ */ jsx("option", { value: "watch", children: "\u5173\u6CE8\u63D0\u7EA7\uFF08\u666E\u901A\u2192\u91CD\u8981\uFF09" }),
              /* @__PURE__ */ jsx("option", { value: "fixed", children: "\u56FA\u5B9A\u4F18\u5148\u7EA7" })
            ]
          }
        ),
        mode === "fixed" ? /* @__PURE__ */ jsxs(
          "select",
          {
            className: "fmail-wb-select",
            "aria-label": "\u76EE\u6807\u4F18\u5148\u7EA7",
            value: targetPriority,
            onChange: (e) => {
              const next = e.target.value;
              setTargetPriority(next);
              if (next === "P0") setToOnly(true);
            },
            children: [
              /* @__PURE__ */ jsx("option", { value: "P0", children: "\u7D27\u6025\uFF08\u9700\u4E3B\u9001\u672C\u4EBA\uFF09" }),
              /* @__PURE__ */ jsx("option", { value: "P1", children: "\u91CD\u8981" }),
              /* @__PURE__ */ jsx("option", { value: "P2", children: "\u666E\u901A" })
            ]
          }
        ) : null,
        /* @__PURE__ */ jsxs("label", { className: "fmail-wb-item-meta fmail-compose-sig-toggle", children: [
          /* @__PURE__ */ jsx(
            "input",
            {
              type: "checkbox",
              checked: mode === "fixed" && targetPriority === "P0" ? true : toOnly,
              disabled: mode === "fixed" && targetPriority === "P0",
              onChange: (e) => setToOnly(e.target.checked)
            }
          ),
          " \u4EC5\u4E3B\u9001\u672C\u4EBA"
        ] })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-form-row-stretch", children: [
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input fmail-wb-grow",
            placeholder: "\u53D1\u4EF6\u57DF\u540D\uFF08\u9017\u53F7\u5206\u9694\uFF09",
            "aria-label": "\u53D1\u4EF6\u57DF\u540D",
            value: fromDomains,
            onKeyDown: guardImeEnter,
            onChange: (e) => setFromDomains(e.target.value)
          }
        ),
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input fmail-wb-grow",
            placeholder: "\u53D1\u4EF6\u4EBA\u90AE\u7BB1",
            "aria-label": "\u53D1\u4EF6\u4EBA\u90AE\u7BB1",
            value: fromEmails,
            onKeyDown: guardImeEnter,
            onChange: (e) => setFromEmails(e.target.value)
          }
        ),
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input fmail-wb-grow",
            placeholder: "\u4E3B\u9898\u5173\u952E\u8BCD",
            "aria-label": "\u4E3B\u9898\u5173\u952E\u8BCD",
            value: subjectKeywords,
            onKeyDown: guardImeEnter,
            onChange: (e) => setSubjectKeywords(e.target.value)
          }
        ),
        /* @__PURE__ */ jsxs("button", { type: "submit", className: "fmail-btn", "data-variant": "accent", disabled: busy, children: [
          /* @__PURE__ */ jsx(IconPlus, { size: 13 }),
          /* @__PURE__ */ jsx("span", { children: "\u6DFB\u52A0\u89C4\u5219" })
        ] })
      ] })
    ] }),
    loading && rules.length === 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-loading", "aria-busy": "true", "aria-label": "\u6B63\u5728\u52A0\u8F7D\u89C4\u5219", children: [
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-md" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-sm" })
    ] }) : rules.length === 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-wb-item-meta", children: "\u5C1A\u672A\u914D\u7F6E\u81EA\u5B9A\u4E49\u89C4\u5219\uFF0C\u5F53\u524D\u4F7F\u7528\u7CFB\u7EDF\u9ED8\u8BA4\u4F18\u5148\u7EA7\u89C4\u5219\u3002" }) : ["fixed", "watch"].map((groupMode) => {
      const group = rules.filter((r) => r.mode === groupMode).sort((a, b) => a.ordinal - b.ordinal);
      if (group.length === 0) return null;
      return /* @__PURE__ */ jsxs("div", { className: "fmail-wb-section", children: [
        /* @__PURE__ */ jsxs("h4", { className: "fmail-rule-group-title", children: [
          groupMode === "fixed" ? "\u56FA\u5B9A\u89C4\u5219" : "\u89C2\u5BDF\u89C4\u5219",
          "\uFF08",
          group.length,
          "\uFF09"
        ] }),
        /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: group.map((rule, pos) => {
          const isFirst = pos <= 0;
          const isLast = pos >= group.length - 1;
          return /* @__PURE__ */ jsx("li", { className: "fmail-wb-item", children: editingRule?.id === rule.id ? /* @__PURE__ */ jsxs("form", { className: "fmail-wb-form fmail-wb-edit-form", onSubmit: (e) => void handleSaveRuleEdit(e), children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-form-row-stretch", children: [
              /* @__PURE__ */ jsx(
                "input",
                {
                  className: "fmail-wb-input fmail-wb-grow",
                  "aria-label": "\u7F16\u8F91\u89C4\u5219\u540D\u79F0",
                  value: editLabel,
                  onKeyDown: guardImeEnter,
                  onChange: (e) => setEditLabel(e.target.value)
                }
              ),
              /* @__PURE__ */ jsxs("label", { className: "fmail-wb-item-meta fmail-compose-sig-toggle", children: [
                /* @__PURE__ */ jsx(
                  "input",
                  {
                    type: "checkbox",
                    checked: rule.mode === "fixed" && rule.targetPriority === "P0" ? true : editToOnly,
                    disabled: rule.mode === "fixed" && rule.targetPriority === "P0",
                    onChange: (e) => setEditToOnly(e.target.checked)
                  }
                ),
                " \u4EC5\u4E3B\u9001\u672C\u4EBA"
              ] })
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-form-row-stretch", children: [
              /* @__PURE__ */ jsx(
                "input",
                {
                  className: "fmail-wb-input fmail-wb-grow",
                  "aria-label": "\u7F16\u8F91\u53D1\u4EF6\u57DF\u540D",
                  placeholder: "\u53D1\u4EF6\u57DF\u540D\uFF08\u9017\u53F7\u5206\u9694\uFF09",
                  value: editDomains,
                  onKeyDown: guardImeEnter,
                  onChange: (e) => setEditDomains(e.target.value)
                }
              ),
              /* @__PURE__ */ jsx(
                "input",
                {
                  className: "fmail-wb-input fmail-wb-grow",
                  "aria-label": "\u7F16\u8F91\u53D1\u4EF6\u4EBA\u90AE\u7BB1",
                  placeholder: "\u53D1\u4EF6\u4EBA\u90AE\u7BB1",
                  value: editEmails,
                  onKeyDown: guardImeEnter,
                  onChange: (e) => setEditEmails(e.target.value)
                }
              ),
              /* @__PURE__ */ jsx(
                "input",
                {
                  className: "fmail-wb-input fmail-wb-grow",
                  "aria-label": "\u7F16\u8F91\u4E3B\u9898\u5173\u952E\u8BCD",
                  placeholder: "\u4E3B\u9898\u5173\u952E\u8BCD",
                  value: editKeywords,
                  onKeyDown: guardImeEnter,
                  onChange: (e) => setEditKeywords(e.target.value)
                }
              )
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
              /* @__PURE__ */ jsx("button", { type: "submit", className: "fmail-btn fmail-btn-compact", "data-variant": "accent", disabled: busy, children: "\u4FDD\u5B58" }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => setEditingRule(null), children: "\u53D6\u6D88" })
            ] })
          ] }) : /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
              /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-title", children: [
                /* @__PURE__ */ jsx("span", { className: "fmail-prio-badge", "data-prio": rule.targetPriority, children: formatPriorityLabel(rule.targetPriority) }),
                " ",
                rule.label,
                "\uFF08",
                rule.mode === "fixed" ? "\u56FA\u5B9A" : "\u5173\u6CE8",
                "\uFF09",
                !rule.enabled ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
                  " ",
                  /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: "\u5DF2\u505C\u7528" })
                ] }) : null
              ] }),
              /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: [
                rule.match.fromDomains.length ? `\u57DF\u540D\uFF1A${rule.match.fromDomains.join(",")}` : "",
                rule.match.fromEmails.length ? `\u53D1\u4EF6\u4EBA\uFF1A${rule.match.fromEmails.join(",")}` : "",
                rule.match.subjectKeywords.length ? `\u4E3B\u9898\uFF1A${rule.match.subjectKeywords.join(",")}` : "",
                rule.match.toOnly ? "\u4EC5\u4E3B\u9001\u672C\u4EBA" : ""
              ].filter(Boolean).join(" \xB7 ") })
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy || isFirst, onClick: () => void handleMove(rule, -1), children: "\u4E0A\u79FB" }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy || isLast, onClick: () => void handleMove(rule, 1), children: "\u4E0B\u79FB" }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => beginEditRule(rule), children: "\u7F16\u8F91" }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => void handleToggle(rule), children: rule.enabled ? "\u505C\u7528" : "\u542F\u7528" }),
              pendingDeleteId === rule.id ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    "data-variant": "danger",
                    disabled: busy,
                    onClick: () => void handleDelete(rule),
                    children: "\u786E\u8BA4\u5220\u9664"
                  }
                ),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    onClick: () => setPendingDeleteId(null),
                    children: "\u53D6\u6D88"
                  }
                )
              ] }) : /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => setPendingDeleteId(rule.id), children: "\u5220\u9664" })
            ] })
          ] }) }, rule.id);
        }) })
      ] }, groupMode);
    })
  ] });
}

// src/ui/TemplatesPanel.tsx
var React12 = __toESM(require("react"), 1);
function previewPlaceholders(raw, senderEmail) {
  const cstDate = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10);
  return raw.replace(/\{\{\s*date\s*\}\}/gu, cstDate).replace(/\{\{\s*sender\s*\}\}/gu, senderEmail || "\u53D1\u4EF6\u4EBA");
}
function TemplatesPanel({ store, onOpenSettings }) {
  const [builtin, setBuiltin] = React12.useState([]);
  const [custom, setCustom] = React12.useState([]);
  const [loading, setLoading] = React12.useState(true);
  const [name, setName] = React12.useState("");
  const [description, setDescription] = React12.useState("");
  const [subjectPrefix, setSubjectPrefix] = React12.useState("");
  const [bodyTemplate, setBodyTemplate] = React12.useState("");
  const [editing, setEditing] = React12.useState(null);
  const [expandedBuiltinId, setExpandedBuiltinId] = React12.useState(null);
  const [pendingDeleteId, setPendingDeleteId] = React12.useState(null);
  const [busy, setBusy] = React12.useState(false);
  const [errorText, setErrorText] = React12.useState("");
  const guardImeEnter = (e) => {
    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
      e.preventDefault();
    }
  };
  const senderEmail = store.getSnapshot?.().bootstrap?.auth?.email ?? "";
  const loadTemplates = React12.useCallback(async () => {
    setLoading(true);
    setErrorText("");
    try {
      const res = await store.apiFetch("/templates");
      if (res.ok) {
        setBuiltin(res.data.builtin ?? (res.data.templates ?? []).map((t) => ({ ...t, source: "builtin" })));
        setCustom(res.data.custom ?? []);
      } else {
        setErrorText("\u52A0\u8F7D\u6A21\u677F\u5217\u8868\u5931\u8D25");
      }
    } finally {
      setLoading(false);
    }
  }, [store]);
  React12.useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);
  const resetForm = () => {
    setEditing(null);
    setName("");
    setDescription("");
    setSubjectPrefix("");
    setBodyTemplate("");
  };
  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!name.trim() || !bodyTemplate.trim()) {
      setErrorText("\u8BF7\u586B\u5199\u6A21\u677F\u540D\u79F0\u4E0E\u6B63\u6587\u5185\u5BB9");
      return;
    }
    setBusy(true);
    setErrorText("");
    try {
      const payload = {
        name: name.trim(),
        description: description.trim(),
        category: "custom",
        subjectPrefix: subjectPrefix.trim(),
        bodyTemplate
      };
      const res = editing ? await store.apiFetch(`/templates/${encodeURIComponent(editing.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ expectedVersion: editing.version ?? 1, ...payload })
      }) : await store.apiFetch("/templates", {
        method: "POST",
        body: JSON.stringify(payload)
      });
      if (res.ok) {
        resetForm();
        await loadTemplates();
        store.announce(editing ? "\u5DF2\u66F4\u65B0\u81EA\u5B9A\u4E49\u6A21\u677F" : "\u5DF2\u521B\u5EFA\u81EA\u5B9A\u4E49\u6A21\u677F");
      } else {
        setErrorText(res.code === "STALE_REVISION" ? "\u6A21\u677F\u5DF2\u5728\u522B\u5904\u4FEE\u6539\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5" : "\u4FDD\u5B58\u6A21\u677F\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u8F93\u5165");
      }
    } finally {
      setBusy(false);
    }
  };
  const handleDelete = async (id) => {
    setBusy(true);
    setErrorText("");
    try {
      const res = await store.apiFetch(`/templates/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (res.ok) {
        setPendingDeleteId(null);
        if (editing?.id === id) resetForm();
        await loadTemplates();
        store.announce("\u5DF2\u5220\u9664\u81EA\u5B9A\u4E49\u6A21\u677F");
      } else {
        setErrorText("\u5220\u9664\u6A21\u677F\u5931\u8D25");
      }
    } finally {
      setBusy(false);
    }
  };
  return /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card", "data-testid": "fmail-templates-panel", children: [
    /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head", children: [
      /* @__PURE__ */ jsxs("div", { children: [
        /* @__PURE__ */ jsxs("h3", { className: "fmail-wb-card-title fmail-wb-card-title-row", children: [
          /* @__PURE__ */ jsx(IconFileTemplate, { size: 15 }),
          /* @__PURE__ */ jsx("span", { children: "\u529E\u516C\u6A21\u677F\u7BA1\u7406" })
        ] }),
        /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u652F\u6301 {{date}} \u4E0E {{sender}} \u5360\u4F4D\u7B26\uFF1B\u5199\u4FE1\u65F6\u53EF\u4E00\u952E\u5957\u7528\u4E14\u4E0D\u4F1A\u91CD\u590D\u53E0\u52A0\u7B7E\u540D\u3002" })
      ] }),
      onOpenSettings ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: onOpenSettings, children: "\u524D\u5F80\u300C\u8BBE\u7F6E \u2192 \u5C0F\u539F\u90AE\u4EF6\u300D\u7F16\u8F91\u4E2A\u4EBA\u7B7E\u540D" }) : null
    ] }),
    /* @__PURE__ */ jsxs("form", { className: "fmail-wb-form fmail-wb-edit-form", onSubmit: (e) => void handleSubmit(e), children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-wb-form", children: [
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input fmail-tpl-input",
            "aria-label": "\u6A21\u677F\u540D\u79F0",
            placeholder: "\u6A21\u677F\u540D\u79F0\uFF08\u5982\uFF1A\u9879\u76EE\u5468\u62A5\uFF09",
            maxLength: 60,
            value: name,
            onKeyDown: guardImeEnter,
            onChange: (e) => setName(e.target.value)
          }
        ),
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input fmail-tpl-input",
            "aria-label": "\u4E3B\u9898\u524D\u7F00",
            placeholder: "\u4E3B\u9898\u524D\u7F00\uFF08\u53EF\u9009\uFF09",
            maxLength: 40,
            value: subjectPrefix,
            onKeyDown: guardImeEnter,
            onChange: (e) => setSubjectPrefix(e.target.value)
          }
        ),
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input fmail-tpl-input",
            "aria-label": "\u6A21\u677F\u8BF4\u660E",
            placeholder: "\u6A21\u677F\u8BF4\u660E\uFF08\u53EF\u9009\uFF09",
            maxLength: 160,
            value: description,
            onKeyDown: guardImeEnter,
            onChange: (e) => setDescription(e.target.value)
          }
        )
      ] }),
      /* @__PURE__ */ jsx(
        "textarea",
        {
          className: "fmail-wb-textarea",
          "aria-label": "\u6A21\u677F\u6B63\u6587",
          placeholder: "\u4F8B\u5982\uFF1A\u5404\u4F4D\u597D\uFF0C\u4EE5\u4E0B\u662F {{date}} \u7684\u9879\u76EE\u8FDB\u5C55\uFF08{{sender}}\uFF09\uFF1A",
          value: bodyTemplate,
          onChange: (e) => setBodyTemplate(e.target.value)
        }
      ),
      bodyTemplate.trim() ? /* @__PURE__ */ jsxs("div", { className: "fmail-insight-card", "aria-label": "\u5360\u4F4D\u7B26\u5B9E\u65F6\u9884\u89C8", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: "\u5360\u4F4D\u7B26\u5B9E\u65F6\u9884\u89C8\uFF1A" }),
        /* @__PURE__ */ jsx("pre", { className: "fmail-lightbox-text", children: previewPlaceholders(bodyTemplate, senderEmail) })
      ] }) : null,
      /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
        /* @__PURE__ */ jsxs("button", { type: "submit", className: "fmail-btn", "data-variant": "accent", disabled: busy, children: [
          !editing ? /* @__PURE__ */ jsx(IconPlus, { size: 13 }) : null,
          /* @__PURE__ */ jsx("span", { children: editing ? "\u4FDD\u5B58\u4FEE\u6539" : "\u65B0\u5EFA\u6A21\u677F" })
        ] }),
        editing ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: resetForm, children: "\u53D6\u6D88\u7F16\u8F91" }) : null
      ] })
    ] }),
    errorText ? /* @__PURE__ */ jsx("div", { className: "fmail-danger-note", role: "alert", children: errorText }) : null,
    loading && builtin.length === 0 && custom.length === 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-loading", "aria-busy": "true", "aria-label": "\u6B63\u5728\u52A0\u8F7D\u6A21\u677F", children: [
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-md" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-sm" })
    ] }) : /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-wb-section", children: [
        /* @__PURE__ */ jsxs("h4", { className: "fmail-wb-card-title", children: [
          "\u81EA\u5B9A\u4E49\u6A21\u677F\uFF08",
          custom.length,
          "\uFF09"
        ] }),
        custom.length === 0 ? /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u5C1A\u672A\u521B\u5EFA\u81EA\u5B9A\u4E49\u6A21\u677F\u3002" }) : /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: custom.map((tpl) => /* @__PURE__ */ jsxs("li", { className: "fmail-wb-item", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
            /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-title", children: [
              tpl.name,
              " ",
              tpl.subjectPrefix ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: tpl.subjectPrefix }) : null
            ] }),
            /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: tpl.description || (tpl.bodyTemplate ?? "").slice(0, 80) })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                disabled: busy,
                onClick: () => {
                  setEditing(tpl);
                  setName(tpl.name);
                  setDescription(tpl.description ?? "");
                  setSubjectPrefix(tpl.subjectPrefix ?? "");
                  setBodyTemplate(tpl.bodyTemplate ?? "");
                  setPendingDeleteId(null);
                },
                children: "\u7F16\u8F91"
              }
            ),
            pendingDeleteId === tpl.id ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  "data-variant": "danger",
                  disabled: busy,
                  onClick: () => void handleDelete(tpl.id),
                  children: "\u786E\u8BA4\u5220\u9664"
                }
              ),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  onClick: () => setPendingDeleteId(null),
                  children: "\u53D6\u6D88"
                }
              )
            ] }) : /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                disabled: busy,
                onClick: () => setPendingDeleteId(tpl.id),
                children: "\u5220\u9664"
              }
            )
          ] })
        ] }, tpl.id)) })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-wb-section", children: [
        /* @__PURE__ */ jsxs("h4", { className: "fmail-wb-card-title", children: [
          "\u5185\u7F6E\u6A21\u677F\uFF08\u53EA\u8BFB \xB7 ",
          builtin.length,
          "\uFF09"
        ] }),
        /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: builtin.map((tpl) => {
          const isExpanded = expandedBuiltinId === tpl.id;
          return /* @__PURE__ */ jsxs("li", { className: "fmail-wb-item", children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
              /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-title", children: [
                tpl.name,
                " ",
                /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: "\u5185\u7F6E" })
              ] }),
              /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: tpl.description }),
              isExpanded && tpl.bodyTemplate ? /* @__PURE__ */ jsx("pre", { className: "fmail-lightbox-text", children: previewPlaceholders(tpl.bodyTemplate, senderEmail) }) : null
            ] }),
            /* @__PURE__ */ jsx("div", { className: "fmail-batch-actions", children: tpl.bodyTemplate ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  onClick: () => setExpandedBuiltinId((prev) => prev === tpl.id ? null : tpl.id),
                  children: isExpanded ? "\u6536\u8D77\u9884\u89C8" : "\u9884\u89C8"
                }
              ),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  disabled: busy,
                  onClick: () => {
                    setEditing(null);
                    setName(`${tpl.name}\uFF08\u526F\u672C\uFF09`.slice(0, 60));
                    setDescription(tpl.description ?? "");
                    setSubjectPrefix(tpl.subjectPrefix ?? "");
                    setBodyTemplate(tpl.bodyTemplate ?? "");
                    store.announce("\u5DF2\u586B\u5165\u65B0\u5EFA\u8868\u5355\uFF0C\u53EF\u4FEE\u6539\u540E\u4FDD\u5B58\u4E3A\u81EA\u5B9A\u4E49\u6A21\u677F");
                  },
                  children: "\u590D\u5236\u4E3A\u81EA\u5B9A\u4E49"
                }
              )
            ] }) : null })
          ] }, tpl.id);
        }) })
      ] })
    ] })
  ] });
}

// src/ui/KnowledgeWorkbench.tsx
var KNOWLEDGE_KIND_LABEL = {
  summary: "\u6458\u8981",
  decision: "\u51B3\u7B56",
  fact: "\u4E8B\u5B9E",
  process: "\u6D41\u7A0B",
  contact_note: "\u8054\u7CFB\u4EBA\u5907\u6CE8"
};
function KnowledgeWorkbench({ store, initialSubTab, onOpenMessage, onOpenSettings }) {
  const mapSubTab = (t) => t === "rules" ? "rules" : t === "templates" ? "templates" : "cards";
  const [subTab, setSubTab] = React13.useState(() => mapSubTab(initialSubTab));
  const [cards, setCards] = React13.useState([]);
  const [loading, setLoading] = React13.useState(true);
  const [statusFilter, setStatusFilter] = React13.useState("active");
  const [kindFilter, setKindFilter] = React13.useState("all");
  const [keywordFilter, setKeywordFilter] = React13.useState("");
  const [title, setTitle] = React13.useState("");
  const [summary, setSummary] = React13.useState("");
  const [kind, setKind] = React13.useState("summary");
  const [tagsRaw, setTagsRaw] = React13.useState("");
  const [editingCard, setEditingCard] = React13.useState(null);
  const [editKind, setEditKind] = React13.useState("summary");
  const [editTitle, setEditTitle] = React13.useState("");
  const [editSummary, setEditSummary] = React13.useState("");
  const [editTagsRaw, setEditTagsRaw] = React13.useState("");
  const confirmDelete = useInlineConfirm(6e3);
  const [busy, setBusy] = React13.useState(false);
  const [errorText, setErrorText] = React13.useState("");
  React13.useEffect(() => {
    if (initialSubTab) setSubTab(mapSubTab(initialSubTab));
  }, [initialSubTab]);
  const guardImeEnter = (e) => {
    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
      e.preventDefault();
    }
  };
  const loadCards = React13.useCallback(async () => {
    setLoading(true);
    setErrorText("");
    try {
      const res = await store.apiFetch("/knowledge");
      if (res.ok) setCards(res.data.items);
      else setErrorText("\u52A0\u8F7D\u77E5\u8BC6\u5361\u7247\u5931\u8D25");
    } finally {
      setLoading(false);
    }
  }, [store]);
  React13.useEffect(() => {
    if (subTab === "cards") void loadCards();
  }, [loadCards, subTab]);
  const handleCreate = async (event) => {
    event.preventDefault();
    if (!title.trim() || !summary.trim()) {
      setErrorText("\u8BF7\u586B\u5199\u6807\u9898\u4E0E\u6458\u8981\u5185\u5BB9");
      return;
    }
    setBusy(true);
    setErrorText("");
    try {
      const res = await store.apiFetch("/knowledge", {
        method: "POST",
        body: JSON.stringify({
          kind,
          title: title.trim(),
          summary: summary.trim(),
          tags: tagsRaw.split(/[,，]/u).map((t) => t.trim()).filter(Boolean)
        })
      });
      if (res.ok) {
        setTitle("");
        setSummary("");
        setTagsRaw("");
        await loadCards();
        store.announce("\u5DF2\u65B0\u5EFA\u77E5\u8BC6\u5361\u7247\u8349\u7A3F");
      } else {
        setErrorText("\u521B\u5EFA\u77E5\u8BC6\u5361\u7247\u5931\u8D25");
      }
    } finally {
      setBusy(false);
    }
  };
  const handleSaveEdit = async (event) => {
    event.preventDefault();
    if (!editingCard) return;
    if (!editTitle.trim() || !editSummary.trim()) {
      setErrorText("\u8BF7\u586B\u5199\u6807\u9898\u4E0E\u6458\u8981\u5185\u5BB9");
      return;
    }
    setBusy(true);
    setErrorText("");
    try {
      const wasConfirmed = editingCard.status === "confirmed";
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(editingCard.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedVersion: editingCard.version,
          kind: editKind,
          title: editTitle.trim(),
          summary: editSummary.trim(),
          tags: editTagsRaw.split(/[,，]/u).map((t) => t.trim()).filter(Boolean)
        })
      });
      if (res.ok) {
        setEditingCard(null);
        await loadCards();
        store.announce(wasConfirmed ? "\u5DF2\u4FDD\u5B58\u4FEE\u6539\u5E76\u9000\u56DE\u8349\u7A3F\uFF0C\u91CD\u65B0\u786E\u8BA4\u540E\u8FDB\u5165\u68C0\u7D22" : "\u5DF2\u4FDD\u5B58\u5361\u7247\u4FEE\u6539");
      } else {
        setErrorText(res.code === "STALE_REVISION" ? "\u5361\u7247\u5DF2\u5728\u522B\u5904\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5" : "\u4FDD\u5B58\u4FEE\u6539\u5931\u8D25");
      }
    } finally {
      setBusy(false);
    }
  };
  const handleTransition = async (card, action) => {
    setBusy(true);
    setErrorText("");
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}/${action}`, {
        method: "POST",
        body: JSON.stringify({ expectedVersion: card.version })
      });
      if (res.ok) {
        await loadCards();
        store.announce(action === "archive" ? "\u5DF2\u5F52\u6863\u77E5\u8BC6\u5361\u7247\uFF0C\u53EF\u5728\u300C\u5DF2\u5F52\u6863\u300D\u7B5B\u9009\u4E0B\u6062\u590D\u6216\u5220\u9664" : "\u5DF2\u786E\u8BA4\u77E5\u8BC6\u5361\u7247");
      } else {
        setErrorText("\u66F4\u65B0\u77E5\u8BC6\u72B6\u6001\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5");
      }
    } finally {
      setBusy(false);
    }
  };
  const handleRestore = async (card, targetStatus) => {
    setBusy(true);
    setErrorText("");
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}/restore`, {
        method: "POST",
        body: JSON.stringify({ expectedVersion: card.version, targetStatus })
      });
      if (res.ok) {
        await loadCards();
        store.announce(targetStatus === "confirmed" ? "\u5DF2\u6062\u590D\u5E76\u786E\u8BA4\u77E5\u8BC6\u5361\u7247" : "\u5DF2\u6062\u590D\u4E3A\u8349\u7A3F");
      } else {
        setErrorText("\u6062\u590D\u77E5\u8BC6\u5361\u7247\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5");
      }
    } finally {
      setBusy(false);
    }
  };
  const handleDelete = async (card) => {
    setBusy(true);
    setErrorText("");
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}?expectedVersion=${encodeURIComponent(String(card.version))}`, {
        method: "DELETE"
      });
      if (res.ok) {
        confirmDelete.disarm();
        await loadCards();
        store.announce("\u5DF2\u5220\u9664\u77E5\u8BC6\u5361\u7247");
      } else {
        setErrorText("\u5220\u9664\u77E5\u8BC6\u5361\u7247\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5");
      }
    } finally {
      setBusy(false);
    }
  };
  const beginEdit = (card) => {
    setEditingCard(card);
    setEditKind(card.kind);
    setEditTitle(card.title);
    setEditSummary(card.summary);
    setEditTagsRaw(card.tags.join(", "));
    setErrorText("");
  };
  return /* @__PURE__ */ jsx("div", { className: "fmail-wb-scroll", "data-testid": "fmail-knowledge-workbench", children: /* @__PURE__ */ jsxs("div", { className: "fmail-wb-inner", children: [
    /* @__PURE__ */ jsxs("header", { className: "fmail-page-header", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-page-header-left", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-page-icon", "aria-hidden": "true", children: /* @__PURE__ */ jsx(IconBookRules, { size: 18 }) }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-page-title-group", children: [
          /* @__PURE__ */ jsx("h3", { className: "fmail-page-title", children: "\u77E5\u8BC6\u4E0E\u89C4\u5219" }),
          /* @__PURE__ */ jsx("p", { className: "fmail-page-subtitle", children: "\u7BA1\u7406\u90AE\u4EF6\u77E5\u8BC6\u5361\u7247\u3001\u4F18\u5148\u7EA7\u5206\u8BCA\u89C4\u5219\u4E0E\u53EF\u590D\u7528\u529E\u516C\u6A21\u677F" })
        ] })
      ] }),
      /* @__PURE__ */ jsx("div", { className: "fmail-page-header-actions", children: /* @__PURE__ */ jsxs("div", { className: "fmail-workspace-tabs", role: "tablist", "aria-label": "\u77E5\u8BC6\u4E0E\u89C4\u5219\u5207\u6362", children: [
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": subTab === "cards",
            className: "fmail-workspace-tab",
            "data-active": subTab === "cards" ? "true" : "false",
            onClick: () => setSubTab("cards"),
            children: "\u77E5\u8BC6\u5361\u7247"
          }
        ),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": subTab === "rules",
            className: "fmail-workspace-tab",
            "data-active": subTab === "rules" ? "true" : "false",
            onClick: () => setSubTab("rules"),
            children: "\u4F18\u5148\u7EA7\u89C4\u5219"
          }
        ),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": subTab === "templates",
            className: "fmail-workspace-tab",
            "data-active": subTab === "templates" ? "true" : "false",
            onClick: () => setSubTab("templates"),
            children: "\u529E\u516C\u6A21\u677F"
          }
        )
      ] }) })
    ] }),
    subTab === "rules" ? /* @__PURE__ */ jsx(PriorityRulesPanel, { store }) : subTab === "templates" ? /* @__PURE__ */ jsx(TemplatesPanel, { store, onOpenSettings }) : /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head", children: [
        /* @__PURE__ */ jsxs("div", { children: [
          /* @__PURE__ */ jsxs("h3", { className: "fmail-wb-card-title fmail-wb-card-title-row", children: [
            /* @__PURE__ */ jsx(IconCard, { size: 15 }),
            /* @__PURE__ */ jsx("span", { children: "\u90AE\u4EF6\u77E5\u8BC6\u5361\u7247" })
          ] }),
          /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u77E5\u8BC6\u5361\u7247\u7ECF\u786E\u8BA4\u540E\uFF0C\u65B9\u53EF\u88AB\u5BF9\u8BDD\u68C0\u7D22\u5F15\u7528\uFF1B\u7F16\u8F91\u5DF2\u786E\u8BA4\u5361\u7247\u5C06\u9000\u56DE\u8349\u7A3F\u3002\u5DF2\u5F52\u6863\u5361\u7247\u4FDD\u7559\u5728\u672C\u673A\uFF0C\u53EF\u5728\u300C\u5DF2\u5F52\u6863\u300D\u7B5B\u9009\u4E0B\u6062\u590D\u6216\u5220\u9664\u3002" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
          /* @__PURE__ */ jsx(
            "input",
            {
              type: "search",
              className: "fmail-wb-input",
              "aria-label": "\u5173\u952E\u8BCD\u7B5B\u9009\u77E5\u8BC6",
              placeholder: "\u7B5B\u9009\u6807\u9898/\u6458\u8981/\u6807\u7B7E",
              value: keywordFilter,
              onKeyDown: guardImeEnter,
              onChange: (e) => setKeywordFilter(e.target.value)
            }
          ),
          /* @__PURE__ */ jsxs(
            "select",
            {
              className: "fmail-wb-select",
              "aria-label": "\u7B5B\u9009\u77E5\u8BC6\u72B6\u6001",
              value: statusFilter,
              onChange: (e) => setStatusFilter(e.target.value),
              children: [
                /* @__PURE__ */ jsx("option", { value: "active", children: "\u8349\u7A3F\u4E0E\u5DF2\u786E\u8BA4" }),
                /* @__PURE__ */ jsx("option", { value: "all", children: "\u5168\u90E8\u72B6\u6001" }),
                /* @__PURE__ */ jsx("option", { value: "draft", children: "\u8349\u7A3F" }),
                /* @__PURE__ */ jsx("option", { value: "confirmed", children: "\u5DF2\u786E\u8BA4" }),
                /* @__PURE__ */ jsx("option", { value: "archived", children: "\u5DF2\u5F52\u6863" })
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "select",
            {
              className: "fmail-wb-select",
              "aria-label": "\u7B5B\u9009\u77E5\u8BC6\u7C7B\u578B",
              value: kindFilter,
              onChange: (e) => setKindFilter(e.target.value),
              children: [
                /* @__PURE__ */ jsx("option", { value: "all", children: "\u5168\u90E8\u7C7B\u578B" }),
                /* @__PURE__ */ jsx("option", { value: "summary", children: "\u6458\u8981" }),
                /* @__PURE__ */ jsx("option", { value: "decision", children: "\u51B3\u7B56" }),
                /* @__PURE__ */ jsx("option", { value: "fact", children: "\u4E8B\u5B9E" }),
                /* @__PURE__ */ jsx("option", { value: "process", children: "\u6D41\u7A0B" }),
                /* @__PURE__ */ jsx("option", { value: "contact_note", children: "\u8054\u7CFB\u4EBA\u5907\u6CE8" })
              ]
            }
          )
        ] })
      ] }),
      /* @__PURE__ */ jsxs("form", { className: "fmail-wb-form fmail-wb-edit-form", onSubmit: (e) => void handleCreate(e), children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-form-row-stretch", children: [
          /* @__PURE__ */ jsxs("select", { className: "fmail-wb-select", "aria-label": "\u77E5\u8BC6\u7C7B\u578B", value: kind, onChange: (e) => setKind(e.target.value), children: [
            /* @__PURE__ */ jsx("option", { value: "summary", children: "\u6458\u8981" }),
            /* @__PURE__ */ jsx("option", { value: "decision", children: "\u51B3\u7B56" }),
            /* @__PURE__ */ jsx("option", { value: "fact", children: "\u4E8B\u5B9E" }),
            /* @__PURE__ */ jsx("option", { value: "process", children: "\u6D41\u7A0B" }),
            /* @__PURE__ */ jsx("option", { value: "contact_note", children: "\u8054\u7CFB\u4EBA\u5907\u6CE8" })
          ] }),
          /* @__PURE__ */ jsx("input", { className: "fmail-wb-input fmail-wb-grow", placeholder: "\u5361\u7247\u6807\u9898", "aria-label": "\u5361\u7247\u6807\u9898", maxLength: 160, value: title, onKeyDown: guardImeEnter, onChange: (e) => setTitle(e.target.value) }),
          /* @__PURE__ */ jsx("input", { className: "fmail-wb-input fmail-wb-grow", placeholder: "\u6807\u7B7E\uFF08\u9017\u53F7\u5206\u9694\uFF09", "aria-label": "\u6807\u7B7E", value: tagsRaw, onKeyDown: guardImeEnter, onChange: (e) => setTagsRaw(e.target.value) })
        ] }),
        /* @__PURE__ */ jsx("textarea", { className: "fmail-wb-textarea", placeholder: "\u6838\u5FC3\u7ED3\u8BBA\u6216\u80CC\u666F\u6458\u8981\u2026", "aria-label": "\u6838\u5FC3\u6458\u8981", maxLength: 4e3, value: summary, onChange: (e) => setSummary(e.target.value) }),
        /* @__PURE__ */ jsx("div", { className: "fmail-batch-actions", children: /* @__PURE__ */ jsxs("button", { type: "submit", className: "fmail-btn", "data-variant": "accent", disabled: busy, children: [
          /* @__PURE__ */ jsx(IconPlus, { size: 13 }),
          /* @__PURE__ */ jsx("span", { children: "\u65B0\u5EFA\u8349\u7A3F" })
        ] }) })
      ] }),
      errorText ? /* @__PURE__ */ jsx("div", { className: "fmail-danger-note", role: "alert", children: errorText }) : null,
      loading && cards.length === 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-loading", "aria-busy": "true", "aria-label": "\u6B63\u5728\u52A0\u8F7D\u77E5\u8BC6\u5361\u7247", children: [
        /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-md" }),
        /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-sm" })
      ] }) : (() => {
        const kw = keywordFilter.trim().toLowerCase();
        const visibleCards = cards.filter((c) => {
          const statusMatch = statusFilter === "all" ? true : statusFilter === "active" ? c.status !== "archived" : c.status === statusFilter;
          const kindMatch = kindFilter === "all" || c.kind === kindFilter;
          const kwMatch = !kw || c.title.toLowerCase().includes(kw) || c.summary.toLowerCase().includes(kw) || c.tags.some((t) => t.toLowerCase().includes(kw));
          return statusMatch && kindMatch && kwMatch;
        });
        if (visibleCards.length === 0) {
          return /* @__PURE__ */ jsxs("div", { className: "fmail-wb-empty", children: [
            /* @__PURE__ */ jsx(IconCard, { size: 26, className: "fmail-empty-icon" }),
            /* @__PURE__ */ jsx("span", { children: cards.length === 0 ? "\u5C1A\u672A\u6C89\u6DC0\u77E5\u8BC6\u5361\u7247" : "\u5F53\u524D\u7B5B\u9009\u6761\u4EF6\u4E0B\u65E0\u5339\u914D\u5361\u7247" })
          ] });
        }
        return /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: visibleCards.map((card) => /* @__PURE__ */ jsx("li", { className: "fmail-wb-item", children: editingCard?.id === card.id ? /* @__PURE__ */ jsxs("form", { className: "fmail-wb-form fmail-wb-edit-form", onSubmit: (e) => void handleSaveEdit(e), children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-form-row-stretch", children: [
            /* @__PURE__ */ jsxs(
              "select",
              {
                className: "fmail-wb-select",
                "aria-label": "\u7F16\u8F91\u77E5\u8BC6\u7C7B\u578B",
                value: editKind,
                onChange: (e) => setEditKind(e.target.value),
                children: [
                  /* @__PURE__ */ jsx("option", { value: "summary", children: "\u6458\u8981" }),
                  /* @__PURE__ */ jsx("option", { value: "decision", children: "\u51B3\u7B56" }),
                  /* @__PURE__ */ jsx("option", { value: "fact", children: "\u4E8B\u5B9E" }),
                  /* @__PURE__ */ jsx("option", { value: "process", children: "\u6D41\u7A0B" }),
                  /* @__PURE__ */ jsx("option", { value: "contact_note", children: "\u8054\u7CFB\u4EBA\u5907\u6CE8" })
                ]
              }
            ),
            /* @__PURE__ */ jsx("input", { className: "fmail-wb-input fmail-wb-grow", "aria-label": "\u7F16\u8F91\u6807\u9898", maxLength: 160, value: editTitle, onKeyDown: guardImeEnter, onChange: (e) => setEditTitle(e.target.value) }),
            /* @__PURE__ */ jsx("input", { className: "fmail-wb-input fmail-wb-grow", "aria-label": "\u7F16\u8F91\u6807\u7B7E", value: editTagsRaw, onKeyDown: guardImeEnter, onChange: (e) => setEditTagsRaw(e.target.value) })
          ] }),
          /* @__PURE__ */ jsx("textarea", { className: "fmail-wb-textarea", "aria-label": "\u7F16\u8F91\u6458\u8981", maxLength: 4e3, value: editSummary, onChange: (e) => setEditSummary(e.target.value) }),
          card.status === "confirmed" ? /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: "\u4FEE\u6539\u5DF2\u786E\u8BA4\u5361\u7247\u5C06\u9000\u56DE\u8349\u7A3F\uFF0C\u91CD\u65B0\u786E\u8BA4\u540E\u751F\u6548\u3002" }) : null,
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            /* @__PURE__ */ jsx("button", { type: "submit", className: "fmail-btn fmail-btn-compact", "data-variant": "accent", disabled: busy, children: "\u4FDD\u5B58" }),
            /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => setEditingCard(null), children: "\u53D6\u6D88" })
          ] })
        ] }) : /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
            /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-title", children: [
              card.title,
              " ",
              /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: KNOWLEDGE_KIND_LABEL[card.kind] }),
              " ",
              /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": card.status === "confirmed" ? "ok" : void 0, children: card.status === "confirmed" ? "\u5DF2\u786E\u8BA4" : card.status === "archived" ? "\u5DF2\u5F52\u6863" : "\u8349\u7A3F" })
            ] }),
            /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: card.summary }),
            card.tags.length > 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-wb-tags", children: card.tags.map((tag) => /* @__PURE__ */ jsx("span", { className: "fmail-wb-tag", children: tag }, tag)) }) : null
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            card.sourceMessageId && onOpenMessage ? /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                onClick: () => onOpenMessage(card.sourceFolderId ?? "", card.sourceMessageId),
                children: "\u67E5\u770B\u539F\u90AE\u4EF6"
              }
            ) : null,
            card.status !== "archived" ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => beginEdit(card), children: "\u7F16\u8F91" }) : null,
            card.status === "draft" ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", "data-variant": "accent", disabled: busy, onClick: () => void handleTransition(card, "confirm"), children: "\u786E\u8BA4" }) : null,
            card.status !== "archived" ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => void handleTransition(card, "archive"), children: "\u5F52\u6863" }) : /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => void handleRestore(card, "draft"), children: "\u6062\u590D\u4E3A\u8349\u7A3F" }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", "data-variant": "accent", disabled: busy, onClick: () => void handleRestore(card, "confirmed"), children: "\u6062\u590D\u5E76\u786E\u8BA4" })
            ] }),
            card.status === "archived" || card.status === "draft" ? confirmDelete.isArmed(card.id) ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", "data-variant": "danger", disabled: busy, onClick: () => void handleDelete(card), children: "\u786E\u8BA4\u5220\u9664" }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => confirmDelete.disarm(), children: "\u53D6\u6D88" })
            ] }) : /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", "data-variant": "ghost", disabled: busy, onClick: () => confirmDelete.arm(card.id), children: "\u5220\u9664" }) : null
          ] })
        ] }) }, card.id)) });
      })()
    ] })
  ] }) });
}

// src/ui/MailList.tsx
var React14 = __toESM(require("react"), 1);
function formatShortTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = /* @__PURE__ */ new Date();
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const hhmm = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return hhmm;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYesterday = date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate();
  if (isYesterday) return `\u6628\u5929 ${hhmm}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
  }
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
}
function highlightMatch(text, query) {
  const needle = query.trim();
  if (!needle || !text) return text;
  const lowerText = text.toLowerCase();
  const lowerNeedle = needle.toLowerCase();
  const parts = [];
  let cursor = 0;
  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerNeedle, cursor);
    if (idx < 0) {
      parts.push(text.slice(cursor));
      break;
    }
    if (idx > cursor) parts.push(text.slice(cursor, idx));
    parts.push(/* @__PURE__ */ jsx("mark", { className: "fmail-match-mark", children: text.slice(idx, idx + needle.length) }, idx));
    cursor = idx + needle.length;
  }
  return parts;
}
function MailList({
  items,
  selectedId,
  activeFolderRole,
  searchQuery = "",
  onSelect,
  supportsReadState = false,
  togglingRead = false,
  onToggleRead,
  selectedBatchIds = [],
  onToggleBatchId,
  onClearBatch,
  onBatchAction,
  batchBusy = false,
  loading,
  totalCount = null,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  hasActiveFilter = false,
  onClearFilters,
  onSync,
  syncing = false,
  connected = true,
  unreadReconcileBanner = null,
  emptyHint = null
}) {
  const listRef = React14.useRef(null);
  const prevSelectedIdRef = React14.useRef(null);
  React14.useEffect(() => {
    if (!selectedId) {
      prevSelectedIdRef.current = null;
      return;
    }
    if (selectedId === prevSelectedIdRef.current) return;
    const rows = Array.from(listRef.current?.querySelectorAll("[data-mail-row-id]") ?? []);
    const target = rows.find((row) => row.dataset.mailRowId === selectedId);
    if (!target) return;
    prevSelectedIdRef.current = selectedId;
    target.scrollIntoView?.({ block: "nearest" });
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const listOwnsFocus = !active || active === document.body || Boolean(listRef.current?.contains(active));
    if (listOwnsFocus) {
      target.focus({ preventScroll: true });
    }
  }, [selectedId, items]);
  if (loading && items.length === 0) {
    return /* @__PURE__ */ jsx("div", { className: "fmail-list-scroll", "aria-busy": "true", "aria-label": "\u6B63\u5728\u52A0\u8F7D\u90AE\u4EF6", children: [0, 1, 2, 3, 4].map((key) => /* @__PURE__ */ jsxs("div", { className: "fmail-list-skeleton-row", "aria-hidden": "true", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-list-skeleton-head", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-skeleton-line" }),
        /* @__PURE__ */ jsx("span", { className: "fmail-skeleton-line fmail-skeleton-time" })
      ] }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-subject" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-snippet" })
    ] }, key)) });
  }
  const renderUnreadReconcileBanner = () => unreadReconcileBanner ? /* @__PURE__ */ jsxs("div", { className: "fmail-batch-bar", role: "status", "data-testid": "fmail-unread-reconcile-banner", children: [
    /* @__PURE__ */ jsxs("span", { children: [
      "\u5DF2\u52A0\u8F7D\u672A\u8BFB ",
      unreadReconcileBanner.loaded,
      " \u5C01\uFF0C\u6536\u4EF6\u7BB1\u5171 ",
      unreadReconcileBanner.total,
      " \u5C01\u672A\u8BFB"
    ] }),
    /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
      unreadReconcileBanner.canLoadMore && unreadReconcileBanner.onLoadMore ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: unreadReconcileBanner.onLoadMore, children: "\u52A0\u8F7D\u66F4\u591A" }) : null,
      unreadReconcileBanner.onSync ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: syncing, onClick: unreadReconcileBanner.onSync, children: "\u5237\u65B0\u540C\u6B65" }) : null
    ] })
  ] }) : null;
  if (items.length === 0) {
    return /* @__PURE__ */ jsxs("div", { className: "fmail-list-scroll", children: [
      renderUnreadReconcileBanner(),
      /* @__PURE__ */ jsxs("div", { className: "fmail-empty fmail-empty-state", children: [
        /* @__PURE__ */ jsx(EmptyMailboxIllustration, { size: 52, className: "fmail-empty-icon" }),
        /* @__PURE__ */ jsx("strong", { className: "fmail-empty-title", children: hasActiveFilter ? "\u6CA1\u6709\u7B26\u5408\u7B5B\u9009\u6761\u4EF6\u7684\u90AE\u4EF6" : "\u5F53\u524D\u6587\u4EF6\u5939\u6682\u65E0\u90AE\u4EF6" }),
        /* @__PURE__ */ jsx("p", { className: "fmail-empty-copy", children: hasActiveFilter ? "\u53EF\u8C03\u6574\u5173\u952E\u8BCD\u6216\u6E05\u9664\u7B5B\u9009\u6761\u4EF6\u3002" : connected ? "\u53EF\u70B9\u51FB\u4E0B\u65B9\u6309\u94AE\u5237\u65B0\u6700\u65B0\u90AE\u4EF6\u3002" : "\u8FDE\u63A5\u90AE\u7BB1\u540E\u5373\u53EF\u67E5\u770B\u90AE\u4EF6\u3002" }),
        emptyHint,
        hasActiveFilter && onClearFilters ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: onClearFilters, children: "\u6E05\u9664\u7B5B\u9009" }) : connected && onSync ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: syncing, onClick: onSync, children: syncing ? "\u540C\u6B65\u4E2D\u2026" : "\u5237\u65B0\u540C\u6B65" }) : null
      ] })
    ] });
  }
  const tabbableId = items.some((item) => item.id === selectedId) ? selectedId : items[0]?.id ?? null;
  const showReadToggle = supportsReadState && typeof onToggleRead === "function";
  const batchSet = new Set(selectedBatchIds);
  const showBatchCheck = typeof onToggleBatchId === "function";
  const resolvedTotal = typeof totalCount === "number" && Number.isFinite(totalCount) && totalCount >= items.length ? totalCount : null;
  const footerMeta = resolvedTotal !== null ? hasMore ? `\u5DF2\u52A0\u8F7D ${items.length} / \u5171 ${resolvedTotal} \u5C01` : `\u5DF2\u663E\u793A\u5168\u90E8 ${resolvedTotal} \u5C01` : hasMore ? `\u5DF2\u52A0\u8F7D ${items.length} \u5C01` : `\u5DF2\u663E\u793A\u5168\u90E8 ${items.length} \u5C01`;
  return /* @__PURE__ */ jsxs("div", { className: "fmail-list-scroll", ref: listRef, children: [
    renderUnreadReconcileBanner(),
    selectedBatchIds.length > 0 && onBatchAction ? /* @__PURE__ */ jsxs("div", { className: "fmail-batch-bar", role: "status", "data-testid": "fmail-batch-bar", children: [
      /* @__PURE__ */ jsxs("span", { children: [
        "\u5DF2\u9009 ",
        selectedBatchIds.length,
        " \u5C01"
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: batchBusy, onClick: () => onBatchAction("mark_read"), children: "\u5DF2\u8BFB" }),
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: batchBusy, onClick: () => onBatchAction("mark_unread"), children: "\u672A\u8BFB" }),
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: batchBusy, onClick: () => onBatchAction("triage_done"), children: "\u5DF2\u5B8C\u6210" }),
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: batchBusy, onClick: () => onBatchAction("triage_archive"), children: "\u5F52\u6863" }),
        onClearBatch ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: onClearBatch, children: "\u53D6\u6D88" }) : null
      ] })
    ] }) : null,
    /* @__PURE__ */ jsx("ul", { className: "fmail-message-list", role: "list", "aria-label": "\u90AE\u4EF6\u5217\u8868", children: items.map((item) => {
      const selected = item.id === selectedId;
      const isSentFolder = activeFolderRole === "sent";
      const sender = isSentFolder && item.toSummary ? `\u81F4\uFF1A${item.toSummary}` : item.from.name || item.from.email || "\u672A\u77E5\u53D1\u4EF6\u4EBA";
      const readActionLabel = item.isRead ? "\u6807\u4E3A\u672A\u8BFB" : "\u6807\u4E3A\u5DF2\u8BFB";
      return /* @__PURE__ */ jsxs(
        "li",
        {
          className: "fmail-list-item",
          "data-selected": selected ? "true" : "false",
          "data-unread": item.isRead ? "false" : "true",
          "data-has-read-toggle": showReadToggle ? "true" : "false",
          "data-batch-mode": selectedBatchIds.length > 0 ? "true" : "false",
          children: [
            showBatchCheck ? /* @__PURE__ */ jsx("label", { className: "fmail-list-check-slot", "data-checked": batchSet.has(item.id) ? "true" : "false", children: /* @__PURE__ */ jsx(
              "input",
              {
                type: "checkbox",
                className: "fmail-list-check",
                "aria-label": `\u9009\u62E9\u90AE\u4EF6\uFF1A${item.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09"}`,
                checked: batchSet.has(item.id),
                onClick: (event) => event.stopPropagation(),
                onChange: () => onToggleBatchId?.(item.id)
              }
            ) }) : null,
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-list-row",
                "aria-current": selected ? "true" : void 0,
                "data-selected": selected ? "true" : "false",
                "data-unread": item.isRead ? "false" : "true",
                "data-mail-row-id": item.id,
                tabIndex: item.id === tabbableId ? 0 : -1,
                onClick: () => onSelect(item.id),
                children: [
                  /* @__PURE__ */ jsxs("div", { className: "fmail-list-row-head", children: [
                    /* @__PURE__ */ jsxs("span", { className: "fmail-list-sender", children: [
                      /* @__PURE__ */ jsx(
                        AvatarBadge,
                        {
                          name: sender,
                          seed: item.from.email || sender,
                          size: 20,
                          className: "fmail-list-avatar"
                        }
                      ),
                      !item.isRead ? /* @__PURE__ */ jsx("span", { className: "fmail-unread-dot", "aria-hidden": "true" }) : null,
                      isImportantPriority(item.priority) ? /* @__PURE__ */ jsx("span", { className: "fmail-prio-badge", "data-prio": item.priority, children: formatPriorityLabel(item.priority) }) : null,
                      /* @__PURE__ */ jsx("span", { className: "fmail-list-sender-text", children: highlightMatch(sender, searchQuery) })
                    ] }),
                    /* @__PURE__ */ jsxs("span", { className: "fmail-list-meta-right", children: [
                      item.hasAttachment ? /* @__PURE__ */ jsx("span", { role: "img", "aria-label": "\u542B\u9644\u4EF6", className: "fmail-attach-icon", children: /* @__PURE__ */ jsx(IconPaperclip, { size: 13 }) }) : null,
                      /* @__PURE__ */ jsx("span", { className: "fmail-list-time", children: formatShortTime(item.receivedAt) })
                    ] })
                  ] }),
                  /* @__PURE__ */ jsx("div", { className: "fmail-list-subject", children: highlightMatch(item.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09", searchQuery) }),
                  /* @__PURE__ */ jsxs("div", { className: "fmail-list-row-head", children: [
                    /* @__PURE__ */ jsx("span", { className: "fmail-list-snippet", children: item.snippet ? highlightMatch(item.snippet, searchQuery) : " " }),
                    (() => {
                      const badges = [];
                      if (item.spamState === "spam") badges.push({ key: "spam", label: "\u5783\u573E\u90AE\u4EF6", tone: "danger" });
                      if (item.spamState === "unknown") badges.push({ key: "unknown", label: "\u672A\u5224\u7EA7", tone: "warn" });
                      if (item.triageState === "archived") badges.push({ key: "archived", label: "\u5DF2\u5F52\u6863", testId: "fmail-list-archived-badge" });
                      if (item.triageState === "snoozed") badges.push({ key: "snoozed", label: "\u5DF2\u5EF6\u540E", tone: "warn", testId: "fmail-list-snoozed-badge" });
                      if (item.triageState === "done") badges.push({ key: "done", label: "\u5DF2\u5B8C\u6210", tone: "ok" });
                      if (item.replied) badges.push({ key: "replied", label: "\u5DF2\u56DE\u590D", tone: "ok" });
                      const shown = badges.slice(0, 2);
                      const overflow = badges.length - shown.length;
                      return /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
                        shown.map((b) => /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": b.tone, "data-testid": b.testId, children: b.label }, b.key)),
                        overflow > 0 ? /* @__PURE__ */ jsxs("span", { className: "fmail-badge", title: badges.slice(2).map((b) => b.label).join("\u3001"), children: [
                          "+",
                          overflow
                        ] }) : null
                      ] });
                    })()
                  ] })
                ]
              }
            ),
            showReadToggle ? /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-list-read-toggle",
                "aria-label": `${readActionLabel}\uFF1A${item.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09"}`,
                title: readActionLabel,
                disabled: togglingRead,
                onClick: (event) => {
                  event.stopPropagation();
                  onToggleRead?.(item, !item.isRead);
                },
                children: item.isRead ? /* @__PURE__ */ jsx(IconMailUnread, { size: 13 }) : /* @__PURE__ */ jsx(IconMailRead, { size: 13 })
              }
            ) : null
          ]
        },
        item.id
      );
    }) }),
    /* @__PURE__ */ jsxs("div", { className: "fmail-list-more", children: [
      /* @__PURE__ */ jsx("span", { className: "fmail-list-more-meta", children: footerMeta }),
      hasMore && onLoadMore ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: loadingMore, onClick: onLoadMore, children: loadingMore ? "\u52A0\u8F7D\u4E2D\u2026" : "\u52A0\u8F7D\u66F4\u591A" }) : null
    ] })
  ] });
}

// src/ui/Reader.tsx
var React17 = __toESM(require("react"), 1);

// src/ui/MailContactHeader.tsx
var React15 = __toESM(require("react"), 1);
function parseContactEntry(entry) {
  if (entry && typeof entry === "object") {
    const obj = entry;
    const email = String(obj.email ?? obj.address ?? "").trim();
    const name = String(obj.name ?? "").trim();
    if (!email && !name) return null;
    const displayName = name || (email.includes("@") ? email.split("@")[0] : email) || "\u8054\u7CFB\u4EBA";
    return { name: displayName, email, raw: name && email ? `${name} <${email}>` : email || name };
  }
  const text = String(entry ?? "").trim();
  if (!text) return null;
  const lt = text.lastIndexOf("<");
  const gt = text.lastIndexOf(">");
  if (lt >= 0 && gt > lt) {
    const email = text.slice(lt + 1, gt).trim();
    const rawName = text.slice(0, lt).trim().replace(/^["']|["']$/gu, "").trim();
    const name = rawName || (email.includes("@") ? email.split("@")[0] : email) || "\u8054\u7CFB\u4EBA";
    return { name, email, raw: text };
  }
  if (text.includes("@")) {
    return { name: text.split("@")[0] || text, email: text, raw: text };
  }
  return { name: text, email: "", raw: text };
}
function parseContactList(items) {
  if (!Array.isArray(items)) return [];
  const out = [];
  for (const item of items) {
    const parsed = parseContactEntry(item);
    if (parsed) out.push(parsed);
  }
  return out;
}
async function copyTextSafe(text) {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  return false;
}
function MailContactHeader({
  messageId = "",
  fromName = "",
  fromEmail = "",
  toList,
  ccList,
  receivedLabel,
  senderDomain = null,
  onCopyEmail
}) {
  const [expanded, setExpanded] = React15.useState(false);
  const [copiedKey, setCopiedKey] = React15.useState(null);
  const timerRef = React15.useRef(null);
  React15.useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);
  React15.useEffect(() => {
    setExpanded(false);
    setCopiedKey(null);
  }, [messageId, fromEmail, receivedLabel]);
  const toContacts = React15.useMemo(() => parseContactList(toList), [toList]);
  const ccContacts = React15.useMemo(() => parseContactList(ccList), [ccList]);
  const totalRecipients = toContacts.length + ccContacts.length;
  const senderDisplayName = fromName || fromEmail || "\u672A\u77E5\u53D1\u4EF6\u4EBA";
  const showExternalBadge = senderDomain?.scope === "external";
  const triggerCopied = (key, value, notice) => {
    void copyTextSafe(value).then((ok) => {
      if (!ok) {
        onCopyEmail?.("\u5F53\u524D\u73AF\u5883\u65E0\u6CD5\u81EA\u52A8\u590D\u5236\uFF0C\u8BF7\u624B\u52A8\u9009\u62E9\u90AE\u7BB1\u5730\u5740");
        return;
      }
      setCopiedKey(key);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopiedKey(null), 1600);
      onCopyEmail?.(notice);
    });
  };
  const handleCopyAll = (event) => {
    event.stopPropagation();
    const seen = /* @__PURE__ */ new Set();
    const all = [];
    for (const addr of [fromEmail, ...toContacts.map((c) => c.email), ...ccContacts.map((c) => c.email)]) {
      const clean = addr.trim();
      if (!clean) continue;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      all.push(clean);
    }
    if (all.length === 0) return;
    triggerCopied("all", all.join(", "), `\u5DF2\u590D\u5236 ${all.length} \u4F4D\u8054\u7CFB\u4EBA\u90AE\u7BB1`);
  };
  const toggleExpanded = () => {
    if (totalRecipients > 0) setExpanded((prev) => !prev);
  };
  const firstRecipientName = toContacts[0]?.name || ccContacts[0]?.name || "\u6536\u4EF6\u4EBA";
  const toggleLabel = expanded ? "\u6536\u8D77\u8054\u7CFB\u4EBA" : `\u81F3 ${firstRecipientName}${totalRecipients > 1 ? ` \u7B49 ${totalRecipients} \u4EBA` : ""}`;
  return /* @__PURE__ */ jsxs(
    "div",
    {
      className: "fmail-contact-card",
      "data-expanded": expanded ? "true" : "false",
      "data-testid": "fmail-contact-header",
      children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-contact-main", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-contact-sender-block", children: [
            /* @__PURE__ */ jsx(
              AvatarBadge,
              {
                name: fromName || fromEmail,
                seed: fromEmail || fromName,
                size: 34
              }
            ),
            /* @__PURE__ */ jsxs("div", { className: "fmail-contact-sender-meta", children: [
              /* @__PURE__ */ jsxs("div", { className: "fmail-contact-sender-row", children: [
                /* @__PURE__ */ jsx("span", { className: "fmail-reader-sender", children: senderDisplayName }),
                showExternalBadge ? /* @__PURE__ */ jsx(
                  "span",
                  {
                    className: "fmail-badge fmail-external-badge",
                    "data-tone": "warn",
                    "data-testid": "fmail-external-sender-badge",
                    title: `\u6765\u81EA\u5916\u90E8\u57DF\u540D ${senderDomain?.domain ?? ""}\uFF0C\u6D89\u53CA\u654F\u611F\u4FE1\u606F\u6216\u9644\u4EF6\u65F6\u8BF7\u6838\u5BF9\u53D1\u4EF6\u4EBA`,
                    children: "\u5916\u90E8\u90AE\u4EF6"
                  }
                ) : null,
                fromEmail ? /* @__PURE__ */ jsxs(
                  "button",
                  {
                    type: "button",
                    className: "fmail-contact-email-pill",
                    "data-copied": copiedKey === "sender" ? "true" : "false",
                    "aria-label": copiedKey === "sender" ? "\u5DF2\u590D\u5236\u53D1\u4EF6\u4EBA\u90AE\u7BB1" : `\u590D\u5236\u53D1\u4EF6\u4EBA\u90AE\u7BB1\uFF1A${fromEmail}`,
                    title: copiedKey === "sender" ? "\u5DF2\u590D\u5236" : "\u70B9\u51FB\u590D\u5236\u53D1\u4EF6\u4EBA\u90AE\u7BB1",
                    onClick: (event) => {
                      event.stopPropagation();
                      triggerCopied("sender", fromEmail, "\u5DF2\u590D\u5236\u53D1\u4EF6\u4EBA\u90AE\u7BB1");
                    },
                    children: [
                      /* @__PURE__ */ jsxs("span", { children: [
                        "<",
                        fromEmail,
                        ">"
                      ] }),
                      copiedKey === "sender" ? /* @__PURE__ */ jsx(IconCheck, { size: 11 }) : /* @__PURE__ */ jsx(IconCopy, { size: 11 })
                    ]
                  }
                ) : null
              ] }),
              receivedLabel ? /* @__PURE__ */ jsx("span", { className: "fmail-list-time fmail-contact-time-inline", children: receivedLabel }) : null
            ] })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-contact-actions", children: [
            receivedLabel ? /* @__PURE__ */ jsx("span", { className: "fmail-list-time fmail-contact-time-right", children: receivedLabel }) : null,
            totalRecipients > 0 ? /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact fmail-contact-toggle-btn",
                "data-active": expanded ? "true" : "false",
                "aria-expanded": expanded,
                onClick: (event) => {
                  event.stopPropagation();
                  toggleExpanded();
                },
                children: [
                  /* @__PURE__ */ jsx("span", { children: toggleLabel }),
                  /* @__PURE__ */ jsx(
                    IconChevronDown,
                    {
                      size: 12,
                      className: expanded ? "fmail-chevron-rotated" : void 0
                    }
                  )
                ]
              }
            ) : null,
            fromEmail || totalRecipients > 0 ? /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact fmail-btn-toolbar fmail-contact-copy-all",
                title: "\u590D\u5236\u53D1\u4EF6\u4EBA\u3001\u6536\u4EF6\u4EBA\u548C\u6284\u9001\u5168\u5458\u90AE\u7BB1",
                onClick: handleCopyAll,
                children: [
                  copiedKey === "all" ? /* @__PURE__ */ jsx(IconCheck, { size: 12 }) : /* @__PURE__ */ jsx(IconCopy, { size: 12 }),
                  /* @__PURE__ */ jsx("span", { children: copiedKey === "all" ? "\u5DF2\u590D\u5236" : "\u590D\u5236\u5168\u5458" })
                ]
              }
            ) : null
          ] })
        ] }),
        expanded && totalRecipients > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-contact-drawer", "data-testid": "fmail-contact-drawer", children: [
          toContacts.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-contact-group", children: [
            /* @__PURE__ */ jsxs("span", { className: "fmail-contact-group-label", "data-kind": "to", children: [
              "\u6536\u4EF6\u4EBA\uFF08",
              toContacts.length,
              " \u4EBA\uFF09"
            ] }),
            /* @__PURE__ */ jsx("div", { className: "fmail-contact-chip-list", children: toContacts.map((contact, idx) => {
              const key = `to:${idx}:${contact.email}`;
              const copied = copiedKey === key;
              return /* @__PURE__ */ jsxs(
                "button",
                {
                  type: "button",
                  className: "fmail-contact-chip",
                  "data-copied": copied ? "true" : "false",
                  disabled: !contact.email,
                  title: contact.email ? `\u70B9\u51FB\u590D\u5236\uFF1A${contact.email}` : contact.name,
                  onClick: (event) => {
                    event.stopPropagation();
                    if (contact.email) {
                      triggerCopied(key, contact.email, `\u5DF2\u590D\u5236\uFF1A${contact.email}`);
                    }
                  },
                  children: [
                    /* @__PURE__ */ jsx(AvatarBadge, { name: contact.name, seed: contact.email || contact.name, className: "fmail-contact-chip-avatar", size: 16 }),
                    /* @__PURE__ */ jsx("strong", { className: "fmail-contact-chip-name", children: contact.name }),
                    contact.email && contact.email !== contact.name ? /* @__PURE__ */ jsxs("span", { className: "fmail-contact-chip-email", children: [
                      "<",
                      contact.email,
                      ">"
                    ] }) : null,
                    copied ? /* @__PURE__ */ jsx(IconCheck, { size: 11 }) : null
                  ]
                },
                key
              );
            }) })
          ] }) : null,
          ccContacts.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-contact-group", children: [
            /* @__PURE__ */ jsxs("span", { className: "fmail-contact-group-label", "data-kind": "cc", children: [
              "\u6284\u9001\uFF08",
              ccContacts.length,
              " \u4EBA\uFF09"
            ] }),
            /* @__PURE__ */ jsx("div", { className: "fmail-contact-chip-list", children: ccContacts.map((contact, idx) => {
              const key = `cc:${idx}:${contact.email}`;
              const copied = copiedKey === key;
              return /* @__PURE__ */ jsxs(
                "button",
                {
                  type: "button",
                  className: "fmail-contact-chip",
                  "data-copied": copied ? "true" : "false",
                  disabled: !contact.email,
                  title: contact.email ? `\u70B9\u51FB\u590D\u5236\uFF1A${contact.email}` : contact.name,
                  onClick: (event) => {
                    event.stopPropagation();
                    if (contact.email) {
                      triggerCopied(key, contact.email, `\u5DF2\u590D\u5236\uFF1A${contact.email}`);
                    }
                  },
                  children: [
                    /* @__PURE__ */ jsx(AvatarBadge, { name: contact.name, seed: contact.email || contact.name, className: "fmail-contact-chip-avatar", size: 16 }),
                    /* @__PURE__ */ jsx("strong", { className: "fmail-contact-chip-name", children: contact.name }),
                    contact.email && contact.email !== contact.name ? /* @__PURE__ */ jsxs("span", { className: "fmail-contact-chip-email", children: [
                      "<",
                      contact.email,
                      ">"
                    ] }) : null,
                    copied ? /* @__PURE__ */ jsx(IconCheck, { size: 11 }) : null
                  ]
                },
                key
              );
            }) })
          ] }) : null
        ] }) : null
      ]
    }
  );
}

// src/ui/RecallModal.tsx
var React16 = __toESM(require("react"), 1);
var RECALL_STATE_META = {
  pending_approval: { label: "\u5F85\u786E\u8BA4", tone: "warn" },
  submitting: { label: "\u6B63\u5728\u53D1\u8D77\u64A4\u56DE\u2026", tone: "idle" },
  recalled: { label: "\u5DF2\u5B8C\u6210\u64A4\u56DE\u8BF7\u6C42", tone: "ok" },
  failed: { label: "\u64A4\u56DE\u5931\u8D25", tone: "error" },
  failed_known: { label: "\u64A4\u56DE\u5931\u8D25", tone: "error" },
  recall_unverified: { label: "\u7ED3\u679C\u5F85\u6838\u9A8C \u2014 \u8BF7\u5728\u4F01\u4E1A\u90AE\u7BB1\u786E\u8BA4", tone: "warn" },
  cancelled: { label: "\u5DF2\u53D6\u6D88", tone: "idle" }
};
function isRecallFailureState(state) {
  return state === "failed" || state === "failed_known";
}
function isRecallTerminalState(state) {
  return state === "recalled" || state === "failed" || state === "failed_known" || state === "recall_unverified" || state === "cancelled";
}
function recipientStatusText(status, label) {
  if (label) return label;
  if (status === 0) return "\u5DF2\u64A4\u56DE";
  if (status === 1) return "\u5BF9\u65B9\u5DF2\u8BFB";
  if (status === 2) return "\u4E0D\u652F\u6301\u64A4\u56DE";
  return `\u72B6\u6001 ${status}`;
}
function RecallModal({ open, message, store, onClose, onRecallUpdated }) {
  const [submitting, setSubmitting] = React16.useState(false);
  const [errorText, setErrorText] = React16.useState("");
  const [result, setResult] = React16.useState(message.recall ?? null);
  const backdropRef = React16.useRef(null);
  const dialogRef = React16.useRef(null);
  const cancelRef = React16.useRef(null);
  const onRecallUpdatedRef = React16.useRef(onRecallUpdated);
  onRecallUpdatedRef.current = onRecallUpdated;
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });
  React16.useEffect(() => {
    if (!open) return void 0;
    setErrorText("");
    const initial = message.recall ?? null;
    setResult(initial);
    if (isRecallTerminalState(initial?.state)) return void 0;
    let cancelled = false;
    void store.apiFetch(
      `/recall-requests?messageId=${encodeURIComponent(message.id)}&limit=5`
    ).then((res) => {
      if (cancelled || !res.ok || !Array.isArray(res.data?.items) || res.data.items.length === 0) return;
      const latest = res.data.items[0];
      if (!latest?.id) return;
      setResult(latest);
      onRecallUpdatedRef.current(latest);
    }).catch(() => {
    });
    return () => {
      cancelled = true;
    };
  }, [message.id, message.recall, open, store]);
  useModalFocus(open, dialogRef, cancelRef, () => {
    if (!submitting) onClose();
  });
  if (!presence.mounted) return null;
  const isTerminal = isRecallTerminalState(result?.state);
  const hasPendingApproval = result?.state === "pending_approval" && Boolean(result.id);
  const toList = Array.isArray(message.to) ? message.to.map(String).filter(Boolean) : [];
  const stateMeta = result ? RECALL_STATE_META[result.state] : null;
  const handleConfirmRecall = async () => {
    if (submitting || isTerminal) return;
    setSubmitting(true);
    setErrorText("");
    try {
      let activeRecord = hasPendingApproval ? result : null;
      if (!activeRecord) {
        const createRes = await store.apiFetch(
          `/messages/${encodeURIComponent(message.id)}/recall-requests`,
          { method: "POST", body: JSON.stringify({}) }
        );
        if (!createRes.ok) {
          setErrorText(
            createRes.code === "STALE_REVISION" ? "\u8BE5\u90AE\u4EF6\u5DF2\u6709\u64A4\u56DE\u7ED3\u679C\uFF0C\u65E0\u9700\u91CD\u590D\u53D1\u8D77\u3002" : "\u5F53\u524D\u65E0\u6CD5\u53D1\u8D77\u64A4\u56DE\u8BF7\u6C42\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002"
          );
          return;
        }
        activeRecord = createRes.data;
        setResult(activeRecord);
        onRecallUpdated(activeRecord);
      }
      const confirmRes = await store.apiFetch(
        `/recall-requests/${encodeURIComponent(activeRecord.id)}/confirm`,
        { method: "POST", body: JSON.stringify({}) }
      );
      if (confirmRes.ok) {
        setResult(confirmRes.data);
        onRecallUpdated(confirmRes.data);
        store.announce(
          confirmRes.data.state === "recall_unverified" ? "\u64A4\u56DE\u7ED3\u679C\u5F85\u6838\u9A8C \u2014 \u8BF7\u5728\u4F01\u4E1A\u90AE\u7BB1\u786E\u8BA4" : confirmRes.data.state === "recalled" ? "\u5DF2\u5B8C\u6210\u90AE\u4EF6\u64A4\u56DE\u8BF7\u6C42" : "\u90AE\u4EF6\u64A4\u56DE\u5931\u8D25"
        );
      } else {
        setErrorText("\u64A4\u56DE\u8BF7\u6C42\u672A\u80FD\u786E\u8BA4\u7ED3\u679C\uFF0C\u8BF7\u7A0D\u540E\u5237\u65B0\u5DF2\u53D1\u9001\u5217\u8868\u6838\u5BF9\uFF0C\u5207\u52FF\u76F2\u76EE\u91CD\u590D\u64A4\u56DE\u3002");
      }
    } finally {
      setSubmitting(false);
    }
  };
  const handleCancelPending = async () => {
    if (submitting || !hasPendingApproval || !result) return;
    setSubmitting(true);
    setErrorText("");
    try {
      const cancelRes = await store.apiFetch(
        `/recall-requests/${encodeURIComponent(result.id)}/cancel`,
        { method: "POST", body: JSON.stringify({}) }
      );
      if (cancelRes.ok) {
        setResult(cancelRes.data);
        onRecallUpdated(cancelRes.data);
        store.announce("\u5DF2\u53D6\u6D88\u64A4\u56DE\u7533\u8BF7");
      } else {
        setErrorText("\u53D6\u6D88\u64A4\u56DE\u7533\u8BF7\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
      }
    } finally {
      setSubmitting(false);
    }
  };
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: backdropRef,
      className: "fmail-modal-backdrop",
      "data-motion": presence.phase,
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "\u64A4\u56DE\u5DF2\u53D1\u9001\u90AE\u4EF6\u786E\u8BA4",
      "data-testid": "fmail-recall-modal",
      onClick: (event) => {
        if (!submitting && event.target === event.currentTarget) onClose();
      },
      children: /* @__PURE__ */ jsxs("div", { className: "fmail-modal", "data-motion": presence.phase, ref: dialogRef, tabIndex: -1, children: [
        /* @__PURE__ */ jsx("div", { className: "fmail-modal-head", children: /* @__PURE__ */ jsxs("h3", { className: "fmail-title fmail-title-brand", children: [
          /* @__PURE__ */ jsx(IconUndoRecall, { size: 16 }),
          /* @__PURE__ */ jsx("span", { children: "\u64A4\u56DE\u5DF2\u53D1\u9001\u90AE\u4EF6" })
        ] }) }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-modal-body", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-confirm-summary", children: [
            /* @__PURE__ */ jsxs("span", { children: [
              "\u4E3B\u9898\uFF1A",
              /* @__PURE__ */ jsx("strong", { children: message.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09" })
            ] }),
            /* @__PURE__ */ jsxs("span", { children: [
              "\u6536\u4EF6\u4EBA\uFF1A",
              toList.length > 0 ? toList.join("\u3001") : "\u5DF2\u53D1\u9001\u6536\u4EF6\u4EBA"
            ] })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-banner fmail-confirm-challenge", role: "note", children: [
            /* @__PURE__ */ jsxs("strong", { className: "fmail-wb-card-title-row", children: [
              /* @__PURE__ */ jsx(IconAlertTriangle, { size: 14 }),
              /* @__PURE__ */ jsx("span", { children: "\u8BF7\u4E86\u89E3\u64A4\u56DE\u9650\u5236\uFF08\u4E0D\u53EF\u9006\u64CD\u4F5C\uFF09" })
            ] }),
            /* @__PURE__ */ jsx("span", { children: "\u4EC5\u540C\u57DF\u4F01\u4E1A\u90AE\u7BB1\u4E14\u5BF9\u65B9\u5C1A\u672A\u9605\u8BFB\u7684\u90AE\u4EF6\u53EF\u80FD\u64A4\u56DE\u6210\u529F\uFF1B\u53D1\u5F80\u5916\u90E8\u57DF\u7684\u90AE\u4EF6\u901A\u5E38\u65E0\u6CD5\u64A4\u56DE\u3002\u7F51\u7EDC\u5F02\u5E38\u65F6\u7CFB\u7EDF\u4E0D\u4F1A\u81EA\u52A8\u91CD\u8BD5\uFF0C\u907F\u514D\u91CD\u590D\u89E6\u53D1\u3002" })
          ] }),
          errorText ? /* @__PURE__ */ jsx("div", { className: "fmail-danger-note", role: "alert", children: errorText }) : null,
          result && stateMeta ? /* @__PURE__ */ jsxs(
            "div",
            {
              className: isRecallFailureState(result.state) ? "fmail-danger-note" : result.state === "recalled" ? "fmail-confirm-summary" : "fmail-banner fmail-confirm-challenge",
              role: "status",
              "data-testid": "fmail-recall-result",
              children: [
                /* @__PURE__ */ jsxs("span", { className: "fmail-status-pill", "data-tone": stateMeta.tone === "idle" ? void 0 : stateMeta.tone, children: [
                  /* @__PURE__ */ jsx("span", { className: "fmail-status-dot", "aria-hidden": "true" }),
                  stateMeta.label
                ] }),
                result.recipientsResult.length > 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-recall-recipients", children: result.recipientsResult.map((rc) => /* @__PURE__ */ jsxs("span", { className: "fmail-status-pill", children: [
                  rc.emailAddress,
                  " \xB7 ",
                  recipientStatusText(rc.status, rc.label)
                ] }, rc.emailAddress)) }) : null
              ]
            }
          ) : null
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-modal-foot", children: [
          /* @__PURE__ */ jsx(
            "button",
            {
              ref: cancelRef,
              type: "button",
              className: "fmail-btn",
              "data-variant": isTerminal ? "primary" : void 0,
              disabled: submitting,
              onClick: onClose,
              children: isTerminal ? "\u5173\u95ED" : "\u53D6\u6D88"
            }
          ),
          hasPendingApproval ? /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-btn",
              disabled: submitting,
              onClick: () => void handleCancelPending(),
              children: "\u53D6\u6D88\u64A4\u56DE\u7533\u8BF7"
            }
          ) : null,
          !isTerminal ? /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-btn",
              "data-variant": "danger",
              disabled: submitting,
              onClick: () => void handleConfirmRecall(),
              children: submitting ? "\u64A4\u56DE\u4E2D\u2026" : "\u786E\u8BA4\u64A4\u56DE"
            }
          ) : null
        ] })
      ] })
    }
  );
}

// src/ui/Reader.tsx
function escapeHtmlAttr(value) {
  return String(value ?? "").replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
function unescapeHtmlAttr(value) {
  return String(value ?? "").replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}
function buildSnoozePresets(nowMs = Date.now()) {
  const CST_MS = 8 * 36e5;
  const cstNow = new Date(nowMs + CST_MS);
  const y = cstNow.getUTCFullYear();
  const m = cstNow.getUTCMonth();
  const d = cstNow.getUTCDate();
  const dow = cstNow.getUTCDay();
  const toUtcIsoFromCst = (year, month, day, hour, minute) => new Date(Date.UTC(year, month, day, hour, minute) - CST_MS).toISOString();
  const today18 = toUtcIsoFromCst(y, m, d, 18, 0);
  const tomorrow9 = toUtcIsoFromCst(y, m, d + 1, 9, 0);
  const daysToMon = dow === 0 ? 1 : 8 - dow;
  const nextMon9 = toUtcIsoFromCst(y, m, d + daysToMon, 9, 0);
  const presets = [
    { key: "2h", label: "2 \u5C0F\u65F6\u540E", iso: new Date(nowMs + 2 * 36e5).toISOString() }
  ];
  if (Date.parse(today18) > nowMs + 15 * 6e4) {
    presets.push({ key: "today18", label: "\u4ECA\u5929 18:00", iso: today18 });
  }
  presets.push(
    { key: "tomorrow9", label: "\u660E\u5929 09:00", iso: tomorrow9 },
    { key: "nextmon9", label: "\u4E0B\u5468\u4E00 09:00", iso: nextMon9 }
  );
  return presets;
}
function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function formatReceivedAt(iso) {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return new Date(ts).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}
function applyPaperMode(sanitizedHtml, mode) {
  if (/<html(?:\s+[^>]*?)?>/iu.test(sanitizedHtml)) {
    return sanitizedHtml.replace(
      /<html(?:\s+[^>]*?)?>/iu,
      `<html lang="zh-CN" data-fmail-paper="${mode}">`
    );
  }
  return sanitizedHtml;
}
function extractMarkerValues(html, attrName) {
  const re = new RegExp(`${attrName}="([^"]+)"`, "giu");
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const m of html.matchAll(re)) {
    const decoded = unescapeHtmlAttr(m[1]).trim();
    if (decoded && !seen.has(decoded)) {
      seen.add(decoded);
      out.push(decoded);
    }
  }
  return out;
}
function replaceImagePlaceholders(html, attrName, dataUriByKey, failedKeys) {
  if (dataUriByKey.size === 0 && (!failedKeys || failedKeys.size === 0)) return html;
  const re = new RegExp(`<span\\b([^>]*?)${attrName}="([^"]+)"([^>]*)>[\\s\\S]*?<\\/span>`, "giu");
  return html.replace(re, (match, before, rawKey, after) => {
    const key = unescapeHtmlAttr(rawKey).trim();
    const combinedAttrs = `${before} ${after}`;
    const altMatch = /data-fmail-alt="([^"]*)"/iu.exec(combinedAttrs);
    const alt = altMatch ? unescapeHtmlAttr(altMatch[1]) : "\u90AE\u4EF6\u56FE\u7247";
    const dataUri = dataUriByKey.get(key);
    if (dataUri) {
      return `<img src="${escapeHtmlAttr(dataUri)}" alt="${escapeHtmlAttr(alt)}" />`;
    }
    if (failedKeys?.has(key)) {
      const label = attrName === "data-fmail-remote-img" ? altMatch ? `[\u5916\u90E8\u56FE\u7247\u52A0\u8F7D\u5931\u8D25\uFF1A${alt.slice(0, 40)}]` : "[\u5916\u90E8\u56FE\u7247\u52A0\u8F7D\u5931\u8D25]" : altMatch ? `[\u56FE\u7247\u52A0\u8F7D\u5931\u8D25\uFF1A${alt.slice(0, 40)}]` : "[\u56FE\u7247\u52A0\u8F7D\u5931\u8D25]";
      return `<span ${attrName}="${escapeHtmlAttr(key)}" data-fmail-failed-img="1" title="\u52A0\u8F7D\u5931\u8D25">${escapeHtmlAttr(label)}</span>`;
    }
    return match;
  });
}
async function fetchRasterDataUri(url, signal) {
  if (typeof fetch !== "function" || typeof FileReader !== "function") return null;
  try {
    const res = await fetch(url, { credentials: "same-origin", signal });
    if (!res.ok) return null;
    const blob = await res.blob();
    const baseMime = String(blob.type || res.headers?.get?.("content-type") || "").split(";", 1)[0].trim().toLowerCase();
    if (!RASTER_IMAGE_MIMES.has(baseMime)) return null;
    if (blob.size <= 0 || blob.size > 10 * 1024 * 1024) return null;
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" && reader.result.startsWith("data:image/") ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}
var RECALL_BADGE_MAP = {
  pending_approval: { label: "\u64A4\u56DE\u5F85\u786E\u8BA4", tone: "warn" },
  submitting: { label: "\u64A4\u56DE\u4E2D\u2026", tone: "warn" },
  recalled: { label: "\u5DF2\u64A4\u56DE", tone: "ok" },
  failed: { label: "\u64A4\u56DE\u5931\u8D25", tone: "danger" },
  failed_known: { label: "\u64A4\u56DE\u5931\u8D25", tone: "danger" },
  recall_unverified: { label: "\u64A4\u56DE\u5F85\u6838\u9A8C", tone: "warn" },
  cancelled: { label: "\u5DF2\u53D6\u6D88\u64A4\u56DE" }
};
function Reader({
  store,
  message,
  loading,
  folderEmpty = false,
  supportsReadState = false,
  supportsAttachmentDownload = false,
  supportsRecall = false,
  trustedImageSenders = [],
  onTrustImageSender,
  togglingRead = false,
  onToggleRead,
  onRecallUpdated,
  triageBusy = false,
  onUpdateTriage,
  onSnoozePreset,
  onCreateTodo,
  onCreateKnowledge,
  onCreateCommitment,
  briefingInsight = null,
  onOpenBriefing,
  senderDomain = null,
  entities = [],
  entitiesTruncated = false,
  peerAvailability = { dop: false, gitee: false },
  onLookupEntity,
  onInsertEntityFactDraft,
  onOpenPeerPanel,
  undoVisible = false,
  undoLabel = "\u5DF2\u66F4\u65B0\u72B6\u6001",
  onUndoTriage,
  threadItems = [],
  onSelectThreadMessage,
  handoffBusy = false,
  onHandoffToChat,
  hasPrev = false,
  hasNext = false,
  onPrev,
  onNext,
  onCopyEmail,
  onNotify,
  onBack,
  onReply,
  onRequestPreviewAttachment,
  onRequestRecall
}) {
  const hostTheme = useHostTheme();
  const [threadExpanded, setThreadExpanded] = React17.useState(false);
  const [insightExpanded, setInsightExpanded] = React17.useState(false);
  const [snoozeOpen, setSnoozeOpen] = React17.useState(false);
  const [moreOpen, setMoreOpen] = React17.useState(false);
  const snoozeWrapRef = React17.useRef(null);
  const snoozeTriggerRef = React17.useRef(null);
  const snoozeMenuRef = React17.useRef(null);
  const moreWrapRef = React17.useRef(null);
  const moreTriggerRef = React17.useRef(null);
  const moreMenuRef = React17.useRef(null);
  const { style: snoozePopoverStyle, placement: snoozePlacement } = useFixedPopoverStyle(snoozeOpen, snoozeTriggerRef, {
    align: "left",
    minWidth: 148,
    maxWidth: 260,
    zIndex: 100,
    gap: 4,
    popoverRef: snoozeMenuRef
  });
  const { style: morePopoverStyle, placement: morePlacement } = useFixedPopoverStyle(moreOpen, moreTriggerRef, {
    align: "right",
    minWidth: 144,
    maxWidth: 240,
    zIndex: 100,
    gap: 4,
    popoverRef: moreMenuRef
  });
  const [activeEntity, setActiveEntity] = React17.useState(null);
  const entityReqSeqRef = React17.useRef(0);
  const [paperOverride, setPaperOverride] = React17.useState(null);
  const [lightboxAttachment, setLightboxAttachment] = React17.useState(null);
  const [downloadingAttId, setDownloadingAttId] = React17.useState(null);
  const [recallOpen, setRecallOpen] = React17.useState(false);
  const [showRemoteImages, setShowRemoteImages] = React17.useState(false);
  const [loadingRemoteImages, setLoadingRemoteImages] = React17.useState(false);
  const [remoteRetryToken, setRemoteRetryToken] = React17.useState(0);
  const [inlineImageUris, setInlineImageUris] = React17.useState(() => /* @__PURE__ */ new Map());
  const [failedInlineAttIds, setFailedInlineAttIds] = React17.useState(() => /* @__PURE__ */ new Set());
  const [remoteImageUris, setRemoteImageUris] = React17.useState(() => /* @__PURE__ */ new Map());
  const [failedRemoteImgUrls, setFailedRemoteImgUrls] = React17.useState(() => /* @__PURE__ */ new Set());
  const messageId = message?.id ?? null;
  const senderEmail = (message?.from.email || "").trim().toLowerCase();
  const isSenderTrusted = senderEmail !== "" && trustedImageSenders.some((s) => s.toLowerCase() === senderEmail);
  const isSpam = message?.spamState === "spam";
  const isUnknown = message?.spamState === "unknown";
  const htmlBody = message?.bodyView.kind === "html" ? message.bodyView.sanitizedHtml : "";
  const inlineAttIds = React17.useMemo(
    () => isSpam || isUnknown || !htmlBody ? [] : extractMarkerValues(htmlBody, "data-fmail-inline-att"),
    [htmlBody, isSpam, isUnknown]
  );
  const remoteImgUrls = React17.useMemo(
    () => isSpam || isUnknown || !htmlBody ? [] : extractMarkerValues(htmlBody, "data-fmail-remote-img"),
    [htmlBody, isSpam, isUnknown]
  );
  React17.useEffect(() => {
    entityReqSeqRef.current += 1;
    setThreadExpanded(false);
    setInsightExpanded(false);
    setSnoozeOpen(false);
    setMoreOpen(false);
    setActiveEntity(null);
    setLightboxAttachment(null);
    setDownloadingAttId(null);
    setRecallOpen(false);
    setShowRemoteImages(false);
    setLoadingRemoteImages(false);
    setRemoteRetryToken(0);
    setInlineImageUris(/* @__PURE__ */ new Map());
    setFailedInlineAttIds(/* @__PURE__ */ new Set());
    setRemoteImageUris(/* @__PURE__ */ new Map());
    setFailedRemoteImgUrls(/* @__PURE__ */ new Set());
  }, [messageId]);
  React17.useEffect(() => {
    if (!snoozeOpen) return void 0;
    const focusTimer = window.setTimeout(() => {
      const menu = snoozeMenuRef.current;
      if (menu && !menu.contains?.(document.activeElement)) {
        menu.querySelector('[role="menuitem"]')?.focus();
      }
    }, 0);
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setSnoozeOpen(false);
        snoozeTriggerRef.current?.focus();
      }
    };
    const onPointerDown = (e) => {
      if (!snoozeWrapRef.current?.contains(e.target)) {
        setSnoozeOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [snoozeOpen]);
  React17.useEffect(() => {
    if (!moreOpen) return void 0;
    const focusTimer = window.setTimeout(() => {
      const menu = moreMenuRef.current;
      if (menu && !menu.contains?.(document.activeElement)) {
        menu.querySelector('[role="menuitem"]')?.focus();
      }
    }, 0);
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMoreOpen(false);
        moreTriggerRef.current?.focus();
      }
    };
    const onPointerDown = (e) => {
      if (!moreWrapRef.current?.contains(e.target)) {
        setMoreOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [moreOpen]);
  function handleMenuKeyDown(event, menuRef, closeMenu, triggerRef) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      triggerRef.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    const items = Array.from(menuRef.current?.querySelectorAll('[role="menuitem"]') ?? []);
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement);
    let nextIndex = 0;
    if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = items.length - 1;
    else if (event.key === "ArrowDown") nextIndex = (currentIndex + 1) % items.length;
    else nextIndex = (currentIndex - 1 + items.length) % items.length;
    event.preventDefault();
    items[nextIndex]?.focus();
  }
  React17.useEffect(() => {
    if (!activeEntity) return void 0;
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        entityReqSeqRef.current += 1;
        setActiveEntity(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activeEntity]);
  React17.useEffect(() => {
    if (!messageId || !supportsAttachmentDownload || isSpam || isUnknown || inlineAttIds.length === 0) {
      return void 0;
    }
    const controller = new AbortController();
    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(
        inlineAttIds.slice(0, 24).map(async (attId) => {
          const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attId)}/download?inline=1`;
          const dataUri = await fetchRasterDataUri(url, controller.signal);
          return [attId, dataUri];
        })
      );
      if (cancelled) return;
      const next = /* @__PURE__ */ new Map();
      const failed = /* @__PURE__ */ new Set();
      for (const [attId, dataUri] of entries) {
        if (dataUri) next.set(attId, dataUri);
        else failed.add(attId);
      }
      if (next.size > 0) setInlineImageUris(next);
      setFailedInlineAttIds(failed);
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [inlineAttIds, isSpam, isUnknown, messageId, supportsAttachmentDownload]);
  const shouldLoadRemote = (showRemoteImages || isSenderTrusted) && !isSpam && !isUnknown;
  React17.useEffect(() => {
    if (!messageId || !shouldLoadRemote || remoteImgUrls.length === 0) {
      return void 0;
    }
    const controller = new AbortController();
    let cancelled = false;
    setLoadingRemoteImages(true);
    setFailedRemoteImgUrls(/* @__PURE__ */ new Set());
    void (async () => {
      try {
        const entries = await Promise.all(
          remoteImgUrls.slice(0, 24).map(async (remoteUrl) => {
            const url = `/mail/v1/messages/${encodeURIComponent(messageId)}/remote-image?url=${encodeURIComponent(remoteUrl)}`;
            const dataUri = await fetchRasterDataUri(url, controller.signal);
            return [remoteUrl, dataUri];
          })
        );
        if (cancelled) return;
        const next = /* @__PURE__ */ new Map();
        const failed = /* @__PURE__ */ new Set();
        for (const [remoteUrl, dataUri] of entries) {
          if (dataUri) next.set(remoteUrl, dataUri);
          else failed.add(remoteUrl);
        }
        setRemoteImageUris(next);
        setFailedRemoteImgUrls(failed);
      } finally {
        if (!cancelled) setLoadingRemoteImages(false);
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [messageId, remoteImgUrls, remoteRetryToken, shouldLoadRemote]);
  if (loading && !message) {
    return /* @__PURE__ */ jsx("div", { className: "fmail-reader-body", "aria-busy": "true", "aria-label": "\u6B63\u5728\u52A0\u8F7D\u90AE\u4EF6\u6B63\u6587", children: /* @__PURE__ */ jsxs("div", { className: "fmail-reader-skeleton", children: [
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-md" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-sm" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-snippet" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-subject" })
    ] }) });
  }
  if (!message) {
    if (folderEmpty) {
      return /* @__PURE__ */ jsx("div", { className: "fmail-reader-body", "aria-hidden": "true" });
    }
    return /* @__PURE__ */ jsx("div", { className: "fmail-reader-body", children: /* @__PURE__ */ jsxs("div", { className: "fmail-empty fmail-empty-reader", children: [
      /* @__PURE__ */ jsx(EmptyReaderIllustration, { size: 56, className: "fmail-empty-icon" }),
      /* @__PURE__ */ jsx("span", { children: "\u9009\u62E9\u4E00\u5C01\u90AE\u4EF6\u67E5\u770B\u5185\u5BB9" }),
      /* @__PURE__ */ jsx("p", { className: "fmail-shortcut-hint", children: "j / k \u5207\u6362 \xB7 / \u641C\u7D22 \xB7 u \u5DF2\u8BFB \xB7 c \u5199\u4FE1 \xB7 r / a / f \u56DE\u590D\u8F6C\u53D1 \xB7 ? \u5168\u90E8\u5FEB\u6377\u952E" })
    ] }) });
  }
  const receivedLabel = formatReceivedAt(message.receivedAt);
  const toList = Array.isArray(message.to) ? message.to : [];
  const ccList = Array.isArray(message.cc) ? message.cc : [];
  const attachments = message.attachments ?? [];
  const effectivePaper = paperOverride ?? hostTheme;
  const oppositePaper = hostTheme === "dark" ? "light" : "dark";
  const paperToggleLabel = paperOverride ? "\u8DDF\u968F\u4E3B\u9898" : hostTheme === "dark" ? "\u6D45\u8272\u7EB8\u9762" : "\u6DF1\u8272\u7EB8\u9762";
  const hydratedHtml = !isSpam && htmlBody ? replaceImagePlaceholders(
    replaceImagePlaceholders(htmlBody, "data-fmail-inline-att", inlineImageUris, failedInlineAttIds),
    "data-fmail-remote-img",
    remoteImageUris,
    failedRemoteImgUrls
  ) : htmlBody;
  const hasPendingRemoteImages = !isSpam && !isUnknown && remoteImgUrls.length > 0 && !shouldLoadRemote;
  const hasFailedRemoteImages = !isSpam && !isUnknown && shouldLoadRemote && !loadingRemoteImages && failedRemoteImgUrls.size > 0;
  const showAllAttachmentsBar = attachments.length > 0 || message.hasAttachment;
  const disableNonSafetyActions = isSpam;
  return /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
    /* @__PURE__ */ jsxs("div", { className: "fmail-reader-head", children: [
      loading ? /* @__PURE__ */ jsx("div", { className: "fmail-reader-loading-bar", "aria-hidden": "true" }) : null,
      /* @__PURE__ */ jsxs("div", { className: "fmail-reader-toolbar", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-reader-actions", children: [
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-back-btn", onClick: onBack, children: "\u8FD4\u56DE\u5217\u8868" }),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact",
              "data-variant": "accent",
              disabled: disableNonSafetyActions,
              onClick: () => onReply("reply", message),
              children: [
                /* @__PURE__ */ jsx(IconReply, { size: 13 }),
                "\u56DE\u590D"
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact fmail-btn-toolbar",
              disabled: disableNonSafetyActions,
              onClick: () => onReply("reply_all", message),
              children: [
                /* @__PURE__ */ jsx(IconReplyAll, { size: 13 }),
                "\u5168\u90E8\u56DE\u590D"
              ]
            }
          ),
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact fmail-btn-toolbar",
              disabled: disableNonSafetyActions,
              onClick: () => onReply("forward", message),
              children: [
                /* @__PURE__ */ jsx(IconForward, { size: 13 }),
                "\u8F6C\u53D1"
              ]
            }
          ),
          supportsReadState && onToggleRead || onUpdateTriage || !isSpam && !isUnknown && (onCreateTodo || onCreateKnowledge || onHandoffToChat) ? /* @__PURE__ */ jsx("span", { className: "fmail-toolbar-divider", "aria-hidden": "true" }) : null,
          supportsReadState && onToggleRead ? /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact fmail-btn-toolbar",
              disabled: togglingRead,
              onClick: () => onToggleRead(message, !message.isRead),
              children: [
                message.isRead ? /* @__PURE__ */ jsx(IconMailUnread, { size: 13 }) : /* @__PURE__ */ jsx(IconMailRead, { size: 13 }),
                message.isRead ? "\u6807\u4E3A\u672A\u8BFB" : "\u6807\u4E3A\u5DF2\u8BFB"
              ]
            }
          ) : null,
          onUpdateTriage ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact fmail-btn-toolbar",
                disabled: triageBusy || disableNonSafetyActions,
                onClick: () => onUpdateTriage(message, message.triageState === "done" ? "open" : "done"),
                children: [
                  /* @__PURE__ */ jsx(IconCheck, { size: 13 }),
                  message.triageState === "done" ? "\u91CD\u65B0\u6253\u5F00" : "\u5DF2\u5B8C\u6210"
                ]
              }
            ),
            /* @__PURE__ */ jsxs("div", { className: "fmail-snooze-wrap", ref: snoozeWrapRef, children: [
              /* @__PURE__ */ jsxs(
                "button",
                {
                  ref: snoozeTriggerRef,
                  type: "button",
                  className: "fmail-btn fmail-btn-compact fmail-btn-toolbar",
                  disabled: triageBusy || disableNonSafetyActions,
                  "aria-haspopup": "menu",
                  "aria-expanded": snoozeOpen,
                  onClick: () => {
                    if (onSnoozePreset) {
                      setMoreOpen(false);
                      setSnoozeOpen((prev) => !prev);
                    } else {
                      onUpdateTriage(message, message.triageState === "snoozed" ? "open" : "snoozed");
                    }
                  },
                  children: [
                    /* @__PURE__ */ jsx(IconClock, { size: 13 }),
                    message.triageState === "snoozed" ? "\u5DF2\u5EF6\u540E" : "\u5EF6\u540E"
                  ]
                }
              ),
              snoozeOpen && onSnoozePreset ? /* @__PURE__ */ jsxs(
                "div",
                {
                  ref: snoozeMenuRef,
                  className: "fmail-snooze-popover",
                  style: snoozePopoverStyle,
                  "data-placement": snoozePlacement,
                  role: "menu",
                  "aria-label": "\u9009\u62E9\u5EF6\u540E\u65F6\u95F4",
                  onKeyDown: (e) => handleMenuKeyDown(e, snoozeMenuRef, () => setSnoozeOpen(false), snoozeTriggerRef),
                  children: [
                    message.triageState === "snoozed" ? /* @__PURE__ */ jsx(
                      "button",
                      {
                        type: "button",
                        role: "menuitem",
                        className: "fmail-snooze-option",
                        onClick: () => {
                          setSnoozeOpen(false);
                          onUpdateTriage(message, "open");
                        },
                        children: "\u53D6\u6D88\u5EF6\u540E\uFF08\u6062\u590D\u6536\u4EF6\u7BB1\uFF09"
                      }
                    ) : null,
                    buildSnoozePresets().map((preset) => /* @__PURE__ */ jsx(
                      "button",
                      {
                        type: "button",
                        role: "menuitem",
                        className: "fmail-snooze-option",
                        onClick: () => {
                          setSnoozeOpen(false);
                          onSnoozePreset(message, preset.iso);
                        },
                        children: preset.label
                      },
                      preset.key
                    ))
                  ]
                }
              ) : null
            ] }),
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact fmail-btn-toolbar",
                disabled: triageBusy,
                onClick: () => onUpdateTriage(message, message.triageState === "archived" ? "open" : "archived"),
                children: [
                  /* @__PURE__ */ jsx(IconArchive, { size: 13 }),
                  message.triageState === "archived" ? "\u53D6\u6D88\u5F52\u6863" : "\u5F52\u6863"
                ]
              }
            )
          ] }) : null,
          !isSpam && !isUnknown && message.direction === "outbound" && supportsRecall && store ? /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact",
              "data-variant": message.recall?.state === "recalled" ? void 0 : "danger",
              disabled: message.recall?.state === "recalled" || message.recall?.state === "recall_unverified",
              onClick: () => {
                if (onRequestRecall) onRequestRecall(message);
                else setRecallOpen(true);
              },
              children: [
                /* @__PURE__ */ jsx(IconUndoRecall, { size: 13 }),
                "\u64A4\u56DE\u90AE\u4EF6"
              ]
            }
          ) : null,
          onHandoffToChat && !isSpam && !isUnknown ? /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact fmail-btn-toolbar",
              disabled: handoffBusy,
              onClick: () => onHandoffToChat(message),
              children: [
                /* @__PURE__ */ jsx(IconSparkles, { size: 13 }),
                handoffBusy ? "\u68C0\u67E5\u4E2D\u2026" : "\u4EA4\u7ED9\u5C0F\u539F\u5206\u6790"
              ]
            }
          ) : null,
          !isSpam && !isUnknown && (onCreateTodo || onCreateKnowledge || message.direction === "outbound" && onCreateCommitment) ? /* @__PURE__ */ jsxs("div", { className: "fmail-more-wrap", ref: moreWrapRef, children: [
            /* @__PURE__ */ jsxs(
              "button",
              {
                ref: moreTriggerRef,
                type: "button",
                className: "fmail-btn fmail-btn-compact fmail-btn-toolbar",
                "aria-haspopup": "menu",
                "aria-expanded": moreOpen,
                "aria-label": "\u66F4\u591A\u64CD\u4F5C",
                onClick: () => {
                  setSnoozeOpen(false);
                  setMoreOpen((prev) => !prev);
                },
                children: [
                  /* @__PURE__ */ jsx(IconMoreHorizontal, { size: 13 }),
                  /* @__PURE__ */ jsx("span", { children: "\u66F4\u591A" })
                ]
              }
            ),
            moreOpen ? /* @__PURE__ */ jsxs(
              "div",
              {
                ref: moreMenuRef,
                className: "fmail-more-menu",
                style: morePopoverStyle,
                "data-placement": morePlacement,
                role: "menu",
                "aria-label": "\u66F4\u591A\u90AE\u4EF6\u64CD\u4F5C",
                onKeyDown: (e) => handleMenuKeyDown(e, moreMenuRef, () => setMoreOpen(false), moreTriggerRef),
                children: [
                  onCreateTodo ? /* @__PURE__ */ jsxs(
                    "button",
                    {
                      type: "button",
                      role: "menuitem",
                      className: "fmail-more-option",
                      onClick: () => {
                        setMoreOpen(false);
                        onCreateTodo(message);
                      },
                      children: [
                        /* @__PURE__ */ jsx(IconListPlus, { size: 13 }),
                        /* @__PURE__ */ jsx("span", { children: "\u8F6C\u5F85\u529E" })
                      ]
                    }
                  ) : null,
                  onCreateKnowledge ? /* @__PURE__ */ jsxs(
                    "button",
                    {
                      type: "button",
                      role: "menuitem",
                      className: "fmail-more-option",
                      onClick: () => {
                        setMoreOpen(false);
                        onCreateKnowledge(message);
                      },
                      children: [
                        /* @__PURE__ */ jsx(IconBookmark, { size: 13 }),
                        /* @__PURE__ */ jsx("span", { children: "\u6C89\u6DC0\u77E5\u8BC6" })
                      ]
                    }
                  ) : null,
                  message.direction === "outbound" && onCreateCommitment ? /* @__PURE__ */ jsxs(
                    "button",
                    {
                      type: "button",
                      role: "menuitem",
                      className: "fmail-more-option",
                      onClick: () => {
                        setMoreOpen(false);
                        onCreateCommitment(message);
                      },
                      children: [
                        /* @__PURE__ */ jsx(IconTrackReceipt, { size: 13 }),
                        /* @__PURE__ */ jsx("span", { children: "\u8FFD\u8E2A\u56DE\u6267" })
                      ]
                    }
                  ) : null
                ]
              }
            ) : null
          ] }) : null
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-reader-nav", "aria-label": "\u90AE\u4EF6\u6B65\u8FDB\u4E0E\u7EB8\u9762", children: [
          message.bodyView.kind === "html" && !isSpam ? /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact fmail-btn-toolbar fmail-paper-toggle",
              "aria-label": paperToggleLabel,
              title: paperToggleLabel,
              onClick: () => setPaperOverride((prev) => prev ? null : oppositePaper),
              children: [
                effectivePaper === "dark" ? /* @__PURE__ */ jsx(IconSun, { size: 13 }) : /* @__PURE__ */ jsx(IconMoon, { size: 13 }),
                /* @__PURE__ */ jsx("span", { children: paperToggleLabel })
              ]
            }
          ) : null,
          onPrev || onNext ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-icon fmail-btn-toolbar",
                "aria-label": "\u4E0A\u4E00\u5C01",
                title: "\u4E0A\u4E00\u5C01\uFF08k\uFF09",
                disabled: !hasPrev,
                onClick: onPrev,
                children: /* @__PURE__ */ jsx(IconChevronUp, { size: 14 })
              }
            ),
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-icon fmail-btn-toolbar",
                "aria-label": "\u4E0B\u4E00\u5C01",
                title: "\u4E0B\u4E00\u5C01\uFF08j\uFF09",
                disabled: !hasNext,
                onClick: onNext,
                children: /* @__PURE__ */ jsx(IconChevronDown, { size: 14 })
              }
            )
          ] }) : null
        ] })
      ] }),
      /* @__PURE__ */ jsxs("h2", { className: "fmail-reader-subject", children: [
        message.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09",
        message.replied ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          " ",
          /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": "ok", children: "\u5DF2\u56DE\u590D" })
        ] }) : null,
        message.triageState === "snoozed" ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          " ",
          /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": "warn", "data-testid": "fmail-reader-snooze-badge", children: message.snoozeUntil ? `\u5DF2\u5EF6\u540E\u81F3 ${formatReceivedAt(message.snoozeUntil)}` : "\u5DF2\u5EF6\u540E" })
        ] }) : null,
        message.triageState === "archived" ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          " ",
          /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-testid": "fmail-reader-archived-badge", children: "\u5DF2\u5F52\u6863" })
        ] }) : null,
        message.triageState === "done" ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          " ",
          /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": "ok", children: "\u5DF2\u5B8C\u6210" })
        ] }) : null,
        message.recall && RECALL_BADGE_MAP[message.recall.state] ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          " ",
          /* @__PURE__ */ jsx(
            "span",
            {
              className: "fmail-badge",
              "data-tone": RECALL_BADGE_MAP[message.recall.state].tone,
              "data-testid": "fmail-reader-recall-badge",
              children: RECALL_BADGE_MAP[message.recall.state].label
            }
          )
        ] }) : null
      ] }),
      /* @__PURE__ */ jsx(
        MailContactHeader,
        {
          messageId: message.id,
          fromName: message.from.name,
          fromEmail: message.from.email,
          toList,
          ccList,
          receivedLabel,
          senderDomain: !isSpam ? senderDomain : null,
          onCopyEmail
        }
      ),
      briefingInsight?.available && !isSpam && !isUnknown ? /* @__PURE__ */ jsxs("div", { className: "fmail-insight-card", "data-testid": "fmail-reader-insight-card", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-head", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            /* @__PURE__ */ jsx("span", { className: "fmail-prio-badge", "data-prio": briefingInsight.level ?? "P2", children: formatPriorityLabel(briefingInsight.level ?? "P2") }),
            /* @__PURE__ */ jsxs("strong", { children: [
              "\u6668\u62A5\u7814\u5224\uFF08",
              briefingInsight.reportDate,
              (briefingInsight.batchSeq ?? 1) > 1 ? ` \u7B2C ${briefingInsight.batchSeq} \u6279` : "",
              "\uFF09"
            ] }),
            briefingInsight.hasRisk ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": "danger", children: "\u98CE\u9669" }) : null,
            briefingInsight.hasGap ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": "warn", children: "\u5F85\u8DDF\u8FDB" }) : null
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-inline-link",
                "aria-expanded": insightExpanded,
                onClick: () => setInsightExpanded((prev) => !prev),
                children: insightExpanded ? "\u6536\u8D77" : "\u5C55\u5F00\u8BE6\u60C5"
              }
            ),
            onOpenBriefing ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: onOpenBriefing, children: "\u67E5\u770B\u5B8C\u6574\u6668\u62A5" }) : null
          ] })
        ] }),
        insightExpanded ? /* @__PURE__ */ jsxs("div", { children: [
          briefingInsight.summary ? /* @__PURE__ */ jsx("p", { children: briefingInsight.summary }) : null,
          briefingInsight.risk ? /* @__PURE__ */ jsxs("p", { children: [
            "\u98CE\u9669\u63D0\u793A\uFF1A",
            briefingInsight.risk
          ] }) : null,
          (briefingInsight.evidenceGaps?.length ?? 0) > 0 ? /* @__PURE__ */ jsxs("p", { children: [
            "\u7F3A\u53E3\uFF1A",
            briefingInsight.evidenceGaps?.join("\uFF1B")
          ] }) : null,
          (briefingInsight.deadlines?.length ?? 0) > 0 ? /* @__PURE__ */ jsxs("p", { children: [
            "\u63D0\u53D6\u622A\u6B62\u65E5\uFF1A",
            briefingInsight.deadlines?.join("\u3001")
          ] }) : null
        ] }) : null
      ] }) : null,
      (() => {
        const visibleEntities = entities.filter((entity) => entity.kind === "dop_req" ? peerAvailability.dop : peerAvailability.gitee);
        if (isSpam || isUnknown || visibleEntities.length === 0 && !activeEntity) return null;
        return /* @__PURE__ */ jsxs("div", { className: "fmail-entity-shelf", "data-testid": "fmail-entity-shelf", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-entity-row", children: [
            visibleEntities.map((entity) => /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-entity-pill",
                disabled: !onLookupEntity,
                title: "\u70B9\u51FB\u53D1\u8D77\u5355\u6B21\u53EA\u8BFB\u67E5\u8BE2",
                onClick: async () => {
                  if (!onLookupEntity) return;
                  const seq = ++entityReqSeqRef.current;
                  setActiveEntity({ entity, loading: true, data: null });
                  const data = await onLookupEntity(entity);
                  if (seq !== entityReqSeqRef.current) return;
                  setActiveEntity({ entity, loading: false, data });
                },
                children: entity.kind === "dop_req" ? `\u67E5\u770B DOP\uFF1A${entity.value}` : `\u67E5\u770B Gitee\uFF1A${entity.value}`
              },
              `${entity.kind}:${entity.value}`
            )),
            entitiesTruncated ? /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: "\u4EC5\u68C0\u67E5\u4E86\u524D\u6BB5\uFF0C\u672A\u5217\u51FA\u5168\u90E8" }) : null
          ] }),
          activeEntity ? /* @__PURE__ */ jsxs("div", { className: "fmail-entity-popover", role: "region", "aria-label": "\u534F\u540C\u53EA\u8BFB\u67E5\u8BE2\u7ED3\u679C", children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-head", children: [
              /* @__PURE__ */ jsx("strong", { children: activeEntity.entity.value }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: () => setActiveEntity(null), children: "\u5173\u95ED" })
            ] }),
            activeEntity.loading ? /* @__PURE__ */ jsx("span", { children: "\u67E5\u8BE2\u4E2D\u2026" }) : activeEntity.data ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              /* @__PURE__ */ jsxs("span", { children: [
                "\u6807\u9898\uFF1A",
                String(activeEntity.data.title ?? "\u672A\u63D0\u4F9B")
              ] }),
              /* @__PURE__ */ jsxs("span", { children: [
                "\u72B6\u6001\uFF1A",
                String(activeEntity.data.status ?? "\u672A\u63D0\u4F9B")
              ] }),
              activeEntity.data.owner ? /* @__PURE__ */ jsxs("span", { children: [
                "\u8D1F\u8D23\u4EBA\uFF1A",
                String(activeEntity.data.owner)
              ] }) : null,
              Array.isArray(activeEntity.data.partialErrors) && activeEntity.data.partialErrors.length > 0 ? /* @__PURE__ */ jsxs("span", { children: [
                "\u7ED3\u679C\u4E0D\u5B8C\u6574\uFF1A",
                activeEntity.data.partialErrors.map(String).join("\uFF1B")
              ] }) : null,
              /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
                onInsertEntityFactDraft ? /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    onClick: () => {
                      const lines = [
                        `\u5F15\u7528\u534F\u540C\u5BF9\u8C61\uFF1A${activeEntity.entity.value}`,
                        `\u6807\u9898\uFF1A${String(activeEntity.data?.title ?? "\u672A\u63D0\u4F9B")}`,
                        `\u72B6\u6001\uFF1A${String(activeEntity.data?.status ?? "\u672A\u63D0\u4F9B")}`
                      ];
                      onInsertEntityFactDraft(message, lines.join("\n"));
                    },
                    children: "\u5E26\u5165\u56DE\u590D\u8349\u7A3F"
                  }
                ) : null,
                activeEntity.entity.kind === "dop_req" && onOpenPeerPanel ? /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    onClick: () => onOpenPeerPanel("forge-devops-workbench"),
                    children: "\u5728 DOP \u5DE5\u4F5C\u53F0\u67E5\u770B"
                  }
                ) : null
              ] })
            ] }) : /* @__PURE__ */ jsx("span", { children: "\u672A\u67E5\u8BE2\u5230\u5339\u914D\u8BB0\u5F55\u6216\u534F\u540C\u670D\u52A1\u6682\u4E0D\u53EF\u7528\u3002" })
          ] }) : null
        ] });
      })(),
      undoVisible && onUndoTriage ? /* @__PURE__ */ jsxs("div", { className: "fmail-undo-bar", role: "status", "data-testid": "fmail-triage-undo-bar", children: [
        /* @__PURE__ */ jsx("span", { children: undoLabel }),
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => onUndoTriage(message), children: "\u64A4\u9500\uFF0815 \u79D2\uFF09" })
      ] }) : null,
      threadItems.length > 1 && onSelectThreadMessage ? /* @__PURE__ */ jsxs("div", { className: "fmail-thread-panel", children: [
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-inline-link fmail-wb-card-title-row",
            "aria-expanded": threadExpanded,
            onClick: () => setThreadExpanded((prev) => !prev),
            children: [
              /* @__PURE__ */ jsx(IconThread, { size: 13 }),
              /* @__PURE__ */ jsx("span", { children: threadExpanded ? "\u6536\u8D77\u5F80\u6765\u7EBF\u7D22" : `\u67E5\u770B\u5F80\u6765\u7EBF\u7D22\uFF08${threadItems.length} \u5C01\uFF09` })
            ]
          }
        ),
        threadExpanded ? /* @__PURE__ */ jsx("ul", { className: "fmail-thread-list", role: "list", children: threadItems.map((entry) => /* @__PURE__ */ jsx("li", { children: /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-thread-row fmail-thread-row-rich",
            "data-active": entry.id === message.id ? "true" : "false",
            onClick: () => onSelectThreadMessage(entry.id),
            children: [
              /* @__PURE__ */ jsx(
                AvatarBadge,
                {
                  name: entry.from.name || entry.from.email,
                  seed: entry.from.email || entry.from.name,
                  className: "fmail-thread-avatar",
                  size: 26
                }
              ),
              /* @__PURE__ */ jsxs("div", { className: "fmail-thread-main", children: [
                /* @__PURE__ */ jsxs("div", { className: "fmail-thread-head", children: [
                  /* @__PURE__ */ jsxs("span", { className: "fmail-thread-sender", children: [
                    /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: entry.direction === "outbound" ? "\u53D1\u4EF6" : "\u6765\u4FE1" }),
                    " ",
                    isImportantPriority(entry.priority) ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
                      /* @__PURE__ */ jsx("span", { className: "fmail-prio-badge", "data-prio": entry.priority, children: formatPriorityLabel(entry.priority) }),
                      " "
                    ] }) : null,
                    entry.from.name || entry.from.email || "\u672A\u77E5\u53D1\u4EF6\u4EBA"
                  ] }),
                  /* @__PURE__ */ jsx("span", { className: "fmail-list-time", children: formatReceivedAt(entry.receivedAt) })
                ] }),
                /* @__PURE__ */ jsx("span", { className: "fmail-thread-subject", children: entry.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09" }),
                entry.snippet ? /* @__PURE__ */ jsx("span", { className: "fmail-thread-snippet", children: entry.snippet }) : null
              ] })
            ]
          }
        ) }, entry.id)) }) : null
      ] }) : null,
      isSpam ? /* @__PURE__ */ jsxs("div", { className: "fmail-spam-alert", role: "alert", "data-testid": "fmail-spam-warning-banner", children: [
        /* @__PURE__ */ jsx(IconAlertTriangle, { size: 15, className: "fmail-spam-alert-icon" }),
        /* @__PURE__ */ jsx("span", { children: "\u9AD8\u98CE\u9669\u5783\u573E\u90AE\u4EF6\uFF1A\u5DF2\u5168\u9762\u7981\u7528\u6B63\u6587\u4EA4\u4E92\u3001\u56FE\u7247\u52A0\u8F7D\u3001\u94FE\u63A5\u70B9\u51FB\u53CA\u9644\u4EF6\u8BBF\u95EE\uFF0C\u8BF7\u52FF\u8F7B\u4FE1\u5185\u5BB9\u6216\u900F\u9732\u5BC6\u7801/\u9A8C\u8BC1\u7801\u3002" })
      ] }) : null,
      isUnknown ? /* @__PURE__ */ jsx("div", { className: "fmail-banner", children: "\u6B64\u90AE\u4EF6\u5C1A\u672A\u5B8C\u6210\u5783\u573E\u90AE\u4EF6\u5224\u7EA7\uFF0C\u8BF7\u8C28\u614E\u786E\u8BA4\u53D1\u4EF6\u4EBA\u540E\u518D\u56DE\u590D\u6216\u8F6C\u53D1\u3002" }) : null,
      showAllAttachmentsBar ? /* @__PURE__ */ jsxs("div", { className: "fmail-attachments-bar", "data-spam-locked": isSpam ? "true" : "false", "aria-label": "\u9644\u4EF6\u5217\u8868", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-attachments-head", children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-attachments-title", children: attachments.length > 0 ? `\u9644\u4EF6\uFF08${attachments.length}\uFF09` : "\u9644\u4EF6" }),
          isSpam ? /* @__PURE__ */ jsx("span", { className: "fmail-attachment-hint fmail-attachment-hint-danger", children: "\u5783\u573E\u90AE\u4EF6\u5DF2\u7981\u6B62\u9884\u89C8\u4E0E\u4E0B\u8F7D\u6240\u6709\u9644\u4EF6" }) : isUnknown ? /* @__PURE__ */ jsx("span", { className: "fmail-attachment-hint", children: "\u6B64\u90AE\u4EF6\u5C1A\u672A\u5B8C\u6210\u5B89\u5168\u5224\u7EA7\uFF0C\u6682\u7981\u6B62\u9884\u89C8\u4E0E\u4E0B\u8F7D\u9644\u4EF6" }) : !supportsAttachmentDownload ? /* @__PURE__ */ jsx("span", { className: "fmail-attachment-hint", children: "\u5F53\u524D\u7F51\u7EDC\u6216\u90AE\u7BB1\u901A\u9053\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u70B9\u51FB\u9876\u90E8\u5237\u65B0\u91CD\u8BD5" }) : /* @__PURE__ */ jsx("span", { className: "fmail-attachment-hint", children: "\u70B9\u51FB\u9884\u89C8\u6216\u76F4\u63A5\u4E0B\u8F7D\uFF08\u53D7\u5F53\u524D\u4F01\u4E1A\u4F1A\u8BDD\u4FDD\u62A4\uFF09" })
        ] }),
        /* @__PURE__ */ jsx("div", { className: "fmail-attachments-list", children: attachments.length > 0 ? attachments.map((att) => {
          const sizeLabel = formatByteSize(att.byteSize);
          const previewInfo = classifyAttachmentPreview(att);
          const exceedsLimit = previewInfo.reason === "exceeds_download_limit";
          const canDownload = supportsAttachmentDownload && !isSpam && !isUnknown && !exceedsLimit;
          const canPreview = canDownload && previewInfo.previewable;
          const isDownloading = downloadingAttId === att.id;
          const downloadTitle = exceedsLimit ? "\u8D85\u8FC7 25 MB \u6682\u4E0D\u652F\u6301\u76F4\u4F20" : previewInfo.reason === "too_large_for_preview" ? "\u6587\u672C\u8D85\u8FC7 2 MB\uFF0C\u8BF7\u76F4\u63A5\u4E0B\u8F7D\u67E5\u770B" : previewInfo.reason === "unsupported_type" ? "\u5F53\u524D\u683C\u5F0F\u6682\u4EC5\u652F\u6301\u4E0B\u8F7D\u67E5\u770B" : void 0;
          return /* @__PURE__ */ jsxs(
            "span",
            {
              className: "fmail-attachment-chip",
              "data-disabled": canDownload ? "false" : "true",
              title: downloadTitle ? `${att.fileName} \xB7 ${downloadTitle}` : att.fileName,
              children: [
                /* @__PURE__ */ jsx(IconPaperclip, { size: 12 }),
                /* @__PURE__ */ jsx("span", { className: "fmail-attachment-name", children: att.fileName }),
                sizeLabel ? /* @__PURE__ */ jsx("span", { className: "fmail-attachment-meta", children: sizeLabel }) : null,
                att.kind === "inline" ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: "\u5185\u8054" }) : null,
                att.kind === "trs" ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: "\u8D85\u5927" }) : null,
                exceedsLimit ? /* @__PURE__ */ jsx("span", { className: "fmail-attachment-meta", title: "\u5F53\u524D\u901A\u9053\u4E0A\u9650\u4E3A 25 MB", children: "\u8D85 25 MB \u6682\u4E0D\u652F\u6301\u76F4\u4F20" }) : null,
                canPreview ? /* @__PURE__ */ jsxs(
                  "button",
                  {
                    type: "button",
                    className: "fmail-inline-link fmail-wb-card-title-row",
                    onClick: () => {
                      if (onRequestPreviewAttachment) onRequestPreviewAttachment(message.id, att);
                      else setLightboxAttachment(att);
                    },
                    children: [
                      /* @__PURE__ */ jsx(IconEye, { size: 12 }),
                      /* @__PURE__ */ jsx("span", { children: "\u9884\u89C8" })
                    ]
                  }
                ) : null,
                canDownload ? /* @__PURE__ */ jsxs(
                  "button",
                  {
                    type: "button",
                    className: "fmail-inline-link fmail-wb-card-title-row",
                    disabled: isDownloading,
                    title: downloadTitle,
                    onClick: async () => {
                      if (downloadingAttId) return;
                      setDownloadingAttId(att.id);
                      try {
                        const outcome = await downloadAttachmentSafely({ messageId: message.id, attachment: att });
                        if (!outcome.ok) onNotify?.(outcome.message);
                      } finally {
                        setDownloadingAttId(null);
                      }
                    },
                    children: [
                      /* @__PURE__ */ jsx(IconDownload, { size: 12 }),
                      /* @__PURE__ */ jsx("span", { children: isDownloading ? "\u4E0B\u8F7D\u4E2D\u2026" : "\u4E0B\u8F7D" })
                    ]
                  }
                ) : null
              ]
            },
            att.id
          );
        }) : /* @__PURE__ */ jsx("span", { className: "fmail-attachment-meta", children: "\u6B64\u90AE\u4EF6\u5305\u542B\u9644\u4EF6" }) })
      ] }) : null
    ] }),
    /* @__PURE__ */ jsx("div", { className: "fmail-reader-body", "data-spam-locked": isSpam ? "true" : "false", children: message.bodyView.kind === "html" ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
      !isSpam && (hasPendingRemoteImages || loadingRemoteImages || hasFailedRemoteImages) ? /* @__PURE__ */ jsxs("div", { className: "fmail-reader-utility-bar", "data-testid": "fmail-remote-image-bar", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-security-bar-main", children: [
          /* @__PURE__ */ jsx(IconImage, { size: 13, className: "fmail-security-shield" }),
          /* @__PURE__ */ jsx("span", { className: "fmail-security-summary", children: loadingRemoteImages ? "\u6B63\u5728\u52A0\u8F7D\u5916\u90E8\u56FE\u7247\u2026" : hasFailedRemoteImages ? `${failedRemoteImgUrls.size} \u5F20\u5916\u90E8\u56FE\u7247\u52A0\u8F7D\u5931\u8D25` : `\u5DF2\u6682\u7F13\u52A0\u8F7D ${remoteImgUrls.length} \u5F20\u5916\u90E8\u56FE\u7247\u4EE5\u4FDD\u62A4\u9690\u79C1` })
        ] }),
        /* @__PURE__ */ jsx("div", { className: "fmail-reader-utility-actions", children: hasPendingRemoteImages ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact",
              "data-variant": "accent",
              onClick: () => setShowRemoteImages(true),
              children: "\u663E\u793A\u5916\u90E8\u56FE\u7247"
            }
          ),
          senderEmail && onTrustImageSender ? /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-inline-link",
              onClick: () => {
                onTrustImageSender(senderEmail);
                setShowRemoteImages(true);
              },
              children: "\u59CB\u7EC8\u4FE1\u4EFB\u6B64\u53D1\u4EF6\u4EBA"
            }
          ) : null
        ] }) : hasFailedRemoteImages ? /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn fmail-btn-compact",
            onClick: () => setRemoteRetryToken((n) => n + 1),
            children: "\u91CD\u8BD5"
          }
        ) : null })
      ] }) : null,
      !isSpam && (inlineAttIds.length > 24 || remoteImgUrls.length > 24) ? /* @__PURE__ */ jsx("div", { className: "fmail-reader-utility-bar", role: "status", children: /* @__PURE__ */ jsx("span", { children: "\u8BE5\u90AE\u4EF6\u56FE\u7247\u8F83\u591A\uFF0C\u51FA\u4E8E\u6027\u80FD\u4FDD\u62A4\u4EC5\u81EA\u52A8\u52A0\u8F7D\u524D 24 \u5F20\u5185\u8054\u56FE\u4E0E\u524D 24 \u5F20\u5916\u90E8\u56FE\u3002" }) }) : null,
      /* @__PURE__ */ jsx("div", { className: "fmail-reader-stage", "data-spam-locked": isSpam ? "true" : "false", children: /* @__PURE__ */ jsx(
        "iframe",
        {
          className: "fmail-reader-iframe",
          title: message.subject || "\u90AE\u4EF6\u6B63\u6587",
          sandbox: isSpam ? "" : "allow-popups allow-popups-to-escape-sandbox",
          srcDoc: applyPaperMode(hydratedHtml, effectivePaper),
          referrerPolicy: "no-referrer"
        }
      ) })
    ] }) : /* @__PURE__ */ jsx("div", { className: "fmail-reader-stage", "data-spam-locked": isSpam ? "true" : "false", children: /* @__PURE__ */ jsx("pre", { className: "fmail-reader-text", children: message.bodyView.text }) }) }),
    !onRequestPreviewAttachment && supportsAttachmentDownload && !isSpam && !isUnknown && lightboxAttachment ? /* @__PURE__ */ jsx(
      AttachmentLightbox,
      {
        messageId: message.id,
        attachment: lightboxAttachment,
        onClose: () => setLightboxAttachment(null)
      }
    ) : null,
    !onRequestRecall && supportsRecall && store && onRecallUpdated ? /* @__PURE__ */ jsx(
      RecallModal,
      {
        open: recallOpen,
        message,
        store,
        onClose: () => setRecallOpen(false),
        onRecallUpdated: (recall) => onRecallUpdated(recall)
      }
    ) : null
  ] });
}

// src/ui/SendJobStatus.tsx
var React18 = __toESM(require("react"), 1);
var NON_TERMINAL_STATES = /* @__PURE__ */ new Set(["pending_undo", "ready", "sending"]);
var DISMISSIBLE_STATES = /* @__PURE__ */ new Set(["sent", "cancelled", "failed_known", "expired_unsent"]);
function jobTone(state) {
  if (state === "sent") return "success";
  if (state === "sent_unknown") return "warn";
  if (state === "failed_known" || state === "expired_unsent") return "danger";
  return "pending";
}
function sendFailureHint(errorCode) {
  switch (errorCode) {
    case "IAM_DENIED":
      return "\u4F01\u4E1A\u767B\u5F55\u6001\u5DF2\u5931\u6548\uFF0C\u91CD\u65B0\u767B\u5F55\u540E\u53EF\u91CD\u53D1";
    case "MAIL_NOT_BOUND":
      return "\u90AE\u7BB1\u8FDE\u63A5\u5DF2\u65AD\u5F00\uFF0C\u91CD\u65B0\u9A8C\u8BC1\u540E\u53EF\u91CD\u53D1";
    case "CONFIRMATION_STALE":
      return "\u5B89\u5168\u7B56\u7565\u5DF2\u66F4\u65B0\uFF0C\u8BF7\u91CD\u65B0\u786E\u8BA4\u540E\u53D1\u9001";
    case "SAFETY_UNAVAILABLE":
      return "\u5B89\u5168\u68C0\u67E5\u6682\u4E0D\u53EF\u7528\uFF0C\u672C\u6B21\u672A\u53D1\u51FA";
    case "TRANSPORT_UNAVAILABLE":
    case "RATE_LIMITED":
      return "\u6682\u65E0\u6CD5\u8FDE\u63A5\u90AE\u4EF6\u670D\u52A1\uFF0C\u672C\u6B21\u672A\u53D1\u51FA";
    case "STALE_REVISION":
      return "\u8349\u7A3F\u5DF2\u53D8\u66F4\uFF0C\u8BF7\u91CD\u65B0\u6253\u5F00\u6838\u5BF9";
    default:
      return errorCode ? "\u6295\u9012\u672A\u5B8C\u6210\uFF0C\u53EF\u91CD\u65B0\u7F16\u8F91\u540E\u53D1\u9001" : "";
  }
}
function reconcileReasonHint(reason) {
  switch (reason) {
    case "lookup_unsupported":
      return "\u5F53\u524D\u90AE\u4EF6\u670D\u52A1\u4E0D\u652F\u6301\u81EA\u52A8\u5173\u8054\u6838\u5BF9\uFF0C\u8BF7\u5148\u67E5\u770B\u300C\u5DF2\u53D1\u9001\u300D\u6587\u4EF6\u5939\uFF0C\u518D\u9009\u62E9\u4E0B\u65B9\u4EBA\u5DE5\u5904\u7F6E\u65B9\u5F0F";
    case "lookup_error":
      return "\u6838\u5BF9\u65F6\u8FDE\u63A5\u90AE\u4EF6\u670D\u52A1\u8D85\u65F6\u6216\u5931\u8D25\uFF0C\u8BF7\u5148\u67E5\u770B\u300C\u5DF2\u53D1\u9001\u300D\u6587\u4EF6\u5939\uFF0C\u518D\u9009\u62E9\u4EBA\u5DE5\u5904\u7F6E\u65B9\u5F0F";
    case "not_found":
      return "\u672A\u5728\u5DF2\u53D1\u9001\u8BB0\u5F55\u4E2D\u627E\u5230\u552F\u4E00\u5339\u914D\u90AE\u4EF6\uFF0C\u8BF7\u4EBA\u5DE5\u6838\u5B9E\u540E\u518D\u5904\u7F6E";
    default:
      return "\u90AE\u4EF6\u670D\u52A1\u672A\u8FD4\u56DE\u786E\u8BA4\u56DE\u6267\uFF0C\u7CFB\u7EDF\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\uFF1B\u8BF7\u5148\u6838\u5B9E\u300C\u5DF2\u53D1\u9001\u300D\u540E\u518D\u9009\u62E9\u4EBA\u5DE5\u5904\u7F6E\u65B9\u5F0F";
  }
}
function resolutionConfirmCopy(jobState, resolution) {
  if (resolution === "retry_edit") {
    if (jobState === "failed_known") {
      return {
        detail: "\u4E0A\u6B21\u6295\u9012\u5DF2\u786E\u8BA4\u672A\u53D1\u51FA\uFF0C\u89E3\u9501\u540E\u53EF\u7EE7\u7EED\u7F16\u8F91\u5E76\u91CD\u65B0\u53D1\u8D77\u53D1\u9001\uFF08\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\uFF09\u3002",
        confirmLabel: "\u786E\u8BA4\u89E3\u9501\u5E76\u7F16\u8F91"
      };
    }
    return {
      detail: "\u8B66\u793A\uFF1A\u82E5\u539F\u90AE\u4EF6\u5DF2\u53D1\u51FA\uFF0C\u518D\u6B21\u53D1\u9001\u53EF\u80FD\u5BFC\u81F4\u91CD\u590D\u6295\u9012\u3002\u7CFB\u7EDF\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\uFF0C\u4EC5\u89E3\u9664\u9501\u5B9A\u5E76\u6253\u5F00\u8349\u7A3F\u3002",
      confirmLabel: "\u786E\u8BA4\u89E3\u9501\u5E76\u7F16\u8F91"
    };
  }
  if (resolution === "mark_sent") {
    return {
      detail: "\u4EC5\u5728\u60A8\u5DF2\u4E8E\u300C\u5DF2\u53D1\u9001\u300D\u6216\u6536\u4EF6\u4EBA\u5904\u786E\u8BA4\u90AE\u4EF6\u9001\u8FBE\u540E\u6267\u884C\uFF1B\u786E\u8BA4\u540E\u672C\u6761\u4F5C\u4E1A\u5C06\u5173\u95ED\u5E76\u4FDD\u7559\u5BA1\u8BA1\u8BB0\u5F55\u3002",
      confirmLabel: "\u786E\u8BA4\u6807\u8BB0\u5DF2\u53D1\u9001"
    };
  }
  if (resolution === "discard_draft") {
    return {
      detail: "\u5C06\u5173\u95ED\u672C\u6761\u53D1\u9001\u4F5C\u4E1A\u5E76\u820D\u5F03\u5BF9\u5E94\u672C\u5730\u8349\u7A3F\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u64A4\u56DE\u6216\u91CD\u53D1\u90AE\u4EF6\u3002",
      confirmLabel: "\u786E\u8BA4\u5173\u95ED\u5E76\u820D\u5F03"
    };
  }
  return {
    detail: "\u5C06\u5173\u95ED\u5F53\u524D\u53D1\u9001\u4F5C\u4E1A\u5E76\u89E3\u9664\u8349\u7A3F\u9501\u5B9A\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\u3002",
    confirmLabel: "\u786E\u8BA4\u89E3\u9501"
  };
}
function sendJobDisplayLabel(job) {
  if (job.state === "pending_undo") return "\u5F85\u53D1\u9001 \xB7 \u53EF\u64A4\u9500";
  if (job.state === "cancelled") {
    if (job.errorCode === "MANUAL_DISCARD") return "\u5DF2\u5173\u95ED\u5E76\u820D\u5F03\u8349\u7A3F";
    if (job.errorCode === "MANUAL_UNLOCK" || job.errorCode === "MANUAL_RETRY_UNLOCK") return "\u5DF2\u5173\u95ED\u4F5C\u4E1A\u5E76\u89E3\u9501\u8349\u7A3F";
  }
  return SEND_JOB_LABELS[job.state] ?? job.state;
}
function SendJobStatus({
  jobs,
  store,
  supportsSentLookup = true,
  onJobUpdated,
  onJobResolved,
  onDraftReopen,
  onOpenSentFolder,
  onJobSettledSent
}) {
  const [busyId, setBusyId] = React18.useState(null);
  const [dismissedIds, setDismissedIds] = React18.useState([]);
  const [reconcileReasonById, setReconcileReasonById] = React18.useState({});
  const [pendingResolve, setPendingResolve] = React18.useState(null);
  const [now, setNow] = React18.useState(() => Date.now());
  const busyRef = React18.useRef(null);
  const jobsRef = React18.useRef(jobs);
  jobsRef.current = jobs;
  const onJobUpdatedRef = React18.useRef(onJobUpdated);
  onJobUpdatedRef.current = onJobUpdated;
  const onJobSettledSentRef = React18.useRef(onJobSettledSent);
  onJobSettledSentRef.current = onJobSettledSent;
  const prevStateByJobRef = React18.useRef(/* @__PURE__ */ new Map());
  const undoDurationRef = React18.useRef(/* @__PURE__ */ new Map());
  const dismissJob = React18.useCallback((jobId) => {
    if (!jobId) return;
    setDismissedIds((prev) => prev.includes(jobId) ? prev : [...prev, jobId]);
  }, []);
  React18.useEffect(() => {
    const prevMap = prevStateByJobRef.current;
    for (const job of jobs) {
      const prev = prevMap.get(job.id);
      if (job.state === "pending_undo" && job.cancelBefore && !undoDurationRef.current.has(job.id)) {
        const remain = Math.max(1e3, Date.parse(job.cancelBefore) - Date.now());
        undoDurationRef.current.set(job.id, remain);
      }
      if (prev && NON_TERMINAL_STATES.has(prev) && job.state === "sent") {
        onJobSettledSentRef.current?.(job);
      }
      prevMap.set(job.id, job.state);
    }
    setPendingResolve((prev) => {
      if (!prev) return null;
      const target = jobs.find((j) => j.id === prev.jobId);
      if (!target) return null;
      if (target.state === "sent_unknown") return prev;
      if (target.state === "failed_known" && prev.resolution !== "mark_sent") return prev;
      return null;
    });
  }, [jobs]);
  const nonTerminalIds = jobs.filter((j) => NON_TERMINAL_STATES.has(j.state)).map((j) => j.id).join(",");
  React18.useEffect(() => {
    const hasPending = jobs.some((j) => j.state === "pending_undo");
    if (!hasPending) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [jobs]);
  React18.useEffect(() => {
    if (!nonTerminalIds) return;
    let disposed = false;
    let polling = false;
    const poll = async () => {
      if (disposed || polling || document.hidden) return;
      polling = true;
      try {
        const targets = jobsRef.current.filter((j) => NON_TERMINAL_STATES.has(j.state)).slice(0, 3);
        for (const job of targets) {
          if (disposed) break;
          const res = await store.apiFetch(`/send-jobs/${encodeURIComponent(job.id)}`);
          if (!disposed && res.ok && (res.data.state !== job.state || res.data.cancelBefore !== job.cancelBefore || (res.data.errorCode ?? null) !== (job.errorCode ?? null) || (res.data.subject ?? "") !== (job.subject ?? ""))) {
            onJobUpdatedRef.current({ ...job, ...res.data });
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
  }, [nonTerminalIds, store]);
  const visibleJobs = jobs.filter((j) => !dismissedIds.includes(j.id));
  const prioritized = [
    ...visibleJobs.filter((j) => NON_TERMINAL_STATES.has(j.state)),
    ...visibleJobs.filter((j) => j.state === "sent_unknown"),
    ...visibleJobs.filter((j) => !NON_TERMINAL_STATES.has(j.state) && j.state !== "sent_unknown")
  ];
  const activeJobs = prioritized.slice(0, 3);
  if (activeJobs.length === 0) return null;
  async function refreshSingleJob(job) {
    const refreshed = await store.apiFetch(`/send-jobs/${encodeURIComponent(job.id)}`);
    if (refreshed.ok) {
      onJobUpdated({ ...job, ...refreshed.data });
      return true;
    }
    return false;
  }
  async function handleCancel(job) {
    if (busyRef.current) return;
    busyRef.current = job.id;
    setBusyId(job.id);
    try {
      const res = await store.apiFetch(
        `/send-jobs/${encodeURIComponent(job.id)}/cancel`,
        { method: "POST", body: JSON.stringify({}) }
      );
      if (res.ok) {
        onJobUpdated({ ...job, state: res.data.state });
        let restored = false;
        if (typeof onDraftReopen === "function") {
          try {
            restored = Boolean(await onDraftReopen(job.draftId));
          } catch {
            restored = false;
          }
        }
        store.announce(restored ? "\u5DF2\u64A4\u9500\u53D1\u9001\uFF0C\u8349\u7A3F\u5DF2\u6062\u590D\u5230\u7F16\u8F91\u6846" : "\u5DF2\u53D6\u6D88\u53D1\u9001\uFF0C\u53EF\u5728\u8349\u7A3F\u5217\u8868\u4E2D\u7EE7\u7EED\u7F16\u8F91");
      } else {
        const refreshed = await refreshSingleJob(job);
        store.announce(refreshed ? "\u64A4\u9500\u7A97\u53E3\u5DF2\u7ED3\u675F\u6216\u72B6\u6001\u5DF2\u66F4\u65B0" : "\u6682\u65F6\u65E0\u6CD5\u5237\u65B0\u53D1\u9001\u72B6\u6001\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  }
  async function handleReconcile(job) {
    if (busyRef.current) return;
    busyRef.current = job.id;
    setBusyId(job.id);
    try {
      const res = await store.apiFetch(
        `/send-jobs/${encodeURIComponent(job.id)}/reconcile`,
        { method: "POST", body: JSON.stringify({}) }
      );
      if (res.ok) {
        onJobUpdated({ ...job, ...res.data });
        if (res.data.state === "sent_unknown") {
          const reason = res.data.reason ?? "not_found";
          setReconcileReasonById((prev) => ({ ...prev, [job.id]: reason }));
          store.announce(reconcileReasonHint(reason));
        } else if (res.data.state === "sent") {
          setPendingResolve((prev) => prev?.jobId === job.id ? null : prev);
          store.announce("\u5DF2\u786E\u8BA4\u90AE\u4EF6\u53D1\u9001\u6210\u529F");
        } else {
          store.announce("\u5DF2\u66F4\u65B0\u53D1\u9001\u7ED3\u679C");
        }
      } else {
        const refreshed = await refreshSingleJob(job);
        const message = res.code === "RATE_LIMITED" ? "\u6838\u5BF9\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u518D\u8BD5\u6216\u76F4\u63A5\u9009\u62E9\u4EBA\u5DE5\u5904\u7F6E" : refreshed ? "\u6682\u65E0\u6CD5\u81EA\u52A8\u6838\u5BF9\u53D1\u9001\u7ED3\u679C\uFF0C\u8BF7\u67E5\u770B\u300C\u5DF2\u53D1\u9001\u300D\u540E\u4EBA\u5DE5\u5904\u7F6E" : "\u6682\u65F6\u65E0\u6CD5\u5237\u65B0\u53D1\u9001\u72B6\u6001\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5";
        store.announce(message);
      }
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  }
  async function handleResolve(job, resolution) {
    if (busyRef.current) return;
    busyRef.current = job.id;
    setBusyId(job.id);
    try {
      const res = await store.apiFetch(
        `/send-jobs/${encodeURIComponent(job.id)}/resolve`,
        { method: "POST", body: JSON.stringify({ resolution, confirm: true }) }
      );
      if (res.ok) {
        setPendingResolve(null);
        dismissJob(job.id);
        onJobUpdated({ ...job, ...res.data });
        if (resolution === "retry_edit" && typeof onDraftReopen === "function") {
          try {
            await onDraftReopen(job.draftId);
          } catch {
          }
        }
        try {
          await onJobResolved?.({ ...job, ...res.data }, resolution);
        } catch {
        }
        const msg = resolution === "mark_sent" ? "\u5DF2\u4EBA\u5DE5\u6807\u8BB0\u4E3A\u5DF2\u53D1\u9001" : resolution === "discard_draft" ? "\u5DF2\u5173\u95ED\u4F5C\u4E1A\u5E76\u820D\u5F03\u672C\u5730\u8349\u7A3F" : "\u5DF2\u5173\u95ED\u4F5C\u4E1A\u5E76\u89E3\u9501\u8349\u7A3F\uFF08\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\uFF09";
        store.announce(msg);
      } else {
        await refreshSingleJob(job);
        store.announce("\u4EBA\u5DE5\u5904\u7F6E\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u72B6\u6001\u540E\u91CD\u8BD5");
      }
    } finally {
      busyRef.current = null;
      setBusyId(null);
    }
  }
  return /* @__PURE__ */ jsx("div", { className: "fmail-job-stack", children: activeJobs.map((job) => {
    const cancelMs = job.cancelBefore ? Date.parse(job.cancelBefore) : NaN;
    const canCancel = job.state === "pending_undo" && Number.isFinite(cancelMs) && now < cancelMs;
    const remainMs = canCancel ? Math.max(0, cancelMs - now) : 0;
    const remainSec = canCancel ? Math.max(1, Math.ceil(remainMs / 1e3)) : 0;
    const totalUndoMs = undoDurationRef.current.get(job.id) ?? 4500;
    const progressPct = canCancel ? Math.max(0, Math.min(100, remainMs / totalUndoMs * 100)) : 0;
    const canDismiss = DISMISSIBLE_STATES.has(job.state);
    const canReedit = (job.state === "cancelled" && job.errorCode !== "MANUAL_DISCARD" || job.state === "expired_unsent") && typeof onDraftReopen === "function";
    const isUnknown = job.state === "sent_unknown";
    const isFailedKnown = job.state === "failed_known";
    const isSubmittingAfterUndo = job.state === "pending_undo" && !canCancel;
    const failureHint = isFailedKnown ? sendFailureHint(job.errorCode) : isUnknown ? reconcileReasonHint(supportsSentLookup === false ? "lookup_unsupported" : reconcileReasonById[job.id] ?? job.reconcile?.reason) : isSubmittingAfterUndo ? "\u64A4\u9500\u7A97\u53E3\u5DF2\u7ED3\u675F\uFF0C\u6B63\u5728\u63D0\u4EA4\u53D1\u9001\u2026" : canCancel ? "\u64A4\u9500\u7A97\u53E3\u7ED3\u675F\u540E\u5C06\u63D0\u4EA4\u6295\u9012" : "";
    const rawConfirm = pendingResolve?.jobId === job.id ? pendingResolve.resolution : null;
    const activeConfirm = rawConfirm && (isUnknown || isFailedKnown && rawConfirm !== "mark_sent") ? rawConfirm : null;
    const confirmCopy = activeConfirm ? resolutionConfirmCopy(job.state, activeConfirm) : null;
    return /* @__PURE__ */ jsxs(
      "div",
      {
        className: "fmail-job-bar",
        "data-tone": jobTone(job.state),
        role: canCancel ? "alert" : "status",
        "aria-live": canCancel ? "assertive" : "polite",
        children: [
          /* @__PURE__ */ jsxs("span", { className: "fmail-job-copy", children: [
            /* @__PURE__ */ jsxs("span", { children: [
              isSubmittingAfterUndo ? "\u6B63\u5728\u63D0\u4EA4\u53D1\u9001\u2026" : sendJobDisplayLabel(job),
              canCancel ? /* @__PURE__ */ jsxs("span", { "aria-live": "off", children: [
                "\uFF08\u5269\u4F59 ",
                remainSec,
                " \u79D2\uFF09"
              ] }) : null
            ] }),
            job.subject ? /* @__PURE__ */ jsxs("span", { className: "fmail-job-subject", children: [
              "\u300C",
              job.subject,
              "\u300D"
            ] }) : null,
            failureHint ? /* @__PURE__ */ jsx("span", { className: "fmail-job-hint", children: failureHint }) : null
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-job-actions", children: [
            canCancel ? /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                "data-variant": "accent",
                disabled: busyId === job.id,
                onClick: () => void handleCancel(job),
                children: [
                  "\u64A4\u9500\u53D1\u9001\uFF08",
                  remainSec,
                  " \u79D2\uFF09"
                ]
              }
            ) : null,
            (job.state === "sent" || isUnknown) && onOpenSentFolder ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: onOpenSentFolder, children: "\u67E5\u770B\u5DF2\u53D1\u9001" }) : null,
            canReedit ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => void onDraftReopen?.(job.draftId), children: "\u91CD\u65B0\u7F16\u8F91" }) : null,
            isUnknown && supportsSentLookup !== false ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busyId === job.id, onClick: () => void handleReconcile(job), children: "\u6838\u5BF9\u53D1\u9001\u7ED3\u679C" }) : null,
            isUnknown ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  disabled: busyId === job.id,
                  onClick: () => setPendingResolve({ jobId: job.id, resolution: "mark_sent" }),
                  children: "\u6807\u8BB0\u5DF2\u53D1\u9001"
                }
              ),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  disabled: busyId === job.id,
                  onClick: () => setPendingResolve({ jobId: job.id, resolution: "retry_edit" }),
                  children: "\u89E3\u9501\u5E76\u91CD\u65B0\u7F16\u8F91"
                }
              ),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  "data-variant": "ghost",
                  disabled: busyId === job.id,
                  onClick: () => setPendingResolve({ jobId: job.id, resolution: "discard_draft" }),
                  children: "\u5173\u95ED\u5E76\u820D\u5F03\u8349\u7A3F"
                }
              )
            ] }) : null,
            isFailedKnown ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  disabled: busyId === job.id,
                  onClick: () => setPendingResolve({ jobId: job.id, resolution: "retry_edit" }),
                  children: "\u89E3\u9501\u5E76\u91CD\u65B0\u7F16\u8F91"
                }
              ),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  "data-variant": "ghost",
                  disabled: busyId === job.id,
                  onClick: () => setPendingResolve({ jobId: job.id, resolution: "discard_draft" }),
                  children: "\u5173\u95ED\u5E76\u820D\u5F03\u8349\u7A3F"
                }
              )
            ] }) : null,
            canDismiss ? /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                "data-variant": "ghost",
                "aria-label": "\u5173\u95ED\u6B64\u6761\u53D1\u9001\u72B6\u6001",
                onClick: () => dismissJob(job.id),
                children: "\u5173\u95ED"
              }
            ) : null
          ] }),
          activeConfirm && confirmCopy ? /* @__PURE__ */ jsxs("div", { className: "fmail-job-confirm", role: "group", "aria-label": "\u4EBA\u5DE5\u5904\u7F6E\u4E8C\u6B21\u786E\u8BA4", "data-testid": "fmail-job-resolve-confirm", children: [
            /* @__PURE__ */ jsx("span", { children: confirmCopy.detail }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  "data-variant": activeConfirm === "discard_draft" ? "danger" : "primary",
                  disabled: busyId === job.id,
                  onClick: () => void handleResolve(job, activeConfirm),
                  children: confirmCopy.confirmLabel
                }
              ),
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  disabled: busyId === job.id,
                  onClick: () => setPendingResolve(null),
                  children: "\u53D6\u6D88"
                }
              )
            ] })
          ] }) : null,
          canCancel ? /* @__PURE__ */ jsx(
            "div",
            {
              className: "fmail-job-progress",
              "data-progress": Math.round(progressPct),
              style: { transform: `scaleX(${(progressPct / 100).toFixed(4)})` },
              "aria-hidden": "true"
            }
          ) : null
        ]
      },
      job.id
    );
  }) });
}

// src/ui/TodayWorkbench.tsx
var React19 = __toESM(require("react"), 1);
var TIER_LABEL = {
  overdue: "\u5DF2\u903E\u671F",
  due_today: "\u4ECA\u5929\u5230\u671F",
  d1: "\u5269 1 \u5929",
  d3: "\u8FD1 3 \u5929",
  d7: "\u8FD1 7 \u5929",
  scheduled: "\u8FDC\u671F",
  none: "\u65E0\u622A\u6B62"
};
var RECEIPT_LABEL = {
  pending: "\u672A\u56DE",
  pending_confirmation: "\u5F85\u786E\u6743",
  confirmed: "\u5DF2\u56DE",
  waived: "\u514D\u56DE"
};
function formatUpdatedAt2(iso) {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}
function waitingDaysLabel(sinceIso) {
  if (!sinceIso) return "\u7B49\u5F85\u4E2D";
  const diffDays = Math.max(0, Math.floor((Date.now() - Date.parse(sinceIso)) / 864e5));
  return diffDays === 0 ? "\u4ECA\u65E5\u5F00\u59CB\u7B49\u5F85" : `\u5DF2\u7B49\u5F85 ${diffDays} \u5929`;
}
function buildTodaySnoozePresets(nowMs = Date.now()) {
  const CST_MS = 8 * 36e5;
  const cstNow = new Date(nowMs + CST_MS);
  const y = cstNow.getUTCFullYear();
  const m = cstNow.getUTCMonth();
  const d = cstNow.getUTCDate();
  const dow = cstNow.getUTCDay();
  const toUtcIso = (year, month, day, hour, minute) => new Date(Date.UTC(year, month, day, hour, minute) - CST_MS).toISOString();
  const today18 = toUtcIso(y, m, d, 18, 0);
  const presets = [{ key: "2h", label: "2 \u5C0F\u65F6\u540E", iso: new Date(nowMs + 2 * 36e5).toISOString() }];
  if (Date.parse(today18) > nowMs + 15 * 6e4) presets.push({ key: "today18", label: "\u4ECA\u5929 18:00", iso: today18 });
  const daysToMon = dow === 0 ? 1 : 8 - dow;
  presets.push(
    { key: "tomorrow9", label: "\u660E\u5929 09:00", iso: toUtcIso(y, m, d + 1, 9, 0) },
    { key: "nextmon9", label: "\u4E0B\u5468\u4E00 09:00", iso: toUtcIso(y, m, d + daysToMon, 9, 0) }
  );
  return presets;
}
function TodayWorkbench({
  store,
  initialSubTab = "today",
  subTabNonce = 0,
  syncVersion = 0,
  highlightedCommitmentId = null,
  onOpenMessage,
  onOpenDraft,
  onOpenBriefing,
  onOpenTodos,
  onGoMail,
  onGoDrafts
}) {
  const [subTab, setSubTab] = React19.useState(initialSubTab);
  const [data, setData] = React19.useState(null);
  const [loading, setLoading] = React19.useState(true);
  const [busyId, setBusyId] = React19.useState(null);
  const [errorText, setErrorText] = React19.useState("");
  const [snoozeOpenMsgId, setSnoozeOpenMsgId] = React19.useState(null);
  const [triageUndo, setTriageUndo] = React19.useState(null);
  const triageUndoTimerRef = React19.useRef(null);
  const [newCmOpen, setNewCmOpen] = React19.useState(false);
  const [cmTitle, setCmTitle] = React19.useState("");
  const [cmRecipients, setCmRecipients] = React19.useState("");
  const [cmDeadline, setCmDeadline] = React19.useState("");
  const [cmNotes, setCmNotes] = React19.useState("");
  const [editingCmId, setEditingCmId] = React19.useState(null);
  const [editCmTitle, setEditCmTitle] = React19.useState("");
  const [editCmRecipients, setEditCmRecipients] = React19.useState("");
  const [editCmDeadline, setEditCmDeadline] = React19.useState("");
  const [editCmNotes, setEditCmNotes] = React19.useState("");
  const pendingCmConfirm = useInlineConfirm(6e3);
  React19.useEffect(() => {
    setSubTab(initialSubTab);
  }, [initialSubTab, subTabNonce]);
  React19.useEffect(() => () => {
    if (triageUndoTimerRef.current) clearTimeout(triageUndoTimerRef.current);
  }, []);
  const showTriageUndo = (messageId, label) => {
    if (triageUndoTimerRef.current) clearTimeout(triageUndoTimerRef.current);
    setTriageUndo({ messageId, label });
    triageUndoTimerRef.current = setTimeout(() => setTriageUndo(null), 15e3);
  };
  const loadToday = React19.useCallback(async () => {
    setLoading(true);
    setErrorText("");
    try {
      const res = await store.apiFetch("/today");
      if (res.ok) setData(res.data);
      else setErrorText("\u52A0\u8F7D\u4ECA\u65E5\u805A\u7126\u5931\u8D25");
    } finally {
      setLoading(false);
    }
  }, [store]);
  React19.useEffect(() => {
    void loadToday();
  }, [loadToday, syncVersion]);
  const handleMarkMailDone = async (messageId) => {
    setBusyId(messageId);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(messageId)}/triage`, {
        method: "PATCH",
        body: JSON.stringify({ state: "done" })
      });
      if (res.ok) {
        showTriageUndo(messageId, "\u5DF2\u6807\u4E3A\u5904\u7406\u5B8C\u6210");
        store.announce("\u5DF2\u6807\u4E3A\u5904\u7406\u5B8C\u6210\uFF0815 \u79D2\u5185\u53EF\u64A4\u9500\uFF09");
        await loadToday();
      } else {
        setErrorText("\u66F4\u65B0\u90AE\u4EF6\u72B6\u6001\u5931\u8D25");
      }
    } finally {
      setBusyId(null);
    }
  };
  const handleTodoPatch = async (todo, patch, message) => {
    setBusyId(todo.id);
    try {
      const res = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ expectedVersion: todo.version, ...patch })
      });
      if (res.ok) {
        store.announce(message);
        await loadToday();
      } else {
        setErrorText("\u66F4\u65B0\u5F85\u529E\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5");
      }
    } finally {
      setBusyId(null);
    }
  };
  const handleReceiptUpdate = async (commitmentId, receiptId, status) => {
    setBusyId(receiptId);
    try {
      const res = await store.apiFetch(`/commitments/${encodeURIComponent(commitmentId)}/receipts/${encodeURIComponent(receiptId)}`, {
        method: "PATCH",
        body: JSON.stringify({ status })
      });
      if (res.ok) {
        store.announce("\u5DF2\u66F4\u65B0\u56DE\u6267\u72B6\u6001");
        await loadToday();
      } else {
        setErrorText("\u66F4\u65B0\u56DE\u6267\u72B6\u6001\u5931\u8D25");
      }
    } finally {
      setBusyId(null);
    }
  };
  const handleCompleteCommitment = async (item) => {
    setBusyId(item.id);
    try {
      const res = await store.apiFetch(`/commitments/${encodeURIComponent(item.id)}/complete`, {
        method: "POST",
        body: JSON.stringify({ expectedVersion: item.version })
      });
      if (res.ok) {
        store.announce("\u6D3E\u5355\u5DF2\u7ED3\u6848");
        await loadToday();
      } else {
        setErrorText(res.code === "INVALID_INPUT" ? "\u5C1A\u6709\u672A\u786E\u8BA4\u56DE\u6267\uFF0C\u65E0\u6CD5\u7ED3\u6848" : "\u7ED3\u6848\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5");
      }
    } finally {
      setBusyId(null);
    }
  };
  const handleDraftFollowUp = async (item) => {
    const pendingEmails = item.receipts.filter((r) => r.status === "pending" || r.status === "pending_confirmation").map((r) => r.recipientEmail);
    if (pendingEmails.length === 0) return;
    setBusyId(`follow_${item.id}`);
    try {
      const res = await store.apiFetch("/drafts", {
        method: "POST",
        body: JSON.stringify({
          kind: "new",
          to: pendingEmails,
          subject: `\u63D0\u9192\uFF1A${item.title}`,
          text: `\u5404\u4F4D\u597D\uFF0C

\u5173\u4E8E\u300C${item.title}\u300D${item.deadlineDate ? `\uFF08\u622A\u6B62\u65E5\u671F\uFF1A${item.deadlineDate}\uFF09` : ""}\uFF0C\u8BF7\u5C1A\u672A\u786E\u8BA4\u56DE\u6267\u7684\u540C\u4E8B\u62BD\u7A7A\u53CD\u9988\u8FDB\u5C55\uFF0C\u611F\u8C22\u914D\u5408\u3002
`
        })
      });
      if (res.ok) {
        store.announce("\u5DF2\u751F\u6210\u50AC\u529E\u8349\u7A3F\uFF08\u9700\u5728\u53D1\u4FE1\u524D\u4EBA\u5DE5\u786E\u8BA4\uFF09");
        onOpenDraft?.(res.data.draftId, { commitmentId: item.id });
      } else {
        setErrorText("\u751F\u6210\u50AC\u529E\u8349\u7A3F\u5931\u8D25");
      }
    } finally {
      setBusyId(null);
    }
  };
  const handleSnoozeFocusMessage = async (messageId, snoozeUntil) => {
    setBusyId(messageId);
    setSnoozeOpenMsgId(null);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(messageId)}/triage`, {
        method: "PATCH",
        body: JSON.stringify({ state: "snoozed", snoozeUntil })
      });
      if (res.ok) {
        showTriageUndo(messageId, "\u5DF2\u5EF6\u540E\u63D0\u9192");
        store.announce("\u5DF2\u5EF6\u540E\u63D0\u9192\uFF0815 \u79D2\u5185\u53EF\u64A4\u9500\uFF09");
        await loadToday();
      } else {
        setErrorText("\u5EF6\u540E\u63D0\u9192\u5931\u8D25");
      }
    } finally {
      setBusyId(null);
    }
  };
  const handleUndoFocusTriage = async (messageId) => {
    setBusyId(`undo_${messageId}`);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(messageId)}/triage/undo`, {
        method: "POST",
        body: JSON.stringify({})
      });
      if (triageUndoTimerRef.current) clearTimeout(triageUndoTimerRef.current);
      setTriageUndo(null);
      if (res.ok) {
        store.announce("\u5DF2\u64A4\u9500\u72B6\u6001\u53D8\u66F4");
        await loadToday();
      } else {
        store.announce("\u64A4\u9500\u7A97\u53E3\u5DF2\u8FC7\u671F");
      }
    } finally {
      setBusyId(null);
    }
  };
  const handleReconcileCommitment = async (commitmentId) => {
    setBusyId(`rec_${commitmentId}`);
    try {
      const res = await store.apiFetch(
        `/commitments/${encodeURIComponent(commitmentId)}/reconcile`,
        { method: "POST", body: JSON.stringify({}) }
      );
      if (res.ok) {
        store.announce("\u5DF2\u5B8C\u6210\u56DE\u6267\u81EA\u52A8\u6838\u5BF9");
        await loadToday();
      } else {
        setErrorText("\u81EA\u52A8\u6838\u5BF9\u56DE\u6267\u5931\u8D25");
      }
    } finally {
      setBusyId(null);
    }
  };
  const handleCreateCommitment = async (event) => {
    event.preventDefault();
    const recipients = cmRecipients.split(/[,，;\n\s]+/u).map((s) => s.trim()).filter(Boolean);
    if (!cmTitle.trim() || recipients.length === 0) {
      setErrorText("\u8BF7\u586B\u5199\u6D3E\u5355\u6807\u9898\u4E0E\u81F3\u5C11\u4E00\u4F4D\u6536\u4EF6\u4EBA\u90AE\u7BB1");
      return;
    }
    setBusyId("create_cm");
    setErrorText("");
    try {
      const res = await store.apiFetch("/commitments", {
        method: "POST",
        body: JSON.stringify({
          title: cmTitle.trim(),
          recipients: recipients.map((email) => ({ email })),
          deadlineDate: cmDeadline || null,
          notes: cmNotes.trim()
        })
      });
      if (res.ok) {
        setCmTitle("");
        setCmRecipients("");
        setCmDeadline("");
        setCmNotes("");
        setNewCmOpen(false);
        store.announce("\u5DF2\u521B\u5EFA\u6D3E\u5355\u8FFD\u8E2A");
        await loadToday();
      } else {
        setErrorText("\u521B\u5EFA\u6D3E\u5355\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u90AE\u7BB1\u683C\u5F0F");
      }
    } finally {
      setBusyId(null);
    }
  };
  const beginEditCommitment = (item) => {
    setEditingCmId(item.id);
    setEditCmTitle(item.title);
    setEditCmRecipients(item.receipts.map((r) => r.recipientEmail).join(", "));
    setEditCmDeadline(item.deadlineDate ?? "");
    setEditCmNotes(item.notes ?? "");
    pendingCmConfirm.disarm();
    setErrorText("");
  };
  const handleSaveCommitmentEdit = async (event, item) => {
    event.preventDefault();
    const recipients = editCmRecipients.split(/[,，;\n\s]+/u).map((s) => s.trim()).filter(Boolean);
    if (!editCmTitle.trim() || recipients.length === 0) {
      setErrorText("\u8BF7\u586B\u5199\u6D3E\u5355\u6807\u9898\u4E0E\u81F3\u5C11\u4E00\u4F4D\u6536\u4EF6\u4EBA\u90AE\u7BB1");
      return;
    }
    setBusyId(`edit_${item.id}`);
    setErrorText("");
    try {
      const res = await store.apiFetch(`/commitments/${encodeURIComponent(item.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedVersion: item.version,
          title: editCmTitle.trim(),
          recipients: recipients.map((email) => ({ email })),
          deadlineDate: editCmDeadline || null,
          notes: editCmNotes.trim()
        })
      });
      if (res.ok) {
        setEditingCmId(null);
        store.announce("\u5DF2\u66F4\u65B0\u6D3E\u5355\u4FE1\u606F");
        await loadToday();
      } else {
        setErrorText(res.code === "STALE_REVISION" ? "\u6D3E\u5355\u5DF2\u5728\u522B\u5904\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5" : "\u66F4\u65B0\u6D3E\u5355\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u90AE\u7BB1\u683C\u5F0F");
      }
    } finally {
      setBusyId(null);
    }
  };
  const handleCancelOrDeleteCommitment = async (item, kind) => {
    setBusyId(`${kind}_${item.id}`);
    setErrorText("");
    try {
      const res = kind === "cancel" ? await store.apiFetch(`/commitments/${encodeURIComponent(item.id)}/cancel`, {
        method: "POST",
        body: JSON.stringify({ expectedVersion: item.version })
      }) : await store.apiFetch(`/commitments/${encodeURIComponent(item.id)}?expectedVersion=${encodeURIComponent(String(item.version))}`, {
        method: "DELETE"
      });
      if (res.ok) {
        pendingCmConfirm.disarm();
        store.announce(kind === "cancel" ? "\u5DF2\u53D6\u6D88\u6D3E\u5355" : "\u5DF2\u5220\u9664\u6D3E\u5355");
        await loadToday();
      } else {
        setErrorText(kind === "cancel" ? "\u53D6\u6D88\u6D3E\u5355\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5" : "\u5220\u9664\u6D3E\u5355\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5");
      }
    } finally {
      setBusyId(null);
    }
  };
  const renderCommitmentsList = (list, heading) => /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card", "aria-label": heading, children: [
    /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head", children: [
      /* @__PURE__ */ jsxs("h4", { className: "fmail-wb-card-title fmail-wb-card-title-row", children: [
        /* @__PURE__ */ jsx(IconTrackReceipt, { size: 15 }),
        /* @__PURE__ */ jsxs("span", { children: [
          heading,
          "\uFF08",
          list.length,
          "\uFF09"
        ] })
      ] }),
      heading === "\u5916\u53D1\u6D3E\u5355\u4E0E\u56DE\u6267\u8FFD\u8E2A" ? /* @__PURE__ */ jsx(
        "button",
        {
          type: "button",
          className: "fmail-btn fmail-btn-compact",
          onClick: () => setNewCmOpen((v) => !v),
          children: newCmOpen ? "\u6536\u8D77\u8868\u5355" : "\u65B0\u5EFA\u6D3E\u5355\u8FFD\u8E2A"
        }
      ) : null
    ] }),
    heading === "\u5916\u53D1\u6D3E\u5355\u4E0E\u56DE\u6267\u8FFD\u8E2A" && newCmOpen ? /* @__PURE__ */ jsxs("form", { className: "fmail-wb-form fmail-wb-edit-form", onSubmit: (e) => void handleCreateCommitment(e), "data-testid": "fmail-new-commitment-form", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-form-grid", children: [
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input fmail-form-span-2",
            "aria-label": "\u6D3E\u5355\u6807\u9898",
            placeholder: "\u6D3E\u5355\u6807\u9898",
            value: cmTitle,
            onChange: (e) => setCmTitle(e.target.value),
            onKeyDown: (e) => {
              if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                e.preventDefault();
              }
            }
          }
        ),
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input",
            "aria-label": "\u8FFD\u8E2A\u6536\u4EF6\u4EBA\u90AE\u7BB1",
            placeholder: "\u6536\u4EF6\u4EBA\u90AE\u7BB1\uFF08\u9017\u53F7\u6216\u7A7A\u683C\u5206\u9694\uFF09",
            value: cmRecipients,
            onChange: (e) => setCmRecipients(e.target.value),
            onKeyDown: (e) => {
              if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                e.preventDefault();
              }
            }
          }
        ),
        /* @__PURE__ */ jsx(
          "input",
          {
            type: "date",
            className: "fmail-wb-input",
            "aria-label": "\u622A\u6B62\u65E5\u671F",
            value: cmDeadline,
            onChange: (e) => setCmDeadline(e.target.value)
          }
        ),
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input fmail-form-span-2",
            "aria-label": "\u6D3E\u5355\u5907\u6CE8",
            placeholder: "\u53EF\u9009\u5907\u6CE8",
            value: cmNotes,
            onChange: (e) => setCmNotes(e.target.value),
            onKeyDown: (e) => {
              if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                e.preventDefault();
              }
            }
          }
        )
      ] }),
      /* @__PURE__ */ jsx("div", { className: "fmail-batch-actions", children: /* @__PURE__ */ jsx("button", { type: "submit", className: "fmail-btn fmail-btn-compact", "data-variant": "accent", disabled: busyId === "create_cm", children: "\u521B\u5EFA\u8FFD\u8E2A" }) })
    ] }) : null,
    list.length === 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-empty", children: [
      /* @__PURE__ */ jsx(IconTrackReceipt, { size: 24, className: "fmail-empty-icon" }),
      /* @__PURE__ */ jsx("span", { children: "\u5F53\u524D\u65E0\u5F85\u8FFD\u8E2A\u7684\u5916\u53D1\u6D3E\u5355" })
    ] }) : /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: list.map((item) => {
      const isHighlighted = Boolean(highlightedCommitmentId && highlightedCommitmentId === item.id);
      const isEditing = editingCmId === item.id;
      const confirmKind = pendingCmConfirm.armed?.id === item.id ? pendingCmConfirm.armed.kind : null;
      return /* @__PURE__ */ jsx(
        "li",
        {
          className: "fmail-wb-commitment",
          "data-highlighted": isHighlighted ? "true" : void 0,
          "data-commitment-id": item.id,
          children: isEditing ? /* @__PURE__ */ jsxs("form", { className: "fmail-wb-form fmail-wb-edit-form", onSubmit: (e) => void handleSaveCommitmentEdit(e, item), children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-form-grid", children: [
              /* @__PURE__ */ jsx(
                "input",
                {
                  className: "fmail-wb-input fmail-form-span-2",
                  "aria-label": "\u7F16\u8F91\u6D3E\u5355\u6807\u9898",
                  value: editCmTitle,
                  onChange: (e) => setEditCmTitle(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                      e.preventDefault();
                    }
                  }
                }
              ),
              /* @__PURE__ */ jsx(
                "input",
                {
                  className: "fmail-wb-input",
                  "aria-label": "\u7F16\u8F91\u6D3E\u5355\u6536\u4EF6\u4EBA\u90AE\u7BB1",
                  value: editCmRecipients,
                  onChange: (e) => setEditCmRecipients(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                      e.preventDefault();
                    }
                  }
                }
              ),
              /* @__PURE__ */ jsx(
                "input",
                {
                  type: "date",
                  className: "fmail-wb-input",
                  "aria-label": "\u7F16\u8F91\u622A\u6B62\u65E5\u671F",
                  value: editCmDeadline,
                  onChange: (e) => setEditCmDeadline(e.target.value)
                }
              ),
              /* @__PURE__ */ jsx(
                "input",
                {
                  className: "fmail-wb-input fmail-form-span-2",
                  "aria-label": "\u7F16\u8F91\u6D3E\u5355\u5907\u6CE8",
                  value: editCmNotes,
                  onChange: (e) => setEditCmNotes(e.target.value),
                  onKeyDown: (e) => {
                    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) {
                      e.preventDefault();
                    }
                  }
                }
              )
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
              /* @__PURE__ */ jsx("button", { type: "submit", className: "fmail-btn fmail-btn-compact", "data-variant": "accent", disabled: busyId === `edit_${item.id}`, children: "\u4FDD\u5B58\u4FEE\u6539" }),
              /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => setEditingCmId(null), children: "\u53D6\u6D88" })
            ] })
          ] }) : /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-head", children: [
              /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
                /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-title", children: [
                  /* @__PURE__ */ jsx("span", { className: "fmail-tier-badge", "data-tier": item.reminderTier, children: TIER_LABEL[item.reminderTier] }),
                  " ",
                  item.title,
                  isHighlighted ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": "ok", children: " \u5DF2\u8FD4\u56DE\u539F\u6D3E\u5355" }) : null
                ] }),
                /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: [
                  item.deadlineDate ? `\u622A\u6B62 ${item.deadlineDate}` : "\u672A\u8BBE\u622A\u6B62",
                  item.nextFollowUpAt ? `\u4E0B\u6B21\u8DDF\u8FDB ${item.nextFollowUpAt.slice(0, 10)}` : "",
                  `\u5DF2\u56DE ${item.counts.confirmed}/${item.counts.total}`,
                  item.counts.pendingConfirmation > 0 ? `\u5F85\u786E\u6743 ${item.counts.pendingConfirmation}` : ""
                ].filter(Boolean).join(" \xB7 ") }),
                item.notes ? /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-meta", children: [
                  "\u5907\u6CE8\uFF1A",
                  item.notes
                ] }) : null
              ] }),
              /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
                item.sourceMessageId && item.sourceFolderId ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => onOpenMessage(item.sourceFolderId, item.sourceMessageId), children: "\u67E5\u770B\u539F\u90AE\u4EF6" }) : null,
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    disabled: busyId === `rec_${item.id}`,
                    onClick: () => void handleReconcileCommitment(item.id),
                    children: "\u81EA\u52A8\u6838\u5BF9\u56DE\u6267"
                  }
                ),
                !item.canComplete ? /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    disabled: busyId === `follow_${item.id}`,
                    onClick: () => void handleDraftFollowUp(item),
                    children: "\u50AC\u529E\u8349\u7A3F"
                  }
                ) : null,
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    disabled: Boolean(busyId),
                    onClick: () => beginEditCommitment(item),
                    children: "\u7F16\u8F91"
                  }
                ),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    "data-variant": item.canComplete ? "accent" : void 0,
                    disabled: !item.canComplete || busyId === item.id,
                    title: item.canComplete ? "\u6240\u6709\u56DE\u6267\u5DF2\u95ED\u73AF\uFF0C\u53EF\u7ED3\u6848" : "\u987B\u5168\u90E8\u6536\u4EF6\u4EBA\u56DE\u6267\u786E\u8BA4\u6216\u514D\u56DE\u540E\u65B9\u53EF\u7ED3\u6848",
                    onClick: () => void handleCompleteCommitment(item),
                    children: "\u7ED3\u6848"
                  }
                ),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    "data-variant": "ghost",
                    disabled: Boolean(busyId),
                    onClick: () => pendingCmConfirm.arm({ id: item.id, kind: "cancel" }),
                    children: "\u53D6\u6D88\u6D3E\u5355"
                  }
                ),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    "data-variant": "ghost",
                    disabled: Boolean(busyId),
                    onClick: () => pendingCmConfirm.arm({ id: item.id, kind: "delete" }),
                    children: "\u5220\u9664"
                  }
                )
              ] })
            ] }),
            confirmKind ? /* @__PURE__ */ jsxs("div", { className: "fmail-job-confirm", role: "group", "aria-label": "\u6D3E\u5355\u64CD\u4F5C\u4E8C\u6B21\u786E\u8BA4", children: [
              /* @__PURE__ */ jsx("span", { children: confirmKind === "cancel" ? "\u786E\u8BA4\u53D6\u6D88\u6B64\u6D3E\u5355\uFF1F\u53D6\u6D88\u540E\u5C06\u79FB\u51FA\u300C\u7B49\u5F85\u4E2D\u300D\uFF0C\u4E0D\u5F71\u54CD\u5DF2\u53D1\u90AE\u4EF6\u3002" : "\u786E\u8BA4\u5220\u9664\u6B64\u6D3E\u5355\u53CA\u5173\u8054\u56DE\u6267\u8BB0\u5F55\uFF1F\u5220\u9664\u540E\u4E0D\u53EF\u6062\u590D\uFF0C\u4E0D\u5F71\u54CD\u5DF2\u53D1\u90AE\u4EF6\u3002" }),
              /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-btn fmail-btn-compact",
                    "data-variant": confirmKind === "delete" ? "danger" : "primary",
                    disabled: busyId === `${confirmKind}_${item.id}`,
                    onClick: () => void handleCancelOrDeleteCommitment(item, confirmKind),
                    children: confirmKind === "cancel" ? "\u786E\u8BA4\u53D6\u6D88\u6D3E\u5355" : "\u786E\u8BA4\u5220\u9664"
                  }
                ),
                /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => pendingCmConfirm.disarm(), children: "\u8FD4\u56DE" })
              ] })
            ] }) : null,
            item.receipts.length > 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-receipt-chips", children: item.receipts.map((rc) => /* @__PURE__ */ jsxs("span", { className: "fmail-receipt-chip", "data-status": rc.status, children: [
              /* @__PURE__ */ jsxs("span", { children: [
                rc.recipientName || rc.recipientEmail,
                " \xB7 ",
                RECEIPT_LABEL[rc.status]
              ] }),
              rc.status !== "confirmed" ? /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-inline-link",
                  disabled: busyId === rc.id,
                  onClick: () => void handleReceiptUpdate(item.id, rc.id, "confirmed"),
                  children: "\u786E\u8BA4"
                }
              ) : null,
              rc.status !== "waived" && rc.status !== "confirmed" ? /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-inline-link",
                  disabled: busyId === rc.id,
                  onClick: () => void handleReceiptUpdate(item.id, rc.id, "waived"),
                  children: "\u514D\u56DE"
                }
              ) : /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-inline-link",
                  disabled: busyId === rc.id,
                  onClick: () => void handleReceiptUpdate(item.id, rc.id, "pending"),
                  children: "\u9000\u56DE\u5F85\u6838"
                }
              )
            ] }, rc.id)) }) : null
          ] })
        },
        item.id
      );
    }) })
  ] });
  const todayTodos = data?.views?.today?.todos ?? [];
  const waitingTodos = data?.views?.waiting?.todos ?? [];
  const followingTodos = data?.views?.following?.todos ?? [];
  const urgentCommitments = data?.views?.today?.urgentCommitments ?? [];
  const allCommitments = data?.views?.waiting?.commitments ?? data?.outstandingCommitments ?? [];
  const pendingConfirmations = data?.pendingConfirmations ?? [];
  const plannedTodayCount = todayTodos.filter((t) => t.plannedFor === data?.todayDate).length;
  const unreadCleanCount = data?.counts?.inboxUnread ?? data?.counts?.unreadClean ?? 0;
  const outstandingCount = data?.counts?.outstandingCommitments ?? 0;
  const openTodoCount = data?.counts?.openTodoCount ?? 0;
  const pendingSendsCount = data?.counts?.pendingSends ?? 0;
  const briefingActionCount = (data?.briefingSummary?.signals?.action_create_count ?? 0) + (data?.briefingSummary?.signals?.action_relate_count ?? 0) + (data?.briefingSummary?.signals?.action_suggest_count ?? 0);
  const briefingRiskCount = data?.briefingSummary?.signals?.risk_count ?? 0;
  return /* @__PURE__ */ jsx("div", { className: "fmail-wb-scroll", "data-testid": "fmail-today-workbench", children: /* @__PURE__ */ jsxs("div", { className: "fmail-wb-inner", children: [
    /* @__PURE__ */ jsxs("header", { className: "fmail-page-header", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-page-header-left", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-page-icon", "aria-hidden": "true", children: /* @__PURE__ */ jsx(IconSunFocus, { size: 18 }) }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-page-title-group", children: [
          /* @__PURE__ */ jsx("h3", { className: "fmail-page-title", children: "\u4ECA\u65E5\u805A\u7126" }),
          /* @__PURE__ */ jsxs("p", { className: "fmail-page-subtitle", children: [
            data?.briefingSummary?.headline ? `\u8FD1 24 \u5C0F\u65F6\u7814\u5224\uFF1A${data.briefingSummary.headline}` : "\u6C47\u603B\u91CD\u70B9\u6765\u4FE1\u3001\u5916\u53D1\u6D3E\u5355\u56DE\u6267\u4E0E\u5F85\u5904\u7406\u4EFB\u52A1",
            data?.generatedAt ? ` \xB7 \u66F4\u65B0\u4E8E ${formatUpdatedAt2(data.generatedAt)}` : "",
            briefingActionCount > 0 || briefingRiskCount > 0 ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              " \xB7 ",
              /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-inline-link", onClick: onOpenBriefing, children: [
                "\u67E5\u770B ",
                briefingActionCount,
                " \u9879\u884C\u52A8 / ",
                briefingRiskCount,
                " \u9879\u98CE\u9669"
              ] })
            ] }) : null
          ] })
        ] })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-page-header-actions", children: [
        /* @__PURE__ */ jsx("div", { className: "fmail-workspace-tabs", role: "tablist", "aria-label": "\u4ECA\u65E5\u4E09\u89C6\u56FE\u5207\u6362", children: [
          ["today", `\u4ECA\u5929 ${todayTodos.length + (data?.focusMessages?.length ?? 0) + urgentCommitments.length + pendingConfirmations.length}`],
          ["waiting", `\u7B49\u5F85\u4E2D ${waitingTodos.length + allCommitments.length}`],
          ["following", `\u6301\u7EED\u8DDF\u8E2A ${followingTodos.length}`]
        ].map(([key, label]) => /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            role: "tab",
            "aria-selected": subTab === key,
            className: "fmail-workspace-tab",
            "data-active": subTab === key ? "true" : "false",
            onClick: () => setSubTab(key),
            children: label
          },
          key
        )) }),
        /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-btn fmail-btn-compact fmail-btn-toolbar", disabled: loading, onClick: () => void loadToday(), children: [
          /* @__PURE__ */ jsx(IconRefresh, { size: 13 }),
          /* @__PURE__ */ jsx("span", { children: loading ? "\u5237\u65B0\u4E2D\u2026" : "\u5237\u65B0" })
        ] })
      ] })
    ] }),
    triageUndo ? /* @__PURE__ */ jsxs("div", { className: "fmail-undo-bar", role: "status", "data-testid": "fmail-today-triage-undo-bar", children: [
      /* @__PURE__ */ jsx("span", { children: triageUndo.label }),
      /* @__PURE__ */ jsx(
        "button",
        {
          type: "button",
          className: "fmail-btn fmail-btn-compact",
          disabled: busyId === `undo_${triageUndo.messageId}`,
          onClick: () => void handleUndoFocusTriage(triageUndo.messageId),
          children: "\u64A4\u9500\uFF0815 \u79D2\uFF09"
        }
      )
    ] }) : null,
    errorText && data ? /* @__PURE__ */ jsx("div", { className: "fmail-danger-note", role: "alert", children: errorText }) : null,
    !data && !loading && errorText ? /* @__PURE__ */ jsx(
      WorkspaceState,
      {
        kind: "error",
        title: errorText,
        description: "\u8BF7\u786E\u8BA4\u7F51\u7EDC\u6216\u4F01\u4E1A\u90AE\u7BB1\u8FDE\u63A5\u540E\u91CD\u8BD5\u3002",
        action: /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", "data-variant": "primary", onClick: () => void loadToday(), children: "\u91CD\u8BD5" })
      }
    ) : null,
    !data && loading ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-loading", "aria-busy": "true", "aria-label": "\u6B63\u5728\u52A0\u8F7D\u4ECA\u65E5\u805A\u7126", children: [
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-md" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-sm" })
    ] }) : null,
    subTab === "today" && pendingConfirmations.length > 0 ? /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card fmail-warning-banner", role: "alert", "data-testid": "fmail-today-pending-confirmations", children: [
      /* @__PURE__ */ jsx("div", { className: "fmail-wb-card-head", children: /* @__PURE__ */ jsxs("h4", { className: "fmail-wb-card-title fmail-wb-card-title-row", children: [
        /* @__PURE__ */ jsx(IconAlertTriangle, { size: 15 }),
        /* @__PURE__ */ jsxs("span", { children: [
          "\u5F85\u4EBA\u5DE5\u786E\u8BA4\u53D1\u9001\uFF08",
          pendingConfirmations.length,
          "\uFF09"
        ] })
      ] }) }),
      /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: pendingConfirmations.map((c) => /* @__PURE__ */ jsxs("li", { className: "fmail-wb-item", children: [
        /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-meta", children: [
          "\u8349\u7A3F\u5F85\u786E\u8BA4\uFF08",
          c.challengeCount,
          " \u9879\u98CE\u9669\u63D0\u793A \xB7 \u6709\u6548\u671F\u81F3 ",
          formatUpdatedAt2(c.expiresAt),
          "\uFF09"
        ] }),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn fmail-btn-compact",
            "data-variant": "accent",
            onClick: () => onOpenDraft?.(c.draftId),
            children: "\u524D\u5F80\u786E\u8BA4"
          }
        )
      ] }, c.confirmationId)) })
    ] }) : null,
    /* @__PURE__ */ jsxs("div", { className: "fmail-wb-grid", children: [
      /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-wb-stat fmail-wb-stat-btn", onClick: () => onGoMail?.(), children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-wb-stat-head", children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-wb-stat-label", children: "\u6536\u4EF6\u7BB1\u672A\u8BFB" }),
          /* @__PURE__ */ jsx(IconMail, { size: 14 })
        ] }),
        /* @__PURE__ */ jsx("span", { className: "fmail-wb-stat-value", "data-tone": unreadCleanCount > 0 ? "accent" : void 0, children: unreadCleanCount })
      ] }),
      /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-wb-stat fmail-wb-stat-btn", onClick: () => setSubTab("waiting"), children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-wb-stat-head", children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-wb-stat-label", children: "\u7B49\u5F85\u56DE\u6267\u6D3E\u5355" }),
          /* @__PURE__ */ jsx(IconHourglass, { size: 14 })
        ] }),
        /* @__PURE__ */ jsx("span", { className: "fmail-wb-stat-value", "data-tone": outstandingCount > 0 ? "warn" : void 0, children: outstandingCount })
      ] }),
      /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-wb-stat fmail-wb-stat-btn", onClick: onOpenTodos, children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-wb-stat-head", children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-wb-stat-label", children: "\u6D3B\u8DC3\u5F85\u529E" }),
          /* @__PURE__ */ jsx(IconCheckCircle, { size: 14 })
        ] }),
        /* @__PURE__ */ jsx("span", { className: "fmail-wb-stat-value", "data-tone": openTodoCount > 0 ? "accent" : void 0, children: openTodoCount })
      ] }),
      /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-wb-stat fmail-wb-stat-btn", onClick: () => onGoDrafts?.(), children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-wb-stat-head", children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-wb-stat-label", children: "\u5F85\u5904\u7406\u53D1\u9001" }),
          /* @__PURE__ */ jsx(IconSend, { size: 14 })
        ] }),
        /* @__PURE__ */ jsx("span", { className: "fmail-wb-stat-value", "data-tone": pendingSendsCount > 0 ? "danger" : void 0, children: pendingSendsCount })
      ] })
    ] }),
    subTab === "today" ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
      (data?.focusMessages ?? []).length === 0 && todayTodos.length === 0 && urgentCommitments.length === 0 && data ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card fmail-wb-empty", children: [
        /* @__PURE__ */ jsx(EmptyTodayIllustration, { size: 52 }),
        /* @__PURE__ */ jsx("span", { children: "\u4ECA\u65E5\u91CD\u8981\u4E8B\u9879\u5DF2\u6E05\u7A7A" })
      ] }) : /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card", "aria-label": "\u91CD\u70B9\u6765\u4FE1", children: [
        /* @__PURE__ */ jsx("div", { className: "fmail-wb-card-head", children: /* @__PURE__ */ jsx("h4", { className: "fmail-wb-card-title", children: "\u7D27\u6025\u4E0E\u91CD\u8981\u5F85\u5904\u7406" }) }),
        (data?.focusMessages ?? []).length === 0 ? /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u5F53\u524D\u6CA1\u6709\u5F85\u5904\u7406\u7684\u7D27\u6025\u6216\u91CD\u8981\u90AE\u4EF6\u3002" }) : /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: (data?.focusMessages ?? []).map((msg) => /* @__PURE__ */ jsxs("li", { className: "fmail-wb-item", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
            /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-title", children: [
              !msg.isRead ? /* @__PURE__ */ jsx("span", { className: "fmail-unread-dot", "aria-label": "\u672A\u8BFB" }) : null,
              /* @__PURE__ */ jsx("span", { className: "fmail-prio-badge", "data-prio": msg.priority, children: formatPriorityLabel(msg.priority) }),
              " ",
              msg.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09",
              " ",
              msg.replied ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": "ok", children: "\u5DF2\u56DE\u590D" }) : null
            ] }),
            /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: [msg.from.name || msg.from.email || "\u672A\u77E5\u53D1\u4EF6\u4EBA", formatUpdatedAt2(msg.receivedAt)].filter(Boolean).join(" \xB7 ") }),
            msg.snippet ? /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta fmail-search-excerpt", children: msg.snippet }) : null
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => onOpenMessage(msg.folderId, msg.id), children: "\u9605\u8BFB" }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-snooze-wrap", children: [
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-btn fmail-btn-compact",
                  disabled: busyId === msg.id,
                  "aria-expanded": snoozeOpenMsgId === msg.id,
                  onClick: () => setSnoozeOpenMsgId((prev) => prev === msg.id ? null : msg.id),
                  children: "\u5EF6\u540E"
                }
              ),
              snoozeOpenMsgId === msg.id ? /* @__PURE__ */ jsx("div", { className: "fmail-snooze-popover", role: "menu", "aria-label": "\u9009\u62E9\u5EF6\u540E\u65F6\u95F4", children: buildTodaySnoozePresets().map((preset) => /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  role: "menuitem",
                  className: "fmail-snooze-option",
                  onClick: () => void handleSnoozeFocusMessage(msg.id, preset.iso),
                  children: preset.label
                },
                preset.key
              )) }) : null
            ] }),
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                disabled: busyId === msg.id,
                onClick: () => void handleMarkMailDone(msg.id),
                children: "\u5DF2\u5904\u7406"
              }
            )
          ] })
        ] }, msg.id)) })
      ] }),
      urgentCommitments.length > 0 ? renderCommitmentsList(urgentCommitments, "\u4E34\u671F\u5916\u53D1\u6D3E\u5355\u63D0\u9192") : null,
      /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card", "aria-label": "\u5230\u671F\u5F85\u529E", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            /* @__PURE__ */ jsx("h4", { className: "fmail-wb-card-title", children: "\u4ECA\u65E5\u4E0E\u903E\u671F\u5F85\u529E" }),
            /* @__PURE__ */ jsxs(
              "span",
              {
                className: "fmail-badge",
                "data-tone": plannedTodayCount >= 5 ? "warn" : void 0,
                title: "\u6BCF\u65E5\u5EFA\u8BAE\u6392\u671F\u4E0A\u9650\u4E3A 5 \u9879\uFF0C\u8D85\u51FA\u53EF\u79FB\u81F3\u6301\u7EED\u8DDF\u8E2A",
                "aria-label": `\u4ECA\u65E5\u5DF2\u6392\u671F ${plannedTodayCount} / 5\uFF0C\u6BCF\u65E5\u5EFA\u8BAE\u6392\u671F\u4E0A\u9650 5 \u9879`,
                children: [
                  "\u4ECA\u65E5\u5DF2\u6392\u671F ",
                  plannedTodayCount,
                  " / 5\uFF08\u5EFA\u8BAE\u4E0A\u9650\uFF09"
                ]
              }
            )
          ] }),
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: onOpenTodos, children: "\u5168\u90E8\u5F85\u529E" })
        ] }),
        todayTodos.length === 0 ? /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u4ECA\u65E5\u6682\u65E0\u5230\u671F\u6216\u5DF2\u5B89\u6392\u7684\u5F85\u529E\u3002" }) : /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: todayTodos.map((todo) => /* @__PURE__ */ jsxs("li", { className: "fmail-wb-item", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
            /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-title", children: todo.title }),
            /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: [todo.dueDate ? `\u622A\u6B62 ${todo.dueDate}` : "", todo.plannedFor ? `\u8BA1\u5212 ${todo.plannedFor}` : "", todo.messageSubject ? `\u5173\u8054\uFF1A${todo.messageSubject}` : ""].filter(Boolean).join(" \xB7 ") || "\u5DF2\u5230\u671F" })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            todo.messageId && todo.messageFolderId ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => onOpenMessage(todo.messageFolderId, todo.messageId), children: "\u67E5\u770B\u539F\u90AE\u4EF6" }) : null,
            todo.plannedFor ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busyId === todo.id, onClick: () => void handleTodoPatch(todo, { plannedFor: null }, "\u5DF2\u79FB\u56DE\u6301\u7EED\u8DDF\u8E2A"), children: "\u79FB\u56DE\u6301\u7EED\u8DDF\u8E2A" }) : null,
            /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busyId === todo.id, onClick: () => void handleTodoPatch(todo, { status: "done" }, "\u5DF2\u5B8C\u6210\u5F85\u529E"), children: "\u5B8C\u6210" })
          ] })
        ] }, todo.id)) })
      ] })
    ] }) : null,
    subTab === "waiting" ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
      renderCommitmentsList(allCommitments, "\u5916\u53D1\u6D3E\u5355\u4E0E\u56DE\u6267\u8FFD\u8E2A"),
      /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card", "aria-label": "\u7B49\u5F85\u4E2D\u7684\u5F85\u529E", children: [
        /* @__PURE__ */ jsx("div", { className: "fmail-wb-card-head", children: /* @__PURE__ */ jsxs("h4", { className: "fmail-wb-card-title", children: [
          "\u7B49\u5F85\u4ED6\u4EBA\u53CD\u9988\u7684\u5F85\u529E\uFF08",
          waitingTodos.length,
          "\uFF09"
        ] }) }),
        waitingTodos.length === 0 ? /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u6682\u65E0\u5904\u4E8E\u7B49\u5F85\u72B6\u6001\u7684\u5F85\u529E\u3002" }) : /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: waitingTodos.map((todo) => /* @__PURE__ */ jsxs("li", { className: "fmail-wb-item", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
            /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-title", children: todo.title }),
            /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: [todo.waitingOn ? `\u7B49\u5F85\uFF1A${todo.waitingOn}` : "", waitingDaysLabel(todo.waitingSince)].filter(Boolean).join(" \xB7 ") })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            todo.messageId && todo.messageFolderId ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => onOpenMessage(todo.messageFolderId, todo.messageId), children: "\u67E5\u770B\u539F\u90AE\u4EF6" }) : null,
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                disabled: busyId === todo.id,
                onClick: () => void handleTodoPatch(todo, { lifecycleBucket: "active", waitingOn: "" }, "\u5DF2\u8F6C\u4E3A\u5904\u7406\u4E2D"),
                children: "\u8F6C\u4E3A\u5904\u7406\u4E2D"
              }
            ),
            /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busyId === todo.id, onClick: () => void handleTodoPatch(todo, { status: "done" }, "\u5DF2\u5B8C\u6210\u5F85\u529E"), children: "\u5B8C\u6210" })
          ] })
        ] }, todo.id)) })
      ] })
    ] }) : null,
    subTab === "following" ? /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card", "aria-label": "\u6301\u7EED\u8DDF\u8E2A\u5F85\u529E", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-wb-card-head", children: [
        /* @__PURE__ */ jsxs("h4", { className: "fmail-wb-card-title", children: [
          "\u6301\u7EED\u8DDF\u8E2A\uFF08",
          followingTodos.length,
          "\uFF09"
        ] }),
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-inline-link", onClick: onOpenTodos, children: "\u7BA1\u7406\u5F85\u529E" })
      ] }),
      followingTodos.length === 0 ? /* @__PURE__ */ jsx("p", { className: "fmail-wb-item-meta", children: "\u6682\u65E0\u8FDC\u671F\u6216\u672A\u6392\u671F\u8DDF\u8E2A\u9879\u3002" }) : /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: followingTodos.map((todo) => /* @__PURE__ */ jsxs("li", { className: "fmail-wb-item", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-title", children: todo.title }),
          /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: todo.dueDate ? `\u622A\u6B62 ${todo.dueDate}` : "\u672A\u8BBE\u622A\u6B62\u65E5" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
          todo.messageId && todo.messageFolderId ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => onOpenMessage(todo.messageFolderId, todo.messageId), children: "\u67E5\u770B\u539F\u90AE\u4EF6" }) : null,
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact",
              disabled: busyId === todo.id || !data?.todayDate,
              onClick: () => void handleTodoPatch(todo, { plannedFor: data?.todayDate }, "\u5DF2\u5B89\u6392\u5230\u4ECA\u5929"),
              children: "\u5B89\u6392\u4ECA\u5929"
            }
          ),
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busyId === todo.id, onClick: () => void handleTodoPatch(todo, { status: "done" }, "\u5DF2\u5B8C\u6210\u5F85\u529E"), children: "\u5B8C\u6210" })
        ] })
      ] }, todo.id)) })
    ] }) : null,
    data?.latestRecalcReceipt ? /* @__PURE__ */ jsxs("footer", { className: "fmail-wb-footer-meta", "data-testid": "fmail-today-recalc-receipt", children: [
      "\u6700\u8FD1\u89C4\u5219\u91CD\u7B97\uFF1A\u8BC4\u4F30 ",
      data.latestRecalcReceipt.evaluatedCount,
      " \u5C01 \xB7 \u53D8\u66F4 ",
      data.latestRecalcReceipt.changedCount,
      " \u5C01 \xB7 ",
      formatUpdatedAt2(data.latestRecalcReceipt.appliedAt)
    ] }) : null
  ] }) });
}

// src/ui/TodosPanel.tsx
var React20 = __toESM(require("react"), 1);
function TodosPanel({ store, onOpenMessage }) {
  const [items, setItems] = React20.useState([]);
  const [statusFilter, setStatusFilter] = React20.useState("open");
  const [title, setTitle] = React20.useState("");
  const [priority, setPriority] = React20.useState("normal");
  const [dueDate, setDueDate] = React20.useState("");
  const [waitingOn, setWaitingOn] = React20.useState("");
  const [loading, setLoading] = React20.useState(true);
  const [pendingDeleteId, setPendingDeleteId] = React20.useState(null);
  const [editingTodo, setEditingTodo] = React20.useState(null);
  const [editTitle, setEditTitle] = React20.useState("");
  const [editPriority, setEditPriority] = React20.useState("normal");
  const [editDueDate, setEditDueDate] = React20.useState("");
  const [editPlannedFor, setEditPlannedFor] = React20.useState("");
  const [editWaitingOn, setEditWaitingOn] = React20.useState("");
  const [busy, setBusy] = React20.useState(false);
  const [errorText, setErrorText] = React20.useState("");
  const loadTodos = React20.useCallback(async () => {
    setLoading(true);
    setErrorText("");
    try {
      const res = await store.apiFetch(`/todos?status=${encodeURIComponent(statusFilter)}`);
      if (res.ok) setItems(res.data.items);
      else setErrorText("\u52A0\u8F7D\u5F85\u529E\u5217\u8868\u5931\u8D25");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, store]);
  React20.useEffect(() => {
    void loadTodos();
  }, [loadTodos]);
  const submitCreate = async () => {
    if (!title.trim()) {
      setErrorText("\u8BF7\u8F93\u5165\u5F85\u529E\u6807\u9898");
      return;
    }
    setBusy(true);
    setErrorText("");
    try {
      const cleanWaiting = waitingOn.trim();
      const res = await store.apiFetch("/todos", {
        method: "POST",
        body: JSON.stringify({
          title: title.trim(),
          priority,
          ...dueDate.trim() ? { dueDate: dueDate.trim() } : {},
          ...cleanWaiting ? { lifecycleBucket: "waiting", waitingOn: cleanWaiting } : {}
        })
      });
      if (res.ok) {
        setTitle("");
        setDueDate("");
        setWaitingOn("");
        await loadTodos();
        store.announce("\u5DF2\u521B\u5EFA\u5F85\u529E");
      } else {
        setErrorText("\u521B\u5EFA\u5F85\u529E\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u65E5\u671F\u683C\u5F0F\uFF08YYYY-MM-DD\uFF09");
      }
    } finally {
      setBusy(false);
    }
  };
  const handleCreate = (event) => {
    event.preventDefault();
    void submitCreate();
  };
  const handleInputKeyDown = (event) => {
    if (event.key === "Enter" && (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) {
      event.preventDefault();
    }
  };
  const handleToggle = async (todo) => {
    setBusy(true);
    try {
      const res = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedVersion: todo.version,
          status: todo.status === "done" ? "open" : "done"
        })
      });
      if (res.ok) await loadTodos();
      else setErrorText("\u66F4\u65B0\u5F85\u529E\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5");
    } finally {
      setBusy(false);
    }
  };
  const handleToggleWaiting = async (todo) => {
    setBusy(true);
    try {
      const toWaiting = todo.lifecycleBucket !== "waiting";
      const res = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedVersion: todo.version,
          lifecycleBucket: toWaiting ? "waiting" : "active",
          waitingOn: toWaiting ? todo.waitingOn || "\u76F8\u5173\u540C\u4E8B" : ""
        })
      });
      if (res.ok) await loadTodos();
      else setErrorText("\u66F4\u65B0\u5F85\u529E\u72B6\u6001\u5931\u8D25");
    } finally {
      setBusy(false);
    }
  };
  const beginEdit = (todo) => {
    setEditingTodo(todo);
    setEditTitle(todo.title);
    setEditPriority(todo.priority);
    setEditDueDate(todo.dueDate ?? "");
    setEditPlannedFor(todo.plannedFor ?? "");
    setEditWaitingOn(todo.waitingOn ?? "");
    setErrorText("");
  };
  const handleSaveEdit = async (event) => {
    event.preventDefault();
    if (!editingTodo) return;
    if (!editTitle.trim()) {
      setErrorText("\u8BF7\u8F93\u5165\u5F85\u529E\u6807\u9898");
      return;
    }
    const isoDateRe = /^\d{4}-\d{2}-\d{2}$/u;
    if (editDueDate.trim() && !isoDateRe.test(editDueDate.trim())) {
      setErrorText("\u622A\u6B62\u65E5\u671F\u683C\u5F0F\u987B\u4E3A YYYY-MM-DD");
      return;
    }
    if (editPlannedFor.trim() && !isoDateRe.test(editPlannedFor.trim())) {
      setErrorText("\u8BA1\u5212\u65E5\u671F\u683C\u5F0F\u987B\u4E3A YYYY-MM-DD");
      return;
    }
    setBusy(true);
    setErrorText("");
    try {
      const res = await store.apiFetch(`/todos/${encodeURIComponent(editingTodo.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedVersion: editingTodo.version,
          title: editTitle.trim(),
          priority: editPriority,
          dueDate: editDueDate.trim() || null,
          plannedFor: editPlannedFor.trim() || null,
          waitingOn: editWaitingOn.trim()
        })
      });
      if (res.ok) {
        setEditingTodo(null);
        await loadTodos();
        store.announce("\u5DF2\u4FDD\u5B58\u5F85\u529E\u4FEE\u6539");
      } else {
        setErrorText(res.code === "STALE_REVISION" ? "\u5F85\u529E\u5DF2\u5728\u522B\u5904\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u91CD\u8BD5" : "\u4FDD\u5B58\u5F85\u529E\u4FEE\u6539\u5931\u8D25");
      }
    } finally {
      setBusy(false);
    }
  };
  const handleDelete = async (todo) => {
    setBusy(true);
    try {
      const res = await store.apiFetch(`/todos/${encodeURIComponent(todo.id)}`, { method: "DELETE" });
      if (res.ok) {
        setPendingDeleteId(null);
        await loadTodos();
        store.announce("\u5DF2\u5220\u9664\u5F85\u529E");
      } else {
        setErrorText("\u5220\u9664\u5F85\u529E\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      setBusy(false);
    }
  };
  return /* @__PURE__ */ jsx("div", { className: "fmail-wb-scroll", "data-testid": "fmail-todos-panel", children: /* @__PURE__ */ jsxs("div", { className: "fmail-wb-inner", children: [
    /* @__PURE__ */ jsxs("header", { className: "fmail-page-header", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-page-header-left", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-page-icon", "aria-hidden": "true", children: /* @__PURE__ */ jsx(IconCheckCircle, { size: 18 }) }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-page-title-group", children: [
          /* @__PURE__ */ jsx("h3", { className: "fmail-page-title", children: "\u90AE\u4EF6\u5F85\u529E" }),
          /* @__PURE__ */ jsx("p", { className: "fmail-page-subtitle", children: "\u96C6\u4E2D\u8DDF\u8FDB\u4ECE\u90AE\u4EF6\u8F6C\u5165\u7684\u5F85\u529E\u4E0E\u7B49\u5F85\u4ED6\u4EBA\u53CD\u9988\u4E8B\u9879" })
        ] })
      ] }),
      /* @__PURE__ */ jsx("div", { className: "fmail-page-header-actions", children: /* @__PURE__ */ jsx("div", { className: "fmail-workspace-tabs", role: "tablist", "aria-label": "\u5F85\u529E\u72B6\u6001\u7B5B\u9009", children: [
        ["open", "\u5F85\u529E\uFF08\u542B\u7B49\u5F85\uFF09"],
        ["waiting", "\u4EC5\u7B49\u5F85\u4E2D"],
        ["done", "\u5DF2\u5B8C\u6210"],
        ["all", "\u5168\u90E8"]
      ].map(([st, label]) => /* @__PURE__ */ jsx(
        "button",
        {
          type: "button",
          role: "tab",
          "aria-selected": statusFilter === st,
          className: "fmail-workspace-tab",
          "data-active": statusFilter === st ? "true" : "false",
          onClick: () => {
            setPendingDeleteId(null);
            setStatusFilter(st);
          },
          children: label
        },
        st
      )) }) })
    ] }),
    /* @__PURE__ */ jsxs("section", { className: "fmail-wb-card", children: [
      /* @__PURE__ */ jsxs("form", { className: "fmail-form-row-stretch", onSubmit: handleCreate, children: [
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input fmail-wb-grow",
            placeholder: "\u65B0\u589E\u5F85\u529E\u4E8B\u9879\u2026",
            "aria-label": "\u65B0\u589E\u5F85\u529E\u4E8B\u9879",
            value: title,
            onKeyDown: handleInputKeyDown,
            onChange: (e) => setTitle(e.target.value)
          }
        ),
        /* @__PURE__ */ jsxs(
          "select",
          {
            className: "fmail-wb-select",
            "aria-label": "\u4F18\u5148\u7EA7",
            value: priority,
            onChange: (e) => setPriority(e.target.value),
            children: [
              /* @__PURE__ */ jsx("option", { value: "high", children: "\u9AD8\u4F18" }),
              /* @__PURE__ */ jsx("option", { value: "normal", children: "\u666E\u901A" }),
              /* @__PURE__ */ jsx("option", { value: "low", children: "\u4F4E\u4F18" })
            ]
          }
        ),
        /* @__PURE__ */ jsx(
          "input",
          {
            type: "date",
            className: "fmail-wb-input",
            "aria-label": "\u622A\u6B62\u65E5\u671F",
            value: dueDate,
            onChange: (e) => setDueDate(e.target.value)
          }
        ),
        /* @__PURE__ */ jsx(
          "input",
          {
            className: "fmail-wb-input",
            placeholder: "\u7B49\u5F85\u5BF9\u8C61\uFF08\u53EF\u9009\uFF09",
            "aria-label": "\u7B49\u5F85\u5BF9\u8C61",
            value: waitingOn,
            onKeyDown: handleInputKeyDown,
            onChange: (e) => setWaitingOn(e.target.value)
          }
        ),
        /* @__PURE__ */ jsxs("button", { type: "submit", className: "fmail-btn", "data-variant": "accent", disabled: busy, children: [
          /* @__PURE__ */ jsx(IconPlus, { size: 13 }),
          /* @__PURE__ */ jsx("span", { children: "\u6DFB\u52A0" })
        ] })
      ] }),
      errorText ? /* @__PURE__ */ jsx("div", { className: "fmail-danger-note", role: "alert", children: errorText }) : null,
      loading && items.length === 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-loading", "aria-busy": "true", "aria-label": "\u6B63\u5728\u52A0\u8F7D\u5F85\u529E", children: [
        /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-md" }),
        /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-sm" })
      ] }) : items.length === 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-empty", children: [
        /* @__PURE__ */ jsx(IconCheckCircle, { size: 26, className: "fmail-empty-icon" }),
        /* @__PURE__ */ jsx("span", { children: "\u6682\u65E0\u7B26\u5408\u6761\u4EF6\u7684\u5F85\u529E\u4E8B\u9879" })
      ] }) : /* @__PURE__ */ jsx("ul", { className: "fmail-wb-list", role: "list", children: items.map((todo) => /* @__PURE__ */ jsx("li", { className: "fmail-wb-item", children: editingTodo?.id === todo.id ? /* @__PURE__ */ jsxs("form", { className: "fmail-wb-form fmail-wb-edit-form", onSubmit: (e) => void handleSaveEdit(e), children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-form-row-stretch", children: [
          /* @__PURE__ */ jsx(
            "input",
            {
              className: "fmail-wb-input fmail-wb-grow",
              "aria-label": "\u7F16\u8F91\u5F85\u529E\u6807\u9898",
              value: editTitle,
              onKeyDown: handleInputKeyDown,
              onChange: (e) => setEditTitle(e.target.value)
            }
          ),
          /* @__PURE__ */ jsxs(
            "select",
            {
              className: "fmail-wb-select",
              "aria-label": "\u7F16\u8F91\u5F85\u529E\u4F18\u5148\u7EA7",
              value: editPriority,
              onChange: (e) => setEditPriority(e.target.value),
              children: [
                /* @__PURE__ */ jsx("option", { value: "high", children: "\u9AD8\u4F18" }),
                /* @__PURE__ */ jsx("option", { value: "normal", children: "\u666E\u901A" }),
                /* @__PURE__ */ jsx("option", { value: "low", children: "\u4F4E\u4F18" })
              ]
            }
          )
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-form-row-stretch", children: [
          /* @__PURE__ */ jsx(
            "input",
            {
              type: "date",
              className: "fmail-wb-input",
              "aria-label": "\u7F16\u8F91\u622A\u6B62\u65E5\u671F",
              value: editDueDate,
              onChange: (e) => setEditDueDate(e.target.value)
            }
          ),
          /* @__PURE__ */ jsx(
            "input",
            {
              type: "date",
              className: "fmail-wb-input",
              "aria-label": "\u7F16\u8F91\u8BA1\u5212\u65E5\u671F",
              value: editPlannedFor,
              onChange: (e) => setEditPlannedFor(e.target.value)
            }
          ),
          /* @__PURE__ */ jsx(
            "input",
            {
              className: "fmail-wb-input fmail-wb-grow",
              "aria-label": "\u7F16\u8F91\u7B49\u5F85\u5BF9\u8C61",
              placeholder: "\u7B49\u5F85\u5BF9\u8C61\uFF08\u53EF\u9009\uFF09",
              value: editWaitingOn,
              onKeyDown: handleInputKeyDown,
              onChange: (e) => setEditWaitingOn(e.target.value)
            }
          )
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
          /* @__PURE__ */ jsx("button", { type: "submit", className: "fmail-btn fmail-btn-compact", "data-variant": "accent", disabled: busy, children: "\u4FDD\u5B58" }),
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => setEditingTodo(null), children: "\u53D6\u6D88" })
        ] })
      ] }) : /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
          /* @__PURE__ */ jsxs("span", { className: "fmail-wb-item-title", children: [
            todo.title,
            " ",
            todo.lifecycleBucket === "waiting" ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", "data-tone": "warn", children: "\u7B49\u5F85\u4E2D" }) : null
          ] }),
          /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: [
            todo.priority === "high" ? "\u9AD8\u4F18" : todo.priority === "low" ? "\u4F4E\u4F18" : "\u666E\u901A",
            todo.dueDate ? `\u622A\u6B62 ${todo.dueDate}` : "",
            todo.plannedFor ? `\u8BA1\u5212 ${todo.plannedFor}` : "",
            todo.waitingOn ? `\u7B49\u5F85\uFF1A${todo.waitingOn}` : "",
            todo.messageSubject ? `\u5173\u8054\uFF1A${todo.messageSubject}` : ""
          ].filter(Boolean).join(" \xB7 ") })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
          todo.messageId && todo.messageFolderId && onOpenMessage ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => onOpenMessage(todo.messageFolderId, todo.messageId), children: "\u67E5\u770B\u539F\u90AE\u4EF6" }) : null,
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => beginEdit(todo), children: "\u7F16\u8F91" }),
          todo.status === "open" ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => void handleToggleWaiting(todo), children: todo.lifecycleBucket === "waiting" ? "\u8F6C\u5904\u7406\u4E2D" : "\u6807\u7B49\u5F85" }) : null,
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => void handleToggle(todo), children: todo.status === "done" ? "\u6062\u590D" : "\u5B8C\u6210" }),
          pendingDeleteId === todo.id ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                "data-variant": "danger",
                disabled: busy,
                onClick: () => void handleDelete(todo),
                children: "\u786E\u8BA4\u5220\u9664"
              }
            ),
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                onClick: () => setPendingDeleteId(null),
                children: "\u53D6\u6D88"
              }
            )
          ] }) : /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: busy, onClick: () => setPendingDeleteId(todo.id), children: "\u5220\u9664" })
        ] })
      ] }) }, todo.id)) })
    ] })
  ] }) });
}

// src/ui/use-authorizing-polling.ts
var React21 = __toESM(require("react"), 1);
function useAuthorizingPolling(authState, store) {
  React21.useEffect(() => {
    if (authState !== "authorizing") return void 0;
    const deadline = Date.now() + 3e5;
    let timer = 0;
    const onVis = () => {
      if (!document.hidden) void store.refreshBootstrap();
    };
    const tick = () => {
      if (Date.now() > deadline) {
        window.clearInterval(timer);
        document.removeEventListener("visibilitychange", onVis);
        return;
      }
      if (document.hidden) return;
      void store.refreshBootstrap();
    };
    timer = window.setInterval(tick, 1e3);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [authState, store]);
}

// src/ui/App.tsx
var SERVER_ACTIVE_JOB_STATES = /* @__PURE__ */ new Set([
  "pending_undo",
  "ready",
  "sending",
  "sent_unknown"
]);
var NON_TERMINAL_JOB_STATES = /* @__PURE__ */ new Set([
  "pending_undo",
  "ready",
  "sending"
]);
function isServerActiveJob(job) {
  return SERVER_ACTIVE_JOB_STATES.has(job.state);
}
var SHORTCUT_ITEMS = [
  { keys: "j / \u2193", desc: "\u4E0B\u4E00\u5C01\u90AE\u4EF6" },
  { keys: "k / \u2191", desc: "\u4E0A\u4E00\u5C01\u90AE\u4EF6" },
  { keys: "/", desc: "\u6536\u53D1\u7BB1\u805A\u7126\u641C\u7D22\u6846\uFF0C\u5176\u4ED6\u9875\u6253\u5F00\u5168\u5C40\u68C0\u7D22" },
  { keys: "\u21E7\u2318F / Ctrl+Shift+F", desc: "\u6253\u5F00\u5168\u5C40\u68C0\u7D22\uFF08\u90AE\u4EF6 \xB7 \u5F85\u529E \xB7 \u77E5\u8BC6\uFF09" },
  { keys: "u", desc: "\u5207\u6362\u5F53\u524D\u90AE\u4EF6\u5DF2\u8BFB / \u672A\u8BFB" },
  { keys: "c", desc: "\u5199\u65B0\u90AE\u4EF6" },
  { keys: "r / a / f", desc: "\u56DE\u590D / \u5168\u90E8\u56DE\u590D / \u8F6C\u53D1" },
  { keys: "\u2318Enter / Ctrl+Enter", desc: "\u5199\u4FE1\u533A\u5185\u4EC5\u4FDD\u5B58\u8349\u7A3F\uFF08\u4E0D\u53D1\u9001\uFF09" },
  { keys: "\u2318S / Ctrl+S", desc: "\u624B\u52A8\u4FDD\u5B58\u8349\u7A3F" },
  { keys: "Esc", desc: "\u4F9D\u6B21\u5173\u95ED\u5F39\u7A97 / \u9000\u51FA\u5168\u5C4F / \u6536\u8D77\u5199\u4FE1" },
  { keys: "?", desc: "\u6253\u5F00\u6216\u5173\u95ED\u5FEB\u6377\u952E\u8BF4\u660E" }
];
function computeInboxUnreadCount(folders) {
  let known = 0;
  let total = 0;
  for (const folder of folders) {
    if (folder.role !== "inbox") continue;
    if (typeof folder.unreadCount === "number" && Number.isFinite(folder.unreadCount)) {
      known += 1;
      total += Math.max(0, Math.trunc(folder.unreadCount));
    }
  }
  return known > 0 ? total : null;
}
function formatUpdatedClock(ms) {
  return new Date(ms).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}
function readSavedTab(accountId) {
  if (!accountId) return null;
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(`fmail_active_tab:${accountId}`);
    if (raw === "mail" || raw === "today" || raw === "todos" || raw === "knowledge") return raw;
    return null;
  } catch {
    return null;
  }
}
function saveActiveTab(accountId, tab) {
  if (!accountId) return;
  try {
    if (typeof sessionStorage === "undefined") return;
    sessionStorage.setItem(`fmail_active_tab:${accountId}`, tab);
  } catch {
  }
}
function InlineToast({ message }) {
  const toastRef = React22.useRef(null);
  const lastMessageRef = React22.useRef("");
  if (message) lastMessageRef.current = message;
  const presence = useAnimatedPresence(Boolean(message), { exitMs: 100, elementRef: toastRef });
  const display = message || lastMessageRef.current;
  if (!presence.mounted || !display) return null;
  return /* @__PURE__ */ jsx("div", { ref: toastRef, className: "fmail-toast", "data-motion": presence.phase, role: "status", "aria-live": "polite", children: display });
}
function HandoffConfirmDialog({
  open,
  hitCodes,
  findings,
  busy,
  onCancel,
  onConfirm
}) {
  const backdropRef = React22.useRef(null);
  const dialogRef = React22.useRef(null);
  const cancelRef = React22.useRef(null);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });
  useModalFocus(open, dialogRef, cancelRef, () => {
    if (!busy) onCancel();
  });
  if (!presence.mounted) return null;
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: backdropRef,
      className: "fmail-modal-backdrop",
      "data-motion": presence.phase,
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "\u654F\u611F\u5185\u5BB9\u4EA4\u63A5\u786E\u8BA4",
      onClick: (event) => {
        if (!busy && event.target === event.currentTarget) onCancel();
      },
      children: /* @__PURE__ */ jsxs("div", { className: "fmail-modal", "data-motion": presence.phase, ref: dialogRef, tabIndex: -1, children: [
        /* @__PURE__ */ jsx("div", { className: "fmail-modal-head", children: /* @__PURE__ */ jsx("h3", { className: "fmail-title", children: "\u654F\u611F\u5185\u5BB9\u4EA4\u63A5\u786E\u8BA4" }) }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-modal-body", children: [
          /* @__PURE__ */ jsx("p", { className: "fmail-auth-copy", children: "\u8BE5\u90AE\u4EF6\u547D\u4E2D\u5185\u5BB9\u5B89\u5168\u786E\u8BA4\u89C4\u5219\u3002\u786E\u8BA4\u540E\u4EC5\u5C06\u8131\u654F\u7EAF\u6587\u672C\u586B\u5165\u4E3B\u5BF9\u8BDD\u8F93\u5165\u6846\uFF0C\u4E0D\u4F1A\u81EA\u52A8\u53D1\u9001\u3002" }),
          hitCodes.length > 0 || findings.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-banner fmail-confirm-challenge", children: [
            hitCodes.length > 0 ? /* @__PURE__ */ jsxs("span", { children: [
              "\u547D\u4E2D\u89C4\u5219\uFF1A",
              hitCodes.map(formatDlpRuleLabel).join("\u3001")
            ] }) : null,
            findings.length > 0 ? /* @__PURE__ */ jsxs("span", { children: [
              "\u547D\u4E2D\u6458\u8981\uFF1A",
              findings.slice(0, 4).map((f) => String(f.ruleId ? formatDlpRuleLabel(String(f.ruleId)) : f.label ?? f.code ?? "\u654F\u611F\u9879")).join("\u3001")
            ] }) : null
          ] }) : null
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-modal-foot", children: [
          /* @__PURE__ */ jsx(
            "button",
            {
              ref: cancelRef,
              type: "button",
              className: "fmail-btn",
              "data-variant": "primary",
              disabled: busy,
              onClick: onCancel,
              children: "\u53D6\u6D88"
            }
          ),
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-btn",
              "data-variant": "danger",
              disabled: busy,
              onClick: onConfirm,
              children: busy ? "\u5904\u7406\u4E2D\u2026" : "\u786E\u8BA4\u586B\u5165\u8349\u7A3F"
            }
          )
        ] })
      ] })
    }
  );
}
function ShortcutsDialog({ open, onClose }) {
  const backdropRef = React22.useRef(null);
  const dialogRef = React22.useRef(null);
  const closeRef = React22.useRef(null);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });
  useModalFocus(open, dialogRef, closeRef, onClose);
  if (!presence.mounted) return null;
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: backdropRef,
      className: "fmail-modal-backdrop",
      "data-motion": presence.phase,
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "\u5FEB\u6377\u952E\u8BF4\u660E",
      onClick: (event) => {
        if (event.target === event.currentTarget) onClose();
      },
      children: /* @__PURE__ */ jsxs("div", { className: "fmail-modal fmail-shortcuts-modal", "data-motion": presence.phase, ref: dialogRef, tabIndex: -1, children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-modal-head", children: [
          /* @__PURE__ */ jsxs("h3", { className: "fmail-title fmail-title-brand", children: [
            /* @__PURE__ */ jsx(IconKeyboard, { size: 16 }),
            /* @__PURE__ */ jsx("span", { children: "\u5FEB\u6377\u952E" })
          ] }),
          /* @__PURE__ */ jsx("button", { ref: closeRef, type: "button", className: "fmail-btn", onClick: onClose, children: "\u5173\u95ED" })
        ] }),
        /* @__PURE__ */ jsx("div", { className: "fmail-modal-body", children: /* @__PURE__ */ jsx("dl", { className: "fmail-shortcuts-list", children: SHORTCUT_ITEMS.map((item) => /* @__PURE__ */ jsxs("div", { className: "fmail-shortcuts-row", children: [
          /* @__PURE__ */ jsx("dt", { children: /* @__PURE__ */ jsx("kbd", { className: "fmail-kbd", children: item.keys }) }),
          /* @__PURE__ */ jsx("dd", { children: item.desc })
        ] }, item.keys)) }) })
      ] })
    }
  );
}
function App({ store, panelActive = true, onOpenSettings }) {
  const [snap, setSnap] = React22.useState(() => store.getSnapshot());
  const [folders, setFolders] = React22.useState([]);
  const [activeFolderId, setActiveFolderId] = React22.useState("");
  const [messages, setMessages] = React22.useState([]);
  const [nextCursor, setNextCursor] = React22.useState(null);
  const [loadingMore, setLoadingMore] = React22.useState(false);
  const [selectedId, setSelectedId] = React22.useState(null);
  const [detail, setDetail] = React22.useState(null);
  const [loadingList, setLoadingList] = React22.useState(false);
  const [loadingDetail, setLoadingDetail] = React22.useState(false);
  const [syncing, setSyncing] = React22.useState(false);
  const [togglingRead, setTogglingRead] = React22.useState(false);
  const [searchInput, setSearchInput] = React22.useState("");
  const [debouncedQuery, setDebouncedQuery] = React22.useState("");
  const [unreadOnly, setUnreadOnly] = React22.useState(false);
  const [hasAttachmentOnly, setHasAttachmentOnly] = React22.useState(false);
  const [lastSyncedLabel, setLastSyncedLabel] = React22.useState("");
  const [mobileView, setMobileView] = React22.useState("list");
  const [composeDraft, setComposeDraft] = React22.useState(null);
  const [jobs, setJobs] = React22.useState([]);
  const [draftsOpen, setDraftsOpen] = React22.useState(false);
  const [shortcutsOpen, setShortcutsOpen] = React22.useState(false);
  const [drafts, setDrafts] = React22.useState([]);
  const [loadingDrafts, setLoadingDrafts] = React22.useState(false);
  const [draftsError, setDraftsError] = React22.useState("");
  const [discardingDraftId, setDiscardingDraftId] = React22.useState(null);
  const [legacyBannerDismissed, setLegacyBannerDismissed] = React22.useState(false);
  const [activeTab, setActiveTabState] = React22.useState("mail");
  const [todaySubTab, setTodaySubTab] = React22.useState("today");
  const [todaySubTabNonce, setTodaySubTabNonce] = React22.useState(0);
  const [knowledgeInitialSubTab, setKnowledgeInitialSubTab] = React22.useState(void 0);
  const restoredAccountRef = React22.useRef(null);
  const accountIdForPrefs = snap.bootstrap?.account?.accountId ?? "";
  const setActiveTab = React22.useCallback((next, persist = true) => {
    setActiveTabState(next);
    if (persist && accountIdForPrefs) saveActiveTab(accountIdForPrefs, next);
  }, [accountIdForPrefs]);
  React22.useEffect(() => {
    if (!accountIdForPrefs || restoredAccountRef.current === accountIdForPrefs) return;
    restoredAccountRef.current = accountIdForPrefs;
    const saved = readSavedTab(accountIdForPrefs);
    if (saved) setActiveTabState(saved);
  }, [accountIdForPrefs]);
  const [composeReturnContext, setComposeReturnContext] = React22.useState(null);
  const [highlightedCommitmentId, setHighlightedCommitmentId] = React22.useState(null);
  const [syncVersion, setSyncVersion] = React22.useState(0);
  const [matchedTotal, setMatchedTotal] = React22.useState(null);
  const [filterMenuOpen, setFilterMenuOpen] = React22.useState(false);
  const [globalSearchInitialQuery, setGlobalSearchInitialQuery] = React22.useState("");
  const [briefingOpen, setBriefingOpen] = React22.useState(false);
  const [globalSearchOpen, setGlobalSearchOpen] = React22.useState(false);
  const [lightboxState, setLightboxState] = React22.useState(null);
  const [recallOpen, setRecallOpen] = React22.useState(false);
  const [priorityFilter, setPriorityFilter] = React22.useState("");
  const [triageFilter, setTriageFilter] = React22.useState("");
  const [selectedBatchIds, setSelectedBatchIds] = React22.useState([]);
  const [batchBusy, setBatchBusy] = React22.useState(false);
  const [triageBusy, setTriageBusy] = React22.useState(false);
  const [undoState, setUndoState] = React22.useState(null);
  const [resolvingDraftId, setResolvingDraftId] = React22.useState(null);
  const resolvingDraftRef = React22.useRef(null);
  const [threadItems, setThreadItems] = React22.useState([]);
  const [handoffBusy, setHandoffBusy] = React22.useState(false);
  const [handoffConfirmState, setHandoffConfirmState] = React22.useState(null);
  const [briefingInsight, setBriefingInsight] = React22.useState(null);
  const [entityShelf, setEntityShelf] = React22.useState({
    entities: [],
    truncated: false,
    senderDomain: null,
    peers: { dop: false, gitee: false }
  });
  const undoTimerRef = React22.useRef(null);
  const headingRef = React22.useRef(null);
  const loginButtonRef = React22.useRef(null);
  const lastHandoffConfirmRef = React22.useRef(null);
  if (handoffConfirmState) lastHandoffConfirmRef.current = handoffConfirmState;
  const searchInputRef = React22.useRef(null);
  const filterPopoverRef = React22.useRef(null);
  const filterTriggerRef = React22.useRef(null);
  const filterMenuRef = React22.useRef(null);
  const { style: filterPopoverStyle, placement: filterPopoverPlacement } = useFixedPopoverStyle(
    filterMenuOpen,
    filterTriggerRef,
    {
      align: "right",
      minWidth: 248,
      maxWidth: 280,
      maxHeight: 360,
      zIndex: 100,
      gap: 6,
      popoverRef: filterMenuRef
    }
  );
  const loadingMoreRef = React22.useRef(false);
  const messagesRef = React22.useRef(messages);
  messagesRef.current = messages;
  const prevAuthState = React22.useRef(null);
  const composeDraftRef = React22.useRef(null);
  const filterMountedRef = React22.useRef(false);
  React22.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  React22.useEffect(() => {
    void store.refreshBootstrap();
  }, [store]);
  React22.useEffect(() => {
    if (activeTab !== "today" && highlightedCommitmentId !== null) {
      setHighlightedCommitmentId(null);
    }
  }, [activeTab, highlightedCommitmentId]);
  React22.useEffect(() => {
    if (!highlightedCommitmentId) return void 0;
    const timer = window.setTimeout(() => setHighlightedCommitmentId(null), 6e3);
    return () => window.clearTimeout(timer);
  }, [highlightedCommitmentId]);
  React22.useEffect(() => {
    if (!snap.statusMessage) return void 0;
    const timer = window.setTimeout(() => store.announce(""), 3500);
    return () => window.clearTimeout(timer);
  }, [snap.statusMessage, store]);
  composeDraftRef.current = composeDraft;
  const auth = snap.bootstrap?.auth ?? null;
  const isConnected = !snap.iamDenied && auth?.state === "connected";
  const isExpired = !snap.iamDenied && auth?.state === "needs-login" && auth.reason === "session-expired";
  const supportsReadState = snap.bootstrap?.capabilities?.supportsReadState === true;
  const supportsAttachmentDownload = snap.bootstrap?.capabilities?.supportsAttachmentDownload === true;
  const supportsRecall = snap.bootstrap?.capabilities?.supportsRecall === true;
  const trustedImageSenders = React22.useMemo(
    () => Array.isArray(snap.bootstrap?.settings?.trustedImageSenders) ? snap.bootstrap.settings.trustedImageSenders : [],
    [snap.bootstrap?.settings?.trustedImageSenders]
  );
  const activeDraftCount = Number(snap.bootstrap?.activeDraftCount ?? 0);
  const hasFacetFilter = unreadOnly || hasAttachmentOnly || Boolean(priorityFilter) || Boolean(triageFilter);
  const hasActiveFilter = debouncedQuery.trim() !== "" || hasFacetFilter;
  const activeFolder = folders.find((f) => f.id === activeFolderId) ?? null;
  const isSentFolder = activeFolder?.role === "sent";
  const secondaryFilterCount = isSentFolder ? priorityFilter ? 1 : 0 : (hasAttachmentOnly ? 1 : 0) + (priorityFilter && priorityFilter !== "P0,P1" ? 1 : 0) + (triageFilter && triageFilter !== "open" ? 1 : 0);
  const displayFolderTotal = hasActiveFilter ? matchedTotal ?? messages.length : typeof activeFolder?.totalCount === "number" && Number.isFinite(activeFolder.totalCount) ? Math.max(activeFolder.totalCount, messages.length) : matchedTotal ?? messages.length;
  const displayCountLabel = hasActiveFilter ? `\u5339\u914D ${displayFolderTotal} \u5C01` : `\u5171 ${displayFolderTotal} \u5C01`;
  const hasMoreMessages = Boolean(nextCursor) || !hasActiveFilter && Boolean(activeFolder?.syncCursor) && (activeFolder?.totalCount == null || messages.length < activeFolder.totalCount);
  const selectedIndex = selectedId ? messages.findIndex((m) => m.id === selectedId) : -1;
  const hasPrevMessage = selectedIndex > 0;
  const hasNextMessage = selectedIndex >= 0 && selectedIndex < messages.length - 1;
  useAuthorizingPolling(auth?.state, store);
  const sessionJobIdsRef = React22.useRef(/* @__PURE__ */ new Set());
  const jobsRef = React22.useRef(jobs);
  jobsRef.current = jobs;
  React22.useEffect(() => {
    if (!isConnected) {
      detailReqIdRef.current += 1;
      listReqIdRef.current += 1;
      sessionJobIdsRef.current.clear();
      setSelectedId(null);
      setDetail(null);
      setMessages([]);
      setMatchedTotal(null);
      setNextCursor(null);
      setFolders([]);
      setJobs([]);
      setSelectedBatchIds([]);
      setThreadItems([]);
      setUndoState(null);
      setHandoffConfirmState(null);
      clearRecentGlobalSearches();
    }
    if (snap.iamDenied) {
      setComposeDraft(null);
      clearRecentGlobalSearches();
    }
  }, [isConnected, snap.iamDenied]);
  React22.useEffect(() => {
    const nextState = auth?.state ?? null;
    if (prevAuthState.current === "authorizing" && nextState === "connected") {
      store.announce("\u4F01\u4E1A\u90AE\u7BB1\u5DF2\u8FDE\u63A5");
      if (!composeDraftRef.current) headingRef.current?.focus();
    } else if (prevAuthState.current === "authorizing" && nextState === "needs-login" && auth?.reason === "cancelled") {
      store.announce("\u5DF2\u53D6\u6D88\u767B\u5F55");
      if (!composeDraftRef.current) loginButtonRef.current?.focus();
    }
    prevAuthState.current = nextState;
  }, [auth?.reason, auth?.state, store]);
  const activeFolderIdRef = React22.useRef(activeFolderId);
  activeFolderIdRef.current = activeFolderId;
  const foldersRef = React22.useRef(folders);
  foldersRef.current = folders;
  const nextCursorRef = React22.useRef(null);
  const listReqIdRef = React22.useRef(0);
  const detailReqIdRef = React22.useRef(0);
  const creatingDraftRef = React22.useRef(false);
  const syncingRef = React22.useRef(false);
  const autoSyncRef = React22.useRef(false);
  const draftsSeqRef = React22.useRef(0);
  React22.useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === "") {
      setDebouncedQuery("");
      return void 0;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), 200);
    return () => window.clearTimeout(timer);
  }, [searchInput]);
  const queryRef = React22.useRef(debouncedQuery);
  queryRef.current = debouncedQuery;
  const unreadOnlyRef = React22.useRef(unreadOnly);
  unreadOnlyRef.current = unreadOnly;
  const hasAttachmentOnlyRef = React22.useRef(hasAttachmentOnly);
  hasAttachmentOnlyRef.current = hasAttachmentOnly;
  const priorityFilterRef = React22.useRef(priorityFilter);
  priorityFilterRef.current = priorityFilter;
  const triageFilterRef = React22.useRef(triageFilter);
  triageFilterRef.current = triageFilter;
  const loadFolderMessages = React22.useCallback(async (folderId, cursor = null, append = false, limit = 50) => {
    const reqId = append ? listReqIdRef.current : ++listReqIdRef.current;
    if (!append) setLoadingList(true);
    try {
      const params = new URLSearchParams({ limit: String(limit) });
      if (folderId) params.set("folder", folderId);
      if (cursor) params.set("cursor", cursor);
      const q = queryRef.current.trim();
      if (q) params.set("q", q);
      const activeTargetFolder = foldersRef.current.find((f) => f.id === folderId);
      const isSentTarget = activeTargetFolder?.role === "sent";
      const isArchiveOrSpam = activeTargetFolder?.role === "archive" || activeTargetFolder?.role === "spam";
      if (!isSentTarget && unreadOnlyRef.current) params.set("unreadOnly", "1");
      if (hasAttachmentOnlyRef.current) params.set("hasAttachment", "1");
      if (priorityFilterRef.current) params.set("priority", priorityFilterRef.current);
      if (!isSentTarget && triageFilterRef.current) params.set("triageState", triageFilterRef.current);
      else if (!isSentTarget && !isArchiveOrSpam) params.set("excludeArchived", "1");
      const res = await store.apiFetch(
        `/messages?${params.toString()}`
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
          setMatchedTotal(typeof res.data.totalCount === "number" && Number.isFinite(res.data.totalCount) ? res.data.totalCount : page.length);
        } else if (typeof res.data.totalCount === "number" && Number.isFinite(res.data.totalCount)) {
          setMatchedTotal(res.data.totalCount);
        }
        const next = res.data.nextCursor ?? null;
        nextCursorRef.current = next;
        setNextCursor(next);
        return { ok: true, count: page.length, nextCursor: next };
      }
      store.announce(append ? "\u52A0\u8F7D\u66F4\u591A\u90AE\u4EF6\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5" : "\u90AE\u4EF6\u5217\u8868\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      return { ok: false, count: 0, nextCursor: null };
    } finally {
      if (reqId === listReqIdRef.current && !append) {
        setLoadingList(false);
      }
    }
  }, [store]);
  React22.useEffect(() => {
    if (!filterMountedRef.current) {
      filterMountedRef.current = true;
      return;
    }
    if (!isConnected) return;
    nextCursorRef.current = null;
    setNextCursor(null);
    void loadFolderMessages(activeFolderIdRef.current);
  }, [debouncedQuery, hasAttachmentOnly, isConnected, loadFolderMessages, priorityFilter, triageFilter, unreadOnly]);
  const mergeActiveJobsFromServer = React22.useCallback((serverItems, { resolvedJobId } = {}) => {
    const filteredServer = serverItems.filter((j) => isServerActiveJob(j) && j.id !== resolvedJobId);
    for (const item of filteredServer) {
      if (NON_TERMINAL_JOB_STATES.has(item.state)) {
        sessionJobIdsRef.current.add(item.id);
      }
    }
    const serverIds = new Set(filteredServer.map((j) => j.id));
    const vanishedNonTerminalIds = jobsRef.current.filter((job) => !serverIds.has(job.id) && job.id !== resolvedJobId && sessionJobIdsRef.current.has(job.id) && NON_TERMINAL_JOB_STATES.has(job.state)).map((job) => job.id);
    setJobs((prev) => {
      const keptSession = prev.filter((job) => !serverIds.has(job.id) && job.id !== resolvedJobId && sessionJobIdsRef.current.has(job.id));
      return [...filteredServer, ...keptSession];
    });
    for (const jobId of vanishedNonTerminalIds) {
      void store.apiFetch(`/send-jobs/${encodeURIComponent(jobId)}`).then((detailRes) => {
        if (!detailRes.ok) return;
        const settled = detailRes.data;
        if (!sessionJobIdsRef.current.has(jobId)) return;
        setJobs((prev) => prev.map((j) => j.id === jobId ? { ...j, ...settled } : j));
      }).catch(() => {
      });
    }
  }, [store]);
  const refreshActiveJobs = React22.useCallback(async ({ resolvedJobId } = {}) => {
    const jRes = await store.apiFetch("/send-jobs?activeOnly=1&limit=5");
    if (jRes.ok) {
      mergeActiveJobsFromServer(jRes.data.items, { resolvedJobId });
      return true;
    }
    return false;
  }, [mergeActiveJobsFromServer, store]);
  const loadMailbox = React22.useCallback(async () => {
    const [fRes, jRes] = await Promise.all([
      store.apiFetch("/folders"),
      store.apiFetch("/send-jobs?activeOnly=1&limit=5")
    ]);
    if (fRes.ok) {
      foldersRef.current = fRes.data.folders;
      setFolders(fRes.data.folders);
      const nextUnread = fRes.data.inboxUnreadCount !== void 0 ? fRes.data.inboxUnreadCount : computeInboxUnreadCount(fRes.data.folders);
      store.setUnreadCount?.(nextUnread);
      const currentFolderId = activeFolderIdRef.current;
      const preferred = fRes.data.folders.find((f) => f.id === currentFolderId) ?? fRes.data.folders.find((f) => f.role === "inbox") ?? fRes.data.folders[0];
      const nextId = preferred?.id ?? "";
      activeFolderIdRef.current = nextId;
      setActiveFolderId(nextId);
      await loadFolderMessages(nextId);
      if (jRes.ok) mergeActiveJobsFromServer(jRes.data.items);
      return fRes.data.folders.length;
    }
    store.announce("\u6587\u4EF6\u5939\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
    return null;
  }, [loadFolderMessages, mergeActiveJobsFromServer, store]);
  React22.useEffect(() => {
    if (!isConnected) {
      autoSyncRef.current = false;
      return void 0;
    }
    let cancelled = false;
    void (async () => {
      const folderCount = await loadMailbox();
      if (cancelled || folderCount !== 0 || autoSyncRef.current) return;
      autoSyncRef.current = true;
      const syncRes = await store.apiFetch("/sync", { method: "POST", body: JSON.stringify({}) });
      if (cancelled) return;
      if (!syncRes.ok) {
        store.announce("\u9996\u6B21\u540C\u6B65\u5931\u8D25\uFF0C\u8BF7\u70B9\u51FB\u201C\u5237\u65B0\u540C\u6B65\u201D\u91CD\u8BD5");
        return;
      }
      await loadMailbox();
      if (!cancelled) {
        setLastSyncedLabel(formatUpdatedClock(Date.now()));
        setSyncVersion((v) => v + 1);
        store.announce("\u90AE\u7BB1\u540C\u6B65\u5B8C\u6210");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isConnected, loadMailbox, store]);
  const toggleReadState = React22.useCallback(async (id, nextIsRead, silent = false) => {
    if (!supportsReadState || !isConnected) return;
    if (!silent) setTogglingRead(true);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(id)}/read-state`, {
        method: "POST",
        body: JSON.stringify({ isRead: nextIsRead })
      });
      if (res.ok) {
        setMessages((prev) => prev.map((m) => m.id === id ? { ...m, isRead: res.data.isRead } : m));
        setDetail((prev) => prev && prev.id === id ? { ...prev, isRead: res.data.isRead } : prev);
        setFolders((prev) => prev.map((f) => f.id === res.data.folderId && res.data.folderUnreadCount !== null ? { ...f, unreadCount: res.data.folderUnreadCount } : f));
        store.setUnreadCount?.(res.data.inboxUnreadCount);
        if (!silent) store.announce(nextIsRead ? "\u5DF2\u6807\u4E3A\u5DF2\u8BFB" : "\u5DF2\u6807\u4E3A\u672A\u8BFB");
      } else if (!silent) {
        store.announce("\u66F4\u65B0\u5DF2\u8BFB\u72B6\u6001\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      if (!silent) setTogglingRead(false);
    }
  }, [isConnected, store, supportsReadState]);
  const openMessage = React22.useCallback(async (id) => {
    const reqId = ++detailReqIdRef.current;
    setSelectedId(id);
    setMobileView("reader");
    setLoadingDetail(true);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(id)}`);
      if (reqId !== detailReqIdRef.current) return;
      if (res.ok) {
        setDetail(res.data);
        setThreadItems([]);
        if (supportsReadState && !res.data.isRead && res.data.spamState !== "spam") {
          void toggleReadState(id, true, true);
        }
        if (res.data.threadId) {
          void store.apiFetch(`/messages/${encodeURIComponent(id)}/thread`).then((tRes) => {
            if (reqId === detailReqIdRef.current && tRes.ok) {
              setThreadItems(tRes.data.items ?? []);
            }
          }).catch(() => {
          });
        }
      } else {
        setDetail(null);
        store.announce(res.code === "NOT_FOUND" ? "\u90AE\u4EF6\u4E0D\u5B58\u5728\u6216\u5DF2\u4E0D\u53EF\u8BBF\u95EE" : "\u6253\u5F00\u90AE\u4EF6\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      if (reqId === detailReqIdRef.current) setLoadingDetail(false);
    }
  }, [store, supportsReadState, toggleReadState]);
  const clearFilters = React22.useCallback(() => {
    setSearchInput("");
    setDebouncedQuery("");
    setUnreadOnly(false);
    setHasAttachmentOnly(false);
    setPriorityFilter("");
    setTriageFilter("");
  }, []);
  const clearFacetFilters = React22.useCallback(() => {
    setUnreadOnly(false);
    setHasAttachmentOnly(false);
    setPriorityFilter("");
    setTriageFilter("");
  }, []);
  React22.useEffect(() => () => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, []);
  const handleToggleBatchId = React22.useCallback((id) => {
    setSelectedBatchIds((prev) => prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id].slice(0, 50));
  }, []);
  const handleBatchAction = React22.useCallback(async (action) => {
    if (selectedBatchIds.length === 0) return;
    setBatchBusy(true);
    try {
      const res = await store.apiFetch("/messages/batch", {
        method: "POST",
        body: JSON.stringify({ messageIds: selectedBatchIds, action })
      });
      if (res.ok) {
        const isReadMutation = action === "mark_read" || action === "mark_unread";
        if (isReadMutation) {
          const nextIsRead = action === "mark_read";
          const okIds = new Set(res.data.succeeded);
          setDetail((prev) => prev && okIds.has(prev.id) ? { ...prev, isRead: nextIsRead } : prev);
          const fRes = await store.apiFetch("/folders");
          if (fRes.ok) {
            foldersRef.current = fRes.data.folders;
            setFolders(fRes.data.folders);
            const nextUnread = fRes.data.inboxUnreadCount !== void 0 ? fRes.data.inboxUnreadCount : computeInboxUnreadCount(fRes.data.folders);
            store.setUnreadCount?.(nextUnread);
          }
        }
        setSelectedBatchIds([]);
        await loadFolderMessages(activeFolderIdRef.current);
        store.announce(`\u6279\u91CF\u5904\u7406\u5B8C\u6210\uFF1A\u6210\u529F ${res.data.succeeded.length} \u5C01`);
      } else {
        store.announce("\u6279\u91CF\u64CD\u4F5C\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      setBatchBusy(false);
    }
  }, [loadFolderMessages, selectedBatchIds, store]);
  const handleUpdateTriage = React22.useCallback(async (message, nextState) => {
    setTriageBusy(true);
    try {
      const body = nextState === "snoozed" ? { state: nextState, snoozeUntil: new Date(Date.now() + 36e5 * 4).toISOString() } : { state: nextState };
      const res = await store.apiFetch(`/messages/${encodeURIComponent(message.id)}/triage`, {
        method: "PATCH",
        body: JSON.stringify(body)
      });
      if (res.ok) {
        const currentFolder = foldersRef.current.find((f) => f.id === activeFolderIdRef.current);
        const effectiveState = res.data.triageState ?? nextState;
        const activeTriageFilter = triageFilterRef.current;
        const shouldRemoveFromCurrentList = activeTriageFilter ? effectiveState !== activeTriageFilter : effectiveState === "archived" && currentFolder?.role !== "archive" && currentFolder?.role !== "spam";
        setDetail((prev) => prev && prev.id === message.id ? { ...prev, triageState: effectiveState } : prev);
        setMessages((prev) => {
          if (!shouldRemoveFromCurrentList) {
            return prev.map((m) => m.id === message.id ? { ...m, triageState: effectiveState } : m);
          }
          const filtered = prev.filter((m) => m.id !== message.id);
          if (filtered.length < prev.length) {
            setMatchedTotal((mt) => mt !== null ? Math.max(filtered.length, mt - 1) : mt);
            if (nextCursorRef.current !== null && /^\d+$/u.test(nextCursorRef.current)) {
              const adjusted = String(Math.max(0, Number(nextCursorRef.current) - 1));
              nextCursorRef.current = adjusted;
              setNextCursor(adjusted);
            }
          }
          return filtered;
        });
        const label = effectiveState === "done" ? "\u5DF2\u6807\u4E3A\u5DF2\u5B8C\u6210" : effectiveState === "archived" ? "\u5DF2\u5F52\u6863" : effectiveState === "snoozed" ? "\u5DF2\u5EF6\u540E 4 \u5C0F\u65F6" : "\u5DF2\u6062\u590D\u5F85\u5904\u7406";
        setUndoState({ messageId: message.id, label, targetState: effectiveState, removedFromList: shouldRemoveFromCurrentList });
        store.announce?.(`${label}\uFF0815 \u79D2\u5185\u53EF\u64A4\u9500\uFF0C\u4E5F\u53EF\u968F\u65F6\u5728\u7B5B\u9009\u4E2D\u6062\u590D\uFF09`);
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        undoTimerRef.current = setTimeout(() => setUndoState(null), 15e3);
      } else {
        store.announce("\u66F4\u65B0\u72B6\u6001\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      setTriageBusy(false);
    }
  }, [store]);
  const handleUndoTriage = React22.useCallback(async (message) => {
    setTriageBusy(true);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(message.id)}/triage/undo`, {
        method: "POST",
        body: JSON.stringify({})
      });
      if (res.ok) {
        setDetail((prev) => prev && prev.id === message.id ? { ...prev, triageState: res.data.triageState } : prev);
        setMessages((prev) => prev.map((m) => m.id === message.id ? { ...m, triageState: res.data.triageState } : m));
        setUndoState(null);
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        store.announce("\u5DF2\u64A4\u9500\u72B6\u6001\u53D8\u66F4");
        const reloadLimit = Math.min(100, Math.max(50, messagesRef.current.length + 1));
        void loadFolderMessages(activeFolderIdRef.current, null, false, reloadLimit);
      } else {
        setUndoState(null);
        store.announce("\u64A4\u9500\u7A97\u53E3\u5DF2\u8FC7\u671F");
      }
    } finally {
      setTriageBusy(false);
    }
  }, [store]);
  const handleHandoffToChat = React22.useCallback(async (message, confirmDlp = false) => {
    setHandoffBusy(true);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(message.id)}/handoff-draft`, {
        method: "POST",
        body: JSON.stringify({ confirmDlp })
      });
      if (res.ok) {
        setHandoffConfirmState(null);
        const outcome = await store.handoffToChatDraft?.(res.data.prompt) ?? "unavailable";
        store.announce(
          outcome === "draft" ? "\u5DF2\u586B\u5165\u4E3B\u5BF9\u8BDD\u8F93\u5165\u6846\uFF0C\u786E\u8BA4\u540E\u53D1\u9001" : outcome === "clipboard" ? "\u5DF2\u590D\u5236\u5206\u6790\u63D0\u793A\u8BED\u5230\u526A\u8D34\u677F" : "\u8BF7\u624B\u52A8\u590D\u5236\u5185\u5BB9\u524D\u5F80\u4E3B\u5BF9\u8BDD"
        );
      } else if (res.code === "DLP_CONFIRM_REQUIRED") {
        const hitCodes = Array.isArray(res.details?.hitCodes) ? res.details.hitCodes.map(String) : [];
        const findings = Array.isArray(res.details?.confirmFindings) ? res.details.confirmFindings.filter((item) => Boolean(item && typeof item === "object")) : [];
        setHandoffConfirmState({ message, hitCodes, findings });
      } else if (res.code === "DLP_BLOCKED") {
        store.announce("\u90AE\u4EF6\u547D\u4E2D\u654F\u611F\u5B89\u5168\u963B\u65AD\u89C4\u5219\uFF0C\u65E0\u6CD5\u4EA4\u7ED9\u4E3B\u5BF9\u8BDD\u5206\u6790");
      } else {
        store.announce("\u5B89\u5168\u68C0\u67E5\u4E0D\u53EF\u7528\u6216\u4EA4\u63A5\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      setHandoffBusy(false);
    }
  }, [store]);
  const openMessageFromOtherView = React22.useCallback((folderId, messageId) => {
    setActiveTab("mail");
    setBriefingOpen(false);
    if (folderId && folderId !== activeFolderIdRef.current) {
      activeFolderIdRef.current = folderId;
      setActiveFolderId(folderId);
      void loadFolderMessages(folderId);
    }
    void openMessage(messageId);
  }, [loadFolderMessages, openMessage]);
  const handleSync = React22.useCallback(async (silent = false) => {
    if (syncingRef.current || !isConnected) return;
    syncingRef.current = true;
    if (!silent) setSyncing(true);
    try {
      const res = await store.apiFetch("/sync", { method: "POST", body: JSON.stringify({}) });
      if (res.ok) {
        await loadMailbox();
        setLastSyncedLabel(formatUpdatedClock(Date.now()));
        setSyncVersion((v) => v + 1);
        if (!silent) store.announce("\u540C\u6B65\u5B8C\u6210");
      } else if (!silent) {
        store.announce("\u540C\u6B65\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u7F51\u7EDC\u540E\u91CD\u8BD5");
      }
    } finally {
      syncingRef.current = false;
      if (!silent) setSyncing(false);
    }
  }, [isConnected, loadMailbox, store]);
  const syncIntervalSec = snap.bootstrap?.settings?.syncIntervalSec ?? 60;
  React22.useEffect(() => {
    if (!isConnected || !panelActive) return void 0;
    const clampedSec = Math.min(3600, Math.max(15, Number.isFinite(syncIntervalSec) ? syncIntervalSec : 60));
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      if (composeDraftRef.current || syncingRef.current) return;
      void handleSync(true);
    }, clampedSec * 1e3);
    return () => window.clearInterval(timer);
  }, [handleSync, isConnected, panelActive, syncIntervalSec]);
  const openDraftById = React22.useCallback(async (draftId) => {
    if (composeDraftRef.current) {
      store.announce("\u8BF7\u5148\u4FDD\u5B58\u6216\u6536\u8D77\u5F53\u524D\u8349\u7A3F");
      return false;
    }
    const res = await store.apiFetch(`/drafts/${encodeURIComponent(draftId)}`);
    if (!res.ok) {
      store.announce("\u8349\u7A3F\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      return false;
    }
    if (res.data.state !== "active") {
      store.announce("\u8BE5\u8349\u7A3F\u5DF2\u53D6\u6D88\u6216\u5DF2\u820D\u5F03\uFF0C\u65E0\u6CD5\u7EE7\u7EED\u7F16\u8F91");
      return false;
    }
    if (res.data.lockedByJobId) {
      store.announce("\u8BE5\u8349\u7A3F\u6B63\u5728\u53D1\u9001\u5904\u7406\u4E2D\uFF0C\u6682\u4E0D\u53EF\u7F16\u8F91");
      return false;
    }
    setComposeDraft(res.data);
    return true;
  }, [store]);
  const openDraftFor = React22.useCallback(async (kind, sourceMessageId) => {
    if (composeDraftRef.current) {
      store.announce("\u8BF7\u5148\u4FDD\u5B58\u6216\u6536\u8D77\u5F53\u524D\u8349\u7A3F");
      return;
    }
    if (kind === "new" && !sourceMessageId) {
      const sigText = (store.getSnapshot?.().bootstrap?.settings?.signatureText ?? "").trim();
      setComposeDraft({
        draftId: "",
        kind: "new",
        revision: 0,
        state: "active",
        from: store.getSnapshot?.().bootstrap?.auth?.email ?? "",
        to: [],
        cc: [],
        bcc: [],
        subject: "",
        text: sigText ? applySignatureToText("", sigText) : "",
        draftDigest: ""
      });
      return;
    }
    if (creatingDraftRef.current) return;
    creatingDraftRef.current = true;
    try {
      const createRes = await store.apiFetch("/drafts", {
        method: "POST",
        body: JSON.stringify({
          kind,
          ...sourceMessageId ? { sourceMessageId } : {},
          to: [],
          cc: [],
          bcc: [],
          subject: "",
          text: ""
        })
      });
      if (!createRes.ok) {
        store.announce("\u521B\u5EFA\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
        return;
      }
      const getRes = await store.apiFetch(`/drafts/${encodeURIComponent(createRes.data.draftId)}`);
      if (getRes.ok) {
        setComposeDraft(getRes.data);
        if (kind === "new" || sourceMessageId) {
          store.setActiveDraftCount?.(Number(store.getSnapshot().bootstrap?.activeDraftCount ?? 0) + 1);
        }
      } else {
        store.announce("\u52A0\u8F7D\u65B0\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      creatingDraftRef.current = false;
    }
  }, [store]);
  const refreshDrafts = React22.useCallback(async () => {
    const seq = ++draftsSeqRef.current;
    setLoadingDrafts(true);
    setDraftsError("");
    const res = await store.apiFetch("/drafts?state=active&limit=50");
    if (seq !== draftsSeqRef.current) return;
    if (res.ok) {
      const items = res.data.items ?? [];
      setDrafts(items);
      setDraftsError("");
      store.setActiveDraftCount?.(items.filter((d) => !d.lockedByJobId).length);
    } else {
      setDraftsError("\u8349\u7A3F\u5217\u8868\u52A0\u8F7D\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
    }
    setLoadingDrafts(false);
  }, [store]);
  const discardDraftFromPanel = React22.useCallback(async (draft) => {
    if (discardingDraftId) return;
    setDiscardingDraftId(draft.draftId);
    try {
      const res = await store.apiFetch(`/drafts/${encodeURIComponent(draft.draftId)}/cancel`, {
        method: "POST",
        body: JSON.stringify({ expectedRevision: draft.revision })
      });
      if (res.ok) {
        store.announce("\u5DF2\u820D\u5F03\u8349\u7A3F");
        await refreshDrafts();
      } else {
        store.announce("\u820D\u5F03\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      setDiscardingDraftId(null);
    }
  }, [discardingDraftId, refreshDrafts, store]);
  const syncSentFolderSilently = React22.useCallback(async (switchToSent = false) => {
    const sentFolder = folders.find((f) => f.role === "sent");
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
      const res = await store.apiFetch("/sync", {
        method: "POST",
        body: JSON.stringify({ folderId: sentFolder.id })
      });
      if (res.ok && activeFolderIdRef.current === sentFolder.id) {
        await loadFolderMessages(sentFolder.id);
      }
    } finally {
      syncingRef.current = false;
    }
  }, [folders, isConnected, loadFolderMessages, store]);
  const showDrafts = React22.useCallback(() => {
    setDraftsOpen(true);
    void refreshDrafts();
  }, [refreshDrafts]);
  const changeFolder = React22.useCallback((nextId) => {
    if (nextId === activeFolderIdRef.current) return;
    detailReqIdRef.current += 1;
    activeFolderIdRef.current = nextId;
    const isSent = foldersRef.current.find((f) => f.id === nextId)?.role === "sent";
    if (isSent) {
      unreadOnlyRef.current = false;
      triageFilterRef.current = "";
      setUnreadOnly(false);
      setTriageFilter("");
    }
    setActiveFolderId(nextId);
    setMobileView("list");
    setSelectedId(null);
    setDetail(null);
    setMessages([]);
    nextCursorRef.current = null;
    setNextCursor(null);
    void loadFolderMessages(nextId);
  }, [loadFolderMessages]);
  const loadMoreMessages = React22.useCallback(async () => {
    if (loadingMoreRef.current || !isConnected) return;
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
      const activeFiltering = queryRef.current.trim() !== "" || unreadOnlyRef.current || hasAttachmentOnlyRef.current || Boolean(priorityFilterRef.current) || Boolean(triageFilterRef.current);
      const currentFolder = foldersRef.current.find((f) => f.id === folderId);
      const serverCursor = currentFolder?.syncCursor;
      if (remaining > 0 && !activeFiltering && serverCursor && !syncingRef.current) {
        syncingRef.current = true;
        try {
          const syncRes = await store.apiFetch("/sync", {
            method: "POST",
            body: JSON.stringify({ folderId, cursor: serverCursor })
          });
          if (syncRes.ok && reqId === listReqIdRef.current) {
            const fRes = await store.apiFetch("/folders");
            if (fRes.ok && reqId === listReqIdRef.current) {
              foldersRef.current = fRes.data.folders;
              setFolders(fRes.data.folders);
              const nextUnread = fRes.data.inboxUnreadCount !== void 0 ? fRes.data.inboxUnreadCount : computeInboxUnreadCount(fRes.data.folders);
              store.setUnreadCount?.(nextUnread);
            }
            const nextOffset = startLen + firstLocal.count;
            await loadFolderMessages(folderId, String(nextOffset), true, remaining);
          } else if (!syncRes.ok) {
            store.announce("\u52A0\u8F7D\u66F4\u591A\u90AE\u4EF6\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
          }
        } finally {
          syncingRef.current = false;
        }
      }
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [isConnected, loadFolderMessages, store]);
  const handleTrustImageSender = React22.useCallback(async (senderEmail) => {
    const clean = senderEmail.trim().toLowerCase();
    if (!clean) return;
    const current = Array.isArray(snap.bootstrap?.settings?.trustedImageSenders) ? snap.bootstrap.settings.trustedImageSenders : [];
    if (current.some((s) => s.toLowerCase() === clean)) return;
    const res = await store.apiFetch("/settings", {
      method: "PATCH",
      body: JSON.stringify({ trustedImageSenders: [...current, clean].slice(-200) })
    });
    if (res.ok) {
      store.announce(`\u5DF2\u59CB\u7EC8\u4FE1\u4EFB ${clean} \u7684\u5916\u90E8\u56FE\u7247`);
      void store.refreshBootstrap();
    } else {
      store.announce("\u4FDD\u5B58\u4FE1\u4EFB\u53D1\u4EF6\u4EBA\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
    }
  }, [snap.bootstrap?.settings?.trustedImageSenders, store]);
  React22.useEffect(() => {
    if (!filterMenuOpen) return void 0;
    const onPointerDown = (event) => {
      if (!filterPopoverRef.current?.contains(event.target)) {
        setFilterMenuOpen(false);
      }
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setFilterMenuOpen(false);
        filterTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [filterMenuOpen]);
  const handleCreateTodoFromMessage = React22.useCallback(async (msg) => {
    const res = await store.apiFetch("/todos", {
      method: "POST",
      body: JSON.stringify({
        title: (msg.subject || "\u8DDF\u8FDB\u90AE\u4EF6\u4E8B\u9879").slice(0, 180),
        messageId: msg.id,
        priority: msg.priority === "P0" ? "high" : msg.priority === "P1" ? "normal" : "low",
        provenance: "manual"
      })
    });
    store.announce(res.ok ? "\u5DF2\u8F6C\u4E3A\u90AE\u4EF6\u5F85\u529E" : "\u8F6C\u4E3A\u5F85\u529E\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
  }, [store]);
  const handleCreateKnowledgeFromMessage = React22.useCallback(async (msg) => {
    const res = await store.apiFetch("/knowledge/from-message", {
      method: "POST",
      body: JSON.stringify({ messageId: msg.id, kind: "summary" })
    });
    store.announce(res.ok ? "\u5DF2\u751F\u6210\u77E5\u8BC6\u5361\u7247\u8349\u7A3F\uFF08\u786E\u8BA4\u540E\u8FDB\u5165\u68C0\u7D22\uFF09" : "\u6C89\u6DC0\u77E5\u8BC6\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
  }, [store]);
  React22.useEffect(() => {
    if (!isConnected || !detail?.id || detail.spamState !== "clean") {
      setBriefingInsight(null);
      setEntityShelf({ entities: [], truncated: false, senderDomain: null, peers: { dop: false, gitee: false } });
      return void 0;
    }
    let cancelled = false;
    const msgId = detail.id;
    void (async () => {
      const [insightRes, entRes] = await Promise.all([
        store.apiFetch(`/messages/${encodeURIComponent(msgId)}/briefing-insight`),
        store.apiFetch(`/messages/${encodeURIComponent(msgId)}/entities`)
      ]);
      if (cancelled) return;
      setBriefingInsight(insightRes.ok ? insightRes.data : null);
      setEntityShelf(entRes.ok ? entRes.data : { entities: [], truncated: false, senderDomain: null, peers: { dop: false, gitee: false } });
    })();
    return () => {
      cancelled = true;
    };
  }, [detail?.id, detail?.spamState, isConnected, store]);
  const handleLookupEntity = React22.useCallback(async (entity) => {
    if (!detail?.id) return null;
    if (entity.kind === "dop_req") {
      const res2 = await store.apiFetch("/entities/dop/lookup", {
        method: "POST",
        body: JSON.stringify({ messageId: detail.id, reqId: entity.value })
      });
      return res2.ok ? res2.data : null;
    }
    const res = await store.apiFetch("/entities/gitee/lookup", {
      method: "POST",
      body: JSON.stringify({ messageId: detail.id, repo: entity.repo, number: entity.number, kind: "auto" })
    });
    return res.ok ? res.data : null;
  }, [detail?.id, store]);
  const handleInsertEntityFactDraft = React22.useCallback(async (msg, factText) => {
    const createRes = await store.apiFetch("/drafts", {
      method: "POST",
      body: JSON.stringify({
        kind: "reply",
        sourceMessageId: msg.id,
        to: [],
        cc: [],
        bcc: [],
        subject: "",
        text: `${factText}

`
      })
    });
    if (!createRes.ok) {
      store.announce("\u521B\u5EFA\u5E26\u5165\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      return;
    }
    await openDraftById(createRes.data.draftId);
  }, [openDraftById, store]);
  const handleCreateCommitmentFromMessage = React22.useCallback(async (msg) => {
    const res = await store.apiFetch("/commitments", {
      method: "POST",
      body: JSON.stringify({
        sourceMessageId: msg.id,
        title: (msg.subject || "\u5916\u53D1\u6D3E\u5355\u56DE\u6267\u8FFD\u8E2A").slice(0, 180)
      })
    });
    if (res.ok) {
      store.announce("\u5DF2\u52A0\u5165\u5916\u53D1\u6D3E\u5355\u8FFD\u8E2A\uFF08\u53EF\u5728\u4ECA\u65E5\u805A\u7126 \u2192 \u7B49\u5F85\u4E2D\u67E5\u770B\uFF09");
    } else {
      store.announce("\u521B\u5EFA\u56DE\u6267\u8FFD\u8E2A\u5931\u8D25\uFF0C\u8BF7\u786E\u8BA4\u90AE\u4EF6\u4E3A\u6B63\u5E38\u5DF2\u53D1\u90AE\u4EF6");
    }
  }, [store]);
  const loadMoreUnreadMessages = React22.useCallback(async () => {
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
      const syncRes = await store.apiFetch("/sync", {
        method: "POST",
        body: JSON.stringify({ folderId, cursor: currentFolder.syncCursor })
      });
      if (syncRes.ok) {
        const fRes = await store.apiFetch("/folders");
        if (fRes.ok) {
          foldersRef.current = fRes.data.folders;
          setFolders(fRes.data.folders);
          const nextUnread = fRes.data.inboxUnreadCount !== void 0 ? fRes.data.inboxUnreadCount : computeInboxUnreadCount(fRes.data.folders);
          store.setUnreadCount?.(nextUnread);
        }
        await loadFolderMessages(folderId, null, false, Math.min(100, Math.max(50, messagesRef.current.length + 50)));
      } else {
        store.announce("\u62C9\u53D6\u66F4\u591A\u672A\u8BFB\u90AE\u4EF6\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      syncingRef.current = false;
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [isConnected, loadFolderMessages, loadMoreMessages, store]);
  const handleSnoozeWithPreset = React22.useCallback(async (msg, snoozeUntilIso) => {
    setTriageBusy(true);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(msg.id)}/triage`, {
        method: "PATCH",
        body: JSON.stringify({ state: "snoozed", snoozeUntil: snoozeUntilIso })
      });
      if (res.ok) {
        const shouldRemoveSnoozed = Boolean(triageFilterRef.current && triageFilterRef.current !== "snoozed");
        setDetail((prev) => prev && prev.id === msg.id ? { ...prev, triageState: "snoozed", snoozeUntil: snoozeUntilIso } : prev);
        setMessages((prev) => {
          if (!shouldRemoveSnoozed) {
            return prev.map((m) => m.id === msg.id ? { ...m, triageState: "snoozed" } : m);
          }
          const filtered = prev.filter((m) => m.id !== msg.id);
          if (filtered.length < prev.length) {
            setMatchedTotal((mt) => mt !== null ? Math.max(filtered.length, mt - 1) : mt);
            if (nextCursorRef.current !== null && /^\d+$/u.test(nextCursorRef.current)) {
              const adjusted = String(Math.max(0, Number(nextCursorRef.current) - 1));
              nextCursorRef.current = adjusted;
              setNextCursor(adjusted);
            }
          }
          return filtered;
        });
        if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
        setUndoState({ messageId: msg.id, label: "\u5DF2\u5EF6\u540E\u63D0\u9192", targetState: "snoozed", removedFromList: shouldRemoveSnoozed });
        undoTimerRef.current = setTimeout(() => setUndoState(null), 15e3);
        store.announce("\u5DF2\u5EF6\u540E\u63D0\u9192\uFF0815 \u79D2\u5185\u53EF\u64A4\u9500\uFF0C\u4E5F\u53EF\u5728\u9605\u8BFB\u533A\u53D6\u6D88\u5EF6\u540E\uFF09");
      } else {
        store.announce("\u5EF6\u540E\u63D0\u9192\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      setTriageBusy(false);
    }
  }, [store]);
  React22.useEffect(() => {
    if (!isConnected || !snap.pendingNavigation) return;
    const nav = store.consumeNavigation?.() ?? null;
    if (!nav) return;
    if (nav.view) setActiveTab(nav.view);
    if (nav.todaySubTab) {
      setTodaySubTab(nav.todaySubTab);
      setTodaySubTabNonce((n) => n + 1);
    }
    if (nav.openBriefing) setBriefingOpen(true);
    if (nav.openComposeNew) {
      setActiveTab("mail");
      void openDraftFor("new");
      return;
    }
    if (nav.openDrafts) {
      setActiveTab("mail");
      showDrafts();
      return;
    }
    if (nav.composeReplyMessageId) {
      setActiveTab("mail");
      void openDraftFor("reply", nav.composeReplyMessageId);
      return;
    }
    if (nav.draftId) {
      setActiveTab("mail");
      void openDraftById(nav.draftId);
      return;
    }
    if (nav.messageId) {
      openMessageFromOtherView(nav.folderId ?? "", nav.messageId);
    }
  }, [isConnected, openDraftById, openDraftFor, openMessageFromOtherView, showDrafts, snap.pendingNavigation, store]);
  React22.useEffect(() => {
    setLightboxState(null);
    setRecallOpen(false);
  }, [detail?.id]);
  React22.useEffect(() => {
    if (!panelActive || !isConnected || composeDraft || draftsOpen || briefingOpen || globalSearchOpen || Boolean(handoffConfirmState) || Boolean(lightboxState) || recallOpen || filterMenuOpen) return;
    const onKeyDown = (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setGlobalSearchOpen((prev) => !prev);
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) return;
      if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }
      if (shortcutsOpen) return;
      if (event.key === "/") {
        event.preventDefault();
        if (activeTab === "mail" && searchInputRef.current) {
          searchInputRef.current.focus();
        } else {
          setGlobalSearchOpen(true);
        }
        return;
      }
      const key = event.key.toLowerCase();
      if (key === "c") {
        event.preventDefault();
        void openDraftFor("new");
        return;
      }
      if (activeTab !== "mail") return;
      if ((key === "j" || key === "arrowdown") && messages.length > 0) {
        event.preventDefault();
        const idx = messages.findIndex((m) => m.id === selectedId);
        const next = messages[Math.min(messages.length - 1, idx + 1)];
        if (next) void openMessage(next.id);
      } else if ((key === "k" || key === "arrowup") && messages.length > 0) {
        event.preventDefault();
        const idx = messages.findIndex((m) => m.id === selectedId);
        const next = messages[Math.max(0, (idx < 0 ? 1 : idx) - 1)];
        if (next) void openMessage(next.id);
      } else if (key === "u" && detail && supportsReadState) {
        event.preventDefault();
        void toggleReadState(detail.id, !detail.isRead, false);
      } else if (key === "r" && detail && detail.spamState !== "spam") {
        event.preventDefault();
        void openDraftFor("reply", detail.id);
      } else if (key === "a" && detail && detail.spamState !== "spam") {
        event.preventDefault();
        void openDraftFor("reply_all", detail.id);
      } else if (key === "f" && detail && detail.spamState !== "spam") {
        event.preventDefault();
        void openDraftFor("forward", detail.id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeTab,
    briefingOpen,
    composeDraft,
    detail,
    draftsOpen,
    filterMenuOpen,
    globalSearchOpen,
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
    toggleReadState
  ]);
  if (!snap.initialized) {
    return /* @__PURE__ */ jsx(
      ConnectCard,
      {
        initialized: false,
        auth: null,
        iamDenied: false,
        offline: false,
        headingRef,
        loginButtonRef,
        onStartAuth: () => store.startAuth(),
        onCancelAuth: () => void store.cancelAuth(),
        onRefresh: () => void store.refreshBootstrap()
      }
    );
  }
  const keepWorkspaceForDraft = Boolean(composeDraft);
  if (!isConnected && !isExpired && !keepWorkspaceForDraft || isExpired && !keepWorkspaceForDraft && messages.length === 0) {
    return /* @__PURE__ */ jsx(
      ConnectCard,
      {
        initialized: true,
        auth,
        iamDenied: snap.iamDenied,
        offline: snap.offline,
        headingRef,
        loginButtonRef,
        onStartAuth: () => store.startAuth(),
        onCancelAuth: () => void store.cancelAuth(),
        onRefresh: () => void store.refreshBootstrap()
      }
    );
  }
  const authCopy = authCopyFor(auth, snap.iamDenied);
  const showLegacyConflict = snap.bootstrap?.legacyConflict?.detected === true && !legacyBannerDismissed;
  const banners = [];
  if (!isConnected) {
    banners.push({
      id: "auth-status",
      level: "p1",
      message: authCopy.text,
      action: auth?.state === "authorizing" ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: () => void store.cancelAuth(), children: "\u53D6\u6D88" }) : authCopy.mode === "start" && authCopy.actionLabel ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", "data-variant": "primary", onClick: () => void store.startAuth(), children: authCopy.actionLabel }) : authCopy.mode === "refresh" && authCopy.actionLabel ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: () => void store.refreshBootstrap(), children: authCopy.actionLabel }) : void 0
    });
  }
  if (snap.offline) {
    banners.push({
      id: "offline",
      level: "p2",
      message: "\u5F53\u524D\u7F51\u7EDC\u4E0D\u53EF\u7528\uFF0C\u6B63\u5728\u4FDD\u7559\u5F53\u524D\u7F16\u8F91\u5185\u5BB9\u5E76\u81EA\u52A8\u91CD\u8FDE\u3002"
    });
  }
  if (showLegacyConflict) {
    banners.push({
      id: "legacy-conflict",
      level: "p3",
      message: /* @__PURE__ */ jsx("span", { "data-testid": "fmail-legacy-conflict-banner", children: "\u68C0\u6D4B\u5230\u65E7\u7248 dsh-mail \u63D2\u4EF6\u4ECD\u5728\u8FD0\u884C\uFF0C\u5EFA\u8BAE\u5728\u63D2\u4EF6\u7BA1\u7406\u4E2D\u505C\u7528\u65E7\u7248\u4EE5\u542F\u7528\u539F\u751F\u5BF9\u8BDD\u5FEB\u6377\u5165\u53E3\u3002" }),
      action: /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => void store.refreshBootstrap(), children: "\u91CD\u65B0\u68C0\u6D4B" }),
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => setLegacyBannerDismissed(true), children: "\u5173\u95ED" })
      ] })
    });
  }
  const todayAlertCount = (snap.priorityUnreadCount ?? 0) + (snap.outstandingCommitmentsCount ?? 0);
  return /* @__PURE__ */ jsxs("div", { className: "fmail-root", "data-fui-scope": "", children: [
    !snap.globalToastMounted ? /* @__PURE__ */ jsx(InlineToast, { message: snap.statusMessage }) : null,
    /* @__PURE__ */ jsxs("header", { className: "fmail-topbar", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-left", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-title-brand", children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-brand-mark", "aria-hidden": "true", children: /* @__PURE__ */ jsx(IconMail, { size: 14 }) }),
          /* @__PURE__ */ jsx("h1", { className: "fmail-title", ref: headingRef, tabIndex: -1, children: "\u5C0F\u539F\u90AE\u4EF6" })
        ] }),
        isConnected ? /* @__PURE__ */ jsx("nav", { className: "fmail-workspace-tabs", "aria-label": "\u5DE5\u4F5C\u53F0\u89C6\u56FE\u5207\u6362", children: [
          ["mail", "\u6536\u53D1\u7BB1", IconInbox, 0],
          ["today", "\u4ECA\u65E5\u805A\u7126", IconSunFocus, todayAlertCount],
          ["todos", "\u5F85\u529E", IconCheckCircle, 0],
          ["knowledge", "\u77E5\u8BC6\u4E0E\u89C4\u5219", IconBookRules, 0]
        ].map(([key, label, NavIcon, badgeCount]) => /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-workspace-tab",
            "data-active": activeTab === key ? "true" : "false",
            onClick: () => setActiveTab(key),
            children: [
              /* @__PURE__ */ jsx(NavIcon, { size: 13 }),
              /* @__PURE__ */ jsx("span", { children: label }),
              badgeCount > 0 ? /* @__PURE__ */ jsx("span", { className: "fmail-workspace-tab-badge", "aria-label": `${badgeCount} \u9879\u9700\u5173\u6CE8`, children: badgeCount > 99 ? "99+" : badgeCount }) : null
            ]
          },
          key
        )) }) : null
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-right", children: [
        lastSyncedLabel ? /* @__PURE__ */ jsxs("span", { className: "fmail-sync-clock", "aria-live": "polite", children: [
          "\u66F4\u65B0\u4E8E ",
          lastSyncedLabel
        ] }) : null,
        isConnected ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-toolbar",
              "aria-label": "\u6668\u62A5\u6458\u8981",
              title: "\u6668\u62A5\u6458\u8981",
              onClick: () => setBriefingOpen(true),
              children: [
                /* @__PURE__ */ jsx(IconBriefing, { size: 14 }),
                /* @__PURE__ */ jsx("span", { children: "\u6668\u62A5" })
              ]
            }
          ),
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-icon fmail-btn-toolbar",
              "aria-label": "\u5168\u5C40\u68C0\u7D22",
              title: "\u5168\u5C40\u68C0\u7D22\uFF08\u21E7\u2318F / Ctrl+Shift+F\uFF09",
              onClick: () => setGlobalSearchOpen(true),
              children: /* @__PURE__ */ jsx(IconSearch, { size: 14 })
            }
          )
        ] }) : null,
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn fmail-btn-icon fmail-btn-toolbar",
            "aria-label": syncing ? "\u540C\u6B65\u4E2D" : "\u5237\u65B0\u540C\u6B65",
            title: syncing ? "\u6B63\u5728\u540C\u6B65\u2026" : lastSyncedLabel ? `\u5237\u65B0\u540C\u6B65\uFF08\u66F4\u65B0\u4E8E ${lastSyncedLabel}\uFF09` : "\u5237\u65B0\u540C\u6B65",
            disabled: syncing || !isConnected,
            "aria-busy": syncing || void 0,
            onClick: () => void handleSync(false),
            children: /* @__PURE__ */ jsx(IconRefresh, { size: 14, className: syncing ? "fmail-icon-spin" : void 0 })
          }
        ),
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-btn fmail-btn-toolbar",
            "aria-label": activeDraftCount > 0 ? `\u672C\u5730\u8349\u7A3F\uFF08${activeDraftCount} \u4EFD\u5F85\u7F16\u8F91\uFF09` : "\u672C\u5730\u8349\u7A3F",
            title: "\u672C\u5730\u8349\u7A3F\uFF08\u72EC\u7ACB\u4E8E\u4F01\u4E1A\u90AE\u7BB1\u670D\u52A1\u5668\u8349\u7A3F\u7BB1\uFF09",
            disabled: !isConnected,
            onClick: showDrafts,
            children: [
              /* @__PURE__ */ jsx(IconDrafts, { size: 14 }),
              /* @__PURE__ */ jsx("span", { children: "\u672C\u5730\u8349\u7A3F" }),
              activeDraftCount > 0 ? /* @__PURE__ */ jsx(CountText, { scope: "total", value: activeDraftCount, className: "fmail-btn-count", ariaLabel: `${activeDraftCount} \u4EFD\u5F85\u7F16\u8F91` }) : null
            ]
          }
        ),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn fmail-btn-icon fmail-btn-toolbar",
            "aria-label": "\u5FEB\u6377\u952E\u8BF4\u660E",
            title: "\u5FEB\u6377\u952E\u8BF4\u660E\uFF08?\uFF09",
            disabled: !isConnected,
            onClick: () => setShortcutsOpen(true),
            children: /* @__PURE__ */ jsx(IconKeyboard, { size: 15 })
          }
        ),
        /* @__PURE__ */ jsx("span", { className: "fmail-toolbar-divider", "aria-hidden": "true" }),
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-btn",
            "data-variant": "primary",
            disabled: !isConnected || Boolean(composeDraft),
            onClick: () => void openDraftFor("new"),
            children: [
              /* @__PURE__ */ jsx(IconCompose, { size: 13 }),
              /* @__PURE__ */ jsx("span", { children: "\u5199\u90AE\u4EF6" })
            ]
          }
        ),
        onOpenSettings ? /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn fmail-btn-icon fmail-btn-toolbar",
            "aria-label": "\u8BBE\u7F6E",
            title: "\u8BBE\u7F6E",
            onClick: onOpenSettings,
            children: /* @__PURE__ */ jsx(IconSettings, { size: 15 })
          }
        ) : null
      ] })
    ] }),
    /* @__PURE__ */ jsx(UnifiedBannerSlot, { items: banners }),
    /* @__PURE__ */ jsx(
      SendJobStatus,
      {
        jobs,
        store,
        supportsSentLookup: snap.bootstrap?.capabilities?.supportsSentLookup,
        onJobUpdated: (updated) => {
          if (NON_TERMINAL_JOB_STATES.has(updated.state)) {
            sessionJobIdsRef.current.add(updated.id);
          }
          setJobs((prev) => prev.map((j) => j.id === updated.id ? updated : j));
        },
        onJobResolved: async (resolvedJob) => {
          sessionJobIdsRef.current.delete(resolvedJob.id);
          await refreshActiveJobs({ resolvedJobId: resolvedJob.id });
          setSyncVersion((v) => v + 1);
          void refreshDrafts();
          void store.refreshBootstrap();
        },
        onDraftReopen: openDraftById,
        onOpenSentFolder: folders.some((f) => f.role === "sent") ? () => void syncSentFolderSilently(true) : void 0,
        onJobSettledSent: () => {
          setSyncVersion((v) => v + 1);
          void syncSentFolderSilently(false);
          void store.refreshBootstrap();
        }
      },
      snap.bootstrap?.account?.accountId ?? "none"
    ),
    activeTab === "today" && isConnected ? /* @__PURE__ */ jsx(
      TodayWorkbench,
      {
        store,
        initialSubTab: todaySubTab,
        subTabNonce: todaySubTabNonce,
        syncVersion,
        highlightedCommitmentId,
        onOpenMessage: openMessageFromOtherView,
        onOpenDraft: (draftId, context) => {
          void openDraftById(draftId).then((opened) => {
            if (!opened) return;
            if (context?.commitmentId) {
              setComposeReturnContext({ tab: "today", todaySubTab: "waiting", commitmentId: context.commitmentId });
            } else {
              setComposeReturnContext(null);
            }
          });
        },
        onOpenBriefing: () => setBriefingOpen(true),
        onOpenTodos: () => setActiveTab("todos"),
        onGoMail: () => setActiveTab("mail"),
        onGoDrafts: showDrafts
      }
    ) : activeTab === "todos" && isConnected ? /* @__PURE__ */ jsx(TodosPanel, { store, onOpenMessage: openMessageFromOtherView }) : activeTab === "knowledge" && isConnected ? /* @__PURE__ */ jsx(
      KnowledgeWorkbench,
      {
        store,
        initialSubTab: knowledgeInitialSubTab,
        onOpenMessage: openMessageFromOtherView,
        onOpenSettings
      }
    ) : /* @__PURE__ */ jsxs("main", { className: "fmail-main-grid", "data-mobile-view": mobileView, children: [
      /* @__PURE__ */ jsxs("section", { className: "fmail-list-col", "aria-label": "\u90AE\u4EF6\u5217\u8868\u680F", children: [
        activeTab === "mail" && folders.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-list-header", children: [
          /* @__PURE__ */ jsx(FolderPicker, { folders, activeFolderId, onSelect: changeFolder }),
          messages.length > 0 || displayFolderTotal > 0 ? /* @__PURE__ */ jsx("span", { className: "fmail-list-count-meta", "data-testid": "fmail-list-total-count", children: displayCountLabel }) : null
        ] }) : null,
        isConnected ? /* @__PURE__ */ jsxs("div", { className: "fmail-list-toolbar", role: "search", "aria-label": "\u90AE\u4EF6\u7B5B\u9009", children: [
          /* @__PURE__ */ jsx("div", { className: "fmail-search-row", children: /* @__PURE__ */ jsxs("div", { className: "fmail-search-box", children: [
            /* @__PURE__ */ jsx(IconSearch, { size: 13, className: "fmail-search-icon" }),
            /* @__PURE__ */ jsx(
              "input",
              {
                ref: searchInputRef,
                type: "search",
                className: "fmail-search-input",
                "aria-label": "\u641C\u7D22\u90AE\u4EF6",
                placeholder: "\u641C\u7D22\u90AE\u4EF6\u2026",
                value: searchInput,
                onChange: (event) => setSearchInput(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    if (searchInput) {
                      setSearchInput("");
                      setDebouncedQuery("");
                    } else {
                      event.currentTarget.blur();
                    }
                  }
                }
              }
            ),
            searchInput ? /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-search-clear",
                "aria-label": "\u6E05\u7A7A\u641C\u7D22",
                onClick: () => {
                  setSearchInput("");
                  setDebouncedQuery("");
                },
                children: "\xD7"
              }
            ) : /* @__PURE__ */ jsx("kbd", { className: "fmail-search-kbd", "aria-hidden": "true", children: "/" })
          ] }) }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-list-filter-row", "data-testid": "fmail-single-filter-row", children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-list-filter-pills", role: "group", "aria-label": "\u5FEB\u6377\u7B5B\u9009", children: [
              /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-filter-pill",
                  "aria-pressed": !hasFacetFilter,
                  "data-active": !hasFacetFilter ? "true" : "false",
                  onClick: clearFacetFilters,
                  children: "\u5168\u90E8"
                }
              ),
              !isSentFolder ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-filter-pill",
                    "aria-pressed": unreadOnly,
                    "data-active": unreadOnly ? "true" : "false",
                    onClick: () => setUnreadOnly((prev) => !prev),
                    children: "\u672A\u8BFB"
                  }
                ),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-filter-pill",
                    "aria-pressed": priorityFilter === "P0,P1",
                    "data-active": priorityFilter === "P0,P1" ? "true" : "false",
                    onClick: () => setPriorityFilter((prev) => prev === "P0,P1" ? "" : "P0,P1"),
                    children: "\u91CD\u8981"
                  }
                ),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-filter-pill",
                    "aria-pressed": triageFilter === "open",
                    "data-active": triageFilter === "open" ? "true" : "false",
                    onClick: () => setTriageFilter((prev) => prev === "open" ? "" : "open"),
                    children: "\u5F85\u5904\u7406"
                  }
                )
              ] }) : /* @__PURE__ */ jsx(
                "button",
                {
                  type: "button",
                  className: "fmail-filter-pill",
                  "aria-pressed": hasAttachmentOnly,
                  "data-active": hasAttachmentOnly ? "true" : "false",
                  onClick: () => setHasAttachmentOnly((prev) => !prev),
                  children: "\u6709\u9644\u4EF6"
                }
              )
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-filter-popover-wrap", ref: filterPopoverRef, children: [
              /* @__PURE__ */ jsxs(
                "button",
                {
                  ref: filterTriggerRef,
                  type: "button",
                  className: "fmail-filter-trigger",
                  "aria-haspopup": "dialog",
                  "aria-expanded": filterMenuOpen,
                  "data-active": secondaryFilterCount > 0 || filterMenuOpen ? "true" : "false",
                  onClick: () => setFilterMenuOpen((prev) => !prev),
                  children: [
                    /* @__PURE__ */ jsx(IconFilter, { size: 12 }),
                    /* @__PURE__ */ jsx("span", { children: "\u7B5B\u9009" }),
                    secondaryFilterCount > 0 ? /* @__PURE__ */ jsx("span", { className: "fmail-filter-trigger-badge", children: secondaryFilterCount }) : null
                  ]
                }
              ),
              filterMenuOpen ? /* @__PURE__ */ jsxs(
                "div",
                {
                  ref: filterMenuRef,
                  className: "fmail-filter-popover",
                  style: filterPopoverStyle,
                  "data-placement": filterPopoverPlacement,
                  role: "dialog",
                  "aria-label": "\u66F4\u591A\u7B5B\u9009\u6761\u4EF6",
                  "data-testid": "fmail-filter-popover",
                  children: [
                    /* @__PURE__ */ jsxs("div", { className: "fmail-filter-section", children: [
                      /* @__PURE__ */ jsx("span", { className: "fmail-filter-section-title", children: "\u91CD\u8981\u7A0B\u5EA6" }),
                      /* @__PURE__ */ jsx("div", { className: "fmail-filter-section-chips", children: [
                        ["", "\u5168\u90E8"],
                        ["P0", "\u7D27\u6025"],
                        ["P0,P1", "\u91CD\u8981\u53CA\u4EE5\u4E0A"],
                        ["P1", "\u91CD\u8981"],
                        ["P2", "\u666E\u901A"]
                      ].map(([val, label]) => /* @__PURE__ */ jsx(
                        "button",
                        {
                          type: "button",
                          className: "fmail-filter-pill",
                          "data-active": priorityFilter === val ? "true" : "false",
                          onClick: () => setPriorityFilter(val),
                          children: label
                        },
                        val || "all"
                      )) })
                    ] }),
                    /* @__PURE__ */ jsxs("div", { className: "fmail-filter-section", children: [
                      /* @__PURE__ */ jsx("span", { className: "fmail-filter-section-title", children: "\u9644\u4EF6" }),
                      /* @__PURE__ */ jsx("div", { className: "fmail-filter-section-chips", children: /* @__PURE__ */ jsx(
                        "button",
                        {
                          type: "button",
                          className: "fmail-filter-pill",
                          "data-active": hasAttachmentOnly ? "true" : "false",
                          onClick: () => setHasAttachmentOnly((prev) => !prev),
                          children: "\u4EC5\u770B\u542B\u9644\u4EF6"
                        }
                      ) })
                    ] }),
                    !isSentFolder ? /* @__PURE__ */ jsxs("div", { className: "fmail-filter-section", children: [
                      /* @__PURE__ */ jsx("span", { className: "fmail-filter-section-title", children: "\u5904\u7406\u72B6\u6001" }),
                      /* @__PURE__ */ jsx("div", { className: "fmail-filter-section-chips", children: [
                        ["", "\u5168\u90E8"],
                        ["open", "\u5F85\u5904\u7406"],
                        ["snoozed", "\u5DF2\u5EF6\u540E"],
                        ["done", "\u5DF2\u5B8C\u6210"],
                        ["archived", "\u5DF2\u5F52\u6863"]
                      ].map(([val, label]) => /* @__PURE__ */ jsx(
                        "button",
                        {
                          type: "button",
                          className: "fmail-filter-pill",
                          "data-active": triageFilter === val ? "true" : "false",
                          onClick: () => setTriageFilter(val),
                          children: label
                        },
                        val || "all"
                      )) })
                    ] }) : null,
                    /* @__PURE__ */ jsxs("div", { className: "fmail-filter-popover-footer", children: [
                      /* @__PURE__ */ jsx(
                        "button",
                        {
                          type: "button",
                          className: "fmail-inline-link",
                          onClick: () => {
                            clearFilters();
                            setFilterMenuOpen(false);
                            filterTriggerRef.current?.focus();
                          },
                          children: "\u91CD\u7F6E\u5168\u90E8\u7B5B\u9009"
                        }
                      ),
                      /* @__PURE__ */ jsx(
                        "button",
                        {
                          type: "button",
                          className: "fmail-btn fmail-btn-compact",
                          onClick: () => {
                            setFilterMenuOpen(false);
                            filterTriggerRef.current?.focus();
                          },
                          children: "\u5B8C\u6210"
                        }
                      )
                    ] })
                  ]
                }
              ) : null
            ] })
          ] })
        ] }) : null,
        undoState && (!detail || detail.id !== undoState.messageId) ? /* @__PURE__ */ jsxs("div", { className: "fmail-undo-bar", role: "status", "data-testid": "fmail-list-triage-undo-bar", children: [
          /* @__PURE__ */ jsxs("span", { children: [
            undoState.label,
            undoState.removedFromList || !messages.some((m) => m.id === undoState.messageId) ? "\uFF08\u5DF2\u79FB\u51FA\u5F53\u524D\u5217\u8868\uFF09" : ""
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                onClick: () => void handleUndoTriage({ id: undoState.messageId }),
                children: "\u64A4\u9500\uFF0815 \u79D2\uFF09"
              }
            ),
            undoState.targetState === "archived" && triageFilter !== "archived" ? /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-inline-link",
                onClick: () => setTriageFilter("archived"),
                children: "\u67E5\u770B\u5DF2\u5F52\u6863"
              }
            ) : null
          ] })
        ] }) : null,
        /* @__PURE__ */ jsx(
          MailList,
          {
            items: messages,
            selectedId,
            activeFolderRole: activeFolder?.role,
            searchQuery: debouncedQuery,
            onSelect: (id) => void openMessage(id),
            supportsReadState,
            togglingRead,
            onToggleRead: (item, nextIsRead) => void toggleReadState(item.id, nextIsRead, false),
            selectedBatchIds,
            onToggleBatchId: handleToggleBatchId,
            onClearBatch: () => setSelectedBatchIds([]),
            onBatchAction: (action) => void handleBatchAction(action),
            batchBusy,
            loading: loadingList,
            totalCount: displayFolderTotal,
            hasMore: hasMoreMessages,
            loadingMore,
            onLoadMore: () => void loadMoreMessages(),
            hasActiveFilter,
            onClearFilters: clearFilters,
            onSync: () => void handleSync(),
            syncing,
            connected: isConnected,
            unreadReconcileBanner: unreadOnly && activeFolder?.role === "inbox" && typeof activeFolder.unreadCount === "number" && activeFolder.unreadCount > messages.filter((m) => !m.isRead).length ? {
              loaded: messages.filter((m) => !m.isRead).length,
              total: activeFolder.unreadCount,
              canLoadMore: Boolean(nextCursor || activeFolder?.syncCursor),
              onLoadMore: () => void loadMoreUnreadMessages(),
              onSync: () => void handleSync(false)
            } : null,
            emptyHint: activeFolder && (activeFolder.id === "2" || activeFolder.name === "\u8349\u7A3F\u7BB1") ? /* @__PURE__ */ jsxs("div", { className: "fmail-empty-local-draft-hint", "data-testid": "fmail-server-drafts-hint", children: [
              /* @__PURE__ */ jsx("span", { children: "\u6B64\u5904\u4E3A\u4F01\u4E1A\u90AE\u7BB1\u670D\u52A1\u5668\u300C\u8349\u7A3F\u7BB1\u300D\uFF0C\u672A\u53D1\u9001\u8349\u7A3F\u4FDD\u5B58\u5728\u9876\u680F\u300C\u672C\u5730\u8349\u7A3F\u300D\u4E2D\u3002" }),
              /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-inline-link", onClick: showDrafts, children: [
                "\u67E5\u770B\u672C\u5730\u8349\u7A3F",
                activeDraftCount > 0 ? `\uFF08${activeDraftCount}\uFF09` : ""
              ] })
            ] }) : hasActiveFilter ? /* @__PURE__ */ jsx("div", { className: "fmail-empty-local-draft-hint", children: /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-inline-link",
                onClick: () => {
                  setGlobalSearchInitialQuery(searchInput);
                  setGlobalSearchOpen(true);
                },
                children: "\u8DE8\u5168\u90E8\u6587\u4EF6\u5939\u68C0\u7D22\uFF08\u21E7\u2318F\uFF09"
              }
            ) }) : null
          }
        )
      ] }),
      /* @__PURE__ */ jsx("section", { className: "fmail-reader-col", "aria-label": "\u90AE\u4EF6\u9605\u8BFB\u533A", children: /* @__PURE__ */ jsx(
        Reader,
        {
          store,
          message: detail,
          loading: loadingDetail,
          folderEmpty: !loadingList && messages.length === 0,
          supportsReadState,
          supportsAttachmentDownload,
          supportsRecall,
          trustedImageSenders,
          onTrustImageSender: (email) => void handleTrustImageSender(email),
          togglingRead,
          onToggleRead: (msg, nextIsRead) => void toggleReadState(msg.id, nextIsRead, false),
          onRecallUpdated: (recall) => {
            setDetail((prev) => prev && prev.id === recall.messageId ? { ...prev, recall } : prev);
          },
          triageBusy,
          onUpdateTriage: (msg, state) => void handleUpdateTriage(msg, state),
          onSnoozePreset: (msg, snoozeUntilIso) => void handleSnoozeWithPreset(msg, snoozeUntilIso),
          onCreateTodo: (msg) => void handleCreateTodoFromMessage(msg),
          onCreateKnowledge: (msg) => void handleCreateKnowledgeFromMessage(msg),
          onCreateCommitment: (msg) => void handleCreateCommitmentFromMessage(msg),
          briefingInsight,
          onOpenBriefing: () => setBriefingOpen(true),
          senderDomain: entityShelf.senderDomain,
          entities: entityShelf.entities,
          entitiesTruncated: entityShelf.truncated,
          peerAvailability: entityShelf.peers,
          onLookupEntity: handleLookupEntity,
          onInsertEntityFactDraft: (msg, text) => void handleInsertEntityFactDraft(msg, text),
          onOpenPeerPanel: (panelId) => {
            store.openPeerPanel?.(panelId);
          },
          undoVisible: Boolean(undoState && detail && undoState.messageId === detail.id),
          undoLabel: undoState?.label,
          onUndoTriage: (msg) => void handleUndoTriage(msg),
          threadItems,
          onSelectThreadMessage: (id) => void openMessage(id),
          handoffBusy,
          onHandoffToChat: (msg) => void handleHandoffToChat(msg, false),
          hasPrev: hasPrevMessage,
          hasNext: hasNextMessage,
          onPrev: hasPrevMessage ? () => {
            const prevMsg = messages[selectedIndex - 1];
            if (prevMsg) void openMessage(prevMsg.id);
          } : void 0,
          onNext: hasNextMessage ? () => {
            const nextMsg = messages[selectedIndex + 1];
            if (nextMsg) void openMessage(nextMsg.id);
          } : void 0,
          onCopyEmail: (msg) => store.announce(msg || "\u5DF2\u590D\u5236\u53D1\u4EF6\u4EBA\u90AE\u7BB1"),
          onNotify: (msg) => store.announce(msg),
          onBack: () => setMobileView("list"),
          onReply: (kind, msg) => void openDraftFor(kind, msg.id),
          onRequestPreviewAttachment: (messageId, attachment) => setLightboxState({ messageId, attachment }),
          onRequestRecall: () => setRecallOpen(true)
        }
      ) })
    ] }),
    /* @__PURE__ */ jsx(
      BriefingDrawer,
      {
        open: briefingOpen,
        store,
        onClose: () => setBriefingOpen(false),
        onOpenMessage: openMessageFromOtherView,
        onOpenWaiting: () => {
          setActiveTab("today");
          setTodaySubTab("waiting");
          setTodaySubTabNonce((n) => n + 1);
        }
      }
    ),
    /* @__PURE__ */ jsx(
      GlobalSearchModal,
      {
        open: globalSearchOpen,
        store,
        initialQuery: globalSearchInitialQuery,
        onClose: () => {
          setGlobalSearchOpen(false);
          setGlobalSearchInitialQuery("");
        },
        onOpenMessage: openMessageFromOtherView,
        onOpenTodos: () => setActiveTab("todos"),
        onOpenKnowledge: () => setActiveTab("knowledge")
      }
    ),
    /* @__PURE__ */ jsx(
      HandoffConfirmDialog,
      {
        open: Boolean(handoffConfirmState),
        hitCodes: handoffConfirmState?.hitCodes ?? lastHandoffConfirmRef.current?.hitCodes ?? [],
        findings: handoffConfirmState?.findings ?? lastHandoffConfirmRef.current?.findings ?? [],
        busy: handoffBusy,
        onCancel: () => setHandoffConfirmState(null),
        onConfirm: () => {
          const target = handoffConfirmState?.message;
          if (target) void handleHandoffToChat(target, true);
        }
      }
    ),
    composeDraft ? /* @__PURE__ */ jsx(
      Compose,
      {
        draft: composeDraft,
        store,
        sessionExpired: !isConnected,
        supportsOab: snap.bootstrap?.capabilities?.supportsOab,
        panelActive,
        hasSiblingModal: draftsOpen || briefingOpen || globalSearchOpen || shortcutsOpen || filterMenuOpen || Boolean(handoffConfirmState) || Boolean(lightboxState) || recallOpen,
        onManageTemplates: () => {
          setComposeDraft(null);
          setKnowledgeInitialSubTab("templates");
          setActiveTab("knowledge");
        },
        onClose: () => {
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
        },
        onJobCreated: (job) => {
          sessionJobIdsRef.current.add(job.id);
          setJobs((prev) => [job, ...prev.filter((j) => j.id !== job.id)]);
          setSyncVersion((v) => v + 1);
          void store.refreshBootstrap();
        }
      },
      composeDraft.draftId || "new-unsaved"
    ) : null,
    /* @__PURE__ */ jsx(
      DraftsPanel,
      {
        open: draftsOpen,
        items: drafts,
        loading: loadingDrafts,
        error: draftsError,
        discardingId: discardingDraftId,
        resolvingId: resolvingDraftId,
        onOpen: (draftId) => {
          void openDraftById(draftId).then((opened) => {
            if (opened) setDraftsOpen(false);
          });
        },
        onDiscard: (draft) => void discardDraftFromPanel(draft),
        onResolveLockedDraft: async (draft, resolution) => {
          if (!draft.lockedByJobId || resolvingDraftRef.current) return;
          resolvingDraftRef.current = draft.draftId;
          setResolvingDraftId(draft.draftId);
          try {
            const res = await store.apiFetch(
              `/send-jobs/${encodeURIComponent(draft.lockedByJobId)}/resolve`,
              { method: "POST", body: JSON.stringify({ resolution, confirm: true }) }
            );
            if (res.ok) {
              sessionJobIdsRef.current.delete(res.data.id);
              const refreshed = await refreshActiveJobs({ resolvedJobId: res.data.id });
              if (!refreshed) {
                setJobs((prev) => prev.filter((j) => j.id !== res.data.id));
              }
              setSyncVersion((v) => v + 1);
              await refreshDrafts();
              void store.refreshBootstrap();
              if (resolution === "retry_edit") {
                const opened = await openDraftById(draft.draftId);
                if (opened) setDraftsOpen(false);
              }
              store.announce(
                resolution === "mark_sent" ? "\u5DF2\u6807\u8BB0\u4E3A\u5DF2\u53D1\u9001" : resolution === "discard_draft" ? "\u5DF2\u5173\u95ED\u4F5C\u4E1A\u5E76\u820D\u5F03\u672C\u5730\u8349\u7A3F" : "\u5DF2\u89E3\u9501\u8349\u7A3F\uFF08\u4E0D\u4F1A\u81EA\u52A8\u91CD\u53D1\uFF09"
              );
            } else {
              store.announce("\u5904\u7F6E\u5931\u8D25\uFF0C\u8BF7\u5237\u65B0\u8349\u7A3F\u5217\u8868\u91CD\u8BD5");
            }
          } finally {
            resolvingDraftRef.current = null;
            setResolvingDraftId(null);
          }
        },
        onNewDraft: () => {
          setDraftsOpen(false);
          void openDraftFor("new");
        },
        onClose: () => setDraftsOpen(false),
        onRetry: () => void refreshDrafts()
      }
    ),
    /* @__PURE__ */ jsx(ShortcutsDialog, { open: shortcutsOpen, onClose: () => setShortcutsOpen(false) }),
    /* @__PURE__ */ jsx(
      AttachmentLightbox,
      {
        messageId: lightboxState?.messageId ?? "",
        attachment: lightboxState?.attachment ?? null,
        onClose: () => setLightboxState(null)
      }
    ),
    supportsRecall && detail ? /* @__PURE__ */ jsx(
      RecallModal,
      {
        open: recallOpen,
        message: detail,
        store,
        onClose: () => setRecallOpen(false),
        onRecallUpdated: (recall) => {
          setDetail((prev) => prev && prev.id === recall.messageId ? { ...prev, recall } : prev);
        }
      }
    ) : null
  ] });
}

// src/ui/ComposerCapsule.tsx
var React23 = __toESM(require("react"), 1);
function ComposerCapsule({ store }) {
  const [snap, setSnap] = React23.useState(() => store.getSnapshot());
  React23.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  if (!snap.initialized || snap.bootstrap === null || snap.bootstrap.legacyConflict?.detected === true) {
    return null;
  }
  const auth = snap.bootstrap.auth;
  const isConnected = !snap.iamDenied && auth.state === "connected";
  const needsLogin = !snap.iamDenied && (auth.state === "needs-login" || auth.state === "unavailable");
  const dotTone = snap.offline ? "idle" : needsLogin ? "warn" : isConnected ? "ok" : "idle";
  const unread = isConnected && typeof snap.bootstrap.unreadCount === "number" && snap.bootstrap.unreadCount > 0 ? snap.bootstrap.unreadCount : null;
  const priorityUnread = isConnected && typeof snap.priorityUnreadCount === "number" && snap.priorityUnreadCount > 0 ? snap.priorityUnreadCount : null;
  const activeDrafts = isConnected && typeof snap.bootstrap.activeDraftCount === "number" && snap.bootstrap.activeDraftCount > 0 ? snap.bootstrap.activeDraftCount : null;
  const pendingCommitments = isConnected && typeof snap.outstandingCommitmentsCount === "number" && snap.outstandingCommitmentsCount > 0 ? snap.outstandingCommitmentsCount : null;
  const tooltipParts = ["\u70B9\u51FB\u5C55\u5F00\u901F\u89C8", "\u2318/Ctrl+\u70B9\u51FB\u6253\u5F00\u5C0F\u539F\u90AE\u4EF6\u9762\u677F"];
  if (priorityUnread !== null) tooltipParts.push(`\u91CD\u70B9\u672A\u8BFB ${priorityUnread} \u5C01`);
  if (unread !== null) tooltipParts.push(`\u672A\u8BFB ${unread} \u5C01`);
  if (activeDrafts !== null) tooltipParts.push(`\u672C\u5730\u8349\u7A3F ${activeDrafts} \u4EFD`);
  if (pendingCommitments !== null) tooltipParts.push(`\u5F85\u56DE\u6267\u6D3E\u5355 ${pendingCommitments} \u9879`);
  const handleToggle = (event) => {
    if (event.metaKey || event.ctrlKey) {
      store.openMailPanel?.();
      return;
    }
    store.setQuickOverlayOpen?.(!snap.quickOverlayOpen);
  };
  return /* @__PURE__ */ jsxs("div", { className: "fmail-capsule", "data-fmail-capsule-anchor": "true", "data-testid": "fmail-composer-capsule", children: [
    /* @__PURE__ */ jsxs(
      "button",
      {
        type: "button",
        className: "fmail-capsule-main",
        "aria-expanded": Boolean(snap.quickOverlayOpen),
        "aria-label": "\u5C0F\u539F\u90AE\u4EF6\u5FEB\u6377\u6D6E\u7A97",
        title: tooltipParts.join("\uFF1B"),
        onClick: handleToggle,
        children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-capsule-dot", "data-tone": dotTone, "aria-hidden": "true" }),
          /* @__PURE__ */ jsx("span", { children: "\u5C0F\u539F\u90AE\u4EF6" }),
          priorityUnread !== null ? /* @__PURE__ */ jsx(
            CountText,
            {
              scope: "total",
              value: priorityUnread,
              className: "fmail-capsule-badge fmail-capsule-badge-danger",
              ariaLabel: `${priorityUnread} \u5C01\u91CD\u70B9\u672A\u8BFB`
            }
          ) : null,
          unread !== null && priorityUnread === null ? /* @__PURE__ */ jsx(CountText, { scope: "total", value: unread, className: "fmail-capsule-badge", ariaLabel: `${unread} \u5C01\u672A\u8BFB` }) : null,
          activeDrafts !== null && unread === null && priorityUnread === null ? /* @__PURE__ */ jsxs("span", { className: "fmail-capsule-badge", "data-tone": "draft", "aria-label": `${activeDrafts} \u4EFD\u672C\u5730\u8349\u7A3F`, children: [
            "\u8349\u7A3F ",
            activeDrafts
          ] }) : null
        ]
      }
    ),
    /* @__PURE__ */ jsx(
      "button",
      {
        type: "button",
        className: "fmail-capsule-open",
        "aria-label": "\u6253\u5F00\u5C0F\u539F\u90AE\u4EF6\u5DE5\u4F5C\u53F0",
        title: "\u6253\u5F00\u5C0F\u539F\u90AE\u4EF6\u5DE5\u4F5C\u53F0",
        onClick: () => store.openMailPanel?.(),
        children: /* @__PURE__ */ jsx(IconExternalLink, { size: 12 })
      }
    )
  ] });
}

// src/ui/GlobalToast.tsx
var React24 = __toESM(require("react"), 1);
function GlobalToast({ store }) {
  const [snap, setSnap] = React24.useState(() => store.getSnapshot());
  const toastRef = React24.useRef(null);
  const lastMessageRef = React24.useRef("");
  React24.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  React24.useEffect(() => {
    store.setGlobalToastMounted?.(true);
    return () => {
      store.setGlobalToastMounted?.(false);
    };
  }, [store]);
  React24.useEffect(() => {
    if (!snap.statusMessage) return void 0;
    const timer = setTimeout(() => store.announce(""), 3500);
    return () => clearTimeout(timer);
  }, [snap.statusMessage, snap.statusNonce, store]);
  if (snap.statusMessage) lastMessageRef.current = snap.statusMessage;
  const presence = useAnimatedPresence(Boolean(snap.statusMessage), {
    exitMs: 100,
    elementRef: toastRef
  });
  const displayMessage = snap.statusMessage || lastMessageRef.current;
  if (!presence.mounted || !displayMessage) return null;
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: toastRef,
      className: "fmail-global-toast",
      "data-motion": presence.phase,
      role: "status",
      "aria-live": "polite",
      "data-testid": "fmail-global-toast",
      children: displayMessage
    }
  );
}

// src/ui/MailAuthOnboardingCard.tsx
var React25 = __toESM(require("react"), 1);
function MailAuthOnboardingCard({
  store,
  meta = null,
  compact = false,
  showActionButton = true,
  originalQuery,
  onConnectedContinue
}) {
  const [snap, setSnap] = React25.useState(() => store.getSnapshot());
  const [submitting, setSubmitting] = React25.useState(false);
  const [handoffNotice, setHandoffNotice] = React25.useState("");
  React25.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  const liveAuth = snap.bootstrap?.auth ?? null;
  const authState = liveAuth?.state ?? (meta?.code === "MAIL_AUTHORIZING" ? "authorizing" : "needs-login");
  const authReason = liveAuth?.reason ?? meta?.reason ?? "initial";
  const email = liveAuth?.email ?? meta?.email ?? snap.bootstrap?.account?.email ?? null;
  const isConnected = !snap.iamDenied && liveAuth?.state === "connected";
  const isAuthorizing = !snap.iamDenied && authState === "authorizing";
  useAuthorizingPolling(isAuthorizing ? "authorizing" : authState, store);
  const handleStart = async () => {
    setSubmitting(true);
    setHandoffNotice("");
    try {
      await store.startAuth(false);
    } finally {
      setSubmitting(false);
    }
  };
  const handleContinue = async () => {
    const cleanQuery = typeof originalQuery === "string" ? originalQuery.trim().slice(0, 200) : "";
    const prompt = cleanQuery ? `\u4F01\u4E1A\u90AE\u7BB1\u5DF2\u8FDE\u63A5\uFF0C\u8BF7\u7EE7\u7EED\u5904\u7406\u521A\u624D\u7684\u95EE\u9898\uFF1A${cleanQuery}` : "\u4F01\u4E1A\u90AE\u7BB1\u5DF2\u8FDE\u63A5\uFF0C\u8BF7\u7EE7\u7EED\u521A\u624D\u7684\u90AE\u4EF6\u67E5\u8BE2\u3002";
    if (typeof store.handoffToChatDraft === "function") {
      const outcome = await store.handoffToChatDraft(prompt);
      setHandoffNotice(
        outcome === "draft" ? "\u5DF2\u586B\u5165\u4E3B\u5BF9\u8BDD\u8349\u7A3F\u7BB1\uFF0C\u786E\u8BA4\u540E\u53D1\u9001\u5373\u53EF\u3002" : outcome === "clipboard" ? "\u5DF2\u590D\u5236\u7EED\u63A5\u63D0\u793A\u8BED\uFF0C\u7C98\u8D34\u5230\u8F93\u5165\u6846\u53D1\u9001\u5373\u53EF\u3002" : "\u8BF7\u76F4\u63A5\u5728\u5BF9\u8BDD\u4E2D\u8F93\u5165\u300C\u7EE7\u7EED\u521A\u624D\u7684\u90AE\u4EF6\u67E5\u8BE2\u300D\u3002"
      );
    } else {
      setHandoffNotice("\u8BF7\u76F4\u63A5\u5728\u5BF9\u8BDD\u4E2D\u8F93\u5165\u300C\u7EE7\u7EED\u521A\u624D\u7684\u90AE\u4EF6\u67E5\u8BE2\u300D\u3002");
    }
    onConnectedContinue?.();
  };
  if (isConnected) {
    const unread = typeof snap.bootstrap?.unreadCount === "number" ? snap.bootstrap.unreadCount : null;
    const pendingDrafts = typeof snap.bootstrap?.activeDraftCount === "number" ? snap.bootstrap.activeDraftCount : null;
    return /* @__PURE__ */ jsxs("div", { className: "fmail-auth-card", "data-compact": compact ? "true" : "false", "data-state": "connected", "data-testid": "fmail-auth-onboarding-card", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-auth-card-head", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-auth-card-title-group", children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-auth-card-icon", "aria-hidden": "true", children: /* @__PURE__ */ jsx(IconMail, { size: 15 }) }),
          /* @__PURE__ */ jsxs("div", { children: [
            /* @__PURE__ */ jsx("h4", { className: "fmail-auth-card-title", children: "\u5C0F\u539F\u90AE\u4EF6\u5DF2\u8FDE\u63A5" }),
            /* @__PURE__ */ jsxs("p", { className: "fmail-auth-card-desc", children: [
              email || "\u4F01\u4E1A\u90AE\u7BB1\u5DF2\u5C31\u7EEA",
              unread !== null ? ` \xB7 \u672A\u8BFB ${unread}` : "",
              pendingDrafts !== null ? ` \xB7 \u8349\u7A3F ${pendingDrafts}` : ""
            ] })
          ] })
        ] }),
        /* @__PURE__ */ jsx("span", { className: "fmail-auth-pill", children: "\u5DF2\u8FDE\u63A5" })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-auth-actions", children: [
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-chat-btn", "data-variant": "primary", onClick: () => void handleContinue(), children: "\u7EE7\u7EED\u521A\u624D\u7684\u90AE\u4EF6\u67E5\u8BE2" }),
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-chat-btn", onClick: () => store.openMailPanel?.(), children: "\u6253\u5F00\u5C0F\u539F\u90AE\u4EF6\u5DE5\u4F5C\u53F0" })
      ] }),
      handoffNotice ? /* @__PURE__ */ jsx("p", { className: "fmail-auth-card-desc", role: "status", children: handoffNotice }) : null
    ] });
  }
  const isExpired = authReason === "session-expired" || meta?.code === "SESSION_EXPIRED";
  const isMismatch = authReason === "account-mismatch" || meta?.code === "MAIL_ACCOUNT_MISMATCH";
  const isHardUnavailable = authState === "unavailable" && !isMismatch && meta?.canStartAuth === false;
  const actionLabel = isExpired || isMismatch ? "\u91CD\u65B0\u767B\u5F55\u4F01\u4E1A\u90AE\u7BB1" : "\u4E00\u952E\u767B\u5F55\u4F01\u4E1A\u90AE\u7BB1";
  const description = isAuthorizing ? "\u5DF2\u6253\u5F00\u4F01\u4E1A\u90AE\u7BB1\u767B\u5F55\u7A97\u53E3\uFF0C\u8BF7\u5728\u5B98\u65B9\u9875\u9762\u5B8C\u6210\u5BC6\u7801\u4E0E\u9A8C\u8BC1\uFF1B\u5B8C\u6210\u540E\u8FD9\u91CC\u4F1A\u81EA\u52A8\u66F4\u65B0\u3002" : isMismatch ? "\u5F53\u524D\u4F01\u4E1A\u8D26\u53F7\u4E0E\u5DF2\u767B\u5F55\u90AE\u7BB1\u5F52\u5C5E\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u91CD\u65B0\u767B\u5F55\u6838\u5BF9\u3002" : isExpired ? "\u90AE\u7BB1\u767B\u5F55\u6001\u5DF2\u8FC7\u671F\uFF0C\u65E0\u9700\u624B\u5DE5\u914D\u7F6E\u670D\u52A1\u5668\uFF0C\u70B9\u51FB\u91CD\u65B0\u9A8C\u8BC1\u5373\u53EF\u3002" : isHardUnavailable ? "\u90AE\u7BB1\u8FDE\u63A5\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u6216\u8054\u7CFB\u7BA1\u7406\u5458\u6838\u5BF9\u4F01\u4E1A\u914D\u7F6E\u3002" : "\u65E0\u9700\u63D0\u524D\u914D\u7F6E\u670D\u52A1\u5668\u5730\u5740\uFF0C\u70B9\u51FB\u540E\u5C06\u4F7F\u7528\u4F60\u7684\u4F01\u4E1A\u8EAB\u4EFD\u5B89\u5168\u63A5\u5165\u4E2A\u4EBA\u5DE5\u4F5C\u90AE\u7BB1\u3002";
  return /* @__PURE__ */ jsxs(
    "div",
    {
      className: "fmail-auth-card",
      "data-compact": compact ? "true" : "false",
      "data-state": authState,
      "data-testid": "fmail-auth-onboarding-card",
      children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-auth-card-head", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-auth-card-title-group", children: [
            /* @__PURE__ */ jsx("span", { className: "fmail-auth-card-icon", "aria-hidden": "true", children: /* @__PURE__ */ jsx(IconMail, { size: 15 }) }),
            /* @__PURE__ */ jsxs("div", { children: [
              /* @__PURE__ */ jsx("h4", { className: "fmail-auth-card-title", children: "\u8FDE\u63A5\u5C0F\u539F\u90AE\u4EF6" }),
              /* @__PURE__ */ jsx("p", { className: "fmail-auth-card-desc", children: meta?.webmailHost ? `\u4F01\u4E1A\u90AE\u7BB1 \xB7 ${meta.webmailHost}` : "\u4F01\u4E1A\u5DE5\u4F5C\u90AE\u7BB1" })
            ] })
          ] }),
          /* @__PURE__ */ jsx("span", { className: "fmail-auth-pill", "data-tone": isMismatch ? "danger" : "warn", children: isAuthorizing ? "\u7B49\u5F85\u9A8C\u8BC1" : isMismatch ? "\u5F52\u5C5E\u4E0D\u4E00\u81F4" : isExpired ? "\u9700\u91CD\u65B0\u9A8C\u8BC1" : "\u672A\u8FDE\u63A5" })
        ] }),
        email ? /* @__PURE__ */ jsxs("div", { className: "fmail-auth-email-row", children: [
          /* @__PURE__ */ jsx("span", { children: email }),
          /* @__PURE__ */ jsx("span", { className: "fmail-auth-pill", children: "\u5DF2\u81EA\u52A8\u5339\u914D\u4F01\u4E1A\u8EAB\u4EFD" })
        ] }) : null,
        /* @__PURE__ */ jsx("p", { className: "fmail-auth-card-desc", children: description }),
        showActionButton ? /* @__PURE__ */ jsxs("div", { className: "fmail-auth-actions", children: [
          isAuthorizing ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-chat-btn", onClick: () => void store.cancelAuth(), children: "\u53D6\u6D88\u767B\u5F55" }) : !isHardUnavailable ? /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-chat-btn",
              "data-variant": "primary",
              disabled: submitting || snap.iamDenied,
              onClick: () => void handleStart(),
              children: submitting ? "\u6B63\u5728\u6253\u5F00\u767B\u5F55\u7A97\u53E3\u2026" : actionLabel
            }
          ) : null,
          !compact ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-chat-btn", onClick: () => store.openMailPanel?.(), children: "\u6253\u5F00\u5C0F\u539F\u90AE\u4EF6\u5DE5\u4F5C\u53F0" }) : null
        ] }) : null
      ]
    }
  );
}

// src/ui/MailChatCards.tsx
var React26 = __toESM(require("react"), 1);
var MAIL_TOOL_NAME_SET = /* @__PURE__ */ new Set([
  "forge_mail_status",
  "forge_mail_today",
  "forge_mail_search",
  "forge_mail_read_context",
  "forge_mail_briefing",
  "forge_mail_todos",
  "forge_mail_knowledge"
]);
var MAIL_AUTH_TURN_KEY = "forge-mail-auth";
var CARD_KIND_LABEL = {
  summary: "\u6458\u8981",
  decision: "\u51B3\u7B56",
  fact: "\u4E8B\u5B9E",
  process: "\u6D41\u7A0B",
  contact_note: "\u8054\u7CFB\u4EBA\u5907\u6CE8"
};
var TODO_PRIORITY_LABEL = {
  high: "\u9AD8\u4F18",
  normal: "\u666E\u901A",
  low: "\u4F4E\u4F18"
};
var RECALL_STATUS_LABEL = {
  recalled: "\u5DF2\u64A4\u56DE",
  recall_unverified: "\u64A4\u56DE\u5F85\u6838\u9A8C",
  failed: "\u64A4\u56DE\u5931\u8D25",
  failed_known: "\u64A4\u56DE\u5931\u8D25",
  pending_approval: "\u64A4\u56DE\u5F85\u786E\u8BA4",
  submitting: "\u64A4\u56DE\u4E2D",
  cancelled: "\u5DF2\u53D6\u6D88\u64A4\u56DE"
};
var MAIL_AUTH_CODES = /* @__PURE__ */ new Set([
  "MAIL_NOT_LOGGED_IN",
  "SESSION_EXPIRED",
  "MAIL_ACCOUNT_MISMATCH",
  "MAIL_AUTHORIZING",
  "MAIL_UNAVAILABLE"
]);
function eventDataOf(event) {
  if (!event || typeof event !== "object") return {};
  const data = event.data;
  return data && typeof data === "object" ? data : {};
}
function mailAuthMetaOf(meta) {
  if (!meta || typeof meta !== "object") return null;
  const obj = meta;
  if (obj.kind !== "mail-auth-required") return null;
  const code = typeof obj.code === "string" ? obj.code : "";
  if (code && !MAIL_AUTH_CODES.has(code)) return null;
  return {
    kind: "mail-auth-required",
    code: code || "MAIL_NOT_LOGGED_IN",
    reason: typeof obj.reason === "string" ? obj.reason : "initial",
    email: typeof obj.email === "string" ? obj.email : null,
    webmailHost: typeof obj.webmailHost === "string" ? obj.webmailHost : "",
    canStartAuth: obj.canStartAuth === true,
    message: typeof obj.message === "string" ? obj.message : ""
  };
}
function applyAuthTurnEvent(state, event) {
  const auth = mailAuthMetaOf(eventDataOf(event).meta);
  return auth === null ? state : { turn: state.turn, auth };
}
function createMailAuthTurnDefinition(onMailToolResult) {
  return {
    kind: MAIL_AUTH_TURN_KEY,
    match(event) {
      const data = eventDataOf(event);
      if (event?.type !== "tool/result") return null;
      const toolName = typeof data.toolName === "string" ? data.toolName : typeof data.name === "string" ? data.name : "";
      if (onMailToolResult && toolName && MAIL_TOOL_NAME_SET.has(toolName)) {
        onMailToolResult();
      }
      if (typeof data.turn !== "number" || !Number.isFinite(data.turn)) return null;
      return { id: String(data.turn), role: "start" };
    },
    start(_context, match) {
      return applyAuthTurnEvent({ turn: Number(eventDataOf(match.event).turn), auth: null }, match.event);
    },
    update(context, match) {
      return applyAuthTurnEvent(
        context.state ?? { turn: Number(eventDataOf(match.event).turn), auth: null },
        match.event
      );
    },
    buildLocationData(context, scope, previous) {
      if (scope !== "turn" || !context.state?.auth) return null;
      const value = { auth: context.state.auth };
      if (previous?.kind === "turn" && previous.turn === context.state.turn && previous.key === MAIL_AUTH_TURN_KEY && previous.value?.auth === value.auth) {
        return previous;
      }
      return { kind: "turn", turn: context.state.turn, key: MAIL_AUTH_TURN_KEY, value };
    }
  };
}
var mailAuthTurnDefinition = createMailAuthTurnDefinition();
function MailAuthTurnCard({ store, turn }) {
  const value = turn?.data && typeof turn.data.get === "function" ? turn.data.get(MAIL_AUTH_TURN_KEY) : null;
  const auth = mailAuthMetaOf(value?.auth);
  if (!auth) return null;
  return /* @__PURE__ */ jsx(MailAuthOnboardingCard, { store, meta: auth, showActionButton: true });
}
function metaFromBlock(block) {
  if (block?.meta && typeof block.meta === "object") return block.meta;
  if (Array.isArray(block?.content)) {
    for (const part of block.content) {
      if (part?.type === "text" && typeof part.text === "string") {
        try {
          const parsed = JSON.parse(part.text);
          if (parsed && typeof parsed === "object") return parsed;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}
function openRightPaneOrFallback(store, mode, messageId, folderId) {
  if (!messageId) return;
  const openedRight = store.openRightPane?.({
    mode,
    messageId,
    ...folderId ? { folderId } : {}
  });
  if (openedRight) return;
  if (typeof store.openRightPane === "function") return;
  store.requestNavigation?.(
    mode === "reply" ? { view: "mail", composeReplyMessageId: messageId } : { view: "mail", messageId, ...folderId ? { folderId } : {} }
  );
  store.openMailPanel?.();
}
function MailBriefingCard({ store, meta }) {
  const topActions = Array.isArray(meta.topActions) ? meta.topActions : [];
  const signals = Array.isArray(meta.signals) ? meta.signals : [];
  const promotedRiskCount = Number(meta.promotedRiskCount ?? 0);
  const reportDate = typeof meta.reportDate === "string" && meta.reportDate ? meta.reportDate : "";
  const batchSeq = Number(meta.batchSeq ?? 0);
  const [confirmingId, setConfirmingId] = React26.useState(null);
  const [busyId, setBusyId] = React26.useState(null);
  const [convertedIds, setConvertedIds] = React26.useState(() => /* @__PURE__ */ new Set());
  const [note, setNote] = React26.useState("");
  const handleConfirmTodo = async (act) => {
    const messageId = String(act.messageId ?? "");
    if (!messageId || busyId) return;
    setBusyId(messageId);
    setNote("");
    try {
      const level = String(act.level ?? "");
      const res = await store.apiFetch("/todos", {
        method: "POST",
        body: JSON.stringify({
          title: String(act.title ?? "\u8DDF\u8FDB\u6668\u62A5\u4E8B\u9879").slice(0, 180),
          messageId,
          priority: level === "P0" ? "high" : level === "P1" ? "normal" : "low",
          ...act.deadline ? { dueDate: String(act.deadline) } : {},
          provenance: "briefing"
        })
      });
      if (res.ok) {
        setConvertedIds((prev) => {
          const next = new Set(prev);
          next.add(messageId);
          return next;
        });
        setConfirmingId(null);
        setNote("\u5DF2\u8F6C\u4E3A\u5F85\u529E\u4E8B\u9879\u3002");
      } else {
        setNote("\u8F6C\u5F85\u529E\u5931\u8D25\uFF0C\u8BF7\u524D\u5F80\u5DE5\u4F5C\u53F0\u91CD\u8BD5\u3002");
      }
    } finally {
      setBusyId(null);
    }
  };
  return /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card", children: [
    /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-head", children: [
      /* @__PURE__ */ jsxs("h4", { className: "fmail-chat-card-title fmail-wb-card-title-row", children: [
        /* @__PURE__ */ jsx(IconBriefing, { size: 14 }),
        /* @__PURE__ */ jsx("span", { children: "\u90AE\u4EF6\u6668\u62A5\u6458\u8981" })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-actions", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-auth-pill", children: meta.persistedRunId ? `\u5F52\u6863\u6279\u6B21${reportDate ? ` \xB7 ${reportDate}` : ""}${batchSeq > 0 ? ` #${batchSeq}` : ""}` : "\u672C\u5730\u5373\u65F6\u6C47\u603B" }),
        promotedRiskCount > 0 ? /* @__PURE__ */ jsxs("span", { className: "fmail-auth-pill", "data-tone": "warn", children: [
          "\u98CE\u9669\u664B\u5347 ",
          promotedRiskCount
        ] }) : null,
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-chat-btn",
            onClick: () => {
              store.requestNavigation?.({ view: "today", openBriefing: true });
              store.openMailPanel?.();
            },
            children: "\u6253\u5F00\u6668\u62A5\u62BD\u5C49"
          }
        )
      ] })
    ] }),
    /* @__PURE__ */ jsx("p", { className: "fmail-chat-card-meta", children: String(meta.headline ?? "") }),
    signals.length > 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-chat-card-stats", children: signals.slice(0, 4).map((sig, idx) => /* @__PURE__ */ jsxs("span", { className: "fmail-auth-pill", children: [
      String(sig.label ?? sig.title ?? sig.kind ?? ""),
      sig.count !== void 0 ? ` ${String(sig.count)}` : ""
    ] }, `sig:${idx}`)) }) : null,
    topActions.length > 0 ? /* @__PURE__ */ jsx("ul", { className: "fmail-chat-list", role: "list", children: topActions.map((act, idx) => {
      const msgId = String(act.messageId ?? "");
      const folderId = typeof act.folderId === "string" ? act.folderId : void 0;
      const isConverted = Boolean(msgId && convertedIds.has(msgId));
      const isConfirming = Boolean(msgId && confirmingId === msgId);
      return /* @__PURE__ */ jsxs("li", { className: "fmail-chat-row-item", children: [
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-chat-row-btn",
            onClick: () => openRightPaneOrFallback(store, "read", msgId, folderId),
            children: [
              /* @__PURE__ */ jsx("span", { className: "fmail-chat-row-title", children: String(act.title ?? "") }),
              /* @__PURE__ */ jsx("span", { children: act.hasConflict ? "\u671F\u9650\u51B2\u7A81" : String(act.deadline ?? (act.level ? formatPriorityLabel(String(act.level)) : "")) })
            ]
          }
        ),
        msgId ? isConverted ? /* @__PURE__ */ jsx("span", { className: "fmail-auth-pill", children: "\u5DF2\u8F6C\u5F85\u529E" }) : isConfirming ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-chat-btn",
              "data-variant": "primary",
              disabled: busyId === msgId,
              onClick: () => void handleConfirmTodo(act),
              children: "\u786E\u8BA4\u8F6C\u5F85\u529E"
            }
          ),
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-chat-btn",
              disabled: busyId === msgId,
              onClick: () => setConfirmingId(null),
              children: "\u53D6\u6D88"
            }
          )
        ] }) : /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-chat-btn",
            onClick: () => setConfirmingId(msgId),
            children: "\u8F6C\u5F85\u529E"
          }
        ) : null
      ] }, msgId || idx);
    }) }) : null,
    note ? /* @__PURE__ */ jsx("p", { className: "fmail-chat-card-meta", role: "status", children: note }) : null
  ] });
}
function formatEntityLookupFact(data) {
  const parts = [
    data.title ?? data.name ?? data.subject,
    data.status ?? data.state,
    data.owner ?? data.assignee
  ].filter((v) => typeof v === "string" && v.trim() !== "").map((v) => String(v).trim());
  return parts.length > 0 ? parts.join(" \xB7 ") : "\u5DF2\u67E5\u5230\u5173\u8054\u8BB0\u5F55\uFF08\u53EA\u8BFB\uFF09\u3002";
}
function MailContextCard({ store, meta }) {
  const messageId = typeof meta.messageId === "string" ? meta.messageId : "";
  const folderId = typeof meta.folderId === "string" ? meta.folderId : void 0;
  const entities = Array.isArray(meta.entities) ? meta.entities : [];
  const peers = meta.peers && typeof meta.peers === "object" ? meta.peers : {};
  const visibleEntities = entities.filter((ent) => ent.kind === "dop_req" ? peers.dop === true : ent.kind === "gitee_ref" ? peers.gitee === true : false);
  const [savingDraft, setSavingDraft] = React26.useState(false);
  const [savedDraft, setSavedDraft] = React26.useState(false);
  const [lookupBusyKey, setLookupBusyKey] = React26.useState(null);
  const [lookupFacts, setLookupFacts] = React26.useState({});
  const [note, setNote] = React26.useState("");
  const handleSaveKnowledgeDraft = async () => {
    if (!messageId || savingDraft || savedDraft) return;
    setSavingDraft(true);
    setNote("");
    try {
      const res = await store.apiFetch("/knowledge/from-message", {
        method: "POST",
        body: JSON.stringify({ messageId, kind: "summary" })
      });
      if (res.ok) {
        setSavedDraft(true);
        setNote("\u5DF2\u5B58\u4E3A\u77E5\u8BC6\u5361\u7247\u8349\u7A3F\uFF08\u786E\u8BA4\u540E\u8FDB\u5165\u68C0\u7D22\uFF09\u3002");
      } else {
        setNote("\u4FDD\u5B58\u77E5\u8BC6\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u524D\u5F80\u5DE5\u4F5C\u53F0\u91CD\u8BD5\u3002");
      }
    } finally {
      setSavingDraft(false);
    }
  };
  const handleLookupEntity = async (ent, key) => {
    if (!messageId || lookupBusyKey) return;
    setLookupBusyKey(key);
    setNote("");
    try {
      const res = ent.kind === "dop_req" ? await store.apiFetch("/entities/dop/lookup", {
        method: "POST",
        body: JSON.stringify({ messageId, reqId: String(ent.value ?? "") })
      }) : await store.apiFetch("/entities/gitee/lookup", {
        method: "POST",
        body: JSON.stringify({ messageId, repo: ent.repo, number: ent.number, kind: "auto" })
      });
      if (res.ok) {
        setLookupFacts((prev) => ({ ...prev, [key]: formatEntityLookupFact(res.data) }));
      } else {
        setNote("\u5173\u8054\u6761\u76EE\u67E5\u8BE2\u6682\u4E0D\u53EF\u7528\u3002");
      }
    } finally {
      setLookupBusyKey(null);
    }
  };
  return /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card", children: [
    /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-head", children: [
      /* @__PURE__ */ jsx("h4", { className: "fmail-chat-card-title", children: String(meta.subject || "\u90AE\u4EF6\u4E0A\u4E0B\u6587") }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-actions", children: [
        messageId ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-chat-btn",
              disabled: savingDraft || savedDraft,
              onClick: () => void handleSaveKnowledgeDraft(),
              children: savedDraft ? "\u5DF2\u5B58\u4E3A\u8349\u7A3F" : savingDraft ? "\u4FDD\u5B58\u4E2D\u2026" : "\u5B58\u4E3A\u77E5\u8BC6\u8349\u7A3F"
            }
          ),
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-chat-btn",
              onClick: () => openRightPaneOrFallback(store, "reply", messageId, folderId),
              children: "\u8D77\u8349\u56DE\u590D"
            }
          )
        ] }) : null,
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-chat-btn",
            onClick: () => openRightPaneOrFallback(store, "read", messageId, folderId),
            children: "\u67E5\u770B\u539F\u90AE\u4EF6"
          }
        )
      ] })
    ] }),
    /* @__PURE__ */ jsxs("p", { className: "fmail-chat-card-meta", children: [
      "\u5171 ",
      Number(meta.messageCount ?? 1),
      " \u5C01",
      meta.replied === true ? " \xB7 \u5DF2\u56DE\u590D" : "",
      Number(meta.attachmentCount ?? 0) > 0 ? ` \xB7 \u9644\u4EF6 ${Number(meta.attachmentCount)}` : "",
      meta.recallStatus ? ` \xB7 ${RECALL_STATUS_LABEL[String(meta.recallStatus)] ?? "\u64A4\u56DE\u5904\u7406\u4E2D"}` : "",
      meta.snippetOnly === true ? " \xB7 \u4EC5\u6458\u8981\uFF08\u672A\u6C34\u5408\u5168\u6587\uFF09" : "",
      meta.truncated ? " \xB7 \u6B63\u6587\u5DF2\u6309\u5B89\u5168\u9884\u7B97\u622A\u65AD" : ""
    ] }),
    meta.senderDomain && typeof meta.senderDomain === "object" || visibleEntities.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-actions", children: [
      meta.senderDomain && typeof meta.senderDomain === "object" ? /* @__PURE__ */ jsx(
        "span",
        {
          className: "fmail-auth-pill",
          "data-tone": meta.senderDomain.scope === "external" ? "warn" : void 0,
          children: String(meta.senderDomain.label ?? "")
        }
      ) : null,
      visibleEntities.map((ent, idx) => {
        const key = `${String(ent.kind ?? "ent")}:${String(ent.value ?? idx)}`;
        return /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-chat-pill-btn",
            disabled: lookupBusyKey === key,
            onClick: () => void handleLookupEntity(ent, key),
            children: String(ent.value ?? ent.label ?? "")
          },
          key
        );
      })
    ] }) : null,
    Object.keys(lookupFacts).length > 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-chat-card-meta", role: "status", children: Object.entries(lookupFacts).map(([key, fact]) => /* @__PURE__ */ jsx("div", { children: fact }, key)) }) : null,
    note ? /* @__PURE__ */ jsx("p", { className: "fmail-chat-card-meta", role: "status", children: note }) : null
  ] });
}
function MailToolViewCard({ store, block, phase = "result", showLoginButton = true }) {
  if (phase !== "result") {
    return /* @__PURE__ */ jsx("div", { className: "fmail-chat-card", children: /* @__PURE__ */ jsx("p", { className: "fmail-chat-card-meta", children: "\u6B63\u5728\u67E5\u8BE2\u5C0F\u539F\u90AE\u4EF6\u2026" }) });
  }
  const meta = metaFromBlock(block);
  if (!meta) return null;
  const authMeta = mailAuthMetaOf(meta);
  if (authMeta) {
    return /* @__PURE__ */ jsx(MailAuthOnboardingCard, { store, meta: authMeta, showActionButton: showLoginButton });
  }
  const navigateMail = (item) => {
    const id = item.messageId ?? item.id ?? "";
    const folderId = item.messageFolderId ?? item.folderId;
    openRightPaneOrFallback(store, "read", id, folderId);
  };
  if (meta.kind === "mail-error") {
    return /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card", children: [
      /* @__PURE__ */ jsxs("h4", { className: "fmail-chat-card-title fmail-wb-card-title-row", children: [
        /* @__PURE__ */ jsx(IconMail, { size: 14 }),
        /* @__PURE__ */ jsx("span", { children: "\u5C0F\u539F\u90AE\u4EF6" })
      ] }),
      /* @__PURE__ */ jsx("p", { className: "fmail-chat-card-note", children: String(meta.message ?? "\u8BF7\u6C42\u672A\u5B8C\u6210") })
    ] });
  }
  if (meta.kind === "mail-status") {
    return /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-head", children: [
        /* @__PURE__ */ jsxs("h4", { className: "fmail-chat-card-title fmail-wb-card-title-row", children: [
          /* @__PURE__ */ jsx(IconMail, { size: 14 }),
          /* @__PURE__ */ jsx("span", { children: "\u5C0F\u539F\u90AE\u4EF6\u72B6\u6001" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-actions", children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-auth-pill", children: "\u5DF2\u8FDE\u63A5" }),
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-chat-btn",
              onClick: () => {
                store.requestNavigation?.({ view: "mail" });
                store.openMailPanel?.();
              },
              children: "\u6253\u5F00\u5DE5\u4F5C\u53F0"
            }
          )
        ] })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-stats", children: [
        /* @__PURE__ */ jsx("span", { children: String(meta.email ?? "") }),
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-chat-pill-btn",
            onClick: () => {
              store.requestNavigation?.({ view: "mail" });
              store.openMailPanel?.();
            },
            children: [
              "\u672A\u8BFB ",
              Number(meta.unreadClean ?? 0)
            ]
          }
        ),
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-chat-pill-btn",
            onClick: () => {
              store.requestNavigation?.({ view: "mail", openDrafts: true });
              store.openMailPanel?.();
            },
            children: [
              "\u8349\u7A3F ",
              Number(meta.activeDrafts ?? 0)
            ]
          }
        ),
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-chat-pill-btn",
            onClick: () => {
              store.requestNavigation?.({ view: "mail", openDrafts: true });
              store.openMailPanel?.();
            },
            children: [
              "\u5F85\u53D1 ",
              Number(meta.pendingSends ?? 0)
            ]
          }
        ),
        Number(meta.outstandingCommitments ?? 0) > 0 ? /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-chat-pill-btn",
            onClick: () => {
              store.requestNavigation?.({ view: "today", todaySubTab: "waiting" });
              store.openMailPanel?.();
            },
            children: [
              "\u7B49\u5F85\u56DE\u6267 ",
              Number(meta.outstandingCommitments)
            ]
          }
        ) : null
      ] })
    ] });
  }
  if (meta.kind === "mail-search") {
    const mailItems = Array.isArray(meta.items) ? meta.items : [];
    const todoItems = Array.isArray(meta.todoItems) ? meta.todoItems : [];
    const knowledgeItems = Array.isArray(meta.knowledgeItems) ? meta.knowledgeItems : [];
    const mailCount = Number(meta.mailCount ?? mailItems.length);
    const todoCount = Number(meta.todoCount ?? todoItems.length);
    const knowledgeCount = Number(meta.knowledgeCount ?? knowledgeItems.length);
    const hasAny = mailItems.length > 0 || todoItems.length > 0 || knowledgeItems.length > 0 || mailCount > 0 || todoCount > 0 || knowledgeCount > 0;
    return /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-head", children: [
        /* @__PURE__ */ jsxs("h4", { className: "fmail-chat-card-title fmail-wb-card-title-row", children: [
          /* @__PURE__ */ jsx(IconSearch, { size: 14 }),
          /* @__PURE__ */ jsxs("span", { children: [
            "\u90AE\u4EF6\u68C0\u7D22\uFF08",
            String(meta.q || "\u5168\u90E8"),
            "\uFF09"
          ] })
        ] }),
        /* @__PURE__ */ jsx("div", { className: "fmail-chat-card-actions", children: /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-chat-btn",
            onClick: () => {
              store.requestNavigation?.({ view: "mail" });
              store.openMailPanel?.();
            },
            children: "\u6253\u5F00\u5DE5\u4F5C\u53F0"
          }
        ) })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-stats", children: [
        /* @__PURE__ */ jsxs("span", { children: [
          "\u90AE\u4EF6 ",
          mailCount
        ] }),
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-chat-pill-btn",
            onClick: () => {
              store.requestNavigation?.({ view: "todos" });
              store.openMailPanel?.();
            },
            children: [
              "\u5F85\u529E ",
              todoCount
            ]
          }
        ),
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-chat-pill-btn",
            onClick: () => {
              store.requestNavigation?.({ view: "knowledge" });
              store.openMailPanel?.();
            },
            children: [
              "\u77E5\u8BC6 ",
              knowledgeCount
            ]
          }
        )
      ] }),
      !hasAny ? /* @__PURE__ */ jsx("p", { className: "fmail-chat-card-meta", children: "\u6682\u65E0\u5339\u914D\u90AE\u4EF6\u3001\u5F85\u529E\u6216\u77E5\u8BC6\u5361\u7247" }) : null,
      mailItems.length > 0 ? /* @__PURE__ */ jsx("ul", { className: "fmail-chat-list", role: "list", children: mailItems.map((item, idx) => /* @__PURE__ */ jsxs("li", { className: "fmail-chat-row-item", children: [
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-chat-row-btn",
            onClick: () => navigateMail(item),
            children: [
              /* @__PURE__ */ jsx("span", { className: "fmail-chat-row-title", children: String(item.subject ?? "\uFF08\u65E0\u4E3B\u9898\uFF09") }),
              /* @__PURE__ */ jsx("span", { children: formatPriorityLabel(typeof item.priority === "string" ? item.priority : void 0) })
            ]
          }
        ),
        item.id ? /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-chat-btn",
            onClick: () => openRightPaneOrFallback(store, "reply", String(item.id), typeof item.folderId === "string" ? item.folderId : void 0),
            children: "\u8D77\u8349\u56DE\u590D"
          }
        ) : null
      ] }, String(item.id ?? idx))) }) : null,
      todoItems.length > 0 ? /* @__PURE__ */ jsx("ul", { className: "fmail-chat-list", role: "list", "aria-label": "\u5339\u914D\u5F85\u529E", children: todoItems.map((item, idx) => /* @__PURE__ */ jsx("li", { className: "fmail-chat-row-item", children: /* @__PURE__ */ jsxs(
        "button",
        {
          type: "button",
          className: "fmail-chat-row-btn",
          onClick: () => {
            store.requestNavigation?.({ view: "todos" });
            store.openMailPanel?.();
          },
          children: [
            /* @__PURE__ */ jsxs("span", { className: "fmail-chat-row-title", children: [
              "\u5F85\u529E\uFF1A",
              String(item.title ?? "")
            ] }),
            /* @__PURE__ */ jsx("span", { children: item.waitingOn ? `\u7B49\u5F85 ${String(item.waitingOn)}` : String(item.dueDate ?? TODO_PRIORITY_LABEL[String(item.priority ?? "")] ?? "") })
          ]
        }
      ) }, `todo:${String(item.id ?? idx)}`)) }) : null,
      knowledgeItems.length > 0 ? /* @__PURE__ */ jsx("ul", { className: "fmail-chat-list", role: "list", "aria-label": "\u5339\u914D\u77E5\u8BC6", children: knowledgeItems.map((card, idx) => /* @__PURE__ */ jsx("li", { className: "fmail-chat-row-item", children: /* @__PURE__ */ jsxs(
        "button",
        {
          type: "button",
          className: "fmail-chat-row-btn",
          onClick: () => {
            store.requestNavigation?.({ view: "knowledge" });
            store.openMailPanel?.();
          },
          children: [
            /* @__PURE__ */ jsxs("span", { className: "fmail-chat-row-title", children: [
              "\u77E5\u8BC6\uFF1A",
              String(card.title ?? "")
            ] }),
            /* @__PURE__ */ jsx("span", { children: CARD_KIND_LABEL[String(card.kind ?? "")] ?? String(card.kind ?? "") })
          ]
        }
      ) }, `kb:${String(card.id ?? idx)}`)) }) : null
    ] });
  }
  if (meta.kind === "mail-today") {
    const items = Array.isArray(meta.items) ? meta.items : [];
    const viewCounts = meta.viewCounts && typeof meta.viewCounts === "object" ? meta.viewCounts : null;
    const outstandingList = Array.isArray(meta.outstandingCommitments) ? meta.outstandingCommitments : [];
    const outstandingCount = Number(meta.counts?.outstandingCommitments ?? outstandingList.length);
    return /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-head", children: [
        /* @__PURE__ */ jsxs("h4", { className: "fmail-chat-card-title fmail-wb-card-title-row", children: [
          /* @__PURE__ */ jsx(IconSunFocus, { size: 14 }),
          /* @__PURE__ */ jsx("span", { children: "\u4ECA\u65E5\u805A\u7126\u90AE\u4EF6" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-actions", children: [
          viewCounts ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-chat-pill-btn",
                onClick: () => {
                  store.requestNavigation?.({ view: "today", todaySubTab: "today" });
                  store.openMailPanel?.();
                },
                children: [
                  "\u4ECA\u5929 ",
                  Number(viewCounts.today ?? 0)
                ]
              }
            ),
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-chat-pill-btn",
                onClick: () => {
                  store.requestNavigation?.({ view: "today", todaySubTab: "waiting" });
                  store.openMailPanel?.();
                },
                children: [
                  "\u7B49\u5F85 ",
                  Number(viewCounts.waiting ?? outstandingCount)
                ]
              }
            ),
            /* @__PURE__ */ jsxs(
              "button",
              {
                type: "button",
                className: "fmail-chat-pill-btn",
                onClick: () => {
                  store.requestNavigation?.({ view: "today", todaySubTab: "following" });
                  store.openMailPanel?.();
                },
                children: [
                  "\u8DDF\u8E2A ",
                  Number(viewCounts.following ?? 0)
                ]
              }
            )
          ] }) : outstandingCount > 0 ? /* @__PURE__ */ jsxs(
            "button",
            {
              type: "button",
              className: "fmail-chat-pill-btn",
              onClick: () => {
                store.requestNavigation?.({ view: "today", todaySubTab: "waiting" });
                store.openMailPanel?.();
              },
              children: [
                "\u7B49\u5F85\u56DE\u6267 ",
                outstandingCount
              ]
            }
          ) : null,
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-chat-btn",
              onClick: () => {
                store.requestNavigation?.({ view: "today" });
                store.openMailPanel?.();
              },
              children: "\u6253\u5F00\u5DE5\u4F5C\u53F0"
            }
          )
        ] })
      ] }),
      meta.headline ? /* @__PURE__ */ jsx("p", { className: "fmail-chat-card-meta", children: String(meta.headline) }) : null,
      items.length > 0 ? /* @__PURE__ */ jsx("ul", { className: "fmail-chat-list", role: "list", children: items.map((item, idx) => /* @__PURE__ */ jsxs("li", { className: "fmail-chat-row-item", children: [
        /* @__PURE__ */ jsxs(
          "button",
          {
            type: "button",
            className: "fmail-chat-row-btn",
            onClick: () => navigateMail(item),
            children: [
              /* @__PURE__ */ jsxs("span", { className: "fmail-chat-row-title", children: [
                String(item.subject ?? "\uFF08\u65E0\u4E3B\u9898\uFF09"),
                item.replied === true ? " \xB7 \u5DF2\u56DE\u590D" : ""
              ] }),
              /* @__PURE__ */ jsx("span", { children: formatPriorityLabel(typeof item.priority === "string" ? item.priority : void 0) })
            ]
          }
        ),
        item.id ? /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-chat-btn",
            onClick: () => openRightPaneOrFallback(store, "reply", String(item.id), typeof item.folderId === "string" ? item.folderId : void 0),
            children: "\u8D77\u8349\u56DE\u590D"
          }
        ) : null
      ] }, String(item.id ?? idx))) }) : /* @__PURE__ */ jsx("p", { className: "fmail-chat-card-meta", children: "\u6682\u65E0\u5339\u914D\u90AE\u4EF6" }),
      outstandingList.length > 0 ? /* @__PURE__ */ jsx("ul", { className: "fmail-chat-list", role: "list", "aria-label": "\u7B49\u5F85\u56DE\u6267\u6D3E\u5355", children: outstandingList.map((c, idx) => /* @__PURE__ */ jsx("li", { className: "fmail-chat-row-item", children: /* @__PURE__ */ jsxs(
        "button",
        {
          type: "button",
          className: "fmail-chat-row-btn",
          onClick: () => {
            store.requestNavigation?.({ view: "today", todaySubTab: "waiting" });
            store.openMailPanel?.();
          },
          children: [
            /* @__PURE__ */ jsxs("span", { className: "fmail-chat-row-title", children: [
              "\u6D3E\u5355\uFF1A",
              String(c.title ?? "")
            ] }),
            /* @__PURE__ */ jsx("span", { children: c.deadlineDate ? `\u622A\u6B62 ${String(c.deadlineDate)}` : "\u5F85\u56DE\u6267" })
          ]
        }
      ) }, `cm:${String(c.id ?? idx)}`)) }) : null
    ] });
  }
  if (meta.kind === "mail-briefing") {
    return /* @__PURE__ */ jsx(MailBriefingCard, { store, meta });
  }
  if (meta.kind === "mail-todos") {
    const items = Array.isArray(meta.items) ? meta.items : [];
    const BUCKET_LABEL = { today: "\u4ECA\u5929", waiting: "\u7B49\u5F85\u4E2D", following: "\u6301\u7EED\u8DDF\u8E2A" };
    return /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-head", children: [
        /* @__PURE__ */ jsxs("h4", { className: "fmail-chat-card-title fmail-wb-card-title-row", children: [
          /* @__PURE__ */ jsx(IconCheckCircle, { size: 14 }),
          /* @__PURE__ */ jsxs("span", { children: [
            "\u90AE\u4EF6\u5F85\u529E\uFF08",
            Number(meta.total ?? items.length),
            "\uFF09"
          ] })
        ] }),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-chat-btn",
            onClick: () => {
              store.requestNavigation?.({ view: "todos" });
              store.openMailPanel?.();
            },
            children: "\u7BA1\u7406\u5F85\u529E"
          }
        )
      ] }),
      items.length > 0 ? /* @__PURE__ */ jsx("ul", { className: "fmail-chat-list", role: "list", children: items.map((item, idx) => /* @__PURE__ */ jsxs("li", { className: "fmail-chat-row-item", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-chat-row-btn", children: [
          /* @__PURE__ */ jsxs("span", { className: "fmail-chat-row-title", children: [
            String(item.title ?? ""),
            item.lifecycleBucket ? ` \xB7 ${BUCKET_LABEL[String(item.lifecycleBucket)] ?? String(item.lifecycleBucket)}` : "",
            item.waitingOn ? `\uFF08\u7B49\u5F85 ${String(item.waitingOn)}\uFF09` : ""
          ] }),
          /* @__PURE__ */ jsx("span", { children: String(item.dueDate ?? TODO_PRIORITY_LABEL[String(item.priority ?? "")] ?? "") })
        ] }),
        item.messageId ? /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-chat-btn",
            onClick: () => navigateMail(item),
            children: "\u67E5\u770B\u539F\u90AE\u4EF6"
          }
        ) : null
      ] }, String(item.id ?? idx))) }) : /* @__PURE__ */ jsx("p", { className: "fmail-chat-card-meta", children: "\u6682\u65E0\u5F85\u529E\u9879" })
    ] });
  }
  if (meta.kind === "mail-knowledge") {
    const cards = Array.isArray(meta.cards) ? meta.cards : [];
    const templates = Array.isArray(meta.templates) ? meta.templates : [];
    return /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-head", children: [
        /* @__PURE__ */ jsxs("h4", { className: "fmail-chat-card-title fmail-wb-card-title-row", children: [
          /* @__PURE__ */ jsx(IconCard, { size: 14 }),
          /* @__PURE__ */ jsxs("span", { children: [
            "\u77E5\u8BC6\u5361\u7247\uFF08",
            Number(meta.cardCount ?? cards.length),
            "\uFF09"
          ] })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-chat-card-actions", children: [
          /* @__PURE__ */ jsxs("span", { className: "fmail-chat-card-meta", children: [
            "\u89C4\u5219 ",
            Number(meta.ruleCount ?? 0),
            " \u6761"
          ] }),
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-chat-btn",
              onClick: () => {
                store.requestNavigation?.({ view: "knowledge" });
                store.openMailPanel?.();
              },
              children: "\u6253\u5F00\u77E5\u8BC6\u5E93"
            }
          )
        ] })
      ] }),
      cards.length > 0 ? /* @__PURE__ */ jsx("ul", { className: "fmail-chat-list", role: "list", children: cards.map((card, idx) => /* @__PURE__ */ jsx("li", { className: "fmail-chat-row-item", children: /* @__PURE__ */ jsxs(
        "button",
        {
          type: "button",
          className: "fmail-chat-row-btn",
          onClick: () => {
            store.requestNavigation?.({ view: "knowledge" });
            store.openMailPanel?.();
          },
          children: [
            /* @__PURE__ */ jsxs("span", { className: "fmail-chat-row-title", children: [
              String(card.title ?? ""),
              Array.isArray(card.tags) && card.tags.length > 0 ? ` \xB7 ${card.tags.slice(0, 2).map((t) => `#${String(t)}`).join(" ")}` : ""
            ] }),
            /* @__PURE__ */ jsx("span", { children: CARD_KIND_LABEL[String(card.kind ?? "")] ?? String(card.kind ?? "") })
          ]
        }
      ) }, String(card.id ?? idx))) }) : /* @__PURE__ */ jsx("p", { className: "fmail-chat-card-meta", children: "\u6682\u65E0\u5DF2\u786E\u8BA4\u77E5\u8BC6\u5361\u7247" }),
      templates.length > 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-chat-card-stats", children: templates.slice(0, 4).map((tpl, idx) => /* @__PURE__ */ jsxs("span", { className: "fmail-auth-pill", children: [
        "\u6A21\u677F\uFF1A",
        String(tpl.name ?? "")
      ] }, `tpl:${String(tpl.id ?? idx)}`)) }) : null
    ] });
  }
  if (meta.kind === "mail-context") {
    return /* @__PURE__ */ jsx(MailContextCard, { store, meta });
  }
  return null;
}

// src/ui/MailComposerDock.tsx
var React27 = __toESM(require("react"), 1);
function MailComposerDock({ store }) {
  const [snap, setSnap] = React27.useState(() => store.getSnapshot());
  React27.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  const isConnected = !snap.iamDenied && snap.bootstrap?.auth?.state === "connected";
  const relay = snap.relayBanner ?? null;
  const linked = snap.linkedContext ?? null;
  if (!isConnected || !relay && !linked) return null;
  const relayWarn = Boolean(
    relay && (relay.state === "sent_unknown" || relay.kind === "confirmation" || relay.state === "pending_confirmation")
  );
  const safeTone = linked?.spamState === "spam" ? "danger" : linked?.spamState === "unknown" ? "warn" : "ok";
  return /* @__PURE__ */ jsxs("div", { className: "fmail-composer-dock", "data-testid": "fmail-composer-dock", children: [
    relay ? /* @__PURE__ */ jsx("span", { className: "fmail-dock-chip", "data-tone": relayWarn ? "warn" : void 0, children: /* @__PURE__ */ jsxs(
      "button",
      {
        type: "button",
        className: "fmail-dock-chip-btn",
        onClick: () => {
          store.requestNavigation?.(
            relay.kind === "confirmation" && relay.draftId ? { view: "mail", draftId: relay.draftId } : { view: "mail", openDrafts: true }
          );
          store.openMailPanel?.();
        },
        children: [
          /* @__PURE__ */ jsx(IconMail, { size: 12 }),
          /* @__PURE__ */ jsx("span", { children: relay.label })
        ]
      }
    ) }) : null,
    linked ? /* @__PURE__ */ jsxs("span", { className: "fmail-dock-chip", "data-testid": "fmail-linked-context-chip", children: [
      /* @__PURE__ */ jsx(
        "span",
        {
          className: "fmail-dock-safe-dot",
          "data-tone": safeTone,
          "aria-hidden": "true"
        }
      ),
      /* @__PURE__ */ jsx(
        "button",
        {
          type: "button",
          className: "fmail-dock-chip-btn",
          title: linked.subject || "\u5173\u8054\u90AE\u4EF6",
          onClick: () => {
            const opened = store.openRightPane?.({
              mode: "read",
              messageId: linked.messageId,
              ...linked.folderId ? { folderId: linked.folderId } : {}
            });
            if (!opened) {
              store.requestNavigation?.({
                view: "mail",
                messageId: linked.messageId,
                ...linked.folderId ? { folderId: linked.folderId } : {}
              });
              store.openMailPanel?.();
            }
          },
          children: /* @__PURE__ */ jsxs("span", { children: [
            "\u5173\u8054\uFF1A",
            linked.subject || "\u672A\u547D\u540D\u90AE\u4EF6"
          ] })
        }
      ),
      /* @__PURE__ */ jsx(
        "button",
        {
          type: "button",
          className: "fmail-dock-chip-remove",
          "aria-label": "\u79FB\u9664\u5173\u8054\u90AE\u4EF6",
          title: "\u79FB\u9664\u5173\u8054\u90AE\u4EF6",
          onClick: () => store.clearLinkedContext?.(),
          children: /* @__PURE__ */ jsx(IconX, { size: 11 })
        }
      )
    ] }) : null
  ] });
}

// src/ui/MailRightPane.tsx
var React28 = __toESM(require("react"), 1);
function formatSender(detail) {
  const name = detail.from?.name?.trim();
  const email = detail.from?.email?.trim();
  if (name && email && name !== email) return `${name} <${email}>`;
  return name || email || "\u672A\u77E5\u53D1\u4EF6\u4EBA";
}
function formatTime(iso) {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return new Date(ts).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}
function bodyTextOf(detail) {
  if (detail.bodyView.kind === "text") return detail.bodyView.text || "\uFF08\u65E0\u6B63\u6587\u5185\u5BB9\uFF09";
  return detail.bodyView.sanitizedHtml.replace(/<style[\s\S]*?<\/style>/giu, " ").replace(/<script[\s\S]*?<\/script>/giu, " ").replace(/<br\s*\/?>/giu, "\n").replace(/<\/(?:p|div|li|tr|h[1-6])>/giu, "\n").replace(/<[^>]+>/gu, "").replace(/&nbsp;/gu, " ").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&amp;/gu, "&").replace(/\n{3,}/gu, "\n\n").trim() || "\uFF08\u65E0\u6B63\u6587\u5185\u5BB9\uFF09";
}
function makeKey(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}
function MailRightPane({ store }) {
  const [snap, setSnap] = React28.useState(() => store.getSnapshot());
  const [detail, setDetail] = React28.useState(null);
  const [loading, setLoading] = React28.useState(false);
  const [errorText, setErrorText] = React28.useState("");
  const [replyOpen, setReplyOpen] = React28.useState(false);
  const [replyDraft, setReplyDraft] = React28.useState(null);
  const [replyText, setReplyText] = React28.useState("");
  const [saving, setSaving] = React28.useState(false);
  const [submitting, setSubmitting] = React28.useState(false);
  const [notice, setNotice] = React28.useState("");
  const [noticeTone, setNoticeTone] = React28.useState("idle");
  const [confirmation, setConfirmation] = React28.useState(null);
  const reqSeqRef = React28.useRef(0);
  const replyBaseQuoteRef = React28.useRef("");
  const replyTextareaRef = React28.useRef(null);
  const mountedRef = React28.useRef(true);
  React28.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  React28.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  const target = snap.rightPaneTarget ?? null;
  const isConnected = !snap.iamDenied && snap.bootstrap?.auth?.state === "connected";
  const loadMessage = React28.useCallback(async (messageId, openReply) => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorText("");
    setDetail(null);
    setReplyDraft(null);
    setReplyText("");
    replyBaseQuoteRef.current = "";
    setConfirmation(null);
    setNotice("");
    setReplyOpen(openReply);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(messageId)}`);
      if (!mountedRef.current || seq !== reqSeqRef.current) return;
      if (res.ok) {
        setDetail(res.data);
      } else {
        setErrorText(res.code === "NOT_FOUND" ? "\u672A\u627E\u5230\u6307\u5B9A\u90AE\u4EF6\u3002" : "\u52A0\u8F7D\u90AE\u4EF6\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
      }
    } finally {
      if (mountedRef.current && seq === reqSeqRef.current) setLoading(false);
    }
  }, [store]);
  React28.useEffect(() => {
    if (!isConnected || !target?.messageId) {
      reqSeqRef.current += 1;
      setDetail(null);
      setErrorText("");
      setLoading(false);
      setReplyOpen(false);
      setReplyDraft(null);
      replyBaseQuoteRef.current = "";
      setConfirmation(null);
      return;
    }
    void loadMessage(target.messageId, target.mode === "reply");
  }, [isConnected, loadMessage, target?.messageId, target?.mode]);
  React28.useEffect(() => {
    if (replyOpen && detail && detail.spamState !== "spam") {
      replyTextareaRef.current?.focus();
    }
  }, [detail, replyOpen]);
  const ensureReplyDraft = async () => {
    if (!detail) return null;
    if (replyDraft) return replyDraft;
    const createRes = await store.apiFetch("/drafts", {
      method: "POST",
      body: JSON.stringify({
        kind: "reply",
        sourceMessageId: detail.id,
        to: [],
        cc: [],
        bcc: [],
        subject: "",
        text: ""
      })
    });
    if (!createRes.ok) {
      setNotice("\u521B\u5EFA\u56DE\u590D\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
      setNoticeTone("error");
      return null;
    }
    const getRes = await store.apiFetch(`/drafts/${encodeURIComponent(createRes.data.draftId)}`);
    if (!getRes.ok) {
      setNotice("\u52A0\u8F7D\u56DE\u590D\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
      setNoticeTone("error");
      return null;
    }
    replyBaseQuoteRef.current = getRes.data.text;
    setReplyDraft(getRes.data);
    return getRes.data;
  };
  const handleSaveReplyDraft = async (options) => {
    if (!detail || saving) return null;
    setSaving(true);
    setNotice("");
    try {
      const base = await ensureReplyDraft();
      if (!base) return null;
      const baseQuote = replyBaseQuoteRef.current;
      const mergedText = replyText.trim() ? baseQuote ? `${replyText}

${baseQuote}`.trimEnd() : replyText.trimEnd() : baseQuote;
      const patchRes = await store.apiFetch(`/drafts/${encodeURIComponent(base.draftId)}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedRevision: base.revision,
          patch: {
            to: base.to,
            cc: base.cc,
            bcc: base.bcc,
            subject: base.subject,
            text: mergedText
          }
        })
      });
      if (!patchRes.ok) {
        setNotice(patchRes.code === "STALE_REVISION" ? "\u8349\u7A3F\u5DF2\u5728\u522B\u5904\u66F4\u65B0\uFF0C\u8BF7\u524D\u5F80\u5DE5\u4F5C\u53F0\u7EE7\u7EED\u7F16\u8F91\u3002" : "\u4FDD\u5B58\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
        setNoticeTone("error");
        return null;
      }
      setReplyDraft(patchRes.data);
      if (!options?.silent) {
        setNotice("\u5DF2\u4FDD\u5B58\u56DE\u590D\u8349\u7A3F\uFF08\u672A\u53D1\u9001\uFF09\u3002");
        setNoticeTone("ok");
        store.announce("\u5DF2\u4FDD\u5B58\u56DE\u590D\u8349\u7A3F");
      }
      return patchRes.data;
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };
  const handleSendReply = async () => {
    if (!detail || submitting || detail.spamState === "spam") return;
    if (!replyText.trim()) {
      setNotice("\u8BF7\u5148\u586B\u5199\u56DE\u590D\u5185\u5BB9\u3002");
      setNoticeTone("error");
      return;
    }
    setSubmitting(true);
    setNotice("");
    try {
      const saved = await handleSaveReplyDraft({ silent: true });
      if (!saved) return;
      const sendRes = await store.apiFetch(`/drafts/${encodeURIComponent(saved.draftId)}/send`, {
        method: "POST",
        body: JSON.stringify({
          expectedRevision: saved.revision,
          expectedDigest: saved.draftDigest,
          idempotencyKey: makeKey("rp_idk")
        })
      });
      if (!sendRes.ok) {
        setNotice(
          sendRes.code === "DLP_BLOCKED" ? "\u5185\u5BB9\u547D\u4E2D\u963B\u65AD\u89C4\u5219\uFF0C\u65E0\u6CD5\u53D1\u9001\u3002" : sendRes.code === "SAFETY_UNAVAILABLE" ? "\u5B89\u5168\u68C0\u67E5\u6682\u4E0D\u53EF\u7528\uFF0C\u5DF2\u963B\u65AD\u53D1\u9001\u3002" : "\u53D1\u8D77\u53D1\u9001\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u5185\u5BB9\u540E\u91CD\u8BD5\u3002"
        );
        setNoticeTone("error");
        return;
      }
      if (sendRes.data.kind === "confirmation") {
        setConfirmation({
          confirmationId: sendRes.data.confirmationId,
          challenges: sendRes.data.challenges,
          digest: saved.draftDigest
        });
      } else {
        setConfirmation(null);
        setReplyText("");
        setReplyDraft(null);
        replyBaseQuoteRef.current = "";
        setReplyOpen(false);
        setNotice("\u5DF2\u63D0\u4EA4\u53D1\u9001\uFF08\u53EF\u5728\u5DE5\u4F5C\u53F0\u64A4\u9500\u7A97\u53E3\u5185\u53D6\u6D88\uFF09\u3002");
        setNoticeTone("ok");
        store.announce("\u5DF2\u63D0\u4EA4\u56DE\u590D\u53D1\u9001");
        void store.refreshBootstrap();
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };
  const handleConfirmSend = async () => {
    if (!confirmation || submitting) return;
    setSubmitting(true);
    try {
      const res = await store.apiFetch(
        `/confirmations/${encodeURIComponent(confirmation.confirmationId)}/confirm`,
        {
          method: "POST",
          body: JSON.stringify({
            expectedDigest: confirmation.digest,
            idempotencyKey: makeKey("rp_cnf")
          })
        }
      );
      if (res.ok) {
        setConfirmation(null);
        setReplyText("");
        setReplyDraft(null);
        replyBaseQuoteRef.current = "";
        setReplyOpen(false);
        setNotice("\u5DF2\u786E\u8BA4\u5E76\u63D0\u4EA4\u53D1\u9001\u3002");
        setNoticeTone("ok");
        store.announce("\u5DF2\u786E\u8BA4\u5E76\u63D0\u4EA4\u53D1\u9001");
        void store.refreshBootstrap();
      } else {
        setConfirmation(null);
        setNotice("\u53D1\u9001\u786E\u8BA4\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u53D1\u8D77\u3002");
        setNoticeTone("error");
      }
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };
  const handleCancelConfirmation = async () => {
    if (!confirmation || submitting) return;
    setSubmitting(true);
    try {
      await store.apiFetch(`/confirmations/${encodeURIComponent(confirmation.confirmationId)}/cancel`, {
        method: "POST",
        body: JSON.stringify({})
      });
      setConfirmation(null);
    } finally {
      if (mountedRef.current) setSubmitting(false);
    }
  };
  const openFullWorkbench = () => {
    store.requestNavigation?.({
      view: "mail",
      ...detail ? { messageId: detail.id, folderId: detail.folderId } : target?.messageId ? { messageId: target.messageId, folderId: target.folderId } : {}
    });
    store.openMailPanel?.();
  };
  return /* @__PURE__ */ jsxs("div", { className: "fmail-root fmail-right-pane", "data-fui-scope": "", "data-testid": "fmail-right-pane", children: [
    /* @__PURE__ */ jsxs("div", { className: "fmail-right-pane-head", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-title-brand", children: [
        /* @__PURE__ */ jsx("span", { className: "fmail-brand-mark", "aria-hidden": "true", children: /* @__PURE__ */ jsx(IconMail, { size: 13 }) }),
        /* @__PURE__ */ jsx("h3", { className: "fmail-right-pane-title", children: "\u5C0F\u539F\u90AE\u4EF6\u901F\u89C8" })
      ] }),
      /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: openFullWorkbench, children: "\u6253\u5F00\u5B8C\u6574\u5DE5\u4F5C\u53F0" })
    ] }),
    !isConnected ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-empty", children: [
      /* @__PURE__ */ jsx(EmptyReaderIllustration, { size: 48 }),
      /* @__PURE__ */ jsx("span", { children: "\u8BF7\u5148\u5728\u5DE5\u4F5C\u53F0\u6216\u5BF9\u8BDD\u5361\u7247\u4E2D\u8FDE\u63A5\u4F01\u4E1A\u90AE\u7BB1\u3002" }),
      /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", "data-variant": "primary", onClick: openFullWorkbench, children: "\u6253\u5F00\u5B8C\u6574\u5DE5\u4F5C\u53F0" })
    ] }) : !target?.messageId ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-empty", children: [
      /* @__PURE__ */ jsx(EmptyReaderIllustration, { size: 48 }),
      /* @__PURE__ */ jsx("span", { children: "\u4ECE\u5BF9\u8BDD\u5361\u7247\u70B9\u51FB\u300C\u67E5\u770B\u539F\u90AE\u4EF6\u300D\u6216\u300C\u8D77\u8349\u56DE\u590D\u300D\uFF0C\u5373\u53EF\u5728\u6B64\u4FA7\u8FB9\u5BF9\u7167\u9605\u8BFB\u3002" }),
      /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: openFullWorkbench, children: "\u6253\u5F00\u5B8C\u6574\u5DE5\u4F5C\u53F0" })
    ] }) : loading ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-loading", "aria-busy": "true", "aria-label": "\u6B63\u5728\u52A0\u8F7D\u90AE\u4EF6", children: [
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-md" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line fmail-skeleton-sm" })
    ] }) : errorText ? /* @__PURE__ */ jsxs("div", { className: "fmail-wb-empty", role: "alert", children: [
      /* @__PURE__ */ jsx("span", { children: errorText }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => void loadMessage(target.messageId, target.mode === "reply"), children: "\u91CD\u8BD5" }),
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: openFullWorkbench, children: "\u6253\u5F00\u5B8C\u6574\u5DE5\u4F5C\u53F0" })
      ] })
    ] }) : detail ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-wb-item-main", children: [
        /* @__PURE__ */ jsx("h4", { className: "fmail-right-pane-title", children: detail.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09" }),
        /* @__PURE__ */ jsx("span", { className: "fmail-wb-item-meta", children: [formatSender(detail), formatTime(detail.receivedAt)].filter(Boolean).join(" \xB7 ") })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
        detail.spamState !== "spam" ? /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn fmail-btn-compact",
            "data-variant": replyOpen ? void 0 : "primary",
            onClick: () => setReplyOpen((prev) => !prev),
            children: replyOpen ? "\u6536\u8D77\u56DE\u590D" : "\u5FEB\u901F\u56DE\u590D"
          }
        ) : null,
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn fmail-btn-compact",
            onClick: () => {
              store.setLinkedContext?.({
                messageId: detail.id,
                folderId: detail.folderId,
                subject: detail.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09",
                spamState: detail.spamState
              });
              store.announce("\u5DF2\u8BBE\u4E3A\u5BF9\u8BDD\u5173\u8054\u4E0A\u4E0B\u6587");
            },
            children: "\u8BBE\u4E3A\u5173\u8054\u4E0A\u4E0B\u6587"
          }
        )
      ] }),
      /* @__PURE__ */ jsx("div", { className: "fmail-right-pane-body", children: bodyTextOf(detail) }),
      notice ? /* @__PURE__ */ jsx("div", { className: noticeTone === "error" ? "fmail-danger-note" : "fmail-wb-item-meta", role: "status", children: notice }) : null,
      replyOpen && detail.spamState !== "spam" ? /* @__PURE__ */ jsxs("div", { className: "fmail-right-pane-reply", "data-testid": "fmail-right-pane-reply", children: [
        /* @__PURE__ */ jsx(
          "textarea",
          {
            ref: replyTextareaRef,
            className: "fmail-wb-textarea",
            "aria-label": "\u5FEB\u901F\u56DE\u590D\u6B63\u6587",
            placeholder: "\u8F93\u5165\u56DE\u590D\u5185\u5BB9\uFF08\u2318Enter / Ctrl+Enter \u4EC5\u4FDD\u5B58\u8349\u7A3F\uFF09\u2026",
            value: replyText,
            onChange: (e) => {
              setReplyText(e.target.value);
              if (confirmation) setConfirmation(null);
            },
            onKeyDown: (e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void handleSaveReplyDraft();
              }
            }
          }
        ),
        confirmation ? /* @__PURE__ */ jsxs("div", { className: "fmail-banner fmail-confirm-challenge", role: "alert", "data-testid": "fmail-right-pane-confirm", children: [
          /* @__PURE__ */ jsx("strong", { children: "\u53D1\u9001\u524D\u9700\u4EBA\u5DE5\u786E\u8BA4\uFF1A" }),
          confirmation.challenges.map((ch, idx) => /* @__PURE__ */ jsx("span", { children: ch.kind === "protected_recipients" ? `\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\uFF1A${(ch.matchedAddresses ?? []).join("\u3001") || `${ch.count ?? 0} \u4F4D`}` : `\u547D\u4E2D\u5B89\u5168\u89C4\u5219\uFF1A${(ch.ruleIds ?? []).map(formatDlpRuleLabel).join("\u3001") || "\u9700\u786E\u8BA4\u5185\u5BB9"}` }, idx)),
          /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
            /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", "data-variant": "danger", disabled: submitting, onClick: () => void handleConfirmSend(), children: "\u786E\u8BA4\u53D1\u9001" }),
            /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: submitting, onClick: () => void handleCancelConfirmation(), children: "\u53D6\u6D88" })
          ] })
        ] }) : /* @__PURE__ */ jsxs("div", { className: "fmail-batch-actions", children: [
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", disabled: saving || submitting, onClick: () => void handleSaveReplyDraft(), children: saving ? "\u4FDD\u5B58\u4E2D\u2026" : "\u4FDD\u5B58\u8349\u7A3F" }),
          /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-btn fmail-btn-compact", "data-variant": "primary", disabled: saving || submitting, onClick: () => void handleSendReply(), children: [
            /* @__PURE__ */ jsx(IconSend, { size: 12 }),
            /* @__PURE__ */ jsx("span", { children: submitting ? "\u63D0\u4EA4\u4E2D\u2026" : "\u53D1\u9001\u56DE\u590D" })
          ] })
        ] })
      ] }) : null
    ] }) : null
  ] });
}

// src/ui/QuickOverlay.tsx
var React29 = __toESM(require("react"), 1);
var QUICK_FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])'
].join(",");
var useQuickIsoLayoutEffect = typeof window !== "undefined" && typeof React29.useLayoutEffect === "function" ? React29.useLayoutEffect : React29.useEffect;
var MAX_ITEMS_BY_TIER = {
  normal: 8,
  compact: 5,
  minimal: 3
};
var QUICK_PROMPTS = [
  { key: "1", label: "\u68B3\u7406\u4ECA\u65E5\u91CD\u70B9\u4E0E\u5F85\u5904\u7406\u90AE\u4EF6", prompt: "\u8BF7\u68B3\u7406\u6211\u4ECA\u5929\u5C0F\u539F\u90AE\u4EF6\u7684\u7D27\u6025\u4E0E\u91CD\u8981\u6765\u4FE1\u548C\u5F85\u5904\u7406\u4E8B\u9879\u3002", kind: "prompt" },
  { key: "2", label: "\u751F\u6210\u6700\u8FD1 24 \u5C0F\u65F6\u672A\u8BFB\u6668\u62A5", prompt: "\u8BF7\u8BFB\u53D6\u5C0F\u539F\u90AE\u4EF6\u6700\u8FD1 24 \u5C0F\u65F6\u7684\u90AE\u4EF6\u6668\u62A5\u6458\u8981\u5E76\u5F52\u7EB3\u98CE\u9669\u4E0E\u622A\u6B62\u65E5\u3002", kind: "prompt" },
  { key: "3", label: "\u6838\u5BF9\u5916\u53D1\u6D3E\u5355\u56DE\u6267\u8FDB\u5EA6", prompt: "\u8BF7\u6838\u5BF9\u6211\u5C0F\u539F\u90AE\u4EF6\u4E2D\u7B49\u5F85\u4ED6\u4EBA\u56DE\u590D\u7684\u5916\u53D1\u6D3E\u5355\u56DE\u6267\u8FDB\u5EA6\u3002", kind: "prompt" },
  { key: "4", label: "\u68C0\u7D22\u7D27\u6025\u4E0E\u91CD\u8981\u90AE\u4EF6", prompt: "\u8BF7\u68C0\u7D22\u6211\u5C0F\u539F\u90AE\u4EF6\u4E2D\u7684\u7D27\u6025\u4E0E\u91CD\u8981\u672A\u5904\u7406\u90AE\u4EF6\u3002", kind: "prompt" },
  { key: "5", label: "\u5C06\u9009\u4E2D\u90AE\u4EF6\u5B89\u5168\u4EA4\u63A5\u8D77\u8349\u56DE\u590D", prompt: "", kind: "handoff_selected" }
];
function formatTime2(iso) {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}
function isEditableTarget(target) {
  if (!target || typeof target !== "object") return false;
  const el = target;
  const tag = (el.tagName ?? "").toUpperCase();
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
}
function QuickOverlay({ store, viewportHeight }) {
  const [snap, setSnap] = React29.useState(() => store.getSnapshot());
  const [pinned, setPinned] = React29.useState(false);
  const [query, setQuery] = React29.useState("");
  const [debouncedQuery, setDebouncedQuery] = React29.useState("");
  const [summary, setSummary] = React29.useState(null);
  const [loading, setLoading] = React29.useState(false);
  const [errorText, setErrorText] = React29.useState("");
  const [actionNote, setActionNote] = React29.useState("");
  const [actionTarget, setActionTarget] = React29.useState(null);
  const [handoffDraftText, setHandoffDraftText] = React29.useState("");
  const [selectedIndex, setSelectedIndex] = React29.useState(0);
  const [minimalTab, setMinimalTab] = React29.useState("mail");
  const layerRef = React29.useRef(null);
  const cardRef = React29.useRef(null);
  const searchRef = React29.useRef(null);
  const fetchAbortRef = React29.useRef(null);
  const reqSeqRef = React29.useRef(0);
  const [anchorPos, setAnchorPos] = React29.useState(null);
  React29.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  const conflictDetected = snap.bootstrap?.legacyConflict?.detected === true;
  const open = Boolean(snap.quickOverlayOpen);
  const visible = open && snap.initialized && snap.bootstrap !== null && !conflictDetected && !snap.iamDenied;
  const isConnected = snap.bootstrap?.auth.state === "connected";
  React29.useEffect(() => {
    if (!visible) {
      fetchAbortRef.current?.abort();
      fetchAbortRef.current = null;
      setActionNote("");
      setHandoffDraftText("");
      if (snap.iamDenied || conflictDetected) {
        setSummary(null);
        setQuery("");
        setDebouncedQuery("");
        setErrorText("");
        if (open) store.setQuickOverlayOpen?.(false);
      }
    }
  }, [conflictDetected, open, snap.iamDenied, store, visible]);
  React29.useEffect(() => {
    if (!visible) return void 0;
    const trimmed = query.trim();
    if (trimmed === "") {
      setDebouncedQuery("");
      return void 0;
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), 250);
    return () => window.clearTimeout(timer);
  }, [query, visible]);
  const loadSummary = React29.useCallback(async (q) => {
    if (!isConnected || snap.offline) return;
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setErrorText("");
    try {
      const res = await store.apiFetch("/quick-summary", {
        method: "POST",
        body: JSON.stringify(q ? { q } : {}),
        signal: controller.signal
      });
      if (controller.signal.aborted || seq !== reqSeqRef.current) return;
      if (res.ok) {
        setSummary(res.data);
        setSelectedIndex(0);
        store.setActiveDraftCount?.(res.data.counts.activeDrafts);
        store.setSummaryCounts?.({
          priorityUnreadCount: res.data.counts.priorityUnread ?? 0,
          outstandingCommitmentsCount: res.data.counts.outstandingCommitments ?? 0,
          relayBanner: res.data.relayBanner ?? null
        });
      } else {
        setErrorText("\u6682\u65F6\u65E0\u6CD5\u83B7\u53D6\u90AE\u4EF6\u901F\u89C8");
      }
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [isConnected, snap.offline, store]);
  React29.useEffect(() => {
    if (!visible || !isConnected || snap.offline) return void 0;
    void loadSummary(debouncedQuery);
    const intervalMs = (summary?.counts.activeJobs ?? 0) > 0 ? 5e3 : 6e4;
    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return;
      void loadSummary(debouncedQuery);
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
      fetchAbortRef.current?.abort();
    };
  }, [debouncedQuery, isConnected, loadSummary, snap.offline, summary?.counts.activeJobs, visible]);
  const height = viewportHeight ?? (typeof window !== "undefined" && Number.isFinite(window.innerHeight) ? window.innerHeight : 760);
  const bannerCount = summary?.relayBanner ? 1 : 0;
  const layout = resolveQuickOverlayLayout(height, bannerCount);
  const presence = useAnimatedPresence(visible, { exitMs: 110, elementRef: layerRef });
  const visibleItems = (summary?.items ?? []).slice(0, MAX_ITEMS_BY_TIER[layout.tier]);
  useQuickIsoLayoutEffect(() => {
    if (!visible || typeof document === "undefined" || typeof document.querySelector !== "function") {
      setAnchorPos(null);
      return void 0;
    }
    const updateAnchor = () => {
      const vw = typeof window !== "undefined" && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280;
      const vh = viewportHeight ?? (typeof window !== "undefined" && Number.isFinite(window.innerHeight) ? window.innerHeight : 760);
      if (vw <= 720) {
        setAnchorPos(null);
        return;
      }
      const anchorEl2 = document.querySelector('[data-fmail-capsule-anchor="true"]');
      if (!anchorEl2 || typeof anchorEl2.getBoundingClientRect !== "function") {
        setAnchorPos(null);
        return;
      }
      const rect = anchorEl2.getBoundingClientRect();
      if (!rect || rect.width === 0 && rect.height === 0) {
        setAnchorPos(null);
        return;
      }
      const cardWidth = Math.min(440, vw - 24);
      const left = Math.max(12, Math.min(rect.left, Math.max(12, vw - cardWidth - 12)));
      const bottom = Math.max(12, vh - rect.top + 8);
      const availAbove = Math.max(220, rect.top - 24);
      setAnchorPos({ left, bottom, maxHeight: Math.min(layout.maxHeight, availAbove) });
    };
    updateAnchor();
    const cleanups = [];
    if (typeof window !== "undefined") {
      window.addEventListener("resize", updateAnchor);
      cleanups.push(() => window.removeEventListener("resize", updateAnchor));
    }
    const anchorEl = document.querySelector('[data-fmail-capsule-anchor="true"]');
    if (anchorEl && typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(updateAnchor);
      ro.observe(anchorEl);
      cleanups.push(() => ro.disconnect());
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, [layout.maxHeight, viewportHeight, visible]);
  React29.useEffect(() => {
    if (!visible || pinned || typeof document === "undefined") return void 0;
    const previous = typeof HTMLElement === "function" && document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const initial = searchRef.current ?? cardRef.current;
    initial?.focus?.();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, [pinned, visible]);
  const openItem = React29.useCallback((item) => {
    store.requestNavigation?.({ view: "mail", folderId: item.folderId, messageId: item.id });
    store.openMailPanel?.();
    if (!pinned) store.setQuickOverlayOpen?.(false);
  }, [pinned, store]);
  const triggerDockAction = React29.useCallback((key) => {
    if (key === "O") {
      store.requestNavigation?.({ view: "mail" });
    } else if (key === "C") {
      store.requestNavigation?.({ view: "mail", openComposeNew: true });
    } else if (key === "D") {
      store.requestNavigation?.({ view: "mail", openDrafts: true });
    } else if (key === "A") {
      store.requestNavigation?.({ view: "today", openBriefing: true });
    } else {
      store.requestNavigation?.({ view: "knowledge" });
    }
    store.openMailPanel?.();
    if (!pinned) store.setQuickOverlayOpen?.(false);
  }, [pinned, store]);
  const copyHandoffText = React29.useCallback(async (text) => {
    if (!text) return;
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(text);
        setActionNote("\u5DF2\u590D\u5236\u5230\u526A\u8D34\u677F\uFF0C\u8BF7\u524D\u5F80\u4E3B\u5BF9\u8BDD\u7C98\u8D34");
        return;
      } catch {
      }
    }
    setActionNote("\u5F53\u524D\u65E0\u6CD5\u8BBF\u95EE\u526A\u8D34\u677F\uFF0C\u8BF7\u9009\u4E2D\u4E0B\u65B9\u6587\u672C\u624B\u52A8\u590D\u5236");
  }, []);
  const runQuickPrompt = React29.useCallback(async (card) => {
    setActionNote("");
    setActionTarget(null);
    setHandoffDraftText("");
    if (card.kind === "prompt") {
      const outcome = await store.handoffToChatDraft?.(card.prompt) ?? "unavailable";
      setActionNote(
        outcome === "draft" ? "\u5DF2\u586B\u5165\u4E3B\u5BF9\u8BDD\u8F93\u5165\u6846\uFF0C\u786E\u8BA4\u540E\u53D1\u9001" : outcome === "clipboard" ? "\u5DF2\u590D\u5236\u63D0\u95EE\u5230\u526A\u8D34\u677F\uFF0C\u53EF\u70B9\u51FB\u4E0B\u65B9\u6309\u94AE\u524D\u5F80\u4E3B\u5BF9\u8BDD\u7C98\u8D34" : "\u5F53\u524D\u672A\u80FD\u76F4\u63A5\u586B\u5165\u4E3B\u5BF9\u8BDD\u8F93\u5165\u6846\uFF0C\u8BF7\u590D\u5236\u4E0B\u65B9\u5185\u5BB9\u540E\u524D\u5F80\u4E3B\u5BF9\u8BDD\u63D0\u95EE"
      );
      if (outcome !== "draft") setHandoffDraftText(card.prompt);
      if (outcome === "draft" && !pinned) store.setQuickOverlayOpen?.(false);
      return;
    }
    const target = visibleItems[selectedIndex];
    if (!target) {
      setActionNote("\u8BF7\u5148\u9009\u62E9\u4E00\u5C01\u90AE\u4EF6\u540E\u518D\u6267\u884C\u5B89\u5168\u4EA4\u63A5");
      return;
    }
    const res = await store.apiFetch(
      `/messages/${encodeURIComponent(target.id)}/handoff-draft`,
      {
        method: "POST",
        body: JSON.stringify({
          confirmDlp: false,
          intent: "\u8BF7\u5E2E\u6211\u5206\u6790\u8FD9\u5C01\u90AE\u4EF6\u7684\u5173\u952E\u4FE1\u606F\u3001\u98CE\u9669\u70B9\u4E0E\u5EFA\u8BAE\u56DE\u590D\u8981\u70B9\uFF0C\u5E76\u8D77\u8349\u4E00\u5C01\u5F97\u4F53\u7684\u56DE\u590D\u3002"
        })
      }
    );
    if (res.ok) {
      const outcome = await store.handoffToChatDraft?.(res.data.prompt) ?? "unavailable";
      setActionNote(
        outcome === "draft" ? "\u5DF2\u5C06\u8131\u654F\u6587\u672C\u586B\u5165\u5BF9\u8BDD\u8349\u7A3F\uFF08\u4EC5\u8349\u7A3F\uFF0C\u4E0D\u81EA\u52A8\u53D1\u9001\uFF09" : outcome === "clipboard" ? "\u5DF2\u590D\u5236\u8131\u654F\u4EA4\u63A5\u7A3F\u5230\u526A\u8D34\u677F\uFF0C\u53EF\u524D\u5F80\u4E3B\u5BF9\u8BDD\u7C98\u8D34" : "\u5F53\u524D\u672A\u80FD\u76F4\u63A5\u586B\u5165\u5BF9\u8BDD\uFF0C\u8BF7\u590D\u5236\u4E0B\u65B9\u8131\u654F\u6587\u672C\u540E\u524D\u5F80\u4E3B\u5BF9\u8BDD\u7C98\u8D34"
      );
      if (outcome !== "draft") setHandoffDraftText(res.data.prompt);
      if (outcome === "draft" && !pinned) store.setQuickOverlayOpen?.(false);
    } else if (res.code === "DLP_CONFIRM_REQUIRED") {
      setActionTarget(target);
      setActionNote("\u6B63\u6587\u547D\u4E2D\u654F\u611F\u786E\u8BA4\u89C4\u5219\uFF0C\u8BF7\u524D\u5F80\u5C0F\u539F\u90AE\u4EF6\u5DE5\u4F5C\u53F0\u4EBA\u5DE5\u786E\u8BA4");
    } else if (res.code === "DLP_BLOCKED") {
      setActionNote("\u6B63\u6587\u547D\u4E2D\u5B89\u5168\u963B\u65AD\u89C4\u5219\uFF0C\u5DF2\u62D2\u7EDD\u4EA4\u63A5");
    } else {
      setActionNote("\u5B89\u5168\u4EA4\u63A5\u5931\u8D25\u6216\u7B56\u7565\u4E0D\u53EF\u7528\uFF0C\u8BF7\u524D\u5F80\u5DE5\u4F5C\u53F0\u5904\u7406");
    }
  }, [pinned, selectedIndex, store, visibleItems]);
  React29.useEffect(() => {
    if (!visible || typeof document === "undefined") return void 0;
    const onKeyDown = (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") return;
      const insideCard = Boolean(cardRef.current && event.target && typeof cardRef.current.contains === "function" && cardRef.current.contains(event.target));
      if (!insideCard && isEditableTarget(event.target)) return;
      if (event.key === "Escape") {
        if (query.trim() !== "") {
          event.preventDefault();
          setQuery("");
          return;
        }
        if (pinned && !insideCard) return;
        event.preventDefault();
        store.setQuickOverlayOpen?.(false);
        return;
      }
      if (event.key === "Tab" && !pinned && cardRef.current && typeof cardRef.current.querySelectorAll === "function") {
        const focusable = Array.from(cardRef.current.querySelectorAll(QUICK_FOCUSABLE_SELECTOR));
        if (focusable.length === 0) {
          event.preventDefault();
          cardRef.current.focus?.();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const current = document.activeElement;
        if (event.shiftKey && (current === first || !cardRef.current.contains(current))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (current === last || !cardRef.current.contains(current))) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.key === "/" && !isEditableTarget(event.target) || (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f" && insideCard) {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if (event.key === "ArrowDown" && visibleItems.length > 0 && (insideCard || !isEditableTarget(event.target))) {
        event.preventDefault();
        setSelectedIndex((prev) => (prev + 1) % visibleItems.length);
        return;
      }
      if (event.key === "ArrowUp" && visibleItems.length > 0 && (insideCard || !isEditableTarget(event.target))) {
        event.preventDefault();
        setSelectedIndex((prev) => (prev - 1 + visibleItems.length) % visibleItems.length);
        return;
      }
      if (event.key === "Enter" && visibleItems[selectedIndex] && insideCard && event.target !== searchRef.current) {
        const tag = event.target?.tagName?.toUpperCase() ?? "";
        if (tag === "BUTTON" || tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT" || tag === "A") return;
        event.preventDefault();
        openItem(visibleItems[selectedIndex]);
        return;
      }
      if (isEditableTarget(event.target)) return;
      const lower = event.key.toLowerCase();
      if (lower === "p") {
        event.preventDefault();
        setPinned((prev) => !prev);
      } else if (lower === "r") {
        event.preventDefault();
        void loadSummary(debouncedQuery);
      } else if (isConnected && ["1", "2", "3", "4", "5"].includes(event.key)) {
        const card = QUICK_PROMPTS[Number(event.key) - 1];
        if (card) {
          event.preventDefault();
          void runQuickPrompt(card);
        }
      } else if (isConnected && lower === "o") {
        event.preventDefault();
        triggerDockAction("O");
      } else if (isConnected && lower === "c") {
        event.preventDefault();
        triggerDockAction("C");
      } else if (isConnected && lower === "d") {
        event.preventDefault();
        triggerDockAction("D");
      } else if (isConnected && lower === "a") {
        event.preventDefault();
        triggerDockAction("A");
      } else if (isConnected && lower === "k") {
        event.preventDefault();
        triggerDockAction("K");
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [debouncedQuery, isConnected, loadSummary, openItem, pinned, query, runQuickPrompt, selectedIndex, store, triggerDockAction, visible, visibleItems]);
  if (!presence.mounted) return null;
  const isMinimal = layout.tier === "minimal";
  const showMailZone = !isMinimal || minimalTab === "mail";
  const showPromptZone = !isMinimal || minimalTab === "prompts";
  const unreadClean = summary?.counts.inboxUnread ?? summary?.counts.unreadClean ?? 0;
  const priorityUnread = summary?.counts.priorityUnread ?? 0;
  const outstandingCommitments = summary?.counts.outstandingCommitments ?? 0;
  const cardStyle = anchorPos ? {
    position: "fixed",
    left: `${anchorPos.left}px`,
    bottom: `${anchorPos.bottom}px`,
    maxHeight: `${anchorPos.maxHeight}px`
  } : { maxHeight: `${layout.maxHeight}px` };
  return /* @__PURE__ */ jsx(
    "div",
    {
      ref: layerRef,
      className: "fmail-quick-overlay-layer",
      "data-pinned": pinned ? "true" : "false",
      "data-tier": layout.tier,
      "data-motion": presence.phase,
      "data-testid": "fmail-quick-overlay",
      onClick: (event) => {
        if (!pinned && event.target === event.currentTarget) {
          store.setQuickOverlayOpen?.(false);
        }
      },
      children: /* @__PURE__ */ jsxs(
        "div",
        {
          ref: cardRef,
          className: "fmail-quick-overlay-card",
          "data-motion": presence.phase,
          role: "dialog",
          "aria-modal": pinned ? "false" : "true",
          "aria-label": "\u5C0F\u539F\u90AE\u4EF6\u901F\u89C8",
          tabIndex: -1,
          style: cardStyle,
          children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-quick-overlay-head", children: [
              /* @__PURE__ */ jsxs("div", { className: "fmail-quick-head-left", children: [
                /* @__PURE__ */ jsxs("h3", { className: "fmail-quick-overlay-title", children: [
                  /* @__PURE__ */ jsx(IconMail, { size: 14 }),
                  /* @__PURE__ */ jsx("span", { children: "\u5C0F\u539F\u90AE\u4EF6\u901F\u89C8" })
                ] }),
                isConnected && summary ? /* @__PURE__ */ jsxs("div", { className: "fmail-quick-metrics", "aria-label": "\u5B9E\u65F6\u6307\u6807", children: [
                  /* @__PURE__ */ jsxs("span", { className: "fmail-capsule-badge", title: `\u6536\u4EF6\u7BB1\u672A\u8BFB ${unreadClean} \u5C01`, "aria-label": `\u6536\u4EF6\u7BB1\u672A\u8BFB ${unreadClean} \u5C01`, children: [
                    "\u672A\u8BFB ",
                    unreadClean
                  ] }),
                  priorityUnread > 0 ? /* @__PURE__ */ jsxs("span", { className: "fmail-capsule-badge fmail-capsule-badge-danger", children: [
                    "\u91CD\u70B9 ",
                    priorityUnread
                  ] }) : null,
                  outstandingCommitments > 0 ? /* @__PURE__ */ jsxs("span", { className: "fmail-capsule-badge", "data-tone": "draft", children: [
                    "\u5F85\u56DE\u6267 ",
                    outstandingCommitments
                  ] }) : null
                ] }) : null
              ] }),
              /* @__PURE__ */ jsxs("div", { className: "fmail-quick-overlay-tools", children: [
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-quick-btn fmail-quick-btn-icon",
                    "data-active": pinned ? "true" : "false",
                    "aria-pressed": pinned,
                    "aria-label": pinned ? "\u53D6\u6D88\u56FA\u5B9A\u901F\u89C8" : "\u56FA\u5B9A\u901F\u89C8",
                    title: pinned ? "\u5DF2\u56FA\u5B9A\uFF08P \u53D6\u6D88\uFF09" : "\u56FA\u5B9A\uFF08P\uFF09",
                    onClick: () => setPinned((prev) => !prev),
                    children: /* @__PURE__ */ jsx(IconPin, { size: 13 })
                  }
                ),
                isConnected ? /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-quick-btn fmail-quick-btn-icon",
                    "aria-label": "\u5237\u65B0\u901F\u89C8",
                    title: loading ? "\u6B63\u5728\u5237\u65B0\u2026" : "\u5237\u65B0\u901F\u89C8\uFF08R\uFF09",
                    disabled: loading,
                    "aria-busy": loading || void 0,
                    onClick: () => void loadSummary(debouncedQuery),
                    children: /* @__PURE__ */ jsx(IconRefresh, { size: 13, className: loading ? "fmail-icon-spin" : void 0 })
                  }
                ) : null,
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-quick-btn fmail-quick-btn-icon",
                    "aria-label": "\u6536\u8D77\u901F\u89C8",
                    title: "\u6536\u8D77\uFF08Esc\uFF09",
                    onClick: () => store.setQuickOverlayOpen?.(false),
                    children: /* @__PURE__ */ jsx(IconX, { size: 13 })
                  }
                )
              ] })
            ] }),
            !isConnected ? /* @__PURE__ */ jsx("div", { className: "fmail-quick-empty", children: /* @__PURE__ */ jsx(
              MailAuthOnboardingCard,
              {
                store,
                compact: true,
                meta: {
                  reason: snap.bootstrap?.auth.reason,
                  email: snap.bootstrap?.auth.email ?? null
                },
                onConnectedContinue: () => {
                  if (!pinned) store.setQuickOverlayOpen?.(false);
                }
              }
            ) }) : /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
              summary?.relayBanner ? /* @__PURE__ */ jsxs("div", { className: "fmail-quick-relay", role: "status", children: [
                /* @__PURE__ */ jsx("span", { children: summary.relayBanner.label }),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    className: "fmail-quick-btn",
                    onClick: () => {
                      if (summary.relayBanner?.kind === "job") {
                        store.requestNavigation?.({ view: "mail", openDrafts: true });
                      } else {
                        store.requestNavigation?.({ view: "mail", draftId: summary.relayBanner?.draftId });
                      }
                      store.openMailPanel?.();
                      if (!pinned) store.setQuickOverlayOpen?.(false);
                    },
                    children: "\u524D\u5F80\u5904\u7406"
                  }
                )
              ] }) : null,
              isMinimal ? /* @__PURE__ */ jsxs("div", { className: "fmail-quick-minimal-tabs", role: "tablist", "aria-label": "\u7D27\u51D1\u6A21\u5F0F\u89C6\u56FE\u5207\u6362", children: [
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    role: "tab",
                    "aria-selected": minimalTab === "mail",
                    className: "fmail-quick-btn",
                    "data-active": minimalTab === "mail" ? "true" : "false",
                    onClick: () => setMinimalTab("mail"),
                    children: "\u90AE\u4EF6"
                  }
                ),
                /* @__PURE__ */ jsx(
                  "button",
                  {
                    type: "button",
                    role: "tab",
                    "aria-selected": minimalTab === "prompts",
                    className: "fmail-quick-btn",
                    "data-active": minimalTab === "prompts" ? "true" : "false",
                    onClick: () => setMinimalTab("prompts"),
                    children: "\u5FEB\u6377\u63D0\u95EE"
                  }
                )
              ] }) : null,
              showMailZone ? /* @__PURE__ */ jsxs("div", { className: "fmail-quick-zone-mail", children: [
                summary?.briefingHeadline ? /* @__PURE__ */ jsx("div", { className: "fmail-quick-headline", "data-testid": "fmail-quick-headline", children: summary.briefingHeadline }) : null,
                /* @__PURE__ */ jsx("div", { className: "fmail-quick-search-wrap", children: /* @__PURE__ */ jsx(
                  "input",
                  {
                    ref: searchRef,
                    type: "search",
                    className: "fmail-quick-search",
                    "aria-label": "\u641C\u7D22\u90AE\u4EF6\u4E3B\u9898\u6216\u53D1\u4EF6\u4EBA",
                    placeholder: "\u7B5B\u9009\u4E3B\u9898\u6216\u53D1\u4EF6\u4EBA\uFF08/\uFF09",
                    value: query,
                    maxLength: 64,
                    onChange: (event) => setQuery(event.target.value)
                  }
                ) }),
                errorText ? /* @__PURE__ */ jsx("div", { className: "fmail-quick-empty", role: "alert", children: errorText }) : loading && visibleItems.length === 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-quick-empty", children: "\u6B63\u5728\u52A0\u8F7D\u90AE\u4EF6\u901F\u89C8\u2026" }) : visibleItems.length === 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-quick-empty", children: query.trim() ? "\u672A\u627E\u5230\u5339\u914D\u90AE\u4EF6" : "\u6682\u65E0\u53EF\u5C55\u793A\u90AE\u4EF6" }) : /* @__PURE__ */ jsx("ul", { className: "fmail-quick-list", role: "list", children: visibleItems.map((item, idx) => /* @__PURE__ */ jsx("li", { children: /* @__PURE__ */ jsxs(
                  "button",
                  {
                    type: "button",
                    className: "fmail-quick-item",
                    "data-unread": item.isRead ? "false" : "true",
                    "data-selected": idx === selectedIndex ? "true" : "false",
                    onClick: () => openItem(item),
                    children: [
                      /* @__PURE__ */ jsxs("span", { className: "fmail-quick-item-head", children: [
                        /* @__PURE__ */ jsxs("span", { className: "fmail-quick-item-sender", children: [
                          item.direction === "outbound" ? /* @__PURE__ */ jsx("span", { className: "fmail-quick-replied", children: "\u5DF2\u53D1\u9001" }) : null,
                          item.priority === "P0" || item.priority === "P1" ? /* @__PURE__ */ jsx("span", { className: "fmail-quick-prio", "data-prio": item.priority, children: formatPriorityLabel(item.priority) }) : null,
                          /* @__PURE__ */ jsx("span", { children: item.direction === "outbound" ? `\u81F4\uFF1A${item.toSummary || "\u6536\u4EF6\u4EBA"}` : item.from.name || item.from.email || "\u672A\u77E5\u53D1\u4EF6\u4EBA" })
                        ] }),
                        /* @__PURE__ */ jsxs("span", { className: "fmail-quick-item-meta", children: [
                          item.hasAttachment ? /* @__PURE__ */ jsx("span", { "aria-label": "\u542B\u9644\u4EF6", title: "\u542B\u9644\u4EF6", children: "\u9644\u4EF6" }) : null,
                          item.replied ? /* @__PURE__ */ jsx("span", { className: "fmail-quick-replied", children: "\u5DF2\u56DE\u590D" }) : null,
                          /* @__PURE__ */ jsx("span", { children: formatTime2(item.receivedAt) })
                        ] })
                      ] }),
                      /* @__PURE__ */ jsx("span", { className: "fmail-quick-item-subject", children: item.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09" })
                    ]
                  }
                ) }, item.id)) })
              ] }) : null,
              showPromptZone ? /* @__PURE__ */ jsxs("div", { className: "fmail-quick-prompts", "aria-label": "\u5FEB\u6377\u63D0\u95EE\u4E0E\u5B89\u5168\u4EA4\u63A5", children: [
                QUICK_PROMPTS.map((card) => /* @__PURE__ */ jsxs(
                  "button",
                  {
                    type: "button",
                    className: "fmail-quick-prompt-btn",
                    onClick: () => void runQuickPrompt(card),
                    children: [
                      /* @__PURE__ */ jsx("kbd", { className: "fmail-quick-kbd", children: card.key }),
                      /* @__PURE__ */ jsx("span", { children: card.label })
                    ]
                  },
                  card.key
                )),
                actionNote ? /* @__PURE__ */ jsxs("div", { className: "fmail-quick-action-note", role: "status", children: [
                  /* @__PURE__ */ jsx("span", { children: actionNote }),
                  actionTarget ? /* @__PURE__ */ jsx("div", { className: "fmail-quick-handoff-actions", children: /* @__PURE__ */ jsx(
                    "button",
                    {
                      type: "button",
                      className: "fmail-quick-btn",
                      onClick: () => {
                        openItem(actionTarget);
                        setActionTarget(null);
                      },
                      children: "\u524D\u5F80\u5DE5\u4F5C\u53F0\u786E\u8BA4"
                    }
                  ) }) : null,
                  handoffDraftText ? /* @__PURE__ */ jsxs("div", { className: "fmail-quick-handoff-box", "data-testid": "fmail-quick-handoff-fallback", children: [
                    /* @__PURE__ */ jsx(
                      "textarea",
                      {
                        readOnly: true,
                        className: "fmail-quick-handoff-text",
                        "aria-label": "\u5F85\u590D\u5236\u63D0\u95EE\u5185\u5BB9",
                        value: handoffDraftText,
                        onFocus: (e) => e.currentTarget.select?.()
                      }
                    ),
                    /* @__PURE__ */ jsxs("div", { className: "fmail-quick-handoff-actions", children: [
                      /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-quick-btn", onClick: () => void copyHandoffText(handoffDraftText), children: "\u590D\u5236\u6587\u672C" }),
                      /* @__PURE__ */ jsx(
                        "button",
                        {
                          type: "button",
                          className: "fmail-quick-btn",
                          onClick: () => {
                            store.openChatView?.();
                            if (!pinned) store.setQuickOverlayOpen?.(false);
                          },
                          children: "\u524D\u5F80\u4E3B\u5BF9\u8BDD"
                        }
                      )
                    ] })
                  ] }) : null
                ] }) : null
              ] }) : null,
              /* @__PURE__ */ jsxs("nav", { className: "fmail-quick-dock", "aria-label": "\u90AE\u4EF6\u5DE5\u4F5C\u53F0\u5FEB\u6377\u5BFC\u822A", children: [
                /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-quick-dock-btn", title: "\u6536\u53D1\u7BB1\uFF08O\uFF09", onClick: () => triggerDockAction("O"), children: [
                  /* @__PURE__ */ jsx(IconInbox, { size: 15 }),
                  /* @__PURE__ */ jsx("span", { children: "\u6536\u53D1\u7BB1" })
                ] }),
                /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-quick-dock-btn", title: "\u5199\u90AE\u4EF6\uFF08C\uFF09", onClick: () => triggerDockAction("C"), children: [
                  /* @__PURE__ */ jsx(IconCompose, { size: 15 }),
                  /* @__PURE__ */ jsx("span", { children: "\u5199\u90AE\u4EF6" })
                ] }),
                /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-quick-dock-btn", title: "\u8349\u7A3F\uFF08D\uFF09", onClick: () => triggerDockAction("D"), children: [
                  /* @__PURE__ */ jsx(IconDrafts, { size: 15 }),
                  /* @__PURE__ */ jsx("span", { children: "\u8349\u7A3F" })
                ] }),
                /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-quick-dock-btn", title: "\u6668\u62A5\uFF08A\uFF09", onClick: () => triggerDockAction("A"), children: [
                  /* @__PURE__ */ jsx(IconBriefing, { size: 15 }),
                  /* @__PURE__ */ jsx("span", { children: "\u6668\u62A5" })
                ] }),
                /* @__PURE__ */ jsxs("button", { type: "button", className: "fmail-quick-dock-btn", title: "\u77E5\u8BC6\u89C4\u5219\uFF08K\uFF09", onClick: () => triggerDockAction("K"), children: [
                  /* @__PURE__ */ jsx(IconBookRules, { size: 15 }),
                  /* @__PURE__ */ jsx("span", { children: "\u77E5\u8BC6\u89C4\u5219" })
                ] })
              ] })
            ] })
          ]
        }
      )
    }
  );
}

// src/ui/Settings.tsx
var React30 = __toESM(require("react"), 1);
var SYNC_PRESETS = [
  { label: "1 \u5206\u949F", sec: 60 },
  { label: "3 \u5206\u949F", sec: 180 },
  { label: "5 \u5206\u949F", sec: 300 },
  { label: "15 \u5206\u949F", sec: 900 }
];
var UNDO_PRESETS = [
  { label: "\u5173\u95ED", ms: 0 },
  { label: "3 \u79D2", ms: 3e3 },
  { label: "4.5 \u79D2", ms: 4500 },
  { label: "5 \u79D2", ms: 5e3 },
  { label: "10 \u79D2", ms: 1e4 }
];
function settingsDirty(current, saved) {
  if (!saved) return false;
  const sameDomains = JSON.stringify(current.internalDomains ?? []) === JSON.stringify(saved.internalDomains ?? []);
  return Number(current.syncIntervalSec) !== Number(saved.syncIntervalSec) || Number(current.oabSyncIntervalSec) !== Number(saved.oabSyncIntervalSec) || Number(current.undoDelayMs) !== Number(saved.undoDelayMs) || String(current.signatureText ?? "") !== String(saved.signatureText ?? "") || !sameDomains;
}
var EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
function settingsSaveError(code, details) {
  if (code === "INVALID_INPUT") {
    const field = typeof details?.field === "string" ? details.field : "";
    if (field === "syncIntervalSec") return "\u540E\u53F0\u540C\u6B65\u95F4\u9694\u987B\u5728 15\u20133600 \u79D2\u4E4B\u95F4\u3002";
    if (field === "oabSyncIntervalSec") return "\u901A\u8BAF\u5F55\u5237\u65B0\u95F4\u9694\u987B\u5728 3600\u201386400 \u79D2\u4E4B\u95F4\u3002";
    if (field === "undoDelayMs") return "\u53D1\u9001\u64A4\u9500\u7A97\u53E3\u987B\u5728 0\u201310000 \u6BEB\u79D2\u4E4B\u95F4\u3002";
    if (field === "signatureText") return "\u4E2A\u4EBA\u90AE\u4EF6\u7B7E\u540D\u8D85\u51FA\u957F\u5EA6\u9650\u5236\u3002";
    if (field === "internalDomains") return "\u989D\u5916\u5185\u90E8\u57DF\u540D\u683C\u5F0F\u4E0D\u6B63\u786E\uFF0C\u8BF7\u6309\u884C\u586B\u5199\u6709\u6548\u57DF\u540D\u3002";
    return "\u8BBE\u7F6E\u6570\u503C\u8D85\u51FA\u5141\u8BB8\u8303\u56F4\uFF0C\u8BF7\u68C0\u67E5\u540E\u91CD\u8BD5\u3002";
  }
  if (code === "RATE_LIMITED") return "\u64CD\u4F5C\u8FC7\u4E8E\u9891\u7E41\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002";
  if (code === "TRANSPORT_UNAVAILABLE" || code === "SAFETY_UNAVAILABLE") return "\u6682\u65F6\u65E0\u6CD5\u8FDE\u63A5\u90AE\u4EF6\u670D\u52A1\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002";
  return "\u4FDD\u5B58\u8BBE\u7F6E\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002";
}
function connectionPill(authState, iamDenied) {
  if (iamDenied) return { label: "\u9700\u767B\u5F55\u8D26\u53F7", tone: "warn" };
  if (authState === "connected") return { label: "\u5DF2\u8FDE\u63A5", tone: "ok" };
  if (authState === "authorizing") return { label: "\u9A8C\u8BC1\u4E2D", tone: "warn" };
  if (authState === "needs-login") return { label: "\u5F85\u8FDE\u63A5", tone: "warn" };
  if (authState === "unavailable") return { label: "\u6682\u4E0D\u53EF\u7528", tone: "error" };
  return { label: "\u68C0\u67E5\u4E2D", tone: "idle" };
}
function Settings({ store }) {
  const [snap, setSnap] = React30.useState(() => store.getSnapshot());
  const [settings, setSettings] = React30.useState({
    syncIntervalSec: 60,
    oabSyncIntervalSec: 21600,
    undoDelayMs: 4500,
    signatureText: "",
    internalDomains: [],
    updatedAt: null
  });
  const [domainsText, setDomainsText] = React30.useState("");
  const [savedSettings, setSavedSettings] = React30.useState(null);
  const [bindings, setBindings] = React30.useState([]);
  const [protectedList, setProtectedList] = React30.useState({
    status: "ready",
    version: 1,
    recipientsText: "",
    savedRecipientsText: "",
    available: true
  });
  const [newName, setNewName] = React30.useState("");
  const [newEmail, setNewEmail] = React30.useState("");
  const inlineConfirm = useInlineConfirm(6e3);
  const [pendingDeleteBinding, setPendingDeleteBinding] = React30.useState(null);
  const [showCustomUndoMs, setShowCustomUndoMs] = React30.useState(false);
  const [cardNotice, setCardNotice] = React30.useState(null);
  const [busy, setBusy] = React30.useState(false);
  const [notice, setNotice] = React30.useState("");
  const [noticeTone, setNoticeTone] = React30.useState("idle");
  const mountedRef = React30.useRef(true);
  const showNotice = React30.useCallback((message, tone = "idle", section) => {
    setNotice(message);
    setNoticeTone(tone);
    if (section && (tone === "ok" || tone === "error")) {
      setCardNotice({ section, text: message, tone });
    }
  }, []);
  React30.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  React30.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  React30.useEffect(() => {
    if (!snap.initialized) void store.refreshBootstrap();
  }, [snap.initialized, store]);
  const auth = snap.bootstrap?.auth ?? null;
  const connected = auth?.state === "connected";
  const supportsOab = snap.bootstrap?.capabilities?.supportsOab === true;
  const supportsFolderRole = snap.bootstrap?.capabilities?.supportsFolderRole === true;
  const supportsSentLookup = snap.bootstrap?.capabilities?.supportsSentLookup === true;
  const supportsAttachmentDownload = snap.bootstrap?.capabilities?.supportsAttachmentDownload === true;
  const supportsRecall = snap.bootstrap?.capabilities?.supportsRecall === true;
  useAuthorizingPolling(auth?.state, store);
  React30.useEffect(() => {
    if (!connected) return void 0;
    let cancelled = false;
    void (async () => {
      const [sRes, bRes, pRes] = await Promise.all([
        store.apiFetch("/settings"),
        store.apiFetch("/contact-bindings"),
        store.apiFetch("/protected-recipients")
      ]);
      if (cancelled) return;
      if (sRes.ok) {
        setSettings(sRes.data);
        setSavedSettings(sRes.data);
        setDomainsText((sRes.data.internalDomains ?? []).join("\n"));
        if (!UNDO_PRESETS.some((p) => p.ms === Number(sRes.data.undoDelayMs))) {
          setShowCustomUndoMs(true);
        }
      }
      if (bRes.ok) setBindings(bRes.data.bindings);
      if (pRes.ok) {
        const text = (pRes.data.recipients ?? []).join("\n");
        setProtectedList({
          status: pRes.data.status,
          version: pRes.data.version,
          recipientsText: text,
          savedRecipientsText: text,
          available: pRes.data.available
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connected, store]);
  const copy = authCopyFor(auth, snap.iamDenied);
  const pill = connectionPill(auth?.state, snap.iamDenied);
  const dirty = settingsDirty(settings, savedSettings);
  const syncNum = Number(settings.syncIntervalSec);
  const oabNum = Number(settings.oabSyncIntervalSec);
  const undoNum = Number(settings.undoDelayMs);
  const syncInvalid = !Number.isFinite(syncNum) || syncNum < 15 || syncNum > 3600;
  const oabInvalid = supportsOab && (!Number.isFinite(oabNum) || oabNum < 3600 || oabNum > 86400);
  const undoInvalid = !Number.isFinite(undoNum) || undoNum < 0 || undoNum > 1e4;
  const hasSettingsValidationError = syncInvalid || oabInvalid || undoInvalid;
  const parsedProtectedLines = React30.useMemo(
    () => protectedList.recipientsText.split(/[\n,;]+/u).map((item) => item.trim()).filter(Boolean),
    [protectedList.recipientsText]
  );
  const invalidProtectedEmails = React30.useMemo(
    () => parsedProtectedLines.filter((email) => !EMAIL_RE.test(email)),
    [parsedProtectedLines]
  );
  const protectedDirty = protectedList.recipientsText !== protectedList.savedRecipientsText;
  const lastVerifiedLabel = auth?.lastVerifiedAt && !Number.isNaN(Date.parse(auth.lastVerifiedAt)) ? new Date(auth.lastVerifiedAt).toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : "\u5C1A\u672A\u9A8C\u8BC1";
  async function runMutation(task) {
    if (busy) return;
    setBusy(true);
    try {
      await task();
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }
  function saveSettings() {
    if (busy || !dirty || hasSettingsValidationError) return;
    return runMutation(async () => {
      const res = await store.apiFetch("/settings", {
        method: "PATCH",
        body: JSON.stringify({
          syncIntervalSec: Number(settings.syncIntervalSec),
          oabSyncIntervalSec: Number(settings.oabSyncIntervalSec),
          undoDelayMs: Number(settings.undoDelayMs),
          signatureText: String(settings.signatureText ?? ""),
          internalDomains: settings.internalDomains ?? []
        })
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setSettings(res.data);
        setSavedSettings(res.data);
        setDomainsText((res.data.internalDomains ?? []).join("\n"));
        showNotice("\u5DF2\u4FDD\u5B58\u90AE\u4EF6\u8BBE\u7F6E", "ok", "settings");
        void store.refreshBootstrap();
      } else {
        showNotice(settingsSaveError(res.code, res.details), "error", "settings");
      }
    });
  }
  function revertSettings() {
    if (!savedSettings) return;
    setSettings(savedSettings);
    setDomainsText((savedSettings.internalDomains ?? []).join("\n"));
    setCardNotice(null);
  }
  function addBinding() {
    return runMutation(async () => {
      const res = await store.apiFetch("/contact-bindings", {
        method: "PUT",
        body: JSON.stringify({ displayName: newName, email: newEmail })
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setNewName("");
        setNewEmail("");
        const refreshed = await store.apiFetch("/contact-bindings");
        if (!mountedRef.current) return;
        if (refreshed.ok) setBindings(refreshed.data.bindings);
        showNotice("\u5DF2\u4FDD\u5B58\u8054\u7CFB\u4EBA\u7ED1\u5B9A", "ok", "bindings");
      } else {
        showNotice(res.code === "INVALID_INPUT" ? "\u8BF7\u586B\u5199\u6709\u6548\u7684\u59D3\u540D\u4E0E\u90AE\u7BB1" : "\u4FDD\u5B58\u8054\u7CFB\u4EBA\u7ED1\u5B9A\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5", "error", "bindings");
      }
    });
  }
  function updateTrustedSenders(nextList, noticeMessage) {
    return runMutation(async () => {
      const res = await store.apiFetch("/settings", {
        method: "PATCH",
        body: JSON.stringify({ trustedImageSenders: nextList })
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setSettings((prev) => ({ ...prev, trustedImageSenders: res.data.trustedImageSenders ?? nextList }));
        setSavedSettings((prev) => prev ? { ...prev, trustedImageSenders: res.data.trustedImageSenders ?? nextList } : res.data);
        inlineConfirm.disarm();
        showNotice(noticeMessage, "ok", "trusted");
        void store.refreshBootstrap();
      } else {
        showNotice(settingsSaveError(res.code, res.details), "error", "trusted");
      }
    });
  }
  function removeBinding(normalizedName) {
    return runMutation(async () => {
      const res = await store.apiFetch(`/contact-bindings/${encodeURIComponent(normalizedName)}`, { method: "DELETE" });
      if (!mountedRef.current) return;
      if (!res.ok) {
        showNotice("\u79FB\u9664\u8054\u7CFB\u4EBA\u7ED1\u5B9A\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5", "error", "bindings");
        return;
      }
      setPendingDeleteBinding(null);
      const refreshed = await store.apiFetch("/contact-bindings");
      if (!mountedRef.current) return;
      if (refreshed.ok) setBindings(refreshed.data.bindings);
      showNotice("\u5DF2\u79FB\u9664\u8054\u7CFB\u4EBA\u7ED1\u5B9A", "ok", "bindings");
    });
  }
  function saveProtected() {
    if (!protectedList.available || !protectedDirty) return;
    if (invalidProtectedEmails.length > 0) {
      showNotice(`\u5B58\u5728\u65E0\u6548\u90AE\u7BB1\u683C\u5F0F\uFF1A${invalidProtectedEmails.slice(0, 2).join("\u3001")}`, "error", "protected");
      return;
    }
    if (protectedList.version === null) {
      showNotice("\u53D7\u4FDD\u62A4\u540D\u5355\u5F53\u524D\u4E0D\u53EF\u7528\uFF0C\u8BF7\u5148\u91CD\u7F6E\u6216\u5237\u65B0\u540E\u91CD\u8BD5", "error", "protected");
      return;
    }
    return runMutation(async () => {
      const recipients = parsedProtectedLines;
      const res = await store.apiFetch("/protected-recipients", {
        method: "PUT",
        body: JSON.stringify({ expectedVersion: protectedList.version, recipients })
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        const normalizedText = recipients.join("\n");
        setProtectedList((prev) => ({
          ...prev,
          version: res.data.version,
          status: res.data.status,
          recipientsText: normalizedText,
          savedRecipientsText: normalizedText,
          available: true
        }));
        showNotice("\u5DF2\u4FDD\u5B58\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u540D\u5355", "ok", "protected");
      } else if (res.code === "INVALID_INPUT") {
        showNotice("\u4FDD\u5B58\u5931\u8D25\uFF0C\u8BF7\u786E\u8BA4\u90AE\u7BB1\u683C\u5F0F\u6216\u5237\u65B0\u540E\u91CD\u8BD5", "error", "protected");
      } else if (res.code === "STALE_REVISION") {
        showNotice("\u540D\u5355\u5DF2\u88AB\u66F4\u65B0\uFF0C\u8BF7\u5237\u65B0\u540E\u91CD\u8BD5", "error", "protected");
      } else {
        showNotice("\u4FDD\u5B58\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u540D\u5355\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5", "error", "protected");
      }
    });
  }
  function resetProtected() {
    return runMutation(async () => {
      const res = await store.apiFetch("/protected-recipients/reset", {
        method: "POST",
        body: JSON.stringify({ confirm: true })
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        inlineConfirm.disarm();
        setProtectedList({
          status: res.data.status,
          version: res.data.version,
          recipientsText: "",
          savedRecipientsText: "",
          available: true
        });
        showNotice("\u5DF2\u91CD\u7F6E\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u540D\u5355", "ok", "protected");
      } else {
        showNotice("\u91CD\u7F6E\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u540D\u5355\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5", "error", "protected");
      }
    });
  }
  return /* @__PURE__ */ jsxs("div", { className: "fmail-settings", "data-fui-scope": "", children: [
    /* @__PURE__ */ jsxs("h2", { className: "fmail-settings-page-title", children: [
      /* @__PURE__ */ jsx("span", { className: "fmail-brand-mark", "aria-hidden": "true", children: /* @__PURE__ */ jsx(IconMail, { size: 14 }) }),
      /* @__PURE__ */ jsx("span", { children: "\u5C0F\u539F\u90AE\u4EF6" })
    ] }),
    snap.bootstrap?.legacyConflict?.detected === true ? /* @__PURE__ */ jsxs("div", { className: "fmail-legacy-banner", role: "status", "data-testid": "fmail-settings-legacy-conflict", children: [
      /* @__PURE__ */ jsx("span", { children: "\u68C0\u6D4B\u5230\u65E7\u7248 dsh-mail \u63D2\u4EF6\u4ECD\u5728\u8FD0\u884C\uFF0C\u5EFA\u8BAE\u5728\u63D2\u4EF6\u7BA1\u7406\u4E2D\u505C\u7528\u65E7\u7248\u4EE5\u542F\u7528\u539F\u751F\u5BF9\u8BDD\u5FEB\u6377\u5165\u53E3\u3002" }),
      /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-btn-compact", onClick: () => void store.refreshBootstrap(), children: "\u91CD\u65B0\u68C0\u6D4B" })
    ] }) : null,
    /* @__PURE__ */ jsxs("section", { className: "fmail-settings-card", "aria-label": "\u90AE\u7BB1\u8FDE\u63A5", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-settings-card-head", children: [
        /* @__PURE__ */ jsxs("h3", { className: "fmail-settings-card-title", children: [
          /* @__PURE__ */ jsx(IconMail, { size: 15 }),
          /* @__PURE__ */ jsx("span", { children: "\u90AE\u7BB1\u8FDE\u63A5" })
        ] }),
        /* @__PURE__ */ jsxs("span", { className: "fmail-status-pill", "data-tone": pill.tone, children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-status-dot", "aria-hidden": "true" }),
          pill.label
        ] })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-settings-row", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-settings-meta", children: [
          /* @__PURE__ */ jsxs("span", { children: [
            "\u4F01\u4E1A\u90AE\u7BB1\uFF1A",
            auth?.email ?? "\u672A\u5173\u8054"
          ] }),
          /* @__PURE__ */ jsxs("span", { children: [
            "\u6700\u8FD1\u9A8C\u8BC1\uFF1A",
            lastVerifiedLabel
          ] })
        ] }),
        /* @__PURE__ */ jsx("p", { role: "status", "aria-live": "polite", className: "fmail-settings-copy", children: copy.text })
      ] }),
      /* @__PURE__ */ jsx("div", { className: "fmail-settings-actions", children: auth?.state === "authorizing" ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: () => void store.cancelAuth(), children: "\u53D6\u6D88" }) : copy.mode === "start" && copy.actionLabel ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", "data-variant": "primary", onClick: () => void store.startAuth(), children: copy.actionLabel }) : copy.mode === "refresh" && copy.actionLabel ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: () => void store.refreshBootstrap(), children: copy.actionLabel }) : connected ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: () => void store.startAuth(true), children: "\u91CD\u65B0\u9A8C\u8BC1" }) : null })
    ] }),
    connected ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
      /* @__PURE__ */ jsxs("section", { className: "fmail-settings-card", "aria-label": "\u540C\u6B65\u4E0E\u53D1\u9001\u7A97\u53E3", children: [
        /* @__PURE__ */ jsxs("h3", { className: "fmail-settings-card-title", children: [
          /* @__PURE__ */ jsx(IconSliders, { size: 15 }),
          /* @__PURE__ */ jsx("span", { children: "\u540C\u6B65\u4E0E\u53D1\u9001\u7A97\u53E3" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-settings-control-row", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-settings-label-col", children: [
            /* @__PURE__ */ jsx("label", { htmlFor: "fmail-sync-interval", className: "fmail-settings-label", children: "\u540E\u53F0\u540C\u6B65\u95F4\u9694" }),
            /* @__PURE__ */ jsx("span", { className: "fmail-settings-hint", children: "\u9762\u677F\u6253\u5F00\u4E14\u65E0\u7F16\u8F91\u8349\u7A3F\u65F6\u9759\u9ED8\u5237\u65B0\uFF0815\u20133600 \u79D2\uFF09" })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-settings-control-col", children: [
            /* @__PURE__ */ jsx("div", { className: "fmail-preset-group", role: "group", "aria-label": "\u540E\u53F0\u540C\u6B65\u95F4\u9694\u9884\u8BBE", children: SYNC_PRESETS.map((preset) => /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-preset-btn",
                "data-active": Number(settings.syncIntervalSec) === preset.sec ? "true" : "false",
                onClick: () => setSettings((s) => ({ ...s, syncIntervalSec: preset.sec })),
                children: preset.label
              },
              preset.sec
            )) }),
            /* @__PURE__ */ jsx(
              "input",
              {
                id: "fmail-sync-interval",
                type: "number",
                className: "fmail-input fmail-settings-number",
                "aria-label": "\u540E\u53F0\u540C\u6B65\u95F4\u9694\uFF0815\u20133600 \u79D2\uFF09",
                "aria-invalid": syncInvalid || void 0,
                min: 15,
                max: 3600,
                value: settings.syncIntervalSec,
                onChange: (e) => setSettings((s) => ({ ...s, syncIntervalSec: Number(e.target.value) }))
              }
            ),
            syncInvalid ? /* @__PURE__ */ jsx("span", { className: "fmail-danger-note", role: "alert", children: "\u8BF7\u8F93\u5165 15\u20133600 \u4E4B\u95F4\u7684\u79D2\u6570" }) : null
          ] })
        ] }),
        supportsOab ? /* @__PURE__ */ jsxs("div", { className: "fmail-settings-control-row", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-settings-label-col", children: [
            /* @__PURE__ */ jsx("label", { htmlFor: "fmail-oab-interval", className: "fmail-settings-label", children: "\u901A\u8BAF\u5F55\u5237\u65B0\u95F4\u9694" }),
            /* @__PURE__ */ jsx("span", { className: "fmail-settings-hint", children: "\u4F01\u4E1A\u901A\u8BAF\u5F55\u4F4E\u9891\u5237\u65B0\u5468\u671F\uFF083600\u201386400 \u79D2\uFF09" })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-settings-control-col", children: [
            /* @__PURE__ */ jsx(
              "input",
              {
                id: "fmail-oab-interval",
                type: "number",
                className: "fmail-input fmail-settings-number",
                "aria-label": "\u901A\u8BAF\u5F55\u5237\u65B0\u95F4\u9694\uFF083600\u201386400 \u79D2\uFF09",
                "aria-invalid": oabInvalid || void 0,
                min: 3600,
                max: 86400,
                value: settings.oabSyncIntervalSec,
                onChange: (e) => setSettings((s) => ({ ...s, oabSyncIntervalSec: Number(e.target.value) }))
              }
            ),
            oabInvalid ? /* @__PURE__ */ jsx("span", { className: "fmail-danger-note", role: "alert", children: "\u8BF7\u8F93\u5165 3600\u201386400 \u4E4B\u95F4\u7684\u79D2\u6570" }) : null
          ] })
        ] }) : /* @__PURE__ */ jsxs("div", { className: "fmail-settings-control-row", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-settings-label-col", children: [
            /* @__PURE__ */ jsx("span", { className: "fmail-settings-label", children: "\u4F01\u4E1A\u901A\u8BAF\u5F55" }),
            /* @__PURE__ */ jsx("span", { className: "fmail-settings-hint", children: "\u5F53\u524D\u73AF\u5883\u6682\u672A\u63A5\u5165\u4F01\u4E1A\u901A\u8BAF\u5F55\uFF0C\u4EC5\u57FA\u4E8E\u6700\u8FD1\u534F\u4F5C\u90AE\u4EF6\u8054\u60F3\u3002" })
          ] }),
          /* @__PURE__ */ jsx("span", { className: "fmail-status-pill", "data-tone": "idle", children: "\u672A\u542F\u7528" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-settings-control-row", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-settings-label-col", children: [
            /* @__PURE__ */ jsx("label", { htmlFor: "fmail-undo-delay", className: "fmail-settings-label", children: "\u53D1\u9001\u64A4\u9500\u7A97\u53E3" }),
            /* @__PURE__ */ jsx("span", { className: "fmail-settings-hint", children: "\u70B9\u51FB\u53D1\u9001\u540E\u5141\u8BB8\u672C\u5730\u64A4\u9500\u7684\u7B49\u5F85\u65F6\u95F4\uFF080\u201310000 \u6BEB\u79D2\uFF09" })
          ] }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-settings-control-col", children: [
            /* @__PURE__ */ jsx("div", { className: "fmail-preset-group", role: "group", "aria-label": "\u53D1\u9001\u64A4\u9500\u7A97\u53E3\u9884\u8BBE", children: UNDO_PRESETS.map((preset) => /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-preset-btn",
                "data-active": Number(settings.undoDelayMs) === preset.ms ? "true" : "false",
                onClick: () => setSettings((s) => ({ ...s, undoDelayMs: preset.ms })),
                children: preset.label
              },
              preset.ms
            )) }),
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-inline-link",
                onClick: () => setShowCustomUndoMs((prev) => !prev),
                children: showCustomUndoMs ? "\u6536\u8D77\u81EA\u5B9A\u4E49\u6BEB\u79D2" : "\u81EA\u5B9A\u4E49\u6BEB\u79D2"
              }
            ),
            showCustomUndoMs ? /* @__PURE__ */ jsx(
              "input",
              {
                id: "fmail-undo-delay",
                type: "number",
                className: "fmail-input fmail-settings-number",
                "aria-label": "\u53D1\u9001\u64A4\u9500\u7A97\u53E3\uFF080\u201310000 \u6BEB\u79D2\uFF09",
                "aria-invalid": undoInvalid || void 0,
                min: 0,
                max: 1e4,
                value: settings.undoDelayMs,
                onChange: (e) => setSettings((s) => ({ ...s, undoDelayMs: Number(e.target.value) }))
              }
            ) : null,
            undoInvalid ? /* @__PURE__ */ jsx("span", { className: "fmail-danger-note", role: "alert", children: "\u8BF7\u8F93\u5165 0\u201310000 \u4E4B\u95F4\u7684\u6BEB\u79D2\u6570" }) : null
          ] })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-settings-control-row fmail-settings-row-stacked", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-settings-label-col", children: [
            /* @__PURE__ */ jsx("label", { htmlFor: "fmail-signature", className: "fmail-settings-label", children: "\u4E2A\u4EBA\u90AE\u4EF6\u7B7E\u540D" }),
            /* @__PURE__ */ jsx("span", { className: "fmail-settings-hint", children: "\u65B0\u5EFA\u8349\u7A3F\u4E0E\u5957\u7528\u6A21\u677F\u65F6\u81EA\u52A8\u9644\u52A0\uFF08\u7EAF\u6587\u672C\uFF0C\u6700\u591A 2000 \u5B57\uFF09" })
          ] }),
          /* @__PURE__ */ jsx("div", { className: "fmail-settings-control-col", children: /* @__PURE__ */ jsx(
            "textarea",
            {
              id: "fmail-signature",
              className: "fmail-input fmail-settings-textarea",
              "aria-label": "\u4E2A\u4EBA\u90AE\u4EF6\u7B7E\u540D",
              maxLength: 2e3,
              placeholder: "\u4F8B\u5982\uFF1A\u5F20\u4E09 \xB7 \u5E73\u53F0\u7814\u53D1\u90E8",
              value: settings.signatureText ?? "",
              onChange: (e) => setSettings((s) => ({ ...s, signatureText: e.target.value }))
            }
          ) })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-settings-control-row fmail-settings-row-stacked", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-settings-label-col", children: [
            /* @__PURE__ */ jsx("label", { htmlFor: "fmail-internal-domains", className: "fmail-settings-label", children: "\u989D\u5916\u5185\u90E8\u57DF\u540D" }),
            /* @__PURE__ */ jsx("span", { className: "fmail-settings-hint", children: "\u5DF2\u81EA\u52A8\u8BC6\u522B\u672C\u4F01\u4E1A\u90AE\u7BB1\u57DF\u540D\uFF0C\u5982\u9700\u989D\u5916\u6DFB\u52A0\u5B50\u516C\u53F8\u6216\u534F\u4F5C\u57DF\u540D\u53EF\u6309\u884C\u586B\u5199" })
          ] }),
          /* @__PURE__ */ jsx("div", { className: "fmail-settings-control-col", children: /* @__PURE__ */ jsx(
            "textarea",
            {
              id: "fmail-internal-domains",
              className: "fmail-input fmail-settings-textarea",
              "aria-label": "\u672C\u673A\u5185\u90E8\u57DF\u540D\u5217\u8868",
              placeholder: "corp.example",
              value: domainsText,
              onChange: (e) => {
                const nextText = e.target.value;
                setDomainsText(nextText);
                const parsed = nextText.split(/[\n,;]+/u).map((item) => item.trim().toLowerCase()).filter(Boolean);
                setSettings((s) => ({ ...s, internalDomains: parsed }));
              }
            }
          ) })
        ] }),
        cardNotice?.section === "settings" ? /* @__PURE__ */ jsx("div", { role: "status", className: cardNotice.tone === "error" ? "fmail-danger-note" : "fmail-settings-hint", children: cardNotice.text }) : null,
        /* @__PURE__ */ jsxs("div", { className: "fmail-settings-actions", children: [
          dirty ? /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-btn",
              disabled: busy,
              onClick: revertSettings,
              children: "\u653E\u5F03\u4FEE\u6539"
            }
          ) : null,
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-btn",
              "data-variant": "primary",
              disabled: busy || !dirty || hasSettingsValidationError,
              onClick: () => void saveSettings(),
              children: "\u4FDD\u5B58\u8BBE\u7F6E"
            }
          )
        ] })
      ] }),
      /* @__PURE__ */ jsxs("section", { className: "fmail-settings-card", "aria-label": "\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-settings-card-head", children: [
          /* @__PURE__ */ jsxs("h3", { className: "fmail-settings-card-title", children: [
            /* @__PURE__ */ jsx(IconShieldCheck, { size: 15 }),
            /* @__PURE__ */ jsx("span", { children: "\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA" })
          ] }),
          /* @__PURE__ */ jsxs("span", { className: "fmail-badge", children: [
            parsedProtectedLines.length,
            " \u4EBA"
          ] })
        ] }),
        /* @__PURE__ */ jsx("p", { className: "fmail-settings-hint", children: "\u6BCF\u884C\u4E00\u4E2A\u90AE\u7BB1\u5730\u5740\u3002\u5411\u540D\u5355\u4E2D\u5730\u5740\u53D1\u9001\u90AE\u4EF6\u524D\u4F1A\u8981\u6C42\u518D\u6B21\u786E\u8BA4\u3002" }),
        !protectedList.available ? /* @__PURE__ */ jsxs("div", { className: "fmail-danger-note", children: [
          "\u5F53\u524D\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u7B56\u7565\u4E0D\u53EF\u7528\uFF0C\u53D1\u9001\u5DF2\u88AB\u963B\u6B62\u3002",
          inlineConfirm.isArmed("reset_protected") ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
            /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-inline-action", "data-variant": "danger", disabled: busy, onClick: () => void resetProtected(), children: "\u786E\u8BA4\u91CD\u7F6E\u4E3A\u7A7A\u540D\u5355" }),
            /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-inline-action", disabled: busy, onClick: () => inlineConfirm.disarm(), children: "\u53D6\u6D88" })
          ] }) : /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-inline-action", disabled: busy, onClick: () => inlineConfirm.arm("reset_protected"), children: "\u91CD\u7F6E\u4E3A\u7A7A\u540D\u5355" })
        ] }) : null,
        /* @__PURE__ */ jsx(
          "textarea",
          {
            className: "fmail-input",
            rows: 4,
            "aria-label": "\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u90AE\u7BB1\u5217\u8868",
            "aria-invalid": invalidProtectedEmails.length > 0 || void 0,
            value: protectedList.recipientsText,
            disabled: !protectedList.available,
            onChange: (e) => setProtectedList((p) => ({ ...p, recipientsText: e.target.value }))
          }
        ),
        invalidProtectedEmails.length > 0 ? /* @__PURE__ */ jsxs("div", { className: "fmail-danger-note", role: "alert", children: [
          "\u683C\u5F0F\u5F02\u5E38\uFF1A",
          invalidProtectedEmails.slice(0, 3).join("\u3001")
        ] }) : null,
        cardNotice?.section === "protected" ? /* @__PURE__ */ jsx("div", { role: "status", className: cardNotice.tone === "error" ? "fmail-danger-note" : "fmail-settings-hint", children: cardNotice.text }) : null,
        /* @__PURE__ */ jsx("div", { className: "fmail-settings-actions", children: /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn",
            "data-variant": "primary",
            disabled: busy || !protectedList.available || !protectedDirty || invalidProtectedEmails.length > 0,
            onClick: () => void saveProtected(),
            children: "\u4FDD\u5B58\u540D\u5355"
          }
        ) })
      ] }),
      /* @__PURE__ */ jsxs("section", { className: "fmail-settings-card", "aria-label": "\u5916\u90E8\u56FE\u7247\u4FE1\u4EFB\u53D1\u4EF6\u4EBA", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-settings-card-head", children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-settings-label-col", children: [
            /* @__PURE__ */ jsxs("h3", { className: "fmail-settings-card-title", children: [
              /* @__PURE__ */ jsx(IconShieldCheck, { size: 15 }),
              /* @__PURE__ */ jsx("span", { children: "\u5916\u90E8\u56FE\u7247\u4FE1\u4EFB\u53D1\u4EF6\u4EBA" })
            ] }),
            /* @__PURE__ */ jsx("span", { className: "fmail-settings-hint", children: "\u6253\u5F00\u4EE5\u4E0B\u53D1\u4EF6\u4EBA\u7684\u6B63\u5E38\u90AE\u4EF6\u65F6\uFF0C\u5C06\u81EA\u52A8\u901A\u8FC7\u5B89\u5168\u4EE3\u7406\u52A0\u8F7D\u5916\u90E8\u56FE\u7247\u3002" })
          ] }),
          (settings.trustedImageSenders?.length ?? 0) > 0 ? inlineConfirm.isArmed("clear_trusted") ? /* @__PURE__ */ jsxs("div", { className: "fmail-settings-actions", children: [
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                "data-variant": "danger",
                disabled: busy,
                onClick: () => void updateTrustedSenders([], "\u5DF2\u6E05\u7A7A\u5916\u90E8\u56FE\u7247\u4FE1\u4EFB\u53D1\u4EF6\u4EBA"),
                children: "\u786E\u8BA4\u6E05\u7A7A"
              }
            ),
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                disabled: busy,
                onClick: () => inlineConfirm.disarm(),
                children: "\u53D6\u6D88"
              }
            )
          ] }) : /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact",
              disabled: busy,
              onClick: () => inlineConfirm.arm("clear_trusted"),
              children: "\u6E05\u7A7A\u5168\u90E8"
            }
          ) : null
        ] }),
        (settings.trustedImageSenders?.length ?? 0) === 0 ? /* @__PURE__ */ jsx("p", { className: "fmail-settings-hint", children: "\u6682\u65E0\u4FE1\u4EFB\u53D1\u4EF6\u4EBA\u3002\u9605\u8BFB\u90AE\u4EF6\u65F6\u70B9\u51FB\u300C\u59CB\u7EC8\u4FE1\u4EFB\u6B64\u53D1\u4EF6\u4EBA\u300D\u540E\u4F1A\u51FA\u73B0\u5728\u8FD9\u91CC\u3002" }) : (settings.trustedImageSenders ?? []).map((email) => /* @__PURE__ */ jsxs("div", { className: "fmail-binding-row", "data-testid": "fmail-trusted-image-sender-row", children: [
          /* @__PURE__ */ jsx("span", { className: "fmail-binding-label", children: email }),
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              className: "fmail-btn fmail-btn-compact",
              disabled: busy,
              onClick: () => void updateTrustedSenders(
                (settings.trustedImageSenders ?? []).filter((item) => item !== email),
                `\u5DF2\u79FB\u9664\u4FE1\u4EFB\u53D1\u4EF6\u4EBA\uFF1A${email}`
              ),
              children: "\u79FB\u9664"
            }
          )
        ] }, email))
      ] }),
      /* @__PURE__ */ jsxs("section", { className: "fmail-settings-card", "aria-label": "\u8054\u7CFB\u4EBA\u7ED1\u5B9A", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-settings-label-col", children: [
          /* @__PURE__ */ jsxs("h3", { className: "fmail-settings-card-title", children: [
            /* @__PURE__ */ jsx(IconUsers, { size: 15 }),
            /* @__PURE__ */ jsx("span", { children: "\u8054\u7CFB\u4EBA\u7ED1\u5B9A" })
          ] }),
          /* @__PURE__ */ jsx("span", { className: "fmail-settings-hint", children: "\u5C06\u5E38\u7528\u79F0\u547C\u56FA\u5B9A\u6620\u5C04\u5230\u6307\u5B9A\u90AE\u7BB1\uFF0C\u6536\u4EF6\u4EBA\u8054\u60F3\u65F6\u4F18\u5148\u63A8\u8350\u3002" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-binding-form", children: [
          /* @__PURE__ */ jsx(
            "input",
            {
              type: "text",
              className: "fmail-input",
              "aria-label": "\u5E38\u7528\u79F0\u547C\u6216\u59D3\u540D",
              placeholder: "\u5E38\u7528\u79F0\u547C\u6216\u59D3\u540D",
              value: newName,
              onChange: (e) => setNewName(e.target.value)
            }
          ),
          /* @__PURE__ */ jsx(
            "input",
            {
              type: "email",
              className: "fmail-input",
              "aria-label": "\u90AE\u7BB1\u5730\u5740",
              placeholder: "\u90AE\u7BB1\u5730\u5740",
              value: newEmail,
              onChange: (e) => setNewEmail(e.target.value)
            }
          ),
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: busy, onClick: () => void addBinding(), children: "\u6DFB\u52A0" })
        ] }),
        bindings.length === 0 ? /* @__PURE__ */ jsx("p", { className: "fmail-settings-hint", children: "\u6682\u65E0\u7ED1\u5B9A\u8BB0\u5F55\u3002" }) : bindings.map((b) => /* @__PURE__ */ jsxs("div", { className: "fmail-binding-row", children: [
          /* @__PURE__ */ jsxs("span", { className: "fmail-binding-label", children: [
            b.displayName,
            " \u2192 ",
            b.email
          ] }),
          pendingDeleteBinding === b.normalizedName ? /* @__PURE__ */ jsxs("div", { className: "fmail-settings-actions", children: [
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                "data-variant": "danger",
                disabled: busy,
                onClick: () => void removeBinding(b.normalizedName),
                children: "\u786E\u8BA4\u5220\u9664"
              }
            ),
            /* @__PURE__ */ jsx(
              "button",
              {
                type: "button",
                className: "fmail-btn fmail-btn-compact",
                disabled: busy,
                onClick: () => setPendingDeleteBinding(null),
                children: "\u53D6\u6D88"
              }
            )
          ] }) : /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: busy, onClick: () => setPendingDeleteBinding(b.normalizedName), children: "\u5220\u9664" })
        ] }, b.normalizedName)),
        cardNotice?.section === "bindings" ? /* @__PURE__ */ jsx("div", { role: "status", className: cardNotice.tone === "error" ? "fmail-danger-note" : "fmail-settings-hint", children: cardNotice.text }) : null
      ] })
    ] }) : null,
    /* @__PURE__ */ jsxs("details", { className: "fmail-diag-drawer", children: [
      /* @__PURE__ */ jsxs("summary", { className: "fmail-diag-summary", children: [
        /* @__PURE__ */ jsx(IconActivity, { size: 14 }),
        /* @__PURE__ */ jsx("span", { children: "\u73AF\u5883\u8BCA\u65AD" })
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-diag-body", children: [
        /* @__PURE__ */ jsxs("div", { className: "fmail-diag-row", children: [
          /* @__PURE__ */ jsx("span", { children: "\u8FDE\u63A5\u72B6\u6001" }),
          /* @__PURE__ */ jsx("span", { children: pill.label })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-diag-row", children: [
          /* @__PURE__ */ jsx("span", { children: "\u90AE\u4EF6\u670D\u52A1" }),
          /* @__PURE__ */ jsx("span", { children: snap.bootstrap?.transport?.available ? "\u53EF\u7528" : "\u4E0D\u53EF\u7528" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-diag-row", children: [
          /* @__PURE__ */ jsx("span", { children: "\u6587\u4EF6\u5939\u89D2\u8272\u8BC6\u522B" }),
          /* @__PURE__ */ jsx("span", { children: supportsFolderRole ? "\u652F\u6301" : "\u672A\u542F\u7528" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-diag-row", children: [
          /* @__PURE__ */ jsx("span", { children: "\u5DF2\u53D1\u9001\u7BB1\u6838\u5BF9" }),
          /* @__PURE__ */ jsx("span", { children: supportsSentLookup ? "\u652F\u6301" : "\u672A\u542F\u7528" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-diag-row", children: [
          /* @__PURE__ */ jsx("span", { children: "\u4F01\u4E1A\u901A\u8BAF\u5F55" }),
          /* @__PURE__ */ jsx("span", { children: supportsOab ? "\u5DF2\u542F\u7528" : "\u672A\u63A5\u5165" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-diag-row", children: [
          /* @__PURE__ */ jsx("span", { children: "\u9644\u4EF6\u5B89\u5168\u4E0B\u8F7D" }),
          /* @__PURE__ */ jsx("span", { children: supportsAttachmentDownload ? "\u652F\u6301" : "\u672A\u542F\u7528" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-diag-row", children: [
          /* @__PURE__ */ jsx("span", { children: "\u53D1\u540E\u64A4\u56DE" }),
          /* @__PURE__ */ jsx("span", { children: supportsRecall ? "\u652F\u6301" : "\u672A\u542F\u7528" })
        ] }),
        /* @__PURE__ */ jsxs("div", { className: "fmail-diag-row", children: [
          /* @__PURE__ */ jsx("span", { children: "\u540C\u6B65 / \u64A4\u9500\u53C2\u6570" }),
          /* @__PURE__ */ jsxs("span", { children: [
            settings.syncIntervalSec,
            " \u79D2 / ",
            settings.undoDelayMs,
            " \u6BEB\u79D2"
          ] })
        ] })
      ] })
    ] }),
    notice ? /* @__PURE__ */ jsx("div", { role: "status", "aria-live": "polite", className: "fmail-settings-notice", "data-tone": noticeTone, children: notice }) : null
  ] });
}

// src/ui/styles/tokens.css
var tokens_default2 = '/* All rules are scoped under .fmail-root / .fmail-settings.\n * Only live DSH semantic tokens (CORP-DSH-DESIGN-036 \xA72.2 & ui-theme design-platform.css)\n * feed these aliases. No invented --dsw-* fallback or bare color literal is allowed.\n *\n * Dual-theme hierarchy notes:\n * - In DSH light mode, bg-base / bg-layer-1 / bg-layer-2 are all pure white; subtle\n *   surfaces and skeletons therefore derive from label-primary mixed into bg-layer-1.\n * - In DSH dark mode, border-l4 is translucent white; shadows derive from bg-mask-1\n *   so floating panels never emit a bright white halo.\n * - Status foregrounds mix the host state hue with label-primary so both light and\n *   dark palettes clear WCAG AA (4.5:1) against their tinted surfaces. */\n.fmail-root,\n.fmail-settings {\n  --fmail-bg: var(--dsw-alias-bg-base);\n  --fmail-surface: var(--dsw-alias-bg-layer-1);\n  --fmail-surface-recessed: color-mix(in srgb, var(--dsw-alias-label-primary) 2.5%, var(--dsw-alias-bg-base));\n  --fmail-surface-subtle: color-mix(in srgb, var(--dsw-alias-label-primary) 4%, var(--dsw-alias-bg-layer-1));\n  --fmail-skeleton: var(--dsw-alias-bg-skeleton);\n  --fmail-overlay: var(--dsw-alias-bg-layer-2);\n  --fmail-backdrop: var(--dsw-alias-bg-mask-1);\n  --fmail-border-subtle: var(--dsw-alias-border-l2);\n  --fmail-border: var(--dsw-alias-border-l3);\n  --fmail-border-strong: var(--dsw-alias-border-l4);\n  --fmail-card-border: var(--dsw-alias-settings-card-stroke);\n  --fmail-text: var(--dsw-alias-label-primary);\n  --fmail-text-secondary: color-mix(in srgb, var(--dsw-alias-label-primary) 78%, var(--dsw-alias-label-secondary));\n  --fmail-text-muted: var(--dsw-alias-label-secondary);\n  --fmail-text-tertiary: color-mix(in srgb, var(--dsw-alias-label-secondary) 72%, var(--dsw-alias-label-tertiary));\n  --fmail-accent: var(--dsw-alias-state-business-primary);\n  --fmail-accent-fg: color-mix(in srgb, var(--dsw-alias-state-business-primary) 72%, var(--dsw-alias-label-primary));\n  --fmail-accent-bg: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);\n  --fmail-accent-border: color-mix(in srgb, var(--dsw-alias-state-business-primary) 28%, transparent);\n  --fmail-accent-glow: color-mix(in srgb, var(--dsw-alias-state-business-primary) 9%, transparent);\n  --fmail-accent-text: var(--dsw-alias-label-primary-foreground);\n  --fmail-button-primary: var(--dsw-alias-button-primary-fill);\n  --fmail-button-primary-hover: var(--dsw-alias-button-primary-hover);\n  --fmail-hover: var(--dsw-alias-interactive-bg-hover);\n  --fmail-focus-glow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent);\n  --fmail-warn-bg: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);\n  --fmail-warn-text: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 52%, var(--dsw-alias-label-primary));\n  --fmail-warn-border: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 36%, transparent);\n  --fmail-danger-bg: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);\n  --fmail-danger-hover-bg: color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, transparent);\n  --fmail-danger-text: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary));\n  --fmail-danger-border: color-mix(in srgb, var(--dsw-alias-state-error-primary) 36%, transparent);\n  --fmail-success-bg: color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent);\n  --fmail-success-border: color-mix(in srgb, var(--dsw-alias-state-success-primary) 34%, transparent);\n  --fmail-success-text: color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, var(--dsw-alias-label-primary));\n  --fmail-focus-width: var(--dsw-focus-ring-width);\n  --fmail-radius-xs: var(--dsw-radius-xs);\n  --fmail-radius-sm: var(--dsw-radius-sm);\n  --fmail-radius-md: var(--dsw-radius-md);\n  --fmail-radius-lg: var(--dsw-radius-lg);\n  --fmail-radius-xl: var(--dsw-radius-xl);\n  --fmail-hairline: 0.5px;\n  --fmail-ease: var(--ds-ease-in-out);\n  --fmail-dur-instant: var(--fui-dur-instant, 80ms);\n  --fmail-dur-fast: var(--fui-dur-fast, 110ms);\n  --fmail-dur-base: var(--fui-dur-base, 150ms);\n  --fmail-dur-sheet: var(--fui-dur-sheet, 180ms);\n  --fmail-dur-skeleton: var(--fui-dur-skeleton, 1600ms);\n  --fmail-dur-spin: var(--fui-dur-spin, 800ms);\n  --fmail-dur-delay-loader: var(--fui-dur-delay-loader, 150ms);\n  --fmail-elevated-rim: var(--fui-elevated-rim, inset 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent));\n  --fmail-ease-enter: var(--fui-ease-enter, cubic-bezier(0.16, 1, 0.3, 1));\n  --fmail-ease-exit: var(--fui-ease-exit, cubic-bezier(0.4, 0, 1, 1));\n  --fmail-ease-state: var(--fui-ease-state, var(--ds-ease-in-out));\n  interpolate-size: allow-keywords;\n  --fmail-font-title: var(--dsw-font-m-18);\n  --fmail-font-heading: var(--dsw-font-base-strong-16);\n  --fmail-font: var(--dsw-font-s-14);\n  --fmail-font-strong: var(--dsw-font-s-strong-14);\n  --fmail-font-ui: var(--dsw-font-xs-13);\n  --fmail-font-ui-strong: var(--dsw-font-xs-strong-13);\n  --fmail-font-meta: var(--dsw-font-xxs-12);\n  --fmail-font-meta-strong: var(--dsw-font-xxs-strong-12);\n  --fmail-font-caption: var(--dsw-font-xxxs-11);\n  --fmail-font-caption-strong: var(--dsw-font-xxxs-strong-11);\n  --fmail-font-mono: var(--ds-font-family-code);\n  --fmail-shadow-sm: 0 1px 3px color-mix(in srgb, var(--dsw-alias-bg-mask-1) 28%, transparent);\n  --fmail-shadow: 0 16px 36px color-mix(in srgb, var(--dsw-alias-bg-mask-1) 62%, transparent),\n    0 4px 12px color-mix(in srgb, var(--dsw-alias-bg-mask-1) 36%, transparent);\n  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);\n  color: var(--fmail-text);\n  background: var(--fmail-bg);\n  font: var(--fmail-font);\n}\n\n.fmail-capsule,\n.fmail-quick-overlay-layer,\n.fmail-global-toast,\n.fmail-right-pane,\n.fmail-chat-card,\n.fmail-auth-card {\n  --fmail-dur-instant: var(--fui-dur-instant, 80ms);\n  --fmail-dur-fast: var(--fui-dur-fast, 110ms);\n  --fmail-dur-base: var(--fui-dur-base, 150ms);\n  --fmail-dur-sheet: var(--fui-dur-sheet, 180ms);\n  --fmail-dur-skeleton: var(--fui-dur-skeleton, 1600ms);\n  --fmail-dur-spin: var(--fui-dur-spin, 800ms);\n  --fmail-dur-delay-loader: var(--fui-dur-delay-loader, 150ms);\n  --fmail-elevated-rim: var(--fui-elevated-rim, inset 0 1px 0 color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent));\n  --fmail-ease-enter: var(--fui-ease-enter, cubic-bezier(0.16, 1, 0.3, 1));\n  --fmail-ease-exit: var(--fui-ease-exit, cubic-bezier(0.4, 0, 1, 1));\n  --fmail-ease-state: var(--fui-ease-state, var(--ds-ease-in-out));\n  interpolate-size: allow-keywords;\n}\n\n@keyframes fmail-disclosure-in {\n  from {\n    opacity: 0;\n    transform: translateY(-4px);\n  }\n  to {\n    opacity: 1;\n    transform: translateY(0);\n  }\n}\n\n@keyframes fmail-indeterminate-slide {\n  0% {\n    transform: translateX(-100%) scaleX(0.32);\n  }\n  50% {\n    transform: translateX(65%) scaleX(0.55);\n  }\n  100% {\n    transform: translateX(220%) scaleX(0.32);\n  }\n}\n\n@keyframes fmail-highlight-pulse {\n  0% {\n    box-shadow: 0 0 0 0 color-mix(in srgb, var(--dsw-alias-state-business-primary) 32%, transparent);\n  }\n  60% {\n    box-shadow: 0 0 0 4px color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent);\n  }\n  100% {\n    box-shadow: var(--fmail-focus-glow);\n  }\n}\n\n@keyframes fmail-fade-in {\n  from {\n    opacity: 0;\n  }\n  to {\n    opacity: 1;\n  }\n}\n\n@keyframes fmail-fade-out {\n  from {\n    opacity: 1;\n  }\n  to {\n    opacity: 0;\n  }\n}\n\n@keyframes fmail-popover-in-down {\n  from {\n    opacity: 0;\n    transform: translateY(-4px) scale(0.97);\n  }\n  to {\n    opacity: 1;\n    transform: translateY(0) scale(1);\n  }\n}\n\n@keyframes fmail-popover-in-up {\n  from {\n    opacity: 0;\n    transform: translateY(4px) scale(0.97);\n  }\n  to {\n    opacity: 1;\n    transform: translateY(0) scale(1);\n  }\n}\n\n@keyframes fmail-modal-in {\n  from {\n    opacity: 0;\n    transform: translateY(6px) scale(0.985);\n  }\n  to {\n    opacity: 1;\n    transform: translateY(0) scale(1);\n  }\n}\n\n@keyframes fmail-modal-out {\n  from {\n    opacity: 1;\n    transform: translateY(0) scale(1);\n  }\n  to {\n    opacity: 0;\n    transform: translateY(4px) scale(0.985);\n  }\n}\n\n@keyframes fmail-drawer-in {\n  from {\n    opacity: 0;\n    transform: translateX(24px);\n  }\n  to {\n    opacity: 1;\n    transform: translateX(0);\n  }\n}\n\n@keyframes fmail-drawer-out {\n  from {\n    opacity: 1;\n    transform: translateX(0);\n  }\n  to {\n    opacity: 0;\n    transform: translateX(24px);\n  }\n}\n\n@keyframes fmail-toast-in {\n  from {\n    opacity: 0;\n    transform: translateY(-8px) scale(0.98);\n  }\n  to {\n    opacity: 1;\n    transform: translateY(0) scale(1);\n  }\n}\n\n@keyframes fmail-toast-out {\n  from {\n    opacity: 1;\n    transform: translateY(0) scale(1);\n  }\n  to {\n    opacity: 0;\n    transform: translateY(-6px) scale(0.98);\n  }\n}\n\n@keyframes fmail-quick-in {\n  from {\n    opacity: 0;\n    transform: translateY(8px) scale(0.97);\n  }\n  to {\n    opacity: 1;\n    transform: translateY(0) scale(1);\n  }\n}\n\n@keyframes fmail-quick-out {\n  from {\n    opacity: 1;\n    transform: translateY(0) scale(1);\n  }\n  to {\n    opacity: 0;\n    transform: translateY(6px) scale(0.98);\n  }\n}\n\n@media (max-resolution: 1.5dppx) {\n  .fmail-root,\n  .fmail-settings {\n    --fmail-hairline: 1px;\n    --fmail-border: var(--dsw-alias-border-l2);\n    --fmail-border-strong: var(--dsw-alias-border-l3);\n  }\n}\n\n@media (pointer: coarse) {\n  .fmail-root .fmail-chip-remove,\n  .fmail-root .fmail-entity-pill,\n  .fmail-root .fmail-filter-pill,\n  .fmail-root .fmail-filter-trigger,\n  .fmail-root .fmail-prio-chip {\n    min-height: 44px;\n    min-width: 44px;\n  }\n}\n\n.fmail-root :focus-visible,\n.fmail-settings :focus-visible {\n  outline: var(--fmail-focus-width) solid var(--fmail-accent);\n  outline-offset: 2px;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .fmail-root,\n  .fmail-root[data-fui-scope],\n  .fmail-settings,\n  .fmail-capsule,\n  .fmail-quick-overlay-layer,\n  .fmail-global-toast,\n  .fmail-right-pane,\n  .fmail-chat-card,\n  .fmail-auth-card {\n    --fmail-dur-fast: 0.01ms;\n    --fmail-dur-base: 0.01ms;\n    --fmail-dur-sheet: 0.01ms;\n  }\n  .fmail-root,\n  .fmail-root *,\n  .fmail-settings,\n  .fmail-settings *,\n  .fmail-capsule,\n  .fmail-capsule *,\n  .fmail-quick-overlay-layer,\n  .fmail-quick-overlay-layer *,\n  .fmail-global-toast,\n  .fmail-right-pane,\n  .fmail-right-pane *,\n  .fmail-chat-card,\n  .fmail-chat-card *,\n  .fmail-auth-card,\n  .fmail-auth-card * {\n    scroll-behavior: auto !important;\n  }\n  .fmail-root .fmail-skeleton-line,\n  .fmail-root .fmail-skeleton-block,\n  .fmail-root .fmail-skeleton-btn,\n  .fmail-root .fmail-auth-live-dot,\n  .fmail-root .fmail-reader-loading-bar::after,\n  .fmail-root .fmail-wb-commitment[data-highlighted="true"] {\n    animation: none !important;\n  }\n  .fmail-root .fmail-reader-loading-bar {\n    opacity: 1 !important;\n    background: var(--fmail-accent);\n    animation: none !important;\n  }\n  .fmail-root .fmail-auth-brand-pulse {\n    animation: none !important;\n    display: none;\n  }\n  .fmail-root .fmail-btn:active:not(:disabled),\n  .fmail-root .fmail-filter-trigger:active:not(:disabled),\n  .fmail-root .fmail-workspace-tab:active:not(:disabled),\n  .fmail-root .fmail-prio-chip:active:not(:disabled),\n  .fmail-root .fmail-entity-pill:active:not(:disabled),\n  .fmail-root .fmail-thread-row:active:not(:disabled),\n  .fmail-root .fmail-snooze-option:active:not(:disabled),\n  .fmail-root .fmail-more-option:active:not(:disabled),\n  .fmail-capsule-main:active:not(:disabled),\n  .fmail-capsule-open:active:not(:disabled),\n  .fmail-quick-btn:active:not(:disabled),\n  .fmail-quick-prompt-btn:active:not(:disabled),\n  .fmail-quick-dock-btn:active:not(:disabled),\n  .fmail-chat-btn:active:not(:disabled),\n  .fmail-chat-row-btn:active:not(:disabled),\n  .fmail-chat-pill-btn:active:not(:disabled),\n  .fmail-dock-chip-btn:active:not(:disabled),\n  .fmail-dock-chip-remove:active:not(:disabled) {\n    transform: none !important;\n  }\n  .fmail-root .fmail-contact-drawer,\n  .fmail-root .fmail-thread-list,\n  .fmail-root .fmail-entity-popover,\n  .fmail-root .fmail-batch-bar,\n  .fmail-root .fmail-undo-bar,\n  .fmail-root .fmail-job-confirm,\n  .fmail-root .fmail-right-pane-reply,\n  .fmail-dock-chip {\n    animation: fmail-fade-in var(--fmail-dur-instant) ease-out !important;\n  }\n  .fmail-root .fmail-modal-backdrop,\n  .fmail-root .fmail-modal,\n  .fmail-root .fmail-wb-drawer-backdrop,\n  .fmail-root .fmail-wb-drawer,\n  .fmail-root .fmail-compose-panel,\n  .fmail-root .fmail-toast,\n  .fmail-root .fmail-folder-menu,\n  .fmail-root .fmail-filter-popover,\n  .fmail-root .fmail-snooze-popover,\n  .fmail-root .fmail-more-menu,\n  .fmail-root .fmail-suggest-menu,\n  .fmail-quick-overlay-layer,\n  .fmail-quick-overlay-card,\n  .fmail-global-toast {\n    animation: fmail-fade-in var(--fmail-dur-instant) ease-out !important;\n  }\n  .fmail-root [data-motion="closing"],\n  .fmail-quick-overlay-layer[data-motion="closing"],\n  .fmail-quick-overlay-layer[data-pinned="true"],\n  .fmail-quick-overlay-card[data-motion="closing"],\n  .fmail-global-toast[data-motion="closing"] {\n    animation: none !important;\n  }\n}\n';

// src/ui/styles/layout.css
var layout_default = '.fmail-root {\n  container-name: fmail-root;\n  container-type: inline-size;\n  box-sizing: border-box;\n  position: relative;\n  display: flex;\n  flex-direction: column;\n  height: 100%;\n  min-height: 0;\n  width: 100%;\n  padding: 16px;\n  gap: 10px;\n  background: var(--fmail-bg);\n  color: var(--fmail-text);\n  overflow: hidden;\n}\n\n.fmail-root *,\n.fmail-settings * {\n  box-sizing: border-box;\n}\n\n.fmail-root .fmail-icon,\n.fmail-settings .fmail-icon {\n  display: inline-block;\n  flex: 0 0 auto;\n  vertical-align: middle;\n}\n\n.fmail-brand-mark {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 24px;\n  height: 24px;\n  flex-shrink: 0;\n  border-radius: var(--fmail-radius-xs);\n  background: var(--fmail-accent-bg);\n  color: var(--fmail-accent-fg);\n}\n\n.fmail-title-brand {\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n  min-width: 0;\n}\n\n.fmail-toast {\n  position: fixed;\n  top: calc(var(--dsh-frame-top-clearance, 0px) + 12px);\n  left: 0;\n  right: 0;\n  margin-inline: auto;\n  width: fit-content;\n  z-index: var(--fui-z-toast, 1100);\n  max-width: min(420px, calc(100% - 32px));\n  padding: 8px 14px;\n  border-radius: 999px;\n  corner-shape: round;\n  border: 0;\n  background: var(--fmail-overlay);\n  color: var(--fmail-text);\n  font: var(--fmail-font-meta-strong);\n  box-shadow: var(--dsw-elevation-panel), var(--fmail-elevated-rim);\n  pointer-events: none;\n  animation: fmail-toast-in var(--fmail-dur-base) var(--fmail-ease-enter);\n}\n\n.fmail-toast[data-motion="closing"] {\n  animation: fmail-toast-out 100ms var(--fmail-ease-exit) forwards;\n}\n\n.fmail-topbar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px 12px;\n  flex-wrap: nowrap;\n  min-height: 40px;\n  padding-top: var(--dsh-frame-top-clearance, 0px);\n  padding-left: var(--dsh-frame-leading-clearance, 0px);\n  padding-bottom: 10px;\n  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);\n  -webkit-app-region: drag;\n}\n\n.fmail-topbar button,\n.fmail-topbar a,\n.fmail-topbar input,\n.fmail-topbar select {\n  -webkit-app-region: no-drag;\n}\n\n.fmail-topbar-left {\n  display: flex;\n  align-items: center;\n  gap: 12px;\n  min-width: 0;\n  flex: 1 1 auto;\n  flex-wrap: nowrap;\n}\n\n.fmail-topbar-right {\n  display: flex;\n  align-items: center;\n  gap: 4px;\n  min-width: 0;\n  flex: 0 0 auto;\n  flex-wrap: nowrap;\n}\n\n.fmail-toolbar-divider {\n  width: var(--fmail-hairline);\n  height: 16px;\n  margin: 0 4px;\n  background: var(--fmail-border);\n  flex-shrink: 0;\n}\n\n.fmail-icon-spin {\n  animation: fmail-auth-spin var(--fmail-dur-spin) linear infinite;\n}\n\n.fmail-title {\n  margin: 0;\n  font: var(--fmail-font-title);\n  font-weight: 500;\n  letter-spacing: -0.015em;\n  white-space: nowrap;\n  color: var(--fmail-text);\n}\n\n.fmail-main-grid {\n  display: flex;\n  flex: 1;\n  min-height: 0;\n  gap: 0;\n  overflow: hidden;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--fmail-radius-lg);\n  background: var(--fmail-surface);\n  box-shadow: var(--fmail-shadow-sm);\n}\n\n.fmail-list-col {\n  width: clamp(284px, 27cqi, 344px);\n  flex-shrink: 0;\n  display: flex;\n  flex-direction: column;\n  min-height: 0;\n  border-right: var(--fmail-hairline) solid var(--fmail-border);\n  background: var(--fmail-surface-recessed);\n  overflow: hidden;\n}\n\n.fmail-reader-col {\n  container-name: fmail-detail;\n  container-type: inline-size;\n  flex: 1;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  min-height: 0;\n  background: var(--fmail-surface);\n  overflow: hidden;\n}\n\n.fmail-root .fmail-sync-clock {\n  font: var(--fmail-font-meta);\n  color: var(--fmail-text-tertiary);\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n\n.fmail-root .fmail-btn-count {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 18px;\n  height: 18px;\n  padding: 0 5px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--fmail-accent-bg);\n  border: var(--fmail-hairline) solid var(--fmail-accent-border);\n  color: var(--fmail-accent-fg);\n  font: var(--fmail-font-caption-strong);\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-root .fmail-list-toolbar {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding: 8px 12px 6px;\n  background: var(--fmail-surface-recessed);\n  flex-shrink: 0;\n}\n\n.fmail-root .fmail-list-filter-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  min-width: 0;\n  flex-wrap: nowrap;\n}\n\n.fmail-root .fmail-list-filter-pills {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  min-width: 0;\n  flex-wrap: nowrap;\n  overflow: hidden;\n}\n\n.fmail-root .fmail-filter-popover-wrap {\n  position: relative;\n  flex: 0 0 auto;\n}\n\n.fmail-root .fmail-filter-trigger {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 24px;\n  padding: 0 8px;\n  border-radius: 999px;\n  corner-shape: round;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  background: var(--fmail-surface);\n  color: var(--fmail-text-muted);\n  font: var(--fmail-font-meta);\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color 100ms var(--fmail-ease), border-color 100ms var(--fmail-ease), color 100ms var(--fmail-ease), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-filter-trigger:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-root .fmail-filter-trigger[data-active="true"] {\n  background: var(--fmail-accent-bg);\n  border-color: var(--fmail-accent-border);\n  color: var(--fmail-accent-fg);\n  font-weight: 500;\n}\n\n@media (hover: hover) {\n  .fmail-root .fmail-filter-trigger:hover {\n    background: var(--fmail-hover);\n    color: var(--fmail-text);\n  }\n}\n\n.fmail-root .fmail-filter-trigger-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 14px;\n  height: 14px;\n  padding: 0 3px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--fmail-accent);\n  color: var(--fmail-accent-text);\n  font: var(--fmail-font-caption-strong);\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-root .fmail-filter-popover {\n  position: absolute;\n  top: calc(100% + 6px);\n  right: 0;\n  z-index: var(--fui-z-popover, 100);\n  width: 248px;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding: 12px;\n  border: 0;\n  border-radius: var(--fmail-radius-md);\n  background: var(--fmail-overlay);\n  box-shadow: var(--dsw-elevation-panel), var(--fmail-elevated-rim);\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  scrollbar-width: thin;\n  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;\n  transform-origin: top right;\n  animation: fmail-popover-in-down var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-filter-popover[data-placement="top-right"] {\n  transform-origin: bottom right;\n  animation-name: fmail-popover-in-up;\n}\n\n.fmail-root .fmail-filter-popover[data-placement="bottom-left"] {\n  transform-origin: top left;\n}\n\n.fmail-root .fmail-filter-popover[data-placement="top-left"] {\n  transform-origin: bottom left;\n  animation-name: fmail-popover-in-up;\n}\n\n.fmail-root .fmail-filter-section {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.fmail-root .fmail-filter-section-title {\n  font: var(--fmail-font-caption-strong);\n  color: var(--fmail-text-tertiary);\n}\n\n.fmail-root .fmail-filter-section-chips {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 5px;\n}\n\n.fmail-root .fmail-filter-popover-footer {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  padding-top: 8px;\n  border-top: var(--fmail-hairline) solid var(--fmail-border-subtle);\n}\n\n.fmail-root .fmail-search-row {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n}\n\n.fmail-root .fmail-search-kbd {\n  flex: 0 0 auto;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 18px;\n  height: 18px;\n  padding: 0 4px;\n  border-radius: var(--fmail-radius-xs);\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text-tertiary);\n  font-family: var(--fmail-font-mono);\n  font-size: 11px;\n  line-height: 1;\n}\n\n.fmail-root .fmail-list-count-meta {\n  font: var(--fmail-font-caption);\n  color: var(--fmail-text-tertiary);\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n  flex-shrink: 0;\n}\n\n@container fmail-root (max-width: 1080px) {\n  .fmail-root .fmail-sync-clock {\n    display: none;\n  }\n}\n\n@container fmail-root (max-width: 920px) {\n  .fmail-main-grid[data-mobile-view="list"] .fmail-reader-col {\n    display: none;\n  }\n  .fmail-main-grid[data-mobile-view="list"] .fmail-list-col {\n    width: 100%;\n    flex: 1;\n    border-right: 0;\n  }\n  .fmail-main-grid[data-mobile-view="reader"] .fmail-list-col {\n    display: none;\n  }\n  .fmail-main-grid[data-mobile-view="reader"] .fmail-btn.fmail-back-btn {\n    display: inline-flex;\n  }\n}\n\n@container fmail-root (max-width: 720px) {\n  .fmail-root {\n    padding: 10px 12px;\n    gap: 8px;\n  }\n  .fmail-topbar {\n    flex-wrap: wrap;\n    gap: 8px;\n    padding-bottom: 6px;\n  }\n  .fmail-topbar-left,\n  .fmail-topbar-right {\n    flex-wrap: wrap;\n    gap: 6px;\n  }\n  .fmail-toolbar-divider {\n    display: none;\n  }\n  .fmail-root .fmail-topbar .fmail-btn {\n    min-height: 30px;\n    padding: 0 9px;\n    font: var(--fmail-font-meta-strong);\n  }\n  .fmail-root .fmail-topbar .fmail-btn-icon {\n    padding: 0;\n  }\n}\n\n@container fmail-root (max-width: 519px) {\n  .fmail-topbar-left,\n  .fmail-topbar-right {\n    width: 100%;\n  }\n  .fmail-folder-picker {\n    flex: 1;\n  }\n  .fmail-folder-trigger {\n    width: 100%;\n    max-width: none;\n    justify-content: space-between;\n  }\n  .fmail-auth-card {\n    padding: 24px 20px 20px;\n    gap: 16px;\n  }\n  .fmail-auth-identity {\n    flex-wrap: wrap;\n    padding: 10px 12px;\n  }\n  .fmail-auth-identity-tag {\n    margin-left: 26px;\n  }\n}\n\n.fmail-banner {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 8px 12px;\n  padding: 10px 12px;\n  border-radius: var(--fmail-radius-md);\n  border: var(--fmail-hairline) solid var(--fmail-warn-border);\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n  font-size: 13px;\n}\n\n.fmail-offline-banner {\n  border-color: var(--fmail-border);\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text-muted);\n}\n\n.fmail-offline-note {\n  margin: 0;\n  display: flex;\n  align-items: center;\n  gap: 7px;\n  padding: 8px 12px;\n  border-radius: var(--fmail-radius-md);\n  background: var(--fmail-surface-subtle);\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-auth-stage {\n  background:\n    radial-gradient(640px 280px at 50% 18%, var(--fmail-accent-glow), transparent 72%),\n    var(--fmail-bg);\n  overflow: auto;\n}\n\n.fmail-auth-card {\n  margin: auto;\n  width: min(432px, 100%);\n  padding: 30px 30px 24px;\n  border: var(--fmail-hairline) solid var(--fmail-card-border);\n  border-radius: var(--fmail-radius-xl);\n  background: var(--fmail-surface);\n  box-shadow: var(--fmail-shadow), inset 0 1px 0 color-mix(in srgb, var(--fmail-surface) 80%, transparent);\n  display: flex;\n  flex-direction: column;\n  gap: 16px;\n}\n\n.fmail-auth-card-skeleton {\n  align-items: stretch;\n  gap: 16px;\n}\n\n.fmail-auth-header {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  text-align: center;\n  gap: 8px;\n}\n\n.fmail-auth-brand {\n  position: relative;\n  width: 56px;\n  height: 56px;\n  margin-bottom: 6px;\n  display: grid;\n  place-items: center;\n  border-radius: 16px;\n  background: linear-gradient(145deg, var(--fmail-accent-bg), var(--fmail-surface-subtle));\n  border: var(--fmail-hairline) solid var(--fmail-accent-border);\n  box-shadow: 0 6px 18px color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);\n}\n\n.fmail-auth-brand-svg {\n  display: block;\n}\n\n.fmail-auth-brand-pulse {\n  position: absolute;\n  inset: -1px;\n  border-radius: 17px;\n  border: 1.5px solid var(--fmail-accent);\n  pointer-events: none;\n  animation: fmail-auth-pulse 1.9s cubic-bezier(0.22, 1, 0.36, 1) infinite;\n}\n\n@keyframes fmail-auth-pulse {\n  0% {\n    transform: scale(1);\n    opacity: 0.6;\n  }\n  100% {\n    transform: scale(1.3);\n    opacity: 0;\n  }\n}\n\n@keyframes fmail-auth-spin {\n  to {\n    transform: rotate(360deg);\n  }\n}\n\n.fmail-auth-subtitle-live {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 7px;\n  color: var(--fmail-accent-fg);\n  font-weight: 500;\n}\n\n.fmail-auth-live-dot {\n  width: 7px;\n  height: 7px;\n  flex-shrink: 0;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--fmail-accent);\n  animation: fmail-skeleton-pulse var(--fmail-dur-skeleton) var(--fmail-ease) infinite;\n}\n\n.fmail-auth-title {\n  margin: 0;\n  font: var(--fmail-font-title);\n  font-size: 20px;\n  line-height: 28px;\n  font-weight: 500;\n  letter-spacing: -0.018em;\n  color: var(--fmail-text);\n}\n\n.fmail-auth-subtitle {\n  margin: 0;\n  max-width: 34ch;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-auth-identity {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  min-width: 0;\n  padding: 11px 14px;\n  border-radius: var(--fmail-radius-lg);\n  background: var(--fmail-surface-subtle);\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  cursor: default;\n  user-select: text;\n}\n\n.fmail-auth-identity-icon {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 28px;\n  height: 28px;\n  flex-shrink: 0;\n  border-radius: var(--fmail-radius-sm);\n  background: var(--fmail-surface);\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  color: var(--fmail-accent-fg);\n}\n\n.fmail-auth-identity-email {\n  flex: 1;\n  min-width: 0;\n  font-size: 13.5px;\n  font-weight: 500;\n  line-height: 20px;\n  letter-spacing: -0.005em;\n  font-variant-numeric: tabular-nums;\n  color: var(--fmail-text);\n  overflow-wrap: anywhere;\n}\n\n.fmail-auth-identity-tag {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  flex-shrink: 0;\n  padding: 2px 8px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--fmail-surface);\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  font-size: 11.5px;\n  line-height: 16px;\n  font-weight: 500;\n  color: var(--fmail-text-muted);\n  white-space: nowrap;\n}\n\n.fmail-auth-status {\n  display: flex;\n  align-items: flex-start;\n  gap: 9px;\n  padding: 10px 13px;\n  border-radius: var(--fmail-radius-md);\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text-muted);\n  font-size: 13px;\n  line-height: 19px;\n}\n\n.fmail-auth-status[data-tone="info"] {\n  border-color: var(--fmail-accent-border);\n  background: var(--fmail-accent-bg);\n  color: var(--fmail-text);\n}\n\n.fmail-auth-status[data-tone="info"] .fmail-auth-status-icon {\n  color: var(--fmail-accent-fg);\n}\n\n.fmail-auth-status[data-tone="warn"] {\n  border-color: var(--fmail-warn-border);\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n}\n\n.fmail-auth-status[data-tone="danger"] {\n  border-color: var(--fmail-danger-border);\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n}\n\n.fmail-auth-status-icon {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n  height: 19px;\n}\n\n.fmail-auth-status-text {\n  min-width: 0;\n}\n\n.fmail-auth-steps {\n  margin: 0;\n  padding: 12px 14px;\n  list-style: none;\n  display: flex;\n  flex-direction: column;\n  gap: 9px;\n  border-radius: var(--fmail-radius-md);\n  background: var(--fmail-accent-bg);\n  border: var(--fmail-hairline) solid var(--fmail-accent-border);\n}\n\n.fmail-auth-steps-horizontal {\n  flex-direction: row;\n  flex-wrap: nowrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.fmail-auth-steps-horizontal .fmail-auth-step {\n  gap: 6px;\n  font-size: 11.5px;\n  white-space: nowrap;\n}\n\n@container fmail-root (max-width: 460px) {\n  .fmail-auth-steps-horizontal {\n    flex-direction: column;\n    align-items: flex-start;\n  }\n}\n\n.fmail-auth-step {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  font-size: 12.5px;\n  line-height: 18px;\n  color: var(--fmail-text);\n}\n\n.fmail-auth-step-dot {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 19px;\n  height: 19px;\n  flex-shrink: 0;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--fmail-surface);\n  border: var(--fmail-hairline) solid var(--fmail-accent-border);\n  color: var(--fmail-accent-fg);\n  font: var(--fmail-font-caption-strong);\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-auth-actions {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin-top: 2px;\n}\n\n.fmail-auth-actions:empty {\n  display: none;\n}\n\n.fmail-auth-cta {\n  width: 100%;\n  min-height: 40px;\n  padding: 8px 16px;\n  font-size: 14px;\n  font-weight: 500;\n  border-radius: var(--fmail-radius-md);\n}\n\n.fmail-btn-spinner {\n  width: 14px;\n  height: 14px;\n  border-radius: 999px;\n  corner-shape: round;\n  border: 1.75px solid currentColor;\n  border-right-color: transparent;\n  animation: fmail-auth-spin var(--fmail-dur-spin) linear infinite;\n}\n\n.fmail-auth-trust {\n  display: flex;\n  flex-direction: column;\n  gap: 7px;\n  padding-top: 14px;\n  border-top: var(--fmail-hairline) solid var(--fmail-border);\n}\n\n.fmail-auth-trust-row {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--fmail-text-tertiary);\n}\n\n.fmail-auth-trust-icon {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n  height: 18px;\n  color: var(--fmail-text-tertiary);\n}\n\n.fmail-nowrap {\n  white-space: nowrap;\n}\n\n.fmail-auth-checking-label {\n  text-align: center;\n  font-size: 12.5px;\n  line-height: 18px;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-auth-copy {\n  margin: 0;\n  font-size: 13px;\n  line-height: 20px;\n  color: var(--fmail-text);\n}\n\n.fmail-skeleton-title {\n  width: 42%;\n  height: 20px;\n  margin-top: 2px;\n}\n\n.fmail-skeleton-sm {\n  width: 62%;\n}\n\n.fmail-skeleton-md {\n  width: 65%;\n}\n\n.fmail-skeleton-block {\n  height: 50px;\n  border-radius: var(--fmail-radius-lg);\n  background: var(--fmail-skeleton);\n  animation: fmail-skeleton-pulse var(--fmail-dur-skeleton) var(--fmail-ease) infinite;\n}\n\n.fmail-skeleton-btn {\n  height: 40px;\n  border-radius: var(--fmail-radius-md);\n  background: var(--fmail-skeleton);\n  animation: fmail-skeleton-pulse var(--fmail-dur-skeleton) var(--fmail-ease) infinite;\n}\n\n.fmail-sr-only {\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  overflow: hidden;\n  clip-path: inset(50%);\n  white-space: nowrap;\n}\n\n.fmail-settings {\n  container-name: fmail-settings;\n  container-type: inline-size;\n  max-width: 720px;\n  padding: 8px 0;\n  background: transparent;\n  display: flex;\n  flex-direction: column;\n  gap: 20px;\n  color: var(--fmail-text);\n}\n\n.fmail-settings-page-title {\n  margin: 0;\n  display: inline-flex;\n  align-items: center;\n  gap: 10px;\n  font: var(--fmail-font-title);\n  font-weight: 500;\n  letter-spacing: -0.015em;\n  color: var(--fmail-text);\n}\n\n.fmail-settings-card {\n  border: var(--fmail-hairline) solid var(--fmail-card-border);\n  border-radius: var(--fmail-radius-xl);\n  background: var(--dsw-alias-settings-card-fill);\n  padding: 16px 18px;\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n}\n\n.fmail-settings-card-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.fmail-settings-card-title {\n  margin: 0;\n  display: inline-flex;\n  align-items: center;\n  gap: 7px;\n  font-size: 14px;\n  line-height: 20px;\n  font-weight: 500;\n  color: var(--fmail-text);\n}\n\n.fmail-status-pill {\n  display: inline-flex;\n  align-items: center;\n  align-self: flex-start;\n  gap: 6px;\n  max-width: 100%;\n  padding: 2px 8px;\n  border-radius: 999px;\n  corner-shape: round;\n  font-size: 11px;\n  line-height: 16px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text-muted);\n  white-space: nowrap;\n}\n\n.fmail-status-dot {\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  corner-shape: round;\n  background: currentColor;\n}\n\n.fmail-status-pill[data-tone="ok"] {\n  border-color: var(--fmail-success-border);\n  background: var(--fmail-success-bg);\n  color: var(--fmail-success-text);\n}\n\n.fmail-status-pill[data-tone="warn"] {\n  border-color: var(--fmail-warn-border);\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n}\n\n.fmail-status-pill[data-tone="error"] {\n  border-color: var(--fmail-danger-border);\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n}\n\n.fmail-settings-row {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.fmail-settings-actions {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n\n.fmail-settings-meta {\n  display: flex;\n  flex-wrap: wrap;\n  justify-content: space-between;\n  gap: 4px 12px;\n  font-size: 12px;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-settings-copy {\n  margin: 0;\n  font-size: 13px;\n  line-height: 20px;\n}\n\n.fmail-settings-hint {\n  margin: 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-settings-control-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 10px 16px;\n  padding-top: 12px;\n  border-top: var(--fmail-hairline) solid var(--fmail-border);\n}\n\n.fmail-settings-row-stacked {\n  flex-direction: column;\n  align-items: stretch;\n  gap: 8px;\n}\n\n.fmail-settings-row-stacked .fmail-settings-control-col {\n  width: 100%;\n  justify-content: stretch;\n}\n\n.fmail-settings-label-col {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  min-width: 0;\n  flex: 1;\n}\n\n.fmail-settings-label {\n  font-size: 13px;\n  font-weight: 500;\n  color: var(--fmail-text);\n}\n\n.fmail-settings-control-col {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  justify-content: flex-end;\n  gap: 8px;\n}\n\n.fmail-preset-group {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  padding: 3px;\n  border-radius: var(--fmail-radius-sm);\n  border: var(--fmail-hairline) solid var(--fmail-border-subtle);\n  background: var(--fmail-surface-recessed);\n}\n\n.fmail-preset-btn {\n  padding: 3px 9px;\n  border: 0;\n  border-radius: var(--fmail-radius-xs);\n  background: transparent;\n  color: var(--fmail-text-muted);\n  font: var(--fmail-font-meta);\n  cursor: pointer;\n  transition: background-color 100ms var(--fmail-ease), color 100ms var(--fmail-ease), box-shadow 100ms var(--fmail-ease);\n}\n\n@media (hover: hover) {\n  .fmail-preset-btn:hover {\n    background: var(--fmail-hover);\n    color: var(--fmail-text);\n  }\n}\n\n.fmail-preset-btn[data-active="true"] {\n  background: var(--fmail-surface);\n  color: var(--fmail-text);\n  font-weight: 500;\n  box-shadow: var(--fmail-shadow-sm);\n}\n\n.fmail-settings-number {\n  width: 96px;\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-settings .fmail-settings-textarea {\n  width: 100%;\n  min-height: 68px;\n  resize: vertical;\n}\n\n.fmail-settings-notice {\n  padding: 8px 12px;\n  border-radius: var(--fmail-radius-sm);\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  background: var(--fmail-surface-subtle);\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--fmail-text-secondary);\n}\n\n.fmail-settings-notice[data-tone="ok"] {\n  border-color: var(--fmail-success-border);\n  background: var(--fmail-success-bg);\n  color: var(--fmail-success-text);\n}\n\n.fmail-settings-notice[data-tone="error"] {\n  border-color: var(--fmail-danger-border);\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n}\n\n.fmail-diag-drawer {\n  border-top: var(--fmail-hairline) solid var(--fmail-border);\n  padding-top: 8px;\n}\n\n.fmail-diag-drawer::details-content {\n  overflow: hidden;\n  transition: block-size var(--fmail-dur-base) var(--fmail-ease-enter), opacity var(--fmail-dur-base) var(--fmail-ease-enter), content-visibility var(--fmail-dur-base) allow-discrete;\n}\n\n.fmail-diag-summary {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  cursor: pointer;\n  font-size: 12px;\n  font-weight: 500;\n  color: var(--fmail-text-muted);\n  user-select: none;\n  padding: 4px 0;\n}\n\n@media (hover: hover) {\n  .fmail-diag-summary:hover {\n    color: var(--fmail-text);\n  }\n}\n\n.fmail-diag-body {\n  margin-top: 8px;\n  padding: 10px 14px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--fmail-radius-lg);\n  background: var(--dsw-alias-settings-card-fill);\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  font-size: 12px;\n}\n\n.fmail-diag-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-diag-row > span:last-child {\n  color: var(--fmail-text);\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-binding-form {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr) auto;\n  align-items: center;\n  gap: 8px;\n}\n\n.fmail-binding-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding-top: 8px;\n  border-top: var(--fmail-hairline) solid var(--fmail-border);\n  font-size: 13px;\n}\n\n.fmail-binding-label {\n  min-width: 0;\n  overflow-wrap: anywhere;\n  color: var(--fmail-text);\n}\n\n.fmail-inline-action {\n  margin-left: 8px;\n}\n\n@container fmail-settings (max-width: 519px) {\n  .fmail-settings-meta {\n    flex-direction: column;\n  }\n  .fmail-settings-number {\n    max-width: none;\n  }\n  .fmail-binding-form {\n    grid-template-columns: minmax(0, 1fr);\n  }\n  .fmail-binding-form .fmail-btn {\n    justify-self: start;\n  }\n  .fmail-binding-row {\n    flex-wrap: wrap;\n  }\n}\n\n.fmail-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 5px;\n  height: 32px;\n  min-height: 32px;\n  padding: 0 11px;\n  border-radius: var(--fmail-radius-sm);\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  background: var(--fmail-surface);\n  color: var(--fmail-text);\n  font: var(--fmail-font-ui-strong);\n  white-space: nowrap;\n  cursor: pointer;\n  transition: background-color 100ms var(--fmail-ease), border-color 100ms var(--fmail-ease),\n    box-shadow 100ms var(--fmail-ease), transform 80ms var(--fmail-ease);\n}\n\n.fmail-btn-compact {\n  height: 28px;\n  min-height: 28px;\n  padding: 0 9px;\n  font: var(--fmail-font-meta-strong);\n}\n\n.fmail-btn-icon {\n  width: 30px;\n  min-width: 30px;\n  height: 30px;\n  min-height: 30px;\n  padding: 0;\n}\n\n@media (hover: hover) {\n  .fmail-btn:hover:not(:disabled) {\n    background: var(--fmail-hover);\n    border-color: var(--fmail-border-strong);\n  }\n}\n\n.fmail-btn:active:not(:disabled) {\n  transform: translateY(0.5px) scale(0.985);\n}\n\n.fmail-btn[data-variant="primary"] {\n  background: var(--fmail-button-primary);\n  color: var(--fmail-accent-text);\n  border-color: var(--fmail-button-primary);\n}\n\n@media (hover: hover) {\n  .fmail-btn[data-variant="primary"]:hover:not(:disabled) {\n    background: var(--fmail-button-primary-hover);\n    border-color: var(--fmail-button-primary-hover);\n  }\n}\n\n.fmail-btn[data-variant="accent"] {\n  background: var(--fmail-accent-bg);\n  color: var(--fmail-accent-fg);\n  border-color: var(--fmail-accent-border);\n}\n\n@media (hover: hover) {\n  .fmail-btn[data-variant="accent"]:hover:not(:disabled) {\n    background: color-mix(in srgb, var(--fmail-accent) 16%, transparent);\n    border-color: color-mix(in srgb, var(--fmail-accent) 42%, transparent);\n  }\n}\n\n.fmail-btn[data-variant="danger"] {\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n  border-color: var(--fmail-danger-border);\n}\n\n@media (hover: hover) {\n  .fmail-btn[data-variant="danger"]:hover:not(:disabled) {\n    background: var(--fmail-danger-hover-bg);\n  }\n}\n\n.fmail-btn-toolbar {\n  border-color: transparent;\n  background: transparent;\n  color: var(--fmail-text-secondary);\n  padding: 0 9px;\n}\n\n.fmail-btn-toolbar.fmail-btn-compact {\n  padding: 0 7px;\n  gap: 4px;\n}\n\n@media (hover: hover) {\n  .fmail-btn-toolbar:hover:not(:disabled) {\n    background: var(--fmail-hover);\n    border-color: transparent;\n    color: var(--fmail-text);\n  }\n}\n\n.fmail-btn[data-variant="ghost"] {\n  background: transparent;\n  border-color: transparent;\n  color: var(--fmail-text-muted);\n}\n\n@media (hover: hover) {\n  .fmail-btn[data-variant="ghost"]:hover:not(:disabled) {\n    background: var(--fmail-hover);\n    color: var(--fmail-text);\n  }\n}\n\n.fmail-btn:disabled {\n  opacity: 0.48;\n  cursor: not-allowed;\n}\n\n.fmail-btn[data-variant="primary"]:disabled {\n  opacity: 1;\n  background: var(--fmail-surface-subtle);\n  border-color: var(--fmail-border);\n  color: var(--fmail-text-tertiary);\n}\n\n/* Placed after .fmail-btn so desktop dual-pane mode hides the back button cleanly. */\n.fmail-btn.fmail-back-btn {\n  display: none;\n}\n\n.fmail-folder-picker {\n  position: relative;\n  min-width: 0;\n}\n\n.fmail-folder-trigger {\n  max-width: 240px;\n}\n\n.fmail-folder-trigger > span {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.fmail-folder-menu {\n  position: absolute;\n  top: calc(100% + 4px);\n  left: 0;\n  z-index: var(--fui-z-popover, 100);\n  min-width: 210px;\n  max-width: min(320px, 70cqi);\n  max-height: 280px;\n  overflow: auto;\n  overscroll-behavior: contain;\n  padding: 4px;\n  border: 0;\n  border-radius: var(--fmail-radius-md);\n  background: var(--fmail-overlay);\n  box-shadow: var(--dsw-elevation-panel), var(--fmail-elevated-rim);\n  scrollbar-width: thin;\n  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;\n  transform-origin: top left;\n  animation: fmail-popover-in-down var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-folder-menu[data-placement="top-left"] {\n  transform-origin: bottom left;\n  animation-name: fmail-popover-in-up;\n}\n\n.fmail-folder-menu[data-placement="bottom-right"] {\n  transform-origin: top right;\n}\n\n.fmail-folder-menu[data-placement="top-right"] {\n  transform-origin: bottom right;\n  animation-name: fmail-popover-in-up;\n}\n\n.fmail-folder-option {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  width: 100%;\n  min-height: 30px;\n  padding: 5px 8px;\n  border: 0;\n  border-radius: var(--fmail-radius-sm);\n  background: transparent;\n  color: var(--fmail-text);\n  font: var(--fmail-font-ui);\n  text-align: left;\n  cursor: pointer;\n  transition: background-color 100ms var(--fmail-ease);\n}\n\n.fmail-folder-option[data-selected="true"] {\n  background: var(--fmail-hover);\n}\n\n@media (hover: hover) {\n  .fmail-folder-option:hover {\n    background: var(--fmail-hover);\n  }\n}\n\n.fmail-folder-option-label {\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n  min-width: 0;\n}\n\n.fmail-folder-icon {\n  flex: 0 0 auto;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-folder-divider {\n  height: var(--fmail-hairline);\n  margin: 4px 6px;\n  background: var(--fmail-border-subtle);\n}\n\n.fmail-folder-option-trailing {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  flex-shrink: 0;\n}\n\n.fmail-folder-check {\n  color: var(--fmail-accent-fg);\n  flex: 0 0 auto;\n}\n\n.fmail-folder-chevron {\n  color: var(--fmail-text-tertiary);\n  flex: 0 0 auto;\n  transition: transform 140ms var(--fmail-ease);\n}\n\n.fmail-chevron-rotated {\n  transform: rotate(180deg);\n}\n\n.fmail-folder-trigger-text {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.fmail-count {\n  color: var(--fmail-text-tertiary);\n  font: var(--fmail-font-caption-strong);\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-search-box {\n  position: relative;\n  display: flex;\n  align-items: center;\n  width: 100%;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--fmail-radius-md);\n  background: var(--fmail-surface);\n  padding: 0 9px;\n  height: 32px;\n  gap: 7px;\n  transition: border-color 100ms var(--fmail-ease), box-shadow 100ms var(--fmail-ease);\n}\n\n.fmail-search-box:focus-within {\n  border-color: var(--fmail-accent);\n  box-shadow: var(--fmail-focus-glow);\n}\n\n.fmail-search-icon {\n  flex: 0 0 auto;\n  color: var(--fmail-text-tertiary);\n}\n\n.fmail-search-input {\n  flex: 1;\n  min-width: 0;\n  border: 0;\n  background: transparent;\n  color: var(--fmail-text);\n  font: var(--fmail-font-meta);\n  outline: none;\n  padding: 0;\n}\n\n.fmail-search-input::placeholder {\n  color: var(--fmail-text-tertiary);\n}\n\n.fmail-search-clear {\n  flex: 0 0 auto;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 18px;\n  height: 18px;\n  border: 0;\n  border-radius: var(--fmail-radius-xs);\n  background: transparent;\n  color: var(--fmail-text-tertiary);\n  cursor: pointer;\n  padding: 0;\n  font-size: 14px;\n  line-height: 1;\n}\n\n@media (hover: hover) {\n  .fmail-search-clear:hover {\n    background: var(--fmail-hover);\n    color: var(--fmail-text);\n  }\n}\n\n.fmail-filter-pill {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 24px;\n  padding: 0 9px;\n  border-radius: 999px;\n  corner-shape: round;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  background: var(--fmail-surface);\n  color: var(--fmail-text-muted);\n  font: var(--fmail-font-meta);\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color 100ms var(--fmail-ease), border-color 100ms var(--fmail-ease), color 100ms var(--fmail-ease), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-filter-trigger:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n@media (hover: hover) {\n  .fmail-filter-pill:hover {\n    background: var(--fmail-hover);\n    color: var(--fmail-text);\n  }\n}\n\n.fmail-filter-pill[data-active="true"] {\n  background: var(--fmail-accent-bg);\n  border-color: var(--fmail-accent-border);\n  color: var(--fmail-accent-fg);\n  font-weight: 500;\n}\n\n/* Host sidebar trailing badge renders outside .fmail-root, so reference live tokens directly. */\n.fmail-sidebar-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 18px;\n  height: 18px;\n  padding: 0 5px;\n  border-radius: var(--dsw-radius-xl);\n  font: var(--dsw-font-xxxs-strong-11);\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n\n.fmail-sidebar-badge[data-tone="unread"] {\n  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 88%, var(--dsw-alias-label-primary));\n  color: var(--dsw-alias-label-primary-foreground);\n}\n\n.fmail-sidebar-badge[data-tone="warn"] {\n  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 52%, var(--dsw-alias-label-primary));\n}\n';

// src/ui/styles/list-reader.css
var list_reader_default = `.fmail-root .fmail-list-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
  scrollbar-width: thin;
  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;
}

.fmail-root .fmail-message-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.fmail-root .fmail-list-item {
  position: relative;
  display: flex;
  align-items: stretch;
  margin: 0;
  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);
  background: transparent;
  transition: background-color var(--fmail-dur-instant) var(--fmail-ease-state);
}

.fmail-root .fmail-message-list > .fmail-list-item:nth-child(n + 16) {
  content-visibility: auto;
  contain-intrinsic-size: auto none auto 74px;
}

.fmail-root .fmail-list-check-slot {
  display: inline-flex;
  align-items: flex-start;
  justify-content: center;
  padding: 12px 0 0 8px;
  flex: 0 0 auto;
  opacity: 0;
  cursor: pointer;
  transition: opacity 100ms var(--fmail-ease);
}

.fmail-root .fmail-list-item:focus-within .fmail-list-check-slot,
.fmail-root .fmail-list-item[data-batch-mode="true"] .fmail-list-check-slot,
.fmail-root .fmail-list-check-slot[data-checked="true"] {
  opacity: 1;
}

@media (hover: hover) {
  .fmail-root .fmail-list-item:hover .fmail-list-check-slot {
    opacity: 1;
  }
}

@media (hover: hover) {
  .fmail-root .fmail-list-item:hover {
    background: var(--fmail-hover);
  }
}

.fmail-root .fmail-list-item[data-selected="true"] {
  background: var(--fmail-accent-bg);
  box-shadow: inset 3px 0 0 var(--fmail-accent);
  transition: none;
}

.fmail-root .fmail-list-row {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  width: 100%;
  text-align: left;
  padding: 10px 12px 10px 8px;
  gap: 3px;
  border: 0;
  background: transparent;
  color: var(--fmail-text);
  font: var(--fmail-font-ui);
  cursor: pointer;
}

.fmail-root .fmail-list-item[data-has-read-toggle="true"] .fmail-list-row {
  padding-right: 34px;
}

.fmail-root .fmail-list-read-toggle {
  position: absolute;
  top: 50%;
  right: 8px;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: var(--fmail-hairline) solid transparent;
  border-radius: var(--fmail-radius-xs);
  background: transparent;
  color: var(--fmail-text-tertiary);
  opacity: 0;
  cursor: pointer;
  transition: opacity 100ms var(--fmail-ease), background-color 100ms var(--fmail-ease),
    border-color 100ms var(--fmail-ease), color 100ms var(--fmail-ease);
}

.fmail-root .fmail-list-item:focus-within .fmail-list-read-toggle,
.fmail-root .fmail-list-item[data-selected="true"] .fmail-list-read-toggle {
  opacity: 1;
}

@media (hover: none) {
  .fmail-root .fmail-list-check-slot,
  .fmail-root .fmail-list-read-toggle {
    opacity: 1;
  }
}

@media (hover: hover) {
  .fmail-root .fmail-list-item:hover .fmail-list-read-toggle {
    opacity: 1;
  }

  .fmail-root .fmail-list-read-toggle:hover {
    background: var(--fmail-surface);
    border-color: var(--fmail-border);
    color: var(--fmail-accent-fg);
  }
}

.fmail-root .fmail-list-row-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  font: var(--fmail-font-meta);
  color: var(--fmail-text-muted);
}

.fmail-root .fmail-list-sender {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  color: var(--fmail-text-muted);
  font: var(--fmail-font-ui);
  font-weight: 400;
}

.fmail-root .fmail-list-avatar {
  flex: 0 0 auto;
  font-size: 10px;
}

.fmail-root .fmail-list-sender-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fmail-root .fmail-list-row[data-unread="true"] .fmail-list-sender {
  font-weight: 500;
  color: var(--fmail-text);
}

.fmail-root .fmail-unread-dot {
  display: inline-block;
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--fmail-accent);
}

.fmail-root .fmail-list-time {
  flex: 0 0 auto;
  color: var(--fmail-text-tertiary);
  font: var(--fmail-font-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.fmail-root .fmail-list-subject {
  font: var(--fmail-font-ui);
  font-weight: 400;
  color: var(--fmail-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fmail-root .fmail-list-row[data-unread="true"] .fmail-list-subject {
  font-weight: 500;
  color: var(--fmail-text);
}

.fmail-root .fmail-list-snippet {
  min-width: 0;
  font: var(--fmail-font-meta);
  color: var(--fmail-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fmail-root .fmail-match-mark {
  padding: 0 2px;
  border-radius: 3px;
  background: var(--fmail-warn-bg);
  color: var(--fmail-text);
  font-weight: 500;
}

.fmail-root .fmail-badge {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  padding: 1px 6px;
  border-radius: var(--fmail-radius-xs);
  font: var(--fmail-font-caption-strong);
  border: var(--fmail-hairline) solid var(--fmail-border);
  background: var(--fmail-surface-subtle);
  color: var(--fmail-text-muted);
  white-space: nowrap;
}

.fmail-root .fmail-badge[data-tone="ok"] {
  border-color: var(--fmail-success-border);
  background: var(--fmail-success-bg);
  color: var(--fmail-success-text);
}

.fmail-root .fmail-badge[data-tone="danger"] {
  border-color: var(--fmail-danger-border);
  background: var(--fmail-danger-bg);
  color: var(--fmail-danger-text);
}

.fmail-root .fmail-badge[data-tone="warn"] {
  border-color: var(--fmail-warn-border);
  background: var(--fmail-warn-bg);
  color: var(--fmail-warn-text);
}

.fmail-root .fmail-list-more {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 12px;
  border-top: var(--fmail-hairline) solid var(--fmail-border-subtle);
}

.fmail-root .fmail-list-more-meta {
  font: var(--fmail-font-caption);
  color: var(--fmail-text-tertiary);
  font-variant-numeric: tabular-nums;
}

.fmail-root .fmail-list-skeleton-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);
}

.fmail-root .fmail-list-skeleton-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.fmail-root .fmail-list-skeleton-head .fmail-skeleton-line {
  width: 38%;
}

.fmail-root .fmail-list-skeleton-head .fmail-skeleton-time {
  width: 18%;
}

.fmail-root .fmail-skeleton-subject {
  width: 72%;
}

.fmail-root .fmail-skeleton-snippet {
  width: 90%;
}

.fmail-root .fmail-list-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px 4px;
  background: var(--fmail-surface-recessed);
  flex-shrink: 0;
}

.fmail-root .fmail-list-header .fmail-folder-picker {
  flex: 0 1 auto;
  min-width: 0;
  max-width: calc(100% - 76px);
}

.fmail-root .fmail-list-header .fmail-folder-trigger {
  width: auto;
  max-width: 100%;
  justify-content: flex-start;
  gap: 6px;
  height: 30px;
  min-height: 30px;
  padding: 0 9px;
  border: var(--fmail-hairline) solid var(--fmail-border);
  border-radius: var(--fmail-radius-sm);
  background: var(--fmail-surface);
  font: var(--fmail-font-ui-strong);
  font-weight: 500;
  box-shadow: var(--fmail-shadow-sm);
}

.fmail-root .fmail-list-header .fmail-folder-trigger[data-open="true"] {
  border-color: var(--fmail-accent-border);
  background: var(--fmail-accent-bg);
  color: var(--fmail-accent-fg);
}

@media (hover: hover) {
  .fmail-root .fmail-list-header .fmail-folder-trigger:hover:not(:disabled) {
    background: var(--fmail-hover);
    border-color: var(--fmail-border-strong);
  }
}

.fmail-root .fmail-reader-head {
  position: relative;
  padding: 10px 18px 10px;
  max-height: 62%;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);
  background: var(--fmail-surface);
  display: flex;
  flex-direction: column;
  gap: 8px;
  scrollbar-width: thin;
  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;
}

.fmail-root .fmail-reader-loading-bar {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
  opacity: 0;
  animation: fmail-fade-in var(--fmail-dur-fast) var(--fmail-ease-enter) var(--fmail-dur-delay-loader) forwards;
}

.fmail-root .fmail-reader-loading-bar::after {
  content: '';
  display: block;
  width: 45%;
  height: 100%;
  border-radius: 999px;
  corner-shape: round;
  background: var(--fmail-accent);
  transform-origin: left center;
  animation: fmail-indeterminate-slide 1100ms var(--fmail-ease-state) var(--fmail-dur-delay-loader) infinite;
}

.fmail-root .fmail-reader-toolbar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: nowrap;
}

.fmail-root .fmail-reader-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-wrap: wrap;
  flex: 1 1 auto;
  min-width: 0;
}

.fmail-root .fmail-reader-actions .fmail-btn-toolbar.fmail-btn-compact {
  padding: 0 5px;
  gap: 3px;
}

.fmail-root .fmail-reader-actions .fmail-btn-compact {
  padding: 0 7px;
  gap: 3px;
}

.fmail-root .fmail-reader-nav {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.fmail-root .fmail-reader-subject {
  margin: 0;
  font: var(--fmail-font-heading);
  font-weight: 500;
  font-size: 17px;
  line-height: 1.4;
  letter-spacing: -0.015em;
  color: var(--fmail-text);
  overflow-wrap: anywhere;
}

.fmail-root .fmail-contact-card {
  display: flex;
  flex-direction: column;
  border: var(--fmail-hairline) solid var(--fmail-border-subtle);
  border-radius: var(--fmail-radius-md);
  background: var(--fmail-surface-subtle);
  overflow: hidden;
}

.fmail-root .fmail-contact-card[data-interactive="true"] .fmail-contact-main {
  cursor: pointer;
}

.fmail-root .fmail-contact-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 9px 12px;
  transition: background-color 100ms var(--fmail-ease);
}

@media (hover: hover) {
  .fmail-root .fmail-contact-card[data-interactive="true"] .fmail-contact-main:hover {
    background: var(--fmail-hover);
  }
}

.fmail-root .fmail-contact-sender-block {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 220px;
}

.fmail-root .fmail-contact-sender-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.fmail-root .fmail-contact-sender-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  min-width: 0;
}

.fmail-root .fmail-contact-email-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 1px 6px;
  border: var(--fmail-hairline) solid transparent;
  border-radius: 999px;
  corner-shape: round;
  background: transparent;
  color: var(--fmail-text-muted);
  font: var(--fmail-font-meta);
  cursor: pointer;
  overflow-wrap: anywhere;
  transition: background-color 100ms var(--fmail-ease), border-color 100ms var(--fmail-ease), color 100ms var(--fmail-ease);
}

.fmail-root .fmail-contact-email-pill[data-copied="true"] {
  background: var(--fmail-success-bg);
  border-color: var(--fmail-success-border);
  color: var(--fmail-success-text);
}

@media (hover: hover) {
  .fmail-root .fmail-contact-email-pill:hover {
    background: var(--fmail-surface);
    border-color: var(--fmail-border);
    color: var(--fmail-accent-fg);
  }
}

.fmail-root .fmail-external-badge {
  border-radius: 999px;
  corner-shape: round;
}

.fmail-root .fmail-contact-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex: 0 0 auto;
}

.fmail-root .fmail-contact-time-inline {
  display: none;
}

.fmail-root .fmail-contact-toggle-btn[data-active="true"] {
  background: var(--fmail-accent-bg);
  border-color: var(--fmail-accent-border);
  color: var(--fmail-accent-fg);
}

.fmail-root .fmail-contact-drawer {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px 12px;
  max-height: 160px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;
  border-top: var(--fmail-hairline) solid var(--fmail-border-subtle);
  background: var(--fmail-surface);
  animation: fmail-disclosure-in var(--fmail-dur-fast) var(--fmail-ease-enter);
}

.fmail-root .fmail-contact-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.fmail-root .fmail-contact-group-label {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: var(--fmail-radius-xs);
  font: var(--fmail-font-caption-strong);
  border: var(--fmail-hairline) solid var(--fmail-border);
  background: var(--fmail-surface-subtle);
  color: var(--fmail-text-secondary);
}

.fmail-root .fmail-contact-group-label[data-kind="to"] {
  background: var(--fmail-accent-bg);
  border-color: var(--fmail-accent-border);
  color: var(--fmail-accent-fg);
}

.fmail-root .fmail-contact-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}

.fmail-root .fmail-contact-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 3px 8px;
  border: var(--fmail-hairline) solid var(--fmail-border);
  border-radius: var(--fmail-radius-sm);
  background: var(--fmail-surface-subtle);
  color: var(--fmail-text-secondary);
  font: var(--fmail-font-caption);
  cursor: pointer;
  transition: background-color 100ms var(--fmail-ease), border-color 100ms var(--fmail-ease), color 100ms var(--fmail-ease);
}

.fmail-root .fmail-contact-chip[data-copied="true"] {
  background: var(--fmail-success-bg);
  border-color: var(--fmail-success-border);
  color: var(--fmail-success-text);
}

.fmail-root .fmail-contact-chip:disabled {
  cursor: default;
  opacity: 0.72;
}

@media (hover: hover) {
  .fmail-root .fmail-contact-chip:hover:not(:disabled) {
    background: var(--fmail-hover);
    border-color: var(--fmail-border-strong);
  }
}

.fmail-root .fmail-contact-chip-avatar {
  flex: 0 0 auto;
  border-radius: 999px;
  corner-shape: round;
}

.fmail-root .fmail-contact-chip-name {
  color: var(--fmail-text);
  font-weight: 500;
  white-space: nowrap;
}

.fmail-root .fmail-contact-chip-email {
  color: var(--fmail-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fmail-root .fmail-spam-alert {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 10px 12px;
  border: var(--fmail-hairline) solid var(--fmail-danger-border);
  border-radius: var(--fmail-radius-md);
  background: var(--fmail-danger-bg);
  color: var(--fmail-danger-text);
  font: var(--fmail-font-meta-strong);
  line-height: 1.5;
}

.fmail-root .fmail-spam-alert-icon {
  flex: 0 0 auto;
  margin-top: 2px;
}

.fmail-root .fmail-reader-utility-bar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
  padding: 7px 18px;
  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);
  background: var(--fmail-surface-recessed);
  color: var(--fmail-text-muted);
  font: var(--fmail-font-meta);
}

.fmail-root .fmail-reader-utility-actions {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.fmail-root .fmail-reader-paper-row {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 5px 18px;
  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);
  background: var(--fmail-surface-recessed);
}

.fmail-root .fmail-reader-stage {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.fmail-root .fmail-reader-stage[data-spam-locked="true"] {
  filter: grayscale(1);
  opacity: 0.52;
  pointer-events: none;
  user-select: none;
  -webkit-user-select: none;
}

.fmail-root .fmail-attachments-bar[data-spam-locked="true"] {
  border-color: var(--fmail-danger-border);
  background: var(--fmail-danger-bg);
}

.fmail-root .fmail-attachment-hint-danger {
  color: var(--fmail-danger-text);
  font-weight: 500;
}

.fmail-root .fmail-attachment-chip[data-disabled="true"] {
  opacity: 0.62;
  color: var(--fmail-text-muted);
}

.fmail-root .fmail-lightbox-body[data-kind="pdf"] {
  padding: 0;
  overflow: hidden;
  min-height: 0;
  flex: 1;
}

.fmail-root .fmail-lightbox-pdf {
  width: 100%;
  min-height: 240px;
  height: 100%;
  flex: 1;
  border: 0;
  background: var(--fmail-surface);
}

@container fmail-detail (max-width: 560px) {
  .fmail-root .fmail-contact-time-right {
    display: none;
  }
  .fmail-root .fmail-contact-time-inline {
    display: inline;
  }
}

.fmail-root .fmail-reader-sender {
  min-width: 0;
  overflow-wrap: anywhere;
  color: var(--fmail-text);
  font: var(--fmail-font-ui-strong);
}

.fmail-root .fmail-inline-link {
  flex: 0 0 auto;
  padding: 0 4px;
  border: 0;
  border-radius: var(--fmail-radius-xs);
  background: transparent;
  color: var(--fmail-accent-fg);
  font: var(--fmail-font-meta);
  font-weight: 500;
  cursor: pointer;
  transition: background-color 100ms var(--fmail-ease);
}

@media (hover: hover) {
  .fmail-root .fmail-inline-link:hover {
    background: var(--fmail-hover);
  }
}

@container fmail-detail (max-width: 680px) {
  .fmail-root .fmail-reader-head {
    padding: 12px 14px 10px;
  }
  .fmail-root .fmail-reader-actions .fmail-btn {
    padding: 0 8px;
    font: var(--fmail-font-meta-strong);
  }
}

.fmail-root .fmail-reader-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  scrollbar-width: thin;
  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;
}

.fmail-root .fmail-reader-skeleton {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 24px;
}

.fmail-root .fmail-security-bar {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
  padding: 6px 20px;
  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);
  background: var(--fmail-surface-recessed);
  color: var(--fmail-text-muted);
  font: var(--fmail-font-meta);
}

.fmail-root .fmail-security-bar-main {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.fmail-root .fmail-security-summary {
  white-space: nowrap;
}

.fmail-root .fmail-security-shield {
  flex: 0 0 auto;
  color: var(--fmail-text-tertiary);
}

.fmail-root .fmail-paper-toggle {
  color: var(--fmail-text-muted);
}

@media (hover: hover) {
  .fmail-root .fmail-paper-toggle:hover {
    color: var(--fmail-text);
  }
}

.fmail-root .fmail-security-detail {
  flex: 0 0 auto;
  margin: 0;
  padding: 6px 20px 8px;
  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);
  background: var(--fmail-surface-recessed);
  color: var(--fmail-text-muted);
  font: var(--fmail-font-meta);
}

.fmail-root .fmail-reader-iframe {
  width: 100%;
  flex: 1;
  min-height: 320px;
  border: none;
  background: var(--fmail-surface);
}

.fmail-root .fmail-reader-text {
  margin: 0;
  padding: 20px 24px;
  font: var(--fmail-font);
  line-height: 1.72;
  color: var(--fmail-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.fmail-root .fmail-empty {
  margin: auto;
  padding: 24px;
  color: var(--fmail-text-muted);
  font: var(--fmail-font-ui);
  text-align: center;
}

.fmail-root .fmail-empty-reader {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  color: var(--fmail-text-muted);
}

.fmail-root .fmail-empty-icon {
  color: var(--fmail-text-tertiary);
  opacity: 0.75;
}

.fmail-root .fmail-shortcut-hint {
  margin: 0;
  font: var(--fmail-font-meta);
  color: var(--fmail-text-tertiary);
}

.fmail-root .fmail-empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  margin: 16px;
  width: calc(100% - 32px);
  border: var(--fmail-hairline) dashed var(--fmail-border-strong);
  border-radius: var(--fmail-radius-lg);
  background: var(--fmail-surface-subtle);
}

.fmail-root .fmail-empty-title {
  color: var(--fmail-text);
  font: var(--fmail-font-strong);
}

.fmail-root .fmail-empty-copy {
  margin: 0;
  font: var(--fmail-font-meta);
  color: var(--fmail-text-muted);
}

.fmail-root .fmail-list-meta-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 auto;
}

.fmail-root .fmail-attach-icon {
  color: var(--fmail-text-tertiary);
  flex: 0 0 auto;
}

.fmail-root .fmail-attachments-bar {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 12px;
  border: var(--fmail-hairline) solid var(--fmail-border-subtle);
  border-radius: var(--fmail-radius-sm);
  background: var(--fmail-surface-subtle);
}

.fmail-root .fmail-attachments-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
}

.fmail-root .fmail-attachments-title {
  font: var(--fmail-font-meta-strong);
  color: var(--fmail-text);
  font-variant-numeric: tabular-nums;
}

.fmail-root .fmail-attachments-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.fmail-root .fmail-attachment-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 4px 8px;
  border: var(--fmail-hairline) solid var(--fmail-border);
  border-radius: var(--fmail-radius-xs);
  background: var(--fmail-surface);
  color: var(--fmail-text);
  font: var(--fmail-font-meta);
}

.fmail-root .fmail-attachment-name {
  min-width: 0;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fmail-root .fmail-attachment-meta {
  color: var(--fmail-text-tertiary);
  font: var(--fmail-font-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.fmail-root .fmail-attachment-hint {
  font: var(--fmail-font-caption);
  color: var(--fmail-text-tertiary);
}

.fmail-root .fmail-lightbox-modal {
  width: min(1040px, calc(100% - 32px));
  height: min(86%, 920px);
  max-height: calc(100% - 32px);
  border: 0;
  box-shadow: var(--dsw-elevation-prominent), var(--fmail-elevated-rim);
}

.fmail-root .fmail-lightbox-body-wrap {
  padding: 12px 16px 16px;
  overflow: hidden;
}

.fmail-root .fmail-lightbox-title-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.fmail-root .fmail-lightbox-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fmail-root .fmail-lightbox-zoom {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.fmail-root .fmail-modal-backdrop.fmail-lightbox-backdrop {
  z-index: var(--fui-z-lightbox, 1200);
  background: color-mix(in srgb, var(--dsw-alias-bg-mask-1) 76%, transparent);
  -webkit-backdrop-filter: blur(6px);
  backdrop-filter: blur(6px);
}

.fmail-root .fmail-lightbox-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  display: flex;
  align-items: flex-start;
  justify-content: flex-start;
  padding: 12px;
  border-radius: var(--fmail-radius-md);
  background: var(--fmail-surface-recessed);
}

.fmail-root .fmail-lightbox-img {
  display: block;
  margin: auto;
  max-width: none;
  height: auto;
  border-radius: var(--fmail-radius-sm);
}

.fmail-root .fmail-lightbox-img[data-zoom="100"] {
  max-width: min(100%, 720px);
  max-height: 100%;
  object-fit: contain;
}

.fmail-root .fmail-lightbox-text {
  width: 100%;
  margin: 0;
  font: var(--fmail-font-meta);
  font-family: var(--fmail-font-mono);
  color: var(--fmail-text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.fmail-root .fmail-recall-recipients {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
`;

// src/ui/styles/compose.css
var compose_default = '.fmail-root .fmail-compose-panel {\n  position: absolute;\n  right: 16px;\n  bottom: 16px;\n  width: min(620px, calc(100% - 32px));\n  height: min(620px, calc(100% - 76px));\n  z-index: var(--fui-z-local-overlay, 30);\n  display: flex;\n  flex-direction: column;\n  border: 0;\n  border-radius: var(--fmail-radius-xl);\n  background: var(--fmail-overlay);\n  box-shadow: var(--dsw-elevation-prominent), var(--fmail-elevated-rim);\n  overflow: hidden;\n  animation: fmail-modal-in var(--fmail-dur-base) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-compose-panel[data-fullscreen="true"] {\n  inset: 16px;\n  width: auto;\n  height: auto;\n}\n\n@container fmail-root (max-width: 920px) {\n  .fmail-root .fmail-compose-panel {\n    inset: 10px;\n    width: auto;\n    height: auto;\n  }\n  .fmail-root .fmail-compose-expand-btn {\n    display: none;\n  }\n}\n\n.fmail-root .fmail-compose-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: nowrap;\n  gap: 8px;\n  padding: 9px 14px;\n  background: var(--fmail-surface-recessed);\n  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);\n}\n\n.fmail-root .fmail-compose-head .fmail-topbar-right {\n  flex-wrap: nowrap;\n  gap: 6px;\n}\n\n.fmail-root .fmail-compose-title-group {\n  display: flex;\n  align-items: baseline;\n  gap: 8px;\n  min-width: 0;\n  flex-shrink: 0;\n}\n\n.fmail-root .fmail-compose-from-row {\n  display: flex;\n  align-items: center;\n  padding-bottom: 2px;\n}\n\n.fmail-root .fmail-compose-from {\n  font: var(--fmail-font-meta);\n  color: var(--fmail-text-muted);\n  overflow-wrap: anywhere;\n}\n\n.fmail-root .fmail-compose-fields {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding: 12px 14px;\n  max-height: 45%;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  border-bottom: var(--fmail-hairline) solid var(--fmail-border);\n  scrollbar-width: thin;\n  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;\n}\n\n.fmail-root .fmail-field-row {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n}\n\n.fmail-root .fmail-field-label {\n  width: 56px;\n  flex-shrink: 0;\n  padding-top: 6px;\n  font-size: 12px;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-root .fmail-cc-toggle-row {\n  display: flex;\n  justify-content: flex-end;\n  gap: 8px;\n  margin-top: -2px;\n}\n\n.fmail-root .fmail-compose-hint-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 6px 14px;\n  border-bottom: var(--fmail-hairline) solid var(--fmail-warn-border);\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.fmail-root .fmail-link-btn {\n  padding: 2px 6px;\n  border: 0;\n  border-radius: var(--fmail-radius-xs);\n  background: transparent;\n  color: var(--fmail-accent-fg);\n  font: var(--fmail-font-meta-strong);\n  cursor: pointer;\n  transition: background-color 100ms var(--fmail-ease);\n}\n\n@media (hover: hover) {\n  .fmail-root .fmail-link-btn:hover {\n    background: var(--fmail-hover);\n  }\n}\n\n@container fmail-root (max-width: 640px) {\n  .fmail-root .fmail-compose-panel {\n    inset: 8px;\n    border-radius: var(--fmail-radius-lg);\n  }\n}\n\n@container fmail-root (max-width: 519px) {\n  .fmail-root .fmail-field-row {\n    flex-direction: column;\n    gap: 4px;\n  }\n  .fmail-root .fmail-field-label {\n    width: auto;\n    padding-top: 0;\n  }\n}\n\n.fmail-root .fmail-input,\n.fmail-settings .fmail-input {\n  width: 100%;\n  min-height: 34px;\n  padding: 6px 10px;\n  border-radius: var(--fmail-radius-sm);\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  background: var(--fmail-surface);\n  color: var(--fmail-text);\n  font: var(--fmail-font-ui);\n  transition: border-color 100ms var(--fmail-ease), box-shadow 100ms var(--fmail-ease);\n}\n\n.fmail-root .fmail-input::placeholder,\n.fmail-settings .fmail-input::placeholder,\n.fmail-root .fmail-compose-textarea::placeholder,\n.fmail-root .fmail-chip-input::placeholder {\n  color: var(--fmail-text-tertiary);\n}\n\n.fmail-root .fmail-input:focus,\n.fmail-settings .fmail-input:focus {\n  border-color: var(--fmail-accent);\n  box-shadow: var(--fmail-focus-glow);\n  outline: none;\n}\n\n.fmail-root .fmail-input:disabled,\n.fmail-settings .fmail-input:disabled {\n  opacity: 0.55;\n  cursor: not-allowed;\n}\n\n.fmail-root .fmail-compose-textarea {\n  flex: 1;\n  min-height: 140px;\n  padding: 14px 16px;\n  border: none;\n  resize: none;\n  background: var(--fmail-surface);\n  color: var(--fmail-text);\n  font: var(--fmail-font);\n  line-height: 1.68;\n}\n\n.fmail-root .fmail-compose-textarea:focus {\n  outline: none;\n}\n\n.fmail-root .fmail-compose-foot {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 8px;\n  padding: 10px 14px;\n  background: var(--fmail-surface-recessed);\n  border-top: var(--fmail-hairline) solid var(--fmail-border-subtle);\n}\n\n.fmail-root .fmail-compose-status-group {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 6px 10px;\n  min-width: 0;\n}\n\n.fmail-root .fmail-compose-status {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  font: var(--fmail-font-meta);\n  color: var(--fmail-text-muted);\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-root .fmail-compose-status-dot {\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  corner-shape: round;\n  background: var(--fmail-text-tertiary);\n  flex-shrink: 0;\n}\n\n.fmail-root .fmail-compose-status[data-tone="error"] .fmail-compose-status-dot {\n  background: var(--fmail-danger-text);\n}\n\n.fmail-root .fmail-compose-status[data-tone="success"] .fmail-compose-status-dot {\n  background: var(--fmail-success-text);\n}\n\n.fmail-root .fmail-compose-status[data-tone="dirty"] .fmail-compose-status-dot {\n  background: var(--fmail-warn-text);\n}\n\n.fmail-root .fmail-compose-shortcut-note {\n  font: var(--fmail-font-caption);\n  color: var(--fmail-text-tertiary);\n}\n\n.fmail-root .fmail-compose-capacity {\n  font: var(--fmail-font-caption-strong);\n  color: var(--fmail-warn-text);\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-root .fmail-compose-capacity[data-tone="danger"] {\n  color: var(--fmail-danger-text);\n}\n\n.fmail-root .fmail-compose-status[data-tone="error"] {\n  color: var(--fmail-danger-text);\n}\n\n.fmail-root .fmail-compose-status[data-tone="success"] {\n  color: var(--fmail-success-text);\n}\n\n.fmail-root .fmail-compose-status[data-tone="dirty"] {\n  color: var(--fmail-warn-text);\n}\n\n.fmail-root .fmail-picker {\n  position: relative;\n  flex: 1;\n  min-width: 0;\n}\n\n.fmail-root .fmail-chip-list {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px;\n  align-items: center;\n  padding: 4px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--fmail-radius-sm);\n  background: var(--fmail-surface);\n  cursor: text;\n  transition: border-color 100ms var(--fmail-ease), box-shadow 100ms var(--fmail-ease);\n}\n\n.fmail-root .fmail-chip-list:focus-within {\n  border-color: var(--fmail-accent);\n  box-shadow: var(--fmail-focus-glow);\n}\n\n.fmail-root .fmail-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  max-width: 100%;\n  padding: 1px 2px 1px 8px;\n  border-radius: var(--fmail-radius-sm);\n  font-size: 12px;\n  background: var(--fmail-surface-subtle);\n  border: var(--fmail-hairline) solid var(--fmail-border);\n}\n\n.fmail-root .fmail-chip-text {\n  max-width: 240px;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.fmail-root .fmail-chip-remove {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: 0 0 auto;\n  width: 20px;\n  height: 20px;\n  padding: 0;\n  border: 0;\n  border-radius: var(--fmail-radius-xs);\n  background: transparent;\n  color: var(--fmail-text-muted);\n  cursor: pointer;\n  transition: background-color 100ms var(--fmail-ease), color 100ms var(--fmail-ease);\n}\n\n@media (hover: hover) {\n  .fmail-root .fmail-chip-remove:hover {\n    background: var(--fmail-hover);\n    color: var(--fmail-text);\n  }\n}\n\n.fmail-root .fmail-chip-input {\n  flex: 1;\n  min-width: 140px;\n  border: none;\n  background: transparent;\n  color: var(--fmail-text);\n  font: var(--fmail-font);\n  font-size: 13px;\n  padding: 2px 4px;\n}\n\n.fmail-root .fmail-chip-input:focus {\n  outline: none;\n}\n\n.fmail-root .fmail-field-error {\n  margin-top: 4px;\n  color: var(--fmail-danger-text);\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.fmail-root .fmail-suggest-menu {\n  position: absolute;\n  left: 0;\n  right: 0;\n  top: 100%;\n  margin-top: 4px;\n  max-height: 240px;\n  overflow: auto;\n  overscroll-behavior: contain;\n  z-index: var(--fui-z-popover, 100);\n  border: 0;\n  border-radius: var(--fmail-radius-md);\n  background: var(--fmail-overlay);\n  box-shadow: var(--dsw-elevation-panel), var(--fmail-elevated-rim);\n  scrollbar-width: thin;\n  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;\n  transform-origin: top left;\n  animation: fmail-popover-in-down var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-suggest-menu[data-placement="top-left"] {\n  transform-origin: bottom left;\n  animation-name: fmail-popover-in-up;\n}\n\n.fmail-root .fmail-suggest-item {\n  width: 100%;\n  text-align: left;\n  padding: 8px 10px;\n  border: 0;\n  border-bottom: var(--fmail-hairline) solid var(--fmail-border);\n  background: transparent;\n  color: var(--fmail-text);\n  cursor: pointer;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  transition: background-color 100ms var(--fmail-ease);\n}\n\n.fmail-root .fmail-suggest-item[data-active="true"] {\n  background: var(--fmail-hover);\n}\n\n@media (hover: hover) {\n  .fmail-root .fmail-suggest-item:hover {\n    background: var(--fmail-hover);\n  }\n}\n\n.fmail-root .fmail-chip-more {\n  display: inline-flex;\n  align-items: center;\n  padding: 2px 8px;\n  border-radius: var(--fmail-radius-sm);\n  border: var(--fmail-hairline) dashed var(--fmail-border-strong);\n  background: transparent;\n  color: var(--fmail-text-muted);\n  font: var(--fmail-font);\n  font-size: 12px;\n  cursor: pointer;\n  transition: background-color 100ms var(--fmail-ease), color 100ms var(--fmail-ease);\n}\n\n@media (hover: hover) {\n  .fmail-root .fmail-chip-more:hover {\n    background: var(--fmail-hover);\n    color: var(--fmail-text);\n  }\n}\n\n.fmail-root .fmail-suggest-empty {\n  padding: 10px 12px;\n  color: var(--fmail-text-muted);\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.fmail-root .fmail-suggest-item mark {\n  padding: 0 2px;\n  border-radius: 3px;\n  background: var(--fmail-accent-bg);\n  color: var(--fmail-accent-fg);\n}\n\n.fmail-root .fmail-suggest-tag-existing {\n  color: var(--fmail-warn-text);\n  font: var(--fmail-font-caption-strong);\n}\n\n.fmail-root .fmail-confirm-summary {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  padding: 9px 12px;\n  border-radius: var(--fmail-radius-sm);\n  border: var(--fmail-hairline) solid var(--fmail-border-subtle);\n  background: var(--fmail-surface-subtle);\n  font: var(--fmail-font-meta);\n  color: var(--fmail-text-muted);\n}\n\n.fmail-root .fmail-confirm-summary strong {\n  color: var(--fmail-text);\n}\n\n.fmail-root .fmail-compose-head .fmail-wb-select {\n  height: 28px;\n  padding: 3px 8px;\n  max-width: 152px;\n}\n\n.fmail-root .fmail-compose-mode-right {\n  display: inline-flex;\n  align-items: center;\n  gap: 10px;\n}\n\n.fmail-root .fmail-compose-char-count {\n  font: var(--fmail-font-caption);\n  color: var(--fmail-text-tertiary);\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n\n.fmail-root .fmail-compose-mode-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 6px 14px;\n  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);\n  background: var(--fmail-surface-recessed);\n}\n\n.fmail-root .fmail-compose-sig-toggle {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  font: var(--fmail-font-meta);\n  color: var(--fmail-text-muted);\n  cursor: pointer;\n  user-select: none;\n}\n\n.fmail-root .fmail-compose-preview {\n  flex: 1;\n  min-height: 140px;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding: 14px 16px;\n  background: var(--fmail-surface);\n  color: var(--fmail-text);\n  font: var(--fmail-font);\n  line-height: 1.68;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n}\n\n.fmail-root .fmail-compose-preview-para {\n  margin: 0;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n}\n\n.fmail-root .fmail-compose-preview-empty {\n  margin: 0;\n  color: var(--fmail-text-tertiary);\n  font: var(--fmail-font-meta);\n}\n\n.fmail-root .fmail-compose-preview-sig {\n  margin-top: 6px;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.fmail-root .fmail-compose-preview-divider {\n  width: 48px;\n  height: 1px;\n  background: var(--fmail-border-strong);\n}\n\n.fmail-root .fmail-compose-preview-pre {\n  margin: 0;\n  font: var(--fmail-font-meta);\n  color: var(--fmail-text-muted);\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n}\n\n.fmail-root .fmail-compose-preview-quote {\n  margin: 6px 0 0;\n  padding: 8px 12px;\n  border-left: 2px solid var(--fmail-border-strong);\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text-muted);\n  font: var(--fmail-font-meta);\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n}\n\n.fmail-root .fmail-suggest-item-single {\n  flex-direction: row;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n}\n\n.fmail-root .fmail-suggest-primary {\n  display: inline-flex;\n  align-items: baseline;\n  gap: 6px;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.fmail-root .fmail-suggest-email {\n  color: var(--fmail-text-muted);\n  font-size: 12px;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.fmail-root .fmail-suggest-meta {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  flex-shrink: 0;\n  color: var(--fmail-text-tertiary);\n  font-size: 11px;\n  white-space: nowrap;\n}\n\n.fmail-root .fmail-compose-tpl-preview {\n  flex-direction: column;\n  align-items: stretch;\n  gap: 6px;\n}\n\n.fmail-root .fmail-compose-tpl-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n';

// src/ui/styles/overlays.css
var overlays_default = '.fmail-root .fmail-job-confirm {\n  width: 100%;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 8px;\n  padding: 8px 10px;\n  margin-top: 4px;\n  border-radius: var(--fmail-radius-sm);\n  border: var(--fmail-hairline) solid var(--fmail-warn-border);\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n  font-size: 12px;\n  line-height: 18px;\n  animation: fmail-disclosure-in var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-draft-row-wrap {\n  flex-wrap: wrap;\n}\n\n.fmail-root .fmail-empty-local-draft-hint {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 4px;\n  padding: 6px 10px;\n  border-radius: var(--fmail-radius-sm);\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text-muted);\n  font-size: 12px;\n  line-height: 18px;\n}\n\n.fmail-root .fmail-search-excerpt {\n  display: -webkit-box;\n  -webkit-line-clamp: 2;\n  -webkit-box-orient: vertical;\n  overflow: hidden;\n  line-height: 18px;\n}\n\n.fmail-root .fmail-wb-commitment[data-highlighted="true"] {\n  border-color: var(--fmail-accent);\n  box-shadow: var(--fmail-focus-glow);\n  animation: fmail-highlight-pulse 650ms var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-briefing-handoff {\n  gap: 8px;\n}\n\n.fmail-root .fmail-modal-backdrop {\n  position: fixed;\n  inset: 0;\n  z-index: var(--fui-z-modal, 1000);\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  padding: 16px;\n  overflow: hidden;\n  overscroll-behavior: contain;\n  background: var(--fmail-backdrop);\n  -webkit-backdrop-filter: blur(4px);\n  backdrop-filter: blur(4px);\n  animation: fmail-fade-in var(--fmail-dur-base) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-modal-backdrop[data-align="top"] {\n  align-items: flex-start;\n  padding-top: clamp(40px, 10%, 96px);\n}\n\n.fmail-root .fmail-modal-backdrop[data-motion="closing"] {\n  pointer-events: none;\n  animation: fmail-fade-out var(--fmail-dur-fast) var(--fmail-ease-exit) forwards;\n}\n\n.fmail-root .fmail-modal {\n  width: min(480px, 100%);\n  max-height: min(720px, calc(100% - 32px));\n  padding: 0;\n  border-radius: var(--fmail-radius-xl);\n  border: 0;\n  background: var(--fmail-overlay);\n  box-shadow: var(--dsw-elevation-prominent), var(--fmail-elevated-rim);\n  display: flex;\n  flex-direction: column;\n  gap: 0;\n  overflow: hidden;\n  overscroll-behavior: contain;\n  animation: fmail-modal-in var(--fmail-dur-base) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-modal[data-motion="closing"] {\n  animation: fmail-modal-out var(--fmail-dur-fast) var(--fmail-ease-exit) forwards;\n}\n\n.fmail-root .fmail-modal-head {\n  flex: 0 0 auto;\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 16px 20px 12px;\n  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);\n}\n\n.fmail-root .fmail-modal-head-stack {\n  flex-direction: column;\n  align-items: stretch;\n  gap: 10px;\n}\n\n.fmail-root .fmail-modal-body {\n  flex: 1;\n  min-height: 0;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-gutter: stable;\n  padding: 14px 20px;\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n  scrollbar-width: thin;\n  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;\n}\n\n.fmail-root .fmail-modal-foot {\n  flex: 0 0 auto;\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  flex-wrap: wrap;\n  gap: 8px;\n  padding: 12px 20px 16px;\n  border-top: var(--fmail-hairline) solid var(--fmail-border-subtle);\n}\n\n.fmail-root .fmail-modal-actions {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n\n.fmail-root .fmail-confirm-challenge {\n  flex-direction: column;\n  align-items: flex-start;\n  gap: 4px;\n}\n\n.fmail-root .fmail-drafts-modal {\n  width: min(560px, 100%);\n}\n\n.fmail-root .fmail-drafts-head {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.fmail-root .fmail-drafts-subtitle {\n  margin: 2px 0 0;\n  font-size: 12px;\n  line-height: 18px;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-root .fmail-shortcuts-modal {\n  width: min(440px, 100%);\n}\n\n.fmail-root .fmail-shortcuts-list {\n  margin: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.fmail-root .fmail-shortcuts-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 6px 0;\n  border-bottom: var(--fmail-hairline) solid var(--fmail-border);\n  font-size: 13px;\n}\n\n.fmail-root .fmail-shortcuts-row:last-child {\n  border-bottom: 0;\n}\n\n.fmail-root .fmail-shortcuts-row dd {\n  margin: 0;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-root .fmail-kbd {\n  display: inline-block;\n  padding: 2px 6px;\n  border-radius: var(--fmail-radius-xs);\n  border: var(--fmail-hairline) solid var(--fmail-border-strong);\n  background: var(--fmail-surface);\n  color: var(--fmail-text);\n  font-family: var(--fmail-font-mono);\n  font-size: 11px;\n  line-height: 16px;\n}\n\n.fmail-root .fmail-drafts-skeleton {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  padding: 8px 0;\n}\n\n.fmail-root .fmail-drafts-list {\n  list-style: none;\n  margin: 0;\n  padding: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.fmail-root .fmail-draft-item {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  flex: 1;\n  min-width: 0;\n  padding: 10px 12px;\n  text-align: left;\n  border: 0;\n  border-radius: var(--fmail-radius-sm);\n  background: transparent;\n  color: var(--fmail-text);\n  font: var(--fmail-font-ui);\n  cursor: pointer;\n  transition: background-color 100ms var(--fmail-ease);\n}\n\n.fmail-root .fmail-draft-row {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding-right: 8px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--fmail-radius-sm);\n  background: var(--fmail-surface);\n  transition: border-color 100ms var(--fmail-ease), background-color 100ms var(--fmail-ease);\n}\n\n@media (hover: hover) {\n  .fmail-root .fmail-draft-row:hover {\n    border-color: var(--fmail-border-strong);\n    background: var(--fmail-hover);\n  }\n}\n\n.fmail-root .fmail-draft-item:disabled {\n  opacity: 0.6;\n  cursor: not-allowed;\n}\n\n.fmail-root .fmail-draft-item-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n}\n\n.fmail-root .fmail-draft-item-head strong {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font: var(--fmail-font-ui-strong);\n}\n\n.fmail-root .fmail-draft-time {\n  flex: 0 0 auto;\n  color: var(--fmail-text-tertiary);\n  font: var(--fmail-font-caption);\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-root .fmail-draft-snippet {\n  color: var(--fmail-text-secondary);\n  font: var(--fmail-font-meta);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.fmail-root .fmail-draft-meta {\n  color: var(--fmail-text-muted);\n  font: var(--fmail-font-meta);\n}\n\n.fmail-root .fmail-job-stack {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.fmail-root .fmail-job-bar {\n  position: relative;\n  overflow: hidden;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 8px 10px;\n  padding: 8px 12px;\n  border-radius: var(--fmail-radius-sm);\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text);\n  font: var(--fmail-font-ui);\n}\n\n.fmail-root .fmail-job-copy {\n  display: inline-flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 4px 8px;\n  min-width: 0;\n}\n\n.fmail-root .fmail-job-actions {\n  display: inline-flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n}\n\n.fmail-root .fmail-job-subject {\n  color: var(--fmail-text);\n  font-weight: 500;\n  overflow-wrap: anywhere;\n}\n\n.fmail-root .fmail-job-hint {\n  color: var(--fmail-text-muted);\n  font: var(--fmail-font-meta);\n}\n\n.fmail-root .fmail-job-progress {\n  position: absolute;\n  left: 0;\n  bottom: 0;\n  width: 100%;\n  height: 2px;\n  background: var(--fmail-accent);\n  transform-origin: left center;\n  transition: transform 480ms linear;\n}\n\n.fmail-root .fmail-job-bar[data-tone="success"] {\n  border-color: var(--fmail-success-border);\n  background: var(--fmail-success-bg);\n  color: var(--fmail-success-text);\n}\n\n.fmail-root .fmail-job-bar[data-tone="warn"] {\n  border-color: var(--fmail-warn-border);\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n}\n\n.fmail-root .fmail-job-bar[data-tone="danger"] {\n  border-color: var(--fmail-danger-border);\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n}\n\n.fmail-root .fmail-danger-note {\n  padding: 8px 10px;\n  border-radius: var(--fmail-radius-md);\n  border: var(--fmail-hairline) solid var(--fmail-danger-border);\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n  font-size: 12px;\n}\n\n.fmail-root .fmail-skeleton-line {\n  height: 14px;\n  border-radius: var(--fmail-radius-xs);\n  background: var(--fmail-skeleton);\n  animation: fmail-skeleton-pulse var(--fmail-dur-skeleton) var(--fmail-ease) infinite;\n}\n\n@keyframes fmail-skeleton-pulse {\n  0%,\n  100% {\n    opacity: 1;\n  }\n  50% {\n    opacity: 0.55;\n  }\n}\n';

// src/ui/styles/capsule-overlay.css
var capsule_overlay_default = '/* Stage 1.5 conversation capsule & non-blocking quick overlay styles.\n * Scoped under .fmail-capsule / .fmail-quick-overlay-layer; strictly live DSH tokens,\n * zero bare colors, zero viewport units, corner-shape: round on pills/dots,\n * elevated card uses border: 0 + elevation shadow, :hover inside @media (hover: hover). */\n.fmail-capsule .fmail-icon,\n.fmail-quick-overlay-layer .fmail-icon {\n  display: inline-block;\n  flex: 0 0 auto;\n  vertical-align: middle;\n}\n\n.fmail-capsule {\n  box-sizing: border-box;\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 28px;\n  padding: 0 4px 0 8px;\n  border-radius: 999px;\n  corner-shape: round;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  background: var(--dsw-alias-settings-card-fill);\n  color: var(--dsw-alias-label-primary);\n  font: var(--dsw-font-xxs-strong-12);\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n\n.fmail-capsule-main,\n.fmail-capsule-open {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  height: 22px;\n  padding: 0 4px;\n  border: 0;\n  border-radius: 999px;\n  corner-shape: round;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  cursor: pointer;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-capsule-main:active:not(:disabled),\n.fmail-capsule-open:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-capsule-open {\n  width: 22px;\n  justify-content: center;\n  padding: 0;\n  color: var(--dsw-alias-label-secondary);\n}\n\n.fmail-capsule-dot {\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  corner-shape: round;\n  flex-shrink: 0;\n  background: var(--dsw-alias-state-idle-primary);\n}\n\n.fmail-capsule-dot[data-tone="ok"] {\n  background: var(--dsw-alias-state-success-primary);\n}\n\n.fmail-capsule-dot[data-tone="warn"] {\n  background: var(--dsw-alias-state-warn-primary);\n}\n\n.fmail-capsule-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n  min-width: 16px;\n  height: 16px;\n  padding: 0 5px;\n  border-radius: 999px;\n  corner-shape: round;\n  white-space: nowrap;\n  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 72%, var(--dsw-alias-label-primary));\n  font: var(--dsw-font-xxxs-strong-11);\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-capsule-badge[data-tone="draft"] {\n  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 16%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 52%, var(--dsw-alias-label-primary));\n}\n\n.fmail-quick-overlay-layer {\n  position: fixed;\n  inset: 0;\n  z-index: 500;\n  display: flex;\n  align-items: flex-end;\n  justify-content: flex-start;\n  padding: 16px 16px 68px 16px;\n  overflow: hidden;\n  overscroll-behavior: contain;\n  pointer-events: auto;\n  background: color-mix(in srgb, var(--dsw-alias-bg-mask-1) 24%, transparent);\n  animation: fmail-fade-in var(--fmail-dur-base) var(--fmail-ease-enter);\n}\n\n.fmail-quick-overlay-layer[data-motion="closing"] {\n  pointer-events: none;\n  animation: fmail-fade-out var(--fmail-dur-fast) var(--fmail-ease-exit) forwards;\n}\n\n@media (max-width: 720px) {\n  .fmail-quick-overlay-layer {\n    padding: 12px;\n    justify-content: center;\n  }\n  .fmail-quick-overlay-card {\n    width: 100%;\n  }\n}\n\n.fmail-quick-overlay-layer[data-pinned="true"] {\n  pointer-events: none;\n  background: transparent;\n  animation: none;\n}\n\n.fmail-quick-handoff-box {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  margin-top: 6px;\n}\n\n.fmail-quick-handoff-text {\n  width: 100%;\n  min-height: 58px;\n  max-height: 110px;\n  resize: vertical;\n  padding: 6px 8px;\n  box-sizing: border-box;\n  border-radius: var(--dsw-radius-sm);\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  background: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-primary);\n  font: var(--dsw-font-xxs-12);\n}\n\n.fmail-quick-handoff-actions {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  flex-wrap: wrap;\n}\n\n.fmail-quick-overlay-card {\n  box-sizing: border-box;\n  pointer-events: auto;\n  width: min(440px, calc(100% - 24px));\n  display: flex;\n  flex-direction: column;\n  overflow: hidden;\n  border: 0;\n  border-radius: var(--dsw-radius-lg);\n  background: var(--dsw-alias-bg-layer-2);\n  color: var(--dsw-alias-label-primary);\n  box-shadow: var(--dsw-elevation-panel), var(--fmail-elevated-rim);\n  font: var(--dsw-font-xs-13);\n  transform-origin: bottom left;\n  animation: fmail-quick-in var(--fmail-dur-base) var(--fmail-ease-enter);\n}\n\n.fmail-quick-overlay-card[data-motion="closing"] {\n  animation: fmail-quick-out var(--fmail-dur-fast) var(--fmail-ease-exit) forwards;\n}\n\n.fmail-quick-overlay-head {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  flex-wrap: nowrap;\n  gap: 8px;\n  padding: 9px 12px;\n  border-bottom: 0.5px solid var(--dsw-alias-border-l2);\n  flex-shrink: 0;\n}\n\n.fmail-quick-head-left {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n  flex: 1 1 auto;\n  flex-wrap: wrap;\n}\n\n.fmail-quick-metrics {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  flex-wrap: wrap;\n  flex-shrink: 0;\n}\n\n.fmail-quick-overlay-title {\n  margin: 0;\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  font: var(--dsw-font-s-strong-14);\n  font-weight: 500;\n  color: var(--dsw-alias-label-primary);\n  white-space: nowrap;\n}\n\n.fmail-quick-overlay-tools {\n  display: flex;\n  align-items: center;\n  gap: 4px;\n  flex-shrink: 0;\n}\n\n.fmail-quick-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 4px;\n  height: 26px;\n  padding: 0 8px;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  border-radius: var(--dsw-radius-sm);\n  background: transparent;\n  color: var(--dsw-alias-label-primary);\n  font: var(--dsw-font-xxs-12);\n  white-space: nowrap;\n  flex-shrink: 0;\n  cursor: pointer;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-quick-btn:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-quick-btn-icon {\n  width: 26px;\n  min-width: 26px;\n  padding: 0;\n  border-color: transparent;\n  color: var(--dsw-alias-label-secondary);\n}\n\n@media (hover: hover) {\n  .fmail-quick-btn-icon:hover:not(:disabled) {\n    background: var(--dsw-alias-button-floating-hover);\n    color: var(--dsw-alias-label-primary);\n  }\n}\n\n.fmail-quick-btn[data-active="true"] {\n  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);\n  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 34%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 72%, var(--dsw-alias-label-primary));\n}\n\n.fmail-quick-btn:focus-visible,\n.fmail-capsule-main:focus-visible,\n.fmail-capsule-open:focus-visible,\n.fmail-quick-search:focus-visible,\n.fmail-quick-handoff-text:focus-visible,\n.fmail-quick-item:focus-visible {\n  outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);\n  outline-offset: 2px;\n}\n\n.fmail-quick-search-wrap {\n  padding: 8px 12px;\n  border-bottom: 0.5px solid var(--dsw-alias-border-l2);\n  flex-shrink: 0;\n}\n\n.fmail-quick-search {\n  box-sizing: border-box;\n  width: 100%;\n  height: 30px;\n  padding: 0 10px;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  border-radius: var(--dsw-radius-sm);\n  background: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-primary);\n  font: var(--dsw-font-xxs-12);\n}\n\n.fmail-quick-relay {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 8px 12px;\n  border-bottom: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 32%, transparent);\n  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 52%, var(--dsw-alias-label-primary));\n  font: var(--dsw-font-xxs-strong-12);\n}\n\n.fmail-quick-list {\n  flex: 1;\n  min-height: 0;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-gutter: stable;\n  margin: 0;\n  padding: 6px;\n  list-style: none;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.fmail-quick-item {\n  box-sizing: border-box;\n  width: 100%;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  padding: 8px 10px;\n  border: 0;\n  border-radius: var(--dsw-radius-sm);\n  background: transparent;\n  color: var(--dsw-alias-label-primary);\n  text-align: left;\n  cursor: pointer;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-quick-prompt-btn:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-quick-item[data-selected="true"] {\n  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent);\n}\n\n.fmail-quick-item-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  font: var(--dsw-font-xxs-12);\n  color: var(--dsw-alias-label-secondary);\n}\n\n.fmail-quick-item-subject {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font: var(--dsw-font-xs-13);\n  color: var(--dsw-alias-label-primary);\n}\n\n.fmail-quick-item[data-unread="true"] .fmail-quick-item-subject {\n  font-weight: 500;\n}\n\n.fmail-quick-empty {\n  padding: 18px 12px;\n  text-align: center;\n  font: var(--dsw-font-xxs-12);\n  color: var(--dsw-alias-label-secondary);\n}\n\n.fmail-quick-overlay-layer[data-tier="compact"] .fmail-quick-item {\n  padding: 6px 8px;\n}\n\n.fmail-quick-overlay-layer[data-tier="minimal"] .fmail-quick-item-head {\n  display: none;\n}\n\n.fmail-quick-overlay-layer[data-tier="minimal"] .fmail-quick-item {\n  padding: 5px 8px;\n}\n\n.fmail-quick-overlay-layer[data-tier="minimal"] .fmail-quick-prompts {\n  flex: 1;\n  min-height: 0;\n  overflow-y: auto;\n}\n\n.fmail-legacy-banner {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 8px 12px;\n  border-radius: var(--dsw-radius-sm);\n  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 34%, transparent);\n  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 52%, var(--dsw-alias-label-primary));\n  font: var(--dsw-font-xxs-12);\n}\n\n@media (max-resolution: 1.5dppx) {\n  .fmail-capsule,\n  .fmail-quick-btn,\n  .fmail-quick-search,\n  .fmail-quick-handoff-text,\n  .fmail-legacy-banner {\n    border-width: 1px;\n  }\n}\n\n@media (hover: hover) {\n  .fmail-capsule-main:hover,\n  .fmail-capsule-open:hover,\n  .fmail-quick-btn:hover,\n  .fmail-quick-item:hover {\n    background: var(--dsw-alias-button-floating-hover);\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .fmail-capsule *,\n  .fmail-quick-overlay-layer,\n  .fmail-quick-overlay-card {\n    animation-duration: var(--fmail-dur-instant);\n  }\n}\n\n.fmail-capsule-badge-danger {\n  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary));\n}\n\n.fmail-quick-minimal-tabs {\n  display: flex;\n  align-items: center;\n  gap: 4px;\n  padding: 6px 12px;\n  border-bottom: 0.5px solid var(--dsw-alias-border-l2);\n  flex-shrink: 0;\n}\n\n.fmail-quick-zone-mail {\n  display: flex;\n  flex-direction: column;\n  flex: 1;\n  min-height: 0;\n  overflow: hidden;\n}\n\n.fmail-quick-headline {\n  padding: 6px 12px;\n  border-bottom: 0.5px solid var(--dsw-alias-border-l2);\n  background: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-secondary);\n  font: var(--dsw-font-xxs-12);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  flex-shrink: 0;\n}\n\n.fmail-quick-item-sender,\n.fmail-quick-item-meta {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  min-width: 0;\n}\n\n.fmail-quick-prio {\n  padding: 0 5px;\n  border-radius: 999px;\n  corner-shape: round;\n  font: var(--dsw-font-xxxs-strong-11);\n  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 52%, var(--dsw-alias-label-primary));\n}\n\n.fmail-quick-prio[data-prio="P0"] {\n  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 72%, var(--dsw-alias-label-primary));\n}\n\n.fmail-quick-replied {\n  padding: 0 5px;\n  border-radius: 999px;\n  corner-shape: round;\n  font: var(--dsw-font-xxxs-strong-11);\n  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, var(--dsw-alias-label-primary));\n}\n\n.fmail-quick-prompts {\n  display: flex;\n  flex-direction: column;\n  gap: 3px;\n  padding: 8px 10px;\n  border-top: 0.5px solid var(--dsw-alias-border-l2);\n  background: var(--dsw-alias-bg-layer-1);\n  flex-shrink: 0;\n}\n\n.fmail-quick-prompt-btn {\n  box-sizing: border-box;\n  width: 100%;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 5px 8px;\n  border: 0.5px solid var(--dsw-alias-border-l2);\n  border-radius: var(--dsw-radius-sm);\n  background: var(--dsw-alias-bg-layer-2);\n  color: var(--dsw-alias-label-primary);\n  font: var(--dsw-font-xxs-12);\n  text-align: left;\n  cursor: pointer;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-quick-prompt-btn:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-quick-action-note {\n  padding: 4px 6px;\n  font: var(--dsw-font-xxxs-11);\n  color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 72%, var(--dsw-alias-label-primary));\n}\n\n.fmail-quick-kbd {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 16px;\n  height: 16px;\n  padding: 0 4px;\n  border-radius: var(--dsw-radius-xs);\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  background: var(--dsw-alias-bg-base);\n  color: var(--dsw-alias-label-secondary);\n  font-family: var(--ds-font-family-code);\n  font-size: 10px;\n  line-height: 1;\n}\n\n.fmail-quick-dock {\n  display: grid;\n  grid-template-columns: repeat(5, minmax(0, 1fr));\n  gap: 4px;\n  padding: 8px 10px;\n  border-top: 0.5px solid var(--dsw-alias-border-l2);\n  background: var(--dsw-alias-bg-layer-2);\n  flex-shrink: 0;\n}\n\n.fmail-quick-dock-btn {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  gap: 3px;\n  padding: 6px 2px;\n  border: 0;\n  border-radius: var(--dsw-radius-sm);\n  background: transparent;\n  color: var(--dsw-alias-label-secondary);\n  font: var(--dsw-font-xxxs-11);\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-quick-dock-btn:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-quick-prompt-btn:focus-visible,\n.fmail-quick-dock-btn:focus-visible {\n  outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);\n  outline-offset: 2px;\n}\n\n@media (hover: hover) {\n  .fmail-quick-prompt-btn:hover,\n  .fmail-quick-dock-btn:hover {\n    background: var(--dsw-alias-button-floating-hover);\n    color: var(--dsw-alias-label-primary);\n  }\n}\n';

// src/ui/styles/workbench.css
var workbench_default = '/* Scoped workbench styles for triage, priority badges, batch bar, thread timeline,\n * rules panel, today focus, todos, knowledge cards, briefing drawer, and global search.\n * Strictly live DSH tokens, zero bare colors, zero viewport units, corner-shape: round\n * on pills/dots, border: 0 on elevated dialogs/drawers, :hover inside @media (hover: hover). */\n.fmail-root .fmail-workspace-tabs {\n  display: inline-flex;\n  align-items: center;\n  align-self: flex-start;\n  gap: 2px;\n  padding: 3px;\n  border-radius: var(--dsw-radius-md);\n  background: var(--fmail-surface-subtle);\n  flex-shrink: 0;\n}\n\n.fmail-root .fmail-workspace-tab {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  height: 26px;\n  padding: 0 9px;\n  border: 0;\n  border-radius: var(--dsw-radius-sm);\n  background: transparent;\n  color: var(--fmail-text-secondary);\n  font: var(--dsw-font-xxs-12);\n  font-weight: 500;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-workspace-tab:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-root .fmail-workspace-tab[data-active="true"] {\n  background: var(--fmail-surface);\n  color: var(--fmail-text);\n  box-shadow: var(--dsw-elevation-soft);\n}\n\n.fmail-root .fmail-workspace-tab-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 16px;\n  height: 16px;\n  padding: 0 4px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n  font: var(--fmail-font-caption-strong);\n  line-height: 1;\n  font-variant-numeric: tabular-nums;\n}\n\n.fmail-root .fmail-prio-filters {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 4px;\n  padding: 6px 10px;\n  border-bottom: var(--fmail-hairline) solid var(--fmail-border);\n}\n\n.fmail-root .fmail-prio-chip {\n  height: 22px;\n  padding: 0 8px;\n  border: var(--fmail-hairline) solid var(--fmail-border-strong);\n  border-radius: 999px;\n  corner-shape: round;\n  background: transparent;\n  color: var(--fmail-text-secondary);\n  font: var(--dsw-font-xxxs-strong-11);\n  font-weight: 500;\n  cursor: pointer;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), border-color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-prio-chip:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-root .fmail-prio-chip[data-active="true"] {\n  background: var(--fmail-accent-bg);\n  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 36%, transparent);\n  color: var(--fmail-accent-fg);\n}\n\n.fmail-root .fmail-prio-badge {\n  display: inline-flex;\n  align-items: center;\n  height: 16px;\n  padding: 0 5px;\n  border-radius: 999px;\n  corner-shape: round;\n  font: var(--dsw-font-xxxs-strong-11);\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n  flex-shrink: 0;\n}\n\n.fmail-root .fmail-prio-badge[data-prio="P0"] {\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n}\n\n.fmail-root .fmail-prio-badge[data-prio="P1"] {\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n}\n\n.fmail-root .fmail-prio-badge[data-prio="P2"] {\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text-secondary);\n}\n\n.fmail-root .fmail-batch-bar {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  padding: 6px 10px;\n  background: var(--fmail-accent-bg);\n  color: var(--fmail-accent-fg);\n  font: var(--dsw-font-xxs-12);\n  border-bottom: var(--fmail-hairline) solid var(--fmail-border);\n  animation: fmail-disclosure-in var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-batch-actions {\n  display: inline-flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 4px;\n}\n\n.fmail-root .fmail-list-check {\n  width: 14px;\n  height: 14px;\n  margin: 0;\n  flex-shrink: 0;\n  accent-color: var(--dsw-alias-state-business-primary);\n  cursor: pointer;\n}\n\n.fmail-root .fmail-undo-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 6px 10px;\n  margin-top: 8px;\n  border-radius: var(--dsw-radius-sm);\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n  font: var(--dsw-font-xxs-12);\n  animation: fmail-disclosure-in var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-thread-panel {\n  margin-top: 8px;\n  border-top: var(--fmail-hairline) solid var(--fmail-border);\n  padding-top: 8px;\n}\n\n.fmail-root .fmail-thread-list {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  margin: 6px 0 0;\n  padding: 0;\n  list-style: none;\n  animation: fmail-disclosure-in var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-thread-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  width: 100%;\n  padding: 6px 8px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--dsw-radius-sm);\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text);\n  font: var(--dsw-font-xxs-12);\n  text-align: left;\n  cursor: pointer;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), border-color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-thread-row:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-root .fmail-thread-row[data-active="true"] {\n  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 42%, transparent);\n  background: var(--fmail-accent-bg);\n}\n\n.fmail-root .fmail-wb-scroll {\n  flex: 1;\n  min-height: 0;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-gutter: stable;\n  padding: 16px;\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n  scrollbar-width: thin;\n  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;\n}\n\n.fmail-root .fmail-wb-inner {\n  width: 100%;\n  max-width: 960px;\n  margin: 0 auto;\n  display: flex;\n  flex-direction: column;\n  gap: 16px;\n}\n\n.fmail-root .fmail-page-header {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 10px 14px;\n}\n\n.fmail-root .fmail-page-header-left {\n  display: flex;\n  align-items: center;\n  gap: 12px;\n  min-width: 0;\n}\n\n.fmail-root .fmail-page-icon {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 34px;\n  height: 34px;\n  flex-shrink: 0;\n  border-radius: var(--dsw-radius-md);\n  background: var(--fmail-accent-bg);\n  color: var(--fmail-accent-fg);\n}\n\n.fmail-root .fmail-page-title-group {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  min-width: 0;\n}\n\n.fmail-root .fmail-page-title {\n  margin: 0;\n  font: var(--dsw-font-base-strong-16);\n  font-weight: 500;\n  letter-spacing: -0.015em;\n  color: var(--fmail-text);\n}\n\n.fmail-root .fmail-page-subtitle {\n  margin: 0;\n  font: var(--dsw-font-xxs-12);\n  color: var(--fmail-text-muted);\n}\n\n.fmail-root .fmail-page-header-actions {\n  display: inline-flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n\n.fmail-root .fmail-wb-empty {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  gap: 8px;\n  padding: 28px 16px;\n  text-align: center;\n  color: var(--fmail-text-tertiary);\n  font: var(--dsw-font-xxs-12);\n}\n\n.fmail-root .fmail-wb-footer-meta {\n  font: var(--dsw-font-xxxs-11);\n  color: var(--fmail-text-tertiary);\n  font-variant-numeric: tabular-nums;\n  padding: 2px 2px 8px;\n}\n\n.fmail-root .fmail-wb-section {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding-top: 10px;\n  border-top: var(--fmail-hairline) solid var(--fmail-border-subtle);\n}\n\n.fmail-root .fmail-wb-section:first-of-type {\n  border-top: 0;\n  padding-top: 0;\n}\n\n.fmail-root .fmail-wb-loading {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  padding: 14px 16px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--dsw-radius-lg);\n  background: var(--fmail-surface);\n}\n\n.fmail-root .fmail-form-grid {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 8px;\n  width: 100%;\n}\n\n.fmail-root .fmail-form-span-2 {\n  grid-column: 1 / -1;\n}\n\n.fmail-root .fmail-form-row-stretch {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  width: 100%;\n}\n\n.fmail-root .fmail-form-row-stretch > .fmail-wb-grow {\n  flex: 1 1 200px;\n  min-width: 140px;\n}\n\n@container fmail-root (max-width: 640px) {\n  .fmail-root .fmail-form-grid {\n    grid-template-columns: minmax(0, 1fr);\n  }\n}\n\n.fmail-root .fmail-wb-grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));\n  gap: 10px;\n}\n\n.fmail-root .fmail-wb-stat {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  padding: 14px 16px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--dsw-radius-lg);\n  background: var(--fmail-surface);\n}\n\n.fmail-root .fmail-wb-stat-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  color: var(--fmail-text-tertiary);\n}\n\n.fmail-root .fmail-wb-stat-label {\n  font: var(--dsw-font-xxs-12);\n  color: var(--fmail-text-secondary);\n}\n\n.fmail-root .fmail-wb-stat-value {\n  font-size: 24px;\n  line-height: 30px;\n  font-weight: 500;\n  letter-spacing: -0.02em;\n  font-variant-numeric: tabular-nums;\n  color: var(--fmail-text);\n}\n\n.fmail-root .fmail-wb-stat-value[data-tone="danger"] {\n  color: var(--fmail-danger-text);\n}\n\n.fmail-root .fmail-wb-stat-value[data-tone="warn"] {\n  color: var(--fmail-warn-text);\n}\n\n.fmail-root .fmail-wb-stat-value[data-tone="accent"] {\n  color: var(--fmail-accent-fg);\n}\n\n.fmail-root .fmail-wb-stat-value[data-tone="ok"] {\n  color: var(--fmail-success-text);\n}\n\n.fmail-root .fmail-wb-card {\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n  padding: 16px 18px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--dsw-radius-lg);\n  background: var(--fmail-surface);\n  contain: layout style;\n}\n\n.fmail-root .fmail-wb-card.fmail-warning-banner {\n  margin: 0;\n  padding: 14px 16px;\n  background: var(--fmail-warn-bg);\n  border-color: var(--fmail-warn-border);\n}\n\n.fmail-root .fmail-wb-card-title-row {\n  display: inline-flex;\n  align-items: center;\n  gap: 7px;\n  min-width: 0;\n}\n\n.fmail-root .fmail-wb-card-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.fmail-root .fmail-wb-head-top {\n  align-items: flex-start;\n}\n\n.fmail-root .fmail-wb-card-title {\n  margin: 0;\n  font: var(--dsw-font-s-strong-14);\n  font-weight: 500;\n  color: var(--fmail-text);\n}\n\n.fmail-root .fmail-wb-list {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  margin: 0;\n  padding: 0;\n  list-style: none;\n}\n\n.fmail-root .fmail-wb-list > li:nth-child(n + 12) {\n  content-visibility: auto;\n  contain-intrinsic-size: auto none auto 56px;\n}\n\n.fmail-root .fmail-wb-item {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 8px 10px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--dsw-radius-sm);\n  background: var(--fmail-surface-subtle);\n}\n\n.fmail-root .fmail-wb-item-main {\n  min-width: 0;\n  flex: 1;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.fmail-root .fmail-wb-item-title {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font: var(--dsw-font-xs-13);\n  font-weight: 500;\n  color: var(--fmail-text);\n}\n\n.fmail-root .fmail-wb-item-meta {\n  font: var(--dsw-font-xxs-12);\n  color: var(--fmail-text-secondary);\n}\n\n.fmail-root .fmail-wb-form {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.fmail-root .fmail-wb-input,\n.fmail-root .fmail-wb-select,\n.fmail-root .fmail-wb-textarea {\n  box-sizing: border-box;\n  border: var(--fmail-hairline) solid var(--fmail-border-strong);\n  border-radius: var(--dsw-radius-sm);\n  background: var(--fmail-surface-recessed);\n  color: var(--fmail-text);\n  font: var(--dsw-font-xs-13);\n}\n\n.fmail-root .fmail-wb-input,\n.fmail-root .fmail-wb-select {\n  height: 32px;\n  padding: 0 10px;\n}\n\n.fmail-root .fmail-wb-select {\n  padding-right: 22px;\n}\n\n.fmail-root .fmail-wb-textarea {\n  padding: 8px 10px;\n}\n\n.fmail-root .fmail-tpl-input {\n  flex: 1;\n  min-width: 180px;\n}\n\n.fmail-root .fmail-wb-textarea {\n  width: 100%;\n  min-height: 72px;\n  resize: vertical;\n}\n\n.fmail-root .fmail-wb-drawer-backdrop {\n  position: fixed;\n  inset: 0;\n  z-index: var(--fui-z-drawer, 500);\n  display: flex;\n  justify-content: flex-end;\n  overflow: hidden;\n  overscroll-behavior: contain;\n  background: color-mix(in srgb, var(--dsw-alias-bg-mask-1) 36%, transparent);\n  -webkit-backdrop-filter: blur(4px);\n  backdrop-filter: blur(4px);\n  animation: fmail-fade-in var(--fmail-dur-sheet) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-wb-drawer-backdrop[data-motion="closing"] {\n  pointer-events: none;\n  animation: fmail-fade-out 130ms var(--fmail-ease-exit) forwards;\n}\n\n.fmail-root .fmail-wb-drawer {\n  box-sizing: border-box;\n  width: min(520px, 100%);\n  height: 100%;\n  display: flex;\n  flex-direction: column;\n  border: 0;\n  background: var(--fmail-overlay);\n  color: var(--fmail-text);\n  box-shadow: var(--dsw-elevation-panel), var(--fmail-elevated-rim);\n  padding: 0;\n  gap: 0;\n  overflow: hidden;\n  animation: fmail-drawer-in var(--fmail-dur-sheet) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-wb-drawer[data-motion="closing"] {\n  animation: fmail-drawer-out 130ms var(--fmail-ease-exit) forwards;\n}\n\n.fmail-root .fmail-wb-drawer-head {\n  flex: 0 0 auto;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  padding: calc(16px + var(--dsh-frame-top-clearance, 0px)) 16px 12px;\n  border-bottom: var(--fmail-hairline) solid var(--fmail-border-subtle);\n  background: var(--fmail-overlay);\n}\n\n.fmail-root .fmail-wb-drawer-body {\n  flex: 1;\n  min-height: 0;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  scrollbar-gutter: stable;\n  padding: 14px 16px 16px;\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n  scrollbar-width: thin;\n  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;\n}\n\n.fmail-root .fmail-search-modal {\n  width: min(640px, calc(100% - 32px));\n  max-height: min(640px, calc(100% - 80px));\n  display: flex;\n  flex-direction: column;\n  border: 0;\n  box-shadow: var(--dsw-elevation-prominent), var(--fmail-elevated-rim);\n}\n\n.fmail-root .fmail-wb-conflict {\n  padding: 8px 10px;\n  border-radius: var(--dsw-radius-sm);\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n  font: var(--dsw-font-xxs-12);\n}\n\n.fmail-root .fmail-wb-tags {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px;\n}\n\n.fmail-root .fmail-wb-tag {\n  padding: 1px 6px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--fmail-surface-recessed);\n  color: var(--fmail-text-secondary);\n  font: var(--dsw-font-xxxs-strong-11);\n}\n\n.fmail-root .fmail-workspace-tab:focus-visible,\n.fmail-root .fmail-prio-chip:focus-visible,\n.fmail-root .fmail-thread-row:focus-visible,\n.fmail-root .fmail-wb-input:focus-visible,\n.fmail-root .fmail-wb-select:focus-visible,\n.fmail-root .fmail-wb-textarea:focus-visible {\n  outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);\n  outline-offset: 2px;\n}\n\n@media (max-resolution: 1.5dppx) {\n  .fmail-root .fmail-prio-chip,\n  .fmail-root .fmail-thread-row,\n  .fmail-root .fmail-wb-stat,\n  .fmail-root .fmail-wb-card,\n  .fmail-root .fmail-wb-item,\n  .fmail-root .fmail-wb-input,\n  .fmail-root .fmail-wb-select,\n  .fmail-root .fmail-wb-textarea {\n    border-width: 1px;\n  }\n}\n\n@media (hover: hover) {\n  .fmail-root .fmail-workspace-tab:hover:not([data-active="true"]),\n  .fmail-root .fmail-prio-chip:hover:not([data-active="true"]),\n  .fmail-root .fmail-thread-row:hover {\n    background: var(--dsw-alias-button-floating-hover);\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .fmail-root .fmail-wb-drawer-backdrop,\n  .fmail-root .fmail-wb-drawer {\n    animation: fmail-fade-in var(--fmail-dur-instant) ease-out !important;\n  }\n}\n\n/* Slice 5\u20137 additions: snooze popover, commitment receipt chips, briefing insight card, entity shelf. */\n.fmail-root .fmail-snooze-wrap {\n  position: relative;\n  display: inline-flex;\n}\n\n.fmail-root .fmail-snooze-popover {\n  position: absolute;\n  top: calc(100% + 4px);\n  left: 0;\n  z-index: var(--fui-z-popover, 100);\n  min-width: 148px;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  display: flex;\n  flex-direction: column;\n  padding: 4px;\n  border: 0;\n  border-radius: var(--dsw-radius-md);\n  background: var(--fmail-overlay);\n  box-shadow: var(--dsw-elevation-panel), var(--fmail-elevated-rim);\n  scrollbar-width: thin;\n  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;\n  transform-origin: top left;\n  animation: fmail-popover-in-down var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-snooze-popover[data-placement="top-left"] {\n  transform-origin: bottom left;\n  animation-name: fmail-popover-in-up;\n}\n\n.fmail-root .fmail-snooze-popover[data-placement="bottom-right"] {\n  transform-origin: top right;\n}\n\n.fmail-root .fmail-snooze-popover[data-placement="top-right"] {\n  transform-origin: bottom right;\n  animation-name: fmail-popover-in-up;\n}\n\n.fmail-root .fmail-snooze-option {\n  border: 0;\n  background: transparent;\n  color: var(--fmail-text);\n  font: var(--dsw-font-xxs-12);\n  text-align: left;\n  padding: 6px 10px;\n  border-radius: var(--dsw-radius-sm);\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-snooze-option:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-root .fmail-wb-commitment {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding: 10px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--dsw-radius-sm);\n  background: var(--fmail-surface-subtle);\n}\n\n.fmail-root .fmail-wb-item-head {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.fmail-root .fmail-tier-badge {\n  display: inline-flex;\n  align-items: center;\n  height: 16px;\n  padding: 0 6px;\n  border-radius: 999px;\n  corner-shape: round;\n  font: var(--dsw-font-xxxs-strong-11);\n  font-weight: 500;\n  background: var(--fmail-surface-recessed);\n  color: var(--fmail-text-secondary);\n}\n\n.fmail-root .fmail-tier-badge[data-tier="overdue"],\n.fmail-root .fmail-tier-badge[data-tier="due_today"] {\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n}\n\n.fmail-root .fmail-tier-badge[data-tier="d1"],\n.fmail-root .fmail-tier-badge[data-tier="d3"] {\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n}\n\n.fmail-root .fmail-receipt-chips {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 6px;\n}\n\n.fmail-root .fmail-receipt-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  padding: 2px 8px;\n  border-radius: 999px;\n  corner-shape: round;\n  font: var(--dsw-font-xxxs-strong-11);\n  background: var(--fmail-surface);\n  color: var(--fmail-text-secondary);\n}\n\n.fmail-root .fmail-receipt-chip[data-status="confirmed"] {\n  background: var(--fmail-success-bg);\n  color: var(--fmail-success-text);\n}\n\n.fmail-root .fmail-receipt-chip[data-status="pending_confirmation"] {\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n}\n\n.fmail-root .fmail-wb-edit-form {\n  width: 100%;\n  flex-direction: column;\n  align-items: stretch;\n}\n\n.fmail-root .fmail-insight-card,\n.fmail-root .fmail-entity-shelf {\n  margin-top: 8px;\n  padding: 8px 10px;\n  border: var(--fmail-hairline) solid var(--fmail-border);\n  border-radius: var(--dsw-radius-sm);\n  background: var(--fmail-surface-subtle);\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  font: var(--dsw-font-xxs-12);\n  color: var(--fmail-text-secondary);\n}\n\n.fmail-root .fmail-entity-row {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n}\n\n.fmail-root .fmail-entity-pill {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 22px;\n  padding: 0 8px;\n  border: var(--fmail-hairline) solid var(--fmail-border-strong);\n  border-radius: 999px;\n  corner-shape: round;\n  background: var(--fmail-surface);\n  color: var(--fmail-text);\n  font: var(--dsw-font-xxxs-strong-11);\n  cursor: pointer;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-entity-pill:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-root .fmail-entity-pill[data-scope="external"] {\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n  border-color: color-mix(in srgb, var(--fmail-warn-text) 28%, transparent);\n}\n\n.fmail-root .fmail-entity-popover {\n  padding: 8px 10px;\n  border: 0;\n  border-radius: var(--dsw-radius-sm);\n  background: var(--fmail-overlay);\n  box-shadow: var(--dsw-elevation-panel), var(--fmail-elevated-rim);\n  color: var(--fmail-text);\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  animation: fmail-disclosure-in var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-warning-banner {\n  margin: 0 0 8px;\n  padding: 8px 10px;\n  border-radius: var(--dsw-radius-sm);\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n  font: var(--dsw-font-xxs-12);\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n}\n\n@media (max-resolution: 1.5dppx) {\n  .fmail-root .fmail-wb-commitment,\n  .fmail-root .fmail-insight-card,\n  .fmail-root .fmail-entity-shelf,\n  .fmail-root .fmail-entity-pill {\n    border-width: 1px;\n  }\n}\n\n@media (hover: hover) {\n  .fmail-root .fmail-snooze-option:hover,\n  .fmail-root .fmail-entity-pill:hover {\n    background: var(--dsw-alias-button-floating-hover);\n  }\n}\n\n.fmail-root .fmail-thread-row-rich {\n  align-items: flex-start;\n  justify-content: flex-start;\n  gap: 10px;\n  padding: 8px 10px;\n}\n\n.fmail-root .fmail-thread-avatar {\n  flex: 0 0 auto;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  border-radius: 50%;\n  corner-shape: round;\n  font: var(--dsw-font-xxxs-strong-11);\n}\n\n.fmail-root .fmail-thread-main {\n  flex: 1;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.fmail-root .fmail-thread-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.fmail-root .fmail-thread-sender {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font: var(--dsw-font-xxs-strong-12);\n  color: var(--fmail-text);\n}\n\n.fmail-root .fmail-thread-subject {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font: var(--dsw-font-xxs-12);\n  color: var(--fmail-text-secondary);\n}\n\n.fmail-root .fmail-thread-snippet {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font: var(--dsw-font-xxxs-11);\n  color: var(--fmail-text-muted);\n}\n\n.fmail-root .fmail-search-controls {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.fmail-root .fmail-briefing-kpis {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n}\n\n.fmail-root .fmail-briefing-kpi {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  padding: 2px 8px;\n  border-radius: 999px;\n  corner-shape: round;\n  font: var(--dsw-font-xxxs-strong-11);\n  font-variant-numeric: tabular-nums;\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text-secondary);\n}\n\n.fmail-root .fmail-briefing-kpi[data-tone="danger"] {\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n}\n\n.fmail-root .fmail-briefing-kpi[data-tone="warn"] {\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n}\n\n.fmail-root .fmail-search-results {\n  padding: 2px 0;\n  gap: 10px;\n}\n\n.fmail-root .fmail-wb-item-clickable {\n  width: 100%;\n  text-align: left;\n  cursor: pointer;\n}\n\n.fmail-root .fmail-wb-stat-btn {\n  width: 100%;\n  text-align: left;\n  font: inherit;\n  color: inherit;\n  cursor: pointer;\n  transition: background-color 100ms var(--fmail-ease), border-color 100ms var(--fmail-ease);\n}\n\n.fmail-root .fmail-wb-stat-btn:focus-visible {\n  outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);\n  outline-offset: 2px;\n}\n\n.fmail-root .fmail-more-wrap {\n  position: relative;\n  display: inline-flex;\n}\n\n.fmail-root .fmail-more-menu {\n  position: absolute;\n  top: calc(100% + 4px);\n  right: 0;\n  z-index: var(--fui-z-popover, 100);\n  min-width: 144px;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  display: flex;\n  flex-direction: column;\n  padding: 4px;\n  border: 0;\n  border-radius: var(--dsw-radius-md);\n  background: var(--fmail-overlay);\n  box-shadow: var(--dsw-elevation-panel), var(--fmail-elevated-rim);\n  scrollbar-width: thin;\n  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;\n  transform-origin: top right;\n  animation: fmail-popover-in-down var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-more-menu[data-placement="top-right"] {\n  transform-origin: bottom right;\n  animation-name: fmail-popover-in-up;\n}\n\n.fmail-root .fmail-more-menu[data-placement="bottom-left"] {\n  transform-origin: top left;\n}\n\n.fmail-root .fmail-more-menu[data-placement="top-left"] {\n  transform-origin: bottom left;\n  animation-name: fmail-popover-in-up;\n}\n\n.fmail-root .fmail-more-option {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  border: 0;\n  background: transparent;\n  color: var(--fmail-text);\n  font: var(--dsw-font-xxs-12);\n  text-align: left;\n  padding: 6px 10px;\n  border-radius: var(--dsw-radius-sm);\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-root .fmail-more-option:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-root .fmail-rule-group-title {\n  margin: 8px 0 4px;\n  font: var(--dsw-font-xxxs-strong-11);\n  color: var(--fmail-text-tertiary);\n}\n\n.fmail-global-toast {\n  position: fixed;\n  top: calc(var(--dsh-frame-top-clearance, 0px) + 12px);\n  left: 0;\n  right: 0;\n  margin-inline: auto;\n  width: fit-content;\n  z-index: var(--fui-z-toast, 1100);\n  max-width: min(420px, calc(100% - 32px));\n  padding: 8px 14px;\n  border-radius: 999px;\n  corner-shape: round;\n  border: 0;\n  background: var(--dsw-alias-bg-layer-2);\n  color: var(--dsw-alias-label-primary);\n  font: var(--dsw-font-xxs-strong-12);\n  box-shadow: var(--dsw-elevation-panel), var(--fmail-elevated-rim);\n  pointer-events: none;\n  animation: fmail-toast-in var(--fmail-dur-base) var(--fmail-ease-enter);\n}\n\n.fmail-global-toast[data-motion="closing"] {\n  animation: fmail-toast-out 100ms var(--fmail-ease-exit) forwards;\n}\n\n.fmail-right-pane {\n  display: flex;\n  flex-direction: column;\n  height: 100%;\n  min-height: 0;\n  width: 100%;\n  padding: 12px;\n  gap: 10px;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  background: var(--dsw-alias-bg-base);\n  color: var(--dsw-alias-label-primary);\n  scrollbar-width: thin;\n  scrollbar-color: var(--dsh-scrollbar-thumb) transparent;\n}\n\n.fmail-right-pane-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.fmail-right-pane-title {\n  margin: 0;\n  font: var(--dsw-font-s-strong-14);\n  font-weight: 500;\n  overflow-wrap: anywhere;\n}\n\n.fmail-right-pane-body {\n  flex: 1;\n  min-height: 120px;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding: 10px 12px;\n  border: var(--fmail-hairline) solid var(--dsw-alias-border-l2);\n  border-radius: var(--dsw-radius-md);\n  background: var(--dsw-alias-bg-layer-1);\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n  font: var(--dsw-font-xs-13);\n  line-height: 1.6;\n}\n\n.fmail-right-pane-reply {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding-top: 8px;\n  border-top: var(--fmail-hairline) solid var(--dsw-alias-border-l2);\n  animation: fmail-disclosure-in var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-composer-dock {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n  padding: 4px 0;\n}\n\n.fmail-dock-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  max-width: 100%;\n  height: 26px;\n  padding: 0 8px;\n  border-radius: 999px;\n  corner-shape: round;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  background: var(--dsw-alias-settings-card-fill);\n  color: var(--dsw-alias-label-primary);\n  font: var(--dsw-font-xxs-12);\n  animation: fmail-disclosure-in var(--fmail-dur-fast) var(--fmail-ease-enter);\n}\n\n.fmail-dock-chip[data-tone="warn"] {\n  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 36%, transparent);\n  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 52%, var(--dsw-alias-label-primary));\n}\n\n.fmail-dock-chip-btn {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  border: 0;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  padding: 0;\n  cursor: pointer;\n  max-width: 240px;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  transition: color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-dock-chip-btn:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-dock-chip-remove {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 16px;\n  height: 16px;\n  border: 0;\n  border-radius: 999px;\n  corner-shape: round;\n  background: transparent;\n  color: var(--dsw-alias-label-secondary);\n  cursor: pointer;\n  padding: 0;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-dock-chip-remove:active:not(:disabled) {\n  transform: scale(0.96);\n}\n\n.fmail-dock-safe-dot {\n  width: 6px;\n  height: 6px;\n  border-radius: 50%;\n  corner-shape: round;\n  background: var(--dsw-alias-state-success-primary);\n  flex-shrink: 0;\n}\n\n.fmail-dock-safe-dot[data-tone="warn"] {\n  background: var(--dsw-alias-state-warn-primary);\n}\n\n.fmail-dock-safe-dot[data-tone="danger"] {\n  background: var(--dsw-alias-state-error-primary);\n}\n\n@media (hover: hover) {\n  .fmail-root .fmail-wb-stat-btn:hover,\n  .fmail-root .fmail-more-option:hover {\n    background: var(--fmail-hover);\n  }\n  .fmail-dock-chip-remove:hover {\n    background: var(--dsw-alias-interactive-bg-hover);\n  }\n}\n\n@media (hover: hover) {\n  .fmail-root .fmail-wb-item-clickable:hover {\n    background: var(--fmail-hover);\n    border-color: var(--fmail-border-strong);\n  }\n}\n\n.fmail-root .fmail-wb-item[data-active="true"],\n.fmail-root .fmail-wb-item-meta[data-active="true"] {\n  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 42%, transparent);\n  background: var(--fmail-accent-bg);\n}\n';

// src/ui/styles/chat-cards.css
var chat_cards_default = '/* Native DSH chat cards & zero-prerequisite mail login onboarding card.\n * Scoped under .fmail-chat-card / .fmail-auth-card; strictly live DSH tokens,\n * zero bare colors, zero viewport units, corner-shape: round on pills/dots,\n * border: 0 on elevated cards, :hover inside @media (hover: hover). */\n.fmail-chat-card,\n.fmail-auth-card {\n  box-sizing: border-box;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding: 12px 14px;\n  border: 0.5px solid var(--dsw-alias-settings-card-stroke);\n  border-radius: var(--dsw-radius-lg);\n  background: var(--dsw-alias-settings-card-fill);\n  color: var(--dsw-alias-label-primary);\n  font: var(--dsw-font-xs-13);\n  line-height: 1.5;\n}\n\n.fmail-auth-card[data-compact="true"] {\n  border: 0;\n  background: transparent;\n  padding: 6px 4px;\n}\n\n.fmail-auth-card-head,\n.fmail-chat-card-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.fmail-auth-card-title-group {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  min-width: 0;\n}\n\n.fmail-auth-card-icon {\n  width: 30px;\n  height: 30px;\n  border-radius: var(--dsw-radius-md);\n  flex-shrink: 0;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 72%, var(--dsw-alias-label-primary));\n}\n\n.fmail-auth-card-title,\n.fmail-chat-card-title {\n  margin: 0;\n  font: var(--dsw-font-s-strong-14);\n  font-weight: 500;\n  color: var(--dsw-alias-label-primary);\n}\n\n.fmail-auth-card-desc,\n.fmail-chat-card-meta {\n  margin: 0;\n  font: var(--dsw-font-xxs-12);\n  color: var(--dsw-alias-label-secondary);\n}\n\n.fmail-auth-email-row {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 6px 10px;\n  border: 0.5px solid var(--dsw-alias-border-l2);\n  border-radius: var(--dsw-radius-sm);\n  background: var(--dsw-alias-bg-layer-1);\n  font: var(--dsw-font-xxs-strong-12);\n}\n\n.fmail-auth-pill {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 18px;\n  padding: 0 7px;\n  border-radius: 999px;\n  corner-shape: round;\n  background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 62%, var(--dsw-alias-label-primary));\n  font: var(--dsw-font-xxxs-strong-11);\n  font-weight: 500;\n  white-space: nowrap;\n}\n\n.fmail-auth-pill[data-tone="warn"] {\n  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 54%, var(--dsw-alias-label-primary));\n}\n\n.fmail-auth-pill[data-tone="danger"] {\n  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 14%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 54%, var(--dsw-alias-label-primary));\n}\n\n.fmail-auth-actions,\n.fmail-chat-card-actions {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.fmail-chat-btn {\n  box-sizing: border-box;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  height: 28px;\n  padding: 0 12px;\n  border: 0.5px solid var(--dsw-alias-border-l3);\n  border-radius: var(--dsw-radius-sm);\n  background: transparent;\n  color: var(--dsw-alias-label-primary);\n  font: var(--dsw-font-xxs-12);\n  font-weight: 500;\n  cursor: pointer;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-chat-btn:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-chat-btn[data-variant="primary"] {\n  border-color: transparent;\n  background: var(--dsw-alias-button-primary-fill);\n  color: var(--dsw-alias-label-primary-foreground);\n}\n\n.fmail-chat-btn:disabled {\n  opacity: 0.5;\n  cursor: default;\n}\n\n.fmail-chat-btn:focus-visible,\n.fmail-chat-row-btn:focus-visible {\n  outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);\n  outline-offset: 2px;\n}\n\n.fmail-chat-list {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  margin: 0;\n  padding: 0;\n  list-style: none;\n}\n\n.fmail-chat-row-btn {\n  box-sizing: border-box;\n  width: 100%;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 6px 8px;\n  border: 0.5px solid var(--dsw-alias-border-l2);\n  border-radius: var(--dsw-radius-sm);\n  background: var(--dsw-alias-bg-layer-1);\n  color: var(--dsw-alias-label-primary);\n  font: var(--dsw-font-xxs-12);\n  text-align: left;\n  cursor: pointer;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-chat-row-btn:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-chat-row-title {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  flex: 1;\n  min-width: 0;\n}\n\n.fmail-chat-card-note {\n  font: var(--dsw-font-xxs-12);\n  color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 54%, var(--dsw-alias-label-primary));\n}\n\n.fmail-chat-card-stats {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 10px;\n  font: var(--dsw-font-xxs-strong-12);\n  font-variant-numeric: tabular-nums;\n  color: var(--dsw-alias-label-primary);\n}\n\n.fmail-chat-row-item {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n}\n\n.fmail-chat-row-item .fmail-chat-row-btn {\n  flex: 1;\n  min-width: 0;\n}\n\n.fmail-chat-pill-btn {\n  display: inline-flex;\n  align-items: center;\n  height: 20px;\n  padding: 0 8px;\n  border: 0.5px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 32%, transparent);\n  border-radius: 999px;\n  corner-shape: round;\n  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, transparent);\n  color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 54%, var(--dsw-alias-label-primary));\n  font: var(--dsw-font-xxxs-strong-11);\n  font-weight: 500;\n  cursor: pointer;\n  transition: background-color var(--fmail-dur-fast) var(--fmail-ease-state), color var(--fmail-dur-fast) var(--fmail-ease-state), transform var(--fmail-dur-instant) var(--fmail-ease-enter);\n}\n\n.fmail-chat-pill-btn:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.fmail-chat-pill-btn:focus-visible {\n  outline: var(--dsw-focus-ring-width) solid var(--dsw-alias-state-business-primary);\n  outline-offset: 2px;\n}\n\n@media (max-resolution: 1.5dppx) {\n  .fmail-chat-card,\n  .fmail-auth-card,\n  .fmail-auth-email-row,\n  .fmail-chat-btn,\n  .fmail-chat-row-btn {\n    border-width: 1px;\n  }\n}\n\n@media (hover: hover) {\n  .fmail-chat-btn:hover:not(:disabled):not([data-variant="primary"]),\n  .fmail-chat-row-btn:hover {\n    background: var(--dsw-alias-button-floating-hover);\n  }\n  .fmail-chat-btn[data-variant="primary"]:hover:not(:disabled) {\n    background: var(--dsw-alias-button-primary-hover);\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .fmail-chat-card *,\n  .fmail-auth-card * {\n    animation: none;\n  }\n}\n';

// src/client.ts
var PLUGIN_ID = "@heluo/forge-plugin-mail";
var MAIN_PANEL_KEY = "forge-mail";
var SETTINGS_SECTION_ORDER = 58;
var SIDEBAR_ENTRY_ORDER = 30;
var COMPOSER_CAPSULE_ORDER = 25;
var COMPOSER_DOCK_ORDER = 28;
var QUICK_OVERLAY_ORDER = 80;
var MAIL_AUTH_TURN_TAIL_ORDER = 42;
var MAIL_DOCK_ID = "forge-mail-dock";
var MAIL_LOCALE_NS = "forge-mail";
var MAIL_LOCALE_DICT = {
  zh: {
    "entry.title": "\u5C0F\u539F\u90AE\u4EF6",
    "rightPane.title": "\u5C0F\u539F\u90AE\u4EF6",
    "dock.linkedPrefix": "\u5173\u8054\uFF1A",
    "dock.removeLinked": "\u79FB\u9664\u5173\u8054\u90AE\u4EF6"
  },
  en: {
    "entry.title": "XiaoYuan Mail",
    "rightPane.title": "XiaoYuan Mail",
    "dock.linkedPrefix": "Linked: ",
    "dock.removeLinked": "Remove linked message"
  }
};
var MAIL_TOOL_NAMES = [
  "forge_mail_status",
  "forge_mail_today",
  "forge_mail_search",
  "forge_mail_read_context",
  "forge_mail_briefing",
  "forge_mail_todos",
  "forge_mail_knowledge"
];
var STYLE_PLUGIN_CSS = "@heluo/forge-plugin-mail/client.css";
var API_PREFIX = "/mail/v1";
var REACHABILITY_RETRY_DELAYS_MS = [5e3, 15e3, 3e4, 6e4];
var inject = ["slots", "locale"];
function injectMailStyles() {
  return injectPluginStyles(
    PLUGIN_ID,
    STYLE_PLUGIN_CSS,
    [tokens_default, patterns_default, tokens_default2, layout_default, list_reader_default, compose_default, overlays_default, capsule_overlay_default, workbench_default, chat_cards_default].join("\n")
  );
}
function createMailStore(apiBase = API_PREFIX, hooks = {}) {
  let snapshot = {
    initialized: false,
    iamDenied: false,
    offline: false,
    bootstrap: null,
    statusMessage: "",
    statusNonce: 0,
    quickOverlayOpen: false,
    pendingNavigation: null,
    globalToastMounted: false,
    linkedContext: null,
    rightPaneTarget: null
  };
  const listeners = /* @__PURE__ */ new Set();
  function emit(patch) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
  }
  async function apiFetch(path, init = {}) {
    const method = (init.method ?? "GET").toUpperCase();
    const headers = {
      ...init.headers
    };
    if (method !== "GET" && method !== "HEAD") {
      headers["content-type"] = "application/json";
      headers["x-heluo-mail"] = "1";
    }
    let response;
    let text;
    try {
      response = await fetch(`${apiBase}${path}`, {
        ...init,
        method,
        headers,
        credentials: "same-origin"
      });
      text = await response.text();
    } catch {
      return { ok: false, status: 0, code: "TRANSPORT_UNAVAILABLE" };
    }
    let parsed = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = {};
      }
    }
    if (!response.ok) {
      const errObj = parsed.error;
      const code = typeof errObj?.code === "string" ? errObj.code : "TRANSPORT_UNAVAILABLE";
      const details = errObj?.details && typeof errObj.details === "object" ? errObj.details : void 0;
      if (code === "IAM_DENIED") {
        emit({ iamDenied: true, linkedContext: null, rightPaneTarget: null });
      } else if (code === "SESSION_EXPIRED" && snapshot.bootstrap) {
        emit({
          bootstrap: {
            ...snapshot.bootstrap,
            bound: false,
            auth: {
              ...snapshot.bootstrap.auth,
              state: "needs-login",
              reason: "session-expired"
            }
          }
        });
      } else if (code === "MAIL_NOT_BOUND" && snapshot.bootstrap) {
        const reason = typeof errObj?.details?.reason === "string" ? errObj.details.reason : null;
        if (reason === "account-mismatch" || reason === "email-unmapped" || reason === "config-missing" || reason === "transport-unavailable") {
          emit({
            bootstrap: {
              ...snapshot.bootstrap,
              bound: false,
              auth: {
                ...snapshot.bootstrap.auth,
                state: "unavailable",
                reason,
                lastVerifiedAt: null
              }
            }
          });
        } else if (reason === "initial" || reason === "session-expired" || reason === "cancelled" || reason === "timeout" || reason === "network") {
          emit({
            bootstrap: {
              ...snapshot.bootstrap,
              bound: false,
              auth: {
                ...snapshot.bootstrap.auth,
                state: "needs-login",
                reason
              }
            }
          });
        }
      }
      return { ok: false, status: response.status, code, ...details ? { details } : {} };
    }
    return { ok: true, status: response.status, data: parsed };
  }
  async function refreshBootstrap() {
    const res = await apiFetch("/bootstrap");
    if (!res.ok) {
      emit({ initialized: true });
      return null;
    }
    const nextPatch = { initialized: true, iamDenied: false, bootstrap: res.data };
    if (typeof res.data.priorityUnreadCount === "number") {
      nextPatch.priorityUnreadCount = Math.max(0, Math.trunc(res.data.priorityUnreadCount));
    }
    if (typeof res.data.outstandingCommitmentsCount === "number") {
      nextPatch.outstandingCommitmentsCount = Math.max(0, Math.trunc(res.data.outstandingCommitmentsCount));
    }
    if (res.data.relayBanner !== void 0) {
      nextPatch.relayBanner = res.data.relayBanner ?? null;
    }
    emit(nextPatch);
    return res.data;
  }
  async function postAuthAction(path, body = {}) {
    const res = await apiFetch(path, {
      method: "POST",
      body: JSON.stringify(body)
    });
    if (res.ok && snapshot.bootstrap) {
      emit({
        bootstrap: {
          ...snapshot.bootstrap,
          bound: res.data.auth.state === "connected",
          auth: res.data.auth
        }
      });
    } else {
      await refreshBootstrap();
    }
  }
  const startAuth = (revalidate = false) => postAuthAction(
    "/auth/start",
    revalidate ? { revalidate: true } : {}
  );
  const cancelAuth = () => postAuthAction("/auth/cancel");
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
      emit({ statusMessage: message, statusNonce: (snapshot.statusNonce ?? 0) + 1 });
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
          unreadCount: count
        }
      });
    },
    setActiveDraftCount(count) {
      if (!snapshot.bootstrap) return;
      const safeCount = Math.max(0, Math.trunc(Number.isFinite(count) ? count : 0));
      if (snapshot.bootstrap.activeDraftCount === safeCount) return;
      emit({
        bootstrap: {
          ...snapshot.bootstrap,
          activeDraftCount: safeCount
        }
      });
    },
    setSummaryCounts(counts) {
      const patch = {};
      if (typeof counts.priorityUnreadCount === "number" && Number.isFinite(counts.priorityUnreadCount)) {
        const nextPrio = Math.max(0, Math.trunc(counts.priorityUnreadCount));
        if (snapshot.priorityUnreadCount !== nextPrio) patch.priorityUnreadCount = nextPrio;
      }
      if (typeof counts.outstandingCommitmentsCount === "number" && Number.isFinite(counts.outstandingCommitmentsCount)) {
        const nextCommit = Math.max(0, Math.trunc(counts.outstandingCommitmentsCount));
        if (snapshot.outstandingCommitmentsCount !== nextCommit) patch.outstandingCommitmentsCount = nextCommit;
      }
      if (counts.relayBanner !== void 0) {
        const prevKey = snapshot.relayBanner ? `${snapshot.relayBanner.kind}:${snapshot.relayBanner.id}:${snapshot.relayBanner.state}` : "";
        const nextKey = counts.relayBanner ? `${counts.relayBanner.kind}:${counts.relayBanner.id}:${counts.relayBanner.state}` : "";
        if (prevKey !== nextKey) patch.relayBanner = counts.relayBanner ?? null;
      }
      if (Object.keys(patch).length > 0) emit(patch);
    },
    setQuickOverlayOpen(open) {
      const next = Boolean(open);
      if (Boolean(snapshot.quickOverlayOpen) === next) return;
      emit({ quickOverlayOpen: next });
    },
    requestNavigation(nav) {
      emit({ pendingNavigation: nav ?? null });
    },
    consumeNavigation() {
      const current = snapshot.pendingNavigation ?? null;
      if (current !== null) emit({ pendingNavigation: null });
      return current;
    },
    openMailPanel() {
      if (typeof hooks.openMailPanel === "function" && hooks.openMailPanel()) return true;
      emit({ statusMessage: "\u8BF7\u70B9\u51FB\u5DE6\u4FA7\u680F\u201C\u5C0F\u539F\u90AE\u4EF6\u201D\u5165\u53E3\u67E5\u770B" });
      return false;
    },
    openChatView() {
      if (typeof hooks.openChatView === "function" && hooks.openChatView()) return true;
      emit({ statusMessage: "\u8BF7\u70B9\u51FB\u5DE6\u4FA7\u680F\u4E3B\u5BF9\u8BDD\u5165\u53E3\u8FD4\u56DE" });
      return false;
    },
    openPeerPanel(panelId) {
      if (typeof hooks.openPeerPanel === "function" && hooks.openPeerPanel(panelId)) return true;
      emit({ statusMessage: "\u76EE\u6807\u5DE5\u4F5C\u53F0\u6682\u672A\u542F\u7528\u6216\u65E0\u6CD5\u8DF3\u8F6C" });
      return false;
    },
    openRightPane(target) {
      emit({ rightPaneTarget: target });
      if (typeof hooks.openRightPane === "function" && hooks.openRightPane(target)) {
        return true;
      }
      emit({
        pendingNavigation: target.mode === "reply" ? { view: "mail", composeReplyMessageId: target.messageId } : { view: "mail", messageId: target.messageId, ...target.folderId ? { folderId: target.folderId } : {} }
      });
      if (typeof hooks.openMailPanel === "function" && hooks.openMailPanel()) return false;
      emit({ statusMessage: "\u8BF7\u70B9\u51FB\u5DE6\u4FA7\u680F\u201C\u5C0F\u539F\u90AE\u4EF6\u201D\u5165\u53E3\u67E5\u770B" });
      return false;
    },
    setLinkedContext(ctx) {
      emit({ linkedContext: ctx ?? null });
    },
    clearLinkedContext() {
      if (snapshot.linkedContext !== null) emit({ linkedContext: null });
    },
    setGlobalToastMounted(mounted) {
      const next = Boolean(mounted);
      if (Boolean(snapshot.globalToastMounted) !== next) emit({ globalToastMounted: next });
    },
    async handoffToChatDraft(text) {
      if (typeof hooks.handoffToChatDraft === "function") {
        return hooks.handoffToChatDraft(text);
      }
      if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        try {
          await navigator.clipboard.writeText(text);
          return "clipboard";
        } catch {
          return "unavailable";
        }
      }
      return "unavailable";
    },
    apiFetch
  };
}
function settingsOpenerFor(ctx) {
  let service = null;
  try {
    service = typeof ctx.get === "function" ? ctx.get("settings") : null;
  } catch {
  }
  if (!service || typeof service !== "object") return null;
  const candidate = service;
  const fn = typeof candidate.openSection === "function" ? candidate.openSection : typeof candidate.selectSection === "function" ? candidate.selectSection : null;
  if (!fn) return null;
  return (sectionId) => {
    try {
      fn.call(service, sectionId);
    } catch {
    }
  };
}
function apply(ctx) {
  if (typeof ctx?.slots?.register !== "function" || typeof ctx?.slots?.inject !== "function") return;
  let layoutRef = null;
  let conversationRef = null;
  let sessionsRef = null;
  let sidebarRightRef = null;
  let sidebarRightTabsRef = null;
  let sidebarRightScopeSlots = null;
  const rightPaneDisposers = [];
  let sidebarRightTabRegistered = false;
  let bgSyncTimer = null;
  let toolRefreshTimer = null;
  let activeInputActions = null;
  let activeSessionIdFromCapsule = null;
  let lastCapsuleSessionId = null;
  let turnTailReady = false;
  let uiConversationReady = false;
  const syncChatTurnTailReady = () => {
    const nextReady = turnTailReady && uiConversationReady;
    if (Boolean(store.getSnapshot().chatTurnTailReady) !== nextReady) {
      notifyTurnTailRef?.(nextReady);
    }
  };
  let notifyTurnTailRef = null;
  const openPeerPanel = (panelId) => {
    const candidate = layoutRef ?? (typeof ctx.get === "function" ? (() => {
      try {
        return ctx.get("layout");
      } catch {
        return null;
      }
    })() : null);
    if (candidate && typeof candidate.selectPanel === "function") {
      try {
        candidate.selectPanel(panelId);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  };
  const openMailPanel = () => openPeerPanel(MAIN_PANEL_KEY);
  const openChatView = () => openPeerPanel(null);
  const tryWriteFace = (face, payload) => {
    if (!face) return false;
    if (typeof face.setDraft === "function") {
      const existingRaw = typeof face.getDraft === "function" ? face.getDraft() : typeof face.readDraft === "function" ? face.readDraft() : "";
      const existing = typeof existingRaw === "string" ? existingRaw : "";
      const nextText = existing.trim() !== "" ? `${existing.replace(/\s+$/u, "")}

${payload}` : payload;
      face.setDraft(nextText);
      if (typeof face.persistDraft === "function") face.persistDraft();
      if (typeof face.focus === "function") face.focus();
      return true;
    }
    if (typeof face.captureInsertion === "function" && typeof face.insertText === "function") {
      const span = face.captureInsertion();
      if (face.insertText(payload, span) === true) {
        if (typeof face.persistDraft === "function") face.persistDraft();
        if (typeof face.focus === "function") face.focus();
        return true;
      }
    }
    return false;
  };
  const handoffToChatDraft = async (text) => {
    const payload = String(text ?? "");
    if (!payload) return "unavailable";
    try {
      if (tryWriteFace(activeInputActions, payload)) {
        return "draft";
      }
      const inputSvc = conversationRef?.input;
      const liveHostSid = typeof sessionsRef?.getActiveSessionId === "function" ? sessionsRef.getActiveSessionId() : sessionsRef?.activeSessionId ?? null;
      const activeSid = activeSessionIdFromCapsule ?? sidebarRightRef?.mounted?.getSnapshot?.() ?? liveHostSid ?? lastCapsuleSessionId;
      if (inputSvc && activeSid) {
        const binding = typeof sessionsRef?.binding === "function" ? sessionsRef.binding(activeSid) : null;
        if (binding?.ctx && typeof inputSvc.for === "function") {
          const boundFace = inputSvc.for(binding.ctx);
          if (tryWriteFace(boundFace, payload)) {
            return "draft";
          }
        }
        if (binding && typeof inputSvc.requestDraftInitialization === "function") {
          const initResult = inputSvc.requestDraftInitialization(binding, {
            prompt: payload,
            whenDraftExists: "append"
          });
          if (initResult !== "blocked") {
            return "draft";
          }
        }
        if (typeof inputSvc.for === "function") {
          const target = inputSvc.for(activeSid);
          if (tryWriteFace(target, payload)) {
            return "draft";
          }
          if (target && typeof target.requestDraftInitialization === "function") {
            target.requestDraftInitialization({ prompt: payload, whenDraftExists: "append" });
            return "draft";
          }
        }
      }
      if (inputSvc && typeof inputSvc.setDraft === "function") {
        inputSvc.setDraft(payload);
        return "draft";
      }
    } catch {
    }
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try {
        await navigator.clipboard.writeText(payload);
        return "clipboard";
      } catch {
        return "unavailable";
      }
    }
    return "unavailable";
  };
  const openRightPaneHook = () => {
    if (!sidebarRightTabRegistered || !sidebarRightRef || typeof sidebarRightRef.openTab !== "function") {
      return false;
    }
    try {
      sidebarRightRef.openTab(MAIN_PANEL_KEY);
      return true;
    } catch {
      return false;
    }
  };
  const store = createMailStore(API_PREFIX, {
    openMailPanel,
    openChatView,
    openPeerPanel,
    openRightPane: openRightPaneHook,
    handoffToChatDraft
  });
  const chatReadyListeners = /* @__PURE__ */ new Set();
  let currentChatTurnTailReady = false;
  notifyTurnTailRef = (ready) => {
    currentChatTurnTailReady = ready;
    for (const fn of chatReadyListeners) fn();
  };
  const openSettings = settingsOpenerFor(ctx);
  const cleanupListeners = [
    store.subscribe(() => {
      if (store.getSnapshot().iamDenied) {
        activeInputActions = null;
        activeSessionIdFromCapsule = null;
        lastCapsuleSessionId = null;
      }
    })
  ];
  try {
    const disposeLocale = ctx.locale?.register?.(MAIL_LOCALE_NS, MAIL_LOCALE_DICT);
    if (typeof disposeLocale === "function") cleanupListeners.push(disposeLocale);
  } catch {
  }
  let mounted = false;
  let disposed = false;
  let checking = false;
  let retryTimer = null;
  let retryAttempt = 0;
  let styleDisposer = null;
  const slotDisposers = [];
  function clearBgSync() {
    if (bgSyncTimer !== null) clearTimeout(bgSyncTimer);
    bgSyncTimer = null;
  }
  function clearToolRefresh() {
    if (toolRefreshTimer !== null) clearTimeout(toolRefreshTimer);
    toolRefreshTimer = null;
  }
  function scheduleBgSync() {
    if (disposed || !mounted || bgSyncTimer !== null) return;
    const rawSec = Number(store.getSnapshot().bootstrap?.settings?.syncIntervalSec ?? 60);
    const delayMs = Math.min(3600, Math.max(120, Number.isFinite(rawSec) ? rawSec : 120)) * 1e3;
    bgSyncTimer = setTimeout(() => {
      bgSyncTimer = null;
      if (disposed || !mounted) return;
      const snap = store.getSnapshot();
      if (!(typeof document !== "undefined" && document.hidden) && !snap.offline && !snap.iamDenied) {
        void store.refreshBootstrap();
      }
      scheduleBgSync();
    }, delayMs);
  }
  function scheduleToolRefresh() {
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
  function mountRightPaneTab() {
    if (!mounted || disposed || sidebarRightTabRegistered) return;
    const tabsSvc = sidebarRightTabsRef;
    if (!tabsSvc || typeof tabsSvc.register !== "function") return;
    const scopeSlots = sidebarRightScopeSlots ?? ctx.slots;
    try {
      const disposeDef = tabsSvc.register({
        id: PLUGIN_ID,
        kind: MAIN_PANEL_KEY,
        multiple: false,
        priority: "extension",
        title: () => "\u5C0F\u539F\u90AE\u4EF6"
      });
      if (typeof disposeDef === "function") rightPaneDisposers.push(disposeDef);
      sidebarRightTabRegistered = true;
    } catch {
      return;
    }
    if (scopeSlots && typeof scopeSlots.inject === "function" && typeof scopeSlots.register === "function") {
      try {
        const disposePane = scopeSlots.inject("sidebar.right.pane.tab", () => scopeSlots.register({
          name: "sidebar.right.pane.tab",
          key: PLUGIN_ID,
          inject: (sessionId) => ({ sessionId })
        }, RightPaneEntry));
        if (typeof disposePane === "function") rightPaneDisposers.push(disposePane);
      } catch {
      }
      try {
        const disposeTitle = scopeSlots.inject("sidebar.right.pane.tab.title", () => scopeSlots.register({
          name: "sidebar.right.pane.tab.title",
          key: PLUGIN_ID
        }, RightPaneTitle));
        if (typeof disposeTitle === "function") rightPaneDisposers.push(disposeTitle);
      } catch {
      }
    }
  }
  function unmountRightPaneTab() {
    sidebarRightTabRegistered = false;
    for (const dispose of rightPaneDisposers.splice(0).reverse()) {
      try {
        dispose();
      } catch {
      }
    }
  }
  if (typeof ctx.inject === "function") {
    try {
      const disposeLayout = ctx.inject(["layout"], (scope) => {
        layoutRef = scope?.layout ?? null;
        return () => {
          if (layoutRef === (scope?.layout ?? null)) layoutRef = null;
        };
      });
      if (typeof disposeLayout === "function") cleanupListeners.push(disposeLayout);
    } catch {
    }
    try {
      const disposeSidebarRightTabs = ctx.inject(["sidebarRight", "sidebarRightTabs"], (scope) => {
        const s = scope;
        const rightSvc = s?.sidebarRight ?? null;
        const tabsSvc = s?.sidebarRightTabs ?? null;
        const scopeSlots = s?.slots ?? null;
        if (rightSvc) sidebarRightRef = rightSvc;
        sidebarRightTabsRef = tabsSvc;
        sidebarRightScopeSlots = scopeSlots;
        if (mounted) mountRightPaneTab();
        return () => {
          unmountRightPaneTab();
          if (sidebarRightTabsRef === tabsSvc) sidebarRightTabsRef = null;
          if (sidebarRightScopeSlots === scopeSlots) sidebarRightScopeSlots = null;
          if (sidebarRightRef === rightSvc) sidebarRightRef = null;
        };
      });
      if (typeof disposeSidebarRightTabs === "function") cleanupListeners.push(disposeSidebarRightTabs);
    } catch {
    }
    try {
      const disposeSidebarRight = ctx.inject(["sidebarRight"], (scope) => {
        const s = scope;
        if (!sidebarRightRef) sidebarRightRef = s?.sidebarRight ?? null;
        const owned = s?.sidebarRight ?? null;
        return () => {
          if (sidebarRightRef === owned) sidebarRightRef = null;
        };
      });
      if (typeof disposeSidebarRight === "function") cleanupListeners.push(disposeSidebarRight);
    } catch {
    }
    try {
      const disposeConv = ctx.inject(["conversation", "sessions"], (scope) => {
        const s = scope;
        conversationRef = s?.conversation ?? null;
        sessionsRef = s?.sessions ?? null;
        return () => {
          if (conversationRef === (s?.conversation ?? null)) conversationRef = null;
          if (sessionsRef === (s?.sessions ?? null)) sessionsRef = null;
        };
      });
      if (typeof disposeConv === "function") cleanupListeners.push(disposeConv);
    } catch {
    }
    try {
      const disposeUiConv = ctx.inject(["uiConversation"], (scope) => {
        const events = scope?.uiConversation?.events;
        if (!events || typeof events.register !== "function") return void 0;
        const disposeNode = events.register(runtimeAuthTurnDefinition);
        uiConversationReady = true;
        syncChatTurnTailReady();
        return () => {
          uiConversationReady = false;
          syncChatTurnTailReady();
          if (typeof disposeNode === "function") disposeNode();
        };
      });
      if (typeof disposeUiConv === "function") cleanupListeners.push(disposeUiConv);
    } catch {
    }
  }
  function MailIcon({ size = 16 }) {
    return React31.createElement(
      "svg",
      {
        xmlns: "http://www.w3.org/2000/svg",
        width: size,
        height: size,
        viewBox: "0 0 16 16",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.5,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true
      },
      React31.createElement("rect", { key: "body", x: 2, y: 3.25, width: 12, height: 9.5, rx: 1.5 }),
      React31.createElement("path", { key: "flap", d: "M2.5 4.25 8 8.5l5.5-4.25" })
    );
  }
  function SidebarTrailingBadge() {
    const [snap, setSnap] = React31.useState(() => store.getSnapshot());
    React31.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), []);
    const auth = snap.bootstrap?.auth;
    if (auth?.state === "needs-login" && auth.reason === "session-expired") {
      return React31.createElement(
        "span",
        { className: "fmail-sidebar-badge", "data-tone": "warn" },
        "\u9700\u9A8C\u8BC1"
      );
    }
    const unread = snap.bootstrap?.unreadCount;
    if (auth?.state === "connected" && typeof unread === "number" && unread > 0) {
      return React31.createElement(
        "span",
        {
          className: "fmail-sidebar-badge",
          "data-tone": "unread",
          "aria-label": `${unread} \u5C01\u672A\u8BFB`
        },
        unread > 99 ? "99+" : String(unread)
      );
    }
    return null;
  }
  function MailMain(props) {
    const activePanelId = typeof props?.usePanelInfo === "function" ? props.usePanelInfo((info) => info.activePanelId) : null;
    const active = typeof props?.usePanelInfo === "function" ? activePanelId === MAIN_PANEL_KEY : true;
    return React31.createElement(
      PluginErrorBoundary,
      { title: "\u5C0F\u539F\u90AE\u4EF6\u754C\u9762\u52A0\u8F7D\u5F02\u5E38\uFF0C\u8BF7\u91CD\u8BD5" },
      React31.createElement(App, {
        store,
        panelActive: active,
        onOpenSettings: openSettings ? () => openSettings(MAIN_PANEL_KEY) : void 0
      })
    );
  }
  function SettingsSection() {
    return React31.createElement(
      PluginErrorBoundary,
      { title: "\u5C0F\u539F\u90AE\u4EF6\u8BBE\u7F6E\u52A0\u8F7D\u5F02\u5E38\uFF0C\u8BF7\u91CD\u8BD5" },
      React31.createElement(Settings, { store })
    );
  }
  function CapsuleEntry(props) {
    const inputActions = props?.inputActions ?? null;
    const sessionId = typeof props?.sessionId === "string" && props.sessionId ? props.sessionId : null;
    React31.useEffect(() => {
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
    return React31.createElement(
      PluginErrorBoundary,
      { title: "\u5C0F\u539F\u90AE\u4EF6" },
      React31.createElement(ComposerCapsule, { store })
    );
  }
  function QuickOverlayEntry() {
    return React31.createElement(
      PluginErrorBoundary,
      { title: "\u5C0F\u539F\u90AE\u4EF6\u901F\u89C8\u52A0\u8F7D\u5F02\u5E38" },
      React31.createElement(QuickOverlay, { store }),
      React31.createElement(GlobalToast, { store })
    );
  }
  function ComposerDockEntry() {
    return React31.createElement(
      PluginErrorBoundary,
      { title: "\u5C0F\u539F\u90AE\u4EF6\u4E0A\u4E0B\u6587\u63D0\u793A\u5F02\u5E38" },
      React31.createElement(MailComposerDock, { store })
    );
  }
  function RightPaneEntry(props) {
    return React31.createElement(
      PluginErrorBoundary,
      { title: "\u5C0F\u539F\u90AE\u4EF6\u4FA7\u680F\u52A0\u8F7D\u5F02\u5E38\uFF0C\u8BF7\u91CD\u8BD5" },
      React31.createElement(MailRightPane, { store, sessionId: props?.sessionId ?? null })
    );
  }
  function RightPaneTitle() {
    return React31.createElement("span", null, "\u5C0F\u539F\u90AE\u4EF6");
  }
  function AuthTurnTailEntry(props) {
    return React31.createElement(
      PluginErrorBoundary,
      { title: "\u5C0F\u539F\u90AE\u4EF6\u767B\u5F55\u5F15\u5BFC\u52A0\u8F7D\u5F02\u5E38" },
      React31.createElement(MailAuthTurnCard, { store, turn: props?.turn })
    );
  }
  function ToolViewEntry(props) {
    const [tailReady, setTailReady] = React31.useState(currentChatTurnTailReady);
    React31.useEffect(() => {
      const listener = () => setTailReady(currentChatTurnTailReady);
      chatReadyListeners.add(listener);
      listener();
      return () => {
        chatReadyListeners.delete(listener);
      };
    }, []);
    return React31.createElement(
      PluginErrorBoundary,
      { title: "\u5C0F\u539F\u90AE\u4EF6\u5361\u7247\u52A0\u8F7D\u5F02\u5E38" },
      React31.createElement(MailToolViewCard, {
        store,
        block: props?.block,
        phase: props?.phase,
        showLoginButton: !tailReady
      })
    );
  }
  function injectSlot(name, setup, optional = false) {
    try {
      const dispose = ctx.slots.inject(name, setup);
      if (typeof dispose === "function") slotDisposers.push(dispose);
    } catch (error) {
      if (!optional) throw error;
    }
  }
  function mountSlots() {
    if (mounted || disposed) return;
    mounted = true;
    if (!styleDisposer) styleDisposer = injectMailStyles();
    injectSlot("sidebar.panellist", () => ctx.slots.register({
      name: "sidebar.panellist",
      id: MAIN_PANEL_KEY,
      order: SIDEBAR_ENTRY_ORDER,
      label: "\u5C0F\u539F\u90AE\u4EF6"
    }, MailIcon));
    injectSlot("main", () => ctx.slots.register({
      name: "main",
      key: MAIN_PANEL_KEY
    }, MailMain));
    injectSlot("settings.section", () => ctx.slots.register({
      name: "settings.section",
      id: MAIN_PANEL_KEY,
      order: SETTINGS_SECTION_ORDER,
      label: "\u5C0F\u539F\u90AE\u4EF6"
    }, SettingsSection));
    injectSlot("settings.section.icon", () => ctx.slots.register({
      name: "settings.section.icon",
      id: MAIN_PANEL_KEY
    }, MailIcon), true);
    injectSlot("sidebar.panellist.trailing", () => ctx.slots.register({
      name: "sidebar.panellist.trailing",
      id: MAIN_PANEL_KEY
    }, SidebarTrailingBadge), true);
    injectSlot("conversation.input.left", () => ctx.slots.register({
      name: "conversation.input.left",
      id: MAIN_PANEL_KEY,
      order: COMPOSER_CAPSULE_ORDER,
      label: "\u5C0F\u539F\u90AE\u4EF6"
    }, CapsuleEntry), true);
    injectSlot("conversation.composer.dock", () => ctx.slots.register({
      name: "conversation.composer.dock",
      id: MAIL_DOCK_ID,
      order: COMPOSER_DOCK_ORDER
    }, ComposerDockEntry), true);
    injectSlot("shell.overlay", () => ctx.slots.register({
      name: "shell.overlay",
      id: MAIN_PANEL_KEY,
      order: QUICK_OVERLAY_ORDER
    }, QuickOverlayEntry), true);
    injectSlot("conversation.chat.turnTail", () => {
      const dispose = ctx.slots.register({
        name: "conversation.chat.turnTail",
        id: MAIL_AUTH_TURN_KEY,
        order: MAIL_AUTH_TURN_TAIL_ORDER
      }, AuthTurnTailEntry);
      turnTailReady = true;
      syncChatTurnTailReady();
      return () => {
        turnTailReady = false;
        syncChatTurnTailReady();
        if (typeof dispose === "function") dispose();
      };
    }, true);
    for (const toolName of MAIL_TOOL_NAMES) {
      injectSlot("tool.call.toolview", () => ctx.slots.register({
        name: "tool.call.toolview",
        key: toolName
      }, ToolViewEntry), true);
    }
    mountRightPaneTab();
    void store.refreshBootstrap();
    scheduleBgSync();
  }
  function unmountSlots() {
    if (!mounted) return;
    mounted = false;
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
      }
    }
  }
  function clearRetry() {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  }
  function scheduleRetry() {
    if (disposed || retryTimer !== null) return;
    const delay = REACHABILITY_RETRY_DELAYS_MS[Math.min(retryAttempt, REACHABILITY_RETRY_DELAYS_MS.length - 1)];
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (disposed) return;
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshAvailability(true);
    }, delay);
  }
  async function refreshAvailability(force = false) {
    if (disposed || checking) return;
    checking = true;
    let reachable = false;
    try {
      const res = await store.apiFetch(
        force ? "/availability?refresh=1" : "/availability"
      );
      if (disposed) return;
      reachable = res.ok && res.data.visible === true && res.data.reachable === true;
      store.setOffline(!reachable);
      if (reachable) {
        retryAttempt = 0;
        clearRetry();
        mountSlots();
      }
    } finally {
      checking = false;
      if (!disposed && !reachable) scheduleRetry();
    }
  }
  void refreshAvailability(false);
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    const onOnline = () => {
      clearRetry();
      void refreshAvailability(true);
    };
    const onOffline = () => {
      store.setOffline(true);
      scheduleRetry();
    };
    const onFocus = () => {
      if (mounted && !store.getSnapshot().offline) void store.refreshBootstrap();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("focus", onFocus);
    cleanupListeners.push(() => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("focus", onFocus);
    });
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    const onVisibility = () => {
      if (!document.hidden) {
        void refreshAvailability(!mounted || store.getSnapshot().offline);
        if (mounted && !store.getSnapshot().offline) void store.refreshBootstrap();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    cleanupListeners.push(() => {
      document.removeEventListener("visibilitychange", onVisibility);
    });
  }
  const teardown = () => {
    disposed = true;
    activeInputActions = null;
    activeSessionIdFromCapsule = null;
    lastCapsuleSessionId = null;
    unmountRightPaneTab();
    clearRetry();
    clearBgSync();
    clearToolRefresh();
    store.clearLinkedContext?.();
    for (const cleanup of cleanupListeners.splice(0)) {
      try {
        cleanup();
      } catch {
      }
    }
    unmountSlots();
    if (styleDisposer) {
      try {
        styleDisposer();
      } catch {
      }
      styleDisposer = null;
    }
  };
  if (typeof ctx.effect === "function") {
    ctx.effect(() => teardown);
  } else if (typeof ctx.on === "function") {
    ctx.on("dispose", teardown);
  }
}
return module.exports;
} });
