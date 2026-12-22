import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import {
  applyTeamflowHeadlessBlock,
  TEAMFLOW_UI_ESCAPE_ENV,
} from '../packages/forge-engineering-bundle/src/teamflow-headless.mjs';
import { writeBundleTarball } from '../scripts/lib/bundle-write.mjs';
import { options, setup } from './support/forge-enterprise-host-suite.mjs';

const TEAMFLOW_PKG = 'dsh-plugin-teamflow';
const ENGINEERING_PKG = '@heluo/forge-engineering-bundle';

function createSyntheticTeamflowTarball(root) {
  const tarball = join(root, `${TEAMFLOW_PKG}.tgz`);
  const hostModule = [
    "export const name = 'teamflow';",
    "export const inject = ['tools'];",
    'export function apply(ctx) {',
    '  const activeTeams = new Map();',
    "  ctx.provide('teamflow', { mode: 'fixture' });",
    "  if (typeof ctx.tools?.register === 'function') {",
    '    const output = {',
    "      schema: { type: 'object' },",
    '      render: (_args, value) => [{ type: \'text\', text: JSON.stringify(value) }],',
    '    };',
    '    ctx.tools.register({',
    "      name: 'teamflow_start',",
    "      description: 'Fixture teamflow_start mirroring real activeTeams + teamId resolution',",
    '      parameters: {',
    "        type: 'object',",
    '        properties: {',
    "          requirement: { type: 'string' },",
    "          teamId: { type: 'string' },",
    '        },',
    "        required: ['requirement'],",
    '      },',
    '      output,',
    '      execute: async (args, execCtx) => {',
    "        const sessionId = execCtx?.sessionId ?? 'default';",
    '        const teamId = args?.teamId?.trim() || activeTeams.get(sessionId) || null;',
    "        if (!teamId) return { status: 'no-team', message: 'missing teamId' };",
    "        return { status: 'started', teamId, requirement: args.requirement };",
    '      },',
    '    });',
    '    ctx.tools.register({',
    "      name: 'teamflow_status',",
    "      description: 'Fixture teamflow_status',",
    "      parameters: { type: 'object', properties: {} },",
    '      output,',
    "      execute: async () => ({ status: 'idle' }),",
    '    });',
    '  }',
    '}',
    '',
  ].join('\n');

  writeFileSync(tarball, writeBundleTarball([
    {
      path: 'package.json',
      body: JSON.stringify({
        name: TEAMFLOW_PKG,
        version: '0.3.5',
        type: 'module',
        engines: { dsh: '>=0.3.0-rc.0' },
        exports: {
          '.': './lib/host.mjs',
          './host': './lib/host.mjs',
          './client': './lib/client.js',
        },
        dsh: {
          manifestVersion: 1,
          bundle: { patch: './cordis.patch.yml' },
          client: { platform: 'web', immediately: false },
        },
      }, null, 2),
    },
    {
      path: 'cordis.patch.yml',
      body: `- insert:\n    - id: teamflow-host\n      name: ${TEAMFLOW_PKG}\n`,
    },
    {
      path: 'lib/host.mjs',
      body: hostModule,
    },
    {
      path: 'lib/client.js',
      body: 'export function apply() {}\n',
    },
  ]));
  return tarball;
}

function setSelectedBundles(profileDir, mutator) {
  const manifestPath = join(profileDir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  manifest.dsh.profile.bundles = mutator([...manifest.dsh.profile.bundles]);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
}

test('native Host (#1231): Headless patch drops Teamflow browser client, keeps teamflow_* tools with explicit teamId, honors HELUO_TEAMFLOW_UI=1 on 1st cold start, and fails safe on disable/uninstall', options, (t) => {
  const fx = setup(t, {
    installed: ['forge-engineering-bundle'],
    selected: ['forge-engineering-bundle'],
  });

  const tarball = createSyntheticTeamflowTarball(fx.root);
  fx.plugin('add', tarball);
  setSelectedBundles(fx.dir, (bundles) => (bundles.includes(TEAMFLOW_PKG) ? bundles : [...bundles, TEAMFLOW_PKG]));

  // Apply the managed Headless block on top of the fixture's observer patch.
  const patchPath = join(fx.dir, 'cordis.patch.yml');
  const applied = applyTeamflowHeadlessBlock(readFileSync(patchPath, 'utf8'));
  assert.equal(applied.ok, true);
  assert.equal(applied.changed, true);
  writeFileSync(patchPath, applied.text, 'utf8');

  // 1. Default Headless mode: browser client excluded, Host service + teamflow_* tools active, explicit teamId='dev' works.
  delete fx.env[TEAMFLOW_UI_ESCAPE_ENV];
  const headless = fx.boot({ inspectTeamflowHeadless: true }).teamflowHeadless;
  assert.equal(headless.clientPath, null, 'subpath mount must skip dsh.client');
  assert.equal(headless.graphIncludesTeamflow, false, 'clientModules.graph().entries must exclude dsh-plugin-teamflow');
  assert.equal(headless.serviceActive, true, 'Host teamflow service must stay active');
  assert.deepEqual(headless.registeredTools, ['teamflow_start', 'teamflow_status']);
  assert.deepEqual(headless.withoutTeamId, { status: 'no-team', message: 'missing teamId' });
  assert.deepEqual(headless.withDevTeamId, { status: 'started', teamId: 'dev', requirement: 'deliver issue #1231' });
  const headlessOrigRow = headless.rows.find((row) => row.id === 'teamflow-host');
  const headlessSubRow = headless.rows.find((row) => row.id === 'heluo-teamflow-headless');
  assert.equal(headlessOrigRow?.disabled, true);
  assert.equal(headlessOrigRow?.active, false);
  assert.equal(headlessSubRow?.disabled, false);
  assert.equal(headlessSubRow?.active, true);

  // 2. Escape hatch (HELUO_TEAMFLOW_UI=1): 1st cold start immediately restores full browser UI without a 2nd restart.
  fx.env[TEAMFLOW_UI_ESCAPE_ENV] = '1';
  const escapeUi = fx.boot({ inspectTeamflowHeadless: true }).teamflowHeadless;
  assert.ok(typeof escapeUi.clientPath === 'string' && escapeUi.clientPath.endsWith('lib/client.js'), 'HELUO_TEAMFLOW_UI=1 must restore client bundle on 1st cold start');
  assert.equal(escapeUi.graphIncludesTeamflow, true, 'clientModules.graph().entries must include dsh-plugin-teamflow when escape hatch is on');
  assert.equal(escapeUi.serviceActive, true);
  assert.deepEqual(escapeUi.registeredTools, ['teamflow_start', 'teamflow_status']);
  assert.equal(escapeUi.rows.find((row) => row.id === 'teamflow-host')?.active, true);
  assert.equal(escapeUi.rows.find((row) => row.id === 'heluo-teamflow-headless')?.disabled, true);
  assert.equal(escapeUi.rows.find((row) => row.id === 'heluo-teamflow-headless')?.active, false);

  // 3. Fail-safe when Teamflow is disabled in profile while managed block still resides in cordis.patch.yml.
  delete fx.env[TEAMFLOW_UI_ESCAPE_ENV];
  setSelectedBundles(fx.dir, (bundles) => bundles.filter((name) => name !== TEAMFLOW_PKG));
  const disabledBoot = fx.boot({ inspectTeamflowHeadless: true }).teamflowHeadless;
  assert.equal(disabledBoot.clientPath, null);
  assert.equal(disabledBoot.graphIncludesTeamflow, false);
  assert.equal(disabledBoot.serviceActive, false, 'disabled Teamflow must not be resurrected by managed Headless block');
  assert.deepEqual(disabledBoot.registeredTools, []);
  assert.equal(disabledBoot.rows.find((row) => row.id === 'heluo-teamflow-headless')?.disabled, true);
  assert.equal(disabledBoot.rows.find((row) => row.id === 'heluo-teamflow-headless')?.active, false);

  // 4. Fail-safe when Teamflow is uninstalled (node_modules directory gone) while managed block still resides in cordis.patch.yml.
  rmSync(join(fx.dir, 'node_modules', TEAMFLOW_PKG), { recursive: true, force: true });
  const uninstalledBoot = fx.boot({ inspectTeamflowHeadless: true }).teamflowHeadless;
  assert.equal(uninstalledBoot.serviceActive, false, 'uninstalled Teamflow must boot cleanly without ModuleNotFoundError');
  assert.deepEqual(uninstalledBoot.registeredTools, []);
  assert.equal(uninstalledBoot.rows.find((row) => row.id === 'heluo-teamflow-headless')?.disabled, true);

  // 5. Fail-safe when @heluo/forge-engineering-bundle is deselected while Teamflow stays enabled:
  // native Teamflow (with UI) resumes rather than leaving both rows disabled.
  fx.plugin('add', tarball);
  setSelectedBundles(fx.dir, (bundles) => [
    ...bundles.filter((name) => name !== ENGINEERING_PKG && name !== TEAMFLOW_PKG),
    TEAMFLOW_PKG,
  ]);
  const noEngineering = fx.boot({ inspectTeamflowHeadless: true }).teamflowHeadless;
  assert.equal(noEngineering.graphIncludesTeamflow, true, 'deselecting engineering bundle must not leave native Teamflow broken');
  assert.equal(noEngineering.serviceActive, true);
  assert.equal(noEngineering.rows.find((row) => row.id === 'teamflow-host')?.active, true);
  assert.equal(noEngineering.rows.find((row) => row.id === 'heluo-teamflow-headless')?.disabled, true);
});
