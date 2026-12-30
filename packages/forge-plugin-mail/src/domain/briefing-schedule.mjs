/**
 * Controlled adapter over the optional DSH `ctx.schedule` service for XiaoYuan
 * Mail daily briefing delivery (`CORP-DSH-DESIGN-040J` / Stitch F10 & F19).
 *
 * Security invariants:
 * - Read-only prompt: strictly invokes `forge_mail_briefing` and never sends or
 *   mutates mail.
 * - Fails closed with `TRANSPORT_UNAVAILABLE` (`reason: 'schedule-unavailable'`)
 *   whenever `ctx.schedule` lacks the required CRUD methods — zero fake saves.
 * - All mutations record closed-set zero-body audit events (`briefing.schedule.*`).
 */
import { toIsoUtc } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';

export const MAIL_BRIEFING_SCHEDULE_TITLE = '小原邮件每日晨报';
export const MAIL_BRIEFING_SCHEDULE_PROMPT = '请调用只读工具 forge_mail_briefing 读取近 24 小时正常来信晨报，并呈现重点摘要卡片。严禁自动发信、撤回或修改邮件状态。';
const DEFAULT_TIME = '08:50:00';
const DEFAULT_WEEKDAYS = Object.freeze([1, 2, 3, 4, 5]);
const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/u;
const REQUIRED_METHODS = ['create', 'list', 'view', 'edit', 'run'];

export function isScheduleServiceAvailable(scheduleRef) {
  if (!scheduleRef || typeof scheduleRef !== 'object') return false;
  return REQUIRED_METHODS.every((method) => typeof scheduleRef[method] === 'function');
}

export function normalizeScheduleInput(raw = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'body' } });
  }
  const kind = raw.kind === undefined ? 'weekly' : String(raw.kind);
  if (kind !== 'weekly' && kind !== 'daily') {
    throw new MailError('INVALID_INPUT', { details: { field: 'kind' } });
  }
  const timeRaw = raw.time === undefined ? DEFAULT_TIME : String(raw.time).trim();
  const timeMatch = TIME_RE.exec(timeRaw);
  if (!timeMatch) {
    throw new MailError('INVALID_INPUT', { details: { field: 'time' } });
  }
  const time = `${timeMatch[1]}:${timeMatch[2]}:${timeMatch[3] ?? '00'}`;

  let weekdays = [...DEFAULT_WEEKDAYS];
  if (kind === 'weekly' && raw.weekdays !== undefined) {
    if (!Array.isArray(raw.weekdays) || raw.weekdays.length === 0) {
      throw new MailError('INVALID_INPUT', { details: { field: 'weekdays' } });
    }
    const dedup = new Set();
    for (const item of raw.weekdays) {
      const n = Number(item);
      if (!Number.isInteger(n) || n < 1 || n > 7) {
        throw new MailError('INVALID_INPUT', { details: { field: 'weekdays' } });
      }
      dedup.add(n);
    }
    weekdays = [...dedup].sort((a, b) => a - b);
  }

  const timeZone = raw.timeZone === undefined ? DEFAULT_TIME_ZONE : String(raw.timeZone).trim();
  if (!timeZone || timeZone.length > 64 || !/^[A-Za-z0-9_/+:-]+$/u.test(timeZone)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'timeZone' } });
  }

  const active = raw.active === undefined ? true : raw.active;
  if (typeof active !== 'boolean') {
    throw new MailError('INVALID_INPUT', { details: { field: 'active' } });
  }

  return {
    kind,
    time,
    weekdays: kind === 'weekly' ? weekdays : [],
    timeZone,
    active,
  };
}

function buildTiming(input) {
  if (input.kind === 'daily') {
    return {
      kind: 'daily',
      daily: { time: input.time, time_zone: input.timeZone },
    };
  }
  return {
    kind: 'weekly',
    weekly: { time: input.time, time_zone: input.timeZone, weekdays: input.weekdays },
  };
}

function scheduleTagForAccount(accountId) {
  const short = String(accountId ?? '').replace(/[^A-Za-z0-9_-]/gu, '').slice(-10) || 'default';
  return `${MAIL_BRIEFING_SCHEDULE_TITLE} [${short}]`;
}

function projectTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const status = typeof raw.status === 'string' ? raw.status : (raw.active === false ? 'paused' : 'active');
  const active = status === 'active' || (raw.active === true && status !== 'paused');
  const kind = raw.kind === 'daily' || raw.timing?.kind === 'daily' ? 'daily' : 'weekly';
  const rawTime = typeof raw.time === 'string'
    ? raw.time
    : (raw.timing?.daily?.time ?? raw.timing?.weekly?.time ?? DEFAULT_TIME);
  const time = rawTime.slice(0, 5);
  const timeZone = typeof raw.timeZone === 'string'
    ? raw.timeZone
    : (raw.timing?.daily?.time_zone ?? raw.timing?.weekly?.time_zone ?? DEFAULT_TIME_ZONE);
  const weekdays = Array.isArray(raw.weekdays)
    ? raw.weekdays.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7).sort((a, b) => a - b)
    : (Array.isArray(raw.timing?.weekly?.weekdays)
      ? raw.timing.weekly.weekdays.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7).sort((a, b) => a - b)
      : [...DEFAULT_WEEKDAYS]);

  return {
    id: String(raw.id),
    active,
    status,
    kind,
    time,
    timeZone,
    weekdays: kind === 'weekly' ? weekdays : [],
    targetSessionId: typeof raw.target?.sessionId === 'string' ? raw.target.sessionId : null,
    updatedAt: raw.updatedAt ?? null,
    lastRunAt: typeof raw.lastRunAt === 'string' ? raw.lastRunAt : null,
    lastRunStatus: typeof raw.lastRunStatus === 'string' ? raw.lastRunStatus : null,
  };
}

async function listManagedTasks(schedule) {
  const res = await schedule.list({});
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.items)) return res.items;
  if (Array.isArray(res?.schedules)) return res.schedules;
  return [];
}

async function findManagedTask(schedule, accountId) {
  const expectedTitle = scheduleTagForAccount(accountId);
  const items = await listManagedTasks(schedule);
  return items.find((item) => item && (item.title === expectedTitle || item.title === MAIL_BRIEFING_SCHEDULE_TITLE)) ?? null;
}

function assertAvailable(schedule) {
  if (!isScheduleServiceAvailable(schedule)) {
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-unavailable' } });
  }
}

export async function getBriefingScheduleState({ schedule, accountId }) {
  if (!isScheduleServiceAvailable(schedule)) {
    return { supported: false, task: null };
  }
  try {
    const found = await findManagedTask(schedule, accountId);
    if (!found) return { supported: true, task: null };
    let detail = found;
    try {
      const viewed = await schedule.view({ id: found.id });
      if (viewed && typeof viewed === 'object' && !viewed.code) detail = viewed;
    } catch {
      // Fall back to list snapshot when view is transiently unavailable.
    }
    let lastRunAt = typeof detail.lastRunAt === 'string' ? detail.lastRunAt : null;
    let lastRunStatus = typeof detail.lastRunStatus === 'string' ? detail.lastRunStatus : null;
    if (!lastRunAt && typeof schedule.history === 'function') {
      try {
        const hist = await schedule.history({ id: found.id, limit: 1 });
        const entry = Array.isArray(hist) ? hist[0] : (Array.isArray(hist?.items) ? hist.items[0] : null);
        if (entry) {
          lastRunAt = typeof entry.at === 'string' ? entry.at : (typeof entry.startedAt === 'string' ? entry.startedAt : null);
          lastRunStatus = typeof entry.status === 'string' ? entry.status : (typeof entry.outcome === 'string' ? entry.outcome : null);
        }
      } catch {
        // Optional history lookup.
      }
    }
    return {
      supported: true,
      task: projectTask({ ...detail, lastRunAt, lastRunStatus }),
    };
  } catch (err) {
    if (err instanceof MailError) throw err;
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-error' } });
  }
}

export async function upsertBriefingSchedule({ schedule, db, accountId, input, clock = () => Date.now() }) {
  assertAvailable(schedule);
  const normalized = normalizeScheduleInput(input);
  const timing = buildTiming(normalized);
  const nowIso = toIsoUtc(clock());
  try {
    const existing = await findManagedTask(schedule, accountId);
    let saved;
    if (!existing) {
      saved = await schedule.create({
        title: scheduleTagForAccount(accountId),
        prompt: MAIL_BRIEFING_SCHEDULE_PROMPT,
        timing,
        target: { kind: 'new_once' },
      });
      if (saved?.code) {
        throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-create-failed' } });
      }
      if (!normalized.active) {
        const paused = await schedule.edit({
          id: saved.id,
          action: 'update',
          expectedUpdatedAt: saved.updatedAt,
          patch: { active: false, timing },
        });
        if (paused?.code) {
          throw new MailError('STALE_REVISION');
        }
        saved = paused;
      }
    } else {
      const updated = await schedule.edit({
        id: existing.id,
        action: 'update',
        expectedUpdatedAt: existing.updatedAt,
        patch: { active: normalized.active, timing },
      });
      if (updated?.code === 'schedule_conflict' || updated?.code === 'stale_revision') {
        throw new MailError('STALE_REVISION');
      }
      if (updated?.code) {
        throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-update-failed' } });
      }
      saved = updated;
    }

    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'briefing.schedule.upsert',
      outcome: 'ok',
    });
    return { supported: true, task: projectTask(saved) };
  } catch (err) {
    if (err instanceof MailError) throw err;
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-error' } });
  }
}

export async function runBriefingScheduleNow({ schedule, db, accountId, clock = () => Date.now() }) {
  assertAvailable(schedule);
  const existing = await findManagedTask(schedule, accountId);
  if (!existing) throw new MailError('NOT_FOUND');
  try {
    const res = await schedule.run({ id: existing.id });
    if (res?.code) {
      throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-run-failed' } });
    }
    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'user',
      action: 'briefing.schedule.run',
      outcome: 'ok',
    });
    return { ok: true, id: String(existing.id), runAt: toIsoUtc(clock()) };
  } catch (err) {
    if (err instanceof MailError) throw err;
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-error' } });
  }
}

export async function deleteBriefingSchedule({ schedule, db, accountId, clock = () => Date.now() }) {
  assertAvailable(schedule);
  const existing = await findManagedTask(schedule, accountId);
  if (!existing) throw new MailError('NOT_FOUND');
  try {
    const res = await schedule.edit({
      id: existing.id,
      action: 'delete',
      expectedUpdatedAt: existing.updatedAt,
    });
    if (res?.code === 'schedule_conflict' || res?.code === 'stale_revision') {
      throw new MailError('STALE_REVISION');
    }
    if (res?.code) {
      throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-delete-failed' } });
    }
    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'user',
      action: 'briefing.schedule.delete',
      outcome: 'ok',
    });
    return { supported: true, deleted: true };
  } catch (err) {
    if (err instanceof MailError) throw err;
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-error' } });
  }
}
