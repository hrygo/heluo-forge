/**
 * 上传的冲突判定、决策令牌与工具全链路。
 *
 * 这一组测试的重点不是"能传上去"，而是**不允许静默覆盖**：
 *   - 同名必须停下来问，且问的时候要带"是不是别人改过"的证据；
 *   - 用户选了之后，令牌要能证明他是在哪个状态下选的；
 *   - 从选择到写入之间远端又变了，必须重新问，不能拿旧决定硬写。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildDocsTools, contentTypeOf } from '../src/tools.mjs';
import { DocsError } from '../src/errors.mjs';
import {
  CONFLICT,
  classifyConflict,
  createDecisionTokens,
  describeConflict,
  latestOf,
  normalizeVersions,
  localUnchanged,
  remoteUnchanged,
  suggestCopyName,
  toVersionNumber,
} from '../src/upload.mjs';

const SELF = { id: 'u1', name: '张三' };

// ---------------------------------------------------------------- 纯函数

test('toVersionNumber：取不到返回 null，不能回落成 0', () => {
  assert.equal(toVersionNumber(3), 3);
  assert.equal(toVersionNumber('7'), 7);
  assert.equal(toVersionNumber(''), null);
  assert.equal(toVersionNumber('v3'), null);
  assert.equal(toVersionNumber(undefined), null);
});

test('normalizeVersions：兼容包裹层与多种字段名，按版本号升序', () => {
  const list = normalizeVersions({
    data: {
      items: [
        { version_num: '2', mtime: '2026-12-05T00:00:00Z', created_by: { name: '李四', id: 'u2' } },
        { version: 1, mtime: '2026-12-01T00:00:00Z', created_by: { name: '张三', id: 'u1' } },
      ],
    },
  });
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((v) => v.version), [1, 2]);
  assert.equal(list[1].editor, '李四');
  assert.equal(list[1].editorId, 'u2');
  assert.equal(latestOf(list).version, 2);
});

test('classifyConflict：没有同名文件就是 none', () => {
  const out = classifyConflict({ existing: null });
  assert.equal(out.level, CONFLICT.NONE);
  assert.equal(describeConflict(out.level), '');
});

test('classifyConflict：有基线且未变 → same_as_baseline', () => {
  const out = classifyConflict({
    existing: { id: 'f1', name: 'a.docx', mtime: '2026-12-01T00:00:00.000Z', owner: '张三' },
    versions: [{ version: 1, mtime: '2026-12-01T00:00:00.000Z', editor: '张三', editorId: 'u1' }],
    baseline: { version: 1, mtime: '2026-12-01T00:00:00.000Z' },
    self: SELF,
  });
  assert.equal(out.level, CONFLICT.SAME_AS_BASELINE);
  assert.equal(out.facts.existingVersion, 1);
});

test('classifyConflict：下载之后别人改过 → others_after_download（最该拦的一档）', () => {
  const out = classifyConflict({
    existing: { id: 'f1', name: 'a.docx', mtime: '2026-12-05T00:00:00.000Z' },
    versions: [
      { version: 1, mtime: '2026-12-01T00:00:00.000Z', editor: '张三', editorId: 'u1' },
      { version: 2, mtime: '2026-12-05T00:00:00.000Z', editor: '李四', editorId: 'u2' },
    ],
    baseline: { version: 1, mtime: '2026-12-01T00:00:00.000Z' },
    self: SELF,
  });
  assert.equal(out.level, CONFLICT.OTHERS_AFTER_DOWNLOAD);
  assert.match(describeConflict(out.level, out.facts), /下载之后被别人改过/u);
});

test('classifyConflict：下载之后自己改过 → self', () => {
  const out = classifyConflict({
    existing: { id: 'f1', name: 'a.docx' },
    versions: [
      { version: 1, mtime: '2026-12-01T00:00:00.000Z', editor: '张三', editorId: 'u1' },
      { version: 2, mtime: '2026-12-05T00:00:00.000Z', editor: '张三', editorId: 'u1' },
    ],
    baseline: { version: 1, mtime: '2026-12-01T00:00:00.000Z' },
    self: SELF,
  });
  assert.equal(out.level, CONFLICT.SELF);
});

test('classifyConflict：版本变了但不知道是谁改的 → unknown，不能冒充「别人改过」', () => {
  const out = classifyConflict({
    existing: { id: 'f1', name: 'a.docx' },
    versions: [{ version: 2, mtime: '2026-12-05T00:00:00.000Z' }],
    baseline: { version: 1, mtime: '2026-12-01T00:00:00.000Z' },
    self: SELF,
  });
  assert.equal(out.level, CONFLICT.UNKNOWN);
});

test('classifyConflict：没有基线时按归属人判断', () => {
  assert.equal(
    classifyConflict({ existing: { id: 'f1', owner: '张三' }, versions: [], self: SELF }).level,
    CONFLICT.SELF,
  );
  assert.equal(
    classifyConflict({ existing: { id: 'f1', owner: '李四' }, versions: [], self: SELF }).level,
    CONFLICT.OTHERS,
  );
  // 连归属人都没有：证据不足
  assert.equal(
    classifyConflict({ existing: { id: 'f1', owner: '' }, versions: [], self: SELF }).level,
    CONFLICT.UNKNOWN,
  );
});

test('classifyConflict：版本接口不可用时给 unknown 而不是 others', () => {
  const out = classifyConflict({
    existing: { id: 'f1', owner: '' },
    versions: [],
    baseline: null,
    self: SELF,
    versionsAvailable: false,
  });
  assert.equal(out.level, CONFLICT.UNKNOWN);
  assert.equal(out.reason, 'versions-unavailable');
});

test('suggestCopyName：按「名字 (n).扩展名」递增，大小写不敏感', () => {
  assert.equal(suggestCopyName('a.docx', []), 'a.docx');
  assert.equal(suggestCopyName('a.docx', ['a.docx']), 'a (1).docx');
  assert.equal(suggestCopyName('a.docx', ['A.DOCX', 'a (1).docx']), 'a (2).docx');
  // 无扩展名与点开头
  assert.equal(suggestCopyName('README', ['README']), 'README (1)');
  assert.equal(suggestCopyName('.gitignore', ['.gitignore']), '.gitignore (1)');
});

test('contentTypeOf：按扩展名给，认不出退二进制', () => {
  assert.match(contentTypeOf('a.docx'), /wordprocessingml/u);
  assert.equal(contentTypeOf('a.bin'), 'application/octet-stream');
});

// ---------------------------------------------------------------- 决策令牌

test('决策令牌：签发后可校验，篡改与过期都要拒', () => {
  let clock = 1_000_000;
  const tokens = createDecisionTokens({ ttlMs: 1000, now: () => clock });
  const token = tokens.issue({ parentId: '0', fileName: 'a.docx', existingFileId: 'f1' });

  const ok = tokens.verify(token);
  assert.equal(ok.ok, true);
  assert.equal(ok.payload.fileName, 'a.docx');

  // 篡改载荷（把 fileId 换掉）
  const [body, sig] = token.split('.');
  const forged = `${Buffer.from(JSON.stringify({ ...ok.payload, existingFileId: 'f9' })).toString('base64url')}.${sig}`;
  assert.deepEqual(tokens.verify(forged), { ok: false, code: 'BAD_SIGNATURE' });
  assert.deepEqual(tokens.verify('not-a-token'), { ok: false, code: 'MALFORMED' });

  clock += 2000;
  assert.deepEqual(tokens.verify(token), { ok: false, code: 'EXPIRED' });
  // 同一个令牌在另一个实例里也不认（密钥是进程内随机的）
  const other = createDecisionTokens({ ttlMs: 1000, now: () => 1_000_000 });
  assert.equal(other.verify(token).ok, false);
  assert.equal(body.length > 0, true);
});

test('决策令牌：一次性消费，重放返回 USED；verify 只读不消费', () => {
  let clock = 1_000_000;
  const tokens = createDecisionTokens({ ttlMs: 1000, now: () => clock });
  const token = tokens.issue({ parentId: '0', fileName: 'a.docx', existingFileId: 'f1' });
  assert.equal(tokens.verify(token).ok, true);
  assert.equal(tokens.verify(token).ok, true, 'verify 不应消费令牌');
  assert.equal(tokens.consume(token).ok, true);
  assert.deepEqual(tokens.consume(token), { ok: false, code: 'USED' });
  assert.deepEqual(tokens.verify(token), { ok: false, code: 'USED' });
  clock += 2000;
  assert.deepEqual(tokens.consume(token), { ok: false, code: 'EXPIRED' });
});

test('决策令牌：过期条目被清理，消费集合有界且不影响新令牌', () => {
  let clock = 1_000_000;
  const tokens = createDecisionTokens({ ttlMs: 1000, now: () => clock, maxUsed: 2 });
  const a = tokens.issue({ fileName: 'a' });
  const b = tokens.issue({ fileName: 'b' });
  assert.equal(tokens.consume(a).ok, true);
  assert.equal(tokens.consume(b).ok, true);
  clock += 2000;
  assert.deepEqual(tokens.consume(a), { ok: false, code: 'EXPIRED' });
  assert.equal(tokens.consume(tokens.issue({ fileName: 'c' })).ok, true);
});

test('remoteUnchanged：版本号或修改时间变了都要报出来', () => {
  assert.deepEqual(
    remoteUnchanged({ existingVersion: 2, existingMtime: 'a' }, { revision: '2', mtime: 'a' }),
    { ok: true, changed: '' },
  );
  assert.deepEqual(
    remoteUnchanged({ existingVersion: 2 }, { revision: '3' }),
    { ok: false, changed: 'version' },
  );
  assert.deepEqual(
    remoteUnchanged({ existingVersion: 2, existingMtime: 'a' }, { revision: '2', mtime: 'b' }),
    { ok: false, changed: 'mtime' },
  );
});

test('localUnchanged：本地 size/sha256 变化要报出来，未绑定时放行', () => {
  assert.deepEqual(
    localUnchanged({ localSize: 5, localSha256: 'abc' }, { size: 5, sha256: 'abc' }),
    { ok: true, changed: '' },
  );
  assert.deepEqual(
    localUnchanged({ localSize: 5, localSha256: 'abc' }, { size: 6, sha256: 'abc' }),
    { ok: false, changed: 'size' },
  );
  assert.deepEqual(
    localUnchanged({ localSize: 5, localSha256: 'abc' }, { size: 5, sha256: 'def' }),
    { ok: false, changed: 'sha256' },
  );
  // 老令牌没有绑定指纹时放行，交给远端复查兜底
  assert.deepEqual(localUnchanged({ fileName: 'a' }, { size: 5, sha256: 'abc' }), { ok: true, changed: '' });
});

// ---------------------------------------------------------------- 工具全链路

/**
 * 可变的假 KSO：`state.items` 决定目录里有什么，测试中途改它就能模拟
 * "用户看提示期间别人又改了一次"。V0.5 起同名检测优先走 search。
 */
function makeKso(state) {
  const calls = {
    requestUpload: [], putObject: [], commitUpload: [], listDrives: 0, whoami: 0,
    search: [], listAllChildren: 0,
  };
  return {
    calls,
    async whoami() {
      calls.whoami += 1;
      return { id: 'u1', name: '张三' };
    },
    async listDrives() {
      calls.listDrives += 1;
      return { items: [{ id: 'd1', name: '我的云盘' }] };
    },
    async search(input) {
      calls.search.push(input);
      if (state.searchFail) {
        const err = new Error('search unavailable');
        err.reason = 'PERMISSION_DENIED';
        err.status = 403;
        throw err;
      }
      const target = String(input.keyword ?? '').trim().toLowerCase();
      const items = (state.items ?? [])
        .filter((item) => item.isDir !== true && item.name.trim().toLowerCase() === target)
        .map((item) => ({ ...item, parentId: item.parentId ?? '0' }));
      return { items, total: items.length, nextCursor: '' };
    },
    async listAllChildren() {
      calls.listAllChildren += 1;
      return { items: state.items, pages: 1, truncated: state.truncated === true };
    },
    async versions() {
      return state.versionsResult ?? { ok: true, payload: { items: state.versions ?? [] } };
    },
    async requestUpload(input) {
      calls.requestUpload.push(input);
      state.lastName = input.name;
      // 形状按官方《请求文件上传信息》：headers 是 [{name,value}]，id 是上传标识，
      // 另有 store_response_keys 约定第三步要回传哪些头。
      return {
        method: 'POST',
        url: 'http://store.invalid/put',
        headers: { Authorization: 'AWS4-HMAC-SHA256 Credential=test', 'X-Amz-Date': '20261210T000000Z' },
        fields: null,
        fileField: 'file',
        uploadId: 'up-1',
        responseKeys: { headerKeys: ['X-Wps3-Info-Token'], bodyKeys: [] },
        raw: { keys: ['id', 'store_request', 'store_response_keys'] },
      };
    },
    async putObject(input, bytes) {
      calls.putObject.push({ input, size: bytes.byteLength });
      return { status: 200, etag: 'e1', storeResponse: [{ name: 'X-Wps3-Info-Token', value: 'tok-1' }] };
    },
    async commitUpload(input) {
      calls.commitUpload.push(input);
      return { fileId: 'new-1', item: { id: 'new-1', name: state.lastName || 'report.docx', revision: '1' } };
    },
    async meta() {
      return { id: 'new-1', name: state.lastName || 'report.docx', url: 'http://kso.example.com/l/new-1', revision: '1' };
    },
  };
}

const WORKSPACE = await mkdtemp(join(tmpdir(), 'forge-docs-ws-'));
process.on('exit', () => rm(WORKSPACE, { recursive: true, force: true }));

async function withTempFile(name, content) {
  const dir = await mkdtemp(join(WORKSPACE, 'case-'));
  const filePath = join(dir, name);
  await writeFile(filePath, content);
  return { dir, filePath, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/** 工具执行上下文里的工作区根：上传只允许读当前工作区内文件。 */
function execInWorkspace() {
  return { agent: { session: { header: { cwd: WORKSPACE } } } };
}

function withWorkspaceExec(def) {
  return { ...def, execute: (args, exec) => def.execute(args, exec ?? execInWorkspace()) };
}

function build(kso, extra = {}) {
  return withWorkspaceExec(buildDocsTools({
    kso, openUpload: () => ({ client: kso, check() {} }),
    broker: {
      async status() { return { connected: true, state: 'connected' }; },
      epoch: extra.epoch,
    },
    baselines: extra.baselines ?? null,
    config: { uploadMaxBytes: extra.uploadMaxBytes ?? 1024 * 1024 },
  }).find((def) => def.name === 'forge_docs_upload'));
}

// ---------------------------------------------------------------- 两段式：第一次预检

test('两段式：第一次预检（无同名）只返回 ready + token，绝不写远端', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(value.ok, true);
    assert.equal(value.status, 'ready');
    assert.equal(value.fileName, 'report.docx');
    assert.equal(value.bytes, 5);
    assert.equal(typeof value.decisionToken, 'string');
    assert.match(value.next, /resolution/u);
    // 关键：首调一个字节都不写
    assert.equal(kso.calls.requestUpload.length, 0);
    assert.equal(kso.calls.putObject.length, 0);
    assert.equal(kso.calls.commitUpload.length, 0);
    // search 优先：走了精确名查询
    assert.equal(kso.calls.search.length, 1);
    assert.equal(kso.calls.search[0].type, 'file_name');
    assert.equal(kso.calls.search[0].keyword, 'report.docx');
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：第二次带 resolution=create + token 才真正上传（三步都走到）', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(first.status, 'ready');
    assert.equal(kso.calls.requestUpload.length, 0);

    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'create', decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, true);
    assert.equal(value.status, 'uploaded');
    assert.equal(value.mode, 'create');
    assert.equal(value.fileName, 'report.docx');
    assert.equal(value.url, 'http://kso.example.com/l/new-1', '上传成功后必须带分享链接');
    assert.equal(value.bytes, 5);
    assert.equal(kso.calls.requestUpload[0].name, 'report.docx');
    // 新文件带 fail：并发同名让服务端拒绝，不按默认 rename 静默改名。
    assert.equal(kso.calls.requestUpload[0].onNameConflict, 'fail');
    assert.equal(kso.calls.putObject[0].size, 5);
    assert.equal(kso.calls.commitUpload[0].uploadId, 'up-1');
    assert.deepEqual(kso.calls.commitUpload[0].storeResponse, [
      { name: 'X-Wps3-Info-Token', value: 'tok-1' },
    ]);
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：第一次预检遇到同名（别人改过）只返回 conflict + 证据 + token，零写入', async () => {
  const state = {
    items: [{ id: 'f1', name: 'report.docx', isDir: false, parentId: '0', mtime: '2026-12-05T00:00:00.000Z', revision: '2', owner: '李四' }],
    versions: [
      { version: 1, mtime: '2026-12-01T00:00:00.000Z', created_by: { name: '张三', id: 'u1' } },
      { version: 2, mtime: '2026-12-05T00:00:00.000Z', created_by: { name: '李四', id: 'u2' } },
    ],
  };
  const kso = makeKso(state);
  const tool = build(kso, {
    baselines: { async get() { return { version: 1, mtime: '2026-12-01T00:00:00.000Z' }; } },
  });
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(value.ok, true, '冲突不是错误');
    assert.equal(value.status, 'conflict');
    assert.equal(value.conflict.level, CONFLICT.OTHERS_AFTER_DOWNLOAD);
    assert.equal(value.conflict.existingFileId, 'f1');
    assert.equal(typeof value.decisionToken, 'string');
    assert.equal(value.options.length, 2);
    assert.equal(value.options[0].risk, 'high');
    assert.equal(kso.calls.requestUpload.length, 0);
    assert.equal(kso.calls.putObject.length, 0);
    assert.equal(kso.calls.commitUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：拿 ready 令牌当 overwrite 提交（无同名目标）→ STALE，不写', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(first.status, 'ready');
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'overwrite', decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    // ready 令牌的 existingFileId 为 null，overwrite 复查发现目标不存在 → STALE
    assert.equal(value.code, 'DOCS_CONFLICT_STALE');
    assert.equal(kso.calls.requestUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：用户选「保留两者」→ 用不冲突的新名字上传', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, parentId: '0', revision: '2', owner: '李四' }] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(first.status, 'conflict');
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'copy', decisionToken: first.decisionToken,
    });
    assert.equal(value.status, 'uploaded');
    assert.equal(value.mode, 'copy');
    assert.equal(value.fileName, 'report (1).docx');
    assert.equal(kso.calls.requestUpload[0].name, 'report (1).docx');
    assert.equal(kso.calls.requestUpload[0].onNameConflict, 'rename');
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：用户选「覆盖」→ 带 on_name_conflict=overwrite 与目标 file_id', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, parentId: '0', revision: '2', owner: '李四' }] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'overwrite', decisionToken: first.decisionToken,
    });
    assert.equal(value.status, 'uploaded');
    assert.equal(value.mode, 'overwrite');
    assert.equal(kso.calls.requestUpload[0].onNameConflict, 'overwrite');
    assert.equal(kso.calls.requestUpload[0].updateFileId, 'f1', '覆盖必须指名 file_id');
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：首调 onConflict=overwrite 也不能绕过预检（零写入）', async () => {
  const state = {
    items: [{ id: 'f1', name: 'report.docx', isDir: false, parentId: '0', revision: '2', mtime: '2026-12-05T00:00:00.000Z', owner: '李四' }],
    versions: [
      { version: 1, mtime: '2026-12-01T00:00:00.000Z', created_by: { name: '张三', id: 'u1' } },
      { version: 2, mtime: '2026-12-05T00:00:00.000Z', created_by: { name: '李四', id: 'u2' } },
    ],
  };
  const kso = makeKso(state);
  const tool = build(kso, {
    baselines: { async get() { return { version: 1, mtime: '2026-12-01T00:00:00.000Z' }; } },
  });
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({ filePath: tmpFile.filePath, onConflict: 'overwrite' });
    assert.equal(value.status, 'conflict');
    assert.equal(kso.calls.requestUpload.length, 0, '单次调用无论 onConflict 为何都不写');
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：令牌绑定本地指纹——预检后文件被改过 → STALE，不写', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(first.status, 'ready');
    // 用户确认期间本地文件被改写
    await writeFile(tmpFile.filePath, 'hello world changed');
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'create', decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_CONFLICT_STALE');
    assert.match(value.message, /本地文件|发生变化/u);
    assert.equal(kso.calls.requestUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：令牌绑定本地相对路径——拿 A 文件的决策去传 B → SCOPE', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  const other = await withTempFile('other.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    const value = await tool.execute({
      filePath: other.filePath, resolution: 'create', decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_DECISION_SCOPE');
  } finally {
    await tmpFile.cleanup();
    await other.cleanup();
  }
});

test('两段式：决策期间远端又变了 → STALE，要求重新预检', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, parentId: '0', revision: '2', owner: '李四' }] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(first.status, 'conflict');
    state.items = [{ id: 'f1', name: 'report.docx', isDir: false, parentId: '0', revision: '3', owner: '李四' }];
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'overwrite', decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_CONFLICT_STALE');
    assert.equal(kso.calls.requestUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：目标文件在确认期间被删除 → overwrite 报 STALE', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, parentId: '0', revision: '2', owner: '李四' }] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(first.status, 'conflict');
    state.items = [];
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'overwrite', decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_CONFLICT_STALE');
    assert.equal(kso.calls.requestUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：同一个决策令牌不能重放（第二次提交报 DOCS_DECISION_USED）', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    const done = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'create', decisionToken: first.decisionToken,
    });
    assert.equal(done.status, 'uploaded');
    assert.equal(kso.calls.requestUpload.length, 1);
    const replay = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'create', decisionToken: first.decisionToken,
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, 'DOCS_DECISION_USED');
    assert.equal(kso.calls.requestUpload.length, 1, '重放不得再写一次');
  } finally {
    await tmpFile.cleanup();
  }
});

test('两段式：令牌被篡改或伪造 → 拒绝', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, parentId: '0', revision: '2', owner: '李四' }] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'overwrite', decisionToken: 'forged.token',
    });
    assert.equal(value.ok, false);
    assert.match(value.code, /^DOCS_DECISION_/u);
    assert.equal(kso.calls.requestUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

// ---------------------------------------------------------------- search 回退与截断

test('同名检测：search 不可用时回退目录翻页，仍能识别同名', async () => {
  const state = {
    items: [{ id: 'f1', name: 'report.docx', isDir: false, parentId: '0', revision: '2', owner: '李四' }],
    searchFail: true,
  };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(value.status, 'conflict');
    assert.equal(kso.calls.search.length, 1);
    assert.equal(kso.calls.listAllChildren, 1, 'search 失败必须回退翻页');
  } finally {
    await tmpFile.cleanup();
  }
});

test('目录翻页被截断且未找到同名 → 首调返回 ready + listingTruncated，不阻断', async () => {
  const state = { items: [], truncated: true, searchFail: true };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(value.ok, true);
    assert.equal(value.status, 'ready');
    assert.equal(value.listingTruncated, true);
    assert.equal(kso.calls.requestUpload.length, 0, '首调仍不写');
    // 次调用 fail 兜底，服务端若发现同名返回 400008007 → 反查
    const done = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'create', decisionToken: value.decisionToken,
    });
    assert.equal(done.status, 'uploaded');
  } finally {
    await tmpFile.cleanup();
  }
});

test('400008007：服务端同名冲突 → 定向反查返回 conflict + 新令牌，不自动覆盖/改名', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const original = kso.requestUpload.bind(kso);
  let calls = 0;
  kso.requestUpload = async (input) => {
    calls += 1;
    if (calls === 1) {
      const err = new Error('conflict');
      err.detail = { ksoCode: 400008007 };
      throw err;
    }
    return original(input);
  };
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(first.status, 'ready');
    // 写入阶段：服务端发现并发出现的同名，反查此刻 state 里补上的那条
    state.items = [{ id: 'f9', name: 'report.docx', isDir: false, parentId: '0', revision: '1', owner: '李四' }];
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'create', decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, true);
    assert.equal(value.status, 'conflict');
    assert.equal(value.conflict.existingFileId, 'f9');
    assert.equal(typeof value.decisionToken, 'string');
    assert.notEqual(value.decisionToken, first.decisionToken, '应签发新令牌');
    // 没有 commit、没有第二次 requestUpload（反查只读）
    assert.equal(kso.calls.commitUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('400008007：反查也拿不到同名元信息 → DOCS_UPLOAD_CONFLICT', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const original = kso.requestUpload.bind(kso);
  kso.requestUpload = async (input) => {
    const err = new Error('conflict');
    err.detail = { ksoCode: 400008007 };
    throw err;
  };
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'create', decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_UPLOAD_CONFLICT');
    assert.match(value.message, /重新发起上传/u);
  } finally {
    await tmpFile.cleanup();
  }
});

// ---------------------------------------------------------------- 边界、权限、缓存

test('本地文件不存在或超限时给出可操作错误', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const tool = build(kso, { uploadMaxBytes: 4 });
  const tmpFile = await withTempFile('big.docx', 'hello world');
  try {
    const missing = await tool.execute({ filePath: '/nonexistent/x.docx' });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'DOCS_FILE_MISSING');

    const relative = await tool.execute({ filePath: 'x.docx' });
    assert.equal(relative.code, 'DOCS_BAD_PATH');

    const tooBig = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(tooBig.code, 'DOCS_TOO_LARGE');
    assert.match(tooBig.message, /上限/u);
    assert.equal(kso.calls.requestUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('存储端没回传 X-Wps3-Info-Token → 明确报错，不去提交', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const original = kso.putObject.bind(kso);
  kso.putObject = async (input, bytes) => ({ ...(await original(input, bytes)), storeResponse: [] });
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'create', decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_UPLOAD_UNSUPPORTED');
    assert.match(value.message, /X-Wps3-Info-Token/u);
    assert.equal(kso.calls.commitUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('403 无权限时文案指明 kso.file.readwrite 与当前 scope', async () => {
  const kso = makeKso({ items: [] });
  kso.requestUpload = async () => {
    const err = new DocsError('KSO_403000001', '没有权限', {
      kind: 'permission', reason: 'PERMISSION_DENIED', status: 403, detail: { ksoCode: 403000001 },
    });
    throw err;
  };
  const tool = withWorkspaceExec(buildDocsTools({
    kso, openUpload: () => ({ client: kso, check() {} }),
    broker: { async status() { return { connected: true, scope: 'kso.file.read' }; } },
    config: { uploadMaxBytes: 1024 * 1024 },
  }).find((d) => d.name === 'forge_docs_upload'));
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    const value = await tool.execute({
      filePath: tmpFile.filePath, resolution: 'create', decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_UPLOAD_FORBIDDEN');
    assert.match(value.message, /kso\.file\.readwrite/u);
    assert.match(value.message, /kso\.file\.read/u);
  } finally {
    await tmpFile.cleanup();
  }
});

test('只允许当前工作区内的普通文件（符号链接/越界/受保护文件/无工作区都拒绝）', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const def = buildDocsTools({
    kso, openUpload: () => ({ client: kso, check() {} }),
    broker: { async status() { return { connected: true, state: 'connected' }; } },
    config: { uploadMaxBytes: 1024 * 1024 },
  }).find((d) => d.name === 'forge_docs_upload');
  const tmpFile = await withTempFile('report.docx', 'hello');
  const outside = await mkdtemp(join(tmpdir(), 'forge-docs-outside-'));
  const outsideFile = join(outside, 'secret.txt');
  await writeFile(outsideFile, 'secret');
  const link = join(tmpFile.dir, 'link.docx');
  await symlink(tmpFile.filePath, link);
  const envFile = join(tmpFile.dir, '.env');
  await writeFile(envFile, 'TOKEN=1');
  try {
    const noContext = await def.execute({ filePath: tmpFile.filePath }, {});
    assert.equal(noContext.code, 'DOCS_WORKSPACE_UNAVAILABLE');

    const escaped = await def.execute({ filePath: outsideFile }, execInWorkspace());
    assert.equal(escaped.code, 'DOCS_OUTSIDE_WORKSPACE');

    const symlinked = await def.execute({ filePath: link }, execInWorkspace());
    assert.equal(symlinked.code, 'DOCS_BAD_PATH');

    const protectedFile = await def.execute({ filePath: envFile }, execInWorkspace());
    assert.equal(protectedFile.code, 'DOCS_PROTECTED_FILE');

    const ok = await def.execute({ filePath: tmpFile.filePath }, execInWorkspace());
    assert.equal(ok.ok, true);
    assert.equal(ok.status, 'ready');
  } finally {
    await tmpFile.cleanup();
    await rm(outside, { recursive: true, force: true });
  }
});

test('授权会话切换（broker.epoch 变化）后盘 id 与当前用户缓存失效重取', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  let epoch = 1;
  const tool = build(kso, { epoch: () => epoch });
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(first.status, 'ready');
    assert.equal(kso.calls.listDrives, 1);
    assert.equal(kso.calls.whoami, 0, '无同名时不需要查当前用户身份');

    await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(kso.calls.listDrives, 1, '同一会话内盘 id 继续缓存');

    epoch = 2;
    await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(kso.calls.listDrives, 2, '切号后必须重新取盘 id');
  } finally {
    await tmpFile.cleanup();
  }
});

// ---------------------------------------------------------------- 正文快照（策略内容闸）

test('contentSnapshotOf：文本文件取前 256KiB 正文，标记 truncated', async () => {
  const { contentSnapshotOf } = await import('../src/tools.mjs');
  const dir = await mkdtemp(join(WORKSPACE, 'snap-'));
  const filePath = join(dir, 'notes.txt');
  await writeFile(filePath, 'hello '.repeat(10));
  try {
    const snap = await contentSnapshotOf(filePath, execInWorkspace());
    assert.equal(snap.binary, false);
    assert.equal(snap.text, 'hello '.repeat(10));
    assert.equal(snap.truncated, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('contentSnapshotOf：二进制文件跳过正文（binary=true，text 为空）', async () => {
  const { contentSnapshotOf } = await import('../src/tools.mjs');
  const dir = await mkdtemp(join(WORKSPACE, 'snap-'));
  const filePath = join(dir, 'blob.bin');
  await writeFile(filePath, Buffer.from([0x00, 0x01, 0x02, 0xff]));
  try {
    const snap = await contentSnapshotOf(filePath, execInWorkspace());
    assert.equal(snap.binary, true);
    assert.equal(snap.text, '');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('contentSnapshotOf：工作区外的文件读不到 → null（策略按 content:unreadable 处理）', async () => {
  const { contentSnapshotOf } = await import('../src/tools.mjs');
  const outside = await mkdtemp(join(tmpdir(), 'forge-docs-snap-out-'));
  const filePath = join(outside, 'secret.txt');
  await writeFile(filePath, 'secret');
  try {
    const snap = await contentSnapshotOf(filePath, execInWorkspace());
    assert.equal(snap, null);
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});
