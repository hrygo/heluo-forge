/**
 * Release configuration contract (CORP-DSH-ENG-005): the declarations are the one
 * source of key names, and everything derived from them agrees with them.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PRIVATE_CONFIG as GITEE_PRIVATE_CONFIG } from '../packages/forge-plugin-gitee/src/private-config.mjs';
import { PRIVATE_CONFIG as DESKTOP } from '../services/forge-desktop/src/private-config.mjs';
import {
  CI_SECRET_KEYS,
  CI_VARIABLE_KEYS,
  DECLARED_FILE_KEYS,
  DECLARED_RELEASE_KEYS,
  FILE_RELEASE_KEYS,
  LEGACY_RELEASE_KEYS,
  configTemplateProblems,
  desktopUpdateConfigFromEnv,
  isReleaseSecret,
  NETWORK_ZONE_CONFIG_KEYS,
  networkZonesConfigFromEnv,
  runtimeReadsOfReleaseKeys,
  unknownReleaseEnvKeys,
} from '../scripts/lib/release-config.mjs';
import { GITEE_VALIDATOR_MODULES, IAM_VALIDATOR_MODULES, RELEASE_SUPPORT_FILES } from '../scripts/lib/private-bundle.mjs';
import { contract } from '../scripts/env-contract.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const TEMPLATE = readFileSync(join(REPO, 'deploy/private-bundle.env.example'), 'utf8');
const WORKFLOW = readFileSync(join(REPO, '.github/workflows/release-bundle.yml'), 'utf8');
const KINDS = ['url', 'host', 'path', 'integer', 'boolean', 'enum', 'list', 'mapping', 'text'];

/** Source files of the shipped packages: the only place a release key must never be read at run time. */
function runtimeSources() {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (['node_modules', 'lib', 'pulsar-sdk'].includes(entry.name)) continue;
      const full = join(directory, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:mjs|js|ts|go)$/u.test(entry.name)) files.push(full);
    }
  };
  for (const group of ['packages', 'services']) {
    for (const member of readdirSync(join(REPO, group))) {
      const source = join(REPO, group, member, 'src');
      try {
        readdirSync(source);
        walk(source);
      } catch {
        // A member without `src` ships nothing that reads an environment variable.
      }
    }
  }
  return files;
}

test('every declared key is well formed and has exactly one landing place', () => {
  const seen = new Set();
  for (const { key, module, sensitivity, kind, required, ci, reason, channel, field, ref, refField, validate } of DECLARED_RELEASE_KEYS) {
    assert.match(key, /^HELUO_[A-Z0-9_]+$/u, key);
    assert.equal(key.startsWith('HELUO_FORGE_'), false, `${key}: the FORGE_ prefix belongs to run-time environment variables`);
    assert.equal(seen.has(key), false, `${key} is declared twice`);
    seen.add(key);
    assert.ok(['public', 'private', 'secret'].includes(sensitivity), `${key}: sensitivity`);
    assert.ok(KINDS.includes(kind), `${key}: kind ${kind}`);
    assert.equal(typeof required, 'boolean', `${key}: required`);
    assert.ok(['secret', 'variable'].includes(channel), `${key}: channel`);
    if (ci === false) assert.equal(typeof reason, 'string', `${key}: a key the workflow cannot map says why`);
    // Exactly one of a configuration field, a credential reference, or a reference
    // named by a field. The build's own inputs are command-line options and have none.
    if (module !== 'BUILD') {
      assert.equal([field, ref, refField].filter((value) => value !== undefined).length, 1, `${key}: field, ref or refField`);
    }
    if (sensitivity === 'secret') {
      assert.ok((ref !== undefined || refField !== undefined) && typeof validate === 'function', `${key}: a secret names its credential reference and validates its value`);
    }
    if (sensitivity === 'private' && module !== 'BUILD') assert.equal(field !== undefined, true, `${key}: private configuration lands in a field`);
  }
  // Only public values travel as variables: an intranet address such as the companion
  // registry is private configuration and reaches the build as a secret.
  for (const key of CI_VARIABLE_KEYS) {
    assert.equal(DECLARED_RELEASE_KEYS.find((entry) => entry.key === key)?.sensitivity, 'public', key);
  }
  assert.equal(CI_SECRET_KEYS.includes('HELUO_COMPANION_NPM_REGISTRY'), true);
  assert.equal(CI_VARIABLE_KEYS.includes('HELUO_COMPANION_NPM_REGISTRY'), false);
  assert.equal(isReleaseSecret('GITHUB_TOKEN'), true);
  // The Gitee keys are declared but never mapped: no row in the employee package could carry them.
  assert.equal(isReleaseSecret('HELUO_GITEE_HOST'), false);
  assert.equal(isReleaseSecret('HELUO_IAM_CLIENT_SECRET_FILE'), false);
  assert.equal(isReleaseSecret('HELUO_NACOS_PASSWORD'), false);
});

test('the configuration file accepts the declared keys and the legacy ones, nothing else', () => {
  assert.deepEqual([...DECLARED_FILE_KEYS].sort(), [...new Set(FILE_RELEASE_KEYS.filter((key) => !Object.hasOwn(LEGACY_RELEASE_KEYS, key)))].sort());
  assert.equal(new Set(FILE_RELEASE_KEYS).size, FILE_RELEASE_KEYS.length);
  // The build's inputs are command-line options, not file keys.
  assert.equal(FILE_RELEASE_KEYS.includes('HELUO_PUBLIC_LICENSE'), false);
  assert.equal(FILE_RELEASE_KEYS.includes('HELUO_COMPANION_NPM_REGISTRY'), false);
});

test('the release workflow maps exactly the declared CI secrets and reads exactly the declared variables', () => {
  const mapped = [...WORKFLOW.matchAll(/\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/gu)].map((match) => match[1]);
  // The runner token comes from `github.token`, so it is not among the mapped configuration secrets.
  assert.deepEqual([...new Set(mapped)].sort(), [...CI_SECRET_KEYS].sort());
  const read = [...WORKFLOW.matchAll(/\bvars\.([A-Za-z0-9_]+)/gu)].map((match) => match[1]);
  assert.deepEqual([...new Set(read)].sort(), [...CI_VARIABLE_KEYS].sort());
  // The IAM keys that used to reach the plugin only from a release machine's file are mapped now.
  for (const key of ['HELUO_IAM_ISSUER', 'HELUO_IAM_AUTHORIZATION_ENDPOINT', 'HELUO_IAM_TOKEN_ENDPOINT', 'HELUO_IAM_JWKS_URI']) {
    assert.equal(CI_SECRET_KEYS.includes(key), true, key);
  }
  for (const key of Object.keys(GITEE_PRIVATE_CONFIG)) assert.equal(CI_SECRET_KEYS.includes(key), false, key);
});

test('the configuration file template names exactly the declared file keys', () => {
  assert.deepEqual(configTemplateProblems(TEMPLATE), []);
  const key = DECLARED_FILE_KEYS.at(-1);
  const line = new RegExp(`^.*\\b${key}=.*\\n`, 'mu');
  assert.equal(line.test(TEMPLATE), true, `${key} is documented`);
  // A key the template omits cannot be discovered.
  assert.deepEqual(configTemplateProblems(TEMPLATE.replace(line, '')), [`configuration template does not list ${key}`]);
  // A key no declaration knows cannot be used.
  assert.deepEqual(configTemplateProblems(`${TEMPLATE}# HELUO_NOT_DECLARED=\n`), ['configuration template lists HELUO_NOT_DECLARED, which no declaration knows']);
  // A key listed twice reads as two different instructions.
  assert.deepEqual(configTemplateProblems(`${TEMPLATE}# ${key}=\n`), [`configuration template lists ${key} more than once`]);
  // The same template is the one the employee build documents for both sources.
  for (const key of ['HELUO_DESKTOP_UPDATE_URL', 'HELUO_IAM_DISPLAY_NAME', 'HELUO_NETWORK_ZONE_DEV_DOP']) assert.match(TEMPLATE, new RegExp(`^# ${key}=`, 'mu'));
});

test('an environment variable no declaration knows is reported by name', () => {
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_IAM_CLIENT_ID: 'c', HELUO_GITEE_HOST: 'h', HELUO_XIAOYUAN_OA_CONFIG: '{}', HELUO_NACOS_TIMEOUT_MS: '1', HELUO_NETWORK_ZONE_DEV_DOP: 'http://d' }), []);
  assert.deepEqual(unknownReleaseEnvKeys({ PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 't', CI: 'true' }), []);
  // A run-time variable is not a release key, in either direction.
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_FORGE_STORE_DIRECTORY: '/s', HELUO_PROFILE: 'p' }), ['HELUO_PROFILE']);
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_IAM_DISCOVERY_UR: 'x', HELUO_DESKTOP_UPDATE_URLS: 'y', GITEE_TOKEN: 'z' }), ['HELUO_DESKTOP_UPDATE_URLS', 'HELUO_IAM_DISCOVERY_UR']);
  assert.deepEqual(unknownReleaseEnvKeys({}), []);
});

test('desktop declarations name the fields of the sidecars the shell reads', () => {
  const update = desktopUpdateConfigFromEnv({
    HELUO_DESKTOP_UPDATE_URL: 'http://update-5e2b.corp.example/feed/',
    HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true',
    HELUO_DESKTOP_UPDATE_CHANNEL: 'canary',
    HELUO_DESKTOP_UPDATE_PUBLIC_KEY: 'synthetic-public-key-5e2b',
  });
  const presentationFields = ['iamDisplayName'];
  const sidecarFields = new Set([...Object.keys(update), ...presentationFields]);
  for (const [key, entry] of Object.entries(DESKTOP)) {
    assert.equal(sidecarFields.has(entry.field), true, `${key} names a field no sidecar carries`);
  }
});

test('network zone declarations name the entries of the packaged rules', () => {
  const declared = DECLARED_RELEASE_KEYS.filter(({ module }) => module === 'NETWORK_ZONE');
  // The list the build reads is the declaration, not a second hand-written one.
  assert.deepEqual(declared.map(({ key }) => key), [...NETWORK_ZONE_CONFIG_KEYS]);
  const origins = { dev: 'http://devops-4c8e.corp.example', office: 'http://devopsbg-4c8e.corp.example' };
  const env = Object.fromEntries(declared.map(({ key, field }) => [key, origins[field.split('.')[1]]]));
  const { zones } = networkZonesConfigFromEnv(env);
  assert.equal(zones.length, declared.length);
  // `zones.<id>.dop` is where a value lands in the packaged `network-zones.json`.
  for (const { key, field } of declared) {
    const zone = zones.find(({ id }) => `zones.${id}.dop` === field);
    assert.equal(zone?.dop, env[key], `${key} does not reach ${field}`);
  }
});

test('no run-time source reads a release configuration key from the environment', () => {
  // Release keys are read by the build tools alone: a terminal receives configuration
  // and credential references. This is a static scan, so it proves only the read
  // forms a regular expression can see.
  const offenders = runtimeSources().flatMap((file) => runtimeReadsOfReleaseKeys(readFileSync(file, 'utf8')).map((key) => `${file}: ${key}`));
  assert.deepEqual(offenders, []);
  // The scanner sees the read forms it claims to.
  assert.deepEqual(runtimeReadsOfReleaseKeys('process.env.HELUO_IAM_CLIENT_ID'), ['HELUO_IAM_CLIENT_ID']);
  assert.deepEqual(runtimeReadsOfReleaseKeys("process.env['HELUO_DESKTOP_UPDATE_URL']"), ['HELUO_DESKTOP_UPDATE_URL']);
  assert.deepEqual(runtimeReadsOfReleaseKeys('os.LookupEnv("HELUO_GITEE_HOST")'), ['HELUO_GITEE_HOST']);
  // A look-alike name, a run-time variable and an undeclared key are not release keys.
  assert.deepEqual(runtimeReadsOfReleaseKeys('process.env.HELUO_IAM_CLIENT_ID_SUFFIX ?? process.env.HELUO_FORGE_STORE_DIRECTORY ?? process.env.HELUO_MARKET_TOKEN'), []);
});

test('the standalone toolchain carries every validator and declaration the maker loads', () => {
  for (const path of RELEASE_SUPPORT_FILES) {
    assert.match(path, /^(?:packages|services)\/[^/]+\/src\/[^/]+\.mjs$/u, path);
    assert.equal(existsSync(join(REPO, path)) && statSync(join(REPO, path)).isFile(), true, `${path} is missing`);
  }
  assert.equal(RELEASE_SUPPORT_FILES.includes(`packages/forge-core-iam/src/${IAM_VALIDATOR_MODULES[0]}`), true);
  for (const name of GITEE_VALIDATOR_MODULES) assert.equal(RELEASE_SUPPORT_FILES.includes(`packages/forge-plugin-gitee/src/${name}`), true);
});

test('the contract report lists every key and no value', () => {
  const reported = contract();
  assert.equal(reported.schema, 'heluo-release-config-contract/1');
  assert.deepEqual(reported.declared.map(({ key }) => key), DECLARED_RELEASE_KEYS.map(({ key }) => key));
  assert.deepEqual(reported.legacy.map(({ key }) => key), Object.keys(LEGACY_RELEASE_KEYS));
  assert.deepEqual(reported.ci, { secrets: [...CI_SECRET_KEYS], variables: [...CI_VARIABLE_KEYS] });
  const text = JSON.stringify(reported);
  for (const { key } of reported.declared) assert.equal(text.includes(key), true);
  // Names, kinds and descriptions only.
  assert.doesNotMatch(text, /corp\.example|synthetic-|password=|secret=/u);
});
