#!/usr/bin/env node
/**
 * Write per-artifact credential-status receipts for one desktop lane's upload
 * directory (CORP-DSH-PLAN-026 §4.0).
 *
 * Each desktop lane stages the verified employee package before packaging its
 * installer(s). Binding `clientSecretEmbedded` to each final installer's
 * SHA-256 and byte length lets the downstream site builder verify every
 * installer independently. A bound build records its precise employee ZIP
 * in each receipt and covers the Windows update blockmap in the EXE receipt.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readEmployeeSourceReceipt, validateEmployeeSourceReceipt } from './extract-plugin-assets.mjs';
import { DESKTOP_RECEIPT_SCHEMA, desktopReceiptName } from './lib/desktop-update-feed.mjs';
import { CLIENT_SECRET_CIPHER, CLIENT_SECRET_ENCRYPTED_SCHEMA } from './init-enterprise-plugin.mjs';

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

function readDebEntry(path, entryPath) {
  return spawnSync('bash', [
    '-o', 'pipefail', '-c', 'dpkg-deb --fsys-tarfile "$1" | tar -xOf - -- "$2"',
    'verify-deb', path, entryPath,
  ]);
}

function verifyDebClientSecretPolicy(path, manifest, manifestBytes) {
  const listing = spawnSync('dpkg-deb', ['--contents', path], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
    maxBuffer: 32 * 1024 * 1024,
  });
  if (listing.status !== 0 || listing.error !== undefined) {
    fail('INSTALLER_UNVERIFIED', 'dpkg-deb could not list the final installer');
  }
  const hasDeliveryFile = /\/(?:iam-client-secret\.txt|client-secret\.json)(?:[\s/]|$)/mu.test(listing.stdout);
  if (!manifest.clientSecretEmbedded) {
    if (hasDeliveryFile) fail('CLIENT_SECRET_EMBEDDED', 'the final DEB carries an IAM client secret delivery file');
  } else {
    const secretFiles = [...listing.stdout.matchAll(/^-\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+(.+\/resources\/enterprise-assets\/enterprise-plugin\/iam-client-secret\.txt)$/gmu)];
    const bindings = [...listing.stdout.matchAll(/^-\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+(.+\/resources\/enterprise-assets\/enterprise-plugin\/client-secret\.json)$/gmu)];
    if (secretFiles.length !== 1 || bindings.length !== 1) {
      fail('CLIENT_SECRET_EMBEDDED', 'DEB with clientSecretEmbedded must carry encrypted iam-client-secret.txt and client-secret.json');
    }
    const unpackedBinding = readDebEntry(path, bindings[0][1]);
    let binding;
    try {
      if (unpackedBinding.status !== 0 || unpackedBinding.error !== undefined) throw new Error('extract failed');
      binding = JSON.parse(unpackedBinding.stdout.toString('utf8'));
    } catch {
      fail('CLIENT_SECRET_EMBEDDED', 'cannot inspect client-secret.json inside the final DEB');
    }
    if (binding?.schema !== CLIENT_SECRET_ENCRYPTED_SCHEMA || binding?.cipher !== CLIENT_SECRET_CIPHER) {
      fail('CLIENT_SECRET_EMBEDDED', 'the final DEB carries an unencrypted IAM client secret');
    }
  }
  const manifests = [...listing.stdout.matchAll(/^-\S+\s+\S+\s+\d+\s+\S+\s+\S+\s+(.+\/resources\/enterprise-assets\/employee-manifest\.json)$/gmu)];
  if (manifests.length !== 1) {
    fail('INSTALLER_UNVERIFIED', 'the final DEB must carry one regular employee assets manifest');
  }
  // Stream the package through tar so only the manifest is returned. pipefail
  // also rejects an incomplete data archive even if tar found the manifest.
  const unpacked = readDebEntry(path, manifests[0][1]);
  if (unpacked.status !== 0 || unpacked.error !== undefined || !unpacked.stdout.equals(manifestBytes)) {
    fail('INSTALLER_UNVERIFIED', 'the manifest inside the final DEB does not match the staged employee assets');
  }
}

export function writeDesktopReceipts({ employeeManifest, uploadDir, employeeSource }) {
  const manifestBytes = readFileSync(resolve(employeeManifest));
  const manifest = JSON.parse(manifestBytes);
  if (typeof manifest?.clientSecretEmbedded !== 'boolean') {
    fail('PACKAGE_INCOMPLETE', `${employeeManifest} must declare boolean clientSecretEmbedded`);
  }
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
    if (fileName.endsWith('.deb')) verifyDebClientSecretPolicy(join(dir, fileName), manifest, manifestBytes);
    const receipt = {
      schema: DESKTOP_RECEIPT_SCHEMA,
      ...assetMetadata(dir, fileName),
      clientSecretEmbedded: manifest.clientSecretEmbedded,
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
