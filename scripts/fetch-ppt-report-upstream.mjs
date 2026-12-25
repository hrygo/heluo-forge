#!/usr/bin/env node
/**
 * Build-time helper: download the private GitHub Release asset named by a
 * compact pointer on stdin, confirm it is not publicly reachable, verify it,
 * and materialize the plugin snapshot.
 *
 * Input on stdin (JSON):
 *   { "pointer": { "assetId", "sha256", "version" },
 *     "repository": "owner/name",
 *     "destination": "/abs/path/upstream", "fontToolsDir": "/abs/path/third_party/fontTools" }
 *
 * Output on stdout: the provenance JSON written beside the package as source.json.
 * The token is read from PPT_REPORT_ASSET_TOKEN, falling back to GH_TOKEN or
 * GITHUB_TOKEN for local use, and is never printed.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PPT_REPORT_UPSTREAM_ERROR_CODES,
  parsePptReportArchivePointer,
  downloadAndStagePptReportArchive,
} from './lib/ppt-report-upstream.mjs';

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  const request = JSON.parse(await readStdin());
  const pointer = parsePptReportArchivePointer(request?.pointer);
  if (typeof request?.destination !== 'string' || request.destination === '') {
    throw new Error('destination is required');
  }
  if (typeof request?.fontToolsDir !== 'string' || request.fontToolsDir === '') {
    throw new Error('fontToolsDir is required');
  }
  const token = process.env.PPT_REPORT_ASSET_TOKEN || process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const provenance = await downloadAndStagePptReportArchive({
    pointer,
    destination: resolve(request.destination),
    fontToolsDir: resolve(request.fontToolsDir),
    repository: request.repository,
    token,
  });
  process.stdout.write(`${JSON.stringify(provenance)}\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    const code = typeof error?.code === 'string' ? error.code : PPT_REPORT_UPSTREAM_ERROR_CODES.VALIDATION_FAILED;
    process.stderr.write(`${code}: ${error?.message ?? error}\n`);
    process.exitCode = 1;
  });
}
