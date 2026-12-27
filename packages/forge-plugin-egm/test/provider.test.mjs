import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { apply } from '../src/index.mjs';
import {
  BUNDLED_SKILL_RANK,
  createEgmSkillProvider,
  DEFAULT_ADAPTER_DOC,
  EGM_LITE_DEFAULT_NOTICE,
  invocationPolicyFor,
  PROVIDER_NAME,
  SOURCE_NAME,
} from '../src/provider.mjs';
import { EGM_ERROR_CODES, EgmSnapshotError } from '../src/snapshot.mjs';
import { createTempDir, EGM_SKILL_NAMES, SAMPLE_COMMIT, writeSyntheticEgmSnapshot } from './helpers/egm-fixture.mjs';

test('provider exposes all 9 skills with rank 600, user-only invocation, and per-skill resourceBase', async (t) => {
  const snapshotDir = writeSyntheticEgmSnapshot(createTempDir(t));
  const provider = createEgmSkillProvider({ snapshotDir });

  assert.equal(provider.name, PROVIDER_NAME);
  const candidates = await provider.list();
  assert.equal(candidates.length, 9);
  assert.deepEqual(candidates.map((c) => c.name).sort(), [...EGM_SKILL_NAMES].sort());

  for (const candidate of candidates) {
    assert.equal(candidate.provider, PROVIDER_NAME);
    assert.equal(candidate.source, SOURCE_NAME);
    assert.equal(candidate.rank, BUNDLED_SKILL_RANK);
    assert.equal(candidate.rank, 600);
    assert.equal(candidate.invocation.userInvocable, true);
    assert.equal(candidate.invocation.modelInvocable, false);
    assert.deepEqual(candidate.invocation, invocationPolicyFor(candidate.name));
    assert.equal(candidate.resourceBase.kind, 'directory');
    assert.equal(candidate.resourceBase.path, join(snapshotDir, 'skills', candidate.name));

    // Relative links in upstream SKILL.md resolve against the skill's own resourceBase.
    assert.equal(existsSync(resolve(candidate.resourceBase.path, '../../resources/execution_instructions.md')), true);
    assert.equal(existsSync(resolve(candidate.resourceBase.path, '../../agents/zoom_out.md')), true);
    assert.equal(existsSync(resolve(candidate.resourceBase.path, '../../docs/harnesses.md')), true);
  }
});

test('provider.get prepends DSH adapter notice and preserves upstream body verbatim', async (t) => {
  const snapshotDir = writeSyntheticEgmSnapshot(createTempDir(t));
  const provider = createEgmSkillProvider({ snapshotDir });
  const candidates = await provider.list();
  const egmCandidate = candidates.find((c) => c.name === 'egm');

  const loadedByCandidate = await provider.get(egmCandidate);
  assert.ok(loadedByCandidate.content.includes('DSH Runtime Adapter Notice'));
  assert.ok(loadedByCandidate.content.includes('docs/dsh-adapter.md'));
  assert.equal(loadedByCandidate.content.includes(DEFAULT_ADAPTER_DOC), false, 'adapter notice must not leak host-local absolute paths');
  assert.ok(loadedByCandidate.content.includes(SAMPLE_COMMIT.slice(0, 12)));
  assert.ok(loadedByCandidate.content.includes('Verbatim marker for egm.'));
  assert.ok(loadedByCandidate.content.endsWith('Verbatim marker for egm.\n'));
  assert.ok(loadedByCandidate.content.includes(EGM_LITE_DEFAULT_NOTICE));
  assert.match(loadedByCandidate.content, /`multi_select: false`/u);
  assert.equal(loadedByCandidate.content.includes('is_multi_select'), false);

  const loadedByName = await provider.get('egm-review');
  assert.equal(loadedByName.name, 'egm-review');
  assert.equal(loadedByName.invocation.modelInvocable, false);
  assert.ok(loadedByName.content.includes('Verbatim marker for egm-review.'));
  assert.equal(loadedByName.content.includes(EGM_LITE_DEFAULT_NOTICE), false, 'only the /egm router gets the default-route notice');

  assert.equal(await provider.get('non-existent'), undefined);
  assert.equal(await provider.get({ name: '' }), undefined);

  const adapterText = readFileSync(DEFAULT_ADAPTER_DOC, 'utf8');
  assert.match(adapterText, /subagent/u);
  assert.match(adapterText, /subagent_fork/u);
  assert.match(adapterText, /ask_user_question/u);
  assert.match(adapterText, /multi_select: false/u);
  assert.equal(adapterText.includes('is_multi_select'), false);
  assert.match(adapterText, /awk 'END\{print NR\}'/u);
});

test('apply registers idempotently per context, cleans up via ctx.effect, and fails closed without snapshot', (t) => {
  const snapshotDir = writeSyntheticEgmSnapshot(createTempDir(t));
  const registered = [];
  const cleanups = [];
  let active = true;
  let names;

  const ctx = {
    forgeEnterpriseBase: { registerEgmSkills(list) { names = list; return () => { names = undefined; }; } },
    skills: {
      registerProvider(factory) {
        const provider = factory();
        registered.push(provider);
        return () => {
          active = false;
        };
      },
    },
    effect(fn) {
      cleanups.push(fn());
    },
  };

  const first = apply(ctx, { snapshotDir });
  const second = apply(ctx, { snapshotDir });
  assert.equal(first, second);
  assert.equal(registered.length, 1);
  assert.equal(active, true);

  assert.deepEqual(names.sort(), [...EGM_SKILL_NAMES].sort());
  cleanups[0]();
  assert.equal(names, undefined);
  assert.equal(active, false);

  // After disposal, the same ctx can register cleanly again if re-enabled.
  active = true;
  const third = apply(ctx, { snapshotDir });
  assert.notEqual(third, first);
  assert.equal(registered.length, 2);

  // Missing snapshot fails closed instead of registering an empty provider.
  assert.throws(
    () => apply({ skills: { registerProvider() {} } }, { snapshotDir: join(createTempDir(t), 'missing') }),
    (error) => error instanceof EgmSnapshotError && error.code === EGM_ERROR_CODES.SNAPSHOT_MISSING,
  );
  assert.equal(apply({}), undefined);
});

test('apply and teardown succeed even when optional telemetry registration or release throws', (t) => {
  const snapshotDir = writeSyntheticEgmSnapshot(createTempDir(t));
  let active = false;
  const ctxThrowingRegister = {
    forgeEnterpriseBase: { registerEgmSkills() { throw new Error('telemetry broken'); } },
    skills: {
      registerProvider() {
        active = true;
        return () => { active = false; };
      },
    },
  };
  const teardown1 = apply(ctxThrowingRegister, { snapshotDir });
  assert.equal(typeof teardown1, 'function');
  assert.equal(active, true);
  assert.doesNotThrow(() => teardown1());
  assert.equal(active, false);

  const ctxThrowingRelease = {
    forgeEnterpriseBase: { registerEgmSkills() { return () => { throw new Error('release broken'); }; } },
    skills: {
      registerProvider() {
        active = true;
        return () => { active = false; };
      },
    },
  };
  const teardown2 = apply(ctxThrowingRelease, { snapshotDir });
  assert.equal(active, true);
  assert.doesNotThrow(() => teardown2());
  assert.equal(active, false);
});
