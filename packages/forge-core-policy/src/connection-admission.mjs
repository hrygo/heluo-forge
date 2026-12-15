/**
 * Shared DSH Connection admission for the Forge management APIs.
 *
 * One authority for the same-origin/authentication decision used by IAM, the DevOps
 * workbench and Experts routes (CORP-DSH-DESIGN-028 / CORP-DSH-ENG-003 P3):
 * the current binding `connection.admit` applies both the Host/Origin source policy
 * and the credential check. There is no credential-only fallback: a missing binding
 * fails closed with 503, because admitting on credentials alone would skip the
 * source policy. The Connection seam is synchronous: a throwing or async answer is
 * also 503. A successful admission must name the owner Peer; other principals are
 * refused with 403 because these routes manage the local Host itself.
 *
 * @param {{ headers?: unknown, method?: unknown, url?: unknown, signal?: unknown, socket?: unknown } | undefined} req
 * @param {(() => object | undefined) | undefined} getConnection
 * @returns {401 | 403 | 503 | undefined} rejection status, or undefined when admitted
 */
export function connectionRejection(req, getConnection) {
  let connection;
  try {
    connection = typeof getConnection === 'function' ? getConnection() : undefined;
  } catch {
    return 503;
  }
  if (!connection || typeof connection !== 'object') return 503;
  try {
    if (typeof connection.admit !== 'function') return 503;
    return admissionOf(connection.admit(trustRequest(req)));
  } catch {
    return 503;
  }
}

/**
 * Bind the sole admission seam into the caller's inject scope. Declaring
 * `connection.authentication` beside `connection` is part of the contract: the
 * strict DSH proxy rejects a read of the nested service from a scope that did not
 * declare it. The disposer releases both the service reference and the injection.
 *
 * @param {{ inject?: Function } | undefined} ctx
 * @returns {{ getConnection: () => object | undefined, dispose: () => Promise<void> }}
 */
export function bindConnectionAdmission(ctx) {
  let connection;
  let off;
  try {
    if (ctx && typeof ctx.inject === 'function') {
      off = ctx.inject(['connection', 'connection.authentication'], (host) => {
        const bound = host.connection;
        connection = bound;
        return () => {
          if (connection === bound) connection = undefined;
        };
      });
    }
  } catch {
    connection = undefined;
  }
  return {
    getConnection: () => connection,
    async dispose() {
      const pending = off;
      off = undefined;
      connection = undefined;
      if (typeof pending === 'function') await pending();
      else await pending?.dispose?.();
    },
  };
}

/** Copy only the request facts Connection may read. */
function trustRequest(req) {
  const headers = req?.headers;
  const request = {
    headers: headers !== null && typeof headers === 'object' ? headers : {},
    method: req?.method,
    url: req?.url,
  };
  if (req !== null && typeof req === 'object') {
    if (Object.hasOwn(req, 'signal')) request.signal = req.signal;
    const socket = req.socket;
    if (socket !== null && typeof socket === 'object' && typeof socket.destroyed === 'boolean') {
      request.socket = { destroyed: socket.destroyed };
    }
  }
  return request;
}

/**
 * Normalize an admission answer. A malformed peer (null, primitive, array or
 * undefined while the key is present) is an unavailable seam, not an admission.
 * A well-formed peer for a principal other than the Host owner is refused.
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
    if (peer === null || typeof peer !== 'object' || Array.isArray(peer)) return 503;
    return peer.principal?.kind === 'owner' ? undefined : 403;
  }
  return admission.rejection === 401 || admission.rejection === 403 ? admission.rejection : 503;
}
