/**
 * Auth lifecycle sub-router: `/auth/start`, `/auth/cancel`, and confirmed `/auth/disconnect`.
 */
import { appendAuditEvent } from '../domain/audit.mjs';
import { deleteBriefingSchedule } from '../domain/briefing-schedule.mjs';
import { toIsoUtc } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { assertOnlyKeys, readJsonBody, writeJson } from './helpers.mjs';

export async function handleAuthRoutes({
  req,
  res,
  method,
  pathname,
  identity,
  authController,
  checkAvailability,
  attachmentStore = null,
  getSchedule = null,
  db = null,
  clock = () => Date.now(),
}) {
  if (method === 'POST' && pathname === '/auth/start') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['revalidate']));
    if (body.revalidate !== undefined && typeof body.revalidate !== 'boolean') {
      throw new MailError('INVALID_INPUT', { details: { field: 'revalidate' } });
    }
    const availability = await checkAvailability();
    if (!availability.reachable) {
      throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: availability.reason } });
    }
    const current = authController.getAuthSnapshot(identity);
    if (current.state === 'connected' && body.revalidate !== true) {
      writeJson(res, 200, { auth: current });
      return true;
    }
    if (current.state === 'unavailable' && current.reason !== 'account-mismatch') {
      throw new MailError('MAIL_NOT_BOUND', { details: { reason: current.reason } });
    }
    const next = await authController.startLogin(identity, { revalidate: body.revalidate === true });
    if (next.state === 'unavailable') {
      throw new MailError('MAIL_NOT_BOUND', { details: { reason: next.reason } });
    }
    writeJson(res, next.state === 'connected' ? 200 : 202, { auth: next });
    return true;
  }

  if (method === 'POST' && pathname === '/auth/cancel') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    const next = await authController.cancelLogin(identity);
    writeJson(res, 200, { auth: next });
    return true;
  }

  if (method === 'POST' && pathname === '/auth/disconnect') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['confirm']));
    if (body.confirm !== true) {
      throw new MailError('INVALID_INPUT', { details: { field: 'confirm' } });
    }
    if (typeof authController.disconnect !== 'function') {
      throw new MailError('TRANSPORT_UNAVAILABLE');
    }
    // Delete any DSH scheduled briefing BEFORE `authController.disconnect` purges
    // `mail_daily_schedule` and `account_binding` (avoids FK failure & orphan tasks).
    if (identity?.ok && identity.accountId) {
      try {
        const schedule = typeof getSchedule === 'function' ? getSchedule() : null;
        if (schedule && db) {
          await deleteBriefingSchedule({ schedule, db, accountId: identity.accountId, clock });
        }
      } catch {
        // Best-effort schedule cleanup during disconnect; never block disconnect completion.
      }
    }
    const out = await authController.disconnect(identity);
    if (identity?.ok && identity.accountId) {
      attachmentStore?.purgeAccountFiles?.(identity.accountId);
      if (db && typeof db.prepare === 'function') {
        try {
          appendAuditEvent(db, {
            at: toIsoUtc(clock()),
            accountId: identity.accountId,
            actorEvent: 'user',
            action: 'mail.auth.disconnect',
            outcome: 'ok',
          });
        } catch {
          // Audit append is best-effort after purge.
        }
      }
    }
    writeJson(res, 200, out);
    return true;
  }

  return false;
}
