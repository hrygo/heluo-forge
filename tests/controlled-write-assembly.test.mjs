/**
 * 跨包真实组合装配与调用级审计回归（issue #404）。
 *
 * 在同一隔离宿主内装配真实的 `@heluo/forge-core-policy`、企业底座实发 `cordis.patch.yml`
 * 策略目录，以及真实的 `@heluo/forge-plugin-gitee`、`@heluo/forge-plugin-devops`、
 * `@heluo/forge-plugin-experts` 写适配，验证：
 *   1. 从实际对外注册的命令/工具枚举全部受控写入口，核对动作、目标与底座目录一一对应；
 *   2. 单装、并装（互换顺序）、受控配置覆盖与热重载全形态；
 *   3. IAM 身份不可用或目录缺失时写拒绝且零业务调用，只读入口保持通过；
 *   4. memory 与 file 两类审计落点上的调用级唯一 operationId 核验语义等价；
 *   5. 审计写入故障注入：区分执行前拒绝与执行后待确认，恢复过程零重复执行。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { apply as applyPolicy, createFileSink } from '@heluo/forge-core-policy';
import {
  apply as applyDevops,
  FLOW_KEY as DEVOPS_FLOW_KEY,
  FLOW_TOOLS as DEVOPS_FLOW_TOOLS,
  QUERY_TOOL as DEVOPS_QUERY_TOOL,
  READER_KEY as DEVOPS_READER_KEY,
} from '@heluo/forge-plugin-devops';
import {
  apply as applyGitee,
  GITEE_TOOLS,
} from '@heluo/forge-plugin-gitee';
import { createExpertPolicyAdapter } from '../packages/forge-plugin-experts/src/policy-adapter.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE_PATCH_PATH = join(ROOT, 'packages', 'forge-enterprise-bundle', 'cordis.patch.yml');

/** 解析企业底座补丁层中的 `heluo-policy` 实发目录。 */
function loadEnterprisePolicyCatalog() {
  const yaml = readFileSync(BASE_PATCH_PATH, 'utf8');
  const match = /^ {8}catalog:\n((?: {10}- \{[^\n]+\}\n)+)/mu.exec(yaml);
  assert.ok(match, '企业底座补丁层必须包含 heluo-policy catalog');
  return match[1]
    .trim()
    .split('\n')
    .map((line) => {
      const parsed = /^- \{ action: '([^']+)', target: '([^']+)', category: '([^']+)' \}$/u.exec(line.trim());
      assert.ok(parsed, `无法解析目录行: ${line}`);
      return { action: parsed[1], target: parsed[2], category: parsed[3] };
    });
}

/** 构造真实多插件宿主桩：支持 tools.register / tools.guard / commands.register / on / effect / iam / userQuestions。 */
function createAssemblyHost({ signedIn = true, subject = 'svc-assembly-test', allowConfirm = true } = {}) {
  const services = new Map();
  const tools = new Map();
  const commands = new Map();
  const listeners = new Map();
  const guards = [];
  const effects = [];
  let iamState = { signedIn, subject };

  const iamService = {
    getView: () => (iamState.signedIn
      ? { state: 'ready', signedIn: true, principal: { subject: iamState.subject }, accessExpiresAt: Date.now() + 3_600_000 }
      : { state: 'signed-out', signedIn: false, principal: null }),
    getSession: () => (iamState.signedIn
      ? {
        status: 'ready',
        signedIn: true,
        principal: { issuer: 'https://iam.corp.example', subject: iamState.subject },
        accessExpiresAt: Date.now() + 3_600_000,
      }
      : { status: 'signed-out', signedIn: false, principal: null }),
  };
  services.set('iam', iamService);

  if (allowConfirm) {
    services.set('userQuestions', {
      ask: async (request) => ({
        answers: request.questions.map((question) => ({ id: question.id, selected: [question.options[0].label] })),
      }),
    });
  }

  const ctx = {
    get: (key) => {
      if (key === 'commands') {
        return {
          register(definition) {
            commands.set(definition.name, definition);
            return () => commands.delete(definition.name);
          },
        };
      }
      return services.get(key);
    },
    provide(key, value) {
      services.set(key, value);
      return () => {
        if (services.get(key) === value) services.delete(key);
      };
    },
    effect(factory) {
      const cleanup = factory();
      if (typeof cleanup === 'function') effects.push(cleanup);
      return () => {
        const index = effects.indexOf(cleanup);
        if (index >= 0) effects.splice(index, 1);
      };
    },
    on(event, listener) {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return () => {
        const index = list.indexOf(listener);
        if (index >= 0) list.splice(index, 1);
      };
    },
    tools: {
      guard(fn) {
        guards.push(fn);
        return () => {
          const index = guards.indexOf(fn);
          if (index >= 0) guards.splice(index, 1);
        };
      },
      register(definition) {
        tools.set(definition.name, definition);
        return () => tools.delete(definition.name);
      },
    },
  };

  function disposeAll() {
    for (const cleanup of effects.splice(0).reverse()) {
      try {
        cleanup();
      } catch {
        // 清理阶段不遮盖用例断言
      }
    }
  }

  return {
    ctx,
    services,
    tools,
    commands,
    guards,
    listeners,
    setIam(next) {
      iamState = { ...iamState, ...next };
    },
    disposeAll,
  };
}

function makeFakeDevopsPorts(counters) {
  return {
    reader: {
      read: async ({ action, target }) => {
        counters.devopsReads += 1;
        return { status: 'succeeded', target_ref: target, source_revision: 'rev-1', action, changeId: target };
      },
    },
    flow: {
      startFromChange: async () => ({ status: 'succeeded' }),
      context: async ({ target }) => ({ status: 'succeeded', card: { ready: true, changeId: target } }),
      changeUpdate: async ({ changeId }) => {
        counters.devopsWrites += 1;
        return { status: 'done', changeId, source_revision: 'rev-2' };
      },
    },
  };
}

function readRecordsOf(sinkKind, policy, logsDir) {
  if (sinkKind === 'memory') return policy.auditRecords();
  const files = readdirSync(logsDir).filter((name) => /^forge-policy-\d{4}-\d{2}-\d{2}\.jsonl$/u.test(name)).sort();
  return files.flatMap((name) => readFileSync(join(logsDir, name), 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line)));
}

test('跨包真实组合装配：从实际注册工具与受控命令全量枚举受控写入口，并与底座目录一一对应', () => {
  const catalog = loadEnterprisePolicyCatalog();
  assert.equal(catalog.length, 8, '企业底座应声明 8 条受控写目录');

  // 单装 A（底座 + Gitee）、单装 B（底座 + DevOps）、并装正反顺序
  for (const order of [['gitee'], ['devops'], ['gitee', 'devops'], ['devops', 'gitee']]) {
    const host = createAssemblyHost();
    try {
      applyPolicy(host.ctx, { catalog, audit: { sink: 'memory', buffer: 1000, keepDays: 7 } });
      const counters = { devopsReads: 0, devopsWrites: 0 };
      const ports = makeFakeDevopsPorts(counters);
      host.services.set(DEVOPS_READER_KEY, ports.reader);
      host.services.set(DEVOPS_FLOW_KEY, ports.flow);

      for (const plugin of order) {
        if (plugin === 'gitee') applyGitee(host.ctx, {});
        if (plugin === 'devops') applyDevops(host.ctx, {});
      }

      const policy = host.services.get('policy');
      assert.ok(policy, `${order.join('+')} 必须存在唯一共享策略`);
      assert.equal(host.guards.length, 1, `${order.join('+')} 只能有一份硬门禁 guard`);
      assert.equal(host.commands.has('policy-audit'), true, '只读 /policy-audit 命令应随策略装配');

      const expectedTools = [
        ...(order.includes('gitee') ? GITEE_TOOLS : []),
        ...(order.includes('devops') ? [DEVOPS_QUERY_TOOL, ...Object.keys(DEVOPS_FLOW_TOOLS)] : []),
      ];
      assert.deepEqual([...host.tools.keys()].sort(), [...expectedTools].sort(), `${order.join('+')} 工具面必须全量可枚举且无重复`);

      // 并装时枚举所有实际对外注册的受控写入口并核对动作/目标/目录
      if (order.length === 2) {
        const giteeService = host.services.get('gitee');
        const giteeWriteToolActions = {
          forge_gitee_issue_write: { action: 'gitee.issue.write', target: 'issue' },
          forge_gitee_pr_write: { action: 'gitee.pr.write', target: 'pull-request' },
          forge_gitee_review_publish: { action: 'gitee.review.publish', target: 'pull-request' },
          forge_gitee_review_record: { action: 'gitee.review.record', target: 'pull-request' },
        };
        assert.deepEqual([...giteeService.writeTools()].sort(), Object.keys(giteeWriteToolActions).sort());
        assert.equal(host.tools.has('forge_gitee_git_push'), true, 'git push 受控写工具必须已注册');

        const devopsWriteEntries = Object.entries(DEVOPS_FLOW_TOOLS)
          .filter(([, spec]) => spec.kind === 'write')
          .map(([toolName, spec]) => [toolName, { action: spec.action, target: 'change' }]);
        assert.deepEqual(devopsWriteEntries, [['forge_devops_change_update', { action: 'change.clarification.write', target: 'change' }]]);

        // 全部对外受控写动作（含 git push 与专家外发两项受控写）必须与底座目录精确吻合
        const enumerated = new Map([
          ...Object.values(giteeWriteToolActions).map((item) => [item.action, item.target]),
          ['gitee.git.push', 'repository'],
          ...devopsWriteEntries.map(([, item]) => [item.action, item.target]),
          ['expert.dispatch', 'expert'],
          ['expert.followup', 'expert-task'],
        ]);
        assert.deepEqual([...enumerated.keys()].sort(), catalog.map((item) => item.action).sort());
        for (const [action, expectedTarget] of enumerated) {
          const entry = policy.catalog.get(action);
          assert.ok(entry, `动作 ${action} 必须在生效目录中存在`);
          assert.equal(entry.target, expectedTarget, `动作 ${action} 的目录目标必须匹配`);
        }
      }
    } finally {
      host.disposeAll();
    }
    assert.equal(host.tools.size, 0, `${order.join('+')} 卸载后工具必须归零`);
    assert.equal(host.guards.length, 0, `${order.join('+')} 卸载后 guard 必须归零`);
  }
});

test('跨包真实装配：缺 IAM 身份或目录覆盖缺项时全部写入口拒绝零调用，只读入口正常通过，热重载后新配置生效', async () => {
  const fullCatalog = loadEnterprisePolicyCatalog();
  const counters = { devopsReads: 0, devopsWrites: 0, giteeWrites: 0, expertCalls: 0 };

  const mountAll = (host, { catalog = fullCatalog, rules = {} } = {}) => {
    applyPolicy(host.ctx, { catalog, rules, audit: { sink: 'memory', buffer: 1000, keepDays: 7 } });
    const ports = makeFakeDevopsPorts(counters);
      host.services.set(DEVOPS_READER_KEY, ports.reader);
      host.services.set(DEVOPS_FLOW_KEY, ports.flow);
    applyDevops(host.ctx, {});
    applyGitee(host.ctx, {});
    const expertAdapter = createExpertPolicyAdapter({
      getPolicy: () => host.services.get('policy'),
      resolveAgent: async () => ({
        ctx: host.ctx,
        agent: { kind: 'agent', session: { header: { id: 'sess-1' } } },
      }),
    });
    return {
      policy: host.services.get('policy'),
      gitee: host.services.get('gitee'),
      expertAdapter,
    };
  };

  // 1. IAM 未登录时：DevOps / Gitee / Experts 写全部拒绝且零业务调用；只读查询仍通过
  const unauthHost = createAssemblyHost({ signedIn: false });
  try {
    const { gitee, expertAdapter } = mountAll(unauthHost);
    const readRes = JSON.parse(
      (await unauthHost.tools.get(DEVOPS_QUERY_TOOL).execute({ action: 'change.read', target: 'CHG-2026-0404' })).content[0].text,
    );
    assert.equal(readRes.ok, true, '只读入口不应因写门禁 IAM 检查而不可用');
    assert.equal(counters.devopsReads, 1);

    const devopsWrite = JSON.parse(
      (await unauthHost.tools.get('forge_devops_change_update').execute({
        target: 'CHG-2026-0404',
        summary: 'blocked without iam',
        confirm: { object: 'CHG-2026-0404' },
      })).content[0].text,
    );
    assert.equal(devopsWrite.ok, false);
    assert.match(devopsWrite.detail, /IAM 身份/u);

    const giteeWrite = await gitee.execute({
      action: 'gitee.issue.write',
      target: 'corp/demo#10',
      tool: 'forge_gitee_issue_write',
      confirm: { repo: 'corp/demo', object: 'corp/demo#10' },
      payload: { arguments: { title: 't' }, run: async () => (++counters.giteeWrites, { status: 'done' }) },
    });
    assert.equal(giteeWrite.status, 'denied');
    assert.match(giteeWrite.detail, /IAM 身份/u);

    await assert.rejects(
      () => expertAdapter.executeEgress(
        { action: 'expert.dispatch', expertId: 'exp-1', orgId: 'org-1', sessionId: 'sess-1', payloadDigest: 'd1', taskText: 'hi' },
        async () => (++counters.expertCalls, { ok: true }),
      ),
      /EXPERT_POLICY_DENIED|refused/u,
    );

    assert.equal(counters.devopsWrites, 0);
    assert.equal(counters.giteeWrites, 0);
    assert.equal(counters.expertCalls, 0);
  } finally {
    unauthHost.disposeAll();
  }

  // 2. 受控配置覆盖（删掉 change.clarification.write + denyUnknownAction=true）→ 拒绝写 + 热重载恢复
  const overrideHost = createAssemblyHost({ signedIn: true });
  try {
    const trimmed = fullCatalog.filter((entry) => entry.action !== 'change.clarification.write');
    mountAll(overrideHost, { catalog: trimmed, rules: { denyUnknownAction: true } });

    const readBefore = JSON.parse(
      (await overrideHost.tools.get(DEVOPS_QUERY_TOOL).execute({ action: 'change.read', target: 'CHG-2026-0404' })).content[0].text,
    );
    assert.equal(readBefore.ok, true);

    const deniedWrite = JSON.parse(
      (await overrideHost.tools.get('forge_devops_change_update').execute({
        target: 'CHG-2026-0404',
        summary: 'blocked by trimmed catalog',
        confirm: { object: 'CHG-2026-0404' },
      })).content[0].text,
    );
    assert.equal(deniedWrite.ok, false);
    assert.match(deniedWrite.detail, /未登记动作|策略目录/u);
    assert.equal(counters.devopsWrites, 0);

    // 热重载：卸载后用完整目录重挂，受控写恢复成功执行 1 次
    overrideHost.disposeAll();
    assert.equal(overrideHost.tools.size, 0);
    mountAll(overrideHost, { catalog: fullCatalog, rules: { denyUnknownAction: true } });

    const readAfter = JSON.parse(
      (await overrideHost.tools.get(DEVOPS_QUERY_TOOL).execute({ action: 'change.read', target: 'CHG-2026-0404' })).content[0].text,
    );
    assert.equal(readAfter.ok, true);
    const allowedWrite = JSON.parse(
      (await overrideHost.tools.get('forge_devops_change_update').execute({
        target: 'CHG-2026-0404',
        summary: 'allowed after reload',
        confirm: { object: 'CHG-2026-0404' },
      })).content[0].text,
    );
    assert.equal(allowedWrite.ok, true);
    assert.equal(counters.devopsWrites, 1);
  } finally {
    overrideHost.disposeAll();
  }
});

for (const sinkKind of ['memory', 'file']) {
  test(`跨包调用级审计（${sinkKind} 落点）：唯一 operationId 串联 begin/settle，故障注入与恢复零重复执行`, async () => {
    const catalog = loadEnterprisePolicyCatalog();
    const home = sinkKind === 'file' ? mkdtempSync(join(tmpdir(), 'forge-404-assembly-')) : undefined;
    const logsDir = home === undefined ? undefined : join(home, 'logs');
    const host = createAssemblyHost({ signedIn: true, subject: 'svc-audit-e2e' });
    const counters = { devopsReads: 0, devopsWrites: 0, giteeWrites: 0 };

    try {
      applyPolicy(host.ctx, {
        catalog,
        audit: { sink: sinkKind, buffer: 1000, keepDays: 7 },
        ...(home === undefined ? {} : { env: { DSH_HOME: home } }),
      });
      const ports = makeFakeDevopsPorts(counters);
      host.services.set(DEVOPS_READER_KEY, ports.reader);
      host.services.set(DEVOPS_FLOW_KEY, ports.flow);
      applyDevops(host.ctx, {});
      applyGitee(host.ctx, {});

      const policy = host.services.get('policy');
      const gitee = host.services.get('gitee');

      // 1. 正常跨包受控写（DevOps + Gitee）各执行 1 次
      await host.tools.get(DEVOPS_QUERY_TOOL).execute({ action: 'change.read', target: 'CHG-2026-0501' });
      const devopsWrite = JSON.parse(
        (await host.tools.get('forge_devops_change_update').execute({
          target: 'CHG-2026-0501',
          summary: 'audit-secret-body-canary',
          confirm: { object: 'CHG-2026-0501' },
        })).content[0].text,
      );
      assert.equal(devopsWrite.ok, true);
      assert.equal(counters.devopsWrites, 1);

      const giteeWrite = await gitee.execute({
        action: 'gitee.issue.write',
        target: 'corp/demo#501',
        tool: 'forge_gitee_issue_write',
        confirm: { repo: 'corp/demo', object: 'corp/demo#501' },
        payload: { arguments: { title: 'gitee-secret-title-canary' }, run: async () => (++counters.giteeWrites, { status: 'done' }) },
      });
      assert.equal(giteeWrite.status, 'done');
      assert.equal(counters.giteeWrites, 1);

      const records = readRecordsOf(sinkKind, policy, logsDir);
      assert.equal(JSON.stringify(records).includes('audit-secret-body-canary'), false, '正文不得落入审计记录');
      assert.equal(JSON.stringify(records).includes('gitee-secret-title-canary'), false, '标题正文不得落入审计记录');

      const devopsPair = records.filter((item) => item.action === 'change.clarification.write');
      const giteePair = records.filter((item) => item.action === 'gitee.issue.write');
      assert.deepEqual(devopsPair.map((item) => item.phase), ['begin', 'settle']);
      assert.deepEqual(giteePair.map((item) => item.phase), ['begin', 'settle']);
      assert.ok(typeof devopsPair[0].operationId === 'string' && devopsPair[0].operationId.length > 0);
      assert.equal(devopsPair[0].operationId, devopsPair[1].operationId);
      assert.ok(typeof giteePair[0].operationId === 'string' && giteePair[0].operationId.length > 0);
      assert.equal(giteePair[0].operationId, giteePair[1].operationId);
      assert.notEqual(devopsPair[0].operationId, giteePair[0].operationId);
      assert.equal(devopsPair[1].decision, 'executed');
      assert.equal(giteePair[1].decision, 'executed');

      // 2. 注入前置审计不可写故障（EACCES）：写入口拒绝且零业务调用，屏障未降级
      const brokenFileSink = createFileSink({
        dir: '/forbidden-404-audit',
        fs: {
          mkdir: async () => {
            const error = new Error('permission denied');
            error.code = 'EACCES';
            throw error;
          },
          readdir: async () => [],
          unlink: async () => {},
          appendFile: async () => {},
        },
      });
      const restoreSink = policy.setAuditSink(brokenFileSink);
      const blockedBeforeExec = await gitee.execute({
        action: 'gitee.issue.write',
        target: 'corp/demo#502',
        tool: 'forge_gitee_issue_write',
        confirm: { repo: 'corp/demo', object: 'corp/demo#502' },
        payload: { arguments: { title: 'blocked' }, run: async () => (++counters.giteeWrites, { status: 'done' }) },
      });
      assert.equal(blockedBeforeExec.status, 'denied');
      assert.equal(counters.giteeWrites, 1, '前置审计写入失败时必须零业务调用');
      assert.equal(policy.auditDegraded(), false, '执行前拒绝不得混淆为执行后缺口');
      restoreSink();

      // 3. 注入后置 settle 写入故障：原调用运行 1 次后产生缺口并阻断后续调用，确认缺口后仅执行新调用且不重放原调用
      let sinkStep = 0;
      policy.setAuditSink({
        kind: sinkKind,
        durable: sinkKind === 'file',
        append() {
          sinkStep += 1;
          if (sinkStep === 2) throw new Error('synthetic settle failure');
        },
      });
      const withSettleGap = await gitee.execute({
        action: 'gitee.issue.write',
        target: 'corp/demo#503',
        tool: 'forge_gitee_issue_write',
        confirm: { repo: 'corp/demo', object: 'corp/demo#503' },
        payload: { arguments: { title: 'settle-gap' }, run: async () => (++counters.giteeWrites, { status: 'done' }) },
      });
      assert.equal(withSettleGap.status, 'done');
      assert.equal(counters.giteeWrites, 2);
      assert.equal(policy.auditDegraded(), true);
      assert.equal(policy.auditGaps().length, 1);

      const blockedDuringGap = await gitee.execute({
        action: 'gitee.issue.write',
        target: 'corp/demo#503',
        tool: 'forge_gitee_issue_write',
        confirm: { repo: 'corp/demo', object: 'corp/demo#503' },
        payload: { arguments: { title: 'must-not-replay' }, run: async () => (++counters.giteeWrites, { status: 'done' }) },
      });
      assert.equal(blockedDuringGap.status, 'denied');
      assert.equal(counters.giteeWrites, 2, '缺口未结清前必须拒绝且零业务调用');

      assert.equal(policy.acknowledgeAuditGaps(), 1);
      assert.equal(policy.auditDegraded(), false);
      assert.equal(counters.giteeWrites, 2, '恢复过程不得自动重放原调用');
    } finally {
      host.disposeAll();
      if (home !== undefined) rmSync(home, { recursive: true, force: true });
    }
  });
}
