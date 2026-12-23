import test from 'node:test';
import assert from 'node:assert/strict';

import { buildUri, createKsoClient, extractItems, extractTotal, extractCursor, normalizeItem } from '../src/kso-client.mjs';

test('fetchBytes：流式读取，超过 maxBytes 立即取消，不把整包读进内存再判', async () => {
  const original = globalThis.fetch;
  let cancelled = false;
  let pulled = 0;
  const chunk = new Uint8Array(8).fill(0x61);
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      if (pulled > 500) {
        controller.close();
        return;
      }
      controller.enqueue(chunk);
    },
    cancel() {
      cancelled = true;
    },
  });
  globalThis.fetch = async () => new Response(stream, { status: 200 });
  try {
    const client = createKsoClient({
      config: { ksoBaseUrl: 'http://kso.example.com', apiPrefix: '/openapi', httpTimeoutMs: 2000 },
      broker: {},
      signer: {},
    });
    await assert.rejects(
      () => client.fetchBytes('http://store.invalid/x', { maxBytes: 20 }),
      (err) => {
        assert.equal(err.code, 'DOCS_TOO_LARGE');
        return true;
      },
    );
    assert.equal(cancelled, true, '超限后必须取消底层流');
    assert.ok(pulled <= 8, `读到超限即应停止（实际拉取 ${pulled} 块）`);
  } finally {
    globalThis.fetch = original;
  }
});

test('空格编码成 %20 而不是 +：签名与发送共用同一串，服务端解析 '+' 是否当空格没有保证', () => {
  const uri = buildUri('/v7/files/search', { keyword: 'a b' });
  assert.equal(uri, '/v7/files/search?keyword=a%20b');
  assert.equal(uri.includes('+'), false);
});

test('空值参数被剔除，不在待签串里留下 keyword=', () => {
  const uri = buildUri('/v7/x', { a: '1', b: '', c: undefined, d: null });
  assert.equal(uri, '/v7/x?a=1');
});

test('query 顺序由调用方决定，保证同一请求每次签名一致', () => {
  assert.equal(buildUri('/p', { b: '2', a: '1' }), '/p?b=2&a=1');
});

test('items 直接给在顶层时能取到', () => {
  assert.deepEqual(extractItems({ items: [{ name: 'a' }] }), [{ name: 'a' }]);
});

test('items 被 data 包一层时能取到——这是"静默返回空列表"的典型来源', () => {
  assert.deepEqual(extractItems({ data: { items: [{ name: 'a' }] } }), [{ name: 'a' }]);
});

test('items 被 result 包一层、且字段叫 list 时也能取到', () => {
  assert.deepEqual(extractItems({ result: { list: [{ name: 'a' }] } }), [{ name: 'a' }]);
});

test('直接是数组时原样返回', () => {
  assert.deepEqual(extractItems([{ name: 'a' }]), [{ name: 'a' }]);
});

test('取不到时返回空数组而不是抛错：空列表有明确界面语义', () => {
  assert.deepEqual(extractItems({ nope: 1 }), []);
  assert.deepEqual(extractItems(null), []);
});

test('搜索结果的条目比 children 多包一层，要能剥出来', () => {
  const item = normalizeItem({ file: { id: 'f1', name: '周报.docx', size: 2048, mtime: '2026-11-30T10:00:00Z' } });
  assert.equal(item.id, 'f1');
  assert.equal(item.name, '周报.docx');
  assert.equal(item.size, 2048);
});

test('children 的扁平条目同样能解析', () => {
  const item = normalizeItem({ fileId: 'f2', fname: '目录', isDir: true });
  assert.equal(item.id, 'f2');
  assert.equal(item.name, '目录');
  assert.equal(item.isDir, true);
});

test('没有名字的条目被丢弃，不留一个空行卡片', () => {
  assert.equal(normalizeItem({ id: 'x' }), null);
  assert.equal(normalizeItem(null), null);
});

test('total 与 cursor 的兼容取值', () => {
  assert.equal(extractTotal({ total: 42 }, 0), 42);
  assert.equal(extractTotal({ data: { totalCount: 7 } }, 0), 7);
  assert.equal(extractTotal({}, 3), 3);
  assert.equal(extractCursor({ data: { nextCursor: 'abc' } }), 'abc');
  assert.equal(extractCursor({}), '');
});

test('link_url 是「获取子文件列表」的真实字段名，必须被认出来', () => {
  const item = normalizeItem({ id: 'f3', name: '周报.docx', size: 12, link_url: 'http://kso.example.com/v7/files/f3' });
  assert.equal(item.url, 'http://kso.example.com/v7/files/f3', '漏掉 link_url 时列表卡片永远没有可点开的链接');
});

test('link_url 的驼峰变体同样认', () => {
  assert.equal(normalizeItem({ name: 'a', linkUrl: 'http://x/1' }).url, 'http://x/1');
});

test('url 字段优先级：link_url 是官方字段，排在通用 url 之前', () => {
  // 顺序按文档定，不按"哪个先想到"定。`link_url` 是「获取子文件列表」实际返回的那个，
  // `url` 只是部分版本的别名——两者同时出现时以官方字段为准。
  assert.equal(normalizeItem({ name: 'a', url: 'http://u/1', link_url: 'http://l/1' }).url, 'http://l/1');
  assert.equal(normalizeItem({ name: 'a', url: 'http://u/1' }).url, 'http://u/1');
});

test('file_type 是文件夹判断的官方字段，漏认会让整个列表的目录点不进去', () => {
  assert.equal(normalizeItem({ id: 'd1', name: '项目', file_type: 'folder' }).isDir, true);
  assert.equal(normalizeItem({ id: 'f1', name: 'a.docx', file_type: 'file' }).isDir, false);
  // 旧版只有 type 时仍要能判断
  assert.equal(normalizeItem({ id: 'd2', name: 'b', type: 'folder' }).isDir, true);
});

test('主字段缺失、靠兜底命中时留痕：不报错，但要能在日志里看见', () => {
  const warns = [];
  const item = normalizeItem({ name: 'a', type: 'folder' }, (event, fields) => warns.push({ event, fields }));
  assert.equal(item.isDir, true);
  const hit = warns.find((w) => w.event === 'docs.item.fallback_field' && w.fields.field === 'kind');
  assert.ok(hit, '兜底命中必须留痕，否则字段名漂移永远发现不了');
  assert.equal(hit.fields.used, 'type');
  assert.equal(hit.fields.expected, 'file_type');
});

test('主字段在时不告警：正常响应不该产生噪音', () => {
  const warns = [];
  normalizeItem({ id: 'f1', name: 'a', file_type: 'file', size: 1, mtime: 1, link_url: 'http://x' }, (event, fields) => warns.push({ event, fields }));
  assert.deepEqual(warns, []);
});

test('形似字段但映射表没覆盖 → 报疑似漏认，且只报 key 名不报值', () => {
  const warns = [];
  normalizeItem({ name: 'a', share_href: 'http://secret-ish/1' }, (event, fields) => warns.push({ event, fields }));
  const hit = warns.find((w) => w.event === 'docs.item.field_unmapped' && w.fields.field === 'url');
  assert.ok(hit, '有 share_href 却报"没有链接"，只有这条日志能定位');
  assert.deepEqual(hit.fields.keys, ['share_href']);
  assert.equal(JSON.stringify(hit.fields).includes('secret-ish'), false, '告警里不能带值');
});

test('无关字段不误报：path / owner / version 缺失是常态', () => {
  const warns = [];
  normalizeItem({ name: 'a', file_type: 'file' }, (event, fields) => warns.push({ event, fields }));
  assert.deepEqual(warns, []);
});

test('search：parentId 作为 parent_id 进入待签 query，用于同名精确检测的目录限定', async () => {
  const original = globalThis.fetch;
  let seenUrl = '';
  globalThis.fetch = async (url) => {
    seenUrl = String(url);
    return new Response(JSON.stringify({ code: 0, data: { items: [] } }), { status: 200 });
  };
  try {
    const client = createKsoClient({
      config: { ksoBaseUrl: 'http://kso.example.com', apiPrefix: '/openapi', httpTimeoutMs: 2000 },
      broker: { getAccessToken: async () => ({ accessToken: 'at' }) },
      signer: { headersFor: async () => ({ 'X-Kso-Date': 'd', 'X-Kso-Authorization': 'KSO-1 a:s' }) },
    });
    await client.search({ keyword: 'report.docx', type: 'file_name', parentId: 'f-dir' });
    assert.ok(seenUrl.includes('parent_id=f-dir'), `search 应带 parent_id：${seenUrl}`);
    assert.ok(seenUrl.includes('type=file_name'), `search 应带 type：${seenUrl}`);
  } finally {
    globalThis.fetch = original;
  }
});

test('normalizeItem：带出 parent_id，供同名检测结果按父目录过滤', () => {
  const item = normalizeItem({ fileId: 'f1', fname: 'a.docx', parent_id: 'p1' });
  assert.equal(item.parentId, 'p1');
});

test('shared: false 表示未开启分享，不给链接并保留三态标记', () => {
  const item = normalizeItem({
    id: 'f1', name: 'a.docx', file_type: 'file', shared: false,
    link_url: 'http://kso.example.com/open/f1',
  });
  assert.equal(item.shared, false);
  assert.equal(item.url, '', '未开启分享时不应给出打开链接');

  const opened = normalizeItem({
    id: 'f2', name: 'b.docx', file_type: 'file', shared: true,
    link_url: 'http://kso.example.com/open/f2',
  });
  assert.equal(opened.shared, true);
  assert.equal(opened.url, 'http://kso.example.com/open/f2');

  const unknown = normalizeItem({ id: 'f3', name: 'c.docx', file_type: 'file', link_url: 'http://kso.example.com/open/f3' });
  assert.equal(unknown.shared, null, '服务端未给 shared 时保持 null，不臆测');
  assert.equal(unknown.url, 'http://kso.example.com/open/f3');
});

test('未识别的形似链接字段在日志里点名，不靠猜别名兜底', () => {
  const warns = [];
  normalizeItem({ id: 'f1', name: 'a.docx', file_type: 'file', share_link: 'http://kso.example.com/open/f1' },
    (event, fields) => warns.push({ event, fields }));
  assert.ok(warns.some((w) => w.event === 'docs.item.field_unmapped' && w.fields.field === 'url'
    && w.fields.keys.includes('share_link')));
});

test('meta：链接放在 data 包裹层之外时也能补查出来', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    code: 0,
    link_url: 'http://kso.example.com/open/f1',
    data: { id: 'f1', name: 'a.docx', file_type: 'file' },
  }), { status: 200 });
  try {
    const client = createKsoClient({
      config: { ksoBaseUrl: 'http://kso.example.com', apiPrefix: '/openapi', httpTimeoutMs: 2000 },
      broker: { getAccessToken: async () => ({ accessToken: 'at' }) },
      signer: { headersFor: async () => ({ 'X-Kso-Date': 'd', 'X-Kso-Authorization': 'KSO-1 a:s' }) },
    });
    const item = await client.meta({ driveId: 'd1', fileId: 'f1' });
    assert.equal(item.url, 'http://kso.example.com/open/f1');
  } finally {
    globalThis.fetch = original;
  }
});
