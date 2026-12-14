/**
 * Shared DSH Connection admission for the Forge management APIs.
 *
 * One authority for the same-origin/authentication decision used by IAM, the DevOps
 * workbench and Experts routes (CORP-DSH-DESIGN-028 / CORP-DSH-ENG-003 P3):
 * - prefer the current binding `connection.admit`, which applies both the Host/Origin
 *   source policy and the credential check;
 * - keep the legacy `connection.requestRejection` direct answer;
 * - finally fall back to the credential-only `authentication.authenticate` child
 *   service, which lacks the source policy.
 * The Connection seam is synchronous: a missing, throwing, async or malformed
 * answer always fails closed with 503. Only an explicit success is admitted.
 *
 * @param {{ headers?: unknown, method?: unknown, url?: unknown } | undefined} req
 * @param {(() => object | undefined) | undefined} getConnection
 * @returns {401 | 403 | 503 | undefined} rejection status, or undefined when admitted
 */
export function connectionRejection(req, getConnection) {
  let host;
  try {
    host = typeof getConnection === 'function' ? getConnection() : undefined;
  } catch {
    return 503;
  }
  try {
    if (!host || typeof host !== 'object') return 503;
    const headers = req?.headers;
    const request = {
      headers: headers !== null && typeof headers === 'object' ? headers : {},
      method: req?.method,
      url: req?.url,
    };
    // 新版宿主：connection.admit 同时应用 Host/Origin 来源策略与凭据校验，
    // 回答 { peer } 或 { rejection }。admit 由声明了 connection.authentication
    // 的注入作用域绑定（严格注入代理要求同域声明），仅做凭据校验的
    // authentication 子服务不含来源策略，只作回退。
    if (typeof host.admit === 'function') {
      return admissionOf(host.admit(request));
    }
    let connection;
    try {
      connection = host.connection;
    } catch {
      connection = undefined;
    }
    if (connection && typeof connection.admit === 'function') {
      return admissionOf(connection.admit(request));
    }
    // 旧版宿主：Connection 直接给出拒绝状态，undefined 即放行。
    let legacy;
    try {
      legacy = typeof host.requestRejection === 'function' ? host : undefined;
    } catch {
      // 新版宿主的严格注入代理拒绝读取未声明的 requestRejection。
      legacy = undefined;
    }
    if (legacy) {
      const result = legacy.requestRejection({ headers: request.headers, method: request.method, url: request.url });
      if (result === undefined || result === 401 || result === 403) return result;
      // The Connection seam is synchronous. Only explicit undefined admits;
      // malformed values and async implementations are not an auth decision.
      if (result && typeof result.then === 'function') Promise.resolve(result).catch(() => {});
      return 503;
    }
    // 新版宿主：connection.authentication 凭据校验器回答 { peer } 或 { rejection }。
    const authentication = host.authentication ?? host['connection.authentication'];
    if (!authentication || typeof authentication.authenticate !== 'function') return 503;
    return admissionOf(authentication.authenticate(request));
  } catch {
    return 503;
  }
}

/**
 * Normalize an admission answer. A malformed peer (null, primitive, array or
 * undefined while the key is present) is an unavailable seam, not an admission.
 * @returns {401 | 403 | 503 | undefined}
 */
function admissionOf(admission) {
  if (admission && typeof admission.then === 'function') {
    Promise.resolve(admission).catch(() => {});
    return 503;
  }
  if (!admission || typeof admission !== 'object' || Array.isArray(admission)) return 503;
  if (Object.hasOwn(admission, 'peer')) {
    const peer = admission.peer;
    return peer !== null && typeof peer === 'object' && !Array.isArray(peer) ? undefined : 503;
  }
  return admission.rejection === 401 || admission.rejection === 403 ? admission.rejection : 503;
}
