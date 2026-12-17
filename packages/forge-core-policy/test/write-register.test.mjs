import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { apply } from '../src/index.mjs';
import { BUILTIN_ACTIONS, CATEGORY, defaultDecision } from '../src/classify.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const design = readFileSync(join(root, 'docs/design/plugins/forge-policy.md'), 'utf8');

/**
 * P0 起目录只登记 6 个写动作，只读动作不再进入策略目录（取代事实：旧用例
 * 断言"设计表全部动作都在目录里、只读动作必须登记且 enabled"。现在未登记即
 * 出闸放行、不审计；登记只与写动作一一对应）。本文件把设计 §5.1.1 的分类表
 * 变成可复现证据：
 *   1. 词表仍按设计表分类，默认决策与代码一致（防文档漂移）；
 *   2. 企业底座是唯一登记方，目录恰好 6 条受控写且不接受 enabled；
 *   3. 全关时写动作通过、只加一条审计；身份缺失仍拒绝；
 *   4. 三个开关（denyHumanRecord / confirmPush / denyUnknownAction）打开后才收紧。
 */
function designRows() {
  const section = design.split('#### 5.1.1')[1]?.split('#### 5.1.2')[0] ?? '';
  const rows = [];
  for (const line of section.split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 3) continue;
    const actions = [...cells[0].matchAll(/`([^`]+)`/gu)].map((match) => match[1]);
    rows.push({ actions, category: cells[1], decision: cells[2] });
  }
  return rows;
}

const IDENTITY = Object.freeze({
  getView() {
    return { state: 'ready', signedIn: true, principal: 'user-a', accessExpiresAt: null };
  },
});

const WRITES = [
  'gitee.issue.write',
  'gitee.pr.write',
  'gitee.review.publish',
  'change.clarification.write',
  'gitee.git.push',
  'gitee.review.record',
  'expert.dispatch',
  'expert.followup',
];
const CATALOG = WRITES.map((action) => ({ action, target: targetOf(action), category: BUILTIN_ACTIONS.get(action).category }));
const TOOL = (action) => `forge_${action.replaceAll('.', '_')}`;
const TOOLS = Object.fromEntries(WRITES.map((action) => [TOOL(action), action]));

function targetOf(action) {
  if (action === 'expert.dispatch') return 'expert';
  if (action === 'expert.followup') return 'expert-task';
  if (action === 'change.clarification.write') return 'change';
  if (action === 'gitee.issue.write') return 'issue';
  if (action === 'gitee.pr.write' || action === 'gitee.review.publish' || action === 'gitee.review.record') return 'pull-request';
  return 'repository';
}

const targetValue = (action) => (targetOf(action) === 'repository' ? 'acme/demo' : targetOf(action) === 'issue' ? 'acme/demo!1' : targetOf(action) === 'pull-request' ? 'acme/demo!2' : 'CHG-1');

function fakeHost({ iam = IDENTITY } = {}) {
  const provided = new Map();
  const guards = [];
  const listeners = new Map();
  const ctx = {
    tools: { guard: (fn) => (guards.push(fn), () => guards.splice(guards.indexOf(fn), 1)) },
    on: (event, listener) => (listeners.set(event, listener), () => listeners.delete(event)),
    get(name) {
      if (name === 'iam') return iam;
      return provided.get(name);
    },
    provide: (name, value) => (provided.set(name, value), () => provided.delete(name)),
    effect: (callback) => callback(),
  };
  return { ctx, guards, provided, listeners };
}

function mount({ catalog = CATALOG, rules, iam } = {}) {
  const host = fakeHost({ iam });
  apply(host.ctx, { audit: { sink: 'memory' }, catalog, rules, tools: TOOLS });
  const pre = host.listeners.get('tools/pre-execute');
  const guard = host.guards[0];
  const stage = async (action, args) => {
    const exec = { name: TOOL(action), arguments: args, callId: `c-${action}`, agent: { id: 'agent-1' }, signal: new AbortController().signal };
    const decision = await pre(exec, () => Promise.resolve({ kind: 'allow' }));
    if (decision.kind === 'deny') return { reason: decision.reason };
    return { reason: guard(exec) };
  };
  return { ...host, stage, policy: host.ctx.get('policy') };
}

test('D1: 设计分类表的每个动作都在策略词表里，且默认决策与代码一致', () => {
  const rows = designRows();
  assert.ok(rows.length >= 7, `设计 §5.1.1 分类表至少 7 行，实际 ${rows.length}`);
  const documented = new Set();
  for (const row of rows) {
    for (const action of row.actions) {
      if (action === 'git commit') continue; // 本地动作出闸，不是策略动作
      documented.add(action);
      assert.ok(BUILTIN_ACTIONS.has(action), `设计表列出的 "${action}" 不在策略词表里——照它登记不会生效`);
      const decision = defaultDecision(action);
      const expected = /^allow/u.test(row.decision) ? 'allow' : /^confirm/u.test(row.decision) ? 'confirm' : 'deny';
      assert.equal(decision, expected, `设计表把 "${action}" 写成 ${row.decision}，代码判定是 ${decision}`);
    }
  }
  assert.deepEqual([...BUILTIN_ACTIONS.keys()].sort(), [...documented].sort(), '策略词表与设计分类表必须一一对应');
});

test('D1: 唯一策略归企业底座，实发目录严格等于八条受控写', () => {
  const base = join(root, 'packages', 'forge-enterprise-bundle', 'cordis.patch.yml');
  const policyId = /^\s*- id: ['"]?heluo-policy['"]?[ \t]*(?:#.*)?$/mu;
  const policyName = /^\s*name: ['"]?@heluo\/forge-core-policy['"]?[ \t]*(?:#.*)?$/mu;
  const owners = [];
  for (const pkg of readdirSync(join(root, 'packages'), { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue;
    const dir = join(root, 'packages', pkg.name);
    for (const file of readdirSync(dir).filter((name) => /^cordis\.patch(?:\.[^.]+)*\.ya?ml$/u.test(name))) {
      const path = join(dir, file);
      const yaml = readFileSync(path, 'utf8');
      if (policyId.test(yaml) || policyName.test(yaml)) owners.push(path);
    }
  }
  assert.deepEqual(owners, [base], '业务层不能插入或覆盖底座的策略行');
  const yaml = readFileSync(base, 'utf8');
  const policyRows = [...yaml.matchAll(/^ {4}- id: heluo-policy\n((?: {6}[^\n]*\n?)+)/gmu)];
  assert.equal(policyRows.length, 1);
  const [, row] = policyRows[0];
  assert.match(row, /^ {6}name: '@heluo\/forge-core-policy'$/mu);
  const catalog = row.match(/^ {8}catalog:\n((?: {10}[^\n]*\n?)+)/mu);
  assert.ok(catalog, '企业底座必须声明共享写目录');
  const entries = catalog[1].trim().split('\n').map((line) => {
    const match = /^- \{ action: '([^']+)', target: '([^']+)', category: '([^']+)' \}$/u.exec(line.trim());
    assert.ok(match, `目录条目必须只写 action / target / category：${line}`);
    const [, action, target, category] = match;
    return { action, target, category };
  });
  const byAction = (a, b) => a.action.localeCompare(b.action);
  assert.deepEqual(entries.toSorted(byAction), CATALOG.toSorted(byAction), '目录项须与八个写动作及实际分类、目标完全一致');
  assert.match(row, /^ {8}audit:\n {10}sink: memory\n {10}buffer: 1000\n {10}keepDays: 7$/mu);
});

test('P0: 全关时写动作直接通过，且一次受控调用只记一条初始记录', async () => {
  const host = mount();
  const args = { target: 'acme/demo!1', changeId: 'CHG-1', body: 'plain text', taskText: 'legacy metadata', reuseRefs: ['ref-1'] };
  assert.equal((await host.stage('gitee.issue.write', args)).reason, undefined);
  const records = host.policy.auditRecords();
  assert.equal(records.filter((record) => record.phase === 'begin').length, 1);
  assert.equal(records[0].action, 'gitee.issue.write');
  assert.deepEqual(records[0].params, { ...args, body: '[content]' });
  assert.equal(host.policy.decide({ action: 'gitee.issue.write', target: 'acme/demo!1' }).rule, 'registered-write');
});

test('P0: 只读动作不在目录里，出闸放行且不审计', async () => {
  const host = mount();
  const read = await host.stage('gitee.issue.read', { target: 'acme/demo!1' });
  assert.equal(read.reason, undefined);
  assert.deepEqual(host.policy.auditRecords(), []);
  assert.deepEqual([...host.policy.catalog.keys()], WRITES);
});

test('P0: 写动作缺少身份即拒绝，与内容无关', async () => {
  const host = mount({ iam: { getView: () => ({ state: 'signed-out', signedIn: false, principal: null }) } });
  const denied = await host.stage('gitee.issue.write', { target: 'acme/demo!1', changeId: 'CHG-1', body: 'clean text' });
  assert.match(String(denied.reason), /IAM 身份/u);
  assert.match(String(denied.reason), /设置 → 账号/u);
});

test('P3: 三个语义开关与流程闸都可以单独打开', () => {
  for (const key of ['denyHumanRecord', 'denyUnknownAction', 'protectPaths', 'enforceProcessRules']) {
    const host = mount({ rules: { [key]: true } });
    assert.equal(host.policy.mode(), 'personal', `${key} 打开后插件正常装配`);
    assert.equal(host.policy.auditDegraded(), false);
  }
});
