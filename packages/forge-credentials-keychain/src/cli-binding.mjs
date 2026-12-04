import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const TARGET = '.heluo-iam-cli-target.json';
const ACTIVATION = '.heluo-iam-cli-binding.json';
const PATCH = 'cordis.patch.yml';
const ENTERPRISE = '@heluo/forge-enterprise';
const ENGINEERING = '@heluo/forge-engineering';
const POLICY = '@heluo/forge-policy';
const TOKEN_GATE_FILES = ['package.json', 'src/index.mjs', 'src/installer.mjs', 'src/gate.mjs', 'src/store-protection.mjs'];
const SHA256 = /^[0-9a-f]{64}$/u;
const BINDING_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const ownEntry = fileURLToPath(new URL('./index.mjs', import.meta.url));

const receiptPathOf = (dir, bindingId) => join(dir, `.heluo-iam-cli-binding-${bindingId}.json`);

function removeReceipt(path) {
  try { rmSync(path, { force: true }); } catch { /* Unselected receipts cannot authorize reads. */ }
}

function publishJSON(path, json) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, json, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    removeReceipt(temporary);
  }
}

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

/** Use the same active Loader entry and package resolution as Host startup diagnostics. */
export function activeCliPolicyDirectory(ctx) {
  const entries = [...(ctx.get('loader')?.entries() ?? [])];
  const matches = entries.filter((row) => row.options?.id === 'heluo-policy' || row.id === 'heluo-policy');
  const [row] = matches;
  if (matches.length !== 1 || row.options?.name !== POLICY || row.disabled || row.fiber?.state !== 2) return undefined;
  const source = row.parent?.tree?.ctx?.baseUrl;
  if (typeof source !== 'string') return undefined;
  return ctx.get('pluginPackages')?.packageOf(POLICY, source)?.dir;
}

function policyInputsOf(profile, enterprise, policyDirectory, bootTime) {
  if (typeof policyDirectory !== 'string' || !isAbsolute(policyDirectory)) return null;
  const expected = join(enterprise, 'node_modules', POLICY);
  const active = realpathSync(policyDirectory);
  if (active !== realpathSync(expected)) {
    const engineeringPolicy = join(profile.dir, 'node_modules', ENGINEERING, 'node_modules', POLICY);
    if (!profile.startedBundles.includes(ENGINEERING) || active !== realpathSync(engineeringPolicy)) return null;
  }

  const inputs = {};
  for (const relative of TOKEN_GATE_FILES) {
    const expectedPath = join(expected, relative);
    const activePath = join(policyDirectory, relative);
    const bytes = input(expectedPath, bootTime);
    const activeBytes = activePath === expectedPath ? bytes : input(activePath, bootTime);
    if (bytes === null || activeBytes === null || !bytes.equals(activeBytes)) return null;
    inputs[expectedPath] = sha256(bytes);
    if (process.platform !== 'win32' || activePath.toLowerCase() !== expectedPath.toLowerCase()) inputs[activePath] = inputs[expectedPath];
  }
  return inputs;
}

/** Capture the selected Host's sources before publishing its credential services. */
export function prepareCliBinding(profile, { desktop = process.env.HELUO_IAM_DESKTOP === '1', entry = ownEntry, bootTime = performance.timeOrigin } = {}) {
  if (profile === null || typeof profile !== 'object' || !isAbsolute(profile.dir ?? '')) return null;
  const session = profile.name === 'web' ? 'web' : profile.name === 'heluo-desktop' ? 'desktop' : null;
  if (session === null) return null;
  const targetPath = join(profile.dir, TARGET);
  const activationPath = join(profile.dir, ACTIVATION);
  let targetBytes;
  let target;
  try {
    targetBytes = input(targetPath);
    target = JSON.parse(targetBytes);
  } catch { return null; } // Invalid registration will also be refused by the launcher.
  if (target?.schema !== 1 || target.session !== session || target.profileDir !== profile.dir
      || typeof target.installId !== 'string' || !SHA256.test(target.installRecordSha256)) return null;
  // Select a new generation before checking eligibility. A slow older Host
  // can only publish its own receipt, even if this activation cannot bind.
  const bindingId = randomUUID();
  const activation = JSON.stringify({ bindingId });
  let previous;
  try { previous = JSON.parse(input(activationPath))?.bindingId; } catch { /* Replace invalid state. */ }
  try { publishJSON(activationPath, activation); } catch {
    throw Object.assign(new Error('previous CLI credential binding could not be revoked'), { code: 'KEYCHAIN_CLI_BINDING_REVOKE_FAILED' });
  }
  if (typeof previous === 'string' && BINDING_ID.test(previous)) removeReceipt(receiptPathOf(profile.dir, previous));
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

  const receiptPath = receiptPathOf(profile.dir, bindingId);
  const isCurrent = () => input(activationPath)?.toString('utf8') === activation;
  return ({ directory, service, accountPrefix, policyDirectory }) => {
    try {
      if (!isCurrent() || !input(targetPath)?.equals(targetBytes) || sha256(input(installPath)) !== target.installRecordSha256
          || JSON.stringify(inputsOf(profile, enterprise)) !== JSON.stringify(inputs)) return false;
      const policyInputs = policyInputsOf(profile, enterprise, policyDirectory, bootTime);
      if (policyInputs === null) return false;
      const binding = { schema: 1, installId: target.installId, bindingId, directory, service, accountPrefix, inputs: { ...inputs, ...policyInputs } };
      publishJSON(receiptPath, JSON.stringify(binding));
      if (!isCurrent()) {
        removeReceipt(receiptPath);
        return false;
      }
      return true;
    } catch {
      return false; // Credential storage is online; the separate CLI receipt could not be written.
    }
  };
}
