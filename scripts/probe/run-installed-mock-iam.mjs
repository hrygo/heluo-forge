#!/usr/bin/env node
/**
 * macOS 已安装桌面测试包的本地模拟 IAM / 网关启动器。
 *
 * 读取当前 heluo-desktop profile 的生效 IAM 配置：Discovery 地址决定模拟 IAM 端口，
 * managedModels.baseURL 决定复用已监听的用户网关还是在本机启动内置模拟网关。
 * 自动设置 App 所需的 HELUO_DESKTOP_IAM_MOCK，等待模拟服务就绪后启动 App，
 * 并在 App 退出或收到信号时停止本轮模拟服务。不会修改 profile 配置、凭据或业务数据。
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createDefaultBackend } from '../../packages/forge-core-credentials-keychain/src/backend-registry.mjs';
import { readEnterpriseConfig, readProfileIamConfig } from '../../packages/forge-core-iam/src/enterprise-config-file.mjs';

const PROFILE = 'heluo-desktop';
const DEFAULT_APP = '/Applications/heluo-forge-enterprise.app';
const DEFAULT_TTL_SECONDS = 90;
const MOCK_SCRIPT = fileURLToPath(new URL('./mock-iam-gateway.mjs', import.meta.url));
const WELL_KNOWN_SUFFIX = '/.well-known/openid-configuration';
const GATEWAY_PREFIX = /^\/(?:[A-Za-z0-9._~-]+)(?:\/[A-Za-z0-9._~-]+)*$/u;
const LOOPBACK_ISSUER = /^http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost)(?::\d+)?$/u;
const PROFILE_WATCH_FILES = ['.heluo-enterprise-config.json', 'cordis.patch.yml', 'package.json'];
const USAGE = [
  '用法：node scripts/probe/run-installed-mock-iam.mjs [选项]',
  '',
  '在 macOS 启动已安装桌面测试包的本轮模拟 IAM 与 App。',
  '从 DSH_HOME（默认 ~/.dsh）的 heluo-desktop profile 生效配置读取 Discovery，',
  '按 managedModels.baseURL 复用已监听的用户网关，或在端口空闲时启动内置模拟网关。',
  '',
  '选项：',
  '  --app <path>        已安装 .app 路径（默认 /Applications/heluo-forge-enterprise.app）',
  '  --ttl-seconds <n>   模拟访问令牌有效期秒数（默认 90）',
  '  --subject <工号>    模拟身份工号（默认 E1001；优先于 MOCK_SUBJECT 环境变量）',
  '  --email <邮箱>      模拟 UserInfo 邮箱（优先于 MOCK_EMAIL；缺省时按 profile 的 mail.emailDomain 推导）',
  '  --isolated-home     使用隔离 DSH_HOME（HELUO_MOCK_DSH_HOME，默认 ~/.dsh-heluo-mock），首次从源 profile 复制',
  '  --refresh-profile   与 --isolated-home 同用，启动前从源 profile 重新同步隔离副本（--check 下只读不写）',
  '  --quit-old-app      先向仍在运行的旧 App 进程发 SIGTERM 并等待退出',
  '  --check             只校验配置并打印启动计划，不启动进程、不写磁盘、不发信号',
  '  -h, --help          显示本帮助',
  '',
  '机密客户端默认读取本机凭据库中绑定回环模拟 IAM 的预置合成密钥；也可通过环境变量 MOCK_IAM_CLIENT_SECRET 提供，环境变量优先。密钥不得写进命令行参数。',
  '--isolated-home 只隔离 DSH_HOME；桌面 userData、凭据库与 CLI 登记仍共用默认目录，隔离副本不携带 CLI 归属登记。',
  '正常结束请按 ⌘Q 退出 App，或在本终端按 Ctrl+C；只关闭窗口不会停止 App 和模拟服务。',
].join('\n');

export function parseCli(argv) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: false,
      options: {
        app: { type: 'string' },
        'ttl-seconds': { type: 'string' },
        subject: { type: 'string' },
        email: { type: 'string' },
        'isolated-home': { type: 'boolean' },
        'refresh-profile': { type: 'boolean' },
        'quit-old-app': { type: 'boolean' },
        check: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch {
    throw new Error('命令行参数无效，请使用 --help 查看用法。');
  }
  let ttlSeconds = DEFAULT_TTL_SECONDS;
  if (values['ttl-seconds'] !== undefined) {
    if (!/^[1-9][0-9]*$/u.test(values['ttl-seconds'])) {
      throw new Error('--ttl-seconds 必须是正整数。');
    }
    ttlSeconds = Number(values['ttl-seconds']);
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds > 86_400) {
      throw new Error('--ttl-seconds 必须在 1-86400 之间。');
    }
  }
  let subject;
  if (values.subject !== undefined) {
    if (!/^[^\s\u0000-\u001f\u007f]{1,64}$/u.test(values.subject)) {
      throw new Error('--subject 必须是 1-64 位不含空白或控制字符的工号。');
    }
    subject = values.subject;
  }
  let email;
  if (values.email !== undefined) {
    const trimmed = values.email.trim();
    if (!/^[^\s@\u0000-\u001f\u007f]+@[^\s@\u0000-\u001f\u007f]+$/u.test(trimmed) || trimmed.length > 254) {
      throw new Error('--email 必须是合法邮箱地址。');
    }
    email = trimmed;
  }
  const isolatedHome = values['isolated-home'] === true;
  const refreshProfile = values['refresh-profile'] === true;
  if (refreshProfile && !isolatedHome) {
    throw new Error('--refresh-profile 仅能与 --isolated-home 一起使用。');
  }
  return {
    app: values.app ?? DEFAULT_APP,
    ttlSeconds,
    subject,
    email,
    isolatedHome,
    refreshProfile,
    quitOldApp: values['quit-old-app'] === true,
    check: values.check === true,
    help: values.help === true,
  };
}

function isProfileStale(sourceProfile, mockProfile) {
  for (const name of PROFILE_WATCH_FILES) {
    const sourceFile = path.join(sourceProfile, name);
    if (!existsSync(sourceFile)) continue;
    const mockFile = path.join(mockProfile, name);
    if (!existsSync(mockFile)) return true;
    try {
      if (statSync(sourceFile).mtimeMs > statSync(mockFile).mtimeMs) return true;
    } catch {
      return true;
    }
  }
  return false;
}

/**
 * Copy a profile for isolated mock use without letting the copy claim another
 * profile's CLI registration or keep pointing at the source profile.
 *
 * `fs.cpSync` resolves relative symlinks by default, which turns profile-local
 * links into absolute source paths and breaks the installed-tree digest. Keep
 * verbatim links, retarget any absolute links into the source profile, rewrite
 * path references in profile metadata, and drop the copied CLI ownership file.
 * The global CLI registration stays with the real profile; the desktop installer
 * then treats the isolated copy as not owning a CLI registration instead of
 * failing its maintenance update with IAM_CLI_TARGET_CONFLICT.
 */
export function copyIsolatedProfile(sourceProfile, mockProfile) {
  const sourceRoot = path.resolve(sourceProfile);
  const mockRoot = path.resolve(mockProfile);
  mkdirSync(path.dirname(mockRoot), { recursive: true });
  cpSync(sourceRoot, mockRoot, { recursive: true, verbatimSymlinks: true });
  const rewriteLinks = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = readlinkSync(full);
        if (path.isAbsolute(target) && (target === sourceRoot || target.startsWith(sourceRoot + path.sep))) {
          unlinkSync(full);
          symlinkSync(path.join(mockRoot, target.slice(sourceRoot.length)), full);
        }
      } else if (entry.isDirectory()) {
        rewriteLinks(full);
      }
    }
  };
  const rewritePathReferences = (relative) => {
    const file = path.join(mockRoot, relative);
    if (!existsSync(file)) return;
    const info = statSync(file);
    if (!info.isFile() || info.size > 1024 * 1024) return;
    const text = readFileSync(file, 'utf8');
    if (!text.includes(sourceRoot)) return;
    writeFileSync(file, text.split(sourceRoot).join(mockRoot));
  };
  rewriteLinks(mockRoot);
  rewritePathReferences(path.join('node_modules', '.pnpm-workspace-state-v1.json'));
  for (const entry of readdirSync(mockRoot, { withFileTypes: true })) {
    if (entry.isFile() && /\.(?:json|ya?ml)$/iu.test(entry.name)) rewritePathReferences(entry.name);
  }
  rmSync(path.join(mockRoot, '.heluo-iam-cli-target.json'), { force: true });
}

/** 解析隔离 DSH_HOME；--check 下严格只读不落盘。 */
export function resolveIsolatedDshHome({
  env = process.env,
  check = false,
  refreshProfile = false,
  homedir = os.homedir(),
} = {}) {
  const sourceDshHome = env.HELUO_MOCK_SOURCE_DSH_HOME || path.join(homedir, '.dsh');
  const mockDshHome = env.HELUO_MOCK_DSH_HOME || path.join(homedir, '.dsh-heluo-mock');
  const sourceProfile = path.join(sourceDshHome, 'profiles', PROFILE);
  const mockProfile = path.join(mockDshHome, 'profiles', PROFILE);
  if (!existsSync(sourceProfile)) {
    throw new Error('未找到已安装小原 Work 的 profile：' + sourceProfile + '（请先安装并启动一次小原 Work）。');
  }
  const mockExists = existsSync(mockProfile);
  if (check) {
    if (!mockExists) {
      return { effectiveDshHome: sourceDshHome, mockDshHome, willCreateProfile: true, willRefreshProfile: false, staleWarning: false };
    }
    if (refreshProfile) {
      return { effectiveDshHome: sourceDshHome, mockDshHome, willCreateProfile: false, willRefreshProfile: true, staleWarning: false };
    }
    return {
      effectiveDshHome: mockDshHome,
      mockDshHome,
      willCreateProfile: false,
      willRefreshProfile: false,
      staleWarning: isProfileStale(sourceProfile, mockProfile),
    };
  }
  if (!mockExists || refreshProfile) {
    if (mockExists) rmSync(mockProfile, { recursive: true, force: true });
    copyIsolatedProfile(sourceProfile, mockProfile);
    return {
      effectiveDshHome: mockDshHome,
      mockDshHome,
      createdProfile: !mockExists,
      refreshedProfile: mockExists && refreshProfile,
      staleWarning: false,
    };
  }
  return {
    effectiveDshHome: mockDshHome,
    mockDshHome,
    createdProfile: false,
    refreshedProfile: false,
    staleWarning: isProfileStale(sourceProfile, mockProfile),
  };
}

/** 从本机凭据库只读读取绑定到回环模拟 IAM 的预置合成客户端密钥。 */
export async function readPreprovisionedMockSecret({
  iam,
  homedir = os.homedir(),
  openBackend = createDefaultBackend,
} = {}) {
  if (typeof iam?.clientSecretRef !== 'string' || !iam.clientSecretRef
    || typeof iam?.clientId !== 'string' || !iam.clientId
    || typeof iam?.clientAuthMethod !== 'string' || !iam.clientAuthMethod) {
    throw new Error('当前有效的 heluo-iam 配置缺少 clientSecretRef、clientId 或 clientAuthMethod。');
  }
  const storeDirectory = path.join(homedir, 'Library', 'Application Support', 'HeluoForge');
  let records;
  try {
    ({ iamClientSecretRecords: records } = openBackend({ directory: storeDirectory, readOnly: true }));
  } catch {
    throw new Error('无法打开本机凭据库；请先按本地模拟指南预置合成密钥，或通过环境变量 MOCK_IAM_CLIENT_SECRET 提供。');
  }
  const pinned = await records?.pin?.(`heluo-forge/iam/record/iam-client-secret/${iam.clientSecretRef}`);
  if (!pinned) {
    throw new Error(`凭据库中没有 ${iam.clientSecretRef} 的客户端密钥记录；请按本地模拟指南预置合成密钥，或通过 MOCK_IAM_CLIENT_SECRET 提供。`);
  }
  let record;
  try {
    record = JSON.parse(pinned.value);
  } catch {
    throw new Error('凭据库中的客户端密钥记录不是有效 JSON。');
  }
  const payload = record?.payload;
  if (record?.kind !== 'grant' || typeof payload?.value !== 'string' || payload.value.length === 0) {
    throw new Error('凭据库中的客户端密钥记录无效。');
  }
  if (payload.clientId !== iam.clientId || payload.method !== iam.clientAuthMethod) {
    throw new Error('凭据库中的客户端密钥绑定与生效 IAM 配置不一致。');
  }
  if (!LOOPBACK_ISSUER.test(payload.issuer ?? '')) {
    throw new Error('凭据库中的客户端密钥未绑定到回环模拟 IAM；请按 mock 验收规范预置。');
  }
  return payload.value;
}

function unquoteYamlScalar(raw) {
  const value = raw.trim();
  if (value.startsWith("'")) {
    const end = value.lastIndexOf("'");
    if (end > 0) return value.slice(1, end);
  }
  if (value.startsWith('"')) {
    const end = value.lastIndexOf('"');
    if (end > 0) return value.slice(1, end);
  }
  return value.replace(/\s+#.*$/u, '').trim();
}

/** 从 `dsh --profile heluo-desktop --dump-config` 的 heluo-iam 行提取生效覆盖值。 */
export function parseIamConfigFromDump(text) {
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex((line) => /^(\s*)-\s+id:\s*(?:'heluo-iam'|"heluo-iam"|heluo-iam)(?:\s+#.*)?\s*$/u.test(line));
  if (start < 0) throw new Error('dsh --dump-config 中没有找到 heluo-iam 行；请确认该 profile 已安装企业插件。');
  const itemIndent = lines[start].match(/^\s*/u)[0].length;
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    const lineIndent = line.match(/^\s*/u)[0].length;
    if (lineIndent < itemIndent || (lineIndent === itemIndent && /^\s*-\s/u.test(line))) {
      end = index;
      break;
    }
  }
  const block = lines.slice(start + 1, end);
  const configIndex = block.findIndex((line) => /^\s+config:(?:\s+#.*)?\s*$/u.test(line));
  const configLines = [];
  let configChildIndent = null;
  if (configIndex >= 0) {
    const configIndent = block[configIndex].match(/^\s*/u)[0].length;
    for (const line of block.slice(configIndex + 1)) {
      const trimmed = line.trim();
      if (trimmed === '' || trimmed.startsWith('#')) continue;
      const lineIndent = line.match(/^\s*/u)[0].length;
      if (lineIndent <= configIndent) break;
      if (configChildIndent === null) configChildIndent = lineIndent;
      configLines.push({ line, indent: lineIndent });
    }
  }
  const scalar = (key) => {
    const pattern = new RegExp('^\\s+' + key + ':\\s*(.*?)\\s*$', 'u');
    for (const entry of configLines) {
      if (entry.indent !== configChildIndent) continue;
      const match = pattern.exec(entry.line);
      if (match) return unquoteYamlScalar(match[1]);
    }
    return undefined;
  };
  let managedBaseUrl;
  const managedIndex = configLines.findIndex((entry) => entry.indent === configChildIndent
    && /^\s+managedModels:(?:\s+#.*)?\s*$/u.test(entry.line));
  if (managedIndex >= 0) {
    const managedIndent = configLines[managedIndex].indent;
    for (const entry of configLines.slice(managedIndex + 1)) {
      if (entry.indent <= managedIndent) break;
      const match = /^\s+baseURL:\s*(.*?)\s*$/u.exec(entry.line);
      if (match) { managedBaseUrl = unquoteYamlScalar(match[1]); break; }
    }
  }
  return {
    configFrom: scalar('configFrom'),
    authMode: scalar('authMode'),
    clientId: scalar('clientId'),
    clientSecretRef: scalar('clientSecretRef'),
    clientAuthMethod: scalar('clientAuthMethod'),
    discoveryUrl: scalar('discoveryUrl'),
    managedBaseUrl,
  };
}

function readUnifiedIam(dshHome) {
  const profileDir = path.join(dshHome, 'profiles', PROFILE);
  const { config: iam, issues } = readProfileIamConfig(profileDir);
  if (issues) throw new Error('请检查当前 profile 的统一企业配置和安装网络区域，未启动任何服务。');
  const enterprise = readEnterpriseConfig(profileDir);
  const mailEmailDomain = enterprise.status === 'ok' && typeof enterprise.value.config.mail?.emailDomain === 'string'
    ? enterprise.value.config.mail.emailDomain.trim().toLowerCase()
    : undefined;
  return {
    authMode: iam.authMode,
    clientId: iam.clientId,
    clientSecretRef: iam.clientSecretRef,
    clientAuthMethod: iam.clientAuthMethod,
    discoveryUrl: iam.discoveryUrl,
    managedBaseUrl: iam.managedModels?.baseURL,
    profileFields: iam.profileFields,
    mailEmailDomain: mailEmailDomain || undefined,
  };
}

export function mergeIamConfig(dump, unified) {
  const effectiveUnified = dump?.configFrom === 'unified-file' ? unified : undefined;
  const pick = (key) => {
    const fromDump = dump?.[key];
    if (typeof fromDump === 'string' && fromDump.length > 0) return fromDump;
    const fromFile = effectiveUnified?.[key];
    if (typeof fromFile === 'string' && fromFile.length > 0) return fromFile;
    return undefined;
  };
  const authMode = pick('authMode');
  if (authMode !== 'public' && authMode !== 'confidential') {
    const hint = dump?.configFrom === 'unified-file'
      ? '请先确认 profile 的统一企业配置 .heluo-enterprise-config.json 有效。'
      : '请先确认 profile 的 IAM 配置有效（统一配置包的运行期补丁必须保留 configFrom: unified-file）。';
    throw new Error('当前有效的 heluo-iam 配置没有可识别的 authMode；' + hint);
  }
  const clientId = pick('clientId');
  if (!clientId) throw new Error('当前有效的 heluo-iam 配置缺少 clientId。');
  const discoveryUrl = pick('discoveryUrl');
  if (!discoveryUrl) throw new Error('当前有效的 heluo-iam 配置缺少 discoveryUrl；请先把运行期补丁指向回环模拟 IAM。');
  return {
    authMode,
    clientId,
    clientSecretRef: pick('clientSecretRef'),
    clientAuthMethod: pick('clientAuthMethod'),
    discoveryUrl,
    managedBaseUrl: pick('managedBaseUrl'),
    ...(effectiveUnified?.profileFields ? { profileFields: effectiveUnified.profileFields } : {}),
    ...(effectiveUnified?.mailEmailDomain ? { mailEmailDomain: effectiveUnified.mailEmailDomain } : {}),
  };
}

function runDumpConfig(env) {
  const dsh = env.DSH_BIN || 'dsh';
  const result = spawnSync(dsh, ['--profile', PROFILE, '--dump-config'], {
    encoding: 'utf8',
    env,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw new Error('无法运行 dsh 读取 profile 配置；请确认 PATH 或 DSH_BIN，且 dsh 与目标包兼容。');
  if (result.status !== 0) {
    const detail = (result.stderr || '').trim().split(/\r?\n/u).filter(Boolean).at(-1)?.slice(0, 240);
    throw new Error('dsh --dump-config 失败（退出码 ' + result.status + '）' + (detail ? '：' + detail : '。'));
  }
  return result.stdout;
}

export async function loadEffectiveIam({ env = process.env } = {}) {
  const dshHome = env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const dump = parseIamConfigFromDump(runDumpConfig(env));
  const unified = dump.configFrom === 'unified-file' ? readUnifiedIam(dshHome) : undefined;
  return mergeIamConfig(dump, unified);
}

export function parseDiscoveryUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('discoveryUrl 不是合法 URL。'); }
  if (url.protocol !== 'http:') throw new Error('discoveryUrl 必须是 http 回环模拟地址；模拟 IAM 不提供 TLS。');
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('discoveryUrl 不能带凭据、查询或片段。');
  }
  if (!url.pathname.endsWith(WELL_KNOWN_SUFFIX)) {
    throw new Error('discoveryUrl 必须以 ' + WELL_KNOWN_SUFFIX + ' 结尾。');
  }
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/u.test(url.hostname) || url.hostname.length > 253) {
    throw new Error('discoveryUrl 的主机名必须是 ASCII 主机名，模拟 IAM 端口由 URL 端口指定。');
  }
  return {
    url: url.href,
    hostname: url.hostname,
    port: Number(url.port || 80),
    issuer: url.origin,
  };
}

export function parseGatewayUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('managedModels.baseURL 不是合法 URL。'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('managedModels.baseURL 必须是绝对 http/https 地址。');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error('managedModels.baseURL 不能带凭据、查询或片段。');
  }
  return url;
}

function normalizedGatewayUrl(url) {
  return url.href.replace(/\/+$/u, '');
}

export function isListeningPort(host, port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

export async function resolveGatewayPlan(managedBaseUrl, { isListening = isListeningPort } = {}) {
  if (!managedBaseUrl) {
    return { mode: 'builtin', host: '127.0.0.1', port: 15600, prefix: '/v1', url: 'http://127.0.0.1:15600/v1', unconfigured: true };
  }
  const url = parseGatewayUrl(managedBaseUrl);
  const normalized = normalizedGatewayUrl(url);
  if (url.protocol === 'http:' && url.hostname === '127.0.0.1') {
    const port = Number(url.port || 80);
    if (!(await isListening('127.0.0.1', port))) {
      const prefix = url.pathname.replace(/\/+$/u, '');
      if (!GATEWAY_PREFIX.test(prefix)) {
        throw new Error('managedModels.baseURL 指向未被监听的 127.0.0.1 端口，但路径不能作为内置模拟网关前缀；请先启动该网关，或使用例如 http://127.0.0.1:15600/v1 的地址。');
      }
      return { mode: 'builtin', host: '127.0.0.1', port, prefix, url: normalized };
    }
  }
  return { mode: 'user', url: normalized };
}

export function buildMockEnv({ iam, discovery, gateway, ttlSeconds, secret, env = process.env, requireSecret = true }) {
  const mockEnv = { ...env };
  for (const key of ['ELECTRON_RUN_AS_NODE', 'MOCK_IAM_PRINT_CONFIG', 'MOCK_GATEWAY_URL', 'MOCK_GATEWAY_HOSTNAME',
    'MOCK_GATEWAY_PORT', 'MOCK_GATEWAY_PREFIX', 'MOCK_IAM_CLIENT_SECRET']) delete mockEnv[key];
  mockEnv.MOCK_IAM_HOSTNAME = discovery.hostname;
  mockEnv.MOCK_IAM_PORT = String(discovery.port);
  mockEnv.MOCK_IAM_INTERACTIVE = '1';
  mockEnv.MOCK_IAM_ACCESS_TTL_SECONDS = String(ttlSeconds);
  mockEnv.MOCK_IAM_LOG = '1';
  mockEnv.MOCK_CLIENT_ID = iam.clientId;
  if (iam.authMode === 'confidential') {
    if (typeof secret !== 'string' || secret.length === 0) {
      if (requireSecret) {
        throw new Error('当前是 confidential 模式；请先在终端把预置时的同一合成密钥放入环境变量 MOCK_IAM_CLIENT_SECRET，再重新运行。');
      }
    } else {
      mockEnv.MOCK_IAM_CLIENT_SECRET = secret;
    }
  }
  if (gateway.mode === 'builtin') {
    mockEnv.MOCK_GATEWAY_HOSTNAME = gateway.host;
    mockEnv.MOCK_GATEWAY_PORT = String(gateway.port);
    mockEnv.MOCK_GATEWAY_PREFIX = gateway.prefix;
  } else {
    mockEnv.MOCK_GATEWAY_URL = gateway.url;
  }
  return mockEnv;
}

export function buildAppEnv(env = process.env) {
  const appEnv = { ...env };
  delete appEnv.ELECTRON_RUN_AS_NODE;
  delete appEnv.MOCK_IAM_CLIENT_SECRET;
  appEnv.HELUO_DESKTOP_IAM_MOCK = '1';
  return appEnv;
}

export function findAppProcessIds(psOutput, executable) {
  const ids = [];
  for (const line of psOutput.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(.*?)\s*$/u.exec(line);
    if (!match) continue;
    const command = match[2];
    if (command === executable || command.startsWith(executable + ' ')) ids.push(Number(match[1]));
  }
  return ids;
}

export function resolveAppExecutable(appPath) {
  let appStat;
  try { appStat = statSync(appPath); } catch { throw new Error('找不到已安装 App：' + appPath); }
  if (appStat.isFile()) return appPath;
  if (!appStat.isDirectory()) throw new Error('--app 必须是已安装的 .app 或可执行文件：' + appPath);
  const plist = path.join(appPath, 'Contents', 'Info.plist');
  const result = spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleExecutable', plist], { encoding: 'utf8' });
  const name = (result.stdout || '').trim().split(/\r?\n/u).at(-1);
  if (result.status !== 0 || !name) throw new Error('无法读取 App 的 CFBundleExecutable：' + appPath);
  const executable = path.join(appPath, 'Contents', 'MacOS', name);
  if (!existsSync(executable)) throw new Error('App 中没有可执行文件：' + executable);
  return executable;
}

function listRunningAppIds(executable) {
  // macOS BSD ps 输出到管道时默认按 80 列截断，必须加 -ww 避免长 .app 路径被截断。
  const psResult = spawnSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (!psResult.error && psResult.status === 0) return findAppProcessIds(psResult.stdout, executable);
  // 部分沙箱禁止执行 ps（EPERM）；pgrep 仍可用时按同样命令匹配规则识别，正式启动同样要求查询成功。
  const pgrepResult = spawnSync('pgrep', ['-fl', '.'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (!pgrepResult.error && (pgrepResult.status === 0 || pgrepResult.status === 1)) {
    return findAppProcessIds(pgrepResult.stdout, executable);
  }
  throw new Error('无法查询当前 App 进程；未启动任何服务。');
}

/** --check 环境下进程列表可能被沙箱拒绝；此时降级为未校验，正式启动仍必须查询成功。 */
export function listRunningAppIdsForCheck(executable, { check = false, listIds = listRunningAppIds } = {}) {
  try {
    return { ids: listIds(executable), unavailable: false };
  } catch (error) {
    if (!check) throw error;
    return { ids: [], unavailable: true };
  }
}

export async function quitOldAppProcesses(executable, existingIds, {
  timeoutMs = 5000,
  pollMs = 100,
  listIds = listRunningAppIds,
  killPid = process.kill,
} = {}) {
  for (const pid of existingIds) {
    try { killPid(pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  let remaining = existingIds;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    remaining = listIds(executable);
    if (remaining.length === 0) return;
  }
  const waitLabel = timeoutMs >= 1000 ? Math.round(timeoutMs / 1000) + ' 秒' : timeoutMs + 'ms';
  throw new Error('旧 App 未在 ' + waitLabel + '内退出（PID ' + remaining.join(', ') + '）；请手动 ⌘Q 后重试。未启动 mock。');
}

export function describeMockStartupFailure({ mock, mockError, stoppedSignal }) {
  if (stoppedSignal) return '已收到停止信号（' + stoppedSignal + '）。';
  if (mockError) return '无法启动模拟 IAM：' + (mockError.code ?? '未知错误');
  if (mock?.exitCode !== null && mock?.exitCode !== undefined) {
    return '模拟 IAM 启动后退出（退出码 ' + mock.exitCode + '）。';
  }
  if (mock?.signalCode !== null && mock?.signalCode !== undefined) {
    return '模拟 IAM 启动后被信号终止（' + mock.signalCode + '）。';
  }
  return undefined;
}

export async function waitForMockReady(discoveryUrl, { timeoutMs = 15_000, checkFailed = () => undefined, fetchImpl = fetch } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const failure = checkFailed();
    if (failure) throw new Error(failure);
    try {
      const discoveryResponse = await fetchImpl(discoveryUrl, { signal: AbortSignal.timeout(1000) });
      if (!discoveryResponse.ok) throw new Error('Discovery 未就绪');
      const discovery = await discoveryResponse.json();
      if (typeof discovery?.issuer !== 'string' || typeof discovery?.jwks_uri !== 'string') throw new Error('Discovery 字段不完整');
      const jwksResponse = await fetchImpl(discovery.jwks_uri, { signal: AbortSignal.timeout(1000) });
      if (!jwksResponse.ok) throw new Error('JWKS 未就绪');
      const jwks = await jwksResponse.json();
      if (!Array.isArray(jwks?.keys)) throw new Error('JWKS 字段不完整');
      return discovery;
    } catch {
      // 启动早期连接被拒是预期状态，继续等待；超时后统一报错。
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const failure = checkFailed();
  if (failure) throw new Error(failure);
  throw new Error('等待模拟 IAM 就绪超时（' + timeoutMs + 'ms）；请查看本终端里 mock-iam-gateway.mjs 的输出。');
}

function observeExit(child) {
  return new Promise((resolve) => {
    if (!child) { resolve({ code: 1, signal: null }); return; }
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    let settled = false;
    const finish = (value) => { if (settled) return; settled = true; resolve(value); };
    child.once('exit', (code, signal) => finish({ code, signal }));
    child.once('error', (error) => finish({ code: 1, signal: null, error }));
  });
}

async function resolvedWithin(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
    timer.unref?.();
  });
  try { return await Promise.race([promise.then(() => true), timeout]); }
  finally { clearTimeout(timer); }
}

async function stopChild(child) {
  if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = observeExit(child);
  child.kill('SIGTERM');
  const settled = await resolvedWithin(exited, 5000);
  if (!settled && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await resolvedWithin(exited, 1000);
  }
}

function printPlan(plan, existingIds, iamPortInUse = false, appListUnavailable = false) {
  const lines = [
    ...(plan.isolation ? ['隔离 DSH_HOME：' + plan.isolation.mockDshHome] : []),
    ...(plan.isolation?.willCreateProfile ? ['提示：正式启动时将首次从源 profile 复制到隔离 DSH_HOME（--check 不写入磁盘）。'] : []),
    ...(plan.isolation?.willRefreshProfile ? ['提示：正式启动时将从源 profile 重新同步隔离副本（--check 不写入磁盘）。'] : []),
    ...(plan.isolation?.staleWarning ? ['提示：源 profile 配置比隔离副本更新，可加 --refresh-profile 重新同步。'] : []),
    'Discovery：' + plan.discovery.url,
    iamPortInUse
      ? '模拟 IAM 端口：' + plan.discovery.port + ' 已有服务监听；正式启动前需先在原终端停止本轮 mock，不要杀不属于你的进程。'
      : '模拟 IAM 端口：' + plan.discovery.port + '（空闲）',
    '客户端认证：' + plan.iam.authMode + '（clientId=' + plan.iam.clientId + '）',
    '模拟身份：' + (plan.mockEnv.MOCK_SUBJECT ?? 'E1001'),
    ...(plan.mockEnv.MOCK_EMAIL
      ? ['模拟邮箱：' + plan.mockEnv.MOCK_EMAIL]
      : (plan.mockEnv.MOCK_EMAIL_DOMAIN
        ? ['模拟邮箱：' + (plan.mockEnv.MOCK_SUBJECT ?? 'E1001') + '@' + plan.mockEnv.MOCK_EMAIL_DOMAIN]
        : [])),
    plan.gateway.mode === 'builtin'
      ? '模型网关：内置模拟网关 ' + plan.gateway.url + '（端口空闲）'
      : '模型网关：复用已监听网关 ' + plan.gateway.url,
    '访问令牌有效期：' + plan.ttlSeconds + ' 秒',
  ];
  if (plan.iam.authMode === 'confidential') {
    lines.push(plan.secretSource === 'keychain'
      ? '客户端密钥：已从本机凭据库读取预置合成密钥'
      : (plan.secretProvided
        ? '客户端密钥：已从环境变量 MOCK_IAM_CLIENT_SECRET 提供'
        : '客户端密钥：未提供（仅 --check 可继续；正式启动前须预置合成密钥或设置 MOCK_IAM_CLIENT_SECRET）'));
  }
  if (plan.gateway.unconfigured) lines.push('提示：profile 未配置 managedModels.baseURL，网关使用默认模拟地址。');
  if (appListUnavailable) lines.push('已有运行中的 App：无法查询当前进程列表（--check 未校验；正式启动前请先确认旧 App 已按 ⌘Q 退出）。');
  else if (existingIds.length > 0) lines.push('已有运行中的 App：PID ' + existingIds.join(', ') + '；正式启动前需 ⌘Q 或加 --quit-old-app。');
  process.stdout.write(lines.join('\n') + '\n');
}

export async function createPlan(options, env, isolation = null, { readSecret = readPreprovisionedMockSecret } = {}) {
  const iam = await loadEffectiveIam({ env });
  const discovery = parseDiscoveryUrl(iam.discoveryUrl);
  const gateway = await resolveGatewayPlan(iam.managedBaseUrl);
  let secret = env.MOCK_IAM_CLIENT_SECRET;
  let secretSource = typeof secret === 'string' && secret.length > 0 ? 'env' : null;
  if (iam.authMode === 'confidential' && !secretSource) {
    try {
      const stored = await readSecret({ iam });
      if (typeof stored === 'string' && stored.length > 0) {
        secret = stored;
        secretSource = 'keychain';
      }
    } catch (error) {
      if (!options.check) throw error;
    }
  }
  const secretProvided = typeof secret === 'string' && secret.length > 0;
  const mockEnv = buildMockEnv({
    iam, discovery, gateway, ttlSeconds: options.ttlSeconds, secret, env,
    requireSecret: !options.check,
  });
  if (options.isolatedHome && !mockEnv.MOCK_SUBJECT) mockEnv.MOCK_SUBJECT = 'E1001';
  if (options.subject !== undefined) mockEnv.MOCK_SUBJECT = options.subject;
  if (iam.profileFields?.workNo && !mockEnv.MOCK_WORK_NO_CLAIM) mockEnv.MOCK_WORK_NO_CLAIM = iam.profileFields.workNo;
  if (iam.profileFields?.email && !mockEnv.MOCK_EMAIL_CLAIM) mockEnv.MOCK_EMAIL_CLAIM = iam.profileFields.email;
  if (options.email !== undefined) {
    mockEnv.MOCK_EMAIL = options.email;
    delete mockEnv.MOCK_EMAIL_DOMAIN;
  } else if (!mockEnv.MOCK_EMAIL && iam.mailEmailDomain && !mockEnv.MOCK_EMAIL_DOMAIN) {
    mockEnv.MOCK_EMAIL_DOMAIN = iam.mailEmailDomain;
  }
  return { iam, discovery, gateway, ttlSeconds: options.ttlSeconds, mockEnv, secretProvided, secretSource, isolation };
}

export async function main(argv) {
  let options;
  try { options = parseCli(argv); } catch (error) {
    process.stderr.write(error.message + '\n');
    return 2;
  }
  if (options.help) { process.stdout.write(USAGE + '\n'); return 0; }
  if (process.platform !== 'darwin') {
    process.stderr.write('此启动器只支持 macOS 已安装桌面测试包。\n');
    return 1;
  }
  let env = process.env;
  let isolation = null;
  if (options.isolatedHome) {
    isolation = resolveIsolatedDshHome({ env, check: options.check, refreshProfile: options.refreshProfile });
    if (isolation.createdProfile) process.stdout.write('已创建隔离测试 profile：' + path.join(isolation.mockDshHome, 'profiles', PROFILE) + '\n');
    if (isolation.refreshedProfile) process.stdout.write('已重新同步隔离测试 profile：' + path.join(isolation.mockDshHome, 'profiles', PROFILE) + '\n');
    env = { ...env, DSH_HOME: isolation.effectiveDshHome };
  }
  const plan = await createPlan(options, env, isolation);
  const executable = resolveAppExecutable(options.app);
  const appState = listRunningAppIdsForCheck(executable, { check: options.check });
  const existingIds = appState.ids;
  const iamPortInUse = await isListeningPort('127.0.0.1', plan.discovery.port);
  if (options.check) {
    printPlan(plan, existingIds, iamPortInUse, appState.unavailable);
    return 0;
  }
  if (iamPortInUse) {
    throw new Error('Discovery 端口 ' + plan.discovery.port + ' 已有服务监听；若为上一轮 mock，请先在原终端停止。未启动任何新进程。');
  }
  if (existingIds.length > 0 && !options.quitOldApp) {
    throw new Error('检测到旧 App 进程仍在运行（PID ' + existingIds.join(', ') + '）。关闭窗口只会隐藏进程；请先按 ⌘Q 完全退出后重跑，或加 --quit-old-app。未启动 mock。');
  }
  if (existingIds.length > 0) {
    await quitOldAppProcesses(executable, existingIds);
  }

  printPlan(plan, []);
  process.stderr.write('本终端中 mock 日志与 App 输出会一起显示。按 ⌘Q 退出 App 或按 Ctrl+C 结束本轮；只关闭窗口不会停止它们。\n');
  let mock;
  let app;
  let stoppedSignal = null;
  const onSignal = (signal) => {
    if (stoppedSignal) return;
    stoppedSignal = signal;
    if (app && app.exitCode === null && app.signalCode === null) app.kill('SIGTERM');
    if (mock && mock.exitCode === null && mock.signalCode === null) mock.kill('SIGTERM');
  };
  const onInterrupt = () => onSignal('SIGINT');
  const onTerminate = () => onSignal('SIGTERM');
  process.once('SIGINT', onInterrupt);
  process.once('SIGTERM', onTerminate);
  try {
    mock = spawn(process.execPath, [MOCK_SCRIPT], { env: plan.mockEnv, stdio: 'inherit' });
    let mockError;
    mock.on('error', (error) => { mockError = error; });
    try {
      await waitForMockReady(plan.discovery.url, {
        checkFailed: () => describeMockStartupFailure({ mock, mockError, stoppedSignal }),
      });
    } catch (error) {
      if (stoppedSignal) return 130;
      throw error;
    }
    if (stoppedSignal) return 130;
    process.stdout.write('模拟 IAM 已就绪，正在启动 App。\n');
    app = spawn(executable, [], { env: buildAppEnv(env), stdio: 'inherit' });
    let appError;
    app.on('error', (error) => { appError = error; });
    const outcome = await Promise.race([
      observeExit(mock).then((info) => ({ who: 'mock', ...info })),
      observeExit(app).then((info) => ({ who: 'app', ...info })),
    ]);
    if (stoppedSignal) return 130;
    if (outcome.who === 'mock') {
      process.stderr.write('模拟 IAM 已退出；本轮 App 也会停止。\n');
      return 1;
    }
    if (appError) throw new Error('无法启动 App：' + (appError.code ?? '未知错误'));
    if (outcome.error) throw new Error('无法启动 App：' + (outcome.error.code ?? '未知错误'));
    process.stdout.write('App 已退出，本轮已停止模拟 IAM。\n');
    return outcome.code === 0 ? 0 : (typeof outcome.code === 'number' ? outcome.code : 1);
  } finally {
    process.removeListener('SIGINT', onInterrupt);
    process.removeListener('SIGTERM', onTerminate);
    if (app) await stopChild(app);
    if (mock) await stopChild(mock);
  }
}

function resolveEntryPath(filePath) {
  try {
    return realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}

if (process.argv[1] && pathToFileURL(resolveEntryPath(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    process.stderr.write('启动失败：' + (error?.message ?? '未知错误') + '\n');
    process.exitCode = 1;
  });
}
