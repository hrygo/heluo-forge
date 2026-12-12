import { IamError } from './errors.mjs';
import { parseGrant, validateGrant } from './record.mjs';

const REQUIRED_METHODS = ['read', 'write', 'clear'];

/**
 * Validate a pluggable TokenStore implementation.
 * Implementations may back storage with Electron safeStorage, OS keychain,
 * or memory-only fallback when secure storage is unavailable.
 */
export function assertTokenStore(store) {
  if (!store || typeof store !== 'object') {
    throw new IamError('IAM_CREDENTIALS_UNAVAILABLE', 'TokenStore must be an object');
  }
  for (const method of REQUIRED_METHODS) {
    if (typeof store[method] !== 'function') {
      throw new IamError('IAM_CREDENTIALS_UNAVAILABLE', `TokenStore.${method} must be a function`);
    }
  }
  return store;
}

/**
 * Memory-only TokenStore fallback (e.g. Linux desktop without libsecret/kwallet
 * or isolated unit tests). Never persists refresh tokens or secrets to disk.
 */
export function createMemoryTokenStore({ initialGrant = null } = {}) {
  let stored = initialGrant ? structuredClone(initialGrant) : null;

  return {
    isPersistent: false,
    async read() {
      if (!stored) return null;
      const parsed = parseGrant(stored);
      return parsed.ok ? structuredClone(parsed.value) : null;
    },
    async write(grant) {
      const validation = validateGrant(grant);
      if (!validation.ok) {
        throw new IamError('IAM_INVALID_GRANT', 'refusing to store an invalid IAM grant', {
          errors: validation.errors,
        });
      }
      stored = structuredClone(validation.value);
    },
    async clear() {
      stored = null;
    },
  };
}
