/**
 * Zero-dependency offline metering, canonicalization, hashing, and KV-Cache
 * stability checks for resident context (CORP-DSH-DESIGN-042).
 */
import { createHash } from 'node:crypto';
import { PERSONAL_PATH } from '../check-skills.mjs';

export const ESTIMATOR_VERSION = 'weighted-v1';
export const PARAM_ALLOWLIST = new Set(['id', 'query', 'limit', 'offset', 'format', 'cursor']);
export const LEGAL_TIER_MODES = new Set([
  'resident:static',
  'conditional:conditional',
  'deferred:static',
  'deferred:conditional',
]);

const ISO_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})\b/u;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/iu;
const TEMPLATE_PLACEHOLDER_RE = /\$\{[^}]+\}/u;

/**
 * Deterministic UTF-16 code-unit JSON stringifier.
 * - Object keys sorted by code unit (no localeCompare).
 * - Object properties with `undefined` value are dropped.
 * - Array `undefined` elements throw (config/data error).
 * - `NaN`, `Infinity`, `-Infinity` throw; `-0` normalized to `0`.
 */
export function stableStringify(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'number') {
    if (!Number.isFinite(value)) {
      const err = new Error(`stableStringify rejected non-finite number: ${String(value)}`);
      err.exitCode = 2;
      throw err;
    }
    return Object.is(value, -0) ? '0' : String(value);
  }
  if (type === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    const parts = [];
    for (let i = 0; i < value.length; i += 1) {
      if (value[i] === undefined) {
        const err = new Error(`stableStringify rejected undefined array element at index ${i}`);
        err.exitCode = 2;
        throw err;
      }
      parts.push(stableStringify(value[i]));
    }
    return `[${parts.join(',')}]`;
  }
  if (type === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const parts = keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`);
    return `{${parts.join(',')}}`;
  }
  const err = new Error(`stableStringify rejected unsupported type: ${type}`);
  err.exitCode = 2;
  throw err;
}

export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Code-point-level weighted-v1 token estimator.
 * Uses `for (const ch of serialized)` + `ch.codePointAt(0)` to avoid splitting UTF-16 surrogate pairs.
 */
export function estimateWeightedV1Tokens(serialized) {
  let asciiChars = 0;
  let nonAsciiChars = 0;
  for (const ch of serialized) {
    const cp = ch.codePointAt(0);
    if (cp <= 0x7f) asciiChars += 1;
    else nonAsciiChars += 1;
  }
  return Math.ceil(asciiChars / 3.5 + nonAsciiChars * 1.2);
}

export function computeToolMetrics(tool) {
  const pair = `${tool.loadingTier}:${tool.registrationMode}`;
  if (!LEGAL_TIER_MODES.has(pair)) {
    const err = new Error(`Illegal loadingTier/registrationMode combination: ${pair} on tool ${tool.name}`);
    err.exitCode = 1;
    throw err;
  }
  const schemaPayload = {
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  };
  const serialized = stableStringify(schemaPayload);
  return {
    id: tool.name,
    sourceFile: tool.sourceFile ?? '',
    serialized,
    tokens: estimateWeightedV1Tokens(serialized),
    schemaHash: sha256Hex(serialized),
  };
}

export function computeSkillMetrics(skill) {
  const schemaPayload = {
    name: skill.name,
    description: skill.description,
  };
  const serialized = stableStringify(schemaPayload);
  return {
    id: skill.name,
    sourceFile: skill.sourceFile ?? '',
    serialized,
    tokens: estimateWeightedV1Tokens(serialized),
    schemaHash: sha256Hex(serialized),
  };
}

export function computePackageManifestHash(items, kind = 'tools') {
  const sorted = [...items].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const payload = kind === 'tools'
    ? sorted.map((t) => ({
      name: t.name,
      loadingTier: t.loadingTier,
      registrationMode: t.registrationMode,
      description: t.description,
      parameters: t.parameters,
    }))
    : sorted.map((s) => ({
      name: s.name,
      description: s.description,
    }));
  return sha256Hex(stableStringify(payload));
}

export function computeParamUniqueness(tools) {
  let totalParamCount = 0;
  const unique = new Set();
  for (const tool of tools) {
    const props = tool.parameters?.properties;
    if (!props || typeof props !== 'object') continue;
    for (const key of Object.keys(props)) {
      if (PARAM_ALLOWLIST.has(key)) continue;
      totalParamCount += 1;
      unique.add(key);
    }
  }
  if (totalParamCount === 0) {
    return { ratio: 1.0, totalParamCount: 0, uniqueParamCount: 0, na: true };
  }
  const ratio = unique.size / totalParamCount;
  if (!Number.isFinite(ratio)) {
    const err = new Error('paramUniquenessRatio produced non-finite value');
    err.exitCode = 2;
    throw err;
  }
  return { ratio, totalParamCount, uniqueParamCount: unique.size, na: false };
}

export function findDynamicStringViolations(serialized, label) {
  const violations = [];
  if (ISO_TIMESTAMP_RE.test(serialized)) {
    violations.push(`${label}: contains dynamic ISO timestamp`);
  }
  if (UUID_RE.test(serialized)) {
    violations.push(`${label}: contains dynamic UUID`);
  }
  if (PERSONAL_PATH.test(serialized)) {
    violations.push(`${label}: contains personal environment path`);
  }
  if (TEMPLATE_PLACEHOLDER_RE.test(serialized)) {
    violations.push(`${label}: contains unexpanded template placeholder \${...}`);
  }
  return violations;
}
