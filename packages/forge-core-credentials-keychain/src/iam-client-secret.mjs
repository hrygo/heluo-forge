import { createHash } from 'node:crypto';
import { decodeRecord as decodeCredentialRecord } from './provider.mjs';
import { assertCredentialValue, IAM_CLIENT_SECRET_RECORD_SCOPE } from './text.mjs';

const IAM_SESSION_RECORD_KEY = 'heluo-iam/session';
const DESKTOP_IAM_SESSION_RECORD_KEY = 'heluo-iam/desktop-session';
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

function boundSecretValue(record, scope) {
  const payload = record?.payload;
  if (record?.kind !== 'grant' || !matches(payload, scope) || Object.keys(payload).length !== 4
    || typeof payload.value !== 'string' || !payload.value.length) return undefined;
  return payload.value;
}

/** `selectBinding` synchronously projects the binding of a usable confidential grant. */
export function readIamSession(records, recordPrefix, selectBinding, desktop) {
  const key = desktop === true ? DESKTOP_IAM_SESSION_RECORD_KEY : IAM_SESSION_RECORD_KEY;
  return records.withRecordAndPin(`${recordPrefix}${key}`, (raw, readPin) => {
    const record = raw === undefined ? undefined : decodeCredentialRecord(key, raw);
    const binding = selectBinding(record);
    if (binding === undefined) return { record, clientSecretCurrent: true };
    if (!validBinding(binding)) return { record, clientSecretCurrent: false };
    const pinned = readPin(recordKey(recordPrefix, binding.ref));
    const clientSecretCurrent = pinned !== undefined && pinned.revision === binding.revision
      && boundSecretValue(decodeRecord(pinned.value), binding) !== undefined;
    return { record, clientSecretCurrent };
  });
}

/** Internal install verification. Confirm only the bound record's presence. */
export async function matchesDeliveryClientSecret(records, recordPrefix, ref, digest) {
  if (typeof ref !== 'string' || !REF.test(ref) || !/^[0-9a-f]{64}$/u.test(digest ?? '')) return false;
  const pinned = await records.pin(recordKey(recordPrefix, ref));
  if (pinned === undefined) return false;
  const record = decodeRecord(pinned.value);
  const { issuer, clientId, method } = record?.payload ?? {};
  const scope = { issuer, clientId, method, ref };
  if (!validBinding(scope) || boundSecretValue(record, scope) === undefined) return false;
  const actual = createHash('sha256').update(JSON.stringify([issuer, clientId, method, ref])).digest('hex');
  return actual === digest && pinned.isCurrent() === true;
}

export function createIamClientSecretSource(records, { recordPrefix }) {
  const snapshots = new WeakMap();
  return Object.freeze({
    async read(scope) {
      if (!validBinding(scope)) return undefined;
      const pinned = await records.pin(recordKey(recordPrefix, scope.ref));
      if (!pinned) return undefined;
      const value = boundSecretValue(decodeRecord(pinned.value), scope);
      if (value === undefined) return undefined;
      const snapshot = Object.freeze({
        issuer: scope.issuer, clientId: scope.clientId, ref: scope.ref, revision: pinned.revision, value,
      });
      snapshots.set(snapshot, pinned);
      return snapshot;
    },
    isCurrent(snapshot) { return snapshots.get(snapshot)?.isCurrent() === true; },
    async retryRead(snapshot, check) { return snapshots.get(snapshot)?.retryRead(check); },
  });
}

export async function storeIamClientSecret(
  records, { recordPrefix }, scope, value, previousBinding, assertCurrent, { preserveIfUnchanged = false } = {},
) {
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
    const record = raw === undefined ? undefined : decodeRecord(raw);
    if ((replacing || record !== undefined)
      && (record?.kind !== 'grant' || !matches(record.payload, expected))) throw bindingMismatch();
    // Reinstalling with an identical secret must keep the existing envelope and revision so active sessions stay valid.
    if (preserveIfUnchanged && !replacing && record !== undefined && record.payload.value === value) return;
    tx.set(JSON.stringify({ kind: 'grant', payload: { issuer, clientId, method, value } }));
  }, assertCurrent);
}
