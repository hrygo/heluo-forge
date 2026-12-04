import { IamError } from './errors.mjs';
import { safeMessage } from './service-helpers.mjs';
import { createGatewayCredentialStore, createGrantStore, createModelSelectionStore, DESKTOP_GRANT_KEY } from './store.mjs';

/**
 * The credentials provider and everything derived from it.
 *
 * One owner for the provider handles and their caches: revoking the provider,
 * reopening it after a swap, and the atomic-write verification all mutate the
 * same nine fields, and splitting that across call sites is what let a stale
 * gateway summary survive a revocation in the first place.
 */
export function createServiceStore({ options }) {
  let store = null;
  let storeCredentials = null;
  let storeError = null;
  let gatewayStore = null;
  let modelSelectionStore = null;
  let gatewaySummary = null;
  let gatewayLoadedAt = 0;
  let gatewayLoading = null;
  // Bumped whenever the credentials provider changes, so an in-flight read from
  // the previous provider cannot repopulate the summary after revocation.
  let gatewayEpoch = 0;
  let samplingAtomicBinding = false;

  function ensure() {
    let credentials;
    try {
      credentials = typeof options.getCredentials === 'function'
        ? options.getCredentials()
        : options.credentials;
    } catch {
      credentials = undefined;
    }
    if (!credentials) {
      // The provider fiber was revoked: never keep reading gateway state (and
      // possibly resolving the secret) through the previous provider.
      store = null;
      gatewayStore = null;
      modelSelectionStore = null;
      gatewaySummary = null;
      gatewayLoading = null;
      gatewayLoadedAt = 0;
      gatewayEpoch += 1;
      storeCredentials = null;
      storeError = new IamError('IAM_CREDENTIALS_UNAVAILABLE', safeMessage('IAM_CREDENTIALS_UNAVAILABLE'));
      return null;
    }
    if (store && storeCredentials === credentials) return store;
    try {
      let targetStore;
      targetStore = createGrantStore(credentials, {
        key: options.loginPresentation === 'desktop' ? DESKTOP_GRANT_KEY : undefined,
        verifyAtomicStore: (instance) => {
          try { assertAtomic(targetStore, instance); return true; } catch { return false; }
        },
      });
      store = targetStore;
      gatewayStore = createGatewayCredentialStore(credentials, {
        getGatewayAtomicStore: options.getGatewayAtomicStore,
        verifyGatewayAtomicStore: options.verifyGatewayAtomicStore,
      });
      // No secret and no joint transaction: the plain provider lock is enough.
      modelSelectionStore = createModelSelectionStore(credentials);
      gatewaySummary = null;
      gatewayLoadedAt = 0;
      gatewayLoading = null;
      gatewayEpoch += 1;
      storeCredentials = credentials;
      storeError = null;
      return store;
    } catch (cause) {
      store = null;
      gatewayStore = null;
      modelSelectionStore = null;
      gatewaySummary = null;
      gatewayLoadedAt = 0;
      gatewayLoading = null;
      gatewayEpoch += 1;
      storeCredentials = null;
      storeError = cause;
      return null;
    }
  }

  function atomicVerified(credentials) {
    try {
      if (!credentials || typeof options.verifyAtomicStore !== 'function') return false;
      const value = options.verifyAtomicStore(credentials);
      if (value && typeof value.then === 'function') Promise.resolve(value).catch(() => {});
      return value === true;
    } catch { return false; }
  }

  function atomicBindingToken(credentials) {
    const getBinding = options.getAtomicStoreBinding;
    const binding = getBinding === undefined ? options.verifyAtomicStore : getBinding.call(options, credentials);
    if (binding === null || (typeof binding !== 'object' && typeof binding !== 'function')) return null;
    if (typeof binding.then === 'function') {
      Promise.resolve(binding).catch(() => {});
      return null;
    }
    return binding;
  }

  function atomicBinding(target, credentials) {
    if (!target || !credentials || samplingAtomicBinding) return null;
    samplingAtomicBinding = true;
    try {
      const matches = () => ensure() === target && storeCredentials === credentials;
      if (!matches()) return null;
      const binding = atomicBindingToken(credentials);
      // The verifier may synchronously reenter the Host and replace either scope.
      if (binding === null || !atomicVerified(credentials) || !matches() || atomicBindingToken(credentials) !== binding) return null;
      return store === target && storeCredentials === credentials ? binding : null;
    } catch {
      // A failing binding getter offers no synchronous trust evidence.
      return null;
    } finally {
      samplingAtomicBinding = false;
    }
  }

  function assertAtomic(target, credentials) {
    if (ensure() !== target || storeCredentials !== credentials || !atomicVerified(credentials)) {
      throw new IamError('IAM_ATOMIC_STORE_UNVERIFIED', safeMessage('IAM_ATOMIC_STORE_UNVERIFIED'));
    }
  }

  function require() {
    const current = ensure();
    if (current) return current;
    throw new IamError('IAM_CREDENTIALS_UNAVAILABLE', safeMessage('IAM_CREDENTIALS_UNAVAILABLE'));
  }

  /**
   * 凭据端口：把「provider 何时就绪」留在本模块，装配点只拿端口。
   *
   * 一次保存/清除由多次 awaited 调用组成（`set` + `modifyRecord`，`deleteRecord` +
   * `unset`）。若每次调用都现取 provider，换绑恰好发生在两次调用之间就会把密文写到
   * 旧 provider、把记录写到新 provider，令牌从此不可读。因此每个完整操作先用
   * `pin()` 固定一个 provider，操作结束再核对 `isCurrent()`：绑定变了就如实报错，
   * 不让「保存成功」变成一条读不回来的记录。
   */
  function credentialsPort() {
    const unavailable = () => {
      const error = new Error('credentials storage is unavailable');
      error.code = 'KEYCHAIN_UNAVAILABLE';
      return error;
    };

    function boundTo(port) {
      const require = (method) => (...args) => {
        if (!port || typeof port[method] !== 'function') return Promise.reject(unavailable());
        return port[method](...args);
      };
      return Object.freeze({
        // A missing record is a normal state, not a storage failure.
        readRecord: (key) => (port && typeof port.readRecord === 'function'
          ? port.readRecord(key)
          : Promise.resolve(null)),
        modifyRecord: require('modifyRecord'),
        deleteRecord: require('deleteRecord'),
        set: require('set'),
        unset: require('unset'),
        resolve: require('resolve'),
        isCurrent: () => Boolean(port) && Boolean(ensure()) && storeCredentials === port,
      });
    }

    function pin() {
      return boundTo(ensure() ? storeCredentials : null);
    }

    return Object.freeze({
      readRecord: (key) => pin().readRecord(key),
      modifyRecord: (key, mutate) => pin().modifyRecord(key, mutate),
      deleteRecord: (key) => pin().deleteRecord(key),
      set: (ref, value) => pin().set(ref, value),
      unset: (ref) => pin().unset(ref),
      resolve: (ref) => pin().resolve(ref),
      pin,
      isCurrent: () => Boolean(ensure()) && Boolean(storeCredentials),
    });
  }

  return {
    credentialsPort,
    get store() { return store; },
    set store(next) { store = next; },
    get storeCredentials() { return storeCredentials; },
    set storeCredentials(next) { storeCredentials = next; },
    get storeError() { return storeError; },
    set storeError(next) { storeError = next; },
    get gatewayStore() { return gatewayStore; },
    set gatewayStore(next) { gatewayStore = next; },
    get modelSelectionStore() { return modelSelectionStore; },
    set modelSelectionStore(next) { modelSelectionStore = next; },
    get gatewaySummary() { return gatewaySummary; },
    set gatewaySummary(next) { gatewaySummary = next; },
    get gatewayLoadedAt() { return gatewayLoadedAt; },
    set gatewayLoadedAt(next) { gatewayLoadedAt = next; },
    get gatewayLoading() { return gatewayLoading; },
    set gatewayLoading(next) { gatewayLoading = next; },
    get gatewayEpoch() { return gatewayEpoch; },
    set gatewayEpoch(next) { gatewayEpoch = next; },

    ensure,
    require,
    atomicVerified,
    atomicBinding,
    assertAtomic,
  };
}
