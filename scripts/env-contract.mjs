#!/usr/bin/env node
/**
 * Release configuration contract (CORP-DSH-ENG-005 §4).
 *
 * Every release configuration key is declared once, in
 * `services/forge-desktop/enterprise-config.mjs`, and has exactly one entry: the
 * `release-bundle` environment of GitHub, where a Secret or a Variable carries the key's
 * name. This command shows that contract and keeps what is derived from it in step. It
 * never prints a value: a declaration holds names, kinds and descriptions only.
 *
 *   node scripts/env-contract.mjs report [--json]   list every key with its description: the administrator's checklist
 *   node scripts/env-contract.mjs write             write the workflow's mapping blocks
 *   node scripts/env-contract.mjs check-sync        fail when the mapping blocks differ from the declaration
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CI_SECRET_KEYS,
  CI_VARIABLE_KEYS,
  DECLARED_RELEASE_KEYS,
  LEGACY_RELEASE_KEYS,
} from './lib/release-config.mjs';
import { WORKFLOW_PATH, writeWorkflow, workflowProblems } from './lib/release-workflow.mjs';

const MODULES = Object.freeze({
  IAM: 'packages/forge-core-iam',
  GITEE: 'packages/forge-plugin-gitee',
  DESKTOP: 'services/forge-desktop',
  NETWORK_ZONE: 'scripts（统一构建写入员工包统一配置文件 install 段的输入）',
  BUILD: 'scripts（统一构建自身的输入）',
  XIAOYUAN: 'packages/forge-plugin-xiaoyuan',
  NACOS: 'packages/forge-plugin-skills-manager',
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

/** Where a key's value comes from, in the words the report uses. */
const sourceOf = (ci, channel, job, reason) => {
  if (ci === false) return `not in CI: ${reason}`;
  if (channel === 'variable') return 'Variable';
  return job === 'desktop-windows' ? 'Secret (desktop-windows job)' : 'Secret';
};

/** The administrator's checklist: every key, where its value comes from, and what it means. */
function report() {
  const lines = [
    'release configuration contract (names only, never values)',
    'The only entry is the release-bundle environment: save each key as a Secret or a Variable of the same name.',
    `declared keys: ${DECLARED_RELEASE_KEYS.length}   legacy keys: ${Object.keys(LEGACY_RELEASE_KEYS).length}   CI secrets: ${CI_SECRET_KEYS.length}   CI variables: ${CI_VARIABLE_KEYS.length}`,
  ];
  let current = '';
  const row = (key, sensitivity, kind, required, source, description, module) => {
    if (module !== current) {
      current = module;
      lines.push('', `${module} — ${MODULES[module]}`);
    }
    lines.push(`  ${key.padEnd(40)} ${sensitivity.padEnd(7)} ${kind.padEnd(8)} ${required.padEnd(8)} ${source}`);
    lines.push(`      ${description}`);
  };
  for (const entry of DECLARED_RELEASE_KEYS) {
    row(entry.key, entry.sensitivity, entry.kind, entry.required ? 'required' : 'optional',
      sourceOf(entry.ci, entry.channel, entry.job, entry.reason), entry.description, entry.module);
  }
  lines.push('', 'legacy keys — declared with a legacy marker: the value is not a scalar yet, or it is not delivered through a credential reference');
  for (const [key, entry] of Object.entries(LEGACY_RELEASE_KEYS)) {
    row(key, entry.sensitivity, '-', 'optional', sourceOf(entry.ci, 'secret', entry.job, `${entry.module} only`), entry.description, entry.module);
  }
  lines.push('', 'CI secrets the workflow must map:');
  for (const key of CI_SECRET_KEYS) lines.push(`  ${key}`);
  lines.push('CI variables the workflow must read:');
  for (const key of CI_VARIABLE_KEYS) lines.push(`  ${key}`);
  return `${lines.join('\n')}\n`;
}

function main(argv) {
  const [command, ...rest] = argv;
  if (command === 'report') {
    if (rest.includes('--json')) process.stdout.write(`${JSON.stringify(contract(), null, 2)}\n`);
    else process.stdout.write(report());
    return;
  }
  if (command === 'write') {
    const changed = writeWorkflow(process.cwd());
    for (const path of changed) console.log(`wrote ${path}`);
    if (changed.length === 0) console.log('already in step with the declaration');
    return;
  }
  if (command === 'check-sync') {
    const problems = workflowProblems(readFileSync(resolve(WORKFLOW_PATH), 'utf8'));
    for (const problem of problems) console.error(`- ${problem}`);
    if (problems.length > 0) process.exitCode = 1;
    else console.log(`release workflow mapping blocks: ok (${WORKFLOW_PATH})`);
    return;
  }
  console.error('usage: node scripts/env-contract.mjs report [--json] | write | check-sync');
  process.exitCode = 1;
}

// The guard compares paths, not the module's URL: a file URL keeps a space
// percent-encoded and puts a slash before a Windows drive letter, and a command
// that compares against it exits 0 without running anything.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`${error?.code ?? 'FAILED'}: ${error?.message ?? error}`);
    process.exitCode = 1;
  }
}
