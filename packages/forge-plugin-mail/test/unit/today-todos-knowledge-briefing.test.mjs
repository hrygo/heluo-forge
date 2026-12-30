import assert from 'node:assert/strict';
import test from 'node:test';

import { buildDeterministicBriefing } from '../../src/domain/briefing-prep.mjs';
import {
  attentionRank,
  computeReportSignals,
  extractPromotedP2Risks,
  isValidCalendarDate,
  resolveDeadlineDisplay,
  sortDailyActions,
} from '../../src/domain/daily-view-model.mjs';
import {
  createCardFromMessage,
  createKnowledgeCard,
  deleteKnowledgeCard,
  listKnowledgeCardRevisions,
  listKnowledgeCards,
  restoreKnowledgeCard,
  transitionKnowledgeCardStatus,
  updateKnowledgeCard,
} from '../../src/domain/knowledge.mjs';
import { buildTodaySnapshot } from '../../src/domain/today.mjs';
import { createTodo, deleteTodo, listTodos, updateTodo } from '../../src/domain/todos.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';

const addr = (local) => `${local}@corp.example`;

function setupDb() {
  const db = openMailDatabase(':memory:');
  ensureAccountBinding(db, {
    accountId: 'acc_1',
    employeeScope: 'iss:acc_1',
    mailboxEmail: addr('alice'),
    nowIso: '2026-12-28T00:00:00.000Z',
  });
  db.prepare(
    `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
     VALUES ('acc_1', 'inbox', '收件箱', 'inbox', 0, '2026-12-28T00:00:00.000Z')`,
  ).run();
  return db;
}

function insertMsg(db, { id, seq, subject, bodyText = '', spamState = 'clean', priority = 'P2', receivedAt }) {
  db.prepare(
    `INSERT INTO mail_message (
       account_id, message_id, ingest_seq, server_mid, folder_id, direction, is_read,
       spam_state, spam_source, spam_rule_version, from_addr, to_json, cc_json,
       subject, received_at, snippet, body_text, raw_headers_whitelist_json, updated_at
     ) VALUES ('acc_1', ?, ?, ?, 'inbox', 'inbound', 0, ?, 'folder_role', 'v1', ?, '[]', '[]', ?, ?, ?, ?, '{}', ?)`,
  ).run(id, seq, `sm_${id}`, spamState, addr('bob'), subject, receivedAt, bodyText.slice(0, 120), bodyText, receivedAt);
  db.prepare(
    `INSERT INTO mail_triage (account_id, message_id, priority, priority_source, triage_state, updated_at)
     VALUES ('acc_1', ?, ?, 'system_default', 'open', ?)`,
  ).run(id, priority, receivedAt);
}

test('todos CRUD enforces optimistic locking and rejects invalid calendar dates', () => {
  const db = setupDb();
  try {
    assert.throws(
      () => createTodo(db, { accountId: 'acc_1', title: 'Bad date', dueDate: '2026-02-30' }),
      (err) => err?.code === 'INVALID_INPUT',
    );
    const todo = createTodo(db, { accountId: 'acc_1', title: '提交总结', priority: 'high', dueDate: '2026-12-31' });
    assert.equal(todo.version, 1);

    const updated = updateTodo(db, { accountId: 'acc_1', todoId: todo.id, expectedVersion: 1, patch: { status: 'done' } });
    assert.equal(updated.version, 2);
    assert.equal(updated.status, 'done');

    assert.throws(
      () => updateTodo(db, { accountId: 'acc_1', todoId: todo.id, expectedVersion: 1, patch: { title: 'stale' } }),
      (err) => err?.code === 'STALE_REVISION',
    );
    assert.equal(listTodos(db, { accountId: 'acc_1', status: 'done' }).length, 1);
    deleteTodo(db, { accountId: 'acc_1', todoId: todo.id });
    assert.equal(listTodos(db, { accountId: 'acc_1' }).length, 0);
  } finally {
    closeMailDatabase(db);
  }
});

test('knowledge cards enforce draft -> confirmed -> archived state machine and exclude spam sources', () => {
  const db = setupDb();
  try {
    insertMsg(db, { id: 'm_clean', seq: 1, subject: '发布基线结论', bodyText: '采用方案 A', receivedAt: '2026-12-28T08:00:00.000Z' });
    insertMsg(db, { id: 'm_spam', seq: 2, subject: '垃圾广告', spamState: 'spam', receivedAt: '2026-12-28T08:00:00.000Z' });

    assert.throws(() => createCardFromMessage(db, { accountId: 'acc_1', messageId: 'm_spam' }), (err) => err?.code === 'INVALID_INPUT');

    const card = createCardFromMessage(db, { accountId: 'acc_1', messageId: 'm_clean' });
    assert.equal(card.status, 'draft');
    const edited = updateKnowledgeCard(db, { accountId: 'acc_1', cardId: card.id, expectedVersion: 1, patch: { summary: '采用方案 A，下周评审' } });
    assert.equal(edited.version, 2);
    const confirmed = transitionKnowledgeCardStatus(db, { accountId: 'acc_1', cardId: card.id, expectedVersion: 2, targetStatus: 'confirmed' });
    assert.equal(confirmed.status, 'confirmed');
    const archived = transitionKnowledgeCardStatus(db, { accountId: 'acc_1', cardId: card.id, expectedVersion: 3, targetStatus: 'archived' });
    assert.equal(archived.status, 'archived');
    assert.throws(
      () => transitionKnowledgeCardStatus(db, { accountId: 'acc_1', cardId: card.id, expectedVersion: 4, targetStatus: 'confirmed' }),
      (err) => err?.code === 'STALE_REVISION',
    );
    // A11: archived card can be restored to draft or confirmed, and deleted with CAS check.
    const restoredDraft = restoreKnowledgeCard(db, { accountId: 'acc_1', cardId: card.id, expectedVersion: 4, targetStatus: 'draft' });
    assert.equal(restoredDraft.status, 'draft');
    const reArchived = transitionKnowledgeCardStatus(db, { accountId: 'acc_1', cardId: card.id, expectedVersion: restoredDraft.version, targetStatus: 'archived' });
    const restoredConf = restoreKnowledgeCard(db, { accountId: 'acc_1', cardId: card.id, expectedVersion: reArchived.version, targetStatus: 'confirmed' });
    assert.equal(restoredConf.status, 'confirmed');

    // v10 revision snapshots cover every transition in descending version order and isolate accounts.
    const history = listKnowledgeCardRevisions(db, { accountId: 'acc_1', cardId: card.id });
    assert.equal(history.currentVersion, 7);
    assert.deepEqual(history.revisions.map((r) => [r.version, r.changeAction, r.status]), [
      [7, 'restore', 'confirmed'],
      [6, 'archive', 'archived'],
      [5, 'restore', 'draft'],
      [4, 'archive', 'archived'],
      [3, 'confirm', 'confirmed'],
      [2, 'update', 'draft'],
      [1, 'create', 'draft'],
    ]);
    assert.throws(
      () => listKnowledgeCardRevisions(db, { accountId: 'acc_other', cardId: card.id }),
      (err) => err?.code === 'NOT_FOUND',
    );

    assert.deepEqual(deleteKnowledgeCard(db, { accountId: 'acc_1', cardId: card.id, expectedVersion: restoredConf.version }), { deleted: true, id: card.id });
    assert.equal(
      db.prepare('SELECT COUNT(*) AS c FROM mail_knowledge_revision WHERE account_id = ? AND card_id = ?').get('acc_1', card.id).c,
      0,
    );

    assert.equal(createKnowledgeCard(db, { accountId: 'acc_1', title: 'Draft 2', summary: 'text' }).status, 'draft');
    assert.equal(listKnowledgeCards(db, { accountId: 'acc_1', status: 'archived' }).length, 0);
  } finally {
    closeMailDatabase(db);
  }
});

test('daily-view-model enforces P2 promotion without double counting, 6-level sort, and deadline conflict detection', () => {
  assert.equal(isValidCalendarDate('2026-02-28'), true);
  assert.equal(isValidCalendarDate('2026-02-30'), false);

  const msgs = [
    { level: 'P0', risk: '' },
    { level: 'P2', risk: '存在逾期风险' },
    { level: 'P2', risk: '' },
  ];
  const promoted = extractPromotedP2Risks(msgs);
  assert.equal(promoted.length, 1);
  assert.equal(promoted[0].promoted_from_p2, true);
  const sig = computeReportSignals({ messages: msgs, actions: [{ disposition: 'create' }], counts: { p0: 1, p1: 0, p2: 2 } });
  assert.equal(sig.signals.risk_count, 1);
  assert.equal(sig.signals.action_create_count, 1);

  const sorted = sortDailyActions([
    { level: 'P2', disposition: 'create', priority: 'low', deadline: '2026-02-30', mail_index: 0 },
    { level: 'P0', disposition: 'create', priority: 'normal', deadline: '2026-02-30', mail_index: 5 },
    { level: 'P0', disposition: 'create', priority: 'medium', deadline: '2026-12-30', mail_index: 2 },
    { level: 'P0', disposition: 'create', priority: 'high', deadline: '2026-12-31', mail_index: 1 },
  ]);
  assert.deepEqual(sorted.map((a) => a.mail_index), [1, 2, 5, 0]);

  const conflict = resolveDeadlineDisplay({
    deadline: '2026-12-30',
    deadline_sources: [
      { role: 'mentioned', applies_to: 'action', date: '2026-12-30' },
      { role: 'mentioned', applies_to: 'action', date: '2026-12-31' },
    ],
  });
  assert.equal(conflict.hasConflict, true);
  assert.equal(conflict.conflicts.length, 1);
});

test('briefing-prep short-circuits empty window, excludes spam/unknown, and feeds Today snapshot', () => {
  const db = setupDb();
  const nowMs = Date.parse('2026-12-28T10:00:00.000Z');
  try {
    const empty = buildDeterministicBriefing(db, { accountId: 'acc_1', sinceHours: 24, nowMs });
    assert.equal(empty.emptyWindow, true);
    assert.equal(empty.counts.total, 0);

    insertMsg(db, { id: 'b_spam', seq: 1, subject: '逾期警告垃圾', bodyText: '2026-12-29 逾期', spamState: 'spam', receivedAt: '2026-12-28T09:00:00.000Z' });
    insertMsg(db, { id: 'b_p2_risk', seq: 2, subject: '系统公告', bodyText: '接口异常风险，请关注 2026-12-30', priority: 'P2', receivedAt: '2026-12-28T09:30:00.000Z' });
    insertMsg(db, { id: 'b_p0', seq: 3, subject: '请审批上线方案', bodyText: '请在 2026-12-29 前审批，或 2026-12-31 完成', priority: 'P0', receivedAt: '2026-12-28T09:40:00.000Z' });

    const briefing = buildDeterministicBriefing(db, { accountId: 'acc_1', sinceHours: 24, nowMs });
    assert.equal(briefing.emptyWindow, false);
    assert.equal(briefing.counts.total, 2, 'spam message must be excluded');
    assert.equal(briefing.counts.p2, 1, 'promoted P2 risk must not double count counts.p2');
    assert.equal(briefing.promotedP2Risks.length, 1);
    assert.equal(briefing.actions[0].deadlineDisplay.hasConflict, true);

    db.prepare("UPDATE mail_folder SET unread_count = 2 WHERE account_id = 'acc_1' AND folder_id = 'inbox'").run();
    insertMsg(db, { id: 'b_p2_read', seq: 4, subject: '已读普通通知', bodyText: '日常公告', priority: 'P2', receivedAt: '2026-12-28T09:45:00.000Z' });
    db.prepare("UPDATE mail_message SET is_read = 1 WHERE account_id = 'acc_1' AND message_id = 'b_p2_read'").run();
    db.prepare(
      `INSERT INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES ('acc_1', 'archive_box', '已归档', 'archive', 1, '2026-12-28T09:00:00.000Z')`,
    ).run();
    insertMsg(db, { id: 'b_archive_unread', seq: 5, subject: '已归档未读', bodyText: '不应出现在收件箱待阅兜底', priority: 'P2', receivedAt: '2026-12-28T09:50:00.000Z' });
    db.prepare("UPDATE mail_message SET folder_id = 'archive_box' WHERE account_id = 'acc_1' AND message_id = 'b_archive_unread'").run();
    const today = buildTodaySnapshot(db, { accountId: 'acc_1', nowMs });
    assert.equal(today.counts.unreadClean, 2);
    assert.equal(today.counts.inboxUnread, 2);
    assert.equal(today.counts.cachedInboxUnread, 2);
    assert.equal(today.focusMessages.length, 1);
    assert.equal(today.focusMessages[0].priority, 'P0');
    assert.deepEqual(today.todayUnreadMessages.map((m) => m.id), ['b_p2_risk']);
    assert.deepEqual(today.views.today.unreadFallback.map((m) => m.id), ['b_p2_risk']);
  } finally {
    closeMailDatabase(db);
  }
});

test('M10-02: attentionRank ranks risk < evidence_gaps/unknown < regular and orders briefing groups', () => {
  assert.equal(attentionRank({ risk: '逾期风险', evidence_gaps: [], action_state: 'pending' }), 0);
  assert.equal(attentionRank({ risk: '', evidence_gaps: ['尚未回复或标记处理'], action_state: 'pending' }), 1);
  assert.equal(attentionRank({ risk: '', evidence_gaps: [], action_state: 'unknown' }), 1);
  assert.equal(attentionRank({ risk: '', evidence_gaps: [], action_state: 'pending' }), 2);

  const db = setupDb();
  const nowMs = Date.parse('2026-12-28T10:00:00.000Z');
  try {
    // m_reg: read P0 (rank 2), m_gap: unread P0 (rank 1), m_risk: read P0 with risk keyword (rank 0)
    insertMsg(db, { id: 'm_reg', seq: 1, subject: '常规评审确认', bodyText: '请确认会议时间', priority: 'P0', receivedAt: '2026-12-28T09:50:00.000Z' });
    db.prepare("UPDATE mail_message SET is_read = 1 WHERE account_id = 'acc_1' AND message_id = 'm_reg'").run();
    insertMsg(db, { id: 'm_gap', seq: 2, subject: '未读待办审批', bodyText: '请审批立项单', priority: 'P0', receivedAt: '2026-12-28T09:40:00.000Z' });
    insertMsg(db, { id: 'm_risk', seq: 3, subject: '上线故障处理', bodyText: '存在逾期风险', priority: 'P0', receivedAt: '2026-12-28T09:30:00.000Z' });
    db.prepare("UPDATE mail_message SET is_read = 1 WHERE account_id = 'acc_1' AND message_id = 'm_risk'").run();

    const briefing = buildDeterministicBriefing(db, { accountId: 'acc_1', sinceHours: 24, nowMs });
    assert.deepEqual(briefing.groups.P0.map((m) => m.id), ['m_risk', 'm_gap', 'm_reg']);
  } finally {
    closeMailDatabase(db);
  }
});
