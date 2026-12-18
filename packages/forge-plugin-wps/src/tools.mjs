/**
 * 面向模型的 5 个只读工具。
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

import { mkdir, writeFile, access, readFile, stat } from 'node:fs/promises';
import { constants as FS } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, resolve as resolvePath, extname } from 'node:path';
import { homedir } from 'node:os';

import { DocsError, KIND, REASON, toEnvelope } from './errors.mjs';
// 时间归一必须与列表用同一份实现：版本接口回的是 int64 秒，直接和 ISO 比会永远「不等」。
import { formatTime } from './kso-client.mjs';
import {
  CONFLICT,
  classifyConflict,
  createDecisionTokens,
  describeConflict,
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
 * @param {{
 *   kso: object,
 *   broker: { status: Function },
 *   baselines?: { get: Function, set: Function } | null,
 *   config: object,
 *   logger?: Function,
 * }} deps
 */
export function buildDocsTools({ kso, broker, baselines = null, config, logger }) {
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

  async function driveIdOf(explicit) {
    if (typeof explicit === 'string' && explicit !== '') return explicit;
    if (cachedDriveId !== '') return cachedDriveId;
    let drives;
    try {
      drives = await kso.listDrives({ pageSize: 100 });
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
  async function selfIdentity() {
    const now = Date.now();
    if (now - selfCache.at < 60_000) return selfCache.value;
    try {
      const me = await kso.whoami();
      selfCache = { at: now, value: { id: me.id ?? '', name: me.name ?? '' } };
    } catch (err) {
      log('docs.upload.self_unavailable', { reason: err?.reason ?? 'UNKNOWN' });
      selfCache = { at: now, value: null };
    }
    return selfCache.value;
  }

  /** 读本地待上传文件：必须是普通文件，且不超过上限。 */
  async function readLocalFile(filePath, maxBytes) {
    if (typeof filePath !== 'string' || filePath.trim() === '') {
      throw new DocsError('DOCS_BAD_PARAM', 'filePath 不能为空', {
        kind: KIND.PARAM,
        reason: REASON.PAYLOAD_SHAPE,
      });
    }
    const target = filePath.trim();
    if (!isAbsolute(target)) {
      throw new DocsError('DOCS_BAD_PATH', 'filePath 必须是绝对路径', {
        kind: KIND.PARAM,
        reason: REASON.PAYLOAD_SHAPE,
      });
    }
    let info;
    try {
      info = await stat(target);
    } catch {
      throw new DocsError('DOCS_FILE_MISSING', '本地文件不存在或不可读', {
        kind: KIND.PARAM,
        reason: REASON.NOT_FOUND,
      });
    }
    if (!info.isFile()) {
      throw new DocsError('DOCS_NOT_A_FILE', 'filePath 指向的不是普通文件', {
        kind: KIND.PARAM,
        reason: REASON.PAYLOAD_SHAPE,
      });
    }
    if (info.size > maxBytes) {
      throw new DocsError(
        'DOCS_TOO_LARGE',
        `文件 ${(info.size / 1024 / 1024).toFixed(1)}MB 超过单次上传上限 ${Math.floor(maxBytes / 1024 / 1024)}MB；` +
          '分块上传尚未支持，请先在本地压缩或拆分',
        { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { bytes: info.size } },
      );
    }
    const bytes = await readFile(target);
    return { bytes, size: bytes.byteLength, name: safeFileName(basename(target), 'upload') };
  }

  /**
   * 在目标目录里找同名文件。
   *
   * 大小写不敏感：KSO 多数部署下同目录不允许仅大小写不同的两个文件，按精确相等
   * 判断会「以为没有冲突，传上去才发现被改名成 (1)」。
   */
  async function findExisting({ driveId, parentId, fileName }) {
    const listing = await kso.listAllChildren({ driveId, parentId, maxPages: 5 });
    const target = fileName.trim().toLowerCase();
    const existing = listing.items.find(
      (item) => item.isDir !== true && item.name.trim().toLowerCase() === target,
    ) ?? null;
    return {
      existing,
      names: listing.items.filter((item) => item.isDir !== true).map((item) => item.name),
      truncated: listing.truncated === true,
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
  async function inspectExisting({ driveId, existing }) {
    const self = await selfIdentity();
    let versions = [];
    let versionsAvailable = true;
    try {
      const out = await kso.versions({ driveId, fileId: existing.id });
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
  async function doUpload({ driveId, parentId, fileName, bytes, onNameConflict, updateFileId = '' }) {
    let info;
    try {
      info = await kso.requestUpload({
        driveId,
        parentId,
        name: fileName,
        size: bytes.byteLength,
        onNameConflict: onNameConflict ?? '',
        updateFileId: updateFileId ?? '',
        // 可选字段，带上让服务端做完整性校验（与「秒传」的 hash 口径一致）。
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    } catch (err) {
      // `400008007 文件名冲突`：说明这个实例不认（或没收到）`on_name_conflict`。
      // 报成"冲突"而不是"内部错误"，用户才知道下一步该改成保留副本。
      if (Number(err?.detail?.ksoCode) === 400008007) {
        throw new DocsError(
          'DOCS_UPLOAD_CONFLICT',
          '服务端拒绝了同名上传（400008007）。该实例可能不支持覆盖，请改用「保留两者」创建副本',
          { kind: KIND.PARAM, reason: REASON.PAYLOAD_SHAPE, detail: { ksoCode: 400008007 } },
        );
      }
      throw err;
    }

    const put = await kso.putObject(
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

    const committed = await kso.commitUpload({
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
    const missing = items.filter((item) => item && item.id && !item.url);
    if (missing.length === 0 || typeof kso.meta !== 'function') return items;
    let cursor = 0;
    const worker = async () => {
      while (cursor < missing.length) {
        const item = missing[cursor];
        cursor += 1;
        try {
          const detail = await kso.meta({ driveId: item.driveId || driveId, fileId: item.id });
          if (detail?.url) item.url = detail.url;
          if (detail?.name && !item.name) item.name = detail.name;
        } catch (err) {
          log('docs.link.hydrate_failed', { fileId: item.id, reason: err?.reason ?? 'UNKNOWN' });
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
  async function uploadedInfo(committed, { driveId, fileName }) {
    const fileId = String(committed?.fileId || committed?.item?.id || '');
    let item = committed?.item && typeof committed.item === 'object' ? committed.item : null;
    if (fileId && (!item || !item.url) && typeof kso.meta === 'function') {
      try {
        item = await kso.meta({ driveId, fileId });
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

  return [
    {
      name: 'forge_docs_whoami',
      description:
        'Read the current cloud docs account: whether the session is still valid, the account name, and granted scopes. Use it before other calls when the user asks about connection state.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: {
        schema: OUTPUT_SCHEMA,
        render: renderOutput,
        presentationMeta: (_args, value) => {
          const status = value?.status ?? {};
          return {
            kind: 'doc-account',
            connected: status.connected === true,
            state: String(status.state ?? 'unknown'),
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
        'List entries under one cloud docs folder. Read-only. parentId is a folder id; use "0" for the drive root (the id of any folder comes from a previous list result). Returns items with id, name, size, mtime and url (the share/open link); always include each document name together with its url when presenting the list to the user. A nextCursor enables paging.',
      parameters: {
        type: 'object',
        properties: {
          parentId: {
            type: 'string',
            description: 'Folder id to list. Use "0" for the drive root; take child folder ids from a previous list result.',
          },
          driveId: { type: 'string', description: 'Drive id. Omit to use the first drive of the current account.' },
          limit: { type: 'number', description: 'Max entries to return, 1-200. Default 50.' },
          cursor: { type: 'string', description: 'Opaque cursor (next_page_token) from a previous call.' },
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
        const limit = Math.min(Math.max(Number(args?.limit ?? 50) || 50, 1), 200);
        try {
          const driveId = await driveIdOf(args?.driveId);
          const out = await kso.listChildren({
            driveId,
            parentId,
            pageSize: limit,
            pageToken: args?.cursor ?? '',
          });
          await hydrateLinks(out.items, { driveId });
          return { ok: true, parentId, ...out };
        } catch (err) {
          log('docs.tool.failed', { tool: 'list', reason: err?.reason });
          return toEnvelope('forge_docs_list', err);
        }
      },
    },

    {
      name: 'forge_docs_search',
      description:
        'Full-text search cloud docs by keyword. Read-only. scope defaults to all; use file_name to match names only. Returns matched items with id, name, size, mtime and url (the share/open link). Always include each document name together with its url when presenting results to the user.',
      parameters: {
        type: 'object',
        properties: {
          keyword: { type: 'string', description: 'Search keyword, at least one character.' },
          limit: { type: 'number', description: 'Max results, 1-100. Default 20.' },
          scope: {
            type: 'string',
            enum: ['all', 'file_name', 'content'],
            description: 'Where to match: all (default), file_name, or content.',
          },
          cursor: { type: 'string', description: 'Opaque cursor (next_page_token) from a previous call.' },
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
        const limit = Math.min(Math.max(Number(args?.limit ?? 20) || 20, 1), 100);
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
          return { ok: true, keyword, scope, ...out };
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
        'Upload a local file into a cloud docs folder. If a file with the same name already exists, '
        + 'this never overwrites silently: it returns status "conflict" with evidence on whether someone '
        + 'else modified it after your download, plus a decisionToken. Show that evidence to the user, '
        + 'ask them to choose overwrite or keep-both, then call again with resolution and the same '
        + 'decisionToken. Use onConflict "copy" only when the user already said they want both kept. '
        + 'On success returns fileName, fileId and url (the uploaded document share/open link); always report both the name and the link to the user.',
      parameters: {
        type: 'object',
        properties: {
          filePath: { type: 'string', description: 'Absolute path of the local file to upload.' },
          parentId: { type: 'string', description: 'Target folder id. Use "0" for the drive root.' },
          driveId: { type: 'string', description: 'Drive id. Omit to use the default drive.' },
          fileName: {
            type: 'string',
            description: 'Name in the cloud folder. Defaults to the local file name.',
          },
          onConflict: {
            type: 'string',
            enum: ['ask', 'copy', 'overwrite'],
            description:
              'ask (default): stop and return a conflict when the name exists. '
              + 'copy: keep both, auto-rename the new file. '
              + 'overwrite: replace the existing file, only when the user already saw the evidence.',
          },
          resolution: {
            type: 'string',
            enum: ['overwrite', 'copy'],
            description: 'The choice the user made after seeing a conflict. Requires decisionToken.',
          },
          decisionToken: {
            type: 'string',
            description: 'Token returned by the previous conflict response. Proves the user decided on that exact state.',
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
      async execute(args) {
        try {
          const local = await readLocalFile(args?.filePath, uploadMaxBytes);
          const fileName = typeof args?.fileName === 'string' && args.fileName.trim() !== ''
            ? safeFileName(args.fileName.trim(), local.name)
            : local.name;
          const parentId = typeof args?.parentId === 'string' && args.parentId !== '' ? args.parentId : '0';
          const driveId = await driveIdOf(args?.driveId);
          const onConflict = ['ask', 'copy', 'overwrite'].includes(args?.onConflict)
            ? args.onConflict
            : 'ask';
          const resolution = ['overwrite', 'copy'].includes(args?.resolution) ? args.resolution : '';

          // ---- 路径一：带决策令牌回来，用户已经选过了 ----
          if (resolution !== '') {
            const verdict = decisions.verify(args?.decisionToken);
            if (verdict.ok !== true) {
              const message = verdict.code === 'EXPIRED'
                ? '冲突提示已过期（超过 10 分钟），请重新发起一次上传以获取最新状态'
                : '决策令牌无效，请重新发起一次上传';
              throw new DocsError(`DOCS_DECISION_${verdict.code}`, message, {
                kind: KIND.PARAM,
                reason: REASON.PAYLOAD_SHAPE,
              });
            }
            const token = verdict.payload;
            // 令牌绑定了盘、目录与文件名：拿 A 文件的决策去覆盖 B 文件必须失败。
            // `driveId` 也要比：同一 parentId 在两个盘里可能都存在。
            if (
              String(token.driveId ?? '') !== driveId
              || String(token.parentId) !== parentId
              || String(token.fileName) !== fileName
            ) {
              throw new DocsError('DOCS_DECISION_SCOPE', '决策令牌与本次上传的目标不一致，请重新发起上传', {
                kind: KIND.PARAM,
                reason: REASON.PAYLOAD_SHAPE,
              });
            }

            // 写入前复查：用户看提示到点确认之间，远端可能又变了。
            const check = await findExisting({ driveId, parentId, fileName });
            if (check.existing && String(check.existing.id) !== String(token.existingFileId)) {
              throw new DocsError('DOCS_CONFLICT_STALE', '目标文件在你确认期间已被替换，请重新发起上传', {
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

            if (resolution === 'copy') {
              const copyName = suggestCopyName(fileName, check.names);
              const committed = await doUpload({ driveId, parentId, fileName: copyName, bytes: local.bytes });
              await recordBaseline(committed.fileId, {
                version: committed.item?.revision ?? '', mtime: committed.item?.mtime ?? '',
                sha256: '',
              });
              const info = await uploadedInfo(committed, { driveId, fileName: copyName });
              return {
                ok: true,
                status: 'uploaded',
                mode: 'copy',
                fileName: info.fileName || copyName,
                originalName: fileName,
                fileId: committed.fileId,
                url: info.url,
                revision: info.revision,
                bytes: local.size,
                parentId,
                driveId,
              };
            }

            const committed = await doUpload({
              driveId,
              parentId,
              fileName,
              bytes: local.bytes,
              onNameConflict: 'overwrite',
              // 官方 `file_id`：更新上传时指定文件 id —— 覆盖的目标就是决策令牌里那个文件。
              updateFileId: token.existingFileId,
            });
            await recordBaseline(committed.fileId, {
              version: committed.item?.revision ?? '', mtime: committed.item?.mtime ?? '', sha256: '',
            });
            const info = await uploadedInfo(committed, { driveId, fileName });
            return {
              ok: true,
              status: 'uploaded',
              mode: 'overwrite',
              fileName: info.fileName || fileName,
              fileId: committed.fileId || token.existingFileId,
              url: info.url,
              revision: info.revision,
              bytes: local.size,
              parentId,
              driveId,
              note: '覆盖在云文档里等于生成新版本，旧内容仍可通过版本历史找回',
            };
          }

          // ---- 路径二：正常发起，先看有没有同名 ----
          const found = await findExisting({ driveId, parentId, fileName });
          if (!found.existing) {
            if (found.truncated) {
              log('docs.upload.listing_truncated', { parentId });
            }
            const committed = await doUpload({ driveId, parentId, fileName, bytes: local.bytes });
            await recordBaseline(committed.fileId, {
              version: committed.item?.revision ?? '', mtime: committed.item?.mtime ?? '', sha256: '',
            });
            const info = await uploadedInfo(committed, { driveId, fileName });
            return {
              ok: true,
              status: 'uploaded',
              mode: 'new',
              fileName: info.fileName || fileName,
              fileId: committed.fileId,
              url: info.url,
              revision: info.revision,
              bytes: local.size,
              parentId,
              driveId,
            };
          }

          const { verdict, versions } = await inspectExisting({ driveId, existing: found.existing });
          const level = verdict.level;

          /*
           * 什么时候必须问：
           *   - 默认 `ask`：只要有同名就问。
           *   - `overwrite` 只在「安全档」直接执行（与基线一致、或最新版是自己改的）；
           *     命中 `others` / `others_after_download` / `unknown` 时**仍然要问**。
           *     这是刻意的：单次调用不该能静默覆盖别人的修改，哪怕调用方写了 overwrite。
           *   - `copy` 不问，直接改名。
           */
          const dangerous = level === CONFLICT.OTHERS
            || level === CONFLICT.OTHERS_AFTER_DOWNLOAD
            || level === CONFLICT.UNKNOWN;

          if (onConflict === 'copy') {
            const copyName = suggestCopyName(fileName, found.names);
            const committed = await doUpload({ driveId, parentId, fileName: copyName, bytes: local.bytes });
            await recordBaseline(committed.fileId, {
              version: committed.item?.revision ?? '', mtime: committed.item?.mtime ?? '', sha256: '',
            });
            const info = await uploadedInfo(committed, { driveId, fileName: copyName });
            return {
              ok: true,
              status: 'uploaded',
              mode: 'copy',
              fileName: info.fileName || copyName,
              originalName: fileName,
              fileId: committed.fileId,
              url: info.url,
              revision: info.revision,
              bytes: local.size,
              parentId,
              driveId,
            };
          }

          if (onConflict === 'overwrite' && !dangerous) {
            const committed = await doUpload({
              driveId,
              parentId,
              fileName,
              bytes: local.bytes,
              onNameConflict: 'overwrite',
              // 官方 `file_id`：更新上传时指定文件 id。
              updateFileId: found.existing.id,
            });
            await recordBaseline(committed.fileId, {
              version: committed.item?.revision ?? '', mtime: committed.item?.mtime ?? '', sha256: '',
            });
            const info = await uploadedInfo(committed, { driveId, fileName });
            return {
              ok: true,
              status: 'uploaded',
              mode: 'overwrite',
              fileName: info.fileName || fileName,
              fileId: committed.fileId || found.existing.id,
              url: info.url,
              revision: info.revision,
              bytes: local.size,
              parentId,
              driveId,
              conflict: {
                level,
                message: describeConflict(level, verdict.facts),
                ...verdict.facts,
                existingFileId: found.existing.id,
              },
            };
          }

          /*
           * 需要用户决策。这里返回 `ok: true` + `status: 'conflict'`，**不是错误**：
           * 冲突是正常业务流程的一部分，报成 error 会让上层把它当成失败重试，
           * 而重试永远得到同一个结果。
           */
          const facts = verdict.facts;
          const decisionToken = decisions.issue({
            parentId,
            driveId,
            fileName,
            existingFileId: found.existing.id,
            existingVersion: facts.existingVersion ?? null,
            existingMtime: facts.existingMtime ?? '',
          });
          const message = describeConflict(level, facts);
          log('docs.upload.conflict', {
            level,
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
            decisionToken,
            conflict: {
              level,
              message,
              existingFileId: found.existing.id,
              existingVersion: facts.existingVersion ?? null,
              existingMtime: facts.existingMtime ?? '',
              versionCount: facts.versionCount ?? 0,
              baselineVersion: facts.baselineVersion ?? null,
              baselineMtime: facts.baselineMtime ?? '',
              // 列出最近三版的时间，让用户自己判断"是不是有人在我之后动过"。
              recentVersions: versions.slice(-3).map((v) => ({
                version: v.version, mtime: v.mtime,
              })),
            },
            options: [
              {
                action: 'overwrite',
                label: '覆盖：在云端生成新版本，旧内容可从版本历史找回',
                risk: level === CONFLICT.OTHERS_AFTER_DOWNLOAD ? 'high' : 'medium',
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
        } catch (err) {
          log('docs.tool.failed', { tool: 'upload', reason: err?.reason });
          const permissionDenied = err?.kind === KIND.PERMISSION
            || Number(err?.status) === 403
            || Number(err?.detail?.ksoCode) === 403000001;
          return toEnvelope(
            'forge_docs_upload',
            permissionDenied ? await uploadPermissionError(err) : err,
          );
        }
      },
    },
  ];
}

export { OUTPUT_SCHEMA, renderOutput };
