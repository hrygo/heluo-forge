import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeResidentContext } from '../lib/resident-context.js';
import { buildQueryTools } from '../lib/query-tools.js';
import { buildActionTools } from '../lib/action-tools.js';
import { computeToolMetrics } from '../../../scripts/lib/resident-context-meter.mjs';

describe('forge-plugin-skills-manager resident-context', () => {
  it('matches runtime query and action tool schemaHash and whitelist', () => {
    const manifest = describeResidentContext();
    const manifestByName = new Map(manifest.tools.map((t) => [t.name, computeToolMetrics(t).schemaHash]));
    const noop = () => {};
    const proxy = new Proxy({}, { get: () => noop });
    const queryDefs = buildQueryTools(proxy);
    const builtActions = buildActionTools(
      { get: () => undefined, on: () => noop },
      { confirmTimeoutMs: 1000, operations: { signal: new AbortController().signal }, local: proxy, remote: proxy, audit: proxy },
      { projectCwds: () => [], registeredWorkspaces: () => [] },
    );
    try {
      const runtimeDefs = [...queryDefs, ...builtActions.definitions];
      assert.equal(runtimeDefs.length, manifest.tools.length);
      for (const def of runtimeDefs) {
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
    } finally {
      builtActions.dispose();
    }
  });
});
