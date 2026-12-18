#!/usr/bin/env node
// `heluo-forge auth …`: read-only identity and token access for scripts.
//
// Identity and token commands open the credential store read-only and never refresh tokens
// itself. Without a Host URL it reads the current, unexpired access token.
// With a Host URL it requests a token over the loopback bridge; the Host may
// refresh the session, and the CLI checks the returned token against the store.

import { parseArgs } from 'node:util';
import {
  accessTokenOf, classifySessionRecord, EXIT, isBridgeReadableSession, isSameBridgeSession, sessionFromRecord,
} from '../src/cli-session.mjs';
import { DESKTOP_BRIDGE_REF } from '../src/bridge.mjs';
import { ERROR_STATUS } from '../src/error-contract.mjs';
import { sessionView } from '../src/session-read.mjs';
import { DESKTOP_GRANT_KEY } from '../src/store.mjs';

const USAGE = `用法：
  heluo-forge auth whoami [--json]      输出桌面应用当前账号的身份与登录状态
  heluo-forge auth token [--json]      输出桌面应用当前账号的访问令牌（成功时始终输出原始令牌）
  heluo-forge client-secret set --issuer URL --client-id ID --method METHOD --ref REF [--if-unchanged]
                                     从标准输入读取密钥并写入专用凭据记录（--if-unchanged 在配置与密钥未变时保留原记录）
  heluo-forge client-secret replace --issuer URL --client-id ID --method METHOD --ref REF
                                     --old-issuer URL --old-client-id ID --old-method METHOD
                                     从标准输入读取密钥，按旧绑定更正同一引用

  auth 只读取桌面应用的会话。本机 Web 版已退役，--session 不再是有效选项。
  client-secret 按原始 UTF-8 字节读取密钥，不带换行地读到底。请确保输入与分发的原文一致，
  包括换行。引用名只接受字母、数字与下划线，且不以数字开头。
  员工包交付的其余密钥没有供人调用的命令：它们只随员工包交付，由安装脚本写入。

环境变量：
  HELUO_FORGE_IAM_URL                 运行中的 DSH 地址（如 http://127.0.0.1:49196）；设置后
                                      auth token 经回环桥向 Host 取票，由 Host 按需刷新
  HELUO_FORGE_STORE_DIRECTORY         凭据存储目录（默认与插件一致）
  HELUO_FORGE_KEYCHAIN_SERVICE        凭据命名空间的 service，默认 heluo-forge
  HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX 凭据命名空间的 account 前缀，默认 iam
`;

const CLIENT_SECRET_CHANGED_MESSAGE = 'IAM 客户端密钥缺失或已变化，请核对本机预置后回到 DSH 重新登录';
const MANAGED_SECRET_ARG = '--managed-client-secret';
/**
 * The installer's own entry, like `--verify-delivery-client-secret` below it: it writes a secret
 * the employee package delivers under its reference, and is not listed in the usage. A secret that
 * is not the IAM client's reaches a terminal only as the package delivers it; there is no command
 * for an administrator to supply one (CORP-DSH-ARCH-009 §7.3).
 */
const DELIVER_SECRET_ARG = '--deliver-secret';
const DELIVER_SECRETS_ARG = '--deliver-secrets';
const DELIVERED_SECRETS_SCHEMA = 'heluo-delivered-secrets/1';
const STORAGE_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const MANAGED_USAGE_EXIT = 65; // The launcher reserves 64 for unrecognized child entry points.

function safeUnderlyingCode(error) {
  if (Number.isInteger(error?.errcode) && (error?.code === undefined || error.code === 'ERR_SQLITE_ERROR')) {
    return `SQLITE_${error.errcode}`;
  }
  return typeof error?.code === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(error.code) ? error.code : undefined;
}

function fail(code, message, json) {
  if (json) process.stderr.write(`${JSON.stringify({ error: { code, message } })}\n`);
  else process.stderr.write(`${code}: ${message}\n`);
}

function credentialError(error) {
  if (error?.code === 'CRED_STORE_PATH_CONFLICT') {
    return { code: 'CRED_STORE_PATH_CONFLICT', message: '凭据存储目录不可用或存在冲突，请核对 Host 和 CLI 的存储目录设置。' };
  }
  const code = error?.code === 'CRED_KEY_UNAVAILABLE' || error?.code === 'CRED_DECRYPT_FAILED'
    ? error.code : 'IAM_CREDENTIALS_UNAVAILABLE';
  return { code, message: '凭据存储不可用或读取失败' };
}

async function openReader() {
  try {
    const keychain = await import('@heluo/forge-core-credentials-keychain');
    const reader = await keychain.openCredentialReader(storeOptions());
    return { reader };
  } catch (error) {
    return { error: credentialError(error) };
  }
}

function storeOptions() {
  return {
    directory: process.env.HELUO_FORGE_STORE_DIRECTORY || undefined,
    service: process.env.HELUO_FORGE_KEYCHAIN_SERVICE || 'heluo-forge',
    accountPrefix: process.env.HELUO_FORGE_KEYCHAIN_ACCOUNT_PREFIX || 'iam',
  };
}

async function provisionClientSecret(operation, args, managedInvocation) {
  const replacing = operation === 'replace';
  const stringOption = { type: 'string' };
  const options = { issuer: stringOption, 'client-id': stringOption, method: stringOption, ref: stringOption };
  if (replacing) Object.assign(options, { 'old-issuer': stringOption, 'old-client-id': stringOption, 'old-method': stringOption });
  else options['if-unchanged'] = { type: 'boolean' };
  const required = replacing
    ? ['issuer', 'client-id', 'method', 'ref', 'old-issuer', 'old-client-id', 'old-method']
    : ['issuer', 'client-id', 'method', 'ref'];
  let scope;
  let previousBinding;
  let preserveIfUnchanged = false;
  try {
    const { values, tokens } = parseArgs({ args, tokens: true, options });
    const missing = required.find((name) => !values[name]?.trim());
    const seen = new Set();
    const invalidToken = tokens.some((token) => {
      if (token.kind !== 'option' || seen.has(token.name)) return true;
      seen.add(token.name);
      return false;
    });
    if (missing) {
      process.stderr.write(`选项 --${missing} 需要非空值。\n`);
    } else if (invalidToken) {
      process.stderr.write('参数格式有误，请为每个选项提供一次值。\n');
    } else {
      scope = { issuer: values.issuer, clientId: values['client-id'], method: values.method, ref: values.ref };
      preserveIfUnchanged = !replacing && values['if-unchanged'] === true;
      if (replacing) {
        previousBinding = { issuer: values['old-issuer'], clientId: values['old-client-id'], method: values['old-method'] };
      }
    }
  } catch {
    // parseArgs diagnostics can contain argument text.
    process.stderr.write('参数格式有误，请核对用法。\n');
  }
  if (!scope || process.stdin.isTTY) {
    process.stderr.write(USAGE);
    return EXIT.USAGE;
  }
  try {
    const management = process.env.HELUO_FORGE_CLI_MANAGEMENT;
    const managed = managedInvocation || management !== undefined;
    const keychain = await import('@heluo/forge-core-credentials-keychain');
    const writeSecret = managed ? keychain.setManagedIamClientSecret : keychain.setIamClientSecret;
    if (managed && (management === undefined || typeof writeSecret !== 'function')) {
      throw Object.assign(new Error('the guarded IAM client secret writer is unavailable'), { code: 'IAM_CLI_BINDING_MISMATCH' });
    }
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    if (value.length === 0) {
      fail('IAM_CLIENT_SECRET_PROVISION_FAILED', '标准输入缺少密钥内容', false);
      return EXIT.UNAVAILABLE;
    }
    await writeSecret(scope, value, { ...storeOptions(), previousBinding, preserveIfUnchanged }, management);
  } catch (error) {
    if (error.code === 'IAM_CLI_BINDING_MISMATCH') {
      fail(error.code, '所选 Host 的绑定或管理入口不可用，请核对安装、绑定和维护状态后重试。', false);
    } else if (error.code === 'IAM_CLIENT_SECRET_BINDING_MISMATCH') {
      fail(error.code, replacing ? '未找到与旧绑定一致的 IAM 客户端密钥记录' : '该凭据引用已绑定其他 IAM 客户端配置', false);
    } else {
      const detail = safeUnderlyingCode(error);
      fail(
        'IAM_CLIENT_SECRET_PROVISION_FAILED',
        detail ? `无法预置密钥，请核对输入、客户端登记与凭据存储（${detail}）` : '无法预置密钥，请核对输入、客户端登记与凭据存储',
        false,
      );
    }
    return EXIT.UNAVAILABLE;
  }
  process.stdout.write(replacing ? '已更正 IAM 客户端密钥绑定。\n' : '已预置 IAM 客户端密钥。\n');
  return EXIT.OK;
}

/**
 * `--deliver-secret`: write one reference of the built-in store. It is the installer's step for
 * a secret the package delivers that is not the IAM client's, and the only way such a reference
 * is written. No employee identity is involved; a plugin still reads the reference through
 * `ctx.credentials`. The command that used to do this by hand, `credential set`, is gone: it is
 * refused like any unknown command, and the store is left as it was.
 */
async function deliverSecret(args, managedInvocation) {
  let ref;
  let preserveIfUnchanged = false;
  try {
    const { values, tokens } = parseArgs({
      args, tokens: true, options: { ref: { type: 'string' }, 'if-unchanged': { type: 'boolean' } },
    });
    const seen = new Set();
    const malformed = tokens.some((token) => token.kind !== 'option' || seen.has(token.name) || !seen.add(token.name));
    if (!malformed) {
      ref = values.ref;
      preserveIfUnchanged = values['if-unchanged'] === true;
    }
  } catch {
    // parseArgs diagnostics can contain argument text.
  }
  // The guarded launcher entry is for the IAM client secret alone.
  if (managedInvocation || !ref?.trim() || process.stdin.isTTY) {
    process.stderr.write(USAGE);
    return EXIT.USAGE;
  }
  let changed;
  try {
    const keychain = await import('@heluo/forge-core-credentials-keychain');
    if (typeof keychain.setCredential !== 'function') throw Object.assign(new Error('credential writer unavailable'), { code: 'IAM_CREDENTIALS_UNAVAILABLE' });
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks));
    if (value.length === 0) {
      fail('IAM_CREDENTIAL_PROVISION_FAILED', '标准输入缺少密钥内容', false);
      return EXIT.UNAVAILABLE;
    }
    ({ changed } = await keychain.setCredential(ref, value, { ...storeOptions(), preserveIfUnchanged }));
  } catch (error) {
    if (error.code === 'KEYCHAIN_REF_INVALID') {
      process.stderr.write('引用名只接受字母、数字与下划线，且不以数字开头。\n');
      return EXIT.USAGE;
    }
    const detail = safeUnderlyingCode(error);
    fail('IAM_CREDENTIAL_PROVISION_FAILED', detail ? `无法预置凭据，请核对输入与凭据存储（${detail}）` : '无法预置凭据，请核对输入与凭据存储', false);
    return EXIT.UNAVAILABLE;
  }
  process.stdout.write(preserveIfUnchanged && changed === false ? `凭据未变化，未重写（引用 ${ref}）。\n` : `已写入凭据（引用 ${ref}）。\n`);
  return EXIT.OK;
}

/**
 * The installer's internal entry for several delivered secrets at once: one
 * child process writes every non-IAM reference sequentially, reports one JSON
 * line per written reference on stdout, and stops at the first failure.
 * Values arrive only on stdin as base64 inside JSON; no value reaches argv,
 * environment, logs or output. IAM client secrets keep their own command,
 * record scope and maintenance-lock callback.
 */
async function deliverSecrets(args, managedInvocation) {
  let preserveIfUnchanged = false;
  let malformed = false;
  try {
    const { values, tokens } = parseArgs({
      args, tokens: true, options: { 'if-unchanged': { type: 'boolean' } },
    });
    const seen = new Set();
    malformed = tokens.some((token) => token.kind !== 'option' || token.name !== 'if-unchanged' || seen.has(token.name) || !seen.add(token.name));
    preserveIfUnchanged = values['if-unchanged'] === true;
  } catch {
    // parseArgs diagnostics can contain argument text.
    malformed = true;
  }
  if (malformed || managedInvocation || process.stdin.isTTY) {
    process.stderr.write(USAGE);
    return EXIT.USAGE;
  }
  let entries;
  try {
    const chunks = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) {
        fail('IAM_CREDENTIAL_PROVISION_FAILED', '标准输入超出允许长度', false);
        return EXIT.UNAVAILABLE;
      }
      chunks.push(chunk);
    }
    const input = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks)));
    if (input?.schema !== DELIVERED_SECRETS_SCHEMA || !Array.isArray(input.entries)
      || input.entries.length < 1 || input.entries.length > 64) throw new Error('shape');
    const seen = new Set();
    entries = [];
    for (const raw of input.entries) {
      const ref = raw?.ref;
      const valueBase64 = raw?.valueBase64;
      if (typeof ref !== 'string' || !STORAGE_REF_PATTERN.test(ref) || seen.has(ref)) throw new Error('ref');
      if (typeof valueBase64 !== 'string' || valueBase64.length === 0 || valueBase64.length % 4 !== 0
        || !/^[A-Za-z0-9+/]*={0,2}$/u.test(valueBase64) || Buffer.from(valueBase64, 'base64').toString('base64') !== valueBase64) throw new Error('value');
      const value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.from(valueBase64, 'base64'));
      if (value.length === 0) throw new Error('empty');
      seen.add(ref);
      entries.push({ ref, value });
    }
  } catch {
    fail('IAM_CREDENTIAL_PROVISION_FAILED', '标准输入不是有效的交付密钥清单', false);
    return EXIT.UNAVAILABLE;
  }
  let currentRef = entries[0].ref;
  try {
    const keychain = await import('@heluo/forge-core-credentials-keychain');
    if (typeof keychain.setCredential !== 'function') throw Object.assign(new Error('credential writer unavailable'), { code: 'IAM_CREDENTIALS_UNAVAILABLE' });
    for (const entry of entries) {
      currentRef = entry.ref;
      const { changed } = await keychain.setCredential(entry.ref, entry.value, { ...storeOptions(), preserveIfUnchanged });
      const status = preserveIfUnchanged && changed === false ? 'unchanged' : 'written';
      process.stdout.write(`${JSON.stringify({ ref: entry.ref, status })}\n`);
    }
  } catch (error) {
    if (error.code === 'KEYCHAIN_REF_INVALID') {
      process.stderr.write('引用名只接受字母、数字与下划线，且不以数字开头。\n');
      return EXIT.USAGE;
    }
    const detail = safeUnderlyingCode(error);
    fail('IAM_CREDENTIAL_PROVISION_FAILED', detail ? `无法预置凭据（引用 ${currentRef}），请核对输入与凭据存储（${detail}）` : `无法预置凭据（引用 ${currentRef}），请核对输入与凭据存储`, false);
    return EXIT.UNAVAILABLE;
  }
  return EXIT.OK;
}

function sessionClientSecretBinding(record) {
  const { grant } = classifySessionRecord(record);
  if (grant?.version !== 2) return undefined;
  const { method, secretRef: ref, secretRevision: revision } = grant.authContext;
  return { issuer: grant.issuer, clientId: grant.clientId, ref, method, revision };
}

/** Ask the running Host for a token through the loopback bridge. */
async function tokenFromHost(reader, baseUrl, bridgeRef) {
  let url;
  try {
    url = new URL(baseUrl);
    if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username || url.password) return { ok: false, code: 'IAM_HOST_UNREACHABLE' };
  } catch { return { ok: false, code: 'IAM_HOST_UNREACHABLE' }; }
  let capability;
  try { capability = (await reader.resolve(bridgeRef))?.value; }
  catch (error) { return { ok: false, code: credentialError(error).code }; }
  if (typeof capability !== 'string' || capability.length === 0) {
    return { ok: false, code: 'IAM_CREDENTIALS_UNAVAILABLE' };
  }
  let response;
  try {
    response = await fetch(new URL('/api/forge-iam/bridge/token', url), {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: `Bearer ${capability}` },
    });
  } catch {
    return { ok: false, code: 'IAM_HOST_UNREACHABLE' };
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const code = body?.error?.code;
    if (typeof code === 'string' && Object.hasOwn(ERROR_STATUS, code) && ERROR_STATUS[code] === response.status) {
      return { ok: false, code };
    }
    return { ok: false, code: response.status === 401 ? 'IAM_BRIDGE_UNAUTHORIZED' : 'IAM_HOST_REJECTED' };
  }
  const body = await response.json().catch(() => ({}));
  if (typeof body?.token !== 'string' || body.token.length === 0) {
    return { ok: false, code: 'IAM_HOST_REJECTED' };
  }
  return { ok: true, token: body.token, expiresAt: body.expiresAt ?? null };
}

async function main(argv) {
  const managedInvocation = argv[2] === MANAGED_SECRET_ARG;
  const args = argv.slice(managedInvocation ? 3 : 2);
  if (!managedInvocation && args[0] === '--verify-delivery-client-secret' && args.length === 3) {
    const { reader } = await openReader();
    if (reader === undefined) return EXIT.UNAVAILABLE;
    try {
      return (await reader.matchesDeliveryClientSecret(args[1], args[2])) ? EXIT.OK : EXIT.UNAVAILABLE;
    } finally { await reader.close(); }
  }
  if (args[0] === 'client-secret' && ['set', 'replace'].includes(args[1])) {
    const code = await provisionClientSecret(args[1], args.slice(2), managedInvocation);
    return managedInvocation && code === EXIT.USAGE ? MANAGED_USAGE_EXIT : code;
  }
  if (args[0] === DELIVER_SECRET_ARG) return deliverSecret(args.slice(1), managedInvocation);
  if (args[0] === DELIVER_SECRETS_ARG) return deliverSecrets(args.slice(1), managedInvocation);
  const [command, action, format] = args;
  // auth 只读取桌面会话：`--session` 连同其他未知选项在这里按用法错误拒绝，
  // 早于打开凭据库。
  if (managedInvocation || command !== 'auth' || (action !== 'whoami' && action !== 'token')
    || args.length > 3 || (format !== undefined && format !== '--json')) {
    process.stderr.write(USAGE);
    return EXIT.USAGE;
  }
  const json = format === '--json';

  const opened = await openReader();
  if (opened.error) {
    fail(opened.error.code, opened.error.message, json);
    return EXIT.UNAVAILABLE;
  }
  const reader = opened.reader;

  try {
    const hostUrl = process.env.HELUO_FORGE_IAM_URL;
    const useBridge = action === 'token' && Boolean(hostUrl);
    let stored;
    try {
      stored = useBridge ? { record: await reader.readRecord(DESKTOP_GRANT_KEY) }
        : await reader.readIamSession(sessionClientSecretBinding, { desktop: true });
    } catch (error) {
      const failure = credentialError(error);
      fail(failure.code, failure.message, json);
      return EXIT.UNAVAILABLE;
    }
    const { record, clientSecretCurrent } = stored;

    if (action === 'whoami') {
      const session = clientSecretCurrent ? sessionFromRecord(record) : sessionView(undefined, 'error');
      if (json) process.stdout.write(`${JSON.stringify(session)}\n`);
      else if (session.principal) process.stdout.write(`${session.principal.subject} (${session.principal.issuer ?? 'unknown issuer'})\n`);
      else if (!clientSecretCurrent) process.stdout.write(`${CLIENT_SECRET_CHANGED_MESSAGE}\n`);
      else process.stdout.write('未登录\n');
      return EXIT.OK;
    }

    if (useBridge) {
      if (!isBridgeReadableSession(record)) {
        const code = accessTokenOf(record).code;
        fail(code, '当前没有可用的访问令牌', json);
        return code === 'IAM_NOT_SIGNED_IN' ? EXIT.NOT_SIGNED_IN : EXIT.REAUTH_REQUIRED;
      }
      const fromHost = await tokenFromHost(reader, hostUrl, DESKTOP_BRIDGE_REF);
      if (fromHost.ok) {
        let confirmed;
        try {
          confirmed = await reader.readIamSession(sessionClientSecretBinding, { desktop: true });
        } catch (error) {
          const failure = credentialError(error);
          fail(failure.code, failure.message, json);
          return EXIT.UNAVAILABLE;
        }
        const { record: latest } = confirmed;
        const current = accessTokenOf(latest);
        if (!confirmed.clientSecretCurrent || !isSameBridgeSession(record, latest) || !current.ok || current.token !== fromHost.token) {
          fail('IAM_CREDENTIALS_UNAVAILABLE', '凭据存储不可用或读取失败', json);
          return EXIT.UNAVAILABLE;
        }
        process.stdout.write(`${fromHost.token}\n`);
        return EXIT.OK;
      }
      fail(fromHost.code, '无法从运行中的 DSH 取得令牌', json);
      return ['IAM_REAUTH_REQUIRED', 'IAM_INVALID_GRANT'].includes(fromHost.code) ? EXIT.REAUTH_REQUIRED
        : fromHost.code === 'IAM_NOT_SIGNED_IN' ? EXIT.NOT_SIGNED_IN : EXIT.UNAVAILABLE;
    }

    if (!clientSecretCurrent) {
      fail('IAM_REAUTH_REQUIRED', CLIENT_SECRET_CHANGED_MESSAGE, json);
      return EXIT.REAUTH_REQUIRED;
    }
    const result = accessTokenOf(record);
    if (!result.ok) {
      fail(result.code, result.code === 'IAM_REAUTH_REQUIRED' ? '访问令牌已过期，请回到 DSH 重新登录' : '当前没有可用的访问令牌', json);
      return result.code === 'IAM_NOT_SIGNED_IN' ? EXIT.NOT_SIGNED_IN : EXIT.REAUTH_REQUIRED;
    }
    process.stdout.write(`${result.token}\n`);
    return EXIT.OK;
  } finally {
    try { await reader.close(); } catch { /* Do not expose storage details. */ }
  }
}

main(process.argv).then(
  (code) => process.exit(code),
  () => {
    fail('IAM_CLI_FAILED', '命令执行失败', process.argv.includes('--json'));
    process.exit(EXIT.UNAVAILABLE);
  },
);
