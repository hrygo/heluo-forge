/**
 * Read-only content scan public port (`heluo.policy.content-scan.v1`).
 *
 * Exposes the exact same compiled rules and organization policy state used by
 * `contentGate` so downstream plugins (e.g. `@heluo/forge-plugin-mail`) consume
 * DLP via `ctx.inject(['policy'])` without importing internal subpaths or
 * duplicating rule tables.
 */
import { createHash } from 'node:crypto';

import { MAX_PAYLOAD_BYTES, redactExcerpt, scanPayloads } from './content-rules.mjs';

export const CONTENT_SCAN_SCHEMA = 'heluo.policy.content-scan.v1';
export const CONTENT_RULES_SCHEMA = 'heluo.policy.content-rules.v1';

const VALID_ORG_STATES = new Set(['verified', 'absent', 'invalid', 'unavailable']);
const EMPTY_LIST = Object.freeze([]);

/**
 * RFC 8785 JCS-compatible canonical serialization for deterministic hashing.
 * Object keys are sorted by UTF-16 code units (JavaScript default string comparison).
 *
 * @param {unknown} value
 * @returns {string}
 */
function canonicalJsonJcs(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'bigint') {
    throw new TypeError('BigInt is not valid in RFC 8785 JCS');
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite number is not valid in RFC 8785 JCS');
    return JSON.stringify(Object.is(value, -0) ? 0 : value);
  }
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined || typeof item === 'function' || typeof item === 'symbol' ? 'null' : canonicalJsonJcs(item))).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined && typeof value[key] !== 'function' && typeof value[key] !== 'symbol')
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJsonJcs(value[key])}`).join(',')}}`;
}

/**
 * Normalize an organization policy state into the closed content-scan state enum.
 *
 * @param {unknown} org
 * @returns {'verified' | 'absent' | 'invalid' | 'unavailable'}
 */
export function resolveContentScanState(org) {
  const state = org && typeof org === 'object' ? org.state : undefined;
  return VALID_ORG_STATES.has(state) ? state : 'unavailable';
}

/**
 * Compute the opaque `ruleSetVersion` (`sha256:<hex>`) from the organization
 * policy digest and the exact compiled content rules (`040H §7.1`).
 *
 * @param {object} org
 * @param {readonly object[]} compiledRules
 * @returns {string | null}
 */
export function computeRuleSetVersion(org, compiledRules) {
  const state = resolveContentScanState(org);
  if (state !== 'verified' && state !== 'absent') return null;
  if (!Array.isArray(compiledRules)) return null;
  if (state === 'verified' && (typeof org?.digest !== 'string' || org.digest.trim() === '')) return null;
  const payload = {
    schema: CONTENT_RULES_SCHEMA,
    orgPolicyDigest: state === 'verified' ? org.digest : null,
    rules: compiledRules.map((rule) => ({
      id: rule.id,
      severity: rule.severity,
      source: rule.source,
      pattern: rule.regex.source,
      flags: rule.regex.flags,
      pathPatterns: (rule.pathRegexes ?? []).map((pattern) => pattern.source),
    })),
  };
  const digest = createHash('sha256').update(canonicalJsonJcs(payload), 'utf8').digest('hex');
  return `sha256:${digest}`;
}

function emptyScanResult(state, ruleSetVersion) {
  return Object.freeze({
    schema: CONTENT_SCAN_SCHEMA,
    state,
    ruleSetVersion,
    maxPayloadBytes: MAX_PAYLOAD_BYTES,
    findings: EMPTY_LIST,
    hard: EMPTY_LIST,
    confirm: EMPTY_LIST,
    soft: EMPTY_LIST,
    skipped: EMPTY_LIST,
    truncated: false,
  });
}

function freezeList(items) {
  return Object.freeze(items.map((item) => Object.freeze({ ...item })));
}

/**
 * Build the read-only content scan methods mounted onto `ctx.policy`.
 *
 * @param {{org: object, contentRules: readonly object[]}} input
 */
export function createContentScanService({ org, contentRules }) {
  const state = resolveContentScanState(org);
  let ruleSetVersion = null;
  let effectiveState = state;
  if (state === 'verified' || state === 'absent') {
    try {
      ruleSetVersion = computeRuleSetVersion(org, contentRules);
      if (ruleSetVersion === null) effectiveState = 'unavailable';
    } catch {
      ruleSetVersion = null;
      effectiveState = 'unavailable';
    }
  }

  return Object.freeze({
    contentScanInfo() {
      return Object.freeze({
        schema: CONTENT_SCAN_SCHEMA,
        state: effectiveState,
        ruleSetVersion,
        maxPayloadBytes: MAX_PAYLOAD_BYTES,
      });
    },

    scanContent(payloads) {
      if (effectiveState !== 'verified' && effectiveState !== 'absent') {
        return emptyScanResult(effectiveState, null);
      }
      if (!Array.isArray(payloads)) {
        return emptyScanResult('unavailable', null);
      }
      try {
        const result = scanPayloads(contentRules, payloads, { maxBytes: MAX_PAYLOAD_BYTES });
        return Object.freeze({
          schema: CONTENT_SCAN_SCHEMA,
          state: effectiveState,
          ruleSetVersion,
          maxPayloadBytes: MAX_PAYLOAD_BYTES,
          findings: freezeList(result.findings),
          hard: freezeList(result.hard),
          confirm: freezeList(result.confirm),
          soft: freezeList(result.soft),
          skipped: freezeList(result.skipped),
          truncated: result.truncated === true,
        });
      } catch {
        // Internal scan failures become fail-closed `unavailable`; never throw or log raw text.
        return emptyScanResult('unavailable', null);
      }
    },

    redactExcerpt(value) {
      return redactExcerpt(value);
    },
  });
}
