#!/usr/bin/env node
/**
 * Prepare and verify the two locked desktop runtime tarballs for release.
 *
 * `--output <dir>` packs DSH and pnpm once, verifies each archive against the
 * bytes and SHA-256 in runtime-lock.json, and publishes only a verified pair.
 * `--verify <dir>` repeats the same verification in a consuming job and can
 * write the resolved tarball paths to GITHUB_ENV. Both modes fail closed: an
 * extra, missing, truncated, or modified file never reaches a installer.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { execNpm } from './lib/bundle-rules.mjs';

const SCRIPT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_RUNTIME_LOCK = join(SCRIPT_ROOT, 'services', 'forge-desktop', 'runtime-lock.json');
export const RUNTIME_LOCK_SCHEMA = 'heluo-desktop-runtime-lock/1';

const SHA256 = /^[a-f0-9]{64}$/u;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u;
const isRecord = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export class DesktopRuntimeArtifactError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DesktopRuntimeArtifactError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new DesktopRuntimeArtifactError(code, message);
};

/** The lock problems that make packing or verification unsafe. */
export function runtimeLockProblems(lock) {
  if (!isRecord(lock)) return ['runtime-lock.json is not an object'];
  const problems = [];
  if (lock.schema !== RUNTIME_LOCK_SCHEMA) problems.push(`schema must be ${RUNTIME_LOCK_SCHEMA}`);
  for (const [label, entry] of [['dsh', lock.dsh], ['pnpm', lock.pnpm]]) {
    if (!isRecord(entry)) {
      problems.push(`${label} entry is missing`);
      continue;
    }
    if (typeof entry.version !== 'string' || !VERSION.test(entry.version)) problems.push(`${label}.version is not a locked version`);
    if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) problems.push(`${label}.sha256 is not a lowercase SHA-256`);
    if (!Number.isSafeInteger(entry.bytes) || entry.bytes <= 0) problems.push(`${label}.bytes is not a positive integer`);
  }
  return problems;
}

/** The exact basenames npm produces for the locked DSH and pnpm versions. */
export function runtimeArtifactNames(lock) {
  return {
    dsh: `deepseek-ai-dsh-${lock.dsh.version}.tgz`,
    pnpm: `pnpm-${lock.pnpm.version}.tgz`,
  };
}

function readLock(lockPath) {
  let lock;
  try {
    lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  } catch (error) {
    fail('RUNTIME_LOCK_INVALID', `runtime lock is not readable JSON: ${error.message}`);
  }
  const problems = runtimeLockProblems(lock);
  if (problems.length > 0) fail('RUNTIME_LOCK_INVALID', `runtime lock is invalid: ${problems.join('; ')}`);
  return lock;
}

/** Verify one tarball's regular-file shape, byte count and SHA-256. */
export function verifyRuntimeArtifact(path, entry, label) {
  const absolute = resolve(path);
  let character;
  try {
    character = lstatSync(absolute);
  } catch {
    fail('RUNTIME_ARTIFACT_MISSING', `${label} tarball is missing: ${absolute}`);
  }
  if (!character.isFile() || character.isSymbolicLink()) {
    fail('RUNTIME_ARTIFACT_MISSING', `${label} tarball is not a regular file: ${absolute}`);
  }
  const bytes = readFileSync(absolute);
  if (bytes.length !== entry.bytes) {
    fail('RUNTIME_ARTIFACT_BYTES_MISMATCH', `${label} tarball is ${bytes.length} bytes, the lock expects ${entry.bytes}`);
  }
  const sha256 = digest(bytes);
  if (sha256 !== entry.sha256) {
    fail('RUNTIME_ARTIFACT_DIGEST_MISMATCH', `${label} tarball SHA-256 is ${sha256}, the lock expects ${entry.sha256}`);
  }
  return { label, name: basename(absolute), path: absolute, bytes: bytes.length, sha256 };
}

/** Verify the exact two-file runtime artifact directory and return its paths. */
export function verifyRuntimeDirectory(directory, lock) {
  const problems = runtimeLockProblems(lock);
  if (problems.length > 0) fail('RUNTIME_LOCK_INVALID', `runtime lock is invalid: ${problems.join('; ')}`);
  const root = resolve(directory);
  let character;
  try {
    character = lstatSync(root);
  } catch {
    fail('RUNTIME_ARTIFACT_DIR_MISSING', `runtime artifact directory is missing: ${root}`);
  }
  if (!character.isDirectory() || character.isSymbolicLink()) {
    fail('RUNTIME_ARTIFACT_DIR_MISSING', `runtime artifact path is not a directory: ${root}`);
  }
  const expected = runtimeArtifactNames(lock);
  const expectedNames = Object.values(expected).sort();
  const actualEntries = readdirSync(root, { withFileTypes: true });
  const actualNames = actualEntries.map((entry) => entry.name).sort();
  const missing = expectedNames.filter((name) => !actualNames.includes(name));
  const extra = actualNames.filter((name) => !expectedNames.includes(name));
  if (missing.length > 0 || extra.length > 0 || actualEntries.some((entry) => !entry.isFile() || entry.isSymbolicLink())) {
    const detail = [
      missing.length > 0 ? `missing ${missing.join(', ')}` : '',
      extra.length > 0 ? `unexpected ${extra.join(', ')}` : '',
      actualEntries.some((entry) => !entry.isFile() || entry.isSymbolicLink()) ? 'contains a non-regular entry' : '',
    ].filter(Boolean).join('; ');
    fail('RUNTIME_ARTIFACT_LAYOUT_INVALID', `runtime artifact directory ${root} is invalid: ${detail}`);
  }
  const dsh = verifyRuntimeArtifact(join(root, expected.dsh), lock.dsh, 'dsh');
  const pnpm = verifyRuntimeArtifact(join(root, expected.pnpm), lock.pnpm, 'pnpm');
  return { directory: root, artifacts: { dsh, pnpm }, bytes: dsh.bytes + pnpm.bytes };
}

function defaultPack(spec, destination) {
  execNpm(['pack', spec, '--pack-destination', destination], { stdio: ['ignore', 'ignore', 'inherit'] });
}

/** Pack both locked tarballs once and publish them only after byte/digest verification. */
export function prepareDesktopRuntime({
  output,
  lockPath = DEFAULT_RUNTIME_LOCK,
  pack = defaultPack,
  clock = () => performance.now(),
}) {
  if (typeof output !== 'string' || output.trim() === '') fail('BAD_ARGUMENT', '--output requires a directory');
  const started = clock();
  const lock = readLock(lockPath);
  const destination = resolve(output);
  if (existsSync(destination)) fail('RUNTIME_OUTPUT_EXISTS', `runtime artifact output already exists: ${destination}`);
  const parent = dirname(destination);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, '.desktop-runtime-'));
  try {
    pack(`@deepseek-ai/dsh@${lock.dsh.version}`, staging);
    pack(`pnpm@${lock.pnpm.version}`, staging);
    const verified = verifyRuntimeDirectory(staging, lock);
    renameSync(staging, destination);
    return {
      mode: 'prepare',
      directory: destination,
      artifacts: {
        dsh: { ...verified.artifacts.dsh, path: join(destination, verified.artifacts.dsh.name) },
        pnpm: { ...verified.artifacts.pnpm, path: join(destination, verified.artifacts.pnpm.name) },
      },
      bytes: verified.bytes,
      elapsedMs: Math.round(clock() - started),
    };
  } finally {
    if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
  }
}

function appendSummary(path, result) {
  if (typeof path !== 'string' || path === '') return;
  const action = result.mode === 'prepare' ? 'packed-and-verified' : 're-verified';
  const lines = [
    '### Desktop runtime artifacts',
    '',
    `- transport: workflow-artifact`,
    `- cache-hit: not-applicable`,
    `- verification: ${action}`,
    `- dsh: ${result.artifacts.dsh.bytes} bytes, sha256 ${result.artifacts.dsh.sha256}`,
    `- pnpm: ${result.artifacts.pnpm.bytes} bytes, sha256 ${result.artifacts.pnpm.sha256}`,
    `- elapsed-ms: ${result.elapsedMs ?? 0}`,
    '',
  ];
  appendFileSync(path, lines.join('\n'));
}

function writeGithubEnv(path, artifacts) {
  if (typeof path !== 'string' || path === '') return;
  for (const [name, artifact] of [['DSH_TGZ', artifacts.dsh], ['PNPM_TGZ', artifacts.pnpm]]) {
    if (/[\r\n]/u.test(artifact.path)) fail('BAD_ARGUMENT', `${name} path contains a line break`);
    appendFileSync(path, `${name}=${artifact.path}\n`);
  }
}

export function parseArguments(argv) {
  const options = { mode: undefined, directory: undefined, lockPath: DEFAULT_RUNTIME_LOCK, githubEnv: undefined, githubSummary: undefined, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--json') {
      options.json = true;
      continue;
    }
    const key = new Map([
      ['--output', 'output'],
      ['--verify', 'verify'],
      ['--lock', 'lockPath'],
      ['--github-env', 'githubEnv'],
      ['--github-summary', 'githubSummary'],
    ]).get(argument);
    if (key === undefined) fail('BAD_ARGUMENT', `unknown argument: ${argument}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${argument} requires a value`);
    index += 1;
    if (key === 'output' || key === 'verify') {
      if (options.mode !== undefined) fail('BAD_ARGUMENT', 'use exactly one of --output or --verify');
      options.mode = key;
      options.directory = value;
    } else {
      options[key] = value;
    }
  }
  if (options.mode === undefined) fail('BAD_ARGUMENT', 'use exactly one of --output or --verify');
  if (options.githubEnv !== undefined && options.mode !== 'verify') fail('BAD_ARGUMENT', '--github-env is only valid with --verify');
  return options;
}

export function runCli(argv, { lockPath, clock } = {}) {
  const options = parseArguments(argv);
  const result = options.mode === 'output'
    ? prepareDesktopRuntime({ output: options.directory, lockPath: lockPath ?? options.lockPath, ...(clock ? { clock } : {}) })
    : (() => {
      const started = clock ? clock() : performance.now();
      const verified = verifyRuntimeDirectory(options.directory, readLock(lockPath ?? options.lockPath));
      return { mode: 'verify', ...verified, elapsedMs: Math.round((clock ? clock() : performance.now()) - started) };
    })();
  appendSummary(options.githubSummary, result);
  writeGithubEnv(options.githubEnv, result.artifacts);
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = runCli(process.argv.slice(2));
    if (process.argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } else {
      process.stdout.write(`desktop runtime artifacts ${result.mode === 'prepare' ? 'packed and verified' : 're-verified'}: ${result.directory} (${result.bytes} bytes, ${result.elapsedMs} ms)\n`);
    }
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
