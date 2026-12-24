import test from 'node:test';
import assert from 'node:assert/strict';
import { diffSkillMarkdown, diffText } from '../lib/text-diff.js';

const utf8 = text => new TextEncoder().encode(text);

test('diffText handles identical text and CRLF/LF normalization', () => {
  assert.deepEqual(diffText('a\nb\nc\n', 'a\r\nb\r\nc\r\n'), {
    identical: true,
    addedLines: 0,
    removedLines: 0,
    contextLines: 0,
    hunks: [],
    truncated: false,
  });
});

test('diffText produces accurate unified hunks with line numbers and context', () => {
  const before = ['line 1', 'line 2', 'line 3', 'line 4', 'line 5', 'line 6', 'line 7', 'line 8', 'line 9', 'line 10'].join('\n') + '\n';
  const after = ['line 1', 'line 2 updated', 'line 3', 'line 4', 'line 5', 'line 6', 'line 7', 'line 8', 'line 9', 'line 10', 'line 11'].join('\n') + '\n';
  const result = diffText(before, after, { contextLines: 2 });
  assert.equal(result.identical, false);
  assert.equal(result.addedLines, 2);
  assert.equal(result.removedLines, 1);
  assert.equal(result.truncated, false);
  assert.equal(result.hunks.length, 2);
  assert.equal(result.hunks[0].oldStart, 1);
  assert.equal(result.hunks[0].newStart, 1);
  assert.deepEqual(
    result.hunks[0].lines.filter(line => line.kind !== 'context').map(line => [line.kind, line.oldLine, line.newLine, line.text]),
    [
      ['removed', 2, null, 'line 2'],
      ['added', null, 2, 'line 2 updated'],
    ],
  );
  assert.deepEqual(
    result.hunks[1].lines.filter(line => line.kind !== 'context').map(line => [line.kind, line.oldLine, line.newLine, line.text]),
    [['added', null, 11, 'line 11']],
  );
});

test('diffText enforces output truncation, size budget and edit distance caps', () => {
  const a = Array.from({ length: 40 }, (_, i) => `old-${i}`).join('\n');
  const b = Array.from({ length: 40 }, (_, i) => `new-${i}`).join('\n');
  const truncated = diffText(a, b, { maxOutputLines: 10 });
  assert.equal(truncated.truncated, true);
  assert.ok(truncated.omittedLines > 0);
  assert.equal(truncated.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0), 10);

  const tooMany = diffText(a, b, { maxEditDistance: 5 });
  assert.equal(tooMany.fallbackReason, 'tooManyChanges');
  assert.equal(tooMany.truncated, true);
  assert.deepEqual(tooMany.hunks, []);

  const tooLarge = diffText('x'.repeat(200), 'y'.repeat(200), { maxBytes: 100 });
  assert.equal(tooLarge.fallbackReason, 'tooLarge');
  assert.equal(tooLarge.truncated, true);
});

test('diffSkillMarkdown handles missing local SKILL.md, identical bytes and binary inputs', () => {
  const remote = utf8('---\nname: demo\ndescription: v2\n---\nHello\n');
  assert.equal(diffSkillMarkdown(remote, remote).identical, true);

  const missing = diffSkillMarkdown(undefined, remote);
  assert.equal(missing.fallbackReason, 'missingLocal');
  assert.equal(missing.addedLines, 5);

  const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0x00, 0x01]);
  const binary = diffSkillMarkdown(invalidUtf8, remote);
  assert.equal(binary.fallbackReason, 'binary');
  assert.equal(binary.truncated, true);
});
