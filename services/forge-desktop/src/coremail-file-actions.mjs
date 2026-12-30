/**
 * Anchored local attachment file actions executed exclusively in the Electron
 * main process (`heluo-coremail-auth` IPC `file-action`).
 *
 * Security invariants:
 * - Every path is anchored strictly beneath `<profileDir>/mail-attachments/acc_<accountHash>/`.
 * - Rejects traversal (`..`), absolute paths, backslashes, NUL/control chars, and symlinks.
 * - Executable/script extensions require explicit `confirmDangerous: true` before `shell.openPath`.
 * - `save-as` never leaks the user-chosen destination path back to the Host or renderer.
 */
import { copyFile, lstat, realpath, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, relative, resolve } from 'node:path';

export const COREMAIL_FILE_CODES = Object.freeze({
  NOT_FOUND: 'FILE_NOT_FOUND',
  PATH_INVALID: 'FILE_PATH_INVALID',
  CONFIRM_REQUIRED: 'FILE_CONFIRM_REQUIRED',
  ACTION_FAILED: 'FILE_ACTION_FAILED',
  UNAVAILABLE: 'FILE_UNAVAILABLE',
});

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

const MOTW_PAYLOAD = '[ZoneTransfer]\r\nZoneId=3\r\n';
const IGNORABLE_MOTW_FS_CODES = new Set(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOENT', 'EACCES', 'EPERM', 'EROFS']);

/**
 * Best-effort Windows Mark-of-the-Web (`Zone.Identifier` ADS) writer for saved attachments.
 */
export async function writeWindowsMotw(filePath, { platform = process.platform, writeFileFn = writeFile } = {}) {
  if (platform !== 'win32' || typeof filePath !== 'string' || filePath === '') return false;
  try {
    await writeFileFn(`${filePath}:Zone.Identifier`, MOTW_PAYLOAD, 'utf8');
    return true;
  } catch (err) {
    if (err instanceof TypeError || err instanceof ReferenceError) throw err;
    if (typeof err?.code === 'string' && IGNORABLE_MOTW_FS_CODES.has(err.code)) return false;
    return false;
  }
}

const DANGEROUS_EXT_SET = new Set(DANGEROUS_OPEN_EXTENSIONS);
const ACCOUNT_HASH_RE = /^[a-f0-9]{16}$/u;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/u;
// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME_RE = /[\\/\u0000-\u001f\u007f<>:"|?*]/gu;
const MAX_REL_PATH_LENGTH = 512;

export function isDangerousExtension(rawFileName) {
  const cleaned = String(rawFileName ?? '').trim().replace(/[\s.]+$/u, '').toLowerCase();
  if (!cleaned) return false;
  const slashIdx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'));
  const base = slashIdx >= 0 ? cleaned.slice(slashIdx + 1) : cleaned;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return false;
  return DANGEROUS_EXT_SET.has(base.slice(dot));
}

function sanitizeSuggestedName(rawName) {
  const cleaned = String(rawName ?? 'attachment').replace(UNSAFE_FILENAME_RE, '_').trim();
  const base = basename(cleaned).replace(/^\.+/u, '').trim().slice(0, 180);
  if (!base || base === '.' || base === '..') return 'attachment';
  return base;
}

/**
 * Resolve and validate a relative attachment path inside the account's anchored directory.
 *
 * @param {{
 *   profileDir: string,
 *   accountHash: string,
 *   relPath: string,
 *   allowTemp?: boolean,
 *   mustExist?: boolean,
 * }} input
 * @returns {Promise<{ ok: true, accountRoot: string, targetPath: string } | { ok: false, code: string }>}
 */
export async function resolveAnchoredAttachmentPath({
  profileDir,
  accountHash,
  relPath,
  allowTemp = false,
  mustExist = !allowTemp,
}) {
  if (typeof profileDir !== 'string' || profileDir.trim() === '') {
    return { ok: false, code: COREMAIL_FILE_CODES.UNAVAILABLE };
  }
  if (typeof accountHash !== 'string' || !ACCOUNT_HASH_RE.test(accountHash)) {
    return { ok: false, code: COREMAIL_FILE_CODES.PATH_INVALID };
  }
  if (
    typeof relPath !== 'string'
    || relPath === ''
    || relPath.length > MAX_REL_PATH_LENGTH
    || CONTROL_CHAR_RE.test(relPath)
    || relPath.includes('\\')
    || relPath.startsWith('/')
  ) {
    return { ok: false, code: COREMAIL_FILE_CODES.PATH_INVALID };
  }

  const segments = relPath.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return { ok: false, code: COREMAIL_FILE_CODES.PATH_INVALID };
  }
  if (allowTemp) {
    if (segments[0] !== '.tmp' || segments.length < 2 || !segments[segments.length - 1].endsWith('.part')) {
      return { ok: false, code: COREMAIL_FILE_CODES.PATH_INVALID };
    }
  } else if (segments[0] !== 'files' || segments.length < 2) {
    return { ok: false, code: COREMAIL_FILE_CODES.PATH_INVALID };
  }

  const accountRoot = resolve(profileDir, 'mail-attachments', `acc_${accountHash}`);
  const targetPath = resolve(accountRoot, relPath);
  const relCheck = relative(accountRoot, targetPath);
  if (!relCheck || relCheck.startsWith('..') || isAbsolute(relCheck)) {
    return { ok: false, code: COREMAIL_FILE_CODES.PATH_INVALID };
  }

  if (!mustExist) {
    return { ok: true, accountRoot, targetPath };
  }

  let st;
  try {
    st = await lstat(targetPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, code: COREMAIL_FILE_CODES.NOT_FOUND };
    return { ok: false, code: COREMAIL_FILE_CODES.ACTION_FAILED };
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    return { ok: false, code: COREMAIL_FILE_CODES.PATH_INVALID };
  }

  try {
    const [realRoot, realTarget] = await Promise.all([realpath(accountRoot), realpath(targetPath)]);
    const realRel = relative(realRoot, realTarget);
    if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) {
      return { ok: false, code: COREMAIL_FILE_CODES.PATH_INVALID };
    }
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: false, code: COREMAIL_FILE_CODES.NOT_FOUND };
    return { ok: false, code: COREMAIL_FILE_CODES.PATH_INVALID };
  }

  return { ok: true, accountRoot, targetPath };
}

/**
 * Execute one controlled local attachment file action (`open` / `reveal` / `save-as`).
 *
 * @param {{
 *   accountHash: string,
 *   action: 'open' | 'reveal' | 'save-as',
 *   relPath: string,
 *   suggestedName?: string,
 *   confirmDangerous?: boolean,
 * }} request
 * @param {{
 *   electron: { shell?: { openPath?: Function, showItemInFolder?: Function }, dialog?: { showSaveDialog?: Function } },
 *   getProfileDir: () => string | null | undefined,
 *   getOwnerWindow?: () => object | null | undefined,
 * }} options
 */
export async function executeCoremailFileAction(request, {
  electron,
  getProfileDir,
  getOwnerWindow = () => undefined,
  writeMotw = writeWindowsMotw,
} = {}) {
  const action = request?.action;
  if (action !== 'open' && action !== 'reveal' && action !== 'save-as') {
    return { ok: false, code: COREMAIL_FILE_CODES.PATH_INVALID };
  }
  const profileDir = typeof getProfileDir === 'function' ? getProfileDir() : null;
  const resolved = await resolveAnchoredAttachmentPath({
    profileDir,
    accountHash: request?.accountHash,
    relPath: request?.relPath,
    allowTemp: false,
    mustExist: true,
  });
  if (!resolved.ok) {
    return { ok: false, code: resolved.code };
  }
  const { targetPath } = resolved;

  if (action === 'open') {
    const isDangerous = isDangerousExtension(targetPath) || (
      typeof request?.suggestedName === 'string' && isDangerousExtension(request.suggestedName)
    );
    if (isDangerous && request?.confirmDangerous !== true) {
      return { ok: false, code: COREMAIL_FILE_CODES.CONFIRM_REQUIRED };
    }
    if (typeof electron?.shell?.openPath !== 'function') {
      return { ok: false, code: COREMAIL_FILE_CODES.UNAVAILABLE };
    }
    try {
      const errMsg = await electron.shell.openPath(targetPath);
      return errMsg === ''
        ? { ok: true }
        : { ok: false, code: COREMAIL_FILE_CODES.ACTION_FAILED };
    } catch {
      return { ok: false, code: COREMAIL_FILE_CODES.ACTION_FAILED };
    }
  }

  if (action === 'reveal') {
    if (typeof electron?.shell?.showItemInFolder !== 'function') {
      return { ok: false, code: COREMAIL_FILE_CODES.UNAVAILABLE };
    }
    try {
      electron.shell.showItemInFolder(targetPath);
      return { ok: true };
    } catch {
      return { ok: false, code: COREMAIL_FILE_CODES.ACTION_FAILED };
    }
  }

  // action === 'save-as'
  if (typeof electron?.dialog?.showSaveDialog !== 'function') {
    return { ok: false, code: COREMAIL_FILE_CODES.UNAVAILABLE };
  }
  const defaultPath = sanitizeSuggestedName(request?.suggestedName || basename(targetPath));
  let owner = undefined;
  try {
    const win = getOwnerWindow?.();
    if (win && win.isDestroyed?.() !== true) owner = win;
  } catch {
    owner = undefined;
  }
  let dialogRes;
  try {
    dialogRes = await electron.dialog.showSaveDialog(owner, { defaultPath });
  } catch {
    return { ok: false, code: COREMAIL_FILE_CODES.ACTION_FAILED };
  }
  if (!dialogRes || dialogRes.canceled === true || typeof dialogRes.filePath !== 'string' || dialogRes.filePath === '') {
    return { ok: true, cancelled: true };
  }
  try {
    await copyFile(targetPath, dialogRes.filePath);
    await writeMotw(dialogRes.filePath);
    return { ok: true, cancelled: false };
  } catch {
    return { ok: false, code: COREMAIL_FILE_CODES.ACTION_FAILED };
  }
}
