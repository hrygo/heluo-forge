/**
 * Issue #636 合成回归测试：DOP / Gitee 双入口权威关联、需求版本与代码版本分轨、缺口零副作用。
 *
 * 注意：本文件验证的是**离线合成证据**（`evidenceSource: 'synthetic'`），不冒充企业授权环境实测；
 * 企业环境实测需在授权内网运行 `scripts/probe/verify-dual-entry-association.mjs --mode enterprise`。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  evaluateDualEntryAssociation,
  runEnterpriseProbe,
  runSyntheticSuite,
} from '../scripts/probe/verify-dual-entry-association.mjs';

test('合成正例：DOP 与 Gitee 双入口回到同一变更、同一 Issue、唯一仓库、一致需求版本，且代码版本由交付快照分轨给出', async () => {
  const report = await runSyntheticSuite();
  assert.equal(report.evidenceSource, 'synthetic');

  const { fromDop, fromGitee } = report.positive;
  assert.equal(fromDop.status, 'verified');
  assert.equal(fromGitee.status, 'verified');
  assert.equal(fromDop.changeId, 'ARD123456');
  assert.equal(fromGitee.changeId, fromDop.changeId);
  assert.equal(fromDop.issueId, 'I2N6');
  assert.equal(fromGitee.issueId, fromDop.issueId);
  assert.equal(fromDop.repository, 'corp/forge/demo-service');
  assert.equal(fromGitee.repository, fromDop.repository);

  // 需求版本：双入口一致，且明确标明内容版本（非平台修订号）
  assert.equal(fromDop.requirementRevision.dop.revision, fromGitee.requirementRevision.dop.revision);
  assert.equal(fromDop.requirementRevision.dop.kind, 'content_digest');
  assert.equal(fromDop.requirementRevision.dop.isContentVersion, true);
  assert.equal(fromDop.requirementRevision.gitee.revision, fromGitee.requirementRevision.gitee.revision);
  assert.equal(fromDop.requirementRevision.gitee.kind, 'content_digest');
  assert.equal(fromDop.requirementRevision.gitee.isContentVersion, true);

  // 代码版本：由 forge_gitee_delivery_snapshot 独立给出，与需求版本分开传递
  assert.equal(fromDop.codeRevision.source, 'forge_gitee_delivery_snapshot');
  assert.equal(fromDop.codeRevision.contentId, 'sha256:synthetic-code-content-id');
  assert.notEqual(fromDop.codeRevision.contentId, fromDop.requirementRevision.gitee.revision);

  // 核实通过后允许交接 Teamflow，且本核查阶段企业写始终为 0
  assert.equal(fromDop.sideEffects.teamflowStartCalls, 1);
  assert.equal(fromGitee.sideEffects.teamflowStartCalls, 1);
  assert.equal(fromDop.sideEffects.enterpriseWriteCalls, 0);
  assert.equal(fromGitee.sideEffects.enterpriseWriteCalls, 0);
});

test('合成回归：固定 created_at 修改权威验收正文后，需求版本可区分且标明为 content_digest', async () => {
  const report = await runSyntheticSuite();
  assert.equal(report.contentRevisionChange.changed, true);
  assert.equal(report.contentRevisionChange.kind, 'content_digest');
  assert.notEqual(report.contentRevisionChange.before, report.contentRevisionChange.after);
});

test('合成负例：缺关联、关联冲突、权限失败、版本不可核对均显示具体缺口，Teamflow 启动和企业写入均为 0 次', async () => {
  const { negatives } = await runSyntheticSuite();

  for (const [name, result] of Object.entries(negatives)) {
    assert.equal(result.status, 'blocked', `${name} 必须阻断`);
    assert.equal(result.canStartTeamflow, false, `${name} 不得放行 Teamflow`);
    assert.equal(result.sideEffects.teamflowStartCalls, 0, `${name} 启动 Teamflow 必须为 0 次`);
    assert.equal(result.sideEffects.enterpriseWriteCalls, 0, `${name} 企业写入必须为 0 次`);
    assert.ok(result.gaps.length + result.conflicts.length > 0, `${name} 必须列出具体缺口或冲突`);
  }

  // 1. 缺关联：暴露当前 CLI 未提供结构化变更/仓库/Issue 关联的具体缺口
  const missingCodes = new Set(negatives.missingAssociation.gaps.map((g) => g.code));
  assert.ok(missingCodes.has('MISSING_STRUCTURED_CHANGE_LINK'));
  assert.ok(missingCodes.has('MISSING_AUTHORITATIVE_REPOSITORY'));
  assert.ok(missingCodes.has('DOP_MISSING_ISSUE_LINK'));

  // 2. 关联冲突：明确指出变更号与仓库冲突
  const conflictFields = new Set(negatives.conflictingAssociation.conflicts.map((c) => c.field));
  assert.ok(conflictFields.has('change_id'));
  assert.ok(conflictFields.has('repository'));

  // 3. 权限失败：明确归因 AUTH_MISSING
  assert.ok(negatives.permissionDenied.gaps.some((g) => g.code === 'AUTH_MISSING'));

  // 4. 版本不可核对（截断）：明确阻断且不编版本
  assert.ok(negatives.unverifiableRevision.gaps.some((g) => g.code === 'GITEE_REVISION_UNVERIFIABLE'));
});

test('显式拒绝以 created_at 作为 Gitee 需求版本的伪造信封', () => {
  const created = '2026-11-03T19:40:24.433000+08:00';
  const result = evaluateDualEntryAssociation({
    entry: 'gitee-issue',
    dopEnvelope: { status: 'succeeded', source_revision: 'dop:1234567890ab', source_revision_kind: 'content_digest', observed_at: '2026-12-04T00:00:00Z' },
    dopRaw: { id: 'ARD1', title: 't', status: 'open', repository_ref: 'org/repo', issue_ref: 'org/repo#I1' },
    giteeEnvelope: { status: 'succeeded', source_revision: created, source_revision_kind: 'platform_revision', observed_at: '2026-12-04T00:00:00Z' },
    giteeRaw: { id: 'I1', title: 't', created_at: created, change_id: 'ARD1', path_with_namespace: 'org/repo' },
    expectedChangeId: 'ARD1',
    expectedIssueTarget: 'org/repo#I1',
  });
  assert.equal(result.status, 'blocked');
  assert.ok(result.gaps.some((g) => g.code === 'GITEE_REVISION_IS_CREATED_AT'));
});

test('企业模式探针：仅执行只读命令，记录 CLI 版本、时间与供应方缺字段时的阻塞结论', async () => {
  const invoked = [];
  const fakeExec = async (bin, args) => {
    invoked.push([bin, ...args].join(' '));
    if (args.includes('--version')) {
      return { exitCode: 0, stdout: bin === 'dop' ? 'dop version dop-cli 1.0.4\n' : 'gh version gitee-cli 1.0.6\n', stderr: '', durationMs: 1, timedOut: false, truncated: false };
    }
    if (bin === 'dop') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({ code: 'ARD100', state: '开发中', summary: '测试变更', subSystems: [{ name: 'SYS.demo', description: '示例' }] }),
        stderr: '',
        durationMs: 2,
        timedOut: false,
        truncated: false,
      };
    }
    return {
      exitCode: 0,
      stdout: JSON.stringify({
        author: '000001',
        created_at: '2026-11-03T19:40:24.433000+08:00',
        description: '<p>需求正文</p>',
        id: 'I2N6',
        labels: [],
        priority: 'medium',
        state: 'opened',
        title: '测试 Issue',
      }),
      stderr: '',
      durationMs: 2,
      timedOut: false,
      truncated: false,
    };
  };

  const report = await runEnterpriseProbe({
    changeId: 'ARD100',
    issueTarget: 'corp/demo#12',
    now: () => '2026-12-04T12:10:00.000Z',
    exec: fakeExec,
  });

  assert.equal(report.evidenceSource, 'enterprise');
  assert.equal(report.cliVersions.dop, 'dop version dop-cli 1.0.4');
  assert.equal(report.cliVersions.gitee, 'gh version gitee-cli 1.0.6');
  assert.equal(report.observedAt, '2026-12-04T12:10:00.000Z');
  // 供应方当前实测样本仍无结构化关联字段，必须诚实保留阻塞结论，且全部命令均为只读
  assert.equal(report.consistentAcrossEntries, false);
  assert.equal(report.fromDop.status, 'blocked');
  assert.equal(report.fromGitee.status, 'blocked');
  assert.equal(report.fromDop.requirementRevision.gitee.kind, 'content_digest');
  for (const cmd of invoked) {
    assert.doesNotMatch(cmd, /\b(create|update|comment|close|done|merge|push)\b/u, `企业取证严禁触发写命令：${cmd}`);
  }
});
