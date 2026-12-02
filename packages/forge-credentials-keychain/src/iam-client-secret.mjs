import { decodeRecord as decodeCredentialRecord } from './provider.mjs';
import { assertCredentialValue, IAM_CLIENT_SECRET_RECORD_SCOPE } from './text.mjs';
import { isPackagedIamBinding, matchesPackagedIamBinding, readPackagedIamClientSecret } from './iam-client-bootstrap.mjs';

const IAM_SESSION_RECORD_KEY = 'heluo-iam/session';
const METHOD = new Set(['client_secret_basic', 'client_secret_post']);
const REF = /^[a-z][a-z0-9-]*$/u;
const recordKey = (recordPrefix, ref) => `${recordPrefix}${IAM_CLIENT_SECRET_RECORD_SCOPE}/${ref}`;
const validBinding = ({ issuer, clientId, ref, method }) =>
  typeof ref === 'string' && REF.test(ref) && METHOD.has(method)
  && typeof issuer === 'string' && issuer.length > 0 && typeof clientId === 'string' && clientId.length > 0;
const matches = (payload, scope) => payload?.issuer === scope.issuer && payload.clientId === scope.clientId
  && payload.method === scope.method;
const bindingMismatch = () => Object.assign(new Error('stored IAM client secret does not match the expected binding'),
  { code: 'IAM_CLIENT_SECRET_BINDING_MISMATCH' });

function decodeRecord(value) {
  try { return JSON.parse(value); }
  catch {
    throw Object.assign(new Error('stored IAM client secret record is invalid'), { code: 'KEYCHAIN_RECORD_INVALID' });
  }
}

function boundSecretPayload(pinned, scope) {
  const record = decodeRecord(pinned.value);
  const payload = record?.payload;
  if (record?.kind !== 'grant' || !matches(payload, scope)
    || typeof payload.value !== 'string' || !payload.value.length) return undefined;
  const packaged = Object.hasOwn(payload, 'bootstrap');
  if (Object.keys(payload).length !== (packaged ? 5 : 4) || (packaged && !isPackagedIamBinding(payload.bootstrap))) return undefined;
  return payload;
}

/** `selectBinding` synchronously projects the binding of a usable confidential grant. */
export function readIamSession(records, recordPrefix, selectBinding) {
  return records.withRecordAndPin(`${recordPrefix}${IAM_SESSION_RECORD_KEY}`, (raw, readPin) => {
    const record = raw === undefined ? undefined : decodeCredentialRecord(IAM_SESSION_RECORD_KEY, raw);
    const binding = selectBinding(record);
    if (binding === undefined) return { record, clientSecretCurrent: true };
    if (!validBinding(binding)) return { record, clientSecretCurrent: false };
    const pinned = readPin(recordKey(recordPrefix, binding.ref));
    // The offline reader confirms the grant revision without returning the client secret.
    const clientSecretCurrent = pinned !== undefined && pinned.revision === binding.revision
      && boundSecretPayload(pinned, binding) !== undefined;
    return { record, clientSecretCurrent };
  });
}

export function createIamClientSecretSource(records, { recordPrefix }) {
  const snapshots = new WeakMap();
  return Object.freeze({
    // Only an explicit first-sign-in opt-in can initialize a missing record.
    async read(scope, { allowBootstrap = false } = {}) {
      if (!validBinding(scope)) return undefined;
      const key = recordKey(recordPrefix, scope.ref);
      let pinned = await records.pin(key);
      if (!pinned && allowBootstrap === true) {
        const seed = await readPackagedIamClientSecret(scope);
        if (seed === undefined) return undefined;
        await storeIamClientSecret(records, { recordPrefix }, scope, seed.value, { onlyIfMissing: true, bootstrap: seed.bootstrap });
        pinned = await records.pin(key);
      }
      if (!pinned) return undefined;
      const payload = boundSecretPayload(pinned, scope);
      if (!payload || (payload.bootstrap && !matchesPackagedIamBinding(payload.bootstrap, scope))) return undefined;
      const snapshot = Object.freeze({
        issuer: scope.issuer, clientId: scope.clientId, ref: scope.ref, revision: pinned.revision, value: payload.value,
      });
      snapshots.set(snapshot, pinned);
      return snapshot;
    },
    isCurrent(snapshot) { return snapshots.get(snapshot)?.isCurrent() === true; },
    async retryRead(snapshot, check) { return snapshots.get(snapshot)?.retryRead(check); },
  });
}

export async function storeIamClientSecret(records, { recordPrefix }, scope, value, {
  previousBinding, onlyIfMissing = false, bootstrap,
} = {}) {
  const { issuer, clientId, method, ref } = scope;
  const binding = { issuer, clientId, method, ref };
  const url = typeof issuer === 'string' && URL.canParse(issuer) ? new URL(issuer) : undefined;
  const replacing = previousBinding !== undefined;
  const expected = replacing ? { ...previousBinding, ref } : binding;
  if (!validBinding(binding) || !url || !['https:', 'http:'].includes(url.protocol)
    || url.username || url.password || /[?#]/u.test(url.href)
    || (replacing && !validBinding(expected))) {
    throw Object.assign(new Error('invalid IAM client secret binding'), { code: 'IAM_CLIENT_SECRET_CONFIG_INVALID' });
  }
  assertCredentialValue(value);
  const key = recordKey(recordPrefix, ref);
  // A failed repair must not initialize a new store. Recheck the binding under the write lock.
  if (replacing && (await records.pin(key)) === undefined) throw bindingMismatch();
  await records.modify(key, (tx) => {
    const raw = tx.get();
    // An administrator or another Host may have populated this record since
    // the initial read. Keep it intact and let the caller's next pin check its binding.
    if (onlyIfMissing && raw !== undefined) return;
    const record = raw === undefined ? undefined : decodeRecord(raw);
    if ((replacing || record !== undefined)
      && (record?.kind !== 'grant' || !matches(record.payload, expected))) throw bindingMismatch();
    // Rotation keeps the endpoints approved for the packaged credential.
    const pinnedBootstrap = record?.payload.bootstrap ?? bootstrap;
    tx.set(JSON.stringify({ kind: 'grant', payload: { issuer, clientId, method, value,
      ...(pinnedBootstrap === undefined ? {} : { bootstrap: pinnedBootstrap }) } }));
  });
}
