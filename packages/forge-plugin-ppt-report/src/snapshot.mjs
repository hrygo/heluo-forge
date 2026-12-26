/**
 * Read-only loader for the single bundled upstream skill.
 *
 * The employee-package build materializes the original `.skill` archive under
 * `upstream/`. Runtime only needs the DSH contract fields (`name`, `description`,
 * `version`) and the verbatim body; the rest of the upstream tree is served as-is
 * through `resourceBase`. Upstream-specific layouts are deliberately not pinned
 * here so upgrading only requires replacing the release asset.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SOURCE_SCHEMA = 'heluo-ppt-report-upstream/1';

export const DEFAULT_SKILL_DIR = fileURLToPath(new URL('../upstream', import.meta.url));

export const PPT_REPORT_ERROR_CODES = Object.freeze({
  SNAPSHOT_MISSING: 'PPT_REPORT_SNAPSHOT_MISSING',
  SNAPSHOT_INVALID: 'PPT_REPORT_SNAPSHOT_INVALID',
  FRONTMATTER_INVALID: 'PPT_REPORT_FRONTMATTER_INVALID',
});

export class PptReportSnapshotError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PptReportSnapshotError';
    this.code = code;
  }
}

const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

function fail(code, message) {
  throw new PptReportSnapshotError(code, message);
}

function lstatOrNull(path) {
  try {
    return lstatSync(path);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function isRegularFile(path) {
  const stats = lstatOrNull(path);
  return stats !== null && stats.isFile() && !stats.isSymbolicLink();
}

function unquoteScalar(value) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\([\\"ntr])/gu, (_, ch) => {
      if (ch === 'n') return '\n';
      if (ch === 't') return '\t';
      if (ch === 'r') return '\r';
      return ch;
    });
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/gu, "'");
  }
  return value;
}

function parseScalar(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return unquoteScalar(raw);
}

function parseBlockScalar(lines, startIndex, style) {
  const collected = [];
  let cursor = startIndex;
  let indent = null;
  while (cursor < lines.length) {
    const line = lines[cursor];
    if (line.trim() === '') {
      collected.push('');
      cursor += 1;
      continue;
    }
    const currentIndent = line.length - line.trimStart().length;
    if (currentIndent === 0) break;
    if (indent === null) indent = currentIndent;
    if (currentIndent < indent) break;
    collected.push(line.slice(indent));
    cursor += 1;
  }
  while (collected.at(-1) === '') collected.pop();
  const value = style.startsWith('>')
    ? collected.reduce((text, line) => {
      if (line === '') return `${text}\n`;
      if (text === '' || text.endsWith('\n')) return `${text}${line}`;
      return `${text} ${line}`;
    }, '')
    : collected.join('\n');
  return { value: value.trimEnd(), nextIndex: cursor };
}

/**
 * Parse the top-level YAML frontmatter fields needed by the DSH provider.
 * Nested mappings and unsupported YAML constructs are ignored rather than
 * interpreted; the upstream file itself remains byte-for-byte in the package.
 *
 * @param {string} text
 * @param {string} [label]
 * @returns {{frontmatter: Record<string, unknown>, body: string}}
 */
export function parseSkillFrontmatter(text, label = 'SKILL.md') {
  if (typeof text !== 'string') {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" content must be a string`);
  }
  const normalized = text.replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n');
  const lines = normalized.split('\n');
  if (lines[0]?.trim() !== '---') {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" is missing YAML frontmatter`);
  }
  const close = lines.findIndex((line, index) => index >= 1 && line.trim() === '---');
  if (close === -1) {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" frontmatter is not closed`);
  }

  const fields = {};
  let index = 1;
  while (index < close) {
    const line = lines[index];
    if (line.trim() === '' || line.trimStart().startsWith('#') || /^\s/u.test(line)) {
      index += 1;
      continue;
    }
    const match = /^([A-Za-z][A-Za-z0-9_-]*):[ \t]*(.*)$/u.exec(line);
    if (match === null) {
      fail(
        PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID,
        `skill "${label}" frontmatter line ${index + 1} is not a valid key/value pair`,
      );
    }
    const key = match[1];
    const rest = match[2].trim();
    if (/^[>|][+-]?$/u.test(rest)) {
      const parsed = parseBlockScalar(lines.slice(0, close), index + 1, rest);
      fields[key] = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (rest === '') {
      // Skip an indented nested mapping; the provider only consumes top-level fields.
      index += 1;
      while (index < close && (lines[index].trim() === '' || /^\s/u.test(lines[index]))) index += 1;
      continue;
    }
    fields[key] = parseScalar(rest);
    index += 1;
  }

  const name = fields.name;
  if (typeof name !== 'string' || name.length === 0 || name.length > 64 || !SKILL_NAME_PATTERN.test(name)) {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" has an invalid frontmatter name`);
  }
  const description = fields.description;
  if (typeof description !== 'string' || description.trim() === '') {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" requires a non-empty description`);
  }
  return {
    frontmatter: Object.freeze(fields),
    body: lines.slice(close + 1).join('\n').replace(/^\n+/u, ''),
  };
}

function readVersion(skillDir, { allowSourceFallback = true } = {}) {
  const versionPath = join(skillDir, 'VERSION');
  const versionStats = lstatOrNull(versionPath);
  if (versionStats !== null) {
    if (!versionStats.isFile() || versionStats.isSymbolicLink()) {
      fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, 'skill snapshot VERSION must be a regular file');
    }
    const value = readFileSync(versionPath, 'utf8').trim();
    if (value !== '' && value.length <= 64 && !/[\r\n]/u.test(value)) return value;
    fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, 'skill snapshot VERSION is empty or malformed');
  }
  if (allowSourceFallback) {
    const sourcePath = join(dirname(skillDir), 'source.json');
    if (isRegularFile(sourcePath)) {
      try {
        const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
        if (typeof source?.version === 'string' && source.version.trim() !== '') return source.version.trim();
      } catch {
        // The explicit error below is the stable refusal.
      }
    }
  }
  fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, 'skill snapshot has no readable VERSION');
}

/**
 * Validate the minimal DSH contract and load the single bundled SKILL.md.
 *
 * @param {string} [skillDir]
 * @param {{allowSourceFallback?: boolean}} [options]
 * @returns {{root: string, version: string, skill: Readonly<Record<string, unknown>>}}
 */
export function validateAndLoadPptReportSnapshot(skillDir = DEFAULT_SKILL_DIR, { allowSourceFallback = true } = {}) {
  const root = resolve(skillDir);
  const rootStats = lstatOrNull(root);
  if (rootStats === null) {
    fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_MISSING, `skill snapshot does not exist: ${root}`);
  }
  if (!rootStats.isDirectory() || rootStats.isSymbolicLink()) {
    fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, 'skill snapshot root must be a real directory');
  }
  const skillFile = join(root, 'SKILL.md');
  if (!isRegularFile(skillFile)) {
    fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, 'skill snapshot is missing a regular SKILL.md');
  }
  const version = readVersion(root, { allowSourceFallback });
  const { frontmatter, body } = parseSkillFrontmatter(readFileSync(skillFile, 'utf8'), 'SKILL.md');
  const whenToUse = typeof frontmatter['when-to-use'] === 'string'
    ? frontmatter['when-to-use']
    : (typeof frontmatter.whenToUse === 'string' ? frontmatter.whenToUse : undefined);
  return Object.freeze({
    root,
    version,
    skill: Object.freeze({
      name: frontmatter.name,
      description: frontmatter.description,
      whenToUse,
      disableModelInvocation: frontmatter['disable-model-invocation'] === true
        || frontmatter['disable-model-invocation'] === 'true',
      dir: root,
      skillFile,
      body,
      frontmatter,
    }),
  });
}
