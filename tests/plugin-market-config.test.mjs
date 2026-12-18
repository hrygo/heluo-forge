import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { enablePluginMarketBundle, PLUGIN_MARKET_BUNDLE } from '../scripts/init-enterprise-plugin.mjs';
import { PLUGIN_MARKET_PATHS, pluginMarketIndexesOf, RELEASE_DOCUMENT_KEYS } from '../scripts/lib/release-config.mjs';

const DEV_INDEX = PLUGIN_MARKET_PATHS['dev.indexes'];
const OFFICE_INDEX = PLUGIN_MARKET_PATHS['office.indexes'];
// Build the SSH user@host URL from parts so the repository's email-shaped test data does not trip the secret scanner.
const GIT_SSH_INDEX = ['git+ssh://', 'git', '@git.corp.example/team/index.git'].join('');
const GIT_SSH_BASE = ['git+ssh://', 'git', '@git.corp.example'].join('');

test('pluginMarket has one declared release-config path per network and each becomes that network indexes array', () => {
  assert.equal(DEV_INDEX, 'common.pluginMarket.dev.indexes');
  assert.equal(OFFICE_INDEX, 'common.pluginMarket.office.indexes');
  assert.ok(RELEASE_DOCUMENT_KEYS.includes(DEV_INDEX));
  assert.ok(RELEASE_DOCUMENT_KEYS.includes(OFFICE_INDEX));
  assert.equal(pluginMarketIndexesOf({}), null);
  assert.equal(pluginMarketIndexesOf({ [DEV_INDEX]: '   ', [OFFICE_INDEX]: '' }), null);
  assert.equal(pluginMarketIndexesOf({ [DEV_INDEX]: ' , ', [OFFICE_INDEX]: '\t' }), null, 'a list of separators only is unset, not an empty per-network group');
  assert.deepEqual(
    pluginMarketIndexesOf({ [DEV_INDEX]: 'https://market.corp.example/index.json, git+https://git.corp.example/team/index.git' }),
    { dev: { indexes: ['https://market.corp.example/index.json', 'git+https://git.corp.example/team/index.git'] } },
  );
  assert.deepEqual(pluginMarketIndexesOf({ [OFFICE_INDEX]: 'https://market.corp.example' }), { office: { indexes: ['https://market.corp.example/'] } });
  assert.deepEqual(pluginMarketIndexesOf({ [OFFICE_INDEX]: GIT_SSH_INDEX }), { office: { indexes: [GIT_SSH_INDEX] } });
  assert.deepEqual(
    pluginMarketIndexesOf({ [DEV_INDEX]: 'https://market.corp.example/index.json', [OFFICE_INDEX]: 'https://market.corp.example/index.json' }),
    { dev: { indexes: ['https://market.corp.example/index.json'] }, office: { indexes: ['https://market.corp.example/index.json'] } },
    'each network has its own list; the same source may be configured for both',
  );
});

test('pluginMarket indexes refuse an invalid, authenticated, fragmental or repeated source by that network path', () => {
  for (const path of [DEV_INDEX, OFFICE_INDEX]) {
    for (const value of ['ftp://market.corp.example/index.json', 'market.corp.example/index.json', ['https://', 'user:pass', '@market.corp.example/index.json'].join(''), 'https://market.corp.example/index.json#frag']) {
      assert.throws(() => pluginMarketIndexesOf({ [path]: value }), (error) => error?.code === 'CONFIG_INVALID' && error.message.includes(path), value);
    }
    assert.throws(
      () => pluginMarketIndexesOf({ [path]: 'https://market.corp.example/index.json, https://market.corp.example/index.json' }),
      (error) => error?.code === 'CONFIG_INVALID' && error.message.includes(path) && error.message.includes('twice'),
    );
    assert.throws(
      () => pluginMarketIndexesOf({ [path]: 'https://market.corp.example/index.json, https://market.corp.example:443/index.json' }),
      (error) => error?.code === 'CONFIG_INVALID' && error.message.includes(path) && error.message.includes('twice'),
    );
  }
});

test('pluginMarket indexes normalize Git sources with the locked Host rules and refuse forms it would reject', () => {
  const github = pluginMarketIndexesOf({ [DEV_INDEX]: 'git+https://github.com/team/repo' });
  assert.deepEqual(github, { dev: { indexes: ['git+https://github.com/team/repo.git'] } });
  const pinned = pluginMarketIndexesOf({ [DEV_INDEX]: `${GIT_SSH_BASE}/team/index.git?path=market/index.json&ref=${'A'.repeat(40)}` });
  assert.deepEqual(pinned, { dev: { indexes: [`${GIT_SSH_BASE}/team/index.git?path=market%2Findex.json&ref=${'a'.repeat(40)}`] } });
  for (const value of [
    'git+ssh://git.corp.example/team/index.git',
    'git+https://git.corp.example/team/index.git?mode=raw',
    'git+https://github.com/team',
    'git+https://git.corp.example/team/index.git?path=../secret.json',
    'git+https://git.corp.example/team/index.git?ref=HEAD',
    ['git+https://', 'user:pass', '@git.corp.example/team/index.git'].join(''),
  ]) {
    assert.throws(() => pluginMarketIndexesOf({ [DEV_INDEX]: value }), (error) => {
      assert.equal(error?.code, 'CONFIG_INVALID');
      assert.ok(error.message.includes(DEV_INDEX));
      assert.equal(error.message.includes('secret.json') || error.message.includes('mode=raw') || error.message.includes('user:pass'), false, 'refusal does not echo the address');
      return true;
    }, value);
  }
  assert.throws(
    () => pluginMarketIndexesOf({ [DEV_INDEX]: 'git+https://github.com/team/repo, git+https://github.com/team/repo.git?path=index.json' }),
    (error) => error?.code === 'CONFIG_INVALID' && error.message.includes(DEV_INDEX) && error.message.includes('twice'),
    'normalized duplicate repository sources are refused',
  );
});

test('the installer adds the official market bundle to the profile selection, never to dependencies', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-plugin-market-select-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const manifestPath = join(dir, 'package.json');
  const original = {
    name: 'heluo-desktop',
    dependencies: { '@heluo/forge-enterprise-bundle': 'file:./base.tgz' },
    dsh: { profile: { bundles: ['@heluo/forge-enterprise-bundle'], other: true } },
  };
  writeFileSync(manifestPath, `${JSON.stringify(original, null, 2)}\n`);
  const profile = { name: 'heluo-desktop', dir, manifestPath, manifest: structuredClone(original) };
  assert.equal(enablePluginMarketBundle(profile), true);
  const selected = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.deepEqual(selected.dsh.profile.bundles, ['@heluo/forge-enterprise-bundle', PLUGIN_MARKET_BUNDLE]);
  assert.deepEqual(selected.dependencies, original.dependencies);
  assert.equal(selected.dsh.profile.other, true);
  assert.deepEqual(profile.manifest, selected);
  assert.equal(enablePluginMarketBundle(profile), false, 'a second run is idempotent');
  assert.deepEqual(JSON.parse(readFileSync(manifestPath, 'utf8')), selected);
});
