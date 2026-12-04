#!/usr/bin/env node
/**
 * 双入口（DOP 系统变更 / Gitee Issue）权威关联与需求版本只读取证探针（issue #636）。
 *
 * 两种模式严格分离：
 * - `--mode synthetic`（默认）：用隔离桩驱动真实的 `@heluo/forge-devops` 与 `@heluo/forge-gitee`
 *   适配器及读信封，验证：
 *   1. 结构化关联正例（双入口回到同一变更/Issue/仓库/需求版本，代码版本由 `forge_gitee_delivery_snapshot` 分轨给出）；
 *   2. 平台无结构化关联时的两级标题匹配分流：
 *      - 恰好命中 1 条标题含变更号的 open Issue → 直接复用继续（标明 `title_match_single`，同时保留 `structuredGaps`）；
 *      - 命中 0 条 → `create_issue_needed`（直接新建并回读后再交接）；
 *      - 命中多条 / 仓库或变更冲突 / 权限失败 / 版本不可核对 → 硬停 `blocked`（0 次启动 Teamflow、0 次企业写入），
 *        并给出 `userPrompt`（询问用户如何处理 + 推荐方案）；
 *   3. 固定 `created_at` 修改权威验收正文后，需求版本可区分且标明为 `content_digest`。
 * - `--mode enterprise`：在企业授权环境对真实 `dop` 与企业 Gitee CLI（`gh`）执行只读命令，
 *   采集实际 CLI 版本、时间戳、顶层字段键集、关联/修订候选字段与双入口核对结果；绝不执行任何写命令。
 *
 * 示例：
 *   node scripts/probe/verify-dual-entry-association.mjs --mode synthetic
 *   node scripts/probe/verify-dual-entry-association.mjs --mode enterprise \
 *     --change ARD123456 --issue org/team/repo#12 [--dop-bin dop] [--gh-bin gh]
 */

import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { createDopAdapter } from '../../packages/forge-devops/src/dop-adapter.mjs';
import { normalizeChangeRecord } from '../../packages/forge-devops/src/change-context.mjs';
import { normalizeReadError, normalizeReadResult } from '../../packages/forge-devops/src/read.mjs';
import { createGiteeAdapter } from '../../packages/forge-gitee/src/gitee-adapter.mjs';
import { normalizeGiteeReadError, normalizeGiteeReadResult } from '../../packages/forge-gitee/src/gitee-read.mjs';

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** 已知候选关联键：仅用于只读审计与取证核对，不把未实测字段伪造为既有契约。 */
const DOP_REPO_KEYS = Object.freeze(['repository_ref', 'repository', 'repo', 'repo_path', 'path_with_namespace']);
const DOP_ISSUE_KEYS = Object.freeze(['issue_ref', 'issue_id', 'gitee_issue', 'giteeIssue', 'issue']);
const GITEE_CHANGE_KEYS = Object.freeze(['change_id', 'change_ref', 'changeCode', 'system_change', 'systemChange']);
const GITEE_REPO_KEYS = Object.freeze(['repository_ref', 'path_with_namespace', 'repository', 'repo']);
const REVISION_CANDIDATE_KEYS = Object.freeze(['updated_at', 'updatedAt', 'revision', 'version', 'last_activity_at']);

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
  if (blockingGaps.some((g) => g.code === 'MULTIPLE_TITLE_MATCH_ISSUES')) {
    const list = candidates.map((c) => `#${c.id}（${c.title}）`).join('、');
    return Object.freeze({
      question: `当前仓库${targetRepo ? `（${targetRepo}）` : ''}命中多条标题含 ${changeId} 的 open Issue（${list}），请指定本次要交付哪一条？`,
      recommendation: `推荐：优先选择最新维护且与本次验收标准最一致的那一条（例如 #${candidates[0]?.id ?? ''}），或关闭其余重复 Issue 后再继续。`,
    });
  }
  if (blockingGaps.some((g) => g.code === 'GITEE_REVISION_UNVERIFIABLE' || g.code === 'DOP_REVISION_UNVERIFIABLE' || g.code === 'GITEE_REVISION_IS_CREATED_AT')) {
    return Object.freeze({
      question: '当前需求版本不可核对（输出截断、字段缺失或版本不可区分），请确认如何处理？',
      recommendation: '推荐：缩小输出或升级/核对 CLI 返回完整权威载荷后重读，不基于不可核对的需求版本启动 Teamflow。',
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
 * - 一级（`structured`）：平台结构化关联字段齐备且双入口一致 → `status: 'verified'`，`canStartTeamflow: true`。
 * - 二级（平台无结构化关联，且无冲突/无权限或版本故障，且仓库明确）：
 *   - 标题含变更号的 open Issue 恰好命中 1 条 → `status: 'verified_by_title_match'`，`canStartTeamflow: true`
 *     （直接复用继续，无需停等确认；同时保留 `structuredGaps` 如实记录「标题匹配声明，非平台结构化关联」）；
 *   - 命中 0 条 → `status: 'create_issue_needed'`，`nextAction: 'create_issue'`（无需停等确认，
 *     指示直接在当前仓库新建标题含变更号的 Issue 并回读需求版本后再交接）；
 *   - 命中多条 → `status: 'blocked'`，`canStartTeamflow: false`，给出 `userPrompt`（询问 + 推荐）。
 * - 任一冲突（变更号/仓库/Issue 冲突）、权限失败、版本不可核对（含 `created_at` 假版本或截断）
 *   均强制 `status: 'blocked'`，`canStartTeamflow: false`，`teamflowStartCalls === 0`，`enterpriseWriteCalls === 0`，
 *   并给出 `userPrompt`（询问 + 推荐）。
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
  codeSnapshot = null,
}) {
  const blockingGaps = [];
  const structuredGaps = [];
  const conflicts = [];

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

  // 检查是否走“标题列表检索”（可能 0 条 / 1 条 / 多条）
  const hasCandidateList = Array.isArray(titleMatchCandidates);
  const matchedCandidates = hasCandidateList
    ? titleMatchCandidates
      .filter((item) => isPlainObject(item) && titleContainsChangeId(item.title, dopChangeId || expectedChangeId))
      .map((item) => Object.freeze({ id: String(item.id ?? '').trim(), title: text(item.title) }))
      .filter((item) => item.id !== '')
    : [];

  const isZeroCandidateCreateCase = hasCandidateList && matchedCandidates.length === 0 && giteeEnvelope === null;

  const giteeRevision = text(giteeEnvelope?.source_revision) || null;
  const giteeRevisionKind = text(giteeEnvelope?.source_revision_kind) || null;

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
    } else if (giteeRaw && text(giteeRaw.created_at) !== '' && giteeRevision === text(giteeRaw.created_at)) {
      blockingGaps.push({
        source: 'gitee',
        code: 'GITEE_REVISION_IS_CREATED_AT',
        detail: 'Gitee Issue 版本值等于不可变的 created_at，无法识别正文修改',
      });
    }
  }

  const dopRepo = firstStringField(dopRaw, DOP_REPO_KEYS);
  const dopIssue = firstStringField(dopRaw, DOP_ISSUE_KEYS);
  const giteeIssueId = isPlainObject(giteeRaw) && giteeRaw.id !== undefined && giteeRaw.id !== null
    ? String(giteeRaw.id).trim()
    : '';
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

  // 多条标题命中直接阻断（必须停下来询问并给推荐）
  if (hasCandidateList && matchedCandidates.length > 1) {
    blockingGaps.push({
      source: 'gitee',
      code: 'MULTIPLE_TITLE_MATCH_ISSUES',
      detail: `当前仓库命中 ${matchedCandidates.length} 条标题含 ${dopChangeId || expectedChangeId} 的 open Issue，无法自动唯一选定`,
    });
  }

  // 分流决策：一级结构化关联 vs 二级标题匹配（1 条直接干 / 0 条直接建）vs 阻断
  let status = 'blocked';
  let associationMode = 'blocked';
  let nextAction = 'ask_user';
  let canStartTeamflow = false;
  let resolvedRepository = null;
  let resolvedIssueId = null;
  let associationNotice = '';

  const hasHardFailure = blockingGaps.length > 0 || conflicts.length > 0;
  const hasFullStructuredAssociation = structuredGaps.length === 0 && dopRepo.value !== '';

  if (!hasHardFailure && hasFullStructuredAssociation) {
    status = 'verified';
    associationMode = 'structured';
    nextAction = 'proceed';
    canStartTeamflow = true;
    resolvedRepository = dopRepo.value;
    resolvedIssueId = giteeIssueId;
  } else if (!hasHardFailure && !hasFullStructuredAssociation) {
    const repoForFallback = giteeRepo.value || dopRepo.value || declaredRepo;
    if (repoForFallback === '') {
      blockingGaps.push({
        source: 'association',
        code: 'MISSING_TARGET_REPOSITORY',
        detail: '平台无结构化关联且未提供当前目标仓库，无法定位 Issue',
      });
    } else if (isZeroCandidateCreateCase) {
      // 命中 0 条：无需确认，直接在当前仓库新建标题含变更号的 Issue 并回读需求版本
      status = 'create_issue_needed';
      associationMode = 'title_match_empty';
      nextAction = 'create_issue';
      canStartTeamflow = false;
      resolvedRepository = repoForFallback;
      associationNotice = `当前仓库（${repoForFallback}）未命中标题含 ${dopChangeId} 的 open Issue（0 条），可直接新建 Issue（标题含 ${dopChangeId}）并回读需求版本后进入交付。`;
    } else {
      // 校验单条 Issue 标题是否含变更号（恰好命中 1 条 → 直接复用开干）
      const singleTitleMatched = isPlainObject(giteeRaw) && titleContainsChangeId(giteeRaw.title, dopChangeId);
      const listAllowsSingle = !hasCandidateList || matchedCandidates.length === 1;
      if (singleTitleMatched && listAllowsSingle) {
        status = 'verified_by_title_match';
        associationMode = 'title_match_single';
        nextAction = 'proceed';
        canStartTeamflow = true;
        resolvedRepository = repoForFallback;
        resolvedIssueId = giteeIssueId;
        associationNotice = `标题匹配（非平台结构化关联）：当前仓库（${repoForFallback}）唯一命中 Issue #${giteeIssueId}，直接复用继续；平台仍缺结构化关联字段。`;
      } else {
        blockingGaps.push({
          source: 'gitee',
          code: 'ISSUE_TITLE_MISSING_CHANGE_ID',
          detail: `平台无结构化关联，且目标 Issue（#${giteeIssueId}）标题未包含变更号 ${dopChangeId}`,
        });
      }
    }
  }

  const userPrompt = status === 'blocked'
    ? buildUserPrompt({
        blockingGaps,
        conflicts,
        candidates: matchedCandidates,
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
    userPrompt,
    keyAudit: Object.freeze({
      dop: inspectAuthoritativeKeys(dopRaw),
      gitee: inspectAuthoritativeKeys(giteeRaw),
    }),
  });
}

/**
 * 用给定只读适配器执行一次“DOP 变更 / Gitee Issue”入口核查：
 * - 结构化关联一致或标题唯一命中（1 条）：允许进入 Teamflow 交接（0 次企业写入）；
 * - 命中 0 条且提供 `onCreateIssue` 时可由调用方执行建单并回读；
 * - 命中多条、仓库/变更冲突、权限失败或版本不可核对：硬停，强制 0 次 Teamflow 启动与 0 次企业写入，并给出询问+推荐。
 */
export async function verifyDualEntryScenario({
  entry,
  changeId,
  issueTarget = '',
  workspaceRepository = '',
  titleMatchCandidates = null,
  dopAdapter,
  giteeAdapter,
  giteeHost = 'gitee.corp.example',
  codeSnapshot = null,
  onStartTeamflow = null,
  onEnterpriseWrite = null,
}) {
  let teamflowStartCalls = 0;
  let enterpriseWriteCalls = 0;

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
  if (text(issueTarget) !== '') {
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
    expectedIssueTarget: issueTarget,
    workspaceRepository,
    titleMatchCandidates,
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
  void onEnterpriseWrite;

  return Object.freeze({
    ...evaluation,
    sideEffects: Object.freeze({
      teamflowStartCalls,
      enterpriseWriteCalls,
    }),
  });
}

function makeFakeRunner(handler) {
  const calls = [];
  return {
    calls,
    async run(input) {
      calls.push({ bin: input.bin, args: [...input.args], purpose: input.purpose });
      return handler(input);
    },
  };
}

/** 离线合成回归套件：覆盖结构化正例、标题匹配（1 条直接开干 / 0 条直接新建 / 多条阻断问人）、正文修改版本区分与阻断负例。 */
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
    state: 'opened',
    title: '[ARD123456] 研发首单双入口权威关联核对',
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

  const buildAdapters = ({ dopOut, giteeOut }) => ({
    dopAdapter: createDopAdapter({ runner: makeFakeRunner(dopOut), dopBin: '/opt/corp/dop', now }),
    giteeAdapter: createGiteeAdapter({ runner: makeFakeRunner(giteeOut), cliPath: 'gh', host: 'gitee.corp.example', now }),
  });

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

  // 1. 平台结构化关联正例
  const fromDop = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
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

  // 2. 内网现实路径：平台无结构化关联，但标题含变更号
  const { repository_ref: _r, issue_ref: _i, ...dopWithoutLinks } = baseDop;
  const { change_id: _c, path_with_namespace: _p, ...giteeWithoutLinks } = baseGitee;

  // 2a. 恰好命中 1 条 → 无需确认直接复用开干（同时保留 structuredGaps）
  const titleMatchSingle = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    workspaceRepository: 'corp/forge/demo-service',
    titleMatchCandidates: [{ id: 'I2N6', title: giteeWithoutLinks.title }],
    ...buildAdapters({ dopOut: () => okJson(dopWithoutLinks), giteeOut: () => okJson({ data: giteeWithoutLinks }) }),
    codeSnapshot: sampleCodeSnapshot,
    onStartTeamflow: (payload) => positiveHandedOff.push(payload),
  });

  // 2b. 命中 0 条 → 无需确认，指示直接新建 Issue 后回读继续
  const titleMatchZero = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    issueTarget: '',
    workspaceRepository: 'corp/forge/demo-service',
    titleMatchCandidates: [],
    ...buildAdapters({ dopOut: () => okJson(dopWithoutLinks), giteeOut: () => okJson({ data: giteeWithoutLinks }) }),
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

  // 4. 阻断负例（全部必须停住 + 询问并给推荐 + 0 启动 + 0 写入）
  // 4a. 命中多条标题匹配 Issue
  const multipleTitleMatches = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    workspaceRepository: 'corp/forge/demo-service',
    titleMatchCandidates: [
      { id: 'I2N6', title: '[ARD123456] 后端接口改造' },
      { id: 'I2N9', title: '[ARD123456] 重复创建的同名任务' },
    ],
    ...buildAdapters({ dopOut: () => okJson(dopWithoutLinks), giteeOut: () => okJson({ data: giteeWithoutLinks }) }),
    onStartTeamflow: () => { throw new Error('命中多条候选不得启动 Teamflow'); },
  });

  // 4b. 缺关联且标题也不含变更号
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

  // 4c. 仓库/变更关联冲突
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

  // 4d. 权限失败（403）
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

  // 4e. 版本不可核对（截断输出）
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

/** 企业授权环境只读取证（零写入、零 Teamflow 启动，记录真实 CLI 版本、字段审计与两级核对结论）。 */
export async function runEnterpriseProbe({
  changeId,
  issueTarget,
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

  const dopRunner = { run: ({ bin, args }) => exec(bin, args) };
  const giteeRunner = { run: ({ bin, args }) => exec(bin, args) };
  const dopAdapter = createDopAdapter({ runner: dopRunner, dopBin, now });
  const giteeAdapter = createGiteeAdapter({ runner: giteeRunner, cliPath: ghBin, host: giteeHost, now });

  const fromDop = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId,
    issueTarget,
    dopAdapter,
    giteeAdapter,
    giteeHost,
  });
  const fromGitee = await verifyDualEntryScenario({
    entry: 'gitee-issue',
    changeId,
    issueTarget,
    dopAdapter,
    giteeAdapter,
    giteeHost,
  });

  const okStatuses = new Set(['verified', 'verified_by_title_match']);

  return Object.freeze({
    evidenceSource: 'enterprise',
    observedAt,
    cliVersions: Object.freeze({
      dop: dopVer.exitCode === 0 ? text(dopVer.stdout).split('\n')[0] : `unavailable(exit=${dopVer.exitCode})`,
      gitee: ghVer.exitCode === 0 ? text(ghVer.stdout).split('\n')[0] : `unavailable(exit=${ghVer.exitCode})`,
    }),
    fromDop,
    fromGitee,
    consistentAcrossEntries:
      okStatuses.has(fromDop.status)
      && okStatuses.has(fromGitee.status)
      && fromDop.changeId === fromGitee.changeId
      && fromDop.issueId === fromGitee.issueId
      && fromDop.repository === fromGitee.repository
      && fromDop.requirementRevision.dop.revision === fromGitee.requirementRevision.dop.revision
      && fromDop.requirementRevision.gitee.revision === fromGitee.requirementRevision.gitee.revision,
  });
}

function parseCliArgs(argv) {
  const opts = { mode: 'synthetic', changeId: '', issueTarget: '', dopBin: 'dop', ghBin: 'gh', giteeHost: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mode') opts.mode = argv[++i] ?? 'synthetic';
    else if (arg === '--change') opts.changeId = argv[++i] ?? '';
    else if (arg === '--issue') opts.issueTarget = argv[++i] ?? '';
    else if (arg === '--dop-bin') opts.dopBin = argv[++i] ?? 'dop';
    else if (arg === '--gh-bin') opts.ghBin = argv[++i] ?? 'gh';
    else if (arg === '--gitee-host') opts.giteeHost = argv[++i] ?? '';
  }
  return opts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.mode === 'enterprise') {
    if (opts.changeId === '' || opts.issueTarget === '') {
      console.error('用法：--mode enterprise --change <变更号> --issue <owner/repo#数字编号> [--dop-bin dop] [--gh-bin gh] [--gitee-host host]');
      process.exit(2);
    }
    const report = await runEnterpriseProbe(opts);
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.consistentAcrossEntries ? 0 : 1);
  }
  const report = await runSyntheticSuite();
  console.log(JSON.stringify(report, null, 2));
}
