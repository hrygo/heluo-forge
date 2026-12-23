import { ExpertsError } from './errors.mjs';

const clean = value => typeof value === 'string' ? value.trim() : '';
function denied() {
  throw new ExpertsError('EXPERT_UNAUTHENTICATED', '请核对企业登录状态、工号和姓名');
}

// Host only. A credential handle never exposes either bearer to the renderer.
export function createEmployeeLogin({ iam, origin, orgId, transport = fetch, now = Date.now }) {
  const site = new URL(origin);
  if (!orgId || site.origin !== origin || !(site.protocol === 'https:' ||
    (site.protocol === 'http:' && site.hostname === '127.0.0.1'))) {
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
    const profile = await iam.getIdentityProfile();
    const after = await login();
    const workNo = clean(profile?.workNo);
    const name = clean(profile?.name);
    if (!workNo || !name || before.issuer !== after?.issuer || before.subject !== after.subject) {
      clear();
      return null;
    }
    const key = JSON.stringify([before.issuer, before.subject, workNo, name]);
    if (cached && cached.key !== key) clear();
    return { key, issuer: before.issuer, workNo, name };
  }
  async function session() {
    const state = await snapshot();
    return state && { state: 'ready', signedIn: true, issuer: state.issuer, subject: state.workNo, orgId };
  }
  async function exchange({ orgId: requested }) {
    const state = await snapshot();
    if (!state || requested !== orgId) denied();
    const token = await iam.getAccessToken();
    const current = async () => {
      if ((await snapshot())?.key !== state.key) denied();
    };
    await current();
    if (!clean(token)) { clear(); denied(); }
    if (!cached || cached.token !== token || cached.expires <= now()) {
      const entry = { key: state.key, token, expires: Infinity };
      cached = entry;
      entry.promise = (async () => {
        const start = now();
        const response = await transport(origin + '/oauth/token-exchange', {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
          headers: { 'Content-Type': 'application/json', 'X-DSH-Client': 'experts' },
          body: JSON.stringify({ grant_type: 'employee_profile', issuer: state.issuer,
            workNo: state.workNo, name: state.name, subject_token: token }),
        });
        if (response.status === 401 || response.status === 403) denied();
        if (!response.ok) throw new ExpertsError('EXPERT_DIRECTORY_UNAVAILABLE', '员工换票服务暂不可用', { retryable: true });
        const result = await response.json();
        if (!clean(result.access_token) || result.token_type !== 'Bearer' ||
          !Number.isInteger(result.expires_in) || result.expires_in < 1) denied();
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
