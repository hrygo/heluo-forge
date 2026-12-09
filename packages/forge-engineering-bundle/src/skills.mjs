/**
 * 按需企业 Skill 与规范条款装配。
 *
 * 只做三件事：按适用性挑选条款、把选中的条款注册为"只读运行时技能"、给出加载记录与
 * 上下文开销。加载不写仓库、不建 Issue、不做"合规通过"结论；模型不能自动冒用企业入口。
 */
import { readFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';

export class EnterpriseSkillError extends Error {
  constructor(message, code, details = undefined) {
    super(message);
    this.name = 'EnterpriseSkillError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const LEVELS = new Set(['hard', 'advice']);
const STATUSES = new Set(['active', 'expired']);

/**
 * 随包分发的 provider 的标准优先级，与宿主 `BUNDLED_SKILL_RANK` 同值（rc.5 `dsh-skill`
 * lib/index.js:23）。写死而不 import 宿主包：本模块在离线用例里也要能装载，且这个数字是
 * 宿主公开的稳定契约，升级时由契约测试比对。
 */
const BUNDLED_SKILL_RANK = 600;

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return undefined;
    throw error;
  }
}

const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/u;
const SKILL_NAME_MAX = 64;
const SKILL_DESCRIPTION_MAX = 1024;

function invalidFrontmatter(clauseId, problem) {
  throw new EnterpriseSkillError(
    `clause "${clauseId}" has invalid skill frontmatter: ${problem}`,
    'ENTERPRISE_SKILL_FRONTMATTER_INVALID',
    { id: clauseId, problem },
  );
}

function unquoteYamlScalar(value) {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * Split an optional Agent Skills YAML frontmatter block off a clause body.
 *
 * Only the flat `key: value` subset is parsed. Unknown keys are ignored so the
 * format can grow without breaking this loader; `name` and `description` are
 * validated because the host discovery face depends on them. A body without
 * frontmatter is returned untouched, so existing clause packs keep loading
 * byte-identically.
 *
 * @param {string} text raw file contents
 * @param {{id: string, bodyPath: string}} clause clause id and pack-relative body path
 * @returns {{body: string, frontmatter: Record<string, string> | undefined}}
 */
function stripSkillFrontmatter(text, { id, bodyPath }) {
  if (!text.startsWith('---\n')) return { body: text, frontmatter: undefined };
  const lines = text.split('\n');
  const close = lines.indexOf('---', 1);
  if (close === -1) invalidFrontmatter(id, 'the opening "---" is not closed by a "---" line');
  const fields = new Map();
  for (let index = 1; index < close; index += 1) {
    const line = lines[index];
    if (line.trim().length === 0) continue;
    const match = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/u.exec(line);
    if (match === null) invalidFrontmatter(id, `line ${index + 1} is not a simple "key: value" pair`);
    fields.set(match[1], unquoteYamlScalar(match[2].trim()));
  }
  const name = fields.get('name');
  if (typeof name !== 'string' || name.length === 0) invalidFrontmatter(id, 'the required "name" key is missing');
  if (name.length > SKILL_NAME_MAX) invalidFrontmatter(id, `name is ${name.length} characters, above the ${SKILL_NAME_MAX} limit`);
  if (!SKILL_NAME_PATTERN.test(name)) invalidFrontmatter(id, `name "${name}" must be lowercase kebab-case`);
  const directory = basename(dirname(bodyPath));
  if (name !== directory) invalidFrontmatter(id, `name "${name}" does not match its directory "${directory}"`);
  const description = fields.get('description');
  if (typeof description !== 'string' || description.trim().length === 0) {
    invalidFrontmatter(id, 'the required "description" key is missing or empty');
  }
  if (description.length > SKILL_DESCRIPTION_MAX) {
    invalidFrontmatter(id, `description is ${description.length} characters, above the ${SKILL_DESCRIPTION_MAX} limit`);
  }
  if (/^[>|][+-]?$/u.test(description)) invalidFrontmatter(id, 'description must be a single line, not a YAML block scalar');
  return {
    body: lines.slice(close + 1).join('\n').replace(/^\n+/u, ''),
    frontmatter: Object.freeze(Object.fromEntries(fields)),
  };
}

function resolveClausePath(clause, pack) {
  const raw = clause?.body;
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new EnterpriseSkillError(`clause "${clause?.id ?? '(unnamed)'}" needs a body path`, 'ENTERPRISE_CLAUSE_INVALID');
  }
  if (isAbsolute(raw)) {
    throw new EnterpriseSkillError(`clause body "${raw}" must be relative to the pack root`, 'ENTERPRISE_PATH_ABSOLUTE', { path: raw });
  }
  const normalized = normalize(raw);
  if (normalized === '..' || normalized.startsWith(`..${sep}`) || normalized.includes(`${sep}..${sep}`)) {
    throw new EnterpriseSkillError(`clause body "${raw}" escapes the pack root`, 'ENTERPRISE_PATH_TRAVERSAL', { path: raw });
  }
  return { path: join(pack.root, normalized), bodyPath: normalized };
}

/**
 * 宿主 `resourceBase`（rc.5 渲染为 “Base directory for this skill: <path>”）。
 *
 * 必须精确到**正文所在目录**：provider 传 `skills/` 还会让 `references/*.md` 这类相对
 * 引用解析到 `skills/references/`，正文里的按需读取路径就全错。
 *
 * @param {string} root clause pack 的根目录
 * @param {string} bodyPath 相对根目录的正文路径
 * @returns {{kind: 'directory', path: string}}
 */
export function resourceBaseOf(root, bodyPath) {
  return Object.freeze({ kind: 'directory', path: dirname(resolve(root, bodyPath)) });
}

/**
 * Read a clause pack (index + clause bodies). Reading never writes.
 *
 * @param {{root: string, index?: object}} input
 */
export function loadClausePack(input) {
  const root = input.root;
  const indexPath = join(root, input.indexFile ?? 'clauses.json');
  let index = input.index;
  if (index === undefined) {
    const text = readText(indexPath);
    if (text === undefined) {
      throw new EnterpriseSkillError(`clause index "${indexPath}" does not exist`, 'ENTERPRISE_INDEX_MISSING', { path: indexPath });
    }
    try {
      index = JSON.parse(text);
    } catch (error) {
      throw new EnterpriseSkillError(`clause index "${indexPath}" is not valid JSON: ${error.message}`, 'ENTERPRISE_INDEX_INVALID');
    }
  }
  const clauses = index?.clauses;
  if (!Array.isArray(clauses) || clauses.length === 0) {
    throw new EnterpriseSkillError('clause pack needs at least one clause', 'ENTERPRISE_INDEX_INVALID');
  }
  const seen = new Set();
  const normalized = clauses.map((clause) => {
    const id = clause?.id;
    if (typeof id !== 'string' || id.trim().length === 0) {
      throw new EnterpriseSkillError('every clause needs an id', 'ENTERPRISE_CLAUSE_INVALID');
    }
    if (seen.has(id)) throw new EnterpriseSkillError(`duplicate clause id "${id}"`, 'ENTERPRISE_CLAUSE_DUPLICATE', { id });
    seen.add(id);
    if (!LEVELS.has(clause.level)) {
      throw new EnterpriseSkillError(`clause "${id}" level must be hard or advice`, 'ENTERPRISE_CLAUSE_INVALID', { id });
    }
    const status = clause.status ?? 'active';
    if (!STATUSES.has(status)) {
      throw new EnterpriseSkillError(`clause "${id}" status must be active or expired`, 'ENTERPRISE_CLAUSE_INVALID', { id });
    }
    const appliesTo = Array.isArray(clause.appliesTo) ? clause.appliesTo : [];
    for (const target of appliesTo) {
      if (typeof target?.system !== 'string' || target.system.length === 0) {
        throw new EnterpriseSkillError(`clause "${id}" appliesTo needs a system`, 'ENTERPRISE_CLAUSE_INVALID', { id });
      }
    }
    const located = resolveClausePath(clause, { root });
    const raw = readText(located.path);
    if (raw === undefined) {
      throw new EnterpriseSkillError(`clause "${id}" body "${clause.body}" is missing`, 'ENTERPRISE_CLAUSE_BODY_MISSING', { id, path: clause.body });
    }
    // 标准 Agent Skill 以 `---` frontmatter 声明 name/description；宿主的发现面只需要正文，
    // 所以这里把前置元数据校验并剥离，`content`/`bytes` 都以剥离后的正文为准。
    const { body } = stripSkillFrontmatter(raw, { id, bodyPath: located.bodyPath });
    return Object.freeze({
      id,
      title: clause.title ?? id,
      level: clause.level,
      status,
      owner: clause.owner ?? 'unassigned',
      summary: clause.summary ?? '',
      appliesTo: Object.freeze(appliesTo.map((target) => Object.freeze({ system: target.system, versions: Object.freeze(target.versions ?? []) }))),
      references: Object.freeze(clause.references ?? []),
      body,
      bodyPath: located.bodyPath,
      bytes: Buffer.byteLength(body, 'utf8'),
      key: clause.key ?? id,
      decision: clause.decision,
    });
  });
  return Object.freeze({ root, version: index.version ?? 1, clauses: Object.freeze(normalized) });
}

function versionApplies(range, version) {
  if (!Array.isArray(range) || range.length === 0) return true;
  if (typeof version !== 'string' || version.length === 0) return false;
  return range.some((entry) => typeof entry === 'string' && (entry === version || entry === '*' || entry.endsWith('.*') && version.startsWith(entry.slice(0, -1))));
}

function tidOf(text) {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3);
}

/**
 * Select only the clauses that apply to the task's systems and versions.
 *
 * @param {{pack: object, systems: {name: string, version?: string}[], budgetTokens?: number}} input
 */
export function selectClauses({ pack, systems = [], budgetTokens }) {
  const selected = [];
  const excluded = [];
  for (const clause of pack.clauses) {
    if (clause.status === 'expired') {
      excluded.push({ id: clause.id, reason: 'expired', owner: clause.owner });
      continue;
    }
    if (clause.appliesTo.length === 0) {
      selected.push(clause);
      continue;
    }
    const applicable = clause.appliesTo.some((target) => systems.some((system) => system?.name === target.system && versionApplies(target.versions, system.version)));
    if (applicable) selected.push(clause);
    else excluded.push({ id: clause.id, reason: 'not-applicable', owner: clause.owner, appliesTo: clause.appliesTo.map((target) => target.system) });
  }
  const conflicts = [];
  const byKey = new Map();
  for (const clause of selected.filter((entry) => entry.level === 'hard')) {
    const group = byKey.get(clause.key) ?? [];
    group.push(clause);
    byKey.set(clause.key, group);
  }
  for (const [key, group] of byKey) {
    const decisions = new Set(group.map((clause) => clause.decision ?? clause.id));
    if (group.length > 1 && decisions.size > 1) {
      conflicts.push({ key, owners: group.map((clause) => clause.owner), clauses: group.map((clause) => clause.id) });
    }
  }
  const hard = selected.filter((clause) => clause.level === 'hard');
  const advice = selected.filter((clause) => clause.level === 'advice');
  const bytes = selected.reduce((total, clause) => total + clause.bytes, 0);
  const estimatedTokens = selected.reduce((total, clause) => total + tidOf(clause.body), 0);
  const overBudget = budgetTokens !== undefined && estimatedTokens > budgetTokens;
  if (overBudget) {
    throw new EnterpriseSkillError(
      `selected clauses need about ${estimatedTokens} tokens, above the ${budgetTokens} budget; select fewer systems instead of injecting everything`,
      'ENTERPRISE_BUDGET_EXCEEDED',
      { estimatedTokens, budgetTokens, selected: selected.map((clause) => clause.id) },
    );
  }
  return Object.freeze({
    selected: Object.freeze(selected),
    hard: Object.freeze(hard),
    advice: Object.freeze(advice),
    excluded: Object.freeze(excluded),
    conflicts: Object.freeze(conflicts),
    budget: Object.freeze({ clauses: selected.length, bytes, estimatedTokens, limit: budgetTokens ?? null }),
    loadRecord: Object.freeze({
      pack: pack.version,
      loaded: selected.map((clause) => ({ id: clause.id, level: clause.level, owner: clause.owner, references: clause.references })),
      skipped: excluded,
      conflicts,
    }),
  });
}

function normalizeSkillIdentifier(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9-]/gu, '-');
}

function skillNameOf(clause, namePrefix = 'enterprise') {
  return normalizeSkillIdentifier(`${namePrefix}-${clause.id}`);
}

/**
 * 为待注册硬条款计算归一化 Skill 名，并在任何宿主注册调用前检查名称唯一性。
 * Provider 与直接注册共用本规划入口，避免两条路径对归一化或冲突诊断出现分叉。
 *
 * @param {{hard: readonly object[]}} selection
 * @param {string} [namePrefix]
 * @returns {readonly {clause: object, name: string}[]}
 */
function planEnterpriseSkillRegistrations(selection, namePrefix = 'enterprise') {
  const byName = new Map();
  const entries = [];
  for (const clause of selection.hard) {
    const name = skillNameOf(clause, namePrefix);
    const group = byName.get(name);
    if (group === undefined) byName.set(name, [clause]);
    else group.push(clause);
    entries.push(Object.freeze({ clause, name }));
  }
  const conflicts = [];
  for (const [name, group] of byName) {
    if (group.length > 1) {
      conflicts.push(Object.freeze({
        name,
        clauses: Object.freeze(group.map((clause) => clause.id)),
      }));
    }
  }
  if (conflicts.length > 0) {
    const summary = conflicts
      .map((entry) => `"${entry.name}" (clauses: ${entry.clauses.map((id) => `"${id}"`).join(', ')})`)
      .join('; ');
    throw new EnterpriseSkillError(
      `skill name conflict before registration: ${summary}`,
      'ENTERPRISE_SKILL_NAME_CONFLICT',
      Object.freeze({ conflicts: Object.freeze(conflicts) }),
    );
  }
  return Object.freeze(entries);
}

/**
 * 发现面与正文面共用的 whenToUse 文案：可见性由 `policy` 决定，文案必须跟着策略走，
 * 否则 `list()` 里写「由用户显式触发」、候选上却是 `modelInvocable: true`，自相矛盾。
 *
 * @param {string[]} systems 条款适用系统名
 * @param {{modelInvocable: boolean, userInvocable: boolean}} policy
 * @returns {string}
 */
function whenToUseFor(systems, policy) {
  const scope = systems.length > 0 ? systems.join('、') : '企业规范';
  return policy.modelInvocable
    ? `当任务涉及 ${scope}、或指令显式点名本技能时按需加载；交接执行前需用户确认`
    : `当任务涉及 ${scope} 时按需加载；由用户显式触发`;
}

/**
 * Register the selected clauses as readonly, user-invocable enterprise skills.
 * Registration performs no writes and never claims compliance.
 *
 * @param {{skills: object}} ctx host context providing `skills`
 * @param {{selection: object, namePrefix?: string, invocation?: object, root?: string}} input
 */
export function registerEnterpriseSkills(ctx, { selection, namePrefix = 'enterprise', invocation, root } = {}) {
  const skills = ctx?.skills;
  if (skills === undefined || typeof skills.register !== 'function') {
    throw new EnterpriseSkillError('host has no skills service to register enterprise skills on', 'ENTERPRISE_HOST_UNAVAILABLE');
  }
  const entries = planEnterpriseSkillRegistrations(selection, namePrefix);
  const policy = Object.freeze({
    modelInvocable: invocation?.modelInvocable ?? false,
    userInvocable: invocation?.userInvocable ?? true,
  });
  const registered = [];
  for (const { clause, name } of entries) {
    const dispose = skills.register({
      name,
      description: clause.summary.length > 0 ? clause.summary : clause.title,
      whenToUse: whenToUseFor(clause.appliesTo.map((target) => target.system), policy),
      content: clause.body,
      // rc.5 的 `register()` 自己不补 `source`，而随后的 `get()` 校验它必须是字符串；
      // 直接注册读到的来源就是 `custom`（既有契约测试钉住这个值，不借这次改动改语义）。
      source: 'custom',
      invocation: policy,
      ...(typeof root === 'string' && root.length > 0 && typeof clause.bodyPath === 'string'
        ? { resourceBase: resourceBaseOf(root, clause.bodyPath), path: resolve(root, clause.bodyPath) }
        : {}),
      metadata: { owner: clause.owner, level: clause.level, references: clause.references },
    });
    registered.push({ id: clause.id, name, dispose });
  }
  return Object.freeze({
    invocation: policy,
    registered: Object.freeze(registered.map(({ id, name }) => ({ id, name }))),
    dispose: () => {
      for (const entry of registered) entry.dispose?.();
    },
  });
}

/**
 * Register the selected clauses through the host lazy provider path.
 *
 * Shape verified by the host probe (`skills-registry-discovery-and-load`;
 * probe record pinned in the enterprise design doc): `registerProvider`
 * takes a factory returning
 * `{ name, list, get }`; `list()` yields summaries WITHOUT the body and
 * `get(name)` returns the body on demand. If the host has no provider entry,
 * this throws and the caller falls back to direct registration (eager body).
 * Provider-path availability on newer hosts is NOT RUN here.
 *
 * @param {{skills: object}} ctx host context providing `skills`
 * @param {{selection: object, namePrefix?: string, invocation?: object, root?: string}} input
 */
export function registerEnterpriseSkillsViaProvider(ctx, { selection, namePrefix = 'enterprise', invocation, root } = {}) {
  const skills = ctx?.skills;
  if (skills === undefined || typeof skills.registerProvider !== 'function') {
    throw new EnterpriseSkillError('host has no skills provider entry for enterprise skills', 'ENTERPRISE_PROVIDER_UNAVAILABLE');
  }
  const entries = planEnterpriseSkillRegistrations(selection, namePrefix);
  const policy = Object.freeze({
    modelInvocable: invocation?.modelInvocable ?? false,
    userInvocable: invocation?.userInvocable ?? true,
  });
  const providerName = normalizeSkillIdentifier(`${namePrefix}-clauses`);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const byClauseId = new Map(entries.map((entry) => [entry.clause.id, entry]));
  const hasRoot = typeof root === 'string' && root.length > 0;
  // 发现面与正文面共用同一个候选构造：宿主拿 `list()` 的候选去 `get()`，
  // 两处字段一旦分叉，`get(候选)` 就会按另一个名字查不到正文（r12 的 D-2）。
  const candidateFor = ({ clause, name }) => ({
    name,
    description: clause.summary.length > 0 ? clause.summary : clause.title,
    whenToUse: whenToUseFor(clause.appliesTo.map((target) => target.system), policy),
    provider: providerName,
    // 宿主 `validateCandidate` 的硬要求：source 非空字符串、rank 有限数、provider 与注册名一致。
    // 这份 Skill 随包分发，用 `bundled` + 宿主 `BUNDLED_SKILL_RANK`（600）；rank 写 0 会
    // 让它和运行时注册的 Skill 抢同一个优先级槽，发现顺序就不再由宿主策略决定。
    source: 'bundled',
    rank: BUNDLED_SKILL_RANK,
    invocation: policy,
    locator: { clause: clause.id },
    ...(hasRoot && typeof clause.bodyPath === 'string'
      ? { resourceBase: resourceBaseOf(root, clause.bodyPath), path: resolve(root, clause.bodyPath) }
      : {}),
    metadata: { owner: clause.owner, level: clause.level, references: clause.references },
  });
  const entryOf = (request) => {
    // 宿主 `get()` 交来的是 **candidate**；历史调用方直接传 name 字符串。两种都要认，
    // 未命中一律返回 undefined，交给宿主报 `SKILL_NOT_FOUND`，不抛自己的错误类型。
    if (typeof request === 'string') {
      if (request.length === 0) return undefined;
      return byName.get(request) ?? byClauseId.get(request);
    }
    const clauseId = request?.locator?.clause;
    if (typeof clauseId === 'string' && clauseId.length > 0) {
      const matched = byClauseId.get(clauseId);
      if (matched === undefined) return undefined;
      if (typeof request.name === 'string' && request.name.length > 0 && request.name !== matched.name) {
        return undefined;
      }
      return matched;
    }
    const name = request?.name;
    if (typeof name === 'string' && name.length > 0) return byName.get(name);
    return undefined;
  };
  const dispose = skills.registerProvider(() => ({
    name: providerName,
    list: async () => entries.map(candidateFor),
    get: async (request) => {
      const entry = entryOf(request);
      if (entry === undefined) return undefined;
      return { ...candidateFor(entry), content: entry.clause.body };
    },
  }));
  return Object.freeze({
    invocation: policy,
    provider: providerName,
    registered: Object.freeze(entries.map(({ clause, name }) => ({ id: clause.id, name }))),
    dispose: () => dispose?.(),
  });
}

/** Hard requirements that must be visible before the given action runs. */
export function preActionConstraints({ selection, action }) {
  return Object.freeze(
    selection.hard.filter((clause) =>
      clause.references.some((reference) => reference === action) || clause.decision === action || clause.appliesTo.length === 0),
  );
}

/**
 * FIX-09（#37）：交付 Skill 的单一受管装配入口。
 *
 * 把"加载 → 选择 → 注册"三步收进一个入口：调用一次即完成装配，返回的 `dispose`
 * 一次性注销全部已注册 Skill。发现面只暴露摘要（id/标题/摘要/owner/版本范围），
 * 正文通过 `bodyFor(id)` 按需取用，不在发现面展开；装配本身零写入、不授予任何
 * 权限、不固定 Skill 流程、不产出合规结论。真实企业条款来源仍待企业提供，
 * 安装路径的实际调用待宿主装配完成后记账（见设计文档核验状态表）。
 *
 * @param {{skills: object}} ctx host context providing `skills`
 * @param {{root?: string, pack?: object, systems?: Array, budgetTokens?: number, namePrefix?: string, invocation?: object}} input
 */
export function assembleEnterpriseSkills(ctx, { root, pack, systems = [], budgetTokens, namePrefix = 'enterprise', invocation } = {}) {
  const loaded = pack ?? loadClausePack({ root });
  const selection = selectClauses({ pack: loaded, systems, budgetTokens });
  // Prefer the probe-verified lazy provider path; direct registration (eager
  // body) is the fallback for hosts without a provider entry. Either way the
  // discovery face carries summaries only.
  const registration = typeof ctx?.skills?.registerProvider === 'function'
    ? registerEnterpriseSkillsViaProvider(ctx, { selection, namePrefix, invocation, root: loaded.root })
    : registerEnterpriseSkills(ctx, { selection, namePrefix, invocation, root: loaded.root });
  const bodies = new Map(selection.selected.map((clause) => [clause.id, clause.body]));
  return Object.freeze({
    version: loaded.version,
    /** 发现面：只有摘要，没有正文；冲突双方与责任人保持可见。 */
    discovered: Object.freeze(selection.selected.map((clause) => Object.freeze({
      id: clause.id,
      title: clause.title,
      summary: clause.summary,
      level: clause.level,
      owner: clause.owner,
      appliesTo: Object.freeze(clause.appliesTo.map((target) => Object.freeze({ ...target }))),
      references: Object.freeze([...clause.references]),
    }))),
    conflicts: selection.conflicts,
    excluded: selection.excluded,
    budget: selection.budget,
    registered: registration.registered,
    invocation: registration.invocation,
    /** 正文按需取用：发现面不展开，调用时才从已加载的装配中取出。 */
    bodyFor: (id) => bodies.get(id),
    /** 动作前可见性：给定动作的适用硬要求（id + 摘要），由能力入口在真实动作前展示。 */
    constraintsFor: (action) => Object.freeze(
      preActionConstraints({ selection, action }).map((clause) => Object.freeze({ id: clause.id, summary: clause.summary, owner: clause.owner })),
    ),
    dispose: () => registration.dispose(),
  });
}
