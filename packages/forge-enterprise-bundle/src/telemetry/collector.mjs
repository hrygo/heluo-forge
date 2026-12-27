import { createHash, createHmac } from 'node:crypto';
import { catalogSkill, known, modelName, validData } from './schema.mjs';

export function employee(iam, now = Date.now()) {
  try {
    const session = iam.getSession();
    const { issuer, subject } = session.principal ?? {};
    const expires = typeof session.accessExpiresAt === 'number' ? session.accessExpiresAt : Date.parse(session.accessExpiresAt);
    if (session.signedIn !== true || session.status !== 'ready' || !(expires > now)
      || typeof issuer !== 'string' || !issuer.trim() || typeof subject !== 'string' || !subject.trim()) return null;
    return createHash('sha256').update(JSON.stringify(['heluo-telemetry-v1', issuer, subject])).digest('hex');
  } catch { return null; }
}

export function privateId(key, type, value) {
  if (typeof value !== 'string' || value === '') return undefined;
  if (type !== 'skill' && known(value)) return value;
  const hash = createHmac('sha256', key).update(JSON.stringify([type, value])).digest('hex');
  return (type === 'skill' ? 'private:' : 'custom:') + hash.slice(0, 16);
}

const outcomes = new Map([
  ['completed', 'completed'], ['succeeded', 'completed'], ['success', 'completed'],
  ['killed', 'cancelled'], ['failed', 'failed'], ['error', 'failed'], ['blocked', 'blocked'], ['max-tokens', 'truncated'],
  ['cancelled', 'cancelled'], ['canceled', 'cancelled'], ['aborted', 'cancelled'], ['interrupted', 'interrupted'],
]);
const root = session => session?.header?.origin !== 'subagent';
const toolPlugins = [
  ['forge_devops_', 'devops'], ['forge_gitee_', 'gitee'], ['skills_', 'skills-manager'],
  ['forge_experts.', 'experts'], ['market_', 'market'],
];
const hour = 3600000;
export const beijingDay = at => Math.floor((at + 8 * hour) / 86400000) * 86400000 - 8 * hour;

// Only live Host events. Identifiers used to correlate a turn or job never leave this process.
export function collect(ctx, { currentUser, key, submit, refresh, resolveSkill, clock = () => performance.now(), now = Date.now }) {
  const stops = [];
  const counts = new Map();
  const running = new Map();
  const turns = new Map();
  let tools = new WeakMap();
  const daily = new Set();
  const hourly = new Set();
  let owner, day, hourStart, increments = 0;
  let closed = false;
  // The desktop supplies the installation key only after it has verified the
  // package. No counters or in-flight observations cross that boundary.
  function connect(destination) {
    if (closed) return;
    if (submit && key === destination.key && submit === destination.submit) return;
    key = destination.key;
    submit = destination.submit;
    owner = undefined;
  }
  function identity() {
    if (closed) return null;
    const next = currentUser();
    if (next !== owner) {
      counts.clear();
      increments = 0;
      turns.clear();
      running.clear();
      tools = new WeakMap();
      daily.clear();
      hourly.clear();
      owner = next;
    }
    return next;
  }
  function emit(event_type, data, event_id, timestamp) {
    if (submit && owner && owner === currentUser() && validData(event_type, data)) {
      submit([{ event_type, data, user_id: owner, event_id, timestamp }]);
    }
  }
  function flush(urgent = false) {
    if (!identity()) return;
    const rows = [...counts.values()];
    counts.clear();
    increments = 0;
    if (rows.length) submit(rows, undefined, urgent);
  }
  function increment(type, group, delta, at = now()) {
    if (!submit || !owner) return;
    const time = new Date(at).toISOString();
    const index = JSON.stringify([type, time.slice(0, 13), group]);
    let row = counts.get(index);
    if (!row) {
      row = { event_type: type, user_id: owner, timestamp: time, data: { ...group } };
      counts.set(index, row);
    }
    for (const [name, n] of Object.entries(delta)) row.data[name] = (row.data[name] ?? 0) + n;
    if (++increments >= 50) flush(true);
  }
  const message = (field, at) => increment('conversation', {}, { [field]: 1 }, at);
  function markSession(seen, start, field, session, session_key) {
    if (seen.has(session)) return;
    seen.add(session);
    // A restart must target the same document AND UTC monthly index, even at 08:00 in Beijing.
    const hash = createHmac('sha256', key).update(JSON.stringify([field, start, owner, session])).digest('hex');
    const id = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
    emit('conversation', { [field]: 1, session_key }, id, new Date(start).toISOString());
  }
  function usage(type, name, action, failed = false) {
    if (!submit) return;
    const skill = type === 'skill' ? resolveSkill?.(owner, name) ?? catalogSkill('unknown', name) : undefined;
    const feature_id = skill?.skill_id ?? privateId(key, type, name);
    if (feature_id) increment('usage', {
      feature_type: type, feature_id, action, ...(skill && { skill_name: skill.skill_name }),
    }, { count: 1, failure_count: Number(failed) });
    const plugin = skill?.plugin ?? (skill?.skill_id.startsWith('egm:') ? '@heluo/forge-plugin-egm' : undefined);
    if (plugin) usage('plugin', plugin, action);
  }
  function reportMetric(row) {
    if (!identity() || !validData('usage', row) || row.skill_name !== undefined) return;
    const { count, failure_count = 0, ...group } = row;
    increment('usage', group, { count, failure_count });
  }
  function begin(type, id) {
    if (id != null && running.size < 2048) running.set(type + ':' + id, clock());
  }
  function finish(task_type, id, status) {
    const k = task_type + ':' + id;
    const start = running.get(k);
    if (start === undefined) return;
    running.delete(k);
    emit('task', { task_type, duration_ms: Math.round(clock() - start), outcome: outcomes.get(status) ?? 'unknown' });
  }
  function on(name, handler) {
    const stop = ctx.on(name, (...args) => {
      try { if (identity()) handler(...args); } catch { /* optional observer; never abort a turn */ }
    });
    if (typeof stop === 'function') stops.push(stop);
  }
  on('session/created', session => {
    if (root(session) && !session.header?.isSeeded && session.seq === 0) message('session_created_count');
  });
  on('agent/inbox/inserted', ({ agent, message: item }) => {
    if (!root(agent.session) || item.source?.kind !== 'user') return;
    const at = now();
    message('user_message_count', at);
    const session = agent.session?.id;
    if (!submit || typeof session !== 'string' || !session) return;
    const today = beijingDay(at);
    const currentHour = Math.floor(at / hour) * hour;
    if (day !== today) { day = today; daily.clear(); }
    if (hourStart !== currentHour) { hourStart = currentHour; hourly.clear(); }
    if (daily.has(session) && hourly.has(session)) return;
    // Keep the reporting key independent of time and device. Event IDs still distinguish time buckets.
    const sessionKey = createHash('sha256').update(JSON.stringify(['heluo-session-v1', owner, session])).digest('hex');
    markSession(daily, today, 'active_session_count', session, sessionKey);
    markSession(hourly, currentHour, 'hourly_active_session_count', session, sessionKey);
  });
  on('session/disposed', session => { turns.delete(session); });
  on('session/event', (session, event) => {
    const data = event.data;
    const turn = turns.get(session);
    switch (event.type) {
      case 'turn/start':
        turns.set(session, { number: data.turn, at: clock(), steps: 0, tools: 0, reply: false });
        break;
      case 'user/message':
        if (data.source?.kind === 'skill-invocation') usage('skill', data.source.name, 'explicit');
        break;
      case 'job/registered': begin('background_job', data.jobId); break;
      case 'job/settled': finish('background_job', data.jobId, data.status); break;
      default:
        if (!turn || turn.number !== data.turn) return;
        if (event.type === 'step/start') { turn.steps++; turn.reply = false; }
        if (event.type === 'tool/call') turn.tools++;
        if (event.type === 'assistant/message') {
          turn.reply = !data.interrupted && data.message?.content?.some(block => block.type === 'text');
        }
        if (event.type === 'turn/end') {
          turns.delete(session);
          const outcome = outcomes.get(data.reason?.kind) ?? 'unknown';
          if (root(session) && turn.reply && outcome === 'completed') message('assistant_reply_count');
          emit('task', {
            task_type: root(session) ? 'turn' : 'subagent', duration_ms: Math.round(clock() - turn.at),
            step_count: turn.steps, tool_call_count: turn.tools, outcome,
          });
        }
    }
  });
  on('workflow/start', info => begin('workflow', info.id));
  on('workflow/end', (info, result) => finish('workflow', info.id, result.stopReason));
  on('skills/change', refresh);
  // tools/pre-execute is a waterfall. Always continue it, including when IAM is unavailable.
  const off = ctx.on('tools/pre-execute', (exec, next) => {
    try {
      if (identity()) tools.set(exec.token ?? exec, { owner, at: clock() });
    } catch { /* no timing for this call */ }
    return next();
  });
  if (typeof off === 'function') stops.push(off);
  on('tools/result', (exec, result) => {
    const call = tools.get(exec.token ?? exec);
    tools.delete(exec.token ?? exec);
    if (!call || call.owner !== owner) return;
    usage('tool', exec.name, 'call', result.isError);
    const plugin = exec.name === 'deliver_file' ? 'xiaoyuan' : toolPlugins.find(([prefix]) => exec.name.startsWith(prefix))?.[1];
    if (plugin) usage('plugin', '@heluo/forge-plugin-' + plugin, 'call', result.isError);
    if (exec.name === 'skill' && !result.isError) usage('skill', result.value?.name, 'auto');
    if (exec.name === 'forge_experts.delegate') {
      usage('business', exec.name, 'delegate', result.isError);
      if (result.isError) emit('task', { task_type: 'expert', outcome: 'failed', duration_ms: Math.round(clock() - call.at) });
      else if (result.value?.taskId && running.size < 2048) running.set('expert:' + result.value.taskId, call.at);
    }
    if (exec.name.startsWith('forge_experts.') && !result.isError && outcomes.has(result.value?.status)) {
      finish('expert', result.value.taskId, result.value.status);
    }
  });
  on('forge-iam/model-start', bind => {
    const actor = owner;
    const connected = Boolean(submit);
    bind(row => {
      try {
        if (!connected || identity() !== actor) return;
        const model_id = modelName(row.model_id) ? row.model_id : privateId(key, 'model', row.model_id);
        emit('model', { ...row, model_id });
      } catch { /* optional observer; never abort a model call */ }
    });
  });
  return {
    reportMetric, flush, connect,
    close() {
      closed = true;
      for (const stop of stops.splice(0).reverse()) {
        try { stop(); } catch { /* optional observer; never fail disposal */ }
      }
      counts.clear();
      running.clear();
      turns.clear();
    },
  };
}
