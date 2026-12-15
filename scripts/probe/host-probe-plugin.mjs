/**
 * A01 (#20) 宿主扩展点探针插件。
 *
 * 在真实 DSH 宿主进程内挂载，用宿主自己的工具管线跑断言：guard 单调拒绝、
 * `tools/pre-execute` 异步决策、agent-less `ask` 降级、`tools/result` 观察者异常、
 * 卸载清理、命令面是否独立于工具管线、`approval` 的 `never` 策略。
 *
 * 只用公开服务（ctx.tools / ctx.commands / ctx.approval），不读私有字段；
 * 拟定结果写 DSH_HOST_PROBE_OUT，随后退出进程（探针 profile 专用，不改宿主行为）。
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const name = 'forge-host-probe';
export const inject = ['tools', 'agents'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const textOf = (result) =>
  Array.isArray(result?.content) ? result.content.map((part) => part?.text ?? '').join(' ').trim() : '';
const okValue = (label) => ({ text: `${label} ran` });
const errorOf = (result) => (result?.error === undefined ? undefined : { code: result.error.code, message: result.error.message });

const parentAgentOf = (handle) => handle?.agent ?? handle;

/**
 * 最小单次派发（AC-7）：`.dsh-version` 固定的目标宿主中，
 * `@deepseek-ai/dsh-tools` 接收原始工具调用批次，并按 callId 返回结果。
 * 返回形状不符合目标宿主契约时必须报错，不能把缺失结果当成成功。
 *
 * @param {{tools:{execute:Function}}} ctx 宿主上下文（探针或子代理的上下文均可）
 * @param {string} toolName 目标工具名
 * @param {object} [args] 已解析的工具参数
 * @param {{signal?:AbortSignal, callId?:string, agent?:object}} [options] 调用标识与中止信号
 * @returns {Promise<{isError:boolean,text:string,error?:object,shape:object}>}
 */
export async function dispatchTool(ctx, toolName, args = {}, options = {}) {
  const { signal = new AbortController().signal, callId, agent } = options ?? {};
  const id = typeof callId === 'string' && callId !== '' ? callId : `probe-${toolName}`;
  const input = {
    calls: [{ type: 'tool-call', id, name: toolName, arguments: JSON.stringify(args ?? {}) }],
    signal,
  };
  if (agent !== undefined) input.agent = agent;
  const batch = await ctx.tools.execute(input);
  const result = batch?.results?.length === 1 && batch.results[0]?.callId === id
    ? batch.results[0].result
    : undefined;
  if (typeof result?.isError !== 'boolean' || !Array.isArray(result.content)) {
    throw new Error(`tools.execute returned an invalid result for ${id}`);
  }
  return {
    isError: result.isError,
    text: textOf(result),
    error: errorOf(result),
    shape: describeDispatchShape(result),
  };
}

/** 只读记录返回形状，写进 `probe-raw.json` 作为契约证据（additive，不参与判定）。 */
function describeDispatchShape(result) {
  return {
    kind: result === null ? 'null' : Array.isArray(result) ? 'array' : typeof result,
    keys: result !== null && typeof result === 'object' ? Object.keys(result) : [],
    resultsLength: Array.isArray(result?.results) ? result.results.length : null,
  };
}

function probeTool(toolName, body) {
  return {
    name: toolName,
    description: `probe tool ${toolName}`,
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string' },
      },
      required: [],
      additionalProperties: false,
    },
    // `register` requires output { schema, render }: the body value is validated
    // against the schema, and `render` projects it into the result `content`.
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
      render: (_args, value) => [{ type: 'text', text: value.text }],
    },
    execute: body,
  };
}

/** A minimal session stand-in good enough for the approval service's documented reads. */
function stubSession() {
  const events = [{ seq: 0, type: 'turn/start' }];
  return {
    get seq() {
      return events.length;
    },
    eventAt: (seq) => events[seq],
    snapshotEvents: (start = 0, end = events.length) => events.slice(start, end),
    append: (type, data) => { const event = { seq: events.length, type, data }; events.push(event); return event; },
  };
}

export function apply(ctx) {
  const dir = process.env.DSH_HOST_PROBE_DIR ?? process.cwd();
  const out = process.env.DSH_HOST_PROBE_OUT ?? join(dir, 'probe-raw.json');
  mkdirSync(dir, { recursive: true });

  const checks = [];
  const blocked = [];
  let dispatchShape = null;
  const step = async (id, run) => {
    try {
      const { ok, detail } = await run();
      checks.push({ id, ok: ok === true, detail });
    } catch (error) {
      checks.push({ id, ok: false, detail: { threw: String(error?.message ?? error) } });
    }
  };

  const main = async () => {
    let seq = 0;
    const signal = new AbortController().signal;
    const dispatch = async (toolName, args = {}) => {
      // sdk profile 的宿主在 stdin EOF 后开始卸载，偶尔会让一次派发落在失活窗口
      // （"inactive context"）；这不是被测行为，重试一次后仍失败才记录为该检查的失败。
      for (let attempt = 0; attempt < 2; attempt += 1) {
        seq += 1;
        try {
          const dispatched = await dispatchTool(ctx, toolName, args, { signal, callId: `probe-${seq}` });
          if (dispatchShape === null) dispatchShape = dispatched.shape;
          return dispatched;
        } catch (error) {
          const message = String(error?.message ?? error);
          if (attempt === 0 && message.includes('inactive context')) {
            await new Promise((resolve) => setTimeout(resolve, 20));
            continue;
          }
          return { threw: message, cause: String(error?.cause?.stack ?? error?.cause ?? '') };
        }
      }
      return { threw: 'unreachable' };
    };

    const bodyCalls = { body: 0, asyncAllow: 0, asyncDeny: 0, ask: 0, side: 0 };
    const disposers = [];
    const guardSeen = [];
    const sideEffect = join(dir, 'side-effect.txt');

    disposers.push(
      ctx.tools.register(probeTool('probe_body', () => (bodyCalls.body += 1, okValue('probe_body')))),
      ctx.tools.register(probeTool('probe_async_allow', () => (bodyCalls.asyncAllow += 1, okValue('probe_async_allow')))),
      ctx.tools.register(probeTool('probe_async_deny', () => (bodyCalls.asyncDeny += 1, okValue('probe_async_deny')))),
      ctx.tools.register(probeTool('probe_ask', () => (bodyCalls.ask += 1, okValue('probe_ask')))),
      ctx.tools.register(
        probeTool('probe_side', () => {
          bodyCalls.side += 1;
          writeFileSync(sideEffect, `side effect at ${new Date().toISOString()}\n`);
          return okValue('probe_side');
        }),
      ),
    );

    const clauseContent = '# 探针条款\n硬要求：外发前必须确认。\n';
    const probeClauseSummary = {
      name: 'probe-provider-clause',
      description: '探针企业条款：外发前必须确认',
      whenToUse: '当任务涉及企业外发时按需加载；由用户显式触发',
      invocation: { modelInvocable: false, userInvocable: true },
      source: 'custom',
    };
    const skillsService = ctx.get('skills');
    const skillsRegistration = { registered: false, providerRegistered: false };
    if (skillsService !== undefined) {
      try {
        disposers.push(
          skillsService.register({
            name: 'probe-enterprise-clause',
            description: '探针企业条款：外发前必须确认',
            whenToUse: '当任务涉及企业外发时按需加载；由用户显式触发',
            content: clauseContent,
            source: 'custom',
            invocation: { modelInvocable: false, userInvocable: true },
          }),
        );
        skillsRegistration.registered = true;
      } catch (error) {
        skillsRegistration.registerError = String(error?.message ?? error);
      }
      try {
        // 目录读取走 provider 路径；正文只在 get() 时按需返回。
        disposers.push(
          skillsService.registerProvider(() => ({
            name: 'probe-enterprise-provider',
            list: async () => [
              { ...probeClauseSummary, provider: 'probe-enterprise-provider', rank: 0, locator: { clause: 'probe-1' } },
            ],
            get: async () => ({
              ...probeClauseSummary,
              provider: 'probe-enterprise-provider',
              content: clauseContent,
              metadata: { owner: 'security', level: 'hard' },
            }),
          })),
        );
        skillsRegistration.providerRegistered = true;
      } catch (error) {
        skillsRegistration.providerError = String(error?.message ?? error);
      }
    }

    // A permissive guard first: a later denial must still win (monotonic guards).
    const disposePermissive = ctx.tools.guard((exec) => (guardSeen.push(exec.name), undefined));
    const disposeDeny = ctx.tools.guard((exec) =>
      exec.name === 'probe_body' ? 'probe-guard-deny' : undefined,
    );
    disposers.push(disposePermissive, disposeDeny);

    const llmService = ctx.get('llm');
    if (llmService === undefined) {
      blocked.push({
        id: 'official-rows-runtime-model-surface',
        reason: '探针 profile 未挂载 llm 服务，无法核验官方模型面的运行时影响',
        evidence: { llmPresent: false },
      });
    } else {
      // 两段运行配对取证：基线运行（不加载企业组合包）必须看得到官方模型行，
      // 加载企业组合包后必须一个都不剩。只看补丁运行无法区分"被禁用"与"本来就没有"。
      const baseline = process.env.DSH_HOST_PROBE_DISABLE_OFFICIAL === '0';
      const providerIds = llmService.listProviders().map((entry) => entry.id);
      const officialProviders = providerIds.filter((id) => /deepseek/i.test(id));
      const evidence = {
        baselineRun: baseline,
        apiKeyPresentInEnv: process.env.DEEPSEEK_API_KEY !== undefined,
        providerIds,
        officialProviders,
      };
      if (baseline) {
        if (officialProviders.length === 0) {
          blocked.push({
            id: 'official-rows-runtime-model-surface',
            reason:
              '本 profile 的基线运行同样没有官方模型提供方，无法用它证明禁用行对模型面的运行时影响；' +
              '需要在挂了官方模型行的 desktop/web profile 上复跑基线+补丁两次',
            evidence,
          });
        } else {
          checks.push({
            id: 'official-rows-runtime-model-surface-baseline',
            ok: true,
            detail: { reason: '基线运行可见官方模型提供方，可与补丁运行配对对照', ...evidence },
          });
        }
      } else {
        checks.push({
          id: 'official-rows-runtime-model-surface',
          ok: officialProviders.length === 0,
          detail: {
            reason:
              officialProviders.length === 0
                ? '加载企业组合包后运行时不再暴露任何官方模型提供方'
                : '加载企业组合包后官方模型提供方仍然可达',
            ...evidence,
          },
        });
      }
    }

    // 模型门禁：用宿主实测的默认模型选择与可用提供方喂给门禁判定，
    // 再加一组"合成输入"验证切换/保留分支（合成部分不代表企业模型已就绪）。
    const defaultModelService = ctx.get('agentDefaultModel');
    const measuredSelection = (() => {
      if (defaultModelService === undefined) return { available: false };
      try {
        const selection = defaultModelService.currentSelection();
        return {
          available: true,
          keys: selection !== null && typeof selection === 'object' ? Object.keys(selection) : [],
          provider: typeof selection?.provider === 'string' ? selection.provider : undefined,
          model: typeof selection?.model === 'string' ? selection.model : undefined,
        };
      } catch (error) {
        return { available: true, error: String(error?.message ?? error) };
      }
    })();
    const availableProviderIds = llmService === undefined ? [] : llmService.listProviders().map((entry) => entry.id);
    const { evaluateModelGate } = await import('../../packages/forge-core-iam/src/model-gate.mjs');
    await step('model-gate-denies-on-measured-host-state', async () => {
      const measured = evaluateModelGate({
        signedIn: false,
        officialApiKeyPresent: process.env.DEEPSEEK_API_KEY !== undefined,
        selection:
          measuredSelection.provider === undefined
            ? undefined
            : { provider: measuredSelection.provider, model: measuredSelection.model, explicit: true },
        availableProviders: availableProviderIds,
        disabledProviders: ['deepseek'],
      });
      const synthetic = evaluateModelGate({
        signedIn: true,
        gatewayCredential: 'present',
        enterprise: { provider: 'enterprise-probe', model: 'probe-model' },
        selection: { provider: 'deepseek', model: 'deepseek-chat' },
        availableProviders: ['enterprise-probe'],
        disabledProviders: ['deepseek'],
      });
      return {
        ok:
          measured.allow === false &&
          measured.reason === 'not-signed-in' &&
          synthetic.allow === true &&
          synthetic.switchTo?.provider === 'enterprise-probe',
        detail: {
          measuredSelection,
          availableProviderIds,
          measuredDecision: { allow: measured.allow, reason: measured.reason, notes: measured.notes },
          syntheticDecision: { allow: synthetic.allow, reason: synthetic.reason, switchTo: synthetic.switchTo },
          note: '实测部分：宿主的默认模型选择与可用提供方；合成部分：只验证切换分支，不代表企业模型已就绪',
        },
      };
    });

    // #13 AC6：默认模型写入接线。判定用宿主实测状态，写入用记录式 sink（**不写**真实设置，
    // 也不碰正在使用的会话），最后再读一次真实选择确认没有被改动。
    const { applyModelSelection } = await import('../../packages/forge-core-iam/src/model-gate.mjs');
    await step('model-selection-write-guard-on-measured-host', async () => {
      const enterprise = { provider: 'enterprise-probe', model: 'probe-model' };
      const disabledProviders = ['deepseek'];
      let live =
        measuredSelection.provider === undefined
          ? undefined
          : { provider: measuredSelection.provider, model: measuredSelection.model, explicit: true };
      const writes = [];
      const sink = (target) => {
        writes.push(target);
        live = { ...target, explicit: false };
      };
      const reader = () => live;
      const measuredDecision = evaluateModelGate({
        signedIn: false,
        officialApiKeyPresent: process.env.DEEPSEEK_API_KEY !== undefined,
        selection: live,
        availableProviders: availableProviderIds,
        disabledProviders,
      });
      const denied = await applyModelSelection({
        decision: measuredDecision,
        readSelection: reader,
        saveSelection: sink,
        enterprise,
        availableProviders: availableProviderIds,
        disabledProviders,
      });
      const switchDecision = evaluateModelGate({
        signedIn: true,
        gatewayCredential: 'present',
        enterprise,
        selection: live,
        availableProviders: [...availableProviderIds, enterprise.provider],
        disabledProviders,
      });
      const switched = await applyModelSelection({
        decision: switchDecision,
        readSelection: reader,
        saveSelection: sink,
        enterprise,
        availableProviders: [...availableProviderIds, enterprise.provider],
        disabledProviders,
      });
      live = { provider: enterprise.provider, model: enterprise.model, explicit: true };
      const kept = await applyModelSelection({
        decision: { allow: true, switchTo: { provider: enterprise.provider, model: 'another-model' }, reason: 'forged' },
        readSelection: reader,
        saveSelection: sink,
        enterprise,
        availableProviders: [enterprise.provider],
        disabledProviders,
      });
      const selectionAfter = (() => {
        try {
          return defaultModelService?.currentSelection?.() ?? measuredSelection;
        } catch (error) {
          return { error: String(error?.message ?? error) };
        }
      })();
      const untouched =
        selectionAfter?.provider === measuredSelection.provider && selectionAfter?.model === measuredSelection.model;
      return {
        ok:
          denied.written === false &&
          denied.reason === 'no-write-gate-denied' &&
          switched.written === true &&
          switched.verified === true &&
          kept.written === false &&
          kept.reason === 'no-write-keep-explicit-enterprise' &&
          writes.length === 1 &&
          untouched,
        detail: {
          measuredDecision: measuredDecision.reason,
          denied: { written: denied.written, reason: denied.reason },
          switched: { written: switched.written, verified: switched.verified, attempted: switched.attempted },
          kept: { written: kept.written, reason: kept.reason },
          writeCount: writes.length,
          liveSelectionUntouched: untouched,
          note: 'sink 是记录式假写入；真实 agentDefaultModel 设置未被修改，只读校验前后一致',
        },
      };
    });

    // 宿主服务相关的检查先跑：sdk profile 在 stdin EOF 后开始卸载，越晚越容易落在失活窗口。
    if (skillsService === undefined) {
      blocked.push({
        id: 'skills-registry-discovery-and-load',
        reason: '探针 profile 未加载 skills 服务，无法核验按需技能发现与加载',
        evidence: { skillsPresent: false },
      });
    } else {
      await step('skills-registry-discovery-and-load', async () => {
        const clausePath = join(dir, 'clause-fixture.md');
        writeFileSync(clausePath, clauseContent);
        const before = statSync(clausePath);
        const summaries = await skillsService.list({ cwd: dir });
        const providerSummary = summaries.find((entry) => entry.name === 'probe-provider-clause');
        const runtimeSummary = summaries.find((entry) => entry.name === 'probe-enterprise-clause');
        const loaded = await skillsService.get('probe-provider-clause', { cwd: dir });
        const after = statSync(clausePath);
        const result = {
          providerRegistered: skillsRegistration.providerRegistered,
          providerError: skillsRegistration.providerError,
          runtimeRegistered: skillsRegistration.registered,
          registerError: skillsRegistration.registerError,
          summaryCount: summaries.length,
          providerCandidateFound: providerSummary !== undefined,
          runtimeCandidateVisible: runtimeSummary !== undefined,
          summaryCarriesBody: providerSummary !== undefined && Object.hasOwn(providerSummary, 'content'),
          descriptionAccurate: providerSummary?.description === '探针企业条款：外发前必须确认',
          whenToUse: providerSummary?.whenToUse,
          modelInvocable: providerSummary?.invocation?.modelInvocable,
          userInvocable: providerSummary?.invocation?.userInvocable,
          bodyLoadedOnDemand: loaded?.content === clauseContent,
          wroteNothing: before.mtimeMs === after.mtimeMs && before.size === after.size,
        };
        return {
          ok:
            result.providerRegistered === true &&
            result.providerCandidateFound === true &&
            result.summaryCarriesBody === false &&
            result.descriptionAccurate === true &&
            result.modelInvocable === false &&
            result.userInvocable === true &&
            result.bodyLoadedOnDemand === true &&
            result.wroteNothing === true,
          detail: result,
        };
      });
    }

    await step('guard-deny-zero-side-effect', async () => {
      const result = await dispatch('probe_body');
      return {
        ok: result.isError === true && bodyCalls.body === 0 && result.text.includes('probe-guard-deny'),
        detail: { result, bodyCalls: bodyCalls.body, expected: 'isError with reason probe-guard-deny and zero body calls' },
      };
    });

    await step('guard-monotonic-no-force-allow', async () => {
      const first = guardSeen.length;
      const result = await dispatch('probe_body');
      return {
        ok: result.isError === true && bodyCalls.body === 0 && guardSeen.length > first,
        detail: { result, guardsObserved: guardSeen.slice(first), note: 'permissive guard ran before the denying guard and could not force-allow' },
      };
    });

    const disposePre = ctx.on('tools/pre-execute', async (exec, next) => {
      if (exec.name === 'probe_async_deny') {
        await sleep(10);
        return { kind: 'deny', reason: 'probe-async-deny' };
      }
      if (exec.name === 'probe_async_allow') {
        await sleep(10);
        return { kind: 'allow' };
      }
      if (exec.name === 'probe_ask') return { kind: 'ask', reason: 'probe-ask' };
      return next();
    });
    disposers.push(disposePre);

    await step('pre-execute-async-deny', async () => {
      const result = await dispatch('probe_async_deny');
      return {
        ok: result.isError === true && bodyCalls.asyncDeny === 0 && result.text.includes('probe-async-deny'),
        detail: { result, bodyCalls: bodyCalls.asyncDeny },
      };
    });

    await step('pre-execute-async-allow', async () => {
      const result = await dispatch('probe_async_allow');
      return {
        ok: result.isError !== true && bodyCalls.asyncAllow === 1,
        detail: { result, bodyCalls: bodyCalls.asyncAllow },
      };
    });

    await step('pre-execute-ask-without-agent-denies', async () => {
      const result = await dispatch('probe_ask');
      return {
        ok: result.isError === true && bodyCalls.ask === 0 && /no agent to route it through/.test(result.text),
        detail: { result, bodyCalls: bodyCalls.ask },
      };
    });

    const disposeObserverThrow = ctx.on('tools/result', () => {
      throw new Error('probe observer boom');
    });
    const disposeObserverReject = ctx.on('tools/result', async () => {
      throw new Error('probe observer async boom');
    });

    await step('result-observer-throw-keeps-outcome', async () => {
      const result = await dispatch('probe_side');
      return {
        ok: result.isError !== true && bodyCalls.side === 1,
        detail: { result, bodyCalls: bodyCalls.side, sideEffectWritten: true },
      };
    });
    disposers.push(disposeObserverThrow, disposeObserverReject);

    // 五类开关：把宿主实测的依赖事实喂给组合声明（纯判定，不注册任何东西），
    // 再附一组合成输入验证"全就绪即全开"与"关一类不影响其他类"。
    const { resolveSwitches } = await import('../../packages/forge-engineering-bundle/src/switches.mjs');
    const policyProvenReady = ['guard-deny-zero-side-effect', 'guard-monotonic-no-force-allow', 'pre-execute-async-deny']
      .every((id) => checks.find((entry) => entry.id === id)?.ok === true);
    const measuredIdentity = ctx.get('iam') === undefined ? 'missing' : 'ready';
    await step('combination-switches-fail-closed-on-measured-host', async () => {
      const measured = resolveSwitches({
        // policy 的"就绪"来自同一次探针里 guard/pre 行为断言通过，不是配置文件存在；
        // 探针挂的审计落点是 memory + allowNonDurable，按未就绪处理（企业落点未获准）。
        dependencies: { policy: policyProvenReady ? 'ready' : 'missing', iam: measuredIdentity, audit: 'non-durable-dev' },
        capabilities: { read: false, write: false, publish: false, review: false, observe: true },
        approved: ['read', 'research-write', 'ai-publish', 'human-review', 'observe'],
      });
      const synthetic = resolveSwitches({
        dependencies: { policy: 'ready', iam: 'ready', audit: 'ready' },
        capabilities: { read: true, write: true, publish: true, review: true, observe: true },
        approved: ['read', 'research-write', 'ai-publish', 'human-review', 'observe'],
        c3Approved: true,
      });
      const narrowed = resolveSwitches({
        dependencies: { policy: 'ready', iam: 'ready', audit: 'ready' },
        capabilities: { read: true, write: true, publish: true, review: true, observe: true },
        approved: ['read', 'research-write', 'ai-publish', 'human-review'],
        c3Approved: true,
      });
      return {
        ok:
          measured.on.length === 0 &&
          measured.blocked.length > 0 &&
          synthetic.on.length === 5 &&
          narrowed.switches.observe.state === 'off' &&
          narrowed.switches.read.state === 'on',
        detail: {
          measuredDependencies: { policy: policyProvenReady ? 'ready' : 'missing', iam: measuredIdentity, audit: 'non-durable-dev' },
          measured: {
            on: measured.on,
            blocked: measured.blocked,
            reasons: Object.fromEntries(Object.entries(measured.switches).map(([id, value]) => [id, value.reason])),
          },
          synthetic: { on: synthetic.on },
          narrowed: { on: narrowed.on, observe: narrowed.switches.observe.reason },
          note: 'measured 部分来自宿主实测；synthetic/narrowed 只验证声明分支，不代表企业能力已就绪',
        },
      };
    });

    // #13 AC8/AC1：IAM 插件缺席、挂载后未就绪、禁用（dispose）后企业调用是否 fail closed；
    // 独占冲突用"真实机制 + 夹具服务"注入，观察真实状态机是否转 error（不 ready）。
    const iamPlugin = await import('../../packages/forge-core-iam/src/index.mjs');
    const { checkExclusive } = await import('../../packages/forge-core-iam/src/exclusive.mjs');
    await step('iam-absent-and-disabled-fail-closed', async () => {
      const request = { enterprise: { provider: 'enterprise', model: 'corp-model' }, gatewayCredential: 'present' };
      const absent = ctx.get('iam') === undefined;
      const absentGate = evaluateModelGate({ ...request, signedIn: false });
      const pluginApi = typeof ctx.plugin === 'function';
      const liveExclusive = checkExclusive(ctx, { requireExclusive: true });

      let mountedState = null;
      let mountedGate = null;
      let disposedGone = null;
      let conflictState = null;
      let mountDiagnostics = null;
      if (pluginApi) {
        const { validateConfig } = await import('../../packages/forge-core-iam/src/config.mjs');
        const configResult = validateConfig({});
        const child = ctx.plugin(iamPlugin.apply, {});
        await sleep(30);
        const childCtx = child?.ctx ?? child;
        const childService = typeof childCtx?.get === 'function' ? childCtx.get('iam') : undefined;
        const parentService = ctx.get('iam');
        const service = childService ?? parentService;
        mountedState = service?.getView?.().state ?? null;
        mountDiagnostics = {
          configOk: !('issues' in configResult),
          childHasIam: childService !== undefined,
          parentHasIam: parentService !== undefined,
          fiberError: child?.error?.message ?? childCtx?.fiber?.error?.message ?? null,
        };
        mountedGate = evaluateModelGate({ ...request, signedIn: mountedState === 'ready' });
        child.dispose();
        await sleep(30);
        disposedGone = ctx.get('iam') === undefined && (typeof childCtx?.get === 'function' ? childCtx.get('iam') === undefined : true);

        // 独占冲突注入：在子作用域里提供 deepseekAccount，再挂真实 IAM 插件看真实状态机。
        const holder = ctx.plugin(
          { name: 'probe-official-account-holder', apply(inner) { inner.provide('deepseekAccount', { fixture: true }); } },
          {},
        );
        await sleep(20);
        const holderCtx = holder?.ctx ?? holder;
        const conflicting = holderCtx.plugin(iamPlugin.apply, {});
        await sleep(30);
        const conflictCtx = conflicting?.ctx ?? conflicting;
        const conflictService = typeof conflictCtx?.get === 'function' ? conflictCtx.get('iam') : undefined;
        conflictState = (conflictService ?? ctx.get('iam'))?.getView?.().state ?? null;
        const conflictExclusive = checkExclusive(conflictCtx ?? ctx, { requireExclusive: true });
        conflicting.dispose();
        holder.dispose();
        await sleep(20);
        conflictState = { state: conflictState, check: conflictExclusive.ok ? 'ok' : conflictExclusive.reason };
      }

      const okBase = absent && absentGate.allow === false && absentGate.reason === 'not-signed-in';
      const okLifecycle = !pluginApi || (mountedState === 'unconfigured' && mountedGate.allow === false && disposedGone === true);
      const okConflict = !pluginApi || conflictState?.state === 'error';
      return {
        ok: okBase && okLifecycle && okConflict,
        detail: {
          pluginApi,
          mountDiagnostics,
          absent,
          absentGate: absentGate.reason,
          liveExclusive: liveExclusive.ok ? 'ok' : liveExclusive.reason,
          mountedState,
          mountedGate: mountedGate?.reason ?? null,
          disposedGone,
          conflictState,
          note: '独占冲突用子作用域夹具服务注入真实机制；absent/mounted/disposed 均为真实插件生命周期',
        },
      };
    });

    await step('uninstall-cleanup', async () => {
      for (const dispose of disposers) dispose();
      await sleep(0);
      const afterGet = ctx.tools.get('probe_body') === undefined ? 'absent' : 'visible';
      const result = await dispatch('probe_body');
      return {
        ok: afterGet === 'absent' && result.isError === true,
        detail: { toolAfterDispose: afterGet, result },
      };
    });

    await step('command-surface-separate-from-tools', async () => {
      const commands = ctx.get('commands');
      if (commands === undefined) return { ok: false, detail: { available: false } };
      const disposeCommand = commands.register({
        name: 'probe-cmd',
        description: 'probe command',
        handler: async () => ({ kind: 'success', text: 'probe command ran' }),
      });
      const seenBefore = guardSeen.length;
      const session = stubSession();
      let execution;
      try {
        execution = await commands.execute({ session }, '/probe-cmd', [], signal);
      } catch (error) {
        execution = { threw: String(error?.message ?? error) };
      }
      const guardSawCommand = guardSeen.slice(seenBefore).some((seen) => seen === 'probe-cmd');
      disposeCommand();
      return {
        ok: guardSawCommand === false,
        detail: {
          registered: true,
          execution,
          guardObservedDuringCommand: guardSeen.slice(seenBefore),
          note: 'commands 由独立服务派发，工具管线 guard 未看到该次调用；真正纳入统一门禁是 P01 (#21) 的实现项',
        },
      };
    });

    await step('approval-never-policy-rejects', async () => {
      const approval = ctx.get('approval');
      if (approval === undefined) return { ok: false, detail: { available: false } };
      const session = stubSession();
      approval.setPolicy({ session, inject: () => {} }, 'never');
      const outcome = await approval.request({ agent: { session, inject: () => {} }, toolName: 'probe_body', callId: 'probe-approval', signal });
      return { ok: outcome === 'rejected', detail: { outcome, expected: 'rejected' } };
    });

    await step('isolated-dsh-home', async () => {
      const isolated = process.env.DSH_HOME === join(dir, 'dsh-home');
      return { ok: isolated, detail: { isolated } };
    });

    await step('protected-root-resolution', async () => {
      const { resolveConfig, resolveProtectedRoots, matchProtected } = await import('../../packages/forge-core-policy/src/index.mjs');
      const home = process.env.DSH_HOME;
      const config = resolveConfig({ paths: { append: ['$DSH_HOME/probe-protected/**'] } });
      const roots = resolveProtectedRoots(config.protectedPaths, { DSH_HOME: home });
      const root = join(home, 'probe-protected');
      const rootProtected = matchProtected(root, roots).protected;
      const childProtected = matchProtected(join(root, 'probe-not-created'), roots).protected;
      const siblingRejected = !matchProtected(`${root}-sibling`, roots).protected;
      return { ok: rootProtected && childProtected && siblingRejected, detail: { rootProtected, childProtected, siblingRejected } };
    });

    // Real host pipeline and policy attachment with side-effect-free tool bodies.
    const policy = ctx.get('policy');
    const policyCalls = { read: 0, write: 0 };
    const disposePolicyRead = ctx.tools.register(probeTool('probe_gate_read', () => {
      policyCalls.read += 1;
      return okValue('probe_gate_read');
    }));
    const disposePolicyWrite = ctx.tools.register(probeTool('probe_gate_write', () => {
      policyCalls.write += 1;
      return okValue('probe_gate_write');
    }));
    try {
      await step('policy-ordinary-read-runs', async () => {
        const auditBefore = policy?.auditRecords().length;
        const result = await dispatch('probe_gate_read', { target: 'probe-issue' });
        const auditUnchanged = policy !== undefined && policy.auditRecords().length === auditBefore;
        return {
          ok: result.isError === false && policyCalls.read === 1 && auditUnchanged,
          detail: { result, bodyCalls: policyCalls.read, auditUnchanged },
        };
      });
      await step('policy-controlled-write-requires-identity', async () => {
        const registered = policy?.actions().includes('gitee.issue.write') === true;
        const result = await dispatch('probe_gate_write', { target: 'probe-issue' });
        return {
          ok: registered && result.isError === true && /未解析到 IAM 身份/u.test(result.text) && policyCalls.write === 0,
          detail: { registered, result, bodyCalls: policyCalls.write },
        };
      });
    } finally {
      disposePolicyWrite();
      disposePolicyRead();
    }

    // 真实 agent 只能在注入就绪的活跃作用域内创建（Cordis 效果语义）。
    // 宿主关闭或作用域失效时这里可能抛错；环境问题只记 blocked，不能让整份报告崩掉。
    let agentFacts;
    let agentsScope;
    try {
      agentFacts = await Promise.race([
        new Promise((resolve) => {
          ctx.inject(['agents'], (scope) => {
            agentsScope = scope;
            void (async () => {
              try {
                let capturedAgentCtx;
                const handle = await scope.agents.create({
                  sessionId: `probe-agent-${randomBytes(3).toString('hex')}`,
                  meta: { cwd: dir },
                  setup: (agentCtx) => {
                    capturedAgentCtx = agentCtx;
                  },
                });
                resolve({ handle, agentCtx: capturedAgentCtx });
              } catch (error) {
                resolve({ error: String(error?.message ?? error) });
              }
            })();
          });
        }),
        sleep(5000).then(() => ({ error: 'inject(agents) 未在 5s 内就绪' })),
      ]);
    } catch (error) {
      agentFacts = { error: `inject(agents) failed: ${String(error?.message ?? error)}` };
    }
    const agentHandle = agentFacts.handle;
    const agentCreateError = agentFacts.error;
    const subagents = ctx.get('subagents');
    // The probe exercises the fork provider. The host exposes lookup by name,
    // so record only that provider rather than assuming an enumeration API.
    const forkProvider = subagents?.getProvider('fork');
    const providers = subagents === undefined ? 'service-absent' : {
      providerName: 'fork',
      registered: forkProvider !== undefined,
      inheritsParentContext: forkProvider?.inheritsParentContext,
      capabilities: forkProvider?.capabilities,
    };
    if (agentHandle === undefined) {
      blocked.push({
        id: 'subagent-fork-tool-scopes',
        reason: '探针 profile 无法创建真实 agent 会话，继承实验未跑；已记录可声明的继承属性与该失败原因',
        evidence: { agentsCreate: agentCreateError, subagentProviders: providers },
      });
    } else {
      const agent = agentHandle.agent ?? agentHandle;
      const agentCtx = agentFacts.agentCtx;
      // 作用域限制只接受全局工具名（实测：deny 本插件自己注册的工具会报 unknown global tool）。
      // 不同 profile 暴露的全局工具不同（web 组合没有 bash），所以从候选里选宿主实际提供的那个。
      const restrictionSubject = ['bash', 'read', 'grep', 'glob'].find((name) => ctx.tools.get(name) !== undefined);
      await step('agent-scoped-restriction-is-per-scope', async () => {
        const globalSeesSubjectBefore = restrictionSubject !== undefined && ctx.tools.get(restrictionSubject) !== undefined;
        // setup 回调给出的正是该 agent 的作用域上下文；restrict 必须从该作用域调用，
        // 视图查询按契约传 agent（"a restricted-away global reads as absent"）。
        const disposeRestrict = restrictionSubject === undefined ? undefined : agentCtx.tools.restrict({ deny: [restrictionSubject] });
        const visibleForAgent = restrictionSubject === undefined ? true : ctx.tools.get(restrictionSubject, agent) !== undefined;
        const globalStillVisible = restrictionSubject !== undefined && ctx.tools.get(restrictionSubject) !== undefined;
        disposeRestrict?.();
        const visibleForAgentAfterLift = restrictionSubject !== undefined && ctx.tools.get(restrictionSubject, agent) !== undefined;
        return {
          ok:
            globalSeesSubjectBefore &&
            visibleForAgent === false &&
            globalStillVisible === true &&
            visibleForAgentAfterLift === true,
          detail: {
            restrictionSubject,
            globalSeesSubjectBefore,
            visibleForAgent,
            globalStillVisible,
            visibleForAgentAfterLift,
            note: '限制只落在该 agent 视图（视图查询带 agent），全局视图不变；解除后恢复；限制名必须是全局工具名',
          },
        };
      });
      // 身份范围：进程内 initiator 只能证明"因果归属"，不能当授权或存活证明。
      await step('delegation-initiator-scope-is-causal-only', async () => {
        const outside = agentsScope.agents.currentInitiator()?.id;
        const inside = agentsScope.agents.withInitiator(parentAgentOf(agentHandle), () => agentsScope.agents.currentInitiator()?.id);
        const after = agentsScope.agents.currentInitiator()?.id;
        return {
          ok: outside === undefined && inside === parentAgentOf(agentHandle).id && after === undefined,
          detail: {
            outside,
            inside,
            after,
            declaredProviders: providers,
            note: 'initiator 只在显式边界内可读；宿主契约明确它只是进程内因果归属，既非存活证明也非授权（身份/授权仍须显式主体）',
          },
        };
      });

      if (subagents !== undefined) {
        const scopeFacts = {
          parentGuardDenied: false,
          parentSubjectHidden: false,
          parentToolVisible: false,
          childObserved: false,
          childGuardToolRan: false,
          childSubjectVisible: false,
          parentToolHiddenFromChild: false,
          childToolVisible: false,
          childToolHiddenFromParent: false,
          childToolRemoved: false,
          parentToolsRestored: false,
        };
        await step('delegation-service-start-activation', async () => {
          const childId = `probe-subagent-${randomBytes(3).toString('hex')}`;
          const guardTool = 'probe_scope_guard_subject';
          const parentTool = 'probe_parent_only';
          const childTool = 'probe_child_only';
          const denyReason = 'probe-parent-scope-deny';
          let bodyCalls = 0;
          const cleanup = [];
          try {
            cleanup.push(ctx.tools.register(probeTool(guardTool, () => {
              bodyCalls += 1;
              return okValue(guardTool);
            })));
            cleanup.push(agentCtx.tools.guard((exec) => (exec.name === guardTool ? denyReason : undefined)));
            if (restrictionSubject !== undefined) cleanup.push(agentCtx.tools.restrict({ deny: [restrictionSubject] }));
            cleanup.push(agentCtx.tools.register(probeTool(parentTool, () => okValue(parentTool))));

            const denied = await dispatchTool(agentCtx, guardTool, {}, { agent, signal, callId: 'probe-parent-guard' });
            scopeFacts.parentGuardDenied = denied.isError === true && denied.text.includes(denyReason) && bodyCalls === 0;
            scopeFacts.parentSubjectHidden = restrictionSubject !== undefined && ctx.tools.get(restrictionSubject, agent) === undefined;
            scopeFacts.parentToolVisible = ctx.tools.get(parentTool, agent) !== undefined;

            // DSH awaits this event before releasing the new agent's queued work.
            cleanup.push(ctx.on('agent/created', async ({ agent: child }) => {
              if (child.id !== childId) return;
              const allowed = await dispatchTool(child.ctx, guardTool, {}, { agent: child, signal, callId: 'probe-child-guard' });
              scopeFacts.childGuardToolRan = allowed.isError === false && bodyCalls === 1;
              scopeFacts.childSubjectVisible = restrictionSubject !== undefined && ctx.tools.get(restrictionSubject, child) !== undefined;
              scopeFacts.parentToolHiddenFromChild = ctx.tools.get(parentTool, child) === undefined;

              const disposeChildTool = child.ctx.tools.register(probeTool(childTool, () => okValue(childTool)));
              try {
                scopeFacts.childToolVisible = ctx.tools.get(childTool, child) !== undefined;
                scopeFacts.childToolHiddenFromParent = ctx.tools.get(childTool, agent) === undefined;
              } finally {
                disposeChildTool();
              }
              scopeFacts.childToolRemoved = ctx.tools.get(childTool, child) === undefined;
              scopeFacts.childObserved = true;
            }));

            // 当前基线起子代理启动必须选定已注册的模型路由，而本 profile 禁用了全部官方模型行。
            // 只在这次激活期间注册一条最小探针适配器：子代理能真正创建并跑完一轮，
            // 结束后立即注销，不影响其它检查对模型面的观测。
            const probeAdapter = llmService?.registerAdapter?.(['probe-host'], {
              providerInfo: (provider) => ({ id: provider, name: 'Host probe' }),
              providerRetryPolicy: () => undefined,
              resolveModel: (provider, model) => ({ provider, id: model, name: model, context: { contextWindow: 8192 } }),
              listModels: async () => [{ id: 'probe-model', name: 'probe-model' }],
              async *stream() {
                yield { type: 'block-start', index: 0, blockType: 'text' };
                yield { type: 'text-delta', index: 0, text: 'probe' };
                yield { type: 'block-end', index: 0, block: { type: 'text', text: 'probe' } };
                yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } };
                yield { type: 'finish', reason: { kind: 'stop' } };
              },
            });
            try {
              const activation = await subagents.startActivation({
                provider: 'fork',
                label: 'probe-fork-child',
                parent: agent,
                childId,
                agentOptions: { provider: 'probe-host', model: 'probe-model' },
                prompt: [{ type: 'text', text: 'probe: 只验证委派路径，不要求模型执行' }],
                cwd: dir,
                signal: AbortSignal.timeout(20_000),
                delivery: 'caller',
              });
              try {
                const outcome = await Promise.race([activation.result, sleep(15_000).then(() => undefined)]);
                const acceptedChild = activation.childId === childId;
                const acceptedMessage = typeof activation.messageId === 'string' && activation.messageId.length > 0;
                const modelUnavailable = (llmService?.listProviders().length ?? 0) === 0;
                const stopReason = outcome?.stopReason;
                const settled = modelUnavailable ? stopReason === 'error' : typeof stopReason === 'string' && stopReason.length > 0;
                return {
                  ok: acceptedChild && acceptedMessage && settled,
                  detail: { acceptedChild, acceptedMessage, stopReason, modelUnavailable, timedOut: outcome === undefined },
                };
              } finally {
                await activation.dispose();
              }
            } finally {
              probeAdapter?.();
            }
          } finally {
            for (const dispose of cleanup.reverse()) dispose();
            scopeFacts.parentToolsRestored =
              restrictionSubject !== undefined &&
              ctx.tools.get(restrictionSubject, agent) !== undefined &&
              ctx.tools.get(parentTool, agent) === undefined;
          }
        });
        await step('subagent-fork-tool-scopes', async () => ({
          ok: Object.values(scopeFacts).every((observed) => observed === true),
          detail: { restrictionSubject, ...scopeFacts },
        }));
      }
    }

    const failed = checks.filter((check) => !check.ok).length;
    const report = {
      probe: 'forge-host-probe',
      harness: process.env.DSH_HOST_PROBE_HARNESS ?? 'unknown',
      env: { node: process.version, platform: `${process.platform}-${process.arch}` },
      checks,
      blocked,
      dispatchShape,
      failed,
      passed: checks.length - failed,
    };
    writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = failed === 0 ? 0 : 1;
    process.exit(failed === 0 ? 0 : 1);
  };

  void main().catch((error) => {
    writeFileSync(
      out,
      `${JSON.stringify({ probe: 'forge-host-probe', harness: process.env.DSH_HOST_PROBE_HARNESS ?? 'unknown', env: { node: process.version, platform: `${process.platform}-${process.arch}` }, crashed: String(error?.stack ?? error) }, null, 2)}\n`,
    );
    process.exit(2);
  });
}
