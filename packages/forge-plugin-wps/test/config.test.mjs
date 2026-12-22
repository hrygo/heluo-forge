import test from 'node:test';
import assert from 'node:assert/strict';

import { mergeConfig, resolveConfig, validateConfig, validateEnterpriseConfig, DEFAULT_REDIRECT_URI, DEFAULT_SCOPES } from '../src/config.mjs';

const BASE = {
  ksoBaseUrl: 'http://kso.example.com',
  appId: 'app-1',
};

test('缺必填项时报出缺失的键名，而不是笼统的"配置错误"', () => {
  assert.throws(
    () => resolveConfig({ ksoBaseUrl: 'http://kso.example.com' }),
    (err) => {
      assert.equal(err.code, 'DOCS_CONFIG_INCOMPLETE');
      // CS 下线后没有下发方：站点与应用 ID 缺一个都装配不了，必须一起报出来。
      assert.deepEqual(err.detail.missing, ['appId']);
      return true;
    },
  );
  assert.throws(
    () => resolveConfig({}),
    (err) => {
      assert.deepEqual(err.detail.missing, ['ksoBaseUrl', 'appId']);
      return true;
    },
  );
});

test('只给 csBaseUrl 不再算合法配置：CS 已移除，缺的仍是那两项', () => {
  // 老部署升级后补丁层里还会留着这个键。报错要指向"该删什么"，而不是"未知配置项"。
  assert.throws(
    () => resolveConfig({ csBaseUrl: 'http://203.0.113.10:8443' }),
    (err) => {
      assert.equal(err.code, 'DOCS_CONFIG_INVALID');
      assert.match(err.message, /csBaseUrl 已移除/u);
      return true;
    },
  );
});

test('配置里出现 appKey 必须被拒：它会随 profile 与 --dump-config 明文外泄', () => {
  const verdict = validateConfig({ ...BASE, appKey: 'unit-key-abc' });
  assert.ok(verdict.issues);
  assert.match(verdict.issues[0].message, /docs_dev_app_key|docs_office_app_key/u);
  assert.throws(
    () => resolveConfig({ ...BASE, appKey: 'unit-key-abc' }),
    (err) => err.code === 'DOCS_CONFIG_INVALID',
  );
});

test('ksoBaseUrl 带 /openapi 时启动即失败——它会让每个工具 404，而 404 的文案是"文档不存在"', () => {
  assert.throws(
    () => resolveConfig({ ...BASE, ksoBaseUrl: 'http://kso.example.com/openapi' }),
    (err) => {
      assert.equal(err.code, 'DOCS_CONFIG_INVALID');
      assert.match(err.message, /openapi/u);
      return true;
    },
  );
});

test('尾斜杠被规范化，不让一个斜杠决定插件能不能启动', () => {
  const cfg = resolveConfig({ ...BASE, ksoBaseUrl: 'http://kso.example.com///' });
  assert.equal(cfg.ksoBaseUrl, 'http://kso.example.com');
});

test('redirectUri 与 loopbackPort 不一致时报错——这两个是同一件事的两半', () => {
  const verdict = validateConfig({ ...BASE, loopbackPort: 17891 });
  assert.ok(verdict.issues);
  assert.match(verdict.issues[0].message, /17890/u);
});

test('redirectUri 末尾带斜杠被拒：必须与后台登记值逐字符一致', () => {
  const verdict = validateConfig({ ...BASE, redirectUri: 'http://127.0.0.1:17890/callback/' });
  assert.ok(verdict.issues);
  assert.match(verdict.issues[0].message, /斜杠/u);
});

test('未知配置项报错而非静默忽略：拼错键名会让插件连到默认环境', () => {
  const verdict = validateConfig({ ...BASE, ksoBaseURL: 'http://x' });
  assert.ok(verdict.issues);
  assert.equal(verdict.issues[0].path[0], 'ksoBaseURL');
});

test('credentialRefs.appKey 必须是合法引用名；csToken 已移除', () => {
  const bad = validateConfig({ ...BASE, credentialRefs: { appKey: '1-BAD-NAME' } });
  assert.ok(bad.issues);
  const good = resolveConfig({ ...BASE, credentialRefs: { appKey: 'docs_appKey' } });
  assert.equal(good.credentialRefs.appKey, 'docs_appKey');
  const removed = validateConfig({ ...BASE, credentialRefs: { csToken: 'DOCS_CS_TOKEN' } });
  assert.ok(removed.issues);
  assert.match(removed.issues[0].message, /csToken 已移除/u);
});

test('默认值成型：端口、回环、scope、超时、签名缓存、密钥引用名', () => {
  const cfg = resolveConfig(BASE);
  assert.equal(cfg.redirectUri, DEFAULT_REDIRECT_URI);
  assert.equal(cfg.loopbackPort, 17890);
  assert.equal(cfg.httpTimeoutMs, 15000);
  // 数据面超时与控制面独立：默认 5 分钟，避免大文件在 15s 下必现超时
  assert.equal(cfg.transferTimeoutMs, 300000);
  assert.equal(cfg.signCacheTtlSeconds, 0);
  assert.deepEqual([...cfg.scopes], [...DEFAULT_SCOPES]);
  // 引用名可用企业配置覆盖（重命名密钥的部署），默认值是 docs_appKey
  assert.equal(cfg.credentialRefs.appKey, 'docs_appKey');
  // 密钥本身**不在**配置对象里：它只存在于凭据库
  assert.equal(Object.prototype.hasOwnProperty.call(cfg, 'appKey'), false);
  assert.ok(Object.isFrozen(cfg));
});

test('默认 scope 含 drive.readwrite：缺它时 /v7/drives 403，症状是"授权成功但账号空白"', () => {
  const cfg = resolveConfig(BASE);
  assert.equal(cfg.scopes.includes('kso.drive.readwrite'), true);
  // read 也保留：文件列表接口标的是 kso.drive.read，服务端按字符串匹配，不能假定 readwrite 是超集
  assert.equal(cfg.scopes.includes('kso.drive.read'), true);
  assert.equal(cfg.scopes.includes('kso.file.search'), true);
});

test('apiPrefix 默认 /openapi：私有化路径是「配置域名 + /openapi + /v7/...」', () => {
  const cfg = resolveConfig({ ...BASE });
  assert.equal(cfg.apiPrefix, '/openapi');
});

test('apiPrefix 允许显式空串：公有云的域名本身是 openapi.wps.cn，路径里没有这一段', () => {
  const cfg = resolveConfig({ ...BASE, ksoBaseUrl: 'https://openapi.wps.cn', apiPrefix: '' });
  assert.equal(cfg.apiPrefix, '');
});

test('apiPrefix 写错形状时报错，而不是拼出一个 404 的地址', () => {
  for (const bad of ['openapi', '/openapi/']) {
    const verdict = validateConfig({ ...BASE, apiPrefix: bad });
    assert.ok(verdict.issues, `应拒绝 ${bad}`);
  }
});

test('testAppKey 已移除：密钥不得写进配置或插件包', () => {
  const verdict = validateConfig({ ...BASE, testAppKey: 'unit-key-embed' });
  assert.ok(verdict.issues);
  assert.match(verdict.issues[0].message, /testAppKey 已移除/u);
  assert.throws(() => resolveConfig({ ...BASE, testAppKey: 'unit-key-embed' }), (err) => err.code === 'DOCS_CONFIG_INVALID');
});

test('dev/office 分组按网络选站点与应用，并从路径推导出凭据引用', () => {
  const grouped = {
    dev: { ksoBaseUrl: 'http://dev.kso.example.com', appId: 'dev-app' },
    office: { ksoBaseUrl: 'https://office.kso.example.com', appId: 'office-app' },
  };
  const dev = resolveConfig(grouped, { zone: 'dev' });
  assert.equal(dev.ksoBaseUrl, 'http://dev.kso.example.com');
  assert.equal(dev.appId, 'dev-app');
  assert.equal(dev.credentialRefs.appKey, 'docs_dev_app_key');
  assert.equal(dev.network, 'dev');
  const office = resolveConfig(grouped, { zone: 'office' });
  assert.equal(office.ksoBaseUrl, 'https://office.kso.example.com');
  assert.equal(office.appId, 'office-app');
  assert.equal(office.credentialRefs.appKey, 'docs_office_app_key');
  assert.equal(office.network, 'office');
  assert.throws(() => resolveConfig(grouped, { zone: null }), (err) => err.code === 'DOCS_NETWORK_ZONE_UNKNOWN');
  assert.throws(() => resolveConfig(grouped, { zone: 'intranet' }), (err) => err.code === 'DOCS_NETWORK_ZONE_UNKNOWN');
});

test('分组缺少当前网络的键时报 DOCS_CONFIG_INCOMPLETE，不回落到扁平键', () => {
  assert.throws(
    () => resolveConfig({ ...BASE, dev: { ksoBaseUrl: 'http://dev.kso.example.com' } }, { zone: 'dev' }),
    (err) => err.code === 'DOCS_CONFIG_INCOMPLETE' && err.detail.missing.includes('dev.appId'),
  );
  assert.throws(
    () => resolveConfig({ dev: { ksoBaseUrl: 'http://dev.kso.example.com', appId: 'dev-app' } }, { zone: 'office' }),
    (err) => err.code === 'DOCS_CONFIG_INCOMPLETE'
      && err.detail.missing.includes('office.ksoBaseUrl') && err.detail.missing.includes('office.appId'),
  );
  // 扁平的本地站点不能在企业分组模式下替代某个网络的站点。
  assert.throws(
    () => resolveConfig({ ...BASE, dev: { ksoBaseUrl: 'http://dev.kso.example.com', appId: 'dev-app' } }, { zone: 'office' }),
    (err) => err.code === 'DOCS_CONFIG_INCOMPLETE',
  );
});

test('credentialRefs 只用于本地单站点模式，分组模式下拒绝，避免与随包引用错位', () => {
  assert.throws(
    () => resolveConfig({
      dev: { ksoBaseUrl: 'http://dev.kso.example.com', appId: 'dev-app' },
      credentialRefs: { appKey: 'custom_ref' },
    }, { zone: 'dev' }),
    (err) => err.code === 'DOCS_CONFIG_INVALID' && /credentialRefs/u.test(err.message),
  );
});

test('企业命名空间形状只接受 dev/office 分组；行配置仍保留扁平的本地项', () => {
  const checked = validateEnterpriseConfig({
    dev: { ksoBaseUrl: 'http://dev.kso.example.com', appId: 'dev-app' },
    office: { ksoBaseUrl: 'https://office.kso.example.com', appId: 'office-app' },
  });
  assert.equal(checked.issues, undefined);
  assert.ok(validateEnterpriseConfig({ ksoBaseUrl: 'http://kso.example.com' }).issues);
  assert.ok(validateEnterpriseConfig({ dev: { ksoBaseUrl: 'http://dev.kso.example.com', appId: 'dev-app', scopes: ['x'] } }).issues);
  const merged = mergeConfig(
    { dev: { ksoBaseUrl: 'http://dev.kso.example.com', appId: 'dev-app' } },
    { dev: { appId: 'dev-row-app' }, scopes: ['kso.file.read'] },
  );
  assert.equal(merged.dev.ksoBaseUrl, 'http://dev.kso.example.com');
  assert.equal(merged.dev.appId, 'dev-row-app');
  assert.deepEqual(merged.scopes, ['kso.file.read']);
  const config = resolveConfig(merged, { zone: 'dev' });
  assert.equal(config.appId, 'dev-row-app');
  assert.deepEqual([...config.scopes], ['kso.file.read']);
  assert.equal(config.uploadMaxBytes, 100 * 1024 * 1024);
  // 显式配置必须原样透传（历史上这里曾漏传，导致 uploadMaxBytes 永远退回默认值）。
  assert.equal(resolveConfig({ ...BASE, uploadMaxBytes: 2048 }).uploadMaxBytes, 2048);
});

test('transferTimeoutMs：正整数校验，显式配置原样透传', () => {
  assert.equal(resolveConfig({ ...BASE, transferTimeoutMs: 60000 }).transferTimeoutMs, 60000);
  for (const bad of [0, -1, 1.5, 'abc']) {
    const verdict = validateConfig({ ...BASE, transferTimeoutMs: bad });
    assert.ok(verdict.issues, `应拒绝 transferTimeoutMs=${bad}`);
    assert.equal(verdict.issues[0].path[0], 'transferTimeoutMs');
  }
  // 分组模式下同样透传（运行参数不随分组，走顶层）
  const grouped = {
    dev: { ksoBaseUrl: 'http://dev.kso.example.com', appId: 'dev-app' },
    transferTimeoutMs: 120000,
  };
  assert.equal(resolveConfig(grouped, { zone: 'dev' }).transferTimeoutMs, 120000);
});
