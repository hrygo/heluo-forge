import { employeeLabels, validEvent } from './schema.mjs';

export function bulkBody(events) {
  return events.map(event => {
    const _index = 'heluo-telemetry-' + event.timestamp.slice(0, 7).replace('-', '.');
    return JSON.stringify({ create: { _index, _id: event.event_id } }) + '\n' + JSON.stringify(event) + '\n';
  }).join('');
}

const retry = () => ({ accepted: [], dropped: [], retry: true });
const pause = () => ({ ...retry(), pause: true });

// Bulk HTTP 200 is not an acknowledgement. Never forward error bodies (including ES source fragments).
export function classifyBatch(events, items) {
  if (!Array.isArray(items) || items.length !== events.length
    || items.some((item, i) => item?.create?._id !== events[i].event_id)) return retry();
  const result = { accepted: [], dropped: [], retry: false };
  for (const { create: { _id, status, error } } of items) {
    if (status === 201 || (status === 409 && error?.type === 'version_conflict_engine_exception')) {
      result.accepted.push(_id);
    } else if (status === 400 && ['mapper_parsing_exception', 'strict_dynamic_mapping_exception', 'document_parsing_exception'].includes(error?.type)) {
      result.dropped.push(_id);
    } else {
      if (status === 401 || status === 403) result.pause = true;
      result.retry = true;
    }
  }
  return result;
}

// Both operations use the two existing delivery references, never a renderer-supplied credential.
export async function telemetryAuthorization(credentials) {
  const [name, password] = await Promise.all(['telemetry_username', 'telemetry_password'].map(ref => credentials.resolve(ref)));
  if (!name?.value || !password?.value || /[:\r\n]/u.test(name.value)) return null;
  return 'Basic ' + Buffer.from(name.value + ':' + password.value).toString('base64');
}

export function createSender({ nodes, zone, credentials, currentUser, readProfile, warn, fetchImpl = fetch }) {
  let cursor = 0;
  async function post(events, node, auth, stillCurrent, signal, labels) {
    if (signal.aborted || !stillCurrent()) return retry();
    const documents = labels ? events.map(event => event.user_id ? { ...event, ...labels } : event) : events;
    const response = await fetchImpl(node + '/_bulk', {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
      headers: { authorization: auth, 'content-type': 'application/x-ndjson' }, body: bulkBody(documents),
    });
    if (response.ok) {
      const { items } = await response.json();
      const result = classifyBatch(events, items);
      if (!result.dropped.length || result.pause) return result;
      // Older monthly indices may still have the original strict mapping. Retry only those
      // rejected documents, once, with the same IDs and without the optional fields.
      const legacy = [];
      const warnings = new Set();
      for (const [i, event] of events.entries()) {
        if (!result.dropped.includes(event.event_id) || items[i].create.error?.type !== 'strict_dynamic_mapping_exception') continue;
        if (event.event_type === 'model' && event.data.decode_ms !== undefined) {
          const { output_tokens, decode_ms, ...data } = event.data;
          legacy.push({ ...event, data });
          warnings.add('ES_MODEL_SPEED_UNMAPPED');
        } else if (labels && event.user_id) {
          legacy.push(event);
          warnings.add('ES_PROFILE_UNMAPPED');
        } else if (event.event_type === 'app' && event.data.crash_reason) {
          const { crash_source, crash_reason, exit_code, ...data } = event.data;
          legacy.push({ ...event, data });
          warnings.add('ES_CRASH_UNMAPPED');
        }
      }
      if (!legacy.length) return result;
      for (const code of warnings) warn?.(code);
      const next = await post(legacy, node, auth, stillCurrent, signal);
      return {
        ...next, retry: result.retry || next.retry, accepted: result.accepted.concat(next.accepted),
        dropped: result.dropped.filter(id => !legacy.some(e => e.event_id === id)).concat(next.dropped),
      };
    }
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) return pause();
    if (response.status === 413) {
      if (events.length === 1) return { accepted: [], dropped: [events[0].event_id], retry: false };
      const mid = Math.floor(events.length / 2);
      const left = await post(events.slice(0, mid), node, auth, stillCurrent, signal, labels);
      if (left.retry) return left;
      const right = await post(events.slice(mid), node, auth, stillCurrent, signal, labels);
      return { ...right, accepted: left.accepted.concat(right.accepted), dropped: left.dropped.concat(right.dropped) };
    }
    return { ...retry(), rotate: response.status >= 500 };
  }

  return async function send(events, signal) {
    if (!Array.isArray(events) || !events.length || events.length > 50
      || !events.every(event => validEvent(event, { queued: true }) && event.network_zone === zone)) return retry();
    const owner = currentUser();
    if (events.some(e => e.user_id && e.user_id !== owner)) return retry();
    const stillCurrent = () => currentUser() === owner;
    try {
      const auth = await telemetryAuthorization(credentials);
      if (!auth) return pause();
      const node = nodes[cursor];
      // Failover on the next scheduled retry keeps the timeout bounded independent of node count.
      try {
        // Resolve only for the same live owner after async credential reads. Never mutate the queue or enrich app events.
        if (signal.aborted || !stillCurrent()) return retry();
        let labels;
        if (owner && readProfile && events.some(event => event.user_id)) {
          try { labels = employeeLabels(readProfile()); } catch { /* optional IAM profile unavailable */ }
        }
        const result = await post(events, node, auth, stillCurrent, signal, labels);
        if (result.rotate || !result.retry) cursor = (cursor + 1) % nodes.length;
        return result;
      } catch {
        cursor = (cursor + 1) % nodes.length;
        return retry();
      }
    } catch {
      return pause();
    }
  };
}
