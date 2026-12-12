import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import test from 'node:test';

import { truncateUtf8Bytes } from '../src/shared/prompt-utils.mjs';

const LIMIT = 32 * 1024;

test('truncateUtf8Bytes: 正好 32768 字节时不截断，原样返回', () => {
  const input = 'a'.repeat(LIMIT);
  const result = truncateUtf8Bytes(input, LIMIT);
  assert.equal(result.truncated, false);
  assert.equal(result.text, input);
  assert.equal(result.byteLength, LIMIT);
});

test('truncateUtf8Bytes: 纯 ASCII 32769 字节截断至 32768 字节', () => {
  const result = truncateUtf8Bytes('a'.repeat(LIMIT + 1), LIMIT);
  assert.equal(result.truncated, true);
  assert.equal(result.byteLength, LIMIT);
  assert.equal(result.text, 'a'.repeat(LIMIT));
});

test('truncateUtf8Bytes: 全中文跨界时回退至字符边界（32766 字节）且无替换字符', () => {
  const result = truncateUtf8Bytes('中'.repeat(20000), LIMIT);
  assert.equal(result.truncated, true);
  // 32768 落在第 10923 个字符（3 字节）中间，回退 2 字节至 32766
  assert.equal(result.byteLength, 32766);
  assert.equal(result.text.includes('\uFFFD'), false);
  assert.equal(Buffer.byteLength(result.text, 'utf8'), result.byteLength);
});

test('truncateUtf8Bytes: 4 字节 emoji 跨界时整体丢弃（32765 字节）', () => {
  const result = truncateUtf8Bytes(`${'a'.repeat(32765)}😀${'b'.repeat(10)}`, LIMIT);
  assert.equal(result.truncated, true);
  assert.equal(result.byteLength, 32765);
  assert.equal(result.text.includes('\uFFFD'), false);
});

test('truncateUtf8Bytes: 字符边界正好重合时截断至该边界（32766 字节）', () => {
  const result = truncateUtf8Bytes(`${'a'.repeat(32766)}${'中'.repeat(3)}`, LIMIT);
  assert.equal(result.truncated, true);
  assert.equal(result.byteLength, 32766);
  assert.equal(result.text.includes('\uFFFD'), false);
  assert.equal(Buffer.byteLength(result.text, 'utf8'), result.byteLength);
});

test('truncateUtf8Bytes: 限内小文本不截断、原样返回', () => {
  const result = truncateUtf8Bytes('hello 中文', LIMIT);
  assert.equal(result.truncated, false);
  assert.equal(result.text, 'hello 中文');
  assert.equal(result.byteLength, Buffer.byteLength('hello 中文', 'utf8'));
});

test('truncateUtf8Bytes: maxBytes 为 0 时返回空串并标记已截断', () => {
  const result = truncateUtf8Bytes('hello', 0);
  assert.equal(result.text, '');
  assert.equal(result.truncated, true);
  assert.equal(result.byteLength, 0);
});
