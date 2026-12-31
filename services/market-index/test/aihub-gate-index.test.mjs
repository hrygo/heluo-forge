import assert from 'node:assert/strict';
import test from 'node:test';

import { auditIndexBytes, MAX_INDEX_BYTES } from '../lib/gate-index.mjs';

const enc = (obj) => new TextEncoder().encode(typeof obj === 'string' ? obj : JSON.stringify(obj));

const REGISTRY_HTTPS = 'https://artifactory.corp.example/artifactory/api/npm/';
const REGISTRY_HTTP = 'http://artifactory.corp.example/artifactory/api/npm/';

const baseIndex = (pluginOverrides = {}, versionOverrides = {}, rootOverrides = {}) => ({
  format: 1,
  title: { en: 'Enterprise Plugins', zh: '企业插件' },
  description: { en: 'Curated by AIHUB', zh: '由 AIHUB 维护' },
  plugins: [
    {
      name: '@heluo/demo',
      title: { en: 'Demo', zh: '示例' },
      description: { en: 'Demo plugin', zh: '示例插件' },
      homepage: 'https://aihub.corp.example/plugins/demo',
      icon: 'data:image/png;base64,AAAA',
      versions: [
        {
          version: '2.0.0',
          publishTimestamp: 1760000000,
          source: { type: 'npm', registry: REGISTRY_HTTPS },
          engines: { dsh: '>=0.3.0-rc.2' },
          ...versionOverrides,
        },
      ],
      ...pluginOverrides,
    },
  ],
  ...rootOverrides,
});

const codes = (findings, severity) => findings
  .filter((item) => (severity ? item.severity === severity : true))
  .map((item) => item.code);

test('合法严格企业索引通过且无 error/warning', () => {
  const findings = auditIndexBytes(enc(baseIndex()), {
    file: 'plugin-index.json',
    base: 'https://aihub.corp.example/plugin-index.json',
    allowedRegistries: [REGISTRY_HTTPS],
    allowedIconHosts: ['aihub.corp.example'],
    allowedHomepageHosts: ['aihub.corp.example'],
  });
  assert.deepEqual(findings, []);
});

test('字节入口拒绝超 2 MiB、UTF-8 BOM 与非法 UTF-8/JSON', () => {
  const huge = new Uint8Array(MAX_INDEX_BYTES + 1);
  assert.deepEqual(codes(auditIndexBytes(huge, { allowedRegistries: [REGISTRY_HTTPS] })), ['INDEX_TOO_LARGE']);

  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc(baseIndex())]);
  assert.deepEqual(codes(auditIndexBytes(bom, { allowedRegistries: [REGISTRY_HTTPS] })), ['INDEX_BOM_FORBIDDEN']);

  const badUtf8 = new Uint8Array([0xc3, 0x28]);
  assert.deepEqual(codes(auditIndexBytes(badUtf8, { allowedRegistries: [REGISTRY_HTTPS] })), ['INDEX_INVALID_JSON']);

  assert.deepEqual(codes(auditIndexBytes(enc('{broken'), { allowedRegistries: [REGISTRY_HTTPS] })), ['INDEX_INVALID_JSON']);
});

test('严格模式一次收集多条违规：prerelease、非降序、缺 registry、repository 与缺 description', () => {
  const doc = baseIndex(
    {
      description: '   ',
      repository: { url: 'https://git.corp.example/team/demo' },
      versions: [
        { version: '1.0.0', publishTimestamp: 1, source: { type: 'npm' } },
        { version: '1.1.0-rc.1-hotfix', publishTimestamp: 2, source: { type: 'npm', registry: REGISTRY_HTTPS } },
        { version: '1.1.0-rc.1-hotfix', publishTimestamp: 3, source: { type: 'npm', registry: REGISTRY_HTTPS } },
      ],
    },
  );
  const found = codes(auditIndexBytes(enc(doc), { allowedRegistries: [REGISTRY_HTTPS] }), 'error');
  assert.ok(found.includes('INDEX_MISSING_PLUGIN_DESCRIPTION'));
  assert.ok(found.includes('INDEX_REPOSITORY_FORBIDDEN'));
  assert.ok(found.includes('INDEX_REGISTRY_MISSING'));
  assert.ok(found.includes('INDEX_PRERELEASE_FORBIDDEN'));
  assert.ok(found.includes('INDEX_VERSIONS_NOT_DESCENDING'));
  assert.ok(found.includes('INDEX_DUPLICATE_VERSION'));
});

test('registry 支持 http 与 https 白名单并防止前缀/子域仿冒', () => {
  const httpOk = auditIndexBytes(enc(baseIndex({}, { source: { type: 'npm', registry: REGISTRY_HTTP } })), {
    allowedRegistries: [REGISTRY_HTTP],
  });
  assert.deepEqual(codes(httpOk, 'error'), []);

  for (const evil of [
    'https://artifactory.corp.example.evil.com/artifactory/api/npm/',
    'https://artifactory.corp.example/artifactory/api/npm-evil/',
    ['https://user:pass', '@artifactory.corp.example/artifactory/api/npm/'].join(''),
    'https://artifactory.corp.example/artifactory/api/npm/?token=abc',
    'https://artifactory.corp.example/artifactory/api/npm/#frag',
  ]) {
    const res = auditIndexBytes(enc(baseIndex({}, { source: { type: 'npm', registry: evil } })), {
      allowedRegistries: [REGISTRY_HTTPS],
    });
    assert.ok(codes(res, 'error').includes('INDEX_REGISTRY_NOT_ALLOWED'), `expected reject for ${evil}`);
  }
});

test('icon 对齐 DSH 0.3.0-rc.2：data:、https 白名单与严格同源 http 白名单放行，跨源/无 base 阻断', () => {
  const httpBase = 'http://aihub.corp.example:8080/plugin-index.json';
  const httpsBase = 'https://aihub.corp.example/plugin-index.json';

  // 同源 http icon + 命中 icon host allowlist -> 放行
  assert.deepEqual(
    codes(auditIndexBytes(enc(baseIndex({ icon: 'http://aihub.corp.example:8080/icons/a.png' })), {
      base: httpBase,
      allowedRegistries: [REGISTRY_HTTPS],
      allowedIconHosts: ['aihub.corp.example'],
    }), 'error'),
    [],
  );

  // 相对路径在 http base 下解析为同源 http -> 放行
  assert.deepEqual(
    codes(auditIndexBytes(enc(baseIndex({ icon: './icons/a.png' })), {
      base: httpBase,
      allowedRegistries: [REGISTRY_HTTPS],
      allowedIconHosts: ['aihub.corp.example'],
    }), 'error'),
    [],
  );

  // 同源 http icon 但未传 icon host allowlist -> INDEX_ICON_HOST_NOT_ALLOWED
  assert.deepEqual(
    codes(auditIndexBytes(enc(baseIndex({ icon: 'http://aihub.corp.example:8080/icons/a.png' })), {
      base: httpBase,
      allowedRegistries: [REGISTRY_HTTPS],
    }), 'error'),
    ['INDEX_ICON_HOST_NOT_ALLOWED'],
  );

  // 跨源 http icon（不同主机或不同端口）-> INDEX_ICON_INVALID
  for (const badIcon of [
    'http://other.corp.example/icons/a.png',
    'http://aihub.corp.example:9090/icons/a.png',
  ]) {
    assert.deepEqual(
      codes(auditIndexBytes(enc(baseIndex({ icon: badIcon })), {
        base: httpBase,
        allowedRegistries: [REGISTRY_HTTPS],
        allowedIconHosts: ['other.corp.example', 'aihub.corp.example'],
      }), 'error'),
      ['INDEX_ICON_INVALID'],
    );
  }

  // https base 下的 http icon -> INDEX_ICON_INVALID
  assert.deepEqual(
    codes(auditIndexBytes(enc(baseIndex({ icon: 'http://aihub.corp.example/icons/a.png' })), {
      base: httpsBase,
      allowedRegistries: [REGISTRY_HTTPS],
      allowedIconHosts: ['aihub.corp.example'],
    }), 'error'),
    ['INDEX_ICON_INVALID'],
  );

  // 省略 --base 时的相对路径或 http icon -> INDEX_ICON_INVALID
  for (const icon of ['./icons/a.png', 'http://aihub.corp.example/icons/a.png']) {
    assert.deepEqual(
      codes(auditIndexBytes(enc(baseIndex({ icon })), {
        allowedRegistries: [REGISTRY_HTTPS],
        allowedIconHosts: ['aihub.corp.example'],
      }), 'error'),
      ['INDEX_ICON_INVALID'],
    );
  }

  // 外链 https icon 缺 allowlist -> INDEX_ICON_HOST_NOT_ALLOWED
  assert.deepEqual(
    codes(auditIndexBytes(enc(baseIndex({ icon: 'https://cdn.corp.example/a.png' })), {
      allowedRegistries: [REGISTRY_HTTPS],
    }), 'error'),
    ['INDEX_ICON_HOST_NOT_ALLOWED'],
  );

  // 外链 https icon 含凭据 -> INDEX_ICON_INVALID
  assert.deepEqual(
    codes(auditIndexBytes(enc(baseIndex({ icon: ['https://u:p', '@cdn.corp.example/a.png'].join('') })), {
      allowedRegistries: [REGISTRY_HTTPS],
      allowedIconHosts: ['cdn.corp.example'],
    }), 'error'),
    ['INDEX_ICON_INVALID'],
  );
});

test('homepage 同时支持 http/https 白名单并拒绝非 http(s) 与凭据；缺失展示字段与未知字段产出 warning', () => {
  assert.deepEqual(
    codes(auditIndexBytes(enc(baseIndex({ homepage: 'http://aihub.corp.example/doc' })), {
      allowedRegistries: [REGISTRY_HTTPS],
      allowedHomepageHosts: ['aihub.corp.example'],
    }), 'error'),
    [],
  );

  assert.deepEqual(
    codes(auditIndexBytes(enc(baseIndex({ homepage: 'https://external.example/doc' })), {
      allowedRegistries: [REGISTRY_HTTPS],
      allowedHomepageHosts: ['aihub.corp.example'],
    }), 'error'),
    ['INDEX_HOMEPAGE_HOST_NOT_ALLOWED'],
  );

  assert.deepEqual(
    codes(auditIndexBytes(enc(baseIndex({ homepage: 'javascript:alert(1)' })), {
      allowedRegistries: [REGISTRY_HTTPS],
    }), 'error'),
    ['INDEX_HOMEPAGE_HOST_NOT_ALLOWED'],
  );

  const warnings = codes(auditIndexBytes(enc({
    format: 1,
    title: { en: 'M' },
    policyRevision: 'v1',
    plugins: [
      {
        name: '@heluo/demo',
        description: 'ok',
        extraPluginKey: 1,
        versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'npm', registry: REGISTRY_HTTPS }, extraVer: 1 }],
      },
    ],
  }), { allowedRegistries: [REGISTRY_HTTPS] }), 'warning');

  assert.ok(warnings.includes('INDEX_MISSING_DESCRIPTION'));
  assert.ok(warnings.includes('INDEX_MISSING_HOMEPAGE'));
  assert.ok(warnings.includes('INDEX_MISSING_ICON'));
  assert.ok(warnings.includes('INDEX_UNKNOWN_FIELD'));
});
