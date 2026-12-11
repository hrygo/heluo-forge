/**
 * The boot's one employee-package verification: callers that arrive together
 * share it, a later ask reuses the answer, and a retry, a reset or a fresh ask
 * checks the files again.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createAssetVerifier } from '../src/shell/asset-verifier.mjs';

const assetsAt = (manifestDigest = 'a'.repeat(64)) => ({ directory: '/package', manifestDigest });

test('concurrent and later asks share one verification until reset or a fresh ask', async () => {
  const identified = { directory: '/package', manifestDigest: 'a'.repeat(64) };
  const verified = [];
  let identifies = 0;
  const verifier = createAssetVerifier({
    identifyAssets: async () => { identifies += 1; return identified; },
    locateAssets: async () => { verified.push(performance.now()); return assetsAt(); },
  });

  const [first, second] = await Promise.all([verifier.verify(), verifier.verify()]);
  assert.equal(first, second);
  assert.equal(verified.length, 1, 'two callers arriving together check the files once');
  assert.equal(identifies, 2, 'each ask only reads the manifest to name the package');

  await verifier.verify();
  assert.equal(verified.length, 1, 'the boot answer is reused');

  await verifier.verify({ fresh: true });
  assert.equal(verified.length, 2, 'a fresh ask checks the files again');

  verifier.reset();
  await verifier.verify();
  assert.equal(verified.length, 3, 'a reset forgets the answer');
});

test('a package that failed to verify is not an answer for the next ask', async () => {
  let attempts = 0;
  const verifier = createAssetVerifier({
    identifyAssets: async () => ({ directory: '/package', manifestDigest: 'a'.repeat(64) }),
    locateAssets: async () => {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('broken package'), { code: 'ASSETS_INVALID' });
      return assetsAt();
    },
  });
  await assert.rejects(verifier.verify(), { code: 'ASSETS_INVALID' });
  assert.equal((await verifier.verify()).directory, '/package');
  assert.equal(attempts, 2, 'the second ask checks the files instead of replaying the failure');
});

test('a package that changed since the last answer is verified again', async () => {
  let digest = 'a'.repeat(64);
  let verifications = 0;
  const verifier = createAssetVerifier({
    identifyAssets: async () => ({ directory: '/package', manifestDigest: digest }),
    locateAssets: async () => {
      verifications += 1;
      return assetsAt(digest);
    },
  });
  await verifier.verify();
  digest = 'b'.repeat(64);
  await verifier.verify();
  assert.equal(verifications, 2, 'one verification cannot answer for two different packages');
});

test('each actual verification reports when it began', async () => {
  const starts = [];
  const verifier = createAssetVerifier({
    identifyAssets: async () => ({ directory: '/package', manifestDigest: 'a'.repeat(64) }),
    locateAssets: async () => assetsAt(),
    onVerified: (startedAt) => starts.push(startedAt),
  });
  await verifier.verify();
  await verifier.verify();
  assert.equal(starts.length, 1, 'reusing an answer is not a verification');
  await verifier.verify({ fresh: true });
  assert.equal(starts.length, 2);
  assert.equal(starts.every((startedAt) => typeof startedAt === 'number'), true);
});
