/**
 * 工具定义契约：镜像宿主 `tools.register()` 的判据。
 *
 * 宿主会拒的东西必须在这层就挡住——`register()` 抛错时插件里只少一个工具，
 * 而"少了一个工具"在界面上没有任何痕迹（gitee 的 fake-host 也是这么守的）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildDocsTools, DOCS_TOOLS, safeFileName } from '../src/tools.mjs';
import { DocsError } from '../src/errors.mjs';

const HOST_CONSTRAINTS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
]);
const HOST_ANNOTATIONS = new Set(['description', 'title', 'default', 'examples']);

function schemaViolations(node, path) {
  if (node === undefined) return [`${path} 缺失`];
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return [`${path} 必须是对象`];
  const out = [];
  for (const key of Object.keys(node)) {
    if (!HOST_CONSTRAINTS.has(key) && !HOST_ANNOTATIONS.has(key)) out.push(`${path}.${key} 不是宿主支持的关键字`);
  }
  if (node.properties && typeof node.properties === 'object') {
    for (const [k, v] of Object.entries(node.properties)) out.push(...schemaViolations(v, `${path}.properties.${k}`));
  }
  if (node.items !== undefined) out.push(...schemaViolations(node.items, `${path}.items`));
  return out;
}

function fakeKso() {
  return {
    async whoami() {
      return { id: 'u1', name: '张三', scopes: ['kso.file.read'] };
    },
    async listDrives() {
      return { items: [{ id: 'd1', name: '我的云盘' }], nextCursor: '' };
    },
    async listChildren() {
      return {
        items: [
          { id: '1', name: 'a.docx', size: 100, mtime: '2026-11-30T10:00:00Z', isDir: false, url: 'http://kso.example.com/v7/files/1' },
          { id: '2', name: 'b', size: 0, mtime: '', isDir: true },
          { id: '3', name: 'c.pdf', size: 300, mtime: '', isDir: false },
          { id: '4', name: 'd.xlsx', size: 400, mtime: '', isDir: false },
        ],
        total: 4,
        nextCursor: 'n1',
      };
    },
    async search() {
      return { items: [{ id: '9', name: '命中.docx', size: 10, mtime: '' }], total: 1 };
    },
    async meta() {
      return { id: '9', name: '命中.docx', size: 10, mtime: '', owner: '张三', path: '/x', revision: '3' };
    },
    async download() {
      return { url: 'http://example.invalid/f', name: '命中.docx' };
    },
    async fetchBytes() {
      return { bytes: Buffer.from('hello'), sha256: 'abc' };
    },
  };
}

function tools() {
  return buildDocsTools({
    kso: fakeKso(),
    broker: { async status() { return { connected: true, state: 'connected', userName: '张三' }; } },
    config: {},
  });
}

test('恰好 6 个工具，名字与导出常量一致', () => {
  const list = tools();
  assert.equal(list.length, 6);
  assert.deepEqual(list.map((d) => d.name), [...DOCS_TOOLS]);
});

test('每个工具都满足 output { schema, render, presentationMeta }', () => {
  for (const def of tools()) {
    assert.equal(typeof def.name, 'string');
    assert.equal(typeof def.description, 'string');
    assert.equal(typeof def.parameters, 'object');
    assert.equal(typeof def.execute, 'function');
    assert.equal(typeof def.output?.render, 'function', `${def.name} render`);
    assert.equal(typeof def.output?.presentationMeta, 'function', `${def.name} presentationMeta`);
    assert.deepEqual(def.output.schema, { type: 'object' });
  }
});

test('参数与输出 schema 只用宿主支持的关键字，否则 register() 直接抛', () => {
  for (const def of tools()) {
    const violations = [...schemaViolations(def.parameters, `${def.name}.parameters`), ...schemaViolations(def.output.schema, `${def.name}.output.schema`)];
    assert.deepEqual(violations, [], violations.join('; '));
  }
});

test('列表类卡片只放前 3 条——meta 会写进会话日志，长列表会撑大日志', async () => {
  const def = tools().find((d) => d.name === 'forge_docs_list');
  const value = await def.execute({ parentId: '0' });
  const meta = def.output.presentationMeta({ parentId: '0' }, value);
  assert.equal(meta.kind, 'doc-list');
  assert.equal(meta.items.length, 3);
  assert.equal(meta.total, 4);
  assert.equal(meta.hasMore, true);
});

test('卡片元数据不含 token 与内部字段', async () => {
  for (const def of tools()) {
    const value = await def.execute({ parentId: '0', keyword: 'kw', fileId: '9', destDir: '/tmp' });
    const meta = def.output.presentationMeta({}, value);
    const text = JSON.stringify(meta);
    assert.equal(/eyJ|accessToken|refreshToken|client_secret|APPKEY/iu.test(text), false, `${def.name} 泄露字段`);
  }
});

test('搜索卡片带来源词，用户才知道模型按什么查的', async () => {
  const def = tools().find((d) => d.name === 'forge_docs_search');
  const value = await def.execute({ keyword: '周报' });
  const meta = def.output.presentationMeta({ keyword: '周报' }, value);
  assert.equal(meta.source, '周报');
  assert.equal(meta.total, 1);
});

test('空关键词不发请求，直接回错误信封', async () => {
  const def = tools().find((d) => d.name === 'forge_docs_search');
  const value = await def.execute({ keyword: '   ' });
  assert.equal(value.ok, false);
  assert.equal(value.tool, 'forge_docs_search');
});

test('工具内部异常被收敛成信封，不会把原始堆栈抛给宿主', async () => {
  const bad = buildDocsTools({
    kso: { async search() { throw new Error('boom'); } },
    broker: { async status() { return {}; } },
    config: {},
  }).find((d) => d.name === 'forge_docs_search');
  const value = await bad.execute({ keyword: 'x' });
  assert.equal(value.ok, false);
  assert.equal(value.code, 'DOCS_INTERNAL');
});

test('文件名清洗：远端名字里的路径分隔符不能逃出目标目录', () => {
  assert.equal(safeFileName('../../etc/passwd'), 'passwd');
  assert.equal(safeFileName('a/b\\c.docx'), 'c.docx');
  assert.equal(safeFileName('   '), 'download');
  assert.equal(safeFileName('a\u0000b.docx'), 'a_b.docx');
});

test('用户接口 404 时用个人盘归属人当身份，并标注 identitySource=drives', async () => {
  // 某些私有化版本没有 /v7 用户接口，但盘接口是通的。此时不能把 404 说成
  // 「没登录」——那会把用户引去重新授权，而问题根本不在授权。
  const def = buildDocsTools({
    kso: {
      async whoami() {
        const err = new Error('文档不存在或已被删除');
        err.status = 404;
        err.code = 'KSO_404';
        err.reason = 'NOT_FOUND';
        throw err;
      },
      async listDrives() {
        return {
          items: [
            { id: 'd-team', name: '部门盘', alloteeType: 'group', alloteeId: 'g-1', owner: '' },
            { id: 'd-me', name: '我的云盘', alloteeType: 'user', alloteeId: 'u-9', owner: '王五' },
          ],
          nextCursor: '',
        };
      },
    },
    broker: { async status() { return { connected: true, state: 'connected' }; } },
    config: {},
  }).find((d) => d.name === 'forge_docs_whoami');

  const value = await def.execute();
  assert.equal(value.ok, true);
  assert.equal(value.identitySource, 'drives');
  assert.equal(value.degraded, true);
  assert.equal(value.driveId, 'd-me');
  // 这条路径拿不到工号，绑定最多是 tagged，不能冒充 verified。
  assert.equal(value.binding, 'unverified');
  // 身份字段不再回传给模型：姓名与工号都是 PII（issue #260 的边界）。
  assert.equal(value.user, undefined);
  assert.equal(value.status.userName, undefined);
});

test('whoami 的非 404 失败仍按错误信封返回，不掩盖授权问题', async () => {
  const def = buildDocsTools({
    kso: {
      async whoami() {
        throw new DocsError('KSO_401', '授权已失效', {
          kind: 'auth',
          reason: 'NEED_REAUTH',
          status: 401,
        });
      },
    },
    broker: { async status() { return {}; } },
    config: {},
  }).find((d) => d.name === 'forge_docs_whoami');

  const value = await def.execute();
  assert.equal(value.ok, false);
  assert.equal(value.code, 'KSO_401');
});

test('whoami 未登录时 presentationMeta 给 doc-error 与登录引导，供对话框卡片渲染直达按钮', async () => {
  const def = buildDocsTools({
    kso: {
      async whoami() {
        throw new DocsError('DOCS_NOT_LOGGED_IN', '尚未连接云文档，请先登录', {
          kind: 'auth', reason: 'NOT_LOGGED_IN',
        });
      },
    },
    broker: { async status() { return {}; } },
    config: {},
  }).find((d) => d.name === 'forge_docs_whoami');
  const value = await def.execute();
  const meta = def.output.presentationMeta({}, value);
  assert.equal(meta.kind, 'doc-error');
  assert.equal(meta.code, 'DOCS_NOT_LOGGED_IN');
  assert.equal(meta.reason, 'NOT_LOGGED_IN');
  assert.match(meta.message, /设置 → 云文档/u);
});

test('whoami 授权失效时 presentationMeta 给 NEED_REAUTH，连接正常时仍是 doc-account', async () => {
  const kso = {
    async whoami() { return { id: 'u1', name: '张三', exUserId: '10001', scopes: [] }; },
  };
  const expired = buildDocsTools({
    kso,
    broker: { async status() { return { connected: false, state: 'expired', binding: 'verified' }; } },
    config: {},
  }).find((d) => d.name === 'forge_docs_whoami');
  const expiredMeta = expired.output.presentationMeta({}, await expired.execute());
  assert.equal(expiredMeta.kind, 'doc-error');
  assert.equal(expiredMeta.code, 'DOCS_NEED_REAUTH');
  assert.equal(expiredMeta.reason, 'NEED_REAUTH');

  const connected = buildDocsTools({
    kso,
    broker: { async status() { return { connected: true, state: 'connected', binding: 'verified', exUserIdMasked: '***01', scope: 'kso.file.readonly' }; } },
    config: {},
  }).find((d) => d.name === 'forge_docs_whoami');
  const connectedMeta = connected.output.presentationMeta({}, await connected.execute());
  assert.equal(connectedMeta.kind, 'doc-account');
  assert.equal(connectedMeta.connected, true);
  assert.equal(connectedMeta.account, '***01');
});

test('列表卡片带上 link_url：列表项必须带可点击的分享链接', async () => {
  const def = tools().find((d) => d.name === 'forge_docs_list');
  const value = await def.execute({ parentId: '0' });
  const meta = def.output.presentationMeta({ parentId: '0' }, value);
  assert.equal(meta.items[0].url, 'http://kso.example.com/v7/files/1');
});

test('列表与搜索返回的每一条都带分享链接，缺失时用 meta 补查', async () => {
  const kso = {
    async listDrives() { return { items: [{ id: 'd1', name: '我的云盘' }], nextCursor: '' }; },
    async listChildren() {
      return { items: [{ id: 'f1', name: 'a.docx', url: '' }, { id: 'f2', name: 'b.docx' }], total: 2 };
    },
    async search() {
      return { items: [{ id: 'f3', name: 'c.docx' }], total: 1 };
    },
    async meta({ fileId }) {
      return { id: fileId, name: `${fileId}.docx`, url: `http://kso.example.com/l/${fileId}` };
    },
  };
  const defs = buildDocsTools({ kso, broker: { async status() { return {}; } }, config: {} });
  const listOut = await defs.find((d) => d.name === 'forge_docs_list').execute({ parentId: '0' });
  assert.equal(listOut.items.every((item) => item.url.startsWith('http://kso.example.com/l/')), true);
  const searchOut = await defs.find((d) => d.name === 'forge_docs_search').execute({ keyword: 'c' });
  assert.equal(searchOut.items[0].url, 'http://kso.example.com/l/f3');
});

test('文件夹有链接而文件缺链接时，文件逐条补查 meta；仍拿不到时按 isDir 留痕', async () => {
  const logs = [];
  const kso = {
    async listDrives() { return { items: [{ id: 'd1', name: '我的云盘' }], nextCursor: '' }; },
    async listChildren() {
      return {
        items: [
          { id: 'dir1', name: '云文档项目', isDir: true, url: 'http://kso.example.com/open/dir1' },
          { id: 'f1', name: '周报.xlsx', isDir: false, url: '' },
          { id: 'f2', name: '说明.docx', isDir: false, url: '' },
        ],
        total: 3,
      };
    },
    async meta({ fileId }) {
      return fileId === 'f2'
        ? { id: fileId, name: '说明.docx', isDir: false, url: 'http://kso.example.com/open/f2' }
        : { id: fileId, name: '周报.xlsx', isDir: false, url: '' };
    },
  };
  const defs = buildDocsTools({
    kso, broker: { async status() { return {}; } }, config: {},
    logger: (event, fields) => logs.push({ event, fields }),
  });
  const def = defs.find((d) => d.name === 'forge_docs_list');
  const out = await def.execute({ parentId: '0' });
  assert.equal(out.items[0].url, 'http://kso.example.com/open/dir1');
  assert.equal(out.items[2].url, 'http://kso.example.com/open/f2');
  const missing = logs.find((l) => l.event === 'docs.link.hydrate_missing');
  assert.ok(missing, 'meta 仍不带链接时必须留痕，便于现场定位是文件夹还是文件缺链接');
  assert.equal(missing.fields.isDir, false);
  const meta = def.output.presentationMeta({ parentId: '0' }, out);
  assert.equal(meta.items.length, 3);
  assert.equal(meta.items[2].url, 'http://kso.example.com/open/f2');
});

test('拿不到 drive_id 时跳过不存在的 /v7/files/{id}/meta 兜底端点', async () => {
  const logs = [];
  let metaCalls = 0;
  const kso = {
    async listDrives() { throw new Error('no drives'); },
    async search() {
      return { items: [{ id: 'f1', name: 'a.docx', isDir: false, url: '' }], total: 1 };
    },
    async meta() { metaCalls += 1; },
  };
  const defs = buildDocsTools({
    kso, broker: { async status() { return {}; } }, config: {},
    logger: (event, fields) => logs.push({ event, fields }),
  });
  const out = await defs.find((d) => d.name === 'forge_docs_search').execute({ keyword: 'a' });
  assert.equal(out.items[0].url, '');
  assert.equal(metaCalls, 0, '无盘 id 时打 /v7/files/{id}/meta 只会得到 404');
  assert.ok(logs.some((l) => l.event === 'docs.link.hydrate_skipped' && l.fields.reason === 'no_drive_id'));
});

test('shared: false 跳过 meta 补查、透出未分享标记，且卡片与工具输出一致', async () => {
  const logs = [];
  let metaCalls = 0;
  const kso = {
    async listDrives() { return { items: [{ id: 'd1', name: '我的云盘' }], nextCursor: '' }; },
    async listChildren() {
      return {
        items: [
          { id: 'dir1', name: '云文档项目', isDir: true, shared: true, url: 'http://kso.example.com/open/dir1' },
          { id: 'f1', name: '周报.xlsx', isDir: false, shared: false, url: '' },
        ],
        total: 2,
      };
    },
    async meta() { metaCalls += 1; return { id: 'f1', name: '周报.xlsx', url: 'http://kso.example.com/open/f1' }; },
  };
  const defs = buildDocsTools({
    kso, broker: { async status() { return {}; } }, config: {},
    logger: (event, fields) => logs.push({ event, fields }),
  });
  const def = defs.find((d) => d.name === 'forge_docs_list');
  const out = await def.execute({ parentId: '0' });
  assert.equal(metaCalls, 0, 'shared:false 是明确未开启分享，不该再打 meta');
  assert.equal(out.items[1].shared, false);
  assert.equal(out.items[1].url, '');
  assert.ok(logs.some((l) => l.event === 'docs.link.hydrate_skipped' && l.fields.reason === 'not_shared'));
  const meta = def.output.presentationMeta({ parentId: '0' }, out);
  assert.equal(meta.items[0].shared, true);
  assert.equal(meta.items[1].shared, false);
  assert.equal(meta.items[1].url, '');
});

/* 跨盘定位回归：默认个人盘 A，部门盘 B。搜索可能混合多个盘，默认投影必须保留已知 driveId。 */
function crossDriveKso(calls) {
  return {
    async listDrives() {
      calls.drives += 1;
      return { items: [{ id: 'A', name: '个人盘', alloteeType: 'user' }], nextCursor: '' };
    },
    async listChildren({ driveId, parentId }) {
      calls.list.push({ driveId, parentId });
      if (driveId === 'B' && parentId === '0') {
        return { items: [{ id: 'dirB', name: '部门目录', isDir: true }], total: 1 };
      }
      if (driveId === 'B' && parentId === 'dirB') {
        return { items: [{ id: 'F', name: '部门报告.docx', isDir: false }], total: 1 };
      }
      return { items: [{ id: 'P', name: '个人笔记.docx', isDir: false, owner: '张三', path: '/个人' }], total: 1 };
    },
    async search() {
      calls.search += 1;
      return {
        items: [
          { id: 'F', name: '部门报告.docx', driveId: 'B', url: 'http://kso.example.com/open/F', shared: true, isDir: false },
          { id: 'G', name: '未分享.pdf', driveId: 'B', url: '', shared: false, isDir: false },
        ],
        total: 2,
      };
    },
    async meta({ driveId, fileId }) {
      calls.meta.push({ driveId, fileId });
      return { id: fileId, name: '部门报告.docx', url: 'http://kso.example.com/open/F', revision: '1' };
    },
    async download({ driveId, fileId }) {
      calls.download.push({ driveId, fileId });
      return { url: 'http://example.invalid/F', name: '部门报告.docx' };
    },
    async fetchBytes() {
      return { bytes: Buffer.from('hello'), sha256: 'abc' };
    },
  };
}

function crossDriveTools(calls) {
  return buildDocsTools({
    kso: crossDriveKso(calls),
    broker: { async status() { return {}; } },
    config: {},
  });
}

test('跨盘搜索默认投影保留部门盘定位，且保留 URL 与未分享边界', async () => {
  const calls = { drives: 0, search: 0, list: [], meta: [], download: [] };
  const defs = crossDriveTools(calls);
  const out = await defs.find((d) => d.name === 'forge_docs_search').execute({ keyword: '报告' });
  assert.equal(out.items[0].driveId, 'B');
  assert.equal(out.items[0].url, 'http://kso.example.com/open/F');
  assert.equal(out.items[1].driveId, 'B');
  assert.equal(out.items[1].shared, false);
  assert.equal(out.items[1].url, '', '未分享时不生成分享链接');
  assert.equal(calls.drives, 0, '结果已带盘 id 且链接齐全，不应回退默认盘 A');
});

test('跨盘搜索结果接到 meta / download 时使用部门盘 B，不回退默认盘 A', async () => {
  const calls = { drives: 0, search: 0, list: [], meta: [], download: [] };
  const defs = crossDriveTools(calls);
  const found = await defs.find((d) => d.name === 'forge_docs_search').execute({ keyword: '报告' });
  const { id, driveId } = found.items[0];
  assert.equal(driveId, 'B');

  const metaOut = await defs.find((d) => d.name === 'forge_docs_meta').execute({ fileId: id, driveId });
  assert.equal(metaOut.ok, true);
  assert.deepEqual(calls.meta[0], { driveId: 'B', fileId: 'F' });

  const dir = await mkdtemp(join(tmpdir(), 'wps-cross-drive-'));
  try {
    const dlOut = await defs.find((d) => d.name === 'forge_docs_download').execute({
      fileId: id, driveId, destDir: dir,
    });
    assert.equal(dlOut.ok, true);
    assert.equal(dlOut.driveId, 'B');
    assert.deepEqual(calls.download, [{ driveId: 'B', fileId: 'F' }]);
    assert.deepEqual(calls.meta.at(-1), { driveId: 'B', fileId: 'F' }, '下载后的基线补查也必须落在 B 盘');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('显式列部门盘目录再列子目录不丢盘定位，默认盘与字段裁剪回归保持', async () => {
  const calls = { drives: 0, search: 0, list: [], meta: [], download: [] };
  const defs = crossDriveTools(calls);
  const list = defs.find((d) => d.name === 'forge_docs_list');

  const first = await list.execute({ driveId: 'B', parentId: '0' });
  assert.deepEqual(calls.list[0], { driveId: 'B', parentId: '0' });
  assert.equal(first.items[0].driveId, 'B', '列 B 盘目录时给每项补齐已知盘 id');
  const second = await list.execute({ driveId: first.items[0].driveId, parentId: first.items[0].id });
  assert.deepEqual(calls.list[1], { driveId: 'B', parentId: 'dirB' });
  assert.equal(second.items[0].driveId, 'B');

  const personal = await list.execute({});
  assert.deepEqual(calls.list[2], { driveId: 'A', parentId: '0' });
  assert.equal(personal.items[0].driveId, 'A');
  assert.equal('owner' in personal.items[0], false, '默认仍不返回长字段');

  const trimmed = await list.execute({ fields: ['path'] });
  assert.equal(trimmed.items[0].driveId, 'A');
  assert.equal(trimmed.items[0].path, '/个人', 'opt-in 长字段仍可用');
  assert.equal('owner' in trimmed.items[0], false);
});
