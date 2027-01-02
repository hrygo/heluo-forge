import * as React from 'react';
import { IconBookRules, IconCard, IconPlus, IconSparkles } from './icons.tsx';
import { diffTextLines, KNOWLEDGE_ACTION_LABEL, type KnowledgeChangeAction } from './knowledge-diff.ts';
import { PriorityRulesPanel } from './PriorityRulesPanel.tsx';
import { TemplatesPanel } from './TemplatesPanel.tsx';
import { decodeHtmlEntities } from './text-utils.ts';
import { useInlineConfirm } from './use-inline-confirm.ts';
import { useSegmentedIndicator } from './use-segmented-indicator.tsx';
import type { MailDetail, MailSharedStore } from './types.ts';

interface KnowledgeRevision {
  version: number;
  kind: KnowledgeCard['kind'];
  title: string;
  summary: string;
  tags: string[];
  status: KnowledgeCard['status'];
  changeAction: KnowledgeChangeAction;
  createdAt: string;
}

const KNOWLEDGE_STATUS_LABEL: Record<KnowledgeCard['status'], string> = {
  draft: '草稿',
  confirmed: '已确认',
  archived: '已归档',
};

interface KnowledgeCard {
  id: string;
  kind: 'fact' | 'decision' | 'contact_note' | 'process' | 'summary';
  title: string;
  summary: string;
  tags: string[];
  sourceMessageId?: string | null;
  sourceFolderId?: string | null;
  sourceSubject?: string | null;
  sourceFromName?: string | null;
  sourceFromAddr?: string | null;
  sourceReceivedAt?: string | null;
  status: 'draft' | 'confirmed' | 'archived';
  version: number;
  updatedAt?: string;
}

const KNOWLEDGE_KIND_LABEL: Record<KnowledgeCard['kind'], string> = {
  summary: '摘要',
  decision: '决策',
  fact: '事实',
  process: '流程',
  contact_note: '联系人备注',
};

const KIND_RAIL_ITEMS: Array<{ key: 'all' | KnowledgeCard['kind']; label: string }> = [
  { key: 'all', label: '全部知识' },
  { key: 'summary', label: '摘要' },
  { key: 'decision', label: '决策' },
  { key: 'fact', label: '事实' },
  { key: 'process', label: '流程' },
  { key: 'contact_note', label: '联系人备注' },
];

export function stripRawMarkdownSyntax(input: string): string {
  return String(input ?? '')
    .replace(/\r\n/gu, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^[-*_]{3,}$/u.test(line))
    .map((line) => line
      .replace(/^#{1,6}\s*/u, '')
      .replace(/^>\s*/u, '')
      .replace(/^[-*+]\s+/u, '· ')
      .replace(/\*\*([^*\n]+)\*\*/gu, '$1')
      .replace(/`([^`\n]+)`/gu, '$1')
      .replace(/^[“”"'`]+|[“”"'`]+$/gu, '')
      .trim())
    .filter(Boolean)
    .join('\n')
    .trim();
}

function formatShortCardDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}

function renderSafeMarkdownInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/gu;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > cursor) nodes.push(text.slice(cursor, idx));
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={idx}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(<code key={idx} className="fmail-kb-inline-code">{token.slice(1, -1)}</code>);
    }
    cursor = idx + token.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function renderSafeMarkdownBody(raw: string): React.ReactNode {
  const lines = String(raw ?? '').split('\n');
  const blocks: React.ReactNode[] = [];
  let ulBuf: string[] = [];
  let olBuf: string[] = [];
  let codeBuf: string[] = [];
  let inCodeBlock = false;
  let quoteBuf: string[] = [];
  let tableBuf: string[] = [];

  const flushUl = (keySeed: number) => {
    if (ulBuf.length === 0) return;
    blocks.push(
      <ul key={`ul-${keySeed}`} className="fmail-kb-md-list">
        {ulBuf.map((item, i) => <li key={i}>{renderSafeMarkdownInline(item)}</li>)}
      </ul>,
    );
    ulBuf = [];
  };
  const flushOl = (keySeed: number) => {
    if (olBuf.length === 0) return;
    blocks.push(
      <ol key={`ol-${keySeed}`} className="fmail-kb-md-list fmail-kb-md-olist">
        {olBuf.map((item, i) => <li key={i}>{renderSafeMarkdownInline(item)}</li>)}
      </ol>,
    );
    olBuf = [];
  };
  const flushQuote = (keySeed: number) => {
    if (quoteBuf.length === 0) return;
    blocks.push(
      <blockquote key={`bq-${keySeed}`} className="fmail-kb-md-quote">
        {quoteBuf.map((qLine, i) => <p key={i} className="fmail-kb-md-p">{renderSafeMarkdownInline(qLine)}</p>)}
      </blockquote>,
    );
    quoteBuf = [];
  };
  const flushTable = (keySeed: number) => {
    if (tableBuf.length === 0) return;
    const parseCells = (row: string) => row.trim().replace(/^\|/u, '').replace(/\|$/u, '').split('|').map((c) => c.trim());
    const headerCells = parseCells(tableBuf[0]);
    const isSep = tableBuf.length >= 2 && /^[\s|:-]+$/u.test(tableBuf[1]);
    const bodyRows = tableBuf.slice(isSep ? 2 : 1).map(parseCells);
    blocks.push(
      <div key={`tbl-${keySeed}`} className="fmail-kb-md-table-wrap">
        <table className="fmail-kb-md-table">
          <thead>
            <tr>{headerCells.map((c, i) => <th key={i}>{renderSafeMarkdownInline(c)}</th>)}</tr>
          </thead>
          {bodyRows.length > 0 ? (
            <tbody>
              {bodyRows.map((row, rIdx) => (
                <tr key={rIdx}>{row.map((c, cIdx) => <td key={cIdx}>{renderSafeMarkdownInline(c)}</td>)}</tr>
              ))}
            </tbody>
          ) : null}
        </table>
      </div>,
    );
    tableBuf = [];
  };
  const flushAllText = (keySeed: number) => {
    flushUl(keySeed);
    flushOl(keySeed);
    flushQuote(keySeed);
    flushTable(keySeed);
  };

  lines.forEach((line, idx) => {
    if (/^\s*```/u.test(line)) {
      flushAllText(idx);
      if (!inCodeBlock) {
        inCodeBlock = true;
        codeBuf = [];
      } else {
        blocks.push(
          <pre key={`code-${idx}`} className="fmail-kb-md-code">
            <code>{codeBuf.join('\n')}</code>
          </pre>,
        );
        codeBuf = [];
        inCodeBlock = false;
      }
      return;
    }
    if (inCodeBlock) {
      codeBuf.push(line);
      return;
    }
    const heading = /^(#{1,6})\s+(.*)$/u.exec(line.trim());
    if (heading) {
      flushAllText(idx);
      const level = heading[1].length;
      blocks.push(
        <h5 key={`h-${idx}`} className="fmail-kb-md-heading" data-level={level}>
          {renderSafeMarkdownInline(heading[2])}
        </h5>,
      );
      return;
    }
    if (/^\s*\|.+\|\s*$/u.test(line)) {
      flushUl(idx);
      flushOl(idx);
      flushQuote(idx);
      tableBuf.push(line);
      return;
    }
    flushTable(idx);
    const quote = /^\s*>\s?(.*)$/u.exec(line);
    if (quote) {
      flushUl(idx);
      flushOl(idx);
      quoteBuf.push(quote[1]);
      return;
    }
    flushQuote(idx);
    const bullet = /^\s*[-*•]\s+(.*)$/u.exec(line);
    if (bullet) {
      flushOl(idx);
      ulBuf.push(bullet[1]);
      return;
    }
    const ordered = /^\s*\d+[.)]\s+(.*)$/u.exec(line);
    if (ordered) {
      flushUl(idx);
      olBuf.push(ordered[1]);
      return;
    }
    flushUl(idx);
    flushOl(idx);
    if (!line.trim()) return;
    blocks.push(<p key={`p-${idx}`} className="fmail-kb-md-p">{renderSafeMarkdownInline(line)}</p>);
  });
  if (inCodeBlock) {
    blocks.push(
      <pre key="code-end" className="fmail-kb-md-code">
        <code>{codeBuf.join('\n')}</code>
      </pre>,
    );
  }
  flushAllText(lines.length);
  return blocks.length > 0 ? blocks : <p className="fmail-kb-md-p">{raw}</p>;
}

function formatMessageTime(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function extractMailExcerpt(msg: MailDetail): string {
  const raw = msg.bodyView?.kind === 'text'
    ? msg.bodyView.text
    : (msg.bodyView?.kind === 'html'
      ? decodeHtmlEntities(
        msg.bodyView.sanitizedHtml
          .replace(/<style[\s\S]*?<\/style>/giu, ' ')
          .replace(/<script[\s\S]*?<\/script>/giu, ' ')
          .replace(/<[^>]+>/gu, ' '),
      )
      : '');
  return raw.replace(/\s+/gu, ' ').trim().slice(0, 420);
}

export interface KnowledgeWorkbenchProps {
  store: MailSharedStore;
  initialSubTab?: 'knowledge' | 'rules' | 'templates';
  focusCardId?: string | null;
  currentMailSubject?: string;
  currentMailSender?: string;
  onOpenMessage?: (folderId: string, messageId: string) => void;
  onOpenSettings?: () => void;
  onHandoffToChat?: (message: MailDetail, forceNewSession?: boolean) => void;
  onTryTemplateInCompose?: (draft: { subjectPrefix: string; text: string }) => void;
}

export function KnowledgeWorkbench({ store, initialSubTab, focusCardId = null, currentMailSubject, currentMailSender, onOpenMessage, onOpenSettings, onHandoffToChat, onTryTemplateInCompose }: KnowledgeWorkbenchProps) {
  const mapSubTab = (t?: 'knowledge' | 'rules' | 'templates'): 'cards' | 'rules' | 'templates' => (
    t === 'rules' ? 'rules' : t === 'templates' ? 'templates' : 'cards'
  );
  const [subTab, setSubTab] = React.useState<'cards' | 'rules' | 'templates'>(() => mapSubTab(initialSubTab));
  const subTabIndicator = useSegmentedIndicator<HTMLDivElement>(subTab);
  const [cards, setCards] = React.useState<KnowledgeCard[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [statusFilter, setStatusFilter] = React.useState<'active' | 'all' | KnowledgeCard['status']>('active');
  const [kindFilter, setKindFilter] = React.useState<'all' | KnowledgeCard['kind']>('all');
  const [keywordFilter, setKeywordFilter] = React.useState('');
  const [selectedCardId, setSelectedCardId] = React.useState<string | null>(null);
  const [createOpen, setCreateOpen] = React.useState(false);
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
  const confirmRestore = useInlineConfirm<number>(6000);
  const detailRef = React.useRef<HTMLDivElement | null>(null);
  const [busy, setBusy] = React.useState(false);
  const busyRef = React.useRef(false);
  const [errorText, setErrorText] = React.useState('');
  const [detailDrawer, setDetailDrawer] = React.useState<'none' | 'provenance' | 'history'>('none');
  const drawerTabIndicator = useSegmentedIndicator<HTMLDivElement>(detailDrawer);
  const [provenanceState, setProvenanceState] = React.useState<{
    messageId: string;
    loading: boolean;
    message: MailDetail | null;
    error: string;
  } | null>(null);
  const [historyState, setHistoryState] = React.useState<{
    cardId: string;
    loading: boolean;
    revisions: KnowledgeRevision[];
    error: string;
  } | null>(null);
  const [compareBaseVersion, setCompareBaseVersion] = React.useState<number | null>(null);
  const provenanceReqSeqRef = React.useRef(0);
  const cardsReqSeqRef = React.useRef(0);
  const historyReqSeqRef = React.useRef(0);

  React.useEffect(() => () => {
    cardsReqSeqRef.current += 1;
    provenanceReqSeqRef.current += 1;
    historyReqSeqRef.current += 1;
  }, []);

  React.useEffect(() => {
    if (initialSubTab) setSubTab(mapSubTab(initialSubTab));
  }, [initialSubTab]);

  React.useEffect(() => {
    if (focusCardId) {
      setSubTab('cards');
      setStatusFilter('all');
      setKindFilter('all');
      setKeywordFilter('');
      setSelectedCardId(focusCardId);
    }
  }, [focusCardId]);

  const guardImeEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229)) {
      e.preventDefault();
    }
  };

  const loadCards = React.useCallback(async () => {
    const seq = ++cardsReqSeqRef.current;
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<{ items: KnowledgeCard[] }>('/knowledge');
      if (seq !== cardsReqSeqRef.current) return;
      if (res.ok) setCards(res.data.items);
      else setErrorText('加载知识卡片失败');
    } catch {
      if (seq === cardsReqSeqRef.current) setErrorText('加载知识卡片失败');
    } finally {
      if (seq === cardsReqSeqRef.current) setLoading(false);
    }
  }, [store]);

  React.useEffect(() => {
    if (subTab === 'cards') void loadCards();
  }, [loadCards, subTab]);

  const parseAndValidateTags = (raw: string): { ok: true; tags: string[] } | { ok: false; error: string } => {
    const tags = [...new Set(raw.split(/[,，]/u).map((t) => t.trim()).filter(Boolean))];
    if (tags.length > 16) return { ok: false, error: '标签最多填写 16 个' };
    if (tags.some((t) => t.length > 32)) return { ok: false, error: '单个标签长度不能超过 32 个字符' };
    return { ok: true, tags };
  };

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busyRef.current || busy) return;
    if (!title.trim() || !summary.trim()) {
      setErrorText('请填写标题与摘要内容');
      return;
    }
    const parsedTags = parseAndValidateTags(tagsRaw);
    if (!parsedTags.ok) {
      setErrorText(parsedTags.error);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<KnowledgeCard>('/knowledge', {
        method: 'POST',
        body: JSON.stringify({
          kind,
          title: title.trim(),
          summary: summary.trim(),
          tags: parsedTags.tags,
        }),
      });
      if (res.ok) {
        setTitle('');
        setSummary('');
        setTagsRaw('');
        setCreateOpen(false);
        setStatusFilter((prev) => (prev === 'confirmed' || prev === 'archived' ? 'active' : prev));
        setKindFilter((prev) => (prev !== 'all' && prev !== kind ? 'all' : prev));
        setKeywordFilter('');
        if (res.data?.id) setSelectedCardId(res.data.id);
        await loadCards();
        store.announce('已新建知识卡片草稿');
      } else {
        setErrorText('创建知识卡片失败');
      }
    } catch {
      setErrorText('创建知识卡片失败');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleSaveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busyRef.current || busy || !editingCard) return;
    if (!editTitle.trim() || !editSummary.trim()) {
      setErrorText('请填写标题与摘要内容');
      return;
    }
    const parsedTags = parseAndValidateTags(editTagsRaw);
    if (!parsedTags.ok) {
      setErrorText(parsedTags.error);
      return;
    }
    busyRef.current = true;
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
          tags: parsedTags.tags,
        }),
      });
      if (res.ok) {
        setEditingCard(null);
        provenanceReqSeqRef.current += 1;
        historyReqSeqRef.current += 1;
        setDetailDrawer('none');
        setProvenanceState(null);
        setHistoryState(null);
        setCompareBaseVersion(null);
        await loadCards();
        store.announce(wasConfirmed ? '已保存修改并退回草稿，重新确认后进入检索' : '已保存卡片修改');
      } else {
        setErrorText(res.code === 'STALE_REVISION' ? '卡片已在别处更新，请刷新重试' : '保存修改失败');
      }
    } catch {
      setErrorText('保存修改失败');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleTransition = async (card: KnowledgeCard, action: 'confirm' | 'archive') => {
    if (busyRef.current || busy) return;
    busyRef.current = true;
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: card.version }),
      });
      if (res.ok) {
        provenanceReqSeqRef.current += 1;
        historyReqSeqRef.current += 1;
        setDetailDrawer('none');
        setProvenanceState(null);
        setHistoryState(null);
        setCompareBaseVersion(null);
        await loadCards();
        store.announce(action === 'archive' ? '已归档知识卡片，可在「已归档」筛选下恢复或删除' : '已确认知识卡片');
      } else {
        setErrorText('更新知识状态失败，请刷新重试');
      }
    } catch {
      setErrorText('更新知识状态失败，请刷新重试');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleDemote = async (card: KnowledgeCard) => {
    if (busyRef.current || busy) return;
    busyRef.current = true;
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}/demote`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: card.version }),
      });
      if (res.ok) {
        provenanceReqSeqRef.current += 1;
        historyReqSeqRef.current += 1;
        setDetailDrawer('none');
        setProvenanceState(null);
        setHistoryState(null);
        setCompareBaseVersion(null);
        await loadCards();
        store.announce('已退回草稿，重新确认后进入检索');
      } else {
        setErrorText('退回草稿失败，请刷新重试');
      }
    } catch {
      setErrorText('退回草稿失败，请刷新重试');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleRestoreRevision = async (card: KnowledgeCard, targetVersion: number) => {
    if (busyRef.current || busy) return;
    busyRef.current = true;
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}/revisions/${encodeURIComponent(String(targetVersion))}/restore`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: card.version }),
      });
      if (res.ok) {
        confirmRestore.disarm();
        provenanceReqSeqRef.current += 1;
        historyReqSeqRef.current += 1;
        setDetailDrawer('none');
        setProvenanceState(null);
        setHistoryState(null);
        setCompareBaseVersion(null);
        await loadCards();
        store.announce(`已将 v${targetVersion} 恢复为新版草稿`);
      } else {
        setErrorText('恢复历史版本失败，请刷新重试');
      }
    } catch {
      setErrorText('恢复历史版本失败，请刷新重试');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleRestore = async (card: KnowledgeCard, targetStatus: 'draft' | 'confirmed') => {
    if (busyRef.current || busy) return;
    busyRef.current = true;
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}/restore`, {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: card.version, targetStatus }),
      });
      if (res.ok) {
        provenanceReqSeqRef.current += 1;
        historyReqSeqRef.current += 1;
        setDetailDrawer('none');
        setProvenanceState(null);
        setHistoryState(null);
        setCompareBaseVersion(null);
        await loadCards();
        store.announce(targetStatus === 'confirmed' ? '已恢复并确认知识卡片' : '已恢复为草稿');
      } else {
        setErrorText('恢复知识卡片失败，请刷新重试');
      }
    } catch {
      setErrorText('恢复知识卡片失败，请刷新重试');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleDelete = async (card: KnowledgeCard) => {
    if (busyRef.current || busy) return;
    busyRef.current = true;
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch(`/knowledge/${encodeURIComponent(card.id)}?expectedVersion=${encodeURIComponent(String(card.version))}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        confirmDelete.disarm();
        provenanceReqSeqRef.current += 1;
        historyReqSeqRef.current += 1;
        setDetailDrawer('none');
        setProvenanceState(null);
        setHistoryState(null);
        setCompareBaseVersion(null);
        if (selectedCardId === card.id) setSelectedCardId(null);
        await loadCards();
        store.announce('已删除知识卡片');
      } else {
        setErrorText('删除知识卡片失败，请刷新重试');
      }
    } catch {
      setErrorText('删除知识卡片失败，请刷新重试');
    } finally {
      busyRef.current = false;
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

  const toggleProvenance = async (card: KnowledgeCard) => {
    if (!card.sourceMessageId) return;
    historyReqSeqRef.current += 1;
    if (detailDrawer === 'provenance' && provenanceState?.messageId === card.sourceMessageId) {
      provenanceReqSeqRef.current += 1;
      setDetailDrawer('none');
      return;
    }
    const seq = ++provenanceReqSeqRef.current;
    setDetailDrawer('provenance');
    setProvenanceState({ messageId: card.sourceMessageId, loading: true, message: null, error: '' });
    try {
      const res = await store.apiFetch<MailDetail>(`/messages/${encodeURIComponent(card.sourceMessageId)}`);
      if (seq !== provenanceReqSeqRef.current) return;
      if (res.ok) {
        setProvenanceState({ messageId: card.sourceMessageId, loading: false, message: res.data, error: '' });
      } else {
        setProvenanceState({ messageId: card.sourceMessageId, loading: false, message: null, error: '无法读取原信溯源，可能已删除或离线' });
      }
    } catch {
      if (seq !== provenanceReqSeqRef.current) return;
      setProvenanceState({ messageId: card.sourceMessageId, loading: false, message: null, error: '读取原信溯源失败，请稍后重试' });
    }
  };

  const toggleHistory = async (card: KnowledgeCard) => {
    provenanceReqSeqRef.current += 1;
    if (detailDrawer === 'history' && historyState?.cardId === card.id) {
      historyReqSeqRef.current += 1;
      setDetailDrawer('none');
      return;
    }
    const seq = ++historyReqSeqRef.current;
    setDetailDrawer('history');
    setCompareBaseVersion(null);
    setHistoryState({ cardId: card.id, loading: true, revisions: [], error: '' });
    try {
      const res = await store.apiFetch<{ cardId: string; currentVersion: number; revisions: KnowledgeRevision[] }>(
        `/knowledge/${encodeURIComponent(card.id)}/revisions`,
      );
      if (seq !== historyReqSeqRef.current) return;
      if (res.ok && Array.isArray(res.data?.revisions)) {
        const list = res.data.revisions;
        setHistoryState({ cardId: card.id, loading: false, revisions: list, error: '' });
        setCompareBaseVersion(list.length >= 2 ? list[1].version : null);
      } else {
        setHistoryState({ cardId: card.id, loading: false, revisions: [], error: '加载修订历史失败，请稍后重试' });
      }
    } catch {
      if (seq !== historyReqSeqRef.current) return;
      setHistoryState({ cardId: card.id, loading: false, revisions: [], error: '加载修订历史失败，请稍后重试' });
    }
  };

  const kw = keywordFilter.trim().toLowerCase();
  const statusKeywordCards = cards.filter((c) => {
    const statusMatch = statusFilter === 'all'
      ? true
      : statusFilter === 'active'
        ? c.status !== 'archived'
        : c.status === statusFilter;
    const kwMatch = !kw
      || c.title.toLowerCase().includes(kw)
      || c.summary.toLowerCase().includes(kw)
      || c.tags.some((t) => t.toLowerCase().includes(kw));
    return statusMatch && kwMatch;
  });
  const kindCounts: Record<'all' | KnowledgeCard['kind'], number> = {
    all: statusKeywordCards.length,
    summary: 0,
    decision: 0,
    fact: 0,
    process: 0,
    contact_note: 0,
  };
  for (const c of statusKeywordCards) kindCounts[c.kind] += 1;
  const visibleCards = kindFilter === 'all'
    ? statusKeywordCards
    : statusKeywordCards.filter((c) => c.kind === kindFilter);
  const selectedCard = visibleCards.find((c) => c.id === selectedCardId) ?? visibleCards[0] ?? null;

  React.useEffect(() => {
    provenanceReqSeqRef.current += 1;
    historyReqSeqRef.current += 1;
    setDetailDrawer('none');
    setProvenanceState(null);
    setHistoryState(null);
    setCompareBaseVersion(null);
  }, [selectedCard?.id]);

  const tabCardCount = statusKeywordCards.length;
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
            <div ref={subTabIndicator.containerRef} className="fmail-workspace-tabs" role="tablist" aria-label="知识与规则切换">
              {subTabIndicator.indicator}
              <button
                type="button"
                role="tab"
                aria-selected={subTab === 'cards'}
                className="fmail-workspace-tab"
                data-active={subTab === 'cards' ? 'true' : 'false'}
                onClick={() => setSubTab('cards')}
              >
                {tabCardCount > 0 ? `知识卡片（${tabCardCount}）` : '知识卡片'}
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
          <PriorityRulesPanel store={store} onOpenSettings={onOpenSettings} />
        ) : subTab === 'templates' ? (
          <TemplatesPanel
            store={store}
            currentMailSubject={currentMailSubject}
            currentMailSender={currentMailSender}
            onOpenSettings={onOpenSettings}
            onTryTemplateInCompose={onTryTemplateInCompose}
          />
        ) : (
          <section className="fmail-wb-card">
            <div className="fmail-kb-subbar">
              <div className="fmail-batch-actions">
                <input
                  type="search"
                  className="fmail-wb-input"
                  aria-label="关键词筛选知识"
                  placeholder="检索知识…"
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
              </div>
              <button
                type="button"
                className="fmail-btn"
                data-variant="accent"
                onClick={() => setCreateOpen((prev) => !prev)}
              >
                <IconPlus size={13} />
                <span>{createOpen ? '收起新建' : '新建知识卡片'}</span>
              </button>
            </div>

            {createOpen ? (
              <form className="fmail-wb-form fmail-wb-edit-form" data-testid="fmail-kb-create-form" onSubmit={(e) => void handleCreate(e)}>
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
                  <button type="button" className="fmail-btn" onClick={() => setCreateOpen(false)}>取消</button>
                </div>
              </form>
            ) : null}

            {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

            <div className="fmail-kb-shell" data-has-drawer={detailDrawer !== 'none' ? 'true' : 'false'} data-testid="fmail-knowledge-three-pane">
              <div className="fmail-kb-rail-col">
                <div className="fmail-kb-rail" role="tablist" aria-label="知识分类筛选" data-testid="fmail-knowledge-kind-rail">
                  {KIND_RAIL_ITEMS.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="tab"
                      aria-selected={kindFilter === item.key}
                      className="fmail-kb-rail-btn"
                      data-active={kindFilter === item.key ? 'true' : 'false'}
                      onClick={() => setKindFilter(item.key)}
                    >
                      <span>{item.label}</span>
                      <span className="fmail-kb-rail-count">{kindCounts[item.key]}</span>
                    </button>
                  ))}
                </div>
                <div className="fmail-kb-lifecycle-legend" aria-label="知识状态流转说明">
                  <span>1. 草稿（待核验）</span>
                  <span>2. 已确认（入检索）</span>
                  <span>3. 已归档（可恢复）</span>
                </div>
              </div>

              <div className="fmail-kb-list-col">
                {loading && cards.length === 0 ? (
                  <div className="fmail-wb-loading" aria-busy="true" aria-label="正在加载知识卡片">
                    <div className="fmail-skeleton-line fmail-skeleton-md" />
                    <div className="fmail-skeleton-line fmail-skeleton-sm" />
                  </div>
                ) : visibleCards.length === 0 ? (
                  <div className="fmail-wb-empty">
                    <IconCard size={26} className="fmail-empty-icon" />
                    <span>{cards.length === 0 ? '尚未沉淀知识卡片' : '当前筛选条件下无匹配卡片'}</span>
                  </div>
                ) : (
                  <ul className="fmail-kb-list" role="list" aria-label="知识卡片列表">
                    {visibleCards.map((card) => (
                      <li key={card.id}>
                        <button
                          type="button"
                          className="fmail-kb-list-item"
                          data-selected={selectedCard?.id === card.id ? 'true' : 'false'}
                          aria-current={selectedCard?.id === card.id ? 'true' : undefined}
                          onClick={() => {
                            setSelectedCardId(card.id);
                            setEditingCard(null);
                            confirmDelete.disarm();
                            confirmRestore.disarm();
                            if (typeof window !== 'undefined' && window.innerWidth <= 960) {
                              detailRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
                            }
                          }}
                        >
                          <span className="fmail-kb-list-title">{card.title}</span>
                          <span className="fmail-wb-item-meta">
                            <span>{KNOWLEDGE_KIND_LABEL[card.kind]}</span>
                            {' · '}
                            <span className="fmail-badge" data-tone={card.status === 'confirmed' ? 'ok' : (card.status === 'draft' ? 'warn' : undefined)}>
                              {card.status === 'confirmed' ? '已确认' : card.status === 'archived' ? '已归档' : '草稿'}
                            </span>
                            {` · v${card.version}`}
                            {formatShortCardDate(card.updatedAt) ? ` · ${formatShortCardDate(card.updatedAt)}` : ''}
                          </span>
                          {card.tags.length > 0 ? (
                            <div className="fmail-wb-tags">
                              {card.tags.slice(0, 2).map((tag) => <span key={tag} className="fmail-wb-tag">{tag}</span>)}
                            </div>
                          ) : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div ref={detailRef} className="fmail-kb-detail" data-testid="fmail-knowledge-detail">
                {!selectedCard ? (
                  <div className="fmail-wb-empty">
                    <IconCard size={26} className="fmail-empty-icon" />
                    <span>选择左侧知识卡片查看详情</span>
                  </div>
                ) : editingCard?.id === selectedCard.id ? (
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
                    {selectedCard.status === 'confirmed' ? (
                      <span className="fmail-wb-item-meta">修改已确认卡片将退回草稿，重新确认后生效。</span>
                    ) : null}
                    <div className="fmail-batch-actions">
                      <button type="submit" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busy}>保存</button>
                      <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => setEditingCard(null)}>取消</button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className="fmail-wb-card-head">
                      <div className="fmail-kb-detail-head-row">
                        <span className="fmail-wb-item-title" title={selectedCard.title}>
                          {selectedCard.title}
                        </span>
                        <span className="fmail-badge">{KNOWLEDGE_KIND_LABEL[selectedCard.kind]}</span>
                        <span className="fmail-badge" data-tone={selectedCard.status === 'confirmed' ? 'ok' : (selectedCard.status === 'draft' ? 'warn' : undefined)}>
                          {selectedCard.status === 'confirmed' ? '已确认' : selectedCard.status === 'archived' ? '已归档' : '草稿'}
                        </span>
                        <span className="fmail-badge">v{selectedCard.version}</span>
                      </div>
                    </div>
                    <div className="fmail-kb-detail-body">{renderSafeMarkdownBody(selectedCard.summary)}</div>
                    {selectedCard.tags.length > 0 ? (
                      <div className="fmail-wb-tags">
                        {selectedCard.tags.map((tag) => <span key={tag} className="fmail-wb-tag">{tag}</span>)}
                      </div>
                    ) : null}
                    <div className="fmail-batch-actions">
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        aria-expanded={detailDrawer === 'history'}
                        onClick={() => void toggleHistory(selectedCard)}
                      >
                        {detailDrawer === 'history' ? '收起版本对比' : '版本对比'}
                      </button>
                      {selectedCard.sourceMessageId ? (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          aria-expanded={detailDrawer === 'provenance'}
                          onClick={() => void toggleProvenance(selectedCard)}
                        >
                          {detailDrawer === 'provenance' ? '收起原信溯源' : '展开原信溯源'}
                        </button>
                      ) : null}
                      {selectedCard.sourceMessageId && onOpenMessage ? (
                        <button
                          type="button"
                          className="fmail-btn fmail-btn-compact"
                          onClick={() => onOpenMessage(selectedCard.sourceFolderId ?? '', selectedCard.sourceMessageId!)}
                        >
                          查看原邮件
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="fmail-btn fmail-btn-compact"
                        aria-label="问小原 · 延伸问答"
                        title="问小原 · 延伸问答"
                        onClick={(event) => {
                          const forceNewSession = Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey);
                          const wireCardTitle = String(selectedCard.title || '邮件知识卡片')
                            .replace(/[\r\n]+/gu, ' ')
                            .replace(/\[/gu, '(')
                            .replace(/\]/gu, ')')
                            .trim()
                            .slice(0, 120) || '邮件知识卡片';
                          const cleanSummary = stripRawMarkdownSyntax(selectedCard.summary).slice(0, 240);
                          const plainPrompt = cleanSummary
                            ? `请结合知识卡片「${wireCardTitle}」协助我处理后续工作（摘要：${cleanSummary}）。`
                            : `请结合知识卡片「${wireCardTitle}」协助我处理后续工作。`;
                          if (selectedCard.status === 'confirmed' && selectedCard.id) {
                            const knowledgeRef = `forge-mail:knowledge:${selectedCard.id}`;
                            const shortPrompt = '请结合这条邮件知识卡片协助我处理后续工作。';
                            const refSpec = {
                              source: 'forge-mail',
                              ref: knowledgeRef,
                              label: wireCardTitle,
                              appearance: 'file' as const,
                              clipboardText: `知识卡片：${wireCardTitle}`,
                            };
                            const refPrompt = `@[${wireCardTitle}](${knowledgeRef}) ${shortPrompt}`;
                            if (typeof store.handoffToSession === 'function') {
                              void store.handoffToSession({
                                prompt: refPrompt,
                                shortPrompt,
                                reference: refSpec,
                                ...(selectedCard.sourceMessageId ? {
                                  messageId: selectedCard.sourceMessageId,
                                  ...(selectedCard.sourceFolderId ? { folderId: selectedCard.sourceFolderId } : {}),
                                  subject: selectedCard.sourceSubject || selectedCard.title,
                                  spamState: 'clean',
                                } : {}),
                                guidanceText: '已附带知识卡片引用并填入提问草稿 · 请确认后发送',
                                mode: 'read',
                                ...(forceNewSession ? { forceNewSession: true, sessionPolicy: 'new' as const } : {}),
                              }).then((outcome) => store.announce(
                                outcome === 'embedded'
                                  ? '已在右侧小原对话填入知识卡片引用草稿'
                                  : '已将知识卡片引用发送给小原草稿',
                              ));
                            } else {
                              void Promise.resolve(store.handoffToChatDraft?.({
                                prompt: refPrompt,
                                shortPrompt,
                                reference: refSpec,
                              })).then(() => store.announce('已将知识卡片引用发送给小原草稿'));
                            }
                            return;
                          }
                          if (typeof store.handoffToSession === 'function') {
                            const hasSource = Boolean(selectedCard.sourceMessageId);
                            const wireTitle = String(selectedCard.sourceSubject || selectedCard.title)
                              .replace(/[\r\n]+/gu, ' ')
                              .replace(/\[/gu, '(')
                              .replace(/\]/gu, ')')
                              .trim()
                              .slice(0, 120) || '关联邮件';
                            const mailRef = selectedCard.sourceMessageId ? `forge-mail:msg:${selectedCard.sourceMessageId}` : undefined;
                            void store.handoffToSession({
                              prompt: plainPrompt,
                              ...(hasSource && mailRef ? {
                                shortPrompt: `请结合知识卡片「${wireCardTitle}」与所附原邮件协助我处理后续工作。`,
                                reference: {
                                  source: 'forge-mail',
                                  ref: mailRef,
                                  label: wireTitle,
                                  appearance: 'file',
                                  clipboardText: `邮件：${wireTitle}`,
                                },
                                messageId: selectedCard.sourceMessageId!,
                                ...(selectedCard.sourceFolderId ? { folderId: selectedCard.sourceFolderId } : {}),
                                subject: selectedCard.sourceSubject || selectedCard.title,
                                spamState: 'clean',
                                guidanceText: '已附带邮件引用并填入知识卡片草稿 · 请确认后发送',
                              } : {
                                shortPrompt: plainPrompt,
                                guidanceText: '已填入知识卡片草稿 · 请确认后发送',
                              }),
                              mode: 'read',
                              ...(forceNewSession ? { forceNewSession: true, sessionPolicy: 'new' as const } : {}),
                            }).then((outcome) => store.announce(
                              outcome === 'embedded'
                                ? '已在右侧小原对话填入知识卡片草稿'
                                : '已将知识卡片发送给小原草稿',
                            ));
                          } else {
                            void Promise.resolve(store.handoffToChatDraft?.(plainPrompt)).then(() => store.announce('已将知识卡片发送给小原草稿'));
                          }
                        }}
                      >
                        <IconSparkles size={12} />
                        <span>小原</span>
                      </button>
                      {selectedCard.status !== 'archived' ? (
                        <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => beginEdit(selectedCard)}>
                          编辑
                        </button>
                      ) : null}
                      {selectedCard.status === 'draft' ? (
                        <button type="button" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busy} onClick={() => void handleTransition(selectedCard, 'confirm')}>
                          确认
                        </button>
                      ) : null}
                      {selectedCard.status === 'confirmed' ? (
                        <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleDemote(selectedCard)}>
                          退回草稿
                        </button>
                      ) : null}
                      {selectedCard.status !== 'archived' ? (
                        <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleTransition(selectedCard, 'archive')}>
                          归档
                        </button>
                      ) : (
                        <>
                          <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleRestore(selectedCard, 'draft')}>
                            恢复为草稿
                          </button>
                          <button type="button" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busy} onClick={() => void handleRestore(selectedCard, 'confirmed')}>
                            恢复并确认
                          </button>
                        </>
                      )}
                      {selectedCard.status === 'archived' || selectedCard.status === 'draft' ? (
                        confirmDelete.isArmed(selectedCard.id) ? (
                          <>
                            <button type="button" className="fmail-btn fmail-btn-compact" data-variant="danger" disabled={busy} onClick={() => void handleDelete(selectedCard)}>
                              确认删除
                            </button>
                            <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => confirmDelete.disarm()}>
                              取消
                            </button>
                          </>
                        ) : (
                          <button type="button" className="fmail-btn fmail-btn-compact" data-variant="ghost" disabled={busy} onClick={() => confirmDelete.arm(selectedCard.id)}>
                            删除
                          </button>
                        )
                      ) : null}
                    </div>
                    {selectedCard.sourceMessageId ? (
                      <div className="fmail-kb-provenance-footer">
                        <span className="fmail-wb-item-meta">
                          {(() => {
                            const parts = [
                              selectedCard.sourceFromName || selectedCard.sourceFromAddr || '',
                              selectedCard.sourceSubject || '',
                              formatShortCardDate(selectedCard.sourceReceivedAt ?? undefined),
                            ].filter(Boolean);
                            return parts.length > 0 ? `来源：${parts.join(' · ')}` : '已绑定来源邮件（仅正常邮件）';
                          })()}
                        </span>
                        <button
                          type="button"
                          className="fmail-inline-link"
                          onClick={() => void toggleProvenance(selectedCard)}
                        >
                          在右侧查看原信溯源 →
                        </button>
                      </div>
                    ) : null}
                  </>
                )}
              </div>

              {selectedCard && detailDrawer !== 'none' ? (
                <aside className="fmail-kb-side-drawer" aria-label={detailDrawer === 'history' ? '版本对比' : '原信溯源'}>
                  <div className="fmail-wb-card-head">
                    <div ref={drawerTabIndicator.containerRef} className="fmail-workspace-tabs" role="tablist" aria-label="详情抽屉切换">
                      {drawerTabIndicator.indicator}
                      <button
                        type="button"
                        role="tab"
                        aria-selected={detailDrawer === 'history'}
                        className="fmail-workspace-tab"
                        data-active={detailDrawer === 'history' ? 'true' : 'false'}
                        onClick={() => {
                          if (detailDrawer !== 'history') void toggleHistory(selectedCard);
                        }}
                      >
                        版本对比
                      </button>
                      {selectedCard.sourceMessageId ? (
                        <button
                          type="button"
                          role="tab"
                          aria-selected={detailDrawer === 'provenance'}
                          className="fmail-workspace-tab"
                          data-active={detailDrawer === 'provenance' ? 'true' : 'false'}
                          onClick={() => {
                            if (detailDrawer !== 'provenance') void toggleProvenance(selectedCard);
                          }}
                        >
                          原信溯源
                        </button>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="fmail-btn fmail-btn-icon fmail-btn-compact"
                      aria-label="关闭右侧抽屉"
                      onClick={() => setDetailDrawer('none')}
                    >
                      ×
                    </button>
                  </div>
                  {detailDrawer === 'history' ? (
                    <div className="fmail-kb-history" data-testid="fmail-knowledge-history">
                      {historyState && !historyState.loading && historyState.revisions.length >= 2 ? (
                        <div className="fmail-wb-card-head">
                          <select
                            className="fmail-wb-select"
                            aria-label="对比基线版本"
                            value={compareBaseVersion ?? historyState.revisions[1].version}
                            onChange={(e) => setCompareBaseVersion(Number(e.target.value))}
                          >
                            {historyState.revisions.slice(1).map((rev) => (
                              <option key={rev.version} value={rev.version}>
                                v{rev.version} · {KNOWLEDGE_ACTION_LABEL[rev.changeAction] ?? rev.changeAction} · {formatMessageTime(rev.createdAt)}
                              </option>
                            ))}
                          </select>
                        </div>
                      ) : null}
                      {historyState?.loading ? (
                        <span className="fmail-wb-item-meta">正在读取修订历史…</span>
                      ) : historyState?.error ? (
                        <div className="fmail-danger-note" role="alert">{historyState.error}</div>
                      ) : !historyState || historyState.revisions.length === 0 ? (
                        <span className="fmail-wb-item-meta">
                          暂无可对比的历史修订快照。
                        </span>
                      ) : historyState.revisions.length === 1 ? (
                        <span className="fmail-wb-item-meta">
                          当前仅保留 1 份快照（v{selectedCard.version}），编辑或状态流转后可在此逐行对比修订差异。
                        </span>
                      ) : (() => {
                        const latestRev = historyState.revisions[0];
                        const baseRev = historyState.revisions.find((r) => r.version === compareBaseVersion) ?? historyState.revisions[1];
                        const metaChanges: string[] = [];
                        if (baseRev.title !== latestRev.title) metaChanges.push(`标题已更新：${baseRev.title} → ${latestRev.title}`);
                        if (baseRev.kind !== latestRev.kind) {
                          metaChanges.push(`分类：${KNOWLEDGE_KIND_LABEL[baseRev.kind]} → ${KNOWLEDGE_KIND_LABEL[latestRev.kind]}`);
                        }
                        if (baseRev.status !== latestRev.status) {
                          metaChanges.push(`状态：${KNOWLEDGE_STATUS_LABEL[baseRev.status]} → ${KNOWLEDGE_STATUS_LABEL[latestRev.status]}`);
                        }
                        if (JSON.stringify(baseRev.tags) !== JSON.stringify(latestRev.tags)) {
                          metaChanges.push(`标签已更新：${baseRev.tags.join('、') || '无'} → ${latestRev.tags.join('、') || '无'}`);
                        }
                        const diffLines = diffTextLines(baseRev.summary, latestRev.summary);
                        const hasBodyChange = diffLines.some((line) => line.kind !== 'same');
                        return (
                          <>
                            <span className="fmail-wb-item-meta">
                              v{baseRev.version} → v{latestRev.version} 变更明细（{KNOWLEDGE_ACTION_LABEL[baseRev.changeAction] ?? baseRev.changeAction} → {KNOWLEDGE_ACTION_LABEL[latestRev.changeAction] ?? latestRev.changeAction}）
                            </span>
                            {metaChanges.length > 0 ? (
                              <div className="fmail-diff-meta-row">
                                {metaChanges.map((item) => (
                                  <span key={item} className="fmail-badge">{item}</span>
                                ))}
                              </div>
                            ) : null}
                            {hasBodyChange ? (
                              <div className="fmail-diff-box" data-testid="fmail-knowledge-diff-lines">
                                {diffLines.map((line, idx) => (
                                  <div key={`${line.kind}-${idx}`} className="fmail-diff-line" data-kind={line.kind}>
                                    <span className="fmail-diff-prefix" aria-hidden="true">
                                      {line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ' '}
                                    </span>
                                    <span>{line.text || ' '}</span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span className="fmail-wb-item-meta">正文内容未变化</span>
                            )}
                            <div className="fmail-batch-actions">
                              {selectedCard.status === 'confirmed' && confirmRestore.isArmed(baseRev.version) ? (
                                <>
                                  <button
                                    type="button"
                                    className="fmail-btn fmail-btn-compact"
                                    data-variant="danger"
                                    disabled={busy}
                                    onClick={() => void handleRestoreRevision(selectedCard, baseRev.version)}
                                  >
                                    确认生成草稿并退回
                                  </button>
                                  <button
                                    type="button"
                                    className="fmail-btn fmail-btn-compact"
                                    disabled={busy}
                                    onClick={() => confirmRestore.disarm()}
                                  >
                                    取消
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  className="fmail-btn fmail-btn-compact"
                                  data-variant="accent"
                                  disabled={busy}
                                  onClick={() => {
                                    if (selectedCard.status === 'confirmed') confirmRestore.arm(baseRev.version);
                                    else void handleRestoreRevision(selectedCard, baseRev.version);
                                  }}
                                >
                                  恢复 v{baseRev.version} 为新版
                                </button>
                              )}
                            </div>
                            <span className="fmail-wb-item-meta">
                              将基于 v{baseRev.version} 生成新版草稿（历史版本仍保留，已确认卡片需重新确认后重新入检索）
                            </span>
                          </>
                        );
                      })()}
                    </div>
                  ) : selectedCard.sourceMessageId ? (
                    <div className="fmail-kb-provenance" data-testid="fmail-knowledge-provenance">
                      {provenanceState?.loading ? (
                        <span className="fmail-wb-item-meta">正在读取原信内容…</span>
                      ) : provenanceState?.error ? (
                        <div className="fmail-danger-note" role="alert">{provenanceState.error}</div>
                      ) : provenanceState?.message ? (
                        <>
                          <span className="fmail-wb-item-meta">
                            {[
                              provenanceState.message.from?.name || provenanceState.message.from?.email || '未知发件人',
                              provenanceState.message.subject || '（无主题）',
                              formatMessageTime(provenanceState.message.receivedAt),
                            ].filter(Boolean).join(' · ')}
                          </span>
                          <p className="fmail-evidence-excerpt">{extractMailExcerpt(provenanceState.message) || '暂无正文摘要'}</p>
                          {onHandoffToChat && provenanceState.message.spamState === 'clean' ? (
                            <div className="fmail-batch-actions">
                              <button
                                type="button"
                                className="fmail-btn fmail-btn-compact"
                                data-variant="accent"
                                aria-label="问小原 · 总结或拟稿"
                                title="问小原 · 总结或拟稿"
                                onClick={(event) => onHandoffToChat(provenanceState.message!, Boolean(event?.metaKey || event?.ctrlKey || event?.shiftKey))}
                              >
                                <IconSparkles size={12} />
                                <span>小原</span>
                              </button>
                            </div>
                          ) : null}
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </aside>
              ) : null}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
