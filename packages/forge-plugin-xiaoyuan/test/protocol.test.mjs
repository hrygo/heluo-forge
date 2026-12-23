import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeInput, finalResult, OUTCOME, replyDelta } from '../src/protocol.mjs';
import { createBindingApi } from '../src/binding-api.mjs';

const identity = { userId: 'test-user', botId: 'test-bot', botName: '测试机器人' };
const input = {
  schemaVersion: 1, type: 'input', ...identity, requestId: '550e8400-e29b-41d4-a716-446655440000',
  conversationId: 'test-chat', seq: 101, timestamp: 1000,
  data: { content: { type: 'text', text: '  交办原文  ' }, deadlineAt: 5000 },
};
delete input.botName;
const bytes = (value) => Buffer.from(JSON.stringify(value));

test('输入保留原文，最终回包沿用请求编号与输入序号', () => {
  for (const seq of [0, input.seq]) {
    const decoded = decodeInput(bytes({ ...input, seq }), identity);
    assert.equal(decoded.text, input.data.content.text);
    assert.deepEqual(finalResult(decoded, OUTCOME.success('最终答复'), 2000), {
      schemaVersion: 1, type: 'result', botId: input.botId, userId: input.userId,
      requestId: input.requestId, seq, timestamp: 2000,
      data: { status: 'SUCCESS', content: { type: 'text', text: '最终答复' } },
    });
    assert.equal(finalResult(decoded, OUTCOME.cancelled, 2000).data.status, 'FAILED');
  }
});

test('流式片段只携带帧序号和增量文本，信封与最终回包一致', () => {
  const decoded = decodeInput(bytes({ ...input, seq: 0 }), identity);
  const delta = replyDelta(decoded, 3, ' 续写 ', 2000);
  assert.deepEqual(delta, {
    schemaVersion: 1, type: 'delta', botId: input.botId, userId: input.userId,
    requestId: input.requestId, seq: 0, timestamp: 2000,
    data: { seqInReply: 3, text: ' 续写 ' },
  });
  assert.deepEqual(Object.keys(delta), Object.keys(finalResult(decoded, OUTCOME.success('最终答复'), 2000)));
});

test('未知类型、版本、越权和不符合约定的输入都无法进入队列', () => {
  for (const [change, code] of [
    [{ type: 'unsupported' }, 'UNSUPPORTED_TYPE'],
    [{ schemaVersion: 2 }, 'INVALID_MESSAGE'],
    [{ userId: 'other-user' }, 'WRONG_BINDING'],
    [{ botId: 'other-bot' }, 'WRONG_BINDING'],
    [{ seq: -1 }, 'INVALID_MESSAGE'],
    [{ seq: 2 ** 53 }, 'INVALID_MESSAGE'],
    [{ data: { content: { type: 'text', text: ' \n' } } }, 'INVALID_MESSAGE'],
    [{ data: { content: { type: 'image', text: '可读' } } }, 'INVALID_MESSAGE'],
  ]) {
    assert.throws(() => decodeInput(bytes({ ...input, ...change }), identity), { code });
  }
  assert.throws(() => decodeInput(Buffer.from([0xc3, 0x28]), identity), { code: 'INVALID_MESSAGE' });
});

test('卡片答复和文本答复用原任务及卡片标识生成提交指纹', () => {
  const replyTo = {
    requestId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
    interactionId: '0f37496b-8798-438d-8081-2be7db67bd11',
  };
  const answers = [{ id: 'period', selected: ['本周'] }];
  const card = { ...input, type: 'card_action', data: { replyTo, answers } };
  const answer = decodeInput(bytes(card), identity);
  assert.deepEqual(answer.replyTo, replyTo);
  assert.deepEqual(answer.answers, answers);
  assert.equal(answer.text, undefined);
  const text = decodeInput(bytes({ ...input, data: { ...input.data, replyTo } }), identity);
  assert.equal(text.text, input.data.content.text);
  assert.deepEqual(text.replyTo, replyTo);
  assert.notEqual(text.fingerprint, answer.fingerprint);
  assert.notEqual(text.fingerprint, decodeInput(bytes(input), identity).fingerprint);

  const referenceWithMetadata = { ...replyTo, timestamp: 1123 };
  const decoratedCard = {
    ...card, usable: true,
    data: {
      replyTo: referenceWithMetadata,
      answers: [{ ...answers[0], choice: '本周', custom: null }],
      source: 'mini-app',
    },
  };
  const decoratedText = {
    ...input, source: 'mini-app',
    data: {
      ...input.data, replyTo: referenceWithMetadata, metadata: {},
      content: { ...input.data.content, data: {} },
    },
  };
  assert.deepEqual(decodeInput(bytes(decoratedCard), identity), answer);
  assert.deepEqual(decodeInput(bytes(decoratedText), identity), text);

  const retarget = { ...replyTo, interactionId: '0f37496b-8798-438d-8081-2be7db67bd12' };
  assert.notEqual(answer.fingerprint, decodeInput(bytes({ ...card, data: { replyTo: retarget, answers } }), identity).fingerprint);
  for (const reference of [
    { requestId: replyTo.requestId },
    { requestId: replyTo.requestId, timestamp: 1123 },
    { ...replyTo, interactionId: 'invalid-card-id' },
  ]) {
    assert.throws(() => decodeInput(bytes({ ...card, data: { replyTo: reference, answers } }), identity), { code: 'INVALID_MESSAGE' });
    assert.throws(() => decodeInput(bytes({ ...input, data: { ...input.data, replyTo: reference } }), identity), { code: 'INVALID_MESSAGE' });
  }
  for (const data of [
    { answers },
    { replyTo, answers: [] },
    { replyTo, answers: [{ id: 'period', selected: ['本周', '本周'] }] },
    { replyTo, answers: [{ id: 'period', selected: ['本周'], custom: false }] },
  ]) assert.throws(() => decodeInput(bytes({ ...card, data }), identity), { code: 'INVALID_MESSAGE' });
});

test('只截断完整的 UTF-8 字符，结果符合 64 KiB 上限', () => {
  const decoded = decodeInput(bytes(input), identity);
  const { text } = finalResult(decoded, OUTCOME.success('汉😀'.repeat(30000)), 2000).data.content;
  assert.ok(Buffer.byteLength(text) <= 65536);
  assert.match(text, /（内容过长已截断）$/u);
  assert.ok(!text.includes('\ufffd'));
});

test('输出上限终态只携带可见的部分正文，沿用移动端链接规则和字节上限', () => {
  const decoded = decodeInput(bytes(input), identity);
  const error = { code: 'OUTPUT_TOKEN_LIMIT', message: '已达到模型输出上限，回复未完成。' };
  for (const text of ['', '  ']) {
    assert.deepEqual(finalResult(decoded, OUTCOME.outputTokenLimit(text), 2000).data, { status: 'FAILED', error });
  }
  const partial = '进展见[报告](file:///report.md)' + '汉😀'.repeat(30000);
  const result = finalResult(decoded, OUTCOME.outputTokenLimit(partial), 2000);
  assert.deepEqual(result.data.error, error);
  assert.deepEqual(result.data.content, finalResult(decoded, OUTCOME.success(partial), 2000).data.content);
  assert.match(result.data.content.text, /^进展见报告.+（内容过长已截断）$/u);
  const interruptedLink = '进展见[报告](file:///report.m';
  assert.equal(finalResult(decoded, OUTCOME.outputTokenLimit(interruptedLink), 2000).data.content.text, '进展见报告');
  for (const outcome of [OUTCOME.failed, OUTCOME.cancelled]) {
    assert.deepEqual(finalResult(decoded, outcome, 2000).data, { status: 'FAILED', error: { message: outcome.error } });
  }
});

test('文件列表超过单条报文上限时返回完整失败结果', () => {
  const decoded = decodeInput(bytes(input), identity);
  const url = 'https://files.corp.example/' + 'a'.repeat(4000);
  const files = Array.from({ length: 270 }, (_, index) => ({ display: index + '.txt', url }));
  const result = finalResult(decoded, { text: '文件已生成。', files }, 2000);
  assert.equal(result.seq, input.seq);
  assert.deepEqual(result.data, {
    status: 'FAILED', error: { message: '文件已生成，但文件列表超过回包大小限制。' },
  });
});

test('POST 取码用桌面 appId 作为 packageName，GET 状态只带业务身份，旧渠道不外发', async () => {
  const calls = [];
  const api = createBindingApi({
    apiBaseUrl: 'http://127.0.0.1:4111', channel: 'app-mini', description: '示例', agent: 'test-agent',
  }, async (url, init) => {
    calls.push([url, init]);
    const fields = { botId: identity.botId, botName: identity.botName };
    return Response.json(init.method === 'POST'
      ? { bound: false, ...fields, qrContent: 'aimbot://bind?token=demo', expireAt: 5000 }
      : { bound: true, ...fields, topic: 'persistent://aim/test/requests' });
  });
  assert.equal((await api.begin(identity)).bound, false);
  assert.equal((await api.status(identity)).topic, 'persistent://aim/test/requests');
  assert.equal(calls[0][0].pathname, '/api/chat/bot/binding');
  assert.equal(calls[0][0].search, '');
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    ...identity, packageName: 'com.heluo.forge.enterprise', description: '示例',
  });
  assert.equal(calls[1][0].pathname, '/api/chat/bot/binding/status');
  assert.deepEqual(Object.fromEntries(calls[1][0].searchParams), {
    userId: identity.userId, botId: identity.botId,
  });
  assert.ok(!('body' in calls[1][1]));
  for (const [, init] of calls) {
    assert.equal(init.headers['X-Bot-Agent'], 'test-agent');
    assert.equal(init.redirect, 'error');
    assert.ok(!Object.keys(init.headers).some((key) => /token|authorization/iu.test(key)));
  }
});

test('取码时服务端拒绝包名映射，保留 400 并停止，不降级重试', async () => {
  const calls = [];
  const api = createBindingApi({ apiBaseUrl: 'https://bind.corp.example' }, async (url, init) => {
    calls.push(JSON.parse(init.body));
    return new Response(null, { status: 400 });
  }, () => 'fixture-access');
  await assert.rejects(api.begin({ ...identity, userIdSource: 'workNo' }), {
    code: 'BINDING_REJECTED', details: { stage: 'bindingStart', upstreamStatus: 400 },
  });
  assert.deepEqual(calls, [{ ...identity, packageName: 'com.heluo.forge.enterprise' }]);
});

test('解绑请求仅提交工号与机器人编号，校验服务端操作结果', async () => {
  const calls = [];
  const responses = [
    Response.json({ unbound: true, botId: identity.botId, topic: 'persistent://test/unit/requests', topicRemoved: false }),
    Response.json({ unbound: false, botId: identity.botId, topic: null, topicRemoved: false }),
    Response.json({ unbound: true, botId: 'different-bot' }),
    new Response(null, { status: 400 }),
    new Response(null, { status: 503 }),
  ];
  const api = createBindingApi({
    apiBaseUrl: 'https://bind.corp.example', channel: 'app-mini', agent: 'test-agent', description: '示例',
  }, async (url, init) => {
    calls.push({ url: url.href, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    return responses.shift();
  });
  await api.revoke(identity);
  await api.revoke(identity);
  await assert.rejects(api.revoke(identity), { code: 'BINDING_INVALID' });
  await assert.rejects(api.revoke(identity), { code: 'BINDING_REJECTED' });
  await assert.rejects(api.revoke(identity), { code: 'BINDING_OFFLINE' });
  assert.deepEqual(calls, Array(5).fill({
    url: 'https://bind.corp.example/api/chat/bot/binding/revoke', method: 'POST',
    headers: { 'content-type': 'application/json' }, body: { userId: identity.userId, botId: identity.botId },
  }));
});

for (const scheme of ['http', 'https']) {
  test(`${scheme.toUpperCase()} 企业绑定的取码、查询和解绑保留网关前缀并使用当次 IAM Bearer 凭据`, async () => {
    const owner = { ...identity, userIdSource: 'workNo' };
    const calls = [];
    let reads = 0;
    const api = createBindingApi({ apiBaseUrl: `${scheme}://bind.corp.example/gateway/aim-yai/` }, async (url, init) => {
      calls.push({ path: url.pathname, authorization: init.headers.authorization });
      assert.equal(url.protocol, `${scheme}:`);
      assert.equal(init.redirect, 'error');
      assert.doesNotMatch(url.search + (init.body ?? ''), /fixture-access/u);
      if (url.pathname.endsWith('/revoke')) return Response.json({ botId: owner.botId, unbound: true });
      const response = { botId: owner.botId, botName: owner.botName, bound: true };
      return Response.json(init.method === 'GET' ? { ...response, topic: 'persistent://test/unit/requests' } : response);
    }, async (current) => {
      assert.equal(current, owner);
      return 'fixture-access-' + ++reads;
    });

    await api.begin(owner);
    await api.status(owner);
    await api.revoke(owner);
    assert.deepEqual(calls, [
      { path: '/gateway/aim-yai/api/chat/bot/binding', authorization: 'Bearer fixture-access-1' },
      { path: '/gateway/aim-yai/api/chat/bot/binding/status', authorization: 'Bearer fixture-access-2' },
      { path: '/gateway/aim-yai/api/chat/bot/binding/revoke', authorization: 'Bearer fixture-access-3' },
    ]);
  });

  test(`${scheme.toUpperCase()} 企业绑定缺少 IAM Token 时拒绝发送请求`, async () => {
    const owner = { ...identity, userIdSource: 'workNo' };
    const fetchRequest = () => assert.fail('binding request must be rejected before fetching');
    const api = createBindingApi({ apiBaseUrl: `${scheme}://bind.corp.example` }, fetchRequest, () => undefined);
    await assert.rejects(api.begin(owner), { code: 'BINDING_TOKEN_UNAVAILABLE' });
    await assert.rejects(api.status(owner), { code: 'BINDING_TOKEN_UNAVAILABLE' });
    await assert.rejects(api.revoke(owner), { code: 'BINDING_TOKEN_UNAVAILABLE' });
  });
}
