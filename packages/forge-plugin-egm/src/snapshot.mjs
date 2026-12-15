/**
 * Read-only validation and loading of the bundled upstream EGM snapshot.
 *
 * The snapshot lives under `upstream/` (never committed into git; materialized at
 * employee-package build time from an immutable upstream commit archive).
 * Every admission rule is fail-closed: missing files, unexpected skill counts,
 * invalid frontmatter, broken relative links, symlinks, or license changes
 * throw `EgmSnapshotError`.
 */
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EGM_UPSTREAM_REPO = 'google/elephant-goldfish-model';
export const EGM_UPSTREAM_REF = 'main';
export const EGM_UPSTREAM_LICENSE = 'Apache-2.0';
export const EGM_EXPECTED_SKILL_COUNT = 9;
export const EGM_ROUTER_SKILL = 'egm';
export const EGM_SOURCE_SCHEMA = 'heluo-egm-upstream/1';

export const DEFAULT_SNAPSHOT_DIR = fileURLToPath(new URL('../upstream', import.meta.url));

export const EGM_ERROR_CODES = Object.freeze({
  SNAPSHOT_MISSING: 'EGM_SNAPSHOT_MISSING',
  SNAPSHOT_INVALID: 'EGM_SNAPSHOT_INVALID',
  SKILL_COUNT_INVALID: 'EGM_SKILL_COUNT_INVALID',
  ROUTER_MISSING: 'EGM_ROUTER_MISSING',
  FRONTMATTER_INVALID: 'EGM_FRONTMATTER_INVALID',
  BROKEN_LINK: 'EGM_BROKEN_LINK',
  LICENSE_INVALID: 'EGM_LICENSE_INVALID',
  SOURCE_INVALID: 'EGM_SOURCE_INVALID',
});

export class EgmSnapshotError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'EgmSnapshotError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SKILL_NAME_MAX = 64;
const COMMIT_SHA_PATTERN = /^[0-9a-f]{40}$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const REQUIRED_SNAPSHOT_DIRS = Object.freeze(['skills', 'agents', 'resources', 'docs']);
const REQUIRED_SNAPSHOT_FILES = Object.freeze(['LICENSE', 'plugin.json']);

function fail(code, message, details) {
  throw new EgmSnapshotError(code, message, details);
}

function unquoteScalar(value) {
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function parseYamlScalar(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return unquoteScalar(raw);
}

function parseBlockScalar(lines, startIndex, style) {
  const folded = style.startsWith('>');
  const chompStrip = style.endsWith('-');
  const chompKeep = style.endsWith('+');
  const collected = [];
  let blockIndent = null;
  let cursor = startIndex;

  while (cursor < lines.length) {
    const line = lines[cursor];
    if (line.trim() === '') {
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
    for (let i = 0; i < collected.length; i += 1) {
      const current = collected[i];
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

  if (chompKeep && trailingNewlines > 0) {
    value += '\n'.repeat(trailingNewlines + 1);
  } else if (!chompStrip && collected.length > 0) {
    // Default clip chomping keeps a single trailing newline when non-empty; trim for clean single-line/summary use.
    value = value.trimEnd();
  }
  return { value: value.trim(), nextIndex: cursor };
}

function parseNestedMapping(lines, startIndex) {
  const mapping = {};
  let childIndent = null;
  let cursor = startIndex;
  while (cursor < lines.length) {
    const line = lines[cursor];
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      cursor += 1;
      continue;
    }
    const indent = line.length - line.trimStart().length;
    if (indent === 0) break;
    if (childIndent === null) childIndent = indent;
    if (indent < childIndent) break;
    const match = /^\s*([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/u.exec(line);
    if (match === null) break;
    mapping[match[1]] = parseYamlScalar(match[2].trim());
    cursor += 1;
  }
  return { value: Object.freeze(mapping), nextIndex: cursor };
}

/**
 * Parse YAML frontmatter from an EGM SKILL.md document.
 *
 * Supports flat scalars, quoted values, folded/literal block scalars (`>`, `>-`,
 * `|`, `|-` as used in upstream `egm-review` et al.), and one-level nested mappings
 * such as `metadata:\n  logo: assets/icon.svg`.
 *
 * @param {string} text
 * @param {string} skillDirName
 * @returns {{frontmatter: Record<string, unknown>, body: string}}
 */
export function parseSkillFrontmatter(text, skillDirName) {
  if (typeof text !== 'string') {
    fail(EGM_ERROR_CODES.FRONTMATTER_INVALID, `skill "${skillDirName}" content must be a string`);
  }
  const normalized = text.replace(/\r\n/gu, '\n');
  if (!normalized.startsWith('---\n')) {
    fail(EGM_ERROR_CODES.FRONTMATTER_INVALID, `skill "${skillDirName}" is missing YAML frontmatter`);
  }
  const lines = normalized.split('\n');
  const close = lines.indexOf('---', 1);
  if (close === -1) {
    fail(EGM_ERROR_CODES.FRONTMATTER_INVALID, `skill "${skillDirName}" frontmatter opening "---" is not closed`);
  }

  const frontLines = lines.slice(1, close);
  const fields = {};
  let index = 0;
  while (index < frontLines.length) {
    const line = frontLines[index];
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      index += 1;
      continue;
    }
    const match = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/u.exec(line);
    if (match === null) {
      fail(
        EGM_ERROR_CODES.FRONTMATTER_INVALID,
        `skill "${skillDirName}" frontmatter line ${index + 2} is not a valid YAML key/value pair`,
      );
    }
    const key = match[1];
    const rest = match[2].trim();
    if (/^[>|][+-]?$/u.test(rest)) {
      const parsed = parseBlockScalar(frontLines, index + 1, rest);
      fields[key] = parsed.value;
      index = parsed.nextIndex;
    } else if (rest === '') {
      const parsed = parseNestedMapping(frontLines, index + 1);
      fields[key] = parsed.value;
      index = parsed.nextIndex;
    } else {
      fields[key] = parseYamlScalar(rest);
      index += 1;
    }
  }

  const name = fields.name;
  if (typeof name !== 'string' || name.length === 0) {
    fail(EGM_ERROR_CODES.FRONTMATTER_INVALID, `skill "${skillDirName}" frontmatter requires "name"`);
  }
  if (name.length > SKILL_NAME_MAX || !SKILL_NAME_PATTERN.test(name)) {
    fail(EGM_ERROR_CODES.FRONTMATTER_INVALID, `skill "${skillDirName}" has invalid frontmatter name "${name}"`);
  }
  if (name !== skillDirName) {
    fail(
      EGM_ERROR_CODES.FRONTMATTER_INVALID,
      `skill "${skillDirName}" frontmatter name "${name}" does not match directory`,
    );
  }
  const description = fields.description;
  if (typeof description !== 'string' || description.trim().length === 0) {
    fail(EGM_ERROR_CODES.FRONTMATTER_INVALID, `skill "${skillDirName}" frontmatter requires non-empty "description"`);
  }
  if (fields.license !== undefined && fields.license !== EGM_UPSTREAM_LICENSE) {
    fail(
      EGM_ERROR_CODES.LICENSE_INVALID,
      `skill "${skillDirName}" declared license "${String(fields.license)}", expected ${EGM_UPSTREAM_LICENSE}`,
    );
  }

  const body = lines.slice(close + 1).join('\n').replace(/^\n+/u, '');
  return {
    frontmatter: Object.freeze(fields),
    body,
  };
}

function stripCodeBlocksAndInlineCode(markdown) {
  const lines = markdown.replace(/\r\n/gu, '\n').split('\n');
  const outside = [];
  let fence = null;
  for (const line of lines) {
    const marker = /^\s*(`{3,}|~{3,})/u.exec(line);
    if (marker !== null) {
      const char = marker[1][0];
      if (fence === null) fence = char;
      else if (fence === char) fence = null;
      outside.push('');
      continue;
    }
    if (fence === null) outside.push(line);
  }
  // Remove inline code spans while keeping line structure readable.
  return outside.join('\n').replace(/`[^`\n]+`/gu, '');
}

/**
 * Extract relative file link targets from a Markdown document, ignoring fenced
 * code blocks, inline code spans, URLs, anchors, absolute paths, and template
 * placeholders.
 *
 * @param {string} markdown
 * @returns {string[]}
 */
export function extractRelativeMarkdownLinks(markdown) {
  const prose = stripCodeBlocksAndInlineCode(markdown);
  const targets = [];
  const pattern = /!?\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/gu;
  for (const match of prose.matchAll(pattern)) {
    let target = match[1];
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    const [pathPart] = target.split('#');
    if (!pathPart) continue;
    if (/^[a-z][a-z0-9+.-]*:/iu.test(pathPart)) continue;
    if (pathPart.startsWith('/') || pathPart.startsWith('~') || pathPart.startsWith('$')) continue;
    if (/[[\]{}<>]/u.test(pathPart)) continue;
    targets.push(pathPart);
  }
  return targets;
}

function assertNoSymlinks(rootDir, currentDir = rootDir) {
  for (const entry of readdirSync(currentDir, { withFileTypes: true })) {
    const full = join(currentDir, entry.name);
    const stats = lstatSync(full);
    if (stats.isSymbolicLink()) {
      fail(EGM_ERROR_CODES.SNAPSHOT_INVALID, `snapshot contains forbidden symbolic link: ${relative(rootDir, full)}`);
    }
    if (stats.isDirectory()) {
      assertNoSymlinks(rootDir, full);
    } else if (!stats.isFile()) {
      fail(EGM_ERROR_CODES.SNAPSHOT_INVALID, `snapshot contains non-regular entry: ${relative(rootDir, full)}`);
    }
  }
}

function readJsonFile(filePath, code, label) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (error) {
    fail(code, `${label} is not valid JSON: ${error.message}`);
  }
}

function validateLicenseAndPlugin(root) {
  for (const file of REQUIRED_SNAPSHOT_FILES) {
    const full = join(root, file);
    if (!existsSync(full) || !lstatSync(full).isFile()) {
      fail(EGM_ERROR_CODES.SNAPSHOT_INVALID, `snapshot is missing required file ${file}`);
    }
  }
  const licenseText = readFileSync(join(root, 'LICENSE'), 'utf8');
  if (!licenseText.includes('Apache License') || !licenseText.includes('Version 2.0')) {
    fail(EGM_ERROR_CODES.LICENSE_INVALID, 'upstream LICENSE must be Apache License Version 2.0');
  }
  const plugin = readJsonFile(join(root, 'plugin.json'), EGM_ERROR_CODES.SNAPSHOT_INVALID, 'plugin.json');
  if (plugin === null || typeof plugin !== 'object' || Array.isArray(plugin)) {
    fail(EGM_ERROR_CODES.SNAPSHOT_INVALID, 'plugin.json must be an object');
  }
  if (plugin.license !== EGM_UPSTREAM_LICENSE) {
    fail(
      EGM_ERROR_CODES.LICENSE_INVALID,
      `upstream plugin.json license must be ${EGM_UPSTREAM_LICENSE}, got ${JSON.stringify(plugin.license)}`,
    );
  }
  if (typeof plugin.version !== 'string' || plugin.version.trim() === '') {
    fail(EGM_ERROR_CODES.SNAPSHOT_INVALID, 'upstream plugin.json must declare a non-empty version');
  }
  return Object.freeze({ ...plugin });
}

function validateSourceManifest(root, { plugin, skillNames }) {
  const sourcePath = join(root, 'source.json');
  if (!existsSync(sourcePath) || !lstatSync(sourcePath).isFile()) {
    fail(EGM_ERROR_CODES.SOURCE_INVALID, 'snapshot is missing upstream provenance manifest source.json');
  }
  const source = readJsonFile(sourcePath, EGM_ERROR_CODES.SOURCE_INVALID, 'source.json');
  if (source?.schema !== EGM_SOURCE_SCHEMA) {
    fail(EGM_ERROR_CODES.SOURCE_INVALID, `source.json schema must be ${EGM_SOURCE_SCHEMA}`);
  }
  if (source.repository !== EGM_UPSTREAM_REPO) {
    fail(EGM_ERROR_CODES.SOURCE_INVALID, `source.json repository must be ${EGM_UPSTREAM_REPO}`);
  }
  if (typeof source.ref !== 'string' || source.ref.trim() === '') {
    fail(EGM_ERROR_CODES.SOURCE_INVALID, 'source.json must record upstream ref');
  }
  if (typeof source.commit !== 'string' || !COMMIT_SHA_PATTERN.test(source.commit)) {
    fail(EGM_ERROR_CODES.SOURCE_INVALID, 'source.json must record a 40-hex upstream commit SHA');
  }
  if (typeof source.version !== 'string' || source.version.trim() === '') {
    fail(EGM_ERROR_CODES.SOURCE_INVALID, 'source.json must record upstream plugin version');
  }
  if (typeof source.archiveSha256 !== 'string' || !SHA256_PATTERN.test(source.archiveSha256)) {
    fail(EGM_ERROR_CODES.SOURCE_INVALID, 'source.json must record a 64-hex archiveSha256');
  }
  if (source.license !== EGM_UPSTREAM_LICENSE) {
    fail(EGM_ERROR_CODES.LICENSE_INVALID, `source.json license must be ${EGM_UPSTREAM_LICENSE}`);
  }
  if (source.ref !== EGM_UPSTREAM_REF) {
    fail(EGM_ERROR_CODES.SOURCE_INVALID, `source.json ref must be ${EGM_UPSTREAM_REF}`);
  }
  if (source.version !== plugin.version) {
    fail(EGM_ERROR_CODES.SOURCE_INVALID, `source.json version ${JSON.stringify(source.version)} does not match plugin.json version ${JSON.stringify(plugin.version)}`);
  }
  if (!Array.isArray(source.skills) || source.skills.some((name) => typeof name !== 'string')
    || new Set(source.skills).size !== source.skills.length
    || JSON.stringify([...source.skills].sort()) !== JSON.stringify([...skillNames].sort())) {
    fail(EGM_ERROR_CODES.SOURCE_INVALID, 'source.json skills must list exactly the snapshot skill names');
  }
  return Object.freeze({ ...source });
}

function validateSnapshotDirectories(root) {
  for (const dirName of REQUIRED_SNAPSHOT_DIRS) {
    const dir = join(root, dirName);
    if (!existsSync(dir) || !lstatSync(dir).isDirectory()) {
      fail(EGM_ERROR_CODES.SNAPSHOT_INVALID, `snapshot is missing required directory ${dirName}/`);
    }
    if (readdirSync(dir).length === 0) {
      fail(EGM_ERROR_CODES.SNAPSHOT_INVALID, `snapshot directory ${dirName}/ must not be empty`);
    }
  }
}

function assertRelativeTargetExists(snapshotRoot, skillFile, target) {
  if (isAbsolute(target)) {
    fail(EGM_ERROR_CODES.BROKEN_LINK, `skill "${skillFile}" has absolute target "${target}"`);
  }
  const resolved = resolve(dirname(skillFile), target);
  const rel = relative(snapshotRoot, resolved);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) {
    fail(
      EGM_ERROR_CODES.BROKEN_LINK,
      `skill "${relative(snapshotRoot, skillFile)}" links outside snapshot root: "${target}"`,
    );
  }
  if (!existsSync(resolved) || !lstatSync(resolved).isFile()) {
    fail(
      EGM_ERROR_CODES.BROKEN_LINK,
      `skill "${relative(snapshotRoot, skillFile)}" has missing relative target "${target}"`,
    );
  }
}

/**
 * Validate an extracted EGM snapshot directory and load all 9 skills.
 *
 * @param {string} [snapshotRoot]
 * @param {{requireSourceManifest?: boolean}} [options]
 */
export function validateAndLoadEgmSnapshot(snapshotRoot = DEFAULT_SNAPSHOT_DIR, { requireSourceManifest = true } = {}) {
  const root = resolve(snapshotRoot);
  if (!existsSync(root)) {
    fail(EGM_ERROR_CODES.SNAPSHOT_MISSING, `EGM upstream snapshot directory does not exist: ${root}`);
  }
  const rootStats = lstatSync(root);
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
    fail(EGM_ERROR_CODES.SNAPSHOT_INVALID, `EGM snapshot root must be a real directory: ${root}`);
  }

  assertNoSymlinks(root);
  validateSnapshotDirectories(root);
  const plugin = validateLicenseAndPlugin(root);

  const skillsRoot = join(root, 'skills');
  const skillDirs = readdirSync(skillsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const skills = [];
  for (const dirName of skillDirs) {
    const skillDir = join(skillsRoot, dirName);
    const skillFile = join(skillDir, 'SKILL.md');
    if (!existsSync(skillFile) || !lstatSync(skillFile).isFile()) {
      fail(EGM_ERROR_CODES.SNAPSHOT_INVALID, `skills/${dirName} is missing SKILL.md`);
    }
    const rawText = readFileSync(skillFile, 'utf8');
    const { frontmatter, body } = parseSkillFrontmatter(rawText, dirName);
    for (const target of extractRelativeMarkdownLinks(body)) {
      assertRelativeTargetExists(root, skillFile, target);
    }
    skills.push(Object.freeze({
      name: frontmatter.name,
      description: frontmatter.description,
      whenToUse: typeof frontmatter.whenToUse === 'string' ? frontmatter.whenToUse : undefined,
      dir: skillDir,
      skillFile,
      body,
      frontmatter,
    }));
  }

  if (skills.length !== EGM_EXPECTED_SKILL_COUNT) {
    fail(
      EGM_ERROR_CODES.SKILL_COUNT_INVALID,
      `expected ${EGM_EXPECTED_SKILL_COUNT} top-level EGM skills, found ${skills.length} (${skills.map((s) => s.name).join(', ')})`,
    );
  }
  if (!skills.some((skill) => skill.name === EGM_ROUTER_SKILL)) {
    fail(EGM_ERROR_CODES.ROUTER_MISSING, `EGM snapshot is missing required router skill "${EGM_ROUTER_SKILL}"`);
  }

  const source = requireSourceManifest
    ? validateSourceManifest(root, { plugin, skillNames: skills.map((skill) => skill.name) })
    : null;

  return Object.freeze({
    root,
    plugin,
    source,
    skills: Object.freeze(skills),
  });
}
