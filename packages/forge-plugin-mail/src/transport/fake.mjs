/**
 * Deterministic in-memory `FakeTransport` with zero real network calls and
 * programmable fault injection for M1 unit/integration verification.
 */
import { randomUUID } from 'node:crypto';

export function createFakeTransport(options = {}) {
  const capabilities = {
    available: options.available ?? true,
    supportsFolderRole: options.supportsFolderRole ?? true,
    supportsSentLookup: options.supportsSentLookup ?? true,
    supportsOab: options.supportsOab ?? true,
    ...(options.reason ? { reason: options.reason } : {}),
  };

  const folders = new Map();
  const messages = new Map();
  const oabContacts = new Map();
  const sentByCorrelation = new Map();
  const deliveryCalls = [];
  const lookupCalls = [];

  let deliverFault = options.deliverFault ?? null;
  let syncFault = options.syncFault ?? null;
  let oabFault = options.oabFault ?? null;
  let lookupFault = options.lookupFault ?? null;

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
    getDeliveryCalls() {
      return [...deliveryCalls];
    },
    getLookupCalls() {
      return [...lookupCalls];
    },

    async syncFolders({ accountId }) {
      if (!capabilities.available) throw Object.assign(new Error('unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      if (syncFault) throw syncFault;
      return { folders: ensureList(folders, accountId).map((f) => ({ ...f })) };
    },

    async syncMessages({ accountId, folderId }) {
      if (!capabilities.available) throw Object.assign(new Error('unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      if (syncFault) throw syncFault;
      const items = ensureList(messages, accountId).filter((m) => !folderId || m.folderId === folderId);
      return { items: items.map((m) => ({ ...m })), nextCursor: null };
    },

    async readMessage({ accountId, serverMid }) {
      if (!capabilities.available) throw Object.assign(new Error('unavailable'), { code: 'TRANSPORT_UNAVAILABLE' });
      const msg = ensureList(messages, accountId).find((m) => m.serverMid === serverMid);
      if (!msg) return null;
      return { ...msg };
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
      deliveryCalls.push({ accountId, attemptCorrelationId, subject: draftSnapshot?.subject ?? '' });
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
