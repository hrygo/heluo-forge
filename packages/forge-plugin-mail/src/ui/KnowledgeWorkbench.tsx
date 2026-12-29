import * as React from 'react';
import { IconBookRules, IconCard, IconPlus } from './icons.tsx';
import { PriorityRulesPanel } from './PriorityRulesPanel.tsx';
import { TemplatesPanel } from './TemplatesPanel.tsx';
import { useInlineConfirm } from './use-inline-confirm.ts';
import type { MailSharedStore } from './types.ts';

interface KnowledgeCard {
  id: string;
  kind: 'fact' | 'decision' | 'contact_note' | 'process' | 'summary';
  title: string;
  summary: string;
  tags: string[];
  sourceMessageId?: string | null;
  sourceFolderId?: string | null;
  status: 'draft' | 'confirmed' | 'archived';
  version: number;
}

const KNOWLEDGE_KIND_LABEL: Record<KnowledgeCard['kind'], string> = {
  summary: '摘要',
  decision: '决策',
  fact: '事实',
  process: '流程',
  contact_note: '联系人备注',
};

export interface KnowledgeWorkbenchProps {
  store: MailSharedStore;
  initialSubTab?: 'knowledge' | 'rules' | 'templates';
  onOpenMessage?: (folderId: string, messageId: string) => void;
  onOpenSettings?: () => void;
}

export function KnowledgeWorkbench({ store, initialSubTab, onOpenMessage, onOpenSettings }: KnowledgeWorkbenchProps) {
  const mapSubTab = (t?: 'knowledge' | 'rules' | 'templates'): 'cards' | 'rules' | 'templates' => (
    t === 'rules' ? 'rules' : t === 'templates' ? 'templates' : 'cards'
  );
  const [subTab, setSubTab] = React.useState<'cards' | 'rules' | 'templates'>(() => mapSubTab(initialSubTab));
  const [cards, setCards] = React.useState<KnowledgeCard[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [statusFilter, setStatusFilter] = React.useState<'active' | 'all' | KnowledgeCard['status']>('active');
  const [kindFilter, setKindFilter] = React.useState<'all' | KnowledgeCard['kind']>('all');
  const [keywordFilter, setKeywordFilter] = React.useState('');
  const [title, setTitle] = React.useState('');
  const [summary, setSummary] = React.useState('');
  const [kind, setKind] = React.useState<KnowledgeCard['kind']>('summary');
  const [tagsRaw, setTagsRaw] = React.useState('');
  const [editingCard, setEditingCard] = React.useState<KnowledgeCard | null>(null);
  const [editKind, setEditKind] = React.useState<KnowledgeCard['kind']>('summary');
  const [editTitle, setEditTitle] = React.useState('');
  const [editSummary, setEditSummary] = React.useState('');
  const [editTagsRaw, setEditTagsRaw] = React.useState('');
  const confirmDelete = useInlineConfirm<string>(6000);
  const [busy, setBusy] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');

  React.useEffect(() => {
    if (initialSubTab) setSubTab(mapSubTab(initialSubTab));
  }, [initialSubTab]);

  const guardImeEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229)) {
      e.preventDefault();
    }
  };

  const loadCards = React.useCallback(async () => {
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<{ items: KnowledgeCard[] }>('/knowledge');
      if (res.ok) setCards(res.data.items);
      else setErrorText('加载知识卡片失败');
    } finally {
      setLoading(false);
    }
  }, [store]);

  React.useEffect(() => {
    if (subTab === 'cards') void loadCards();
  }, [loadCards, subTab]);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !summary.trim()) {
      setErrorText('请填写标题与摘要内容');
      return;
    }
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<KnowledgeCard>('/knowledge', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          title: title.trim(),
          summary: summary.trim(),
          tags: tagsRaw.split(/[,，]/u).map((t) => t.trim()).filter(Boolean),
        }),
      });
      if (res.ok) {
        setTitle('');
        setSummary('');
        setTagsRaw('');
        await loadCards();
        store.announce('已新建知识卡片草稿');
      } else {
        setErrorText('创建知识卡片失败');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editingCard) return;
    if (!editTitle.trim() || !editSummary.trim()) {
      setErrorText('请填写标题与摘要内容');
      return;
    }
    setBusy(true);
    setErrorText('');
    try {
      const wasConfirmed = editingCard.status === 'confirmed';
      const res = await store.apiFetch<KnowledgeCard>(`/knowledge/${encodeURIComponent(editingCard.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: editingCard.version,
          kind: editKind,
          title: editTitle.trim(),
          summary: editSummary.trim(),
          tags: editTagsRaw.split(/[,，]/u).map((t) => t.trim()).filter(Boolean),
        }),
      });
      if (res.ok) {
        setEditingCard(null);
        await loadCards();
        store.announce(wasConfirmed ? '已保存修改并退回草稿，重新确认后进入检索' : '已保存卡片修改');
      } else {
        setErrorText(res.code === 'STALE_REVISION' ? '卡片已在别处更新，请刷新重试' : '保存修改失败');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleTransition = async (card: KnowledgeCard, action: 'confirm' | 'archive') => {
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: card.version }),
      });
      if (res.ok) {
        await loadCards();
        store.announce(action === 'archive' ? '已归档知识卡片，可在「已归档」筛选下恢复或删除' : '已确认知识卡片');
      } else {
        setErrorText('更新知识状态失败，请刷新重试');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async (card: KnowledgeCard, targetStatus: 'draft' | 'confirmed') => {
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}/restore`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: card.version, targetStatus }),
      });
      if (res.ok) {
        await loadCards();
        store.announce(targetStatus === 'confirmed' ? '已恢复并确认知识卡片' : '已恢复为草稿');
      } else {
        setErrorText('恢复知识卡片失败，请刷新重试');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (card: KnowledgeCard) => {
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}?expectedVersion=${encodeURIComponent(String(card.version))}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        confirmDelete.disarm();
        await loadCards();
        store.announce('已删除知识卡片');
      } else {
        setErrorText('删除知识卡片失败，请刷新重试');
      }
    } finally {
      setBusy(false);
    }
  };

  const beginEdit = (card: KnowledgeCard) => {
    setEditingCard(card);
    setEditKind(card.kind);
    setEditTitle(card.title);
    setEditSummary(card.summary);
    setEditTagsRaw(card.tags.join(', '));
    setErrorText('');
  };

  return (
    <div className="fmail-wb-scroll" data-testid="fmail-knowledge-workbench">
      <div className="fmail-wb-inner">
        <header className="fmail-page-header">
          <div className="fmail-page-header-left">
            <span className="fmail-page-icon" aria-hidden="true"><IconBookRules size={18} /></span>
            <div className="fmail-page-title-group">
              <h3 className="fmail-page-title">知识与规则</h3>
              <p className="fmail-page-subtitle">管理邮件知识卡片、优先级分诊规则与可复用办公模板</p>
            </div>
          </div>
          <div className="fmail-page-header-actions">
            <div className="fmail-workspace-tabs" role="tablist" aria-label="知识与规则切换">
              <button
                type="button"
                role="tab"
                aria-selected={subTab === 'cards'}
                className="fmail-workspace-tab"
                data-active={subTab === 'cards' ? 'true' : 'false'}
                onClick={() => setSubTab('cards')}
              >
                知识卡片
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subTab === 'rules'}
                className="fmail-workspace-tab"
                data-active={subTab === 'rules' ? 'true' : 'false'}
                onClick={() => setSubTab('rules')}
              >
                优先级规则
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subTab === 'templates'}
                className="fmail-workspace-tab"
                data-active={subTab === 'templates' ? 'true' : 'false'}
                onClick={() => setSubTab('templates')}
              >
                办公模板
              </button>
            </div>
          </div>
        </header>

        {subTab === 'rules' ? (
          <PriorityRulesPanel store={store} />
        ) : subTab === 'templates' ? (
          <TemplatesPanel store={store} onOpenSettings={onOpenSettings} />
        ) : (
          <section className="fmail-wb-card">
            <div className="fmail-wb-card-head">
              <div>
                <h3 className="fmail-wb-card-title fmail-wb-card-title-row">
                  <IconCard size={15} />
                  <span>邮件知识卡片</span>
                </h3>
                <p className="fmail-wb-item-meta">知识卡片经确认后，方可被对话检索引用；编辑已确认卡片将退回草稿。已归档卡片保留在本机，可在「已归档」筛选下恢复或删除。</p>
              </div>
              <div className="fmail-batch-actions">
                <input
                  type="search"
                  className="fmail-wb-input"
                  aria-label="关键词筛选知识"
                  placeholder="筛选标题/摘要/标签"
                  value={keywordFilter}
                  onKeyDown={guardImeEnter}
                  onChange={(e) => setKeywordFilter(e.target.value)}
                />
                <select
                  className="fmail-wb-select"
                  aria-label="筛选知识状态"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as 'active' | 'all' | KnowledgeCard['status'])}
                >
                  <option value="active">草稿与已确认</option>
                  <option value="all">全部状态</option>
                  <option value="draft">草稿</option>
                  <option value="confirmed">已确认</option>
                  <option value="archived">已归档</option>
                </select>
                <select
                  className="fmail-wb-select"
                  aria-label="筛选知识类型"
                  value={kindFilter}
                  onChange={(e) => setKindFilter(e.target.value as 'all' | KnowledgeCard['kind'])}
                >
                  <option value="all">全部类型</option>
                  <option value="summary">摘要</option>
                  <option value="decision">决策</option>
                  <option value="fact">事实</option>
                  <option value="process">流程</option>
                  <option value="contact_note">联系人备注</option>
                </select>
              </div>
            </div>

            <form className="fmail-wb-form fmail-wb-edit-form" onSubmit={(e) => void handleCreate(e)}>
              <div className="fmail-form-row-stretch">
                <select className="fmail-wb-select" aria-label="知识类型" value={kind} onChange={(e) => setKind(e.target.value as KnowledgeCard['kind'])}>
                  <option value="summary">摘要</option>
                  <option value="decision">决策</option>
                  <option value="fact">事实</option>
                  <option value="process">流程</option>
                  <option value="contact_note">联系人备注</option>
                </select>
                <input className="fmail-wb-input fmail-wb-grow" placeholder="卡片标题" aria-label="卡片标题" maxLength={160} value={title} onKeyDown={guardImeEnter} onChange={(e) => setTitle(e.target.value)} />
                <input className="fmail-wb-input fmail-wb-grow" placeholder="标签（逗号分隔）" aria-label="标签" value={tagsRaw} onKeyDown={guardImeEnter} onChange={(e) => setTagsRaw(e.target.value)} />
              </div>
              <textarea className="fmail-wb-textarea" placeholder="核心结论或背景摘要…" aria-label="核心摘要" maxLength={4000} value={summary} onChange={(e) => setSummary(e.target.value)} />
              <div className="fmail-batch-actions">
                <button type="submit" className="fmail-btn" data-variant="accent" disabled={busy}>
                  <IconPlus size={13} />
                  <span>新建草稿</span>
                </button>
              </div>
            </form>

            {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

            {loading && cards.length === 0 ? (
              <div className="fmail-wb-loading" aria-busy="true" aria-label="正在加载知识卡片">
                <div className="fmail-skeleton-line fmail-skeleton-md" />
                <div className="fmail-skeleton-line fmail-skeleton-sm" />
              </div>
            ) : (() => {
              const kw = keywordFilter.trim().toLowerCase();
              const visibleCards = cards.filter((c) => {
                const statusMatch = statusFilter === 'all'
                  ? true
                  : statusFilter === 'active'
                    ? c.status !== 'archived'
                    : c.status === statusFilter;
                const kindMatch = kindFilter === 'all' || c.kind === kindFilter;
                const kwMatch = !kw
                  || c.title.toLowerCase().includes(kw)
                  || c.summary.toLowerCase().includes(kw)
                  || c.tags.some((t) => t.toLowerCase().includes(kw));
                return statusMatch && kindMatch && kwMatch;
              });
              if (visibleCards.length === 0) {
                return (
                  <div className="fmail-wb-empty">
                    <IconCard size={26} className="fmail-empty-icon" />
                    <span>{cards.length === 0 ? '尚未沉淀知识卡片' : '当前筛选条件下无匹配卡片'}</span>
                  </div>
                );
              }
              return (
              <ul className="fmail-wb-list" role="list">
                {visibleCards.map((card) => (
                  <li key={card.id} className="fmail-wb-item">
                    {editingCard?.id === card.id ? (
                      <form className="fmail-wb-form fmail-wb-edit-form" onSubmit={(e) => void handleSaveEdit(e)}>
                        <div className="fmail-form-row-stretch">
                          <select
                            className="fmail-wb-select"
                            aria-label="编辑知识类型"
                            value={editKind}
                            onChange={(e) => setEditKind(e.target.value as KnowledgeCard['kind'])}
                          >
                            <option value="summary">摘要</option>
                            <option value="decision">决策</option>
                            <option value="fact">事实</option>
                            <option value="process">流程</option>
                            <option value="contact_note">联系人备注</option>
                          </select>
                          <input className="fmail-wb-input fmail-wb-grow" aria-label="编辑标题" maxLength={160} value={editTitle} onKeyDown={guardImeEnter} onChange={(e) => setEditTitle(e.target.value)} />
                          <input className="fmail-wb-input fmail-wb-grow" aria-label="编辑标签" value={editTagsRaw} onKeyDown={guardImeEnter} onChange={(e) => setEditTagsRaw(e.target.value)} />
                        </div>
                        <textarea className="fmail-wb-textarea" aria-label="编辑摘要" maxLength={4000} value={editSummary} onChange={(e) => setEditSummary(e.target.value)} />
                        {card.status === 'confirmed' ? (
                          <span className="fmail-wb-item-meta">修改已确认卡片将退回草稿，重新确认后生效。</span>
                        ) : null}
                        <div className="fmail-batch-actions">
                          <button type="submit" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busy}>保存</button>
                          <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => setEditingCard(null)}>取消</button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="fmail-wb-item-main">
                          <span className="fmail-wb-item-title">
                            {card.title}{' '}
                            <span className="fmail-badge">{KNOWLEDGE_KIND_LABEL[card.kind]}</span>{' '}
                            <span className="fmail-badge" data-tone={card.status === 'confirmed' ? 'ok' : undefined}>
                              {card.status === 'confirmed' ? '已确认' : card.status === 'archived' ? '已归档' : '草稿'}
                            </span>
                          </span>
                          <span className="fmail-wb-item-meta">{card.summary}</span>
                          {card.tags.length > 0 ? (
                            <div className="fmail-wb-tags">
                              {card.tags.map((tag) => <span key={tag} className="fmail-wb-tag">{tag}</span>)}
                            </div>
                          ) : null}
                        </div>
                        <div className="fmail-batch-actions">
                          {card.sourceMessageId && onOpenMessage ? (
                            <button
                              type="button"
                              className="fmail-btn fmail-btn-compact"
                              onClick={() => onOpenMessage(card.sourceFolderId ?? '', card.sourceMessageId!)}
                            >
                              查看原邮件
                            </button>
                          ) : null}
                          {card.status !== 'archived' ? (
                            <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => beginEdit(card)}>
                              编辑
                            </button>
                          ) : null}
                          {card.status === 'draft' ? (
                            <button type="button" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busy} onClick={() => void handleTransition(card, 'confirm')}>
                              确认
                            </button>
                          ) : null}
                          {card.status !== 'archived' ? (
                            <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleTransition(card, 'archive')}>
                              归档
                            </button>
                          ) : (
                            <>
                              <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleRestore(card, 'draft')}>
                                恢复为草稿
                              </button>
                              <button type="button" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busy} onClick={() => void handleRestore(card, 'confirmed')}>
                                恢复并确认
                              </button>
                            </>
                          )}
                          {card.status === 'archived' || card.status === 'draft' ? (
                            confirmDelete.isArmed(card.id) ? (
                              <>
                                <button type="button" className="fmail-btn fmail-btn-compact" data-variant="danger" disabled={busy} onClick={() => void handleDelete(card)}>
                                  确认删除
                                </button>
                                <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => confirmDelete.disarm()}>
                                  取消
                                </button>
                              </>
                            ) : (
                              <button type="button" className="fmail-btn fmail-btn-compact" data-variant="ghost" disabled={busy} onClick={() => confirmDelete.arm(card.id)}>
                                删除
                              </button>
                            )
                          ) : null}
                        </div>
                      </>
                    )}
                  </li>
                ))}
              </ul>
              );
            })()}
          </section>
        )}
      </div>
    </div>
  );
}
