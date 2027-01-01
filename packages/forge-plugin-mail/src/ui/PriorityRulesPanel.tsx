import * as React from 'react';
import { IconPlus, IconSliders } from './icons.tsx';
import { formatPriorityLabel } from './priority-labels.ts';
import { useInlineConfirm } from './use-inline-confirm.ts';
import type { MailPriority, MailPriorityRule, MailSharedStore } from './types.ts';

export interface PriorityRulesPanelProps {
  store: MailSharedStore;
  onOpenSettings?: () => void;
}

interface RecalcPreview {
  dryRun: boolean;
  evaluatedCount: number;
  skippedManualCount?: number;
  changedCount: number;
  breakdown: { P0: number; P1: number; P2: number };
  samples?: Array<{ messageId: string; subject: string; fromPriority: string | null; toPriority: string; source: string }>;
  appliedAt?: string;
}

interface LatestReceipt {
  receiptId: string;
  evaluatedCount: number;
  changedCount: number;
  appliedAt: string;
}

function splitKeywords(raw: string): string[] {
  return raw.split(/[,，\n]/u).map((s) => s.trim()).filter(Boolean);
}

export function PriorityRulesPanel({ store, onOpenSettings }: PriorityRulesPanelProps) {
  const [rules, setRules] = React.useState<MailPriorityRule[]>([]);
  const [latestReceipt, setLatestReceipt] = React.useState<LatestReceipt | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [errorText, setErrorText] = React.useState('');
  const [createOpen, setCreateOpen] = React.useState(false);
  const [samplesExpanded, setSamplesExpanded] = React.useState(false);
  const [safeLists, setSafeLists] = React.useState<{
    protectedRecipients: Array<string | { id?: string; displayName?: string; email?: string; kind?: string }>;
    trustedImageSenders: string[];
    internalDomains: string[];
  } | null>(null);

  const [label, setLabel] = React.useState('');
  const [mode, setMode] = React.useState<'fixed' | 'watch'>('watch');
  const [targetPriority, setTargetPriority] = React.useState<MailPriority>('P1');
  const [fromDomains, setFromDomains] = React.useState('');
  const [fromEmails, setFromEmails] = React.useState('');
  const [subjectKeywords, setSubjectKeywords] = React.useState('');
  const [toOnly, setToOnly] = React.useState(false);

  const [preview, setPreview] = React.useState<RecalcPreview | null>(null);
  const confirmDelete = useInlineConfirm<string>(6000);
  const [editingRule, setEditingRule] = React.useState<MailPriorityRule | null>(null);
  const [editLabel, setEditLabel] = React.useState('');
  const [editDomains, setEditDomains] = React.useState('');
  const [editEmails, setEditEmails] = React.useState('');
  const [editKeywords, setEditKeywords] = React.useState('');
  const [editToOnly, setEditToOnly] = React.useState(false);
  const [draggingRule, setDraggingRule] = React.useState<{ id: string; mode: 'fixed' | 'watch' } | null>(null);
  const [dragOverRuleId, setDragOverRuleId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const rulesReqSeqRef = React.useRef(0);

  React.useEffect(() => () => {
    rulesReqSeqRef.current += 1;
  }, []);

  const guardImeEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && ((e.nativeEvent as KeyboardEvent).isComposing || e.keyCode === 229)) {
      e.preventDefault();
    }
  };

  const loadRules = React.useCallback(async () => {
    const seq = ++rulesReqSeqRef.current;
    setLoading(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<{ rules: MailPriorityRule[]; latestReceipt: LatestReceipt | null }>('/priority-rules');
      if (seq !== rulesReqSeqRef.current) return;
      if (res.ok) {
        setRules(res.data.rules);
        setLatestReceipt(res.data.latestReceipt ?? null);
      } else {
        setErrorText('加载优先级规则失败');
      }
    } catch {
      if (seq === rulesReqSeqRef.current) setErrorText('加载优先级规则失败');
    } finally {
      if (seq === rulesReqSeqRef.current) setLoading(false);
    }
  }, [store]);

  React.useEffect(() => {
    void loadRules();
  }, [loadRules]);

  const loadSafeLists = React.useCallback(async () => {
    try {
      const [protRes, setRes] = await Promise.all([
        store.apiFetch<{ recipients?: Array<string | { id?: string; displayName?: string; email?: string; kind?: string }> }>('/protected-recipients'),
        store.apiFetch<{ trustedImageSenders?: string[]; internalDomains?: string[] }>('/settings'),
      ]);
      setSafeLists({
        protectedRecipients: protRes.ok && Array.isArray(protRes.data?.recipients) ? protRes.data.recipients : [],
        trustedImageSenders: setRes.ok && Array.isArray(setRes.data?.trustedImageSenders) ? setRes.data.trustedImageSenders : [],
        internalDomains: setRes.ok && Array.isArray(setRes.data?.internalDomains) ? setRes.data.internalDomains : [],
      });
    } catch {
      // Keep rules panel usable even when safe-list endpoints are unavailable in mock tests.
    }
  }, [store]);

  const settingsSigRef = React.useRef('');
  React.useEffect(() => {
    const initSnap = store.getSnapshot?.();
    const initSettings = initSnap?.bootstrap?.settings;
    settingsSigRef.current = JSON.stringify([
      initSettings?.internalDomains ?? [],
      initSettings?.trustedImageSenders ?? [],
      initSnap?.safeListsVersion ?? 0,
    ]);
    void loadSafeLists();
    if (typeof store.subscribe !== 'function') return undefined;
    return store.subscribe(() => {
      const nextSnap = store.getSnapshot?.();
      const settings = nextSnap?.bootstrap?.settings;
      const sig = JSON.stringify([
        settings?.internalDomains ?? [],
        settings?.trustedImageSenders ?? [],
        nextSnap?.safeListsVersion ?? 0,
      ]);
      if (settingsSigRef.current !== sig) {
        settingsSigRef.current = sig;
        void loadSafeLists();
      }
    });
  }, [loadSafeLists, store]);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const match = {
      fromDomains: splitKeywords(fromDomains),
      fromEmails: splitKeywords(fromEmails),
      subjectKeywords: splitKeywords(subjectKeywords),
      toOnly,
    };
    if (!label.trim()) {
      setErrorText('请填写规则名称');
      return;
    }
    if (match.fromDomains.length === 0 && match.fromEmails.length === 0 && match.subjectKeywords.length === 0) {
      setErrorText('请至少填写域名、发件人或主题关键词之一');
      return;
    }
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<MailPriorityRule>('/priority-rules', {
        method: 'POST',
        body: JSON.stringify({
          label: label.trim(),
          mode,
          targetPriority: mode === 'watch' ? 'P1' : targetPriority,
          enabled: true,
          match: mode === 'fixed' && targetPriority === 'P0' ? { ...match, toOnly: true } : match,
        }),
      });
      if (res.ok) {
        setLabel('');
        setFromDomains('');
        setFromEmails('');
        setSubjectKeywords('');
        setToOnly(false);
        setPreview(null);
        setCreateOpen(false);
        await loadRules();
        store.announce('已新增优先级规则');
      } else {
        setErrorText('新增规则失败，请检查输入格式');
      }
    } catch {
      setErrorText('新增规则失败，请检查输入格式');
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (rule: MailPriorityRule) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await store.apiFetch<MailPriorityRule>(`/priority-rules/${encodeURIComponent(rule.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      if (res.ok) {
        setPreview(null);
        await loadRules();
      } else {
        setErrorText('更新规则状态失败，请稍后重试');
      }
    } catch {
      setErrorText('更新规则状态失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (rule: MailPriorityRule) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await store.apiFetch(`/priority-rules/${encodeURIComponent(rule.id)}`, { method: 'DELETE' });
      if (res.ok) {
        confirmDelete.disarm();
        setPreview(null);
        await loadRules();
        store.announce('已删除优先级规则');
      } else {
        setErrorText('删除规则失败，请稍后重试');
      }
    } catch {
      setErrorText('删除规则失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const handleMove = async (rule: MailPriorityRule, direction: -1 | 1) => {
    if (busy) return;
    const group = rules.filter((r) => r.mode === rule.mode).sort((a, b) => a.ordinal - b.ordinal);
    const idx = group.findIndex((r) => r.id === rule.id);
    const nextIdx = idx + direction;
    if (idx < 0 || nextIdx < 0 || nextIdx >= group.length) return;
    const ids = group.map((r) => r.id);
    [ids[idx], ids[nextIdx]] = [ids[nextIdx], ids[idx]];
    setBusy(true);
    try {
      const res = await store.apiFetch('/priority-rules/reorder', {
        method: 'POST',
        body: JSON.stringify({ mode: rule.mode, orderedIds: ids }),
      });
      if (res.ok) {
        setPreview(null);
        await loadRules();
      } else {
        setErrorText('调整规则顺序失败，请稍后重试');
      }
    } catch {
      setErrorText('调整规则顺序失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const handleReorderDrop = async (sourceId: string, targetId: string, targetMode: 'fixed' | 'watch') => {
    setDraggingRule(null);
    setDragOverRuleId(null);
    if (busy || !sourceId || sourceId === targetId) return;
    const sourceRule = rules.find((r) => r.id === sourceId);
    if (!sourceRule || sourceRule.mode !== targetMode) return;
    const group = rules.filter((r) => r.mode === targetMode).sort((a, b) => a.ordinal - b.ordinal);
    const fromIdx = group.findIndex((r) => r.id === sourceId);
    const toIdx = group.findIndex((r) => r.id === targetId);
    if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
    const ids = group.map((r) => r.id);
    const [moved] = ids.splice(fromIdx, 1);
    ids.splice(toIdx, 0, moved);
    setBusy(true);
    try {
      const res = await store.apiFetch('/priority-rules/reorder', {
        method: 'POST',
        body: JSON.stringify({ mode: targetMode, orderedIds: ids }),
      });
      if (res.ok) {
        setPreview(null);
        await loadRules();
        store.announce('已更新规则排序');
      } else {
        setErrorText('调整规则顺序失败，请稍后重试');
      }
    } catch {
      setErrorText('调整规则顺序失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const beginEditRule = (rule: MailPriorityRule) => {
    setEditingRule(rule);
    setEditLabel(rule.label);
    setEditDomains(rule.match.fromDomains.join(', '));
    setEditEmails(rule.match.fromEmails.join(', '));
    setEditKeywords(rule.match.subjectKeywords.join(', '));
    setEditToOnly(rule.mode === 'fixed' && rule.targetPriority === 'P0' ? true : rule.match.toOnly);
    confirmDelete.disarm();
    setErrorText('');
  };

  const handleSaveRuleEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !editingRule) return;
    const match = {
      fromDomains: splitKeywords(editDomains),
      fromEmails: splitKeywords(editEmails),
      subjectKeywords: splitKeywords(editKeywords),
      toOnly: editingRule.mode === 'fixed' && editingRule.targetPriority === 'P0' ? true : editToOnly,
    };
    if (!editLabel.trim()) {
      setErrorText('请填写规则名称');
      return;
    }
    if (match.fromDomains.length === 0 && match.fromEmails.length === 0 && match.subjectKeywords.length === 0) {
      setErrorText('请至少填写域名、发件人或主题关键词之一');
      return;
    }
    setBusy(true);
    setErrorText('');
    try {
      const res = await store.apiFetch<MailPriorityRule>(`/priority-rules/${encodeURIComponent(editingRule.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ label: editLabel.trim(), match }),
      });
      if (res.ok) {
        setEditingRule(null);
        setPreview(null);
        await loadRules();
        store.announce('已更新优先级规则');
      } else {
        setErrorText('更新规则失败，请检查输入格式');
      }
    } catch {
      setErrorText('更新规则失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  const handleRecalc = async (dryRun: boolean) => {
    if (busy) return;
    setBusy(true);
    setErrorText('');
    setSamplesExpanded(false);
    try {
      const res = await store.apiFetch<RecalcPreview>('/priority-rules/recalculate', {
        method: 'POST',
        body: JSON.stringify({ dryRun }),
      });
      if (res.ok) {
        setPreview(res.data);
        if (!dryRun) {
          await loadRules();
          store.announce(`已完成历史重算，更新 ${res.data.changedCount} 封邮件`);
        }
      } else {
        setErrorText(dryRun ? '预览影响失败' : '应用重算失败');
      }
    } catch {
      setErrorText(dryRun ? '预览影响失败，请稍后重试' : '应用重算失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fmail-wb-card" data-testid="fmail-priority-rules-panel">
      <div className="fmail-wb-card-head">
        <div>
          <h3 className="fmail-wb-card-title fmail-wb-card-title-row">
            <IconSliders size={15} />
            <span>优先级规则</span>
            <span className="fmail-badge" data-tone="ok" data-testid="fmail-rules-manual-guardrail">
              保留用户手动判级，绝不覆盖
            </span>
          </h3>
          <p className="fmail-wb-item-meta">
            固定规则优先（“紧急”仅在主送本人时生效）；关注规则仅将“普通”邮件提级为“重要”。
          </p>
        </div>
        <div className="fmail-batch-actions">
          <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => void handleRecalc(true)}>
            预览影响
          </button>
          <button
            type="button"
            className="fmail-btn fmail-btn-compact"
            data-variant="accent"
            disabled={busy || !preview || !preview.dryRun || preview.changedCount === 0}
            onClick={() => void handleRecalc(false)}
          >
            确认应用重算
          </button>
          <button
            type="button"
            className="fmail-btn fmail-btn-compact"
            aria-expanded={createOpen}
            onClick={() => setCreateOpen((prev) => !prev)}
          >
            <IconPlus size={13} />
            <span>{createOpen ? '收起新建' : '新增规则'}</span>
          </button>
        </div>
      </div>

      {latestReceipt ? (
        <div className="fmail-wb-item-meta">
          上次重算：扫描 {latestReceipt.evaluatedCount} 封，更新 {latestReceipt.changedCount} 封（{new Date(latestReceipt.appliedAt).toLocaleString('zh-CN')}）
        </div>
      ) : null}

      {preview ? (
        <div className={preview.dryRun ? 'fmail-wb-conflict' : 'fmail-wb-item'} role="status" data-testid="fmail-rules-preview-card">
          <div className="fmail-wb-item-main">
            <strong>
              {preview.dryRun ? '重算预览：' : '已应用重算：'}
              扫描前 {preview.evaluatedCount} 封，变更 {preview.changedCount} 封（紧急 {preview.breakdown.P0} / 重要 {preview.breakdown.P1} / 普通 {preview.breakdown.P2}）
            </strong>
            {typeof preview.skippedManualCount === 'number' ? (
              <div className="fmail-wb-item-meta" data-testid="fmail-rules-skipped-manual">
                已自动跳过 {preview.skippedManualCount} 封手动标记过的邮件（绝不覆盖你的手动判级）
              </div>
            ) : null}
            {preview.samples && preview.samples.length > 0 ? (
              <div className="fmail-rules-samples">
                <button
                  type="button"
                  className="fmail-inline-link"
                  aria-expanded={samplesExpanded}
                  onClick={() => setSamplesExpanded((prev) => !prev)}
                >
                  {samplesExpanded ? '收起变更明细' : `查看前 ${preview.samples.length} / 共 ${preview.changedCount} 封变更明细`}
                </button>
                {samplesExpanded ? (
                  <ul className="fmail-rules-sample-list" role="list">
                    {preview.samples.map((s) => (
                      <li key={s.messageId} className="fmail-wb-item-meta">
                        {s.subject || '（无主题）'}：{formatPriorityLabel(s.fromPriority) || '新'} → {formatPriorityLabel(s.toPriority) || s.toPriority}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {errorText ? <div className="fmail-danger-note" role="alert">{errorText}</div> : null}

      {createOpen ? (
      <form className="fmail-wb-form fmail-wb-edit-form" data-testid="fmail-rules-create-form" onSubmit={(e) => void handleCreate(e)}>
        <div className="fmail-form-row-stretch">
          <input
            className="fmail-wb-input fmail-wb-grow"
            placeholder="规则名称"
            aria-label="规则名称"
            maxLength={80}
            value={label}
            onKeyDown={guardImeEnter}
            onChange={(e) => setLabel(e.target.value)}
          />
          <select
            className="fmail-wb-select"
            aria-label="规则模式"
            value={mode}
            onChange={(e) => {
              const next = e.target.value === 'fixed' ? 'fixed' : 'watch';
              setMode(next);
              if (next === 'watch') setTargetPriority('P1');
            }}
          >
            <option value="watch">关注提级（普通→重要）</option>
            <option value="fixed">固定优先级</option>
          </select>
          {mode === 'fixed' ? (
            <select
              className="fmail-wb-select"
              aria-label="目标优先级"
              value={targetPriority}
              onChange={(e) => {
                const next = e.target.value as MailPriority;
                setTargetPriority(next);
              }}
            >
              <option value="P0">紧急（需主送本人）</option>
              <option value="P1">重要</option>
              <option value="P2">普通</option>
            </select>
          ) : null}
          <label className="fmail-wb-item-meta fmail-compose-sig-toggle">
            <input
              type="checkbox"
              checked={mode === 'fixed' && targetPriority === 'P0' ? true : toOnly}
              disabled={mode === 'fixed' && targetPriority === 'P0'}
              onChange={(e) => setToOnly(e.target.checked)}
            /> 仅主送本人
          </label>
        </div>
        <div className="fmail-form-row-stretch">
          <input
            className="fmail-wb-input fmail-wb-grow"
            placeholder="发件域名（逗号分隔）"
            aria-label="发件域名"
            value={fromDomains}
            onKeyDown={guardImeEnter}
            onChange={(e) => setFromDomains(e.target.value)}
          />
          <input
            className="fmail-wb-input fmail-wb-grow"
            placeholder="发件人邮箱"
            aria-label="发件人邮箱"
            value={fromEmails}
            onKeyDown={guardImeEnter}
            onChange={(e) => setFromEmails(e.target.value)}
          />
          <input
            className="fmail-wb-input fmail-wb-grow"
            placeholder="主题关键词"
            aria-label="主题关键词"
            value={subjectKeywords}
            onKeyDown={guardImeEnter}
            onChange={(e) => setSubjectKeywords(e.target.value)}
          />
          <button type="submit" className="fmail-btn" data-variant="accent" disabled={busy}>
            <IconPlus size={13} />
            <span>添加规则</span>
          </button>
        </div>
      </form>
      ) : null}

      {loading && rules.length === 0 ? (
        <div className="fmail-wb-loading" aria-busy="true" aria-label="正在加载规则">
          <div className="fmail-skeleton-line fmail-skeleton-md" />
          <div className="fmail-skeleton-line fmail-skeleton-sm" />
        </div>
      ) : rules.length === 0 ? (
        <div className="fmail-wb-item-meta">尚未配置自定义规则，当前使用系统默认优先级规则。</div>
      ) : (
        (['fixed', 'watch'] as const).map((groupMode) => {
          const group = rules.filter((r) => r.mode === groupMode).sort((a, b) => a.ordinal - b.ordinal);
          if (group.length === 0) return null;
          return (
            <div key={groupMode} className="fmail-wb-section">
              <h4 className="fmail-rule-group-title">{groupMode === 'fixed' ? '固定规则' : '关注规则'}（{group.length}）</h4>
              <ul className="fmail-wb-list" role="list">
                {group.map((rule, pos) => {
                  const isFirst = pos <= 0;
                  const isLast = pos >= group.length - 1;
                  const canDrag = !busy && editingRule?.id !== rule.id;
                  return (
                    <li
                      key={rule.id}
                      className="fmail-wb-item"
                      draggable={canDrag}
                      data-dragging={draggingRule?.id === rule.id ? 'true' : undefined}
                      data-drag-over={dragOverRuleId === rule.id && draggingRule?.mode === rule.mode && draggingRule.id !== rule.id ? 'true' : undefined}
                      onDragStart={(e) => {
                        if (!canDrag) return;
                        setDraggingRule({ id: rule.id, mode: rule.mode });
                        e.dataTransfer?.setData?.('text/plain', rule.id);
                      }}
                      onDragOver={(e) => {
                        if (!draggingRule || draggingRule.mode !== rule.mode || draggingRule.id === rule.id) return;
                        e.preventDefault();
                        if (dragOverRuleId !== rule.id) setDragOverRuleId(rule.id);
                      }}
                      onDragLeave={(e) => {
                        const target = e.currentTarget as HTMLElement;
                        if (e.relatedTarget instanceof Node && target.contains(e.relatedTarget)) return;
                        if (dragOverRuleId === rule.id) setDragOverRuleId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const sourceId = draggingRule?.id || e.dataTransfer?.getData?.('text/plain') || '';
                        void handleReorderDrop(sourceId, rule.id, rule.mode);
                      }}
                      onDragEnd={() => {
                        setDraggingRule(null);
                        setDragOverRuleId(null);
                      }}
                    >
                      {editingRule?.id === rule.id ? (
                        <form className="fmail-wb-form fmail-wb-edit-form" onSubmit={(e) => void handleSaveRuleEdit(e)}>
                          <div className="fmail-form-row-stretch">
                            <input
                              className="fmail-wb-input fmail-wb-grow"
                              aria-label="编辑规则名称"
                              maxLength={80}
                              value={editLabel}
                              onKeyDown={guardImeEnter}
                              onChange={(e) => setEditLabel(e.target.value)}
                            />
                            <label className="fmail-wb-item-meta fmail-compose-sig-toggle">
                              <input
                                type="checkbox"
                                checked={rule.mode === 'fixed' && rule.targetPriority === 'P0' ? true : editToOnly}
                                disabled={rule.mode === 'fixed' && rule.targetPriority === 'P0'}
                                onChange={(e) => setEditToOnly(e.target.checked)}
                              /> 仅主送本人
                            </label>
                          </div>
                          <div className="fmail-form-row-stretch">
                            <input
                              className="fmail-wb-input fmail-wb-grow"
                              aria-label="编辑发件域名"
                              placeholder="发件域名（逗号分隔）"
                              value={editDomains}
                              onKeyDown={guardImeEnter}
                              onChange={(e) => setEditDomains(e.target.value)}
                            />
                            <input
                              className="fmail-wb-input fmail-wb-grow"
                              aria-label="编辑发件人邮箱"
                              placeholder="发件人邮箱"
                              value={editEmails}
                              onKeyDown={guardImeEnter}
                              onChange={(e) => setEditEmails(e.target.value)}
                            />
                            <input
                              className="fmail-wb-input fmail-wb-grow"
                              aria-label="编辑主题关键词"
                              placeholder="主题关键词"
                              value={editKeywords}
                              onKeyDown={guardImeEnter}
                              onChange={(e) => setEditKeywords(e.target.value)}
                            />
                          </div>
                          <div className="fmail-batch-actions">
                            <button type="submit" className="fmail-btn fmail-btn-compact" data-variant="accent" disabled={busy}>保存</button>
                            <button type="button" className="fmail-btn fmail-btn-compact" onClick={() => setEditingRule(null)}>取消</button>
                          </div>
                        </form>
                      ) : (
                        <>
                          <span className="fmail-drag-grip" aria-hidden="true" title="拖拽调整顺序">⋮⋮</span>
                          <div className="fmail-wb-item-main">
                            <span className="fmail-wb-item-title">
                              <span className="fmail-badge">顺序 #{pos + 1}</span>{' '}
                              <span className="fmail-prio-badge" data-prio={rule.targetPriority}>{formatPriorityLabel(rule.targetPriority)}</span>{' '}
                              {rule.label}（{rule.mode === 'fixed' ? '固定' : '关注'}）
                              {!rule.enabled ? <> <span className="fmail-badge">已停用</span></> : null}
                            </span>
                            <span className="fmail-wb-item-meta">
                              {[
                                rule.match.fromDomains.length ? `域名：${rule.match.fromDomains.join(',')}` : '',
                                rule.match.fromEmails.length ? `发件人：${rule.match.fromEmails.join(',')}` : '',
                                rule.match.subjectKeywords.length ? `主题：${rule.match.subjectKeywords.join(',')}` : '',
                                rule.match.toOnly ? '仅主送本人' : '',
                                `命中 ${rule.hitCount ?? 0} 封历史往来`,
                              ].filter(Boolean).join(' · ')}
                            </span>
                          </div>
                          <div className="fmail-batch-actions">
                            <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy || isFirst} onClick={() => void handleMove(rule, -1)}>上移</button>
                            <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy || isLast} onClick={() => void handleMove(rule, 1)}>下移</button>
                            <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => beginEditRule(rule)}>编辑</button>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={rule.enabled}
                              className="fmail-rules-switch"
                              data-checked={rule.enabled ? 'true' : 'false'}
                              disabled={busy}
                              onClick={() => void handleToggle(rule)}
                            >
                              {rule.enabled ? '已启用' : '已停用'}
                            </button>
                            {confirmDelete.isArmed(rule.id) ? (
                              <>
                                <button
                                  type="button"
                                  className="fmail-btn fmail-btn-compact"
                                  data-variant="danger"
                                  disabled={busy}
                                  onClick={() => void handleDelete(rule)}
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
                              <button type="button" className="fmail-btn fmail-btn-compact" disabled={busy} onClick={() => confirmDelete.arm(rule.id)}>删除</button>
                            )}
                          </div>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })
      )}

      {safeLists ? (
        <section className="fmail-wb-section fmail-safe-lists-card" data-testid="fmail-safe-lists-card">
          <div className="fmail-wb-card-head">
            <h4 className="fmail-wb-card-title">安全名单（与设置页实时同步）</h4>
            {onOpenSettings ? (
              <button type="button" className="fmail-inline-link" onClick={onOpenSettings}>
                前往设置 ↗
              </button>
            ) : null}
          </div>
          <div className="fmail-safe-lists-grid">
            <div className="fmail-safe-list-box">
              <span className="fmail-wb-item-title">受保护收件人（{safeLists.protectedRecipients.length}）</span>
              <span className="fmail-wb-item-meta">
                {safeLists.protectedRecipients.length > 0
                  ? safeLists.protectedRecipients.slice(0, 6).map((r, idx) => {
                      const label = typeof r === 'string' ? r : (r.displayName || r.email || '受保护联系人');
                      const email = typeof r === 'string' ? r : (r.email || '');
                      const host = email.includes('@') ? email.split('@').pop()!.toLowerCase().replace(/^\./u, '') : '';
                      const effectiveDomains = [
                        ...(Array.isArray(store.getSnapshot?.()?.bootstrap?.effectiveInternalDomains) ? store.getSnapshot?.()!.bootstrap!.effectiveInternalDomains! : []),
                        ...safeLists.internalDomains,
                      ].map((d) => String(d ?? '').trim().toLowerCase().replace(/^\./u, '')).filter(Boolean);
                      const isInternal = Boolean(host && effectiveDomains.some((d) => host === d || host.endsWith(`.${d}`)));
                      return (
                        <span key={`${email || label}-${idx}`} className="fmail-safe-list-chip">
                          <span>{label}</span>
                          {email ? (
                            <span className="fmail-badge" data-tone={isInternal ? 'accent' : 'warn'}>
                              {isInternal ? '内部核心' : '外部保护'}
                            </span>
                          ) : null}
                        </span>
                      );
                    })
                  : '暂未配置受保护收件人（可在设置页添加外部保护或内部核心联系人）'}
              </span>
            </div>
            <div className="fmail-safe-list-box">
              <span className="fmail-wb-item-title">外部图片信任发件人（{safeLists.trustedImageSenders.length}）</span>
              <span className="fmail-wb-item-meta">
                {safeLists.trustedImageSenders.length > 0
                  ? safeLists.trustedImageSenders.slice(0, 6).join(' · ')
                  : '默认拦截所有外链图片，保护隐私与防追踪'}
              </span>
            </div>
            <div className="fmail-safe-list-box">
              <span className="fmail-wb-item-title">内部域名（{safeLists.internalDomains.length}）</span>
              <span className="fmail-wb-item-meta">
                {safeLists.internalDomains.length > 0
                  ? safeLists.internalDomains.join(' · ')
                  : '未配置内部域名白名单'}
              </span>
            </div>
          </div>
        </section>
      ) : null}
    </div>
  );
}
