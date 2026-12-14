import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolveEmployeeConfig } from '../scripts/build-employee-package.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { buildPrivateTarball } from '../scripts/lib/private-bundle.mjs';
import { NACOS_ENV_MAP } from '../scripts/lib/nacos-release.mjs';
import { RELEASE_DOCUMENT_KEYS, RELEASE_TOKEN_SECRET, releaseConfigFromJsonText } from '../scripts/lib/release-config.mjs';
import { parsePackageConfig } from '../packages/forge-plugin-skills-manager/scripts/package.mjs';
import { publicTarball, sha256Of, VALUES } from './support/employee-package-fixture.mjs';

test('employee configuration with retained Nacos environment values builds the current enterprise patch', () => {
  const bytes = publicTarball();
  const entries = readBundleEntries(bytes, { withContent: true })
    .filter(entry => !entry.path.includes('/forge-skills-manager/'))
    .map(entry => entry.path === 'cordis.patch.yml'
      ? { ...entry, content: readFileSync(new URL('../packages/forge-enterprise-bundle/cordis.patch.yml', import.meta.url)) }
      : entry);
  const config = resolveEmployeeConfig({ env: VALUES });
  const built = buildPrivateTarball({ entries, config, version: '0.1.0-corp.test', baseSha256: sha256Of(bytes) });
  assert.deepEqual(config.nacos, {});
  assert.equal(config.iam.clientId, VALUES.HELUO_IAM_CLIENT_ID);
  assert.equal(built.metadata.config.clientSecretEmbedded, true);
  assert.deepEqual(built.metadata.config.embeddedSecrets, []);
  assert.equal(built.metadata.config.keys.some(key => key.startsWith('nacos.')), false);
  assert.equal(built.patch.includes('heluo-skills-manager'), false);
  for (const key of Object.keys(NACOS_ENV_MAP)) assert.equal(built.patch.includes(VALUES[key]), false);
});

test('employee environment ignores unrelated Nacos fields even when incomplete or malformed', () => {
  const clean = Object.fromEntries(Object.entries(VALUES).filter(([key]) => !Object.hasOwn(NACOS_ENV_MAP, key)));
  const expected = resolveEmployeeConfig({ env: clean });
  for (const key of Object.keys(NACOS_ENV_MAP)) {
    assert.deepEqual(resolveEmployeeConfig({ env: { ...clean, [key]: 'synthetic\nmalformed=$(value)' } }), expected);
  }
});

test('the release configuration document excludes every Nacos field', () => {
  // One Secret carries the whole document, so the workflow names no configuration key at all.
  // A Nacos field is declared, but the document cannot carry it: written into the document, under
  // its section, it is refused by its path. A field nobody declared is refused the same way.
  const workflow = readFileSync(new URL('../.github/workflows/release-bundle.yml', import.meta.url), 'utf8');
  const refuses = (path, value, code) => {
    const text = JSON.stringify({ plugin: { iam: { clientId: VALUES.HELUO_IAM_CLIENT_ID }, nacos: { [path.slice('plugin.nacos.'.length)]: value } } });
    assert.throws(() => releaseConfigFromJsonText(text), (error) => {
      assert.equal(error.code, code);
      assert.ok(error.message.includes(path), 'the refusal names the path');
      for (const known of Object.values(VALUES)) assert.equal(error.message.includes(known), false, 'the refusal quotes no value');
      return true;
    }, path);
  };
  for (const [key, field] of Object.entries(NACOS_ENV_MAP)) {
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), false, key);
    assert.equal(workflow.includes(key), false, key);
    refuses(`plugin.nacos.${field}`, VALUES[key], 'CONFIG_INVALID');
  }
  refuses('plugin.nacos.typo', 'synthetic', 'CONFIG_UNKNOWN_KEY');
  assert.equal(RELEASE_DOCUMENT_KEYS.includes('HELUO_IAM_CLIENT_SECRET'), true);
  // The runner token authenticates the upload; it is not configuration and has no document key.
  assert.equal(RELEASE_DOCUMENT_KEYS.includes(RELEASE_TOKEN_SECRET), false);
});

test('standalone Skill Manager still requires and preserves its Nacos preset', () => {
  const entries = Object.keys(NACOS_ENV_MAP).map(key => [key, VALUES[key]]);
  const render = items => items.map(([key, value]) => `${key}="${value}"`).join('\n');
  const config = parsePackageConfig(render(entries));
  assert.equal(config.nacos.password, VALUES.HELUO_NACOS_PASSWORD);
  for (const key of Object.keys(NACOS_ENV_MAP).filter(key => key !== 'HELUO_NACOS_TIMEOUT_MS')) {
    assert.throws(() => parsePackageConfig(render(entries.filter(([name]) => name !== key))), { code: 'CONFIG_INVALID' });
  }
});
