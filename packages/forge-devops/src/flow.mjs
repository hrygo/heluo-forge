/**
 * 流程组合根（D-1 / r10）：把「运行时配置 → 唯一子进程出口 → dop 适配器 → 只读面 → 上下文卡」串起来。
 *
 * r10（devops / gitee 按平台收敛）砍掉了本模块的写端口：`issueWrite` / `prWrite` 以及判定
 * 「承建仓库」的 `repository-resolver` / `repo-ref` / `actions` 全部删除，理由是同一事实由
 * `@heluo/forge-gitee` 唯一实现——同装时不能有两套仓库事实来源。于是流程只剩三件事：
 *
 * 1. **一次聚合**：`dop change view --json` 取一条变更记录，归一成契约形状；
 * 2. **失败只降级**：子查询失败进 unknowns（field/reason/command），卡照样产出并标 blocked，
 *    不伪造事实；仓库侧的未知项显式指向 Gitee 工具，不在本包猜第二个答案；
 * 3. **配置缺失不是异常**（AC-22）：没有运行时环境时 flow 仍然装配，`startFromChange` 产出
 *    blocked 的上下文档并把 `CONFIG_MISSING` 记进未知项，一个子进程都不发起。
 *
 * 依赖方向只有一个：`flow → (runner, dop-adapter, change-context, read)`。工具层永远拿不到 runner。
 *
 * `ctx` 提供清单查询的员工会话与业务凭据。策略准入仍由装配层负责，本模块不复制策略。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';

import { createCliRunner } from './cli-runner.mjs';
import { formatHeluoForgeWarning, hostSessionOf, resolveHeluoForgeTarget, withHeluoForgeEnv } from './heluo-forge-target.mjs';
import { createDevopsResolveChildEnv, getOptionalBroker } from './credential-descriptor.mjs';
import { createDopAdapter } from './dop-adapter.mjs';
import { describeRuntimeConfig, ENV_KEYS, resolveRuntimeConfig } from './runtime-config.mjs';
import {
  buildContextCard,
  externalRepoFacts,
  normalizeChangeRecord,
  renderContextCard,
} from './change-context.mjs';
import { createDevopsReader, DevopsReadError, READ_REASONS } from './read.mjs';
import { requireEmployeeSession } from './employee-session.mjs';
import { parseChangeId } from './entry.mjs';

/** 装配期诊断：定位不到 heluo-forge 时告警，不阻塞装配，也不输出本机绝对路径。 */
export function warnMissingHeluoForge(ctx) {
  const target = resolveHeluoForgeTarget({
    env: process.env,
    platform: process.platform,
    fs: { statSync, readdirSync, readFileSync },
  });
  const warning = formatHeluoForgeWarning(target, { product: 'forge-devops', consumer: 'dop' });
  if (warning === null) return;
  try { ctx?.logger?.warn?.(warning); } catch { /* optional diagnostic */ }
}

/** 流程面自己的拒绝原因；平台动作四状态之外的值只用于"没走到平台"的早退。 */
export const FLOW_REASONS = Object.freeze({
  CONFIG_MISSING: 'CONFIG_MISSING',
  CONFIG_INVALID: 'CONFIG_INVALID',
});

const text = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * 取号口径的唯一实现：`target` 非空优先，否则回退 `changeId`。
 *
 * 入口、装配层与流程共用这一处，避免两处各写一份 `target || changeId` 后慢慢分叉，
 * 出现"读的是 A 号、绑的是 B 号"。
 */
export function requestedTargetOf(input = {}) {
  const target = text(input?.target);
  return target === '' ? text(input?.changeId) : target;
}

const asArray = (value) => (Array.isArray(value) ? value : []);

/** 把适配器抛出的错误压成卡里的一条未知项；错误码原样保留，便于对照门禁目录。 */
function unknownOf(error, field) {
  const code = text(error?.code) || text(error?.reason) || 'UNKNOWN_ERROR';
  const command = text(error?.detail?.command);
  return { field, reason: code, command: command === '' ? null : command };
}

/**
 * `config` 传 `resolveRuntimeConfig` 的结果或裸配置（显式覆盖）；都没有时读进程环境。
 * 环境也没有就按 CONFIG_MISSING 处理：不猜默认值、不读 PATH（AC-22）。
 * 环境读取只发生在这里（装配层只传显式配置），顺序是"显式 > env > fail closed"。
 */
function normalizeResolution(config, env) {
  if (config !== null && typeof config === 'object') {
    return config.ok === false ? config : { ok: true, value: config };
  }
  const source =
    env !== null && typeof env === 'object'
      ? env
      : typeof process === 'object' && process.env !== undefined
        ? process.env
        : null;
  if (source !== null) return resolveRuntimeConfig(source);
  return { ok: false, reason: FLOW_REASONS.CONFIG_MISSING, missing: [ENV_KEYS.dopBin] };
}

/**
 * 有完整配置才建端口：runner 是唯一子进程出口，dop 只暴露固定 argv。
 *
 * 不再有 `gh` 端口——仓库 / Issue / PR 的读写在 `@heluo/forge-gitee`，这里连 import 都不该出现。
 */
export function createPorts({
  ctx, runtime, execFile, now, resolveChildEnv = null, processEnv = undefined, env = undefined,
}) {
  // 注入环境必须同时是子进程基线环境：只把它喂给托管解析会让 standalone 的
  // `DEVOPS_API_KEY`（以及 `env` 里的代理/CA）到不了子进程。
  const runner = createCliRunner({
    execFile,
    timeoutMs: runtime.timeoutMs,
    resolveChildEnv,
    ...(env === undefined ? {} : { env }),
    ...(processEnv === undefined ? {} : { processEnv }),
  });
  return {
    runner,
    dop: createDopAdapter({
      runner, dopBin: runtime.dopBin, dopEndpoint: runtime.dopEndpoint, now,
      requireListSession: () => requireEmployeeSession(ctx),
    }),
  };
}

/**
 * 流程协作者工厂。
 *
 * @param {object} [options]
 * @param {object|null} [options.ctx] 宿主 ctx，提供当前员工会话与业务凭据。
 * @param {object|null} [options.policy] 策略服务（同上；只读准入在装配层的 `service.read`）。
 * @param {object|null} [options.guard] 门禁适配（同上；写路径已迁到 forge-gitee）。
 * @param {object|null} [options.config] `resolveRuntimeConfig` 的结果或裸配置。
 * @param {object|null} [options.env] 进程环境；与 config 二选一。
 * @param {object|string|null} [options.unavailable] 装配层给的不可用信封（`{code,message,detail}`）或原因字符串。
 *   有信封时只读面按信封失败（`detail.reason` 带细因）。
 * @param {Function} [options.execFile] 子进程注入点（离线用例用假实现）。
 * @param {Function} [options.now] 时间注入点，默认 ISO 字符串。
 */
export function createDevopsFlow({
  ctx = null,
  policy = null,
  guard = null,
  config = null,
  env = null,
  unavailable = null,
  execFile,
  now = () => new Date().toISOString(),
  platform = process.platform,
  fs = { statSync, readdirSync, readFileSync },
} = {}) {
  // 保持装配签名；策略准入由调用方执行。
  void policy;
  void guard;

  // 注入的 `env` 是覆盖项而不是宿主环境的替代：只拿它当基线会让子进程丢掉
  // PATH/HOME 等宿主变量（`dopBin` 可写裸名、Go CLI 要读 HOME），与 gitee 的
  // `{ ...process.env, ...overrides }` 语义对齐。
  const baseEnv = env === null || env === undefined ? process.env : { ...process.env, ...env };
  const resolution = normalizeResolution(config, baseEnv);
  const runtime = resolution.ok === true ? resolution.value : null;
  const sourceType = text(runtime?.sourceType) === '' ? 'mock' : runtime.sourceType;
  // 可用性优先：调用方直接给的原因字符串/信封压过解析结果（装配层已做过三层合并，解析结论只是兜底）。
  const reasonOverride = typeof unavailable === 'string' && unavailable !== '' ? unavailable : null;
  const unavailableReason = resolution.ok === true ? null : (reasonOverride ?? resolution.reason);
  const resolveChildEnv = createDevopsResolveChildEnv({
    // 惰性取 broker：装配完成时 IAM 可能尚未 provide，不能把 null 固化进整条流程。
    getBroker: () => getOptionalBroker(ctx),
    processEnv: baseEnv,
  });
  const cliTarget = resolveHeluoForgeTarget({ env: baseEnv, platform, fs });
  const cliTargetEnv = withHeluoForgeEnv({
    env: baseEnv,
    platform,
    target: cliTarget,
    session: hostSessionOf(baseEnv, platform),
  });
  const ports = runtime === null
    ? null
    : createPorts({ ctx, runtime, execFile, now, resolveChildEnv, processEnv: baseEnv, env: cliTargetEnv });
  const reader = createDevopsReader({
    ports,
    reason: unavailableReason ?? FLOW_REASONS.CONFIG_MISSING,
    unavailable,
  });

  /**
   * 一次聚合：只取 dop 变更这一条事实。
   *
   * 承建仓库与关联 Issue/PR **不在这里判定**：`externalRepoFacts()` 给出 `unknown` +
   * `REPO_FACTS_EXTERNAL` + 下一步（`forge_gitee_repository_read` / `forge_gitee_issue_read`），
   * 由 Gitee 工具回答。本函数因此不会出现第二个仓库事实来源，也不会凭变更号文本猜仓库。
   */
  async function gather({ changeId }) {
    const unknowns = [];
    const sources = [];
    let change = null;

    if (ports === null) {
      unknowns.push({ field: 'dop.change.view', reason: unavailableReason ?? FLOW_REASONS.CONFIG_MISSING, command: null });
    } else {
      try {
        const read = await ports.dop.readChange({ changeId });
        change = normalizeChangeRecord(read.raw, {
          at: read.observed_at,
          sourceRevision: read.source_revision,
          sourceType,
          expectedId: changeId,
        });
        sources.push({
          kind: 'dop',
          command: read.command,
          at: read.observed_at,
          sourceRevision: read.source_revision,
          sourceType,
        });
      } catch (error) {
        unknowns.push(unknownOf(error, 'dop.change.view'));
      }
    }

    const building = externalRepoFacts();
    const card = buildContextCard({
      changeId,
      change,
      building,
      related: { issues: [], prs: [] },
      sources,
      unknowns,
    });
    return { changeId, change, building, sources, unknowns, card, text: renderContextCard(card) };
  }

  function payloadOf(gathered) {
    return {
      ok: true,
      status: gathered.card.status,
      changeId: gathered.changeId,
      context: gathered.card,
      text: gathered.text,
      building: gathered.building,
      related: gathered.card.related,
      sources: gathered.sources,
      unknowns: gathered.unknowns,
      sourceType,
      config: describeRuntimeConfig(resolution),
    };
  }

  /** 取事实：入口与上下文卡工具共用同一条路径，避免两处绑定规则不同。 */
  async function readChange(rawChangeId) {
    const parsed = parseChangeId(rawChangeId);
    if (!parsed.ok) {
      return {
        ok: false,
        reason: parsed.reason,
        expectedFormat: parsed.expectedFormat,
        detail: '参数不是单个系统变更号，未取回平台事实',
        text: '上下文卡未产出：请给出一个系统变更号（例如 CHG-2026-0042）。',
      };
    }
    return payloadOf(await gather({ changeId: parsed.changeId }));
  }

  return Object.freeze({
    name: 'forge-devops-flow',
    /** 只报"配没配"，不回显值（AC-22）。 */
    describe: () =>
      Object.freeze({
        configured: runtime !== null,
        reason: unavailableReason,
        missing: resolution.ok === true ? [] : asArray(resolution.missing),
        invalid: resolution.ok === true ? [] : asArray(resolution.invalid),
        sourceType,
        ...describeRuntimeConfig(resolution),
      }),
    reader,
    startFromChange: async ({ changeId } = {}) => readChange(changeId),
    context: async (input = {}) => readChange(requestedTargetOf(input)),
    /**
     * 受控写的执行面：门禁/confirm/绑定在装配层，这里只把三个字段交给固定 argv。
     * 未配置运行时环境时抛 `NO_READER`（零子进程），与只读面同一条 fail-closed 语义。
     */
    changeUpdate: async ({ changeId, summary, description, aiAc } = {}) => {
      if (ports === null) {
        throw new DevopsReadError(READ_REASONS.NO_READER, '运行时配置不可用，写回不执行', {
          action: 'change.clarification.write',
        });
      }
      return ports.dop.updateChange({ changeId, summary, description, aiAc });
    },
  });
}
