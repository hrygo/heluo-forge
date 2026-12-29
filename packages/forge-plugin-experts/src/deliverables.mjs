/**
 * Save authorized expert task deliverables into the current DSH session
 * workspace. Files are validated against Delegra metadata before any write and
 * exposed only as workspace-relative paths for the native `present` tool.
 */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

export const MAX_DELIVERABLE_BYTES = 8 * 1024 * 1024;
const UUID_PATTERN = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu;
const SHA256_PATTERN = /^[a-f0-9]{64}$/iu;
const SAFE_TASK_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;
const MAX_FILENAME_BYTES = 200;
const MAX_FILENAME_UTF16_UNITS = 200;
// Reserve room for the largest numeric conflict suffix ("-999") and the atomic
// temp filename prefix/suffix inside the 255 byte/unit path-component limit.
const NUMERIC_SUFFIX_RESERVE = 5;

function truncateUtf8AndUnits(value, maxBytes, maxUnits) {
  let out = '';
  let bytes = 0;
  let units = 0;
  for (const ch of value) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    const chUnits = ch.length;
    if (bytes + chBytes > maxBytes || units + chUnits > maxUnits) break;
    out += ch;
    bytes += chBytes;
    units += chUnits;
  }
  return out;
}

function isInsideRoot(root, candidate) {
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return candidate === root || candidate.startsWith(prefix);
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function decodeBase64Strict(value) {
  if (typeof value !== 'string') return null;
  const compact = value.replace(/\s+/gu, '');
  if (compact.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(compact)) return null;
  const bytes = Buffer.from(compact, 'base64');
  return bytes.toString('base64') === compact ? bytes : null;
}

/**
 * Turn a server-supplied label into a safe single filename. Path separators,
 * control/format characters and traversal sequences are removed or replaced;
 * the extension is preserved and length is bounded by code points.
 */
export function sanitizeDeliverableName(label) {
  let raw = typeof label === 'string' ? label.normalize('NFC') : '';
  raw = raw
    .replace(/[\u0000-\u001f\u007f-\u009f]+/gu, ' ')
    .replace(/\p{Cf}+/gu, '')
    .replace(/\.{2,}/gu, '.')
    .replace(/[\\/:]+/gu, '_')
    .replace(/^[._ ]+/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!raw) raw = 'download';
  const extensionMatch = /(\.[A-Za-z0-9]{1,16})$/u.exec(raw);
  let stem = extensionMatch ? raw.slice(0, raw.length - extensionMatch[1].length) : raw;
  let ext = extensionMatch ? extensionMatch[1] : '';
  stem = stem
    .replace(/^\.+/gu, '')
    .replace(/[. ]+$/gu, '')
    .trim();
  ext = truncateUtf8AndUnits(ext, 17, 17);
  const stemBudgetBytes = Math.max(0, MAX_FILENAME_BYTES - NUMERIC_SUFFIX_RESERVE - Buffer.byteLength(ext, 'utf8'));
  const stemBudgetUnits = Math.max(0, MAX_FILENAME_UTF16_UNITS - NUMERIC_SUFFIX_RESERVE - ext.length);
  stem = truncateUtf8AndUnits(stem, stemBudgetBytes, stemBudgetUnits).replace(/[. ]+$/gu, '').trim() || 'download';
  let name = `${stem}${ext}`.replace(/[. ]+$/gu, '');
  if (!name || name === '.' || name === '..') name = 'download';
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name)) name = `_${name}`;
  return name;
}

function withNumericSuffix(name, index) {
  if (index === 0) return name;
  const extensionMatch = /(\.[A-Za-z0-9]{1,16})$/u.exec(name);
  const ext = extensionMatch ? extensionMatch[1] : '';
  const stem = ext ? name.slice(0, name.length - ext.length) : name;
  return `${stem}-${index}${ext}`;
}

async function resolveWorkspaceRoot(workspaceRoot) {
  if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim() || !path.isAbsolute(workspaceRoot.trim())) return null;
  try {
    const root = await realpath(workspaceRoot.trim());
    const info = await lstat(root);
    return info.isDirectory() ? root : null;
  } catch {
    return null;
  }
}

async function lstatOrNull(target) {
  try {
    return await lstat(target);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function ensureSafeDirectory(root, segments) {
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    let info = await lstatOrNull(current);
    if (!info) {
      try {
        await mkdir(current);
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error;
      }
      info = await lstat(current);
    }
    if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('Unsafe workspace directory');
    const real = await realpath(current);
    if (!isInsideRoot(root, real)) throw new Error('Path escapes workspace');
  }
  return current;
}

async function chooseTarget(taskDir, baseName, artifact) {
  for (let index = 0; index < 1000; index += 1) {
    const name = withNumericSuffix(baseName, index);
    const target = path.join(taskDir, name);
    const info = await lstatOrNull(target);
    if (!info) return { name, target, reuse: false };
    if (info.isSymbolicLink()) throw new Error('Unsafe workspace file target');
    if (!info.isFile()) continue;
    if (info.size === artifact.byteSize) {
      const existing = await readFile(target);
      if (sha256Hex(existing) === artifact.sha256) return { name, target, reuse: true };
    }
  }
  throw new Error('Unable to allocate a unique filename');
}

async function writeAtomic(target, bytes) {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
  let handle = null;
  try {
    handle = await open(temp, 'wx');
    await handle.writeFile(bytes);
    await handle.close();
    handle = null;
    await rename(temp, target);
  } catch (error) {
    try { await handle?.close(); } catch { /* ignore cleanup */ }
    try { await unlink(temp); } catch { /* ignore cleanup */ }
    throw error;
  }
}

async function downloadArtifact({ artifact, artifactId, sha256, fetchArtifact, maxBytes }) {
  if (artifact.byteSize > maxBytes) throw new Error('File exceeds 8MB limit; skipped');
  const fetched = await fetchArtifact(artifactId);
  const items = Array.isArray(fetched?.artifacts) ? fetched.artifacts : [];
  const item = items.find((candidate) => typeof candidate?.id === 'string' && candidate.id.toLowerCase() === artifactId.toLowerCase());
  if (!item || item.authorized !== true || typeof item.contentBase64 !== 'string') {
    throw new Error('Artifact content unavailable');
  }
  if (item.downloadable === false) throw new Error('Artifact is not downloadable');
  if (item.byteSize !== undefined && item.byteSize !== artifact.byteSize) throw new Error('Artifact size mismatch');
  if (typeof item.sha256 === 'string' && item.sha256.toLowerCase() !== sha256) throw new Error('Artifact checksum mismatch');
  const maxBase64Length = Math.ceil(maxBytes / 3) * 4;
  if (item.contentBase64.length > maxBase64Length) throw new Error('File exceeds 8MB limit; skipped');
  const bytes = decodeBase64Strict(item.contentBase64);
  if (!bytes) throw new Error('Invalid base64 artifact content');
  if (bytes.length > maxBytes) throw new Error('File exceeds 8MB limit; skipped');
  if (bytes.length !== artifact.byteSize) throw new Error('Artifact size mismatch');
  if (sha256Hex(bytes) !== sha256) throw new Error('Artifact checksum mismatch');
  return bytes;
}

/**
 * Download and save each downloadable artifact under experts/<taskId>/ inside
 * the session workspace. Single-file failures are reported per file and never
 * prevent other files from being saved. Existing identical files are reused.
 *
 * @returns {Promise<{savedFiles: Array<object>, fileErrors: Array<object>}>}
 */
export async function saveTaskDeliverables({
  workspaceRoot,
  taskId,
  artifacts,
  fetchArtifact,
  maxBytes = MAX_DELIVERABLE_BYTES,
} = {}) {
  const savedFiles = [];
  const fileErrors = [];
  if (!Array.isArray(artifacts) || artifacts.length === 0) return { savedFiles, fileErrors };
  const limit = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : MAX_DELIVERABLE_BYTES;
  const failAll = (error) => {
    for (const artifact of artifacts) {
      fileErrors.push({
        artifactId: typeof artifact?.id === 'string' ? artifact.id : null,
        name: sanitizeDeliverableName(artifact?.label),
        error,
      });
    }
    return { savedFiles, fileErrors };
  };
  const root = await resolveWorkspaceRoot(workspaceRoot);
  if (!root) return failAll('Workspace root is unavailable or unsafe');
  if (typeof taskId !== 'string' || !SAFE_TASK_ID_PATTERN.test(taskId)) {
    return failAll('Invalid task id for workspace export');
  }
  if (typeof fetchArtifact !== 'function') return failAll('Artifact downloader is unavailable');
  let taskDir;
  try {
    taskDir = await ensureSafeDirectory(root, ['experts', taskId]);
  } catch (error) {
    return failAll(error?.message ?? 'Unsafe workspace path');
  }

  for (const artifact of artifacts) {
    const nameHint = sanitizeDeliverableName(artifact?.label);
    try {
      if (!artifact || typeof artifact !== 'object') throw new Error('Invalid artifact');
      if (typeof artifact.id !== 'string' || !UUID_PATTERN.test(artifact.id)) throw new Error('Invalid artifact id');
      if (!Number.isSafeInteger(artifact.byteSize) || artifact.byteSize < 0) throw new Error('Invalid artifact size');
      if (typeof artifact.sha256 !== 'string' || !SHA256_PATTERN.test(artifact.sha256)) {
        throw new Error('Invalid artifact checksum');
      }
      const sha256 = artifact.sha256.toLowerCase();
      const artifactId = artifact.id;
      if (artifact.byteSize > limit) throw new Error('File exceeds 8MB limit; skipped');
      let target = await chooseTarget(taskDir, nameHint, { byteSize: artifact.byteSize, sha256 });
      if (!target.reuse) {
        const bytes = await downloadArtifact({ artifact, artifactId, sha256, fetchArtifact, maxBytes: limit });
        const recheck = await chooseTarget(taskDir, nameHint, { byteSize: artifact.byteSize, sha256 });
        if (recheck.reuse) {
          target = recheck;
        } else {
          target = recheck;
          await writeAtomic(target.target, bytes);
        }
      }
      savedFiles.push({
        name: target.name,
        localPath: `experts/${taskId}/${target.name}`,
        size: artifact.byteSize,
        sha256,
        artifactId,
      });
    } catch (error) {
      fileErrors.push({
        artifactId: typeof artifact?.id === 'string' ? artifact.id : null,
        name: nameHint,
        error: error?.message ? String(error.message) : 'Failed to save artifact',
      });
    }
  }
  return { savedFiles, fileErrors };
}
