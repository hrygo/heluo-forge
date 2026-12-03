import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { apply as applyPolicy } from '@heluo/forge-policy';

import { apply as applyDevops, READ_ACTIONS, READ_REASONS, READER_KEY, SERVICE_KEY } from '../src/index.mjs';
import { ConfigStandard } from '../src/runtime-config.mjs';

/**
 * QA N-1（2026-10-28 第 2 轮，P1）：补丁层只插策略行的 `id`/`name`，没给 `catalog`。
 *
 * `@heluo/forge-policy` 的 `catalog` 缺省是 `[]`（编译出空目录），而 devops 把"四个只读动作
 * 已登记且 `enabled`"当作挂载前置（硬依赖、fail closed）。空目录 → `apply()` 抛
 * `POLICY_ACTION_UNREGISTERED`，宿主 `dump-config` 超时，AC-8 不成立。
 *
 * 本文件是这条缺陷的**永久门禁**：直接解析分发出去的 `cordis.patch.yml`，把其中的策略配置
 * 交给真实的 `@heluo/forge-policy` 装配，再在同一个假宿主上挂 devops。它同时覆盖两类
 * 容易只修一半的形态——只补目录不补审计（挂载通过但每个动作都被 `POLICY_AUDIT_*` 拒绝），
 * 以及只在 devops 补丁层修、其他挂 devops 的补丁层继续缺目录（第 3、4 条用例做全仓扫描）。
 */

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(here, '..', '..');

const ROW = /^(?: {4}| {8})- id: (\S+)\s*$/u;
const NAME = /^(?: {6}| {10})name: '([^']+)'\s*$/u;
const CONFIG = /^(?: {6}| {10})config:\s*$/u;
const INLINE_CONFIG = /^(?: {6}| {10})config:\s*\{\s*\}\s*$/u;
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
    const match = /^\s*([A-Za-z][\w]*):\s*(.+?)\s*$/u.exec(chunk);
    if (match !== null) parsed[match[1]] = scalar(match[2]);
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
  for (const line of text.split('\n')) {
    const row = ROW.exec(line);
    if (row !== null) {
      current = { id: row[1], name: null, config: undefined, catalog: [], audit: {} };
      rows.push(current);
      section = null;
      continue;
    }
    if (current === null) continue;
    const name = NAME.exec(line);
    if (name !== null) {
      current.name = name[1];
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
 * 挂 devops 的补丁层必须自带的策略配置（P0 / TECH-CHANGE §3.1）：
 * 目录只登记六条受控写，条目只有 action/target/category；审计配置显式给出。
 * 旧事实（devops 要求两条读动作已登记且 enabled:true）已被本阶段取代。
 */
function assertPolicyConfigComplete(patch, label) {
  const policy = patch.find((row) => /^@heluo\/forge-(?:policy|enterprise\/policy)$/u.test(row.name));
  assert.ok(policy, `${label}：必须插入共享策略（devops 的策略门禁是硬依赖）`);
  assert.ok(policy.catalog.length > 0, `${label}：策略行必须带 config.catalog；空目录无法同装共用`);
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

test('补丁层给 devops 挂载所需的最小策略目录，并显式配置审计', async () => {
  const text = await readFile(join(here, 'cordis.patch.yml'), 'utf8');
  const patch = parsePatch(text);
  assert.deepEqual(
    patch.map((row) => row.id),
    ['heluo-policy', 'forge-devops'],
    '补丁层只插这两行且策略先行',
  );
  assertPolicyConfigComplete(patch, 'packages/forge-devops/cordis.patch.yml');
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
  const row = patch.find((item) => item.name === '@heluo/forge-devops');
  assert.ok(row, '补丁层必须插入 @heluo/forge-devops');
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
  const policyRow = assertPolicyConfigComplete(patch, 'packages/forge-devops/cordis.patch.yml');
  const devopsRow = patch.find((row) => row.name === '@heluo/forge-devops');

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
  host.services.set('iam', { getSession: () => ({
    status: 'ready', signedIn: true, principal: { issuer: 'https://iam.corp.example/oidc', subject: 'employee-1' },
  }), getView: () => ({ state: 'ready', signedIn: true, sessionBinding: 'session-1' }) });
  const listed = await service.read({ action: 'change.list', target: '@me', status: 'open' });
  assert.equal(listed.status, 'succeeded', 'change.list 同样按 out-of-scope 放行');
  assert.equal(policy.auditRecords().length, recordsBefore, '只读动作不登记、不审计');

  // 4) 目录是跨包并集：六条写动作随包登记，但 devops 的读面仍只收只读动作。
  const writeEntries = [...policy.catalog.values()].filter((entry) => entry.category !== 'read');
  assert.equal(writeEntries.length, 6, '六条写动作与 Gitee 独立包及企业底座的目录一致');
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

test('全仓扫描：任何插入 forge-devops 的补丁层都必须有可用策略目录与可校验的 config', async () => {
  const packagesDir = join(repoRoot, 'packages');
  const base = parsePatch(await readFile(join(packagesDir, 'forge-enterprise', 'cordis.patch.yml'), 'utf8'));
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
    if (patch.some((row) => row.name === '@heluo/forge-devops')) mounting.push({ dir: entry.name, patch });
  }
  assert.deepEqual(mounting.map(({ dir }) => dir).sort(), ['forge-devops', 'forge-engineering']);
  for (const { dir, patch } of mounting) {
    assertPolicyConfigComplete(dir === 'forge-engineering' ? base : patch, `packages/${dir}/cordis.patch.yml`);
    // D-1 的全仓面：别的补丁层若把 devops 写进来，同样不能依赖宿主替它补一个 config。
    for (const row of patch.filter((item) => item.name === '@heluo/forge-devops')) {
      const result = ConfigStandard['~standard'].validate(row.config);
      assert.equal(
        'issues' in result,
        false,
        `${dir} 的 devops 行 config 过不了校验（缺 config: {} 或校验器回退）：entry 会不激活`,
      );
    }
  }
});
