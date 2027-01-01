import * as React from 'react';
import {
  FALLBACK_BUILTIN_TEMPLATES,
  resolveTemplateCategory,
  TEMPLATE_CATEGORY_LABELS,
} from './compose-helpers.ts';
import { IconLayoutTemplate, IconX } from './icons.tsx';
import { useAnimatedPresence } from './use-animated-presence.ts';
import { useModalFocus } from './use-modal-focus.ts';
import type { MailSharedStore, MailTemplateItem } from './types.ts';

export interface ComposeTemplateGalleryProps {
  open: boolean;
  builtinTemplates: MailTemplateItem[];
  customTemplates: MailTemplateItem[];
  currentText: string;
  currentSubject?: string;
  includeSignature?: boolean;
  fromAddress?: string;
  store: MailSharedStore;
  onClose: () => void;
  initialTemplateId?: string;
  onApply: (choice: {
    templateId: string;
    templateName: string;
    mode: 'insert' | 'replace';
    replaceText: string;
    insertText: string;
    subjectPrefix: string;
  }) => void;
  onManageTemplates?: () => void;
}

const CATEGORIES = ['all', 'office', 'notice', 'minutes', 'business', 'custom'] as const;

export function ComposeTemplateGallery({
  open,
  builtinTemplates,
  customTemplates,
  currentText,
  currentSubject = '',
  includeSignature = false,
  fromAddress = '',
  store,
  onClose,
  initialTemplateId = '',
  onApply,
  onManageTemplates,
}: ComposeTemplateGalleryProps) {
  const [category, setCategory] = React.useState<(typeof CATEGORIES)[number]>('all');
  const [selectedId, setSelectedId] = React.useState<string>('');
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [previewData, setPreviewData] = React.useState<{
    templateId: string;
    templateName: string;
    replaceText: string;
    insertText: string;
    subjectPrefix: string;
  } | null>(null);
  const [previewError, setPreviewError] = React.useState('');
  const backdropRef = React.useRef<HTMLDivElement | null>(null);
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const closeRef = React.useRef<HTMLButtonElement | null>(null);
  const reqSeqRef = React.useRef(0);
  const appliedInitialRef = React.useRef(false);
  const presence = useAnimatedPresence(open, { exitMs: 110, elementRef: backdropRef });

  useModalFocus(open, dialogRef, closeRef, onClose);

  const allTemplates = React.useMemo<MailTemplateItem[]>(() => {
    const builtins = builtinTemplates.length > 0 ? builtinTemplates : FALLBACK_BUILTIN_TEMPLATES;
    return [...builtins, ...customTemplates];
  }, [builtinTemplates, customTemplates]);

  const filtered = React.useMemo(() => {
    if (category === 'all') return allTemplates;
    return allTemplates.filter((tpl) => resolveTemplateCategory(tpl) === category);
  }, [allTemplates, category]);

  React.useEffect(() => {
    if (!open) {
      appliedInitialRef.current = false;
      return;
    }
    if (!appliedInitialRef.current && initialTemplateId && allTemplates.some((t) => t.id === initialTemplateId)) {
      appliedInitialRef.current = true;
      setCategory('all');
      setSelectedId(initialTemplateId);
      return;
    }
    if (!selectedId || !filtered.some((t) => t.id === selectedId)) {
      setSelectedId(filtered[0]?.id ?? allTemplates[0]?.id ?? '');
    }
  }, [allTemplates, filtered, initialTemplateId, open, selectedId]);

  React.useEffect(() => {
    if (!open || !selectedId) return undefined;
    const target = allTemplates.find((t) => t.id === selectedId);
    if (!target) return undefined;
    const seq = ++reqSeqRef.current;
    setPreviewLoading(true);
    setPreviewError('');
    void store.apiFetch<{
      text?: string;
      replaceText?: string;
      insertText?: string;
      templateId?: string;
      subjectPrefix?: string;
    }>('/templates/apply', {
      method: 'POST',
      body: JSON.stringify({
        templateId: selectedId,
        text: currentText,
        includeSignature,
        mode: 'preview',
        context: { sender: fromAddress, ...(currentSubject ? { subject: currentSubject } : {}) },
      }),
    }).then((res) => {
      if (seq !== reqSeqRef.current) return;
      if (res.ok) {
        const replaceText = typeof res.data.replaceText === 'string' ? res.data.replaceText : String(res.data.text ?? '');
        const insertText = typeof res.data.insertText === 'string' ? res.data.insertText : '';
        setPreviewData({
          templateId: selectedId,
          templateName: target.name,
          replaceText,
          insertText,
          subjectPrefix: String(res.data.subjectPrefix ?? ''),
        });
      } else {
        setPreviewError('暂时无法加载模板预览，请稍后重试。');
        setPreviewData(null);
      }
    }).catch(() => {
      if (seq !== reqSeqRef.current) return;
      setPreviewError('暂时无法加载模板预览，请检查网络后重试。');
      setPreviewData(null);
    }).finally(() => {
      if (seq === reqSeqRef.current) setPreviewLoading(false);
    });
    return undefined;
  }, [allTemplates, currentSubject, currentText, fromAddress, includeSignature, open, selectedId, store]);

  if (!presence.mounted) return null;

  const activeTemplate = allTemplates.find((t) => t.id === selectedId) ?? null;

  return (
    <div
      ref={backdropRef}
      className="fmail-modal-backdrop"
      data-motion={presence.phase}
      role="dialog"
      aria-modal="true"
      aria-label="办公模板画廊"
      data-testid="fmail-template-gallery"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div ref={dialogRef} tabIndex={-1} className="fmail-modal fmail-tpl-gallery-modal" data-motion={presence.phase}>
        <div className="fmail-modal-head">
          <div className="fmail-lightbox-title-group">
            <h3 className="fmail-title fmail-title-brand">
              <IconLayoutTemplate size={15} />
              <span>办公模板画廊</span>
            </h3>
            <span className="fmail-attachment-meta">选择预设版式快速起草，支持插入片段或替换正文</span>
          </div>
          <div className="fmail-topbar-right">
            {onManageTemplates ? (
              <button
                type="button"
                className="fmail-btn fmail-btn-compact"
                onClick={() => {
                  onClose();
                  onManageTemplates();
                }}
              >
                管理模板
              </button>
            ) : null}
            <button ref={closeRef} type="button" className="fmail-btn fmail-btn-compact fmail-btn-icon" aria-label="关闭模板画廊" onClick={onClose}>
              <IconX size={14} />
            </button>
          </div>
        </div>

        <div className="fmail-modal-body fmail-tpl-gallery-body">
          <div className="fmail-tpl-cats" role="tablist" aria-label="模板分类">
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={category === cat}
                className="fmail-filter-pill"
                data-active={category === cat ? 'true' : 'false'}
                onClick={() => setCategory(cat)}
              >
                {TEMPLATE_CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>

          <div className="fmail-tpl-split">
            <div className="fmail-tpl-grid" role="listbox" aria-label="可选模板">
              {filtered.length === 0 ? (
                <div className="fmail-empty-copy">当前分类暂无模板</div>
              ) : filtered.map((tpl) => {
                const cat = resolveTemplateCategory(tpl);
                const selected = tpl.id === selectedId;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="fmail-tpl-card"
                    data-selected={selected ? 'true' : 'false'}
                    onClick={() => setSelectedId(tpl.id)}
                  >
                    <div className="fmail-tpl-card-head">
                      <span className="fmail-tpl-card-title">{tpl.name}</span>
                      <span className="fmail-tpl-cat-badge">{TEMPLATE_CATEGORY_LABELS[cat] ?? '办公'}</span>
                    </div>
                    <span className="fmail-tpl-card-desc">{tpl.description || '自定义办公邮件模板'}</span>
                  </button>
                );
              })}
            </div>

            <div className="fmail-tpl-preview-pane">
              <div className="fmail-tpl-preview-head">
                <strong>{activeTemplate?.name ?? '模板预览'}</strong>
                {activeTemplate?.subjectPrefix ? (
                  <span className="fmail-tpl-cat-badge">前缀 {activeTemplate.subjectPrefix}</span>
                ) : null}
              </div>
              {previewLoading ? (
                <div className="fmail-empty-copy">正在生成预览…</div>
              ) : previewError ? (
                <div className="fmail-danger-note" role="alert">{previewError}</div>
              ) : previewData ? (
                <pre className="fmail-tpl-preview-pre">{previewData.replaceText || previewData.insertText}</pre>
              ) : (
                <div className="fmail-empty-copy">选择左侧模板以查看预览</div>
              )}
            </div>
          </div>
        </div>

        <div className="fmail-modal-foot">
          <button type="button" className="fmail-btn" onClick={onClose}>取消</button>
          <button
            type="button"
            className="fmail-btn"
            data-variant="accent"
            disabled={!previewData || previewLoading || !previewData.insertText}
            onClick={() => {
              if (!previewData) return;
              onApply({ ...previewData, mode: 'insert' });
              onClose();
            }}
          >
            插入片段
          </button>
          <button
            type="button"
            className="fmail-btn"
            data-variant="primary"
            disabled={!previewData || previewLoading}
            onClick={() => {
              if (!previewData) return;
              onApply({ ...previewData, mode: 'replace' });
              onClose();
            }}
          >
            替换正文
          </button>
        </div>
      </div>
    </div>
  );
}
