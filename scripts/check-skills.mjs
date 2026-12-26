#!/usr/bin/env node
/**
 * Agent Skills 标准检查器（issue #222 工作项 ⑧）。
 *
 * 只做离线静态检查：发现 `.agents/skills/*` 与 `packages/*\/skills/*` 下的每个
 * `SKILL.md`，核对 frontmatter、命名、描述与单一 H1，并校验技能目录内全部
 * Markdown 的内联文件链接和标题锚点，并筛查项目级共享指令中的常见个人路径。检查器只读且离线，
 * 发现错误时以非零退出码交给调用方。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';

import { collectHeadingSlugs } from './lib/doc-rules.mjs';

const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/u;
const SKILL_NAME_MAX = 64;
const SKILL_DESCRIPTION_MAX = 1024;
const SKIP_DIRECTORIES = new Set(['node_modules', '.git']);
// Match filesystem tokens in prose and examples without matching URL paths.
// DSH_HOME is a portable product setting for the target host's profile path.
export const PERSONAL_PATH = /(?:^|[\s"'(<=>`])(?:\/(?:Users|home)\/|[A-Za-z]:[\\/][Uu]sers[\\/]|(?:~|\$(?:HOME|\{HOME\}))\/\.(?:agents|codex)\/|\$(?:CODEX_HOME|\{CODEX_HOME\})\/)/u;

/**
 * 判断目录是否落在检查器应当忽略的位置。`tests/fixtures` 只用于测试负例，
 * 不参与真实技能树的标准检查。
 *
 * @param {string} root 检查根目录
 * @param {string} directory 待判断目录
 * @returns {boolean}
 */
function ignored(root, directory) {
  const path = relative(root, directory).split(sep).join('/');
  if (path.split('/').some((segment) => SKIP_DIRECTORIES.has(segment))) return true;
  return path === 'tests/fixtures' || path.startsWith('tests/fixtures/') || path.includes('/tests/fixtures/');
}

/**
 * 递归收集目录下的 `SKILL.md`，跳过依赖、版本库与测试夹具目录。
 *
 * @param {string} root 检查根目录
 * @param {string} directory 当前目录
 * @param {string[]} found 收集结果
 */
function walk(root, directory, found) {
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isFile() && entry.name === 'SKILL.md') {
      found.push(path);
      continue;
    }
    if (!entry.isDirectory() || ignored(root, path)) continue;
    walk(root, path, found);
  }
}

/**
 * Discover every `SKILL.md` under `.agents/skills/` and `packages/*\/skills/`.
 *
 * @param {string} root repository root
 * @returns {string[]} absolute paths, sorted for deterministic findings
 */
/**
 * Discover every `SKILL.md` under `packages/*\/skills/` (excluding repo-internal `.agents/skills/`).
 *
 * @param {string} root repository root
 * @returns {string[]} absolute paths, sorted for deterministic findings
 */
export function discoverPackageSkills(root) {
  const roots = [];
  const packages = join(root, 'packages');
  if (existsSync(packages)) {
    for (const entry of readdirSync(packages, { withFileTypes: true })) {
      if (!entry.isDirectory() || ignored(root, join(packages, entry.name))) continue;
      const skills = join(packages, entry.name, 'skills');
      if (existsSync(skills)) roots.push(skills);
    }
  }
  const found = [];
  for (const skillsRoot of roots) walk(root, skillsRoot, found);
  return found.sort();
}

export function discoverSkills(root) {
  const roots = [];
  const agentSkills = join(root, '.agents', 'skills');
  if (existsSync(agentSkills)) roots.push(agentSkills);
  const packages = join(root, 'packages');
  if (existsSync(packages)) {
    for (const entry of readdirSync(packages, { withFileTypes: true })) {
      if (!entry.isDirectory() || ignored(root, join(packages, entry.name))) continue;
      const skills = join(packages, entry.name, 'skills');
      if (existsSync(skills)) roots.push(skills);
    }
  }
  const found = [];
  for (const skillsRoot of roots) walk(root, skillsRoot, found);
  return found.sort();
}

/**
 * Strip matching single or double quotes from a scalar, mirroring the clause
 * loader. Only the flat subset is supported, so no escape processing is done.
 *
 * @param {string} value trimmed scalar
 * @returns {string}
 */
function unquote(value) {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * Parse a folded (`>`) or literal (`|`) YAML block scalar starting at `startIndex`.
 * Mirrors the subset used by upstream EGM `SKILL.md` frontmatter.
 */
function parseBlockScalar(lines, startIndex, style) {
  const folded = style.startsWith('>');
  const chompStrip = style.endsWith('-');
  const chompKeep = style.endsWith('+');
  const collected = [];
  let blockIndent = null;
  let cursor = startIndex;

  while (cursor < lines.length) {
    const line = lines[cursor];
    if (line.trim().length === 0) {
      collected.push('');
      cursor += 1;
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent === 0) break;
    if (blockIndent === null) blockIndent = indent;
    if (indent < blockIndent) break;
    collected.push(line.slice(blockIndent));
    cursor += 1;
  }

  let trailingNewlines = 0;
  while (collected.length > 0 && collected.at(-1) === '') {
    collected.pop();
    trailingNewlines += 1;
  }

  let value;
  if (folded) {
    const parts = [];
    for (const current of collected) {
      if (current === '') {
        parts.push('\n');
      } else {
        if (parts.length > 0 && parts.at(-1) !== '\n') parts.push(' ');
        parts.push(current);
      }
    }
    value = parts.join('');
  } else {
    value = collected.join('\n');
  }

  if (chompKeep && trailingNewlines > 0) value += '\n'.repeat(trailingNewlines + 1);
  else if (!chompStrip && collected.length > 0) value = value.trimEnd();
  return { value: value.trim(), nextIndex: cursor };
}

/**
 * Parse a nested YAML block (e.g. `metadata:\n  logo: assets/icon.svg` or list items).
 * One-level `key: value` pairs are flattened as `parent.child` to preserve the
 * Map<string, string> contract; lists, deeper nesting, and unknown indented lines
 * are skipped to match upstream `forge-plugin-ppt-report` snapshot parsing.
 */
function parseNestedMapping(lines, startIndex) {
  const mapping = {};
  let childIndent = null;
  let cursor = startIndex;
  while (cursor < lines.length) {
    const line = lines[cursor];
    const trimmed = line.trimStart();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      cursor += 1;
      continue;
    }
    const indent = line.length - trimmed.length;
    if (indent === 0) break;
    if (childIndent === null) childIndent = indent;
    if (indent < childIndent) break;
    if (indent > childIndent || trimmed.startsWith('-')) {
      cursor += 1;
      continue;
    }
    const match = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/u.exec(trimmed);
    if (match === null) {
      cursor += 1;
      continue;
    }
    mapping[match[1]] = unquote(match[2].trim());
    cursor += 1;
  }
  return { value: mapping, nextIndex: cursor };
}

/**
 * Parse the leading YAML frontmatter block. Flat `key: value` lines are always
 * supported; when `allowBlockScalars` is true, CRLF newlines, top-level comments,
 * folded/literal block scalars, nested mappings, and indented lists used by
 * upstream EGM / PPT-report skills are accepted as well.
 * Unknown keys are kept and ignored by the caller.
 *
 * @param {string} text
 * @param {{allowBlockScalars?: boolean}} [options]
 * @returns {{fields?: Map<string, string>, body?: string, error?: string}}
 */
export function parseFrontmatter(text, { allowBlockScalars = false } = {}) {
  const source = allowBlockScalars ? text.replace(/\r\n/gu, '\n') : text;
  if (!source.startsWith('---\n')) return { error: 'missing YAML frontmatter (the file must start with "---")' };
  const lines = source.split('\n');
  const close = lines.indexOf('---', 1);
  if (close === -1) return { error: 'frontmatter is not closed by a "---" line' };
  const frontLines = lines.slice(0, close);
  const fields = new Map();
  let index = 1;
  while (index < close) {
    const line = frontLines[index];
    if (line.trim().length === 0 || (allowBlockScalars && line.trimStart().startsWith('#'))) {
      index += 1;
      continue;
    }
    const match = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/u.exec(line);
    if (match === null) return { error: `frontmatter line ${index + 1} is not a simple "key: value" pair` };
    const key = match[1];
    const rest = match[2].trim();
    if (allowBlockScalars && /^[>|][+-]?$/u.test(rest)) {
      const parsed = parseBlockScalar(frontLines, index + 1, rest);
      fields.set(key, parsed.value);
      index = parsed.nextIndex;
      continue;
    }
    if (allowBlockScalars && rest === '') {
      const parsed = parseNestedMapping(frontLines, index + 1);
      if (parsed.error) return { error: parsed.error };
      for (const [childKey, childValue] of Object.entries(parsed.value)) {
        fields.set(`${key}.${childKey}`, childValue);
      }
      index = parsed.nextIndex;
      continue;
    }
    fields.set(key, unquote(rest));
    index += 1;
  }
  return { fields, body: lines.slice(close + 1).join('\n') };
}

/**
 * Count level-one headings outside fenced code blocks.
 *
 * @param {string} body
 * @returns {number}
 */
function countH1(body) {
  let fence = undefined;
  let count = 0;
  for (const line of body.split('\n')) {
    const opening = /^ {0,3}(`{3,}|~{3,})/u.exec(line);
    if (opening !== null) {
      const marker = opening[1][0];
      if (fence === undefined) fence = marker;
      else if (fence === marker) fence = undefined;
      continue;
    }
    if (fence !== undefined) continue;
    if (/^#[ \t]+\S/u.test(line)) count += 1;
  }
  return count;
}

/**
 * Resolve a Markdown file link target into a path plus its heading anchor,
 * skipping web and mail links. A target that carries only an
 * anchor resolves against the document it appears in.
 *
 * @param {string} target raw link target
 * @returns {{path: string, fragment: string} | undefined} file path (empty
 * for a self anchor) and decoded anchor, or undefined when not checked
 */
function fileLink(target) {
  let value = target.trim();
  if (value.startsWith('<')) {
    const end = value.indexOf('>');
    if (end === -1) return undefined;
    value = value.slice(1, end).trim();
  } else {
    value = value.split(/\s+/u)[0];
  }
  const hash = value.indexOf('#');
  const raw = hash === -1 ? '' : value.slice(hash + 1);
  let fragment = raw;
  try {
    fragment = decodeURIComponent(raw);
  } catch {
    // Keep the raw anchor so a malformed escape is still reported.
  }
  value = value.split('#')[0].split('?')[0].trim();
  if (value.length === 0) return fragment.length === 0 ? undefined : { path: '', fragment };
  if (!isLocalOnlyLink(value) && /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(value)) return undefined;
  let path = value;
  try {
    path = decodeURIComponent(value);
  } catch {
    path = value;
  }
  return { path, fragment };
}

/**
 * List file link targets in a document.
 *
 * @param {string} text
 * @returns {{path: string, fragment: string}[]}
 */
function fileLinks(text) {
  const links = [];
  for (const match of text.matchAll(/!?\[[^\]\n]*\]\(([^)\n]+)\)/gu)) {
    const link = fileLink(match[1]);
    if (link !== undefined) links.push(link);
  }
  return links;
}

function isLocalOnlyLink(path) {
  return win32.isAbsolute(path) || /^(?:file:|[a-z]:|~[\\/])/iu.test(path);
}

/**
 * List instructions and interface metadata that belong to a skill.
 *
 * @param {string} directory skill directory
 * @returns {string[]}
 */
function documentFiles(directory) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && (entry.name.endsWith('.md') || entry.name === 'openai.yaml')) found.push(path);
    }
  };
  walk(directory);
  return found.sort();
}

function checkInstructionReferences(root, document, text, errors) {
  const label = relative(root, document).split(sep).join('/');
  const shared = label === 'AGENTS.md' || label.startsWith('.agents/skills/');
  if (shared && PERSONAL_PATH.test(text)) errors.push(`${label}: personal environment path in shared instructions`);
  if (!document.endsWith('.md')) return;

  for (const { path, fragment } of fileLinks(text)) {
    if (isLocalOnlyLink(path)) {
      if (shared) errors.push(`${label}: file links must use repository-relative paths`);
      continue;
    }
    const target = path.length === 0 ? document : resolve(dirname(document), path);
    const targetPath = relative(root, target);
    if (shared && (targetPath === '..' || targetPath.startsWith(`..${sep}`) || win32.isAbsolute(targetPath))) {
      errors.push(`${label}: file link points outside the repository`);
      continue;
    }
    if (path.length > 0 && !existsSync(target)) {
      errors.push(`${label}: referenced path "${path}" does not exist`);
      continue;
    }
    if (fragment.length === 0) continue;
    if (!target.endsWith('.md')) {
      errors.push(`${label}: fragment "#${fragment}" on a non-Markdown target "${path}"`);
      continue;
    }
    if (!collectHeadingSlugs(target).has(fragment)) {
      const targetLabel = targetPath.split(sep).join('/');
      errors.push(`${label}: fragment "#${fragment}" matches no heading in "${targetLabel}"`);
    }
  }
}

/**
 * Check every Agent Skill under the given repository root.
 *
 * @param {string} root repository root
 * @returns {{errors: string[], counts: {skills: number}}}
 */
export function checkSkills(root) {
  const repositoryRoot = resolve(root);
  const files = discoverSkills(repositoryRoot);
  const errors = [];
  const names = new Map();
  const rootInstructions = join(repositoryRoot, 'AGENTS.md');
  if (existsSync(rootInstructions)) {
    checkInstructionReferences(repositoryRoot, rootInstructions, readFileSync(rootInstructions, 'utf8'), errors);
  }
  for (const file of files) {
    const label = relative(repositoryRoot, file).split(sep).join('/');
    const skillDirectory = dirname(file);
    const directoryName = basename(skillDirectory);
    const skillText = readFileSync(file, 'utf8');
    const parsed = parseFrontmatter(skillText);
    if (parsed.error !== undefined) {
      errors.push(`${label}: ${parsed.error}`);
      continue;
    }
    const name = parsed.fields.get('name');
    const description = parsed.fields.get('description');
    if (typeof name !== 'string' || name.length === 0) {
      errors.push(`${label}: frontmatter requires a non-empty "name"`);
    } else if (name.length > SKILL_NAME_MAX) {
      errors.push(`${label}: name is ${name.length} characters, above the ${SKILL_NAME_MAX} limit`);
    } else if (!SKILL_NAME_PATTERN.test(name)) {
      errors.push(`${label}: name "${name}" must be lowercase kebab-case`);
    } else if (name !== directoryName) {
      errors.push(`${label}: name "${name}" does not match its directory "${directoryName}"`);
    } else if (names.has(name)) {
      errors.push(`${label}: duplicate skill name "${name}" (also defined in ${names.get(name)})`);
    } else {
      names.set(name, label);
    }
    if (typeof description !== 'string' || description.trim().length === 0) {
      errors.push(`${label}: frontmatter requires a non-empty "description"`);
    } else if (description.length > SKILL_DESCRIPTION_MAX) {
      errors.push(`${label}: description is ${description.length} characters, above the ${SKILL_DESCRIPTION_MAX} limit`);
    } else if (/^[>|][+-]?$/u.test(description)) {
      errors.push(`${label}: description must be a single logical line, not a YAML block scalar`);
    }
    const headings = countH1(parsed.body);
    if (headings !== 1) errors.push(`${label}: expected exactly one H1 heading in the body, found ${headings}`);
    for (const document of documentFiles(skillDirectory)) {
      const text = document === file ? skillText : readFileSync(document, 'utf8');
      checkInstructionReferences(repositoryRoot, document, text, errors);
    }
  }
  return { errors, counts: { skills: files.length } };
}

function main() {
  const root = resolve(process.argv[2] ?? process.cwd());
  const { errors, counts } = checkSkills(root);
  console.log(`skills: ${counts.skills} files`);
  for (const error of errors) console.error(`- ${error}`);
  if (errors.length > 0) {
    console.error(`skills: ${errors.length} error(s)`);
    process.exit(1);
  }
  console.log('skills: ok');
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
