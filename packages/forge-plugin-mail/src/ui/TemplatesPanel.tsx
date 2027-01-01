import * as React from 'react';
import { IconFileTemplate, IconPlus } from './icons.tsx';
import { useInlineConfirm } from './use-inline-confirm.ts';
import type { MailSharedStore, MailTemplateItem } from './types.ts';

export interface TemplatesPanelProps {
  store: MailSharedStore;
  onOpenSettings?: () => void;
  onTryTemplateInCompose?: (draft: { subjectPrefix: string; text: string }) => void;
  currentMailSubject?: string;
  currentMailSender?: string;
}

function previewPlaceholders(raw: string, senderEmail: string, subject = '', allowSampleSubject = true): string {
  const cstDate = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const resolvedSubject = subject || (allowSampleSubject ? '当前邮件主题示例' : '');
  return raw
    .replace(/\{\{\s*(?:date|日期)\s*\}\}/gu, cstDate)
    .replace(/\{\{\s*(?:sender|发件人)\s*\}\}/gu, senderEmail || '发件人')
    .replace(/\{\{\s*(?:subject|主题)\s*\}\}/gu, resolvedSubject);
}

export function TemplatesPanel({ store, onOpenSettings, onTryTemplateInCompose, currentMailSubject, currentMailSender }: TemplatesPanelProps) {
  const [builtin, setBuiltin] = React.useState<MailTemplateItem[]>([]);
  const [custom, setCustom] = React.useState<MailTemplateItem[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [subjectPrefix, setSubjectPrefix] = React.useState('');
  const [bodyTemplate, setBodyTemplate] = React.useState('');
  const [editing, setEditing] = React.useState<MailTemplateItem | null>(null);
  const [expandedBuiltinId, setExpandedBuiltinId] = React.useState<string | null>(null);
  const confirmDelete = useInlineConfirm<string>(6000);
  const [busy, setBusy] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const formRef = React.useRef<HTMLFormElement | null>(null);

  const guardImeEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229)) {
      e.preventDefault();
    }
  };

  const bodyRef = React.useRef<HTMLTextAreaElement | null>(null);
  const senderLabel = currentMailSender || store.getSnapshot?.().bootstrap?.auth?.email || '';

  const loadTemplates = React.useCallback(async () => {
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<{
        templates?: Array<{ id: string; name: string; description: string }>;
        builtin?: MailTemplateItem[];
        custom?: MailTemplateItem[];
      }>('/templates');
      if (res.ok) {
        setBuiltin(res.data.builtin ?? (res.data.templates ?? []).map((t) => ({ ...t, source: 'builtin' as const })));
        setCustom(res.data.custom ?? []);
      } else {
        setErrorText('加载模板列表失败');
      }
    } finally {
      setLoading(false);
    }
  }, [store]);

  React.useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const resetForm = () => {
    setEditing(null);
    setName('');
    setDescription('');
    setSubjectPrefix('');
    setBodyTemplate('');
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!name.trim() || !bodyTemplate.trim()) {
      setErrorText('请填写模板名称与正文内容');
      return;
    }
    if (bodyTemplate.length > 16384) {
      setErrorText('模板正文超出 16384 字符上限');
      return;
    }
    setBusy(true);
    setErrorText('');
    try {
      const payload = {
        name: name.trim(),
        description: description.trim(),
        category: 'custom',
        subjectPrefix: subjectPrefix.trim(),
        bodyTemplate,
      };
      const res = editing
        ? await store.apiFetch<MailTemplateItem>(`/templates/${encodeURIComponent(editing.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ expectedVersion: editing.version ?? 1, ...payload }),
          })
        : await store.apiFetch<MailTemplateItem>('/templates', {
            method: 'POST',
            body: JSON.stringify(payload),
          });
      if (res.ok) {
        resetForm();
        await loadTemplates();
        store.announce(editing ? '已更新自定义模板' : '已创建自定义模板');
      } else {
        setErrorText(res.code === 'STALE_REVISION' ? '模板已在别处修改，请刷新重试' : '保存模板失败，请检查输入');
      }
    } catch {
      setErrorText('保存模板失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch(`/templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        confirmDelete.disarm();
        if (editing?.id === id) resetForm();
        await loadTemplates();
        store.announce('已删除自定义模板');
      } else {
        setErrorText('删除模板失败');
      }
    } catch {
      setErrorText('删除模板失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const insertVariable = (token: string) => {
    const el = bodyRef.current;
    if (el && typeof el.selectionStart === 'number' && typeof el.selectionEnd === 'number') {
      const start = el.selectionStart;
      const end = el.selectionEnd;
      const nextPos = start + token.length;
      setBodyTemplate((prev) => `${prev.slice(0, start)}${token}${prev.slice(end)}`);
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => {
          el.focus?.();
          el.setSelectionRange?.(nextPos, nextPos);
        });
      }
      return;
    }
    setBodyTemplate((prev) => `${prev}${token}`);
  };

  return (
    <section className="fmail-wb-card" data-testid="fmail-templates-panel">
      <div className="fmail-wb-card-head">
        <div>
          <h3 className="fmail-wb-card-title fmail-wb-card-title-row">
            <IconFileTemplate size={15} />
            <span>办公模板管理</span>
          </h3>
          <p className="fmail-wb-item-meta">点击下方变量标签即可插入，写信时一键套用且不会重复叠加签名。</p>
        </div>
        {onOpenSettings ? (
          <button type="button" className="fmail-inline-link" onClick={onOpenSettings}>
            前往「设置 → 小原邮件」编辑个人签名
          </button>
        ) : null}
      </div>

      <div className="fmail-list-filter-pills" role="group" aria-label="快捷插入模板变量">
        <span className="fmail-wb-item-meta">插入变量：</span>
        {(['{{发件人}}', '{{日期}}', '{{主题}}'] as const).map((token) => (
          <button
            key={token}
            type="button"
            className="fmail-prio-chip"
            onClick={() => insertVariable(token)}
          >
            {token}
          </button>
        ))}
      </div>

      <form ref={formRef} className="fmail-wb-form fmail-wb-edit-form" onSubmit={(e) => void handleSubmit(e)}>
        <div className="fmail-wb-form">
          <input
            className="fmail-wb-input fmail-tpl-input"
            aria-label="模板名称"
            placeholder="模板名称（如：项目周报）"
            maxLength={60}
            value={name}
            onKeyDown={guardImeEnter}
            onChange={(e) => setName(e.target.value)}
          />
          <input
            className="fmail-wb-input fmail-tpl-input"
            aria-label="主题前缀"
            placeholder="主题前缀（可选）"
            maxLength={40}
            value={subjectPrefix}
            onKeyDown={guardImeEnter}
            onChange={(e) => setSubjectPrefix(e.target.value)}
          />
          <input
            className="fmail-wb-input fmail-tpl-input"
            aria-label="模板说明"
            placeholder="模板说明（可选）"
            maxLength={160}
            value={description}
            onKeyDown={guardImeEnter}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <div className="fmail-tpl-split">
          <div className="fmail-tpl-editor-col">
            <span className="fmail-wb-item-meta">模板原文</span>
            <textarea
              ref={bodyRef}
              className="fmail-wb-textarea"
              aria-label="模板正文"
              placeholder="例如：各位好，以下是 {{日期}} 关于「{{主题}}」的进展同步（{{发件人}}）："
              maxLength={16384}
              value={bodyTemplate}
              onChange={(e) => setBodyTemplate(e.target.value)}
            />
            <span className="fmail-wb-item-meta">在写信抽屉输入 / 后选择「办公模板画廊」即可套用</span>
          </div>
          <div className="fmail-tpl-preview" data-testid="fmail-tpl-live-preview" aria-label="占位符实时预览">
            <span className="fmail-wb-item-meta">实时预览（当前邮件）</span>
            {subjectPrefix.trim() ? (
              <div className="fmail-tpl-preview-subject">主题前缀：{subjectPrefix.trim()}</div>
            ) : null}
            {bodyTemplate.trim() ? (
              <pre className="fmail-tpl-preview-body">{previewPlaceholders(bodyTemplate, senderLabel, currentMailSubject, true)}</pre>
            ) : (
              <span className="fmail-wb-item-meta">输入正文或点击上方变量标签，实时预览替换效果</span>
            )}
          </div>
        </div>
        <div className="fmail-batch-actions">
          <button type="submit" className="fmail-btn" data-variant="accent" disabled={busy}>
            {!editing ? <IconPlus size={13} /> : null}
            <span>{editing ? '保存修改' : '新建模板'}</span>
          </button>
          {onTryTemplateInCompose && bodyTemplate.trim() ? (
            <button
              type="button"
              className="fmail-btn"
              onClick={() => onTryTemplateInCompose({
                subjectPrefix: subjectPrefix.trim(),
                text: previewPlaceholders(bodyTemplate, senderLabel, currentMailSubject, false),
              })}
            >
              在写信抽屉中试用
            </button>
          ) : null}
          {editing ? (
            <button type="button" className="fmail-btn" onClick={resetForm}>取消编辑</button>
          ) : null}
        </div>
      </form>

      {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

      {loading && builtin.length === 0 && custom.length === 0 ? (
        <div className="fmail-wb-loading" aria-busy="true" aria-label="正在加载模板">
          <div className="fmail-skeleton-line fmail-skeleton-md" />
          <div className="fmail-skeleton-line fmail-skeleton-sm" />
        </div>
      ) : (
        <>
          <div className="fmail-wb-section">
            <h4 className="fmail-wb-card-title">自定义模板（{custom.length}）</h4>
            {custom.length === 0 ? (
              <p className="fmail-wb-item-meta">尚未创建自定义模板。</p>
            ) : (
              <ul className="fmail-wb-list" role="list">
                {custom.map((tpl) => (
                  <li key={tpl.id} className="fmail-wb-item">
                    <div className="fmail-wb-item-main">
                      <span className="fmail-wb-item-title">
                        {tpl.name}{' '}
                        {tpl.subjectPrefix ? <span className="fmail-badge">{tpl.subjectPrefix}</span> : null}
                      </span>
                      <span className="fmail-wb-item-meta">{tpl.description || (tpl.bodyTemplate ?? '').slice(0, 80)}</span>
                    </div>
                    <div className="fmail-batch-actions">
                      {onTryTemplateInCompose && tpl.bodyTemplate ? (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          onClick={() => onTryTemplateInCompose({
                            subjectPrefix: tpl.subjectPrefix ?? '',
                            text: previewPlaceholders(tpl.bodyTemplate ?? '', senderLabel, currentMailSubject, false),
                          })}
                        >
                          在写信抽屉中试用
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        disabled={busy}
                        onClick={() => {
                          setEditing(tpl);
                          setName(tpl.name);
                          setDescription(tpl.description ?? '');
                          setSubjectPrefix(tpl.subjectPrefix ?? '');
                          setBodyTemplate(tpl.bodyTemplate ?? '');
                          confirmDelete.disarm();
                          formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                        }}
                      >
                        编辑
                      </button>
                      {confirmDelete.isArmed(tpl.id) ? (
                        <>
                          <button
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            data-variant="danger"
                            disabled={busy}
                            onClick={() => void handleDelete(tpl.id)}
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            onClick={() => confirmDelete.disarm()}
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          disabled={busy}
                          onClick={() => confirmDelete.arm(tpl.id)}
                        >
                          删除
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="fmail-wb-section">
            <h4 className="fmail-wb-card-title">内置模板（只读 · {builtin.length}）</h4>
            <ul className="fmail-wb-list" role="list">
              {builtin.map((tpl) => {
                const isExpanded = expandedBuiltinId === tpl.id;
                return (
                <li key={tpl.id} className="fmail-wb-item">
                  <div className="fmail-wb-item-main">
                    <span className="fmail-wb-item-title">
                      {tpl.name}{' '}
                      <span className="fmail-badge">内置</span>
                    </span>
                    <span className="fmail-wb-item-meta">{tpl.description}</span>
                    {isExpanded && tpl.bodyTemplate ? (
                      <pre className="fmail-tpl-preview-body">{previewPlaceholders(tpl.bodyTemplate, senderLabel, currentMailSubject, true)}</pre>
                    ) : null}
                  </div>
                  <div className="fmail-batch-actions">
                    {tpl.bodyTemplate ? (
                      <>
                        {onTryTemplateInCompose ? (
                          <button
                            type="button"
                            className="fmail-btn fmail-btn-compact"
                            onClick={() => onTryTemplateInCompose({
                              subjectPrefix: tpl.subjectPrefix ?? '',
                              text: previewPlaceholders(tpl.bodyTemplate ?? '', senderLabel, currentMailSubject, false),
                            })}
                          >
                            在写信抽屉中试用
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          onClick={() => setExpandedBuiltinId((prev) => (prev === tpl.id ? null : tpl.id))}
                        >
                          {isExpanded ? '收起预览' : '预览'}
                        </button>
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          disabled={busy}
                          onClick={() => {
                            setEditing(null);
                            setName(`${tpl.name}（副本）`.slice(0, 60));
                            setDescription(tpl.description ?? '');
                            setSubjectPrefix(tpl.subjectPrefix ?? '');
                            setBodyTemplate(tpl.bodyTemplate ?? '');
                            formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
                            store.announce('已填入新建表单，可修改后保存为自定义模板');
                          }}
                        >
                          复制为自定义
                        </button>
                      </>
                    ) : null}
                  </div>
                </li>
                );
              })}
            </ul>
          </div>
        </>
      )}
    </section>
  );
}
