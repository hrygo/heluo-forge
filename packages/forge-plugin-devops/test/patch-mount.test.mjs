import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { apply as applyPolicy } from '@heluo/forge-core-policy';

import { apply as applyDevops, READ_ACTIONS, READ_REASONS, READER_KEY, SERVICE_KEY } from '../src/index.mjs';
import { ConfigStandard } from '../src/runtime-config.mjs';

/**
 * 使用实际分发数据装配底座策略及 DevOps 插件：确保唯一策略目录和审计可用、
 * DevOps 行有合法配置且在底座门内。原生 Loader 的门禁与生命周期由 Host 探针验证。
 */

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(here, '..', '..');
const BASE_PATCH = join(repoRoot, 'packages', 'forge-enterprise-bundle', 'cordis.patch.yml');

const ROW = /^( {4}| {8})- id: (\S+)\s*$/u;
const NAME = /^ {6}name: (.+?)\s*$/u;
const INJECT = /^ {6}inject:\s*(\{.*\})\s*$/u;
const CONFIG = /^ {6}config:\s*$/u;
const INLINE_CONFIG = /^ {6}config:\s*\{\s*\}\s*$/u;
const CATALOG = /^ {8}catalog:\s*$/u;
const AUDIT = /^ {8}audit:\s*$/u;
const CATALOG_ENTRY = /^ {10}- (\{.*\})\s*$/u;
const CONFIG_ENTRY = /^ {10}([A-Za-z][\w]*): (.+?)\s*$/u;

/** 标量：布尔 / 单引号字符串 / 原样字符串（补丁层只用到这三种）。 */
function scalar(raw) {
  const value = raw.trim();
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^'.*'$/u.test(value)) return value.slice(1, -1);
  return value;
}

/** 解析补丁层用到的 YAML 子集：`{ action: 'x', kind: 'read', target: 'y', enabled: true }`。 */
function flowMap(text) {
  const body = text.replace(/^\{/u, '').replace(/\}$/u, '');
  const parsed = {};
  for (const chunk of body.split(',')) {
    const match = /^\s*([A-Za-z][\w]*|'[^']+'):\s*(.+?)\s*$/u.exec(chunk);
    if (match !== null) parsed[scalar(match[1])] = scalar(match[2]);
  }
  return parsed;
}

/**
 * 逐行解析 insert 行（补丁层只用这一种写法）：返回 `{ id, name, config, catalog, audit }`，
 * 其中 `config` 是**该行写下来的**配置（`config:` 缺席时保持 `undefined`——宿主的
 * `resolveConfig` 正是把这种缺席原样交给 `ConfigStandard.validate`），
 * `catalog` 是动作条目数组、`audit` 是原样键值（未出现的键即未配置）。
 */
export function parsePatch(text) {
  const rows = [];
  let current = null;
  let section = null;
  let group;
  let indent = 4;
  let insideInsert = false;
  for (const raw of text.split('\n')) {
    if (raw.startsWith('- ')) {
      insideInsert = /^- insert:\s*$/u.test(raw);
      current = null;
      group = undefined;
      continue;
    }
    if (!insideInsert) continue;
    const row = ROW.exec(raw);
    if (row !== null) {
      indent = row[1].length;
      if (indent === 4) group = undefined;
      current = { id: row[2], name: null, group: false, parentId: group?.id, config: undefined, catalog: [], audit: {} };
      rows.push(current);
      section = null;
      continue;
    }
    if (current === null) continue;
    const line = raw.slice(indent - 4);
    const name = NAME.exec(line);
    if (name !== null) {
      current.name = scalar(name[1]);
      continue;
    }
    if (/^ {6}group: true\s*$/u.test(line)) {
      current.group = true;
      group = current;
      continue;
    }
    const inject = INJECT.exec(line);
    if (inject !== null) {
      current.inject = flowMap(inject[1]);
      continue;
    }
    if (INLINE_CONFIG.test(line)) {
      current.config = {};
      section = 'config';
      continue;
    }
    if (CONFIG.test(line)) {
      section = 'config';
      continue;
    }
    if (CATALOG.test(line)) {
      section = 'catalog';
      continue;
    }
    if (AUDIT.test(line)) {
      section = 'audit';
      continue;
    }
    const entry = CATALOG_ENTRY.exec(line);
    if (entry !== null && section === 'catalog') {
      current.catalog.push(flowMap(entry[1]));
      continue;
    }
    const pair = CONFIG_ENTRY.exec(line);
    if (pair !== null && section === 'audit') {
      current.audit[pair[1]] = scalar(pair[2]);
      continue;
    }
  }
  return rows;
}

/**
 * 唯一底座策略配置（P0 / TECH-CHANGE §3.1）：
 * 目录只登记六条受控写，条目只有 action/target/category；审计配置显式给出。
 * 旧事实（devops 要求两条读动作已登记且 enabled:true）已被本阶段取代。
 */
function assertPolicyConfigComplete(patch, label) {
  const policies = patch.filter(row => row.name === '@heluo/forge-core-policy');
  assert.deepEqual(policies.map(row => row.id), ['heluo-policy'], `${label}：应恰有一份共享策略`);
  const [policy] = policies;
  assert.equal(policy.catalog.length, 6, `${label}：策略行必须登记六条受控写`);
  const registered = new Map(policy.catalog.map((entry) => [entry.action, entry]));
  for (const action of READ_ACTIONS) {
    assert.equal(registered.has(action), false, `${label}：只读动作 ${action} 不得登记（读面按 out-of-scope 放行）`);
  }
  const WRITE_CATEGORIES = new Set(['dev-write', 'review-write', 'remote-write', 'human-record']);
  for (const entry of policy.catalog) {
    assert.equal(entry.enabled, undefined, `${label}：${entry.action} 不得再声明 enabled`);
    assert.equal(entry.kind, undefined, `${label}：${entry.action} 不得声明 kind，类别来自内置分类`);
    assert.ok(WRITE_CATEGORIES.has(entry.category), `${label}：${entry.action} 必须声明受控写类别`);
    assert.ok(
      typeof entry.target === 'string' && entry.target.trim().length > 0,
      `${label}：${entry.action} 必须声明 target`,
    );
  }
  // 审计与开关解耦：没有可用审计舱时受控写无法落记录，因此补丁层必须显式给配置。
  assert.ok(
    policy.audit !== undefined && Object.keys(policy.audit).length > 0,
    `${label}：策略行必须配置 config.audit；默认空对象会让受控写在审计前置处失败`,
  );
  assert.equal(policy.audit.sink, 'memory', `${label}：试点层使用内存 sink`);
  assert.equal(String(policy.audit.buffer), '1000', `${label}：环形缓冲容量必须显式写出`);
  assert.equal(String(policy.audit.keepDays), '7', `${label}：文件轮转保留天数必须显式写出`);
  assert.equal(policy.audit.allowNonDurable, undefined, `${label}：内存 sink 已是 P0 默认，不再写 allowNonDurable`);
  return policy;
}

/** 假宿主：策略与 devops 都要 get/provide/effect，devops 还要 tools.register。 */
function createHost() {
  const services = new Map();
  const tools = new Map();
  const effects = [];
  return {
    services,
    tools,
    effects,
    ctx: {
      get: (key) => services.get(key),
      provide: (key, value) => {
        services.set(key, value);
        return () => services.delete(key);
      },
      effect: (factory) => {
        effects.push(factory);
        return () => {};
      },
      tools: {
        guard: () => () => {},
        register: (definition) => {
          tools.set(definition.name, definition);
          return () => tools.delete(definition.name);
        },
      },
    },
  };
}

const goodReader = () => ({
  read: async ({ action, target }) => ({
    status: 'succeeded',
    action,
    target_ref: target,
    source_revision: 'dop:example-revision',
    facts: { title: '夹具变更' },
  }),
});

const DEVOPS_ENTRY = '@heluo/forge-plugin-devops';
const SUITE_DEVOPS_ENTRY = './node_modules/@heluo/forge-plugin-devops/src/index.mjs';
const isDevopsRow = ({ id, name }) => id === 'forge-devops' || [DEVOPS_ENTRY, SUITE_DEVOPS_ENTRY].includes(name);

function assertDevopsGate(patch, label, expectedEntry = DEVOPS_ENTRY) {
  const rows = patch.filter(isDevopsRow);
  assert.deepEqual(rows.map(row => [row.id, row.name]), [['forge-devops', expectedEntry]], label);
  assert.ok(!patch.some(row => row.id === 'heluo-policy' || row.name === '@heluo/forge-core-policy'), `${label} 不得复制底座策略`);
  const gate = patch.find(row => row.id === rows[0].parentId);
  assert.equal(gate?.id, 'heluo-devops-gate', label);
  assert.equal(gate.name, 'cordis:group', label);
  assert.equal(gate.group, true, label);
  assert.equal(gate.inject?.forgeEnterpriseBase, true, label);
  return rows[0];
}

const readBasePolicy = async () => assertPolicyConfigComplete(parsePatch(await readFile(BASE_PATCH, 'utf8')), BASE_PATCH);

test('DevOps 补丁层只有底座门与业务行，策略目录及审计由底座提供', async () => {
  const patch = parsePatch(await readFile(join(here, 'cordis.patch.yml'), 'utf8'));
  assert.deepEqual(patch.map(row => row.id), ['heluo-devops-gate', 'forge-devops']);
  assertDevopsGate(patch, '@heluo/forge-plugin-devops');
  await readBasePolicy();
});

/**
 * QA D-1（2026-10-29，P1）：补丁层那一行不写 `config:` 时，宿主把 `undefined` 交给
 * `ConfigStandard.validate`；校验器判"必须是字段对象"→ `ValidationError` → 整条 entry
 * `did not activate`，插件与它的全部工具一起消失（`--dump-config` 与存在性检查都看不出来）。
 *
 * 本用例是这条缺陷的**永久门禁**，把宿主那段 `resolveConfig` 的两步照原样走一遍：
 * 1. 补丁层写下来的 `config`（缺席时是 `undefined`，不是 `{}`）；
 * 2. 是否通过 `ConfigStandard['~standard'].validate`。
 * 两侧任一侧回退（删掉 `config: {}` 或让校验器重新拒绝 `undefined`）都会先红在这里。
 */
test('宿主不传 config（undefined）时按空配置通过校验：补丁层与校验器都有兜底（D-1）', async () => {
  const text = await readFile(join(here, 'cordis.patch.yml'), 'utf8');
  const patch = parsePatch(text);
  const row = patch.find((item) => item.name === '@heluo/forge-plugin-devops');
  assert.ok(row, '补丁层必须插入 @heluo/forge-plugin-devops');
  assert.deepEqual(row.config, {}, 'devops 那一行必须显式写 config: {}（缺省的 config: 解析成 null 同样会激活失败）');

  // 宿主语义：补丁层没写 config 传 undefined；写了空表传 {}。两者都必须校验通过。
  for (const declared of [undefined, null, row.config]) {
    const result = ConfigStandard['~standard'].validate(declared);
    assert.equal(
      'issues' in result,
      false,
      `校验器把 ${String(declared)} 判成非法：装配期会抛 ValidationError，entry 直接不激活`,
    );
    assert.deepEqual(result.value, {}, '缺省配置等价空配置');
  }
});

test('按补丁层配置真实装配策略 + devops：挂载不抛、4 工具、两条读动作各经门禁放行', async () => {
  const text = await readFile(join(here, 'cordis.patch.yml'), 'utf8');
  const patch = parsePatch(text);
  const policyRow = await readBasePolicy();
  const devopsRow = assertDevopsGate(patch, '@heluo/forge-plugin-devops');

  const host = createHost();
  // 1) 用补丁层里的 config 挂真实的策略服务（不造假目录）。YAML 子集解析把数字读成字符串，
  //    这里按宿主 config 的数值类型还原（buffer/keepDays 必须是正整数）。
  applyPolicy(host.ctx, {
    catalog: policyRow.catalog,
    audit: { ...policyRow.audit, buffer: Number(policyRow.audit.buffer), keepDays: Number(policyRow.audit.keepDays) },
  });
  const policy = host.services.get('policy');
  assert.ok(policy, '策略必须提供 policy 服务');
  // 取代事实（TECH-CHANGE §3.1）：目录只有六条受控写；只读动作不登记，读面按 out-of-scope 放行。
  assert.equal(policy.catalog.size, 6, '策略目录只登记六条受控写');
  for (const action of READ_ACTIONS) {
    assert.equal(policy.catalog.has(action), false, `${action} 是只读动作，不得登记`);
  }

  // 2) 同一宿主上挂 devops：修复前这里会抛 POLICY_ACTION_UNREGISTERED。
  const reader = goodReader();
  host.services.set(READER_KEY, reader);
  applyDevops(host.ctx, devopsRow.config);
  const service = host.services.get(SERVICE_KEY);
  assert.ok(service, 'devops 必须提供自己的服务');

  assert.equal(service.status(), 'ready', '注入了只读适配器后状态必须是 ready');
  assert.equal(service.toolNames().length, 4, '工具面 4 个（只读 runner + 聚合读 + 受控写 + 落盘）：仓库/Issue/PR 归 gitee');

  // 3) 读动作不属于控制面：真实门禁直接透传，且不落受控执行记录。
  const recordsBefore = policy.auditRecords().length;
  const read = await service.read({ action: 'change.read', target: 'CHG-2026-0042' });
  assert.equal(read.status, 'succeeded', '读结果必须原样归一化返回');
  await assert.rejects(service.read({ action: 'change.list', target: '@me' }), { code: 'IAM_SESSION_REQUIRED' });
  host.services.set('iam', {
    getSession: () => ({ status: 'ready', signedIn: true, principal: { issuer: 'https://iam.example.invalid', subject: 'employee-1' } }),
    getView: () => ({ state: 'ready', signedIn: true, sessionBinding: 'login-1' }),
  });
  const listed = await service.read({ action: 'change.list', target: '@me', status: 'open' });
  assert.equal(listed.status, 'succeeded', '有当前员工会话时，change.list 不需要登记读策略');
  host.services.delete('iam');
  assert.equal(policy.auditRecords().length, recordsBefore, '只读动作不登记、不审计');

  // 4) 目录是跨包并集：六条写动作随包登记，但 devops 的读面仍只收只读动作。
  const writeEntries = [...policy.catalog.values()].filter((entry) => entry.category !== 'read');
  assert.equal(writeEntries.length, 6, '六条写动作由底座统一登记，不由业务层复制');
  await assert.rejects(service.read({ action: 'change.clarification.write', target: 'CHG-2026-0042' }), {
    code: READ_REASONS.UNKNOWN_ACTION,
  });

  // 5) 登记不等于放行：写动作仍要过身份、内容、流程与范围确认，无身份时必须可见拒绝。
  await assert.rejects(
    service.changeUpdate({ target: 'CHG-2026-0042', summary: '优化启动性能' }),
    (error) => error?.code === READ_REASONS.POLICY_DENIED,
    '写动作登记后仍须身份与范围确认：无身份时必须可见拒绝（不是静默跳过）',
  );
});

test('全仓扫描：所有 DevOps 行在底座门内，且 config 可校验', async () => {
  const packagesDir = join(repoRoot, 'packages');
  const entries = await readdir(packagesDir, { withFileTypes: true });
  const mounting = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    let text;
    try {
      text = await readFile(join(packagesDir, entry.name, 'cordis.patch.yml'), 'utf8');
    } catch {
      continue; // 该包没有补丁层
    }
    const patch = parsePatch(text);
    if (patch.some(isDevopsRow)) mounting.push({ dir: entry.name, patch });
  }
  assert.deepEqual(mounting.map(({ dir }) => dir).sort(), ['forge-engineering-bundle', 'forge-plugin-devops']);
  for (const { dir, patch } of mounting) {
    const row = assertDevopsGate(patch, `packages/${dir}/cordis.patch.yml`, dir === 'forge-engineering-bundle' ? SUITE_DEVOPS_ENTRY : DEVOPS_ENTRY);
    // D-1：任何装配入口都不能依赖宿主替它补齐 config。
    assert.deepEqual(row.config, {}, `${dir} 的 DevOps 子行必须显式声明空配置`);
    const result = ConfigStandard['~standard'].validate(row.config);
    assert.equal('issues' in result, false, `${dir} 的 DevOps 子行不能通过配置校验`);
  }
});
