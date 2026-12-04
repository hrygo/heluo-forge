/**
 * `@heluo/forge-plugin-devops` 的上下文卡（AC-11 业务侧 + AC-12 承建仓库段的降级展示）。
 *
 * 只在这里做的三件事：
 * 1. **映射**：dop `change view --json` 的 2026-07-06 字段契约 → 内部 `Change`。snake_case 只在 `normalizeChangeRecord`
 *    里出现一次；契约外字段只留在 `raw` 供调试，进卡片前剥掉（卡会落盘成产物，不把企业侧多余字段带出去）。
 * 2. **规则**：`release_info` 取首个非空。`firstReleaseInfo` 是唯一实现，卡与报告都调它——两处各写一遍必然漂移。
 * 3. **构建与渲染**：事实 + 来源（版本/时间戳）+ 未知项 + 承建仓库段 + 已记录假设 + 下一步，固定结构的 Markdown。
 *
 * r10（按平台收敛）之后，**承建仓库不再由本包判定**：`externalRepoFacts()` 给出 `unknown` +
 * `REPO_FACTS_EXTERNAL` + 下一步（`forge_gitee_repository_read` / `forge_gitee_issue_read`），
 * 由 Gitee 工具回答。`normalizeBuilding` 仍接受外部构造的 `resolved` / `blocked` 卡片
 * （dop 未来回传仓库事实时不必改渲染口径），但本包自己不产生这两种状态。
 *
 * 纯函数：不读时钟、不读文件、不调平台；时间与来源版本由调用方传入，拿不到就写 `null` 并列进未知项。
 * 同输入必然同输出——上下文卡才能当产物落盘并逐字复核。
 *
 * 三条容易被顺手破坏的纪律：
 * - 取不到的事实**不静默省略**：要么进 `unknowns`（带 field/reason/command），要么构建时直接报错；
 * - 卡片 `blocked` **只表示事实不全**：读取与信息展示照常（AC-11"仓库侧取不到不阻塞业务侧"）；
 *   写动作的门禁在 `@heluo/forge-plugin-gitee`，不再由这张卡的 `blocked` 阻断。
 * - 渲染要**脱敏**：endpoint 与绝对路径不落文档（AC-22），命令只保留可核对的部分。
 */

import { createHash } from 'node:crypto';
import { normalizeReadError } from './read.mjs';

/**
 * 事实来源只有一族：平台业务事实（dop）。
 *
 * r10 起仓库侧事实由 `@heluo/forge-plugin-gitee` 自己的读信封给出，不再混进本卡——同一张卡里
 * 混两族的来源，读的人就无法判断"这一行是谁说的"。
 */
export const SOURCE_KINDS = Object.freeze(['dop']);

/**
 * 承建判定的状态词表。r10 起本包**不再产生** `resolved` / `blocked`：仓库事实由 Gitee 工具
 * 回答，devops 只给 `unknown` + `REPO_FACTS_EXTERNAL` + 下一步。三态仍全部接受，是因为
 * `normalizeBuilding` 也校验外部构造的卡片（`context.test.mjs` 直接构造 resolved 卡片），
 * 且 dop 未来若回传仓库事实时可复用同一套渲染口径——删掉等于给 AC-11 埋第二次改动。
 */
export const BUILDING_STATUSES = Object.freeze(['resolved', 'blocked', 'unknown']);

/**
 * 「仓库事实不在这里」的唯一原因码：出现在卡片 `building.reason`、渲染的承建判定段与
 * flow 的未知项指引三处。单点定义，是为了让"下一次有人想在这里猜仓库"必须改一个常量，
 * 而不是散落三句文案。
 */
export const EXTERNAL_REPO_FACT_REASON = 'REPO_FACTS_EXTERNAL';

/** 事实的主人：读仓库与读 Issue 是回答"承建仓库 / 关联对象"的两条正路（模型下一步该调的）。 */
export const EXTERNAL_REPO_FACT_NEXT_ACTIONS = Object.freeze([
  'forge_gitee_repository_read',
  'forge_gitee_issue_read',
]);

/** 证据种类：命中发生在哪个字段上（只校验外部构造的 resolved 卡片，本包不产生证据）。 */
const EVIDENCE_KINDS = Object.freeze([
  'sub_system.code',
  'sub_system.name',
  'repo.name',
  'repo.description',
  'repo.topic',
]);

/** 证据类型与 AC-23 一致：mock 实测与真实远端/企业实测分开记，不许合并成一个"已实测"。 */
export const CHANGE_SOURCE_TYPES = Object.freeze(['mock', 'enterprise']);

/** 卡片状态是流程态（与平台动作的 done/failed/denied/unknown 不是一套词，渲染时不得混用）。 */
export const READY_STATUS = 'ready';

/** 状态词表：就绪与阻塞两种，词面只在这一处定义，判据与文案都引用常量。 */
export const CONTEXT_STATUSES = Object.freeze([READY_STATUS, 'blocked']);

/**
 * 卡片状态的归一化读法（issue #342）：`ready` / `blocked` 字面量以外的形状一律归空串。
 *
 * 入口的堵塞分流与装配层的绑定判据都必须走这一处，否则同一次响应会出现
 * "判不就绪"与"说变更号不符"两种说法。
 *
 * @param {unknown} card service 返回的上下文卡
 * @returns {string} 去掉空白的状态；非字符串或缺失时为 `''`
 */
export function cardStatusOf(card) {
  // 归一化只做去空白：非字符串（含缺失）归空串，让"没状态"与"状态不可用"走同一条裁决。
  return typeof card?.status === 'string' ? card.status.trim() : '';
}

/**
 * 卡片是否"就绪且属于这次请求"：入口与装配层共用同一判据（issue #342），
 * 避免出现"命令说成功、会话却没绑定"的分叉。
 *
 * - `ok` 必须是显式的 `true`：`false` 是读面失败，缺失则说明实现没自报成功，一律不算就绪（fail closed）；
 * - `status` 必须是 `ready`；
 * - 卡片必须**自报**变更号且全部等于请求号：报不上来视为不可确认，不绑定（fail closed），
 *   否则换一个不回填变更号的注入实现，就绪卡会把"别的变更"静默绑进会话。
 *   号按字面比较、不折叠大小写：变更号是平台侧不透明标识，`CHANGE_ID_PATTERN` 允许混合大小写，
 *   而"平台回显是否改写大小写"尚无取证——凭猜测折叠，等于把两个不同的号当成同一个。
 *
 * @param {unknown} card service 返回的上下文卡
 * @param {string} changeId 请求的变更号
 * @returns {boolean}
 */
export function cardReadyFor(card, changeId) {
  if (card === null || typeof card !== 'object') return false;
  if (card.ok !== true) return false;
  if (cardStatusOf(card) !== READY_STATUS) return false;
  const wanted = typeof changeId === 'string' ? changeId.trim() : '';
  if (wanted === '') return false;
  const reported = [card.changeId, card.context?.change?.changeId]
    .filter((value) => typeof value === 'string' && value.trim() !== '')
    .map((value) => value.trim());
  return reported.length > 0 && reported.every((value) => value === wanted);
}

/** `release_info` 的取值规则；写进卡片与报告，让人知道排期是怎么挑出来的。 */
export const RELEASE_RULE = 'first-non-empty';

/**
 * 平台方言的**唯一**别名表：dop 原生字段名 → 契约键。
 * 原生命名只在本模块入口出现一次；下游（flow / 渲染 / 报告）只该看到契约 snake_case 形状。
 * `summary` 是一对多：既兜 `description`，也在没有 `title` 时兜 `title`（UAT 报告未给标题字段；
 * 同一串喂两处不影响幂等键——键用的是调用方显式 title）。
 *
 * 只收录**取证过**的键，不猜名字：前四个来自 UAT 报告，后四个来自 2026-11-04 对 dop 1.0.4
 * `change view --json` 的实测形状（`docs/contracts/dop-cli-spec.md`）。缺了后四个时，真实记录的
 * `changeType` / `created` / `subSystems` / `ReleaseInfo` 全被判成"平台没给"，卡片会据此写出
 * 与事实相反的陈述（"平台未给 sub_systems""所有故事的 release_info 均为空"）。
 */
export const NATIVE_ALIASES = Object.freeze({
  code: 'id',
  state: 'status',
  summary: 'description',
  userStory: 'user_stories',
  changeType: 'type',
  created: 'created_at',
  subSystems: 'sub_systems',
  ReleaseInfo: 'release_info',
});

/** `summary` 的第二落点（见 `NATIVE_ALIASES` 注释）：单列出来，免得被当成笔误删掉。 */
const SUMMARY_TITLE_ALIAS = Object.freeze({ summary: 'title' });

/** 构建卡片时的拒绝原因（不是展示给用户的流程结论，是本模块的入参契约）。 */
export const CONTEXT_REASONS = Object.freeze({
  RECORD_INVALID: 'CONTEXT_RECORD_INVALID',
  ID_MISMATCH: 'CONTEXT_ID_MISMATCH',
  UNKNOWN_INVALID: 'CONTEXT_UNKNOWN_INVALID',
  SOURCE_INVALID: 'CONTEXT_SOURCE_INVALID',
  RELATED_INVALID: 'CONTEXT_RELATED_INVALID',
  ASSUMPTION_INVALID: 'CONTEXT_ASSUMPTION_INVALID',
  BUILDING_INVALID: 'CONTEXT_BUILDING_INVALID',
});

export class ContextError extends Error {
  constructor(code, message, detail = {}) {
    super(`${code}: ${message}`);
    this.name = 'ContextError';
    this.code = code;
    this.detail = detail;
  }
}

/**
 * 契约必填收敛为三项：没有它们无法判定"读到的是哪条变更"（缺失或类型错即拒绝，不用自由文本兜底）。
 * `description` / `acceptance_criteria` 缺失不是"记录坏了"而是"平台没给"——进 `missingFields`，
 * 卡片走既有「平台未提供 `acceptance_criteria`」分支（降级有现成渲染，不新增机制、不伪造字段）。
 */
const REQUIRED_FIELDS = Object.freeze(['id', 'title', 'status']);
/** 契约可选（可缺失，但要进 `missingFields`，让"平台没给"和"我们没读"分得开）。 */
const OPTIONAL_FIELDS = Object.freeze(['type', 'owner', 'created_at', 'sub_systems', 'user_stories']);
const ENDPOINT_PLACEHOLDER = '<env:FORGE_DEVOPS_DOP_ENDPOINT>';

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const asArray = (value) => (Array.isArray(value) ? value : []);
const asObject = (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {});
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** 关联人字段可能是字符串，也可能是 `{name, code}`，两种都读成一行文字。 */
const who = (value) => text(value) || text(asObject(value).name) || text(asObject(value).code);

/**
 * 负责人：契约 `owner` 优先；dop 1.0.4 没有 `owner`，责任人是 `assignee`（负责人）→
 * `createUser`（创建人）→ `manager`（经理）三级兜底。三级都取不到才算"平台没给"。
 */
function ownerOf(record) {
  return text(record.owner) || who(record.assignee) || who(record.createUser) || who(record.manager);
}

/** 富文本里要解码的实体：只收这几个（其余原样保留，免得把"没解到"伪装成解过）。 */
const HTML_ENTITIES = Object.freeze({
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&nbsp;': ' ',
});

/**
 * 富文本 → 逐行纯文本。块级分隔（`<br>` / `</p>` / `<li>`）当换行，其余标签剥掉，实体解码。
 *
 * 两类行不算内容：
 * - 只有标签没有文字的（`<p></p>`）；
 * - **只有标题没有下文的行**（以 `：` 或 `:` 结尾），例如真实的 `storyAC` 常写成
 *   `<p>详细规则：<br/></p>`——它是小标题而非一条可绑定的验收条件。把 `详细规则：` 编成
 *   "验收条件第 1 条"会让交付计划逐条绑定到一句空话上，比留空更糟。
 */
function htmlToLines(value) {
  const html = text(value);
  if (html === '') return [];
  const spaced = html
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<\/(?:p|li|div|tr|h[1-6])>/giu, '\n')
    .replace(/<li[^>]*>/giu, '\n')
    .replace(/<[^>]+>/gu, '');
  const decoded = spaced.replace(/&(?:amp|lt|gt|quot|#39|#x27|nbsp);/gu, (entity) => HTML_ENTITIES[entity] ?? entity);
  return decoded
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/gu, ' ').trim())
    .filter((line) => line !== '')
    .filter((line) => !/[：:]$/u.test(line));
}

/** 富文本验收条件 → 逐条（编号必须干净：空段与纯标题行都不占号）。 */
const acceptanceItemsFromHtml = (value) =>
  htmlToLines(value).map((entry, index) => ({ index: index + 1, text: entry }));

/**
 * 验收条件的三个落点，按"平台原始 → 平台回写"排：
 * 1. 契约字段 `acceptance_criteria`（数组，旧 mock 形状）；
 * 2. 故事 `storyAC`（dop 1.0.4 的真实落点，HTML）；
 * 3. 变更级 `aiAcceptanceCriteria`（`change update --ai-ac` 的回写出处）。
 * `source` 随条目一起返回：卡片据此说明这条验收读自哪里，不把 AI 回写冒充平台原始验收条件。
 */
function acceptanceCriteriaOf(record) {
  const toItems = (list) =>
    asArray(list)
      .map((entry) => text(entry))
      .filter((entry) => entry !== '')
      .map((entry, index) => ({ index: index + 1, text: entry }));

  const contract = toItems(record.acceptance_criteria);
  if (contract.length > 0) return { items: contract, source: 'contract' };

  for (const story of asArray(record.user_stories).map(asObject)) {
    const items = acceptanceItemsFromHtml(story.story_ac ?? story.storyAC);
    if (items.length > 0) return { items, source: 'story_ac' };
  }

  const ai = acceptanceItemsFromHtml(record.aiAcceptanceCriteria);
  if (ai.length > 0) return { items: ai, source: 'ai_ac' };
  return { items: [], source: null };
}

/**
 * 平台回写的 AI 验收标准（`change update --ai-ac` 的落点）单独留一份原文：
 * 它不顶替平台原始验收条件，但要让调用方在卡片上看见"上一次分析写了什么"，
 * 否则复核闭环只能靠翻 `change.read` 的 raw。
 */
function aiAcceptanceTextOf(record) {
  return htmlToLines(record.aiAcceptanceCriteria).join('\n');
}

const sha12 = (value) => createHash('sha256').update(value).digest('hex').slice(0, 12);

/** 内容指纹要稳定：键序不同但内容相同必须给出同一串，否则每次读都像"新版本"。 */
function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

/**
 * `release_info` 归一：只认字段契约里的名字（snake_case 与已归一化的 camelCase 两种读法），外加两个
 * **取证过**的 1.0.4 方言名（`name` 是发布名、`stage` 是发布阶段，见 `docs/contracts/dop-cli-spec.md`）。
 * 不吸收其余改名（`number` 之类）——猜出来的键会把契约漂移掩盖成"读到排期了"。
 */
function releaseInfoOf(story) {
  const item = asObject(story);
  const source = asObject(item.release_info ?? item.releaseInfo ?? item.ReleaseInfo);
  const value = {
    releaseNum: text(source.release_num) || text(source.releaseNum),
    releaseName: text(source.release_name) || text(source.releaseName) || text(source.name),
    releaseDate: text(source.release_date) || text(source.releaseDate),
    releaseStage: text(source.release_stage) || text(source.releaseStage) || text(source.stage),
  };
  return Object.values(value).some((entry) => entry !== '') ? value : null;
}

/**
 * `release_info` 取首个非空故事（ARD222222 首故事为空 → 取第二条；ARD123456 单故事全非空 → 取它）。
 * `value` 与 `releaseInfo` 指向同一对象：`Change.releaseInfo.value` 与 `firstReleaseInfo().releaseInfo`
 * 是设计里出现的两种读法，用别名而不是两份数据，避免漂移。
 */
export function firstReleaseInfo(stories) {
  const list = asArray(stories);
  for (let index = 0; index < list.length; index += 1) {
    const story = asObject(list[index]);
    const info = releaseInfoOf(story);
    if (info === null) continue;
    // 卡片上"来自故事 X"的 X 与用户故事表的"故事"列必须是同一个串：优先业务编号 code（平台可查），id 兜底。
    const storyId = text(story.code) || text(story.id) || `#${index + 1}`;
    return { storyId, releaseInfo: info, value: info, rule: RELEASE_RULE };
  }
  return null;
}

/** "平台没给"的判定：未给 / 空白串 / 空数组；对象与数字等"给了值"一律不算空。 */
const isBlankField = (value) => {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return false;
};

/** 原生命名取值：空白按"没给"处理；`userStory` 允许单对象，按单元素数组（否则 `asArray` 会把它读成空）。 */
function nativeValue(record, nativeKey) {
  const value = record[nativeKey];
  if (isBlankField(value)) return null;
  if (nativeKey === 'userStory') {
    if (Array.isArray(value)) return value;
    return isPlainObject(value) ? [value] : null;
  }
  return value;
}

/**
 * 契约键优先的补别名：只有契约键为空（未给 / 空串 / 空数组）时才落别名，返回新对象、不改入参。
 * 故事项也过这张表（同一别名、同一优先级），见 `normalizeChangeRecord` 里的 `userStories`。
 */
function fillAliases(record) {
  const filled = { ...record };
  for (const [nativeKey, contractKey] of [...Object.entries(NATIVE_ALIASES), ...Object.entries(SUMMARY_TITLE_ALIAS)]) {
    if (!isBlankField(filled[contractKey])) continue;
    const value = nativeValue(record, nativeKey);
    if (value !== null) filled[contractKey] = value;
  }
  return filled;
}

/**
 * 入口别名层：把 dop 原生命名吸收成契约键（映射后仍是 AC-11 的 snake_case 契约，`Change` 形状不变）。
 * `id` 与 `code` 同时存在且不同：按契约键 `id` 取值并**显式**抛 `ID_MISMATCH`——不静默择一
 * （择一意味着可能读到另一条变更，这比报错糟得多）。故事项不做这条判定：故事的业务编号与内部 id 天然不同。
 */
export function aliasChangeRecord(raw) {
  if (!isPlainObject(raw)) return raw;
  const contractId = text(raw.id);
  const nativeCode = nativeValue(raw, 'code');
  if (contractId !== '' && typeof nativeCode === 'string' && text(nativeCode) !== contractId) {
    throw new ContextError(
      CONTEXT_REASONS.ID_MISMATCH,
      `id 与 code 不一致（id=${contractId}，code=${text(nativeCode)}）：按契约键 id 取值，不静默择一`,
      { field: 'code', expectedId: contractId, actualId: text(nativeCode) },
    );
  }
  return fillAliases(raw);
}

/**
 * dop 记录 → `Change`（2026-07-06 契约的唯一映射点）。
 * `expectedId` 用来核对"读到的就是请求的那条"：`id` 不等即拒绝，不静默改读别的变更。
 * `sourceRevision` 缺省时用记录内容派生 `dop:<sha12>`——dop 不返回版本号，但"事实冻结在哪一版"必须有串可引用。
 */
export function normalizeChangeRecord(raw, { at = null, sourceRevision = null, sourceType = 'mock', expectedId = null } = {}) {
  if (!isPlainObject(raw)) {
    throw new ContextError(CONTEXT_REASONS.RECORD_INVALID, 'dop 记录必须是 JSON 对象', { expectedId });
  }
  // 原生命名只在这一步入契约；之后一律读 `record`，别名不往下游漏。
  const record = aliasChangeRecord(raw);
  for (const field of REQUIRED_FIELDS) {
    if (record[field] === undefined || record[field] === null) {
      throw new ContextError(CONTEXT_REASONS.RECORD_INVALID, `缺少契约必填字段 ${field}`, { field, expectedId });
    }
  }
  // 必填 = 存在 + 是非空字符串：`''`（以及纯空白，按 `text()` 的 trim 约定）等于"这条记录看不出是哪条"，
  // 不能让它带着空标题/空状态流到卡片上被当成 `ready`（空串进去只会留在 missingFields 里被静默放行）。
  for (const field of REQUIRED_FIELDS) {
    if (typeof record[field] !== 'string' || text(record[field]) === '') {
      throw new ContextError(CONTEXT_REASONS.RECORD_INVALID, `必填字段 ${field} 必须是非空字符串`, { field });
    }
  }
  // 降级字段：未给 / null 视为"平台没给"（进 missingFields）；给了就必须是对的类型，非字符串照旧拒绝。
  if (record.description !== undefined && record.description !== null && typeof record.description !== 'string') {
    throw new ContextError(CONTEXT_REASONS.RECORD_INVALID, '字段 description 必须是字符串', { field: 'description' });
  }
  if (record.acceptance_criteria !== undefined && record.acceptance_criteria !== null) {
    const criteria = record.acceptance_criteria;
    if (!Array.isArray(criteria) || criteria.some((entry) => typeof entry !== 'string')) {
      throw new ContextError(CONTEXT_REASONS.RECORD_INVALID, '字段 acceptance_criteria 必须是字符串数组', {
        field: 'acceptance_criteria',
      });
    }
  }
  const wantedId = text(expectedId);
  if (wantedId !== '' && record.id !== wantedId) {
    throw new ContextError(CONTEXT_REASONS.ID_MISMATCH, `读到的记录是 ${record.id}，不是请求的 ${wantedId}`, {
      expectedId: wantedId,
      actualId: record.id,
    });
  }
  const kind = text(sourceType);
  if (!CHANGE_SOURCE_TYPES.includes(kind)) {
    throw new ContextError(CONTEXT_REASONS.RECORD_INVALID, `sourceType 必须是 ${CHANGE_SOURCE_TYPES.join('/')}`, { sourceType });
  }

  const acceptance = acceptanceCriteriaOf(record);
  const acceptanceCriteria = acceptance.items;
  const aiAcceptanceCriteria = aiAcceptanceTextOf(record);

  // 真实 1.0.4 的子系统项是 `{name, description}`（`name` 是 `SYS.example-sdk` 这类编号、`description`
  // 是中文名），契约形状是 `{code, name}`：编号进 code、中文名进 name，两种形状给同一个下游形状。
  const subSystems = asArray(record.sub_systems)
    .map((entry) => {
      if (typeof entry === 'string') return { code: text(entry), name: '' };
      const item = asObject(entry);
      const code = text(item.code) || text(item.name);
      const name = text(item.description) || (text(item.code) === '' ? '' : text(item.name));
      return { code, name };
    })
    .filter((entry) => entry.code !== '' || entry.name !== '');

  const userStories = asArray(record.user_stories).map((entry, index) => {
    // 故事项过同一张别名表（`summary` → `title` 在原生故事里同样成立），契约键优先。
    const story = fillAliases(asObject(entry));
    const code = text(story.code);
    return {
      id: text(story.id) || code || `#${index + 1}`,
      code,
      title: text(story.title),
      type: text(story.type),
      state: text(story.state),
      stage: text(story.stage),
      team: who(story.team),
      assignee: who(story.assignee),
      businessOwner: who(story.business_owner ?? story.businessOwner),
      releaseInfo: releaseInfoOf(story),
    };
  });

  const missingFields = [];
  // 负责人是三级兜底的结果，不能只看 `record.owner`（真实记录里这个键根本不存在）。
  const owner = ownerOf(record);
  // 只列"平台没给"的可选字段：`title`/`status` 上面已判为非空，永远不会出现在这里。
  for (const field of ['description', ...OPTIONAL_FIELDS]) {
    if (field === 'sub_systems' || field === 'user_stories') continue;
    if (field === 'owner') {
      if (owner === '') missingFields.push(field);
      continue;
    }
    if (text(record[field]) === '') missingFields.push(field);
  }
  if (acceptanceCriteria.length === 0) missingFields.push('acceptance_criteria');
  if (subSystems.length === 0) missingFields.push('sub_systems');
  if (userStories.length === 0) missingFields.push('user_stories');

  const revision = text(sourceRevision);
  const change = {
    changeId: text(record.id),
    title: text(record.title),
    status: text(record.status),
    type: text(record.type),
    owner,
    description: text(record.description),
    createdAt: text(record.created_at),
    acceptanceCriteria,
    acceptanceCriteriaSource: acceptance.source,
    aiAcceptanceCriteria,
    subSystems,
    userStories,
    releaseInfo: firstReleaseInfo(userStories),
    missingFields,
    // 指纹取**收到的原样**（`raw`）：契约键记录与旧行为逐字节一致，别名是我们对平台的解读，不是平台事实。
    sourceRevision: revision !== '' ? revision : `dop:${sha12(stableStringify(raw))}`,
    observedAt: text(at) || null,
    sourceType: kind,
    raw,
  };
  return change;
}

/**
 * 卡片里只保留契约内字段：`raw` 可能含企业侧额外字段，落盘产物不展示（AC-22/23）。
 *
 * 导出给装配层的只读 runner 复用（`service.read` 的 `change.read` 归一投影）：同一张卡与
 * 同一个工具的归一结果必须是同一份映射，不能各写一遍。
 */
export function displayableChange(change) {
  const item = asObject(change);
  if (!isPlainObject(change)) {
    throw new ContextError(CONTEXT_REASONS.RECORD_INVALID, 'change 必须是 normalizeChangeRecord 的产物', {});
  }
  const releaseInfo = asObject(item.releaseInfo);
  return {
    changeId: text(item.changeId),
    title: text(item.title),
    status: text(item.status),
    type: text(item.type),
    owner: text(item.owner),
    description: text(item.description),
    createdAt: text(item.createdAt),
    acceptanceCriteria: asArray(item.acceptanceCriteria).map((entry) => ({ index: Number(asObject(entry).index) || 0, text: text(asObject(entry).text) })),
    acceptanceCriteriaSource: text(item.acceptanceCriteriaSource) || null,
    aiAcceptanceCriteria: text(item.aiAcceptanceCriteria),
    subSystems: asArray(item.subSystems).map((entry) => ({ code: text(asObject(entry).code), name: text(asObject(entry).name) })),
    userStories: asArray(item.userStories).map((entry) => {
      const story = asObject(entry);
      return {
        id: text(story.id),
        code: text(story.code),
        title: text(story.title),
        type: text(story.type),
        state: text(story.state),
        stage: text(story.stage),
        team: text(story.team),
        assignee: text(story.assignee),
        businessOwner: text(story.businessOwner),
        releaseInfo: releaseInfoOf(story),
      };
    }),
    releaseInfo:
      text(releaseInfo.storyId) === ''
        ? null
        : { storyId: text(releaseInfo.storyId), value: releaseInfoOf({ releaseInfo: releaseInfo.value }), rule: text(releaseInfo.rule) || RELEASE_RULE },
    missingFields: asArray(item.missingFields).map((entry) => text(entry)).filter((entry) => entry !== ''),
    sourceRevision: text(item.sourceRevision) || null,
    observedAt: text(item.observedAt) || null,
    sourceType: text(item.sourceType) || null,
  };
}

/**
 * spawn 失败的类别与下一步（r9 / AC-3）：只认 detail 里的结构化字段，不解析 message。
 *
 * 非 spawn 的未知项**不加这两个键**——卡片对既有失败逐字不变（用例按 `deepEqual` 比对
 * `{field, reason, command}`），只有"命令没启动"这类可行动的失败才多说一句。
 */
function failureFaceOfUnknown(detail) {
  if (detail.spawnFailed !== true) return {};
  const face = {};
  const category = text(detail.category);
  const next = text(detail.next);
  if (category !== '') face.category = category;
  if (next !== '') face.next = next;
  return face;
}

/** 未知项三种入参：Error（适配器抛错）、读信封（service.read 的 unknown）、{field,reason,command}。 */
function toUnknown(entry, index) {
  const fail = (message) => new ContextError(CONTEXT_REASONS.UNKNOWN_INVALID, message, { index });
  if (entry instanceof Error) {
    const detail = asObject(entry.detail);
    const envelope = normalizeReadError({ action: entry.action ?? null, target: entry.target ?? null, error: entry });
    const field = text(detail.field) || who(entry.action) || who(entry.target);
    if (field === '') throw fail(`unknowns[${index}] 是错误对象但没有 field/action，无法指明哪项事实缺失`);
    return { field, reason: envelope.error_code, command: text(detail.command) || null, ...failureFaceOfUnknown(detail) };
  }
  if (!isPlainObject(entry)) throw fail(`unknowns[${index}] 必须是 Error、读信封或 {field,reason,command}`);
  const detail = asObject(entry.detail);
  const field = text(entry.field) || text(detail.field) || text(entry.action) || text(entry.target_ref);
  const reason = text(entry.reason) || text(entry.error_code);
  if (field === '' || reason === '') throw fail(`unknowns[${index}] 必须带 field 与 reason（取不到事实不得静默省略）`);
  return { field, reason, command: text(entry.command) || text(detail.command) || null, ...failureFaceOfUnknown(detail) };
}

function normalizeUnknowns(unknowns) {
  return asArray(unknowns).map((entry, index) => toUnknown(entry, index));
}

/**
 * 承建仓库段：**本包不判定**，只声明"这是外部事实"。
 *
 * 返回结构与 `normalizeBuilding` 的入参同族，`buildContextCard` 因此不需要额外分支；
 * `next_actions` 直接指向事实的主人（Gitee 工具），渲染时逐条列出——模型照着调即可，
 * 不必先猜一次再被拒绝。`reasons` 与 `reason` 同时给，是因为渲染按数组、单点判断按单值。
 */
export function externalRepoFacts() {
  return {
    status: 'unknown',
    reason: EXTERNAL_REPO_FACT_REASON,
    selected: null,
    candidates: [],
    reasons: [EXTERNAL_REPO_FACT_REASON],
    evidence: [],
    next_actions: [...EXTERNAL_REPO_FACT_NEXT_ACTIONS],
  };
}

/**
 * 承建判定必须是可核对的形状：状态、候选、证据、下一步四样都要对得上。
 *
 * `unknown` 是 r10 的常态（仓库事实在 Gitee 侧）：它**必须**带原因，否则"不知道"会被渲染成
 * 一句空话；`resolved` 必须给出 `selected`，且 `selected` 只能来自候选（不得引入候选之外的仓库）。
 */
export function normalizeBuilding(building) {
  if (!isPlainObject(building)) {
    throw new ContextError(
      CONTEXT_REASONS.BUILDING_INVALID,
      '上下文卡必须带承建仓库段（外部事实用 externalRepoFacts()）',
      {},
    );
  }
  const status = text(building.status);
  if (!BUILDING_STATUSES.includes(status)) {
    throw new ContextError(CONTEXT_REASONS.BUILDING_INVALID, `building.status 必须是 ${BUILDING_STATUSES.join('/')}`, { status });
  }
  const selected = text(building.selected) || null;
  const candidates = asArray(building.candidates).map((entry, index) => {
    const candidate = asObject(entry);
    const repo = text(candidate.repo);
    if (repo === '') throw new ContextError(CONTEXT_REASONS.BUILDING_INVALID, `candidates[${index}] 缺少仓库标识`, { index });
    const evidence = asArray(candidate.evidence).map((item) => {
      const evidenceItem = asObject(item);
      const kind = text(evidenceItem.kind);
      if (!EVIDENCE_KINDS.includes(kind)) {
        throw new ContextError(CONTEXT_REASONS.BUILDING_INVALID, `证据种类 ${kind || '（空）'} 未登记`, { kind });
      }
      return { kind, value: text(evidenceItem.value), source: text(evidenceItem.source) };
    });
    return { repo, evidence };
  });
  // 原因两种写法都收：`reasons: []`（历史形状）与 `reason: '(单值)'`（r10 的外部事实）。
  const reasons = [...asArray(building.reasons), text(building.reason)]
    .map((entry) => text(entry))
    .filter((entry, index, list) => entry !== '' && list.indexOf(entry) === index);
  // 下一步只收非空文本并去重：重复的指引等于噪音，空字符串等于"没有下一步"。
  const nextActions = asArray(building.next_actions)
    .map((entry) => text(entry))
    .filter((entry, index, list) => entry !== '' && list.indexOf(entry) === index);
  if (status === 'resolved' && selected === null) {
    throw new ContextError(CONTEXT_REASONS.BUILDING_INVALID, 'resolved 必须给出 selected', {});
  }
  if ((status === 'blocked' || status === 'unknown') && reasons.length === 0) {
    throw new ContextError(CONTEXT_REASONS.BUILDING_INVALID, `${status} 必须给出至少一条原因`, { status });
  }
  if (selected !== null && candidates.length > 0) {
    const wanted = selected.toLowerCase();
    if (!candidates.some((candidate) => candidate.repo.toLowerCase() === wanted)) {
      throw new ContextError(CONTEXT_REASONS.BUILDING_INVALID, `selected ${selected} 不在候选里（不得引入候选之外的仓库）`, { selected });
    }
  }
  return { status, selected, candidates, reasons, next_actions: nextActions };
}

const RELATED_KINDS = Object.freeze(['issues', 'prs']);

function normalizeRelated(related) {
  const item = asObject(related);
  const result = {};
  for (const kind of RELATED_KINDS) {
    result[kind] = asArray(item[kind])
      .map((entry, index) => {
        const object = asObject(entry);
        const number = Number.isInteger(object.number) ? object.number : Number.parseInt(text(object.number), 10);
        if (!Number.isInteger(number) || number <= 0) {
          throw new ContextError(CONTEXT_REASONS.RELATED_INVALID, `related.${kind}[${index}] 缺少正整数 number`, { kind, index });
        }
        return {
          number,
          title: text(object.title),
          state: text(object.state),
          url: text(object.url),
          matchedBy: text(object.matchedBy) || null,
        };
      })
      .sort((left, right) => left.number - right.number);
  }
  return result;
}

/** 来源必须能核对：种类、命令、时间或版本、证据类型，缺一不进卡片。 */
function normalizeSources(sources) {
  return asArray(sources).map((entry, index) => {
    const item = asObject(entry);
    const kind = text(item.kind);
    if (!SOURCE_KINDS.includes(kind)) {
      throw new ContextError(CONTEXT_REASONS.SOURCE_INVALID, `sources[${index}].kind 必须是 ${SOURCE_KINDS.join('/')}`, { index });
    }
    const command = text(item.command);
    if (command === '') throw new ContextError(CONTEXT_REASONS.SOURCE_INVALID, `sources[${index}] 必须带 command，否则无法复核`, { index });
    const at = text(item.at) || null;
    const sourceRevision = text(item.sourceRevision) || null;
    if (at === null && sourceRevision === null) {
      throw new ContextError(CONTEXT_REASONS.SOURCE_INVALID, `sources[${index}] 必须带 at 或 sourceRevision`, { index });
    }
    const sourceType = text(item.sourceType);
    if (!CHANGE_SOURCE_TYPES.includes(sourceType)) {
      throw new ContextError(CONTEXT_REASONS.SOURCE_INVALID, `sources[${index}].sourceType 必须是 ${CHANGE_SOURCE_TYPES.join('/')}`, { index });
    }
    return { kind, command, at, sourceRevision, sourceType };
  });
}

/** 假设来自澄清单（或调用方直接传入）：`H-n` 是唯一编号真源，文本/依据/影响缺一即不合格。 */
function normalizeAssumptions(assumptions, clarify) {
  // 调用方没给（或给了空表）时以澄清单为准：卡片上不能少掉清单里已记录的假设。
  const source = asArray(assumptions).length > 0 ? assumptions : asObject(clarify).assumptions;
  return asArray(source).map((entry, index) => {
    if (typeof entry === 'string') {
      if (text(entry) === '') throw new ContextError(CONTEXT_REASONS.ASSUMPTION_INVALID, `assumptions[${index}] 是空文本`, { index });
      return { id: `H-${index + 1}`, text: text(entry), basis: '', impactIfWrong: '' };
    }
    const item = asObject(entry);
    const value = text(item.text) || text(item.statement) || text(item.assumption);
    if (value === '') throw new ContextError(CONTEXT_REASONS.ASSUMPTION_INVALID, `assumptions[${index}] 缺少假设文本`, { index });
    return {
      id: text(item.id) || `H-${index + 1}`,
      text: value,
      basis: text(item.basis),
      impactIfWrong: text(item.impactIfWrong) || text(item.impact),
    };
  });
}

/** 澄清单进度进卡片是为了"别把未确认的歧义当已定"，不复制清单内容本身。 */
function normalizeClarify(clarify, assumptionCount) {
  const item = asObject(clarify);
  const gates = asArray(item.gate).length;
  const assumptions = asArray(item.assumptions).length;
  const version = Number.isInteger(item.version) ? item.version : null;
  const status = text(item.status);
  return {
    version,
    status: status === 'ready' || status === 'pending' ? status : 'pending',
    gateCount: gates,
    assumptionCount: item.assumptions === undefined ? assumptionCount : assumptions,
    revisionId: text(item.revisionId) || null,
  };
}

/**
 * 组装上下文卡。
 *
 * `changeId` 与 `change` 至少给一个：dop 读失败时卡片仍要能显示"你刚才问的是哪条变更"，
 * 此时 `change` 为 `null`，且必须至少带一条未知项（取不到事实却不写未知项 = 静默省略）。
 * `building` 必填（先跑 `resolveBuildingRepository`），状态 `blocked` 会把卡片标成 `blocked`。
 */
export function buildContextCard({
  changeId = null,
  change = null,
  building = null,
  related = {},
  sources = [],
  unknowns = [],
  assumptions = [],
  clarify = null,
} = {}) {
  const displayable = change === null || change === undefined ? null : displayableChange(change);
  const requested = text(changeId) || (displayable === null ? '' : text(displayable.changeId));
  if (requested === '') {
    throw new ContextError(CONTEXT_REASONS.RECORD_INVALID, '上下文卡至少要给出请求的变更号', {});
  }
  const normalizedUnknowns = normalizeUnknowns(unknowns);
  if (displayable === null && normalizedUnknowns.length === 0) {
    throw new ContextError(CONTEXT_REASONS.UNKNOWN_INVALID, '取不到变更记录时必须给出可见未知项（field/reason/command）', { changeId: requested });
  }
  const normalizedBuilding = normalizeBuilding(building);
  const normalizedAssumptions = normalizeAssumptions(assumptions, clarify);
  const status = displayable === null || normalizedBuilding.status === 'blocked' ? 'blocked' : 'ready';
  if (!CONTEXT_STATUSES.includes(status)) {
    throw new ContextError(CONTEXT_REASONS.RECORD_INVALID, `卡片状态必须是 ${CONTEXT_STATUSES.join('/')}`, { status });
  }
  return {
    changeId: requested,
    change: displayable,
    building: normalizedBuilding,
    related: normalizeRelated(related),
    sources: normalizeSources(sources),
    unknowns: normalizedUnknowns,
    assumptions: normalizedAssumptions,
    clarify: normalizeClarify(clarify, normalizedAssumptions.length),
    status,
  };
}

const inline = (value) => text(value).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ') || '（缺失）';
const cell = (value) => text(value).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ') || '—';

/** 单行代码片段：值里带反引号时改用双反引号围栏，避免把 Markdown 结构顶坏。 */
function code(value, fallback = '（缺失）') {
  const raw = text(value).replace(/\s*\n\s*/g, ' ');
  if (raw === '') return fallback;
  return raw.includes('`') ? `\`\` ${raw} \`\`` : `\`${raw}\``;
}

/**
 * 命令脱敏：endpoint 值、URL、绝对路径一律不进卡片（AC-22"路径与 endpoint 不落文档"）。
 * 只保留命令动作本身，人仍能照着复核；具体取值由环境注入，不在产物里留痕。
 */
function redactCommand(value) {
  const command = text(value);
  if (command === '') return '';
  return command
    .replace(/--endpoint(?:=|\s+)(?:"[^"]*"|'[^']*'|\S+)/g, `--endpoint ${ENDPOINT_PLACEHOLDER}`)
    .replace(/https?:\/\/\S+/g, ENDPOINT_PLACEHOLDER)
    .replace(/(^|\s)((?:~\/|\/|[A-Za-z]:[\\/])[^\s"'`]+)/g, (match, prefix, path) => {
      const parts = path.split(/[\\/]/).filter((part) => part !== '');
      return `${prefix}${parts.length > 0 ? parts[parts.length - 1] : path}`;
    });
}

/** 一条证据的读法：`kind` = `value`（来源）。照着就能回平台查。 */
const evidenceLine = (item) => `${code(item.kind)} = ${code(item.value)}（来源 ${code(item.source, '（未标注）')}）`;

/** 承建仓库段的外部指引：没有下一步时明确写"见下一步"，不留一句悬空的 unknown。 */
function nextActionsText(building) {
  const actions = asArray(building.next_actions)
    .map((entry) => text(entry))
    .filter((entry) => entry !== '');
  if (actions.length === 0) return '见"下一步"';
  return actions.map((name) => code(name)).join(' / ');
}

function releaseText(release) {
  const value = asObject(release);
  const parts = [code(value.releaseNum), inline(value.releaseName)];
  if (text(value.releaseDate) !== '') parts.push(`日期 ${inline(value.releaseDate)}`);
  if (text(value.releaseStage) !== '') parts.push(`阶段 ${inline(value.releaseStage)}`);
  return parts.join(' · ');
}

/**
 * 渲染成 Markdown（`context.md` 正文）。结构固定：卡 → 验收条件 → 用户故事 → 承建判定 →
 * 关联 Issue/PR → 已记录假设 → 未知项 → 来源 → 下一步，空段显式写"无"而不留白。
 */
export function renderContextCard(card) {
  const source = asObject(card);
  const change = isPlainObject(source.change) ? source.change : null;
  const building = asObject(source.building);
  const related = asObject(source.related);
  const unknowns = asArray(source.unknowns).map(asObject);
  const sources = asArray(source.sources).map(asObject);
  const assumptions = asArray(source.assumptions).map(asObject);
  const clarify = asObject(source.clarify);
  const status = text(source.status) || 'blocked';
  const changeId = text(source.changeId) || text(change?.changeId) || '（缺变更号）';
  const lines = [];

  lines.push(`# 上下文卡 — ${changeId}`, '');
  if (status === 'ready') {
    lines.push('- 状态：`ready`（可推进）');
  } else {
    lines.push('- 状态：`blocked`（**只阻断写动作**，读取与信息展示照常）');
  }
  if (change === null) {
    lines.push('- 变更：（读取失败，见"未知项"）');
  } else {
    lines.push(`- 变更：${inline(change.title)}`);
    const platform = [`状态 ${code(change.status)}`];
    if (text(change.type) !== '') platform.push(`类型 ${code(change.type)}`);
    if (text(change.owner) !== '') platform.push(`负责人 ${inline(change.owner)}`);
    if (text(change.createdAt) !== '') platform.push(`创建 ${inline(change.createdAt)}`);
    lines.push(`- 平台字段：${platform.join('；')}`);
    if (text(change.description) !== '') lines.push(`- 描述：${inline(change.description)}`);
    if (asArray(change.missingFields).length > 0) {
      lines.push(`- 缺失字段：${asArray(change.missingFields).map((field) => code(field)).join('、')}`);
    }
    const release = change.releaseInfo === null || change.releaseInfo === undefined ? null : asObject(change.releaseInfo);
    if (release === null) {
      lines.push(`- 排期：（所有故事的 \`release_info\` 均为空；规则 \`${RELEASE_RULE}\`）`);
    } else {
      lines.push(`- 排期：${releaseText(release.value)}（来自故事 ${code(release.storyId)}；规则 \`${RELEASE_RULE}\`）`);
    }
    const subSystems = asArray(change.subSystems).map(asObject);
    lines.push(
      `- 承建系统：${subSystems.length === 0 ? '（平台未给 `sub_systems`；承建仓库段因此只能是 `unknown`）' : subSystems.map((item) => [code(item.code, ''), inline(item.name)].filter((part) => part !== '').join(' · ')).join('；')}`,
    );
  }
  if (text(building.status) === 'resolved') {
    lines.push(`- 承建仓库：${code(building.selected)}（候选 ${asArray(building.candidates).length} 个，依据见"承建仓库"）`);
  } else if (text(building.status) === 'unknown') {
    lines.push(`- 承建仓库：（外部事实 ${code(EXTERNAL_REPO_FACT_REASON)} → ${nextActionsText(building)}）`);
  } else {
    lines.push(`- 承建仓库：（未确定：${asArray(building.reasons).map((reason) => code(reason)).join('、') || '（缺原因）'}）`);
  }
  if (clarify.version === null || clarify.version === undefined) {
    lines.push('- 澄清单：尚未生成（硬门禁项与已记录假设以本卡的"已记录假设"为准）');
  } else {
    const revision = text(clarify.revisionId) === '' ? '' : ` · 修订标识 ${code(clarify.revisionId)}`;
    lines.push(`- 澄清单：v${clarify.version} · ${code(clarify.status)} · 硬门禁 ${clarify.gateCount} 项 · 已记录假设 ${clarify.assumptionCount} 条${revision}`);
  }
  lines.push('');

  lines.push('## 验收条件（逐条编号；交付计划必须逐条绑定）', '');
  const criteria = change === null ? [] : asArray(change.acceptanceCriteria).map(asObject);
  const criteriaSource = change === null ? '' : text(change.acceptanceCriteriaSource);
  if (criteria.length === 0) {
    lines.push('（平台未提供 `acceptance_criteria`：不能据此制定交付计划，见"未知项"。）', '');
  } else {
    // 来源写清楚：故事上的验收条件与 AI 回写的验收条件都能用，但读者要知道自己看的是哪一种。
    if (criteriaSource === 'story_ac') lines.push('（来源：故事 `userStory.storyAC`，HTML 已转纯文本）', '');
    else if (criteriaSource === 'ai_ac') lines.push('（来源：平台回写的 `aiAcceptanceCriteria`——不是平台原始验收条件，交付前需人工确认）', '');
    criteria.forEach((item) => lines.push(`${Number(item.index) || 0}. ${inline(item.text)}`));
    // 平台回写的 AI 验收标准单独一行：它不顶替平台原始验收条件，但复核要能看见上一次分析写了什么。
    const aiAc = change === null ? '' : text(change.aiAcceptanceCriteria);
    if (aiAc !== '' && criteriaSource !== 'ai_ac') lines.push('', `（AI 验收标准，平台已回写，供复核：${inline(aiAc)}）`);
    lines.push('');
  }

  lines.push(`## 用户故事（排期取自 \`release_info\` 首个非空：\`${RELEASE_RULE}\`）`, '');
  const stories = change === null ? [] : asArray(change.userStories).map(asObject);
  if (stories.length === 0) {
    lines.push('无：平台未返回 `user_stories`（排期因此不可得）。', '');
  } else {
    const releaseAnchor = change === null ? '' : text(asObject(change.releaseInfo).storyId);
    lines.push('| # | 故事 | 标题 | 状态 | 阶段 | 排期 |', '|---|---|---|---|---|---|');
    stories.forEach((story, index) => {
      const info = asObject(story.releaseInfo);
      const release = Object.keys(info).length === 0 ? '—' : releaseText(info);
      const anchor = releaseAnchor !== '' && (text(story.id) === releaseAnchor || text(story.code) === releaseAnchor) ? '（首个非空）' : '';
      const title = text(story.title) === '' ? '—' : `${cell(story.title)}${anchor}`;
      lines.push(`| ${index + 1} | ${code(story.code || story.id, '—')} | ${title} | ${cell(story.state)} | ${cell(story.stage)} | ${release} |`);
    });
    lines.push('');
  }

  lines.push('## 承建仓库（外部事实：本包不判定，也不按变更号文本推断，AC-12）', '');
  if (text(building.status) === 'resolved') {
    lines.push(`- 结果：\`resolved\` → ${code(building.selected)}`);
  } else if (text(building.status) === 'unknown') {
    lines.push(`- 结果：\`unknown\`（${code(EXTERNAL_REPO_FACT_REASON)}）：仓库事实归 \`@heluo/forge-plugin-gitee\`，本卡只给指引，不猜第二个答案`);
    lines.push(`- 下一步：${nextActionsText(building)}`);
  } else {
    lines.push('- 结果：`blocked`（事实不全，不猜仓库）');
    lines.push(`- 原因：${asArray(building.reasons).map((reason) => code(reason)).join('、') || '（缺原因）'}`);
  }
  const candidates = asArray(building.candidates).map(asObject);
  if (text(building.status) !== 'unknown') {
    if (candidates.length === 0) {
      lines.push('- 候选：无（承建系统未声明，或可见仓库清单为空/不可得）');
    } else {
      if (candidates.length > 1) lines.push('- 候选（按仓库名排序；由人在候选中选定后重跑）：');
      else lines.push('- 候选与依据：');
      candidates.forEach((candidate, index) => {
        const evidence = asArray(candidate.evidence).map(asObject);
        const prefix = candidates.length > 1 ? `  ${index + 1}. ${code(candidate.repo)}` : `  - ${code(candidate.repo)}`;
        lines.push(prefix);
        if (evidence.length === 0) {
          lines.push('    - 依据：（缺失：没有命中证据的候选不可当作已确定）');
        } else {
          evidence.forEach((item) => lines.push(`    - ${evidenceLine(item)}`));
        }
      });
    }
  }
  if (text(building.status) === 'resolved') {
    lines.push('- 证据来源：`dop.sub_systems` + Gitee 仓库读（`forge_gitee_repository_read`）；不按变更号文本推断仓库（AC-12）');
  }
  lines.push('');

  lines.push('## 关联 Issue / PR（由 Gitee 工具读取；本卡只列调用方已确认能对应上的对象）', '');
  const issues = asArray(related.issues).map(asObject);
  const prs = asArray(related.prs).map(asObject);
  const relatedLine = (label, list) => {
    if (list.length === 0) return `- ${label}：无`;
    return `- ${label}：${list
      .map((item) => `#${item.number}「${inline(item.title)}」（${cell(item.state)}${text(item.matchedBy) === '' ? '' : `；对应依据 ${code(item.matchedBy)}`}）`)
      .join('；')}`;
  };
  lines.push(relatedLine('Issue', issues), relatedLine('PR', prs));
  if (issues.length === 0 && prs.length === 0) {
    lines.push(`- 查询入口：${code('forge_gitee_issue_read')} / ${code('forge_gitee_pr_read')}（本包不再聚合仓库侧对象）`);
  }
  lines.push('');

  lines.push('## 已记录假设（H-n；不阻断推进，完成报告逐条复核）', '');
  if (assumptions.length === 0) {
    lines.push('无：当前没有需要记录为假设的取舍。', '');
  } else {
    assumptions.forEach((item, index) => {
      const extra = [];
      if (text(item.basis) !== '') extra.push(`依据：${inline(item.basis)}`);
      if (text(item.impactIfWrong) !== '') extra.push(`若不成立：${inline(item.impactIfWrong)}`);
      lines.push(`- ${code(item.id || `H-${index + 1}`)} ${inline(item.text)}${extra.length === 0 ? '' : `（${extra.join('；')}）`}`);
    });
    lines.push('');
  }

  lines.push('## 未知项（取不到的事实不省略）', '');
  if (unknowns.length === 0) {
    lines.push('无：本次读取没有失败项（事实仍以"来源"的时间戳与版本为准）。', '');
  } else {
    unknowns.forEach((item) => {
      const command = text(item.command) === '' ? '' : `（命令：${code(redactCommand(item.command))}）`;
      // 失败面第三出口（r9 / AC-3）：没启动的项追加类别与下一步，让人知道"去哪儿改"。
      const category = text(item.category) === '' ? '' : ` · 类别 ${code(item.category)}`;
      const next = text(item.next) === '' ? '' : ` · 下一步 ${item.next}`;
      lines.push(`- ${code(item.field)}：${code(item.reason)}${command}${category}${next}`);
    });
    lines.push('');
  }

  lines.push('## 来源（可核对）', '');
  if (sources.length === 0) {
    lines.push('无：本卡没有任何带来源的事实，不得作为完成证据。', '');
  } else {
    sources.forEach((item) => {
      const parts = [code(item.kind), code(redactCommand(item.command))];
      if (text(item.at) !== '') parts.push(`at=${inline(item.at)}`);
      if (text(item.sourceRevision) !== '') parts.push(`rev=${code(item.sourceRevision)}`);
      parts.push(`类型 ${code(item.sourceType)}`);
      lines.push(`- ${parts.join(' · ')}`);
    });
    lines.push('');
  }

  lines.push('## 下一步（按顺序，不跳步）', '');
  if (change === null) {
    lines.push('1. 先恢复业务事实读取：确认 dop 已配置且可用（路径与 endpoint 由环境注入，不在本卡展示）；');
    lines.push(`2. 重跑 \`devops-change ${changeId}\` 重新聚合，不手工补写上下文卡；`);
    lines.push('3. 事实恢复前不创建 Issue/PR、不写澄清记录。');
  } else if (text(building.status) === 'unknown') {
    lines.push(`1. 取仓库事实：\`${EXTERNAL_REPO_FACT_NEXT_ACTIONS[0]}\`（承建仓库）与 \`${EXTERNAL_REPO_FACT_NEXT_ACTIONS[1]}\`（关联 Issue）；`);
    lines.push('2. 把上一步的事实与本卡一起用 `forge_devops_artifact_write`（kind=context）落盘，不手工补写卡片；');
    lines.push('3. 写动作在 `@heluo/forge-plugin-gitee`：默认拒绝，需在 profile 显式登记动作并带 `confirm{repo,object}`。');
  } else if (text(building.status) === 'blocked') {
    lines.push('1. 先补齐事实缺口：重跑读取或补齐 dop 变更记录（如 `sub_systems`），本包不猜第二个答案；');
    lines.push(`2. 重跑 \`devops-change ${changeId}\` 重新聚合；`);
    lines.push('3. 事实恢复前不把这张卡当作"已确认"。');
  } else {
    lines.push('1. 生成澄清单：硬门禁项须人工确认，其余歧义记为 `H-n` 假设；');
    lines.push('2. 生成交付计划：逐条验收条件绑定实现项与验证方式；');
    lines.push(`3. 实现并提交：提交信息以 \`[${changeId}]\` 开头，不合规即拒绝；`);
    lines.push('4. 交叉审查：模型名与 commit 绑定，人工确认栏单独填写；');
    lines.push('5. 完成报告：逐条证据 + 假设复核，关闭就绪只判定不执行。');
  }
  return lines.join('\n');
}
