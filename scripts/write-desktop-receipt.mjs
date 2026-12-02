#!/usr/bin/env node
/**
 * Write per-artifact credential-status receipts for one desktop lane's upload
 * directory (CORP-DSH-PLAN-026 §4.0).
 *
 * Each desktop lane rebuilds an embedded employee package before packaging its
 * installer(s). Binding `clientSecretEmbedded` to each final installer's
 * SHA-256 and byte length lets the downstream site builder verify every
 * installer independently, rather than trusting the separate employee lane.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DESKTOP_RECEIPT_SCHEMA, desktopReceiptName } from './lib/desktop-update-feed.mjs';

const INSTALLER_FILE_RE = /\.(?:exe|dmg|deb|zip)$/u;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function parseArgs(argv) {
  let employeeManifest = null;
  let uploadDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--employee-manifest') {
      employeeManifest = argv[++i] ?? null;
    } else if (arg === '--upload-dir') {
      uploadDir = argv[++i] ?? null;
    } else {
      fail('INVALID_ARGS', `unknown argument: ${arg}`);
    }
  }
  if (!employeeManifest || !uploadDir) {
    fail('INVALID_ARGS', 'both --employee-manifest and --upload-dir are required');
  }
  return { employeeManifest: resolve(employeeManifest), uploadDir: resolve(uploadDir) };
}

export function writeDesktopReceipts({ employeeManifest, uploadDir }) {
  const manifest = JSON.parse(readFileSync(resolve(employeeManifest), 'utf8'));
  if (typeof manifest?.clientSecretEmbedded !== 'boolean') {
    fail('PACKAGE_INCOMPLETE', `${employeeManifest} must declare boolean clientSecretEmbedded`);
  }
  const dir = resolve(uploadDir);
  const targets = readdirSync(dir).filter((name) => INSTALLER_FILE_RE.test(name)).sort();
  if (targets.length === 0) {
    fail('ASSET_MISSING', `no desktop installer artifacts found in ${dir}`);
  }
  const written = [];
  for (const fileName of targets) {
    const filePath = join(dir, fileName);
    const bytes = statSync(filePath).size;
    const sha256 = createHash('sha256').update(readFileSync(filePath)).digest('hex');
    const receipt = {
      schema: DESKTOP_RECEIPT_SCHEMA,
      fileName,
      sha256,
      bytes,
      clientSecretEmbedded: manifest.clientSecretEmbedded,
    };
    const receiptPath = join(dir, desktopReceiptName(fileName));
    writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o644 });
    written.push(receipt);
  }
  return written;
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
