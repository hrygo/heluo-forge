import { createHash, createPublicKey, verify } from 'node:crypto';
import { lstat, readFile, readdir, realpath, open } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const HASH = /^[a-f0-9]{64}$/u;
const VERSION = /^\d+\.\d+\.\d+$/u;
const TARGET = { 'darwin-arm64': 'macos-arm64', 'win32-x64': 'windows-x64',
  'linux-arm64': 'linux-arm64', 'linux-x64': 'linux-x64' }[`${process.platform}-${process.arch}`];
const digest = (data) => createHash('sha256').update(data).digest('hex');
const invalid = () => { throw new Error('COREMAIL_INSTALL_UNVERIFIED'); };

export function deriveMailDomain(webmailUrl) {
  if (typeof webmailUrl !== 'string' || !webmailUrl.trim()) return undefined;
  try {
    const host = new URL(webmailUrl.trim()).hostname.toLowerCase();
    if (!host) return undefined;
    const stripped = host.replace(/^(?:mail|webmail|imap|smtp)\./u, '');
    return stripped && stripped.includes('.') ? stripped : host;
  } catch {
    return undefined;
  }
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function member(value) {
  return typeof value === 'string' && !/[\\:\x00-\x1f]/u.test(value)
    && value.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

async function plainFile(path) {
  const info = await lstat(path);
  const canonical = await realpath(path);
  const same = process.platform === 'win32' ? canonical.toLowerCase() === path.toLowerCase() : canonical === path;
  if (!info.isFile() || !same) invalid();
  return info;
}

async function document(path, limit = 2 * 1024 * 1024) {
  if ((await plainFile(path)).size > limit) invalid();
  return readFile(path);
}

async function verifyFile(path, expected, signal) {
  signal.throwIfAborted();
  const info = await plainFile(path);
  if (!HASH.test(expected.sha256 ?? '') || expected.bytes !== info.size) invalid();
  const handle = await open(path, 'r');
  try {
    const current = await handle.stat();
    if (current.ino !== info.ino || current.dev !== info.dev || current.size !== info.size) invalid();
    signal.throwIfAborted();
    const hash = createHash('sha256');
    for await (const chunk of handle.createReadStream({ autoClose: false, signal })) hash.update(chunk);
    if (hash.digest('hex') !== expected.sha256) invalid();
  } finally {
    await handle.close();
  }
}

export async function verifyCoremailTree(installation, root, signal) {
  const { files } = installation;
  const standard = installation.protocol === 'coremail-managed-v2' && relative(installation.root, root) !== '';
  const offlineDefaults = ['product-profile', 'recipient-policy'].map((name) => `${installation.app}/policies/${name}.json`);
  const missingDefaults = new Set();
  for (const [path, expected] of files) {
    try {
      await verifyFile(join(root, path), expected, signal);
    } catch (error) {
      if (!standard || error?.code !== 'ENOENT' || !offlineDefaults.includes(path)) throw error;
      missingDefaults.add(path);
    }
  }
  // The standard install verifies the active policy separately and can omit the offline pair.
  if (missingDefaults.size && missingDefaults.size !== offlineDefaults.length) invalid();
  const bins = 'node_modules/.bin';
  const allowBins = standard && !files.has(bins) && ![...files.keys()].some((path) => path.startsWith(`${bins}/`));
  const npmBinVerifier = `${installation.app}/scripts/lib/coremail-forge-npm-bins.js`;
  const allowWindowsLaunchers = process.platform === 'win32' && files.has(npmBinVerifier);
  let windowsLaunchers = false;
  const paths = await readdir(join(root, 'node_modules'), { recursive: true, withFileTypes: true });
  for (const item of paths) {
    signal.throwIfAborted();
    const fullPath = join(item.parentPath, item.name);
    const path = relative(root, fullPath).split(sep).join('/');
    if (missingDefaults.has(path)) invalid();
    const optionalMetadata = standard && path === 'node_modules/.package-lock.json' && !files.has(path);
    if (optionalMetadata || (allowBins && path === bins)) {
      const info = await lstat(fullPath);
      if (optionalMetadata ? !info.isFile() : !info.isDirectory()) invalid();
      if (process.platform !== 'win32' && (info.uid !== process.getuid() || (info.mode & 0o022) !== 0)) invalid();
    } else if (allowBins && path.startsWith(`${bins}/`)) {
      if (path.slice(bins.length + 1).includes('/')) invalid();
      if (allowWindowsLaunchers && item.isFile()) {
        windowsLaunchers = true;
        continue;
      }
      if (!item.isSymbolicLink()) invalid();
      const target = relative(root, await realpath(fullPath)).split(sep).join('/');
      if (!files.has(target)) invalid();
    } else if (!item.isDirectory() && (!item.isFile() || !files.has(path))) {
      invalid();
    }
  }
  if (windowsLaunchers) {
    // Load the verifier after checking the signed files and the rest of the runtime tree.
    signal.throwIfAborted();
    const { verifyWindowsNpmBins } = await import(pathToFileURL(join(root, npmBinVerifier)).href);
    try {
      await verifyWindowsNpmBins(root, join(root, bins), files, signal);
    } catch (error) {
      if (error?.code === 'MANAGED_INSTALLED_RUNTIME_CHANGED') invalid();
      throw error;
    }
  }
}

/** The profile pointer locates a candidate for the current package's signed closure and configuration. */
export async function readCoremailInstallation(home, profile, trust, signal, approved) {
  if (!approved || !isAbsolute(trust ?? '')) return null;
  const pointer = join(home, 'profiles', profile, 'forge-coremail.json');
  let selection;
  try {
    selection = JSON.parse(await document(pointer, 4096));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const { version, installId, protocol } = selection ?? {};
  if (!VERSION.test(version ?? '') || !HASH.test(installId ?? '')
      || !['coremail-managed-v1', 'coremail-managed-v2'].includes(protocol)) invalid();
  const root = join(home, protocol, 'versions', version);
  const evidence = join(root, 'activation-evidence');
  const envelope = JSON.parse(await document(join(evidence, 'forge-closure.json')));
  const closureSha256 = digest(canonicalJson(envelope));
  if (closureSha256 !== approved.closureSha256) return null;
  const { schema, algorithm, key_id, payload, signature } = envelope;
  const key = createPublicKey(await document(join(trust, 'release.pem'), 4096));
  const runtime = payload?.checked?.runtime;
  if (schema !== 'coremail-forge-closure-v1' || algorithm !== 'ed25519' || key.asymmetricKeyType !== 'ed25519'
      || key_id !== digest(key.export({ type: 'spki', format: 'der' })) || payload?.schema !== 'coremail-forge-closure-payload-v1'
      || !TARGET || payload.spec?.target !== TARGET || payload.spec.evidence !== 'native' || payload.release?.version !== version
      || runtime?.dsh_mail?.version !== version || runtime.managed?.path !== 'scripts/coremail-managed.js'
      || (runtime.managed.shared?.protocol ?? runtime.managed.protocol) !== protocol
      || !verify(null, Buffer.from(`Coremail Forge closure v1\0${canonicalJson(payload)}`), key, Buffer.from(signature, 'base64'))) invalid();

  const receipt = JSON.parse(await document(join(root, 'installation.json'), 8192));
  if (receipt.install_id !== installId || receipt.version !== version || receipt.runtime_sha256 !== runtime.offline.sha256
      || receipt.distribution_sha256 !== closureSha256) invalid();
  // Preparation can reserialize the signed profile. The policy is retained byte for byte.
  const enterpriseProfile = JSON.parse(await document(join(root, 'enterprise-profile.json')));
  if (digest(canonicalJson(enterpriseProfile)) !== approved.enterpriseProfileContentSha256
      || digest(await document(join(root, 'recipient-policy.json'))) !== approved.recipientPolicySha256) return null;
  const manifestBytes = await document(join(root, 'offline-manifest.json'), 16 * 1024 * 1024);
  if (digest(manifestBytes) !== runtime.offline.manifest_sha256) invalid();
  const manifest = JSON.parse(manifestBytes);
  if (manifest.version !== version || !member(manifest.entry) || !Array.isArray(manifest.files) || manifest.files.length > 30_000) invalid();
  const app = dirname(dirname(manifest.entry)).split(sep).join('/');
  const files = new Map();
  for (const entry of manifest.files) {
    if (!member(entry.path) || files.has(entry.path)) invalid();
    files.set(entry.path, entry);
  }
  if (runtime.managed.source === 'companion') {
    const bytes = await document(join(evidence, 'managed-companion.tgz'), 8 * 1024 * 1024);
    if (digest(bytes) !== runtime.managed.artifact.sha256) invalid();
    const { readBundleEntries } = await import('./coremail-archive.mjs');
    for (const { path, sha256, size } of readBundleEntries(bytes, { prefix: '' })) {
      if (path === 'managed-manifest.json') continue;
      const relativePath = `${app}/${path}`;
      if (!member(relativePath) || files.has(relativePath)) invalid();
      files.set(relativePath, { sha256, bytes: size });
    }
  }
  const program = `${app}/${runtime.managed.path}`;
  if (files.get(program)?.sha256 !== runtime.managed.sha256) invalid();
  let activeRef;
  if (protocol === 'coremail-managed-v2') {
    const build = runtime.build_id;
    const packageSha = runtime.assets?.application?.sha256;
    const entrySha = files.get(manifest.entry)?.sha256;
    if (typeof build !== 'string' || !/^sha256:[a-f0-9]{32}$/u.test(build)
        || !HASH.test(packageSha ?? '') || !HASH.test(entrySha ?? '')) invalid();
    // The standard shared installation has a different identity from the staged candidate.
    activeRef = { version, install_id: digest(JSON.stringify([version, build, `sha256:${packageSha}`, `sha256:${entrySha}`])) };
  }
  const webmailUrl = typeof enterpriseProfile.webmail_url === 'string' && enterpriseProfile.webmail_url.trim()
    ? enterpriseProfile.webmail_url.trim()
    : undefined;
  const explicitDomain = typeof enterpriseProfile.mail_domain === 'string' && enterpriseProfile.mail_domain.trim()
    ? enterpriseProfile.mail_domain.trim().toLowerCase()
    : undefined;
  const mailDomain = explicitDomain ?? deriveMailDomain(webmailUrl);
  const nodeAsset = payload.spec.components.node.artifact;
  if (!HASH.test(nodeAsset.sha256)) invalid();
  const node = join(home, 'forge-coremail-node', `${nodeAsset.sha256}${process.platform === 'win32' ? '.exe' : ''}`);
  await verifyFile(node, nodeAsset, signal);
  const installation = { protocol, ref: { version, install_id: installId }, activeRef, root, app, node, program: join(root, program), files,
    clientSha256: runtime.dsh_mail.client_sha256,
    ...(webmailUrl ? { webmailUrl } : {}),
    ...(mailDomain ? { mailDomain } : {}),
  };
  await verifyCoremailTree(installation, root, signal);
  return installation;
}
