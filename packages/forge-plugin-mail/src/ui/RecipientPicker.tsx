import * as React from 'react';
import type { MailSharedStore, SuggestCandidate } from './types.ts';

export interface RecipientPickerProps {
  label: string;
  values: string[];
  contextEmails: string[];
  onChange: (next: string[]) => void;
  store: MailSharedStore;
  inputId: string;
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

export function RecipientPicker({
  label,
  values,
  contextEmails,
  onChange,
  store,
  inputId,
}: RecipientPickerProps) {
  const [query, setQuery] = React.useState('');
  const [open, setOpen] = React.useState(false);
  const [composing, setComposing] = React.useState(false);
  const [candidates, setCandidates] = React.useState<SuggestCandidate[]>([]);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const requestSeqRef = React.useRef(0);
  const blurTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => () => {
    if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
  }, []);

  const loadSuggestions = React.useCallback(async (q: string) => {
    const seq = ++requestSeqRef.current;
    const params = new URLSearchParams();
    if (q.trim()) params.set('query', q.trim());
    params.set('limit', '20');
    if (contextEmails.length > 0) params.set('context', contextEmails.slice(0, 20).join(','));
    const res = await store.apiFetch<{ candidates: SuggestCandidate[] }>(`/contacts/suggest?${params.toString()}`);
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

  function addAddress(raw: string) {
    const email = raw.trim().toLowerCase();
    if (!email || !email.includes('@')) return;
    if (!values.includes(email)) onChange([...values, email]);
    setQuery('');
    setOpen(false);
  }

  function removeAddress(email: string) {
    onChange(values.filter((item) => item !== email));
  }

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (composing || (event.nativeEvent as KeyboardEvent).isComposing) return;
    if (event.key === 'ArrowDown' && candidates.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev + 1) % candidates.length);
    } else if (event.key === 'ArrowUp' && candidates.length > 0) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev - 1 + candidates.length) % candidates.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (open && candidates[activeIndex]) {
        addAddress(candidates[activeIndex].email);
      } else if (query.trim()) {
        addAddress(query);
      }
    } else if (event.key === 'Escape') {
      setOpen(false);
    } else if (event.key === 'Backspace' && query === '' && values.length > 0) {
      removeAddress(values[values.length - 1]);
    }
  }

  return (
    <div className="fmail-field-row">
      <label className="fmail-field-label" htmlFor={inputId}>{label}</label>
      <div className="fmail-picker">
        <div className="fmail-chip-list">
          {values.map((email) => (
            <span key={email} className="fmail-chip">
              <span>{email}</span>
              <button
                type="button"
                aria-label={`移除 ${email}`}
                onClick={() => removeAddress(email)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'inherit' }}
              >
                ×
              </button>
            </span>
          ))}
          <input
            id={inputId}
            type="text"
            className="fmail-chip-input"
            value={query}
            placeholder="输入姓名、拼音或邮箱"
            autoComplete="off"
            aria-autocomplete="list"
            aria-expanded={open && candidates.length > 0}
            onFocus={() => setOpen(true)}
            onBlur={() => {
              if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
              blurTimerRef.current = window.setTimeout(() => {
                blurTimerRef.current = null;
                setOpen(false);
              }, 150);
            }}
            onChange={(event) => {
              setQuery(event.target.value);
              setOpen(true);
            }}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={(event) => {
              setComposing(false);
              setQuery(event.currentTarget.value);
            }}
            onKeyDown={handleKeyDown}
          />
        </div>

        {open && candidates.length > 0 ? (
          <div className="fmail-suggest-menu" role="listbox" aria-label={`${label}候选`}>
            {candidates.map((cand, index) => (
              <button
                key={cand.email}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                data-active={index === activeIndex ? 'true' : 'false'}
                className="fmail-suggest-item"
                onMouseDown={(event) => {
                  event.preventDefault();
                  addAddress(cand.email);
                }}
              >
                <div className="fmail-list-row-head">
                  <strong>
                    {cand.name ? renderHighlighted(cand.name, cand.highlightRanges.name) : cand.email}
                  </strong>
                  <span>
                    {cand.badges.map((b) => BADGE_LABEL[b]).filter(Boolean).join(' · ')}
                  </span>
                </div>
                <div className="fmail-list-row-head">
                  <span>{renderHighlighted(cand.email, cand.highlightRanges.email)}</span>
                  <span>
                    {cand.ambiguousName && cand.disambiguationLabel
                      ? cand.disambiguationLabel
                      : (ORG_LABEL[cand.orgRelation] || cand.dept)}
                  </span>
                </div>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
