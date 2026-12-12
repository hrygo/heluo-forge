// UserInfo 只在登录成功后取一次，失败只丢弃画像，不影响登录。
// 字段映射默认全空：IAM 尚未确认字段名，机制先落地，不显示姓名。
import { IamError } from './errors.mjs';

export const PROFILE_FIELD_KEYS = Object.freeze(['workNo', 'name', 'email']);

const MAX_PROFILE_VALUE = Object.freeze({ workNo: 128, name: 128, email: 254 });

/** 只保留已知键的字符串值；空映射表示不请求、不投影。 */
export function normalizeProfileFields(fields) {
  if (fields === null || typeof fields !== 'object' || Array.isArray(fields)) return Object.freeze({});
  const normalized = {};
  for (const key of PROFILE_FIELD_KEYS) {
    const source = fields[key];
    if (typeof source === 'string' && source.length > 0) normalized[key] = source;
  }
  return Object.freeze(normalized);
}

/** 严格投影：只取字符串、去空白、限长，不做嵌套或类型转换。 */
export function projectUserInfo(raw, fields) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const profile = {};
  for (const key of PROFILE_FIELD_KEYS) {
    const source = fields?.[key];
    if (typeof source !== 'string') continue;
    const value = raw[source];
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed.length === 0) continue;
    profile[key] = trimmed.slice(0, MAX_PROFILE_VALUE[key]);
  }
  return Object.keys(profile).length === 0 ? undefined : Object.freeze(profile);
}

export async function fetchUserInfo({
  userInfoEndpoint,
  accessToken,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5000,
  signal,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new IamError('IAM_USERINFO_UNAVAILABLE', 'userinfo fetch is unavailable');
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new IamError('IAM_USERINFO_UNAVAILABLE', 'userinfo needs an access token');
  }
  const signals = [AbortSignal.timeout(timeoutMs)];
  if (signal) signals.push(signal);
  let response;
  try {
    response = await fetchImpl(userInfoEndpoint, {
      method: 'GET',
      headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.any(signals),
    });
  } catch {
    throw new IamError('IAM_USERINFO_UNAVAILABLE', 'userinfo endpoint is unreachable');
  }
  if (!response.ok) {
    throw new IamError('IAM_USERINFO_REJECTED', `userinfo returned ${response.status}`);
  }
  let raw;
  try {
    raw = await response.json();
  } catch {
    throw new IamError('IAM_USERINFO_MALFORMED', 'userinfo is not JSON');
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new IamError('IAM_USERINFO_MALFORMED', 'userinfo is not an object');
  }
  return raw;
}
