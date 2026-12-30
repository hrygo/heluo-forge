/**
 * 使用真实分发数据和真实策略验证装配后的能力：
 * 底座单独持有策略，Gitee 和 DevOps 可独立选择，也可以共用同一份目录；
 * 研发套件与单装层重叠时，保留一份工具面。原生等待与销毁另由 Host 探针验证。
 * DevOps 用四工具等价夹具，不跨包导入源码。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { apply } from '../src/index.mjs';
import { GITEE_READ_ACTIONS } from '../src/gitee-read.mjs';
import { GITEE_JUDGE_TOOLS, GITEE_TOOLS } from '../src/gitee-tools.mjs';
import { createEquivalentPlatformPlugin, createFakeHost, readPatch } from './helpers/fake-host.mjs';

const GITEE_PATCH = fileURLToPath(new URL('../cordis.patch.yml', import.meta.url));
const DEVOPS_PATCH = fileURLToPath(new URL('../../forge-plugin-devops/cordis.patch.yml', import.meta.url));
const BASE_PATCH = fileURLToPath(new URL('../../forge-enterprise-bundle/cordis.patch.yml', import.meta.url));
const SUITE_PATCH = fileURLToPath(new URL('../../forge-engineering-bundle/cordis.patch.yml', import.meta.url));

const POLICY_NAME = '@heluo/forge-core-policy';
const SHARED_POLICY_ID = 'heluo-policy';
/** P0 目录：八条受控写（只读动作不登记）。 */
const UNION_ACTIONS = Object.freeze([
  'gitee.issue.write',
  'gitee.pr.write',
  'change.clarification.write',
  'gitee.review.publish',
  'gitee.git.push',
  'gitee.review.record',
  'expert.dispatch', 'expert.followup',
]);
/** 只读动作：仍在词表里，但不再进目录、不进受控流水线。 */
const READ_ACTIONS = Object.freeze([
  'change.read',
  'change.list',
  'gitee.repository.read',
  'gitee.issue.read',
  'gitee.pr.read',
  'gitee.delivery.judge',
]);
/** 本包工具面（r12）：3 读 + 4 受控写 + 1 判定 + 1 快照 + 2 git = 11。 */
const GITEE_TOOL_COUNT = 11;
/** devops 工具面 4 个（等价假插件按同一数量开工具）。 */
const DEVOPS_EQUIVALENT_TOOLS = Object.freeze(
  Array.from({ length: 4 }, (_, index) => `forge_devops_equivalent_${index + 1}`),
);
const TOTAL_TOOL_COUNT = GITEE_TOOL_COUNT + DEVOPS_EQUIVALENT_TOOLS.length;

async function layers() {
  const [base, gitee, devops, suite] = await Promise.all([BASE_PATCH, GITEE_PATCH, DEVOPS_PATCH, SUITE_PATCH].map(readPatch));
  const policies = base.filter(row => row.name === POLICY_NAME);
  assert.deepEqual(policies.map(row => row.id), [SHARED_POLICY_ID]);
  const [policy] = policies;
  assert.deepEqual(policy.catalog.map(entry => entry.action), [...UNION_ACTIONS]);
  for (const row of policy.catalog) assert.deepEqual(Object.keys(row).sort(), ['action', 'category', 'target']);
  for (const [name, rows] of [['gitee', gitee], ['devops', devops], ['engineering', suite]]) {
    assert.ok(!rows.some(row => row.name === POLICY_NAME || row.id === SHARED_POLICY_ID), `${name} 不得复制底座策略`);
  }
  for (const row of [policy, ...gitee, ...devops, ...suite]) {
    assert.equal(row.isolate, undefined, `${row.id} 不得分隔共享策略`);
  }
  return { base, gitee, devops, suite, policy };
}

function devopsEquivalent() {
  // P0 的 devops 挂载只要求策略提供 executeAction（只读动作不登记）。
  return createEquivalentPlatformPlugin({
    label: 'forge-devops-equivalent',
    toolNames: DEVOPS_EQUIVALENT_TOOLS,
  });
}

/** 对已就绪组合按 Loader 行 ID 去重，单独验证业务挂载后果。 */
function mergeRows(layersInOrder) {
  const byId = new Map();
  for (const rows of layersInOrder) {
    for (const row of rows) byId.set(row.id, row);
  }
  return [...byId.values()];
}

/** 按宿主的行为挂一整层：每一行独立成败，**不因某行失败而中断后续行**。 */
function mountLayer(host, rows) {
  const results = [];
  for (const row of rows) {
    if (row.name === POLICY_NAME) {
      const mounted = host.mountPolicy({ catalog: row.catalog, audit: row.audit, isolate: row.isolate });
      results.push({ kind: 'policy', row, ...mounted });
      continue;
    }
    const plugin = row.name === '@heluo/forge-plugin-gitee' ? apply : row.name === '@heluo/forge-plugin-devops' ? devopsEquivalent() : undefined;
    if (plugin === undefined) continue;
    const mounted = host.mount(plugin, row.config, row.name, { isolate: row.isolate });
    results.push({ kind: 'plugin', row, ...mounted });
  }
  return results;
}

const failuresOf = (results) => results.filter((result) => result.ok !== true).map((result) => `${result.row.id}:${result.code ?? 'ok'}`);

test('形态 A: 底座 + Gitee——11 个工具、8 条受控写目录、单实例落在 root 域', async () => {
  const { base, gitee } = await layers();
  const host = createFakeHost();
  const results = mountLayer(host, mergeRows([base, gitee]));

  assert.deepEqual(failuresOf(results), [], '单装不该有任何失败行');
  assert.equal(host.services.get('gitee').status(), 'ready');
  const policy = host.policyIn(undefined);
  assert.ok(policy !== undefined, '策略必须在 root 域（r10 不再用 isolate）');
  assert.equal(host.policyIn('gitee'), undefined, '不存在 gitee 隔离域');
  assert.equal(host.realms.size, 0, '全仓不得再有 isolate 服务域');
  assert.equal(policy.catalog.size, UNION_ACTIONS.length);
  for (const action of UNION_ACTIONS) {
    const entry = policy.catalog.get(action);
    assert.ok(entry, `${action} 应随包登记`);
    assert.equal(entry.enabled, undefined, `${action} 不应该再有 enabled 字段`);
    assert.ok(['dev-write', 'review-write', 'remote-write', 'human-record'].includes(entry.category), `${action} 必须带内置分类`);
  }
  for (const action of READ_ACTIONS) {
    assert.equal(policy.catalog.has(action), false, `${action} 是只读动作，不应登记`);
  }
  assert.equal(GITEE_TOOLS.length, GITEE_TOOL_COUNT);
  assert.deepEqual(host.toolNames(), [...GITEE_TOOLS]);
  assert.equal(GITEE_READ_ACTIONS.length, 3, 'r10 不减少只读动作');
  assert.equal(GITEE_JUDGE_TOOLS.length, 1, '判定仍是一条只读工具');
});

test("形态 A': 底座 + DevOps——4 个工具独立装配，不依赖 Gitee", async () => {
  const { base, devops } = await layers();
  const host = createFakeHost();
  const results = mountLayer(host, mergeRows([base, devops]));

  assert.deepEqual(failuresOf(results), [], 'devops 单装不该失败（缺 gitee 的读动作不影响它）');
  assert.equal(host.policyIn(undefined).catalog.size, UNION_ACTIONS.length);
  assert.deepEqual(host.toolNames(), [...DEVOPS_EQUIVALENT_TOOLS]);
});

test('形态 B: 叠加两个业务层——只有底座提供策略，15 个工具全枚举、0 行失败', async () => {
  const { base, gitee, devops } = await layers();

  for (const [first, second, label] of [[devops, gitee, '先 devops 后 gitee'], [gitee, devops, '先 gitee 后 devops']]) {
    const host = createFakeHost();
    const results = mountLayer(host, mergeRows([base, first, second]));

    assert.deepEqual(failuresOf(results), [], `${label}：叠加不得让任何一行失败（AC-13 的判据）`);
    assert.equal(host.realms.size, 0, `${label}：两处都不写 isolate，不应产生隔离域`);
    assert.ok(host.policyIn(undefined) !== undefined, `${label}：root 域必须有唯一的策略实例`);
    assert.equal(host.policyIn('gitee'), undefined, `${label}：不得再有第二份策略实例`);

    assert.equal(host.toolNames().length, TOTAL_TOOL_COUNT, `${label}：工具面应为 4 + 11 = 15`);
    assert.deepEqual(
      [...host.toolNames()].sort(),
      [...DEVOPS_EQUIVALENT_TOOLS, ...GITEE_TOOLS].sort(),
      `${label}：两边的工具都必须可枚举`,
    );
    assert.equal(new Set(host.toolNames()).size, host.toolNames().length, `${label}：工具名不得重复`);
    assert.equal(host.services.get('gitee').status(), 'ready', `${label}：本包服务必须就绪`);
  }
});

test('形态 B-: 底座删一条受控写时，业务层顺序不会补回该动作，也不阻断其余挂载', async () => {
  const { base, gitee, devops, policy } = await layers();
  const altered = base.map(row => row === policy
    ? { ...row, catalog: row.catalog.filter(entry => entry.action !== 'gitee.pr.write') }
    : row);

  for (const overlays of [[gitee, devops], [devops, gitee]]) {
    const host = createFakeHost();
    const results = mountLayer(host, mergeRows([altered, ...overlays]));
    assert.deepEqual(failuresOf(results), [], '目录缺一条不再拒绝挂载');
    assert.equal(host.policyIn(undefined).catalog.size, UNION_ACTIONS.length - 1);
    assert.equal(host.policyIn(undefined).catalog.has('gitee.pr.write'), false, '业务层不得补回底座已删的条目');
    assert.equal(host.services.get('gitee').status(), 'ready');
    assert.equal(host.toolNames().length, TOTAL_TOOL_COUNT);
  }
});

test('形态 C: 研发套件叠加单装层——8 条受控写、15 个唯一工具；卸载归零', async () => {
  const { base, gitee, devops, suite, policy: basePolicy } = await layers();
  const host = createFakeHost();

  const merged = mergeRows([base, suite, devops, gitee]);
  const results = mountLayer(host, merged);
  assert.deepEqual(failuresOf(results), []);
  const policy = host.policyIn(undefined);
  assert.equal(policy.catalog.size, UNION_ACTIONS.length);

  const expected = [...DEVOPS_EQUIVALENT_TOOLS, ...GITEE_TOOLS];
  assert.equal(host.toolNames().length, TOTAL_TOOL_COUNT);
  assert.deepEqual([...host.toolNames()].sort(), [...expected].sort());
  assert.deepEqual(host.services.get('gitee').toolNames(), [...GITEE_TOOLS]);

  // 卸载两边都要干净：单实例不等于"谁都不管清理"。
  host.disposeAll();
  assert.deepEqual(host.toolNames(), []);
  assert.equal(host.services.get('gitee'), undefined);

  // 目录是 8 条受控写：登记只决定可见性，放行由内置分类决定。
  assert.equal(policy.catalog.size, basePolicy.catalog.length);
  assert.equal(
    [...policy.catalog.values()].filter((entry) => entry.enabled === true || entry.enabled === false).length,
    0,
    'P0 目录条目不得再有 enabled 开关',
  );
  assert.equal(policy.catalog.get('gitee.git.push')?.decision, 'confirm', 'push 每次推送都要单独确认');
  assert.equal(policy.catalog.get('gitee.review.record')?.decision, 'deny', '人工评审留痕恒拒');
  assert.equal(policy.catalog.has('gitee.delivery.judge'), false, '判定是只读动作，不进目录');
  assert.equal(policy.catalog.get('gitee.issue.write')?.category, 'dev-write');
  assert.equal(policy.catalog.get('gitee.review.publish')?.category, 'review-write');
});

test('形态 D: 受控配置覆盖（删目录项 + denyUnknownAction / denyHumanRecord）拒绝违规写并给出配置诊断，只读入口保持可用', async () => {
  const { base, gitee, policy: basePolicy } = await layers();
  const host = createFakeHost();
  host.services.set('iam', { getView: () => ({ state: 'ready', signedIn: true, principal: { subject: 'svc-coexist' } }) });
  const trimmedCatalog = basePolicy.catalog.filter((entry) => entry.action !== 'gitee.pr.write');
  const mountedPolicy = host.mountPolicy({
    catalog: trimmedCatalog,
    audit: basePolicy.audit,
    rules: { denyUnknownAction: true, denyHumanRecord: true },
  });
  assert.equal(mountedPolicy.ok, true);

  const giteeRow = gitee.find((row) => row.name === '@heluo/forge-plugin-gitee');
  const mountedGitee = host.mount(apply, giteeRow.config, '@heluo/forge-plugin-gitee');
  assert.equal(mountedGitee.ok, true);

  const giteeService = host.services.get('gitee');
  let writeRuns = 0;

  // 1. 被配置覆盖删掉的写动作（gitee.pr.write）：拒绝、零业务调用，且诊断文案指向 heluo-policy 配置（不再残留过时 12 条表述）
  const prDenied = await giteeService.execute({
    action: 'gitee.pr.write',
    target: 'corp/demo!1',
    tool: 'forge_gitee_pr_write',
    confirm: { repo: 'corp/demo', object: 'corp/demo!1' },
    payload: { arguments: { title: 't', body: 'b' }, run: async () => (++writeRuns, { status: 'done' }) },
  });
  assert.equal(prDenied.status, 'denied');
  assert.equal(prDenied.reason, 'GUARD_ACTION_UNREGISTERED');
  assert.match(prDenied.detail, /heluo-policy/u);
  assert.equal(prDenied.detail.includes('12 条'), false, '诊断文案不得残留过时的 12 条目录表述');
  assert.equal(writeRuns, 0);

  // 2. 人工留痕（gitee.review.record）在 denyHumanRecord=true 下拒绝且零调用
  const humanDenied = await giteeService.execute({
    action: 'gitee.review.record',
    target: 'corp/demo!1',
    tool: 'forge_gitee_review_record',
    payload: { arguments: {}, run: async () => (++writeRuns, { status: 'done' }) },
  });
  assert.equal(humanDenied.status, 'denied');
  assert.equal(writeRuns, 0);

  // 3. 已登记且满足契约的受控写（gitee.issue.write）在获准身份下执行 1 次并留下成对审计
  const issueAllowed = await giteeService.execute({
    action: 'gitee.issue.write',
    target: 'corp/demo#2',
    tool: 'forge_gitee_issue_write',
    confirm: { repo: 'corp/demo', object: 'corp/demo#2' },
    payload: { arguments: { title: 'ok' }, run: async () => (++writeRuns, { status: 'done', id: '2' }) },
  });
  assert.equal(issueAllowed.status, 'done');
  assert.equal(writeRuns, 1);
  const issueAudit = mountedPolicy.policy.auditRecords().filter((record) => record.action === 'gitee.issue.write');
  assert.deepEqual(issueAudit.map((record) => record.phase), ['begin', 'settle']);
  assert.equal(issueAudit[0].operationId, issueAudit[1].operationId);
  assert.equal(issueAudit[0].subject, 'gitee');
  assert.equal(issueAudit[0].actor, 'svc-coexist');

  // 4. 同一装配下，只读动作不在目录里也不受 denyUnknownAction 误伤
  assert.equal(mountedPolicy.policy.decide({ action: 'gitee.repository.read', target: 'corp/demo' }).action, 'allow');

  // 5. 热重载：卸载后旧服务句柄 fail-closed，重新挂载完整目录后工具面与写入口恢复正常
  host.disposeAll();
  assert.equal(host.toolNames().length, 0);
  assert.equal(host.policyIn(undefined), undefined);
  assert.throws(() => giteeService.execute({
    action: 'gitee.issue.write',
    target: 'corp/demo#3',
    confirm: { repo: 'corp/demo', object: 'corp/demo#3' },
    payload: { arguments: {}, run: async () => (++writeRuns, { status: 'done' }) },
  }), { code: 'GITEE_STATUS_DISPOSED' });
  assert.equal(writeRuns, 1, '热重载卸载后的旧句柄不得触达业务端口');

  const reloadedPolicy = host.mountPolicy({ catalog: basePolicy.catalog, audit: basePolicy.audit });
  assert.equal(reloadedPolicy.ok, true);
  const reloadedGitee = host.mount(apply, giteeRow.config, '@heluo/forge-plugin-gitee');
  assert.equal(reloadedGitee.ok, true);
  assert.equal(host.toolNames().length, GITEE_TOOL_COUNT);
  const prAfterReload = await host.services.get('gitee').execute({
    action: 'gitee.pr.write',
    target: 'corp/demo!1',
    tool: 'forge_gitee_pr_write',
    confirm: { repo: 'corp/demo', object: 'corp/demo!1' },
    payload: { arguments: { title: 't', body: 'b' }, run: async () => (++writeRuns, { status: 'done' }) },
  });
  assert.equal(prAfterReload.status, 'done');
  assert.equal(writeRuns, 2);
  host.disposeAll();
});
