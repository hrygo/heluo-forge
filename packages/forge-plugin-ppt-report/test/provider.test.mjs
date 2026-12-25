import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { apply } from '../src/index.mjs';
import {
  ADAPTER_DOC_RELATIVE_PATH,
  BUNDLED_SKILL_RANK,
  buildAdapterNotice,
  createPptReportSkillProvider,
  DEFAULT_ADAPTER_DOC,
  invocationPolicyFor,
  PROVIDER_NAME,
  SOURCE_NAME,
} from '../src/provider.mjs';
import {
  PPT_REPORT_ERROR_CODES,
  PptReportSnapshotError,
} from '../src/snapshot.mjs';
import {
  createSyntheticInstalledSnapshot,
  createTempDir,
} from './helpers/snapshot-fixture.mjs';

test('provider exposes the injected upstream skill under a stable provider id, rank and resourceBase', async (t) => {
  const fixture = createSyntheticInstalledSnapshot(t);
  const provider = createPptReportSkillProvider({ snapshotDir: fixture.snapshotDir });
  assert.equal(provider.name, PROVIDER_NAME);
  assert.equal(PROVIDER_NAME, 'ppt-report');
  assert.equal(SOURCE_NAME, 'bundled');
  assert.equal(BUNDLED_SKILL_RANK, 600);

  const candidates = await provider.list();
  assert.equal(candidates.length, 1);
  const candidate = candidates[0];
  // The skill name comes from the injected upstream SKILL.md, not from this package.
  assert.equal(candidate.name, 'sample-report');
  assert.equal(candidate.description, 'Synthetic PPT report fixture used by tests.');
  assert.equal(candidate.provider, PROVIDER_NAME);
  assert.equal(candidate.source, SOURCE_NAME);
  assert.equal(candidate.rank, 600);
  assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true });
  assert.deepEqual(candidate.invocation, invocationPolicyFor(provider.snapshot.skill));
  assert.equal(candidate.resourceBase.kind, 'directory');
  assert.equal(candidate.resourceBase.path, fixture.snapshotDir);
  assert.equal(candidate.path, join(fixture.snapshotDir, 'SKILL.md'));
  assert.equal(existsSync(join(candidate.resourceBase.path, 'references', 'runtime.md')), true);
  assert.equal(existsSync(join(candidate.resourceBase.path, 'scripts', 'render_deck.py')), true);
  assert.equal(existsSync(join(candidate.resourceBase.path, 'assets', 'brand', 'brand-profile.json')), true);
  assert.equal(existsSync(join(candidate.resourceBase.path, 'tests', 'fixtures', 'components.json')), true);
  assert.deepEqual(candidate.locator, { skill: 'sample-report' });
  assert.deepEqual(candidate.metadata, { version: '24.1.1' });
});

test('provider.get accepts candidate, name and locator forms, prepends the notice and keeps the body verbatim', async (t) => {
  const fixture = createSyntheticInstalledSnapshot(t);
  const provider = createPptReportSkillProvider({ snapshotDir: fixture.snapshotDir });
  const [candidate] = await provider.list();
  const notice = buildAdapterNotice({ source: provider.snapshot.source });
  const loaded = await provider.get(candidate);

  assert.equal(loaded.name, candidate.name);
  assert.equal(loaded.content, `${notice}\n\n${provider.snapshot.skill.body}`);
  assert.ok(loaded.content.startsWith('> **DSH Runtime Adapter Notice**\n'));
  assert.ok(loaded.content.includes('24.1.1'));
  assert.ok(loaded.content.includes(ADAPTER_DOC_RELATIVE_PATH));
  assert.ok(loaded.content.includes('load_workspace_dependencies'));
  assert.ok(loaded.content.includes('python3'));
  assert.ok(loaded.content.includes('scripts/fontTools'));
  assert.ok(loaded.content.includes('tests/fixtures/'));
  assert.ok(loaded.content.includes('ask_user_question'));
  assert.ok(loaded.content.includes('multi_select: false'));
  assert.equal(loaded.content.includes(DEFAULT_ADAPTER_DOC), false, 'notice must not leak a host-local absolute path');
  assert.equal(loaded.content.includes(['', 'Users', ''].join('/')), false);

  assert.equal((await provider.get('sample-report')).content, loaded.content);
  assert.equal((await provider.get({ name: 'sample-report' })).content, loaded.content);
  assert.equal((await provider.get({ locator: { skill: 'sample-report' } })).content, loaded.content);
  // The provider id is not the skill name: get() resolves the injected upstream name only.
  assert.equal(await provider.get('ppt-report'), undefined);
  assert.equal(await provider.get('not-a-skill'), undefined);
  assert.equal(await provider.get({ name: '' }), undefined);
  assert.equal(await provider.get(null), undefined);
});

test('provider fails closed when its snapshot or DSH adapter guide is missing', (t) => {
  assert.throws(
    () => createPptReportSkillProvider({ snapshotDir: join(createTempDir(t), 'missing') }),
    (error) => error instanceof PptReportSnapshotError
      && error.code === PPT_REPORT_ERROR_CODES.SNAPSHOT_MISSING,
  );
  const fixture = createSyntheticInstalledSnapshot(t);
  assert.throws(
    () => createPptReportSkillProvider({
      snapshotDir: fixture.snapshotDir,
      adapterDocPath: join(createTempDir(t), 'missing.md'),
    }),
    (error) => error instanceof PptReportSnapshotError
      && error.code === PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID,
  );
});

test('invocationPolicyFor stays user-invocable and honors an explicit model-disable flag', () => {
  assert.deepEqual(invocationPolicyFor({ disableModelInvocation: false }), {
    modelInvocable: true,
    userInvocable: true,
  });
  assert.deepEqual(invocationPolicyFor({ disableModelInvocation: true }), {
    modelInvocable: false,
    userInvocable: true,
  });
});

test('apply registers once per context, tears down via ctx.effect, and fails closed without a snapshot', (t) => {
  const fixture = createSyntheticInstalledSnapshot(t);
  const registered = [];
  const cleanups = [];
  let active = true;

  const ctx = {
    skills: {
      registerProvider(factory) {
        registered.push(factory());
        return () => {
          active = false;
        };
      },
    },
    effect(fn) {
      cleanups.push(fn());
    },
  };

  const first = apply(ctx, { snapshotDir: fixture.snapshotDir });
  const second = apply(ctx, { snapshotDir: fixture.snapshotDir });
  assert.equal(first, second);
  assert.equal(registered.length, 1);
  assert.equal(registered[0].name, PROVIDER_NAME);
  assert.equal(active, true);
  assert.equal(cleanups.length, 1);

  cleanups[0]();
  assert.equal(active, false);
  const third = apply(ctx, { snapshotDir: fixture.snapshotDir });
  assert.notEqual(third, first);
  assert.equal(registered.length, 2);

  assert.equal(apply({}), undefined);
  assert.equal(apply(null), undefined);
  assert.throws(
    () => apply({ skills: { registerProvider() {} } }, { snapshotDir: join(createTempDir(t), 'missing') }),
    (error) => error instanceof PptReportSnapshotError
      && error.code === PPT_REPORT_ERROR_CODES.SNAPSHOT_MISSING,
  );
});
