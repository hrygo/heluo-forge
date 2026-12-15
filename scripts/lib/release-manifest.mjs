import { basename } from 'node:path';
import { statSync } from 'node:fs';

export const RELEASE_MANIFEST_FILE = 'heluo-forge-release-manifest.json';
export const RELEASE_MANIFEST_SCHEMA = 'heluo-release-manifest/1';

/**
 * Machine-readable build provenance kept outside the draft Release body.
 * Configuration values never enter this manifest: keys and delivery flags only.
 */
export function releaseManifestOf(result, note) {
  if (typeof note?.bodySha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(note.bodySha256)) {
    throw new Error('release note metadata has no valid bodySha256');
  }
  if (typeof result?.host?.dshVersion !== 'string' || result.host.dshVersion.trim() === '') {
    throw new Error('employee package result has no valid host.dshVersion');
  }
  const bytes = statSync(result.archive).size;
  return {
    schema: RELEASE_MANIFEST_SCHEMA,
    tag: result.tag,
    version: result.version,
    source: {
      commit: result.source.commit,
      dirty: result.source.dirty,
      dshVersion: result.host.dshVersion,
    },
    changelog: {
      path: 'CHANGELOG.md',
      bodySha256: note.bodySha256,
    },
    employeeArchive: {
      name: basename(result.archive),
      bytes,
      sha256: result.archiveSha256,
    },
    ...(result.privateBuild === undefined ? {} : { privateBuild: result.privateBuild }),
    packages: result.packages.map(({ name, version, sha256, upstream }) => ({
      name,
      version,
      sha256,
      ...(upstream === undefined ? {} : { upstream }),
    })),
    companions: (result.companions ?? []).map(({ name, version, required, bytes: companionBytes, sha256 }) => ({
      name,
      version,
      required,
      bytes: companionBytes,
      sha256,
    })),
    configKeys: [...result.configKeys],
    clientSecretEmbedded: result.clientSecretEmbedded,
    ...(result.secretEmbedded === undefined ? {} : { secretEmbedded: result.secretEmbedded }),
  };
}
