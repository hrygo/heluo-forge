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
  MAIN_PANEL_KEY: () => MAIN_PANEL_KEY,
  PLUGIN_ID: () => PLUGIN_ID,
  SETTINGS_SECTION_ORDER: () => SETTINGS_SECTION_ORDER,
  Settings: () => Settings,
  apply: () => apply,
  createMailStore: () => createMailStore,
  injectMailStyles: () => injectMailStyles
});
module.exports = __toCommonJS(client_exports);
var React6 = __toESM(require("react"), 1);

// src/ui/App.tsx
var React4 = __toESM(require("react"), 1);

// src/ui/Compose.tsx
var React2 = __toESM(require("react"), 1);

// src/ui/RecipientPicker.tsx
var React = __toESM(require("react"), 1);

// src/client-jsx-runtime.ts
var import_react = require("react");
function jsx(type, props, key) {
  return (0, import_react.createElement)(type, key === void 0 ? props : { ...props, key });
}
var jsxs = jsx;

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
function RecipientPicker({
  label,
  values,
  contextEmails,
  onChange,
  store,
  inputId
}) {
  const [query, setQuery] = React.useState("");
  const [open, setOpen] = React.useState(false);
  const [composing, setComposing] = React.useState(false);
  const [candidates, setCandidates] = React.useState([]);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const requestSeqRef = React.useRef(0);
  const blurTimerRef = React.useRef(null);
  React.useEffect(() => () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
  }, []);
  const loadSuggestions = React.useCallback(async (q) => {
    const seq = ++requestSeqRef.current;
    const params = new URLSearchParams();
    if (q.trim()) params.set("query", q.trim());
    params.set("limit", "20");
    if (contextEmails.length > 0) params.set("context", contextEmails.slice(0, 20).join(","));
    const res = await store.apiFetch(`/contacts/suggest?${params.toString()}`);
    if (seq !== requestSeqRef.current) return;
    if (res.ok) {
      setCandidates(res.data.candidates.filter((c) => !values.includes(c.email)));
      setActiveIndex(0);
    }
  }, [contextEmails, store, values]);
  React.useEffect(() => {
    if (!open || composing) return;
    const timer = window.setTimeout(() => {
      void loadSuggestions(query);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [composing, loadSuggestions, open, query]);
  function addAddress(raw) {
    const email = raw.trim().toLowerCase();
    if (!email || !email.includes("@")) return;
    if (!values.includes(email)) onChange([...values, email]);
    setQuery("");
    setOpen(false);
  }
  function removeAddress(email) {
    onChange(values.filter((item) => item !== email));
  }
  function handleKeyDown(event) {
    if (composing || event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" && candidates.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev + 1) % candidates.length);
    } else if (event.key === "ArrowUp" && candidates.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev - 1 + candidates.length) % candidates.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (open && candidates[activeIndex]) {
        addAddress(candidates[activeIndex].email);
      } else if (query.trim()) {
        addAddress(query);
      }
    } else if (event.key === "Escape") {
      setOpen(false);
    } else if (event.key === "Backspace" && query === "" && values.length > 0) {
      removeAddress(values[values.length - 1]);
    }
  }
  return /* @__PURE__ */ jsxs("div", { className: "fmail-field-row", children: [
    /* @__PURE__ */ jsx("label", { className: "fmail-field-label", htmlFor: inputId, children: label }),
    /* @__PURE__ */ jsxs("div", { className: "fmail-picker", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-chip-list", children: [
        values.map((email) => /* @__PURE__ */ jsxs("span", { className: "fmail-chip", children: [
          /* @__PURE__ */ jsx("span", { children: email }),
          /* @__PURE__ */ jsx(
            "button",
            {
              type: "button",
              "aria-label": `\u79FB\u9664 ${email}`,
              onClick: () => removeAddress(email),
              style: { border: "none", background: "transparent", cursor: "pointer", color: "inherit" },
              children: "\xD7"
            }
          )
        ] }, email)),
        /* @__PURE__ */ jsx(
          "input",
          {
            id: inputId,
            type: "text",
            className: "fmail-chip-input",
            value: query,
            placeholder: "\u8F93\u5165\u59D3\u540D\u3001\u62FC\u97F3\u6216\u90AE\u7BB1",
            autoComplete: "off",
            "aria-autocomplete": "list",
            "aria-expanded": open && candidates.length > 0,
            onFocus: () => setOpen(true),
            onBlur: () => {
              if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
              blurTimerRef.current = window.setTimeout(() => {
                blurTimerRef.current = null;
                setOpen(false);
              }, 150);
            },
            onChange: (event) => {
              setQuery(event.target.value);
              setOpen(true);
            },
            onCompositionStart: () => setComposing(true),
            onCompositionEnd: (event) => {
              setComposing(false);
              setQuery(event.currentTarget.value);
            },
            onKeyDown: handleKeyDown
          }
        )
      ] }),
      open && candidates.length > 0 ? /* @__PURE__ */ jsx("div", { className: "fmail-suggest-menu", role: "listbox", "aria-label": `${label}\u5019\u9009`, children: candidates.map((cand, index) => /* @__PURE__ */ jsxs(
        "button",
        {
          type: "button",
          role: "option",
          "aria-selected": index === activeIndex,
          "data-active": index === activeIndex ? "true" : "false",
          className: "fmail-suggest-item",
          onMouseDown: (event) => {
            event.preventDefault();
            addAddress(cand.email);
          },
          children: [
            /* @__PURE__ */ jsxs("div", { className: "fmail-list-row-head", children: [
              /* @__PURE__ */ jsx("strong", { children: cand.name ? renderHighlighted(cand.name, cand.highlightRanges.name) : cand.email }),
              /* @__PURE__ */ jsx("span", { children: cand.badges.map((b) => BADGE_LABEL[b]).filter(Boolean).join(" \xB7 ") })
            ] }),
            /* @__PURE__ */ jsxs("div", { className: "fmail-list-row-head", children: [
              /* @__PURE__ */ jsx("span", { children: renderHighlighted(cand.email, cand.highlightRanges.email) }),
              /* @__PURE__ */ jsx("span", { children: cand.ambiguousName && cand.disambiguationLabel ? cand.disambiguationLabel : ORG_LABEL[cand.orgRelation] || cand.dept })
            ] })
          ]
        },
        cand.email
      )) }) : null
    ] })
  ] });
}

// src/ui/Compose.tsx
function Compose({ draft: initialDraft, store, sessionExpired = false, onClose, onJobCreated }) {
  const [draftId] = React2.useState(initialDraft.draftId);
  const [revision, setRevision] = React2.useState(initialDraft.revision);
  const [to, setTo] = React2.useState(initialDraft.to);
  const [cc, setCc] = React2.useState(initialDraft.cc);
  const [bcc, setBcc] = React2.useState(initialDraft.bcc);
  const [subject, setSubject] = React2.useState(initialDraft.subject);
  const [text, setText] = React2.useState(initialDraft.text);
  const [saving, setSaving] = React2.useState(false);
  const [submitting, setSubmitting] = React2.useState(false);
  const [notice, setNotice] = React2.useState("");
  const [confirmation, setConfirmation] = React2.useState(null);
  const saveDraft = React2.useCallback(async () => {
    setSaving(true);
    try {
      const res = await store.apiFetch(`/drafts/${encodeURIComponent(draftId)}`, {
        method: "PATCH",
        body: JSON.stringify({
          expectedRevision: revision,
          patch: { to, cc, bcc, subject, text }
        })
      });
      if (res.ok) {
        setRevision(res.data.revision);
        setNotice("\u5DF2\u4FDD\u5B58\u8349\u7A3F");
        return { ok: true, revision: res.data.revision, digest: res.data.draftDigest };
      }
      setNotice("\u4FDD\u5B58\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u68C0\u67E5\u6536\u4EF6\u4EBA\u5730\u5740\u6216\u5237\u65B0\u91CD\u8BD5");
      return { ok: false };
    } finally {
      setSaving(false);
    }
  }, [bcc, cc, draftId, revision, store, subject, text, to]);
  async function handleSend() {
    if (submitting || saving || sessionExpired) return;
    if (to.length === 0 && cc.length === 0 && bcc.length === 0) {
      setNotice("\u8BF7\u81F3\u5C11\u586B\u5199\u4E00\u4E2A\u6536\u4EF6\u4EBA");
      return;
    }
    setSubmitting(true);
    setNotice("");
    try {
      const saved = await saveDraft();
      if (!saved.ok) return;
      const idempotencyKey = `idk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const res = await store.apiFetch(`/drafts/${encodeURIComponent(draftId)}/send`, {
        method: "POST",
        body: JSON.stringify({
          expectedRevision: saved.revision,
          expectedDigest: saved.digest,
          idempotencyKey
        })
      });
      if (!res.ok) {
        if (res.code === "DLP_BLOCKED") setNotice("\u5185\u5BB9\u547D\u4E2D\u963B\u65AD\u89C4\u5219\uFF0C\u65E0\u6CD5\u53D1\u9001\u3002");
        else if (res.code === "SAFETY_UNAVAILABLE") setNotice("\u5B89\u5168\u68C0\u67E5\u6682\u4E0D\u53EF\u7528\uFF0C\u5DF2\u963B\u65AD\u53D1\u9001\u3002");
        else setNotice("\u5F53\u524D\u65E0\u6CD5\u53D1\u8D77\u53D1\u9001\uFF0C\u8BF7\u68C0\u67E5\u5185\u5BB9\u540E\u91CD\u8BD5\u3002");
        return;
      }
      if (res.data.kind === "confirmation") {
        setConfirmation({
          confirmationId: res.data.confirmationId,
          challenges: res.data.challenges,
          digest: saved.digest
        });
      } else {
        onJobCreated({
          id: res.data.sendJobId,
          state: res.data.state,
          cancelBefore: res.data.cancelBefore,
          draftId,
          revision: saved.revision,
          errorCode: null
        });
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  }
  async function handleConfirmSend() {
    if (!confirmation || submitting) return;
    setSubmitting(true);
    try {
      const idempotencyKey = `cnf_idk_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const res = await store.apiFetch(
        `/confirmations/${encodeURIComponent(confirmation.confirmationId)}/confirm`,
        {
          method: "POST",
          body: JSON.stringify({ expectedDigest: confirmation.digest, idempotencyKey })
        }
      );
      if (res.ok) {
        setConfirmation(null);
        onJobCreated({
          id: res.data.sendJobId,
          state: res.data.state,
          cancelBefore: res.data.cancelBefore,
          draftId,
          revision,
          errorCode: null
        });
        onClose();
      } else {
        setConfirmation(null);
        setNotice("\u53D1\u9001\u786E\u8BA4\u5DF2\u5931\u6548\uFF0C\u8BF7\u91CD\u65B0\u53D1\u8D77\u3002");
      }
    } finally {
      setSubmitting(false);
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
        setNotice("\u53D6\u6D88\u786E\u8BA4\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
        return;
      }
      setConfirmation(null);
    } finally {
      setSubmitting(false);
    }
  }
  async function handleDiscardDraft() {
    if (submitting || saving) return;
    setSubmitting(true);
    try {
      const res = await store.apiFetch(`/drafts/${encodeURIComponent(draftId)}/cancel`, {
        method: "POST",
        body: JSON.stringify({ expectedRevision: revision })
      });
      if (!res.ok) {
        setNotice("\u820D\u5F03\u8349\u7A3F\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002");
        return;
      }
      onClose();
    } finally {
      setSubmitting(false);
    }
  }
  const contextEmails = [...to, ...cc];
  return /* @__PURE__ */ jsxs("section", { className: "fmail-compose-panel", "aria-label": "\u5199\u90AE\u4EF6", children: [
    /* @__PURE__ */ jsxs("div", { className: "fmail-compose-head", children: [
      /* @__PURE__ */ jsx("h2", { className: "fmail-title", children: initialDraft.kind === "forward" ? "\u8F6C\u53D1\u90AE\u4EF6" : initialDraft.kind === "new" ? "\u5199\u90AE\u4EF6" : "\u56DE\u590D\u90AE\u4EF6" }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-right", children: [
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: saving || submitting || sessionExpired, onClick: () => void saveDraft(), children: "\u4FDD\u5B58\u8349\u7A3F" }),
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: onClose, children: "\u6536\u8D77" })
      ] })
    ] }),
    /* @__PURE__ */ jsxs("div", { className: "fmail-compose-fields", children: [
      /* @__PURE__ */ jsx(RecipientPicker, { label: "\u6536\u4EF6\u4EBA", inputId: "fmail-to", values: to, contextEmails, onChange: setTo, store }),
      /* @__PURE__ */ jsx(RecipientPicker, { label: "\u6284\u9001", inputId: "fmail-cc", values: cc, contextEmails, onChange: setCc, store }),
      /* @__PURE__ */ jsx(RecipientPicker, { label: "\u5BC6\u9001", inputId: "fmail-bcc", values: bcc, contextEmails, onChange: setBcc, store }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-field-row", children: [
        /* @__PURE__ */ jsx("label", { className: "fmail-field-label", htmlFor: "fmail-subject", children: "\u4E3B\u9898" }),
        /* @__PURE__ */ jsx(
          "input",
          {
            id: "fmail-subject",
            type: "text",
            className: "fmail-input",
            value: subject,
            onChange: (event) => setSubject(event.target.value),
            placeholder: "\u586B\u5199\u90AE\u4EF6\u4E3B\u9898"
          }
        )
      ] })
    ] }),
    /* @__PURE__ */ jsx(
      "textarea",
      {
        className: "fmail-compose-textarea",
        "aria-label": "\u90AE\u4EF6\u6B63\u6587",
        value: text,
        onChange: (event) => setText(event.target.value),
        placeholder: "\u8F93\u5165\u7EAF\u6587\u672C\u6B63\u6587\u2026"
      }
    ),
    /* @__PURE__ */ jsxs("div", { className: "fmail-compose-foot", children: [
      /* @__PURE__ */ jsx("span", { role: "status", "aria-live": "polite", style: { fontSize: "12px" }, children: notice || `\u4FEE\u8BA2 ${revision}` }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-right", children: [
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: saving || submitting || sessionExpired, onClick: () => void handleDiscardDraft(), children: "\u820D\u5F03\u8349\u7A3F" }),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn",
            "data-variant": "primary",
            disabled: submitting || sessionExpired,
            onClick: () => void handleSend(),
            children: "\u53D1\u9001"
          }
        )
      ] })
    ] }),
    confirmation ? /* @__PURE__ */ jsx("div", { className: "fmail-modal-backdrop", role: "dialog", "aria-modal": "true", "aria-label": "\u53D1\u9001\u524D\u786E\u8BA4", children: /* @__PURE__ */ jsxs("div", { className: "fmail-modal", children: [
      /* @__PURE__ */ jsx("h3", { className: "fmail-title", children: "\u53D1\u9001\u524D\u8BF7\u786E\u8BA4" }),
      confirmation.challenges.map((ch, idx) => /* @__PURE__ */ jsx("div", { className: "fmail-banner", style: { flexDirection: "column", alignItems: "flex-start" }, children: ch.kind === "protected_recipients" ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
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
          (ch.ruleIds ?? []).join("\u3001")
        ] }),
        (ch.redactedExcerpts ?? []).length > 0 ? /* @__PURE__ */ jsxs("span", { children: [
          "\u8131\u654F\u6458\u5F55\uFF1A",
          (ch.redactedExcerpts ?? []).join("\uFF1B")
        ] }) : null
      ] }) }, `${ch.kind}-${idx}`)),
      /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-right", style: { justifyContent: "flex-end" }, children: [
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: submitting, onClick: () => void handleCancelConfirmation(), children: "\u53D6\u6D88\u53D1\u9001" }),
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", "data-variant": "primary", disabled: submitting, onClick: () => void handleConfirmSend(), children: "\u786E\u8BA4\u53D1\u9001" })
      ] })
    ] }) }) : null
  ] });
}

// src/ui/MailList.tsx
function formatShortTime(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function MailList({ items, selectedId, onSelect, loading }) {
  if (loading && items.length === 0) {
    return /* @__PURE__ */ jsx("div", { className: "fmail-list-scroll", "aria-busy": "true", children: /* @__PURE__ */ jsx("div", { className: "fmail-empty", children: /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line" }) }) });
  }
  if (items.length === 0) {
    return /* @__PURE__ */ jsx("div", { className: "fmail-list-scroll", children: /* @__PURE__ */ jsx("div", { className: "fmail-empty", children: "\u5F53\u524D\u6587\u4EF6\u5939\u6682\u65E0\u90AE\u4EF6" }) });
  }
  return /* @__PURE__ */ jsx("div", { className: "fmail-list-scroll", role: "listbox", "aria-label": "\u90AE\u4EF6\u5217\u8868", children: items.map((item) => {
    const selected = item.id === selectedId;
    const sender = item.from.name || item.from.email || "\u672A\u77E5\u53D1\u4EF6\u4EBA";
    return /* @__PURE__ */ jsxs(
      "button",
      {
        type: "button",
        className: "fmail-list-row",
        role: "option",
        "aria-selected": selected,
        "data-selected": selected ? "true" : "false",
        "data-unread": item.isRead ? "false" : "true",
        "data-mail-row-id": item.id,
        onClick: () => onSelect(item.id),
        children: [
          /* @__PURE__ */ jsxs("div", { className: "fmail-list-row-head", children: [
            /* @__PURE__ */ jsx("span", { children: sender }),
            /* @__PURE__ */ jsx("span", { children: formatShortTime(item.receivedAt) })
          ] }),
          /* @__PURE__ */ jsx("div", { className: "fmail-list-subject", children: item.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09" }),
          /* @__PURE__ */ jsxs("div", { className: "fmail-list-row-head", children: [
            /* @__PURE__ */ jsx("span", { className: "fmail-list-snippet", children: item.snippet || " " }),
            item.spamState === "spam" ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: "\u5783\u573E\u90AE\u4EF6" }) : null,
            item.spamState === "unknown" ? /* @__PURE__ */ jsx("span", { className: "fmail-badge", children: "\u672A\u5224\u7EA7" }) : null
          ] })
        ]
      },
      item.id
    );
  }) });
}

// src/ui/Reader.tsx
function Reader({ message, loading, onBack, onReply }) {
  if (loading && !message) {
    return /* @__PURE__ */ jsx("div", { className: "fmail-reader-body", children: /* @__PURE__ */ jsx("div", { className: "fmail-empty", children: "\u6B63\u5728\u52A0\u8F7D\u90AE\u4EF6\u6B63\u6587\u2026" }) });
  }
  if (!message) {
    return /* @__PURE__ */ jsx("div", { className: "fmail-reader-body", children: /* @__PURE__ */ jsx("div", { className: "fmail-empty", children: "\u9009\u62E9\u4E00\u5C01\u90AE\u4EF6\u67E5\u770B\u5185\u5BB9" }) });
  }
  const isSpam = message.spamState === "spam";
  const isUnknown = message.spamState === "unknown";
  const receivedLabel = Number.isNaN(Date.parse(message.receivedAt)) ? "" : new Date(message.receivedAt).toLocaleString("zh-CN");
  return /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
    /* @__PURE__ */ jsxs("div", { className: "fmail-reader-head", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-reader-actions", children: [
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn fmail-back-btn", onClick: onBack, children: "\u8FD4\u56DE\u5217\u8868" }),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn",
            disabled: isSpam,
            onClick: () => onReply("reply", message),
            children: "\u56DE\u590D"
          }
        ),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn",
            disabled: isSpam,
            onClick: () => onReply("reply_all", message),
            children: "\u5168\u90E8\u56DE\u590D"
          }
        ),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn",
            disabled: isSpam,
            onClick: () => onReply("forward", message),
            children: "\u8F6C\u53D1"
          }
        )
      ] }),
      /* @__PURE__ */ jsx("h2", { className: "fmail-title", children: message.subject || "\uFF08\u65E0\u4E3B\u9898\uFF09" }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-list-row-head", children: [
        /* @__PURE__ */ jsxs("span", { children: [
          "\u53D1\u4EF6\u4EBA\uFF1A",
          message.from.name ? `${message.from.name} <${message.from.email}>` : message.from.email
        ] }),
        /* @__PURE__ */ jsx("span", { children: receivedLabel })
      ] }),
      isSpam ? /* @__PURE__ */ jsx("div", { className: "fmail-danger-note", children: "\u6B64\u90AE\u4EF6\u4F4D\u4E8E\u5783\u573E\u90AE\u4EF6\u5939\uFF0C\u5DF2\u7981\u7528\u56DE\u590D\u4E0E\u8F6C\u53D1\u3002" }) : null,
      isUnknown ? /* @__PURE__ */ jsx("div", { className: "fmail-banner", children: "\u6B64\u90AE\u4EF6\u5C1A\u672A\u5B8C\u6210\u5783\u573E\u90AE\u4EF6\u5224\u7EA7\uFF0C\u8BF7\u8C28\u614E\u786E\u8BA4\u53D1\u4EF6\u4EBA\u540E\u518D\u56DE\u590D\u6216\u8F6C\u53D1\u3002" }) : null
    ] }),
    /* @__PURE__ */ jsx("div", { className: "fmail-reader-body", children: message.bodyView.kind === "html" ? /* @__PURE__ */ jsx(
      "iframe",
      {
        className: "fmail-reader-iframe",
        title: message.subject || "\u90AE\u4EF6\u6B63\u6587",
        sandbox: "",
        srcDoc: message.bodyView.sanitizedHtml,
        referrerPolicy: "no-referrer"
      }
    ) : /* @__PURE__ */ jsx("pre", { className: "fmail-reader-text", children: message.bodyView.text }) })
  ] });
}

// src/ui/SendJobStatus.tsx
var React3 = __toESM(require("react"), 1);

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
      return { text: "\u5F53\u524D\u8D26\u53F7\u4E0E\u90AE\u7BB1\u5F52\u5C5E\u4E0D\u4E00\u81F4\uFF0C\u8BF7\u8054\u7CFB\u7BA1\u7406\u5458\u6838\u5BF9\u3002", actionLabel: null, mode: "none" };
    default:
      return { text: "\u90AE\u7BB1\u8FDE\u63A5\u670D\u52A1\u6682\u4E0D\u53EF\u7528\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5\u3002", actionLabel: "\u91CD\u8BD5\u72B6\u6001", mode: "refresh" };
  }
}

// src/ui/SendJobStatus.tsx
var NON_TERMINAL_STATES = /* @__PURE__ */ new Set(["pending_undo", "ready", "sending"]);
function SendJobStatus({ jobs, store, onJobUpdated }) {
  const [busyId, setBusyId] = React3.useState(null);
  const [now, setNow] = React3.useState(() => Date.now());
  const jobsRef = React3.useRef(jobs);
  jobsRef.current = jobs;
  const onJobUpdatedRef = React3.useRef(onJobUpdated);
  onJobUpdatedRef.current = onJobUpdated;
  const nonTerminalIds = jobs.filter((j) => NON_TERMINAL_STATES.has(j.state)).map((j) => j.id).join(",");
  React3.useEffect(() => {
    const hasPending = jobs.some((j) => j.state === "pending_undo");
    if (!hasPending) return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [jobs]);
  React3.useEffect(() => {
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
          if (!disposed && res.ok && (res.data.state !== job.state || res.data.cancelBefore !== job.cancelBefore || (res.data.errorCode ?? null) !== (job.errorCode ?? null))) {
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
  const prioritized = [
    ...jobs.filter((j) => NON_TERMINAL_STATES.has(j.state)),
    ...jobs.filter((j) => !NON_TERMINAL_STATES.has(j.state))
  ];
  const activeJobs = prioritized.slice(0, 3);
  if (activeJobs.length === 0) return null;
  async function refreshSingleJob(job) {
    const refreshed = await store.apiFetch(`/send-jobs/${encodeURIComponent(job.id)}`);
    if (refreshed.ok) {
      onJobUpdated({ ...job, ...refreshed.data });
    }
  }
  async function handleCancel(job) {
    setBusyId(job.id);
    try {
      const res = await store.apiFetch(
        `/send-jobs/${encodeURIComponent(job.id)}/cancel`,
        { method: "POST", body: JSON.stringify({}) }
      );
      if (res.ok) {
        onJobUpdated({ ...job, state: res.data.state });
        store.announce("\u5DF2\u53D6\u6D88\u53D1\u9001");
      } else {
        await refreshSingleJob(job);
        store.announce("\u64A4\u9500\u7A97\u53E3\u5DF2\u7ED3\u675F\u6216\u72B6\u6001\u5DF2\u66F4\u65B0");
      }
    } finally {
      setBusyId(null);
    }
  }
  async function handleReconcile(job) {
    setBusyId(job.id);
    try {
      const res = await store.apiFetch(
        `/send-jobs/${encodeURIComponent(job.id)}/reconcile`,
        { method: "POST", body: JSON.stringify({}) }
      );
      if (res.ok) {
        onJobUpdated({ ...job, state: res.data.state });
        store.announce("\u5DF2\u66F4\u65B0\u53D1\u9001\u7ED3\u679C");
      } else {
        await refreshSingleJob(job);
        store.announce("\u6682\u65E0\u6CD5\u6838\u5BF9\u53D1\u9001\u7ED3\u679C\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      setBusyId(null);
    }
  }
  return /* @__PURE__ */ jsx("div", { style: { display: "flex", flexDirection: "column", gap: "6px" }, "aria-live": "polite", children: activeJobs.map((job) => {
    const canCancel = job.state === "pending_undo" && job.cancelBefore && now < Date.parse(job.cancelBefore);
    const remainSec = canCancel && job.cancelBefore ? Math.max(1, Math.ceil((Date.parse(job.cancelBefore) - now) / 1e3)) : 0;
    return /* @__PURE__ */ jsxs("div", { className: "fmail-job-bar", role: "status", children: [
      /* @__PURE__ */ jsxs("span", { children: [
        SEND_JOB_LABELS[job.state] ?? job.state,
        canCancel ? `\uFF08\u5269\u4F59 ${remainSec} \u79D2\uFF09` : ""
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-right", children: [
        canCancel ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: busyId === job.id, onClick: () => void handleCancel(job), children: "\u64A4\u9500\u53D1\u9001" }) : null,
        job.state === "sent_unknown" ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: busyId === job.id, onClick: () => void handleReconcile(job), children: "\u6838\u5BF9\u53D1\u9001\u7ED3\u679C" }) : null
      ] })
    ] }, job.id);
  }) });
}

// src/ui/App.tsx
function App({ store, panelActive = true, onOpenSettings }) {
  const [snap, setSnap] = React4.useState(() => store.getSnapshot());
  const [folders, setFolders] = React4.useState([]);
  const [activeFolderId, setActiveFolderId] = React4.useState("");
  const [messages, setMessages] = React4.useState([]);
  const [selectedId, setSelectedId] = React4.useState(null);
  const [detail, setDetail] = React4.useState(null);
  const [loadingList, setLoadingList] = React4.useState(false);
  const [loadingDetail, setLoadingDetail] = React4.useState(false);
  const [syncing, setSyncing] = React4.useState(false);
  const [mobileView, setMobileView] = React4.useState("list");
  const [composeDraft, setComposeDraft] = React4.useState(null);
  const [jobs, setJobs] = React4.useState([]);
  const headingRef = React4.useRef(null);
  const loginButtonRef = React4.useRef(null);
  const prevAuthState = React4.useRef(null);
  React4.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  React4.useEffect(() => {
    void store.refreshBootstrap();
  }, [store]);
  const auth = snap.bootstrap?.auth ?? null;
  const isConnected = !snap.iamDenied && auth?.state === "connected";
  const isExpired = !snap.iamDenied && auth?.state === "needs-login" && auth.reason === "session-expired";
  React4.useEffect(() => {
    if (auth?.state !== "authorizing") return;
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
  }, [auth?.state, store]);
  React4.useEffect(() => {
    if (!isConnected) {
      setSelectedId(null);
      setDetail(null);
      setMessages([]);
      setFolders([]);
      setJobs([]);
    }
    if (snap.iamDenied) {
      setComposeDraft(null);
    }
  }, [isConnected, snap.iamDenied]);
  React4.useEffect(() => {
    const nextState = auth?.state ?? null;
    if (prevAuthState.current === "authorizing" && nextState === "connected") {
      store.announce("\u4F01\u4E1A\u90AE\u7BB1\u5DF2\u8FDE\u63A5");
      headingRef.current?.focus();
    } else if (prevAuthState.current === "authorizing" && nextState === "needs-login" && auth?.reason === "cancelled") {
      store.announce("\u5DF2\u53D6\u6D88\u767B\u5F55");
      loginButtonRef.current?.focus();
    }
    prevAuthState.current = nextState;
  }, [auth?.reason, auth?.state, store]);
  const activeFolderIdRef = React4.useRef(activeFolderId);
  activeFolderIdRef.current = activeFolderId;
  const listReqIdRef = React4.useRef(0);
  const detailReqIdRef = React4.useRef(0);
  const creatingDraftRef = React4.useRef(false);
  const loadFolderMessages = React4.useCallback(async (folderId) => {
    const reqId = ++listReqIdRef.current;
    setLoadingList(true);
    try {
      const qs = folderId ? `?folder=${encodeURIComponent(folderId)}&limit=50` : "?limit=50";
      const res = await store.apiFetch(`/messages${qs}`);
      if (reqId !== listReqIdRef.current) return;
      if (res.ok) {
        setMessages(res.data.items);
      }
    } finally {
      if (reqId === listReqIdRef.current) setLoadingList(false);
    }
  }, [store]);
  const loadMailbox = React4.useCallback(async () => {
    const [fRes, jRes] = await Promise.all([
      store.apiFetch("/folders"),
      store.apiFetch("/send-jobs?limit=5")
    ]);
    if (fRes.ok) {
      setFolders(fRes.data.folders);
      const currentFolderId = activeFolderIdRef.current;
      const preferred = fRes.data.folders.find((f) => f.id === currentFolderId) ?? fRes.data.folders.find((f) => f.role === "inbox") ?? fRes.data.folders[0];
      const nextId = preferred?.id ?? "";
      activeFolderIdRef.current = nextId;
      setActiveFolderId(nextId);
      await loadFolderMessages(nextId);
    }
    if (jRes.ok) setJobs(jRes.data.items);
  }, [loadFolderMessages, store]);
  React4.useEffect(() => {
    if (isConnected) {
      void loadMailbox();
    }
  }, [isConnected, loadMailbox]);
  const openMessage = React4.useCallback(async (id) => {
    const reqId = ++detailReqIdRef.current;
    setSelectedId(id);
    setMobileView("reader");
    setLoadingDetail(true);
    try {
      const res = await store.apiFetch(`/messages/${encodeURIComponent(id)}`);
      if (reqId !== detailReqIdRef.current) return;
      if (res.ok) setDetail(res.data);
    } finally {
      if (reqId === detailReqIdRef.current) setLoadingDetail(false);
    }
  }, [store]);
  const handleSync = React4.useCallback(async () => {
    setSyncing(true);
    try {
      const res = await store.apiFetch("/sync", { method: "POST", body: JSON.stringify({}) });
      if (res.ok) {
        await loadMailbox();
        store.announce("\u540C\u6B65\u5B8C\u6210");
      }
    } finally {
      setSyncing(false);
    }
  }, [loadMailbox, store]);
  const openDraftFor = React4.useCallback(async (kind, sourceMessageId) => {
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
      if (!createRes.ok) return;
      const getRes = await store.apiFetch(`/drafts/${encodeURIComponent(createRes.data.draftId)}`);
      if (getRes.ok) setComposeDraft(getRes.data);
    } finally {
      creatingDraftRef.current = false;
    }
  }, [store]);
  React4.useEffect(() => {
    if (!panelActive || !isConnected || composeDraft) return;
    const onKeyDown = (event) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select" || target?.isContentEditable) return;
      const key = event.key.toLowerCase();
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
      } else if (key === "c") {
        event.preventDefault();
        void openDraftFor("new");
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
  }, [composeDraft, detail, isConnected, messages, openDraftFor, openMessage, panelActive, selectedId]);
  if (!snap.initialized) {
    return /* @__PURE__ */ jsx("div", { className: "fmail-root", children: /* @__PURE__ */ jsxs("div", { className: "fmail-auth-card", "aria-busy": "true", children: [
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line" }),
      /* @__PURE__ */ jsx("div", { className: "fmail-skeleton-line", style: { width: "65%" } }),
      /* @__PURE__ */ jsx("span", { role: "status", "aria-live": "polite", style: { fontSize: "13px" }, children: "\u6B63\u5728\u68C0\u67E5\u90AE\u7BB1\u8FDE\u63A5\u2026" })
    ] }) });
  }
  if (!isConnected && !isExpired) {
    const copy = authCopyFor(auth, snap.iamDenied);
    return /* @__PURE__ */ jsx("div", { className: "fmail-root", children: /* @__PURE__ */ jsxs("div", { className: "fmail-auth-card", children: [
      /* @__PURE__ */ jsx("h1", { className: "fmail-title", ref: headingRef, tabIndex: -1, children: "\u8FDE\u63A5\u4F01\u4E1A\u90AE\u7BB1" }),
      auth?.email && !snap.iamDenied ? /* @__PURE__ */ jsx("div", { className: "fmail-auth-email", children: auth.email }) : null,
      /* @__PURE__ */ jsx("p", { role: "status", "aria-live": "polite", style: { margin: 0, fontSize: "13px" }, children: copy.text }),
      !snap.iamDenied && auth?.state === "needs-login" ? /* @__PURE__ */ jsx("p", { style: { margin: 0, fontSize: "12px", color: "var(--fmail-text-muted)" }, children: "\u90AE\u7BB1\u8D26\u53F7\u7531\u5F53\u524D\u4F01\u4E1A\u8EAB\u4EFD\u81EA\u52A8\u786E\u5B9A\u3002\u767B\u5F55\u53EA\u5728\u4F01\u4E1A\u90AE\u7BB1\u5B98\u65B9\u9875\u9762\u8FDB\u884C\uFF0C\u5C0F\u539F Work \u4E0D\u4FDD\u5B58\u90AE\u7BB1\u5BC6\u7801\u3002" }) : null,
      /* @__PURE__ */ jsx("div", { className: "fmail-topbar-right", children: auth?.state === "authorizing" ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: () => void store.cancelAuth(), children: "\u53D6\u6D88" }) : copy.mode === "start" && copy.actionLabel ? /* @__PURE__ */ jsx(
        "button",
        {
          ref: loginButtonRef,
          type: "button",
          className: "fmail-btn",
          "data-variant": "primary",
          onClick: () => void store.startAuth(),
          children: copy.actionLabel
        }
      ) : copy.mode === "refresh" && copy.actionLabel ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: () => void store.refreshBootstrap(), children: copy.actionLabel }) : null })
    ] }) });
  }
  return /* @__PURE__ */ jsxs("div", { className: "fmail-root", children: [
    /* @__PURE__ */ jsx("div", { className: "fmail-sr-only", role: "status", "aria-live": "polite", children: snap.statusMessage }),
    /* @__PURE__ */ jsxs("header", { className: "fmail-topbar", children: [
      /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-left", children: [
        /* @__PURE__ */ jsx("h1", { className: "fmail-title", ref: headingRef, tabIndex: -1, children: "\u5C0F\u539F\u90AE\u4EF6" }),
        folders.length > 0 ? /* @__PURE__ */ jsx(
          "select",
          {
            className: "fmail-select",
            style: { width: "auto" },
            "aria-label": "\u9009\u62E9\u6587\u4EF6\u5939",
            value: activeFolderId,
            onChange: (event) => {
              const nextId = event.target.value;
              setActiveFolderId(nextId);
              void loadFolderMessages(nextId);
            },
            children: folders.map((folder) => /* @__PURE__ */ jsxs("option", { value: folder.id, children: [
              folder.name,
              typeof folder.unreadCount === "number" ? ` (${folder.unreadCount})` : ""
            ] }, folder.id))
          }
        ) : null
      ] }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-topbar-right", children: [
        /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: syncing || isExpired, onClick: () => void handleSync(), children: syncing ? "\u540C\u6B65\u4E2D\u2026" : "\u5237\u65B0\u540C\u6B65" }),
        /* @__PURE__ */ jsx(
          "button",
          {
            type: "button",
            className: "fmail-btn",
            "data-variant": "primary",
            disabled: isExpired,
            onClick: () => void openDraftFor("new"),
            children: "\u5199\u90AE\u4EF6"
          }
        ),
        onOpenSettings ? /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: onOpenSettings, children: "\u8BBE\u7F6E" }) : null
      ] })
    ] }),
    isExpired ? /* @__PURE__ */ jsxs("div", { className: "fmail-banner", role: "status", children: [
      /* @__PURE__ */ jsx("span", { children: "\u90AE\u7BB1\u8FDE\u63A5\u5DF2\u8FC7\u671F\uFF0C\u91CD\u65B0\u9A8C\u8BC1\u540E\u7EE7\u7EED\u3002" }),
      /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", "data-variant": "primary", onClick: () => void store.startAuth(), children: "\u91CD\u65B0\u9A8C\u8BC1" })
    ] }) : null,
    /* @__PURE__ */ jsx(
      SendJobStatus,
      {
        jobs,
        store,
        onJobUpdated: (updated) => setJobs((prev) => prev.map((j) => j.id === updated.id ? updated : j))
      }
    ),
    /* @__PURE__ */ jsxs("main", { className: "fmail-main-grid", "data-mobile-view": mobileView, children: [
      /* @__PURE__ */ jsx("section", { className: "fmail-list-col", "aria-label": "\u90AE\u4EF6\u5217\u8868\u680F", children: /* @__PURE__ */ jsx(MailList, { items: messages, selectedId, onSelect: (id) => void openMessage(id), loading: loadingList }) }),
      /* @__PURE__ */ jsx("section", { className: "fmail-reader-col", "aria-label": "\u90AE\u4EF6\u9605\u8BFB\u533A", children: /* @__PURE__ */ jsx(
        Reader,
        {
          message: detail,
          loading: loadingDetail,
          onBack: () => setMobileView("list"),
          onReply: (kind, msg) => void openDraftFor(kind, msg.id)
        }
      ) })
    ] }),
    composeDraft ? /* @__PURE__ */ jsx(
      Compose,
      {
        draft: composeDraft,
        store,
        sessionExpired: isExpired,
        onClose: () => setComposeDraft(null),
        onJobCreated: (job) => setJobs((prev) => [job, ...prev])
      },
      composeDraft.draftId
    ) : null
  ] });
}

// src/ui/Settings.tsx
var React5 = __toESM(require("react"), 1);
function Settings({ store }) {
  const [snap, setSnap] = React5.useState(() => store.getSnapshot());
  const [settings, setSettings] = React5.useState({
    syncIntervalSec: 60,
    oabSyncIntervalSec: 21600,
    undoDelayMs: 4500,
    updatedAt: null
  });
  const [bindings, setBindings] = React5.useState([]);
  const [protectedList, setProtectedList] = React5.useState({
    status: "ready",
    version: 1,
    recipientsText: "",
    available: true
  });
  const [newName, setNewName] = React5.useState("");
  const [newEmail, setNewEmail] = React5.useState("");
  const [busy, setBusy] = React5.useState(false);
  const [notice, setNotice] = React5.useState("");
  const mountedRef = React5.useRef(true);
  React5.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  React5.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), [store]);
  const auth = snap.bootstrap?.auth ?? null;
  const connected = auth?.state === "connected";
  React5.useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    void (async () => {
      const [sRes, bRes, pRes] = await Promise.all([
        store.apiFetch("/settings"),
        store.apiFetch("/contact-bindings"),
        store.apiFetch("/protected-recipients")
      ]);
      if (cancelled) return;
      if (sRes.ok) setSettings(sRes.data);
      if (bRes.ok) setBindings(bRes.data.bindings);
      if (pRes.ok) {
        setProtectedList({
          status: pRes.data.status,
          version: pRes.data.version,
          recipientsText: (pRes.data.recipients ?? []).join("\n"),
          available: pRes.data.available
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connected, store]);
  const copy = authCopyFor(auth, snap.iamDenied);
  const lastVerifiedLabel = auth?.lastVerifiedAt && !Number.isNaN(Date.parse(auth.lastVerifiedAt)) ? new Date(auth.lastVerifiedAt).toLocaleString("zh-CN") : "\u5C1A\u672A\u9A8C\u8BC1";
  async function saveSettings() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await store.apiFetch("/settings", {
        method: "PATCH",
        body: JSON.stringify({
          syncIntervalSec: Number(settings.syncIntervalSec),
          oabSyncIntervalSec: Number(settings.oabSyncIntervalSec),
          undoDelayMs: Number(settings.undoDelayMs)
        })
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setSettings(res.data);
        setNotice("\u5DF2\u4FDD\u5B58\u90AE\u4EF6\u8BBE\u7F6E");
      } else {
        setNotice("\u8BBE\u7F6E\u6570\u503C\u8D85\u51FA\u5141\u8BB8\u8303\u56F4");
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }
  async function addBinding() {
    if (busy) return;
    setBusy(true);
    try {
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
        setNotice("\u5DF2\u4FDD\u5B58\u8054\u7CFB\u4EBA\u7ED1\u5B9A");
      } else {
        setNotice("\u8BF7\u586B\u5199\u6709\u6548\u7684\u59D3\u540D\u4E0E\u90AE\u7BB1");
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }
  async function removeBinding(normalizedName) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await store.apiFetch(`/contact-bindings/${encodeURIComponent(normalizedName)}`, { method: "DELETE" });
      if (!mountedRef.current) return;
      if (!res.ok) {
        setNotice("\u79FB\u9664\u8054\u7CFB\u4EBA\u7ED1\u5B9A\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
        return;
      }
      const refreshed = await store.apiFetch("/contact-bindings");
      if (!mountedRef.current) return;
      if (refreshed.ok) setBindings(refreshed.data.bindings);
      setNotice("\u5DF2\u79FB\u9664\u8054\u7CFB\u4EBA\u7ED1\u5B9A");
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }
  async function saveProtected() {
    if (busy) return;
    if (protectedList.version === null) {
      setNotice("\u53D7\u4FDD\u62A4\u540D\u5355\u5F53\u524D\u4E0D\u53EF\u7528\uFF0C\u8BF7\u5148\u91CD\u7F6E\u6216\u5237\u65B0\u540E\u91CD\u8BD5");
      return;
    }
    setBusy(true);
    try {
      const recipients = protectedList.recipientsText.split(/[\n,;]+/u).map((item) => item.trim()).filter(Boolean);
      const res = await store.apiFetch("/protected-recipients", {
        method: "PUT",
        body: JSON.stringify({ expectedVersion: protectedList.version, recipients })
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setProtectedList((prev) => ({ ...prev, version: res.data.version, status: res.data.status, available: true }));
        setNotice("\u5DF2\u4FDD\u5B58\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u540D\u5355");
      } else {
        setNotice("\u4FDD\u5B58\u5931\u8D25\uFF0C\u8BF7\u786E\u8BA4\u90AE\u7BB1\u683C\u5F0F\u6216\u5237\u65B0\u540E\u91CD\u8BD5");
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }
  async function resetProtected() {
    if (busy) return;
    setBusy(true);
    try {
      const res = await store.apiFetch("/protected-recipients/reset", {
        method: "POST",
        body: JSON.stringify({ confirm: true })
      });
      if (!mountedRef.current) return;
      if (res.ok) {
        setProtectedList({ status: res.data.status, version: res.data.version, recipientsText: "", available: true });
        setNotice("\u5DF2\u91CD\u7F6E\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u540D\u5355");
      } else {
        setNotice("\u91CD\u7F6E\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u540D\u5355\u5931\u8D25\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5");
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }
  return /* @__PURE__ */ jsxs("div", { className: "fmail-settings", children: [
    /* @__PURE__ */ jsxs("section", { className: "fmail-settings-card", "aria-label": "\u90AE\u7BB1\u8FDE\u63A5", children: [
      /* @__PURE__ */ jsx("h3", { className: "fmail-title", children: "\u90AE\u7BB1\u8FDE\u63A5" }),
      /* @__PURE__ */ jsxs("div", { className: "fmail-list-row-head", children: [
        /* @__PURE__ */ jsxs("span", { children: [
          "\u4F01\u4E1A\u90AE\u7BB1\uFF1A",
          auth?.email ?? "\u672A\u5173\u8054"
        ] }),
        /* @__PURE__ */ jsxs("span", { children: [
          "\u6700\u8FD1\u9A8C\u8BC1\uFF1A",
          lastVerifiedLabel
        ] })
      ] }),
      /* @__PURE__ */ jsx("p", { role: "status", "aria-live": "polite", style: { margin: 0, fontSize: "13px" }, children: copy.text }),
      auth?.state === "authorizing" ? /* @__PURE__ */ jsx("div", { children: /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: () => void store.cancelAuth(), children: "\u53D6\u6D88" }) }) : copy.mode === "start" && copy.actionLabel ? /* @__PURE__ */ jsx("div", { children: /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", "data-variant": "primary", onClick: () => void store.startAuth(), children: copy.actionLabel }) }) : copy.mode === "refresh" && copy.actionLabel ? /* @__PURE__ */ jsx("div", { children: /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", onClick: () => void store.refreshBootstrap(), children: copy.actionLabel }) }) : null
    ] }),
    connected ? /* @__PURE__ */ jsxs(import_react.Fragment, { children: [
      /* @__PURE__ */ jsxs("section", { className: "fmail-settings-card", "aria-label": "\u540C\u6B65\u4E0E\u53D1\u9001\u7A97\u53E3", children: [
        /* @__PURE__ */ jsx("h3", { className: "fmail-title", children: "\u540C\u6B65\u4E0E\u53D1\u9001\u7A97\u53E3" }),
        /* @__PURE__ */ jsxs("label", { children: [
          "\u540E\u53F0\u540C\u6B65\u95F4\u9694\uFF0815\u20133600 \u79D2\uFF09",
          /* @__PURE__ */ jsx(
            "input",
            {
              type: "number",
              className: "fmail-input",
              min: 15,
              max: 3600,
              value: settings.syncIntervalSec,
              onChange: (e) => setSettings((s) => ({ ...s, syncIntervalSec: Number(e.target.value) }))
            }
          )
        ] }),
        /* @__PURE__ */ jsxs("label", { children: [
          "\u901A\u8BAF\u5F55\u5237\u65B0\u95F4\u9694\uFF083600\u201386400 \u79D2\uFF09",
          /* @__PURE__ */ jsx(
            "input",
            {
              type: "number",
              className: "fmail-input",
              min: 3600,
              max: 86400,
              value: settings.oabSyncIntervalSec,
              onChange: (e) => setSettings((s) => ({ ...s, oabSyncIntervalSec: Number(e.target.value) }))
            }
          )
        ] }),
        /* @__PURE__ */ jsxs("label", { children: [
          "\u53D1\u9001\u64A4\u9500\u7A97\u53E3\uFF080\u201310000 \u6BEB\u79D2\uFF09",
          /* @__PURE__ */ jsx(
            "input",
            {
              type: "number",
              className: "fmail-input",
              min: 0,
              max: 1e4,
              value: settings.undoDelayMs,
              onChange: (e) => setSettings((s) => ({ ...s, undoDelayMs: Number(e.target.value) }))
            }
          )
        ] }),
        /* @__PURE__ */ jsx("div", { children: /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", "data-variant": "primary", disabled: busy, onClick: () => void saveSettings(), children: "\u4FDD\u5B58\u8BBE\u7F6E" }) })
      ] }),
      /* @__PURE__ */ jsxs("section", { className: "fmail-settings-card", "aria-label": "\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA", children: [
        /* @__PURE__ */ jsx("h3", { className: "fmail-title", children: "\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA" }),
        /* @__PURE__ */ jsx("p", { style: { margin: 0, fontSize: "12px" }, children: "\u6BCF\u884C\u4E00\u4E2A\u90AE\u7BB1\u5730\u5740\u3002\u5411\u540D\u5355\u4E2D\u5730\u5740\u53D1\u9001\u90AE\u4EF6\u524D\u4F1A\u8981\u6C42\u518D\u6B21\u786E\u8BA4\u3002" }),
        !protectedList.available ? /* @__PURE__ */ jsxs("div", { className: "fmail-danger-note", children: [
          "\u5F53\u524D\u53D7\u4FDD\u62A4\u6536\u4EF6\u4EBA\u7B56\u7565\u4E0D\u53EF\u7528\uFF0C\u53D1\u9001\u5DF2\u88AB\u963B\u6B62\u3002",
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", style: { marginLeft: "8px" }, disabled: busy, onClick: () => void resetProtected(), children: "\u91CD\u7F6E\u4E3A\u7A7A\u540D\u5355" })
        ] }) : null,
        /* @__PURE__ */ jsx(
          "textarea",
          {
            className: "fmail-input",
            rows: 4,
            value: protectedList.recipientsText,
            onChange: (e) => setProtectedList((p) => ({ ...p, recipientsText: e.target.value }))
          }
        ),
        /* @__PURE__ */ jsx("div", { children: /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: busy, onClick: () => void saveProtected(), children: "\u4FDD\u5B58\u540D\u5355" }) })
      ] }),
      /* @__PURE__ */ jsxs("section", { className: "fmail-settings-card", "aria-label": "\u8054\u7CFB\u4EBA\u7ED1\u5B9A", children: [
        /* @__PURE__ */ jsx("h3", { className: "fmail-title", children: "\u8054\u7CFB\u4EBA\u7ED1\u5B9A" }),
        /* @__PURE__ */ jsxs("div", { style: { display: "flex", gap: "8px" }, children: [
          /* @__PURE__ */ jsx(
            "input",
            {
              type: "text",
              className: "fmail-input",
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
              placeholder: "\u90AE\u7BB1\u5730\u5740",
              value: newEmail,
              onChange: (e) => setNewEmail(e.target.value)
            }
          ),
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: busy, onClick: () => void addBinding(), children: "\u6DFB\u52A0" })
        ] }),
        bindings.map((b) => /* @__PURE__ */ jsxs("div", { className: "fmail-list-row-head", children: [
          /* @__PURE__ */ jsxs("span", { children: [
            b.displayName,
            " \u2192 ",
            b.email
          ] }),
          /* @__PURE__ */ jsx("button", { type: "button", className: "fmail-btn", disabled: busy, onClick: () => void removeBinding(b.normalizedName), children: "\u5220\u9664" })
        ] }, b.normalizedName))
      ] })
    ] }) : null,
    notice ? /* @__PURE__ */ jsx("div", { role: "status", "aria-live": "polite", children: notice }) : null
  ] });
}

// src/ui/styles/tokens.css
var tokens_default = "/* All rules scoped under .fmail-root / .fmail-settings; semantic --dsw-* tokens only. */\n.fmail-root,\n.fmail-settings {\n  --fmail-bg: var(--dsw-bg-base, var(--dsw-surface-base));\n  --fmail-surface: var(--dsw-bg-surface, var(--dsw-surface-elevated));\n  --fmail-surface-subtle: var(--dsw-bg-subtle, var(--dsw-surface-muted));\n  --fmail-border: var(--dsw-border-default, var(--dsw-border-subtle));\n  --fmail-text: var(--dsw-text-primary);\n  --fmail-text-muted: var(--dsw-text-secondary);\n  --fmail-accent: var(--dsw-accent-primary, var(--dsw-brand-primary));\n  --fmail-accent-text: var(--dsw-text-on-accent, var(--dsw-surface-base));\n  --fmail-warn-bg: var(--dsw-status-warn-bg, var(--dsw-bg-subtle));\n  --fmail-warn-text: var(--dsw-status-warn-text, var(--dsw-text-primary));\n  --fmail-danger-bg: var(--dsw-status-danger-bg, var(--dsw-bg-subtle));\n  --fmail-danger-text: var(--dsw-status-danger-text, var(--dsw-text-primary));\n  --fmail-focus-width: var(--dsw-focus-ring-width, 2px);\n  --fmail-radius: var(--dsw-radius-md, 8px);\n  --fmail-radius-sm: var(--dsw-radius-sm, 6px);\n  color: var(--fmail-text);\n  font-family: var(--dsw-font-sans, inherit);\n}\n\n.fmail-root :focus-visible,\n.fmail-settings :focus-visible {\n  outline: var(--fmail-focus-width) solid var(--fmail-accent);\n  outline-offset: 2px;\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .fmail-root *,\n  .fmail-root *::before,\n  .fmail-root *::after,\n  .fmail-settings *,\n  .fmail-settings *::before,\n  .fmail-settings *::after {\n    animation-duration: 0.01ms !important;\n    animation-iteration-count: 1 !important;\n    transition-duration: 0.01ms !important;\n    scroll-behavior: auto !important;\n  }\n}\n";

// src/ui/styles/layout.css
var layout_default = '.fmail-root {\n  container-name: fmail-root;\n  container-type: inline-size;\n  box-sizing: border-box;\n  position: relative;\n  display: flex;\n  flex-direction: column;\n  height: 100%;\n  min-height: 0;\n  width: 100%;\n  padding: 16px;\n  gap: 10px;\n  background: var(--fmail-bg);\n  overflow: hidden;\n}\n\n.fmail-root * {\n  box-sizing: border-box;\n}\n\n.fmail-topbar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  flex-wrap: wrap;\n  padding-bottom: 8px;\n  border-bottom: 1px solid var(--fmail-border);\n}\n\n.fmail-topbar-left,\n.fmail-topbar-right {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  min-width: 0;\n}\n\n.fmail-title {\n  margin: 0;\n  font-size: 16px;\n  font-weight: 600;\n  line-height: 1.3;\n  white-space: nowrap;\n}\n\n.fmail-main-grid {\n  display: flex;\n  flex: 1;\n  min-height: 0;\n  gap: 8px;\n  overflow: hidden;\n}\n\n.fmail-list-col {\n  width: clamp(276px, 26cqi, 328px);\n  flex-shrink: 0;\n  display: flex;\n  flex-direction: column;\n  min-height: 0;\n  border: 1px solid var(--fmail-border);\n  border-radius: var(--fmail-radius);\n  background: var(--fmail-surface);\n  overflow: hidden;\n}\n\n.fmail-reader-col {\n  container-name: fmail-detail;\n  container-type: inline-size;\n  flex: 1;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  min-height: 0;\n  border: 1px solid var(--fmail-border);\n  border-radius: var(--fmail-radius);\n  background: var(--fmail-surface);\n  overflow: hidden;\n}\n\n.fmail-back-btn {\n  display: none;\n}\n\n@container fmail-root (max-width: 920px) {\n  .fmail-main-grid[data-mobile-view="list"] .fmail-reader-col {\n    display: none;\n  }\n  .fmail-main-grid[data-mobile-view="list"] .fmail-list-col {\n    width: 100%;\n    flex: 1;\n  }\n  .fmail-main-grid[data-mobile-view="reader"] .fmail-list-col {\n    display: none;\n  }\n  .fmail-main-grid[data-mobile-view="reader"] .fmail-back-btn {\n    display: inline-flex;\n  }\n}\n\n.fmail-banner {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 10px 12px;\n  border-radius: var(--fmail-radius-sm);\n  border: 1px solid var(--fmail-border);\n  background: var(--fmail-warn-bg);\n  color: var(--fmail-warn-text);\n  font-size: 13px;\n}\n\n.fmail-auth-card {\n  margin: auto;\n  width: min(460px, 100%);\n  padding: 24px;\n  border: 1px solid var(--fmail-border);\n  border-radius: var(--fmail-radius);\n  background: var(--fmail-surface);\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n}\n\n.fmail-auth-email {\n  padding: 8px 12px;\n  border-radius: var(--fmail-radius-sm);\n  background: var(--fmail-surface-subtle);\n  border: 1px solid var(--fmail-border);\n  font-size: 14px;\n  font-weight: 500;\n}\n\n.fmail-sr-only {\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  overflow: hidden;\n  clip-path: inset(50%);\n  white-space: nowrap;\n}\n\n.fmail-settings {\n  max-width: 720px;\n  display: flex;\n  flex-direction: column;\n  gap: 16px;\n}\n\n.fmail-settings-card {\n  border: 1px solid var(--fmail-border);\n  border-radius: var(--fmail-radius);\n  background: var(--fmail-surface);\n  padding: 16px;\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n}\n\n.fmail-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  padding: 6px 12px;\n  border-radius: var(--fmail-radius-sm);\n  border: 1px solid var(--fmail-border);\n  background: var(--fmail-surface);\n  color: var(--fmail-text);\n  font-size: 13px;\n  line-height: 1.4;\n  cursor: pointer;\n}\n\n.fmail-btn[data-variant="primary"] {\n  background: var(--fmail-accent);\n  color: var(--fmail-accent-text);\n  border-color: var(--fmail-accent);\n}\n\n.fmail-btn:disabled {\n  opacity: 0.55;\n  cursor: not-allowed;\n}\n';

// src/ui/styles/list-reader.css
var list_reader_default = '.fmail-root .fmail-list-scroll {\n  flex: 1;\n  min-height: 0;\n  overflow: auto;\n}\n\n.fmail-root .fmail-list-row {\n  display: flex;\n  flex-direction: column;\n  width: 100%;\n  text-align: left;\n  padding: 10px 12px;\n  gap: 4px;\n  border: none;\n  border-bottom: 1px solid var(--fmail-border);\n  background: transparent;\n  color: var(--fmail-text);\n  cursor: pointer;\n}\n\n.fmail-root .fmail-list-row:hover {\n  background: var(--fmail-surface-subtle);\n}\n\n.fmail-root .fmail-list-row[data-selected="true"] {\n  background: var(--fmail-surface-subtle);\n  box-shadow: inset 3px 0 0 var(--fmail-accent);\n}\n\n.fmail-root .fmail-list-row-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  font-size: 12px;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-root .fmail-list-subject {\n  font-size: 13px;\n  font-weight: 500;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.fmail-root .fmail-list-row[data-unread="true"] .fmail-list-subject {\n  font-weight: 700;\n}\n\n.fmail-root .fmail-list-snippet {\n  font-size: 12px;\n  color: var(--fmail-text-muted);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.fmail-root .fmail-badge {\n  display: inline-flex;\n  align-items: center;\n  padding: 1px 6px;\n  border-radius: 999px;\n  font-size: 11px;\n  border: 1px solid var(--fmail-border);\n  background: var(--fmail-surface-subtle);\n  color: var(--fmail-text-muted);\n  white-space: nowrap;\n}\n\n.fmail-root .fmail-reader-head {\n  padding: 12px 16px;\n  border-bottom: 1px solid var(--fmail-border);\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.fmail-root .fmail-reader-actions {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n@container fmail-detail (max-width: 680px) {\n  .fmail-root .fmail-reader-actions .fmail-btn {\n    padding: 4px 8px;\n    font-size: 12px;\n  }\n}\n\n.fmail-root .fmail-reader-body {\n  flex: 1;\n  min-height: 0;\n  overflow: auto;\n  display: flex;\n  flex-direction: column;\n}\n\n.fmail-root .fmail-reader-iframe {\n  width: 100%;\n  flex: 1;\n  min-height: 320px;\n  border: none;\n}\n\n.fmail-root .fmail-reader-text {\n  margin: 0;\n  padding: 16px;\n  font: inherit;\n  font-size: 13px;\n  line-height: 1.6;\n  white-space: pre-wrap;\n  overflow-wrap: anywhere;\n}\n\n.fmail-root .fmail-empty {\n  margin: auto;\n  padding: 24px;\n  color: var(--fmail-text-muted);\n  font-size: 13px;\n  text-align: center;\n}\n';

// src/ui/styles/compose.css
var compose_default = '.fmail-root .fmail-compose-panel {\n  position: absolute;\n  inset: 16px;\n  z-index: 20;\n  display: flex;\n  flex-direction: column;\n  border: 1px solid var(--fmail-border);\n  border-radius: var(--fmail-radius);\n  background: var(--fmail-surface);\n  overflow: hidden;\n}\n\n.fmail-root .fmail-compose-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  padding: 10px 14px;\n  border-bottom: 1px solid var(--fmail-border);\n}\n\n.fmail-root .fmail-compose-fields {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding: 12px 14px;\n  border-bottom: 1px solid var(--fmail-border);\n}\n\n.fmail-root .fmail-field-row {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n}\n\n.fmail-root .fmail-field-label {\n  width: 56px;\n  flex-shrink: 0;\n  padding-top: 6px;\n  font-size: 12px;\n  color: var(--fmail-text-muted);\n}\n\n.fmail-root .fmail-input,\n.fmail-root .fmail-select,\n.fmail-settings .fmail-input {\n  width: 100%;\n  padding: 6px 10px;\n  border-radius: var(--fmail-radius-sm);\n  border: 1px solid var(--fmail-border);\n  background: var(--fmail-bg);\n  color: var(--fmail-text);\n  font-size: 13px;\n}\n\n.fmail-root .fmail-compose-textarea {\n  flex: 1;\n  min-height: 160px;\n  padding: 14px;\n  border: none;\n  resize: none;\n  background: var(--fmail-bg);\n  color: var(--fmail-text);\n  font: inherit;\n  font-size: 13px;\n  line-height: 1.6;\n}\n\n.fmail-root .fmail-compose-foot {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 10px 14px;\n  border-top: 1px solid var(--fmail-border);\n}\n\n.fmail-root .fmail-picker {\n  position: relative;\n  flex: 1;\n  min-width: 0;\n}\n\n.fmail-root .fmail-chip-list {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px;\n  align-items: center;\n  padding: 4px;\n  border: 1px solid var(--fmail-border);\n  border-radius: var(--fmail-radius-sm);\n  background: var(--fmail-bg);\n}\n\n.fmail-root .fmail-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  padding: 2px 8px;\n  border-radius: 999px;\n  font-size: 12px;\n  background: var(--fmail-surface-subtle);\n  border: 1px solid var(--fmail-border);\n}\n\n.fmail-root .fmail-chip-input {\n  flex: 1;\n  min-width: 140px;\n  border: none;\n  background: transparent;\n  color: var(--fmail-text);\n  font-size: 13px;\n  padding: 2px 4px;\n}\n\n.fmail-root .fmail-suggest-menu {\n  position: absolute;\n  left: 0;\n  right: 0;\n  top: 100%;\n  margin-top: 4px;\n  max-height: 240px;\n  overflow: auto;\n  z-index: 30;\n  border: 1px solid var(--fmail-border);\n  border-radius: var(--fmail-radius-sm);\n  background: var(--fmail-surface);\n}\n\n.fmail-root .fmail-suggest-item {\n  width: 100%;\n  text-align: left;\n  padding: 8px 10px;\n  border: none;\n  border-bottom: 1px solid var(--fmail-border);\n  background: transparent;\n  color: var(--fmail-text);\n  cursor: pointer;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.fmail-root .fmail-suggest-item[data-active="true"],\n.fmail-root .fmail-suggest-item:hover {\n  background: var(--fmail-surface-subtle);\n}\n';

// src/ui/styles/overlays.css
var overlays_default = ".fmail-root .fmail-modal-backdrop {\n  position: absolute;\n  inset: 0;\n  z-index: 40;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  padding: 16px;\n  background: color-mix(in srgb, var(--fmail-text) 35%, transparent);\n}\n\n.fmail-root .fmail-modal {\n  width: min(480px, 100%);\n  padding: 20px;\n  border-radius: var(--fmail-radius);\n  border: 1px solid var(--fmail-border);\n  background: var(--fmail-surface);\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n}\n\n.fmail-root .fmail-job-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 8px 12px;\n  border-radius: var(--fmail-radius-sm);\n  border: 1px solid var(--fmail-border);\n  background: var(--fmail-surface-subtle);\n  font-size: 13px;\n}\n\n.fmail-root .fmail-danger-note {\n  padding: 8px 10px;\n  border-radius: var(--fmail-radius-sm);\n  background: var(--fmail-danger-bg);\n  color: var(--fmail-danger-text);\n  font-size: 12px;\n}\n\n.fmail-root .fmail-skeleton-line {\n  height: 14px;\n  border-radius: 4px;\n  background: var(--fmail-surface-subtle);\n}\n";

// src/client.ts
var PLUGIN_ID = "@heluo/forge-plugin-mail";
var MAIN_PANEL_KEY = "forge-mail";
var SETTINGS_SECTION_ORDER = 58;
var STYLE_ID = "heluo-forge-mail-style";
var API_PREFIX = "/mail/v1";
function injectMailStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = [tokens_default, layout_default, list_reader_default, compose_default, overlays_default].join("\n");
  document.head.appendChild(style);
}
function createMailStore(apiBase = API_PREFIX) {
  let snapshot = {
    initialized: false,
    iamDenied: false,
    bootstrap: null,
    statusMessage: ""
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
    const response = await fetch(`${apiBase}${path}`, {
      ...init,
      method,
      headers,
      credentials: "same-origin"
    });
    const text = await response.text();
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
      if (code === "IAM_DENIED") {
        emit({ iamDenied: true });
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
      }
      return { ok: false, status: response.status, code };
    }
    return { ok: true, status: response.status, data: parsed };
  }
  async function refreshBootstrap() {
    const res = await apiFetch("/bootstrap");
    if (!res.ok) {
      emit({ initialized: true });
      return null;
    }
    emit({ initialized: true, iamDenied: false, bootstrap: res.data });
    return res.data;
  }
  async function startAuth() {
    const res = await apiFetch("/auth/start", {
      method: "POST",
      body: JSON.stringify({})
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
  async function cancelAuth() {
    const res = await apiFetch("/auth/cancel", {
      method: "POST",
      body: JSON.stringify({})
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
      emit({ statusMessage: message });
    },
    apiFetch
  };
}
function apply(ctx) {
  const register = ctx?.slots?.register;
  if (typeof register !== "function") return;
  const store = createMailStore(API_PREFIX);
  let mounted = false;
  let disposed = false;
  let checking = false;
  let slotDisposers = [];
  function SidebarExpiredBadge() {
    const [snap, setSnap] = React6.useState(() => store.getSnapshot());
    React6.useEffect(() => store.subscribe(() => setSnap(store.getSnapshot())), []);
    const auth = snap.bootstrap?.auth;
    if (auth?.state === "needs-login" && auth.reason === "session-expired") {
      return React6.createElement("span", { className: "fmail-badge" }, "\u9700\u9A8C\u8BC1");
    }
    return null;
  }
  function recordDisposer(handle) {
    if (typeof handle === "function") {
      slotDisposers.push(handle);
    }
  }
  function mountSlots() {
    if (mounted || disposed) return;
    mounted = true;
    injectMailStyles();
    recordDisposer(register("sidebar.panellist", {
      id: MAIN_PANEL_KEY,
      panelId: MAIN_PANEL_KEY,
      label: "\u5C0F\u539F\u90AE\u4EF6",
      onSelect: () => ctx.layout?.openPanel?.(MAIN_PANEL_KEY)
    }));
    recordDisposer(register("main", {
      key: MAIN_PANEL_KEY,
      panelId: MAIN_PANEL_KEY,
      render: (props) => React6.createElement(App, {
        store,
        panelActive: props?.active ?? true,
        onOpenSettings: () => ctx.layout?.openSettings?.(MAIN_PANEL_KEY)
      })
    }));
    recordDisposer(register("settings.section", {
      id: MAIN_PANEL_KEY,
      order: SETTINGS_SECTION_ORDER,
      title: "\u5C0F\u539F\u90AE\u4EF6",
      render: () => React6.createElement(Settings, { store })
    }));
    try {
      recordDisposer(register("sidebar.panellist.trailing", {
        id: MAIN_PANEL_KEY,
        render: () => React6.createElement(SidebarExpiredBadge)
      }));
    } catch {
    }
  }
  function unmountSlots() {
    if (!mounted) return;
    mounted = false;
    const toDispose = slotDisposers.splice(0).reverse();
    for (const dispose of toDispose) {
      try {
        dispose();
      } catch {
      }
    }
  }
  async function refreshAvailability(force = false) {
    if (disposed || checking) return;
    checking = true;
    try {
      const res = await store.apiFetch(
        force ? "/availability?refresh=1" : "/availability"
      );
      if (disposed) return;
      if (res.ok && res.data.visible === true && res.data.reachable === true) {
        mountSlots();
      } else {
        unmountSlots();
      }
    } catch {
      if (!disposed) unmountSlots();
    } finally {
      checking = false;
    }
  }
  void refreshAvailability(false);
  const cleanupListeners = [];
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    const onOnline = () => {
      void refreshAvailability(true);
    };
    const onOffline = () => {
      unmountSlots();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    cleanupListeners.push(() => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    });
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    const onVisibility = () => {
      if (!document.hidden) void refreshAvailability(false);
    };
    document.addEventListener("visibilitychange", onVisibility);
    cleanupListeners.push(() => {
      document.removeEventListener("visibilitychange", onVisibility);
    });
  }
  const teardown = () => {
    disposed = true;
    for (const cleanup of cleanupListeners.splice(0)) {
      try {
        cleanup();
      } catch {
      }
    }
    unmountSlots();
  };
  if (typeof ctx.effect === "function") {
    ctx.effect(() => teardown);
  } else if (typeof ctx.on === "function") {
    ctx.on("dispose", teardown);
  }
}
return module.exports;
} });
