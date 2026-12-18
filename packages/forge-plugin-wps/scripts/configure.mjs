#!/usr/bin/env node
/**
 * 把环境值注入**打包产物的副本**，让"装完就能用"，同时不弄脏源码树。
 *
 * 为什么改成构建期注入：
 *   本插件的补丁层（`cordis.patch.yml`）随包分发，宿主在装配时装它。它的 `config:`
 *   就是这条 entry 的默认值，profile 的补丁层在此之后应用、可以按 `id` 覆盖。
 *   所以"预置值"与"允许就地覆盖"不冲突：包里带值，个别机器要变再写 profile 覆盖。
 *
 *   早先的版本直接改写源码树里的 `cordis.patch.yml`，代价是：内网地址进了仓库、
 *   `git status` 常驻改动、换一个环境要再改一次、打下一个包之前永远不知道工作区是
 *   干净的还是带着上个环境的值。现在源码树里那份**永远是中性模板**（`config: {}`），
 *   值只在打包时渲染进 staging 目录的副本，`npm pack` 打的是那份副本。
 *   与 heluo 仓库的 `build-employee-package.mjs --config-from-env` 同一套语义：
 *   源码树中性，配置只存在于构建产物里。
 *
 * **必填是 `ksoBaseUrl` 与 `appId`**：CS 下线后没有"向谁要配置"这一步，这两个值只能由
 * 配置给出——企业配置的 `docs` 命名空间、profile 的补丁层，或本脚本预置进包里。
 *
 * 允许写入的两项都是公开信息：`appId` 是应用标识，`ksoBaseUrl` 是内网地址。
 * **APPKEY 不在这里**，它在凭据库里（`heluo-forge credential set --ref docs_appKey`），
 * 这条边界不能因为"方便预配置"而破：包是分发的，凭据库是每台机器的。
 *
 * 用法：
 *   node scripts/configure.mjs --pack --out delivery --kso http://kso.example.com --app-id <id>
 *   node scripts/configure.mjs --pack --out <dir> --from ./deploy-values.json
 *   node scripts/configure.mjs --pack --out <dir> --from-env    # FORGE_DOCS_* 环境变量
 *   node scripts/configure.mjs --stage <dir> --kso <url> --app-id <id>
 *   node scripts/configure.mjs --print [--kso <url>]           # 只打印渲染结果
 *   node scripts/configure.mjs --check                          # 校验源码树是否中性
 *   node scripts/configure.mjs --reset                          # 把源码树清回中性
 */

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { resolveConfig } from '../src/config.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 源码树里的中性模板。**不写值**，值只进 staging 副本。 */
export const PATCH_PATH = join(ROOT, 'cordis.patch.yml');

/** 补丁层文件名，staging 时被渲染结果整体替换。 */
const PATCH_FILE = 'cordis.patch.yml';

/**
 * 预置进包里的配置项。加字段必须先想清楚"它是不是公开值"。
 *
 * `scopes` 可选（默认不写，走插件默认集），`testAppKey` **仅供内网测试构建**：
 * 正式包绝不带它，密钥继续只从凭据库现取。
 */
export const BAKED_KEYS = Object.freeze(['ksoBaseUrl', 'appId', 'scopes', 'testAppKey']);

/**
 * 打包时必须有的值：两项都是**装配必需**，缺任何一个插件都不可用
 * （没有站点不知道调哪里，没有 appId 签不出能通过校验的头）。
 */
export const REQUIRED_BAKED = Object.freeze(['ksoBaseUrl', 'appId']);

/**
 * 环境变量 -> 配置键。与 heluo 仓库 `IAM_ENV_MAP` 同样的角色：表就是 schema，
 * 前缀对但不在表里的键**报错**，否则一个拼错会产出"看起来配好了、实际走默认"的包。
 */
export const ENV_MAP = Object.freeze({
  FORGE_DOCS_KSO_BASE_URL: 'ksoBaseUrl',
  FORGE_DOCS_APP_ID: 'appId',
  FORGE_DOCS_SCOPES: 'scopes',
});

const ENV_PREFIX = 'FORGE_DOCS_';

const HEADER = `# @heluo/forge-plugin-wps 的补丁层模板（下游扩展；随企业底座版本化装配门交付）。
#
# 源码树里这一份**永远是中性的**（子条目 \`config: {}\`）。真实值由
# \`scripts/configure.mjs --pack\` 在打包时渲染进产物的副本，源码树不被改写——
# 所以内网地址不进仓库，换环境也不用先改工作区。
# 手改本文件只影响下一次打包的骨架，不影响任何已构建的包。
#
# 它做三件事：
#   1. 以 \`cordis:group\` 门约束子条目：只有同一 Profile 中版本匹配且就绪的企业底座
#      （\`forgeEnterpriseBase\`）才装载本插件；
#   2. 把插件的挂载条目插进 profile，使"只装这一个包"也能挂载；
#   3. 用子条目 \`config:\` 给出 ksoBaseUrl 与 appId（可选 scopes）。CS 下线后这两项没有下发方，
#      必须由配置给出；APPKEY 不放这里，它在凭据库里按引用取。
#
# 三个必须遵守的宿主行为：
#   a. \`name\` 必须是**包根名**，写成子路径宿主解析不到该包。
#   b. 子条目 \`config:\` 必须显式写。宿主把**缺席**的 \`config:\` 当 \`undefined\` 交给
#      \`ConfigStandard.validate\`，本插件的校验器拒绝 undefined——整条 entry 就不激活，
#      插件与 6 个工具一起消失，且 \`--dump-config\` 看不出来。
#      **空 \`{}\` 是"未预置"的明确状态**：工具照常注册，每次调用返回带缺失键名的
#      DOCS_CONFIG_INCOMPLETE，不会静默连到错误环境。
#   c. 不写 \`tools\` 映射：宿主工具层的映射会与插件自身的工具面重复准入。
#
# 覆盖方式：profile 的 \`cordis.patch.yml\` 在本层之后应用，可按 \`id: heluo-wps\`
# 覆盖 \`config\`。覆盖时**整块写全你要给的键**，不要依赖深层合并的语义。
# 两项必填都给全：只覆盖其中一项会让另一项沿用包里的值，跨环境时最容易踩。
#
# 这里只允许出现公开值。APPKEY 在凭据库里（--ref docs_appKey），不进包也不进配置。
#
# 与 forge-gitee / forge-devops 的补丁层不同，本层**暂不插入** \`heluo-policy\`：
# 上传写动作 \`docs.file.upload\` 的动作分类尚未在 forge-policy 登记（发布前硬前置，见设计 §12），
# 当前代码不调用策略门；分类登记完成后需在本层补回并同步 catalog。
`;

/** 企业底座版本：源码树里的版本化装配门与产物 peer 都必须与它精确一致。 */
export function enterpriseBaseVersion(root = ROOT) {
  const path = join(root, '..', 'forge-enterprise-bundle', 'package.json');
  let version;
  try {
    version = JSON.parse(readFileSync(path, 'utf8')).version;
  } catch (err) {
    throw new Error(`读不了企业底座版本 ${path}：${err.message}`);
  }
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) {
    throw new Error(`企业底座版本不合法：${version}`);
  }
  return version;
}

/** 渲染整份补丁层。`config` 为空对象时输出"未预置"形态。 */
export function renderPatch(config = {}, { baseVersion = enterpriseBaseVersion() } = {}) {
  const keys = Object.keys(config);
  const lines = [];
  for (const key of BAKED_KEYS) {
    if (config[key] === undefined || config[key] === null) continue;
    if (Array.isArray(config[key])) {
      lines.push(`            ${key}:`);
      for (const item of config[key]) lines.push(`              - ${quote(item)}`);
    } else {
      lines.push(`            ${key}: ${quote(config[key])}`);
    }
  }
  const body =
    lines.length === 0
      ? ['          # 未预置：工具照常注册，调用时报 DOCS_CONFIG_INCOMPLETE（缺 ksoBaseUrl / appId）。', '          # 预置：node scripts/configure.mjs --pack --out <dir> --kso <url> --app-id <id>', '          config: {}']
      : ['          config:', ...lines];
  const testWarning = config.testAppKey === undefined || config.testAppKey === null
    ? []
    : ['', '# ⚠️ 测试构建：已内置 testAppKey（APPKEY 明文落包，仅供内网测试，禁止对外分发）。', '# 测试通过后请改用凭据库（docs_appKey）并重新打包，正式包不得包含该键。'];

  return [
    HEADER,
    ...testWarning,
    '- insert:',
    '    - id: heluo-wps-gate',
    '      name: cordis:group',
    '      group: true',
    `      inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@${baseVersion}': true }`,
    '      config:',
    '        - id: heluo-wps',
    "          name: '@heluo/forge-plugin-wps'",
    ...body,
    '',
  ].join('\n');
}

/** YAML 单引号标量：内部的单引号写成两个，避免 IP 或 URL 里的特殊字符被解释。 */
function quote(value) {
  return `'${String(value).replace(/'/gu, "''")}'`;
}

function unquote(raw) {
  const text = raw.trim();
  if (text === '{}') return {};
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/gu, "'");
  }
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    return text.slice(1, -1);
  }
  return text;
}

/**
 * 从补丁层文本里读出 `config:` 下的键值。
 *
 * 只认本脚本生成的形态（`config:` 单独一行，子键缩进更深）。刻意不引 YAML 解析器：
 * 这个文件由本脚本全量生成，解析器做大只会让它和"实际写出来的东西"更容易脱节。
 */
export function parseBakedConfig(text) {
  const lines = text.split(/\r?\n/u);
  const start = lines.findIndex((line) => /^ {10}config:\s*(?:\{\s*\})?\s*$/u.test(line));
  if (start === -1) return {};

  const configIndent = lines[start].search(/\S/u);
  const inline = lines[start].slice(lines[start].indexOf(':') + 1).trim();
  if (inline === '{}') return {};

  const out = {};
  let listKey = null;
  for (const line of lines.slice(start + 1)) {
    if (line.trim() === '') continue;
    const indent = line.search(/\S/u);
    if (indent <= configIndent) break;
    const item = /^\s*-\s*(.*)$/u.exec(line);
    if (item && listKey !== null) {
      const value = unquote(item[1]);
      if (typeof value === 'string') out[listKey].push(value);
      continue;
    }
    const match = /^\s*([A-Za-z][\w.]*):\s*(.*)$/u.exec(line);
    if (!match) continue;
    const [, key, raw] = match;
    if (raw.trim() === '') {
      out[key] = [];
      listKey = key;
      continue;
    }
    listKey = null;
    const value = unquote(raw);
    if (typeof value === 'string' && value !== '') out[key] = value;
  }
  return out;
}

/**
 * 从环境变量读预置值。
 *
 * 只认 `ENV_MAP` 里的键；`FORGE_DOCS_` 前缀但不在表内的键**报错**——拼错一个字符
 * 就会产出一个"看着配好了、其实走默认"的包，那种包在终端上表现为连错环境。
 * 不带该前缀的变量一律不看（CI 环境里本来就有成百上千个）。
 */
export function valuesFromEnv(env = process.env) {
  const unknown = Object.keys(env)
    .filter((name) => name.startsWith(ENV_PREFIX) && ENV_MAP[name] === undefined)
    .sort();
  if (unknown.length > 0) {
    throw new Error(`未知的 ${ENV_PREFIX}* 变量：${unknown.join('、')}（可用：${Object.keys(ENV_MAP).join('、')}）`);
  }

  const out = {};
  for (const [name, key] of Object.entries(ENV_MAP)) {
    const value = env[name];
    if (typeof value === 'string' && value.trim() !== '') out[key] = value.trim();
  }
  return out;
}

/** 校验收到的三个值：借用插件自己的校验器，保证"能生成"等于"宿主能接受"。 */
export function normalizeValues(raw) {
  const picked = {};
  for (const key of BAKED_KEYS) {
    if (raw[key] === undefined || raw[key] === null) continue;
    if (key === 'scopes') {
      const list = Array.isArray(raw[key])
        ? raw[key].map((item) => String(item).trim())
        : String(raw[key]).split(',').map((item) => item.trim());
      const cleaned = list.filter((item) => item !== '');
      if (cleaned.length > 0) picked.scopes = cleaned;
      continue;
    }
    if (String(raw[key]).trim() === '') continue;
    picked[key] = String(raw[key]).trim();
  }

  const missing = REQUIRED_BAKED.filter((key) => picked[key] === undefined);
  if (missing.length > 0) {
    throw new Error(`缺少必填值：${missing.join('、')}`);
  }

  let resolved;
  try {
    resolved = resolveConfig(picked);
  } catch (err) {
    throw new Error(`值不合法：${err.message}`);
  }

  // resolveConfig 会把"没给"的键补成 null。null 不是值，**不能**写进补丁层——
  // 否则就会得到 `appId: 'null'`，插件拿着这串字面量去换票，报一个看不懂的 401。
  const out = {};
  for (const key of BAKED_KEYS) {
    if (picked[key] === undefined) continue;
    const value = resolved[key];
    if (value === null || value === undefined) continue;
    out[key] = Array.isArray(value) ? [...value] : value;
  }
  return out;
}

/**
 * 把包内容复制到一个暂存目录，并写入渲染后的补丁层。
 *
 * 复制范围取 `package.json` 的 `files` 白名单——与 `npm pack` 的收录口径一致，
 * 暂存目录里因此不会多出 test/ scripts/ cs/ 这些不该进包的东西。
 */
export function stagePackage({ values, stageDir, root = ROOT }) {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const files = Array.isArray(pkg.files) ? pkg.files : [];
  if (!files.includes(PATCH_FILE)) {
    throw new Error(`package.json 的 files 里没有 ${PATCH_FILE}，宿主将加载不到补丁层`);
  }

  const target = resolve(stageDir);
  if (existsSync(target) && readdirSync(target).length > 0) {
    throw new Error(`暂存目录非空：${target}（换一个目录或先清空）`);
  }
  mkdirSync(target, { recursive: true });

  for (const entry of files) {
    if (entry === PATCH_FILE) continue;
    const from = join(root, entry);
    if (!existsSync(from)) throw new Error(`files 里声明的 ${entry} 在源码树里不存在`);
    const to = join(target, entry);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to, { recursive: true });
  }

  // 产物里不带 scripts：它们是构建期的（--pack 自身、prepack 校验），而 scripts/ 目录
  // 不在 files 白名单里，留着只会让终端上的 `npm pack` 找不到脚本而报错。
  // 也正因为不带 prepack，packPackage 在暂存目录里执行时才不会递归触发自己。
  delete pkg.scripts;
  const baseVersion = enterpriseBaseVersion(root);
  // 工作区里的 peer 用 workspace:* 声明；产物离开 workspace 后必须写成精确版本，
  // 与补丁层里的 `forgeEnterpriseBase@<version>` 是同一份版本。
  if (pkg.peerDependencies?.['@heluo/forge-enterprise-bundle'] !== undefined) {
    pkg.peerDependencies = { ...pkg.peerDependencies, '@heluo/forge-enterprise-bundle': baseVersion };
  }
  // 测试构建带 `-test` 后缀：与正式包区分，避免误把含内置密钥的包当正式版分发。
  if (typeof values.testAppKey === 'string' && values.testAppKey !== '' && !String(pkg.version).includes('-')) {
    pkg.version = `${pkg.version}-test`;
  }

  writeFileSync(join(target, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  writeFileSync(join(target, PATCH_FILE), renderPatch(values, { baseVersion }), 'utf8');

  return target;
}

/**
 * 打一份"装完即用"的 tgz。
 *
 * 暂存目录放在系统临时目录下：产物只从那里出，源码树自始至终没有被写过。
 * `npm pack` 在暂存目录里执行，所以包名与版本仍取自 `package.json`。
 */
export function packPackage({ values, outDir, root = ROOT }) {
  const out = resolve(outDir);
  mkdirSync(out, { recursive: true });

  const temp = mkdtempSync(join(tmpdir(), 'forge-docs-pack-'));
  const stage = join(temp, 'pkg');
  try {
    stagePackage({ values, stageDir: stage, root });

    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    let stdout;
    try {
      stdout = execFileSync(npm, ['pack', '--pack-destination', out], {
        cwd: stage,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      const detail = err.stderr ? String(err.stderr).trim() : err.message;
      throw new Error(`npm pack 失败：${detail}`);
    }

    const produced = stdout.trim().split(/\r?\n/u).filter(Boolean).pop() ?? '';
    if (!produced.endsWith('.tgz')) {
      throw new Error(`npm pack 没有报告产物文件名：${produced || '(空输出)'}`);
    }
    const tgz = join(out, basename(produced));
    if (!existsSync(tgz)) throw new Error(`npm pack 报告了 ${produced}，但 ${out} 里没有这个文件`);
    return tgz;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** 源码树当前带的值。中性（`{}`）是唯一允许的常态：值只该出现在构建产物里。 */
export function sourceTreeConfig(root = ROOT) {
  const path = join(root, PATCH_FILE);
  if (!existsSync(path)) throw new Error(`缺少补丁层：${path}`);
  return parseBakedConfig(readFileSync(path, 'utf8'));
}

function parseArgs(argv) {
  const out = { mode: 'help', values: {}, from: null, outDir: null, stageDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`${arg} 缺少取值`);
      }
      i += 1;
      return value;
    };
    switch (arg) {
      case '--kso':
        out.values.ksoBaseUrl = next();
        break;
      case '--cs':
        // 老脚本还在传 --cs：**必须报错**，不能静默忽略——
        // 静默忽略会产出一个"看起来打好了、其实缺 ksoBaseUrl/appId"的包。
        throw new Error('--cs 已移除：CS 不再需要，换票与签名都由插件直连完成。请改用 --kso <url> --app-id <id>');
      case '--app-id':
        out.values.appId = next();
        break;
      case '--scopes':
        out.values.scopes = next();
        break;
      case '--test-app-key':
        // 仅内网测试构建：把 APPKEY 内置进包内补丁层。不要写进 shell history 就不用这种方式。
        out.values.testAppKey = next();
        break;
      case '--from':
        out.from = next();
        break;
      case '--from-env':
        out.from = 'env';
        break;
      case '--out':
        out.outDir = next();
        break;
      case '--stage':
        out.stageDir = next();
        out.mode = 'stage';
        break;
      case '--pack':
        out.mode = 'pack';
        break;
      case '--check':
        out.mode = 'check';
        break;
      case '--print':
        out.mode = 'print';
        break;
      case '--reset':
        out.mode = 'reset';
        break;
      case '-h':
      case '--help':
        out.mode = 'help';
        break;
      default:
        throw new Error(`未知参数：${arg}`);
    }
  }
  return out;
}

const HELP = `用法：
  node scripts/configure.mjs --pack --out <dir> --kso <url> --app-id <id>
  node scripts/configure.mjs --pack --out <dir> --kso <url> --app-id <id> --scopes <a,b,c>
  node scripts/configure.mjs --pack --out <dir> --kso <url> --app-id <id> --test-app-key <KEY>  # 仅内网测试构建
  node scripts/configure.mjs --pack --out <dir> --from <values.json>
  node scripts/configure.mjs --pack --out <dir> --from-env
  node scripts/configure.mjs --stage <dir> --kso <url> --app-id <id>   # 只落暂存目录，不打包
  node scripts/configure.mjs --print [--kso <url>]                     # 只打印渲染结果
  node scripts/configure.mjs --check                                    # 校验源码树是否中性
  node scripts/configure.mjs --reset                                    # 把源码树清回中性

--kso 是 KSO 站点地址（带 /openapi 前缀会被拒绝），--app-id 是后台的应用 ID。
两项都是必填：CS 下线后没有下发方，缺任何一个插件都不可用。
APPKEY 不在正式包里，用 heluo-forge credential set --ref docs_appKey 写进凭据库。
--test-app-key 只用于内网测试构建：会把 APPKEY 明文写进包内补丁层，产物版本带 -test 后缀，
严禁对外分发；测试通过后去掉该参数重打正式包。
--scopes 可预置授权 scope（英文逗号分隔），不写则沿用插件默认六项。

--from-env 读这三个变量（前缀对但名字不在表里会报错）：
  FORGE_DOCS_KSO_BASE_URL
  FORGE_DOCS_APP_ID
  FORGE_DOCS_SCOPES          （可选，英文逗号分隔）

源码树里的 cordis.patch.yml 永远是中性的；值只在打包时写进暂存副本。`;

function readValues(args) {
  if (args.from === 'env') return normalizeValues({ ...valuesFromEnv(), ...args.values });
  if (args.from) {
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(resolve(process.cwd(), args.from), 'utf8'));
    } catch (err) {
      throw new Error(`读不了 ${args.from}：${err.message}`);
    }
    return normalizeValues({ ...parsed, ...args.values });
  }
  return normalizeValues(args.values);
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`✗ ${err.message}\n`);
    console.error(HELP);
    process.exit(2);
  }

  if (args.mode === 'help') {
    console.log(HELP);
    return;
  }

  if (args.mode === 'check') {
    let baked;
    try {
      baked = sourceTreeConfig();
    } catch (err) {
      console.error(`✗ ${err.message}`);
      process.exit(2);
    }
    const keys = Object.keys(baked);
    if (keys.length === 0) {
      console.log('源码树是中性模板（config: {}），符合预期。');
      return;
    }
    console.error(`✗ 源码树已被预置：${keys.map((key) => `${key}=${baked[key]}`).join('、')}`);
    console.error('  值应当只出现在构建产物里。先 `--reset` 清回中性，再用 --pack 打包。');
    process.exit(1);
  }

  if (args.mode === 'reset') {
    writeFileSync(PATCH_PATH, renderPatch({}), 'utf8');
    console.log(`已清回中性：${PATCH_PATH}`);
    return;
  }

  if (args.mode === 'print') {
    let text;
    try {
      const raw = args.from === 'env' ? { ...valuesFromEnv(), ...args.values } : args.values;
      const hasValue = Object.keys(raw).length > 0;
      text = renderPatch(hasValue ? normalizeValues(raw) : {});
    } catch (err) {
      console.error(`✗ ${err.message}`);
      process.exit(2);
    }
    process.stdout.write(text);
    return;
  }

  let values;
  try {
    values = readValues(args);
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exit(2);
  }

  if (args.mode === 'stage') {
    const stageDir = args.stageDir ?? join(process.cwd(), 'staging');
    try {
      stagePackage({ values, stageDir });
    } catch (err) {
      console.error(`✗ ${err.message}`);
      process.exit(2);
    }
    console.log(`已暂存：${resolve(stageDir)}`);
    for (const key of BAKED_KEYS) {
      if (key === 'testAppKey' && values[key]) console.log('  testAppKey: （已内置测试密钥，不显示）');
      else if (key === 'scopes' && values[key]) console.log(`  scopes: ${values[key].join(',')}`);
      else console.log(`  ${key}: ${values[key] ?? '（未预置）'}`);
    }
    return;
  }

  // --pack
  // 不给默认目录：产物落在哪儿是交付决定，猜错一次就会多出一个没人认领的 tgz。
  if (args.outDir === null) {
    console.error('✗ --pack 需要 --out <目录>（产物写到哪儿是交付决定，不给默认值）');
    process.exit(2);
  }
  const outDir = args.outDir;
  let tgz;
  try {
    tgz = packPackage({ values, outDir });
  } catch (err) {
    console.error(`✗ ${err.message}`);
    process.exit(2);
  }
  console.log(`已打包：${tgz}`);
    for (const key of BAKED_KEYS) {
      if (key === 'testAppKey' && values[key]) console.log('  testAppKey: （已内置测试密钥，不显示）');
      else if (key === 'scopes' && values[key]) console.log(`  scopes: ${values[key].join(',')}`);
      else console.log(`  ${key}: ${values[key] ?? '（未预置）'}`);
    }
  console.log(`\n源码树未改动（${PATCH_FILE} 仍是中性模板）。`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
