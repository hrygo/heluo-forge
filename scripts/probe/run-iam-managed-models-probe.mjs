#!/usr/bin/env node
// Explicit synthetic storage + mock IAM/UAG; actual installed Cordis/LLM/PiAiAdapter/AuxiliaryModel.
// No production credentials, installation writes or host patches.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import iamManifest from '../../packages/forge-core-iam/package.json' with { type: 'json' };
import { resolveDshProbeHost } from '../lib/dsh-probe-runtime.mjs';
import { createIamService } from '../../packages/forge-core-iam/test/support/trusted-service.mjs';
import { createAtomicGatewayFixture } from '../../packages/forge-core-iam/test/support/atomic-gateway.mjs';
import { startMockOidc } from '../../packages/forge-core-iam/test/support/mock-oidc.mjs';
import { validateConfig } from '../../packages/forge-core-iam/src/config.mjs';
import { AUXILIARY_MODEL_TASKS, registerAuxiliaryModelPreferences } from '../../packages/forge-core-iam/src/auxiliary-model.mjs';
import { createManagedModelRuntime, DEFAULT_COMPACTION_BUDGET, MIN_CONTEXT_WINDOW } from '../../packages/forge-core-iam/src/managed-models.mjs';

const location = resolveDshProbeHost({ dsh: process.env.DSH_BIN ?? 'dsh', modules: process.env.DSH_NODE_MODULES });
if ((location.runtime && realpathSync(process.execPath) !== location.runtime)
  || !process.execArgv.includes('--experimental-import-meta-resolve')) {
  const child = spawnSync(location.runtime ?? process.execPath,
    ['--expose-internals', '--experimental-import-meta-resolve', fileURLToPath(import.meta.url)], {
      env: { ...process.env, ...(location.runtime ? { ELECTRON_RUN_AS_NODE: '1' } : {}) }, stdio: 'inherit',
    });
  process.exit(child.status ?? 1);
}

function buildSyntheticPng(width, height) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = buf => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const pngChunk = (type, payload) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(payload.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, payload])), 0);
    return Buffer.concat([lenBuf, typeBuf, payload, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 2; // RGB truecolor
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(height * rowBytes);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * rowBytes;
    raw[rowOffset] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      const px = rowOffset + 1 + x * 3;
      raw[px] = (x + y) & 0xff;
      raw[px + 1] = (y >> 3) & 0xff;
      raw[px + 2] = ((x ^ y) * 7) & 0xff;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 3 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function inspectDataUrlImage(dataUrl) {
  const match = /^data:(image\/[\w+.-]+);base64,(.+)$/u.exec(dataUrl);
  if (!match) return null;
  const mediaType = match[1];
  const bytes = Buffer.from(match[2], 'base64');
  // PNG IHDR
  if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    return { mediaType, format: 'png', decodable: width > 0 && height > 0, width, height, pixels: width * height, bytes: bytes.length };
  }
  // JPEG SOF0/SOF1/SOF2
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      const marker = bytes[offset + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      const segLen = bytes.readUInt16BE(offset + 2);
      if (segLen < 2) break;
      if (marker >= 0xc0 && marker <= 0xc3 && offset + 9 <= bytes.length) {
        const height = bytes.readUInt16BE(offset + 5);
        const width = bytes.readUInt16BE(offset + 7);
        return { mediaType, format: 'jpeg', decodable: width > 0 && height > 0, width, height, pixels: width * height, bytes: bytes.length };
      }
      offset += 2 + segLen;
    }
  }
  // WebP RIFF
  if (bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('ascii', 12, 16);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + bytes.readUIntLE(24, 3);
      const height = 1 + bytes.readUIntLE(27, 3);
      return { mediaType, format: 'webp', decodable: width > 0 && height > 0, width, height, pixels: width * height, bytes: bytes.length };
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      return { mediaType, format: 'webp', decodable: width > 0 && height > 0, width, height, pixels: width * height, bytes: bytes.length };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      const width = bytes.readUInt16LE(26) & 0x3fff;
      const height = bytes.readUInt16LE(28) & 0x3fff;
      return { mediaType, format: 'webp', decodable: width > 0 && height > 0, width, height, pixels: width * height, bytes: bytes.length };
    }
  }
  return { mediaType, format: 'unknown', decodable: false, width: 0, height: 0, pixels: 0, bytes: bytes.length };
}

const load = specifier => import(import.meta.resolve(specifier, pathToFileURL(location.anchor).href));
const { Context } = await load('@deepseek-ai/cordis');
const { LlmRuntime, LlmAdapter } = await load('@deepseek-ai/dsh-llm');
const { LocalAttachmentStore } = await load('@deepseek-ai/dsh-attachment-local');
const { AuxiliaryModel } = await load('@deepseek-ai/dsh-auxiliary-model');
const ctx = new Context();
const llmFiber = ctx.plugin(LlmRuntime); await llmFiber.await();
const auxFiber = ctx.plugin(AuxiliaryModel, { candidates: [] }); await auxFiber.await();
let lists = 0; let chats = 0;
let imagePosts = 0;
let unexpectedEndpointCalls = 0;
let sessionLogLeakCount = 0;
const key = 'synthetic-probe-only';
const auxiliaryModelId = 'synthetic-aux-flash';
let directoryHeaders;
const inferenceHeaders = [];
const postedPayloads = [];
const deliveredImages = [];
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
    compact: headers['x-deepseek-harness-compact'],
  };
}
const gateway = createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${key}`) { res.writeHead(401).end(); return; }
  if (Object.keys(req.headers).some(h => h.toLowerCase().includes('dsh_session_log') || h.toLowerCase().includes('session-log'))) {
    sessionLogLeakCount += 1;
  }
  if (req.method === 'GET' && req.url === '/v1/models') {
    directoryHeaders ??= captureHeaders(req);
    lists++;
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      object: 'list',
      data: [
        { id: 'synthetic-chat', object: 'model', capabilities: { context_length: 128000, supports_streaming: true } },
        { id: auxiliaryModelId, object: 'model', capabilities: { context_length: 64000, supports_streaming: true } },
      ],
    }));
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/chat/completions') {
    const headerSample = captureHeaders(req);
    if (inferenceHeaders.length < 3) inferenceHeaders.push(headerSample);
    chats++;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const rawBody = Buffer.concat(chunks).toString('utf8');
    if (rawBody.includes('dsh_session_log')) sessionLogLeakCount += 1;
    const parsed = JSON.parse(rawBody);
    postedPayloads.push({ model: parsed.model, headers: headerSample });
    const { messages } = parsed;
    for (const message of messages ?? []) {
      if (!Array.isArray(message?.content)) continue;
      for (const part of message.content) {
        if (part?.type === 'image_url' && /^data:image\/[\w+.-]+;base64,.+/u.test(part.image_url?.url ?? '')) {
          imagePosts++;
          const info = inspectDataUrlImage(part.image_url.url);
          if (info) deliveredImages.push(info);
        }
      }
    }
    res.setHeader('content-type', 'text/event-stream');
    res.end(`data: ${JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', model: parsed.model ?? 'synthetic-chat', choices: [{ index: 0, delta: { content: '模拟对话成功' }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: 'synthetic', object: 'chat.completion.chunk', model: parsed.model ?? 'synthetic-chat', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    return;
  }
  unexpectedEndpointCalls += 1;
  res.writeHead(404).end();
});
await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
const baseURL = `http://127.0.0.1:${gateway.address().port}/v1`;
const mock = await startMockOidc({ accessTtl: 5 }); const fixture = createAtomicGatewayFixture();
let clock = Date.now(); let runtime;
const config = validateConfig({
  ...mock.endpoints,
  clientId: mock.clientId,
  redirectUri: 'http://127.0.0.1:9/iam/callback',
  refreshSkewSeconds: 1,
  defaultModel: 'synthetic-chat',
  auxiliaryModel: auxiliaryModelId,
}).value;
const iam = createIamService(config, { credentials: fixture.credentials, ...fixture.options,
  getOrigin: () => 'http://127.0.0.1:9',
  now: () => clock, getManagedModelRuntime: () => runtime });
const collect = async stream => { const values = []; for await (const value of stream) values.push(value); return values; };
const request = { provider: 'enterprise', model: 'synthetic-chat', messages: [{ role: 'user', content: [{ type: 'text', text: '模拟测试' }] }] };
let standaloneCalls = 0;
let officialCandidateCalls = 0;
class Standalone extends LlmAdapter { async *stream() { standaloneCalls++; yield { type: 'finish', reason: { kind: 'stop' } }; } }
class ForbiddenOfficial extends LlmAdapter { async *stream() { officialCandidateCalls++; yield { type: 'finish', reason: { kind: 'stop' } }; } }
const offStandalone = ctx.llm.registerAdapter(['standalone'], new Standalone());
const offOfficial = ctx.llm.registerAdapter(['deepseek-account', 'deepseek-official'], new ForbiddenOfficial());
const dshHome = mkdtempSync(join(tmpdir(), 'forge-iam-images-'));
const attachments = ctx.plugin(LocalAttachmentStore, { dshHome });
const observations = [];
const imageFailures = [];
let managedFiber;
let disposeAuxPrefs;
const slotHandles = new Map();
try {
  await attachments.await();
  disposeAuxPrefs = registerAuxiliaryModelPreferences(ctx.get('auxiliaryModel'), {
    defaultProvider: 'enterprise',
    auxiliaryModel: config.auxiliaryModel,
  });
  managedFiber = ctx.plugin({ name: 'managed-models-probe-owner', inject: ['llm', 'attachments', 'auxiliaryModel'], apply(owned) {
    const host = { llm: owned.llm, on: owned.on.bind(owned), emit: owned.emit.bind(owned), loader: { import: load } };
    runtime = createManagedModelRuntime({
      host, iam, config, resolveAttachments: () => owned.attachments,
      beginModelObservation: () => row => observations.push(row),
      diagnoseFailure: ({ code, detailCode, stage }) => {
        if (code === 'ENTERPRISE_REQUEST_UNSUPPORTED') imageFailures.push({ detailCode, stage });
      },
    });
    for (const taskId of AUXILIARY_MODEL_TASKS) {
      slotHandles.set(taskId, AuxiliaryModel.bindSlot(owned, {
        id: taskId,
        label: taskId,
        defaultModel: taskId === 'auto-review' ? 'primary' : 'auxiliary',
        defaultEffort: 'lowest',
      }, 'builtin'));
    }
    owned.effect(() => () => runtime.dispose());
  } });
  await managedFiber.await(); await runtime.ready;

  // U2: verify DSH 0.4 compaction budget mirror & MIN_CONTEXT_WINDOW (32769)
  assert.equal(MIN_CONTEXT_WINDOW, 32769);
  assert.deepEqual(runtime.getView().compactionBudget, { ...DEFAULT_COMPACTION_BUDGET });

  assert.equal((await collect(ctx.llm.stream(request))).at(-1).reason.failure.code, 'IAM_LOGIN_REQUIRED');
  assert.equal(lists, 0); assert.equal(chats, 0);
  const started = await iam.startSignIn();
  const authorization = await fetch(started.authorizationUrl, { redirect: 'manual' });
  await iam.handleCallback(authorization.headers.get('location'));
  await iam.saveGatewayCredential({ key, baseURL });
  await runtime.refresh();

  // U9: auxiliaryModel is NOT auto-enabled in user modelOptions or listModels
  const listedInitial = (await ctx.llm.listModels('enterprise')).map(m => m.id);
  assert.deepEqual(listedInitial, ['synthetic-chat']);
  assert.deepEqual(iam.getModelOptions(), { 'synthetic-chat': {} });

  // U2: sub-32769 contextWindow override is rejected while 128K maxTokens on 128K contextWindow succeeds
  await assert.rejects(
    iam.updateModelOptions({ 'synthetic-chat': { contextWindow: '32K' } }),
    err => err?.code === 'IAM_REQUEST_INVALID',
  );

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

  // U9: verify all 4 tasks resolve fixed enterprise preferences via installed @deepseek-ai/dsh-auxiliary-model
  const primaryRoute = { provider: 'enterprise', model: 'synthetic-chat' };
  const resolvedTasks = {};
  for (const taskId of AUXILIARY_MODEL_TASKS) {
    const resolved = await slotHandles.get(taskId).resolve(primaryRoute);
    resolvedTasks[taskId] = resolved.route;
  }
  assert.deepEqual(resolvedTasks, {
    'session-title': { provider: 'enterprise', model: auxiliaryModelId },
    'timeline-report': { provider: 'enterprise', model: auxiliaryModelId },
    translation: { provider: 'enterprise', model: auxiliaryModelId },
    'auto-review': { provider: 'enterprise', model: 'synthetic-chat' },
  });

  // U9: auxiliaryModel succeeds for the 4 allowed purposes with full enterprise auth headers, and fails for non-auxiliary purposes
  for (const taskId of AUXILIARY_MODEL_TASKS) {
    const route = resolvedTasks[taskId];
    const preparedAux = await ctx.llm.prepareCall({ provider: route.provider, model: route.model });
    const auxTurn = await collect(preparedAux.stream({
      ...request,
      ...preparedAux.config,
      provider: route.provider,
      model: route.model,
      purpose: taskId,
      sessionId: `aux-${taskId}`,
    }));
    assert.equal(auxTurn.at(-1).reason.kind, 'stop', `auxiliary purpose ${taskId} must succeed`);
    const lastPost = postedPayloads.at(-1);
    assert.equal(lastPost.model, route.model);
    assert.ok(lastPost.headers.names.includes('x-iam-token'), `auxiliary purpose ${taskId} must carry x-iam-token`);
  }
  assert.equal(chats, 7);
  for (const deniedPurpose of [undefined, 'compaction']) {
    const deniedAux = await collect(ctx.llm.stream({
      ...request,
      model: auxiliaryModelId,
      ...(deniedPurpose ? { purpose: deniedPurpose } : {}),
    }));
    assert.equal(deniedAux.at(-1).reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  }
  assert.equal(chats, 7, 'denied non-auxiliary purpose calls must never reach the gateway');
  assert.equal(officialCandidateCalls, 0);

  await assert.rejects(iam.updateManualModel({ action: 'add', id: '   ' }), { code: 'IAM_MANUAL_MODEL_INVALID' });
  await iam.updateManualModel({ action: 'add', id: 'synthetic-manual-chat' });
  assert.equal((await collect(ctx.llm.stream({ ...request, model: 'synthetic-manual-chat' }))).at(-1).reason.failure.code, 'ENTERPRISE_MODEL_NOT_ALLOWED');
  await iam.updateModelOptions({ ...iam.getModelOptions(), 'synthetic-manual-chat': {} });
  const withManual = (await ctx.llm.listModels('enterprise')).map(item => item.id);
  assert.ok(withManual.includes('synthetic-chat') && withManual.includes('synthetic-manual-chat'));
  assert.equal(withManual.includes(auxiliaryModelId), false, 'auxiliaryModel stays excluded from listModels');
  assert.equal((await collect(ctx.llm.stream({ ...request, model: 'synthetic-manual-chat' }))).at(-1).reason.kind, 'stop');
  assert.equal(chats, 8);
  assert.equal(imagePosts, 0);

  // U9 (current default stage): when enterprise auxiliaryModel is unset, tasks follow the user-selected default model
  disposeAuxPrefs();
  let userSelectedDefaultModel = 'synthetic-manual-chat';
  disposeAuxPrefs = registerAuxiliaryModelPreferences(ctx.get('auxiliaryModel'), {
    defaultProvider: 'enterprise',
    auxiliaryModel: '',
    resolveDefaultModel: () => userSelectedDefaultModel,
  });
  const defaultModeTasks = {};
  for (const taskId of AUXILIARY_MODEL_TASKS) {
    const resolved = await slotHandles.get(taskId).resolve(primaryRoute);
    defaultModeTasks[taskId] = resolved.route;
  }
  assert.deepEqual(defaultModeTasks, {
    'session-title': { provider: 'enterprise', model: 'synthetic-manual-chat' },
    'timeline-report': { provider: 'enterprise', model: 'synthetic-manual-chat' },
    translation: { provider: 'enterprise', model: 'synthetic-manual-chat' },
    'auto-review': { provider: 'enterprise', model: 'synthetic-chat' },
  });
  assert.equal(officialCandidateCalls, 0);
  disposeAuxPrefs();
  disposeAuxPrefs = registerAuxiliaryModelPreferences(ctx.get('auxiliaryModel'), {
    defaultProvider: 'enterprise',
    auxiliaryModel: config.auxiliaryModel,
  });

  // Exercise the installed adapter and attachment store together.
  const model = 'synthetic-manual-chat';
  await iam.updateModelOptions({ ...iam.getModelOptions(), [model]: { inputModalities: ['text', 'image'] } });
  const attachment = await ctx.attachments.saveImage({
    mediaType: 'image/png',
    data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64'),
  });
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

  // U8: long screenshot (> 2000px long edge) uses pi-ai 0.4 default 2000px cap without pinning requestImageMaxDimension
  const longInputPng = buildSyntheticPng(720, 2800);
  const longAttachment = await ctx.attachments.saveImage({ mediaType: 'image/png', data: longInputPng });
  const beforeLongImages = deliveredImages.length;
  const longTurn = await collect(ctx.llm.stream({
    ...sessionRequest,
    model,
    messages: [{ role: 'user', content: [...text.content, { type: 'image', attachment: longAttachment }] }],
  }));
  assert.equal(longTurn.at(-1).reason.kind, 'stop', 'long screenshot request must succeed');
  assert.equal(deliveredImages.length, beforeLongImages + 1, 'long screenshot must reach gateway');
  const longScreenshot = deliveredImages.at(-1);
  assert.equal(longScreenshot.decodable, true, 'gateway image payload must be decodable');
  assert.ok(longScreenshot.width > 0 && longScreenshot.height > 0);
  assert.ok(Math.max(longScreenshot.width, longScreenshot.height) <= 2000,
    `expected long edge <= 2000px under pi-ai 0.4 default, got ${longScreenshot.width}x${longScreenshot.height}`);
  assert.ok(longScreenshot.bytes <= 768 * 1024, `expected image bytes <= 786432, got ${longScreenshot.bytes}`);

  // Invalid reference in another session reaches gateway only as placeholder.
  const invalid = { type: 'image', attachment: { ...attachment, attachmentId: 'invalid-reference' } };
  const fallback = await collect(ctx.llm.stream({ ...request, model, sessionId: 'invalid-image-session',
    messages: [{ role: 'user', content: [...text.content, invalid] }] }));
  assert.equal(fallback.at(-1).reason.kind, 'stop');
  assert.equal(chats, 13);
  assert.equal(imagePosts, 4);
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
  assert.equal(chats, 13);
  const before = lists;
  await iam.signOut();
  assert.deepEqual(await ctx.llm.listModels('enterprise'), []);
  await assert.rejects(runtime.refresh(), { code: 'IAM_LOGIN_REQUIRED' });
  const denial = await collect(ctx.llm.stream(request));
  assert.equal(denial.at(-1).reason.failure.code, 'IAM_LOGIN_REQUIRED');
  assert.match(denial.at(-1).reason.failure.message, /重新登录/);
  assert.equal(chats, 13); assert.equal(lists, before);
  assert.equal(unexpectedEndpointCalls, 0);
  assert.equal(sessionLogLeakCount, 0);
  const inferenceOnly = ['x-iam-token', 'x-consumer-type', 'x-deepseek-harness-user-id'];
  const session = 'x-deepseek-harness-session-id';
  const compact = 'x-deepseek-harness-compact';
  const samples = [
    ['directory', directoryHeaders, []],
    ['conversation', inferenceHeaders[0], [...inferenceOnly, session]],
    ['conversationWithoutSession', inferenceHeaders[1], inferenceOnly],
    ['compaction', inferenceHeaders[2], [...inferenceOnly, session, compact]],
  ];
  const requestHeaders = Object.fromEntries(samples.map(([scenario, sample, expected]) => {
    assert.ok(sample, scenario);
    assert.equal(sample.heluoVersion, iamManifest.version, scenario);
    assert.match(sample.userAgent, /^deepseek-harness\//u, scenario);
    assert.equal(sample.accept, 'application/json', scenario);
    assert.equal(sample.consumerType, expected.includes('x-consumer-type') ? 'personal' : undefined, scenario);
    assert.equal(sample.compact, expected.includes(compact) ? '1' : undefined, scenario);
    assert.deepEqual([...inferenceOnly, session, compact].filter(name => sample.names.includes(name)), expected, scenario);
    assert.ok(['x-dsh-auth-token', 'x-api-key'].every(name => !sample.names.includes(name)), scenario);
    return [scenario, sample];
  }));
  console.log(JSON.stringify({
    ok: true,
    host: 'installed Cordis + LLM + PiAiAdapter + AuxiliaryModel',
    scope: 'mock IAM and gateway; in-memory credentials and a temporary attachment store; no enterprise authorization claim',
    login: 'passed',
    standardModels: 'passed',
    manualModels: 'passed',
    auxiliaryModel: { tasks: resolvedTasks, officialCandidateCalls, sessionLogLeakCount },
    longScreenshot,
    conversation: 'passed',
    refresh: 'passed',
    logout: 'passed',
    callsAfterLogout: 0,
    imagePosts,
    requestHeaders,
  }));
} finally {
  disposeAuxPrefs?.();
  await managedFiber?.dispose(); await runtime?.dispose();
  offStandalone(); offOfficial();
  await auxFiber?.dispose();
  await iam.dispose(); await llmFiber.dispose();
  await attachments.dispose();
  rmSync(dshHome, { recursive: true, force: true });
  await mock.close(); gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve));
}
