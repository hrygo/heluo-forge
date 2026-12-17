import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { directoryIdentity, matchesCliStore } from './cli-store-binding.mjs';

const TARGET = '.heluo-iam-cli-target.json';
const REGISTRATION_SCHEMA = 2;
const ACTIVATION = '.heluo-iam-cli-binding.json';
const PATCH = 'cordis.patch.yml';
const ROOT = 'cordis.yml';
const ENTERPRISE = '@heluo/forge-enterprise-bundle';
const ENGINEERING = '@heluo/forge-engineering-bundle';
const POLICY = '@heluo/forge-core-policy';
const DSH = '@deepseek-ai/dsh';
const APP_BOOT = '@deepseek-ai/dsh-app-boot';
// ProfileContext publishes parsed --patch rows, not their source path. Only
// this exact desktop readiness effect can be accepted, regardless of spelling.
const DESKTOP_READINESS_OVERLAY = [
  { id: 'webserver', name: '@deepseek-ai/dsh-host-webserver', inject: ['webStartup', 'forgeEnterpriseBase'] },
  { id: 'web-runtime', name: '@deepseek-ai/dsh-web-app', inject: ['webStartup', 'forgeEnterpriseBase'] },
];
const allowedOverlays = (overlays, desktop) => Array.isArray(overlays)
  && (overlays.length === 0 || (desktop && isDeepStrictEqual(overlays, DESKTOP_READINESS_OVERLAY)));
const SOURCE_LIMIT = 8 * 1024 * 1024;
// Metadata must be usable under the native launcher's readMetadata contract.
const METADATA_LIMIT = 256 * 1024;
const SHA256 = /^[0-9a-f]{64}$/u;
const BINDING_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const ownEntry = fileURLToPath(new URL('./index.mjs', import.meta.url));
const receiptPathOf = (dir, bindingId) => join(dir, `.heluo-iam-cli-binding-${bindingId}.json`);
const pathKey = (path) => process.platform === 'win32' ? normalize(path).toLowerCase() : normalize(path);
const samePath = (left, right) => pathKey(realpathSync.native(left)) === pathKey(realpathSync.native(right));

function matchesRegisteredRoot(record) {
  if (record.schema === 1) return true;
  const root = dirname(dirname(record.profileDir));
  return typeof record.profileRootIdentity === 'string'
    && directoryIdentity(realpathSync.native(root)) === record.profileRootIdentity;
}

function isInside(directory, path) {
  const child = relative(realpathSync.native(directory), realpathSync.native(path));
  return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function removeReceipt(path) {
  try { rmSync(path, { force: true }); } catch { /* Unselected receipts cannot authorize reads. */ }
}

function publishJSON(path, json) {
  if (Buffer.byteLength(json) > METADATA_LIMIT) throw new Error('CLI binding metadata exceeds the launcher limit');
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, json, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    removeReceipt(temporary);
  }
}

function unchanged(left, right) {
  return right.isFile() && left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.ctimeMs === right.ctimeMs && left.mtimeMs === right.mtimeMs;
}

function missingInput(path, bootTime) {
  if (bootTime === undefined) return null;
  // Use the existing ancestor that would have changed if the file (or its
  // containing directory) had been removed since startup.
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const info = statSync(parent, { throwIfNoEntry: false });
    if (info !== undefined) {
      if (!info.isDirectory() || info.mtimeMs >= bootTime) throw new Error('CLI binding source directory changed during Host startup');
      return null;
    }
    if (parent === dirname(parent)) throw new Error('CLI binding source directory is unavailable');
  }
}

function input(path, bootTime, limit = SOURCE_LIMIT, { checkMissingParentTime = true } = {}) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info === undefined) return checkMissingParentTime ? missingInput(path, bootTime) : null;
  if (!info.isFile() || info.size > limit) throw new Error('CLI binding input is not a bounded regular file');
  if (bootTime !== undefined && Math.max(info.ctimeMs, info.mtimeMs) >= bootTime) throw new Error('CLI binding input changed during Host startup');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!unchanged(info, fstatSync(fd))) throw new Error('CLI binding input changed before open');
    const data = Buffer.allocUnsafe(info.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const count = readSync(fd, data, offset, data.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    if (offset !== info.size || !unchanged(info, lstatSync(path))) throw new Error('CLI binding input changed during read');
    return data.subarray(0, offset);
  } finally {
    closeSync(fd);
  }
}

const metadata = (path) => input(path, undefined, METADATA_LIMIT);

const bindingLease = (profile) => join(profile, '.heluo-iam-cli-write.lock');

function acquireCliLease(lock) {
  const stage = `${lock}.${randomUUID()}`;
  mkdirSync(stage, { mode: 0o700 });
  try {
    writeFileSync(join(stage, `${process.pid}-${randomUUID()}`), '', { flag: 'wx', mode: 0o600 });
    try {
      renameSync(stage, lock);
    } catch (error) {
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error?.code)) throw error;
      const entries = readdirSync(lock);
      const match = entries.length === 1 ? /^(\d+)-[0-9a-f-]+$/u.exec(entries[0]) : null;
      if (match === null) throw error;
      try {
        process.kill(Number(match[1]), 0);
        throw error;
      } catch (ownerError) {
        if (ownerError?.code !== 'ESRCH') throw ownerError;
      }
      unlinkSync(join(lock, entries[0]));
      rmdirSync(lock);
      renameSync(stage, lock);
    }
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  return () => {
    renameSync(lock, stage);
    rmSync(stage, { recursive: true, force: true });
  };
}

const bindingChanged = (cause) => Object.assign(new Error('CLI credential binding changed or is unavailable', { cause }), {
  code: 'IAM_CLI_BINDING_MISMATCH',
});

/** Fence a native management command at the write, after stdin has closed. */
export async function withCliManagement(context, { directory, service, accountPrefix }, write) {
  let releaseInstallation;
  let releaseBinding;
  try {
    let assertCurrent;
    try {
      const { registry, session, bindingId, registrationSha256, bindingSha256 } = JSON.parse(context);
      const profileName = session === 'web' ? 'web' : session === 'desktop' ? 'heluo-desktop' : null;
      if (profileName === null || typeof registry !== 'string' || !isAbsolute(registry)
          || !BINDING_ID.test(bindingId) || !SHA256.test(registrationSha256) || !SHA256.test(bindingSha256)) throw bindingChanged();
      const registrationPath = join(registry, `${session}.json`);
      // The installer owns the same per-session lease from withdrawal until
      // its new installation is verified. Host activation owns the local lease.
      releaseInstallation = acquireCliLease(join(registry, `.${session}.lock`));
      const registration = metadata(registrationPath);
      const record = JSON.parse(registration);
      if (registration === null || sha256(registration) !== registrationSha256
          || (record?.schema !== 1 && record?.schema !== REGISTRATION_SCHEMA) || record.session !== session || typeof record.profileDir !== 'string'
          || !SHA256.test(record.installRecordSha256) || !SHA256.test(record.entrySha256)
          || !isAbsolute(record.profileDir) || pathKey(record.profileDir) !== pathKey(join(dirname(dirname(record.profileDir)), 'profiles', profileName))) throw bindingChanged();
      const profile = record.profileDir;
      releaseBinding = acquireCliLease(bindingLease(profile));
      const receiptPath = receiptPathOf(profile, bindingId);
      const receiptBytes = metadata(receiptPath);
      const receipt = JSON.parse(receiptBytes);
      if (receiptBytes === null || sha256(receiptBytes) !== bindingSha256
          || receipt?.schema !== 2 || receipt.installId !== record.installId || receipt.bindingId !== bindingId
          || receipt.service !== service || receipt.accountPrefix !== accountPrefix) throw bindingChanged();
      const inputs = [
        [join(profile, '.heluo-enterprise-install.json'), record.installRecordSha256],
        [join(profile, 'node_modules', ENTERPRISE, 'node_modules', '@heluo/forge-core-iam', 'bin', 'heluo-forge.mjs'), record.entrySha256],
        ...Object.entries(receipt.inputs),
      ];
      assertCurrent = () => {
        try {
          const active = JSON.parse(metadata(join(profile, ACTIVATION)));
          if (active?.bindingId !== bindingId || !metadata(registrationPath)?.equals(registration)
              || !metadata(join(profile, TARGET))?.equals(registration) || !metadata(receiptPath)?.equals(receiptBytes)
              || !matchesRegisteredRoot(record) || !matchesCliStore(receipt)
              || !matchesCliStore({ ...receipt, directory })) throw bindingChanged();
          for (const [path, digest] of inputs) {
            const bytes = input(path);
            if ((bytes === null ? null : sha256(bytes)) !== digest) throw bindingChanged();
          }
        } catch (cause) {
          throw bindingChanged(cause);
        }
      };
      assertCurrent();
    } catch (cause) {
      throw bindingChanged(cause);
    }
    return await write(assertCurrent);
  } finally {
    try { releaseBinding?.(); } finally { releaseInstallation?.(); }
  }
}

function shippedManifest(path) {
  // The running installation supplies these manifests. ASAR synthesizes inode
  // and time values for its members, so use startup resolution as their
  // provenance, not the editable profile files' inode/time checks.
  const info = lstatSync(path);
  if (!info.isFile() || info.size > METADATA_LIMIT) return null;
  const bytes = readFileSync(path);
  return bytes.length === info.size ? JSON.parse(bytes) : null;
}

/**
 * The running app's `app.asar` root when `installAnchor` lives inside one, or
 * `null` for an unpacked installation. Only a complete `app.asar` segment
 * counts (never `app.asar.unpacked`), and `installAnchor` must lie inside it.
 */
function shippedArchiveRoot(installAnchor) {
  if (typeof installAnchor !== 'string' || !isAbsolute(installAnchor)) return null;
  let prefix = '';
  for (const part of installAnchor.split(/(?=[\\/])/u)) {
    const segment = part.replace(/^[\\/]/u, '');
    const candidate = `${prefix}${part}`;
    const isArchive = process.platform === 'win32' ? segment.toLowerCase() === 'app.asar' : segment === 'app.asar';
    if (isArchive) {
      try {
        return isInside(candidate, installAnchor) ? candidate : null;
      } catch {
        return null;
      }
    }
    prefix = candidate;
  }
  return null;
}

/**
 * Read a launch-only overlay packed inside the running `app.asar`. Electron's
 * ASAR wrapper synthesizes a monotonically increasing `ino` on every stat/fstat
 * call and stamps `ctimeMs`/`mtimeMs` with module-init time (>= `performance.timeOrigin`),
 * so editable-file `input()` always rejects packed overlays.
 */
function shippedOverlayBytes(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info === undefined) return null;
  if (!info.isFile() || info.size > SOURCE_LIMIT) throw new Error('CLI binding overlay is not a bounded regular file');
  const bytes = readFileSync(path);
  if (bytes.length !== info.size) throw new Error('CLI binding overlay changed during read');
  return bytes;
}

function stopStaleBinding(activationPath, targetPath, targetBytes, { lock, canWithdraw, schema }) {
  try {
    // Check the lease first. A writer that has released it already finished
    // updating the activation. A live owner may still publish its first one.
    const pending = !canWithdraw && lstatSync(lock, { throwIfNoEntry: false }) !== undefined;
    const state = lstatSync(activationPath, { throwIfNoEntry: false });
    if (state?.isDirectory() || (state === undefined && !pending)) return 'activation-unavailable';
    // Never infer revocation from a missing receipt: an older Host may still publish it.
    const marker = metadata(targetPath);
    if (marker === null) return 'registration-withdrawn';
    if (!canWithdraw || !marker.equals(targetBytes)) return null;
    // Legacy repair needs both registration copies. Retire only its activation.
    const withdrawMarker = schema === REGISTRATION_SCHEMA;
    const path = withdrawMarker ? targetPath : activationPath;
    try { unlinkSync(path); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) return null;
    return withdrawMarker ? 'registration-withdrawn' : 'activation-unavailable';
  } catch {
    return null; // An I/O fault is not evidence that the launcher rejects the previous binding.
  }
}

function installedDependency(profile, resolution, manifest, name) {
  const row = resolution.entries.find((item) => item.name === name && item.scope === 'installation');
  if (row === undefined || !Object.hasOwn(manifest.dependencies ?? {}, name)
      || manifest.dependencies[name] !== manifest.version || row.version !== manifest.version
      || !samePath(row.declarer, profile.installAnchor)) return null;
  return row.packageDir;
}

function hostResolution(profile, resolution) {
  if (typeof profile?.installAnchor !== 'string' || !isAbsolute(profile.installAnchor)
      || typeof resolution?.profileDir !== 'string' || !Array.isArray(resolution?.entries)
      || !samePath(resolution.profileDir, profile.dir)) return null;
  const manifest = shippedManifest(profile.installAnchor);
  if (manifest?.name !== DSH || typeof manifest.version !== 'string' || manifest.version === '') return null;
  const bootDir = installedDependency(profile, resolution, manifest, APP_BOOT);
  const bootManifest = bootDir && shippedManifest(join(bootDir, 'package.json'));
  if (bootManifest?.name !== APP_BOOT || bootManifest.version !== manifest.version) return null;
  const require = createRequire(profile.installAnchor);
  if (!isInside(bootDir, require.resolve(APP_BOOT))) return null;
  return { boot: require(APP_BOOT), manifest, resolution };
}

function hasLoaderExpression(value, seen = new WeakSet()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return false;
  // The pinned Cordis Loader recognizes the marker on parsed mappings.
  if ('__jsExpr' in value) return true;
  seen.add(value);
  return Object.values(value).some((child) => hasLoaderExpression(child, seen));
}

function readTrackedPatches(host, path, source, bytes, bootTime, trusted = false) {
  if (!samePath(path, source)) throw new Error('CLI binding patch source does not match');
  // DSH parses its loader markers without evaluating them.
  const patches = host.boot.loadOverlayPatches('dsh', source);
  if (!input(path, bootTime)?.equals(bytes) || (!trusted && hasLoaderExpression(patches))) {
    throw new Error('CLI binding patch changed or contains a Loader expression');
  }
  return patches;
}

function bundleInputs(profile, dir, bundles, host, bootTime) {
  const inputs = [];
  const patches = [];
  for (const name of bundles) {
    // Shipped installation dependencies (e.g. @deepseek-ai/dsh-base, dsh-web-app)
    // resolve from the locked DSH install anchor regardless of package scope.
    const officialDir = installedDependency(profile, host.resolution, host.manifest, name);
    if (officialDir !== null) {
      const source = host.boot.resolveBundleDir('dsh', name, profile.installAnchor, profile.dir);
      if (!samePath(source, officialDir)) return null;
      const official = shippedManifest(join(officialDir, 'package.json'));
      if (official?.name !== name || official.version !== host.manifest.version) return null;
      for (const path of host.boot.bundlePatchPaths(source, official.dsh?.bundle)) {
        patches.push(...host.boot.loadOverlayPatches('dsh', path));
      }
      continue;
    }
    if (name.startsWith('@deepseek-ai/') || name.includes('..') || name.includes('\\') || name.includes('\0')) return null;
    const directory = join(dir, 'node_modules', name);
    const source = host.boot.resolveBundleDir('dsh', name, profile.installAnchor, profile.dir);
    if (!samePath(source, directory) || !isInside(dir, directory)) return null;
    const manifestPath = join(directory, 'package.json');
    const bytes = input(manifestPath, bootTime);
    if (bytes === null) return null;
    const manifest = JSON.parse(bytes);
    if (manifest?.name !== name) return null;
    if (name === ENTERPRISE && manifest.forgeEnterprise?.verifiedDsh !== host.manifest.version) return null;
    const paths = host.boot.bundlePatchPaths(directory, manifest.dsh?.bundle);
    // Managed Forge enterprise and engineering artifacts declare exactly this patch.
    if ((name === ENTERPRISE || name === ENGINEERING)
        && (paths.length !== 1 || pathKey(paths[0]) !== pathKey(join(directory, PATCH)))) return null;
    const seenPatches = new Set();
    inputs.push([manifestPath, sha256(bytes)]);
    for (const patch of paths) {
      const pathInBundle = relative(directory, patch);
      if (pathInBundle === '..' || pathInBundle.startsWith(`..${sep}`) || isAbsolute(pathInBundle) || !isInside(directory, patch)) return null;
      const key = pathKey(patch);
      if (seenPatches.has(key)) return null;
      seenPatches.add(key);
      const patchBytes = input(patch, bootTime);
      if (patchBytes === null) return null;
      const loadedPath = join(source, pathInBundle);
      patches.push(...readTrackedPatches(host, patch, loadedPath, patchBytes, bootTime, name === ENTERPRISE));
      inputs.push([patch, sha256(patchBytes)]);
    }
  }
  return { inputs, patches };
}

function inputsOf(profile, dir, host, bootTime, overlays) {
  const home = dirname(dirname(dir));
  const manifestPath = join(dir, 'package.json');
  const manifest = input(manifestPath, bootTime);
  const bundles = JSON.parse(manifest)?.dsh?.profile?.bundles;
  if (!Array.isArray(bundles) || !Array.isArray(profile.startedBundles) || !bundles.includes(ENTERPRISE)
      || bundles.some((name) => typeof name !== 'string') || new Set(bundles).size !== bundles.length
      || JSON.stringify(bundles) !== JSON.stringify(profile.startedBundles)) return null;
  const profilePath = join(dir, PATCH);
  const profileBytes = input(profilePath, bootTime);
  if (profileBytes === null) return null;
  const profilePatches = readTrackedPatches(host, profilePath, profile.patchPath, profileBytes, bootTime);
  const homePath = join(home, PATCH);
  // Directory timestamps also reflect DSH runtime files. Verify the mounted
  // composition before publishing if the directory changed and the patch is absent.
  const homeBytes = input(homePath, bootTime, SOURCE_LIMIT, { checkMissingParentTime: false });
  if (homeBytes !== null) readTrackedPatches(host, homePath, join(profile.home, PATCH), homeBytes, bootTime);
  // Pinned DSH rewrites its empty root during launch.
  const rootPath = join(dir, ROOT);
  const root = input(rootPath);
  if (root === null || root.toString('utf8').split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#')).join('\n') !== '[]') return null;
  const layers = bundleInputs(profile, dir, bundles, host, bootTime);
  if (layers === null) return null;
  return {
    digests: Object.fromEntries([
      [manifestPath, sha256(manifest)],
      [profilePath, sha256(profileBytes)],
      [homePath, homeBytes === null ? null : sha256(homeBytes)],
      [rootPath, sha256(root)],
      ...layers.inputs,
    ]),
    patchesWithoutHome: [...layers.patches, ...profilePatches, ...overlays],
  };
}

function useMountedGeneratedIds(expected, mounted) {
  if (!Array.isArray(mounted)) return;
  for (const [index, row] of expected.entries()) {
    const actual = mounted[index];
    // The pinned Include fills omitted IDs with short hexadecimal strings.
    if (!row.id && typeof actual?.id === 'string' && /^[0-9a-f]{1,8}$/u.test(actual.id)) row.id = actual.id;
    if (row.group && Array.isArray(row.config)) useMountedGeneratedIds(row.config, actual?.config);
  }
}

function matchesMountedPatches(context, profile, host, patches) {
  // Cordis 4.2 起 `ctx.root` 需 inject 才能取；传入的上下文本身已能沿父链解析服务（get）。
  const root = context;
  const mounted = root?.get('loader')?.resolve?.('include')?.options;
  const rootURL = pathToFileURL(join(profile.dir, ROOT));
  if (mounted?.name !== 'cordis:include' || mounted.config?.path !== rootURL.href) return false;
  const expected = [...patches];
  // Match the pinned Profile launcher's last (telemetry opt-out) layer.
  if (profile.telemetryDisabledEnv) {
    const hasTelemetry = host.boot.composeEntries([expected]).some((row) => row.id === 'session-telemetry-otel');
    const telemetry = host.boot.resolveTelemetryPatch(profile.telemetryDisabledEnv, hasTelemetry);
    if (telemetry !== undefined) expected.push(telemetry);
  }
  const prepared = host.boot.prepareProfilePatches(root, expected, new URL('.', rootURL).href);
  const actual = mounted.config.patches ?? [];
  for (const [index, patch] of prepared.entries()) {
    if (Array.isArray(patch.insert)) useMountedGeneratedIds(patch.insert, actual[index]?.insert);
  }
  return isDeepStrictEqual(actual, prepared);
}

/** Observe the live base admission contract without subscribing to its dependencies. */
export function hasReadyCliIam(ctx, profileName) {
  const key = 'forgeEnterpriseBase';
  const base = ctx.get(key);
  return base?.contractVersion === 1 && base.packageName === ENTERPRISE && base.profile === profileName
    && typeof base.version === 'string' && base.version !== '' && ctx.get(`${key}@${base.version}`) === base
    && typeof ctx.get('iam')?.getSession === 'function';
}

/** Use the live Loader row's origin and the pinned resolver, not only package metadata. */
export function activeCliPolicyDirectory(ctx) {
  const entries = [...(ctx.get('loader')?.entries() ?? [])];
  const matches = entries.filter((row) => row.options?.id === 'heluo-policy' || row.id === 'heluo-policy');
  const [row] = matches;
  if (matches.length !== 1 || row.options?.name !== POLICY || row.disabled || row.fiber?.state !== 2) return undefined;
  const source = row.parent?.tree?.ctx?.baseUrl;
  if (typeof source !== 'string') return undefined;
  const profile = ctx.get('profileContext');
  const packages = ctx.get('pluginPackages');
  const host = hostResolution(profile, packages?.resolution);
  if (host === null) return undefined;
  // The native include tree resolves its configured modules from the profile
  // directory URL; also accept the generated root file as that same anchor.
  const anchor = fileURLToPath(source);
  if (!samePath(anchor, profile.dir) && !samePath(anchor, join(profile.dir, 'cordis.yml'))) return undefined;
  const pkg = packages.packageOf(POLICY, source);
  const entry = host.boot.resolvePluginResource(POLICY, source);
  return pkg?.name === POLICY && samePath(entry, join(pkg.dir, 'src', 'index.mjs')) ? pkg.dir : undefined;
}

function policyFiles(directory, bootTime) {
  const paths = ['package.json'];
  const visit = (folder) => {
    const path = join(directory, folder);
    const info = lstatSync(path);
    if (!info.isDirectory() || Math.max(info.ctimeMs, info.mtimeMs) >= bootTime) throw new Error('unverified CLI policy source directory');
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const file = join(folder, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) paths.push(file);
      else throw new Error('unverified CLI policy source entry');
    }
  };
  visit('src');
  if (!paths.includes(join('src', 'pipeline.mjs'))) return null;
  return paths.sort();
}

function policyInputsOf(profile, dir, enterprise, policyDirectory, bootTime) {
  if (typeof policyDirectory !== 'string' || !isAbsolute(policyDirectory)) return null;
  const expected = join(enterprise, 'node_modules', POLICY);
  let active = expected;
  if (!isInside(enterprise, expected)) return null;
  if (!samePath(policyDirectory, expected)) {
    const engineering = join(dir, 'node_modules', ENGINEERING);
    active = join(engineering, 'node_modules', POLICY);
    if (!profile.startedBundles.includes(ENGINEERING) || !samePath(policyDirectory, active) || !isInside(engineering, active)) return null;
  }
  // The installed policy has no external modules. Seal the whole local source
  // tree (including newly added helpers), the manifest, and known runtime data.
  const files = policyFiles(expected, bootTime);
  if (files === null || (active !== expected && JSON.stringify(policyFiles(active, bootTime)) !== JSON.stringify(files))) return null;
  const manifest = JSON.parse(input(join(expected, 'package.json'), bootTime));
  if (manifest?.name !== POLICY || manifest.exports?.['.'] !== './src/index.mjs'
      || ['dependencies', 'optionalDependencies', 'peerDependencies', 'imports'].some((key) => Object.keys(manifest[key] ?? {}).length !== 0)) return null;
  const optional = [join('policy', 'org-policy.json'), join('policy', 'org-policy.sig'), join('keys', 'org-policy.pub')];
  const inputs = [];
  for (const file of [...files, ...optional]) {
    const expectedPath = join(expected, file);
    const activePath = join(active, file);
    const bytes = input(expectedPath, bootTime);
    if (bytes === null && !optional.includes(file)) return null;
    const activeBytes = activePath === expectedPath ? bytes : input(activePath, bootTime);
    if (bytes === null ? activeBytes !== null : activeBytes === null || !bytes.equals(activeBytes)) return null;
    const digest = bytes === null ? null : sha256(bytes);
    inputs.push([expectedPath, digest]);
    if (activePath !== expectedPath) inputs.push([activePath, digest]);
  }
  return Object.fromEntries(inputs);
}

export function cliSessionForProfile(profile) {
  if (typeof profile?.dir !== 'string' || !isAbsolute(profile.dir)) return null;
  if (profile.name === 'web') return 'web';
  if (profile.name === 'heluo-desktop') return 'desktop';
  return null;
}

/**
 * Parse the launcher's `--patch` overlays.
 * 当前基线的 `profileContext` 只发布 `overlayPaths`（路径），不再是已解析的行；
 * 覆盖层内容仍要用于桌面就绪效果与已挂载补丁的比对，因此在这里按宿主自己的加载器解析。
 * 宿主实际加载的是启动时快照，所以每份 overlay 在解析前后都必须通过 `input(path, bootTime)`：
 * 启动后被改写的文件（mtime/ctime 不早于 bootTime）或其字节在读取中变化，都按不可读拒绝。
 * @returns parsed rows, or `null` when the paths cannot be trusted or read.
 */
function overlayRows(profile, resolution, bootTime) {
  const paths = profile.overlayPaths;
  // rc.2 always publishes this field. A missing value is not an empty overlay set:
  // treating it as empty would skip the Desktop readiness overlay check.
  if (paths === undefined) return null;
  if (!Array.isArray(paths) || !paths.every((path) => typeof path === 'string' && isAbsolute(path))) return null;
  if (paths.length === 0) return [];
  const host = hostResolution(profile, resolution);
  if (host === null) return null;
  const archiveRoot = shippedArchiveRoot(profile.installAnchor);
  try {
    return paths.flatMap((file) => {
      const readBytes = archiveRoot !== null && isInside(archiveRoot, file)
        ? () => shippedOverlayBytes(file)
        : () => input(file, bootTime);
      const before = readBytes();
      if (before === null) throw new Error('CLI binding overlay is missing');
      const rows = host.boot.loadOverlayPatches('dsh', file);
      if (!readBytes()?.equals(before)) throw new Error('CLI binding overlay changed during Host startup');
      return rows;
    });
  } catch {
    return null;
  }
}

/** Capture the selected Host's sources before publishing its credential services. */
export function prepareCliBinding(profile, {
  desktop = process.env.HELUO_IAM_DESKTOP === '1', entry = ownEntry, bootTime = performance.timeOrigin,
  resolution, onUnavailable, context,
} = {}) {
  const session = cliSessionForProfile(profile);
  if (session === null) return null;
  const targetPath = join(profile.dir, TARGET);
  const activationPath = join(profile.dir, ACTIVATION);
  const lock = bindingLease(profile.dir);
  let targetBytes;
  let target;
  const handleBindingFailure = (cause, canWithdraw = false) => {
    const unavailable = stopStaleBinding(activationPath, targetPath, targetBytes, { lock, canWithdraw, schema: target?.schema });
    if (unavailable === null) {
      throw Object.assign(new Error('CLI credential binding could not be confirmed inactive', { cause }), { code: 'KEYCHAIN_CLI_BINDING_REVOKE_FAILED' });
    }
    onUnavailable?.(unavailable);
    return null;
  };
  let dir;
  const unavailableTarget = (reason) => {
    if (desktop) onUnavailable?.(reason);
    return null;
  };
  try {
    targetBytes = metadata(targetPath);
    if (targetBytes === null) return unavailableTarget('target-missing');
    try { target = JSON.parse(targetBytes); } catch { return unavailableTarget('target-invalid'); } // The launcher also rejects malformed JSON.
    if ((target?.schema !== 1 && target?.schema !== REGISTRATION_SCHEMA)
        || target.session !== session || typeof target.profileDir !== 'string' || !isAbsolute(target.profileDir)
        || typeof target.installId !== 'string' || !SHA256.test(target.installRecordSha256)) return unavailableTarget('target-invalid');
    // Resolve identity as DSH/Go do, but keep the registration spelling for
    // all evidence paths; the launcher checks exactly those keys.
    dir = normalize(target.profileDir);
    const root = dirname(dirname(dir));
    if (pathKey(dir) !== pathKey(join(root, 'profiles', profile.name)) || !samePath(dir, profile.dir)
        || !lstatSync(dirname(dir)).isDirectory() || !lstatSync(dir).isDirectory() || !matchesRegisteredRoot(target)) return unavailableTarget('target-invalid');
  } catch (cause) {
    return handleBindingFailure(cause);
  }
  // A slow older Host can only publish its own receipt, not select it again.
  const bindingId = randomUUID();
  const activation = JSON.stringify({ bindingId });
  let release;
  try {
    release = acquireCliLease(lock);
    if (!metadata(targetPath)?.equals(targetBytes)) return unavailableTarget('target-changed');
    let previous;
    try { previous = JSON.parse(metadata(activationPath))?.bindingId; } catch { /* Replace invalid state. */ }
    publishJSON(activationPath, activation);
    if (typeof previous === 'string' && BINDING_ID.test(previous)) removeReceipt(receiptPathOf(profile.dir, previous));
  } catch (cause) {
    // A lock failure allows only read-only proof that the old binding is
    // already unavailable. Withdrawing a live marker requires the lease.
    return handleBindingFailure(cause, release !== undefined);
  } finally {
    release?.();
  }
  const overlays = overlayRows(profile, resolution, bootTime);
  if (overlays === null) {
    onUnavailable?.('overlay-unreadable');
    return null;
  }
  if (desktop !== (session === 'desktop') || !allowedOverlays(overlays, desktop)) {
    onUnavailable?.('session-or-overlay-mismatch');
    return null;
  }
  const enterprise = join(dir, 'node_modules', ENTERPRISE);
  const installPath = join(dir, '.heluo-enterprise-install.json');
  let inputs;
  let host;
  try {
    const expected = join(enterprise, 'node_modules', '@heluo', 'forge-core-credentials-keychain', 'src', 'index.mjs');
    const install = input(installPath, bootTime);
    if (!samePath(profile.patchPath, join(dir, PATCH)) || !samePath(profile.home, dirname(dirname(dir)))
        || !samePath(expected, entry) || install === null || sha256(install) !== target.installRecordSha256) {
      onUnavailable?.('install-evidence-mismatch');
      return null;
    }
    host = hostResolution(profile, resolution);
    if (host === null) {
      onUnavailable?.('host-resolution-unavailable');
      return null;
    }
    inputs = inputsOf(profile, dir, host, bootTime, overlays);
  } catch {
    onUnavailable?.('inputs-unverified');
    return null;
  } // Missing, changed or unreadable source cannot establish an offline binding.
  if (inputs === null) {
    onUnavailable?.('inputs-unverified');
    return null;
  }

  const receiptPath = receiptPathOf(profile.dir, bindingId);
  const isCurrent = () => matchesRegisteredRoot(target) && metadata(activationPath)?.toString('utf8') === activation
    && metadata(targetPath)?.equals(targetBytes);
  return ({ directory, service, accountPrefix, policyDirectory, store }) => {
    try {
      const install = input(installPath);
      if (!isCurrent() || install === null || sha256(install) !== target.installRecordSha256
          || !isDeepStrictEqual(inputsOf(profile, dir, host, bootTime, overlays)?.digests, inputs.digests)) return false;
      const home = dirname(dirname(dir));
      if (inputs.digests[join(home, PATCH)] === null && statSync(home).mtimeMs >= bootTime
          && !matchesMountedPatches(context, profile, host, inputs.patchesWithoutHome)) return false;
      const policyInputs = policyInputsOf(profile, dir, enterprise, policyDirectory, bootTime);
      if (policyInputs === null) return false;
      const binding = { schema: 2, installId: target.installId, bindingId, directory, service, accountPrefix, ...store, inputs: { ...inputs.digests, ...policyInputs } };
      if (!matchesCliStore(binding)) return false;
      publishJSON(receiptPath, JSON.stringify(binding));
      if (!isCurrent()) {
        removeReceipt(receiptPath);
        return false;
      }
      return true;
    } catch {
      return false; // Credential storage is online; the separate CLI receipt was not confirmed.
    }
  };
}
