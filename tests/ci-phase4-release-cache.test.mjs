import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkReleaseBundleWorkflow } from '../scripts/lib/repo-rules.mjs';

const releaseWorkflow = readFileSync(new URL('../.github/workflows/release-bundle.yml', import.meta.url), 'utf8');

test('release-bundle.yml satisfies checkReleaseBundleWorkflow and pins all actions/cache to 40-char SHA', () => {
  const problems = checkReleaseBundleWorkflow(releaseWorkflow.replace(/\r$/gm, '').split('\n'));
  assert.deepEqual(problems, []);

  const cacheUses = [...releaseWorkflow.matchAll(/uses:\s*(actions\/cache@[^\s#]+)/gu)].map((m) => m[1]);
  assert.equal(cacheUses.length, 9, 'expected 4 pnpm-store + 4 runtime-tgz + 1 win-pulsar caches');
  for (const ref of cacheUses) {
    assert.match(ref, /^actions\/cache@[0-9a-f]{40}$/u, ref);
  }
});

test('release-bundle.yml uses isolated release- prefixed exact cache keys without restore-keys', () => {
  assert.doesNotMatch(releaseWorkflow, /restore-keys:/u);
  const keys = [...releaseWorkflow.matchAll(/^\s*key:\s*(.+)$/gmu)].map((m) => m[1].trim());
  assert.equal(keys.length, 9);
  for (const key of keys) {
    assert.match(key, /^release-/u, `cache key must carry release- isolation prefix: ${key}`);
  }
  assert.equal(keys.filter((k) => k.startsWith('release-pnpm-store-')).length, 4);
  assert.equal(keys.filter((k) => k.startsWith('release-runtime-tgz-')).length, 4);
  assert.equal(keys.filter((k) => k.startsWith('release-pulsar-win-x64-')).length, 1);

  assert.equal(
    [...releaseWorkflow.matchAll(/pnpm install --frozen-lockfile --store-dir "\$RUNNER_TEMP\/release-pnpm-store"/gu)].length,
    4,
  );
  assert.equal(
    [...releaseWorkflow.matchAll(/node scripts\/stage-primary-runtime\.mjs --verify-lock/gu)].length,
    4,
  );
});

test('release-bundle.yml isolates pnpm stores by OS/arch and fails fast on missing tarballs', () => {
  const pnpmKeys = [...releaseWorkflow.matchAll(/^\s*key:\s*(release-pnpm-store-.+)$/gmu)].map((m) => m[1].trim());
  assert.equal(pnpmKeys.length, 4);
  for (const key of pnpmKeys) {
    assert.match(key, /^release-pnpm-store-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-/u, key);
  }
  assert.equal(
    [...releaseWorkflow.matchAll(/tgz_dir="\$RUNNER_TEMP\/release-runtime-tgz"/gu)].length,
    4,
  );
  assert.equal(
    [...releaseWorkflow.matchAll(/\[ -f "\$DSH_TGZ" \] && \[ -f "\$PNPM_TGZ" \]/gu)].length,
    4,
  );
  assert.match(releaseWorkflow, /sdk="\$RUNNER_TEMP\/release-pulsar-sdk-win-x64"/u);
});

test('release-bundle.yml invalidates the Windows Pulsar SDK cache when the slim packer changes', () => {
  const key = /^\s*key:\s*(release-pulsar-win-x64-.+)$/gmu.exec(releaseWorkflow)?.[1] ?? '';
  for (const input of [
    'services/forge-desktop/runtime-lock.json',
    'services/forge-desktop/pulsar-sdk/package-lock.json',
    'scripts/prepare-pulsar-sdk.mjs',
    'scripts/lib/pulsar-sdk.mjs',
    'package.json',
  ]) {
    assert.ok(key.includes(`'${input}'`), `cache key includes ${input}`);
  }
  assert.match(releaseWorkflow, /! -f "\$sdk\/node_modules\/pulsar-client\/index\.js"/u);
});
