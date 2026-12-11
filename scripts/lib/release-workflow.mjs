/**
 * The generated mapping blocks of the release workflow (CORP-DSH-ENG-005 §4.3).
 *
 * `.github/workflows/release-bundle.yml` carries one block per job that maps configuration
 * secrets, each between a `# >>> release-config:<job>` and a `# <<< release-config:<job>` line.
 * Which jobs those are follows from the declaration: a job with no configuration secret of
 * its own has no block and reads no value.
 * The blocks are generated from `services/forge-desktop/enterprise-config.mjs` and are not
 * edited by hand: `node scripts/env-contract.mjs write` writes them, and `check:repo` compares
 * the committed workflow with what the declaration generates. A key is declared once and the
 * mapping follows. Nothing here holds or prints a value: the workflow only names secrets.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { CI_SECRET_KEYS, ciSecretKeysOf, releaseEntryOf } from './release-config.mjs';

export const WORKFLOW_PATH = '.github/workflows/release-bundle.yml';
export const DECLARATION_PATH = 'services/forge-desktop/enterprise-config.mjs';
/** The workflow jobs that map configuration secrets, each in one generated block: those the declaration gives a secret to. */
export const WORKFLOW_JOBS = Object.freeze([...new Set(CI_SECRET_KEYS.map((key) => releaseEntryOf(key)?.job ?? 'employee'))]);

const opener = (job) => `# >>> release-config:${job}`;
const closer = (job) => `# <<< release-config:${job}`;
const BLOCK_NOTE = Object.freeze([
  `# Generated from ${DECLARATION_PATH} by \`node scripts/env-contract.mjs write\`.`,
  '# Do not edit by hand: declare a key instead. check:repo compares this block with the declaration.',
]);
const SECRET_MAPPING = /\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/gu;

/** The lines between the markers of one job's block, indented like its opening marker. */
export function mappingBlock(job, indent = '') {
  if (!WORKFLOW_JOBS.includes(job)) throw new Error(`unknown workflow job ${job}`);
  return [...BLOCK_NOTE.map((line) => indent + line), ...ciSecretKeysOf(job).map((key) => `${indent}${key}: \${{ secrets.${key} }}`)];
}

const isMarker = (line, job) => line.trim() === opener(job) || line.trim() === closer(job);

/** Where a job's generated block sits, or null when a marker is missing, repeated or reversed. */
export function blockRange(lines, job) {
  const marks = lines.flatMap((line, index) => (isMarker(line, job) ? [index] : []));
  if (marks.length !== 2) return null;
  const [open, close] = marks;
  if (lines[open].trim() !== opener(job) || lines[close].trim() !== closer(job)) return null;
  return { open, close, indent: lines[open].match(/^\s*/u)[0] };
}

/**
 * Problems of the committed workflow: a block whose markers are missing, a block that differs
 * from the declaration, or a configuration secret mapped outside its block.
 */
export function workflowProblems(workflow) {
  const problems = [];
  const label = WORKFLOW_PATH.slice(WORKFLOW_PATH.lastIndexOf('/') + 1);
  const lines = workflow.replace(/\r$/gm, '').split('\n');
  const inside = new Set();
  const broken = new Set();
  for (const job of WORKFLOW_JOBS) {
    const range = blockRange(lines, job);
    if (range === null) {
      problems.push(`${label} has no intact generated block for the ${job} job; restore the ${opener(job)} and ${closer(job)} markers, then run node scripts/env-contract.mjs write`);
      broken.add(job);
      continue;
    }
    for (let index = range.open; index <= range.close; index += 1) inside.add(index);
    const expected = mappingBlock(job, range.indent);
    const actual = lines.slice(range.open + 1, range.close);
    const at = actual.findIndex((line, index) => line !== expected[index]);
    if (at !== -1 || actual.length !== expected.length) {
      problems.push(`${label} generated block for the ${job} job differs from the declaration at line ${range.open + 2 + Math.max(at, 0)}; run node scripts/env-contract.mjs write`);
    }
  }
  // A configuration secret mapped anywhere else would be a second, hand-written copy.
  // A secret whose block is missing is reported with that block, not once more here.
  // A comment may quote a mapping: it maps nothing.
  for (const [index, line] of lines.entries()) {
    if (inside.has(index) || line.trim().startsWith('#')) continue;
    for (const match of line.matchAll(SECRET_MAPPING)) {
      const job = WORKFLOW_JOBS.find((candidate) => ciSecretKeysOf(candidate).includes(match[1]));
      if (job !== undefined && !broken.has(job)) problems.push(`${label} line ${index + 1} maps the configuration secret ${match[1]} outside the generated block`);
    }
  }
  return problems;
}

/** Replace the content of every generated block, keeping the rest of the workflow as it is. */
export function rewriteWorkflow(text) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/u);
  // From the bottom up, so that the ranges above keep their line numbers.
  for (const job of [...WORKFLOW_JOBS].reverse()) {
    const range = blockRange(lines, job);
    if (range === null) {
      throw Object.assign(new Error(`${WORKFLOW_PATH} has no intact generated block for the ${job} job`), { code: 'BLOCK_MISSING' });
    }
    lines.splice(range.open + 1, range.close - range.open - 1, ...mappingBlock(job, range.indent));
  }
  return lines.join(eol);
}

/** Write the workflow's generated blocks under `root`; returns the path when its content changed.
 * A workflow without its markers stops the command: there is nowhere to put the mappings. */
export function writeWorkflow(root) {
  const workflowPath = join(root, WORKFLOW_PATH);
  const before = readFileSync(workflowPath, 'utf8');
  const after = rewriteWorkflow(before);
  if (after === before) return [];
  writeFileSync(workflowPath, after);
  return [WORKFLOW_PATH];
}
