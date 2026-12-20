/** Prepare the locked SDK for the desktop target, including cross-built Linux arm64. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { EOL } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { rootCertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';
import runtimeLock from '../services/forge-desktop/runtime-lock.json' with { type: 'json' };
import { readBundleEntries } from './lib/bundle-archive.mjs';
import { execNpm } from './lib/bundle-rules.mjs';
import {
  PULSAR_SDK_BINDING_PARTS,
  PULSAR_SDK_CERT_PARTS,
  PULSAR_SDK_CLIENT_PARTS,
  PULSAR_SDK_ENTRY,
  PULSAR_SDK_NOTICES,
  PulsarSdkError,
  verifyPulsarAddon,
  verifyPulsarSdk,
} from './lib/pulsar-sdk.mjs';

const source = new URL('../services/forge-desktop/pulsar-sdk/', import.meta.url);
const MODULE_PREFIX = PULSAR_SDK_CLIENT_PARTS.join('/');

const BINDING_ANCHOR = `const path = require('path');
const binary = require('@mapbox/node-pre-gyp');

const bindingPath = binary.find(path.resolve(path.join(__dirname, '../package.json')));
// eslint-disable-next-line import/no-dynamic-require
const binding = require(bindingPath);`;
const BINDING_REPLACEMENT = `const path = require('path');

const bindingPath = path.resolve(__dirname, 'lib', 'binding', 'pulsar.node');
// eslint-disable-next-line import/no-dynamic-require
const binding = require(bindingPath);`;
const CERT_ANCHOR = 'const certsFilePath = `${__dirname}/cert.pem`;';
const CERT_REPLACEMENT = 'const certsFilePath = `${__dirname}/src/cert.pem`;';

/** Check the outer archive before parsing, then the original member bytes before writing. */
export function installPulsarAddon(directory, target, archive, lock = runtimeLock.pulsar) {
  const pin = lock.targets[target];
  if (!pin || createHash('sha512').update(archive).digest('hex') !== pin.archiveSha512) {
    throw new Error(`Pulsar SDK archive digest does not match the lock for ${target}`);
  }
  const entries = readBundleEntries(archive, { prefix: 'binding/', withContent: true });
  if (entries.length !== 1 || entries[0].path !== 'pulsar.node') throw new Error('Expected only binding/pulsar.node');
  const module = join(directory, ...PULSAR_SDK_CLIENT_PARTS);
  const manifest = JSON.parse(readFileSync(join(module, 'package.json'), 'utf8'));
  verifyPulsarAddon(manifest, entries[0].content, target, lock);
  const binding = join(module, ...PULSAR_SDK_BINDING_PARTS.slice(0, -1));
  mkdirSync(binding, { recursive: true });
  writeFileSync(join(binding, 'pulsar.node'), entries[0].content, { flag: 'wx' });
  // GenCertFile.js loads the native client before writing the Node root certificates.
  // Write the same PEM directly so the x64 runner never loads an arm64 binary.
  mkdirSync(join(module, ...PULSAR_SDK_CERT_PARTS.slice(0, -1)), { recursive: true });
  writeFileSync(join(module, ...PULSAR_SDK_CERT_PARTS), rootCertificates.join(EOL) + EOL);
}

function replaceAnchored(sourceText, anchor, replacement, label) {
  const occurrences = sourceText.split(anchor).length - 1;
  if (occurrences !== 1) {
    throw new PulsarSdkError(
      'PULSAR_SDK_INVALID',
      `Unexpected pulsar-client ${label}: expected the locked upstream source anchor exactly once, found ${occurrences}`,
    );
  }
  return sourceText.replace(anchor, replacement);
}

/**
 * Rewrite the two upstream paths the bundle changes: the native addon lookup
 * (no node-pre-gyp) and the CA bundle beside the bundled entry. Both source
 * anchors are verified before either file is written, so a changed upstream
 * package fails closed without a partial patch.
 */
export function patchPulsarSources(directory) {
  const module = join(resolve(directory), ...PULSAR_SDK_CLIENT_PARTS);
  const bindingPath = join(module, 'src', 'pulsar-binding.js');
  const clientPath = join(module, 'src', 'Client.js');
  const binding = replaceAnchored(readFileSync(bindingPath, 'utf8'), BINDING_ANCHOR, BINDING_REPLACEMENT, 'src/pulsar-binding.js');
  const client = replaceAnchored(readFileSync(clientPath, 'utf8'), CERT_ANCHOR, CERT_REPLACEMENT, 'src/Client.js');
  writeFileSync(bindingPath, binding);
  writeFileSync(clientPath, client);
}

function nearestPackage(inputPath) {
  let directory = dirname(inputPath);
  while (true) {
    const manifestPath = join(directory, 'package.json');
    if (existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        if (typeof manifest?.name === 'string' && typeof manifest?.version === 'string') return { directory, manifest };
      } catch {
        // Keep looking upward for a readable package boundary.
      }
    }
    const parent = dirname(directory);
    if (parent === directory) throw new PulsarSdkError('PULSAR_SDK_INVALID', `Bundled dependency manifest is missing for ${inputPath}`);
    directory = parent;
  }
}

function licenseDocuments(directory) {
  const documents = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && /^(?:licen[cs]e|copying|notice)(?:[.-].*)?$/iu.test(entry.name)) documents.push(path);
    }
  };
  walk(directory);
  return documents.sort();
}

/** Build the notice text from the packages esbuild actually put bytes of into the bundle. */
export function bundledPulsarNotices(metafile, root) {
  const packages = new Map();
  for (const output of Object.values(metafile?.outputs ?? {})) {
    for (const [input, contribution] of Object.entries(output.inputs ?? {})) {
      if (!contribution.bytesInOutput) continue;
      const normalized = input.replaceAll('\\', '/');
      if (!normalized.startsWith('node_modules/') || normalized.startsWith(`${MODULE_PREFIX}/`)) continue;
      const { directory, manifest } = nearestPackage(resolve(root, input));
      const id = `${manifest.name}@${manifest.version}`;
      if (packages.has(id)) continue;
      const documents = licenseDocuments(directory);
      if (!documents.some((path) => /^(?:licen[cs]e|copying)/iu.test(relative(directory, path).split(/[\\/]/u).at(-1) ?? ''))) {
        throw new PulsarSdkError('PULSAR_SDK_INVALID', `Bundled dependency has no license file: ${id}`);
      }
      const texts = documents.map((path) => {
        const name = relative(directory, path).replaceAll('\\', '/');
        const raw = readFileSync(path, 'utf8').replaceAll('\r\n', '\n').trimEnd();
        const redacted = raw.replaceAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu, '[email redacted]');
        return `${name}\n${redacted}\n`;
      });
      packages.set(
        id,
        `${id}\nLicense: ${typeof manifest.license === 'string' ? manifest.license : 'See original text below'}\n\n${texts.join('\n')}`,
      );
    }
  }
  return 'Third-party notices for code bundled in the Apache Pulsar Node.js client SDK\n\n' +
    [...packages].sort(([left], [right]) => left.localeCompare(right, 'en')).map(([, text]) => text).join('\n------------------------------------------------------------\n\n');
}

async function defaultBuild(options) {
  let esbuild;
  try {
    esbuild = await import('esbuild');
  } catch (error) {
    if (error?.code === 'ERR_MODULE_NOT_FOUND') {
      throw new PulsarSdkError('PULSAR_SDK_INVALID', 'Bundling the Pulsar SDK requires the repository esbuild dependency (run pnpm install)');
    }
    throw error;
  }
  return esbuild.build(options);
}

/**
 * Replace the installed npm dependency tree with one bundled JS entry plus the
 * locked native addon, CA bundle and licence files. The package keeps
 * `node_modules/pulsar-client` and its original package.json so the plugin's
 * version check and module loading are unchanged.
 */
export async function slimPulsarSdk(directory, { build = defaultBuild } = {}) {
  const root = resolve(directory);
  const module = join(root, ...PULSAR_SDK_CLIENT_PARTS);
  const manifestPath = join(module, 'package.json');
  const manifestBytes = readFileSync(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest?.name !== 'pulsar-client' || typeof manifest.version !== 'string') {
    throw new PulsarSdkError('PULSAR_SDK_INVALID', 'Expected the installed pulsar-client package before bundling');
  }
  const license = readFileSync(join(module, 'LICENSE'));
  const notice = readFileSync(join(module, 'NOTICE'));
  patchPulsarSources(root);

  const result = await build({
    absWorkingDir: root,
    entryPoints: [join(module, PULSAR_SDK_ENTRY)],
    outfile: join(module, PULSAR_SDK_ENTRY),
    write: false,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    minify: true,
    legalComments: 'none',
    metafile: true,
    logLevel: 'silent',
  });
  const output = result.outputFiles?.[0]?.contents;
  if (!output || output.length === 0) throw new PulsarSdkError('PULSAR_SDK_INVALID', 'The Pulsar SDK bundle produced no output');
  const bundled = Buffer.from(output).toString('utf8');
  if (bundled.includes('@mapbox/node-pre-gyp')) {
    throw new PulsarSdkError('PULSAR_SDK_INVALID', 'The Pulsar SDK bundle still references @mapbox/node-pre-gyp');
  }
  const notices = bundledPulsarNotices(result.metafile, root);

  const staging = join(root, `.pulsar-sdk-slim-${process.pid}-${Date.now().toString(36)}`);
  try {
    const targetModule = join(staging, ...PULSAR_SDK_CLIENT_PARTS);
    mkdirSync(join(targetModule, ...PULSAR_SDK_BINDING_PARTS.slice(0, -1)), { recursive: true });
    mkdirSync(join(targetModule, ...PULSAR_SDK_CERT_PARTS.slice(0, -1)), { recursive: true });
    writeFileSync(join(targetModule, 'package.json'), manifestBytes);
    writeFileSync(join(targetModule, PULSAR_SDK_ENTRY), bundled);
    copyFileSync(join(module, ...PULSAR_SDK_BINDING_PARTS), join(targetModule, ...PULSAR_SDK_BINDING_PARTS));
    copyFileSync(join(module, ...PULSAR_SDK_CERT_PARTS), join(targetModule, ...PULSAR_SDK_CERT_PARTS));
    writeFileSync(join(targetModule, 'LICENSE'), license);
    writeFileSync(join(targetModule, 'NOTICE'), notice);
    writeFileSync(join(targetModule, PULSAR_SDK_NOTICES), notices);
    rmSync(join(root, 'node_modules'), { recursive: true, force: true });
    renameSync(join(staging, 'node_modules'), join(root, 'node_modules'));
    // The root package.json and package-lock.json only drove `npm ci`; the staged SDK is the client package alone.
    rmSync(join(root, 'package.json'), { force: true });
    rmSync(join(root, 'package-lock.json'), { force: true });
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function prepare(target, destination) {
  const pin = runtimeLock.pulsar.targets[target];
  if (!pin?.archiveUrl || !destination) throw new Error('Expected a supported desktop target and SDK directory');
  const directory = resolve(destination);
  mkdirSync(directory);
  for (const name of ['package.json', 'package-lock.json']) copyFileSync(new URL(name, source), join(directory, name));
  execNpm(['ci', '--registry=https://registry.npmjs.org', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: directory, stdio: 'inherit' });
  const archive = execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https',
    '--retry', '2', '--max-time', '180', pin.archiveUrl], { maxBuffer: 32 * 1024 * 1024 });
  installPulsarAddon(directory, target, archive);
  await slimPulsarSdk(directory);
  verifyPulsarSdk(directory, target, runtimeLock.pulsar);
}

/** Parse the two accepted CLI forms without accepting a target other than the locked one. */
export function parsePulsarArguments(argv) {
  if (argv[0] === '--verify') {
    if (argv.length !== 3 || !argv[1] || !argv[2] || argv[1].startsWith('--') || argv[2].startsWith('--')) {
      throw new Error('Usage: prepare-pulsar-sdk.mjs --verify <target> <sdk-directory>');
    }
    return { mode: 'verify', target: argv[1], directory: argv[2] };
  }
  if (argv.length !== 2 || argv.some((value) => !value || value.startsWith('--'))) {
    throw new Error('Usage: prepare-pulsar-sdk.mjs <target> <sdk-directory>');
  }
  return { mode: 'prepare', target: argv[0], directory: argv[1] };
}

/** Re-run the complete Pulsar SDK closure, target, digest and budget verification. */
export function verifyPreparedPulsarSdk(target, directory, lock = runtimeLock.pulsar) {
  const checked = verifyPulsarSdk(directory, target, lock);
  return { schema: 'heluo-pulsar-sdk-verification/1', target, directory: resolve(directory), ...checked };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  Promise.resolve().then(async () => {
    const command = parsePulsarArguments(process.argv.slice(2));
    if (command.mode === 'verify') {
      process.stdout.write(`${JSON.stringify(verifyPreparedPulsarSdk(command.target, command.directory))}\n`);
    } else {
      await prepare(command.target, command.directory);
    }
  }).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
