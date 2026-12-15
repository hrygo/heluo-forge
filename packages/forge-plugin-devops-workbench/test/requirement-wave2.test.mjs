import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';

import { createDeliverableRegistry, DOCX_MIME } from '../src/domains/requirement/deliverable.mjs';
import { createDocRenderer } from '../src/domains/requirement/doc-renderer.mjs';
import {
  buildCustomRunPropsFromBase,
  buildMinimalDocxBuffer,
  extractTemplateStyleProfile,
  extractZipEntry,
  listZipEntries,
  parseDocxOutlineAndText,
  readAllZipEntries,
  renderDocxFromTemplate,
  writeZipBuffer,
} from '../src/domains/requirement/ooxml.mjs';
import {
  BUNDLED_SKILL_RANK,
  DEFAULT_SKILLS_ROOT,
  loadReqClarifySkill,
  parseSkillFrontmatter,
  registerReqClarifySkill,
  REQ_CLARIFY_PROVIDER_NAME,
  REQ_CLARIFY_SKILL_NAME,
} from '../src/domains/requirement/req-clarify-skill.mjs';
import {
  createTemplateStore,
  DEFAULT_ASSETS_TEMPLATES_DIR,
} from '../src/domains/requirement/template-store.mjs';
import { createWorkbenchHttpApi, toNodeRoute, WORKBENCH_API_PREFIX, WORKBENCH_REQUEST_HEADER } from '../src/http.mjs';
import { buildWorkbenchPrompt } from '../src/prompt-builder.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';
import { createSessionRuntime } from '../src/shared/session-runtime.mjs';

const PKG_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));

function makeMinimalZipWithoutDocumentXml() {
  const entries = [
    ['[Content_Types].xml', Buffer.from('<?xml version="1.0"?><Types/>', 'utf8')],
  ];
  const nameBuf = Buffer.from(entries[0][0], 'utf8');
  const data = entries[0][1];
  const lh = Buffer.alloc(30);
  lh.writeUInt32LE(0x04034b50, 0);
  lh.writeUInt16LE(20, 4);
  lh.writeUInt32LE(data.length, 18);
  lh.writeUInt32LE(data.length, 22);
  lh.writeUInt16LE(nameBuf.length, 26);

  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(20, 4);
  cd.writeUInt16LE(20, 6);
  cd.writeUInt32LE(data.length, 20);
  cd.writeUInt32LE(data.length, 24);
  cd.writeUInt16LE(nameBuf.length, 28);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cd.length + nameBuf.length, 12);
  eocd.writeUInt32LE(lh.length + nameBuf.length + data.length, 16);

  return Buffer.concat([lh, nameBuf, data, cd, nameBuf, eocd]);
}

test('assets/templates: 2 bundled business-req template specs exist as plain UTF-8 JSON (no binary .docx) and build Heading1~5 + tables', async (t) => {
  const expectedSpecs = [
    { key: 'business-req-v1.6', specFile: 'business-req-v1.6.template.json', minHeadings: 41, minTables: 14 },
    { key: 'business-req-initiation-v1.6', specFile: 'business-req-initiation-v1.6.template.json', minHeadings: 12, minTables: 5 },
  ];

  const forbiddenTerms = [
    '\u534e\u590f',
    '\u91d1\u878d\u79d1\u6280\u90e8',
    '\x68\x78\x62.com',
    'rdp.\x68\x78\x62',
    'image1.png',
  ];
  const assetsDir = join(PKG_DIR, 'assets', 'templates');
  assert.equal(resolve(assetsDir), resolve(DEFAULT_ASSETS_TEMPLATES_DIR));
  const dirFiles = readdirSync(assetsDir);
  assert.equal(dirFiles.some((f) => /\.docx$/iu.test(f)), false, '仓库 assets/templates/ 必须以明文 .template.json 存库，禁止残留二进制 .docx');
  assert.equal(dirFiles.includes('software-req.template.json'), false, '不应保留非业务需求的软件需求模板');
  assert.equal(dirFiles.includes('detail-design.template.json'), false, '不应保留非业务需求的详细设计模板');
  assert.deepEqual(
    dirFiles.filter((f) => f.endsWith('.template.json')).sort(),
    expectedSpecs.map((s) => s.specFile).sort(),
  );
  assert.deepEqual(
    dirFiles.filter((f) => f.endsWith('.ooxml-shell.json')).sort(),
    ['business-req-initiation-v1.6.ooxml-shell.json', 'business-req-v1.6.ooxml-shell.json'],
  );

  for (const spec of expectedSpecs) {
    const filePath = join(assetsDir, spec.specFile);
    assert.equal(existsSync(filePath), true, `缺少内置模板明文规格: ${spec.specFile}`);
    const parsedSpec = JSON.parse(readFileSync(filePath, 'utf8'));
    const buf = buildMinimalDocxBuffer(parsedSpec);
    const entries = listZipEntries(buf);
    assert.equal(entries.some((e) => e.startsWith('word/media/')), false, `${spec.specFile} 禁止包含 word/media 图片`);
    assert.equal(entries.some((e) => e.startsWith('docProps/')), false, `${spec.specFile} 禁止包含 docProps 作者元数据`);
    assert.ok(entries.includes('[Content_Types].xml'));
    assert.ok(entries.includes('word/document.xml'));
    assert.ok(entries.includes('word/styles.xml'));

    const parsed = parseDocxOutlineAndText(buf);
    assert.ok(parsed.headingCount >= spec.minHeadings, `${spec.specFile} headingCount 不足`);
    assert.ok(parsed.tableCount >= spec.minTables, `${spec.specFile} tableCount 不足`);
    for (const term of forbiddenTerms) {
      assert.equal(parsed.plainText.toLowerCase().includes(term.toLowerCase()), false, `${spec.specFile} 含有禁止词: ${term}`);
    }

    const shellJson = JSON.parse(readFileSync(join(assetsDir, `${spec.key}.ooxml-shell.json`), 'utf8'));
    const shellText = JSON.stringify(shellJson);
    const trimmedPrefix = String(shellJson.documentShell?.prefixXml ?? '').trim();
    assert.equal(trimmedPrefix.endsWith('</w:p>') || trimmedPrefix.endsWith('</w:tbl>'), true, `${spec.key}.ooxml-shell.json 的 prefixXml 必须合法闭合`);
    for (const term of forbiddenTerms.filter((item) => item !== 'image1.png')) {
      assert.equal(shellText.toLowerCase().includes(term.toLowerCase()), false, `${spec.key}.ooxml-shell.json 含有禁止词: ${term}`);
    }
  }

  // 默认 createTemplateStore 自动装配 assets/templates/*.ooxml-shell.json（cached-shell）并返回完整标准大纲
  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  t.after(() => runtime.dispose());
  const store = createTemplateStore({ runtime, getRmpClient: () => null, localTemplateDir: '' });
  const fetched = await store.fetchTemplate({ templateId: 'business-req-v1.6' });
  assert.equal(fetched.source, 'cached-shell');
  assert.equal(fetched.headingCount, 41);
  const loadedBuf = readFileSync(fetched.templateDocxPath);
  const loadedEntries = listZipEntries(loadedBuf);
  assert.equal(loadedEntries.includes('word/theme/theme1.xml'), true);
  assert.equal(loadedEntries.includes('word/styles.xml'), true);
  assert.equal(loadedEntries.includes('word/numbering.xml'), true);
  assert.equal(loadedEntries.includes('word/footer2.xml'), true);
  assert.equal(parseDocxOutlineAndText(loadedBuf).tableCount >= 2, true);

  const fetchedInit = await store.fetchTemplate({ templateId: 'business-req-initiation-v1.6' });
  assert.equal(fetchedInit.source, 'cached-shell');
  assert.equal(fetchedInit.templateId, 'business-req-initiation-v1.6');
  assert.equal(fetchedInit.headingCount, 12);
  assert.equal(parseDocxOutlineAndText(readFileSync(fetchedInit.templateDocxPath)).tableCount >= 2, true);
});

test('doc-renderer & ooxml-shell: 动态注入 doc-brand-profile PNG Logo 与企业称呼，无损保留 22 部件并零占位符残留', async (t) => {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunk = (type, data) => {
    const tBuf = Buffer.from(type, 'ascii');
    const len = Buffer.allocUnsafe(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.allocUnsafe(4);
    crc.writeUInt32BE(crc32(Buffer.concat([tBuf, data])) >>> 0, 0);
    return Buffer.concat([len, tBuf, data, crc]);
  };
  const ihdr = Buffer.from([0, 0, 0, 4, 0, 0, 0, 4, 8, 2, 0, 0, 0]);
  const raw = Buffer.alloc(4 * (1 + 4 * 3), 0x42);
  for (let r = 0; r < 4; r += 1) raw[r * 13] = 0;
  const brandPng = Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  const brandSha = createHash('sha256').update(brandPng).digest('hex');

  const brandServer = createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/aic/api/workbench/doc-brand-profile') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        code: 200,
        data: {
          profileVersion: 'test-brand-1',
          orgName: '测试企业',
          orgShortName: '测试企业',
          techDeptName: '测试科技部',
          uiLabels: { workbenchTitle: 'DOP 工作台', dopPlatformName: 'DOP', rdpPlatformName: 'RDP' },
          logo: { mimeType: 'image/png', pngBase64: brandPng.toString('base64'), sha256: brandSha, widthPx: 204, heightPx: 48, extentCx: 1943100, extentCy: 457200 },
        },
      }));
    }
    res.writeHead(404);
    return res.end();
  });
  await new Promise((r) => brandServer.listen(0, '127.0.0.1', r));
  t.after(() => brandServer.close());
  const baseUrl = `http://127.0.0.1:${brandServer.address().port}`;

  const outDir = mkdtempSync(join(os.tmpdir(), 'wb-shell-brand-out-'));
  t.after(() => rmSync(outDir, { recursive: true, force: true }));

  const runtime = createSessionRuntime({
    baseConfig: { enabled: true, apiBaseUrl: baseUrl, authMode: 'iam', requestTimeoutMs: 5000 },
    getIam: () => ({
      getSession: () => ({ signedIn: true, principal: { subject: '000001' } }),
      getAccessToken: async () => 'mock-dop-token',
    }),
  });
  t.after(() => runtime.dispose());
  const tplStore = createTemplateStore({ runtime, getRmpClient: () => null, localTemplateDir: '' });
  const dlvReg = createDeliverableRegistry({ runtime, allowedRoots: [outDir] });
  const renderer = createDocRenderer({ runtime, templateStore: tplStore, deliverableRegistry: dlvReg, defaultOutputDir: outDir });

  for (const tplId of ['business-req-v1.6', 'business-req-initiation-v1.6']) {
    const outPath = join(outDir, `${tplId}.docx`);
    const res = await renderer.renderDocument({
      docTitle: `测试业务文档-${tplId}`,
      templateId: tplId,
      outputPath: outPath,
      coverSubject: '测试协同专项',
      version: 'V1.0.0',
      date: '2026-12-09',
      author: '测试撰写人',
      reviewer: '测试审核人',
      revisionSummary: '验证壳注入渲染',
      sections: [
        { level: 1, heading: '需求概述' },
        { level: 2, heading: '背景', paragraphs: ['结合品牌档案渲染验证，由{{TECH_DEPT_NAME}}统筹评估。'] },
      ],
    });
    assert.equal(res.templateSource, 'cached-shell');
    const outBuf = readFileSync(outPath);
    const outEntries = listZipEntries(outBuf);
    assert.equal(outEntries.includes('word/theme/theme1.xml'), true);
    assert.equal(outEntries.includes('word/styles.xml'), true);
    assert.equal(outEntries.includes('word/numbering.xml'), true);
    assert.equal(outEntries.includes('word/footer2.xml'), true);
    const actualLogo = extractZipEntry(outBuf, 'word/media/image1.png');
    assert.ok(actualLogo && actualLogo.equals(brandPng), `${tplId} 输出 PNG Logo 必须与注入品牌 PNG 逐字节一致`);

    const docXml = extractZipEntry(outBuf, 'word/document.xml').toString('utf8');
    const hdrXmls = outEntries
      .filter((e) => /^word\/header\d*\.xml$/u.test(e))
      .map((e) => extractZipEntry(outBuf, e).toString('utf8'));
    const combinedXml = [docXml, ...hdrXmls].join('\n');
    for (const token of ['{{ORG_SHORT_NAME}}', '{{TECH_DEPT_NAME}}', '{{COVER_SUBJECT}}', '{{REV_']) {
      assert.equal(combinedXml.includes(token), false, `${tplId} 存在未替换占位符: ${token}`);
    }
    assert.ok(docXml.includes('w:headerReference'), `${tplId} 必须保留页眉引用 w:headerReference`);
    assert.ok(docXml.includes('w:footerReference'), `${tplId} 必须保留页脚引用 w:footerReference`);
    assert.ok(combinedXml.includes('测试企业'));
    assert.ok(combinedXml.includes('测试协同专项'));
    assert.ok(combinedXml.includes('测试撰写人'));
    assert.ok(combinedXml.includes('测试科技部'));
  }
});

test('doc-renderer & ooxml: 保留母版样式/封面/编号/表格配色并确定性套壳渲染及一步交付', async (t) => {
  const baseSpec = JSON.parse(readFileSync(join(PKG_DIR, 'assets', 'templates', 'business-req-initiation-v1.6.template.json'), 'utf8'));
  const baseBuf = buildMinimalDocxBuffer(baseSpec);

  // 在模拟企业母版中人为附加自定义媒体资源与页眉，验证套壳过程 100% 无损保留非正文 ZIP 部件
  const entries = readAllZipEntries(baseBuf);
  entries.push(
    { entryName: 'word/header1.xml', data: Buffer.from('<?xml version="1.0" encoding="UTF-8"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>DOC-HEADER</w:t></w:r></w:p></w:hdr>', 'utf8'), method: 8 },
    { entryName: 'word/media/custom-mark.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), method: 0 },
  );
  const enrichedMasterBuf = writeZipBuffer(entries, { compress: true });
  const masterProfile = extractTemplateStyleProfile(enrichedMasterBuf);
  assert.equal(masterProfile.hasCoverAndToc, true);
  assert.equal(masterProfile.hasAutoNumbering, true);
  assert.equal(masterProfile.defaultTableStyle.headerFill, '0070C0');

  const presetDir = mkdtempSync(join(os.tmpdir(), 'wb-render-preset-'));
  const outDir = mkdtempSync(join(os.tmpdir(), 'wb-render-out-'));
  t.after(() => {
    rmSync(presetDir, { recursive: true, force: true });
    rmSync(outDir, { recursive: true, force: true });
  });
  writeFileSync(join(presetDir, '（适用项目立项阶段）标准方案母版.docx'), enrichedMasterBuf);

  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  t.after(() => runtime.dispose());
  const tplStore = createTemplateStore({ runtime, getRmpClient: () => null, localTemplateDir: presetDir });
  const dlvReg = createDeliverableRegistry({ runtime, allowedRoots: [outDir] });
  const renderer = createDocRenderer({ runtime, templateStore: tplStore, deliverableRegistry: dlvReg, defaultOutputDir: outDir });

  const renderResult = await renderer.renderDocument({
    docTitle: '协同调度优化业务需求方案',
    templateId: 'business-req-initiation-v1.6',
    coverSubject: '协同调度专项',
    version: 'V1.0.1',
    date: '2026-12-08',
    author: '示例用户1',
    reviewer: '示例用户2',
    revisionSummary: '完成需求收敛初稿',
    reqCode: 'REQ-MOCK-1009',
    sourceRefs: ['REQ-MOCK-1009'],
    sections: [
      { level: 1, heading: '1 需求概述' },
      { level: 2, heading: '1.1 背景', paragraphs: ['首段背景说明。\n次段补充说明。'] },
      {
        level: 2,
        heading: '功能范围',
        tables: [{
          caption: '1、调度平台',
          headerFill: '0070C0',
          headerColor: 'FFFFFF',
          headers: ['序号', '模块', '功能', '功能说明'],
          rows: [['1', '工作台', '需求协同', '端到端追踪']],
        }],
      },
      {
        level: 1,
        heading: '6 非功能性需求',
        tables: [{
          colCount: 2,
          matrixRows: [
            [{ text: '业务连续性（容灾）要求', rowSpan: 2, bold: true, align: 'center' }, '恢复时间目标（RTO）：<= 30 分钟'],
            ['恢复点目标（RPO）：<= 5 分钟'],
            [{ text: '安全性要求', bold: true, align: 'center' }, '脱敏与审计'],
          ],
        }],
      },
    ],
  });

  assert.equal(renderResult.ok, true);
  assert.equal(renderResult.templateSource, 'local-preset');
  assert.equal(renderResult.sectionCount, 4);
  assert.equal(renderResult.tableCount, 2);
  assert.match(renderResult.delivery.deliveryId, /^dlv_[a-f0-9]{24}$/u);

  const outBuf = readFileSync(renderResult.docxPath);
  const outEntries = listZipEntries(outBuf);
  assert.equal(outEntries.includes('word/header1.xml'), true, '必须无损保留母版页眉');
  assert.equal(outEntries.includes('word/media/custom-mark.png'), true, '必须无损保留母版多媒体部件');
  assert.equal(outEntries.includes('word/numbering.xml'), true, '必须保留多级自动编号部件');
  assert.equal(outEntries.includes('word/footer1.xml'), true, '必须保留母版页脚部件');

  const outSettings = extractZipEntry(outBuf, 'word/settings.xml')?.toString('utf8') || '';
  assert.ok(outSettings.includes('updateFields'), '必须注入目录自动刷新标记');

  const outDocXml = extractZipEntry(outBuf, 'word/document.xml').toString('utf8');
  assert.ok(outDocXml.includes('0070C0'), '必须保留立项蓝底表格样式');
  assert.ok(outDocXml.includes('w:vMerge'), '复杂合并表必须正确输出 vMerge');

  const outParsed = parseDocxOutlineAndText(outBuf);
  assert.deepEqual(outParsed.headings.map((h) => h.text), ['需求概述', '背景', '功能范围', '非功能性需求'], '启用自动编号的标题应剥离手工数字前缀防双编号');
  assert.ok(outParsed.plainText.includes('协同调度专项'), '封面主体占位符应替换为实际业务名称');
  assert.ok(outParsed.plainText.includes('完成需求收敛初稿'), '版本修订历史表应写入修订摘要');

  // 反向测试：空 sections 与非法扩展名拒收
  await assert.rejects(
    () => renderer.renderDocument({ docTitle: 'bad', sections: [] }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  await assert.rejects(
    () => renderer.renderDocument({ docTitle: 'bad', sections: [{ heading: 'A' }], outputPath: join(outDir, 'bad.txt') }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  void renderDocxFromTemplate;
});

test('req-clarify-skill: loads bundled SKILL.md, rejects broken frontmatter, registers idempotently, and degrades cleanly', async () => {
  const loaded = loadReqClarifySkill({ skillsRoot: DEFAULT_SKILLS_ROOT });
  assert.equal(loaded.name, REQ_CLARIFY_SKILL_NAME);
  assert.ok(loaded.description.length > 20);
  assert.equal(loaded.resourceBase.kind, 'directory');
  assert.equal(existsSync(join(loaded.resourceBase.path, 'references', 'clarification-protocol.md')), true);
  assert.equal(existsSync(join(loaded.resourceBase.path, 'references', 'v16-writing-guide.md')), true);
  assert.equal(existsSync(join(loaded.resourceBase.path, 'references', 'tpl-business-req-v1.6.md')), true);
  assert.equal(existsSync(join(loaded.resourceBase.path, 'references', 'tpl-business-req-initiation-v1.6.md')), true);
  assert.ok(loaded.body.includes('forge_workbench_kb_search'));
  assert.ok(loaded.body.includes('forge_workbench_doc_render'));

  // 反向 frontmatter 变异必败
  assert.throws(() => parseSkillFrontmatter('# no frontmatter'), /缺少前导 YAML frontmatter/);
  assert.throws(() => parseSkillFrontmatter('---\nname: req-clarify\n'), /缺少闭合/);
  assert.throws(() => parseSkillFrontmatter('---\nname: wrong-name\ndescription: x\n---\n# Title\n'), /不一致/);
  assert.throws(() => parseSkillFrontmatter('---\nname: req-clarify\ndescription: |\n---\n# Title\n'), /单行字符串/);
  assert.throws(() => parseSkillFrontmatter('---\nname: req-clarify\ndescription: |\n  line\n---\n# Title\n'), /有效键值对/);

  // 1. 缺失 skills 服务安全降级
  const unavail = registerReqClarifySkill(null);
  assert.equal(unavail.registered, false);
  assert.equal(unavail.mode, 'unavailable');
  unavail.dispose();

  // 2. registerProvider 主路径 + source/rank/invocation + get 契约 + 幂等与注销后可重挂
  const providers = [];
  const providerSvc = {
    registerProvider(factory) {
      const p = factory();
      providers.push(p);
      return () => {
        const idx = providers.indexOf(p);
        if (idx >= 0) providers.splice(idx, 1);
      };
    },
  };
  const h1 = registerReqClarifySkill(providerSvc);
  const h2 = registerReqClarifySkill(providerSvc);
  assert.equal(h1, h2, '同 skills 服务实例重复注册必须幂等返回同一句柄');
  assert.equal(providers.length, 1);
  assert.equal(providers[0].name, REQ_CLARIFY_PROVIDER_NAME);

  const listed = await providers[0].list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].source, 'bundled');
  assert.equal(listed[0].rank, BUNDLED_SKILL_RANK);
  assert.deepEqual(listed[0].invocation, { modelInvocable: true, userInvocable: true });
  assert.equal(listed[0].content, undefined, '发现面 list() 不应携带正文 content');

  const gotByCandidate = await providers[0].get(listed[0]);
  assert.ok(gotByCandidate.content.includes('需求多轮澄清与规范文档交付'));
  const gotByStr = await providers[0].get('req-clarify');
  assert.equal(gotByStr.name, 'req-clarify');
  assert.equal(await providers[0].get('other-skill'), undefined);

  h1.dispose();
  assert.equal(providers.length, 0);
  const h3 = registerReqClarifySkill(providerSvc);
  assert.equal(h3.registered, true);
  assert.equal(providers.length, 1);
  h3.dispose();

  // 3. direct register() 回退路径
  const directItems = [];
  const directSvc = {
    register(def) {
      directItems.push(def);
      return () => {
        const idx = directItems.indexOf(def);
        if (idx >= 0) directItems.splice(idx, 1);
      };
    },
  };
  const hd = registerReqClarifySkill(directSvc);
  assert.equal(hd.mode, 'direct');
  assert.equal(directItems.length, 1);
  assert.equal(directItems[0].source, 'custom');
  assert.ok(directItems[0].content.includes('ask_user_question'));
  hd.dispose();
  assert.equal(directItems.length, 0);
});

test('deliverable: validates valid .docx, enforces security guards (symlink/traversal/corrupt/empty), bounds to 100 entries, and clears on dispose', (t) => {
  const tmpRoot = mkdtempSync(join(os.tmpdir(), 'wb-deliver-'));
  const outsideDir = mkdtempSync(join(os.tmpdir(), 'wb-deliver-outside-'));
  t.after(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  const validBuf = buildMinimalDocxBuffer({
    title: '示例组织流转优化需求说明书',
    headings: [
      { level: 1, text: '需求概述' },
      { level: 2, text: '背景' },
      { level: 1, text: '业务功能类需求' },
    ],
    paragraphs: ['已完成三轮封闭澄清并对齐确认书。'],
  });

  const validPath = join(tmpRoot, '示例业务需求V1.6.docx');
  writeFileSync(validPath, validBuf);

  const outsidePath = join(outsideDir, 'outside.docx');
  writeFileSync(outsidePath, validBuf);

  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  const registry = createDeliverableRegistry({ runtime, allowedRoots: [tmpRoot] });

  // 成功交付与读回校验
  const okRes = registry.deliverDocument({
    docTitle: '示例组织流转优化需求说明书',
    templateName: '业务需求说明书（V1.6）',
    docxPath: validPath,
    markdownPath: join(tmpRoot, 'draft.md'),
    sourceRefs: ['REQ-MOCK-1009', '《组织结算历史规范》'],
    reqCode: 'REQ-MOCK-1009',
  });
  assert.equal(okRes.ok, true);
  assert.match(okRes.delivery.deliveryId, /^dlv_[a-f0-9]{24}$/u);
  assert.equal(okRes.delivery.byteSize, validBuf.length);
  assert.equal(okRes.delivery.sectionCount, 3);
  assert.equal(okRes.delivery.reqCode, 'REQ-MOCK-1009');
  assert.ok(okRes.delivery.downloadUrl.endsWith(`/${okRes.delivery.deliveryId}/download`));

  const bin = registry.readDeliveryBinary(okRes.delivery.deliveryId);
  assert.equal(bin.contentType, DOCX_MIME);
  assert.equal(Buffer.compare(bin.buffer, validBuf), 0);

  // 反向拦截图谱：全报 INVALID_DELIVERABLE
  assert.throws(
    () => registry.deliverDocument({ docTitle: 'x', templateName: 't', docxPath: join(tmpRoot, 'missing.docx') }),
    (err) => err.code === ERROR_CODES.INVALID_DELIVERABLE,
  );
  const subDirPath = join(tmpRoot, 'dir.docx');
  mkdirSync(subDirPath);
  assert.throws(
    () => registry.deliverDocument({ docTitle: 'x', templateName: 't', docxPath: subDirPath }),
    (err) => err.code === ERROR_CODES.INVALID_DELIVERABLE,
  );
  const txtPath = join(tmpRoot, 'not-docx.txt');
  writeFileSync(txtPath, validBuf);
  assert.throws(
    () => registry.deliverDocument({ docTitle: 'x', templateName: 't', docxPath: txtPath }),
    (err) => err.code === ERROR_CODES.INVALID_DELIVERABLE,
  );
  const emptyPath = join(tmpRoot, 'empty.docx');
  writeFileSync(emptyPath, Buffer.alloc(0));
  assert.throws(
    () => registry.deliverDocument({ docTitle: 'x', templateName: 't', docxPath: emptyPath }),
    (err) => err.code === ERROR_CODES.INVALID_DELIVERABLE,
  );
  const fakeZipPath = join(tmpRoot, 'fake.docx');
  writeFileSync(fakeZipPath, Buffer.from('not-a-zip-file', 'utf8'));
  assert.throws(
    () => registry.deliverDocument({ docTitle: 'x', templateName: 't', docxPath: fakeZipPath }),
    (err) => err.code === ERROR_CODES.INVALID_DELIVERABLE,
  );
  const missingDocXmlPath = join(tmpRoot, 'incomplete.docx');
  writeFileSync(missingDocXmlPath, makeMinimalZipWithoutDocumentXml());
  assert.throws(
    () => registry.deliverDocument({ docTitle: 'x', templateName: 't', docxPath: missingDocXmlPath }),
    (err) => err.code === ERROR_CODES.INVALID_DELIVERABLE,
  );
  assert.throws(
    () => registry.deliverDocument({ docTitle: 'x', templateName: 't', docxPath: outsidePath }),
    (err) => err.code === ERROR_CODES.INVALID_DELIVERABLE,
  );

  // 确定性注入符号链接拦截测试（免 Windows SeCreateSymbolicLinkPrivilege 权限限制）
  const symlinkRuntime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  const symlinkReg = createDeliverableRegistry({
    runtime: symlinkRuntime,
    allowedRoots: [tmpRoot],
    fsOps: {
      lstatSync: () => ({ isSymbolicLink: () => true, isFile: () => false, size: 128 }),
    },
  });
  assert.throws(
    () => symlinkReg.deliverDocument({ docTitle: 'x', templateName: 't', docxPath: validPath }),
    (err) => err.code === ERROR_CODES.INVALID_DELIVERABLE && err.message.includes('符号链接'),
  );
  symlinkRuntime.dispose();

  // 有界 100 条注册上限与淘汰
  for (let i = 0; i < 105; i += 1) {
    registry.deliverDocument({ docTitle: `doc-${i}`, templateName: 'V1.6', docxPath: validPath });
  }
  assert.equal(registry.size, 100);
  assert.throws(
    () => registry.readDeliveryBinary(okRes.delivery.deliveryId),
    (err) => err.code === ERROR_CODES.NOT_FOUND,
  );

  // 下载前实时校验：原文件删除后应报 NOT_FOUND
  const latestRes = registry.deliverDocument({ docTitle: 'latest', templateName: 'V1.6', docxPath: validPath });
  unlinkSync(validPath);
  assert.throws(
    () => registry.readDeliveryBinary(latestRes.delivery.deliveryId),
    (err) => err.code === ERROR_CODES.NOT_FOUND,
  );

  // dispose 清空交付索引
  writeFileSync(validPath, validBuf);
  const beforeDispose = registry.deliverDocument({ docTitle: 'cleanup', templateName: 'V1.6', docxPath: validPath });
  assert.equal(registry.size, 100);
  runtime.dispose();
  assert.equal(registry.size, 0);
  assert.throws(
    () => registry.readDeliveryBinary(beforeDispose.delivery.deliveryId),
    (err) => err.code === ERROR_CODES.UNAVAILABLE,
  );
});

test('http: supports /templates, /requirements/:id/attachments, and /deliverables/:deliveryId/download binary streaming', async (t) => {
  const tmpRoot = mkdtempSync(join(os.tmpdir(), 'wb-http-bin-'));
  t.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

  const sampleDocx = buildMinimalDocxBuffer({
    title: 'HTTP 下载验证',
    headings: [{ level: 1, text: '需求概述' }],
    paragraphs: ['二进制完整性校验样本'],
  });
  const samplePath = join(tmpRoot, '需求说明书 V1.6.docx');
  writeFileSync(samplePath, sampleDocx);

  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  t.after(() => runtime.dispose());
  const deliverables = createDeliverableRegistry({ runtime, allowedRoots: [tmpRoot] });
  const delivered = deliverables.deliverDocument({
    docTitle: '需求说明书 V1.6',
    templateName: '业务需求说明书（V1.6）',
    docxPath: samplePath,
  });

  const api = createWorkbenchHttpApi({
    endpointKind: 'enterprise',
    async listTemplates() {
      return { ok: true, source: 'bundled', items: [{ templateId: 'business-req-v1.6', isDefault: true }] };
    },
    async listRequirementAttachments({ requirementId }) {
      return { ok: true, requirementId, count: 1, items: [{ attachmentId: 'att-01', fileName: 'spec.docx' }] };
    },
    readDeliveryBinary(id) {
      return deliverables.readDeliveryBinary(id);
    },
  }, {
    getConnection: () => ({ admit: () => ({ peer: { principal: { kind: 'owner' } } }) }),
  });

  const handler = toNodeRoute(api);
  async function invokeRaw(method, url, headers = { [WORKBENCH_REQUEST_HEADER]: '1' }) {
    const req = { method, url, headers, body: '' };
    const res = {
      statusCode: 200,
      headers: {},
      body: null,
      setHeader(k, v) {
        this.headers[k.toLowerCase()] = v;
      },
      end(payload) {
        this.body = payload;
        this.writableEnded = true;
      },
    };
    await handler(req, res);
    return res;
  }

  // 1. GET /templates
  const tplRes = await invokeRaw('GET', `${WORKBENCH_API_PREFIX}/templates`);
  assert.equal(tplRes.statusCode, 200);
  const tplJson = JSON.parse(tplRes.body);
  assert.equal(tplJson.items[0].templateId, 'business-req-v1.6');

  // 2. GET /requirements/:id/attachments（URL 解码验证）
  const attRes = await invokeRaw('GET', `${WORKBENCH_API_PREFIX}/requirements/REQ%201009/attachments`);
  assert.equal(attRes.statusCode, 200);
  assert.equal(JSON.parse(attRes.body).requirementId, 'REQ 1009');

  // 非法 URL 编码返回 400
  const badUrlRes = await invokeRaw('GET', `${WORKBENCH_API_PREFIX}/requirements/%E0%A4%A/attachments`);
  assert.equal(badUrlRes.statusCode, 400);
  assert.equal(JSON.parse(badUrlRes.body).error.code, ERROR_CODES.BAD_REQUEST);

  // 3. GET /deliverables/:deliveryId/download 二进制流
  const dlRes = await invokeRaw('GET', `${WORKBENCH_API_PREFIX}${delivered.delivery.downloadUrl.replace(WORKBENCH_API_PREFIX, '')}`);
  assert.equal(dlRes.statusCode, 200);
  assert.equal(dlRes.headers['cache-control'], 'no-store');
  assert.equal(dlRes.headers['x-content-type-options'], 'nosniff');
  assert.equal(dlRes.headers['access-control-allow-origin'], undefined);
  assert.equal(dlRes.headers['content-type'], DOCX_MIME);
  assert.ok(dlRes.headers['content-disposition'].includes("filename*=UTF-8''"));
  assert.equal(Buffer.isBuffer(dlRes.body), true);
  assert.equal(Buffer.compare(dlRes.body, sampleDocx), 0);

  // 缺头 403 / 错方法 405 / 不存在 deliveryId 404
  const noHdr = await invokeRaw('GET', `${WORKBENCH_API_PREFIX}/templates`, {});
  assert.equal(noHdr.statusCode, 403);
  const badMethod = await invokeRaw('POST', `${WORKBENCH_API_PREFIX}/templates`);
  assert.equal(badMethod.statusCode, 405);
  const missingDl = await invokeRaw('GET', `${WORKBENCH_API_PREFIX}/deliverables/dlv_000000000000000000000000/download`);
  assert.equal(missingDl.statusCode, 404);
});

test('prompt-builder: req.clarify.start handles pure idea, platform-only, mixed inputs, caps, and validation', () => {
  // 1. 纯自由诉求（一句话新建等价路径）
  const pureIdea = buildWorkbenchPrompt({
    actionKey: 'req.clarify.start',
    templateId: 'business-req-v1.6',
    templateName: '业务需求说明书（V1.6）',
    ownerName: '示例用户1',
    idea: '为组织账户新增交易流水自助批量导出及水印审计能力',
  });
  assert.equal(pureIdea.meta.promptKind, 'req.clarify.start');
  assert.equal(pureIdea.meta.docCount, 0);
  assert.ok(pureIdea.prompt.includes('req-clarify'));
  assert.ok(pureIdea.prompt.includes('tpl-business-req-v1.6.md'));
  assert.ok(pureIdea.prompt.includes('forge_workbench_kb_search'));
  assert.ok(pureIdea.prompt.includes('forge_workbench_doc_render'));
  assert.ok(pureIdea.prompt.includes('业务需求说明书（V1.6）'));
  assert.ok(pureIdea.prompt.includes('无平台参考资料'));

  // 2. 立项模板 + 混合多源坐标 + 本地附件摘要
  const mixed = buildWorkbenchPrompt({
    actionKey: 'req.clarify.start',
    templateId: 'business-req-initiation-v1.6',
    templateName: '（适用项目立项阶段）业务需求方案V1.6',
    rmpDocs: [
      {
        docId: '90001001',
        docName: '企业清分历史说明书',
        docVer: '2.0',
        sections: [{ scode: '3.1', sname: '核心规则' }],
      },
    ],
    requirements: [
      {
        requirementId: 'req-uuid-1',
        no: 'REQ-MOCK-1009',
        name: '跨境汇款优化',
        attachments: [{ attachmentId: 'att-uuid-1', fileName: '改造方案.doc' }],
      },
    ],
    localFiles: [{ name: '架构草图.png', size: 20480 }],
  });
  assert.equal(mixed.meta.docCount, 2);
  assert.equal(mixed.meta.localFileCount, 1);
  assert.ok(mixed.prompt.includes('《企业清分历史说明书》'));
  assert.ok(mixed.prompt.includes('REQ-MOCK-1009'));
  assert.ok(mixed.prompt.includes('改造方案.doc(attachmentId:att-uuid-1)'));
  assert.ok(mixed.prompt.includes('business-req-initiation-v1.6'));
  assert.ok(mixed.prompt.includes('tpl-business-req-initiation-v1.6.md'));
  assert.ok(mixed.prompt.includes('项目立项阶段'));
  assert.ok(mixed.prompt.includes('【已附带本地文件（随本对话附件一并提交）】'));
  assert.ok(mixed.prompt.includes('架构草图.png'));
  assert.ok(mixed.prompt.includes('主题相关性筛选'));
  assert.ok(mixed.prompt.includes('无关材料严禁写入项目背景'));

  const clarifySkillDir = resolve(fileURLToPath(new URL('../skills/req-clarify', import.meta.url)));
  const skillText = readFileSync(join(clarifySkillDir, 'SKILL.md'), 'utf8');
  const writingGuideText = readFileSync(join(clarifySkillDir, 'references/v16-writing-guide.md'), 'utf8');
  const protocolText = readFileSync(join(clarifySkillDir, 'references/clarification-protocol.md'), 'utf8');
  assert.ok(skillText.includes('相关性过滤与业务语境隔离'));
  assert.ok(writingGuideText.includes('相关性门禁与防串题'));
  assert.ok(writingGuideText.includes('业务语言隔离'));
  assert.ok(protocolText.includes('多源输入相关性筛选'));

  // 3. 仅附带本地文件（无文字诉求、无平台资料）也可合法构造提示词
  const filesOnly = buildWorkbenchPrompt({
    actionKey: 'req.clarify.start',
    templateId: 'business-req-v1.6',
    templateName: '（适用需求分析阶段）业务需求说明书V1.6',
    localFiles: [{ name: '现场调研.pdf', size: 123456 }],
  });
  assert.equal(filesOnly.ok, true);
  assert.equal(filesOnly.meta.localFileCount, 1);
  assert.ok(filesOnly.prompt.includes('现场调研.pdf'));

  // 4. 全空与超长拦截
  assert.throws(
    () => buildWorkbenchPrompt({ actionKey: 'req.clarify.start', idea: '   ', rmpDocs: [], requirements: [], localFiles: [] }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  assert.throws(
    () => buildWorkbenchPrompt({ actionKey: 'req.clarify.start', idea: '字'.repeat(4001) }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  assert.ok(mixed.prompt.includes('RDP 文档'));
  assert.ok(mixed.prompt.includes('DOP 需求'));
  assert.equal(mixed.prompt.includes('[RMP 文档]'), false);
  assert.equal(mixed.prompt.includes('[原效需求]'), false);
  assert.ok(mixed.prompt.includes('diagrams'));
  assert.ok(mixed.prompt.includes('forge_workbench_doc_inspect'));
  assert.ok(mixed.prompt.includes('切换支持图片的模型'));
  assert.ok(mixed.prompt.includes('architecture'));
  assert.ok(mixed.prompt.includes('勿在思考中预写全文'));
  assert.ok(mixed.prompt.includes('stage: "append"'));
  assert.ok(mixed.prompt.includes('draftId'));
  assert.ok(skillText.includes('禁止产后无效二次验证'));
  assert.ok(skillText.includes('多模态分层降级'));
  assert.ok(skillText.includes('forge_workbench_doc_inspect'));
  assert.ok(skillText.includes('切换支持图片的模型'));
  assert.ok(skillText.includes('architecture'));
  assert.ok(skillText.includes('严禁在思考过程中预先草拟整篇正文'));
  assert.ok(skillText.includes('stage: "append"') && skillText.includes('draftId'));
  assert.ok(writingGuideText.includes('精简思考 + 分段直出'));
  assert.ok(writingGuideText.includes('分段草稿累加模式'));

  const reqSpecMd = readFileSync(join(clarifySkillDir, 'references/tpl-business-req-v1.6.md'), 'utf8');
  const initSpecMd = readFileSync(join(clarifySkillDir, 'references/tpl-business-req-initiation-v1.6.md'), 'utf8');
  assert.ok(reqSpecMd.includes('"type": "flowchart"'));
  assert.ok(reqSpecMd.includes('"type": "wireframe"'));
  assert.ok(initSpecMd.includes('"type": "architecture"'));
  assert.ok(initSpecMd.includes('"type": "flowchart"'));
});

test('ooxml rebuilds dynamic TOC without template placeholders and renders flowchart/architecture/wireframe diagrams', async (t) => {
  const outDir = mkdtempSync(join(os.tmpdir(), 'wb-ooxml-toc-diag-'));
  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  t.after(() => {
    runtime.dispose();
    rmSync(outDir, { recursive: true, force: true });
  });
  const tplStore = createTemplateStore({ runtime, getRmpClient: () => null, localTemplateDir: '', cacheRootDir: outDir });
  const dlvReg = createDeliverableRegistry({ runtime, allowedRoots: [outDir] });
  const renderer = createDocRenderer({ runtime, templateStore: tplStore, deliverableRegistry: dlvReg, defaultOutputDir: outDir });

  for (const templateId of ['business-req-v1.6', 'business-req-initiation-v1.6']) {
    const res = await renderer.renderDocument({
      docTitle: `动态目录与双图测试_${templateId}`,
      templateId,
      coverSubject: '企业协同看板优化',
      sections: [
        {
          level: 1,
          heading: '需求概述',
          paragraphs: ['面向企业法人客户提供统一看板与在线审批流程。'],
        },
        {
          level: 2,
          heading: '核心流程与交互原型',
          paragraphs: ['本节同时验证流程图与线框图在 Word 表格中的原生渲染能力。'],
          diagrams: [
            {
              type: 'flowchart',
              title: '双岗合规审核流程图',
              steps: [
                { role: '业务经办', label: '发起申请提交', branch: '提交初审' },
                { role: '审批专员', label: '开展规则校验与合规审核', note: '驳回时退回申请人' },
              ],
            },
            {
              type: 'architecture',
              title: '协同平台总体功能分布图',
              layers: [
                {
                  name: '展示交互层',
                  modules: ['统一门户工作台', { name: '移动端助手', tag: '新建' }],
                },
                {
                  name: '协同服务层',
                  modules: [
                    { name: '工单中心', items: ['受理分派', '流转追踪'] },
                    '规则校验引擎',
                    '消息通知',
                    '审计归档',
                    '统计报表',
                  ],
                },
              ],
              note: '低保真逻辑功能分布示意。',
            },
            {
              type: 'wireframe',
              title: '待办审核工作台低保真原型',
              pageTitle: '审核待办看板',
              navTabs: ['待审核', '已办结'],
              filters: ['客户名称', '流水号'],
              cards: [{ title: '待办笔数', value: '8 笔' }],
              tableColumns: ['流水号', '客户名称', '状态'],
              actions: ['通过', '退回'],
            },
          ],
        },
      ],
      autoDeliver: false,
    });

    assert.equal(res.ok, true);
    assert.equal(res.diagramCount, 3, `${templateId} 应统计 3 张原生图表`);
    const buf = readFileSync(res.docxPath);
    const docXml = extractZipEntry(buf, 'word/document.xml')?.toString('utf8') ?? '';
    const settingsXml = extractZipEntry(buf, 'word/settings.xml')?.toString('utf8') ?? '';

    assert.equal(docXml.includes('&lt;业务/模块名称&gt;'), false, `${templateId} 目录不得残留 <业务/模块名称>`);
    assert.equal(docXml.includes('<业务/模块名称>'), false);
    assert.ok(docXml.includes('_TocWb0001'), `${templateId} 应生成动态 TOC 书签`);
    assert.ok(/PAGEREF\s+_TocWb0001\s+\\h/u.test(docXml), `${templateId} 目录项应关联 PAGEREF`);
    assert.ok(docXml.includes('核心流程与交互原型'), `${templateId} 目录或正文应含真实章节名称`);
    assert.ok(docXml.includes('<w:sectPr'), `${templateId} 应保留目录分节符`);
    assert.ok(settingsXml.includes('updateFields'), `${templateId} 应保留自动更新域配置`);
    assert.ok(docXml.includes('【业务经办】') && docXml.includes('↓ 提交初审'), `${templateId} 应渲染泳道与流程箭头`);
    assert.ok(docXml.includes('展示交互层') && docXml.includes('[新建] 移动端助手') && docXml.includes('统计报表') && docXml.includes('注：低保真逻辑功能分布示意'), `${templateId} 应渲染分层功能分布图含折行与注脚`);
    assert.ok(docXml.includes('● ○ ○   审核待办看板') && docXml.includes('待审核'), `${templateId} 应渲染低保真线框`);
  }
});

test('doc-renderer: 支持分段草稿累加与渲染、元信息继承、有界上限/淘汰及 dispose 清空', async (t) => {
  const outDir = mkdtempSync(join(os.tmpdir(), 'wb-draft-render-'));
  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  t.after(() => {
    runtime.dispose();
    rmSync(outDir, { recursive: true, force: true });
  });
  const tplStore = createTemplateStore({ runtime, getRmpClient: () => null, localTemplateDir: '', cacheRootDir: outDir });
  const dlvReg = createDeliverableRegistry({ runtime, allowedRoots: [outDir] });
  const renderer = createDocRenderer({ runtime, templateStore: tplStore, deliverableRegistry: dlvReg, defaultOutputDir: outDir });

  // 1. 3 批分段累加：append(建草稿) -> append(续写 + 表格/flowchart) -> render(末批 + wireframe + 交付卡片)
  const chunk1 = await renderer.renderDocument({
    stage: 'append',
    docTitle: '分段草稿业务需求说明书',
    templateId: 'business-req-v1.6',
    coverSubject: '企业协同分段成文',
    version: 'V1.2.0',
    author: '示例编写人',
    reqCode: 'REQ-MOCK-2001',
    sourceRefs: ['REQ-MOCK-2001'],
    sections: [
      { level: 1, heading: '需求概述', paragraphs: ['第1批：概述说明。'] },
      { level: 2, heading: '背景', paragraphs: ['第1批：业务背景描述。'] },
    ],
  });
  assert.equal(chunk1.ok, true);
  assert.equal(chunk1.stage, 'append');
  assert.match(chunk1.draftId, /^dft_[a-f0-9]{16}$/u);
  assert.equal(chunk1.chunkIndex, 1);
  assert.equal(chunk1.addedSections, 2);
  assert.equal(chunk1.totalSections, 2);
  assert.equal(renderer.activeDraftCount, 1);

  const chunk2 = await renderer.renderDocument({
    stage: 'append',
    draftId: chunk1.draftId,
    sourceRefs: ['REQ-MOCK-2001', '《核对先例规范》'],
    sections: [
      {
        level: 1,
        heading: '业务功能',
        tables: [{ headers: ['功能', '说明'], rows: [['流转审批', '双岗复核']] }],
        diagrams: [{
          type: 'flowchart',
          title: '分批审批流程',
          steps: [
            { role: '经办', label: '提交单据', branch: '送审' },
            { role: '复核', label: '审批通过' },
          ],
        }],
      },
    ],
  });
  assert.equal(chunk2.ok, true);
  assert.equal(chunk2.stage, 'append');
  assert.equal(chunk2.draftId, chunk1.draftId);
  assert.equal(chunk2.chunkIndex, 2);
  assert.equal(chunk2.addedSections, 1);
  assert.equal(chunk2.totalSections, 3);

  const finalRes = await renderer.renderDocument({
    stage: 'render',
    draftId: chunk1.draftId,
    autoDeliver: true,
    sections: [
      {
        level: 2,
        heading: '界面交互原型',
        diagrams: [{
          type: 'wireframe',
          title: '待审工作台原型',
          pageTitle: '待审队列',
          navTabs: ['待办', '已办'],
          tableColumns: ['单号', '状态'],
          actions: ['批准'],
        }],
      },
    ],
  });
  assert.equal(finalRes.ok, true);
  assert.equal(finalRes.stage, 'render');
  assert.equal(finalRes.draftId, chunk1.draftId);
  assert.equal(finalRes.chunksMerged, 3);
  assert.equal(finalRes.sectionCount, 4);
  assert.equal(finalRes.diagramCount, 2);
  assert.equal(finalRes.tableCount >= 1, true);
  assert.equal(renderer.activeDraftCount, 0, '渲染完成后应销毁草稿句柄');
  assert.deepEqual(finalRes.delivery.sourceRefs, ['REQ-MOCK-2001', '《核对先例规范》']);

  const docXml = extractZipEntry(readFileSync(finalRes.docxPath), 'word/document.xml')?.toString('utf8') ?? '';
  assert.ok(docXml.includes('第1批：业务背景描述'));
  assert.ok(docXml.includes('双岗复核'));
  assert.ok(docXml.includes('【经办】') && docXml.includes('● ○ ○   待审队列'));
  assert.ok(docXml.includes('_TocWb0001'));

  // 渲染完成后重用同一 draftId 报 ITEM_NOT_FOUND
  await assert.rejects(
    () => renderer.renderDocument({ stage: 'append', draftId: chunk1.draftId, sections: [{ heading: 'X' }] }),
    (err) => err.code === ERROR_CODES.ITEM_NOT_FOUND,
  );
  await assert.rejects(
    () => renderer.renderDocument({ stage: 'render', draftId: chunk1.draftId }),
    (err) => err.code === ERROR_CODES.ITEM_NOT_FOUND,
  );

  // 2. 2 批累加后 render 省略 sections 与传 sections: [] 均可继承元信息成功成文
  for (const tailMode of ['omit', 'empty']) {
    const d1 = await renderer.renderDocument({
      stage: 'append',
      docTitle: `纯草稿收尾测试_${tailMode}`,
      templateId: 'business-req-initiation-v1.6',
      coverSubject: '继承主体名称',
      sections: [{ level: 1, heading: '立项概述', paragraphs: ['第1章。'] }],
    });
    await renderer.renderDocument({
      stage: 'append',
      draftId: d1.draftId,
      sections: [{ level: 1, heading: '建设效益', paragraphs: ['第2章。'] }],
    });
    const renderArgs = tailMode === 'omit'
      ? { stage: 'render', draftId: d1.draftId, autoDeliver: false }
      : { stage: 'render', draftId: d1.draftId, sections: [], autoDeliver: false };
    const r = await renderer.renderDocument(renderArgs);
    assert.equal(r.ok, true);
    assert.equal(r.templateId, 'business-req-initiation-v1.6');
    assert.equal(r.chunksMerged, 2);
    assert.equal(r.sectionCount, 2);
    const parsed = parseDocxOutlineAndText(readFileSync(r.docxPath));
    assert.ok(parsed.plainText.includes('继承主体名称'));
  }

  // 3. 反向校验矩阵
  await assert.rejects(
    () => renderer.renderDocument({ stage: 'bad', docTitle: 'x', sections: [{ heading: 'a' }] }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  await assert.rejects(
    () => renderer.renderDocument({ stage: 'append', draftId: '../bad', sections: [{ heading: 'a' }] }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  await assert.rejects(
    () => renderer.renderDocument({ stage: 'append', docTitle: 'x', sections: [] }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  await assert.rejects(
    () => renderer.renderDocument({ stage: 'append', docTitle: 'x', sections: ['bad'] }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  await assert.rejects(
    () => renderer.renderDocument({ stage: 'append', sections: [{ heading: 'a' }] }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );

  // 累计超 250 节失败且原草稿保持完好
  const capDraft = await renderer.renderDocument({
    stage: 'append',
    docTitle: '节数上限校验',
    sections: Array.from({ length: 240 }, (_, i) => ({ level: 2, heading: `章节_${i + 1}` })),
  });
  await assert.rejects(
    () => renderer.renderDocument({
      stage: 'append',
      draftId: capDraft.draftId,
      sections: Array.from({ length: 15 }, (_, i) => ({ level: 2, heading: `溢出_${i}` })),
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  const afterCapErr = await renderer.renderDocument({ stage: 'render', draftId: capDraft.draftId, autoDeliver: false });
  assert.equal(afterCapErr.ok, true);
  assert.equal(afterCapErr.sectionCount, 240);

  // 单草稿最多 20 批
  const chunkLimitDraft = await renderer.renderDocument({
    stage: 'append',
    docTitle: '批数上限校验',
    sections: [{ heading: 'S1' }],
  });
  for (let i = 2; i <= 20; i += 1) {
    await renderer.renderDocument({
      stage: 'append',
      draftId: chunkLimitDraft.draftId,
      sections: [{ heading: `S${i}` }],
    });
  }
  await assert.rejects(
    () => renderer.renderDocument({
      stage: 'append',
      draftId: chunkLimitDraft.draftId,
      sections: [{ heading: 'S21' }],
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  await renderer.renderDocument({ stage: 'render', draftId: chunkLimitDraft.draftId, autoDeliver: false });

  // 单草稿体积超 2 MiB 拒收 PAYLOAD_TOO_LARGE（纯字母负载）
  const hugeDraft = await renderer.renderDocument({
    stage: 'append',
    docTitle: '体积上限校验',
    sections: [{ heading: 'Large1', paragraphs: ['a'.repeat(1100 * 1024)] }],
  });
  await assert.rejects(
    () => renderer.renderDocument({
      stage: 'append',
      draftId: hugeDraft.draftId,
      sections: [{ heading: 'Large2', paragraphs: ['b'.repeat(1100 * 1024)] }],
    }),
    (err) => err.code === ERROR_CODES.PAYLOAD_TOO_LARGE,
  );
  await renderer.renderDocument({ stage: 'render', draftId: hugeDraft.draftId, autoDeliver: false });

  // 活跃草稿最多 12 份，第 13 份淘汰最早一份；dispose 清空
  const createdIds = [];
  for (let i = 0; i < 13; i += 1) {
    const res = await renderer.renderDocument({
      stage: 'append',
      docTitle: `活跃容量_${i}`,
      sections: [{ heading: `节_${i}` }],
    });
    createdIds.push(res.draftId);
  }
  assert.equal(renderer.activeDraftCount, 12);
  await assert.rejects(
    () => renderer.renderDocument({ stage: 'render', draftId: createdIds[0], autoDeliver: false }),
    (err) => err.code === ERROR_CODES.ITEM_NOT_FOUND,
  );
  runtime.dispose();
  assert.equal(renderer.activeDraftCount, 0);
});

test('doc-renderer: P6 渲染期并发写互斥与失败解锁可重试', async (t) => {
  const outDir = mkdtempSync(join(os.tmpdir(), 'wb-draft-lock-'));
  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  t.after(() => {
    runtime.dispose();
    rmSync(outDir, { recursive: true, force: true });
  });
  const realStore = createTemplateStore({ runtime, getRmpClient: () => null, localTemplateDir: '', cacheRootDir: outDir });
  const dlvReg = createDeliverableRegistry({ runtime, allowedRoots: [outDir] });

  let mode = 'hang-reject';
  let releasePending;
  const mockStore = {
    async resolveTemplateBuffer(opts) {
      if (mode === 'hang-reject') {
        return new Promise((_resolve, reject) => {
          releasePending = () => reject(new Error('模拟模板拉取瞬态故障'));
        });
      }
      return realStore.resolveTemplateBuffer(opts);
    },
  };
  const renderer = createDocRenderer({ runtime, templateStore: mockStore, deliverableRegistry: dlvReg, defaultOutputDir: outDir });

  const d = await renderer.renderDocument({
    stage: 'append',
    docTitle: '并发锁测试文档',
    sections: [{ level: 1, heading: '概述', paragraphs: ['互斥锁正反向验证。'] }],
  });

  const inFlightRender = renderer.renderDocument({ stage: 'render', draftId: d.draftId, autoDeliver: false });
  await new Promise((r) => setTimeout(r, 15));

  await assert.rejects(
    () => renderer.renderDocument({ stage: 'append', draftId: d.draftId, sections: [{ heading: '抢写' }] }),
    (err) => err.code === ERROR_CODES.CONFLICT_BUSY,
  );
  await assert.rejects(
    () => renderer.renderDocument({ stage: 'render', draftId: d.draftId, autoDeliver: false }),
    (err) => err.code === ERROR_CODES.CONFLICT_BUSY,
  );

  // 首次渲染失败应透传真实异常并自动解除排他锁，保留草稿供重试
  releasePending();
  await assert.rejects(() => inFlightRender, /模拟模板拉取瞬态故障/);
  assert.equal(renderer.activeDraftCount, 1);

  mode = 'ok';
  const retried = await renderer.renderDocument({ stage: 'render', draftId: d.draftId, autoDeliver: true });
  assert.equal(retried.ok, true);
  assert.equal(renderer.activeDraftCount, 0);
  assert.equal(existsSync(retried.docxPath), true);
});

test('P2 评审修复回归：模板壳 customXml 脱敏与 XML/GUID 合法性、数据行深色反白及 w:rPr 子元素顺序', () => {
  for (const name of ['business-req-v1.6.ooxml-shell.json', 'business-req-initiation-v1.6.ooxml-shell.json']) {
    const shell = JSON.parse(readFileSync(join(DEFAULT_ASSETS_TEMPLATES_DIR, name), 'utf8'));
    const item1 = shell.parts['customXml/item1.xml'];
    const itemProps1 = shell.parts['customXml/itemProps1.xml'];
    const idMatch = item1.match(/\bid="([^"]+)"/u);
    assert.ok(idMatch, `${name} customXml/item1.xml 必须包含 id 属性`);
    assert.match(
      idMatch[1],
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu,
      `${name} customXml/item1.xml id 必须为标准纯十六进制 UUID v4`,
    );
    assert.equal(idMatch[1], 'a1b2c3d4-e5f6-4a7b-8c9d-e0f1a2b3c4d5');
    assert.equal(item1.includes('xmlnx='), false, `${name} customXml/item1.xml 不得存在 xmlnx 拼写错误`);
    assert.ok(item1.includes('xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-xml/workitems"'));
    assert.match(itemProps1, /ds:itemID="\{a1b2c3d4-e5f6-4a7b-8c9d-e0f1a2b3c4d5\}"/);
  }

  // 验证深色底数据行自动反白，且 w:b / w:color 位于 w:sz 之前（通过母版含 <w:sz/> 的 body 样式测试）
  const baseShell = buildMinimalDocxBuffer({
    title: 'OOXML 表格与字体顺序测试',
    sections: [{ level: 1, heading: '占位章节', paragraphs: ['占位正文'] }],
  });
  const baseProfile = extractTemplateStyleProfile(baseShell);
  const { buffer: renderedBuf } = renderDocxFromTemplate(
    baseShell,
    {
      title: 'OOXML P2 回归验证',
      sections: [
        {
          level: 1,
          heading: '测试表格',
          tables: [
            {
              headers: ['状态', '说明'],
              rows: [
                [{ text: '阻塞', fill: '1F4E79', bold: true }, '普通浅底单元格'],
              ],
            },
          ],
        },
      ],
    },
    {
      styleProfileOverride: {
        ...baseProfile,
        bodyRPr: '<w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>',
      },
    },
  );
  const docXml = extractZipEntry(renderedBuf, 'word/document.xml').toString('utf8');
  // 深色底 '1F4E79' 对应数据行应使用白色字体 FFFFFF 且 b/color 位于 sz 之前
  assert.match(
    docXml,
    /<w:shd[^>]*w:fill="1F4E79"[^>]*\/>[\s\S]*?<w:rPr><w:rFonts[^>]*\/><w:b\/><w:bCs\/><w:color w:val="FFFFFF"\/><w:sz w:val="21"\/>/,
    '数据行深色底应自动反白为 FFFFFF，且 w:b/w:color 必须位于 w:sz 之前',
  );
  // 浅底普通单元格保持 000000 默认文字颜色
  assert.match(docXml, /<w:color w:val="000000"\/>[\s\S]*?普通浅底单元格/);

  // 严格按 ECMA-376 CT_RPr schema 顺序重排含 rStyle/i/iCs/noProof/u/lang 等属性的 run 属性
  const reorderedRPr = buildCustomRunPropsFromBase(
    '<w:rPr><w:rStyle w:val="Strong"/><w:i/><w:iCs/><w:noProof/><w:u w:val="single"/><w:lang w:eastAsia="zh-CN"/></w:rPr>',
    { bold: true, color: '1F4E79' },
  );
  assert.equal(
    reorderedRPr,
    '<w:rPr><w:rStyle w:val="Strong"/><w:rFonts w:ascii="仿宋" w:eastAsia="仿宋" w:hAnsi="仿宋" w:cs="仿宋"/><w:b/><w:bCs/><w:i/><w:iCs/><w:noProof/><w:color w:val="1F4E79"/><w:sz w:val="21"/><w:szCs w:val="21"/><w:u w:val="single"/><w:lang w:eastAsia="zh-CN"/></w:rPr>',
    'buildCustomRunPropsFromBase 必须严格按 ECMA-376 CT_RPr sequence 输出',
  );

  // <w:b w:val="0"/> 在 bold:false 时不得保留或误判为加粗
  const nonBoldWithFalseAttr = buildCustomRunPropsFromBase(
    '<w:rPr><w:rFonts w:ascii="宋体" w:eastAsia="宋体"/><w:b w:val="0"/><w:sz w:val="21"/></w:rPr>',
    { bold: false, color: '000000' },
  );
  assert.equal(nonBoldWithFalseAttr.includes('<w:b'), false);

  // buildMinimalDocxBuffer 生成的页脚 color 严格位于 sz 之前
  const richShell = buildMinimalDocxBuffer({
    title: '页脚顺序测试',
    toc: true,
    sections: [{ level: 1, heading: '概述', paragraphs: ['测试'] }],
  });
  const footerXml = extractZipEntry(richShell, 'word/footer1.xml')?.toString('utf8') ?? '';
  assert.match(footerXml, /<w:color w:val="000000"\/><w:sz w:val="18"\/>/, '页脚 color 必须位于 sz 之前');

  // 端到端通过 renderDocxFromTemplate 验证含斜体/样式引用的 bodyRPr 在深底表单元格中的排列顺序
  const { buffer: richOrderBuf } = renderDocxFromTemplate(
    baseShell,
    {
      title: 'OOXML CT_RPr 端到端顺序验证',
      sections: [
        {
          level: 1,
          heading: '复杂格式表格',
          tables: [
            {
              headers: ['条目', '说明'],
              rows: [
                [{ text: '高亮行', fill: '1F4E79', bold: true }, '普通列'],
              ],
            },
          ],
        },
      ],
    },
    {
      styleProfileOverride: {
        ...baseProfile,
        bodyRPr: '<w:rPr><w:rStyle w:val="Emphasis"/><w:rFonts w:ascii="仿宋" w:eastAsia="仿宋"/><w:i/><w:lang w:eastAsia="zh-CN"/></w:rPr>',
      },
    },
  );
  const richDocXml = extractZipEntry(richOrderBuf, 'word/document.xml').toString('utf8');
  assert.match(
    richDocXml,
    /<w:shd[^>]*w:fill="1F4E79"[^>]*\/>[\s\S]*?<w:rPr><w:rStyle w:val="Emphasis"\/><w:rFonts[^>]*\/><w:b\/><w:bCs\/><w:i\/><w:color w:val="FFFFFF"\/><w:sz w:val="21"\/><w:szCs w:val="21"\/><w:lang w:eastAsia="zh-CN"\/><\/w:rPr>/,
    '端到端深底单元格 CT_RPr 元素顺序必须严格遵守 schema sequence',
  );
});

test('PR #871 P1/P2 评审回归：deliverable Fail-Closed 白名单、markdownPath 校验与 docRenderer 越界输出拦截', async (t) => {
  const workDir = mkdtempSync(join(os.tmpdir(), 'wb-dlv-guard-work-'));
  const outsideDir = mkdtempSync(join(os.tmpdir(), 'wb-dlv-guard-out-'));
  t.after(() => {
    rmSync(workDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  const validBuf = buildMinimalDocxBuffer({
    title: '安全回归验证文档',
    headings: [{ level: 1, text: '需求概述' }],
    paragraphs: ['正文章节内容'],
  });
  const insideDocx = join(workDir, 'inside.docx');
  writeFileSync(insideDocx, validBuf);

  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  t.after(() => runtime.dispose());

  // 1. Fail-Closed：未配置 allowedRoots 或传空数组时必须拒绝交付任何合法 .docx
  for (const emptyRoots of [undefined, null, []]) {
    const strictReg = createDeliverableRegistry({ runtime, allowedRoots: emptyRoots });
    assert.throws(
      () => strictReg.deliverDocument({ docTitle: '未配白名单', templateName: 'V1.6', docxPath: insideDocx }),
      (err) => err.code === ERROR_CODES.INVALID_DELIVERABLE,
    );
  }

  // 2. markdownPath 校验：越界路径、非法扩展名、超长与符号链接必须拒绝；合法 .md/.markdown 通过
  const scopedReg = createDeliverableRegistry({ runtime, allowedRoots: [workDir] });
  const okMd = scopedReg.deliverDocument({
    docTitle: '合规 Markdown 伴随交付',
    templateName: 'V1.6',
    docxPath: insideDocx,
    markdownPath: join(workDir, 'companion.markdown'),
  });
  assert.equal(okMd.ok, true);
  assert.ok(okMd.delivery.markdownPath.endsWith('companion.markdown'));

  assert.throws(
    () => scopedReg.deliverDocument({
      docTitle: '越界 Markdown',
      templateName: 'V1.6',
      docxPath: insideDocx,
      markdownPath: join(outsideDir, 'escape.md'),
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('markdownPath'),
  );
  assert.throws(
    () => scopedReg.deliverDocument({
      docTitle: '非法后缀 Markdown',
      templateName: 'V1.6',
      docxPath: insideDocx,
      markdownPath: join(workDir, 'bad.txt'),
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('markdownPath'),
  );
  assert.throws(
    () => scopedReg.deliverDocument({
      docTitle: '超长 Markdown 路径',
      templateName: 'V1.6',
      docxPath: insideDocx,
      markdownPath: `${join(workDir, 'a'.repeat(520))}.md`,
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('markdownPath'),
  );

  const symMdReg = createDeliverableRegistry({
    runtime,
    allowedRoots: [workDir],
    fsOps: {
      lstatSync: (p) => (String(p).endsWith('.md')
        ? { isSymbolicLink: () => true, isFile: () => false, size: 10 }
        : { isSymbolicLink: () => false, isFile: () => true, size: validBuf.length }),
      readFileSync: () => validBuf,
      realpathSync: (p) => p,
    },
  });
  assert.throws(
    () => symMdReg.deliverDocument({
      docTitle: '符号链接 Markdown',
      templateName: 'V1.6',
      docxPath: insideDocx,
      markdownPath: join(workDir, 'sym.md'),
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('符号链接'),
  );

  // 3. docRenderer 配置 allowedRoots 时必须在建目录/写盘前拦截越界 outputPath
  const tplStore = createTemplateStore({ runtime });
  const renderer = createDocRenderer({
    runtime,
    templateStore: tplStore,
    deliverableRegistry: scopedReg,
    allowedRoots: [workDir],
  });
  const escapedOutput = join(outsideDir, 'nested-should-not-create', 'evil.docx');
  await assert.rejects(
    () => renderer.renderDocument({
      docTitle: '越界渲染阻断',
      templateId: 'business-req-v1.6',
      outputPath: escapedOutput,
      sections: [{ level: 1, heading: '概述', paragraphs: ['测试正文'] }],
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('outputPath'),
  );
  assert.equal(existsSync(join(outsideDir, 'nested-should-not-create')), false, '越界 outputPath 不得提前创建目录或写入磁盘');

  // 4. Fail-Closed：未配置 allowedRoots 且未配置 defaultOutputDir 时，即使 autoDeliver:false 也拒绝显式 outputPath
  const strictRenderer = createDocRenderer({
    runtime,
    templateStore: tplStore,
    deliverableRegistry: scopedReg,
  });
  const unconfiguredOut = join(outsideDir, 'unconfigured-no-dir', 'deny.docx');
  await assert.rejects(
    () => strictRenderer.renderDocument({
      docTitle: '未配白名单阻断渲染',
      templateId: 'business-req-v1.6',
      outputPath: unconfiguredOut,
      autoDeliver: false,
      sections: [{ level: 1, heading: '概述', paragraphs: ['测试正文'] }],
    }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('outputPath'),
  );
  assert.equal(existsSync(join(outsideDir, 'unconfigured-no-dir')), false, '未配置白名单时不得创建输出目录或写入磁盘');
});
