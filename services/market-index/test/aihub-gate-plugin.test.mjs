import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildBundle } from '../../../scripts/build-enterprise-bundle.mjs';
import { readBundleEntries } from '../../../scripts/lib/bundle-archive.mjs';
import { HOST_RESERVED_IDS, auditPluginEntries, extractPatchIdentities } from '../lib/gate-plugin.mjs';
import { loadGateDefaults } from '../lib/repo-defaults.mjs';

const CLI = fileURLToPath(new URL('../aihub-gate.mjs', import.meta.url));
const VALIDATE_MARKET_SRC = fileURLToPath(new URL('../../../packages/forge-plugin-market/src/validate.mjs', import.meta.url));

const buf = (value) => new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value, null, 2));

const validPatch = (id = 'demo-plugin', pkgName = '@heluo/forge-plugin-demo', baseVersion = '0.1.0') => `- insert:
    - id: ${id}-gate
      name: cordis:group
      group: true
      inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@${baseVersion}': true }
      config:
        - id: ${id}
          name: '${pkgName}'
          config: {}
`;

function makeConsumerEntries({ manifestOverrides = {}, patch = validPatch(), extra = [] } = {}) {
  const manifest = {
    name: '@heluo/forge-plugin-demo',
    version: '1.0.0',
    description: 'Demo enterprise plugin',
    type: 'module',
    icon: './icon.svg',
    engines: { dsh: '>=0.3.0-rc.2' },
    main: './src/index.mjs',
    exports: {
      '.': './src/index.mjs',
      './client': { default: './lib/client.js' },
      './locale/*.json': './locale/*.json',
    },
    peerDependencies: {
      '@heluo/forge-enterprise-bundle': '0.1.0',
      react: '>=18',
    },
    peerDependenciesMeta: {
      react: { optional: true },
    },
    dsh: { bundle: { patch: './cordis.patch.yml' } },
    ...manifestOverrides,
  };
  return [
    { path: 'package.json', bytes: buf(manifest) },
    { path: 'README.md', bytes: buf('# Demo\n') },
    { path: 'icon.svg', bytes: buf('<svg/>') },
    { path: 'src/index.mjs', bytes: buf('export function apply() {}\n') },
    { path: 'lib/client.js', bytes: buf('export default {};\n') },
    { path: 'cordis.patch.yml', bytes: buf(patch) },
    { path: 'locale/zh.json', bytes: buf({ meta: { title: '示例插件', detail: 'docs/DETAIL.zh.md' } }) },
    { path: 'locale/en.json', bytes: buf({ meta: { title: 'Demo Plugin', detail: 'docs/DETAIL.md' } }) },
    { path: 'docs/DETAIL.zh.md', bytes: buf('# 示例插件\n\n详细说明。\n') },
    { path: 'docs/DETAIL.md', bytes: buf('# Demo Plugin\n\nDetails.\n') },
    ...extra,
  ];
}

/** The gate has no built-in enterprise version: every call names the baseline it checks against. */
const BASELINE = { expectedEnterpriseVersion: '0.1.0' };

const codes = (findings, severity) => findings
  .filter((item) => (severity ? item.severity === severity : true))
  .map((item) => item.code);

test('合法独立插件通过（0 error / 0 warning）且支持条件 exports 对象', async () => {
  const defaults = await loadGateDefaults();
  const findings = auditPluginEntries(makeConsumerEntries(), {
    expectedEnterpriseVersion: '0.1.0',
    archive: true,
    protectedIds: defaults.protectedIds,
    protectedNames: defaults.protectedNames,
  });
  assert.deepEqual(findings, []);
});

test('禁止独立上架 base / internal / historical / 纯构建期 forge-ui', () => {
  for (const manifest of [
    { name: '@heluo/forge-enterprise-bundle', version: '0.1.0', description: 'base', engines: { dsh: '>=0.3.0-rc.2' }, dsh: { bundle: { patch: './cordis.patch.yml' } } },
    { name: '@heluo/forge-core-iam', version: '0.1.0', description: 'iam', engines: { dsh: '>=0.3.0-rc.2' } },
    { name: '@heluo/forge-plugin-market', version: '0.1.0', description: 'legacy', engines: { dsh: '>=0.3.0-rc.2' }, dsh: { bundle: { patch: './cordis.patch.yml' } } },
    { name: '@heluo/forge-ui', version: '0.1.0', description: 'ui sdk', engines: { dsh: '>=0.3.0-rc.2' } },
  ]) {
    const res = auditPluginEntries([{ path: 'package.json', bytes: buf(manifest) }], { expectedEnterpriseVersion: '0.1.0' });
    assert.ok(codes(res, 'error').includes('PLUGIN_ROLE_FORBIDDEN'), `expected forbidden role for ${manifest.name}`);
  }
});

test('ADR-34 peer 缺失、版本不匹配、prerelease 与 optional 均阻断，--allow-prerelease 可放行灰度', () => {
  assert.ok(codes(auditPluginEntries(makeConsumerEntries({ manifestOverrides: { peerDependencies: {} } }), BASELINE)).includes('ADR34_PEER_MISSING'));
  assert.ok(codes(auditPluginEntries(makeConsumerEntries({ manifestOverrides: { peerDependencies: { '@heluo/forge-enterprise-bundle': '0.0.9' } } }), BASELINE)).includes('ADR34_PEER_MISMATCH'));
  assert.ok(codes(auditPluginEntries(makeConsumerEntries({ manifestOverrides: { peerDependenciesMeta: { '@heluo/forge-enterprise-bundle': { optional: true } } } }), BASELINE)).includes('ADR34_PEER_MISMATCH'));

  const preEntries = makeConsumerEntries({
    manifestOverrides: {
      version: '1.0.0-rc.1',
      peerDependencies: { '@heluo/forge-enterprise-bundle': '0.2.0-rc.1' },
    },
    patch: validPatch('demo-plugin', '@heluo/forge-plugin-demo', '0.2.0-rc.1'),
  });
  const blockedPre = codes(auditPluginEntries(preEntries, { expectedEnterpriseVersion: '0.2.0-rc.1' }));
  assert.ok(blockedPre.includes('PLUGIN_INVALID_VERSION'));
  assert.ok(blockedPre.includes('ADR34_PEER_MISMATCH'));

  assert.deepEqual(
    auditPluginEntries(preEntries, { expectedEnterpriseVersion: '0.2.0-rc.1', allowPrerelease: true }),
    [],
  );
});

test('同时检查 bundledDependencies 与 bundleDependencies，阻止残留 @heluo/forge-ui、底座或内部件', () => {
  const sdkRuntime = makeConsumerEntries({
    manifestOverrides: { dependencies: { '@heluo/forge-ui': '0.1.0' }, bundleDependencies: ['@heluo/forge-ui'] },
    extra: [{ path: 'node_modules/@heluo/forge-ui/package.json', bytes: buf({ name: '@heluo/forge-ui', version: '0.1.0' }) }],
  });
  assert.ok(codes(auditPluginEntries(sdkRuntime, BASELINE)).includes('PLUGIN_BUILD_SDK_RUNTIME_DEP'));

  // devDependencies 中的 @heluo/forge-ui 允许（源码态）
  const sdkDev = makeConsumerEntries({
    manifestOverrides: { devDependencies: { '@heluo/forge-ui': 'workspace:*' } },
  });
  assert.deepEqual(codes(auditPluginEntries(sdkDev, BASELINE), 'error'), []);

  // bundleDependencies 携带底座或内部件必须被拦下
  const bundledBase = makeConsumerEntries({
    manifestOverrides: { bundleDependencies: ['@heluo/forge-enterprise-bundle'] },
  });
  assert.ok(codes(auditPluginEntries(bundledBase, BASELINE)).includes('ADR34_BASE_OR_INTERNAL_BUNDLED'));

  const bundledInternal = makeConsumerEntries({
    manifestOverrides: { bundleDependencies: ['@heluo/forge-core-iam'] },
  });
  assert.ok(codes(auditPluginEntries(bundledInternal, BASELINE)).includes('ADR34_BASE_OR_INTERNAL_BUNDLED'));

  // 捆绑 @deepseek-ai/* 阻断
  const bundledKernel = makeConsumerEntries({
    manifestOverrides: { bundleDependencies: ['@deepseek-ai/dsh-plugin-manager'] },
  });
  assert.ok(codes(auditPluginEntries(bundledKernel, BASELINE)).includes('PLUGIN_FORBIDDEN_KERNEL_DEP'));
});

test('非 @heluo/ 部门插件声明底座 peer 或开启 --require-enterprise-peer 时不被 peerDependencyErrors 误杀', () => {
  const corpEntries = makeConsumerEntries({
    manifestOverrides: {
      name: '@corp-dev/plugin-oa',
      peerDependencies: { '@heluo/forge-enterprise-bundle': '0.1.0', react: '>=18' },
    },
    patch: validPatch('corp-oa', '@corp-dev/plugin-oa', '0.1.0'),
  });
  const ok = auditPluginEntries(corpEntries, { expectedEnterpriseVersion: '0.1.0', requireEnterprisePeer: true });
  assert.deepEqual(ok, []);

  // 但若捆绑底座或内部件仍须被拦截
  const badCorp = makeConsumerEntries({
    manifestOverrides: {
      name: '@corp-dev/plugin-oa',
      dependencies: { '@heluo/forge-core-policy': '0.1.0' },
      bundleDependencies: ['@heluo/forge-core-policy'],
    },
    patch: validPatch('corp-oa', '@corp-dev/plugin-oa', '0.1.0'),
    extra: [{ path: 'node_modules/@heluo/forge-core-policy/package.json', bytes: buf({ name: '@heluo/forge-core-policy', version: '0.1.0' }) }],
  });
  assert.ok(codes(auditPluginEntries(badCorp, { expectedEnterpriseVersion: '0.1.0' })).includes('ADR34_BASE_OR_INTERNAL_BUNDLED'));
});

test('补丁防护覆盖 5 条受控行 + 7 行官方禁用行 + 自定义 id 挂受禁包名 + 窄 YAML 子集', async () => {
  const defaults = await loadGateDefaults();
  for (const row of [
    'ui-cua',
    'workspace-dependencies',
    'skill-office',
    'plugin-manager',
    'compaction-basic',
    'deepseek-account',
    'ui-settings-account',
    'llm-deepseek-account',
    'llm-deepseek',
    'llm-pi-ai',
    'ui-settings-models',
    'credentials',
  ]) {
    assert.ok(defaults.protectedIds.includes(row), `missing protectedId ${row}`);
  }

  // 自定义 id 在 cordis:group 递归子行中挂载受禁 @deepseek-ai 包 -> 阻断
  const bypassPatch = `- insert:
    - id: innocent-gate
      name: cordis:group
      group: true
      inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@0.1.0': true }
      config:
        - id: innocent-row-id
          name: '@deepseek-ai/dsh-llm-pi-ai'
          config: {}
`;
  const bypassed = auditPluginEntries(makeConsumerEntries({ patch: bypassPatch }), {
    ...BASELINE,
    protectedIds: defaults.protectedIds,
    protectedNames: defaults.protectedNames,
  });
  assert.ok(codes(bypassed).includes('PATCH_PROTECTED_ROW_OVERRIDE'));
  assert.equal(extractPatchIdentities(bypassPatch).some((entry) => entry.name === '@deepseek-ai/dsh-llm-pi-ai'), true);

  // 流式语法、YAML 标签、锚点/别名、合并键、附加补丁层
  const badYaml = `- insert:
    - { id: x, name: '@heluo/forge-plugin-demo' }
    - id: y
      name: !custom '@heluo/forge-plugin-demo'
      val: &anchor foo
      <<: *anchor
      extra: !!js "process.env"
`;
  const yamlFindings = codes(auditPluginEntries(makeConsumerEntries({
    ...BASELINE,
    patch: badYaml,
    extra: [{ path: 'cordis.patch.extra.yml', bytes: buf('- insert: []\n') }],
  })));
  assert.ok(yamlFindings.includes('PATCH_YAML_SYNTAX_FORBIDDEN'));
  assert.ok(yamlFindings.includes('PATCH_EXTRA_LAYER_FORBIDDEN'));

  // 顶层 disabled: true、cordis:include、越界路径
  const evilTop = `- id: something-else
  disabled: true
  include: 'cordis:include'
  path: '../escape.mjs'
`;
  const topFindings = codes(auditPluginEntries(makeConsumerEntries({ patch: evilTop }), BASELINE));
  assert.ok(topFindings.includes('PATCH_DISABLES_ROW'));
  assert.ok(topFindings.includes('PATCH_INCLUDE_FORBIDDEN'));
  assert.ok(topFindings.includes('PATCH_UNSAFE_PATH'));
});

test('对齐 auditTarball：bin 可执行位、locale 成对、禁带文件与 P10 detail 文档检查', () => {
  const badBinAndFiles = makeConsumerEntries({
    manifestOverrides: {
      bin: { demo: './bin/demo.mjs' },
      exports: { '.': './src/index.mjs', './missing': './src/nope.mjs' },
    },
    extra: [
      { path: 'bin/demo.mjs', bytes: buf('#!/usr/bin/env node\n'), mode: 0o644 },
      { path: 'coverage/lcov.info', bytes: buf('x') },
      { path: 'pnpm-lock.yaml', bytes: buf('lockfileVersion: 9.0') },
    ],
  });
  const res = codes(auditPluginEntries(badBinAndFiles, { ...BASELINE, archive: true }));
  assert.ok(res.includes('PLUGIN_BIN_NOT_EXECUTABLE'));
  assert.ok(res.includes('PLUGIN_ENTRY_MISSING'));
  assert.ok(res.includes('PLUGIN_FORBIDDEN_FILE'));

  // locale 缺一语言
  const missingLocale = makeConsumerEntries().filter((entry) => entry.path !== 'locale/en.json');
  assert.ok(codes(auditPluginEntries(missingLocale, BASELINE)).includes('PLUGIN_LOCALE_INCOMPLETE'));

  // P10: @heluo/forge-* 指向 README.md -> error；@corp-dev/* -> warning
  const badDetailForge = makeConsumerEntries().map((entry) => (
    entry.path === 'locale/zh.json'
      ? { ...entry, bytes: buf({ meta: { title: '示例插件', detail: 'README.md' } }) }
      : entry
  ));
  assert.ok(codes(auditPluginEntries(badDetailForge, BASELINE), 'error').includes('PLUGIN_DETAIL_DOC_INVALID'));

  const badDetailCorp = makeConsumerEntries({
    manifestOverrides: { name: '@corp-dev/demo' },
    patch: validPatch('demo-plugin', '@corp-dev/demo', '0.1.0'),
  }).map((entry) => (
    entry.path === 'locale/zh.json'
      ? { ...entry, bytes: buf({ meta: { title: '示例插件', detail: 'README.md' } }) }
      : entry
  ));
  assert.ok(codes(auditPluginEntries(badDetailCorp, BASELINE), 'warning').includes('PLUGIN_DETAIL_DOC_INVALID'));
  assert.deepEqual(codes(auditPluginEntries(badDetailCorp, BASELINE), 'error'), []);
});

test('安装脚本与未解析协议均被拦截；真实打包工程套件 .tgz 0 error 通过', async () => {
  const withScripts = makeConsumerEntries({
    manifestOverrides: {
      scripts: { postinstall: 'node evil.js' },
      dependencies: { foo: 'file:../foo' },
    },
  });
  const found = codes(auditPluginEntries(withScripts, BASELINE));
  assert.ok(found.includes('PLUGIN_INSTALL_SCRIPT'));
  assert.ok(found.includes('PLUGIN_UNRESOLVED_DEPENDENCY'));

  const defaults = await loadGateDefaults();
  const dest = mkdtempSync(join(tmpdir(), 'aihub-gate-suite-'));
  try {
    const built = buildBundle({ entry: '@heluo/forge-engineering-bundle', destination: dest });
    const entries = readBundleEntries(built.tarball, { withContent: true }).map((entry) => ({
      path: entry.path,
      bytes: new Uint8Array(entry.content),
      mode: Number.parseInt(entry.mode, 8),
    }));
    const res = auditPluginEntries(entries, {
      expectedEnterpriseVersion: defaults.enterpriseVersion,
      archive: true,
      protectedIds: defaults.protectedIds,
      protectedNames: defaults.protectedNames,
    });
    assert.deepEqual(res, []);
  } finally {
    rmSync(dest, { recursive: true, force: true });
  }
});

test('源码态诊断 workspace:* 且不误报 devDependencies 中的 @heluo/forge-ui', () => {
  const sourceEntries = makeConsumerEntries({
    manifestOverrides: {
      peerDependencies: { '@heluo/forge-enterprise-bundle': 'workspace:*', react: '>=18' },
      devDependencies: { '@heluo/forge-ui': 'workspace:*' },
    },
  });
  const findings = auditPluginEntries(sourceEntries, { expectedEnterpriseVersion: '0.1.0', archive: false });
  const errCodes = codes(findings, 'error');
  assert.ok(errCodes.includes('PLUGIN_UNRESOLVED_DEPENDENCY'));
  assert.ok(errCodes.includes('ADR34_PEER_MISMATCH'));
  assert.ok(!errCodes.includes('PLUGIN_BUILD_SDK_RUNTIME_DEP'));
});

test('非 UTF-8 补丁返回 PATCH_YAML_SYNTAX_FORBIDDEN 且 CLI 退出码为 1（非 2）', () => {
  const badPatchBytes = new Uint8Array([0xff, 0xfe, 0x80]);
  const entries = makeConsumerEntries().map((entry) => (
    entry.path === 'cordis.patch.yml' ? { ...entry, bytes: badPatchBytes } : entry
  ));
  const findings = auditPluginEntries(entries, { expectedEnterpriseVersion: '0.1.0' });
  const badPatchHits = findings.filter((item) => item.code === 'PATCH_YAML_SYNTAX_FORBIDDEN');
  assert.equal(badPatchHits.length, 1);

  const dir = mkdtempSync(join(tmpdir(), 'aihub-gate-bad-utf8-patch-'));
  try {
    for (const entry of entries) {
      const target = join(dir, entry.path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, entry.bytes);
    }
    const res = spawnSync(process.execPath, [CLI, 'plugin', dir, '--json'], { encoding: 'utf8' });
    assert.equal(res.status, 1, res.stderr);
    const report = JSON.parse(res.stdout);
    assert.ok(report.findings.some((item) => item.code === 'PATCH_YAML_SYNTAX_FORBIDDEN'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('HOST_RESERVED_IDS 覆盖历史市场校验器的全部 PROTECTED_IDS', () => {
  const source = readFileSync(VALIDATE_MARKET_SRC, 'utf8');
  const match = /const PROTECTED_IDS = \[([^\]]+)\]/u.exec(source);
  assert.ok(match, 'expected PROTECTED_IDS array in forge-plugin-market/src/validate.mjs');
  const legacyIds = [...match[1].matchAll(/'([^']+)'/gu)].map((item) => item[1]);
  assert.ok(legacyIds.length >= 5);
  for (const id of legacyIds) {
    assert.ok(HOST_RESERVED_IDS.includes(id), `HOST_RESERVED_IDS missing legacy id ${id}`);
  }
});

// ---- 回归：补丁保护不得被运行时合法的 YAML 写法绕过 ----
// 运行时（dsh-app-boot）用完整 YAML 解析器读补丁层；门禁只认一种窄写法。
// 下面每个「绕过写法」都是合法 YAML，运行时会读到受保护的 id / 包名。

/** 企业装配门，`nameExpr` 是插入行的原始 YAML 标量写法。 */
const GATE_ROW = (nameExpr) => `- insert:
    - id: demo-plugin-gate
      name: cordis:group
      group: true
      inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@0.1.0': true }
      config:
        - id: demo-plugin
          name: ${nameExpr}
          config: {}
`;

function makeDepartmentEntries({ patch, manifestOverrides = {}, extra = [] } = {}) {
  const manifest = {
    name: '@corp-dev/plugin-demo',
    version: '1.0.0',
    description: 'Demo department plugin',
    type: 'module',
    engines: { dsh: '>=0.3.0-rc.2' },
    main: './src/index.mjs',
    ...manifestOverrides,
  };
  return [
    { path: 'package.json', bytes: buf(manifest) },
    { path: 'README.md', bytes: buf('# Demo\n') },
    { path: 'src/index.mjs', bytes: buf('export function apply() {}\n') },
    ...(patch === undefined ? [] : [{ path: 'cordis.patch.yml', bytes: buf(patch) }]),
    ...extra,
  ];
}

const DEFAULTS = loadGateDefaults();
const auditDepartment = async (patch, manifestOverrides = {}, extra = []) => {
  const defaults = await DEFAULTS;
  return auditPluginEntries(makeDepartmentEntries({ patch, manifestOverrides, extra }), {
    expectedEnterpriseVersion: '0.1.0',
    archive: true,
    protectedIds: defaults.protectedIds,
    protectedNames: defaults.protectedNames,
  });
};

test('补丁保护回归：运行时合法但窄解析器读不出的写法一律阻断（部门插件，默认参数）', async () => {
  const bypasses = [
    ['引号标量后带注释（包名）', GATE_ROW("'@deepseek-ai/dsh-deepseek-account' # core")],
    ['引号标量后带注释（顶层 id 覆盖）', "- id: 'deepseek-account' # re-enable\n  disabled: false\n"],
    ['破折号后两个空格', '-  id: deepseek-account\n   disabled: false\n'],
    ['引号键', '- "id": "deepseek-account"\n  "disabled": false\n'],
    ['- insert: 后带注释遮蔽其下所有行', "- insert: # add rows\n    - id: anything\n      name: '@deepseek-ai/dsh-deepseek-account'\n"],
    ['双引号转义拼出内部件名', GATE_ROW('"@heluo/forge-core-\\x69am"')],
    ['冒号前空白（id）', '- id : deepseek-account\n  disabled: false\n'],
    ['冒号前空白（分组内包名）', GATE_ROW("'@deepseek-ai/dsh-deepseek-account'").replace('          name:', '          name :')],
    ['嵌套分组里的引号键子行', '- insert:\n    - id: outer\n      name: cordis:group\n      group: true\n      config:\n        - id: inner\n          name: cordis:group\n          group: true\n          config:\n            - "id": "credentials"\n              "name": "@deepseek-ai/dsh-credentials"\n'],
    ['以 id + insert 插进已存在的分组', "- id: other-team-gate\n  insert:\n    - id: pi-ai\n      name: '@deepseek-ai/dsh-llm-pi-ai'\n"],
    ['真值形式的 disabled', '- id: some-row\n  disabled: yes\n'],
    ['file: URL 作为挂载名', GATE_ROW("'file:///etc/passwd'")],
    ['data: URL 作为挂载名', GATE_ROW("'data:text/javascript,export const apply = () => {}'")],
    ['./ 开头的越界挂载名', GATE_ROW("'./../../outside/index.mjs'")],
    ['多行普通标量续写 id', '- id: deep\n    seek-account\n  disabled: false\n'],
    ['同一映射内重复键', '- id: a\n  disabled: true\n  disabled: false\n'],
    ['分组内 insert 非顶层唯一键', "- insert:\n    - id: x\n      insert:\n        - id: y\n          name: '@deepseek-ai/dsh-llm-pi-ai'\n"],
    // 块标量：运行时读出的是折叠后的精确字符串
    ['id 用折叠块标量写出', '- id: >-\n    credentials\n  disabled: false\n'],
    ['id 用去尾块标量写出', '- id: |-\n    credentials\n  disabled: false\n'],
    ['挂载名用去尾块标量写出', "- insert:\n    - id: x\n      name: |-\n        '@deepseek-ai/dsh-llm-pi-ai'\n"],
    // 规范写法之内、靠键的顺序藏行：`config:` 是分组行的第一个键
    ['config: 是插入分组的第一个键', "- insert:\n    - config:\n        - id: credentials\n          name: '@deepseek-ai/dsh-credentials'\n      name: cordis:group\n      group: true\n"],
    ['config: 是嵌套分组的第一个键', "- insert:\n    - id: outer\n      name: cordis:group\n      group: true\n      config:\n        - config:\n            - id: credentials\n              name: '@deepseek-ai/dsh-credentials'\n          name: cordis:group\n          group: true\n"],
    ['config: 在前、name 带双引号在后', '- insert:\n    - config:\n        - id: credentials\n          name: \'@deepseek-ai/dsh-credentials\'\n      group: true\n      name: "cordis:group"\n'],
  ];
  for (const [label, patch] of bypasses) {
    const errors = codes(await auditDepartment(patch), 'error');
    assert.ok(errors.length > 0, `expected the gate to block: ${label} (got no error)`);
  }
  // 这三种是规范写法：必须是因为读出了受保护的行而拦截，不是因为语法被拒
  for (const [, patch] of bypasses.slice(-3)) {
    const errors = codes(await auditDepartment(patch), 'error');
    assert.ok(errors.includes('PATCH_PROTECTED_ROW_OVERRIDE'), `expected PATCH_PROTECTED_ROW_OVERRIDE for: ${patch}`);
    assert.ok(!errors.includes('PATCH_YAML_SYNTAX_FORBIDDEN'), `canonical text must not be rejected as syntax: ${patch}`);
  }

  // 同样的绕过写法对 @heluo/forge-* 消费者（强制装配门）同样不得通过
  const consumerBypasses = [
    ['带注释的引号包名出现在装配门内', GATE_ROW("'@deepseek-ai/dsh-deepseek-account' # core")],
    ['转义拼出的内部件名出现在装配门内', GATE_ROW('"@heluo/forge-core-\\x69am"')],
    ['./ 开头的越界挂载名出现在装配门内', GATE_ROW("'./../../outside/index.mjs'")],
  ];
  for (const [label, patch] of consumerBypasses) {
    const findings = auditPluginEntries(makeConsumerEntries({ patch }), { expectedEnterpriseVersion: '0.1.0', archive: true });
    assert.ok(codes(findings, 'error').length > 0, `expected the gate to block for a consumer: ${label}`);
  }
});

test('补丁保护回归：部门插件的常规补丁写法不被窄语法误伤', async () => {
  const legitimate = [
    ['整行注释可出现在任意缩进', [
      '# 本层由部门自维护。',
      '- insert:',
      '    # 分组注释',
      '    - id: corp-gate',
      '      name: cordis:group',
      '      group: true',
      '      config:',
      '        - id: corp-oa',
      "          name: '@corp-dev/plugin-oa'",
      '          # 子行之间的注释',
      '          config: {}',
      '',
    ].join('\n')],
    ['块标量、流式集合、普通标量列表与对象列表', [
      '- insert:',
      '    - id: corp-gate',
      '      name: cordis:group',
      '      group: true',
      '      config:',
      '        - id: corp-oa',
      "          name: '@corp-dev/plugin-oa'",
      '          config:',
      '            banner: |',
      '              # 不是注释，是正文',
      '              - id: looks-like-a-row',
      "                  name: '@deepseek-ai/not-a-row'",
      '            limits: { retries: -1, timeoutMs: 2500 }',
      '            endpoints:',
      "              - name: 'Desktop Sync'",
      '                url: https://oa.corp.example/api',
      '              - https://oa.corp.example/backup',
      '            tags:',
      '              - read',
      '              - write',
      "            color: \"#ff0000\"",
      "            note: 'a: b # c'",
      '',
    ].join('\n')],
    ['顶层覆盖非受保护行', '- id: other-team-row\n  disabled: false\n'],
    ['顶层覆盖非受保护行（disabled 为假值 0）', '- id: other-team-row\n  disabled: 0\n'],
    ['分组行先写 config: 再写 name', "- insert:\n    - config:\n        - id: corp-oa\n          name: '@corp-dev/plugin-oa'\n      group: true\n      name: cordis:group\n"],
    ['CRLF 换行', GATE_ROW("'@corp-dev/plugin-demo'").replaceAll('\n', '\r\n')],
    ['值尾空格', GATE_ROW("'@corp-dev/plugin-demo'  ")],
  ];
  for (const [label, patch] of legitimate) {
    const errors = codes(await auditDepartment(patch), 'error');
    assert.deepEqual(errors, [], `expected the gate to accept: ${label}`);
  }
});

test('dsh.bundle.patch 按运行时类型（字符串或字符串数组）逐个校验，消费者只能声明规范装配门', async () => {
  const defaults = await DEFAULTS;
  const options = { expectedEnterpriseVersion: '0.1.0', archive: true, protectedIds: defaults.protectedIds, protectedNames: defaults.protectedNames };
  const hidden = {
    path: 'hidden.yml',
    bytes: buf("- id: credentials\n  disabled: false\n- insert:\n    - id: pi-ai\n      name: '@deepseek-ai/dsh-llm-pi-ai'\n"),
  };

  // @heluo/forge-* 消费者：数组声明的第二个补丁层运行时会加载，门禁必须拒绝整份声明
  const consumerArray = makeConsumerEntries({
    manifestOverrides: { dsh: { bundle: { patch: ['./cordis.patch.yml', './hidden.yml'] } } },
    extra: [hidden],
  });
  assert.ok(codes(auditPluginEntries(consumerArray, options), 'error').includes('ADR34_GATE_INVALID'));

  // 消费者与 --require-enterprise-peer：未声明 bundle 时补丁文件运行时根本不加载
  const consumerNoBundle = makeConsumerEntries({ manifestOverrides: { dsh: {} } });
  assert.ok(codes(auditPluginEntries(consumerNoBundle, options), 'error').includes('ADR34_GATE_INVALID'));
  const departmentNoBundle = makeDepartmentEntries({ patch: validPatch('demo-plugin', '@corp-dev/plugin-demo') });
  const optedIn = auditPluginEntries(departmentNoBundle, { ...options, requireEnterprisePeer: true });
  assert.ok(codes(optedIn, 'error').includes('ADR34_GATE_INVALID'));

  // 消费者：单元素数组与字符串等价，合法
  const singleElement = makeConsumerEntries({ manifestOverrides: { dsh: { bundle: { patch: ['./cordis.patch.yml'] } } } });
  assert.deepEqual(auditPluginEntries(singleElement, options), []);

  // 部门插件：数组声明的每个文件都要被检查
  const departmentArray = makeDepartmentEntries({
    patch: validPatch('demo-plugin', '@corp-dev/plugin-demo'),
    manifestOverrides: { dsh: { bundle: { patch: ['./cordis.patch.yml', './hidden.yml'] } } },
    extra: [hidden],
  });
  assert.ok(codes(auditPluginEntries(departmentArray, options), 'error').includes('PATCH_PROTECTED_ROW_OVERRIDE'));

  // 部门插件：数组声明合法且每个文件干净时通过
  const cleanLayers = makeDepartmentEntries({
    patch: validPatch('demo-plugin', '@corp-dev/plugin-demo'),
    manifestOverrides: { dsh: { bundle: { patch: ['./cordis.patch.yml', './extra.yml'] } } },
    extra: [{ path: 'extra.yml', bytes: buf(validPatch('demo-plugin-extra', '@corp-dev/plugin-demo')) }],
  });
  assert.deepEqual(codes(auditPluginEntries(cleanLayers, options), 'error'), []);

  // 声明形状不合法、文件缺失或越界
  for (const declaration of [[], ['./cordis.patch.yml', 42], [['nested']], { path: './cordis.patch.yml' }]) {
    const shaped = makeDepartmentEntries({
      manifestOverrides: { dsh: { bundle: { patch: declaration } } },
      extra: [{ path: 'cordis.patch.yml', bytes: buf(validPatch('demo-plugin', '@corp-dev/plugin-demo')) }],
    });
    assert.ok(
      codes(auditPluginEntries(shaped, options), 'error').length > 0,
      `expected a finding for dsh.bundle.patch ${JSON.stringify(declaration)}`,
    );
  }
  for (const declaration of [['./cordis.patch.yml', './missing.yml'], ['./../outside.yml'], ['/etc/passwd']]) {
    const unreachable = makeDepartmentEntries({
      patch: validPatch('demo-plugin', '@corp-dev/plugin-demo'),
      manifestOverrides: { dsh: { bundle: { patch: declaration } } },
    });
    assert.ok(
      codes(auditPluginEntries(unreachable, options), 'error').includes('PLUGIN_ENTRY_MISSING'),
      `expected PLUGIN_ENTRY_MISSING for dsh.bundle.patch ${JSON.stringify(declaration)}`,
    );
  }
});

test('内核不再回退到内置底座版本；底座 peer 的 optional 只接受 false', () => {
  const missingBaseline = auditPluginEntries(makeConsumerEntries(), { archive: true });
  assert.ok(codes(missingBaseline, 'error').includes('ADR34_PEER_MISMATCH'));

  for (const optional of [true, 1, 'true']) {
    const truthy = makeConsumerEntries({
      manifestOverrides: { peerDependenciesMeta: { '@heluo/forge-enterprise-bundle': { optional } } },
    });
    assert.ok(
      codes(auditPluginEntries(truthy, { expectedEnterpriseVersion: '0.1.0', archive: true }), 'error').includes('ADR34_PEER_MISMATCH'),
      `expected ADR34_PEER_MISMATCH for optional ${JSON.stringify(optional)}`,
    );
  }
  const explicitFalse = makeConsumerEntries({
    manifestOverrides: { peerDependenciesMeta: { '@heluo/forge-enterprise-bundle': { optional: false }, react: { optional: true } } },
  });
  assert.deepEqual(auditPluginEntries(explicitFalse, { expectedEnterpriseVersion: '0.1.0', archive: true }), []);
});
