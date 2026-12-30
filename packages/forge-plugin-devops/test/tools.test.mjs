import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { READ_ACTIONS, READ_REASONS } from '../src/read.mjs';
import { DEVOPS_TOOLS, FLOW_ACTIONS, FLOW_TOOLS, QUERY_ACTIONS, QUERY_TOOL, buildDevopsTools } from '../src/tools.mjs';
import { apply, FLOW_KEY, READER_KEY, SERVICE_KEY } from '../src/index.mjs';
import { withoutDiscoveredCli } from './support/env-isolation.mjs';

/**
 * 工具面契约（D 方案 + 写回）：4 个工具（typed 只读 runner / 聚合读 / 受控写 / 产物落盘）、名字→动作映射唯一真源、
 * 参数用 target、change.list 只接受 @me、clarify/plan 的 data 与 body 互斥。
 * 业务判定（归一、机检、门禁）不在工具里，所以这里只验证"工具是否把动作与参数原样交下去"。
 * 仓库 / Issue / PR 读写已归 `@heluo/forge-plugin-gitee`，本包不再持有跨平台写入口。
 */

const CONTEXT_TOOL = 'forge_devops_change_context';
const UPDATE_TOOL = 'forge_devops_change_update';
const ARTIFACT_TOOL = 'forge_devops_artifact_write';
const TOOL_NAMES = [QUERY_TOOL, CONTEXT_TOOL, UPDATE_TOOL, ARTIFACT_TOOL];

const META = Object.freeze({ sourceType: 'mock', sourceRevision: 'dop:abc123456789' });

function fakeService(overrides = {}) {
  const calls = [];
  const record = (method, value) => async (args) => {
    calls.push({ method, args });
    return typeof value === 'function' ? value(args) : value;
  };
  return {
    calls,
    service: {
      read: record('read', (args) => ({
        action: args.action,
        target_ref: args.target,
        status: 'succeeded',
        source_revision: 'dop:abc123456789',
        result_refs: [],
        observed_at: '2026-11-03T00:00:00.000Z',
        error_code: null,
        retry_policy: 'read_recheck',
        command: args.action === 'change.list' ? 'dop change list --json' : `dop change view ${args.target} --json`,
        facts:
          args.action === 'change.list'
            ? { user: 'alice', total: 1, count: 1, filter: null, items: [{ id: 'CHG-1' }], raw: { changes: [{ id: 'CHG-1' }] } }
            : { normalized: null, raw: { id: args.target }, normalize_error: null },
        truncated: false,
      })),
      context: record('context', { card: { change: 'ARD123456' }, text: '## 上下文卡' }),
      changeUpdate: record('changeUpdate', (args) => ({
        status: 'done',
        target_ref: args.target,
        fields: { summary: args.summary, description: args.description, aiAc: args.aiAc },
        readback: { ok: true, fields: { summary: 'match', description: 'match', aiAc: 'match' } },
        retry_policy: 'none',
      })),
      artifactWrite: record('artifactWrite', { path: '/tmp/x/report.md', bytes: 10 }),
      ...overrides,
    },
  };
}

const parse = (payload) => JSON.parse(payload.content[0].text);
const byName = (tools, name) => tools.find((tool) => tool.name === name);

test('工具面恰好 4 个，映射表与门禁动作逐条对应', () => {
  assert.deepEqual([...DEVOPS_TOOLS], TOOL_NAMES);
  assert.equal(QUERY_TOOL, 'forge_devops_query');
  assert.deepEqual([...QUERY_ACTIONS], [...READ_ACTIONS], '只读 runner 的动作词表与只读动作同源');
  assert.deepEqual(Object.keys(FLOW_TOOLS), [CONTEXT_TOOL, UPDATE_TOOL, ARTIFACT_TOOL], '流程工具：聚合读 / 受控写 / 落盘');
  assert.equal(FLOW_TOOLS[CONTEXT_TOOL].action, 'change.read');
  assert.equal(FLOW_TOOLS[UPDATE_TOOL].action, FLOW_ACTIONS.CHANGE_UPDATE, '写回按 change.clarification.write 登记');
  assert.equal(FLOW_TOOLS[ARTIFACT_TOOL].action, null, '产物落盘没有平台动作');
});

test('工具名与动作的唯一真源：源码里恰好 4 个工具名，且不含已被删除/跨平台的工具', () => {
  const source = readFileSync(new URL('../src/tools.mjs', import.meta.url), 'utf8');
  const names = new Set(source.match(/forge_devops_[a-z_]+/gu) ?? []);
  assert.deepEqual([...names].sort(), [...TOOL_NAMES].sort());
  assert.doesNotMatch(
    source,
    /forge_devops_(change_read|clarify_write|issue_write|pr_write|repository_read|issue_read|pr_read)/u,
    '旧的只读工具与澄清写工具必须已删除（澄清写随平台写面一起归 forge-gitee）',
  );
});

test('只读 runner：参数 schema 受枚举约束，action/target 必填，status 可选', async () => {
  const { service } = fakeService();
  const tool = byName(buildDevopsTools(service), QUERY_TOOL);
  assert.deepEqual(tool.parameters.required, ['action', 'target']);
  assert.deepEqual(Object.keys(tool.parameters.properties), ['action', 'target', 'status'], '门禁只读 exec.arguments.target');
  assert.deepEqual(tool.parameters.properties.action.enum, ['change.read', 'change.list']);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.match(tool.parameters.properties.status.description, /change\.list/u, 'status 只对 change.list 生效');
});

test('change.read：正常路径返回信封 + 命令标签 + facts，且不把 status 交给下游', async () => {
  const { service, calls } = fakeService();
  const tool = byName(buildDevopsTools(service), QUERY_TOOL);
  const payload = parse(await tool.execute({ action: 'change.read', target: ' ARD123456 ', status: 'open' }));
  assert.equal(payload.ok, true);
  assert.equal(payload.action, 'change.read');
  assert.equal(payload.target, 'ARD123456', 'target 先 trim 再交下游');
  assert.equal(payload.command, 'dop change view ARD123456 --json');
  assert.equal(payload.envelope.status, 'succeeded');
  assert.deepEqual(payload.facts, { normalized: null, raw: { id: 'ARD123456' }, normalize_error: null });
  assert.equal(payload.truncated, false);
  assert.deepEqual(calls, [{ method: 'read', args: { action: 'change.read', target: 'ARD123456' } }], 'change.read 忽略 status');
});

test('change.list：只接受 @me（大小写不敏感并规范化），并把 status 透传给 service', async () => {
  const { service, calls } = fakeService();
  const tool = byName(buildDevopsTools(service), QUERY_TOOL);
  const payload = parse(await tool.execute({ action: 'change.list', target: ' @ME ', status: 'open' }));
  assert.equal(payload.ok, true);
  assert.equal(payload.action, 'change.list');
  assert.equal(payload.target, '@me', '规范化后的 target 必须回显为 @me');
  assert.deepEqual(calls, [
    { method: 'read', args: { action: 'change.list', target: '@me', status: 'open' } },
  ]);
  assert.equal(payload.facts.user, 'alice');
  assert.equal(payload.facts.count, 1);
});

test('change.list：非 @me 目标在工具层拒绝，零下游调用', async () => {
  const { service, calls } = fakeService();
  const tool = byName(buildDevopsTools(service), QUERY_TOOL);
  for (const target of ['alice', '', '@all', 'ARD123456', ' me']) {
    const payload = parse(await tool.execute({ action: 'change.list', target }));
    assert.equal(payload.ok, false, `「${target}」必须被拒绝`);
    assert.equal(payload.action, 'change.list');
    assert.equal(payload.reason, 'UNSUPPORTED_TARGET');
    assert.equal(payload.next_action, 'use-@me');
  }
  assert.equal(calls.length, 0, '目标语义不支持时一次下游都不该调用');
});

test('未知 action：失败信封原样透出原因码与下一步', async () => {
  const { service } = fakeService({
    read: async () => {
      throw Object.assign(new Error('unregistered'), { code: READ_REASONS.UNKNOWN_ACTION });
    },
  });
  const payload = parse(
    await byName(buildDevopsTools(service), QUERY_TOOL).execute({ action: 'issue.close', target: 'x' }),
  );
  assert.equal(payload.ok, false);
  assert.equal(payload.action, 'issue.close');
  assert.equal(payload.reason, READ_REASONS.UNKNOWN_ACTION);
  assert.equal(payload.next_action, 'report-to-admin');
});

test('只读 runner 失败时给可见拒绝与下一步，而不是空成功', async () => {
  const { service } = fakeService({
    read: async () => {
      throw Object.assign(new Error('no reader'), { code: READ_REASONS.NO_READER });
    },
  });
  const payload = parse(
    await byName(buildDevopsTools(service), QUERY_TOOL).execute({ action: 'change.read', target: 'ARD123456' }),
  );
  assert.equal(payload.ok, false);
  assert.equal(payload.reason, READ_REASONS.NO_READER);
  assert.equal(payload.next_action, 'configure-reader');
  assert.equal(payload.result, undefined);
});

test('聚合读工具：一次取回上下文卡与渲染文本', async () => {
  const { service, calls } = fakeService();
  const payload = parse(
    await byName(buildDevopsTools(service), CONTEXT_TOOL).execute({ target: 'ARD123456' }),
  );
  assert.equal(payload.ok, true);
  assert.equal(payload.text, '## 上下文卡');
  assert.equal(payload.card.change, 'ARD123456');
  assert.deepEqual(calls[0], { method: 'context', args: { target: 'ARD123456' } });
});

test('写回工具：confirm 与目标不一致时拒绝且零下游调用', async () => {
  const { service, calls } = fakeService();
  const tool = byName(buildDevopsTools(service), UPDATE_TOOL);
  for (const confirm of [undefined, {}, { object: 'ARD000001' }, { object: '  ' }]) {
    const payload = parse(await tool.execute({ target: 'ARD123456', summary: '新标题', confirm }));
    assert.equal(payload.ok, false, `${JSON.stringify(confirm)} 应被拒绝`);
    assert.equal(payload.reason, 'CONFIRMATION_REQUIRED');
    assert.equal(payload.action, FLOW_ACTIONS.CHANGE_UPDATE);
  }
  assert.equal(calls.length, 0, 'confirm 不通过时一次下游都不该调用');
});

test('写回工具：三个字段都为空 → MISSING_ARGUMENT，零下游调用', async () => {
  const { service, calls } = fakeService();
  const tool = byName(buildDevopsTools(service), UPDATE_TOOL);
  const payload = parse(
    await tool.execute({ target: 'ARD123456', confirm: { object: 'ARD123456' }, summary: '   ', description: '' }),
  );
  assert.equal(payload.ok, false);
  assert.equal(payload.reason, 'MISSING_ARGUMENT');
  assert.equal(payload.next_action, 'complete-arguments');
  assert.equal(calls.length, 0);
});

test('写回工具：字段原样交给 service，结果 done 才 ok:true', async () => {
  const { service, calls } = fakeService();
  const tool = byName(buildDevopsTools(service), UPDATE_TOOL);
  const payload = parse(
    await tool.execute({
      target: ' ARD123456 ',
      summary: '优化启动性能',
      description: '补齐启动链路的重试',
      aiAc: '启动耗时下降 30%',
      confirm: { object: 'ARD123456' },
    }),
  );
  assert.equal(payload.ok, true);
  assert.equal(payload.result.status, 'done');
  assert.deepEqual(payload.result.fields, {
    summary: '优化启动性能',
    description: '补齐启动链路的重试',
    aiAc: '启动耗时下降 30%',
  });
  assert.deepEqual(calls[0], {
    method: 'changeUpdate',
    args: { target: 'ARD123456', summary: '优化启动性能', description: '补齐启动链路的重试', aiAc: '启动耗时下降 30%' },
  });
});

test('写回工具：宿主 callId 原样透传，缺省时不凭猜测补一个', async () => {
  const { service, calls } = fakeService();
  const tool = byName(buildDevopsTools(service), UPDATE_TOOL);
  const callArgs = { target: 'ARD123456', summary: '优化启动性能', confirm: { object: 'ARD123456' } };
  await tool.execute(callArgs, { name: UPDATE_TOOL, callId: 'call-host-1', arguments: callArgs });
  assert.equal(calls.at(-1).args.callId, 'call-host-1', '同一次调用的重试要靠宿主 callId 命中策略复用');
  await tool.execute(callArgs, { name: UPDATE_TOOL, arguments: callArgs });
  assert.equal('callId' in calls.at(-1).args, false, '宿主没给就不编一个假 id');
});

test('写回工具：策略拒绝/绑定不符时给可见失败与下一步，而静默成功', async () => {
  const cases = [
    ['POLICY_ACTION_UNREGISTERED', 'report-to-admin'],
    ['TARGET_NOT_BOUND', 'read-the-change'],
    ['MISSING_CHANGE_ID', 'report-to-admin'],
  ];
  for (const [code, next] of cases) {
    const { service } = fakeService({
      changeUpdate: async () => {
        throw Object.assign(new Error('拒绝'), { code });
      },
    });
    const payload = parse(
      await byName(buildDevopsTools(service), UPDATE_TOOL).execute({
        target: 'ARD123456',
        summary: 'x',
        confirm: { object: 'ARD123456' },
      }),
    );
    assert.equal(payload.ok, false, `${code} 必须可见失败`);
    assert.equal(payload.reason, code);
    assert.equal(payload.next_action, next);
  }
});

test('写回工具：unknown 结果不报成功（退出码 0 不算完成）', async () => {
  const { service } = fakeService({
    changeUpdate: async () => ({ status: 'unknown', target_ref: 'ARD123456', readback: { ok: false }, retry_policy: 'none' }),
  });
  const payload = parse(
    await byName(buildDevopsTools(service), UPDATE_TOOL).execute({
      target: 'ARD123456',
      summary: 'x',
      confirm: { object: 'ARD123456' },
    }),
  );
  assert.equal(payload.ok, false, 'unknown 不是成功');
  assert.equal(payload.result.status, 'unknown');
});

test('产物落盘工具：schema 含 data，body 不再是必填；clarify/plan 只交 data', async () => {
  const { service, calls } = fakeService();
  const tool = byName(buildDevopsTools(service), ARTIFACT_TOOL);
  assert.deepEqual(tool.parameters.required, ['repoRoot', 'kind', 'meta'], 'clarify/plan 不带 body，body 不能是必填');
  assert.deepEqual(Object.keys(tool.parameters.properties), ['repoRoot', 'kind', 'body', 'data', 'meta']);
  assert.deepEqual(Object.keys(tool.parameters.properties.data.properties), ['findings', 'criteria', 'items']);
  assert.equal(tool.parameters.properties.data.additionalProperties, false);

  const clarifyData = { findings: [{ kind: 'acceptance', question: '以哪版为准？' }] };
  const clarify = parse(
    await tool.execute({ repoRoot: '/tmp/repo', kind: 'clarify', data: clarifyData, meta: META }),
  );
  assert.equal(clarify.ok, true);
  assert.deepEqual(calls[0], {
    method: 'artifactWrite',
    args: { repoRoot: '/tmp/repo', kind: 'clarify', body: undefined, data: clarifyData, meta: META },
  });

  const planData = { criteria: ['验收一'], items: [{ criterionIndex: 1, change: '实现', verification: ['node --test'] }] };
  parse(await tool.execute({ repoRoot: '/tmp/repo', kind: 'plan', data: planData, meta: META }));
  assert.deepEqual(calls[1].args.data, planData, 'plan 的 criteria/items 原样交下去');
});

test('产物落盘工具：错误码与下一步原样透出（body/data 互斥、机检失败）', async () => {
  const cases = [
    ['ARTIFACT_ARGUMENT_MISMATCH', 'fix-arguments'],
    ['ARTIFACT_CLARIFY_INVALID', 'fix-content'],
    ['ARTIFACT_PLAN_INVALID', 'fix-content'],
  ];
  for (const [code, next] of cases) {
    const { service } = fakeService({
      artifactWrite: async () => {
        throw Object.assign(new Error('拒绝'), { code });
      },
    });
    const payload = parse(
      await byName(buildDevopsTools(service), ARTIFACT_TOOL).execute({
        repoRoot: '/tmp/repo',
        kind: 'plan',
        body: '正文',
        data: {},
        meta: META,
      }),
    );
    assert.equal(payload.ok, false);
    assert.equal(payload.reason, code);
    assert.equal(payload.next_action, next);
  }

  const { service: escaping } = fakeService({
    artifactWrite: async () => {
      throw Object.assign(new Error('逃逸'), { code: 'ARTIFACT_PATH_ESCAPE' });
    },
  });
  const denied = parse(
    await byName(buildDevopsTools(escaping), ARTIFACT_TOOL).execute({
      repoRoot: '/tmp/repo',
      kind: 'context',
      body: '正文',
      meta: META,
    }),
  );
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'ARTIFACT_PATH_ESCAPE');
});

test('service 缺方法时工具报 INTERNAL，而不是静默成功', async () => {
  const payload = parse(await byName(buildDevopsTools({}), CONTEXT_TOOL).execute({ target: 'ARD123456' }));
  assert.equal(payload.ok, false);
  assert.equal(payload.reason, 'INTERNAL');
  assert.equal(payload.next_action, 'report-to-admin');
});

/* ─────────────────────────── 装配层（index.mjs）─────────────────────────── */

/** 假宿主：策略目录齐全、可按需注入只读端口/流程端口/命令面。 */
function mountIndex({ flow, reader, commands, iam, write = false, onAction = null, onExec = null, execute = (operation) => operation() } = {}) {
  const catalog = new Map(READ_ACTIONS.map((action) => [action, { action, kind: 'read', enabled: true }]));
  if (write === true) {
    catalog.set(FLOW_ACTIONS.CHANGE_UPDATE, { action: FLOW_ACTIONS.CHANGE_UPDATE, kind: 'write', enabled: true });
  }
  const policy = {
    catalog,
    executeAction: async (_ctx, action, exec, operation) => {
      onAction?.({ action, target: exec?.arguments?.target });
      onExec?.({ action, exec });
      return execute(operation);
    },
  };
  const provided = new Map();
  const registered = new Map();
  const ctx = {
    get: (key) => {
      if (key === 'policy') return policy;
      if (key === READER_KEY) return reader;
      if (key === FLOW_KEY) return flow;
      if (key === 'commands') return commands;
      if (key === 'iam') return iam;
      return undefined;
    },
    provide: (key, value) => {
      provided.set(key, value);
      return () => provided.delete(key);
    },
    effect: () => {},
    tools: {
      register: (definition) => {
        registered.set(definition.name, definition);
        return () => registered.delete(definition.name);
      },
    },
  };
  const teardown = apply(ctx, {});
  return { provided, registered, teardown, service: provided.get(SERVICE_KEY) };
}

const fakeCommands = () => {
  const registered = [];
  return {
    registered,
    service: {
      register: (definition) => {
        registered.push(definition);
        return () => registered.splice(registered.indexOf(definition), 1);
      },
    },
  };
};

function employeeIam(binding = () => 'login-1') {
  return {
    getSession: () => binding() === null ? null : {
      status: 'ready', signedIn: true, principal: { issuer: 'https://iam.example.invalid', subject: 'employee-1' },
    },
    getView: () => ({ state: 'ready', signedIn: true, sessionBinding: binding() }),
  };
}

const MY_CHANGES_QUERY = { action: 'change.list', target: '@me' };
const EMPLOYEE_LIST = {
  status: 'succeeded', source_revision: 'dop:fixture', user: 'dop-fixture-account', items: [{ code: 'CHG-1' }],
};

test('DOP employee session: rejects inconsistent or expired IAM projections before the policy and reader', async () => {
  const iam = employeeIam();
  const readySession = iam.getSession();
  const readyView = iam.getView();
  let session = readySession;
  let view = readyView;
  let actions = 0;
  let reads = 0;
  const { registered } = mountIndex({
    iam: { getSession: () => session, getView: () => view },
    reader: { read: async () => { reads += 1; return EMPLOYEE_LIST; } },
    onAction: () => { actions += 1; },
  });
  const tool = registered.get(QUERY_TOOL);
  for (const [invalidSession, invalidView] of [
    [undefined, readyView],
    [{ ...readySession, status: 'expired' }, readyView],
    [{ ...readySession, signedIn: false }, readyView],
    [readySession, { ...readyView, state: 'expired' }],
  ]) {
    session = invalidSession;
    view = invalidView;
    const denied = parse(await tool.execute(MY_CHANGES_QUERY));
    assert.equal(denied.reason, 'IAM_SESSION_REQUIRED');
    assert.equal(denied.next_action, 'sign-in');
  }
  assert.equal(actions, 0);
  assert.equal(reads, 0);

  session = readySession;
  view = readyView;
  assert.equal(parse(await tool.execute(MY_CHANGES_QUERY)).ok, true);
  assert.equal(actions, 1);
  assert.equal(reads, 1);
});

test('DOP employee session: policy delay cannot dispatch the old request under a new login', async () => {
  let binding = 'login-1';
  let reads = 0;
  const entered = Promise.withResolvers();
  const admitted = Promise.withResolvers();
  const { registered } = mountIndex({
    iam: employeeIam(() => binding),
    reader: { read: async () => { reads += 1; return EMPLOYEE_LIST; } },
    async execute(operation) {
      entered.resolve();
      await admitted.promise;
      return operation();
    },
  });
  const result = registered.get(QUERY_TOOL).execute(MY_CHANGES_QUERY);
  await entered.promise;
  binding = 'login-2';
  admitted.resolve();
  assert.equal(parse(await result).reason, 'IAM_SESSION_REQUIRED');
  assert.equal(reads, 0);
});

test('DOP employee session: tool withholds completed results if IAM changes before policy returns', async () => {
  let binding = 'login-1';
  const completed = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  const { registered } = mountIndex({
    iam: employeeIam(() => binding),
    reader: { read: async () => EMPLOYEE_LIST },
    async execute(operation) {
      const result = await operation();
      completed.resolve();
      await delivered.promise;
      return result;
    },
  });
  const result = registered.get(QUERY_TOOL).execute(MY_CHANGES_QUERY);
  await completed.promise;
  binding = 'login-2';
  delivered.resolve();
  const denied = parse(await result);
  assert.equal(denied.reason, 'IAM_SESSION_REQUIRED');
  assert.equal(denied.next_action, 'sign-in');
  assert.equal(denied.facts, undefined);
  assert.equal(denied.envelope, undefined);
});

test('装配：3 个工具全部注册，缺命令面时 entryStatus=no-command-face 而工具面照常可用', () => {
  const { registered, service } = mountIndex();
  assert.equal(registered.size, 4);
  assert.deepEqual(service.toolNames(), TOOL_NAMES);
  assert.equal(service.entryStatus(), 'no-command-face');
  assert.deepEqual(service.readActions(), Array.from(READ_ACTIONS));
  assert.equal(service.clarifyWrite, undefined, '恒 denied 的旧澄清写工具已删除，写回只走 change_update');
  assert.equal(typeof service.changeUpdate, 'function', '受控写服务存在（默认被策略拒绝）');
  assert.equal(service.ledger, undefined, '不保留本地写台账：结果以平台回读为准');
});

test('装配：有 commands 服务时注册 devops-change 入口，teardown 一并释放', async () => {
  const commands = fakeCommands();
  const { registered, provided, service, teardown } = mountIndex({ commands: commands.service });
  assert.equal(service.entryStatus(), 'registered');
  assert.equal(commands.registered.length, 1);
  assert.equal(commands.registered[0].name, 'devops-change');
  assert.equal(commands.registered[0].input.hint.includes('变更号'), true);

  const result = await commands.registered[0].handler({ rawInput: '  ' });
  assert.equal(result.kind, 'error');
  assert.match(result.text, /变更号/);

  teardown();
  assert.equal(registered.size, 0);
  assert.equal(commands.registered.length, 0);
  assert.equal(provided.has(SERVICE_KEY), false);
});

test('装配：宿主未注入流程协作者时 apply 自建组合根；未配置运行时环境产出 blocked 卡且零调用', () =>
  withoutDiscoveredCli(async () => {
    // 隔离宿主 PATH：本机装了 dop 时，"未配置"要由本用例自己造，而不是碰运气。
    const { registered, provided } = mountIndex();
    assert.equal(provided.has(FLOW_KEY), true, 'apply 应把自建的流程协作者提供为 devopsFlow（D-1）');
    assert.equal(provided.get(FLOW_KEY).issueWrite, undefined);
    assert.equal(provided.has(READER_KEY), false, '未配置运行时环境时不提供只读适配器（可见 no-reader）');

    const context = parse(await registered.get(CONTEXT_TOOL).execute({ target: 'ARD123456' }));
    assert.equal(context.ok, true, '流程面应可达：即使配置缺失也产出卡并说明原因');
    assert.equal(context.status, 'blocked');
    assert.equal(context.context.changeId, 'ARD123456');
    assert.equal(context.config.dopBin, false, '配置状态只报"配没配"，不回显值');
    assert.ok(
      context.unknowns.some((item) => item.field === 'dop.change.view' && item.reason === 'CONFIG_MISSING'),
      '未配置 dop 必须作为未知项写在卡里（AC-22 fail closed）',
    );
    assert.match(context.text, /未知项/u);
  }));

test('装配：流程协作者就位后工具→服务→协作者逐层交下去，不写任何跨平台台账', async () => {
  const seen = [];
  const flow = {
    context: async (input) => {
      seen.push({ method: 'context', input });
      return { card: { change: input.target }, text: '## 上下文卡' };
    },
    startFromChange: async ({ changeId }) => {
      seen.push({ method: 'startFromChange', changeId });
      return { ok: true, text: '## 上下文卡' };
    },
  };
  const { registered, service } = mountIndex({ flow });

  const context = parse(await registered.get(CONTEXT_TOOL).execute({ target: 'ARD123456' }));
  assert.equal(context.ok, true);
  assert.equal(context.card.change, 'ARD123456');
  assert.deepEqual(seen[0], { method: 'context', input: { target: 'ARD123456' } });
  assert.equal(service.ledger, undefined);
});

test('装配：产物落盘要先用入口绑定变更号，写出后路径与头部可核对', async () => {
  const repoRoot = mkdtempSync(path.join(tmpdir(), 'forge-devops-assembly-'));
  try {
    const flow = {
      startFromChange: async () => ({ ok: true, status: 'ready', changeId: 'ARD123456', text: '## 上下文卡' }),
    };
    const { registered } = mountIndex({ flow });

    const before = parse(
      await registered.get(ARTIFACT_TOOL).execute({
        repoRoot,
        kind: 'context',
        body: '## 上下文卡',
        meta: { sourceType: 'mock', sourceRevision: 'dop:abc123' },
      }),
    );
    assert.equal(before.ok, false);
    assert.equal(before.reason, 'MISSING_CHANGE_ID');

    const mounted = mountIndex({ flow });
    assert.equal((await mounted.service.startFromChange('ARD123456')).ok, true);
    const written = parse(
      await mounted.registered.get(ARTIFACT_TOOL).execute({
        repoRoot,
        kind: 'context',
        body: '## 上下文卡',
        meta: { sourceType: 'mock', sourceRevision: 'dop:abc123', commit: null },
      }),
    );
    assert.equal(written.ok, true);
    assert.ok(written.artifact.path.endsWith(path.join('.dsh-devops', 'ARD123456', 'context.md')));
    const text = readFileSync(written.artifact.path, 'utf8');
    assert.equal(text.split('\n')[0], '---');
    assert.match(text, /^change: ARD123456$/m);
    assert.match(text, /^kind: context$/m);
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test('写回经装配层：先读再写、目标不一致拒绝、门禁收到动作与目标、done 才 ok', async () => {
  const seen = [];
  const reader = {
    read: async ({ target }) => ({
      status: 'succeeded',
      target_ref: target,
      source_revision: 'dop:sha',
      observed_at: '2026-11-04T00:00:00.000Z',
      raw: { id: target, title: 't', status: 'open' },
    }),
  };
  const flow = {
    startFromChange: async () => ({ ok: true, text: '## 上下文卡' }),
    context: async () => ({ card: { change: 'ARD123456' }, text: '## 上下文卡' }),
    changeUpdate: async ({ changeId, summary }) => ({
      status: 'done',
      target_ref: changeId,
      fields: { summary },
      readback: { ok: true },
      retry_policy: 'none',
    }),
  };
  const { registered, service } = mountIndex({ flow, reader, write: true, onAction: (entry) => seen.push(entry) });
  const writes = () => seen.filter((entry) => entry.action === FLOW_ACTIONS.CHANGE_UPDATE);
  const tool = registered.get(UPDATE_TOOL);
  const ask = (target) => tool.execute({ target, summary: '新标题', confirm: { object: target } });

  const before = parse(await ask('ARD123456'));
  assert.equal(before.ok, false);
  assert.equal(before.reason, 'MISSING_CHANGE_ID', '没读过就不能写');
  assert.equal(writes().length, 0, '绑定不成立时零下游');

  await service.read({ action: 'change.read', target: 'ARD123456' });
  const wrong = parse(await ask('ARD999999'));
  assert.equal(wrong.reason, 'TARGET_NOT_BOUND', '只能写会话已读到的那条变更');
  assert.equal(writes().length, 0);

  const ok = parse(await ask('ARD123456'));
  assert.equal(ok.ok, true);
  assert.equal(ok.result.status, 'done');
  assert.deepEqual(writes().at(-1), { action: FLOW_ACTIONS.CHANGE_UPDATE, target: 'ARD123456' }, '门禁收到动作与目标');
});

test('装配：上下文卡 ready 才绑定变更号，blocked 不绑定（入口与聚合读同一规则）', async () => {
  const readyCard = {
    ok: true,
    status: 'ready',
    changeId: 'ARD123456',
    card: { change: { changeId: 'ARD123456' } },
    text: '## 上下文卡',
  };
  const readyFlow = { context: async () => readyCard, startFromChange: async () => readyCard };
  const ready = mountIndex({ flow: readyFlow });
  assert.equal(ready.service.changeId(), null);
  await ready.service.context({ target: 'ARD123456' });
  assert.equal(ready.service.changeId(), 'ARD123456', '卡片 ready 即绑定，落盘不必再走命令入口');

  const viaEntry = mountIndex({ flow: readyFlow });
  await viaEntry.service.startFromChange('ARD123456');
  assert.equal(viaEntry.service.changeId(), 'ARD123456', '入口读到就绪卡即绑定');

  const blockedCard = {
    ok: true,
    status: 'blocked',
    changeId: 'ARD123456',
    card: {},
    unknowns: [{ field: 'dop.change.view', reason: 'CONFIG_MISSING' }],
    text: '## 上下文卡',
  };
  const blockedFlow = { context: async () => blockedCard, startFromChange: async () => blockedCard };
  const blocked = mountIndex({ flow: blockedFlow });
  await blocked.service.context({ target: 'ARD123456' });
  assert.equal(blocked.service.changeId(), null, '事实不全的卡不得绑定变更号');
  await blocked.service.startFromChange('ARD123456');
  assert.equal(blocked.service.changeId(), null, '阻塞响应不得绑定变更号');

  // 就绪后再遇阻塞：保留上一次成功绑定，不覆盖也不清空（issue #342 完成标准 3）。
  const seq = mountIndex({
    flow: {
      startFromChange: async ({ changeId }) => (changeId === 'ARD123456' ? readyCard : blockedCard),
    },
  });
  await seq.service.startFromChange('ARD123456');
  await seq.service.startFromChange('ARD999999');
  assert.equal(seq.service.changeId(), 'ARD123456', '阻塞响应保留上一次成功加载的变更上下文');

  // 已绑 ARD123456 后请求 ARD999999、注入却回 ARD123456 的就绪卡：命令报不可确认，
  // 旧绑定必须原样保留（评审意见：号不匹配时既不能当成功，也不能被覆盖）。
  const mismatchAfterBind = mountIndex({
    flow: { startFromChange: async () => readyCard },
  });
  await mismatchAfterBind.service.startFromChange('ARD123456');
  await mismatchAfterBind.service.startFromChange('ARD999999');
  assert.equal(mismatchAfterBind.service.changeId(), 'ARD123456', '号不匹配的就绪卡保留旧绑定');

  // `ok` 缺失/为 false 的卡片即使状态自称 ready、号也对得上，也不能绑定（fail closed）。
  for (const card of [
    { ...readyCard, ok: undefined },
    { ...readyCard, ok: false },
  ]) {
    const unconfirmed = mountIndex({ flow: { startFromChange: async () => card } });
    await unconfirmed.service.startFromChange('ARD123456');
    assert.equal(unconfirmed.service.changeId(), null, '未显式自报 ok=true 的卡片不得绑定');
  }

  const empty = mountIndex({ flow: { startFromChange: async () => ({}) } });
  await empty.service.startFromChange('ARD123456');
  assert.equal(empty.service.changeId(), null, '空响应不能留下半绑定状态');

  const mismatch = mountIndex({
    flow: { startFromChange: async () => ({ ok: true, status: 'ready', changeId: 'ARD999999', text: '卡' }) },
  });
  await mismatch.service.startFromChange('ARD123456');
  assert.equal(mismatch.service.changeId(), null, '就绪卡自报的变更号与请求不一致时不得绑定');

  const unreported = mountIndex({
    flow: { startFromChange: async () => ({ ok: true, status: 'ready', text: '卡' }) },
  });
  await unreported.service.startFromChange('ARD123456');
  assert.equal(unreported.service.changeId(), null, '就绪卡未自报变更号时不可确认，不得绑定');

  const contextMismatch = mountIndex({
    flow: { context: async () => ({ ok: true, status: 'ready', changeId: 'ARD999999', text: '卡' }), startFromChange: async () => null },
  });
  await contextMismatch.service.context({ target: 'ARD123456' });
  assert.equal(contextMismatch.service.changeId(), null, '聚合读与入口同一判据：自报号不符不得绑定');

  const contextUnreported = mountIndex({
    flow: { context: async () => ({ ok: true, status: 'ready', text: '卡' }), startFromChange: async () => null },
  });
  await contextUnreported.service.context({ target: 'ARD123456' });
  assert.equal(contextUnreported.service.changeId(), null, '聚合读与入口同一判据：未自报号不得绑定');

  // `forge_devops_change_context` 的 target 是必填（schema required）；直调 service 不传 target 时
  // 没有"这次请求的是哪个变更"，绑上卡片自报号等于替调用方猜目标，故 fail closed。
  const contextNoTarget = mountIndex({
    flow: {
      context: async () => ({ ok: true, status: 'ready', changeId: 'ARD123456', text: '卡' }),
      startFromChange: async () => null,
    },
  });
  await contextNoTarget.service.context({});
  assert.equal(contextNoTarget.service.changeId(), null, '未指定请求号时不绑定');

  // flow 按 `target || changeId` 取号，装配层必须同口径：只传 changeId 的调用方也要能绑定。
  const contextByChangeId = mountIndex({
    flow: {
      context: async () => ({ ok: true, status: 'ready', changeId: 'ARD123456', text: '卡' }),
      startFromChange: async () => null,
    },
  });
  await contextByChangeId.service.context({ changeId: 'ARD123456' });
  assert.equal(contextByChangeId.service.changeId(), 'ARD123456', '只传 changeId 时按同一目标号绑定');
});

test('装配：artifact_write 的 data 经真实 service 落盘，body/data 互斥与机检失败由 artifacts 报出', async () => {
  const repoRoot = mkdtempSync(path.join(tmpdir(), 'forge-devops-data-'));
  try {
    const flow = { startFromChange: async () => ({ ok: true, status: 'ready', changeId: 'ARD123456', text: '## 上下文卡' }) };
    const { registered, service } = mountIndex({ flow });
    assert.equal((await service.startFromChange('ARD123456')).ok, true);
    const tool = registered.get(ARTIFACT_TOOL);

    // 互斥由 service（真实 artifacts.mjs）判定，工具层原样透出原因码与下一步。
    const mismatch = parse(
      await tool.execute({
        repoRoot,
        kind: 'context',
        body: '## 上下文卡',
        data: { findings: [] },
        meta: { sourceType: 'mock', sourceRevision: 'dop:abc123' },
      }),
    );
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.reason, 'ARTIFACT_ARGUMENT_MISMATCH');
    assert.equal(mismatch.next_action, 'fix-arguments', '参数互斥是可修正的：下一步改参数，而不是找管理员');
    assert.equal(typeof mismatch.hint, 'string', '参数互斥必须附带 JIT hint 指引 body/data 互斥规则');
    assert.ok(mismatch.hint.length > 0);

    // clarify 机检不通过：信封必须把逐条 problems 带回，否则调用方无从修正（只回一句"未通过机检"
    // 等于把可自动纠正的错误变成必须读源码的错误）。
    const badClarify = parse(
      await tool.execute({
        repoRoot,
        kind: 'clarify',
        data: {
          findings: [
            {
              id: 'Q-9',
              kind: 'acceptance',
              question: '只有单项、且没有列出代价的问题是合格的澄清单吗？',
              basis: 'acceptance_criteria[1]',
              options: [{ id: 'O-1', label: '唯一选项' }],
              recommendation: { optionId: 'O-1', why: '没有别的选择' },
            },
          ],
        },
        meta: { sourceType: 'mock', sourceRevision: 'dop:abc123' },
      }),
    );
    assert.equal(badClarify.ok, false);
    assert.equal(badClarify.reason, 'ARTIFACT_CLARIFY_INVALID');
    assert.ok(Array.isArray(badClarify.problems) && badClarify.problems.length > 0, '机检失败必须带回逐条 problems');
    assert.ok(
      badClarify.problems.every((problem) => typeof problem.rule === 'string' && problem.rule !== ''),
      '每条 problems 都要有可定位的 rule（pros 空、cons 空、零选项…）',
    );
    assert.equal(typeof badClarify.detail, 'string', 'detail 仍是字符串：卡片与 report 按字符串读，不混对象');
    assert.match(badClarify.hint, /findings\[\]/u, 'clarify 机检失败必须附带 JIT hint 说明 findings 必填字段');

    // clarify：data.findings 经机检后渲染落盘（正文不是调用方给的）。
    const clarify = parse(
      await tool.execute({
        repoRoot,
        kind: 'clarify',
        data: {
          findings: [
            {
              id: 'Q-1',
              kind: 'acceptance',
              question: '“可用”指什么？',
              basis: 'acceptance_criteria[1]',
              options: [
                { id: 'O-1', label: '可通过构建', effect: '只看构建', pros: ['快'], cons: ['漏性能'] },
                { id: 'O-2', label: '通过性能基线', effect: '先补基线', pros: ['可量化'], cons: ['慢'] },
              ],
              recommendation: { optionId: 'O-2', why: '与需求一致' },
            },
          ],
        },
        meta: { sourceType: 'mock', sourceRevision: 'dop:abc123' },
      }),
    );
    assert.equal(clarify.ok, true);
    const clarifyText = readFileSync(clarify.artifact.path, 'utf8');
    assert.match(clarifyText, /^kind: clarify$/mu);
    assert.match(clarifyText, /## 硬门禁项/u);
    assert.ok(clarify.artifact.path.endsWith(path.join('.dsh-devops', 'ARD123456', 'clarify.md')));

    // plan：缺验证方式 → 机检不通过，错误 detail 带逐条 gaps，且不落盘。
    const plan = parse(
      await tool.execute({
        repoRoot,
        kind: 'plan',
        data: {
          criteria: ['验收一'],
          items: [{ id: 'P-1', criterionIndex: 1, change: '实现', verification: [] }],
        },
        meta: { sourceType: 'mock', sourceRevision: 'dop:abc123' },
      }),
    );
    assert.equal(plan.ok, false);
    assert.equal(plan.reason, 'ARTIFACT_PLAN_INVALID');
    assert.equal(plan.next_action, 'fix-content');
    assert.match(plan.detail, /交付计划未通过机检/u, '拒绝必须可见：detail 说明是机检不通过');
    assert.ok(Array.isArray(plan.gaps) && plan.gaps.length > 0, 'plan 机检失败必须带回逐条 gaps');
    assert.ok(
      plan.gaps.every((gap) => typeof gap.reason === 'string' && gap.reason !== '' && 'criterionIndex' in gap),
      '每条 gaps 带原因与验收条件定位',
    );
    assert.equal(typeof plan.detail, 'string', 'detail 仍是字符串：卡片与 report 按字符串读，不混对象');
    assert.match(plan.hint, /criteria\[\]/u, 'plan 机检失败必须附带 JIT hint 说明 criteria/items 必填字段');
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test('端到端：query change.read 经工具→服务→门禁→流程读成功即绑定，artifact_write 无需命令入口', async () => {
  const seen = [];
  const repoRoot = mkdtempSync(path.join(tmpdir(), 'forge-devops-e2e-'));
  try {
    const reader = {
      read: async ({ action, target, status }) => {
        seen.push({ action, target, status });
        if (action === 'change.list') {
          return {
            status: 'succeeded',
            target_ref: 'changes',
            source_revision: 'dop:list',
            command: 'dop change list --json',
            user: 'alice',
            total: 1,
            count: 1,
            filter: null,
            items: [{ id: 'ARD123456' }],
            raw: { user: 'alice', total: 1, changes: [{ id: 'ARD123456' }] },
          };
        }
        return {
          status: 'succeeded',
          target_ref: target,
          source_revision: 'dop:sha',
          observed_at: '2026-11-03T00:00:00.000Z',
          command: `dop change view ${target} --json`,
          raw: { id: 'ARD123456', title: '示例变更', status: 'in_progress' },
        };
      },
    };
    const flow = {
      context: async (input) => ({ card: { change: input.target }, text: '## 上下文卡' }),
      startFromChange: async () => ({ ok: true, text: '## 上下文卡' }),
    };
    const { registered, service } = mountIndex({ flow, reader, iam: employeeIam() });
    assert.equal(service.readActions().length, 2);
    assert.equal(service.entryStatus(), 'no-command-face', '本用例没有命令面：落盘只能靠读成功后的绑定');

    // 未读就写：仍然拒绝（绑定不是默认值）。
    const before = parse(
      await registered.get(ARTIFACT_TOOL).execute({
        repoRoot,
        kind: 'context',
        body: '## 上下文卡',
        meta: { sourceType: 'mock', sourceRevision: 'dop:sha' },
      }),
    );
    assert.equal(before.ok, false);
    assert.equal(before.reason, 'MISSING_CHANGE_ID');

    const read = parse(await registered.get(QUERY_TOOL).execute({ action: 'change.read', target: 'ARD123456' }));
    assert.equal(read.ok, true);
    assert.equal(read.envelope.status, 'succeeded');
    assert.deepEqual(seen, [{ action: 'change.read', target: 'ARD123456', status: undefined }]);
    assert.equal(read.facts.raw.id, 'ARD123456', 'raw 记录原样交回');
    assert.equal(read.facts.normalize_error, null);
    assert.equal(read.facts.normalized.changeId, 'ARD123456', '归一投影与上下文卡同一映射');
    assert.equal(service.changeId(), 'ARD123456', '读成功即绑定');

    const artifact = parse(
      await registered.get(ARTIFACT_TOOL).execute({
        repoRoot,
        kind: 'context',
        body: '## 上下文卡',
        meta: { sourceType: 'mock', sourceRevision: 'dop:sha' },
      }),
    );
    assert.equal(artifact.ok, true, 'change.read 绑定后落盘可完成（Web 会话无命令入口也成立）');
    assert.ok(artifact.artifact.path.endsWith(path.join('.dsh-devops', 'ARD123456', 'context.md')));

    // change.list 不改变绑定：只读清单不是"当前变更"。
    const listed = parse(await registered.get(QUERY_TOOL).execute({ action: 'change.list', target: '@me', status: 'open' }));
    assert.equal(listed.ok, true);
    assert.deepEqual(seen[1], { action: 'change.list', target: '@me', status: 'open' });
    assert.equal(listed.facts.user, 'alice');
    assert.equal(service.changeId(), 'ARD123456', '清单读不覆盖已绑定的变更号');
  } finally {
    rmSync(repoRoot, { recursive: true, force: true });
  }
});

test('装配：change.read 归一失败不抛错，raw 照常返回并写 normalize_error', async () => {
  const reader = {
    read: async ({ target }) => ({
      status: 'succeeded',
      target_ref: target,
      source_revision: 'dop:broken',
      raw: { id: 'ARD123456' },
    }),
  };
  const { service } = mountIndex({ reader });
  const result = await service.read({ action: 'change.read', target: 'ARD123456' });
  assert.equal(result.status, 'succeeded', '读事实成功了，不能因为归一失败而报读失败');
  assert.equal(result.facts.normalized, null);
  assert.equal(result.facts.normalize_error, 'CONTEXT_RECORD_INVALID');
  assert.deepEqual(result.facts.raw, { id: 'ARD123456' }, 'raw 仍然返回');
  assert.equal(service.changeId(), 'ARD123456', '归一失败不影响绑定（读成功即绑定）');
});

test('装配：change.read 读回的记录号与请求号不符时不绑定', async () => {
  const reader = {
    read: async ({ target }) => ({
      status: 'succeeded',
      target_ref: target,
      source_revision: 'dop:swapped',
      raw: {
        id: 'ARD999999',
        title: '积分商城改造',
        status: 'in_progress',
        type: 'requirement',
        owner: 'hosea',
        description: '积分商城支持兑换券',
        acceptance_criteria: ['兑换券可抵扣'],
        created_at: '2026-10-20T00:00:00Z',
        sub_systems: [{ code: 'points-mall', name: '积分商城' }],
        user_stories: [],
      },
    }),
  };
  const { service } = mountIndex({ reader });
  const result = await service.read({ action: 'change.read', target: 'ARD123456' });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.facts.normalize_error, 'CONTEXT_ID_MISMATCH');
  assert.equal(service.changeId(), null, '信封成功但记录是别的变更号，不得绑定');
});


test('写回经装配层：变更号与正文进到门禁，身份与取消信号按调用方透传', async () => {
  const seenExec = [];
  const reader = {
    read: async ({ target }) => ({
      status: 'succeeded',
      target_ref: target,
      source_revision: 'dop:sha',
      observed_at: '2026-11-04T00:00:00.000Z',
      raw: { id: target, title: 't', status: 'open' },
    }),
  };
  const flow = {
    startFromChange: async () => ({ ok: true, text: '卡' }),
    context: async () => ({ card: {}, text: '卡' }),
    changeUpdate: async ({ changeId }) => ({ status: 'done', target_ref: changeId, readback: { ok: true } }),
  };
  const { registered, service } = mountIndex({
    flow,
    reader,
    write: true,
    onExec: (entry) => seenExec.push(entry),
  });
  await service.read({ action: 'change.read', target: 'ARD123456' });
  const agent = { id: 'agent-9' };
  const controller = new AbortController();
  const tool = registered.get(UPDATE_TOOL);
  const result = await tool.execute(
    { target: 'ARD123456', summary: '新标题', description: '新描述', confirm: { object: 'ARD123456' } },
    { agent, signal: controller.signal, callId: 'call-host-21' },
  );
  const write = seenExec.filter((entry) => entry.action === FLOW_ACTIONS.CHANGE_UPDATE).at(-1);
  assert.ok(write !== undefined, `写回没有进到门禁：${JSON.stringify(result)}`);
  assert.equal(write.exec.arguments.changeId, 'ARD123456', '变更号要同时进 arguments 供确认卡片与审计定位');
  assert.equal(write.exec.arguments.target, 'ARD123456');
  assert.equal(write.exec.content.title, '新标题');
  assert.equal(write.exec.content.body, '新描述');
  assert.equal(write.exec.agent, agent);
  assert.equal(write.exec.signal, controller.signal);
  assert.equal(write.exec.callId, 'call-host-21', '宿主 callId 必须原样到门禁：复用判定用它，合成 id 会让复用永不命中');
  const synthetic = await (async () => {
    await tool.execute(
      { target: 'ARD123456', summary: '再写一次', confirm: { object: 'ARD123456' } },
      {},
    );
    return seenExec.filter((entry) => entry.action === FLOW_ACTIONS.CHANGE_UPDATE).at(-1).exec.callId;
  })();
  assert.match(String(synthetic), /^devops-write-\d+$/u, '没有宿主 callId 时回落到合成 id，仍然可审计');
});
