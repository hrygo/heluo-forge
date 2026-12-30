import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import {
  MAIL_EXPECTED_SLOTS,
  MAIL_OPTIONAL_SLOTS,
  buildScheduleProbePluginSource,
  inspectAsarMailCompatibility,
  resolveDshAsarPath,
  runFts5TrigramBenchmark,
} from '../scripts/probe/run-mail-m0b-probe.mjs';

function buildSyntheticAsar(fileMap) {
  const root = { files: {} };
  const chunks = [];
  let offset = 0;

  for (const [relPath, content] of Object.entries(fileMap)) {
    const parts = relPath.split('/').filter(Boolean);
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      node.files[parts[i]] ??= { files: {} };
      node = node.files[parts[i]];
    }
    const buf = Buffer.from(content, 'utf8');
    node.files[parts.at(-1)] = { size: buf.length, offset: String(offset) };
    chunks.push(buf);
    offset += buf.length;
  }

  const jsonBuf = Buffer.from(JSON.stringify(root), 'utf8');
  const padding = (4 - (jsonBuf.length % 4)) % 4;
  const headerPayload = Buffer.concat([jsonBuf, Buffer.alloc(padding)]);
  const headerBuf = Buffer.alloc(16);
  headerBuf.writeUInt32LE(4, 0);
  headerBuf.writeUInt32LE(8 + headerPayload.length, 4);
  headerBuf.writeUInt32LE(4 + headerPayload.length, 8);
  headerBuf.writeUInt32LE(jsonBuf.length, 12);
  return Buffer.concat([headerBuf, headerPayload, ...chunks]);
}

test('runFts5TrigramBenchmark verifies ENABLE_FTS5 and CJK/ASCII phrase hits', () => {
  const res = runFts5TrigramBenchmark({ docCount: 500 });
  assert.equal(res.ok, true);
  assert.equal(res.docCount, 500);
  assert.ok(res.compileOptions.some((o) => o.includes('ENABLE_FTS5')));
  assert.ok(res.zhQuery.hits > 0);
  assert.ok(res.asciiQuery.hits > 0);
  assert.equal(typeof res.indexMs, 'number');
});

test('buildScheduleProbePluginSource covers schedule CRUD and contains no credentials or host paths', () => {
  const src = buildScheduleProbePluginSource();
  assert.match(src, /ctx\.inject\(\['schedule', 'sessionController'\]/u);
  assert.match(src, /kind: 'weekly'/u);
  assert.match(src, /kind: 'daily'/u);
  assert.match(src, /kind: 'new_once'/u);
  assert.match(src, /expectedUpdatedAt/u);
  assert.match(src, /action: 'delete'/u);
  assert.doesNotMatch(src, /\/Users\/|\/Applications\/|Bearer |apiKey/u);
});

test('inspectAsarMailCompatibility passes when all slots/services exist and fails closed on missing entries', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-m0b-asar-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const allSlotsText = [...MAIL_EXPECTED_SLOTS, ...MAIL_OPTIONAL_SLOTS].join('\n');
  assert.equal(MAIL_EXPECTED_SLOTS.length, 27);
  assert.ok(MAIL_EXPECTED_SLOTS.includes('conversation.user.text.node'));
  assert.ok(MAIL_EXPECTED_SLOTS.includes('userText'));
  const fullAsar = join(dir, 'full.asar');
  writeFileSync(fullAsar, buildSyntheticAsar({
    'dsh/node_modules/@deepseek-ai/dsh-schedule/package.json': JSON.stringify({ version: '0.4.0-rc.2' }),
    'dsh/node_modules/@deepseek-ai/dsh-llm/package.json': JSON.stringify({ version: '0.4.0-rc.2' }),
    'dsh/node_modules/@deepseek-ai/dsh-web-server/package.json': JSON.stringify({ version: '0.4.0-rc.2' }),
    'dsh/node_modules/@deepseek-ai/dsh-web-server/lib/index.js': 'export function start() {}',
    'dsh/node_modules/@deepseek-ai/dsh-client-input-triggers/lib/client.js': allSlotsText,
  }));

  const fullResult = inspectAsarMailCompatibility(fullAsar);
  assert.equal(fullResult.ok, true);
  assert.equal(fullResult.dshVersion, '0.4.0-rc.2');
  assert.deepEqual(fullResult.missingSlots, []);
  assert.deepEqual(fullResult.optionalMissingSlots, []);
  assert.equal(fullResult.services.webServer.hasCspHeader, false);
  assert.equal(fullResult.notificationServicePresent, false);

  const missingSlotsText = MAIL_EXPECTED_SLOTS.filter((s) => s !== 'tool.call.toolview').join('\n');
  const brokenAsar = join(dir, 'broken.asar');
  writeFileSync(brokenAsar, buildSyntheticAsar({
    'dsh/node_modules/@deepseek-ai/dsh-schedule/package.json': JSON.stringify({ version: '0.3.0-rc.2' }),
    'dsh/node_modules/@deepseek-ai/dsh-llm/package.json': JSON.stringify({ version: '0.3.0-rc.2' }),
    'dsh/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js': missingSlotsText,
  }));

  const brokenResult = inspectAsarMailCompatibility(brokenAsar);
  assert.equal(brokenResult.ok, false);
  assert.equal(brokenResult.services.schedule.present, true);
  assert.deepEqual(brokenResult.missingSlots, ['tool.call.toolview']);
  assert.deepEqual(brokenResult.optionalMissingSlots, [...MAIL_OPTIONAL_SLOTS]);
});

test('run-mail-m0b-probe CLI outputs valid JSON for --fts5 --docs 200 --json', () => {
  const script = resolve('scripts/probe/run-mail-m0b-probe.mjs');
  const stdout = execFileSync(process.execPath, [script, '--fts5', '--docs', '200', '--json'], {
    encoding: 'utf8',
  });
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.fts5.docCount, 200);
  assert.ok(parsed.fts5.zhQuery.hits > 0);
  assert.ok(parsed.fts5.asciiQuery.hits > 0);
});

test('resolveDshAsarPath resolves app.asar directly and through symlinks, returning null when absent', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-m0b-asar-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const resourcesDir = join(dir, 'Fake.app', 'Contents', 'Resources');
  const dshDir = join(resourcesDir, 'runtime', 'cli', 'bin');
  mkdirSync(dshDir, { recursive: true });
  const asarPath = join(resourcesDir, 'app.asar');
  const dshBin = join(dshDir, 'dsh');
  writeFileSync(asarPath, 'fake-asar');
  writeFileSync(dshBin, '#!/bin/sh\n');

  const expected = realpathSync(asarPath);
  assert.equal(resolveDshAsarPath(dshBin), expected);

  if (process.platform !== 'win32') {
    const linkDir = join(dir, 'bin');
    mkdirSync(linkDir, { recursive: true });
    const linkPath = join(linkDir, 'dsh');
    symlinkSync(dshBin, linkPath);
    assert.equal(resolveDshAsarPath(linkPath), expected);
  }

  assert.equal(resolveDshAsarPath(join(dir, 'missing', 'bin', 'dsh')), null);
});
