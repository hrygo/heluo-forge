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
export const MAIL_BRIEFING_SCHEDULE_PROMPT = '请调用只读工具 forge_mail_query（view="briefing"）读取近 24 小时正常来信晨报，并呈现重点摘要卡片。严禁自动发信、撤回或修改邮件状态。';
export const LEGACY_MAIL_BRIEFING_SCHEDULE_PROMPT = '请调用只读工具 forge_mail_briefing 读取近 24 小时正常来信晨报，并呈现重点摘要卡片。严禁自动发信、撤回或修改邮件状态。';
const DEFAULT_TIME = '08:50:00';
const DEFAULT_WEEKDAYS = Object.freeze([1, 2, 3, 4, 5]);
const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/u;
const REQUIRED_METHODS = ['create', 'list', 'view', 'edit', 'run'];
const LIST_PAGE_LIMIT = 100;
const LIST_MAX_PAGES = 20;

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

export function scheduleTagForAccount(accountId) {
  const short = String(accountId ?? '').replace(/[^A-Za-z0-9_-]/gu, '').slice(-10) || 'default';
  return `${MAIL_BRIEFING_SCHEDULE_TITLE} [${short}]`;
}

function readStoredScheduleRow(db, accountId) {
  if (!db || typeof accountId !== 'string' || !accountId) return null;
  try {
    return db.prepare(
      'SELECT account_id, schedule_id, title, prompt, created_at, updated_at FROM mail_daily_schedule WHERE account_id = ?',
    ).get(accountId) ?? null;
  } catch {
    return null;
  }
}

function saveStoredScheduleRow(db, { accountId, scheduleId, title, prompt, nowIso }) {
  if (!db || !accountId || !scheduleId) return;
  db.prepare(
    `INSERT INTO mail_daily_schedule (account_id, schedule_id, title, prompt, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET
       schedule_id = excluded.schedule_id,
       title = excluded.title,
       prompt = excluded.prompt,
       updated_at = excluded.updated_at`,
  ).run(accountId, String(scheduleId), String(title), String(prompt), nowIso, nowIso);
}

function deleteStoredScheduleRow(db, accountId) {
  if (!db || !accountId) return;
  try {
    db.prepare('DELETE FROM mail_daily_schedule WHERE account_id = ?').run(accountId);
  } catch {
    // Ignore if table not present in minimal test harnesses.
  }
}

function normalizeDeliveryReceipt(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const scheduledAt = typeof raw.scheduledAt === 'string' && raw.scheduledAt ? raw.scheduledAt : null;
  const deliveredAt = typeof raw.deliveredAt === 'string' && raw.deliveredAt ? raw.deliveredAt : null;
  const messageId = typeof raw.messageId === 'string' && raw.messageId ? raw.messageId : null;
  const targetSessionId = typeof raw.targetSessionId === 'string' && raw.targetSessionId ? raw.targetSessionId : null;
  if (!deliveredAt || !scheduledAt || !messageId || !targetSessionId) return null;
  return { scheduledAt, deliveredAt, messageId, targetSessionId };
}

function projectTask(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const status = typeof raw.status === 'string' ? raw.status : (raw.active === false ? 'paused' : 'active');
  const active = status === 'active';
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
  const lastDelivery = normalizeDeliveryReceipt(raw.lastDelivery);

  return {
    id: String(raw.id),
    active,
    status,
    executionActive: raw.executionActive === true,
    kind,
    time,
    timeZone,
    weekdays: kind === 'weekly' ? weekdays : [],
    targetSessionId: typeof raw.target?.sessionId === 'string'
      ? raw.target.sessionId
      : (lastDelivery?.targetSessionId ?? null),
    workspaceId: typeof raw.target?.create?.workspaceId === 'string'
      ? raw.target.create.workspaceId
      : null,
    updatedAt: raw.updatedAt ?? null,
    lastDelivery,
    lastDeliveredAt: lastDelivery?.deliveredAt ?? null,
  };
}

async function listAllTasksPaginated(schedule) {
  const collected = [];
  let offset = 0;
  for (let page = 0; page < LIST_MAX_PAGES; page += 1) {
    const res = await schedule.list({ limit: LIST_PAGE_LIMIT, offset });
    if (!res || typeof res !== 'object' || !Array.isArray(res.items)) break;
    const items = res.items;
    if (items.length === 0) break;
    collected.push(...items);
    offset += items.length;
    const total = Number.isFinite(res.total) ? Number(res.total) : null;
    if (total !== null && offset >= total) break;
    if (total === null && items.length < LIST_PAGE_LIMIT) break;
  }
  return collected;
}

function isOwnedLegacyTask(item, accountId) {
  if (!item || typeof item !== 'object') return false;
  return item.title === scheduleTagForAccount(accountId)
    && (item.prompt === MAIL_BRIEFING_SCHEDULE_PROMPT || item.prompt === LEGACY_MAIL_BRIEFING_SCHEDULE_PROMPT);
}

async function resolveOwnedTask({ schedule, db, accountId, nowIso = toIsoUtc(), persistMatch = true }) {
  const stored = readStoredScheduleRow(db, accountId);
  if (stored?.schedule_id) {
    const viewed = await schedule.view({ id: stored.schedule_id });
    if (viewed?.code === 'schedule_not_found') {
      if (persistMatch) deleteStoredScheduleRow(db, accountId);
      return null;
    }
    if (viewed && typeof viewed === 'object' && !viewed.code) {
      return viewed;
    }
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-view-failed' } });
  }

  // Legacy migration path: strictly match both per-account tagged title AND exact read-only prompt.
  const allItems = await listAllTasksPaginated(schedule);
  const matched = allItems.find((item) => isOwnedLegacyTask(item, accountId)) ?? null;
  if (!matched) return null;
  let detail = matched;
  try {
    const viewed = await schedule.view({ id: matched.id });
    if (viewed?.code === 'schedule_not_found') return null;
    if (viewed && typeof viewed === 'object' && !viewed.code) detail = viewed;
  } catch {
    // Keep list snapshot if view transiently fails.
  }
  if (persistMatch) {
    saveStoredScheduleRow(db, {
      accountId,
      scheduleId: detail.id,
      title: detail.title ?? scheduleTagForAccount(accountId),
      prompt: detail.prompt ?? MAIL_BRIEFING_SCHEDULE_PROMPT,
      nowIso,
    });
  }
  return detail;
}

function assertAvailable(schedule) {
  if (!isScheduleServiceAvailable(schedule)) {
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-unavailable' } });
  }
}

export async function getBriefingScheduleState({ schedule, db = null, accountId, clock = () => Date.now() }) {
  if (!isScheduleServiceAvailable(schedule)) {
    return { supported: false, task: null };
  }
  try {
    const detail = await resolveOwnedTask({ schedule, db, accountId, nowIso: toIsoUtc(clock()) });
    if (!detail) return { supported: true, task: null };
    let lastDelivery = normalizeDeliveryReceipt(detail.lastDelivery);
    if (!lastDelivery && typeof schedule.history === 'function') {
      try {
        const hist = await schedule.history({ id: detail.id, limit: 1 });
        if (hist && typeof hist === 'object' && !hist.code && Array.isArray(hist.records)) {
          lastDelivery = normalizeDeliveryReceipt(hist.records[0]);
        }
      } catch {
        // Optional history lookup.
      }
    }
    return {
      supported: true,
      task: projectTask({ ...detail, lastDelivery }),
    };
  } catch (err) {
    if (err instanceof MailError) throw err;
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-error' } });
  }
}

export async function upsertBriefingSchedule({ schedule, db, accountId, input, workspaceId = null, clock = () => Date.now() }) {
  assertAvailable(schedule);
  const normalized = normalizeScheduleInput(input);
  const timing = buildTiming(normalized);
  const nowIso = toIsoUtc(clock());
  const expectedTitle = scheduleTagForAccount(accountId);
  const targetWorkspaceId = typeof workspaceId === 'string' && workspaceId.trim() ? workspaceId.trim() : null;
  try {
    const existing = await resolveOwnedTask({ schedule, db, accountId, nowIso });
    let saved;
    if (!existing) {
      saved = await schedule.create({
        title: expectedTitle,
        prompt: MAIL_BRIEFING_SCHEDULE_PROMPT,
        timing,
        target: targetWorkspaceId
          ? { kind: 'new_once', create: { workspaceId: targetWorkspaceId } }
          : { kind: 'new_once' },
      });
      if (saved?.code) {
        throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-create-failed' } });
      }
      saveStoredScheduleRow(db, {
        accountId,
        scheduleId: saved.id,
        title: saved.title ?? expectedTitle,
        prompt: saved.prompt ?? MAIL_BRIEFING_SCHEDULE_PROMPT,
        nowIso,
      });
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
      if (updated?.code === 'schedule_not_found') {
        deleteStoredScheduleRow(db, accountId);
        throw new MailError('NOT_FOUND');
      }
      if (updated?.code) {
        throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-update-failed' } });
      }
      saved = updated;
      saveStoredScheduleRow(db, {
        accountId,
        scheduleId: saved.id,
        title: saved.title ?? expectedTitle,
        prompt: saved.prompt ?? MAIL_BRIEFING_SCHEDULE_PROMPT,
        nowIso,
      });
    }

    let lastDelivery = normalizeDeliveryReceipt(saved?.lastDelivery) ?? normalizeDeliveryReceipt(existing?.lastDelivery);
    if (!lastDelivery && saved?.id && typeof schedule.history === 'function') {
      try {
        const hist = await schedule.history({ id: saved.id, limit: 1 });
        if (hist && typeof hist === 'object' && !hist.code && Array.isArray(hist.records)) {
          lastDelivery = normalizeDeliveryReceipt(hist.records[0]);
        }
      } catch {
        // Optional history lookup.
      }
    }
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'briefing.schedule.upsert',
      outcome: 'ok',
    });
    return { supported: true, task: projectTask({ ...saved, lastDelivery }) };
  } catch (err) {
    if (err instanceof MailError) throw err;
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-error' } });
  }
}

export async function runBriefingScheduleNow({ schedule, db, accountId, clock = () => Date.now() }) {
  assertAvailable(schedule);
  const nowIso = toIsoUtc(clock());
  const existing = await resolveOwnedTask({ schedule, db, accountId, nowIso });
  if (!existing) throw new MailError('NOT_FOUND');
  try {
    const res = await schedule.run({ id: existing.id });
    if (res?.code === 'schedule_not_found') {
      deleteStoredScheduleRow(db, accountId);
      throw new MailError('NOT_FOUND');
    }
    if (res?.code) {
      throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-run-failed' } });
    }
    appendAuditEvent(db, {
      at: nowIso,
      accountId,
      actorEvent: 'user',
      action: 'briefing.schedule.run',
      outcome: 'ok',
    });
    return { ok: true, id: String(existing.id), runAt: nowIso };
  } catch (err) {
    if (err instanceof MailError) throw err;
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-error' } });
  }
}

export async function deleteBriefingSchedule({ schedule, db, accountId, clock = () => Date.now() }) {
  assertAvailable(schedule);
  const nowIso = toIsoUtc(clock());
  const existing = await resolveOwnedTask({ schedule, db, accountId, nowIso, persistMatch: false });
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
    if (res?.code === 'schedule_not_found') {
      deleteStoredScheduleRow(db, accountId);
      return { supported: true, deleted: true };
    }
    if (res?.code) {
      throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'schedule-delete-failed' } });
    }
    deleteStoredScheduleRow(db, accountId);
    appendAuditEvent(db, {
      at: nowIso,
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
