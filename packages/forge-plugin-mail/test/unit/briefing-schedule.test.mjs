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

function createFakeSchedule() {
  const rows = new Map();
  let seq = 0;
  let tick = 1;
  return {
    rows,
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
    async list() {
      return [...rows.values()].map((r) => ({ ...r }));
    },
    async view({ id }) {
      const found = rows.get(id);
      if (!found) return { code: 'schedule_not_found' };
      return { ...found };
    },
    async edit({ id, action, expectedUpdatedAt, patch }) {
      const found = rows.get(id);
      if (!found) return { code: 'schedule_not_found' };
      if (expectedUpdatedAt && expectedUpdatedAt !== found.updatedAt) {
        return { code: 'schedule_conflict' };
      }
      if (action === 'delete') {
        rows.delete(id);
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
      if (!found) return { code: 'schedule_not_found' };
      found.lastRunAt = '2026-12-31T00:50:00.000Z';
      found.lastRunStatus = 'delivered';
      return { ok: true };
    },
    async history({ id }) {
      const found = rows.get(id);
      if (!found || !found.lastRunAt) return [];
      return [{ at: found.lastRunAt, status: found.lastRunStatus }];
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
    assert.equal(getOn.body.task.lastRunStatus, 'delivered');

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
