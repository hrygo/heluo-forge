import * as React from 'react';
import { mergeRecipientValues, normalizeRecipientAddress, parseRecipientInput } from './recipient-utils.ts';
import type { MailSharedStore, SuggestCandidate } from './types.ts';

export interface RecipientPickerProps {
  label: string;
  values: string[];
  contextEmails: string[];
  otherFieldRecipients?: Array<{ email: string; label: string }>;
  supportsOab?: boolean;
  onChange: (next: string[]) => void;
  store: MailSharedStore;
  inputId: string;
}

export interface RecipientPickerHandle {
  commitPending(): { values: string[]; invalid: string[] };
  focus(): void;
}

const BADGE_LABEL: Record<string, string> = {
  bound: '已绑定',
  cooccurring: '常协作',
  frequent: '常用',
};

const ORG_LABEL: Record<string, string> = {
  same_dept: '同部门',
  child_dept: '下级部门',
  parent_dept: '上级部门',
  sibling_dept: '平级部门',
  none: '',
};

const CHIP_COLLAPSE_THRESHOLD = 4;
const CHIP_PREVIEW_COUNT = 3;

function renderHighlighted(text: string, ranges: Array<[number, number]>) {
  if (!ranges || ranges.length === 0) return text;
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) parts.push(text.slice(cursor, start));
    parts.push(<mark key={`${start}-${end}`}>{text.slice(start, end)}</mark>);
    cursor = end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts;
}

export const RecipientPicker = React.forwardRef<RecipientPickerHandle, RecipientPickerProps>(function RecipientPicker({
  label,
  values,
  contextEmails,
  otherFieldRecipients = [],
  supportsOab,
  onChange,
  store,
  inputId,
}, ref) {
  const [query, setQuery] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const [composing, setComposing] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [chipsExpanded, setChipsExpanded] = React.useState(false);
  const [candidates, setCandidates] = React.useState<SuggestCandidate[]>([]);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [error, setError] = React.useState('');
  const queryRef = React.useRef(query);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const pickerWrapRef = React.useRef<HTMLDivElement | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  const [menuStyle, setMenuStyle] = React.useState<React.CSSProperties | undefined>(undefined);
  const requestSeqRef = React.useRef(0);
  const blurTimerRef = React.useRef<number | null>(null);

  const visibleCandidates = React.useMemo(() => {
    const selectedKeys = new Set(values.map((v) => String(v ?? '').trim().toLowerCase()));
    const seen = new Set<string>();
    const out: SuggestCandidate[] = [];
    for (const cand of candidates) {
      const key = String(cand.email ?? '').trim().toLowerCase();
      if (!key || seen.has(key) || selectedKeys.has(key)) continue;
      seen.add(key);
      out.push(cand);
    }
    return out;
  }, [candidates, values]);

  React.useEffect(() => {
    if (activeIndex >= visibleCandidates.length) {
      setActiveIndex(0);
    }
  }, [activeIndex, visibleCandidates.length]);

  const showEmptyHint = open && query.trim() !== '' && !loading && visibleCandidates.length === 0;

  React.useEffect(() => {
    if (!open || (visibleCandidates.length === 0 && !showEmptyHint)) {
      setMenuStyle(undefined);
      return undefined;
    }
    const resolveFixedContainingBlock = (el: HTMLElement): HTMLElement | null => {
      if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        let anc = el.parentElement;
        while (anc && anc !== document.documentElement) {
          const cs = window.getComputedStyle(anc);
          if (cs) {
            const hasTransform = Boolean(cs.transform && cs.transform !== 'none');
            const hasPerspective = Boolean(cs.perspective && cs.perspective !== 'none');
            const hasFilter = Boolean(cs.filter && cs.filter !== 'none');
            const backdrop = (cs as CSSStyleDeclaration & { backdropFilter?: string }).backdropFilter;
            const hasBackdrop = Boolean(backdrop && backdrop !== 'none');
            const containerType = (cs as CSSStyleDeclaration & { containerType?: string }).containerType;
            const hasContainer = Boolean(containerType && containerType !== 'normal');
            const contain = cs.contain ?? '';
            const hasContain = /\b(layout|paint|strict|content)\b/u.test(contain);
            const willChange = cs.willChange ?? '';
            const hasWillChange = /\b(transform|perspective|filter|backdrop-filter)\b/u.test(willChange);
            if (hasTransform || hasPerspective || hasFilter || hasBackdrop || hasContainer || hasContain || hasWillChange) {
              return anc;
            }
          }
          anc = anc.parentElement;
        }
      }
      if (typeof el.closest === 'function') {
        return (el.closest('.fmail-root') as HTMLElement | null) ?? null;
      }
      return null;
    };
    const updatePosition = () => {
      const el = pickerWrapRef.current;
      if (!el || typeof el.getBoundingClientRect !== 'function') {
        setMenuStyle(undefined);
        return;
      }
      const rect = el.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        setMenuStyle(undefined);
        return;
      }
      // Compute coordinates relative to the actual `position: fixed` containing block
      // (animating `.fmail-compose-panel` or `.fmail-root` container-type: inline-size)
      // so the suggestion menu never double-offsets or clips inside the DSH desktop shell.
      const fixedBlock = resolveFixedContainingBlock(el);
      const blockRect = fixedBlock && typeof fixedBlock.getBoundingClientRect === 'function'
        ? fixedBlock.getBoundingClientRect()
        : null;
      const hasBlockRect = Boolean(blockRect && (blockRect.width > 0 || blockRect.height > 0));
      const offsetX = hasBlockRect ? blockRect!.left : 0;
      const offsetY = hasBlockRect ? blockRect!.top : 0;
      const containerWidth = hasBlockRect
        ? blockRect!.width
        : (typeof window !== 'undefined' && Number.isFinite(window.innerWidth) ? window.innerWidth : 1280);
      const containerHeight = hasBlockRect
        ? blockRect!.height
        : (typeof window !== 'undefined' && Number.isFinite(window.innerHeight) ? window.innerHeight : 760);
      const menuWidth = Math.min(Math.max(200, rect.width), Math.max(200, containerWidth - 16));
      const relLeft = Math.max(8, Math.min(rect.left - offsetX, Math.max(8, containerWidth - menuWidth - 8)));
      const relTop = rect.top - offsetY;
      const relBottom = rect.bottom - offsetY;
      const spaceBelow = Math.max(0, containerHeight - relBottom - 12);
      const spaceAbove = Math.max(0, relTop - 12);
      const openUpward = spaceBelow < 160 && spaceAbove > spaceBelow;
      const avail = openUpward ? spaceAbove : spaceBelow;
      const maxHeight = Math.max(96, Math.min(260, avail));
      setMenuStyle({
        position: 'fixed',
        left: `${relLeft}px`,
        width: `${menuWidth}px`,
        right: 'auto',
        marginTop: 0,
        ...(openUpward
          ? { top: 'auto', bottom: `${Math.max(8, containerHeight - relTop + 4)}px` }
          : { top: `${relBottom + 4}px`, bottom: 'auto' }),
        maxHeight: `${maxHeight}px`,
        zIndex: 60,
      });
    };
    updatePosition();
    const cleanups: Array<() => void> = [];
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', updatePosition);
      window.addEventListener('scroll', updatePosition, true);
      cleanups.push(() => {
        window.removeEventListener('resize', updatePosition);
        window.removeEventListener('scroll', updatePosition, true);
      });
    }
    const panelEl = pickerWrapRef.current && typeof pickerWrapRef.current.closest === 'function'
      ? pickerWrapRef.current.closest('.fmail-compose-panel')
      : null;
    if (panelEl && typeof panelEl.addEventListener === 'function') {
      panelEl.addEventListener('animationend', updatePosition);
      cleanups.push(() => panelEl.removeEventListener('animationend', updatePosition));
    }
    if (typeof ResizeObserver === 'function' && pickerWrapRef.current) {
      const ro = new ResizeObserver(updatePosition);
      const observed = new Set<Element>();
      const rootEl = typeof pickerWrapRef.current.closest === 'function'
        ? pickerWrapRef.current.closest('.fmail-root')
        : null;
      for (const node of [pickerWrapRef.current, panelEl, rootEl]) {
        if (node && !observed.has(node)) {
          observed.add(node);
          ro.observe(node);
        }
      }
      cleanups.push(() => ro.disconnect());
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, [open, showEmptyHint, values.length, visibleCandidates.length]);

  React.useEffect(() => {
    if (!open) return;
    const activeEl = menuRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    activeEl?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, open]);

  React.useEffect(() => () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
  }, []);

  const otherFieldMap = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of otherFieldRecipients) {
      const normalized = normalizeRecipientAddress(entry.email);
      if (normalized && !map.has(normalized)) map.set(normalized, entry.label);
    }
    return map;
  }, [otherFieldRecipients]);

  const commitText = React.useCallback((raw: string, showError: boolean) => {
    const parsed = parseRecipientInput(raw);
    const duplicatesOther: Array<{ email: string; label: string }> = [];
    const accepted: string[] = [];
    for (const email of parsed.valid) {
      const otherLabel = otherFieldMap.get(email);
      if (otherLabel) {
        duplicatesOther.push({ email, label: otherLabel });
      } else {
        accepted.push(email);
      }
    }
    const nextValues = accepted.length > 0
      ? mergeRecipientValues(values, accepted)
      : values;
    if (accepted.length > 0) onChange(nextValues);
    const remainingInvalid = parsed.invalid.join(' ');
    setQuery(remainingInvalid);
    queryRef.current = remainingInvalid;
    if (parsed.invalid.length > 0) {
      if (showError) {
        setError(`邮箱格式不正确：${parsed.invalid[0]}`);
        inputRef.current?.focus();
      }
    } else if (duplicatesOther.length > 0) {
      const first = duplicatesOther[0];
      setError(`该地址已在${first.label}中，无需重复添加`);
      setOpen(false);
    } else {
      setError('');
      setOpen(false);
    }
    return { values: nextValues, invalid: parsed.invalid };
  }, [onChange, otherFieldMap, values]);

  React.useImperativeHandle(ref, () => ({
    commitPending() {
      return commitText(queryRef.current, true);
    },
    focus() {
      inputRef.current?.focus();
    },
  }), [commitText]);

  const loadSuggestions = React.useCallback(async (q: string) => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('query', q.trim());
      params.set('limit', '20');
      if (contextEmails.length > 0) params.set('context', contextEmails.slice(0, 20).join(','));
      const res = await store.apiFetch<{ candidates: SuggestCandidate[] }>(`/contacts/suggest?${params.toString()}`);
      if (seq !== requestSeqRef.current) return;
      if (res.ok) {
        setCandidates(res.data.candidates ?? []);
        setActiveIndex(0);
      }
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [contextEmails, store, values]);

  React.useEffect(() => {
    if (!open || composing) return;
    const timer = window.setTimeout(() => {
      void loadSuggestions(query);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [composing, loadSuggestions, open, query]);

  function addAddress(raw: string) {
    const email = normalizeRecipientAddress(raw);
    if (!email) {
      setError('请选择建议收件人或输入完整邮箱地址');
      return;
    }
    const otherLabel = otherFieldMap.get(email);
    if (otherLabel) {
      setError(`该地址已在${otherLabel}中，无需重复添加`);
      setOpen(false);
      return;
    }
    if (!values.some((item) => item.trim().toLowerCase() === email)) onChange([...values, email]);
    setQuery('');
    queryRef.current = '';
    setError('');
    setActiveIndex(0);
    setOpen(false);
  }

  function removeAddress(email: string) {
    onChange(values.filter((item) => item !== email));
    setError('');
  }

  const listboxId = `${inputId}-listbox`;
  const errorId = `${inputId}-error`;
  const safeActiveIndex = activeIndex < visibleCandidates.length ? activeIndex : 0;
  const activeCandidate = open && visibleCandidates[safeActiveIndex] ? visibleCandidates[safeActiveIndex] : null;
  const menuVisible = Boolean(activeCandidate) || showEmptyHint;

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (composing || (event.nativeEvent as KeyboardEvent).isComposing) return;
    if (event.key === 'ArrowDown' && visibleCandidates.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev + 1) % visibleCandidates.length);
    } else if (event.key === 'ArrowUp' && visibleCandidates.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev - 1 + visibleCandidates.length) % visibleCandidates.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (open && visibleCandidates[safeActiveIndex]) {
        addAddress(visibleCandidates[safeActiveIndex].email);
      } else {
        commitText(queryRef.current, true);
      }
    } else if (event.key === 'Escape' && menuVisible) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === 'Backspace' && query === '' && values.length > 0) {
      removeAddress(values[values.length - 1]);
    }
  }
  function handlePaste(event: React.ClipboardEvent<HTMLInputElement>) {
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (!pasted) return;
    if (/[\s,;，；]/u.test(pasted.trim())) {
      event.preventDefault();
      commitText(queryRef.current ? `${queryRef.current} ${pasted}` : pasted, true);
    }
  }

  const shouldCollapseChips = values.length > CHIP_COLLAPSE_THRESHOLD && !chipsExpanded && !open;
  const visibleValues = shouldCollapseChips ? values.slice(0, CHIP_PREVIEW_COUNT) : values;
  const hiddenCount = values.length - visibleValues.length;

  return (
    <div className="fmail-field-row">
      <label className="fmail-field-label" htmlFor={inputId}>{label}</label>
      <div className="fmail-picker" ref={pickerWrapRef}>
        <div
          className="fmail-chip-list"
          onClick={(event) => {
            if (event.target === event.currentTarget) inputRef.current?.focus();
          }}
        >
          {visibleValues.map((email) => (
            <span key={email} className="fmail-chip">
              <span className="fmail-chip-text" title={email}>{email}</span>
              <button
                type="button"
                className="fmail-chip-remove"
                aria-label={`移除 ${email}`}
                title={`移除 ${email}`}
                onClick={() => removeAddress(email)}
              >
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            </span>
          ))}
          {hiddenCount > 0 ? (
            <button
              type="button"
              className="fmail-chip-more"
              onClick={() => setChipsExpanded(true)}
            >
              +{hiddenCount} 人 · 展开
            </button>
          ) : values.length > CHIP_COLLAPSE_THRESHOLD && chipsExpanded ? (
            <button
              type="button"
              className="fmail-chip-more"
              onClick={() => setChipsExpanded(false)}
            >
              收起
            </button>
          ) : null}
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            className="fmail-chip-input"
            value={query}
            placeholder={supportsOab === false ? '输入邮箱或协作联系人' : '输入姓名、拼音或邮箱'}
            autoComplete="off"
            role="combobox"
            aria-haspopup="listbox"
            aria-autocomplete="list"
            aria-expanded={open && visibleCandidates.length > 0}
            aria-controls={listboxId}
            aria-activedescendant={activeCandidate ? `${inputId}-option-${safeActiveIndex}` : undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onFocus={() => setOpen(true)}
            onBlur={() => {
              if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
              blurTimerRef.current = window.setTimeout(() => {
                blurTimerRef.current = null;
                // Keep suggestions open when the user briefly switches to another app window.
                if (typeof document !== 'undefined' && typeof document.hasFocus === 'function' && !document.hasFocus()) {
                  return;
                }
                const parsed = parseRecipientInput(queryRef.current);
                if (parsed.valid.length > 0 && parsed.invalid.length === 0) {
                  commitText(queryRef.current, false);
                } else if (parsed.invalid.length > 0 && queryRef.current.includes('@')) {
                  setError('邮箱格式不正确，请检查地址后重试');
                }
                setOpen(false);
              }, 150);
            }}
            onChange={(event) => {
              setQuery(event.target.value);
              queryRef.current = event.target.value;
              setError('');
              setOpen(true);
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(event) => {
              setComposing(false);
              setQuery(event.currentTarget.value);
              queryRef.current = event.currentTarget.value;
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
          />
        </div>

        {activeCandidate ? (
          <div ref={menuRef} className="fmail-suggest-menu" style={menuStyle} id={listboxId} role="listbox" aria-label={`${label}候选`}>
            {visibleCandidates.map((cand, index) => {
              const trimmedName = cand.name?.trim() ?? '';
              const trimmedEmail = cand.email?.trim() ?? '';
              const hasDistinctName = Boolean(trimmedName && trimmedName.toLowerCase() !== trimmedEmail.toLowerCase());
              const tagText = otherFieldMap.has(trimmedEmail.toLowerCase())
                ? `已在${otherFieldMap.get(trimmedEmail.toLowerCase())}`
                : cand.badges.map((b) => BADGE_LABEL[b]).filter(Boolean).join(' · ');
              const metaText = cand.ambiguousName && cand.disambiguationLabel
                ? cand.disambiguationLabel
                : (ORG_LABEL[cand.orgRelation] || cand.dept);
              const fullTitle = [hasDistinctName ? `${trimmedName} <${trimmedEmail}>` : trimmedEmail, tagText, metaText].filter(Boolean).join(' · ');
              return (
              <div
                key={trimmedEmail.toLowerCase()}
                id={`${inputId}-option-${index}`}
                role="option"
                aria-selected={index === safeActiveIndex}
                data-active={index === safeActiveIndex ? 'true' : 'false'}
                className="fmail-suggest-item fmail-suggest-item-single"
                title={fullTitle}
                onMouseDown={(event) => {
                  event.preventDefault();
                  addAddress(cand.email);
                }}
              >
                <span className="fmail-suggest-primary">
                  {hasDistinctName ? (
                    <>
                      <strong>{renderHighlighted(trimmedName, cand.highlightRanges.name)}</strong>
                      <span className="fmail-suggest-email">{renderHighlighted(trimmedEmail, cand.highlightRanges.email)}</span>
                    </>
                  ) : (
                    <strong>{renderHighlighted(trimmedEmail, cand.highlightRanges.email)}</strong>
                  )}
                </span>
                <span className="fmail-suggest-meta">
                  {otherFieldMap.has(trimmedEmail.toLowerCase()) ? (
                    <span className="fmail-suggest-tag-existing">{tagText}</span>
                  ) : tagText ? (
                    <span>{tagText}</span>
                  ) : null}
                  {metaText ? <span>{metaText}</span> : null}
                </span>
              </div>
              );
            })}
          </div>
        ) : showEmptyHint ? (
          <div className="fmail-suggest-menu fmail-suggest-empty" style={menuStyle} role="status">
            未找到匹配联系人，可直接输入完整邮箱后回车
            {supportsOab === false ? '（当前仅联想最近协作联系人）' : ''}
          </div>
        ) : null}
        {error ? <div className="fmail-field-error" id={errorId} role="alert">{error}</div> : null}
      </div>
    </div>
  );
});
