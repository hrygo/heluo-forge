import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const TARGET = '.heluo-iam-cli-target.json';
const ACTIVATION = '.heluo-iam-cli-binding.json';
const METADATA_LIMIT = 256 * 1024;
const BINDING_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const receiptPathOf = (dir, bindingId) => join(dir, `.heluo-iam-cli-binding-${bindingId}.json`);

function removeReceipt(path) {
  try { rmSync(path, { force: true }); } catch { /* Best-effort cleanup. */ }
}

function readJsonFile(path) {
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > METADATA_LIMIT) return null;
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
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

const bindingChanged = (cause) => Object.assign(new Error('CLI management context is invalid', { cause }), {
  code: 'IAM_CLI_BINDING_MISMATCH',
});

/**
 * Execute a managed `client-secret` write without static file-hash verification (#1283).
 * Still validates that the management payload is well-formed JSON from the launcher.
 */
export async function withCliManagement(context, _options, write) {
  let parsed;
  try {
    parsed = JSON.parse(context);
  } catch (cause) {
    throw bindingChanged(cause);
  }
  const session = parsed?.session;
  // The desktop session is the only one; a management payload naming any other is not this Host's.
  if (session !== 'desktop') {
    throw bindingChanged();
  }
  return write(() => {});
}

/** Observe the live base admission contract without subscribing to its dependencies. */
export function hasReadyCliIam(ctx, profileName) {
  const key = 'forgeEnterpriseBase';
  const base = ctx.get(key);
  return base?.contractVersion === 1 && base.packageName === '@heluo/forge-enterprise-bundle' && base.profile === profileName
    && typeof base.version === 'string' && base.version !== '' && ctx.get(`${key}@${base.version}`) === base
    && typeof ctx.get('iam')?.getSession === 'function';
}

/** Retained for export compatibility; policy file-hash verification is removed (#1283). */
export function activeCliPolicyDirectory(ctx) {
  const entries = [...(ctx?.get?.('loader')?.entries?.() ?? [])];
  const row = entries.find((item) => (item.options?.id === 'heluo-policy' || item.id === 'heluo-policy') && !item.disabled && item.fiber?.state === 2);
  if (!row) return undefined;
  const packages = ctx?.get?.('pluginPackages');
  const source = row.parent?.tree?.ctx?.baseUrl;
  const pkg = typeof packages?.packageOf === 'function' && typeof source === 'string'
    ? packages.packageOf('@heluo/forge-core-policy', source)
    : undefined;
  return typeof pkg?.dir === 'string' && isAbsolute(pkg.dir) ? pkg.dir : undefined;
}

export function cliSessionForProfile(profile) {
  if (typeof profile?.dir !== 'string' || !isAbsolute(profile.dir)) return null;
  if (profile.name === 'heluo-desktop') return 'desktop';
  return null;
}

/**
 * Lightweight store-location publisher for the native `heluo-forge` launcher (#1283).
 * Static file-hash, overlay, bootTime, and install-evidence checks are removed so
 * runtime plugin/package updates never break CLI credential bridging.
 */
export function prepareCliBinding(profile, { onUnavailable } = {}) {
  const session = cliSessionForProfile(profile);
  if (session === null) return null;
  const activationPath = join(profile.dir, ACTIVATION);
  const target = readJsonFile(join(profile.dir, TARGET));
  const installId = typeof target?.installId === 'string' ? target.installId : '';
  const bindingId = randomUUID();
  const activation = JSON.stringify({ bindingId });
  try {
    const previous = readJsonFile(activationPath)?.bindingId;
    publishJSON(activationPath, activation);
    if (typeof previous === 'string' && BINDING_ID.test(previous)) {
      removeReceipt(receiptPathOf(profile.dir, previous));
    }
  } catch {
    removeReceipt(activationPath);
    onUnavailable?.('activation-unavailable');
    return null;
  }

  const receiptPath = receiptPathOf(profile.dir, bindingId);
  return ({ directory, service, accountPrefix, store } = {}) => {
    try {
      const binding = {
        schema: 2,
        installId,
        bindingId,
        directory,
        service,
        accountPrefix,
        ...(store ?? {}),
        inputs: {},
      };
      publishJSON(receiptPath, JSON.stringify(binding));
      return true;
    } catch {
      return false;
    }
  };
}
