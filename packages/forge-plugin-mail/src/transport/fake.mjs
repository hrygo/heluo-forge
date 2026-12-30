/**
 * Deterministic in-memory `FakeTransport` with zero real network calls and
 * programmable fault injection for M1 unit/integration verification.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDangerousAttachmentFileName } from '../domain/attachment-store.mjs';

export function createFakeTransport(options = {}) {
  const capabilities = {
    available: options.available ?? true,
    supportsFolderRole: options.supportsFolderRole ?? true,
    supportsSentLookup: options.supportsSentLookup ?? true,
    supportsOab: options.supportsOab ?? true,
    supportsReadState: options.supportsReadState ?? true,
    supportsAttachmentDownload: options.supportsAttachmentDownload ?? true,
    supportsNativeFileActions: options.supportsNativeFileActions ?? false,
    supportsRecall: options.supportsRecall ?? true,
    ...(options.reason ? { reason: options.reason } : {}),
  };

  const folders = new Map();
  const messages = new Map();
  const oabContacts = new Map();
  const sentByCorrelation = new Map();
  const attachmentBytes = new Map();
  const recallResults = new Map();
  const deliveryCalls = [];
  const lookupCalls = [];
  const readStateCalls = [];
  const recallCalls = [];
  const downloadCalls = [];
  const fileActionCalls = [];

  let deliverFault = options.deliverFault ?? null;
  let syncFault = options.syncFault ?? null;
  let oabFault = options.oabFault ?? null;
  let lookupFault = options.lookupFault ?? null;
  let recallFault = options.recallFault ?? null;
  let downloadHook = options.downloadHook ?? null;
  let fileActionHook = options.fileActionHook ?? null;

  function ensureList(map, key) {
    let arr = map.get(key);
    if (!arr) {
      arr = [];
      map.set(key, arr);
    }
    return arr;
  }

  return {
    get capabilities() {
      return Object.freeze({ ...capabilities });
    },
    setCapabilities(patch) {
      Object.assign(capabilities, patch);
    },
    setDeliverFault(fault) {
      deliverFault = fault;
    },
    setSyncFault(fault) {
      syncFault = fault;
    },
    setOabFault(fault) {
      oabFault = fault;
    },
    setLookupFault(fault) {
      lookupFault = fault;
    },
    seedFolders(accountId, list) {
      folders.set(accountId, list.map((f) => ({ ...f })));
    },
    seedMessages(accountId, list) {
      messages.set(accountId, list.map((m) => ({ ...m })));
    },
    seedOab(accountId, list) {
      oabContacts.set(accountId, list.map((c) => ({ ...c })));
    },
    seedSentCorrelation(attemptCorrelationId, serverMessageId) {
      sentByCorrelation.set(attemptCorrelationId, serverMessageId);
    },
    seedAttachmentBytes(accountId, serverMid, attachmentId, { buffer, contentType = 'application/octet-stream', fileName = 'attachment' }) {
      attachmentBytes.set(`${accountId}::${serverMid}::${attachmentId}`, {
        buffer: Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer),
        contentType,
        fileName,
      });
    },
    setRecallFault(fault) {
      recallFault = fault;
    },
    setRecallResult(serverMid, recipients) {
      recallResults.set(String(serverMid), recipients);
    },
    setDownloadHook(fn) {
      downloadHook = fn;
    },
    setFileActionHook(fn) {
      fileActionHook = fn;
    },
    getDeliveryCalls() {
      return [...deliveryCalls];
    },
    getLookupCalls() {
      return [...lookupCalls];
    },
    getReadStateCalls() {
      return [...readStateCalls];
    },
    getRecallCalls() {
      return [...recallCalls];
    },
    getDownloadCalls() {
      return [...downloadCalls];
    },
    getFileActionCalls() {
      return [...fileActionCalls];
    },

    async syncFolders({ accountId }) {
      if (!capabilities.available) throw Object.assign(new Error('unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      if (syncFault) throw syncFault;
      return { folders: ensureList(folders, accountId).map((f) => ({ ...f })) };
    },

    async syncMessages({ accountId, folderId, cursor = null, limit = 50 }) {
      if (!capabilities.available) throw Object.assign(new Error('unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      if (syncFault) throw syncFault;
      const all = ensureList(messages, accountId).filter((m) => !folderId || m.folderId === folderId);
      const parsedStart = cursor ? Number.parseInt(String(cursor), 10) : 0;
      const start = Number.isSafeInteger(parsedStart) && parsedStart >= 0 ? parsedStart : 0;
      const pageLimit = Math.min(100, Math.max(1, Number.isSafeInteger(limit) ? limit : 50));
      const items = all.slice(start, start + pageLimit).map((m) => ({
        ...m,
        hasAttachment: Boolean(m.hasAttachment || (Array.isArray(m.attachments) && m.attachments.length > 0)),
      }));
      const nextCursor = start + items.length < all.length && items.length > 0
        ? String(start + items.length)
        : null;
      return { items, nextCursor, total: all.length };
    },

    async readMessage({ accountId, serverMid }) {
      if (!capabilities.available) throw Object.assign(new Error('unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      const msg = ensureList(messages, accountId).find((m) => m.serverMid === serverMid);
      if (!msg) return null;
      const attachments = Array.isArray(msg.attachments) ? msg.attachments.map((a) => ({ ...a })) : [];
      return {
        ...msg,
        hasAttachment: Boolean(msg.hasAttachment || attachments.length > 0),
        attachments,
      };
    },

    async updateReadState({ accountId, serverMid, isRead }) {
      if (!capabilities.available || !capabilities.supportsReadState) {
        throw Object.assign(new Error('unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      }
      readStateCalls.push({ accountId, serverMid, isRead: Boolean(isRead) });
      const list = ensureList(messages, accountId);
      const target = list.find((m) => m.serverMid === serverMid);
      if (target) target.isRead = Boolean(isRead);
      return { ok: true };
    },

    async downloadAttachment({ accountId, serverMid, attachmentId }) {
      downloadCalls.push({ accountId, serverMid, attachmentId, mode: 'legacy' });
      if (!capabilities.available || !capabilities.supportsAttachmentDownload) {
        throw Object.assign(new Error('unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      }
      const entry = attachmentBytes.get(`${accountId}::${serverMid}::${attachmentId}`);
      if (!entry) {
        throw Object.assign(new Error('attachment not found'), { code: 'NOT_FOUND' });
      }
      return {
        buffer: Buffer.from(entry.buffer),
        contentType: entry.contentType,
        byteSize: entry.buffer.byteLength,
      };
    },

    async downloadAttachmentToFile({
      accountId,
      serverMid,
      attachmentId,
      destAccountDir,
      relTempPath,
      maxBytes = 2 * 1024 * 1024 * 1024,
      priority = 'normal',
      signal,
      onProgress,
    }) {
      downloadCalls.push({ accountId, serverMid, attachmentId, priority, mode: 'stream' });
      if (!capabilities.available || !capabilities.supportsAttachmentDownload) {
        throw Object.assign(new Error('unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      }
      if (signal?.aborted) {
        throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
      }
      if (typeof downloadHook === 'function') {
        const hooked = await downloadHook({
          accountId, serverMid, attachmentId, destAccountDir, relTempPath, maxBytes, priority, signal, onProgress,
        });
        if (hooked !== undefined) return hooked;
      }
      const entry = attachmentBytes.get(`${accountId}::${serverMid}::${attachmentId}`);
      if (!entry) {
        throw Object.assign(new Error('attachment not found'), { code: 'NOT_FOUND' });
      }
      if (entry.buffer.byteLength > maxBytes) {
        throw Object.assign(new Error('attachment too large'), { code: 'HTTP_RESPONSE_TOO_LARGE' });
      }
      const destPath = join(destAccountDir, relTempPath);
      await mkdir(dirname(destPath), { recursive: true });
      const fh = await open(destPath, 'wx', 0o600);
      try {
        await fh.write(entry.buffer, 0, entry.buffer.byteLength);
        await fh.close();
      } catch (err) {
        await fh.close().catch(() => {});
        await rm(destPath, { force: true }).catch(() => {});
        throw err;
      }
      onProgress?.({ receivedBytes: entry.buffer.byteLength, totalBytes: entry.buffer.byteLength });
      return {
        byteSize: entry.buffer.byteLength,
        sha256: `sha256:${createHash('sha256').update(entry.buffer).digest('hex')}`,
        contentType: entry.contentType,
        headBuffer: entry.buffer.subarray(0, 8192),
      };
    },

    async performFileAction({ accountId, action, relPath, suggestedName, confirmDangerous = false }) {
      fileActionCalls.push({ accountId, action, relPath, suggestedName, confirmDangerous });
      if (!capabilities.available || !capabilities.supportsNativeFileActions) {
        return { ok: false, code: 'FILE_UNAVAILABLE' };
      }
      if (action === 'open' && isDangerousAttachmentFileName(suggestedName || relPath) && !confirmDangerous) {
        return { ok: false, code: 'FILE_CONFIRM_REQUIRED' };
      }
      if (typeof fileActionHook === 'function') {
        return await fileActionHook({ accountId, action, relPath, suggestedName, confirmDangerous });
      }
      if (action === 'save-as') return { ok: true, cancelled: false };
      return { ok: true };
    },

    async recallMessage({ accountId, serverMid }) {
      recallCalls.push({ accountId, serverMid });
      if (!capabilities.available || !capabilities.supportsRecall) {
        return { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
      }
      if (typeof recallFault === 'function') {
        return await recallFault({ accountId, serverMid });
      }
      if (recallFault === 'timeout' || recallFault === 'disconnect') {
        throw new Error(`simulated recall ${recallFault}`);
      }
      if (recallFault === 'rejected_known') {
        return { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
      }
      const custom = recallResults.get(String(serverMid));
      return {
        outcome: 'recalled',
        recipients: Array.isArray(custom) ? custom : [{ emailAddress: ['recipient', 'corp.example'].join('@'), status: 0 }],
      };
    },

    async listDirectoryContacts({ accountId, cursor }) {
      if (!capabilities.available || !capabilities.supportsOab) {
        throw Object.assign(new Error('unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      }
      if (oabFault) throw oabFault;
      const list = ensureList(oabContacts, accountId);
      if (cursor) return { items: [], nextCursor: null };
      return { items: list.map((c) => ({ ...c })), nextCursor: null };
    },

    async deliver({ accountId, draftSnapshot, attemptCorrelationId }) {
      const isHtml = Boolean(typeof draftSnapshot?.html === 'string' && draftSnapshot.html.trim() !== '');
      const attachments = Array.isArray(draftSnapshot?.attachments)
        ? draftSnapshot.attachments.map((item) => ({
          attachmentId: item.attachmentId,
          fileName: item.fileName,
          mimeType: item.mimeType,
          byteSize: item.byteSize,
          sha256: item.sha256,
        }))
        : [];
      deliveryCalls.push({
        accountId,
        attemptCorrelationId,
        subject: draftSnapshot?.subject ?? '',
        isHtml,
        ...(isHtml ? { html: draftSnapshot.html } : {}),
        attachments,
      });
      if (!capabilities.available) {
        return { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
      }
      if (typeof deliverFault === 'function') {
        return await deliverFault({ accountId, draftSnapshot, attemptCorrelationId });
      }
      if (deliverFault === 'timeout' || deliverFault === 'disconnect' || deliverFault === 'corrupt') {
        throw new Error(`simulated ${deliverFault}`);
      }
      if (deliverFault === 'rejected_known') {
        return { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
      }
      if (deliverFault === 'session_expired') {
        const err = new Error('session expired');
        err.code = 'SESSION_EXPIRED';
        throw err;
      }
      const serverMessageId = `srv_${randomUUID()}`;
      sentByCorrelation.set(attemptCorrelationId, serverMessageId);
      return { outcome: 'accepted', serverMessageId };
    },

    async lookupSentByCorrelation({ accountId, attemptCorrelationId }) {
      lookupCalls.push({ accountId, attemptCorrelationId });
      if (lookupFault) throw lookupFault;
      const serverMessageId = sentByCorrelation.get(attemptCorrelationId);
      if (!serverMessageId) return { uniqueMatch: false, serverMessageId: null };
      return { uniqueMatch: true, serverMessageId };
    },
  };
}
