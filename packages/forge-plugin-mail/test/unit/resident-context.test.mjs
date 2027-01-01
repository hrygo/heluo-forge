import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  computeSkillMetrics,
  computeToolMetrics,
  estimateWeightedV1Tokens,
  stableStringify,
} from '../../../../scripts/lib/resident-context-meter.mjs';
import { describeResidentContext } from '../../src/resident-context.mjs';
import { loadMailSkill } from '../../src/skill.mjs';
import { buildMailTools } from '../../src/tools.mjs';

const PKG_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const REPO_ROOT = resolve(PKG_ROOT, '../..');

describe('forge-plugin-mail resident-context', () => {
  it('matches runtime tool definitions schemaHash, keeps read-only whitelist, and stays within budget', () => {
    const manifest = describeResidentContext();
    const manifestByName = new Map(manifest.tools.map((t) => [t.name, computeToolMetrics(t)]));
    const runtimeDefs = buildMailTools({});
    assert.equal(runtimeDefs.length, 2);
    assert.equal(runtimeDefs.length, manifest.tools.length);

    let toolTokens = 0;
    const forbiddenMutating = /(send|delete|recall|approve|write|draft)/iu;
    for (const def of runtimeDefs) {
      assert.equal(forbiddenMutating.test(def.name), false, `mutating tool forbidden in resident context: ${def.name}`);
      const declared = manifestByName.get(def.name);
      assert.ok(declared, `undeclared runtime tool: ${def.name}`);
      const runtimeMetrics = computeToolMetrics({
        name: def.name,
        description: def.description,
        parameters: def.parameters,
        loadingTier: 'resident',
        registrationMode: 'static',
      });
      assert.equal(runtimeMetrics.schemaHash, declared.schemaHash, `schemaHash drift on ${def.name}`);
      toolTokens += runtimeMetrics.tokens;
    }

    const skillText = readFileSync(resolve(PKG_ROOT, 'skills/xiaoyuan-mail/SKILL.md'), 'utf8');
    const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(skillText);
    const skillName = fmMatch ? (/^name:\s*(.+)$/mu.exec(fmMatch[1])?.[1]?.trim() ?? '') : '';
    const skillDesc = fmMatch ? (/^description:\s*(.+)$/mu.exec(fmMatch[1])?.[1]?.trim() ?? '') : '';
    const loadedSkill = loadMailSkill();
    assert.ok(loadedSkill.whenToUse && loadedSkill.whenToUse.length > 0, 'skill must declare whenToUse');
    const baseSkillTokens = computeSkillMetrics({ name: skillName, description: skillDesc }).tokens;
    const skillTokens = estimateWeightedV1Tokens(
      stableStringify({ name: skillName, description: skillDesc, whenToUse: loadedSkill.whenToUse }),
    );
    assert.ok(skillTokens >= baseSkillTokens);

    const budgetCfg = JSON.parse(readFileSync(resolve(REPO_ROOT, 'config/resident-context-budget.json'), 'utf8'));
    const maxBudget = Number(budgetCfg?.packageBudgets?.['forge-plugin-mail'] ?? 1000);
    assert.ok(
      toolTokens + skillTokens <= maxBudget,
      `resident context ${toolTokens} (tools) + ${skillTokens} (skill including whenToUse) exceeds budget ${maxBudget}`,
    );
  });
});
