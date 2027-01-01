import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';

import {
  deleteBriefingSchedule,
  getBriefingScheduleState,
  isScheduleServiceAvailable,
  normalizeScheduleInput,
  runBriefingScheduleNow,
  upsertBriefingSchedule,
} from '../../src/domain/briefing-schedule.mjs';
import { resolveLiveIamAccount } from '../../src/identity.mjs';
import { createMailApiHandler } from '../../src/routes.mjs';
import { ensureAccountBinding, openMailDatabase } from '../../src/store/sqlite.mjs';

const NOW = Date.parse('2026-12-31T02:00:00.000Z');
const MAIL_CONFIG = {
  webmailUrl: 'https://mail.corp.example',
  emailDomain: 'corp.example',
  allowedDomains: ['corp.example'],
};
const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function createFakeSchedule({ seedTasks = [] } = {}) {
  const rows = new Map();
  const deliveries = new Map();
  let seq = 0;
  let tick = 1;
  for (const t of seedTasks) {
    rows.set(t.id, { ...t });
  }
  return {
    rows,
    deliveries,
    async create({ title, prompt, timing, target }) {
      seq += 1;
      const id = `sched_${seq}`;
      const row = {
        id,
        title,
        prompt,
        kind: timing.kind,
        time: timing.daily?.time ?? timing.weekly?.time,
        timeZone: timing.daily?.time_zone ?? timing.weekly?.time_zone,
        weekdays: timing.weekly?.weekdays ?? [],
        status: 'active',
        target: { kind: target.kind, sessionId: `sess_${id}` },
        updatedAt: `v${tick++}`,
      };
      rows.set(id, row);
      return { ...row };
    },
    async list({ limit = 100, offset = 0 } = {}) {
      const all = [...rows.values()];
      const clampedLimit = Math.min(500, Math.max(1, limit));
      const slice = all.slice(offset, offset + clampedLimit).map((r) => ({ ...r }));
      return { items: slice, shown: slice.length, total: all.length, limit: clampedLimit, offset };
    },
    async view({ id }) {
      const found = rows.get(id);
      if (!found) return { id, code: 'schedule_not_found' };
      return { ...found };
    },
    async edit({ id, action, expectedUpdatedAt, patch }) {
      const found = rows.get(id);
      if (!found) return { id, code: 'schedule_not_found' };
      if (expectedUpdatedAt && expectedUpdatedAt !== found.updatedAt) {
        return { code: 'schedule_conflict' };
      }
      if (action === 'delete') {
        rows.delete(id);
        deliveries.delete(id);
        return { deleted: true };
      }
      const next = {
        ...found,
        status: patch.active === false ? 'paused' : (patch.active === true ? 'active' : found.status),
        kind: patch.timing?.kind ?? found.kind,
        time: patch.timing?.daily?.time ?? patch.timing?.weekly?.time ?? found.time,
        timeZone: patch.timing?.daily?.time_zone ?? patch.timing?.weekly?.time_zone ?? found.timeZone,
        weekdays: patch.timing?.weekly?.weekdays ?? [],
        updatedAt: `v${tick++}`,
      };
      rows.set(id, next);
      return { ...next };
    },
    async run({ id }) {
      const found = rows.get(id);
      if (!found) return { id, code: 'schedule_not_found' };
      const receipt = {
        scheduledAt: '2026-12-31T00:50:00.000Z',
        deliveredAt: '2026-12-31T00:50:02.000Z',
        messageId: `msg_${id}_1`,
        targetSessionId: found.target?.sessionId ?? `sess_${id}`,
      };
      found.lastDelivery = receipt;
      found.executionActive = true;
      deliveries.set(id, [{ ...receipt, prompt: found.prompt }]);
      return { ok: true };
    },
    async history({ id, limit = 10 }) {
      if (!rows.has(id)) return { id, code: 'schedule_not_found' };
      const records = (deliveries.get(id) ?? []).slice(0, limit);
      return {
        id,
        records,
        earlierRecordsUnavailable: false,
        earlierRecordsPruned: false,
        retention: { maxRecords: 50, maxAgeMs: 86_400_000 },
      };
    },
  };
}

function makeReq(method, url, { body, headers = {} } = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  const stream = Readable.from(payload ? [payload] : []);
  stream.method = method;
  stream.url = url;
  stream.headers = {
    host: '127.0.0.1',
    origin: 'http://127.0.0.1',
    ...(method !== 'GET' ? { 'content-type': 'application/json', 'x-heluo-mail': '1' } : {}),
    ...headers,
  };
  return stream;
}

async function callHandler(handler, req) {
  let status = 200;
  const chunks = [];
  const res = {
    writeHead(s) { status = s; },
    setHeader() {},
    end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)); },
  };
  await handler(req, res);
  return { status, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') };
}

test('normalizeScheduleInput validates kind, time, weekdays, timeZone, and active', () => {
  assert.deepEqual(normalizeScheduleInput({ kind: 'weekly', time: '08:50', weekdays: [5, 1, 3, 1] }), {
    kind: 'weekly',
    time: '08:50:00',
    weekdays: [1, 3, 5],
    timeZone: 'Asia/Shanghai',
    active: true,
  });
  assert.deepEqual(normalizeScheduleInput({ kind: 'daily', time: '09:05:30', active: false }), {
    kind: 'daily',
    time: '09:05:30',
    weekdays: [],
    timeZone: 'Asia/Shanghai',
    active: false,
  });
  assert.throws(() => normalizeScheduleInput({ kind: 'hourly' }), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => normalizeScheduleInput({ time: '25:00' }), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => normalizeScheduleInput({ kind: 'weekly', weekdays: [0] }), (e) => e.code === 'INVALID_INPUT');
  assert.throws(() => normalizeScheduleInput({ active: 'yes' }), (e) => e.code === 'INVALID_INPUT');
});

test('briefing-schedule fails closed when host ctx.schedule is absent', async () => {
  const db = openMailDatabase(':memory:');
  try {
    assert.equal(isScheduleServiceAvailable(null), false);
    assert.deepEqual(await getBriefingScheduleState({ schedule: null, accountId: 'acc_1' }), {
      supported: false,
      task: null,
    });
    await assert.rejects(
      () => upsertBriefingSchedule({ schedule: null, db, accountId: 'acc_1', input: { time: '08:50' }, clock: () => NOW }),
      (e) => e.code === 'TRANSPORT_UNAVAILABLE' && e.details?.reason === 'schedule-unavailable',
    );
    await assert.rejects(
      () => runBriefingScheduleNow({ schedule: null, db, accountId: 'acc_1', clock: () => NOW }),
      (e) => e.code === 'TRANSPORT_UNAVAILABLE',
    );
    await assert.rejects(
      () => deleteBriefingSchedule({ schedule: null, db, accountId: 'acc_1', clock: () => NOW }),
      (e) => e.code === 'TRANSPORT_UNAVAILABLE',
    );
  } finally {
    db.close();
  }
});

test('briefing-schedule HTTP routes cover capability gating, CRUD, run, optimistic lock, and IAM guard', async () => {
  const db = openMailDatabase(':memory:');
  try {
    const aliceEmail = addr('alice');
    const iam = {
      getSession: () => ({ status: 'ready', signedIn: true, principal: { issuer: 'https://iam.corp.example', subject: 'emp-0421' } }),
      getIdentityProfile: () => ({ email: aliceEmail }),
      resolveIdentityProfile: async () => ({ email: aliceEmail }),
    };
    const live = resolveLiveIamAccount({ iam, mailConfig: MAIL_CONFIG, clock: () => NOW });
    ensureAccountBinding(db, {
      accountId: live.accountId,
      employeeScope: live.employeeScope,
      mailboxEmail: live.canonicalEmail,
      nowIso: '2026-12-31T00:00:00.000Z',
    });

    let scheduleSvc = null;
    let iamOk = true;
    const handler = createMailApiHandler({
      db,
      getIam: () => (iamOk ? iam : null),
      getMailConfig: () => MAIL_CONFIG,
      getTransport: () => ({ capabilities: { available: true, supportsFolderRole: true } }),
      getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
      getSchedule: () => scheduleSvc,
      authController: {
        getAuthSnapshot: () => ({ state: 'connected', email: live.canonicalEmail, lastVerifiedAt: '2026-12-31T01:00:00.000Z' }),
        getConnectionSeq: () => 1,
        markSessionExpired() {},
        markAccountMismatch() {},
        isMismatchBlocked: () => false,
      },
      coordinator: {},
      clock: () => NOW,
    });

    // Absent schedule: honest false capability and 503 on mutations.
    const bootOff = await callHandler(handler, makeReq('GET', '/mail/v1/bootstrap'));
    assert.equal(bootOff.status, 200);
    assert.equal(bootOff.body.capabilities.supportsScheduledBriefing, false);
    const getOff = await callHandler(handler, makeReq('GET', '/mail/v1/briefing/schedule'));
    assert.deepEqual(getOff.body, { supported: false, task: null });
    const putOff = await callHandler(handler, makeReq('PUT', '/mail/v1/briefing/schedule', { body: { kind: 'weekly', time: '08:50' } }));
    assert.equal(putOff.status, 503);

    // Enable schedule service: create -> run -> read history -> pause -> delete.
    scheduleSvc = createFakeSchedule();
    const bootOn = await callHandler(handler, makeReq('GET', '/mail/v1/bootstrap'));
    assert.equal(bootOn.body.capabilities.supportsScheduledBriefing, true);

    const badField = await callHandler(handler, makeReq('PUT', '/mail/v1/briefing/schedule', {
      body: { kind: 'weekly', time: '08:50', prompt: 'override' },
    }));
    assert.equal(badField.status, 400);

    const created = await callHandler(handler, makeReq('PUT', '/mail/v1/briefing/schedule', {
      body: { kind: 'weekly', time: '08:50', weekdays: [1, 2, 3, 4, 5], active: true },
    }));
    assert.equal(created.status, 200);
    assert.equal(created.body.supported, true);
    assert.equal(created.body.task.active, true);
    assert.equal(created.body.task.time, '08:50');
    assert.deepEqual(created.body.task.weekdays, [1, 2, 3, 4, 5]);

    const runRes = await callHandler(handler, makeReq('POST', '/mail/v1/briefing/schedule/run', { body: {} }));
    assert.equal(runRes.status, 200);
    assert.equal(runRes.body.ok, true);

    const getOn = await callHandler(handler, makeReq('GET', '/mail/v1/briefing/schedule'));
    assert.equal(getOn.body.task.lastDelivery.deliveredAt, '2026-12-31T00:50:02.000Z');
    assert.equal(getOn.body.task.lastDeliveredAt, '2026-12-31T00:50:02.000Z');
    assert.equal(getOn.body.task.executionActive, true);
    assert.equal('lastRunAt' in getOn.body.task, false);
    assert.equal('lastRunStatus' in getOn.body.task, false);
    const storedRow = db.prepare('SELECT schedule_id FROM mail_daily_schedule WHERE account_id = ?').get(live.accountId);
    assert.equal(storedRow.schedule_id, created.body.task.id);

    const paused = await callHandler(handler, makeReq('PUT', '/mail/v1/briefing/schedule', {
      body: { kind: 'daily', time: '09:00', active: false },
    }));
    assert.equal(paused.status, 200);
    assert.equal(paused.body.task.active, false);
    assert.equal(paused.body.task.kind, 'daily');
    assert.equal(paused.body.task.time, '09:00');

    const delRes = await callHandler(handler, makeReq('DELETE', '/mail/v1/briefing/schedule', { body: {} }));
    assert.equal(delRes.status, 200);
    assert.equal(delRes.body.deleted, true);

    const afterDel = await callHandler(handler, makeReq('GET', '/mail/v1/briefing/schedule'));
    assert.deepEqual(afterDel.body, { supported: true, task: null });

    const audits = db.prepare("SELECT action, outcome FROM mail_audit_event WHERE action LIKE 'briefing.schedule.%'").all();
    assert.equal(audits.length, 4);

    iamOk = false;
    const denied = await callHandler(handler, makeReq('GET', '/mail/v1/briefing/schedule'));
    assert.equal(denied.status, 401);
  } finally {
    db.close();
  }
});

test('F4: briefing-schedule paginates >100 tasks, persists id, reads history.records, and never touches user same-title task', async () => {
  const db = openMailDatabase(':memory:');
  try {
    ensureAccountBinding(db, {
      accountId: 'acc_f4_pag',
      employeeScope: 'iss:f4',
      mailboxEmail: addr('f4'),
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    const filler = Array.from({ length: 105 }, (_, i) => ({
      id: `user_task_${i}`,
      title: i === 3 ? '小原邮件每日晨报' : `用户任务 ${i}`,
      prompt: 'user prompt — never touch',
      kind: 'daily',
      time: '09:00:00',
      timeZone: 'Asia/Shanghai',
      weekdays: [],
      status: 'active',
      target: { kind: 'new_once', sessionId: `sess_u_${i}` },
      updatedAt: 'v1',
    }));
    const legacyOwned = {
      id: 'sched_legacy_106',
      title: '小原邮件每日晨报 [acc_f4_pag]',
      prompt: '请调用只读工具 forge_mail_briefing 读取近 24 小时正常来信晨报，并呈现重点摘要卡片。严禁自动发信、撤回或修改邮件状态。',
      kind: 'daily',
      time: '08:50:00',
      timeZone: 'Asia/Shanghai',
      weekdays: [],
      status: 'active',
      target: { kind: 'new_once', sessionId: 'sess_legacy' },
      updatedAt: 'v1',
    };
    const fakeSchedule = createFakeSchedule({ seedTasks: [...filler, legacyOwned] });
    // Populate history.records without lastDelivery on view() to exercise history fallback.
    fakeSchedule.deliveries.set('sched_legacy_106', [{
      scheduledAt: '2027-01-01T00:50:00.000Z',
      deliveredAt: '2027-01-01T00:50:05.000Z',
      messageId: 'msg_hist_1',
      targetSessionId: 'sess_legacy',
    }]);

    // First read finds legacy task on page 2 (offset=100), persists id, and resolves history.records[0].
    const state = await getBriefingScheduleState({ schedule: fakeSchedule, db, accountId: 'acc_f4_pag' });
    assert.equal(state.supported, true);
    assert.equal(state.task.id, 'sched_legacy_106');
    assert.equal(state.task.lastDelivery.messageId, 'msg_hist_1');
    assert.equal(db.prepare('SELECT schedule_id FROM mail_daily_schedule WHERE account_id = ?').get('acc_f4_pag').schedule_id, 'sched_legacy_106');

    // User's same-title task must remain completely untouched even after delete.
    await deleteBriefingSchedule({ schedule: fakeSchedule, db, accountId: 'acc_f4_pag' });
    assert.equal(fakeSchedule.rows.has('user_task_3'), true);
    assert.equal(fakeSchedule.rows.has('sched_legacy_106'), false);
    assert.equal(db.prepare('SELECT schedule_id FROM mail_daily_schedule WHERE account_id = ?').get('acc_f4_pag'), undefined);

    // Different account with NO owned task ignores the user's bare-title '小原邮件每日晨报' task.
    const otherState = await getBriefingScheduleState({ schedule: fakeSchedule, db, accountId: 'acc_other' });
    assert.deepEqual(otherState, { supported: true, task: null });

    // Stale persisted id returning schedule_not_found clears DB row cleanly without throwing.
    ensureAccountBinding(db, {
      accountId: 'acc_stale',
      employeeScope: 'iss:stale',
      mailboxEmail: addr('stale'),
      nowIso: '2027-01-01T00:00:00.000Z',
    });
    db.prepare(
      `INSERT INTO mail_daily_schedule (account_id, schedule_id, title, prompt, created_at, updated_at)
       VALUES ('acc_stale', 'missing_id', 't', 'p', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z')`,
    ).run();
    const staleRes = await getBriefingScheduleState({ schedule: fakeSchedule, db, accountId: 'acc_stale' });
    assert.deepEqual(staleRes, { supported: true, task: null });
    assert.equal(db.prepare('SELECT schedule_id FROM mail_daily_schedule WHERE account_id = ?').get('acc_stale'), undefined);
  } finally {
    db.close();
  }
});
