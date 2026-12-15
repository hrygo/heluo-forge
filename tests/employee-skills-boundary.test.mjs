import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { resolveEmployeeConfig } from '../scripts/build-employee-package.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { buildPrivateTarball } from '../scripts/lib/private-bundle.mjs';
import { NACOS_KEYS } from '../scripts/lib/nacos-release.mjs';
import { RELEASE_DOCUMENT_KEYS, RELEASE_TOKEN_SECRET, releaseConfigFromJsonText } from '../scripts/lib/release-config.mjs';
import { parsePackageConfig } from '../packages/forge-plugin-skills-manager/scripts/package.mjs';
import { publicTarball, sha256Of, temp, VALUES } from './support/employee-package-fixture.mjs';

/** A `KEY=VALUE` file as a rehearsal writes one: mode 600, a path and its value on each line. */
const envFile = (t, values) => {
  const file = join(temp(t, 'forge-employee-env-'), 'employee.env');
  writeFileSync(file, `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`, { mode: 0o600 });
  return file;
};

test('a KEY=VALUE file that also carries the Nacos keys builds the current enterprise patch without them', (t) => {
  // Nacos values are the standalone Skill Manager's; the employee build reads past them.
  const bytes = publicTarball();
  const entries = readBundleEntries(bytes, { withContent: true })
    .filter(entry => !entry.path.includes('/forge-skills-manager/'))
    .map(entry => entry.path === 'cordis.patch.yml'
      ? { ...entry, content: readFileSync(new URL('../packages/forge-enterprise-bundle/cordis.patch.yml', import.meta.url)) }
      : entry);
  const config = resolveEmployeeConfig({ configPath: envFile(t, VALUES) });
  const built = buildPrivateTarball({ entries, config, version: '0.1.0-corp.test', baseSha256: sha256Of(bytes) });
  assert.deepEqual(config.nacos, {});
  assert.equal(config.iam.clientId, VALUES['plugin.iam.clientId']);
  assert.equal(built.metadata.config.clientSecretEmbedded, true);
  assert.deepEqual(built.metadata.config.embeddedSecrets, []);
  assert.equal(built.metadata.config.keys.some(key => key.startsWith('nacos.')), false);
  assert.equal(built.patch.includes('heluo-skills-manager'), false);
  for (const key of Object.keys(NACOS_KEYS)) assert.equal(built.patch.includes(VALUES[key]), false);
});

test('the employee build does not judge the Nacos keys a file carries, even when incomplete or malformed', (t) => {
  // Each is the standalone maker's to judge: beside the IAM keys it changes nothing. In the
  // document a Nacos key has no place at all, which the next test shows.
  const clean = Object.fromEntries(Object.entries(VALUES).filter(([key]) => !Object.hasOwn(NACOS_KEYS, key)));
  const expected = resolveEmployeeConfig({ configPath: envFile(t, clean) });
  for (const key of Object.keys(NACOS_KEYS)) {
    assert.deepEqual(resolveEmployeeConfig({ configPath: envFile(t, { ...clean, [key]: 'synthetic malformed value' }) }), expected);
  }
});

test('the release configuration document excludes every Nacos field', () => {
  // One Secret carries the whole document, so the workflow names no configuration key at all.
  // A Nacos field is declared, but the document cannot carry it: written into the document, under
  // its section, it is refused by its path. A field nobody declared is refused the same way.
  const workflow = readFileSync(new URL('../.github/workflows/release-bundle.yml', import.meta.url), 'utf8');
  const refuses = (path, value, code) => {
    const text = JSON.stringify({ plugin: { iam: { clientId: VALUES['plugin.iam.clientId'] }, nacos: { [path.slice('plugin.nacos.'.length)]: value } } });
    assert.throws(() => releaseConfigFromJsonText(text), (error) => {
      assert.equal(error.code, code);
      assert.ok(error.message.includes(path), 'the refusal names the path');
      for (const known of Object.values(VALUES)) assert.equal(error.message.includes(known), false, 'the refusal quotes no value');
      return true;
    }, path);
  };
  for (const [key, field] of Object.entries(NACOS_KEYS)) {
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(key), false, key);
    assert.equal(workflow.includes(key), false, key);
    refuses(`plugin.nacos.${field}`, VALUES[key], 'CONFIG_INVALID');
  }
  refuses('plugin.nacos.typo', 'synthetic', 'CONFIG_UNKNOWN_KEY');
  assert.equal(RELEASE_DOCUMENT_KEYS.includes('plugin.iam.secrets.clientSecret'), true);
  // The runner token authenticates the upload; it is not configuration and has no document key.
  assert.equal(RELEASE_DOCUMENT_KEYS.includes(RELEASE_TOKEN_SECRET), false);
});

test('standalone Skill Manager still requires and preserves its Nacos preset', () => {
  const entries = Object.keys(NACOS_KEYS).map(key => [key, VALUES[key]]);
  const render = items => items.map(([key, value]) => `${key}="${value}"`).join('\n');
  const config = parsePackageConfig(render(entries));
  assert.equal(config.nacos.password, VALUES['plugin.nacos.password']);
  for (const key of Object.keys(NACOS_KEYS).filter(key => key !== 'plugin.nacos.timeoutMs')) {
    assert.throws(() => parsePackageConfig(render(entries.filter(([name]) => name !== key))), { code: 'CONFIG_INVALID' });
  }
});
