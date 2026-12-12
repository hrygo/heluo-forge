import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { EXPECTED_FAILURE, GRANT_HEADER, ROUTE, SHELL_MARKER, TOOL, VALUE, name as componentId, prepare } from './component/host.mjs';
import { requestService } from './shared-service.mjs';
import { runManagedActivation } from '../../../../packages/forge-enterprise-bundle/src/managed-activation.mjs';

export const name = 'forge-coremail-s0-observer';
export const inject = ['agents', 'clientModules', 'loader', 'pluginManager', 'profileContext', 'sandboxPolicy', 'shellEnv', 'tools', 'webServer'];

async function checkpoint(directory, phase, timeout, observer) {
  if (!directory) return;
  const path = join(directory, phase);
  await writeFile(`${path}.ready`, '');
  const deadline = Date.now() + timeout;
  while (!existsSync(`${path}.ack`) && Date.now() < deadline) await sleep(20);
  assert.ok(existsSync(`${path}.ack`), `${observer} did not finish ${phase}`);
}

async function exercise(ctx) {
  const browserPhases = process.env.FORGE_COREMAIL_S0_BROWSER_PHASES;
  const shared = JSON.parse(process.env.FORGE_COREMAIL_S0_SHARED ?? 'null');
  const ownerSessionId = randomUUID();
  const owner = await ctx.agents.create({ sessionId: ownerSessionId, meta: { cwd: process.cwd() } });
  const otherSessionId = randomUUID();
  const other = await ctx.agents.create({ sessionId: otherSessionId, meta: { cwd: process.cwd() } });
  const released = [];
  const phases = [];
  const graphHasComponent = () => ctx.clientModules.graph().entries.some(({ id }) => id === componentId);
  const requestFor = (grant) => new Request(`http://127.0.0.1${ROUTE}`, {
    headers: grant ? { [GRANT_HEADER]: grant.ticket } : undefined,
  });
  const readResource = (request) => ctx.webServer.readResource(request, { id: 's0-peer' });
  const executionFor = (agent) => ({ agent, signal: new AbortController().signal });
  const executeCaptured = (tool) => tool.execute({}, executionFor(owner.agent));
  const sessionMarker = (agent) => ctx.shellEnv.collect(executionFor(agent))[SHELL_MARKER];

  async function dispatch(agent) {
    const result = await ctx.tools.execute({
      ...executionFor(agent),
      calls: [{ type: 'tool-call', id: randomUUID(), name: TOOL, arguments: '{}' }],
    });
    return result.results[0].result;
  }

  async function observe(phase, request) {
    const active = request !== undefined;
    const response = await readResource(request ?? requestFor());
    const ownerResult = await dispatch(owner.agent);
    const otherResult = await dispatch(other.agent);
    const anonymousResult = await dispatch();
    const ownerMarker = sessionMarker(owner.agent);
    const facts = {
      phase,
      resourceStatus: response.status,
      toolVisible: ctx.tools.get(TOOL, owner.agent) !== undefined,
      ownerDispatch: ownerResult.isError !== true && ownerResult.content[0]?.text === VALUE,
      otherAgentDispatchRejected: otherResult.isError === true,
      anonymousDispatchRejected: anonymousResult.isError === true,
      ownerShellEnv: ownerMarker === VALUE,
      otherAgentShellEnv: sessionMarker(other.agent) !== undefined,
      anonymousShellEnv: sessionMarker() !== undefined,
      clientGraph: graphHasComponent(),
    };
    assert.deepEqual([facts.resourceStatus, facts.toolVisible, facts.ownerDispatch, facts.clientGraph],
      [active ? 200 : 404, active, active, active]);
    assert.equal(ownerResult.isError === true, !active, `${phase} returned an unexpected owner tool result`);
    assert.equal(facts.otherAgentDispatchRejected, true, `${phase} exposed the tool to another session`);
    assert.equal(facts.anonymousDispatchRejected, true, `${phase} exposed the tool without an agent`);
    assert.equal(ownerMarker, active ? VALUE : undefined, `${phase} has an unexpected owner ShellEnv`);
    assert.equal(facts.otherAgentShellEnv, false, `${phase} exposed ShellEnv to another session`);
    assert.equal(facts.anonymousShellEnv, false, `${phase} exposed ShellEnv without an agent`);
    if (active) assert.equal(await response.text(), VALUE);
    phases.push(facts);
    await checkpoint(browserPhases, phase, 12_000, 'Chromium');
  }

  async function changeLease(method, holder = shared, sessionId) {
    const options = holder?.managed === true ? { timeoutMs: 18_000, sessionId } : undefined;
    const response = await requestService(holder, method, options);
    assert.equal(response.status, 204, 'synthetic lease update failed');
  }

  async function readSharedValue(holder = shared) {
    const response = await requestService(holder);
    assert.equal(response.status, 200, 'synthetic service rejected its current holder');
    return response.text();
  }

  async function settle(fiber, expected) {
    await fiber.await();
    await ctx.loader.await();
    const deadline = Date.now() + 2_000;
    while (graphHasComponent() !== expected && Date.now() < deadline) await sleep(20);
  }

  async function cycle(label, grant, verify, revoke) {
    let id;
    let fiber;
    try {
      id = await ctx.loader.create({ name: new URL('component/host.mjs', import.meta.url).href });
      fiber = ctx.loader.resolve(id).fiber;
      await fiber.await();
      if (fiber.error) throw fiber.error;
      await verify(fiber);
    } finally {
      revoke?.();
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

  async function exerciseActivationGuards(role) {
    const commands = [];
    // Expected counts are probe, acquire, mount, and release in that order.
    for (const [scenario, initial, advance, expected] of [
      ['without-receipt', { staged: false }, {}, [0, 0, 0, 0]],
      ['user-disabled', { disabled: true }, {}, [0, 0, 0, 0]],
      ['probe-unreachable', { reachable: false }, {}, [1, 0, 0, 0]],
      ['expired-proof', {}, { now: 110 }, [1, 0, 0, 0]],
      ['superseded-proof', {}, { generation: 2 }, [1, 0, 0, 0]],
      ['replaced-installation', {}, { installId: 'replacement' }, [1, 0, 0, 0]],
      ['another-session-proof', { foreignProof: true }, {}, [1, 0, 0, 0]],
      ['disabled-while-checking', {}, { disabled: true }, [1, 0, 0, 0]],
      ['disabled-while-starting', { disableInAcquire: true }, {}, [1, 1, 0, 1]],
      ['canceled-while-starting', { cancelInAcquire: true }, {}, [1, 1, 0, 1]],
      ['ownership-conflict', { owned: false }, {}, [1, 1, 0, 0]],
      ['another-request-receipt', { foreignRequest: true }, {}, [1, 1, 0, 0]],
      ['unhealthy-service', { healthy: false }, {}, [1, 1, 0, 1]],
      ['expired-while-mounting', { expireInMount: true }, {}, [1, 1, 1, 1]],
      ['clock-rollback-while-mounting', { clockRollbackInMount: true }, {}, [1, 1, 1, 1]],
      ['valid-proof', {}, {}, [1, 1, 1, 1]],
    ]) {
      const state = { staged: true, disabled: false, now: 100, generation: 1, installId: 'fixture-installation', ...initial };
      const calls = { probe: 0, acquire: 0, mount: 0, release: 0 };
      const controller = new AbortController();
      const requestId = randomUUID();
      let lease;
      const pending = runManagedActivation({
        signal: controller.signal,
        now: () => state.now,
        requestId,
        readScope: () => state.staged && !state.disabled ? {
          profile: ctx.profileContext.name, sessionId: ownerSessionId,
          generation: state.generation, installId: state.installId,
        } : null,
        async probe(scope) {
          calls.probe++;
          if (initial.reachable === false) return null;
          return { scope: initial.foreignProof ? { ...scope, sessionId: otherSessionId } : scope, expiresAt: state.now + 10 };
        },
        async acquire(scope) {
          calls.acquire++;
          if (initial.disableInAcquire) state.disabled = true;
          if (initial.cancelInAcquire) controller.abort();
          lease = {
            scope, requestId: initial.foreignRequest ? randomUUID() : requestId,
            owned: initial.owned !== false, healthy: initial.healthy !== false,
          };
          return lease;
        },
        async withMount(_lease, { commit, revoke, isActive }) {
          calls.mount++;
          let delayResponse = false;
          let pendingReads = 0;
          const reading = Promise.withResolvers();
          const finishRead = Promise.withResolvers();
          const grant = prepare(owner.agent, {
            isActive,
            async readValue() {
              if (delayResponse) {
                pendingReads++;
                if (pendingReads === 2) reading.resolve();
                await finishRead.promise;
              }
              return VALUE;
            },
          });
          const request = requestFor(grant);
          await cycle('guard-withdrawn', grant, async (fiber) => {
            await settle(fiber, true);
            assert.equal((await readResource(request)).status, 403, 'prepared route must stay closed before commit');
            assert.equal((await dispatch(owner.agent)).isError, true, 'prepared tool must stay closed before commit');
            assert.equal(sessionMarker(owner.agent), undefined, 'prepared ShellEnv must stay closed before commit');
            if (initial.expireInMount) state.now = 110;
            if (initial.clockRollbackInMount) state.now -= 1;
            const committed = commit();
            assert.equal(committed, !initial.expireInMount && !initial.clockRollbackInMount, 'commit must use current proof');
            if (!committed) return;
            await observe('guard-enabled', request);
            const tool = ctx.tools.get(TOOL, owner.agent);
            delayResponse = true;
            const pendingRead = readResource(request);
            const pendingTool = assert.rejects(async () => executeCaptured(tool), /synthetic grant unavailable/u);
            try {
              await reading.promise;
              state.disabled = true;
              await assert.rejects(async () => executeCaptured(tool), /synthetic grant unavailable/u);
              assert.equal(sessionMarker(owner.agent), undefined);
              state.disabled = false;
              assert.equal(isActive(), false, 'a withdrawn grant must stay withdrawn');
            } finally {
              finishRead.resolve();
            }
            assert.equal((await pendingRead).status, 403, 'withdrawn request must not deliver an in-flight reply');
            await pendingTool;
          }, revoke);
          assert.equal(grant.granted(), false);
          assert.equal((await readResource(request)).status, 404);
        },
        async release(releasedLease) {
          assert.equal(releasedLease, lease, scenario + ' released the wrong lease');
          assert.equal(lease.owned, true, scenario + ' released a foreign lease');
          assert.equal(lease.requestId, requestId, scenario + ' released a foreign request');
          calls.release++;
        },
      });
      // Advance while the caller is waiting for the anonymous probe result.
      Object.assign(state, advance);
      await pending;
      assert.deepEqual(Object.values(calls), expected, `${scenario} crossed the wrong activation boundary`);
      await observe(scenario);
      commands.push({ scenario, ...calls });
    }
    assert.equal(await disabled(), true);
    return {
      ok: true, node: process.version, pid: process.pid, role, phases,
      nativeDisabledReadback: true, activationGuards: { syntheticPorts: true, precommitClosed: true, lateReplyRejected: true, commands },
    };
  }

  async function exerciseLateActivation(role) {
    const replacementHolder = { address: shared.address, ticket: shared.replacementTicket };
    assert.ok(replacementHolder.ticket && replacementHolder.ticket !== shared.ticket, 'the replacement must have a separate lease');
    const oldGrant = prepare(owner.agent, { readValue: readSharedValue });
    const oldRequest = requestFor(oldGrant);
    const held = new Set();
    let oldFinished = false;
    const oldAcquire = requestService(shared, 'PUT', { timeoutMs: 25_000 }).catch(() => null).then((response) => {
      oldFinished = true;
      return response;
    });
    const release = async (holder) => {
      if (held.delete(holder)) await changeLease('DELETE', holder);
    };
    try {
      await checkpoint(shared.checkpoints, 'late-pending', 30_000, 'shared service driver');
      held.add(shared);
      assert.equal(oldFinished, false, 'the old acquisition settled before its grant was revoked');
      oldGrant.withdraw();
      await observe('old-revoked');

      await changeLease('PUT', replacementHolder);
      held.add(replacementHolder);
      const replacement = prepare(owner.agent, { readValue: () => readSharedValue(replacementHolder) });
      const request = requestFor(replacement);
      await cycle('replacement-withdrawn', replacement, async (fiber) => {
        await settle(fiber, true);
        await observe('replacement-mounted', request);
        assert.equal(oldFinished, false, 'the old acquisition settled before the replacement mounted');
        await checkpoint(shared.checkpoints, 'replacement-mounted', 30_000, 'shared service driver');
        const result = await oldAcquire;
        assert.equal(result?.status, 204, 'the old acquisition did not succeed late');
        await release(shared);

        const retired = await requestService(shared);
        await retired.body?.cancel();
        assert.equal(retired.status, 403, 'the old acquisition retained shared service access');
        assert.equal((await readResource(oldRequest)).status, 403, 'the old grant reached the replacement route');
        assert.equal(oldGrant.granted(), false);
        await observe('replacement-after-late', request);
        await checkpoint(shared.checkpoints, 'late-compensated', 30_000, 'shared service driver');
      });
    } finally {
      oldGrant.withdraw();
      try {
        await release(shared);
      } finally {
        await release(replacementHolder);
      }
    }
    await observe('withdrawn');
    await checkpoint(shared.checkpoints, 'withdrawn', 30_000, 'shared service driver');
    assert.equal(await disabled(), true);
    return { ok: true, node: process.version, pid: process.pid, role, phases, lateActivationCompensated: true };
  }

  try {
    const role = ctx.sandboxPolicy.resolve({ session: owner.agent.session }).mode;
    assert.equal(role, 'workspace-write');
    assert.equal(ctx.sandboxPolicy.resolve({ session: other.agent.session }).mode, role);
    assert.equal(owner.agent.session.header.id, ownerSessionId);
    assert.equal(other.agent.session.header.id, otherSessionId);
    assert.equal(await disabled(), true);
    await observe('inert');
    if (process.env.FORGE_COREMAIL_S0_ACTIVATION_GUARDS === '1') return await exerciseActivationGuards(role);
    if (shared?.lateActivation === true) return await exerciseLateActivation(role);
    const grant = prepare(owner.agent, {
      failAfterResource: shared?.failAttachment === true,
      readValue: shared ? readSharedValue : undefined,
      release: shared?.hostExit ? async () => {
        await checkpoint(shared.checkpoints, 'disposing', 4_000, 'shared service driver');
        await changeLease('DELETE');
      } : undefined,
    });
    const oldRequest = requestFor(grant);
    let oldTool;
    if (shared) await changeLease('PUT', shared, ownerSessionId);
    if (shared?.failAttachment) {
      try {
        await checkpoint(shared.checkpoints, 'lease-ready', 30_000, 'shared service driver');
        assert.equal(await readSharedValue(), VALUE, 'the service was not healthy before attachment');
        await assert.rejects(cycle('compensated', grant, () => assert.fail('the synthetic attachment should fail')),
          { message: EXPECTED_FAILURE });
        const oldResource = await readResource(oldRequest);
        assert.equal(oldResource.status, 404, 'the failed attachment left its resource registered');
        assert.equal(grant.granted(), false);
        await observe('compensated');
        assert.equal(await disabled(), true);
      } finally {
        await changeLease('DELETE');
      }
      const retired = await requestService(shared);
      await retired.body?.cancel();
      assert.equal(retired.status, 403, 'the failed attachment retained shared service access');
      await checkpoint(shared.checkpoints, 'withdrawn', 30_000, 'shared service driver');
      return { ok: true, node: process.version, pid: process.pid, role, phases, attachmentFailureCompensated: true };
    }
    if (shared?.hostExit) {
      const id = await ctx.loader.create({ name: new URL('component/host.mjs', import.meta.url).href });
      const fiber = ctx.loader.resolve(id).fiber;
      await settle(fiber, true);
      if (fiber.error) throw fiber.error;
      await observe('enabled', oldRequest);
      await checkpoint(shared.checkpoints, 'mounted', 30_000, 'shared service driver');
      if (shared.verifySurvivor) await observe('peer-exited', oldRequest);
      return { ok: true, node: process.version, pid: process.pid, role, phases, otherAgentDispatchRejected: true };
    }
    try {
      if (shared?.attachmentFailure) await checkpoint(shared.checkpoints, 'lease-ready', 30_000, 'shared service driver');
      await cycle('withdrawn', grant, async (fiber) => {
        await settle(fiber, true);
        oldTool = ctx.tools.get(TOOL, owner.agent);
        assert.ok(oldTool, 'the original tool was not registered');
        assert.equal(await executeCaptured(oldTool), VALUE);
        await observe('enabled', oldRequest);
        await assert.rejects(async () => oldTool.execute({}, executionFor(other.agent)), /synthetic grant unavailable/u);
        await assert.rejects(async () => oldTool.execute({}), /synthetic grant unavailable/u);
        if (shared) {
          await checkpoint(shared.checkpoints, 'mounted', 30_000, 'shared service driver');
          if (shared.verifySurvivor) await observe('peer-withdrawn', oldRequest);
        }
      });
    } finally {
      if (shared) await changeLease('DELETE');
    }
    const assertOldToolRejected = () => assert.rejects(async () => executeCaptured(oldTool), /synthetic grant unavailable/u);
    await assertOldToolRejected();
    assert.equal((await readResource(oldRequest)).status, 404, 'withdrawn request route was still registered');
    await observe('withdrawn');
    await checkpoint(shared?.checkpoints, 'withdrawn', 30_000, 'shared service driver');

    const replacement = prepare(owner.agent);
    let supersededResourceStatus;
    await cycle('withdrawn-again', replacement, async (fiber) => {
      await settle(fiber, true);
      await assertOldToolRejected();
      supersededResourceStatus = (await readResource(oldRequest)).status;
      assert.equal(supersededResourceStatus, 403, 'superseded request reached the replacement grant');
      await observe('reenabled', requestFor(replacement));
    });
    assert.equal(grant.calls, shared?.verifySurvivor ? 3 : 2);
    assert.equal(replacement.calls, 1);
    await observe('withdrawn-again');

    const partial = prepare(owner.agent, { failAfterResource: true });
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
    if (!shared?.hostExit) {
      try {
        await other.dispose();
      } finally {
        await owner.dispose();
      }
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
