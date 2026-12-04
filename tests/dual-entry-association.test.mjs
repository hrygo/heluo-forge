/**
 * Issue #636 合成回归测试：DOP / Gitee 双入口关联（结构化 + 标题匹配分流）、需求版本与代码版本分轨、阻断零副作用。
 *
 * 注意：本文件验证的是**离线合成证据**（`evidenceSource: 'synthetic'`），不冒充企业授权环境实测；
 * 企业环境实测需在授权内网运行 `scripts/probe/verify-dual-entry-association.mjs --mode enterprise`。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  countWriteCommands,
  evaluateDualEntryAssociation,
  runEnterpriseProbe,
  runSyntheticSuite,
} from '../scripts/probe/verify-dual-entry-association.mjs';

const VALID_DOP_RAW = Object.freeze({
  id: 'ARD1',
  title: '合法测试变更',
  status: '开发中',
  description: '需求说明',
  acceptance_criteria: ['AC-1'],
  repository_ref: 'org/repo',
  issue_ref: 'org/repo#I1',
});

test('合成正例：平台结构化关联齐备时，双入口回到同一变更/Issue/唯一仓库/一致需求版本，且不被多条同名标题误阻断（B1）', async () => {
  const report = await runSyntheticSuite();
  assert.equal(report.evidenceSource, 'synthetic');

  const { fromDop, fromGitee } = report.positive;
  assert.equal(fromDop.status, 'verified');
  assert.equal(fromDop.associationMode, 'structured');
  assert.ok(fromDop.notes.some((n) => n.includes('忽略同仓库')), '结构化关联成立时只记录备注，不被同名标题候选阻断');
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
  assert.equal(fromDop.requirementRevision.gitee.field, 'content_digest');
  assert.equal(fromDop.requirementRevision.gitee.isContentVersion, true);

  // 代码版本：由 forge_gitee_delivery_snapshot 独立给出，与需求版本分开传递
  assert.equal(fromDop.codeRevision.source, 'forge_gitee_delivery_snapshot');
  assert.equal(fromDop.codeRevision.contentId, 'sha256:synthetic-code-content-id');
  assert.notEqual(fromDop.codeRevision.contentId, fromDop.requirementRevision.gitee.revision);

  // 可失败的只读命令审计：实际发出的全部命令中写命令为 0
  assert.equal(fromDop.sideEffects.teamflowStartCalls, 1);
  assert.equal(fromGitee.sideEffects.teamflowStartCalls, 1);
  assert.ok(fromDop.sideEffects.executedCommands.length > 0, '必须真实记录发出的命令用于只读审计');
  assert.equal(fromDop.sideEffects.writeCommandCalls, 0);
  assert.equal(fromGitee.sideEffects.writeCommandCalls, 0);
});

test('内网标题匹配分流（A1）：经 created + processing 双状态 --search 检索并逐条 issue view 核状态，1 条活跃直接复用、0 条全量指示新建', async () => {
  const { titleMatchFlow } = await runSyntheticSuite();

  // 恰好命中 1 条活跃 Issue（created 仅有模糊误命中单被标题过滤，processing 命中 1 条）→ 直接复用
  const single = titleMatchFlow.single;
  assert.equal(single.status, 'verified_by_title_match');
  assert.equal(single.associationMode, 'title_match_single');
  assert.equal(single.issueState, 'processing');
  assert.equal(single.nextAction, 'proceed');
  assert.equal(single.canStartTeamflow, true);
  assert.equal(single.sideEffects.teamflowStartCalls, 1);
  assert.equal(single.sideEffects.writeCommandCalls, 0);
  assert.ok(
    single.sideEffects.executedCommands.some((c) => c.args.includes('--state') && c.args.includes('created') && c.args.includes('--search') && c.args.includes('ARD123456')),
    '必须用 --search <变更号> 查询 --state created',
  );
  assert.ok(
    single.sideEffects.executedCommands.some((c) => c.args.includes('--state') && c.args.includes('processing') && c.args.includes('--search') && c.args.includes('ARD123456')),
    '必须用 --search <变更号> 查询 --state processing',
  );
  assert.ok(
    single.sideEffects.executedCommands.some((c) => c.args[0] === 'issue' && c.args[1] === 'view'),
    '清单行无 state，必须逐候选执行 issue view 核实状态',
  );
  assert.match(single.associationNotice, /标题匹配（非平台结构化关联）/);
  assert.ok(single.structuredGaps.some((g) => g.code === 'MISSING_STRUCTURED_CHANGE_LINK'));

  // 命中 0 条且两次检索均全量覆盖：指示经受控写门禁新建 Issue 并回读
  const zero = titleMatchFlow.zero;
  assert.equal(zero.status, 'create_issue_needed');
  assert.equal(zero.associationMode, 'title_match_empty');
  assert.equal(zero.nextAction, 'create_issue');
  assert.equal(zero.repository, 'corp/forge/demo-service');
  assert.equal(zero.changeId, 'ARD123456');
  assert.equal(zero.sideEffects.teamflowStartCalls, 0);
  assert.equal(zero.sideEffects.writeCommandCalls, 0);
});

test('合成回归：固定 created_at 修改权威验收正文后，需求版本可区分且标明为 content_digest', async () => {
  const report = await runSyntheticSuite();
  assert.equal(report.contentRevisionChange.changed, true);
  assert.equal(report.contentRevisionChange.kind, 'content_digest');
  assert.notEqual(report.contentRevisionChange.before, report.contentRevisionChange.after);
});

test('阻断负例（A1 + 常规）：已关闭 Issue、未查全清单、多条活跃、标题缺号、冲突、权限失败、截断均硬停并给推荐，0 启动 0 写命令', async () => {
  const { negatives } = await runSyntheticSuite();

  for (const [name, result] of Object.entries(negatives)) {
    assert.equal(result.status, 'blocked', `${name} 必须阻断`);
    assert.equal(result.nextAction, 'ask_user', `${name} 必须转交用户决定`);
    assert.equal(result.canStartTeamflow, false, `${name} 不得放行 Teamflow`);
    assert.equal(result.sideEffects.teamflowStartCalls, 0, `${name} 启动 Teamflow 必须为 0 次`);
    assert.equal(result.sideEffects.writeCommandCalls, 0, `${name} 写命令必须为 0 次`);
    assert.ok(result.blockingGaps.length + result.conflicts.length > 0, `${name} 必须列出具体阻断缺口或冲突`);
    assert.ok(result.userPrompt && result.userPrompt.question.length > 0, `${name} 必须询问用户怎么处理`);
    assert.ok(result.userPrompt && result.userPrompt.recommendation.includes('推荐：'), `${name} 必须给出推荐方案`);
  }

  // A1：已关闭的旧 Issue 不得当活跃单复用
  assert.ok(negatives.closedTitleMatch.blockingGaps.some((g) => g.code === 'ISSUE_STATE_NOT_ACTIVE'));
  // A1：total_count > count（未查全）不得下 0 条结论自动建单
  assert.ok(negatives.incompleteListZero.blockingGaps.some((g) => g.code === 'ISSUE_LIST_INCOMPLETE'));
  // 多条活跃候选
  assert.ok(negatives.multipleTitleMatches.blockingGaps.some((g) => g.code === 'MULTIPLE_TITLE_MATCH_ISSUES'));
  assert.match(negatives.multipleTitleMatches.userPrompt.question, /命中多条标题含 ARD123456/);
  // 缺结构化关联且标题无变更号
  assert.ok(negatives.missingAssociation.blockingGaps.some((g) => g.code === 'ISSUE_TITLE_MISSING_CHANGE_ID'));
  // 关联冲突
  const conflictFields = new Set(negatives.conflictingAssociation.conflicts.map((c) => c.field));
  assert.ok(conflictFields.has('change_id'));
  assert.ok(conflictFields.has('repository'));
  // 权限失败
  assert.ok(negatives.permissionDenied.blockingGaps.some((g) => g.code === 'AUTH_MISSING'));
  // 版本不可核对（截断）
  assert.ok(negatives.unverifiableRevision.blockingGaps.some((g) => g.code === 'GITEE_REVISION_UNVERIFIABLE'));
});

test('A2 回归：平台返回 updated_at === created_at 的未编辑新 Issue 正常放行，但以 created_at 冒充版本必拒（B8 合法夹具）', () => {
  const ts = '2026-11-03T19:40:24.433000+08:00';
  // 正例：真实平台修订字段 updated_at 恰好等于 created_at（刚创建从未编辑）
  const freshIssue = evaluateDualEntryAssociation({
    entry: 'gitee-issue',
    dopEnvelope: { status: 'succeeded', source_revision: 'dop:1234567890ab', source_revision_kind: 'content_digest', observed_at: '2026-12-04T00:00:00Z' },
    dopRaw: VALID_DOP_RAW,
    giteeEnvelope: { status: 'succeeded', source_revision: ts, source_revision_kind: 'platform_revision', source_revision_field: 'updated_at', observed_at: '2026-12-04T00:00:00Z' },
    giteeRaw: { id: 'I1', title: '[ARD1] 新建未编辑', state: 'created', created_at: ts, updated_at: ts, change_id: 'ARD1', path_with_namespace: 'org/repo' },
    expectedChangeId: 'ARD1',
    expectedIssueTarget: 'org/repo#1',
  });
  assert.equal(freshIssue.status, 'verified', 'updated_at === created_at 的合法平台修订不得误杀');

  // 负例 1：载荷没有 updated_at，却把 created_at 当 source_revision
  const forgedWithoutUpdatedAt = evaluateDualEntryAssociation({
    entry: 'gitee-issue',
    dopEnvelope: { status: 'succeeded', source_revision: 'dop:1234567890ab', source_revision_kind: 'content_digest', observed_at: '2026-12-04T00:00:00Z' },
    dopRaw: VALID_DOP_RAW,
    giteeEnvelope: { status: 'succeeded', source_revision: ts, source_revision_kind: 'platform_revision', observed_at: '2026-12-04T00:00:00Z' },
    giteeRaw: { id: 'I1', title: '[ARD1] 缺 updated_at', state: 'created', created_at: ts, change_id: 'ARD1', path_with_namespace: 'org/repo' },
    expectedChangeId: 'ARD1',
    expectedIssueTarget: 'org/repo#1',
  });
  assert.equal(forgedWithoutUpdatedAt.status, 'blocked');
  assert.deepEqual(forgedWithoutUpdatedAt.blockingGaps.map((g) => g.code), ['GITEE_REVISION_IS_CREATED_AT']);

  // 负例 2：显式标明 source_revision_field='created_at'
  const forgedField = evaluateDualEntryAssociation({
    entry: 'gitee-issue',
    dopEnvelope: { status: 'succeeded', source_revision: 'dop:1234567890ab', source_revision_kind: 'content_digest', observed_at: '2026-12-04T00:00:00Z' },
    dopRaw: VALID_DOP_RAW,
    giteeEnvelope: { status: 'succeeded', source_revision: ts, source_revision_kind: 'platform_revision', source_revision_field: 'created_at', observed_at: '2026-12-04T00:00:00Z' },
    giteeRaw: { id: 'I1', title: '[ARD1] 显式取 created_at', state: 'created', created_at: ts, updated_at: ts, change_id: 'ARD1', path_with_namespace: 'org/repo' },
    expectedChangeId: 'ARD1',
    expectedIssueTarget: 'org/repo#1',
  });
  assert.equal(forgedField.status, 'blocked');
  assert.deepEqual(forgedField.blockingGaps.map((g) => g.code), ['GITEE_REVISION_IS_CREATED_AT']);
});

test('B5 + B7 回归：写命令审计能失败；候选清单与单条详情自相矛盾时报 CANDIDATE_LIST_MISMATCH', () => {
  // B5 变异证明：若命令列表里混入写子命令，countWriteCommands 必须大于 0（判据会失败）
  assert.equal(countWriteCommands([{ args: ['issue', 'list', '--state', 'all'] }]), 0);
  assert.equal(countWriteCommands([{ args: ['issue', 'create', '-R', 'org/repo', '--title', 'x'] }]), 1);

  // B7：清单 0 条但单条详情标题含变更号 → CANDIDATE_LIST_MISMATCH（而非误导性的 ISSUE_TITLE_MISSING_CHANGE_ID）
  const { repository_ref: _r, issue_ref: _i, ...dopNoLink } = VALID_DOP_RAW;
  const mismatch = evaluateDualEntryAssociation({
    entry: 'dop-change',
    dopEnvelope: { status: 'succeeded', source_revision: 'dop:1234567890ab', source_revision_kind: 'content_digest', observed_at: '2026-12-04T00:00:00Z' },
    dopRaw: dopNoLink,
    giteeEnvelope: { status: 'succeeded', source_revision: 'content:sha256:0123456789abcdef', source_revision_kind: 'content_digest', source_revision_field: 'content_digest', observed_at: '2026-12-04T00:00:00Z' },
    giteeRaw: { id: 'I1', title: '[ARD1] 标题匹配', state: 'created', created_at: '2026-11-03T19:40:24+08:00' },
    expectedChangeId: 'ARD1',
    expectedIssueTarget: 'org/repo#1',
    titleMatchCandidates: [],
  });
  assert.equal(mismatch.status, 'blocked');
  assert.ok(mismatch.blockingGaps.some((g) => g.code === 'CANDIDATE_LIST_MISMATCH'));
});

test('企业模式探针（B3 + B4）：入口 1 经 --workspace-repo 走 created+processing 双状态 --search 发现 Issue，入口 2 直接读 --issue，双路径独立互证且零写命令', async () => {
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
    if (args[0] === 'issue' && args[1] === 'list') {
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          data: {
            list: [
              { id: 3, title: '测试变更 - ARD100', description: '正文', labels: [], updated_at: '2026-12-02T11:22:31+08:00' },
              { id: 1, title: 'test001', description: '', labels: [], updated_at: '2026-11-18T19:12:39+08:00' },
            ],
          },
          meta: { current_page: 1, total_count: 2, total_pages: 1 },
        }),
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
        state: 'created',
        title: '测试变更 - ARD100',
      }),
      stderr: '',
      durationMs: 2,
      timedOut: false,
      truncated: false,
    };
  };

  const report = await runEnterpriseProbe({
    changeId: 'ARD100',
    workspaceRepository: 'corp/demo',
    issueTarget: 'corp/demo#3',
    now: () => '2026-12-04T12:10:00.000Z',
    exec: fakeExec,
  });

  assert.equal(report.evidenceSource, 'enterprise');
  assert.equal(report.cliVersions.dop, 'dop version dop-cli 1.0.4');
  assert.equal(report.cliVersions.gitee, 'gh version gitee-cli 1.0.6');
  assert.equal(report.observedAt, '2026-12-04T12:10:00.000Z');
  assert.equal(report.consistentAcrossEntries, true);
  assert.equal(report.fromDop.status, 'verified_by_title_match');
  assert.equal(report.fromGitee.status, 'verified_by_title_match');
  assert.equal(report.fromDop.issueId, 'I2N6');
  assert.equal(report.fromGitee.issueId, 'I2N6');
  assert.ok(report.fromDop.structuredGaps.some((g) => g.code === 'MISSING_STRUCTURED_CHANGE_LINK'));
  assert.equal(report.fromDop.requirementRevision.gitee.kind, 'content_digest');
  assert.ok(invoked.some((cmd) => cmd.includes('issue list') && cmd.includes('--state created') && cmd.includes('--search ARD100')), '入口 1 必须按 --search 查 created 存量');
  assert.ok(invoked.some((cmd) => cmd.includes('issue list') && cmd.includes('--state processing') && cmd.includes('--search ARD100')), '入口 1 必须按 --search 查 processing 存量');
  assert.equal(countWriteCommands(invoked), 0, '企业取证严禁触发任何写命令');
});
