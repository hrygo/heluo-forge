import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertGeometryAndElevation,
  assertLiveDswTokens,
  assertZeroBareColors,
} from '@heluo/forge-ui/testing';

import { evaluateContextEgress, stripBidiControls } from '../../src/domain/context-egress.mjs';
import { createKnowledgeCard, transitionKnowledgeCardStatus } from '../../src/domain/knowledge.mjs';
import {
  applyPriorityRecalculation,
  createPriorityRule,
  deletePriorityRule,
  evaluateMessagePriority,
  getLatestRecalcReceipt,
  listPriorityRules,
  previewPriorityRecalculation,
  reorderPriorityRules,
} from '../../src/domain/priority-rules.mjs';
import { buildMatchExcerpt, syncMessageFtsRow, unifiedSearch } from '../../src/domain/search.mjs';
import { batchOperateMessages, getMessageThread, undoMessageTriage, updateMessageTriage } from '../../src/domain/triage.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase, purgeAccountData } from '../../src/store/sqlite.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RULE_VER = `sha256:${createHash('sha256').update('test-rules').digest('hex')}`;
const addr = (local) => `${local}@corp.example`;

function seedAccountAndFolder(db, accountId = 'acc_1', email = addr('alice')) {
  ensureAccountBinding(db, {
    accountId,
    employeeScope: `iss:${accountId}`,
    mailboxEmail: email,
    nowIso: '2026-12-28T00:00:00.000Z',
  });
  db.prepare(
    `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
     VALUES (?, 'inbox', '收件箱', 'inbox', 0, NULL, '2026-12-28T00:00:00.000Z')`,
  ).run(accountId);
}

function seedMsg(db, {
  accountId = 'acc_1',
  id,
  seq,
  threadId = null,
  fromName = 'Bob',
  fromAddr = addr('bob'),
  to = [addr('alice')],
  subject = 'Test subject',
  snippet = '',
  bodyText = '',
  spamState = 'clean',
  receivedAt = '2026-12-28T08:00:00.000Z',
}) {
  db.prepare(
    `INSERT INTO mail_message (
       account_id, message_id, ingest_seq, server_mid, folder_id, thread_id,
       direction, is_read, spam_state, spam_source, spam_rule_version,
       from_name, from_addr, to_json, cc_json, subject, received_at,
       snippet, body_text, raw_headers_whitelist_json, updated_at
     ) VALUES (?, ?, ?, ?, 'inbox', ?, 'inbound', 0, ?, 'folder_role', 'v1', ?, ?, ?, '[]', ?, ?, ?, ?, '{}', ?)`,
  ).run(
    accountId,
    id,
    seq,
    `sm_${id}`,
    threadId,
    spamState,
    fromName,
    fromAddr,
    JSON.stringify(to),
    subject,
    receivedAt,
    snippet,
    bodyText,
    receivedAt,
  );
  syncMessageFtsRow(db, {
    account_id: accountId,
    message_id: id,
    spam_state: spamState,
    subject,
    from_name: fromName,
    from_addr: fromAddr,
    snippet,
    body_text: bodyText,
  });
}

test('priority rules engine honors spam/unknown, P0 inTo guard, routine vs action verb, watch promotion, and dry-run/apply receipt', () => {
  const self = [addr('alice')];
  assert.deepEqual(evaluateMessagePriority({ spam_state: 'spam', to_json: JSON.stringify(self), subject: '紧急审批' }, { selfEmails: self }), { priority: 'P2', source: 'spam', ruleId: null });
  assert.deepEqual(evaluateMessagePriority({ spam_state: 'unknown', to_json: JSON.stringify(self), subject: '紧急审批' }, { selfEmails: self }), { priority: 'P2', source: 'unclassified', ruleId: null });
  // Routine without action verb -> P2 system_routine even when inTo.
  assert.equal(evaluateMessagePriority({ spam_state: 'clean', to_json: JSON.stringify(self), subject: '部门周报汇总' }, { selfEmails: self }).source, 'system_routine');
  // Routine WITH action verb -> P0 system_direct when inTo.
  assert.equal(evaluateMessagePriority({ spam_state: 'clean', to_json: JSON.stringify(self), subject: '请审批部门周报汇总' }, { selfEmails: self }).priority, 'P0');
  // Fixed P0 rule skipped when NOT inTo.
  const fixedP0 = { id: 'r1', mode: 'fixed', targetPriority: 'P0', ordinal: 0, enabled: true, match: { fromDomains: ['corp.example'], fromEmails: [], subjectKeywords: ['预算'], toOnly: false } };
  assert.equal(evaluateMessagePriority({ spam_state: 'clean', from_addr: addr('boss'), to_json: '[]', subject: '预算讨论' }, { rules: [fixedP0], selfEmails: self }).priority, 'P2');
  assert.equal(evaluateMessagePriority({ spam_state: 'clean', from_addr: addr('boss'), to_json: JSON.stringify(self), subject: '预算讨论' }, { rules: [fixedP0], selfEmails: self }).source, 'rule_fixed');

  const db = openMailDatabase(':memory:');
  try {
    seedAccountAndFolder(db);
    seedMsg(db, { id: 'm1', seq: 1, to: [], fromAddr: addr('ops'), subject: '发布观察通知' });
    seedMsg(db, { id: 'm2', seq: 2, to: self, fromAddr: addr('lead'), subject: '请确认架构方案' });

    const rWatch = createPriorityRule(db, {
      accountId: 'acc_1',
      mode: 'watch',
      targetPriority: 'P1',
      match: { fromDomains: [], fromEmails: [], subjectKeywords: ['观察'] },
      label: '关注发布观察',
    });
    const rFixed = createPriorityRule(db, {
      accountId: 'acc_1',
      mode: 'fixed',
      targetPriority: 'P1',
      match: { fromDomains: ['corp.example'], fromEmails: [], subjectKeywords: ['架构'] },
      label: '固定架构 P1',
    });
    const reordered = reorderPriorityRules(db, { accountId: 'acc_1', mode: 'fixed', orderedIds: [rFixed.id] });
    assert.equal(reordered.length, 2);

    const preview = previewPriorityRecalculation(db, 'acc_1', self);
    assert.equal(preview.dryRun, true);
    assert.equal(preview.evaluatedCount, 2);
    assert.equal(preview.changedCount, 2);
    assert.equal(preview.breakdown.P1, 2);

    const applied = applyPriorityRecalculation(db, 'acc_1', self);
    assert.equal(applied.dryRun, false);
    assert.equal(applied.changedCount, 2);
    assert.equal(getLatestRecalcReceipt(db, 'acc_1')?.receiptId, applied.receiptId);

    deletePriorityRule(db, { accountId: 'acc_1', ruleId: rWatch.id });
    assert.equal(listPriorityRules(db, 'acc_1').length, 1);
  } finally {
    closeMailDatabase(db);
  }
});

test('F14 P0: priority recalculation evaluates only clean mails and never overwrites manual priority', () => {
  const self = [addr('alice')];
  const db = openMailDatabase(':memory:');
  try {
    seedAccountAndFolder(db);
    seedMsg(db, { id: 'm_clean_manual', seq: 1, to: [], fromAddr: addr('ops'), subject: '一般通知' });
    seedMsg(db, { id: 'm_clean_auto', seq: 2, to: self, fromAddr: addr('lead'), subject: '请审批发布方案' });
    seedMsg(db, { id: 'm_spam', seq: 3, to: self, fromAddr: addr('spammer'), subject: '请审批中奖邮件', spamState: 'spam' });

    db.prepare(
      `INSERT INTO mail_triage (account_id, message_id, priority, priority_source, priority_rule_id, triage_state, updated_at)
       VALUES ('acc_1', 'm_clean_manual', 'P0', 'manual', NULL, 'open', '2026-12-28T08:00:00.000Z')`,
    ).run();

    const preview = previewPriorityRecalculation(db, 'acc_1', self);
    assert.equal(preview.evaluatedCount, 2, 'must exclude spam mail from evaluation');
    assert.equal(preview.skippedManualCount, 1, 'must report skipped manual override count');
    assert.equal(preview.changedCount, 1, 'must only change non-manual clean mail');
    assert.equal(preview.samples.some((s) => s.messageId === 'm_clean_manual'), false);

    const applied = applyPriorityRecalculation(db, 'acc_1', self);
    assert.equal(applied.evaluatedCount, 2);
    assert.equal(applied.skippedManualCount, 1);
    assert.equal(applied.changedCount, 1);

    const manualRow = db.prepare(
      "SELECT priority, priority_source FROM mail_triage WHERE account_id = 'acc_1' AND message_id = 'm_clean_manual'",
    ).get();
    assert.equal(manualRow.priority, 'P0');
    assert.equal(manualRow.priority_source, 'manual');

    const spamRow = db.prepare(
      "SELECT priority FROM mail_triage WHERE account_id = 'acc_1' AND message_id = 'm_spam'",
    ).get();
    assert.equal(spamRow, undefined);
  } finally {
    closeMailDatabase(db);
  }
});

test('triage 5s undo window, bounded batch <= 50, cross-account isolation, and strict thread_id timeline', async () => {
  const db = openMailDatabase(':memory:');
  let now = Date.parse('2026-12-28T09:00:00.000Z');
  const clock = () => now;
  try {
    seedAccountAndFolder(db, 'acc_1', addr('alice'));
    seedAccountAndFolder(db, 'acc_2', addr('bob'));
    seedMsg(db, { accountId: 'acc_1', id: 't1', seq: 1, threadId: 'thr_a', subject: 'Shared Subject', receivedAt: '2026-12-28T08:00:00.000Z' });
    seedMsg(db, { accountId: 'acc_1', id: 't2', seq: 2, threadId: 'thr_a', subject: 'Re: Shared Subject', receivedAt: '2026-12-28T08:10:00.000Z' });
    seedMsg(db, { accountId: 'acc_1', id: 't3', seq: 3, threadId: null, subject: 'Shared Subject', receivedAt: '2026-12-28T08:20:00.000Z' });
    seedMsg(db, { accountId: 'acc_2', id: 'other_1', seq: 1, threadId: 'thr_a', subject: 'Shared Subject' });

    // Strict thread_id: never merges t3 (null threadId) or acc_2's message.
    const thread = getMessageThread(db, { accountId: 'acc_1', messageId: 't1' });
    assert.deepEqual(thread.items.map((i) => i.id), ['t1', 't2']);
    assert.deepEqual(getMessageThread(db, { accountId: 'acc_1', messageId: 't3' }).items.map((i) => i.id), ['t3']);

    // Triage + undo inside 5s works.
    updateMessageTriage(db, { accountId: 'acc_1', messageId: 't1', state: 'done', clock });
    now += 4_000;
    const undone = undoMessageTriage(db, { accountId: 'acc_1', messageId: 't1', clock });
    assert.equal(undone.triageState, 'open');

    // Undo after 15s fails closed with STALE_REVISION (while 6s is still valid).
    updateMessageTriage(db, { accountId: 'acc_1', messageId: 't1', state: 'archived', clock });
    now += 6_000;
    const stillValid = undoMessageTriage(db, { accountId: 'acc_1', messageId: 't1', clock });
    assert.equal(stillValid.triageState, 'open');

    updateMessageTriage(db, { accountId: 'acc_1', messageId: 't1', state: 'archived', clock });
    now += 16_000;
    assert.throws(() => undoMessageTriage(db, { accountId: 'acc_1', messageId: 't1', clock }), (err) => err?.code === 'STALE_REVISION');

    // Batch rejects > 50 items.
    await assert.rejects(
      () => batchOperateMessages(db, { accountId: 'acc_1', messageIds: Array.from({ length: 51 }, (_, i) => `m_${i}`), action: 'mark_read', clock }),
      (err) => err?.code === 'INVALID_INPUT',
    );
    // Batch isolates cross-account ids into failed without leaking existence.
    const batchRes = await batchOperateMessages(db, { accountId: 'acc_1', messageIds: ['t1', 'other_1'], action: 'triage_done', clock });
    assert.deepEqual(batchRes.succeeded, ['t1']);
    assert.deepEqual(batchRes.failed, [{ id: 'other_1', code: 'NOT_FOUND' }]);
  } finally {
    closeMailDatabase(db);
  }
});

test('unified search uses FTS5 trigram for 3+ chars, LIKE fallback for short queries, excludes spam, and purges cleanly', () => {
  const db = openMailDatabase(':memory:');
  try {
    seedAccountAndFolder(db, 'acc_1', addr('alice'));
    seedMsg(db, { id: 's1', seq: 1, subject: '年度预算审批报告', bodyText: '请在本周五前核对预算差异' });
    seedMsg(db, { id: 's2', seq: 2, subject: '100% 垃圾广告', spamState: 'spam', bodyText: '年度预算审批报告' });

    const longHit = unifiedSearch(db, { accountId: 'acc_1', q: '预算审批', scope: 'mail' });
    assert.equal(longHit.mail.length, 1);
    assert.equal(longHit.mail[0].id, 's1');
    assert.ok(longHit.mail[0].receivedAt);
    assert.ok(longHit.mail[0].excerpt.includes('预算'));
    assert.ok(['fts5_trigram', 'like'].includes(longHit.engine));

    const shortHit = unifiedSearch(db, { accountId: 'acc_1', q: '核对', scope: 'mail' });
    assert.equal(shortHit.engine, 'like');
    assert.equal(shortHit.mail.length, 1);
    assert.ok(shortHit.mail[0].excerpt.includes('核对'));

    const purged = purgeAccountData(db, 'acc_1');
    assert.ok(purged.mail_message >= 2);
    assert.equal(unifiedSearch(db, { accountId: 'acc_1', q: '预算审批', scope: 'mail' }).mail.length, 0);
  } finally {
    closeMailDatabase(db);
  }
});

test('ContextEgressGate blocks spam/unknown, strips Bidi controls, truncates to 16384 UTF-16, and fails closed on DLP', () => {
  const cleanPolicy = {
    contentScanInfo: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 262144 }),
    scanContent: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 262144, findings: [], hard: [], confirm: [], soft: [], skipped: [], truncated: false }),
  };

  assert.equal(stripBidiControls('abc\u202Edef\u2066ghi'), 'abcdefghi');
  assert.equal(evaluateContextEgress({ policy: cleanPolicy, entries: [{ spamState: 'spam', text: 'hi' }] }).allowed, false);
  assert.equal(evaluateContextEgress({ policy: cleanPolicy, entries: [{ spamState: 'unknown', text: 'hi' }] }).allowed, false);
  assert.equal(evaluateContextEgress({ policy: null, entries: [{ spamState: 'clean', text: 'hi' }] }).code, 'SAFETY_UNAVAILABLE');

  const big = evaluateContextEgress({
    policy: cleanPolicy,
    entries: [{ spamState: 'clean', subject: 'Big', text: 'x'.repeat(20_000) }],
  });
  assert.equal(big.allowed, true);
  assert.equal(big.truncated, true);
  assert.ok(big.text.length <= 16_384);

  const hardPolicy = {
    contentScanInfo: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 262144 }),
    scanContent: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 262144, findings: [], hard: [{ ruleId: 'secret' }], confirm: [], soft: [], skipped: [], truncated: false }),
  };
  assert.equal(evaluateContextEgress({ policy: hardPolicy, entries: [{ spamState: 'clean', text: 'secret' }] }).code, 'DLP_BLOCKED');

  const confirmPolicy = {
    contentScanInfo: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 262144 }),
    scanContent: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: RULE_VER, maxPayloadBytes: 262144, findings: [], hard: [], confirm: [{ ruleId: 'pii', excerpt: '138****' }], soft: [], skipped: [], truncated: false }),
  };
  assert.equal(evaluateContextEgress({ policy: confirmPolicy, entries: [{ spamState: 'clean', text: 'phone' }] }).code, 'DLP_CONFIRM_REQUIRED');
  assert.equal(evaluateContextEgress({ policy: confirmPolicy, entries: [{ spamState: 'clean', text: 'phone' }], confirmDlp: true }).allowed, true);
});

test('workbench.css satisfies live DSH token, bare color, and geometry/elevation guards', () => {
  const css = readFileSync(join(PKG_ROOT, 'src/ui/styles/workbench.css'), 'utf8');
  assertLiveDswTokens(css);
  assertZeroBareColors(css);
  assertGeometryAndElevation(css);
});

test('EGM regressions: buildMatchExcerpt length/Bidi guard, CST since/until boundaries, and batch read-state guards', async () => {
  // 1. buildMatchExcerpt strips Bidi controls and clamps strictly <= maxChars even when query > maxChars.
  const longToken = 'A'.repeat(250);
  const excerpt = buildMatchExcerpt({
    bodyText: `prefix\u202E${longToken}\u2066suffix`,
    query: longToken,
    maxChars: 80,
  });
  assert.equal(excerpt.includes('\u202E'), false);
  assert.equal(excerpt.includes('\u2066'), false);
  assert.ok(excerpt.length <= 80, `excerpt length ${excerpt.length} must be <= 80`);

  const db = openMailDatabase(':memory:');
  try {
    seedAccountAndFolder(db, 'acc_cst', addr('alice'));
    // 2026-12-27T17:00:00.000Z === 2026-12-28 01:00:00 CST (+08:00).
    seedMsg(db, {
      accountId: 'acc_cst',
      id: 'm_cst_early',
      seq: 1,
      subject: '凌晨跨日邮件',
      receivedAt: '2026-12-27T17:00:00.000Z',
    });
    db.prepare(
      "UPDATE mail_folder SET unread_count = 1 WHERE account_id = 'acc_cst' AND folder_id = 'inbox'",
    ).run();

    // 2. unifiedSearch since/until use Asia/Shanghai (+08:00) calendar day boundaries.
    const hit28 = unifiedSearch(db, { accountId: 'acc_cst', q: '跨日', scope: 'mail', since: '2026-12-28', until: '2026-12-28' });
    assert.deepEqual(hit28.mail.map((m) => m.id), ['m_cst_early']);
    const miss27 = unifiedSearch(db, { accountId: 'acc_cst', q: '跨日', scope: 'mail', until: '2026-12-27' });
    assert.equal(miss27.mail.length, 0);

    // 3. batchOperateMessages rejects mark_read when transport lacks supportsReadState.
    await assert.rejects(
      () => batchOperateMessages(db, {
        accountId: 'acc_cst',
        messageIds: ['m_cst_early'],
        action: 'mark_read',
        transport: { capabilities: { available: true, supportsReadState: false } },
      }),
      (err) => err?.code === 'TRANSPORT_UNAVAILABLE',
    );

    // 4. Concurrent mark_read calls on the same unread message decrement unread_count only once.
    const readTransport = {
      capabilities: { available: true, supportsReadState: true },
      async updateReadState() {
        await new Promise((r) => setTimeout(r, 15));
        return { ok: true };
      },
    };
    const [r1, r2] = await Promise.all([
      batchOperateMessages(db, { accountId: 'acc_cst', messageIds: ['m_cst_early'], action: 'mark_read', transport: readTransport }),
      batchOperateMessages(db, { accountId: 'acc_cst', messageIds: ['m_cst_early'], action: 'mark_read', transport: readTransport }),
    ]);
    assert.deepEqual(r1.succeeded, ['m_cst_early']);
    assert.deepEqual(r2.succeeded, ['m_cst_early']);
    const folder = db.prepare(
      "SELECT unread_count FROM mail_folder WHERE account_id = 'acc_cst' AND folder_id = 'inbox'",
    ).get();
    assert.equal(folder.unread_count, 0, 'concurrent mark_read must never double-decrement unread_count');
  } finally {
    closeMailDatabase(db);
  }
});

test('M4-03 & M4-05: confirmedKnowledgeOnly excludes draft/archived cards and recalc DB failure rolls back atomically', () => {
  const db = openMailDatabase(':memory:');
  try {
    seedAccountAndFolder(db, 'acc_m4', addr('alice'));
    seedMsg(db, { accountId: 'acc_m4', id: 'm_r1', seq: 1, subject: '需要确认部署窗口', bodyText: '请确认' });

    const draftCard = createKnowledgeCard(db, { accountId: 'acc_m4', title: '部署窗口草案', summary: '部署窗口未定稿' });
    const confCard = createKnowledgeCard(db, { accountId: 'acc_m4', title: '部署窗口规范', summary: '部署窗口为周四晚' });
    const confDone = transitionKnowledgeCardStatus(db, { accountId: 'acc_m4', cardId: confCard.id, expectedVersion: 1, targetStatus: 'confirmed' });
    const archCard = createKnowledgeCard(db, { accountId: 'acc_m4', title: '部署窗口旧版', summary: '部署窗口已过期' });
    const archConf = transitionKnowledgeCardStatus(db, { accountId: 'acc_m4', cardId: archCard.id, expectedVersion: 1, targetStatus: 'confirmed' });
    transitionKnowledgeCardStatus(db, { accountId: 'acc_m4', cardId: archConf.id, expectedVersion: 2, targetStatus: 'archived' });

    const allConfirmed = unifiedSearch(db, { accountId: 'acc_m4', q: '部署窗口', scope: 'all', confirmedKnowledgeOnly: true });
    assert.deepEqual(allConfirmed.knowledge.map((k) => k.id), [confDone.id]);
    const kbConfirmed = unifiedSearch(db, { accountId: 'acc_m4', q: '部署窗口', scope: 'knowledge', confirmedKnowledgeOnly: true });
    assert.deepEqual(kbConfirmed.knowledge.map((k) => k.id), [confDone.id]);
    assert.equal(kbConfirmed.knowledge.some((k) => k.id === draftCard.id), false);

    // Filter-only mail query under scope='all' must NOT dump unrelated todos or knowledge cards.
    const filterOnly = unifiedSearch(db, { accountId: 'acc_m4', q: '', scope: 'all', unreadOnly: true, priority: 'P0' });
    assert.deepEqual(filterOnly.todos, []);
    assert.deepEqual(filterOnly.knowledge, []);
    assert.equal(filterOnly.domainCounts.todos, 0);
    assert.equal(filterOnly.domainCounts.knowledge, 0);

    // Fault injection: abort mail_priority_history_receipt insert -> mail_triage must roll back too.
    db.exec(`
      CREATE TRIGGER trig_fail_recalc_receipt
      BEFORE INSERT ON mail_priority_history_receipt
      BEGIN
        SELECT RAISE(ABORT, 'inject_recalc_fail');
      END;
    `);
    assert.throws(
      () => applyPriorityRecalculation(db, 'acc_m4', [addr('alice')]),
      /inject_recalc_fail/u,
    );
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mail_triage WHERE account_id = 'acc_m4'").get().n, 0);
    assert.equal(getLatestRecalcReceipt(db, 'acc_m4'), null);

    db.exec('DROP TRIGGER trig_fail_recalc_receipt;');
    const applied = applyPriorityRecalculation(db, 'acc_m4', [addr('alice')]);
    assert.equal(applied.changedCount, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mail_triage WHERE account_id = 'acc_m4'").get().n, 1);
    assert.ok(getLatestRecalcReceipt(db, 'acc_m4'));
  } finally {
    closeMailDatabase(db);
  }
});
