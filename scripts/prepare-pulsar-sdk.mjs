/** Prepare the locked SDK for the desktop target, including cross-built Linux arm64. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { EOL } from 'node:os';
import { join, resolve } from 'node:path';
import { rootCertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';
import runtimeLock from '../services/forge-desktop/runtime-lock.json' with { type: 'json' };
import { readBundleEntries } from './lib/bundle-archive.mjs';
import { execNpm } from './lib/bundle-rules.mjs';
import { verifyPulsarAddon } from './lib/pulsar-sdk.mjs';

const source = new URL('../services/forge-desktop/pulsar-sdk/', import.meta.url);

/** Check the outer archive before parsing, then the original member bytes before writing. */
export function installPulsarAddon(directory, target, archive, lock = runtimeLock.pulsar) {
  const pin = lock.targets[target];
  if (!pin || createHash('sha512').update(archive).digest('hex') !== pin.archiveSha512) {
    throw new Error(`Pulsar SDK archive digest does not match the lock for ${target}`);
  }
  const entries = readBundleEntries(archive, { prefix: 'binding/', withContent: true });
  if (entries.length !== 1 || entries[0].path !== 'pulsar.node') throw new Error('Expected only binding/pulsar.node');
  const module = join(directory, 'node_modules', 'pulsar-client');
  const manifest = JSON.parse(readFileSync(join(module, 'package.json'), 'utf8'));
  verifyPulsarAddon(manifest, entries[0].content, target, lock);
  const binding = join(module, 'lib', 'binding');
  mkdirSync(binding, { recursive: true });
  writeFileSync(join(binding, 'pulsar.node'), entries[0].content, { flag: 'wx' });
  // GenCertFile.js loads the native client before writing the Node root certificates.
  // Write the same PEM directly so the x64 runner never loads an arm64 binary.
  writeFileSync(join(module, 'src', 'cert.pem'), rootCertificates.join(EOL) + EOL);
}

function prepare(target, destination) {
  const pin = runtimeLock.pulsar.targets[target];
  if (!pin?.archiveUrl || !destination) throw new Error('Expected a supported desktop target and SDK directory');
  const directory = resolve(destination);
  mkdirSync(directory);
  for (const name of ['package.json', 'package-lock.json']) copyFileSync(new URL(name, source), join(directory, name));
  execNpm(['ci', '--registry=https://registry.npmjs.org', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: directory, stdio: 'inherit' });
  const archive = execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https',
    '--retry', '2', '--max-time', '180', pin.archiveUrl], { maxBuffer: 32 * 1024 * 1024 });
  installPulsarAddon(directory, target, archive);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) prepare(...process.argv.slice(2));
