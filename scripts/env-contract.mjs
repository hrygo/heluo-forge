#!/usr/bin/env node
/**
 * Release configuration contract (CORP-DSH-ENG-005 §4).
 *
 * Every release configuration key is declared by the package that consumes it.
 * This command shows that contract and checks what is derived from it. It never
 * prints a value: a declaration holds names, kinds and descriptions only.
 *
 *   node scripts/env-contract.mjs report [--json]
 *   node scripts/env-contract.mjs check-template
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  CI_SECRET_KEYS,
  CI_VARIABLE_KEYS,
  DECLARED_RELEASE_KEYS,
  LEGACY_RELEASE_KEYS,
  configTemplateProblems,
} from './lib/release-config.mjs';

const TEMPLATE = 'deploy/private-bundle.env.example';
const MODULES = Object.freeze({
  IAM: 'packages/forge-core-iam',
  GITEE: 'packages/forge-plugin-gitee',
  DESKTOP: 'services/forge-desktop',
  NETWORK_ZONE: 'scripts（统一构建写入员工包 network-zones.json 的输入）',
  BUILD: 'scripts（统一构建自身的输入）',
  XIAOYUAN: 'packages/forge-plugin-xiaoyuan（工具侧名单，尚未归包）',
  NACOS: 'packages/forge-plugin-skills-manager（工具侧名单，尚未归包）',
});

/** Keys an administrator has to record, in the order the report lists them. */
export function contract() {
  return {
    schema: 'heluo-release-config-contract/1',
    declared: DECLARED_RELEASE_KEYS.map(({ key, module, sensitivity, kind, required, ci, channel, reason }) => ({
      key, module, sensitivity, kind, required, channel, ci, ...(reason === undefined ? {} : { reason }),
    })),
    legacy: Object.entries(LEGACY_RELEASE_KEYS).map(([key, { module, ci, sensitivity }]) => ({ key, module, ci, sensitivity })),
    ci: { secrets: [...CI_SECRET_KEYS], variables: [...CI_VARIABLE_KEYS] },
  };
}

function report() {
  const { declared, legacy, ci } = contract();
  const lines = [];
  lines.push('release configuration contract (names only, never values)');
  lines.push(`declared keys: ${declared.length}   legacy keys: ${legacy.length}   CI secrets: ${ci.secrets.length}   CI variables: ${ci.variables.length}`);
  let current = '';
  for (const entry of declared) {
    if (entry.module !== current) {
      current = entry.module;
      lines.push('', `${current} — ${MODULES[current]}`);
    }
    const source = entry.channel === 'variable' ? 'CI variable' : entry.ci ? 'CI secret' : `file only (${entry.reason})`;
    lines.push(`  ${entry.key.padEnd(40)} ${entry.sensitivity.padEnd(7)} ${entry.kind.padEnd(8)} ${entry.required ? 'required' : 'optional'}  ${source}`);
  }
  lines.push('', 'legacy keys — tool-side lists, not yet declared per package');
  for (const entry of legacy) {
    lines.push(`  ${entry.key.padEnd(40)} ${entry.sensitivity.padEnd(7)} ${entry.ci ? 'CI' : 'file only'}`);
  }
  lines.push('', 'CI secrets the workflow must map:');
  for (const key of ci.secrets) lines.push(`  ${key}`);
  lines.push('CI variables the workflow must read:');
  for (const key of ci.variables) lines.push(`  ${key}`);
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const [command, ...rest] = argv;
  if (command === 'report') {
    if (rest.includes('--json')) process.stdout.write(`${JSON.stringify(contract(), null, 2)}\n`);
    else process.stdout.write(report());
    return;
  }
  if (command === 'check-template') {
    const problems = configTemplateProblems(readFileSync(resolve(TEMPLATE), 'utf8'));
    for (const problem of problems) console.error(`- ${problem}`);
    if (problems.length > 0) process.exitCode = 1;
    else console.log(`configuration template: ok (${TEMPLATE})`);
    return;
  }
  console.error('usage: node scripts/env-contract.mjs report [--json] | check-template');
  process.exitCode = 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`${error?.code ?? 'FAILED'}: ${error?.message ?? error}`);
    process.exitCode = 1;
  }
}
