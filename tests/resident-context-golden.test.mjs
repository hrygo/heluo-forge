import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { describeResidentContext as describePolicy } from '../packages/forge-core-policy/src/resident-context.mjs';
import { describeResidentContext as describeXiaoyuan } from '../packages/forge-plugin-xiaoyuan/src/resident-context.mjs';
import { describeResidentContext as describeExperts } from '../packages/forge-plugin-experts/src/resident-context.mjs';
import { describeResidentContext as describeMarket } from '../packages/forge-plugin-market/src/resident-context.mjs';
import { describeResidentContext as describeWps } from '../packages/forge-plugin-wps/src/resident-context.mjs';
import { describeResidentContext as describeWorkbench } from '../packages/forge-plugin-devops-workbench/src/resident-context.mjs';
import { describeResidentContext as describeDevops } from '../packages/forge-plugin-devops/src/resident-context.mjs';
import { describeResidentContext as describeGitee } from '../packages/forge-plugin-gitee/src/resident-context.mjs';
import { describeResidentContext as describeSkillsManager } from '../packages/forge-plugin-skills-manager/lib/resident-context.js';

const ALL_PACKAGES = [
  describePolicy,
  describeXiaoyuan,
  describeExperts,
  describeMarket,
  describeWps,
  describeWorkbench,
  describeDevops,
  describeGitee,
  describeSkillsManager,
];

const BY_NAME = new Map();
for (const fn of ALL_PACKAGES) {
  const desc = fn();
  for (const tool of desc.tools) {
    BY_NAME.set(tool.name, tool);
  }
}

describe('resident-context offline golden regression suite (>=15 contracts across all 9 packages)', () => {
  it('1. forge-core-policy exports 0 fixed production tools', () => {
    assert.deepEqual(describePolicy().tools, []);
  });

  it('2. forge-plugin-xiaoyuan: deliver_file requires string path with additionalProperties=false', () => {
    const t = BY_NAME.get('deliver_file');
    assert.ok(t);
    assert.equal(t.parameters.properties.path.type, 'string');
    assert.deepEqual(t.parameters.required, ['path']);
    assert.equal(t.parameters.additionalProperties, false);
  });

  it('3. forge-plugin-experts: forge_experts_delegate requires selectionToken and taskPrompt', () => {
    const t = BY_NAME.get('forge_experts_delegate');
    assert.ok(t);
    assert.equal(t.loadingTier, 'conditional');
    assert.equal(t.registrationMode, 'conditional');
    assert.deepEqual(t.parameters.required, ['selectionToken', 'taskPrompt']);
  });

  it('4. forge-plugin-experts: forge_experts_wait_result requires taskId', () => {
    const t = BY_NAME.get('forge_experts_wait_result');
    assert.ok(t);
    assert.equal(t.loadingTier, 'conditional');
    assert.ok(t.parameters.properties.taskId);
  });

  it('5. forge-plugin-market: market_search supports sort enum [stars, downloads]', () => {
    const t = BY_NAME.get('market_search');
    assert.ok(t);
    assert.deepEqual(t.parameters.properties.sort.enum, ['stars', 'downloads']);
    assert.equal(t.parameters.additionalProperties, false);
  });

  it('6. forge-plugin-market: market_install exposes typed parameters', () => {
    const t = BY_NAME.get('market_install');
    assert.ok(t);
    assert.equal(t.parameters.type, 'object');
    assert.ok(Object.keys(t.parameters.properties).length > 0);
  });

  it('7. forge-plugin-wps: forge_docs_list and forge_docs_upload preserve distinct contracts', () => {
    const list = BY_NAME.get('forge_docs_list');
    const upload = BY_NAME.get('forge_docs_upload');
    assert.ok(list && upload);
    assert.notEqual(list.description, upload.description);
    assert.equal(upload.parameters.type, 'object');
  });

  it('8. forge-plugin-wps: forge_docs_download has non-empty description and object schema', () => {
    const t = BY_NAME.get('forge_docs_download');
    assert.ok(t);
    assert.ok(t.description.length > 0);
    assert.equal(t.parameters.type, 'object');
  });

  it('9. forge-plugin-devops-workbench: forge_workbench_requirement_read is present with object schema', () => {
    const t = BY_NAME.get('forge_workbench_requirement_read');
    assert.ok(t);
    assert.equal(t.parameters.type, 'object');
    assert.ok(Object.keys(t.parameters.properties).length > 0);
  });

  it('10. forge-plugin-devops-workbench: forge_workbench_todo_summary is present', () => {
    const t = BY_NAME.get('forge_workbench_todo_summary');
    assert.ok(t);
    assert.equal(t.parameters.type, 'object');
  });

  it('11. forge-plugin-devops: forge_devops_query and forge_devops_change_update are distinct', () => {
    const query = BY_NAME.get('forge_devops_query');
    const update = BY_NAME.get('forge_devops_change_update');
    assert.ok(query && update);
    assert.notEqual(query.description, update.description);
    assert.equal(update.parameters.type, 'object');
  });

  it('12. forge-plugin-devops: forge_devops_artifact_write is declared with object parameters', () => {
    const t = BY_NAME.get('forge_devops_artifact_write');
    assert.ok(t);
    assert.equal(t.parameters.type, 'object');
  });

  it('13. forge-plugin-gitee: forge_gitee_repository_read and forge_gitee_pr_write are declared', () => {
    const read = BY_NAME.get('forge_gitee_repository_read');
    const write = BY_NAME.get('forge_gitee_pr_write');
    assert.ok(read && write);
    assert.equal(read.parameters.type, 'object');
    assert.equal(write.parameters.type, 'object');
  });

  it('14. forge-plugin-skills-manager: only the single read-only skills_search tool is declared', () => {
    assert.deepEqual(describeSkillsManager().tools.map((t) => t.name), ['skills_search']);
    const search = BY_NAME.get('skills_search');
    assert.ok(search);
    assert.deepEqual(search.parameters.properties.mode.enum, ['search', 'detail']);
    assert.equal(search.parameters.additionalProperties, false);
    for (const retired of ['skills_detail', 'skills_install', 'skills_toggle', 'skills_uninstall', 'skills_update']) {
      assert.equal(BY_NAME.has(retired), false, `retired tool must not be resident: ${retired}`);
    }
  });

  it('15. Confused pair #1: forge_docs_list vs forge_docs_search have distinct descriptions and schemas', () => {
    const list = BY_NAME.get('forge_docs_list');
    const search = BY_NAME.get('forge_docs_search');
    assert.ok(list && search);
    assert.notEqual(list.description, search.description);
    assert.notDeepEqual(Object.keys(list.parameters.properties).sort(), Object.keys(search.parameters.properties).sort());
  });

  it('16. Confused pair #2: market_search vs market_install separate discovery from installation', () => {
    const search = BY_NAME.get('market_search');
    const install = BY_NAME.get('market_install');
    assert.ok(search && install);
    assert.notEqual(search.description, install.description);
    assert.notDeepEqual(Object.keys(search.parameters.properties).sort(), Object.keys(install.parameters.properties).sort());
  });

  it('17. Confused pair #3: forge_gitee_issue_read vs forge_gitee_issue_write separate read/write intent', () => {
    const read = BY_NAME.get('forge_gitee_issue_read');
    const write = BY_NAME.get('forge_gitee_issue_write');
    assert.ok(read && write);
    assert.notEqual(read.description, write.description);
  });

  it('18. Confused pair #4: forge_experts_get_result vs forge_experts_wait_result separate immediate read from blocking wait', () => {
    const result = BY_NAME.get('forge_experts_get_result');
    const wait = BY_NAME.get('forge_experts_wait_result');
    assert.ok(result && wait);
    assert.notEqual(result.description, wait.description);
    assert.match(wait.description, /wait/iu);
  });
});
