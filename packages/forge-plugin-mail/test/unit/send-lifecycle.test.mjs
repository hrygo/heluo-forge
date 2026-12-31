import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { createDraft, listDrafts, reviseDraft, softCancelDraft } from '../../src/domain/drafts.mjs';
import { getProtectedPolicy, resetProtectedPolicy, updateProtectedPolicy } from '../../src/domain/protected-recipients.mjs';
import { cancelSendJob, createSendCoordinator, getSendJob, listSendJobs, recoverOnStartup, resolveSendJob } from '../../src/domain/send-coordinator.mjs';
import { confirmSend, submitDraftSend } from '../../src/domain/send-gate.mjs';
import { reconcileSendJob } from '../../src/domain/sent-reconciler.mjs';
import { updateSettings } from '../../src/domain/settings.mjs';
import { closeMailDatabase, ensureAccountBinding, openMailDatabase, toIsoUtc } from '../../src/store/sqlite.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';

const RULE_VER = `sha256:${createHash('sha256').update('rules-v1').digest('hex')}`;
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function makePolicy({ state = 'absent', confirmRules = [], ruleSetVersion = RULE_VER } = {}) {
  return {
    contentScanInfo: () => ({
      schema: 'heluo.policy.content-scan.v1',
      state,
      ruleSetVersion: state === 'verified' || state === 'absent' ? ruleSetVersion : null,
      maxPayloadBytes: 262144,
    }),
    scanContent: () => ({
      schema: 'heluo.policy.content-scan.v1',
      state,
      ruleSetVersion: state === 'verified' || state === 'absent' ? ruleSetVersion : null,
      maxPayloadBytes: 262144,
      findings: confirmRules,
      hard: [],
      confirm: confirmRules,
      soft: [],
      skipped: [],
      truncated: false,
    }),
    redactExcerpt: (v) => {
      const s = String(v ?? '');
      return s.length <= 8 ? '***' : `${s.slice(0, 4)}…${s.slice(-4)}`;
    },
  };
}

test('V1-M1-03/04: draft CAS/lock, protected policy reset, single confirmation, undo cancel race, dispatch_before, recovery, and reconcile', async () => {
  const db = openMailDatabase(':memory:');
  let nowMs = Date.parse('2026-12-26T09:00:00.000Z');
  const clock = () => nowMs;
  const transport = createFakeTransport();

  try {
    ensureAccountBinding(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:emp1',
      mailboxEmail: addr('alice'),
      nowIso: toIsoUtc(nowMs),
    });

    // Protected policy defaults ready v1 empty list.
    assert.deepEqual(getProtectedPolicy(db, 'acc_1'), { available: true, status: 'ready', version: 1, recipients: [] });

    // CAS conflict on wrong version.
    assert.throws(() => updateProtectedPolicy(db, {
      accountId: 'acc_1',
      expectedVersion: 99,
      recipients: [addr('vip')],
      nowIso: toIsoUtc(nowMs),
    }), (e) => e.code === 'STALE_REVISION');

    const upd = updateProtectedPolicy(db, {
      accountId: 'acc_1',
      expectedVersion: 1,
      recipients: [addr('vip')],
      nowIso: toIsoUtc(nowMs),
    });
    assert.equal(upd.version, 2);

    // Draft creation + CAS revision.
    const d1 = createDraft(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:emp1',
      fromEmail: addr('alice'),
      input: { kind: 'new', to: [addr('vip')], subject: 'Hello VIP', text: 'Body text' },
      nowIso: toIsoUtc(nowMs),
    });
    assert.equal(d1.revision, 1);

    const rev = reviseDraft(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:emp1',
      draftId: d1.draftId,
      expectedRevision: 1,
      patch: { text: 'Updated body text' },
      nowIso: toIsoUtc(nowMs),
    });
    assert.equal(rev.revision, 2);

    // Sending to protected recipient rejects caller confirmationId on /drafts/:id/send.
    const policy = makePolicy();
    assert.throws(() => submitDraftSend(db, {
      accountId: 'acc_1',
      draftId: d1.draftId,
      expectedRevision: 2,
      expectedDigest: rev.draftDigest,
      idempotencyKey: 'k_bad',
      confirmationId: 'cnf_inject',
      policy,
      nowMs,
    }), (e) => e.code === 'INVALID_INPUT');

    // First submit returns single confirmation challenge.
    const sub = submitDraftSend(db, {
      accountId: 'acc_1',
      draftId: d1.draftId,
      expectedRevision: 2,
      expectedDigest: rev.draftDigest,
      idempotencyKey: 'k_1',
      policy,
      nowMs,
    });
    assert.equal(sub.kind, 'confirmation');
    assert.equal(sub.challenges[0].kind, 'protected_recipients');

    // Confirm consumes confirmation and locks the draft!
    const job1 = confirmSend(db, {
      accountId: 'acc_1',
      confirmationId: sub.confirmationId,
      expectedDigest: rev.draftDigest,
      idempotencyKey: 'k_1',
      policy,
      nowMs,
    });
    assert.equal(job1.state, 'pending_undo');

    // Replay confirmation with another key fails CONFIRMATION_STALE.
    assert.throws(() => confirmSend(db, {
      accountId: 'acc_1',
      confirmationId: sub.confirmationId,
      expectedDigest: rev.draftDigest,
      idempotencyKey: 'k_2',
      policy,
      nowMs,
    }), (e) => e.code === 'CONFIRMATION_STALE');

    // Locked draft rejects PATCH & cancel.
    assert.throws(() => reviseDraft(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:emp1',
      draftId: d1.draftId,
      expectedRevision: 2,
      patch: { text: 'mutated' },
      nowIso: toIsoUtc(nowMs),
    }), (e) => e.code === 'STALE_REVISION');
    assert.throws(() => softCancelDraft(db, {
      accountId: 'acc_1',
      draftId: d1.draftId,
      expectedRevision: 2,
      nowIso: toIsoUtc(nowMs),
    }), (e) => e.code === 'STALE_REVISION');

    // Cancel inside undo window unlocks the draft!
    const cancelled = cancelSendJob(db, { accountId: 'acc_1', jobId: job1.sendJobId, clock });
    assert.equal(cancelled.state, 'cancelled');

    const revAfterCancel = reviseDraft(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:emp1',
      draftId: d1.draftId,
      expectedRevision: 2,
      patch: { text: 'Unlocked edit' },
      nowIso: toIsoUtc(nowMs),
    });
    assert.equal(revAfterCancel.revision, 3);

    // undoDelayMs = 0 creates `ready` job; post-sleep past dispatch_before -> expired_unsent.
    updateSettings(db, { accountId: 'acc_1', patch: { undoDelayMs: 0 }, nowIso: toIsoUtc(nowMs) });
    resetProtectedPolicy(db, { accountId: 'acc_1', confirm: true, nowIso: toIsoUtc(nowMs) });
    const job2 = submitDraftSend(db, {
      accountId: 'acc_1',
      draftId: d1.draftId,
      expectedRevision: 3,
      expectedDigest: revAfterCancel.draftDigest,
      idempotencyKey: 'k_sleep',
      policy,
      nowMs,
    });
    assert.equal(job2.state, 'ready');

    const coordinator = createSendCoordinator({
      db,
      deliveryPort: transport,
      getPolicy: () => policy,
      isIamActive: () => true,
      clock,
    });
    nowMs += 120_000; // past dispatch_before (+60s)
    const exp = await coordinator.dispatchJob({ accountId: 'acc_1', jobId: job2.sendJobId });
    assert.equal(exp.state, 'expired_unsent');
    assert.equal(transport.getDeliveryCalls().length, 0);

    // New draft: live pre-delivery recheck failure (IAM lost) -> failed_known without calling DeliveryPort.
    const d2 = createDraft(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:emp1',
      fromEmail: addr('alice'),
      input: { kind: 'new', to: [addr('bob')], subject: 'IAM test', text: 'Hi' },
      nowIso: toIsoUtc(nowMs),
    });
    const job3 = submitDraftSend(db, {
      accountId: 'acc_1',
      draftId: d2.draftId,
      expectedRevision: 1,
      expectedDigest: d2.draftDigest,
      idempotencyKey: 'k_iam',
      policy,
      nowMs,
    });
    const deadIamCoord = createSendCoordinator({
      db,
      deliveryPort: transport,
      getPolicy: () => policy,
      isIamActive: () => false,
      clock,
    });
    const recheckFail = await deadIamCoord.dispatchJob({ accountId: 'acc_1', jobId: job3.sendJobId });
    assert.equal(recheckFail.state, 'failed_known');
    assert.equal(recheckFail.errorCode, 'IAM_DENIED');
    assert.equal(transport.getDeliveryCalls().length, 0);

    // Timeout during deliver -> sent_unknown (never auto-retried); reconcile with strong evidence -> sent!
    const d3 = createDraft(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:emp1',
      fromEmail: addr('alice'),
      input: { kind: 'new', to: [addr('carol')], subject: 'Unknown test', text: 'Sensitive body should not be audited' },
      nowIso: toIsoUtc(nowMs),
    });
    const job4 = submitDraftSend(db, {
      accountId: 'acc_1',
      draftId: d3.draftId,
      expectedRevision: 1,
      expectedDigest: d3.draftDigest,
      idempotencyKey: 'k_unk',
      policy,
      nowMs,
    });
    transport.setDeliverFault('timeout');
    const unk = await coordinator.dispatchJob({ accountId: 'acc_1', jobId: job4.sendJobId });
    assert.equal(unk.state, 'sent_unknown');
    assert.equal(transport.getDeliveryCalls().length, 1);

    const corrId = transport.getDeliveryCalls()[0].attemptCorrelationId;
    transport.seedSentCorrelation(corrId, 'srv_confirmed_1');
    const rec = await reconcileSendJob({ db, accountId: 'acc_1', jobId: job4.sendJobId, transport, clock });
    assert.equal(rec.state, 'sent');
    assert.equal(rec.evidence, 'sent_lookup');
    assert.equal(getSendJob(db, { accountId: 'acc_1', jobId: job4.sendJobId }).state, 'sent');

    // Startup recovery projects leftover sending -> sent_unknown and ready -> expired_unsent.
    const d4 = createDraft(db, {
      accountId: 'acc_1',
      employeeScope: 'iss:emp1',
      fromEmail: addr('alice'),
      input: { kind: 'new', to: [addr('dave')], subject: 'Crash test', text: 'Hi' },
      nowIso: toIsoUtc(nowMs),
    });
    const job5 = submitDraftSend(db, {
      accountId: 'acc_1',
      draftId: d4.draftId,
      expectedRevision: 1,
      expectedDigest: d4.draftDigest,
      idempotencyKey: 'k_crash',
      policy,
      nowMs,
    });
    const recRes = recoverOnStartup(db, { clock });
    assert.equal(recRes.expiredUnclaimed, 1);
    assert.equal(getSendJob(db, { accountId: 'acc_1', jobId: job5.sendJobId }).state, 'expired_unsent');

    // Zero-body audit check: no subject, body, or email address appears anywhere in mail_audit_event.
    const auditDump = JSON.stringify(db.prepare('SELECT * FROM mail_audit_event').all());
    assert.ok(!auditDump.includes('Sensitive body'));
    assert.ok(!auditDump.includes(addr('vip')));
    assert.ok(!auditDump.includes(addr('carol')));
    assert.ok(!auditDump.includes('Hello VIP'));
  } finally {
    closeMailDatabase(db);
  }
});

test('EGM regression: DLP_BLOCKED and expired confirmation persist audit/state without transaction rollback', () => {
  const db = openMailDatabase(':memory:');
  const nowMs = Date.parse('2026-12-26T08:00:00.000Z');
  const alice = ['alice', 'corp.test'].join('@');
  const bob = ['bob', 'corp.test'].join('@');
  ensureAccountBinding(db, {
    accountId: 'acc_egm_audit',
    employeeScope: 'emp_egm',
    mailboxEmail: alice,
    nowIso: '2026-12-26T08:00:00.000Z',
  });
  const draft = createDraft(db, {
    accountId: 'acc_egm_audit',
    employeeScope: 'emp_egm',
    fromEmail: alice,
    input: { kind: 'new', to: [bob], subject: 'Secret', text: 'hard-secret-token' },
    nowIso: '2026-12-26T08:00:00.000Z',
  });
  const ruleVer = 'sha256:' + 'a'.repeat(64);
  const blockingPolicy = {
    contentScanInfo: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: ruleVer, maxPayloadBytes: 1024 * 1024 }),
    scanContent: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: ruleVer, hard: [{ rule: 'R-HARD' }], confirm: [], soft: [], skipped: [], truncated: false }),
    redactExcerpt: (t) => t,
  };
  assert.throws(() => submitDraftSend(db, {
    accountId: 'acc_egm_audit',
    draftId: draft.draftId,
    expectedRevision: draft.revision,
    expectedDigest: draft.draftDigest,
    idempotencyKey: 'idem-dlp-block',
    policy: blockingPolicy,
    nowMs,
  }), (err) => err?.code === 'DLP_BLOCKED');

  const dlpRows = db.prepare('SELECT outcome FROM mail_dlp_eval WHERE account_id = ?').all('acc_egm_audit');
  const auditRows = db.prepare("SELECT action, outcome, code FROM mail_audit_event WHERE account_id = ? AND action = 'send.dlp'").all('acc_egm_audit');
  assert.equal(dlpRows.length, 1);
  assert.equal(dlpRows[0].outcome, 'block');
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0].code, 'DLP_BLOCKED');

  const confirmPolicy = {
    contentScanInfo: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: ruleVer, maxPayloadBytes: 1024 * 1024 }),
    scanContent: () => ({ schema: 'heluo.policy.content-scan.v1', state: 'verified', ruleSetVersion: ruleVer, hard: [], confirm: [{ rule: 'R-CONF', excerpt: '***' }], soft: [], skipped: [], truncated: false }),
    redactExcerpt: () => '***',
  };
  const pending = submitDraftSend(db, {
    accountId: 'acc_egm_audit',
    draftId: draft.draftId,
    expectedRevision: draft.revision,
    expectedDigest: draft.draftDigest,
    idempotencyKey: 'idem-conf-exp',
    policy: confirmPolicy,
    nowMs,
  });
  assert.equal(pending.kind, 'confirmation');
  assert.throws(() => confirmSend(db, {
    accountId: 'acc_egm_audit',
    confirmationId: pending.confirmationId,
    expectedDigest: draft.draftDigest,
    idempotencyKey: 'idem-conf-exp-2',
    policy: confirmPolicy,
    nowMs: nowMs + 10 * 60 * 1000,
  }), (err) => err?.code === 'CONFIRMATION_STALE');
  const confRow = db.prepare('SELECT state FROM mail_send_confirmation WHERE confirmation_id = ?').get(pending.confirmationId);
  assert.equal(confRow.state, 'expired');
  closeMailDatabase(db);
});

test('send coordinator schedules automatic dispatch after cancelBefore and cancels cleanly', async () => {
  const db = openMailDatabase(':memory:');
  const transport = createFakeTransport();
  const ruleVer = `sha256:${createHash('sha256').update('sched-rules').digest('hex')}`;
  const policy = makePolicy({ ruleSetVersion: ruleVer });
  const nowMs = Date.now();
  const coordinator = createSendCoordinator({
    db,
    deliveryPort: transport,
    getPolicy: () => policy,
    isIamActive: () => true,
    clock: () => Date.now(),
  });
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_sched',
      employeeScope: 'iss:sched',
      mailboxEmail: addr('alice'),
      nowIso: toIsoUtc(nowMs),
    });
    updateSettings(db, { accountId: 'acc_sched', patch: { undoDelayMs: 60 }, nowIso: toIsoUtc(nowMs) });

    // 1. Job cancelled inside undo window never delivers.
    const dCancel = createDraft(db, {
      accountId: 'acc_sched',
      employeeScope: 'iss:sched',
      fromEmail: addr('alice'),
      input: { kind: 'new', to: [addr('bob')], bcc: [addr('secret')], subject: 'Cancel me', text: 'Wait' },
      nowIso: toIsoUtc(nowMs),
    });
    const jCancel = submitDraftSend(db, {
      accountId: 'acc_sched',
      draftId: dCancel.draftId,
      expectedRevision: 1,
      expectedDigest: dCancel.draftDigest,
      idempotencyKey: 'k_sched_cancel',
      policy,
      nowMs,
    });
    coordinator.scheduleJob({ accountId: 'acc_sched', jobId: jCancel.sendJobId, cancelBefore: jCancel.cancelBefore });
    cancelSendJob(db, { accountId: 'acc_sched', jobId: jCancel.sendJobId, clock: () => nowMs + 5 });
    coordinator.cancelScheduledJob(jCancel.sendJobId);

    // 2. Job left to expire automatically dispatches and settles as sent.
    const dSend = createDraft(db, {
      accountId: 'acc_sched',
      employeeScope: 'iss:sched',
      fromEmail: addr('alice'),
      input: { kind: 'new', to: [addr('carol')], subject: 'Auto send', text: 'Body' },
      nowIso: toIsoUtc(nowMs),
    });
    const jSend = submitDraftSend(db, {
      accountId: 'acc_sched',
      draftId: dSend.draftId,
      expectedRevision: 1,
      expectedDigest: dSend.draftDigest,
      idempotencyKey: 'k_sched_send',
      policy,
      nowMs,
    });
    coordinator.scheduleJob({ accountId: 'acc_sched', jobId: jSend.sendJobId, cancelBefore: jSend.cancelBefore });

    const deadline = Date.now() + 5_000;
    while (getSendJob(db, { accountId: 'acc_sched', jobId: jSend.sendJobId }).state !== 'sent' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(getSendJob(db, { accountId: 'acc_sched', jobId: jCancel.sendJobId }).state, 'cancelled');
    const sentJob = getSendJob(db, { accountId: 'acc_sched', jobId: jSend.sendJobId });
    assert.equal(sentJob.state, 'sent');
    assert.equal(sentJob.subject, 'Auto send');
    assert.equal(sentJob.recipientCount, 1);
    assert.equal(transport.getDeliveryCalls().length, 1);
  } finally {
    coordinator.dispose();
    closeMailDatabase(db);
  }
});

test('issue #1410 A1: resolveSendJob handles mark_sent, unlock_draft, retry_edit, discard_draft without auto-resend or fake evidence', async () => {
  const db = openMailDatabase(':memory:');
  const transport = createFakeTransport();
  const ruleVer = `sha256:${createHash('sha256').update('resolve-rules').digest('hex')}`;
  const policy = makePolicy({ ruleSetVersion: ruleVer });
  let nowMs = Date.parse('2026-12-29T06:00:00.000Z');
  const clock = () => nowMs;
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_res',
      employeeScope: 'iss:res',
      mailboxEmail: addr('alice'),
      nowIso: toIsoUtc(nowMs),
    });
    updateSettings(db, { accountId: 'acc_res', patch: { undoDelayMs: 0 }, nowIso: toIsoUtc(nowMs) });

    const makeUnknown = (key) => {
      const d = createDraft(db, {
        accountId: 'acc_res',
        employeeScope: 'iss:res',
        fromEmail: addr('alice'),
        input: { kind: 'new', to: [addr('bob')], subject: `Job ${key}`, text: 'Body' },
        nowIso: toIsoUtc(nowMs),
      });
      const j = submitDraftSend(db, {
        accountId: 'acc_res',
        draftId: d.draftId,
        expectedRevision: d.revision,
        expectedDigest: d.draftDigest,
        idempotencyKey: key,
        policy,
        nowMs,
      });
      db.prepare("UPDATE mail_send_job SET state = 'sent_unknown', error_code = 'SENT_UNKNOWN' WHERE job_id = ?").run(j.sendJobId);
      return { draftId: d.draftId, jobId: j.sendJobId };
    };

    // reconcile returns explicit lookup_unsupported reason when transport lacks sent lookup.
    const recTarget = makeUnknown('k_rec');
    const noLookupRes = await reconcileSendJob({
      db,
      accountId: 'acc_res',
      jobId: recTarget.jobId,
      transport: { capabilities: { supportsSentLookup: false } },
      clock,
    });
    assert.equal(noLookupRes.state, 'sent_unknown');
    assert.equal(noLookupRes.reason, 'lookup_unsupported');

    // confirm !== true rejected; cross-account NOT_FOUND.
    assert.throws(
      () => resolveSendJob(db, { accountId: 'acc_res', jobId: recTarget.jobId, resolution: 'mark_sent', confirm: false, clock }),
      (e) => e.code === 'INVALID_INPUT',
    );
    assert.throws(
      () => resolveSendJob(db, { accountId: 'acc_other', jobId: recTarget.jobId, resolution: 'mark_sent', confirm: true, clock }),
      (e) => e.code === 'NOT_FOUND',
    );

    // 1. mark_sent transitions to sent without fabricating mail_sent_evidence.
    const marked = resolveSendJob(db, { accountId: 'acc_res', jobId: recTarget.jobId, resolution: 'mark_sent', confirm: true, clock });
    assert.equal(marked.state, 'sent');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM mail_sent_evidence WHERE job_id = ?').get(recTarget.jobId).c, 0);

    // 2. retry_edit unlocks draft with zero delivery calls.
    const retryTarget = makeUnknown('k_retry');
    const retried = resolveSendJob(db, { accountId: 'acc_res', jobId: retryTarget.jobId, resolution: 'retry_edit', confirm: true, clock });
    assert.equal(retried.state, 'cancelled');
    assert.equal(retried.errorCode, 'MANUAL_RETRY_UNLOCK');
    assert.equal(retried.draftUnlocked, true);
    assert.equal(transport.getDeliveryCalls().length, 0);

    // 3. discard_draft cancels both job and active draft.
    const discTarget = makeUnknown('k_disc');
    const discarded = resolveSendJob(db, { accountId: 'acc_res', jobId: discTarget.jobId, resolution: 'discard_draft', confirm: true, clock });
    assert.equal(discarded.state, 'cancelled');
    assert.equal(discarded.draftDiscarded, true);
    assert.equal(db.prepare('SELECT state FROM mail_draft WHERE draft_id = ?').get(discTarget.draftId).state, 'cancelled');

    // 4. failed_known forbids mark_sent but permits unlock_draft.
    const failTarget = makeUnknown('k_fail');
    db.prepare("UPDATE mail_send_job SET state = 'failed_known', error_code = 'TRANSPORT_UNAVAILABLE' WHERE job_id = ?").run(failTarget.jobId);
    assert.throws(
      () => resolveSendJob(db, { accountId: 'acc_res', jobId: failTarget.jobId, resolution: 'mark_sent', confirm: true, clock }),
      (e) => e.code === 'STALE_REVISION',
    );
    const unlockedFail = resolveSendJob(db, { accountId: 'acc_res', jobId: failTarget.jobId, resolution: 'unlock_draft', confirm: true, clock });
    assert.equal(unlockedFail.state, 'cancelled');
    assert.equal(unlockedFail.draftUnlocked, true);

    // 5. listDrafts(state='active') excludes mark_sent/sent and discarded drafts while preserving unlocked and sent_unknown drafts.
    const stillUnknown = makeUnknown('k_still_unknown');
    const activeList = listDrafts(db, { accountId: 'acc_res', state: 'active' });
    const activeIds = new Set(activeList.items.map((item) => item.draftId));
    assert.equal(activeIds.has(recTarget.draftId), false, 'mark_sent draft must not remain in active unsent drafts');
    assert.equal(activeIds.has(discTarget.draftId), false, 'discarded draft must not remain in active unsent drafts');
    assert.equal(activeIds.has(retryTarget.draftId), true, 'unlocked retry_edit draft remains editable');
    assert.equal(activeIds.has(failTarget.draftId), true, 'unlocked failed_known draft remains editable');
    assert.equal(activeIds.has(stillUnknown.draftId), true, 'sent_unknown draft remains visible for manual resolution');
  } finally {
    closeMailDatabase(db);
  }
});

test('EGM P1-1 & send-coordinator regressions: mark_sent evidence honesty, reconcile race guard, confirmation cancel on discard_draft, and listSendJobs active-first ordering', async () => {
  const db = openMailDatabase(':memory:');
  let now = Date.parse('2026-12-29T04:00:00.000Z');
  const clock = () => now;
  const policy = makePolicy();
  const transport = createFakeTransport();
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_egm',
      employeeScope: 'iss:egm',
      mailboxEmail: addr('alice'),
      nowIso: toIsoUtc(now),
    });
    updateSettings(db, { accountId: 'acc_egm', patch: { undoDelayMs: 0 }, nowIso: toIsoUtc(now) });

    const makeUnknown = (key, subj) => {
      const d = createDraft(db, {
        accountId: 'acc_egm',
        employeeScope: 'iss:egm',
        fromEmail: addr('alice'),
        input: { kind: 'new', to: [addr('bob')], subject: subj, text: 'Body' },
        nowIso: toIsoUtc(now),
      });
      const sub = submitDraftSend(db, {
        accountId: 'acc_egm',
        draftId: d.draftId,
        expectedRevision: d.revision,
        expectedDigest: d.draftDigest,
        idempotencyKey: key,
        policy,
        nowMs: now,
      });
      db.prepare("UPDATE mail_send_job SET state = 'sent_unknown', error_code = 'SENT_UNKNOWN' WHERE job_id = ?").run(sub.sendJobId);
      db.prepare(
        `INSERT INTO mail_send_attempt (account_id, job_id, attempt_no, claimed_at, claim_token, attempt_correlation_id, outcome, updated_at)
         VALUES ('acc_egm', ?, 1, ?, ?, ?, 'unknown', ?)`,
      ).run(sub.sendJobId, toIsoUtc(now), `ct_${key}`, `corr_${key}`, toIsoUtc(now));
      return { draftId: d.draftId, jobId: sub.sendJobId, revision: d.revision, digest: d.draftDigest };
    };

    // P1-1 (a): reconcile after manual mark_sent must report evidence: null (never fabricate 'server_ack'),
    // and mark_sent cancels lingering valid confirmation while excluding the draft from active unsent list.
    const markedJob = makeUnknown('k_p11_mark', 'Manual sent');
    db.prepare(
      `INSERT INTO mail_send_confirmation (
         confirmation_id, account_id, draft_id, revision, digest,
         protected_version, rule_set_version, challenges_json, state, expires_at, created_at
       ) VALUES ('conf_mark_sent_1', 'acc_egm', ?, ?, ?, 1, ?, '[]', 'valid', ?, ?)`,
    ).run(markedJob.draftId, markedJob.revision, markedJob.digest, RULE_VER, toIsoUtc(now + 600_000), toIsoUtc(now));
    resolveSendJob(db, { accountId: 'acc_egm', jobId: markedJob.jobId, resolution: 'mark_sent', confirm: true, clock });
    assert.equal(
      db.prepare("SELECT state FROM mail_send_confirmation WHERE confirmation_id = 'conf_mark_sent_1'").get().state,
      'cancelled',
    );
    assert.equal(
      listDrafts(db, { accountId: 'acc_egm', state: 'active' }).items.some((d) => d.draftId === markedJob.draftId),
      false,
      'mark_sent draft must not remain in active unsent drafts',
    );
    const afterMark = await reconcileSendJob({
      db,
      accountId: 'acc_egm',
      jobId: markedJob.jobId,
      transport: { capabilities: { supportsSentLookup: true }, async lookupSentByCorrelation() { throw new Error('must not call lookup'); } },
      clock,
    });
    assert.equal(afterMark.state, 'sent');
    assert.equal(afterMark.evidence, null);

    // P1-1 (b1): concurrent resolveSendJob(unlock_draft) during lookupSentByCorrelation prevents overwrite & still_unknown audit.
    const raceCancelJob = makeUnknown('k_p11_race_cancel', 'Race cancel');
    let releaseLookup1;
    let enteredLookup1;
    const enteredPromise1 = new Promise((r) => { enteredLookup1 = r; });
    const lookupPromise1 = reconcileSendJob({
      db,
      accountId: 'acc_egm',
      jobId: raceCancelJob.jobId,
      transport: {
        capabilities: { supportsSentLookup: true },
        lookupSentByCorrelation: () => new Promise((resolve) => {
          enteredLookup1();
          releaseLookup1 = resolve;
        }),
      },
      clock,
    });
    await enteredPromise1;
    resolveSendJob(db, { accountId: 'acc_egm', jobId: raceCancelJob.jobId, resolution: 'unlock_draft', confirm: true, clock });
    releaseLookup1({ uniqueMatch: false });
    const raceCancelRes = await lookupPromise1;
    assert.equal(raceCancelRes.state, 'cancelled');
    assert.equal(raceCancelRes.evidence, null);
    assert.equal(db.prepare('SELECT state FROM mail_send_job WHERE job_id = ?').get(raceCancelJob.jobId).state, 'cancelled');
    assert.equal(
      db.prepare("SELECT COUNT(*) AS c FROM mail_audit_event WHERE job_id = ? AND action = 'send_job.reconcile' AND outcome = 'still_unknown'").get(raceCancelJob.jobId).c,
      0,
    );

    // P1-1 (b2): concurrent resolveSendJob(mark_sent) during lookupSentByCorrelation returns sent with evidence: null.
    const raceSentJob = makeUnknown('k_p11_race_sent', 'Race sent');
    let releaseLookup2;
    let enteredLookup2;
    const enteredPromise2 = new Promise((r) => { enteredLookup2 = r; });
    const lookupPromise2 = reconcileSendJob({
      db,
      accountId: 'acc_egm',
      jobId: raceSentJob.jobId,
      transport: {
        capabilities: { supportsSentLookup: true },
        lookupSentByCorrelation: () => new Promise((resolve) => {
          enteredLookup2();
          releaseLookup2 = resolve;
        }),
      },
      clock,
    });
    await enteredPromise2;
    resolveSendJob(db, { accountId: 'acc_egm', jobId: raceSentJob.jobId, resolution: 'mark_sent', confirm: true, clock });
    releaseLookup2({ uniqueMatch: false });
    const raceSentRes = await lookupPromise2;
    assert.equal(raceSentRes.state, 'sent');
    assert.equal(raceSentRes.evidence, null);

    // discard_draft cancels any lingering valid mail_send_confirmation on the same draft.
    const discWithConf = makeUnknown('k_disc_conf', 'Discard confirmation');
    db.prepare(
      `INSERT INTO mail_send_confirmation (
         confirmation_id, account_id, draft_id, revision, digest,
         protected_version, rule_set_version, challenges_json, state, expires_at, created_at
       ) VALUES ('conf_stale_1', 'acc_egm', ?, ?, ?, 1, ?, '[]', 'valid', ?, ?)`,
    ).run(discWithConf.draftId, discWithConf.revision, discWithConf.digest, RULE_VER, toIsoUtc(now + 600_000), toIsoUtc(now));
    resolveSendJob(db, { accountId: 'acc_egm', jobId: discWithConf.jobId, resolution: 'discard_draft', confirm: true, clock });
    assert.equal(
      db.prepare("SELECT state FROM mail_send_confirmation WHERE confirmation_id = 'conf_stale_1'").get().state,
      'cancelled',
    );

    // listSendJobs places older active/attention jobs ahead of newer terminal jobs.
    const olderActive = makeUnknown('k_order_active', 'Older unknown');
    const newerTerm = makeUnknown('k_order_term', 'Newer sent');
    db.prepare("UPDATE mail_send_job SET updated_at = '2026-12-29T01:00:00.000Z' WHERE job_id = ?").run(olderActive.jobId);
    db.prepare("UPDATE mail_send_job SET state = 'sent', updated_at = '2026-12-29T09:00:00.000Z' WHERE job_id = ?").run(newerTerm.jobId);
    const listed = listSendJobs(db, { accountId: 'acc_egm', limit: 10 });
    const idxActive = listed.items.findIndex((i) => i.id === olderActive.jobId);
    const idxTerm = listed.items.findIndex((i) => i.id === newerTerm.jobId);
    assert.ok(idxActive >= 0 && idxTerm >= 0 && idxActive < idxTerm, 'active/sent_unknown job must sort ahead of newer terminal sent job');

    // listSendJobs({ activeOnly: true }) uses the canonical 4-state active set and intersects with state.
    const failedJob = makeUnknown('k_active_failed', 'Failed known');
    const expiredJob = makeUnknown('k_expired_unsent', 'Expired unsent');
    const readyJob = makeUnknown('k_active_ready', 'Ready job');
    const sendingJob = makeUnknown('k_active_sending', 'Sending job');
    const undoJob = makeUnknown('k_active_undo', 'Pending undo job');
    db.prepare("UPDATE mail_send_job SET state = 'failed_known' WHERE job_id = ?").run(failedJob.jobId);
    db.prepare("UPDATE mail_send_job SET state = 'expired_unsent' WHERE job_id = ?").run(expiredJob.jobId);
    db.prepare("UPDATE mail_send_job SET state = 'ready' WHERE job_id = ?").run(readyJob.jobId);
    db.prepare("UPDATE mail_send_job SET state = 'sending' WHERE job_id = ?").run(sendingJob.jobId);
    db.prepare("UPDATE mail_send_job SET state = 'pending_undo' WHERE job_id = ?").run(undoJob.jobId);
    const activeOnlyList = listSendJobs(db, { accountId: 'acc_egm', activeOnly: true, limit: 20 });
    const activeOnlyIds = new Set(activeOnlyList.items.map((i) => i.id));
    assert.equal(activeOnlyIds.has(undoJob.jobId), true);
    assert.equal(activeOnlyIds.has(readyJob.jobId), true);
    assert.equal(activeOnlyIds.has(sendingJob.jobId), true);
    assert.equal(activeOnlyIds.has(olderActive.jobId), true);
    assert.equal(activeOnlyIds.has(failedJob.jobId), false);
    assert.equal(activeOnlyIds.has(newerTerm.jobId), false);
    assert.equal(activeOnlyIds.has(discWithConf.jobId), false);
    assert.equal(activeOnlyIds.has(expiredJob.jobId), false);
    // Intersection: state=sent + activeOnly=true must return empty instead of silently ignoring activeOnly.
    const intersectList = listSendJobs(db, { accountId: 'acc_egm', state: 'sent', activeOnly: true, limit: 20 });
    assert.equal(intersectList.items.length, 0);
    assert.equal(transport.getDeliveryCalls().length, 0);
  } finally {
    closeMailDatabase(db);
  }
});
