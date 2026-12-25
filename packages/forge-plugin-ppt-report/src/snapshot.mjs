/**
 * Read-only validation and loading of the bundled upstream skill snapshot.
 *
 * The build materializes the upstream archive under `upstream/` inside the
 * installed package. Nothing under `upstream/` is committed to this repository.
 * Admission is fail-closed: missing files, symlinks, unexpected cache/test
 * artefacts, invalid frontmatter, broken relative links, a missing vendored
 * runtime or a source-manifest drift all throw `PptReportSnapshotError`. The
 * upstream runtime fixtures under `tests/fixtures/` are preserved in place.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SOURCE_SCHEMA = 'heluo-ppt-report-upstream/1';
export const FONTTOOLS_VERSION = '4.66.1';
export const FONTTOOLS_PATH = 'scripts/fontTools';

export const DEFAULT_SKILL_DIR = fileURLToPath(new URL('../upstream', import.meta.url));
export const DEFAULT_SOURCE_MANIFEST = fileURLToPath(new URL('../source.json', import.meta.url));

export const PPT_REPORT_ERROR_CODES = Object.freeze({
  SNAPSHOT_MISSING: 'PPT_REPORT_SNAPSHOT_MISSING',
  SNAPSHOT_INVALID: 'PPT_REPORT_SNAPSHOT_INVALID',
  FRONTMATTER_INVALID: 'PPT_REPORT_FRONTMATTER_INVALID',
  BROKEN_LINK: 'PPT_REPORT_BROKEN_LINK',
  SOURCE_INVALID: 'PPT_REPORT_SOURCE_INVALID',
  VENDOR_INVALID: 'PPT_REPORT_VENDOR_INVALID',
});

export class PptReportSnapshotError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'PptReportSnapshotError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const SKILL_NAME_MAX = 64;
const DESCRIPTION_MAX = 1024;
const VERSION_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/u;
const SHA256_PATTERN = /^[0-9a-f]{64}$/u;
const ASSET_ID_PATTERN = /^[1-9][0-9]{0,19}$/u;

const REQUIRED_DIRS = Object.freeze([
  'agents',
  'assets',
  'assets/brand',
  'assets/icons',
  'assets/themes',
  'references',
  'scripts',
  'scripts/fontTools',
  'tests',
  'tests/fixtures',
]);

const REQUIRED_FILES = Object.freeze([
  'SKILL.md',
  'VERSION',
  'CHANGELOG.md',
  'AUTHORS',
  'requirements.txt',
  'agents/openai.yaml',
  'assets/brand/brand-profile.json',
  'assets/brand/manifest.json',
  'assets/icons/icons.json',
  'references/runtime.md',
  'references/quick.md',
  'references/brand-baseline.md',
  'references/storylines.md',
  'scripts/render_deck.py',
  'scripts/read_source.py',
  'scripts/read_ppt.py',
  'scripts/versions.py',
  'scripts/fontTools/__init__.py',
  'scripts/fontTools/LICENSE',
  'tests/fixtures/compatibility.json',
  'tests/fixtures/components.json',
  'tests/fixtures/data-display.json',
  'tests/fixtures/brand-pages.json',
]);

const FORBIDDEN_SEGMENTS = Object.freeze([
  '.git',
  '.venv',
  '__pycache__',
  'coverage',
  'node_modules',
  'test',
  'tests',
]);

function fail(code, message, details = undefined) {
  throw new PptReportSnapshotError(code, message, details);
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function toPosix(path) {
  return path.split(sep).join('/');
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
 * Parse the flat YAML frontmatter of the bundled SKILL.md. Flat scalars,
 * quoted values, folded/literal block scalars and one-level nested mappings are
 * supported; the skill itself only needs `name` and `description`.
 *
 * @param {string} text
 * @param {string} [label]
 * @returns {{frontmatter: Record<string, unknown>, body: string}}
 */
export function parseSkillFrontmatter(text, label = 'SKILL.md') {
  if (typeof text !== 'string') {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" content must be a string`);
  }
  const normalized = text.replace(/\r\n/gu, '\n');
  if (!normalized.startsWith('---\n')) {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" is missing YAML frontmatter`);
  }
  const lines = normalized.split('\n');
  const close = lines.indexOf('---', 1);
  if (close === -1) {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" frontmatter is not closed`);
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
        PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID,
        `skill "${label}" frontmatter line ${index + 2} is not a valid YAML key/value pair`,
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
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" frontmatter requires "name"`);
  }
  if (name.length > SKILL_NAME_MAX || !SKILL_NAME_PATTERN.test(name)) {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" has invalid frontmatter name "${name}"`);
  }
  const description = fields.description;
  if (typeof description !== 'string' || description.trim().length === 0) {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" frontmatter requires non-empty "description"`);
  }
  if (description.length > DESCRIPTION_MAX || /^[>|][+-]?$/u.test(description)) {
    fail(PPT_REPORT_ERROR_CODES.FRONTMATTER_INVALID, `skill "${label}" frontmatter description is invalid`);
  }

  const body = lines.slice(close + 1).join('\n').replace(/^\n+/u, '');
  return { frontmatter: Object.freeze(fields), body };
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
  return outside.join('\n').replace(/`[^`\n]+`/gu, '');
}

/**
 * Extract relative Markdown file links while ignoring fenced code, inline code,
 * URLs, anchors, absolute/tilde paths and template placeholders.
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

function listEntries(root, current = root) {
  const entries = [];
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    const stats = lstatSync(full);
    const rel = toPosix(relative(root, full));
    if (stats.isSymbolicLink()) {
      fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, `skill snapshot contains a forbidden symbolic link: ${rel}`);
    }
    // The upstream skill keeps runtime data in `tests/fixtures/`. Preserve
    // that exact tree, while every other test/coverage/cache path stays
    // forbidden.
    const parts = rel.split('/');
    const runtimeFixtures = rel === 'tests' || rel === 'tests/fixtures' || rel.startsWith('tests/fixtures/');
    const scrutinized = runtimeFixtures ? parts.slice(2) : parts;
    if (scrutinized.some((part) => FORBIDDEN_SEGMENTS.includes(part))) {
      fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, `skill snapshot contains forbidden entry: ${rel}`);
    }
    if (!stats.isDirectory() && !stats.isFile()) {
      fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, `skill snapshot contains a non-regular entry: ${rel}`);
    }
    if (stats.isFile() && (
      entry.name === '.DS_Store' || entry.name.endsWith('.pyc') || /\.test\.[cm]?js$/u.test(entry.name)
    )) {
      fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, `skill snapshot contains forbidden file: ${rel}`);
    }
    entries.push({ full, rel, stats, isDirectory: stats.isDirectory() });
    if (stats.isDirectory()) entries.push(...listEntries(root, full));
  }
  return entries;
}

function regularFiles(root) {
  return listEntries(root)
    .filter((entry) => !entry.isDirectory)
    .map((entry) => entry.rel)
    .sort();
}

/**
 * Deterministic summary of every regular file under the snapshot root.
 * The digest is recorded as `bundleSha256` in `source.json`.
 */
export function snapshotSummary(root = DEFAULT_SKILL_DIR) {
  const resolvedRoot = resolve(root);
  const entries = regularFiles(resolvedRoot).map((rel) => {
    const bytes = readFileSync(join(resolvedRoot, rel));
    return [rel, bytes.length, sha256Hex(bytes)];
  });
  return Object.freeze({
    files: entries.length,
    bytes: entries.reduce((sum, [, size]) => sum + size, 0),
    sha256: sha256Hex(Buffer.from(JSON.stringify(entries), 'utf8')),
  });
}

/** Compute the deterministic digest recorded as `bundleSha256` in source.json. */
export function snapshotDigest(root = DEFAULT_SKILL_DIR) {
  return snapshotSummary(root).sha256;
}

function validateRequiredLayout(root) {
  for (const dir of REQUIRED_DIRS) {
    const full = join(root, dir);
    if (!existsSync(full) || !lstatSync(full).isDirectory()) {
      fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, `skill snapshot is missing required directory ${dir}/`);
    }
  }
  for (const file of REQUIRED_FILES) {
    const full = join(root, file);
    if (!existsSync(full) || !lstatSync(full).isFile()) {
      fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, `skill snapshot is missing required file ${file}`);
    }
  }
}

function assertMarkdownLinks(root) {
  for (const rel of regularFiles(root).filter((path) => path.endsWith('.md'))) {
    const file = join(root, rel);
    const markdown = readFileSync(file, 'utf8');
    for (const target of extractRelativeMarkdownLinks(markdown)) {
      const resolved = resolve(dirname(file), target);
      const inside = relative(root, resolved);
      if (inside === '' || inside.startsWith('..') || isAbsolute(inside) || inside.split(sep).includes('..')) {
        fail(
          PPT_REPORT_ERROR_CODES.BROKEN_LINK,
          `skill document ${rel} links outside the skill root: "${target}"`,
        );
      }
      if (!existsSync(resolved) || lstatSync(resolved).isSymbolicLink()) {
        fail(
          PPT_REPORT_ERROR_CODES.BROKEN_LINK,
          `skill document ${rel} has missing relative target "${target}"`,
        );
      }
    }
  }
}

function validateVendoredRuntime(root) {
  const initPath = join(root, FONTTOOLS_PATH, '__init__.py');
  const licensePath = join(root, FONTTOOLS_PATH, 'LICENSE');
  const init = readFileSync(initPath, 'utf8');
  const license = readFileSync(licensePath, 'utf8');
  if (!init.includes(`version = __version__ = "${FONTTOOLS_VERSION}"`)) {
    fail(
      PPT_REPORT_ERROR_CODES.VENDOR_INVALID,
      `vendored fontTools must declare version ${FONTTOOLS_VERSION}`,
    );
  }
  if (!license.includes('MIT License') || !license.includes('Just van Rossum')) {
    fail(PPT_REPORT_ERROR_CODES.VENDOR_INVALID, 'vendored fontTools MIT license text is missing or damaged');
  }
}

function readJson(path, code, label) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    fail(code, `${label} is not valid JSON: ${error.message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(code, `${label} must be a JSON object`);
  }
  return parsed;
}

function validateSourceManifest(sourcePath, root, version, skillName) {
  if (!existsSync(sourcePath) || !lstatSync(sourcePath).isFile()) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, `skill source manifest does not exist: ${sourcePath}`);
  }
  const source = readJson(sourcePath, PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json');
  if (source.schema !== SOURCE_SCHEMA) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, `source.json schema must be ${SOURCE_SCHEMA}`);
  }
  if (source.source !== 'github-release-asset') {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json source must be github-release-asset');
  }
  if (typeof source.assetId !== 'string' || !ASSET_ID_PATTERN.test(source.assetId)) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json must record a valid GitHub release assetId');
  }
  if (source.version !== version) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, `source.json version must match VERSION (${version})`);
  }
  if (source.skillName !== skillName) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json skillName must match SKILL.md frontmatter');
  }
  if (typeof source.archiveSha256 !== 'string' || !SHA256_PATTERN.test(source.archiveSha256)) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json must record a 64-hex archiveSha256');
  }
  if (!Number.isSafeInteger(source.archiveBytes) || source.archiveBytes <= 0) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json must record a positive archiveBytes');
  }
  if (typeof source.bundleSha256 !== 'string' || !SHA256_PATTERN.test(source.bundleSha256)) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json must record a 64-hex bundleSha256');
  }
  const fontTools = source.fontTools;
  if (fontTools?.version !== FONTTOOLS_VERSION || fontTools?.license !== 'MIT' || fontTools?.path !== FONTTOOLS_PATH) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json fontTools provenance is incomplete');
  }
  if (!Array.isArray(source.adaptations) || source.adaptations.length === 0
    || source.adaptations.some((item) => typeof item !== 'string' || item.trim() === '')) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json must record non-empty adaptations');
  }

  const summary = snapshotSummary(root);
  if (summary.sha256 !== source.bundleSha256) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json bundleSha256 does not match the bundled skill snapshot');
  }
  if (source.bundledFiles !== summary.files || source.bundledBytes !== summary.bytes) {
    fail(PPT_REPORT_ERROR_CODES.SOURCE_INVALID, 'source.json bundled file count or byte size does not match the bundled skill snapshot');
  }
  return Object.freeze({ ...source, fontTools: Object.freeze({ ...fontTools }) });
}

/**
 * Validate the bundled skill snapshot and load its single SKILL.md.
 *
 * @param {string} [skillDir]
 * @param {{requireSourceManifest?: boolean, sourceManifestPath?: string}} [options]
 */
export function validateAndLoadPptReportSnapshot(
  skillDir = DEFAULT_SKILL_DIR,
  { requireSourceManifest = true, sourceManifestPath } = {},
) {
  const root = resolve(skillDir);
  if (!existsSync(root)) {
    fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_MISSING, `skill snapshot does not exist: ${root}`);
  }
  const rootStats = lstatSync(root);
  if (rootStats.isSymbolicLink() || !rootStats.isDirectory()) {
    fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, `skill snapshot root must be a real directory: ${root}`);
  }

  listEntries(root);
  validateRequiredLayout(root);
  validateVendoredRuntime(root);

  const version = readFileSync(join(root, 'VERSION'), 'utf8').trim();
  if (version === '' || version.length > 64 || !VERSION_PATTERN.test(version)) {
    fail(PPT_REPORT_ERROR_CODES.SNAPSHOT_INVALID, `skill VERSION is invalid: ${JSON.stringify(version)}`);
  }

  const skillFile = join(root, 'SKILL.md');
  const { frontmatter, body } = parseSkillFrontmatter(readFileSync(skillFile, 'utf8'), 'SKILL.md');
  assertMarkdownLinks(root);

  const source = requireSourceManifest
    ? validateSourceManifest(sourceManifestPath ?? join(dirname(root), 'source.json'), root, version, frontmatter.name)
    : null;

  return Object.freeze({
    root,
    version,
    source,
    skill: Object.freeze({
      name: frontmatter.name,
      description: frontmatter.description,
      whenToUse: typeof frontmatter.whenToUse === 'string' ? frontmatter.whenToUse : undefined,
      disableModelInvocation: frontmatter['disable-model-invocation'] === true
        || frontmatter['disable-model-invocation'] === 'true',
      dir: root,
      skillFile,
      body,
      frontmatter,
    }),
  });
}
