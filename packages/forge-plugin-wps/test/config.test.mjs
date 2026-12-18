import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveConfig, validateConfig, DEFAULT_REDIRECT_URI, DEFAULT_SCOPES } from '../src/config.mjs';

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
  assert.match(verdict.issues[0].message, /docs_appKey/u);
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

test('testAppKey 仅测试构建可选：不给时配置里没有该字段，给了才带出且不冒充 appKey', () => {
  const plain = resolveConfig(BASE);
  assert.equal(Object.prototype.hasOwnProperty.call(plain, 'testAppKey'), false);

  const testBuild = resolveConfig({ ...BASE, testAppKey: '  unit-key-embed  ' });
  assert.equal(testBuild.testAppKey, 'unit-key-embed');

  // 正式密钥键名仍必须被拒绝：测试字段不能变成绕过凭据库的后门。
  const verdict = validateConfig({ ...BASE, appKey: 'unit-key-abc' });
  assert.ok(verdict.issues);
});
