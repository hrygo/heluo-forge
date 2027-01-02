import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { parsePatchLayer } from '../scripts/lib/bundle-rules.mjs';
import { readDshVersion } from '../scripts/lib/dsh-version.mjs';
import { hostProbeGate } from '../scripts/lib/host-probe-gate.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const script = join(root, 'scripts', 'probe', 'run-bundle-install-rehearsal.mjs');
const dsh = process.env.DSH_BIN ?? 'dsh';
const target = readDshVersion(root);
const version = spawnSync(dsh, ['--version'], { encoding: 'utf8', timeout: 5_000 });
if (process.env.DSH_HOST_PROBE_REQUIRED === '1') {
  assert.ifError(version.error);
  assert.equal(version.status, 0, `dsh --version failed (${version.signal ?? `exit ${version.status}`})`);
  assert.equal(version.stdout.trim(), target, 'required bundle install rehearsals must run with the locked DSH version');
}
const enabled = process.env.DSH_INSTALL_REHEARSAL !== '0';
const gate = hostProbeGate({
  actual: version.status === 0 ? version.stdout : undefined,
  target,
  force: process.env.DSH_HOST_PROBE_FORCE === '1',
  error: version.error,
});
const skip = !enabled ? 'DSH_INSTALL_REHEARSAL=0' : gate.skip ? gate.reason : false;
// Installation layout (desktop ASAR or Node CLI) and runtime profile are
// independent. Exercise both built-in profiles for whichever host was selected.
const profiles = process.env.DSH_HOST_PROBE_PROFILE ? [process.env.DSH_HOST_PROBE_PROFILE] : ['sdk', 'web'];
const compactionTargets = new Map([
  ['sdk', ['root']],
  ['web', ['standard', 'ptc', 'minimal', 'cordis'].map(id => `preset/${id}`)],
]);

test('rehearsal evidence does not claim production storage verification', () => {
  const source = readFileSync(script, 'utf8');
  assert.match(source, /storage: 'synthetic fixture; production storage not verified'/u);
});

test('rehearsal composition checks retain brand and skills and reject missing or duplicate members', () => {
  const source = readFileSync(script, 'utf8');
  const start = source.indexOf('    record(\n      `${label}-patch-mounts-base-and-overlay`');
  const end = source.indexOf('    const phases = [];', start);
  assert.ok(start >= 0 && end > start, 'the actual rehearsal composition checks must be located');
  const checks = source.slice(start, end);
  const readLeaves = (pkg) => parsePatchLayer(readFileSync(join(here, '..', 'packages', pkg, 'cordis.patch.yml'), 'utf8'))
    .inserted.filter(({ name }) => name !== 'cordis:group');
  const base = readLeaves('forge-enterprise-bundle');
  const engineering = readLeaves('forge-engineering-bundle');
  const manager = readLeaves('forge-plugin-skills-manager');
  const installed = [...base, ...engineering, ...manager];
  const without = (rows, id) => rows.filter((row) => row.id !== id);
  const evaluate = (baseRows, rows, engineeringRows = engineering, resolved = rows) => {
    const results = [];
    runInNewContext(checks, {
      label: 'test', patch: { inserted: rows }, resolved,
      enterprisePatch: { inserted: baseRows }, engineeringPatch: { inserted: engineeringRows }, skillsManagerPatch: { inserted: manager },
      record: (id, ok) => results.push(ok),
    });
    return results;
  };
  assert.deepEqual(evaluate(base, installed), [true, true]);
  for (const id of ['heluo-brand', 'heluo-compaction-defaults', 'heluo-enterprise-base', 'heluo-enterprise-management', 'heluo-policy']) {
    assert.deepEqual(evaluate(without(base, id), without(installed, id)), [false, false], id);
  }
  assert.equal(evaluate(base, without(installed, 'heluo-skills-manager'))[0], false);
  assert.equal(evaluate([...base, ...manager], installed)[1], false, 'manager must not re-enter enterprise patch');
  assert.equal(evaluate(base, [...installed.slice(0, -1), installed[0]])[0], false);
  assert.equal(evaluate([...base, engineering.find((row) => row.id === 'heluo-gitee')], installed)[1], false);
  assert.equal(evaluate(base, installed, [...engineering, base.find((row) => row.id === 'heluo-policy')])[1], false, 'suite must not restore duplicate policy');
  assert.equal(evaluate(base, installed, engineering, [...installed.slice(0, -1), installed[0]])[0], false, 'duplicate resolved member must not count as a mount');
});

for (const profile of profiles) {
  test(`the bundle install/upgrade/uninstall/rollback rehearsal passes (${profile})`, { skip, timeout: 360_000 }, () => {
    const output = execFileSync(process.execPath, [script], {
      encoding: 'utf8', timeout: 300_000, env: { ...process.env, DSH_HOST_PROBE_PROFILE: profile },
    });
    assert.match(output, /install-v1-with-patch-and-workspace-intact/);
    assert.match(output, /installed-patch-disables-official-rows/);
    assert.match(output, /installed-final-tarball-closure/);
    assert.match(output, /installed-iam-client-secret-provision/);
    assert.match(output, /^ok +installed-compaction-defaults-only-sets-summary-max-tokens$/mu);
    assert.match(output, /^ok +installed-cua-defaults-enforce-disabled-and-block-input$/mu);
    assert.match(output, /^ok +installed-patch-takes-over-auxiliary-model$/mu);
    for (const target of compactionTargets.get(profile) ?? ['\\S+']) {
      assert.match(output, new RegExp(`^ok +installed-compaction-defaults-can-be-disabled/${target}$`, 'mu'));
      assert.match(output, new RegExp(`^ok +installed-invalid-compaction-defaults-leave-the-host-budget/${target}$`, 'mu'));
    }
    // 七个底座行 + 五个研发叶行 + 一个独立 Skill Manager 叶行；分组门不算业务行。
    assert.match(output, /install-patch-mounts-base-and-overlay/);
    for (const phase of ['install', 'upgrade', 'rollback']) {
      for (const proof of ['suite-members-pinned-to-archive', 'downstreams-pin-selected-base', 'downstreams-wait-without-mounted-base', 'base-is-ready-without-managed-receipt', 'suite-members-mount-from-own-tarball', 'loss-of-iam-unmounts-downstreams']) {
        assert.match(output, new RegExp(`^ok +${phase}-${proof}$`, 'mu'));
      }
    }
    assert.match(output, /install-real-loader-instantiates-members/);
    assert.match(output, /^ok +installed-compaction-defaults-mount-once$/mu);
    if (profile === 'web') {
      assert.match(output, /^ok +web-composition-boots-with-every-row-active$/mu);
      assert.match(output, /^ok +web-composition-serves-the-enterprise-login-view$/mu);
      assert.match(output, /^ok +web-composition-rejects-an-unauthenticated-login-view$/mu);
    }
    assert.match(output, /installed-skill-candidate-shape/);
    assert.match(output, /installed-skill-get-by-candidate/);
    assert.match(output, /installed-patch-independent-manager-and-policy-union/);
    assert.match(output, /install-independent-skills-manager-shares-iam-host/);
    assert.match(output, /install-loader-unload-clears-skill-providers/);
    assert.match(output, /legacy-sdd-member-retired/);
    for (const phase of ['upgrade', 'rollback']) {
      assert.match(output, new RegExp(`^ok +${phase}-withdraws-consumers-before-replacing-base$`, 'mu'));
      assert.match(output, new RegExp(`^ok +${phase}-installs-base-before-consumers$`, 'mu'));
      assert.match(output, new RegExp(`^ok +${phase}-real-loader-instantiates-members$`, 'mu'));
    }
    assert.match(output, /rollback-loader-unload-clears-registrations/);
    assert.match(output, /install-services-queryable/);
    assert.match(output, /rollback-services-queryable/);
    assert.match(output, /rollback-to-0\.1\.0-keeps-composition-and-workspace/);
    assert.match(output, /uninstall-removes-packages-and-keeps-workspace/);
    assert.match(output, /repository-working-tree-untouched/);
    assert.match(output, /\d+\/\d+ steps ok/);
    assert.doesNotMatch(output, /^FAIL /mu);
  });
}
