import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  MAX_DELIVERABLE_BYTES,
  sanitizeDeliverableName,
  saveTaskDeliverables,
} from '../src/deliverables.mjs';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function artifactMeta({ id, label, bytes }) {
  return {
    id,
    label,
    authorized: true,
    downloadable: true,
    byteSize: bytes.length,
    sha256: sha256(bytes),
  };
}

function workspaceFixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'forge-experts-deliverables-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function fetchMap(entries) {
  const calls = [];
  const fetchArtifact = async (artifactId) => {
    calls.push(artifactId);
    const entry = entries[artifactId];
    if (!entry) throw new Error('Attachment unavailable');
    if (entry.error) throw entry.error;
    return { artifacts: [entry.artifact] };
  };
  return { calls, fetchArtifact };
}

test('sanitizeDeliverableName strips traversal, separators, controls and preserves extensions', () => {
  assert.equal(sanitizeDeliverableName('../../etc/passwd'), 'etc_passwd');
  const report = sanitizeDeliverableName('../报告/季度 建议.txt');
  assert.equal(report, '报告_季度 建议.txt');
  assert.equal(report.includes('/'), false);
  assert.equal(report.includes('\\'), false);
  assert.equal(report.includes('..'), false);
  assert.equal(sanitizeDeliverableName('a\u202Eb\u0007c.xlsx'), 'ab c.xlsx');
  assert.equal(sanitizeDeliverableName('evil..txt'), 'evil.txt');
  assert.equal(sanitizeDeliverableName(''), 'download');
  assert.equal(sanitizeDeliverableName('   '), 'download');
  assert.equal(sanitizeDeliverableName('.'), 'download');
  assert.equal(sanitizeDeliverableName('..'), 'download');
  assert.equal(sanitizeDeliverableName('CON.txt'), '_CON.txt');
  const long = sanitizeDeliverableName(`${'😀'.repeat(200)}.md`);
  assert.ok(Buffer.byteLength(long) <= 195, `utf8 bytes ${Buffer.byteLength(long)}`);
  assert.ok(long.length <= 195, `utf16 units ${long.length}`);
  assert.equal(long.endsWith('.md'), true);
  assert.equal(long.isWellFormed(), true);
  const chinese = sanitizeDeliverableName(`${'中'.repeat(150)}.xlsx`);
  assert.ok(Buffer.byteLength(chinese) <= 195, `utf8 bytes ${Buffer.byteLength(chinese)}`);
  assert.ok(chinese.length <= 195, `utf16 units ${chinese.length}`);
  assert.equal(chinese.endsWith('.xlsx'), true);
});

test('saveTaskDeliverables saves verified binary files under experts/<taskId>/ and reports savedFiles', async (t) => {
  const root = workspaceFixture(t);
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0xfe, 0xff, 0x10, 0x20]);
  const id = '11111111-1111-4111-8111-111111111111';
  const meta = artifactMeta({ id, label: '../../reports/分析 结果.xlsx', bytes });
  const { calls, fetchArtifact } = fetchMap({
    [id]: { artifact: { ...meta, contentBase64: bytes.toString('base64') } },
  });
  const outcome = await saveTaskDeliverables({
    workspaceRoot: root,
    taskId: 'task_f2fba63c1bf74909',
    artifacts: [meta],
    fetchArtifact,
  });
  assert.deepEqual(outcome.fileErrors, []);
  assert.deepEqual(outcome.savedFiles, [{
    name: 'reports_分析 结果.xlsx',
    localPath: 'experts/task_f2fba63c1bf74909/reports_分析 结果.xlsx',
    size: bytes.length,
    sha256: sha256(bytes),
    artifactId: id,
  }]);
  assert.deepEqual(calls, [id]);
  const saved = readFileSync(path.join(root, outcome.savedFiles[0].localPath));
  assert.equal(Buffer.compare(saved, bytes), 0);
});

test('saveTaskDeliverables reuses identical files and suffixes conflicting names', async (t) => {
  const root = workspaceFixture(t);
  const firstBytes = Buffer.from('first report\n', 'utf8');
  const secondBytes = Buffer.from('second report\n', 'utf8');
  const firstId = '22222222-2222-4222-8222-222222222222';
  const secondId = '33333333-3333-4333-8333-333333333333';
  const firstMeta = artifactMeta({ id: firstId, label: '报告.txt', bytes: firstBytes });
  const secondMeta = artifactMeta({ id: secondId, label: '报告.txt', bytes: secondBytes });
  const { calls, fetchArtifact } = fetchMap({
    [firstId]: { artifact: { ...firstMeta, contentBase64: firstBytes.toString('base64') } },
    [secondId]: { artifact: { ...secondMeta, contentBase64: secondBytes.toString('base64') } },
  });
  const first = await saveTaskDeliverables({
    workspaceRoot: root, taskId: 'task_reuse', artifacts: [firstMeta], fetchArtifact,
  });
  assert.equal(first.savedFiles[0].name, '报告.txt');
  assert.equal(calls.length, 1);

  const repeat = await saveTaskDeliverables({
    workspaceRoot: root, taskId: 'task_reuse', artifacts: [firstMeta], fetchArtifact,
  });
  assert.equal(repeat.savedFiles[0].name, '报告.txt');
  assert.equal(repeat.savedFiles[0].localPath, 'experts/task_reuse/报告.txt');
  assert.equal(calls.length, 1, 'identical existing file must be reused without another download');

  const conflict = await saveTaskDeliverables({
    workspaceRoot: root, taskId: 'task_reuse', artifacts: [secondMeta], fetchArtifact,
  });
  assert.equal(conflict.fileErrors.length, 0);
  assert.equal(conflict.savedFiles[0].name, '报告-1.txt');
  assert.equal(readFileSync(path.join(root, conflict.savedFiles[0].localPath), 'utf8'), secondBytes.toString());
  assert.equal(calls.length, 2);
});

test('saveTaskDeliverables continues after partial failures and never writes unverified content', async (t) => {
  const root = workspaceFixture(t);
  const goodBytes = Buffer.from('good output', 'utf8');
  const badShaBytes = Buffer.from('bad output!', 'utf8');
  const badSizeBytes = Buffer.from('short', 'utf8');
  const goodId = '44444444-4444-4444-8444-444444444444';
  const badShaId = '55555555-5555-4555-8555-555555555555';
  const badSizeId = '66666666-6666-4666-8666-666666666666';
  const apiFailId = '77777777-7777-4777-8777-777777777777';
  const tooLargeId = '88888888-8888-4888-8888-888888888888';
  const goodMeta = artifactMeta({ id: goodId, label: 'good.txt', bytes: goodBytes });
  const badShaMeta = { ...artifactMeta({ id: badShaId, label: 'bad-sha.txt', bytes: goodBytes }), sha256: 'f'.repeat(64) };
  const badSizeMeta = artifactMeta({ id: badSizeId, label: 'bad-size.txt', bytes: goodBytes });
  const apiFailMeta = artifactMeta({ id: apiFailId, label: 'api-fail.txt', bytes: goodBytes });
  const tooLargeMeta = {
    ...artifactMeta({ id: tooLargeId, label: 'big.bin', bytes: Buffer.from('x') }),
    byteSize: MAX_DELIVERABLE_BYTES + 1,
  };
  const { calls, fetchArtifact } = fetchMap({
    [goodId]: { artifact: { ...goodMeta, contentBase64: goodBytes.toString('base64') } },
    [badShaId]: { artifact: { ...badShaMeta, contentBase64: badShaBytes.toString('base64') } },
    [badSizeId]: { artifact: { ...badSizeMeta, contentBase64: badSizeBytes.toString('base64') } },
    [apiFailId]: { error: new Error('attachment endpoint failed') },
  });
  const outcome = await saveTaskDeliverables({
    workspaceRoot: root,
    taskId: 'task_partial',
    artifacts: [goodMeta, badShaMeta, badSizeMeta, apiFailMeta, tooLargeMeta],
    fetchArtifact,
  });
  assert.deepEqual(outcome.savedFiles.map((file) => file.name), ['good.txt']);
  assert.equal(readFileSync(path.join(root, outcome.savedFiles[0].localPath), 'utf8'), 'good output');
  assert.equal(outcome.fileErrors.length, 4);
  const errorsById = Object.fromEntries(outcome.fileErrors.map((item) => [item.artifactId, item.error]));
  assert.match(errorsById[badShaId], /checksum/u);
  assert.match(errorsById[badSizeId], /size/u);
  assert.match(errorsById[apiFailId], /attachment endpoint failed/u);
  assert.match(errorsById[tooLargeId], /8MB/u);
  assert.equal(calls.includes(tooLargeId), false, 'oversized artifact must be skipped before download');
  for (const name of ['bad-sha.txt', 'bad-size.txt', 'api-fail.txt', 'big.bin']) {
    assert.equal(existsSync(path.join(root, 'experts', 'task_partial', name)), false, name);
  }
  assert.equal(readFileSync(path.join(root, 'experts', 'task_partial', 'good.txt'), 'utf8'), 'good output');
});

test('saveTaskDeliverables rejects traversal, symlinked directories, and symlinked file targets', async (t) => {
  const root = workspaceFixture(t);
  const outside = workspaceFixture(t);
  const id = '99999999-9999-4999-8999-999999999999';
  const bytes = Buffer.from('escape attempt', 'utf8');
  const meta = artifactMeta({ id, label: 'report.txt', bytes });
  const { fetchArtifact } = fetchMap({
    [id]: { artifact: { ...meta, contentBase64: bytes.toString('base64') } },
  });

  const badTask = await saveTaskDeliverables({
    workspaceRoot: root, taskId: '../outside', artifacts: [meta], fetchArtifact,
  });
  assert.equal(badTask.savedFiles.length, 0);
  assert.match(badTask.fileErrors[0].error, /Invalid task id/u);
  assert.equal(existsSync(path.join(outside, 'report.txt')), false);

  const linkedRoot = workspaceFixture(t);
  symlinkSync(outside, path.join(linkedRoot, 'experts'), process.platform === 'win32' ? 'junction' : 'dir');
  const linkedDir = await saveTaskDeliverables({
    workspaceRoot: linkedRoot, taskId: 'task_symlink', artifacts: [meta], fetchArtifact,
  });
  assert.equal(linkedDir.savedFiles.length, 0);
  assert.match(linkedDir.fileErrors[0].error, /Unsafe workspace directory/u);
  assert.equal(existsSync(path.join(outside, 'task_symlink', 'report.txt')), false);

  let fileLinkTested = false;
  const fileLinkedRoot = workspaceFixture(t);
  mkdirSync(path.join(fileLinkedRoot, 'experts', 'task_filelink'), { recursive: true });
  const outsideFile = path.join(outside, 'outside-report.txt');
  writeFileSync(outsideFile, 'original outside');
  try {
    symlinkSync(outsideFile, path.join(fileLinkedRoot, 'experts', 'task_filelink', 'report.txt'), 'file');
    fileLinkTested = true;
  } catch { /* Windows without symlink privilege: directory junction check above still covers escape */ }
  if (fileLinkTested) {
    const linkedFile = await saveTaskDeliverables({
      workspaceRoot: fileLinkedRoot, taskId: 'task_filelink', artifacts: [meta], fetchArtifact,
    });
    assert.equal(linkedFile.savedFiles.length, 0);
    assert.match(linkedFile.fileErrors[0].error, /Unsafe workspace file target/u);
    assert.equal(readFileSync(outsideFile, 'utf8'), 'original outside');
  }

  const absoluteLabel = sanitizeDeliverableName('/etc/passwd');
  assert.equal(absoluteLabel.includes('/'), false);
  assert.notEqual(absoluteLabel, '/etc/passwd');
});

test('saveTaskDeliverables rejects malformed base64 and invalid workspace roots without writing', async (t) => {
  const root = workspaceFixture(t);
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const bytes = Buffer.from('valid content', 'utf8');
  const meta = artifactMeta({ id, label: 'report.txt', bytes });
  const badBase64 = await saveTaskDeliverables({
    workspaceRoot: root,
    taskId: 'task_bad64',
    artifacts: [meta],
    fetchArtifact: async () => ({ artifacts: [{ ...meta, contentBase64: 'not base64 !!!' }] }),
  });
  assert.equal(badBase64.savedFiles.length, 0);
  assert.match(badBase64.fileErrors[0].error, /base64/u);
  assert.equal(existsSync(path.join(root, 'experts', 'task_bad64', 'report.txt')), false);

  const relativeRoot = await saveTaskDeliverables({
    workspaceRoot: 'relative/workspace',
    taskId: 'task_relative',
    artifacts: [meta],
    fetchArtifact: async () => ({ artifacts: [{ ...meta, contentBase64: bytes.toString('base64') }] }),
  });
  assert.equal(relativeRoot.savedFiles.length, 0);
  assert.match(relativeRoot.fileErrors[0].error, /Workspace root/u);
});

test('saveTaskDeliverables writes long multibyte and emoji filenames within byte/unit limits', async (t) => {
  const root = workspaceFixture(t);
  const cases = [
    {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      label: `${'中'.repeat(150)}.xlsx`,
      bytes: Buffer.from('chinese report', 'utf8'),
      ext: '.xlsx',
    },
    {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      label: `${'😀'.repeat(100)}.txt`,
      bytes: Buffer.from('emoji report', 'utf8'),
      ext: '.txt',
    },
  ];
  for (const item of cases) {
    const meta = artifactMeta({ id: item.id, label: item.label, bytes: item.bytes });
    const { fetchArtifact } = fetchMap({
      [item.id]: { artifact: { ...meta, contentBase64: item.bytes.toString('base64') } },
    });
    const outcome = await saveTaskDeliverables({
      workspaceRoot: root,
      taskId: 'task_long_names',
      artifacts: [meta],
      fetchArtifact,
    });
    assert.deepEqual(outcome.fileErrors, []);
    assert.equal(outcome.savedFiles.length, 1);
    const saved = outcome.savedFiles[0];
    assert.ok(Buffer.byteLength(saved.name, 'utf8') <= 200, `bytes ${Buffer.byteLength(saved.name, 'utf8')}`);
    assert.ok(saved.name.length <= 200, `units ${saved.name.length}`);
    assert.equal(saved.name.endsWith(item.ext), true);
    assert.equal(saved.name.isWellFormed(), true);
    assert.equal(readFileSync(path.join(root, saved.localPath), 'utf8'), item.bytes.toString('utf8'));
  }
});

test('saveTaskDeliverables reserves suffix room for -999 conflict names', async (t) => {
  const root = workspaceFixture(t);
  const label = `${'中'.repeat(120)}.txt`;
  const baseName = sanitizeDeliverableName(label);
  const ext = '.txt';
  const stem = baseName.slice(0, baseName.length - ext.length);
  const taskDir = path.join(root, 'experts', 'task_suffix');
  mkdirSync(taskDir, { recursive: true });
  for (let index = 0; index < 999; index += 1) {
    const name = index === 0 ? baseName : `${stem}-${index}${ext}`;
    writeFileSync(path.join(taskDir, name), `existing-${index}`);
  }
  const bytes = Buffer.from('final conflict content', 'utf8');
  const id = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const meta = artifactMeta({ id, label, bytes });
  const { fetchArtifact } = fetchMap({
    [id]: { artifact: { ...meta, contentBase64: bytes.toString('base64') } },
  });
  const outcome = await saveTaskDeliverables({
    workspaceRoot: root,
    taskId: 'task_suffix',
    artifacts: [meta],
    fetchArtifact,
  });
  assert.deepEqual(outcome.fileErrors, []);
  assert.equal(outcome.savedFiles[0].name, `${stem}-999${ext}`);
  assert.ok(Buffer.byteLength(outcome.savedFiles[0].name, 'utf8') <= 200);
  assert.ok(outcome.savedFiles[0].name.length <= 200);
  assert.equal(readFileSync(path.join(taskDir, outcome.savedFiles[0].name), 'utf8'), bytes.toString('utf8'));
});

test('downloadArtifact rejects oversized base64 before decoding', async (t) => {
  const root = workspaceFixture(t);
  const bytes = Buffer.from('abc', 'utf8');
  const id = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const meta = artifactMeta({ id, label: 'too-big.txt', bytes });
  const outcome = await saveTaskDeliverables({
    workspaceRoot: root,
    taskId: 'task_base64_limit',
    artifacts: [meta],
    maxBytes: 3,
    fetchArtifact: async () => ({
      artifacts: [{ ...meta, contentBase64: 'A'.repeat(40) }],
    }),
  });
  assert.equal(outcome.savedFiles.length, 0);
  assert.match(outcome.fileErrors[0].error, /8MB limit/u);
  assert.equal(existsSync(path.join(root, 'experts', 'task_base64_limit', 'too-big.txt')), false);
});
