#!/usr/bin/env node
/**
 * 企业插件安装器（issue #222 · req-17）：桌面应用首启与维护时调用。
 *
 * 交付单元是「官方 DSH 宿主（随桌面应用）+ 企业私版插件 .tgz + 本脚本」，因此本文件**单文件自包含**：
 * 只依赖 `node:` 内置模块，不 import 仓库内任何模块，也不依赖源码工作区结构。
 *
 * 目标 profile 只有桌面应用独占的 `heluo-desktop`：应用首次启动时经 `runInit` 装入企业底座，
 * 管理员按需执行 `--unregister-cli` 与 `--prepare-desktop-rollback`。本机 Web 版与员工包启动器
 * 自装方式已退役（issue #826）：本脚本不接受其他 profile，也不安装官方宿主。
 *
 * 包操作一律走调用方指定的官方 CLI（execFile、shell:false、固定 argv），安装后记录 tgz 摘要和实际
 * 已安装目录摘要。同版本重跑不改包及安装证据。缺失的 profile 只经官方 web 模板创建，
 * 不替换已有目录；脚本不启动或重启宿主、不改用户补丁和 profile 清单。旧交付保留既有的
 * --reinstall-on-store-mismatch 修复行为；底座 v1 不清空 node_modules。若交付声明内嵌
 * IAM 客户端密钥，在包和配置核验后才经插件 CLI 预置。
 *
 * 底座 v1 验证归档、实际锁定宿主、目标 profile 的有效配置和制品证据。受管替换使用
 * 原位安装：管理员先停宿主，提供 --maintenance，保留旧记录对应的原 tgz；失败恢复旧组合，
 * 恢复未确认时保留维护锁。旧交付不获得 v1 受管证据。运行挂载始终为 mounted=unknown。
 *
 * 归属：docs/teamflow/20261110-r17-dsh-lite-integration/TECH-CHANGE.md §3.2。
 *
 * 用法：
 *   node scripts/init-enterprise-plugin.mjs --release <交付目录> --profile heluo-desktop --dsh <path>
 *     [--sha256 <hex>] [--dry-run] [--json]
 */
import { execFile, spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { accessSync, chmodSync, closeSync, constants, existsSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { readFile, readlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';

/** 本插件在 profile 中的包名；与私版清单、补丁层同源。 */
export const ENTRY_PACKAGE = '@heluo/forge-enterprise-bundle';

/** DSH 随附的原生插件市场组合包；它没有 profile 依赖，启用即在 dsh.profile.bundles 里选它。 */
export const PLUGIN_MARKET_BUNDLE = '@deepseek-ai/dsh-experimental-plugin-market-bundle';

/** 研发扩展插件在 profile 中的包名；与公开仓 bundle-manifest 同源。 */
export const ENGINEERING_PACKAGE = '@heluo/forge-engineering-bundle';
const EGM_PACKAGE = '@heluo/forge-plugin-egm';
const PPT_REPORT_PACKAGE = '@heluo/forge-plugin-ppt-report';
const DEVOPS_PACKAGE = '@heluo/forge-plugin-devops';
const GITEE_PACKAGE = '@heluo/forge-plugin-gitee';
const XIAOYUAN_PACKAGE = '@heluo/forge-plugin-xiaoyuan';
const MAIL_PACKAGE = '@heluo/forge-plugin-mail';
const LEGACY_MAIL_CONFLICT_BUNDLES = new Set(['dsh-coremail', '@heluo/dsh-coremail']);
const LEGACY_MAIL_CONFLICT_IDS = new Set(['dsh-mail', 'include:dsh-mail']);
const ENGINEERING_MEMBERS = [DEVOPS_PACKAGE, GITEE_PACKAGE];
/**
 * 成员包在 profile 依赖里的写法：链接到套件归档自带的同名副本。裸包名由解析器解析，
 * link 依赖让该解析固定落在套件副本上；成员因此既能按包身份装载，又不会被他处的同名
 * 直装包顶替。链接只登记在 optionalDependencies：DSH 的插件清单把 dependencies 当作
 * 已安装插件展示，写进 dependencies 会让两个成员在「已安装插件」里重复出现，并显示为
 * 未启用的独立插件。套件被卸载后链接悬空，由就绪门禁拒绝而不是悄悄改用别的副本。
 */
export const SUITE_MEMBER_LINKS = Object.freeze(Object.fromEntries(ENGINEERING_MEMBERS
  .map((member) => [member, `link:./node_modules/${ENGINEERING_PACKAGE}/node_modules/${member}`])));
const PRIVATE_FOUNDATION_MEMBERS = ['@heluo/forge-core-iam', '@heluo/forge-core-policy', '@heluo/forge-core-credentials-keychain', '@heluo/forge-core-brand'];
export const FOUNDATION_CONTRACT_VERSION = 1;
const FOUNDATION_ROWS = new Map([
  ['heluo-enterprise-base', ENTRY_PACKAGE],
  ['heluo-iam', '@heluo/forge-core-iam'],
  ['heluo-policy', '@heluo/forge-core-policy'],
  ['heluo-credentials-keychain', '@heluo/forge-core-credentials-keychain'],
]);
// Same O3 IDs as forge-enterprise/reflow. This installer is copied on its own.
const OFFICIAL_ROWS = [
  'deepseek-account', 'ui-settings-account', 'llm-deepseek-account', 'llm-deepseek',
  'llm-pi-ai', 'ui-settings-models', 'credentials',
];

/** 研发扩展包目录内的清单文件名；与 `scripts/lib/bundle-manifest.mjs` 同源。 */
export const BUNDLE_MANIFEST_FILE = 'bundle-manifest.json';

/**
 * 唯一受支持的目标 profile：桌面应用独占的 `heluo-desktop`。应用首次启动时创建并持有它；
 * 本脚本不读写其他 profile，官方 `desktop`、`web` 与任何自定义名都不接受。
 */
export const DESKTOP_PROFILE = 'heluo-desktop';

/**
 * 官方宿主的确认基线版本。
 *
 * 交付包离开仓库运行，读不到 `.dsh-version`，只能写成字面量；该字面量必须与仓库根
 * `.dsh-version` 的确认基线一致（`scripts/dsh-version.mjs check` 会断言，升级基线须同步）。
 * 本脚本用它核验交付声明的锁定宿主，不负责安装宿主。
 */
export const DEFAULT_HOST_VERSION = '0.4.0-rc.2';

/** 私版交付 sidecar 的 schema；与 `scripts/lib/private-bundle.mjs` 同源。 */
export const RELEASE_SCHEMA = 'heluo-private-release/1';

/** 私版交付 sidecar 文件名；制作器写在交付目录顶层，tgz 内另嵌 `heluo-private-release.json`。 */
export const METADATA_FILE = 'private-release.json';

/** 交付目录内可选的内嵌客户端密钥描述文件（员工包构建在配置含密钥时写入）。 */
export const CLIENT_SECRET_BINDING_FILE = 'client-secret.json';
/** 内嵌密钥绑定文件的 schema；与 `lib/delivery.mjs` 写出的内容同源。 */
export const CLIENT_SECRET_SCHEMA = 'heluo-client-secret/1';
export const CLIENT_SECRET_ENCRYPTED_SCHEMA = 'heluo-client-secret/2';
export const CLIENT_SECRET_CIPHER = 'aes-256-gcm';
const CLIENT_SECRET_ENVELOPE_VERSION = 2;
const EMBEDDED_DELIVERY_KEY_MATERIAL = Buffer.from(
  '68656c756f2d666f7267652d636c69656e742d7365637265742d64656c69766572792d7632',
  'hex',
);
/**
 * 员工包根目录的密钥清单（CORP-DSH-ARCH-009 §7.3）：包里每个密钥一条，IAM 客户端密钥的
 * 绑定字段也在这里。清单与密钥文件都在 `secrets/` 下；本脚本随包单独交付，结构与文件名
 * 在这里声明，构建脚本、桌面壳与站点构建各有一份，由仓库的契约用例核对一致。
 */
export const SECRETS_DIRECTORY = 'secrets';
export const SECRETS_DELIVERY_FILE = 'secrets-delivery.json';
export const SECRETS_DELIVERY_SCHEMA = 'heluo-secrets-delivery/1';
/** 清单里哪一条是 IAM 客户端密钥：按所属扩展包识别。 */
export const IAM_SECRET_PLUGIN = '@heluo/forge-core-iam';
/**
 * 已安装插件 CLI 写入交付密钥的内部入口，与该 CLI 自己声明的 `DELIVER_SECRET_ARG` 是同一个参数
 * （`packages/forge-core-iam/bin/heluo-forge.mjs`）。安装器随包单独分发，引不到那个模块，
 * 所以在契约用例里与真实的 CLI 对上。
 */
const DELIVER_SECRET_ARG = '--deliver-secret';
const DELIVER_SECRETS_ARG = '--deliver-secrets';
const DELIVERY_SECRET_FILE = /^[a-z0-9][a-z0-9.-]*\.txt$/u;
const DELIVERY_SECRET_REF = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const DELIVERY_SECRET_PLUGIN = /^@heluo\/forge-[a-z][a-z0-9-]*$/u;
const DELIVERY_SECRET_MAX_BYTES = 64 * 1024;
/** Discovery 文档的超时：企业内网 IAM 通常很快，超过 20 秒视为不可达。 */
export const DISCOVERY_TIMEOUT_MS = 20_000;
/** 预置客户端密钥的子进程超时；写本机凭据库只是本地操作。 */
export const PROVISION_TIMEOUT_MS = 60_000;

/** pnpm 安装依赖可能较慢，安装步骤超时给足；核验是只读组合，无需那么久。 */
export const INSTALL_TIMEOUT_MS = 300_000;
export const VERIFY_TIMEOUT_MS = 120_000;
/** npm 全局安装可能拉取整棵依赖树，给更长的超时。 */
export const NPM_INSTALL_TIMEOUT_MS = 600_000;

/**
 * 研发套件运行所需的企业 CLI 工具链。安装器把它们作为 profile 的**普通依赖**安装，
 * 不写进 `@heluo/forge-engineering-bundle` 的 bundle 依赖：插件的 tarball 自包含（dependencies
 * 必须 bundled 且精确版本），而这些包是独立原生进程，需要 postinstall 与 latest 升级。
 *
 * 名称与契约 `docs/contracts/engineering-cli-toolchain.md` 同源。
 */
export const CLI_TOOLCHAIN = Object.freeze([
  // `markers` 是 `--version` 输出里可证明“这是企业 CLI”的身份标记；PATH 上的同名外部工具
  // （例如 GitHub CLI `gh version 2.106.0`）不含这些标记，不得被当作 `@cli-tools/*` 复用。
  // `minVersion` 是契约已取证的版本下限；更旧的入口不按就绪复用（iam 尚无取证版本）。
  Object.freeze({ packageName: '@cli-tools/iam', tool: 'iam', envKey: null, markers: Object.freeze(['@cli-tools/iam', 'iam-cli']), minVersion: null }),
  Object.freeze({ packageName: '@cli-tools/dop', tool: 'dop', envKey: 'FORGE_DEVOPS_DOP_BIN', markers: Object.freeze(['@cli-tools/dop', 'dop-cli']), minVersion: '1.0.4' }),
  Object.freeze({ packageName: '@cli-tools/gh', tool: 'gh', envKey: null, markers: Object.freeze(['@cli-tools/gh', 'gitee-cli']), minVersion: '1.0.6' }),
]);

/** @deprecated 研发 CLI 已迁移至 forgeEnterpriseBase.deps（<DSH_HOME>/runtime-deps/）统一托管；保留导出仅作历史兼容。 */
export const CLI_TOOLCHAIN_RECORD_FILE = '.heluo-cli-toolchain.json';
/** @deprecated 研发 CLI 已迁移至 runtime-deps 统一托管；保留导出仅作历史兼容。 */
export const CLI_PROBE_TIMEOUT_MS = 10_000;

const SHA256 = /^[0-9a-f]{64}$/u;

/** `--pnpm-from-host` 的回显：工具来源写进结论，读日志的人才知道没有查过 PATH。 */
export const PNPM_FROM_HOST_LINE = '工具：pnpm 由宿主提供（--pnpm-from-host），不在 PATH 查找，也不补装';

/**
 * pnpm 在「node_modules 由另一个 store 链接」时拒绝继续安装所用的错误码。
 * 触发条件是 store 目录不同，与 pnpm 版本无关：同一个 profile 被两个 pnpm 写过就会遇到。
 */
export const STORE_MISMATCH_CODE = 'ERR_PNPM_UNEXPECTED_STORE';

/** `--reinstall-on-store-mismatch` 的回显：修复是否获准写进结论，读日志的人才知道 node_modules 可能被清空。 */
export const REINSTALL_LINE = '修复：pnpm 报 store 不一致时，清空目标 profile 的 node_modules 后重试一次（--reinstall-on-store-mismatch）';

/** `--pnpm-store` 的回显：预检的依据写进结论，读日志的人才知道 store 是调用方声明、安装器比对的。 */
export const PNPM_STORE_LINE = '预检：--pnpm-store 由拥有该 pnpm 的调用方声明本次将用的 store，安装器在改动 profile 之前先比对';

/**
 * 本安装器理解的、面向调用方的可选参数。调用方（企业版桌面壳动态加载本模块）先读这份
 * 清单，再决定传哪些参数：清单里有的才传，清单外的一个都不传。早于本导出的安装器没有
 * 这份清单，但其中认识「随包 pnpm」与「修复授权」两个参数的版本导出了对应的回显行常量，
 * 调用方以它们作回退判据——由此，比调用方更旧的安装器得到的是「能力缺失」的准确结论，
 * 而不是「未知参数」。新增面向调用方的参数时同步本清单与调用方的探测。
 */
export const CAPABILITIES = Object.freeze(['pnpm-from-host', 'reinstall-on-store-mismatch', 'pnpm-store', 'engineering', 'maintenance', 'preserve-engineering-state', 'reinstall-without-rollback', 'restore-dsh-state', 'iam-cli-registration', 'login-path', 'defer-iam-discovery', 'defer-cli', 'split-cli-registration', 'defer-toolchain', 'runtime-patch', 'timings', 'desktop-xiaoyuan', 'extensions', 'network-zone', 'progress', 'toolchain-exec', 'startup-cli']);

export const USAGE = [
  '用法：node scripts/init-enterprise-plugin.mjs --release <交付目录> --profile heluo-desktop --dsh <path>',
  '        [--engineering <目录>] [--network-zone <dev|office>] [--sha256 <hex>] [--dry-run] [--json]',
  '        或 --unregister-cli --profile heluo-desktop [--registration-node <node>] [--json]',
  '        或 --prepare-desktop-rollback --profile heluo-desktop --maintenance [--json]',
  '        或 --restore-dsh-state <快照目录> --profile heluo-desktop --maintenance [--json]',
  '',
  '  --release <目录>   私版交付目录（须含 private-release.json 与同名 tgz）',
  '  --engineering <目录>',
  '                     可选，研发扩展目录（须含 bundle-manifest.json 与同名 tgz）',
  '  --profile <名>     只接受 heluo-desktop：桌面应用独占的 profile，缺失时从官方 web 模板创建。',
  '                     本机 Web 版与启动器自装已退役，web、desktop、auto 与自定义名都不再接受',
  '  --sha256 <hex>     调用方提供的摘要；脚本无法判断来源是否独立，交付目录内的摘要只是',
  '                     自证，只能发现损坏',
  '  --dsh <path>       指定 dsh（原生可执行文件或 npm 的 .cmd/.bat shim）；缺省在 PATH 查找，',
  '                     找不到就停止，不安装官方宿主',
  '  --pnpm-from-host   --dsh 指向的宿主自带 pnpm（如企业版桌面壳）；不在 PATH 查找 pnpm，也不补装',
  '  --reinstall-on-store-mismatch',
  '                     pnpm 报 store 不一致（该 profile 的 node_modules 由另一个 pnpm 的 store 装入）',
  '                     时，清空 profiles/<名>/node_modules 后重试一次；只由拥有该 profile 的调用方',
  '                     传入（企业版桌面壳）。不带该参数时报 PROFILE_STORE_MISMATCH，不动 profile',
  '  --pnpm-store <目录> 拥有本次所用 pnpm 的调用方（企业版桌面壳）声明该 pnpm 解析出的 store',
  '                     目录（绝对路径）。安装器在执行任何包操作之前先与 profile 的 node_modules',
  '                     记录的 store 比对：不一致且已获修复授权时先清空 node_modules，未获授权时',
  '                     以 PROFILE_STORE_MISMATCH 停止且不改动 profile；未提供时保持失败后修复',
  '  --maintenance      管理员确认目标 DSH profile 已停止；替换受管底座或研发套件时必须提供',
  '  --prepare-desktop-rollback',
  '                     覆盖桌面应用前，按已有安装回执保留可核验的旧插件归档。',
  '  --restore-dsh-state <快照目录>',
  '                     重装上一 0.3.x 应用前，在已完全退出桌面应用与 DSH Host 的 --maintenance 离线维护态核验并恢复升级状态快照。',
  '  --preserve-engineering-state',
  '                     仅适用于同时指定 --engineering 的受管交付：保留已卸载状态；',
  '                     不写包时保留匹配的原生套件，不生成受管安装证据。',
  '  --reinstall-without-rollback',
  '                     仅适用于 --profile heluo-desktop --maintenance：缺少可核验的旧归档',
  '                     或旧安装证据时，放弃旧版回滚，清理受影响旧包后按当前交付向前重装。',
  '  --dry-run          只打印将执行的命令与核验点，不写入',
  '  --json             输出同一结论的结构化版本',
  '',
  '受管底座原位替换须保留当前 profile 的 file: 所指旧归档，并提供 --maintenance；',
  '受管安装不清空 node_modules。旧交付沿用先卸载再安装。同版本重跑不改包和安装证据。',
].join('\n');

/** 可分类的失败：`code` 是稳定判据，`next` 是给员工的下一步。 */
export class InitError extends Error {
  constructor(code, message, next, extra = undefined) {
    super(message);
    this.name = 'InitError';
    this.code = code;
    this.next = next ?? '修正上述问题后重跑本脚本；失败时不会删除或覆盖用户文件。';
    if (extra !== undefined) {
      if (extra.reason !== undefined) this.reason = extra.reason;
      if (extra.networkZone !== undefined) this.networkZone = extra.networkZone;
      if (extra.backup !== undefined) this.backup = extra.backup;
    }
  }
}

function isExecutableFile(path, platform = process.platform) {
  try {
    const stats = statSync(path);
    if (!stats.isFile()) return false;
    return platform === 'win32' ? true : (stats.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

/** Windows 上 dsh 可能的入口形态；`.cmd`/`.bat` 会解析成 node + JS 入口，不经过 shell。 */
const WINDOWS_DSH_EXTENSIONS = Object.freeze(['.exe', '.cmd', '.bat']);

/**
 * npm 全局安装生成的 Windows shim（`dsh.cmd`）用 `%dp0%\node_modules\...\bin\*.js`
 * 指回真实入口。这里只提取该 `.js` 路径；解析不出返回 null，不猜、不回落到 `cmd.exe`。
 *
 * @param {string} shimPath
 * @returns {string|null} 入口 JS 的绝对路径
 */
export function shimEntryOf(shimPath) {
  let text;
  try {
    text = readFileSync(shimPath, 'utf8');
  } catch {
    return null;
  }
  for (const pattern of [
    /"(%dp0%|%~dp0)\\([^"\r\n]+?\.js)"/iu,
    /(%dp0%|%~dp0)\\([^\s"\r\n]+?\.js)/iu,
  ]) {
    const match = pattern.exec(text);
    if (match === null) continue;
    const relative = match[2].replace(/\\/gu, '/');
    if (relative.includes('..')) continue;
    const entry = join(dirname(shimPath), relative);
    if (existsSync(entry)) return entry;
  }
  return null;
}

/**
 * 把命令路径解析成可 `execFile(shell:false)` 的调用描述：
 * - 原生 `.exe`（Windows）或 POSIX 可执行文件：直接执行；
 * - Windows `.cmd`/`.bat` shim：解析出 JS 入口，用当前 node 直接执行；
 * 解析失败返回 null（fail closed，不引入 shell 引号风险）。
 *
 * @param {string} path
 * @param {NodeJS.Platform} [platform]
 * @returns {{bin: string, prefix: string[]}|null}
 */
export function resolveCommandLaunch(path, platform = process.platform) {
  if (!isExecutableFile(path, platform)) return null;
  if (platform !== 'win32') return { bin: path, prefix: [] };
  if (path.toLowerCase().endsWith('.exe')) return { bin: path, prefix: [] };
  const entry = shimEntryOf(path);
  if (entry === null) return null;
  return { bin: process.execPath, prefix: [entry] };
}

/** dsh 专用别名；保留旧导出，行为与 `resolveCommandLaunch` 相同。 */
export function resolveDshLaunch(path, platform = process.platform) {
  return resolveCommandLaunch(path, platform);
}

/**
 * 解析参数。值可以是 `--flag value` 或 `--flag=value`；`--profile` 的取值在解析期校验，
 * 缺失或不是 `heluo-desktop` 直接 fail-closed，不猜 profile。`--install-host` 与
 * `--host-version` 随启动器自装一并移除，传入按未知参数拒绝。
 *
 * @param {string[]} argv
 * @returns {{release?: string, engineering?: string, profile?: string, sha256?: string, dsh?: string,
 *   pnpmStore?: string, registrationNode?: string, unregisterCli: boolean, prepareDesktopRollback: boolean,
 *   pnpmFromHost: boolean, reinstallOnStoreMismatch: boolean, maintenance: boolean,
 *   preserveEngineeringState: boolean, dryRun: boolean, json: boolean, help: boolean}}
 */
export function parseArgs(argv) {
  const options = {
    release: undefined,
    engineering: undefined,
    profile: undefined,
    sha256: undefined,
    dsh: undefined,
    unregisterCli: false,
    prepareDesktopRollback: false,
    restoreDshState: undefined,
    registrationNode: undefined,
    networkZone: undefined,
    pnpmFromHost: false,
    reinstallOnStoreMismatch: false,
    maintenance: false,
    preserveEngineeringState: false,
    reinstallWithoutRollback: false,
    pnpmStore: undefined,
    dryRun: false,
    json: false,
    help: false,
  };
  const valued = new Map([
    ['--release', 'release'],
    ['--engineering', 'engineering'],
    ['--profile', 'profile'],
    ['--sha256', 'sha256'],
    ['--dsh', 'dsh'],
    ['--pnpm-store', 'pnpmStore'],
    ['--registration-node', 'registrationNode'],
    ['--network-zone', 'networkZone'],
    ['--restore-dsh-state', 'restoreDshState'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (arg === '--json') {
      options.json = true;
      continue;
    }
    if (arg === '--prepare-desktop-rollback') {
      options.prepareDesktopRollback = true;
      continue;
    }
    if (arg === '--unregister-cli') {
      options.unregisterCli = true;
      continue;
    }
    if (arg === '--pnpm-from-host') {
      options.pnpmFromHost = true;
      continue;
    }
    if (arg === '--reinstall-on-store-mismatch') {
      options.reinstallOnStoreMismatch = true;
      continue;
    }
    if (arg === '--maintenance') {
      options.maintenance = true;
      continue;
    }
    if (arg === '--preserve-engineering-state') {
      options.preserveEngineeringState = true;
      continue;
    }
    if (arg === '--reinstall-without-rollback') {
      options.reinstallWithoutRollback = true;
      continue;
    }
    const separator = arg.indexOf('=');
    const flag = separator === -1 ? arg : arg.slice(0, separator);
    const inline = separator === -1 ? undefined : arg.slice(separator + 1);
    const key = valued.get(flag);
    if (key !== undefined) {
      const value = inline ?? argv[index + 1];
      if (value === undefined || value === '' || (inline === undefined && value.startsWith('--'))) {
        throw new InitError('BAD_ARGUMENT', `init: ${flag} 需要一个值`, `用 ${flag} <值> 重跑。`);
      }
      if (inline === undefined) index += 1;
      options[key] = value;
      continue;
    }
    throw new InitError('BAD_ARGUMENT', `init: 未知参数「${arg}」`, '可用参数见 --help。');
  }
  if (options.help) return options;
  if (options.restoreDshState !== undefined) {
    if (options.profile === undefined) {
      throw new InitError('BAD_ARGUMENT', 'init: 缺少 --profile heluo-desktop', '本安装器只管理桌面应用独占的 heluo-desktop profile。');
    }
    if (options.profile !== DESKTOP_PROFILE) {
      throw new InitError(
        'PROFILE_INVALID',
        `init: 不支持的 profile「${options.profile}」`,
        '只接受 heluo-desktop。',
      );
    }
    const allowed = new Set([
      '--restore-dsh-state',
      options.restoreDshState,
      `--restore-dsh-state=${options.restoreDshState}`,
      '--profile',
      DESKTOP_PROFILE,
      `--profile=${DESKTOP_PROFILE}`,
      '--maintenance',
      '--json',
    ]);
    if (argv.some((arg) => !allowed.has(arg))) {
      throw new InitError('BAD_ARGUMENT', 'init: --restore-dsh-state 只接受 <快照目录> --profile heluo-desktop --maintenance 与可选的 --json', '完全退出目标桌面应用后重试。');
    }
    if (!options.maintenance) {
      throw new InitError('MAINTENANCE_REQUIRED', 'init: --restore-dsh-state 需要停宿主并以 --maintenance 执行', '完全退出小原 Work 并确认 Host 已停止后，加 --maintenance 重试。');
    }
    return options;
  }
  if (options.prepareDesktopRollback) {
    const allowed = new Set(['--prepare-desktop-rollback', '--profile', `--profile=${DESKTOP_PROFILE}`, DESKTOP_PROFILE, '--maintenance', '--json']);
    if (options.profile !== DESKTOP_PROFILE || !options.maintenance || argv.some((arg) => !allowed.has(arg))) {
      throw new InitError('BAD_ARGUMENT', 'init: --prepare-desktop-rollback 只接受 --profile heluo-desktop --maintenance 与可选的 --json', '完全退出目标桌面应用后重试。');
    }
    return options;
  }
  if (options.unregisterCli) {
    const allowed = new Set(['--json', '--unregister-cli', '--profile', `--profile=${DESKTOP_PROFILE}`, DESKTOP_PROFILE]);
    if (options.registrationNode !== undefined && isAbsolute(options.registrationNode)) {
      allowed.add('--registration-node');
      allowed.add(options.registrationNode);
    }
    if (options.profile !== DESKTOP_PROFILE || argv.some((arg) => !allowed.has(arg))) {
      throw new InitError('BAD_ARGUMENT', 'init: --unregister-cli 只接受 --profile heluo-desktop，以及可选的 --registration-node 与 --json', '用 --help 查看用法。');
    }
    return options;
  }
  if (options.registrationNode !== undefined) {
    throw new InitError('BAD_ARGUMENT', 'init: --registration-node 只用于桌面卸载', '用 --help 查看用法。');
  }
  if (options.release === undefined) {
    throw new InitError('BAD_ARGUMENT', 'init: 缺少 --release <交付目录>', '先提供含 private-release.json 与同名 tgz 的交付目录。');
  }
  if (options.profile === undefined) {
    throw new InitError('BAD_ARGUMENT', 'init: 缺少 --profile heluo-desktop', '本安装器只管理桌面应用独占的 heluo-desktop profile。');
  }
  if (options.profile !== DESKTOP_PROFILE) {
    throw new InitError(
      'PROFILE_INVALID',
      `init: 不支持的 profile「${options.profile}」`,
      '只接受 heluo-desktop。本机 Web 版与启动器自装已退役，web、desktop、auto 与自定义 profile 名不再受支持。',
    );
  }
  if (options.sha256 !== undefined) {
    if (!SHA256.test(options.sha256.toLowerCase())) {
      throw new InitError('DIGEST_INVALID', 'init: --sha256 不是 64 位十六进制摘要', '从可信渠道取得摘要后重跑；不要用制品同目录的自证摘要。');
    }
    options.sha256 = options.sha256.toLowerCase();
  }
  if (options.pnpmStore !== undefined && !isAbsolute(options.pnpmStore)) {
    throw new InitError('BAD_ARGUMENT', 'init: --pnpm-store 需要一个绝对目录', '调用方传入该 pnpm 解析出的绝对 store 目录后重跑。');
  }
  if (options.networkZone !== undefined && !NETWORK_ZONE_IDS.includes(options.networkZone)) {
    throw new InitError(
      'BAD_ARGUMENT',
      `init: 不支持的 --network-zone「${options.networkZone}」`,
      `只接受 ${NETWORK_ZONE_IDS.join(' 或 ')}。`,
    );
  }
  return options;
}

/** 文件摘要：hex 小写，与 `scripts/lib/release-support.mjs` 的 `sha256` 同口径。 */
export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

const TARBALL_BYTES = Symbol('tarballBytes');

function withTarballBytes(record, bytes) {
  Object.defineProperty(record, TARBALL_BYTES, { value: bytes });
  return record;
}

// The employee installer ships as one Node file. Inspect the metadata actually inside the
// digest-checked archive, without extracting files, running scripts, or trusting the sidecar
// to say whether the archive opts into the Foundation contract.
function readTarPackageManifest(path, expectedSha256 = null, preloadedBytes = null) {
  let bytes;
  if (preloadedBytes instanceof Uint8Array) {
    if (preloadedBytes.length > 32 * 1024 * 1024) throw new Error();
    bytes = preloadedBytes;
  } else {
    if (!statSync(path).isFile() || statSync(path).size > 32 * 1024 * 1024) throw new Error();
    bytes = readFileSync(path);
    if (expectedSha256 !== null && createHash('sha256').update(bytes).digest('hex') !== expectedSha256) throw new Error();
  }
  const tar = gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 });
  const text = (start, size) => tar.toString('utf8', start, start + size).split('\0', 1)[0];
  let manifest;
  let pax = false;
  for (let offset = 0; offset + 512 <= tar.length; ) {
    if (tar.subarray(offset, offset + 512).every((byte) => byte === 0)) {
      if (!pax && manifest && typeof manifest.name === 'string' && typeof manifest.version === 'string') return manifest;
      break;
    }
    const sizeText = text(offset + 124, 12).trim();
    if (text(offset + 257, 6) !== 'ustar' || !/^[0-7]+$/u.test(sizeText)) break;
    const size = Number.parseInt(sizeText, 8);
    const start = offset + 512;
    const next = start + Math.ceil(size / 512) * 512;
    if (next > tar.length) break;
    const type = tar[offset + 156];
    const prefix = text(offset + 345, 155);
    const name = `${prefix === '' ? '' : `${prefix}/`}${text(offset, 100)}`;
    if (type === 120) { // Our writer uses local PAX records only for long member paths.
      const record = tar.toString('utf8', start, start + size);
      if (pax || !/^\d+ path=package\/[^\n]+\n$/u.test(record) || record.includes('path=package/package.json\n')) break;
      pax = true;
    } else {
      if (name === 'package/package.json') {
        if (pax || manifest !== undefined || (type !== 0 && type !== 48) || size > 1024 * 1024) break;
        manifest = JSON.parse(tar.toString('utf8', start, start + size));
      }
      pax = false;
    }
    offset = next;
  }
  throw new Error();
}

function archiveManifest(path, packageName, version, sha256, preloadedBytes = null) {
  try {
    const manifest = readTarPackageManifest(path, sha256, preloadedBytes);
    if (manifest.name === packageName && manifest.version === version) return manifest;
  } catch {
    // Do not print archive contents or parser errors (configuration can contain secrets).
  }
  throw new InitError('TARBALL_MANIFEST_INVALID', `init: ${packageName} ${version} 的归档根清单无法核验`, '请取得完整的交付包，核对包名、版本和摘要后重试。');
}

const EXTENSION_ARCHIVE_COMPONENT = /^[a-z][a-z0-9-]*-plugin$/u;

/** 随包扩展在持久归档区里的角色目录；优先沿用交付包的 `<role>-plugin` 目录，否则由包名推导。 */
function desktopExtensionArchiveComponent(path, packageName) {
  const fromPath = basename(dirname(path));
  if (EXTENSION_ARCHIVE_COMPONENT.test(fromPath)) return fromPath;
  const short = packageName.replace(/^@heluo\/forge-/u, '');
  const role = short.startsWith('plugin-') ? short.slice('plugin-'.length) : short.replace(/-bundle$/u, '');
  return /^[a-z][a-z0-9-]*$/u.test(role) ? `${role}-plugin` : 'extensions';
}

function readIncomingExtensions(paths, baseVersion) {
  const incoming = new Map();
  if (!Array.isArray(paths)) return incoming;
  for (const extPath of paths) {
    if (typeof extPath !== 'string' || extPath === '') continue;
    let manifest;
    try {
      manifest = readTarPackageManifest(extPath);
    } catch {
      throw new InitError('TARBALL_MANIFEST_INVALID', `init: 扩展归档 ${basename(extPath)} 的根清单无法核验`, '请取得完整的交付包后重试。');
    }
    if (!manifest.name.startsWith('@heluo/forge-') || manifest.name === ENTRY_PACKAGE || manifest.name === ENGINEERING_PACKAGE) {
      throw new InitError('TARBALL_MANIFEST_INVALID', `init: 无效的扩展包名 ${manifest.name}`, '请取得完整的交付包后重试。');
    }
    if (!grantsFoundationPeer(manifest, baseVersion)) {
      throw new InitError('EXTENSION_VERSION_MISMATCH', `init: 交付的 ${manifest.name} 不依赖此次交付的底座 ${baseVersion}`, '请使用与企业底座同批构建的扩展包。');
    }
    let bytes;
    try {
      bytes = statSync(extPath).size;
    } catch {
      throw new InitError('TARBALL_MANIFEST_INVALID', `init: 扩展归档 ${basename(extPath)} 无法读取`, '请取得完整的交付包后重试。');
    }
    const sha256 = sha256File(extPath);
    incoming.set(manifest.name, {
      path: extPath,
      manifest,
      version: manifest.version,
      tarballName: basename(extPath),
      sha256,
      bytes,
      component: desktopExtensionArchiveComponent(extPath, manifest.name),
    });
  }
  return incoming;
}

function foundationOf(manifest) {
  if (!Object.hasOwn(manifest, 'forgeEnterprise')) return null;
  const marker = manifest.forgeEnterprise;
  if (marker?.contractVersion !== 1 || marker?.verifiedDsh !== DEFAULT_HOST_VERSION
    || typeof marker.verifiedPnpm !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.test(marker.verifiedPnpm)) {
    throw new InitError('FOUNDATION_CONTRACT_UNVERIFIED', 'init: 企业归档未声明本安装器核验的底座契约及锁定宿主、pnpm 版本', '使用同一批构建的安装器、企业底座和宿主。');
  }
  return { contractVersion: 1, verifiedDsh: marker.verifiedDsh, verifiedPnpm: marker.verifiedPnpm };
}

/** `DSH_HOME` 优先，否则 `<home>/.dsh`，再拼 `profiles/<name>`。 */
export function dshHomeOf(env = {}, home = homedir()) {
  const configured = env?.DSH_HOME === undefined ? '' : String(env.DSH_HOME).trim();
  return configured === '' ? join(home, '.dsh') : resolve(configured);
}

/**
 * 在 PATH 里找命令。Windows 依次尝试 `.exe`、`.cmd`、`.bat`；`.cmd`/`.bat` 只在能解析出
 * 真实 JS 入口时才算可用。POSIX 直接找同名可执行文件。
 *
 * @returns {{path: string, bin: string, prefix: string[]}|null}
 */
export function locateCommandLaunch(name, env = {}, platform = process.platform) {
  const value = env.PATH ?? env.Path ?? env.path ?? '';
  if (typeof value !== 'string' || value.length === 0) return null;
  const extensions = platform === 'win32' ? WINDOWS_DSH_EXTENSIONS : [''];
  for (const directory of value.split(delimiter)) {
    if (directory.length === 0) continue;
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension}`);
      const launch = resolveCommandLaunch(candidate, platform);
      if (launch !== null) return { path: candidate, ...launch };
    }
  }
  return null;
}

/**
 * 定位 npm 的入口。Windows 的 npm.cmd 同时提到 `npm-prefix.js` 与 `npm-cli.js`，
 * 通用 shim 解析会取到前者，`node npm-prefix.js install -g …` 只会打印前缀并以 0
 * 退出，看似成功却什么都没装。这里对 npm 固定选 npm-cli.js，仍不经过 shell。
 *
 * @returns {{path: string, bin: string, prefix: string[]}|null}
 */
export function locateNpmLaunch(env = {}, platform = process.platform) {
  const npm = locateCommandLaunch('npm', env, platform);
  if (npm === null) return null;
  if (platform !== 'win32') return npm;
  const cli = join(dirname(npm.path), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  if (existsSync(cli)) return { path: npm.path, bin: process.execPath, prefix: [cli] };
  return npm;
}

/** dsh 专用别名；保留旧导出。 */
export function locateDshLaunch(env = {}, platform = process.platform) {
  return locateCommandLaunch('dsh', env, platform);
}

/**
 * 在 PATH 里找 dsh，返回入口路径；找不到返回 null。
 *
 * @returns {string|null}
 */
export function locateDsh(env = {}, platform = process.platform) {
  return locateDshLaunch(env, platform)?.path ?? null;
}

/** profile 是否已由宿主初始化（存在 package.json）。 */
export function profileExists(name, { env = {}, home = homedir() } = {}) {
  return existsSync(join(dshHomeOf(env, home), 'profiles', name, 'package.json'));
}

/**
 * 官方 npm 版 `dsh plugin add` 在内部用 pnpm 装依赖；PATH 里没有 pnpm 时它只返回
 * 退出码 1，员工看到的是宿主的 `'pnpm' is not recognized` 而不是缺工具，失败还会
 * 停在半安装状态。安装前先判定，给出可直接执行的下一步。
 *
 * @param {object} env 运行环境（默认 process.env）
 * @param {string} platform
 */
const PNPM_CANDIDATES = Object.freeze({
  win32: ['pnpm.cmd', 'pnpm.exe', 'pnpm.bat'],
  other: ['pnpm'],
});

/**
 * 目录里是否存在 pnpm 启动文件。npm 全局安装的 `pnpm.cmd` 指向 `pnpm.exe` 而不是
 * JS 入口，解析器不会把它当可执行 shim，因此按文件存在判断，运行交给子进程 PATH。
 */
function pnpmLauncherIn(directory, platform = process.platform) {
  const names = platform === 'win32' ? PNPM_CANDIDATES.win32 : PNPM_CANDIDATES.other;
  for (const name of names) {
    const candidate = join(directory, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      if (platform !== 'win32') accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      continue;
    }
  }
  return null;
}

/** 在 PATH 的每个目录里找 pnpm 启动文件，返回其目录。 */
function pnpmDirInPath(env, platform = process.platform) {
  const value = env.PATH ?? env.Path ?? env.path ?? '';
  if (typeof value !== 'string' || value === '') return null;
  for (const directory of value.split(delimiter)) {
    if (directory.length === 0) continue;
    if (pnpmLauncherIn(directory, platform) !== null) return directory;
  }
  return null;
}

/** 把目录放到 PATH 最前，供子进程查找刚装好的 pnpm。 */
function withPathDir(env, dir, platform = process.platform) {
  const key = env.PATH === undefined ? (env.Path === undefined ? 'PATH' : 'Path') : 'PATH';
  const current = env[key] ?? '';
  const separator = platform === 'win32' ? ';' : ':';
  return { ...env, [key]: current === '' ? dir : `${dir}${separator}${current}` };
}

/**
 * `dsh plugin add` 在官方 npm 版宿主内部调用 pnpm。缺 pnpm 时宿主只回一行
 * "'pnpm' is not recognized" 和退出码 1，员工看到的是安装失败而不是缺工具，
 * 因此这里先用 npm 补装，并把它的目录注入子进程 PATH。
 *
 * @returns {Promise<{env: object, dir: string|null}>} dir 为需要注入 PATH 的目录
 */
async function ensurePnpm({ exec, env, platform, lines }) {
  const found = pnpmDirInPath(env, platform);
  if (found !== null) return { env: withPathDir(env, found, platform), dir: found };
  const npm = locateNpmLaunch(env, platform);
  if (npm === null) {
    throw new InitError(
      'PNPM_REQUIRED',
      'init: 找不到 pnpm，且没有 npm 可以补装',
      '先安装 Node.js LTS（自带 npm），再运行 npm install -g pnpm；或在可用 corepack 的环境执行 corepack enable pnpm，确认 pnpm --version 可运行后重跑。',
    );
  }
  lines.push('工具：未找到 pnpm，执行 npm install -g pnpm');
  const installed = await runStep(exec, npm, ['install', '-g', 'pnpm'], NPM_INSTALL_TIMEOUT_MS, 'PNPM_REQUIRED');
  if (installed.code !== 0) {
    const reason = reasonTail(installed);
    throw new InitError(
      'PNPM_REQUIRED',
      `init: npm install -g pnpm 失败（退出码 ${installed.code}）${reason === '' ? '' : `：${reason}`}`,
      '检查网络与 npm registry 配置；或由管理员预先安装 pnpm，确认 pnpm --version 可运行后重跑。',
    );
  }
  const afterInstall = pnpmDirInPath(env, platform);
  if (afterInstall !== null) return { env: withPathDir(env, afterInstall, platform), dir: afterInstall };
  const prefixResult = await runStep(exec, npm, ['prefix', '-g'], 60_000, 'PNPM_REQUIRED');
  const prefix = prefixResult.stdout.split(/\r?\n/u).filter((line) => line.trim() !== '').pop();
  if (prefix !== undefined) {
    const binDir = platform === 'win32' ? prefix.trim() : join(prefix.trim(), 'bin');
    if (pnpmLauncherIn(binDir, platform) !== null) {
      return { env: withPathDir(env, binDir, platform), dir: binDir };
    }
  }
  throw new InitError(
    'PNPM_REQUIRED',
    'init: pnpm 安装完成但找不到入口',
    '运行 npm prefix -g，把其 bin 目录加入 PATH；确认 pnpm --version 可运行后重跑。',
  );
}

/** 清单一条的结构；不成形时返回原因，否则返回规范化后的那一条。 */
function parseDeliverySecretEntry(raw) {
  if (!isPlainObject(raw)) return { reason: 'invalid' };
  const { plugin, namespace, ref, file, cipher, sha256, bytes, binding } = raw;
  if (typeof plugin !== 'string' || !DELIVERY_SECRET_PLUGIN.test(plugin)) return { reason: 'invalid' };
  if (typeof namespace !== 'string' || !/^[a-z][A-Za-z0-9]*$/u.test(namespace)) return { reason: 'invalid' };
  const iam = plugin === IAM_SECRET_PLUGIN;
  if (typeof ref !== 'string' || !(iam ? /^[a-z][a-z0-9-]*$/u : DELIVERY_SECRET_REF).test(ref)) return { reason: 'invalid' };
  if (iam && namespace !== 'iam') return { reason: 'invalid' };
  if (typeof file !== 'string' || !DELIVERY_SECRET_FILE.test(file) || basename(file) !== file) return { reason: 'invalid' };
  if (cipher !== CLIENT_SECRET_CIPHER) return { reason: 'invalid' };
  if (!SHA256.test(String(sha256 ?? '')) || !Number.isSafeInteger(bytes) || bytes <= 0) return { reason: 'invalid' };
  if (!iam) return binding === undefined ? { entry: { plugin, namespace, ref, file, cipher, sha256, bytes } } : { reason: 'invalid' };
  if (!isPlainObject(binding)) return { reason: 'invalid' };
  const { discoveryUrl, issuer, clientId, clientAuthMethod, previousIssuers } = binding;
  if (typeof clientId !== 'string' || clientId === '') return { reason: 'invalid' };
  if (!['client_secret_basic', 'client_secret_post'].includes(clientAuthMethod)) return { reason: 'invalid' };
  if (typeof discoveryUrl !== 'string' && typeof issuer !== 'string') return { reason: 'invalid' };
  // 换 IAM 环境时，同一 ref 在旧交付里可能绑定过别的 issuer；制包人知道旧值，就写进绑定字段。
  if (previousIssuers !== undefined && !(Array.isArray(previousIssuers) && previousIssuers.every((entry) => {
    if (typeof entry !== 'string' || !canParseUrl(entry)) return false;
    const parsed = new URL(entry);
    return ['https:', 'http:'].includes(parsed.protocol) && parsed.username === '' && parsed.password === '';
  }))) return { reason: 'invalid' };
  return {
    entry: {
      plugin, namespace, ref, file, cipher, sha256, bytes,
      binding: { discoveryUrl: discoveryUrl ?? null, issuer: issuer ?? null, clientId, clientAuthMethod, clientSecretRef: ref, previousIssuers: previousIssuers ?? [] },
    },
  };
}

/**
 * 员工包里的密钥清单，只核对不解读（CORP-DSH-ARCH-009 §7.3）：先按包内 `SHA256SUMS`
 * 核对清单本身，`secrets/` 里只能有清单与清单列出的文件，每个密钥文件的长度与摘要同
 * 清单一致。出包后的各道检查只要这一步：它们由此得知包里有哪些密钥，不持有任何取值。
 * 包里没有 `secrets/` 时返回 null（旧版交付，或不带密钥）；清单不可信或不成形时返回
 * `{ reason }`；可信时返回 `{ entries }`，每条的 `bytes` 是密文。密钥文件已被预置步骤
 * 删除时，那一条的 `path` 与 `bytes` 为 null：重跑安装不因此拒绝。
 */
export function listSecretsDelivery(packageRoot) {
  if (typeof packageRoot !== 'string' || packageRoot === '') return null;
  const root = resolve(packageRoot);
  const directory = join(root, SECRETS_DIRECTORY);
  let info;
  try {
    info = lstatSync(directory);
  } catch (error) {
    return error?.code === 'ENOENT' ? null : { reason: 'unreadable' };
  }
  if (!info.isDirectory()) return { reason: 'not-a-directory' };
  const relative = `${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}`;
  const manifestPath = join(directory, SECRETS_DELIVERY_FILE);
  let manifest;
  try {
    const stat = lstatSync(manifestPath);
    if (!stat.isFile()) return { reason: 'not-regular-file' };
    if (stat.size > DELIVERY_SECRET_MAX_BYTES) return { reason: 'too-large' };
    manifest = readFileSync(manifestPath);
    if (manifest.length !== stat.size) return { reason: 'unreadable' };
  } catch (error) {
    return error?.code === 'ENOENT' ? { reason: 'manifest-missing' } : { reason: 'unreadable' };
  }
  let sums;
  try {
    sums = readFileSync(join(root, 'SHA256SUMS'), 'utf8').split(/\r?\n/u);
  } catch (error) {
    return error?.code === 'ENOENT' ? { reason: 'sums-missing' } : { reason: 'unreadable' };
  }
  if (!sums.includes(`${createHash('sha256').update(manifest).digest('hex')}  ${relative}`)) return { reason: 'digest-mismatch' };
  let raw;
  try {
    raw = JSON.parse(manifest.toString('utf8'));
  } catch {
    return { reason: 'invalid' };
  }
  if (!isPlainObject(raw) || raw.schema !== SECRETS_DELIVERY_SCHEMA || !Array.isArray(raw.secrets)
    || raw.secrets.length === 0 || raw.secrets.length > 64) return { reason: 'invalid' };
  const entries = [];
  const refs = new Set();
  const files = new Set();
  for (const item of raw.secrets) {
    const parsed = parseDeliverySecretEntry(item);
    if (parsed.entry === undefined) return parsed;
    if (refs.has(parsed.entry.ref) || files.has(parsed.entry.file)) return { reason: 'invalid' };
    if (parsed.entry.plugin === IAM_SECRET_PLUGIN && entries.some((entry) => entry.plugin === IAM_SECRET_PLUGIN)) return { reason: 'invalid' };
    refs.add(parsed.entry.ref);
    files.add(parsed.entry.file);
    entries.push(parsed.entry);
  }
  // `secrets/` 里只有清单与清单列出的文件：多出来的文件不随包交付，也不可信任。
  let present;
  try {
    present = readdirSync(directory);
  } catch {
    return { reason: 'unreadable' };
  }
  files.add(SECRETS_DELIVERY_FILE);
  if (present.some((name) => !files.has(name))) return { reason: 'unlisted-file' };
  for (const entry of entries) {
    const path = join(directory, entry.file);
    let bytes;
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) return { reason: 'not-regular-file' };
      bytes = readFileSync(path);
    } catch (error) {
      if (error?.code === 'ENOENT') {
        entry.path = null;
        entry.bytes = null;
        continue;
      }
      return { reason: 'unreadable' };
    }
    if (bytes.length !== entry.bytes || createHash('sha256').update(bytes).digest('hex') !== entry.sha256) return { reason: 'file-mismatch' };
    entry.path = path;
    entry.bytes = bytes;
  }
  return { entries };
}

/**
 * 在 `listSecretsDelivery` 之上逐条解密：安装器把密钥写进凭据库之前用这一步，取值只在
 * 内存里。清单不可信时原样返回它的原因；文件不是能解开的信封时原因是 `decrypt-failed`。
 */
export function readSecretsDelivery(packageRoot) {
  const listed = listSecretsDelivery(packageRoot);
  if (listed === null || listed.entries === undefined) return listed;
  for (const entry of listed.entries) {
    if (entry.path === null) continue;
    try {
      entry.bytes = decryptDeliverySecret(entry.bytes, entry);
    } catch (error) {
      if (error instanceof InitError) return { reason: 'decrypt-failed' };
      throw error;
    }
  }
  return listed;
}

/** 这份字节是不是一个密钥信封：只看外形，不解密，也不需要密钥材料。 */
export function isDeliverySecretEnvelope(bytes) {
  let envelope;
  try {
    envelope = JSON.parse(Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes));
  } catch {
    return false;
  }
  return hasSecretEnvelopeShape(envelope);
}

/**
 * 读取并核验私版交付目录：sidecar schema、包名、secret 标记、tgz 文件名/大小/摘要。
 *
 * sidecar 的摘要只是制作者自证；`--sha256` 可换成调用方提供的口径，但脚本无法判断
 * 该口径是否来自独立渠道（桌面壳传入的就是同一 tgz 的自算值）。
 *
 * @param {string} directory 交付目录
 * @returns {{dir: string, metadataPath: string, metadata: object, version: string,
 *   tarballName: string, tarballPath: string, sha256: string, bytes: number}}
 */
export function readPrivateRelease(directory, { verifyTarball = true, readSecrets = true } = {}) {
  const dir = resolve(directory);
  let stats;
  try {
    stats = statSync(dir);
  } catch {
    throw new InitError('RELEASE_MISSING', `init: 交付目录不存在（${directory}）`, '确认 --release 指向解压后的私版交付目录。');
  }
  if (!stats.isDirectory()) {
    throw new InitError('RELEASE_MISSING', `init: --release 不是目录（${directory}）`, '指向解压后的私版交付目录。');
  }
  const metadataPath = join(dir, METADATA_FILE);
  if (!existsSync(metadataPath)) {
    throw new InitError('SIDECAR_MISSING', `init: 交付目录缺少 ${METADATA_FILE}`, '重新取得完整私版交付目录；不要只拷 tgz。');
  }
  let metadata;
  try {
    metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
  } catch {
    throw new InitError('SIDECAR_INVALID', `init: ${METADATA_FILE} 不是合法 JSON`, '重新取得完整私版交付目录。');
  }
  if (metadata?.schema !== RELEASE_SCHEMA) {
    throw new InitError('SIDECAR_INVALID', `init: ${METADATA_FILE} schema 不是 ${RELEASE_SCHEMA}`, '确认交付目录与本脚本来自同一发布。');
  }
  if (metadata?.entry?.name !== ENTRY_PACKAGE) {
    throw new InitError('SIDECAR_INVALID', `init: sidecar 包名不是 ${ENTRY_PACKAGE}`, '确认交付的是企业组合插件，而不是公版或其它插件。');
  }
  const version = metadata?.entry?.version;
  if (typeof version !== 'string' || version.trim() === '') {
    throw new InitError('SIDECAR_INVALID', 'init: sidecar 缺少企业包版本', '重新取得完整私版交付目录。');
  }
  const config = metadata?.config;
  const kinds = config?.embeddedSecrets;
  const validKinds = kinds === undefined || (Array.isArray(kinds)
    && (kinds.length === 0 || (kinds.length === 1 && kinds[0] === 'nacos.password')));
  const hasNacos = Array.isArray(kinds) && kinds.includes('nacos.password');
  // Older IAM deliveries declare only secretEmbedded; keep their bound-file flow.
  const hasClientSecret = config?.clientSecretEmbedded === true
    || (config?.clientSecretEmbedded === undefined && config?.secretEmbedded === true && kinds === undefined);
  const validClientFlag = config?.clientSecretEmbedded === undefined || typeof config.clientSecretEmbedded === 'boolean';
  if (!validKinds || !validClientFlag || typeof config?.secretEmbedded !== 'boolean'
    || config.secretEmbedded !== (hasNacos || hasClientSecret)
    || (hasNacos && (!Array.isArray(config.keys)
      || !['nacos.serverUrl', 'nacos.namespaceId', 'nacos.username', 'nacos.password'].every(key => config.keys.includes(key))))) {
    throw new InitError('SECRET_EMBEDDED', 'init: sidecar 的内嵌凭据声明不受支持，拒绝安装', '核对 Nacos 专用只读密码声明与 IAM 客户端密钥绑定文件，重新取得完整交付目录。');
  }
  // 密钥有两个来源。员工包带密钥清单时（CORP-DSH-ARCH-009 §7.3），清单是唯一的来源：
  // IAM 客户端密钥那一条连同它的绑定字段都在里面，其余各条按引用写入凭据库。
  // 没有清单的旧交付只可能带 IAM 客户端密钥，按它的绑定文件处理。
  let secret = null;
  let credentials = [];
  if (readSecrets) {
    const delivery = readSecretsDelivery(dirname(dir));
    if (delivery !== null && delivery.entries === undefined) {
      throw new InitError(
        'SECRETS_DELIVERY_INVALID',
        `init: 员工包的密钥清单不可信（${SECRETS_DIRECTORY}/${SECRETS_DELIVERY_FILE}：${delivery.reason}）`,
        '重新取得完整的交付包；不要手工替换密钥文件或修改密钥清单。',
        { reason: delivery.reason },
      );
    }
    if (delivery !== null) {
      const iam = delivery.entries.find((entry) => entry.plugin === IAM_SECRET_PLUGIN) ?? null;
      if (hasClientSecret !== (iam !== null)) {
        throw new InitError('SECRET_EMBEDDED', 'init: sidecar 的内嵌凭据声明与密钥清单不一致，拒绝安装', '核对私版包的自述与员工包的密钥清单，重新取得完整交付包。');
      }
      if (iam !== null) {
        secret = {
          binding: { schema: SECRETS_DELIVERY_SCHEMA, cipher: iam.cipher, file: iam.file, sha256: iam.sha256, ...iam.binding },
          path: iam.path,
          bytes: iam.bytes,
          encrypted: true,
        };
      }
      credentials = delivery.entries.filter((entry) => entry.plugin !== IAM_SECRET_PLUGIN);
    } else if (hasClientSecret) {
      secret = readEmbeddedClientSecret(dir);
    }
  }
  const tarball = metadata?.tarball;
  if (typeof tarball?.name !== 'string' || tarball.name === '' || tarball.name !== tarball.name.split(/[\\/]/u).pop()) {
    throw new InitError('SIDECAR_INVALID', 'init: sidecar 的 tarball.name 不是简单文件名', '拒绝可能越界的路径；重新取得完整私版交付目录。');
  }
  if (!SHA256.test(String(tarball?.sha256 ?? ''))) {
    throw new InitError('SIDECAR_INVALID', 'init: sidecar 的 tarball.sha256 不是 64 位十六进制摘要', '重新取得完整私版交付目录。');
  }
  if (typeof tarball?.bytes !== 'number' || !Number.isSafeInteger(tarball.bytes)) {
    throw new InitError('SIDECAR_INVALID', 'init: sidecar 的 tarball.bytes 不是整数', '重新取得完整私版交付目录。');
  }
  const tarballPath = join(dir, tarball.name);
  if (!existsSync(tarballPath)) {
    throw new InitError('TARBALL_MISSING', `init: 交付目录缺少 ${tarball.name}`, '重新取得完整私版交付目录；不要移动或改名 tgz。');
  }
  let raw = null;
  let bytes;
  let digest = tarball.sha256;
  if (verifyTarball) {
    raw = readFileSync(tarballPath);
    bytes = raw.length;
    if (bytes !== tarball.bytes) {
      throw new InitError('TARBALL_MISMATCH', `init: ${tarball.name} 大小与 sidecar 记录不一致`, '重新取得未损坏的制品；不要拼接或截断 tgz。');
    }
    digest = createHash('sha256').update(raw).digest('hex');
    if (digest !== tarball.sha256) {
      throw new InitError('SIDECAR_DIGEST_MISMATCH', `init: ${tarball.name} 摘要与 sidecar 记录不一致`, '重新取得未损坏的制品；sidecar 自证不符时不得继续。');
    }
  } else {
    bytes = statSync(tarballPath).size;
    if (bytes !== tarball.bytes) {
      throw new InitError('TARBALL_MISMATCH', `init: ${tarball.name} 大小与 sidecar 记录不一致`, '重新取得未损坏的制品；不要拼接或截断 tgz。');
    }
  }
  const result = { dir, metadataPath, metadata, version, tarballName: tarball.name, tarballPath, sha256: digest, bytes, secret, credentials };
  return raw === null ? result : withTarballBytes(result, raw);
}

/**
 * 读取研发扩展目录（`bundle-manifest.json` + `.tgz`）并校验制品完整性。
 * 研发扩展不携带 IAM 配置或密钥，只校验清单格式、包名、版本、大小与 SHA-256。
 */
export function readEngineeringBundle(directory) {
  const dir = resolve(directory);
  let stats;
  try {
    stats = statSync(dir);
  } catch {
    throw new InitError('ENGINEERING_MISSING', `init: 研发扩展目录不存在（${directory}）`, '确认 --engineering 指向员工包内的 engineering-plugin 目录。');
  }
  if (!stats.isDirectory()) {
    throw new InitError('ENGINEERING_MISSING', `init: --engineering 不是目录（${directory}）`, '指向员工包内的 engineering-plugin 目录。');
  }
  const metadataPath = join(dir, BUNDLE_MANIFEST_FILE);
  if (!existsSync(metadataPath)) {
    throw new InitError('ENGINEERING_MANIFEST_MISSING', `init: 研发扩展目录缺少 ${BUNDLE_MANIFEST_FILE}`, '重新取得完整员工交付包；不要只拷 tgz。');
  }
  let metadata;
  try {
    metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
  } catch {
    throw new InitError('ENGINEERING_MANIFEST_INVALID', `init: ${BUNDLE_MANIFEST_FILE} 不是合法 JSON`, '重新取得完整员工交付包。');
  }
  if (metadata?.entry?.name !== ENGINEERING_PACKAGE) {
    throw new InitError('ENGINEERING_MANIFEST_INVALID', `init: 研发扩展清单包名不是 ${ENGINEERING_PACKAGE}`, '确认 --engineering 指向研发扩展目录。');
  }
  const version = metadata?.entry?.version;
  if (typeof version !== 'string' || version.trim() === '') {
    throw new InitError('ENGINEERING_MANIFEST_INVALID', 'init: 研发扩展清单缺少版本号', '重新取得完整员工交付包。');
  }
  const tarball = metadata?.tarball;
  if (typeof tarball?.name !== 'string' || tarball.name === '' || tarball.name !== tarball.name.split(/[\\/]/u).pop()) {
    throw new InitError('ENGINEERING_MANIFEST_INVALID', 'init: 研发扩展清单的 tarball.name 不是简单文件名', '拒绝可能越界的路径；重新取得完整员工交付包。');
  }
  if (!SHA256.test(String(tarball?.sha256 ?? ''))) {
    throw new InitError('ENGINEERING_MANIFEST_INVALID', 'init: 研发扩展清单的 tarball.sha256 不是 64 位十六进制摘要', '重新取得完整员工交付包。');
  }
  if (typeof tarball?.bytes !== 'number' || !Number.isSafeInteger(tarball.bytes)) {
    throw new InitError('ENGINEERING_MANIFEST_INVALID', 'init: 研发扩展清单的 tarball.bytes 不是整数', '重新取得完整员工交付包。');
  }
  const tarballPath = join(dir, tarball.name);
  if (!existsSync(tarballPath)) {
    throw new InitError('ENGINEERING_TARBALL_MISSING', `init: 研发扩展目录缺少 ${tarball.name}`, '重新取得完整员工交付包；不要移动或改名 tgz。');
  }
  const raw = readFileSync(tarballPath);
  const bytes = raw.length;
  if (bytes !== tarball.bytes) {
    throw new InitError('ENGINEERING_TARBALL_MISMATCH', `init: ${tarball.name} 大小与清单记录不一致`, '重新取得未损坏的制品；不要拼接或截断 tgz。');
  }
  const digest = createHash('sha256').update(raw).digest('hex');
  if (digest !== tarball.sha256) {
    throw new InitError('ENGINEERING_DIGEST_MISMATCH', `init: ${tarball.name} 摘要与清单记录不一致`, '重新取得未损坏的制品；清单自证不符时不得继续。');
  }
  return withTarballBytes({ dir, metadataPath, metadata, version, tarballName: tarball.name, tarballPath, sha256: digest, bytes }, raw);
}

/**
 * 读取目标 profile 的 package.json；profile 是外部状态，只读不建。
 *
 * @returns {{name: string, dir: string, manifestPath: string, manifest: object, dshHome: string}}
 */

/**
 * 读取交付目录内嵌的客户端密钥与绑定描述。
 *
 * 只返回绑定信息与文件路径，密钥内容留在文件里，由预置步骤直接送进子进程 stdin。
 * 密钥文件已被删除时返回 `path: null`：那是成功预置后的正常状态，重跑安装脚本不能
 * 因此拒绝安装（窗口期只有一次）。
 *
 * @returns {{binding: object, path: string|null, bytes: Buffer|null}}
 */
function clientSecretBindingAad(binding) {
  return Buffer.from(JSON.stringify([
    CLIENT_SECRET_ENCRYPTED_SCHEMA,
    binding?.clientId ?? '',
    binding?.clientAuthMethod ?? '',
    binding?.clientSecretRef ?? '',
    secretEndpoint(binding),
  ]), 'utf8');
}

function sealEnvelope(plaintextBytes, aad) {
  const input = Buffer.isBuffer(plaintextBytes) ? plaintextBytes : Buffer.from(String(plaintextBytes), 'utf8');
  if (input.length === 0) throw new Error('client secret must not be empty');
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = Buffer.from(hkdfSync('sha256', EMBEDDED_DELIVERY_KEY_MATERIAL, salt, CLIENT_SECRET_ENCRYPTED_SCHEMA, 32));
  const cipher = createCipheriv(CLIENT_SECRET_CIPHER, key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(input), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.from(`${JSON.stringify({
    v: CLIENT_SECRET_ENVELOPE_VERSION,
    alg: CLIENT_SECRET_CIPHER,
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: ciphertext.toString('base64'),
  })}\n`, 'utf8');
}

/** 密钥信封的外形：版本、加密方式与四个定长的十六进制或 base64 字段，不涉及取值。 */
function hasSecretEnvelopeShape(envelope) {
  return isPlainObject(envelope)
    && envelope.v === CLIENT_SECRET_ENVELOPE_VERSION
    && envelope.alg === CLIENT_SECRET_CIPHER
    && typeof envelope.salt === 'string' && /^[0-9a-f]{32}$/u.test(envelope.salt)
    && typeof envelope.iv === 'string' && /^[0-9a-f]{24}$/u.test(envelope.iv)
    && typeof envelope.tag === 'string' && /^[0-9a-f]{32}$/u.test(envelope.tag)
    && typeof envelope.ciphertext === 'string' && envelope.ciphertext !== '';
}

function openEnvelope(envelopeBytes, aad, { malformed, shapeless, tampered, tamperedNext }) {
  let envelope;
  try {
    envelope = JSON.parse(Buffer.isBuffer(envelopeBytes) ? envelopeBytes.toString('utf8') : String(envelopeBytes));
  } catch {
    throw new InitError(
      'SECRET_BUNDLE_DECRYPT_FAILED',
      `init: ${malformed}`,
      '制品在传输中被改动或损坏；重新取得交付目录，不要手工修改密钥文件。',
    );
  }
  if (!hasSecretEnvelopeShape(envelope)) {
    throw new InitError(
      'SECRET_BUNDLE_DECRYPT_FAILED',
      `init: ${shapeless}`,
      '重新取得完整私版交付目录；不要手工修改或降级密钥文件。',
    );
  }
  try {
    const salt = Buffer.from(envelope.salt, 'hex');
    const iv = Buffer.from(envelope.iv, 'hex');
    const tag = Buffer.from(envelope.tag, 'hex');
    const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
    if (ciphertext.length === 0) throw new Error('empty ciphertext');
    const key = Buffer.from(hkdfSync('sha256', EMBEDDED_DELIVERY_KEY_MATERIAL, salt, CLIENT_SECRET_ENCRYPTED_SCHEMA, 32));
    const decipher = createDecipheriv(CLIENT_SECRET_CIPHER, key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    if (plaintext.length === 0) throw new Error('empty plaintext');
    return plaintext;
  } catch {
    throw new InitError(
      'SECRET_BUNDLE_DECRYPT_FAILED',
      `init: ${tampered}`,
      tamperedNext,
    );
  }
}

export function encryptClientSecretEnvelope(plaintextBytes, binding) {
  return sealEnvelope(plaintextBytes, clientSecretBindingAad(binding));
}

export function decryptClientSecretEnvelope(envelopeBytes, binding) {
  return openEnvelope(envelopeBytes, clientSecretBindingAad(binding), {
    malformed: '加密的客户端密钥文件不是合法 JSON 信封',
    shapeless: '加密的客户端密钥信封格式不受支持或字段损坏',
    tampered: '加密的客户端密钥解密校验失败（密文或绑定信息被篡改）',
    tamperedNext: '重新取得完整私版交付目录；不要手工替换密钥文件或修改 client-secret.json。',
  });
}

/** 绑定里的端点：显式 issuer 优先，否则是 Discovery 地址。 */
function secretEndpoint(binding) {
  return typeof binding?.issuer === 'string' && binding.issuer !== ''
    ? binding.issuer
    : String(binding?.discoveryUrl ?? '');
}

/**
 * 密钥清单一条的附加认证数据：清单的 schema、扩展包名与引用名；IAM 客户端密钥另绑定
 * 客户端与端点。一个密钥文件因此只能用在清单为它写的那一条上。
 */
function deliverySecretAad(entry) {
  const aad = [SECRETS_DELIVERY_SCHEMA, entry.plugin, entry.ref];
  if (entry.plugin === IAM_SECRET_PLUGIN) {
    aad.push(entry.binding?.clientId ?? '', entry.binding?.clientAuthMethod ?? '', secretEndpoint(entry.binding));
  }
  return Buffer.from(JSON.stringify(aad), 'utf8');
}

export function encryptDeliverySecret(plaintextBytes, entry) {
  return sealEnvelope(plaintextBytes, deliverySecretAad(entry));
}

export function decryptDeliverySecret(envelopeBytes, entry) {
  return openEnvelope(envelopeBytes, deliverySecretAad(entry), {
    malformed: '加密的密钥文件不是合法 JSON 信封',
    shapeless: '加密的密钥信封格式不受支持或字段损坏',
    tampered: '加密的密钥解密校验失败（密文、密钥清单或绑定信息被篡改）',
    tamperedNext: '重新取得完整交付目录；不要手工替换密钥文件或修改密钥清单。',
  });
}

export function readEmbeddedClientSecret(dir) {
  const bindingPath = join(dir, CLIENT_SECRET_BINDING_FILE);
  if (!existsSync(bindingPath)) {
    throw new InitError(
      'SECRET_BUNDLE_INCOMPLETE',
      `init: sidecar 声明内嵌客户端密钥，但交付目录缺少 ${CLIENT_SECRET_BINDING_FILE}`,
      '重新取得完整私版交付目录；不要只拷 tgz，也不要手工删除绑定文件。',
    );
  }
  let binding;
  try {
    binding = JSON.parse(readFileSync(bindingPath, 'utf8'));
  } catch {
    throw new InitError('SECRET_BUNDLE_INCOMPLETE', `init: ${CLIENT_SECRET_BINDING_FILE} 不是合法 JSON`, '重新取得完整私版交付目录。');
  }
  const invalid = (message) => new InitError('SECRET_BUNDLE_INCOMPLETE', `init: ${CLIENT_SECRET_BINDING_FILE} ${message}`, '重新取得完整私版交付目录；不要手写或修改绑定文件。');
  const isEncrypted = binding?.schema === CLIENT_SECRET_ENCRYPTED_SCHEMA;
  if (binding?.schema !== CLIENT_SECRET_SCHEMA && !isEncrypted) throw invalid(`schema 不是 ${CLIENT_SECRET_SCHEMA} 或 ${CLIENT_SECRET_ENCRYPTED_SCHEMA}`);
  if (isEncrypted && binding?.cipher !== CLIENT_SECRET_CIPHER) throw invalid(`的 cipher 不是 ${CLIENT_SECRET_CIPHER}`);
  const file = binding?.file;
  if (typeof file !== 'string' || file === '' || basename(file) !== file) throw invalid('的 file 不是简单文件名');
  if (!SHA256.test(String(binding?.sha256 ?? ''))) throw invalid('的 sha256 不是 64 位十六进制摘要');
  if (typeof binding?.clientId !== 'string' || binding.clientId === '') throw invalid('缺少 clientId');
  if (!['client_secret_basic', 'client_secret_post'].includes(binding?.clientAuthMethod)) throw invalid('的 clientAuthMethod 不是 client_secret_basic|client_secret_post');
  if (typeof binding?.clientSecretRef !== 'string' || binding.clientSecretRef === '') throw invalid('缺少 clientSecretRef');
  if (typeof binding?.discoveryUrl !== 'string' && typeof binding?.issuer !== 'string') throw invalid('既没有 discoveryUrl 也没有 issuer');
  // 换 IAM 环境时，同一 ref 在旧交付里可能绑定过别的 issuer；制包人知道旧值，就写进绑定文件，
  // 安装器在遇到绑定冲突时用它做 client-secret replace。只接受 http(s)、不带用户信息的 URL。
  const previousIssuers = binding?.previousIssuers;
  if (previousIssuers !== undefined) {
    const wellFormed = Array.isArray(previousIssuers) && previousIssuers.every((entry) => {
      if (typeof entry !== 'string' || !canParseUrl(entry)) return false;
      const parsed = new URL(entry);
      return ['https:', 'http:'].includes(parsed.protocol) && parsed.username === '' && parsed.password === '';
    });
    if (!wellFormed) throw invalid('的 previousIssuers 不是 http(s) URL 数组');
  }
  const path = join(dir, file);
  if (!existsSync(path)) return { binding, path: null, bytes: null, encrypted: isEncrypted };
  const bytes = readFileSync(path);
  if (bytes.length === 0) throw invalid(`指向的 ${file} 是空文件`);
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== binding.sha256) {
    throw new InitError(
      'SECRET_BUNDLE_MISMATCH',
      `init: ${file} 摘要与 ${CLIENT_SECRET_BINDING_FILE} 记录不一致`,
      '制品在传输中被改动或损坏；重新取得交付目录，不要手工替换密钥文件。',
    );
  }
  const plaintext = isEncrypted ? decryptClientSecretEnvelope(bytes, binding) : bytes;
  return { binding, path, bytes: plaintext, encrypted: isEncrypted };
}

/** Discovery 失败原因在结论里的上限：只留一行的要点。 */
const DISCOVERY_DETAIL_LIMIT = 300;

/** 一行、有界的文本：错误信息里的换行与超长内容不进结论。 */
function oneBoundedLine(text, limit) {
  const line = String(text ?? '').replace(/\s+/gu, ' ').trim();
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** Discovery 失败的类别，由 fetch 自己的名字与 cause 上的系统、连接或证书错误码决定。 */
const DISCOVERY_TIMEOUT_NAMES = new Set(['TimeoutError', 'AbortError']);
const DISCOVERY_KIND_CODES = [
  ['dns', /^(?:ENOTFOUND|EAI_AGAIN|EAI_FAIL|EAI_NONAME|EAI_NODATA)$/u],
  ['timeout', /^(?:UND_ERR_(?:CONNECT|HEADERS|BODY)_TIMEOUT|ETIMEDOUT)$/u],
  ['tls', /^(?:CERT_HAS_EXPIRED|CERT_NOT_YET_VALID|CERT_UNTRUSTED|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT(?:_LOCALLY)?|ERR_TLS_CERT_ALTNAME_INVALID|EPROTO|ERR_SSL_.*|ERR_TLS_.*)$/u],
  ['connect', /^(?:ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EHOSTDOWN|EPIPE|UND_ERR_SOCKET)$/u],
];

/** Discovery 失败的处理办法：按类别说清该查什么；密钥文件的去向对每一类都一样。 */
const DISCOVERY_REMEDIES = Object.freeze({
  dns: '主机名没有解析出来：确认这台机器已接入企业内网或 VPN，再重跑本脚本；',
  connect: '连接被拒绝或不可达：确认 IAM 服务在运行，这台机器到它的网络与端口（含代理）放行，再重跑本脚本；',
  timeout: `${DISCOVERY_TIMEOUT_MS / 1000} 秒内没有拿到响应：确认到企业 IAM 的网络通畅后重跑本脚本；`,
  tls: 'TLS 证书校验没有通过：确认 Discovery 地址的证书受这台机器信任，再重跑本脚本；',
  unknown: '确认这台机器能访问企业 IAM 后重跑本脚本；',
});
const DISCOVERY_SECRET_KEPT = '密钥文件仍保留在交付目录，重跑会重新预置。';

const DISCOVERY_SUBERROR_LIMIT = 4;

function classifyDiscoveryCode(code) {
  for (const [candidate, pattern] of DISCOVERY_KIND_CODES) {
    if (pattern.test(code)) return candidate;
  }
  return 'unknown';
}

/**
 * 一次 Discovery 抓取失败的类别与原因。Node 的 fetch 只说 "fetch failed"，真正的原因
 * （DNS、拒绝连接、超时、证书）挂在 `cause`（及双栈 `AggregateError.errors`）上；这里
 * 有界提取错误码与文本，其余字段一律不进结论。原因是字符串时照录，不据此归类。
 */
function discoveryFailure(error) {
  const cause = error?.cause;
  const subErrors = Array.isArray(cause?.errors) ? cause.errors.slice(0, DISCOVERY_SUBERROR_LIMIT) : [];
  const entries = [cause, ...subErrors].filter((item) => item !== undefined && item !== null);
  let kind = DISCOVERY_TIMEOUT_NAMES.has(error?.name) ? 'timeout' : classifyDiscoveryCode(error?.code ?? '');
  const parts = [oneBoundedLine(error?.message, DISCOVERY_DETAIL_LIMIT) || 'UNKNOWN'];
  for (const entry of entries) {
    const code = typeof entry?.code === 'string' ? entry.code : '';
    if (kind === 'unknown' && code !== '') kind = classifyDiscoveryCode(code);
    const said = oneBoundedLine(typeof entry === 'string' ? entry : entry?.message, DISCOVERY_DETAIL_LIMIT);
    if (code !== '' && !said.includes(code) && !parts.includes(code)) parts.push(code);
    if (said !== '' && !parts.includes(said)) parts.push(said);
  }
  return { kind, detail: oneBoundedLine(parts.join('；'), DISCOVERY_DETAIL_LIMIT) };
}

function discoveryRequestFailure(binding, error) {
  const { kind, detail } = discoveryFailure(error);
  const failure = new InitError(
    'IAM_DISCOVERY_FAILED',
    `init: 读取 IAM Discovery 失败（${detail}）：${binding.discoveryUrl}`,
    DISCOVERY_REMEDIES[kind] + DISCOVERY_SECRET_KEPT,
  );
  failure.discoveryUnavailable = ['dns', 'connect', 'timeout'].includes(kind);
  return failure;
}

/** 从 Discovery 文档取 issuer，并核对 IAM 登记的 token 端点认证方式。 */
async function resolveSecretIssuer(binding, fetchImpl) {
  if (typeof binding.discoveryUrl !== 'string' || binding.discoveryUrl === '') {
    return binding.issuer;
  }
  let response;
  try {
    response = await fetchImpl(binding.discoveryUrl, { signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS), redirect: 'follow' });
  } catch (error) {
    throw discoveryRequestFailure(binding, error);
  }
  if (!response.ok) {
    const failure = new InitError(
      'IAM_DISCOVERY_FAILED',
      `init: IAM Discovery 返回 HTTP ${response.status}：${binding.discoveryUrl}`,
      '确认 Discovery 地址与网络策略后重跑本脚本；密钥文件仍保留。',
    );
    failure.discoveryUnavailable = response.status === 429 || (response.status >= 500 && response.status < 600);
    throw failure;
  }
  let document;
  try {
    document = await response.json();
  } catch (error) {
    const failure = discoveryRequestFailure(binding, error);
    if (failure.discoveryUnavailable) throw failure;
    throw new InitError('IAM_DISCOVERY_INVALID', 'init: IAM Discovery 不是合法 JSON', '确认 Discovery 地址指向 openid-configuration 文档。');
  }
  const issuer = document?.issuer;
  if (typeof issuer !== 'string' || issuer.trim() === '') {
    throw new InitError('IAM_DISCOVERY_INVALID', 'init: IAM Discovery 文档缺少 issuer', '确认 IAM 的 Discovery 文档完整后重跑。');
  }
  const methods = document?.token_endpoint_auth_methods_supported;
  if (Array.isArray(methods) && !methods.includes(binding.clientAuthMethod)) {
    throw new InitError(
      'IAM_CLIENT_AUTH_METHOD_UNSUPPORTED',
      `init: IAM 登记的 token 端点认证方式不含 ${binding.clientAuthMethod}（${methods.join(', ')}）`,
      '与管理员的 IAM 客户端登记对齐（本包 authMethod 与 IAM 登记必须逐字一致），或重新制作交付包。',
    );
  }
  return issuer.trim();
}

/**
 * 本机凭据库目录。规则与 `@heluo/forge-core-credentials-keychain` 的
 * `selectDefaultStoreDirectory` 一致；安装器单文件自包含、不 import 仓库模块，故在此复刻，
 * 两处规则必须一起改。
 */
export function credentialStoreDirectory({ platform = process.platform, home = homedir(), env = process.env } = {}) {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'HeluoForge');
  if (platform === 'win32') {
    const local = env?.LOCALAPPDATA;
    const usable = typeof local === 'string' && local !== '' && isAbsolute(local) && parse(local).root.length > 1;
    return join(usable ? local : join(home, 'AppData', 'Local'), 'HeluoForge');
  }
  const previous = join(home, '.local', 'share', 'HeluoForge');
  const xdg = env?.XDG_DATA_HOME;
  return platform === 'linux' && typeof xdg === 'string' && isAbsolute(xdg) ? join(xdg, 'HeluoForge') : previous;
}

/** 预检目录能建、能写、能删；只写空探针文件，不碰密钥内容。 */
export function probeStoreDirectory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const probe = join(directory, `.heluo-write-probe-${process.pid}`);
  writeFileSync(probe, '', { mode: 0o600 });
  unlinkSync(probe);
  return directory;
}

/**
 * 校验并修正凭据目录权限，再预检可写。
 *
 * 凭据库要求数据目录与 `<dir>.keys` 都是 0700 且属主是当前用户；不满足时库抛
 * `CRED_STORE_PERMISSIONS`，而 CLI 只把它折叠成一句「无法预置密钥」，退出码 4，
 * 安装器看不到真实原因。目录属主正确、只是模式偏宽时就地收紧到 0700（只收紧，不放松）；
 * 属主不对（sudo 或别的账号建的）不擅自 chown，直接报可执行的修复路径。
 */
export function ensureStoreDirectory(directory, { lines = [], platform = process.platform } = {}) {
  // 数据目录与 `<dir>.keys` 必须成对：凭据库遇到只有一半的存储会抛
  // CRED_STORE_UNAVAILABLE（orphaned keyring exists），CLI 再把它折叠成通用失败。
  const keyDirectory = `${directory}.keys`;
  const keyring = join(keyDirectory, 'keyring.json');
  const database = join(directory, 'credentials.sqlite');
  if ((existsSync(keyring) && !existsSync(directory)) || (existsSync(database) && !existsSync(keyring))) {
    throw new InitError(
      'IAM_SECRET_STORE_ORPHANED',
      `init: 凭据库只剩一半（${existsSync(keyring) ? `有 ${keyDirectory}，缺 ${directory}` : `有 ${database}，缺 ${keyring}`}）`,
      '多为备份/迁移只拷了其中一个目录，或手工删过。能还原就把缺的一半还原，否则把两个目录一起移走（备份后 mv）再重跑；密钥文件保留在交付目录。',
    );
  }
  for (const target of [directory, keyDirectory]) {
    if (!existsSync(target)) continue;
    const info = statSync(target);
    if (!info.isDirectory()) {
      throw new InitError(
        'IAM_SECRET_STORE_UNWRITABLE',
        `init: 凭据目录位置被非目录占用（${target}）`,
        '备份并移走该文件后重跑本脚本。密钥文件保留在交付目录。',
      );
    }
    if (platform === 'win32' || typeof process.getuid !== 'function') continue;
    if (info.uid !== process.getuid()) {
      throw new InitError(
        'IAM_SECRET_STORE_FOREIGN_OWNER',
        `init: 凭据目录不属于当前用户（${target}，owner uid ${info.uid}）`,
        '该目录多半是 sudo 或别的账号创建的。不要用 sudo 运行本脚本；把目录改回当前用户所有后重跑。密钥文件保留在交付目录。',
      );
    }
    const mode = info.mode & 0o777;
    if (mode !== 0o700) {
      chmodSync(target, 0o700);
      lines.push(`IAM 客户端密钥：凭据目录 ${target} 权限 ${mode.toString(8).padStart(3, '0')} 已修正为 700`);
    }
  }
  return probeStoreDirectory(directory);
}

/**
 * 用全新临时目录重跑同一条预置命令，用来区分「本机存储坏了」和「CLI 本身跑不通」。
 * 只写临时目录、随即删除，不碰既有凭据库。
 */
async function diagnoseProvision({ scriptExec, args, bytes }) {
  const scratch = mkdtempSync(join(tmpdir(), 'heluo-secret-probe-'));
  try {
    const result = await scriptExec(args, {
      timeout: PROVISION_TIMEOUT_MS,
      shell: false,
      input: bytes,
      env: { ...process.env, HELUO_FORGE_STORE_DIRECTORY: scratch },
    });
    if (typeof result?.code !== 'number') return { ok: false, reason: '子进程没有返回退出码' };
    return { ok: result.code === 0, reason: result.code === 0 ? '' : reasonTail(result) };
  } catch (error) {
    return { ok: false, reason: typeof error?.code === 'string' ? error.code : (error?.message ?? 'UNKNOWN') };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** URL.canParse 在旧 Node 上不存在时的等价判断。 */
function canParseUrl(value) {
  return typeof URL.canParse === 'function' ? URL.canParse(value) : (() => { try { new URL(value); return true; } catch { return false; } })();
}

/**
 * 同一 ref 已绑定别的 issuer 时，用 client-secret replace 更正绑定。
 *
 * 凭据库的规则是「同一 ref 的 (issuer, clientId, method) 必须逐字一致」，换环境后 set 必然
 * 被拒（IAM_CLIENT_SECRET_BINDING_MISMATCH），而 CLI 把它折叠成退出码 4，安装器看不到真因。
 * 保留的 scope 也读不回来（通用读取被 CRED_STORE_INVALID 拒绝），所以只能由制包人把旧
 * issuer 写进 client-secret.json，安装器逐个候选值试 replace；错的候选会被库拒绝，不会误改。
 */
async function rebindClientSecret({ scriptExec, cli, store, secret, issuer, lines }) {
  const candidates = Array.isArray(secret.binding.previousIssuers) ? secret.binding.previousIssuers : [];
  const attempted = [];
  for (const previous of candidates) {
    const args = [
      cli, 'client-secret', 'replace',
      '--issuer', issuer,
      '--client-id', secret.binding.clientId,
      '--method', secret.binding.clientAuthMethod,
      '--ref', secret.binding.clientSecretRef,
      '--old-issuer', previous,
      '--old-client-id', secret.binding.clientId,
      '--old-method', secret.binding.clientAuthMethod,
    ];
    let result;
    try {
      result = await scriptExec(args, {
        timeout: PROVISION_TIMEOUT_MS,
        shell: false,
        input: secret.bytes,
        env: { ...process.env, HELUO_FORGE_STORE_DIRECTORY: store },
      });
    } catch (error) {
      attempted.push(`${previous} → ${error?.code ?? error?.message ?? 'UNKNOWN'}`);
      continue;
    }
    if (result?.code === 0) {
      lines.push(`IAM 客户端密钥：引用「${secret.binding.clientSecretRef}」原先绑定 ${previous}，已更正为 ${issuer}（旧记录被 replace 覆盖）`);
      return { ok: true, previous };
    }
    attempted.push(`${previous} → ${reasonTail(result)}`);
  }
  return { ok: false, attempted };
}

/**
 * 把交付目录内嵌的客户端密钥写入本机 Host 凭据库。
 *
 * 成功后删除交付目录里的密钥文件；失败保留并抛错，交由安装入口决定是否等待 Discovery。
 *
 * 预置密钥的三条命令（set、replace、空目录诊断）都不经 dsh：它们以当前 Node 直接运行
 * 已安装插件自带的 CLI（`args[0]` 即脚本路径）。未传入时缺省就用同一 `exec` 运行
 * `process.execPath`，行为与引入本参数之前逐字一致；桌面壳传入自己的执行器
 * （应用二进制以 Node 运行该脚本），否则它的执行器会把 dsh 入口加在脚本路径前面。
 *
 * `onCredentialWrite` marks dispatch to the real store; discovery and directory preflight do not write a credential.
 * `issuer` 是调用方已提前发出的 Discovery 请求（预取）：安装期间它已在路上，这里只等它的结论。
 * @param {{scriptExec?: Function, exec?: Function, profile: object, release: object, lines: string[], fetchImpl?: Function, storeDirectory?: string, onCredentialWrite?: () => void, issuer?: Promise<string>}} input
 * @returns {Promise<{status: 'provisioned'|'already-removed'|'absent'}>}
 */
/**
 * 预置命令共用的三样：执行器、已安装插件自带的 CLI、预检过的凭据库目录。
 * 每一条密钥都经同一个 CLI 写入，所以目录只预检一次。
 */
async function provisionTarget({ scriptExec, exec, profile, storeDirectory, lines }) {
  if (scriptExec !== undefined && typeof scriptExec !== 'function') {
    throw new InitError(
      'BAD_ARGUMENT',
      'init: scriptExec 须为 (args, options) => Promise 的函数',
      '命令行直接运行时不需要它；桌面壳传入运行插件 CLI 的执行器。',
    );
  }
  const runScript = scriptExec ?? ((args, options) => exec(process.execPath, args, options));
  const cli = join(profile.dir, 'node_modules', ENTRY_PACKAGE, 'node_modules', '@heluo', 'forge-core-iam', 'bin', 'heluo-forge.mjs');
  if (!existsSync(cli)) {
    throw new InitError(
      'IAM_CLIENT_SECRET_CLI_MISSING',
      `init: 已安装的插件里找不到凭据运维入口（${relative(profile.dir, cli)}）`,
      '确认安装的是完整的企业私版（含 forge-iam）；密钥文件保留在交付目录，修复后重跑。',
    );
  }
  const override = typeof process.env.HELUO_FORGE_STORE_DIRECTORY === 'string' && process.env.HELUO_FORGE_STORE_DIRECTORY !== ''
    ? process.env.HELUO_FORGE_STORE_DIRECTORY
    : null;
  const store = storeDirectory ?? (override === null ? credentialStoreDirectory() : resolve(override));
  try {
    ensureStoreDirectory(store, { lines });
  } catch (error) {
    if (error instanceof InitError) throw error;
    throw new InitError(
      'IAM_SECRET_STORE_UNWRITABLE',
      `init: 凭据目录不可用（${store}）：${error?.code ?? error?.message ?? 'UNKNOWN'}`,
      '检查该目录的所有者与权限；不要用 sudo 运行本脚本——sudo 会把记录写进 root 家目录，员工登录时读不到。修复后重跑本脚本。',
    );
  }
  return { runScript, cli, store };
}

async function provisionIamClientSecret({ scriptExec, exec, profile, release, lines, fetchImpl = fetch, storeDirectory, onCredentialWrite, retainSecretSource = false, issuer: pendingIssuer }) {
  const secret = release.secret;
  if (secret === null) return { status: 'absent' };
  if (secret.path === null) {
    lines.push('IAM 客户端密钥：交付目录内已无密钥文件，跳过预置（视为已预置；若登录报 IAM_CLIENT_AUTH_UNVERIFIED，请管理员重新下发密钥）。');
    return { status: 'already-removed' };
  }
  const issuer = pendingIssuer == null ? await resolveSecretIssuer(secret.binding, fetchImpl) : await pendingIssuer;
  const { runScript, cli, store } = await provisionTarget({ scriptExec, exec, profile, storeDirectory, lines });
  const args = [
    cli, 'client-secret', 'set',
    '--issuer', issuer,
    '--client-id', secret.binding.clientId,
    '--method', secret.binding.clientAuthMethod,
    '--ref', secret.binding.clientSecretRef,
    '--if-unchanged',
  ];
  let result;
  try {
    onCredentialWrite?.();
    result = await runScript(args, {
      timeout: PROVISION_TIMEOUT_MS,
      shell: false,
      input: secret.bytes,
      env: { ...process.env, HELUO_FORGE_STORE_DIRECTORY: store },
    });
  } catch (error) {
    throw new InitError(
      'IAM_CLIENT_SECRET_PROVISION_FAILED',
      `init: 写入本机凭据库失败（${error?.code ?? error?.message ?? 'UNKNOWN'}）`,
      '密钥文件仍保留在交付目录；按提示修复后重跑本脚本即可重新预置。',
    );
  }
  if (!Number.isInteger(result?.code)) {
    throw new InitError('IAM_CLIENT_SECRET_PROVISION_FAILED', 'init: 凭据写入未返回可核验的退出码，密钥文件保留在交付目录');
  }
  let reboundFrom;
  if (result.code !== 0) {
    const reason = reasonTail(result);
    const rebound = await rebindClientSecret({ scriptExec: runScript, cli, store, secret, issuer, lines });
    if (rebound.ok) reboundFrom = rebound.previous;
    if (!rebound.ok) {
      if (rebound.attempted.length > 0) {
        throw new InitError(
          'IAM_CLIENT_SECRET_BINDING_CONFLICT',
          `init: 引用「${secret.binding.clientSecretRef}」在本机凭据库里已绑定另一套 IAM 客户端配置，且候选旧 issuer 都没能更正（${rebound.attempted.join('；')}）`,
          `本包声明的 issuer 是 ${issuer}，clientId ${secret.binding.clientId}，method ${secret.binding.clientAuthMethod}。若旧绑定来自历史交付，用 client-secret replace --old-issuer <旧 issuer> --old-client-id ${secret.binding.clientId} --old-method ${secret.binding.clientAuthMethod} 手工更正，或在制包时加 --previous-issuer <旧 issuer> 重出；密钥文件保留在交付目录。`,
        );
      }
      const diagnostic = await diagnoseProvision({ scriptExec: runScript, args, bytes: secret.bytes });
      if (diagnostic.ok) {
        throw new InitError(
          'IAM_SECRET_STORE_UNHEALTHY',
          `init: 本机凭据存储不可用（${store}）：同一命令在全新临时目录下可以写入，说明问题在既有存储——目录所有者/权限、磁盘空间，或「${secret.binding.clientSecretRef}」已绑定过另一套客户端配置${reason === '' ? '' : `（CLI 原始报错：${reason}）`}`,
          '若确认是历史绑定，制包时加 --previous-issuer <旧 issuer> 重出，或在目标机用 client-secret replace --old-issuer/--old-client-id/--old-method 更正；否则备份并移走该目录（或检查其权限）后重跑。密钥文件保留在交付目录。',
        );
      }
      throw new InitError(
        'IAM_CLIENT_SECRET_PROVISION_FAILED',
        `init: 写入本机凭据库失败（退出码 ${result.code}）${reason === '' ? '' : `：${reason}`}${diagnostic.reason === '' ? '' : `；空目录诊断同样失败（${diagnostic.reason}）`}`,
        '密钥文件仍保留在交付目录；修复凭据存储（磁盘空间、权限、keyring）后重跑本脚本，或用交付目录 INSTALL.md 里的手工命令预置。',
      );
    }
  }
  if (!retainSecretSource) rmSync(secret.path, { force: true });
  if (release.desktopArchiveStaged === true) removeLegacyDesktopSecret(release, lines);
  const disposition = retainSecretSource ? '系统包继续管理原交付文件' : '交付目录内密钥文件已删除';
  lines.push(`IAM 客户端密钥：已写入本机凭据库（issuer ${issuer}，引用 ${secret.binding.clientSecretRef}），${disposition}`);
  const scope = [issuer, secret.binding.clientId, secret.binding.clientAuthMethod, secret.binding.clientSecretRef];
  return {
    status: 'provisioned',
    ...(reboundFrom === undefined ? {} : { reboundFrom }),
    ...(release.desktopArchiveStaged === true && !retainSecretSource ? {
      scopeDigest: createHash('sha256').update(JSON.stringify(scope)).digest('hex'),
    } : {}),
  };
}

/**
 * 把密钥清单里不属于 IAM 客户端密钥的各条写入本机凭据库：每条经已安装插件 CLI 的内部入口
 * （单条 `--deliver-secret --ref`，多条 `--deliver-secrets`）由标准输入送入。这是此类引用
 * 唯一的写入途径——员工包交付的密钥没有供管理员手工预置的命令。多条合并只发生在 Windows
 * 一次交付多个这类密钥时，经一个进程依次写入并逐条回报结果；IAM 客户端密钥有自己的命令、
 * 记录域与维护锁语义，不进入此入口。成功后删除交付目录里的密钥文件；任何一条失败都保留文件
 * 并以错误码中止。
 *
 * @returns {Promise<Array<{ref: string, status: 'provisioned'|'already-removed'}>>}
 */
async function provisionDeliveredCredentials({ scriptExec, exec, profile, release, lines, storeDirectory, retainSecretSource = false }) {
  const entries = release.credentials ?? [];
  if (entries.length === 0) return [];
  const pending = entries.filter((entry) => entry.path !== null);
  const target = pending.length > 0 ? await provisionTarget({ scriptExec, exec, profile, storeDirectory, lines }) : null;
  const delivered = new Set();
  if (pending.length === 1) {
    const entry = pending[0];
    let result;
    // 不调用 `onCredentialWrite`：它标记的是 IAM 客户端凭据是否已经开始写入，安装器据此
    // 在写入状态不明时保留维护锁。这里每一条都是单条事务、可以重跑的写入，失败时状态
    // 是明确的——没写进去，文件还在——按普通的预置失败处理。
    try {
      result = await target.runScript([target.cli, DELIVER_SECRET_ARG, '--ref', entry.ref, '--if-unchanged'], {
        timeout: PROVISION_TIMEOUT_MS,
        shell: false,
        input: entry.bytes,
        env: { ...process.env, HELUO_FORGE_STORE_DIRECTORY: target.store },
      });
    } catch (error) {
      throw new InitError(
        'SECRET_PROVISION_FAILED',
        `init: 写入凭据「${entry.ref}」失败（${error?.code ?? error?.message ?? 'UNKNOWN'}）`,
        '密钥文件仍保留在交付目录；按提示修复后重跑本脚本即可重新预置。',
      );
    }
    if (result?.code !== 0) {
      const reason = reasonTail(result);
      throw new InitError(
        'SECRET_PROVISION_FAILED',
        `init: 写入凭据「${entry.ref}」失败（退出码 ${typeof result?.code === 'number' ? result.code : '未知'}）${reason === '' ? '' : `：${reason}`}`,
        '密钥文件仍保留在交付目录；修复凭据存储（磁盘空间、权限、keyring）后重跑本脚本。',
      );
    }
    delivered.add(entry.ref);
  } else if (pending.length > 1) {
    const payload = JSON.stringify({
      schema: 'heluo-delivered-secrets/1',
      entries: pending.map((entry) => ({ ref: entry.ref, valueBase64: Buffer.from(entry.bytes).toString('base64') })),
    });
    let result;
    try {
      result = await target.runScript([target.cli, DELIVER_SECRETS_ARG, '--if-unchanged'], {
        timeout: PROVISION_TIMEOUT_MS,
        shell: false,
        input: payload,
        env: { ...process.env, HELUO_FORGE_STORE_DIRECTORY: target.store },
      });
    } catch (error) {
      throw new InitError(
        'SECRET_PROVISION_FAILED',
        `init: 写入凭据「${pending[0].ref}」失败（${error?.code ?? error?.message ?? 'UNKNOWN'}）`,
        '密钥文件仍保留在交付目录；按提示修复后重跑本脚本即可重新预置。',
      );
    }
    const reported = new Map();
    for (const line of String(result?.stdout ?? '').split('\n')) {
      if (line.trim() === '') continue;
      try {
        const parsed = JSON.parse(line);
        if (typeof parsed?.ref === 'string' && (parsed.status === 'written' || parsed.status === 'unchanged') && !reported.has(parsed.ref)) {
          reported.set(parsed.ref, parsed.status);
        }
      } catch {
        // Only structured result lines are accepted; raw output never names a written reference.
      }
    }
    let failed = pending.find((entry) => !reported.has(entry.ref)) ?? null;
    if (result?.code !== 0 || failed !== null) {
      const entry = failed ?? pending.at(-1);
      const reason = reasonTail(result);
      const detail = result?.code !== 0
        ? `（退出码 ${typeof result?.code === 'number' ? result.code : '未知'}）${reason === '' ? '' : `：${reason}`}`
        : '（执行器未报告该引用的写入结果）';
      throw new InitError(
        'SECRET_PROVISION_FAILED',
        `init: 写入凭据「${entry.ref}」失败${detail}`,
        '密钥文件仍保留在交付目录；修复凭据存储（磁盘空间、权限、keyring）后重跑本脚本。',
      );
    }
    for (const entry of pending) delivered.add(entry.ref);
  }
  const results = [];
  for (const entry of entries) {
    if (entry.path === null) {
      lines.push(`密钥「${entry.ref}」：交付目录内已无密钥文件，跳过预置（视为已预置）。`);
      results.push({ ref: entry.ref, status: 'already-removed' });
      continue;
    }
    if (!delivered.has(entry.ref)) continue;
    if (!retainSecretSource) rmSync(entry.path, { force: true });
    lines.push(`密钥「${entry.ref}」：已写入本机凭据库，${retainSecretSource ? '系统包继续管理原交付文件' : '交付目录内密钥文件已删除'}`);
    results.push({ ref: entry.ref, status: 'provisioned' });
  }
  return results;
}

/**
 * 把交付包里的密钥写进本机 Host 凭据库：先 IAM 客户端密钥，再清单里其余各条。
 *
 * IAM 那一条保留了它的全部流程（Discovery 解析、换绑定、失败诊断）。清单里没有其余
 * 各条时，结论与只有 IAM 客户端密钥时相同；有时多一个 `secrets`，只列引用名与每条的状态。
 */
export async function provisionClientSecret(input) {
  const iam = await provisionIamClientSecret(input);
  if ((input.release.credentials ?? []).length === 0) return iam;
  const credentials = await provisionDeliveredCredentials(input);
  return {
    ...iam,
    secrets: [
      ...(input.release.secret === null ? [] : [{ ref: input.release.secret.binding.clientSecretRef, status: iam.status }]),
      ...credentials,
    ],
  };
}

export function inspectProfile({ profile, env = {}, home = homedir() }) {
  if (profile !== DESKTOP_PROFILE) {
    throw new InitError(
      'PROFILE_INVALID',
      `init: 不支持的 profile「${profile}」`,
      '只接受桌面应用独占的 heluo-desktop；本机 Web 版与启动器自装已退役。',
    );
  }
  const dshHome = dshHomeOf(env, home);
  const dir = join(dshHome, 'profiles', profile);
  const manifestPath = join(dir, 'package.json');
  if (!existsSync(manifestPath)) {
    throw new InitError('PROFILE_MISSING', `init: profile「${profile}」尚未初始化（缺少 profiles/${profile}/package.json）`, '该 profile 由桌面应用首次启动时创建：打开小原 Work 桌面应用完成首启；维护命令须在首启完成后执行。');
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    throw new InitError('PROFILE_INVALID', `init: profiles/${profile}/package.json 无法解析`, '修复或重建该 profile 后重跑；脚本不会覆盖它。');
  }
  return { name: profile, dir, manifestPath, manifest, dshHome };
}

function installedManifestOf(profile, packageName = ENTRY_PACKAGE) {
  const path = join(profile.dir, 'node_modules', ...packageName.split('/'), 'package.json');
  try {
    const manifest = JSON.parse(readFileSync(path, 'utf8'));
    return manifest?.name === packageName ? manifest : null;
  } catch {
    return null;
  }
}

function installedVersionOf(profile, packageName = ENTRY_PACKAGE) {
  const version = installedManifestOf(profile, packageName)?.version;
  return typeof version === 'string' && version !== '' ? version : null;
}

function profileAligned(profile, packageName = ENTRY_PACKAGE) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
  } catch {
    return { dependencies: false, bundles: false };
  }
  const dependencies = manifest?.dependencies?.[packageName] !== undefined;
  const bundles = Array.isArray(manifest?.dsh?.profile?.bundles) && manifest.dsh.profile.bundles.includes(packageName);
  return { dependencies, bundles };
}

function verificationPoints(profile, packages = [ENTRY_PACKAGE], foundation = null) {
  if (foundation !== null) return [
    `核验点：实际 dsh --version 必须等于 ${foundation.verifiedDsh}`,
    `核验点：目标 profile 的 --dump-config 中底座、O3 行与所选扩展门禁必须满足契约，包版本、选择和归档须一致`,
    '核验点：有效配置不是运行挂载证据；安装器只报 mounted=unknown',
  ];
  return [
    `核验点：L1 安装命令退出码为 0`,
    `核验点：L2 dsh --profile ${profile.name} --dump-config 含 ${packages.join('、')}，且 profile dependencies 与 dsh.profile.bundles 对齐`,
    '核验点：L3 运行期挂载不在脚本内断言——启动宿主后在「设置 → 插件」确认，脚本只报 mounted=unknown',
  ];
}

/** 安装时刻留存的制品证据文件名；只放在 profile 目录下，不进 profile 清单。 */
export const INSTALL_RECORD_FILE = '.heluo-enterprise-install.json';
export const ENGINEERING_INSTALL_RECORD_FILE = '.heluo-engineering-install.json';
export const ENGINEERING_STATE_FILE = '.heluo-engineering-state.json';
const XIAOYUAN_INSTALL_RECORD = '.heluo-xiaoyuan-install.json';
const XIAOYUAN_PENDING_SELECTION = '.heluo-xiaoyuan-pending-selection.json';

/** 伴随包清单文件名与目录：与 `scripts/lib/companion-manifest.mjs` 同一格式。 */
export const COMPANION_MANIFEST_FILE = 'companions.json';
export const COMPANION_FORMAT_VERSION = 1;
const COMPANION_DIRECTORY = 'companions';

/**
 * 伴随包的安装回执文件名。包名里的 `/` 换成 `--`、去掉前导 `@`：
 * `@a/b` → `.heluo-companion-a--b.json`。回执在 profile 目录下与套件回执并列。
 */
export function companionInstallRecordFile(packageName) {
  return `.heluo-companion-${String(packageName).replace(/^@/u, '').split('/').join('--')}.json`;
}
const CLI_TARGET_FILE = '.heluo-iam-cli-target.json';

const installedPackageDir = (profile, packageName = ENTRY_PACKAGE) => join(profile.dir, 'node_modules', ...packageName.split('/'));

/**
 * 已安装包目录的内容摘要：按相对路径排序后逐文件喂入「路径 + 字节」。
 * 符号链接只喂链接目标文本（不跟随），避免跟随到目录外或漏算被替换的链接。
 * 只用于判断"安装后有没有被改动"，同一份内容必得同一摘要。
 */
function installedTreeEntries(dir) {
  const entries = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) entries.push({ path, kind: 'file' });
      else if (entry.isSymbolicLink()) entries.push({ path, kind: 'link' });
      else entries.push({ path, kind: 'other' });
    }
  };
  walk(dir);
  entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  return entries;
}

function hashInstalledEntry(hash, dir, { path, kind }, content) {
  hash.update(`${kind}\0${relative(dir, path).split(sep).join('/')}\0`);
  hash.update(content);
  hash.update('\0');
}

function installedTreeSha256(dir) {
  const hash = createHash('sha256');
  for (const entry of installedTreeEntries(dir)) {
    hashInstalledEntry(hash, dir, entry, entry.kind === 'link' ? readlinkSync(entry.path) : readFileSync(entry.path));
  }
  return hash.digest('hex');
}

// Keep the same canonical bytes as the installer, but leave the shell's event
// loop free while the installed files are read. Never follow a symlink.
async function workspaceTreeSha256(dir, signal) {
  const entries = installedTreeEntries(dir);
  const hash = createHash('sha256');
  const batchSize = 8;
  for (let i = 0; i < entries.length; i += batchSize) {
    signal?.throwIfAborted();
    const batch = entries.slice(i, i + batchSize);
    const contents = await Promise.all(batch.map(({ path, kind }) => {
      if (kind === 'link') return readlink(path);
      if (kind !== 'file') throw verifyFailure('底座目录含特殊文件');
      return readFile(path, { signal });
    }));
    batch.forEach((entry, index) => hashInstalledEntry(hash, dir, entry, contents[index]));
  }
  return hash.digest('hex');
}

const installRecordPath = (profile, recordFile = INSTALL_RECORD_FILE) => join(profile.dir, recordFile);

/** 读取安装时刻证据；缺失、损坏或不是本插件的记录一律当作"没有证据"。 */
function readInstallRecord(profile, packageName = ENTRY_PACKAGE, recordFile = INSTALL_RECORD_FILE) {
  const path = installRecordPath(profile, recordFile);
  if (!existsSync(path)) return null;
  let record;
  try {
    record = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  if (record === null || typeof record !== 'object') return null;
  if (record.package !== packageName) return null;
  if (typeof record.version !== 'string') return null;
  if (typeof record.tarballSha256 !== 'string' || typeof record.installedTreeSha256 !== 'string') return null;
  return record;
}

/**
 * 安装成功后写证据：记下"这次装进去的是哪份 tgz、装完的目录内容是什么"。
 * 下次同版本重跑据此判断已安装的是不是同一制品；写不了就返回 null（下次只能报无法确认）。
 */
function writeInstallRecord(profile, release, packageName = ENTRY_PACKAGE, recordFile = INSTALL_RECORD_FILE) {
  const dir = installedPackageDir(profile, packageName);
  if (!existsSync(dir)) return null;
  let tree;
  try {
    tree = installedTreeSha256(dir);
  } catch {
    return null;
  }
  const record = {
    schema: 1,
    package: packageName,
    version: release.version,
    tarballName: release.tarballName,
    tarballSha256: release.sha256,
    installedTreeSha256: tree,
    installedAt: new Date().toISOString(),
  };
  try {
    writeFileSync(installRecordPath(profile, recordFile), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  } catch {
    return null;
  }
  return record;
}

/**
 * 判断"已安装的就是这份交付"。
 *
 * 判据是**安装时刻留存的证据 + 已安装文件本身**，而不是 profile 里 `file:` 路径上
 * 当前的文件：管理员把新交付物放到同一路径、版本号不变时，旧包仍装在 node_modules
 * 里，按路径当前内容比对会把旧安装误判成新交付。
 *
 * 依次核对：证据存在且版本相同 → 证据里的 tgz 摘要等于本次交付（不等即冲突）→
 * 已安装目录内容摘要等于证据记录（安装后被改动则无法确认）。任一环节拿不到可信
 * 证据都返回 unconfirmed，不把版本相同当作制品一致。摘要本身来自交付包（自证），
 * 只能证明字节一致，不证明来源。
 *
 * @returns {{identity: 'confirmed'|'conflict'|'unconfirmed', detail: string}}
 */
function artifactIdentityOf(profile, release, packageName = ENTRY_PACKAGE, recordFile = INSTALL_RECORD_FILE) {
  const dir = installedPackageDir(profile, packageName);
  if (!existsSync(dir)) {
    return { identity: 'unconfirmed', detail: `profile 的 node_modules 里没有已安装的插件目录（${dir}），无法核对已安装内容` };
  }
  const record = readInstallRecord(profile, packageName, recordFile);
  if (record === null) {
    return {
      identity: 'unconfirmed',
      detail: `profile 里没有安装时刻的制品证据（profiles/${profile.name}/${recordFile} 缺失或不可读；可能由宿主 CLI 或旧版脚本安装），无法证明已安装内容与本次交付一致`,
    };
  }
  if (record.version !== release.version) {
    return { identity: 'unconfirmed', detail: `安装时刻记录的版本为 ${record.version}，与交付版本 ${release.version} 不同，无法核对` };
  }
  if (record.tarballSha256 !== release.sha256) {
    return {
      identity: 'conflict',
      detail: `安装时刻记录的制品摘要（${record.tarballSha256}）与本次交付（${release.sha256}）不一致；同一路径上的文件可能已被替换`,
    };
  }
  let tree;
  try {
    tree = installedTreeSha256(dir);
  } catch {
    return { identity: 'unconfirmed', detail: `读取已安装包内容失败（${dir}），无法核对` };
  }
  if (tree !== record.installedTreeSha256) {
    return { identity: 'unconfirmed', detail: `已安装包内容与安装时刻记录不一致（${dir}），安装后被改动或损坏，无法核对` };
  }
  return { identity: 'confirmed', detail: `安装时刻记录与已安装内容一致（tgz 摘要 ${record.tarballSha256.slice(0, 12)}…，${dir}）` };
}

/** 启动提示：安装由桌面应用触发，运行期挂载要在应用内确认。 */
function nextStepLine() {
  return `下一步：打开小原 Work 桌面应用，在「设置 → 插件」确认 ${ENTRY_PACKAGE} 已加载。`;
}

function defaultExec() {
  return (bin, args, options) => {
    const { input, ...rest } = options ?? {};
    // 需要往子进程 stdin 送数据（预置客户端密钥时）只能走 spawn：execFile 不提供 stdin。
    if (input === undefined) {
      return new Promise((settle) => {
        execFile(bin, args, { ...rest, shell: false }, (error, stdout, stderr) => {
          settle({
            code: error === null ? 0 : typeof error.code === 'number' ? error.code : 1,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? ''),
          });
        });
      });
    }
    return new Promise((settle) => {
      const child = spawn(bin, args, { ...rest, shell: false });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', (error) => {
        settle({ code: 1, stdout, stderr: `${stderr}${error?.message ?? ''}` });
      });
      child.on('close', (code) => {
        settle({ code: typeof code === 'number' ? code : 1, stdout, stderr });
      });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    });
  };
}

const resolveExec = (exec) => (typeof exec === 'function' ? exec : defaultExec());

async function runStep(exec, launch, args, timeout, failureCode, { env, input } = {}) {
  let result;
  try {
    result = await exec(launch.bin, [...launch.prefix, ...args], {
      timeout,
      shell: false,
      ...(env === undefined ? {} : { env }),
      ...(input === undefined ? {} : { input }),
    });
  } catch (error) {
    const reason = typeof error?.code === 'string' ? error.code : (error?.message ?? 'UNKNOWN');
    throw new InitError(failureCode, `init: 调用 dsh 失败（${reason}）`, '确认 --dsh 指向可用的 dsh（原生可执行文件或 npm 的 dsh.cmd）、宿主未在升级中，再重跑。');
  }
  return {
    code: typeof result?.code === 'number' ? result.code : 1,
    stdout: String(result?.stdout ?? ''),
    stderr: String(result?.stderr ?? ''),
  };
}

/**
 * 只说明「代码走到哪儿」的行：调用栈的一帧、源码位置、源码下方的插入符，或 Node 的版本尾注。
 * 进程因未捕获异常退出时，这些行占满输出末尾，真正的报错行排在它们前面。
 */
const WHERE_LINE = /^(?:at\s.*:\d+(?::\d+)?\)?|file:\/\/\S+:\d+(?::\d+)?|\^+|Node\.js v\d.*)$/u;

/** 一行最多带走的字数。各行分别截断，末尾的报错行不会被前面较长的行挤掉。 */
const REASON_LINE_LIMIT = 160;

/**
 * 取子进程输出的最后几行有效文本。宿主自己知道失败原因（如 `'pnpm' is not
 * recognized`），只回退出码会让员工和排障者都看不出根因，这里把它带回结论里。
 * 只说明代码位置的行不算有效文本。
 *
 * @param {{stdout: string, stderr: string}} result
 * @returns {string} 单行摘要；无输出时为空串
 */
export function reasonTail(result) {
  const lines = `${result.stderr}\n${result.stdout}`
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !WHERE_LINE.test(line));
  return lines
    .slice(-3)
    .map((line) => (line.length > REASON_LINE_LIMIT ? `${line.slice(0, REASON_LINE_LIMIT - 1)}…` : line))
    .join(' / ');
}

function formatPackageFailure(action, result) {
  const reason = reasonTail(result);
  const code = pnpmErrorCode(result);
  return `init: ${action}（退出码 ${result.code}）${code === null ? '' : `：${code}`}${reason === '' ? '' : `：${reason}`}`;
}

const PRESERVED_PM_CONFIG_KEYS = new Set([
  'pnpm_config_store_dir',
  'pnpm_config_cache_dir',
  'pnpm_config_global_pnpmfile',
  'npm_config_store_dir',
  'npm_config_cache_dir',
  'npm_config_global_pnpmfile',
]);

const NO_OFFLINE_META_CODE = 'ERR_PNPM_NO_OFFLINE_META';
const DEFAULT_REGISTRY = 'https://registry.npmjs.org/';
const REGISTRY_CONFIG_TIMEOUT_MS = 30_000;
const LOCAL_DEPENDENCY_SPEC = /^(?:file:|link:|portal:)/iu;
const REGISTRY_CONFIG_KEY = /^(?:registry|@[^:\s]+:registry)$/iu;
const NPM_CONFIG_REGISTRY_ENV = /^(?:npm_config_|pnpm_config_)(registry|@[^:=\s]+:registry)$/iu;

/**
 * profile 清单里是否有需要向 registry 解析元数据的依赖。受管交付应只留下
 * `file:`、`link:` 等本地依赖；工具链安装等非受管通道会写入 registry 依赖，
 * 隔离环境需要为它们保留当初使用的 registry 配置，否则离线查询必然查不到缓存。
 */
function profileNeedsRegistryMetadata(profile) {
  if (profile === undefined || profile === null) return false;
  let manifest = profile.manifest;
  if (typeof profile.manifestPath === 'string') {
    try {
      manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
    } catch {
      // 保留 inspectProfile 读到的快照；清单不可读时按无 registry 依赖处理。
    }
  }
  for (const field of ['dependencies', 'optionalDependencies']) {
    const dependencies = manifest?.[field];
    if (dependencies === null || typeof dependencies !== 'object' || Array.isArray(dependencies)) continue;
    for (const spec of Object.values(dependencies)) {
      if (typeof spec === 'string' && spec.trim() !== '' && !LOCAL_DEPENDENCY_SPEC.test(spec.trim())) return true;
    }
  }
  return false;
}

function sanitizedRegistryUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed === '' || /[\r\n\0]/u.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    if (url.username !== '' || url.password !== '') {
      // 只保留源地址；鉴权信息不得进入临时配置或日志。
      url.username = '';
      url.password = '';
      return url.toString();
    }
  } catch {
    return null;
  }
  return trimmed;
}

function registryConfigFromEntries(entries) {
  const values = new Map();
  for (const [rawKey, rawValue] of entries) {
    if (typeof rawKey !== 'string' || !REGISTRY_CONFIG_KEY.test(rawKey.trim())) continue;
    const key = rawKey.trim().toLowerCase();
    const value = sanitizedRegistryUrl(rawValue);
    if (value !== null) values.set(key, value);
  }
  if (!values.has('registry')) values.set('registry', DEFAULT_REGISTRY);
  const scoped = [...values.entries()].filter(([key]) => key !== 'registry').sort(([left], [right]) => left.localeCompare(right));
  const lines = [`registry=${values.get('registry')}`, ...scoped.map(([key, value]) => `${key}=${value}`)];
  return {
    lines,
    registries: [...new Set(values.values())],
    defaultRegistry: values.get('registry'),
    scoped: scoped.map(([key]) => key),
  };
}

function readNpmrcRegistryEntries(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  const entries = [];
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';') || line.startsWith('[')) continue;
    const equals = line.indexOf('=');
    if (equals <= 0) continue;
    const key = line.slice(0, equals).trim();
    if (!REGISTRY_CONFIG_KEY.test(key)) continue;
    let value = line.slice(equals + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    entries.push([key, value]);
  }
  return entries;
}

function envValueOf(env, name) {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(env ?? {})) {
    if (key.toLowerCase() === target && typeof value === 'string' && value !== '') return value;
  }
  return null;
}

function registryConfigFromEnvironment(env, profile) {
  const entries = [];
  const home = envValueOf(env, 'HOME') ?? envValueOf(env, 'USERPROFILE') ?? homedir();
  const globalConfig = envValueOf(env, 'npm_config_globalconfig') ?? envValueOf(env, 'pnpm_config_globalconfig');
  if (globalConfig !== null) entries.push(...readNpmrcRegistryEntries(globalConfig));
  const userConfig = envValueOf(env, 'npm_config_userconfig') ?? envValueOf(env, 'pnpm_config_userconfig') ?? join(home, '.npmrc');
  entries.push(...readNpmrcRegistryEntries(userConfig));
  if (typeof profile?.dir === 'string') entries.push(...readNpmrcRegistryEntries(join(profile.dir, '.npmrc')));
  for (const [key, value] of Object.entries(env ?? {})) {
    if (typeof value !== 'string' || value === '') continue;
    const match = NPM_CONFIG_REGISTRY_ENV.exec(key);
    if (match === null) continue;
    entries.push([match[1], value]);
  }
  return registryConfigFromEntries(entries);
}

/**
 * 解析工具链当初使用的 registry 配置（默认源与 scoped 源，均为脱敏地址）。
 * 优先经宿主的 `dsh plugin ... config list --json` 读取实际生效配置；读取失败时
 * 回退为只从 `.npmrc` 文件与环境变量中提取 registry 行，不启动包操作、不记录完整配置。
 *
 * @param {{profile?: object, env?: Record<string,string|undefined>, exec?: Function, launch?: object}} input
 */
export async function resolveEffectiveRegistryConfig({ profile = null, env = process.env, exec = null, launch = null } = {}) {
  if (typeof exec === 'function' && launch !== null && typeof launch?.bin === 'string') {
    try {
      const result = await exec(launch.bin, [...launch.prefix, 'plugin', '--profile', profile.name, 'config', 'list', '--json'], {
        timeout: REGISTRY_CONFIG_TIMEOUT_MS,
        shell: false,
        env,
      });
      if (result?.code === 0) {
        const parsed = JSON.parse(String(result.stdout ?? '').trim());
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          const entries = Object.entries(parsed).filter(([key]) => REGISTRY_CONFIG_KEY.test(key));
          if (entries.length > 0) return registryConfigFromEntries(entries);
        }
      }
    } catch {
      // 用户配置可能含非法选项；下一次尝试静态提取 registry 行。
    }
  }
  return registryConfigFromEnvironment(env, profile);
}

function createIsolatedPackageManagerRunner({ env, exec, launch, profile }) {
  let registryPromise = null;
  const loadRegistryConfig = () => {
    if (registryPromise === null) {
      registryPromise = resolveEffectiveRegistryConfig({ profile, env, exec, launch }).catch(() => null);
    }
    return registryPromise;
  };
  const runIsolated = (run) => withIsolatedPackageManagerEnv(env, run, {
    needsRegistryMetadata: () => profileNeedsRegistryMetadata(profile),
    loadRegistryConfig,
  });
  runIsolated.registryConfig = loadRegistryConfig;
  return runIsolated;
}

/**
 * 为桌面/受管本地包操作隔离用户 `.npmrc` 与冲突的 `npm_config_*`/`pnpm_config_*` 环境变量。
 * 只用于离线安装、成员钉定、回滚与版本查询，不影响工具链源配置与用户日常终端环境。
 *
 * profile 没有 registry 依赖时维持空配置 + 哑源；有 registry 依赖时（例如已装过
 * 研发 CLI 工具链）生成只含 registry 行的最小配置，并继续用 `offline=true` 禁止联网。
 *
 * @template T
 * @param {Record<string, string|undefined>} env
 * @param {(isolatedEnv: Record<string, string>) => Promise<T>|T} run
 * @param {{profile?: object, exec?: Function, launch?: object, needsRegistryMetadata?: Function, loadRegistryConfig?: Function, registryConfig?: object}} [options]
 * @returns {Promise<T>}
 */
export async function withIsolatedPackageManagerEnv(env, run, options = {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'heluo-npmrc-'));
  const configPath = join(scratch, 'isolated-npmrc');
  const needsRegistry = options.registryConfig !== undefined
    || (typeof options.needsRegistryMetadata === 'function'
      ? options.needsRegistryMetadata() === true
      : profileNeedsRegistryMetadata(options.profile));
  let registryConfig = options.registryConfig ?? null;
  if (needsRegistry && registryConfig === null) {
    try {
      if (typeof options.loadRegistryConfig === 'function') registryConfig = await options.loadRegistryConfig();
      else if (options.profile !== undefined) {
        registryConfig = await resolveEffectiveRegistryConfig({ profile: options.profile, env, exec: options.exec, launch: options.launch });
      }
    } catch {
      registryConfig = null;
    }
  }
  const registryLines = Array.isArray(registryConfig?.lines) ? registryConfig.lines.filter((line) => typeof line === 'string' && line !== '') : [];
  const useRegistryConfig = needsRegistry && registryLines.length > 0;
  writeFileSync(configPath, useRegistryConfig ? `${registryLines.join('\n')}\n` : '', { mode: 0o600 });
  const isolated = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    if (value === undefined) continue;
    if (/^(?:npm|pnpm)_config_/iu.test(key) && !PRESERVED_PM_CONFIG_KEYS.has(key.toLowerCase())) continue;
    isolated[key] = value;
  }
  isolated.npm_config_userconfig = configPath;
  isolated.pnpm_config_userconfig = configPath;
  isolated.npm_config_globalconfig = configPath;
  isolated.pnpm_config_globalconfig = configPath;
  isolated.npm_config_offline = 'true';
  isolated.pnpm_config_offline = 'true';
  if (!useRegistryConfig) {
    isolated.npm_config_registry = 'http://127.0.0.1:9';
    isolated.pnpm_config_registry = 'http://127.0.0.1:9';
  }
  try {
    return await run(isolated);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function offlineMetaError(action, result, registryConfig) {
  const output = `${result?.stderr ?? ''}\n${result?.stdout ?? ''}`;
  const match = /Failed to resolve (.+?) in package (?:mirror|directory)/u.exec(output);
  const dependency = match === null ? 'registry 依赖' : match[1].trim();
  const detail = reasonTail(result);
  const sources = Array.isArray(registryConfig?.registries) && registryConfig.registries.length > 0
    ? registryConfig.registries.join('、')
    : '未解析到 registry 配置';
  return new InitError(
    'PROFILE_OFFLINE_META_MISSING',
    `init: ${action}（退出码 ${result.code}）：本地缺少 ${dependency} 的离线元数据（${NO_OFFLINE_META_CODE}），本次使用的源：${sources}${detail === '' ? '' : `；${detail}`}`,
    '确认该依赖使用的企业 npm 源未变化、本机 pnpm 元数据缓存未被清理后重试；也可以使用“重置并重试”重新准备 profile。',
  );
}

function packageFailureError(action, result, { failureCode = 'INSTALL_FAILED', next = undefined, registryConfig = null } = {}) {
  if (pnpmErrorCode(result) === NO_OFFLINE_META_CODE) return offlineMetaError(action, result, registryConfig);
  return new InitError(failureCode, formatPackageFailure(action, result), next);
}

/**
 * 用官方宿主的 `--dump-config` 创建 profile 模板；不启动服务。
 *
 * `heluo-desktop` 不是宿主自带的名字，宿主只为 shipped 名字准备模板，因此从官方 web
 * 模板复制（`--from-default-profile web`）。只在目录不存在时调用。
 */
async function createProfile({ exec, launch, name, lines, env }) {
  const args = ['--profile', name, '--from-default-profile', 'web', '--dump-config'];
  const result = await runStep(exec, launch, args, VERIFY_TIMEOUT_MS, 'PROFILE_CREATE_FAILED', { env });
  if (result.code !== 0) {
    throw new InitError(
      'PROFILE_CREATE_FAILED',
      `init: 创建 profile「${name}」失败（dsh --dump-config 退出码 ${result.code}）`,
      '确认应用安装完整、DSH_HOME 可写后重开应用；脚本不会覆盖已有 profile。',
    );
  }
  lines.push(`profile：已用官方宿主创建 ${name} 模板（--dump-config，未启动服务）`);
  return result.stdout;
}

// The pinned DSH emits block-style YAML from the already composed Loader entries.
// Decode only its row envelope (not arbitrary YAML or plugin configs). Unknown
// field shapes never count as evidence; in particular expressions are not booleans.
function dumpScalar(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (/^[A-Za-z0-9@._:/+%-]+$/u.test(value) || /^file:\/\/\S+$/u.test(value)) return value;
  if (/^'(?:[^']|'')*'$/u.test(value)) return value.slice(1, -1).replaceAll("''", "'");
  if (value.startsWith('"')) {
    try { return JSON.parse(value); } catch { /* Unsupported quoted scalar. */ }
  }
  return undefined;
}

function dumpRows(text) {
  const lines = text.split(/\r?\n/u);
  const scalarKeys = new Set(['id', 'name', 'disabled', 'group']);
  function parseRows(start, end, indent) {
    const rows = [];
    const pad = ' '.repeat(indent);
    for (let index = start; index < end; ) {
      const line = lines[index];
      if (!line.startsWith(`${pad}- `)) { index += 1; continue; }
      const fields = new Map();
      const required = [];
      let configStart = -1;
      let configEnd = -1;
      let field;
      let ambiguous = false;
      let hasCustomConfig = false;
      do {
        const rowLine = lines[index];
        const key = /^(\S+?):(?: (.*))?$/u.exec(rowLine.slice(indent + 2));
        if (index === start || rowLine[indent] === '-' || rowLine[indent + 2] !== ' ') {
          if (field === 'config') configEnd = index;
          field = key?.[1];
          if (scalarKeys.has(field)) {
            if (fields.has(field)) ambiguous = true;
            let value = key[2] ?? '';
            if (field === 'name' && value === '>-' && lines[index + 1]?.startsWith(`${pad}    `)
              && !lines[index + 2]?.startsWith(`${pad}    `)) {
              // js-yaml folds an overlong file URL into one continuation line.
              value = lines[index + 1].slice(indent + 4);
            }
            fields.set(field, dumpScalar(value));
          }
          if (field === 'config') {
            hasCustomConfig ||= key[2] !== '{}';
            if (key[2] === undefined) configStart = index + 1;
          }
          if (field === 'inject' && key[2] !== undefined) field = undefined;
        } else if (field === 'inject' && rowLine[indent + 4] !== ' ') {
          const text = rowLine.slice(indent + 4);
          const item = /^([^:]+): true$/u.exec(text) ?? /^- (\S+)$/u.exec(text);
          if (item !== null) required.push(dumpScalar(item[1]));
        }
        index += 1;
      } while (index < end && lines[index].startsWith(`${pad}  `));
      if (field === 'config') configEnd = index;
      rows.push({ fields, required, ambiguous, hasCustomConfig, children: fields.get('group') === true && configStart >= 0
        ? parseRows(configStart, configEnd, indent + 4) : [] });
    }
    return rows;
  }
  return parseRows(0, lines.length, 0);
}

const rowId = (row) => row.fields.get('id');
const rowName = (row) => row.fields.get('name');
// Path spelling can differ even for the same member (e.g. /var and
// /private/var on macOS). Only a genuine file URL resolving to the already
// checked suite entry is equivalent; never match by the package name alone.
function sameModule(actual, expected) {
  if (actual === expected) return true;
  if (typeof actual !== 'string' || !actual.startsWith('file:') || !expected.startsWith('file:')) return false;
  try {
    const url = new URL(actual);
    return url.search === '' && url.hash === '' && realpathSync(fileURLToPath(url)) === fileURLToPath(expected);
  } catch {
    return false;
  }
}
const rowEnabled = (row) => !row.ambiguous && (!row.fields.has('disabled') || row.fields.get('disabled') === false);
const rowToggleable = (row) => !row.ambiguous && (!row.fields.has('disabled') || typeof row.fields.get('disabled') === 'boolean');
const allRows = (rows) => rows.flatMap((row) => [row, ...allRows(row.children)]);

function verifyFailure(detail) {
  return new InitError('VERIFY_FAILED', `init: 安装后核验失败：${detail}`, '核对目标 profile 的有效配置、底座/扩展选择与旧覆盖层；安装器不会改写用户补丁。');
}

export function verifyFoundationDump(text, { version, engineering = false, standalone = [], inactiveStandalone = [], legacy = false, webGate = false } = {}) {
  const roots = dumpRows(text);
  const rows = allRows(roots);
  const assertRow = (id, name, pool = roots, validState = rowEnabled) => {
    const matches = rows.filter((row) => rowId(row) === id);
    if (matches.length !== 1 || !pool.includes(matches[0]) || !sameModule(rowName(matches[0]), name) || !validState(matches[0])) {
      throw verifyFailure(`有效配置中的 ${id} 缺失、重复、来源或启停状态不符`);
    }
    return matches[0];
  };
  for (const [id, name] of FOUNDATION_ROWS) {
    if (legacy && id === 'heluo-enterprise-base') continue;
    const row = assertRow(id, name);
    if (rows.filter((item) => rowName(item) === name).length !== 1 || row.fields.has('group')) {
      throw verifyFailure(`有效配置重复或改变了底座行 ${id}`);
    }
  }
  for (const id of OFFICIAL_ROWS) {
    const matches = rows.filter((row) => rowId(row) === id);
    if (matches.length !== 1 || !roots.includes(matches[0]) || matches[0].ambiguous || matches[0].fields.get('disabled') !== true) {
      throw verifyFailure(`有效配置中的 O3 行 ${id} 必须唯一且为字面量 disabled: true`);
    }
  }
  if (legacy) return;
  if (webGate) {
    for (const [id, name] of [['webserver', '@deepseek-ai/dsh-host-webserver'], ['web-runtime', '@deepseek-ai/dsh-web-app']]) {
      const row = assertRow(id, name);
      if (!row.required.includes('webStartup') || !row.required.includes('forgeEnterpriseBase')) {
        throw verifyFailure(`桌面宿主启动行 ${id} 未同时依赖 webStartup 和企业底座`);
      }
    }
  }
  // 成员行按包名声明；解析固定到套件副本由安装时的 link 依赖与 suiteMemberPinErrors 保证，
  // 因此这里只核对身份，不再接受指向归档副本的文件 URL（那会重新退回路径形态）。
  const gate = (id, childId, packageName, selected, inactive = false) => {
    const matchesSource = (row) => rowName(row) === packageName;
    if (!selected) {
      // An optional standalone extension whose peer no longer matches this base
      // must not block the base workspace. Its own versioned service gate keeps
      // it unmounted; old or absent rows are both valid in the effective config.
      if (inactive) return;
      if (rows.some((row) => rowId(row) === id || rowId(row) === childId || matchesSource(row))) {
        throw verifyFailure(`未选中的扩展在有效配置仍有 ${id}/${childId}（可能有旧覆盖层）`);
      }
      return;
    }
    const parent = assertRow(id, 'cordis:group', roots, rowToggleable);
    if (parent.fields.get('group') !== true || !parent.required.includes('forgeEnterpriseBase')
      || !parent.required.includes(`forgeEnterpriseBase@${version}`)) throw verifyFailure(`扩展门禁 ${id} 未依赖此版本的底座`);
    const child = assertRow(childId, packageName, parent.children, rowToggleable);
    if (rows.some((row) => row !== child && matchesSource(row))) throw verifyFailure(`扩展 ${packageName} 重复装配`);
  };
  gate('heluo-engineering-gate', 'heluo-engineering-ui', ENGINEERING_PACKAGE, engineering);
  gate('heluo-devops-gate', 'forge-devops', DEVOPS_PACKAGE,
    engineering || standalone.includes(DEVOPS_PACKAGE),
    !engineering && inactiveStandalone.includes(DEVOPS_PACKAGE));
  gate('heluo-gitee-gate', 'heluo-gitee', GITEE_PACKAGE,
    engineering || standalone.includes(GITEE_PACKAGE),
    !engineering && inactiveStandalone.includes(GITEE_PACKAGE));
  gate('heluo-egm-gate', 'heluo-egm-skills', EGM_PACKAGE,
    standalone.includes(EGM_PACKAGE),
    inactiveStandalone.includes(EGM_PACKAGE));
  gate('heluo-ppt-report-gate', 'heluo-ppt-report-skills', PPT_REPORT_PACKAGE,
    standalone.includes(PPT_REPORT_PACKAGE),
    inactiveStandalone.includes(PPT_REPORT_PACKAGE));
  if (standalone.includes(XIAOYUAN_PACKAGE)) gate('heluo-xiaoyuan-gate', 'heluo-xiaoyuan', XIAOYUAN_PACKAGE, true);
  // 不匹配的扩展不是不检查就放行：有效配置里凡是有它的行，都必须在某个
  // 只认旧版本底座别名的装配门之下（或已按字面量停用）。否则，一个没有
  // 版本化门的自定义扩展会被这里放行后在底座上真正挂载。
  const hasOldBaseGate = (lineage) => lineage.some((ancestor) => ancestor.required.some((name) =>
    typeof name === 'string' && name.startsWith('forgeEnterpriseBase@') && name !== `forgeEnterpriseBase@${version}`));
  const literallyDisabled = (row) => !row.ambiguous && row.fields.get('disabled') === true;
  const verifyInactive = (list, lineage) => {
    for (const row of list) {
      if (inactiveStandalone.includes(rowName(row))
        && !hasOldBaseGate(lineage) && !literallyDisabled(row) && !lineage.some(literallyDisabled)) {
        throw verifyFailure(`未启用的扩展 ${rowName(row)} 在有效配置中仍有活动行`);
      }
      verifyInactive(row.children, [...lineage, row]);
    }
  };
  verifyInactive(roots, []);
  const credentials = roots.find((row) => rowId(row) === 'heluo-credentials-keychain');
  return { credentialStoreUsesDefaults: credentials?.hasCustomConfig === false };
}

/** 成员必须解析到的真实目录：套件归档自带的同名副本。 */
function suiteMemberTargets(profile) {
  const suite = realpathSync(installedPackageDir(profile, ENGINEERING_PACKAGE));
  return new Map(ENGINEERING_MEMBERS.map((member) => [member, realpathSync(join(suite, 'node_modules', ...member.split('/')))]));
}

/**
 * 只读核对：两个成员的解析目录是否仍是套件副本、副本版本是否与套件一致。
 * 空数组表示已钉定。裸包名在补丁层只提供包身份，固定靠这里成立的解析结果。
 */
export function suiteMemberPinErrors(profile) {
  let targets;
  let suiteVersion;
  try {
    ({ version: suiteVersion } = JSON.parse(readFileSync(join(realpathSync(installedPackageDir(profile, ENGINEERING_PACKAGE)), 'package.json'), 'utf8')));
    targets = suiteMemberTargets(profile);
  } catch {
    return [`${ENGINEERING_PACKAGE} 未提供归档内的 DOP/Gitee 副本`];
  }
  const errors = [];
  for (const [member, target] of targets) {
    let resolved;
    try {
      resolved = realpathSync(join(profile.dir, 'node_modules', ...member.split('/')));
    } catch {
      errors.push(`${member} 未安装`);
      continue;
    }
    if (resolved !== target) {
      errors.push(`${member} 解析到 ${resolved}，不是套件副本 ${target}`);
      continue;
    }
    try {
      const { version } = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
      if (version !== suiteVersion) errors.push(`${member} 副本版本 ${version} 与套件 ${suiteVersion} 不一致`);
    } catch {
      errors.push(`${member} 副本缺少可读的 package.json`);
    }
    try {
      if (!statSync(join(target, 'src', 'index.mjs')).isFile()) throw new Error();
    } catch {
      errors.push(`${member} 归档内的 DOP/Gitee 入口文件缺失`);
    }
  }
  return errors;
}

function writeProfileManifest(profile, { dependencies, optionalDependencies }) {
  const manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
  const next = { ...manifest, dependencies };
  if (optionalDependencies === undefined || Object.keys(optionalDependencies).length === 0) delete next.optionalDependencies;
  else next.optionalDependencies = optionalDependencies;
  writeFileSync(profile.manifestPath, `${JSON.stringify(next, null, 2)}\n`);
}

/**
 * 把成员依赖改成指向套件副本的 link，并让 pnpm 按新清单重排 node_modules。
 * 先装底座与套件、再写链接：成员只随套件归档，不从制品源另取。
 */
async function pinSuiteMembers({ packageStep, profile, lines }) {
  const { dependencies = {}, optionalDependencies = {} } = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
  const pinned = { ...optionalDependencies };
  let changed = false;
  for (const member of ENGINEERING_MEMBERS) {
    // 用户自装的同名成员：不并存第二种写法，解析交给就绪门禁拒绝。
    if (dependencies[member] !== undefined && dependencies[member] !== SUITE_MEMBER_LINKS[member]) continue;
    // 早期安装器把链接写在 dependencies，插件页会把它当成独立插件列出。
    if (dependencies[member] === SUITE_MEMBER_LINKS[member]) {
      delete dependencies[member];
      changed = true;
    }
    if (pinned[member] !== SUITE_MEMBER_LINKS[member]) {
      pinned[member] = SUITE_MEMBER_LINKS[member];
      changed = true;
    }
  }
  if (!changed) return;
  writeProfileManifest(profile, { dependencies, optionalDependencies: pinned });
  const result = await packageStep(['plugin', '--profile', profile.name, 'install', '--offline', '--ignore-scripts'], 'INSTALL_FAILED');
  if (result.code !== 0) {
    throw new InitError('INSTALL_FAILED', formatPackageFailure('钉定研发套件成员失败', result), '确认目标 profile 未被占用后重跑；必要时 dsh plugin --profile ' + profile.name + ' install --offline 手工重试。');
  }
  lines.push('安装：研发套件成员已链接到套件自带副本（optionalDependencies 的 link，不作为独立插件列出）');
}

/** 回滚用：只撤回本脚本写入的 link 依赖，用户自有的成员依赖原样保留。 */
function dropSuiteMemberLinks(profile) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
  } catch {
    return;
  }
  const dependencies = { ...manifest.dependencies };
  const optionalDependencies = { ...manifest.optionalDependencies };
  let changed = false;
  for (const member of ENGINEERING_MEMBERS) {
    if (dependencies[member] === SUITE_MEMBER_LINKS[member]) {
      delete dependencies[member];
      changed = true;
    }
    if (optionalDependencies[member] === SUITE_MEMBER_LINKS[member]) {
      delete optionalDependencies[member];
      changed = true;
    }
  }
  if (changed) writeProfileManifest(profile, { dependencies, optionalDependencies });
}

async function verifyInstall({ exec, launch, profile, lines, packages = [ENTRY_PACKAGE], foundation = null, version, standalone, inactiveStandalone = [], env, runtimePatch, pairedProbe = false, onTiming }) {
  const args = ['--profile', profile.name, ...(runtimePatch === undefined ? [] : ['--patch', runtimePatch]), '--dump-config'];
  const result = await runStep(exec, launch, pairedProbe ? ['--heluo-verify', ...args] : args, VERIFY_TIMEOUT_MS, 'VERIFY_FAILED', { env });
  if (pairedProbe) {
    const header = /^([^\r\n]+)\r?\nheluo-version-ms=(\d{1,9})\r?\n/u.exec(result.stdout);
    if (!header && result.code !== 0) {
      throw new InitError('VERIFY_FAILED', `init: 宿主核验在返回版本前失败（退出码 ${result.code}）`,
        '核对内嵌宿主能否正常启动。', { reason: reasonTail({ stderr: result.stderr, stdout: '' }) });
    }
    assertHostVersion(header?.[1], foundation);
    onTiming?.('hostVersionMs', Number(header[2]));
    result.stdout = result.stdout.slice(header[0].length);
    // Only the child knows where the dump begins and ends. A missing measurement
    // does not change the version, exit status or effective configuration checks.
    const trailer = /\r?\nheluo-dump-ms=(\d{1,9})\r?\n$/u.exec(result.stdout);
    if (trailer) {
      onTiming?.('dumpConfigMs', Number(trailer[1]));
      result.stdout = result.stdout.slice(0, trailer.index);
    }
  }
  let credentialStoreUsesDefaults = false;
  if (result.code !== 0) {
    throw new InitError(
      'VERIFY_FAILED',
      `init: 安装后核验失败：dsh --dump-config 退出码 ${result.code}`,
      `手工运行 dsh --profile ${profile.name} --dump-config 查看原因；必要时 dsh plugin --profile ${profile.name} remove ${ENTRY_PACKAGE} 后重装。`,
    );
  }
  if (foundation !== null) {
    const engineering = packages.includes(ENGINEERING_PACKAGE);
    if (engineering && /name mismatch for\s+["']?(?:forge-devops|heluo-gitee)\b/u.test(result.stderr)) {
      throw verifyFailure('旧覆盖层对研发套件 DOP/Gitee 使用了不匹配的 name 守卫；保留该覆盖，请管理员校对');
    }
    ({ credentialStoreUsesDefaults } = verifyFoundationDump(result.stdout, {
      version, engineering, standalone, inactiveStandalone, webGate: runtimePatch !== undefined,
    }));
  }
  for (const packageName of packages) {
    if (foundation === null && !result.stdout.includes(packageName)) {
      throw new InitError(
        'VERIFY_FAILED',
        `init: 安装后核验失败：--dump-config 输出不含 ${packageName}`,
        '确认安装命令写入的是目标 profile；必要时移除后重装，不要直接编辑 profile 文件。',
      );
    }
    const aligned = profileAligned(profile, packageName);
    if (!aligned.dependencies || !aligned.bundles) {
      throw new InitError(
        'VERIFY_FAILED',
        `init: 安装后核验失败：profile 记录未对齐（${packageName}: dependencies=${aligned.dependencies ? '有' : '无'}，dsh.profile.bundles=${aligned.bundles ? '有' : '无'}）`,
        '不要在脚本外手工改 profile；先 remove 再重装，或检查 profile 是否被其它进程改写。',
      );
    }
  }
  if (packages.includes(ENGINEERING_PACKAGE)) {
    const pinErrors = suiteMemberPinErrors(profile);
    if (pinErrors.length > 0) throw verifyFailure(`研发套件成员未钉在套件自带副本（${pinErrors.join('；')}）`);
  }
  lines.push(foundation === null
    ? `核验：L1 退出码 0；L2 --dump-config 含 ${packages.join('、')}，dependencies 与 dsh.profile.bundles 已对齐`
    : '核验：L2 底座、O3 字面停用、扩展门禁与 profile 选择均通过；这是有效配置证据，不是运行挂载证据');
  return {
    verified: {
      exitCode: 0,
      dumpConfig: true,
      profileAligned: true,
      ...(foundation === null ? {} : { foundation: true }),
      ...(runtimePatch === undefined ? {} : { webGate: true }),
      ...(inactiveStandalone.length === 0 ? {} : { inactiveStandalone: [...inactiveStandalone] }),
    },
    credentialStoreUsesDefaults,
  };
}

/**
 * 子进程输出里的 pnpm 错误码（如 `ERR_PNPM_UNEXPECTED_STORE`），没有则为 null。
 * 宿主把 pnpm 的两个输出流原样转出；错误码在输出的前部，而结论只带得出末尾几行，
 * 所以单独取一次：只看末尾，员工看到的是「换一个 store 或重装依赖」这类通用提示，
 * 看不出是哪一个 profile、哪一份 node_modules 出的问题。
 *
 * @param {{stdout?: string, stderr?: string}} result
 * @returns {string|null}
 */
export function pnpmErrorCode(result) {
  const match = /\bERR_PNPM_[A-Z0-9_]+\b/u.exec(`${result?.stderr ?? ''}\n${result?.stdout ?? ''}`);
  return match === null ? null : match[0];
}

/**
 * `profiles/<p>/node_modules/.modules.yaml` 里记录的 store 目录：pnpm 链接这份 node_modules
 * 时所用的 store。文件名是 YAML，现行 pnpm（11、12）写入的是 JSON；也兼容逐行
 * `storeDir: …` 的写法。读不出返回 null，结论里就不带它。
 *
 * @param {string} profileDir
 * @returns {string|null}
 */
export function recordedStoreDirectory(profileDir) {
  let text;
  try {
    text = readFileSync(join(profileDir, 'node_modules', '.modules.yaml'), 'utf8');
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.storeDir === 'string' && parsed.storeDir !== '') return parsed.storeDir;
  } catch {
    // 不是 JSON：按逐行的写法读。
  }
  const match = /^\s*storeDir\s*:\s*(\S.*?)\s*$/mu.exec(text);
  return match === null ? null : match[1].replace(/^"(.*)"$/u, '$1');
}

/**
 * 归一化 store 目录供比对：解析为绝对路径，存在时以真实路径（跟随符号链接）为准，
 * Windows 上大小写不敏感。读不出（非字符串或空白）返回 null。
 *
 * @param {string} value 调用方声明或 profile 记录的 store 目录
 * @returns {string|null}
 */
export function normalizedStoreDirectory(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const trimmed = value.trim();
  let resolved;
  try {
    resolved = realpathSync(trimmed);
  } catch {
    resolved = resolve(trimmed);
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * store 预检（只读）：把调用方以 `--pnpm-store` 声明的、本次将用的 store，与 profile 的
 * node_modules 记录的 store 比对。调用方没有声明（或值不可用）时返回 null；否则返回：
 *   - `consistent`：一致，无需处理；
 *   - `absent`：profile 未记录 store（全新或已清空）；
 *   - `mismatch`：不一致——预检的全部价值：让处理发生在任何包操作之前。
 * 误报只会让已授权的清空提前发生（与反应式自愈同一个动作）；漏报则回落到反应式自愈。
 *
 * @param {{dir: string, name: string}} profile
 * @param {{pnpmStore?: string}} [options]
 * @returns {{verdict: 'consistent'|'absent'|'mismatch', provided: string, providedLabel: string, recorded?: string}|null}
 */
export function storePreflight(profile, options = {}) {
  if (typeof options?.pnpmStore !== 'string' || options.pnpmStore.trim() === '') return null;
  const providedLabel = options.pnpmStore.trim();
  const provided = normalizedStoreDirectory(providedLabel);
  if (provided === null) return null;
  const recorded = recordedStoreDirectory(profile.dir);
  if (recorded === null) return { verdict: 'absent', provided, providedLabel };
  const recordedKey = normalizedStoreDirectory(recorded) ?? recorded;
  return { verdict: recordedKey === provided ? 'consistent' : 'mismatch', provided, providedLabel, recorded };
}

/** 清空 node_modules 失败时的结论：多半是文件被进程占用，退出后重跑会再清一次。 */
function resetFailure(error, path) {
  return new InitError(
    'PROFILE_RESET_FAILED',
    `init: 无法清空 ${path}（${error?.code ?? error?.message ?? 'UNKNOWN'}）`,
    '退出占用该 profile 的 DSH 进程（含托盘或后台驻留的）后重跑，重跑会再清一次，删到一半不影响；仍失败时请管理员处理该目录。',
  );
}

/**
 * 逐项删除目录里的内容，再由调用方删目录本身。链接只删链接本身，不进入它的目标：
 * pnpm 布局里的链接可以指向 profile 之外，而上游 `apps/desktop` 注明 Electron 的递归删除
 * 在 Windows 上会跟进目录联接，所以这里不使用递归删除。
 */
function removeTree(directory) {
  let entries;
  try {
    entries = readdirSync(directory);
  } catch (error) {
    throw resetFailure(error, directory);
  }
  for (const name of entries) {
    const path = join(directory, name);
    let stats;
    try {
      stats = lstatSync(path);
      if (stats.isSymbolicLink()) unlinkSync(path);
      else if (stats.isDirectory()) {
        removeTree(path);
        rmdirSync(path);
      } else unlinkSync(path);
    } catch (error) {
      // 里层已经说明过原因的结论原样上抛，不再包一层。
      if (error instanceof InitError) throw error;
      throw resetFailure(error, path);
    }
  }
}

/**
 * 清空目标 profile 的 `node_modules`：pnpm 的链接产物，可由 profile 的清单与锁文件重建。
 * 只动这一个目录，且只由包操作步骤在调用方声明拥有该 profile
 * （`--reinstall-on-store-mismatch`）、pnpm 又报 store 不一致时调用。
 *
 * `node_modules` 本身是链接（符号链接或目录联接）或不是目录时不动它：那不是 pnpm 留下的
 * 普通目录，链接背后可能是别处的东西。
 *
 * @param {string} profileDir
 * @returns {'absent' | 'removed'}
 * @throws {InitError} PROFILE_RESET_FAILED
 */
export function resetProfileNodeModules(profileDir) {
  const target = join(profileDir, 'node_modules');
  let stats;
  try {
    stats = lstatSync(target);
  } catch (error) {
    if (error?.code === 'ENOENT') return 'absent';
    throw resetFailure(error, target);
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new InitError(
      'PROFILE_RESET_FAILED',
      'init: node_modules 是链接或不是目录，未清空',
      '该 profile 的 node_modules 不是 pnpm 留下的普通目录；请管理员确认它指向什么后再处理。',
    );
  }
  removeTree(target);
  return 'removed';
}

function planPackageInstall(profile, { packageName, recordFile, bundle }) {
  const installed = installedVersionOf(profile, packageName);
  const declared = profile.manifest?.dependencies?.[packageName] !== undefined;
  const command = ['plugin', '--profile', profile.name, 'add', bundle.tarballPath];
  const removeCommand = ['plugin', '--profile', profile.name, 'remove', packageName];
  if (declared && installed === null) {
    throw new InitError(
      'VERSION_UNKNOWN',
      `init: profile「${profile.name}」记录了 ${packageName}，但读不出已安装版本`,
      `先运行 dsh plugin --profile ${profile.name} remove ${packageName} 再重跑；脚本不解析 file: spec 猜版本，也不在安装状态不明时自动卸载。`,
    );
  }
  if (installed !== null && installed === bundle.version) {
    const identity = artifactIdentityOf(profile, bundle, packageName, recordFile);
    if (identity.identity === 'conflict') {
      throw new InitError(
        'ARTIFACT_CONFLICT',
        `init: 已安装 ${installed}，但 ${identity.detail}`,
        `同名同版本不保证同一制品（不同配置或不同构建的包会冲突）。确认后用 dsh plugin --profile ${profile.name} remove ${packageName} 移除，再装本次交付；或改用与已安装制品一致的交付包。`,
      );
    }
    return { packageName, recordFile, bundle, installed, replacing: null, identity, needsWrite: false, command, removeCommand };
  }
  const replacing = installed !== null && installed !== bundle.version ? installed : null;
  return { packageName, recordFile, bundle, installed, replacing, identity: null, needsWrite: true, command, removeCommand };
}

/* ── 伴随包（companion）─────────────────────────────────────────────────────
 * 随研发套件交付、在**同一次** `dsh plugin add` 中安装的第三方 bundle（首个是
 * dsh-plugin-teamflow）。声明在套件 package.json 的 `heluo.companions`，交付物是
 * `companions.json` 与 `companions/<basename>-<version>.tgz`；仓库与交付目录都不
 * 放它的源码或二进制，制包机从内网源取得 tgz，安装器在这里按声明复核字节。
 *
 * 安装器是单文件自包含的（见文件头），所以 companions.json 的读入与校验内联在
 * 这里，格式与 `scripts/lib/companion-manifest.mjs` 同源，两处必须同时改。
 *
 * 版本策略（见 docs/design/plugins/forge-engineering.md「伴随包」）：
 *   未安装 → 安装；
 *   已安装同版本且回执可核验 → 只核验（needsWrite:false）；
 *   已安装但版本不同且未提供 --maintenance：
 *     required:true  → COMPANION_VERSION_CONFLICT（不写、不改）；
 *     required:false → 保留已安装版本，本次跳过该包（needsWrite:false）；
 *   已安装但版本不同且提供 --maintenance → 按交付版本升级/降级并写新回执。
 * `required` 默认为 false：伴随包缺席或版本不合不会阻断它随行的研发套件安装。
 */

const COMPANION_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const COMPANION_EXACT_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const COMPANION_VERSION = COMPANION_EXACT_VERSION;
const COMPANION_FIELDS = new Set(['name', 'version', 'required']);
const COMPANION_COMPARATOR = /^(>=|<=|>|<|=|\^|~)?\s*([0-9]+)(?:\.([0-9]+))?(?:\.([0-9]+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)?$/u;

const companionSemver = (value) => {
  if (typeof value !== 'string') return null;
  const match = COMPANION_EXACT_VERSION.exec(value);
  if (match === null) return null;
  return {
    major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  };
};
const companionSemverOrder = (left, right) => {
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) return left.prerelease.length === right.prerelease.length ? 0 : (left.prerelease.length === 0 ? 1 : -1);
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index += 1) {
    if (left.prerelease[index] === undefined) return -1;
    if (right.prerelease[index] === undefined) return 1;
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === b) continue;
    if (/^\d+$/u.test(a) && /^\d+$/u.test(b)) return Number(a) < Number(b) ? -1 : 1;
    if (/^\d+$/u.test(a)) return -1;
    if (/^\d+$/u.test(b)) return 1;
    return a < b ? -1 : 1;
  }
  return 0;
};
const companionBound = (major, minor, patch, prerelease = []) => ({ major, minor, patch, prerelease });
function companionExpandComparator(token) {
  if (token === '*' || token.toLowerCase() === 'x') return [{ operator: '>=', version: companionBound(0, 0, 0) }];
  const match = COMPANION_COMPARATOR.exec(token);
  if (match === null) return null;
  const operator = match[1] ?? '=';
  const major = Number(match[2]);
  const minor = match[3] === undefined ? null : Number(match[3]);
  const patch = match[4] === undefined ? null : Number(match[4]);
  const prerelease = match[5] === undefined ? [] : match[5].split('.');
  const lower = companionBound(major, minor ?? 0, patch ?? 0, prerelease);
  if (operator === '^') {
    const upper = major > 0 ? companionBound(major + 1, 0, 0)
      : (minor === null ? companionBound(1, 0, 0) : (minor > 0 ? companionBound(0, minor + 1, 0) : companionBound(0, 0, (patch ?? 0) + 1)));
    return [{ operator: '>=', version: lower }, { operator: '<', version: upper }];
  }
  if (operator === '~') {
    return [{ operator: '>=', version: lower }, { operator: '<', version: minor === null ? companionBound(major + 1, 0, 0) : companionBound(major, minor + 1, 0) }];
  }
  if (operator === '=' && (minor === null || patch === null)) {
    return [{ operator: '>=', version: lower }, { operator: '<', version: minor === null ? companionBound(major + 1, 0, 0) : companionBound(major, minor + 1, 0) }];
  }
  if (minor !== null && patch === null) {
    if (operator === '>=') return [{ operator: '>=', version: lower }];
    if (operator === '<') return [{ operator: '<', version: lower }];
    if (operator === '>') return [{ operator: '>=', version: companionBound(major, minor + 1, 0) }];
    if (operator === '<=') return [{ operator: '<', version: companionBound(major, minor + 1, 0) }];
  }
  return [{ operator, version: lower }];
}
function companionRangeClause(clause) {
  const hyphen = /^(\S+)\s+-\s+(\S+)$/u.exec(clause);
  if (hyphen !== null) {
    const lower = companionSemver(hyphen[1]);
    const upper = companionSemver(hyphen[2]);
    return lower === null || upper === null ? null : [{ operator: '>=', version: lower }, { operator: '<=', version: upper }];
  }
  const tokens = clause.replace(/(>=|<=|>|<|=|\^|~)\s+/gu, '$1').split(/\s+/u).filter(Boolean);
  if (tokens.length === 0) return null;
  const expanded = [];
  for (const token of tokens) {
    const part = companionExpandComparator(token);
    if (part === null) return null;
    expanded.push(...part);
  }
  return expanded;
}
function companionRangeOf(value) {
  return typeof value === 'string' && value.trim() !== '' && value === value.trim()
    && !COMPANION_EXACT_VERSION.test(value)
    && value.split('||').every((clause) => companionRangeClause(clause.trim()) !== null);
}
/** npm `engines.dsh` 与套件声明的兼容性判定；无有效范围视为不兼容。 */
function companionSatisfies(value, range) {
  const parsed = companionSemver(value);
  if (parsed === null || typeof range !== 'string') return false;
  return range.split('||').some((clause) => {
    const comparators = companionRangeClause(clause.trim());
    if (comparators === null) return false;
    const allowed = comparators.every(({ operator, version: bound }) => {
      const order = companionSemverOrder(parsed, bound);
      return operator === '>=' ? order >= 0 : operator === '<=' ? order <= 0 : operator === '>' ? order > 0 : operator === '<' ? order < 0 : order === 0;
    });
    if (!allowed || parsed.prerelease.length === 0) return allowed;
    return comparators.some(({ version: bound }) => bound.prerelease.length > 0 && bound.major === parsed.major && bound.minor === parsed.minor && bound.patch === parsed.patch);
  });
}

/** 自动伴随包：从 registry 返回的全部版本里挑出范围内的候选，按语义版本从高到低。 */
export function autoCompanionCandidates(versions, range = null) {
  if (!Array.isArray(versions) || typeof range !== 'string' || !companionRangeOf(range)) return [];
  const unique = new Set();
  for (const value of versions) {
    const parsed = companionSemver(value);
    if (parsed !== null && companionSatisfies(value, range)) unique.add(value);
  }
  return [...unique]
    .map((value) => ({ value, parsed: companionSemver(value) }))
    .sort((left, right) => companionSemverOrder(right.parsed, left.parsed))
    .map(({ value }) => value);
}

/** `engines.dsh` 是宿主版本允许范围；缺失或不合法时不允许自动安装。 */
export function autoCompanionEngineAllows(hostVersion, enginesRange) {
  return typeof enginesRange === 'string' && companionSatisfies(hostVersion, enginesRange);
}

const TEAMFLOW_AUTO_STATE_FILE = '.heluo-engineering-auto-companions.json';
const TEAMFLOW_AUTO_STATE_SCHEMA = 1;
const TEAMFLOW_AUTO_PACKAGE = 'dsh-plugin-teamflow';

function writeAutoCompanionState(profileDir, record, now) {
  try {
    const target = join(profileDir, TEAMFLOW_AUTO_STATE_FILE);
    writeAtomicContents(target, `${JSON.stringify({
      schema: TEAMFLOW_AUTO_STATE_SCHEMA,
      source: 'npm',
      ...record,
      updatedAt: now().toISOString(),
    }, null, 2)}\n`);
    return true;
  } catch {
    return false;
  }
}

function autoCompanionError(code, detail = '', retryable = true) {
  return { code, ...(detail === '' ? {} : { detail: String(detail).slice(0, 240) }), retryable };
}

/**
 * 首次安装研发套件时离线登记范围伴随包的待安装意图（status: 'pending'），
 * 不在安装主路径执行任何联网查询或安装，由宿主启动后通过 PluginManager 后台异步完成。
 * 已有依赖或安装目录一律跳过且不覆盖。
 */
export async function autoInstallRangeCompanions({
  profile, declarations = [], now = () => new Date(),
}) {
  const records = [];
  for (const companion of declarations) {
    if (
      companion?.range !== true
      || companion.name !== TEAMFLOW_AUTO_PACKAGE
      || typeof companion.version !== 'string'
      || companion.version.trim() === ''
    ) continue;
    const name = companion.name;
    const range = companion.version.trim();
    try {
      const existingVersion = installedVersionOf(profile, name);
      const dependencies = Object.keys(profileSelection(profile).dependencies ?? {});
      const installDir = join(profile.dir, 'node_modules', ...name.split('/'));
      if (existingVersion !== null || dependencies.includes(name) || existsSync(installDir)) {
        records.push({
          package: name,
          range,
          status: 'skipped',
          reason: existingVersion !== null || dependencies.includes(name) ? 'already-installed' : 'existing-installation',
        });
        continue;
      }
      const state = {
        package: name,
        range,
        status: 'pending',
        error: null,
        retryable: true,
      };
      if (!writeAutoCompanionState(profile.dir, state, now)) {
        records.push({
          package: name,
          range,
          status: 'failed',
          error: autoCompanionError('state-write-failed', '', true),
          retryable: true,
        });
        continue;
      }
      records.push(state);
    } catch {
      const state = {
        package: name,
        range,
        status: 'failed',
        error: autoCompanionError('state-write-failed', '', true),
        retryable: true,
      };
      writeAutoCompanionState(profile.dir, state, now);
      records.push(state);
      continue;
    }
  }
  return records;
}

/** 伴随包 tgz 的扁平文件名：作用域包取 basename，`@a/b@1.0.0` → `b-1.0.0.tgz`。 */
function companionTarballNameOf(name, version) {
  return `${String(name).split('/').pop()}-${version}.tgz`;
}

function companionInvalid(detail, next) {
  return new InitError(
    'COMPANION_MANIFEST_INVALID',
    `init: 伴随包清单无效：${detail}`,
    next ?? '由制包机重新生成 companions.json 与伴随 tgz；不要手工改交付目录里的清单或摘要。',
  );
}

/** 研发套件 `heluo.companions` 的声明校验（与 scripts/lib/companion-manifest.mjs 同源）。 */
function companionDeclarationsOf(manifest) {
  const declared = manifest?.heluo?.companions;
  if (declared === undefined) return [];
  if (!Array.isArray(declared)) throw companionInvalid('套件的 heluo.companions 不是数组');
  const seen = new Set();
  return declared.map((entry, index) => {
    const where = `heluo.companions[${index}]`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw companionInvalid(`${where} 不是对象`);
    for (const key of Object.keys(entry)) {
      if (!COMPANION_FIELDS.has(key)) throw companionInvalid(`${where} 含未知字段 ${key}（只允许 name/version/required）`);
    }
    const { name, version } = entry;
    const required = entry.required ?? false;
    if (typeof name !== 'string' || !COMPANION_NAME.test(name)) throw companionInvalid(`${where}.name 不是合法的 npm 包名`);
    if (name === ENTRY_PACKAGE || name === ENGINEERING_PACKAGE || name.startsWith('@heluo/')) {
      throw companionInvalid(`${where}.name 是底座/套件或 @heluo 包（${name}）；这些走 workspace 与 bundledDependencies，不能声明为伴随包`);
    }
    const range = companionRangeOf(version);
    if (typeof version !== 'string' || (!range && !COMPANION_VERSION.test(version))) throw companionInvalid(`${where}.version 不是合法版本号或 semver 范围`);
    if (typeof required !== 'boolean') throw companionInvalid(`${where}.required 只能是布尔值`);
    if (seen.has(name)) throw companionInvalid(`重复声明伴随包 ${name}`);
    seen.add(name);
    return range ? { name, version, range: true, required } : { name, version, required };
  });
}

/**
 * 读交付目录里的 companions.json，逐个复核 tgz 的字节数、sha256 与归档内
 * `package/package.json` 的 name/version，返回可直接交给 planPackageInstall 的
 * bundle 形状。任何一个环节不符都在改动 profile 之前 fail-closed；错误信息只带
 * 文件名与摘要，不打印包内容。
 */
function companionDeliveryOf(engineering, { warn = () => {} } = {}) {
  const directory = dirname(engineering.tarballPath);
  const declared = companionDeclarationsOf(engineering.packageManifest).filter((companion) => companion.range !== true);
  const path = join(directory, COMPANION_MANIFEST_FILE);
  if (!existsSync(path)) {
    // 没有清单就是「这次交付不带伴随包」：可选伴随包的缺席不阻断它随行的套件安装，
    // 只有声明为 required 的缺席才是交付缺陷。研发环境自建与手工安装的套件都走这条，
    // 它们由非受管通道（市场）单独装伴随包。
    const missing = declared.filter((companion) => companion.required === true);
    if (missing.length > 0) {
      throw new InitError(
        'COMPANION_MANIFEST_MISSING',
        `init: 研发套件把 ${missing.map((companion) => companion.name).join('、')} 声明为必需的伴随包，但交付目录缺少 ${COMPANION_MANIFEST_FILE}`,
        '重新取得完整员工交付包（伴随包由制包机从内网源打包并写入清单）；不要只拷套件的 tgz。',
      );
    }
    if (declared.length > 0) {
      warn(`warn: 交付目录缺少 ${COMPANION_MANIFEST_FILE}，本次不安装伴随包（${declared.map((companion) => `${companion.name}@${companion.version}`).join('、')} 均非必需）；需要这些能力的用户可从市场单独安装后重启。`);
    }
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw companionInvalid(`${COMPANION_MANIFEST_FILE} 不是合法 JSON`);
  }
  if (parsed?.formatVersion !== COMPANION_FORMAT_VERSION) {
    throw companionInvalid(`${COMPANION_MANIFEST_FILE} 的 formatVersion 不是 ${COMPANION_FORMAT_VERSION}（读到的：${String(parsed?.formatVersion)}）`);
  }
  if (!Array.isArray(parsed.companions)) throw companionInvalid(`${COMPANION_MANIFEST_FILE} 的 companions 不是数组`);
  const bundles = parsed.companions.map((entry, index) => {
    const where = `${COMPANION_MANIFEST_FILE} companions[${index}]`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw companionInvalid(`${where} 不是对象`);
    const { name, version, required } = entry;
    if (typeof name !== 'string' || !COMPANION_NAME.test(name)) throw companionInvalid(`${where}.name 不是合法的 npm 包名`);
    if (typeof version !== 'string' || !COMPANION_VERSION.test(version)) throw companionInvalid(`${where}.version 不是合法版本号`);
    if (typeof required !== 'boolean') throw companionInvalid(`${where}.required 只能是布尔值`);
    const tarball = entry.tarball;
    const expectedName = companionTarballNameOf(name, version);
    if (tarball?.name !== expectedName) throw companionInvalid(`${where}.tarball.name 应为 ${expectedName}（读到的：${String(tarball?.name)}）`);
    if (!SHA256.test(String(tarball?.sha256 ?? ''))) throw companionInvalid(`${where}.tarball.sha256 不是 64 位小写十六进制摘要`);
    if (!Number.isSafeInteger(tarball?.bytes) || tarball.bytes < 0) throw companionInvalid(`${where}.tarball.bytes 不是非负整数`);
    const tarballPath = join(directory, COMPANION_DIRECTORY, expectedName);
    let bytes;
    try {
      if (!lstatSync(tarballPath).isFile()) throw new Error();
      bytes = readFileSync(tarballPath);
    } catch {
      throw new InitError(
        'COMPANION_TARBALL_MISSING',
        `init: 交付目录缺少伴随包归档 ${COMPANION_DIRECTORY}/${expectedName}`,
        '重新取得完整员工交付包；不要移动、改名或只拷其中的一部分。',
      );
    }
    if (bytes.length !== tarball.bytes || createHash('sha256').update(bytes).digest('hex') !== tarball.sha256) {
      throw new InitError(
        'COMPANION_TARBALL_MISMATCH',
        `init: 伴随包归档 ${expectedName} 的字节数或摘要与 ${COMPANION_MANIFEST_FILE} 记录不一致`,
        '制品已损坏或被替换；重新取得员工交付包后重试，不要就地修补摘要。',
      );
    }
    const packageManifest = archiveManifest(tarballPath, name, version, tarball.sha256, bytes);
    if (typeof packageManifest?.dsh?.bundle?.patch !== 'string') {
      throw new InitError(
        'COMPANION_NOT_BUNDLE',
        `init: 伴随包 ${name}@${version} 没有声明 dsh.bundle.patch，不是可选的 DSH bundle`,
        `更换为声明 bundle 补丁的伴随包；profile 的 dependencies 与 dsh.profile.bundles 必须同时包含它，否则核验不会通过。`,
      );
    }
    return withTarballBytes({ name, version, required, tarballName: expectedName, tarballPath, sha256: tarball.sha256, bytes: tarball.bytes, packageManifest }, bytes);
  });
  const delivered = new Map(bundles.map((bundle) => [bundle.name, bundle]));
  for (const declaration of declared) {
    const bundle = delivered.get(declaration.name);
    if (bundle === undefined) throw companionInvalid(`套件声明了 ${declaration.name}@${declaration.version}，但 ${COMPANION_MANIFEST_FILE} 里没有它`);
    if (bundle.version !== declaration.version || bundle.required !== declaration.required) {
      throw companionInvalid(`${declaration.name} 在套件声明与 ${COMPANION_MANIFEST_FILE} 中的版本或 required 不一致`);
    }
    delivered.delete(declaration.name);
  }
  if (delivered.size > 0) throw companionInvalid(`${COMPANION_MANIFEST_FILE} 含套件未声明的伴随包：${[...delivered.keys()].join('、')}`);
  return bundles;
}

/**
 * 规划一个伴随包的安装：命令形状、回执文件与版本策略都从交付声明换算。
 * `needsWrite:false` 的两种保留（同版本/可选包版本不同）都不写盘；它们仍参与
 * `verifyInstall` 的 dependencies 与 bundles 对齐核验。
 */
function planCompanionInstall(profile, companion, { maintenance }) {
  const plan = planPackageInstall(profile, {
    packageName: companion.name,
    recordFile: companionInstallRecordFile(companion.name),
    bundle: companion,
  });
  // 与研发套件同口径：已装但被用户停用（依赖在、bundles 未选）时保留停用状态，
  // 安装器不在升级时替用户重新启用伴随包。
  const declared = Object.hasOwn(profile.manifest.dependencies ?? {}, companion.name);
  plan.selected = !declared || (profile.manifest.dsh?.profile?.bundles ?? []).includes(companion.name);
  if (!plan.needsWrite) {
    const verified = plan.identity.identity === 'confirmed';
    // 同版本但无回执（例如市场通道手工安装的 Teamflow）：不写、不改，也不拿
    // verifyRetainedPackage 判它失败——`required` 的语义是版本冲突时是否阻断，
    // 不是「没有受管回执就拒绝安装整个套件」。
    return { ...plan, action: 'retained', verified, ...(verified ? {} : { unverified: true }) };
  }
  if (plan.replacing !== null && !maintenance) {
    if (companion.required === true) {
      throw new InitError(
        'COMPANION_VERSION_CONFLICT',
        `init: 已安装的伴随包 ${companion.name} ${plan.replacing} 与交付版本 ${companion.version} 不同，且该包声明为 required`,
        `退出目标 DSH 后执行 dsh plugin --profile ${profile.name} remove ${companion.name} 移除该包并删除 ${companionInstallRecordFile(companion.name)}，再重跑本交付以受管方式安装 ${companion.version}；或改用与本机已安装版本一致、且不自带该伴随包的交付。该包若由市场或手工安装，需先移除再从交付重装，不能原地接管。`,
      );
    }
    return { ...plan, needsWrite: false, replacing: null, action: 'retained-version-mismatch', verified: false, unverified: true };
  }
  return { ...plan, action: plan.replacing === null ? 'installed' : 'upgraded', verified: false };
}

/** profile 目录下已有的伴随包回执（只读包名，用于发现交付未覆盖的历史安装）。 */
function profileCompanionReceipts(profile) {
  let entries;
  try {
    entries = readdirSync(profile.dir);
  } catch {
    return [];
  }
  const receipts = [];
  for (const entry of entries.sort()) {
    if (!entry.startsWith('.heluo-companion-') || !entry.endsWith('.json')) continue;
    try {
      const record = JSON.parse(readFileSync(join(profile.dir, entry), 'utf8'));
      if (record?.schema === 1 && typeof record.package === 'string' && record.package !== '') {
        receipts.push({ recordFile: entry, package: record.package, version: record.version });
      }
    } catch {
      // 读不出的回执不是证据：对齐核验仍会检查该包在 profile 里的实际状态。
    }
  }
  return receipts;
}

const foundationLockPath = (profile) => join(dirname(profile.dir), `.${profile.name}.heluo-foundation-lock`);
const activeFoundationLocks = new Set();
const STALE_EMPTY_LOCK_AGE_MS = 30_000;
const RETRYABLE_RMDIR_CODES = new Set(['EBUSY', 'EPERM', 'ENOTEMPTY']);

function sleepSync(ms) {
  if (ms <= 0) return;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function removeLockDirWithRetry(path) {
  for (const delay of [0, 10, 20, 40]) {
    if (delay > 0) sleepSync(delay);
    try {
      rmdirSync(path);
      return true;
    } catch (error) {
      if (error?.code === 'ENOENT') return true;
      if (!RETRYABLE_RMDIR_CODES.has(error?.code)) return false;
    }
  }
  return false;
}

function isProcessAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

function readJsonFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

function isStaleEmptyLockDir(path, nowMs = Date.now()) {
  try {
    const entries = readdirSync(path).filter((entry) => entry !== 'owner.json');
    if (entries.length > 0) return false;
    return lstatSync(path).mtimeMs <= nowMs - STALE_EMPTY_LOCK_AGE_MS;
  } catch {
    return false;
  }
}

function markLockDirReleased(releasedFile) {
  try {
    writeFileSync(releasedFile, JSON.stringify({ released: true, at: new Date().toISOString() }), { mode: 0o600 });
  } catch {}
}

function tryReclaimStaleFoundationLock(path, nowMs = Date.now()) {
  if (existsSync(join(path, 'recovery.json'))) return false;
  const releasedFile = join(path, 'released.json');
  const ownerFile = join(path, 'owner.json');
  const hasReleasedMarker = existsSync(releasedFile);
  const owner = readJsonFile(ownerFile);
  const pid = owner?.pid;
  const hasValidPid = Number.isSafeInteger(pid) && pid > 0;
  if (hasValidPid) {
    const sameProcess = pid === process.pid;
    const ownerActive = sameProcess ? activeFoundationLocks.has(resolve(path)) : isProcessAlive(pid);
    if (ownerActive && !hasReleasedMarker) return false;
  } else if (!hasReleasedMarker && !isStaleEmptyLockDir(path, nowMs)) {
    return false;
  }
  try {
    rmSync(ownerFile, { force: true });
    rmSync(releasedFile, { force: true });
    if (removeLockDirWithRetry(path)) return true;
    markLockDirReleased(releasedFile);
    return false;
  } catch {
    return false;
  }
}

function lockIoError(error) {
  return new InitError(
    'FOUNDATION_LOCK_FAILED',
    `init: 无法创建目标 profile 的底座维护锁（${error?.code ?? 'UNKNOWN'}）`,
    '检查 profile 所在目录的写入权限或是否被安全软件拦截后重试。',
  );
}

function acquireFoundationLock(profile) {
  const path = foundationLockPath(profile);
  const resolvedPath = resolve(path);
  const ownerFile = join(path, 'owner.json');
  const recoveryFile = join(path, 'recovery.json');
  const releasedFile = join(path, 'released.json');
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  } catch (error) {
    throw lockIoError(error);
  }
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (error?.code !== 'EEXIST') throw lockIoError(error);
    if (!tryReclaimStaleFoundationLock(path)) {
      throw new InitError('FOUNDATION_TRANSACTION_LOCKED', 'init: 目标 profile 的底座维护锁不可取得', '确认另一安装器已退出；若中断留下维护锁，管理员停宿主并核对安装状态后处理。');
    }
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (retryError) {
      if (retryError?.code !== 'EEXIST') throw lockIoError(retryError);
      throw new InitError('FOUNDATION_TRANSACTION_LOCKED', 'init: 目标 profile 的底座维护锁不可取得', '确认另一安装器已退出；若中断留下维护锁，管理员停宿主并核对安装状态后处理。');
    }
  }
  activeFoundationLocks.add(resolvedPath);
  try {
    writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 });
  } catch { /* Lock directory ownership is already established; metadata is best-effort. */ }
  // The native package lock only spans one CLI call. This lock serializes
  // Forge installers through verification and rollback, not external callers.
  return ({ retainRecovery = false, code = null } = {}) => {
    activeFoundationLocks.delete(resolvedPath);
    if (retainRecovery) {
      try {
        writeFileSync(recoveryFile, JSON.stringify({ status: 'unconfirmed', code, at: new Date().toISOString() }), { mode: 0o600 });
      } catch {}
      try { rmSync(ownerFile, { force: true }); } catch {}
      try { rmSync(releasedFile, { force: true }); } catch {}
      return;
    }
    try { rmSync(ownerFile, { force: true }); } catch {}
    try { rmSync(recoveryFile, { force: true }); } catch {}
    try { rmSync(releasedFile, { force: true }); } catch {}
    if (!removeLockDirWithRetry(path)) {
      // Directory removal can fail transiently on Windows (AV/indexer). Leave an
      // explicit marker so the next run can reclaim it instead of deadlocking.
      markLockDirReleased(releasedFile);
    }
  };
}

function profileSelection(profile) {
  const current = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
  return { dependencies: current.dependencies ?? {}, bundles: current.dsh?.profile?.bundles ?? [] };
}

function writeMarketSelectionManifest(profile, manifest, originalText) {
  // 保留原清单的缩进风格：安装器只改选择，不因格式重排让后续包操作或回滚的字节比较失真。
  const formatted = originalText.includes('\n') ? `${JSON.stringify(manifest, null, 2)}\n` : JSON.stringify(manifest);
  writeAtomicContents(profile.manifestPath, formatted);
  profile.manifest = manifest;
}

/**
 * 让官方原生插件市场组合包成为 profile 的默认选择。它由 DSH 自带，只写选择，不写
 * dependencies（写依赖会让它被当作普通已安装插件），也不动其他选择。返回是否写入了清单。
 */
export function enablePluginMarketBundle(profile) {
  const originalText = readFileSync(profile.manifestPath, 'utf8');
  const manifest = JSON.parse(originalText);
  const bundles = manifest.dsh?.profile?.bundles;
  if (!Array.isArray(bundles)) throw verifyFailure('profile 的 dsh.profile.bundles 不是列表');
  if (bundles.includes(PLUGIN_MARKET_BUNDLE)) return false;
  manifest.dsh = { ...manifest.dsh, profile: { ...manifest.dsh.profile, bundles: [...bundles, PLUGIN_MARKET_BUNDLE] } };
  writeMarketSelectionManifest(profile, manifest, originalText);
  return true;
}

/** 撤销事务入口补上的默认市场选择；只用于安装失败后的回滚核验。 */
function removePluginMarketBundle(profile) {
  const originalText = readFileSync(profile.manifestPath, 'utf8');
  const manifest = JSON.parse(originalText);
  const bundles = manifest.dsh?.profile?.bundles;
  if (!Array.isArray(bundles) || !bundles.includes(PLUGIN_MARKET_BUNDLE)) return false;
  manifest.dsh = { ...manifest.dsh, profile: { ...manifest.dsh.profile, bundles: bundles.filter((name) => name !== PLUGIN_MARKET_BUNDLE) } };
  writeMarketSelectionManifest(profile, manifest, originalText);
  return true;
}

function grantsFoundationPeer(manifest, version) {
  return manifest?.peerDependencies?.[ENTRY_PACKAGE] === version
    && manifest?.peerDependenciesMeta?.[ENTRY_PACKAGE]?.optional !== true
    && manifest.dependencies?.[ENTRY_PACKAGE] === undefined
    && manifest.optionalDependencies?.[ENTRY_PACKAGE] === undefined;
}

function retireStandaloneExtensions(profile, retired) {
  if (!Array.isArray(retired) || retired.length === 0) return;
  const manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
  const retiredSet = new Set(retired);
  if (Array.isArray(manifest.dsh?.profile?.bundles)) {
    manifest.dsh.profile.bundles = manifest.dsh.profile.bundles.filter((name) => !retiredSet.has(name));
  }
  if (manifest.dependencies && typeof manifest.dependencies === 'object') {
    for (const name of retired) delete manifest.dependencies[name];
  }
  writeAtomicContents(profile.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  profile.manifest = manifest;
}

function xiaoyuanSelectionOf(manifest, index) {
  const bundles = manifest.dsh?.profile?.bundles ?? [];
  if (!Array.isArray(bundles)) throw verifyFailure('profile 的 dsh.profile.bundles 不是列表');
  const selected = bundles.filter((name) => name !== XIAOYUAN_PACKAGE);
  if (index >= 0) selected.splice(index, 0, XIAOYUAN_PACKAGE);
  if (isDeepStrictEqual(selected, bundles)) return manifest;
  return { ...manifest, dsh: { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles: selected } } };
}

function setDesktopXiaoyuanSelection(profile, index) {
  if (!lstatSync(profile.manifestPath).isFile()) throw verifyFailure('无法安全更新小原AI助手的 profile 选择');
  const manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
  const next = xiaoyuanSelectionOf(manifest, index);
  if (next !== manifest) writeAtomicContents(profile.manifestPath, `${JSON.stringify(next, null, 2)}\n`);
}

/**
 * 随员工包交付但被构建配置禁用的扩展：只保留依赖安装，不留在 dsh.profile.bundles 中。
 * 返回被移除的条目及原位置，供安装失败回滚时恢复原选择。
 */
function deselectExtensionBundles(profile, names) {
  if (names.size === 0) return [];
  if (!lstatSync(profile.manifestPath).isFile()) throw verifyFailure('无法安全更新随包禁用扩展的 profile 选择');
  const manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
  const bundles = manifest.dsh?.profile?.bundles;
  if (!Array.isArray(bundles)) throw verifyFailure('profile 的 dsh.profile.bundles 不是列表');
  const removed = [];
  const next = bundles.filter((name, index) => {
    if (typeof name === 'string' && names.has(name)) {
      removed.push({ index, name });
      return false;
    }
    return true;
  });
  if (removed.length > 0) {
    const updated = { ...manifest, dsh: { ...manifest.dsh, profile: { ...manifest.dsh.profile, bundles: next } } };
    writeAtomicContents(profile.manifestPath, `${JSON.stringify(updated, null, 2)}\n`);
  }
  return removed;
}

/** 安装失败回滚时，把本次为禁用而摘下的旧选择放回原位（仅当该依赖仍在 profile 中）。 */
function restoreDeselectedExtensionBundles(profile, removed, beforeSelection, extraDependencies = null) {
  if (removed.length === 0) return;
  const manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
  const bundles = manifest.dsh?.profile?.bundles;
  if (!Array.isArray(bundles)) return;
  const dependencies = extraDependencies ?? manifest.dependencies ?? {};
  let changed = false;
  for (const { index, name } of [...removed].sort((left, right) => left.index - right.index)) {
    if (!beforeSelection.bundles.includes(name)) continue;
    if (!Object.hasOwn(dependencies, name) || bundles.includes(name)) continue;
    bundles.splice(Math.min(index, bundles.length), 0, name);
    changed = true;
  }
  if (changed) {
    const updated = { ...manifest, dsh: { ...manifest.dsh, profile: { ...manifest.dsh.profile, bundles } } };
    writeAtomicContents(profile.manifestPath, `${JSON.stringify(updated, null, 2)}\n`);
  }
}

/** 让本次交付中启用的附带扩展留在 profile 的选中列表里（已装依赖但先前未选中的情形也能恢复）。 */
function selectExtensionBundles(profile, names) {
  if (names.size === 0) return;
  if (!lstatSync(profile.manifestPath).isFile()) throw verifyFailure('无法安全更新随包扩展的 profile 选择');
  const manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
  const bundles = manifest.dsh?.profile?.bundles;
  if (!Array.isArray(bundles)) throw verifyFailure('profile 的 dsh.profile.bundles 不是列表');
  const next = [...bundles];
  let changed = false;
  for (const name of names) {
    if (next.includes(name)) continue;
    next.push(name);
    changed = true;
  }
  if (changed) {
    const updated = { ...manifest, dsh: { ...manifest.dsh, profile: { ...manifest.dsh.profile, bundles: next } } };
    writeAtomicContents(profile.manifestPath, `${JSON.stringify(updated, null, 2)}\n`);
  }
}

function verifyDisabledExtensionsDeselected(profile, names) {
  if (names.size === 0) return;
  const selection = profileSelection(profile);
  for (const name of names) {
    if (selection.bundles.includes(name)) throw verifyFailure(`随包禁用的扩展 ${name} 仍在 dsh.profile.bundles 中`);
  }
}

function unquoteYamlScalar(raw) {
  const withoutComment = String(raw ?? '').replace(/\s+#.*$/u, '').trim();
  if ((withoutComment.startsWith("'") && withoutComment.endsWith("'"))
    || (withoutComment.startsWith('"') && withoutComment.endsWith('"'))) {
    return withoutComment.slice(1, -1);
  }
  return withoutComment;
}

function isLegacyMailCordisName(name) {
  if (!name) return false;
  if (LEGACY_MAIL_CONFLICT_BUNDLES.has(name) || name === 'dsh-mail') return true;
  return /(?:^|[/\\])(?:dsh-coremail|dsh-mail)(?:[/\\]src[/\\]index\.mjs)?$/u.test(name);
}

/**
 * Inspect and optionally disable active legacy `dsh-mail` / `dsh-coremail` entries
 * in a profile's `cordis.yml` without creating backup files or touching `~/.zymail`.
 */
function transformLegacyMailCordis(source, { disable = false } = {}) {
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const rawLines = source.split(/\r?\n/u);
  const matched = [];
  const nextLines = [];
  let i = 0;
  while (i < rawLines.length) {
    const itemMatch = /^([ \t]*)-[ \t]+(.*)$/u.exec(rawLines[i]);
    if (!itemMatch) {
      nextLines.push(rawLines[i]);
      i += 1;
      continue;
    }
    const baseIndent = itemMatch[1].length;
    const block = [rawLines[i]];
    let j = i + 1;
    while (j < rawLines.length) {
      const line = rawLines[j];
      if (line.trim() === '' || /^[ \t]*#/u.test(line)) {
        block.push(line);
        j += 1;
        continue;
      }
      const lineIndent = (/^([ \t]*)/u.exec(line)?.[1] ?? '').length;
      if (lineIndent > baseIndent) {
        block.push(line);
        j += 1;
        continue;
      }
      break;
    }
    const propIndent = `${itemMatch[1]}  `;
    let entryId = '';
    let entryName = '';
    let disabledLineIndex = -1;
    let disabledValue = false;
    const inspectProp = (text, idx) => {
      const kv = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/u.exec(text.trim());
      if (!kv) return;
      const key = kv[1];
      const val = unquoteYamlScalar(kv[2]);
      if (key === 'id') entryId = val;
      else if (key === 'name') entryName = val;
      else if (key === 'disabled') {
        disabledLineIndex = idx;
        disabledValue = val === 'true';
      }
    };
    inspectProp(itemMatch[2], 0);
    for (let k = 1; k < block.length; k += 1) {
      if (block[k].trim() === '' || /^[ \t]*#/u.test(block[k])) continue;
      inspectProp(block[k], k);
    }
    const matchesLegacy = LEGACY_MAIL_CONFLICT_IDS.has(entryId) || isLegacyMailCordisName(entryName);
    if (matchesLegacy && !disabledValue) {
      matched.push(entryId || entryName);
      if (disable) {
        if (disabledLineIndex === 0) {
          block[0] = block[0].replace(/^([ \t]*-[ \t]+disabled[ \t]*:[ \t]*)false\b/u, '$1true');
        } else if (disabledLineIndex > 0) {
          block[disabledLineIndex] = block[disabledLineIndex].replace(/^([ \t]*disabled[ \t]*:[ \t]*)false\b/u, '$1true');
        } else {
          block.splice(1, 0, `${propIndent}disabled: true`);
        }
      }
    }
    nextLines.push(...block);
    i = j;
  }
  return { matched, changed: disable && matched.length > 0, nextSource: nextLines.join(eol) };
}

function detectLegacyMailConflicts(profile) {
  let bundles = profile.manifest?.dsh?.profile?.bundles ?? [];
  if (lstatSync(profile.manifestPath, { throwIfNoEntry: false })?.isFile() === true) {
    try {
      const manifest = JSON.parse(readFileSync(profile.manifestPath, 'utf8'));
      if (Array.isArray(manifest.dsh?.profile?.bundles)) bundles = manifest.dsh.profile.bundles;
    } catch {
      // Keep snapshot manifest when unreadable.
    }
  }
  const bundleNames = Array.isArray(bundles)
    ? bundles.filter((name) => typeof name === 'string' && LEGACY_MAIL_CONFLICT_BUNDLES.has(name))
    : [];
  const cordisPath = join(profile.dir, 'cordis.yml');
  let cordisEntries = [];
  if (lstatSync(cordisPath, { throwIfNoEntry: false })?.isFile() === true) {
    const source = readFileSync(cordisPath, 'utf8');
    cordisEntries = transformLegacyMailCordis(source, { disable: false }).matched;
  }
  return { bundles: bundleNames, cordisEntries, cordisPath };
}

function disableLegacyMailConflicts(profile, { lines } = {}) {
  const conflicts = detectLegacyMailConflicts(profile);
  const deselectedBundles = conflicts.bundles.length > 0
    ? deselectExtensionBundles(profile, new Set(conflicts.bundles))
    : [];
  let cordisPath = null;
  let previousCordisBytes = null;
  if (conflicts.cordisEntries.length > 0 && lstatSync(conflicts.cordisPath, { throwIfNoEntry: false })?.isFile() === true) {
    const prev = readFileSync(conflicts.cordisPath);
    const transformed = transformLegacyMailCordis(prev.toString('utf8'), { disable: true });
    if (transformed.changed) {
      writeAtomicContents(conflicts.cordisPath, transformed.nextSource);
      cordisPath = conflicts.cordisPath;
      previousCordisBytes = prev;
    }
  }
  if (lines && (deselectedBundles.length > 0 || cordisPath !== null)) {
    const labels = [...deselectedBundles.map((item) => item.name), ...conflicts.cordisEntries];
    lines.push(`兼容治理：已停用旧版冲突邮件插件 ${[...new Set(labels)].join('、')}`);
  }
  return { deselectedBundles, cordisPath, previousCordisBytes };
}

function restoreLegacyMailConflicts(rollback) {
  if (!rollback?.cordisPath || !rollback.previousCordisBytes) return;
  writeAtomicContents(rollback.cordisPath, rollback.previousCordisBytes);
}

function planDesktopXiaoyuan(profile, delivery, digest, baseVersion) {
  const bundles = profile.manifest.dsh?.profile?.bundles ?? [];
  if (!Array.isArray(bundles) || bundles.filter((name) => name === XIAOYUAN_PACKAGE).length > 1) return null;
  const index = bundles.indexOf(XIAOYUAN_PACKAGE);
  const hasDependency = Object.hasOwn(profile.manifest.dependencies ?? {}, XIAOYUAN_PACKAGE);
  const pendingPath = join(profile.dir, XIAOYUAN_PENDING_SELECTION);
  const pending = readJsonFileIfPresent(pendingPath);
  // A replacement delivery can repair the same suspended installation. If the
  // dependency was removed, the next install starts with the profile's own selection.
  const resuming = hasDependency && Number.isSafeInteger(pending?.index) && pending.index >= -1;
  let bundle = null;
  let code;
  if (delivery !== null) {
    try {
      const { tarballPath, sha256, version } = delivery;
      if (typeof tarballPath !== 'string' || !isAbsolute(tarballPath) || !tarballPath.endsWith('.tgz')
        || typeof version !== 'string' || !SHA256.test(sha256 ?? '')) {
        throw new InitError('XIAOYUAN_ARCHIVE_INVALID', 'init: 小原AI助手归档无效');
      }
      const packageManifest = archiveManifest(tarballPath, XIAOYUAN_PACKAGE, version, sha256);
      if (!grantsFoundationPeer(packageManifest, baseVersion) || !packageManifest.dsh?.bundle) {
        throw new InitError('XIAOYUAN_VERSION_MISMATCH', 'init: 随包小原AI助手与企业底座不匹配');
      }
      bundle = { tarballPath, tarballName: basename(tarballPath), sha256, version, packageManifest, bytes: statSync(tarballPath).size };
    } catch (error) {
      if (!(error instanceof InitError) && typeof error?.code !== 'string') throw error;
      code = error.code === 'XIAOYUAN_VERSION_MISMATCH' ? error.code : 'XIAOYUAN_ARCHIVE_INVALID';
    }
  }
  const compatible = hasDependency && grantsFoundationPeer(installedManifestOf(profile, XIAOYUAN_PACKAGE), baseVersion);
  const needsInstall = bundle !== null && (resuming || !compatible
    || artifactIdentityOf(profile, bundle, XIAOYUAN_PACKAGE, XIAOYUAN_INSTALL_RECORD).identity !== 'confirmed');
  const suspend = index >= 0 && (!compatible || needsInstall || resuming);
  if (bundle === null && !suspend && code === undefined) return null;
  return {
    bundle, needsInstall, suspend, code, pendingPath, digest,
    index: resuming ? pending.index : index,
    profileForBase: suspend ? { ...profile, manifest: xiaoyuanSelectionOf(profile.manifest, -1) } : profile,
  };
}

function saveDesktopXiaoyuanSelection(plan) {
  if (plan === null || (!plan.needsInstall && !plan.suspend)) return;
  try {
    // Suspending an old bundle and native add can both change the selection.
    writeAtomicContents(plan.pendingPath, `${JSON.stringify({ index: plan.index })}\n`);
  } catch (error) {
    if (typeof error?.code !== 'string') throw error;
    const code = 'XIAOYUAN_SELECTION_WRITE_FAILED';
    if (plan.suspend) {
      throw new InitError(code, 'init: 无法保存小原AI助手的启停状态，已保留原选择', '请确认桌面 profile 可写后重试企业配置。');
    }
    plan.code = code;
  }
}

async function completeDesktopXiaoyuan({ profile, plan, exec, launch, env, verify, lines, warnings }) {
  if (plan === null) return {};
  const failure = (code) => {
    warnings.push(`小原AI助手安装未完成（${code}），可核对随包插件后重试。`);
    return { xiaoyuan: { status: 'failed', code, enabled: profileAligned(profile, XIAOYUAN_PACKAGE).bundles } };
  };
  if (plan.code !== undefined) return failure(plan.code);
  if (plan.bundle === null) return failure('XIAOYUAN_VERSION_MISMATCH');
  const enabled = plan.index >= 0;
  if (!plan.needsInstall) return { xiaoyuan: { status: 'already-installed', version: plan.bundle.version, enabled } };

  try {
    let bundle = plan.stagedBundle;
    if (plan.preinstalled !== true) {
      bundle = { ...plan.bundle };
      bundle.tarballPath = stageDesktopArchive(profile.dshHome, plan.digest, 'xiaoyuan-plugin', bundle);
      const result = await runStep(exec, launch, [
        'plugin', '--profile', profile.name, 'add', bundle.tarballPath, '--offline', '--ignore-scripts',
      ], INSTALL_TIMEOUT_MS, 'XIAOYUAN_INSTALL_FAILED', { env });
      if (result.code !== 0) throw new InitError('XIAOYUAN_INSTALL_FAILED', 'init: DSH 离线安装小原AI助手失败');
      setDesktopXiaoyuanSelection(profile, -1);
      verifiedInstalledPackage(profile, { packageName: XIAOYUAN_PACKAGE, bundle, selected: false, needsWrite: true }, profileSelection(profile));
      if (enabled) {
        setDesktopXiaoyuanSelection(profile, plan.index);
        await verify();
      }
    }
    if (writeInstallRecord(profile, bundle, XIAOYUAN_PACKAGE, XIAOYUAN_INSTALL_RECORD) === null) {
      throw new InitError('XIAOYUAN_EVIDENCE_FAILED', 'init: 无法写入小原AI助手安装证据');
    }
    unlinkSync(plan.pendingPath);
    lines.push(`小原AI助手：已安装 ${bundle.version}，已${enabled ? '开启' : '关闭'}`);
    return { xiaoyuan: { status: 'installed', version: bundle.version, enabled } };
  } catch (error) {
    if (!(error instanceof InitError) && typeof error?.code !== 'string') throw error;
    // The native operation may already have selected the bundle.
    setDesktopXiaoyuanSelection(profile, -1);
    return failure(error instanceof InitError && error.code.startsWith('XIAOYUAN_') ? error.code : 'XIAOYUAN_INSTALL_UNVERIFIED');
  }
}

function checkFoundationSelection(profile, { version, writesBase = false, engineeringPlan = null, incomingExtensions = null, retiredOut = null, tolerateUnmatched = false } = {}) {
  const { dependencies = {} } = profile.manifest;
  const selected = profile.manifest.dsh?.profile?.bundles ?? [];
  if (!Array.isArray(selected)) throw verifyFailure('profile 的 dsh.profile.bundles 不是列表');
  const selectedForge = selected.filter((name) => typeof name === 'string' && name.startsWith('@heluo/forge-'));
  if (new Set(selectedForge).size !== selectedForge.length) throw verifyFailure('profile 重复选中 Forge bundle');
  if (PRIVATE_FOUNDATION_MEMBERS.some((name) => Object.hasOwn(dependencies, name) || selectedForge.includes(name))) {
    throw new InitError('FOUNDATION_MEMBER_CONFLICT', 'init: 目标 profile 直接安装或选中了企业底座内件', '先由管理员处理独立安装记录；底座内件只能由企业底座归档提供。');
  }
  const suiteInstalled = Object.hasOwn(dependencies, ENGINEERING_PACKAGE);
  const suiteSelected = selected.includes(ENGINEERING_PACKAGE);
  if (Object.hasOwn(dependencies, ENTRY_PACKAGE) !== selected.includes(ENTRY_PACKAGE)) throw verifyFailure(`profile 内的 ${ENTRY_PACKAGE} 安装和选择不一致`);
  if (suiteSelected && !suiteInstalled) throw verifyFailure(`profile 内的 ${ENGINEERING_PACKAGE} 安装和选择不一致`);
  if ((suiteSelected || engineeringPlan?.selected === true) && selected.some((name) => ENGINEERING_MEMBERS.includes(name))) {
    throw new InitError('ENGINEERING_SELECTION_CONFLICT', 'init: 已选中的独立 DOP/Gitee 与研发套件冲突', '先由管理员关闭冲突的独立扩展，或选用不带研发套件的交付。');
  }
  if (engineeringPlan === null && suiteInstalled && writesBase) {
    throw new InitError('ENGINEERING_RELEASE_REQUIRED', 'init: 更换底座需要同时核验已安装的研发套件', '请提供对应同批企业底座与研发套件（--engineering）；安装器不会打开已停用的套件。');
  }
  // A native selection requires the same peer and effective gates at boot or
  // when reusing the base unchanged, irrespective of who installed the suite.
  if (suiteSelected && engineeringPlan === null && !grantsFoundationPeer(installedManifestOf(profile, ENGINEERING_PACKAGE), version)) {
    throw verifyFailure(`选中的 ${ENGINEERING_PACKAGE} 不依赖底座 ${version}`);
  }
  const standalone = selectedForge.filter((name) => name !== ENTRY_PACKAGE && name !== ENGINEERING_PACKAGE);
  const activeStandalone = [];
  const inactiveStandalone = [];
  for (const name of standalone) {
    const incoming = incomingExtensions?.has(name) === true;
    const installed = installedManifestOf(profile, name);
    const declared = Object.hasOwn(dependencies, name);
    const currentValid = declared && grantsFoundationPeer(installed, version);
    if (incoming) {
      activeStandalone.push(name);
    } else if (Array.isArray(retiredOut)) {
      // With desktop deliveries, the incoming extension list is the whole
      // managed configuration. Retire removed file-delivered extensions (and
      // any extension whose peer no longer matches), while preserving
      // compatible user-installed registry extensions.
      const managedDelivery = archivePathFor(profile, dependencies[name]) !== null;
      if (managedDelivery || !currentValid) {
        retiredOut.push(name);
      } else {
        activeStandalone.push(name);
      }
    } else if (currentValid) {
      activeStandalone.push(name);
    } else if (tolerateUnmatched && declared && installed !== null) {
      inactiveStandalone.push(name);
    } else {
      throw new InitError('EXTENSION_VERSION_MISMATCH', `init: 选中的 ${name} 不依赖此次交付的底座 ${version}`, '先由管理员关闭不匹配的扩展，或使用完整同批交付；本次不更改选择。');
    }
  }
  // A declared, installed optional standalone extension that does not match this
  // base is not part of the startup gate only when the effective-config check
  // proves its versioned gate keeps it unmounted; a missing declaration or
  // manifest still fails closed. Suite selection and all base/security
  // invariants above remain fail-closed.
  return { standalone: activeStandalone, inactiveStandalone };
}

async function verifyFoundationHost(exec, launch, env, foundation) {
  const result = await runStep(exec, launch, ['--version'], VERIFY_TIMEOUT_MS, 'HOST_VERSION_UNVERIFIED', { env });
  if (result.code !== 0 || result.stdout.trim() !== foundation.verifiedDsh) {
    // The embedded entry may stop before any DSH module loads on a failed
    // pre-upgrade snapshot gate. Preserve its stable marker instead of
    // misreporting it as a host version mismatch.
    const upgradeMatch = /^UPGRADE_STATE_FAILED ([A-Z0-9_]+):/mu.exec(result.stderr);
    if (upgradeMatch !== null) {
      const subCode = upgradeMatch[1];
      const reason = /^UPGRADE_STATE_[A-Z0-9_]+$/u.test(subCode) ? subCode.toLowerCase() : 'upgrade_state_failed';
      throw new InitError(
        'UPGRADE_STATE_FAILED',
        '升级前未能完成本地状态备份，原有数据尚未迁移',
        '请根据提示检查磁盘空间与目录读写权限后重试。',
        { reason },
      );
    }
  }
  assertHostVersion(result.code === 0 ? result.stdout.trim() : null, foundation);
}

function assertHostVersion(version, foundation) {
  if (typeof version !== 'string' || version !== foundation.verifiedDsh) {
    throw new InitError('HOST_VERSION_UNVERIFIED', `init: 实际宿主版本未通过底座锁定版本 ${foundation.verifiedDsh} 的核验`, '核对 --dsh 指向的实际宿主，不以兼容版本下限代替。');
  }
}

// Only ask the profile after the safe create-or-open step: the native plugin
// command would otherwise create a profile itself. This is the same launcher
// (including the app's embedded pnpm) and profile used for the ensuing add.
// Audit: this is the only check before profile mutation that proves the exact
// pinned pnpm is in use; host --version and plugin add do not report it, so this
// probe is kept as a separate step rather than merged into later calls.
async function verifyFoundationPnpm(exec, launch, env, profile, foundation, lines, isolate = null) {
  const runIsolated = isolate ?? ((run) => withIsolatedPackageManagerEnv(env, run, { profile, exec, launch }));
  const result = await runIsolated((isolatedEnv) =>
    runStep(exec, launch, ['plugin', '--profile', profile.name, '--version'], VERIFY_TIMEOUT_MS, 'PNPM_VERSION_UNVERIFIED', { env: isolatedEnv }));
  if (result.code !== 0 || result.stdout.trim() !== foundation.verifiedPnpm) {
    const detail = reasonTail(result);
    const actual = result.code !== 0
      ? `退出码 ${result.code}${detail === '' ? '' : `：${detail}`}`
      : detail === '' ? '输出为空' : `实际输出：${detail}`;
    throw new InitError('PNPM_VERSION_UNVERIFIED', `init: 宿主未使用锁定的 pnpm ${foundation.verifiedPnpm}（${actual}）`,
      `桌面端请核对随包载荷；管理员手工维护时请准备 pnpm@${foundation.verifiedPnpm} 并使当前 PATH 和后续 DSH 启动都使用此版本。安装器不补装其他版本。`);
  }
  lines.push(`工具：目标宿主报告锁定 pnpm ${foundation.verifiedPnpm}`);
}

// Desktop can recheck an already initialized profile without the original tgz
// or secret files. Only the base requires a managed receipt here; a selected
// optional suite still needs its exact peer, nested modules and effective gates.
export async function verifyInstalledFoundation({ profile, dsh, env = process.env, exec, allowLegacy = false, runtimePatch, pairedProbe = false, onTiming, signal }) {
  const loaded = inspectProfile({ profile, env });
  if (existsSync(foundationLockPath(loaded))) throw verifyFailure('安装事务尚未结束');
  const root = installedManifestOf(loaded);
  const foundation = root === null ? null : foundationOf(root);
  const current = profileSelection(loaded);
  const launch = resolveCommandLaunch(dsh);
  if (launch === null) throw verifyFailure('无法定位正在核验的宿主');
  const cli = resolveExec(exec);
  if (foundation === null) {
    if (!allowLegacy || root === null || readInstallRecord(loaded)?.forgeEnterprise !== undefined
      || !Object.hasOwn(current.dependencies, ENTRY_PACKAGE)
      || current.bundles.filter((name) => name === ENTRY_PACKAGE).length !== 1) throw verifyFailure('无法确认已安装的企业底座契约');
    const result = await runStep(cli, launch, ['--profile', profile, '--dump-config'], VERIFY_TIMEOUT_MS, 'VERIFY_FAILED', { env });
    if (result.code !== 0) throw verifyFailure('无法读取旧版企业 profile 的有效配置');
    verifyFoundationDump(result.stdout, { legacy: true });
    return;
  }
  const version = root.version;
  const { standalone, inactiveStandalone } = checkFoundationSelection(loaded, { version, tolerateUnmatched: true });
  const packages = current.bundles.includes(ENGINEERING_PACKAGE) ? [ENTRY_PACKAGE, ENGINEERING_PACKAGE] : [ENTRY_PACKAGE];
  const record = readInstallRecord(loaded);
  if (record?.schema !== 1 || !SHA256.test(record.tarballSha256) || !SHA256.test(record.installedTreeSha256)
    || record.version !== version || !isDeepStrictEqual(record.forgeEnterprise, foundation)) {
    throw verifyFailure(`安装证据与 profile 当前的 ${ENTRY_PACKAGE} 不一致`);
  }
  const treeStart = performance.now();
  const tree = pairedProbe
    ? await workspaceTreeSha256(installedPackageDir(loaded), signal)
    : installedTreeSha256(installedPackageDir(loaded));
  onTiming?.('treeHashMs', Math.round(performance.now() - treeStart));
  if (tree !== record.installedTreeSha256) throw verifyFailure(`安装证据与 profile 当前的 ${ENTRY_PACKAGE} 不一致`);
  if (runtimePatch !== undefined && (typeof runtimePatch !== 'string' || !isAbsolute(runtimePatch))) throw verifyFailure('桌面运行门禁补丁路径无效');
  if (pairedProbe) {
    signal?.throwIfAborted();
    const verified = await verifyInstall({ exec: cli, launch, profile: loaded, lines: [], packages, foundation, version,
      standalone, inactiveStandalone, env, runtimePatch, pairedProbe, onTiming });
    if (existsSync(foundationLockPath(loaded)) || !isDeepStrictEqual(readInstallRecord(loaded), record)) {
      throw verifyFailure('核验期间底座安装状态发生变化');
    }
    return { ...verified, installation: record };
  }
  // 宿主版本与有效配置互不依赖，两条只读命令并行发出，省掉一次宿主进程的启动。
  // 两条都等到底再裁定：一条先失败时另一条还在跑，调用方取消后要等它 close；
  // 结论仍以宿主版本为先，与串行时同一个错误码。
  const [host, installed] = await Promise.allSettled([
    verifyFoundationHost(cli, launch, env, foundation),
    verifyInstall({ exec: cli, launch, profile: loaded, lines: [], packages, foundation, version, standalone, inactiveStandalone, env, runtimePatch }),
  ]);
  if (host.status === 'rejected') throw host.reason;
  if (installed.status === 'rejected') throw installed.reason;
  return installed.value;
}

function archivePathFor(profile, spec) {
  return typeof spec === 'string' && spec.startsWith('file:') && spec.length > 5
    ? resolve(profile.dir, spec.slice(5)) : null;
}

function readRawProfileFile(path, unavailableMessage) {
  try {
    if (!lstatSync(path).isFile()) throw new Error();
    return readFileSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw new InitError('RECEIPT_UNAVAILABLE', unavailableMessage, '请管理员核对 profile 的记录文件；本次不覆盖该文件。');
  }
}

function originalReceipt(profile, plan) {
  return readRawProfileFile(installRecordPath(profile, plan.recordFile), `init: 无法安全读取 ${plan.packageName} 的安装证据`);
}

function originalEngineeringState(profile) {
  return readRawProfileFile(join(profile.dir, ENGINEERING_STATE_FILE), `init: 无法安全读取 ${ENGINEERING_PACKAGE} 的用户选择记录`);
}

function readEngineeringState(profile) {
  const bytes = originalEngineeringState(profile);
  if (bytes === null) return { bytes: null, state: null };
  try {
    const parsed = JSON.parse(bytes);
    if (parsed?.schema === 1 && parsed.package === ENGINEERING_PACKAGE
      && (parsed.state === 'installed' || parsed.state === 'uninstalled')
      && (parsed.source === 'managed' || parsed.source === 'native')) {
      return { bytes, state: parsed };
    }
  } catch {
    // Corrupted selection state is treated as absent; receipt checks remain fail-closed.
  }
  return { bytes, state: null };
}

function writeEngineeringState(profile, { state, source }) {
  writeAtomicContents(
    join(profile.dir, ENGINEERING_STATE_FILE),
    `${JSON.stringify({ schema: 1, package: ENGINEERING_PACKAGE, state, source, updatedAt: new Date().toISOString() }, null, 2)}\n`,
  );
}

function hasSuiteMemberLinks(profile) {
  return ENGINEERING_MEMBERS.some((member) => profile.manifest?.optionalDependencies?.[member] === SUITE_MEMBER_LINKS[member]
    || profile.manifest?.dependencies?.[member] === SUITE_MEMBER_LINKS[member]);
}

function hasExistingFoundationContract(profile) {
  if (installedManifestOf(profile)?.forgeEnterprise !== undefined) return true;
  if (existsSync(foundationLockPath(profile))) return true;
  const receiptPath = installRecordPath(profile, INSTALL_RECORD_FILE);
  if (lstatSync(receiptPath, { throwIfNoEntry: false })?.isFile()) {
    const record = readInstallRecord(profile, ENTRY_PACKAGE, INSTALL_RECORD_FILE);
    if (record === null || record.forgeEnterprise !== undefined) return true;
  }
  if (existsSync(join(profile.dir, XIAOYUAN_INSTALL_RECORD))
    || existsSync(join(profile.dir, ENGINEERING_STATE_FILE))
    || profileCompanionReceipts(profile).length > 0) {
    return true;
  }
  return false;
}

function pathAbsent(path) {
  try {
    lstatSync(path); // A dangling link is still a residual package entry.
    return false;
  } catch (error) {
    if (error?.code === 'ENOENT') return true;
    throw error;
  }
}

function checkDesktopSecretSource(release, retainSecretSource) {
  // 交付包里还在的每一个密钥文件都要核对；已预置后删除的那些没有路径。
  const paths = [release?.secret?.path, ...(release?.credentials ?? []).map((entry) => entry.path)].filter((path) => path != null);
  if (paths.length === 0) return;
  try {
    for (const path of paths) {
      if (!lstatSync(path).isFile()) throw new Error();
    }
    // 系统包管理的来源只读不删：上面的常规文件核对已经做完。
    if (retainSecretSource) return;
    for (const path of paths) {
      accessSync(dirname(path), constants.W_OK);
      if (process.platform === 'win32') {
        accessSync(path, constants.W_OK);
        // fs.access cannot test Windows ACLs. Exercise create and delete in the
        // ordinary inherited ACL before any profile or credential write.
        const probe = join(dirname(path), `.heluo-write-probe-${randomUUID()}`);
        writeFileSync(probe, '', { flag: 'wx', mode: 0o600 });
        unlinkSync(probe);
      }
    }
  } catch {
    throw new InitError(
      'IAM_SECRET_DELIVERY_NOT_WRITABLE',
      'init: 密钥文件所在交付目录不可写，预置后无法删除原文件。',
      '检查交付目录的权限后重试。',
    );
  }
}

export function preflightDesktopDelivery(directory, { retainSecretSource = false } = {}) {
  checkDesktopSecretSource(readPrivateRelease(directory, { verifyTarball: false }), retainSecretSource === true);
}

// The persistent store is a rollback source for pnpm file: references.
// Keep the release metadata and IAM secret in the original delivery directory.
function stageDesktopArchive(dshHome, digest, component, bundle) {
  try {
    if (!bundle.tarballName.endsWith('.tgz') || !lstatSync(bundle.tarballPath).isFile()) throw new Error();
    let directory = dshHome;
    for (const segment of ['enterprise-archives', digest.slice(0, 12), component]) {
      directory = join(directory, segment);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (!lstatSync(directory).isDirectory()) throw new Error();
    }

    const target = join(directory, bundle.tarballName);
    if (!pathAbsent(target)) {
      const info = lstatSync(target);
      if (!info.isFile()) throw new Error();
      if (info.size === bundle.bytes && sha256File(target) === bundle.sha256) return target;
    }
    let bytes = bundle[TARBALL_BYTES];
    if (!(bytes instanceof Uint8Array)) {
      bytes = readFileSync(bundle.tarballPath);
      if (createHash('sha256').update(bytes).digest('hex') !== bundle.sha256) throw new Error();
    }
    const temp = `${target}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temp, bytes, { mode: 0o600, flag: 'wx' });
      renameSync(temp, target);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
    return target;
  } catch {
    throw new InitError(
      'ASSETS_ARCHIVE_INVALID',
      `init: 无法安全暂存企业插件归档 ${bundle.tarballName}`,
      '请检查应用数据目录是否可写，且交付和暂存归档均为普通文件，然后重试企业配置。',
    );
  }
}

function removeLegacyDesktopSecret(release, lines) {
  const { binding, path } = release.secret;
  const copy = join(dirname(release.tarballPath), basename(path));
  if (resolve(copy) === resolve(path)) return;
  try {
    const info = lstatSync(copy, { throwIfNoEntry: false });
    if (info === undefined) return;
    if (info.isFile() && sha256File(copy) === binding.sha256) {
      unlinkSync(copy);
      return;
    }
  } catch {
    // The credential is already verified. An orphan in the old cache cannot
    // be recovered by rolling back the package installation.
  }
  lines.push('IAM 客户端密钥：已预置；请管理员核查本次交付对应的历史暂存副本。');
}

function installationAbsent(profile, selection, name) {
  return !Object.hasOwn(selection.dependencies, name) && !selection.bundles.includes(name)
    && pathAbsent(installedPackageDir(profile, name));
}

function validHistoricalEngineeringReceipt(bytes) {
  try {
    const record = JSON.parse(bytes);
    return record?.schema === 1 && record.package === ENGINEERING_PACKAGE
      && typeof record.version === 'string' && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.test(record.version)
      && typeof record.tarballName === 'string' && /^[^/\\]+\.tgz$/u.test(record.tarballName)
      && typeof record.tarballSha256 === 'string' && SHA256.test(record.tarballSha256)
      && typeof record.installedTreeSha256 === 'string' && SHA256.test(record.installedTreeSha256)
      && typeof record.installedAt === 'string' && Number.isFinite(Date.parse(record.installedAt));
  } catch {
    return false;
  }
}

function recoveryUnavailable(name) {
  return new InitError(
    'ROLLBACK_UNAVAILABLE',
    `init: ${name} 缺少可核验的旧安装证据或旧制品归档`,
    '保留桌面 profile 并核对安装回执。若原归档随旧 App 被覆盖，在原位置恢复受信旧 App，再用新版安装器执行 --prepare-desktop-rollback。',
  );
}

function preservesUninstalledEngineering(profile, { allowCorruptReceiptReset = false, warnings = null } = {}) {
  const selection = { dependencies: profile.manifest.dependencies ?? {}, bundles: profile.manifest.dsh?.profile?.bundles ?? [] };
  if (!Array.isArray(selection.bundles)) throw verifyFailure('profile 的 dsh.profile.bundles 不是列表');
  try {
    if (!installationAbsent(profile, selection, ENGINEERING_PACKAGE)) return false;
    const { state } = readEngineeringState(profile);
    if (state !== null) return true;
    const bytes = originalReceipt(profile, { packageName: ENGINEERING_PACKAGE, recordFile: ENGINEERING_INSTALL_RECORD_FILE });
    if (bytes === null) return hasSuiteMemberLinks(profile);
    if (validHistoricalEngineeringReceipt(bytes)) return true;
    if (allowCorruptReceiptReset) {
      const receiptPath = installRecordPath(profile, ENGINEERING_INSTALL_RECORD_FILE);
      if (existsSync(receiptPath)) unlinkSync(receiptPath);
      warnings?.push(`warn: ${ENGINEERING_PACKAGE} 的历史安装证据已损坏，已按 --reinstall-without-rollback 清理并保留未安装状态。`);
      return true;
    }
  } catch (error) {
    if (error instanceof InitError) throw error;
  }
  throw recoveryUnavailable(ENGINEERING_PACKAGE);
}

function canReuseNativeSuite(profile, { engineering, releaseVersion, enterprisePlan, hasCompanionWrites, preserveEngineering, engState, lines }) {
  if (!preserveEngineering || enterprisePlan.needsWrite || hasCompanionWrites) return null;
  if (!Object.hasOwn(profile.manifest.dependencies ?? {}, ENGINEERING_PACKAGE)) return null;
  if (installedVersionOf(profile, ENGINEERING_PACKAGE) !== engineering.version) return null;
  const receiptBytes = originalReceipt(profile, { packageName: ENGINEERING_PACKAGE, recordFile: ENGINEERING_INSTALL_RECORD_FILE });
  if (receiptBytes !== null) {
    const receipt = readInstallRecord(profile, ENGINEERING_PACKAGE, ENGINEERING_INSTALL_RECORD_FILE);
    const recognizedOldReceipt = receipt !== null
      && validHistoricalEngineeringReceipt(receiptBytes)
      && (receipt.version !== engineering.version || engState.state?.state === 'uninstalled' || engState.state?.source === 'native');
    if (!recognizedOldReceipt) return null;
  }
  if (!grantsFoundationPeer(installedManifestOf(profile, ENGINEERING_PACKAGE), releaseVersion)) {
    throw verifyFailure(`原生安装的 ${ENGINEERING_PACKAGE} 不依赖底座 ${releaseVersion}`);
  }
  lines.push(receiptBytes === null
    ? '研发扩展：保留同版原生安装与选择，本次不生成套件安装证据'
    : '研发扩展：识别历史旧回执并保留合法原生重装与选择，本次不生成套件安装证据');
  return {
    selected: (profile.manifest.dsh?.profile?.bundles ?? []).includes(ENGINEERING_PACKAGE),
    fromHistoricalReceipt: receiptBytes !== null,
  };
}

// The original file: reference can disappear when Finder replaces an older
// application. Only the desktop profile can use this explicit pre-update cache.
function desktopRollbackPath(profile, record, { create = false } = {}) {
  const { tarballName, tarballSha256 } = record;
  if (typeof tarballSha256 !== 'string' || !SHA256.test(tarballSha256)
    || typeof tarballName !== 'string' || !/^[a-z\d][a-z\d._-]*\.tgz$/iu.test(tarballName)) {
    throw recoveryUnavailable(record.package);
  }
  let directory = profile.dshHome;
  for (const segment of ['enterprise-archives', 'desktop-rollback', tarballSha256]) {
    directory = join(directory, segment);
    if (create) mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory()) throw recoveryUnavailable(record.package);
  }
  return join(directory, tarballName);
}

/** 受管桌面扩展：随企业包交付、以独立包名留在 profile 的直接依赖（不含底座与研发套件）。 */
function isManagedDesktopExtensionName(name) {
  return typeof name === 'string' && name.startsWith('@heluo/forge-')
    && name !== ENTRY_PACKAGE && name !== ENGINEERING_PACKAGE;
}

function desktopRollbackCandidates(profile, tarballName) {
  const root = join(profile.dshHome, 'enterprise-archives', 'desktop-rollback');
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && SHA256.test(entry.name))
    .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
    .map((entry) => join(root, entry.name, tarballName));
}

// 旧版 profile 的随包扩展没有安装回执：从已安装清单、原 file: 归档和
// 升级前保留的本地归档推导出与回执同形的记录，供准备与回滚共用。
function resolveManagedDependencyArchive(profile, packageName, spec, recordFile = null) {
  const original = archivePathFor(profile, spec);
  if (original === null) return null;
  if (recordFile !== null) {
    const record = readInstallRecord(profile, packageName, recordFile);
    if (record !== null) {
      try {
        return { ...recoveryArchive(profile, original, packageName, record), record };
      } catch {
        // Fall through to the current installation when the historical receipt
        // is unavailable or no longer matches the retained archive.
      }
    }
  }
  const installed = installedManifestOf(profile, packageName);
  const version = installed?.version;
  if (typeof version !== 'string' || version === '') throw recoveryUnavailable(packageName);
  const tarballName = basename(original);
  let treeSha256 = '';
  try {
    treeSha256 = installedTreeSha256(installedPackageDir(profile, packageName));
  } catch {
    // A legacy extension may be missing its installed tree; the archive still
    // pins the package name and version restored from the backup.
  }
  const candidates = [original, ...desktopRollbackCandidates(profile, tarballName)];
  try {
    const windows = windowsSetupRollbackPath(original, packageName, { tarballName });
    if (windows !== null) candidates.push(windows);
  } catch {
    // The adjacent Windows stash is an optional fallback.
  }
  for (const candidate of candidates) {
    try {
      if (!lstatSync(candidate).isFile()) continue;
      const tarballSha256 = sha256File(candidate);
      archiveManifest(candidate, packageName, version, tarballSha256);
      return {
        path: candidate,
        fromBackup: candidate !== original,
        record: { schema: 1, package: packageName, version, tarballName, tarballSha256, installedTreeSha256: treeSha256 },
      };
    } catch {
      // Try the next independently verified copy.
    }
  }
  throw recoveryUnavailable(packageName);
}

/**
 * Windows 安装包在 `enterprise-assets/` 里按角色分目录存放本次 tgz，回滚归档在
 * `<app>.heluo-archives` 下镜像同样的角色目录。角色是显式映射：伴随包（如
 * dsh-plugin-teamflow）在 `engineering-plugin/companions` 下，绝不能按「不是底座
 * 就是研发套件」的旧默认值归到 engineering-plugin 角色里；随包扩展沿用各自的
 * `<role>-plugin` 目录。
 */
const WINDOWS_ROLLBACK_ROLES = new Map([
  [ENTRY_PACKAGE, ['enterprise-plugin']],
  [ENGINEERING_PACKAGE, ['engineering-plugin']],
]);
const WINDOWS_COMPANION_ROLE = Object.freeze(['engineering-plugin', COMPANION_DIRECTORY]);

function windowsSetupRollbackPath(path, packageName, record) {
  const role = WINDOWS_ROLLBACK_ROLES.get(packageName)
    ?? (COMPANION_NAME.test(packageName) && packageName !== ENTRY_PACKAGE && packageName !== ENGINEERING_PACKAGE
      ? WINDOWS_COMPANION_ROLE
      : (isManagedDesktopExtensionName(packageName) && EXTENSION_ARCHIVE_COMPONENT.test(basename(dirname(path)))
        ? [basename(dirname(path))] : null));
  if (role === null) return null;
  const assets = dirname(dirname(path));
  if (basename(dirname(path)) !== role.at(-1) || basename(assets) !== 'enterprise-assets'
    || basename(path) !== record.tarballName) return null;
  if (role.length > 1 && basename(dirname(dirname(path))) !== role.at(-2)) return null;
  const parent = dirname(assets);
  const bundled = basename(parent) === 'resources';
  const app = bundled ? dirname(parent) : parent;
  const stash = `${app}.heluo-archives`;
  const root = bundled ? stash : join(stash, 'adjacent');
  const directory = join(root, ...role);
  if (![stash, root, directory].every((part) => lstatSync(part, { throwIfNoEntry: false })?.isDirectory())) return null;
  return join(directory, record.tarballName);
}

function recoveryArchive(profile, path, packageName, record) {
  try {
    archiveManifest(path, packageName, record.version, record.tarballSha256);
    return { path, fromBackup: false };
  } catch {
    // The file: source may be gone with an older application: fall back to the
    // explicit pre-update cache, then to the installer's adjacent stash.
  }

  const locations = [
    () => desktopRollbackPath(profile, record),
    () => windowsSetupRollbackPath(path, packageName, record),
  ];
  for (const locate of locations) {
    try {
      const backup = locate();
      if (backup === null || !lstatSync(backup).isFile()) continue;
      archiveManifest(backup, packageName, record.version, record.tarballSha256);
      return { path: backup, fromBackup: true };
    } catch {
      // A different candidate must independently satisfy the same receipt.
    }
  }
  throw recoveryUnavailable(packageName);
}

function prepareRecovery(profile, plans, selection) {
  return plans.filter((plan) => plan.needsWrite).map((plan) => {
    const previousReceipt = originalReceipt(profile, plan);
    try {
      if (installationAbsent(profile, selection, plan.packageName)
        && (previousReceipt === null || (plan.packageName === ENGINEERING_PACKAGE && validHistoricalEngineeringReceipt(previousReceipt)))) {
        // No previous package to reinstall; a former suite's receipt is still restored byte for byte.
        return { plan, path: null, receiptBytes: previousReceipt };
      }
      const record = previousReceipt === null ? null : JSON.parse(previousReceipt);
      const path = archivePathFor(profile, selection.dependencies[plan.packageName]);
      if (plan.replacing === null || record?.schema !== 1 || record.package !== plan.packageName
        || record.version !== plan.replacing || !SHA256.test(record.tarballSha256)
        || path === null || selection.bundles.includes(plan.packageName) !== (plan.selected !== false)
        || artifactIdentityOf(profile, { version: plan.replacing, sha256: record.tarballSha256 }, plan.packageName, plan.recordFile).identity !== 'confirmed') throw new Error();
      const archive = recoveryArchive(profile, path, plan.packageName, record);
      return { plan, ...archive, record, receiptBytes: previousReceipt };
    } catch {
      throw recoveryUnavailable(plan.packageName);
    }
  });
}

function writeAtomicContents(target, contents) {
  const temp = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, contents, { mode: 0o600, flag: 'wx' });
    renameSync(temp, target);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}

function recordAtomic(profile, plan, contents) {
  writeAtomicContents(installRecordPath(profile, plan.recordFile), contents);
}

function preserveDesktopRollbackArchive(profile, path, record) {
  try {
    const backup = desktopRollbackPath(profile, record, { create: true });
    if (path !== backup) {
      if (!pathAbsent(backup) && !lstatSync(backup).isFile()) throw recoveryUnavailable(record.package);
      const contents = readFileSync(path);
      if (createHash('sha256').update(contents).digest('hex') !== record.tarballSha256) throw recoveryUnavailable(record.package);
      if (pathAbsent(backup) || sha256File(backup) !== record.tarballSha256) writeAtomicContents(backup, contents);
    }
    return { package: record.package, version: record.version, sha256: record.tarballSha256 };
  } catch (error) {
    if (error instanceof InitError && error.code === 'ROLLBACK_UNAVAILABLE') throw error;
    throw recoveryUnavailable(record.package);
  }
}

function prepareDesktopRollback(profile) {
  const selection = profileSelection(profile);
  const version = installedVersionOf(profile);
  if (version === null || foundationOf(installedManifestOf(profile)) === null || !selection.bundles.includes(ENTRY_PACKAGE)) {
    throw recoveryUnavailable(ENTRY_PACKAGE);
  }
  checkFoundationSelection(profile, { version, tolerateUnmatched: true });
  const packages = [[ENTRY_PACKAGE, INSTALL_RECORD_FILE], [ENGINEERING_PACKAGE, ENGINEERING_INSTALL_RECORD_FILE]];
  const plans = packages.filter(([name]) => Object.hasOwn(selection.dependencies, name)).map(([packageName, recordFile]) => ({
    packageName,
    recordFile,
    needsWrite: true,
    replacing: installedVersionOf(profile, packageName),
    selected: selection.bundles.includes(packageName),
  }));
  const archives = [];
  const handled = new Set();
  for (const { path, record } of prepareRecovery(profile, plans, selection)) {
    archives.push(preserveDesktopRollbackArchive(profile, path, record));
    handled.add(record.package);
  }
  // 覆盖所有受管 file: 依赖：小原、伴随包与其余随包扩展也要在覆盖 App 前
  // 归档到持久目录，回滚时不再读取旧安装目录（issue #1072）。
  const addManaged = (packageName, recordFile) => {
    if (handled.has(packageName) || !Object.hasOwn(selection.dependencies, packageName)) return;
    handled.add(packageName);
    const spec = selection.dependencies[packageName];
    if (archivePathFor(profile, spec) === null) return;
    const resolved = resolveManagedDependencyArchive(profile, packageName, spec, recordFile);
    archives.push(preserveDesktopRollbackArchive(profile, resolved.path, resolved.record));
  };
  addManaged(XIAOYUAN_PACKAGE, XIAOYUAN_INSTALL_RECORD);
  for (const receipt of profileCompanionReceipts(profile)) addManaged(receipt.package, receipt.recordFile);
  for (const packageName of Object.keys(selection.dependencies)) {
    if (isManagedDesktopExtensionName(packageName)) addManaged(packageName, null);
  }
  return archives;
}

/** 升级前记录旧 profile 里所有受管随包扩展的回滚来源；旧恢复失败时不得再产生二次异常。 */
function prepareExtensionRecovery(profile, selection, handled = new Set(), { allowUnrecoverable = false } = {}) {
  const items = [];
  const unrecoverable = [];
  for (const [packageName, spec] of Object.entries(selection.dependencies ?? {})) {
    if (!isManagedDesktopExtensionName(packageName) || handled.has(packageName)) continue;
    if (archivePathFor(profile, spec) === null) continue;
    try {
      const archive = resolveManagedDependencyArchive(profile, packageName, spec);
      items.push({ plan: { packageName }, ...archive });
    } catch (error) {
      if (allowUnrecoverable && error instanceof InitError && error.code === 'ROLLBACK_UNAVAILABLE') {
        unrecoverable.push({ packageName, recordFile: packageName === XIAOYUAN_PACKAGE ? XIAOYUAN_INSTALL_RECORD : null });
        continue;
      }
      throw error;
    }
  }
  return { items, unrecoverable };
}

// If one member is changing, pnpm needs every retained file: source as well.
// Re-add only a retained desktop member whose recorded source has disappeared
// and whose current delivery and saved rollback archive both match its receipt.
function relocateRetainedDesktopArchives(profile, plans, { allowUnrecoverable = false } = {}) {
  if (!plans.some((plan) => plan.needsWrite)) return;
  const selection = profileSelection(profile);
  for (const plan of plans) {
    if (plan.needsWrite || plan.identity?.identity !== 'confirmed') continue;
    try {
      const [previous] = prepareRecovery(profile, [{ ...plan, needsWrite: true, replacing: plan.installed }], selection);
      if (previous.fromBackup) {
        plan.needsWrite = true;
        plan.replacing = plan.installed;
      }
    } catch (error) {
      if (allowUnrecoverable && error instanceof InitError && error.code === 'ROLLBACK_UNAVAILABLE') {
        plan.needsWrite = true;
        plan.replacing = plan.installed;
        continue;
      }
      throw error;
    }
  }
}

function unrecoverableFoundationPlans(profile, plans, selection, foundation, { requireRetainedArchive = true } = {}) {
  const unrecoverable = [];
  for (const plan of plans) {
    try {
      if (plan.needsWrite) {
        prepareRecovery(profile, [plan], selection);
      } else {
        verifyRetainedPackage(profile, plan, selection, foundation, { requireArchive: requireRetainedArchive });
      }
    } catch (error) {
      if (error instanceof InitError && (error.code === 'ROLLBACK_UNAVAILABLE' || error.code === 'FOUNDATION_RECEIPT_UNVERIFIED')) {
        unrecoverable.push(plan);
        continue;
      }
      throw error;
    }
  }
  return unrecoverable;
}

async function resetUnrecoverableFoundationPackages({ profile, plans, packageStep, lines, warnings }) {
  const names = plans.map((plan) => plan.packageName);
  const message = `${names.join('、')} 缺少可核验的旧归档或旧安装证据，已按 --reinstall-without-rollback 清理旧记录并转为向前重装（不支持回滚到旧版）。`;
  warnings.push(`warn: ${message}`);
  lines.push(`修复：${message}`);
  if (names.includes(ENGINEERING_PACKAGE)) dropSuiteMemberLinks(profile);
  const selection = profileSelection(profile);
  const present = names.filter((name) => Object.hasOwn(selection.dependencies, name));
  if (present.length > 0) {
    const removed = await packageStep(['plugin', '--profile', profile.name, 'remove', ...present], 'INSTALL_FAILED');
    if (removed.code !== 0) {
      throw new InitError('INSTALL_FAILED', `init: 清理缺少回滚证据的旧包失败（退出码 ${removed.code}）`, '停止目标 DSH，并检查宿主包管理日志后重试。');
    }
  }
  for (const plan of plans) {
    if (typeof plan.recordFile === 'string') {
      const receiptPath = installRecordPath(profile, plan.recordFile);
      if (existsSync(receiptPath)) unlinkSync(receiptPath);
    }
    plan.needsWrite = true;
    plan.replacing = null;
    plan.identity = null;
  }
}

function restoredSelectionMatches(profile, before, current, recovery, extraRestores = []) {
  const dependencies = { ...before.dependencies };
  for (const { plan, path, fromBackup } of [...recovery, ...extraRestores]) {
    if (!fromBackup) continue;
    const spec = current.dependencies[plan.packageName];
    const restored = archivePathFor(profile, spec);
    if (restored === null || realpathSync(restored) !== realpathSync(path)) return false;
    dependencies[plan.packageName] = spec;
  }
  return isDeepStrictEqual(current, { dependencies, bundles: before.bundles });
}

function verifiedInstalledPackage(profile, plan, current) {
  const manifest = installedManifestOf(profile, plan.packageName);
  const installedSpec = archivePathFor(profile, current.dependencies[plan.packageName]);
  if (!isDeepStrictEqual(manifest, plan.bundle.packageManifest) || installedSpec === null
    || current.bundles.filter((name) => name === plan.packageName).length !== (plan.selected === false ? 0 : 1)) {
    throw verifyFailure(`实际安装、制品或选择与 ${plan.packageName} ${plan.bundle.version} 不一致`);
  }
  // A no-write plan proves the reused bytes from the delivery, receipt and
  // installation tree, not by reopening a former delivery path. A new add
  // must still resolve to the just-verified delivery and its archive bytes.
  if (plan.needsWrite) {
    archiveManifest(installedSpec, plan.packageName, plan.bundle.version, plan.bundle.sha256);
    if (realpathSync(installedSpec) !== realpathSync(plan.bundle.tarballPath)) {
      throw verifyFailure(`宿主写入的 ${plan.packageName} 归档来源与本次交付不一致`);
    }
  }
}

function verifyRetainedPackage(profile, plan, selection, foundation, { requireArchive = false } = {}) {
  verifiedInstalledPackage(profile, plan, selection);
  const record = readInstallRecord(profile, plan.packageName, plan.recordFile);
  if (artifactIdentityOf(profile, plan.bundle, plan.packageName, plan.recordFile).identity !== 'confirmed' || record?.schema !== 1
    || (plan.packageName === ENTRY_PACKAGE && !isDeepStrictEqual(record.forgeEnterprise, foundation))) {
    throw new InitError('FOUNDATION_RECEIPT_UNVERIFIED', `init: ${plan.packageName} 同版本安装缺少已核验的制品或底座记录`, '不会把旧记录升级为受管证据；请由管理员用已核验的交付版本和旧归档执行维护。');
  }
  if (requireArchive) {
    try {
      archiveManifest(archivePathFor(profile, selection.dependencies[plan.packageName]), plan.packageName, plan.bundle.version, record.tarballSha256);
    } catch {
      throw recoveryUnavailable(plan.packageName);
    }
  }
}

function restoreBytes(path, bytes) {
  if (bytes === null) {
    if (existsSync(path)) unlinkSync(path);
  } else {
    writeAtomicContents(path, bytes);
  }
}

async function verifyUnmodifiedBeforeWrite({
  profile, activePlans, recovery, extensionWrites, before, manifestAtEntry, readDump, oldDump, foundation, published,
  engineeringStateAtEntry, credentialStateUnknown,
}) {
  if (published.length > 0 || credentialStateUnknown) return false;
  for (const item of recovery) {
    if (item.path === null) {
      if (!pathAbsent(installedPackageDir(profile, item.plan.packageName))) return false;
      continue;
    }
    archiveManifest(item.path, item.plan.packageName, item.record.version, item.record.tarballSha256);
    if (installedVersionOf(profile, item.plan.packageName) !== item.record.version
      || installedTreeSha256(installedPackageDir(profile, item.plan.packageName)) !== item.record.installedTreeSha256) {
      return false;
    }
  }
  for (const ext of extensionWrites) {
    const name = ext.manifest.name;
    if (!Object.hasOwn(before.dependencies, name) && !pathAbsent(installedPackageDir(profile, name))) return false;
  }
  const currentBytes = readFileSync(profile.manifestPath);
  if (!currentBytes.equals(manifestAtEntry)) return false;
  const current = profileSelection(profile);
  if (!restoredSelectionMatches(profile, before, current, recovery)) return false;
  if (recovery.some(({ plan, receiptBytes }) => !isDeepStrictEqual(originalReceipt(profile, plan), receiptBytes))) return false;
  if (!isDeepStrictEqual(originalEngineeringState(profile), engineeringStateAtEntry)) return false;
  for (const plan of activePlans) {
    if (plan.unverified === true) continue;
    if (!plan.needsWrite) verifyRetainedPackage(profile, plan, current, foundation, { requireArchive: true });
  }
  if (await readDump() !== oldDump) return false;
  return true;
}

async function installFoundation({
  activePlans, recovery, extensionRecovery = [], extensionWrites = [], xiaoyuanPlan = null, standalone = [], disabledExtensions = new Set(), mailConflictGovernance = false, packageStep, profile, before, verify, readDump, oldDump, provision, foundation, lines,
  nextEngineeringState = null,
}) {
  // 回滚要把清单还原成进入本次安装时的字节：成员 link 的重建会重排键序与缩进。
  const manifestAtEntry = readFileSync(profile.manifestPath);
  const engineeringStateAtEntry = originalEngineeringState(profile);
  let engineeringStateUpdated = false;
  // 原生市场的默认选择属于这次安装事务：在首次包操作成功后才写入清单，成功时随安装保留，
  // 后续失败时随原选择一起恢复；首次包操作失败时清单保持入口原字节，不破坏未修改核验。
  let pluginMarketBundleAdded = false;
  const identities = new Map();
  const published = [];
  let credentialStateUnknown = false;
  let xiaoyuanMerged = xiaoyuanPlan?.stagedBundle !== undefined && xiaoyuanPlan.code === undefined;
  let initialAddAttempted = false;
  let initialAddSucceeded = false;
  let deselectedDisabledBundles = [];
  let legacyConflictRollback = null;
  const add = ['plugin', '--profile', profile.name, 'add'];
  try {
    // Give native pnpm the complete peer set in a single package operation.
    const baseInstallArgs = [
      ...add,
      ...recovery.map(({ plan }) => plan.bundle.tarballPath),
      ...extensionWrites.map((ext) => ext.path),
    ];
    const installArgs = [
      ...baseInstallArgs,
      ...(xiaoyuanMerged ? [xiaoyuanPlan.stagedBundle.tarballPath] : []),
      '--offline',
      '--ignore-scripts',
    ];
    initialAddAttempted = true;
    let install = await packageStep(installArgs, 'INSTALL_FAILED');
    if (install.code !== 0 && xiaoyuanMerged) {
      xiaoyuanMerged = false;
      xiaoyuanPlan.preinstalled = false;
      install = await packageStep([...baseInstallArgs, '--offline', '--ignore-scripts'], 'INSTALL_FAILED');
    }
    initialAddSucceeded = install.code === 0;
    if (install.code !== 0) {
      throw new InitError('INSTALL_FAILED', formatPackageFailure('dsh plugin add 失败', install), '停止目标 DSH，并检查宿主包管理日志后重试。');
    }
    lines.push('安装：受管组合 dsh 退出码 0');
    if (xiaoyuanMerged) setDesktopXiaoyuanSelection(profile, -1);
    selectExtensionBundles(profile, new Set(extensionWrites.map((ext) => ext.manifest.name).filter((name) => !disabledExtensions.has(name))));
    pluginMarketBundleAdded = enablePluginMarketBundle(profile);
    if (pluginMarketBundleAdded) lines.push(`插件市场：已默认启用 ${PLUGIN_MARKET_BUNDLE}`);
    const current = profileSelection(profile);
    const changed = new Set([
      ...recovery.map(({ plan }) => plan.packageName),
      ...extensionWrites.map((ext) => ext.manifest.name),
      ...(xiaoyuanMerged ? [XIAOYUAN_PACKAGE] : []),
    ]);
    const newlyInstalled = new Set([
      ...recovery.filter(({ path }) => path === null).map(({ plan }) => plan.packageName),
      ...extensionWrites.filter((ext) => !before.bundles.includes(ext.manifest.name)).map((ext) => ext.manifest.name),
      ...(pluginMarketBundleAdded ? [PLUGIN_MARKET_BUNDLE] : []),
    ]);
    const unchangedDependencies = ({ dependencies }) => Object.fromEntries(Object.entries(dependencies).filter(([name]) => !changed.has(name)));
    if (!isDeepStrictEqual(unchangedDependencies(current), unchangedDependencies(before))
      || !isDeepStrictEqual(current.bundles.filter((name) => !newlyInstalled.has(name)), before.bundles)) {
      throw verifyFailure('宿主包操作改变了不属于本次维护的依赖或选择');
    }
    // 成员固定只能发生在底座与套件就位之后：此时套件自带副本已存在，link 才能指过去。
    if (recovery.some(({ plan }) => plan.packageName === ENGINEERING_PACKAGE)) {
      await pinSuiteMembers({ packageStep, profile, lines });
    }
    for (const plan of activePlans) {
      // 保留旧版的伴随包（required=false）不是本次交付的制品，只做对齐核验，不按交付摘要判失败。
      if (plan.unverified === true) continue;
      if (plan.needsWrite) verifiedInstalledPackage(profile, plan, current);
      else verifyRetainedPackage(profile, plan, current, foundation, { requireArchive: true });
    }
    let xiaoyuanVerified = false;
    if (xiaoyuanMerged) {
      try {
        verifiedInstalledPackage(profile, { packageName: XIAOYUAN_PACKAGE, bundle: xiaoyuanPlan.stagedBundle, selected: false, needsWrite: true }, profileSelection(profile));
        xiaoyuanVerified = true;
      } catch (error) {
        if (!(error instanceof InitError) && typeof error?.code !== 'string') throw error;
        setDesktopXiaoyuanSelection(profile, -1);
        xiaoyuanPlan.preinstalled = false;
        xiaoyuanPlan.code = 'XIAOYUAN_INSTALL_UNVERIFIED';
      }
    }
    if (disabledExtensions.size > 0) {
      const installedAfterAdd = profileSelection(profile);
      for (const ext of extensionWrites) {
        if (disabledExtensions.has(ext.manifest.name) && !Object.hasOwn(installedAfterAdd.dependencies, ext.manifest.name)) {
          throw verifyFailure(`随包禁用的扩展 ${ext.manifest.name} 未安装`);
        }
      }
      deselectedDisabledBundles = deselectExtensionBundles(profile, disabledExtensions)
        .filter(({ name }) => before.bundles.includes(name));
      verifyDisabledExtensionsDeselected(profile, disabledExtensions);
      lines.push(`扩展：随包但未启用 ${[...disabledExtensions].join('、')}`);
    }
    if (mailConflictGovernance && profileSelection(profile).bundles.includes(MAIL_PACKAGE)) {
      legacyConflictRollback = disableLegacyMailConflicts(profile, { lines });
      if (legacyConflictRollback.deselectedBundles.length > 0) {
        deselectedDisabledBundles = [
          ...deselectedDisabledBundles,
          ...legacyConflictRollback.deselectedBundles.filter(({ name }) => before.bundles.includes(name)),
        ];
      }
    }
    let verification;
    if (xiaoyuanVerified && xiaoyuanPlan.index >= 0) {
      setDesktopXiaoyuanSelection(profile, xiaoyuanPlan.index);
      try {
        verification = await verify([...standalone, XIAOYUAN_PACKAGE]);
        xiaoyuanPlan.preinstalled = true;
      } catch (error) {
        if (!(error instanceof InitError) && typeof error?.code !== 'string') throw error;
        setDesktopXiaoyuanSelection(profile, -1);
        xiaoyuanPlan.preinstalled = false;
        xiaoyuanPlan.code = 'XIAOYUAN_INSTALL_UNVERIFIED';
        verification = await verify();
      }
    } else {
      verification = await verify();
      if (xiaoyuanVerified) xiaoyuanPlan.preinstalled = true;
    }
    // Publish the base receipt last. Until then the old one either still
    // matches the old tree or fails closed against the new tree and selection.
    for (const item of recovery.toReversed()) {
      const { plan } = item;
      const record = {
        schema: 1, package: plan.packageName, version: plan.bundle.version,
        tarballName: plan.bundle.tarballName, tarballSha256: plan.bundle.sha256,
        installedTreeSha256: installedTreeSha256(installedPackageDir(profile, plan.packageName)),
        installedAt: new Date().toISOString(),
        ...(plan.packageName === ENTRY_PACKAGE ? { forgeEnterprise: foundation } : {}),
      };
      published.push(item);
      recordAtomic(profile, plan, `${JSON.stringify(record, null, 2)}\n`);
    }
    if (nextEngineeringState !== null) {
      engineeringStateUpdated = true;
      writeEngineeringState(profile, nextEngineeringState);
    }
    for (const plan of activePlans) identities.set(plan.packageName, plan.identity ?? { identity: 'confirmed' });
    // Provision last: a keychain write/rebind plus delivery-file cleanup is
    // not reversible by package rollback, and no evidence write follows it.
    const secret = await provision(() => { credentialStateUnknown = true; });
    return { verification, secret, identities };
  } catch (error) {
    if (initialAddAttempted && !initialAddSucceeded && error instanceof InitError && error.code === 'PROFILE_STORE_MISMATCH') {
      let unmodified = false;
      try {
        unmodified = await verifyUnmodifiedBeforeWrite({
          profile, activePlans, recovery, extensionWrites, before, manifestAtEntry, readDump, oldDump, foundation, published,
          engineeringStateAtEntry, credentialStateUnknown,
        });
      } catch {
        unmodified = false;
      }
      if (unmodified) {
        error.rollback = { status: 'restored' };
        error.next = `首次写入被 store 不一致拒绝，已核验原包树、原归档、选择、回执和有效配置均未改变，可直接纠正存储目录后重试。${error.next}`;
        lines.push('恢复：首次写入被 store 不一致拒绝，已核验原状态未变，跳过多余重装');
        throw error;
      }
    }
    let restored = true;
    let skippedOfflineRollback = false;
    if (xiaoyuanPlan !== null) xiaoyuanPlan.preinstalled = false;
    const extensionRecoveryNames = new Set(extensionRecovery.map(({ plan }) => plan.packageName));
    const xiaoyuanExtraRestore = xiaoyuanMerged && xiaoyuanPlan.rollbackSource !== undefined
      && !extensionRecoveryNames.has(XIAOYUAN_PACKAGE)
      ? [{ plan: { packageName: XIAOYUAN_PACKAGE, recordFile: XIAOYUAN_INSTALL_RECORD }, path: xiaoyuanPlan.rollbackSource.path, record: xiaoyuanPlan.rollbackSource.record, fromBackup: true }]
      : [];
    const extraRestores = [...extensionRecovery, ...xiaoyuanExtraRestore];
    // 升级前若已有成员 link，回滚后要按原样恢复，否则选择快照永远对不上。
    const entryDependencies = JSON.parse(manifestAtEntry);
    const wantedLinks = ENGINEERING_MEMBERS.filter((member) => entryDependencies.dependencies?.[member] === SUITE_MEMBER_LINKS[member]
      || entryDependencies.optionalDependencies?.[member] === SUITE_MEMBER_LINKS[member]);
    try {
      // 先撤回本次写入的成员 link，再按包回滚；否则套件被移除后链接悬空。
      dropSuiteMemberLinks(profile);
      // Remove only newly added packages, then reinstall any previous members
      // as one native operation so neither generation has mismatched peers.
      const newlyAdded = [
        ...recovery.filter(({ path }) => path === null),
        ...extensionWrites
          .filter((ext) => !Object.hasOwn(before.dependencies ?? {}, ext.manifest.name))
          .map((ext) => ({ plan: { packageName: ext.manifest.name } })),
      ];
      const previous = [...recovery.filter(({ path }) => path !== null), ...extraRestores];
      const now = profileSelection(profile);
      const remove = [
        ...newlyAdded.map(({ plan }) => plan.packageName),
        ...(xiaoyuanMerged && xiaoyuanPlan.rollbackSource === undefined ? [XIAOYUAN_PACKAGE] : []),
      ].filter((name) => Object.hasOwn(now.dependencies, name));
      if (remove.length > 0) {
        const removed = await packageStep(['plugin', '--profile', profile.name, 'remove', ...remove], 'ROLLBACK_FAILED');
        if (removed.code !== 0) {
          restored = false;
          lines.push(formatPackageFailure('回滚移除新包失败', removed));
        }
      }
      for (const { plan, path, record } of previous) archiveManifest(path, plan.packageName, record.version, record.tarballSha256);
      if (previous.length > 0) {
        if (error instanceof InitError && error.code === 'PROFILE_OFFLINE_META_MISSING') {
          restored = false;
          skippedOfflineRollback = true;
          lines.push('恢复：离线元数据缺失（ERR_PNPM_NO_OFFLINE_META），跳过注定失败的离线回滚，保留现场供重建');
        } else {
          const readded = await packageStep([...add, ...previous.map(({ path }) => path), '--offline', '--ignore-scripts'], 'ROLLBACK_FAILED');
          if (readded.code !== 0) {
            restored = false;
            lines.push(formatPackageFailure('回滚恢复旧包失败', readded));
          }
        }
      }
      // 恢复先前一代的成员固定：只有旧套件已成功恢复后才重钉；旧恢复失败时
      // 不再触发第二次包操作，保留首个真实错误和现场（issue #1072）。
      if (restored && wantedLinks.length > 0 && Object.hasOwn(profileSelection(profile).dependencies, ENGINEERING_PACKAGE)) {
        await pinSuiteMembers({ packageStep, profile, lines: [] });
      }
      // Old disabled extensions were not in before.bundles; keep native add
      // from re-selecting them during rollback.
      const keepDeselected = extensionRecovery
        .filter(({ plan }) => !before.bundles.includes(plan.packageName))
        .map(({ plan }) => plan.packageName);
      if (keepDeselected.length > 0) deselectExtensionBundles(profile, new Set(keepDeselected));
      restoreDeselectedExtensionBundles(profile, deselectedDisabledBundles, before);
      for (const { plan, record } of previous) {
        if (installedVersionOf(profile, plan.packageName) !== record.version
          || (record.installedTreeSha256 !== '' && record.installedTreeSha256 !== undefined
            && installedTreeSha256(installedPackageDir(profile, plan.packageName)) !== record.installedTreeSha256)) restored = false;
      }
      if (newlyAdded.some(({ plan }) => !pathAbsent(installedPackageDir(profile, plan.packageName)))) restored = false;
      if (xiaoyuanMerged && xiaoyuanPlan.rollbackSource === undefined && !pathAbsent(installedPackageDir(profile, XIAOYUAN_PACKAGE))) restored = false;
    } catch (rollbackError) {
      restored = false;
      if (rollbackError?.message) lines.push(`回滚异常：${rollbackError.message}`);
    }
    for (const { plan, receiptBytes } of published) {
      try {
        restoreBytes(installRecordPath(profile, plan.recordFile), receiptBytes);
      } catch {
        restored = false;
      }
    }
    if (engineeringStateUpdated) {
      try {
        restoreBytes(join(profile.dir, ENGINEERING_STATE_FILE), engineeringStateAtEntry);
      } catch {
        restored = false;
      }
    }
    if (legacyConflictRollback?.cordisPath) {
      try {
        restoreLegacyMailConflicts(legacyConflictRollback);
      } catch {
        restored = false;
      }
    }
    try {
      if (pluginMarketBundleAdded) removePluginMarketBundle(profile);
      const current = profileSelection(profile);
      if (!restoredSelectionMatches(profile, before, current, recovery, extraRestores) || await readDump() !== oldDump
        || recovery.some(({ plan, receiptBytes }) => !isDeepStrictEqual(originalReceipt(profile, plan), receiptBytes))
        || !isDeepStrictEqual(originalEngineeringState(profile), engineeringStateAtEntry)) restored = false;
      for (const plan of activePlans) {
        if (plan.unverified === true) continue;
        if (!plan.needsWrite) verifyRetainedPackage(profile, plan, current, foundation, { requireArchive: true });
      }
    } catch {
      restored = false;
    }
    // 语义回到入口状态时按原字节回填：清单格式也是回滚结果的一部分。
    if (restored) {
      try {
        const currentBytes = readFileSync(profile.manifestPath);
        if (!currentBytes.equals(manifestAtEntry) && isDeepStrictEqual(JSON.parse(currentBytes), JSON.parse(manifestAtEntry))) {
          writeFileSync(profile.manifestPath, manifestAtEntry);
        }
      } catch {
        restored = false;
      }
    }
    const known = error instanceof InitError ? error : new InitError('INSTALL_EVIDENCE_FAILED', 'init: 无法留存本次安装验证证据');
    restored &&= !credentialStateUnknown;
    known.rollback = {
      status: restored ? 'restored' : 'unconfirmed',
      ...(credentialStateUnknown ? { credentials: 'unconfirmed' } : {}),
      ...(skippedOfflineRollback ? { reason: 'offline-meta-missing' } : {}),
    };
    known.next = restored
      ? `已核对原组合恢复，升级仍失败。${known.next}`
      : skippedOfflineRollback
        ? `本地缺少离线元数据，已跳过离线回滚并保留维护锁 ${basename(foundationLockPath(profile))}。请使用“重置并重试”备份旧配置并从干净模板重建 profile，用户自装插件将在启动后自动恢复。`
        : `无法确认原组合已恢复。请管理员停宿主并保留 profile、旧归档与证据；核对恢复结果前不要移除维护锁 ${basename(foundationLockPath(profile))} 或启动该 profile。`;
    lines.push(restored ? '恢复：已核验原安装、选择、有效配置和证据' : '恢复：未确认，保留现场供管理员处理');
    throw known;
  }
}

/** 只读 JSON；缺失或损坏一律当作没有记录（下一次安装会重写）。 */
function readJsonFileIfPresent(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/** @deprecated 研发 CLI 已迁移至 forgeEnterpriseBase.deps（<DSH_HOME>/runtime-deps/）统一托管，安装器不再向 profile 写入 @cli-tools/*。 */
export function cliToolchainCommand(profile, entries = CLI_TOOLCHAIN) {
  return [
    'plugin', '--profile', profile.name, 'add',
    ...entries.map(({ packageName }) => `--allow-build=${packageName}`),
    ...entries.map(({ packageName }) => packageName),
  ];
}

function retiredToolchainResult() {
  return { status: 'retired', reason: 'managed-by-runtime-deps', packages: [] };
}

/**
 * 历史桌面首启延后工具链对账入口（已退役，见 Issue #1073 / #1229）。
 *
 * 企业 CLI（@cli-tools/dop、@cli-tools/gh、@cli-tools/iam）现由 forgeEnterpriseBase.deps 在
 * <DSH_HOME>/runtime-deps/ 中统一托管，不再向 profile/node_modules 安装或修改全局 npm。
 * 保留零网络、零写入的空操作导出，以便旧版桌面壳或既有 first-run.json 待对账标记平滑收敛。
 */
export async function reconcileCliToolchain({ profile = DESKTOP_PROFILE, env = process.env, home = homedir(), signal } = {}) {
  if (signal?.aborted) throw Object.assign(new Error('toolchain reconcile aborted'), { code: 'ABORT_ERR' });
  const loaded = inspectProfile({ profile, env, home });
  const dependencies = loaded.manifest?.dependencies ?? {};
  if (!Object.hasOwn(dependencies, ENGINEERING_PACKAGE)) {
    return { code: 0, lines: [], warnings: [], result: { ok: true, profile: loaded.name, toolchain: { status: 'skipped' } } };
  }
  return { code: 0, lines: [], warnings: [], result: { ok: true, profile: loaded.name, toolchain: retiredToolchainResult() } };
}

function employeeCliRoot() {
  return dirname(dirname(fileURLToPath(import.meta.url)));
}

// 命令行登记只服务桌面会话：由桌面壳传入随包登记器的位置；没有传入就不登记。
function employeeCliSettings(cli) {
  if (cli !== undefined && cli.session === 'desktop') return cli;
  return undefined;
}

async function loadCliTools(assetsRoot) {
  const bundled = new URL('./cli-registration.mjs', import.meta.url);
  const source = new URL('./lib/cli-registration.mjs', import.meta.url);
  if (basename(dirname(fileURLToPath(import.meta.url))) === 'scripts' && existsSync(source)) return import(source.href);
  const root = resolve(assetsRoot ?? employeeCliRoot());
  if (realpathSync(join(root, 'installer')) !== realpathSync(dirname(fileURLToPath(import.meta.url)))) {
    throw Object.assign(new Error('employee installer mismatch'), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  }
  const sums = readFileSync(join(root, 'SHA256SUMS'), 'utf8').split(/\r?\n/u);
  const helper = fileURLToPath(bundled);
  if (!lstatSync(helper).isFile() || !sums.includes(`${sha256File(helper)}  installer/cli-registration.mjs`)) {
    throw Object.assign(new Error('employee installer helper mismatch'), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  }
  return import(bundled.href);
}

function hasManagedCliTarget(profileDir) {
  try {
    lstatSync(join(profileDir, CLI_TARGET_FILE));
    return true;
  } catch (error) {
    return error?.code !== 'ENOENT';
  }
}

function cliErrorCode(error) {
  return typeof error?.code === 'string' && error.code.startsWith('IAM_CLI_') ? error.code : 'IAM_CLI_TARGET_UNAVAILABLE';
}

/** What the registration helper says about the lock it could not take; '' when it gave only its code. */
function cliLockNote(error) {
  return typeof error?.details?.note === 'string' ? error.details.note : '';
}

function readVerifiedCliRelease(assetsRoot, profileDir, expectedTarballSha256 = null) {
  const trustExpectedDigest = typeof expectedTarballSha256 === 'string' && SHA256.test(expectedTarballSha256);
  const release = trustExpectedDigest
    ? readPrivateRelease(join(assetsRoot, 'enterprise-plugin'), { verifyTarball: false, readSecrets: false })
    : readPrivateRelease(join(assetsRoot, 'enterprise-plugin'));
  if ((trustExpectedDigest && release.sha256 !== expectedTarballSha256)
      || artifactIdentityOf({ dir: profileDir }, release).identity !== 'confirmed') {
    return null;
  }
  return release;
}

async function runCliTool(assetsRoot, profileDir, expectedTarballSha256, selectTool) {
  const release = readVerifiedCliRelease(assetsRoot, profileDir, expectedTarballSha256);
  if (release === null) {
    throw Object.assign(new Error('installed artifact does not match the employee package'), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  }
  const tools = await loadCliTools(assetsRoot);
  return { tool: selectTool(tools), expectedTarballSha256: release.sha256 };
}

/**
 * A matching registration needs no write before startup. The shell's own
 * verifier will read the whole installed tree regardless of this answer.
 * Any repair that publishes a target must still verify the tree first.
 */
export async function prepareStartupCli({ assetsRoot, node, session, profileDir, env = process.env, home = homedir(),
  loginPathVerified = true, loginPath = null, expectedTarballSha256 }) {
  const profile = { dir: profileDir, name: DESKTOP_PROFILE };
  const refuse = () => {
    throw Object.assign(new Error('desktop installation changed'), { code: 'IAM_CLI_TARGET_INCOMPATIBLE' });
  };
  if (!SHA256.test(expectedTarballSha256) || existsSync(foundationLockPath(profile))) refuse();
  const release = readPrivateRelease(join(assetsRoot, 'enterprise-plugin'), { verifyTarball: false, readSecrets: false });
  const receipt = readInstallRecord(profile);
  if (release.sha256 !== expectedTarballSha256 || receipt?.tarballSha256 !== release.sha256 || receipt.version !== release.version) refuse();
  const tools = await loadCliTools(assetsRoot);
  const input = { assetsRoot, node, session, profileDir, env, home, loginPathVerified, loginPath, expectedTarballSha256 };
  if (!tools.cliRegistrationCurrent(input)) {
    if (artifactIdentityOf(profile, release).identity !== 'confirmed' || existsSync(foundationLockPath(profile))) refuse();
    tools.prepareCliRegistration(input);
  }
  let consumed = false;
  return async (installation) => {
    if (consumed) refuse();
    consumed = true;
    if (existsSync(foundationLockPath(profile)) || !isDeepStrictEqual(readInstallRecord(profile), receipt)) refuse();
    // A seeded first-run verdict and legacy profiles carry no paired receipt.
    if (installation === undefined) {
      if (artifactIdentityOf(profile, release).identity !== 'confirmed') refuse();
    } else if (!isDeepStrictEqual(installation, receipt)) refuse();
    return tools.exposeStartupPath(input);
  };
}

/** Reconcile the launcher without installing packages, using the same artifact evidence as init. */
export async function repairCli({ assetsRoot, node, session, profileDir, env = process.env, home = homedir(), leaseHeld = false, loginPathVerified = true, loginPath = null, expectedTarballSha256 = null }) {
  const { tool: registerCli, expectedTarballSha256: sha256 } = await runCliTool(assetsRoot, profileDir, expectedTarballSha256, (tools) => tools.registerCli);
  return registerCli({ assetsRoot, node, session, profileDir, env, home, leaseHeld, loginPathVerified, loginPath, expectedTarballSha256: sha256 });
}

/** Expose PATH for an already published and current registration without rewriting registration copies or reverifying the launcher. */
export async function exposeCli({ assetsRoot, node, session, profileDir, env = process.env, home = homedir(), leaseHeld = false, loginPathVerified = true, loginPath = null, expectedTarballSha256 = null }) {
  const { tool, expectedTarballSha256: sha256 } = await runCliTool(assetsRoot, profileDir, expectedTarballSha256, (tools) => tools.exposeCliRegistration ?? tools.registerCli);
  return tool({ assetsRoot, node, session, profileDir, env, home, leaseHeld, loginPathVerified, loginPath, expectedTarballSha256: sha256 });
}

/** Read-only proof that the published registration already matches this installation. */
export async function cliRegistrationCurrent({ assetsRoot, node, session, profileDir, env = process.env, home = homedir(), expectedTarballSha256 = null }) {
  const release = readVerifiedCliRelease(assetsRoot, profileDir, expectedTarballSha256);
  if (release === null) return false;
  const { cliRegistrationCurrent: current } = await loadCliTools(assetsRoot);
  if (typeof current !== 'function') return false;
  return current({ assetsRoot, node, session, profileDir, env, home, expectedTarballSha256: release.sha256 }) === true;
}

// ── 网络区域（issue #776）──────────────────────────────────────────────────────
//
// 同一个员工包会装在办公网和开发测试网的机器上，两个网络的 DOP 入口不同。安装时判定一次
// 并写入 profile，企业底座读取这条记录，DOP 插件按区域取入口。规则随员工包交付并经
// SHA256SUMS 核对；运行时不按命名规则派生地址，也不竞速，IAM 凭据因此只会发往包里声明的
// 入口。机器装完后不更换网络，所以已有记录与当前规则一致时不重新探测。

/** profile 内的网络区域记录。企业底座读取同一个文件，文件名在两处各声明一份。 */
export const NETWORK_ZONE_RECORD_FILE = '.heluo-network-zone.json';
export const NETWORK_ZONE_RECORD_SCHEMA = 1;
/**
 * 员工包根目录的统一配置文件（CORP-DSH-ARCH-009 §7.1）：非密钥配置只有这一个载体。
 * 本脚本随包单独交付、只依赖 Node 内置模块，所以文件名与结构在这里另声明一份；
 * 构建脚本、桌面壳与企业底座各有一份，由仓库的契约用例核对一致。
 */
export const ENTERPRISE_CONFIG_FILE = 'enterprise-config.json';
/** 复制到 profile 根目录后的文件名；运行期读 profile 里的这一份。 */
export const PROFILE_ENTERPRISE_CONFIG_FILE = '.heluo-enterprise-config.json';
const ENTERPRISE_CONFIG_SCHEMA = 'heluo-enterprise-config/1';
const ENTERPRISE_CONFIG_MAX_BYTES = 256 * 1024;
const NAMESPACE_NAME = /^[a-z][A-Za-z0-9]*$/u;
/** 企业底座对象自己的字段：命名空间不得占用这些名字。 */
const RESERVED_NAMESPACES = ['contractVersion', 'packageName', 'version', 'profile', 'network', 'deps'];
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const NETWORK_ZONE_IDS = Object.freeze(['dev', 'office']);
export const NETWORK_PROBE_TIMEOUT_MS = 4000;
export const NETWORK_PROBE_AMBIGUITY_GRACE_MS = 400;
/** 员工包清单文件名；适用区域声明写在清单的扩展条目上（issue #776）。 */
const EMPLOYEE_MANIFEST_FILE = 'employee-manifest.json';

/** 入口只接受 origin：绝对的 http(s) 地址，不带账号、路径、查询串与片段。 */
function networkOrigin(value) {
  if (typeof value !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '' || parsed.pathname !== '/'
    || parsed.search !== '' || parsed.hash !== '') return null;
  return parsed.origin;
}

/**
 * 统一配置文件的结构：`config` 下每个命名空间是一个对象，`install` 是一个对象。
 * 各段取值的校验由各自的读取方负责；结构不成形时返回 null，不猜测、不补默认值。
 */
function parseEnterpriseConfigText(text) {
  if (typeof text !== 'string' || text.length === 0 || Buffer.byteLength(text, 'utf8') > ENTERPRISE_CONFIG_MAX_BYTES) return null;
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(raw) || raw.schema !== ENTERPRISE_CONFIG_SCHEMA) return null;
  for (const section of [raw.config, raw.install]) {
    if (section !== undefined && !isPlainObject(section)) return null;
  }
  for (const [name, value] of Object.entries(raw.config ?? {})) {
    if (!NAMESPACE_NAME.test(name) || RESERVED_NAMESPACES.includes(name) || !isPlainObject(value)) return null;
  }
  return { config: raw.config ?? {}, install: raw.install ?? {} };
}

/**
 * 员工包里的统一配置文件：先按包内 `SHA256SUMS` 核对，再解析。
 * 包里没有该文件时返回 null（旧版交付）；文件在但不可信或不成形时返回 `{ reason }`；
 * 可信时返回 `{ bytes, value }`，`bytes` 是原样复制到 profile 的内容。
 */
export function readEnterpriseConfigFile(packageRoot) {
  if (typeof packageRoot !== 'string' || packageRoot === '') return null;
  const root = resolve(packageRoot);
  const path = join(root, ENTERPRISE_CONFIG_FILE);
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    return error?.code === 'ENOENT' ? null : { reason: 'unreadable' };
  }
  if (!stat.isFile()) return { reason: 'not-regular-file' };
  if (stat.size > ENTERPRISE_CONFIG_MAX_BYTES) return { reason: 'too-large' };
  const sumsPath = join(root, 'SHA256SUMS');
  let bytes;
  try {
    bytes = readFileSync(path);
    if (stat.size !== bytes.length) return { reason: 'unreadable' };
  } catch {
    return { reason: 'unreadable' };
  }
  let sums;
  try {
    sums = readFileSync(sumsPath, 'utf8').split(/\r?\n/u);
  } catch {
    return { reason: existsSync(sumsPath) ? 'unreadable' : 'sums-missing' };
  }
  if (!sums.includes(`${createHash('sha256').update(bytes).digest('hex')}  ${ENTERPRISE_CONFIG_FILE}`)) return { reason: 'digest-mismatch' };
  const value = parseEnterpriseConfigText(bytes.toString('utf8'));
  return value === null ? { reason: 'invalid' } : Object.freeze({ bytes, value });
}

/**
 * 员工包里的网络区域规则：统一配置文件 `install` 段的每个区域一个 DOP 入口。
 * 包里没有该文件或没有条目时返回 null；文件不可信或条目无效时返回 `{ reason }`，
 * 调用方按无法判定处理。
 */
export function readNetworkZoneRules(packageRoot, preloadedEnterpriseConfig = undefined) {
  const read = preloadedEnterpriseConfig === undefined ? readEnterpriseConfigFile(packageRoot) : preloadedEnterpriseConfig;
  if (read === null) return null;
  if (read.value === undefined) return { reason: read.reason };
  const zones = read.value.install.networkZones;
  if (zones === undefined) return null;
  if (!isPlainObject(zones) || Object.keys(zones).length !== NETWORK_ZONE_IDS.length) return { reason: 'invalid' };
  const entries = {};
  for (const id of NETWORK_ZONE_IDS) {
    const origin = networkOrigin(zones[id]);
    // 两个区域指向同一个入口时无法区分，按无效规则处理。
    if (origin === null || Object.values(entries).includes(origin)) return { reason: 'invalid' };
    entries[id] = origin;
  }
  return Object.freeze({ entries: Object.freeze(entries) });
}

/**
 * 把核对过的统一配置文件原样复制到 profile 根目录，权限 0600。只在安装成功的路径上调用。
 * 包里没有该文件时，清掉 profile 里旧的那一份：profile 的配置只来自本次安装的包。
 */
export function settleEnterpriseConfig({ profileDir, enterpriseConfig, lines = [] }) {
  const target = join(resolve(profileDir), PROFILE_ENTERPRISE_CONFIG_FILE);
  if (enterpriseConfig === null) {
    if (lstatSync(target, { throwIfNoEntry: false }) !== undefined) rmSync(target, { force: true });
    return 'absent';
  }
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, enterpriseConfig.bytes, { mode: 0o600, flag: 'wx' });
  try {
    renameSync(temporary, target);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  lines.push(`企业配置：已把统一配置文件复制到 profile 根目录（${PROFILE_ENTERPRISE_CONFIG_FILE}，0600）`);
  return 'installed';
}

/** 读取 profile 内的网络区域记录；缺失或内容不可信一律当作没有记录（返回 null）。 */
export function readNetworkZoneRecord(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return null;
  const path = join(resolve(profileDir), NETWORK_ZONE_RECORD_FILE);
  try {
    if (!lstatSync(path).isFile()) return null;
    const raw = JSON.parse(readFileSync(path, 'utf8'));
    if (raw?.schema !== NETWORK_ZONE_RECORD_SCHEMA || !NETWORK_ZONE_IDS.includes(raw.zone)
      || typeof raw.detectedAt !== 'string' || raw.entries === null || typeof raw.entries !== 'object') return null;
    const entries = {};
    for (const id of NETWORK_ZONE_IDS) {
      const origin = networkOrigin(raw.entries[id]);
      if (origin === null) return null;
      entries[id] = origin;
    }
    return Object.freeze({ schema: NETWORK_ZONE_RECORD_SCHEMA, zone: raw.zone, entries: Object.freeze(entries), detectedAt: raw.detectedAt });
  } catch {
    return null;
  }
}

/** 探测失败的类别：解析、连接、超时或其他。只保留类别，不带地址与原始报文。 */
function probeFailure(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  const code = error?.cause?.code ?? error?.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME' || code === 'EAI_FAIL') return 'dns';
  return typeof code === 'string' ? 'tcp' : 'error';
}

/** 收到任意合法 HTTP 响应即说明入口所在网络可达；重定向与错误状态码同样保留诊断值。 */
function answeredVerdict(verdict) {
  return /^http-[1-5]\d\d$/u.test(verdict);
}

/**
 * 对每个区域的 DOP 入口发一次无认证 `GET /`，收到任意合法 HTTP 响应（含重定向及 4xx/5xx）即为可达。
 * 恰好一个区域可达时取该区域；两个都可达或都不可达时 `zone` 为 `null`，不猜。
 * 探测并行进行，总时长不超过 `timeoutMs`；任一侧先收到 HTTP 响应时，另一侧仅再保留
 * `ambiguityGraceMs` 确认是否双通，避免隔离网段白等满超时。任何一处出错都只记入诊断，不抛出。
 */
export async function probeNetworkZones(entries, {
  fetchImpl = fetch,
  timeoutMs = NETWORK_PROBE_TIMEOUT_MS,
  ambiguityGraceMs = NETWORK_PROBE_AMBIGUITY_GRACE_MS,
} = {}) {
  const controllers = new Map(NETWORK_ZONE_IDS.map((id) => [id, new AbortController()]));
  const totalTimers = [];
  const settled = new Set();
  const startedAt = performance.now();
  let graceTimer = null;
  const abortAsTimeout = (controller) => {
    if (!controller.signal.aborted) {
      controller.abort(Object.assign(new Error('network probe timed out'), { name: 'TimeoutError' }));
    }
  };
  const probe = async (id) => {
    const controller = controllers.get(id);
    const totalTimer = setTimeout(() => abortAsTimeout(controller), timeoutMs);
    totalTimers.push(totalTimer);
    try {
      const response = await fetchImpl(`${entries[id]}/`, { method: 'GET', redirect: 'manual', credentials: 'omit', signal: controller.signal });
      const status = Number(response?.status);
      await response?.body?.cancel?.().catch?.(() => {});
      return Number.isInteger(status) && status >= 100 && status <= 599 ? `http-${status}` : 'http-invalid';
    } catch (error) {
      return probeFailure(error);
    } finally {
      settled.add(id);
    }
  };
  try {
    const results = await Promise.all(NETWORK_ZONE_IDS.map(async (id) => {
      const verdict = await probe(id);
      if (answeredVerdict(verdict) && graceTimer === null && settled.size < NETWORK_ZONE_IDS.length) {
        const remaining = Math.max(0, timeoutMs - (performance.now() - startedAt));
        const grace = Math.min(ambiguityGraceMs, remaining);
        graceTimer = setTimeout(() => {
          for (const other of NETWORK_ZONE_IDS) {
            if (!settled.has(other)) abortAsTimeout(controllers.get(other));
          }
        }, grace);
      }
      return [id, verdict];
    }));
    const probes = Object.freeze(Object.fromEntries(results));
    const alive = NETWORK_ZONE_IDS.filter((id) => answeredVerdict(probes[id]));
    return Object.freeze({ zone: alive.length === 1 ? alive[0] : null, probes });
  } finally {
    clearTimeout(graceTimer);
    for (const timer of totalTimers) clearTimeout(timer);
  }
}

function writeNetworkZoneRecord(profileDir, { zone, entries }) {
  const directory = resolve(profileDir);
  const record = { schema: NETWORK_ZONE_RECORD_SCHEMA, zone, entries: { ...entries }, detectedAt: new Date().toISOString() };
  const temporary = join(directory, `${NETWORK_ZONE_RECORD_FILE}.${process.pid}.tmp`);
  writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  try {
    renameSync(temporary, join(directory, NETWORK_ZONE_RECORD_FILE));
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/**
 * 读取员工包清单里为各扩展声明的适用区域（`networkZones`，缺省视为双网通用）与禁用标记
 * （`disabled: true`，缺省视为启用）。清单缺失或不可读时返回空映射：声明由构建校验并写入，
 * 安装器只做防御性裁剪。
 */
function readEmployeeManifestExtensionState(packageRoot) {
  const state = { networkZones: new Map(), disabled: new Set() };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(join(resolve(packageRoot), EMPLOYEE_MANIFEST_FILE), 'utf8'));
  } catch {
    return state;
  }
  const packages = Array.isArray(parsed?.packages) ? parsed.packages : [];
  for (const entry of packages) {
    if (entry === null || typeof entry !== 'object' || typeof entry.name !== 'string') continue;
    if (entry.networkZones !== undefined) state.networkZones.set(entry.name, entry.networkZones);
    if (entry.disabled === true) state.disabled.add(entry.name);
  }
  return state;
}

function readEmployeeManifestExtensionZones(packageRoot) {
  return readEmployeeManifestExtensionState(packageRoot).networkZones;
}

function readEmployeeManifestDisabledExtensions(packageRoot) {
  return readEmployeeManifestExtensionState(packageRoot).disabled;
}

/**
 * 一个随包扩展在这次安装里适不适用：清单没有为它声明区域，或者声明的区域包含当前判定的网络。
 * 区域未判定时，声明了区域的扩展一律不适用。
 */
function extensionAppliesToZone(name, plan, packageRoot, declared = readEmployeeManifestExtensionZones(packageRoot)) {
  const zones = declared.get(name);
  return zones === undefined || zones === null || (typeof plan?.zone === 'string' && Array.isArray(zones) && zones.includes(plan.zone));
}

/**
 * 区域确定后、扩展写入前按声明裁剪（issue #776）：未声明的扩展双网通用；声明了区域
 * 而当前区域未判定或不在声明内时不装入。员工包本就同时分发两网的扩展，不适用直接
 * 不装入，不额外提示；终端装完不换网络，适用性在安装期一次裁定。
 */
function cutExtensionsByNetworkZone(extensions, plan, packageRoot) {
  if (extensions.length === 0) return extensions;
  const declared = readEmployeeManifestExtensionZones(packageRoot);
  if (declared.size === 0) return extensions;
  return extensions.filter((ext) => extensionAppliesToZone(ext.manifest.name, plan, packageRoot, declared));
}

/**
 * 读取小原邮件在统一配置文件里的 webmailUrl Origin（来自公共 GitHub Actions Secret HELUO_RELEASE_CONFIG）。
 * 架构特例：邮件插件不沿用 dev/office 区域判定，而是直接按该地址是否可达决定整个用户旅程是否可见（便于公网测试）。
 */
export function readMailWebmailOrigin(packageRoot, preloadedEnterpriseConfig = undefined) {
  const read = preloadedEnterpriseConfig === undefined ? readEnterpriseConfigFile(packageRoot) : preloadedEnterpriseConfig;
  if (read === null || read.value === undefined) return null;
  const raw = read.value.config?.mail?.webmailUrl;
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return null;
  return parsed.origin;
}

/**
 * 探测邮件 webmailUrl 是否可达：发一次无认证 `GET <origin>/`，收到任意合法 HTTP 1xx-5xx 响应即视为可达。
 * 任何网络/解析/超时异常均 fail-closed 返回 `reachable: false`，不抛出，不打印地址。
 */
export async function probeMailReachability(origin, {
  fetchImpl = fetch,
  timeoutMs = NETWORK_PROBE_TIMEOUT_MS,
} = {}) {
  if (typeof origin !== 'string' || !origin.startsWith('https://')) {
    return { reachable: false, verdict: 'config-missing' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    if (!controller.signal.aborted) {
      controller.abort(Object.assign(new Error('mail reachability probe timed out'), { name: 'TimeoutError' }));
    }
  }, timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchImpl(`${origin}/`, {
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      signal: controller.signal,
    });
    void response?.body?.cancel?.().catch(() => {});
    const verdict = `http-${response.status}`;
    return { reachable: answeredVerdict(verdict), verdict };
  } catch (error) {
    return { reachable: false, verdict: probeFailure(error) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 读取规则与已有记录，必要时探测一次。只读：安装流程在成功路径上才调用 `settleNetworkZone`
 * 落盘，失败的安装因此不会留下记录。包里没有规则时返回 null。
 */
export async function planNetworkZone({ profileDir, packageRoot, fetchImpl = fetch, timeoutMs = NETWORK_PROBE_TIMEOUT_MS, networkZone, enterpriseConfig } = {}) {
  const rules = readNetworkZoneRules(packageRoot, enterpriseConfig);
  if (rules === null) return networkZone === undefined ? null : { reason: 'rules-missing' };
  if (!('entries' in rules)) return { reason: rules.reason };
  const record = readNetworkZoneRecord(profileDir);
  if (networkZone !== undefined) {
    if (record !== null && isDeepStrictEqual(record.entries, rules.entries) && record.zone === networkZone) {
      return { zone: record.zone, entries: record.entries, kept: true };
    }
    return { zone: networkZone, entries: rules.entries, userSelected: true };
  }
  if (record !== null && isDeepStrictEqual(record.entries, rules.entries)) return { zone: record.zone, entries: record.entries, kept: true };
  const { zone, probes } = await probeNetworkZones(rules.entries, { fetchImpl, timeoutMs });
  return { zone, probes, entries: rules.entries };
}

/**
 * 在任何插件安装动作开始之前确定网络区域（issue #776）。
 * 规则损坏直接 fail-closed；自动探测无法唯一判定时，交互模式下由用户选择兜底，
 * 非交互或取消时直接阻断，不触碰 profile。
 */
export async function resolveNetworkZone({
  profileDir,
  packageRoot,
  fetchImpl = fetch,
  timeoutMs = NETWORK_PROBE_TIMEOUT_MS,
  networkZone,
  dryRun = false,
  promptNetworkZone,
  enterpriseConfig,
  prefetchedPlan = null,
} = {}) {
  const plan = prefetchedPlan !== null
    ? await prefetchedPlan
    : await planNetworkZone({ profileDir, packageRoot, fetchImpl, timeoutMs, networkZone, enterpriseConfig });
  if (plan === null || dryRun) return plan;
  if (plan.reason !== undefined) {
    const message = plan.reason === 'rules-missing'
      ? `init: 员工包的 ${ENTERPRISE_CONFIG_FILE} 未带网络区域条目，不能指定 --network-zone`
      : `init: 员工包的 ${ENTERPRISE_CONFIG_FILE} 不可用（${plan.reason}），无法判定网络区域`;
    const next = plan.reason === 'rules-missing'
      ? '去掉 --network-zone 后重跑，或使用带网络区域条目的员工包。'
      : '重新取得完整未损坏的交付包后重跑。';
    throw new InitError('NETWORK_ZONE_RULES_INVALID', message, next, { reason: plan.reason });
  }
  if (plan.zone !== null) return plan;
  if (typeof promptNetworkZone === 'function') {
    const selected = await promptNetworkZone({ probes: plan.probes, entries: plan.entries });
    if (NETWORK_ZONE_IDS.includes(selected)) {
      return { zone: selected, probes: plan.probes, entries: plan.entries, userSelected: true };
    }
  }
  const detail = plan.probes === undefined ? '' : NETWORK_ZONE_IDS.map((id) => `${id}=${plan.probes[id]}`).join('，');
  throw new InitError(
    'NETWORK_ZONE_UNDETERMINED',
    `init: 无法自动判定网络区域（${detail}）`,
    '请确认所在网络环境后使用 --network-zone office 或 --network-zone dev 重跑，或联网后重试。',
    { reason: detail, networkZone: { zone: null, probes: plan.probes } },
  );
}

/**
 * 在安装的成功路径上收尾网络区域判定：写出记录、回显结论，并给出 `--json` 的 `networkZone` 字段。
 * `plan` 为 null（包里没有规则）时不回显、不返回字段，一切与从前一致。
 * 写不出记录时结论按未判定（`zone: null`）回报：底座只认 profile 里的记录。
 */
async function settleNetworkZone(plan, { profileDir, dryRun, lines, warnings }) {
  if (plan === null) return null;
  if (plan.reason !== undefined) {
    warnings.push(`warn: ${ENTERPRISE_CONFIG_FILE} 不可用（${plan.reason}），已忽略网络区域判定。`);
    return { zone: null, recorded: false, reason: plan.reason };
  }
  if (plan.kept) {
    lines.push(`网络区域：${plan.zone}（沿用已有记录）`);
    return { zone: plan.zone, recorded: true };
  }
  const detail = plan.probes === undefined ? '' : NETWORK_ZONE_IDS.map((id) => `${id}=${plan.probes[id]}`).join('，');
  if (plan.zone === null) {
    lines.push(dryRun
      ? `dry-run：无法判定网络区域（${detail}）`
      : `网络区域：无法判定（${detail}）；未写入记录，联网后重跑本安装器补判`);
    return { zone: null, recorded: false, probes: plan.probes };
  }
  if (dryRun) {
    lines.push(plan.userSelected
      ? `dry-run：网络区域指定为 ${plan.zone}，未写入记录`
      : `dry-run：网络区域判定为 ${plan.zone}（${detail}），未写入记录`);
    return { zone: plan.zone, recorded: false, ...(plan.probes === undefined ? {} : { probes: plan.probes }) };
  }
  try {
    writeNetworkZoneRecord(profileDir, plan);
  } catch {
    warnings.push('warn: 网络区域记录写入失败，DOP 将沿用原有配置；请检查 profile 目录是否可写后重跑本安装器。');
    return { zone: null, recorded: false, ...(plan.probes === undefined ? {} : { probes: plan.probes }) };
  }
  lines.push(plan.userSelected
    ? `网络区域：${plan.zone}（用户指定${detail === '' ? '' : `；探测：${detail}`}）`
    : `网络区域：${plan.zone}（${detail}）`);
  return {
    zone: plan.zone,
    recorded: true,
    ...(plan.userSelected ? { selectedBy: 'user' } : {}),
    ...(plan.probes === undefined ? {} : { probes: plan.probes }),
  };
}

// ── 包源（issue #1202）────────────────────────────────────────────────────────
//
// 终端取包的企业源随员工包交付，开发测试网与办公网各一组：一个 npm 源、一个 Python 包索引。
// 安装器判定网络区域后取当前网络的那一组，写进包管理器各自读取的文件：
//
//   <profile>/.npmrc  安装器自己的文件，默认的 registry 就是它。在离线插件操作（卸载、离线安装、
//                     小原离线装配）全部完成之后、首次联网取包（工具链）或成功落盘区域之前写入：
//                     避免旧 profile 在 --offline 下因源切换缺少本地离线元数据，同时确保工具链
//                     与后续伴随包联网取包读到企业源。
//   ~/.npmrc          用户级，只在安装的成功路径上写。
//   pip 的用户配置    macOS、Linux 为 ~/.config/pip/pip.conf，Windows 为 %APPDATA%\pip\pip.ini；
//                     写 [global] 小节的 index-url，地址是 http 时同时写 trusted-host。
//
// 用户级的两处以用户为先：文件里已有用户自己的 registry、index-url 行时一个字节都不动，只在
// 安装日志里记一笔；没有才写，并在行旁留安装器标记。换网重跑只改带标记的行。文件里只有
// 地址，没有令牌：私源匿名只读。写入只是本地文件操作，不发网络请求；重置桌面配置与卸载都
// 不撤除这三处。

/** 包源地址：绝对的 http(s) 地址，可带路径（聚合入口），不带账号、查询串与片段。 */
function packageSourceUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '' || parsed.search !== '' || parsed.hash !== '') return null;
  return parsed.href;
}

/**
 * 员工包里的包源规则：统一配置文件 `install` 段的 `packageSources`，每个网络一组。
 * 包里没有该文件或没有该段时返回 null；文件不可信或条目无效时返回 `{ reason }`。
 */
export function readPackageSourceRules(packageRoot, preloadedEnterpriseConfig = undefined) {
  const read = preloadedEnterpriseConfig === undefined ? readEnterpriseConfigFile(packageRoot) : preloadedEnterpriseConfig;
  if (read === null) return null;
  if (read.value === undefined) return { reason: read.reason };
  const sources = read.value.install.packageSources;
  if (sources === undefined) return null;
  if (!isPlainObject(sources) || Object.keys(sources).length !== NETWORK_ZONE_IDS.length) return { reason: 'invalid' };
  const entries = {};
  for (const id of NETWORK_ZONE_IDS) {
    const group = sources[id];
    const npmRegistry = isPlainObject(group) ? packageSourceUrl(group.npmRegistry) : null;
    const pythonIndex = isPlainObject(group) ? packageSourceUrl(group.pythonIndex) : null;
    // 一个网络缺了任何一个地址，装在那个网络里的终端都有一半的包取不到。
    if (npmRegistry === null || pythonIndex === null) return { reason: 'invalid' };
    entries[id] = Object.freeze({ npmRegistry, pythonIndex });
  }
  return Object.freeze({ entries: Object.freeze(entries) });
}

/** 安装器留在配置文件里的起止标记；两行之间的包源行归安装器所有。 */
const PACKAGE_SOURCE_MARKER = 'heluo-forge installer: package source of the active network; re-run the installer after a network change';
const PACKAGE_SOURCE_END_MARKER = 'heluo-forge installer: end package source';
/** 归安装器所有的键：兼容旧版无结束标记的单行标记时，只替换属于当前工具的这几行。 */
const MANAGED_SOURCE_KEYS = new Set(['registry', 'index-url', 'trusted-host']);
const CONFIG_COMMENT_LINE = /^[ \t]*[#;]/u;
const CONFIG_KEY_LINE = /^[ \t]*([^\s=]+)[ \t]*=/u;
/** INI（pip）同时接受 `=` 与 `:` 分隔符（Python configparser 默认口径）。 */
const INI_KEY_LINE = /^[ \t]*([^\s=:]+)[ \t]*[=:]/u;
/** INI 小节头允许行尾跟注释（如 `[global] # settings`，与 Python configparser 一致）。 */
const CONFIG_SECTION_LINE = /^[ \t]*\[([^\]]+)\](?:[ \t]*(?:[#;].*)?)?$/u;

/** 配置文件的一行：`content` 不带换行符，`eol` 是它自己的换行符，文件末行可以没有。 */
function configLines(text) {
  return [...text.matchAll(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/gu)].map(([token]) => {
    const content = token.replace(/(?:\r\n|\r|\n)$/u, '');
    return { content, eol: token.slice(content.length) };
  });
}
const configText = (lines) => lines.map(({ content, eol }) => `${content}${eol}`).join('');
const configKeyOf = (line, ini = false) => {
  if (CONFIG_COMMENT_LINE.test(line.content)) return null;
  return (ini ? INI_KEY_LINE : CONFIG_KEY_LINE).exec(line.content)?.[1]?.toLowerCase() ?? null;
};
const sectionHeaderOf = (line) => {
  const match = CONFIG_SECTION_LINE.exec(line.content);
  return match === null ? null : match[1].trim().toLowerCase();
};
const isPackageSourceMarker = ({ content }) => {
  const trimmed = content.trim();
  return trimmed === `; ${PACKAGE_SOURCE_MARKER}` || trimmed === `# ${PACKAGE_SOURCE_MARKER}`;
};
const isPackageSourceEndMarker = ({ content }) => {
  const trimmed = content.trim();
  return trimmed === `; ${PACKAGE_SOURCE_END_MARKER}` || trimmed === `# ${PACKAGE_SOURCE_END_MARKER}`;
};

/** 某一行所属的 INI 小节名（小写）；位于任何小节标题之前时为 null。 */
function sectionOfLine(lines, index) {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const header = sectionHeaderOf(lines[cursor]);
    if (header !== null) return header;
  }
  return null;
}

/**
 * 目标 INI 小节内、受管块之外是否已存在与 `bodyKeys` 重名的键。
 * Python configparser（pip）严格模式拒绝同一小节重复键，遇到冲突时不能静默追加。
 */
function findUnmanagedSectionConflict(lines, targetSection, bodyKeys, owned) {
  if (targetSection === null || bodyKeys.size === 0) return null;
  for (let index = 0; index < lines.length; index += 1) {
    if (owned !== null && index >= owned.marker && index < owned.end) continue;
    if (sectionOfLine(lines, index) !== targetSection) continue;
    const existingKey = configKeyOf(lines[index], true);
    if (existingKey !== null && bodyKeys.has(existingKey)) return existingKey;
  }
  return null;
}

/**
 * 带标记的包源行的位置：`marker` 是起始标记行，`[marker + 1, end)` 是归安装器所有的范围
 * （含结束标记行；兼容旧版只有起始标记时，只向后扫描 `managedKeys` 中的键）。
 * 指定 `section` 时只在目标小节内匹配标记。
 */
function managedSourceRange(lines, managedKeys = MANAGED_SOURCE_KEYS, section = null) {
  const ini = section !== null;
  const targetSection = section === null ? null : section.toLowerCase();
  const marker = lines.findIndex((line, index) => (
    isPackageSourceMarker(line) && (targetSection === null || sectionOfLine(lines, index) === targetSection)
  ));
  if (marker === -1) return null;
  let cursor = marker + 1;
  while (cursor < lines.length && sectionHeaderOf(lines[cursor]) === null) {
    if (isPackageSourceEndMarker(lines[cursor])) return { marker, end: cursor + 1 };
    cursor += 1;
  }
  let end = marker + 1;
  while (end < lines.length && managedKeys.has(configKeyOf(lines[end], ini))) end += 1;
  return { marker, end };
}

/**
 * 把当前网络的包源行写进一个配置文件的全文。
 *
 * 带标记的块已在文件里时整段换成 `body` 与结束标记，其余的行逐字节不变（换网重跑；旧版单行标记
 * 会顺带补齐结束标记）。还没有时：`own` 的文件（profile 的 .npmrc）由安装器说了算，已有的同类行
 * 都让位；其余文件以用户为先，文件里已有用户自己的 `key` 行就返回 `{ kept: true }`，什么都不写。
 * INI 模式下若目标小节的受管块之外已有与 `body` 冲突的同名键（如用户自定义 `trusted-host`），
 * 返回 `{ conflict }` 保留原文件，避免写出重复键破坏 pip 解析。
 * 没有冲突时在文件末尾追加起止标记与 `body`，`section` 不为空时写在该小节内。无需改动时 `text` 为 null。
 *
 * @param {{text: string|null, body: string[], comment: string, key: string, section?: string|null, own?: boolean, managedKeys?: string[]}} input
 * @returns {{text: string|null}|{kept: true}|{conflict: string}}
 */
export function packageSourceConfigText({ text, body, comment, key, section = null, own = false, managedKeys = undefined }) {
  const ini = section !== null;
  const targetSection = section === null ? null : section.toLowerCase();
  const eol = text !== null && /\r\n/u.test(text) ? '\r\n' : '\n';
  const lines = configLines(text ?? '');
  const render = () => configText(lines);
  /** 末行可以没有换行符；它后面要接内容时补上这一份文件自己的。 */
  const close = (index) => {
    if (lines[index].eol === '') lines[index].eol = eol;
  };
  const allowedKeys = managedKeys === undefined
    ? MANAGED_SOURCE_KEYS
    : new Set(managedKeys.map((name) => name.toLowerCase()));
  const bodyKeys = new Set(body.map((content) => configKeyOf({ content }, ini)).filter((name) => name !== null));
  const blockBody = [...body.map((content) => ({ content, eol })), { content: `${comment} ${PACKAGE_SOURCE_END_MARKER}`, eol }];
  const owned = own ? null : managedSourceRange(lines, allowedKeys, section);
  if (own) {
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      if (configKeyOf(lines[index], ini) === key || isPackageSourceMarker(lines[index]) || isPackageSourceEndMarker(lines[index])) {
        lines.splice(index, 1);
      }
    }
  } else if (owned !== null) {
    if (ini) {
      const conflict = findUnmanagedSectionConflict(lines, targetSection, bodyKeys, owned);
      if (conflict !== null) return { conflict };
    }
    close(owned.marker);
    lines.splice(owned.marker + 1, owned.end - owned.marker - 1, ...blockBody);
    return { text: render() === text ? null : render() };
  } else if (lines.some((line) => configKeyOf(line, ini) === key)) {
    return { kept: true };
  } else if (ini) {
    const conflict = findUnmanagedSectionConflict(lines, targetSection, bodyKeys, null);
    if (conflict !== null) return { conflict };
  }
  const block = [{ content: `${comment} ${PACKAGE_SOURCE_MARKER}`, eol }, ...blockBody];
  const header = targetSection === null ? -1 : lines.findIndex((line) => sectionHeaderOf(line) === targetSection);
  if (header === -1) {
    if (lines.length > 0) close(lines.length - 1);
    lines.push(...(section === null ? [] : [{ content: `[${section}]`, eol }]), ...block);
  } else {
    // 小节以内、下一个小节标题之前。
    let end = header + 1;
    while (end < lines.length && sectionHeaderOf(lines[end]) === null) end += 1;
    close(end - 1);
    lines.splice(end, 0, ...block);
  }
  return { text: render() === text ? null : render() };
}

/**
 * 把配置全文写到 `path`：新文件 0600；已有文件保留原权限，经符号链接写到它指向的文件，
 * 同目录临时文件原子替换。
 */
function writeConfigFile(path, text) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (stat === undefined) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode: 0o600, flag: 'wx' });
    return 'written';
  }
  const target = stat.isSymbolicLink() ? realpathSync(path) : path;
  const mode = statSync(target).mode & 0o777;
  if (!statSync(target).isFile()) throw Object.assign(new Error('not a regular file'), { code: 'EISDIR' });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
    chmodSync(temporary, mode);
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
  return 'written';
}

/**
 * 环境变量给出的文件位置，只在它是绝对路径时才算数：相对路径取决于各进程的工作目录，安装器
 * 写下的文件未必是包管理器运行时读的那一个。指到空设备上的例外，见 `isDevNull`。
 */
function locatedByEnv(env, name, platform = process.platform) {
  const value = envValueOf(env, name);
  return value !== null && (isAbsolute(value) || isDevNull(value, platform)) ? value : null;
}

/** 用户级 npm 配置：npm 与 pnpm 各自读取的文件（去重后返回；两个环境变量指向不同文件时都要写）。 */
function userNpmrcPaths(env, home, platform = process.platform) {
  const npm = locatedByEnv(env, 'npm_config_userconfig', platform);
  const pnpm = locatedByEnv(env, 'pnpm_config_userconfig', platform);
  if (npm === null && pnpm === null) return [join(home, '.npmrc')];
  const unique = [];
  for (const candidate of [npm, pnpm]) {
    if (candidate === null) continue;
    const normalized = resolve(candidate);
    if (!unique.some((existing) => resolve(existing) === normalized)) unique.push(candidate);
  }
  return unique;
}

/** pip 的用户配置文件：`PIP_CONFIG_FILE` 指明的文件，否则是 pip 在本平台使用的用户配置目录。 */
function pipConfigPath(env, home, platform = process.platform) {
  const configured = locatedByEnv(env, 'PIP_CONFIG_FILE', platform);
  if (configured !== null) return resolve(configured);
  if (platform === 'win32') return join(locatedByEnv(env, 'APPDATA', platform) ?? join(home, 'AppData', 'Roaming'), 'pip', 'pip.ini');
  return join(locatedByEnv(env, 'XDG_CONFIG_HOME', platform) ?? join(home, '.config'), 'pip', 'pip.conf');
}

/** 环境变量把配置文件指到空设备上（隔离配置的常见写法）：明确不要配置，安装器不另写一份。 */
const isDevNull = (path, platform = process.platform) => (platform === 'win32' ? /^nul$/iu.test(basename(path)) : resolve(path) === '/dev/null');

/** 回显里的文件名：home 之下写成 `~/…`，其余原样。 */
function homeRelativePath(path, home) {
  const base = resolve(home);
  return path.startsWith(`${base}${sep}`) ? `~/${relative(base, path)}` : path;
}

/**
 * 一个配置文件里包源行的写入结论：`written`、`unchanged`（已是这一网络的源）、`kept`（用户
 * 自己已配过源，文件不动）、`skipped`（环境把配置指到空设备上）或 `failed`（读不出、写不进）。
 * `dryRun` 把要写的报成 `pending`。
 */
function settlePackageSourceFile({ path, body, comment, key, section = null, own = false, managedKeys = undefined, protectedPaths = [], dryRun }) {
  const outcome = { status: 'failed', path };
  if (isDevNull(path)) return { ...outcome, status: 'skipped' };
  // profile/.npmrc 是安装器自己的文件，禁止沿符号链接或同文件别名将强制改写规则应用到用户级配置。
  if (own) {
    const selfStat = lstatSync(path, { throwIfNoEntry: false });
    if (selfStat?.isSymbolicLink()) return { ...outcome, reason: 'symlink-target-forbidden' };
    let normalizedSelf = resolve(path);
    if (selfStat !== undefined) {
      try { normalizedSelf = realpathSync(path); } catch { return { ...outcome, reason: 'unreadable' }; }
    }
    for (const protectedPath of protectedPaths) {
      if (isDevNull(protectedPath)) continue;
      let normalizedProtected = resolve(protectedPath);
      try {
        const protectedStat = lstatSync(protectedPath, { throwIfNoEntry: false });
        if (protectedStat !== undefined) {
          normalizedProtected = realpathSync(protectedPath);
          if (selfStat !== undefined && selfStat.isFile()) {
            const realProtectedStat = statSync(normalizedProtected);
            if (selfStat.dev === realProtectedStat.dev && selfStat.ino === realProtectedStat.ino) {
              return { ...outcome, reason: 'shared-with-user-config' };
            }
          }
        }
      } catch {
        // 忽略悬空符号链接的真实路径探测，继续比较规范化路径。
      }
      if (normalizedSelf === normalizedProtected) return { ...outcome, reason: 'shared-with-user-config' };
    }
  }
  let plan;
  try {
    const text = lstatSync(path, { throwIfNoEntry: false }) === undefined ? null : readFileSync(path, 'utf8');
    // 不是 UTF-8 的文件改写会损坏其余内容：当作用户自己的配置，不动。
    plan = text !== null && text.includes('\uFFFD') ? { kept: true } : packageSourceConfigText({ text, body, comment, key, section, own, managedKeys });
  } catch {
    return { ...outcome, reason: 'unreadable' };
  }
  if (plan.kept === true) return { ...outcome, status: 'kept' };
  if (plan.conflict !== undefined) return { ...outcome, reason: `conflicting-${plan.conflict}` };
  if (plan.text === null) return { ...outcome, status: 'unchanged' };
  if (dryRun) return { ...outcome, status: 'pending' };
  try {
    return { ...outcome, status: writeConfigFile(path, plan.text) };
  } catch (error) {
    return { ...outcome, reason: error?.code ?? 'UNKNOWN' };
  }
}

/**
 * 当前网络（`zone`）的那一组包源（`group`）写进包管理器读取的文件。`stage` 是 `'profile'`
 * （区域确定后写 profile 的 .npmrc）或 `'user'`（安装成功后写用户级的 npm 与 pip 配置）。
 * 回显与告警推进 `lines` 与 `warnings`，返回值进 `--json`；`dryRun` 只算出结论，不写。
 */
function settlePackageSources({ stage, zone, group, profileDir, env, home, dryRun, lines, warnings }) {
  const python = new URL(group.pythonIndex);
  const shown = (path) => homeRelativePath(path, home);
  const npmrcs = userNpmrcPaths(env, home);
  const pip = pipConfigPath(env, home);
  const files = stage === 'profile'
    ? [{ file: 'profileNpmrc', name: 'profile/.npmrc', path: join(resolve(profileDir), '.npmrc'), body: [`registry=${group.npmRegistry}`], comment: ';', key: 'registry', managedKeys: ['registry'], own: true, protectedPaths: npmrcs, what: 'npm 源', tool: '这次安装的工具链与后续取包' }]
    : [
      ...npmrcs.map((path, index) => ({
        file: index === 0 ? 'npmrc' : 'pnpmNpmrc',
        name: shown(path),
        path,
        body: [`registry=${group.npmRegistry}`],
        comment: ';',
        key: 'registry',
        managedKeys: ['registry'],
        what: 'npm 源',
        tool: npmrcs.length > 1 ? (index === 0 ? 'npm' : 'pnpm') : 'npm 与 pnpm',
      })),
      { file: 'pip', name: shown(pip), path: pip, body: [`index-url = ${group.pythonIndex}`, ...(python.protocol === 'http:' ? [`trusted-host = ${python.host}`] : [])], comment: '#', key: 'index-url', managedKeys: ['index-url', 'trusted-host'], section: 'global', what: 'Python 包索引', tool: 'pip' },
    ];
  const settled = Object.fromEntries(files.map((file) => {
    const result = settlePackageSourceFile({ ...file, dryRun });
    if (!dryRun) {
      if (result.status === 'written') lines.push(`包源：已把 ${zone} 网络的 ${file.what}写入 ${file.name}`);
      else if (result.status === 'unchanged') lines.push(`包源：${file.name} 已是 ${zone} 网络的 ${file.what}`);
      else if (result.status === 'kept') lines.push(`包源：${file.name} 已有用户自己的 ${file.key}，保留未改（${zone} 网络的企业 ${file.what}未写入）`);
      else if (result.status === 'skipped') lines.push(`包源：${file.name} 被环境变量指到空设备，安装器未写入`);
      else warnings.push(`warn: 包源写入失败（${file.name}：${result.reason}），这一网络的源没有写进该文件；仍用原有源取包的是：${file.tool}。请检查该文件是否可写后重跑本安装器。`);
    }
    return [file.file, python.protocol === 'http:' && file.file === 'pip' ? { ...result, trustedHost: python.host } : result];
  }));
  if (dryRun && stage === 'user') {
    const names = ['profile/.npmrc', ...files.map((file) => file.name)];
    lines.push(`dry-run：安装完成后会把 ${zone} 网络的 npm 源与 Python 包索引写入 ${names.slice(0, -1).join('、')} 与 ${names.at(-1)}`);
    for (const file of files) {
      if (settled[file.file].status === 'kept') lines.push(`dry-run：${file.name} 已有用户自己的 ${file.key}，安装后保留不改`);
    }
  }
  return { zone, npmRegistry: group.npmRegistry, pythonIndex: group.pythonIndex, files: settled };
}

const DSH_STATE_BACKUP_SCHEMA = 'heluo-dsh-state-backup/1';
const DSH_STATE_RESTORE_RECEIPT_SCHEMA = 'heluo-dsh-state-restore/1';
const DSH_STATE_UNITS = Object.freeze([
  Object.freeze({ unit: 'workspace', relativePath: 'storages/workspace.json' }),
  Object.freeze({ unit: 'schedule', relativePath: 'storages/schedule.json' }),
]);

function computeDshStateSourceDigest(stateVersions, files) {
  const canonical = {
    stateVersions: {
      workspace: stateVersions.workspace,
      schedule: stateVersions.schedule,
    },
    files: DSH_STATE_UNITS.map(({ unit }) => {
      const entry = files.find((item) => item.unit === unit);
      const present = entry?.present === true;
      return {
        unit,
        present,
        bytes: present ? entry.bytes : 0,
        sha256: present ? entry.sha256 : null,
      };
    }),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

// Keep restore helpers self-contained inside this single-file installer (copied standalone by copyEmployeeInstaller).
function writeAndFsyncPrivateFile(filePath, content, mode = 0o600) {
  const fd = openSync(filePath, 'wx', mode);
  try {
    writeFileSync(fd, content);
    try { chmodSync(filePath, mode); } catch {}
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function fsyncDirectoryBestEffort(dirPath) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = openSync(dirPath, 'r');
    fsyncSync(fd);
  } catch {
    // Some filesystems do not support directory fsync; file fsyncs already succeeded.
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function verifyDshStateSnapshotForRestore(snapshotDir, expectedHostVersion) {
  const invalid = (detail) => new InitError(
    'DSH_STATE_SNAPSHOT_INVALID',
    `init: 状态快照校验失败：${detail}`,
    '请确认传入由升级状态门禁生成的完整快照目录，且当前安装器随包的 DSH 版本与快照 target.dshVersion 一致。',
  );
  if (typeof snapshotDir !== 'string' || snapshotDir.trim() === '') throw invalid('未提供快照目录');
  const invalidStat = (path, label) => {
    try {
      return lstatSync(path, { throwIfNoEntry: false });
    } catch (error) {
      throw invalid(`${label} 无法读取（${error?.code ?? 'UNKNOWN'}）`);
    }
  };
  const resolvedDir = resolve(snapshotDir.trim());
  const dirStat = invalidStat(resolvedDir, '快照目录');
  if (dirStat === undefined || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw invalid('快照目录不存在或为符号链接');
  }
  const manifestPath = join(resolvedDir, 'manifest.json');
  const manifestStat = invalidStat(manifestPath, 'manifest.json');
  if (manifestStat === undefined || manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
    throw invalid('快照目录缺少普通文件 manifest.json');
  }
  let manifestText;
  try {
    manifestText = readFileSync(manifestPath, 'utf8');
  } catch (error) {
    throw invalid(`manifest.json 无法读取（${error?.code ?? 'UNKNOWN'}）`);
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestText);
  } catch {
    throw invalid('manifest.json 不是有效 JSON');
  }
  if (!isPlainObject(manifest) || manifest.schema !== DSH_STATE_BACKUP_SCHEMA) {
    throw invalid('manifest.schema 不匹配');
  }
  if (typeof manifest.createdAt !== 'string' || Number.isNaN(Date.parse(manifest.createdAt))) {
    throw invalid('manifest.createdAt 无效');
  }
  if (!isPlainObject(manifest.source) || manifest.source.profile !== DESKTOP_PROFILE
    || typeof manifest.source.appVersion !== 'string' || manifest.source.appVersion.trim() === ''
    || !isPlainObject(manifest.source.stateVersions)) {
    throw invalid('manifest.source 元数据无效');
  }
  if (!isPlainObject(manifest.target) || typeof manifest.target.dshVersion !== 'string' || manifest.target.dshVersion.trim() === '') {
    throw invalid('manifest.target.dshVersion 无效');
  }
  if (manifest.target.dshVersion !== expectedHostVersion) {
    throw new InitError(
      'DSH_STATE_VERSION_MISMATCH',
      `init: 状态快照目标版本（${manifest.target.dshVersion}）与当前随包 DSH 版本（${expectedHostVersion}）不一致`,
      '请在仍安装对应 0.4 应用时执行 --restore-dsh-state，再重装上一 0.3.x 应用。',
    );
  }
  if (typeof manifest.sourceDigest !== 'string' || !SHA256.test(manifest.sourceDigest)) {
    throw invalid('manifest.sourceDigest 无效');
  }
  if (!Array.isArray(manifest.files) || manifest.files.length !== DSH_STATE_UNITS.length) {
    throw invalid('manifest.files 条目数量无效');
  }
  const storagesDir = join(resolvedDir, 'storages');
  const storagesStat = invalidStat(storagesDir, '快照内 storages');
  if (storagesStat !== undefined && (storagesStat.isSymbolicLink() || !storagesStat.isDirectory())) {
    throw invalid('快照内 storages 不是普通目录');
  }
  const rawByUnit = new Map();
  for (let index = 0; index < DSH_STATE_UNITS.length; index += 1) {
    const expected = DSH_STATE_UNITS[index];
    const entry = manifest.files[index];
    if (!isPlainObject(entry) || entry.unit !== expected.unit || entry.relativePath !== expected.relativePath) {
      throw invalid(`manifest.files[${index}] 与预期单元 ${expected.unit} 不符`);
    }
    const candidatePath = resolve(resolvedDir, ...entry.relativePath.split('/'));
    const rel = relative(resolvedDir, candidatePath);
    if (rel === '' || rel.startsWith('..') || rel.includes(`..${sep}`) || isAbsolute(rel)) {
      throw invalid(`快照文件路径越出快照目录：${entry.relativePath}`);
    }
    const recordedVersion = manifest.source.stateVersions[expected.unit];
    if (entry.present === true) {
      if (!Number.isSafeInteger(recordedVersion) || recordedVersion < 0
        || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0
        || typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) {
        throw invalid(`${expected.unit} 清单元数据无效`);
      }
      const fileStat = invalidStat(candidatePath, `快照文件 ${entry.relativePath}`);
      if (storagesStat === undefined || fileStat === undefined || fileStat.isSymbolicLink() || !fileStat.isFile()) {
        throw invalid(`快照文件 ${entry.relativePath} 缺失或不是普通文件`);
      }
      let rawBytes;
      try {
        rawBytes = readFileSync(candidatePath);
      } catch (error) {
        throw invalid(`快照文件 ${entry.relativePath} 无法读取（${error?.code ?? 'UNKNOWN'}）`);
      }
      const digest = createHash('sha256').update(rawBytes).digest('hex');
      if (rawBytes.length !== entry.bytes || digest !== entry.sha256) {
        throw invalid(`快照文件 ${entry.relativePath} 字节数或 SHA-256 摘要不匹配`);
      }
      let parsedUnit;
      try {
        const text = rawBytes.toString('utf8');
        if (text.includes('\uFFFD')) throw new Error();
        parsedUnit = JSON.parse(text);
      } catch {
        throw invalid(`快照文件 ${entry.relativePath} 不是有效 JSON`);
      }
      if (!isPlainObject(parsedUnit?.unit) || parsedUnit.unit.name !== expected.unit || parsedUnit.unit.version !== recordedVersion) {
        throw invalid(`快照文件 ${entry.relativePath} 的单元名或版本与清单不一致`);
      }
      rawByUnit.set(expected.unit, rawBytes);
    } else if (entry.present === false) {
      if (recordedVersion !== null || entry.bytes !== 0 || entry.sha256 !== null) {
        throw invalid(`absent 单元 ${expected.unit} 的清单字段无效`);
      }
      if (invalidStat(candidatePath, `absent 单元 ${expected.unit}`) !== undefined) {
        throw invalid(`absent 单元 ${expected.unit} 在快照目录内不应存在文件`);
      }
    } else {
      throw invalid(`${expected.unit} 的 present 字段无效`);
    }
  }
  if (manifest.sourceDigest !== computeDshStateSourceDigest(manifest.source.stateVersions, manifest.files)) {
    throw invalid('manifest.sourceDigest 与文件条目摘要不一致');
  }
  return { snapshotDir: resolvedDir, manifest, rawByUnit };
}

function lstatRestoreOrThrow(path, label) {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch (error) {
    throw new InitError(
      'DSH_STATE_RESTORE_FAILED',
      `init: 无法检查${label}（${error?.code ?? 'UNKNOWN'}）`,
      '检查 DSH_HOME 目录权限与结构后重试。',
    );
  }
}

function statRestoreOrThrow(path, label) {
  try {
    return statSync(path, { throwIfNoEntry: false });
  } catch (error) {
    throw new InitError(
      'DSH_STATE_RESTORE_FAILED',
      `init: 无法检查${label}（${error?.code ?? 'UNKNOWN'}）`,
      '检查 DSH_HOME 目录权限与结构后重试。',
    );
  }
}

function ensurePrivateRestoreDir(dirPath) {
  const stat = lstatRestoreOrThrow(dirPath, `目录 ${dirPath}`);
  if (stat !== undefined) {
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new InitError('DSH_STATE_RESTORE_FAILED', `init: 目录 ${dirPath} 不是普通目录`, '检查 DSH_HOME 目录结构与符号链接后重试。');
    }
    try { chmodSync(dirPath, 0o700); } catch {}
    return;
  }
  try {
    mkdirSync(dirPath, { mode: 0o700 });
    try { chmodSync(dirPath, 0o700); } catch {}
  } catch (error) {
    throw new InitError(
      'DSH_STATE_RESTORE_FAILED',
      `init: 无法创建目录 ${dirPath}（${error?.code ?? 'UNKNOWN'}）`,
      '检查 DSH_HOME 目录权限与结构后重试。',
    );
  }
}

function executeDshStateRestore({ dshHome, verifiedSnapshot, onRestoreStep }) {
  const homeStat = lstatRestoreOrThrow(dshHome, ' DSH_HOME');
  if (homeStat !== undefined) {
    const resolvedHomeStat = homeStat.isSymbolicLink()
      ? statRestoreOrThrow(dshHome, ' DSH_HOME')
      : homeStat;
    if (resolvedHomeStat === undefined || !resolvedHomeStat.isDirectory()) {
      throw new InitError('DSH_STATE_RESTORE_FAILED', 'init: DSH_HOME 不是目录', '检查 DSH_HOME 路径后重试。');
    }
  }
  const storagesDir = join(dshHome, 'storages');
  const storagesStat = lstatRestoreOrThrow(storagesDir, ' DSH_HOME/storages');
  if (storagesStat !== undefined && (storagesStat.isSymbolicLink() || !storagesStat.isDirectory())) {
    throw new InitError('DSH_STATE_RESTORE_FAILED', 'init: DSH_HOME/storages 不是普通目录', '检查 DSH_HOME/storages 目录权限与结构后重试。');
  }
  const activeFiles = new Map();
  for (const { unit, relativePath } of DSH_STATE_UNITS) {
    const activePath = join(dshHome, ...relativePath.split('/'));
    const stat = lstatRestoreOrThrow(activePath, `当前活动文件 ${relativePath}`);
    if (stat !== undefined && (stat.isSymbolicLink() || !stat.isFile())) {
      throw new InitError('DSH_STATE_RESTORE_FAILED', `init: 当前活动文件 ${relativePath} 不是普通文件`, '请人工核查后再恢复。');
    }
    activeFiles.set(unit, { relativePath, activePath, existed: stat !== undefined });
  }
  if (!existsSync(dshHome)) ensurePrivateRestoreDir(dshHome);
  const archivesDir = join(dshHome, 'enterprise-archives');
  const stateRoot = join(archivesDir, 'dsh-state');
  ensurePrivateRestoreDir(archivesDir);
  ensurePrivateRestoreDir(stateRoot);
  const needsStoragesDir = verifiedSnapshot.manifest.files.some((entry) => entry.present)
    || [...activeFiles.values()].some((item) => item.existed);
  if (needsStoragesDir) ensurePrivateRestoreDir(storagesDir);

  let stampDate = new Date();
  const compact = (d) => d.toISOString().replace(/[-:.]/gu, '');
  let backupDir = join(stateRoot, `restore-before-${compact(stampDate)}`);
  while (lstatRestoreOrThrow(backupDir, '备份目录') !== undefined) {
    stampDate = new Date(stampDate.getTime() + 1);
    backupDir = join(stateRoot, `restore-before-${compact(stampDate)}`);
  }
  const backupStoragesDir = join(backupDir, 'storages');
  const receiptPath = join(backupDir, 'restore-receipt.json');
  const stagedTempFiles = new Map();
  const movedAside = [];
  const restored = [];

  const writeReceipt = (payload) => {
    const tmpReceipt = join(backupDir, `.tmp-receipt-${randomUUID()}.json`);
    try {
      writeAndFsyncPrivateFile(tmpReceipt, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
      renameSync(tmpReceipt, receiptPath);
    } finally {
      try { rmSync(tmpReceipt, { force: true }); } catch {}
    }
  };

  // Best-effort return to the exact pre-restore active state after a failed transaction:
  // moved-aside originals go back to active paths, and files that did not exist before
  // the restore are removed again.
  const rollbackMovedAside = () => {
    const rolledBack = [];
    const rollbackFailures = [];
    for (const relativePath of [...movedAside].reverse()) {
      const activePath = join(dshHome, ...relativePath.split('/'));
      const asidePath = join(backupDir, ...relativePath.split('/'));
      try {
        const asideStat = lstatSync(asidePath, { throwIfNoEntry: false });
        if (asideStat === undefined || asideStat.isSymbolicLink() || !asideStat.isFile()) {
          throw Object.assign(new Error('aside backup is missing'), { code: 'ASIDE_MISSING' });
        }
        const activeStat = lstatSync(activePath, { throwIfNoEntry: false });
        let replacedPath = null;
        if (activeStat !== undefined) {
          if (!restored.includes(relativePath) || activeStat.isSymbolicLink() || !activeStat.isFile()) {
            throw Object.assign(new Error('active path is occupied'), { code: 'ACTIVE_OCCUPIED' });
          }
          replacedPath = join(backupDir, `.rollback-replaced-${relativePath.replace(/\//gu, '-')}-${randomUUID()}`);
          renameSync(activePath, replacedPath);
        }
        try {
          renameSync(asidePath, activePath);
        } catch (renameError) {
          if (replacedPath !== null) {
            try { renameSync(replacedPath, activePath); } catch {}
          }
          throw renameError;
        }
        if (replacedPath !== null) {
          try { rmSync(replacedPath, { force: true }); } catch {}
        }
        rolledBack.push(relativePath);
      } catch (error) {
        rollbackFailures.push({ relativePath, code: error?.code ?? error?.message ?? 'UNKNOWN' });
      }
    }
    // Restored files with no moved-aside original were absent before this restore.
    for (const relativePath of [...restored].reverse()) {
      if (movedAside.includes(relativePath)) continue;
      const activePath = join(dshHome, ...relativePath.split('/'));
      try {
        const activeStat = lstatSync(activePath, { throwIfNoEntry: false });
        if (activeStat !== undefined) {
          if (activeStat.isSymbolicLink() || !activeStat.isFile()) {
            throw Object.assign(new Error('restored path is not a regular file'), { code: 'ACTIVE_OCCUPIED' });
          }
          rmSync(activePath, { force: true });
        }
        rolledBack.push(relativePath);
      } catch (error) {
        rollbackFailures.push({ relativePath, code: error?.code ?? error?.message ?? 'UNKNOWN' });
      }
    }
    if (rolledBack.length > 0 && needsStoragesDir) fsyncDirectoryBestEffort(storagesDir);
    return { rolledBack, rollbackFailures };
  };

  try {
    mkdirSync(backupDir, { mode: 0o700 });
    try { chmodSync(backupDir, 0o700); } catch {}
    mkdirSync(backupStoragesDir, { mode: 0o700 });
    try { chmodSync(backupStoragesDir, 0o700); } catch {}

    for (const entry of verifiedSnapshot.manifest.files) {
      if (!entry.present) continue;
      const rawBytes = verifiedSnapshot.rawByUnit.get(entry.unit);
      const tempRestorePath = join(storagesDir, `.tmp-restore-${entry.unit}-${randomUUID()}.json`);
      stagedTempFiles.set(entry.unit, tempRestorePath);
      writeAndFsyncPrivateFile(tempRestorePath, rawBytes, 0o600);
      const checkBytes = readFileSync(tempRestorePath);
      const checkDigest = createHash('sha256').update(checkBytes).digest('hex');
      if (checkBytes.length !== entry.bytes || checkDigest !== entry.sha256) {
        throw new InitError('DSH_STATE_RESTORE_FAILED', `init: 恢复预写入文件 ${entry.relativePath} 校验失败`);
      }
    }

    writeReceipt({
      schema: DSH_STATE_RESTORE_RECEIPT_SCHEMA,
      status: 'in-progress',
      startedAt: stampDate.toISOString(),
      snapshot: verifiedSnapshot.snapshotDir,
      movedAside: [],
      restored: [],
    });

    for (const { unit, relativePath } of DSH_STATE_UNITS) {
      const active = activeFiles.get(unit);
      if (!active.existed) continue;
      renameSync(active.activePath, join(backupDir, ...relativePath.split('/')));
      movedAside.push(relativePath);
    }
    fsyncDirectoryBestEffort(backupStoragesDir);

    onRestoreStep?.('after-move-aside', { backupDir, storagesDir });

    for (const entry of verifiedSnapshot.manifest.files) {
      if (!entry.present) continue;
      const tempRestorePath = stagedTempFiles.get(entry.unit);
      renameSync(tempRestorePath, activeFiles.get(entry.unit).activePath);
      stagedTempFiles.delete(entry.unit);
      restored.push(entry.relativePath);
      onRestoreStep?.('after-restore-file', { relativePath: entry.relativePath, backupDir, storagesDir });
    }
    if (needsStoragesDir) fsyncDirectoryBestEffort(storagesDir);

    writeReceipt({
      schema: DSH_STATE_RESTORE_RECEIPT_SCHEMA,
      status: 'dsh-state-restored',
      completedAt: new Date().toISOString(),
      snapshot: verifiedSnapshot.snapshotDir,
      movedAside,
      restored,
    });
    fsyncDirectoryBestEffort(backupDir);
  } catch (error) {
    for (const tempPath of stagedTempFiles.values()) {
      try { rmSync(tempPath, { force: true }); } catch {}
    }
    const rollback = movedAside.length === 0 && restored.length === 0
      ? { rolledBack: [], rollbackFailures: [] }
      : rollbackMovedAside();
    if (existsSync(backupDir)) {
      try {
        writeReceipt({
          schema: DSH_STATE_RESTORE_RECEIPT_SCHEMA,
          status: 'failed',
          failedAt: new Date().toISOString(),
          snapshot: verifiedSnapshot.snapshotDir,
          movedAside,
          restored,
          rolledBack: rollback.rolledBack,
          rollbackFailures: rollback.rollbackFailures,
          error: error?.code ?? error?.message ?? 'UNKNOWN',
        });
      } catch {}
      fsyncDirectoryBestEffort(backupDir);
    }
    const rollbackComplete = rollback.rollbackFailures.length === 0;
    const rollbackNext = rollbackComplete
      ? '恢复失败，已自动回滚并保留恢复前活动状态；请检查 restore-receipt.json 与目录权限后重试。'
      : '恢复失败且部分活动状态未能自动回滚，请根据 restore-receipt.json 与旁路备份人工核查。';
    if (error instanceof InitError) {
      if (existsSync(backupDir)) error.backup = backupDir;
      error.next = rollbackNext;
      throw error;
    }
    throw new InitError(
      'DSH_STATE_RESTORE_FAILED',
      `init: 恢复状态快照失败（${error?.code ?? error?.message ?? 'UNKNOWN'}）`,
      rollbackNext,
      existsSync(backupDir) ? { backup: backupDir } : undefined,
    );
  }

  return {
    snapshot: verifiedSnapshot.snapshotDir,
    restored,
    backup: backupDir,
  };
}

/**
 * 执行一次初始化。
 *
 * 返回 `{ code, lines, warnings, result }`：`lines` 是要打到 stdout 的逐行回显，`result`
 * 是 `--json` 的结构化版本（与回显同一结论）。`code` 0 = 安装/已安装/演练完成，1 = 任何
 * fail-closed 或核验失败。
 *
 * @param {{argv?: string[], env?: object, home?: string, exec?: Function|null, scriptExec?: Function, fetchImpl?: Function, cli?: object, deferCli?: boolean, timings?: boolean}} [input]
 *   `scriptExec` 是运行已安装插件自带 CLI 的执行器（`args[0]` 为脚本路径）：桌面壳传入
 *   （应用二进制以 Node 运行该脚本），未传入时缺省等价于用 `exec` 运行 `process.execPath`。
 *   `deferCli`（桌面壳）把 PATH 暴露留给调用方在工作台启动时补做；同时声明
 *   `split-cli-registration` 时先在返回前发布登记文件，结论里仍只留「延后」。
 *   `timings` 让结论带上各步耗时（毫秒）。
 */
export async function runInit(input = {}) {
  const { argv = [], env = process.env, home = homedir(), fetchImpl = fetch, mailFetchImpl, cli: cliSettings } = input;
  let { exec = null, scriptExec, toolExec } = input;
  const lines = [];
  const warnings = [];
  const requestedJson = argv.includes('--json');
  let releaseLock;
  let retainRecoveryLock = false;
  let failureCode = null;
  let releaseCliLease;
  /** 工具链结果：失败时也要带进错误回执，因此在 try 外声明。 */
  let toolchain = null;
  /** 安装期提前写入的 profile/.npmrc 快照：安装失败或区域记录失败时回滚，避免留下半写状态。 */
  let profileNpmrcSnapshot = null;
  let profileNpmrcWritten = false;
  // Archive only the plugin artifacts described by the verified employee manifest.
  const { desktopArchiveDigest } = input;
  const retainSecretSource = input.retainSecretSource === true;
  const deferCli = input.deferCli === true;
  const runtimePatch = input.runtimePatch;
  /**
   * 分步耗时（毫秒），调用方要求时才随结论返回：首启慢时据此分出时间花在了哪一步。
   * 同一步执行多次（回滚里的包操作）累加；失败时只有已走完的步有刻度。
   */
  const steps = input.timings === true ? { at: performance.now(), spent: {} } : null;
  const mark = (step) => {
    if (steps === null) return;
    const at = performance.now();
    steps.spent[step] = (steps.spent[step] ?? 0) + Math.round(at - steps.at);
    steps.at = at;
  };
  /** 这一步成功返回后记下它的用时；抛出时不记，它的用时也不算到下一步头上；间隔不丢失，计入紧随其后的步骤。 */
  const timed = (step, run) => async (...args) => {
    try {
      const result = await run(...args);
      mark(step);
      return result;
    } finally {
      if (steps !== null) steps.at = performance.now();
    }
  };
  const soFar = () => (steps === null ? {} : { timings: { ...steps.spent } });
  const reportProgress = (phase) => {
    if (typeof input.onProgress !== 'function') return;
    try {
      input.onProgress(phase);
    } catch {
      // Progress callbacks are best-effort UI hints and never abort setup.
    }
  };
  try {
    if (scriptExec !== undefined && typeof scriptExec !== 'function') {
      throw new InitError(
        'BAD_ARGUMENT',
        'init: scriptExec 须为 (args, options) => Promise 的函数',
        '命令行直接运行时不需要它；桌面壳传入运行插件 CLI 的执行器。',
      );
    }
    if (toolExec !== undefined && typeof toolExec !== 'function') {
      throw new InitError('BAD_ARGUMENT', 'init: toolExec 须为 (bin, args, options) => Promise 的函数');
    }
    if (desktopArchiveDigest !== undefined && (typeof desktopArchiveDigest !== 'string' || !SHA256.test(desktopArchiveDigest))) {
      throw new InitError('BAD_ARGUMENT', 'init: desktopArchiveDigest 须为员工交付清单的 SHA-256 摘要');
    }
    const options = parseArgs(argv);
    if (options.reinstallWithoutRollback && !options.maintenance) {
      throw new InitError('BAD_ARGUMENT', 'init: --reinstall-without-rollback 只适用于 --profile heluo-desktop --maintenance', '仅由桌面壳在停止目标宿主后传入。');
    }
    if (input.desktopXiaoyuan !== undefined && (desktopArchiveDigest === undefined || !options.maintenance)) {
      throw new InitError('BAD_ARGUMENT', 'init: 小原AI助手随包装配仅用于桌面壳维护 heluo-desktop');
    }
    if (retainSecretSource && desktopArchiveDigest === undefined) {
      throw new InitError('BAD_ARGUMENT', 'init: 仅桌面壳核验的系统安装包可保留 IAM 密钥交付文件');
    }
    if (runtimePatch !== undefined && (typeof runtimePatch !== 'string' || !isAbsolute(runtimePatch))) {
      throw new InitError('BAD_ARGUMENT', 'init: runtimePatch 须为绝对路径');
    }
    if (options.help) {
      return { code: 0, lines: [USAGE], warnings, result: { ok: true, status: 'help', usage: USAGE } };
    }
    if (options.restoreDshState !== undefined) {
      const dshHome = dshHomeOf(env, home);
      const homeStat = lstatRestoreOrThrow(dshHome, ' DSH_HOME');
      if (homeStat !== undefined) {
        const resolvedHomeStat = homeStat.isSymbolicLink()
          ? statRestoreOrThrow(dshHome, ' DSH_HOME')
          : homeStat;
        if (resolvedHomeStat === undefined || !resolvedHomeStat.isDirectory()) {
          throw new InitError('DSH_STATE_RESTORE_FAILED', 'init: DSH_HOME 不是目录', '检查 DSH_HOME 路径后重试。');
        }
      }
      const expectedHostVersion = typeof input.hostVersion === 'string' && input.hostVersion.trim() !== ''
        ? input.hostVersion.trim()
        : DEFAULT_HOST_VERSION;
      const verifiedSnapshot = verifyDshStateSnapshotForRestore(options.restoreDshState, expectedHostVersion);
      const dir = join(dshHome, 'profiles', options.profile);
      // Serializes offline installer/maintenance operations (.heluo-desktop.heluo-foundation-lock);
      // the desktop app and DSH Host must already be stopped as required by --maintenance.
      releaseLock = acquireFoundationLock({ name: options.profile, dir });
      const restoredOutcome = executeDshStateRestore({
        dshHome,
        verifiedSnapshot,
        onRestoreStep: input.onRestoreStep,
      });
      lines.push(`状态恢复：已将活动状态移入旁路备份 ${restoredOutcome.backup}，从快照 ${restoredOutcome.snapshot} 恢复 ${restoredOutcome.restored.length} 个状态文件`);
      lines.push('下一步：确认 0.4 应用与 Host 已停止后，重装上一 0.3.x 发行安装包并启动。');
      return {
        code: 0,
        lines,
        warnings,
        result: {
          ok: true,
          status: 'dsh-state-restored',
          profile: options.profile,
          snapshot: restoredOutcome.snapshot,
          restored: restoredOutcome.restored,
          backup: restoredOutcome.backup,
        },
      };
    }
    if (options.prepareDesktopRollback) {
      const dir = join(dshHomeOf(env, home), 'profiles', options.profile);
      releaseLock = acquireFoundationLock({ name: options.profile, dir });
      const profile = inspectProfile({ profile: options.profile, env, home });
      const archives = prepareDesktopRollback(profile);
      lines.push(`已核验并保留 ${archives.length} 个桌面回滚归档。`);
      return { code: 0, lines, warnings, result: { ok: true, status: 'desktop-rollback-prepared', profile: profile.name, archives } };
    }
    if (options.unregisterCli) {
      const session = 'desktop';
      const profileDir = join(dshHomeOf(env, home), 'profiles', options.profile);
      let removed;
      try {
        const { unregisterCli } = await loadCliTools();
        removed = unregisterCli({ session, profileDir, env, home, expectedNode: options.registrationNode });
      } catch (error) {
        throw new InitError(cliErrorCode(error), '无法清理桌面应用的命令行登记。', '请确认没有安装或修复正在运行后重试。');
      }
      const status = removed ? 'unregistered' : 'unregister-skipped';
      lines.push(removed ? '已取消桌面应用的命令行登记。' : '未找到与被卸载应用对应的命令行登记，未作清理。');
      return { code: 0, lines, warnings, result: { ok: true, status, session } };
    }
    if (exec === null) {
      // The profile check and real dsh child must agree on the home, even when
      // runInit is used from an application or an isolated install rehearsal.
      const run = defaultExec();
      const root = dshHomeOf(env, home);
      exec = (file, args, options) => run(file, args, { ...options, env: { ...env, ...options?.env, DSH_HOME: root } });
    }
    const release = readPrivateRelease(options.release);
    // 统一配置文件在写任何东西之前核对：它不可信时整包都不可信，不带着它安装。
    const enterpriseConfig = readEnterpriseConfigFile(dirname(release.dir));
    if (enterpriseConfig !== null && enterpriseConfig.value === undefined) {
      throw new InitError(
        'ENTERPRISE_CONFIG_INVALID',
        `init: 员工包的统一配置文件不可信（${ENTERPRISE_CONFIG_FILE}：${enterpriseConfig.reason}）`,
        '重新取得完整的员工包；不要手工替换或修改该文件。',
      );
    }
    if (desktopArchiveDigest !== undefined && !options.dryRun) checkDesktopSecretSource(release, retainSecretSource);
    // Discovery 只依赖交付包里的绑定信息，与写包和核验互不依赖。预检全部通过、即将写包或
    // 核验时提前发出请求，失败仍在写入密钥前以同一个错误码抛出；演练与预检拒绝不访问网络。
    let discovery = null;
    const prefetchDiscovery = () => {
      if (discovery !== null || options.dryRun || release.secret?.path == null) return;
      discovery = resolveSecretIssuer(release.secret.binding, fetchImpl);
      void discovery.catch(() => {});
    };
    /** 演练里说明其余各条密钥的去向；清单里没有它们，或都已预置时什么都不说。 */
    const pendingSecrets = () => {
      const pending = (release.credentials ?? []).filter((entry) => entry.path !== null).length;
      if (pending === 0) return;
      lines.push(`dry-run：安装完成后会把包内其余 ${pending} 个密钥写入本机凭据库，并删除密钥文件`);
    };
    const engineering = options.engineering === undefined ? null : readEngineeringBundle(options.engineering);
    const digestSource = options.sha256 === undefined ? 'sidecar' : '--sha256';
    if (options.sha256 !== undefined && options.sha256 !== release.sha256) {
      throw new InitError(
        'DIGEST_MISMATCH',
        `init: --sha256 与交付制品实际摘要不一致（制品 ${release.sha256}）`,
        '确认制品未损坏，或从可信渠道重新取得摘要；不按 sidecar 自证放行。',
      );
    }
    release.packageManifest = archiveManifest(release.tarballPath, ENTRY_PACKAGE, release.version, release.sha256, release[TARBALL_BYTES]);
    const foundation = foundationOf(release.packageManifest);
    if (runtimePatch !== undefined && foundation === null) {
      throw new InitError('BAD_ARGUMENT', 'init: runtimePatch 仅适用于受管企业底座');
    }
    // 伴随包只随受管组合安装：它的回执、回滚与核验都复用底座事务。
    let companions = [];
    if (foundation !== null && engineering !== null) {
      engineering.packageManifest = archiveManifest(engineering.tarballPath, ENGINEERING_PACKAGE, engineering.version, engineering.sha256, engineering[TARBALL_BYTES]);
      if (!grantsFoundationPeer(engineering.packageManifest, release.version)) {
        throw new InitError('EXTENSION_VERSION_MISMATCH', 'init: 研发套件不依赖此次交付的企业底座版本', '请取得同批构建且版本匹配的企业底座与研发套件。');
      }
      companions = companionDeliveryOf(engineering, { warn: (message) => warnings.push(message) });
    }
    const platform = process.platform;
    const cli = resolveExec(exec);
    let launch;
    if (options.dsh !== undefined) {
      launch = resolveCommandLaunch(resolve(options.dsh), platform);
      if (launch === null) {
        throw new InitError(
          'DSH_MISSING',
          `init: --dsh 指向的文件不可执行或无法解析（${options.dsh}）`,
          '指向官方安装的 dsh：原生可执行文件，或 npm 全局安装的 dsh.cmd/.bat；脚本会把 shim 解析成 node + JS 入口，不通过 shell 启动。',
        );
      }
    } else {
      launch = locateDshLaunch(env, platform);
      if (launch === null) {
        throw new InitError(
          'DSH_MISSING',
          'init: 未在 PATH 找到可用的 dsh',
          '脚本不安装官方宿主：维护命令由桌面应用调用，或从官方渠道安装 DSH（原生安装，或 npm 全局安装后的 dsh.cmd）并确保 dsh 在 PATH。',
        );
      }
    }

    const profileName = options.profile;
    const dshHome = dshHomeOf(env, home);
    const target = { name: profileName, dir: join(dshHome, 'profiles', profileName), dshHome };
    const networkPlanPromise = !options.dryRun && foundation !== null
      ? (() => {
        const pending = planNetworkZone({
          profileDir: target.dir,
          packageRoot: dirname(release.dir),
          fetchImpl,
          networkZone: options.networkZone,
          enterpriseConfig,
        });
        void pending.catch(() => {});
        return pending;
      })()
      : null;
    const existingProfile = profileExists(profileName, { env, home });
    let profile;
    let initialProfileDump = null;
    let plannedProfileCreate = false;
    let isolated;
    if (!options.dryRun && foundation !== null && existingProfile) {
      // Existing profile: host version and profile pnpm probes are both read-only
      // and independent, so overlap them while keeping host-first error precedence.
      releaseLock = acquireFoundationLock(target);
      profile = inspectProfile({ profile: profileName, env, home });
      isolated = createIsolatedPackageManagerRunner({ env, exec: cli, launch, profile });
      reportProgress('host');
      const [hostResult, pnpmResult] = await Promise.allSettled([
        verifyFoundationHost(cli, launch, env, foundation).then(() => { mark('host'); }),
        verifyFoundationPnpm(cli, launch, env, profile, foundation, lines, isolated),
      ]);
      if (hostResult.status === 'rejected') throw hostResult.reason;
      if (pnpmResult.status === 'rejected') throw pnpmResult.reason;
      mark('profile');
    } else {
      if (!options.dryRun && foundation !== null) {
        reportProgress('host');
        await verifyFoundationHost(cli, launch, env, foundation);
        mark('host');
      }
      if (foundation !== null && !options.dryRun) releaseLock = acquireFoundationLock(target);
      if (existingProfile) {
        profile = inspectProfile({ profile: profileName, env, home });
        if (foundation === null && hasExistingFoundationContract(profile)) {
          throw new InitError('FOUNDATION_CONTRACT_UNVERIFIED', 'init: 旧交付不能覆盖已经采用底座契约的 profile', '使用同一批受支持的宿主、企业底座和研发套件。');
        }
      } else {
        // Native --from-default-profile replaces an existing directory. An absent
        // manifest does not prove that it is safe to replace (or delete) one.
        try {
          lstatSync(target.dir);
          throw new InitError('PROFILE_INVALID', `init: profile「${profileName}」目录已存在但缺少 package.json`, '保留现有目录和其中的数据；请管理员修复原 profile 后重试。');
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error;
        }
        if (foundation === null && existsSync(foundationLockPath(target))) {
          throw new InitError('FOUNDATION_CONTRACT_UNVERIFIED', 'init: 旧交付不能覆盖已经采用底座契约的 profile', '使用同一批受支持的宿主、企业底座和研发套件。');
        }
        if (options.dryRun) {
          plannedProfileCreate = true;
          profile = { ...target, manifestPath: join(target.dir, 'package.json'), manifest: {} };
        } else {
          initialProfileDump = await createProfile({ exec: cli, launch, name: profileName, lines, env: { ...env, DSH_HOME: dshHome } });
          profile = inspectProfile({ profile: profileName, env, home });
        }
      }
      isolated = createIsolatedPackageManagerRunner({ env, exec: cli, launch, profile });
      if (!options.dryRun && foundation !== null) {
        await verifyFoundationPnpm(cli, launch, env, profile, foundation, lines, isolated);
        mark('profile');
      }
    }
    if (desktopArchiveDigest !== undefined && !options.dryRun) {
      release.tarballPath = stageDesktopArchive(dshHome, desktopArchiveDigest, 'enterprise-plugin', release);
      release.desktopArchiveStaged = true;
      if (engineering !== null) {
        engineering.tarballPath = stageDesktopArchive(dshHome, desktopArchiveDigest, 'engineering-plugin', engineering);
      }
    }
    // 伴随包的 tgz 不在 profile 的 node_modules 里长期留存，必须先进 DSH_HOME 的
    // 归档区再交给 `dsh plugin add`；宿主据此把依赖写成相对 profile 的 file:。
    // 归档目录与研发套件同属 `enterprise-archives/<digest12>/engineering-plugin`，
    // 放在 `companions/` 子目录下；CLI 安装（无 desktopArchiveDigest）用套件摘要
    // 作为代次，保证同一交付重复执行落在同一目录。
    if (companions.length > 0 && !options.dryRun) {
      const digest = desktopArchiveDigest ?? engineering.sha256;
      companions = companions.map((companion) => ({
        ...companion,
        tarballPath: stageDesktopArchive(dshHome, digest, join('engineering-plugin', COMPANION_DIRECTORY), companion),
      }));
    }
    const artifact = { name: release.tarballName, sha256: release.sha256, source: digestSource };
    const base = {
      ok: true,
      profile: profile.name,
      entry: { name: ENTRY_PACKAGE, version: release.version },
      artifact,
      mounted: 'unknown',
      ...(foundation === null ? { foundationStatus: 'legacy-release' } : {}),
    };

    lines.push('企业插件初始化');
    lines.push(`profile：${profile.name}`);
    lines.push(`插件：${ENTRY_PACKAGE} ${release.version}`);
    lines.push(`制品：${release.tarballName}`);
    lines.push(
      digestSource === '--sha256'
        ? `摘要：${release.sha256}（来源：--sha256 由调用方提供；本脚本无法判断它是否来自独立渠道，桌面壳传入的是同一 tgz 的自算值，属自证，只能证明未损坏）`
        : `摘要：${release.sha256}（来源：private-release.json，自证；需要独立口径时请另行核对摘要）`,
    );
    if (engineering !== null) {
      lines.push(`研发扩展：${ENGINEERING_PACKAGE} ${engineering.version}`);
      lines.push(`研发制品：${engineering.tarballName}`);
      lines.push(`研发摘要：${engineering.sha256}（来源：bundle-manifest.json，自证）`);
    }

    const enterprisePlan = planPackageInstall(profile, { packageName: ENTRY_PACKAGE, recordFile: INSTALL_RECORD_FILE, bundle: release });
    const engState = foundation !== null ? readEngineeringState(profile) : { bytes: null, state: null };
    const preserveEngineering = foundation !== null && engineering !== null && options.preserveEngineeringState;
    const preserveUninstalled = preserveEngineering && preservesUninstalledEngineering(profile, {
      allowCorruptReceiptReset: options.reinstallWithoutRollback && !options.dryRun,
      warnings,
    });
    if (preserveUninstalled) lines.push('研发扩展：保留已卸载状态，本次不安装、不选择');
    // 伴随包沿用同一事务窗口：真正 needsWrite 的只有未安装/需升级/需换制品的那几个，
    // 保留不写的不进 `dsh plugin add`，但仍参与 dependencies 与 bundles 对齐核验。
    const companionPlans = preserveUninstalled
      ? companions.map((companion) => ({
        // 套件保留卸载状态时，伴随包也不写、不选、不参与核验；否则未安装的伴随包
        // 会被 selected 带进 verifyInstall，让「卸载套件后升级」每次都失败。
        packageName: companion.name, recordFile: companionInstallRecordFile(companion.name), bundle: companion,
        needsWrite: false, selected: false, action: 'skipped', companion: true, unverified: true,
      }))
      : companions.map((companion) => ({
        ...planCompanionInstall(profile, companion, { maintenance: options.maintenance === true }),
        companion: true,
      }));
    const hasCompanionWrites = companionPlans.some((plan) => plan.needsWrite);
    const suiteDeclared = Object.hasOwn(profile.manifest.dependencies ?? {}, ENGINEERING_PACKAGE);
    const nativeSuite = engineering === null || preserveUninstalled
      ? null
      : canReuseNativeSuite(profile, {
        engineering, releaseVersion: release.version, enterprisePlan, hasCompanionWrites, preserveEngineering, engState, lines,
      });
    const preserveNative = nativeSuite !== null;
    const suitePlan = engineering === null || preserveUninstalled || preserveNative
      ? null
      : planPackageInstall(profile, { packageName: ENGINEERING_PACKAGE, recordFile: ENGINEERING_INSTALL_RECORD_FILE, bundle: engineering });
    if (foundation !== null && suitePlan !== null) {
      suitePlan.selected = !suiteDeclared || (profile.manifest.dsh?.profile?.bundles ?? []).includes(ENGINEERING_PACKAGE);
    }
    const engineeringPlan = preserveNative ? null : suitePlan;
    // 只有本次交付真的带了研发套件，才能判断「交付未声明的已装伴随包」是否该阻断；
    // 底座单装（engineering === null）时清单必然为空，不据此拒装。
    if (engineering !== null && !preserveUninstalled) {
      const covered = new Set(companions.map((companion) => companion.name));
      for (const receipt of profileCompanionReceipts(profile)) {
        if (covered.has(receipt.package)) continue;
        // 交付没有声明这个包，就无法判断它是否仍属套件：按 required=true 处理。
        // 只有它确实还装在这个 profile 里时才阻断，避免历史残留回执把重装卡死。
        const stillInstalled = Object.hasOwn(profile.manifest.dependencies ?? {}, receipt.package)
          || existsSync(join(profile.dir, 'node_modules', ...receipt.package.split('/')));
        if (!stillInstalled) continue;
        throw new InitError(
          'COMPANION_RECEIPT_UNDELIVERED',
          `init: profile 里的 ${receipt.package} 有伴随包安装回执（${receipt.recordFile}），但本次交付未声明它（按 required=true 处理）`,
          `确认该包是否仍有用途：需要时退出 DSH 后用 dsh plugin --profile ${profile.name} remove ${receipt.package} 移除并删除 ${receipt.recordFile}；或改用声明该伴随包的交付。`,
        );
      }
    }
    const corePlans = engineeringPlan === null ? [enterprisePlan] : [enterprisePlan, engineeringPlan];
    const activePlans = [...corePlans, ...companionPlans];
    if (foundation !== null && options.maintenance && !options.dryRun) {
      relocateRetainedDesktopArchives(profile, corePlans, { allowUnrecoverable: options.reinstallWithoutRollback });
    }
    if (foundation !== null && !options.dryRun && options.reinstallWithoutRollback && !corePlans.some((plan) => plan.needsWrite)) {
      const broken = unrecoverableFoundationPlans(profile, corePlans, profileSelection(profile), foundation, { requireRetainedArchive: false });
      for (const plan of broken) {
        plan.needsWrite = true;
        plan.replacing = plan.installed;
      }
    }
    const writes = activePlans.filter((plan) => plan.needsWrite);
    const command = foundation === null || writes.length === 0 ? enterprisePlan.command
      : ['plugin', '--profile', profile.name, 'add', ...writes.map((plan) => plan.bundle.tarballPath)];
    const verifiedPackages = activePlans.filter((plan) => plan.selected !== false).map((plan) => plan.packageName);
    const companionResult = () => companionPlans.map((plan) => ({
      name: plan.packageName,
      version: plan.bundle.version,
      required: plan.bundle.required === true,
      action: plan.action,
      recordFile: plan.recordFile,
    }));
    // 安装器没有独立的「卸载套件」入口，伴随包也沿用宿主原生命令；这条说明让
    // 调用方（安装器 UI / 运维脚本）不必自己拼命令，也不新造卸载命令。
    const companionCleanup = () => (companionPlans.length === 0 ? {} : {
      companionsCleanup: `伴随包随 profile 的依赖与选择移除：退出 DSH 后执行 dsh plugin --profile ${profile.name} remove <包名>，并删除 profiles/${profile.name}/.heluo-companion-<包名>.json 回执。`,
    });
    const replacing = enterprisePlan.replacing;
    // 环境判定必须在任何插件安装动作之前完成（issue #776）；dry-run 只读演练不阻断。
    // 判定先于下面每一个计划：小原与其它扩展一样按清单声明的区域裁剪，计划要看到最终的区域（issue #993）。
    const resolvedNetworkPlan = foundation === null
      ? null
      : (options.dryRun
        ? await planNetworkZone({ profileDir: profile.dir, packageRoot: dirname(release.dir), fetchImpl, networkZone: options.networkZone, enterpriseConfig }).catch(() => ({ reason: 'failed' }))
        : await (async () => {
          reportProgress('network');
          return resolveNetworkZone({
            profileDir: profile.dir,
            packageRoot: dirname(release.dir),
            fetchImpl,
            networkZone: options.networkZone,
            dryRun: false,
            promptNetworkZone: input.promptNetworkZone,
            enterpriseConfig,
            prefetchedPlan: networkPlanPromise,
          });
        })());
    mark('zoneplan');
    // 包源（issue #1202）紧跟区域：包里带了包源而条目不可用时，与区域规则一样不让安装带着它走，演练只提示。
    let packageSourceRules = foundation === null ? null : readPackageSourceRules(dirname(release.dir), enterpriseConfig);
    if (packageSourceRules?.reason !== undefined) {
      const detail = `${ENTERPRISE_CONFIG_FILE} 的包源条目不可用（${packageSourceRules.reason}）`;
      if (!options.dryRun) {
        throw new InitError('PACKAGE_SOURCE_RULES_INVALID', `init: 员工包的${detail}，不能写入 npm 与 Python 源`, '重新取得完整未损坏的交付包后重跑。');
      }
      warnings.push(`warn: 员工包的${detail}，演练未计入包源。`);
      packageSourceRules = null;
    }
    /** `--json` 的 `packageSources`：profile 与用户级两步写入的结论合在一处。 */
    let packageSources = null;
    // profile/.npmrc 推迟到离线插件卸载、安装与小原离线装配全部完成之后再写（issue #1252）：
    // 升级旧 profile 时若提前把企业源写进 profile/.npmrc，而 profile 里已有先前沿用户 ~/.npmrc
    // 装入的依赖（如 @cli-tools/iam、@cli-tools/dop），pnpm 在 --offline 下会因新源缺少本地
    // 离线元数据报 ERR_PNPM_NO_OFFLINE_META。只在首次联网取包（工具链安装）前或成功收尾写入
    // 区域记录时落盘，演练不写。
    const ensureProfilePackageSources = (zone = resolvedNetworkPlan?.zone) => {
      if (packageSources !== null || packageSourceRules === null || options.dryRun || typeof zone !== 'string') return;
      const profileNpmrcPath = join(resolve(profile.dir), '.npmrc');
      try {
        const stat = lstatSync(profileNpmrcPath, { throwIfNoEntry: false });
        if (stat === undefined) {
          profileNpmrcSnapshot = { path: profileNpmrcPath, existed: false };
        } else if (!stat.isSymbolicLink() && stat.isFile()) {
          profileNpmrcSnapshot = { path: profileNpmrcPath, existed: true, content: readFileSync(profileNpmrcPath), mode: stat.mode & 0o777 };
        }
      } catch {
        profileNpmrcSnapshot = null;
      }
      packageSources = settlePackageSources({ stage: 'profile', zone, group: packageSourceRules.entries[zone], profileDir: profile.dir, env, home, dryRun: false, lines, warnings });
      profileNpmrcWritten = packageSources?.files?.profileNpmrc?.status === 'written';
    };
    // 小原随包走自己的装配，但适用与否是同一条规则：清单为它声明了区域，而当前区域未判定或不在其中时，
    // 这次交付按包里没有小原处理。此前已经装好的小原不动，与其它扩展一致。
    const xiaoyuanDelivery = input.desktopXiaoyuan !== undefined && foundation !== null
      && !extensionAppliesToZone(XIAOYUAN_PACKAGE, resolvedNetworkPlan, dirname(release.dir)) ? null : input.desktopXiaoyuan;
    const xiaoyuanPlan = foundation !== null && input.desktopXiaoyuan !== undefined
      ? planDesktopXiaoyuan(profile, xiaoyuanDelivery, desktopArchiveDigest, release.version)
      : null;
    const incomingExtensions = foundation === null ? new Map() : readIncomingExtensions(input.extensions, release.version);
    // 架构特例：小原邮件不走 dev/office 区域判定，而是直接按 HELUO_RELEASE_CONFIG 下发的 webmailUrl 是否可达
    // 决定是否对整个用户旅程可见；不可达时在安装期即裁除，避免写入 profile 或在任何安装/界面环节造成干扰。
    if (foundation !== null && incomingExtensions.has(MAIL_PACKAGE)) {
      const mailOrigin = readMailWebmailOrigin(dirname(release.dir), enterpriseConfig);
      const mailProbe = mailOrigin === null
        ? { reachable: false, verdict: 'config-missing' }
        : await probeMailReachability(mailOrigin, { fetchImpl: typeof mailFetchImpl === 'function' ? mailFetchImpl : fetchImpl });
      if (!mailProbe.reachable) {
        incomingExtensions.delete(MAIL_PACKAGE);
      }
    }
    const manifestDisabledExtensions = foundation === null ? new Set() : readEmployeeManifestDisabledExtensions(dirname(release.dir));
    const disabledExtensions = new Set([...incomingExtensions.keys()].filter((name) => manifestDisabledExtensions.has(name)));
    const retiredStandalone = [];
    let { standalone, inactiveStandalone } = foundation === null
      ? { standalone: [], inactiveStandalone: [] }
      : checkFoundationSelection(xiaoyuanPlan?.profileForBase ?? profile, {
        version: release.version,
        writesBase: enterprisePlan.needsWrite,
        engineeringPlan,
        incomingExtensions,
        ...(input.retireUnmatchedExtensions === true && Array.isArray(input.extensions) ? { retiredOut: retiredStandalone } : {}),
      });
    standalone = standalone.filter((name) => !disabledExtensions.has(name));
    const deliveredExtensions = [...incomingExtensions.values()].filter((ext) => {
      const installed = installedVersionOf(profile, ext.manifest.name);
      const selected = (profile.manifest.dsh?.profile?.bundles ?? []).includes(ext.manifest.name);
      // A legacy file: reference inside an replaced App no longer resolves;
      // reinstall from the verified delivery and its persistent archive.
      const depPath = archivePathFor(profile, profile.manifest.dependencies?.[ext.manifest.name]);
      const sourceMissing = depPath !== null && lstatSync(depPath, { throwIfNoEntry: false })?.isFile() !== true;
      if (disabledExtensions.has(ext.manifest.name)) return installed !== ext.version || sourceMissing;
      return installed !== ext.version || !selected || sourceMissing;
    });
    if (retiredStandalone.length > 0 && !options.dryRun) {
      retireStandaloneExtensions(profile, retiredStandalone);
      lines.push(`扩展：已停用不再随包交付的旧扩展 ${retiredStandalone.join('、')}`);
    }
    if (options.dryRun && (xiaoyuanPlan?.needsInstall || xiaoyuanPlan?.suspend)) {
      lines.push('dry-run：将核验随包小原AI助手，并按目标底座版本维护其安装和选择');
    }
    if (options.dryRun && disabledExtensions.size > 0) {
      lines.push(`dry-run：随包但安装后不启用 ${[...disabledExtensions].join('、')}`);
    }
    const mailConflictGovernance = foundation !== null && incomingExtensions.has(MAIL_PACKAGE) && !disabledExtensions.has(MAIL_PACKAGE);
    const dryRunLegacyConflicts = options.dryRun && mailConflictGovernance ? detectLegacyMailConflicts(profile) : null;
    if (dryRunLegacyConflicts && (dryRunLegacyConflicts.bundles.length > 0 || dryRunLegacyConflicts.cordisEntries.length > 0)) {
      const labels = [...new Set([...dryRunLegacyConflicts.bundles, ...dryRunLegacyConflicts.cordisEntries])];
      lines.push(`dry-run：将停用旧版冲突邮件插件 ${labels.join('、')}`);
    }
    if (foundation !== null && engineeringPlan === null && profile.manifest.dsh?.profile?.bundles?.includes(ENGINEERING_PACKAGE)) {
      verifiedPackages.push(ENGINEERING_PACKAGE);
    }
    const verify = (selected = standalone) => {
      if (!options.dryRun) reportProgress('verify');
      return verifyInstall({
        exec: cli, launch, profile, lines, packages: verifiedPackages, foundation, version: release.version, standalone: selected,
        inactiveStandalone,
        ...(foundation === null ? {} : { env }),
        ...(runtimePatch === undefined ? {} : { runtimePatch }),
      });
    };
    const completeXiaoyuan = () => completeDesktopXiaoyuan({
      profile, plan: xiaoyuanPlan, exec: cli, launch, env, lines, warnings,
      verify: () => verify([...standalone, XIAOYUAN_PACKAGE]),
    });
    const mayWaitForIam = input.deferIamDiscovery === true && foundation !== null;
    const provision = async (onCredentialWrite) => {
      if (!options.dryRun) reportProgress('provision');
      try {
        return await provisionClientSecret({ scriptExec, exec: cli, profile, release, lines, fetchImpl, onCredentialWrite, retainSecretSource, issuer: discovery });
      } catch (error) {
        if (!mayWaitForIam || !(error instanceof InitError) || error.discoveryUnavailable !== true) throw error;
        lines.push('插件已安装并核验。连接企业网络后续跑 IAM 客户端密钥预置。');
        return {
          status: 'pending-discovery',
          iamDiscovery: { code: error.code, reason: error.message, next: error.next },
        };
      }
    };

    if (plannedProfileCreate) {
      lines.push(`dry-run：profiles/${profile.name} 不存在，将执行 dsh --profile ${profile.name} --from-default-profile web --dump-config 创建模板`);
    }

    for (const plan of activePlans) {
      if (plan.companion === true) continue;
      if (!plan.needsWrite) {
        lines.push(`状态：${plan.packageName} 已安装同版本 ${plan.installed}，本次不写入`);
        if (plan.identity.identity === 'confirmed') {
          lines.push(`制品一致性：已确认——${plan.identity.detail}（摘要来自交付包，属自证）`);
        } else {
          lines.push(`制品一致性：无法确认——${plan.identity.detail}；仅版本相同不能证明是同一制品`);
          warnings.push(
            `warn: ${plan.packageName} 已安装版本与交付版本相同，但无法确认两者是同一制品；profile 里的配置可能仍来自旧包。需要确认时先 remove 再重装。`,
          );
        }
      }
    }
    for (const plan of companionPlans) {
      if (plan.action === 'installed') {
        lines.push(`伴随包：${plan.packageName} ${plan.bundle.version}${plan.bundle.required ? '（required）' : ''} 纳入本次安装，与研发套件同一次 add`);
      } else if (plan.action === 'upgraded') {
        lines.push(`伴随包：${plan.packageName} ${plan.replacing} → ${plan.bundle.version} 原位升级（--maintenance）`);
      } else if (plan.action === 'retained') {
        lines.push(`伴随包：${plan.packageName} ${plan.installed} 已安装且与交付一致，本次不写入`);
      } else if (plan.action === 'retained-version-mismatch') {
        lines.push(`伴随包：${plan.packageName} 保留已安装版本 ${plan.installed}，未安装交付版本 ${plan.bundle.version}（required=false，未提供 --maintenance）`);
      } else {
        lines.push(`伴随包：${plan.packageName} ${plan.bundle.version} 本次不安装（研发扩展保留已卸载状态）`);
      }
    }

    // 环境确定后、任何扩展写入前，按员工包清单声明的适用区域裁剪（issue #776）。
    let extensionWrites = cutExtensionsByNetworkZone(deliveredExtensions, resolvedNetworkPlan, dirname(release.dir));
    // 与底座、研发套件、小原和伴随包一样，随包扩展也放进 DSH_HOME 的持久归档区；
    // profile 依赖不能再指向会被覆盖的应用安装目录（issue #1072）。
    if (foundation !== null && extensionWrites.length > 0 && !options.dryRun) {
      const digest = desktopArchiveDigest ?? release.sha256;
      extensionWrites = extensionWrites.map((ext) => {
        const path = stageDesktopArchive(dshHome, digest, ext.component, {
          tarballPath: ext.path,
          tarballName: ext.tarballName,
          sha256: ext.sha256,
          bytes: ext.bytes,
        });
        return { ...ext, path, originalPath: ext.path };
      });
    }
    if (nativeSuite?.fromHistoricalReceipt && (xiaoyuanPlan?.needsInstall || extensionWrites.length > 0)) {
      throw new InitError('FOUNDATION_RECEIPT_UNVERIFIED', `init: ${ENGINEERING_PACKAGE} 存在旧安装回执，不能在同次写包流程中按原生重装复用`, '请先清理旧回执或提供与当前交付一致的安装证据，再执行本次维护。');
    }
    const anyWrite = activePlans.some((plan) => plan.needsWrite) || (foundation !== null && extensionWrites.length > 0);
    // 新增的扩展在 add 之后才进入 bundles；先把它纳入安装后门禁核验的集合。
    standalone = [...new Set([
      ...standalone,
      ...extensionWrites.map((ext) => ext.manifest.name).filter((name) => !disabledExtensions.has(name)
        && name !== XIAOYUAN_PACKAGE && name !== ENTRY_PACKAGE && name !== ENGINEERING_PACKAGE),
    ])];
    // 原生插件市场是官方可选组合包：默认只选择它，不安装或依赖任何 Forge 市场插件。
    // dry-run 只报告；真正写入在目标分支的安装事务里，核验与失败回滚都以它为准。
    if (options.dryRun && foundation !== null
      && !(profile.manifest.dsh?.profile?.bundles ?? []).includes(PLUGIN_MARKET_BUNDLE)) {
      lines.push(`dry-run：将默认启用 ${PLUGIN_MARKET_BUNDLE}`);
    }
    // 企业 CLI 工具链已迁移至 forgeEnterpriseBase.deps（<DSH_HOME>/runtime-deps/）统一托管，
    // 安装器不再向 profile 注入 @cli-tools/* 或探测/更新全局 npm。
    const toolchainWanted = engineering !== null && !preserveUninstalled && !preserveNative;
    const dryRunToolchain = toolchainWanted ? { toolchain: retiredToolchainResult() } : {};
    const preservedEngineeringResult = preserveUninstalled || preserveNative ? {
      engineering: {
        entry: { name: ENGINEERING_PACKAGE, version: engineering.version },
        status: preserveNative ? 'preserved-native' : 'preserved-uninstalled',
        selected: preserveNative ? nativeSuite.selected : false,
      },
    } : null;
    const nextEngineeringState = foundation === null
      ? null
      : preserveUninstalled
        ? {
          state: 'uninstalled',
          source: engState.state?.source
            ?? (originalReceipt(profile, { packageName: ENGINEERING_PACKAGE, recordFile: ENGINEERING_INSTALL_RECORD_FILE }) !== null
              ? 'managed' : 'native'),
        }
        : preserveNative
          ? { state: 'installed', source: 'native' }
          : engineeringPlan !== null
            ? { state: 'installed', source: 'managed' }
            : (suiteDeclared && engState.bytes === null
              ? {
                state: 'installed',
                source: originalReceipt(profile, { packageName: ENGINEERING_PACKAGE, recordFile: ENGINEERING_INSTALL_RECORD_FILE }) !== null
                  ? 'managed' : 'native',
              }
              : null);
    const cliOptions = employeeCliSettings(cliSettings);
    let cliFailure;
    const unavailableCli = (error) => {
      const code = cliErrorCode(error);
      const note = cliLockNote(error);
      warnings.push(`${note === '' ? '' : `${note}。`}命令行工具未启用（${code}）。请从小原 Work 的托盘菜单选择「修复命令行工具」。`);
      return { status: 'unavailable', code };
    };
    let cliWithdrawn = false;
    const withdrawCliForUpdate = async () => {
      if (cliWithdrawn) return;
      cliWithdrawn = true;
      const session = 'desktop';
      const managed = hasManagedCliTarget(profile.dir);
      if (cliOptions === undefined && !managed) return;
      try {
        const { beginCliUpdate } = await loadCliTools(cliOptions?.assetsRoot);
        releaseCliLease = beginCliUpdate({ session, profileDir: profile.dir, env, home });
      } catch (error) {
        const code = cliErrorCode(error);
        const note = cliLockNote(error);
        if (managed || hasManagedCliTarget(profile.dir)) {
          // 回显里留下锁与属主，日志才分得清「有人在用」和取锁失败的原因。
          if (note !== '') lines.push(note);
          throw code === 'IAM_CLI_REGISTRATION_BUSY'
            ? new InitError(code, '桌面会话正在安装或撤销 CLI 登记。', '等当前操作完成后重新运行安装器。')
            : new InitError(code, '无法撤销现有 CLI 登记，未修改插件。', '请检查 CLI 登记目录，或用 --unregister-cli --profile heluo-desktop 撤销登记后重试。');
        }
        if (code === 'IAM_CLI_REGISTRATION_BUSY') {
          // 该形态没有登记可撤销，租约被谁占着都不改变这次安装：登记在安装后补做，结论由那里给出。
          if (note !== '') lines.push(note);
          return;
        }
        cliFailure = unavailableCli(error);
      }
    };
    const completeCli = async () => {
      if (cliOptions === undefined) return {};
      // 延后登记（桌面壳）：先发布登记文件，PATH 暴露留给壳在工作台启动时补做。
      if (deferCli) {
        if (cliFailure === undefined) {
          try {
            const { prepareCliRegistration } = await loadCliTools(cliOptions.assetsRoot);
            if (typeof prepareCliRegistration === 'function') {
              await timed('cliprepare', () => prepareCliRegistration({
                ...cliOptions, profileDir: profile.dir, env, home, leaseHeld: releaseCliLease !== undefined,
                expectedTarballSha256: release.sha256,
              }))();
            }
          } catch {
            // 预发布失败不阻断延后标记，交由桌面壳 beginCliStartup() 在工作台启动前兜底重试并记录最终结论。
          }
        }
        return { cli: { status: 'deferred' } };
      }
      if (cliFailure !== undefined) return { cli: cliFailure };
      try {
        const registered = await repairCli({ ...cliOptions, profileDir: profile.dir, env, home, leaseHeld: releaseCliLease !== undefined, expectedTarballSha256: release.sha256 });
        if (registered.status === 'path-manual') warnings.push('命令行工具可能需要用完整路径运行。可在托盘或「帮助」菜单选择「修复命令行工具」。');
        else lines.push('命令行工具已登记。首次启动桌面应用后，新终端可查询登录状态。');
        return { cli: registered };
      } catch (error) { return { cli: unavailableCli(error) }; }
    };
    const engineeringResultOf = (identity) => (engineeringPlan === null
      ? preservedEngineeringResult ?? {}
      : {
        engineering: {
          entry: { name: ENGINEERING_PACKAGE, version: engineering.version },
          artifact: { name: engineering.tarballName, sha256: engineering.sha256, ...(identity === undefined ? {} : { identity }) },
          status: engineeringPlan.needsWrite ? 'installed' : 'already-installed',
          ...(foundation === null ? {} : { selected: engineeringPlan.selected }),
        },
      });

    const dryRunEngineering = preservedEngineeringResult ?? (engineering === null ? {} : {
      engineering: { entry: { name: ENGINEERING_PACKAGE, version: engineering.version }, status: 'dry-run' },
    });

    // 统一配置文件与区域记录一样，只在安装成功的路径上落进 profile；用户级的 npm 与 pip 配置也在此处写入。
    const networkZone = async (dryRun = false) => {
      const network = await settleNetworkZone(resolvedNetworkPlan, { profileDir: profile.dir, dryRun, lines, warnings });
      if (!dryRun) settleEnterpriseConfig({ profileDir: profile.dir, enterpriseConfig, lines });
      // 只在一个已判定的网络上写：底座按 profile 里的记录认区域，记录写不出来时包源同样不写，并回滚提前写入的 profile/.npmrc。
      if (packageSourceRules !== null && typeof network?.zone === 'string') {
        const zone = network.zone;
        const group = packageSourceRules.entries[zone];
        if (!dryRun) ensureProfilePackageSources(zone);
        // 演练里 profile 的 .npmrc 与其余几处一样只是报告；真安装里已在首次联网取包前或上面落盘。
        const settled = [
          settlePackageSources({ stage: 'user', zone, group, env, home, dryRun, lines, warnings }),
          ...(dryRun ? [settlePackageSources({ stage: 'profile', zone, group, profileDir: profile.dir, env, home, dryRun, lines, warnings })] : []),
        ];
        packageSources = { ...settled[0], files: { ...packageSources?.files, ...Object.assign({}, ...settled.map((stage) => stage.files)) } };
        if (!dryRun) {
          profileNpmrcSnapshot = null;
          profileNpmrcWritten = false;
        }
      } else if (!dryRun && packageSourceRules !== null) {
        if (profileNpmrcWritten && profileNpmrcSnapshot !== null) {
          try {
            if (profileNpmrcSnapshot.existed) {
              writeConfigFile(profileNpmrcSnapshot.path, profileNpmrcSnapshot.content);
              chmodSync(profileNpmrcSnapshot.path, profileNpmrcSnapshot.mode);
            } else {
              rmSync(profileNpmrcSnapshot.path, { force: true });
            }
          } catch {
            // 回滚失败不掩盖原有网络区域记录失败。
          }
        }
        profileNpmrcSnapshot = null;
        profileNpmrcWritten = false;
        packageSources = null;
      }
      return network;
    };

    if (!anyWrite) {
      if (options.dryRun) {
        lines.push('dry-run：未执行安装，未写入 profile');
        if (release.secret !== null) lines.push('dry-run：安装完成后会把交付目录内的 IAM 客户端密钥写入本机凭据库，并删除该密钥文件');
        pendingSecrets();
        if (enterpriseConfig !== null) lines.push('dry-run：安装完成后会把包内的统一配置文件复制到 profile 根目录');
        lines.push(...verificationPoints(profile, verifiedPackages, foundation));
        const network = await networkZone(true);
        return {
          code: 0,
          lines,
          warnings,
          result: { ...base, status: 'dry-run', command, verified: null, companions: companionResult(), ...companionCleanup(), ...dryRunEngineering, ...dryRunToolchain, ...(network === null ? {} : { networkZone: network }), ...(packageSources === null ? {} : { packageSources }) },
        };
      }
      if (foundation !== null) {
        const current = profileSelection(profile);
        for (const plan of activePlans) {
          // 保留旧版的伴随包（required=false）不是本次交付的制品，不能按交付摘要判它失败。
          if (plan.unverified === true) continue;
          verifyRetainedPackage(profile, plan, current, foundation);
        }
      }
      saveDesktopXiaoyuanSelection(xiaoyuanPlan);
      if (xiaoyuanPlan?.suspend) setDesktopXiaoyuanSelection(profile, -1);
      prefetchDiscovery();
      if (foundation !== null && extensionWrites.length > 0) {
        reportProgress('install');
        const extResult = await isolated((isolatedEnv) =>
          runStep(cli, launch, ['plugin', '--profile', profile.name, 'add', ...extensionWrites.map((ext) => ext.path), '--offline', '--ignore-scripts'], INSTALL_TIMEOUT_MS, 'INSTALL_FAILED', { env: isolatedEnv }));
        if (extResult.code !== 0) {
          throw packageFailureError('附带扩展安装失败', extResult, {
            next: '停止目标 DSH，并检查宿主包管理日志后重试。',
            registryConfig: await isolated.registryConfig(),
          });
        }
        lines.push(`扩展：已同批安装 ${extensionWrites.length} 个附带扩展`);
      }
      if (foundation !== null && extensionWrites.length > 0) {
        selectExtensionBundles(profile, new Set(extensionWrites.map((ext) => ext.manifest.name).filter((name) => !disabledExtensions.has(name))));
      }
      if (disabledExtensions.size > 0) {
        deselectExtensionBundles(profile, disabledExtensions);
        verifyDisabledExtensionsDeselected(profile, disabledExtensions);
        lines.push(`扩展：随包但未启用 ${[...disabledExtensions].join('、')}`);
      }
      const noWriteBefore = profileSelection(profile);
      const noWriteLegacyRollback = mailConflictGovernance && noWriteBefore.bundles.includes(MAIL_PACKAGE)
        ? disableLegacyMailConflicts(profile, { lines })
        : null;
      if (foundation !== null && verifiedPackages.includes(ENGINEERING_PACKAGE)) {
        // 套件可能是此前用 dsh plugin add 原生装入的，没有成员链接；不补钉定，
        // 下面的核验会按设计拒绝就绪。这里只补链接，不补回执。
        const pinStep = async (args, failureCode) => {
          const result = await isolated((isolatedEnv) =>
            runStep(cli, launch, args, INSTALL_TIMEOUT_MS, failureCode, { env: isolatedEnv }));
          if (result.code !== 0 && pnpmErrorCode(result) === NO_OFFLINE_META_CODE) {
            const action = args[3] === 'install' ? '钉定研发套件成员失败' : args[3] === 'remove' ? 'dsh plugin remove 失败' : 'dsh plugin add 失败';
            throw offlineMetaError(action, result, await isolated.registryConfig());
          }
          return result;
        };
        await pinSuiteMembers({ packageStep: pinStep, profile, lines });
      }
      let verification;
      try {
        verification = await timed('verify', verify)();
      } catch (verifyError) {
        if (noWriteLegacyRollback) {
          try {
            restoreDeselectedExtensionBundles(profile, noWriteLegacyRollback.deselectedBundles, noWriteBefore);
            restoreLegacyMailConflicts(noWriteLegacyRollback);
          } catch {
            // Preserve the original verification error.
          }
        }
        throw verifyError;
      }
      let secret;
      let credentialWriteStarted = false;
      try {
        secret = await timed('provision', provision)(() => { credentialWriteStarted = true; });
      } catch (error) {
        if (foundation === null || !credentialWriteStarted) throw error;
        const refusal = error instanceof InitError ? error : new InitError('IAM_CLIENT_AUTH_UNVERIFIED', 'init: 无法确认 IAM 客户端凭据是否已入库');
        refusal.rollback = { status: 'unconfirmed', credentials: 'unconfirmed' };
        refusal.next = `安装记录未改动；凭据状态未确认。请管理员核对凭据及交付文件，核对前不要移除维护锁 ${basename(foundationLockPath(profile))} 或启动该 profile。`;
        throw refusal;
      }
      const xiaoyuan = await completeXiaoyuan();
      mark('xiaoyuan');
      // 工具链已迁移至 runtime-deps：安装器不再向 profile 注入 @cli-tools/*。
      // profile/.npmrc 仍按 issue #1252 推迟到离线插件与小原装配完成之后，在成功收尾写入区域记录时落盘。
      if (toolchainWanted) {
        toolchain = retiredToolchainResult();
      }
      if (nextEngineeringState !== null) writeEngineeringState(profile, nextEngineeringState);
      const waitingForIam = secret.status === 'pending-discovery';
      const registration = waitingForIam ? {} : await completeCli();
      if (!waitingForIam && !deferCli) mark('cli');
      // 同版本维护的全部核验与写入已成功：先提交新增的市场选择，再落盘区域记录与用户级包源，
      // 确保任何末期失败都能回滚 profile/.npmrc 且不在终端留下用户级包源配置。
      if (foundation !== null && enablePluginMarketBundle(profile)) {
        lines.push(`插件市场：已默认启用 ${PLUGIN_MARKET_BUNDLE}`);
      }
      const network = await networkZone();
      mark('zone');
      lines.push('mounted=unknown（运行期挂载不在本脚本断言；启动宿主后在「设置 → 插件」确认）');
      if (!waitingForIam) lines.push(nextStepLine());
      mark('finish');
      return {
        code: 0,
        lines,
        warnings,
        result: {
          ...base,
          status: 'already-installed',
          command,
          verified: verification.verified,
          ...(verification.credentialStoreUsesDefaults === true ? { credentialStoreUsesDefaults: true } : {}),
          ...(foundation === null ? {} : { forgeEnterprise: foundation }),
          clientSecret: secret.status,
          ...(secret.secrets === undefined ? {} : { secrets: secret.secrets }),
          ...(waitingForIam ? { iamDiscovery: secret.iamDiscovery } : {}),
          ...registration,
          artifact: { ...artifact, identity: enterprisePlan.identity.identity },
          ...(secret.scopeDigest === undefined ? {} : { clientSecretScopeDigest: secret.scopeDigest }),
          companions: companionResult(),
          ...companionCleanup(),
          ...engineeringResultOf(engineeringPlan?.identity?.identity),
          ...xiaoyuan,
          ...(toolchain === null ? {} : { toolchain }),
          ...soFar(),
          ...(network === null ? {} : { networkZone: network }), ...(packageSources === null ? {} : { packageSources }),
        },
      };
    }

    for (const plan of activePlans) {
      if (!plan.needsWrite) continue;
      if (plan.replacing !== null) {
        if (foundation !== null) {
          lines.push(`状态：${plan.packageName} ${plan.replacing} → ${plan.bundle.version}，需要停宿主并以 --maintenance 核验旧归档后原位替换`);
        } else {
          lines.push(`状态：${plan.packageName} 已安装 ${plan.replacing}，与交付版本 ${plan.bundle.version} 不同，先卸载再安装`);
          lines.push(`卸载：dsh ${plan.removeCommand.join(' ')}`);
        }
      }
    }
    // store 预检（--pnpm-store）：这里只做只读比对并把结论带进回显；据此采取的动作写在
    // 演练的计划里，在真实执行里发生在首个包操作之前（见 dry-run 之后）。
    const preflight = storePreflight(profile, options);
    if (preflight !== null) {
      lines.push(PNPM_STORE_LINE);
      if (preflight.verdict === 'consistent') {
        lines.push(`store 预检：profile「${profile.name}」记录的 store 与本次将用的一致（${preflight.recorded}）`);
      } else if (preflight.verdict === 'absent') {
        lines.push(`store 预检：profiles/${profile.name}/node_modules 未记录 store（全新或已清空），无需处理`);
      } else {
        lines.push(`store 预检：profile「${profile.name}」的 node_modules 由另一个 pnpm store 装入（记录的 store：${preflight.recorded}；本次将用：${preflight.providedLabel}）`);
      }
    }
    if (foundation !== null) lines.push(`命令：dsh ${command.join(' ')}`);
    else for (const plan of writes) lines.push(`命令：dsh ${plan.command.join(' ')}`);
    if (options.dryRun) {
      const anyReplace = activePlans.some((plan) => plan.needsWrite && plan.replacing !== null);
      lines.push(anyReplace && foundation === null ? 'dry-run：未执行卸载与安装，未写入 profile' : 'dry-run：未执行安装，未写入 profile');
      if (options.pnpmFromHost) lines.push(PNPM_FROM_HOST_LINE);
      if (foundation === null && options.reinstallOnStoreMismatch) lines.push(REINSTALL_LINE);
      if (preflight?.verdict === 'mismatch') {
        lines.push(foundation !== null
          ? 'dry-run：受管安装发现 store 不一致，将以 PROFILE_STORE_MISMATCH 停止且不清空 node_modules'
          : options.reinstallOnStoreMismatch
            ? `dry-run：store 不一致，将先清空 profiles/${profile.name}/node_modules 再执行包操作`
            : 'dry-run：store 不一致且未获修复授权，将以 PROFILE_STORE_MISMATCH 停止且不改动 profile');
      }
      if (release.secret !== null) lines.push('dry-run：安装完成后会把交付目录内的 IAM 客户端密钥写入本机凭据库，并删除该密钥文件');
      pendingSecrets();
      if (enterpriseConfig !== null) lines.push('dry-run：安装完成后会把包内的统一配置文件复制到 profile 根目录');
      lines.push(...verificationPoints(profile, verifiedPackages, foundation));
      const network = await networkZone(true);
      return {
        code: 0,
        lines,
        warnings,
        result: {
          ...base,
          status: 'dry-run',
          command,
          ...(replacing === null ? {} : { previousVersion: replacing }),
          verified: null,
          companions: companionResult(),
          ...companionCleanup(),
          ...dryRunEngineering,
          ...dryRunToolchain,
          ...(network === null ? {} : { networkZone: network }), ...(packageSources === null ? {} : { packageSources }),
        },
      };
    }

    if (foundation !== null) {
      if (activePlans.some((plan) => plan.replacing !== null) && !options.maintenance) {
        throw new InitError('MAINTENANCE_REQUIRED', 'init: 替换已有企业底座或研发套件需要停宿主维护', '退出占用目标 profile 的 DSH 后，管理员用原命令加 --maintenance 重试。');
      }
      const readDump = async () => {
        const result = await runStep(cli, launch, ['--profile', profile.name, '--dump-config'], VERIFY_TIMEOUT_MS, 'VERIFY_FAILED', { env });
        if (result.code !== 0) throw verifyFailure('无法在写入前读取目标 profile 的有效配置');
        return result.stdout;
      };
      let before = profileSelection(profile);
      const unrecoverable = options.reinstallWithoutRollback
        ? unrecoverableFoundationPlans(profile, corePlans, before, foundation, { requireRetainedArchive: true })
        : [];
      const reuseInitialDump = initialProfileDump !== null
        && !xiaoyuanPlan?.suspend
        && unrecoverable.length === 0
        && retiredStandalone.length === 0;
      let preflightDumpPromise = null;
      if (!xiaoyuanPlan?.suspend && !reuseInitialDump) {
        preflightDumpPromise = readDump();
        void preflightDumpPromise.catch(() => {});
      }
      try {
        if (unrecoverable.length === 0) {
          prepareRecovery(profile, activePlans, before);
          for (const plan of activePlans) {
            if (plan.unverified === true) continue;
            if (!plan.needsWrite) verifyRetainedPackage(profile, plan, before, foundation, { requireArchive: true });
          }
        }
      } catch (error) {
        if (preflightDumpPromise !== null) await preflightDumpPromise.catch(() => {});
        throw error;
      }
      let oldDump = xiaoyuanPlan?.suspend ? null : (reuseInitialDump ? initialProfileDump : await preflightDumpPromise);
      if (oldDump !== null) mark('before');
      if (options.pnpmFromHost) lines.push(PNPM_FROM_HOST_LINE);
      const storeFailure = () => new InitError('PROFILE_STORE_MISMATCH', 'init: 受管安装的目标 profile 使用另一 pnpm store；未清理 node_modules', '退出目标宿主后使用创建该 profile 的 pnpm/store，或由管理员先核验并修复 profile。');
      if (preflight?.verdict === 'mismatch') throw storeFailure();
      const packageStep = async (args, failureCode) => {
        const result = await isolated((isolatedEnv) =>
          runStep(cli, launch, args, INSTALL_TIMEOUT_MS, failureCode, { env: isolatedEnv }));
        if (result.code !== 0) {
          const code = pnpmErrorCode(result);
          if (code === NO_OFFLINE_META_CODE) {
            const action = args[3] === 'install' ? '钉定研发套件成员失败' : args[3] === 'remove' ? 'dsh plugin remove 失败' : 'dsh plugin add 失败';
            throw offlineMetaError(action, result, await isolated.registryConfig());
          }
          if (code === STORE_MISMATCH_CODE) throw storeFailure();
        }
        return result;
      };
      saveDesktopXiaoyuanSelection(xiaoyuanPlan);
      // Preserve the old target on failed preflight; no package write (including
      // rollback) may start until the previous registration has been withdrawn.
      await withdrawCliForUpdate();
      let profileChangedBeforeWrite = false;
      if (unrecoverable.length > 0) {
        await resetUnrecoverableFoundationPackages({ profile, plans: unrecoverable, packageStep, lines, warnings });
        before = profileSelection(profile);
        profileChangedBeforeWrite = true;
      }
      const recovery = prepareRecovery(profile, activePlans, before);
      let extensionRecoveryPlan = prepareExtensionRecovery(
        profile, before, new Set(recovery.map(({ plan }) => plan.packageName)),
        { allowUnrecoverable: options.reinstallWithoutRollback },
      );
      if (extensionRecoveryPlan.unrecoverable.length > 0) {
        await resetUnrecoverableFoundationPackages({
          profile, plans: extensionRecoveryPlan.unrecoverable, packageStep, lines, warnings,
        });
        before = profileSelection(profile);
        extensionRecoveryPlan = prepareExtensionRecovery(
          profile, before, new Set(recovery.map(({ plan }) => plan.packageName)),
        );
        profileChangedBeforeWrite = true;
      }
      if (profileChangedBeforeWrite) oldDump = null;
      const extensionRecovery = extensionRecoveryPlan.items;
      for (const plan of activePlans) {
        if (plan.unverified === true) continue;
        if (!plan.needsWrite) verifyRetainedPackage(profile, plan, before, foundation, { requireArchive: true });
      }
      if (xiaoyuanPlan?.suspend) setDesktopXiaoyuanSelection(profile, -1);
      const rollbackSelection = xiaoyuanPlan?.suspend ? profileSelection(profile) : before;
      const rollbackDump = oldDump ?? await readDump();
      if (oldDump === null) mark('before');
      const priorXiaoyuanSpec = rollbackSelection.dependencies[XIAOYUAN_PACKAGE];
      const oldXiaoyuanPath = priorXiaoyuanSpec === undefined ? null : archivePathFor(profile, priorXiaoyuanSpec);
      const oldXiaoyuanRecord = priorXiaoyuanSpec === undefined ? null : readInstallRecord(profile, XIAOYUAN_PACKAGE, XIAOYUAN_INSTALL_RECORD);
      const canMergeXiaoyuan = xiaoyuanPlan?.needsInstall === true
        && xiaoyuanPlan.code === undefined
        && xiaoyuanPlan.bundle !== null
        && (priorXiaoyuanSpec === undefined || (oldXiaoyuanRecord !== null && oldXiaoyuanPath !== null && existsSync(oldXiaoyuanPath)));
      if (canMergeXiaoyuan) {
        try {
          xiaoyuanPlan.stagedBundle = {
            ...xiaoyuanPlan.bundle,
            tarballPath: stageDesktopArchive(profile.dshHome, xiaoyuanPlan.digest, 'xiaoyuan-plugin', xiaoyuanPlan.bundle),
          };
          if (priorXiaoyuanSpec !== undefined) {
            xiaoyuanPlan.rollbackSource = { path: oldXiaoyuanPath, record: oldXiaoyuanRecord };
          }
        } catch (error) {
          if (!(error instanceof InitError) && typeof error?.code !== 'string') throw error;
          xiaoyuanPlan.code = 'XIAOYUAN_INSTALL_UNVERIFIED';
        }
      }
      prefetchDiscovery();
      mark('prepare');
      reportProgress('install');
      const autoCompanionDeclarations = engineering === null
        ? []
        : companionDeclarationsOf(engineering.packageManifest).filter((item) => item.range === true);
      let autoCompanionOutcome = null;
      // 首次安装研发套件时仅离线登记待安装伴随包，不阻断安装与启动；
      // 真正联网安装由宿主启动后通过 PluginManager 在后台异步执行。dry-run/升级路径不登记。
      const installFirstInstallCompanions = async () => {
        if (
          engineering === null
          || engineeringPlan?.needsWrite !== true
          || engineeringPlan.installed !== null
          || autoCompanionDeclarations.length === 0
        ) return;
        try {
          const records = await autoInstallRangeCompanions({
            profile,
            declarations: autoCompanionDeclarations,
          });
          autoCompanionOutcome = records;
          for (const record of records) {
            if (record.status === 'pending') {
              lines.push(`伴随包：${record.package}（兼容范围 ${record.range}）已登记，将在宿主启动后后台异步安装`);
            } else if (record.status === 'failed') {
              warnings.push(`warn: 可选伴随包 ${record.package} 待安装状态登记失败（${record.error?.code ?? 'state-write-failed'}），研发套件不受影响；可在「设置 → 企业研发工具」手动安装。`);
            }
          }
        } catch {
          autoCompanionOutcome = autoCompanionDeclarations.map((declaration) => ({
            package: declaration.name,
            range: declaration.version,
            status: 'failed',
            error: autoCompanionError('state-write-failed', '', true),
            retryable: true,
          }));
          for (const declaration of autoCompanionDeclarations) {
            warnings.push(`warn: 可选伴随包 ${declaration.name} 待安装状态登记失败（state-write-failed），研发套件不受影响；可在「设置 → 企业研发工具」手动安装。`);
          }
        }
      };
      const installed = await installFoundation({
        activePlans, recovery, extensionRecovery, extensionWrites, xiaoyuanPlan, standalone, disabledExtensions, mailConflictGovernance, packageStep: timed('install', packageStep), profile, before: rollbackSelection,
        verify: timed('verify', verify), readDump, oldDump: rollbackDump, provision: timed('provision', provision), foundation, lines,
        nextEngineeringState,
      });
      const xiaoyuan = await completeXiaoyuan();
      mark('xiaoyuan');
      // 离线插件与小原装配完成后再确认工具链状态；profile/.npmrc 由成功收尾写入区域记录时落盘（issue #1252）。
      if (toolchainWanted) {
        toolchain = retiredToolchainResult();
      }
      if (nextEngineeringState !== null) writeEngineeringState(profile, nextEngineeringState);
      await installFirstInstallCompanions();
      const waitingForIam = installed.secret.status === 'pending-discovery';
      const registration = waitingForIam ? {} : await completeCli();
      if (!waitingForIam && !deferCli) mark('cli');
      // 用户级包源写入与 profile/.npmrc 快照释放排在所有可失败步骤之后。
      const network = await networkZone();
      mark('zone');
      lines.push('mounted=unknown（运行期挂载不在本脚本断言；启动宿主后在「设置 → 插件」确认）');
      if (!waitingForIam) lines.push(nextStepLine());
      mark('finish');
      return {
        code: 0, lines, warnings,
        result: {
          ...base,
          status: enterprisePlan.needsWrite ? 'installed' : 'already-installed',
          command,
          ...(replacing === null ? {} : { previousVersion: replacing }),
          verified: installed.verification.verified,
          ...(installed.verification.credentialStoreUsesDefaults === true ? { credentialStoreUsesDefaults: true } : {}),
          forgeEnterprise: foundation,
          clientSecret: installed.secret.status,
          ...(installed.secret.secrets === undefined ? {} : { secrets: installed.secret.secrets }),
          ...(waitingForIam ? { iamDiscovery: installed.secret.iamDiscovery } : {}),
          ...registration,
          artifact: { ...artifact, identity: installed.identities.get(ENTRY_PACKAGE).identity },
          ...(installed.secret.scopeDigest === undefined ? {} : { clientSecretScopeDigest: installed.secret.scopeDigest }),
          companions: companionResult(),
          ...companionCleanup(),
          ...(autoCompanionOutcome === null ? {} : { autoCompanions: autoCompanionOutcome }),
          ...engineeringResultOf(installed.identities.get(ENGINEERING_PACKAGE)?.identity),
          ...xiaoyuan,
          ...(toolchain === null ? {} : { toolchain }),
          ...soFar(),
          ...(network === null ? {} : { networkZone: network }), ...(packageSources === null ? {} : { packageSources }),
        },
      };
    }

    // 宿主自带 pnpm 时（企业版桌面壳把随包的那一份经宿主参数交给 dsh），既不在 PATH 找 pnpm，
    // 也不补装：宿主的每次包操作都用自己的 pnpm，员工机器上有没有装都不影响安装。
    const pnpm = options.pnpmFromHost ? { env, dir: null } : await ensurePnpm({ exec: cli, env, platform: process.platform, lines });
    if (options.pnpmFromHost) lines.push(PNPM_FROM_HOST_LINE);
    if (options.reinstallOnStoreMismatch) lines.push(REINSTALL_LINE);
    // 包操作遇到 pnpm 的 store 不一致（node_modules 由另一个 pnpm 的 store 链接）时：调用方
    // 声明拥有该 profile，就清空 node_modules 重试一次；否则带着原因停下，不动 profile。
    // 整次初始化只修复一次：修复之后仍不一致，说明两次包操作解析出了不同的 store。
    let storeRepaired = false;
    // 预检发现不一致：未获修复授权，就在改动 profile 之前停下；已获授权，就先清空再执行
    // 卸载与安装——「先删后装」的两侧因此都是确认过健康的操作。反应式自愈保留：预检漏报
    // （比对误判一致）时，包操作撞上的仍是同一条修复路径，只是晚一步。
    if (preflight?.verdict === 'mismatch' && !options.reinstallOnStoreMismatch) {
      throw new InitError(
        'PROFILE_STORE_MISMATCH',
        `init: store 预检：profile「${profile.name}」的 node_modules 由另一个 pnpm store 装入（记录的 store：${preflight.recorded}；本次将用：${preflight.providedLabel}），未获修复授权，未改动 profile`,
        `退出占用该 profile 的 DSH 进程，删除 profiles/${profile.name}/node_modules 后重跑；该 profile 里其他来源的插件须仍能重新获取。`,
      );
    }
    await withdrawCliForUpdate();
    if (preflight?.verdict === 'mismatch') {
      storeRepaired = true;
      lines.push(`store 预检：先清空 profiles/${profile.name}/node_modules（--reinstall-on-store-mismatch）`);
      lines.push(resetProfileNodeModules(profile.dir) === 'removed'
        ? `已清空 profiles/${profile.name}/node_modules`
        : `profiles/${profile.name}/node_modules 已不存在`);
      warnings.push(`warn: store 预检发现不一致，已按 --reinstall-on-store-mismatch 先行清空 profiles/${profile.name}/node_modules；该 profile 里不由本次交付装入的插件需要重新安装。`);
    }
    const mismatch = (args, detail, next) => new InitError('PROFILE_STORE_MISMATCH', `init: dsh plugin ${args[3]} 失败：${detail}`, next);
    const packageStep = async (args, failureCode) => {
      const run = () => runStep(cli, launch, args, INSTALL_TIMEOUT_MS, failureCode, { env: pnpm.env });
      let result = await run();
      if (result.code === 0 || pnpmErrorCode(result) !== STORE_MISMATCH_CODE) return result;
      const recorded = recordedStoreDirectory(profile.dir);
      const linked = recorded === null ? '' : `（记录的 store：${recorded}）`;
      if (!options.reinstallOnStoreMismatch) {
        throw mismatch(
          args,
          `profile「${profile.name}」的 node_modules 由另一个 pnpm store 装入${linked}，本次使用的 pnpm 不能在它上面继续安装`,
          `退出占用该 profile 的 DSH 进程，删除 ${join('profiles', profile.name, 'node_modules')} 后重跑；该 profile 里其他来源的插件须仍能重新获取。`,
        );
      }
      const environment = '连续两次包操作解析出不同的 store，属该机器的 pnpm 环境问题；请管理员核对该机器的 pnpm 配置（store-dir、PNPM_HOME）后重试。';
      if (storeRepaired) {
        throw mismatch(args, `本次初始化已清空过 profiles/${profile.name}/node_modules，这一步 pnpm 仍报 store 不一致${linked}`, environment);
      }
      storeRepaired = true;
      lines.push(`store 不一致：profile「${profile.name}」的 node_modules 由另一个 pnpm store 装入${linked}，清空后重试本步`);
      lines.push(resetProfileNodeModules(profile.dir) === 'removed'
        ? `已清空 profiles/${profile.name}/node_modules`
        : `profiles/${profile.name}/node_modules 已不存在`);
      warnings.push(`warn: 已按 --reinstall-on-store-mismatch 清空 profiles/${profile.name}/node_modules 并重试；该 profile 里不由本次交付装入的插件需要重新安装。`);
      result = await run();
      if (result.code !== 0 && pnpmErrorCode(result) === STORE_MISMATCH_CODE) {
        throw mismatch(args, `清空 profiles/${profile.name}/node_modules 重试后 pnpm 仍报 store 不一致${linked}`, environment);
      }
      return result;
    };
    const identities = new Map();
    prefetchDiscovery();
    for (const plan of activePlans) {
      if (!plan.needsWrite) {
        identities.set(plan.packageName, plan.identity);
        continue;
      }
      if (plan.replacing !== null) {
        const removal = await packageStep(plan.removeCommand, 'UNINSTALL_FAILED');
        if (removal.code !== 0) {
          const reason = reasonTail(removal);
          const code = pnpmErrorCode(removal);
          throw new InitError(
            'UNINSTALL_FAILED',
            `init: dsh plugin remove 失败（退出码 ${removal.code}）${code === null ? '' : `：${code}`}${reason === '' ? '' : `：${reason}`}`,
            `旧版本 ${plan.replacing} 仍在或状态未知，本次未执行安装。确认没有 DSH 进程占用 profile「${profile.name}」后重跑本脚本；需要人工处理时先执行 dsh plugin --profile ${profile.name} remove ${plan.packageName}。`,
          );
        }
        lines.push(`卸载：dsh 退出码 0（${plan.packageName} 旧版本 ${plan.replacing} 已移除）`);
      }
      const install = await packageStep(plan.command, 'INSTALL_FAILED');
      if (install.code !== 0) {
        const reason = reasonTail(install);
        const code = pnpmErrorCode(install);
        throw new InitError(
          'INSTALL_FAILED',
          `init: dsh plugin add 失败（退出码 ${install.code}）${code === null ? '' : `：${code}`}${reason === '' ? '' : `：${reason}`}`,
          plan.replacing === null
            ? `检查上面的命令输出与 profile 占用情况后重跑；回滚用 dsh plugin --profile ${profile.name} remove ${plan.packageName}。`
            : `旧版本 ${plan.replacing} 已卸载，本次安装未完成，profile 当前不含 ${plan.packageName}。排除原因后重跑本脚本会重新安装；需要回到旧版本时用旧交付包重跑本脚本。`,
        );
      }
      lines.push(`安装：dsh 退出码 0（${plan.packageName}）`);
      const record = writeInstallRecord(profile, plan.bundle, plan.packageName, plan.recordFile);
      // 证据没写成，「装进去的是不是这份交付」就没有可回查的依据，结论必须跟着降级：
      // 否则告警说「没留证据」、JSON 却说 confirmed，调用方会把没核对过的安装当成已核对。
      const identity = record === null
        ? {
          identity: 'unconfirmed',
          detail: `安装已完成，但未能留存安装时刻的制品证据（读不到已安装目录或写入失败），无法核对装进去的是不是本次交付`,
        }
        : { identity: 'confirmed', detail: `安装时刻记录与已安装内容一致（tgz 摘要 ${record.tarballSha256.slice(0, 12)}…）` };
      if (record === null) {
        warnings.push(`warn: ${plan.packageName} 安装后未能留存制品证据（读不到已安装目录或写入失败）；下次同版本重跑只能报「无法确认」。`);
      } else {
        lines.push(`制品证据：已记录 ${plan.packageName} 的 tgz 摘要与已安装目录摘要（profiles/${profile.name}/${plan.recordFile}，自证）`);
      }
      identities.set(plan.packageName, identity);
    }
    const identity = identities.get(ENTRY_PACKAGE);
    if (verifiedPackages.includes(ENGINEERING_PACKAGE)) {
      await pinSuiteMembers({ packageStep, profile, lines });
    } else if (!options.dryRun && !Object.hasOwn(profileSelection(profile).dependencies, ENGINEERING_PACKAGE)) {
      // 套件已被移除时，成员链接指向不存在的目录；留着会让 profile 的后续安装失败。
      dropSuiteMemberLinks(profile);
    }
    const verification = await verifyInstall({ exec: cli, launch, profile, lines, packages: verifiedPackages });
    mark('verify');
    if (toolchainWanted) {
      toolchain = retiredToolchainResult();
    }
    const secret = await provisionClientSecret({ scriptExec, exec: cli, profile, release, lines, fetchImpl, issuer: discovery });
    mark('provision');
    settleEnterpriseConfig({ profileDir: profile.dir, enterpriseConfig, lines });
    const registration = await completeCli();
    if (!deferCli) mark('cli');
    lines.push('mounted=unknown（运行期挂载不在本脚本断言；启动宿主后在「设置 → 插件」确认）');
    lines.push(nextStepLine());
    return {
      code: 0,
      lines,
      warnings,
      result: {
        ...base,
        status: enterprisePlan.needsWrite ? 'installed' : 'already-installed',
        command,
        ...(replacing === null ? {} : { previousVersion: replacing }),
        verified: verification.verified,
        clientSecret: secret.status,
        ...(secret.secrets === undefined ? {} : { secrets: secret.secrets }),
        ...registration,
        artifact: { ...artifact, identity: identity.identity, detail: identity.detail },
        ...(secret.scopeDigest === undefined ? {} : { clientSecretScopeDigest: secret.scopeDigest }),
        companions: companionResult(),
        ...companionCleanup(),
        ...engineeringResultOf(identities.get(ENGINEERING_PACKAGE)?.identity),
        ...(toolchain === null ? {} : { toolchain }),
        ...soFar(),
      },
    };
  } catch (error) {
    if (profileNpmrcWritten && profileNpmrcSnapshot !== null) {
      try {
        if (profileNpmrcSnapshot.existed) {
          writeConfigFile(profileNpmrcSnapshot.path, profileNpmrcSnapshot.content);
          chmodSync(profileNpmrcSnapshot.path, profileNpmrcSnapshot.mode);
        } else {
          rmSync(profileNpmrcSnapshot.path, { force: true });
        }
      } catch {
        // 回滚失败不掩盖原始安装错误。
      }
    }
    const known = error instanceof InitError
      ? error
      : new InitError(
        'UNEXPECTED',
        `init: 未预期的失败（${typeof error?.code === 'string' ? error.code : error?.message ?? 'UNKNOWN'}）`,
        '检查上述原因后重跑；需要时用 --dry-run 查看将执行的命令。',
      );
    retainRecoveryLock = known.rollback?.status === 'unconfirmed';
    failureCode = known.code;
    const failure = { ok: false, error: {
      code: known.code,
      message: known.message,
      ...(known.reason === undefined ? {} : { reason: known.reason }),
      next: known.next,
    },
      ...(known.networkZone === undefined ? {} : { networkZone: known.networkZone }),
      ...(known.rollback === undefined ? {} : { rollback: known.rollback }),
      ...(known.backup === undefined ? {} : { backup: known.backup }),
      ...(toolchain === null ? {} : { toolchain }),
      ...soFar() };
    // 走到失败为止的回显，按顺序留给读结论的调用方（桌面壳据此写日志）；命令行直接运行时照旧不打印它们。
    const progress = [...lines];
    if (requestedJson) {
      return { code: 1, lines: [], warnings, result: failure, progress };
    }
    return { code: 1, lines: [`失败：${known.code}`, known.message, `下一步：${known.next}`], warnings: [], result: failure, progress };
  } finally {
    try { releaseCliLease?.(); } finally {
      releaseLock?.({ retainRecovery: retainRecoveryLock, code: failureCode });
    }
  }
}

async function promptTerminalNetworkZone({ probes }) {
  const detail = NETWORK_ZONE_IDS.map((id) => `${id}=${probes[id]}`).join('，');
  process.stdout.write(`无法自动判定当前网络区域（${detail}）。请选择当前所在网络环境：\n  1) 办公网 (office)\n  2) 开发测试网 (dev)\n`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question('请输入选项 (1/2，或 office/dev，直接回车取消): ')).trim().toLowerCase();
    if (answer === '1' || answer === 'office') return 'office';
    if (answer === '2' || answer === 'dev') return 'dev';
    return null;
  } catch {
    return null;
  } finally {
    rl.close();
  }
}

/**
 * CLI 入口：`--json` 只输出结构化结论，其余情况逐行输出回显；返回进程退出码。
 */
export async function main(argv = [], env = process.env) {
  const interactive = !argv.includes('--json') && Boolean(process.stdin?.isTTY) && Boolean(process.stdout?.isTTY);
  const outcome = await runInit({
    argv,
    env,
    home: homedir(),
    ...(interactive ? { promptNetworkZone: promptTerminalNetworkZone } : {}),
  });
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(outcome.result)}\n`);
  } else {
    for (const line of outcome.lines) process.stdout.write(`${line}\n`);
    for (const warning of outcome.warnings) process.stderr.write(`${warning}\n`);
  }
  return outcome.code;
}

function isEntryPoint() {
  if (process.argv[1] === undefined) return false;
  try {
    // macOS puts /tmp behind /private/tmp: a symlinked or aliased invocation
    // must still run, instead of silently doing nothing.
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      process.stderr.write(`init: ${error?.message ?? 'UNKNOWN'}\n`);
      process.exitCode = 1;
    },
  );
}
