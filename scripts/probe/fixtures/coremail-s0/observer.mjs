import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { EXPECTED_FAILURE, GRANT_HEADER, ROUTE, TOOL, VALUE, name as componentId, prepare } from './component/host.mjs';

export const name = 'forge-coremail-s0-observer';
export const inject = ['agents', 'clientModules', 'loader', 'pluginManager', 'sandboxPolicy', 'tools', 'webServer'];

async function waitForBrowser(phase) {
  const directory = process.env.FORGE_COREMAIL_S0_BROWSER_PHASES;
  if (!directory) return;
  const checkpoint = join(directory, phase);
  await writeFile(`${checkpoint}.ready`, '');
  const deadline = Date.now() + 12_000;
  while (!existsSync(`${checkpoint}.ack`) && Date.now() < deadline) await sleep(20);
  assert.ok(existsSync(`${checkpoint}.ack`), `Chromium did not finish ${phase}`);
}

async function exercise(ctx) {
  const owner = await ctx.agents.create({ sessionId: randomUUID(), meta: { cwd: process.cwd() } });
  const other = await ctx.agents.create({ sessionId: randomUUID(), meta: { cwd: process.cwd() } });
  const released = [];
  const phases = [];
  const graphHasComponent = () => ctx.clientModules.graph().entries.some(({ id }) => id === componentId);
  const requestFor = (grant) => new Request(`http://127.0.0.1${ROUTE}`, {
    headers: grant ? { [GRANT_HEADER]: grant.ticket } : undefined,
  });
  const readResource = (request) => ctx.webServer.readResource(request, { id: 's0-peer' });
  const executeCaptured = (tool) => tool.execute({}, {
    agent: owner.agent,
    signal: new AbortController().signal,
  });

  async function dispatch(agent) {
    const result = await ctx.tools.execute({
      agent,
      signal: new AbortController().signal,
      calls: [{ type: 'tool-call', id: randomUUID(), name: TOOL, arguments: '{}' }],
    });
    const value = result.results[0].result;
    return !value.isError && value.content[0]?.text === VALUE;
  }

  async function observe(phase, request) {
    const active = request !== undefined;
    const response = await readResource(request ?? requestFor());
    const facts = {
      phase,
      resourceStatus: response.status,
      toolVisible: ctx.tools.get(TOOL, owner.agent) !== undefined,
      ownerDispatch: await dispatch(owner.agent),
      clientGraph: graphHasComponent(),
    };
    assert.deepEqual([facts.resourceStatus, facts.toolVisible, facts.ownerDispatch, facts.clientGraph],
      [active ? 200 : 404, active, active, active]);
    if (active) assert.equal(await response.text(), VALUE);
    phases.push(facts);
    await waitForBrowser(phase);
  }

  async function settle(fiber, expected) {
    await fiber.await();
    await ctx.loader.await();
    const deadline = Date.now() + 2_000;
    while (graphHasComponent() !== expected && Date.now() < deadline) await sleep(20);
  }

  async function cycle(label, grant, verify) {
    let id;
    let fiber;
    try {
      id = await ctx.loader.create({ name: new URL('component/host.mjs', import.meta.url).href });
      fiber = ctx.loader.resolve(id).fiber;
      await fiber.await();
      if (fiber.error) throw fiber.error;
      await verify(fiber);
    } finally {
      grant.withdraw();
      try {
        if (id !== undefined) ctx.loader.remove(id);
        if (fiber) await settle(fiber, false);
      } catch (error) {
        if (error.message !== EXPECTED_FAILURE) throw error;
        await ctx.loader.await();
      } finally {
        released.push(label);
      }
    }
  }

  const disabled = async () => (await ctx.pluginManager.listPlugins())
    .some((row) => row.patchId === 'forge-coremail-s0-native-disabled' && row.enabled === false);

  try {
    const role = ctx.sandboxPolicy.resolve({ session: owner.agent.session }).mode;
    assert.equal(role, 'workspace-write');
    assert.equal(await disabled(), true);
    await observe('inert');
    const grant = prepare(owner.agent);
    const oldRequest = requestFor(grant);
    let oldTool;
    await cycle('withdrawn', grant, async (fiber) => {
      await settle(fiber, true);
      oldTool = ctx.tools.get(TOOL, owner.agent);
      assert.ok(oldTool, 'the original tool was not registered');
      assert.equal(await executeCaptured(oldTool), VALUE);
      await observe('enabled', oldRequest);
      assert.equal(await dispatch(other.agent), false);
    });
    const assertOldToolRejected = () => assert.rejects(async () => executeCaptured(oldTool), /synthetic grant unavailable/u);
    await assertOldToolRejected();
    assert.equal((await readResource(oldRequest)).status, 404, 'withdrawn request route was still registered');
    await observe('withdrawn');

    const replacement = prepare(owner.agent);
    let supersededResourceStatus;
    await cycle('withdrawn-again', replacement, async (fiber) => {
      await settle(fiber, true);
      await assertOldToolRejected();
      supersededResourceStatus = (await readResource(oldRequest)).status;
      assert.equal(supersededResourceStatus, 403, 'superseded request reached the replacement grant');
      await observe('reenabled', requestFor(replacement));
    });
    assert.equal(grant.calls, 2);
    assert.equal(replacement.calls, 1);
    await observe('withdrawn-again');

    const partial = prepare(owner.agent, true);
    await assert.rejects(cycle('compensated', partial, () => assert.fail('the synthetic attachment should fail')),
      { message: EXPECTED_FAILURE });
    await observe('compensated');
    assert.equal(await disabled(), true);
    assert.deepEqual(released, ['withdrawn', 'withdrawn-again', 'compensated']);
    return {
      ok: true, node: process.version, pid: process.pid, role, phases, nativeDisabledReadback: true,
      oldReferenceRejected: true, supersededResourceStatus, otherAgentDispatchRejected: true, syntheticReleases: released,
    };
  } finally {
    try {
      await other.dispose();
    } finally {
      await owner.dispose();
    }
  }
}

export function apply(ctx) {
  const timer = setTimeout(async () => {
    const result = await exercise(ctx).catch((error) => ({ ok: false, error: String(error.stack ?? error) }));
    const output = process.env.FORGE_COREMAIL_S0_RESULT;
    await writeFile(`${output}.part`, JSON.stringify(result));
    await rename(`${output}.part`, output);
  }, 750);
  ctx.effect(() => () => clearTimeout(timer));
}
