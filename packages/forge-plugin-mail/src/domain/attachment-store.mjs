/**
 * Controlled local attachment cache repository & background silent download queue
 * (`mail_attachment_cache`, SQLite v8).
 *
 * Security & architecture invariants:
 * - Zero cloud direct-read: preview, download, open, reveal, save-as, and forward
 *   attachment reads operate strictly on persisted local files under
 *   `<rootDir>/<accountId>/files/...`.
 * - Strict `spam_state === 'clean'` gate on every enqueue, prepare, read, and file action.
 * - Atomic `.tmp/<uuid>.part` -> `rename` writes with anchored paths (anti-traversal).
 * - Low-priority background silent queue (`<= autoDownloadMaxBytes`, non-TRS) never
 *   blocks install, startup, sync, or reading (`AGENTS.md §4` P12).
 * - User clicks elevate queued items to `high` priority and lift the silent threshold
 *   up to `MAX_SINGLE_ATTACHMENT_CACHE_BYTES` (2 GB), deduplicating in-flight downloads.
 * - Per-account LRU quota (default `0` = unlimited total cache; explicit positive
 *   `quotaBytes` enables automatic LRU eviction) strictly protects active read
 *   leases and attachments referenced by active drafts or non-terminal send jobs.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, statfs as nodeStatfs, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { registerAccountAttachmentCleanup, toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { inferAttachmentMime, looksLikeActiveMarkup, sniffBinaryMime } from './attachment-preview.mjs';
import { getSettings } from './settings.mjs';

export const DEFAULT_ACCOUNT_QUOTA_BYTES = 0;
export const DEFAULT_AUTO_DOWNLOAD_MAX_BYTES = 50 * 1024 * 1024;
export const MAX_SINGLE_ATTACHMENT_CACHE_BYTES = 2 * 1024 * 1024 * 1024;
export const MIN_FREE_DISK_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_LOW_QUEUE_SIZE = 256;
const FREE_DISK_CACHE_TTL_MS = 15_000;
const DEFAULT_MAX_CONCURRENCY = 2;
const PROGRESS_PERSIST_INTERVAL_MS = 150;
const MOTW_PAYLOAD = '[ZoneTransfer]\r\nZoneId=3\r\n';
const IGNORABLE_MOTW_FS_CODES = new Set(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOENT', 'EACCES', 'EPERM', 'EROFS']);

export const DANGEROUS_OPEN_EXTENSIONS = Object.freeze([
  '.exe', '.msi', '.msp', '.bat', '.cmd', '.com', '.scr', '.pif',
  '.vbs', '.vbe', '.js', '.jse', '.ws', '.wsf', '.wsh', '.sct', '.ps1', '.psm1', '.ps1xml',
  '.hta', '.cpl', '.jar', '.jnlp', '.reg', '.lnk', '.url', '.website', '.search-ms',
  '.scf', '.msc', '.inf', '.chm', '.application', '.gadget',
  '.vhd', '.vhdx', '.iso', '.img',
  '.xll', '.iqy', '.dotm', '.xlam', '.docm', '.xlsm', '.pptm',
  '.app', '.dmg', '.pkg', '.mpkg', '.command', '.tool', '.workflow',
  '.action', '.terminal', '.applescript', '.scpt',
  '.sh', '.bash', '.zsh', '.csh', '.ksh', '.run', '.bin',
  '.appimage', '.deb', '.rpm', '.desktop',
  '.py', '.pl', '.rb',
]);

const DANGEROUS_EXT_SET = new Set(DANGEROUS_OPEN_EXTENSIONS);
const SAFE_ACCOUNT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/u;
// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_RE = /[\\/\u0000-\u001f\u007f<>:"|?*]/gu;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u;

export function isDangerousAttachmentFileName(rawFileName) {
  const cleaned = String(rawFileName ?? '').trim().replace(/[\s.]+$/u, '').toLowerCase();
  if (!cleaned) return false;
  const slashIdx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  const base = slashIdx >= 0 ? cleaned.slice(slashIdx + 1) : cleaned;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return false;
  return DANGEROUS_EXT_SET.has(base.slice(dot));
}

function truncateUtf8Bytes(input, maxBytes) {
  if (maxBytes <= 0) return '';
  let out = '';
  let used = 0;
  for (const ch of input) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (used + chBytes > maxBytes) break;
    out += ch;
    used += chBytes;
  }
  return out;
}

export function sanitizeCacheFileName(rawName) {
  const cleaned = String(rawName ?? 'attachment').replace(UNSAFE_NAME_RE, '_').trim();
  const base = basename(cleaned).replace(/^\.+/u, '').replace(/[. ]+$/u, '').trim();
  if (!base || base === '.' || base === '..') return 'attachment';
  const maxBytes = 180;
  if (Buffer.byteLength(base, 'utf8') <= maxBytes) return base;
  const dot = base.lastIndexOf('.');
  if (dot > 0) {
    const ext = base.slice(dot);
    const extBytes = Buffer.byteLength(ext, 'utf8');
    if (extBytes > 0 && extBytes <= 24) {
      const stem = truncateUtf8Bytes(base.slice(0, dot), maxBytes - extBytes).replace(/[. ]+$/u, '');
      return `${stem || 'file'}${ext}`;
    }
  }
  return truncateUtf8Bytes(base, maxBytes).replace(/[. ]+$/u, '') || 'attachment';
}

function makeTaskKey(accountId, messageId, attachmentId) {
  return `${accountId}\0${messageId}\0${attachmentId}`;
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value ?? '')).digest('hex');
}

function safeParseJsonArray(raw) {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function resolveSafeSniffedMime({ fileName, declaredMime, contentType, headBuffer }) {
  const sniffed = sniffBinaryMime(headBuffer);
  let resolved = sniffed ?? inferAttachmentMime(fileName, contentType || declaredMime);
  if (resolved === 'application/pdf' && (sniffed !== 'application/pdf' || looksLikeActiveMarkup(headBuffer))) {
    return 'application/octet-stream';
  }
  if (!sniffed && resolved.startsWith('image/') && looksLikeActiveMarkup(headBuffer)) {
    return 'application/octet-stream';
  }
  if (resolved === 'image/svg+xml' || resolved === 'text/html' || resolved === 'application/xhtml+xml') {
    return 'application/octet-stream';
  }
  return resolved;
}

/**
 * Pure IAM admission check for attachment caching & background downloads (DSH P3: fail closed).
 */
export function isAttachmentDownloadAdmitted({ accountId, isIamActive }) {
  if (typeof accountId !== 'string' || accountId === '') return false;
  if (typeof isIamActive !== 'function') return false;
  return Boolean(isIamActive(accountId));
}

/**
 * Pure quota-headroom gate for low-priority silent downloads (prevents non-converging churn).
 */
export function hasLowPriorityQuotaHeadroom({ usedBytes, reservedBytes = 0, incomingBytes = 0, quotaBytes }) {
  if (!Number.isFinite(quotaBytes) || quotaBytes <= 0) return true;
  const used = Math.max(0, Number(usedBytes) || 0);
  const reserved = Math.max(0, Number(reservedBytes) || 0);
  const incoming = Math.max(0, Number(incomingBytes) || 0);
  return used + reserved + incoming <= quotaBytes;
}

function isProgrammingError(error) {
  return error instanceof TypeError || error instanceof ReferenceError;
}

/**
 * Best-effort Windows Mark-of-the-Web (`Zone.Identifier` ADS) writer for downloaded attachments.
 * Ignores non-NTFS / permission FS codes; preserves programming errors (`TypeError`/`ReferenceError`).
 */
export async function writeWindowsMotw(filePath, { platform = process.platform, writeFileFn = writeFile } = {}) {
  if (platform !== 'win32' || typeof filePath !== 'string' || filePath === '') return false;
  try {
    await writeFileFn(`${filePath}:Zone.Identifier`, MOTW_PAYLOAD, 'utf8');
    return true;
  } catch (err) {
    if (isProgrammingError(err)) throw err;
    if (typeof err?.code === 'string' && IGNORABLE_MOTW_FS_CODES.has(err.code)) return false;
    return false;
  }
}

function mapDownloadErrorCode(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === 'IAM_DENIED' || code === 'IAM_INACTIVE') return 'IAM_DENIED';
  if (code === 'SESSION_EXPIRED') return 'SESSION_EXPIRED';
  if (code === 'AUTH_ACCOUNT_MISMATCH') return 'AUTH_ACCOUNT_MISMATCH';
  if (code === 'HTTP_RESPONSE_TOO_LARGE' || code === 'INVALID_INPUT') return 'INVALID_INPUT';
  if (code === 'NOT_FOUND') return 'NOT_FOUND';
  if (code === 'HTTP_ABORTED' || code === 'ABORTED' || error?.name === 'AbortError') return 'ABORTED';
  return 'TRANSPORT_UNAVAILABLE';
}

function isRegularFilePresent(absPath) {
  try {
    const st = lstatSync(absPath);
    return st.isFile() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

export function createAttachmentStore({
  db,
  getTransport,
  isIamActive = null,
  isConnected = null,
  getConnectionSeq = null,
  onSessionExpired = null,
  onAccountMismatch = null,
  onEvent = null,
  rootDir = null,
  dbPath = ':memory:',
  profileDir = null,
  quotaBytes = DEFAULT_ACCOUNT_QUOTA_BYTES,
  maxConcurrency = DEFAULT_MAX_CONCURRENCY,
  minFreeDiskBytes = MIN_FREE_DISK_BYTES,
  maxLowQueueSize = MAX_LOW_QUEUE_SIZE,
  statfsFn = nodeStatfs,
  clock = () => Date.now(),
  removeFile = (absPath) => rmSync(absPath, { force: true }),
  fileExists = (absPath) => existsSync(absPath),
  writeMotw = writeWindowsMotw,
}) {
  let resolvedRoot = null;
  let ownedTempRoot = false;
  if (typeof rootDir === 'string' && rootDir.trim() !== '') {
    resolvedRoot = resolve(rootDir.trim());
  } else if (typeof profileDir === 'string' && profileDir.trim() !== '') {
    resolvedRoot = join(resolve(profileDir.trim()), 'mail-attachments');
  } else if (typeof dbPath === 'string' && dbPath !== '' && dbPath !== ':memory:') {
    resolvedRoot = join(dirname(resolve(dbPath)), 'mail-attachments');
  } else {
    resolvedRoot = join(tmpdir(), `heluo-mail-att-${randomUUID()}`);
    ownedTempRoot = true;
  }

  let disposed = false;
  let activeCount = 0;
  let progressWithTotalStmt = null;
  let progressOnlyStmt = null;
  const highQueue = [];
  const lowQueue = [];
  const queuedTasks = new Map();
  const inFlight = new Map();
  const inFlightTempPaths = new Set();
  const activeReadLeases = new Map();

  function emitEvent(event) {
    if (typeof onEvent !== 'function') return;
    try {
      onEvent(event);
    } catch {
      // Event observers must never disrupt store state transitions.
    }
  }

  function isIamAdmitted(accountId) {
    return isAttachmentDownloadAdmitted({ accountId, isIamActive });
  }

  function isDownloadConnected(accountId) {
    if (!isIamAdmitted(accountId)) return false;
    if (typeof isConnected === 'function') return Boolean(isConnected(accountId));
    return true;
  }

  function getProgressStatements() {
    if (!progressWithTotalStmt) {
      progressWithTotalStmt = db.prepare(
        `UPDATE mail_attachment_cache
         SET received_bytes = ?, byte_size = ?, updated_at = ?
         WHERE account_id = ? AND message_id = ? AND attachment_id = ? AND status = 'downloading'`,
      );
    }
    if (!progressOnlyStmt) {
      progressOnlyStmt = db.prepare(
        `UPDATE mail_attachment_cache
         SET received_bytes = ?, updated_at = ?
         WHERE account_id = ? AND message_id = ? AND attachment_id = ? AND status = 'downloading'`,
      );
    }
    return { progressWithTotalStmt, progressOnlyStmt };
  }

  function getAccountReadyAndReservedBytes(accountId, { includeQueuedLow = true } = {}) {
    const row = db.prepare(
      `SELECT COALESCE(SUM(byte_size), 0) AS usedBytes
       FROM mail_attachment_cache
       WHERE account_id = ? AND status = 'ready'`,
    ).get(accountId);
    const usedBytes = Math.max(0, Number(row?.usedBytes ?? 0) || 0);
    let reservedBytes = 0;
    for (const entry of inFlight.values()) {
      if (entry.accountId === accountId) {
        reservedBytes += Math.max(0, Number(entry.declaredBytes ?? 0) || 0);
      }
    }
    if (includeQueuedLow) {
      for (const task of queuedTasks.values()) {
        if (task.accountId === accountId) {
          reservedBytes += Math.max(0, Number(task.byteSize ?? 0) || 0);
        }
      }
    }
    return { usedBytes, reservedBytes };
  }

  let cachedFreeDiskBytes = null;
  let freeDiskCheckedAt = -Infinity;
  let freeDiskRefreshInFlight = null;

  async function probeFreeDiskBytes() {
    if (typeof statfsFn !== 'function') return null;
    try {
      const target = existsSync(resolvedRoot) ? resolvedRoot : dirname(resolvedRoot);
      const stats = await statfsFn(target);
      const bavail = Number(stats?.bavail);
      const bsize = Number(stats?.bsize);
      if (Number.isFinite(bavail) && Number.isFinite(bsize) && bavail >= 0 && bsize > 0) {
        return Math.floor(bavail * bsize);
      }
      return null;
    } catch {
      return null;
    }
  }

  function refreshFreeDiskBytesAsync() {
    if (disposed || freeDiskRefreshInFlight) return;
    const nowMs = clock();
    if (nowMs - freeDiskCheckedAt < FREE_DISK_CACHE_TTL_MS) return;
    freeDiskCheckedAt = nowMs;
    freeDiskRefreshInFlight = probeFreeDiskBytes()
      .then((bytes) => {
        cachedFreeDiskBytes = bytes;
        if (bytes !== null && minFreeDiskBytes > 0 && bytes < minFreeDiskBytes) {
          emitEvent({ type: 'attachment.store.disk_low', freeDiskBytes: bytes, minFreeDiskBytes });
        }
      })
      .finally(() => {
        freeDiskRefreshInFlight = null;
      });
  }

  function isDiskLowNow() {
    return cachedFreeDiskBytes !== null && minFreeDiskBytes > 0 && cachedFreeDiskBytes < minFreeDiskBytes;
  }

  refreshFreeDiskBytesAsync();

  function accountDirFor(accountId) {
    if (typeof accountId !== 'string' || !SAFE_ACCOUNT_ID_RE.test(accountId)) {
      throw new MailError('INVALID_INPUT', { details: { field: 'accountId' } });
    }
    const dir = resolve(resolvedRoot, accountId);
    const rel = relative(resolvedRoot, dir);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new MailError('INVALID_INPUT', { details: { field: 'accountId' } });
    }
    return dir;
  }

  function resolveAnchoredPath(accountId, relPath, { allowTemp = false } = {}) {
    if (
      typeof relPath !== 'string'
      || relPath === ''
      || relPath.length > 512
      || CONTROL_CHAR_RE.test(relPath)
      || relPath.includes('\\')
      || relPath.startsWith('/')
    ) {
      throw new MailError('INVALID_INPUT', { details: { field: 'relPath' } });
    }
    const parts = relPath.split('/');
    if (parts.some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new MailError('INVALID_INPUT', { details: { field: 'relPath' } });
    }
    if (allowTemp) {
      if (parts[0] !== '.tmp' || !parts[parts.length - 1].endsWith('.part')) {
        throw new MailError('INVALID_INPUT', { details: { field: 'relPath' } });
      }
    } else if (parts[0] !== 'files' || parts.length < 2) {
      throw new MailError('INVALID_INPUT', { details: { field: 'relPath' } });
    }
    const accountDir = accountDirFor(accountId);
    const absPath = resolve(accountDir, relPath);
    const rel = relative(accountDir, absPath);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new MailError('INVALID_INPUT', { details: { field: 'relPath' } });
    }
    return { accountDir, absPath };
  }

  function finalRelPathFor(messageId, attachmentId, fileName) {
    const msgHash = sha256Hex(messageId).slice(0, 16);
    const attHash = sha256Hex(attachmentId).slice(0, 12);
    const safeName = sanitizeCacheFileName(fileName);
    return `files/${msgHash.slice(0, 2)}/${msgHash}_${attHash}_${safeName}`;
  }

  function getAutoDownloadMaxBytes(accountId) {
    try {
      const settings = getSettings(db, accountId);
      if (Number.isFinite(settings?.autoDownloadMaxBytes) && settings.autoDownloadMaxBytes >= 0) {
        return Math.min(MAX_SINGLE_ATTACHMENT_CACHE_BYTES, Math.trunc(settings.autoDownloadMaxBytes));
      }
    } catch {
      // Fallback to default threshold if settings lookup fails.
    }
    return DEFAULT_AUTO_DOWNLOAD_MAX_BYTES;
  }

  function supportsNativeFileActions() {
    const transport = getTransport?.();
    return Boolean(
      transport?.capabilities?.supportsNativeFileActions === true
      && typeof transport?.performFileAction === 'function',
    );
  }

  function readCacheRow(accountId, messageId, attachmentId) {
    return db.prepare(
      `SELECT account_id, message_id, attachment_id, kind, file_name, declared_mime, declared_size,
              status, rel_path, sha256, sniffed_mime, byte_size, received_bytes, error_code,
              last_access_at, created_at, updated_at
       FROM mail_attachment_cache
       WHERE account_id = ? AND message_id = ? AND attachment_id = ?`,
    ).get(accountId, messageId, attachmentId) ?? null;
  }

  function upsertAttachmentMetaRow({ accountId, messageId, meta, nowIso }) {
    const declaredSize = Math.max(0, Math.trunc(Number(meta.byteSize ?? 0) || 0));
    const kind = meta.kind === 'inline' || meta.kind === 'trs' ? meta.kind : 'attachment';
    const fileName = String(meta.fileName || '未命名附件').slice(0, 256);
    const declaredMime = String(meta.mimeType || 'application/octet-stream').slice(0, 128);
    db.prepare(
      `INSERT INTO mail_attachment_cache (
         account_id, message_id, attachment_id, kind, file_name, declared_mime, declared_size,
         status, received_bytes, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 0, ?, ?)
       ON CONFLICT(account_id, message_id, attachment_id) DO UPDATE SET
         kind = excluded.kind,
         file_name = excluded.file_name,
         declared_mime = excluded.declared_mime,
         declared_size = excluded.declared_size,
         updated_at = excluded.updated_at`,
    ).run(accountId, messageId, meta.id, kind, fileName, declaredMime, declaredSize, nowIso, nowIso);
    return readCacheRow(accountId, messageId, meta.id);
  }

  function formatCacheState(row, { accountId, kind, fileName, declaredSize }) {
    const autoMax = getAutoDownloadMaxBytes(accountId);
    const effectiveKind = row?.kind ?? kind ?? 'attachment';
    const effectiveSize = Math.max(0, Number(row?.declared_size ?? declaredSize ?? 0) || 0);
    const manualRequired = effectiveKind === 'trs' || effectiveSize > autoMax;
    let status = row?.status ?? 'pending';
    let relPath = row?.rel_path ?? null;
    if (status === 'ready') {
      if (!relPath) {
        status = 'pending';
      } else {
        try {
          const { absPath } = resolveAnchoredPath(accountId, relPath);
          if (!isRegularFilePresent(absPath)) {
            status = 'pending';
            relPath = null;
          }
        } catch {
          status = 'pending';
          relPath = null;
        }
      }
    }
    return {
      status,
      receivedBytes: Math.max(0, Number(row?.received_bytes ?? 0) || 0),
      totalBytes: row?.byte_size !== null && row?.byte_size !== undefined
        ? Number(row.byte_size)
        : (effectiveSize > 0 ? effectiveSize : null),
      byteSize: row?.byte_size !== null && row?.byte_size !== undefined ? Number(row.byte_size) : null,
      sniffedMime: row?.sniffed_mime ?? null,
      errorCode: row?.error_code ?? null,
      manualRequired: status === 'ready' ? false : manualRequired,
      dangerousOpen: isDangerousAttachmentFileName(row?.file_name ?? fileName ?? ''),
      nativeActionsAvailable: supportsNativeFileActions(),
    };
  }

  function assertCleanMessageAndMeta(accountId, messageId, attachmentId) {
    const msgRow = db.prepare(
      'SELECT message_id, server_mid, spam_state, attachments_json FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    if (!msgRow) throw new MailError('NOT_FOUND');
    if (msgRow.spam_state !== 'clean') {
      purgeMessageFiles(accountId, messageId);
      throw new MailError('INVALID_INPUT', { details: { reason: 'spam-blocked' } });
    }
    const list = safeParseJsonArray(msgRow.attachments_json);
    const meta = list.find((item) => item && typeof item === 'object' && item.id === attachmentId);
    if (!meta) throw new MailError('NOT_FOUND');
    return {
      msgRow,
      meta: {
        id: String(meta.id),
        fileName: String(meta.fileName || '未命名附件').slice(0, 256),
        mimeType: String(meta.mimeType || 'application/octet-stream').slice(0, 128),
        byteSize: Math.max(0, Number(meta.byteSize ?? 0) || 0),
        kind: meta.kind === 'inline' || meta.kind === 'trs' ? meta.kind : (meta.isInline ? 'inline' : 'attachment'),
        isInline: meta.kind === 'inline' || meta.isInline === true,
      },
    };
  }

  function acquireLease(key) {
    activeReadLeases.set(key, (activeReadLeases.get(key) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (activeReadLeases.get(key) ?? 1) - 1;
      if (next <= 0) activeReadLeases.delete(key);
      else activeReadLeases.set(key, next);
    };
  }

  function getProtectedDraftRefs(accountId) {
    const rows = db.prepare(
      `SELECT DISTINCT da.source_message_id AS messageId, da.source_attachment_id AS attachmentId
       FROM mail_draft_attachment da
       JOIN mail_draft d ON d.account_id = da.account_id AND d.draft_id = da.draft_id
       WHERE da.account_id = ?
         AND da.source_kind = 'forward_source'
         AND da.source_message_id IS NOT NULL
         AND da.source_attachment_id IS NOT NULL
         AND (
           d.state = 'active'
           OR EXISTS (
             SELECT 1 FROM mail_send_job j
             WHERE j.account_id = da.account_id
               AND j.draft_id = da.draft_id
               AND j.state IN ('pending_undo', 'ready', 'sending', 'sent_unknown')
           )
         )`,
    ).all(accountId);
    return new Set(rows.map((r) => `${r.messageId}\0${r.attachmentId}`));
  }

  function enforceAccountQuota(accountId, protectKey = null) {
    if (!Number.isFinite(quotaBytes) || quotaBytes <= 0) return;
    const rows = db.prepare(
      `SELECT c.message_id, c.attachment_id, c.rel_path, c.byte_size, c.last_access_at, c.updated_at,
              (m.remote_deleted_at IS NOT NULL) AS is_remote_deleted
       FROM mail_attachment_cache c
       JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.message_id
       WHERE c.account_id = ? AND c.status = 'ready'
       ORDER BY COALESCE(c.last_access_at, c.updated_at) ASC, c.updated_at ASC`,
    ).all(accountId);
    let total = rows.reduce((sum, r) => sum + Math.max(0, Number(r.byte_size ?? 0) || 0), 0);
    if (total <= quotaBytes) return;

    const draftProtected = getProtectedDraftRefs(accountId);
    const nowIso = toIsoUtc(clock());
    for (const row of rows) {
      if (total <= quotaBytes) break;
      const key = makeTaskKey(accountId, row.message_id, row.attachment_id);
      if (key === protectKey) continue;
      if (row.is_remote_deleted === 1) continue;
      if ((activeReadLeases.get(key) ?? 0) > 0) continue;
      if (draftProtected.has(`${row.message_id}\0${row.attachment_id}`)) continue;
      let removed = true;
      if (row.rel_path) {
        let absPath = null;
        try {
          absPath = resolveAnchoredPath(accountId, row.rel_path).absPath;
        } catch {
          absPath = null;
        }
        if (absPath) {
          try {
            removeFile(absPath);
          } catch (err) {
            if (isProgrammingError(err)) throw err;
            emitEvent({
              type: 'attachment.store.evict_rm_failed',
              errorCode: typeof err?.code === 'string' ? err.code : 'UNKNOWN',
            });
          }
          // Windows locked-file guard: if file still exists on disk, keep DB row tracking it.
          if (fileExists(absPath)) {
            removed = false;
          }
        }
      }
      if (!removed) continue;
      db.prepare(
        `UPDATE mail_attachment_cache
         SET status = 'pending', rel_path = NULL, sha256 = NULL, sniffed_mime = NULL,
             byte_size = NULL, received_bytes = 0, error_code = NULL, updated_at = ?
         WHERE account_id = ? AND message_id = ? AND attachment_id = ?`,
      ).run(nowIso, accountId, row.message_id, row.attachment_id);
      total -= Math.max(0, Number(row.byte_size ?? 0) || 0);
    }
  }

  function removeFromQueue(queue, key) {
    const idx = queue.indexOf(key);
    if (idx >= 0) queue.splice(idx, 1);
  }

  function settleWaiters(waiters, err, value) {
    for (const w of waiters) {
      if (err) w.reject(err);
      else w.resolve(value);
    }
  }

  async function runTask(task) {
    const key = task.key;
    const controller = new AbortController();
    const relTempPath = `.tmp/${randomUUID()}.part`;
    let tempAbsPath = null;
    try {
      tempAbsPath = resolveAnchoredPath(task.accountId, relTempPath, { allowTemp: true }).absPath;
    } catch (err) {
      settleWaiters(task.waiters, err);
      return;
    }
    const ownedTempAbsPath = tempAbsPath;
    inFlightTempPaths.add(ownedTempAbsPath);

    const entry = {
      controller,
      promise: null,
      waiters: task.waiters,
      accountId: task.accountId,
      messageId: task.messageId,
      attachmentId: task.attachmentId,
      declaredBytes: Math.max(0, Number(task.byteSize ?? 0) || 0),
      relTempPath,
    };

    const exec = (async () => {
      let lastPersistAt = 0;
      let renamedFinalAbsPath = null;
      const nowIsoStart = toIsoUtc(clock());
      const seqAtStart = typeof getConnectionSeq === 'function' ? getConnectionSeq() : null;
      try {
        if (disposed || controller.signal.aborted) {
          throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
        }
        if (!isIamAdmitted(task.accountId)) {
          throw Object.assign(new Error('iam inactive'), { code: 'IAM_INACTIVE' });
        }
        if (!isDownloadConnected(task.accountId)) {
          throw Object.assign(new Error('mail not connected'), { code: 'HTTP_ABORTED', name: 'AbortError' });
        }
        const msgCheck = db.prepare(
          'SELECT server_mid, spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
        ).get(task.accountId, task.messageId);
        if (!msgCheck || msgCheck.spam_state !== 'clean') {
          purgeMessageFiles(task.accountId, task.messageId);
          throw new MailError('INVALID_INPUT', { details: { reason: 'spam-blocked' } });
        }
        const transport = getTransport?.();
        if (!transport?.capabilities?.available || !transport?.capabilities?.supportsAttachmentDownload) {
          throw new MailError('TRANSPORT_UNAVAILABLE');
        }
        const accountDir = accountDirFor(task.accountId);
        await mkdir(join(accountDir, '.tmp'), { recursive: true });

        db.prepare(
          `UPDATE mail_attachment_cache
           SET status = 'downloading', received_bytes = 0, error_code = NULL, updated_at = ?
           WHERE account_id = ? AND message_id = ? AND attachment_id = ?`,
        ).run(nowIsoStart, task.accountId, task.messageId, task.attachmentId);

        const onProgress = (progress) => {
          if (disposed || controller.signal.aborted) return;
          const nowMs = clock();
          if (nowMs - lastPersistAt < PROGRESS_PERSIST_INTERVAL_MS) return;
          lastPersistAt = nowMs;
          const received = Math.max(0, Math.trunc(Number(progress?.receivedBytes ?? 0) || 0));
          const total = Number.isFinite(progress?.totalBytes) && progress.totalBytes >= 0
            ? Math.trunc(progress.totalBytes)
            : null;
          try {
            const stmts = getProgressStatements();
            if (total !== null) {
              stmts.progressWithTotalStmt.run(received, total, toIsoUtc(nowMs), task.accountId, task.messageId, task.attachmentId);
            } else {
              stmts.progressOnlyStmt.run(received, toIsoUtc(nowMs), task.accountId, task.messageId, task.attachmentId);
            }
          } catch {
            // Best-effort progress write while downloading; final DB update is authoritative.
          }
        };

        if (typeof transport.downloadAttachmentToFile !== 'function') {
          throw new MailError('TRANSPORT_UNAVAILABLE');
        }
        const result = await transport.downloadAttachmentToFile({
          accountId: task.accountId,
          serverMid: msgCheck.server_mid,
          attachmentId: task.attachmentId,
          destAccountDir: accountDir,
          relTempPath,
          maxBytes: task.maxBytes,
          priority: task.priority,
          signal: controller.signal,
          onProgress,
        });

        if (disposed || controller.signal.aborted) {
          throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
        }
        if (!isIamAdmitted(task.accountId)) {
          throw Object.assign(new Error('iam inactive'), { code: 'IAM_INACTIVE' });
        }
        if (!isDownloadConnected(task.accountId)) {
          throw Object.assign(new Error('mail not connected'), { code: 'HTTP_ABORTED', name: 'AbortError' });
        }
        const postCheck = db.prepare(
          'SELECT spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
        ).get(task.accountId, task.messageId);
        if (!postCheck || postCheck.spam_state !== 'clean') {
          purgeMessageFiles(task.accountId, task.messageId);
          throw new MailError('INVALID_INPUT', { details: { reason: 'spam-blocked' } });
        }

        const finalRelPath = finalRelPathFor(task.messageId, task.attachmentId, task.fileName);
        const { absPath: finalAbsPath } = resolveAnchoredPath(task.accountId, finalRelPath);
        await mkdir(dirname(finalAbsPath), { recursive: true });
        await rename(tempAbsPath, finalAbsPath);
        tempAbsPath = null;
        renamedFinalAbsPath = finalAbsPath;

        await writeMotw(finalAbsPath);

        const headBuffer = Buffer.isBuffer(result?.headBuffer)
          ? result.headBuffer
          : Buffer.from(result?.headBuffer ?? []);
        const sniffedMime = resolveSafeSniffedMime({
          fileName: task.fileName,
          declaredMime: task.mimeType,
          contentType: result?.contentType,
          headBuffer,
        });
        const byteSize = Math.max(0, Math.trunc(Number(result?.byteSize ?? 0) || 0));
        const sha256 = typeof result?.sha256 === 'string' && result.sha256.startsWith('sha256:')
          ? result.sha256
          : `sha256:${createHash('sha256').update(headBuffer).digest('hex')}`;
        const doneIso = toIsoUtc(clock());

        withImmediateTransaction(db, () => {
          if (disposed || controller.signal.aborted) {
            throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
          }
          if (!isIamAdmitted(task.accountId)) {
            throw Object.assign(new Error('iam inactive'), { code: 'IAM_INACTIVE' });
          }
          if (!isDownloadConnected(task.accountId)) {
            throw Object.assign(new Error('mail not connected'), { code: 'HTTP_ABORTED', name: 'AbortError' });
          }
          const commitSpamCheck = db.prepare(
            'SELECT spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
          ).get(task.accountId, task.messageId);
          if (!commitSpamCheck || commitSpamCheck.spam_state !== 'clean') {
            throw new MailError('INVALID_INPUT', { details: { reason: 'spam-blocked' } });
          }
          const upd = db.prepare(
            `UPDATE mail_attachment_cache
             SET status = 'ready', rel_path = ?, sha256 = ?, sniffed_mime = ?,
                 byte_size = ?, received_bytes = ?, error_code = NULL,
                 last_access_at = ?, updated_at = ?
             WHERE account_id = ? AND message_id = ? AND attachment_id = ? AND status = 'downloading'`,
          ).run(
            finalRelPath,
            sha256,
            sniffedMime,
            byteSize,
            byteSize,
            doneIso,
            doneIso,
            task.accountId,
            task.messageId,
            task.attachmentId,
          );
          if (Number(upd.changes ?? 0) !== 1) {
            throw Object.assign(new Error('aborted'), { code: 'HTTP_ABORTED', name: 'AbortError' });
          }
        });
        renamedFinalAbsPath = null;
        freeDiskCheckedAt = -Infinity;
        refreshFreeDiskBytesAsync();
        enforceAccountQuota(task.accountId, key);

        const updatedRow = readCacheRow(task.accountId, task.messageId, task.attachmentId);
        const outcome = {
          ready: true,
          cache: formatCacheState(updatedRow, {
            accountId: task.accountId,
            kind: task.kind,
            fileName: task.fileName,
            declaredSize: task.byteSize,
          }),
          relPath: finalRelPath,
          absPath: finalAbsPath,
          byteSize,
          sha256,
          sniffedMime,
        };
        settleWaiters(entry.waiters, null, outcome);
        return outcome;
      } catch (err) {
        if (tempAbsPath) {
          await rm(tempAbsPath, { force: true }).catch(() => {});
        }
        if (renamedFinalAbsPath) {
          await rm(renamedFinalAbsPath, { force: true }).catch(() => {});
        }
        if (isProgrammingError(err)) {
          if (!disposed) {
            try {
              const resetIso = toIsoUtc(clock());
              db.prepare(
                `UPDATE mail_attachment_cache
                 SET status = 'pending', received_bytes = 0, error_code = NULL, updated_at = ?
                 WHERE account_id = ? AND message_id = ? AND attachment_id = ? AND status = 'downloading'`,
              ).run(resetIso, task.accountId, task.messageId, task.attachmentId);
            } catch {
              // DB may be closing during teardown.
            }
          }
          emitEvent({
            type: 'attachment.store.error',
            phase: 'download',
            classification: 'programming_error',
            errorName: err.name,
          });
          if (entry.waiters.length > 0) {
            settleWaiters(entry.waiters, err);
            return null;
          }
          if (typeof onEvent !== 'function') throw err;
          return null;
        }
        const errCode = mapDownloadErrorCode(err);
        if (!disposed) {
          try {
            const exists = db.prepare(
              'SELECT 1 FROM mail_attachment_cache WHERE account_id = ? AND message_id = ? AND attachment_id = ?',
            ).get(task.accountId, task.messageId, task.attachmentId);
            if (exists) {
              const failIso = toIsoUtc(clock());
              if (errCode === 'ABORTED' || errCode === 'IAM_DENIED' || errCode === 'SESSION_EXPIRED' || errCode === 'AUTH_ACCOUNT_MISMATCH') {
                db.prepare(
                  `UPDATE mail_attachment_cache
                   SET status = 'pending', received_bytes = 0, error_code = NULL, updated_at = ?
                   WHERE account_id = ? AND message_id = ? AND attachment_id = ? AND status != 'ready'`,
                ).run(failIso, task.accountId, task.messageId, task.attachmentId);
              } else {
                db.prepare(
                  `UPDATE mail_attachment_cache
                   SET status = 'failed', received_bytes = 0, error_code = ?, updated_at = ?
                   WHERE account_id = ? AND message_id = ? AND attachment_id = ? AND status != 'ready'`,
                ).run(errCode, failIso, task.accountId, task.messageId, task.attachmentId);
              }
            }
          } catch {
            // DB may be closing during teardown.
          }
        }
        if (errCode === 'SESSION_EXPIRED') {
          abortAccountTasks(task.accountId);
          onSessionExpired?.(Number.isInteger(seqAtStart) ? { expectedConnectionSeq: seqAtStart } : undefined);
        } else if (errCode === 'AUTH_ACCOUNT_MISMATCH') {
          abortAccountTasks(task.accountId);
          onAccountMismatch?.();
        }
        if (errCode === 'IAM_DENIED') {
          emitEvent({ type: 'attachment.store.aborted', reason: 'iam-inactive' });
          settleWaiters(entry.waiters, new MailError('IAM_DENIED', { status: 401 }));
          return null;
        }
        if (errCode !== 'ABORTED') {
          emitEvent({
            type: 'attachment.store.failed',
            errorCode: errCode,
            rawCode: typeof err?.code === 'string' ? err.code : 'UNKNOWN',
          });
        }
        const wrapped = err instanceof MailError
          ? err
          : (errCode === 'ABORTED'
            ? new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'aborted' } })
            : new MailError(
              errCode === 'INVALID_INPUT'
                ? 'INVALID_INPUT'
                : (errCode === 'NOT_FOUND'
                  ? 'NOT_FOUND'
                  : (errCode === 'SESSION_EXPIRED' ? 'SESSION_EXPIRED' : 'TRANSPORT_UNAVAILABLE')),
              errCode === 'INVALID_INPUT'
                ? { details: { reason: 'size-limit' } }
                : (errCode === 'NOT_FOUND' && err?.remoteNotFound
                  ? { details: { reason: 'remote-not-found' } }
                  : undefined),
            ));
        if (errCode === 'AUTH_ACCOUNT_MISMATCH') {
          wrapped.code = 'AUTH_ACCOUNT_MISMATCH';
        }
        settleWaiters(entry.waiters, wrapped);
        return null;
      } finally {
        inFlightTempPaths.delete(ownedTempAbsPath);
        inFlight.delete(key);
        activeCount = Math.max(0, activeCount - 1);
        pump();
      }
    })();

    entry.promise = exec;
    inFlight.set(key, entry);
  }

  function pump() {
    if (disposed) return;
    while (activeCount < maxConcurrency) {
      const nextKey = highQueue.shift() ?? lowQueue.shift();
      if (!nextKey) break;
      const task = queuedTasks.get(nextKey);
      queuedTasks.delete(nextKey);
      if (!task) continue;
      if (inFlight.has(nextKey)) continue;
      if (!isIamAdmitted(task.accountId)) {
        try {
          db.prepare(
            `UPDATE mail_attachment_cache
             SET status = 'pending', received_bytes = 0, error_code = NULL, updated_at = ?
             WHERE account_id = ? AND message_id = ? AND attachment_id = ? AND status = 'downloading'`,
          ).run(toIsoUtc(clock()), task.accountId, task.messageId, task.attachmentId);
        } catch {
          // Ignore DB errors during shutdown.
        }
        emitEvent({ type: 'attachment.store.aborted', reason: 'iam-inactive' });
        settleWaiters(task.waiters, new MailError('IAM_DENIED', { status: 401 }));
        continue;
      }
      if (!isDownloadConnected(task.accountId)) {
        try {
          db.prepare(
            `UPDATE mail_attachment_cache
             SET status = 'pending', received_bytes = 0, error_code = NULL, updated_at = ?
             WHERE account_id = ? AND message_id = ? AND attachment_id = ? AND status = 'downloading'`,
          ).run(toIsoUtc(clock()), task.accountId, task.messageId, task.attachmentId);
        } catch {
          // Ignore DB errors during shutdown.
        }
        emitEvent({ type: 'attachment.store.aborted', reason: 'mail-not-connected' });
        settleWaiters(task.waiters, new MailError('MAIL_NOT_BOUND', { details: { reason: 'session-expired' } }));
        continue;
      }
      if (task.priority === 'low') {
        refreshFreeDiskBytesAsync();
        if (isDiskLowNow()) {
          emitEvent({ type: 'attachment.store.disk_low', freeDiskBytes: cachedFreeDiskBytes, minFreeDiskBytes });
          continue;
        }
        const { usedBytes, reservedBytes } = getAccountReadyAndReservedBytes(task.accountId, { includeQueuedLow: false });
        if (!hasLowPriorityQuotaHeadroom({ usedBytes, reservedBytes, incomingBytes: task.byteSize, quotaBytes })) {
          continue;
        }
      }
      activeCount += 1;
      void runTask(task);
    }
  }

  function enqueueTask({ accountId, messageId, meta, priority = 'low', maxBytes, waiter = null }) {
    const key = makeTaskKey(accountId, messageId, meta.id);
    const active = inFlight.get(key);
    if (active) {
      if (waiter) active.waiters.push(waiter);
      return { state: 'downloading', key };
    }
    const existing = queuedTasks.get(key);
    if (existing) {
      if (priority === 'high' && existing.priority !== 'high') {
        removeFromQueue(lowQueue, key);
        existing.priority = 'high';
        existing.maxBytes = Math.max(existing.maxBytes, maxBytes);
        highQueue.unshift(key);
      } else {
        existing.maxBytes = Math.max(existing.maxBytes, maxBytes);
      }
      if (waiter) existing.waiters.push(waiter);
      pump();
      return { state: 'queued', key };
    }
    if (priority === 'low' && lowQueue.length >= maxLowQueueSize) {
      emitEvent({ type: 'attachment.store.low_queue_full', maxLowQueueSize });
      return { state: 'skipped', key };
    }
    const task = {
      key,
      accountId,
      messageId,
      attachmentId: meta.id,
      kind: meta.kind,
      fileName: meta.fileName,
      mimeType: meta.mimeType,
      byteSize: meta.byteSize,
      priority,
      maxBytes,
      waiters: waiter ? [waiter] : [],
    };
    queuedTasks.set(key, task);
    if (priority === 'high') highQueue.push(key);
    else lowQueue.push(key);
    pump();
    return { state: 'queued', key };
  }

  function recoverOnStartup() {
    try {
      const nowIso = toIsoUtc(clock());
      db.prepare(
        `UPDATE mail_attachment_cache
         SET status = 'pending', received_bytes = 0, error_code = NULL, updated_at = ?
         WHERE status = 'downloading'
            OR (status = 'failed' AND (error_code IS NULL OR error_code = 'TRANSPORT_UNAVAILABLE'))`,
      ).run(nowIso);
    } catch {
      // Ignore if schema not yet ready.
    }
    // Async non-blocking stale temp cleanup (P12), strictly skipping active in-flight temp files.
    const timer = setImmediate(() => {
      if (disposed || !existsSync(resolvedRoot)) return;
      void (async () => {
        const accounts = await readdir(resolvedRoot, { withFileTypes: true }).catch(() => []);
        for (const dirent of accounts) {
          if (disposed || !dirent.isDirectory()) continue;
          const tmpDir = join(resolvedRoot, dirent.name, '.tmp');
          const entries = await readdir(tmpDir, { withFileTypes: true }).catch(() => []);
          for (const file of entries) {
            const candidate = resolve(tmpDir, file.name);
            if (inFlightTempPaths.has(candidate)) continue;
            await rm(candidate, { recursive: true, force: true }).catch(() => {});
          }
        }
      })().catch((err) => {
        if (isProgrammingError(err)) throw err;
        emitEvent({
          type: 'attachment.store.error',
          phase: 'recover',
          classification: 'operational',
          errorCode: typeof err?.code === 'string' ? err.code : 'UNKNOWN',
        });
      });
    });
    timer.unref?.();
  }

  function registerMessageAttachments({ accountId, messageId, spamState, attachments }) {
    if (disposed) return;
    if (spamState !== 'clean') {
      purgeMessageFiles(accountId, messageId);
      return;
    }
    if (!Array.isArray(attachments) || attachments.length === 0) return;
    const msgRow = db.prepare(
      'SELECT remote_deleted_at FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, messageId);
    const isMessageDeleted = Boolean(msgRow && typeof msgRow.remote_deleted_at === 'string' && msgRow.remote_deleted_at !== '');
    const autoMax = getAutoDownloadMaxBytes(accountId);
    const nowIso = toIsoUtc(clock());
    for (const rawMeta of attachments) {
      if (!rawMeta || typeof rawMeta !== 'object' || typeof rawMeta.id !== 'string' || !rawMeta.id) continue;
      const meta = {
        id: String(rawMeta.id),
        fileName: String(rawMeta.fileName || '未命名附件').slice(0, 256),
        mimeType: String(rawMeta.mimeType || 'application/octet-stream').slice(0, 128),
        byteSize: Math.max(0, Number(rawMeta.byteSize ?? 0) || 0),
        kind: rawMeta.kind === 'inline' || rawMeta.kind === 'trs' ? rawMeta.kind : (rawMeta.isInline ? 'inline' : 'attachment'),
        isInline: rawMeta.kind === 'inline' || rawMeta.isInline === true,
      };
      const row = upsertAttachmentMetaRow({ accountId, messageId, meta, nowIso });
      let isReadyOnDisk = false;
      if (row?.status === 'ready' && row.rel_path) {
        try {
          isReadyOnDisk = isRegularFilePresent(resolveAnchoredPath(accountId, row.rel_path).absPath);
        } catch {
          isReadyOnDisk = false;
        }
        if (!isReadyOnDisk) {
          db.prepare(
            `UPDATE mail_attachment_cache
             SET status = 'pending', rel_path = NULL, byte_size = NULL, received_bytes = 0, updated_at = ?
             WHERE account_id = ? AND message_id = ? AND attachment_id = ?`,
          ).run(nowIso, accountId, messageId, meta.id);
        }
      }
      if (isReadyOnDisk || isMessageDeleted) continue;
      const effectiveStatus = row?.status === 'ready' ? 'pending' : (row?.status ?? 'pending');
      const transport = getTransport?.();
      if (
        meta.kind !== 'trs'
        && autoMax > 0
        && meta.byteSize <= autoMax
        && effectiveStatus === 'pending'
        && transport?.capabilities?.available
        && transport?.capabilities?.supportsAttachmentDownload
        && isDownloadConnected(accountId)
      ) {
        refreshFreeDiskBytesAsync();
        if (!isDiskLowNow() && lowQueue.length < maxLowQueueSize) {
          const { usedBytes, reservedBytes } = getAccountReadyAndReservedBytes(accountId, { includeQueuedLow: true });
          if (hasLowPriorityQuotaHeadroom({ usedBytes, reservedBytes, incomingBytes: meta.byteSize, quotaBytes })) {
            enqueueTask({
              accountId,
              messageId,
              meta,
              priority: 'low',
              maxBytes: autoMax,
            });
          }
        }
      }
    }
  }

  function scheduleRegisterMessageAttachments(input) {
    queueMicrotask(() => {
      try {
        registerMessageAttachments(input);
      } catch (err) {
        if (isProgrammingError(err)) {
          emitEvent({
            type: 'attachment.store.error',
            phase: 'register',
            classification: 'programming_error',
            errorName: err.name,
          });
          throw err;
        }
        // Silent prefetch registration must never break sync or message reads.
        emitEvent({
          type: 'attachment.store.error',
          phase: 'register',
          classification: 'operational',
          errorCode: typeof err?.code === 'string' ? err.code : 'UNKNOWN',
        });
      }
    });
  }

  function getMessageAttachmentsWithCache({ accountId, messageId, attachments }) {
    const list = Array.isArray(attachments) ? attachments : [];
    return list.map((att) => {
      const row = readCacheRow(accountId, messageId, att.id);
      return {
        ...att,
        cache: formatCacheState(row, {
          accountId,
          kind: att.kind,
          fileName: att.fileName,
          declaredSize: att.byteSize,
        }),
      };
    });
  }

  async function prepareAttachment({
    accountId,
    messageId,
    attachmentId,
    priority = 'high',
    wait = true,
    localOnly = false,
    maxBytes = MAX_SINGLE_ATTACHMENT_CACHE_BYTES,
  }) {
    if (!isIamAdmitted(accountId)) {
      throw new MailError('IAM_DENIED', { status: 401 });
    }
    const { meta } = assertCleanMessageAndMeta(accountId, messageId, attachmentId);
    if (localOnly) {
      const cachedRow = readCacheRow(accountId, messageId, attachmentId);
      if (cachedRow?.status === 'ready' && cachedRow.rel_path) {
        let absPath = null;
        try {
          const resolved = resolveAnchoredPath(accountId, cachedRow.rel_path);
          if (isRegularFilePresent(resolved.absPath)) absPath = resolved.absPath;
        } catch {
          absPath = null;
        }
        if (absPath) {
          return {
            ready: true,
            cache: formatCacheState(cachedRow, { accountId, kind: meta.kind, fileName: meta.fileName, declaredSize: meta.byteSize }),
            relPath: cachedRow.rel_path,
            absPath,
            byteSize: Number(cachedRow.byte_size ?? 0),
            sha256: cachedRow.sha256,
            sniffedMime: cachedRow.sniffed_mime || inferAttachmentMime(meta.fileName, meta.mimeType),
            fileName: meta.fileName,
          };
        }
      }
      throw new MailError('TRANSPORT_UNAVAILABLE', {
        details: { reason: 'offline-attachment-not-cached' },
      });
    }
    const nowIso = toIsoUtc(clock());
    let row = upsertAttachmentMetaRow({ accountId, messageId, meta, nowIso });
    if (row?.status === 'ready' && row.rel_path) {
      let absPath = null;
      try {
        const resolved = resolveAnchoredPath(accountId, row.rel_path);
        if (isRegularFilePresent(resolved.absPath)) absPath = resolved.absPath;
      } catch {
        absPath = null;
      }
      if (absPath) {
        db.prepare(
          'UPDATE mail_attachment_cache SET last_access_at = ?, updated_at = ? WHERE account_id = ? AND message_id = ? AND attachment_id = ?',
        ).run(nowIso, nowIso, accountId, messageId, attachmentId);
        row = readCacheRow(accountId, messageId, attachmentId);
        return {
          ready: true,
          cache: formatCacheState(row, { accountId, kind: meta.kind, fileName: meta.fileName, declaredSize: meta.byteSize }),
          relPath: row.rel_path,
          absPath,
          byteSize: Number(row.byte_size ?? 0),
          sha256: row.sha256,
          sniffedMime: row.sniffed_mime || inferAttachmentMime(meta.fileName, meta.mimeType),
          fileName: meta.fileName,
        };
      }
      db.prepare(
        `UPDATE mail_attachment_cache
         SET status = 'pending', rel_path = NULL, byte_size = NULL, received_bytes = 0, updated_at = ?
         WHERE account_id = ? AND message_id = ? AND attachment_id = ?`,
      ).run(nowIso, accountId, messageId, attachmentId);
      row = readCacheRow(accountId, messageId, attachmentId);
    }

    if (localOnly) {
      throw new MailError('TRANSPORT_UNAVAILABLE', {
        details: { reason: 'offline-attachment-not-cached' },
      });
    }

    if (!wait) {
      const taskKey = makeTaskKey(accountId, messageId, meta.id);
      if (!inFlight.has(taskKey) && isDownloadConnected(accountId)) {
        db.prepare(
          `UPDATE mail_attachment_cache
           SET status = 'downloading', received_bytes = 0, error_code = NULL, updated_at = ?
           WHERE account_id = ? AND message_id = ? AND attachment_id = ? AND status IN ('pending', 'failed')`,
        ).run(nowIso, accountId, messageId, attachmentId);
      }
      enqueueTask({ accountId, messageId, meta, priority, maxBytes });
      const latest = readCacheRow(accountId, messageId, attachmentId);
      return {
        ready: false,
        cache: formatCacheState(latest, { accountId, kind: meta.kind, fileName: meta.fileName, declaredSize: meta.byteSize }),
        fileName: meta.fileName,
      };
    }

    const result = await new Promise((resolvePromise, rejectPromise) => {
      enqueueTask({
        accountId,
        messageId,
        meta,
        priority,
        maxBytes,
        waiter: { resolve: resolvePromise, reject: rejectPromise },
      });
    });
    return { ...result, fileName: meta.fileName };
  }

  function cancelDownload({ accountId, messageId, attachmentId }) {
    const key = makeTaskKey(accountId, messageId, attachmentId);
    const queued = queuedTasks.get(key);
    if (queued) {
      queuedTasks.delete(key);
      removeFromQueue(highQueue, key);
      removeFromQueue(lowQueue, key);
      settleWaiters(queued.waiters, new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'aborted' } }));
    }
    const active = inFlight.get(key);
    if (active) {
      active.controller.abort();
    }
    const nowIso = toIsoUtc(clock());
    try {
      db.prepare(
        `UPDATE mail_attachment_cache
         SET status = 'pending', received_bytes = 0, error_code = NULL, updated_at = ?
         WHERE account_id = ? AND message_id = ? AND attachment_id = ? AND status IN ('pending', 'downloading', 'failed')`,
      ).run(nowIso, accountId, messageId, attachmentId);
    } catch {
      // Ignore if row absent.
    }
    const row = readCacheRow(accountId, messageId, attachmentId);
    const { meta } = assertCleanMessageAndMeta(accountId, messageId, attachmentId);
    return {
      attachment: {
        ...meta,
        cache: formatCacheState(row, { accountId, kind: meta.kind, fileName: meta.fileName, declaredSize: meta.byteSize }),
      },
    };
  }

  async function acquireReadStream({ accountId, messageId, attachmentId, priority = 'high', localOnly = false }) {
    const prepared = await prepareAttachment({ accountId, messageId, attachmentId, priority, wait: true, localOnly });
    const key = makeTaskKey(accountId, messageId, attachmentId);
    const release = acquireLease(key);
    let stream;
    try {
      stream = createReadStream(prepared.absPath);
    } catch (err) {
      release();
      throw err;
    }
    return {
      stream,
      byteSize: prepared.byteSize,
      mimeType: prepared.sniffedMime,
      fileName: prepared.fileName,
      sha256: prepared.sha256,
      relPath: prepared.relPath,
      release,
    };
  }

  async function readAttachmentBuffer({ accountId, messageId, attachmentId, maxBytes, priority = 'high', localOnly = false }) {
    const prepared = await prepareAttachment({
      accountId,
      messageId,
      attachmentId,
      priority,
      wait: true,
      localOnly,
      maxBytes: maxBytes ?? MAX_SINGLE_ATTACHMENT_CACHE_BYTES,
    });
    if (Number.isFinite(maxBytes) && prepared.byteSize > maxBytes) {
      throw new MailError('INVALID_INPUT', { details: { field: 'file', reason: 'size-limit' } });
    }
    const key = makeTaskKey(accountId, messageId, attachmentId);
    const release = acquireLease(key);
    try {
      const buffer = await readFile(prepared.absPath);
      return {
        buffer,
        contentType: prepared.sniffedMime,
        byteSize: buffer.byteLength,
        sha256: prepared.sha256,
        fileName: prepared.fileName,
      };
    } finally {
      release();
    }
  }

  async function performNativeFileAction({ accountId, messageId, attachmentId, action, confirmDangerous = false, localOnly = false, transport: overrideTransport = null }) {
    if (!isIamAdmitted(accountId)) {
      throw new MailError('IAM_DENIED', { status: 401 });
    }
    const { meta } = assertCleanMessageAndMeta(accountId, messageId, attachmentId);
    if (action === 'open' && isDangerousAttachmentFileName(meta.fileName) && confirmDangerous !== true) {
      throw new MailError('INVALID_INPUT', {
        status: 409,
        details: { reason: 'dangerous-extension-confirm-required' },
      });
    }
    const transport = overrideTransport ?? getTransport?.();
    if (
      transport?.capabilities?.supportsNativeFileActions !== true
      || typeof transport?.performFileAction !== 'function'
    ) {
      throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'native-actions-unavailable' } });
    }
    const prepared = await prepareAttachment({ accountId, messageId, attachmentId, priority: 'high', wait: true, localOnly });
    const key = makeTaskKey(accountId, messageId, attachmentId);
    const release = acquireLease(key);
    try {
      const res = await transport.performFileAction({
        accountId,
        action,
        relPath: prepared.relPath,
        suggestedName: meta.fileName,
        confirmDangerous: confirmDangerous === true,
      });
      if (res?.ok === true) {
        return { ok: true, ...(typeof res.cancelled === 'boolean' ? { cancelled: res.cancelled } : {}) };
      }
      if (res?.code === 'FILE_CONFIRM_REQUIRED') {
        throw new MailError('INVALID_INPUT', {
          status: 409,
          details: { reason: 'dangerous-extension-confirm-required' },
        });
      }
      if (res?.code === 'FILE_NOT_FOUND') {
        throw new MailError('NOT_FOUND', { details: { reason: 'local-file-missing' } });
      }
      throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'file-action-failed' } });
    } finally {
      release();
    }
  }

  function purgeMessageFiles(accountId, messageId) {
    for (const [key, task] of queuedTasks.entries()) {
      if (task.accountId === accountId && task.messageId === messageId) {
        queuedTasks.delete(key);
        removeFromQueue(highQueue, key);
        removeFromQueue(lowQueue, key);
        settleWaiters(task.waiters, new MailError('INVALID_INPUT', { details: { reason: 'spam-blocked' } }));
      }
    }
    for (const entry of inFlight.values()) {
      if (entry.accountId === accountId && entry.messageId === messageId) {
        entry.controller.abort();
      }
    }
    try {
      const rows = db.prepare(
        'SELECT rel_path FROM mail_attachment_cache WHERE account_id = ? AND message_id = ?',
      ).all(accountId, messageId);
      for (const row of rows) {
        if (!row.rel_path) continue;
        try {
          rmSync(resolveAnchoredPath(accountId, row.rel_path).absPath, { force: true });
        } catch {
          // Ignore missing files.
        }
      }
      db.prepare('DELETE FROM mail_attachment_cache WHERE account_id = ? AND message_id = ?').run(accountId, messageId);
    } catch {
      // Ignore cleanup errors on closing DB.
    }
  }

  function abortAccountTasks(accountId) {
    for (const [key, task] of queuedTasks.entries()) {
      if (task.accountId === accountId) {
        queuedTasks.delete(key);
        removeFromQueue(highQueue, key);
        removeFromQueue(lowQueue, key);
        settleWaiters(task.waiters, new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'aborted' } }));
      }
    }
    for (const entry of inFlight.values()) {
      if (entry.accountId === accountId) {
        entry.controller.abort();
      }
    }
  }

  function abortAllTasks() {
    for (const [key, task] of queuedTasks.entries()) {
      queuedTasks.delete(key);
      removeFromQueue(highQueue, key);
      removeFromQueue(lowQueue, key);
      settleWaiters(task.waiters, new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'aborted' } }));
    }
    for (const entry of inFlight.values()) {
      entry.controller.abort();
    }
  }

  function abortOtherAccountTasks(activeAccountId) {
    for (const [key, task] of queuedTasks.entries()) {
      if (task.accountId !== activeAccountId) {
        queuedTasks.delete(key);
        removeFromQueue(highQueue, key);
        removeFromQueue(lowQueue, key);
        settleWaiters(task.waiters, new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'aborted' } }));
      }
    }
    for (const entry of inFlight.values()) {
      if (entry.accountId !== activeAccountId) {
        entry.controller.abort();
      }
    }
  }

  function getAccountCacheStats(accountId) {
    const agg = db.prepare(
      `SELECT
         SUM(CASE WHEN status = 'ready' THEN 1 ELSE 0 END) AS readyCount,
         SUM(CASE WHEN status = 'downloading' THEN 1 ELSE 0 END) AS downloadingCount,
         SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failedCount,
         COALESCE(SUM(CASE WHEN status = 'ready' THEN byte_size ELSE 0 END), 0) AS usedBytes
       FROM mail_attachment_cache
       WHERE account_id = ?`,
    ).get(accountId);
    const readyRows = db.prepare(
      `SELECT c.message_id, c.attachment_id, (m.remote_deleted_at IS NOT NULL) AS is_remote_deleted
       FROM mail_attachment_cache c
       JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.message_id
       WHERE c.account_id = ? AND c.status = 'ready'`,
    ).all(accountId);
    const draftProtected = getProtectedDraftRefs(accountId);
    let protectedCount = 0;
    for (const row of readyRows) {
      const key = makeTaskKey(accountId, row.message_id, row.attachment_id);
      if (row.is_remote_deleted === 1 || (activeReadLeases.get(key) ?? 0) > 0 || draftProtected.has(`${row.message_id}\0${row.attachment_id}`)) {
        protectedCount += 1;
      }
    }
    return {
      usedBytes: Math.max(0, Number(agg?.usedBytes ?? 0) || 0),
      quotaBytes,
      readyCount: Math.max(0, Number(agg?.readyCount ?? 0) || 0),
      downloadingCount: Math.max(0, Number(agg?.downloadingCount ?? 0) || 0),
      failedCount: Math.max(0, Number(agg?.failedCount ?? 0) || 0),
      protectedCount,
      autoDownloadMaxBytes: getAutoDownloadMaxBytes(accountId),
      freeDiskBytes: cachedFreeDiskBytes,
      diskLow: isDiskLowNow(),
    };
  }

  function clearAccountCache(accountId) {
    abortAccountTasks(accountId);
    const rows = db.prepare(
      `SELECT c.message_id, c.attachment_id, c.status, c.rel_path, c.byte_size,
              (m.remote_deleted_at IS NOT NULL) AS is_remote_deleted
       FROM mail_attachment_cache c
       JOIN mail_message m ON m.account_id = c.account_id AND m.message_id = c.message_id
       WHERE c.account_id = ?`,
    ).all(accountId);
    const draftProtected = getProtectedDraftRefs(accountId);
    let clearedCount = 0;
    let freedBytes = 0;
    let keptProtectedCount = 0;
    let residualCount = 0;
    const delStmt = db.prepare(
      'DELETE FROM mail_attachment_cache WHERE account_id = ? AND message_id = ? AND attachment_id = ?',
    );

    for (const row of rows) {
      const key = makeTaskKey(accountId, row.message_id, row.attachment_id);
      const isProtected = row.status === 'ready'
        && (row.is_remote_deleted === 1 || (activeReadLeases.get(key) ?? 0) > 0 || draftProtected.has(`${row.message_id}\0${row.attachment_id}`));
      if (isProtected) {
        keptProtectedCount += 1;
        continue;
      }
      if (row.rel_path) {
        let absPath = null;
        try {
          absPath = resolveAnchoredPath(accountId, row.rel_path).absPath;
        } catch {
          absPath = null;
        }
        if (absPath) {
          try {
            removeFile(absPath);
          } catch (err) {
            if (isProgrammingError(err)) throw err;
            emitEvent({
              type: 'attachment.store.evict_rm_failed',
              errorCode: typeof err?.code === 'string' ? err.code : 'UNKNOWN',
            });
          }
          // Windows locked-file guard: keep DB row when file cannot be deleted.
          if (fileExists(absPath)) {
            residualCount += 1;
            continue;
          }
        }
      }
      delStmt.run(accountId, row.message_id, row.attachment_id);
      if (row.status === 'ready') {
        clearedCount += 1;
        freedBytes += Math.max(0, Number(row.byte_size ?? 0) || 0);
      }
    }

    try {
      const tmpDir = join(accountDirFor(accountId), '.tmp');
      if (fileExists(tmpDir)) {
        rmSync(tmpDir, { recursive: true, force: true });
      }
    } catch {
      // Best-effort cleanup of idle .tmp directory.
    }

    return { clearedCount, freedBytes, keptProtectedCount, residualCount };
  }

  function purgeAccountFiles(accountId) {
    abortAccountTasks(accountId);
    try {
      const accountDir = accountDirFor(accountId);
      rmSync(accountDir, { recursive: true, force: true });
    } catch {
      // Ignore filesystem errors during account purge.
    }
    try {
      db.prepare('DELETE FROM mail_attachment_cache WHERE account_id = ?').run(accountId);
    } catch {
      // Ignore if DB already purged or closing.
    }
  }

  function ensureAccountDir(accountId) {
    const accountDir = accountDirFor(accountId);
    mkdirSync(join(accountDir, '.tmp'), { recursive: true });
    return accountDir;
  }

  function dispose() {
    disposed = true;
    for (const task of queuedTasks.values()) {
      settleWaiters(task.waiters, new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'aborted' } }));
    }
    queuedTasks.clear();
    highQueue.length = 0;
    lowQueue.length = 0;
    for (const entry of inFlight.values()) {
      entry.controller.abort();
    }
    inFlight.clear();
    activeReadLeases.clear();
    if (ownedTempRoot) {
      try {
        rmSync(resolvedRoot, { recursive: true, force: true });
      } catch {
        // Best-effort temp cleanup.
      }
    }
  }

  registerAccountAttachmentCleanup(db, (acctId) => purgeAccountFiles(acctId));

  return {
    rootDir: resolvedRoot,
    quotaBytes,
    recoverOnStartup,
    registerMessageAttachments,
    scheduleRegisterMessageAttachments,
    getMessageAttachmentsWithCache,
    prepareAttachment,
    cancelDownload,
    acquireReadStream,
    readAttachmentBuffer,
    performNativeFileAction,
    getAccountCacheStats,
    clearAccountCache,
    purgeMessageFiles,
    purgeAccountFiles,
    abortAccountTasks,
    abortAllTasks,
    abortOtherAccountTasks,
    ensureAccountDir,
    dispose,
  };
}
