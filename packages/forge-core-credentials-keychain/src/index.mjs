import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { createDefaultBackend } from './backend-registry.mjs';
import { createKeychainProvider, KeychainProviderError, namespacePrefixes, validateStorageRef } from './provider.mjs';
import { createJointStore, JOINT_STORE_SERVICE } from './joint-store.mjs';
import { createIamClientSecretSource, matchesDeliveryClientSecret, readIamSession, storeIamClientSecret } from './iam-client-secret.mjs';
import { assertCredentialValue } from './text.mjs';
import { selectDefaultStoreDirectory } from './default-store-directory.mjs';
import { activeCliPolicyDirectory, cliSessionForProfile, hasReadyCliIam, prepareCliBinding, withCliManagement } from './cli-binding.mjs';
import { prepareCliStore } from './cli-store-binding.mjs';

export const name = 'forge-credentials-keychain';
export const inject = [];

export { createMemoryBackend } from './backend.mjs';
export { createCredentialStore } from './credential-store.mjs';
export {
  createKeychainProvider,
  KeychainProviderError,
  namespacePrefixes,
  STORAGE_REF_PATTERN,
  validateStorageRef,
} from './provider.mjs';
export { createJointStore, JOINT_STORE_SERVICE } from './joint-store.mjs';

const BACKEND_METHODS = ['get', 'set', 'delete', 'list'];

function existingAncestor(path) {
  let current = path;
  while (!existsSync(current) && dirname(current) !== current) current = dirname(current);
  return current;
}

/**
 * A credential document that lives inside a git work tree is one `git add -A`
 * away from being published. Refuse it at mount instead of trusting the caller
 * to have picked a directory outside the repository.
 */
function assertDirectoryOutsideRepository(path) {
  let current = realpathSync(existingAncestor(path));
  for (;;) {
    if (existsSync(join(current, '.git'))) {
      throw new KeychainProviderError(
        'KEYCHAIN_FILE_INSIDE_REPOSITORY',
        'credential storage must be outside a git work tree',
      );
    }
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

function physicalStoreDirectory(directory) {
  // Resolve the parent without creating the store or following a final
  // symlink. The backend still checks each of the two store directories.
  const parent = existingAncestor(dirname(directory));
  return join(realpathSync(parent), relative(parent, directory));
}

/**
 * Mark an explicitly permitted non-production backend in the startup log.
 * The message stays generic: a file path or a backend reason could expose
 * local layout or credentials, and a failing logger must never turn a
 * permitted opt-in into a mount failure.
 *
 * @param {object} ctx plugin context
 * @param {object} backend selected backend
 */
function warnNonProduction(ctx, backend) {
  const notice = backend?.durable === false && backend?.available !== false
    ? 'credentials: 临时内存凭据后端已启用；进程退出即失效' : undefined;
  if (notice === undefined) return;
  try {
    ctx.logger?.warn?.(notice);
  } catch {
    // Diagnostics must not change the already permitted mount.
  }
}

/**
 * Report a committed credentials change through `ctx.events.dispatch` so one
 * broken observer cannot affect the others or the durable write. Cordis
 * `ctx.emit()` may stop on a synchronous throw; the fallback can only observe
 * returned asynchronous results and cannot isolate a partially failed emit.
 *
 * @param {object} ctx plugin context
 * @param {string} event `credentials/reference-updated` or `credentials/record-updated`
 * @param {string} subject the changed ref or record key
 */
function notifyContained(ctx, event, subject) {
  const warn = () => {
    try {
      // Both the subject and the thrown value can contain credentials.
      ctx.logger?.warn?.(`credentials: ${event} notification failed`);
    } catch {
      // Diagnostics must never turn a committed write into a failure.
    }
  };
  const observe = (result) => {
    if (result != null && typeof result.then === 'function') {
      Promise.resolve(result).catch(warn);
    }
  };
  const dispatch = ctx.events?.dispatch;
  if (typeof dispatch === 'function') {
    let listeners;
    try {
      listeners = dispatch.call(ctx.events, 'emit', [event, subject]);
    } catch {
      warn();
      return;
    }
    for (const listener of listeners ?? []) {
      try {
        observe(listener(subject));
      } catch {
        warn();
      }
    }
    return;
  }
  try {
    const returned = ctx.emit?.(event, subject);
    if (Array.isArray(returned)) {
      for (const result of returned) {
        try { observe(result); } catch { warn(); }
      }
    } else {
      observe(returned);
    }
  } catch {
    warn();
  }
}

export function validateConfig(input = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { issues: [{ path: [''], message: 'config must be an object' }] };
  }
  const issues = [];
  const value = {
    service: 'heluo-forge',
    accountPrefix: 'iam',
    allowEphemeral: false,
    storeDirectory: '',
    backend: undefined,
  };

  for (const key of ['service', 'accountPrefix']) {
    if (input[key] === undefined || input[key] === null) continue;
    if (typeof input[key] !== 'string' || input[key].length === 0) {
      issues.push({ path: [key], message: `${key} must be a non-empty string` });
    } else {
      value[key] = input[key];
    }
  }

  if (input.storeDirectory !== undefined && input.storeDirectory !== null && input.storeDirectory !== '') {
    if (typeof input.storeDirectory !== 'string' || input.storeDirectory.trim().length === 0) {
      issues.push({ path: ['storeDirectory'], message: 'storeDirectory must be a non-empty string' });
    } else {
      value.storeDirectory = input.storeDirectory;
    }
  }

  if (input.allowEphemeral !== undefined && input.allowEphemeral !== null) {
    if (typeof input.allowEphemeral !== 'boolean') {
      issues.push({ path: ['allowEphemeral'], message: 'allowEphemeral must be a boolean' });
    } else {
      value.allowEphemeral = input.allowEphemeral;
    }
  }

  for (const key of ['filePath', 'allowInsecureFile', 'platformAdapter', 'allowUnvettedPlatformAdapter', 'allowUnverifiedEnumeration']) {
    if (Object.hasOwn(input, key)) {
      issues.push({ path: [key], message: `${key} is not supported by the new credential store` });
    }
  }

  if (input.backend !== undefined && input.backend !== null) {
    if (typeof input.backend !== 'object' || BACKEND_METHODS.some((method) => typeof input.backend[method] !== 'function')) {
      issues.push({ path: ['backend'], message: 'backend must implement get/set/delete/list' });
    } else {
      value.backend = input.backend;
    }
  }

  return issues.length ? { issues } : { value };
}

/** One directory resolver is shared by the Host and the read-only CLI. */
export function defaultStoreDirectory() {
  return selectDefaultStoreDirectory({
    platform: process.platform,
    home: homedir(),
    localAppData: process.env.LOCALAPPDATA,
    xdgDataHome: process.env.XDG_DATA_HOME,
  });
}

function storeDirectory(directory) {
  const selected = resolve(directory || defaultStoreDirectory());
  assertDirectoryOutsideRepository(selected);
  return selected;
}

/** Open only the read operations needed by offline CLI clients. */
export async function openCredentialReader({ directory, service, accountPrefix } = {}) {
  const { backend, iamClientSecretRecords } = createDefaultBackend({ directory: storeDirectory(directory), readOnly: true });
  const namespace = { service, accountPrefix };
  const provider = createKeychainProvider(backend, namespace);
  const { recordPrefix } = namespacePrefixes(namespace);
  return Object.freeze({
    readRecord: (key) => provider.readRecord(key),
    resolve: (ref) => provider.resolve(ref),
    async readIamSession(selectBinding, { desktop = false } = {}) {
      if (!iamClientSecretRecords) throw new KeychainProviderError('KEYCHAIN_UNAVAILABLE', 'IAM client secret storage is unavailable');
      return readIamSession(iamClientSecretRecords, recordPrefix, selectBinding, desktop);
    },
    async matchesDeliveryClientSecret(ref, digest) {
      if (!iamClientSecretRecords) throw new KeychainProviderError('KEYCHAIN_UNAVAILABLE', 'IAM client secret storage is unavailable');
      return matchesDeliveryClientSecret(iamClientSecretRecords, recordPrefix, ref, digest);
    },
    close: () => provider.close(),
  });
}

/** Provision only the dedicated IAM client record in the built-in store. */
export async function setIamClientSecret(scope, value, options) {
  // Retain the fence for a previous CLI that resolves this package mid-upgrade.
  if (options?.cliManagement !== undefined) {
    return setManagedIamClientSecret(scope, value, options, options.cliManagement);
  }
  return writeIamClientSecret(scope, value, options);
}

/**
 * Provision one reference of the built-in store: the administrator's command for a
 * secret that a package delivers but does not embed (CORP-DSH-ARCH-009 §7.3), and
 * the installer's step for a delivered secret that is not the IAM client's.
 *
 * `preserveIfUnchanged` leaves the stored value alone when it is already the one
 * given, so reinstalling from the same package writes nothing.
 *
 * @returns {Promise<{ changed: boolean }>}
 */
export async function setCredential(ref, value, { directory, service, accountPrefix, preserveIfUnchanged = false } = {}) {
  validateStorageRef(ref);
  assertCredentialValue(value);
  const { backend } = createDefaultBackend({ directory: storeDirectory(directory) });
  try {
    const provider = createKeychainProvider(backend, { service, accountPrefix });
    if (preserveIfUnchanged && (await provider.resolve(ref))?.value === value) return { changed: false };
    await provider.set(ref, value);
    return { changed: true };
  } finally { await backend.close(); }
}

/** The user-level launcher requires the guarded port, including during upgrades. */
export function setManagedIamClientSecret(scope, value, options, context) {
  return withCliManagement(context, options, (assertCurrent) => writeIamClientSecret(scope, value, options, assertCurrent));
}

async function writeIamClientSecret(
  scope, value, { directory, service, accountPrefix, previousBinding, preserveIfUnchanged = false } = {}, assertCurrent,
) {
  const { backend, iamClientSecretRecords } = createDefaultBackend({ directory: storeDirectory(directory) });
  try {
    if (!iamClientSecretRecords) throw new KeychainProviderError('KEYCHAIN_UNAVAILABLE', 'IAM client secret storage is unavailable');
    await storeIamClientSecret(
      iamClientSecretRecords,
      namespacePrefixes({ service, accountPrefix }),
      scope,
      value,
      previousBinding,
      assertCurrent,
      { preserveIfUnchanged },
    );
  } finally { await backend.close(); }
}

export const Config = {
  '~standard': {
    version: 1,
    vendor: 'heluo',
    validate: validateConfig,
  },
};

/**
 * @param {{ provide?: Function, get?: Function }} ctx
 * @param {unknown} rawConfig
 */
export function apply(ctx, rawConfig = {}) {
  if (typeof ctx?.provide !== 'function') {
    throw new KeychainProviderError('KEYCHAIN_HOST_UNAVAILABLE', 'ctx.provide is required');
  }
  if (typeof ctx?.get !== 'function') {
    throw new KeychainProviderError('KEYCHAIN_CREDENTIALS_CHECK_UNAVAILABLE', 'ctx.get is required to check for an existing credentials provider');
  }
  if (typeof ctx?.effect !== 'function') {
    throw new KeychainProviderError('KEYCHAIN_HOST_UNAVAILABLE', 'ctx.effect is required to own the provider lifecycle');
  }

  const profile = ctx.get('profileContext');
  // 当前基线把非必需行的激活失败降级为启动告警；"CLI 绑定无法确认失效" 必须阻止 Host 启动
  // （否则旧绑定可能继续授权命令读取），所以按 fail-loud 语义交给进程级处理器终止。
  const failLoud = (error) => {
    // 真实宿主由 app-boot 安装 Loader；只有它才具备进程级 fail-loud 处理器。
    // 这里只选择一个通道：有 Loader 时把错误交给进程级处理器，并返回永不落定的 Promise
    // 让插件保持未激活（服务不公布）；没有 Loader 的普通嵌入保持同步抛出。
    if (ctx.get('loader') === undefined) throw error;
    setImmediate(() => { throw error; });
    return new Promise(() => {});
  };
  let publishCliBinding;
  try {
    publishCliBinding = prepareCliBinding(profile, {
      context: ctx,
      resolution: ctx.get('pluginPackages')?.resolution,
      onUnavailable: (reason) => {
        const repair = reason === 'registration-withdrawn' ? '请修复命令行登记并重新启动对应 Host。'
          : reason === 'activation-unavailable' ? '请检查绑定文件位置并重新启动对应 Host。'
            : reason === 'target-missing' ? '未发现命令行登记文件，请重启对应 Host 或从小原 Work 修复命令行工具。'
              : reason === 'target-invalid' ? '命令行登记文件无效，请从小原 Work 修复命令行工具或重启应用。'
                : reason === 'target-changed' ? '命令行登记文件已变化，请重启对应 Host。'
                  : '请检查 Host 配置、扩展包补丁或重启对应 Host。';
        try { ctx.logger?.warn?.(`CLI 绑定未启用（${reason}），Host 凭据服务继续运行。${repair}`); } catch { /* Reporting must not prevent Host startup. */ }
      },
    });
  } catch (error) {
    return failLoud(error);
  }
  const result = validateConfig(rawConfig);
  if ('issues' in result) {
    throw new KeychainProviderError('KEYCHAIN_CONFIG_INVALID', 'keychain provider config is invalid', {
      issues: result.issues,
    });
  }

  const existing = ctx.get('credentials');
  if (existing !== undefined && existing !== null) {
    throw new KeychainProviderError(
      'KEYCHAIN_CREDENTIALS_CONFLICT',
      'another credentials provider is already mounted; disable dsh-credentials-local before enabling the keychain provider',
    );
  }

  const builtinBackend = result.value.backend === undefined;
  if (!builtinBackend && result.value.allowEphemeral !== true) {
    throw new KeychainProviderError('KEYCHAIN_EPHEMERAL_REFUSED', 'an injected test backend requires allowEphemeral=true');
  }
  const resolvedDirectory = builtinBackend ? storeDirectory(result.value.storeDirectory) : undefined;
  const managedStore = resolvedDirectory !== undefined && cliSessionForProfile(profile) !== null;
  let cliStore;
  if (publishCliBinding !== null && resolvedDirectory !== undefined) {
    try { cliStore = prepareCliStore(resolvedDirectory); }
    catch { /* A store without a physical directory proof cannot be published for the CLI. */ }
  }
  const backendDirectory = cliStore?.dataDirectory.path ?? (managedStore ? physicalStoreDirectory(resolvedDirectory) : resolvedDirectory);
  const registered = builtinBackend ? createDefaultBackend({ directory: backendDirectory }) : undefined;
  const backend = registered?.backend ?? result.value.backend;
  if (backend.available === false) {
    throw new KeychainProviderError('KEYCHAIN_UNAVAILABLE', backend.reason ?? 'keychain backend is unavailable');
  }
  if (backend.durable !== true && result.value.allowEphemeral !== true) {
    throw new KeychainProviderError(
      'KEYCHAIN_EPHEMERAL_REFUSED',
      'ephemeral backend requires allowEphemeral=true; no plaintext fallback is performed',
    );
  }
  warnNonProduction(ctx, backend);

  const namespace = { service: result.value.service, accountPrefix: result.value.accountPrefix };
  const provider = createKeychainProvider(backend, {
    ...namespace,
    notifyReference: (ref) => notifyContained(ctx, 'credentials/reference-updated', ref),
    notifyRecord: (key) => notifyContained(ctx, 'credentials/record-updated', key),
    onForeignKeys: ({ count }) => {
      // Count only: the key text belongs to whoever wrote it and need not be echoed.
      try {
        ctx.logger?.warn?.(`credentials: 存储里有 ${count} 个不属于本命名空间的记录键，已跳过`);
      } catch {
        // Diagnostics must not change the listing result.
      }
    },
  });

  // Cordis runs a normal function plugin with `new`, so a returned cleanup is
  // not collected as an effect. Register teardown explicitly: unload must
  // unprovide ctx.credentials and close the backend even for the default
  // (non-Cordis) call path that invokes the returned function directly.
  // A trusted composition may only commit record+ref jointly through an
  // adapter bound to this exact provider instance. The trust object is a
  // separate host service, so a credentials impostor has to mount it too, and
  // it disappears together with the provider on unload.
  // Only the registered, built-in implementation is eligible for the trust
  // service. An injected backend cannot grant itself trust by exposing methods.
  const registeredCapabilities = registered?.capabilities;
  const prefixes = namespacePrefixes(namespace);
  const jointStore = registeredCapabilities?.crossProcessLock === true && registeredCapabilities?.jointAtomic === true
    ? createJointStore(backend, prefixes) : undefined;
  const trust = jointStore === undefined ? undefined : Object.freeze({
    verify: (candidate) => candidate === provider,
    adapter: () => jointStore,
  });
  // Independent of the transaction capability, only the built-in composition
  // can bind this read-only client secret port to the actual provider.
  const clientSecretRecords = registered?.iamClientSecretRecords;
  const clientSecretPort = clientSecretRecords === undefined ? undefined : Object.freeze({
    ...createIamClientSecretSource(clientSecretRecords, prefixes),
    verify: (candidate) => !closed && candidate === provider,
  });

  let closed = false;
  const disposers = [];
  const unpublish = () => {
    const errors = [];
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose?.(); } catch (error) { errors.push(error); }
    }
    if (errors.length > 0) throw new AggregateError(errors, 'credential services could not be fully removed');
  };
  const teardown = async () => {
    if (closed) return;
    closed = true;
    try {
      await provider.close();
    } finally {
      unpublish();
    }
  };
  const rollback = (error) => {
    try {
      unpublish();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'credential service setup and rollback failed');
    } finally {
      void teardown().catch(() => ctx.logger?.warn?.('credential provider cleanup failed during setup'));
    }
    throw error;
  };
  const publish = () => {
    try {
      disposers.push(ctx.provide('credentials', provider));
      if (trust) disposers.push(ctx.provide(JOINT_STORE_SERVICE, trust));
      if (clientSecretPort) disposers.push(ctx.provide('iam-client-secret-source', clientSecretPort));
      // 注入的测试后端没有稳定目录。内置后端最后发布位置，标志全部服务就绪。
      if (backendDirectory !== undefined) {
        const isDefault = (result.value.storeDirectory ?? '') === '';
        disposers.push(ctx.provide('credentials-store-location', Object.freeze({
          directory: backendDirectory,
          keyDirectory: backendDirectory + '.keys',
          ...(managedStore ? { pinned: true, resolveDefaultDirectory: defaultStoreDirectory } : {}),
          isDefault,
          source: isDefault ? 'platform-default' : 'config',
        })));
        const ready = publishCliBinding === null ? undefined : ctx.get('appReady');
        if (typeof ready?.onReady === 'function') {
          // The credentials and policy fibers mount independently. Wait for
          // the launcher to confirm startup before inspecting the active gate.
          disposers.push(ready.onReady(() => {
            if (closed) return;
            let published = false;
            let reason = 'store-unavailable';
            try {
              if (cliStore !== undefined) {
                if (!hasReadyCliIam(ctx, profile.name)) {
                  reason = 'iam-not-ready';
                } else {
                  const policyDirectory = activeCliPolicyDirectory(ctx);
                  if (policyDirectory === undefined) {
                    reason = 'policy-unverified';
                  } else {
                    published = publishCliBinding({ directory: resolvedDirectory, ...namespace, policyDirectory, store: cliStore });
                    if (!published) reason = 'receipt-publish-failed';
                  }
                }
              }
            } catch {
              reason = 'receipt-publish-failed';
            }
            if (!published) {
              try { ctx.logger?.warn?.(`CLI 绑定未确认（${reason}）。请核对对应 Host 的企业底座、IAM 服务与组合策略后重启。`); } catch { /* Reporting is optional. */ }
            }
          }));
        }
      }
      return teardown;
    } catch (error) {
      return rollback(error);
    }
  };
  try {
    ctx.effect(publish, 'forge-credentials-keychain');
  } catch (error) {
    return rollback(error);
  }
  return teardown;
}
