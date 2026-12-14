import { createHash, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ExpertsError } from './errors.mjs';
import { EXPERT_TOOL_NAMES } from './tool.mjs';

export const NATIVE_SELECTION_PREFIX = '<forge-experts-selection';
const NATIVE_SELECTION_PATTERN = /^<forge-experts-selection token="([a-f0-9]{48})">\n([\s\S]*)$/u;
const nativeToolName = (name) => name.replaceAll('.', '_');

function service(ctx, name) {
  return typeof ctx?.get === 'function' ? ctx.get(name) : ctx?.[name];
}

const digest = (parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

function sessionKey(session) {
  const { createdAt, isSeeded } = session.header;
  if (isSeeded !== false || !(Number.isFinite(createdAt) || (typeof createdAt === 'string' && createdAt.trim()))) return null;
  return digest([session.id, createdAt]);
}

function identityKey(scope) {
  const parts = [scope?.instanceId, scope?.orgId, scope?.issuer, scope?.subject];
  if (parts.some((part) => typeof part !== 'string' || !part.trim())) {
    throw new ExpertsError('EXPERT_SCOPE_UNVERIFIED', 'Verified employee scope is required');
  }
  return digest(parts.map((part) => part.trim()));
}

export function encodeNativeSelection({ selectionToken, taskText }) {
  if (!/^[a-f0-9]{48}$/u.test(selectionToken ?? '') || typeof taskText !== 'string' || !taskText.trim()) {
    throw new ExpertsError('EXPERT_SELECTION_INVALID', 'Native expert submission requires a selection token and task text');
  }
  return `${NATIVE_SELECTION_PREFIX} token="${selectionToken}">\n${taskText}`;
}

function selectionFromMessage(message) {
  if (message?.role !== 'user' || message.source?.kind !== 'user'
    || (message.source.principal && message.source.principal.kind !== 'owner')) return null;
  if (!Array.isArray(message.content)) return null;
  const first = message.content[0];
  if (first?.type !== 'text' || !first.text?.startsWith(NATIVE_SELECTION_PREFIX)) return null;
  const match = NATIVE_SELECTION_PATTERN.exec(first.text);
  if (!match || message.content.length !== 1 || typeof message.id !== 'string' || !message.id) {
    throw new ExpertsError('EXPERT_SELECTION_INVALID', 'Malformed native expert submission');
  }
  return { message, selectionToken: match[1], taskText: match[2], sourceSnapshot: JSON.stringify(message.source) };
}

function nativeParameters(schema) {
  const { minLength: _minLength, minimum: _minimum, properties, items, ...supported } = schema;
  return {
    ...supported,
    ...(properties ? { properties: Object.fromEntries(Object.entries(properties)
      .map(([name, property]) => [name, nativeParameters(property)])) } : {}),
    ...(items ? { items: nativeParameters(items) } : {}),
  };
}

export function createNativeHostAdapter({ ctx, getHost, onRejected } = {}) {
  if (typeof ctx?.on !== 'function' || typeof service(ctx, 'agents')?.get !== 'function') {
    throw new ExpertsError('EXPERT_HOST_UNAVAILABLE', 'Native expert integration requires DSH events and the agent registry');
  }

  const owners = new WeakMap();
  let ownerDomain;
  async function ownerTable() {
    const storage = service(ctx, 'storageDomain');
    if (!storage?.open) return null;
    ownerDomain ??= storage.open({
      name: 'forge_experts_owners', version: 1,
      tables: { owners: { valueSchema: { parse(value) {
        if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) {
          throw new ExpertsError('EXPERT_STORAGE_UNAVAILABLE', 'Invalid expert session owner');
        }
        return value;
      } } } },
    });
    return (await ownerDomain).table('owners');
  }
  const turns = new Map();
  const executionContext = new AsyncLocalStorage();
  let host = null;
  let registered = false;
  let closed = false;

  function liveRoot(sessionId) {
    const agent = service(ctx, 'agents')?.get(sessionId);
    const session = agent?.session;
    if (!agent || agent.id !== sessionId || session?.id !== sessionId
      || session.header?.id !== sessionId || session.header?.origin === 'subagent'
      || (session.header?.delegationDepth ?? 0) !== 0) {
      throw new ExpertsError('EXPERT_SCOPE_UNVERIFIED', 'A live root DSH session is required');
    }
    return agent;
  }

  async function verifyEmployeeScope(scope) {
    const iam = service(ctx, 'iam');
    if (typeof iam?.getSession !== 'function') {
      throw new ExpertsError('EXPERT_UNAUTHENTICATED', 'Forge IAM is unavailable');
    }
    const employee = await iam.getSession();
    const principal = employee?.principal ?? employee;
    const ready = employee?.signedIn !== false
      && (employee?.state === 'ready' || (employee?.status === 'ready' && employee?.signedIn === true))
      && (employee?.status === undefined || employee.status === 'ready')
      && (employee?.state === undefined || employee.state === 'ready');
    if (!ready || principal?.issuer !== scope.issuer || principal?.subject !== scope.subject
      || (principal?.orgId && principal.orgId !== scope.orgId)) {
      throw new ExpertsError('EXPERT_UNAUTHENTICATED', 'Current IAM identity does not match session claim');
    }
  }

  async function checkSession(sessionId, scope, listing) {
    if (closed) throw new ExpertsError('EXPERT_HOST_UNAVAILABLE', 'Native expert adapter is closed');
    const agent = liveRoot(sessionId);
    const expected = identityKey(scope);
    await verifyEmployeeScope(scope);
    const session = agent.session;
    const key = sessionKey(session);
    const owner = owners.get(session) ?? (key ? (await ownerTable())?.get(key) : null);
    if (liveRoot(sessionId) !== agent || agent.session !== session || closed) {
      throw new ExpertsError('EXPERT_SCOPE_UNVERIFIED', 'DSH session changed during ownership verification');
    }
    if (!owner && !(listing && session.header.isSeeded === false)) {
      throw new ExpertsError('EXPERT_SCOPE_UNVERIFIED', 'DSH session has no verified employee owner; create a new session');
    }
    if (owner && owner !== expected) {
      throw new ExpertsError('EXPERT_SCOPE_MISMATCH', 'DSH session belongs to another employee scope');
    }
    if (scope.projectId !== undefined || agent.session.header.projectId !== undefined) {
      throw new ExpertsError('EXPERT_SCOPE_UNVERIFIED', 'Project delegation requires a verified project mapping');
    }
    return Object.freeze({ delegationScope: `org:${scope.orgId}`, ...(!owner && { readOnly: true }) });
  }

  const resolveSessionScope = (id, scope) => checkSession(id, scope, false);

  async function captureOwner({ agent, source }) {
    if (source !== 'startup' || agent.session?.header?.isSeeded !== false
      || agent.session.header.origin === 'subagent' || (agent.session.header.delegationDepth ?? 0) !== 0) return;
    try {
      if (liveRoot(agent.id) !== agent) return;
      const session = agent.session;
      const scope = await host.scope.resolveForRequest();
      await verifyEmployeeScope(scope);
      const key = sessionKey(session);
      const table = key && await ownerTable();
      if (!closed && liveRoot(agent.id) === agent && agent.session === session && !owners.has(session)) {
        const owner = identityKey(scope);
        if (table && table.get(key) != null) return;
        if (table) await table.put(key, owner);
        owners.set(session, owner);
      }
    } catch (error) {
      ctx.logger?.warn?.('[forge-experts] new session ownership could not be verified', error?.code ?? 'EXPERT_SCOPE_UNVERIFIED');
    }
  }

  function finish(agent, nativeTurn, error = null) {
    const state = turns.get(agent);
    if (!state || (nativeTurn !== undefined && state.nativeTurn !== nativeTurn)) return;
    turns.delete(agent);
    if (state.turnId) host.prestep.finalizeTurn({ turnId: state.turnId, error });
  }

  async function preStep(payload, next) {
    const { agent, turn: nativeTurn, signal } = payload;
    const picks = payload.messages.map(selectionFromMessage).filter(Boolean);
    if (picks.length === 0) return next();
    if (picks.length !== 1 || turns.has(agent) || liveRoot(agent.id) !== agent) {
      throw new ExpertsError('EXPERT_SELECTION_INVALID', 'Only one expert selection may bind a live agent turn');
    }
    const picked = picks[0];
    const state = { nativeTurn, turnId: null, session: agent.session, binding: picked };
    turns.set(agent, state);
    try {
      signal.throwIfAborted();
      const scope = await host.scope.resolveForRequest();
      await resolveSessionScope(agent.id, scope);
      const prepared = await host.prestep.prepareTurn({
        selectionToken: picked.selectionToken,
        sessionId: agent.id,
        taskText: picked.taskText,
      });
      state.turnId = prepared.turnId;
      if (!prepared.allowed || !prepared.expertBound) {
        throw new ExpertsError(prepared.code ?? 'EXPERT_SELECTION_INVALID', 'Native expert selection was rejected');
      }
      if (closed || turns.get(agent) !== state || liveRoot(agent.id) !== agent) {
        host.prestep.finalizeTurn({ turnId: prepared.turnId,
          error: new ExpertsError('EXPERT_SELECTION_INVALID', 'Native expert turn ended during preparation') });
        throw new ExpertsError('EXPERT_SELECTION_INVALID', 'Native expert turn is no longer active');
      }
      signal.throwIfAborted();
      const decision = await next();
      signal.throwIfAborted();
      if (decision.kind !== 'enter') {
        finish(agent, nativeTurn, new ExpertsError('EXPERT_SELECTION_INVALID', 'DSH rejected the selected expert step'));
        return decision;
      }
      const admitted = decision.messages.filter((message) => message.id === picked.message.id);
      if (closed || turns.get(agent) !== state || admitted.length !== 1
        || admitted[0].role !== 'user' || admitted[0].content?.length !== 1
        || admitted[0].content[0]?.type !== 'text'
        || admitted[0].content[0].text !== encodeNativeSelection(picked)
        || JSON.stringify(admitted[0].source) !== picked.sourceSnapshot) {
        throw new ExpertsError('EXPERT_SELECTION_INVALID', 'Selected user message changed before admission');
      }
      const toolInput = {
        selectionToken: picked.selectionToken,
        sessionId: agent.id,
        taskText: picked.taskText,
      };
      const instruction = {
        id: randomUUID(),
        role: 'user',
        source: { kind: 'forge-experts', form: 'instructions' },
        content: [{
          type: 'text',
          text: `The user explicitly selected an enterprise expert for this turn. Call ${nativeToolName(EXPERT_TOOL_NAMES.DELEGATE)} exactly once with these verified arguments: ${JSON.stringify(toolInput)}. Do not change the session, token, or task text. Acceptance is not completion; report the authoritative receipt and use expert status/result tools for subsequent readback.`,
        }],
      };
      return { ...decision, messages: [...decision.messages, instruction] };
    } catch (error) {
      finish(agent, nativeTurn, error);
      onRejected?.({ agent, sessionId: agent.id, nativeTurn, error, taskText: picked.taskText });
      throw error;
    }
  }

  function adaptToolDefinition(definition) {
    if (typeof definition?.handler !== 'function' || !definition.inputSchema) {
      throw new ExpertsError('EXPERT_INTERNAL_ERROR', 'Expert tool definition is incomplete');
    }
    return Object.freeze({
      name: nativeToolName(definition.name),
      description: definition.description,
      parameters: nativeParameters(definition.inputSchema),
      output: Object.freeze({
        schema: Object.freeze({ type: 'object' }),
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      }),
      async execute(args, exec) {
        if (!registered || closed || !exec?.agent || liveRoot(exec.agent.id) !== exec.agent) {
          throw new ExpertsError('EXPERT_SELECTION_INVALID', 'Expert tools require a live native agent');
        }
        exec.signal.throwIfAborted();
        const scope = await host.scope.resolveForRequest();
        await resolveSessionScope(exec.agent.id, scope);
        exec.signal.throwIfAborted();
        if (closed || liveRoot(exec.agent.id) !== exec.agent) {
          throw new ExpertsError('EXPERT_SELECTION_INVALID', 'Native expert execution is no longer active');
        }
        if (definition.name === EXPERT_TOOL_NAMES.DELEGATE) {
          const state = turns.get(exec.agent);
          if (!state?.turnId || state.session !== exec.agent.session) {
            throw new ExpertsError('EXPERT_SELECTION_INVALID', 'Expert delegation requires this agent’s bound user turn');
          }
          host.prestep.beforeToolCall({ turnId: state.turnId, toolName: definition.name, toolInput: args });
        }
        return executionContext.run(Object.freeze({ agent: exec.agent, signal: exec.signal }), () => definition.handler(args));
      },
    });
  }

  function install(expertsHost = getHost?.()) {
    if (registered || closed) throw new ExpertsError('EXPERT_HOST_UNAVAILABLE', 'Native expert adapter cannot register twice');
    if (!expertsHost?.prestep || typeof expertsHost.scope?.resolveForRequest !== 'function') {
      throw new ExpertsError('EXPERT_HOST_UNAVAILABLE', 'Native expert host ports are unavailable');
    }
    host = expertsHost;
    registered = true;
    const disposers = [];
    const dispose = () => {
      if (closed) return;
      closed = true;
      if (ownerDomain) void Promise.resolve(ownerDomain).then((domain) => domain.close?.()).catch(() => {});
      for (const stop of disposers.reverse()) stop();
      for (const [agent, state] of turns) {
        finish(agent, state.nativeTurn, new ExpertsError('EXPERT_HOST_UNAVAILABLE', 'Native expert adapter disposed'));
      }
    };
    try {
      disposers.push(ctx.on('agent/created', captureOwner));
      disposers.push(ctx.on('agent/pre-step', preStep));
      disposers.push(ctx.on('session/event', (session, event) => {
        if (event.type !== 'turn/end') return;
        for (const [agent, state] of turns) {
          if (state.session !== session) continue;
          const reason = event.data.reason;
          const error = reason?.kind === 'completed' || reason?.kind === 'max-tokens' ? null
            : new ExpertsError('EXPERT_SELECTION_INVALID', `DSH turn ended: ${reason?.kind ?? 'unknown'}`);
          finish(agent, event.data.turn, error);
        }
      }));
      disposers.push(ctx.on('agent/error', ({ agent, turn, error }) => finish(agent, turn, error)));
      disposers.push(ctx.on('agent/disposed', ({ agent }) => finish(agent, undefined,
        new ExpertsError('EXPERT_HOST_UNAVAILABLE', 'DSH agent disposed'))));
      disposers.push(ctx.on('session/disposed', (session) => {
        for (const [agent, state] of turns) {
          if (state.session === session) finish(agent, undefined,
            new ExpertsError('EXPERT_HOST_UNAVAILABLE', 'DSH session disposed'));
        }
      }));
    } catch (error) {
      dispose();
      throw error;
    }
    return dispose;
  }

  function registerTool(definition) {
    const tools = service(ctx, 'tools');
    if (typeof tools?.register !== 'function') {
      throw new ExpertsError('EXPERT_HOST_UNAVAILABLE', 'DSH tool registry is unavailable');
    }
    return tools.register(adaptToolDefinition(definition));
  }

  return Object.freeze({
    resolveSessionScope,
    resolveMentionScope: (id, scope) => checkSession(id, scope, true),
    adaptToolDefinition,
    registerTool,
    install,
    getExecutionContext: () => executionContext.getStore(),
  });
}
