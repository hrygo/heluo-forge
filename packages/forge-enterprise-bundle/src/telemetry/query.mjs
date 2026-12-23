// A single, fixed aggregation built in the Host;
// neither an index name nor a user selector comes from the renderer.
import { modelName, user } from './schema.mjs';

const day = 86400000;
const offset = 8 * 3600000;
const windows = { today: 1, last7Days: 7, last30Days: 30 };
const term = (field, value) => ({ term: { [field]: value } });
const sum = field => ({ sum: { field: 'data.' + field } });
const avg = field => ({ avg: { field: 'data.' + field } });
const filter = (...conditions) => ({ filter: { bool: { filter: conditions } } });
const exactFields = ['user_id', 'event_type', 'data.outcome', 'data.task_type', 'data.model_id',
  'data.action', 'data.feature_type', 'data.feature_id', 'data.skill_name'];

export function capabilitiesPath(now) {
  const names = exactFields.flatMap(name => [name, name + '.keyword']).join(',');
  return periods(now).indices + '/_field_caps?ignore_unavailable=true&allow_no_indices=false&fields=' + names;
}

// A dynamically mapped text field is unsuitable even for the account filter.
// Fail closed on conflicts rather than matching analyzed tokens or silently omitting months.
export function exactFieldsFor({ fields }) {
  if (!fields?.user_id) throw new Error('STATS_MAPPING');
  const aliases = new Map();
  const usable = info => info?.searchable === true && info.aggregatable === true;
  for (const name of exactFields) {
    const spec = fields[name];
    if (!spec) continue;
    if (Object.keys(spec).length !== 1) throw new Error('STATS_MAPPING');
    if (spec.text && usable(fields[name + '.keyword']?.keyword)) aliases.set(name, name + '.keyword');
    else if (!usable(spec.keyword ?? spec.constant_keyword)) throw new Error('STATS_MAPPING');
  }
  return name => aliases.get(name) ?? name;
}

function periods(now) {
  const today = Math.floor((now + offset) / day) * day - offset;
  const ranges = Object.fromEntries(Object.entries(windows).map(([key, days]) => [
    key, { range: { timestamp: { gte: today - (days - 1) * day, lte: now } } },
  ]));
  // Beijing midnight can fall in the previous UTC month, even on March 1.
  const months = [];
  const month = new Date(ranges.last30Days.range.timestamp.gte);
  month.setUTCDate(1);
  month.setUTCHours(0, 0, 0, 0);
  for (; month.getTime() <= now; month.setUTCMonth(month.getUTCMonth() + 1)) {
    months.push('heluo-telemetry-' + month.toISOString().slice(0, 7).replace('-', '.'));
  }
  return { indices: '/' + months.join(','), ranges };
}

export function summaryRequest(owner, now, field = name => name) {
  if (!user(owner)) throw new TypeError('STATS_OWNER');
  const { indices, ranges } = periods(now);
  const type = name => term(field('event_type'), name);
  const outcome = name => term(field('data.outcome'), name);
  const use = (feature, actions, metrics) => ({
    ...filter(type('usage'), term(field('data.feature_type'), feature), { terms: { [field('data.action')]: actions } },
      { range: { 'data.count': { gt: 0 } } }),
    aggs: { calls: sum('count'), ...metrics },
  });
  const aggs = {
    conversation: {
      ...filter(type('conversation')),
      aggs: { sessions: sum('session_created_count'), messages: sum('user_message_count') },
    },
    turns: {
      ...filter(type('task'), term(field('data.task_type'), 'turn')),
      aggs: {
        completed: { ...filter(outcome('completed')), aggs: { duration: avg('duration_ms'), total: sum('duration_ms') } },
        cancelled: filter(outcome('cancelled')),
      },
    },
    tools: use('tool', ['call']), experts: use('business', ['delegate']),
    skills: use('skill', ['explicit', 'auto'], {
      kinds: { cardinality: { field: field('data.skill_name') } },
      legacy: {
        filter: { bool: { must_not: { exists: { field: field('data.skill_name') } } } },
        aggs: { kinds: { cardinality: { field: field('data.feature_id') } } },
      },
    }),
    models: {
      ...filter(type('model')),
      aggs: {
        names: {
          terms: { field: field('data.model_id'), size: 1024 },
          aggs: {
            successful: {
              ...filter(outcome('success')),
              aggs: {
                response: { stats: { field: 'data.first_response_ms' } },
                speed: {
                  ...filter({ range: { 'data.output_tokens': { gt: 0 } } }, { range: { 'data.decode_ms': { gt: 0 } } }),
                  aggs: { tokens: sum('output_tokens'), ms: sum('decode_ms') },
                },
              },
            },
            failed: filter(outcome('failed')),
          },
        },
      },
    },
  };
  return {
    path: indices + '/_search?allow_partial_search_results=false&ignore_unavailable=true&allow_no_indices=false',
    body: {
      size: 0, track_total_hits: false,
      query: { bool: { filter: [
        term(field('user_id'), owner), term('schema_version', 1), ranges.last30Days,
        { terms: { [field('event_type')]: ['conversation', 'model', 'task', 'usage'] } },
      ] } },
      aggs: { periods: { filters: { filters: ranges }, aggs } },
    },
  };
}

function count(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error('STATS_INVALID');
  return n;
}

function duration(value) {
  if (value === null) return null;
  if (!Number.isFinite(value) || value < 0) throw new Error('STATS_INVALID');
  return Math.round(value);
}

function modelRows(models) {
  const names = new Map();
  if (models.names.sum_other_doc_count !== 0) throw new Error('STATS_INCOMPLETE');
  for (const bucket of models.names.buckets) {
    // Do not expose old per-installation hashes. Weight the combined latency
    // by actual samples, as not every successful call supplies a first token.
    const id = modelName(bucket.key) ? bucket.key : null;
    const row = names.get(id) ?? { id, calls: 0, successful: 0, failed: 0, samples: 0, total: 0, tokens: 0, decodeMs: 0 };
    const { response, speed } = bucket.successful;
    row.calls += count(bucket.doc_count);
    row.successful += count(bucket.successful.doc_count);
    row.failed += count(bucket.failed.doc_count);
    row.samples += count(response.count);
    row.total += count(response.sum);
    row.tokens += count(speed.tokens.value);
    row.decodeMs += count(speed.ms.value);
    names.set(id, row);
  }
  const list = [...names.values()].map(({ samples, total, tokens, decodeMs, ...row }) => ({
    ...row, firstResponseMs: samples ? duration(total / samples) : null,
    outputTokensPerSecond: decodeMs ? tokens / (decodeMs / 1000) : null,
  })).sort((a, b) => b.calls - a.calls);
  if (list.reduce((n, item) => n + item.calls, 0) !== models.doc_count) throw new Error('STATS_INVALID');
  return list;
}

function project(row) {
  const { conversation, turns, models } = row;
  return {
    empty: count(row.doc_count) === 0,
    overview: {
      sessions: count(conversation.sessions.value), messages: count(conversation.messages.value),
      processingMs: count(turns.completed.total.value), skillKinds: count(row.skills.kinds.value) + count(row.skills.legacy.kinds.value),
    },
    tasks: {
      turns: count(turns.doc_count), completed: count(turns.completed.doc_count),
      cancelled: count(turns.cancelled.doc_count), durationMs: duration(turns.completed.duration.value),
    },
    usage: { tools: count(row.tools.calls.value), skills: count(row.skills.calls.value), experts: count(row.experts.calls.value) },
    models: modelRows(models),
  };
}

export async function querySummary(search, owner, signal, now = Date.now(), field) {
  const { path, body } = summaryRequest(owner, now, field);
  const result = await search(path, body, signal);
  if (result?.timed_out !== false || result._shards?.failed !== 0 || !result._shards.successful) throw new Error('STATS_INCOMPLETE');
  const buckets = result.aggregations.periods.buckets;
  const summary = { updatedAt: new Date(now).toISOString() };
  for (const key of Object.keys(windows)) summary[key] = project(buckets[key]);
  return summary;
}
