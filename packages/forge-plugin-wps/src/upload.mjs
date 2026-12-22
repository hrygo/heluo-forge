/**
 * 上传的同名冲突判定与「用户决策令牌」。
 *
 * 这个模块只做纯计算，不发请求、不读时钟以外的外部状态，因此可以完整单测。
 *
 * ---
 *
 * ## 为什么上传必须带冲突判定
 *
 * KSO 的上传接口挂在**父目录**下：
 *
 *   POST /v7/drives/{d}/files/{parent_id}/request_upload
 *   POST /v7/drives/{d}/files/{parent_id}/commit_upload
 *
 * `request_upload` 的 body 里有一个 `file_id`（官方语义：「更新上传时指定文件 id」），
 * 所以"写回某一份文档"是可以指名目标的。但它是**无条件**的——协议里没有 `If-Match`、
 * 没有版本号前置条件，两个人都带 `file_id` 时后到的照样覆盖先到的。同名时行为由
 * `on_name_conflict` 决定（官方枚举 `fail` / `rename` / `overwrite` / `replace`，
 * 默认 `rename`），同时存在 `400008007 文件名冲突` 与 `403008021 文件名已被覆盖`
 * 两个不同错误码。
 *
 * 在这个前提下，「同名就直接传」等于把别人的修改静默覆盖掉。所以本模块的立场是：
 *
 *   1. **同名一定要先问**。默认 `onConflict: 'ask'`，绝不自己决定覆盖。
 *   2. **「问」要带证据**。只说「已存在同名文件」没有决策价值，用户需要知道
 *      「是不是我下载之后别人改过」。
 *   3. **决策要能被复查**。用户点「覆盖」到真正写入之间可能过了几十秒，这期间
 *      远端可能又变了；令牌把决策时的远端状态带过来，写入前再比一次。
 *
 * ---
 *
 * ## 五档判定
 *
 *   same_as_baseline        与本地基线一致：下载后没人动过，覆盖是安全的
 *   self                    最新版是自己改的（在网页上），覆盖会丢掉自己那次修改
 *   others_after_download   下载之后别人改过 ← 最需要拦的一档
 *   others                  同名文档不是自己建的，或最新版是别人改的
 *   unknown                 判断不了（没有版本权限、也没有基线）
 *
 * `unknown` 不是「没问题」，是「证据不足」。界面文案必须把它和
 * `same_as_baseline` 区分开，否则等于把不确定伪装成安全。
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const CONFLICT = Object.freeze({
  /** 没有同名文件，直接上传即可。 */
  NONE: 'none',
  SAME_AS_BASELINE: 'same_as_baseline',
  SELF: 'self',
  OTHERS_AFTER_DOWNLOAD: 'others_after_download',
  OTHERS: 'others',
  UNKNOWN: 'unknown',
});

/** 决策令牌有效期。够用户读完提示再点一下，又不至于让一次误点长期有效。 */
export const DECISION_TTL_MS = 10 * 60 * 1000;

/**
 * 版本号归一成整数。
 *
 * 各实例的版本字段写法不一（`version` / `version_num` / `revision` / `ver`），
 * 而且**可能是字符串**。取不到就返回 `null`——绝不能回落成 0，那会让
 * 「没有版本号」和「第 0 版」混成一件事。
 */
export function toVersionNumber(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.trunc(raw);
  if (typeof raw === 'string' && /^\d+$/u.test(raw.trim())) return Number(raw.trim());
  return null;
}

/**
 * 版本列表归一。宽容解析：条目可能直接是对象，也可能被 `version` / `item` 包一层。
 *
 * `editor` 只用于**和当前用户比对**，不往工具返回值里放姓名（issue #260 的 PII 边界）。
 * 所以这里保留原始字段，由调用方决定怎么用。
 */
export function normalizeVersions(payload, { formatTime } = {}) {
  const fmt = typeof formatTime === 'function' ? formatTime : (v) => String(v ?? '');
  const pick = (...values) => {
    for (const value of values) {
      if (typeof value === 'string' && value !== '') return value;
    }
    return '';
  };
  const listOf = (body) => {
    if (Array.isArray(body)) return body;
    if (!body || typeof body !== 'object') return [];
    for (const key of ['items', 'versions', 'list', 'records']) {
      if (Array.isArray(body[key])) return body[key];
    }
    if (body.data !== undefined) return listOf(body.data);
    return [];
  };

  return listOf(payload)
    .map((raw) => {
      if (!raw || typeof raw !== 'object') return null;
      const node = raw.version && typeof raw.version === 'object' ? raw.version : raw;
      const creator = node.created_by && typeof node.created_by === 'object'
        ? node.created_by
        : node.editor && typeof node.editor === 'object' ? node.editor : {};
      const num = toVersionNumber(
        node.version_num ?? node.version ?? node.revision ?? node.ver ?? node.num,
      );
      return {
        version: num,
        mtime: fmt(node.mtime ?? node.updated_at ?? node.modified_at ?? node.create_time ?? node.ctime),
        editor: pick(
          creator.name, creator.user_name, creator.userName,
          node.editor_name, node.editorName, node.user_name, node.userName,
          typeof node.editor === 'string' ? node.editor : '',
        ),
        editorId: pick(
          creator.id, creator.user_id, creator.userId,
          node.editor_id, node.editorId, node.user_id, node.userId,
        ),
        size: Number(node.size ?? node.fsize ?? 0) || 0,
      };
    })
    .filter((item) => item !== null)
    .sort((a, b) => {
      // 版本号可比时按号排；有号的一律排在没号的后面（没号的信息量更低）。
      if (a.version === null && b.version === null) return 0;
      if (a.version === null) return 1;
      if (b.version === null) return -1;
      return a.version - b.version;
    });
}

/** 取最新一版。列表已按版本号升序，末尾那条就是；全是无名版时按时间兜底。 */
export function latestOf(versions) {
  if (!Array.isArray(versions) || versions.length === 0) return null;
  const numbered = versions.filter((v) => v.version !== null);
  if (numbered.length > 0) return numbered[numbered.length - 1];
  const withTime = versions.filter((v) => v.mtime !== '');
  if (withTime.length > 0) return withTime.sort((a, b) => (a.mtime < b.mtime ? -1 : 1))[withTime.length - 1];
  return versions[versions.length - 1];
}

/**
 * 判断某一版是不是「我」的。
 *
 * 两个信号任一成立就算：id 相等，或名字相等。名字比对是**兜底**——私有化各版本
 * 常常只给 `created_by.name`，不给 id；不给这个兜底，`self` 这一档永远判不出来，
 * 用户每次覆盖自己的文件都会被警告成「别人改过」。
 */
export function isMine(entry, self) {
  if (!entry || !self) return false;
  const selfId = String(self.id ?? '');
  const selfName = String(self.name ?? '');
  const editorId = String(entry.editorId ?? '');
  const editor = String(entry.editor ?? '');
  if (selfId !== '' && editorId !== '' && editorId === selfId) return true;
  if (selfName !== '' && editor !== '' && editor === selfName) return true;
  return false;
}

/**
 * 这一版有没有作者信息。
 *
 * 单独抽出来是因为 `entry.editor !== ''` 在字段**缺失**时是 `true`（`undefined !== ''`），
 * 会把"没有作者信息"误判成"有作者且不是我"——那正好把 `unknown` 升级成了
 * `others_after_download`，等于凭空指控别人改过。用 `String(x ?? '')` 归一才安全。
 */
function hasAuthor(entry) {
  if (!entry) return false;
  return String(entry.editor ?? '') !== '' || String(entry.editorId ?? '') !== '';
}

/**
 * 核心判定。
 *
 * @param {{
 *   existing?: object | null,          远端同名文件（含 fileId / name / size / mtime / owner / revision）
 *   versions?: Array<object>,          已归一的版本列表
 *   baseline?: object | null,          本地记录的下载基线 { version, mtime, sha256, at }
 *   self?: { id?: string, name?: string } | null,
 *   versionsAvailable?: boolean,       版本接口是否可用（不可用时不要把 unknown 说成 others）
 * }} input
 * @returns {{
 *   level: string,
 *   reason: string,                    一句话事实，给模型组织文案用（不含姓名）
 *   facts: object,                     非 PII 的事实，进卡片
 * }}
 */
export function classifyConflict({ existing, versions, baseline, self, versionsAvailable = true } = {}) {
  if (!existing) {
    return { level: CONFLICT.NONE, reason: 'no-existing', facts: {} };
  }

  const list = Array.isArray(versions) ? versions : [];
  const latest = latestOf(list);
  const baseVersion = toVersionNumber(baseline?.version);
  const latestVersion = latest?.version ?? null;

  // 事实面：只放能被界面直接渲染、且不含姓名工号的东西。
  const facts = {
    existingVersion: latestVersion ?? toVersionNumber(existing.revision),
    existingMtime: String(latest?.mtime ?? existing.mtime ?? ''),
    versionCount: list.length,
    baselineVersion: baseVersion,
    baselineMtime: String(baseline?.mtime ?? ''),
    baselineAt: Number(baseline?.at ?? 0) || 0,
  };

  // ---- 有基线：能回答「下载之后有没有变」 ----
  if (baseline && (baseVersion !== null || facts.baselineMtime !== '')) {
    const movedByVersion = baseVersion !== null && latestVersion !== null && latestVersion > baseVersion;
    const movedByTime = facts.baselineMtime !== ''
      && facts.existingMtime !== ''
      && facts.existingMtime > facts.baselineMtime;
    if (!movedByVersion && !movedByTime) {
      return { level: CONFLICT.SAME_AS_BASELINE, reason: 'unchanged-since-download', facts };
    }
    // 变了。是谁改的？最新版没有作者信息时只能说「变了」，不能说「别人改的」。
    if (hasAuthor(latest)) {
      return isMine(latest, self)
        ? { level: CONFLICT.SELF, reason: 'changed-by-self-after-download', facts }
        : { level: CONFLICT.OTHERS_AFTER_DOWNLOAD, reason: 'changed-by-others-after-download', facts };
    }
    return { level: CONFLICT.UNKNOWN, reason: 'changed-after-download-author-unknown', facts };
  }

  // ---- 无基线：只能看这份同名文档本身 ----
  if (list.length > 1 && hasAuthor(latest)) {
    return isMine(latest, self)
      ? { level: CONFLICT.SELF, reason: 'latest-version-is-mine', facts }
      : { level: CONFLICT.OTHERS, reason: 'latest-version-is-others', facts };
  }

  const owner = String(existing.owner ?? '');
  const selfName = String(self?.name ?? '');
  if (owner !== '' && selfName !== '' && owner === selfName) {
    return { level: CONFLICT.SELF, reason: 'owner-is-self', facts };
  }
  if (owner !== '' && selfName !== '' && owner !== selfName) {
    return { level: CONFLICT.OTHERS, reason: 'owner-is-others', facts };
  }
  // 没有版本权限、也没有归属人：证据不足。**不能**当成 others，也不能当成安全。
  return {
    level: CONFLICT.UNKNOWN,
    reason: versionsAvailable ? 'no-evidence' : 'versions-unavailable',
    facts,
  };
}

/**
 * 给冲突配一句面向用户的话（中文）。
 *
 * 放在这里而不是 client.js，是为了让工具返回值自带可读结论——模型在别的客户端里
 * 也能直接把这句话转述出来，不必自己编。
 */
export function describeConflict(level, facts = {}) {
  const ver = facts.existingVersion === null || facts.existingVersion === undefined
    ? ''
    : `（第 ${facts.existingVersion} 版）`;
  switch (level) {
    case CONFLICT.NONE:
      return '';
    case CONFLICT.SAME_AS_BASELINE:
      return `远端已有同名文件${ver}，内容与你下载时一致，覆盖不会丢别人的修改。`;
    case CONFLICT.SELF:
      return `远端已有同名文件${ver}，最新一次修改是你自己做的，覆盖会丢掉那次修改。`;
    case CONFLICT.OTHERS_AFTER_DOWNLOAD:
      // 不要用 markdown 加粗：这句话会同时出现在工具返回值、卡片纯文本和终端里，
      // 星号在非 markdown 渲染处只会变成字面的 `**`。
      return `远端已有同名文件${ver}，在你下载之后被别人改过，覆盖会丢掉对方的修改。`;
    case CONFLICT.OTHERS:
      return `远端已有同名文件${ver}，最新一次修改不是你做的，覆盖会丢掉对方的修改。`;
    default:
      return `远端已有同名文件${ver}，无法确认是否被他人修改（缺少版本信息），建议保留副本。`;
  }
}

/**
 * 生成一个不与 `taken` 冲突的文件名：`a.docx` → `a (1).docx`。
 *
 * 大小写不敏感地比对：KSO 在多数部署下不允许同目录出现仅大小写不同的两个文件，
 * 只按精确相等判断会连着撞名。
 *
 * @param {string} name 原始文件名
 * @param {Iterable<string>} taken 目录里已存在的名字
 */
export function suggestCopyName(name, taken = []) {
  const raw = String(name ?? '').trim();
  if (raw === '') return 'copy';
  const used = new Set([...taken].map((n) => String(n).trim().toLowerCase()));
  if (!used.has(raw.toLowerCase())) return raw;

  const dot = raw.lastIndexOf('.');
  // `.gitignore` 这种以点开头的名字没有扩展名，别把点当分隔符。
  const hasExt = dot > 0;
  const stem = hasExt ? raw.slice(0, dot) : raw;
  const ext = hasExt ? raw.slice(dot) : '';
  for (let i = 1; i <= 99; i += 1) {
    const candidate = `${stem} (${i})${ext}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${stem} (${Date.now()})${ext}`;
}

/**
 * 决策令牌：把「用户是在什么状态下做的决定」固定下来。
 *
 * 用 HMAC 而不是内存 Map，有两个原因：进程内 Map 在插件重载后会丢，用户点完
 * 「覆盖」发现令牌失效，只能重来一次；HMAC 天然带载荷，校验时不必再查表。
 *
 * 密钥是**进程内随机**的，不落盘、不进配置。这意味着令牌不能跨进程使用——
 * 但这正是想要的：换一个 DSH 进程就不该继承上一个进程里的「覆盖」决定。
 *
 * 令牌仍然是**一次性**的：`consume()` 记下用过的 `jti`（有界集合，只保留未过期的），
 * 同一个决定不能重放两次——否则第一次写入后远端状态已经变了，第二次还能拿旧令牌
 * 再写一遍。`verify()` 保持只读（用于不消费的预检）。
 */
export const MAX_CONSUMED_TOKENS = 500;

export function createDecisionTokens({
  ttlMs = DECISION_TTL_MS,
  now = () => Date.now(),
  maxUsed = MAX_CONSUMED_TOKENS,
} = {}) {
  const secret = randomBytes(32);
  /** 已消费的令牌：jti → exp。有界，过期即清。 */
  const used = new Map();

  const sign = (body) => createHmac('sha256', secret).update(body).digest('base64url');

  function prune() {
    const time = now();
    for (const [jti, exp] of used) {
      if (Number(exp) <= time) used.delete(jti);
    }
    while (used.size > maxUsed) {
      const oldest = used.keys().next().value;
      used.delete(oldest);
    }
  }

  function verifyToken(token) {
    const raw = String(token ?? '');
    const dot = raw.lastIndexOf('.');
    if (dot <= 0 || dot === raw.length - 1) return { ok: false, code: 'MALFORMED' };
    const body = raw.slice(0, dot);
    const given = raw.slice(dot + 1);
    const expected = sign(body);
    // 长度不等时 timingSafeEqual 会抛，先挡掉。
    if (given.length !== expected.length) return { ok: false, code: 'BAD_SIGNATURE' };
    if (!timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
      return { ok: false, code: 'BAD_SIGNATURE' };
    }
    let payload;
    try {
      payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return { ok: false, code: 'MALFORMED' };
    }
    if (!payload || typeof payload !== 'object') return { ok: false, code: 'MALFORMED' };
    if (Number(payload.exp) <= now()) return { ok: false, code: 'EXPIRED' };
    return { ok: true, payload };
  }

  return {
    /**
     * @param {object} payload 必须包含 parentId / fileName / existingFileId / existingVersion / existingMtime
     * @returns {string} `body.signature`
     */
    issue(payload) {
      const body = Buffer.from(
        JSON.stringify({
          ...payload,
          jti: randomBytes(12).toString('base64url'),
          exp: now() + ttlMs,
        }),
        'utf8',
      ).toString('base64url');
      return `${body}.${sign(body)}`;
    },

    /**
     * 只校验，不消费。
     *
     * @returns {{ ok: true, payload: object } | { ok: false, code: string }}
     *   `code`：`MALFORMED` / `BAD_SIGNATURE` / `EXPIRED` / `USED`。
     */
    verify(token) {
      const verdict = verifyToken(token);
      if (!verdict.ok) return verdict;
      const jti = String(verdict.payload.jti ?? '');
      if (jti === '') return { ok: false, code: 'MALFORMED' };
      prune();
      if (used.has(jti)) return { ok: false, code: 'USED' };
      return verdict;
    },

    /**
     * 校验并消费：同一个令牌只有第一次成功，之后都是 `USED`。
     *
     * @returns {{ ok: true, payload: object } | { ok: false, code: string }}
     */
    consume(token) {
      const verdict = verifyToken(token);
      if (!verdict.ok) return verdict;
      const jti = String(verdict.payload.jti ?? '');
      if (jti === '') return { ok: false, code: 'MALFORMED' };
      prune();
      if (used.has(jti)) return { ok: false, code: 'USED' };
      used.set(jti, Number(verdict.payload.exp));
      return verdict;
    },
  };
}

/**
 * 令牌里的远端状态与**此刻**的远端状态是否还对得上。
 *
 * 这是 TOCTOU 的唯一缓解手段：用户看提示、做决定、再发起写入，中间可能几十秒，
 * 别人完全可能又保存了一次。协议层没有 `If-Match`，客户端只能"写完前再看一眼"，
 * 但至少能把「你决定时看到的状态」和「真正写入时的状态」绑在一起。
 *
 * @returns {{ ok: boolean, changed: string }} `changed` 说明哪一项变了，给日志用
 */
export function remoteUnchanged(payload, existing) {
  if (!payload || !existing) return { ok: true, changed: '' };
  const pv = toVersionNumber(payload.existingVersion);
  const cv = toVersionNumber(existing.revision ?? existing.version);
  if (pv !== null && cv !== null && pv !== cv) return { ok: false, changed: 'version' };
  const pm = String(payload.existingMtime ?? '');
  const cm = String(existing.mtime ?? '');
  if (pm !== '' && cm !== '' && pm !== cm) return { ok: false, changed: 'mtime' };
  return { ok: true, changed: '' };
}

/**
 * 令牌里绑定的**本地文件指纹**与执行时的指纹是否一致（V0.5）。
 *
 * 两段式之间用户可能又编辑了本地文件：预检时绑定的是旧内容，执行时投递新内容，
 * 等于"用户确认的不是他要传的文件"。大小或 sha256 任一变化都要重新预检。
 * 令牌里没有指纹（老令牌/手工构造）时不拦——那由作用域校验与远端复查兜底。
 *
 * @returns {{ ok: boolean, changed: string }} `changed`: size / sha256 / ''
 */
export function localUnchanged(payload, fingerprint) {
  if (!payload || !fingerprint) return { ok: true, changed: '' };
  if (payload.localSize !== undefined && payload.localSize !== null) {
    const bound = Number(payload.localSize);
    const now = Number(fingerprint.size);
    if (Number.isFinite(bound) && Number.isFinite(now) && bound !== now) {
      return { ok: false, changed: 'size' };
    }
  }
  const bound = String(payload.localSha256 ?? '');
  const now = String(fingerprint.sha256 ?? '');
  if (bound !== '' && now !== '' && bound !== now) {
    return { ok: false, changed: 'sha256' };
  }
  return { ok: true, changed: '' };
}
