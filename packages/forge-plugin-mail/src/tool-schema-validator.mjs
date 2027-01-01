/**
 * Strict JSON Schema subset validator and AbortError helpers aligned with
 * `@deepseek-ai/dsh-tools` (`dsh-tools/src/json-schema.ts` & `schema.ts`).
 *
 * Used by all 7 read-only XiaoYuan Mail tools so malformed arguments fail with
 * `INVALID_ARGS` before any access gate, SQLite query, or transport call runs.
 */

export class ToolArgsError extends Error {
  /** @param {string[]} violations */
  constructor(violations) {
    super(`invalid arguments: ${violations.join('; ')}`);
    this.name = 'ToolArgsError';
    this.code = 'INVALID_ARGS';
    this.violations = violations;
  }
}

export function isAbortError(err) {
  if (!err || typeof err !== 'object') return false;
  return err.name === 'AbortError' || err.code === 'ABORT_ERR';
}

export function createAbortError(reason) {
  if (reason instanceof Error && isAbortError(reason)) return reason;
  const msg = reason instanceof Error
    ? reason.message
    : (typeof reason === 'string' && reason.trim() ? reason : 'The operation was aborted.');
  const err = new Error(msg, reason !== undefined ? { cause: reason } : undefined);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  return err;
}

export function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  throw createAbortError(signal.reason);
}

function isPlainRecord(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function matchesScalarType(type, value) {
  switch (type) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'null': return value === null;
    case 'array': return Array.isArray(value);
    case 'object': return isPlainRecord(value);
    default: return false;
  }
}

/**
 * Validate a value against the DSH JSON Schema subset.
 * Returns path-qualified violation messages; empty array means valid.
 *
 * @param {Record<string, unknown>} schema
 * @param {unknown} value
 * @param {string} [path]
 * @returns {string[]}
 */
export function validateJsonSchemaValue(schema, value, path = '') {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return [];
  const label = path || 'value';
  const violations = [];

  if (Array.isArray(schema.oneOf)) {
    let matches = 0;
    for (const branch of schema.oneOf) {
      if (validateJsonSchemaValue(branch, value, path).length === 0) matches += 1;
    }
    if (matches !== 1) {
      violations.push(`${label} must match exactly one oneOf branch (matched ${matches})`);
    }
    return violations;
  }

  if (schema.type !== undefined && !matchesScalarType(schema.type, value)) {
    violations.push(`${label} must be ${schema.type}`);
    return violations;
  }

  if (schema.const !== undefined && !Object.is(value, schema.const)) {
    violations.push(`${label} must equal ${JSON.stringify(schema.const)}`);
    return violations;
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => Object.is(entry, value))) {
    violations.push(`${label} must be one of ${JSON.stringify(schema.enum)}`);
    return violations;
  }

  if (schema.type === 'object' && isPlainRecord(value)) {
    const props = isPlainRecord(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, reqKey) || value[reqKey] === undefined) {
          violations.push(`${path ? `${path}.` : ''}${reqKey} is required`);
        }
      }
    }
    for (const key of Object.keys(value)) {
      if (Object.prototype.hasOwnProperty.call(props, key)) {
        violations.push(...validateJsonSchemaValue(props[key], value[key], path ? `${path}.${key}` : key));
      } else if (schema.additionalProperties === false) {
        violations.push(`${path ? `${path}.` : ''}${key} is not allowed`);
      }
    }
  }

  if (schema.type === 'array' && Array.isArray(value) && schema.items) {
    for (let i = 0; i < value.length; i += 1) {
      violations.push(...validateJsonSchemaValue(schema.items, value[i], `${label}[${i}]`));
    }
  }

  return violations;
}
