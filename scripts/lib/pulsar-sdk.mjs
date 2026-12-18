import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nativeAddonTarget } from './cli-launcher-architecture.mjs';

/** Where the staged SDK keeps the client package, and the files its slimmed layout carries. */
export const PULSAR_SDK_CLIENT_PARTS = Object.freeze(['node_modules', 'pulsar-client']);
export const PULSAR_SDK_ENTRY = 'index.js';
export const PULSAR_SDK_BINDING_PARTS = Object.freeze(['lib', 'binding', 'pulsar.node']);
export const PULSAR_SDK_CERT_PARTS = Object.freeze(['src', 'cert.pem']);
export const PULSAR_SDK_NOTICES = 'THIRD-PARTY-NOTICES.txt';
/** Paths relative to `node_modules/pulsar-client`; the generated bundle replaces the whole JS dependency tree. */
export const PULSAR_SDK_FILES = Object.freeze([
  'package.json',
  PULSAR_SDK_ENTRY,
  PULSAR_SDK_BINDING_PARTS.join('/'),
  PULSAR_SDK_CERT_PARTS.join('/'),
  'LICENSE',
  'NOTICE',
  PULSAR_SDK_NOTICES,
]);
/** The slimmed SDK has one JS file, one native addon, its CA bundle and its licence texts; the ceiling catches regressions. */
export const PULSAR_SDK_BUDGET = Object.freeze({
  maxEntries: 16,
  maxBytes: 24 * 1024 * 1024,
});

export class PulsarSdkError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PulsarSdkError';
    this.code = code;
  }
}

/** The staging target is explicit: the build host may have another CPU. */
export function verifyPulsarAddon(manifest, bytes, target, lock) {
  const pin = lock?.targets?.[target];
  if (!pin || !lock.version || manifest?.name !== 'pulsar-client' || manifest.version !== lock.version) {
    throw new PulsarSdkError('PULSAR_SDK_INVALID', `Expected the locked Pulsar SDK for target ${target}`);
  }
  const platform = target.replace(/^mac-/u, 'darwin-').replace(/^win-/u, 'win32-');
  if (nativeAddonTarget(bytes) !== platform) {
    throw new PulsarSdkError('PULSAR_SDK_INVALID', `Pulsar addon does not match target ${target}`);
  }
  if (createHash('sha256').update(bytes).digest('hex') !== pin.nativeSha256) {
    throw new PulsarSdkError('PULSAR_SDK_INVALID', `Pulsar addon digest does not match the lock for ${target}`);
  }
}

function expectedLayout() {
  const files = new Set(PULSAR_SDK_FILES.map((file) => `${PULSAR_SDK_CLIENT_PARTS.join('/')}/${file}`));
  const directories = new Set(['node_modules', PULSAR_SDK_CLIENT_PARTS.join('/')]);
  for (const file of files) {
    const segments = file.split('/');
    for (let index = 1; index < segments.length; index += 1) directories.add(segments.slice(0, index).join('/'));
  }
  return { files, directories };
}

/**
 * Check the generated slim layout before staging and after copying: only the
 * fixed output files and their directories, no links or strays, the locked
 * native addon for `target`, a CA bundle, and the entry/byte budget.
 *
 * @returns {{version: string, files: number, entries: number, bytes: number, budget: {maxEntries: number, maxBytes: number}}}
 */
export function verifyPulsarSdk(directory, target, lock, { budget = PULSAR_SDK_BUDGET } = {}) {
  const root = resolve(directory);
  const invalid = (message) => new PulsarSdkError('PULSAR_SDK_INVALID', message);
  if (!existsSync(root) || !lstatSync(root).isDirectory()) {
    throw invalid(`Pulsar SDK directory not found: ${root}`);
  }
  const { files: expectedFiles, directories: expectedDirectories } = expectedLayout();
  const entries = [];
  const walk = (current, prefix) => {
    for (const dirent of readdirSync(current, { withFileTypes: true })) {
      const relative = prefix === '' ? dirent.name : `${prefix}/${dirent.name}`;
      const path = join(current, dirent.name);
      const character = lstatSync(path);
      if (character.isSymbolicLink()) throw invalid(`Pulsar SDK must not contain a symbolic link: ${relative}`);
      if (character.isDirectory()) {
        entries.push({ relative, kind: 'directory' });
        walk(path, relative);
      } else if (character.isFile()) {
        entries.push({ relative, kind: 'file', bytes: character.size });
      } else {
        throw invalid(`Pulsar SDK contains an unsupported entry: ${relative}`);
      }
    }
  };
  walk(root, '');
  const presentFiles = new Set(entries.filter((entry) => entry.kind === 'file').map((entry) => entry.relative));
  const presentDirectories = new Set(entries.filter((entry) => entry.kind === 'directory').map((entry) => entry.relative));
  const missingFiles = [...expectedFiles].filter((file) => !presentFiles.has(file)).sort();
  if (missingFiles.length > 0) throw invalid(`Pulsar SDK layout is missing: ${missingFiles.join(', ')}`);
  const missingDirectories = [...expectedDirectories].filter((directory) => !presentDirectories.has(directory)).sort();
  if (missingDirectories.length > 0) throw invalid(`Pulsar SDK layout is missing directories: ${missingDirectories.join(', ')}`);
  const unexpected = entries
    .map((entry) => entry.relative)
    .filter((relative) => !expectedFiles.has(relative) && !expectedDirectories.has(relative))
    .sort();
  if (unexpected.length > 0) throw invalid(`Pulsar SDK layout carries unexpected entries: ${unexpected.join(', ')}`);

  const module = join(root, ...PULSAR_SDK_CLIENT_PARTS);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(module, 'package.json'), 'utf8'));
  } catch {
    throw invalid('Pulsar SDK package.json is not valid JSON');
  }
  const addon = readFileSync(join(module, ...PULSAR_SDK_BINDING_PARTS));
  verifyPulsarAddon(manifest, addon, target, lock);
  const entry = readFileSync(join(module, PULSAR_SDK_ENTRY));
  if (entry.length === 0) throw invalid('Pulsar SDK index.js is empty');
  const certificates = readFileSync(join(module, ...PULSAR_SDK_CERT_PARTS), 'utf8');
  if (!certificates.startsWith('-----BEGIN CERTIFICATE-----') || !certificates.includes('-----END CERTIFICATE-----')) {
    throw invalid('Pulsar SDK src/cert.pem is not a PEM certificate bundle');
  }

  const fileCount = entries.filter((entry) => entry.kind === 'file').length;
  const bytes = entries.reduce((total, entry) => total + (entry.bytes ?? 0), 0);
  const entryCount = entries.length;
  if (entryCount > budget.maxEntries) {
    throw new PulsarSdkError('PULSAR_SDK_BUDGET_EXCEEDED', `Pulsar SDK has ${entryCount} entries, exceeding budget ${budget.maxEntries}`);
  }
  if (bytes > budget.maxBytes) {
    throw new PulsarSdkError('PULSAR_SDK_BUDGET_EXCEEDED', `Pulsar SDK is ${bytes} bytes, exceeding budget ${budget.maxBytes}`);
  }
  return {
    version: manifest.version,
    files: fileCount,
    entries: entryCount,
    bytes,
    budget: { maxEntries: budget.maxEntries, maxBytes: budget.maxBytes },
  };
}
