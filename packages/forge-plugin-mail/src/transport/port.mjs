/**
 * Stage 1 frozen transport port contract (`040F §3`, `040H §2`).
 *
 * Defines the six narrow ports:
 * - `capabilities`: `{ available, supportsFolderRole, supportsSentLookup, supportsOab, reason? }`
 * - `syncFolders({ accountId })`
 * - `syncMessages({ accountId, folderId, cursor })`
 * - `readMessage({ accountId, serverMid })`
 * - `listDirectoryContacts({ accountId, cursor })` (optional)
 * - `deliver({ accountId, draftSnapshot, attemptCorrelationId })`
 * - `lookupSentByCorrelation({ accountId, attemptCorrelationId })` (optional)
 */

export const UNAVAILABLE_CAPABILITIES = Object.freeze({
  available: false,
  supportsFolderRole: false,
  supportsSentLookup: false,
  supportsOab: false,
  supportsReadState: false,
  supportsAttachmentDownload: false,
  supportsNativeFileActions: false,
  supportsRecall: false,
  reason: 'transport-unavailable',
});

export function createUnavailableTransport(reason = 'transport-unavailable') {
  return Object.freeze({
    capabilities: Object.freeze({
      available: false,
      supportsFolderRole: false,
      supportsSentLookup: false,
      supportsOab: false,
      supportsReadState: false,
      supportsAttachmentDownload: false,
      supportsNativeFileActions: false,
      supportsRecall: false,
      reason,
    }),
    async syncFolders() {
      const err = new Error('transport unavailable');
      err.code = 'TRANSPORT_UNAVAILABLE';
      throw err;
    },
    async syncMessages() {
      const err = new Error('transport unavailable');
      err.code = 'TRANSPORT_UNAVAILABLE';
      throw err;
    },
    async readMessage() {
      const err = new Error('transport unavailable');
      err.code = 'TRANSPORT_UNAVAILABLE';
      throw err;
    },
    async updateReadState() {
      const err = new Error('transport unavailable');
      err.code = 'TRANSPORT_UNAVAILABLE';
      throw err;
    },
    async downloadAttachment() {
      const err = new Error('transport unavailable');
      err.code = 'TRANSPORT_UNAVAILABLE';
      throw err;
    },
    async downloadAttachmentToFile() {
      const err = new Error('transport unavailable');
      err.code = 'TRANSPORT_UNAVAILABLE';
      throw err;
    },
    async performFileAction() {
      return { ok: false, code: 'FILE_UNAVAILABLE' };
    },
    async recallMessage() {
      return { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
    },
    async deliver() {
      return { outcome: 'rejected_known', errorCode: 'TRANSPORT_UNAVAILABLE' };
    },
  });
}
