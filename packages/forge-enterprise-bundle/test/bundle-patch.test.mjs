import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { OFFICIAL_ROWS, RUNTIME_ROWS } from '../src/reflow.mjs';

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = join(here, '..', '..');
const read = (file) => readFile(join(here, file), 'utf8');

const BASE_PATCH = 'cordis.patch.yml';

/**
 * 逐行解析补丁的顶层行：`- id: X` 到下一个顶层条目之间的正文（去注释、去空行、去缩进）。
 * `insert:` 段不在此列。
 */
function topRows(text) {
  const rows = new Map();
  let current;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.replace(/#.*$/u, '').trimEnd();
    if (line.trim() === '') continue;
    // An indented line belongs to the top-level entry above it; only column zero starts an entry.
    if (!/^- /u.test(line)) {
      if (current !== undefined) rows.get(current).push(line.trim());
      continue;
    }
    const row = /^- id: (.+)$/u.exec(line);
    if (row !== null) {
      current = row[1].trim();
      rows.set(current, []);
      continue;
    }
    current = undefined;
  }
  return rows;
}

const isDisabledRow = (body) => body.length === 1 && body[0] === 'disabled: true';

/**
 * 内置运行时的两行，逐行写明桌面壳与上游工具所依赖的形态（CORP-DSH-DESIGN-025）。
 * 改动其中任何一处都必须同时改这里：两行是通用底座里唯一"启用"官方能力的补丁。
 */
const RUNTIME_ROW_TEXT = Object.freeze({
  'workspace-dependencies': [
    "name: '@deepseek-ai/dsh-tool-workspace-dependencies'",
    'disabled: !!js "!process.env.DSH_PRIMARY_RUNTIME"',
    'config:',
    'source: !!js process.env.DSH_PRIMARY_RUNTIME',
    "root: !!js \"process.platform === 'win32' ? undefined : dshHomePath('dsh-runtimes', 'dsh-primary-runtime')\"",
  ],
  'skill-office': [
    "name: '@deepseek-ai/dsh-skill-office'",
    'config:',
    'pythonEnvironment: !!js "process.env.DSH_PRIMARY_RUNTIME ? \'workspace-dependencies\' : \'user\'"',
  ],
});

/** 内置运行时行为什么不是上面写明的形态；空列表表示两行逐行一致。保持纯函数，以便对变体复用。 */
function runtimeRowProblems(rows) {
  const problems = [];
  for (const [id, expected] of Object.entries(RUNTIME_ROW_TEXT)) {
    const body = rows.get(id) ?? [];
    if (body.length !== expected.length) problems.push(`${id}: carries ${body.length} lines, not ${expected.length}`);
    expected.forEach((line, index) => {
      if (body[index] !== line) problems.push(`${id}: line ${index + 1} is ${JSON.stringify(body[index])}, not ${JSON.stringify(line)}`);
    });
  }
  return problems;
}

/** 取某行一个键的 `!!js` 表达式原文。 */
const expressionOf = (rows, id, key) => rows.get(id).find((line) => line.startsWith(`${key}: !!js `)).slice(key.length + 6).trim().replace(/^"|"$/gu, '');

/**
 * 带 name 守卫的停用行校验：逐行核对 `name` 守卫与 `disabled: true`。
 * 保持纯函数，以便对变体复用。
 */
function guardedDisabledRowProblems(rows, id, expectedLines) {
  const body = rows.get(id) ?? [];
  if (body.length !== expectedLines.length) return [`${id}: carries ${body.length} lines, not ${expectedLines.length}`];
  return expectedLines.flatMap((line, index) =>
    body[index] === line ? [] : [`${id}: line ${index + 1} is ${JSON.stringify(body[index])}, not ${JSON.stringify(line)}`],
  );
}

/**
 * 上游官方品牌占位那一行（`ui-brand-official`：DeepSeek Harness 的侧栏鲸鱼标、字标与首页鲸鱼框层），
 * 逐行写明停用形态。应用内品牌由 `@heluo/forge-core-brand` 经正式插槽占位（CORP-DSH-DESIGN-006 §5）。
 */
const BRAND_ROW_TEXT = Object.freeze(["name: '@deepseek-ai/dsh-client-ui-brand-official'", 'disabled: true']);

/**
 * 上游官方账户通知那一行（`ui-account-notifications`）：强依赖已被停用的官方账户与账户设置 UI，
 * 必须以 name 守卫一并停用，避免客户端卡在 waiting for activation。
 */
const ACCOUNT_NOTIFICATIONS_ROW_TEXT = Object.freeze([
  "name: '@deepseek-ai/dsh-client-ui-account-notifications'",
  'disabled: true',
]);

/** 在 Loader 求值该行时可能看到的 process 面只有平台、架构与同步内置模块入口。 */
function evaluateCuaGate(expression, platform, arch, release) {
  const fakeProcess = {
    platform,
    arch,
    getBuiltinModule(id) {
      assert.equal(id, 'node:os');
      return { release: () => release };
    },
  };
  return new Function('process', `return Boolean(${expression});`)(fakeProcess);
}

/** 上游 app-cast 预览那一行：Forge 没有官方 Desktop 的共享纹理链路，必须带 name 守卫停用。 */
const APP_CAST_ROW_TEXT = Object.freeze(["name: '@deepseek-ai/dsh-app-cast'", 'disabled: true']);

/** 官方品牌占位行为什么不是停用形态；空列表表示逐行一致。保持纯函数，以便对变体复用。 */
const brandRowProblems = (rows) => guardedDisabledRowProblems(rows, 'ui-brand-official', BRAND_ROW_TEXT);

/** 官方账户通知行为什么不是停用形态；空列表表示逐行一致。 */
const accountNotificationsRowProblems = (rows) =>
  guardedDisabledRowProblems(rows, 'ui-account-notifications', ACCOUNT_NOTIFICATIONS_ROW_TEXT);

/** app-cast 预览行为什么不是停用形态；空列表表示逐行一致。 */
const appCastRowProblems = (rows) => guardedDisabledRowProblems(rows, 'app-cast', APP_CAST_ROW_TEXT);

/**
 * 上游插件管理器那一行（`plugin-manager`）：企业私有 npm 是唯一制品源，终端不开放公网备用源。
 * 上游默认在前一个注册表不可达或没有该包时接着问 npmmirror，这里逐行写明「备选清空」的形态。
 * 上游 schema 的字段名与默认值在锁定的 DSH 0.3.0-rc.2 上核对：`fallbackRegistries`，默认 `['https://registry.npmmirror.com/']`。
 */
const PLUGIN_MANAGER_ROW_TEXT = Object.freeze([
  "name: '@deepseek-ai/dsh-plugin-manager'",
  'config:',
  'fallbackRegistries: []',
]);

/** 插件管理器行为什么不是「只问企业源」的形态；空列表表示逐行一致。 */
const pluginManagerRowProblems = (rows) => guardedDisabledRowProblems(rows, 'plugin-manager', PLUGIN_MANAGER_ROW_TEXT);

/** 按 Loader 挂载该行时的样子求值一个表达式：`process.env`、`process.platform` 与 `dshHomePath`。 */
function evaluate(expression, env, platform = process.platform) {
  const home = [];
  const value = new Function('process', 'dshHomePath', `return (${expression});`)({ env, platform }, (...parts) => {
    home.push(parts);
    return `/harness/${parts.join('/')}`;
  });
  return { value, home };
}

const PAYLOAD = { DSH_PRIMARY_RUNTIME: '/resources/primary-runtime' };
const INSTALLED_ROOT = { value: '/harness/dsh-runtimes/dsh-primary-runtime', home: [['dsh-runtimes', 'dsh-primary-runtime']] };
const IN_PLACE_ROOT = { value: undefined, home: [] };

/** `insert:` 段里的 `id` → `name` 映射（缩进四级）。 */
function insertedRows(text) {
  return [...text.matchAll(/^ {4}- id: (\S+)\n {6}name: '([^']+)'$/gmu)].map((m) => [m[1], m[2]]);
}

const AUXILIARY_SLOT_ROW_TEXT = Object.freeze([
  "name: '@deepseek-ai/dsh-auxiliary-model/slot'",
  'disabled: true',
]);

const AUXILIARY_MODEL_ROW_TEXT = Object.freeze([
  "name: '@deepseek-ai/dsh-auxiliary-model'",
  'config:',
  'candidates: []',
]);

const AUXILIARY_TASK_SLOT_IDS = Object.freeze([
  'auxiliary-model-auto-review',
  'auxiliary-model-session-title',
  'auxiliary-model-timeline-report',
  'auxiliary-model-translation',
]);

const auxiliaryModelRowProblems = (rows) => [
  ...guardedDisabledRowProblems(rows, 'auxiliary-model', AUXILIARY_MODEL_ROW_TEXT),
  ...AUXILIARY_TASK_SLOT_IDS.flatMap((id) => guardedDisabledRowProblems(rows, id, AUXILIARY_SLOT_ROW_TEXT)),
];

test('the base patch disables official access, generic model configuration and local credentials', async () => {
  const rows = topRows(await read(BASE_PATCH));
  const disabled = [...rows.entries()].filter(([, body]) => isDisabledRow(body)).map(([id]) => id);
  assert.deepEqual(
    disabled.sort(),
    ['credentials', 'deepseek-account', 'llm-deepseek', 'llm-deepseek-account', 'llm-pi-ai', 'ui-settings-account', 'ui-settings-models'],
    '官方账号、通用模型配置与本地凭据提供方都必须以 disabled: true 关闭',
  );
  // A disabled row carries nothing else: there is no config left to run it with.
  assert.deepEqual(
    [...rows.keys()].sort(),
    [
      'app-cast',
      'auxiliary-model',
      ...AUXILIARY_TASK_SLOT_IDS,
      'compaction-basic',
      'credentials',
      'deepseek-account',
      'llm-deepseek',
      'llm-deepseek-account',
      'llm-pi-ai',
      'plugin-manager',
      'skill-office',
      'ui-account-notifications',
      'ui-brand-official',
      'ui-cua',
      'ui-settings-account',
      'ui-settings-models',
      'workspace-dependencies',
    ].sort(),
    '顶层行只覆盖声明的官方停用项、辅助模型接管行、内置运行时、压缩/CUA 启动依赖与插件管理器注册表备选',
  );
});

test('官方辅助模型候选被清空且四条官方任务偏好行均带 name 守卫停用（D5 / U9）', async () => {
  const rows = topRows(await read(BASE_PATCH));
  assert.deepEqual(auxiliaryModelRowProblems(rows), []);
  assert.deepEqual(rows.get('ui-settings-models'), ['disabled: true'], '共享与任务辅助模型设置页随 ui-settings-models 一并保持停用');
  assert.equal(rows.get('auxiliary-model').some((line) => line.startsWith('disabled:')), false, '共享 auxiliary-model 服务保持激活供 IAM 注册固定偏好');

  const variants = [
    ['删除 auxiliary-model 候选清空：未接管任务会回退探测官方账号/API Key 候选', (variant) => variant.delete('auxiliary-model')],
    ['保留官方候选条目', (variant) => variant.set('auxiliary-model', [AUXILIARY_MODEL_ROW_TEXT[0], 'config:', "candidates: [{ provider: 'deepseek-account', model: 'deepseek-flash' }]"])],
    ['停用 auxiliary-model 服务本身：IAM 无法向宿主注册固定任务偏好', (variant) => variant.set('auxiliary-model', [AUXILIARY_MODEL_ROW_TEXT[0], 'disabled: true'])],
    ...AUXILIARY_TASK_SLOT_IDS.map((id) => [
      `漏停 ${id}：与 IAM 注册的固定任务偏好冲突并允许旧用户配置生效`,
      (variant) => variant.delete(id),
    ]),
  ];
  for (const [label, mutate] of variants) {
    const variant = new Map(rows);
    mutate(variant);
    assert.ok(auxiliaryModelRowProblems(variant).length > 0, label);
  }
});

test('the upstream account notifications UI is disabled behind a name guard', async () => {
  const rows = topRows(await read(BASE_PATCH));
  assert.deepEqual(accountNotificationsRowProblems(rows), []);
  // 该行强依赖已被停用的官方账户与账户设置 UI，不是独立旁路，不进回灌检测。
  assert.equal(OFFICIAL_ROWS.includes('ui-account-notifications'), false);
});

test('反向：官方账户通知行的任何一处改动都被识别（变异证明）', async () => {
  const rows = topRows(await read(BASE_PATCH));
  const id = 'ui-account-notifications';
  const replace = (from, to) => (variant) => variant.set(id, variant.get(id).map((line) => (line === from ? to : line)));
  const variants = [
    ['整行删除：客户端一直处于 waiting for activation', (variant) => variant.delete(id)],
    ['去掉 name 守卫：上游换了包也照命中', (variant) => variant.set(id, ['disabled: true'])],
    ['改为启用：客户端重新挂载未就绪插件', replace('disabled: true', 'disabled: false')],
    ['只写守卫不停用', (variant) => variant.set(id, [ACCOUNT_NOTIFICATIONS_ROW_TEXT[0]])],
    ['换成别的包', replace(ACCOUNT_NOTIFICATIONS_ROW_TEXT[0], "name: '@deepseek-ai/dsh-client-ui-other'")],
  ];
  for (const [label, mutate] of variants) {
    const variant = new Map(rows);
    mutate(variant);
    assert.ok(accountNotificationsRowProblems(variant).length > 0, label);
  }
});

test('the upstream app-cast preview row is disabled behind a name guard', async () => {
  const rows = topRows(await read(BASE_PATCH));
  assert.deepEqual(appCastRowProblems(rows), []);
  // app-cast 是预览的提供者，不是账号/模型/凭据旁路，不进回灌检测。
  assert.equal(OFFICIAL_ROWS.includes('app-cast'), false);
  assert.equal(rows.has('frame-forwarding'), false, '共享的帧转发行不随本项停用');
  assert.equal(rows.has('cua-animations'), false, '动画偏好不是预览链路，保持上游配置');
});

test('反向：app-cast 停用行的任何一处改动都被识别（变异证明）', async () => {
  const rows = topRows(await read(BASE_PATCH));
  const replace = (from, to) => (variant) => variant.set('app-cast', variant.get('app-cast').map((line) => (line === from ? to : line)));
  const variants = [
    ['整行删除：必然失败的预览入口重新出现', (variant) => variant.delete('app-cast')],
    ['去掉 name 守卫：上游换了包也照命中', (variant) => variant.set('app-cast', ['disabled: true'])],
    ['改为启用：预览入口重新进场', replace('disabled: true', 'disabled: false')],
    ['换成别的包', replace(APP_CAST_ROW_TEXT[0], "name: '@deepseek-ai/dsh-other'")],
  ];
  for (const [label, mutate] of variants) {
    const variant = new Map(rows);
    mutate(variant);
    assert.ok(appCastRowProblems(variant).length > 0, label);
  }
});

test('插件管理器不带公网备用源：企业源失败后只报失败，不接着问 npmmirror', async () => {
  const rows = topRows(await read(BASE_PATCH));
  assert.deepEqual(pluginManagerRowProblems(rows), []);
  // 不写 disabled：这一行启用与否仍由上游按有无 profileContext 决定，补丁只改它的注册表备选。
  assert.equal(rows.get('plugin-manager').some((line) => line.startsWith('disabled:')), false);
  // 注册表本身不在补丁里：它由安装器按网络区域写进 profile 的 .npmrc，补丁层不携带任何地址。
  assert.equal(rows.get('plugin-manager').some((line) => /^registry:/u.test(line)), false);
  // 备选清空不是回灌检测的对象：它不改变企业准入判定。
  assert.equal(OFFICIAL_ROWS.includes('plugin-manager'), false);
});

test('反向：插件管理器行的任何一处改动都被识别，并说出它造成的后果（变异证明）', async () => {
  const rows = topRows(await read(BASE_PATCH));
  const [nameLine, configLine, fallbackLine] = PLUGIN_MANAGER_ROW_TEXT;
  const variants = [
    ['整行删除：办公网里每次失败后多等一次公网超时', (variant) => variant.delete('plugin-manager')],
    ['只写守卫、不清备选：npmmirror 仍是上游默认的下一个去向', (variant) => variant.set('plugin-manager', [nameLine])],
    ['备选里留着一个公网源', (variant) => variant.set('plugin-manager', [nameLine, configLine, "fallbackRegistries: ['https://registry.npmmirror.com/']"])],
    ['去掉 name 守卫：上游换了包也照命中', (variant) => variant.set('plugin-manager', [configLine, fallbackLine])],
    ['换个包也照命中', (variant) => variant.set('plugin-manager', ["name: '@deepseek-ai/dsh-plugin-other'", configLine, fallbackLine])],
    ['顺带把这一行停用：原生插件管理整个消失', (variant) => variant.set('plugin-manager', [nameLine, 'disabled: true', configLine, fallbackLine])],
  ];
  for (const [label, mutate] of variants) {
    const variant = new Map(rows);
    mutate(variant);
    assert.ok(pluginManagerRowProblems(variant).length > 0, label);
  }
});

test('the upstream official brand occupants are disabled behind a name guard', async () => {
  const rows = topRows(await read(BASE_PATCH));
  assert.deepEqual(brandRowProblems(rows), []);
  // 这一行管的是应用内品牌，不是账号、模型或凭据旁路：它不进回灌检测，品牌停用与否不改变企业准入判定。
  assert.equal(OFFICIAL_ROWS.includes('ui-brand-official'), false);
});

test('反向：官方品牌占位行的任何一处改动都被识别，并说出它造成的后果（变异证明）', async () => {
  const rows = topRows(await read(BASE_PATCH));
  const replace = (from, to) => (variant) => variant.set('ui-brand-official', variant.get('ui-brand-official').map((line) => (line === from ? to : line)));
  const variants = [
    ['整行删除：上游鲸鱼标回到侧栏', (variant) => variant.delete('ui-brand-official')],
    ['去掉 name 守卫：上游换了包也照命中', (variant) => variant.set('ui-brand-official', ['disabled: true'])],
    ['改为启用：官方占位重新进场', replace('disabled: true', 'disabled: false')],
    ['只写守卫不停用', (variant) => variant.set('ui-brand-official', [BRAND_ROW_TEXT[0]])],
    ['换成别的包', replace(BRAND_ROW_TEXT[0], "name: '@deepseek-ai/dsh-client-ui-other'")],
  ];
  for (const [label, mutate] of variants) {
    const variant = new Map(rows);
    mutate(variant);
    assert.ok(brandRowProblems(variant).length > 0, label);
  }
  // 品牌行停用后，侧栏与首页品牌位只剩 forge-brand 一个占位者；forge-brand 的占位带更小的遮蔽优先级，
  // 即便这一行没停用也是遮蔽而不是冲突（遮蔽语义见 packages/forge-core-brand/test/client.test.mjs）。
  assert.ok(rows.has('heluo-brand') === false, 'forge-brand 以 insert 行挂载，不在这张顶层覆盖表里');
  assert.match(await read(BASE_PATCH), /^ {4}- id: heluo-brand\n {6}name: '@heluo\/forge-core-brand'$/mu);
});

test('官方 Computer Use 入口按 macOS 14+ 与 Windows 11 x64 的版本和架构准入，并等待底座默认钩子且不携带 config', async () => {
  const rows = topRows(await read(BASE_PATCH));
  const row = rows.get('ui-cua') ?? [];
  assert.equal(row[0], "name: '@deepseek-ai/dsh-cua'", '按 name 守卫，只命中官方 CUA 插件');
  assert.equal(row[2], "inject: ['forgeEnterpriseBase']", '等待底座发布服务，确保默认钩子先于 ui-cua 与原生 provider 解析');
  assert.equal(row.length, 3, '只带 name、disabled 与 inject，不携带 config 以免覆盖用户显式设置');
  assert.equal(row.some((line) => line.startsWith('config:')), false, 'ui-cua 行禁止写 config');
  const expression = expressionOf(rows, 'ui-cua', 'disabled');
  const gate = (platform, arch, release) => evaluateCuaGate(expression, platform, arch, release);
  const cases = [
    ['macOS 14 起点 Darwin 23.0.0', false, 'darwin', 'arm64', '23.0.0'],
    ['macOS 14 Intel', false, 'darwin', 'x64', '23.6.0'],
    ['macOS 13 Darwin 22.6.0', true, 'darwin', 'arm64', '22.6.0'],
    ['Windows 11 21H2 build 22000', false, 'win32', 'x64', '10.0.22000'],
    ['Windows 11 23H2', false, 'win32', 'x64', '10.0.22631'],
    ['Windows 10 22H2', true, 'win32', 'x64', '10.0.19045'],
    ['Windows 11 ARM64', true, 'win32', 'arm64', '10.0.22631'],
    ['银河麒麟 / Linux', true, 'linux', 'arm64', '6.6.0'],
  ];
  for (const [label, expected, platform, arch, release] of cases) {
    assert.equal(gate(platform, arch, release), expected, label);
  }
});

test('反向：CUA 准入去掉版本、架构或平台兜底时，会误开对应环境（变异证明）', async () => {
  const rows = topRows(await read(BASE_PATCH));
  const expression = expressionOf(rows, 'ui-cua', 'disabled');
  const enabled = (expr, platform, arch, release) => !evaluateCuaGate(expr, platform, arch, release);
  const mistakes = (expr) => ({
    'macOS 13': enabled(expr, 'darwin', 'arm64', '22.6.0'),
    'Windows 10': enabled(expr, 'win32', 'x64', '10.0.19045'),
    'Windows ARM64': enabled(expr, 'win32', 'arm64', '10.0.22631'),
    'Linux': enabled(expr, 'linux', 'arm64', '6.6.0'),
  });
  assert.deepEqual(mistakes(expression), { 'macOS 13': false, 'Windows 10': false, 'Windows ARM64': false, 'Linux': false });
  const variants = [
    ['去掉 macOS 14 的版本判断', expression.replace('major < 23', 'false')],
    ['去掉 Windows 11 的版本判断', expression.replace('build < 22000', 'false')],
    ['去掉 Windows x64 架构判断', expression.replace("process.arch !== 'x64' || ", '')],
    ['去掉非桌面平台的停用兜底', expression.replace(': true;', ': false;')],
  ];
  for (const [label, mutated] of variants) {
    assert.notEqual(mutated, expression, label);
    assert.ok(Object.values(mistakes(mutated)).some(Boolean), label);
  }
});

test('the local credentials row is disabled rather than removed or re-enabled', async () => {
  const text = await read(BASE_PATCH);
  assert.deepEqual(topRows(text).get('credentials'), ['disabled: true'], '官方 local 提供方必须命中，且除禁用外不带任何配置');
  assert.doesNotMatch(text, /^ {4}- id: credentials$/mu, '不得把官方 local 行复制进 insert 段');
});

test('内置运行时两行只在桌面壳交出载荷时生效，否则与上游默认行为一致', async () => {
  const rows = topRows(await read(BASE_PATCH));
  assert.deepEqual(runtimeRowProblems(rows), []);
  assert.deepEqual(Object.keys(RUNTIME_ROW_TEXT), [...RUNTIME_ROWS], 'the rows whose text is pinned here are exactly the two the detector module names');
  const tool = 'workspace-dependencies';
  const disabled = expressionOf(rows, tool, 'disabled');
  const source = expressionOf(rows, tool, 'source');
  const root = expressionOf(rows, tool, 'root');
  const python = expressionOf(rows, 'skill-office', 'pythonEnvironment');
  // Without the variable nothing changes for a terminal CLI or a machine without the payload.
  assert.equal(evaluate(disabled, {}).value, true, 'the tool row stays disabled');
  assert.equal(evaluate(python, {}).value, 'user', "the Office skills keep pointing the model at the user's Python");
  // With it the tool reads the payload where the shell put it. Where it goes from there is the platform's:
  // Windows uses it in place and copies nothing; macOS and Linux install it under the Harness home.
  assert.equal(evaluate(disabled, PAYLOAD).value, false);
  assert.equal(evaluate(source, PAYLOAD).value, PAYLOAD.DSH_PRIMARY_RUNTIME);
  assert.deepEqual(evaluate(root, PAYLOAD, 'win32'), IN_PLACE_ROOT, 'Windows: no root, the payload is used where it lies');
  for (const platform of ['darwin', 'linux']) {
    assert.deepEqual(evaluate(root, PAYLOAD, platform), INSTALLED_ROOT, `${platform}: the payload is installed under the Harness home`);
  }
  assert.equal(evaluate(python, PAYLOAD, 'win32').value, 'workspace-dependencies');
  assert.equal(evaluate(python, PAYLOAD).value, 'workspace-dependencies');
  // Both rows name the upstream package they override, so a replaced package is skipped, not patched.
  assert.equal(rows.get(tool)[0], RUNTIME_ROW_TEXT[tool][0]);
  assert.equal(rows.get('skill-office')[0], RUNTIME_ROW_TEXT['skill-office'][0]);
  // The Office skills are never switched off by this patch, whichever way the variable is set.
  assert.equal(rows.get('skill-office').some((line) => line.startsWith('disabled:')), false);
});

test('反向：内置运行时两行的任何一处改动都被识别，并说出它造成的后果（变异证明）', async () => {
  const rows = topRows(await read(BASE_PATCH));
  const replace = (id, from, to) => (variant) => variant.set(id, variant.get(id).map((line) => (line === from ? to : line)));
  const disabledLine = RUNTIME_ROW_TEXT['workspace-dependencies'][1];
  const rootLine = RUNTIME_ROW_TEXT['workspace-dependencies'][4];
  const pythonLine = RUNTIME_ROW_TEXT['skill-office'][2];
  const variants = [
    ['工具行失去停用条件', (variant) => variant.set('workspace-dependencies', variant.get('workspace-dependencies').filter((line) => !line.startsWith('disabled:')))],
    ['工具行无条件启用', replace('workspace-dependencies', disabledLine, 'disabled: false')],
    ['工具行换个包也照命中', replace('workspace-dependencies', RUNTIME_ROW_TEXT['workspace-dependencies'][0], "name: '@deepseek-ai/dsh-tool-other'")],
    ['载荷装到 Harness home 之外', replace('workspace-dependencies', rootLine, "root: !!js '/tmp/elsewhere'")],
    ['Windows 也把载荷复制到 Harness home', replace('workspace-dependencies', rootLine, "root: !!js dshHomePath('dsh-runtimes', 'dsh-primary-runtime')")],
    ['各平台都原地使用载荷', replace('workspace-dependencies', rootLine, 'root: !!js undefined')],
    ['Office 技能无条件用内置依赖', replace('skill-office', pythonLine, "pythonEnvironment: 'workspace-dependencies'")],
    ['Office 技能被整体停用', (variant) => variant.set('skill-office', ['disabled: true'])],
    ['去掉 name 守卫', (variant) => variant.set('skill-office', variant.get('skill-office').slice(1))],
  ];
  for (const [label, mutate] of variants) {
    const variant = new Map(rows);
    mutate(variant);
    assert.ok(runtimeRowProblems(variant).length > 0, label);
  }
  // The edits that matter most are spelled out by what they would do.
  const alwaysOn = new Map(rows);
  replace('workspace-dependencies', disabledLine, 'disabled: !!js "false"')(alwaysOn);
  assert.equal(evaluate(expressionOf(alwaysOn, 'workspace-dependencies', 'disabled'), {}).value, false, 'a tool with no payload behind it would be offered to the model');
  const alwaysBundled = new Map(rows);
  replace('skill-office', pythonLine, "pythonEnvironment: 'workspace-dependencies'")(alwaysBundled);
  assert.equal(alwaysBundled.get('skill-office').at(-1), "pythonEnvironment: 'workspace-dependencies'", 'the Office skills would send the model to a tool that is not there');
  const copiedOnWindows = new Map(rows);
  replace('workspace-dependencies', rootLine, "root: !!js dshHomePath('dsh-runtimes', 'dsh-primary-runtime')")(copiedOnWindows);
  assert.deepEqual(evaluate(expressionOf(copiedOnWindows, 'workspace-dependencies', 'root'), PAYLOAD, 'win32'), INSTALLED_ROOT, 'every first call on Windows would write the whole payload a second time');
  const inPlaceEverywhere = new Map(rows);
  replace('workspace-dependencies', rootLine, 'root: !!js undefined')(inPlaceEverywhere);
  assert.deepEqual(evaluate(expressionOf(inPlaceEverywhere, 'workspace-dependencies', 'root'), PAYLOAD, 'darwin'), IN_PLACE_ROOT, 'an app bundle would be written into by the interpreters it carries');
});

test('the Basic compaction engine takes its ordering from the base service, not from a Loader barrier', async () => {
  const text = await read(BASE_PATCH);
  const rows = topRows(text);
  // 宿主升级后已无旧版的 loader await 屏障：继续注入会让该行永久 pending（实测）。
  // 预算钩子必须先于引擎挂载，因此让引擎依赖底座服务；底座在预算行之后挂载并提供该服务。
  assert.deepEqual(rows.get('compaction-basic'), [
    "name: '@deepseek-ai/dsh-compaction-basic'",
    "inject: ['forgeEnterpriseBase']",
  ]);
  assert.equal(rows.has('agent-preset-registry'), false, '预设注册器不需要启动屏障，注入 await 会让它永久 pending');
  assert.doesNotMatch(text, /await: true/u, '当前宿主的模板不再使用 loader await 屏障');
  assert.match(text, /^ {4}- id: heluo-compaction-defaults\n {6}name: '@heluo\/forge-enterprise-bundle\/compaction-defaults'\n {6}config:\n {8}maxTokens: 12000\n {4}- id: heluo-enterprise-base$/mu);
  assert.doesNotMatch(text, /headroomTokens:/u, '0.4 起不再在补丁层固定旧 headroomTokens: 32000');
});

test('the base bundle mounts universal account, keychain, policy, brand and compaction rows', async () => {
  const text = await read(BASE_PATCH);
  assert.deepEqual(
    insertedRows(text),
    [
      ['heluo-credentials-keychain', '@heluo/forge-core-credentials-keychain'],
      ['heluo-policy', '@heluo/forge-core-policy'],
      ['heluo-iam', '@heluo/forge-core-iam'],
      ['heluo-brand', '@heluo/forge-core-brand'],
      ['heluo-compaction-defaults', '@heluo/forge-enterprise-bundle/compaction-defaults'],
      ['heluo-enterprise-base', '@heluo/forge-enterprise-bundle'],
      ['heluo-enterprise-management', '@heluo/forge-enterprise-bundle/managed-plugins'],
    ],
    '通用底座包含凭据、策略、IAM、品牌与压缩预算',
  );
  assert.doesNotMatch(text, /forge-devops|heluo-gitee|issue-delivery-skill|heluo-engineering-ui/u);
  assert.doesNotMatch(text, /^\s*name: '@heluo\/forge-(devops|gitee|engineering)'$/mu);
  assert.doesNotMatch(text, /^\s*name: '@heluo\/forge-plugin-market'$/mu, '历史市场包不挂（AC5）');
  assert.doesNotMatch(text, /^- id: (enterprise|forge)-/mu, '禁用段不复制企业行，只覆写官方行');
  assert.match(text, /DEEPSEEK_API_KEY/, '文件需说明 API Key 旁路这条核验依据');
});

test('the base manifest declares only universal dependencies and no R&D exports or client UI', async () => {
  const manifest = JSON.parse(await read('package.json'));
  assert.equal(manifest.name, '@heluo/forge-enterprise-bundle');
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(manifest.dsh.client, undefined);
  assert.deepEqual(
    Object.keys(manifest.dependencies ?? {}).sort(),
    ['@heluo/forge-core-brand', '@heluo/forge-core-credentials-keychain', '@heluo/forge-core-iam', '@heluo/forge-core-policy'],
  );
  assert.deepEqual(manifest.bundledDependencies.slice().sort(), Object.keys(manifest.dependencies).sort());
  assert.equal(manifest.exports['./client'], undefined);
  assert.equal(manifest.exports['./skills'], undefined);
  assert.equal(manifest.exports['./switches'], undefined);
  assert.equal(manifest.exports['./issue-delivery-skill'], undefined);
  assert.equal(manifest.files.includes('cordis.patch.engineering.yml'), false);
  assert.equal(manifest.files.includes('client.js'), false);
  assert.equal(manifest.files.includes('skills'), false);
});

test('every inserted package exists, is private, and has a manifest', async () => {
  const text = await read(BASE_PATCH);
  const names = [...text.matchAll(/^ {6}name: '([^']+)'$/gmu)].map((m) => m[1]);
  assert.equal(names.length, 7);
  for (const name of names) {
    const segments = name.split('/');
    const packageName = segments.slice(0, 2).join('/');
    const dir = join(repoRoot, 'packages', segments[1]);
    const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    assert.equal(manifest.name, packageName);
    assert.equal(manifest.private, true);
    assert.ok(manifest.engines?.dsh);
    if (segments.length > 2) {
      assert.ok(manifest.exports?.[`./${segments.slice(2).join('/')}`], `${name} must be exported by its package`);
    }
  }
});

test('the README states the universal base status honestly without R&D leakage', async () => {
  const text = await read('README.md');
  assert.match(text, /状态：可用（组合骨架/);
  assert.match(text, /cordis\.patch\.yml/);
  assert.doesNotMatch(text, /cordis\.patch\.engineering\.yml/);
  assert.doesNotMatch(text, /issue-delivery|dop|gh\s+CLI|企业研发工具/u);
});

test('040G-Q2/Q7 guard: base patch never disables built-in actionCards, userQuestions, tool-ask-user, or resources', async () => {
  const text = await read(BASE_PATCH);
  const protectedIds = [
    'action-cards',
    'client-ui-action-cards',
    'user-questions',
    'ui-user-questions',
    'tool-ask-user',
    'resources',
  ];
  const blocks = text.split(/^(?=- id: )/mu);
  for (const id of protectedIds) {
    const matching = blocks.filter((block) => block.startsWith(`- id: ${id}\n`) || block.startsWith(`- id: ${id}\r\n`));
    for (const block of matching) {
      assert.doesNotMatch(block, /^\s*disabled:\s*(?!false\b)/mu, `enterprise base patch must not disable ${id}`);
    }
  }
});
