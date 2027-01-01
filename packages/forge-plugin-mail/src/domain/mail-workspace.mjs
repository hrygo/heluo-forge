/**
 * Domain controller for the XiaoYuan Mail default workspace (`小原邮件WS`) and
 * per-email session continuation links (`mail_workspace_binding`, `mail_message_session`).
 *
 * Design invariants (P2 / P6 / P12):
 * - Zero filesystem or registry mutation during plugin `apply` or passive reads.
 * - Single-flight per-account serialization prevents duplicate workspaces on concurrent clicks.
 * - User renames are preserved verbatim (title is read live from `workspaceRegistry`).
 * - User deletion transitions persisted state to `deleted_by_user` and never silently recreates;
 *   only explicit user recovery (`recreateWorkspace`) creates/re-binds again.
 * - `openWorkspaceDirectory` strictly opens the currently bound workspace's real directory and
 *   never accepts client-supplied paths or touches attachment cache directories.
 * - Message-to-session links require an existing clean (`spam_state = 'clean'`) message in the
 *   caller's account scope.
 */
import { execFile } from 'node:child_process';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

import { toIsoUtc, withImmediateTransaction } from '../store/sqlite.mjs';
import { MailError } from '../transport/error-map.mjs';
import { appendAuditEvent } from './audit.mjs';

export const DEFAULT_MAIL_WORKSPACE_TITLE = '小原邮件工作区';
export const LEGACY_MAIL_WORKSPACE_TITLE = '小原邮件WS';
export const DEFAULT_MAIL_WORKSPACE_PARENT = 'xiaoyuan-work';
export const DEFAULT_MAIL_WORKSPACE_DIRNAME = 'xiaoyuan-mail-ws';

const REQUIRED_REGISTRY_METHODS = ['get', 'list', 'create'];
const MAX_LINK_LIST_LIMIT = 100;

function pathModuleFor(platform) {
  return platform === 'win32' ? win32 : posix;
}

export function isFullyQualifiedWorkspacePath(candidate, platform = process.platform) {
  if (typeof candidate !== 'string') return false;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.includes('\0')) return false;
  const paths = pathModuleFor(platform);
  if (platform === 'win32') {
    const root = win32.parse(trimmed).root;
    return win32.isAbsolute(trimmed) && root !== '\\' && root !== '/';
  }
  return paths.isAbsolute(trimmed);
}

export function resolveDefaultMailWorkspaceDirectory({
  documentsDirectory = undefined,
  homeDir = homedir(),
  platform = process.platform,
} = {}) {
  const paths = pathModuleFor(platform);
  const baseDocs = documentsDirectory !== undefined && documentsDirectory !== null && String(documentsDirectory).trim()
    ? String(documentsDirectory).trim()
    : paths.join(String(homeDir || ''), 'Documents');
  if (!isFullyQualifiedWorkspacePath(baseDocs, platform)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'documentsDirectory' } });
  }
  return paths.join(paths.normalize(baseDocs), DEFAULT_MAIL_WORKSPACE_PARENT, DEFAULT_MAIL_WORKSPACE_DIRNAME);
}

export function abbreviateHomePath(dirPath, homeDir = homedir(), platform = process.platform) {
  if (typeof dirPath !== 'string' || !dirPath) return '';
  const home = typeof homeDir === 'string' ? homeDir : '';
  if (!home) return dirPath;
  const paths = pathModuleFor(platform);
  const normalizedTarget = paths.normalize(dirPath);
  const normalizedHome = paths.normalize(home).replace(/[/\\]+$/u, '');
  if (!normalizedHome) return normalizedTarget;
  const cmpTarget = platform === 'win32' ? normalizedTarget.toLowerCase() : normalizedTarget;
  const cmpHome = platform === 'win32' ? normalizedHome.toLowerCase() : normalizedHome;
  if (cmpTarget === cmpHome) return '~';
  const sepChar = platform === 'win32' ? '\\' : '/';
  if (cmpTarget.startsWith(cmpHome + sepChar)) {
    return `~${normalizedTarget.slice(normalizedHome.length)}`;
  }
  return normalizedTarget;
}

export function isWorkspaceRegistryAvailable(registry) {
  if (!registry || typeof registry !== 'object') return false;
  return REQUIRED_REGISTRY_METHODS.every((method) => typeof registry[method] === 'function');
}

function defaultOpenDirectory(targetPath, platform = process.platform) {
  return new Promise((resolve, reject) => {
    const cmd = platform === 'darwin'
      ? 'open'
      : (platform === 'win32' ? 'explorer.exe' : 'xdg-open');
    const cleanEnv = {};
    for (const key of [
      'PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP',
      'DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS',
      'XAUTHORITY', 'XDG_RUNTIME_DIR', 'XDG_CURRENT_DESKTOP', 'DESKTOP_SESSION',
      'SystemRoot', 'WINDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'LANG', 'LC_ALL',
    ]) {
      if (process.env[key] !== undefined) cleanEnv[key] = process.env[key];
    }
    execFile(cmd, [targetPath], { env: cleanEnv, windowsHide: true }, (error) => {
      // Windows explorer.exe exits with code 1 when delegating to an existing Explorer process.
      if (error && !(platform === 'win32' && error.code === 1)) reject(error);
      else resolve();
    });
  });
}

function readBindingRow(db, accountId) {
  return db.prepare(
    `SELECT account_id, workspace_id, default_directory, state, created_at, updated_at
     FROM mail_workspace_binding
     WHERE account_id = ?`,
  ).get(accountId) ?? null;
}

function saveBindingRow(db, { accountId, workspaceId, defaultDirectory, state, nowIso }) {
  db.prepare(
    `INSERT INTO mail_workspace_binding (
       account_id, workspace_id, default_directory, state, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(account_id) DO UPDATE SET
       workspace_id = excluded.workspace_id,
       default_directory = excluded.default_directory,
       state = excluded.state,
       updated_at = excluded.updated_at`,
  ).run(accountId, workspaceId ?? null, defaultDirectory, state, nowIso, nowIso);
}

function readWorkspaceMainDirectory(registry, ws, fallbackDir) {
  try {
    if (ws?.defaultEnvironmentId && typeof registry?.environments?.mainDirectory === 'function') {
      const dir = registry.environments.mainDirectory(ws.defaultEnvironmentId);
      if (typeof dir === 'string' && dir.trim()) return dir.trim();
    }
  } catch {
    // Missing environment record falls back to stored directory metadata.
  }
  return fallbackDir;
}

async function findExistingWorkspaceByDirectory(registry, canonicalDir) {
  if (typeof registry?.findByMainDirectory === 'function') {
    const found = await registry.findByMainDirectory(canonicalDir);
    if (Array.isArray(found) && found.length > 0) return found[0];
  }
  const items = registry.list?.();
  if (Array.isArray(items)) {
    for (const item of items) {
      const mainDir = readWorkspaceMainDirectory(registry, item, '');
      if (mainDir && mainDir === canonicalDir) return item;
    }
  }
  return null;
}

export function getMessageSessionLink(db, { accountId, messageId }) {
  if (!db || !accountId || !messageId) return null;
  const row = db.prepare(
    `SELECT message_id, session_id, workspace_id, subject_snapshot, updated_at
     FROM mail_message_session
     WHERE account_id = ? AND message_id = ?`,
  ).get(accountId, String(messageId));
  if (!row) return null;
  return {
    messageId: String(row.message_id),
    sessionId: String(row.session_id),
    workspaceId: String(row.workspace_id),
    subjectSnapshot: String(row.subject_snapshot ?? ''),
    updatedAt: String(row.updated_at),
  };
}

export function listMessageSessionLinks(db, { accountId, limit = 50 }) {
  if (!db || !accountId) return [];
  const safeLimit = Math.max(1, Math.min(MAX_LINK_LIST_LIMIT, Number.isFinite(limit) ? Math.trunc(limit) : 50));
  return db.prepare(
    `SELECT message_id, session_id, workspace_id, subject_snapshot, updated_at
     FROM mail_message_session
     WHERE account_id = ?
     ORDER BY updated_at DESC
     LIMIT ?`,
  ).all(accountId, safeLimit).map((row) => ({
    messageId: String(row.message_id),
    sessionId: String(row.session_id),
    workspaceId: String(row.workspace_id),
    subjectSnapshot: String(row.subject_snapshot ?? ''),
    updatedAt: String(row.updated_at),
  }));
}

export function upsertMessageSessionLink(db, {
  accountId,
  messageId,
  sessionId,
  workspaceId,
  subjectSnapshot = '',
  nowIso = toIsoUtc(),
}) {
  const mid = typeof messageId === 'string' ? messageId.trim() : '';
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  const wid = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  if (!mid || mid.length > 256) throw new MailError('INVALID_INPUT', { details: { field: 'messageId' } });
  if (!sid || sid.length > 256) throw new MailError('INVALID_INPUT', { details: { field: 'sessionId' } });
  if (!wid || wid.length > 256) throw new MailError('INVALID_INPUT', { details: { field: 'workspaceId' } });
  const safeSubject = typeof subjectSnapshot === 'string' ? subjectSnapshot.trim().slice(0, 200) : '';

  return withImmediateTransaction(db, () => {
    const msg = db.prepare(
      'SELECT spam_state FROM mail_message WHERE account_id = ? AND message_id = ?',
    ).get(accountId, mid);
    if (!msg) throw new MailError('NOT_FOUND');
    if (msg.spam_state !== 'clean') {
      throw new MailError('INVALID_INPUT', { details: { reason: 'spam-excluded' } });
    }
    db.prepare(
      `INSERT INTO mail_message_session (
         account_id, message_id, session_id, workspace_id, subject_snapshot, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(account_id, message_id) DO UPDATE SET
         session_id = excluded.session_id,
         workspace_id = excluded.workspace_id,
         subject_snapshot = excluded.subject_snapshot,
         updated_at = excluded.updated_at`,
    ).run(accountId, mid, sid, wid, safeSubject, nowIso);
    return {
      messageId: mid,
      sessionId: sid,
      workspaceId: wid,
      subjectSnapshot: safeSubject,
      updatedAt: nowIso,
    };
  });
}

export function deleteMessageSessionLink(db, { accountId, messageId }) {
  const mid = typeof messageId === 'string' ? messageId.trim() : '';
  if (!mid) throw new MailError('INVALID_INPUT', { details: { field: 'messageId' } });
  const result = db.prepare(
    'DELETE FROM mail_message_session WHERE account_id = ? AND message_id = ?',
  ).run(accountId, mid);
  return { deleted: Number(result.changes ?? 0) > 0 };
}

export function deleteSessionLinksBySessionId(db, { accountId, sessionId }) {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!sid) return { deletedCount: 0 };
  const result = db.prepare(
    'DELETE FROM mail_message_session WHERE account_id = ? AND session_id = ?',
  ).run(accountId, sid);
  return { deletedCount: Number(result.changes ?? 0) };
}

/**
 * Create a per-account serialized mail workspace controller.
 */
export function createMailWorkspaceController({
  db,
  getWorkspaceRegistry = () => null,
  resolveDocumentsDir = () => undefined,
  homeDir = homedir(),
  platform = process.platform,
  protectedDirs = [],
  fsOps = { mkdir, realpath, stat },
  openDirectory = (dir) => defaultOpenDirectory(dir, platform),
  clock = () => Date.now(),
}) {
  const inFlightByAccount = new Map();

  function runSerialized(accountId, fn) {
    const prev = inFlightByAccount.get(accountId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    inFlightByAccount.set(accountId, tail);
    return next.finally(() => {
      if (inFlightByAccount.get(accountId) === tail) {
        inFlightByAccount.delete(accountId);
      }
    });
  }

  function defaultDirectory() {
    const docsDir = typeof resolveDocumentsDir === 'function' ? resolveDocumentsDir() : undefined;
    return resolveDefaultMailWorkspaceDirectory({ documentsDirectory: docsDir, homeDir, platform });
  }

  async function isDirectoryAvailable(dirPath) {
    if (!dirPath || !isFullyQualifiedWorkspacePath(dirPath, platform)) return false;
    try {
      const info = await fsOps.stat(dirPath);
      return Boolean(info && typeof info.isDirectory === 'function' && info.isDirectory());
    } catch {
      return false;
    }
  }

  function buildUnavailablePayload(defaultDir) {
    return {
      supported: false,
      status: 'unavailable',
      workspaceId: null,
      environmentId: null,
      title: DEFAULT_MAIL_WORKSPACE_TITLE,
      directory: defaultDir,
      displayDirectory: abbreviateHomePath(defaultDir, homeDir, platform),
      defaultDirectory: defaultDir,
      directoryAvailable: false,
    };
  }

  async function ensureDirectoryAndBind({ accountId, registry, defaultDir, auditAction }) {
    await fsOps.mkdir(defaultDir, { recursive: true });
    const canonical = await fsOps.realpath(defaultDir);
    const info = await fsOps.stat(canonical);
    if (!info?.isDirectory?.()) {
      throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'workspace-dir-not-directory' } });
    }
    let ws = await findExistingWorkspaceByDirectory(registry, canonical);
    if (!ws) {
      ws = await registry.create(canonical, DEFAULT_MAIL_WORKSPACE_TITLE);
    }
    if (!ws?.id) {
      throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'workspace-create-failed' } });
    }
    const nowIso = toIsoUtc(clock());
    withImmediateTransaction(db, () => {
      saveBindingRow(db, {
        accountId,
        workspaceId: String(ws.id),
        defaultDirectory: canonical,
        state: 'bound',
        nowIso,
      });
      appendAuditEvent(db, {
        at: nowIso,
        accountId,
        actorEvent: 'user',
        action: auditAction,
        outcome: 'ok',
      });
    });
    const liveDir = readWorkspaceMainDirectory(registry, ws, canonical);
    return {
      supported: true,
      status: 'ready',
      workspaceId: String(ws.id),
      environmentId: ws.defaultEnvironmentId ? String(ws.defaultEnvironmentId) : null,
      title: String(ws.title ?? DEFAULT_MAIL_WORKSPACE_TITLE),
      directory: liveDir,
      displayDirectory: abbreviateHomePath(liveDir, homeDir, platform),
      defaultDirectory: defaultDir,
      directoryAvailable: await isDirectoryAvailable(liveDir),
    };
  }

  async function readStatusInner({ accountId, autoCreate }) {
    const defaultDir = defaultDirectory();
    const registry = getWorkspaceRegistry?.();
    if (!isWorkspaceRegistryAvailable(registry)) {
      return buildUnavailablePayload(defaultDir);
    }
    const row = readBindingRow(db, accountId);
    if (!row) {
      if (!autoCreate) {
        return {
          supported: true,
          status: 'uninitialized',
          workspaceId: null,
          environmentId: null,
          title: DEFAULT_MAIL_WORKSPACE_TITLE,
          directory: defaultDir,
          displayDirectory: abbreviateHomePath(defaultDir, homeDir, platform),
          defaultDirectory: defaultDir,
          directoryAvailable: false,
        };
      }
      return ensureDirectoryAndBind({
        accountId,
        registry,
        defaultDir,
        auditAction: 'workspace.ensure',
      });
    }

    if (row.state === 'deleted_by_user') {
      return {
        supported: true,
        status: 'deleted_by_user',
        workspaceId: null,
        previousWorkspaceId: row.workspace_id ? String(row.workspace_id) : null,
        environmentId: null,
        title: DEFAULT_MAIL_WORKSPACE_TITLE,
        directory: String(row.default_directory || defaultDir),
        displayDirectory: abbreviateHomePath(String(row.default_directory || defaultDir), homeDir, platform),
        defaultDirectory: defaultDir,
        directoryAvailable: false,
      };
    }

    const ws = row.workspace_id ? registry.get(row.workspace_id) : undefined;
    if (!ws) {
      const nowIso = toIsoUtc(clock());
      saveBindingRow(db, {
        accountId,
        workspaceId: row.workspace_id ? String(row.workspace_id) : null,
        defaultDirectory: String(row.default_directory || defaultDir),
        state: 'deleted_by_user',
        nowIso,
      });
      return {
        supported: true,
        status: 'deleted_by_user',
        workspaceId: null,
        previousWorkspaceId: row.workspace_id ? String(row.workspace_id) : null,
        environmentId: null,
        title: DEFAULT_MAIL_WORKSPACE_TITLE,
        directory: String(row.default_directory || defaultDir),
        displayDirectory: abbreviateHomePath(String(row.default_directory || defaultDir), homeDir, platform),
        defaultDirectory: defaultDir,
        directoryAvailable: false,
      };
    }

    const liveDir = readWorkspaceMainDirectory(registry, ws, String(row.default_directory || defaultDir));
    return {
      supported: true,
      status: 'ready',
      workspaceId: String(ws.id),
      environmentId: ws.defaultEnvironmentId ? String(ws.defaultEnvironmentId) : null,
      title: String(ws.title ?? DEFAULT_MAIL_WORKSPACE_TITLE),
      directory: liveDir,
      displayDirectory: abbreviateHomePath(liveDir, homeDir, platform),
      defaultDirectory: defaultDir,
      directoryAvailable: await isDirectoryAvailable(liveDir),
    };
  }

  function getWorkspaceStatus({ accountId, autoCreate = false }) {
    if (autoCreate) {
      return runSerialized(accountId, () => readStatusInner({ accountId, autoCreate: true }));
    }
    return readStatusInner({ accountId, autoCreate: false });
  }

  function recreateWorkspace({ accountId }) {
    return runSerialized(accountId, async () => {
      const defaultDir = defaultDirectory();
      const registry = getWorkspaceRegistry?.();
      if (!isWorkspaceRegistryAvailable(registry)) {
        throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'workspace-unavailable' } });
      }
      return ensureDirectoryAndBind({
        accountId,
        registry,
        defaultDir,
        auditAction: 'workspace.recreate',
      });
    });
  }

  const cleanDirs = (Array.isArray(protectedDirs) ? protectedDirs : [])
    .filter((d) => typeof d === 'string' && d.trim() !== '');

  function pathsOverlap(a, b) {
    const paths = pathModuleFor(platform);
    const normA = paths.normalize(a).replace(/[/\\]+$/u, '') || paths.parse(a).root;
    const normB = paths.normalize(b).replace(/[/\\]+$/u, '') || paths.parse(b).root;
    const cmpA = platform === 'win32' ? normA.toLowerCase() : normA;
    const cmpB = platform === 'win32' ? normB.toLowerCase() : normB;
    const sep = platform === 'win32' ? '\\' : '/';
    if (cmpA === cmpB) return true;
    return cmpA.startsWith(cmpB.endsWith(sep) ? cmpB : cmpB + sep)
      || cmpB.startsWith(cmpA.endsWith(sep) ? cmpA : cmpA + sep);
  }

  async function isDisallowedDirectory(canonical) {
    const paths = pathModuleFor(platform);
    const parsed = paths.parse(canonical);
    const normCanonical = paths.normalize(canonical).replace(/[/\\]+$/u, '') || parsed.root;
    const cmpCanonical = platform === 'win32' ? normCanonical.toLowerCase() : normCanonical;
    const cmpRoot = platform === 'win32' ? parsed.root.replace(/[/\\]+$/u, '').toLowerCase() : parsed.root;
    if (!normCanonical || cmpCanonical === cmpRoot) return true;

    let resolvedHome = homeDir ? paths.normalize(homeDir).replace(/[/\\]+$/u, '') : '';
    if (resolvedHome) {
      try {
        resolvedHome = paths.normalize(await fsOps.realpath(homeDir)).replace(/[/\\]+$/u, '');
      } catch {
        // Non-existent homeDir falls back to literal normalized path.
      }
    }
    const normHome = resolvedHome;
    const cmpHome = platform === 'win32' ? normHome.toLowerCase() : normHome;
    if (cmpHome && cmpCanonical === cmpHome) return true;

    // Never allow mail workspace to point into credential dirs or system roots.
    const blockedPrefixes = platform === 'win32'
      ? ['c:\\windows', 'c:\\program files', 'c:\\program files (x86)']
      : ['/etc', '/System', '/usr', '/bin', '/sbin', '/var', '/private/etc'];
    if (normHome) {
      blockedPrefixes.push(
        paths.join(normHome, '.ssh'),
        paths.join(normHome, '.gnupg'),
        paths.join(normHome, '.aws'),
      );
    }
    for (const prefix of blockedPrefixes) {
      const cmpPrefix = platform === 'win32' ? prefix.toLowerCase() : prefix;
      const sep = platform === 'win32' ? '\\' : '/';
      if (cmpCanonical === cmpPrefix || cmpCanonical.startsWith(cmpPrefix + sep)) {
        return true;
      }
    }

    // Reject overlap with any protected runtime/mail directory (profileDir, SQLite dir, attachments, DSH_HOME).
    for (const rawDir of cleanDirs) {
      let resolvedDir = paths.normalize(rawDir);
      try {
        resolvedDir = await fsOps.realpath(rawDir);
      } catch {
        // Non-existent dir falls back to normalized literal comparison.
      }
      if (pathsOverlap(canonical, resolvedDir)) return true;
    }
    if (/(?:^|[/\\])mail-attachments(?:$|[/\\])/iu.test(normCanonical)) return true;
    return false;
  }

  function updateWorkspaceDirectory({ accountId, directory }) {
    return runSerialized(accountId, async () => {
      const defaultDir = defaultDirectory();
      const registry = getWorkspaceRegistry?.();
      if (!isWorkspaceRegistryAvailable(registry) || typeof registry.environments?.setResources !== 'function') {
        throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'workspace-environment-unavailable' } });
      }
      if (!isFullyQualifiedWorkspacePath(directory, platform)) {
        throw new MailError('INVALID_INPUT', { details: { field: 'directory' } });
      }
      const trimmed = directory.trim();
      let canonical;
      try {
        canonical = await fsOps.realpath(trimmed);
        const info = await fsOps.stat(canonical);
        if (!info?.isDirectory?.()) {
          throw new MailError('INVALID_INPUT', { details: { field: 'directory' } });
        }
      } catch (err) {
        if (err instanceof MailError) throw err;
        throw new MailError('INVALID_INPUT', { details: { field: 'directory' } });
      }
      if (await isDisallowedDirectory(canonical)) {
        throw new MailError('INVALID_INPUT', { details: { field: 'directory', reason: 'disallowed-directory' } });
      }
      const status = await readStatusInner({ accountId, autoCreate: false });
      if (status.status !== 'ready' || !status.workspaceId || !status.environmentId) {
        throw new MailError('NOT_FOUND', { details: { reason: 'workspace-not-bound' } });
      }
      await registry.environments.setResources(status.environmentId, [{ kind: 'dir', path: canonical }]);
      const nowIso = toIsoUtc(clock());
      withImmediateTransaction(db, () => {
        saveBindingRow(db, {
          accountId,
          workspaceId: status.workspaceId,
          defaultDirectory: canonical,
          state: 'bound',
          nowIso,
        });
        appendAuditEvent(db, {
          at: nowIso,
          accountId,
          actorEvent: 'user',
          action: 'workspace.update_directory',
          outcome: 'ok',
        });
      });
      return readStatusInner({ accountId, autoCreate: false });
    });
  }

  async function openWorkspaceDirectory({ accountId }) {
    const status = await readStatusInner({ accountId, autoCreate: false });
    if (status.status !== 'ready' || !status.directory) {
      throw new MailError('NOT_FOUND', { details: { reason: 'workspace-not-bound' } });
    }
    if (!status.directoryAvailable) {
      throw new MailError('NOT_FOUND', { details: { reason: 'workspace-dir-missing' } });
    }
    let realDir;
    try {
      realDir = await fsOps.realpath(status.directory);
      const info = await fsOps.stat(realDir);
      if (!info?.isDirectory?.()) {
        throw new MailError('NOT_FOUND', { details: { reason: 'workspace-dir-missing' } });
      }
    } catch (err) {
      if (err instanceof MailError) throw err;
      throw new MailError('NOT_FOUND', { details: { reason: 'workspace-dir-missing' } });
    }
    try {
      await openDirectory(realDir);
    } catch {
      throw new MailError('TRANSPORT_UNAVAILABLE', { details: { reason: 'open-directory-failed' } });
    }
    appendAuditEvent(db, {
      at: toIsoUtc(clock()),
      accountId,
      actorEvent: 'user',
      action: 'workspace.open_directory',
      outcome: 'ok',
    });
    return { ok: true, displayDirectory: abbreviateHomePath(realDir, homeDir, platform) };
  }

  return {
    getWorkspaceStatus,
    recreateWorkspace,
    updateWorkspaceDirectory,
    openWorkspaceDirectory,
    getMessageSessionLink: (args) => getMessageSessionLink(db, args),
    listMessageSessionLinks: (args) => listMessageSessionLinks(db, args),
    upsertMessageSessionLink: (args) => upsertMessageSessionLink(db, { ...args, nowIso: args.nowIso ?? toIsoUtc(clock()) }),
    deleteMessageSessionLink: (args) => deleteMessageSessionLink(db, args),
    deleteSessionLinksBySessionId: (args) => deleteSessionLinksBySessionId(db, args),
  };
}
