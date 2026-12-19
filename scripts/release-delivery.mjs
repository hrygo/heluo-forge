/**
 * Employee package content builder (issue #222 items ③④⑤⑥).
 *
 * `buildDelivery` turns a verified public artifact plus an enterprise
 * configuration into the content the unified build packs as the employee
 * package. That package is the enterprise asset source of the desktop
 * installers; employees install the desktop app and never run anything here.
 *
 *   - `enterprise-plugin/` — the private plugin tarball, sidecar, manifest, sums
 *   - `installer/`         — the installer and CLI registration module the
 *                            desktop shell calls on first run
 *   - `INSTALL.md`            — the package note for administrators
 *   - `branding/`           — app identity and platform icons of the desktop build
 *   - `SHA256SUMS`         — every file in the package
 *
 * The caller's confirmation stays intact: `buildDelivery` writes nothing unless
 * the supplied `confirm` prefix-matches the plan digest.
 *
 * 发布与失败清理（PR #256 R4）：
 *   - 发布前用独占创建（`wx`）**预留**最终 zip 路径，并发打包者在争用点显式拿到
 *     `OUTPUT_EXISTS`，而不是各自发布完再靠 finally 互相删除；
 *   - 最终目录只在发布 rename 时产生，因此失败清理从不删除它，只删除本次运行创建的
 *     路径，并按创建时记录的 dev+ino 复核：身份变了说明已被别的进程或用户替换，
 *     跳过删除并告警（`OUTPUT_EXISTS` / `ARCHIVE_FAILED` 语义不变）。
 *
 * 本模块没有命令行入口：统一构建经 `scripts/build-employee-package.mjs` 调用。
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readBundleEntries } from './lib/bundle-archive.mjs';
import { verifyBundle } from './verify-enterprise-bundle.mjs';
import { readManifest, readProductIcons, verifyAsset } from './derive-brand-icons.mjs';
import {
  coremailReleaseOf,
  inspectPublicTarball,
  isLoginConfigured,
  makePrivateBundle,
  planDigest,
  PrivateBundleError,
  resolveBundleConfig,
  SUPPORTED_PLATFORMS,
} from './lib/private-bundle.mjs';
import { credentialRefOf, deliveredSecretFileOf } from './lib/release-config.mjs';
import { assertOutsideDirectory, sha256, zipDirectory } from './lib/release-support.mjs';
import {
  CLIENT_SECRET_CIPHER, CLIENT_SECRET_ENCRYPTED_SCHEMA, encryptClientSecretEnvelope, encryptDeliverySecret,
  IAM_SECRET_PLUGIN, SECRETS_DELIVERY_FILE, SECRETS_DELIVERY_SCHEMA, SECRETS_DIRECTORY,
} from './init-enterprise-plugin.mjs';

const INSTALLER_SCRIPT = 'init-enterprise-plugin.mjs';
const CLI_HELPER = 'cli-registration.mjs';

function fail(code, message, details) {
  throw new PrivateBundleError(code, message, details);
}

function assertOutsideRepo(path, repoRoot, label) {
  // Containment is decided on canonical paths per component, never by a string
  // prefix: a sibling literally named `..secret` is outside the checkout, and an
  // out-of-checkout symlink that points back in is rejected (issue #254 item 14).
  try {
    assertOutsideDirectory(path, repoRoot, label);
  } catch {
    fail('OUTPUT_INSIDE_REPO', `${label} must be outside the source checkout`);
  }
}

/**
 * 读路径的文本内容；不存在或读不了时返回 null。
 *
 * 「这条路径现在还是我留的那份吗」用内容判断，不用 inode：Linux 与容器文件系统会在
 * 删除后立刻复用 inode，dev+ino 相同不代表是同一个文件，据此删除会误删别人的产物。
 */
function readTextOf(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/**
 * 发布失败时清理本次运行在最终 zip 位置上的产物。
 *
 * 只删两种确定属于自己的形态：仍是本运行独占创建的那份占位文件（内容带本次运行的
 * 唯一标记），或已被本运行 rename 上位的 zip（内容摘要与刚打出的 zip 相同）。其余
 * 一律保留并告警：路径已被别的打包者或用户替换时，删掉就是销毁别人的产物。
 */
function removeOwnArchive(archive, claimText, archiveSha256, warn) {
  const text = readTextOf(archive);
  if (text === null) return;
  if (text === claimText) {
    rmSync(archive, { force: true });
    return;
  }
  try {
    if (sha256(readFileSync(archive)) === archiveSha256) {
      rmSync(archive, { force: true });
      return;
    }
  } catch {
    // 读不了就当不是自己的：保留并告警，交给人判断。
  }
  warn(`warning: left ${archive} in place: it was replaced by another process while this run was failing`);
}

function sumsOf(root, files) {
  const lines = [];
  for (const file of [...files].sort()) {
    lines.push(`${sha256(readFileSync(join(root, file)))}  ${file}`);
  }
  return `${lines.join('\n')}\n`;
}

function installerSources(toolRoot) {
  // The package can withdraw an existing CLI registration, and the desktop
  // shell registers the CLI on first run; both need these two modules.
  return [INSTALLER_SCRIPT, `lib/${CLI_HELPER}`].map((file) => {
    const source = join(toolRoot, 'scripts', file);
    if (!existsSync(source)) fail('TOOLS_INCOMPLETE', `the checkout is missing scripts/${file}`);
    return { source, name: basename(source) };
  });
}

const BRAND_DIR = join('docs', 'assets', 'branding', 'cyber-long');

/** 外层品牌字标与锁标：交付包内文件名 → 品牌套件相对路径。 */
const BRAND_SVG_FILES = [
  ['wordmark-color.svg', 'primary/wordmark-color.svg'],
  ['wordmark-light.svg', 'primary/wordmark-light.svg'],
  ['wordmark-dark.svg', 'primary/wordmark-dark.svg'],
  ['lockup-horizontal.svg', 'primary/lockup-horizontal.svg'],
  ['lockup-horizontal-light.svg', 'primary/lockup-horizontal-light.svg'],
  ['lockup-horizontal-dark.svg', 'primary/lockup-horizontal-dark.svg'],
];

/** 桌面壳 §11 的持久安装标识与员工显示名。 */
export const APP_IDENTITY = Object.freeze({
  appId: 'com.heluo.forge.enterprise',
  upgradeGuid: '3fa730a8-e95c-45dc-9724-c525f3654136',
  productName: 'Heluo Forge Enterprise',
  executableName: 'heluo-forge-enterprise',
  displayName: '小原 Work',
  displayNameEn: 'XiaoYuan Work',
});

/**
 * Write the outer brand materials of the employee package. Build platform
 * icons from verified PNGs and copy the verified wordmark and lockups.
 * A source tree without the suite omits the branding directory, so plugin
 * branding can still load. Any invalid source in a present suite blocks packaging.
 */
export function writeBrandingAssets(content, toolRoot, version) {
  const brandDir = join(toolRoot, BRAND_DIR);
  if (!existsSync(join(brandDir, 'manifest.json'))) return null;
  const { manifest, byPath } = readManifest(brandDir);
  const { pngs, ico, icns } = readProductIcons(brandDir, byPath);
  const assets = [
    ['app-icon.ico', ico],
    ['app-icon.icns', icns],
    ...Array.from(pngs, ([size, bytes]) => [`app-icon-${size}.png`, bytes]),
    ...BRAND_SVG_FILES.map(([name, source]) => [name, verifyAsset(brandDir, byPath, source).bytes]),
  ];

  const brandingDir = join(content, 'branding');
  mkdirSync(brandingDir, { recursive: true });
  const files = [];
  for (const [name, bytes] of assets) {
    writeFileSync(join(brandingDir, name), bytes);
    files.push(`branding/${name}`);
  }
  writeFileSync(join(brandingDir, 'app-identity.json'), `${JSON.stringify(
    { schema: 'heluo-app-identity/1', ...APP_IDENTITY, version, brandManifest: manifest.version ?? null },
    null,
    2,
  )}\n`);
  files.push('branding/app-identity.json');
  return { manifestVersion: manifest.version ?? null, identity: { ...APP_IDENTITY }, files };
}

/** 包内说明面向管理员：员工安装桌面安装包，不运行本目录里的任何脚本。 */
const packageGuide = () => `# ${APP_IDENTITY.displayName} 企业资产包说明

本目录是统一构建产出的企业资产包，是 ${APP_IDENTITY.displayName} 桌面安装包（Windows 安装包与解压即用包、macOS 安装包、银河麒麟 deb）的构建来源。
员工取得并安装对应平台的桌面安装包；应用首次启动时自行完成企业插件安装，不需要本目录。

## 包内内容

- \`enterprise-plugin/\`：企业底座插件与配置，随桌面安装包交付。
- \`engineering-plugin/\`（如有）：可选的研发套件。
- \`installer/\`：桌面应用首启与维护时调用的安装器和命令行登记模块，由应用自己使用。
- \`branding/\`：桌面安装包使用的应用标识与平台图标。

核对完整性时在本目录执行 \`sha256sum -c SHA256SUMS\`。

## 管理员维护

应用独占 \`heluo-desktop\` profile，不读写其他 profile。需要撤销命令行登记，或在替换应用前保留旧插件归档时，
完全退出 ${APP_IDENTITY.displayName} 后在本目录执行：

    node installer/init-enterprise-plugin.mjs --unregister-cli --profile heluo-desktop --json
    node installer/init-enterprise-plugin.mjs --prepare-desktop-rollback --profile heluo-desktop --maintenance --json

撤销登记不卸载受管底座。使用自定义 DSH_HOME 时，两条命令须使用同一个 DSH_HOME。

## 常见问题

- 页面提示「凭据存储不可用」：核对 Host 使用的 SQLite 目录、磁盘空间与权限，以及同级 <目录>.keys/keyring.json 是否可用。
  Linux 优先使用绝对路径 $XDG_DATA_HOME/HeluoForge，否则使用 ~/.local/share/HeluoForge。Windows 默认为 %LOCALAPPDATA%\\HeluoForge，macOS 为 ~/Library/Application Support/HeluoForge。
- 启用企业内网 HTTP 时，对应请求会明文传输凭据。机密 IAM 请求可能携带客户端密钥与令牌，网关请求可能携带个人 Key。

## 不要做

- 不要把本目录内的插件重新打包、改名或修改配置。
- 不要把个人 Key、token 写入任何文件或发给他人。
`;

const DELIVERED_SECRET_PLUGIN = /^@heluo\/forge-[a-z][a-z0-9-]*$/u;
const DELIVERED_SECRET_NAMESPACE = /^[a-z][A-Za-z0-9]*$/u;
const DELIVERED_SECRET_FIELD = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/u;
const DELIVERED_SECRET_MAX_BYTES = 16 * 1024;

/**
 * The secrets a delivery carries: each as the manifest entry it is listed under, its
 * plaintext and the `<namespace>.<field>` name it is reported under. The IAM client secret
 * comes from the configuration with its binding; `input.secrets` names every other one by
 * owning plugin, namespace and field. A reference is `<namespace>_<field>` and a file
 * `<namespace>-<field>.txt` (CORP-DSH-ARCH-009 §7.3). A problem is named by key, never by value.
 */
export function deliveredSecrets(config, input) {
  const secrets = [];
  if (config.secret !== undefined) {
    secrets.push({
      name: 'iam.clientSecret',
      entry: {
        plugin: IAM_SECRET_PLUGIN, namespace: 'iam', ref: config.iam.clientSecretRef, file: 'iam-client-secret.txt', cipher: CLIENT_SECRET_CIPHER,
        binding: {
          discoveryUrl: config.iam.discoveryUrl ?? null,
          issuer: config.iam.issuer ?? null,
          clientId: config.iam.clientId ?? null,
          clientAuthMethod: config.iam.clientAuthMethod ?? null,
          clientSecretRef: config.iam.clientSecretRef ?? null,
          previousIssuers: Array.isArray(input.previousIssuers) ? input.previousIssuers : [],
        },
      },
      plaintext: Buffer.from(config.secret.clientSecret, 'utf8'),
    });
  }
  const delivered = input.secrets ?? [];
  if (!Array.isArray(delivered)) fail('CONFIG_INVALID', 'secrets must be a list');
  for (const item of delivered) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      fail('CONFIG_INVALID', 'a delivered secret must name its owning plugin, namespace and field');
    }
    const { plugin, namespace, field, value } = item;
    const name = `${String(namespace)}.${String(field)}`;
    if (!DELIVERED_SECRET_PLUGIN.test(plugin ?? '') || plugin === IAM_SECRET_PLUGIN
      || !DELIVERED_SECRET_NAMESPACE.test(namespace ?? '') || !DELIVERED_SECRET_FIELD.test(field ?? '')) {
      fail('CONFIG_INVALID', `a delivered secret must name its owning plugin, namespace and field (${name})`);
    }
    if (secrets.some((secret) => secret.name === name)) fail('CONFIG_INVALID', `secret ${name} is delivered twice`);
    if (typeof value !== 'string' || value.length === 0) fail('CONFIG_INVALID', `secret ${name} is empty`);
    // What the store refuses at install time is refused here, where it costs no build:
    // a value that cannot make a lossless UTF-8 round trip would not be stored as given.
    if (!value.isWellFormed()) fail('CONFIG_INVALID', `secret ${name} is not well-formed UTF-8 text`);
    if (Buffer.byteLength(value, 'utf8') > DELIVERED_SECRET_MAX_BYTES) fail('CONFIG_INVALID', `secret ${name} is too large`);
    secrets.push({
      name,
      entry: { plugin, namespace, ref: credentialRefOf(namespace, field), file: deliveredSecretFileOf(namespace, field), cipher: CLIENT_SECRET_CIPHER },
      plaintext: Buffer.from(value, 'utf8'),
    });
  }
  return secrets;
}

/**
 * The build's own check: no plaintext secret is anywhere in what it is about to package —
 * not in a configuration file, not in a patch, not inside a tarball. The encrypted delivery
 * files hold ciphertext and are skipped; everything else is searched as it is, and a
 * tarball again entry by entry.
 */
export function assertNoSecretValues({ content, secrets, listTarballEntries }) {
  const values = secrets.map(({ name, plaintext }) => ({ name, bytes: plaintext }));
  if (values.length === 0) return;
  const contains = (bytes, value) => bytes.includes(value.bytes);
  const walk = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!entry.isFile()) continue;
      const relativePath = relative(content, path).split(sep).join('/');
      if (relativePath.startsWith(`${SECRETS_DIRECTORY}/`)) continue;
      const bytes = readFileSync(path);
      for (const value of values) {
        if (contains(bytes, value)) fail('SECRET_EXPOSED', `the value of ${value.name} appears in ${relativePath}`);
      }
      if (!relativePath.endsWith('.tgz')) continue;
      for (const { path: inner, content: body } of listTarballEntries(path)) {
        for (const value of values) {
          if (contains(body, value)) fail('SECRET_EXPOSED', `the value of ${value.name} appears inside ${relativePath} (${inner})`);
        }
      }
    }
  };
  walk(content);
}

/**
 * 员工包里不属于 IAM 客户端密钥的各条密钥（CORP-DSH-ARCH-009 §7.3）：去向与清理。
 * 安装说明在两种情况下写到它们：IAM 客户端密钥也在包里，或只有它们在包里。
 */
function deliveredSecretsNote(subject) {
  return `${subject}在 ${SECRETS_DIRECTORY}/ 下，各占一个加密文件。安装脚本把它们逐个写进本机凭据库，成功后删除对应文件；任何一条失败都保留文件并以 SECRET_PROVISION_FAILED 结束。`;
}

/**
 * 内嵌客户端密钥时追加到包内说明末尾的章节（未内嵌时整篇不含此段）。
 * `manifest` 是员工包的密钥清单形态；`others` 说包里是否还有别的密钥；
 * `method` 是本包登记的客户端认证方法。
 */
function embeddedSecretNote({ manifest, others, method }) {
  const file = manifest ? `${SECRETS_DIRECTORY}/iam-client-secret.txt` : 'enterprise-plugin/iam-client-secret.txt';
  const binding = manifest ? `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}（密钥清单）` : 'client-secret.json';
  const more = manifest && others ? `\n\n${deliveredSecretsNote('本包的其余密钥也')}` : '';
  const removed = manifest ? '已删除的密钥文件' : '该文件';
  return `

## 关于本包内嵌的 IAM 客户端密钥

本交付包携带企业 IAM 客户端的密钥（${file}，权限 0600，加密），
应用首次启动时，安装器会在插件装好之后：

1. 读取企业 IAM 的 Discovery 文档，取其中声明的 issuer（不用包内写死的第二个 issuer）；
2. 在内存中解密，执行 client-secret set，把密钥写进本机 Host 凭据库，绑定 issuer / clientId / 认证方式 / 引用名；
3. 成功后删除 ${file}，失败则保留文件并以
   IAM_CLIENT_SECRET_PROVISION_FAILED 结束，不会留下“装好了但登录不了”的假成功。
   受管安装的 Linux DEB 无权改动安装目录，封装文件在预置后保留在原处，由系统包继续管理。

因此员工不需要执行任何与密钥有关的命令：预置由应用首启完成。${more}

### 换过 IAM 环境时

凭据库要求同一引用（ref）的 issuer / clientId / 认证方式逐字一致。机器上装过旧交付、
已经预置过旧 issuer 时，set 会被拒绝（退出码 4，底层 IAM_CLIENT_SECRET_BINDING_MISMATCH）。
本包在 ${binding}里带了 previousIssuers（制包时用 --previous-issuer 写入的历史
issuer），安装器会自动逐个尝试 client-secret replace 把绑定更正到本次 issuer，并打印
\`原先绑定 … 已更正为 …\`；候选都不匹配时才报 IAM_CLIENT_SECRET_BINDING_CONFLICT，
并给出可手工执行的 replace 命令。

### 预置未完成时

封装文件保留在安装目录。连接企业网络后，在该机器的应用首启页重试，由应用完成预置。

只有应用无法完成时才手工预置。client-secret set 从标准输入读取密钥的原始字节；安装目录里的
${file} 是加密封装，不能直接重定向给该命令：写入的会是封装文本，命令报告成功，登录却失败。
请从获准的凭据渠道取得密钥原文，保存为仅管理员可读的临时文件，经标准输入提供：

\`\`\`sh
node "$DSH_HOME/profiles/heluo-desktop/node_modules/@heluo/forge-enterprise-bundle/node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs" \
  client-secret set --issuer <Discovery 文档里的 issuer> --client-id <本包 clientId> \
  --method ${method} --ref <本包 clientSecretRef> < "$RAW_SECRET_FILE"
\`\`\`

\`RAW_SECRET_FILE\` 指向该临时文件。不要交互输入或回显密钥，不要把密钥放进参数或环境变量；预置后删除临时文件。

可写安装目录中，预置完成后封装文件已删除，\`shasum -a 256 -c SHA256SUMS\` 会因${removed}报失败，
这是预期的；其余文件必须全部 OK。受管安装的 Linux DEB 保留封装文件，校验清单里对应的一行仍然通过。

安全边界：封装的解密材料随安装器分发，能读取安装目录的人可以还原密钥；它防的是包被解包或
转发后的直接读取，不是对持包人的保密。分发、拷贝、终端日志与备份都应把它当作密钥对待；本机凭据库同样无法阻止同账号进程读取（见凭据存储说明）。
`;
}
/**
 * Build the delivery directory and zip.
 *
 * @param {{publicPath: string, publicSha256: string, configPath?: string,
 *   config?: ReturnType<typeof import('./lib/private-bundle.mjs').buildConfig>, version: string,
 *   output: string, toolRoot?: string, dryRun?: boolean, confirm?: string, zipCommand?: string,
 *   iamConfigCarrier?: 'patch' | 'unified-file', secretsCarrier?: 'binding-file' | 'manifest',
 *   secrets?: Array<{plugin: string, namespace: string, field: string, value: string}>,
 *   coremail?: ReturnType<typeof coremailReleaseOf>,
 *   warn?: (message: string) => void}} input
 *   `secretsCarrier` is where the IAM client secret's binding travels: `binding-file` (the
 *   default) or `manifest` (the employee build, CORP-DSH-ARCH-009 §7.3). `secrets`
 *   are the secrets other than the IAM client's; they travel only with `manifest`.
 *   `zipCommand` 仅供测试注入（默认当前平台的原生归档器，POSIX 为 `zip`）：打包失败必须什么也不发布。
 *   `warn` 仅供测试注入（默认写 stderr）：清理时跳过别人的产物必须告警，不能静默。
 */
export function buildDelivery(input) {
  const publicPath = resolve(input.publicPath);
  if (!existsSync(publicPath)) fail('PUBLIC_MISSING', `public tarball not found: ${publicPath}`);
  const publicInfo = inspectPublicTarball(publicPath);
  if (publicInfo.problems.length > 0) {
    fail('PUBLIC_UNSAFE', `public input failed preflight:\n- ${publicInfo.problems.join('\n- ')}`);
  }
  if (publicInfo.sha256 !== input.publicSha256.toLowerCase()) {
    fail('PUBLIC_DIGEST_MISMATCH', `public tarball digest ${publicInfo.sha256} does not match ${input.publicSha256}`);
  }
  const toolRoot = resolve(input.toolRoot ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
  const installerFiles = installerSources(toolRoot);
  const previousIssuers = Array.isArray(input.previousIssuers) ? input.previousIssuers : [];
  const config = resolveBundleConfig({
    config: input.config,
    configPath: input.configPath,
    allowSecret: input.embedClientSecret === true,
  });
  // 密钥在打包时加密写入交付目录、不进 tgz（插件拒收内联密钥）：安装器装完后在内存中
  // 解密并写入目标机凭据库，然后按交付形态清理或保留。
  // 员工构建写密钥清单：`secrets/` 下每个密钥一个加密文件，清单逐条列出，IAM 客户端
  // 密钥的绑定字段也在清单里。未指定时沿用 tarball 旁的绑定文件（#901）。
  // 演练也走这段校验：演练通过而正式打包才被拒，说明预览没有说出全部条件。
  const secretsCarrier = input.secretsCarrier ?? 'binding-file';
  if (!['binding-file', 'manifest'].includes(secretsCarrier)) fail('CONFIG_INVALID', `unknown secrets carrier "${String(secretsCarrier)}"`);
  if (secretsCarrier !== 'manifest' && (input.secrets ?? []).length > 0) {
    fail('CONFIG_INVALID', 'secrets other than the IAM client secret travel only in the secrets manifest');
  }
  const secrets = deliveredSecrets(config, input);
  // `secretEmbedded` and `deliveredSecrets` say what the package carries, by name.
  // (The sidecar's own `config.embeddedSecrets` is another list: the secrets inlined
  // in the tarball, which only the Nacos insert ever had.)
  const secretEmbedded = secrets.length > 0;
  const delivered = secrets.map(({ name }) => name);
  const coremail = coremailReleaseOf(input.coremail);
  const digest = planDigest({
    publicSha256: publicInfo.sha256,
    version: input.version,
    config,
    platforms: SUPPORTED_PLATFORMS,
    coremail,
  });
  const output = resolve(input.output);
  assertOutsideRepo(output, toolRoot, 'output');

  if (!input.dryRun) {
    if (input.confirm === undefined || input.confirm.length < 8 || !digest.startsWith(input.confirm)) {
      fail('CONFIRM_MISMATCH', `confirmation must match the plan digest ${digest}; nothing was written`);
    }
  }
  const plan = {
    public: { path: publicPath, sha256: publicInfo.sha256, version: publicInfo.version, files: publicInfo.files },
    version: input.version,
    output,
    archive: `${output}.zip`,
    configKeys: config.keys,
    configValues: 'redacted',
    clientSecretEmbedded: config.secret !== undefined,
    loginReady: isLoginConfigured(config.iam),
    gatewayConfigured: Boolean(config.iam.managedModels && config.iam.defaultProvider),
    embeddedSecrets: [],
    revocationConfigured: Boolean(config.iam.revocationEndpoint),
    discovery: input.discovery ?? { checked: false, reason: 'not-run' },
    platforms: [...SUPPORTED_PLATFORMS],
    ...(coremail ? { coremail } : {}),
    planDigest: digest,
  };
  if (input.dryRun) return { plan, digest, written: false };

  if (existsSync(output)) {
    if (readdirSync(output).length > 0) fail('OUTPUT_EXISTS', `output directory is not empty: ${output}`);
  }
  const archive = `${output}.zip`;
  if (existsSync(archive)) fail('OUTPUT_EXISTS', `archive already exists: ${archive}`);

  const parent = dirname(output);
  const staging = join(parent, `.release-delivery-${process.pid}-${Date.now().toString(36)}`);
  // 暂存目录里先放一个以最终目录名命名的内容根，zip 的内层路径才是 <output>/…。
  const content = join(staging, basename(output));
  const partialArchive = join(staging, 'archive.zip');
  // 未注入时保持 undefined：由 zipDirectory 选当前平台的原生归档器。
  const zipCommand = input.zipCommand;
  const warn = input.warn ?? ((message) => process.stderr.write(`${message}\n`));
  const hadOutput = existsSync(output);
  // 占位文件里写本次运行的唯一标记：清理与「被别人换掉」的判定都按内容做，不按 inode。
  const claimText = `reserved by release-delivery while packaging (run ${process.pid}-${Date.now().toString(36)}); safe to delete if no build is running\n`;
  let archiveSha256;
  let published = false;
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  try {
    // 预留最终 zip 路径：独占创建（wx）让并发打包者在这里显式失败，而不是各自发布完再靠
    // finally 互相删除。占位文件本身就是「本次运行创建」的第一个登记项。
    try {
      closeSync(openSync(archive, 'wx', 0o600));
    } catch (error) {
      if (error.code === 'EEXIST') {
        fail('OUTPUT_EXISTS', `archive appeared while packaging: ${archive}; nothing was published`);
      }
      throw error;
    }
    // 占位文件里写明来历：进程被强杀时会留下它，操作者要能判断它可删。
    writeFileSync(archive, claimText);
    mkdirSync(content, { recursive: true });
    const pluginDir = join(content, 'enterprise-plugin');
    mkdirSync(pluginDir, { recursive: true });
    const made = makePrivateBundle({
      publicPath,
      expectedSha256: publicInfo.sha256,
      config,
      version: input.version,
      output: pluginDir,
      repoRoot: toolRoot,
      ...(input.requireVersionChange === undefined ? {} : { requireVersionChange: input.requireVersionChange }),
      ...(input.iamConfigCarrier === undefined ? {} : { iamConfigCarrier: input.iamConfigCarrier }),
      coremail,
    });
    const verified = verifyBundle(made.tarball, { manifestPath: join(pluginDir, 'bundle-manifest.json') });
    if (!verified.ok) {
      fail('VERIFY_FAILED', `private artifact failed verification:\n- ${verified.errors.join('\n- ')}`);
    }

    let clientSecretFile = null;
    const clientSecretMethod = config.secret === undefined ? null : config.iam.clientAuthMethod;
    if (secretsCarrier === 'manifest' && secretEmbedded) {
      const directory = join(content, SECRETS_DIRECTORY);
      mkdirSync(directory, { recursive: true });
      const manifest = { schema: SECRETS_DELIVERY_SCHEMA, secrets: [] };
      for (const { entry, plaintext } of secrets) {
        const sealed = encryptDeliverySecret(plaintext, entry);
        const path = join(directory, entry.file);
        writeFileSync(path, sealed, { mode: 0o600 });
        chmodSync(path, 0o600);
        manifest.secrets.push({ ...entry, sha256: sha256(sealed), bytes: sealed.length });
      }
      // 清单只有引用名、文件名、摘要与绑定信息，没有密钥：它是普通的包内文件，与统一
      // 配置文件一样，让运行安装器的账号之外的账号也读得到。
      writeFileSync(join(directory, SECRETS_DELIVERY_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
      clientSecretFile = config.secret === undefined ? null : secrets.find(({ entry }) => entry.plugin === IAM_SECRET_PLUGIN).entry.file;
    } else if (config.secret !== undefined) {
      clientSecretFile = 'iam-client-secret.txt';
      const binding = {
        schema: CLIENT_SECRET_ENCRYPTED_SCHEMA,
        cipher: CLIENT_SECRET_CIPHER,
        file: clientSecretFile,
        discoveryUrl: config.iam.discoveryUrl ?? null,
        issuer: config.iam.issuer ?? null,
        clientId: config.iam.clientId ?? null,
        clientAuthMethod: clientSecretMethod ?? null,
        clientSecretRef: config.iam.clientSecretRef ?? null,
        previousIssuers: previousIssuers.length === 0 ? [] : previousIssuers,
      };
      const secretBytes = encryptClientSecretEnvelope(Buffer.from(config.secret.clientSecret, 'utf8'), binding);
      const secretPath = join(pluginDir, clientSecretFile);
      writeFileSync(secretPath, secretBytes, { mode: 0o600 });
      chmodSync(secretPath, 0o600);
      const bindingPath = join(pluginDir, 'client-secret.json');
      writeFileSync(bindingPath, `${JSON.stringify({
        schema: binding.schema,
        cipher: binding.cipher,
        file: binding.file,
        sha256: sha256(secretBytes),
        bytes: secretBytes.length,
        discoveryUrl: binding.discoveryUrl,
        issuer: binding.issuer,
        clientId: binding.clientId,
        clientAuthMethod: binding.clientAuthMethod,
        clientSecretRef: binding.clientSecretRef,
        previousIssuers: binding.previousIssuers,
      }, null, 2)}\n`, { mode: 0o600 });
      chmodSync(bindingPath, 0o600);
    }

    const installerDir = join(content, 'installer');
    mkdirSync(installerDir, { recursive: true });
    for (const { source, name } of installerFiles) cpSync(source, join(installerDir, name));
    const branding = writeBrandingAssets(content, toolRoot, input.version);
    // 内嵌密钥的包多一节密钥说明；未内嵌时整篇不含该节。
    let guide = packageGuide();
    if (coremail) {
      guide = `${guide}\n## Coremail 目标说明\n\n本包的 Coremail 目标为 \x60${coremail.target}\x60，使用与目标架构一致的 Node.js 24 LTS。企业将 Coremail 信任材料单独配发到当前用户 DSH 数据目录下的 \x60trust/coremail/\x60，桌面应用启动后会在后台检查并准备 Coremail。\n`;
    }
    if (clientSecretFile !== null) {
      guide = `${guide}${embeddedSecretNote({ manifest: secretsCarrier === 'manifest', others: secrets.length > 1, method: clientSecretMethod })}`;
    } else if (secretEmbedded) {
      guide = `${guide}\n\n## 关于本包内嵌的密钥\n\n${deliveredSecretsNote('本包的密钥')}员工不需要执行任何与密钥有关的命令。\n`;
    }
    writeFileSync(join(content, 'INSTALL.md'), guide);

    const files = [];
    const walk = (directory) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (entry.isFile()) files.push(relative(content, path).split(sep).join('/'));
      }
    };
    walk(content);
    writeFileSync(join(content, 'SHA256SUMS'), sumsOf(content, files));

    // 交付物齐了才打包；zip 缺失或失败时不留半成品目录，重跑不会被 OUTPUT_EXISTS 挡住。
    try {
      zipDirectory({ staging, name: basename(output), archive: partialArchive, zipCommand });
    } catch (error) {
      const reason = typeof error?.code === 'string' ? error.code : (error?.message ?? 'UNKNOWN');
      fail('ARCHIVE_FAILED', `zip failed (${reason}) while packaging ${basename(output)} with ${zipCommand ?? 'the platform archiver'}; nothing was published`);
    }
    if (!existsSync(partialArchive)) fail('ARCHIVE_FAILED', `zip did not write ${partialArchive}; nothing was published`);
    const archiveDigest = sha256(readFileSync(partialArchive));
    archiveSha256 = archiveDigest;

    // 发布：先放 zip 再放目录；两步都成功才算完成。
    // 替换前确认路径上仍是本进程那份占位文件：被别人换掉的就绝不覆盖。
    if (readTextOf(archive) !== claimText) {
      fail('OUTPUT_EXISTS', `archive was replaced by another process while packaging: ${archive}; nothing was published`);
    }
    renameSync(partialArchive, archive);
    try {
      if (hadOutput) rmdirSync(output);
      renameSync(content, output);
    } catch (error) {
      // 最终目录在打包期间被别人发布出来：显式失败并把发布权留给先到者，不删任何东西。
      if (existsSync(output)) {
        fail('OUTPUT_EXISTS', `output directory appeared while packaging: ${output}; nothing was published`);
      }
      throw error;
    }
    published = true;

    return {
      plan,
      digest,
      written: true,
      output,
      archive,
      archiveSha256: archiveDigest,
      privateTarball: join(output, 'enterprise-plugin', basename(made.tarball)),
      privateSha256: made.sha256,
      privateVersion: made.version,
      configKeys: made.configKeys,
      clientSecretEmbedded: made.clientSecretEmbedded,
      secretEmbedded,
      deliveredSecrets: delivered,
      ...(made.coremail ? { coremail: made.coremail } : {}),
      verified: verified.ok,
      branding,
    };
  } finally {
    rmSync(staging, { recursive: true, force: true });
    if (!published) {
      // 只清理确定属于自己的产物：内容对不上说明已被别人替换，保留并告警。
      // 最终目录从不由本运行创建（只有发布的 rename 才会产生），所以这里绝不碰它；
      // 用户原有的空目录按原样恢复。
      removeOwnArchive(archive, claimText, archiveSha256, warn);
      if (hadOutput && !existsSync(output)) mkdirSync(output, { recursive: true, mode: 0o700 });
    }
  }
}
