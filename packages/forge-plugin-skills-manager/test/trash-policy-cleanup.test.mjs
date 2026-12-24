import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function withIsolatedEnv(fn) {
  const directory = await fs.mkdtemp(join(tmpdir(), 'forge-trash-policy-'));
  const before = { ...process.env };
  process.env.DSH_HOME = join(directory, 'dsh');
  process.env.HOME = process.env.USERPROFILE = join(directory, 'user');
  const local = await import('../lib/core.js');
  try {
    await fn({ directory, local });
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in before)) delete process.env[key];
    }
    Object.assign(process.env, before);
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('permanentlyDeleteTrash cleans disabledSkills/enabledSkills for global and project skills while restoreTrash preserves them', async () => {
  await withIsolatedEnv(async ({ directory, local }) => {
    const dshRoot = local.userRoots().find((item) => item.key === 'dsh');
    assert.ok(dshRoot);

    // 1. Global skill: disable -> trash -> restore preserves disabled; trash -> permanent delete clears policy
    const created = await local.createSkill({ name: 'policy-clean-demo', description: 'demo', body: '# demo' });
    assert.equal(created.name, 'policy-clean-demo');
    assert.notEqual((await local.setSkillEnabled(dshRoot, 'policy-clean-demo', false))?.ok, false);
    assert.ok((await local.readManagerState()).state.disabledSkills.dsh.includes('policy-clean-demo'));

    const trashedOnce = await local.deleteSkill(dshRoot, 'policy-clean-demo');
    assert.ok(trashedOnce.id);
    assert.ok((await local.readManagerState()).state.disabledSkills.dsh.includes('policy-clean-demo'), '移入回收站应保留停用策略供恢复');

    const restored = await local.restoreTrash(trashedOnce.id);
    assert.equal(restored.name, 'policy-clean-demo');
    const restoredView = (await local.state()).roots.find((r) => r.key === 'dsh').skills.find((s) => s.name === 'policy-clean-demo');
    assert.equal(restoredView?.enabled, false, '从回收站恢复后仍应保持停用状态');

    const trashedTwice = await local.deleteSkill(dshRoot, 'policy-clean-demo');
    assert.ok(trashedTwice.id);
    await local.permanentlyDeleteTrash(trashedTwice.id);
    const afterPurge = (await local.readManagerState()).state;
    assert.ok(!afterPurge.disabledSkills.dsh.includes('policy-clean-demo'), '永久删除后应清理 disabledSkills 残留');
    assert.ok(!afterPurge.enabledSkills.dsh.includes('policy-clean-demo'), '永久删除后应清理 enabledSkills 残留');

    // Recreate same-name skill: must start enabled
    const recreated = await local.createSkill({ name: 'policy-clean-demo', description: 'recreated', body: '# recreated' });
    assert.equal(recreated.name, 'policy-clean-demo');
    const recreatedView = (await local.state()).roots.find((r) => r.key === 'dsh').skills.find((s) => s.name === 'policy-clean-demo');
    assert.equal(recreatedView?.enabled, true, '永久删除后重建同名技能应默认启用');

    // 2. Explicitly enabled skill also cleans enabledSkills on permanent delete
    assert.notEqual((await local.setSkillEnabled(dshRoot, 'policy-clean-demo', true))?.ok, false);
    assert.ok((await local.readManagerState()).state.enabledSkills.dsh.includes('policy-clean-demo'));
    const trashedEnabled = await local.deleteSkill(dshRoot, 'policy-clean-demo');
    await local.permanentlyDeleteTrash(trashedEnabled.id);
    assert.ok(!(await local.readManagerState()).state.enabledSkills.dsh.includes('policy-clean-demo'), '永久删除后应清理 enabledSkills 残留');

    // 3. Project skill: disable -> trash -> permanent delete clears project-dsh:* disabledSkills
    const projectDir = join(directory, 'workspace');
    await fs.mkdir(join(projectDir, '.git'), { recursive: true });
    const projectRoot = (await local.projectRoots([projectDir])).find((item) => item.kind === 'project-dsh');
    assert.ok(projectRoot);
    const createdProject = await local.createSkill({ name: 'proj-policy-demo', description: 'proj', body: '# proj' }, undefined, { root: projectRoot });
    assert.equal(createdProject.name, 'proj-policy-demo');
    assert.notEqual((await local.setSkillEnabled(projectRoot, 'proj-policy-demo', false))?.ok, false);
    assert.ok((await local.readManagerState()).state.disabledSkills[projectRoot.key]?.includes('proj-policy-demo'));

    const trashedProj = await local.deleteSkill(projectRoot, 'proj-policy-demo');
    await local.permanentlyDeleteTrash(trashedProj.id);
    assert.ok(
      !(await local.readManagerState()).state.disabledSkills[projectRoot.key]?.includes('proj-policy-demo'),
      '项目技能永久删除后应清理项目级 disabledSkills 残留',
    );
  });
});

test('createSkill and non-overwrite importSkill clear stale disabledSkills while preserving active and multi-trash semantics', async () => {
  await withIsolatedEnv(async ({ directory, local }) => {
    const dshRoot = local.userRoots().find((item) => item.key === 'dsh');
    assert.ok(dshRoot);

    // 1. Disabled skill still in trash -> createSkill with same name starts enabled;
    //    and permanently deleting the old trash entry does NOT wipe the new active skill's policy.
    await local.createSkill({ name: 'shadow-create', description: 'v1', body: '# v1' });
    await local.setSkillEnabled(dshRoot, 'shadow-create', false);
    const oldTrash = await local.deleteSkill(dshRoot, 'shadow-create');
    assert.ok((await local.readManagerState()).state.disabledSkills.dsh.includes('shadow-create'));

    await local.createSkill({ name: 'shadow-create', description: 'v2', body: '# v2' });
    const v2View = (await local.state()).roots.find((r) => r.key === 'dsh').skills.find((s) => s.name === 'shadow-create');
    assert.equal(v2View?.enabled, true, '回收站中尚有同名已停用旧条目时，新建同名技能仍应默认启用');

    // User manually disables v2, then permanently deletes old v1 trash entry -> active v2 stays disabled!
    await local.setSkillEnabled(dshRoot, 'shadow-create', false);
    await local.permanentlyDeleteTrash(oldTrash.id);
    assert.ok(
      (await local.readManagerState()).state.disabledSkills.dsh.includes('shadow-create'),
      '存在同名现役技能时，永久删除旧回收站条目不得误清现役技能的停用策略',
    );

    // 2. Two distinct trash entries for same (root, name): deleting one keeps policy until the last is gone
    await local.createSkill({ name: 'multi-trash', description: 'v1', body: '# body v1' });
    await local.setSkillEnabled(dshRoot, 'multi-trash', false);
    const trash1 = await local.deleteSkill(dshRoot, 'multi-trash');
    await local.createSkill({ name: 'multi-trash', description: 'v2', body: '# body v2 different content' });
    await local.setSkillEnabled(dshRoot, 'multi-trash', false);
    const trash2 = await local.deleteSkill(dshRoot, 'multi-trash');
    assert.notEqual(trash1.id, trash2.id, '不同内容应生成两个独立回收站条目');

    await local.permanentlyDeleteTrash(trash1.id);
    assert.ok(
      (await local.readManagerState()).state.disabledSkills.dsh.includes('multi-trash'),
      '同位置仍有其他回收站条目时，永久删除其中一条应保留策略供剩余条目恢复',
    );
    await local.permanentlyDeleteTrash(trash2.id);
    assert.ok(
      !(await local.readManagerState()).state.disabledSkills.dsh.includes('multi-trash'),
      '同位置最后一条回收站条目永久删除后应清理策略',
    );

    // 3. Local importSkills (default enabled) clears stale disabledSkills; overwrite preserves active disabled; disabledOnImport still disables
    await local.createSkill({ name: 'import-fresh', description: 'old', body: '# old' });
    await local.setSkillEnabled(dshRoot, 'import-fresh', false);
    await local.deleteSkill(dshRoot, 'import-fresh'); // left in trash -> disabledSkills still has import-fresh

    const importSrc = join(directory, 'import-stage', 'import-fresh');
    await fs.mkdir(importSrc, { recursive: true });
    await fs.writeFile(join(importSrc, 'SKILL.md'), '---\nname: import-fresh\ndescription: fresh import\n---\n# fresh\n', 'utf8');
    const imp = await local.importSkill(importSrc, undefined, { root: dshRoot });
    assert.equal(imp.imported?.length, 1);
    const impView = (await local.state()).roots.find((r) => r.key === 'dsh').skills.find((s) => s.name === 'import-fresh');
    assert.equal(impView?.enabled, true, '新导入的技能不应继承已移入回收站旧副本的停用策略');

    // Overwriting an active disabled skill keeps it disabled
    await local.setSkillEnabled(dshRoot, 'import-fresh', false);
    const overwriteImp = await local.importSkill(importSrc, undefined, { root: dshRoot, conflict: 'overwrite' });
    assert.equal(overwriteImp.imported?.[0]?.overwritten, true);
    const afterOverwriteView = (await local.state()).roots.find((r) => r.key === 'dsh').skills.find((s) => s.name === 'import-fresh');
    assert.equal(afterOverwriteView?.enabled, false, '覆盖导入现役已停用技能时应保持其停用状态');

    // Explicit disabledOnImport still installs disabled
    const disabledSrc = join(directory, 'import-stage', 'import-disabled');
    await fs.mkdir(disabledSrc, { recursive: true });
    await fs.writeFile(join(disabledSrc, 'SKILL.md'), '---\nname: import-disabled\ndescription: opt out\n---\n# opt out\n', 'utf8');
    const disabledImp = await local.importSkill(disabledSrc, undefined, { root: dshRoot, disabledOnImport: true });
    assert.equal(disabledImp.imported?.length, 1);
    const disabledImpView = (await local.state()).roots.find((r) => r.key === 'dsh').skills.find((s) => s.name === 'import-disabled');
    assert.equal(disabledImpView?.enabled, false, 'disabledOnImport: true 仍应以停用态导入');
  });
});
