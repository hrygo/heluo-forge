/**
 * Sub-router for XiaoYuan Mail default workspace (`小原邮件WS`) management and
 * per-email session continuation links (`/mail/v1/workspace*`).
 */
import { MailError } from '../transport/error-map.mjs';
import {
  assertOnlyKeys,
  parsePositiveIntParam,
  readJsonBody,
  safeDecodeParam,
  writeJson,
} from './helpers.mjs';

export async function handleWorkspaceRoutes({
  req,
  res,
  method,
  pathname,
  rawUrl,
  accountId,
  mailWorkspace,
}) {
  if (!pathname.startsWith('/workspace')) return false;
  if (!mailWorkspace) {
    throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'workspace-unavailable' } });
  }

  // GET /workspace (strictly read-only; never auto-creates directory or workspace)
  if (method === 'GET' && pathname === '/workspace') {
    writeJson(res, 200, await mailWorkspace.getWorkspaceStatus({ accountId, autoCreate: false }));
    return true;
  }

  // POST /workspace/ensure (lazy idempotent creation; never overrides deleted_by_user)
  if (method === 'POST' && pathname === '/workspace/ensure') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    writeJson(res, 200, await mailWorkspace.getWorkspaceStatus({ accountId, autoCreate: true }));
    return true;
  }

  // POST /workspace/recreate (explicit user recovery after deletion)
  if (method === 'POST' && pathname === '/workspace/recreate') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    writeJson(res, 200, await mailWorkspace.recreateWorkspace({ accountId }));
    return true;
  }

  // POST /workspace/directory (update default environment directory via host workspaceRegistry)
  if (method === 'POST' && pathname === '/workspace/directory') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['directory']));
    if (typeof body.directory !== 'string' || !body.directory.trim()) {
      throw new MailError('INVALID_INPUT', { details: { field: 'directory' } });
    }
    writeJson(res, 200, await mailWorkspace.updateWorkspaceDirectory({
      accountId,
      directory: body.directory,
    }));
    return true;
  }

  // POST /workspace/open-directory (strictly opens bound workspace dir; ignores client paths)
  if (method === 'POST' && pathname === '/workspace/open-directory') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set());
    writeJson(res, 200, await mailWorkspace.openWorkspaceDirectory({ accountId }));
    return true;
  }

  // GET /workspace/sessions[?messageId=...&limit=...]
  if (method === 'GET' && pathname === '/workspace/sessions') {
    const messageId = rawUrl.searchParams.get('messageId');
    if (messageId !== null) {
      const trimmed = messageId.trim();
      if (!trimmed) throw new MailError('INVALID_INPUT', { details: { field: 'messageId' } });
      const item = mailWorkspace.getMessageSessionLink({ accountId, messageId: trimmed });
      writeJson(res, 200, { item });
      return true;
    }
    const limit = parsePositiveIntParam(rawUrl.searchParams.get('limit'), {
      fallback: 50,
      min: 1,
      max: 100,
      field: 'limit',
    });
    writeJson(res, 200, { items: mailWorkspace.listMessageSessionLinks({ accountId, limit }) });
    return true;
  }

  // POST /workspace/sessions (bind clean message to workspace session for continuation)
  if (method === 'POST' && pathname === '/workspace/sessions') {
    const body = await readJsonBody(req);
    assertOnlyKeys(body, new Set(['messageId', 'sessionId', 'workspaceId', 'subjectSnapshot']));
    if (body.subjectSnapshot !== undefined && typeof body.subjectSnapshot !== 'string') {
      throw new MailError('INVALID_INPUT', { details: { field: 'subjectSnapshot' } });
    }
    const saved = mailWorkspace.upsertMessageSessionLink({
      accountId,
      messageId: body.messageId,
      sessionId: body.sessionId,
      workspaceId: body.workspaceId,
      subjectSnapshot: body.subjectSnapshot ?? '',
    });
    writeJson(res, 201, { item: saved });
    return true;
  }

  // DELETE /workspace/sessions/:messageId
  const linkMatch = /^\/workspace\/sessions\/([^/]+)$/u.exec(pathname);
  if (method === 'DELETE' && linkMatch) {
    writeJson(res, 200, mailWorkspace.deleteMessageSessionLink({
      accountId,
      messageId: safeDecodeParam(linkMatch[1]),
    }));
    return true;
  }

  return false;
}
