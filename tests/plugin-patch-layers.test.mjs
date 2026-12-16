/**
 * 配置层的跨包约束。企业底座拥有唯一策略行及六条受控写目录；下游通过服务消费。
 * 这里检查制品源，真实生命周期由 forge-enterprise-host.test.mjs 的隔离宿主另行验证。
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const packagesDir = join(root, 'packages');

/** 所有声明了补丁层的包（包目录下的 cordis.patch.yml 及 `cordis.patch.<layer>.yml` 叠加层）。 */
function bundles() {
  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const dir = join(packagesDir, entry.name);
      return readdirSync(dir, { withFileTypes: true })
        .filter((item) => item.isFile() && /^cordis\.patch(?:\.[A-Za-z0-9-]+)?\.yml$/u.test(item.name))
        .map((item) => join(dir, item.name));
    })
    .filter((path) => {
      try {
        readFileSync(path, 'utf8');
        return true;
      } catch {
        return false;
      }
    })
    .map((path) => ({ name: basename(dirname(path)), path, text: readFileSync(path, 'utf8') }));
}

/** 同一个包的多层补丁合并成一条文本（策略目录可以写在任意一层，判据看合并结果）。 */
function mergedLayers() {
  const byPackage = new Map();
  for (const layer of bundles()) {
    const existing = byPackage.get(layer.name);
    byPackage.set(layer.name, existing === undefined ? { ...layer } : { ...existing, text: `${existing.text}\n${layer.text}` });
  }
  return [...byPackage.values()];
}

/** 解析出 `[{ id, name, isolate, catalog }]`——只认本仓库补丁层用到的那几个键。 */
function rowsOf(text) {
  const parsed = [];
  let current = null;
  for (const line of text.split('\n')) {
    const row = /^ {4}- id: (\S+)\s*$/u.exec(line);
    if (row !== null) {
      current = { id: row[1], name: null, isolate: undefined, catalog: [] };
      parsed.push(current);
      continue;
    }
    if (current === null) continue;
    const name = /^ {6}name: '([^']+)'\s*$/u.exec(line);
    if (name !== null) {
      current.name = name[1];
      continue;
    }
    const catalogEntry = /^\s+- \{ action: '([^']+)'/u.exec(line);
    if (catalogEntry !== null) {
      current.catalog.push(catalogEntry[1]);
      continue;
    }
    const inline = /^ {6}isolate:\s*\{(.*)\}\s*$/u.exec(line);
    if (inline !== null) {
      current.isolate = {};
      for (const chunk of inline[1].split(',')) {
        const pair = /^\s*([A-Za-z][\w]*):\s*(.+?)\s*$/u.exec(chunk);
        if (pair !== null) current.isolate[pair[1]] = pair[2].replace(/^'|'$/gu, '');
      }
      continue;
    }
    // 分块写法：`isolate:` 换行后跟 `  policy: gitee`
    if (/^ {6}isolate:\s*$/u.test(line)) {
      current.isolate = {};
      continue;
    }
    const blockPair = /^ {8}([A-Za-z][\w]*): (.+?)\s*$/u.exec(line);
    if (blockPair !== null && current.isolate !== undefined) {
      current.isolate[blockPair[1]] = blockPair[2].replace(/^'|'$/gu, '');
    }
  }
  return parsed;
}

/**
 * 策略行 `catalog:` 数组的**原始行**（已去行尾空白）。
 * 「逐字相同」只能按源码行比：解析成对象再比会放过 `target`/`egress` 这类语义差异。
 */
function catalogLines(text) {
  const lines = text.split('\n');
  const from = lines.findIndex((line) => /^ {8}catalog:\s*$/u.test(line));
  if (from === -1) return [];
  const out = [];
  for (const line of lines.slice(from + 1)) {
    if (!/^\s+- \{ action: '/u.test(line)) break;
    out.push(line.replace(/\s+$/u, ''));
  }
  return out;
}

const POLICY_NAME = '@heluo/forge-core-policy';
const SHARED_POLICY_ID = 'heluo-policy';
/**
 * 并集目录只有六条受控写动作：只读动作不登记（TECH-CHANGE §3.1）。
 * 登记只决定动作是否可见；放行由内置分类决定（研发/评审写 allow、push confirm、review.record deny）。
 */
const UNION_ACTIONS = [
  'gitee.issue.write',
  'gitee.pr.write',
  'change.clarification.write',
  'gitee.review.publish',
  'gitee.git.push',
  'gitee.review.record',
  'expert.dispatch',
  'expert.followup',
];
/** 只读动作一律不登记：登记了会在挂载期被策略拒绝（read action is out of scope）。 */
const READ_ACTIONS = [
  'change.read',
  'change.list',
  'gitee.repository.read',
  'gitee.issue.read',
  'gitee.pr.read',
  'gitee.delivery.judge',
];
const layersByName = () => new Map(bundles().map((bundle) => [bundle.name, rowsOf(bundle.text)]));
const textsByName = () => new Map(bundles().map((bundle) => [bundle.name, bundle.text]));
const policyRowOf = (rows) => rows.find((row) => row.name === POLICY_NAME);
const pluginRowsOf = (rows) => rows.filter((row) => row.name !== POLICY_NAME);

function assertSinglePolicy(layers) {
  const owners = layers.filter(({ text }) => /^\s*name: '@heluo\/forge-core-policy'$/mu.test(text));
  assert.deepEqual(owners.map(({ name }) => name), ['forge-enterprise-bundle'], '只有企业底座可插入策略');
  const base = owners[0];
  const policy = policyRowOf(rowsOf(base.text));
  assert.equal(policy.id, SHARED_POLICY_ID);
  assert.equal(policy.isolate, undefined, '共享策略不得在隔离域中挂载');
  const entries = catalogLines(base.text);
  assert.deepEqual(entries.map((line) => /\{ action: '([^']+)'/u.exec(line)[1]), UNION_ACTIONS);
  for (const line of entries) assert.match(line, /^ {10}- \{ action: '[^']+', target: '[^']+', category: '(?:dev-write|review-write|remote-write|human-record)' \}$/u);
}

test('D-2: 同一层内行 id 唯一且至多一行策略（自己覆盖自己也是 config 被覆盖）', () => {
  const all = layersByName();
  assert.ok(all.size >= 2, `至少要有两个 bundle 才能验共存，实际 ${all.size}`);
  for (const [name, rows] of all) {
    const ids = rows.map((row) => row.id);
    assert.equal(new Set(ids).size, ids.length, `${name} 行 id 重复：${ids.join(', ')}`);
    const policyRows = rows.filter((row) => row.name === POLICY_NAME);
    assert.ok(policyRows.length <= 1, `${name} 插了 ${policyRows.length} 行 ${POLICY_NAME}，同层重复 Provide 会互相覆盖`);
  }
});

test('D-2: DOP、Gitee 和工程套件统一消费底座策略', () => {
  assertSinglePolicy(mergedLayers());
  const all = textsByName();
  for (const name of ['forge-plugin-devops', 'forge-plugin-gitee', 'forge-engineering-bundle']) {
    const text = all.get(name);
    assert.match(text, /inject: \{ forgeEnterpriseBase: true,/u);
    assert.doesNotMatch(text, /heluo-policy|isolate/u);
  }
});

test('D-2: 不存在 heluo-policy-gitee 与 isolate 残留（单实例是设计，不是隔离域）', () => {
  const all = layersByName();
  const texts = textsByName();
  for (const name of ['forge-plugin-devops', 'forge-plugin-gitee']) {
    const rows = all.get(name);
    assert.ok(rows !== undefined, `缺 ${name} 补丁层`);
    for (const row of rows) {
      assert.ok(
        !row.id.startsWith('heluo-policy-gitee'),
        `${name} 仍有派生策略 id ${row.id}：r10 只允许 ${SHARED_POLICY_ID}`,
      );
      assert.equal(row.isolate, undefined, `${name} 的 ${row.id} 仍写 isolate：两个 bundle 必须落在同一个服务域`);
    }
    assert.ok(!/isolate/u.test(texts.get(name)), `${name} 补丁层文本仍出现 isolate（含注释口径）`);
  }
});

test('D-2 门禁有牙：恢复重复策略或隔离域会导致失败', () => {
  const layers = mergedLayers();
  const duplicate = "    - id: heluo-policy\n      name: '@heluo/forge-core-policy'\n";
  assert.throws(() => assertSinglePolicy([...layers, { name: 'forge-shadow', text: duplicate }]), /只有企业底座/u);
  const isolate = (text) => text.replace("      name: '@heluo/forge-core-policy'", "      name: '@heluo/forge-core-policy'\n      isolate: { policy: other }");
  assert.throws(() => assertSinglePolicy(layers.map(layer => ({ ...layer, text: isolate(layer.text) }))), /隔离域/u);
});

test('D-2: 未来若新增写了 isolate 的层，策略行与插件行必须同 label（历史回归项）', () => {
  for (const [name, rows] of layersByName()) {
    const policyRow = policyRowOf(rows);
    if (policyRow === undefined) continue; // 不提供策略的 bundle（如聚合层）不在本条范围内
    for (const pluginRow of pluginRowsOf(rows)) {
      const policyLabel = policyRow.isolate?.policy;
      const pluginLabel = pluginRow.isolate?.policy;
      if (policyLabel === undefined && pluginLabel === undefined) continue; // root 域共用，合法
      assert.equal(
        pluginLabel,
        policyLabel,
        `${name}: 策略行 label=${String(policyLabel)} 与插件行 ${pluginRow.id} label=${String(pluginLabel)} 不一致，`
        + '插件会去另一个服务域找 policy（表现为装上但没有工具）',
      );
    }
    if (policyRow.isolate?.policy !== undefined) {
      assert.equal(Object.keys(policyRow.isolate).length, 1, `${name} 只应隔离 policy 一个服务名`);
    }
  }
});

/**
 * D-1：gitee 回滚文档引用的插件行 id 必须是补丁层里真实存在的那个（`heluo-gitee`）。
 *
 * 包名与补丁层行 id 不是同一个东西：本包的行 id 是 `heluo-gitee`（见
 * `packages/forge-plugin-gitee/cordis.patch.yml`），照包名写成 `forge-gitee` 时人工回滚会删一条
 * 不存在的行、复核恒「通过」，真正的条目残留 → 冷启动 `entry not found`。
 */
function giteeRollbackIdProblems(text) {
  const problems = [];
  if (/id:\s*forge-gitee\b/u.test(text)) {
    problems.push('把插件行写成 `id: forge-gitee`：补丁层没有这个 id（真实 id 是 heluo-gitee）');
  }
  if (/`?forge-gitee`?\s*条目/u.test(text)) {
    problems.push('按「forge-gitee 条目」回滚：补丁层没有这个条目，删除与复核都会落空');
  }
  return problems;
}

test('D-1: gitee 回滚文档引用真实插件行 id（heluo-gitee），不得写成包名 forge-gitee', () => {
  const docs = [
    join(packagesDir, 'forge-plugin-gitee', 'README.md'),
    join(root, 'docs', 'design', 'plugins', 'forge-gitee.md'),
  ];
  for (const path of docs) {
    const text = readFileSync(path, 'utf8');
    assert.deepEqual(giteeRollbackIdProblems(text), [], `${path} 的回滚段引用了不存在的插件行 id`);
    assert.match(text, /id: heluo-gitee/u, `${path} 的回滚段必须给出真实 id heluo-gitee`);
  }
  // 门禁有牙：把真实文档改回缺陷写法，判据必须命中（断言不是恒真）。
  const readme = readFileSync(docs[0], 'utf8');
  const broken = readme.replace('id: heluo-gitee', 'id: forge-gitee');
  assert.notEqual(broken, readme, '自证前提：样例改写必须真的命中一处 id');
  assert.ok(giteeRollbackIdProblems(broken).length > 0, '写回 `id: forge-gitee` 后判据必须能识别');
});

test('D-5: 只由企业层提供八条受控写目录且不得清空', () => {
  const layers = mergedLayers();
  assertSinglePolicy(layers);

  // 门禁有牙：把企业层的 catalog 段删掉（等价于修复前的「只插行、不带 config」），判据必须失败。
  const enterprise = layers.find((bundle) => bundle.name === 'forge-enterprise-bundle');
  assert.ok(enterprise !== undefined, '缺少 forge-enterprise 补丁层');
  const strippedText = enterprise.text.replace(/^ {8}catalog:\n(?: {10}- .*\n)+/mu, '');
  assert.notEqual(strippedText, enterprise.text, '自证前提：样例改写必须真的删掉 catalog 段');
  assert.deepEqual(catalogLines(strippedText), [], '自证前提：删掉 catalog 段后解析结果为空');
  assert.throws(
    () => assertSinglePolicy([...layers.filter((bundle) => bundle.name !== 'forge-enterprise-bundle'), { name: 'forge-enterprise-bundle', text: strippedText }]),
    { code: 'ERR_ASSERTION' },
    '缺少底座目录必须让门禁失败',
  );
});

test('D-2: 补丁层文档不得再写「同 id 会重复挂载 / 不要叠加」（安装者会因此回避正常同装）', () => {
  const docs = [
    join(packagesDir, 'forge-plugin-devops', 'README.md'),
    join(root, 'docs', 'design', 'plugins', 'forge-devops.md'),
    join(packagesDir, 'forge-enterprise-bundle', 'README.md'),
    join(root, 'docs', 'design', 'plugins', 'forge-enterprise.md'),
  ];
  const forbidden = /不要再叠加|会被重复挂载|重复挂载同一个 id/u;
  for (const path of docs) {
    const text = readFileSync(path, 'utf8');
    assert.doesNotMatch(text, forbidden, `${path} 仍把同 id 策略行描述成重复挂载：loader 是按 id 折叠成一个条目`);
  }
  // 门禁有牙：缺陷原文必须能被同一判据识别（断言不是恒真）。
  assert.match('若同一 profile 已 apply 企业层，不要再叠加本层，否则同一个 id 会被重复挂载。', forbidden);
});

/**
 * P0 反向断言（TECH-CHANGE §3.1/§3.4）：补丁层不得再写权限覆盖、规则开关或旧登记字段。
 * 这些事实在旧实现里存在过——`permission`/`sandbox` 覆盖宿主权限表，`rules` 打开策略规则，
 * 目录条目带 `enabled`/`revision`。P0 把三层口径都收回：补丁层只给目录与审计配置。
 */
test('P0: 补丁层不写 permission/sandbox、不写 rules、目录不带 enabled/revision', () => {
  const layers = mergedLayers().filter((bundle) => rowsOf(bundle.text).some((row) => row.name === POLICY_NAME));
  assert.deepEqual(layers.map(layer => layer.name), ['forge-enterprise-bundle']);
  for (const layer of layers) {
    assert.doesNotMatch(layer.text, /^\s+(permission|sandbox):/mu, `${layer.name} 补丁层仍写宿主权限键`);
    assert.doesNotMatch(layer.text, /^\s+rules:/mu, `${layer.name} 补丁层仍写 rules：P0 八开关全关，规则只能由策略默认值给出`);
    const catalog = catalogLines(layer.text);
    assert.equal(catalog.length, UNION_ACTIONS.length, `${layer.name} 目录条目数必须是 ${UNION_ACTIONS.length}`);
    for (const line of catalog) {
      assert.doesNotMatch(line, /\b(enabled|revision):/u, `${layer.name} 目录条目仍带旧登记字段：${line}`);
      const action = /\{ action: '([^']+)'/u.exec(line)[1];
      assert.equal(READ_ACTIONS.includes(action), false, `${layer.name} 仍登记只读动作 ${action}`);
      assert.equal(UNION_ACTIONS.includes(action), true, `${layer.name} 登记了未预期的动作 ${action}`);
    }
    assert.match(layer.text, /sink: memory\n/u, `${layer.name} 策略行必须显式给审计 sink`);
    assert.match(layer.text, /buffer: 1000\n/u, `${layer.name} 策略行必须声明环形缓冲容量`);
    assert.match(layer.text, /keepDays: 7\n/u, `${layer.name} 策略行必须声明文件轮转保留天数`);
    assert.doesNotMatch(layer.text, /allowNonDurable/u, `${layer.name} 仍写 allowNonDurable：内存 sink 已是 P0 默认`);
  }
  // 门禁有牙：把旧字段写回一层文本，判据必须命中（断言不是恒真）。
  const sample = layers[0].text
    .replace("        catalog:\n", "        rules:\n          confirmPush: true\n        catalog:\n")
    .replace("          - { action: 'gitee.issue.write', target: 'issue', category: 'dev-write' }", "          - { action: 'gitee.issue.write', target: 'issue', category: 'dev-write', enabled: true }");
  assert.match(sample, /^\s+rules:/mu);
  assert.match(catalogLines(sample)[0], /enabled/u);
  assert.match("        permission:\n          default: allow", /^\s+(permission|sandbox):/mu);
});
