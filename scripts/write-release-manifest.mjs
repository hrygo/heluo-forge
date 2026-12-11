#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { releaseManifestOf } from './lib/release-manifest.mjs';

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail('INVALID_INPUT', `${label} is not readable JSON`);
  }
}

function parseArguments(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (!['--package', '--note', '--output'].includes(flag)) fail('BAD_ARGUMENT', `unknown argument ${flag}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${flag} requires a value`);
    values[flag.slice(2)] = value;
    index += 1;
  }
  for (const key of ['package', 'note', 'output']) {
    if (values[key] === undefined) fail('BAD_ARGUMENT', `--${key} is required`);
  }
  return values;
}

function main() {
  const options = parseArguments(process.argv.slice(2));
  const result = readJson(resolve(options.package), '--package');
  const note = readJson(resolve(options.note), '--note');
  const manifest = releaseManifestOf(result, note);
  writeFileSync(resolve(options.output), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  process.stdout.write(`${JSON.stringify({ output: resolve(options.output), bodySha256: note.bodySha256 })}\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error.code ?? 'FAILED'}: ${error.message}\n`);
    process.exitCode = 1;
  }
}
