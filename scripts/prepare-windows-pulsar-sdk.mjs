import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import runtimeLock from '../services/forge-desktop/runtime-lock.json' with { type: 'json' };
import { readBundleEntries } from './lib/bundle-archive.mjs';

const [sdkDirectory, archivePath] = process.argv.slice(2);
if (!sdkDirectory || !archivePath) throw new Error('Expected the SDK directory and the Windows x64 archive path');

const { version, winX64 } = runtimeLock.pulsar;
const archive = readFileSync(archivePath);
if (createHash('sha512').update(archive).digest('hex') !== winX64.archiveSha512) {
  throw new Error('Windows x64 Pulsar SDK archive digest does not match runtime-lock.json');
}
const entries = readBundleEntries(archive, { prefix: 'binding/', withContent: true });
const [native] = entries;
if (entries.length !== 1 || native.path !== 'pulsar.node' || native.sha256 !== winX64.nativeSha256) {
  throw new Error('Windows x64 Pulsar addon does not match runtime-lock.json');
}

const moduleDirectory = join(resolve(sdkDirectory), 'node_modules', 'pulsar-client');
const manifest = JSON.parse(readFileSync(join(moduleDirectory, 'package.json'), 'utf8'));
if (manifest.name !== 'pulsar-client' || manifest.version !== version) {
  throw new Error('Installed Pulsar npm package does not match runtime-lock.json');
}
const bindingDirectory = join(moduleDirectory, 'lib', 'binding');
mkdirSync(bindingDirectory, { recursive: true });
writeFileSync(join(bindingDirectory, 'pulsar.node'), native.content, { flag: 'wx' });
