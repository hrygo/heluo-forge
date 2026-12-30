import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';

import { createDocInspector } from '../src/domains/requirement/doc-inspector.mjs';
import { buildMinimalOle2DocBuffer } from '../src/domains/requirement/doc-ole2.mjs';
import { writeZipBuffer } from '../src/domains/requirement/ooxml.mjs';
import { ERROR_CODES } from '../src/shared/errors.mjs';
import { createSessionRuntime } from '../src/shared/session-runtime.mjs';

function makePng(width, height) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const mkChunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.allocUnsafe(4);
    len.writeUInt32BE(data.length, 0);
    const c = Buffer.allocUnsafe(4);
    c.writeUInt32BE(crc32(Buffer.concat([t, data])) >>> 0, 0);
    return Buffer.concat([len, t, data, c]);
  };
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc(height * (1 + width * 3), 0x33);
  for (let r = 0; r < height; r += 1) raw[r * (1 + width * 3)] = 0;
  return Buffer.concat([sig, mkChunk('IHDR', ihdr), mkChunk('IDAT', deflateSync(raw)), mkChunk('IEND', Buffer.alloc(0))]);
}

function makeMinimalJpeg(width, height) {
  const sof0 = Buffer.allocUnsafe(19);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(17, 2);
  sof0[4] = 8;
  sof0.writeUInt16BE(height, 5);
  sof0.writeUInt16BE(width, 7);
  sof0[9] = 3;
  sof0[10] = 1; sof0[11] = 0x11; sof0[12] = 0;
  sof0[13] = 2; sof0[14] = 0x11; sof0[15] = 1;
  sof0[16] = 3; sof0[17] = 0x11; sof0[18] = 1;
  return Buffer.concat([Buffer.from([0xff, 0xd8]), sof0, Buffer.from([0xff, 0xd9])]);
}

function makeDocxWithRichImages({ pngBuf, jpegBuf }) {
  const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    + '</Types>';

  const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
    + '</Relationships>';

  const docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rIdStyle" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    + '<Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/proto1.png"/>'
    + '<Relationship Id="rIdImg2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/flow2.jpg"/>'
    + '<Relationship Id="rIdEmf" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/legacy.emf"/>'
    + '</Relationships>';

  const stylesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
    + '<w:style w:type="paragraph" w:styleId="H1Custom"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>'
    + '</w:styles>';

  const drawingXml = (rId, descr) =>
    `<w:r><w:drawing><wp:inline><wp:docPr id="1" name="img" descr="${descr}"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${rId}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

  const docXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
    + 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
    + 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">'
    + '<w:body>'
    + '<w:p><w:r><w:t>项目背景导读摘要</w:t></w:r></w:p>'
    + `<w:p><w:pPr><w:pStyle w:val="H1Custom"/></w:pPr><w:r><w:t>1 总体流程</w:t></w:r></w:p>`
    + `<w:p><w:r><w:t>如下为主流程示意图：</w:t></w:r>${drawingXml('rIdImg2', '总体流转图')}${drawingXml('rIdEmf', '旧矢量图')}</w:p>`
    + '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>1.1 原型与字段表</w:t></w:r></w:p>'
    + '<w:tbl>'
    + '<w:tr><w:tc><w:p><w:r><w:t>模块</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>示意图</w:t></w:r></w:p></w:tc></w:tr>'
    + `<w:tr><w:tc><w:p><w:r><w:t>协同工作台</w:t></w:r></w:p></w:tc><w:tc><w:p>${drawingXml('rIdImg1', '工作台截图')}</w:p></w:tc></w:tr>`
    + '</w:tbl>'
    + `<w:p><w:r><w:t>补充复引用同一流程图：</w:t></w:r>${drawingXml('rIdImg2', '重复流转图')}</w:p>`
    + '<w:sectPr/>'
    + '</w:body></w:document>';

  return writeZipBuffer([
    ['[Content_Types].xml', Buffer.from(contentTypes, 'utf8')],
    ['_rels/.rels', Buffer.from(rootRels, 'utf8')],
    ['word/_rels/document.xml.rels', Buffer.from(docRels, 'utf8')],
    ['word/styles.xml', Buffer.from(stylesXml, 'utf8')],
    ['word/document.xml', Buffer.from(docXml, 'utf8')],
    ['word/media/proto1.png', pngBuf],
    ['word/media/flow2.jpg', jpegBuf],
    ['word/media/legacy.emf', Buffer.from('EMF_UNSUPPORTED_BYTES', 'ascii')],
  ]);
}

function buildTestPdfBuffer(jpegBuf) {
  // 构造 2 页合法 PDF：
  // 第 1 页：含 ToUnicode 中文字符（协同工单）+ /DCTDecode JPEG 图
  // 第 2 页：空文本 + FlateDecode RGB 图(3x2) + PNG Predictor(12) Gray 图(4x2) + 不支持滤镜 JPXDecode
  const cmapText = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
    + 'beginbfchar\n<0001> <534F>\n<0002> <540C>\n<0003> <5DE5>\n<0004> <5355>\nendbfchar\nendcmap\nend\nend\n';
  const cmapCompressed = deflateSync(Buffer.from(cmapText, 'latin1'));

  const page1StreamText = 'BT /F1 12 Tf 72 720 Td <0001000200030004> Tj ( Spec V1.0) Tj ET\n';
  const page1Stream = deflateSync(Buffer.from(page1StreamText, 'latin1'));

  // 3x2 RGB 原始像素
  const rgbRaw = Buffer.alloc(2 * 3 * 3, 0x44);
  const rgbFlate = deflateSync(rgbRaw);

  // 4x2 Gray PNG Predictor 12（每行 1 个 filter byte 0x00 + 4 字节灰阶）
  const grayFiltered = Buffer.alloc(2 * (1 + 4), 0x77);
  grayFiltered[0] = 0;
  grayFiltered[5] = 0;
  const grayFlate = deflateSync(grayFiltered);

  const objects = [
    { id: 1, body: Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1') },
    { id: 2, body: Buffer.from('<< /Type /Pages /Count 2 /Kids [3 0 R 7 0 R] >>', 'latin1') },
    { id: 3, body: Buffer.from('<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 4 0 R >> /XObject << /ImJpg 6 0 R >> >> /Contents 5 0 R >>', 'latin1') },
    { id: 4, body: Buffer.from('<< /Type /Font /Subtype /Type0 /ToUnicode 11 0 R >>', 'latin1') },
    {
      id: 5,
      dict: `<< /Length ${page1Stream.length} /Filter /FlateDecode >>`,
      stream: page1Stream,
    },
    {
      id: 6,
      dict: `<< /Type /XObject /Subtype /Image /Width 32 /Height 24 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBuf.length} >>`,
      stream: jpegBuf,
    },
    {
      id: 7,
      body: Buffer.from('<< /Type /Page /Parent 2 0 R /Resources << /XObject << /ImRgb 8 0 R /ImGray 9 0 R /ImJpx 10 0 R >> >> >>', 'latin1'),
    },
    {
      id: 8,
      dict: `<< /Type /XObject /Subtype /Image /Width 3 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${rgbFlate.length} >>`,
      stream: rgbFlate,
    },
    {
      id: 9,
      dict: `<< /Type /XObject /Subtype /Image /Width 4 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 /Colors 1 >> /Length ${grayFlate.length} >>`,
      stream: grayFlate,
    },
    {
      id: 10,
      dict: '<< /Type /XObject /Subtype /Image /Width 10 /Height 10 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /JPXDecode /Length 4 >>',
      stream: Buffer.from([0x00, 0x00, 0x00, 0x0c]),
    },
    {
      id: 11,
      dict: `<< /Length ${cmapCompressed.length} /Filter /FlateDecode >>`,
      stream: cmapCompressed,
    },
  ];

  const chunks = [Buffer.from('%PDF-1.4\n', 'latin1')];
  for (const obj of objects) {
    chunks.push(Buffer.from(`${obj.id} 0 obj\n`, 'latin1'));
    if (obj.stream) {
      chunks.push(Buffer.from(`${obj.dict}\nstream\n`, 'latin1'));
      chunks.push(obj.stream);
      chunks.push(Buffer.from('\nendstream\nendobj\n', 'latin1'));
    } else {
      chunks.push(obj.body);
      chunks.push(Buffer.from('\nendobj\n', 'latin1'));
    }
  }
  chunks.push(Buffer.from('trailer\n<< /Size 12 /Root 1 0 R >>\n%%EOF\n', 'latin1'));
  return Buffer.concat(chunks);
}

test('doc-inspector: 解析 .docx 章节/表格/多格式内嵌图、去重统计、双路径指引及 dispose 清理', async (t) => {
  const workDir = mkdtempSync(join(os.tmpdir(), 'wb-inspect-docx-'));
  const stageDir = join(workDir, 'img-stage');
  mkdirSync(stageDir, { recursive: true });
  const keepSibling = join(stageDir, 'keep-sibling.txt');
  writeFileSync(keepSibling, 'shared-sibling-content', 'utf8');
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  const logs = [];
  const inspector = createDocInspector({
    runtime,
    allowedRoots: [workDir],
    stageRootDir: stageDir,
    logger: (evt, fields) => logs.push({ evt, fields }),
  });

  const pngBuf = makePng(6, 4);
  const jpegBuf = makeMinimalJpeg(32, 24);
  const docxPath = join(workDir, 'sample-spec.docx');
  writeFileSync(docxPath, makeDocxWithRichImages({ pngBuf, jpegBuf }));

  const out = await inspector.inspectDocument({ filePath: docxPath });
  assert.equal(out.ok, true);
  assert.equal(out.format, 'docx');
  assert.equal(out.sectionCount, 3);
  assert.equal(out.totalImageCount, 4);
  assert.equal(out.extractedImageCount, 2); // proto1.png + flow2.jpg（重复引用的 rIdImg2 复用同一文件）
  assert.equal(out.unsupportedImageCount, 1); // legacy.emf
  assert.equal(out.textTruncated, false);

  assert.equal(out.sections[0].sectionLabel, '封面与前言');
  assert.ok(out.sections[0].text.includes('项目背景导读摘要'));
  assert.equal(out.sections[1].sectionLabel, '1 总体流程');
  assert.equal(out.sections[1].imageCount, 2);
  assert.equal(out.sections[1].extractedCount, 1);
  assert.equal(out.sections[1].unsupportedImageCount, 1);

  assert.equal(out.sections[2].sectionLabel, '1.1 原型与字段表');
  assert.ok(out.sections[2].text.includes('| 模块 | 示意图 |'));
  assert.ok(out.sections[2].text.includes('| 协同工作台 |'));
  assert.equal(out.sections[2].imageCount, 2);
  const extractedPaths = out.sections.flatMap((s) => s.images.filter((im) => im.extracted).map((im) => im.filePath));
  assert.equal(new Set(extractedPaths).size, 2);
  const runPrefix = join(resolve(stageDir), 'run-');
  for (const p of extractedPaths) {
    assert.equal(existsSync(p), true);
    assert.equal(resolve(p).startsWith(runPrefix), true, '提取图片必须落盘于 stageRootDir 下独占 run-* 子目录');
  }
  const pngMeta = out.sections[2].images.find((im) => im.format === 'png');
  assert.equal(pngMeta.widthPx, 6);
  assert.equal(pngMeta.heightPx, 4);
  const jpgMeta = out.sections[1].images.find((im) => im.format === 'jpeg');
  assert.equal(jpgMeta.widthPx, 32);
  assert.equal(jpgMeta.heightPx, 24);
  const emfMeta = out.sections[1].images.find((im) => im.readableByVision === false);
  assert.equal(emfMeta.reason, 'unsupported_format');

  assert.equal(out.imageSummary.length, 2);
  assert.ok(out.visionGuidance.includes('read_image'));
  assert.ok(out.visionGuidance.includes('切换支持图片的模型'));
  assert.ok(logs.some((l) => l.evt === 'workbench.doc.inspect' && l.fields.format === 'docx'));

  // extractImages: false 只统计不新增落盘
  const countOnly = await inspector.inspectDocument({ filePath: docxPath, extractImages: false });
  assert.equal(countOnly.totalImageCount, 4);
  assert.equal(countOnly.extractedImageCount, 0);
  assert.equal(countOnly.sections[2].images[0].skippedReason, 'extract_disabled');

  // runtime.dispose() 仅销毁独占 run-* 子目录，共享父目录及兄弟文件完好保留
  const firstRunSubDir = join(resolve(stageDir), resolve(extractedPaths[0]).slice(resolve(stageDir).length + 1).split(/[\\/]/u)[0]);
  assert.equal(existsSync(firstRunSubDir), true);
  assert.equal(existsSync(keepSibling), true);
  runtime.dispose();
  assert.equal(existsSync(firstRunSubDir), false, 'run-* 临时子目录应在 dispose 时被删除');
  assert.equal(existsSync(stageDir), true, '共享 stageRootDir 本身不得被误删');
  assert.equal(existsSync(keepSibling), true, 'stageRootDir 内兄弟文件不得被误删');

  await assert.rejects(
    () => inspector.inspectDocument({ filePath: docxPath }),
    (err) => err.code === ERROR_CODES.UNAVAILABLE,
  );
});

test('doc-inspector: 解析 .pdf 中文 ToUnicode 文本、JPEG/Flate RGB/Predictor 位图及不支持滤镜告警', async (t) => {
  const workDir = mkdtempSync(join(os.tmpdir(), 'wb-inspect-pdf-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  t.after(() => runtime.dispose());
  const inspector = createDocInspector({ runtime, allowedRoots: [workDir] });

  const jpegBuf = makeMinimalJpeg(32, 24);
  const pdfPath = join(workDir, 'prototype-pages.pdf');
  writeFileSync(pdfPath, buildTestPdfBuffer(jpegBuf));

  const out = await inspector.inspectDocument({ filePath: pdfPath });
  assert.equal(out.ok, true);
  assert.equal(out.format, 'pdf');
  assert.equal(out.sectionCount, 2);
  assert.equal(out.totalImageCount, 4);
  assert.equal(out.extractedImageCount, 3);
  assert.equal(out.unsupportedImageCount, 1);

  assert.equal(out.sections[0].sectionLabel, '第 1 页');
  assert.ok(out.sections[0].text.includes('协同工单 Spec V1.0'), `实际第1页文本: ${out.sections[0].text}`);
  const p1Jpg = out.sections[0].images[0];
  assert.equal(p1Jpg.format, 'jpeg');
  assert.equal(p1Jpg.widthPx, 32);
  assert.equal(p1Jpg.heightPx, 24);
  assert.deepEqual(readFileSync(p1Jpg.filePath), jpegBuf);

  assert.equal(out.sections[1].sectionLabel, '第 2 页');
  assert.equal(out.sections[1].text, '');
  assert.equal(out.sections[1].imageCount, 3);
  const p2Rgb = out.sections[1].images[0];
  const p2Gray = out.sections[1].images[1];
  const p2Jpx = out.sections[1].images[2];
  assert.equal(p2Rgb.format, 'png');
  assert.equal(p2Rgb.widthPx, 3);
  assert.equal(p2Rgb.heightPx, 2);
  assert.equal(readFileSync(p2Rgb.filePath).subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(p2Gray.format, 'png');
  assert.equal(p2Gray.widthPx, 4);
  assert.equal(p2Gray.heightPx, 2);
  assert.equal(p2Jpx.readableByVision, false);
  assert.equal(p2Jpx.reason, 'unsupported_pdf_image_filter');
  assert.ok(out.warnings.some((w) => w.includes('第 2 页') && w.includes('扫描页')));
});

test('doc-inspector: 原生零依赖解析 .doc（标准 OLE2 中文与表格、HTML/RTF 伪装 .doc 及改名 .docx）并拦截加密/损坏 .doc', async (t) => {
  const workDir = mkdtempSync(join(os.tmpdir(), 'wb-inspect-doc-'));
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  t.after(() => runtime.dispose());
  const inspector = createDocInspector({ runtime, allowedRoots: [workDir] });

  // 1. 标准 Word 97-2003 OLE2 二进制 .doc（中文章节、正文与表格）
  const oleDocPath = join(workDir, 'legacy-cn.doc');
  writeFileSync(oleDocPath, buildMinimalOle2DocBuffer({
    title: '一、历史方案业务规则',
    paragraphs: [
      '1.1 日终核对与重试口径',
      '支持中文正文精准提取，失败自动重试上限 3 次。',
      '参数项\x07默认值\x07\x07回溯天数\x0790天\x07\x07',
    ],
  }));
  const resOle = await inspector.inspectDocument({ filePath: oleDocPath });
  assert.equal(resOle.ok, true);
  assert.equal(resOle.format, 'doc');
  assert.ok(resOle.sectionCount >= 2);
  const fullOleText = resOle.sections.map((s) => `${s.sectionLabel}\n${s.text}`).join('\n');
  assert.match(fullOleText, /历史方案业务规则/u);
  assert.match(fullOleText, /失败自动重试上限 3 次/u);
  assert.match(fullOleText, /\|\s*参数项\s*\|\s*默认值\s*\|/u);
  assert.match(fullOleText, /\|\s*回溯天数\s*\|\s*90天\s*\|/u);

  // 2. 伪装 .docx 后缀但实质为 OLE2 .doc：自动兼容解析
  const disguisedPath = join(workDir, 'disguised.docx');
  writeFileSync(disguisedPath, buildMinimalOle2DocBuffer({
    title: '一、误命名文档',
    paragraphs: ['实际为 Word 97-2003 格式内容'],
  }));
  const resDisguised = await inspector.inspectDocument({ filePath: disguisedPath });
  assert.equal(resDisguised.ok, true);
  assert.equal(resDisguised.format, 'doc');
  assert.match(resDisguised.sections[0].text, /Word 97-2003/u);

  // 3. HTML 伪装 .doc（老 OA / 平台导出常见）
  const htmlDocPath = join(workDir, 'oa-export.doc');
  writeFileSync(htmlDocPath, '<html><body><h1>一、需求背景</h1><p>导出统计口径说明</p><table><tr><th>字段</th><th>要求</th></tr><tr><td>工号</td><td>必填</td></tr></table></body></html>', 'utf8');
  const resHtml = await inspector.inspectDocument({ filePath: htmlDocPath });
  assert.equal(resHtml.ok, true);
  assert.equal(resHtml.format, 'doc');
  const fullHtmlText = resHtml.sections.map((s) => `${s.sectionLabel}\n${s.text}`).join('\n');
  assert.match(fullHtmlText, /导出统计口径说明/u);
  assert.match(fullHtmlText, /\|\s*工号\s*\|\s*必填\s*\|/u);

  // 4. RTF 伪装 .doc（支持 \uN Unicode 中文）
  const rtfDocPath = join(workDir, 'rtf-export.doc');
  writeFileSync(rtfDocPath, '{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 SimSun;}}\\uc1\\u27979?\\u35797?\\u25991?\\u26723?\\par Hello RTF}', 'latin1');
  const resRtf = await inspector.inspectDocument({ filePath: rtfDocPath });
  assert.equal(resRtf.ok, true);
  assert.equal(resRtf.format, 'doc');
  assert.match(resRtf.sections[0].text, /测试文档/u);
  assert.match(resRtf.sections[0].text, /Hello RTF/u);

  // 5. 密码加密 .doc：Fail-Closed 清晰提示加密
  const encPath = join(workDir, 'encrypted.doc');
  writeFileSync(encPath, buildMinimalOle2DocBuffer({ title: '机密', paragraphs: ['内容'], encrypted: true }));
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: encPath }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('加密'),
  );
});

test('doc-inspector: 拒绝损坏 .doc、非文档后缀、符号链接、越界路径、超大文件与伪造魔数（Fail-Closed）', async (t) => {
  const workDir = mkdtempSync(join(os.tmpdir(), 'wb-inspect-sec-'));
  const outsideDir = mkdtempSync(join(os.tmpdir(), 'wb-inspect-out-'));
  t.after(() => {
    rmSync(workDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });

  const runtime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  t.after(() => runtime.dispose());
  const inspector = createDocInspector({ runtime, allowedRoots: [workDir], maxBytes: 1024 });

  // 截断损坏的 OLE2 .doc（仅有 9 字节头）
  const oldDoc = join(workDir, 'legacy.doc');
  writeFileSync(oldDoc, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00]));
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: oldDoc }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && /OLE2|截断|文件头/u.test(err.message),
  );

  // 伪装 .docx 后缀但实质为损坏 OLE2 .doc
  const disguisedDoc = join(workDir, 'disguised.docx');
  writeFileSync(disguisedDoc, Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64)]));
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: disguisedDoc }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && /OLE2|截断|文件头/u.test(err.message),
  );

  // 非 .docx/.doc/.pdf 后缀
  const txtPath = join(workDir, 'note.md');
  writeFileSync(txtPath, '# hello');
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: txtPath }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('仅支持 .docx、.doc 与 .pdf'),
  );

  // 不存在与目录与 NUL 字符
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: join(workDir, 'missing.docx') }),
    (err) => err.code === ERROR_CODES.NOT_FOUND,
  );
  mkdirSync(join(workDir, 'sub.docx'));
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: join(workDir, 'sub.docx') }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: `${txtPath}\0.docx` }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST,
  );

  // 越出 allowedRoots
  const outsideFile = join(outsideDir, 'outside.pdf');
  writeFileSync(outsideFile, '%PDF-1.4\n');
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: outsideFile }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('超出'),
  );

  // 超 maxBytes 上限
  const bigFile = join(workDir, 'big.pdf');
  writeFileSync(bigFile, `%PDF-1.4\n${'a'.repeat(1200)}`);
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: bigFile }),
    (err) => err.code === ERROR_CODES.PAYLOAD_TOO_LARGE,
  );

  // 假魔数
  const fakeDocx = join(workDir, 'fake.docx');
  writeFileSync(fakeDocx, 'NOT_A_ZIP_AT_ALL_PADDING_BYTES');
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: fakeDocx }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('ZIP'),
  );
  const fakePdf = join(workDir, 'fake.pdf');
  writeFileSync(fakePdf, 'NOT_A_PDF_HEADER');
  await assert.rejects(
    () => inspector.inspectDocument({ filePath: fakePdf }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('%PDF-'),
  );

  // 模拟符号链接拒绝
  const symlinkInspector = createDocInspector({
    runtime,
    allowedRoots: [workDir],
    fsOps: {
      lstatSync: () => ({ isSymbolicLink: () => true, isFile: () => false, size: 10 }),
    },
  });
  await assert.rejects(
    () => symlinkInspector.inspectDocument({ filePath: join(workDir, 'sym.docx') }),
    (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('符号链接'),
  );

  // Fail-Closed：未配置 allowedRoots 或传入空数组时拒绝一切合法文档读取
  const legitimateDocx = join(workDir, 'legit.docx');
  writeFileSync(
    legitimateDocx,
    writeZipBuffer([
      { name: '[Content_Types].xml', data: '<Types/>' },
      { name: 'word/document.xml', data: '<w:document><w:body><w:p><w:r><w:t>hello</w:t></w:r></w:p></w:body></w:document>' },
    ]),
  );
  for (const rootsOpt of [undefined, null, []]) {
    const unconfigured = createDocInspector({ runtime, allowedRoots: rootsOpt });
    await assert.rejects(
      () => unconfigured.inspectDocument({ filePath: legitimateDocx }),
      (err) => err.code === ERROR_CODES.BAD_REQUEST && err.message.includes('超出允许访问范围'),
    );
  }
});

test('doc-inspector: cleanupStageDir 纵深守卫确保绝不误删 stageRootDir 本体及兄弟文件', async (t) => {
  const workDir = mkdtempSync(join(os.tmpdir(), 'wb-inspect-guard-'));
  const guardedStageRoot = join(workDir, 'shared-stage-root');
  mkdirSync(guardedStageRoot, { recursive: true });
  const keepFile = join(guardedStageRoot, 'important-keep.txt');
  writeFileSync(keepFile, 'do-not-delete', 'utf8');
  t.after(() => rmSync(workDir, { recursive: true, force: true }));

  const docxPath = join(workDir, 'guard-images.docx');
  writeFileSync(docxPath, makeDocxWithRichImages({ pngBuf: makePng(4, 4), jpegBuf: makeMinimalJpeg(8, 8) }));

  const guardedRuntime = createSessionRuntime({ baseConfig: { enabled: true, apiBaseUrl: '', authMode: 'iam' } });
  const guardedInspector = createDocInspector({
    runtime: guardedRuntime,
    allowedRoots: [workDir],
    stageRootDir: guardedStageRoot,
    fsOps: {
      // 模拟 mkdtempSync 异常退化返回父目录本体时，cleanupStageDir 仍必须拦截删除
      mkdtempSync: () => guardedStageRoot,
    },
  });

  const inspected = await guardedInspector.inspectDocument({ filePath: docxPath });
  assert.equal(inspected.ok, true);
  assert.ok(inspected.extractedImageCount >= 1);

  guardedRuntime.dispose();
  assert.equal(existsSync(guardedStageRoot), true, 'cleanupStageDir 绝不得删除 stageRootDir 本体');
  assert.equal(existsSync(keepFile), true, 'cleanupStageDir 绝不得删除 stageRootDir 内既有文件');
});
