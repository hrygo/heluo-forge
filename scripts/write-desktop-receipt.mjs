#!/usr/bin/env node
/**
 * Write per-artifact credential-status receipts for one desktop lane's upload
 * directory (CORP-DSH-PLAN-026 §4.0).
 *
 * Each desktop lane stages the verified employee package before packaging its
 * installer(s). Binding `clientSecretEmbedded` and `secretEmbedded` to each final
 * installer's SHA-256 and byte length lets the downstream site builder verify
 * every installer independently. For a DEB the secrets inside the final
 * installer are checked against the staged employee assets. A bound build records its precise employee ZIP
 * in each receipt and covers the Windows update blockmap in the EXE receipt.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readEmployeeSourceReceipt, validateEmployeeSourceReceipt } from './extract-plugin-assets.mjs';
import { DESKTOP_RECEIPT_SCHEMA, desktopReceiptName, embedsSecret } from './lib/desktop-update-feed.mjs';
import { CLIENT_SECRET_CIPHER, CLIENT_SECRET_ENCRYPTED_SCHEMA, isDeliverySecretEnvelope, SECRETS_DELIVERY_FILE, SECRETS_DELIVERY_SCHEMA, SECRETS_DIRECTORY } from './init-enterprise-plugin.mjs';

const EMPLOYEE_MANIFEST_FILE = 'employee-manifest.json';

const INSTALLER_FILE_RE = /\.(?:exe|dmg|deb)$/u;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function parseArgs(argv) {
  let employeeManifest = null;
  let uploadDir = null;
  let sourceReceiptPath;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--employee-manifest') {
      employeeManifest = argv[++i] ?? null;
    } else if (arg === '--upload-dir') {
      uploadDir = argv[++i] ?? null;
    } else if (arg === '--source-receipt') {
      sourceReceiptPath = argv[++i];
      if (!sourceReceiptPath || sourceReceiptPath.startsWith('--')) fail('INVALID_ARGS', '--source-receipt requires a path');
    } else {
      fail('INVALID_ARGS', `unknown argument: ${arg}`);
    }
  }
  if (!employeeManifest || !uploadDir) {
    fail('INVALID_ARGS', 'both --employee-manifest and --upload-dir are required');
  }
  return { employeeManifest, uploadDir, employeeSource: readEmployeeSourceReceipt(sourceReceiptPath) };
}

function assetMetadata(directory, fileName) {
  const path = join(directory, fileName);
  const file = statSync(path, { throwIfNoEntry: false });
  if (!file?.isFile()) fail('ASSET_MISSING', `${fileName} is missing from the upload directory`);
  return { fileName, bytes: file.size, sha256: createHash('sha256').update(readFileSync(path)).digest('hex') };
}

const ASSETS_IN_DEB = 'resources/enterprise-assets';
/** A regular file in `dpkg-deb --contents` output; directories and links start with another letter. */
const DEB_REGULAR_FILE = /^-\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+(.+)$/gmu;

/**
 * List the final DEB once: its regular files below the employee assets, each by
 * its path below them (what is left when `resources/enterprise-assets/` is cut off).
 */
function listDebAssets(path) {
  const listing = spawnSync('dpkg-deb', ['--contents', path], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    maxBuffer: 32 * 1024 * 1024,
  });
  if (listing.status !== 0 || listing.error !== undefined) {
    fail('INSTALLER_UNVERIFIED', 'dpkg-deb could not list the final installer');
  }
  const marker = `/${ASSETS_IN_DEB}/`;
  const files = new Map();
  for (const [, file] of listing.stdout.matchAll(DEB_REGULAR_FILE)) {
    const at = file.indexOf(marker);
    if (at !== -1 && !files.has(file.slice(at + marker.length))) files.set(file.slice(at + marker.length), file);
  }
  return files;
}

/** The bytes of one file of the final DEB, or null when they could not be read whole. */
function readDebFile(path, entry) {
  // Stream the package through tar so only that file is returned. pipefail also
  // rejects an incomplete data archive even if tar found the file.
  const unpacked = spawnSync('bash', [
    '-o', 'pipefail', '-c', 'dpkg-deb --fsys-tarfile "$1" | tar -xOf - -- "$2"',
    'verify-deb', path, entry,
  ]);
  return unpacked.status === 0 && unpacked.error === undefined ? unpacked.stdout : null;
}

/**
 * The final DEB against the staged employee assets. Its employee manifest is the
 * staged one. It carries the secrets the staged package delivers and nothing
 * else: a current package's secrets manifest with exactly the encrypted files it
 * names, or — for a package built before that manifest — the IAM client secret's
 * two files, bound and encrypted.
 *
 * The Linux DEB keeps the encrypted delivery, because the account that runs the
 * shell cannot remove the files of a system package (#833). What must never be
 * in it is a secret in the clear, or a secret file that nothing vouched for.
 */
function verifyDebAssets(deb, manifest, manifestBytes, stagedRoot) {
  const files = listDebAssets(deb);
  const legacy = ['enterprise-plugin/iam-client-secret.txt', 'enterprise-plugin/client-secret.json'].map((file) => files.get(file) ?? null);
  const underSecrets = [...files.keys()].filter((file) => file.startsWith(`${SECRETS_DIRECTORY}/`))
    .map((file) => file.slice(SECRETS_DIRECTORY.length + 1)).sort();
  const carriesFile = legacy.some((file) => file !== null) || underSecrets.length > 0;
  if (!embedsSecret(manifest)) {
    if (carriesFile) fail('CLIENT_SECRET_EMBEDDED', 'the final DEB carries a secret delivery file');
  } else if (underSecrets.length > 0) {
    if (legacy.some((file) => file !== null)) {
      fail('CLIENT_SECRET_EMBEDDED', 'the final DEB carries a secrets manifest and the IAM client secret files beside the tarball');
    }
    // The DEB's secrets are the staged package's: read what the staged manifest
    // names, then find exactly that inside the installer.
    let staged;
    let delivery;
    try {
      staged = readFileSync(join(stagedRoot, SECRETS_DIRECTORY, SECRETS_DELIVERY_FILE));
      delivery = JSON.parse(staged.toString('utf8'));
    } catch {
      fail('PACKAGE_INCOMPLETE', `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE} of the staged employee assets cannot be read`);
    }
    const named = Array.isArray(delivery?.secrets) ? delivery.secrets.map((entry) => entry?.file) : null;
    if (!underSecrets.includes(SECRETS_DELIVERY_FILE)) {
      fail('CLIENT_SECRET_EMBEDDED', 'the final DEB carries secret files and no secrets manifest');
    }
    if (delivery?.schema !== SECRETS_DELIVERY_SCHEMA || named === null || named.some((name) => typeof name !== 'string')
      || JSON.stringify([...named].sort()) !== JSON.stringify(underSecrets.filter((name) => name !== SECRETS_DELIVERY_FILE))) {
      fail('CLIENT_SECRET_EMBEDDED', 'the secret files inside the final DEB are not the ones the secrets manifest lists');
    }
    const unpackedManifest = readDebFile(deb, files.get(`${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`));
    if (unpackedManifest === null || !unpackedManifest.equals(staged)) {
      fail('INSTALLER_UNVERIFIED', 'the secrets manifest inside the final DEB does not match the staged employee assets');
    }
    for (const name of named) {
      const sealed = readDebFile(deb, files.get(`${SECRETS_DIRECTORY}/${name}`));
      if (sealed === null || !isDeliverySecretEnvelope(sealed)) {
        fail('CLIENT_SECRET_EMBEDDED', `the final DEB carries an unencrypted secret (${SECRETS_DIRECTORY}/${name})`);
      }
    }
  } else if (manifest.secretEmbedded === true) {
    fail('CLIENT_SECRET_EMBEDDED', 'DEB with secretEmbedded must carry the secrets manifest and its files');
  } else if (manifest.clientSecretEmbedded) {
    // A package built before the secrets manifest: the IAM client secret beside the tarball.
    if (legacy.includes(null)) {
      fail('CLIENT_SECRET_EMBEDDED', 'DEB with clientSecretEmbedded must carry encrypted iam-client-secret.txt and client-secret.json');
    }
    let binding = null;
    try {
      binding = JSON.parse(readDebFile(deb, legacy[1])?.toString('utf8'));
    } catch {
      binding = null;
    }
    const sealed = readDebFile(deb, legacy[0]);
    if (binding?.schema !== CLIENT_SECRET_ENCRYPTED_SCHEMA || binding?.cipher !== CLIENT_SECRET_CIPHER
      || sealed === null || !isDeliverySecretEnvelope(sealed)) {
      fail('CLIENT_SECRET_EMBEDDED', 'the final DEB carries an unencrypted IAM client secret');
    }
  }
  const installed = files.get(EMPLOYEE_MANIFEST_FILE);
  const unpacked = installed === undefined ? null : readDebFile(deb, installed);
  if (installed === undefined) fail('INSTALLER_UNVERIFIED', 'the final DEB must carry one regular employee assets manifest');
  if (unpacked === null || !unpacked.equals(manifestBytes)) {
    fail('INSTALLER_UNVERIFIED', 'the manifest inside the final DEB does not match the staged employee assets');
  }
}

export function writeDesktopReceipts({ employeeManifest, uploadDir, employeeSource }) {
  const stagedManifest = resolve(employeeManifest);
  const manifestBytes = readFileSync(stagedManifest);
  const manifest = JSON.parse(manifestBytes);
  // `clientSecretEmbedded` speaks for the IAM client secret, `secretEmbedded` for
  // every delivered secret; a package built before the second states the first alone.
  if (typeof manifest?.clientSecretEmbedded !== 'boolean' || typeof embedsSecret(manifest) !== 'boolean') {
    fail('PACKAGE_INCOMPLETE', `${employeeManifest} must declare boolean clientSecretEmbedded and secretEmbedded`);
  }
  const embedded = embedsSecret(manifest);
  const xiaoyuanConfigEmbedded = Array.isArray(manifest.packages)
    && manifest.packages.some((pkg) => pkg?.name === '@heluo/forge-plugin-xiaoyuan');
  const dir = resolve(uploadDir);
  const targets = readdirSync(dir).filter((name) => INSTALLER_FILE_RE.test(name)).sort();
  if (targets.length === 0) {
    fail('ASSET_MISSING', `no desktop installer artifacts found in ${dir}`);
  }
  if (employeeSource !== undefined) validateEmployeeSourceReceipt(employeeSource);
  const receipts = targets.map((fileName) => {
    if (xiaoyuanConfigEmbedded && !fileName.endsWith('.exe')) {
      fail('PACKAGE_INCOMPLETE', 'the Xiaoyuan private configuration is scoped to Windows installers');
    }
    if (fileName.endsWith('.deb')) verifyDebAssets(join(dir, fileName), manifest, manifestBytes, dirname(stagedManifest));
    const receipt = {
      schema: DESKTOP_RECEIPT_SCHEMA,
      ...assetMetadata(dir, fileName),
      clientSecretEmbedded: manifest.clientSecretEmbedded,
      secretEmbedded: embedded,
      ...(xiaoyuanConfigEmbedded && { xiaoyuanConfigEmbedded }),
    };
    if (employeeSource !== undefined) {
      receipt.employeeSource = employeeSource;
      if (fileName.endsWith('.exe')) receipt.blockmap = assetMetadata(dir, `${fileName}.blockmap`);
    }
    return receipt;
  });
  for (const receipt of receipts) {
    const receiptPath = join(dir, desktopReceiptName(receipt.fileName));
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o644 });
  }
  return receipts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = parseArgs(process.argv.slice(2));
    writeDesktopReceipts(args);
  } catch (error) {
    process.stderr.write(`${error?.code ?? 'ERROR'}: ${error?.message ?? String(error)}\n`);
    process.exitCode = 1;
  }
}
