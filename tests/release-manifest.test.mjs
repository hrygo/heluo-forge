import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { employeePackageSummary } from '../scripts/build-employee-package.mjs';
import { releaseManifestOf, RELEASE_MANIFEST_SCHEMA } from '../scripts/lib/release-manifest.mjs';

test('release manifest records build provenance from employee summary and never enters the Release body', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'forge-release-manifest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const archive = join(root, 'heluo-forge-employee-assets.zip');
  writeFileSync(archive, 'employee package bytes');
  const result = {
    tag: 'v1.2.3',
    version: '1.2.3',
    privateBuild: 2,
    source: { commit: 'a'.repeat(40), dirty: false },
    host: { dshVersion: '0.2.2-rc.5' },
    output: root,
    archive,
    archiveSha256: 'b'.repeat(64),
    packages: [
      { name: '@heluo/forge-enterprise-bundle', version: '1.2.3', sha256: 'c'.repeat(64) },
      {
        name: '@heluo/forge-plugin-egm',
        version: '1.2.3',
        sha256: 'f'.repeat(64),
        upstream: {
          repository: 'google/elephant-goldfish-model',
          ref: 'main',
          commit: 'd'.repeat(40),
          version: '0.2.0',
          archiveSha256: '0'.repeat(64),
          license: 'Apache-2.0',
        },
      },
    ],
    companions: [{ name: 'dsh-plugin-teamflow', version: '1.2.3', required: false, bytes: 9, sha256: 'd'.repeat(64) }],
    cli: { launchers: [] },
    configKeys: ['iam.issuer'],
    clientSecretEmbedded: false,
    secretEmbedded: false,
    deliveredSecrets: [],
  };
  const summary = employeePackageSummary(result);
  const manifest = releaseManifestOf(summary, { bodySha256: 'e'.repeat(64) });
  assert.equal(manifest.schema, RELEASE_MANIFEST_SCHEMA);
  assert.equal(manifest.source.dshVersion, '0.2.2-rc.5');
  assert.deepEqual(manifest.changelog, { path: 'CHANGELOG.md', bodySha256: 'e'.repeat(64) });
  assert.equal(manifest.employeeArchive.bytes, Buffer.byteLength('employee package bytes'));
  assert.deepEqual(manifest.configKeys, ['iam.issuer']);
  assert.equal(Object.hasOwn(manifest, 'body'), false);
  assert.throws(() => releaseManifestOf({ ...summary, host: undefined }, { bodySha256: 'e'.repeat(64) }), /host\.dshVersion/u);
});
