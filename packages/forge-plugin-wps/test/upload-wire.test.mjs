/**
 * 上传三段式的**线上形状**。
 *
 * 这一组用例对应官方《文件传输》三篇文档（request-upload-info / upload-file /
 * submit-upload）。早期实现按"流程推断"字段，四处都错，而且每一处都只在真机上才炸：
 *
 *   - `store_request.headers` 是 `[{name,value}]` 数组 → 按对象读等于全丢，投递 403；
 *   - `store_request.method` 可能是 `WPS3 POST` → 直接丢给 fetch 会抛 TypeError；
 *   - `data.id` 是**上传标识**，不是文件 id → commit 找不到要提交的那次上传；
 *   - `commit_upload` 的 body 是 `{id, store_response}` → 传 `{name,size,file_id}` 全落空。
 *
 * 所以这里不复用工具层的假客户端：直接打桩 fetch，把「发出去的 body」和「收回来的
 * 解析结果」两头都钉住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { createKsoClient } from '../src/kso-client.mjs';

function makeClient() {
  return createKsoClient({
    config: { ksoBaseUrl: 'http://kso.example.com', httpTimeoutMs: 1000 },
    broker: { getAccessToken: async () => ({ accessToken: 'at-1' }) },
    signer: { headersFor: async () => ({ 'X-Kso-Date': 'd', 'X-Kso-Authorization': 'KSO-1 ak:sig' }) },
  });
}

/** 把全局 fetch 换成一次性桩；handler 返回 Response，calls 记录每次的 url/init。 */
async function withFetch(handler, run) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init, calls.length);
  };
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = original;
  }
}

const jsonResponse = (body) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { 'content-type': 'application/json' },
});

/** 官方响应示例的忠实复刻（含真实的数组形态与 WPS3 POST）。 */
const OFFICIAL_REQUEST_UPLOAD = {
  code: 0,
  data: {
    id: 'up-9',
    store_request: {
      method: 'WPS3 POST',
      url: 'http://store.example.com/upload/abc',
      headers: [
        { name: 'Content-Type', value: '' },
        { name: 'Authorization', value: 'AWS4-HMAC-SHA256 Credential=test' },
        { name: 'X-Amz-Date', value: '20261210T000000Z' },
      ],
      body_params: [],
    },
    store_response_keys: { header_keys: ['X-Wps3-Info-Token'], body_keys: [] },
  },
};

test('request_upload：headers 是数组，要能转成可直接用的头对象', async () => {
  const client = makeClient();
  await withFetch(() => jsonResponse(OFFICIAL_REQUEST_UPLOAD), async () => {
    const info = await client.requestUpload({ driveId: 'd1', parentId: '0', name: 'a.docx', size: 5 });
    // 按对象读会得到 null —— 那就是「投递 403，日志里却看不出解析问题」的来源。
    assert.equal(info.headers.Authorization, 'AWS4-HMAC-SHA256 Credential=test');
    assert.equal(info.headers['X-Amz-Date'], '20261210T000000Z');
    assert.equal(info.url, 'http://store.example.com/upload/abc');
  });
});

test('request_upload：WPS3 POST 不含空格地归一成 POST（否则 fetch 抛 TypeError）', async () => {
  const client = makeClient();
  await withFetch(() => jsonResponse(OFFICIAL_REQUEST_UPLOAD), async () => {
    const info = await client.requestUpload({ driveId: 'd1', name: 'a.docx', size: 5 });
    assert.equal(info.method, 'POST');
  });
});

test('request_upload：body_params 为空数组时按裸 body 投递，不造空表单', async () => {
  const client = makeClient();
  await withFetch(() => jsonResponse(OFFICIAL_REQUEST_UPLOAD), async () => {
    const info = await client.requestUpload({ driveId: 'd1', name: 'a.docx', size: 5 });
    assert.equal(info.fields, null);
  });
});

test('request_upload：data.id 是上传标识，要单独拿到（不是文件 id）', async () => {
  const client = makeClient();
  await withFetch(() => jsonResponse(OFFICIAL_REQUEST_UPLOAD), async () => {
    const info = await client.requestUpload({ driveId: 'd1', name: 'a.docx', size: 5 });
    assert.equal(info.uploadId, 'up-9');
    assert.deepEqual(info.responseKeys.headerKeys, ['X-Wps3-Info-Token']);
  });
});

test('request_upload：普通新建只带 name 与 size，不多塞字段', async () => {
  const client = makeClient();
  await withFetch(() => jsonResponse(OFFICIAL_REQUEST_UPLOAD), async (calls) => {
    await client.requestUpload({ driveId: 'd1', name: 'a.docx', size: 5 });
    assert.equal(
      calls[0].url,
      'http://kso.example.com/openapi/v7/drives/d1/files/0/request_upload',
    );
    assert.deepEqual(JSON.parse(calls[0].init.body), { name: 'a.docx', size: 5 });
  });
});

test('request_upload：覆盖走官方 file_id + on_name_conflict，hashes 走 sha256', async () => {
  const client = makeClient();
  await withFetch(() => jsonResponse(OFFICIAL_REQUEST_UPLOAD), async (calls) => {
    await client.requestUpload({
      driveId: 'd1',
      parentId: 'f-parent',
      name: 'a.docx',
      size: 5,
      onNameConflict: 'overwrite',
      updateFileId: 'f-old',
      sha256: 'deadbeef',
    });
    const sent = JSON.parse(calls[0].init.body);
    assert.equal(sent.file_id, 'f-old');
    assert.equal(sent.on_name_conflict, 'overwrite');
    assert.deepEqual(sent.hashes, [{ sum: 'deadbeef', type: 'sha256' }]);
  });
});

test('投递实体文件：带 store_request 的头、动词归一，并从响应头取回传凭据', async () => {
  const client = makeClient();
  await withFetch(
    () => new Response('', { status: 200, headers: { 'X-Wps3-Info-Token': 'tok-9', etag: 'e9' } }),
    async (calls) => {
      const out = await client.putObject(
        { method: 'WPS3 POST', url: 'http://store.example.com/upload/abc', headers: { Authorization: 'AWS4-HMAC-SHA256 Credential=test' }, fields: null },
        Buffer.from('hello'),
        { contentType: 'text/plain', fileName: 'a.docx', responseKeys: { headerKeys: ['X-Wps3-Info-Token'] } },
      );
      assert.equal(calls[0].init.method, 'POST');
      assert.equal(calls[0].init.headers.Authorization, 'AWS4-HMAC-SHA256 Credential=test');
      // 回传凭据是第三步的必需品，拿不到就提交不了。
      assert.deepEqual(out.storeResponse, [{ name: 'X-Wps3-Info-Token', value: 'tok-9' }]);
      assert.equal(out.etag, 'e9');
    },
  );
});

test('投递实体文件：实例没签发回传字段时不抛错，但要给出空值让上层判断', async () => {
  const client = makeClient();
  await withFetch(() => new Response('', { status: 200 }), async () => {
    const out = await client.putObject(
      { method: 'PUT', url: 'http://store.example.com/upload/abc', headers: {}, fields: null },
      Buffer.from('hello'),
      { contentType: 'text/plain', fileName: 'a.docx', responseKeys: { headerKeys: ['X-Wps3-Info-Token'] } },
    );
    // 投递本身成功了，硬抛会把一次成功判成失败；空数组交给上层决定怎么说。
    assert.deepEqual(out.storeResponse, []);
    assert.equal(out.status, 200);
  });
});

test('commit_upload：body 只有 id 与 store_response，且回传值原样带上', async () => {
  const client = makeClient();
  await withFetch(
    () => jsonResponse({ code: 0, data: { id: 'f9', name: 'a.docx', version: 1 } }),
    async (calls) => {
      const out = await client.commitUpload({
        driveId: 'd1',
        parentId: '0',
        uploadId: 'up-9',
        storeResponse: [{ name: 'X-Wps3-Info-Token', value: 'tok-9' }],
      });
      assert.equal(
        calls[0].url,
        'http://kso.example.com/openapi/v7/drives/d1/files/0/commit_upload',
      );
      assert.deepEqual(JSON.parse(calls[0].init.body), {
        id: 'up-9',
        store_response: [{ name: 'X-Wps3-Info-Token', value: 'tok-9' }],
      });
      // 响应里的 id 才是文件 id。
      assert.equal(out.fileId, 'f9');
    },
  );
});

test('commit_upload：缺上传标识时直接报错，不发一个注定失败的请求', async () => {
  const client = makeClient();
  await withFetch(() => jsonResponse({ code: 0, data: {} }), async (calls) => {
    await assert.rejects(
      () => client.commitUpload({ driveId: 'd1', parentId: '0', uploadId: '' }),
      (err) => err.code === 'DOCS_UPLOAD_UNSUPPORTED',
    );
    assert.equal(calls.length, 0);
  });
});
