import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const TARGET = '.heluo-iam-cli-target.json';
const RECEIPT = '.heluo-iam-cli-binding.json';
const PATCH = 'cordis.patch.yml';
const ENTERPRISE = '@heluo/forge-enterprise';
const ENGINEERING = '@heluo/forge-engineering';
const SHA256 = /^[0-9a-f]{64}$/u;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const ownEntry = fileURLToPath(new URL('./index.mjs', import.meta.url));

function input(path, bootTime) {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 8 * 1024 * 1024) throw new Error('CLI binding input is not a bounded regular file');
    if (bootTime !== undefined && Math.max(info.ctimeMs, info.mtimeMs) >= bootTime) throw new Error('CLI binding input changed during Host startup');
    const data = readFileSync(path);
    if (bootTime !== undefined) {
      const after = lstatSync(path);
      if (after.ctimeMs !== info.ctimeMs || after.mtimeMs !== info.mtimeMs || after.ino !== info.ino || after.dev !== info.dev) {
        throw new Error('CLI binding input changed during Host startup');
      }
    }
    return data;
  } catch (error) {
    if (error?.code === 'ENOENT') {
      // A file present when DSH loaded the profile may have been removed before
      // the provider mounted. A changed directory cannot prove prior absence.
      if (bootTime !== undefined && lstatSync(dirname(path)).mtimeMs >= bootTime) throw new Error('CLI binding source directory changed during Host startup');
      return null;
    }
    throw error;
  }
}

function inputsOf(profile, enterprise, bootTime) {
  const home = dirname(dirname(profile.dir));
  const manifestPath = join(profile.dir, 'package.json');
  const manifest = input(manifestPath, bootTime);
  const bundles = JSON.parse(manifest)?.dsh?.profile?.bundles;
  if (!Array.isArray(bundles) || !Array.isArray(profile.startedBundles) || !bundles.includes(ENTERPRISE)
      || JSON.stringify(bundles) !== JSON.stringify(profile.startedBundles)
      || bundles.some((name) => typeof name !== 'string' || name !== ENTERPRISE && name !== ENGINEERING && !name.startsWith('@deepseek-ai/'))) return null;
  // The shipped DSH bundles are part of the packaged runtime. The profile, home
  // and enterprise layers can change independently of it and must match offline.
  const editable = [join(profile.dir, PATCH), join(home, PATCH)];
  const inputs = [[manifestPath, sha256(manifest)]];
  for (const path of editable) {
    const bytes = input(path, bootTime);
    // Custom YAML tags can evaluate outside the tracked files. Require a stable
    // plain YAML layer for the installed entry. Direct SDK reads remain separate.
    if (bytes === null && path === profile.patchPath) return null;
    if (bytes !== null && bytes.toString('utf8').split('\n').some((line) => !line.trimStart().startsWith('#') && /!!|%TAG/iu.test(line))) return null;
    inputs.push([path, bytes === null ? null : sha256(bytes)]);
  }
  // The pinned DSH writes its empty root during launch. Confirm its shape and
  // track its bytes, while applying the boot-time seal to the user layers.
  const rootPath = join(profile.dir, 'cordis.yml');
  const root = input(rootPath);
  if (root === null || root.toString('utf8').split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#')).join('\n') !== '[]') return null;
  inputs.push([rootPath, sha256(root)]);
  const patches = [join(enterprise, PATCH)];
  if (bundles.includes(ENGINEERING)) patches.push(join(profile.dir, 'node_modules', ENGINEERING, PATCH));
  for (const path of patches) {
    const bytes = input(path, bootTime);
    if (bytes === null) return null;
    inputs.push([path, sha256(bytes)]);
  }
  return Object.fromEntries(inputs);
}

/** Capture the selected Host's sources before publishing its credential services. */
export function prepareCliBinding(profile, { desktop = process.env.HELUO_IAM_DESKTOP === '1', entry = ownEntry, bootTime = performance.timeOrigin } = {}) {
  if (profile === null || typeof profile !== 'object' || !isAbsolute(profile.dir ?? '')) return null;
  const session = profile.name === 'web' ? 'web' : profile.name === 'heluo-desktop' ? 'desktop' : null;
  if (session === null) return null;
  const targetPath = join(profile.dir, TARGET);
  const receiptPath = join(profile.dir, RECEIPT);
  let targetBytes;
  let target;
  try {
    targetBytes = input(targetPath);
    target = JSON.parse(targetBytes);
  } catch { return null; } // Invalid registration will also be refused by the launcher.
  if (target?.schema !== 1 || target.session !== session || target.profileDir !== profile.dir
      || typeof target.installId !== 'string' || !SHA256.test(target.installRecordSha256)) return null;
  // Keep a successful receipt after ordinary shutdown. Before a new activation
  // it must disappear, even when that activation cannot supply an offline binding.
  try { rmSync(receiptPath, { force: true }); } catch {
    throw Object.assign(new Error('previous CLI credential binding could not be revoked'), { code: 'KEYCHAIN_CLI_BINDING_REVOKE_FAILED' });
  }
  if (desktop !== (session === 'desktop') || !Array.isArray(profile.overlays) || profile.overlays.length !== 0
      || profile.patchPath !== join(profile.dir, PATCH) || resolve(profile.home ?? '') !== dirname(dirname(profile.dir))) return null;
  const enterprise = join(profile.dir, 'node_modules', ENTERPRISE);
  const installPath = join(profile.dir, '.heluo-enterprise-install.json');
  let inputs;
  try {
    const expected = join(enterprise, 'node_modules', '@heluo', 'forge-credentials-keychain', 'src', 'index.mjs');
    const install = input(installPath, bootTime);
    if (realpathSync(expected) !== realpathSync(entry) || install === null || sha256(install) !== target.installRecordSha256) return null;
    inputs = inputsOf(profile, enterprise, bootTime);
  } catch { return null; } // Missing or unreadable source: no offline binding is available.
  if (inputs === null) return null;

  return ({ directory, service, accountPrefix }) => {
    const temporary = `${receiptPath}.${randomUUID()}.tmp`;
    try {
      if (!input(targetPath)?.equals(targetBytes) || sha256(input(installPath)) !== target.installRecordSha256
          || JSON.stringify(inputsOf(profile, enterprise)) !== JSON.stringify(inputs)) return false;
      const binding = { schema: 1, installId: target.installId, bindingId: randomUUID(), directory, service, accountPrefix, inputs };
      writeFileSync(temporary, JSON.stringify(binding), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, receiptPath);
      return true;
    } catch {
      return false; // Credential storage is online; the separate CLI receipt could not be written.
    } finally {
      try { rmSync(temporary, { force: true }); } catch { /* No usable receipt was published. */ }
    }
  };
}
