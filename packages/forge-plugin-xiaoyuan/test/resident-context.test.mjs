import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeResidentContext } from '../src/resident-context.mjs';
import { createFileDelivery } from '../src/file-delivery.mjs';
import { computeToolMetrics } from '../../../scripts/lib/resident-context-meter.mjs';

describe('forge-plugin-xiaoyuan resident-context', () => {
  it('matches runtime registered tool schema hashes and whitelist', () => {
    const manifest = describeResidentContext();
    const manifestByName = new Map(manifest.tools.map((t) => [t.name, computeToolMetrics(t).schemaHash]));
    const registered = [];
    const delivery = createFileDelivery({ deliver: async () => ({}) });
    const agent = {
      ctx: {
        tools: {
          register(def) {
            registered.push(def);
            return () => {};
          },
        },
        systemPrompt: { section: () => () => {} },
      },
    };
    const scope = delivery.begin(agent, {
      root: '/tmp',
      authorize: async () => true,
      mark: () => {},
      signal: new AbortController().signal,
    });
    scope?.dispose?.();

    assert.equal(registered.length, manifest.tools.length);
    for (const def of registered) {
      assert.ok(manifestByName.has(def.name), `undeclared runtime tool: ${def.name}`);
      const runtimeHash = computeToolMetrics({
        name: def.name,
        description: def.description,
        parameters: def.parameters,
        loadingTier: 'resident',
        registrationMode: 'static',
      }).schemaHash;
      assert.equal(runtimeHash, manifestByName.get(def.name), `schemaHash drift on ${def.name}`);
    }
  });
});
