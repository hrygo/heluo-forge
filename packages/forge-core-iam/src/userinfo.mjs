// UserInfo 只在登录成功后取一次，失败只丢弃画像，不影响登录。
// 字段映射默认全空：机制先落地，字段名由配置 profileFields 给出。
//
// 内部键（issue #160 / #877）与 IAM 实测声明的对应关系（2026-12 企业 IAM 口径）：
//   workNo         -> employeeNumber  工号
//   name           -> displayName     姓名
//   oaAccount      -> giveName        OA 账号
//   email          -> email           邮箱
//   department     -> orgName         部门名称，如「审计部」
//   departmentPath -> orgPath         部门路径，如「示例集团/二级机构/审计部」
// 上面只是当前 IAM 的取值，代码里不写死任何候选声明名（#433 第 3 项裁决）：
// 映射全部来自配置 profileFields，IAM 换声明名只改配置。
// IAM 没有岗位（position）声明，该字段已从 schema 移除，不要再加回来。
// 头像本次不纳入（外部 URL 加载与 CSP 另立项）。
import { IamError } from './errors.mjs';

export const PROFILE_FIELD_KEYS = Object.freeze([
  'workNo', 'name', 'email', 'oaAccount', 'department', 'departmentPath',
]);

// 每键独立限长：邮箱按 RFC 5321 留 254；部门路径是多级机构串联，留 512；
// 其余按显示宽度保守取 128。
const MAX_PROFILE_VALUE = Object.freeze({
  workNo: 128, name: 128, email: 254, oaAccount: 128, department: 128, departmentPath: 512,
});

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
