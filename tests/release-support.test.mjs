import assert from 'node:assert/strict';
import test from 'node:test';

import { RELEASE_TAG, versionFromTag } from '../scripts/lib/release-support.mjs';

test('only a publishable SemVer tag names a release version', () => {
  // `01fix` is alphanumeric, so the no-leading-zero rule does not apply to it.
  for (const tag of ['v0.1.0', 'v1.2.3', 'v1.2.3-rc.1', 'v1.2.3-0', 'v1.2.3-rc.0.1', 'v10.20.30-alpha.beta-1', 'v1.2.3-rc.01fix', 'v1.2.3-0fix']) {
    assert.equal(versionFromTag(tag), tag.slice(1), `${tag} must be accepted`);
  }
  // Not SemVer 2.0.0: leading zeros, empty identifiers, a trailing separator.
  for (const tag of ['v01.2.3', 'v1.02.3', 'v1.2.03', 'v1.2.3-rc..1', 'v1.2.3-01', 'v1.2.3-', 'v1.2.3-rc.01']) {
    assert.equal(versionFromTag(tag), null, `${tag} must be refused`);
  }
  // Not a release tag at all.
  for (const tag of ['1.2.3', 'v1.2', 'v1', 'v1.2.3+build', 'main', '', undefined]) {
    assert.equal(versionFromTag(tag), null, `${String(tag)} must be refused`);
  }
  // The private build suffix belongs to the private artifact, never to a tag.
  for (const tag of ['v1.2.3-corp.1', 'v1.2.3-rc.1-corp.2']) {
    assert.equal(versionFromTag(tag), null, `${tag} must be refused`);
  }
  assert.match('v1.2.3', RELEASE_TAG);
});
