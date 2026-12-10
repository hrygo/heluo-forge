import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { deflateRawSync } from 'node:zlib';

import { createAttachmentStage } from '../src/domains/requirement/attachment-stage.mjs';
import { createKbApi } from '../src/domains/requirement/kb-api.mjs';
import {
  buildMinimalDocxBuffer,
  extractZipEntry,
  parseDocxOutlineAndText,
  quoteLargeJsonIntegers,
} from '../src/domains/requirement/ooxml.mjs';
import { createTemplateStore, DEFAULT_TEMPLATE_KEY } from '../src/domains/requirement/template-store.mjs';
import { createDopClient } from '../src/shared/dop-client.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';
import { createRmpClient } from '../src/shared/rmp-sso.mjs';
import { createSessionRuntime } from '../src/shared/session-runtime.mjs';

function makeLocalServer(t, handler) {
  return new Promise((resolveSrv, rejectSrv) => {
    const srv = createServer(handler);
    srv.on('error', rejectSrv);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      t.after(() => new Promise((done) => srv.close(() => done())));
      resolveSrv(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function makeFakeIam(signedIn = true, token = 'mock-dop-token') {
  return () => ({
    getSession: () => ({ signedIn, principal: { subject: '000001' } }),
    getAccessToken: async () => token,
  });
}

test('ooxml: quoteLargeJsonIntegers preserves >=16-digit IDs and leaves normal values and strings intact', () => {
  const raw = '{"pageId": 900719925474099311, "spaceId":900719925474099300, "arr":[900719925474099555, 42, 0.9814], "note":"colon:900719925474099999 inside string", "neg":-123456789012345678}';
  const quoted = quoteLargeJsonIntegers(raw);
  const parsed = JSON.parse(quoted);

  assert.equal(parsed.pageId, '900719925474099311');
  assert.equal(parsed.spaceId, '900719925474099300');
  assert.equal(parsed.arr[0], '900719925474099555');
  assert.equal(parsed.arr[1], 42);
  assert.equal(parsed.arr[2], 0.9814);
  assert.equal(parsed.note, 'colon:900719925474099999 inside string');
  assert.equal(parsed.neg, '-123456789012345678');
});

test('ooxml: buildMinimalDocxBuffer + parseDocxOutlineAndText handles headings/entities and rejects corrupt or oversized zip', () => {
  const buf = buildMinimalDocxBuffer({
    title: '示例标题 & <测试>',
    headings: [
      { level: 1, text: '1 需求概述' },
      { level: 2, text: '1.1 业务背景' },
      { level: 3, text: '1.1.1 子目标' },
      { level: 5, text: '五级规则 &lt;检查&gt;' },
    ],
    paragraphs: ['第一段说明文本'],
  });
  const parsed = parseDocxOutlineAndText(buf);
  assert.equal(parsed.headingCount, 4);
  assert.equal(parsed.outlineTree.length, 1);
  assert.equal(parsed.outlineTree[0].title, '1 需求概述');
  assert.equal(parsed.outlineTree[0].children[0].children[0].children[0].level, 5);
  assert.ok(parsed.plainText.includes('示例标题 & <测试>'));

  // 支持 Deflate method 8 压缩条目并用小上限测防 Zip Bomb
  const rawXml = Buffer.from('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>', 'utf8');
  const deflated = deflateRawSync(rawXml);
  const nameBuf = Buffer.from('word/document.xml', 'utf8');
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4);
  lh.writeUInt16LE(8, 8);
  lh.writeUInt32LE(deflated.length, 18);
  lh.writeUInt32LE(rawXml.length, 22);
  lh.writeUInt16LE(nameBuf.length, 26);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(8, 10);
  cd.writeUInt32LE(deflated.length, 20);
  cd.writeUInt32LE(rawXml.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + nameBuf.length, 12);
  eocd.writeUInt32LE(lh.length + nameBuf.length + deflated.length, 16);
  const deflatedZip = Buffer.concat([lh, nameBuf, deflated, cd, nameBuf, eocd]);

  const extracted = extractZipEntry(deflatedZip, 'word/document.xml');
  assert.ok(extracted && extracted.toString('utf8').includes('hello'));
  assert.throws(
    () => extractZipEntry(deflatedZip, 'word/document.xml', { maxOutputBytes: 10 }),
    (err) => err.code === ERROR_CODES.PAYLOAD_TOO_LARGE,
  );
  assert.throws(
    () => parseDocxOutlineAndText(Buffer.from('not-a-zip')),
    (err) => err.code === ERROR_CODES.UPSTREAM_SCHEMA_DRIFT,
  );
});

test('kb-api: handles 200 empty body, 18-digit naked IDs, array/wrapped/single shapes, optional auth, HTML drift, and doc expansion', async (t) => {
  let mode = 'single';
  let requireAuth = false;
  const docBuf = buildMinimalDocxBuffer({
    title: '组织结算规范',
    headings: [{ level: 1, text: '审批阈值' }],
    paragraphs: ['大额交易 >= 500000 元需双人复核。'.repeat(20)],
  });

  const baseUrl = await makeLocalServer(t, async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/rdp/vpgatway/aiprovider/api/llm/search') {
      if (requireAuth && req.headers.authorization !== 'Bearer mock-dop-token') {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ status: 401 }));
      }
      if (mode === 'empty') {
        res.writeHead(200, { 'content-length': '0' });
        return res.end();
      }
      if (mode === 'html') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<!doctype html><html><body>SSO Login</body></html>');
      }
      const item = {
        query: '大额',
        sourceText: '大额复核规则',
        sourceName: '示例规范.docx',
        sourcePage: '0',
        score: { type: 'rerank', value: 0.95 },
        pageId: '__BIG_ID_1__',
        spaceId: '__BIG_ID_2__',
        spaceTitle: '需求文档知识库',
      };
      const payload = mode === 'array' ? [item] : (mode === 'wrapped' ? { data: [item] } : item);
      const raw = JSON.stringify(payload)
        .replace('"__BIG_ID_1__"', '900719925474099311')
        .replace('"__BIG_ID_2__"', '900719925474099300');
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(raw);
    }
    if (url.pathname === '/rdp/vpgatway/vrmprovider/rms/api/sso') {
      res.writeHead(302, { 'set-cookie': '_tk=tk-kb-test; Path=/' });
      return res.end();
    }
    if (url.pathname === '/rdp/vpgatway/vrmprovider/rms/newService/listPageByDocVer') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        data: {
          totalRows: 1,
          resultList: [{ doc_id: 'ID-MOCK-2001', sfilename: '示例规范.docx', idoc_type: '业务需求说明书', status: '上架成功' }],
        },
      }));
    }
    if (url.pathname === '/rdp/vpgatway/vrmprovider/rms/api/downloadDoc') {
      res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
      return res.end(docBuf);
    }
    res.writeHead(404);
    return res.end();
  });

  const runtime = createSessionRuntime({
    baseConfig: { enabled: true, apiBaseUrl: baseUrl, authMode: 'iam', requestTimeoutMs: 3000 },
    getIam: makeFakeIam(true),
  });
  t.after(() => runtime.dispose());
  const kbApi = createKbApi({ runtime, getRmpClient: () => runtime.rmpClient });

  mode = 'empty';
  const emptyRes = await kbApi.searchKnowledgeBase({ query: '不存在业务', mode: 'proxy' });
  assert.equal(emptyRes.ok, true);
  assert.equal(emptyRes.hitCount, 0);
  assert.deepEqual(emptyRes.items, []);

  for (const shape of ['single', 'array', 'wrapped']) {
    mode = shape;
    const hitRes = await kbApi.searchKnowledgeBase({ query: '大额', mode: 'proxy' });
    assert.equal(hitRes.hitCount, 1);
    assert.equal(hitRes.items[0].pageId, '900719925474099311');
    assert.equal(hitRes.items[0].spaceId, '900719925474099300');
  }

  requireAuth = true;
  const retriedRes = await kbApi.searchKnowledgeBase({
    query: '大额',
    mode: 'proxy',
    expandDocName: '示例规范.docx',
    maxExpandChars: 1000,
  });
  assert.equal(retriedRes.hitCount, 1);
  assert.ok(retriedRes.expandedDoc);
  assert.equal(retriedRes.expandedDoc.docId, 'ID-MOCK-2001');
  assert.equal(retriedRes.expandedDoc.headingCount, 1);

  requireAuth = false;
  mode = 'html';
  await assert.rejects(
    () => kbApi.searchKnowledgeBase({ query: '大额', mode: 'proxy' }),
    (err) => err.code === ERROR_CODES.UPSTREAM_SCHEMA_DRIFT,
  );
});

test('kb-api: EKB direct search uses built-in functional defaults, filters low scores, expands ..docx filenames, rejects bad mode/ids, and falls back to proxy', async (t) => {
  let ekbMode = 'ok';
  const receivedEkbBodies = [];
  const docBuf = buildMinimalDocxBuffer({
    title: '示例企业_组织结算升级_业务需求说明书_V1.0',
    headings: [{ level: 1, text: '规则正文' }],
    paragraphs: ['保留一级机构双人复核与导出上限审计。'],
  });
  const baseUrl = await makeLocalServer(t, (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/ekb/api/openapi/ai/v1/vector/search') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        try {
          receivedEkbBodies.push(JSON.parse(body));
        } catch {
          receivedEkbBodies.push(null);
        }
        if (ekbMode === 'error-code') {
          res.writeHead(200, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ code: '99', msg: '知识库不存在。' }));
        }
        if (ekbMode === 'server-500') {
          res.writeHead(502);
          return res.end('Bad Gateway');
        }
        const raw = JSON.stringify({
          code: '1',
          msg: '',
          data: [
            {
              query: '审批',
              sourceText: '低分噪声 chunk',
              sourceName: 'noise.docx',
              score: { type: 'rerank', value: 0.0021 },
              pageId: '__ID1__',
              spaceId: '741322260231425739',
            },
            {
              query: '审批',
              sourceText: '高相关切片',
              sourceName: '示例企业_组织结算升级_业务需求说明书_V1.0..docx',
              score: { type: 'rerank', value: 0.985 },
              pageId: '__ID2__',
              spaceId: '741322260231425739',
            },
          ],
        })
          .replace('"__ID1__"', '900719925474099611')
          .replace('"__ID2__"', '900719925474099311');
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(raw);
      });
      return;
    }
    if (url.pathname === '/rdp/vpgatway/aiprovider/api/llm/search') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify([{ sourceText: '代理兜底命中', sourceName: 'proxy.docx', pageId: 900719925474099411 }]));
    }
    if (url.pathname === '/rdp/vpgatway/vrmprovider/rms/api/sso') {
      res.writeHead(302, { 'set-cookie': '_tk=tk-ekb; Path=/' });
      return res.end();
    }
    if (url.pathname === '/rdp/vpgatway/vrmprovider/rms/newService/listPageByDocVer') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const docName = new URLSearchParams(body).get('docName') || '';
        const matched = docName === '示例企业_组织结算升级_业务需求说明书_V1.0.docx'
          ? [{ doc_id: 'ID-MOCK-2001', sfilename: '示例企业_组织结算升级_业务需求说明书_V1.0.docx', status: '上架成功' }]
          : [];
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: { totalRows: matched.length, resultList: matched } }));
      });
      return;
    }
    if (url.pathname === '/rdp/vpgatway/vrmprovider/rms/api/downloadDoc') {
      res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
      return res.end(docBuf);
    }
    res.writeHead(404);
    return res.end();
  });

  // 0. 零 ekb 配置开箱直连：自动使用 DEFAULT_EKB_CONFIG + IAM subject 推导 userId
  const defaultRuntime = createSessionRuntime({
    baseConfig: { enabled: true, apiBaseUrl: baseUrl, authMode: 'iam', requestTimeoutMs: 3000 },
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: 'iam-demo-user' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
  });
  t.after(() => defaultRuntime.dispose());
  const defaultKbApi = createKbApi({ runtime: defaultRuntime, getRmpClient: () => defaultRuntime.rmpClient });
  const outDefault = await defaultKbApi.searchKnowledgeBase({
    query: '审批',
    scope: 'requirement',
    expandDocName: '示例企业_组织结算升级_业务需求说明书_V1.0..docx',
  });
  assert.equal(outDefault.channel, 'ekb-direct');
  assert.equal(outDefault.hitCount, 1);
  assert.equal(receivedEkbBodies[0].tenantId, '741322260231425739');
  assert.equal(receivedEkbBodies[0].appId, 'AIH');
  assert.deepEqual(receivedEkbBodies[0].knowledgeIdList, ['782631951489780631']);
  assert.equal(receivedEkbBodies[0].ipPort, '127.0.0.1:80');
  assert.equal(receivedEkbBodies[0].userId, 'iam-demo-user');
  assert.ok(outDefault.expandedDoc && outDefault.expandedDoc.docId === 'ID-MOCK-2001');

  const runtime = createSessionRuntime({
    baseConfig: {
      enabled: true,
      apiBaseUrl: baseUrl,
      authMode: 'iam',
      requestTimeoutMs: 3000,
      ekb: {
        tenantId: '700000000000000100',
        appId: 'AIH-MOCK',
        userId: 'svc-mock',
        requirementKbIds: ['700000000000000101'],
        architectureKbIds: ['700000000000000102'],
        minScore: 0.35,
      },
    },
    getIam: makeFakeIam(true),
  });
  t.after(() => runtime.dispose());
  const kbApi = createKbApi({ runtime, getRmpClient: () => runtime.rmpClient });

  // 1. EKB 命中 + 过滤 0.0021 + ..docx 规整后命中 listPageByDocVer
  const outOk = await kbApi.searchKnowledgeBase({
    query: '审批',
    expandDocName: '示例企业_组织结算升级_业务需求说明书_V1.0..docx',
  });
  assert.equal(outOk.channel, 'ekb-direct');
  assert.equal(outOk.hitCount, 1);
  assert.equal(outOk.filteredLowScoreCount, 1);
  assert.equal(outOk.items[0].pageId, '900719925474099311');
  assert.ok(outOk.expandedDoc && outOk.expandedDoc.docId === 'ID-MOCK-2001');

  // 2. auto 模式下 EKB 返回 code=99 或 502 时平滑自动降级到 proxy
  ekbMode = 'error-code';
  const outFb = await kbApi.searchKnowledgeBase({ query: '审批', mode: 'auto' });
  assert.equal(outFb.channel, 'rdp-proxy');
  assert.equal(outFb.hitCount, 1);
  assert.ok(outFb.fallbackReason.includes('自动降级'));

  // 3. ekb 强制模式下返回 502 不得静默降级
  ekbMode = 'server-500';
  await assert.rejects(
    () => kbApi.searchKnowledgeBase({ query: '审批', mode: 'ekb' }),
    (err) => err.code === ERROR_CODES.UNAVAILABLE,
  );

  // 4. knowledgeIds 传入拼接串拒绝
  await assert.rejects(
    () => kbApi.searchKnowledgeBase({ query: '审批', knowledgeIds: ['700000000000000100-700000000000000101'] }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
});

test('attachment-stage: downloads .doc (OLE2 flag), enforces maxBytes, rejects invalid IDs and cleans up on dispose', async (t) => {
  const ole2 = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.from('legacy-doc')]);
  const bigChunk = Buffer.alloc(4096, 0x42);

  const baseUrl = await makeLocalServer(t, (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/asd/api/requirement/req-1/attachment') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify([{ id: 'att1234567890', fileName: '方案.doc', fileSize: ole2.length }]));
    }
    if (url.pathname === '/asd/api/requirement/att1234567890/attachment/download') {
      res.writeHead(200, {
        'content-type': 'application/msword',
        'content-disposition': `attachment;filename=${encodeURIComponent('../evil/方案V1.0.doc')}`,
      });
      return res.end(ole2);
    }
    if (url.pathname === '/asd/api/requirement/NOPE/attachment/download') {
      res.writeHead(400, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: 'Common Exception', message: '附件不存在', status: 400 }));
    }
    if (url.pathname === '/asd/api/requirement/BIG/attachment/download') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(bigChunk);
    }
    res.writeHead(404);
    return res.end();
  });

  const stageParent = mkdtempSync(join(os.tmpdir(), 'wb-att-stage-'));
  const stageDir = join(stageParent, 'stage');
  mkdirSync(stageDir, { recursive: true });
  const siblingFile = join(stageDir, 'sibling.txt');
  writeFileSync(siblingFile, 'keep-me');
  t.after(() => rmSync(stageParent, { recursive: true, force: true }));

  const runtime = createSessionRuntime({
    baseConfig: { enabled: true, apiBaseUrl: baseUrl, authMode: 'iam', requestTimeoutMs: 3000 },
    getIam: makeFakeIam(true),
  });
  const stage = createAttachmentStage({
    runtime,
    getDopClient: () => runtime.dopClient,
    stageRootDir: stageDir,
    maxBytes: 1024,
  });

  const listed = await stage.listRequirementAttachments({ requirementId: 'req-1' });
  assert.equal(listed.count, 1);

  const dl = await stage.downloadRequirementAttachment({ requirementId: 'req-1', attachmentId: 'att1234567890' });
  assert.equal(dl.ok, true);
  assert.equal(dl.needsDocConvert, true);
  assert.equal(dl.fileName, '方案V1.0.doc');
  const runPrefix = join(resolve(stageDir), 'run-');
  assert.equal(resolve(dl.localPath).startsWith(runPrefix), true, '附件必须落盘在 stageRootDir 下独占 run-* 子目录');
  const runSubDir = join(
    resolve(stageDir),
    resolve(dl.localPath).slice(resolve(stageDir).length + 1).split(/[\\/]/u)[0],
  );
  assert.equal(existsSync(dl.localPath), true);
  assert.equal(readFileSync(dl.localPath).length, ole2.length);

  await assert.rejects(
    () => stage.downloadRequirementAttachment({ attachmentId: '../bad' }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  await assert.rejects(
    () => stage.downloadRequirementAttachment({ attachmentId: 'NOPE' }),
    (err) => err.code === ERROR_CODES.ITEM_NOT_FOUND,
  );
  await assert.rejects(
    () => stage.downloadRequirementAttachment({ attachmentId: 'BIG' }),
    (err) => err.code === ERROR_CODES.PAYLOAD_TOO_LARGE,
  );

  runtime.dispose();
  assert.equal(existsSync(dl.localPath), false);
  assert.equal(existsSync(runSubDir), false, 'run-* 临时子目录应在 dispose 时被清理');
  assert.equal(existsSync(stageDir), true, '共享 stageRootDir 本体不得被误删');
  assert.equal(existsSync(siblingFile), true, 'stageRootDir 内兄弟文件不得被误删');
});

test('template-store: uses cached-shell by default without entity 137/downloadDoc, supports forceRefresh online fetch and local-preset', async (t) => {
  let pageDataCalls = 0;
  let downloadCalls = 0;
  let forceFailDownload = false;
  const onlineDocx = buildMinimalDocxBuffer({
    title: '在线业务需求说明书V1.6',
    headings: [
      { level: 1, text: '需求概述' },
      { level: 2, text: '背景' },
      { level: 1, text: '业务功能类需求' },
    ],
  });

  const baseUrl = await makeLocalServer(t, (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/aic/api/workbench/doc-brand-profile') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        code: 200,
        data: { orgShortName: '模拟企业', techDeptName: '模拟科技部' },
      }));
    }
    if (url.pathname === '/rdp/vpgatway/vrmprovider/rms/api/sso') {
      res.writeHead(302, { 'set-cookie': '_tk=tk-tpl-test; Path=/' });
      return res.end();
    }
    if (url.pathname === '/rdp/vpgatway/vrmprovider/api/all/pageData') {
      pageDataCalls += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        data: {
          resultList: [
            { iid: 'T-SW', idoc_id: 'DOC-SW', scode: 'TPL-SW', sname: '软件需求说明书', sfilename: '软件需求.docx', ireq_type: '软件需求', ireq_typevpval: '15' },
            { iid: 'T-INIT', idoc_id: 'DOC-INIT', scode: 'TPL-INIT', sname: '（适用项目立项阶段）业务需求方案V1.6', sfilename: '业务需求方案V1.6.docx', ireq_type: '业务需求（项目立项阶段）', ireq_typevpval: '10' },
            { iid: 'T-DD', idoc_id: 'DOC-DD', scode: 'TPL-DD', sname: '详细设计说明书', sfilename: '详细设计.docx', ireq_type: '详细设计', ireq_typevpval: '16' },
            { iid: 'T-V16', idoc_id: 'DOC-V16', scode: 'TPL-V16', sname: '（适用需求分析阶段）业务需求说明书V1.6', sfilename: '业务需求V1.6.docx', ireq_type: '业务需求（需求分析阶段）', ireq_typevpval: '10' },
          ],
        },
      }));
    }
    if (url.pathname === '/rdp/vpgatway/vrmprovider/rms/api/downloadDoc') {
      downloadCalls += 1;
      if (forceFailDownload) {
        res.writeHead(500);
        return res.end('boom');
      }
      res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
      return res.end(onlineDocx);
    }
    res.writeHead(404);
    return res.end();
  });

  const cacheParent = mkdtempSync(join(os.tmpdir(), 'wb-tpl-cache-'));
  const cacheDir = join(cacheParent, 'cache');
  t.after(() => rmSync(cacheParent, { recursive: true, force: true }));

  // 1. 纯离线 / 未配置地址默认基于随包脱敏 OOXML 壳（cached-shell）渲染
  const offlineRuntime = createSessionRuntime({
    baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' },
    getIam: makeFakeIam(false),
  });
  t.after(() => offlineRuntime.dispose());
  const offlineStore = createTemplateStore({
    runtime: offlineRuntime,
    getRmpClient: () => offlineRuntime.rmpClient,
    localTemplateDir: '',
  });
  const offlineList = await offlineStore.listTemplates();
  assert.equal(offlineList.source, 'bundled');
  assert.equal(offlineList.items.length, 2);
  assert.equal(offlineList.items[0].templateId, DEFAULT_TEMPLATE_KEY);
  assert.equal(offlineList.items[0].isDefault, true);
  assert.equal(offlineList.items[1].templateId, 'business-req-initiation-v1.6');
  assert.equal(offlineList.items[1].isDefault, false);
  const offlineTpl = await offlineStore.fetchTemplate();
  assert.equal(offlineTpl.source, 'cached-shell');
  assert.ok(offlineTpl.headingCount >= 40);
  assert.equal(existsSync(offlineTpl.templateDocxPath), true);

  const offlineInitTpl = await offlineStore.fetchTemplate({ templateId: 'business-req-initiation-v1.6' });
  assert.equal(offlineInitTpl.source, 'cached-shell');
  assert.equal(offlineInitTpl.templateId, 'business-req-initiation-v1.6');
  assert.ok(offlineInitTpl.headingCount >= 12);

  // 1b. 本地预置官方模板目录（localTemplateDir）优先于在线与随包中性母版
  const localPresetDir = join(cacheParent, 'local-preset-tpl');
  mkdirSync(localPresetDir, { recursive: true });
  writeFileSync(
    join(localPresetDir, '（适用项目立项阶段）官方业务需求方案V1.6.docx'),
    buildMinimalDocxBuffer({
      title: '本地预置立项官方母版',
      toc: true,
      cover: { orgPlaceholder: 'XXXX项目', docType: '业务需求方案' },
      sections: [{ level: 1, heading: '需求概述', paragraphs: ['本地预置官方样本'] }],
    }),
  );
  const presetStore = createTemplateStore({
    runtime: offlineRuntime,
    getRmpClient: () => offlineRuntime.rmpClient,
    cacheRootDir: join(cacheParent, 'preset-cache'),
    localTemplateDir: localPresetDir,
  });
  const presetResolved = await presetStore.resolveTemplateBuffer({ templateId: 'business-req-initiation-v1.6' });
  assert.equal(presetResolved.source, 'local-preset');
  assert.equal(presetResolved.styleProfile.hasCoverAndToc, true);

  // 2. 在线常态（forceRefresh=false）零调用 entity 137 / downloadDoc，直接结合品牌接口返回 cached-shell；显式 forceRefresh=true 才走在线下载
  const onlineRuntime = createSessionRuntime({
    baseConfig: { enabled: true, apiBaseUrl: baseUrl, authMode: 'iam', requestTimeoutMs: 3000 },
    getIam: makeFakeIam(true),
  });
  const onlineStore = createTemplateStore({
    runtime: onlineRuntime,
    getRmpClient: () => onlineRuntime.rmpClient,
    cacheRootDir: cacheDir,
    localTemplateDir: '',
  });

  const onlineList = await onlineStore.listTemplates();
  assert.equal(onlineList.source, 'cached-shell');
  assert.equal(onlineList.items.length, 2);
  assert.equal(onlineList.items[0].templateId, 'business-req-v1.6');
  assert.ok(onlineList.items[0].name.includes('模拟企业'));
  assert.equal(onlineList.items[1].templateId, 'business-req-initiation-v1.6');
  assert.equal(pageDataCalls, 0, '常态 listTemplates 不应调用 RDP entityid=137');

  const cachedFetch = await onlineStore.fetchTemplate({ templateId: 'business-req-v1.6' });
  assert.equal(cachedFetch.source, 'cached-shell');
  assert.equal(downloadCalls, 0, '常态 fetchTemplate 不应触发 downloadDoc');
  assert.equal(pageDataCalls, 0);

  // 显式 forceRefresh: true 允许走在线实体 137 与 downloadDoc
  const forceList = await onlineStore.listTemplates({ forceOnline: true });
  assert.equal(forceList.source, 'online');
  assert.equal(forceList.items.length, 2, '在线实体 137 必须过滤掉软件需求与详细设计，仅保留 2 个业务需求模板');
  assert.equal(forceList.items[0].templateId, 'T-V16');
  assert.equal(forceList.items[1].templateId, 'T-INIT');

  const firstFetch = await onlineStore.fetchTemplate({ templateId: 'business-req-v1.6', forceRefresh: true });
  assert.equal(firstFetch.source, 'online');
  assert.equal(firstFetch.docId, 'DOC-V16');
  assert.equal(firstFetch.headingCount, 3);
  assert.equal(downloadCalls, 1);

  forceFailDownload = true;
  const fallbackFetch = await onlineStore.fetchTemplate({ templateId: 'T-INIT', forceRefresh: true });
  assert.equal(fallbackFetch.source, 'cached-shell');
  assert.equal(fallbackFetch.templateId, 'business-req-initiation-v1.6');
  assert.ok(fallbackFetch.fallbackReason.includes('回退内置母版'));

  onlineRuntime.dispose();
  assert.equal(existsSync(cacheDir), false);
});

test('dop-client & rmp-sso binary helpers enforce limits cleanly', async (t) => {
  const baseUrl = await makeLocalServer(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html><body>Login Gateway</body></html>');
  });
  const dop = createDopClient({
    apiBaseUrl: baseUrl,
    requestTimeoutMs: 2000,
    getToken: async () => 'mock-dop-token',
  });
  await assert.rejects(
    () => dop.requestDopBinary({ path: '/asd/api/requirement/a/attachment/download' }),
    (err) => err.code === ERROR_CODES.UPSTREAM_SCHEMA_DRIFT,
  );
  const rmp = createRmpClient({
    apiBaseUrl: baseUrl,
    requestTimeoutMs: 2000,
    getSsoToken: async () => 'mock-dop-token',
  });
  assert.throws(
    () => rmp.downloadDoc({ docId: '' }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  await assert.rejects(
    () => rmp.requestBinary({ path: '/rdp/vpgatway/vrmprovider/rms/api/downloadDoc', query: { docId: '1' } }),
    (err) => err.code === ERROR_CODES.RMP_SSO_EXCHANGE_FAILED || err.code === ERROR_CODES.UPSTREAM_SCHEMA_DRIFT,
  );
});
