import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import privateRelease from '../heluo-private-release.json' with { type: 'json' };
import { locateCoremailTrust } from '../coremail-trust.mjs';
import { readCoremailInstallation, verifyCoremailTree } from './coremail-installation.mjs';
import { runManagedActivation } from './managed-activation.mjs';

export const name = 'heluo-coremail';
export const inject = ['agents', 'profileContext', 'connection', 'connection.authentication', 'webServer'];
const execute = promisify(execFile);
const PROFILES = new Set(['web', 'heluo-desktop']);
const API_PREFIX = '/api/forge-coremail';
const CLIENT_ENDPOINT = '/api/forge-coremail/client';
const STATUS_ENDPOINT = '/api/forge-coremail/status';
const CONNECT_ENDPOINT = '/api/forge-coremail/connect';
const MANAGED_CLIENT_PATH = /^\/api\/dsh-mail\/managed-client\/[a-f0-9]{48}\.js$/u;
const SETUP_ACTIONS = new Set(['connect', 'resume', 'cancel', 'activate']);
const LEASE_MS = 120_000;
const RETRY_MS = 60_000;
// Coremail verifies the installed runtime before sending the HTTPS request.
const PROBE_MS = process.platform === 'win32' ? 10_000 : 5_000;
const SETUP_MS = 120_000;
const NATIVE_SETUP_MS = 300_000;
const STATUS_CACHE_TTL_MS = 15_000;
const PROCESS_GRACE_MS = 2_500;
const AUTO_RESUME_DEFAULT_MS = 3_000;
const RELEASE_UNCONFIRMED = 'MANAGED_ACTIVATION_RELEASE_UNCONFIRMED';
const HINT_NAME = /^[^\u0000-\u001f\u007f]*\S[^\u0000-\u001f\u007f]*$/u;
const HINT_EMAIL = /^[^\s@\u0000-\u001f\u007f]+@[^\s@\u0000-\u001f\u007f]+\.[^\s@\u0000-\u001f\u007f]+$/u;
const HINT_OA_ACCOUNT = /^[A-Za-z0-9._-]+$/u;
const HINT_MAIL_DOMAIN = /^[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/u;
const autoResumeMs = () => {
  const configured = Number(process.env.FORGE_COREMAIL_AUTO_RESUME_MS);
  return Number.isFinite(configured) && configured >= 25 && configured <= 30_000 ? configured : AUTO_RESUME_DEFAULT_MS;
};
const trimBounded = (value, min, max, pattern) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.length >= min && text.length <= max && pattern.test(text) ? text : undefined;
};

function readIdentityHint(ctx, installation) {
  let profile;
  try { profile = (typeof ctx.get === 'function' ? ctx.get('iam') : ctx.iam)?.getIdentityProfile?.(); } catch { /* Optional IAM cache may be unavailable. */ }
  if (!profile || typeof profile !== 'object') return undefined;
  const name = trimBounded(profile.name, 1, 120, HINT_NAME);
  let email = trimBounded(profile.email, 3, 254, HINT_EMAIL);
  if (!email) {
    const oaAccount = trimBounded(profile.oaAccount, 1, 64, HINT_OA_ACCOUNT);
    const domain = trimBounded(installation?.mailDomain, 3, 253, HINT_MAIL_DOMAIN);
    if (oaAccount && domain) {
      email = trimBounded(`${oaAccount}@${domain}`, 3, 254, HINT_EMAIL);
    }
  }
  return name || email ? { ...(name && { name }), ...(email && { email }) } : undefined;
}

function hasIamService(ctx) {
  try {
    const iam = typeof ctx.get === 'function' ? ctx.get('iam') : ctx.iam;
    return typeof iam?.getSession === 'function' && typeof iam?.getView === 'function';
  } catch {
    return false;
  }
}

function hasReadyIamSession(ctx) {
  try {
    const iam = typeof ctx.get === 'function' ? ctx.get('iam') : ctx.iam;
    if (typeof iam?.getSession !== 'function' || typeof iam?.getView !== 'function') return false;
    const session = iam.getSession();
    const { issuer, subject } = session?.principal ?? {};
    if (session?.status !== 'ready' || session.signedIn !== true
        || typeof issuer !== 'string' || issuer.trim() === ''
        || typeof subject !== 'string' || subject.trim() === '') return false;
    const view = iam.getView();
    if (view?.state !== 'ready' || view.signedIn !== true
        || typeof view.sessionBinding !== 'string' || view.sessionBinding.trim() === '') return false;
    return true;
  } catch {
    return false;
  }
}

function readBoundedJson(req, limit = 4096) {
  if (req.body !== undefined && req.body !== null && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    return Promise.resolve(req.body);
  }
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body) > limit) {
      return Promise.reject(Object.assign(new Error('Payload too large'), { status: 413 }));
    }
    try {
      return Promise.resolve(req.body.trim() ? JSON.parse(req.body) : {});
    } catch {
      return Promise.reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
    }
  }
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > limit) {
        reject(Object.assign(new Error('Payload too large'), { status: 413 }));
        req.destroy?.();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw.trim() === '' ? {} : JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('Invalid JSON'), { status: 400 }));
      }
    });
    req.on('error', () => reject(Object.assign(new Error('Request error'), { status: 400 })));
  });
}
const SILENT = new Set(['MANAGED_PROBE_UNREACHABLE', 'MANAGED_PROBE_TLS', 'MANAGED_PROBE_REDIRECT', 'MANAGED_PROBE_RESPONSE',
  'MANAGED_TIMEOUT', 'MANAGED_CONSENT_REQUIRED', 'MANAGED_LOGIN_REQUIRED']);
// The installed provider's wire contract retains its historical application-root field.
const APP_ROOT_FIELD = ['zy', 'Mail', 'Root'].join('');
const sessionOf = (agent) => agent?.session?.header?.id;
const sameRef = (expected, actual) => Boolean(expected && actual?.version === expected.version && actual.install_id === expected.install_id);
const stableCode = (code) => typeof code === 'string' && /^MANAGED_[A-Z_]+$/u.test(code) ? code : 'COREMAIL_HOST_FAILED';
const healthy = (lease) => lease.state === 'running' && lease.health === 'healthy'
  && typeof lease.grant === 'string' && lease.grant.length > 0
  && typeof lease.instance?.id === 'string' && lease.instance.id.length > 0
  && Number.isFinite(lease.expires_at) && lease.expires_at > Date.now();
const releaseConfirmed = (result) => result.state === 'released' && result.revoked === true
  && (result.stop_state === 'still_in_use' || result.stop_state === 'not_owned'
    || (result.stop_state === 'stopped' && typeof result.last_exit?.instance_id === 'string'
      && result.last_exit.instance_id.length > 0 && Number.isSafeInteger(result.last_exit.stopped_at)));

function admitOwnerRequest(connection, req) {
  if (!connection || typeof connection.admit !== 'function') return 503;
  let admission;
  try {
    admission = connection.admit(req);
  } catch {
    return 503;
  }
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

function beginSetupWithFallback(command, { common, requestId, proof, identityHint, nativeMode, signal }) {
  const baseFields = { ...common, request_id: requestId, proof, timeout_ms: SETUP_MS };
  const fallbackBase = () => (identityHint
    ? command('begin-setup', { ...baseFields, identity_hint: identityHint }, signal).catch((error) => {
      if (!error.inputInvalid || signal?.aborted) throw error;
      return command('begin-setup', baseFields, signal);
    })
    : command('begin-setup', baseFields, signal));
  if (!nativeMode) return fallbackBase();
  const nativeFields = { ...common, request_id: requestId, proof, mode: 'native', timeout_ms: NATIVE_SETUP_MS };
  return command('begin-setup', identityHint ? { ...nativeFields, identity_hint: identityHint } : nativeFields, signal)
    .catch((error) => {
      if (!error.inputInvalid || signal?.aborted) throw error;
      if (!identityHint) return fallbackBase();
      return command('begin-setup', nativeFields, signal).catch((nativeFallbackError) => {
        if (!nativeFallbackError.inputInvalid || signal?.aborted) throw nativeFallbackError;
        return fallbackBase();
      });
    });
}

function registerClientEndpoint(ctx, select, readMount, handlers = {}) {
  const sendJson = (res, status, payload) => {
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.statusCode = status;
    res.end(JSON.stringify(payload));
    return true;
  };
  return ctx.webServer.register({ kind: 'prefix', path: API_PREFIX, handler(req, res) {
    res.setHeader('cache-control', 'no-store');
    res.setHeader('x-content-type-options', 'nosniff');
    const reject = (status) => { res.statusCode = status; res.end(); return true; };
    const parsedUrl = new URL(req.url, 'http://localhost');
    const pathname = parsedUrl.pathname;
    if (pathname !== CLIENT_ENDPOINT && pathname !== STATUS_ENDPOINT && pathname !== CONNECT_ENDPOINT) {
      return reject(404);
    }
    const rejected = admitOwnerRequest(ctx.connection, req);
    if (rejected !== undefined) return reject(rejected);
    const query = parsedUrl.searchParams;
    const windowRequest = pathname === CLIENT_ENDPOINT && query.has('window');
    const site = req.headers['sec-fetch-site'];
    // Electron's workspace Session.fetch has no initiator frame and sends `none`.
    if ((site !== undefined && site !== 'same-origin' && !(windowRequest && site === 'none'))
        || req.headers['x-forge-coremail-session'] !== '1') return reject(403);

    if (pathname === STATUS_ENDPOINT) {
      if (req.method !== 'GET') return reject(405);
      if (!hasReadyIamSession(ctx)) return sendJson(res, 403, { error: { code: 'IAM_SESSION_REQUIRED' } });
      const force = query.get('refresh') === '1';
      void Promise.resolve(handlers.getStatus?.({ force })).then(
        (payload) => { if (!res.writableEnded) sendJson(res, 200, payload ?? { available: false, reachable: false, state: 'unavailable' }); },
        () => { if (!res.writableEnded) reject(500); },
      );
      return true;
    }

    if (pathname === CONNECT_ENDPOINT) {
      if (req.method !== 'POST') return reject(405);
      if (!hasReadyIamSession(ctx)) return sendJson(res, 403, { error: { code: 'IAM_SESSION_REQUIRED' } });
      void readBoundedJson(req, 4096).then(async (body) => {
        const action = body?.action;
        if (action !== 'connect' && action !== 'cancel') return reject(400);
        const result = await handlers.connect?.({ action });
        if (!res.writableEnded) sendJson(res, result?.statusCode ?? 202, result?.body ?? { ok: true });
        return true;
      }, (err) => {
        if (!res.writableEnded) reject(err?.status ?? 400);
      });
      return true;
    }

    if (req.method !== 'GET' && req.method !== 'POST') return reject(405);
    if (windowRequest) {
      if (ctx.profileContext.name !== 'heluo-desktop') return reject(403);
      const action = query.get('window');
      if (req.method !== 'POST' || query.size !== 1 || (action !== 'verify' && action !== 'cancel')) return reject(400);
      const mount = readMount();
      const target = req.headers['x-forge-coremail-target'];
      const setup = mount?.describe?.();
      if (typeof target !== 'string' || setup?.url !== target || !mount.current()) return reject(404);
      if (action === 'verify') return reject(200);
      mount.closeWindow();
      return reject(202);
    }
    const sessions = query.getAll('session');
    const actions = query.getAll('action');
    if (query.has('action') && (req.method !== 'POST' || actions.length !== 1 || !SETUP_ACTIONS.has(actions[0]))) return reject(400);
    if (sessions.length !== 1 || !sessions[0].length || sessions[0].length > 128) return reject(400);
    const [sessionId] = sessions;
    const agent = ctx.agents.get(sessionId);
    const live = sessionOf(agent) === sessionId && !agent.lifetimeSignal?.aborted;
    if (actions.length === 1 && actions[0] === 'activate') {
      if (live) {
        select(sessionId, agent);
        return reject(202);
      }
      return reject(handlers.activateOnDemand?.(sessionId) ? 202 : 204);
    }
    const effectiveAgent = live ? agent : handlers.getDemandAgent?.(sessionId);
    if (req.method === 'POST' && actions.length === 0) select(sessionId, effectiveAgent);
    if (!effectiveAgent) {
      if (handlers.canStandby?.()) res.setHeader('x-forge-coremail-standby', '1');
      return reject(204);
    }
    const mount = readMount();
    if (mount?.agent !== effectiveAgent || !mount.current()) return reject(204);
    if (actions.length) return reject(mount.act?.(actions[0]) ? 202 : 204);
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.statusCode = 200;
    res.end(JSON.stringify(mount.describe?.() ?? { url: mount.url }));
    return true;
  } });
}

function managedCommand(installation, home, trust) {
  const env = { DSH_HOME: home, COREMAIL_MANAGED_TRUST_DIR: trust };
  for (const key of ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SystemRoot', 'PATH', 'TMPDIR', 'TMP', 'TEMP', 'COREMAIL_LOCAL_DIR']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return async (action, fields, signal) => {
    const timeout = Number.isFinite(fields?.timeout_ms) ? fields.timeout_ms + PROCESS_GRACE_MS : 50_000;
    // Release and reconciliation workers have the request budget plus process grace to finish.
    // Force termination at that deadline so it cannot keep the host open.
    const keyedStatus = action === 'status' && typeof fields?.activation_request_id === 'string';
    const killSignal = action === 'probe' || action === 'deactivate' || keyedStatus ? 'SIGKILL' : 'SIGTERM';
    const request = execute(installation.node, [installation.program, action, '--stdin-json', '--agent-json'], {
      env, signal, timeout, killSignal,
      maxBuffer: 64 * 1024, windowsHide: true,
    });
    request.child.stdin.on('error', () => {});
    request.child.stdin.end(JSON.stringify({ protocol: installation.protocol, ...fields }));
    let reply;
    try {
      reply = JSON.parse((await request).stdout);
    } catch (error) {
      signal?.throwIfAborted();
      if (error.killed && error.code === null) {
        throw Object.assign(new Error('Coremail command timed out'), { code: 'MANAGED_TIMEOUT' });
      }
      if (error.stdout) {
        let rejected;
        try { rejected = JSON.parse(error.stdout); } catch { /* Malformed child output is a host failure. */ }
        throw Object.assign(new Error('Coremail command failed'), { code: stableCode(rejected?.code), inputInvalid: rejected?.code === 'INPUT_INVALID' });
      }
      throw new Error('Coremail command failed');
    }
    const resultAction = action === 'begin-setup' ? 'begin_setup' : action;
    if (reply.schema_version !== 1 || reply.status !== 'ready' || reply.data?.action !== resultAction
        || reply.data.protocol !== installation.protocol) {
      throw Object.assign(new Error('Coremail command returned an invalid result'), { code: stableCode(reply.code) });
    }
    return reply.data;
  };
}

async function offerConnection(ctx, { agent, signal, currentScope, command, common, probe, activeRef, installation, publishClient, repair = false }) {
  const proof = await probe();
  if (!proof || !currentScope() || !Number.isFinite(proof.expiresAt) || proof.expiresAt <= Date.now()) return false;
  const begin = new AbortController();
  const requestId = randomUUID();
  let pending;
  let watcher;
  let link;
  let expiresAt = proof.expiresAt;
  let timer;
  let finish;
  const done = new Promise((resolve) => { finish = resolve; });
  const stop = () => finish(false);
  const remind = () => {
    clearTimeout(timer);
    timer = setTimeout(() => finish(true), Math.max(0, expiresAt - Date.now()));
  };
  const current = () => Boolean(currentScope()) && Date.now() < expiresAt;
  const watchApproval = async (setupSignal) => {
    let activeProof = common.active_install ? proof : null;
    const refArgs = { active_install: activeRef, owner: common.owner };
    while (!setupSignal.aborted && current()) {
      try { await sleep(autoResumeMs(), undefined, { signal: setupSignal }); }
      catch { return; }
      if (setupSignal.aborted || !current()) return;
      if (!activeProof || activeProof.expiresAt <= Date.now()) {
        try {
          const fresh = await command('probe', { ...refArgs, timeout_ms: PROBE_MS }, setupSignal);
          if (fresh.state !== 'reachable' || !sameRef(activeRef, fresh.active_install) || typeof fresh.proof !== 'string') continue;
          activeProof = { token: fresh.proof, expiresAt: fresh.expires_at };
        } catch {
          if (setupSignal.aborted) return;
          continue;
        }
      }
      const checkId = randomUUID();
      try {
        const activated = await command('activate', { ...refArgs, request_id: checkId, proof: activeProof.token, lease_ms: 5_000 }, setupSignal);
        if (activated.state === 'running') {
          await command('deactivate', { ...refArgs, activation_request_id: checkId, timeout_ms: 10_000 }).catch(() => {});
          if (activated.mailbox !== 'login_required') return finish(true);
        }
      } catch (error) {
        if (setupSignal.aborted) return;
        if (error.code === 'MANAGED_PROOF_INVALID') activeProof = null;
      }
    }
  };
  const mount = {
    agent, current,
    describe: () => ({ setup: true, ...(repair ? { repair: true } : {}), ...(link ? { url: link, expiresAt } : pending ? { pending: true } : {}) }),
    closeWindow: () => finish(true),
    act(action) {
      if (action === 'resume' && !link) return false;
      if (action !== 'connect') {
        finish(action === 'resume');
        return true;
      }
      if (pending) return false;
      const setupSignal = AbortSignal.any([signal, begin.signal]);
      const identityHint = readIdentityHint(ctx, installation);
      const nativeMode = ctx.profileContext.name === 'heluo-desktop' && Boolean(process.env.COREMAIL_LOCAL_DIR);
      if (nativeMode) {
        expiresAt = Math.max(expiresAt, Date.now() + NATIVE_SETUP_MS);
        remind();
      }
      const started = beginSetupWithFallback(command, {
        common,
        requestId,
        proof: proof.token,
        identityHint,
        nativeMode,
        signal: setupSignal,
      });
      pending = started.then((result) => {
        if (result.state === 'connected' && result.setup_request_id === requestId && sameRef(activeRef, result.active_install)) {
          finish(true);
          return;
        }
        const url = new URL(result.setup_url);
        if (result.state !== 'setup_required' || result.setup_request_id !== requestId || !sameRef(activeRef, result.active_install)
            || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.pathname !== '/coremail/connect'
            || url.username || url.password || url.search || !/^#[a-f0-9]{64}$/u.test(url.hash)
            || !Number.isFinite(result.expires_at) || result.expires_at <= Date.now()) throw new Error('invalid Coremail connection');
        link = url.href;
        expiresAt = result.expires_at;
        remind();
        watcher = watchApproval(setupSignal);
      }).catch((error) => {
        if (!signal.aborted && !begin.signal.aborted && !SILENT.has(error.code)) ctx.logger.warn('[forge-coremail] %s', stableCode(error.code));
        stop();
      });
      return true;
    },
  };
  signal.addEventListener('abort', stop, { once: true });
  publishClient(mount);
  remind();
  try {
    return await done;
  } finally {
    publishClient(undefined);
    begin.abort();
    await pending;
    await watcher;
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
    if (pending) await command('deactivate', { ...common, setup_request_id: requestId, timeout_ms: 10_000 }).catch((error) => {
      ctx.logger.warn('[forge-coremail] %s', stableCode(error.code));
    });
  }
}

async function mountMail(ctx, installation, ref, owner, lease, signal, isActive) {
  const mail = lease.dsh_mail;
  const appRoot = mail?.[APP_ROOT_FIELD];
  const expected = join(appRoot ?? '', 'src', 'managed', 'dsh-host.js');
  if (mail?.plugin_id !== 'dsh-mail' || mail.version !== ref.version || mail.entry !== expected
      || mail.nodePath !== installation.node || mail.client_sha256 !== installation.clientSha256
      || !Number.isInteger(lease.instance?.port) || lease.instance.port < 1 || lease.instance.port > 65535) {
    throw new Error('Coremail mount does not match the approved runtime');
  }
  const root = dirname(dirname(appRoot));
  if (join(root, installation.app) !== appRoot) throw new Error('Coremail mount has an invalid runtime root');
  await verifyCoremailTree(installation, root, signal);
  signal.throwIfAborted();
  if (!isActive()) return;
  const { apply } = await import(pathToFileURL(mail.entry).href);
  signal.throwIfAborted();
  if (!isActive()) return;
  return apply(ctx, { protocol: installation.protocol, install: ref, owner,
    instance: { id: lease.instance.id, port: lease.instance.port }, grant: lease.grant,
    [APP_ROOT_FIELD]: appRoot, nodePath: installation.node, clientSha256: mail.client_sha256,
    ...(installation.protocol === 'coremail-managed-v2' && { store_id: lease.store_id }),
  }, { signal, isActive });
}

async function activate(ctx, agent, sessionId, generation, signal, home, trust, installation, publishClient, deferRelease) {
  const profile = ctx.profileContext.name;
  const command = managedCommand(installation, home, trust);
  const shared = installation.protocol === 'coremail-managed-v2';
  const status = shared ? await command('status', { candidate_install: installation.ref }, signal) : undefined;
  const ref = shared ? status.active_install : installation.ref;
  if (shared && (ref ? !sameRef(installation.activeRef, ref) : !sameRef(installation.ref, status.candidate_install))) return;
  const owner = { profile_id: profile, session_id: sessionId, generation,
    ...(shared && { host_installation_id: createHash('sha256').update(home).digest('hex') }),
  };
  const target = shared ? (ref ? 'active_install' : 'candidate_install') : 'install';
  const selected = ref ?? installation.ref;
  const common = { [target]: selected, owner };
  const scope = { profile, sessionId, generation, installId: selected.install_id };
  const currentScope = () => !signal.aborted && (!agent || (!agent.lifetimeSignal?.aborted && (agent.onDemand ? agent.isCurrent?.() === true : ctx.agents.get(sessionId) === agent)))
    ? scope : null;
  const probe = async () => {
    const result = await command('probe', { ...common, timeout_ms: PROBE_MS }, signal);
    return result.state === 'reachable' && (!shared || sameRef(selected, result[target])) && typeof result.proof === 'string'
      ? { scope, expiresAt: result.expires_at, token: result.proof } : null;
  };
  const connect = ({ repair = false } = {}) => offerConnection(ctx, { agent, signal, currentScope, command, common, probe,
    activeRef: installation.activeRef, installation, publishClient, repair });
  if (!ref) {
    if (status.state !== 'prepared') return false;
    if (agent) return connect();
    await probe();
    return false;
  }
  const initialRequestId = randomUUID();
  // A renewal that fails before adoption leaves the previous receipt held for
  // the normal teardown.
  let heldRequest = null;
  const release = async (id, priorFailure) => {
    const request = { ...common, activation_request_id: id, timeout_ms: 10_000 };
    try {
      const result = await command('deactivate', request);
      if (!shared || releaseConfirmed(result)) return;
      throw new Error('Coremail did not confirm release');
    } catch (error) {
      if (!shared) throw error;
      deferRelease(async (currentSignal) => {
        const observed = await command('status', request);
        if (currentSignal.aborted || !sameRef(ref, observed.active_install)) return false;
        if (observed.request === 'revoked' && (observed.state === 'running' || observed.state === 'stopped')) return true;
        if (!['running', 'starting', 'stopping', 'stopped'].includes(observed.state)
            || !['held', 'pending', 'revoked', 'unknown'].includes(observed.request)) return false;
        return releaseConfirmed(await command('deactivate', request));
      });
      throw Object.assign(new AggregateError(priorFailure ? [priorFailure, error] : [error],
        'Coremail activation release requires confirmation'), { code: RELEASE_UNCONFIRMED });
    }
  };
  const releaseHeld = async () => {
    const id = heldRequest;
    heldRequest = null;
    if (id !== null) await release(id);
  };
  const acquire = async (id, proof, { previous, revokeMount } = {}) => {
    let result;
    try {
      result = await command('activate', { ...common, request_id: id, proof: proof.token, lease_ms: LEASE_MS,
        ...(previous && { renew_grant: previous }),
      }, signal);
      if (shared && !sameRef(ref, result.active_install)) throw new Error('invalid Coremail active installation');
    } catch (error) {
      revokeMount?.();
      // A canceled or timed-out request can have obtained a holder before losing its reply.
      if (signal.aborted || !SILENT.has(error.code) || error.code === 'MANAGED_TIMEOUT') {
        await release(id, error).catch((releaseError) => {
          if (shared) throw releaseError;
        });
      }
      throw error;
    }
    if (shared && agent && result.mailbox === 'login_required') {
      revokeMount?.();
      // Complete this request's cleanup once, even if the host stops during release.
      await release(id);
      throw Object.assign(new Error('Coremail login required'), { code: 'MANAGED_LOGIN_REQUIRED' });
    }
    heldRequest = id;
    return result;
  };
  return runManagedActivation({
    signal, requestId: initialRequestId, readScope: currentScope, probe,
    async acquire(_scope, proof, { requestId }) {
      const value = await acquire(requestId, proof);
      return { scope, requestId, owned: true, healthy: healthy(value), value,
        proofExpiresAt: proof.expiresAt };
    },
    async withMount(lease, { commit, isActive, revoke, refreshProof }) {
      if (!commit()) return;
      let value = lease.value;
      let proofExpires = lease.proofExpiresAt;
      let mount;
      let mountLifetime;
      let mountDeadline;
      const remaining = () => Math.min(value.expires_at, proofExpires) - Date.now();
      const current = () => isActive() && !mountLifetime?.signal.aborted && remaining() > 0;
      const abortMount = () => {
        clearTimeout(mountDeadline);
        mountLifetime?.abort();
      };
      const revokeMount = () => {
        revoke();
        abortMount();
        publishClient(undefined);
      };
      const scheduleMountDeadline = () => {
        clearTimeout(mountDeadline);
        const lifetime = mountLifetime;
        mountDeadline = setTimeout(() => lifetime.abort(), Math.max(1, remaining())).unref();
      };
      const mountClient = async () => {
        mountLifetime = new AbortController();
        const mountSignal = AbortSignal.any([signal, mountLifetime.signal]);
        const currentMount = () => !mountSignal.aborted && current();
        scheduleMountDeadline();
        try {
          mount = await mountMail(ctx, installation, ref, owner, value, mountSignal, currentMount);
        } catch (error) {
          if (!mountSignal.aborted) throw error;
        }
        if (MANAGED_CLIENT_PATH.test(mount?.client_url ?? '') && currentMount()) {
          publishClient({ agent, url: mount.client_url, current: currentMount });
        }
      };
      try {
        if (agent) await mountClient();
        while ((!agent || mount) && current()) {
          await sleep(Math.max(1, Math.floor(remaining() / 2)), undefined, { signal });
          if (!current()) return;
          const proof = await probe();
          if (!proof || !current()) return;
          const next = await acquire(randomUUID(), proof, { previous: value.grant, revokeMount });
          if (!current() || !healthy(next) || !refreshProof(proof)) return;
          const replaced = mount && (next.grant !== value.grant || next.instance.id !== value.instance.id);
          if (replaced) {
            abortMount();
            publishClient(undefined);
            await mount.dispose();
            mount = undefined;
          }
          value = next;
          proofExpires = proof.expiresAt;
          if (replaced) await mountClient();
          else if (mount) scheduleMountDeadline();
        }
      } finally {
        revokeMount();
        await mount?.dispose();
      }
    },
    release: releaseHeld,
  }).catch((error) => {
    if (shared && error.code === RELEASE_UNCONFIRMED) return true;
    if (shared && agent && (error.code === 'MANAGED_CONSENT_REQUIRED' || error.code === 'MANAGED_LOGIN_REQUIRED') && currentScope()) {
      return connect({ repair: error.code === 'MANAGED_LOGIN_REQUIRED' });
    }
    throw error;
  });
}

export function apply(ctx) {
  const profile = ctx.profileContext.name;
  const { coremail: approved } = privateRelease;
  if (!PROFILES.has(profile) || !approved) return;
  const trustOverride = process.env.COREMAIL_MANAGED_TRUST_DIR;
  let requested;
  let browserSession;
  let demandSession;
  let controller;
  let clientMount;
  let pending = Promise.resolve();
  let generation = 0;
  const unconfirmed = new Set();
  const deferRelease = (confirm) => {
    if (unconfirmed.size === 0) ctx.logger.warn('[forge-coremail] %s', RELEASE_UNCONFIRMED);
    unconfirmed.add(confirm);
  };
  const confirmReleases = async (signal) => {
    for (const confirm of unconfirmed) {
      if (signal.aborted) return false;
      // Keep the original request for the next poll if the service does not confirm it.
      if (await confirm(signal).catch(() => false)) unconfirmed.delete(confirm);
    }
    return !signal.aborted && unconfirmed.size === 0;
  };
  const environment = realpath(process.env.DSH_HOME ?? join(homedir(), '.dsh'))
    .then(async (home) => [home, await locateCoremailTrust(home, trustOverride)]);
  const effectController = new AbortController();
  let prepared;
  let statusCache = null;
  let statusProbe = null;
  let onboardingConnect = null;

  async function ensurePrepared(callSignal) {
    const [home, trust] = await environment;
    if (trust === null) return null;
    try {
      prepared ??= await readCoremailInstallation(home, profile, trust, callSignal, approved);
      return prepared ? { home, trust, installation: prepared } : null;
    } catch {
      return null;
    }
  }

  async function runOnboardingStatusProbe() {
    const probeSignal = AbortSignal.any([effectController.signal, AbortSignal.timeout(PROBE_MS + PROCESS_GRACE_MS)]);
    const envInfo = await ensurePrepared(probeSignal);
    if (!envInfo) return { available: false, reachable: false, state: 'unavailable' };
    const { home, trust, installation } = envInfo;
    const hintEmail = readIdentityHint(ctx, installation)?.email;
    const command = managedCommand(installation, home, trust);
    const shared = installation.protocol === 'coremail-managed-v2';
    let status;
    try {
      status = shared ? await command('status', { candidate_install: installation.ref }, probeSignal) : undefined;
    } catch (error) {
      if (SILENT.has(error?.code) && error.code.startsWith('MANAGED_PROBE_')) {
        return { available: true, reachable: false, state: 'unreachable', ...(hintEmail ? { accountHint: hintEmail } : {}), error: stableCode(error.code) };
      }
      return { available: false, reachable: false, state: 'unavailable' };
    }
    const ref = shared ? status.active_install : installation.ref;
    if (!ref && shared && status.state !== 'prepared') {
      return { available: false, reachable: false, state: 'unavailable' };
    }
    const selected = ref ?? installation.ref;
    const target = shared ? (ref ? 'active_install' : 'candidate_install') : 'install';
    const owner = {
      profile_id: profile,
      session_id: 'onboarding-status',
      generation: 1,
      ...(shared && { host_installation_id: createHash('sha256').update(home).digest('hex') }),
    };
    let probed;
    try {
      probed = await command('probe', { [target]: selected, owner, timeout_ms: PROBE_MS }, probeSignal);
    } catch (error) {
      return {
        available: true,
        reachable: false,
        state: 'unreachable',
        ...(hintEmail ? { accountHint: hintEmail } : {}),
        error: stableCode(error?.code),
      };
    }
    if (probed.state !== 'reachable' || typeof probed.proof !== 'string') {
      return { available: true, reachable: false, state: 'unreachable', ...(hintEmail ? { accountHint: hintEmail } : {}) };
    }
    if (!ref) {
      return { available: true, reachable: true, state: 'unconnected', ...(hintEmail ? { accountHint: hintEmail } : {}) };
    }
    const checkId = randomUUID();
    try {
      const activated = await command('activate', {
        [target]: selected,
        owner,
        request_id: checkId,
        proof: probed.proof,
        lease_ms: 5_000,
      }, probeSignal);
      await command('deactivate', {
        [target]: selected,
        owner,
        activation_request_id: checkId,
        timeout_ms: 10_000,
      }).catch(() => {});
      const state = activated.state === 'running' && activated.mailbox !== 'login_required' ? 'connected' : 'login_required';
      return { available: true, reachable: true, state, ...(hintEmail ? { accountHint: hintEmail } : {}) };
    } catch (error) {
      if (error?.code === 'MANAGED_CONSENT_REQUIRED') {
        return { available: true, reachable: true, state: 'unconnected', ...(hintEmail ? { accountHint: hintEmail } : {}) };
      }
      if (error?.code === 'MANAGED_LOGIN_REQUIRED') {
        return { available: true, reachable: true, state: 'login_required', ...(hintEmail ? { accountHint: hintEmail } : {}) };
      }
      if (error?.code?.startsWith('MANAGED_PROBE_')) {
        return { available: true, reachable: false, state: 'unreachable', ...(hintEmail ? { accountHint: hintEmail } : {}), error: stableCode(error.code) };
      }
      return { available: true, reachable: true, state: 'unconnected', ...(hintEmail ? { accountHint: hintEmail } : {}) };
    }
  }

  async function getOnboardingStatus({ force = false } = {}) {
    const cachedHint = prepared ? readIdentityHint(ctx, prepared)?.email : undefined;
    if (clientMount?.current?.()) {
      const desc = clientMount.describe?.();
      if (desc && desc.setup !== true) {
        return { available: true, reachable: true, state: 'connected', ...(cachedHint ? { accountHint: cachedHint } : {}) };
      }
      if (desc?.pending === true) {
        return { available: true, reachable: true, state: 'connecting', ...(cachedHint ? { accountHint: cachedHint } : {}) };
      }
      if (desc?.repair === true) {
        return { available: true, reachable: true, state: 'login_required', ...(cachedHint ? { accountHint: cachedHint } : {}) };
      }
    }
    if (onboardingConnect !== null) {
      return { available: true, reachable: true, state: 'connecting', ...(cachedHint ? { accountHint: cachedHint } : {}) };
    }
    if (!force && statusCache && statusCache.expiresAt > Date.now()) {
      return statusCache.value;
    }
    if (statusProbe !== null) return statusProbe;
    statusProbe = runOnboardingStatusProbe()
      .then((value) => {
        if (!effectController.signal.aborted) {
          statusCache = { value, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
        }
        return value;
      })
      .finally(() => {
        statusProbe = null;
      });
    return statusProbe;
  }

  const run = async (agent, sessionId, ownGeneration, signal, publishClient) => {
    try {
      const [home, trust] = await environment;
      if (trust === null) return;
      while (!signal.aborted) {
        try {
          if (await confirmReleases(signal)) {
            prepared ??= await readCoremailInstallation(home, profile, trust, signal, approved);
            if (prepared && await activate(ctx, agent, sessionId, ownGeneration, signal, home, trust, prepared, publishClient, deferRelease)) continue;
          }
        } catch (error) {
          if (signal.aborted) {
            if (error.code === RELEASE_UNCONFIRMED) ctx.logger.warn('[forge-coremail] %s', RELEASE_UNCONFIRMED);
            return;
          }
          if (!SILENT.has(error.code)) throw error;
        }
        await sleep(prepared ? RETRY_MS : 5_000, undefined, { signal });
      }
    } catch (error) {
      if (!signal.aborted) ctx.logger.warn('[forge-coremail] %s', stableCode(error.code));
    }
  };
  const newestAgent = (excluded) => ctx.agents.list().findLast((agent) => agent !== excluded
    && sessionOf(agent) && !agent.lifetimeSignal?.aborted);
  const start = (agent, initial = false) => {
    if (!initial && requested === agent) return;
    requested = agent;
    controller?.abort();
    if (!agent && !initial) return;
    controller = new AbortController();
    const { signal } = controller;
    const sessionId = sessionOf(agent) ?? randomUUID();
    const ownGeneration = ++generation;
    pending = pending.then(() => run(agent, sessionId, ownGeneration, signal, (mount) => { clientMount = mount; }));
  };

  async function handleOnboardingConnect({ action }) {
    if (action === 'cancel') {
      onboardingConnect?.controller.abort();
      statusCache = null;
      return { statusCode: 202, body: { ok: true, state: 'cancelled' } };
    }
    if (onboardingConnect !== null) {
      return { statusCode: 202, body: { ok: true, state: 'connecting' } };
    }
    statusCache = null;
    const connectCtrl = new AbortController();
    const connectSignal = AbortSignal.any([effectController.signal, connectCtrl.signal]);
    const job = (async () => {
      let command;
      let common;
      let requestId;
      let identityHint;
      let setupCalled = false;
      try {
        const envInfo = await ensurePrepared(connectSignal);
        if (!envInfo) {
          statusCache = { value: { available: false, reachable: false, state: 'unavailable' }, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
          return;
        }
        const { home, trust, installation } = envInfo;
        command = managedCommand(installation, home, trust);
        const shared = installation.protocol === 'coremail-managed-v2';
        const status = shared ? await command('status', { candidate_install: installation.ref }, connectSignal) : undefined;
        const ref = shared ? status.active_install : installation.ref;
        if (!ref && shared && status.state !== 'prepared') {
          statusCache = { value: { available: false, reachable: false, state: 'unavailable' }, expiresAt: Date.now() + STATUS_CACHE_TTL_MS };
          return;
        }
        const selected = ref ?? installation.ref;
        const target = shared ? (ref ? 'active_install' : 'candidate_install') : 'install';
        const owner = {
          profile_id: profile,
          session_id: `onboarding-${randomUUID()}`,
          generation: 1,
          ...(shared && { host_installation_id: createHash('sha256').update(home).digest('hex') }),
        };
        common = { [target]: selected, owner };
        identityHint = readIdentityHint(ctx, installation);
        const probed = await command('probe', { ...common, timeout_ms: PROBE_MS }, connectSignal);
        if (probed.state !== 'reachable' || typeof probed.proof !== 'string') {
          statusCache = {
            value: { available: true, reachable: false, state: 'unreachable', ...(identityHint?.email ? { accountHint: identityHint.email } : {}) },
            expiresAt: Date.now() + STATUS_CACHE_TTL_MS,
          };
          return;
        }
        requestId = randomUUID();
        setupCalled = true;
        const nativeMode = profile === 'heluo-desktop' && Boolean(process.env.COREMAIL_LOCAL_DIR);
        const result = await beginSetupWithFallback(command, {
          common,
          requestId,
          proof: probed.proof,
          identityHint,
          nativeMode,
          signal: connectSignal,
        });
        if (result.state === 'connected') {
          statusCache = {
            value: { available: true, reachable: true, state: 'connected', ...(identityHint?.email ? { accountHint: identityHint.email } : {}) },
            expiresAt: Date.now() + STATUS_CACHE_TTL_MS,
          };
          const targetAgent = requested ?? newestAgent();
          if (targetAgent) start(targetAgent, true);
        } else if (result.state === 'setup_required') {
          statusCache = {
            value: {
              available: true,
              reachable: true,
              state: 'unconnected',
              ...(identityHint?.email ? { accountHint: identityHint.email } : {}),
              error: 'COREMAIL_MANUAL_SETUP_REQUIRED',
            },
            expiresAt: Date.now() + STATUS_CACHE_TTL_MS,
          };
        }
      } catch (error) {
        if (!connectSignal.aborted) {
          if (!SILENT.has(error?.code)) {
            ctx.logger.warn('[forge-coremail] %s', stableCode(error?.code));
          }
          const probeError = typeof error?.code === 'string' && error.code.startsWith('MANAGED_PROBE_');
          statusCache = {
            value: {
              available: true,
              reachable: !probeError,
              state: probeError ? 'unreachable' : 'unconnected',
              ...(identityHint?.email ? { accountHint: identityHint.email } : {}),
              error: stableCode(error?.code),
            },
            expiresAt: Date.now() + STATUS_CACHE_TTL_MS,
          };
        }
      } finally {
        if (setupCalled && command && common && requestId) {
          await command('deactivate', { ...common, setup_request_id: requestId, timeout_ms: 10_000 }).catch(() => {});
        }
        if (onboardingConnect?.controller === connectCtrl) {
          onboardingConnect = null;
        }
      }
    })();
    onboardingConnect = { controller: connectCtrl, promise: job };
    return { statusCode: 202, body: { ok: true, state: 'connecting' } };
  }

  const canStandby = () => Boolean(prepared) && (!hasIamService(ctx) || hasReadyIamSession(ctx));
  const getDemandAgent = (sessionId) => (demandSession?.id === sessionId ? demandSession.agent : undefined);
  const activateOnDemand = (sessionId) => {
    if (!canStandby()) return false;
    browserSession = sessionId;
    if (demandSession?.id === sessionId) {
      start(demandSession.agent);
      return true;
    }
    const demandAgent = {
      session: { header: { id: sessionId } },
      onDemand: true,
      isCurrent: () => demandSession?.agent === demandAgent,
    };
    demandSession = { id: sessionId, agent: demandAgent };
    start(demandAgent, true);
    return true;
  };
  ctx.on('agent/created', ({ agent }) => {
    if (demandSession?.id === sessionOf(agent)) demandSession = undefined;
    if (!browserSession || sessionOf(agent) === browserSession) start(agent);
  });
  ctx.on('agent/disposed', ({ agent }) => {
    if (requested === agent) start(browserSession ? undefined : newestAgent(agent));
  });
  const stopEndpoint = registerClientEndpoint(ctx, (sessionId, agent) => {
    browserSession = sessionId;
    if (demandSession && demandSession.id !== sessionId) demandSession = undefined;
    start(agent);
  }, () => clientMount, {
    getStatus: getOnboardingStatus,
    connect: handleOnboardingConnect,
    canStandby,
    getDemandAgent,
    activateOnDemand,
  });
  start(newestAgent(), true);
  ctx.effect(() => () => {
    demandSession = undefined;
    stopEndpoint();
    effectController.abort();
    onboardingConnect?.controller.abort();
    controller?.abort();
    return Promise.allSettled([pending, onboardingConnect?.promise].filter(Boolean));
  });
}
