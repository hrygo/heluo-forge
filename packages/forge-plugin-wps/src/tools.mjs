/**
 * 面向模型的 6 个工具：5 个只读（whoami / list / search / meta / download）加 1 个上传（upload）。
 *
 * 三条形状约束来自宿主（`@deepseek-ai/dsh-tools` 的 `register()`）：
 *   1. `output` 必须是 `{ schema, render, presentationMeta? }`，`render` 必为函数；
 *   2. `output.schema` 只能使用宿主支持的 JSON Schema 子集
 *      （`type / oneOf / properties / required / additionalProperties / items / enum / const`
 *      加注解 `description / title / default / examples`）——写了别的关键字，`register()` 直接抛错；
 *   3. `presentationMeta(args, value)` 的结果会被宿主快照成 `meta` 进会话日志，客户端卡片从
 *      `block.meta` 读。因此它必须**无副作用、可序列化**，不能在里面读文件、读时钟或发请求。
 *
 * 返回值约定：`execute` 返回业务对象（不是 `{ content }`），由本模块的 `render` 统一序列化。
 * 这样 `presentationMeta` 拿到的 `value` 就是业务对象本身，卡片不必再从 JSON 字符串里反解析。
 * 失败走 `toEnvelope`，形状固定为 `{ ok:false, code, kind, reason, message, retryable }`。
 */

import { mkdir, writeFile, access, lstat, realpath, open } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve as resolvePath, extname, sep } from 'node:path';
import { homedir } from 'node:os';

import { DocsError, KIND, REASON, toEnvelope } from './errors.mjs';
import { LOGIN_GUIDANCE, REAUTH_GUIDANCE } from './token-broker.mjs';
// 时间归一必须与列表用同一份实现：版本接口回的是 int64 秒，直接和 ISO 比会永远「不等」。
import { formatTime } from './kso-client.mjs';
import {
  CONFLICT,
  classifyConflict,
  createDecisionTokens,
  describeConflict,
  localUnchanged,
  normalizeVersions,
  remoteUnchanged,
  suggestCopyName,
} from './upload.mjs';

export const DOCS_TOOLS = Object.freeze([
  'forge_docs_whoami',
  'forge_docs_list',
  'forge_docs_search',
  'forge_docs_meta',
  'forge_docs_download',
  'forge_docs_upload',
]);

/** 卡片只放前 3 条：`meta` 会进会话日志，长列表会把日志撑大（设计 §5.5）。 */
const PREVIEW_LIMIT = 3;

/**
 * 上传时的 Content-Type。对象存储会按它决定后续预览行为，给错了会出现
 * 「文件传上去了但网页版打不开」。认不出就退 `application/octet-stream`。
 */
const CONTENT_TYPES = Object.freeze({
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  json: 'application/json',
  zip: 'application/zip',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
});

export function contentTypeOf(fileName) {
  const ext = extname(String(fileName ?? '')).replace(/^\./u, '').toLowerCase();
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

const OUTPUT_SCHEMA = Object.freeze({ type: 'object' });

function renderOutput(_args, value) {
  if (Array.isArray(value?.content)) return value.content;
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
}

/**
 * 每一项都必须是可 JSON 化的原语，防止把 Buffer/Date 塞进会话日志。
 *
 * `url` 要带上：列表项必须同时给出文档名与分享链接。只放前 3 条，所以
 * 最多 3 个链接进日志，不会把会话撑大。
 */
function previewItem(item) {
  return {
    id: String(item.id ?? ''),
    name: String(item.name ?? ''),
    isDir: item.isDir === true,
    size: Number(item.size ?? 0),
    mtime: String(item.mtime ?? ''),
    path: String(item.path ?? ''),
    shared: item.shared === true ? true : item.shared === false ? false : null,
    url: String(item.url ?? ''),
  };
}

function listMeta(value, source) {
  if (value?.ok === false) {
    return { kind: 'doc-error', code: value.code, reason: value.reason, message: value.message };
  }
  const items = Array.isArray(value.items) ? value.items : [];
  return {
    kind: 'doc-list',
    source: String(source ?? ''),
    total: Number(value.total ?? items.length),
    items: items.slice(0, PREVIEW_LIMIT).map(previewItem),
    hasMore: items.length > PREVIEW_LIMIT,
  };
}

/**
 * 列表投影：默认只回卡片、分享链接契约与跨调用定位所需字段；
 * `driveId` 是服务端已知时的定位身份（搜索可能混合多个盘，后续 meta/download/list
 * 必须按每项的盘定位，不能回退到账号默认盘），长 path/owner/revision 按需取。
 * 投影在 hydrateLinks 之后执行，不影响链接补查。
 */
const DEFAULT_ITEM_FIELDS = ['id', 'name', 'isDir', 'size', 'mtime', 'shared', 'url', 'driveId'];
const EXTRA_ITEM_FIELDS = new Set(['path', 'driveId', 'owner', 'revision']);

function projectItems(items, extra) {
  const allow = new Set(DEFAULT_ITEM_FIELDS);
  if (Array.isArray(extra)) {
    for (const key of extra) {
      if (EXTRA_ITEM_FIELDS.has(key)) allow.add(key);
    }
  }
  return items.map((item) => {
    const out = {};
    for (const key of allow) {
      if (key === 'shared') out.shared = item.shared === true ? true : item.shared === false ? false : null;
      else if (key === 'url') out.url = String(item.url ?? '');
      else if (key === 'name') out.name = String(item.name ?? '');
      else if (key === 'id') out.id = String(item.id ?? '');
      else if (key === 'isDir') out.isDir = item.isDir === true;
      else if (key === 'size') out.size = Number(item.size ?? 0);
      else if (key === 'mtime') out.mtime = String(item.mtime ?? '');
      else if (key in item) out[key] = item[key];
    }
    return out;
  });
}

/**
 * 文件名清洗：远端 name 可能带路径分隔符或控制字符，落盘前只取最后一段并替换非法字符。
 *
 * 先把反斜杠归一成 `/` 再取 basename：POSIX 上反斜杠是合法文件名字符，但服务端返回的
 * 名字若来自 Windows 客户端，`a\b\c.docx` 的本意是最后一段 `c.docx`，而不是一个
 * 名叫 `a\b\c.docx` 的文件。
 */
export function safeFileName(name, fallback = 'download') {
  const unified = String(name ?? '').replace(/\\/gu, '/');
  const base = basename(unified).replace(/[\u0000-\u001f<>:"/\\|?*]/gu, '_').trim();
  if (base === '' || base === '.' || base === '..') return fallback;
  return base.slice(0, 180);
}

/**
 * 目标目录解析。缺省给 `~/Downloads`（存在时），否则当前目录。
 * 只接受绝对路径——相对路径会随 DSH 的工作目录变化，用户找不到文件落在哪。
 */
export async function resolveDestDir(destDir) {
  let dir;
  if (typeof destDir === 'string' && destDir.trim() !== '') {
    if (!isAbsolute(destDir.trim())) {
      throw new DocsError('DOCS_BAD_DEST', 'destDir 必须是绝对路径', {
        kind: KIND.PARAM,
        reason: REASON.PAYLOAD_SHAPE,
      });
    }
    dir = resolvePath(destDir.trim());
  } else {
    const downloads = join(homedir(), 'Downloads');
    dir = downloads;
    try {
      await access(downloads, FS.W_OK);
    } catch {
      dir = process.cwd();
    }
  }
  await mkdir(dir, { recursive: true });
  try {
    await access(dir, FS.W_OK);
  } catch {
    throw new DocsError('DOCS_BAD_DEST', '目标目录不可写', {
      kind: KIND.PARAM,
      reason: REASON.PAYLOAD_SHAPE,
      detail: { dir },
    });
  }
  return dir;
}

/** 重名不覆盖：`a.docx` 已存在就写 `a (1).docx`。覆盖会让用户在不知情时丢掉本地文件。 */
async function uniquePath(dir, fileName) {
  const ext = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.')) : '';
  const stem = ext === '' ? fileName : fileName.slice(0, -ext.length);
  for (let i = 0; i < 100; i += 1) {
    const candidate = join(dir, i === 0 ? fileName : `${stem} (${i})${ext}`);
    try {
      await access(candidate, FS.F_OK);
    } catch {
      return candidate;
    }
  }
  return join(dir, `${stem} (${Date.now()})${ext}`);
}

/**
 * 与 `forge-core-policy` 的九类受保护文件名保持同一口径：这些文件即便在工作区内
 * 也不允许被上传（.env / 私钥 / 凭据文件）。写死在这里而不是依赖策略包，
 * 是因为上传是绕过通用文件工具的独立出口，必须在出口自己把关。
 */
const PROTECTED_NAME_PATTERNS = Object.freeze([
  '.env', '.env.*', '*.pem', '*.key', 'id_rsa*', '.npmrc', '.netrc', 'credentials*', '*.p12',
]);

function matchesProtectedName(name) {
  const folded = process.platform === 'darwin' || process.platform === 'win32'
    ? String(name).toLowerCase()
    : String(name);
  for (const pattern of PROTECTED_NAME_PATTERNS) {
    if (pattern.startsWith('*.')) {
      if (folded.endsWith(pattern.slice(1))) return pattern;
    } else if (pattern.endsWith('*')) {
      if (folded.startsWith(pattern.slice(0, -1))) return pattern;
    } else if (folded === pattern) return pattern;
  }
  return '';
}

/** 当前工作区根目录：来自工具执行上下文里的 agent 会话头，无上下文时不猜测。 */
function workspaceRootOf(exec) {
  const root = exec?.agent?.session?.header?.cwd;
  return typeof root === 'string' && root.trim() !== '' ? root.trim() : '';
}

/**
 * 正文快照上限：与 forge-policy 内容闸共享 256 KiB 扫描预算（设计 §7.3）。
 * 只取文本类文件的前 256 KiB；二进制文件跳过快照（策略按 binary-skipped 处理）。
 */
const CONTENT_SNAPSHOT_BYTES = 256 * 1024;

/** 粗略判定一段字节是否二进制：NUL 字节或常见控制字符聚集即视为二进制。 */
function looksBinary(buf) {
  const len = Math.min(buf.byteLength, 4096);
  for (let i = 0; i < len; i += 1) {
    const b = buf[i];
    if (b === 0) return true;
    // 除 \t \n \r 外的 C0 控制字符视为二进制信号。
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) return true;
  }
  return false;
}

/**
 * 读本地待上传文件（V0.5 单句柄版，设计 §5.2）。
 *
 * 上传是数据外流出口，边界必须收在当前工作区内：
 *   - 没有工作区上下文直接拒绝，不退回 `process.cwd()`；
 *   - 拒绝符号链接与目录链接逃逸（realpath 后仍要在工作区真实路径内）；
 *   - 九类受保护文件名与 `$DSH_HOME` 下的文件一律拒绝。
 *
 * 与旧版的关键差别（消除校验后替换的 TOCTOU）：边界检查通过后，**先 realpath
 * 父目录**，再对 `join(realParent, basename(real))` 以 `O_RDONLY | O_NOFOLLOW`
 * 打开一次，`fstat` 核验为普通文件与大小；之后的摘要计算与字节读取都从**同一
 * 句柄**完成，不再按路径二次打开。O_NOFOLLOW 阻止最后一段在检查后被换成符号链接。
 *
 * @returns {{ bytes: Buffer, size: number, name: string, sha256: string,
 *             relPath: string, content: object|null }}
 *   `relPath` 是工作区相对路径（令牌绑定用），`content` 是供策略内容闸的正文快照。
 */
function readLocalFile(filePath, maxBytes, exec) {
  return readWorkspaceFile(filePath, maxBytes, workspaceRootOf(exec), exec?.signal);
}

async function readWorkspaceFile(filePath, maxBytes, workspaceRoot, signal) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new DocsError('DOCS_BAD_PARAM', 'filePath 不能为空', {
      kind: KIND.PARAM,
      reason: REASON.PAYLOAD_SHAPE,
    });
  }
  const target = filePath.trim();
  if (!isAbsolute(target) || /[\u0000-\u001f\u007f]/u.test(target)) {
    throw new DocsError('DOCS_BAD_PATH', 'filePath 必须是绝对路径', {
      kind: KIND.PARAM,
      reason: REASON.PAYLOAD_SHAPE,
    });
  }
  if (typeof workspaceRoot !== 'string' || !isAbsolute(workspaceRoot)) {
    throw new DocsError('DOCS_WORKSPACE_UNAVAILABLE', '无法确定当前工作区，上传只允许读取当前工作区内的文件', {
      kind: KIND.PARAM,
      reason: REASON.PAYLOAD_SHAPE,
    });
  }
  let workspaceReal;
  try {
    workspaceReal = await realpath(workspaceRoot);
  } catch {
    throw new DocsError('DOCS_WORKSPACE_UNAVAILABLE', '无法确定当前工作区，上传只允许读取当前工作区内的文件', {
      kind: KIND.PARAM,
      reason: REASON.PAYLOAD_SHAPE,
    });
  }

  // 先用 lstat / realpath 做边界检查（拒绝符号链接与越界）。
  let info;
  try {
    info = await lstat(target);
  } catch {
    throw new DocsError('DOCS_FILE_MISSING', '本地文件不存在或不可读', {
      kind: KIND.PARAM,
      reason: REASON.NOT_FOUND,
    });
  }
  if (info.isSymbolicLink()) {
    throw new DocsError('DOCS_BAD_PATH', '不接受符号链接：请传入当前工作区内的真实文件路径', {
      kind: KIND.PARAM,
      reason: REASON.PAYLOAD_SHAPE,
    });
  }
  if (!info.isFile()) {
    throw new DocsError('DOCS_NOT_A_FILE', 'filePath 指向的不是普通文件', {
      kind: KIND.PARAM,
      reason: REASON.PAYLOAD_SHAPE,
    });
  }

  let real;
  try {
    real = await realpath(target);
  } catch {
    throw new DocsError('DOCS_FILE_MISSING', '本地文件不存在或不可读', {
      kind: KIND.PARAM,
      reason: REASON.NOT_FOUND,
    });
  }
  const rel = relative(workspaceReal, real);
  if (rel === '' || rel === '..' || isAbsolute(rel) || rel.startsWith(`..${sep}`)) {
    throw new DocsError('DOCS_OUTSIDE_WORKSPACE', '只允许上传当前工作区内的文件', {
      kind: KIND.PARAM,
      reason: REASON.PAYLOAD_SHAPE,
    });
  }
  const protectedPattern = matchesProtectedName(basename(target)) || matchesProtectedName(basename(real));
  if (protectedPattern !== '') {
    throw new DocsError('DOCS_PROTECTED_FILE', '该文件属于受保护文件（密钥/凭据/环境配置），不允许上传', {
      kind: KIND.PARAM,
      reason: REASON.PAYLOAD_SHAPE,
      detail: { pattern: protectedPattern },
    });
  }
  const dshHomeRaw = process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh');
  let dshHome;
  try {
    dshHome = await realpath(dshHomeRaw);
  } catch {
    dshHome = resolvePath(dshHomeRaw);
  }
  if (real === dshHome || real.startsWith(dshHome + sep)) {
    throw new DocsError('DOCS_PROTECTED_FILE', '宿主配置目录下的文件受保护，不允许上传', {
      kind: KIND.PARAM,
      reason: REASON.PAYLOAD_SHAPE,
    });
  }

  /*
   * 单句柄打开：父目录已 realpath，最后一段是真实文件名；O_NOFOLLOW 阻止它被
   * 换成符号链接。fstat 的 size 作为大小核验依据，随后从同一句柄读取字节。
   */
  let handle;
  let st;
  const noFollow = FS.O_NOFOLLOW ?? 0;
  try {
    const realParent = await realpath(dirname(real));
    handle = await open(join(realParent, basename(real)), FS.O_RDONLY | noFollow);
    st = await handle.stat();
  } catch (err) {
    if (handle) {
      try { await handle.close(); } catch { /* 忽略 */ }
    }
    if (err?.code === 'ELOOP') {
      throw new DocsError('DOCS_BAD_PATH', '不接受符号链接：请传入当前工作区内的真实文件路径', {
        kind: KIND.PARAM,
        reason: REASON.PAYLOAD_SHAPE,
      });
    }
    throw new DocsError('DOCS_FILE_MISSING', '本地文件不存在或不可读', {
      kind: KIND.PARAM,
      reason: REASON.NOT_FOUND,
    });
  }
  try {
    if (!st.isFile()) {
      throw new DocsError('DOCS_NOT_A_FILE', 'filePath 指向的不是普通文件', {
        kind: KIND.PARAM,
        reason: REASON.PAYLOAD_SHAPE,
      });
    }
    if (st.size > maxBytes) {
      throw new DocsError(
        'DOCS_TOO_LARGE',
        `文件 ${(st.size / 1024 / 1024).toFixed(1)}MB 超过单次上传上限 ${Math.floor(maxBytes / 1024 / 1024)}MB；` +
          '分块上传尚未支持，请先在本地压缩或拆分',
        { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { bytes: st.size } },
      );
    }
    // 从同一句柄读取；边读边算 sha256，同时取前 256 KiB 作正文快照。
    const chunks = [];
    const hash = createHash('sha256');
    let offset = 0;
    const snapshotChunks = [];
    let snapshotLen = 0;
    for (;;) {
      signal?.throwIfAborted();
      const { bytesRead, buffer } = await handle.read(Buffer.allocUnsafe(64 * 1024), 0, 64 * 1024, offset);
      if (bytesRead === 0) break;
      const part = buffer.subarray(0, bytesRead);
      chunks.push(Buffer.from(part));
      hash.update(part);
      if (snapshotLen < CONTENT_SNAPSHOT_BYTES) {
        const take = part.subarray(0, CONTENT_SNAPSHOT_BYTES - snapshotLen);
        snapshotChunks.push(Buffer.from(take));
        snapshotLen += take.byteLength;
      }
      offset += bytesRead;
      if (offset > maxBytes) {
        throw new DocsError(
          'DOCS_TOO_LARGE',
          `文件超过单次上传上限 ${Math.floor(maxBytes / 1024 / 1024)}MB；分块上传尚未支持，请先在本地压缩或拆分`,
          { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { bytes: offset } },
        );
      }
    }
    const bytes = Buffer.concat(chunks, offset);
    const sha256 = hash.digest('hex');
    let content = null;
    const prefix = Buffer.concat(snapshotChunks, snapshotLen);
    if (!looksBinary(prefix)) {
      content = {
        text: prefix.toString('utf8'),
        truncated: st.size > CONTENT_SNAPSHOT_BYTES,
        binary: false,
      };
    } else {
      content = { text: '', truncated: st.size > CONTENT_SNAPSHOT_BYTES, binary: true };
    }
    return {
      bytes,
      size: bytes.byteLength,
      name: safeFileName(basename(real), 'upload'),
      sha256,
      relPath: rel.split(sep).join('/'),
      content,
    };
  } finally {
    try { await handle.close(); } catch { /* 忽略 */ }
  }
}

export function buildDocsTools(deps) {
  return buildDocsActions(deps).tools;
}

/**
 * @param {{
 *   kso: object,
 *   broker: { status: Function },
 *   baselines?: { get: Function, set: Function } | null,
 *   config: object,
 *   logger?: Function,
 *   openUpload?: Function,
 * }} deps
 */
export function buildDocsActions({ kso, broker, baselines = null, config, logger, openUpload }) {
  const log = logger ?? (() => {});

  /**
   * 冲突决策令牌。**进程内**签发与校验：换一个 DSH 进程就不该继承上一个进程里
   * 「用户选了覆盖」这个决定，所以密钥不落盘、也不走配置。
   */
  const decisions = createDecisionTokens();

  /**
   * list 需要 driveId，但模型不该关心它——从**盘列表**取一次并缓存进程内。
   *
   * 早期版本从 `whoami` 的返回里拿 `driveId`，那是个不存在的字段：`/v7` 用户接口
   * 不返回盘 id。取空之后请求会变成 `/v7/drives//files/0/children`，表现为"盘不存在"。
   */
  let cachedDriveId = '';
  let cachedDriveIdEpoch = -1;

  /** 当前授权会话版本（切号/断开后递增）；拿不到时按 0，缓存仍按原有 TTL 行为。 */
  async function currentEpoch() {
    try {
      if (typeof broker?.epoch === 'function') {
        const value = await broker.epoch();
        if (Number.isFinite(value)) return value;
      }
    } catch {
      // epoch 只是缓存优化，读不到不影响功能
    }
    return 0;
  }

  /** 授权会话变了就让账号相关缓存（盘 id、当前用户）整体失效，避免沿用上一个账号的结果。 */
  async function syncCacheEpoch() {
    const epoch = await currentEpoch();
    if (epoch !== cachedDriveIdEpoch) {
      cachedDriveId = '';
      selfCache = { at: 0, value: null };
      cachedDriveIdEpoch = epoch;
    }
  }

  async function driveIdOf(explicit, client = kso) {
    if (typeof explicit === 'string' && explicit !== '') return explicit;
    await syncCacheEpoch();
    if (cachedDriveId !== '') return cachedDriveId;
    let drives;
    try {
      drives = await client.listDrives({ pageSize: 100 });
    } catch (err) {
      // 盘列表是官方文档里唯一给出 drive_id 的入口，而它对**用户授权**也要求
      // `kso.drive.readwrite`（文档「获取已授权的盘列表」）。只读 scope 下这里会 403，
      // 报成「没有权限」用户无从下手，所以把「要开哪个权限」直接写进文案。
      if (err?.reason === REASON.PERMISSION_DENIED) {
        throw new DocsError(
          'DOCS_DRIVE_FORBIDDEN',
          '没有权限读取云盘列表：请在开发者后台为用户授权勾选「KSO-管理驱动盘」kso.drive.readwrite，' +
            '并在插件 scopes 中加上它，然后重新登录',
          { kind: KIND.PERMISSION, reason: REASON.PERMISSION_DENIED },
        );
      }
      throw err;
    }
    const first = Array.isArray(drives.items) ? drives.items[0] : null;
    if (!first || first.id === '') {
      throw new DocsError('DOCS_NO_DRIVE', '账号没有可访问的云盘，请联系管理员', {
        kind: KIND.PERMISSION,
        reason: REASON.PERMISSION_DENIED,
      });
    }
    cachedDriveId = first.id;
    return cachedDriveId;
  }

  /**
   * 当前用户，只用于判断「这一版是不是我改的」。
   *
   * 60 秒缓存：一次上传要列目录、取版本、比对三处，每次都问一遍 whoami 等于
   * 白多三次往返。失败返回 `null` 而不是抛——拿不到身份时判定会退到 `unknown`，
   * 上传本身不该因此失败。
   *
   * **姓名只在本进程内存里做比对，不进返回值、不进日志。**
   */
  let selfCache = { at: 0, value: null };
  async function selfIdentity(client) {
    await syncCacheEpoch();
    const now = Date.now();
    if (now - selfCache.at < 60_000) return selfCache.value;
    try {
      const me = await client.whoami();
      selfCache = { at: now, value: { id: me.id ?? '', name: me.name ?? '' } };
    } catch (err) {
      log('docs.upload.self_unavailable', { reason: err?.reason ?? 'UNKNOWN' });
      selfCache = { at: now, value: null };
    }
    return selfCache.value;
  }

  /**
   * 在目标目录里找同名文件（V0.5：search 优先，目录翻页回退）。
   *
   * 优先 `GET /v7/files/search` 按文件名**精确**查询（type=file_name，带 parentId 限定；
   * 实例不支持目录限定时在结果里按 parentId 再过滤）。这是一次查询，不受目录条目数
   * 与翻页上限影响。只有 search 不可用/无权限/异常时才回退目录翻页（最多 5 页）。
   *
   * 大小写不敏感：KSO 多数部署下同目录不允许仅大小写不同的两个文件，按精确相等
   * 判断会「以为没有冲突，传上去才发现被改名成 (1)」。
   *
   * @returns {{ existing: object|null, names: string[], truncated: boolean, via: 'search'|'listing' }}
   */
  async function findExisting(client, { driveId, parentId, fileName }, { scopedListing = false } = {}) {
    const target = fileName.trim().toLowerCase();

    if (!scopedListing && typeof client.search === 'function') {
      try {
        const out = await client.search({
          keyword: fileName,
          type: 'file_name',
          pageSize: 100,
          parentId,
        });
        const items = Array.isArray(out?.items) ? out.items : [];
        // 若 search 结果带 parentId 且实例未按 parentId 限定，这里再过滤一次。
        const inScope = items.filter((item) => {
          if (item.isDir === true || item.name.trim().toLowerCase() !== target) return false;
          const itemParent = String(item.parentId ?? '');
          // 结果没给 parentId 时无法过滤，接受（search 已是按目录限定的近似）。
          return itemParent === '' || itemParent === String(parentId);
        });
        const existing = inScope[0] ?? null;
        return {
          existing,
          names: items.filter((item) => item.isDir !== true).map((item) => item.name),
          // search 分页本身不触发"翻页上限截断"语义；同名检测是精确查询，不阻断上传。
          truncated: false,
          via: 'search',
        };
      } catch (err) {
        // search 不可用/无权限：回退目录翻页，并把降级记进日志。
        log('docs.upload.search_fallback', { reason: err?.reason ?? 'UNKNOWN' });
      }
    }

    const listing = await client.listAllChildren({ driveId, parentId, maxPages: 5 });
    const existing = listing.items.find(
      (item) => item.isDir !== true && item.name.trim().toLowerCase() === target,
    ) ?? null;
    return {
      existing,
      names: listing.items.filter((item) => item.isDir !== true).map((item) => item.name),
      truncated: listing.truncated === true,
      via: 'listing',
    };
  }

  /**
   * 收集「这份同名文件到底怎么了」的证据。
   *
   * 三条信息缺一不可：
   *   - 版本列表 → 有几个版本、最新版是谁改的（回答"别人改过吗"）
   *   - 本地基线 → 我下载时它是第几版（回答"是在我之后改的吗"）
   *   - 当前用户 → 最新版是不是我自己改的
   *
   * 任何一条拿不到都不报错，只让判定降级为 `unknown`。**降级不等于安全**，
   * 所以文案里会明确写"无法确认"。
   */
  async function inspectExisting(client, { driveId, existing }) {
    const self = await selfIdentity(client);
    let versions = [];
    let versionsAvailable = true;
    try {
      const out = await client.versions({ driveId, fileId: existing.id });
      versionsAvailable = out.ok === true;
      if (versionsAvailable) versions = normalizeVersions(out.payload, { formatTime });
    } catch (err) {
      versionsAvailable = false;
      log('docs.upload.versions_failed', { reason: err?.reason ?? 'UNKNOWN' });
    }
    let baseline = null;
    if (baselines) {
      try {
        baseline = await baselines.get(existing.id);
      } catch (err) {
        log('docs.upload.baseline_unavailable', { reason: err?.reason ?? 'UNKNOWN' });
      }
    }
    const verdict = classifyConflict({ existing, versions, baseline, self, versionsAvailable });
    return { verdict, versions, baseline, versionsAvailable };
  }

  /**
   * 三步上传，字段严格按官方《文件传输》三篇接口文档：
   *   ① request_upload → 上传标识 + store_request（往哪投、用什么方法、带什么头）
   *   ② 投递实体文件   → 从响应头取回传凭据（`store_response_keys.header_keys`）
   *   ③ commit_upload  → 回传 `{ id, store_response }`，文件这时才落地
   *
   * `updateFileId` 是「覆盖已有文件」的正路：官方对 `file_id` 的说明是"更新上传时指定
   * 文件id"。`onNameConflict: 'overwrite'` 是另一条路（同名覆盖），两条一起给最稳。
   */
  async function doUpload(client, {
    driveId, parentId, fileName, bytes, onNameConflict, updateFileId = '', expectedSha256 = '',
  }) {
    // 投递前先按令牌绑定的指纹复算一次：bytes 来自已核验的单句柄，若仍与令牌不符，
    // 说明预检与执行之间文件变了，带着旧证据写入是不安全的。
    const actualSha256 = createHash('sha256').update(bytes).digest('hex');
    if (expectedSha256 !== '' && actualSha256 !== expectedSha256) {
      log('docs.upload.input_changed', { reason: 'sha256' });
      throw new DocsError(
        'DOCS_CONFLICT_STALE',
        '本地文件在你确认期间发生了变化，未执行上传，请重新发起一次上传',
        { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { changed: 'sha256' } },
      );
    }

    let info;
    try {
      info = await client.requestUpload({
        driveId,
        parentId,
        name: fileName,
        size: bytes.byteLength,
        onNameConflict: onNameConflict ?? '',
        updateFileId: updateFileId ?? '',
        // 可选字段，带上让服务端做完整性校验（与「秒传」的 hash 口径一致）。
        sha256: actualSha256,
      });
    } catch (err) {
      // `400008007 文件名冲突`：预检截断或并发新出现同名。V0.5 不在这里下结论，
      // 抛专用信号交给 execute 层做**定向反查**（按名查回元信息）并生成新令牌；
      // 反查不可用时才由 execute 报 DOCS_UPLOAD_CONFLICT。
      if (Number(err?.detail?.ksoCode) === 400008007) {
        const signal = new DocsError(
          'DOCS_UPLOAD_NAME_CONFLICT',
          '服务端报告同名冲突（400008007）',
          { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { ksoCode: 400008007 } },
        );
        throw signal;
      }
      throw err;
    }

    // 官方 `store_response_keys` 同时有 `header_keys` 与 `body_keys`，但本客户端只从
    // 响应头取回传值：`body_keys` 的取值格式（XML/JSON/包头）尚未核验，贸然解析可能把
    // 凭据读成空。若实例只给了 body_keys，在这里明确报不支持，而不是让 commit 收到空数组后
    // 报一个看不懂的 400。
    if (
      info.responseKeys.headerKeys.length === 0
      && info.responseKeys.bodyKeys.length > 0
    ) {
      throw new DocsError(
        'DOCS_UPLOAD_UNSUPPORTED',
        `该实例只签发了响应体回传凭据（${info.responseKeys.bodyKeys.join(', ')}），本客户端暂只支持响应头凭据（header_keys）`,
        { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { tool: 'upload' } },
      );
    }

    const put = await client.putObject(
      {
        method: info.method,
        url: info.url,
        headers: info.headers,
        fields: info.fields,
        fileField: info.fileField,
      },
      bytes,
      { contentType: contentTypeOf(fileName), fileName, responseKeys: info.responseKeys },
    );

    // 官方要求把投递响应里的回传值原样回传。一个都没拿到时 commit 必然失败——
    // 与其让服务端回一个看不懂的 400，不如在这里说清「实例没签发凭据」。
    if (info.responseKeys.headerKeys.length > 0 && put.storeResponse.length === 0) {
      throw new DocsError(
        'DOCS_UPLOAD_UNSUPPORTED',
        `文件已投递，但存储端没有返回回传凭据（${info.responseKeys.headerKeys.join(', ')}），无法完成提交`,
        { kind: KIND.NETWORK, reason: REASON.PAYLOAD_SHAPE, detail: { tool: 'upload' } },
      );
    }

    // 投递完成后、commit 之前再复算一次：与令牌绑定值不一致就中止，绝不带旧证据
    // 让服务端落地。这一步是"投递期间边发边复算"在内存字节模型下的等价实现。
    if (expectedSha256 !== '' && createHash('sha256').update(bytes).digest('hex') !== expectedSha256) {
      log('docs.upload.input_changed', { reason: 'sha256' });
      throw new DocsError(
        'DOCS_CONFLICT_STALE',
        '上传过程中本地文件内容发生变化，未提交，请重新发起一次上传',
        { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { changed: 'sha256' } },
      );
    }

    const committed = await client.commitUpload({
      driveId,
      parentId,
      uploadId: info.uploadId,
      storeResponse: put.storeResponse,
    });
    log('docs.upload.done', {
      bytes: bytes.byteLength,
      overwrite: onNameConflict === 'overwrite',
      updateFileId: updateFileId !== '',
      // 只记 key 名，用于校准"这个实例的 store_request 长什么样"，不含值。
      requestKeys: (info.raw?.keys ?? []).join(','),
    });
    return committed;
  }

  /** 写下载基线。失败不影响主流程——基线是增强，不是前提。 */
  async function recordBaseline(fileId, data) {
    if (!baselines || !fileId) return;
    try {
      await baselines.set(fileId, data);
    } catch (err) {
      log('docs.baseline.write_failed', { reason: err?.reason ?? 'UNKNOWN' });
    }
  }

  /**
   * 列表/搜索返回的每一条都必须带链接（`url`，即 KSO 的 `link_url` 分享/打开链接）。
   *
   * 有些接口（尤其搜索）不直接回 `link_url`，这时按 file id 补查一次 `meta`。
   * 并发限制 4，单个补查失败只留日志、不影响其它条目——宁缺一条链接，不把整张列表打崩。
   */
  async function hydrateLinks(items, { driveId = '' } = {}) {
    // `shared === false` 是服务端明确告知「未开启分享」，补查 meta 也拿不到链接，
    // 直接留痕跳过，省掉一批注定落空的请求。
    for (const item of items) {
      if (item && item.shared === false) {
        log('docs.link.hydrate_skipped', { fileId: item.id, isDir: item.isDir === true, reason: 'not_shared' });
      }
    }
    const missing = items.filter((item) => item && item.id && !item.url && item.shared !== false);
    if (missing.length === 0 || typeof kso.meta !== 'function') return items;
    // 官方 meta 路径要求 drive_id；`/v7/files/{id}/meta` 这个无盘兜底在私有化上并不存在，
    // 缺盘 id 时先查一次盘列表，拿不到就跳过补查并留痕，别打注定 404 的请求。
    let fallbackDrive = driveId;
    if (fallbackDrive === '' && missing.some((item) => !item.driveId)) {
      try {
        fallbackDrive = await driveIdOf();
      } catch {
        fallbackDrive = '';
      }
    }
    let cursor = 0;
    const worker = async () => {
      while (cursor < missing.length) {
        const item = missing[cursor];
        cursor += 1;
        const targetDrive = item.driveId || fallbackDrive;
        if (targetDrive === '') {
          log('docs.link.hydrate_skipped', { fileId: item.id, isDir: item.isDir === true, reason: 'no_drive_id' });
          continue;
        }
        try {
          const detail = await kso.meta({ driveId: targetDrive, fileId: item.id });
          if (detail?.url) item.url = detail.url;
          if (detail?.name && !item.name) item.name = detail.name;
          if (!item.url) {
            log('docs.link.hydrate_missing', { fileId: item.id, isDir: item.isDir === true, reason: 'meta_without_link' });
          }
        } catch (err) {
          log('docs.link.hydrate_failed', { fileId: item.id, isDir: item.isDir === true, reason: err?.reason ?? 'UNKNOWN' });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, missing.length) }, worker));
    return items;
  }

  /**
   * 上传成功后拿回「文档名称 + 分享/打开链接」。
   *
   * commit 响应里的文件对象未必带 `link_url`（部分私有化版本只回 id/version）；
   * 缺链接就补查一次 meta，仍拿不到时返回空串而不是编一个打不开的地址。
   */
  async function uploadedInfo(client, committed, { driveId, fileName }) {
    const fileId = String(committed?.fileId || committed?.item?.id || '');
    let item = committed?.item && typeof committed.item === 'object' ? committed.item : null;
    if (fileId && (!item || !item.url) && typeof client.meta === 'function') {
      try {
        item = await client.meta({ driveId, fileId });
      } catch (err) {
        log('docs.upload.link_failed', { fileId, reason: err?.reason ?? 'UNKNOWN' });
      }
    }
    return {
      fileName: String(item?.name || fileName || ''),
      url: String(item?.url || ''),
      revision: String(item?.revision ?? ''),
    };
  }

  /** 上传 403 时把「缺哪个 scope、怎么修」写清楚，不要把用户引去查网络。 */
  async function uploadPermissionError(err) {
    let scope = '';
    try {
      const status = await (broker?.status?.() ?? Promise.resolve(null));
      scope = String(status?.scope ?? '');
    } catch {
      // scope 只是辅助信息
    }
    return new DocsError(
      'DOCS_UPLOAD_FORBIDDEN',
      '没有上传权限：请在开发者后台为应用与用户勾选「查询和管理文件」kso.file.readwrite，'
        + '审批通过后在本机重新授权云文档'
        + (scope !== '' ? `（当前授权 scope：${scope}）` : '（当前授权 scope 为空，请重新授权以获取新 scope）'),
      {
        kind: KIND.PERMISSION,
        reason: REASON.PERMISSION_DENIED,
        status: err?.status ?? 403,
        detail: { ksoCode: err?.detail?.ksoCode, tool: 'upload' },
      },
    );
  }

  const uploadMaxBytes = Number(config?.uploadMaxBytes) > 0
    ? Number(config.uploadMaxBytes)
    : 100 * 1024 * 1024;

  const tools = [
    {
      name: 'forge_docs_whoami',
      description:
        'Read the current cloud docs account: whether the session is still valid, the account name, and granted scopes. Use it before other calls when the user asks about connection state.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => {
          if (value?.ok === false) {
            // 认证类错误统一换成带入口的引导文案，避免底层旧文案只写「请先登录」。
            const notLoggedIn = value.code === 'DOCS_NOT_LOGGED_IN' || value.reason === 'NOT_LOGGED_IN';
            const needReauth = value.code === 'DOCS_NEED_REAUTH' || value.reason === 'NEED_REAUTH';
            const code = notLoggedIn ? 'DOCS_NOT_LOGGED_IN' : needReauth ? 'DOCS_NEED_REAUTH' : value.code;
            const reason = notLoggedIn ? 'NOT_LOGGED_IN' : needReauth ? 'NEED_REAUTH' : value.reason;
            const message = notLoggedIn ? `尚未连接云文档，${LOGIN_GUIDANCE}`
              : needReauth ? `云文档授权已失效，${REAUTH_GUIDANCE}`
                : value.message;
            return { kind: 'doc-error', code, reason, message };
          }
          const status = value?.status ?? {};
          // 首次登录 / 授权失效时也要出对话卡片，客户端才能在错误行就地给「云文档授权」按钮；
          // 否则模型只回一句纯文本，用户得自己翻到设置页。
          if (status.connected !== true) {
            const needReauth = status.state === 'expired' || status.state === 'mismatch';
            return {
              kind: 'doc-error',
              code: needReauth ? 'DOCS_NEED_REAUTH' : 'DOCS_NOT_LOGGED_IN',
              reason: needReauth ? 'NEED_REAUTH' : 'NOT_LOGGED_IN',
              message: needReauth ? `云文档授权已失效，${REAUTH_GUIDANCE}` : `尚未连接云文档，${LOGIN_GUIDANCE}`,
            };
          }
          return {
            kind: 'doc-account',
            connected: true,
            state: String(status.state ?? 'connected'),
            // 卡片进会话日志，所以只放绑定状态与脱敏账号，不放姓名。
            binding: String(value?.binding ?? status.binding ?? 'unverified'),
            account: String(status.account ?? ''),
            scope: String(status.scope ?? ''),
          };
        },
      },
      async execute() {
        try {
          const [me, status] = await Promise.all([kso.whoami(), broker.status()]);
          // 顺手把实名回写进 grant：设置页读的是 store，不写回去就永远显示"—"，
          // 尤其是登录链路修好之前授权的那批老记录。失败不影响本次返回。
          if (me.name || me.id) {
            try {
              await broker.patchIdentity({
                ...(me.name ? { userName: me.name } : {}),
                ...(me.id ? { userId: me.id } : {}),
              });
            } catch {
              // 只读工具不该因为写缓存失败而报错
            }
          }
          // 换票响应可能不带 scope；状态里为空时退回本次授权请求的 scope 列表。
          const scopeText = String(
            status.scope
            || (Array.isArray(me.scopes) && me.scopes.length > 0 ? me.scopes.join(',') : '')
            || (Array.isArray(config?.scopes) ? config.scopes.join(',') : ''),
          );
          return {
            ok: true,
            identitySource: 'users/current',
            /*
             * 身份只给「核验到什么程度」，不给姓名与工号原文。
             * 工具返回值会进模型上下文与会话日志——issue #260 的边界是「身份不含 PII」，
             * 姓名显然不行，工号比不透明 subject 更能定位到人，也不行。
             * 需要显示给人看的脱敏值走 `status.account`（`***86`），由界面渲染。
             */
            binding: status.binding ?? 'unverified',
            status: {
              connected: status.connected,
              state: status.state,
              binding: status.binding ?? 'unverified',
              account: status.exUserIdMasked ?? '',
              scope: scopeText,
              expiresAt: status.expiresAt,
            },
            companyId: me.companyId,
            scopes: me.scopes,
            expiresAt: status.expiresAt,
          };
        } catch (err) {
          // 有些私有化版本没有 `/v7` 用户接口（404），但盘接口是通的。这时把
          // 个人盘的归属人当身份用，并显式标注 identitySource，别让一句「读取失败」
          // 冒充「没登录」——那会把人引到重新授权上去，越走越远。
          if (Number(err?.status) === 404) {
            try {
              const drives = await kso.listDrives({ pageSize: 10 });
              const personal = drives.items.find((item) => item.alloteeType === 'user') ?? drives.items[0];
              const status = await broker.status();
              log('docs.whoami.degraded', { via: 'drives' });
              return {
                ok: true,
                identitySource: 'drives',
                degraded: true,
                note: '该实例没有 /v7 用户接口，身份取自个人盘的归属人',
                // 这条路径拿不到工号，绑定最多是 tagged；如实标出来，别冒充 verified。
                binding: status.binding ?? 'unverified',
                status: {
                  connected: status.connected,
                  state: status.state,
                  binding: status.binding ?? 'unverified',
                  scope: String(status.scope || (Array.isArray(config?.scopes) ? config.scopes.join(',') : '')),
                  expiresAt: status.expiresAt,
                },
                driveId: personal?.id ?? '',
                driveName: personal?.name ?? '',
                scopes: [],
                expiresAt: status.expiresAt,
              };
            } catch (fallbackErr) {
              log('docs.tool.failed', { tool: 'whoami', reason: fallbackErr?.reason });
              return toEnvelope('forge_docs_whoami', fallbackErr);
            }
          }
          log('docs.tool.failed', { tool: 'whoami', reason: err?.reason });
          return toEnvelope('forge_docs_whoami', err);
        }
      },
    },

    {
      name: 'forge_docs_list',
      description:
        'List entries in one folder. Read-only. parentId: folder id ("0" = drive root). Returns items '
        + '(id, name, size, mtime, shared, url=link_url, driveId) and nextCursor. Use item driveId '
        + 'for meta/download/list. Always show each name with its exact '
        + 'url verbatim; never omit links; if shared is false show "未开启分享", never invent a link.',
      parameters: {
        type: 'object',
        properties: {
          parentId: { type: 'string', description: 'Folder id; "0" = drive root.' },
          driveId: { type: 'string', description: 'Drive id; omit for default.' },
          limit: { type: 'number', description: 'Max entries (1-200); default 30.' },
          cursor: { type: 'string', description: 'Opaque paging cursor.' },
          fields: {
            type: 'array',
            items: { type: 'string', enum: ['path', 'driveId', 'owner', 'revision'] },
            description: 'Extra fields.',
          },
        },
        required: [],
        additionalProperties: false,
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (args, value) => listMeta(value, args?.parentId ?? '0'),
      },
      async execute(args) {
        const parentId = typeof args?.parentId === 'string' && args.parentId !== '' ? args.parentId : '0';
        const limit = Math.min(Math.max(Number(args?.limit ?? 30) || 30, 1), 200);
        try {
          const driveId = await driveIdOf(args?.driveId);
          const out = await kso.listChildren({
            driveId,
            parentId,
            pageSize: limit,
            pageToken: args?.cursor ?? '',
          });
          await hydrateLinks(out.items, { driveId });
          // 列目录时已知整页都属于所选盘：补到每一项，后续列子目录或 meta/download 不丢定位。
          for (const item of out.items) {
            if (item && !item.driveId) item.driveId = driveId;
          }
          return { ok: true, parentId, ...out, items: projectItems(out.items, args?.fields) };
        } catch (err) {
          log('docs.tool.failed', { tool: 'list', reason: err?.reason });
          return toEnvelope('forge_docs_list', err);
        }
      },
    },

    {
      name: 'forge_docs_search',
      description:
        'Full-text search cloud docs by keyword. Read-only. scope: all (default), file_name, content. '
        + 'Returns items (id, name, size, mtime, shared, url=link_url, driveId) and nextCursor. '
        + 'Results may span drives; use item driveId. Always show each name '
        + 'with its exact url verbatim; never omit links; if shared is false show "未开启分享", never invent a link.',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: 'Non-empty keyword.' },
          limit: { type: 'number', description: 'Max results (1-100); default 10.' },
          scope: {
            type: 'string',
            enum: ['all', 'file_name', 'content'],
            description: 'all (default), file_name, or content.',
          },
          cursor: { type: 'string', description: 'Opaque paging cursor.' },
          fields: {
            type: 'array',
            items: { type: 'string', enum: ['path', 'driveId', 'owner', 'revision'] },
            description: 'Extra fields.',
          },
        },
        required: ['keyword'],
        additionalProperties: false,
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (args, value) => listMeta(value, args?.keyword),
      },
      async execute(args) {
        const keyword = typeof args?.keyword === 'string' ? args.keyword.trim() : '';
        if (keyword === '') {
          return toEnvelope(
            'forge_docs_search',
            new DocsError('DOCS_BAD_KEYWORD', '搜索关键词不能为空', {
              kind: KIND.PARAM,
              reason: REASON.PAYLOAD_SHAPE,
            }),
          );
        }
        const limit = Math.min(Math.max(Number(args?.limit ?? 10) || 10, 1), 100);
        const scope = ['all', 'file_name', 'content'].includes(args?.scope) ? args.scope : 'all';
        try {
          const out = await kso.search({
            keyword,
            type: scope,
            pageSize: limit,
            pageToken: args?.cursor ?? '',
          });
          let fallbackDrive = '';
          if (out.items.some((item) => item && item.id && !item.url && !item.driveId)) {
            try {
              fallbackDrive = await driveIdOf();
            } catch {
              // 补查失败不阻塞搜索本身
            }
          }
          await hydrateLinks(out.items, { driveId: fallbackDrive });
          return { ok: true, keyword, scope, ...out, items: projectItems(out.items, args?.fields) };
        } catch (err) {
          log('docs.tool.failed', { tool: 'search', reason: err?.reason });
          return toEnvelope('forge_docs_search', err);
        }
      },
    },

    {
      name: 'forge_docs_meta',
      description:
        'Read metadata for one cloud doc by file id: name, size, mtime, owner, path and revision. Read-only.',
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'File id from a list or search result.' },
          driveId: { type: 'string', description: 'Drive id. Omit to use the default drive.' },
        },
        required: ['fileId'],
        additionalProperties: false,
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => {
          if (value?.ok === false) {
            return { kind: 'doc-error', code: value.code, reason: value.reason, message: value.message };
          }
          const item = value?.item ?? {};
          return {
            kind: 'doc-meta',
            id: String(item.id ?? ''),
            name: String(item.name ?? ''),
            size: Number(item.size ?? 0),
            mtime: String(item.mtime ?? ''),
            owner: String(item.owner ?? ''),
            path: String(item.path ?? ''),
            revision: String(item.revision ?? ''),
            shared: item.shared === true ? true : item.shared === false ? false : null,
            url: String(item.url ?? ''),
          };
        },
      },
      async execute(args) {
        const fileId = typeof args?.fileId === 'string' ? args.fileId.trim() : '';
        if (fileId === '') {
          return toEnvelope(
            'forge_docs_meta',
            new DocsError('DOCS_BAD_PARAM', 'fileId 不能为空', { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE }),
          );
        }
        try {
          // 官方的 meta 路径是 /v7/drives/{drive_id}/files/{file_id}/meta，drive_id 必填。
          // 早期实现留了一条 /v7/files/<id>/meta 的「兜底」，那个端点不存在，兜底只会
          // 把「缺盘」伪装成 404「文档不存在」。所以这里先把 driveId 解析出来。
          const driveId = await driveIdOf(args?.driveId);
          const item = await kso.meta({ driveId, fileId });
          return { ok: true, item };
        } catch (err) {
          log('docs.tool.failed', { tool: 'meta', reason: err?.reason });
          return toEnvelope('forge_docs_meta', err);
        }
      },
    },

    {
      name: 'forge_docs_download',
      description:
        'Download one cloud doc to a local folder. Read-only on the cloud side. Returns the saved path, byte size and sha256. Never overwrites an existing file.',
      parameters: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'File id to download.' },
          destDir: {
            type: 'string',
            description: 'Absolute local folder to save into. Defaults to ~/Downloads when writable.',
          },
          driveId: { type: 'string', description: 'Drive id. Omit to use the default drive.' },
        },
        required: ['fileId'],
        additionalProperties: false,
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => {
          if (value?.ok === false) {
            return { kind: 'doc-error', code: value.code, reason: value.reason, message: value.message };
          }
          return {
            kind: 'doc-download',
            name: String(value.fileName ?? ''),
            bytes: Number(value.bytes ?? 0),
            sha256: String(value.sha256 ?? ''),
            filePath: String(value.filePath ?? ''),
          };
        },
      },
      async execute(args) {
        const fileId = typeof args?.fileId === 'string' ? args.fileId.trim() : '';
        if (fileId === '') {
          return toEnvelope(
            'forge_docs_download',
            new DocsError('DOCS_BAD_PARAM', 'fileId 不能为空', { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE }),
          );
        }
        try {
          const dir = await resolveDestDir(args?.destDir);
          const driveId = await driveIdOf(args?.driveId);
          const remote = await kso.download({ driveId, fileId });
          const { bytes, sha256 } = await kso.fetchBytes(remote.url, { tool: 'download' });
          const fileName = safeFileName(remote.name, fileId);
          const filePath = await uniquePath(dir, fileName);
          await writeFile(filePath, bytes, { mode: 0o600 });

          /*
           * 记下载基线：上传时判断「下载之后有没有被改过」全靠它。
           *
           * 版本号要多问一次 `meta` 才有，这一步失败就只记哈希与时间——那种情况下
           * 上传判定会退到 `unknown`（提示「无法确认」），而不是假装「没变过」。
           */
          let revision = '';
          let mtime = '';
          try {
            const item = await kso.meta({ driveId, fileId });
            revision = String(item.revision ?? '');
            mtime = String(item.mtime ?? '');
          } catch {
            // 取不到版本不影响下载本身
          }
          await recordBaseline(fileId, { version: revision, mtime, sha256 });

          log('docs.tool.downloaded', { bytes: bytes.byteLength, dir: dirname(filePath) });
          return {
            ok: true,
            fileName,
            filePath,
            bytes: bytes.byteLength,
            sha256,
            fileId,
            driveId,
            // 回给模型：它可以用这两个值向用户说明"你下载的是第几版"。
            baseVersion: revision,
            baseMtime: mtime,
          };
        } catch (err) {
          log('docs.tool.failed', { tool: 'download', reason: err?.reason });
          return toEnvelope('forge_docs_download', err);
        }
      },
    },

    {
      name: 'forge_docs_upload',
      description:
        'Upload a local file in two calls. Call 1 (without decisionToken): read-only pre-check, never writes; '
        + 'returns status "ready"/"conflict" plus a one-time decisionToken. Show conflict evidence to the user '
        + 'and let them choose; NEVER pick for them. Call 2 with resolution ("create"/"overwrite"/"copy") and '
        + 'that token to upload; returns fileName, fileId, url (share link) — always report name and link.',
      parameters: {
        type: 'object',
        properties: {
          filePath: {
            type: 'string',
            description: 'Absolute path of a regular local file inside the current workspace. Symlinks and protected files (.env, *.key) are refused.',
          },
          parentId: { type: 'string', description: 'Target folder id; "0" = drive root.' },
          driveId: { type: 'string', description: 'Drive id; omit for default.' },
          fileName: { type: 'string', description: 'Cloud name; defaults to local name.' },
          onConflict: {
            type: 'string',
            enum: ['ask', 'copy', 'overwrite'],
            description: 'Legacy pre-check hint; call 2 action is chosen by resolution.',
          },
          resolution: {
            type: 'string',
            enum: ['create', 'overwrite', 'copy'],
            description: 'Call 2 action: create (ready) or overwrite/copy (conflict). Requires decisionToken.',
          },
          decisionToken: {
            type: 'string',
            description: 'One-time token from call 1; binds target and local file fingerprint.',
          },
        },
        required: ['filePath'],
        additionalProperties: false,
      },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => {
          if (value?.ok === false) {
            return { kind: 'doc-error', code: value.code, reason: value.reason, message: value.message };
          }
          const conflict = value?.conflict ?? null;
          return {
            kind: 'doc-upload',
            status: String(value.status ?? ''),
            fileName: String(value.fileName ?? ''),
            bytes: Number(value.bytes ?? 0),
            mode: String(value.mode ?? ''),
            fileId: String(value.fileId ?? ''),
            url: String(value.url ?? ''),
            // 冲突卡片只要这几项就能讲清"发生了什么"，不放姓名。
            conflict: conflict
              ? {
                level: String(conflict.level ?? ''),
                message: String(conflict.message ?? ''),
                existingVersion: conflict.existingVersion ?? null,
                existingMtime: String(conflict.existingMtime ?? ''),
                versionCount: Number(conflict.versionCount ?? 0),
                existingFileId: String(conflict.existingFileId ?? ''),
              }
              : null,
          };
        },
      },
      execute(args, exec) {
        return upload(args, workspaceRootOf(exec), exec?.signal);
      },
    },
  ];

  async function upload(args, root, signal, { personal = false } = {}) {
    try {
      signal?.throwIfAborted();
      if (!openUpload) throw new DocsError('DOCS_IAM_REQUIRED', '请先登录企业账号', { kind: KIND.AUTH });
      const session = await openUpload(signal);
      const result = await transfer(session.client, args, root, signal, personal);
      session.check();
      return result;
    } catch (err) {
      if (signal?.aborted) {
        return toEnvelope('forge_docs_upload', new DocsError('DOCS_CANCELLED', '上传已取消'));
      }
      log('docs.tool.failed', { tool: 'upload', reason: err?.reason });
      const permissionDenied = err?.kind === KIND.PERMISSION
        || Number(err?.status) === 403
        || Number(err?.detail?.ksoCode) === 403000001;
      return toEnvelope(
        'forge_docs_upload',
        permissionDenied && !personal ? await uploadPermissionError(err) : err,
      );
    }
  }

  async function transfer(client, args, root, signal, personal) {
    const local = await readWorkspaceFile(args?.filePath, uploadMaxBytes, root, signal);
    const fileName = typeof args?.fileName === 'string' && args.fileName.trim() !== ''
      ? safeFileName(args.fileName.trim(), local.name)
      : local.name;
    const parentId = typeof args?.parentId === 'string' && args.parentId !== '' ? args.parentId : '0';
    let driveId;
    if (personal) {
      // Never silently publish a channel attachment into a shared drive.
      const drives = await client.listDrives({ pageSize: 100 });
      driveId = drives.items.find(item => item.alloteeType === 'user')?.id;
      if (!driveId) return { ok: false, code: 'DOCS_NO_DRIVE' };
    } else {
      driveId = await driveIdOf(args?.driveId, client);
    }

    // Both callers use the verified bytes and the link returned for that exact commit.
    async function commit(mode, { name = fileName, onNameConflict, updateFileId, extra } = {}) {
      const committed = await doUpload(client, {
        driveId, parentId, fileName: name, bytes: local.bytes, onNameConflict, updateFileId,
        expectedSha256: local.sha256,
      });
      await recordBaseline(committed.fileId, {
        version: committed.item?.revision ?? '', mtime: committed.item?.mtime ?? '', sha256: local.sha256,
      });
      const info = await uploadedInfo(client, committed, { driveId, fileName: name });
      return {
        ok: true, status: 'uploaded', mode,
        fileName: info.fileName || name, fileId: committed.fileId || updateFileId || '',
        url: info.url, revision: info.revision, bytes: local.size, parentId, driveId, ...extra,
      };
    }

    // Automatic delivery is create-only. The search API has no drive filter, so
    // check the selected personal drive directly and stop on an incomplete listing.
    if (personal) {
      const found = await findExisting(client, { driveId, parentId, fileName }, { scopedListing: true });
      if (found.existing) return { ok: true, status: 'conflict' };
      if (found.truncated) return { ok: false, code: 'DOCS_LISTING_TRUNCATED' };
      return commit('create', { onNameConflict: 'fail' });
    }

    const resolution = ['create', 'copy', 'overwrite'].includes(args?.resolution) ? args.resolution : '';
    /** 令牌载荷：远端目标 + 本地工作区相对路径/大小/sha256（V0.5 §5.2）。 */
    const baseToken = (existing, facts) => ({
      parentId,
      driveId,
      fileName,
      localPath: local.relPath,
      localSize: local.size,
      localSha256: local.sha256,
      existingFileId: existing ? String(existing.id) : null,
      existingVersion: facts?.existingVersion ?? null,
      existingMtime: facts?.existingMtime ?? '',
    });

    const decisionError = (code) => {
      const message = code === 'EXPIRED'
        ? '冲突提示已过期（超过 10 分钟），请重新发起一次上传以获取最新状态'
        : code === 'USED'
          ? '该决策令牌已经使用过，不能重复提交；请重新发起一次上传'
          : '决策令牌无效，请重新发起一次上传';
      return new DocsError(`DOCS_DECISION_${code}`, message, {
        kind: KIND.PARAM,
        reason: REASON.PAYLOAD_SHAPE,
      });
    };

    // ==================== 第一次调用：只读预检，绝不写远端 ====================
    // 无 resolution ⇒ 不调 request_upload、不触发 docs.file.upload 写裁决与审计。
    if (resolution === '') {
      const found = await findExisting(client, { driveId, parentId, fileName });
      if (!found.existing) {
        if (found.truncated) {
          log('docs.upload.listing_truncated', { parentId, via: found.via });
        }
        return {
          ok: true,
          status: 'ready',
          fileName,
          bytes: local.size,
          parentId,
          driveId,
          decisionToken: decisions.issue(baseToken(null, null)),
          ...(found.truncated ? { listingTruncated: true } : {}),
          next: 'Ask the user to confirm, then call forge_docs_upload again with '
            + 'resolution "create" and the same decisionToken to actually upload. Do not write on this pre-check call.',
        };
      }

      // 有同名：收集证据，返回 conflict + 令牌（首调仍一个字节都不写远端）。
      const { verdict, versions } = await inspectExisting(client, { driveId, existing: found.existing });
      const facts = verdict.facts;
      log('docs.upload.conflict', {
        level: verdict.level,
        versions: versions.length,
        truncated: found.truncated,
      });
      return {
        ok: true,
        status: 'conflict',
        fileName,
        bytes: local.size,
        parentId,
        driveId,
        decisionToken: decisions.issue(baseToken(found.existing, facts)),
        conflict: {
          level: verdict.level,
          message: describeConflict(verdict.level, facts),
          existingFileId: String(found.existing.id),
          existingVersion: facts.existingVersion ?? null,
          existingMtime: facts.existingMtime ?? '',
          versionCount: facts.versionCount ?? 0,
          baselineVersion: facts.baselineVersion ?? null,
          baselineMtime: facts.baselineMtime ?? '',
          recentVersions: versions.slice(-3).map((v) => ({ version: v.version, mtime: v.mtime })),
        },
        options: [
          {
            action: 'overwrite',
            label: '覆盖：在云端生成新版本，旧内容可从版本历史找回',
            risk: verdict.level === CONFLICT.OTHERS_AFTER_DOWNLOAD ? 'high' : 'medium',
          },
          {
            action: 'copy',
            label: `保留两者：新文件将命名为 ${suggestCopyName(fileName, found.names)}`,
            risk: 'none',
          },
        ],
        next: 'Ask the user which option they want, then call forge_docs_upload again with '
          + 'resolution ("overwrite" or "copy") and the same decisionToken. Do not pick for them.',
      };
    }

    // ==================== 第二次调用：带 resolution + decisionToken 才写 ====================
    // 实际写调用命中 tools/pre-execute 的 docs.file.upload 策略门；策略拒绝时
    // execute 根本不会被调用，令牌自然保持未消费。
    const verdict = decisions.verify(args?.decisionToken);
    if (verdict.ok !== true) throw decisionError(verdict.code);
    const token = verdict.payload;
    if (
      String(token.driveId ?? '') !== driveId
      || String(token.parentId) !== parentId
      || String(token.fileName) !== fileName
      || (token.localPath !== undefined && String(token.localPath) !== local.relPath)
    ) {
      throw new DocsError('DOCS_DECISION_SCOPE', '决策令牌与本次上传的目标不一致，请重新发起上传', {
        kind: KIND.PARAM,
        reason: REASON.PAYLOAD_SHAPE,
      });
    }
    // 本地指纹复查：预检后、确认前如果本地文件被改过，旧证据已失效。
    const localSame = localUnchanged(token, { size: local.size, sha256: local.sha256 });
    if (!localSame.ok) {
      log('docs.upload.input_changed', { reason: localSame.changed });
      throw new DocsError(
        'DOCS_CONFLICT_STALE',
        `本地文件在你确认期间发生了变化（${localSame.changed}），未执行上传，请重新发起一次上传`,
        { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { changed: localSame.changed } },
      );
    }
    // scope 与本地指纹都核对通过后才一次性消费令牌。
    const consumed = decisions.consume(args?.decisionToken);
    if (consumed.ok !== true) throw decisionError(consumed.code);

    // 远端复查：overwrite 目标必须仍在且未变；create/copy 靠服务端 fail 兜底。
    const check = await findExisting(client, { driveId, parentId, fileName });
    if (resolution === 'overwrite') {
      if (check.existing === null || String(check.existing.id) !== String(token.existingFileId)) {
        throw new DocsError('DOCS_CONFLICT_STALE', '目标文件在你确认期间已被删除或替换，请重新发起上传', {
          kind: KIND.PARAM,
          reason: REASON.PAYLOAD_SHAPE,
        });
      }
      const same = remoteUnchanged(token, check.existing);
      if (!same.ok) {
        throw new DocsError(
          'DOCS_CONFLICT_STALE',
          `目标文件在你确认期间又被修改了（${same.changed === 'version' ? '版本号' : '修改时间'}变了），请重新发起上传`,
          { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { changed: same.changed } },
        );
      }
    }

    try {
      if (resolution === 'copy') {
        return await commit('copy', {
          name: suggestCopyName(fileName, check.names), onNameConflict: 'rename', extra: { originalName: fileName },
        });
      }
      if (resolution === 'overwrite') {
        return await commit('overwrite', {
          onNameConflict: 'overwrite', updateFileId: token.existingFileId,
          extra: { note: '覆盖在云文档里等于生成新版本，旧内容仍可通过版本历史找回' },
        });
      }
      return await commit('create', { onNameConflict: 'fail' });
    } catch (err) {
      // 写入阶段 400008007：定向反查同名元信息，返回 conflict + 新令牌；
      // 反查不可用时才降级为 DOCS_UPLOAD_CONFLICT，不自动覆盖/改名/重试。
      if (Number(err?.detail?.ksoCode) !== 400008007) throw err;
      log('docs.upload.conflict', { level: 'server-400008007', via: 'reverse-lookup' });
      let reverse = null;
      try {
        const lookup = await findExisting(client, { driveId, parentId, fileName });
        reverse = lookup.existing ?? null;
      } catch (lookupErr) {
        log('docs.upload.reverse_lookup_failed', { reason: lookupErr?.reason ?? 'UNKNOWN' });
      }
      if (!reverse) {
        throw new DocsError(
          'DOCS_UPLOAD_CONFLICT',
          '服务端报告同名冲突，且无法反查该文件元信息，未做任何改动；请重新发起上传查看冲突证据',
          { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { ksoCode: 400008007 } },
        );
      }
      const reverseCheck = await inspectExisting(client, { driveId, existing: reverse });
      const rf = reverseCheck.verdict.facts;
      return {
        ok: true, status: 'conflict', fileName, bytes: local.size, parentId, driveId,
        decisionToken: decisions.issue(baseToken(reverse, rf)),
        conflict: {
          level: reverseCheck.verdict.level,
          message: describeConflict(reverseCheck.verdict.level, rf),
          existingFileId: String(reverse.id),
          existingVersion: rf.existingVersion ?? null,
          existingMtime: rf.existingMtime ?? '',
          versionCount: rf.versionCount ?? 0,
          recentVersions: reverseCheck.versions.slice(-3).map((v) => ({ version: v.version, mtime: v.mtime })),
        },
        options: [
          { action: 'overwrite', label: '覆盖：在云端生成新版本，旧内容可从版本历史找回', risk: 'medium' },
          { action: 'copy', label: `保留两者：新文件将命名为 ${suggestCopyName(fileName, [reverse.name])}`, risk: 'none' },
        ],
        next: 'The server found a same-name file. Ask the user, then call again with resolution and the new decisionToken.',
      };
    }
  }

  return { tools, upload };
}

/**
 * 供 `forge-policy` 登记 `docs.file.upload` 时作为 `exec.content` 正文快照来源（设计 §7.3）。
 *
 * 策略层在 `tools/pre-execute` 阶段调用它拿到待传文件的前 256 KiB 文本：
 *   - 复用与上传完全相同的**工作区边界 + O_NOFOLLOW 单句柄**读取，不另开一条宽松通道；
 *   - 文本文件返回 `{ text, binary: false, truncated }`，`text` 进内容闸扫描；
 *   - 二进制文件返回 `{ text: '', binary: true, truncated }`，策略按 binary-skipped 审计；
 *   - 读不到（边界拒绝/文件缺失）返回 `null`，策略按 `content:unreadable` 处理。
 *
 * 注意：这是"快照来源"，不替代策略自己的 9 条内容与流程规则；插件不重复判定，也不
 * 把正文写进工具返回值或日志（那会进会话日志，泄漏文件内容）。
 *
 * @param {string} filePath 待传文件绝对路径
 * @param {object} exec 工具执行上下文（含 agent.session.header.cwd）
 * @param {number} [maxBytes] 单次上传上限，默认 100 MiB
 * @returns {Promise<{text: string, binary: boolean, truncated: boolean}|null>}
 */
export async function contentSnapshotOf(filePath, exec, maxBytes = 100 * 1024 * 1024) {
  try {
    const local = await readLocalFile(filePath, maxBytes, exec);
    return local.content ?? null;
  } catch {
    return null;
  }
}

export { OUTPUT_SCHEMA, renderOutput, readLocalFile };
