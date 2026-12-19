import assert from 'node:assert/strict';
import { appendFileSync, createReadStream, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const repository = 'corp-example/coremail';
const endpoint = `https://api.github.com/repos/${repository}`;
export const repositoryUrl = `https://github.com/${repository}`;
export const readCredential = 'synthetic-read';
export const fixtureInputVariable = 'FORGE_COREMAIL_S0_RELEASE_FIXTURE';

// A closed transport for the generated Release. Its trace records actions only.
export function releaseTransport({ lock, original, trace, preparing }) {
  const { repository_id, release_id, tag, assets } = lock;
  const release = {
    id: release_id, tag_name: tag, draft: false, prerelease: false,
    url: `${endpoint}/releases/${release_id}`, published_at: '2026-12-01T00:00:00Z',
    assets: assets.map(({ id, name, bytes, sha256 }) => ({
      id, name, size: bytes, state: 'uploaded', digest: `sha256:${sha256}`,
    })),
  };
  function record(action) {
    appendFileSync(trace, `${action}\n`, { mode: 0o600 });
  }
  return async (url, options) => {
    assert.equal(options.method, 'GET');
    assert.equal(options.headers.authorization, `Bearer ${readCredential}`);
    if (url === endpoint) {
      record('repository');
      return Response.json({ id: repository_id, full_name: repository });
    }
    if (url === `${endpoint}/releases/latest`) {
      record('latest');
      assert.ok(preparing, 'the recovered batch must query its pinned Release');
      return Response.json(release);
    }
    if (url === release.url) {
      record('pinned');
      return Response.json(release);
    }
    const asset = preparing && assets.find(({ id }) => url === `${endpoint}/releases/assets/${id}`);
    assert.ok(asset, 'unexpected Release fixture request');
    record('asset');
    return new Response(Readable.toWeb(createReadStream(join(original, asset.name))));
  };
}

// The isolated preparation child preloads this module through Node's --import.
const entry = fileURLToPath(new URL('../../../lib/coremail-release.mjs', import.meta.url));
if (process.argv[1] === entry && process.env[fixtureInputVariable]) {
  globalThis.fetch = releaseTransport(JSON.parse(readFileSync(process.env[fixtureInputVariable], 'utf8')));
}
