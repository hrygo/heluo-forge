import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { createDraft, reviseDraft, softCancelDraft } from '../../src/domain/drafts.mjs';
import { getProtectedPolicy, resetProtectedPolicy, updateProtectedPolicy } from '../../src/domain/protected-recipients.mjs';
import { cancelSendJob, createSendCoordinator, getSendJob, recoverOnStartup } from '../../src/domain/send-coordinator.mjs';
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
