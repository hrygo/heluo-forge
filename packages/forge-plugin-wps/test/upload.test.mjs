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
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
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

// ---------------------------------------------------------------- 工具全链路

/**
 * 可变的假 KSO：`state.items` 决定目录里有什么，测试中途改它就能模拟
 * "用户看提示期间别人又改了一次"。
 */
function makeKso(state) {
  const calls = { requestUpload: [], putObject: [], commitUpload: [] };
  return {
    calls,
    async whoami() {
      return { id: 'u1', name: '张三' };
    },
    async listDrives() {
      return { items: [{ id: 'd1', name: '我的云盘' }] };
    },
    async listAllChildren() {
      return { items: state.items, pages: 1, truncated: false };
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

async function withTempFile(name, content) {
  const dir = await mkdtemp(join(tmpdir(), 'forge-docs-upload-'));
  const filePath = join(dir, name);
  await writeFile(filePath, content);
  return { dir, filePath, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

function build(kso, extra = {}) {
  return buildDocsTools({
    kso,
    broker: { async status() { return { connected: true, state: 'connected' }; } },
    baselines: extra.baselines ?? null,
    config: { uploadMaxBytes: extra.uploadMaxBytes ?? 1024 * 1024 },
  }).find((def) => def.name === 'forge_docs_upload');
}

test('上传：目录里没有同名文件就直接传，三步都走到', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(value.ok, true);
    assert.equal(value.status, 'uploaded');
    assert.equal(value.mode, 'new');
    assert.equal(value.fileName, 'report.docx');
    assert.equal(value.url, 'http://kso.example.com/l/new-1', '上传成功后必须带分享链接');
    assert.equal(value.bytes, 5);
    assert.equal(kso.calls.requestUpload[0].name, 'report.docx');
    assert.equal(kso.calls.requestUpload[0].onNameConflict, '');
    assert.equal(kso.calls.putObject[0].size, 5);
    // 官方三步：commit 只认上传标识与回传值，不再带 name / size。
    assert.equal(kso.calls.commitUpload[0].uploadId, 'up-1');
    assert.deepEqual(kso.calls.commitUpload[0].storeResponse, [
      { name: 'X-Wps3-Info-Token', value: 'tok-1' },
    ]);
  } finally {
    await tmpFile.cleanup();
  }
});

test('上传：同名且别人改过 → 不写任何东西，返回 conflict + decisionToken', async () => {
  const state = {
    items: [{ id: 'f1', name: 'report.docx', isDir: false, mtime: '2026-12-05T00:00:00.000Z', revision: '2', owner: '李四' }],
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
    // 关键：一个字都没往云端写
    assert.equal(kso.calls.requestUpload.length, 0);
    assert.equal(kso.calls.putObject.length, 0);
    assert.equal(kso.calls.commitUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('上传：用户选「保留两者」→ 用不冲突的新名字上传', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, revision: '2', owner: '李四' }] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(first.status, 'conflict');
    const value = await tool.execute({
      filePath: tmpFile.filePath,
      resolution: 'copy',
      decisionToken: first.decisionToken,
    });
    assert.equal(value.status, 'uploaded');
    assert.equal(value.mode, 'copy');
    assert.equal(value.fileName, 'report (1).docx');
    assert.equal(kso.calls.requestUpload[0].name, 'report (1).docx');
    // 副本路径不传 on_name_conflict：名字由客户端算好，不依赖服务端未文档化的枚举值
    assert.equal(kso.calls.requestUpload[0].onNameConflict, '');
  } finally {
    await tmpFile.cleanup();
  }
});

test('上传：用户选「覆盖」→ 带 on_name_conflict=overwrite 与目标 file_id', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, revision: '2', owner: '李四' }] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    const value = await tool.execute({
      filePath: tmpFile.filePath,
      resolution: 'overwrite',
      decisionToken: first.decisionToken,
    });
    assert.equal(value.status, 'uploaded');
    assert.equal(value.mode, 'overwrite');
    assert.equal(kso.calls.requestUpload[0].onNameConflict, 'overwrite');
    // 官方 `file_id`：更新上传时指定文件 id —— 覆盖必须指名道姓，不能只靠同名。
    assert.equal(kso.calls.requestUpload[0].updateFileId, 'f1');
  } finally {
    await tmpFile.cleanup();
  }
});

test('上传：决策期间远端又变了 → 拒绝写入，要求重新发起', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, revision: '2', owner: '李四' }] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(first.status, 'conflict');
    // 用户还在看提示时，别人又保存了一版
    state.items = [{ id: 'f1', name: 'report.docx', isDir: false, revision: '3', owner: '李四' }];

    const value = await tool.execute({
      filePath: tmpFile.filePath,
      resolution: 'overwrite',
      decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_CONFLICT_STALE');
    assert.equal(kso.calls.requestUpload.length, 0, '过期决策不能写任何东西');
  } finally {
    await tmpFile.cleanup();
  }
});

test('上传：令牌与目标不匹配时拒绝（拿 A 的决策去覆盖 B）', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, revision: '2', owner: '李四' }] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  const other = await withTempFile('other.docx', 'world');
  try {
    const first = await tool.execute({ filePath: tmpFile.filePath });
    const value = await tool.execute({
      filePath: other.filePath,
      resolution: 'overwrite',
      decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_DECISION_SCOPE');
  } finally {
    await tmpFile.cleanup();
    await other.cleanup();
  }
});

test('上传：令牌被篡改或伪造 → 拒绝', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, revision: '2', owner: '李四' }] };
  const kso = makeKso(state);
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({
      filePath: tmpFile.filePath,
      resolution: 'overwrite',
      decisionToken: 'forged.token',
    });
    assert.equal(value.ok, false);
    assert.match(value.code, /^DOCS_DECISION_/u);
    assert.equal(kso.calls.requestUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('上传：onConflict=overwrite 遇到「别人改过」仍然要问，单次调用绕不过去', async () => {
  const state = {
    items: [{ id: 'f1', name: 'report.docx', isDir: false, revision: '2', mtime: '2026-12-05T00:00:00.000Z', owner: '李四' }],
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
    assert.equal(kso.calls.requestUpload.length, 0);
  } finally {
    await tmpFile.cleanup();
  }
});

test('上传：onConflict=overwrite 但内容与基线一致时可以直接覆盖', async () => {
  const state = {
    items: [{ id: 'f1', name: 'report.docx', isDir: false, revision: '1', mtime: '2026-12-01T00:00:00.000Z', owner: '张三' }],
    versions: [{ version: 1, mtime: '2026-12-01T00:00:00.000Z', created_by: { name: '张三', id: 'u1' } }],
  };
  const kso = makeKso(state);
  const tool = build(kso, {
    baselines: { async get() { return { version: 1, mtime: '2026-12-01T00:00:00.000Z' }; } },
  });
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({ filePath: tmpFile.filePath, onConflict: 'overwrite' });
    assert.equal(value.status, 'uploaded');
    assert.equal(value.mode, 'overwrite');
    assert.equal(value.conflict.level, CONFLICT.SAME_AS_BASELINE);
  } finally {
    await tmpFile.cleanup();
  }
});

test('上传：本地文件不存在或超限时给出可操作的错误', async () => {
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

test('上传：服务端不认覆盖时把 400008007 翻成「改用保留两者」', async () => {
  const state = { items: [{ id: 'f1', name: 'report.docx', isDir: false, revision: '1', owner: '张三' }] };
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
      filePath: tmpFile.filePath,
      resolution: 'overwrite',
      decisionToken: first.decisionToken,
    });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_UPLOAD_CONFLICT');
    assert.match(value.message, /保留两者/u);
  } finally {
    kso.requestUpload = original;
    await tmpFile.cleanup();
  }
});

test('上传：存储端没回传 X-Wps3-Info-Token → 明确报错，不去提交', async () => {
  const state = { items: [] };
  const kso = makeKso(state);
  const original = kso.putObject.bind(kso);
  // 投递成功，但响应头里没有 store_response_keys 约定的那个字段。
  kso.putObject = async (input, bytes) => ({ ...(await original(input, bytes)), storeResponse: [] });
  const tool = build(kso);
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_UPLOAD_UNSUPPORTED');
    assert.match(value.message, /X-Wps3-Info-Token/u);
    // 没有回传凭据时提交必然失败，与其让服务端回一个看不懂的 400，不如不发。
    assert.equal(kso.calls.commitUpload.length, 0);
  } finally {
    kso.putObject = original;
    await tmpFile.cleanup();
  }
});

test('上传：403 无权限时文案指明 kso.file.readwrite 与当前 scope', async () => {
  const kso = makeKso({ items: [] });
  kso.requestUpload = async () => {
    const err = new DocsError('KSO_403000001', '没有权限', {
      kind: 'permission', reason: 'PERMISSION_DENIED', status: 403, detail: { ksoCode: 403000001 },
    });
    throw err;
  };
  const tool = buildDocsTools({
    kso,
    broker: { async status() { return { connected: true, scope: 'kso.file.read' }; } },
    config: { uploadMaxBytes: 1024 * 1024 },
  }).find((def) => def.name === 'forge_docs_upload');
  const tmpFile = await withTempFile('report.docx', 'hello');
  try {
    const value = await tool.execute({ filePath: tmpFile.filePath });
    assert.equal(value.ok, false);
    assert.equal(value.code, 'DOCS_UPLOAD_FORBIDDEN');
    assert.match(value.message, /kso\.file\.readwrite/u);
    assert.match(value.message, /kso\.file\.read/u);
  } finally {
    await tmpFile.cleanup();
  }
});
