/**
 * Artifacts derived from the release configuration declaration (CORP-DSH-ENG-005 §4.2).
 *
 * Two files are generated from `services/forge-desktop/enterprise-config.mjs` and are
 * not edited by hand:
 *
 * - the secret mapping blocks of `.github/workflows/release-bundle.yml`, one per job,
 *   each between a `# >>> release-config:<job>` and a `# <<< release-config:<job>` line;
 * - `deploy/private-bundle.env.example`, the release machine's configuration file template.
 *
 * `node scripts/env-contract.mjs write` writes both; `check:repo` compares the committed
 * files with what the declaration generates. A key is declared once and both files
 * follow. Nothing here holds or prints a value: the template carries placeholders only.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DECLARED_FILE_KEYS, ciSecretKeysOf } from './release-config.mjs';
import { ENTERPRISE_CONFIG, ENTERPRISE_CONFIG_TEMPLATE } from '../../services/forge-desktop/enterprise-config.mjs';

export const WORKFLOW_PATH = '.github/workflows/release-bundle.yml';
export const TEMPLATE_PATH = 'deploy/private-bundle.env.example';
export const DECLARATION_PATH = 'services/forge-desktop/enterprise-config.mjs';
/** The workflow jobs that map configuration secrets, each in one generated block. */
export const WORKFLOW_JOBS = Object.freeze(['employee', 'desktop-windows']);

const opener = (job) => `# >>> release-config:${job}`;
const closer = (job) => `# <<< release-config:${job}`;
const BLOCK_NOTE = Object.freeze([
  `# Generated from ${DECLARATION_PATH} by \`node scripts/env-contract.mjs write\`.`,
  '# Do not edit by hand: declare a key instead. check:repo compares this block with the declaration.',
]);
const SECRET_MAPPING = /\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}/gu;

const entryOf = (key) => {
  for (const group of Object.values(ENTERPRISE_CONFIG)) {
    if (Object.hasOwn(group.keys ?? {}, key)) return group.keys[key];
  }
  return undefined;
};

/**
 * The template sections must name every key the configuration file accepts, each once:
 * a key no section lists cannot be discovered, and a key no declaration knows cannot be used.
 * Pure, so that a test can hand in mutated sections.
 */
export function templateSectionProblems(sections = ENTERPRISE_CONFIG_TEMPLATE, fileKeys = DECLARED_FILE_KEYS) {
  const declared = new Set(Object.values(ENTERPRISE_CONFIG).flatMap((group) => Object.keys(group.keys ?? {})));
  const listed = sections.flatMap((section) => section.keys.flat());
  const seen = new Set();
  const problems = [];
  for (const key of listed) {
    if (!declared.has(key)) problems.push(`configuration template lists ${key}, which no declaration knows`);
    if (seen.has(key)) problems.push(`configuration template lists ${key} more than once`);
    seen.add(key);
  }
  for (const key of fileKeys) {
    if (!seen.has(key)) problems.push(`configuration template does not list ${key}`);
  }
  return problems;
}

const sectionProblems = templateSectionProblems();
if (sectionProblems.length > 0) throw new Error(`release configuration template sections:\n- ${sectionProblems.join('\n- ')}`);

const BAR = '# ------------------------------------------------------------------------------';

/** One key as the template sets it: its notes, then the placeholder line, uncommented when active. */
const blockOf = (key) => {
  const { note = [], example, active = false } = entryOf(key).template ?? {};
  const line = `${key}=${example ?? ''}`;
  return [...note.map((text) => `# ${text}`), active ? line : `# ${line}`];
};

/** The release machine's configuration file template, in full. */
export function renderTemplate() {
  const lines = [
    '# ==============================================================================',
    '# 河洛 (Heluo Forge) 企业私版打包配置模板 (deploy/private-bundle.env.example)',
    '# ==============================================================================',
    '# 用法：',
    '#   1. 复制为仓库根目录的 .env（受 .gitignore 忽略）：cp deploy/private-bundle.env.example .env && chmod 600 .env',
    '#   2. 按企业实际环境修改值后，传给制包脚本：',
    '#      node scripts/release-delivery.mjs --public <tgz> --public-sha256 <hex> \\',
    '#        --config .env --version <x.y.z> --output <dir> --dry-run',
    '#',
    '# 解析规则（scripts/lib/private-bundle.mjs）：',
    '#   - 仅按纯数据解析 KEY=VALUE：禁止 export、命令替换 $(...)、变量展开 ${...} 与反引号。',
    '#   - 未知键会直接报 CONFIG_UNKNOWN_KEY，请勿自行新增未登记的 HELUO_* 键。',
    '#   - 本文件是生成物：由 node scripts/env-contract.mjs write 按声明写出，check:repo 校验两者一致。',
    `#     不要手工编辑；新增键先改声明 ${DECLARATION_PATH}，再运行该命令。`,
    '#     清单用 node scripts/env-contract.mjs report 查看。',
    '#   - 严禁将真实企业内网地址、密钥或个人令牌提交到本模板文件。',
    '# ==============================================================================',
  ];
  for (const [index, section] of ENTERPRISE_CONFIG_TEMPLATE.entries()) {
    lines.push('', BAR, `# ${index + 1}. ${section.title}`, BAR);
    // A compact section reads as one block: no blank line after the bar or the note.
    if (section.compact !== true) lines.push('');
    if (section.note !== undefined) {
      lines.push(...section.note.map((text) => `# ${text}`));
      if (section.compact !== true) lines.push('');
    }
    // A nested array is one group: its keys are set tight, without blank lines between.
    const blocks = section.keys.map((item) => [item].flat().flatMap((key) => blockOf(key)));
    lines.push(...blocks.flatMap((block, at) => (at === 0 ? block : ['', ...block])));
  }
  lines.push(
    '',
    BAR,
    '# 附注：以下插件高级配置当前仅在 packages/forge-core-iam/src/config.mjs 支持，尚未暴露为 .env 键：',
    '#   iamTokenHeader (默认 X-IAM-Token) / consumerTypeHeader (默认 X-Consumer-Type) /',
    "#   consumerType (默认 personal) / exclusiveServices (默认 ['deepseekAccount'])",
    BAR,
  );
  return `${lines.join('\n')}\n`;
}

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

const firstDifference = (left, right) => {
  const a = left.split('\n');
  const b = right.split('\n');
  const at = a.findIndex((line, index) => line !== b[index]);
  return at === -1 ? Math.min(a.length, b.length) + 1 : at + 1;
};

/**
 * Problems of the two committed artifacts: a generated block that differs from the
 * declaration, a block whose markers are missing, a configuration secret mapped outside
 * its block, or a template that is missing or is not what the declaration renders.
 */
export function artifactProblems({ workflow, template }) {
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
  for (const [index, line] of lines.entries()) {
    if (inside.has(index)) continue;
    for (const match of line.matchAll(SECRET_MAPPING)) {
      const job = WORKFLOW_JOBS.find((candidate) => ciSecretKeysOf(candidate).includes(match[1]));
      if (job !== undefined && !broken.has(job)) problems.push(`${label} line ${index + 1} maps the configuration secret ${match[1]} outside the generated block`);
    }
  }
  if (template === undefined) {
    problems.push(`${TEMPLATE_PATH} is missing; run node scripts/env-contract.mjs write`);
  } else if (template !== renderTemplate()) {
    problems.push(`${TEMPLATE_PATH} differs from the declaration at line ${firstDifference(template, renderTemplate())}; run node scripts/env-contract.mjs write`);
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

/** Write both artifacts under `root`; returns the paths whose content changed.
 * A missing template is written. A workflow without its markers stops the command
 * before anything is written: there is nowhere to put the mappings. */
export function writeArtifacts(root) {
  const workflowPath = join(root, WORKFLOW_PATH);
  const before = readFileSync(workflowPath, 'utf8');
  const after = rewriteWorkflow(before);
  const changed = [];
  const templatePath = join(root, TEMPLATE_PATH);
  if (!existsSync(templatePath) || readFileSync(templatePath, 'utf8') !== renderTemplate()) {
    writeFileSync(templatePath, renderTemplate());
    changed.push(TEMPLATE_PATH);
  }
  if (after !== before) {
    writeFileSync(workflowPath, after);
    changed.push(WORKFLOW_PATH);
  }
  return changed;
}
