import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkReleaseBundleWorkflow } from '../scripts/lib/repo-rules.mjs';

const releaseWorkflow = readFileSync(new URL('../.github/workflows/release-bundle.yml', import.meta.url), 'utf8');

const jobBlock = (text, id) => {
  const start = text.indexOf(`\n  ${id}:\n`);
  if (start === -1) return '';
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-zA-Z0-9_-]+:\n/u);
  return next === -1 ? rest : rest.slice(0, next + 1);
};

test('release-bundle.yml satisfies repo rules and pins every actions/cache use to a 40-char SHA', () => {
  const problems = checkReleaseBundleWorkflow(releaseWorkflow.replace(/\r$/gmu, '').split('\n'));
  assert.deepEqual(problems, []);

  const cacheUses = [...releaseWorkflow.matchAll(/uses:\s*(actions\/cache@[^\s#]+)/gu)].map((match) => match[1]);
  assert.equal(cacheUses.length, 5, 'expected 4 pnpm-store caches and 1 Windows Pulsar SDK cache');
  for (const ref of cacheUses) assert.match(ref, /^actions\/cache@[0-9a-f]{40}$/u, ref);
});

test('all release cache keys are exact, versioned, platform- and input-bound, with no restore-keys', () => {
  assert.doesNotMatch(releaseWorkflow, /restore-keys:/u);
  const keys = [...releaseWorkflow.matchAll(/^\s*key:\s*(.+)$/gmu)].map((match) => match[1].trim());
  assert.equal(keys.length, 5);
  for (const key of keys) assert.match(key, /^release-/u, `cache key must carry release- isolation prefix: ${key}`);

  const pnpmKeys = keys.filter((key) => key.startsWith('release-pnpm-store-v2-'));
  assert.equal(pnpmKeys.length, 4);
  for (const key of pnpmKeys) {
    assert.match(key, /^release-pnpm-store-v2-\$\{\{ runner\.os \}\}-\$\{\{ runner\.arch \}\}-\$\{\{ hashFiles\(/u, key);
    for (const input of ['package.json', 'pnpm-workspace.yaml', '.node-version', 'pnpm-lock.yaml', 'scripts/ci/install-release-toolchain.mjs']) {
      assert.ok(key.includes(`'${input}'`), `pnpm key includes ${input}`);
    }
  }
  assert.equal(
    [...releaseWorkflow.matchAll(/node scripts\/ci\/install-release-toolchain\.mjs --store-dir "\$RUNNER_TEMP\/release-pnpm-store"/gu)].length,
    4,
  );
  assert.equal(
    [...releaseWorkflow.matchAll(/PNPM_STORE_CACHE_HIT: \$\{\{ steps\.pnpm-store-cache\.outputs\.cache-hit \}\}/gu)].length,
    4,
  );
});

test('desktop runtime tarballs are packed once, checked against runtime-lock, uploaded, and re-verified in all four jobs', () => {
  const prepare = jobBlock(releaseWorkflow, 'run-desktop-runtime-preparation');
  assert.notEqual(prepare, '', 'run-desktop-runtime-preparation job is present');
  assert.match(prepare, /^    needs: validate-release-note$/mu);
  const verifyLock = prepare.indexOf('node scripts/stage-primary-runtime.mjs --verify-lock');
  const pack = prepare.indexOf('node scripts/prepare-desktop-runtime.mjs --output "$RUNNER_TEMP/desktop-runtime"');
  const upload = prepare.indexOf('name: desktop-runtime-artifacts');
  assert.ok(verifyLock >= 0 && verifyLock < pack && pack < upload, 'prepare job verifies the lock, packs, then uploads');
  assert.match(prepare, /if-no-files-found: error/u);
  assert.match(prepare, /retention-days: 1/u);
  assert.match(prepare, /overwrite: true/u);

  const desktopJobs = ['build-desktop-macos-arm64', 'build-desktop-windows-x64', 'build-desktop-linux-x64-deb', 'build-desktop-linux-arm64-deb'];
  for (const id of desktopJobs) {
    const block = jobBlock(releaseWorkflow, id);
    assert.match(block, /^    needs: \[build-employee-bundle, run-desktop-runtime-preparation\]$/mu, id);
    const download = block.indexOf('name: desktop-runtime-artifacts');
    const verify = block.indexOf('node scripts/prepare-desktop-runtime.mjs --verify "$RUNNER_TEMP/desktop-runtime"');
    const stage = block.indexOf('node scripts/stage-desktop-payload.mjs');
    assert.ok(download >= 0 && download < verify && verify < stage, `${id} re-verifies the downloaded runtime artifact before staging`);
    assert.match(block, /--github-env "\$GITHUB_ENV" --github-summary "\$GITHUB_STEP_SUMMARY"/u, id);
  }
  assert.equal([...releaseWorkflow.matchAll(/node scripts\/prepare-desktop-runtime\.mjs --verify "\$RUNNER_TEMP\/desktop-runtime"/gu)].length, 4);
  assert.doesNotMatch(releaseWorkflow, /release-runtime-tgz|Cache locked runtime tarballs|Fetch the locked runtime artifacts/u);
  assert.doesNotMatch(releaseWorkflow, /npm pack/u, 'the workflow delegates packing and verification to the single checked script');
});

test('Windows Pulsar cache keys every producer input and verifies the restored SDK before reuse', () => {
  const key = /^\s*key:\s*(release-pulsar-win-x64-v2-.+)$/gmu.exec(releaseWorkflow)?.[1] ?? '';
  assert.ok(key.length > 0, 'versioned Windows Pulsar cache key is present');
  for (const input of [
    'services/forge-desktop/runtime-lock.json',
    'services/forge-desktop/pulsar-sdk/package-lock.json',
    'scripts/prepare-pulsar-sdk.mjs',
    'scripts/lib/pulsar-sdk.mjs',
    'package.json',
    '.node-version',
  ]) assert.ok(key.includes(`'${input}'`), `cache key includes ${input}`);

  const windows = jobBlock(releaseWorkflow, 'build-desktop-windows-x64');
  assert.match(windows, /id: pulsar-sdk-cache/u);
  assert.match(windows, /if: steps\.employee-package\.outputs\.xiaoyuan == 'true'/u);
  assert.match(windows, /PULSAR_CACHE_HIT: \$\{\{ steps\.pulsar-sdk-cache\.outputs\.cache-hit \}\}/u);
  assert.match(windows, /if node scripts\/prepare-pulsar-sdk\.mjs --verify win-x64 "\$sdk"; then/u);
  assert.match(windows, /Windows Pulsar SDK cache failed verification; rebuilding from registry/u);
  assert.match(windows, /rm -rf "\$sdk"\n\s+node scripts\/prepare-pulsar-sdk\.mjs win-x64 "\$sdk"/u);
  for (const field of ['cache-hit', 'verification', 'rebuilt', 'elapsed-seconds']) {
    assert.ok(windows.includes(`- ${field}:`), `Pulsar job summary includes ${field}`);
  }
  assert.doesNotMatch(windows, /! -f "\$sdk\/node_modules\/pulsar-client\/index\.js"/u, 'presence checks alone are not accepted as verification');
});
