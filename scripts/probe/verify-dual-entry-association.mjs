#!/usr/bin/env node
/**
 * 双入口（DOP 系统变更 / Gitee Issue）权威关联与需求版本只读取证探针（issue #636）。
 *
 * 两种模式严格分离：
 * - `--mode synthetic`（默认）：用隔离桩驱动真实的 `@heluo/forge-devops` 与 `@heluo/forge-gitee`
 *   适配器及读信封，验证正例（双入口回到同一变更/Issue/仓库/需求版本，代码版本由
 *   `forge_gitee_delivery_snapshot` 分轨给出）、固定 created_at 修改正文后的需求版本区分，
 *   以及缺关联/关联冲突/权限失败/版本不可核对四类负例（Teamflow 启动 0 次、企业写 0 次）。
 * - `--mode enterprise`：在企业授权环境对真实 `dop` 与企业 Gitee CLI（`gh`）执行只读命令，
 *   采集实际 CLI 版本、时间戳、顶层字段键集、关联/修订候选字段与双入口互证结果；绝不执行
 *   任何写命令，若供应方 CLI 尚未提供权威结构化关联字段则保留阻塞结论与所缺字段清单。
 *
 * 示例：
 *   node scripts/probe/verify-dual-entry-association.mjs --mode synthetic
 *   node scripts/probe/verify-dual-entry-association.mjs --mode enterprise \
 *     --change ARD123456 --issue org/team/repo#I2N6 [--dop-bin dop] [--gh-bin gh]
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

/**
 * 核对 DOP 变更与 Gitee Issue 双入口读取结果（纯函数，fail closed）：
 *
 * 必须同时满足：
 * 1. DOP 与 Gitee 只读信封均 `succeeded` 且权限/版本有效（无 AUTH_MISSING / unknown / truncated）；
 * 2. 两侧都能落到**同一系统变更、同一 Issue、唯一仓库**（结构化权威字段齐全且无冲突）；
 * 3. 两侧需求版本均有效且带有明确的 `source_revision_kind`（`platform_revision` 或 `content_digest`），
 *    绝不接受不可变的 `created_at` 作为 Gitee Issue 需求版本；
 * 4. 任何缺口、冲突、权限失败或版本不可核对均返回 `status: 'blocked'` 与明确 `gaps`，
 *    并要求调用方保持 `teamflowStartCalls === 0` 与 `enterpriseWriteCalls === 0`。
 */
export function evaluateDualEntryAssociation({
  entry,
  dopEnvelope,
  dopRaw,
  giteeEnvelope,
  giteeRaw,
  expectedChangeId = '',
  expectedIssueTarget = '',
  codeSnapshot = null,
}) {
  const gaps = [];
  const conflicts = [];

  if (!isPlainObject(dopEnvelope) || dopEnvelope.status !== 'succeeded') {
    gaps.push({
      source: 'dop',
      code: text(dopEnvelope?.error_code) || 'DOP_READ_NOT_SUCCEEDED',
      detail: `DOP 变更只读未就绪（status=${text(dopEnvelope?.status) || 'empty'}）`,
    });
  }
  if (!isPlainObject(giteeEnvelope) || giteeEnvelope.status !== 'succeeded') {
    gaps.push({
      source: 'gitee',
      code: text(giteeEnvelope?.error_code) || 'GITEE_READ_NOT_SUCCEEDED',
      detail: `Gitee Issue 只读未就绪（status=${text(giteeEnvelope?.status) || 'empty'}）`,
    });
  }

  const dopRevision = text(dopEnvelope?.source_revision) || null;
  const dopRevisionKind = text(dopEnvelope?.source_revision_kind) || null;
  const giteeRevision = text(giteeEnvelope?.source_revision) || null;
  const giteeRevisionKind = text(giteeEnvelope?.source_revision_kind) || null;

  if (dopEnvelope?.truncated === true || dopRevision === null) {
    gaps.push({
      source: 'dop',
      code: 'DOP_REVISION_UNVERIFIABLE',
      detail: 'DOP 变更需求版本不可核对（缺失或输出被截断）',
    });
  }
  if (giteeEnvelope?.truncated === true || giteeRevision === null) {
    gaps.push({
      source: 'gitee',
      code: 'GITEE_REVISION_UNVERIFIABLE',
      detail: 'Gitee Issue 需求版本不可核对（缺失或输出被截断）',
    });
  } else if (giteeRaw && text(giteeRaw.created_at) !== '' && giteeRevision === text(giteeRaw.created_at)) {
    gaps.push({
      source: 'gitee',
      code: 'GITEE_REVISION_IS_CREATED_AT',
      detail: 'Gitee Issue 版本值等于不可变的 created_at，无法识别正文修改',
    });
  }

  // 解析两侧结构化标识与权威关联字段（不以入参或标题猜测补齐缺失）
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
      gaps.push({
        source: 'dop',
        code: text(error?.code) || 'DOP_RECORD_INVALID',
        detail: text(error?.message) || 'DOP 变更记录不符合契约',
      });
    }
  } else if (dopEnvelope?.status === 'succeeded') {
    gaps.push({
      source: 'dop',
      code: 'DOP_RECORD_EMPTY',
      detail: 'DOP 变更载荷为空对象，无法核实变更标识与验收内容',
    });
  }

  const dopRepo = firstStringField(dopRaw, DOP_REPO_KEYS);
  const dopIssue = firstStringField(dopRaw, DOP_ISSUE_KEYS);
  const giteeIssueId = isPlainObject(giteeRaw) && giteeRaw.id !== undefined && giteeRaw.id !== null
    ? String(giteeRaw.id).trim()
    : '';
  const giteeChange = firstStringField(giteeRaw, GITEE_CHANGE_KEYS);
  const giteeRepo = firstStringField(giteeRaw, GITEE_REPO_KEYS);

  const parsedTarget = parseQualifiedIssueTarget(expectedIssueTarget);

  if (dopChangeId === '') {
    gaps.push({ source: 'dop', code: 'MISSING_CHANGE_ID', detail: 'DOP 变更缺少权威变更标识' });
  }
  if (giteeIssueId === '') {
    gaps.push({ source: 'gitee', code: 'MISSING_ISSUE_ID', detail: 'Gitee Issue 缺少权威编号字段 id' });
  }
  if (giteeChange.value === '') {
    gaps.push({
      source: 'gitee',
      code: 'MISSING_STRUCTURED_CHANGE_LINK',
      detail: 'Gitee Issue 详情未提供结构化系统变更关联字段（change_id / change_ref）',
    });
  }
  if (dopRepo.value === '' && giteeRepo.value === '') {
    gaps.push({
      source: 'association',
      code: 'MISSING_AUTHORITATIVE_REPOSITORY',
      detail: 'DOP 变更与 Gitee Issue 均未提供结构化权威仓库字段（仅靠调用入参不构成独立关联证明）',
    });
  } else if (dopRepo.value === '') {
    gaps.push({
      source: 'dop',
      code: 'DOP_MISSING_REPOSITORY_LINK',
      detail: 'DOP 变更未提供结构化仓库关联字段（REPO_FACTS_EXTERNAL）',
    });
  }
  if (dopIssue.value === '') {
    gaps.push({
      source: 'dop',
      code: 'DOP_MISSING_ISSUE_LINK',
      detail: 'DOP 变更未提供结构化 Gitee Issue 关联字段',
    });
  }

  // 交叉一致性判定（防止关联打架）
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
        detail: `DOP 变更内仓库字段与关联 Issue 仓库冲突`,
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
  if (parsedTarget !== null) {
    if (dopRepo.value !== '' && dopRepo.value !== parsedTarget.repository) {
      conflicts.push({
        field: 'repository',
        dop: dopRepo.value,
        target: parsedTarget.repository,
        detail: `DOP 仓库与目标引用不一致：DOP=${dopRepo.value}，target=${parsedTarget.repository}`,
      });
    }
    if (giteeRepo.value !== '' && giteeRepo.value !== parsedTarget.repository) {
      conflicts.push({
        field: 'repository',
        gitee: giteeRepo.value,
        target: parsedTarget.repository,
        detail: `Gitee 仓库与目标引用不一致：Gitee=${giteeRepo.value}，target=${parsedTarget.repository}`,
      });
    }
  }

  const resolvedRepository = dopRepo.value !== '' && (giteeRepo.value === '' || giteeRepo.value === dopRepo.value)
    ? dopRepo.value
    : null;
  const ok = gaps.length === 0 && conflicts.length === 0;

  return Object.freeze({
    entry,
    status: ok ? 'verified' : 'blocked',
    canStartTeamflow: ok,
    changeId: ok ? dopChangeId : null,
    issueId: ok ? giteeIssueId : null,
    repository: ok ? resolvedRepository : null,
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
    gaps: Object.freeze(gaps),
    conflicts: Object.freeze(conflicts),
    keyAudit: Object.freeze({
      dop: inspectAuthoritativeKeys(dopRaw),
      gitee: inspectAuthoritativeKeys(giteeRaw),
    }),
  });
}

/**
 * 用给定只读适配器执行一次“DOP 变更 / Gitee Issue”入口核查，并在核查失败时强制保持
 * 零 Teamflow 启动与零企业写入。
 */
export async function verifyDualEntryScenario({
  entry,
  changeId,
  issueTarget,
  dopAdapter,
  giteeAdapter,
  giteeHost = 'gitee.corp.example',
  codeSnapshot = null,
  onStartTeamflow = null,
  onEnterpriseWrite = null,
}) {
  let teamflowStartCalls = 0;
  let enterpriseWriteCalls = 0;

  // 只读读取 DOP 变更
  let dopEnvelope;
  let dopRaw = null;
  try {
    const rawRead = await dopAdapter.readChange({ changeId });
    dopRaw = isPlainObject(rawRead?.raw) ? rawRead.raw : null;
    dopEnvelope = normalizeReadResult({ action: 'change.read', target: changeId, result: rawRead });
  } catch (error) {
    dopEnvelope = normalizeReadError({ action: 'change.read', target: changeId, error });
  }

  // 只读读取 Gitee Issue
  let giteeEnvelope;
  let giteeRaw = null;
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

  const evaluation = evaluateDualEntryAssociation({
    entry,
    dopEnvelope,
    dopRaw,
    giteeEnvelope,
    giteeRaw,
    expectedChangeId: changeId,
    expectedIssueTarget: issueTarget,
    codeSnapshot,
  });

  if (evaluation.canStartTeamflow && typeof onStartTeamflow === 'function') {
    teamflowStartCalls += 1;
    await onStartTeamflow({
      changeId: evaluation.changeId,
      issueId: evaluation.issueId,
      repository: evaluation.repository,
      requirementRevision: evaluation.requirementRevision,
      codeRevision: evaluation.codeRevision,
    });
  }
  // 本核查流程只做只读校验，绝不触发任何企业写入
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

/** 离线合成回归套件：验证正例、正文修改后版本可区分、以及四类阻断负例（零启动、零写入）。 */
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
    title: '研发首单双入口权威关联核对',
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

  const positiveHandedOff = [];
  // 规格 §2.4：`gh issue view <number> -R <owner/repo>` 位置参数是数字 iid（#12），返回 JSON 的 id 是字符串键（I2N6）。
  const ISSUE_TARGET = 'corp/forge/demo-service#12';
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

  // 固定 created_at 修改验收正文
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

  // 负例 1：缺关联（当前真实 CLI 现状：DOP 无仓库/Issue、Gitee 无变更关联）
  const { repository_ref: _r, issue_ref: _i, ...dopWithoutLinks } = baseDop;
  const { change_id: _c, path_with_namespace: _p, ...giteeWithoutLinks } = baseGitee;
  const missingAssociation = await verifyDualEntryScenario({
    entry: 'dop-change',
    changeId: 'ARD123456',
    issueTarget: ISSUE_TARGET,
    ...buildAdapters({ dopOut: () => okJson(dopWithoutLinks), giteeOut: () => okJson({ data: giteeWithoutLinks }) }),
    onStartTeamflow: () => { throw new Error('缺关联不得启动 Teamflow'); },
  });

  // 负例 2：关联冲突（仓库与变更号不一致）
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

  // 负例 3：权限失败（403）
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

  // 负例 4：版本不可核对（截断输出）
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
    contentRevisionChange: Object.freeze({
      before: fromGitee.requirementRevision.gitee.revision,
      after: afterContentEdit.requirementRevision.gitee.revision,
      changed: fromGitee.requirementRevision.gitee.revision !== afterContentEdit.requirementRevision.gitee.revision,
      kind: afterContentEdit.requirementRevision.gitee.kind,
    }),
    negatives: Object.freeze({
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

/** 企业授权环境只读取证（零写入、零 Teamflow 启动，记录真实 CLI 版本与字段审计）。 */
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
      fromDop.status === 'verified'
      && fromGitee.status === 'verified'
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
      console.error('用法：--mode enterprise --change <变更号> --issue <owner/repo#编号> [--dop-bin dop] [--gh-bin gh] [--gitee-host host]');
      process.exit(2);
    }
    const report = await runEnterpriseProbe(opts);
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.consistentAcrossEntries ? 0 : 1);
  }
  const report = await runSyntheticSuite();
  console.log(JSON.stringify(report, null, 2));
}
