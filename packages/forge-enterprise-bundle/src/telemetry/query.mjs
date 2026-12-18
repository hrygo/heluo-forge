// A single, fixed aggregation. The transport is supplied by the isolated profile;
// neither an index name nor a user selector comes from the renderer.
import { modelIds, user } from './schema.mjs';

const day = 86400000;
const offset = 8 * 3600000;
const windows = { today: 1, last7Days: 7, last30Days: 30 };
const term = (field, value) => ({ term: { [field]: value } });
const sum = field => ({ sum: { field: 'data.' + field } });
const avg = field => ({ avg: { field: 'data.' + field } });
const filter = (...conditions) => ({ filter: { bool: { filter: conditions } } });
const type = name => term('event_type', name);
const outcome = name => term('data.outcome', name);
const use = (feature, actions, metrics) => ({
  ...filter(type('usage'), term('data.feature_type', feature), { terms: { 'data.action': actions } },
    { range: { 'data.count': { gt: 0 } } }),
  aggs: { calls: sum('count'), ...metrics },
});

export function summaryRequest(owner, now) {
  if (!user(owner)) throw new TypeError('STATS_OWNER');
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
  const aggs = {
    conversation: {
      ...filter(type('conversation')),
      aggs: { sessions: sum('session_created_count'), messages: sum('user_message_count') },
    },
    turns: {
      ...filter(type('task'), term('data.task_type', 'turn')),
      aggs: {
        completed: { ...filter(outcome('completed')), aggs: { duration: avg('duration_ms'), total: sum('duration_ms') } },
        cancelled: filter(outcome('cancelled')),
      },
    },
    tools: use('tool', ['call']), experts: use('business', ['delegate']),
    // Catalog IDs are shared, private IDs are installation-specific. Only the count is returned.
    skills: use('skill', ['explicit', 'auto'], { kinds: { cardinality: { field: 'data.feature_id' } } }),
    models: {
      ...filter(type('model')),
      aggs: {
        // Fixed buckets keep every private model in one group, with exact counts
        // across shards and no private IDs in the response.
        names: {
          filters: {
            filters: Object.fromEntries(modelIds.map(id => [id, term('data.model_id', id)])),
            other_bucket_key: 'other',
          },
          aggs: {
            successful: { ...filter(outcome('success')), aggs: { response: avg('first_response_ms') } },
            failed: filter(outcome('failed')),
          },
        },
      },
    },
  };
  return {
    path: '/' + months.join(',') + '/_search?allow_partial_search_results=false',
    body: {
      size: 0, track_total_hits: false,
      query: { bool: { filter: [
        term('user_id', owner), term('schema_version', 1), ranges.last30Days,
        { terms: { event_type: ['conversation', 'model', 'task', 'usage'] } },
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

function project(row) {
  const { conversation, turns, models } = row;
  const list = [...modelIds, 'other'].map(id => {
    const bucket = models.names.buckets[id];
    return {
      id, calls: count(bucket.doc_count), successful: count(bucket.successful.doc_count),
      failed: count(bucket.failed.doc_count), firstResponseMs: duration(bucket.successful.response.value),
    };
  }).filter(item => item.calls).sort((a, b) => b.calls - a.calls);
  if (list.reduce((n, item) => n + item.calls, 0) !== models.doc_count) throw new Error('STATS_INVALID');
  return {
    empty: count(row.doc_count) === 0,
    overview: {
      sessions: count(conversation.sessions.value), messages: count(conversation.messages.value),
      processingMs: count(turns.completed.total.value), skillKinds: count(row.skills.kinds.value),
    },
    tasks: {
      turns: count(turns.doc_count), completed: count(turns.completed.doc_count),
      cancelled: count(turns.cancelled.doc_count), durationMs: duration(turns.completed.duration.value),
    },
    usage: { tools: count(row.tools.calls.value), skills: count(row.skills.calls.value), experts: count(row.experts.calls.value) },
    models: list,
  };
}

export async function querySummary(search, owner, signal, now = Date.now()) {
  const { path, body } = summaryRequest(owner, now);
  const result = await search(path, body, signal);
  if (result?.timed_out !== false || result._shards?.failed !== 0 || !result._shards.successful) throw new Error('STATS_INCOMPLETE');
  const buckets = result.aggregations.periods.buckets;
  const summary = { updatedAt: new Date(now).toISOString() };
  for (const key of Object.keys(windows)) summary[key] = project(buckets[key]);
  return summary;
}
