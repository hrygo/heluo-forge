import assert from 'node:assert/strict';
import test from 'node:test';

import {
  cancelCommitment,
  completeCommitment,
  computeReminderTier,
  createCommitment,
  deleteCommitment,
  listCommitments,
  reconcileCommitmentReceipts,
  updateCommitment,
  updateCommitmentReceipt,
} from '../../src/domain/commitments.mjs';
import {
  createKnowledgeCard,
  transitionKnowledgeCardStatus,
  updateKnowledgeCard,
} from '../../src/domain/knowledge.mjs';
import { buildTodaySnapshot, computeRepliedMessageIds } from '../../src/domain/today.mjs';
import { createTodo, listTodos, updateTodo } from '../../src/domain/todos.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase, purgeAccountData } from '../../src/store/sqlite.mjs';

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function seedAccount(db, accountId = 'acc_s5', email = addr('me')) {
  ensureAccountBinding(db, {
    accountId,
    employeeScope: `iss:${accountId}`,
    mailboxEmail: email,
    nowIso: '2026-12-28T00:00:00.000Z',
  });
  db.prepare(
    `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
     VALUES (?, 'inbox', '收件箱', 'inbox', 0, NULL, '2026-12-28T00:00:00.000Z')`,
  ).run(accountId);
  db.prepare(
    `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, sync_cursor, updated_at)
     VALUES (?, 'sent', '已发送', 'sent', 0, NULL, '2026-12-28T00:00:00.000Z')`,
  ).run(accountId);
}

function insertMsg(db, {
  accountId = 'acc_s5',
  id,
  folderId = 'inbox',
  direction = 'inbound',
  threadId = null,
  from = addr('a'),
  to = [addr('me')],
  cc = [],
  subject = 'Test',
  receivedAt = '2026-12-28T02:00:00.000Z',
  headers = {},
  seq = 1,
}) {
  db.prepare(
    `INSERT INTO mail_message (
       account_id, message_id, ingest_seq, server_mid, folder_id, direction, thread_id,
       spam_state, spam_source, spam_rule_version, from_addr, from_name, to_json, cc_json,
       subject, snippet, received_at, is_read, raw_headers_whitelist_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, 'clean', 'folder_role', 'v1', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
  ).run(
    accountId, id, seq, `sm_${id}`, folderId, direction, threadId,
    from, from.split('@')[0], JSON.stringify(to), JSON.stringify(cc),
    subject, `${subject} snippet`, receivedAt, JSON.stringify(headers), receivedAt,
  );
}

test('computeReminderTier calculates Asia/Shanghai tiers accurately', () => {
  const nowMs = Date.parse('2026-12-29T01:00:00.000Z'); // 2026-12-29 09:00 CST
  assert.equal(computeReminderTier('2026-12-28', nowMs), 'overdue');
  assert.equal(computeReminderTier('2026-12-29', nowMs), 'due_today');
  assert.equal(computeReminderTier('2026-12-30', nowMs), 'd1');
  assert.equal(computeReminderTier('2027-01-01', nowMs), 'd3');
  assert.equal(computeReminderTier('2027-01-04', nowMs), 'd7');
  assert.equal(computeReminderTier('2027-01-15', nowMs), 'scheduled');
  assert.equal(computeReminderTier('invalid', nowMs), 'none');
});

test('commitment receipt matching handles direct reply, delegate CC (never auto-confirms), cross-thread References, and completion gate', () => {
  const db = openMailDatabase(':memory:');
  try {
    seedAccount(db);
    const dispatchMsgId = `<${addr('dispatch-1')}>`;
    insertMsg(db, {
      id: 'out_1',
      folderId: 'sent',
      direction: 'outbound',
      threadId: 'th_dispatch',
      from: addr('me'),
      to: [addr('lead1'), addr('lead2'), addr('lead3')],
      subject: '季度学习通知',
      receivedAt: '2026-12-20T01:00:00.000Z',
      headers: { 'message-id': dispatchMsgId },
      seq: 1,
    });
    // Direct reply from lead1 in same thread -> confirmed
    insertMsg(db, {
      id: 'in_lead1',
      threadId: 'th_dispatch',
      from: addr('lead1'),
      to: [addr('me')],
      subject: 'Re: 季度学习通知',
      receivedAt: '2026-12-21T01:00:00.000Z',
      seq: 2,
    });
    // Delegate CC reply covering lead2 in same thread -> pending_confirmation (NEVER auto-confirmed!)
    insertMsg(db, {
      id: 'in_delegate',
      threadId: 'th_dispatch',
      from: addr('member'),
      to: [addr('me')],
      cc: [addr('lead2')],
      subject: 'Re: 季度学习通知',
      receivedAt: '2026-12-22T01:00:00.000Z',
      seq: 3,
    });
    // Cross-thread References reply from lead3 -> confirmed via references_thread
    insertMsg(db, {
      id: 'in_lead3',
      threadId: 'th_other',
      from: addr('lead3'),
      to: [addr('me')],
      subject: '专题学习回执',
      receivedAt: '2026-12-23T01:00:00.000Z',
      headers: { references: [dispatchMsgId] },
      seq: 4,
    });

    const created = createCommitment(db, {
      accountId: 'acc_s5',
      sourceMessageId: 'out_1',
      title: '季度学习派单',
      deadlineDate: '2026-12-30',
      clock: () => Date.parse('2026-12-29T01:00:00.000Z'),
    });

    assert.equal(created.counts.total, 3);
    assert.equal(created.counts.confirmed, 2);
    assert.equal(created.counts.pendingConfirmation, 1);
    assert.equal(created.counts.pending, 0);
    assert.equal(created.canComplete, false);
    assert.equal(created.reminderTier, 'd1');

    const byEmail = new Map(created.receipts.map((r) => [r.recipientEmail, r]));
    assert.equal(byEmail.get(addr('lead1')).status, 'confirmed');
    assert.equal(byEmail.get(addr('lead1')).matchedBy, 'direct_reply');
    assert.equal(byEmail.get(addr('lead2')).status, 'pending_confirmation');
    assert.equal(byEmail.get(addr('lead2')).matchedBy, 'delegate_cc');
    assert.equal(byEmail.get(addr('lead3')).status, 'confirmed');
    assert.equal(byEmail.get(addr('lead3')).matchedBy, 'references_thread');

    // Strict completion gate blocks premature closing.
    assert.throws(
      () => completeCommitment(db, { accountId: 'acc_s5', commitmentId: created.id, expectedVersion: created.version }),
      (err) => err?.code === 'INVALID_INPUT' && err?.details?.reason === 'receipts_incomplete',
    );

    // Human confirms delegate receipt, then completion succeeds.
    const lead2Receipt = byEmail.get(addr('lead2'));
    const updated = updateCommitmentReceipt(db, {
      accountId: 'acc_s5',
      commitmentId: created.id,
      receiptId: lead2Receipt.id,
      status: 'confirmed',
    });
    assert.equal(updated.canComplete, true);
    const done = completeCommitment(db, {
      accountId: 'acc_s5',
      commitmentId: created.id,
      expectedVersion: updated.version,
    });
    assert.equal(done.status, 'completed');
    assert.equal(listCommitments(db, { accountId: 'acc_s5', status: 'outstanding' }).length, 0);

    // Reconcile is idempotent and purge clears v4 tables while retaining audit.
    assert.equal(reconcileCommitmentReceipts(db, { accountId: 'acc_s5', commitmentId: created.id }).updated, 0);
    const purged = purgeAccountData(db, 'acc_s5');
    assert.equal(purged.mail_commitment_receipt, 3);
    assert.equal(purged.mail_commitment, 1);
  } finally {
    closeMailDatabase(db);
  }
});

test('today 3-view partitions todos exclusively, flags replied messages, and editing confirmed knowledge demotes to draft', () => {
  const db = openMailDatabase(':memory:');
  try {
    seedAccount(db);
    const nowMs = Date.parse('2026-12-29T01:00:00.000Z'); // 2026-12-29 CST
    insertMsg(db, { id: 'in_1', threadId: 'th_1', from: addr('boss'), receivedAt: '2026-12-28T02:00:00.000Z', seq: 1 });
    insertMsg(db, { id: 'out_1', folderId: 'sent', direction: 'outbound', threadId: 'th_1', from: addr('me'), receivedAt: '2026-12-28T05:00:00.000Z', seq: 2 });
    db.prepare(
      `INSERT INTO mail_triage (account_id, message_id, priority, priority_source, triage_state, updated_at)
       VALUES ('acc_s5', 'in_1', 'P0', 'system_direct', 'open', '2026-12-28T02:00:00.000Z')`,
    ).run();

    const replied = computeRepliedMessageIds(db, 'acc_s5', [
      { id: 'in_1', threadId: 'th_1', direction: 'inbound', receivedAt: '2026-12-28T02:00:00.000Z' },
    ]);
    assert.equal(replied.has('in_1'), true);

    const tToday = createTodo(db, { accountId: 'acc_s5', title: '今日截止', dueDate: '2026-12-29', clock: () => nowMs });
    const tWaiting = createTodo(db, { accountId: 'acc_s5', title: '等同事回复', waitingOn: '张工', clock: () => nowMs });
    const tFollow = createTodo(db, { accountId: 'acc_s5', title: '远期跟踪', dueDate: '2027-02-01', clock: () => nowMs });
    assert.equal(tWaiting.lifecycleBucket, 'waiting');
    assert.equal(listTodos(db, { accountId: 'acc_s5', status: 'waiting' }).length, 1);

    const today = buildTodaySnapshot(db, { accountId: 'acc_s5', nowMs });
    assert.deepEqual(today.views.today.todos.map((t) => t.id), [tToday.id]);
    assert.deepEqual(today.views.waiting.todos.map((t) => t.id), [tWaiting.id]);
    assert.deepEqual(today.views.following.todos.map((t) => t.id), [tFollow.id]);
    assert.equal(today.focusMessages[0].replied, true);

    // Move waiting todo back to active + planned for today.
    const moved = updateTodo(db, {
      accountId: 'acc_s5',
      todoId: tWaiting.id,
      expectedVersion: tWaiting.version,
      patch: { lifecycleBucket: 'active', waitingOn: '', plannedFor: '2026-12-29' },
      clock: () => nowMs,
    });
    assert.equal(moved.lifecycleBucket, 'active');
    assert.equal(moved.waitingSince, null);

    // 040D §4.1: editing a confirmed knowledge card MUST demote it back to draft!
    const draft = createKnowledgeCard(db, { accountId: 'acc_s5', title: '审批口径', summary: '初版', clock: () => nowMs });
    const confirmed = transitionKnowledgeCardStatus(db, {
      accountId: 'acc_s5', cardId: draft.id, expectedVersion: draft.version, targetStatus: 'confirmed', clock: () => nowMs,
    });
    assert.equal(confirmed.status, 'confirmed');
    const edited = updateKnowledgeCard(db, {
      accountId: 'acc_s5', cardId: confirmed.id, expectedVersion: confirmed.version, patch: { summary: '修订版' }, clock: () => nowMs,
    });
    assert.equal(edited.status, 'draft');
    assert.equal(edited.summary, '修订版');

    // A10: commitment edit (with recipient diff), cancel, and delete (child receipts first).
    const cm = createCommitment(db, {
      accountId: 'acc_s5',
      title: '初始派单',
      recipients: [{ email: addr('a') }, { email: addr('b') }],
      deadlineDate: '2026-12-30',
      clock: () => nowMs,
    });
    const patched = updateCommitment(db, {
      accountId: 'acc_s5',
      commitmentId: cm.id,
      expectedVersion: cm.version,
      patch: { title: '修订派单', recipients: [{ email: addr('b') }, { email: addr('c') }], notes: '补充说明' },
      clock: () => nowMs,
    });
    assert.equal(patched.title, '修订派单');
    assert.deepEqual(patched.receipts.map((r) => r.recipientEmail).sort(), [addr('b'), addr('c')]);
    const cancelled = cancelCommitment(db, { accountId: 'acc_s5', commitmentId: cm.id, expectedVersion: patched.version, clock: () => nowMs });
    assert.equal(cancelled.status, 'cancelled');
    assert.throws(
      () => completeCommitment(db, { accountId: 'acc_s5', commitmentId: cm.id, expectedVersion: cancelled.version, clock: () => nowMs }),
      (e) => e.code === 'STALE_REVISION',
    );
    assert.throws(
      () => updateCommitmentReceipt(db, { accountId: 'acc_s5', commitmentId: cm.id, receiptId: patched.receipts[0].id, status: 'confirmed', clock: () => nowMs }),
      (e) => e.code === 'STALE_REVISION',
    );
    assert.deepEqual(deleteCommitment(db, { accountId: 'acc_s5', commitmentId: cm.id, expectedVersion: cancelled.version, clock: () => nowMs }), { deleted: true, id: cm.id });
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM mail_commitment_receipt WHERE commitment_id = ?').get(cm.id).c, 0);
  } finally {
    closeMailDatabase(db);
  }
});
