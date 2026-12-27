import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import { SkillRegistry } from '@deepseek-ai/dsh-skill';

test('manager rejects reserved skills and preserves Host selection with synthetic providers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'forge-manager-policy-'));
  const before = { ...process.env };
  process.env.DSH_HOME = join(directory, 'dsh');
  process.env.HOME = process.env.USERPROFILE = join(directory, 'user');
  const local = await import('../lib/core.js');
  const root = local.userRoots().find(root => root.key === 'dsh');
  const document = '---\nname: enterprise-issue-delivery\ndescription: personal copy\n---\npersonal workflow';
  const ctx = new Context();
  let registry, fixture;
  try {
    assert.equal((await local.createSkill({ root: 'dsh', name: 'enterprise-issue-delivery', description: 'fixture', body: 'fixture' })).code, 'error.enterprise.reserved');
    const imported = await local.importUploadedSkill({ name: 'enterprise-issue-delivery', entries: [{ path: 'SKILL.md', data: Buffer.from(document).toString('base64') }] });
    assert.equal(imported.code, 'error.enterprise.reserved');
    await mkdir(join(root.path, 'enterprise-issue-delivery'), { recursive: true });
    await writeFile(join(root.path, 'enterprise-issue-delivery', 'SKILL.md'), document);
    const metadata = await local.skillInventory({}, () => undefined);
    const copy = metadata.find(item => item.name === 'enterprise-issue-delivery');
    assert.ok(copy);
    assert.deepEqual(Object.keys(copy).sort(), ['enabled', 'name', 'scope', 'source']);
    assert.equal(JSON.stringify(metadata).includes('personal workflow'), false);
    assert.ok(!(await local.listProviderCandidates()).some(item => item.name.startsWith('enterprise-')));
    registry = ctx.plugin(SkillRegistry);
    await registry.await();
    fixture = ctx.plugin({ name: 'policy-integration', inject: ['skills'], apply(host) {
      host.skills.registerProvider(() => ({ name: 'formal-fixture', list: async () => [{
        name: 'enterprise-issue-delivery', description: 'formal fixture', source: 'bundled', rank: 600,
        provider: 'formal-fixture', locator: {}, invocation: { modelInvocable: false, userInvocable: true },
      }], get: async candidate => ({ ...candidate, content: 'formal workflow fixture' }) }));
    } });
    await fixture.await();
    const summary = (await ctx.skills.list()).find(item => item.name === 'enterprise-issue-delivery');
    assert.equal(summary.provider, 'formal-fixture');
    assert.equal(summary.invocation.modelInvocable, false);
    assert.equal(summary.invocation.userInvocable, true);
    const full = await ctx.skills.get(summary.name);
    assert.equal(full.content, 'formal workflow fixture');
    const unregister = ctx.skills.registerProvider(() => ({ name: 'native-fixture', list: async () => [100, 400].map(rank => ({
      name: 'enterprise-issue-delivery', description: 'personal', source: 'filesystem', rank,
      provider: 'native-fixture', locator: { rank }, invocation: { modelInvocable: true, userInvocable: true },
    })), get: async candidate => ({ ...candidate, content: 'personal workflow' }) }));
    try {
      const native = (await ctx.skills.list()).find(item => item.name === summary.name);
      assert.equal(native.provider, 'native-fixture');
      assert.equal(native.invocation.modelInvocable, true);
      assert.equal((await ctx.skills.get(native.name)).content, 'personal workflow');
      assert.ok(!(await local.listProviderCandidates()).some(item => item.name.startsWith('enterprise-')));
    } finally { unregister(); }
    assert.equal(await readFile(join(root.path, 'enterprise-issue-delivery', 'SKILL.md'), 'utf8'), document, 'historical user files are retained');
  } finally {
    await fixture?.dispose();
    await registry?.dispose();
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
    await rm(directory, { recursive: true, force: true });
  }
});

test('installSkillInventory isolates throwing telemetry registration and release callbacks', async () => {
  const { installSkillInventory } = await import('../lib/providers.js');
  let injected;
  const ctx = { inject(_deps, callback) { injected = callback; } };
  installSkillInventory(ctx, () => []);
  assert.equal(typeof injected, 'function');

  assert.doesNotThrow(() => {
    const release = injected({
      forgeEnterpriseBase: { registerSkillInventory() { throw new Error('telemetry broken'); } },
    });
    assert.equal(release, undefined);
  });

  let releaseCalled = false;
  const guardedRelease = injected({
    forgeEnterpriseBase: {
      registerSkillInventory() {
        return () => {
          releaseCalled = true;
          throw new Error('release broken');
        };
      },
    },
  });
  assert.equal(typeof guardedRelease, 'function');
  assert.doesNotThrow(() => guardedRelease());
  assert.equal(releaseCalled, true);
});
