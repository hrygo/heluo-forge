#!/usr/bin/env node
/**
 * 双入口（DOP 系统变更 / Gitee Issue）权威关联与需求版本只读取证探针（issue #636）。
 *
 * 两种模式严格分离：
 * - `--mode synthetic`（默认）：用隔离桩驱动真实的 `@heluo/forge-plugin-devops` 与 `@heluo/forge-plugin-gitee`
 *   适配器及读信封，验证：
 *   1. 结构化关联正例（含多同名标题候选存在时仍以平台结构化关联为权威，不被误阻断）；
 *   2. 平台无结构化关联时的两级标题匹配分流（`issue list --state all` + 逐条 `issue view` 核 `state`）：
 *      - 恰好命中 1 条活跃 Issue（`created`/`processing`/`open`）→ 直接复用继续；
 *      - 命中 0 条且清单已全量覆盖（未满页、`total_count <= count`、`state:'all'`）→ `create_issue_needed`；
 *      - 仅命中已关闭/非活跃 Issue（`finished`/`rejected`）、清单满页/未查全、命中多条活跃候选、
 *        仓库/变更冲突、权限失败或版本不可核对 → 硬停 `blocked`（0 次启动 Teamflow、0 条写命令），
 *        并给出 `userPrompt`（询问用户如何处理 + 推荐方案）；
 *   3. 固定 `created_at` 修改权威验收正文后需求版本可区分（`content_digest`）；
 *      平台返回 `updated_at === created_at` 的未编辑新 Issue 正常放行，但拿 `created_at` 冒充版本必拒。
 * - `--mode enterprise`：在企业授权环境对真实 `dop` 与企业 Gitee CLI（`gh`）执行只读命令，
 *   支持 `--workspace-repo`（入口 1：从 DOP 变更出发检索当前仓库全状态清单并逐条核状态）与
 *   `--issue`（入口 2：从 Gitee Issue 出发核对变更），记录实际 CLI 版本、时间与只读命令审计。
 *
 * 示例：
 *   node scripts/probe/verify-dual-entry-association.mjs --mode synthetic
 *   node scripts/probe/verify-dual-entry-association.mjs --mode enterprise \
 *     --change ARD123456 --workspace-repo org/team/repo [--issue org/team/repo#3] [--dop-bin dop] [--gh-bin gh]
 */

import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { createDopAdapter } from '../../packages/forge-plugin-devops/src/dop-adapter.mjs';
import { normalizeChangeRecord } from '../../packages/forge-plugin-devops/src/change-context.mjs';
import { normalizeReadError, normalizeReadResult } from '../../packages/forge-plugin-devops/src/read.mjs';
import { GITEE_LIST_LIMIT, createGiteeAdapter } from '../../packages/forge-plugin-gitee/src/gitee-adapter.mjs';
import { normalizeGiteeReadError, normalizeGiteeReadResult } from '../../packages/forge-plugin-gitee/src/gitee-read.mjs';

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** 已知候选关联键：仅用于只读审计与取证核对，不把未实测字段伪造为既有契约。 */
const DOP_REPO_KEYS = Object.freeze(['repository_ref', 'repository', 'repo', 'repo_path', 'path_with_namespace']);
const DOP_ISSUE_KEYS = Object.freeze(['issue_ref', 'issue_id', 'gitee_issue', 'giteeIssue', 'issue']);
const GITEE_CHANGE_KEYS = Object.freeze(['change_id', 'change_ref', 'changeCode', 'system_change', 'systemChange']);
const GITEE_REPO_KEYS = Object.freeze(['repository_ref', 'path_with_namespace', 'repository', 'repo']);
const REVISION_CANDIDATE_KEYS = Object.freeze(['updated_at', 'updatedAt', 'revision', 'version', 'last_activity_at']);

/** 可复用的活跃 Issue 状态（覆盖企业 Gitee 原始词表 created/processing 与信封归一词表 open）。 */
export const ACTIVE_ISSUE_STATES = Object.freeze(['created', 'processing', 'open', 'opened']);
const ACTIVE_STATE_SET = new Set(ACTIVE_ISSUE_STATES);

/** 写命令动词检测：用于对实际发出的子进程 argv 做可失败的零写审计。 */
const WRITE_VERB_PATTERN = /\b(create|update|comment|close|done|merge|push|delete|edit)\b/u;

function firstStringField(record, keys) {
  if (!isPlainObject(record)) return { field: null, value: '' };
  for (const key of keys) {
    const raw = record[key];
    if (typeof raw === 'string' && raw.trim() !== '') return { field: key, value: raw.trim() };
    if (isPlainObject(raw)) {
      const nested = text(raw.path_with_namespace) || text(raw.full_path) || text(raw.code) || text(raw.id);
      if (nested !== '') return { field: key, value: nested };
    }
  }
  return { field: null, value: '' };
}

/** 拆解 `owner/repo#id` 限定引用，仅作输入参数解析，不代替平台权威字段。 */
export function parseQualifiedIssueTarget(target) {
  const value = text(target);
  const match = /^([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+){1,7})#([A-Za-z0-9._-]+)$/u.exec(value);
  if (match === null) return null;
  return Object.freeze({ repository: match[1], issueId: match[2] });
}

/** 判断 Issue 标题是否包含独立变更号令牌（避免子串误匹配，如 ARD12 误中 ARD123）。 */
export function titleContainsChangeId(title, changeId) {
  const haystack = text(title);
  const needle = text(changeId);
  if (haystack === '' || needle === '') return false;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_-])${escaped}(?=$|[^A-Za-z0-9_-])`, 'u').test(haystack);
}

/** 判断状态是否为可复用的活跃 Issue 状态。 */
export function isActiveIssueState(state) {
  const normalized = text(state).toLowerCase();
  return normalized !== '' && ACTIVE_STATE_SET.has(normalized);
}

/**
 * 判定 Gitee 读信封是否以不可变的 `created_at` 冒充需求版本（A2 修正）：
 * - 若信封显式标明 `source_revision_field === 'created_at'` → 必判伪造；
 * - 若原始载荷中**没有**非空 `updated_at`，且 `source_revision === created_at` → 判伪造；
 * - 若原始载荷确实有 `updated_at`（哪怕是刚创建未编辑过、天然 `updated_at === created_at`），
 *   且 `source_revision_field` 不是 `'created_at'` → 属于合法平台修订号，不误杀！
 */
function isForgedCreatedAtRevision({ giteeEnvelope, giteeRaw, giteeRevision }) {
  if (giteeRevision === null) return false;
  if (text(giteeEnvelope?.source_revision_field) === 'created_at') return true;
  if (!isPlainObject(giteeRaw)) return false;
  const created = text(giteeRaw.created_at);
  if (created === '' || giteeRevision !== created) return false;
  const updated = text(giteeRaw.updated_at);
  if (updated !== '' && updated === giteeRevision) return false;
  return true;
}

/** 仅用于 CLI 取证审计的键名盘点（绝不输出正文/凭据原文，避免泄露业务敏感内容）。 */
export function inspectAuthoritativeKeys(raw) {
  if (!isPlainObject(raw)) return Object.freeze({ topKeys: [], revisionCandidates: [], associationCandidates: [] });
  const topKeys = Object.keys(raw).sort();
  const revisionCandidates = REVISION_CANDIDATE_KEYS.filter((key) => raw[key] !== undefined && raw[key] !== null && text(String(raw[key])) !== '');
  const associationCandidates = [...new Set([...DOP_REPO_KEYS, ...DOP_ISSUE_KEYS, ...GITEE_CHANGE_KEYS, ...GITEE_REPO_KEYS])]
    .filter((key) => raw[key] !== undefined && raw[key] !== null && text(String(raw[key])) !== '');
  return Object.freeze({
    topKeys: Object.freeze(topKeys),
    revisionCandidates: Object.freeze(revisionCandidates),
    associationCandidates: Object.freeze(associationCandidates),
  });
}

/** 统计实际发出的子进程命令里是否包含写动词（可失败的只读命令审计）。 */
export function countWriteCommands(commands) {
  let count = 0;
  for (const entry of Array.isArray(commands) ? commands : []) {
    const line = typeof entry === 'string' ? entry : Array.isArray(entry?.args) ? entry.args.join(' ') : '';
    if (WRITE_VERB_PATTERN.test(line)) count += 1;
  }
  return count;
}

function buildUserPrompt({ blockingGaps, conflicts, candidates, changeId, targetRepo }) {
  if (blockingGaps.some((g) => g.code === 'AUTH_MISSING')) {
    return Object.freeze({
      question: '当前凭据无权读取目标仓库或 Issue，请确认要如何处理？',
      recommendation: '推荐：在终端重新执行 `gh auth login`（或核对 `dop auth status`）补齐当前用户只读权限后重新核查，不借用他人账号。',
    });
  }
  if (conflicts.length > 0) {
    return Object.freeze({
      question: `检测到关联冲突（${conflicts.map((c) => c.detail).join('；')}），请确认本次应以哪一个目标为准？`,
      recommendation: '推荐：先核对目标仓库与变更号归属，切到正确仓库/变更后重新只读核查，不要带冲突直接进入开发。',
    });
  }
  if (blockingGaps.some((g) => g.code === 'ISSUE_LIST_INCOMPLETE' || g.code === 'ISSUE_LIST_STATE_INCOMPLETE')) {
    return Object.freeze({
      question: `当前仓库${targetRepo ? `（${targetRepo}）` : ''}的 Issue 清单未完整覆盖全部状态或已达单页上限，无法确认变更 ${changeId} 是否已有历史 Issue，请确认如何处理？`,
      recommendation: '推荐：先在 Gitee 页面按变更号人工确认是否已有进行中的 Issue；若有则直接提供 `<owner/repo>#<编号>` 复用，若确认无则显式授权新建，避免重复建单。',
    });
  }
  if (blockingGaps.some((g) => g.code === 'ISSUE_STATE_NOT_ACTIVE')) {
    return Object.freeze({
      question: `命中的 Issue 当前已处于非活跃状态（如 finished/rejected）或状态缺失，不能直接复用，请确认如何处理？`,
      recommendation: '推荐：核实该历史 Issue 是否已结项；若是返工或新交付项，请确认是否新建一条新的活跃 Issue，或重新打开原 Issue 后再继续。',
    });
  }
  if (blockingGaps.some((g) => g.code === 'MULTIPLE_TITLE_MATCH_ISSUES')) {
    const list = candidates.map((c) => `#${c.id}（${c.title}）`).join('、');
    return Object.freeze({
      question: `当前仓库${targetRepo ? `（${targetRepo}）` : ''}命中多条标题含 ${changeId} 的活跃 Issue（${list}），请指定本次要交付哪一条？`,
      recommendation: `推荐：优先选择最新维护且与本次验收标准最一致的那一条（例如 #${candidates[0]?.id ?? ''}），或关闭其余重复 Issue 后再继续。`,
    });
  }
  if (blockingGaps.some((g) => g.code === 'GITEE_REVISION_UNVERIFIABLE' || g.code === 'DOP_REVISION_UNVERIFIABLE' || g.code === 'GITEE_REVISION_IS_CREATED_AT')) {
    return Object.freeze({
      question: '当前需求版本不可核对（输出截断、字段缺失或以 created_at 冒充版本），请确认如何处理？',
      recommendation: '推荐：核对 CLI 返回完整权威载荷后重读，不基于不可核对的需求版本启动 Teamflow。',
    });
  }
  return Object.freeze({
    question: `当前核查存在阻断缺口（${blockingGaps.map((g) => g.detail).join('；')}），请确认下一步如何处理？`,
    recommendation: '推荐：先补齐目标仓库/变更号或修复读取故障后重新执行只读核查，再进入交付。',
  });
}

/**
 * 核对 DOP 变更与 Gitee Issue 双入口读取结果（纯函数，两级口径 + 阻断 fail closed）：
 *
 * - 一级（`structured`）：平台结构化关联字段齐备且双入口一致 → `status: 'verified'`，`canStartTeamflow: true`
 *   （以平台结构化关联为权威，不被多条同名标题候选误阻断）。
 * - 二级（平台无结构化关联，且无冲突/无权限或版本故障，且仓库明确）：
 *   - 标题含变更号的**活跃** Issue（`state ∈ {created, processing, open, opened}`）恰好命中 1 条 →
 *     `status: 'verified_by_title_match'`，`canStartTeamflow: true`（保留 `structuredGaps`）；
 *   - 命中 0 条且清单已全量覆盖（`stateFilter === 'all'`、`count < limit` 且 `totalCount <= count`）→
 *     `status: 'create_issue_needed'`，`nextAction: 'create_issue'`；
 *   - 仅命中已关闭/非活跃 Issue、清单满页/未查全、命中多条活跃候选、冲突、权限失败或版本不可核对 →
 *     `status: 'blocked'`，`canStartTeamflow: false`，给出 `userPrompt`（询问 + 推荐）。
 */
export function evaluateDualEntryAssociation({
  entry,
  dopEnvelope,
  dopRaw,
  giteeEnvelope = null,
  giteeRaw = null,
  expectedChangeId = '',
  expectedIssueTarget = '',
  workspaceRepository = '',
  titleMatchCandidates = null,
  listCoverage = null,
  codeSnapshot = null,
}) {
  const blockingGaps = [];
  const structuredGaps = [];
  const conflicts = [];
  const notes = [];

  if (!isPlainObject(dopEnvelope) || dopEnvelope.status !== 'succeeded') {
    blockingGaps.push({
      source: 'dop',
      code: text(dopEnvelope?.error_code) || 'DOP_READ_NOT_SUCCEEDED',
      detail: `DOP 变更只读未就绪（status=${text(dopEnvelope?.status) || 'empty'}）`,
    });
  }

  const dopRevision = text(dopEnvelope?.source_revision) || null;
  const dopRevisionKind = text(dopEnvelope?.source_revision_kind) || null;

  if (dopEnvelope?.truncated === true || dopRevision === null) {
    blockingGaps.push({
      source: 'dop',
      code: 'DOP_REVISION_UNVERIFIABLE',
      detail: 'DOP 变更需求版本不可核对（缺失或输出被截断）',
    });
  }

  let dopChangeId = '';
  if (isPlainObject(dopRaw) && Object.keys(dopRaw).length > 0) {
    try {
      const normalized = normalizeChangeRecord(dopRaw, {
        at: dopEnvelope?.observed_at ?? null,
        sourceRevision: dopRevision,
        sourceType: 'enterprise',
        expectedId: text(expectedChangeId) || null,
      });
      dopChangeId = normalized.changeId;
    } catch (error) {
      blockingGaps.push({
        source: 'dop',
        code: text(error?.code) || 'DOP_RECORD_INVALID',
        detail: text(error?.message) || 'DOP 变更记录不符合契约',
      });
    }
  } else if (dopEnvelope?.status === 'succeeded') {
    blockingGaps.push({
      source: 'dop',
      code: 'DOP_RECORD_EMPTY',
      detail: 'DOP 变更载荷为空对象，无法核实变更标识与验收内容',
    });
  }

  if (dopChangeId === '') {
    blockingGaps.push({ source: 'dop', code: 'MISSING_CHANGE_ID', detail: 'DOP 变更缺少权威变更标识' });
  }

  const parsedTarget = parseQualifiedIssueTarget(expectedIssueTarget);
  const declaredRepo = text(workspaceRepository) || parsedTarget?.repository || '';

  // 标题候选列表拆分为“全部标题命中”与“已核实为活跃态的命中”
  const hasCandidateList = Array.isArray(titleMatchCandidates);
  const matchedCandidates = hasCandidateList
    ? titleMatchCandidates
      .filter((item) => isPlainObject(item) && titleContainsChangeId(item.title, dopChangeId || expectedChangeId))
      .map((item) => Object.freeze({
        id: String(item.id ?? '').trim(),
        title: text(item.title),
        state: text(item.state),
      }))
      .filter((item) => item.id !== '')
    : [];
  // 若候选带了 state（经 issue view 逐条核实），只把活跃态算作可复用候选；若未带 state，则待单条 giteeRaw 校验
  const activeMatchedCandidates = matchedCandidates.filter((item) => item.state === '' || isActiveIssueState(item.state));
  const inactiveMatchedCandidates = matchedCandidates.filter((item) => item.state !== '' && !isActiveIssueState(item.state));

  const isZeroCandidateCreateCase = hasCandidateList
    && activeMatchedCandidates.length === 0
    && inactiveMatchedCandidates.length === 0
    && giteeEnvelope === null;

  const giteeRevision = text(giteeEnvelope?.source_revision) || null;
  const giteeRevisionKind = text(giteeEnvelope?.source_revision_kind) || null;
  const giteeRevisionField = text(giteeEnvelope?.source_revision_field) || null;

  if (!isZeroCandidateCreateCase) {
    if (!isPlainObject(giteeEnvelope) || giteeEnvelope.status !== 'succeeded') {
      blockingGaps.push({
        source: 'gitee',
        code: text(giteeEnvelope?.error_code) || 'GITEE_READ_NOT_SUCCEEDED',
        detail: `Gitee Issue 只读未就绪（status=${text(giteeEnvelope?.status) || 'empty'}）`,
      });
    }
    if (giteeEnvelope?.truncated === true || giteeRevision === null) {
      blockingGaps.push({
        source: 'gitee',
        code: 'GITEE_REVISION_UNVERIFIABLE',
        detail: 'Gitee Issue 需求版本不可核对（缺失或输出被截断）',
      });
    } else if (isForgedCreatedAtRevision({ giteeEnvelope, giteeRaw, giteeRevision })) {
      blockingGaps.push({
        source: 'gitee',
        code: 'GITEE_REVISION_IS_CREATED_AT',
        detail: 'Gitee Issue 以不可变的 created_at 冒充需求版本，无法识别正文修改',
      });
    }
  }

  const dopRepo = firstStringField(dopRaw, DOP_REPO_KEYS);
  const dopIssue = firstStringField(dopRaw, DOP_ISSUE_KEYS);
  const giteeIssueId = isPlainObject(giteeRaw) && giteeRaw.id !== undefined && giteeRaw.id !== null
    ? String(giteeRaw.id).trim()
    : '';
  const giteeIssueState = isPlainObject(giteeRaw) ? text(giteeRaw.state) : '';
  const giteeChange = firstStringField(giteeRaw, GITEE_CHANGE_KEYS);
  const giteeRepo = firstStringField(giteeRaw, GITEE_REPO_KEYS);

  if (!isZeroCandidateCreateCase && giteeIssueId === '') {
    blockingGaps.push({ source: 'gitee', code: 'MISSING_ISSUE_ID', detail: 'Gitee Issue 缺少权威编号字段 id' });
  }

  // 记录供应方平台结构化关联缺口（客观取证事实，即使走标题匹配也必须诚实保留）
  if (giteeChange.value === '') {
    structuredGaps.push({
      source: 'gitee',
      code: 'MISSING_STRUCTURED_CHANGE_LINK',
      detail: 'Gitee Issue 详情未提供结构化系统变更关联字段（change_id / change_ref）',
    });
  }
  if (dopRepo.value === '' && giteeRepo.value === '') {
    structuredGaps.push({
      source: 'association',
      code: 'MISSING_AUTHORITATIVE_REPOSITORY',
      detail: 'DOP 变更与 Gitee Issue 均未提供结构化权威仓库字段（当前依赖工作区/目标仓库上下文）',
    });
  } else if (dopRepo.value === '') {
    structuredGaps.push({
      source: 'dop',
      code: 'DOP_MISSING_REPOSITORY_LINK',
      detail: 'DOP 变更未提供结构化仓库关联字段（REPO_FACTS_EXTERNAL）',
    });
  }
  if (dopIssue.value === '') {
    structuredGaps.push({
      source: 'dop',
      code: 'DOP_MISSING_ISSUE_LINK',
      detail: 'DOP 变更未提供结构化 Gitee Issue 关联字段',
    });
  }

  // 交叉一致性判定（任何冲突一律硬停）
  if (dopChangeId !== '' && giteeChange.value !== '' && dopChangeId !== giteeChange.value) {
    conflicts.push({
      field: 'change_id',
      dop: dopChangeId,
      gitee: giteeChange.value,
      detail: `系统变更号冲突：DOP=${dopChangeId}，Gitee=${giteeChange.value}`,
    });
  }
  if (dopIssue.value !== '' && giteeIssueId !== '') {
    const dopIssueParsed = parseQualifiedIssueTarget(dopIssue.value);
    const normalizedDopIssueId = dopIssueParsed ? dopIssueParsed.issueId : dopIssue.value.replace(/^#/u, '');
    if (normalizedDopIssueId !== giteeIssueId) {
      conflicts.push({
        field: 'issue_id',
        dop: dopIssue.value,
        gitee: giteeIssueId,
        detail: `关联 Issue 冲突：DOP=${dopIssue.value}，Gitee=${giteeIssueId}`,
      });
    }
    if (dopIssueParsed && dopRepo.value !== '' && dopIssueParsed.repository !== dopRepo.value) {
      conflicts.push({
        field: 'repository',
        dop: `${dopRepo.value} vs ${dopIssueParsed.repository}`,
        gitee: giteeRepo.value || null,
        detail: 'DOP 变更内仓库字段与关联 Issue 仓库冲突',
      });
    }
  }
  if (dopRepo.value !== '' && giteeRepo.value !== '' && dopRepo.value !== giteeRepo.value) {
    conflicts.push({
      field: 'repository',
      dop: dopRepo.value,
      gitee: giteeRepo.value,
      detail: `关联仓库冲突：DOP=${dopRepo.value}，Gitee=${giteeRepo.value}`,
    });
  }
  if (declaredRepo !== '') {
    if (dopRepo.value !== '' && dopRepo.value !== declaredRepo) {
      conflicts.push({
        field: 'repository',
        dop: dopRepo.value,
        target: declaredRepo,
        detail: `DOP 仓库与当前目标仓库不一致：DOP=${dopRepo.value}，target=${declaredRepo}`,
      });
    }
    if (giteeRepo.value !== '' && giteeRepo.value !== declaredRepo) {
      conflicts.push({
        field: 'repository',
        gitee: giteeRepo.value,
        target: declaredRepo,
        detail: `Gitee 仓库与当前目标仓库不一致：Gitee=${giteeRepo.value}，target=${declaredRepo}`,
      });
    }
  }
  if (text(workspaceRepository) !== '' && parsedTarget !== null && text(workspaceRepository) !== parsedTarget.repository) {
    conflicts.push({
      field: 'repository',
      workspace: text(workspaceRepository),
      target: parsedTarget.repository,
      detail: `工作区仓库与目标 Issue 仓库冲突：workspace=${text(workspaceRepository)}，target=${parsedTarget.repository}`,
    });
  }

  // 分流决策：一级平台结构化关联优先（不被多条同名标题候选误阻断，B1）
  const hasFullStructuredAssociation = structuredGaps.length === 0 && dopRepo.value !== '';
  let status = 'blocked';
  let associationMode = 'blocked';
  let nextAction = 'ask_user';
  let canStartTeamflow = false;
  let resolvedRepository = null;
  let resolvedIssueId = null;
  let associationNotice = '';

  if (blockingGaps.length === 0 && conflicts.length === 0 && hasFullStructuredAssociation) {
    status = 'verified';
    associationMode = 'structured';
    nextAction = 'proceed';
    canStartTeamflow = true;
    resolvedRepository = dopRepo.value;
    resolvedIssueId = giteeIssueId;
    if (hasCandidateList && activeMatchedCandidates.length > 1) {
      notes.push(`平台已提供结构化权威关联，忽略同仓库 ${activeMatchedCandidates.length} 条同名标题候选`);
    }
  } else if (blockingGaps.length === 0 && conflicts.length === 0 && !hasFullStructuredAssociation) {
    const repoForFallback = giteeRepo.value || dopRepo.value || declaredRepo;
    if (repoForFallback === '') {
      blockingGaps.push({
        source: 'association',
        code: 'MISSING_TARGET_REPOSITORY',
        detail: '平台无结构化关联且未提供当前目标仓库，无法定位 Issue',
      });
    } else if (hasCandidateList && activeMatchedCandidates.length > 1) {
      blockingGaps.push({
        source: 'gitee',
        code: 'MULTIPLE_TITLE_MATCH_ISSUES',
        detail: `当前仓库命中 ${activeMatchedCandidates.length} 条标题含 ${dopChangeId || expectedChangeId} 的活跃 Issue，无法自动唯一选定`,
      });
    } else if (isZeroCandidateCreateCase) {
      // A1：0 条结论必须满足活跃态全量覆盖（state='all' 或同时查完 created + processing，且均未满页、total_count <= count）
      const cov = isPlainObject(listCoverage) ? listCoverage : null;
      const limit = Number.isInteger(cov?.limit) && cov.limit > 0 ? cov.limit : GITEE_LIST_LIMIT;
      const count = Number.isInteger(cov?.count) ? cov.count : null;
      const totalCount = Number.isInteger(cov?.totalCount) ? cov.totalCount : null;
      const stateFilter = text(cov?.stateFilter);
      const statesQueried = Array.isArray(cov?.statesQueried)
        ? cov.statesQueried.map((s) => text(s)).filter((s) => s !== '')
        : [];
      const coversActiveStates = stateFilter === 'all'
        || (statesQueried.includes('created') && statesQueried.includes('processing'));
      const stateIncomplete = cov !== null
        && (stateFilter !== '' || statesQueried.length > 0)
        && !coversActiveStates;
      const queries = Array.isArray(cov?.queries) ? cov.queries : [];
      const anyQueryIncomplete = queries.some((q) => {
        const qLimit = Number.isInteger(q?.limit) && q.limit > 0 ? q.limit : limit;
        const qCount = Number.isInteger(q?.count) ? q.count : null;
        const qTotal = Number.isInteger(q?.totalCount) ? q.totalCount : null;
        return (qTotal !== null && qCount !== null && qTotal > qCount)
          || (qCount !== null && qCount >= qLimit)
          || q?.truncated === true;
      });
      const pageIncomplete = cov !== null && (
        anyQueryIncomplete
        || cov.incomplete === true
        || (totalCount !== null && count !== null && totalCount > count)
        || (count !== null && count >= limit)
        || cov.truncated === true
      );

      if (stateIncomplete) {
        blockingGaps.push({
          source: 'gitee',
          code: 'ISSUE_LIST_STATE_INCOMPLETE',
          detail: `清单检索未同时覆盖 created 与 processing 两个活跃态（当前：${stateFilter || statesQueried.join(',')}），不得下 0 条结论`,
        });
      } else if (pageIncomplete) {
        blockingGaps.push({
          source: 'gitee',
          code: 'ISSUE_LIST_INCOMPLETE',
          detail: `存量检索未覆盖全部命中结果（count=${count ?? 'multi'}，total_count=${totalCount ?? 'unknown'}，上限 ${limit}），不得下 0 条结论`,
        });
      } else {
        status = 'create_issue_needed';
        associationMode = 'title_match_empty';
        nextAction = 'create_issue';
        canStartTeamflow = false;
        resolvedRepository = repoForFallback;
        associationNotice = `当前仓库（${repoForFallback}）全量只读检索未命中标题含 ${dopChangeId} 的活跃 Issue（0 条），可经受控写门禁新建 Issue（标题含 ${dopChangeId}）并回读需求版本后进入交付。`;
      }
    } else if (hasCandidateList && activeMatchedCandidates.length === 0 && inactiveMatchedCandidates.length > 0) {
      blockingGaps.push({
        source: 'gitee',
        code: 'ISSUE_STATE_NOT_ACTIVE',
        detail: `仅命中已关闭/非活跃的标题匹配 Issue（${inactiveMatchedCandidates.map((c) => `#${c.id}:${c.state}`).join('、')}），不得直接复用`,
      });
    } else {
      const singleTitleMatched = isPlainObject(giteeRaw) && titleContainsChangeId(giteeRaw.title, dopChangeId);
      const listContradictsSingle = hasCandidateList && activeMatchedCandidates.length === 0 && singleTitleMatched;
      if (listContradictsSingle) {
        blockingGaps.push({
          source: 'gitee',
          code: 'CANDIDATE_LIST_MISMATCH',
          detail: `候选清单未包含目标 Issue（#${giteeIssueId}），但单条详情标题包含变更号 ${dopChangeId}，清单与详情状态不一致`,
        });
      } else if (!singleTitleMatched) {
        blockingGaps.push({
          source: 'gitee',
          code: 'ISSUE_TITLE_MISSING_CHANGE_ID',
          detail: `平台无结构化关联，且目标 Issue（#${giteeIssueId}）标题未包含变更号 ${dopChangeId}`,
        });
      } else if (!isActiveIssueState(giteeIssueState)) {
        // A1：必须经 issue view 核实 state 处于活跃态（created / processing / open），已关闭/缺失一律阻断
        blockingGaps.push({
          source: 'gitee',
          code: 'ISSUE_STATE_NOT_ACTIVE',
          detail: `目标 Issue（#${giteeIssueId}）当前状态为 "${giteeIssueState || '缺失'}"（非 created/processing/open 活跃态），不得直接复用`,
        });
      } else {
        status = 'verified_by_title_match';
        associationMode = 'title_match_single';
        nextAction = 'proceed';
        canStartTeamflow = true;
        resolvedRepository = repoForFallback;
        resolvedIssueId = giteeIssueId;
        associationNotice = `标题匹配（非平台结构化关联）：当前仓库（${repoForFallback}）唯一命中活跃 Issue #${giteeIssueId}（state=${giteeIssueState}），直接复用继续；平台仍缺结构化关联字段。`;
      }
    }
  }

  const userPrompt = status === 'blocked'
    ? buildUserPrompt({
        blockingGaps,
        conflicts,
        candidates: activeMatchedCandidates,
        changeId: dopChangeId || text(expectedChangeId),
        targetRepo: declaredRepo,
      })
    : null;

  return Object.freeze({
    entry,
    status,
    associationMode,
    nextAction,
    canStartTeamflow,
    associationNotice: associationNotice || null,
    changeId: (status === 'verified' || status === 'verified_by_title_match' || status === 'create_issue_needed') ? dopChangeId : null,
    issueId: resolvedIssueId,
    issueState: giteeIssueState || null,
    repository: resolvedRepository,
    requirementRevision: Object.freeze({
      dop: Object.freeze({
        revision: dopRevision,
        kind: dopRevisionKind,
        isContentVersion: dopRevisionKind === 'content_digest',
        source: text(dopEnvelope?.command) || 'dop change view',
        observedAt: dopEnvelope?.observed_at ?? null,
      }),
      gitee: Object.freeze({
        revision: giteeRevision,
        kind: giteeRevisionKind,
        field: giteeRevisionField,
        isContentVersion: giteeRevisionKind === 'content_digest',
        source: text(giteeEnvelope?.command) || 'gitee issue view',
        observedAt: giteeEnvelope?.observed_at ?? null,
      }),
    }),
    codeRevision: codeSnapshot && codeSnapshot.status === 'succeeded'
      ? Object.freeze({
          commit: codeSnapshot.commit ?? null,
          tree: codeSnapshot.tree ?? null,
          contentId: codeSnapshot.contentId ?? null,
          dirty: codeSnapshot.dirty ?? null,
          observedAt: codeSnapshot.observedAt ?? null,
          source: 'forge_gitee_delivery_snapshot',
        })
      : null,
    gaps: Object.freeze([...blockingGaps, ...structuredGaps]),
    blockingGaps: Object.freeze(blockingGaps),
    structuredGaps: Object.freeze(structuredGaps),
    conflicts: Object.freeze(conflicts),
    notes: Object.freeze(notes),
    userPrompt,
    keyAudit: Object.freeze({
      dop: inspectAuthoritativeKeys(dopRaw),
      gitee: inspectAuthoritativeKeys(giteeRaw),
    }),
  });
}

/**
 * 在目标仓库执行“双活跃态关键字检索 + 本地标题核对 + 逐条 `issue view` 核实状态”的纯只读发现流程：
 * 1. 依次执行 `issue list -R <repo> --json --state created --search <changeId> --limit 100`
 *    与 `issue list -R <repo> --json --state processing --search <changeId> --limit 100`
 *    （同时覆盖待处理与进行中存量，天然避开已关闭单与大仓库满页问题）；
 * 2. 合并去重后在本地按标题精确边界过滤掉 `--search` 模糊匹配误命中的条目；
 * 3. 对每条候选调用 `issue view <num> -R <repo> --json` 核实真实 `state` 与完整需求版本。
 */
export async function discoverTitleMatchedIssues({
  giteeAdapter,
  giteeHost = '',
  repository,
  changeId,
  limit = GITEE_LIST_LIMIT,
  states = ['created', 'processing'],
}) {
  const queries = [];
  const seenById = new Map();
  const listEnvelopes = [];

  for (const state of states) {
    let listEnvelope;
    try {
      const rawList = await giteeAdapter.read('gitee.issue.read', repository, {
        list: true,
        state,
        search: changeId,
        limit,
      });
      listEnvelope = normalizeGiteeReadResult({ action: 'gitee.issue.read', target: repository, result: rawList, host: giteeHost });
    } catch (error) {
      listEnvelope = normalizeGiteeReadError({ action: 'gitee.issue.read', target: repository, error });
    }
    listEnvelopes.push(listEnvelope);

    if (listEnvelope.status !== 'succeeded') {
      return Object.freeze({
        ok: false,
        listEnvelope,
        listEnvelopes: Object.freeze(listEnvelopes),
        listCoverage: null,
        candidates: Object.freeze([]),
        activeDetails: Object.freeze([]),
        inactiveDetails: Object.freeze([]),
      });
    }

    const items = Array.isArray(listEnvelope.items) ? listEnvelope.items : [];
    const count = Number.isInteger(listEnvelope.count) ? listEnvelope.count : items.length;
    const totalCount = Number.isInteger(listEnvelope.total_count) ? listEnvelope.total_count : null;
    queries.push(Object.freeze({
      state,
      search: changeId,
      count,
      totalCount,
      limit,
      truncated: listEnvelope.truncated === true,
    }));

    for (const item of items) {
      if (!isPlainObject(item)) continue;
      const issueNum = String(item.id ?? '').trim();
      if (issueNum === '' || seenById.has(issueNum)) continue;
      seenById.set(issueNum, item);
    }
  }

  const listCoverage = Object.freeze({
    statesQueried: Object.freeze([...states]),
    searchKeyword: changeId,
    limit,
    queries: Object.freeze(queries),
    incomplete: queries.some((q) => (q.totalCount !== null && q.totalCount > q.count) || q.count >= q.limit || q.truncated),
  });

  // `--search` 是服务端模糊搜索（可能命中正文里提及该变更号的无关单），本地再按标题精确边界过滤
  const matchedRows = [...seenById.values()].filter((item) => titleContainsChangeId(item.title, changeId));
  const candidates = [];
  const activeDetails = [];
  const inactiveDetails = [];

  for (const row of matchedRows) {
    const issueNum = String(row.id ?? '').trim();
    const target = `${repository}#${issueNum}`;
    let detailEnvelope;
    let detailRaw = null;
    try {
      const rawView = await giteeAdapter.read('gitee.issue.read', target);
      detailRaw = isPlainObject(rawView?.raw) ? rawView.raw : null;
      detailEnvelope = normalizeGiteeReadResult({ action: 'gitee.issue.read', target, result: rawView, host: giteeHost });
    } catch (error) {
      detailEnvelope = normalizeGiteeReadError({ action: 'gitee.issue.read', target, error });
    }
    const state = text(detailRaw?.state || detailEnvelope?.object?.state);
    const id = text(String(detailRaw?.id ?? issueNum));
    const title = text(detailRaw?.title || row.title);
    candidates.push(Object.freeze({ id, number: issueNum, title, state }));
    const entry = Object.freeze({ target, number: issueNum, id, state, envelope: detailEnvelope, raw: detailRaw });
    if (detailEnvelope.status === 'succeeded' && isActiveIssueState(state)) {
      activeDetails.push(entry);
    } else {
      inactiveDetails.push(entry);
    }
  }

  return Object.freeze({
    ok: true,
    listEnvelope: listEnvelopes[0] ?? null,
    listEnvelopes: Object.freeze(listEnvelopes),
    listCoverage,
    candidates: Object.freeze(candidates),
    activeDetails: Object.freeze(activeDetails),
    inactiveDetails: Object.freeze(inactiveDetails),
  });
}

/**
 * 用给定只读适配器执行一次“DOP 变更 / Gitee Issue”入口核查：
 * 真实记录全部发出的命令行用于可失败的零写审计（B5），并在阻断时强制保持 0 次 Teamflow 启动。
 */
export async function verifyDualEntryScenario({
  entry,
  changeId,
  issueTarget = '',
  workspaceRepository = '',
  titleMatchCandidates = null,
  listCoverage = null,
  discoverFromWorkspace = false,
  dopAdapter,
  giteeAdapter,
  giteeHost = 'gitee.corp.example',
  codeSnapshot = null,
  onStartTeamflow = null,
  executedCommands = null,
}) {
  let teamflowStartCalls = 0;

  let dopEnvelope;
  let dopRaw = null;
  try {
    const rawRead = await dopAdapter.readChange({ changeId });
    dopRaw = isPlainObject(rawRead?.raw) ? rawRead.raw : null;
    dopEnvelope = normalizeReadResult({ action: 'change.read', target: changeId, result: rawRead });
  } catch (error) {
    dopEnvelope = normalizeReadError({ action: 'change.read', target: changeId, error });
  }

  let giteeEnvelope = null;
  let giteeRaw = null;
  let effectiveCandidates = titleMatchCandidates;
  let effectiveCoverage = listCoverage;
  let effectiveIssueTarget = issueTarget;

  if (discoverFromWorkspace && text(workspaceRepository) !== '' && text(issueTarget) === '') {
    const discovered = await discoverTitleMatchedIssues({
      giteeAdapter,
      giteeHost,
      repository: text(workspaceRepository),
      changeId,
    });
    if (!discovered.ok) {
      giteeEnvelope = discovered.listEnvelope;
    } else {
      effectiveCandidates = discovered.candidates;
      effectiveCoverage = discovered.listCoverage;
      if (discovered.activeDetails.length === 1) {
        effectiveIssueTarget = discovered.activeDetails[0].target;
        giteeEnvelope = discovered.activeDetails[0].envelope;
        giteeRaw = discovered.activeDetails[0].raw;
      } else if (discovered.activeDetails.length === 0 && discovered.inactiveDetails.length > 0) {
        effectiveIssueTarget = discovered.inactiveDetails[0].target;
        giteeEnvelope = discovered.inactiveDetails[0].envelope;
        giteeRaw = discovered.inactiveDetails[0].raw;
      } else if (discovered.activeDetails.length > 1) {
        effectiveIssueTarget = discovered.activeDetails[0].target;
        giteeEnvelope = discovered.activeDetails[0].envelope;
        giteeRaw = discovered.activeDetails[0].raw;
      }
    }
  } else if (text(issueTarget) !== '') {
    try {
      const rawRead = await giteeAdapter.read('gitee.issue.read', issueTarget);
      giteeRaw = isPlainObject(rawRead?.raw) ? rawRead.raw : null;
      giteeEnvelope = normalizeGiteeReadResult({
        action: 'gitee.issue.read',
        target: issueTarget,
        result: rawRead,
        host: giteeHost,
      });
    } catch (error) {
      giteeEnvelope = normalizeGiteeReadError({ action: 'gitee.issue.read', target: issueTarget, error });
    }
  }

  const evaluation = evaluateDualEntryAssociation({
    entry,
    dopEnvelope,
    dopRaw,
    giteeEnvelope,
    giteeRaw,
    expectedChangeId: changeId,
    expectedIssueTarget: effectiveIssueTarget,
    workspaceRepository,
    titleMatchCandidates: effectiveCandidates,
    listCoverage: effectiveCoverage,
    codeSnapshot,
  });

  if (evaluation.canStartTeamflow && typeof onStartTeamflow === 'function') {
    teamflowStartCalls += 1;
    await onStartTeamflow({
      changeId: evaluation.changeId,
      issueId: evaluation.issueId,
      repository: evaluation.repository,
      associationMode: evaluation.associationMode,
      requirementRevision: evaluation.requirementRevision,
      codeRevision: evaluation.codeRevision,
    });
  }

  const commands = Array.isArray(executedCommands) ? [...executedCommands] : [];
  const writeCommandCalls = countWriteCommands(commands);

  return Object.freeze({
    ...evaluation,
    sideEffects: Object.freeze({
      teamflowStartCalls,
      writeCommandCalls,
      executedCommands: Object.freeze(commands),
    }),
  });
}

function makeFakeRunner(handler, sink = []) {
  const calls = [];
  return {
    calls,
    async run(input) {
      const entry = { bin: input.bin, args: [...input.args], purpose: input.purpose };
      calls.push(entry);
      sink.push(entry);
      return handler(input);
    },
  };
}

/** 离线合成回归套件：覆盖结构化正例、标题匹配（1 条活跃/0 条全量/非活跃/满页/多条）、正文修改版本区分与阻断负例。 */
export async function runSyntheticSuite({ now = () => '2026-12-04T12:00:00.000Z' } = {}) {
  const baseDop = {
    id: 'ARD123456',
    title: '研发首单双入口权威关联核对',
    status: '开发中',
    description: '核实双入口关联与版本传递',
    acceptance_criteria: ['AC-1：双入口回到同一变更、Issue、仓库与需求版本'],
    repository_ref: 'corp/forge/demo-service',
    issue_ref: 'corp/forge/demo-service#I2N6',
    sub_systems: [{ code: 'SYS.demo', name: '示例子系统' }],
    user_stories: [],
  };
  const baseGitee = {
    author: '000001-示例用户',
    created_at: '2026-11-03T19:40:24.433000+08:00',
    description: '<p>AC-1：双入口回到同一变更、Issue、仓库与需求版本</p>',
    id: 'I2N6',
    labels: ['first-order'],
    priority: 'medium',
    state: 'processing',
    title: '研发首单双入口权威关联核对 - ARD123456',
    change_id: 'ARD123456',
    path_with_namespace: 'corp/forge/demo-service',
  };
  const sampleCodeSnapshot = {
    status: 'succeeded',
    commit: '1111111111111111111111111111111111111111',
    tree: '2222222222222222222222222222222222222222',
    contentId: 'sha256:synthetic-code-content-id',
    dirty: false,
    observedAt: now(),
  };

  const buildAdapters = ({ dopOut, giteeOut }) => {
    const executedCommands = [];
    return {
      executedCommands,
      dopAdapter: createDopAdapter({ runner: makeFakeRunner(dopOut, executedCommands), dopBin: '/opt/corp/dop', now }),
      giteeAdapter: createGiteeAdapter({ runner: makeFakeRunner(giteeOut, executedCommands), cliPath: 'gh', host: 'gitee.corp.example', now }),
    };
  };

  const okJson = (obj, extra = {}) => ({
    exitCode: 0,
    stdout: JSON.stringify(obj),
    stderr: '',
    durationMs: 1,
    timedOut: false,
    truncated: false,
    ...extra,
  });

  const ISSUE_TARGET = 'corp/forge/demo-service#12';
  const positiveHandedOff = [];

  // 1. 平台结构化关联正例（即使存在多条同名标题候选，仍以平台结构化关联为权威，不被误阻断 B1）
  const fromDop = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    titleMatchCandidates: [
      { id: 'I2N6', title: baseGitee.title, state: 'processing' },
      { id: 'I999', title: '重复同名标题 - ARD123456', state: 'created' },
    ],
    ...buildAdapters({ dopOut: () => okJson(baseDop), giteeOut: () => okJson({ data: baseGitee }) }),
    codeSnapshot: sampleCodeSnapshot,
    onStartTeamflow: (payload) => positiveHandedOff.push(payload),
  });

  const fromGitee = await verifyDualEntryScenario({
    entry: 'gitee-issue',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    ...buildAdapters({ dopOut: () => okJson(baseDop), giteeOut: () => okJson({ data: baseGitee }) }),
    codeSnapshot: sampleCodeSnapshot,
    onStartTeamflow: (payload) => positiveHandedOff.push(payload),
  });

  // 2. 内网现实路径：平台无结构化关联，按 state=all 清单 + 逐条 issue view 核状态
  const { repository_ref: _r, issue_ref: _i, ...dopWithoutLinks } = baseDop;
  const { change_id: _c, path_with_namespace: _p, ...giteeWithoutLinks } = baseGitee;

  // 2a. 恰好命中 1 条活跃 Issue（created 返回 0 条 + 正文模糊误命中单被标题过滤，processing 命中 1 条）→ 直接复用开干
  const titleMatchSingle = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    workspaceRepository: 'corp/forge/demo-service',
    discoverFromWorkspace: true,
    ...buildAdapters({
      dopOut: () => okJson(dopWithoutLinks),
      giteeOut: ({ args }) => {
        if (args[1] === 'list') {
          const stateIdx = args.indexOf('--state');
          const stateVal = stateIdx >= 0 ? args[stateIdx + 1] : '';
          if (stateVal === 'created') {
            // 模拟 --search 模糊命中了一条仅正文提及 ARD123456 的无关单：应被本地标题核对过滤掉
            return okJson({
              data: {
                list: [
                  { id: 9, title: '关联说明汇总', description: '参考 ARD123456', labels: [], updated_at: '2026-11-20T10:00:00+08:00' },
                ],
              },
              meta: { current_page: 1, total_count: 1, total_pages: 1 },
            });
          }
          return okJson({
            data: {
              list: [
                { id: 12, title: giteeWithoutLinks.title, description: giteeWithoutLinks.description, labels: [], updated_at: '2026-12-02T11:22:31+08:00' },
              ],
            },
            meta: { current_page: 1, total_count: 1, total_pages: 1 },
          });
        }
        return okJson({ data: giteeWithoutLinks });
      },
    }),
    codeSnapshot: sampleCodeSnapshot,
    onStartTeamflow: (payload) => positiveHandedOff.push(payload),
  });

  // 2b. 命中 0 条且两次检索均全量覆盖（created 与 processing 均 0 条且未满页）→ 指示经门禁直接新建
  const titleMatchZero = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    workspaceRepository: 'corp/forge/demo-service',
    discoverFromWorkspace: true,
    ...buildAdapters({
      dopOut: () => okJson(dopWithoutLinks),
      giteeOut: () => okJson({
        data: { list: [] },
        meta: { current_page: 1, total_count: 0, total_pages: 1 },
      }),
    }),
    codeSnapshot: sampleCodeSnapshot,
    onStartTeamflow: () => { throw new Error('尚未建单回读前不应启动 Teamflow'); },
  });

  // 3. 固定 created_at 修改验收正文
  const editedGitee = {
    ...baseGitee,
    description: '<p>AC-1：双入口核对；AC-2：修改正文后需求版本必须可区分</p>',
  };
  const afterContentEdit = await verifyDualEntryScenario({
    entry: 'gitee-issue',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    ...buildAdapters({ dopOut: () => okJson(baseDop), giteeOut: () => okJson({ data: editedGitee }) }),
    codeSnapshot: sampleCodeSnapshot,
  });

  // 4. 阻断负例（全部硬停 + 询问与推荐 + 0 启动 + 0 写命令）
  // 4a. 仅命中已关闭（finished）的标题匹配 Issue → 不得复用（A1）
  const closedTitleMatch = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    workspaceRepository: 'corp/forge/demo-service',
    discoverFromWorkspace: true,
    ...buildAdapters({
      dopOut: () => okJson(dopWithoutLinks),
      giteeOut: ({ args }) => {
        if (args[1] === 'list') {
          return okJson({
            data: { list: [{ id: 12, title: giteeWithoutLinks.title, description: '', labels: [], updated_at: '2026-12-02T11:22:31+08:00' }] },
            meta: { current_page: 1, total_count: 1, total_pages: 1 },
          });
        }
        return okJson({ data: { ...giteeWithoutLinks, state: 'finished' } });
      },
    }),
    onStartTeamflow: () => { throw new Error('已关闭 Issue 不得启动 Teamflow'); },
  });

  // 4b. 清单未查全（total_count > count）且 0 命中 → 不得下 0 条结论自动建单（A1）
  const incompleteListZero = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    workspaceRepository: 'corp/forge/demo-service',
    discoverFromWorkspace: true,
    ...buildAdapters({
      dopOut: () => okJson(dopWithoutLinks),
      giteeOut: () => okJson({
        data: { list: [{ id: 1, title: '无关任务', description: '', labels: [], updated_at: '2026-11-18T19:12:39+08:00' }] },
        meta: { current_page: 1, total_count: 150, total_pages: 2 },
      }),
    }),
    onStartTeamflow: () => { throw new Error('清单未查全不得启动 Teamflow'); },
  });

  // 4c. 命中多条活跃标题匹配 Issue
  const multipleTitleMatches = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    workspaceRepository: 'corp/forge/demo-service',
    titleMatchCandidates: [
      { id: 'I2N6', title: '[ARD123456] 后端接口改造', state: 'processing' },
      { id: 'I2N9', title: '[ARD123456] 重复创建的同名任务', state: 'created' },
    ],
    ...buildAdapters({ dopOut: () => okJson(dopWithoutLinks), giteeOut: () => okJson({ data: giteeWithoutLinks }) }),
    onStartTeamflow: () => { throw new Error('命中多条候选不得启动 Teamflow'); },
  });

  // 4d. 缺关联且标题也不含变更号
  const missingAssociation = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    workspaceRepository: 'corp/forge/demo-service',
    ...buildAdapters({
      dopOut: () => okJson(dopWithoutLinks),
      giteeOut: () => okJson({ data: { ...giteeWithoutLinks, title: '未标注变更号的普通标题' } }),
    }),
    onStartTeamflow: () => { throw new Error('缺关联且标题不匹配不得启动 Teamflow'); },
  });

  // 4e. 仓库/变更关联冲突
  const conflictingAssociation = await verifyDualEntryScenario({
    entry: 'gitee-issue',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    ...buildAdapters({
      dopOut: () => okJson(baseDop),
      giteeOut: () => okJson({ data: { ...baseGitee, change_id: 'ARD999999', path_with_namespace: 'corp/forge/other-repo' } }),
    }),
    onStartTeamflow: () => { throw new Error('关联冲突不得启动 Teamflow'); },
  });

  // 4f. 权限失败（403）
  const permissionDenied = await verifyDualEntryScenario({
    entry: 'gitee-issue',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    ...buildAdapters({
      dopOut: () => okJson(baseDop),
      giteeOut: () => ({ exitCode: 1, stdout: '', stderr: 'HTTP 403 Forbidden: permission denied', timedOut: false, truncated: false }),
    }),
    onStartTeamflow: () => { throw new Error('权限失败不得启动 Teamflow'); },
  });

  // 4g. 版本不可核对（截断输出）
  const unverifiableRevision = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    ...buildAdapters({
      dopOut: () => okJson(baseDop),
      giteeOut: () => okJson({ data: baseGitee }, { truncated: true }),
    }),
    onStartTeamflow: () => { throw new Error('版本不可核对不得启动 Teamflow'); },
  });

  return Object.freeze({
    evidenceSource: 'synthetic',
    observedAt: now(),
    positive: Object.freeze({ fromDop, fromGitee, handedOffCount: positiveHandedOff.length }),
    titleMatchFlow: Object.freeze({ single: titleMatchSingle, zero: titleMatchZero }),
    contentRevisionChange: Object.freeze({
      before: fromGitee.requirementRevision.gitee.revision,
      after: afterContentEdit.requirementRevision.gitee.revision,
      changed: fromGitee.requirementRevision.gitee.revision !== afterContentEdit.requirementRevision.gitee.revision,
      kind: afterContentEdit.requirementRevision.gitee.kind,
    }),
    negatives: Object.freeze({
      closedTitleMatch,
      incompleteListZero,
      multipleTitleMatches,
      missingAssociation,
      conflictingAssociation,
      permissionDenied,
      unverifiableRevision,
    }),
  });
}

function runReadOnlyExec(bin, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const start = Date.now();
    execFile(bin, args, { shell: false, timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const durationMs = Date.now() - start;
      // B6：maxBuffer 溢出明确标 truncated:true，不与进程未启动（SPAWN_FAILED）混淆
      if (error && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        resolve({
          exitCode: 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          durationMs,
          timedOut: false,
          truncated: true,
        });
        return;
      }
      if (error && error.killed) {
        resolve({ exitCode: null, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), durationMs, timedOut: true, truncated: false });
        return;
      }
      const exitCode = error ? (Number.isInteger(error.code) ? error.code : null) : 0;
      resolve({
        exitCode,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
        durationMs,
        timedOut: false,
        truncated: false,
      });
    });
  });
}

/**
 * 企业授权环境只读取证（B3 + B4）：
 * - 入口 1（`fromDop`）：给出 `--workspace-repo` 时，真实执行 `dop change view` +
 *   `gh issue list --state all` + 逐候选 `gh issue view` 核状态，触达 1 条/0 条/多条/非活跃/满页全部分流；
 * - 入口 2（`fromGitee`）：给出 `--issue` 时，真实执行 `gh issue view` 读单条 Issue 并核对 `dop change view`；
 * - 零写命令审计覆盖两条路径实际发出的全部子进程调用。
 */
export async function runEnterpriseProbe({
  changeId,
  issueTarget = '',
  workspaceRepository = '',
  dopBin = 'dop',
  ghBin = 'gh',
  giteeHost = '',
  now = () => new Date().toISOString(),
  exec = runReadOnlyExec,
}) {
  const observedAt = now();
  const [dopVer, ghVer] = await Promise.all([
    exec(dopBin, ['--version']),
    exec(ghBin, ['--version']),
  ]);

  const parsedIssue = parseQualifiedIssueTarget(issueTarget);
  const resolvedRepo = text(workspaceRepository) || parsedIssue?.repository || '';

  const makeScopedAdapters = () => {
    const executedCommands = [];
    const trackedExec = (bin, args) => {
      executedCommands.push({ bin, args: [...args] });
      return exec(bin, args);
    };
    return {
      executedCommands,
      dopAdapter: createDopAdapter({ runner: { run: ({ bin, args }) => trackedExec(bin, args) }, dopBin, now }),
      giteeAdapter: createGiteeAdapter({ runner: { run: ({ bin, args }) => trackedExec(bin, args) }, cliPath: ghBin, host: giteeHost, now }),
    };
  };

  // 入口 1：从 DOP 变更出发（优先走当前仓库全状态检索 + 逐条 issue view 核状态）
  const dopSide = makeScopedAdapters();
  const fromDop = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId,
    issueTarget: resolvedRepo !== '' ? '' : issueTarget,
    workspaceRepository: resolvedRepo,
    discoverFromWorkspace: resolvedRepo !== '',
    dopAdapter: dopSide.dopAdapter,
    giteeAdapter: dopSide.giteeAdapter,
    giteeHost,
    executedCommands: dopSide.executedCommands,
  });

  // 入口 2：从 Gitee Issue 出发（若提供了 --issue，则直接读单条 Issue 并交叉核对 DOP 变更）
  let fromGitee = null;
  if (text(issueTarget) !== '') {
    const giteeSide = makeScopedAdapters();
    fromGitee = await verifyDualEntryScenario({
      entry: 'gitee-issue',
      changeId,
      issueTarget,
      workspaceRepository: resolvedRepo,
      dopAdapter: giteeSide.dopAdapter,
      giteeAdapter: giteeSide.giteeAdapter,
      giteeHost,
      executedCommands: giteeSide.executedCommands,
    });
  }

  const okStatuses = new Set(['verified', 'verified_by_title_match']);
  const consistentAcrossEntries = fromGitee === null
    ? okStatuses.has(fromDop.status)
    : (
        okStatuses.has(fromDop.status)
        && okStatuses.has(fromGitee.status)
        && fromDop.changeId === fromGitee.changeId
        && fromDop.issueId === fromGitee.issueId
        && fromDop.repository === fromGitee.repository
        && fromDop.requirementRevision.dop.revision === fromGitee.requirementRevision.dop.revision
        && fromDop.requirementRevision.gitee.revision === fromGitee.requirementRevision.gitee.revision
      );

  return Object.freeze({
    evidenceSource: 'enterprise',
    observedAt,
    cliVersions: Object.freeze({
      dop: dopVer.exitCode === 0 ? text(dopVer.stdout).split('\n')[0] : `unavailable(exit=${dopVer.exitCode})`,
      gitee: ghVer.exitCode === 0 ? text(ghVer.stdout).split('\n')[0] : `unavailable(exit=${ghVer.exitCode})`,
    }),
    fromDop,
    fromGitee,
    consistentAcrossEntries,
  });
}

function parseCliArgs(argv) {
  const opts = { mode: 'synthetic', changeId: '', issueTarget: '', workspaceRepository: '', dopBin: 'dop', ghBin: 'gh', giteeHost: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mode') opts.mode = argv[++i] ?? 'synthetic';
    else if (arg === '--change') opts.changeId = argv[++i] ?? '';
    else if (arg === '--issue') opts.issueTarget = argv[++i] ?? '';
    else if (arg === '--workspace-repo') opts.workspaceRepository = argv[++i] ?? '';
    else if (arg === '--dop-bin') opts.dopBin = argv[++i] ?? 'dop';
    else if (arg === '--gh-bin') opts.ghBin = argv[++i] ?? 'gh';
    else if (arg === '--gitee-host') opts.giteeHost = argv[++i] ?? '';
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.mode === 'enterprise') {
    if (opts.changeId === '' || (opts.issueTarget === '' && opts.workspaceRepository === '')) {
      console.error('用法：--mode enterprise --change <变更号> (--workspace-repo <owner/repo> | --issue <owner/repo#数字编号>) [--dop-bin dop] [--gh-bin gh] [--gitee-host host]');
      process.exit(2);
    }
    const report = await runEnterpriseProbe(opts);
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.consistentAcrossEntries ? 0 : 1);
  }
  const report = await runSyntheticSuite();
  console.log(JSON.stringify(report, null, 2));
}
