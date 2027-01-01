import * as React from 'react';
import {
  composeHtmlToPlainText,
  escapeHtmlBasic,
  isSafeLinkUrl,
  plainTextToComposeHtml,
} from './compose-helpers.ts';
import {
  IconBold,
  IconChevronDown,
  IconCode,
  IconItalic,
  IconKeyboard,
  IconLayoutTemplate,
  IconLink,
  IconListBullet,
  IconListOrdered,
  IconMessageText,
  IconPaperclip,
  IconQuote,
  IconRedo,
  IconStrike,
  IconUnderline,
  IconUndo,
} from './icons.tsx';
import { useFixedPopoverStyle } from './use-fixed-popover-style.ts';

export interface ComposeRichEditorProps {
  html: string;
  text: string;
  editorRef?: React.RefObject<HTMLDivElement | null>;
  disabled?: boolean;
  signatureText?: string;
  includeSignature?: boolean;
  onToggleSignature?: (checked: boolean) => void;
  onChange: (next: { html: string; text: string }) => void;
  onOpenTemplates: () => void;
  onOpenSnippets: (anchorRef: React.RefObject<HTMLButtonElement | null>) => void;
  onPickAttachments: () => void;
  onToggleShortcuts: (anchorRef: React.RefObject<HTMLButtonElement | null>) => void;
  viewMode: 'write' | 'preview';
  onViewModeChange: (mode: 'write' | 'preview') => void;
  editorFormat?: 'rich' | 'plain';
  onEditorFormatChange?: (format: 'rich' | 'plain') => void;
  sourceTodos?: ReadonlyArray<{ id: string; title: string }>;
  snippetsTriggerRef: React.RefObject<HTMLButtonElement | null>;
  shortcutsTriggerRef: React.RefObject<HTMLButtonElement | null>;
  snippetsOpen: boolean;
  shortcutsOpen: boolean;
}

const SLASH_ITEMS: ReadonlyArray<{ id: string; title: string; desc: string }> = [
  { id: 'template', title: '办公模板画廊', desc: '浏览并套用内置与自定义模板' },
  { id: 'snippet', title: '插入常用语', desc: '快速插入高频办公短句' },
  { id: 'h2', title: '二级标题', desc: '插入结构化小节标题' },
  { id: 'quote', title: '引用块', desc: '插入强调引用段落' },
  { id: 'callout', title: '高光提示块', desc: '插入重点提醒信息框' },
  { id: 'hr', title: '分割线', desc: '插入段落分隔横线' },
  { id: 'sig', title: '切换个人签名', desc: '在正文末尾附带或移除签名' },
];

export function ComposeRichEditor({
  html,
  text,
  editorRef: externalEditorRef,
  disabled = false,
  signatureText = '',
  includeSignature = false,
  onToggleSignature,
  onChange,
  onOpenTemplates,
  onOpenSnippets,
  onPickAttachments,
  onToggleShortcuts,
  viewMode,
  onViewModeChange,
  editorFormat = 'rich',
  onEditorFormatChange,
  sourceTodos = [],
  snippetsTriggerRef,
  shortcutsTriggerRef,
  snippetsOpen,
  shortcutsOpen,
}: ComposeRichEditorProps) {
  const internalRef = React.useRef<HTMLDivElement | null>(null);
  const editableRef = externalEditorRef ?? internalRef;
  const moreBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const moreMenuRef = React.useRef<HTMLDivElement | null>(null);
  const linkBtnRef = React.useRef<HTMLButtonElement | null>(null);
  const linkMenuRef = React.useRef<HTMLDivElement | null>(null);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [linkOpen, setLinkOpen] = React.useState(false);
  const [linkLabel, setLinkLabel] = React.useState('');
  const [linkUrl, setLinkUrl] = React.useState('https://');
  const [linkError, setLinkError] = React.useState('');
  const [slashOpen, setSlashOpen] = React.useState(false);
  const [slashIndex, setSlashIndex] = React.useState(0);
  const [slashQuery, setSlashQuery] = React.useState('');
  const [slashPos, setSlashPos] = React.useState<{ top: number; left: number } | null>(null);
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  const savedRangeRef = React.useRef<Range | null>(null);
  const lastHtmlRef = React.useRef<string>('');
  const [activeFormats, setActiveFormats] = React.useState<{
    bold: boolean;
    italic: boolean;
    underline: boolean;
    strikeThrough: boolean;
    insertUnorderedList: boolean;
    insertOrderedList: boolean;
    h2: boolean;
    h3: boolean;
    blockquote: boolean;
  }>({
    bold: false,
    italic: false,
    underline: false,
    strikeThrough: false,
    insertUnorderedList: false,
    insertOrderedList: false,
    h2: false,
    h3: false,
    blockquote: false,
  });

  const refreshActiveFormats = React.useCallback(() => {
    if (typeof document === 'undefined') return;
    const el = editableRef.current;
    const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (el && sel?.anchorNode && typeof el.contains === 'function' && !el.contains(sel.anchorNode)) {
      return;
    }
    const qState = (cmd: string): boolean => {
      try {
        return typeof document.queryCommandState === 'function' && Boolean(document.queryCommandState(cmd));
      } catch {
        return false;
      }
    };
    let block = '';
    try {
      if (typeof document.queryCommandValue === 'function') {
        block = String(document.queryCommandValue('formatBlock') ?? '').toLowerCase().replace(/[<>]/gu, '').trim();
      }
    } catch {
      block = '';
    }
    setActiveFormats({
      bold: qState('bold'),
      italic: qState('italic'),
      underline: qState('underline'),
      strikeThrough: qState('strikeThrough'),
      insertUnorderedList: qState('insertUnorderedList'),
      insertOrderedList: qState('insertOrderedList'),
      h2: block === 'h2',
      h3: block === 'h3',
      blockquote: block === 'blockquote',
    });
  }, [editableRef]);

  React.useEffect(() => {
    if (viewMode !== 'write' || editorFormat !== 'rich' || typeof document === 'undefined') return undefined;
    const onSelChange = () => refreshActiveFormats();
    document.addEventListener('selectionchange', onSelChange);
    return () => document.removeEventListener('selectionchange', onSelChange);
  }, [editorFormat, refreshActiveFormats, viewMode]);

  const { style: moreStyle, placement: morePlacement } = useFixedPopoverStyle(moreOpen, moreBtnRef, {
    align: 'left',
    minWidth: 168,
    maxWidth: 220,
    zIndex: 140,
    gap: 4,
    popoverRef: moreMenuRef,
  });
  const { style: linkStyle, placement: linkPlacement } = useFixedPopoverStyle(linkOpen, linkBtnRef, {
    align: 'left',
    minWidth: 272,
    maxWidth: 320,
    zIndex: 140,
    gap: 4,
    popoverRef: linkMenuRef,
  });

  React.useEffect(() => {
    if (!slashOpen) {
      setSlashQuery('');
      setSlashPos(null);
    }
  }, [slashOpen]);

  // Hydrate contentEditable on mount/remount and when external state diverges from latest DOM write.
  React.useEffect(() => {
    const el = editableRef.current;
    if (!el || viewMode !== 'write' || editorFormat !== 'rich') {
      lastHtmlRef.current = '';
      return;
    }
    const desired = html || plainTextToComposeHtml(text);
    if (desired !== lastHtmlRef.current && el.innerHTML !== desired) {
      el.innerHTML = desired;
      lastHtmlRef.current = desired;
    }
  }, [editableRef, editorFormat, html, text, viewMode]);

  React.useEffect(() => {
    if (!moreOpen && !linkOpen) return undefined;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (moreOpen && !moreMenuRef.current?.contains(target) && !moreBtnRef.current?.contains(target)) {
        setMoreOpen(false);
      }
      if (linkOpen && !linkMenuRef.current?.contains(target) && !linkBtnRef.current?.contains(target)) {
        setLinkOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [linkOpen, moreOpen]);

  function captureSelection() {
    if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      savedRangeRef.current = sel.getRangeAt(0).cloneRange();
    }
  }

  function restoreSelection() {
    const el = editableRef.current;
    if (!el) return;
    el.focus?.();
    if (savedRangeRef.current && typeof window !== 'undefined' && typeof window.getSelection === 'function') {
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(savedRangeRef.current);
      }
    }
  }

  function emitFromEditable(e?: React.FormEvent<HTMLDivElement>) {
    const el = editableRef.current;
    let nextHtml: string | null = el ? (el.innerHTML ?? '') : null;
    if (nextHtml === null && e) {
      const target = (e.currentTarget ?? e.target) as { innerHTML?: unknown; value?: unknown } | null;
      if (typeof target?.innerHTML === 'string') {
        nextHtml = target.innerHTML;
      } else if (typeof target?.value === 'string') {
        nextHtml = plainTextToComposeHtml(target.value);
      } else {
        const rawTarget = e.target as { innerHTML?: unknown } | null;
        if (typeof rawTarget?.innerHTML === 'string') nextHtml = rawTarget.innerHTML;
      }
    }
    if (nextHtml === null) return;
    lastHtmlRef.current = nextHtml;
    const nextText = composeHtmlToPlainText(nextHtml);
    onChange({ html: nextHtml, text: nextText });
  }

  function runCommand(cmd: string, value?: string) {
    if (disabled || viewMode !== 'write') return;
    editableRef.current?.focus?.();
    if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
      document.execCommand(cmd, false, value);
    }
    emitFromEditable();
    refreshActiveFormats();
  }

  function insertSnippetHtml(snippetHtml: string, fallbackText = '') {
    if (disabled || viewMode !== 'write') return;
    const el = editableRef.current;
    if (el && typeof document !== 'undefined' && typeof document.execCommand === 'function') {
      const saved = savedRangeRef.current;
      if (saved && typeof el.contains === 'function' && el.contains(saved.commonAncestorContainer)) {
        restoreSelection();
      } else {
        el.focus?.();
      }
      savedRangeRef.current = null;
      document.execCommand('insertHTML', false, snippetHtml);
      emitFromEditable();
      return;
    }
    const baseHtml = html || plainTextToComposeHtml(text);
    const nextHtml = `${baseHtml}${snippetHtml}`;
    const nextText = text ? `${text}\n${fallbackText}` : fallbackText;
    onChange({ html: nextHtml, text: nextText });
  }

  function handleApplyLink() {
    const trimmedUrl = linkUrl.trim();
    if (!isSafeLinkUrl(trimmedUrl)) {
      setLinkError('请输入有效的 http(s):// 或 mailto: 链接');
      return;
    }
    const safeText = escapeHtmlBasic(linkLabel.trim() || trimmedUrl);
    const safeHref = escapeHtmlBasic(trimmedUrl);
    insertSnippetHtml(`<a href="${safeHref}" target="_blank" rel="noopener noreferrer">${safeText}</a>`, linkLabel.trim() || trimmedUrl);
    setLinkError('');
    setLinkLabel('');
    setLinkUrl('https://');
    setLinkOpen(false);
  }

  const slashItems = React.useMemo(() => {
    const todoItems = sourceTodos.slice(0, 6).map((todo) => ({
      id: `todo:${todo.id}`,
      title: `跟进：${todo.title}`,
      desc: '插入原邮件未完成待办',
      insertText: `跟进事项：${todo.title}`,
    }));
    const all = [
      ...todoItems,
      ...SLASH_ITEMS.map((item) => ({ ...item, insertText: '' })),
    ];
    const q = slashQuery.trim().toLowerCase();
    if (!q) return all;
    return all.filter((item) => item.title.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q));
  }, [slashQuery, sourceTodos]);

  function computeSlashPos(): { top: number; left: number } | null {
    try {
      const stageEl = stageRef.current;
      if (!stageEl || typeof stageEl.getBoundingClientRect !== 'function' || typeof window === 'undefined' || typeof window.getSelection !== 'function') {
        return null;
      }
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return null;
      const range = sel.getRangeAt(0);
      if (typeof range.getBoundingClientRect !== 'function') return null;
      const rect = range.getBoundingClientRect();
      const stageRect = stageEl.getBoundingClientRect();
      if ((rect.top === 0 && rect.left === 0) || stageRect.width <= 0) return null;
      const maxLeft = Math.max(8, stageRect.width - 260);
      const left = Math.min(maxLeft, Math.max(8, Math.round(rect.left - stageRect.left)));
      const rawTop = Math.round(rect.bottom - stageRect.top + 6);
      const maxTop = Math.max(8, stageRect.height - 180);
      return { top: Math.min(maxTop, Math.max(8, rawTop)), left };
    } catch {
      return null;
    }
  }

  function deleteSlashTrigger() {
    const el = editableRef.current;
    if (el && typeof window !== 'undefined' && typeof window.getSelection === 'function' && typeof document.execCommand === 'function') {
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      const offset = sel?.anchorOffset ?? 0;
      const tokenLen = 1 + slashQuery.length;
      if (node && node.nodeType === 3 && offset >= tokenLen) {
        const slice = (node.textContent ?? '').slice(offset - tokenLen, offset);
        if (slice === `/${slashQuery}`) {
          const range = document.createRange();
          range.setStart(node, offset - tokenLen);
          range.setEnd(node, offset);
          sel?.removeAllRanges();
          sel?.addRange(range);
          document.execCommand('delete', false);
          return true;
        }
      }
      if (node && node.nodeType === 3 && offset > 0 && node.textContent?.[offset - 1] === '/') {
        const range = document.createRange();
        range.setStart(node, offset - 1);
        range.setEnd(node, offset);
        sel?.removeAllRanges();
        sel?.addRange(range);
        document.execCommand('delete', false);
        return true;
      }
    }
    return false;
  }

  function closeSlashMenu() {
    setSlashOpen(false);
    setSlashQuery('');
    setSlashPos(null);
  }

  function runSlashAction(id: string) {
    const matchedTodo = id.startsWith('todo:') ? slashItems.find((item) => item.id === id) : null;
    const removedDomSlash = deleteSlashTrigger();
    const prevQuery = slashQuery;
    closeSlashMenu();
    if (matchedTodo && matchedTodo.insertText) {
      const safe = escapeHtmlBasic(matchedTodo.insertText);
      if (removedDomSlash) {
        insertSnippetHtml(`<p>${safe}</p>`, matchedTodo.insertText);
      } else {
        const token = `/${prevQuery}`;
        const cleanText = text.endsWith(token) ? text.slice(0, -token.length) : (text.endsWith('/') ? text.slice(0, -1) : text);
        const cleanHtml = (html || plainTextToComposeHtml(cleanText)).replace(/\/[^\s<]*(<\/p>)?$/u, '$1');
        onChange({
          html: `${cleanHtml}<p>${safe}</p>`,
          text: cleanText ? `${cleanText}\n${matchedTodo.insertText}` : matchedTodo.insertText,
        });
      }
      return;
    }
    const token = `/${prevQuery}`;
    if (!removedDomSlash && (text.endsWith(token) || text.endsWith('/'))) {
      const stripLen = text.endsWith(token) ? token.length : 1;
      const strippedText = text.slice(0, -stripLen);
      const strippedHtml = (html || plainTextToComposeHtml(strippedText)).replace(/\/[^\s<]*(<\/p>)?$/u, '$1');
      onChange({ html: strippedHtml, text: strippedText });
    }
    if (id === 'template') {
      onOpenTemplates();
    } else if (id === 'snippet') {
      onOpenSnippets(snippetsTriggerRef);
    } else if (id === 'h2') {
      insertSnippetHtml('<h2>小节标题</h2><p><br /></p>', '小节标题');
    } else if (id === 'quote') {
      insertSnippetHtml('<blockquote>引用内容</blockquote><p><br /></p>', '引用内容');
    } else if (id === 'callout') {
      insertSnippetHtml('<div data-mail-block="callout" style="padding:8px 12px;border-left:3px solid;margin:8px 0;"><strong>提示：</strong>填写需要重点关注的事项</div><p><br /></p>', '提示：填写需要重点关注的事项');
    } else if (id === 'hr') {
      insertSnippetHtml('<hr /><p><br /></p>', '---');
    } else if (id === 'sig' && onToggleSignature) {
      onToggleSignature(!includeSignature);
    }
  }

  function handleEditableKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229) return;
    if (slashOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeSlashMenu();
        return;
      }
      if (e.key === 'ArrowDown') {
        if (slashItems.length === 0) {
          closeSlashMenu();
          return;
        }
        e.preventDefault();
        setSlashIndex((prev) => (prev + 1) % slashItems.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        if (slashItems.length === 0) {
          closeSlashMenu();
          return;
        }
        e.preventDefault();
        setSlashIndex((prev) => (prev - 1 + slashItems.length) % slashItems.length);
        return;
      }
      if (e.key === 'Enter') {
        const item = slashItems[slashIndex];
        if (item) {
          e.preventDefault();
          runSlashAction(item.id);
        } else {
          closeSlashMenu();
        }
        return;
      }
      if (e.key === '/' || e.key === ' ' || e.key === 'Tab') {
        closeSlashMenu();
      } else if (e.key === 'Backspace') {
        if (!slashQuery) closeSlashMenu();
        else setSlashQuery((prev) => prev.slice(0, -1));
      } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const nextQuery = `${slashQuery}${e.key}`;
        const q = nextQuery.toLowerCase();
        const all = [
          ...sourceTodos.slice(0, 6).map((todo) => ({ title: `跟进：${todo.title}`, desc: '插入原邮件未完成待办' })),
          ...SLASH_ITEMS,
        ];
        if (!all.some((item) => item.title.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q))) {
          closeSlashMenu();
        } else {
          setSlashQuery(nextQuery);
          setSlashIndex(0);
        }
      }
    }
    if (e.shiftKey && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      e.stopPropagation();
      captureSelection();
      setLinkOpen(true);
      return;
    }
    if (!slashOpen && e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      // Trigger slash menu only at line start or after whitespace (avoid dates like 2026/12/31 or URLs).
      let allowSlash = true;
      try {
        const sel = typeof window !== 'undefined' && typeof window.getSelection === 'function' ? window.getSelection() : null;
        const anchorNode = sel?.anchorNode;
        const offset = sel?.anchorOffset ?? 0;
        if (anchorNode && anchorNode.nodeType === 3) {
          const prevChar = (anchorNode.textContent ?? '').slice(Math.max(0, offset - 1), offset);
          allowSlash = prevChar === '' || /\s/u.test(prevChar);
        }
      } catch {
        allowSlash = true;
      }
      if (allowSlash) {
        setSlashQuery('');
        setSlashIndex(0);
        setSlashPos(computeSlashPos());
        setSlashOpen(true);
      }
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLDivElement>) {
    if (disabled) return;
    e.preventDefault();
    const plain = e.clipboardData?.getData('text/plain') ?? '';
    if (!plain) return;
    const htmlFrag = plain
      .replace(/\r\n?/gu, '\n')
      .split('\n')
      .map((line) => escapeHtmlBasic(line))
      .join('<br />');
    if (typeof document !== 'undefined' && typeof document.execCommand === 'function') {
      document.execCommand('insertHTML', false, htmlFrag);
      emitFromEditable();
    } else {
      onChange({ html: `${html || plainTextToComposeHtml(text)}${htmlFrag}`, text: `${text}${plain}` });
    }
  }

  const preventBlur = (e: React.MouseEvent<HTMLButtonElement>) => e.preventDefault();
  const richToolsDisabled = disabled || viewMode !== 'write' || editorFormat !== 'rich';

  return (
    <div className="fmail-rich-wrap" data-view={viewMode}>
      <div className="fmail-rich-toolbar" role="toolbar" aria-label="正文格式工具栏">
        <div className="fmail-rich-toolbar-group">
          <button type="button" className="fmail-rich-btn" aria-label="撤销" title="撤销" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('undo')}>
            <IconUndo size={13} />
          </button>
          <button type="button" className="fmail-rich-btn" aria-label="重做" title="重做" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('redo')}>
            <IconRedo size={13} />
          </button>
          <span className="fmail-rich-sep" aria-hidden="true" />
          <button type="button" className="fmail-rich-btn" aria-label="加粗" aria-pressed={activeFormats.bold} title="加粗 (⌘/Ctrl+B)" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('bold')}>
            <IconBold size={13} />
          </button>
          <button type="button" className="fmail-rich-btn" aria-label="斜体" aria-pressed={activeFormats.italic} title="斜体 (⌘/Ctrl+I)" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('italic')}>
            <IconItalic size={13} />
          </button>
          <button type="button" className="fmail-rich-btn" aria-label="下划线" aria-pressed={activeFormats.underline} title="下划线 (⌘/Ctrl+U)" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('underline')}>
            <IconUnderline size={13} />
          </button>
          <button type="button" className="fmail-rich-btn" aria-label="删除线" aria-pressed={activeFormats.strikeThrough} title="删除线" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('strikeThrough')}>
            <IconStrike size={13} />
          </button>
          <span className="fmail-rich-sep" aria-hidden="true" />
          <button type="button" className="fmail-rich-btn fmail-rich-btn-text" aria-label="二级标题" aria-pressed={activeFormats.h2} title="二级标题" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('formatBlock', 'h2')}>
            H2
          </button>
          <button type="button" className="fmail-rich-btn fmail-rich-btn-text" aria-label="三级标题" aria-pressed={activeFormats.h3} title="三级标题" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('formatBlock', 'h3')}>
            H3
          </button>
          <button type="button" className="fmail-rich-btn" aria-label="项目符号" aria-pressed={activeFormats.insertUnorderedList} title="项目符号" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('insertUnorderedList')}>
            <IconListBullet size={13} />
          </button>
          <button type="button" className="fmail-rich-btn" aria-label="编号列表" aria-pressed={activeFormats.insertOrderedList} title="编号列表" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('insertOrderedList')}>
            <IconListOrdered size={13} />
          </button>
          <button type="button" className="fmail-rich-btn" aria-label="引用块" aria-pressed={activeFormats.blockquote} title="引用块" disabled={richToolsDisabled} onMouseDown={preventBlur} onClick={() => runCommand('formatBlock', 'blockquote')}>
            <IconQuote size={13} />
          </button>
          <button
            ref={linkBtnRef}
            type="button"
            className="fmail-rich-btn"
            aria-label="插入超链接"
            aria-haspopup="dialog"
            aria-expanded={linkOpen}
            title="插入超链接 (⇧⌘/Ctrl+K)"
            disabled={richToolsDisabled}
            onMouseDown={preventBlur}
            onClick={() => {
              captureSelection();
              setMoreOpen(false);
              setLinkOpen((prev) => !prev);
            }}
          >
            <IconLink size={13} />
          </button>
          <button
            ref={moreBtnRef}
            type="button"
            className="fmail-rich-btn fmail-rich-btn-text"
            aria-label="更多格式选项"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            disabled={richToolsDisabled}
            onMouseDown={preventBlur}
            onClick={() => {
              captureSelection();
              setLinkOpen(false);
              setMoreOpen((prev) => !prev);
            }}
          >
            <span>更多</span>
            <IconChevronDown size={11} />
          </button>
        </div>

        <div className="fmail-rich-toolbar-group fmail-rich-toolbar-right">
          <button type="button" className="fmail-rich-pill-btn" disabled={disabled} onClick={onOpenTemplates}>
            <IconLayoutTemplate size={12} />
            <span>办公模板</span>
          </button>
          <button
            ref={snippetsTriggerRef}
            type="button"
            className="fmail-rich-pill-btn"
            disabled={disabled}
            aria-haspopup="dialog"
            aria-expanded={snippetsOpen}
            onClick={() => onOpenSnippets(snippetsTriggerRef)}
          >
            <IconMessageText size={12} />
            <span>常用语</span>
          </button>
          <button type="button" className="fmail-rich-pill-btn" disabled={disabled} onClick={onPickAttachments}>
            <IconPaperclip size={12} />
            <span>添加附件</span>
          </button>
          {onEditorFormatChange ? (
            <div className="fmail-workspace-tabs" role="group" aria-label="格式切换">
              <button
                type="button"
                className="fmail-workspace-tab"
                aria-pressed={editorFormat === 'rich'}
                data-active={editorFormat === 'rich' ? 'true' : 'false'}
                onClick={() => onEditorFormatChange('rich')}
              >
                富文本
              </button>
              <button
                type="button"
                className="fmail-workspace-tab"
                aria-pressed={editorFormat === 'plain'}
                data-active={editorFormat === 'plain' ? 'true' : 'false'}
                onClick={() => onEditorFormatChange('plain')}
              >
                纯文本
              </button>
            </div>
          ) : null}
          <div className="fmail-workspace-tabs" role="tablist" aria-label="正文编辑模式">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'write'}
              className="fmail-workspace-tab"
              data-active={viewMode === 'write' ? 'true' : 'false'}
              onClick={() => onViewModeChange('write')}
            >
              编辑
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'preview'}
              className="fmail-workspace-tab"
              data-active={viewMode === 'preview' ? 'true' : 'false'}
              onClick={() => onViewModeChange('preview')}
            >
              预览
            </button>
          </div>
          <button
            ref={shortcutsTriggerRef}
            type="button"
            className="fmail-rich-btn"
            aria-label="写邮件快捷键"
            aria-haspopup="dialog"
            aria-expanded={shortcutsOpen}
            title="写邮件快捷键"
            onClick={() => onToggleShortcuts(shortcutsTriggerRef)}
          >
            <IconKeyboard size={13} />
          </button>
        </div>
      </div>

      {moreOpen ? (
        <div
          ref={moreMenuRef}
          className="fmail-more-menu"
          style={moreStyle}
          data-placement={morePlacement}
          role="menu"
          aria-label="更多格式选项"
          onKeyDown={(e) => {
            if ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setMoreOpen(false);
              moreBtnRef.current?.focus?.();
            }
          }}
        >
          <button type="button" role="menuitem" className="fmail-more-option" onClick={() => { setMoreOpen(false); insertSnippetHtml('<code>代码片段</code>', '代码片段'); }}>
            <IconCode size={13} />
            <span>内联代码</span>
          </button>
          <button type="button" role="menuitem" className="fmail-more-option" onClick={() => { setMoreOpen(false); insertSnippetHtml('<pre><code>在此输入代码</code></pre><p><br /></p>', '在此输入代码'); }}>
            <IconCode size={13} />
            <span>代码块</span>
          </button>
          <button type="button" role="menuitem" className="fmail-more-option" onClick={() => { setMoreOpen(false); insertSnippetHtml('<div data-mail-block="callout" style="padding:8px 12px;border-left:3px solid;margin:8px 0;"><strong>提示：</strong>重点说明</div><p><br /></p>', '提示：重点说明'); }}>
            <IconQuote size={13} />
            <span>高光提示块</span>
          </button>
          <button type="button" role="menuitem" className="fmail-more-option" onClick={() => { setMoreOpen(false); insertSnippetHtml('<hr /><p><br /></p>', '---'); }}>
            <span>分割线</span>
          </button>
          <button type="button" role="menuitem" className="fmail-more-option" onClick={() => { setMoreOpen(false); runCommand('removeFormat'); }}>
            <span>清除格式</span>
          </button>
        </div>
      ) : null}

      {linkOpen ? (
        <div
          ref={linkMenuRef}
          className="fmail-rich-popover"
          style={linkStyle}
          data-placement={linkPlacement}
          role="dialog"
          aria-label="插入链接"
          onKeyDown={(e) => {
            if ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229) return;
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setLinkOpen(false);
              linkBtnRef.current?.focus?.();
            } else if (e.key === 'Enter' && (e.target as HTMLElement)?.tagName === 'INPUT') {
              e.preventDefault();
              handleApplyLink();
            }
          }}
        >
          <label className="fmail-rich-popover-label">
            <span>显示文字</span>
            <input type="text" className="fmail-input" value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} placeholder="如：查看评审文档" />
          </label>
          <label className="fmail-rich-popover-label">
            <span>网址</span>
            <input type="url" className="fmail-input" value={linkUrl} onChange={(e) => { setLinkUrl(e.target.value); setLinkError(''); }} placeholder="https://corp.example/..." />
          </label>
          {linkError ? <div className="fmail-field-error" role="alert">{linkError}</div> : null}
          <div className="fmail-rich-popover-actions">
            <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => setLinkOpen(false)}>取消</button>
            <button type="button" className="fmail-btn fmail-btn-compact" data-variant="primary" onClick={handleApplyLink}>插入</button>
          </div>
        </div>
      ) : null}

      {viewMode === 'write' ? (
        <div ref={stageRef} className="fmail-rich-stage">
          {editorFormat === 'plain' ? (
            <textarea
              className="fmail-compose-plain-textarea"
              aria-label="纯文本邮件正文"
              placeholder="输入纯文本邮件正文…"
              data-testid="fmail-compose-plain-editor"
              disabled={disabled}
              value={text}
              onChange={(e) => {
                const nextText = e.target.value;
                onChange({ text: nextText, html: '' });
              }}
            />
          ) : (
            <div
              ref={editableRef}
              className="fmail-rich-editable"
              contentEditable={!disabled}
              suppressContentEditableWarning
              role="textbox"
              aria-multiline="true"
              aria-label="邮件正文"
              data-placeholder="输入邮件正文，输入 / 可唤起快捷命令…"
              data-testid="fmail-compose-rich-editor"
              data-text={text}
              onInput={emitFromEditable}
              onPaste={handlePaste}
              onKeyDown={handleEditableKeyDown}
              onBlur={() => setSlashOpen(false)}
            />
          )}
          {slashOpen && editorFormat === 'rich' && slashItems.length > 0 ? (
            <div
              className="fmail-slash-menu"
              style={slashPos ? { top: `${slashPos.top}px`, left: `${slashPos.left}px`, bottom: 'auto' } : undefined}
              role="menu"
              aria-label="命令菜单"
              data-testid="fmail-slash-menu"
            >
              {slashItems.map((item, idx) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  className="fmail-slash-item"
                  data-active={idx === slashIndex ? 'true' : 'false'}
                  onMouseDown={preventBlur}
                  onClick={() => runSlashAction(item.id)}
                >
                  <span className="fmail-slash-title">{item.title}</span>
                  <span className="fmail-slash-desc">{item.desc}</span>
                </button>
              ))}
            </div>
          ) : null}
          {signatureText && onToggleSignature ? (
            <div className="fmail-rich-sig-bar">
              <label className="fmail-compose-sig-toggle">
                <input
                  type="checkbox"
                  checked={includeSignature}
                  onChange={(e) => onToggleSignature(e.target.checked)}
                />
                <span>附带签名</span>
              </label>
              {includeSignature ? (
                <span className="fmail-rich-sig-preview" title={signatureText}>
                  预览：{signatureText.replace(/\s+/gu, ' ').slice(0, 64)}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
