/**
 * 签名器的行为钉点。CS 下线后只剩本地一条路，所以这里钉的换成四件事：
 *
 *   1. **零网络**：签名一次不发请求，算出的头与 `kso-sign` 逐字节一致；
 *   2. **缺密钥就说出来**：`DOCS_KEY_MISSING`，不再静默降级到"别人代签"；
 *   3. **每次现取**：密钥轮换后下一次签名立即换成新值（P11 末条）；
 *   4. 缓存只影响"算几次"，不影响"算出什么"。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { createSigner } from '../src/signer.mjs';
import { sign as ksoSign } from '../src/kso-sign.mjs';

const URI = '/v7/drives?allotee_type=user&page_size=100';

/** 可变的密钥来源：模拟凭据库按引用现取。 */
function keySource(initial = 'unit-key-local') {
  let value = initial;
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    set(next) {
      value = next;
    },
    async get() {
      reads += 1;
      return value;
    },
  };
}

test('本地签名：一次网络都不发，且与 kso-sign 逐字节一致', async () => {
  const keys = keySource();
  const signer = createSigner({ appId: 'AKlocal', resolveAppKey: () => keys.get() });

  const headers = await signer.headersFor({ method: 'GET', uri: URI });

  assert.equal(signer.mode, 'local');
  assert.match(headers['X-Kso-Authorization'], /^KSO-1 AKlocal:[0-9a-f]{64}$/u);
  assert.match(headers['X-Kso-Date'], /GMT$/u);

  const expected = ksoSign({
    appId: 'AKlocal',
    appKey: 'unit-key-local',
    method: 'GET',
    uri: URI,
    date: headers['X-Kso-Date'],
  });
  assert.equal(headers['X-Kso-Authorization'], expected.header);
});

test('缺密钥：报 DOCS_KEY_MISSING，且不产出签名头', async () => {
  const signer = createSigner({ appId: 'AKlocal', resolveAppKey: async () => '' });

  await assert.rejects(
    () => signer.headersFor({ method: 'GET', uri: URI }),
    (err) => {
      assert.equal(err.code, 'DOCS_KEY_MISSING');
      assert.equal(err.reason, 'KEY_MISSING');
      // 文案必须指向"下一步做什么"，否则用户会去查网络
      assert.match(err.message, /员工包/u);
      assert.match(err.message, /凭据库/u);
      return true;
    },
  );
});

test('缺 appId：报 DOCS_CONFIG_INCOMPLETE，不拿密钥硬签', async () => {
  const signer = createSigner({ appId: null, resolveAppKey: async () => 'sk' });

  await assert.rejects(
    () => signer.headersFor({ method: 'GET', uri: URI }),
    (err) => {
      assert.equal(err.code, 'DOCS_CONFIG_INCOMPLETE');
      assert.deepEqual(err.detail?.missing, ['appId']);
      return true;
    },
  );
});

test('缓存命中时不再取密钥也不再签名，但返回的头与首次一致', async () => {
  const keys = keySource();
  const signer = createSigner({ appId: 'AK', resolveAppKey: () => keys.get(), ttlSeconds: 60 });

  const first = await signer.headersFor({ method: 'GET', uri: URI });
  const second = await signer.headersFor({ method: 'GET', uri: URI });

  assert.equal(keys.reads, 1, 'TTL 内同一个 uri 只该取一次密钥');
  assert.deepEqual(second, first);
});

test('ttl=0 时不缓存：每个请求都重新取密钥并重签（Kso-Date 容差未验前的默认）', async () => {
  const keys = keySource();
  const signer = createSigner({ appId: 'AK', resolveAppKey: () => keys.get() });

  await signer.headersFor({ method: 'GET', uri: URI });
  await signer.headersFor({ method: 'GET', uri: URI });

  assert.equal(keys.reads, 2);
});

/*
 * 轮换：这是"密钥走凭据库、每用现取"唯一能自证的地方。
 * 若哪天有人把它改成装配时读一次存起来，这条会立刻失败。
 */
test('密钥轮换后，下一次签名用新密钥（不在启动时缓存）', async () => {
  const keys = keySource('unit-key-old');
  const signer = createSigner({ appId: 'AK', resolveAppKey: () => keys.get() });

  const before = await signer.headersFor({ method: 'GET', uri: URI });
  keys.set('unit-key-new');
  const after = await signer.headersFor({ method: 'GET', uri: URI });

  const expectedOld = ksoSign({
    appId: 'AK', appKey: 'unit-key-old', method: 'GET', uri: URI, date: before['X-Kso-Date'],
  });
  const expectedNew = ksoSign({
    appId: 'AK', appKey: 'unit-key-new', method: 'GET', uri: URI, date: after['X-Kso-Date'],
  });
  assert.equal(before['X-Kso-Authorization'], expectedOld.header);
  assert.equal(after['X-Kso-Authorization'], expectedNew.header);
  assert.notEqual(before['X-Kso-Authorization'], after['X-Kso-Authorization']);
});

// 写动作（上传三段式）带 JSON body。签名若不含摘要，服务端算出的摘要对不上，
// 表现是"签名头格式完全正确但校验失败"——最难自查的一类。
test('带 body：把 body 摘要算进待签串', async () => {
  const signer = createSigner({ appId: 'AKlocal', resolveAppKey: async () => 'unit-key-local' });
  const uri = '/v7/drives/d1/files/0/request_upload';
  const body = JSON.stringify({ name: 'a.docx', size: 5 });

  const headers = await signer.headersFor({
    method: 'POST', uri, body, contentType: 'application/json',
  });

  const expected = ksoSign({
    appId: 'AKlocal',
    appKey: 'unit-key-local',
    method: 'POST',
    uri,
    contentType: 'application/json',
    date: headers['X-Kso-Date'],
    body,
  });
  const withoutBody = ksoSign({
    appId: 'AKlocal', appKey: 'unit-key-local', method: 'POST', uri, contentType: 'application/json', date: headers['X-Kso-Date'],
  });
  assert.equal(headers['X-Kso-Authorization'], expected.header);
  assert.notEqual(expected.header, withoutBody.header, 'body 没参与签名就等于没签');
});

test('bodySha256 与 body 两条入口等价：给摘要和给原文签出同一串', () => {
  const base = { appId: 'AK', appKey: 'sk', method: 'POST', uri: '/v7/x', contentType: 'application/json', date: 'Wed, 02 Dec 2026 07:49:21 GMT' };
  const body = '{"a":1}';
  const viaBody = ksoSign({ ...base, body });
  const viaDigest = ksoSign({ ...base, bodySha256: createHash('sha256').update(body).digest('hex') });
  assert.equal(viaBody.header, viaDigest.header);
});
