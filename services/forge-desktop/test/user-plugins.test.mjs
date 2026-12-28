import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { archiveIncompatibleProfile, confirmProfileBackup } from '../src/first-run.mjs';
import {
  captureUserPluginsSnapshot,
  extractUserPlugins,
  hasPendingUserPlugins,
  installTargetForUserPlugin,
  pendingUserPluginsArchive,
  readUserPluginsState,
  restoreUserPlugins,
  summarizeUserPluginsForLog,
  USER_PLUGINS_SCHEMA,
} from '../src/user-plugins.mjs';

function makeTempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'heluo-user-plugins-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeManifest(profileDir, manifest) {
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

test('extractUserPlugins filters system-managed packages, companions, and managed file extensions while keeping user plugins', (t) => {
  const root = makeTempDir(t);
  const profileDir = join(root, 'heluo-desktop');
  writeManifest(profileDir, {
    name: 'dsh-profile-heluo-desktop',
    private: true,
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
      '@heluo/forge-engineering-bundle': 'file:./.heluo-foundation-archives/engineering.tgz',
      '@heluo/forge-plugin-xiaoyuan': 'file:./.heluo-foundation-archives/xiaoyuan.tgz',
      '@deepseek-ai/dsh-plugin-market': '1.0.0',
      '@heluo/forge-plugin-skills-manager': 'file:./.heluo-foundation-archives/skills.tgz',
      '@acme/teamflow-companion': '^2.0.0',
      '@heluo/forge-plugin-custom-market': '^1.4.0',
      '@community/dsh-plugin-alpha': '^0.8.0',
      '@community/dsh-plugin-beta': '^1.2.3',
      'my-local-plugin': `file:${join(root, 'my-local-plugin')}`,
    },
    dsh: {
      profile: {
        bundles: [
          '@heluo/forge-enterprise-bundle',
          '@heluo/forge-plugin-skills-manager',
          '@community/dsh-plugin-alpha',
          '@heluo/forge-plugin-custom-market',
          'my-local-plugin',
        ],
      },
    },
  });
  writeFileSync(join(profileDir, '.heluo-companion-teamflow.json'), JSON.stringify({
    schema: 1,
    package: '@acme/teamflow-companion',
    version: '2.0.0',
  }));

  const extracted = extractUserPlugins(profileDir);
  assert.deepEqual(extracted, [
    { name: '@community/dsh-plugin-alpha', spec: '^0.8.0', enabled: true },
    { name: '@heluo/forge-plugin-custom-market', spec: '^1.4.0', enabled: true },
    { name: 'my-local-plugin', spec: `file:${join(root, 'my-local-plugin')}`, enabled: true },
    { name: '@community/dsh-plugin-beta', spec: '^1.2.3', enabled: false },
  ]);
});

test('captureUserPluginsSnapshot preserves pending items across consecutive failed rebuilds', (t) => {
  const root = makeTempDir(t);
  const profileDir = join(root, 'heluo-desktop');
  writeManifest(profileDir, {
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
      '@community/dsh-plugin-one': '^1.0.0',
    },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle', '@community/dsh-plugin-one'] } },
  });

  const first = captureUserPluginsSnapshot({
    profileDir,
    archiveName: 'heluo-desktop.bak-1000000000001',
    now: () => new Date('2026-12-22T01:00:00Z'),
  });
  assert.equal(first?.schema, USER_PLUGINS_SCHEMA);
  assert.equal(first?.archive, 'heluo-desktop.bak-1000000000001');
  assert.equal(first?.items.length, 1);

  // Simulate a subsequent rebuild of an empty/clean profile that failed before user plugins restored.
  writeManifest(profileDir, {
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
    },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle'] } },
  });
  const second = captureUserPluginsSnapshot({
    profileDir,
    archiveName: 'heluo-desktop.bak-1000000000002',
    now: () => new Date('2026-12-22T01:05:00Z'),
  });
  assert.equal(second?.archive, 'heluo-desktop.bak-1000000000001');
  assert.deepEqual(second?.items.map((item) => item.name), ['@community/dsh-plugin-one']);
});

test('archiveIncompatibleProfile snapshots user plugins and confirmProfileBackup protects the referenced archive', (t) => {
  const root = makeTempDir(t);
  const profileDir = join(root, 'heluo-desktop');
  const markerPath = join(root, '.first-run.json');
  writeFileSync(markerPath, JSON.stringify({ profile: 'heluo-desktop', dshVersion: '0.3.0-rc.1' }));
  writeManifest(profileDir, {
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
      '@community/dsh-plugin-keep': '^2.1.0',
    },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle', '@community/dsh-plugin-keep'] } },
  });

  const firstArchive = archiveIncompatibleProfile({
    profileDir,
    markerPath,
    now: () => new Date(1766365200001),
  });
  assert.ok(firstArchive.archivedTo?.endsWith('heluo-desktop.bak-1766365200001'));
  assert.equal(hasPendingUserPlugins(profileDir), true);
  assert.equal(pendingUserPluginsArchive(profileDir), 'heluo-desktop.bak-1766365200001');

  // Create an older unrelated backup that should be pruned, while the pending archive stays protected.
  const olderBackup = join(root, 'heluo-desktop.bak-1766365100000');
  mkdirSync(olderBackup, { recursive: true });
  writeManifest(profileDir, {
    dependencies: { '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz' },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle'] } },
  });

  confirmProfileBackup(profileDir);
  assert.equal(existsSync(firstArchive.archivedTo), true);
  assert.equal(existsSync(olderBackup), false);
});

test('restoreUserPlugins restores enabled and disabled plugins, isolates failures, and clears state when all succeed', async (t) => {
  const root = makeTempDir(t);
  const profileDir = join(root, 'heluo-desktop');
  writeManifest(profileDir, {
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
      '@community/dsh-plugin-enabled': '^1.0.0',
      '@community/dsh-plugin-disabled': '^2.0.0',
      '@community/dsh-plugin-broken': '^3.0.0',
    },
    dsh: {
      profile: {
        bundles: ['@heluo/forge-enterprise-bundle', '@community/dsh-plugin-enabled', '@community/dsh-plugin-broken'],
      },
    },
  });

  captureUserPluginsSnapshot({ profileDir, archiveName: 'heluo-desktop.bak-1766365200001' });

  // Rebuild clean profile with only built-in bundle.
  writeManifest(profileDir, {
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
    },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle'] } },
  });

  const calls = [];
  const outcome = await restoreUserPlugins({
    profileDir,
    profile: 'heluo-desktop',
    dsh: '/mock/dsh',
    env: { TEST: '1' },
    exec: async (bin, args) => {
      calls.push([bin, ...args]);
      const target = args.at(-1);
      if (target === '@community/dsh-plugin-broken@^3.0.0') {
        return { code: 1, stderr: 'ERR_INCOMPATIBLE: plugin is incompatible with dsh 0.3.0-rc.2' };
      }
      const pkgName = target.slice(0, target.lastIndexOf('@'));
      const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
      manifest.dependencies[pkgName] = target.slice(target.lastIndexOf('@') + 1);
      manifest.dsh.profile.bundles.push(pkgName);
      writeFileSync(join(profileDir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
      return { code: 0, stdout: 'ok' };
    },
  });

  assert.equal(outcome.skipped, false);
  assert.deepEqual(outcome.restored, ['@community/dsh-plugin-enabled', '@community/dsh-plugin-disabled']);
  assert.equal(outcome.failed.length, 1);
  assert.equal(outcome.failed[0].name, '@community/dsh-plugin-broken');
  assert.match(outcome.failed[0].error, /incompatible/i);
  assert.equal(calls.length, 3);

  const rebuilt = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'));
  assert.equal(rebuilt.dependencies['@community/dsh-plugin-enabled'], '^1.0.0');
  assert.equal(rebuilt.dependencies['@community/dsh-plugin-disabled'], '^2.0.0');
  assert.equal(rebuilt.dsh.profile.bundles.includes('@community/dsh-plugin-enabled'), true);
  assert.equal(rebuilt.dsh.profile.bundles.includes('@community/dsh-plugin-disabled'), false);

  // State file remains because one plugin failed, and no pending items left to avoid infinite retry loop.
  assert.equal(hasPendingUserPlugins(profileDir), false);
  const state = readUserPluginsState(profileDir);
  assert.ok(state !== null);
  assert.equal(state.items.find((i) => i.name === '@community/dsh-plugin-broken')?.status, 'failed');
});

test('restoreUserPlugins clears state file once all user plugins succeed and respects abort signal', async (t) => {
  const root = makeTempDir(t);
  const profileDir = join(root, 'heluo-desktop');
  writeManifest(profileDir, {
    dependencies: {
      '@community/dsh-plugin-a': '^1.0.0',
      '@community/dsh-plugin-b': '^2.0.0',
    },
    dsh: { profile: { bundles: ['@community/dsh-plugin-a', '@community/dsh-plugin-b'] } },
  });
  captureUserPluginsSnapshot({ profileDir, archiveName: 'heluo-desktop.bak-1766365200001' });
  writeManifest(profileDir, { dependencies: {}, dsh: { profile: { bundles: [] } } });

  const abortController = new AbortController();
  const firstRun = await restoreUserPlugins({
    profileDir,
    profile: 'heluo-desktop',
    dsh: '/mock/dsh',
    env: {},
    signal: abortController.signal,
    exec: async (_bin, args) => {
      if (args.at(-1) === '@community/dsh-plugin-a@^1.0.0') {
        abortController.abort();
        return { code: 0, stdout: 'ok' };
      }
      return { code: 0, stdout: 'ok' };
    },
  });
  // Aborted during first item: remains pending for next boot rather than marked failed.
  assert.equal(firstRun.failed.length, 0);
  assert.equal(hasPendingUserPlugins(profileDir), true);

  const secondRun = await restoreUserPlugins({
    profileDir,
    profile: 'heluo-desktop',
    dsh: '/mock/dsh',
    env: {},
    exec: async () => ({ code: 0, stdout: 'ok' }),
  });
  assert.deepEqual(secondRun.restored, ['@community/dsh-plugin-a', '@community/dsh-plugin-b']);
  assert.equal(readUserPluginsState(profileDir), null);
});

test('installTargetForUserPlugin handles registry ranges, direct specs, and relative file paths', () => {
  assert.equal(installTargetForUserPlugin({ name: '@acme/p', spec: '^1.2.3' }), '@acme/p@^1.2.3');
  const localPath = join(tmpdir(), 'local-plugin');
  assert.equal(installTargetForUserPlugin({ name: 'p', spec: `file:${localPath}` }), `file:${localPath}`);
  assert.equal(installTargetForUserPlugin({ name: 'p', spec: 'github:org/repo' }), 'github:org/repo');
});

test('summarizeUserPluginsForLog formats registry specs, redacts local paths, marks disabled plugins, and caps list length', (t) => {
  const root = makeTempDir(t);
  const profileDir = join(root, 'heluo-desktop');
  writeManifest(profileDir, {
    dependencies: {
      '@heluo/forge-enterprise-bundle': 'file:./.heluo-foundation-archives/enterprise.tgz',
      'dsh-plugin-teamflow': '>=0.3.5 <0.4.0-0',
      'local-file-plugin': `file:${['C:', 'Users', 'alice', 'plugins', 'foo'].join('\\')}`,
      'link-plugin': 'link:/opt/private/plugin',
      'disabled-plugin': '^1.0.0',
    },
    dsh: {
      profile: {
        bundles: ['@heluo/forge-enterprise-bundle', 'dsh-plugin-teamflow', 'local-file-plugin', 'link-plugin'],
      },
    },
  });

  const summary = summarizeUserPluginsForLog(profileDir);
  assert.deepEqual(summary, [
    'dsh-plugin-teamflow@>=0.3.5 <0.4.0-0',
    'local-file-plugin@local',
    'link-plugin@local',
    'disabled-plugin@^1.0.0 (disabled)',
  ]);
  assert.equal(summary.join(' ').includes('alice'), false);

  const capped = summarizeUserPluginsForLog(profileDir, { maxItems: 2 });
  assert.deepEqual(capped, [
    'dsh-plugin-teamflow@>=0.3.5 <0.4.0-0',
    'local-file-plugin@local',
    '+2 more',
  ]);
});
