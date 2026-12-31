#!/usr/bin/env node
// Explicit synthetic storage + mock IAM/UAG; actual installed Cordis/LLM/PiAiAdapter.
// No production credentials, installation writes or host patches.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import iamManifest from '../../packages/forge-core-iam/package.json' with { type: 'json' };
import { resolveDshProbeHost } from '../lib/dsh-probe-runtime.mjs';
import { createIamService } from '../../packages/forge-core-iam/test/support/trusted-service.mjs';
import { createAtomicGatewayFixture } from '../../packages/forge-core-iam/test/support/atomic-gateway.mjs';
import { startMockOidc } from '../../packages/forge-core-iam/test/support/mock-oidc.mjs';
import { validateConfig } from '../../packages/forge-core-iam/src/config.mjs';
import { createManagedModelRuntime } from '../../packages/forge-core-iam/src/managed-models.mjs';

const location = resolveDshProbeHost({ dsh: process.env.DSH_BIN ?? 'dsh', modules: process.env.DSH_NODE_MODULES });
if ((location.runtime && realpathSync(process.execPath) !== location.runtime)
  || !process.execArgv.includes('--experimental-import-meta-resolve')) {
  const child = spawnSync(location.runtime ?? process.execPath,
    ['--expose-internals', '--experimental-import-meta-resolve', fileURLToPath(import.meta.url)], {
      env: { ...process.env, ...(location.runtime ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, stdio: 'inherit',
    });
  process.exit(child.status ?? 1);
}
const load = specifier => import(import.meta.resolve(specifier, pathToFileURL(location.anchor).href));
const { Context } = await load('@deepseek-ai/cordis');
const { LlmRuntime, LlmAdapter } = await load('@deepseek-ai/dsh-llm');
const { LocalAttachmentStore } = await load('@deepseek-ai/dsh-attachment-local');
const ctx = new Context();
const llmFiber = ctx.plugin(LlmRuntime); await llmFiber.await();
let lists = 0; let chats = 0;
let imagePosts = 0;
const key = 'synthetic-probe-only';
let directoryHeaders;
const inferenceHeaders = [];
function captureHeaders(req) {
  const { headers } = req;
  return {
    method: req.method,
    path: req.url,
    httpVersion: req.httpVersion,
    names: Object.keys(headers).sort(),
    heluoVersion: headers['x-heluo-client'],
    userAgent: headers['user-agent'],
    accept: headers.accept,
    acceptEncoding: headers['accept-encoding'],
    consumerType: headers['x-consumer-type'],
    sessionId: headers['x-session-id'],
    harnessSessionId: headers['x-deepseek-harness-session-id'],
    compact: headers['x-deepseek-harness-compact'],
  };
}
const gateway = createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${key}`) { res.writeHead(401).end(); return; }
  if (req.method === 'GET' && req.url === '/v1/models') {
    directoryHeaders ??= captureHeaders(req);
    lists++; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ object: 'list', data: [{ id: 'synthetic-chat', object: 'model' }] })); return;
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    if (inferenceHeaders.length < 3) inferenceHeaders.push(captureHeaders(req));
    chats++;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { messages } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (messages.some(message => Array.isArray(message.content) && message.content.some(part =>
      part.type === 'image_url' && /^data:image\/[\w+.-]+;base64,.+/u.test(part.image_url.url)))) imagePosts++;
    res.setHeader('content-type', 'text/event-stream');
    res.end(`data: ${JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', model: 'synthetic-chat', choices: [{ index: 0, delta: { content: '模拟对话成功' }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', model: 'synthetic-chat', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`); return;
  }
  res.writeHead(404).end();
});
await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
const baseURL = `http://127.0.0.1:${gateway.address().port}/v1`;
const mock = await startMockOidc({ accessTtl: 5 }); const fixture = createAtomicGatewayFixture();
let clock = Date.now(); let runtime;
const config = validateConfig({ ...mock.endpoints, clientId: mock.clientId,
  redirectUri: 'http://127.0.0.1:9/iam/callback', refreshSkewSeconds: 1 }).value;
const iam = createIamService(config, { credentials: fixture.credentials, ...fixture.options,
  getOrigin: () => 'http://127.0.0.1:9',
  now: () => clock, getManagedModelRuntime: () => runtime });
const collect = async stream => { const values = []; for await (const value of stream) values.push(value); return values; };
const request = { provider: 'enterprise', model: 'synthetic-chat', messages: [{ role: 'user', content: [{ type: 'text', text: '模拟测试' }] }] };
let standaloneCalls = 0;
class Standalone extends LlmAdapter { async *stream() { standaloneCalls++; yield { type: 'finish', reason: { kind: 'stop' } }; } }
const offStandalone = ctx.llm.registerAdapter(['standalone'], new Standalone());
const dshHome = mkdtempSync(join(tmpdir(), 'forge-iam-images-'));
const attachments = ctx.plugin(LocalAttachmentStore, { dshHome });
const observations = [];
const imageFailures = [];
let managedFiber;
try {
  await attachments.await();
  managedFiber = ctx.plugin({ name: 'managed-models-probe-owner', inject: ['llm', 'attachments'], apply(owned) {
    const host = { llm: owned.llm, on: owned.on.bind(owned), emit: owned.emit.bind(owned), loader: { import: load } };
    runtime = createManagedModelRuntime({
      host, iam, config, resolveAttachments: () => owned.attachments,
      beginModelObservation: () => row => observations.push(row),
      diagnoseFailure: ({ code, detailCode, stage }) => {
        if (code === 'ENTERPRISE_REQUEST_UNSUPPORTED') imageFailures.push({ detailCode, stage });
      },
    });
    owned.effect(() => () => runtime.dispose());
  } });
  await managedFiber.await(); await runtime.ready;
  assert.equal((await collect(ctx.llm.stream(request))).at(-1).reason.failure.code, 'IAM_LOGIN_REQUIRED');
  assert.equal(lists, 0); assert.equal(chats, 0);
  const started = await iam.startSignIn();
  const authorization = await fetch(started.authorizationUrl, { redirect: 'manual' });
  await iam.handleCallback(authorization.headers.get('location'));
  await iam.saveGatewayCredential({ key, baseURL });
  await runtime.refresh();
  assert.equal((await ctx.llm.listModels('enterprise'))[0].id, 'synthetic-chat');
  const forbidden = await collect(ctx.llm.stream({ ...request, provider: 'standalone' }));
  assert.equal(forbidden.at(-1).reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED'); assert.equal(standaloneCalls, 0);
  const sessionRequest = { ...request, sessionId: 'synthetic-session' };
  const reply = await collect(ctx.llm.stream(sessionRequest));
  assert.equal(reply.filter(item => item.type === 'text-delta').map(item => item.text).join(''), '模拟对话成功');
  assert.equal(reply.at(-1).reason.kind, 'stop'); assert.equal(chats, 1);
  const preparedBeforeRefresh = await ctx.llm.prepareCall({ provider: request.provider, model: request.model });
  clock += 4500; await iam.resolveToken();
  assert.equal((await collect(preparedBeforeRefresh.stream({ ...request, ...preparedBeforeRefresh.config }))).at(-1).reason.kind, 'stop');
  assert.equal(chats, 2);
  await runtime.refresh();
  assert.equal(mock.counts.refresh, 1);
  assert.equal((await collect(ctx.llm.stream({ ...sessionRequest, purpose: 'compaction' }))).at(-1).reason.kind, 'stop'); assert.equal(chats, 3);
  await assert.rejects(iam.updateManualModel({ action: 'add', id: '   ' }), { code: 'IAM_MANUAL_MODEL_INVALID' });
  await iam.updateManualModel({ action: 'add', id: 'synthetic-manual-chat' });
  assert.equal((await collect(ctx.llm.stream({ ...request, model: 'synthetic-manual-chat' }))).at(-1).reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  await iam.updateModelOptions({ ...iam.getModelOptions(), 'synthetic-manual-chat': {} });
  const withManual = (await ctx.llm.listModels('enterprise')).map(item => item.id);
  assert.ok(withManual.includes('synthetic-chat') && withManual.includes('synthetic-manual-chat'));
  assert.equal((await collect(ctx.llm.stream({ ...request, model: 'synthetic-manual-chat' }))).at(-1).reason.kind, 'stop');
  assert.equal(chats, 4);
  assert.equal(imagePosts, 0);
  // Exercise the installed adapter and attachment store together. A successful
  // placeholder retry must not count as delivery of the original image.
  const model = 'synthetic-manual-chat';
  await iam.updateModelOptions({ ...iam.getModelOptions(), [model]: { inputModalities: ['text', 'image'] } });
  const attachment = await ctx.attachments.saveImage({
    mediaType: 'image/png',
    data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  });
  // A tiny PNG fits even if the adapter silently reduces its byte budget.
  const target = ctx.llm.imageRequestTarget(request.provider, model, attachment);
  assert.equal(target.maxImageBytes, 768 * 1024);
  assert.equal(target.imageTargetBytes, 768 * 1024);
  const image = { type: 'image', attachment };
  const [text] = request.messages;
  const upload = { role: 'user', content: [...text.content, image] };
  const toolCall = { role: 'assistant', source: { provider: request.provider, model },
    content: [{ type: 'tool-call', id: 'read01', name: 'read_image', arguments: '{"file_path":"sample.png"}' }] };
  const toolResult = { role: 'tool', toolCallId: 'read01', content: [image] };
  for (const [scenario, messages] of [
    ['upload', [upload]],
    ['history', [upload, text]],
    ['read_image', [text, toolCall, toolResult]],
  ]) {
    const beforePosts = chats;
    const beforeImages = imagePosts;
    const turn = await collect(ctx.llm.stream({ ...sessionRequest, model, messages }));
    assert.equal(turn.at(-1).reason.kind, 'stop', scenario + ' ' + (turn.at(-1).reason.failure?.code ?? ''));
    assert.equal(chats - beforePosts, 1, scenario);
    assert.equal(imagePosts - beforeImages, 1, scenario + ' must send image bytes');
  }
  // An invalid reference in another session must reach the gateway only as a
  // placeholder, even when the Host is observing this call.
  const invalid = { type: 'image', attachment: { ...attachment, attachmentId: 'invalid-reference' } };
  const fallback = await collect(ctx.llm.stream({ ...request, model, sessionId: 'invalid-image-session',
    messages: [{ role: 'user', content: [...text.content, invalid] }] }));
  assert.equal(fallback.at(-1).reason.kind, 'stop');
  assert.equal(chats, 8);
  assert.equal(imagePosts, 3);
  assert.deepEqual(imageFailures, [{ detailCode: 'INVALID_ATTACHMENT_REF', stage: 'local' }]);
  assert.equal(observations.at(-1).outcome, 'success');
  assert.equal(observations.at(-1).first_error_code, 'content');
  await runtime.refresh();
  assert.ok((await ctx.llm.listModels('enterprise')).some(item => item.id === 'synthetic-manual-chat'));
  const removedFirst = await iam.updateManualModel({ action: 'remove', id: 'synthetic-manual-chat' });
  assert.equal(removedFirst.removed, true);
  const removedAgain = await iam.updateManualModel({ action: 'remove', id: 'synthetic-manual-chat' });
  assert.equal(removedAgain.removed, false);
  assert.equal((await ctx.llm.listModels('enterprise')).some(item => item.id === 'synthetic-manual-chat'), false);
  assert.equal((await collect(ctx.llm.stream({ ...request, model: 'synthetic-manual-chat' }))).at(-1).reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  assert.equal(chats, 8);
  const before = lists;
  await iam.signOut();
  assert.deepEqual(await ctx.llm.listModels('enterprise'), []);
  await assert.rejects(runtime.refresh(), { code: 'IAM_LOGIN_REQUIRED' });
  const denial = await collect(ctx.llm.stream(request));
  assert.equal(denial.at(-1).reason.failure.code, 'IAM_LOGIN_REQUIRED');
  assert.match(denial.at(-1).reason.failure.message, /重新登录/);
  assert.equal(chats, 8); assert.equal(lists, before);
  const inferenceOnly = ['x-iam-token', 'x-consumer-type', 'x-deepseek-harness-user-id'];
  const sessionHeaders = ['x-deepseek-harness-session-id', 'x-session-id'];
  const compact = 'x-deepseek-harness-compact';
  const samples = [
    ['directory', directoryHeaders, []],
    ['conversation', inferenceHeaders[0], [...inferenceOnly, ...sessionHeaders]],
    ['conversationWithoutSession', inferenceHeaders[1], inferenceOnly],
    ['compaction', inferenceHeaders[2], [...inferenceOnly, ...sessionHeaders, compact]],
  ];
  const requestHeaders = Object.fromEntries(samples.map(([scenario, sample, expected]) => {
    assert.ok(sample, scenario);
    const { sessionId, harnessSessionId, ...publicSample } = sample;
    assert.equal(publicSample.heluoVersion, iamManifest.version, scenario);
    assert.match(publicSample.userAgent, /^deepseek-harness\//u, scenario);
    assert.equal(publicSample.accept, 'application/json', scenario);
    assert.equal(publicSample.consumerType, expected.includes('x-consumer-type') ? 'personal' : undefined, scenario);
    assert.equal(publicSample.compact, expected.includes(compact) ? '1' : undefined, scenario);
    const expectedSession = expected.includes('x-session-id') ? 'synthetic-session' : undefined;
    assert.equal(sessionId, expectedSession, scenario);
    assert.equal(harnessSessionId, expectedSession, scenario);
    assert.deepEqual([...inferenceOnly, ...sessionHeaders, compact].filter(name => publicSample.names.includes(name)), expected, scenario);
    assert.ok(['x-dsh-auth-token', 'x-api-key'].every(name => !publicSample.names.includes(name)), scenario);
    return [scenario, publicSample];
  }));
  console.log(JSON.stringify({ ok: true, host: 'installed Cordis + LLM + PiAiAdapter',
    scope: 'mock IAM and gateway; in-memory credentials and a temporary attachment store; no enterprise authorization claim',
    login: 'passed', standardModels: 'passed', manualModels: 'passed', conversation: 'passed', refresh: 'passed', logout: 'passed', callsAfterLogout: 0,
    imagePosts, requestHeaders }));
} finally {
  await managedFiber?.dispose(); await runtime?.dispose(); offStandalone(); await iam.dispose(); await llmFiber.dispose();
  await attachments.dispose();
  rmSync(dshHome, { recursive: true, force: true });
  await mock.close(); gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve));
}
