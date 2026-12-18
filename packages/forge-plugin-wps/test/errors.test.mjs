import test from 'node:test';
import assert from 'node:assert/strict';

import { KIND, REASON, DocsError, fromHttpStatus, fromFetchError, toEnvelope, normalizeError } from '../src/errors.mjs';

test('40100009 归为授权类，且要求重新登录而非重试', () => {
  const err = fromHttpStatus(401, { code: 40100009 });
  assert.equal(err.kind, KIND.AUTH);
  assert.equal(err.reason, REASON.NEED_REAUTH);
  assert.equal(err.code, 'KSO_40100009');
  assert.equal(err.retryable, false);
});

test('403000001 与 403008070 都是权限类，但细分原因不同', () => {
  const a = fromHttpStatus(403, { code: 403000001 });
  const b = fromHttpStatus(403, { code: 403008070 });
  assert.equal(a.kind, KIND.PERMISSION);
  assert.equal(a.reason, REASON.PERMISSION_DENIED);
  assert.equal(b.reason, REASON.NETWORK_NOT_ALLOWED);
});

test('404 是参数类不是网络类：重试不会让文档回来', () => {
  const err = fromHttpStatus(404, null);
  assert.equal(err.kind, KIND.PARAM);
  assert.equal(err.reason, REASON.NOT_FOUND);
});

test('5xx 归为网络类，且标记可重试', () => {
  const err = fromHttpStatus(503, null);
  assert.equal(err.kind, KIND.NETWORK);
  assert.equal(err.retryable, true);
});

test('业务码可能出现在 errCode 字段，不能只认 code', () => {
  const err = fromHttpStatus(400, { errCode: 403000001 });
  assert.equal(err.reason, REASON.PERMISSION_DENIED);
});

test('超时与不可达分开：用户的下一步动作不同', () => {
  const timeout = fromFetchError(Object.assign(new Error('x'), { name: 'TimeoutError' }));
  assert.equal(timeout.reason, REASON.NETWORK_TIMEOUT);
  const refused = fromFetchError(Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } }));
  assert.equal(refused.kind, KIND.NETWORK);
  assert.equal(refused.detail.cause, 'ECONNREFUSED');
});

test('信封字段固定，卡片与日志只依赖这一种形状', () => {
  const env = toEnvelope('forge_docs_list', new DocsError('DOCS_X', '出错了', { kind: KIND.AUTH, reason: REASON.NEED_REAUTH }));
  assert.deepEqual(Object.keys(env).sort(), ['code', 'kind', 'message', 'ok', 'reason', 'retryable', 'tool']);
  assert.equal(env.ok, false);
  assert.equal(env.tool, 'forge_docs_list');
});

test('非 DocsError 也归一，保证工具面不会漏出原始异常', () => {
  const err = normalizeError(new TypeError('boom'));
  assert.equal(err.code, 'DOCS_INTERNAL');
  assert.equal(err.detail.message, 'boom');
});

test('错误对象序列化不含 URL 与 token', () => {
  const err = fromHttpStatus(401, { code: 40100009 });
  const text = JSON.stringify(err.toJSON());
  assert.equal(/eyJ|Bearer|token=/u.test(text), false);
});
