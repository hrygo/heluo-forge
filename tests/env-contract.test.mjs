/**
 * Release configuration contract (CORP-DSH-ENG-005): one declaration is the source of
 * every key name, and the key tables and the workflow blocks derived from it agree with it.
 * The `release-bundle` environment is the only place a value comes from.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { ENTERPRISE_CONFIG, ENTERPRISE_CONFIG_SCHEMA } from '../services/forge-desktop/enterprise-config.mjs';
import {
  CI_SECRET_KEYS,
  CI_VARIABLE_KEYS,
  DECLARED_RELEASE_KEYS,
  DELIVERED_SECRET_KEYS,
  DESKTOP_DECLARATIONS,
  GITEE_DECLARATIONS,
  IAM_DECLARATIONS,
  LEGACY_RELEASE_KEYS,
  XIAOYUAN_CONFIG_KEYS,
  credentialRefOf,
  ciSecretKeysOf,
  declarationProblems,
  deliveredSecretsFromEnv,
  desktopPresentationConfigFromEnv,
  desktopUpdateConfigFromEnv,
  fieldProblems,
  isReleaseSecret,
  NETWORK_ZONE_CONFIG_KEYS,
  networkZonesConfigFromEnv,
  runtimeReadsOfReleaseKeys,
  unknownReleaseEnvKeys,
} from '../scripts/lib/release-config.mjs';
import { NACOS_ENV_MAP } from '../scripts/lib/nacos-release.mjs';
import { DECLARATION_PATH, WORKFLOW_JOBS, WORKFLOW_PATH, blockRange, mappingBlock, rewriteWorkflow, workflowProblems } from '../scripts/lib/release-workflow.mjs';
import { GITEE_VALIDATOR_MODULES, IAM_VALIDATOR_MODULES, RELEASE_SUPPORT_FILES, parseEnvConfig } from '../scripts/lib/private-bundle.mjs';
import { contract } from '../scripts/env-contract.mjs';

const REPO = fileURLToPath(new URL('../', import.meta.url));
const WORKFLOW = readFileSync(join(REPO, WORKFLOW_PATH), 'utf8');
const WORKFLOW_LABEL = WORKFLOW_PATH.slice(WORKFLOW_PATH.lastIndexOf('/') + 1);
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

/** The real declaration with one entry replaced, as a test hands it to the self-check. */
function declarationWith(namespace, key, patch) {
  const keys = ENTERPRISE_CONFIG[namespace].keys;
  return { ...ENTERPRISE_CONFIG, [namespace]: { ...ENTERPRISE_CONFIG[namespace], keys: { ...keys, [key]: { ...keys[key], ...patch } } } };
}

test('the declaration passes its own check, and the check refuses each malformation', () => {
  assert.deepEqual(declarationProblems(), []);
  assert.deepEqual(fieldProblems(), []);
  const rejected = (config, expected) => assert.match(declarationProblems(config).join('\n'), expected);
  // Two landing places: the maker would not know which one to write. A value that is not a
  // secret has no credential reference to land in.
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { ref: 'iam-issuer' }), /HELUO_IAM_ISSUER: only a secret lands in a credential reference/u);
  // A private value that names no field lands nowhere.
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { field: undefined }), /HELUO_IAM_ISSUER: exactly one of field, ref or refField/u);
  // A secret delivered by a reference of its own names that reference by the namespace and the
  // field it fills, and no third landing place: the two must agree, or the installer would write
  // the token under a name the plugin never reads.
  const token = 'HELUO_XIAOYUAN_DEV_PULSAR_TOKEN';
  rejected(declarationWith('xiaoyuan', token, { field: undefined }), new RegExp(`${token}: a reference names the field it fills and no refField`, 'u'));
  rejected(declarationWith('xiaoyuan', token, { refField: 'dev.pulsarTokenRef' }), new RegExp(`${token}: a reference names the field it fills and no refField`, 'u'));
  rejected(declarationWith('xiaoyuan', token, { ref: 'dev_token' }), new RegExp(`${token}: the reference must be xiaoyuan_dev_pulsar_token, the namespace and the field`, 'u'));
  // The build's own inputs are command-line options: a field on one would land nowhere.
  rejected(declarationWith('build', 'HELUO_COMPANION_NPM_REGISTRY', { field: 'registry' }), /build.HELUO_COMPANION_NPM_REGISTRY: the build's own inputs have no field or reference/u);
  // A field and a reference at once is the one shape that has both: the reference is the name,
  // the field only says what it fills.
  assert.deepEqual(declarationProblems(declarationWith('xiaoyuan', token, { field: 'dev.pulsarToken' })), []);
  // A secret without a validator would be written without being checked.
  rejected(declarationWith('iam', 'HELUO_IAM_CLIENT_SECRET', { validate: undefined }), /HELUO_IAM_CLIENT_SECRET: a secret names its credential reference and validates its value/u);
  // Only a public value travels as a variable.
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { channel: 'variable' }), /HELUO_IAM_ISSUER: only a public value travels as a variable/u);
  // A key the workflow cannot map says why: otherwise nobody can tell an omission from a decision.
  rejected(declarationWith('gitee', 'HELUO_GITEE_HOST', { reason: undefined }), /HELUO_GITEE_HOST: a key the workflow cannot map says why/u);
  // The report is the administrator's only guidance: a key without a description would
  // leave a blank line in it, in a legacy shape or not.
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { description: '  ' }), /HELUO_IAM_ISSUER: description is required/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { description: undefined }), /HELUO_IAM_ISSUER: description is required/u);
  rejected(declarationWith('xiaoyuan', 'HELUO_XIAOYUAN_BOT_NAME', { description: undefined }), /xiaoyuan.HELUO_XIAOYUAN_BOT_NAME: description is required/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { job: 'site' }), /HELUO_IAM_ISSUER: job site/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { sensitivity: 'internal' }), /HELUO_IAM_ISSUER: sensitivity/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { kind: 'object' }), /HELUO_IAM_ISSUER: kind object/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { required: 'no' }), /HELUO_IAM_ISSUER: required must be a boolean/u);
  rejected(declarationWith('iam', 'HELUO_IAM_ISSUER', { channel: 'inline' }), /HELUO_IAM_ISSUER: channel/u);
  // The FORGE_ prefix belongs to run-time environment variables.
  rejected(declarationWith('iam', 'HELUO_FORGE_ISSUER', ENTERPRISE_CONFIG.iam.keys.HELUO_IAM_ISSUER), /iam.HELUO_FORGE_ISSUER: the key name must be/u);
  // The same key under a second namespace would be listed twice and written twice.
  const copied = { ...ENTERPRISE_CONFIG, desktop: { ...ENTERPRISE_CONFIG.desktop, keys: { ...ENTERPRISE_CONFIG.desktop.keys, HELUO_IAM_ISSUER: ENTERPRISE_CONFIG.iam.keys.HELUO_IAM_ISSUER } } };
  rejected(copied, /HELUO_IAM_ISSUER is declared twice/u);
  // A namespace outside the order would drop its keys from every list without a word.
  const added = { ...ENTERPRISE_CONFIG, extra: { owner: null, keys: { HELUO_EXTRA_URL: { field: 'url', sensitivity: 'private', kind: 'url', required: false } } } };
  rejected(added, /namespace extra holds declared keys but is not in the declaration order/u);
  // A namespace that is not an object, and an entry that is not an object, are named as
  // such instead of failing further on with a type error.
  rejected({ ...ENTERPRISE_CONFIG, extra: null }, /namespace extra must be an object with an owner and its keys/u);
  const brokenEntry = (value) => ({ ...ENTERPRISE_CONFIG, iam: { ...ENTERPRISE_CONFIG.iam, keys: { ...ENTERPRISE_CONFIG.iam.keys, HELUO_IAM_ISSUER: value } } });
  rejected(brokenEntry(undefined), /iam.HELUO_IAM_ISSUER: the entry must be an object/u);
  rejected(brokenEntry(['issuer']), /iam.HELUO_IAM_ISSUER: the entry must be an object/u);
  // The field check leaves such an entry to the declaration check instead of failing on it.
  assert.deepEqual(fieldProblems(brokenEntry(undefined)), []);
  // A field its owner's configuration does not accept would be written nowhere.
  assert.match(fieldProblems(declarationWith('iam', 'HELUO_IAM_ISSUER', { field: 'issuerUrl' })).join('\n'), /HELUO_IAM_ISSUER declares a field the IAM configuration does not accept: issuerUrl/u);
  assert.match(fieldProblems(declarationWith('gitee', 'HELUO_GITEE_HOST', { field: 'hostname' })).join('\n'), /HELUO_GITEE_HOST declares a field the Gitee configuration does not accept: hostname/u);
  // The one maker-side IAM field is not in the plugin's configuration on purpose.
  assert.deepEqual(fieldProblems(declarationWith('iam', 'HELUO_IAM_ISSUER', { field: 'allowInsecureHttp' })), []);
});

test('the makers read the declaration: no key table is kept a second time', () => {
  // The declaration is data: the standalone toolchain carries it without any import closure.
  assert.doesNotMatch(readFileSync(join(REPO, DECLARATION_PATH), 'utf8'), /^\s*import\s/mu);
  assert.equal(ENTERPRISE_CONFIG_SCHEMA, 'heluo-enterprise-config/1');
  for (const [namespace, declarations, module] of [['iam', IAM_DECLARATIONS, 'IAM'], ['gitee', GITEE_DECLARATIONS, 'GITEE'], ['desktop', DESKTOP_DECLARATIONS, 'DESKTOP']]) {
    const declared = DECLARED_RELEASE_KEYS.filter((entry) => entry.module === module);
    assert.deepEqual(Object.keys(declarations), declared.map(({ key }) => key));
    for (const [key, entry] of Object.entries(ENTERPRISE_CONFIG[namespace].keys)) {
      assert.equal(declarations[key].field, entry.field, key);
      assert.equal(declarations[key].kind, entry.kind, key);
    }
  }
  // Every owner named by a namespace is a workspace package.
  for (const owner of Object.values(ENTERPRISE_CONFIG).map((group) => group.owner).filter((owner) => owner !== null)) {
    const name = owner.slice('@heluo/'.length);
    assert.ok(['packages', 'services'].some((group) => {
      const manifest = join(REPO, group, name, 'package.json');
      return existsSync(manifest) && JSON.parse(readFileSync(manifest, 'utf8')).name === owner;
    }), `${owner} is a workspace package`);
  }
});

test('the report is the administrator\'s only guidance: every key says what it means and where its value comes from', () => {
  const entries = [...DECLARED_RELEASE_KEYS, ...Object.entries(LEGACY_RELEASE_KEYS).map(([key, entry]) => ({ key, ...entry }))];
  for (const entry of entries) {
    assert.equal(typeof entry.description, 'string', entry.key);
    assert.ok(entry.description.trim().length > 0, `${entry.key} has no description`);
  }
  // A key the workflow does not map needs no administrator, and says why it is not mapped.
  for (const entry of DECLARED_RELEASE_KEYS.filter(({ ci }) => ci === false)) {
    assert.equal(typeof entry.reason, 'string', entry.key);
    assert.equal(CI_SECRET_KEYS.includes(entry.key), false, entry.key);
  }
  // The client secret reaches CI as one Secret; the file variant is the standalone maker's alone.
  assert.equal(CI_SECRET_KEYS.includes('HELUO_IAM_CLIENT_SECRET'), true);
  assert.equal(CI_SECRET_KEYS.includes('HELUO_IAM_CLIENT_SECRET_FILE'), false);
  assert.match(ENTERPRISE_CONFIG.iam.keys.HELUO_IAM_CLIENT_SECRET_FILE.reason, /只供独立制包器/u);
});

test('the keys still in a legacy shape carry the marker and are listed apart from the declared keys', () => {
  assert.deepEqual(Object.keys(LEGACY_RELEASE_KEYS), [
    'HELUO_NACOS_SERVER_URL', 'HELUO_NACOS_NAMESPACE_ID', 'HELUO_NACOS_USERNAME', 'HELUO_NACOS_PASSWORD', 'HELUO_NACOS_TIMEOUT_MS',
  ]);
  for (const key of Object.keys(LEGACY_RELEASE_KEYS)) {
    const [, group] = Object.entries(ENTERPRISE_CONFIG).find(([, namespace]) => Object.hasOwn(namespace.keys, key));
    assert.equal(typeof group.keys[key].legacy, 'string', key);
    assert.equal(LEGACY_RELEASE_KEYS[key].sensitivity, group.keys[key].sensitivity, key);
    assert.equal(LEGACY_RELEASE_KEYS[key].ci, group.keys[key].ci ?? true, key);
    assert.equal(DECLARED_RELEASE_KEYS.some(({ key: declared }) => declared === key), false, `${key} is not a declared key`);
  }
  // The Nacos keys come from the skill manager's own configuration file and are not mapped.
  assert.equal(CI_SECRET_KEYS.includes('HELUO_NACOS_PASSWORD'), false);
  // No key is in a legacy JSON shape any more: the two Xiaoyuan documents are ten scalar keys.
  assert.equal(Object.values(ENTERPRISE_CONFIG).some((group) => Object.values(group.keys).some(({ legacy }) => legacy !== undefined && !group.keys.HELUO_NACOS_SERVER_URL)), false);
  // The Nacos key -> field table of the standalone package is the declaration.
  assert.deepEqual({ ...NACOS_ENV_MAP }, {
    HELUO_NACOS_SERVER_URL: 'serverUrl', HELUO_NACOS_NAMESPACE_ID: 'namespaceId', HELUO_NACOS_USERNAME: 'username',
    HELUO_NACOS_PASSWORD: 'password', HELUO_NACOS_TIMEOUT_MS: 'timeoutMs',
  });
});

test('every declared key is well formed and has exactly one landing place', () => {
  const seen = new Set();
  for (const { key, namespace, module, sensitivity, kind, required, ci, reason, channel, field, ref, refField, validate } of DECLARED_RELEASE_KEYS) {
    assert.match(key, /^HELUO_[A-Z0-9_]+$/u, key);
    assert.equal(key.startsWith('HELUO_FORGE_'), false, `${key}: the FORGE_ prefix belongs to run-time environment variables`);
    assert.equal(seen.has(key), false, `${key} is declared twice`);
    seen.add(key);
    assert.ok(['public', 'private', 'secret'].includes(sensitivity), `${key}: sensitivity`);
    assert.ok(KINDS.includes(kind), `${key}: kind ${kind}`);
    assert.equal(typeof required, 'boolean', `${key}: required`);
    assert.ok(['secret', 'variable'].includes(channel), `${key}: channel`);
    if (ci === false) assert.equal(typeof reason, 'string', `${key}: a key the workflow cannot map says why`);
    // Exactly one of a configuration field or a reference named by a field. A secret
    // delivered by a reference of its own states the reference and the field it fills, and
    // the two must agree. The build's own inputs are command-line options and have none.
    if (module === 'BUILD') {
      assert.equal([field, ref, refField].filter((value) => value !== undefined).length, 0, `${key}: the build's own inputs have no field or reference`);
    } else if (sensitivity === 'secret' && ref !== undefined) {
      assert.equal(refField, undefined, `${key}: a reference names the field it fills and no refField`);
      assert.equal(ref, credentialRefOf(namespace, field), `${key}: the reference is the namespace and the field`);
    } else {
      assert.equal([field, ref, refField].filter((value) => value !== undefined).length, 1, `${key}: field, ref or refField`);
    }
    if (sensitivity === 'secret') {
      assert.ok((ref !== undefined || refField !== undefined) && typeof validate === 'function', `${key}: a secret names its credential reference and validates its value`);
    }
    if (sensitivity !== 'secret') assert.equal(ref, undefined, `${key}: only a secret lands in a credential reference`);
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

test('the configuration file a local drill still uses accepts what the declaration knows, and nothing else', () => {
  // CI is the only entry for a value. The file parser remains for local drills and for
  // the standalone toolchain, so what it accepts is held to the declaration here, by
  // calling it: no second list of file keys is kept.
  const accepted = (key) => {
    try {
      parseEnvConfig(`${key}=value`, { allowSecret: true });
      return true;
    } catch (error) {
      if (error.code === 'CONFIG_UNKNOWN_KEY') return false;
      throw error;
    }
  };
  const entries = [...DECLARED_RELEASE_KEYS, ...Object.entries(LEGACY_RELEASE_KEYS).map(([key, entry]) => ({ key, ...entry }))];
  for (const { key, module } of entries) {
    // Every key that configures a package is read from a file, the Xiaoyuan keys included.
    // The build's own inputs are command-line options.
    assert.equal(accepted(key), module !== 'BUILD', key);
  }
  // A mistyped name is refused by name.
  assert.throws(() => parseEnvConfig('HELUO_IAM_ISSUER_URL=value'), { code: 'CONFIG_UNKNOWN_KEY', message: /unknown key "HELUO_IAM_ISSUER_URL"/u });
});

test('the release workflow maps exactly the declared CI secrets and reads exactly the declared variables', () => {
  const mapped = [...WORKFLOW.matchAll(/\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/gu)].map((match) => match[1]);
  // The runner token comes from `github.token`, so it is not among the mapped configuration secrets.
  assert.deepEqual([...new Set(mapped)].sort(), [...CI_SECRET_KEYS].sort());
  // Each mapping appears once: a second one would be a hand-written copy.
  assert.equal(mapped.length, CI_SECRET_KEYS.length);
  const read = [...WORKFLOW.matchAll(/\bvars\.([A-Za-z0-9_]+)/gu)].map((match) => match[1]);
  assert.deepEqual([...new Set(read)].sort(), [...CI_VARIABLE_KEYS].sort());
  // Without a mapping the build step cannot receive a key: the environment is the only entry.
  for (const key of ['HELUO_IAM_ISSUER', 'HELUO_IAM_AUTHORIZATION_ENDPOINT', 'HELUO_IAM_TOKEN_ENDPOINT', 'HELUO_IAM_JWKS_URI']) {
    assert.equal(CI_SECRET_KEYS.includes(key), true, key);
  }
  for (const key of Object.keys(GITEE_DECLARATIONS)) assert.equal(CI_SECRET_KEYS.includes(key), false, key);
});

test('the workflow takes configuration from the environment and from nothing else', () => {
  // CI is the only entry: the build step reads the mapped environment, never a file.
  const builds = [...WORKFLOW.matchAll(/node scripts\/build-employee-package\.mjs \\\n(?:[^\n]*\\\n)*[^\n]*/gu)].map((match) => match[0]);
  assert.equal(builds.length, 1);
  assert.match(builds[0], /--config-from-env/u);
  assert.doesNotMatch(WORKFLOW, /--config\s(?!-from-env)|--config=|source\s+\S*\.env|env-file/u);
});

/** The `KEY: ${{ secrets.KEY }}` line of a job's env block. */
const MAPPING = (key) => `          ${key}: \${{ secrets.${key} }}`;
/** The 1-based number of the one line equal to `line`, or 0 when there is none. */
const lineOf = (text, line) => text.split('\n').findIndex((candidate) => candidate === line) + 1;

test('the workflow blocks are what the declaration generates', () => {
  assert.deepEqual(workflowProblems(WORKFLOW), []);
  const lines = WORKFLOW.split('\n');
  // Each job maps its own keys, in declaration order, between its two markers.
  for (const job of WORKFLOW_JOBS) {
    const range = blockRange(lines, job);
    assert.notEqual(range, null, `${job} has an intact block`);
    assert.deepEqual(lines.slice(range.open + 1, range.close), mappingBlock(job, range.indent));
  }
  assert.deepEqual(WORKFLOW_JOBS.flatMap((job) => ciSecretKeysOf(job)), [...CI_SECRET_KEYS]);
  // Each generated block belongs to a job the committed workflow has.
  for (const job of WORKFLOW_JOBS) assert.match(WORKFLOW, new RegExp(`^  ${job}:\\n`, 'mu'));
});

test('a generated block that drifted from the declaration is reported by line', () => {
  const secret = MAPPING('HELUO_IAM_CLIENT_SECRET');
  const blockDiffers = (job, line) => `${WORKFLOW_LABEL} generated block for the ${job} job differs from the declaration at line ${line}; run node scripts/env-contract.mjs write`;
  // A mapping removed by hand.
  assert.deepEqual(workflowProblems(WORKFLOW.replace(`${secret}\n`, '')), [blockDiffers('employee', lineOf(WORKFLOW, secret))]);
  // A mapping added by hand.
  const added = WORKFLOW.replace(`${secret}\n`, `${MAPPING('HELUO_IAM_AUTH_MODE')}\n${secret}\n`);
  assert.deepEqual(workflowProblems(added), [blockDiffers('employee', lineOf(WORKFLOW, secret))]);
  // Two mappings swapped: the block is a list in declaration order, not a set.
  const reference = MAPPING('HELUO_IAM_CLIENT_SECRET_REF');
  const swapped = WORKFLOW.replace(`${reference}\n${secret}\n`, `${secret}\n${reference}\n`);
  assert.deepEqual(workflowProblems(swapped), [blockDiffers('employee', lineOf(WORKFLOW, reference))]);
  // A comment written into the block is gone at the next write.
  const commented = WORKFLOW.replace(`${secret}\n`, `${secret}\n          # written by hand\n`);
  assert.deepEqual(workflowProblems(commented), [blockDiffers('employee', lineOf(WORKFLOW, secret) + 1)]);
  // A mapping written in by hand, of a key the workflow does not map.
  const foreign = WORKFLOW.replace(`${secret}\n`, `${secret}\n          HELUO_IAM_CLIENT_SECRET_FILE: \${{ secrets.HELUO_IAM_CLIENT_SECRET_FILE }}\n`);
  assert.deepEqual(workflowProblems(foreign), [blockDiffers('employee', lineOf(WORKFLOW, secret) + 1)]);

  // A declared secret mapped a second time, outside its block, is still one more mapping
  // of a declared key: only the block can tell.
  const engineering = "          WITH_ENGINEERING: \${{ vars.HELUO_WITH_ENGINEERING == 'true' }}";
  const doubled = WORKFLOW.replace(`${engineering}\n`, `${engineering}\n${secret}\n`);
  assert.deepEqual(workflowProblems(doubled), [
    `${WORKFLOW_LABEL} line ${lineOf(WORKFLOW, engineering) + 1} maps the configuration secret HELUO_IAM_CLIENT_SECRET outside the generated block`,
  ]);
  // The same line under another name is not a declared configuration secret.
  const renamed = WORKFLOW.replace('GH_TOKEN: \${{ github.token }}', 'GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}');
  assert.notEqual(renamed, WORKFLOW);
  assert.deepEqual(workflowProblems(renamed), []);

  // A marker removed or repeated leaves no intact block: its mappings are reported with
  // it, once.
  const noBlock = (job) => `${WORKFLOW_LABEL} has no intact generated block for the ${job} job; restore the # >>> release-config:${job} and # <<< release-config:${job} markers, then run node scripts/env-contract.mjs write`;
  for (const job of WORKFLOW_JOBS) {
    for (const marker of [`# >>> release-config:${job}`, `# <<< release-config:${job}`]) {
      assert.deepEqual(workflowProblems(WORKFLOW.replace(`          ${marker}\n`, '')), [noBlock(job)]);
    }
  }
  const closer = '          # <<< release-config:employee\n';
  assert.deepEqual(workflowProblems(WORKFLOW.replace(closer, `${closer}${closer}`)), [noBlock('employee')]);
  // A marker swapped for its pair leaves no intact block either.
  assert.deepEqual(
    workflowProblems(WORKFLOW.replace('          # >>> release-config:employee\n', '          # <<< release-config:employee\n')),
    [noBlock('employee')],
  );
});

test('writing restores a drifted block and leaves the rest of the workflow as it is', () => {
  // The committed workflow is already in step: writing changes nothing.
  assert.equal(rewriteWorkflow(WORKFLOW), WORKFLOW);
  const secret = MAPPING('HELUO_IAM_CLIENT_SECRET');
  const drifted = WORKFLOW
    .replace(`${MAPPING('HELUO_IAM_AUTH_MODE')}\n`, '')
    .replace(`${secret}\n`, `${secret}\n          # written by hand\n`);
  const restored = rewriteWorkflow(drifted);
  assert.deepEqual(workflowProblems(restored), []);
  // Everything outside the blocks is byte for byte what it was.
  const outsideBlocks = (text) => {
    const lines = text.split('\n');
    for (const job of [...WORKFLOW_JOBS].reverse()) {
      const range = blockRange(lines, job);
      lines.splice(range.open, range.close - range.open + 1);
    }
    return lines.join('\n');
  };
  assert.equal(outsideBlocks(restored), outsideBlocks(drifted));
  // With a marker missing there is nowhere to write: the command says so instead of guessing.
  assert.throws(() => rewriteWorkflow(WORKFLOW.replace('          # >>> release-config:employee\n', '')), { code: 'BLOCK_MISSING', message: /employee/u });
  // Windows line endings survive the round trip.
  const crlf = rewriteWorkflow(drifted.replace(/\n/gu, '\r\n'));
  assert.equal(crlf.replace(/\r\n/gu, '\n'), restored);
});

test('an environment variable no declaration knows is reported by name', () => {
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_IAM_CLIENT_ID: 'c', HELUO_GITEE_HOST: 'h', HELUO_XIAOYUAN_OA_PULSAR_TOKEN: 't', HELUO_NACOS_TIMEOUT_MS: '1', HELUO_NETWORK_ZONE_DEV_DOP: 'http://d' }), []);
  // The two JSON documents are gone with their key names: one is reported like any typo.
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_XIAOYUAN_DEV_CONFIG: '{}', HELUO_XIAOYUAN_OA_CONFIG: '{}' }), ['HELUO_XIAOYUAN_DEV_CONFIG', 'HELUO_XIAOYUAN_OA_CONFIG']);
  assert.deepEqual(unknownReleaseEnvKeys({ PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 't', CI: 'true' }), []);
  // A run-time variable is not a release key, in either direction.
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_FORGE_STORE_DIRECTORY: '/s', HELUO_PROFILE: 'p' }), ['HELUO_PROFILE']);
  assert.deepEqual(unknownReleaseEnvKeys({ HELUO_IAM_DISCOVERY_UR: 'x', HELUO_DESKTOP_UPDATE_URLS: 'y', GITEE_TOKEN: 'z' }), ['HELUO_DESKTOP_UPDATE_URLS', 'HELUO_IAM_DISCOVERY_UR']);
  assert.deepEqual(unknownReleaseEnvKeys({}), []);
});

test('desktop declarations name the fields of the sections the shell reads', () => {
  const update = desktopUpdateConfigFromEnv({
    HELUO_DESKTOP_UPDATE_URL: 'http://update-5e2b.corp.example/feed/',
    HELUO_DESKTOP_UPDATE_ALLOW_INSECURE_HTTP: 'true',
    HELUO_DESKTOP_UPDATE_CHANNEL: 'canary',
    HELUO_DESKTOP_UPDATE_PUBLIC_KEY: 'synthetic-public-key-5e2b',
  });
  const presentation = desktopPresentationConfigFromEnv({ HELUO_IAM_DISPLAY_NAME: '集团统一认证' });
  const sectionFields = new Set([...Object.keys(update), ...Object.keys(presentation)]);
  for (const [key, entry] of Object.entries(DESKTOP_DECLARATIONS)) {
    assert.equal(sectionFields.has(entry.field), true, `${key} names a field no desktop section carries`);
  }
});

test('network zone declarations name the entries of the packaged rules', () => {
  const declared = DECLARED_RELEASE_KEYS.filter(({ module }) => module === 'NETWORK_ZONE');
  // The list the build reads is the declaration, not a second hand-written one.
  assert.deepEqual(declared.map(({ key }) => key), [...NETWORK_ZONE_CONFIG_KEYS]);
  const origins = { dev: 'http://devops-4c8e.corp.example', office: 'http://devopsbg-4c8e.corp.example' };
  const env = Object.fromEntries(declared.map(({ key, field }) => [key, origins[field.split('.')[1]]]));
  const zones = networkZonesConfigFromEnv(env);
  assert.equal(Object.keys(zones).length, declared.length);
  // `networkZones.<id>` is where a value lands in the install section of the packaged file.
  for (const { key, field } of declared) {
    assert.equal(zones[field.split('.')[1]], env[key], `${key} does not reach ${field}`);
  }
});

test('the Xiaoyuan namespace is nine scalar keys: seven land in the unified file, the two tokens are delivered by a reference of their own', () => {
  const xiaoyuan = ENTERPRISE_CONFIG.xiaoyuan;
  assert.equal(xiaoyuan.owner, '@heluo/forge-plugin-xiaoyuan');
  assert.deepEqual(Object.keys(xiaoyuan.keys), [
    'HELUO_XIAOYUAN_DEV_API_BASE_URL', 'HELUO_XIAOYUAN_DEV_BROKER_URL', 'HELUO_XIAOYUAN_DEV_PULSAR_NAMESPACE', 'HELUO_XIAOYUAN_DEV_PULSAR_TOKEN',
    'HELUO_XIAOYUAN_OA_API_BASE_URL', 'HELUO_XIAOYUAN_OA_BROKER_URL', 'HELUO_XIAOYUAN_OA_PULSAR_NAMESPACE', 'HELUO_XIAOYUAN_OA_PULSAR_TOKEN',
    'HELUO_XIAOYUAN_BOT_NAME',
  ]);
  // Every key is mapped into the employee job: the employee package is built once, with the plugin.
  for (const [key, entry] of Object.entries(xiaoyuan.keys)) {
    assert.equal(entry.legacy, undefined, key);
    assert.equal(entry.required, false, key);
    assert.equal(entry.ci ?? true, true, key);
    assert.equal(entry.job ?? 'employee', 'employee', key);
    assert.equal(entry.channel ?? 'secret', 'secret', key);
    assert.equal(entry.sensitivity, entry.field.endsWith('.pulsarToken') ? 'secret' : 'private', key);
  }
  // The two connections and the bot name: the fields of the namespace the base publishes. Which
  // connection is in use is not a key: the plugin takes it from the network zone.
  assert.deepEqual(XIAOYUAN_CONFIG_KEYS.map((key) => xiaoyuan.keys[key].field), [
    'dev.apiBaseUrl', 'dev.brokerUrl', 'dev.pulsarNamespace', 'oa.apiBaseUrl', 'oa.brokerUrl', 'oa.pulsarNamespace', 'botName',
  ]);
  // The tokens are the secrets the employee build delivers by a reference of its own.
  assert.deepEqual(DELIVERED_SECRET_KEYS, ['HELUO_XIAOYUAN_DEV_PULSAR_TOKEN', 'HELUO_XIAOYUAN_OA_PULSAR_TOKEN']);
  assert.deepEqual(DELIVERED_SECRET_KEYS.map((key) => xiaoyuan.keys[key].ref), ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_oa_pulsar_token']);
  assert.deepEqual(ciSecretKeysOf('employee'), [...CI_SECRET_KEYS]);
  // What the build hands the secrets manifest: a key that is set, with its value as written.
  // A blank key is not set: the reference is left to be provisioned on the terminal.
  assert.deepEqual(deliveredSecretsFromEnv({
    HELUO_XIAOYUAN_DEV_PULSAR_TOKEN: 'synthetic-dev-token',
    HELUO_XIAOYUAN_OA_PULSAR_TOKEN: '   ',
    HELUO_IAM_CLIENT_SECRET: 'synthetic-client-secret',
    HELUO_XIAOYUAN_BOT_NAME: 'corp-helper',
  }), [{ plugin: '@heluo/forge-plugin-xiaoyuan', namespace: 'xiaoyuan', field: 'dev.pulsarToken', value: 'synthetic-dev-token' }]);
  assert.deepEqual(deliveredSecretsFromEnv({}), []);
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

test('the standalone toolchain carries every validator and the declaration the maker loads', () => {
  for (const path of RELEASE_SUPPORT_FILES) {
    assert.match(path, /^(?:packages|services)\/[^/]+\/(?:src\/)?[^/]+\.mjs$/u, path);
    assert.equal(existsSync(join(REPO, path)) && statSync(join(REPO, path)).isFile(), true, `${path} is missing`);
  }
  // The declaration is one file at the shell's root: no per-package key table ships any more.
  assert.equal(RELEASE_SUPPORT_FILES.includes(DECLARATION_PATH), true);
  assert.equal(RELEASE_SUPPORT_FILES.some((path) => path.endsWith('/private-config.mjs')), false);
  // IAM 校验器实现已随零 DSH 共享内核迁到 packages/iam-core。
  assert.equal(RELEASE_SUPPORT_FILES.includes(`packages/iam-core/src/${IAM_VALIDATOR_MODULES[0]}`), true);
  for (const name of GITEE_VALIDATOR_MODULES) assert.equal(RELEASE_SUPPORT_FILES.includes(`packages/forge-plugin-gitee/src/${name}`), true);
  // The build tools read the declaration alone: no run-time source imports it.
  const importers = runtimeSources().filter((file) => /enterprise-config\.mjs/u.test(readFileSync(file, 'utf8')));
  assert.deepEqual(importers, []);
});

test('the command lists every key, reports a drifted block, writes the block, and says when it is in step', (t) => {
  const command = join(REPO, 'scripts/env-contract.mjs');
  // `write` only ever runs on a copy: a test must not rewrite the repository's own files.
  const run = (args, cwd) => spawnSync(process.execPath, [command, ...args], { cwd, encoding: 'utf8' });
  // Against the repository the commands only read.
  const report = run(['report'], REPO);
  assert.equal(report.status, 0);
  // An administrator works from this list: every key, its description, and where its value goes.
  assert.match(report.stdout, /The only entry is the release-bundle environment/u);
  for (const entry of [...DECLARED_RELEASE_KEYS, ...Object.entries(LEGACY_RELEASE_KEYS).map(([key, value]) => ({ key, ...value }))]) {
    assert.equal(report.stdout.includes(entry.key), true, entry.key);
    assert.ok(report.stdout.includes(entry.description), `${entry.key} does not show its description`);
  }
  // A key the workflow does not map says so, so that nobody records it in the environment.
  assert.match(report.stdout, /HELUO_IAM_CLIENT_SECRET_FILE\s+secret\s+path\s+optional\s+not in CI: /u);
  assert.equal(run(['check-sync'], REPO).status, 0);

  const root = mkdtempSync(join(tmpdir(), 'forge-env-contract-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workflow = join(root, WORKFLOW_PATH);
  mkdirSync(dirname(workflow), { recursive: true });
  writeFileSync(workflow, WORKFLOW);
  // In step: nothing is written.
  const inStep = run(['write'], root);
  assert.equal(inStep.status, 0);
  assert.equal(inStep.stdout.trim(), 'already in step with the declaration');
  assert.equal(readFileSync(workflow, 'utf8'), WORKFLOW);

  // Drifted: reported by file and line, then repaired.
  writeFileSync(workflow, WORKFLOW.replace(`${MAPPING('HELUO_IAM_CLIENT_SECRET')}\n`, ''));
  const drifted = run(['check-sync'], root);
  assert.equal(drifted.status, 1);
  assert.match(drifted.stderr, /generated block for the employee job differs from the declaration at line \d+/u);
  const written = run(['write'], root);
  assert.equal(written.status, 0);
  assert.equal(written.stdout.trim(), `wrote ${WORKFLOW_PATH}`);
  assert.equal(readFileSync(workflow, 'utf8'), WORKFLOW);
  assert.equal(run(['check-sync'], root).status, 0);
  // Without a marker the command stops: there is nowhere to put the mappings.
  writeFileSync(workflow, WORKFLOW.replace('          # >>> release-config:employee\n', ''));
  const blocked = run(['write'], root);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /BLOCK_MISSING: .*employee/u);
  // A command that no longer exists is refused by name.
  const usage = run(['check-template'], root);
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /usage: node scripts\/env-contract\.mjs report \[--json\] \| write \| check-sync/u);
});

test('the command runs from a path with a space and non-ASCII characters in it', (t) => {
  // The entry guard compares the path the command was invoked by with the module's own.
  // A file URL keeps a space percent-encoded, so a guard that compares against the URL
  // made every command exit 0 without a word: `check-sync` passed without checking.
  // The path starts from the real one: the temporary directory may lie behind a symlink
  // (`/var` on macOS), and the loader resolves the entry to its real location.
  const spaced = mkdtempSync(join(realpathSync(tmpdir()), '发布 contract '));
  t.after(() => rmSync(spaced, { recursive: true, force: true }));
  // The real command at the spaced path, with the repository's own library behind it.
  const entry = join(spaced, 'scripts', 'env-contract.mjs');
  mkdirSync(dirname(entry), { recursive: true });
  copyFileSync(join(REPO, 'scripts', 'env-contract.mjs'), entry);
  symlinkSync(join(REPO, 'scripts', 'lib'), join(spaced, 'scripts', 'lib'), 'junction');
  const run = (...args) => spawnSync(process.execPath, [entry, ...args], { cwd: REPO, encoding: 'utf8' });
  const report = run('report');
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /^release configuration contract \(names only, never values\)/u);
  const synced = run('check-sync');
  assert.equal(synced.status, 0, synced.stderr);
  assert.equal(synced.stdout.trim(), 'release workflow mapping blocks: ok (.github/workflows/release-bundle.yml)');
  const usage = run('check-template');
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /^usage: node scripts\/env-contract\.mjs report \[--json\] \| write \| check-sync/u);
});

test('the contract report lists every key and no value', () => {
  const reported = contract();
  assert.equal(reported.schema, 'heluo-release-config-contract/1');
  assert.deepEqual(reported.declared.map(({ key }) => key), DECLARED_RELEASE_KEYS.map(({ key }) => key));
  assert.deepEqual(reported.legacy.map(({ key }) => key), Object.keys(LEGACY_RELEASE_KEYS));
  assert.deepEqual(reported.ci, { secrets: [...CI_SECRET_KEYS], variables: [...CI_VARIABLE_KEYS] });
  const text = JSON.stringify(reported);
  for (const { key } of reported.declared) assert.equal(text.includes(key), true);
  // Names, kinds and routing only.
  assert.doesNotMatch(text, /corp\.example|synthetic-|password=|secret=/u);
});
