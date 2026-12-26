import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeResidentContext } from '../src/resident-context.mjs';
import { buildMarketTools } from '../src/market-tools.mjs';
import { computeToolMetrics } from '../../../scripts/lib/resident-context-meter.mjs';

describe('forge-plugin-market resident-context', () => {
  it('matches runtime tool definitions schemaHash and whitelist', () => {
    const manifest = describeResidentContext();
    const manifestByName = new Map(manifest.tools.map((t) => [t.name, computeToolMetrics(t).schemaHash]));
    const runtimeDefs = buildMarketTools(null, {});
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
  });
});
