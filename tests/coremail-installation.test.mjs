import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { readCoremailInstallation } from '../scripts/lib/coremail-host/coremail-installation.mjs';

const target = {
  'darwin-arm64': 'macos-arm64', 'linux-arm64': 'linux-arm64', 'linux-x64': 'linux-x64',
  'win32-arm64': 'windows-arm64-employee-web', 'win32-x64': 'windows-x64',
}[`${process.platform}-${process.arch}`];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('the signed v2 installation uses a 32-character build identifier and full artifact digests',
  { skip: !target }, async () => {
    using temp = mkdtempDisposableSync(join(tmpdir(), 'forge-coremail-installation-'));
    const home = realpathSync(temp.path);
    const trust = join(home, 'trust');
    const protocol = 'coremail-managed-v2';
    const version = '1.2.3';
    const installId = sha256('staged candidate');
    const root = join(home, protocol, 'versions', version);
    const entry = 'node_modules/coremail/bin/cli.js';
    const managed = 'scripts/coremail-managed.js';
    const managedEntry = `node_modules/coremail/${managed}`;
    const put = (path, bytes) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    };
    put(join(root, entry), 'cli');
    put(join(root, managedEntry), 'managed');
    const manifest = JSON.stringify({ version, entry, files: [
      { path: entry, sha256: sha256('cli'), bytes: 3 },
      { path: managedEntry, sha256: sha256('managed'), bytes: 7 },
    ] });
    put(join(root, 'offline-manifest.json'), manifest);
    const nodeSha = sha256('node');
    put(join(home, 'forge-coremail-node', nodeSha + (process.platform === 'win32' ? '.exe' : '')), 'node');
    put(join(home, 'profiles', 'web', 'forge-coremail.json'), JSON.stringify({ version, installId, protocol }));
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    put(join(trust, 'release.pem'), publicKey.export({ type: 'spki', format: 'pem' }));
    const packageSha = sha256('application');
    const runtimeSha = sha256('offline archive');

    function prepare(buildId) {
      // Keys are in canonical order for the closure signature and receipt.
      const payload = {
        checked: { runtime: {
          assets: { application: { sha256: packageSha } }, build_id: buildId, dsh_mail: { version },
          managed: { path: managed, sha256: sha256('managed'), shared: { protocol } },
          offline: { manifest_sha256: sha256(manifest), sha256: runtimeSha },
        } },
        release: { version }, schema: 'coremail-forge-closure-payload-v1',
        spec: { components: { node: { artifact: { bytes: 4, sha256: nodeSha } } }, evidence: 'native', target },
      };
      const envelope = JSON.stringify({
        algorithm: 'ed25519', key_id: sha256(publicKey.export({ type: 'spki', format: 'der' })), payload,
        schema: 'coremail-forge-closure-v1',
        signature: sign(null, Buffer.from(`Coremail Forge closure v1\0${JSON.stringify(payload)}`), privateKey).toString('base64'),
      });
      put(join(root, 'activation-evidence', 'forge-closure.json'), envelope);
      put(join(root, 'installation.json'), JSON.stringify({
        version, install_id: installId, runtime_sha256: runtimeSha, distribution_sha256: sha256(envelope),
      }));
    }

    const buildId = `sha256:${'a'.repeat(32)}`;
    const read = () => readCoremailInstallation(home, 'web', trust, new AbortController().signal);
    prepare(buildId);
    const installation = await read();
    assert.deepEqual(installation.activeRef, {
      version, install_id: sha256(JSON.stringify([version, buildId, `sha256:${packageSha}`, `sha256:${sha256('cli')}`])),
    });
    prepare(`sha256:${'a'.repeat(64)}`);
    await assert.rejects(read(), /COREMAIL_INSTALL_UNVERIFIED/);
  });
