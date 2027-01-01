import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';

import {
  buildDocumentPreview,
  DocumentPreviewError,
  parseDelimitedPreview,
  parseDocxPreview,
  parseMarkdownPreview,
  parsePptxPreview,
  parseXlsxPreview,
} from '../../src/domain/attachment-document-preview.mjs';
import { sanitizeDocumentPreviewHtml } from '../../src/domain/html-sanitizer.mjs';
import {
  classifyAttachmentPreview,
  DOCX_MIME,
  MAX_OFFICE_PREVIEW_BYTES,
  PPTX_MIME,
  XLSX_MIME,
} from '../../src/domain/attachment-preview.mjs';
import {
  buildZipArchive,
  MAX_ZIP_ARCHIVE_TOTAL_BYTES,
  openZipArchive,
  sanitizeZipEntryName,
  ZipCodecError,
} from '../../src/domain/zip-codec.mjs';
import { resolveLiveIamAccount } from '../../src/identity.mjs';
import { apply } from '../../src/index.mjs';
import { createFakeTransport } from '../../src/transport/fake.mjs';

const addr = (local, domain = 'corp.example') => `${local}@${domain}`;

function buildCustomZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const item of entries) {
    const raw = Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data ?? '');
    const nameBuf = Buffer.from(item.name, 'utf8');
    const method = item.method ?? 0;
    const flags = item.flags ?? 0x0800;
    const payload = method === 8 ? deflateRawSync(raw) : raw;
    const checksum = item.crcOverride !== undefined ? item.crcOverride : (crc32(raw) >>> 0);
    const declaredSize = item.sizeOverride !== undefined ? item.sizeOverride : raw.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(declaredSize, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(0x0314, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(declaredSize, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(((0o100644) << 16) >>> 0, 38);
    central.writeUInt32LE(offset, 42);

    localParts.push(local, nameBuf, payload);
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + payload.length;
  }
  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cd, eocd]);
}

function makeSampleDocx() {
  return buildCustomZip([
    {
      name: 'word/styles.xml',
      method: 8,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="H1"><w:name w:val="Heading 1"/></w:style>
  <w:style w:type="paragraph" w:styleId="ZH2"><w:name w:val="标题 2"/></w:style>
</w:styles>`,
    },
    {
      name: 'word/document.xml',
      method: 8,
      data: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE w:document [<!ENTITY xxe "ignored">]>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>年度总结</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="ZH2"/></w:pPr><w:r><w:t>重点成果</w:t></w:r></w:p>
    <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>加粗</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>斜体</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Consolas"/></w:rPr><w:t>code</w:t></w:r></w:p>
    <w:p><w:pPr><w:numPr><w:ilvl w:val="0"/></w:numPr></w:pPr><w:r><w:t>待办条目一</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>合并表头</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>左列</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>右列</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`,
    },
    {
      name: 'word/media/huge.png',
      method: 0,
      data: Buffer.alloc(1024, 0xaa),
    },
  ]);
}

function makeSampleXlsx() {
  return buildCustomZip([
    {
      name: 'xl/workbook.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="概览" sheetId="1" r:id="rId1"/>
    <sheet name="明细" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet2.xml"/>
</Relationships>`,
    },
    {
      name: 'xl/sharedStrings.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <si><t>项目</t></si>
  <si><t>日期</t></si>
  <si><t>状态</t></si>
  <si><t>完成</t></si>
</sst>`,
    },
    {
      name: 'xl/styles.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cellXfs count="2">
    <xf numFmtId="0"/>
    <xf numFmtId="14"/>
  </cellXfs>
</styleSheet>`,
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>
    <row r="2"><c r="A2" t="inlineStr"><is><t>邮件预览</t></is></c><c r="B2" s="1"><v>46386</v></c><c r="C2" t="b"><v>1</v></c></row>
    <row r="3"><c r="A3" t="s"><v>3</v></c><c r="C3"><v>99</v></c></row>
  </sheetData>
</worksheet>`,
    },
    {
      name: 'xl/worksheets/sheet2.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1"><c r="A1" t="inlineStr"><is><t>第二表</t></is></c></row>
  </sheetData>
</worksheet>`,
    },
  ]);
}

function makeSamplePptx() {
  return buildCustomZip([
    {
      name: 'ppt/presentation.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst>
    <p:sldId id="256" r:id="rId2"/>
    <p:sldId id="257" r:id="rId1"/>
  </p:sldIdLst>
</p:presentation>`,
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>`,
    },
    {
      name: 'ppt/slides/slide1.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp>
      <p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr>
      <p:txBody><a:p><a:r><a:t>第一页封面</a:t></a:r></a:p></p:txBody>
    </p:sp>
    <p:sp>
      <p:nvSpPr><p:nvPr/></p:nvSpPr>
      <p:txBody>
        <a:p><a:pPr lvl="0"/><a:r><a:t>要点一</a:t></a:r></a:p>
        <a:p><a:pPr lvl="1"/><a:r><a:t>子项一</a:t></a:r><a:fld type="slidenum"><a:t>1</a:t></a:fld></a:p>
      </p:txBody>
    </p:sp>
    <p:graphicFrame><a:graphic><a:graphicData><a:tbl>
      <a:tr><a:tc><a:txBody><a:p><a:r><a:t>单元格A</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
    </a:tbl></a:graphicData></a:graphic></p:graphicFrame>
  </p:spTree></p:cSld>
</p:sld>`,
    },
    {
      name: 'ppt/slides/_rels/slide1.xml.rels',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>`,
    },
    {
      name: 'ppt/notesSlides/notesSlide1.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>1</a:t></a:r></a:p></p:txBody></p:sp>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>记得补充风险说明</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:notes>`,
    },
    {
      name: 'ppt/slides/slide2.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree>
    <p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>第二页总结</a:t></a:r></a:p></p:txBody></p:sp>
  </p:spTree></p:cSld>
</p:sld>`,
    },
  ]);
}

async function invoke(handler, method, path, body = undefined) {
  const raw = body !== undefined ? JSON.stringify(body) : '';
  const req = Readable.from(raw ? [Buffer.from(raw)] : []);
  req.method = method;
  req.url = `/mail/v1${path}`;
  req.headers = {
    host: '127.0.0.1:8080',
    origin: 'http://127.0.0.1:8080',
    'x-heluo-mail': '1',
    ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
  };
  let status = 200;
  let headers = {};
  const chunks = [];
  const res = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      cb();
    },
  });
  res.writeHead = (s, h) => { status = s; headers = h ?? {}; };
  const done = new Promise((resolve) => {
    res.once('finish', resolve);
    res.once('close', resolve);
  });
  await handler(req, res);
  if (!res.writableEnded) await done;
  const buffer = Buffer.concat(chunks);
  const json = String(headers['content-type'] ?? '').includes('application/json') && buffer.length > 0
    ? JSON.parse(buffer.toString('utf8'))
    : null;
  return { status, headers, buffer, json };
}

test('zip-codec: round-trip UTF-8 filenames, deduplication, selective extraction, and security rejections', () => {
  const used = new Set();
  assert.equal(sanitizeZipEntryName('../evil\\report.pdf', used), '.._evil_report.pdf'.replace(/^\.+/u, ''));
  const dedup = new Set();
  assert.equal(sanitizeZipEntryName('报告.pdf', dedup), '报告.pdf');
  assert.equal(sanitizeZipEntryName('报告.pdf', dedup), '报告 (2).pdf');
  assert.equal(sanitizeZipEntryName('报告.PDF', dedup), '报告 (3).PDF');
  assert.equal(sanitizeZipEntryName('a\0b:c*.txt', new Set()), 'ab_c_.txt');

  const archive = buildZipArchive([
    { name: '说明.txt', data: Buffer.from('你好，世界', 'utf8') },
    { name: '说明.txt', data: Buffer.from('第二份', 'utf8') },
    { name: 'photo.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) },
  ]);
  const opened = openZipArchive(archive);
  assert.deepEqual(opened.listPaths(), ['说明.txt', '说明 (2).txt', 'photo.png']);
  assert.equal(opened.readEntry('说明.txt').toString('utf8'), '你好，世界');
  assert.equal(opened.readEntry('说明 (2).txt').toString('utf8'), '第二份');

  // Corrupt bytes
  assert.throws(() => openZipArchive(Buffer.from('not-a-zip')), (err) => err instanceof ZipCodecError && err.code === 'ZIP_CORRUPT');
  // Encrypted entry
  const encZip = buildCustomZip([{ name: 'secret.xml', data: 'abc', flags: 0x01 }]);
  assert.throws(() => openZipArchive(encZip), (err) => err instanceof ZipCodecError && err.code === 'ZIP_ENCRYPTED');
  // Path traversal entry
  const travZip = buildCustomZip([{ name: '../etc/passwd', data: 'x' }]);
  assert.throws(() => openZipArchive(travZip), (err) => err instanceof ZipCodecError && err.code === 'ZIP_CORRUPT');
  // Bad CRC
  const badCrc = buildCustomZip([{ name: 'a.txt', data: 'hello', crcOverride: 0x12345678 }]);
  assert.throws(() => openZipArchive(badCrc).readEntry('a.txt'), (err) => err instanceof ZipCodecError && err.code === 'ZIP_CORRUPT');
  // Bomb ratio (>100x on >64KB)
  const bombData = Buffer.alloc(200_000, 0x41);
  const bombZip = buildCustomZip([{ name: 'bomb.xml', data: bombData, method: 8 }]);
  assert.throws(() => openZipArchive(bombZip).readEntry('bomb.xml'), (err) => err instanceof ZipCodecError && err.code === 'ZIP_TOO_LARGE');
});

test('attachment-preview classification supports DOCX/XLSX/PPTX/CSV/Markdown with caps', () => {
  assert.equal(classifyAttachmentPreview({ fileName: 'a.docx', byteSize: 1024 }).kind, 'docx');
  assert.equal(classifyAttachmentPreview({ fileName: 'b.xlsx', mimeType: 'application/zip', byteSize: 1024 }).kind, 'xlsx');
  assert.equal(classifyAttachmentPreview({ fileName: 'c.pptx', byteSize: 1024 }).kind, 'pptx');
  assert.equal(classifyAttachmentPreview({ fileName: 'd.csv', byteSize: 1024 }).kind, 'csv');
  assert.equal(classifyAttachmentPreview({ fileName: 'e.tsv', byteSize: 1024 }).kind, 'csv');
  assert.equal(classifyAttachmentPreview({ fileName: 'f.md', byteSize: 1024 }).kind, 'markdown');
  assert.equal(classifyAttachmentPreview({ fileName: 'g.docx', byteSize: MAX_OFFICE_PREVIEW_BYTES + 1 }).reason, 'too_large_for_preview');
  // Legacy binary office formats route through Host officeKit high-fidelity preview (25 MB cap).
  assert.equal(classifyAttachmentPreview({ fileName: 'old.doc', byteSize: 1024 }).kind, 'doc');
  assert.equal(classifyAttachmentPreview({ fileName: 'old.doc', byteSize: 1024 }).requiresOfficeKit, true);
  assert.equal(classifyAttachmentPreview({ fileName: 'unknown.bin', byteSize: 1024 }).previewable, false);
});

test('document preview parsers: DOCX, XLSX, PPTX, CSV/TSV, Markdown XSS & image blocking', () => {
  // DOCX (also ensures huge.png is never inflated by tight total limit)
  const docx = parseDocxPreview(makeSampleDocx(), {
    maxBlocks: 20,
    zip: { maxTotalUncompressedBytes: 4096 },
  });
  assert.equal(docx.kind, 'docx');
  assert.equal(docx.blocks[0].type, 'heading');
  assert.equal(docx.blocks[0].level, 1);
  assert.equal(docx.blocks[0].runs[0].text, '年度总结');
  assert.equal(docx.blocks[1].level, 2);
  assert.equal(docx.blocks[2].runs[0].bold, true);
  assert.equal(docx.blocks[2].runs[1].italic, true);
  assert.equal(docx.blocks[2].runs[2].code, true);
  assert.equal(docx.blocks[3].type, 'list_item');
  assert.equal(docx.blocks[4].type, 'table');
  assert.equal(docx.blocks[4].rows[0][0].colSpan, 2);
  assert.equal(docx.blocks[4].rows[0][0].text, '合并表头');

  // Corrupt & encrypted DOCX error mapping
  assert.throws(() => buildDocumentPreview({ kind: 'docx', buffer: Buffer.from('broken') }), (e) => e instanceof DocumentPreviewError && e.reason === 'corrupt-document');
  assert.throws(() => buildDocumentPreview({ kind: 'docx', buffer: buildCustomZip([{ name: 'word/document.xml', data: 'x', flags: 0x01 }]) }), (e) => e instanceof DocumentPreviewError && e.reason === 'encrypted-document');

  // XLSX
  const xlsx = parseXlsxPreview(makeSampleXlsx(), { maxRowsPerSheet: 2 });
  assert.equal(xlsx.kind, 'xlsx');
  assert.equal(xlsx.sheets.length, 2);
  assert.equal(xlsx.sheets[0].name, '概览');
  assert.deepEqual(xlsx.sheets[0].rows[0], ['项目', '日期', '状态']);
  assert.equal(xlsx.sheets[0].rows[1][0], '邮件预览');
  assert.match(xlsx.sheets[0].rows[1][1], /^2026-12-30$/u);
  assert.equal(xlsx.sheets[0].rows[1][2], 'TRUE');
  assert.equal(xlsx.sheets[0].truncatedRows, true);
  assert.equal(xlsx.sheets[1].name, '明细');

  // PPTX
  const pptx = parsePptxPreview(makeSamplePptx());
  assert.equal(pptx.kind, 'pptx');
  assert.equal(pptx.totalSlides, 2);
  assert.equal(pptx.slides[0].title, '第一页封面');
  assert.equal(pptx.slides[0].paragraphs[0].text, '要点一');
  assert.equal(pptx.slides[0].paragraphs[1].level, 1);
  assert.equal(pptx.slides[0].paragraphs[1].text, '子项一'); // slidenum filtered
  assert.equal(pptx.slides[0].tables[0][0][0], '单元格A');
  assert.equal(pptx.slides[0].notes, '记得补充风险说明');
  assert.equal(pptx.slides[1].title, '第二页总结');

  // CSV (BOM + quotes + embedded newline) & TSV
  const csvBuf = Buffer.from('\uFEFF"姓名","备注"\r\n"张三","第一行\n含""引号"""\r\n"李四","完成"\r\n', 'utf8');
  const csv = parseDelimitedPreview(csvBuf, { fileName: 'list.csv', limits: { maxRows: 1 } });
  assert.equal(csv.kind, 'csv');
  assert.deepEqual(csv.headers, ['姓名', '备注']);
  assert.equal(csv.rows[0][1], '第一行\n含"引号"');
  assert.equal(csv.truncatedRows, true);
  const tsv = parseDelimitedPreview(Buffer.from('A\tB\n1\t2\n', 'utf8'), { fileName: 'data.tsv' });
  assert.equal(tsv.delimiter, '\t');
  assert.deepEqual(tsv.rows, [['1', '2']]);

  // Markdown XSS & external image blocking
  const md = parseMarkdownPreview(Buffer.from([
    '# 标题一',
    '- [x] 已完成任务',
    '- [ ] 待办任务',
    '| 列1 | 列2 |',
    '| --- | ---: |',
    '| 值1 | 值2 |',
    '![外图](https://evil.example/a.png)',
    '[危险链接](javascript:alert(1)) [安全链接](https://corp.example/docs)',
    '<script>alert(1)</script><img src="x" onerror="alert(1)">',
  ].join('\n'), 'utf8'));
  assert.equal(md.kind, 'markdown');
  assert.ok(md.sanitizedHtml.includes('<h1>标题一</h1>'));
  assert.ok(md.sanitizedHtml.includes('☑'));
  assert.ok(md.sanitizedHtml.includes('<table>'));
  assert.ok(md.sanitizedHtml.includes('[图片：外图]'));
  assert.equal(/<img\b/iu.test(md.sanitizedHtml), false);
  assert.equal(/<script\b/iu.test(md.sanitizedHtml), false);
  assert.equal(/<[^>]*\bonerror\s*=/iu.test(md.sanitizedHtml), false);
  assert.equal(/<a[^>]*href\s*=\s*["']?javascript:/iu.test(md.sanitizedHtml), false);
  assert.ok(md.sanitizedHtml.includes('href="https://corp.example/docs"'));
  // Direct parse5 document sanitizer drops raw HTML tags, images, event handlers, and unsafe schemes.
  const rawSanitized = sanitizeDocumentPreviewHtml(
    `<script>alert(1)</script><img src="https://evil.example/x.png" onerror="alert(1)"><a href="javascript:alert(1)">bad</a><a href="mailto:${addr('user')}">mail</a><a href="https://corp.example/ok">ok</a>`,
  );
  assert.equal(/<script|<img|onerror|javascript:|mailto:/iu.test(rawSanitized), false);
  assert.ok(rawSanitized.includes('href="https://corp.example/ok"'));
  assert.ok(rawSanitized.includes('>bad</a>'));
});

test('Host routes: /preview auto-elevates #1408 local cache, enforces spam/size gates, and /archive builds deduplicated ZIP', async () => {
  const rootDir = mkdtempSync(join(tmpdir(), 'fmail-1407-rt-'));
  const iam = {
    getSession: () => ({
      status: 'ready',
      signedIn: true,
      accessExpiresAt: Date.now() + 600_000,
      principal: { issuer: 'https://iam.corp.example', subject: 'emp-1407' },
    }),
    getIdentityProfile: () => ({ email: addr('alice') }),
    resolveIdentityProfile: async () => ({ email: addr('alice') }),
  };
  const transport = createFakeTransport({ supportsNativeFileActions: true });
  transport.startInteractiveAuth = async () => ({ ok: true, verifiedAt: '2026-12-30T00:00:00.000Z' });
  let connectionInjected = false;
  const connection = {
    admit() {
      if (!connectionInjected) throw new Error('missing inject');
      return { peer: { principal: { kind: 'owner' } } };
    },
  };
  const scope = { iam, connection, 'connection:authentication': {} };
  const ctx = {
    get: (n) => (n === 'iam' ? iam : n === 'connection' ? connection : null),
    inject(deps, cb) {
      if (!deps.every((d) => Object.prototype.hasOwnProperty.call(scope, d))) return;
      if (deps.includes('connection') && deps.includes('connection:authentication')) connectionInjected = true;
      cb(scope);
    },
    on() { return () => {}; },
    effect() {},
  };
  const mounted = apply(ctx, {
    dbPath: ':memory:',
    attachmentRootDir: rootDir,
    mail: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' },
    transport,
  });

  try {
    const id = resolveLiveIamAccount({ iam, mailConfig: { webmailUrl: 'https://mail.corp.example', emailDomain: 'corp.example' } });
    await mounted.authController.startLogin(id);
    await new Promise((r) => setTimeout(r, 20));
    mounted.db.prepare(
      `INSERT OR IGNORE INTO mail_folder (account_id, folder_id, display_name, role, unread_count, updated_at)
       VALUES (?, 'inbox', '收件箱', 'inbox', 0, '2026-12-30T00:00:00.000Z')`,
    ).run(id.accountId);

    const docxBuf = makeSampleDocx();
    const xlsxBuf = makeSampleXlsx();
    const pptxBuf = makeSamplePptx();
    const atts = [
      { id: 'd1', fileName: '总结.docx', mimeType: DOCX_MIME, byteSize: docxBuf.length, kind: 'attachment', isInline: false },
      { id: 'x1', fileName: '台账.xlsx', mimeType: XLSX_MIME, byteSize: xlsxBuf.length, kind: 'attachment', isInline: false },
      { id: 'p1', fileName: '汇报.pptx', mimeType: PPTX_MIME, byteSize: pptxBuf.length, kind: 'attachment', isInline: false },
      { id: 'dup1', fileName: '报告.pdf', mimeType: 'application/pdf', byteSize: 12, kind: 'attachment', isInline: false },
      { id: 'dup2', fileName: '报告.pdf', mimeType: 'application/pdf', byteSize: 14, kind: 'attachment', isInline: false },
      { id: 'big', fileName: 'huge.docx', mimeType: DOCX_MIME, byteSize: MAX_OFFICE_PREVIEW_BYTES + 1024, kind: 'attachment', isInline: false },
    ];
    const seedMsg = (messageId, seq, spamState, msgAtts) => {
      mounted.db.prepare(
        `INSERT INTO mail_message (
           account_id, message_id, ingest_seq, server_mid, folder_id, direction, is_read,
           spam_state, spam_source, spam_rule_version, from_name, from_addr, to_json, cc_json,
           subject, received_at, snippet, raw_headers_whitelist_json, has_attachment, attachments_json, updated_at
         ) VALUES (?, ?, ?, ?, 'inbox', 'inbound', 0, ?, 'folder_role', 'v1', 'Bob', ?, '[]', '[]', '项目资料', '2026-12-30T00:00:00.000Z', '', '{}', 1, ?, '2026-12-30T00:00:00.000Z')`,
      ).run(id.accountId, messageId, seq, `sm_${messageId}`, spamState, addr('bob'), JSON.stringify(msgAtts));
    };

    seedMsg('m_clean', 1, 'clean', atts);
    seedMsg('m_spam', 2, 'spam', atts.slice(0, 2));
    seedMsg('m_single', 3, 'clean', [atts[0]]);
    seedMsg('m_zip_big', 4, 'clean', [
      { id: 'z1', fileName: 'a.bin', mimeType: 'application/octet-stream', byteSize: MAX_ZIP_ARCHIVE_TOTAL_BYTES, kind: 'attachment', isInline: false },
      { id: 'z2', fileName: 'b.bin', mimeType: 'application/octet-stream', byteSize: 1024, kind: 'attachment', isInline: false },
    ]);

    transport.seedAttachmentBytes(id.accountId, 'sm_m_clean', 'd1', { buffer: docxBuf, contentType: DOCX_MIME });
    transport.seedAttachmentBytes(id.accountId, 'sm_m_clean', 'x1', { buffer: xlsxBuf, contentType: XLSX_MIME });
    transport.seedAttachmentBytes(id.accountId, 'sm_m_clean', 'p1', { buffer: pptxBuf, contentType: PPTX_MIME });
    transport.seedAttachmentBytes(id.accountId, 'sm_m_clean', 'dup1', { buffer: Buffer.from('%PDF-1.7-one'), contentType: 'application/pdf' });
    transport.seedAttachmentBytes(id.accountId, 'sm_m_clean', 'dup2', { buffer: Buffer.from('%PDF-1.7-two!!'), contentType: 'application/pdf' });

    // 1. First /preview elevates pending .docx via #1408 attachmentStore; second /preview hits disk with 0 extra downloads.
    const prev1 = await invoke(mounted.handler, 'GET', '/messages/m_clean/attachments/d1/preview');
    assert.equal(prev1.status, 200);
    assert.equal(prev1.json.preview.kind, 'docx');
    const dlAfterFirst = transport.getDownloadCalls().length;
    assert.equal(dlAfterFirst, 1);

    const prev2 = await invoke(mounted.handler, 'GET', '/messages/m_clean/attachments/d1/preview');
    assert.equal(prev2.status, 200);
    assert.equal(transport.getDownloadCalls().length, dlAfterFirst, 'second preview must reuse local cache');

    // 2. Oversize Office doc rejected cleanly without triggering download.
    const tooBigPrev = await invoke(mounted.handler, 'GET', '/messages/m_clean/attachments/big/preview');
    assert.equal(tooBigPrev.status, 400);
    assert.equal(tooBigPrev.json.error.details.reason, 'too-large-for-preview');
    assert.equal(transport.getDownloadCalls().length, dlAfterFirst);

    // 3. Spam blocked on both /preview and /archive.
    const spamPrev = await invoke(mounted.handler, 'GET', '/messages/m_spam/attachments/d1/preview');
    assert.equal(spamPrev.status, 400);
    assert.equal(spamPrev.json.error.details.reason, 'spam-blocked');
    const spamArch = await invoke(mounted.handler, 'POST', '/messages/m_spam/attachments/archive', {});
    assert.equal(spamArch.status, 400);
    assert.equal(spamArch.json.error.details.reason, 'spam-blocked');

    // 4. Single-attachment archive rejected; >100 MB ZIP rejected fast before download.
    const singleArch = await invoke(mounted.handler, 'POST', '/messages/m_single/attachments/archive', {});
    assert.equal(singleArch.status, 400);
    assert.equal(singleArch.json.error.details.reason, 'insufficient-attachments');
    const bigArch = await invoke(mounted.handler, 'POST', '/messages/m_zip_big/attachments/archive', {});
    assert.equal(bigArch.status, 400);
    assert.equal(bigArch.json.error.details.reason, 'zip-size-limit');
    assert.equal(transport.getDownloadCalls().length, dlAfterFirst);

    // 5. Multi-attachment archive elevates uncached items and deduplicates identical filenames.
    const okArch = await invoke(mounted.handler, 'POST', '/messages/m_clean/attachments/archive', {
      attachmentIds: ['d1', 'dup1', 'dup2'],
    });
    assert.equal(okArch.status, 200);
    assert.equal(okArch.headers['content-type'], 'application/zip');
    assert.equal(okArch.headers['x-content-type-options'], 'nosniff');
    const unzipped = openZipArchive(okArch.buffer);
    assert.deepEqual(unzipped.listPaths(), ['总结.docx', '报告.pdf', '报告 (2).pdf']);
    assert.equal(unzipped.readEntry('报告.pdf').toString('utf8'), '%PDF-1.7-one');
    assert.equal(unzipped.readEntry('报告 (2).pdf').toString('utf8'), '%PDF-1.7-two!!');

    // 6. Zero filenames or local paths in audit table.
    const audit = JSON.stringify(mounted.db.prepare('SELECT * FROM mail_audit_event').all());
    assert.equal(audit.includes('总结.docx'), false);
    assert.equal(audit.includes('报告.pdf'), false);
    assert.equal(audit.includes(rootDir), false);
    const actions = mounted.db.prepare('SELECT action FROM mail_audit_event').all().map((r) => r.action);
    assert.ok(actions.includes('attachment.preview'));
    assert.ok(actions.includes('attachment.archive'));
  } finally {
    mounted.teardown();
    rmSync(rootDir, { recursive: true, force: true });
  }
});
