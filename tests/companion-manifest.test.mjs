/**
 * Companion manifest contract (engineering suite + Teamflow).
 *
 * The declaration surface (`package.json` → `heluo.companions`) is what a maker
 * pins; the delivered `companions.json` is what the installer verifies before
 * touching a profile. These tests pin both, plus the fail-closed reading of the
 * delivered tarballs, so a wrong digest or a future `formatVersion` cannot be
 * mistaken for a valid companion set.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import test from 'node:test';

import {
  COMPANION_DIRECTORY,
  COMPANION_FORMAT_VERSION,
  COMPANION_MANIFEST_FILE,
  companionTarballName,
  createCompanionManifest,
  parseCompanionManifest,
  readCompanionDeclarations,
  readCompanionDelivery,
  serializeCompanionManifest,
  versionSatisfiesRange,
} from '../scripts/lib/companion-manifest.mjs';
import { versionSatisfiesRange as teamflowSatisfiesRange } from '../packages/forge-engineering-bundle/src/teamflow.mjs';
import { autoCompanionEngineAllows } from '../scripts/init-enterprise-plugin.mjs';

const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');

function declaration(overrides = {}) {
  return { name: 'dsh-plugin-teamflow', version: '0.3.5', ...overrides };
}

function manifestPackage(overrides = {}) {
  return { heluo: { companions: [declaration()] }, ...overrides };
}

/** A companion manifest plus its tarball bytes, keyed the way the delivery lays them out. */
function deliveryFixture(entries = [{ name: 'dsh-plugin-teamflow', version: '0.3.5', body: Buffer.from('teamflow-tgz') }]) {
  const files = new Map();
  const companions = entries.map(({ name, version, body, required }) => {
    const tarballName = companionTarballName({ name, version });
    files.set(join('/delivery', COMPANION_DIRECTORY, tarballName), body);
    return { name, version, required, tarball: { name: tarballName, sha256: sha256Of(body), bytes: body.length } };
  });
  const text = serializeCompanionManifest(createCompanionManifest({ companions }));
  files.set(join('/delivery', COMPANION_MANIFEST_FILE), Buffer.from(text));
  return {
    files,
    readFile: (path) => {
      if (!files.has(path)) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      return files.get(path);
    },
  };
}

const expectFailure = (fn, pattern) => assert.throws(fn, (error) => {
  assert.match(error.message, /companion manifest: /u);
  if (pattern !== undefined) assert.match(error.message, pattern);
  return true;
});

test('declarations default required to false and reject everything outside the declaration surface', () => {
  assert.deepEqual(readCompanionDeclarations({}), []);
  assert.deepEqual(readCompanionDeclarations({ heluo: {} }), []);
  assert.deepEqual(readCompanionDeclarations(manifestPackage({ heluo: { companions: [] } })), []);
  assert.deepEqual(readCompanionDeclarations(manifestPackage()), [{ name: 'dsh-plugin-teamflow', version: '0.3.5', required: false }]);
  assert.deepEqual(
    readCompanionDeclarations(manifestPackage({ heluo: { companions: [declaration({ required: true })] } })),
    [{ name: 'dsh-plugin-teamflow', version: '0.3.5', required: true }],
  );

  for (const [overrides, pattern] of [
    [{ name: undefined }, /\.name must be a non-empty string/u],
    [{ name: 'dsh plugin' }, /\.name must be a package name/u],
    [{ version: '' }, /\.version must be a non-empty string/u],
    [{ version: 'latest' }, /\.version must be an exact published version/u],
    [{ required: 'yes' }, /\.required must be a boolean/u],
    [{ tarball: {} }, /\.tarball is not a companion declaration field/u],
    [{ integrity: 'sha512-x' }, /\.integrity is not a companion declaration field/u],
  ]) {
    expectFailure(() => readCompanionDeclarations(manifestPackage({ heluo: { companions: [declaration(overrides)] } })), pattern);
  }

  expectFailure(() => readCompanionDeclarations(manifestPackage({ heluo: { companions: [declaration(), declaration()] } })), /duplicates dsh-plugin-teamflow/u);
  expectFailure(() => readCompanionDeclarations(manifestPackage({ heluo: { companions: [null] } })), /must be an object/u);
  expectFailure(() => readCompanionDeclarations(manifestPackage({ heluo: { companions: 'dsh-plugin-teamflow' } })), /must be an array/u);
  expectFailure(() => readCompanionDeclarations({ heluo: [] }), /heluo must be an object/u);
  expectFailure(() => readCompanionDeclarations(null), /package\.json must be a JSON object/u);
  expectFailure(
    () => readCompanionDeclarations({ heluo: { companions: [{}] } }, 'engineering/package.json'),
    /^companion manifest: engineering\/package\.json: heluo\.companions\[0\]\.name/u,
  );
});

test('a @heluo package or an entry package can never be declared as a companion', () => {
  for (const name of ['@heluo/forge-enterprise', '@heluo/forge-enterprise-bundle', '@heluo/forge-engineering', '@heluo/forge-engineering-bundle', '@heluo/forge-core-iam', '@heluo/forge-policy']) {
    expectFailure(() => readCompanionDeclarations(manifestPackage({ heluo: { companions: [declaration({ name })] } })), /must not be a @heluo package/u);
  }
  assert.deepEqual(
    readCompanionDeclarations(manifestPackage({ heluo: { companions: [declaration({ name: '@scope/teamflow' })] } })),
    [{ name: '@scope/teamflow', version: '0.3.5', required: false }],
  );
  assert.equal(companionTarballName({ name: '@scope/teamflow', version: '1.2.3' }), 'teamflow-1.2.3.tgz');
});

test('the delivered manifest round-trips with a fixed key order and a trailing newline', () => {
  const companions = [
    { name: 'dsh-plugin-teamflow', version: '0.3.5', required: true, tarball: { name: 'dsh-plugin-teamflow-0.3.5.tgz', sha256: sha256Of('a'), bytes: 1 } },
    { name: '@scope/other', version: '1.0.0', tarball: { name: 'other-1.0.0.tgz', sha256: sha256Of('b'), bytes: 2 } },
  ];
  const manifest = createCompanionManifest({ companions });
  assert.equal(manifest.formatVersion, COMPANION_FORMAT_VERSION);
  assert.equal(manifest.companions[1].required, false, 'omitted required is normalized to false');
  const text = serializeCompanionManifest(manifest);
  assert.match(text, /^\{\n  "formatVersion": 1,\n  "companions": \[\n/u);
  assert.match(text, /\n\}\n$/u);
  assert.equal(text, serializeCompanionManifest(parseCompanionManifest(text)), 'serialize is byte-stable for one input');
  assert.deepEqual(parseCompanionManifest(text), manifest);

  assert.deepEqual(createCompanionManifest({}).companions, []);
  assert.deepEqual(createCompanionManifest({ companions: undefined }).companions, []);
});

test('the delivered manifest fails closed on unknown format versions and malformed entries', () => {
  expectFailure(() => parseCompanionManifest(''), /must be a non-empty string/u);
  expectFailure(() => parseCompanionManifest('{'), /not valid JSON/u);
  expectFailure(() => parseCompanionManifest('[]'), /must be a JSON object/u);
  expectFailure(() => parseCompanionManifest(JSON.stringify({ formatVersion: 2, companions: [] })), /unsupported formatVersion 2/u);
  expectFailure(() => parseCompanionManifest(JSON.stringify({ companions: [] })), /unsupported formatVersion/u);
  expectFailure(() => parseCompanionManifest(JSON.stringify({ formatVersion: 1, companions: {} })), /companions must be an array/u);

  const valid = { formatVersion: 1, companions: [{ name: 'x', version: '1.0.0', tarball: { name: 'x-1.0.0.tgz', sha256: sha256Of('a'), bytes: 1 } }] };
  const mutate = (change) => JSON.stringify({ ...valid, companions: [{ ...valid.companions[0], ...change }] });
  expectFailure(() => parseCompanionManifest(mutate({ name: '@a/b/c' })), /must be a package name/u);
  expectFailure(() => parseCompanionManifest(mutate({ tarball: { name: '../x.tgz', sha256: sha256Of('a'), bytes: 1 } })), /plain file name/u);
  expectFailure(() => parseCompanionManifest(mutate({ tarball: { name: 'x-1.0.0.tgz', sha256: sha256Of('a').toUpperCase(), bytes: 1 } })), /lowercase sha256 hex digest/u);
  expectFailure(() => parseCompanionManifest(mutate({ tarball: { name: 'x-1.0.0.tgz', sha256: sha256Of('a'), bytes: -1 } })), /non-negative integer/u);
  expectFailure(() => parseCompanionManifest(mutate({ tarball: { name: 'x-1.0.0.tgz', sha256: sha256Of('a'), bytes: 1.5 } })), /non-negative integer/u);
  expectFailure(() => parseCompanionManifest(mutate({ tarball: undefined })), /tarball must be an object/u);
  expectFailure(() => serializeCompanionManifest({ formatVersion: 2, companions: [] }), /unsupported formatVersion 2/u);
  expectFailure(() => createCompanionManifest({ companions: [valid.companions[0], valid.companions[0]] }), /duplicate companion x/u);
});

test('the delivered tarballs are verified by name, byte count and digest before install', () => {
  const { readFile } = deliveryFixture();
  const delivery = readCompanionDelivery({ directory: '/delivery', readFile });
  assert.equal(delivery.formatVersion, COMPANION_FORMAT_VERSION);
  assert.deepEqual(delivery.companions, [{
    name: 'dsh-plugin-teamflow',
    version: '0.3.5',
    required: false,
    tarballName: 'dsh-plugin-teamflow-0.3.5.tgz',
    tarballPath: join('/delivery', COMPANION_DIRECTORY, 'dsh-plugin-teamflow-0.3.5.tgz'),
    sha256: sha256Of(Buffer.from('teamflow-tgz')),
    bytes: 12,
  }]);
  assert.deepEqual(readCompanionDelivery({ directory: '/delivery', readFile }).companions.map(({ name }) => name), ['dsh-plugin-teamflow']);
});

test('a missing, misplaced or corrupted companion tarball is refused with context and no content echo', () => {
  const empty = deliveryFixture([]);
  const emptyDelivery = readCompanionDelivery({ directory: '/delivery', readFile: empty.readFile });
  assert.deepEqual(emptyDelivery.companions, []);

  expectFailure(() => readCompanionDelivery({ directory: '/missing', readFile: empty.readFile }), /companions\.json is missing/u);
  expectFailure(() => readCompanionDelivery({ directory: '' }), /directory must be a non-empty string/u);

  const good = deliveryFixture();
  const tampered = deliveryFixture([{ name: 'dsh-plugin-teamflow', version: '0.3.5', body: Buffer.from('other-bytes') }]);
  const readGoodManifestBadBytes = (path) => (path.endsWith(COMPANION_MANIFEST_FILE) ? good.files.get(path) : tampered.files.get(path));
  expectFailure(
    () => readCompanionDelivery({ directory: '/delivery', readFile: readGoodManifestBadBytes }),
    /tarball is 11 bytes, manifest says 12/u,
  );

  const wrongDigest = new Map(good.files);
  const companionManifest = JSON.parse(String(good.files.get(join('/delivery', COMPANION_MANIFEST_FILE))));
  companionManifest.companions[0].tarball.sha256 = sha256Of('other-bytes');
  wrongDigest.set(join('/delivery', COMPANION_MANIFEST_FILE), Buffer.from(JSON.stringify(companionManifest)));
  const readWrongDigest = (path) => {
    if (!wrongDigest.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return wrongDigest.get(path);
  };
  expectFailure(() => readCompanionDelivery({ directory: '/delivery', readFile: readWrongDigest }), /tarball sha256 does not match the manifest/u);

  const mismatchedName = new Map(good.files);
  const renamed = JSON.parse(String(good.files.get(join('/delivery', COMPANION_MANIFEST_FILE))));
  renamed.companions[0].tarball.name = 'teamflow-0.3.5.tgz';
  mismatchedName.set(join('/delivery', COMPANION_MANIFEST_FILE), Buffer.from(JSON.stringify(renamed)));
  const readMismatchedName = (path) => {
    if (!mismatchedName.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return mismatchedName.get(path);
  };
  expectFailure(() => readCompanionDelivery({ directory: '/delivery', readFile: readMismatchedName }), /does not match dsh-plugin-teamflow-0\.3\.5\.tgz/u);

  const missingTarball = (path) => {
    if (path.startsWith(join('/delivery', COMPANION_DIRECTORY) + '/')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return good.files.get(path);
  };
  expectFailure(() => readCompanionDelivery({ directory: '/delivery', readFile: missingTarball }), /companion tarball dsh-plugin-teamflow-0\.3\.5\.tgz is missing/u);

  const notBytes = (path) => (path.startsWith(join('/delivery', COMPANION_DIRECTORY) + '/') ? 'text' : good.files.get(path));
  expectFailure(() => readCompanionDelivery({ directory: '/delivery', readFile: notBytes }), /tarball reader did not return bytes|tarball is/u);
});

test('semver range evaluators stay aligned across manifest, teamflow service, and standalone installer', () => {
  const cases = [
    ['0.3.5', '^0.3.5', true],
    ['0.3.9', '^0.3.5', true],
    ['0.3.4', '^0.3.5', false],
    ['0.4.0', '^0.3.5', false],
    ['0.0.3', '^0.0.3', true],
    ['0.0.4', '^0.0.3', false],
    ['1.2.3', '^1.2.0', true],
    ['2.0.0', '^1.2.0', false],
    ['0.3.7', '~0.3.5', true],
    ['0.4.0', '~0.3.5', false],
    ['0.3.6', '>=0.3.5 <0.3.7', true],
    ['0.3.7', '>=0.3.5 <0.3.7', false],
    ['0.3.7', '0.3.5 - 0.3.8', true],
    ['0.3.9', '0.3.5 - 0.3.8', false],
    ['0.4.1', '^0.3.5 || ^0.4.0', true],
    ['0.5.0', '^0.3.5 || ^0.4.0', false],
    ['0.3.7', '*', true],
    ['0.3.7-rc.1', '^0.3.5', false],
    ['0.3.5-rc.2', '>=0.3.5-rc.1 <0.4.0', true],
    ['0.3.6-rc.1', '>=0.3.5-rc.1 <0.4.0', false],
    ['not-a-version', '^0.3.5', false],
    ['0.3.5', 'not-a-range', false],
  ];
  for (const [version, range, expected] of cases) {
    const label = `${version} satisfies ${range}`;
    assert.equal(versionSatisfiesRange(version, range), expected, `companion-manifest: ${label}`);
    assert.equal(teamflowSatisfiesRange(version, range), expected, `teamflow: ${label}`);
    assert.equal(autoCompanionEngineAllows(version, range), expected, `init-enterprise-plugin: ${label}`);
  }
});
