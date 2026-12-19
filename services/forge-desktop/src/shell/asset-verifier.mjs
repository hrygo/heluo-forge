/**
 * The employee package as this boot sees it: identified by its manifest digest,
 * verified whole once, and shared by every stage that needs it — the updater's
 * optional settings, the launcher's repair, a first run and the cleanup of a
 * re-extracted delivery secret.
 *
 * Verification is asynchronous and streamed (`first-run.mjs`), so the main
 * process keeps rendering while the archives are hashed. A caller that arrives
 * while the same package is being verified waits for that verification instead
 * of starting another one. A caller that must not trust an earlier answer —
 * a retry after setup failed, a reset, or a manual launcher repair — asks for
 * `fresh: true`, and `reset()` clears the answer before another try.
 *
 * One verifier per boot, made by `shell.mjs` and shared by the controllers.
 */

import { fail } from '../errors.mjs';
import {
  identifyEmployeePackageAsync,
  locateEnterpriseAssetsAsync,
  readDesktopIamPolicy,
  readDesktopPresentation,
  readTrustedOpenPolicy,
} from '../first-run.mjs';

const keyOf = (directory, manifestDigest) => `${directory}\0${manifestDigest}`;

/**
 * @param {{platform?: string, candidates?: string[], locateAssets?: Function,
 *   identifyAssets?: Function, onVerified?: (startedAt: number, assets?: object) => void}} options
 *   `candidates` are the package directories the app ships with; `onVerified`
 *   is told the clock when an actual verification began, so the boot can report
 *   its duration.
 */
export function createAssetVerifier({
  platform = process.platform,
  candidates = [],
  locateAssets = locateEnterpriseAssetsAsync,
  identifyAssets = identifyEmployeePackageAsync,
  onVerified = () => {},
} = {}) {
  let cached = null;

  /**
   * The verified package, from this boot's single verification when it is the same one.
   *
   * `deferCoremail` verifies the core package and the structure of the digest list
   * while leaving the `components/coremail/` payload to the Coremail preparation
   * step (issue #565). A deferred answer is not a full one, so it is cached apart:
   * a later whole-package ask verifies the files again.
   */
  async function verify({ candidates: requested = candidates, fresh = false, deferCoremail = false } = {}) {
    const identified = await identifyAssets({ candidates: requested });
    if (identified === null) fail('ASSETS_NOT_FOUND', 'no employee package was found');
    const key = `${keyOf(identified.directory, identified.manifestDigest)}\0${deferCoremail ? 'deferred' : 'whole'}`;
    if (!fresh && cached?.key === key) return cached.promise;
    const startedAt = performance.now();
    const entry = { key, promise: null, settings: null };
    entry.promise = Promise.resolve()
      .then(() => locateAssets({ candidates: [identified.directory], platform, deferCoremail }))
      .then(
        (assets) => {
          onVerified(startedAt, assets);
          return assets;
        },
        (error) => {
          // A package that did not verify is not an answer for the next ask.
          if (cached === entry) cached = null;
          onVerified(startedAt);
          throw error;
        },
      );
    cached = entry;
    return entry.promise;
  }

  /**
   * The package's optional settings, read from the directory just verified.
   * They are held with that verification, so the updater's early read and a
   * first run's read of the same file do not parse it twice.
   */
  function settings(assets) {
    // The settings do not depend on the verification scope: a deferred answer of
    // the same package can serve them as well as a whole one.
    const probe = `${keyOf(assets.directory, assets.manifestDigest)}\0`;
    if (cached !== null && cached.key.startsWith(probe)) {
      cached.settings ??= Object.freeze({
        iamDisplayName: readDesktopPresentation(assets.directory).iamDisplayName,
        allowedHttpOrigin: readDesktopIamPolicy(assets.directory).allowedHttpOrigin,
        trustedOpen: readTrustedOpenPolicy(assets.directory),
      });
      return cached.settings;
    }
    return Object.freeze({
      iamDisplayName: readDesktopPresentation(assets.directory).iamDisplayName,
      allowedHttpOrigin: readDesktopIamPolicy(assets.directory).allowedHttpOrigin,
      trustedOpen: readTrustedOpenPolicy(assets.directory),
    });
  }

  /** Forget the verified package: the next `verify()` checks the files again. */
  function reset() {
    cached = null;
  }

  return { verify, settings, reset };
}
