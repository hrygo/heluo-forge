// Optional, synchronous side channel. Only numeric output counts, never content or credentials.
function category(code) {
  if (/INTERRUPTED|STREAM_CLOSED/u.test(code)) return 'stream';
  if (/TIMEOUT/u.test(code)) return 'timeout';
  if (code === 'ENTERPRISE_REQUEST_UNSUPPORTED' || /CONTENT_FILTER/u.test(code)) return 'content';
  if (/RATE_LIMIT/u.test(code)) return 'limited';
  if (/BUDGET|QUOTA/u.test(code)) return 'budget';
  if (/FORBIDDEN|NOT_ALLOWED/u.test(code)) return 'denied';
  if (/IAM|CREDENTIAL|AUTH/u.test(code)) return 'auth';
  if (/UNAVAILABLE|TRANSPORT/u.test(code)) return 'network';
  return 'gateway';
}

export function beginObservation(begin, request, now = performance.now.bind(performance)) {
  let report;
  try { report = begin?.(); } catch { return; }
  if (typeof report !== 'function') return;
  const started = now();
  const data = { model_id: request.model, purpose: request.purpose === 'compaction' ? 'compaction' : 'inference', retry_count: 0 };
  let attempts = 0;
  let outputTokens;
  let timer;
  let finished = false;
  function deliver() {
    if (finished) return;
    finished = true;
    try { report({ ...data }); } catch { /* An observer cannot affect inference. */ }
  }
  return {
    sent() { data.retry_count = attempts++; delete data.http_status; outputTokens = undefined; },
    status(status) { data.http_status = status; },
    failure(code) { data.first_error_code ??= category(code); },
    resume() { clearTimeout(timer); delete data.error_code; outputTokens = undefined; },
    // Usage is cumulative within one attempt. Only keep its last output count.
    usage(value) { outputTokens = value; },
    first() { data.first_response_ms ??= Math.round(now() - started); },
    finish(reason, recoverable) {
      data.duration_ms = Math.round(now() - started);
      if (reason?.kind === 'error') {
        data.outcome = 'failed';
        data.error_code = category(reason.failure?.code);
        data.first_error_code ??= data.error_code;
      } else if (reason?.kind === 'aborted') data.outcome = 'cancelled';
      else data.outcome = reason ? 'success' : 'unknown';
      // Keep the first delta of the logical step across retries. An adapter can
      // emit zero usage when its upstream omitted counts, so never estimate it.
      if (data.outcome === 'success' && data.duration_ms > data.first_response_ms
        && Number.isSafeInteger(outputTokens) && outputTokens > 0 && outputTokens <= 2147483647) {
        data.output_tokens = outputTokens;
        data.decode_ms = data.duration_ms - data.first_response_ms;
      }
      // A standalone stream never invokes agent/request-finish. Allow the Host's
      // bounded retry decision to transfer this observation to the replacement.
      if (recoverable) timer = setTimeout(deliver, 6500).unref();
      else deliver();
    },
  };
}
