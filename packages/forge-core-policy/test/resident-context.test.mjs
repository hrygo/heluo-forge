import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeResidentContext } from '../src/resident-context.mjs';
import { computePackageManifestHash } from '../../../scripts/lib/resident-context-meter.mjs';

describe('forge-core-policy resident-context', () => {
  it('exports deterministic empty production tool manifest', () => {
    const first = describeResidentContext();
    const second = describeResidentContext();
    assert.equal(first.schemaVersion, 1);
    assert.equal(first.package, '@heluo/forge-core-policy');
    assert.deepEqual(first.tools, []);
    assert.equal(
      computePackageManifestHash(first.tools, 'tools'),
      computePackageManifestHash(second.tools, 'tools'),
    );
  });
});
