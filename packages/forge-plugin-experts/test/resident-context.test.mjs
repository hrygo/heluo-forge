import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeResidentContext } from '../src/resident-context.mjs';
import { createExpertToolBridge } from '../src/tool.mjs';
import { createNativeHostAdapter } from '../src/native-host.mjs';
import { computeToolMetrics } from '../../../scripts/lib/resident-context-meter.mjs';

describe('forge-plugin-experts resident-context', () => {
  it('matches runtime native-host registered tools schemaHash and whitelist', () => {
    const manifest = describeResidentContext();
    const manifestByName = new Map(manifest.tools.map((t) => [t.name, computeToolMetrics(t).schemaHash]));
    const registered = [];
    const ctx = {
      get(key) {
        if (key === 'agents') return { get: () => undefined, list: () => [] };
        if (key === 'tools') {
          return {
            register(def) {
              registered.push(def);
              return () => {};
            },
          };
        }
        return undefined;
      },
      on: () => () => {},
    };
    const nativeHost = createNativeHostAdapter({
      ctx,
      getHost: () => ({
        scope: { resolveForRequest: async () => ({}) },
        prestep: { beforeToolCall: () => {} },
      }),
    });
    const noop = async () => ({});
    const expertTools = createExpertToolBridge(new Proxy({}, { get: (_t, k) => (k === 'isDispatchEnabled' ? () => true : noop) }));
    for (const def of expertTools.getToolDefinitions()) {
      nativeHost.registerTool(def);
    }

    assert.equal(registered.length, manifest.tools.length);
    for (const def of registered) {
      assert.ok(manifestByName.has(def.name), `undeclared runtime tool: ${def.name}`);
      const runtimeHash = computeToolMetrics({
        name: def.name,
        description: def.description,
        parameters: def.parameters,
        loadingTier: 'conditional',
        registrationMode: 'conditional',
      }).schemaHash;
      assert.equal(runtimeHash, manifestByName.get(def.name), `schemaHash drift on ${def.name}`);
    }
  });
});
