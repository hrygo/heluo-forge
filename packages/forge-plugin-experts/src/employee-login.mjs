import { isIPv4 } from 'node:net';
import { ExpertsError } from './errors.mjs';

const clean = value => typeof value === 'string' ? value.trim() : '';
function denied() {
  throw new ExpertsError('EXPERT_UNAUTHENTICATED', '请核对企业登录状态和专家服务配置');
}

// Host only. A credential handle never exposes either bearer to the renderer.
export function createEmployeeLogin({ iam, origin, orgId, transport = fetch, now = Date.now }) {
  const site = new URL(origin);
  if (site.origin !== origin || !(site.protocol === 'https:' ||
    (site.protocol === 'http:' && (site.hostname === '127.0.0.1' || (isIPv4(site.hostname) && site.port === '3100'))))) {
    throw new Error('Invalid Delegra employee login site');
  }
  let cached;
  function clear() { cached = undefined; }
  async function login() {
    const s = await iam.getSession();
    if (!s?.signedIn || s.status !== 'ready' || !s.principal?.issuer || !s.principal.subject) return null;
    return { issuer: s.principal.issuer, subject: s.principal.subject };
  }
  async function snapshot() {
    const before = await login();
    if (!before) { clear(); return null; }
    const key = JSON.stringify([before.issuer, before.subject]);
    if (cached && cached.key !== key) clear();
    return { key, issuer: before.issuer };
  }
  async function session() {
    const state = await snapshot();
    if (!state) return null;
    const { employee } = await credential(state);
    return { state: 'ready', signedIn: true, ...employee };
  }
  async function credential(state) {
    const grant = await iam.getAccessToken();
    const token = typeof grant === 'string' ? grant : grant?.accessToken;
    const current = async () => {
      if ((await snapshot())?.key !== state.key) denied();
    };
    await current();
    if (!clean(token) || /\s/.test(token)) { clear(); denied(); }
    if (!cached || cached.token !== token || cached.expires <= now()) {
      const entry = { key: state.key, token, expires: Infinity };
      cached = entry;
      entry.promise = (async () => {
        const start = now();
        const response = await transport(origin + '/oauth/token-exchange', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
          headers: { 'Content-Type': 'application/json', 'X-DSH-Client': 'experts' },
          body: JSON.stringify({ grant_type: 'employee_profile', subject_token: token }),
        });
        if (response.status === 401 || response.status === 403) denied();
        if (!response.ok) throw new ExpertsError('EXPERT_DIRECTORY_UNAVAILABLE', '员工换票服务暂不可用', { retryable: true });
        const result = await response.json();
        if (!clean(result.access_token) || result.token_type !== 'Bearer' ||
          !Number.isInteger(result.expires_in) || result.expires_in < 1) denied();
        const employee = result.employee;
        if (employee?.issuer !== state.issuer || !clean(employee.subject) || !clean(employee.orgId) ||
            (orgId && employee.orgId !== orgId)) denied();
        entry.employee = Object.freeze({ issuer: employee.issuer, subject: employee.subject, orgId: employee.orgId });
        entry.expires = start + Math.min(300, result.expires_in) * 1000;
        return result.access_token;
      })().catch(error => {
        if (cached === entry) clear();
        throw error;
      });
    }
    const entry = cached;
    const bearer = await entry.promise;
    async function verify() {
      await current();
      if (cached !== entry || entry.expires <= now()) denied();
    }
    await verify();
    return { employee: entry.employee, verify, bearer };
  }
  async function exchange({ orgId: requested }) {
    const state = await snapshot();
    if (!state || !requested || (orgId && requested !== orgId)) denied();
    const { employee, verify, bearer } = await credential(state);
    if (requested !== employee.orgId) denied();
    return { resource: origin + '/api/v1/employee', async fetch(url, init) {
      const dest = new URL(url);
      if (dest.origin !== origin || !dest.pathname.startsWith('/api/v1/employee/') ||
          dest.username || dest.password) denied();
      await verify();
      const headers = new Headers(init?.headers);
      headers.set('Authorization', 'Bearer ' + bearer);
      headers.set('X-DSH-Client', 'experts');
      const response = await transport(dest, { ...init, redirect: 'error', headers });
      if (response.status === 401 && cached === entry) clear();
      return response;
    } };
  }
  return { session, exchange };
}
