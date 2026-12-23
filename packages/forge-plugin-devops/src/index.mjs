/**
 * `@heluo/forge-plugin-devops` 宿主插件装配层（#15 / D4，设计准入见能力面设计 §6.1；T7 装配）。
 *
 * 只做**装配**，不做业务判定：策略门禁判"能不能做"、固定 argv 白名单判"有没有这条命令"、
 * 纯函数流程判"该不该做、做完能否核对"。本文件把三者接起来，并对外暴露 3 个工具、
 * 一个命令面与一个服务。
 *
 * 端口约定（D-1 起本包自己就是生产者，注入键仍然优先）：
 * - 流程协作者（配置 → runner → dop 适配器 → 只读面 → 上下文卡）由 `flow.mjs` 组合并在装配时创建；
 *   宿主若已通过服务键 `devopsFlow` 提供实现，以宿主为准（企业侧替换点，不允许两套同时跑）。
 * - 只读适配器同理：宿主经 `devopsReader` 注入优先；没有注入且运行时配置可用时，用流程协作者自带的
 *   只读面（同一批固定 argv），否则可见地 `no-reader`/`CONFIG_MISSING`，绝不返回空结果冒充成功。
 * - 策略服务是硬依赖：拿不到就不挂载（入口关闭），不提供"无策略只读"的降级档位。
 * - `commands` 不是硬依赖：没有命令面时 `entryStatus` 报 `no-command-face`，工具面照常注册。
 *
 * 顶层不碰 ctx 与 env：环境在 `apply` 内解析（路径与 endpoint 只经环境注入，不硬编码、不落文档）。
 *
 * r3（配置页与 CLI 自动发现）在本层只做**装配**：
 * - 装配期构造一次 `cli-access`（有界只读发现 + 三层合并：配置页 > 环境变量 > 自动发现），
 *   合并结果以显式 config 形式交给流程（`normalizeResolution` 的"显式优先"语义一字未改）；
 * - 配置页读写走同源 `/api/forge-devops` 路由；`webServer` / `configEditor` 都是**可选**服务，
 *   缺失、晚到或端点已被占用都只降级（页面只读 / 无端点），绝不塌掉装配与工具面；
 * - 未命中时只读面仍以 `NO_READER` 失败（原因码不加码），细因与页面指引放 `detail`。
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  assertReadRequest,
  DevopsReadError,
  normalizeReadResult,
  READ_ACTIONS,
  READ_REASONS,
} from './read.mjs';
import { buildDevopsTools, DEVOPS_TOOLS, FLOW_ACTIONS } from './tools.mjs';
import { writeArtifact } from './artifacts.mjs';
import { CONTEXT_REASONS, cardReadyFor, displayableChange, normalizeChangeRecord } from './change-context.mjs';
import { commandFaceStatus, registerEntry } from './entry.mjs';
import { createDevopsFlow, requestedTargetOf } from './flow.mjs';
import { requireEmployeeSession } from './employee-session.mjs';
import { createPolicyGuard } from './policy-guard.mjs';
import { CLI_FIELDS, CLI_ORIGINS, CLI_PAGE_HINT, CLI_REASONS, deriveSourceType } from './cli-config.mjs';
import { DEFAULT_ENTRY_ID, createCliAccess } from './cli-access.mjs';
import { buildReadiness } from './readiness.mjs';
import { iamCliReadiness } from '@heluo/forge-enterprise-bundle/iam-cli-readiness';
import { CLI_API_PREFIX, createCliApi, toNodeRoute } from './http.mjs';
import { CHANGES_READ_TARGET, CHANGES_ROUTE_PATH, createChangesApi, toChangesRoute } from './changes-api.mjs';
import { PROMPT_ROUTE_PATH, createPromptApi, toPromptRoute } from './prompt-api.mjs';
import { PROMPT_FIELD, promptTemplateOf, validatePromptTemplate } from './prompt-template.mjs';
import { createSelfCheckRunner, describeSelfCheck } from './selfcheck.mjs';
import { ConfigStandard, withNetworkZoneEndpoint } from './runtime-config.mjs';
import { DEVOPS_CREDENTIAL_DESCRIPTOR, registerDevopsCredential } from './credential-descriptor.mjs';

/**
 * 本包自己的版本投影（TECHNICAL §3.5）：读自己的 `package.json`，**只**用来给页面页脚显示
 * "分区由谁提供"。读不到就回落占位，不因为一条页脚文案让整条 entry 不激活。
 */
export const DEVOPS_PLUGIN = (() => {
  try {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    return Object.freeze({
      name: typeof manifest.name === 'string' ? manifest.name : '@heluo/forge-plugin-devops',
      version: typeof manifest.version === 'string' ? manifest.version : '0.0.0',
    });
  } catch {
    return Object.freeze({ name: '@heluo/forge-plugin-devops', version: '0.0.0' });
  }
})();

/** 页面可写的两个键（与 `CLI_FIELDS` 的页面子集一致，供客户端不做第二套判断）。 */
const CLI_EDITABLE_FIELDS = Object.freeze(['dopBin', 'timeoutMs']);

/**
 * 给页面用的快照投影：在 `cli-access` 的快照之上加"谁提供的 / 哪几个键可写"。
 * 两者都是**装配事实**，不是配置值，所以放在投影里而不是塞进快照本体（避免页面把
 * "插件版本"误当配置项）。
 */
function projectSnapshot(snapshot) {
  if (snapshot === null || typeof snapshot !== 'object') return snapshot;
  return Object.freeze({
    ...snapshot,
    plugin: DEVOPS_PLUGIN,
    editable: CLI_EDITABLE_FIELDS,
  });
}

export const name = 'forge-devops';

/**
 * 插件配置的结构化校验面（standard-schema）：宿主 `config-editor` 与字段级校验共用同一套规则。
 * 与 `cli-config` 的合并、`runtime-config` 的字段规则都不重复实现——这里只交出**入口**。
 */
export const Config = ConfigStandard;
// 依赖必须由 inject 声明，cordis 才会等服务就绪后再运行 apply：
// - 少了 `tools`：`ctx.tools` 不可见，工具**静默不注册**；
// - 少了 `policy`：apply 在策略挂载前运行，直接抛 POLICY_REQUIRED 而整项不激活。
// 两种失败模式都由宿主探针（2026-10-24）实测到。策略不在时本项保持 pending（入口关闭），
// 这正是设计 §6.1 要的"硬依赖、不降级"。`commands` 不进 inject：缺命令面不应让整包不挂载。
export const inject = ['tools', 'policy'];

/** 宿主服务键；提供方（企业 CLI 适配器）用它注入只读端口。 */
export const READER_KEY = 'devopsReader';
/** 流程协作者端口：dop 适配器、只读面与上下文卡的装配体（写动作已归 `@heluo/forge-plugin-gitee`）。 */
export const FLOW_KEY = 'devopsFlow';
/** 本插件对外暴露的服务键。 */
export const SERVICE_KEY = 'devops';

/** 企业底座面向下游的唯一对象；它的 `network` 字段（issue #776）里 `entry` 是当前区域的 DOP 入口，未判定时为 null。 */
const BASE_SERVICE = 'forgeEnterpriseBase';

/** 本插件自身没有默认配置项；一切来自运行时解析（本文件不复制默认值，避免两处漂移）。 */
export const DEFAULT_CONFIG = Object.freeze({});

/**
 * 运行时配置键：装配方把 env 解析成 `resolveRuntimeConfig` 的输出后传入（路径与 endpoint
 * 由环境注入，不硬编码、不落文档）。这里只声明"允许哪些键"，默认值与校验归属运行时配置模块。
 * 键表与配置页六字段同源（`cli-config.CLI_FIELDS`），不另立一份。
 */
export const RUNTIME_CONFIG_KEYS = Object.freeze([...CLI_FIELDS]);

/** 装配层的失败原因码（与平台动作四状态、流程态词表分开）。 */
export const FLOW_REASONS = Object.freeze({
  UNAVAILABLE: 'FLOW_UNAVAILABLE',
  COMMAND_NOT_WHITELISTED: 'COMMAND_NOT_WHITELISTED',
  MISSING_CHANGE_ID: 'MISSING_CHANGE_ID',
  MISSING_METHOD: 'FLOW_METHOD_MISSING',
  /** 写回目标与当前会话已读到的变更不一致：写动作只对"读过的那条"开放。 */
  TARGET_NOT_BOUND: 'TARGET_NOT_BOUND',
});

export {
  assertReadRequest,
  DevopsReadError,
  normalizeReadResult,
  READ_ACTIONS,
  READ_REASONS,
  READ_STATUSES,
} from './read.mjs';
export { buildDevopsTools, DEVOPS_TOOLS, FLOW_ACTIONS, FLOW_TOOLS, QUERY_ACTIONS, QUERY_TOOL } from './tools.mjs';
export { ARTIFACT_KINDS, artifactPath, renderFrontMatter, writeArtifact } from './artifacts.mjs';
export { ENTRY_HELP, ENTRY_NAME, parseChangeId, registerEntry } from './entry.mjs';
export { createDevopsFlow } from './flow.mjs';
export { createDevopsReader } from './read.mjs';
export { DEVOPS_CREDENTIAL_DESCRIPTOR } from './credential-descriptor.mjs';

/** 流程协作者与只读适配器的形状判据：形状不对就不当注入，宁可退回自建或显式拒绝。 */
const isFlowLike = (value) =>
  value !== null && typeof value === 'object' && typeof value.startFromChange === 'function';

const isReaderLike = (value) =>
  value !== null && typeof value === 'object' && typeof value.read === 'function';

/** `config-editor` 的形状判据：只认本包真正用到的那三面，别的一概当"没有写面"。 */
const isEditorLike = (value) =>
  value !== null &&
  typeof value === 'object' &&
  (typeof value.configuration === 'function' || typeof value.edit === 'function');

/**
 * 三层合并结果（装配期快照）→ 流程认识的六字段显式配置。
 *
 * `cli-access` 不直接暴露合并值（回显边界），所以这里从**同一份合并结论**的 entries 里取值：
 * 路径字段取 `path`、其余取 `value`，`missing` 来源跳过。返回值只进流程的显式 config
 * （工具面与页面都拿不到它），不打印、不落盘。
 */
function mergedRuntimeOf(snapshot) {
  const fields = snapshot !== null && typeof snapshot === 'object' ? snapshot.entries : null;
  if (fields === null || typeof fields !== 'object') return null;
  const merged = {};
  let count = 0;
  for (const field of CLI_FIELDS) {
    const item = fields[field];
    if (item === null || typeof item !== 'object') continue;
    if (item.origin === undefined || item.origin === null || item.origin === CLI_ORIGINS.MISSING) continue;
    const value = typeof item.path === 'string' ? item.path : item.value;
    if (value === null || value === undefined || value === '') continue;
    merged[field] = value;
    count += 1;
  }
  return count === 0 ? null : Object.freeze(merged);
}

/**
 * 未命中时的结构化信封：只读面仍以 `NO_READER` 失败（原因码不加码），
 * `detail.reason` 给细因（`CLI_NOT_FOUND` / `CLI_CONFIG_INVALID`），`detail.searched` 只给**类别**，
 * `detail.next` 给配置页入口。整条信封不含盘符、绝对路径或 endpoint（AC-10）。
 */
function unavailableOf(described) {
  const reason = typeof described?.reason === 'string' && described.reason !== '' ? described.reason : CLI_REASONS.NOT_FOUND;
  const guidance =
    typeof described?.guidance === 'string' && described.guidance !== ''
      ? described.guidance
      : `未找到命令行工具 · 请到「${CLI_PAGE_HINT}」指定位置`;
  return Object.freeze({
    code: READ_REASONS.NO_READER,
    message: guidance,
    detail: Object.freeze({
      reason,
      searched: Array.isArray(described?.searched) ? [...described.searched] : [],
      next: CLI_PAGE_HINT,
    }),
  });
}

export function validateConfig(input = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new DevopsReadError(READ_REASONS.MALFORMED_RESULT, 'devops 配置必须是对象');
  }
  const unknown = Object.keys(input).filter(
    (key) => !(key in DEFAULT_CONFIG) && !RUNTIME_CONFIG_KEYS.includes(key) && key !== PROMPT_FIELD,
  );
  if (unknown.length > 0) {
    throw new DevopsReadError(READ_REASONS.MALFORMED_RESULT, `未知配置项：${unknown.join(', ')}`, { unknown });
  }
  return { ...DEFAULT_CONFIG, ...input };
}

/**
 * P0（TECH-CHANGE §3.1）：只读动作不登记，挂载只要求策略提供 admission 入口。
 * devops 的读面不使用受控写目录，登记只决定可见；放行统一由 `policy.executeAction` 判定。
 * 旧实现要求两条读动作已登记且 `enabled: true`，该事实已被本阶段取代。
 */
function assertPolicyReadActions(policy) {
  if (typeof policy.executeAction !== 'function') {
    throw new DevopsReadError(
      READ_REASONS.POLICY_REQUIRED,
      '策略服务没有可用的 admission 入口（executeAction），devops 只读面不开放',
    );
  }
}

/**
 * @param {{ get?: Function, provide?: Function, effect?: Function, tools?: object, commands?: object }} ctx
 * @param {object} rawConfig
 */
/**
 * profile 工具链里的 CLI 入口（installer 以普通依赖装入 `node_modules/@cli-tools/*`）。
 * 只读 `node_modules/.bin`：pnpm 在这里留壳/链接，交给 `entry-resolve` 的 shim 解析比手写包内布局可靠。
 * `profileContext` 是**扁平**服务：目录就在 `profileContext.dir`（宿主 `dsh-app-boot` / `dsh-cua`
 * 都是这样取的），不要再往下找一层 `profile`。
 * 宿主没有 `profileContext`（隔离测试）时返回 null，不猜目录。
 */
function profileDirectoryOf(ctx) {
  const profileContext = typeof ctx?.get === 'function' ? ctx.get('profileContext') : undefined;
  return typeof profileContext?.dir === 'string' && profileContext.dir !== '' ? profileContext.dir : null;
}

function profileCliBinOf(ctx, tool) {
  const profileContext = typeof ctx.get === 'function' ? ctx.get('profileContext') : undefined;
  const dir = profileContext?.dir;
  if (typeof dir !== 'string' || dir === '') return null;
  // 与安装器 executableNamesOf() 一致：Windows 先认可直接 shell:false 启动的 .exe，
  // 再退回 npm 包装脚本；包装脚本由运行期入口解析继续剥壳。
  const names = process.platform === 'win32' ? [`${tool}.exe`, `${tool}.cmd`, tool] : [tool];
  for (const name of names) {
    const candidate = join(dir, 'node_modules', '.bin', name);
    try {
      const stat = statSync(candidate);
      if (stat.isFile() || stat.isSymbolicLink()) return candidate;
    } catch { /* 没有这个候选就继续 */ }
  }
  return null;
}

/**
 * 优先从企业底座运行期依赖管理（`forgeEnterpriseBase.deps.resolve('devops-cli')`）获取受管 dop 路径，
 * 未就绪时兼容回落到 profile `node_modules/.bin`。
 */
function runtimeDepsOf(ctx) {
  const base = typeof ctx?.get === 'function' ? ctx.get(BASE_SERVICE) : undefined;
  return base?.deps ?? null;
}

function managedDopBinOf(ctx) {
  const deps = runtimeDepsOf(ctx);
  const resolved = typeof deps?.resolve === 'function' ? deps.resolve('devops-cli') : null;
  if (resolved?.ready === true && typeof resolved.binPath === 'string' && resolved.binPath !== '') {
    return resolved.binPath;
  }
  return profileCliBinOf(ctx, 'dop');
}

function iamCliCheckerOf(ctx) {
  const profileDir = profileDirectoryOf(ctx);
  const hasRuntimeDeps = runtimeDepsOf(ctx) !== null;
  if (profileDir === null && !hasRuntimeDeps) return null;
  return () => iamCliReadiness({ runtimeDeps: runtimeDepsOf(ctx), profileDir });
}

export function apply(ctx, rawConfig = {}) {
  const config = validateConfig(rawConfig);
  // 硬依赖：策略服务不在就拒绝挂载（不降级为"只读模式"）。
  const policy = typeof ctx.get === 'function' ? ctx.get('policy') : undefined;
  if (policy === undefined || policy === null) {
    throw new DevopsReadError(READ_REASONS.POLICY_REQUIRED, '策略服务未挂载，devops 只读面不开放');
  }
  assertPolicyReadActions(policy);

  // r3：装配期做**一次**三层合并（配置页 > 环境变量 > 自动发现），此后只有页面显式刷新会重扫（AC-4）。
  // `configEditor` 是可选服务：缺失时读面照常工作（页面降级只读），不影响工具面与流程面。
  const configEditor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined;
  const access = createCliAccess({
    config,
    configEditor: isEditorLike(configEditor) ? configEditor : null,
    profileBin: () => managedDopBinOf(ctx),
  });
  // 合并结果只以**显式 config** 的形式交给流程（`normalizeResolution` 的"显式优先"语义不变）：
  // 解析不到就显式给空环境，流程侧不得再自己读一次进程环境（单一真源，避免两处各合并一次）。
  // 读面是六个变量的组合体（配置 / 不可用信封 / 流程 / 流程描述 / 就绪 / reader）：
  // r9 起一次性算完再提交——重建抛错时只提交"明确不可用"，绝不留下半新半旧的状态（AC-10）。
  let cliConfig = null;
  let cliUnavailable = null;

  // D-1：流程协作对象在包内生产——配置（三层合并）→ runner → dop → 只读面 → 上下文卡。
  // 之前只认 `ctx.get(FLOW_KEY)`，仓库里没有生产者，3 个工具中 2 个流程工具恒 FLOW_UNAVAILABLE。
  const injectedFlow = typeof ctx.get === 'function' ? ctx.get(FLOW_KEY) : undefined;
  // 策略门禁适配仍在装配层构造一次：本包不再持有写动作，但读路径与流程侧共用同一份策略视图。
  const guard = createPolicyGuard({ policy });
  /** 包内生产的那份流程随配置变化重建；宿主注入的那份归宿主，不重建。 */
  const ownedFlow = !isFlowLike(injectedFlow);
  const buildFlow = ({ config, unavailable }) =>
    createDevopsFlow({
      ctx,
      policy,
      guard,
      config,
      env: config === null ? {} : null,
      unavailable,
      // IAM CLI 使用前门禁：每次 dop 子进程前优先从 runtime-deps 解析并探测认证状态。
      requireIamCli: iamCliCheckerOf(ctx),
    });
  const injectedReader = typeof ctx.get === 'function' ? ctx.get(READER_KEY) : undefined;
  // 读面初值：宿主流入的那份协作者先就位（它不是我们建的，永远不重建）；自建的那份留给第一次
  // `syncFaces()` 一次性换成真实值。降级时自建面被清空，注入面原样保留——所有权不因故障转移。
  let flow = ownedFlow ? null : injectedFlow;
  let flowDescribed = null;
  let configured = false;
  let reader = undefined;
  let flowProvideOff = null;
  let readerProvideOff = null;

  /** 把 `FLOW_KEY` / `READER_KEY` 的提供换成当前这版（重建后旧引用必须撤掉，否则下游读到的是旧流程）。 */
  const provideFaces = () => {
    flowProvideOff?.();
    readerProvideOff?.();
    flowProvideOff = ownedFlow && flow !== null ? ctx.provide(FLOW_KEY, flow) : null;
    readerProvideOff =
      reader === undefined || isReaderLike(injectedReader) ? null : ctx.provide(READER_KEY, reader);
  };

  /** 准入对象 `forgeEnterpriseBase` 的 `network` 字段；底座未就绪时为 null。 */
  const networkZoneOf = (source) => (typeof source?.get === 'function' ? source.get(BASE_SERVICE)?.network ?? null : null);
  let network = networkZoneOf(ctx);

  /**
   * 计算下一份读面（**不提交**）。`rebuild` 只在配置/发现真的换了才传：重建流程会换掉
   * runner 的路径解析，重建本身**不**重扫发现（AC-4）。
   */
  const computeFaces = ({ rebuild = false } = {}) => {
    const described = access.describe();
    const merged = described.ready === true ? mergedRuntimeOf(access.snapshot()) : null;
    // 配置与环境变量都没有给出 endpoint 时，取安装器判定的当前网络区域的 DOP 入口。
    const nextConfig = withNetworkZoneEndpoint(merged, network);
    const nextUnavailable = nextConfig === null ? unavailableOf(described) : null;
    const nextFlow =
      ownedFlow && (rebuild === true || flow === null)
        ? buildFlow({ config: nextConfig, unavailable: nextUnavailable })
        : flow;
    const nextDescribed =
      nextFlow !== null && typeof nextFlow.describe === 'function' ? nextFlow.describe() : null;
    const nextConfigured = nextDescribed !== null && nextDescribed.configured === true;
    const nextReader = isReaderLike(injectedReader)
      ? injectedReader
      : nextConfigured && isReaderLike(nextFlow.reader)
        ? nextFlow.reader
        : undefined;
    return {
      cliConfig: nextConfig,
      cliUnavailable: nextUnavailable,
      flow: nextFlow,
      flowDescribed: nextDescribed,
      configured: nextConfigured,
      reader: nextReader,
    };
  };

  /** 一次性提交六个变量再换对外引用：任何一步抛错都不会留下半重建的读面。 */
  const commitFaces = (faces) => {
    cliConfig = faces.cliConfig;
    cliUnavailable = faces.cliUnavailable;
    flow = faces.flow;
    flowDescribed = faces.flowDescribed;
    configured = faces.configured;
    reader = faces.reader;
    provideFaces();
    return faces;
  };

  /**
   * 重建失败的**明确不可用**态（AC-10）：不保留"上次看起来还行"的旧读面、不猜路径；
   * 细因 `CLI_REBUILD_FAILED` 与页面指引放 detail，工具信封仍是 `NO_READER`（原因码不加码）。
   */
  const degradedUnavailable = () =>
    Object.freeze({
      code: READ_REASONS.NO_READER,
      message: `刷新失败 · 请到「${CLI_PAGE_HINT}」重试`,
      detail: Object.freeze({ reason: CLI_REASONS.REBUILD_FAILED, next: CLI_PAGE_HINT }),
    });

  const degradeFaces = () => {
    cliConfig = null;
    cliUnavailable = degradedUnavailable();
    // 宿主注入的流程/reader 归宿主：只把包内自建的这份置为不可用，注入的照旧（不越权降级）。
    flow = ownedFlow ? null : injectedFlow;
    flowDescribed = null;
    configured = false;
    reader = isReaderLike(injectedReader) ? injectedReader : undefined;
    provideFaces();
  };

  /** 事务化重算读面：先算后提交（保存后与刷新后走同一条）。 */
  const syncFaces = ({ rebuild = false } = {}) => commitFaces(computeFaces({ rebuild }));

  /**
   * 刷新单点（AC-6 / AC-7 / AC-8）：一次发现 → 重建读面 → 用同一份合并态出响应。
   * HTTP 的 `?refresh=1`、工具侧 `rediscover`、`cliSnapshot({refresh:true})` 全部走这里，
   * 不允许再存在"只重扫不重建"的第二条路径。
   */
  const refreshSnapshot = () => {
    try {
      // ① 唯一一次扫描：发现 + 重新合并（`access` 内部完成）；② 用这份结果事务化重建读面。
      access.snapshot({ refresh: true });
      syncFaces({ rebuild: true });
    } catch {
      degradeFaces();
      throw new DevopsReadError(
        CLI_REASONS.REBUILD_FAILED,
        `刷新失败 · 请到「${CLI_PAGE_HINT}」重试`,
        { reason: CLI_REASONS.REBUILD_FAILED, next: CLI_PAGE_HINT },
      );
    }
    // ③ 响应读的是重建后的缓存合并态：与随后工具调用看到的是同一份（AC-6），且不再扫描（AC-9）。
    return access.snapshot();
  };
  syncFaces();

  // 底座晚于本插件就绪（或被撤回）时，用它公布的那一刻重建读面，并订阅运行期依赖变更热重建。
  if (typeof ctx.inject === 'function') {
    ctx.inject([BASE_SERVICE], (scope) => {
      const base = scope.forgeEnterpriseBase;
      const next = base?.network ?? null;
      let needsRefresh = false;
      if (next !== network) {
        network = next;
        needsRefresh = true;
      }
      const deps = base?.deps;
      if (!access.describe().ready && typeof deps?.resolve === 'function' && deps.resolve('devops-cli')?.ready === true) {
        needsRefresh = true;
      }
      if (needsRefresh) {
        try {
          refreshSnapshot();
        } catch {
          degradeFaces();
        }
      }
      const offDeps = typeof deps?.onChanged === 'function'
        ? deps.onChanged('devops-cli', () => {
            try {
              refreshSnapshot();
            } catch {
              degradeFaces();
            }
          })
        : null;
      return () => {
        offDeps?.();
        if (network !== next) return;
        network = null;
        try {
          syncFaces({ rebuild: true });
        } catch {
          degradeFaces();
        }
      };
    });
  }

  /**
   * 就绪视图单点（r16 / D-4）：所有对外快照都经这里加一份 `readiness`。
   *
   * 只读诊断：`statSync` 只判文件形态，`admit` 只问策略准入（`policy-guard.admit` 结构上
   * 不发起下游调用），两者都不产生网络请求、不写配置。装配在闭包里算，页面无法用参数改变证据。
   */
  const withReadiness = (snapshot) => {
    const projected = projectSnapshot(snapshot);
    if (projected === null || typeof projected !== 'object') return projected;
    const entries = projected.entries !== null && typeof projected.entries === 'object' ? projected.entries : {};
    return Object.freeze({
      ...projected,
      readiness: buildReadiness({
        snapshot: projected,
        row: access.rowForReadiness(),
        sourceType: deriveSourceType(entries),
        plugin: DEVOPS_PLUGIN,
        platform: projected.host?.platform ?? process.platform,
        statSync,
        admit: (request) => guard.admit(request),
      }),
    });
  };

  // 命令面是可选的：宿主没装 commands 时不算故障，但状态必须可见。
  const entryStatus = commandFaceStatus(ctx);
  let callSeq = 0;
  let currentChangeId = null;

  /** 绑定当前会话变更号（三条路径共用，见 D 方案 §6）：空值不是绑定，不覆盖已有值。 */
  const bindChangeId = (value) => {
    const id = typeof value === 'string' ? value.trim() : '';
    if (id !== '') currentChangeId = id;
  };

  /**
   * `change.read` 的归一投影（与上下文卡同一映射，不复制第二份）。
   *
   * 读成功但记录归一失败时**不抛**：`normalized=null`、`normalize_error=<原因码>`，
   * `raw` 照常返回——读事实成功了，只是我们解读不了；抛错会把"读到了但格式不认识"
   * 误报成"没读到"。
   */
  const normalizeChangeFacts = (envelope, target) => {
    if (envelope?.action !== 'change.read') return envelope;
    const facts =
      envelope.facts !== null && typeof envelope.facts === 'object' && !Array.isArray(envelope.facts)
        ? envelope.facts
        : {};
    const raw = facts.raw;
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ...envelope, facts: { normalized: null, raw: raw ?? null, normalize_error: null } };
    }
    let normalized = null;
    let normalizeError = null;
    try {
      normalized = displayableChange(
        normalizeChangeRecord(raw, {
          at: envelope.observed_at,
          sourceRevision: envelope.source_revision,
          sourceType: flowDescribed?.sourceType ?? 'mock',
          expectedId: target,
        }),
      );
    } catch (error) {
      normalizeError = typeof error?.code === 'string' && error.code !== '' ? error.code : 'UNKNOWN_ERROR';
    }
    return { ...envelope, facts: { normalized, raw, normalize_error: normalizeError } };
  };

  // 同源配置页端点（GET 快照 / POST 保存）。`webServer` 是可选服务：缺失、晚到、
  // 或同前缀已被别的实例占用时都只降级——绝不因为"页面挂不上"塌掉工具面与流程面。
  // 注册一步幂等：宿主已就绪时立即挂；未就绪时经 `ctx.inject` 等它就绪再挂（直接读 ctx.get 会拿到 undefined）。
  // 启动自检（r18）：用户点击才跑，固定 `--version`、短超时、不经 shell。
  // 装配期、发现、`describe()` 都不会碰它——打开设置页不该产生外部执行。
  const selfCheckRunner = createSelfCheckRunner();
  const cliApi = createCliApi({
    access,
    // 自检器的输入是**已解析**的入口与解析结论：解析阶段已判定起不来的入口不必真跑一次。
    selfCheck: () => service.selfCheck(),
    // 刷新与工具侧共用同一个单点（AC-6）：路由不再自己调 `access.snapshot({refresh})`。
    snapshot: ({ refresh } = {}) => withReadiness(refresh === true ? refreshSnapshot() : access.snapshot()),
    // 保存走 service 端口：只有它知道"写成功后要重建读面"，也才有 `applied` 可透传（§3.4）。
    save: (options) => service.saveCliConfig(options),
    // IAM CLI 状态（issue #1203）：每次 GET 优先从 runtime-deps 解析并重探测认证状态。
    iamReadiness: iamCliCheckerOf(ctx),
  });
  const cliRoute = toNodeRoute(cliApi);
  // 会话起始变更选择器（r19）读的是**同一条只读链路**：同一策略门禁、同一适配器、同一原因词表。
  const changesApi = createChangesApi({
    list: () => service.read({ action: 'change.list', target: CHANGES_READ_TARGET }),
  });
  const changesRoute = toChangesRoute(changesApi);
  // 会话起始选择器的提示词模板（r20）：只从补丁层 `config.promptTemplate` 读取，页面不提供写入口。
  // 维护者改 YAML 后重载 profile 生效；非法值在装配期就被 schema 拦下，不会流到这里。
  const promptRoute = toPromptRoute(createPromptApi({
    resolve: () => {
      const effective = promptTemplateOf(config);
      // 配置写了但不合法（缺占位符/超长）：用默认值兜底，同时把原因交给页面与 curl。
      const raw = config?.[PROMPT_FIELD];
      const checked = typeof raw === 'string' && raw !== '' ? validatePromptTemplate(raw) : null;
      return checked !== null && checked.ok !== true ? { ...effective, warning: checked.message } : effective;
    },
  }));
  let routeState = 'no-webserver';
  let disposeRoute = null;
  const mountCliRoute = (scope) => {
    if (disposeRoute !== null) return;
    const server = (scope ?? ctx)?.get?.('webServer') ?? null;
    if (server === null || server === undefined || typeof server.register !== 'function') return;
    const registered = [];
    try {
      for (const route of [
        { path: CLI_API_PREFIX, handler: cliRoute, description: 'forge-devops 命令行配置（只读快照 / 保存）' },
        { path: CHANGES_ROUTE_PATH, handler: changesRoute, description: 'forge-devops 变更清单（只读选择器）' },
        { path: PROMPT_ROUTE_PATH, handler: promptRoute, description: 'forge-devops 变更提示词模板（只读下发）' },
      ]) {
        const off = server.register({ kind: 'prefix', ...route });
        registered.push(typeof off === 'function' ? off : () => {});
      }
      disposeRoute = () => {
        for (const off of registered) off();
      };
      routeState = 'registered';
    } catch {
      // 两笔注册不是事务：后一笔失败时把前一笔撤掉；冲突本身不抛（状态可见，页面显示"端点不可用"）。
      for (const off of registered) off();
      routeState = 'conflict';
    }
  };
  mountCliRoute(ctx);
  const disposeInject =
    typeof ctx.inject === 'function' ? ctx.inject(['webServer'], (host) => mountCliRoute(host)) : null;

  /** 按动作调协作者上的同名方法；缺方法同样是显式失败，而不是静默成功。 */
  const callFlow = async (operation, method, input) => {
    if (flow === null) {
      // 重建失败后的降级态：明确不可用且**零调用**（AC-10），不退回旧流程、不按旧路径 spawn。
      throw new DevopsReadError(
        FLOW_REASONS.UNAVAILABLE,
        `流程协作者当前不可用（上次刷新失败），${operation} 未执行`,
        { operation, reason: CLI_REASONS.REBUILD_FAILED, next: CLI_PAGE_HINT },
      );
    }
    if (typeof flow[method] !== 'function') {
      throw new DevopsReadError(
        FLOW_REASONS.MISSING_METHOD,
        `流程协作者缺少 ${method}（${operation} 不执行）`,
        { operation, method },
      );
    }
    return flow[method](input);
  };

  /**
   * 保存回执：`snapshot` 一律带就绪投影；`applied` 单独表达"运行面是否真的用上了"。
   * 形状保持最小：已应用是精确的 `{ok:true}`，页面按它选文案。
   */
  const savedReply = (result, applied) => ({
    ...result,
    snapshot: withReadiness(result.snapshot),
    applied,
  });

  /**
   * 判定"已保存的新值是否真的在运行面生效"（r16 / PR #215 review §3.4）。
   *
   * - 宿主注入 flow/reader：运行面不由本层重建，任何"相等"都证明不了它采用了新值，
   *   报 `APPLY_UNVERIFIED`（`ok:false` 但**不降级**——宿主的读面还在正常服务）。
   * - 合并态为空：区分"合法清除最后一个入口"（NOT_FOUND，属正常不可用）与
   *   "配置存在但读不出来"（INVALID，写成功、未生效，原因在配置）。
   * - 合并态非空：只有本层流程在用（`configured`）且写入的每个值都出现，才算已应用。
   */
  const appliedOf = (next, fields) => {
    if (ownedFlow === false || isReaderLike(injectedReader)) {
      return { ok: false, reason: CLI_REASONS.APPLY_UNVERIFIED };
    }
    if (next.cliConfig === null) {
      const reason = access.describe().reason;
      if (reason === CLI_REASONS.NOT_FOUND) return { ok: true, active: false };
      if (reason === CLI_REASONS.INVALID) return { ok: false, reason: CLI_REASONS.INVALID };
      return { ok: false, reason: CLI_REASONS.REBUILD_FAILED };
    }
    const merged = next.cliConfig;
    const matches = Object.entries(fields ?? {}).every(
      ([key, value]) => value === null || String(merged[key] ?? '') === String(value),
    );
    if (next.configured === true && matches) return { ok: true };
    return { ok: false, reason: CLI_REASONS.REBUILD_FAILED };
  };

  const service = {
    /** 只读动作清单（写动作永不出现在这里）。 */
    readActions: () => [...READ_ACTIONS],
    /** 已注册的工具名（模型可见面）：3 条 dop 工具，枚举只有 `tools.mjs` 一份。 */
    toolNames: () => [...DEVOPS_TOOLS],
    /** 当前状态：没有可用适配器时为 `no-reader`（可见地 fail closed）。 */
    status: () => (reader === undefined ? 'no-reader' : 'ready'),
    /** 命令行配置的**脱敏**描述（origin / 缺哪一层 / 指引文案，不含路径与 endpoint）。 */
    cliStatus: () =>
      Object.freeze({
        ...access.describe(),
        // 重建失败后读面已明确不可用：状态与下一次工具调用同结论（AC-10），不能还报 ready。
        ...(flow === null
          ? {
              ready: false,
              reason: CLI_REASONS.REBUILD_FAILED,
              guidance: degradedUnavailable().message,
            }
          : {}),
        route: routeState,
      }),
    /** 配置页快照（含命中路径）：只给同源 GET 路由与页面，不进工具信封、不进日志（AC-10）。 */
    cliSnapshot: ({ refresh } = {}) => withReadiness(refresh === true ? refreshSnapshot() : access.snapshot()),
    /**
     * 保存配置：revision 栅栏、字段校验、写后回读都在 `cli-access`（本层不重算、不猜默认值）。
     *
     * 写成功之后的"应用了没有"是三态（r16 / PR #215 review §3.4）：
     * ① 运行面确是本层重建的流程 → 合并态里真的出现新值才算已应用；
     * ② 运行面归属宿主注入的 flow/reader → 无法验证，如实报 `APPLY_UNVERIFIED`，既不谎报已生效，
     *    也不降级宿主仍在使用的读面；
     * ③ 最后一个 CLI 入口被合法清除 → 运行时明确"没有入口"，是有意的不可用，不是重建故障。
     * 合并态相等本身只说明"配置层是这个值"，不足以证明 ①。
     */
    saveCliConfig: async ({ revision, fields } = {}) => {
      const result = await access.save({ revision, fields });
      if (result?.ok !== true) return result;
      // 写成功即重算读面（AC-8「保存后立刻生效」）：重建包内那份流程，注入的那份不碰。
      // 重建失败**不能**吞掉"已保存"这个结论，也不能谎报"已应用"：两者分开报（§3.4）。
      let next = null;
      try {
        next = syncFaces({ rebuild: true });
      } catch {
        degradeFaces();
        return savedReply(result, { ok: false, reason: CLI_REASONS.REBUILD_FAILED });
      }
      const applied = appliedOf(next, fields);
      // 只有"确实重建失败"才降级；合法清除与宿主注入都不是本层能修的重建故障。
      if (applied.ok === false && applied.reason === CLI_REASONS.REBUILD_FAILED) degradeFaces();
      return savedReply(result, applied);
    },
    /**
     * 页面「启动自检」（r18）：用已解析的入口跑一次固定 `--version`。
     *
     * 结论只在这里产生一次，页面与（未来的）诊断面共用：`state/ok/started/reason/exitCode/output`。
     * 三个入参都来自解析阶段——`bin` 为空说明根本没解析出入口，`spawnable:false` 说明解析明确
     * 判过"这是起不来的包装脚本"，两种都不必先起个子进程再失败。
     */
    selfCheck: async () => {
      const snapshot = access.snapshot();
      const entry = snapshot?.entries?.dopBin ?? {};
      const binPath = typeof entry.path === 'string' && entry.path !== '' ? entry.path : null;
      const knownUnspawnable = binPath !== null && access.ready !== true && access.reason === CLI_REASONS.INVALID;
      const report = await selfCheckRunner.check({
        bin: binPath,
        ...(typeof entry.form === 'string' ? { form: entry.form } : {}),
        ...(knownUnspawnable ? { spawnable: false } : {}),
      });
      return describeSelfCheck(report);
    },
    /** 页面「重新发现」：走刷新单点（发现 → 重建读面 → 同源出响应；工具调用仍不触发扫描，AC-4）。 */
    rediscover: () => refreshSnapshot(),
    /** 命令面状态：`registered` 或 `no-command-face`（工具面照常可用）。 */
    entryStatus: () => entryStatus,
    /** 当前会话绑定的变更号（入口 / 读成功 / 卡片 ready 三条路径写入；产物落盘依赖它）。 */
    changeId: () => currentChangeId,
    /**
     * 执行一次只读查询（typed runner：`change.read` / `change.list`）。适配器返回什么都由
     * `normalizeReadResult` 规整：退出码不算事实，缺结构化状态或缺来源版本一律 `unknown`。
     *
     * `change.read` 成功后额外做两件事：把原始记录归一成与上下文卡同一份显示形状（失败不抛，
     * 写 `normalize_error`），并把 target 绑定为当前会话变更号——这样 Web 会话不依赖命令面
     * 也能落盘产物。
     */
    read: async ({ action, target, status } = {}) => {
      if (reader === undefined) {
        // 原因码不加码（仍是 NO_READER，工具信封与既有用例一致）：细因、已查类别与页面指引放 detail。
        if (cliUnavailable !== null) {
          throw new DevopsReadError(cliUnavailable.code, cliUnavailable.message, {
            action,
            ...cliUnavailable.detail,
          });
        }
        throw new DevopsReadError(READ_REASONS.NO_READER, '没有可用的只读适配器（按关闭处理）', { action });
      }
      // 先判动作与目标，再碰适配器：未登记动作不得产生任何调用。
      assertReadRequest(action, target);
      const requestedTarget = typeof target === 'string' ? target.trim() : target;
      const assertCurrent = action === 'change.list' ? requireEmployeeSession(ctx) : undefined;
      // 同一 admission：策略等待不能把旧请求移交给新会话。
      let admitted;
      try {
        admitted = await policy.executeAction(
          ctx,
          action,
          {
            name: 'devops.read',
            arguments: { target: requestedTarget },
            agent: undefined,
            callId: `devops-read-${(callSeq += 1)}`,
            signal: undefined,
          },
          async () => {
            assertCurrent?.();
            return normalizeReadResult({
              action,
              target: requestedTarget,
              result: await reader.read({ action, target: requestedTarget, status }),
            });
          },
        );
      } finally {
        // Covers policy settlement and the same service surface for injected readers.
        assertCurrent?.();
      }
      if (admitted !== null && typeof admitted === 'object' && admitted.kind === 'error') {
        throw new DevopsReadError(
          READ_REASONS.POLICY_DENIED,
          String(admitted.text ?? '策略拒绝了这次只读查询'),
          { action },
        );
      }
      const result = action === 'change.read' ? normalizeChangeFacts(admitted, requestedTarget) : admitted;
      // 只在读成功（envelope status=succeeded）时绑定：失败仍要能重试，不留下半绑定状态。
      // 读回记录自报的号与请求号不符时（归一阶段判 `CONTEXT_REASONS.ID_MISMATCH`）同样不绑：绑定代表"会话读到的就是这条"，
      // 信封说成功但记录是别的变更，绑上去等于把别人的变更当成本次目标。
      //
      // 这里的判据与 `context` / `startFromChange` 的 `cardReadyFor` **不同，且是有意为之**：
      // 那两处拿到的是上下文卡，卡自带"就绪 + 自报号"可供 fail-closed 判定；`change.read` 是信封投影，
      // 没有卡片状态可比，设计约定"读成功即绑定"（docs/design/plugins/forge-devops.md §5.1）。
      // 因此：`normalize_error` 为其他原因码（如记录缺必填字段）时**仍然绑定**——解读不了不等于读到的是别的变更；
      // 绑的是请求方给的号（`read` 路径只校验动作登记与非空 target，**不**校验 CHANGE_ID_PATTERN），
      // 只有能确认记录自报号不同（ID_MISMATCH）时才收回。
      if (
        action === 'change.read' &&
        result?.status === 'succeeded' &&
        result?.facts?.normalize_error !== CONTEXT_REASONS.ID_MISMATCH
      ) {
        bindChangeId(requestedTarget);
      }
      return result;
    },
    /**
     * 聚合读：一次取回变更记录与上下文卡（不做多次往返拼事实）。
     * 绑定判据与命令入口共用 `cardReadyFor`：卡片就绪且自报号匹配才绑定（issue #342）。
     */
    context: async (input = {}) => {
      // 目标号与 flow 共用同一实现（`requestedTargetOf`），不在这里再写一份取号规则。
      const requestedTarget = requestedTargetOf(input);
      const result = await callFlow('change.context', 'context', input);
      if (cardReadyFor(result, requestedTarget)) bindChangeId(requestedTarget);
      return result;
    },
    /**
     * 受控写：把分析后的标题/描述/验收标准回写到**当前会话已读到的那条变更**。
     *
     * 三层前置：绑定校验（先读再写，目标必须等于 currentChangeId）→ 策略门禁
     * （`change.clarification.write`，默认未登记即拒绝、零子进程）→ 适配器固定 argv + 回读。
     * 返回值是适配器的结果三态（done / failed / unknown），退出码 0 不当成功。
     */
    changeUpdate: async ({ target, summary, description, aiAc, agent, signal, callId } = {}) => {
      const id = typeof target === 'string' ? target.trim() : '';
      if (currentChangeId === null) {
        throw new DevopsReadError(
          FLOW_REASONS.MISSING_CHANGE_ID,
          '尚未读取任何变更，写回不执行（先读该变更再写）',
          { action: FLOW_ACTIONS.CHANGE_UPDATE },
        );
      }
      if (id === '' || id !== currentChangeId) {
        throw new DevopsReadError(
          FLOW_REASONS.TARGET_NOT_BOUND,
          `写回目标 ${id || '(空)'} 与当前会话已读到的变更 ${currentChangeId} 不一致`,
          { target: id, bound: currentChangeId },
        );
      }
      const admitted = await policy.executeAction(
        ctx,
        FLOW_ACTIONS.CHANGE_UPDATE,
        {
          name: 'devops.change.update',
          // 变更号同时进 parameters 供确认卡片与审计摘要定位，正文走私有通道、审计只记摘要。
          arguments: { target: id, changeId: id },
          // 正文走私有通道过内容闸；审计只记摘要。
          content: { title: summary, body: description, ...(aiAc === undefined || aiAc === '' ? {} : { text: aiAc }) },
          ...(agent === undefined ? {} : { agent }),
          ...(signal === undefined ? {} : { signal }),
          // 宿主调用标识优先：同一次调用的重试才能命中策略侧的复用判定；
          // 缺省时才回落到合成 id（每次新 id ⇒ 每次重新确认，fail-closed）。
          callId: (typeof callId === 'string' && callId.trim() !== '' ? callId.trim() : `devops-write-${(callSeq += 1)}`),
        },
        async () => callFlow('change.update', 'changeUpdate', { changeId: id, summary, description, aiAc }),
      );
      if (admitted !== null && typeof admitted === 'object' && admitted.kind === 'error') {
        throw new DevopsReadError(READ_REASONS.POLICY_DENIED, String(admitted.text ?? '策略拒绝了这次写回'), {
          action: FLOW_ACTIONS.CHANGE_UPDATE,
          // 确认码随拒绝一起交给调用方：人工取消、超时与无应答端必须可区分。
          ...(typeof admitted.code === 'string' && admitted.code.trim() !== '' ? { policyCode: admitted.code.trim() } : {}),
        });
      }
      return admitted;
    },
    /** 产物落盘：唯一出口 `artifacts.mjs`；变更号来自绑定（未绑定则拒绝，不猜）。 */
    artifactWrite: async ({ repoRoot, kind, body, data, meta } = {}) => {
      if (typeof currentChangeId !== 'string') {
        throw new DevopsReadError(
          FLOW_REASONS.MISSING_CHANGE_ID,
          '尚未绑定变更号，产物落盘不执行',
          { kind },
        );
      }
      return writeArtifact({ repoRoot, changeId: currentChangeId, kind, body, data, meta });
    },
    /**
     * 入口：取回上下文卡并**只在卡片就绪时**绑定变更号（阻塞、失败与空响应保留上一次绑定）。
     * 注入的协作者形状不完整时返回结构化拒绝，而不是让命令面显示 INTERNAL——原因必须可见。
     */
    startFromChange: async (changeId) => {
      if (flow === null || typeof flow.startFromChange !== 'function') {
        return {
          ok: false,
          reason: flow === null ? FLOW_REASONS.UNAVAILABLE : FLOW_REASONS.MISSING_METHOD,
          detail:
            flow === null
              ? '流程协作者当前不可用（上次刷新失败），未取回平台事实'
              : `流程协作者缺少 startFromChange（${FLOW_KEY}），未取回平台事实`,
          text: '上下文卡未产出：不进入澄清/计划/实现步骤。',
        };
      }
      const card = await flow.startFromChange({ changeId });
      if (cardReadyFor(card, changeId)) bindChangeId(changeId);
      return card;
    },
    config,
  };

  const disposeProvide = ctx.provide(SERVICE_KEY, service);
  // 自建的协作者也提供出去：宿主侧其它插件（或后续 reload）能看到同一个实例，而不是各装配各的。
  // `FLOW_KEY` / `READER_KEY` 的当前引用由 `provideFaces()` 维护（保存/刷新后会换成新实例）。
  // 工具进模型可见面，走与其它业务工具同一条门禁管线；没有 tools 服务就只暴露服务、
  // 不注册工具（宿主差异显式可见，而不是静默注册到别处）。
  const disposers =
    typeof ctx.tools?.register === 'function'
      ? buildDevopsTools(service).map((definition) => ctx.tools.register(definition))
      : [];
  // 命令面：`commands` 服务缺失时 registerEntry 返回空函数，entryStatus 已报 no-command-face。
  const disposeCommand = registerEntry(ctx, service);
  const disposeCredential = registerDevopsCredential(ctx);
  const teardown = () => {
    disposeCredential?.();
    disposers.forEach((dispose) => dispose?.());
    disposeCommand?.();
    disposeRoute?.();
    disposeInject?.();
    flowProvideOff?.();
    readerProvideOff?.();
    disposeProvide?.();
    currentChangeId = null;
  };
  // Cordis 以 `new` 运行普通函数插件，返回值不当作 effect 收集；显式登记卸载。
  ctx.effect?.(() => teardown);
  return teardown;
}
