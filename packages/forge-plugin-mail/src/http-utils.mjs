/**
 * HTTP parsing, CSRF/same-origin guard, and parameter validation helpers for `/mail/v1`.
 */
import { MailError } from './transport/error-map.mjs';

export const MAIL_API_PREFIX = '/mail/v1';
export const MAX_REQUEST_BODY_BYTES = 512 * 1024;
export const CSRF_HEADER = 'x-heluo-mail';

const FORBIDDEN_OVERRIDE_KEYS = new Set([
  'accountId',
  'account_id',
  'employeeId',
  'employee_id',
  'employeeScope',
  'principal',
]);

export function writeJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

export function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new MailError('INVALID_INPUT', { details: { field: 'path' } });
  }
}

export function readHeader(req, name) {
  const headers = req?.headers ?? {};
  const val = headers[name.toLowerCase()] ?? headers[name];
  if (Array.isArray(val)) return val[0] ?? '';
  return typeof val === 'string' ? val : '';
}

export function isSameOriginMutation(req) {
  const origin = readHeader(req, 'origin');
  const host = readHeader(req, 'host');
  if (origin) {
    if (!host) return false;
    try {
      const parsed = new URL(origin);
      if (parsed.host !== host) return false;
    } catch {
      return false;
    }
  }
  return readHeader(req, CSRF_HEADER) === '1';
}

export function parsePositiveIntParam(raw, { fallback, min = 1, max = 100, field }) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (!/^\d+$/u.test(String(raw))) {
    throw new MailError('INVALID_INPUT', { details: { field } });
  }
  const value = Number.parseInt(String(raw), 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new MailError('INVALID_INPUT', { details: { field } });
  }
  return value;
}

export function parseNonNegativeIntParam(raw, { fallback = 0, field }) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (!/^\d+$/u.test(String(raw))) {
    throw new MailError('INVALID_INPUT', { details: { field } });
  }
  const value = Number.parseInt(String(raw), 10);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new MailError('INVALID_INPUT', { details: { field } });
  }
  return value;
}

export async function readJsonBody(req) {
  const contentType = readHeader(req, 'content-type').toLowerCase();
  const mediaType = contentType.split(';', 1)[0].trim();
  if (mediaType && mediaType !== 'application/json') {
    throw new MailError('INVALID_INPUT', { details: { field: 'content-type' } });
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_REQUEST_BODY_BYTES) {
      throw new MailError('INVALID_INPUT', { details: { field: 'body', reason: 'too-large' } });
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (raw === '') return {};
  if (!contentType.includes('application/json')) {
    throw new MailError('INVALID_INPUT', { details: { field: 'content-type' } });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new MailError('INVALID_INPUT', { details: { field: 'body', reason: 'invalid-json' } });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new MailError('INVALID_INPUT', { details: { field: 'body' } });
  }
  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_OVERRIDE_KEYS.has(key)) {
      throw new MailError('INVALID_INPUT', { details: { field: key } });
    }
  }
  return parsed;
}

export function assertOnlyKeys(obj, allowedKeys) {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      throw new MailError('INVALID_INPUT', { details: { field: key } });
    }
  }
}

export async function readBinaryBody(req, { maxBytes = 25 * 1024 * 1024 } = {}) {
  const clRaw = readHeader(req, 'content-length').trim();
  if (/^\d+$/u.test(clRaw)) {
    const declared = Number.parseInt(clRaw, 10);
    if (Number.isSafeInteger(declared) && declared > maxBytes) {
      throw new MailError('INVALID_INPUT', { details: { field: 'file', reason: 'too-large' } });
    }
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new MailError('INVALID_INPUT', { details: { field: 'file', reason: 'too-large' } });
    }
    chunks.push(buf);
  }
  if (total === 0) {
    throw new MailError('INVALID_INPUT', { details: { field: 'file', reason: 'empty' } });
  }
  return Buffer.concat(chunks, total);
}

export function safeJsonArray(raw) {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function safeJsonObject(raw) {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
