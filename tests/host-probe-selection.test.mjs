import test from 'node:test';
import assert from 'node:assert/strict';

import { selectProbeChecks } from '../scripts/lib/host-probe-selection.mjs';

const checks = [{ id: 'a' }, { id: 'b' }];

test('no filter selects every reported check', () => {
  const selection = selectProbeChecks(checks, '');
  assert.deepEqual(selection.ids, []);
  assert.deepEqual(selection.missing, []);
  assert.deepEqual(selection.selected, checks);
  assert.equal(selection.empty, false);
});

test('a filter selects exactly its known ids', () => {
  const selection = selectProbeChecks(checks, ' b, ,a ');
  assert.deepEqual(selection.ids, ['b', 'a']);
  assert.deepEqual(selection.missing, []);
  assert.deepEqual(selection.selected, checks);
  assert.equal(selection.empty, false);
});

test('an unknown id is reported and an empty selection is never green', () => {
  const missing = selectProbeChecks(checks, 'a,missing');
  assert.deepEqual(missing.missing, ['missing']);
  assert.deepEqual(missing.selected, [{ id: 'a' }]);
  assert.equal(missing.empty, false);
  const none = selectProbeChecks([], 'missing');
  assert.deepEqual(none.missing, ['missing']);
  assert.deepEqual(none.selected, []);
  assert.equal(none.empty, true);
  assert.equal(selectProbeChecks(undefined, 'a').empty, true);
});
