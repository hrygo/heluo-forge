/**
 * Auth lifecycle sub-router: `/auth/start`, `/auth/cancel`, and confirmed `/auth/disconnect`.
 */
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
    const out = await authController.disconnect(identity);
    writeJson(res, 200, out);
    return true;
  }

  return false;
}
