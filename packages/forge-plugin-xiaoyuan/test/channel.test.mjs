import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate, setTimeout } from 'node:timers/promises';
import test from 'node:test';
import { validateConfig } from '../src/config.mjs';
import { createInstance, requireIdentity, storageLocation } from '../src/identity.mjs';
import { createService } from '../src/service.mjs';
import { openStore } from '../src/store.mjs';
import { decodeInput } from '../src/protocol.mjs';
import { startFileServer } from '../dev/file-server.mjs';

const BOT = 'test-bot';
const USER = '000007';
const TOPIC = 'persistent://test/unit/requests';
const RESPONSE_TOPIC = 'persistent://test/unit/responses';
// The two environments as the enterprise namespace states them: connection only.
const DEPLOYMENT = { profiles: {
  DEV: { apiBaseUrl: 'https://bind-dev.corp.example', brokerUrl: 'pulsar://127.0.0.1:6650', pulsarNamespace: 'aim/dev' },
  OA: { apiBaseUrl: 'https://bind-oa.corp.example', brokerUrl: 'pulsar+ssl://broker-oa.corp.example:6651', pulsarNamespace: 'aim/office' },
} };
// Each environment's Pulsar token is a credential reference the plugin resolves when it connects.
const TOKENS = Object.freeze({
  xiaoyuan_dev_pulsar_token: 'synthetic-dev-token', xiaoyuan_office_pulsar_token: 'synthetic-oa-token',
});
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const requestId = (id) => '550e8400-e29b-41d4-a716-' + String(id).padStart(12, '0');
const input = (id, text, conversationId = 'chat', fields = {}) => ({
  schemaVersion: 1, type: 'input', botId: BOT, userId: USER, requestId: requestId(id),
  conversationId, seq: id, timestamp: 1000, data: { content: { type: 'text', text } }, ...fields,
});
const bytes = (value) => Buffer.from(JSON.stringify(value));
const action = (id, card, answers, fields = {}) => ({
  ...input(id, ''), type: 'card_action', ...fields,
  data: { replyTo: { requestId: card.requestId, interactionId: card.data.interactionId }, answers },
});
const closedCard = (card) => ({
  ...card, data: { state: 'closed', interactionId: card.data.interactionId },
});

async function until(predicate, betweenChecks) {
  if (betweenChecks) {
    for (let count = 0; count < 100; count += 1) {
      if (await predicate()) return;
      await betweenChecks();
    }
    assert.fail('Host did not reach the expected state');
  }
  // Keep fast setImmediate polling for in-memory transitions, then fall back
  // to timer polling so real async I/O (e.g. fs.promises.stat in workspace checks)
  // does not exhaust the poll budget under contended CI load.
  for (let count = 0; count < 20; count += 1) {
    if (await predicate()) return;
    await setImmediate();
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await setTimeout(10);
  }
  if (await predicate()) return;
  assert.fail('Host did not reach the expected state');
}

function interactionGateway() {
  const frames = [];
  const pending = new Set();
  const outcomes = [];
  let changed = Promise.withResolvers();
  let peer;
  let nextEvent = 0;
  function push(frame) {
    frames.push(frame);
    changed.resolve();
    changed = Promise.withResolvers();
  }
  function open(event, agentId, request) {
    const eventId = 'event-' + ++nextEvent;
    pending.add(eventId);
    push({ type: 'waterfall', event, eventId, agentId, request });
    return eventId;
  }
  function settle(eventId, outcome, notify = true) {
    if (!pending.delete(eventId)) return;
    outcomes.push({ eventId, outcome });
    if (notify) push({ type: 'cancel', eventId });
  }
  return {
    open, settle, outcomes,
    gateway: {
      wireStream: {
        async *open(endpoint, payload, uplink, caller, signal) {
          assert.equal(endpoint, '$events');
          assert.deepEqual(payload, { args: {} });
          assert.equal(typeof uplink[Symbol.asyncIterator], 'function');
          assert.equal(caller, peer);
          const abort = () => changed.resolve();
          signal.addEventListener('abort', abort, { once: true });
          try {
            yield { type: 'ready', clientId: 'test-client' };
            while (!signal.aborted) {
              if (frames.length > 0) yield frames.shift();
              else await changed.promise;
            }
          } finally {
            signal.removeEventListener('abort', abort);
          }
        },
      },
    },
    connection: {
      createPeer(options) {
        assert.deepEqual(options, { principal: { kind: 'owner' }, interactions: 'answer' });
        peer = { dispose: async () => {} };
        return peer;
      },
      createSharedFetchHandler(path) {
        assert.equal(path, '/api');
        return { async fetch(request, caller) {
          assert.equal(caller, peer);
          assert.equal(new URL(request.url).pathname, '/api/$events/result');
          const { rpcId, method, payload } = await request.json();
          assert.equal(method, '$events/result');
          const { clientId, eventId, outcome } = payload.args;
          assert.equal(clientId, 'test-client');
          settle(eventId, outcome, false);
          return Response.json({ type: 'server-response', rpcId, result: { ok: true } });
        } };
      },
    },
  };
}

async function fixture(t, options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'xiaoyuan-test-'));
  const profile = { home: directory, dir: join(directory, 'profile') };
  if (options.enterpriseBundle) profile.startedBundles = ['@heluo/forge-enterprise-bundle'];
  await mkdir(profile.dir);
  const rawConfig = {
    enabled: true, apiBaseUrl: 'https://bind-dev.corp.example', brokerUrl: 'pulsar://127.0.0.1:6650',
    responseTopic: RESPONSE_TOPIC, botName: '测试机器人', sdkDirectory: directory, stateDirectory: directory,
    ...(options.fileUploadBaseUrl && { fileUploadBaseUrl: options.fileUploadBaseUrl }),
    ...(options.fileDeliveryTarget && { fileDeliveryTarget: options.fileDeliveryTarget }),
  };
  const { value: config, issues } = validateConfig(rawConfig);
  assert.equal(issues, undefined);
  const events = new EventEmitter();
  const dirB = join(directory, 'workspace-b-dir');
  if (options.multi) await mkdir(dirB, { recursive: true });
  const unavailableDir = join(directory, '__missing_workspace_dir__');
  const environments = new Map([
    ['env-a', { id: 'env-a', resources: [{ kind: 'dir', path: directory }], realDir: directory }],
    ['env-b', { id: 'env-b', resources: [{ kind: 'dir', path: dirB }], realDir: dirB }],
  ]);
  const a = { id: 'workspace-a', defaultEnvironmentId: 'env-a', title: 'A', sessionIds: [] };
  const b = { id: 'workspace-b', defaultEnvironmentId: 'env-b', title: 'B', sessionIds: [] };
  const workspaces = options.multi ? [a, b] : [a];
  const sessions = new Map();
  const agents = new Map();
  const interactions = options.interactions ? interactionGateway() : undefined;
  const created = [];
  const submitted = [];
  const cancelled = [];
  const interruptedChildren = [];
  const nativeCancelOptions = [];
  const secrets = new Map(Object.entries(options.deployment ? TOKENS : {}));
  const calls = [];
  const deliveries = [];
  const attempted = [];
  const heartbeats = [];
  const heartbeatAttempts = [];
  const diagnostics = [];
  const toolRegistrations = [];
  let signedIn = true;
  let workNoAvailable = true;
  let userId = USER;
  let subject = 'test-subject';
  let botId;
  let bound = options.bound ?? false;
  let timer = 10000;
  let receiver;
  let disconnected;
  let network = true;
  let zone = options.networkZone;
  let acceptSend = true;
  let acceptHeartbeat = true;
  let turn = 0;
  let service;
  const iam = {
    getSession: () => ({ signedIn, principal: { issuer: 'https://iam.corp.example', subject } }),
    getAccessToken: async () => 'fixture-iam-access',
    getIdentityProfile: () => workNoAvailable ? { workNo: userId } : undefined,
  };

  function emit(sessionId, type, data) {
    const session = sessions.get(sessionId);
    const event = { type, data };
    session.events.push(event);
    events.emit('session/event', session, event);
  }

  function cancelSession(sessionId) {
    cancelled.push(sessionId);
    options.onNativeCancel?.();
    if (!options.manualCancel) {
      emit(sessionId, 'turn/end', { turn, reason: { kind: 'aborted', reason: { kind: 'user' } } });
    }
    return { accepted: true };
  }

  function agentFor(sessionId) {
    if (!agents.has(sessionId)) {
      const tools = new Map();
      const ctx = {
        tools: { register(definition) {
          assert.equal(tools.has(definition.name), false);
          tools.set(definition.name, definition);
          toolRegistrations.push(definition.name);
          return () => tools.delete(definition.name);
        } },
        systemPrompt: { section: () => () => {} },
      };
      agents.set(sessionId, {
        id: sessionId, session: sessions.get(sessionId), ctx, tools,
        inbox: { nextStep: [], nextTurn: [], remove(id) {
          for (const queue of [this.nextStep, this.nextTurn]) {
            const i = queue.findIndex((message) => message.id === id);
            if (i >= 0) { queue.splice(i, 1); return true; }
          }
          return false;
        } },
        cancel(cause, controls) {
          nativeCancelOptions.push({ sessionId, cause, controls });
          return cancelSession(sessionId);
        },
      });
    }
    return agents.get(sessionId);
  }

  function claim(prompt, id = prompt.requestId) {
    const agent = agentFor(prompt.sessionId);
    turn += 1;
    emit(agent.id, 'turn/start', { turn });
    events.emit('agent/inbox/claimed', { agent, message: { source: { rpcId: id } }, turn });
    emit(agent.id, 'user/message', { source: { rpcId: id } });
    return turn;
  }

  function submitDesktop(sessionId, text, rpcId) {
    const message = { id: rpcId, role: 'user', source: { kind: 'user', rpcId }, content: [{ type: 'text', text }] };
    events.emit('agent/inbox/inserted', { agent: agentFor(sessionId), message });
    return { sessionId, message };
  }

  async function claimDesktop({ sessionId, message }) {
    const agent = agentFor(sessionId);
    const at = ++turn;
    emit(sessionId, 'turn/start', { turn: at });
    events.emit('agent/inbox/claimed', { agent, message, turn: at });
    const args = { agent, messages: [message], turn: at, step: 1, signal: new AbortController().signal };
    const dispatch = events.listeners('agent/pre-step')
      .reduceRight((next, listener) => () => listener(args, next), async () => ({ kind: 'enter', messages: [message] }));
    await dispatch();
    emit(sessionId, 'user/message', { turn: at, ...message });
    return at;
  }

  function complete(prompt, reply, at = turn) {
    emit(prompt.sessionId, 'assistant/message', { turn: at, message: {
      content: [{ type: 'reasoning', text: '原生思考全文' }, { type: 'text', text: reply }],
    } });
    emit(prompt.sessionId, 'turn/end', { turn: at, reason: { kind: 'completed' } });
  }

  function stream(prompt, frame) {
    const { sessionId } = prompt;
    events.emit('agent/assistant-stream', { agent: { id: sessionId, session: sessions.get(sessionId) }, frame });
  }

  function delegate(parentSessionId, id, at) {
    if (!sessions.has(id)) sessions.set(id, { id, events: [] });
    const run = { parentSessionId, id, runId: id + '-run', local: true };
    emit(parentSessionId, 'tool/call', { turn: at, callId: id, name: 'subagent' });
    events.emit('subagent/start', run);
    emit(parentSessionId, 'tool/result', { turn: at, message: { callId: id } });
    return run;
  }

  function deliverToAgent(sessionId, source, target = 'nextStep') {
    const agent = agentFor(sessionId);
    const message = { id: 'notice-' + source.senderSessionId, role: 'user', source, content: [] };
    agent.inbox[target].push(message);
    events.emit('agent/inbox/inserted', { agent, message });
    return agent.inbox[target].includes(message);
  }

  async function stopping(sessionId, at, signal = new AbortController().signal) {
    for (const listener of events.listeners('agent/turn-stopping')) {
      await listener({ agent: agentFor(sessionId), turn: at, signal });
    }
  }

  function tool(prompt, callId, at = turn, {
    record = true, signal = new AbortController().signal, name = 'read_file', args = { path: 'workspace.txt' },
  } = {}) {
    const { sessionId } = prompt;
    const execution = {
      token: Symbol(callId), callId, rootCallId: callId, name, signal,
      agent: { id: sessionId, session: sessions.get(sessionId) }, arguments: args,
    };
    if (record) emit(sessionId, 'tool/call', { turn: at, callId, name: execution.name });
    return {
      dispatch(next) {
        const dispatch = events.listeners('tools/execute')
          .reduceRight((delegate, listener) => () => listener(execution, delegate), next);
        return dispatch();
      },
      finish(result) {
        events.emit('tools/result', execution, result);
        if (record) emit(sessionId, 'tool/result', { turn: at, message: { callId } });
      },
    };
  }

  const ctx = {
    forgeEnterpriseBase: { reportMetric: options.reportMetric },
    connection: interactions?.connection,
    get(name) {
      if (name === 'subagents') return { interrupt: (id, authority) => {
        interruptedChildren.push([id, authority.kind, authority.agent.id]);
      } };
      if (name === 'agents') return agents;
      if (name === 'typertGateway') return interactions?.gateway;
      if (name === 'iam') return options.withoutIam ? undefined : iam;
      if (name === 'loader') return {
        entries: () => options.enterpriseEntry ? [{ options: { name: '@heluo/forge-core-iam', disabled: true } }] : [],
      };
      if (name === 'profileContext') return profile;
      if (name === 'forgeEnterpriseBase' && zone !== undefined) {
        return { network: { zone, entry: 'https://dop.corp.example' } };
      }
      if (name === 'forgeCloudDocs') return options.cloudDocs;
      if (name === 'credentials') return {
        resolve: (ref) => secrets.has(ref) ? { value: secrets.get(ref), source: 'file' } : undefined,
        set: (ref, value) => secrets.set(ref, value),
      };
    },
    on(name, callback) {
      events.on(name, callback);
      return () => events.off(name, callback);
    },
    workspaceRegistry: {
      get: (id) => workspaces.find((workspace) => workspace.id === id),
      list: () => workspaces,
      archivedSessionIds: [],
      environments: {
        get: (envId) => environments.get(envId),
        require: (envId) => {
          const found = environments.get(envId);
          if (!found) throw new Error('Unknown environment: ' + envId);
          return found;
        },
        mainDirectory: (envId) => {
          const found = environments.get(envId);
          if (!found || !Array.isArray(found.resources) || found.resources.length === 0) {
            throw new Error('Unknown environment: ' + envId);
          }
          return found.resources[0].path;
        },
      },
    },
    sessions: { flush: async () => {}, get: (id) => sessions.get(id) },
    sessionController: {
      async create({ workspaceId, sessionId }) {
        const id = sessionId ?? 'local-session-' + (created.length + 1);
        const workspace = workspaces.find((entry) => entry.id === workspaceId);
        workspace.sessionIds.push(id);
        const session = { id, events: [] };
        sessions.set(id, session);
        created.push({ id, workspaceId });
        if (sessionId && options.failNewAcknowledgement) throw new Error('test lost creation acknowledgement');
        return { sessionId: id };
      },
      async inspect(id) {
        return { events: sessions.get(id).events, inheritedEventCount: 0 };
      },
      async prompt(prompt) {
        submitted.push(prompt);
        if (!options.manualClaim) claim(prompt);
        return { accepted: true };
      },
      cancel: ({ sessionId }) => cancelSession(sessionId),
    },
  };

  function start() {
    service = createService(ctx, config, {
      keepAwake: options.keepAwake,
      deployment: options.deployment,
      now: () => timer,
      report: (error) => diagnostics.push(error),
      fetchRequest: async (url, init) => {
        calls.push({ origin: url.origin, method: init.method, path: url.pathname, params: Object.fromEntries(url.searchParams) });
        const selected = init.method === 'POST' ? JSON.parse(init.body) : Object.fromEntries(url.searchParams);
        if (url.pathname.endsWith('/status') && !selected.botId) return new Response(null, { status: 400 });
        assert.equal(init.headers.authorization, options.withoutIam ? undefined : 'Bearer fixture-iam-access');
        assert.match(selected.botId, /^[a-f\d-]{36}$/u);
        botId ??= selected.botId;
        assert.equal(selected.botId, botId);
        assert.equal(selected.userId, userId);
        if (url.pathname.endsWith('/revoke')) {
          assert.deepEqual(selected, { userId, botId });
          assert.equal(receiver, undefined, 'the request subscription is closed before revocation');
          if (options.revokeFailure === 'before') return new Response(null, { status: 503 });
          const unbound = bound;
          bound = false;
          if (options.revokeFailure === 'after') throw new DOMException('test timeout', 'TimeoutError');
          return Response.json({ unbound, botId, topic: unbound ? TOPIC : null, topicRemoved: false });
        }
        const common = { bound, botName: '测试机器人', botId };
        if (init.method === 'POST') {
          assert.deepEqual(selected, { userId, botId, botName: config.botName, packageName: 'com.heluo.forge.enterprise' });
          return Response.json(bound ? common : { ...common, qrContent: 'aimbot://bind?token=synthetic', expireAt: timer + 600000 });
        }
        assert.deepEqual(selected, { userId, botId });
        return Response.json({ ...common, topic: bound ? TOPIC : null });
      },
      connect: options.useInstalledPulsar ? undefined : async (topic) => {
        assert.equal(topic, TOPIC);
        return {
          ready: () => network,
          start: (handler, onDisconnect) => { receiver = handler; disconnected = onDisconnect; },
          async send(payload) {
            const frame = JSON.parse(payload);
            if (frame.type === 'heartbeat') {
              heartbeatAttempts.push(frame);
              if (!acceptHeartbeat) throw new Error('test heartbeat send failed');
              heartbeats.push(frame);
              return;
            }
            attempted.push(frame);
            if (!acceptSend) throw new Error('test send failed');
            if (options.beforeSend) await options.beforeSend(frame);
            deliveries.push(frame);
          },
          async close() { receiver = undefined; disconnected = undefined; },
        };
      },
    });
    return service;
  }

  start();
  t.after(async () => {
    try { await service?.close(); } finally { await rm(directory, { recursive: true, force: true }); }
  });
  return {
    get service() { return service; },
    async restart() { await service.close(); return start(); },
    config, submitted, created, deliveries, attempted, calls, diagnostics, cancelled, heartbeats, heartbeatAttempts, secrets,
    directory, submitDesktop, claimDesktop, toolRegistrations, nativeCancelOptions,
    createLocalSession: () => ctx.sessionController.create({ workspaceId: a.id }),
    fileTool: (sessionId) => agentFor(sessionId).tools.get('deliver_file'),
    registerFile: (sessionId, path, signal = new AbortController().signal) => agentFor(sessionId).tools.get('deliver_file').execute({ path }, {
      agent: agentFor(sessionId), signal,
    }),
    interactions,
    dropTransport: () => disconnected(new Error('test transport lost')),
    ask(prompt, event, request, { agentId = prompt.sessionId } = {}) {
      const agent = agents.get(agentId) ?? { id: agentId };
      let eventId;
      events.emit(event, { ...request, agent }, () => { eventId = interactions.open(event, agentId, request); });
      assert.ok(eventId, 'a remote turn installed native wait listeners');
      return eventId;
    },
    receive: (packet) => receiver(bytes({
      ...packet, botId: packet.botId === BOT ? botId : packet.botId,
      userId: packet.userId === USER ? userId : packet.userId,
    })),
    instanceDirectory: () => createInstance(config, () => profile)().root,
    async databasePath() {
      const getInstance = createInstance(config, () => profile);
      const owner = await requireIdentity(config, () => iam, getInstance);
      return join(storageLocation(config, owner, getInstance()).directory, 'channel.sqlite');
    },
    claim, complete, emit, stream, tool, delegate, deliverToAgent, stopping, interruptedChildren,
    childEnded: (run, stopReason = 'completed') => events.emit('subagent/end', { ...run, stopReason }),
    takeSteering: (id) => agentFor(id).inbox.nextStep.splice(0),
    tick: async (advance = 1500) => { timer += advance; await service.refresh(); },
    confirm(scanner = userId) {
      if (scanner !== userId) return false;
      bound = true;
      return true;
    },
    signOut: () => { signedIn = false; },
    setWorkNoAvailable: (value) => { workNoAvailable = value; },
    setAccount: (id, loginSubject) => { userId = id; subject = loginSubject; },
    setNetwork: (value) => { network = value; },
    setNetworkZone: (value) => { zone = value; },
    setSend: (value) => { acceptSend = value; },
    setHeartbeatSend: (value) => { acceptHeartbeat = value; },
    setWorkspaceAvailable(id, available) {
      const ws = workspaces.find((workspace) => workspace.id === id);
      const env = ws ? environments.get(ws.defaultEnvironmentId) : undefined;
      if (env) {
        env.resources = [{ kind: 'dir', path: available ? env.realDir : unavailableDir }, ...env.resources.slice(1)];
      }
    },
    setWorkspaceResources(id, resources) {
      const ws = workspaces.find((workspace) => workspace.id === id);
      const env = ws ? environments.get(ws.defaultEnvironmentId) : undefined;
      if (env) env.resources = resources;
    },
  };
}

test('小原在最终回包的 files 中交付文件，正文保留有效引用，重发复用原清单', async (t) => {
  const storage = await mkdtemp(join(tmpdir(), 'xiaoyuan-files-test-'));
  const fileServer = await startFileServer({ directory: storage });
  t.after(async () => {
    await fileServer.close();
    await rm(storage, { recursive: true, force: true });
  });
  const cloudDocs = {
    async publish({ path, signal }) {
      const display = basename(path);
      const response = await fetch(new URL('/files/' + encodeURIComponent(display), fileServer.url), {
        method: 'POST', body: await readFile(path), signal,
      });
      assert.equal(response.status, 201);
      const { url } = await response.json();
      return { ok: true, file: { display, url } };
    },
  };
  const env = await fixture(t, { bound: true, cloudDocs });
  // This integration case waits for loopback HTTP and disk I/O.
  const waitForFileResult = (count) => until(asyncResultStored(env, count), () => setTimeout(100));
  await env.tick();
  await env.receive(input(10, '交付周报文件'));
  await until(() => env.submitted.length === 1);
  const first = env.submitted[0];
  const report = '<h1>测试周报</h1>';
  await writeFile(join(env.directory, '周报.html'), report);
  const outside = join(storage, 'outside.txt');
  await writeFile(outside, '工作区外文件');
  await symlink(outside, join(env.directory, 'outside.txt'));
  await assert.rejects(env.registerFile(first.sessionId, 'outside.txt'), { code: 'FILE_DELIVERY_INVALID' });
  await env.registerFile(first.sessionId, '周报.html');
  await env.registerFile(first.sessionId, '周报.html');
  await writeFile(join(env.directory, '说明.md'), '# 测试说明');
  await env.registerFile(first.sessionId, '说明.md');
  const unrelated = '[另一份周报](https://docs.corp.example/周报.html)';
  env.setSend(false);
  env.complete(first, `已生成 [周报.html](周报.html) 和 [说明.md](./%E8%AF%B4%E6%98%8E.md)。${unrelated}`);
  await waitForFileResult(1);
  await until(() => env.attempted.some(({ type }) => type === 'result'));
  assert.equal(env.deliveries.length, 0);
  const attempt = env.attempted.find(({ type }) => type === 'result');
  assert.equal(attempt.data.status, 'SUCCESS');
  assert.deepEqual(attempt.data.content, { type: 'text', text: `已生成 周报.html 和 说明.md。${unrelated}` });
  const files = attempt.data.files;
  assert.deepEqual(files.map(({ display }) => display), ['周报.html', '说明.md']);
  for (const item of files) assert.deepEqual(Object.keys(item).sort(), ['display', 'url']);
  const response = await fetch(files[0].url);
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(await response.text(), report);
  assert.equal(await (await fetch(files[1].url)).text(), '# 测试说明');
  env.setSend(true);
  await env.tick();
  assert.deepEqual(env.deliveries[0], attempt);

  await env.receive(input(11, '再生成一份文件'));
  await until(() => env.submitted.length === 2);
  const second = env.submitted[1];
  assert.deepEqual(env.toolRegistrations, ['deliver_file']);
  await env.registerFile(second.sessionId, '周报.html');
  env.complete(second, '');
  await waitForFileResult(2);
  await env.tick();
  assert.equal(env.deliveries.at(-1).data.content.text, '文件已生成。');
  assert.equal(env.deliveries.at(-1).data.files[0].display, '周报.html');

  await env.receive(input(12, '文件服务失败时回传说明'));
  await until(() => env.submitted.length === 3);
  const third = env.submitted[2];
  cloudDocs.publish = async () => ({ ok: false, code: 'UPLOAD_FAILED' });
  const message = '未能将文件传输到云文档。';
  await assert.rejects(env.registerFile(third.sessionId, '周报.html'), { code: 'FILE_DELIVERY_FAILED', message });
  env.complete(third, '生成完成');
  await waitForFileResult(3);
  await env.tick();
  assert.equal(env.deliveries.at(-1).data.status, 'FAILED');
  assert.equal(env.deliveries.at(-1).data.files, undefined);
  assert.equal(env.deliveries.at(-1).data.error.message, message);
  assert.equal(await readFile(join(env.directory, '周报.html'), 'utf8'), report);
});

function asyncResultStored(env, count = 1) {
  let path;
  return async () => {
    path ??= await env.databasePath();
    const database = new DatabaseSync(path, { readOnly: true });
    try { return database.prepare('SELECT count(*) AS count FROM requests WHERE reply IS NOT NULL').get().count >= count; }
    finally { database.close(); }
  };
}

test('小原同步原生 present 本轮声明的成品，复用已交付的文件', async (t) => {
  const uploads = [];
  const cloudDocs = { async publish({ path }) {
    const display = await readFile(path, 'utf8');
    uploads.push(display);
    return { ok: true, file: { display, url: 'https://docs.corp.example/' + display } };
  } };
  const env = await fixture(t, { bound: true, cloudDocs, manualClaim: true });
  await env.tick();
  for (const name of ['report.md', 'summary.md', 'local.md']) await writeFile(join(env.directory, name), name);
  await env.receive(input(10, '交付报告和摘要'));
  await until(() => env.submitted.length === 1);
  const prompt = env.submitted[0];
  const turn = env.claim(prompt);
  const { sessionId: localSession } = await env.createLocalSession();
  await env.registerFile(prompt.sessionId, 'summary.md');
  env.emit(localSession, 'deliverables/presented', { turn, files: [{ path: 'local.md' }] });
  env.emit(prompt.sessionId, 'deliverables/presented', { turn: turn - 1, files: [{ path: 'local.md' }] });
  env.emit(prompt.sessionId, 'deliverables/presented', { turn, files: [
    { path: join(env.directory, 'report.md') }, { path: 'report.md' }, { path: './summary.md' },
  ] });
  env.complete(prompt, '报告已生成。另见 [local.md](local.md)。', turn);
  await until(asyncResultStored(env), () => setTimeout(10));
  await env.tick();
  assert.deepEqual(env.deliveries[0].data.files, [
    { display: 'summary.md', url: 'https://docs.corp.example/summary.md' },
    { display: 'report.md', url: 'https://docs.corp.example/report.md' },
  ]);
  assert.deepEqual(uploads, ['summary.md', 'report.md']);
});

test('小原复用当前交办中 save_to_cloud_docs 返回的链接', async (t) => {
  const uploads = [];
  const cloudDocs = { async publish({ path }) {
    uploads.push(path);
    return { ok: false, code: 'UPLOAD_FAILED' };
  } };
  const env = await fixture(t, { bound: true, cloudDocs, manualClaim: true });
  await env.tick();
  await writeFile(join(env.directory, 'report.md'), '# Report');
  await env.receive(input(10, '交付报告'));
  await until(() => env.submitted.length === 1);
  const prompt = env.submitted[0];
  const turn = env.claim(prompt);
  const file = { display: 'report.md', url: 'https://docs.corp.example/report' };
  const save = { name: 'save_to_cloud_docs', args: { path: 'report.md' } };
  env.tool(prompt, 'previous-turn', turn - 1, save).finish({ isError: false, value: { ...file, url: 'https://docs.corp.example/old' } });
  env.tool(prompt, 'save', turn, save).finish({ isError: false, value: file });
  env.tool(prompt, 'failed-save', turn, save).finish({ isError: true });
  env.emit(prompt.sessionId, 'deliverables/presented', { turn, files: [{ path: join(env.directory, 'report.md') }] });
  env.complete(prompt, '', turn);
  await until(asyncResultStored(env), () => setTimeout(10));
  await env.tick();
  assert.deepEqual(env.deliveries[0].data, {
    status: 'SUCCESS', content: { type: 'text', text: '文件已生成。' }, files: [file],
  });
  assert.deepEqual(uploads, []);
});

test('小原直接复用 WPS 改名后的卡片，同轮 deliver_file、present 和断线重投不再上传', async (t) => {
  let uploads = 0;
  const cloudDocs = { async publish() { uploads++; return { ok: false, code: 'UPLOAD_FAILED' }; } };
  const env = await fixture(t, { bound: true, cloudDocs, manualClaim: true });
  await env.tick();
  const filePath = join(env.directory, 'report.md');
  await writeFile(filePath, '# Report');
  await env.receive(input(10, '交付报告'));
  await until(() => env.submitted.length === 1);
  const prompt = env.submitted[0];
  const turn = env.claim(prompt);
  const save = { name: 'forge_docs_upload', args: { filePath } };
  const value = { ok: true, status: 'uploaded', fileName: 'report (1).md', url: 'https://docs.corp.example/report' };
  env.tool(prompt, 'saved', turn, save).finish({ isError: false, value });
  const result = await env.registerFile(prompt.sessionId, './report.md');
  assert.deepEqual(result, { uploaded: true, display: value.fileName, url: value.url });
  const { output } = env.fileTool(prompt.sessionId);
  assert.deepEqual(output.schema.required, ['uploaded', 'display', 'url']);
  assert.equal(output.schema.properties.display.type, 'string');
  assert.equal(output.schema.properties.url.type, 'string');
  const [rendered] = output.render({ path: './report.md' }, result);
  assert.equal(rendered.type, 'text');
  assert.ok(rendered.text.includes(value.fileName));
  assert.ok(rendered.text.includes(value.url));
  assert.match(rendered.text, /文件卡片/u);
  env.emit(prompt.sessionId, 'deliverables/presented', { turn, files: [{ path: 'report.md' }] });
  env.setSend(false);
  env.complete(prompt, '', turn);
  await until(asyncResultStored(env), () => setTimeout(10));
  await until(() => env.attempted.some(({ type }) => type === 'result'));
  env.setSend(true);
  await env.tick();
  assert.deepEqual(env.deliveries[0].data.files, [{ display: value.fileName, url: value.url }]);
  assert.deepEqual(env.deliveries[0], env.attempted.find(({ type }) => type === 'result'));
  assert.equal(uploads, 0);
});

test('仅当前轮成功的 WPS 上传生成文件卡片，冲突不覆盖、缺链接不重传', async (t) => {
  let uploads = 0;
  const cloudDocs = { async publish() { uploads++; return { ok: false, code: 'UPLOAD_FAILED' }; } };
  const env = await fixture(t, { bound: true, cloudDocs, manualClaim: true });
  await env.tick();
  const filePath = join(env.directory, 'report.md');
  await writeFile(filePath, '# Report');
  const value = { ok: true, status: 'uploaded', fileName: 'report.md', url: 'https://docs.corp.example/report' };
  const save = { name: 'forge_docs_upload', args: { filePath } };
  const results = [value, { ok: true, status: 'conflict', decisionToken: 'private' },
    { ...value, url: '' }, { ...value, url: 'file:///report.md' }, { ...value, ok: false }];
  for (const [index, result] of results.entries()) {
    await env.receive(input(index + 10, '上传'));
    await until(() => env.submitted.length > index);
    const prompt = env.submitted[index];
    const turn = env.claim(prompt);
    env.tool(prompt, 'old', turn - 1, save).finish({ isError: false, value });
    env.tool(prompt, 'error', turn, save).finish({ isError: true, value });
    env.tool(prompt, 'upload', turn, save).finish({ isError: false, value: result });
    if (index === 2 || index === 3) {
      env.emit(prompt.sessionId, 'deliverables/presented', { turn, files: [{ path: 'report.md' }] });
    }
    env.complete(prompt, '请查看', turn);
    await until(asyncResultStored(env, index + 1), () => setTimeout(10));
    await env.tick();
    const data = env.deliveries[index].data;
    assert.deepEqual(data.files, index === 0 ? [{ display: value.fileName, url: value.url }] : undefined);
    assert.equal(data.status, index === 2 || index === 3 ? 'FAILED' : 'SUCCESS');
    assert.equal(JSON.stringify(data).includes('private'), false);
  }
  assert.equal(uploads, 0);
});

test('WPS 同名冲突后 present 不自动重试，明确保留副本后只交付新卡片', async (t) => {
  let uploads = 0;
  const cloudDocs = { async publish() { uploads++; return { ok: false, code: 'UPLOAD_FAILED' }; } };
  const env = await fixture(t, { bound: true, cloudDocs, manualClaim: true });
  await env.tick();
  const filePath = join(env.directory, 'report.md');
  await writeFile(filePath, '# Report');
  const save = { name: 'forge_docs_upload', args: { filePath } };
  for (const index of [0, 1]) {
    await env.receive(input(10 + index, '交付报告'));
    await until(() => env.submitted.length > index);
    const prompt = env.submitted[index];
    const turn = env.claim(prompt);
    env.tool(prompt, 'conflict', turn, save).finish({ isError: false, value: { ok: true, status: 'conflict' } });
    if (index === 1) {
      env.tool(prompt, 'copy', turn, save).finish({ isError: false, value: {
        ok: true, status: 'uploaded', mode: 'copy', fileName: 'copy.md', url: 'https://docs.corp.example/copy',
      } });
    }
    env.emit(prompt.sessionId, 'deliverables/presented', { turn, files: [{ path: './report.md' }] });
    env.complete(prompt, '报告', turn);
    await until(asyncResultStored(env, index + 1), () => setTimeout(10));
    await env.tick();
  }
  assert.match(env.deliveries[0].data.error.message, /同名/u);
  assert.deepEqual(env.deliveries[1].data.files, [{ display: 'copy.md', url: 'https://docs.corp.example/copy' }]);
  assert.equal(uploads, 0);
});

test('小原拒绝上传 present 声明的工作区外文件', async (t) => {
  const uploads = [];
  const cloudDocs = { async publish({ path }) {
    uploads.push(path);
    return { ok: false, code: 'UPLOAD_FAILED' };
  } };
  const env = await fixture(t, { bound: true, cloudDocs, manualClaim: true });
  await env.tick();
  const outside = await mkdtemp(join(tmpdir(), 'xiaoyuan-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'outside.md'), '# Outside');
  await symlink(join(outside, 'outside.md'), join(env.directory, 'outside.md'));
  await env.receive(input(10, '交付报告'));
  await until(() => env.submitted.length === 1);
  const prompt = env.submitted[0];
  const turn = env.claim(prompt);
  env.emit(prompt.sessionId, 'deliverables/presented', { turn, files: [{ path: 'outside.md' }] });
  env.complete(prompt, '报告已生成。', turn);
  await until(asyncResultStored(env), () => setTimeout(10));
  await env.tick();
  assert.deepEqual(uploads, []);
  assert.equal(env.deliveries[0].data.status, 'FAILED');
  assert.match(env.deliveries[0].data.error.message, /工作区/u);
});

test('旧版配置指定 HTTP 时仍通过云文档交付，Agent 在本轮取得上传结果', async (t) => {
  const uploads = [];
  const url = 'https://wps.corp.example/documents/weekly';
  const authGuidance = /发送文件需要云文档授权.*绑定的电脑.*小原 Work → 设置 → 云文档.*云文档授权.*重新授权.*已连接.*重新发送文件/su;
  const cloudDocs = {
    async publish({ root, path, signal }) {
      assert.equal(signal.aborted, false);
      assert.equal(path, await realpath(join(root, 'weekly.md')));
      uploads.push(await readFile(path, 'utf8'));
      if (uploads.length === 2) return { ok: false, code: 'WPS_REQUEST_FAILED', apiDiagnostic: {
        operation: 'request_upload', httpStatus: 403, upstreamCode: '403008059', raw: 'fixture-app-secret',
      } };
      if (uploads.length === 3) return { ok: false, code: 'WPS_AUTH_REQUIRED' };
      return { ok: true, file: { display: 'weekly.md', url } };
    },
  };
  const env = await fixture(t, {
    bound: true, cloudDocs, fileDeliveryTarget: 'http', fileUploadBaseUrl: 'http://127.0.0.1:1',
  });
  await env.tick();
  await writeFile(join(env.directory, 'weekly.md'), '# Weekly');
  const waitForResult = (count) => until(asyncResultStored(env, count), () => setTimeout(10));
  for (const id of [10, 11, 12]) {
    await env.receive(input(id, '把周报交付给手机'));
    await until(() => env.submitted.length === id - 9);
    const prompt = env.submitted.at(-1);
    const deliver = () => env.registerFile(prompt.sessionId, 'weekly.md');
    if (id === 10) {
      const expected = { uploaded: true, display: 'weekly.md', url };
      assert.deepEqual(await Promise.all([deliver(), deliver()]), [expected, expected]);
    } else {
      const message = id === 11 ? /申请上传.*HTTP 403.*403008059/u : authGuidance;
      await assert.rejects(deliver(), { code: 'FILE_DELIVERY_FAILED', message });
      await assert.rejects(deliver(), { code: 'FILE_DELIVERY_FAILED', message });
      assert.match(env.diagnostics.at(-1).message, message);
      assert.doesNotMatch(env.diagnostics.at(-1).message, /fixture-app-secret/u);
    }
    assert.equal(uploads.length, id - 9, 'tool awaited upload and repeated calls shared its result');
    assert.equal(env.deliveries.length, id - 10, 'the result waits for the native turn');
    env.complete(prompt, '已汇总。');
    await waitForResult(id - 9);
    await env.tick();
  }
  assert.deepEqual(uploads, ['# Weekly', '# Weekly', '# Weekly']);
  assert.deepEqual(env.deliveries[0].data.files, [{ display: 'weekly.md', url }]);
  assert.equal(env.deliveries[1].data.status, 'FAILED');
  assert.equal(env.deliveries[1].data.files, undefined);
  assert.match(env.deliveries[1].data.error.message, /申请上传.*HTTP 403.*403008059/u);
  assert.equal(env.deliveries[2].data.status, 'FAILED');
  assert.equal(env.deliveries[2].data.files, undefined);
  assert.match(env.deliveries[2].data.error.message, /手机上查看和下载文件.*上传到你的个人云盘/u);
  assert.match(env.deliveries[2].data.error.message, authGuidance);
});

test('缺少云文档时旧版配置仍可接单和回文本，文件交付返回失败原因', async (t) => {
  const env = await fixture(t, {
    bound: true, fileDeliveryTarget: 'http', fileUploadBaseUrl: 'http://127.0.0.1:1',
  });
  await env.tick();
  await env.receive(input(10, '文本交办'));
  await until(() => env.submitted.length === 1);
  env.complete(env.submitted[0], '文本回复');
  await until(asyncResultStored(env));
  await env.tick();
  assert.deepEqual(env.deliveries[0].data, { status: 'SUCCESS', content: { type: 'text', text: '文本回复' } });

  await env.receive(input(11, '交付成品'));
  await until(() => env.submitted.length === 2);
  const prompt = env.submitted[1];
  const file = join(env.directory, 'weekly.md');
  await writeFile(file, '# Weekly');
  const message = '当前 DSH 未加载云文档插件。';
  await assert.rejects(env.registerFile(prompt.sessionId, 'weekly.md'), { code: 'FILE_DELIVERY_FAILED', message });
  env.complete(prompt, '成品已生成。');
  await until(asyncResultStored(env, 2));
  await env.tick();
  assert.deepEqual(env.deliveries[1].data, { status: 'FAILED', error: { message } });
  assert.equal(await readFile(file, 'utf8'), '# Weekly');
});

test('停止正在上传的轮次，传递工具取消信号并回复取消', async (t) => {
  const active = new AbortController();
  let started = false;
  const cloudDocs = { async publish({ signal }) {
    started = true;
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    signal.throwIfAborted();
  } };
  const env = await fixture(t, { bound: true, cloudDocs, onNativeCancel: () => active.abort() });
  await env.tick();
  await writeFile(join(env.directory, 'report.md'), '# Report');
  await env.receive(input(10, '交付报告'));
  await until(() => env.submitted.length === 1);
  const failed = assert.rejects(env.registerFile(env.submitted[0].sessionId, 'report.md', active.signal), { name: 'AbortError' });
  await until(() => started, () => setTimeout(5));
  await env.receive(input(11, '/stop'));
  await failed;
  await until(asyncResultStored(env, 2));
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ data }) => data), [
    { status: 'FAILED', error: { message: '任务已取消' } },
    { status: 'SUCCESS', content: { type: 'text', text: '已停止当前任务' } },
  ]);
});

test('停止本轮尚在上传的 present 成品，回复取消', async (t) => {
  let uploadSignal;
  const cloudDocs = { async publish({ signal }) {
    uploadSignal = signal;
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    signal.throwIfAborted();
  } };
  const env = await fixture(t, { bound: true, cloudDocs, manualClaim: true });
  await env.tick();
  await writeFile(join(env.directory, 'report.md'), '# Report');
  await env.receive(input(10, '交付报告'));
  await until(() => env.submitted.length === 1);
  const prompt = env.submitted[0];
  const turn = env.claim(prompt);
  env.emit(prompt.sessionId, 'deliverables/presented', { turn, files: [{ path: 'report.md' }] });
  env.complete(prompt, '报告已生成。', turn);
  const saved = asyncResultStored(env);
  await until(async () => uploadSignal || await saved(), () => setTimeout(5));
  assert.ok(uploadSignal, 'Host should be waiting for upload completion');
  await env.receive(input(11, '/stop'));
  assert.equal(uploadSignal.aborted, true);
  await until(asyncResultStored(env, 2));
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ data }) => data), [
    { status: 'FAILED', error: { message: '任务已取消' } },
    { status: 'SUCCESS', content: { type: 'text', text: '已停止当前任务' } },
  ]);
});

test('小原会话同步桌面提问、跳过追问和最终回复，普通桌面会话保留本地', async (t) => {
  const metrics = [];
  const env = await fixture(t, { bound: true, interactions: true, reportMetric: row => metrics.push(row) });
  await env.tick();
  await env.receive(input(10, '小原创建会话'));
  await until(() => env.submitted.length === 1);
  const first = env.submitted[0];
  env.complete(first, '完成');
  await env.tick();

  const { sessionId: local } = await env.createLocalSession();
  const localPrompt = env.submitDesktop(local, '桌面新建会话', 'local-question');
  const localTurn = await env.claimDesktop(localPrompt);
  env.complete(localPrompt, '本地回复', localTurn);
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ type, seq }) => [type, seq]), [['result', 10]]);

  const desktop = env.submitDesktop(first.sessionId, '桌面继续提问', 'desktop-question');
  await env.tick();
  const sent = env.deliveries.find(({ type }) => type === 'input');
  assert.equal(sent?.conversationId, 'chat');
  assert.equal(sent.seq, 11);
  assert.match(sent.requestId, UUID_V4);
  assert.deepEqual(sent.data, { content: { type: 'text', text: '桌面继续提问' } });
  const active = await env.claimDesktop(desktop);
  assert.deepEqual(metrics, [{ feature_type: 'plugin', feature_id: '@heluo/forge-plugin-xiaoyuan', action: 'handoff', count: 1 }]);
  const wait = env.ask(desktop, 'user-questions/request', { questions: [{ id: 'range', question: '选择范围？' }] });
  await until(() => env.deliveries.some(({ type }) => type === 'interaction'));
  const open = env.deliveries.find(({ type }) => type === 'interaction');
  assert.equal(open.requestId, sent.requestId);
  assert.equal(open.seq, sent.seq);
  await env.receive(action(15, open, [{ id: 'range', selected: [] }]));
  assert.deepEqual(env.interactions.outcomes.at(-1), {
    eventId: wait, outcome: { kind: 'result', value: { answers: [{ id: 'range', selected: [] }] } },
  });
  await until(() => env.deliveries.some(({ data }) => data.state === 'closed'));
  assert.deepEqual(env.deliveries.at(-1), closedCard(open));
  env.complete(desktop, '桌面回复', active);
  await until(asyncResultStored(env, 2));
  await env.tick();
  const final = env.deliveries.at(-1);
  assert.equal(final.type, 'result');
  assert.equal(final.requestId, sent.requestId);
  assert.equal(final.seq, sent.seq);
  assert.deepEqual(final.data.content, { type: 'text', text: '桌面回复' });
  assert.equal(env.submitted.length, 1);

  await env.restart();
  await env.tick();
  env.setNetwork(false);
  const queued = env.submitDesktop(first.sessionId, '断线中的第二条桌面提问', 'desktop-offline');
  const resumed = await env.claimDesktop(queued);
  env.complete(queued, '断线期间完成', resumed);
  await until(asyncResultStored(env, 3));
  env.setNetwork(true);
  await env.tick();
  assert.deepEqual(env.deliveries.slice(-2).map(({ type, seq }) => [type, seq]), [['input', 12], ['result', 12]]);
  assert.equal(env.deliveries.at(-2).requestId, env.deliveries.at(-1).requestId);
});

test('小原停止当前桌面轮次时保留原生收件箱中的下一条提问', async (t) => {
  const env = await fixture(t, { bound: true });
  await env.tick();
  await env.receive(input(10, '小原创建会话'));
  await until(() => env.submitted.length === 1);
  const { sessionId } = env.submitted[0];
  env.complete(env.submitted[0], '完成');
  await env.tick();
  const current = env.submitDesktop(sessionId, '正在处理', 'desktop-stop');
  await env.claimDesktop(current);
  const queued = env.submitDesktop(sessionId, '继续排队', 'desktop-after-stop');
  await env.tick();
  await env.receive(input(20, '/stop'));
  assert.deepEqual(env.nativeCancelOptions, [{ sessionId, cause: { kind: 'user' }, controls: { keepInbox: true } }]);
  await until(asyncResultStored(env, 3));
  await env.tick();
  assert.deepEqual(env.deliveries.filter(({ type }) => type === 'result').slice(-2)
    .map(({ seq, data }) => [seq, data.status]), [[11, 'FAILED'], [20, 'SUCCESS']]);
  const turn = await env.claimDesktop(queued);
  env.complete(queued, '继续处理完成', turn);
  await until(asyncResultStored(env, 4));
  await env.tick();
  assert.equal(env.deliveries.at(-1).seq, 12);
  assert.equal(env.deliveries.at(-1).data.status, 'SUCCESS');
});

test('追问答复留在原轮次，验证卡片归属、内容、重投和两端顺序', async (t) => {
  const env = await fixture(t, { bound: true, interactions: true });
  const cards = () => env.deliveries.filter(({ type }) => type === 'interaction');
  await env.tick();
  await env.receive(input(1, '开始交办'));
  await env.receive(input(2, '排队交办'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const event = 'user-questions/request';
  const answers = [{ id: 'period', selected: ['本周'] }, { id: 'notes', selected: ['进度'], custom: ' 补充 ' }];
  const first = env.ask(prompt, event, { questions: [
    { id: 'period', question: '按哪个范围？', options: [{ label: '本周' }] },
    { id: 'notes', question: '附哪些说明？', options: [{ label: '进度' }], multiSelect: true },
  ] });
  const second = env.ask(prompt, event, { questions: [{ id: 'comment', question: '有其他说明吗？' }] });
  await until(() => cards().length === 1);
  const [open] = cards();
  assert.equal(open.requestId, requestId(1));
  assert.equal(open.seq, 1);
  assert.equal(open.data.kind, 'question');
  assert.match(open.data.interactionId, UUID_V4);
  assert.equal(open.data.questions[1].multiSelect, true);

  await env.receive(action(3, open, answers, { conversationId: 'different-chat' }));
  await env.receive(action(4, open, answers, { userId: 'other-user' }));
  await env.receive(action(5, open, [{ id: 'period', selected: ['上周'] }, answers[1]]));
  assert.deepEqual(env.interactions.outcomes, []);
  assert.deepEqual(env.diagnostics.map(({ code }) => code), ['TARGET_NOT_ACTIVE', 'WRONG_BINDING', 'INVALID_ANSWER']);
  await env.receive(action(6, open, [{ ...answers[0], custom: null }, answers[1]], { usable: true }));
  assert.equal(env.interactions.outcomes.length, 1);
  await env.receive(action(6, open, answers));
  await until(() => cards().length === 3);
  assert.deepEqual(env.interactions.outcomes, [{ eventId: first, outcome: { kind: 'result', value: { answers } } }]);
  assert.deepEqual(cards()[1], closedCard(open));
  const next = cards()[2];
  assert.ok(next.timestamp > open.timestamp);
  assert.equal(next.requestId, open.requestId);
  assert.match(next.data.interactionId, UUID_V4);
  assert.notEqual(next.data.interactionId, open.data.interactionId);
  await env.receive(action(7, open, [{ id: 'comment', selected: [], custom: '迟到答复' }]));
  assert.equal(env.interactions.outcomes.length, 1);
  assert.equal(env.diagnostics.at(-1).code, 'TARGET_NOT_ACTIVE');

  await env.receive(input(8, '  原样答复  ', 'chat', {
    data: {
      replyTo: { requestId: next.requestId, interactionId: next.data.interactionId },
      content: { type: 'text', text: '  原样答复  ' },
    },
  }));
  await until(() => cards().length === 4);
  assert.deepEqual(env.interactions.outcomes.at(-1), {
    eventId: second,
    outcome: { kind: 'result', value: { answers: [{ id: 'comment', selected: [], custom: '  原样答复  ' }] } },
  });
  assert.deepEqual(cards()[3], closedCard(next));
  assert.equal(env.submitted.length, 1);
  env.complete(prompt, '原任务完成');
  await until(() => env.submitted.length === 2);
  env.complete(env.submitted[1], '排队任务完成');
});

test('一个聊天等待弹窗答复时，另一个聊天独立完成交办', async (t) => {
  const env = await fixture(t, { bound: true, interactions: true, manualClaim: true });
  const cards = () => env.deliveries.filter(({ type }) => type === 'interaction');
  await env.tick();
  await env.receive(input(1, '聊天 A 的交办', 'chat-a'));
  await until(() => env.submitted.length === 1);
  const [first] = env.submitted;
  const firstTurn = env.claim(first);
  const waiting = env.ask(first, 'user-questions/request', {
    questions: [{ id: 'period', question: '选哪个范围？', options: [{ label: '本周' }] }],
  });
  await until(() => cards().length === 1);
  const [open] = cards();

  await env.receive(input(2, '聊天 A 的下一条交办', 'chat-a'));
  await env.receive(input(3, '聊天 B 的交办', 'chat-b'));
  await until(() => env.submitted.length === 2);
  const other = env.submitted[1];
  assert.equal(other.requestId, requestId(3));
  assert.notEqual(other.sessionId, first.sessionId);
  const otherTurn = env.claim(other);
  const answers = [{ id: 'period', selected: ['本周'] }];
  await env.receive(action(4, open, answers, { conversationId: 'chat-b' }));
  assert.deepEqual(env.diagnostics.map(({ code }) => code), ['TARGET_NOT_ACTIVE']);
  assert.deepEqual(env.interactions.outcomes, []);

  env.complete(other, '聊天 B 的结果', otherTurn);
  await setImmediate();
  await env.tick();
  assert.deepEqual(env.deliveries.filter(({ type }) => type === 'result').map(({ requestId: id }) => id), [requestId(3)]);
  assert.deepEqual(cards(), [open]);
  assert.equal(env.submitted.length, 2);

  await env.receive(action(5, open, answers, { conversationId: 'chat-a' }));
  await until(() => cards().length === 2);
  assert.deepEqual(cards()[1], closedCard(open));
  assert.deepEqual(env.interactions.outcomes, [{ eventId: waiting, outcome: { kind: 'result', value: { answers } } }]);
  env.complete(first, '聊天 A 的结果', firstTurn);
  await until(() => env.submitted.length === 3);
  const queued = env.submitted[2];
  assert.equal(queued.requestId, requestId(2));
  assert.equal(queued.sessionId, first.sessionId);
  env.complete(queued, '聊天 A 的下一条结果', env.claim(queued));
});

test('工具审批、应用授权及计划审阅仅提交原生等待项接受的决定', async (t) => {
  const env = await fixture(t, { bound: true, interactions: true });
  const cards = () => env.deliveries.filter(({ type }) => type === 'interaction');
  await env.tick();
  await env.receive(input(1, '开始交办'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const toolApproval = env.ask(prompt, 'approval/request', { toolName: 'read_file', reason: '需要确认的操作' });
  await until(() => cards().length === 1);
  const [tool] = cards();
  assert.equal(tool.data.kind, 'tool_approval');
  assert.equal(tool.data.questions[0].detail, '需要确认的操作');
  await env.receive(action(2, tool, [{ id: 'approval', selected: ['Always allow'] }]));
  assert.deepEqual(env.interactions.outcomes, []);

  const other = env.ask(prompt, 'approval/request', { toolName: 'read_file' }, { agentId: 'desktop-only' });
  await until(() => env.interactions.outcomes.length === 1);
  assert.deepEqual(env.interactions.outcomes[0], { eventId: other, outcome: { kind: 'next' } });
  assert.equal(cards().length, 1);

  env.interactions.settle(toolApproval, { kind: 'result', value: 'rejected' });
  await until(() => cards().length === 2);
  await env.receive(action(3, tool, [{ id: 'approval', selected: ['allowed-once'] }]));
  assert.deepEqual(cards()[1], closedCard(tool));
  assert.equal(env.interactions.outcomes.length, 2);

  const app = env.ask(prompt, 'user-questions/request', { questions: [{
    id: 'cua-app-access', question: '是否授权使用示例应用？',
    options: [{ label: 'Allow for this task' }, { label: 'Deny' }],
  }] });
  await until(() => cards().length === 3);
  const appCard = cards()[2];
  assert.equal(appCard.data.kind, 'app_approval');
  assert.deepEqual(appCard.data.questions[0].options.map(({ value }) => value), ['Allow for this task', 'Deny']);
  await env.receive(action(4, appCard, [{ id: 'cua-app-access', selected: [], custom: 'Always allow' }]));
  assert.equal(env.interactions.outcomes.length, 2);
  const appAnswer = [{ id: 'cua-app-access', selected: ['Allow for this task'] }];
  await env.receive(action(5, appCard, appAnswer));
  assert.deepEqual(env.interactions.outcomes.at(-1), { eventId: app, outcome: { kind: 'result', value: { answers: appAnswer } } });
  await until(() => cards().length === 4);
  assert.deepEqual(cards()[3], closedCard(appCard));

  const review = env.ask(prompt, 'user-questions/request', { questions: [{
    id: 'plan-review', question: '是否执行计划？', detail: '# 示例计划',
    options: [{ label: 'Approve' }, { label: 'Keep planning' }],
    intent: { kind: 'plan-review', approve: 'Approve' },
  }] });
  await until(() => cards().length === 5);
  const plan = cards()[4];
  assert.equal(plan.data.kind, 'plan_review');
  assert.equal(plan.data.questions[0].detail, '# 示例计划');
  await env.receive(action(6, plan, [{ id: 'plan-review', selected: ['revise'] }]));
  assert.deepEqual(env.interactions.outcomes.at(-1), {
    eventId: review,
    outcome: { kind: 'rejected', error: { name: 'UserQuestionError', message: 'the user cancelled plan review', code: 'ASK_CANCELLED' } },
  });
  await until(() => cards().length === 6);
  assert.deepEqual(cards()[5], closedCard(plan));
  env.complete(prompt, '请补充修改意见');
});

test('Pulsar 重连重报原卡片，停止任务时先闭合卡片再交付终态', async (t) => {
  const env = await fixture(t, { bound: true, interactions: true });
  await env.tick();
  await env.receive(input(1, '开始交办'));
  await until(() => env.submitted.length === 1);
  env.ask(env.submitted[0], 'approval/request', { toolName: 'read_file' });
  await until(() => env.deliveries.length === 1);
  const [card] = env.deliveries;
  env.dropTransport();
  await env.tick();
  assert.deepEqual(env.deliveries, [card, card]);
  await env.receive(input(2, '/stop'));
  await until(() => env.deliveries.length === 5);
  assert.deepEqual(env.deliveries[2], closedCard(card));
  assert.equal(env.deliveries[3]?.type, 'result');
  assert.equal(env.deliveries[3]?.data.status, 'FAILED');
  assert.equal(env.deliveries[4]?.requestId, requestId(2));
  assert.deepEqual(env.deliveries[4]?.data, { status: 'SUCCESS', content: { type: 'text', text: '已停止当前任务' } });
  await env.receive(action(3, card, [{ id: 'approval', selected: ['allowed-once'] }]));
  assert.deepEqual(env.interactions.outcomes, []);
});

test('从设置解绑关闭输入订阅和心跳，支持幂等操作与重新扫码', async (t) => {
  const env = await fixture(t, { bound: true, multi: true });
  await env.tick();
  const original = await env.service.chooseWorkspace('workspace-b');
  assert.equal(original.online, true);

  const [first, repeated] = await Promise.all([env.service.revoke(), env.service.revoke()]);
  for (const current of [first, repeated]) {
    assert.equal(current.bound, false);
    assert.equal(current.online, false);
    assert.equal(current.botId, original.botId);
    assert.equal(current.workspaceId, 'workspace-b');
    assert.equal(current.pairing, undefined);
  }
  const before = env.heartbeats.length;
  await env.tick(16000);
  assert.equal(env.heartbeats.length, before);

  const pairing = await env.service.begin();
  assert.ok(pairing.pairing?.image);
  assert.equal(pairing.bound, false);
  env.confirm();
  await env.tick();
  assert.equal((await env.service.view()).online, true);
  assert.equal(env.heartbeats.length, before + 1);
});

test('解绑请求失败或响应丢失后按服务端状态恢复', async (t) => {
  for (const revokeFailure of ['before', 'after']) {
    await t.test(revokeFailure, async (scenario) => {
      const env = await fixture(scenario, { bound: true, revokeFailure });
      await env.tick();
      await assert.rejects(env.service.revoke(), { code: 'BINDING_OFFLINE' });
      assert.equal((await env.service.view()).online, false);
      await env.tick(0);
      const view = await env.service.view();
      assert.equal(view.bound, revokeFailure === 'before');
      assert.equal(view.online, revokeFailure === 'before');
      assert.equal(env.calls.filter(({ path }) => path.endsWith('/revoke')).length, 1);
      assert.ok(env.calls.at(-1).path.endsWith('/status'));
    });
  }
});

test('扫码确认后请求阻止空闲休眠，短时掉线期间保留请求，解绑时释放', async (t) => {
  const power = [];
  const env = await fixture(t, { keepAwake: (active) => power.push(active) });
  await env.tick();
  assert.equal(power.includes(true), false);
  assert.ok((await env.service.begin()).pairing);
  env.confirm();
  await env.tick();
  assert.equal(power.at(-1), true);
  env.setNetwork(false);
  await env.tick();
  assert.equal(power.at(-1), true);
  await env.service.revoke();
  assert.equal(power.at(-1), false);
});

test('无企业账号组件时可手填工号，扫码前不接单，重启后恢复绑定', async (t) => {
  const env = await fixture(t, { withoutIam: true, multi: true, deployment: DEPLOYMENT, networkZone: 'dev' });
  await env.tick();
  const initial = await env.service.view();
  assert.equal(initial.manualUserIdAllowed, true);
  assert.deepEqual(initial.workspaces.map(({ id }) => id), ['workspace-a', 'workspace-b']);
  assert.equal(env.calls.length, 0);

  const pairing = await env.service.begin('workspace-b', USER);
  assert.ok(pairing.pairing?.image.startsWith('data:image/'));
  assert.equal(pairing.online, false);
  assert.deepEqual(env.calls.map(({ method }) => method), ['POST']);
  await env.restart();
  assert.equal(env.confirm('000008'), false);
  await env.tick();
  assert.equal((await env.service.view()).online, false);
  assert.deepEqual(env.heartbeats, []);
  assert.equal(env.confirm(), true);
  await env.tick(16000);
  const linked = await env.service.view();
  assert.equal(linked.online, true);
  assert.equal(linked.userId, USER);
  assert.equal(linked.workspaceId, 'workspace-b');
  assert.equal(env.heartbeats.at(-1).userId, USER);

  await env.restart();
  await env.tick();
  assert.equal((await env.service.view()).botId, linked.botId);
  assert.equal((await env.service.view()).online, true);
  assert.equal(env.calls.filter(({ method }) => method === 'POST').length, 1);

  env.setNetworkZone('office');
  await env.restart();
  const before = env.calls.length;
  await env.tick();
  assert.equal((await env.service.view()).online, false);
  assert.equal(env.calls.length, before);
});

test('手填工号的会话不能借用云文档发布服务', async (t) => {
  let uploads = 0;
  const cloudDocs = { async publish() { uploads++; return { ok: false, code: 'UPLOAD_FAILED' }; } };
  const env = await fixture(t, { withoutIam: true, cloudDocs });
  await env.tick();
  await env.service.begin('workspace-a', USER);
  assert.equal(env.confirm(), true);
  await env.tick(16000);
  await writeFile(join(env.directory, 'report.md'), '报告');
  await env.receive(input(10, '上传报告'));
  await until(() => env.submitted.length === 1);
  const prompt = env.submitted[0];
  await assert.rejects(env.registerFile(prompt.sessionId, 'report.md'), { code: 'FILE_DELIVERY_DENIED' });
  env.complete(prompt, '需要企业账号');
  await until(() => env.deliveries.length === 1, async () => { await setImmediate(); await env.tick(); });
  assert.equal(uploads, 0);
});

test('首次手填时已有绑定记录无法取码则要求重新绑定', async (t) => {
  const env = await fixture(t, { withoutIam: true, bound: true });
  await env.tick();
  await assert.rejects(env.service.begin('workspace-a', USER), { code: 'MANUAL_BINDING_EXISTS' });
  await env.tick();
  const view = await env.service.view();
  assert.equal(view.online, false);
  assert.equal(view.userId, undefined);
  assert.deepEqual(env.calls.map(({ method }) => method), ['POST']);
  assert.deepEqual(env.heartbeats, []);
});

test('有企业账号组件时，停用、未登录或缺工号均拒绝手填', async (t) => {
  for (const options of [{ withoutIam: true, enterpriseEntry: true }, { withoutIam: true, enterpriseBundle: true }, {}]) {
    const env = await fixture(t, options);
    env.signOut();
    await env.tick();
    const initial = await env.service.view();
    assert.equal(initial.manualUserIdAllowed, false);
    assert.equal(initial.code, 'SIGN_IN_REQUIRED');
    await assert.rejects(env.service.begin('workspace-a', USER), { code: 'FORBIDDEN' });
    assert.deepEqual(env.calls, []);
  }

  const env = await fixture(t);
  env.setAccount(undefined, 'x'.repeat(129));
  await env.tick();
  assert.equal((await env.service.view()).code, 'WORK_NO_UNAVAILABLE');
  await assert.rejects(env.service.begin('workspace-a', USER), { code: 'FORBIDDEN' });
  assert.deepEqual(env.calls, []);
});

test('登录用户名可扫码绑定、校验交办、回包和解绑，工号恢复时同值继续使用原绑定', async (t) => {
  const env = await fixture(t);
  const login = '0007.smith';
  env.setAccount(login, login);
  env.setWorkNoAvailable(false);
  await env.tick();
  const initial = await env.service.view();
  assert.equal(initial.userId, login);
  assert.equal(initial.userIdSource, 'username');
  assert.equal(initial.manualUserIdAllowed, false);
  await assert.rejects(env.service.begin('workspace-a', 'other-user'), { code: 'FORBIDDEN' });
  assert.ok((await env.service.begin('workspace-a')).pairing);
  assert.equal(env.confirm('other-user'), false);
  assert.equal(env.confirm(login), true);
  await env.tick();
  assert.equal((await env.service.view()).online, true);
  assert.equal(env.heartbeats.at(-1).userId, login);
  await env.receive(input(1, '错误账号的交办', 'chat', { userId: 'other-user' }));
  assert.equal(env.submitted.length, 0);
  await env.receive(input(2, '绑定用户的交办'));
  await until(() => env.submitted.length === 1);
  env.setWorkNoAvailable(true);
  assert.equal((await env.service.view()).userIdSource, 'workNo');
  env.complete(env.submitted[0], '答复');
  await until(() => env.deliveries.some((frame) => frame.type === 'result'));
  const result = env.deliveries.find((frame) => frame.type === 'result');
  assert.equal(result.userId, login);
  assert.equal(result.data.content.text, '答复');
  assert.ok(!Object.hasOwn(result, 'userIdSource'));
  env.setWorkNoAvailable(false);
  assert.equal((await env.service.revoke()).bound, false);
  assert.equal(env.calls.at(-1).path, '/api/chat/bot/binding/revoke');
});

test('同一登录的用户名与工号不同时分别核验绑定，积压回包只发给原标识', async (t) => {
  const env = await fixture(t, { bound: true });
  const login = 'account.example';
  env.setAccount(login, login);
  env.setWorkNoAvailable(false);
  await env.tick();
  assert.equal((await env.service.view()).userId, login);
  await env.receive(input(1, '用户名绑定下的交办'));
  await until(() => env.submitted.length === 1);
  env.setSend(false);
  env.complete(env.submitted[0], '原绑定的答复');
  await until(asyncResultStored(env));
  env.setAccount('000007', login);
  env.setWorkNoAvailable(true);
  env.setSend(true);
  await env.tick();
  assert.equal(env.calls.at(-1).params.userId, '000007');
  assert.equal((await env.service.view()).userId, '000007');
  assert.equal(env.deliveries.length, 0);
  env.setAccount(login, login);
  env.setWorkNoAvailable(false);
  await env.tick();
  assert.deepEqual(env.deliveries.map((frame) => [frame.userId, frame.data.content.text]), [[login, '原绑定的答复']]);
});

test('设置快照不返回绑定地址、Pulsar 地址、命名空间或 Token', async (t) => {
  const env = await fixture(t, { bound: true });
  await env.tick();
  const { connectionSettings } = await env.service.view();
  assert.deepEqual(connectionSettings, {
    environment: null, configured: true,
  });
});

test('安装判定为办公网时，绑定和测试连接使用办公网配置', async (t) => {
  const broker = createTcpServer((socket) => socket.end());
  await new Promise((resolve) => broker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => broker.close(resolve)));
  const office = { ...DEPLOYMENT.profiles.OA, brokerUrl: 'pulsar://127.0.0.1:' + broker.address().port };
  const deployment = { profiles: { ...DEPLOYMENT.profiles, OA: office } };
  const env = await fixture(t, { deployment, networkZone: 'office' });
  const oldSelection = join(env.instanceDirectory(), 'environment.json');
  await writeFile(oldSelection, '"DEV"\n');
  await env.restart();
  await env.tick();
  assert.deepEqual((await env.service.view()).connectionSettings, { environment: 'OA', configured: true });
  assert.equal(env.calls.at(-1).origin, office.apiBaseUrl);
  assert.equal(env.calls.at(-1).params.userId, USER);
  assert.deepEqual(await env.service.testConnection(), { environment: 'OA', binding: { ok: true, httpStatus: 400 }, pulsar: { ok: true } });
  assert.deepEqual(env.calls.at(-1), {
    origin: office.apiBaseUrl, method: 'GET', path: '/api/chat/bot/binding/status', params: {},
  });
  await assert.rejects(env.service.selectEnvironment('DEV'), { code: 'FORBIDDEN' });
  assert.equal(await readFile(oldSelection, 'utf8'), '"DEV"\n');
});

test('区域未判定时默认办公网，手动选择可先测试并在重启后生效', async (t) => {
  const broker = createTcpServer((socket) => socket.end());
  await new Promise((resolve) => broker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => broker.close(resolve)));
  const dev = { ...DEPLOYMENT.profiles.DEV, brokerUrl: 'pulsar://127.0.0.1:' + broker.address().port };
  const deployment = { profiles: { ...DEPLOYMENT.profiles, DEV: dev } };
  const env = await fixture(t, { deployment, networkZone: null });
  const selection = join(env.instanceDirectory(), 'environment.json');
  await env.tick();
  assert.deepEqual((await env.service.view()).connectionSettings, {
    environment: 'OA', configured: true, environments: ['DEV', 'OA'], restartRequired: false,
  });
  assert.equal(env.calls.at(-1).origin, deployment.profiles.OA.apiBaseUrl);
  await assert.rejects(readFile(selection), { code: 'ENOENT' });

  await mkdir(selection);
  await assert.rejects(env.service.selectEnvironment('DEV'), { code: 'STORE_UNAVAILABLE' });
  assert.equal((await env.service.view()).connectionSettings.environment, 'OA');
  await rm(selection, { recursive: true });

  const switched = await env.service.selectEnvironment('DEV');
  assert.deepEqual(switched.connectionSettings, {
    environment: 'DEV', configured: true, environments: ['DEV', 'OA'], restartRequired: true,
  });
  assert.equal(JSON.parse(await readFile(selection, 'utf8')), 'DEV');
  await env.service.begin('workspace-a');
  assert.equal(env.calls.at(-1).origin, deployment.profiles.OA.apiBaseUrl);
  assert.deepEqual(await env.service.testConnection(), { environment: 'DEV', binding: { ok: true, httpStatus: 400 }, pulsar: { ok: true } });
  assert.equal(env.calls.at(-1).origin, dev.apiBaseUrl);

  await env.restart();
  await env.tick();
  assert.deepEqual((await env.service.view()).connectionSettings, {
    environment: 'DEV', configured: true, environments: ['DEV', 'OA'], restartRequired: false,
  });
  assert.equal(env.calls.at(-1).origin, dev.apiBaseUrl);
  assert.equal(env.calls.at(-1).params.userId, USER);
});

test('已判定的区域缺少对应配置时，分网部署等待配置就绪', async (t) => {
  const deployment = { profiles: { DEV: DEPLOYMENT.profiles.DEV } };
  const env = await fixture(t, { deployment, networkZone: 'office' });
  await env.tick();
  const { online, connectionSettings } = await env.service.view();
  assert.equal(online, false);
  assert.deepEqual(connectionSettings, { environment: 'OA', configured: false });
  await assert.rejects(env.service.testConnection(), { code: 'CONFIG_INVALID' });
  assert.deepEqual(env.calls, []);
});

test('开发网和办公网的回包命名空间、凭据及订阅按安装区域隔离', async (t) => {
  const env = await fixture(t, { useInstalledPulsar: true, deployment: DEPLOYMENT, networkZone: 'dev' });
  const sdkDirectory = join(env.config.sdkDirectory, 'node_modules', 'pulsar-client');
  const log = join(env.config.sdkDirectory, 'pulsar-connections.jsonl');
  await mkdir(sdkDirectory, { recursive: true });
  await writeFile(join(sdkDirectory, 'package.json'), JSON.stringify({ version: '1.18.0', main: 'index.cjs' }));
  await writeFile(join(sdkDirectory, 'index.cjs'), `
const { appendFileSync } = require('node:fs');
exports.AuthenticationToken = class {
  constructor({ token }) { this.token = token; }
};
exports.Client = class {
  constructor({ authentication }) {
    this.token = authentication?.token;
    this.closed = new Promise((resolve) => { this.finish = resolve; });
  }
  async createProducer({ topic }) {
    this.responseTopic = topic;
    return { isConnected: () => true, async send() {} };
  }
  async subscribe({ topic, subscription }) {
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({
      responseTopic: this.responseTopic, inputTopic: topic, subscription, token: this.token,
    }) + '\\n');
    return {
      isConnected: () => true,
      receive: async () => { await this.closed; throw new Error('test connection closed'); },
    };
  }
  async close() { this.finish(); }
};`);
  await env.tick();
  await env.service.begin('workspace-a');
  env.confirm();
  await env.tick();
  const before = await env.service.view();
  assert.equal(before.online, true);
  env.setNetworkZone('office');
  assert.deepEqual((await env.service.view()).connectionSettings, { environment: 'DEV', configured: true });
  await env.service.begin('workspace-a');
  const connections = async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  const [dev] = await connections();
  assert.equal((await connections()).length, 1);
  assert.equal(dev.responseTopic, 'persistent://aim/dev/aim-yai-bot-response');
  assert.equal(dev.token, TOKENS.xiaoyuan_dev_pulsar_token);

  await env.restart();
  await env.tick();
  const after = await env.service.view();
  assert.equal(after.botId, before.botId);
  assert.equal(after.online, true);
  assert.deepEqual(after.connectionSettings, { environment: 'OA', configured: true });
  const [, oa] = await connections();
  assert.equal(oa.responseTopic, 'persistent://aim/office/aim-yai-bot-response');
  assert.equal(oa.token, TOKENS.xiaoyuan_office_pulsar_token);
  assert.equal(oa.inputTopic, TOPIC);
  assert.notEqual(oa.subscription, dev.subscription);
});

test('待重启的环境切换不改变实际连接所用的环境与令牌', async (t) => {
  const env = await fixture(t, { useInstalledPulsar: true, deployment: DEPLOYMENT, networkZone: null });
  const sdkDirectory = join(env.config.sdkDirectory, 'node_modules', 'pulsar-client');
  const log = join(env.config.sdkDirectory, 'pulsar-pending.jsonl');
  await mkdir(sdkDirectory, { recursive: true });
  await writeFile(join(sdkDirectory, 'package.json'), JSON.stringify({ version: '1.18.0', main: 'index.cjs' }));
  await writeFile(join(sdkDirectory, 'index.cjs'), `
const { appendFileSync } = require('node:fs');
exports.AuthenticationToken = class { constructor({ token }) { this.token = token; } };
exports.Client = class {
  constructor({ authentication }) {
    this.token = authentication?.token;
    this.closed = new Promise((resolve) => { this.finish = resolve; });
  }
  async createProducer({ topic }) {
    this.responseTopic = topic;
    return { isConnected: () => true, async send() {} };
  }
  async subscribe({ topic, subscription }) {
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({
      responseTopic: this.responseTopic, inputTopic: topic, subscription, token: this.token,
    }) + '\\n');
    return {
      isConnected: () => true,
      receive: async () => { await this.closed; throw new Error('test connection closed'); },
    };
  }
  async close() { this.finish(); }
};`);
  const connections = async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  await env.tick();

  // 区域未判定，默认办公网；选了开发网要重启才生效，此前建立的连接仍走办公网。
  const switched = await env.service.selectEnvironment('DEV');
  assert.equal(switched.connectionSettings.restartRequired, true);
  await env.service.begin('workspace-a');
  env.confirm();
  await env.tick();
  const [office] = await connections();
  assert.equal((await connections()).length, 1);
  assert.equal(office.responseTopic, 'persistent://aim/office/aim-yai-bot-response');
  assert.equal(office.token, TOKENS.xiaoyuan_office_pulsar_token);

  await env.restart();
  await env.tick();
  const [, dev] = await connections();
  assert.equal(dev.responseTopic, 'persistent://aim/dev/aim-yai-bot-response');
  assert.equal(dev.token, TOKENS.xiaoyuan_dev_pulsar_token);
});

test('环境的令牌按引用在每次连接时读取：没有预置就不连，换掉后下一次连接用新的', async (t) => {
  // 安装区域选定开发网，读的就是开发网那一个引用。
  const env = await fixture(t, { useInstalledPulsar: true, deployment: DEPLOYMENT, networkZone: 'dev' });
  const sdkDirectory = join(env.config.sdkDirectory, 'node_modules', 'pulsar-client');
  const log = join(env.config.sdkDirectory, 'pulsar-tokens.jsonl');
  await mkdir(sdkDirectory, { recursive: true });
  await writeFile(join(sdkDirectory, 'package.json'), JSON.stringify({ version: '1.18.0', main: 'index.cjs' }));
  await writeFile(join(sdkDirectory, 'index.cjs'), `
const { appendFileSync } = require('node:fs');
exports.AuthenticationToken = class { constructor({ token }) { this.token = token; } };
exports.Client = class {
  constructor({ authentication }) {
    appendFileSync(${JSON.stringify(log)}, JSON.stringify(authentication?.token) + '\\n');
    this.closed = new Promise((resolve) => { this.finish = resolve; });
  }
  async createProducer({ topic }) { this.responseTopic = topic; return { isConnected: () => true, async send() {} }; }
  async subscribe({ topic, subscription }) {
    appendFileSync(${JSON.stringify(log)}, JSON.stringify([this.responseTopic, topic, subscription]) + '\\n');
    return { isConnected: () => true, receive: async () => { await this.closed; throw new Error('test connection closed'); } };
  }
  async close() { this.finish(); }
};`);
  const used = async () => (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);

  // 开发网的令牌没有预置：连不上，也不带着空令牌去连。
  env.secrets.delete('xiaoyuan_dev_pulsar_token');
  await env.tick();
  await env.service.begin('workspace-a');
  env.confirm();
  await env.tick();
  const refused = await env.service.view();
  assert.equal(refused.online, false);
  assert.equal(env.diagnostics.some((error) => error.code === 'CREDENTIALS_UNAVAILABLE'), true);
  await assert.rejects(readFile(log), { code: 'ENOENT' });

  // 预置了空白值同样算没有预置：不带着空令牌去连。
  env.secrets.set('xiaoyuan_dev_pulsar_token', '   ');
  await assert.rejects(env.service.begin('workspace-a'), { code: 'CREDENTIALS_UNAVAILABLE' });
  assert.equal((await env.service.view()).online, false);
  await assert.rejects(readFile(log), { code: 'ENOENT' });

  // 管理员预置之后连上，用的是凭据库里的那一个；令牌的取值不出现在视图里。
  env.secrets.set('xiaoyuan_dev_pulsar_token', 'synthetic-replacement');
  const view = await env.service.begin('workspace-a');
  assert.equal(view.online, true);
  const [token, [responseTopic, inputTopic]] = await used();
  assert.equal(token, 'synthetic-replacement');
  assert.equal(responseTopic, 'persistent://aim/dev/aim-yai-bot-response');
  assert.equal(inputTopic, TOPIC);
  assert.ok(!JSON.stringify(await env.service.view()).includes('synthetic-replacement'));

  // 连上之后轮换令牌：下一次连接读的是新的那一个，不沿用上一次连接读到的。
  env.secrets.set('xiaoyuan_dev_pulsar_token', 'synthetic-rotated');
  await env.service.revoke();
  await env.service.begin('workspace-a');
  env.confirm();
  await env.tick();
  assert.equal((await env.service.view()).online, true);
  const [rotated] = (await used()).slice(-2);
  assert.equal(rotated, 'synthetic-rotated');
});

test('绑定诊断区分后台重试、手动重连和已就绪连接，在线对照无需重新连接', async (t) => {
  const env = await fixture(t, { useInstalledPulsar: true });
  const sdk = join(env.config.sdkDirectory, 'node_modules', 'pulsar-client');
  const healthy = join(sdk, 'healthy');
  const log = join(sdk, 'calls');
  await mkdir(sdk, { recursive: true });
  await writeFile(join(sdk, 'package.json'), JSON.stringify({ version: '1.18.0', main: 'index.cjs' }));
  await writeFile(join(sdk, 'index.cjs'), `
const { appendFileSync, existsSync } = require('node:fs');
const log = (stage) => appendFileSync(${JSON.stringify(log)}, stage + '\\n');
exports.Client = class {
  constructor() { this.closed = new Promise((resolve) => { this.finish = resolve; }); }
  async createProducer() {
    log('producer');
    if (!existsSync(${JSON.stringify(healthy)})) throw new Error('Failed to create producer: TimeOut');
    return { isConnected: () => true, async send() {} };
  }
  async getPartitionsForTopic(topic) { log('metadata'); return [topic]; }
  async subscribe() {
    log('subscribe');
    return { isConnected: () => true, receive: async () => { await this.closed; throw new Error('closed'); } };
  }
  async close() { log('close'); this.finish(); }
};`);
  const calls = async () => (await readFile(log, 'utf8')).trim().split('\n');
  await env.tick();
  const pending = await env.service.begin('workspace-a');
  assert.ok(pending.pairing);
  assert.equal(pending.details, undefined);
  env.confirm();
  await env.tick();
  assert.deepEqual(await calls(), ['producer', 'close']);
  await assert.rejects(env.service.begin('workspace-a'), (error) => {
    assert.equal(error.code, 'BROKER_OFFLINE');
    assert.equal(error.details.metadataCheck?.ok, true);
    return true;
  });
  assert.deepEqual(await calls(), ['producer', 'close', 'producer', 'metadata', 'close']);
  await writeFile(healthy, '');
  const fresh = await env.service.begin('workspace-a');
  assert.equal(fresh.online, true);
  const { connectedAt, reused, ...details } = fresh.details;
  assert.equal(reused, false);
  assert.equal(new Date(connectedAt).toISOString(), connectedAt);
  assert.deepEqual(details, { stage: 'connected',
    tokenSource: 'none', operationTimeoutMs: 5000 });
  assert.deepEqual((await env.service.begin('workspace-a')).details, { ...fresh.details, reused: true });
  assert.deepEqual((await env.service.view()).details, { ...details, connectedAt });
  assert.deepEqual(await calls(), ['producer', 'close', 'producer', 'metadata', 'close', 'producer', 'subscribe']);
  await env.service.revoke();
  assert.equal((await env.service.view()).details, undefined);
});

test('心跳在绑定后首发并续报，切换工作区、暂停接单和重连时更新', async (t) => {
  const env = await fixture(t, { multi: true });
  await env.tick();
  await env.service.begin('workspace-a');
  assert.equal(env.heartbeatAttempts.length, 0);

  env.confirm();
  await env.tick();
  const [first] = env.heartbeats;
  assert.deepEqual(first, {
    schemaVersion: 1, type: 'heartbeat', botId: (await env.service.view()).botId, userId: USER, timestamp: 13000,
    data: { ready: true, expiresAt: 43000, workspaceName: 'A' },
  });
  await env.tick(9999);
  assert.equal(env.heartbeats.length, 1);
  await env.tick(1);
  assert.deepEqual(env.heartbeats[1].data, { ready: true, expiresAt: 53000, workspaceName: 'A' });

  await env.service.chooseWorkspace('workspace-b');
  assert.equal(env.heartbeats.length, 3);
  assert.equal(env.heartbeats[2].data.workspaceName, 'B');
  env.setWorkspaceAvailable('workspace-b', false);
  await env.tick();
  assert.deepEqual(env.heartbeats[3].data, { ready: false, expiresAt: 54500 });
  env.setWorkspaceAvailable('workspace-b', true);
  await env.tick();
  assert.equal(env.heartbeats[4].data.ready, true);

  env.setNetwork(false);
  await env.tick();
  assert.equal(env.heartbeatAttempts.length, 5);
  env.setNetwork(true);
  await env.tick();
  assert.equal(env.heartbeats.length, 6);
  assert.equal(env.heartbeats[5].data.workspaceName, 'B');
  env.signOut();
  await env.tick(30000);
  assert.equal(env.heartbeatAttempts.length, 6);
});

test('心跳发布失败时结果仍可交付，到下个周期用当前时间生成新帧', async (t) => {
  const env = await fixture(t, { bound: true });
  env.setHeartbeatSend(false);
  await env.tick();
  assert.equal(env.heartbeatAttempts.length, 1);
  assert.equal(env.heartbeats.length, 0);
  assert.equal((await env.service.view()).online, true);

  await env.receive(input(1, 'A'));
  await until(() => env.submitted.length === 1);
  env.complete(env.submitted[0], '最终回复');
  await setImmediate();
  await env.tick();
  assert.equal(env.heartbeatAttempts.length, 1);
  assert.equal(env.deliveries[0].data.content.text, '最终回复');

  env.setHeartbeatSend(true);
  await env.tick(8500);
  assert.equal(env.heartbeatAttempts.length, 2);
  assert.equal(env.heartbeats.length, 1);
  assert.equal(env.heartbeats[0].timestamp, env.heartbeatAttempts[0].timestamp + 10000);
  assert.equal(env.heartbeats[0].data.expiresAt, env.heartbeats[0].timestamp + 30000);
});

test('扫码取码仅一次，经只读状态获得 Topic，并按请求 ID 和序号回传', async (t) => {
  const env = await fixture(t);
  await env.tick();
  const first = await env.service.begin();
  assert.match(first.pairing.image, /^data:image\/gif;base64,/u);
  assert.equal(first.userId, USER);
  assert.equal(first.botId, env.calls[0].params.botId);
  assert.ok(!JSON.stringify(first).includes('aimbot:'));
  assert.equal(first.workspaceId, 'workspace-a');
  await env.service.begin();
  assert.equal(env.calls.filter((call) => call.method === 'POST').length, 1);
  await env.tick();
  assert.equal((await env.service.view()).bound, false);
  env.confirm();
  await env.tick();
  const paired = await env.service.view();
  assert.equal(paired.online, true);
  assert.equal(paired.pairing, undefined);

  await env.receive(input(101, 'A'));
  await env.receive(input(102, 'B'));
  await env.receive(input(101, 'A', 'chat', { timestamp: 2000 }));
  await env.receive(input(101, '冲突'));
  await env.receive(input(103, '其他人', 'chat', { userId: 'other' }));
  await until(() => env.submitted.length === 1);
  assert.deepEqual(env.diagnostics.map((error) => error.code), ['REQUEST_ID_CONFLICT', 'WRONG_BINDING']);
  env.complete(env.submitted[0], 'A 的回复');
  await until(() => env.submitted.length === 2);
  env.complete(env.submitted[1], 'B 的回复');
  await setImmediate();
  await env.tick();
  assert.equal(env.created.length, 1);
  assert.deepEqual(env.deliveries.map((reply) => [reply.requestId, reply.seq, reply.data.content.text]), [
    [requestId(101), 101, 'A 的回复'], [requestId(102), 102, 'B 的回复'],
  ]);
  const path = await env.databasePath();
  assert.ok(!(await readFile(path)).includes(Buffer.from('A 的回复')));
  await env.receive(input(101, 'A'));
  await env.tick();
  assert.deepEqual(env.deliveries[2], env.deliveries[0]);
  assert.equal(env.submitted.length, 2);
});

const start = (turn, attemptId = 'attempt') => ({ type: 'start', turn, attemptId });
const streamChunk = (chunk, attemptId = 'attempt') => ({ type: 'chunk', attemptId, chunk });
const chunk = (text, attemptId, type = 'text-delta', index = 0) => streamChunk({ type, index, text }, attemptId);

test('发给手机的正文和跨帧链接使用普通文件名，网页链接及代码保持原样', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  await env.receive(input(41, '我当前工作区有哪些文件'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const turn = env.claim(prompt);
  env.stream(prompt, start(turn));

  const parts = [
    '工作区有 ', '[hello-', 'world.md](hello-', 'world.md)。',
    ' [本机预览](http://local', 'host:8787/files/report.html)',
    ' 和 [历史](https://docs.corp.example/history)。',
    ' ![截图](./screen.png)，[附件](<file:///workspace/my document.md>)。',
    ' 示例 `[文件](local.md)`，以及未闭合的 [说明',
  ];
  const expected = '工作区有 hello-world.md。 本机预览 和 [历史](https://docs.corp.example/history)。'
    + ' 截图，附件。 示例 `[文件](local.md)`，以及未闭合的 [说明';
  env.stream(prompt, chunk(parts[0]));
  await until(() => env.deliveries.length === 1);
  assert.equal(env.deliveries[0].data.text, parts[0]);
  for (const part of parts.slice(1, 3)) env.stream(prompt, chunk(part));
  await setImmediate();
  assert.equal(env.deliveries.length, 1, '链接尚未完整时只发送前面的正文');

  for (const part of parts.slice(3)) env.stream(prompt, chunk(part));
  await until(() => env.deliveries.some(({ data }) => data.text?.includes('docs.corp.example')));
  env.complete(prompt, parts.join(''), turn);
  await until(asyncResultStored(env));
  await env.tick();
  const frames = env.deliveries.filter(({ type }) => type === 'delta');
  assert.deepEqual(frames.map(({ data }) => data.seqInReply), frames.map((_, index) => index));
  assert.equal(frames.map(({ data }) => data.text).join(''), expected);
  const result = env.deliveries.at(-1);
  assert.equal(result.type, 'result');
  assert.equal(result.seq, 41);
  assert.deepEqual(result.data, { status: 'SUCCESS', content: { type: 'text', text: expected } });
});
const reasoningStart = (index, attemptId) => streamChunk({ type: 'block-start', index, blockType: 'reasoning' }, attemptId);
const reasoningEnd = (index, attemptId) => streamChunk({
  type: 'block-end', index, block: { type: 'reasoning', text: '原生思考全文', signature: 'probe-signature' },
}, attemptId);
const attemptDone = (attemptId = 'attempt') => ({
  type: 'end', attemptId, outcome: { kind: 'committed', eventType: 'assistant/message' },
});

test('子任务在主轮次准备结束后返回，原交办只交付一次主 Agent 汇总', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  await env.receive(input(1, '分派并汇总'));
  await until(() => env.submitted.length === 1);
  const [main] = env.submitted;
  const at = env.claim(main);
  const a = env.delegate(main.sessionId, 'child-a', at);
  const b = env.delegate(main.sessionId, 'child-b', at);
  env.stream(main, start(at));
  env.stream(main, chunk('等待子任务。'));
  env.emit(main.sessionId, 'assistant/message', { turn: at, message: { content: [{ type: 'text', text: '等待子任务。' }] } });
  env.stream(main, attemptDone());
  let released = false;
  const firstBoundary = env.stopping(main.sessionId, at).then(() => { released = true; });
  await env.receive(input(2, '下一项'));
  await env.receive(input(3, '另一个聊天', 'another-chat'));
  await until(() => env.submitted.length === 2);
  const other = env.submitted[1];
  assert.equal(other.requestId, requestId(3));
  env.complete(other, '另一条答复', env.claim(other));
  await until(() => env.deliveries.some((frame) => frame.requestId === requestId(3)));
  assert.equal(released, false, '主 Agent 保持同一轮次，其他聊天继续运行');
  assert.equal(env.deliveries.filter((f) => f.requestId === requestId(1) && f.type === 'result').length, 0);

  env.childEnded({ ...a, runId: 'unrelated-old-run' });
  env.deliverToAgent(main.sessionId, { kind: 'user', rpcId: 'queued-desktop-question' }, 'nextTurn');
  await setImmediate();
  assert.equal(released, false, '下一轮的桌面输入与旧运行的结束事件均不终止等待');
  env.deliverToAgent(main.sessionId, { kind: 'agent-message', senderSessionId: b.id });
  await firstBoundary;
  env.takeSteering(main.sessionId);
  // The parent may answer a child's question before either child has finished.
  released = false;
  const secondBoundary = env.stopping(main.sessionId, at).then(() => { released = true; });
  env.deliverToAgent(a.id, { kind: 'agent-message', senderSessionId: b.id });
  env.childEnded(b, 'error');
  await setImmediate();
  assert.equal(released, false);
  env.stream({ sessionId: a.id }, start(at));
  env.stream({ sessionId: a.id }, chunk('子任务内部正文'));
  env.deliverToAgent(main.sessionId, { kind: 'subagent-settled', senderSessionId: a.id });
  env.childEnded(a, 'max-tokens');
  await secondBoundary;
  env.takeSteering(main.sessionId);
  env.stream(main, start(at, 'summary'));
  env.stream(main, chunk('汇总已完成。', 'summary'));
  await env.stopping(main.sessionId, at);
  env.complete(main, '汇总已完成。', at);
  await until(() => env.deliveries.some((f) => f.requestId === requestId(1) && f.type === 'result'));
  const mine = env.deliveries.filter((f) => f.requestId === requestId(1));
  assert.deepEqual(mine.map((f) => [f.type, f.seq]), [['delta', 1], ['delta', 1], ['result', 1]]);
  assert.deepEqual(mine.slice(0, 2).map((f) => f.data.seqInReply), [0, 1]);
  assert.ok(!JSON.stringify(mine).includes('子任务内部正文'));
  assert.deepEqual(mine.at(-1).data, { status: 'SUCCESS', content: { type: 'text', text: '汇总已完成。' } });
  await until(() => env.submitted.length === 3);
  const next = env.submitted[2];
  assert.equal(next.requestId, requestId(2));
  env.complete(next, '下一项完成。', env.claim(next));
});

test('关联会话的桌面续聊等待子任务汇总，其他桌面会话独立结束', async (t) => {
  const env = await fixture(t, { bound: true });
  await env.tick();
  await env.receive(input(10, '在手机创建会话'));
  await until(() => env.submitted.length === 1);
  const [first] = env.submitted;
  env.complete(first, '完成');
  await until(() => env.deliveries.length === 1);
  const desktop = env.submitDesktop(first.sessionId, '从桌面委派', 'desktop-delegation');
  const at = await env.claimDesktop(desktop);
  await until(() => env.deliveries.some((f) => f.type === 'input'));
  const sent = env.deliveries.find((f) => f.type === 'input');
  const child = env.delegate(first.sessionId, 'desktop-child', at);
  let released = false;
  const boundary = env.stopping(first.sessionId, at).then(() => { released = true; });
  const { sessionId } = await env.createLocalSession();
  const local = env.submitDesktop(sessionId, '本地委派', 'local-delegation');
  const otherTurn = await env.claimDesktop(local);
  const otherChild = env.delegate(sessionId, 'local-child', otherTurn);
  await env.stopping(sessionId, otherTurn);
  env.complete(local, '桌面回复', otherTurn);
  assert.equal(released, false);
  env.childEnded(otherChild);
  env.deliverToAgent(first.sessionId, { kind: 'subagent-settled', senderSessionId: child.id });
  env.childEnded(child);
  await boundary;
  env.takeSteering(first.sessionId);
  env.complete(desktop, '桌面汇总', at);
  await until(() => env.deliveries.length === 3);
  assert.deepEqual(env.deliveries.map(({ type, seq }) => [type, seq]), [['result', 10], ['input', 11], ['result', 11]]);
  assert.equal(env.deliveries[2].requestId, sent.requestId);
  assert.equal(env.deliveries[2].data.content.text, '桌面汇总');
});

test('子任务继续派工时逐级接收结论，主 Agent 达到输出上限时优先交付部分正文', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  await env.receive(input(10, '汇总嵌套子任务'));
  await until(() => env.submitted.length === 1);
  const [main] = env.submitted;
  const at = env.claim(main);
  const child = env.delegate(main.sessionId, 'child', at);
  const grandchild = env.delegate(child.id, 'grandchild', 1);
  let rootReleased = false;
  let childReleased = false;
  const rootBoundary = env.stopping(main.sessionId, at).then(() => { rootReleased = true; });
  const childBoundary = env.stopping(child.id, 1).then(() => { childReleased = true; });
  await setImmediate();
  assert.equal(childReleased, false);
  env.deliverToAgent(child.id, { kind: 'subagent-settled', senderSessionId: grandchild.id });
  env.childEnded(grandchild);
  await childBoundary;
  assert.equal(rootReleased, false);
  env.deliverToAgent(main.sessionId, { kind: 'agent-message', senderSessionId: child.id });
  await rootBoundary;
  env.takeSteering(main.sessionId);
  const text = '主 Agent 已汇总的部分。';
  env.emit(main.sessionId, 'assistant/message', { turn: at, message: { content: [{ type: 'text', text }] },
    stream: [{ type: 'chunk', chunk: { type: 'finish', reason: { kind: 'max-tokens' } } }],
  });
  await env.stopping(main.sessionId, at);
  env.emit(main.sessionId, 'turn/end', { turn: at, reason: { kind: 'max-tokens' } });
  await until(() => env.deliveries.some((frame) => frame.type === 'result'));
  assert.deepEqual(env.deliveries.at(-1).data, {
    status: 'FAILED', content: { type: 'text', text },
    error: { code: 'OUTPUT_TOKEN_LIMIT', message: '已达到模型输出上限，回复未完成。' },
  });
  assert.deepEqual(env.interruptedChildren, [[child.id, 'ancestor', main.sessionId]]);
  env.childEnded(child, 'aborted');
});

for (const command of ['/stop', '/new']) {
  test('等待子任务时 ' + command + ' 释放主轮次并隔离迟到的子任务通知', async (t) => {
    const env = await fixture(t, { bound: true, manualClaim: true, manualCancel: true });
    await env.tick();
    await env.receive(input(1, '派工'));
    await until(() => env.submitted.length === 1);
    const [main] = env.submitted;
    const at = env.claim(main);
    const child = env.delegate(main.sessionId, 'owned-child', at);
    const grandchild = env.delegate(child.id, 'owned-grandchild', 1);
    await env.receive(input(2, '排队项'));
    const boundary = env.stopping(main.sessionId, at);
    await env.receive(input(3, command));
    await boundary;
    assert.deepEqual(env.interruptedChildren, [
      [child.id, 'ancestor', main.sessionId], [grandchild.id, 'ancestor', main.sessionId],
    ]);
    env.emit(main.sessionId, 'turn/end', { turn: at, reason: { kind: 'aborted', reason: { kind: 'user' } } });
    await until(() => env.deliveries.some((f) => f.requestId === requestId(3)));
    assert.equal(env.deliverToAgent(main.sessionId, { kind: 'subagent-settled', senderSessionId: child.id }), false);
    assert.equal(env.deliverToAgent(main.sessionId, { kind: 'agent-message', senderSessionId: 'other-child' }), true);
    env.childEnded(grandchild, 'aborted');
    env.childEnded(child, 'aborted');
    const original = env.deliveries.filter((f) => f.requestId === requestId(1));
    assert.deepEqual(original.map((f) => f.data), [{ status: 'FAILED', error: { message: '任务已取消' } }]);
    if (command === '/stop') {
      await until(() => env.submitted.length === 2);
      const next = env.submitted[1];
      assert.equal(next.requestId, requestId(2));
      env.complete(next, '排队项已完成', env.claim(next));
    } else {
      assert.equal(env.submitted.length, 1);
      assert.equal(env.deliveries.find((f) => f.requestId === requestId(2)).data.status, 'FAILED');
    }
  });
}

function endAtTokenLimit(env, prompt, turn, text) {
  env.emit(prompt.sessionId, 'assistant/message', { turn, step: 1, message: {
    content: [{ type: 'reasoning', text: '只留在桌面的思考' }, { type: 'text', text }],
  } });
  env.stream(prompt, attemptDone());
  env.emit(prompt.sessionId, 'turn/end', { turn, reason: { kind: 'max-tokens' } });
}

test('输出上限到达时，等待确认的增量先送完，再交付部分正文和结束原因', async (t) => {
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const env = await fixture(t, { bound: true, manualClaim: true,
    beforeSend: (frame) => frame.type === 'reasoning_start' ? gate.promise : undefined,
  });
  await env.tick();
  await env.receive(input(7, '汇总工作进展'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const turn = env.claim(prompt);
  env.stream(prompt, start(turn));
  env.stream(prompt, reasoningStart(0));
  await until(() => env.attempted.length === 1);
  const parts = ['已完成', '两项，[报告](', './report.md)，另见[附件](file:///draft'];
  for (const text of parts) env.stream(prompt, chunk(text));
  endAtTokenLimit(env, prompt, turn, parts.join(''));
  await setImmediate();
  assert.deepEqual(env.attempted.map(({ type }) => type), ['reasoning_start']);
  gate.resolve();
  await until(asyncResultStored(env));
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ type }) => type), [
    'reasoning_start', 'reasoning_end', 'delta', 'delta', 'delta', 'delta', 'result',
  ]);
  const deltas = env.deliveries.filter(({ type }) => type === 'delta');
  assert.deepEqual(deltas.map(({ data }) => data.seqInReply), [0, 1, 2, 3]);
  const expected = '已完成两项，报告，另见附件';
  assert.equal(deltas.map(({ data }) => data.text).join(''), expected);
  assert.deepEqual(env.deliveries.at(-1).data, {
    status: 'FAILED', content: { type: 'text', text: expected },
    error: { code: 'OUTPUT_TOKEN_LIMIT', message: '已达到模型输出上限，回复未完成。' },
  });
  assert.ok(env.deliveries.every((frame) => frame.requestId === requestId(7) && frame.seq === 7));
});

test('终态落库后立即发布，前一个终态等待确认时继续收取新结果', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const gate = Promise.withResolvers();
  t.after(() => gate.resolve());
  const env = await fixture(t, { bound: true,
    beforeSend: (frame) => frame.requestId === requestId(1) ? gate.promise : undefined,
  });
  env.service.start();
  await env.service.refresh();
  await env.receive(input(1, '第一项'));
  await until(() => env.submitted.length === 1);
  env.complete(env.submitted[0], '答复一');
  await until(asyncResultStored(env));
  await setImmediate();
  assert.deepEqual(env.attempted.map(({ requestId: id }) => id), [requestId(1)]);
  await env.receive(input(2, '第二项'));
  await until(() => env.submitted.length === 2);
  env.complete(env.submitted[1], '答复二');
  await until(asyncResultStored(env, 2));
  assert.equal(env.attempted.length, 1);
  gate.resolve();
  await until(() => env.deliveries.length === 2);
  assert.deepEqual(env.deliveries.map(({ data }) => data.content.text), ['答复一', '答复二']);
});

test('输出上限跨过 64 KiB 时，预览发送能容纳的完整字符', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  await env.receive(input(8, '生成长文'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const turn = env.claim(prompt);
  env.stream(prompt, start(turn));
  const prefix = 'a'.repeat(65531);
  env.stream(prompt, chunk(prefix));
  env.stream(prompt, chunk('😀山'));
  env.stream(prompt, chunk('尾段'));
  endAtTokenLimit(env, prompt, turn, prefix + '😀山尾段');
  await until(() => env.deliveries.at(-1)?.type === 'result');
  const frames = env.deliveries.slice(0, -1);
  assert.deepEqual(frames.map(({ data }) => data.seqInReply), [0, 1]);
  assert.equal(frames[0].data.text, prefix);
  assert.equal(frames[1].data.text, '😀');
  assert.match(env.deliveries.at(-1).data.content.text, /（内容过长已截断）$/u);
});

test('输出上限遇到预览断线，重连和重复输入都交付原样保存的部分回复', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  const original = input(9, '列出本周进展');
  await env.receive(original);
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const turn = env.claim(prompt);
  env.stream(prompt, start(turn));
  env.stream(prompt, chunk('第一项。'));
  await until(() => env.deliveries.length === 1);
  env.setSend(false);
  env.stream(prompt, chunk('第二项'));
  await until(() => env.diagnostics.length === 1);
  env.setNetwork(false);
  endAtTokenLimit(env, prompt, turn, '第一项。第二项');
  await until(asyncResultStored(env));
  assert.deepEqual(env.deliveries.map(({ type }) => type), ['delta']);
  await env.restart();
  env.setSend(true);
  env.setNetwork(true);
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ type }) => type), ['delta', 'result']);
  const result = env.deliveries[1];
  assert.deepEqual(result.data, {
    status: 'FAILED', content: { type: 'text', text: '第一项。第二项' },
    error: { code: 'OUTPUT_TOKEN_LIMIT', message: '已达到模型输出上限，回复未完成。' },
  });
  await env.receive(original);
  await until(() => env.deliveries.length === 3);
  assert.deepEqual(env.deliveries[2], result);
  assert.equal(env.submitted.length, 1);
});

test('当前轮次的增量立即逐帧发送，依次确认后交付完整终态', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const firstSend = Promise.withResolvers();
  t.after(() => firstSend.resolve());
  const env = await fixture(t, { bound: true, manualClaim: true, beforeSend: (frame) => (
    frame.type === 'delta' && frame.data.seqInReply === 0 ? firstSend.promise : undefined
  ) });
  await env.tick();
  await env.receive(input(0, 'A'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const turn = env.claim(prompt);
  const desktop = { sessionId: 'desktop-session' };
  env.stream(desktop, start(turn, 'desktop'));
  env.stream(desktop, chunk('其他会话', 'desktop'));
  env.stream(prompt, start(turn + 1, 'later'));
  env.stream(prompt, chunk('其他轮次', 'later'));
  env.stream(prompt, start(turn));
  env.stream(prompt, chunk('内部思考', 'attempt', 'reasoning-delta'));
  env.stream(prompt, chunk('工具参数', 'attempt', 'tool-call-delta'));
  env.stream(prompt, chunk('本周'));
  env.stream(prompt, chunk(' 完成'));
  await until(() => env.attempted.length === 1);
  assert.deepEqual(env.attempted[0].data, { seqInReply: 0, text: '本周' });
  assert.equal(env.deliveries.length, 0);

  env.stream(prompt, chunk('联调'));
  await setImmediate();
  assert.equal(env.attempted.length, 1);
  firstSend.resolve();
  await until(() => env.deliveries.length === 3);

  env.stream(prompt, chunk('。'));
  env.complete(prompt, '本周 完成联调。');
  await until(() => env.deliveries.length === 5);
  assert.deepEqual(env.deliveries.slice(0, 4).map(({ data }) => data), [
    { seqInReply: 0, text: '本周' }, { seqInReply: 1, text: ' 完成' },
    { seqInReply: 2, text: '联调' }, { seqInReply: 3, text: '。' },
  ]);
  assert.deepEqual(env.deliveries.map(({ type, requestId: id, seq }) => [type, id, seq]), [
    ...Array.from({ length: 4 }, () => ['delta', requestId(0), 0]), ['result', requestId(0), 0],
  ]);
  assert.equal(env.deliveries[4].data.content.text, '本周 完成联调。');

  await env.receive(input(1, 'B'));
  await until(() => env.submitted.length === 2);
  const second = env.submitted[1];
  env.stream(second, start(env.claim(second)));
  env.stream(second, chunk('第二次答复'));
  env.complete(second, '第二次答复');
  await until(() => env.deliveries.length === 7);
  assert.deepEqual(env.deliveries[5].data, { seqInReply: 0, text: '第二次答复' });
  assert.equal(env.deliveries[6].type, 'result');
});

test('同一次交办只回传多段思考起止，思考结束先于正文且下一次交办重新编号', async (t) => {
  const firstSend = Promise.withResolvers();
  t.after(() => firstSend.resolve());
  const env = await fixture(t, { bound: true, manualClaim: true, beforeSend: (frame) => (
    frame.requestId === requestId(0) && frame.type === 'reasoning_start' && frame.data.seqInReasoning === 0
      ? firstSend.promise : undefined
  ) });
  await env.tick();
  await env.receive(input(0, 'A'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const turn = env.claim(prompt);
  env.stream(prompt, start(turn));
  env.stream(prompt, reasoningStart(0));
  await until(() => env.attempted.length === 1);

  env.stream(prompt, chunk('其他调用', 'other-attempt', 'reasoning-delta'));
  env.stream(prompt, chunk('', 'attempt', 'reasoning-delta'));
  env.stream(prompt, chunk('先核对', 'attempt', 'reasoning-delta'));
  env.stream(prompt, reasoningStart(1));
  env.stream(prompt, reasoningEnd(0));
  env.stream(prompt, chunk(' 已关闭的块 ', 'attempt', 'reasoning-delta'));
  env.stream(prompt, chunk(' 本周工单 ', 'attempt', 'reasoning-delta', 1));
  env.stream(prompt, reasoningEnd(1));
  env.stream(prompt, streamChunk({
    type: 'tool-call-delta', index: 2, id: 'call-read-file', name: 'read_file', argumentsDelta: '{}',
  }));
  env.stream(prompt, attemptDone());
  const lookup = env.tool(prompt, 'call-read-file', turn);
  lookup.finish(await lookup.dispatch(async () => ({ isError: false, content: [{ type: 'text', text: '原生工具输出' }] })));
  env.stream(prompt, start(turn, 'after-tool'));
  env.stream(prompt, reasoningStart(0, 'after-tool'));
  env.stream(prompt, chunk('再汇总', 'after-tool', 'reasoning-delta'));
  env.stream(prompt, chunk('', 'after-tool'));
  env.stream(prompt, chunk('结果', 'after-tool', 'reasoning-delta'));
  env.stream(prompt, chunk('本周完成三项。', 'after-tool'));
  await setImmediate();
  assert.equal(env.attempted.length, 1, '思考帧和正文帧等待同一条发送队列确认');

  firstSend.resolve();
  const expected = [
    ['reasoning_start', { seqInReasoning: 0 }],
    ['reasoning_end', { seqInReasoning: 1 }],
    ['tool_call_start', { toolName: '读取文件', seqInToolCall: 0 }],
    ['tool_call_end', { toolName: '读取文件', seqInToolCall: 0 }],
    ['reasoning_start', { seqInReasoning: 2 }],
    ['reasoning_end', { seqInReasoning: 3 }],
    ['delta', { seqInReply: 0, text: '本周完成三项。' }],
  ];
  await until(() => env.deliveries.some(({ type }) => type === 'delta'));
  assert.deepEqual(env.deliveries.slice(-2).map(({ type, data }) => [type, data]), expected.slice(-2));

  env.stream(prompt, chunk('', 'after-tool', 'reasoning-delta'));
  await setImmediate();
  assert.equal(env.deliveries.at(-1).type, 'delta');
  env.stream(prompt, chunk('补查明细', 'after-tool', 'reasoning-delta'));
  env.stream(prompt, chunk(' 详情待补。', 'after-tool'));
  await until(() => env.deliveries.some(({ type, data }) => type === 'delta' && data.seqInReply === 1));
  env.stream(prompt, reasoningEnd(0, 'after-tool'));
  env.stream(prompt, attemptDone('after-tool'));
  await setImmediate();
  expected.push(
    ['reasoning_start', { seqInReasoning: 4 }],
    ['reasoning_end', { seqInReasoning: 5 }],
    ['delta', { seqInReply: 1, text: ' 详情待补。' }],
  );
  assert.deepEqual(env.deliveries, expected.map(([type, data]) => ({
    schemaVersion: 1, type, botId: env.calls[0].params.botId, userId: USER,
    requestId: requestId(0), seq: 0, timestamp: 11500, data,
  })));
  env.complete(prompt, '本周完成三项。 详情待补。');
  await setImmediate();
  await env.tick();
  assert.equal(env.deliveries.at(-1).type, 'result');
  assert.deepEqual(env.deliveries.at(-1).data, {
    status: 'SUCCESS', content: { type: 'text', text: '本周完成三项。 详情待补。' },
  });

  await env.receive(input(1, 'B'));
  await until(() => env.submitted.length === 2);
  const second = env.submitted[1];
  env.stream(second, start(env.claim(second)));
  env.stream(second, reasoningStart(0));
  env.stream(second, attemptDone());
  await until(() => env.deliveries.length === expected.length + 3);
  assert.deepEqual(env.deliveries.slice(-2).map(({ type, requestId: id, seq, data }) => [type, id, seq, data.seqInReasoning]), [
    ['reasoning_start', requestId(1), 1, 0], ['reasoning_end', requestId(1), 1, 1],
  ]);
  env.complete(second, '第二次答复');
});

test('工具起止帧只在 toolName 显示中文，未登记的工具保留原名', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  await env.receive(input(7, '处理文件'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const turn = env.claim(prompt);
  const names = [
    ['read', '读取文件'], ['write', '写入文件'], ['apply_patch', '编辑文件'],
    ['grep', '搜索代码'], ['glob', '搜索代码'], ['bash', '运行命令'], ['web_search', '搜索网页'],
    ['forge_docs_upload', '上传云文档'], ['deliver_file', '交付文件'], ['skills_search', '搜索技能'],
    ['forge_experts_delegate', '委派专家任务'], ['forge_workbench_kb_search', '搜索知识库'],
    ['forge_devops_query', '查询研发平台'], ['forge_gitee_pr_read', '查看 Gitee 合并请求'],
    ['custom_read', 'custom_read'], ['constructor', 'constructor'],
  ];
  for (const [index, [name]] of names.entries()) {
    const tool = env.tool(prompt, 'call-' + index, turn, { name, args: { title: '工具参数留在本机' } });
    tool.finish(await tool.dispatch(async () => ({ isError: false, content: [] })));
  }
  env.complete(prompt, '完成');
  await until(() => env.deliveries.at(-1)?.type === 'result');
  assert.deepEqual(env.deliveries.slice(0, -1).map(({ type, data }) => [type, data]),
    names.flatMap(([, toolName], seqInToolCall) => [
      ['tool_call_start', { toolName, seqInToolCall }],
      ['tool_call_end', { toolName, seqInToolCall }],
    ]));
});

test('同名工具并行开始和反序结束按调用序号配对，未分派和其他轮次无回包', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  await env.receive(input(8, '并行查阅'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const turn = env.claim(prompt);
  const succeeded = { isError: false, content: [{ type: 'text', text: '工具正文留在 DSH' }] };
  const failed = { isError: true, content: [{ type: 'text', text: '原生失败说明' }] };
  env.tool(prompt, 'denied', turn).finish(failed);
  for (const call of [
    env.tool(prompt, 'desktop-tool', turn + 1),
    env.tool(prompt, 'without-root-call', turn, { record: false }),
  ]) {
    call.finish(await call.dispatch(async () => succeeded));
  }

  const first = env.tool(prompt, 'call-first', turn);
  const second = env.tool(prompt, 'call-second', turn);
  const firstBody = Promise.withResolvers();
  const secondBody = Promise.withResolvers();
  const firstDispatch = first.dispatch(() => firstBody.promise);
  const secondDispatch = second.dispatch(() => secondBody.promise);
  await until(() => env.deliveries.length >= 2);
  assert.deepEqual(env.deliveries.map(({ type, data }) => [type, data.seqInToolCall]), [
    ['tool_call_start', 0], ['tool_call_start', 1],
  ]);

  secondBody.resolve(failed);
  assert.equal(await secondDispatch, failed);
  await setImmediate();
  assert.equal(env.deliveries.length, 2, '工具体返回后等待 DSH 的最终工具结果');
  second.finish(failed);
  second.finish(failed);
  firstBody.resolve(succeeded);
  assert.equal(await firstDispatch, succeeded);
  first.finish(succeeded);
  env.complete(prompt, '查阅完成');
  await until(() => env.deliveries.length >= 4);
  await setImmediate();
  await env.tick();
  assert.deepEqual(env.deliveries.slice(0, -1), [
    ['tool_call_start', 0], ['tool_call_start', 1], ['tool_call_end', 1], ['tool_call_end', 0],
  ].map(([type, seqInToolCall]) => ({
    schemaVersion: 1, type, botId: env.calls[0].params.botId, userId: USER,
    requestId: requestId(8), seq: 8, timestamp: 11500, data: { toolName: '读取文件', seqInToolCall },
  })));
  assert.equal(env.deliveries.at(-1).type, 'result');

  await env.receive(input(9, '再次查阅'));
  await until(() => env.submitted.length === 2);
  const nextPrompt = env.submitted[1];
  const next = env.tool(nextPrompt, 'call-first', env.claim(nextPrompt));
  next.finish(await next.dispatch(async () => succeeded));
  await until(() => env.deliveries.length >= 7);
  assert.deepEqual(env.deliveries.slice(5).map(({ type, data, requestId: id }) => [type, data.seqInToolCall, id]), [
    ['tool_call_start', 0, requestId(9)], ['tool_call_end', 0, requestId(9)],
  ]);
  env.complete(nextPrompt, '再次完成');
});

test('停止任务时保留已分派工具的起止帧，终态等待这些帧发送', async (t) => {
  const firstSend = Promise.withResolvers();
  t.after(() => firstSend.resolve());
  const env = await fixture(t, {
    bound: true, manualClaim: true, manualCancel: true,
    beforeSend: (frame) => frame.type === 'delta' ? firstSend.promise : undefined,
  });
  await env.tick();
  await env.receive(input(12, '长时间调用'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const turn = env.claim(prompt);
  env.stream(prompt, start(turn));
  env.stream(prompt, chunk('已开始'));
  await until(() => env.attempted.length === 1);
  env.stream(prompt, chunk('未发出的正文'));
  const active = env.tool(prompt, 'slow-tool', turn);
  const body = Promise.withResolvers();
  const dispatch = active.dispatch(() => body.promise);

  await env.receive(input(13, '/stop'));
  assert.deepEqual(env.cancelled, [prompt.sessionId]);
  body.resolve({ isError: true, content: [{ type: 'text', text: '工具已取消' }] });
  active.finish(await dispatch);
  env.emit(prompt.sessionId, 'turn/end', { turn, reason: { kind: 'aborted', reason: { kind: 'user' } } });
  await env.tick();
  assert.equal(env.attempted.length, 1);
  firstSend.resolve();
  await until(() => env.deliveries.length >= 3);
  await setImmediate();
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ type, requestId: id, data }) => [type, id, data]), [
    ['delta', requestId(12), { seqInReply: 0, text: '已开始' }],
    ['tool_call_start', requestId(12), { toolName: '读取文件', seqInToolCall: 0 }],
    ['tool_call_end', requestId(12), { toolName: '读取文件', seqInToolCall: 0 }],
    ['result', requestId(12), { status: 'FAILED', error: { message: '任务已取消' } }],
    ['result', requestId(13), { status: 'SUCCESS', content: { type: 'text', text: '已停止当前任务' } }],
  ]);
});

test('较长的思考只产生起止状态，正文增量与终态独立传输', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  await env.receive(input(1, 'A'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  env.stream(prompt, start(env.claim(prompt)));
  env.stream(prompt, reasoningStart(0));
  const thinking = '长'.repeat(21845);
  env.stream(prompt, chunk(thinking, 'attempt', 'reasoning-delta'));
  env.stream(prompt, chunk('继续思考', 'attempt', 'reasoning-delta'));
  env.stream(prompt, reasoningEnd(0));
  env.stream(prompt, chunk('完成'));
  env.complete(prompt, '完成');
  await until(() => env.deliveries.some(({ type }) => type === 'delta'));
  await setImmediate();
  await env.tick();
  assert.equal(env.deliveries.length, 4);
  assert.deepEqual(env.deliveries.map(({ type, data }) => [type, data]), [
    ['reasoning_start', { seqInReasoning: 0 }],
    ['reasoning_end', { seqInReasoning: 1 }],
    ['delta', { seqInReply: 0, text: '完成' }],
    ['result', { status: 'SUCCESS', content: { type: 'text', text: '完成' } }],
  ]);
});

test('流式发布失败后终止片段发送，重连仍只补发完整结果', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  await env.receive(input(1, 'A'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  env.stream(prompt, start(env.claim(prompt)));
  env.stream(prompt, chunk('第一段'));
  await until(() => env.deliveries.length === 1);
  env.setSend(false);
  env.stream(prompt, chunk('第二段'));
  await until(() => env.diagnostics.length === 1);
  env.setNetwork(false);
  env.stream(prompt, chunk('最后一段'));
  env.complete(prompt, '第一段第二段最后一段');
  await setImmediate();
  await env.tick();
  assert.deepEqual(env.attempted.map(({ data }) => data.seqInReply), [0, 1]);
  env.setSend(true);
  env.setNetwork(true);
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ type }) => type), ['delta', 'result']);
  assert.equal(env.deliveries[1].data.content.text, '第一段第二段最后一段');
});

test('模型重试时结束本次预览，最终结果以完成轮次为准', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  await env.receive(input(1, 'A'));
  await until(() => env.submitted.length === 1);
  const [prompt] = env.submitted;
  const turn = env.claim(prompt);
  env.stream(prompt, start(turn));
  env.stream(prompt, reasoningStart(0));
  env.stream(prompt, chunk('开始思考', 'attempt', 'reasoning-delta'));
  env.stream(prompt, chunk('预览'));
  await until(() => env.deliveries.some(({ type }) => type === 'delta'));
  env.stream(prompt, chunk('暂存思考', 'attempt', 'reasoning-delta'));
  env.stream(prompt, chunk('暂存文本'));
  env.stream(prompt, { type: 'end', attemptId: 'attempt', outcome: { kind: 'abandoned' } });
  env.stream(prompt, start(turn, 'retry'));
  env.stream(prompt, reasoningStart(0, 'retry'));
  env.stream(prompt, chunk('重试后的思考', 'retry', 'reasoning-delta'));
  env.stream(prompt, chunk('重试后', 'retry'));
  env.complete(prompt, '重试后的完整答复');
  await setImmediate();
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ type }) => type), ['reasoning_start', 'reasoning_end', 'delta', 'result']);
  assert.equal(env.deliveries.at(-1).data.content.text, '重试后的完整答复');
});

test('新会话取消旧会话排队项并保留其他聊天，停止命令只影响目标活动轮次', async (t) => {
  const env = await fixture(t, { bound: true, multi: true, manualClaim: true, manualCancel: true });
  await env.tick();
  await env.service.chooseWorkspace('workspace-a');
  await env.receive(input(1, 'first'));
  await until(() => env.submitted.length === 1);
  const [first] = env.submitted;
  const firstTurn = env.claim(first);
  await env.receive(input(2, 'old queue'));
  await env.receive(input(3, 'elsewhere', 'other-chat'));
  await until(() => env.submitted.length === 2);
  const other = env.submitted[1];
  assert.equal(other.requestId, requestId(3));
  const otherTurn = env.claim(other);

  await env.receive(input(4, '/new'));
  await env.receive(input(5, 'after new'));
  assert.deepEqual(env.cancelled, [first.sessionId]);
  await env.receive(input(6, '/stop'));
  assert.deepEqual(env.cancelled, [first.sessionId]);
  assert.equal(env.submitted.length, 2);
  assert.equal(env.created.length, 2);
  await env.receive(input(7, '/stop', 'other-chat'));
  assert.deepEqual(env.cancelled, [first.sessionId, other.sessionId]);
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ seq }) => seq), [2]);
  const stopped = { kind: 'aborted', reason: { kind: 'user' } };
  env.emit(first.sessionId, 'turn/end', { turn: firstTurn, reason: stopped });
  env.emit(other.sessionId, 'turn/end', { turn: otherTurn, reason: stopped });

  await until(() => env.submitted.length === 3);
  const next = env.submitted[2];
  assert.equal(next.sessionId, 'session-xiaoyuan-' + requestId(4));
  assert.equal(next.requestId, requestId(5));
  const nextTurn = env.claim(next);
  await env.service.chooseWorkspace('workspace-b');
  await env.receive(input(8, 'other project'));
  assert.equal(env.submitted.length, 3);
  env.complete(next, 'new outcome', nextTurn);
  await until(() => env.submitted.length === 4);
  assert.equal(env.created.at(-1).workspaceId, 'workspace-b');
  const moved = env.submitted[3];
  env.complete(moved, 'other project outcome', env.claim(moved));
  await setImmediate();
  await env.tick();
  const results = env.deliveries.map(({ seq, data }) => [seq, data.status]);
  assert.deepEqual(results.filter(([seq]) => seq !== 3 && seq !== 7), [
    [2, 'FAILED'], [1, 'FAILED'], [6, 'SUCCESS'], [4, 'SUCCESS'], [5, 'SUCCESS'], [8, 'SUCCESS'],
  ]);
  assert.deepEqual(results.filter(([seq]) => seq === 3 || seq === 7), [[3, 'FAILED'], [7, 'SUCCESS']]);
  const newResult = env.deliveries.find(({ requestId: id }) => id === requestId(4));
  const stopResult = env.deliveries.find(({ requestId: id }) => id === requestId(7));
  assert.deepEqual(newResult?.data, { status: 'SUCCESS', content: { type: 'text', text: '已开启新会话' } });
  assert.deepEqual(stopResult?.data, { status: 'SUCCESS', content: { type: 'text', text: '已停止当前任务' } });
  assert.match(env.deliveries[0].data.error.message, /排队任务已取消/u);
  assert.equal(env.calls.filter((call) => call.method === 'POST').length, 0);

  await env.receive(input(4, '/new'));
  await env.receive(input(7, '/stop', 'other-chat'));
  await env.tick();
  assert.deepEqual(env.deliveries.slice(-2), [newResult, stopResult]);
  assert.equal(env.created.length, 4);
  assert.deepEqual(env.cancelled, [first.sessionId, other.sessionId]);
});

test('不支持的命令立即回传失败，重投复用原结果且不创建会话', async (t) => {
  const env = await fixture(t, { bound: true });
  await env.tick();
  const plan = input(1, '/plan');
  await env.receive(plan);
  await env.receive(input(2, '/plan 整理本周进度'));
  await env.receive(input(3, '  /other-command  '));
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ type, requestId, seq }) => [type, requestId, seq]), [
    ['result', requestId(1), 1], ['result', requestId(2), 2], ['result', requestId(3), 3],
  ]);
  for (const { data } of env.deliveries) {
    assert.deepEqual(data, {
      status: 'FAILED',
      error: { code: 'UNSUPPORTED_COMMAND', message: '暂不支持该命令，请直接描述你想完成的任务。' },
    });
  }

  await env.receive(plan);
  await env.tick();
  assert.deepEqual(env.deliveries.slice(3), [env.deliveries[0]]);
  assert.deepEqual(env.created, []);
  assert.deepEqual(env.submitted, []);
});

test('不支持的命令不等待或打断当前任务，也不改变排队顺序', async (t) => {
  const env = await fixture(t, { bound: true });
  await env.tick();
  await env.receive(input(1, '当前任务'));
  await until(() => env.submitted.length === 1);
  await env.receive(input(2, '排队任务'));
  await env.receive(input(3, '/stop now'));
  await env.receive(input(4, '/plan 制定计划\n分两步执行'));
  await until(() => env.deliveries.length === 2);
  assert.deepEqual(env.deliveries.map(({ seq, data }) => [seq, data.error?.code]), [
    [3, 'UNSUPPORTED_COMMAND'], [4, 'UNSUPPORTED_COMMAND'],
  ]);
  assert.deepEqual(env.cancelled, []);
  assert.equal(env.submitted.length, 1);

  env.complete(env.submitted[0], '当前任务完成');
  await until(() => env.submitted.length === 2);
  assert.equal(env.submitted[1].requestId, requestId(2));
  assert.equal(env.submitted[1].sessionId, env.submitted[0].sessionId);
  env.complete(env.submitted[1], '排队任务完成');
  await until(() => env.deliveries.length === 4);
  assert.deepEqual(env.deliveries.slice(2).map(({ seq, data }) => [seq, data.status]), [[1, 'SUCCESS'], [2, 'SUCCESS']]);
});

test('不支持的命令回包发送失败，重启后原样补发', async (t) => {
  const env = await fixture(t, { bound: true });
  await env.tick();
  env.setSend(false);
  await env.receive(input(1, '/plan'));
  await until(() => env.attempted.length === 1);
  assert.equal(env.attempted[0].data.error.code, 'UNSUPPORTED_COMMAND');
  assert.deepEqual(env.deliveries, []);

  env.setSend(true);
  await env.restart();
  await env.tick();
  assert.deepEqual(env.deliveries, [env.attempted[0]]);
  assert.deepEqual(env.submitted, []);
});

test('会话指令对无活动任务、不可用工作区和过期输入回传失败', async (t) => {
  const env = await fixture(t, { bound: true, multi: true });
  await env.tick();
  await env.receive(input(1, '/stop'));
  await env.receive(input(2, '/new'));
  await env.receive(input(3, '/new', 'chat', {
    data: { content: { type: 'text', text: '/new' }, deadlineAt: 1 },
  }));
  await env.service.chooseWorkspace('workspace-a');
  env.setWorkspaceAvailable('workspace-a', false);
  await env.receive(input(4, '/new'));
  await until(() => env.deliveries.length === 4);
  await env.receive(input(5, '/plan', 'chat', {
    data: { content: { type: 'text', text: '/plan' }, deadlineAt: 1 },
  }));
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ seq, data }) => [seq, data.status, data.error?.message]), [
    [1, 'FAILED', '当前聊天没有可停止的任务'],
    [2, 'FAILED', '所选工作区不可用'],
    [3, 'FAILED', '任务已超过处理期限'],
    [4, 'FAILED', '所选工作区不可用'],
    [5, 'FAILED', '任务已超过处理期限'],
  ]);
  assert.deepEqual(env.created, []);
  assert.deepEqual(env.cancelled, []);
});

test('新会话创建结果不明时，核对原生会话后回传命令结果', async (t) => {
  const env = await fixture(t, { bound: true, failNewAcknowledgement: true });
  const command = input(1, '/new');
  await env.tick();
  await env.receive(command);
  await until(() => env.diagnostics.length === 1);
  await env.tick();
  assert.equal((await env.service.view()).code, 'OUTCOME_UNKNOWN');
  assert.deepEqual(env.deliveries, []);

  assert.equal((await env.service.review()).online, true);
  await env.tick();
  assert.equal(env.deliveries[0]?.requestId, command.requestId);
  assert.deepEqual(env.deliveries[0]?.data, { status: 'SUCCESS', content: { type: 'text', text: '已开启新会话' } });
  await env.receive(input(2, '进入核对后的新会话'));
  await until(() => env.submitted.length === 1);
  assert.equal(env.submitted[0].sessionId, env.created[0].id);
  assert.equal(env.created.length, 1);
  env.complete(env.submitted[0], '已完成');
});

test('超过服务端等待期限的旧控制命令不影响当前任务', async (t) => {
  const env = await fixture(t, { bound: true });
  await env.tick();
  await env.receive(input(1, 'current'));
  await until(() => env.submitted.length === 1);
  await env.receive(input(2, '/stop', 'chat', {
    data: { content: { type: 'text', text: '/stop' }, deadlineAt: 1 },
  }));
  assert.deepEqual(env.cancelled, []);
  env.complete(env.submitted[0], '继续完成');
  await setImmediate();
  await env.tick();
  assert.deepEqual(env.deliveries.map(({ seq, data }) => [seq, data.status]), [[2, 'FAILED'], [1, 'SUCCESS']]);
});

test('桌面同会话的输出与取消目标隔离', async (t) => {
  const env = await fixture(t, { bound: true, manualClaim: true });
  await env.tick();
  await env.receive(input(1, '手机问题'));
  await until(() => env.submitted.length === 1);
  const prompt = env.submitted[0];
  const desktop = env.claim(prompt, 'desktop-request');
  await env.receive(input(2, '/stop'));
  env.complete(prompt, '桌面内容', desktop);
  assert.deepEqual(env.cancelled, []);
  await env.tick();
  assert.deepEqual(env.deliveries, []);
  env.claim(prompt);
  await until(() => env.cancelled.length === 1);
  await env.tick();
  assert.equal(env.deliveries[0].seq, 1);
  assert.equal(env.deliveries[0].data.status, 'FAILED');
});

test('掉线后原样补发已落库的回包，已排队任务继续', async (t) => {
  const env = await fixture(t, { bound: true });
  await env.tick();
  await env.receive(input(1, 'A'));
  await env.receive(input(2, 'B'));
  await until(() => env.submitted.length === 1);
  env.setNetwork(false);
  env.complete(env.submitted[0], '稳定答复');
  await setImmediate();
  await env.tick();
  assert.equal(env.submitted.length, 1);
  assert.equal(env.deliveries.length, 0);
  env.setNetwork(true);
  env.setSend(false);
  await env.tick();
  assert.equal(env.attempted.length, 1);
  env.setSend(true);
  await env.tick();
  assert.deepEqual(env.deliveries[0], env.attempted[0]);
  await until(() => env.submitted.length === 2);
  env.complete(env.submitted[1], 'B 的结果');
});

test('重启丢弃未结算交办，重绑后继续接收新消息并抑制原请求重投', async (t) => {
  const env = await fixture(t, { bound: true, manualCancel: true });
  await env.tick();
  const interrupted = input(1, '正在执行');
  await env.receive(interrupted);
  await env.receive(input(2, '尚未执行'));
  await until(() => env.submitted.length === 1);
  await env.receive(input(4, '/stop'));
  await env.restart();
  await env.tick();
  assert.equal((await env.service.view()).online, true);
  assert.equal(env.heartbeats.at(-1).data.ready, true);
  assert.equal(env.deliveries.length, 2);
  assert.equal(env.deliveries[0].seq, 2);
  assert.match(env.deliveries[0].data.error.message, /已重启/u);
  assert.equal(env.deliveries[1].requestId, requestId(4));
  assert.deepEqual(env.deliveries[1].data, { status: 'FAILED', error: { message: '原任务已结束' } });

  const unbound = await env.service.revoke();
  assert.equal(unbound.bound, false);
  assert.equal(unbound.code, undefined);
  assert.ok((await env.service.begin()).pairing);
  env.confirm();
  await env.tick();
  assert.equal((await env.service.view()).online, true);
  assert.equal(env.heartbeats.at(-1).data.ready, true);
  await env.receive(interrupted);
  await env.receive(input(5, '重绑后的交办'));
  await until(() => env.submitted.length === 2);
  assert.equal(env.submitted[1].requestId, requestId(5));
  env.complete(env.submitted[1], '重绑后的答复');
  await until(async () => { await env.tick(); return env.deliveries.length === 3; });
  assert.equal(env.deliveries[2].data.content.text, '重绑后的答复');
});

test('退出身份后无法继续派发或读取绑定二维码', async (t) => {
  const env = await fixture(t);
  await env.tick();
  await env.service.begin();
  env.signOut();
  const signedOut = await env.service.view();
  assert.equal(signedOut.pairing, undefined);
  assert.equal(signedOut.userId, undefined);
  assert.equal(signedOut.botId, undefined);
  await assert.rejects(env.service.begin(), { code: 'SIGN_IN_REQUIRED' });
  assert.equal(env.calls.filter((call) => call.method === 'POST').length, 1);
});

test('切换账号后重查各自的 Topic 和队列，旧账号回包只在它登录时补发', async (t) => {
  const env = await fixture(t, { bound: true });
  await env.tick();
  const previous = await env.service.view();
  assert.equal(previous.userId, USER);
  await env.receive(input(1, '账号 A 交办'));
  await until(() => env.submitted.length === 1);
  env.setSend(false);
  env.complete(env.submitted[0], '来自账号 A');
  await setImmediate();
  await env.tick();
  assert.equal(env.deliveries.length, 0);

  env.setAccount('000008', 'other-subject');
  const switching = await env.service.view();
  assert.equal(switching.bound, false);
  assert.equal(switching.userId, undefined);
  assert.equal(switching.botId, undefined);
  env.setSend(true);
  await env.tick();
  assert.equal(env.calls.at(-1).params.userId, '000008');
  const current = await env.service.view();
  assert.equal(current.online, true);
  assert.equal(current.userId, '000008');
  assert.equal(current.botId, previous.botId);
  assert.equal(env.deliveries.length, 0);
  await env.receive(input(1, '账号 B 交办'));
  await until(() => env.submitted.length === 2);
  assert.notEqual(env.submitted[0].sessionId, env.submitted[1].sessionId);
  env.complete(env.submitted[1], '来自账号 B');
  await setImmediate();
  await env.tick();
  assert.deepEqual(env.deliveries.map((reply) => reply.userId), ['000008']);

  env.setAccount(USER, 'test-subject');
  await env.tick();
  assert.deepEqual(env.deliveries.map((reply) => [reply.userId, reply.data.content.text]), [
    ['000008', '来自账号 B'], [USER, '来自账号 A'],
  ]);
});

test('SQLite 存储事务回退、错误密钥和未知版本均拒绝写入', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'xiaoyuan-store-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'channel.sqlite');
  const key = Buffer.alloc(32, 7);
  const store = openStore(path, key);
  const request = decodeInput(bytes(input(1, '原文')), { userId: USER, botId: BOT });
  assert.throws(() => store.atomic(() => {
    store.add(request, 'workspace-a', 'task');
    throw new Error('simulated rollback');
  }), /simulated rollback/u);
  assert.equal(store.lookup(request.requestId), undefined);
  store.close();
  assert.throws(() => openStore(path, Buffer.alloc(32, 8)));
  const reopened = openStore(path, key);
  assert.equal(reopened.lookup(request.requestId), undefined);
  reopened.close();
  const laterVersion = new DatabaseSync(path);
  laterVersion.exec('PRAGMA user_version = 3');
  laterVersion.close();
  assert.throws(() => openStore(path, key), { code: 'STORE_UNAVAILABLE' });
});

test('SQLite v1 升级保留已加密的回包、会话映射与已知提问序号', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'xiaoyuan-store-migration-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'channel.sqlite');
  const key = Buffer.alloc(32, 5);
  const binding = { userId: USER, botId: BOT };
  const request = decodeInput(bytes(input(20, '旧版交办')), binding);
  const original = openStore(path, key);
  original.atomic(() => {
    original.setSession('workspace-a', 'chat', 'old-session');
    original.add(request, 'workspace-a', 'task');
    original.finish(request.requestId, { type: 'result', data: '旧版结果' });
  });
  original.close();
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    ALTER TABLE outbox RENAME TO future_outbox;
    CREATE TABLE outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE REFERENCES requests(request_id)) STRICT;
    INSERT INTO outbox SELECT id, request_id FROM future_outbox;
    DROP TABLE future_outbox;
    PRAGMA user_version = 1;
  `);
  legacy.close();
  const migrated = openStore(path, key);
  assert.equal(migrated.lastSequence('chat'), 20);
  assert.equal(migrated.findConversation('old-session').conversationId, 'chat');
  const frame = migrated.nextResult();
  assert.deepEqual(JSON.parse(frame.bytes), { type: 'result', data: '旧版结果' });
  migrated.sent(frame.id);
  migrated.retry(request.requestId);
  assert.deepEqual(migrated.nextResult().bytes, frame.bytes);
  migrated.close();
});

test('DSH 0.4 工作区环境主目录解析：支持多目录主目录切换，缺失环境或非目录路径返回不可用', async (t) => {
  const { createNativeRuntime } = await import('../src/dsh-runtime.mjs');
  const root = await mkdtemp(join(tmpdir(), 'xiaoyuan-env-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mainDir = join(root, 'main');
  const secondaryDir = join(root, 'secondary');
  const fileNotDir = join(root, 'not-a-dir.txt');
  await mkdir(mainDir, { recursive: true });
  await mkdir(secondaryDir, { recursive: true });
  await writeFile(fileNotDir, 'plain file');

  const envs = new Map([
    ['env-1', { id: 'env-1', resources: [{ kind: 'dir', path: mainDir }, { kind: 'dir', path: secondaryDir }] }],
    ['env-file', { id: 'env-file', resources: [{ kind: 'dir', path: fileNotDir }] }],
  ]);
  const wsList = [
    { id: 'ws-1', defaultEnvironmentId: 'env-1', title: '多目录项目', sessionIds: ['s-1'] },
    { id: 'ws-file', defaultEnvironmentId: 'env-file', title: '非目录异常项', sessionIds: [] },
    { id: 'ws-orphan', defaultEnvironmentId: 'env-missing', title: '缺失环境项', sessionIds: [] },
  ];
  const createdRequests = [];
  const runtime = createNativeRuntime({
    workspaceRegistry: {
      get: (id) => wsList.find((w) => w.id === id),
      list: () => wsList,
      archivedSessionIds: [],
      environments: {
        get: (id) => envs.get(id),
        mainDirectory: (id) => {
          const found = envs.get(id);
          if (!found) throw new Error('missing env');
          return found.resources[0].path;
        },
      },
    },
    sessionController: {
      async create(req) {
        createdRequests.push(req);
        return { sessionId: req.sessionId ?? 'created-1' };
      },
    },
    sessions: {},
    on: () => () => {},
  }, () => {});

  assert.deepEqual(runtime.workspaces(), [
    { id: 'ws-1', title: '多目录项目' },
    { id: 'ws-file', title: '非目录异常项' },
    { id: 'ws-orphan', title: '缺失环境项' },
  ]);
  assert.equal(runtime.workspacePath('ws-1'), mainDir);
  assert.equal(await runtime.isAvailable('ws-1'), true);
  assert.equal(await runtime.createSession('ws-1', 'expected-s1'), 'expected-s1');
  assert.deepEqual(createdRequests, [{ workspaceId: 'ws-1', sessionId: 'expected-s1' }]);

  // 切换主目录后 workspacePath 立即跟随 environments.mainDirectory
  envs.set('env-1', { id: 'env-1', resources: [{ kind: 'dir', path: secondaryDir }, { kind: 'dir', path: mainDir }] });
  assert.equal(runtime.workspacePath('ws-1'), secondaryDir);
  assert.equal(await runtime.isAvailable('ws-1'), true);

  // 非目录普通文件、缺失环境与未知 workspace 均判定不可用并抛出 WORKSPACE_UNAVAILABLE
  for (const badId of ['ws-file', 'ws-orphan', 'ws-unknown']) {
    assert.equal(await runtime.isAvailable(badId), false, badId);
    await assert.rejects(() => runtime.createSession(badId), { code: 'WORKSPACE_UNAVAILABLE' });
  }
});
