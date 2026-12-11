import { execFile } from 'node:child_process';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { readBundleEntries } from './lib/bundle-archive.mjs';
import { locateCoremailTrust } from './lib/coremail-trust.mjs';

const execute = promisify(execFile);
const MEMBER = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const HASH = /^[a-f0-9]{64}$/u;
const VERSION = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/u;
const TARGET = { 'darwin-arm64': 'macos-arm64', 'win32-x64': 'windows-x64', 'win32-arm64': 'windows-arm64-employee-web',
  'linux-arm64': 'linux-arm64', 'linux-x64': 'linux-x64' }[`${process.platform}-${process.arch}`];
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** A failure the launcher reports by code: fixed strings only, never a path. */
function preparationFailure(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Resolves one archive member inside `root`, refusing absolute paths and any
 * `..` segment: a tampered archive must not write outside the staging area.
 */
function memberPath(root, value) {
  if (typeof value !== 'string' || value === '' || value.startsWith('/') || /^[A-Za-z]:/u.test(value)
      || /[\\:\x00-\x1f]/u.test(value)) {
    throw preparationFailure('ARCHIVE_PATH_INVALID', 'invalid Coremail archive path');
  }
  const parts = value.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw preparationFailure('ARCHIVE_PATH_INVALID', 'invalid Coremail archive path');
  }
  const destination = join(root, ...parts);
  const back = relative(root, destination);
  if (back === '' || back.startsWith('..') || back !== parts.join(sep)) {
    throw preparationFailure('ARCHIVE_PATH_INVALID', 'invalid Coremail archive path');
  }
  return destination;
}

// Coremail signs sorted compact JSON with this exact domain separator.
function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

async function verifiedClosure(materials, trust, closureSha256) {
  const envelope = JSON.parse(await readFile(join(materials, 'forge-closure.json'), 'utf8'));
  if (hash(canonicalJson(envelope)) !== closureSha256) throw preparationFailure('CLOSURE_MISMATCH', 'Coremail closure does not match the approved batch');
  const { schema, algorithm, key_id, payload, signature } = envelope;
  const keyFile = join(trust, 'release.pem');
  if (!(await lstat(keyFile)).isFile()) throw preparationFailure('TRUST_INVALID', 'invalid Coremail trust anchor');
  const key = createPublicKey(await readFile(keyFile));
  if (!TARGET || schema !== 'coremail-forge-closure-v1' || algorithm !== 'ed25519' || key.asymmetricKeyType !== 'ed25519'
      || key_id !== hash(key.export({ type: 'spki', format: 'der' })) || payload?.schema !== 'coremail-forge-closure-payload-v1'
      || payload.spec?.target !== TARGET || payload.spec.evidence !== 'native'
      || !verify(null, Buffer.from(`Coremail Forge closure v1\0${canonicalJson(payload)}`), key, Buffer.from(signature, 'base64'))) {
    throw preparationFailure('CLOSURE_INVALID', 'untrusted Coremail closure');
  }
  return payload;
}

async function materialBytes(materials, file, { bytes, sha256 }, maximum) {
  if (!MEMBER.test(file ?? '') || !HASH.test(sha256 ?? '') || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maximum) {
    throw preparationFailure('MATERIALS_INVALID', 'invalid Coremail material');
  }
  const path = join(materials, file);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size !== bytes) throw preparationFailure('MATERIALS_INVALID', 'invalid Coremail material');
  const actual = await readFile(path);
  if (actual.length !== bytes || hash(actual) !== sha256) throw preparationFailure('MATERIALS_CHANGED', 'changed Coremail material');
  return actual;
}

function entries(archive, prefix = '') {
  return readBundleEntries(archive, { prefix, withContent: true });
}

async function expand(files, root, signal) {
  for (const { path, content, mode } of files) {
    signal.throwIfAborted();
    const destination = memberPath(root, path);
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
    await writeFile(destination, content, { flag: 'wx', mode: Number.parseInt(mode, 8) & 0o700 });
  }
}

async function launchPreparation(materials, area, home, trust, closureSha256, signal) {
  const { checked: { runtime }, spec } = await verifiedClosure(materials, trust, closureSha256);
  const platform = runtime.assets.platform;
  const wrapper = entries(await materialBytes(materials, platform.name, platform, 64 * 1024 * 1024), 'package/');
  const payload = wrapper.find(({ path }) => path === 'release-payload.tgz');
  const offline = entries(payload.content).find(({ path }) => path === runtime.offline.path);
  if (offline?.size !== runtime.offline.bytes || offline.sha256 !== runtime.offline.sha256) throw preparationFailure('RUNTIME_CHANGED', 'changed Coremail runtime');
  const runtimeFiles = entries(offline.content);
  const manifest = runtimeFiles.find(({ path }) => path === 'offline-manifest.json');
  if (manifest?.sha256 !== runtime.offline.manifest_sha256) throw preparationFailure('RUNTIME_CHANGED', 'changed Coremail offline manifest');
  const application = dirname(dirname(memberPath(area, JSON.parse(manifest.content).entry)));
  // Two levels up from a one-segment entry leave the staging area; the
  // companion archive would then be written where the cleanup cannot reach.
  const withinArea = relative(area, application);
  if (withinArea === '..' || withinArea.startsWith('..' + sep) || isAbsolute(withinArea)) {
    throw preparationFailure('RUNTIME_INVALID', 'invalid Coremail offline entry');
  }
  const { managed } = runtime;
  if (managed?.path !== 'scripts/coremail-managed.js') throw preparationFailure('RUNTIME_INVALID', 'unsupported Coremail bootstrap');
  await expand(runtimeFiles, area, signal);
  if (managed.source === 'companion') {
    const artifact = spec.components.managed.artifact;
    const companion = await materialBytes(materials, artifact.file, artifact, 8 * 1024 * 1024);
    await expand(entries(companion).filter(({ path }) => path !== 'managed-manifest.json'), application, signal);
  }
  const program = join(application, managed.path);
  if (hash(await readFile(program)) !== managed.sha256) throw preparationFailure('RUNTIME_CHANGED', 'changed Coremail bootstrap');
  const protocol = managed.shared?.protocol ?? managed.protocol;
  if (!['coremail-managed-v1', 'coremail-managed-v2'].includes(protocol)) throw preparationFailure('RUNTIME_INVALID', 'unsupported Coremail protocol');

  const nodeArtifact = spec.components.node.artifact;
  const bytes = await materialBytes(materials, nodeArtifact.file, nodeArtifact, 128 * 1024 * 1024);
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const store = join(home, 'forge-coremail-node');
  await mkdir(store, { recursive: true, mode: 0o700 });
  if (!(await lstat(store)).isDirectory()) throw preparationFailure('NODE_INVALID', 'invalid Coremail Node store');
  const node = join(store, nodeArtifact.sha256 + suffix);
  const published = async () => {
    const info = await lstat(node).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info) return false;
    if (!info.isFile() || info.size !== bytes.length || hash(await readFile(node)) !== nodeArtifact.sha256) {
      throw preparationFailure('NODE_INVALID', 'invalid Coremail Node in the store');
    }
    return true;
  };
  // Move the executable into its durable location before running it. Windows can lock a running image.
  if (!await published()) {
    const stagedNode = join(area, 'node' + suffix);
    await writeFile(stagedNode, bytes, { flag: 'wx', mode: 0o700 });
    await chmod(stagedNode, 0o700);
    await rename(stagedNode, node).catch(async (error) => {
      if (!await published()) throw error;
    });
  }
  const env = { DSH_HOME: home, COREMAIL_MANAGED_TRUST_DIR: trust };
  for (const key of ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'SystemRoot', 'PATH', 'TMPDIR', 'TMP', 'TEMP']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  signal.throwIfAborted();
  const request = execute(node, [program, 'prepare', '--stdin-json', '--agent-json'], {
    env, signal, windowsHide: true, timeout: 125_000, maxBuffer: 64 * 1024,
  });
  request.child.stdin.on('error', () => {}); // The exec result owns child failure reporting.
  request.child.stdin.end(JSON.stringify({ protocol, materials_dir: materials }));
  const { stdout } = await request.catch((error) => {
    signal.throwIfAborted();
    throw preparationFailure(error?.killed ? 'PREPARE_TIMEOUT' : 'PREPARE_FAILED', 'Coremail preparation failed');
  });
  const reply = JSON.parse(stdout);
  const { data } = reply;
  const { version, install_id: installId } = data?.installation ?? {};
  if (reply.schema_version !== 1 || reply.status !== 'ready' || data?.protocol !== protocol || data.action !== 'prepare'
      || data.state !== 'prepared' || typeof version !== 'string' || !VERSION.test(version)
      || typeof installId !== 'string' || !HASH.test(installId)
      || (protocol === 'coremail-managed-v2' && (data.candidate_install?.version !== version
        || data.candidate_install?.install_id !== installId))) throw preparationFailure('PREPARE_REJECTED', 'Coremail preparation failed');
  signal.throwIfAborted();

  return { protocol, version, installId };
}

async function writeReceipt(home, profile, receipt, signal) {
  const profiles = join(home, 'profiles');
  const directory = join(profiles, profile);
  if (!(await lstat(profiles)).isDirectory() || !(await lstat(directory)).isDirectory()
      || relative(directory, await realpath(directory)) !== '') throw preparationFailure('PROFILE_INVALID', 'invalid Coremail Host profile');
  signal.throwIfAborted();
  const staging = await mkdtemp(join(directory, '.forge-coremail-'));
  try {
    const temporary = join(staging, 'receipt.json');
    await writeFile(temporary, `${JSON.stringify(receipt)}\n`, { flag: 'wx', mode: 0o600 });
    signal.throwIfAborted();
    await rename(temporary, join(directory, 'forge-coremail.json'));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function main(directory, dshHome, profile, { enterpriseProfileSha256, recipientPolicySha256, closureSha256 }, signal) {
  if (profile !== 'web' && profile !== 'heluo-desktop') throw preparationFailure('PROFILE_UNSUPPORTED', 'unsupported Coremail Host profile');
  const home = await realpath(dshHome);
  const trust = await locateCoremailTrust(home, process.env.COREMAIL_MANAGED_TRUST_DIR);
  if (trust === null) throw preparationFailure('TRUST_MISSING', 'Coremail trust is not configured');
  const source = join(directory, 'components', 'coremail');
  const area = await mkdtemp(join(home, '.forge-coremail-'));
  try {
    const materials = join(area, 'materials');
    await mkdir(materials, { mode: 0o700 });
    const { files } = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'));
    for (const { file } of files) {
      signal.throwIfAborted();
      if (!MEMBER.test(file ?? '') || !(await lstat(join(source, file))).isFile()) throw preparationFailure('MATERIALS_INVALID', 'invalid Coremail material');
      await copyFile(join(source, file), join(materials, file), constants.COPYFILE_EXCL);
      await chmod(join(materials, file), 0o600);
    }
    for (const [file, approved] of [
      ['enterprise-profile.json', enterpriseProfileSha256], ['recipient-policy.json', recipientPolicySha256],
    ]) {
      if (!HASH.test(approved ?? '') || hash(await readFile(join(materials, file))) !== approved) {
        throw preparationFailure('CONFIG_MISMATCH', 'Coremail configuration does not match the approved batch');
      }
    }
    const receipt = await launchPreparation(materials, area, home, trust, closureSha256, signal);
    await writeReceipt(home, profile, receipt, signal);
    process.stdout.write('staged\n');
  } finally {
    await rm(area, { recursive: true, force: true });
  }
}

const controller = new AbortController();
process.once('SIGTERM', () => controller.abort());
process.once('SIGINT', () => controller.abort());
const [directory, dshHome, profile, enterpriseProfileSha256, recipientPolicySha256, closureSha256] = process.argv.slice(2);
const approval = { enterpriseProfileSha256, recipientPolicySha256, closureSha256 };
main(directory, dshHome, profile, approval, controller.signal).catch((error) => {
  const code = error?.name === 'AbortError' ? 'ABORTED'
    : (typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]{2,63}$/u.test(error.code) ? error.code : 'FAILED');
  process.stderr.write(`COREMAIL_PREPARATION_FAILED ${code}\n`);
  process.exitCode = 1;
});
