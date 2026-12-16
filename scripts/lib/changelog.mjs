import { createHash } from 'node:crypto';

/**
 * Keep a Changelog 2.0.0 parser, validator, promoter, and Release Notes bridge.
 *
 * Single source of truth for `CHANGELOG.md` and GitHub Release notes:
 *   - Follows Keep a Changelog 2.0.0 (https://keepachangelog.com/en/2.0.0/)
 *     and Semantic Versioning 2.0.0 (https://semver.org/spec/v2.0.0.html).
 *   - Zero external dependencies so every CI runner and offline environment
 *     validates and extracts release notes identically.
 */

export const KEEP_A_CHANGELOG_URL = 'https://keepachangelog.com/en/2.0.0/';
export const SEMVER_URL = 'https://semver.org/spec/v2.0.0.html';
export const DEFAULT_REPO_URL = 'https://github.com/hrygo/heluo-forge';

export const CANONICAL_CATEGORIES = Object.freeze([
  'Added',
  'Changed',
  'Deprecated',
  'Removed',
  'Fixed',
  'Security',
]);

export const DEFAULT_FRAGMENTS_DIR = 'changelog.d';
export const RELEASE_LABEL = 'release';
export const NO_CHANGELOG_LABEL = 'no-changelog';
export const AUTO_EXEMPT_AUTHORS = new Set(['dependabot[bot]', 'app/dependabot']);
export const FRAGMENT_IGNORED_FILES = new Set(['README.md', '.gitkeep']);
export const FRAGMENT_TYPE_TO_CATEGORY = Object.freeze({
  added: 'Added',
  changed: 'Changed',
  deprecated: 'Deprecated',
  removed: 'Removed',
  fixed: 'Fixed',
  security: 'Security',
});

const CATEGORY_SET = new Set(CANONICAL_CATEGORIES);
const VERSION_HEADING = /^## \[(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\]\s*-\s*(\d{4}-\d{2}-\d{2})(?:\s+(\[YANKED\]))?\s*$/u;
const UNRELEASED_HEADING = /^## \[Unreleased\]\s*$/u;
const REF_LINK = /^\[([^\]]+)\]:\s*(\S+)\s*$/u;
const SEMVER_CORE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/u;
const CONVENTIONAL_SUBJECT = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/u;
const FRAGMENT_FILENAME = /^([a-z0-9]+(?:-[a-z0-9]+)*)\.(added|changed|deprecated|removed|fixed|security)\.md$/u;
const FRAGMENT_TOKEN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const MERGE_CONFLICT_MARKER = /^(?:<{7}(?:\s|$)|={7}$|>{7}(?:\s|$))/u;

export class ChangelogError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'ChangelogError';
    this.code = code;
    this.details = details;
  }
}

export function normalizeVersion(tagOrVersion) {
  if (typeof tagOrVersion !== 'string') return null;
  const trimmed = tagOrVersion.trim().replace(/^v/u, '');
  return SEMVER_CORE.test(trimmed) ? trimmed : null;
}

export function isRealIsoDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Compare two SemVer strings per SemVer 2.0.0 §11: returns >0 if left > right, <0 if left < right, 0 if equal. */
export function compareSemver(left, right) {
  const a = SEMVER_CORE.exec(left);
  const b = SEMVER_CORE.exec(right);
  if (!a || !b) return 0;
  for (let index = 1; index <= 3; index += 1) {
    const diff = Number(a[index]) - Number(b[index]);
    if (diff !== 0) return diff;
  }
  const preA = a[4];
  const preB = b[4];
  if (preA === undefined && preB === undefined) return 0;
  if (preA === undefined) return 1;
  if (preB === undefined) return -1;
  const partsA = preA.split('.');
  const partsB = preB.split('.');
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= partsA.length) return -1;
    if (i >= partsB.length) return 1;
    const idA = partsA[i];
    const idB = partsB[i];
    if (idA === idB) continue;
    const numA = /^\d+$/u.test(idA);
    const numB = /^\d+$/u.test(idB);
    if (numA && numB) return Number(idA) < Number(idB) ? -1 : 1;
    if (numA) return -1;
    if (numB) return 1;
    return idA < idB ? -1 : 1;
  }
  return 0;
}

/** Strip trailing reference-link definitions from a section's body lines. */
function trimLinkFooter(lines) {
  const result = [...lines];
  while (result.length > 0 && result[result.length - 1].trim() === '') result.pop();
  while (result.length > 0 && REF_LINK.test(result[result.length - 1])) result.pop();
  while (result.length > 0 && result[result.length - 1].trim() === '') result.pop();
  return result;
}

function updateFenceState(line, activeFence) {
  const match = /^\s*(`{3,}|~{3,})/u.exec(line);
  if (!match) return { toggled: false, fence: activeFence };
  const marker = match[1];
  if (activeFence === null) return { toggled: true, fence: { char: marker[0], length: marker.length } };
  if (marker[0] === activeFence.char && marker.length >= activeFence.length && /^\s*$/u.test(line.slice(match[0].length))) {
    return { toggled: true, fence: null };
  }
  return { toggled: false, fence: activeFence };
}

function parseCategories(bodyLines) {
  const categories = [];
  let current = null;
  let fence = null;
  for (const line of bodyLines) {
    const next = updateFenceState(line, fence);
    fence = next.fence;
    if (next.toggled) {
      if (current) current.lines.push(line);
      continue;
    }
    if (fence === null) {
      const heading = /^###\s+(.+?)\s*$/u.exec(line);
      if (heading) {
        current = { name: heading[1], lines: [] };
        categories.push(current);
        continue;
      }
    }
    if (current) current.lines.push(line);
  }
  return categories.map((category) => ({
    name: category.name,
    body: category.lines.join('\n').trim(),
  }));
}

/** Return the intro paragraphs before the first category heading, outside fenced code blocks. */
function parseSectionIntro(bodyLines) {
  let fence = null;
  let beforeCategories = null;
  for (let index = 0; index < bodyLines.length; index += 1) {
    const line = bodyLines[index];
    const next = updateFenceState(line, fence);
    fence = next.fence;
    if (next.toggled) continue;
    if (fence === null && /^###\s+/u.test(line)) {
      beforeCategories = bodyLines.slice(0, index).join('\n').trim();
      break;
    }
  }
  const intro = beforeCategories ?? bodyLines.join('\n').trim();
  const paragraphs = intro === '' ? [] : intro.split(/\n\s*\n/u).map((p) => p.trim()).filter(Boolean);
  return { summary: paragraphs[0] ?? '', extraParagraphs: paragraphs.slice(1) };
}

/**
 * Parse a Keep a Changelog Markdown document.
 */
export function parseChangelog(text) {
  const normalized = String(text ?? '').replace(/\r\n/gu, '\n');
  const lines = normalized.split('\n');
  const links = new Map();
  const h1Lines = [];
  const sections = [];

  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const next = updateFenceState(line, fence);
    fence = next.fence;
    if (next.toggled || fence !== null) continue;
    if (/^#\s+/u.test(line)) {
      h1Lines.push({ line: index + 1, text: line });
    } else if (/^##\s+/u.test(line)) {
      sections.push({ line: index + 1, index, heading: line });
    } else {
      const ref = REF_LINK.exec(line);
      if (ref) links.set(ref[1], ref[2]);
    }
  }

  const preambleEnd = sections.length > 0 ? sections[0].index : lines.length;
  const preamble = lines.slice(0, preambleEnd).join('\n').trim();

  let unreleased = null;
  const versions = [];
  const otherSections = [];

  for (let i = 0; i < sections.length; i += 1) {
    const start = sections[i].index;
    const end = i + 1 < sections.length ? sections[i + 1].index : lines.length;
    const rawBodyLines = lines.slice(start + 1, end);
    const bodyLines = i + 1 === sections.length ? trimLinkFooter(rawBodyLines) : rawBodyLines;
    const body = bodyLines.join('\n').trim();
    const heading = sections[i].heading;

    if (UNRELEASED_HEADING.test(heading)) {
      const { summary, extraParagraphs } = parseSectionIntro(bodyLines);
      unreleased = {
        line: sections[i].line,
        heading,
        body,
        summary,
        extraParagraphs,
        categories: parseCategories(bodyLines),
      };
      continue;
    }

    const versionMatch = VERSION_HEADING.exec(heading);
    if (versionMatch) {
      const { summary, extraParagraphs } = parseSectionIntro(bodyLines);
      versions.push({
        line: sections[i].line,
        heading,
        version: versionMatch[1],
        date: versionMatch[2],
        yanked: Boolean(versionMatch[3]),
        body,
        summary,
        extraParagraphs,
        categories: parseCategories(bodyLines),
      });
      continue;
    }

    otherSections.push({
      line: sections[i].line,
      heading,
      body,
    });
  }

  return {
    h1Lines,
    preamble,
    unreleased,
    versions,
    otherSections,
    links,
    lines,
  };
}

/**
 * Validate `CHANGELOG.md` against Keep a Changelog 2.0.0 rules.
 */
export function validateChangelog(text, { requireVersion = true } = {}) {
  const errors = [];
  const parsed = parseChangelog(text);

  if (parsed.h1Lines.length !== 1) {
    errors.push(`CHANGELOG.md: expected exactly one H1 heading, found ${parsed.h1Lines.length}`);
  } else if (!/^#\s+Changelog\b/iu.test(parsed.h1Lines[0].text)) {
    errors.push(`CHANGELOG.md:${parsed.h1Lines[0].line}: H1 heading must start with "# Changelog"`);
  }

  if (!parsed.preamble.includes('keepachangelog.com/en/2.0.0/')) {
    errors.push(`CHANGELOG.md: preamble must reference Keep a Changelog 2.0.0 (${KEEP_A_CHANGELOG_URL})`);
  }

  if (parsed.unreleased === null) {
    errors.push('CHANGELOG.md: missing "## [Unreleased]" section');
  } else if (parsed.versions.length > 0 && parsed.unreleased.line > parsed.versions[0].line) {
    errors.push('CHANGELOG.md: "## [Unreleased]" must appear before all released version sections');
  }

  if (requireVersion && parsed.versions.length === 0) {
    errors.push('CHANGELOG.md: must contain at least one released version section');
  }

  const seenVersions = new Set();
  for (let i = 0; i < parsed.versions.length; i += 1) {
    const entry = parsed.versions[i];
    if (seenVersions.has(entry.version)) {
      errors.push(`CHANGELOG.md:${entry.line}: duplicate version [${entry.version}]`);
    }
    seenVersions.add(entry.version);

    if (!isRealIsoDate(entry.date)) {
      errors.push(`CHANGELOG.md:${entry.line}: invalid ISO date "${entry.date}" for [${entry.version}]`);
    }

    if (i > 0) {
      const previous = parsed.versions[i - 1];
      if (compareSemver(previous.version, entry.version) <= 0) {
        errors.push(
          `CHANGELOG.md:${entry.line}: versions must be in strictly descending order ([${previous.version}] before [${entry.version}])`,
        );
      }
    }

    if (entry.body === '') {
      errors.push(`CHANGELOG.md:${entry.line}: version [${entry.version}] has an empty body`);
    }

    validateSectionSummary(entry, `[${entry.version}]`, entry.line, errors);
    validateCategories(entry.categories, `[${entry.version}]`, entry.line, errors);
    if (entry.categories.length === 0) {
      errors.push(
        `CHANGELOG.md:${entry.line}: version [${entry.version}] must contain at least one detailed category`,
      );
    }

    const refUrl = parsed.links.get(entry.version);
    if (!refUrl) {
      errors.push(`CHANGELOG.md: missing bottom reference link [${entry.version}]: <url>`);
    } else if (!/^https?:\/\//u.test(refUrl)) {
      errors.push(`CHANGELOG.md: reference link [${entry.version}] must be an http(s) URL`);
    }
  }

  if (parsed.unreleased !== null) {
    if (parsed.unreleased.body !== '') {
      validateSectionSummary(parsed.unreleased, '[Unreleased]', parsed.unreleased.line, errors);
    }
    validateCategories(parsed.unreleased.categories, '[Unreleased]', parsed.unreleased.line, errors);
    const unreleasedLink = parsed.links.get('Unreleased');
    if (!unreleasedLink) {
      errors.push('CHANGELOG.md: missing bottom reference link [Unreleased]: <url>');
    } else if (!/^https?:\/\//u.test(unreleasedLink)) {
      errors.push('CHANGELOG.md: reference link [Unreleased] must be an http(s) URL');
    }
  }

  parsed.lines.forEach((line, index) => {
    if (line !== line.trimEnd()) {
      errors.push(`CHANGELOG.md:${index + 1}: trailing whitespace`);
    }
  });

  return { ok: errors.length === 0, errors, parsed };
}

function validateSectionSummary(section, label, sectionLine, errors) {
  const { summary, extraParagraphs = [] } = section;
  if (summary === '') {
    errors.push(`CHANGELOG.md:${sectionLine}: ${label} must start with a user-facing value summary paragraph`);
    return;
  }

  if (/^(?:#{1,6}\s|>|```|~~~|[-*+]\s|\d+[.)]\s)/mu.test(summary)) {
    errors.push(
      `CHANGELOG.md:${sectionLine}: ${label} summary must be plain prose, not a heading, quote, code block, or list`,
    );
  }
  if (extraParagraphs.some((paragraph) => !/^>/u.test(paragraph))) {
    errors.push(`CHANGELOG.md:${sectionLine}: ${label} summary must be exactly one paragraph`);
  }
  const visibleLength = summary.replace(/[\s`*_[\]()>#-]/gu, '').length;
  if (visibleLength < 12) {
    errors.push(`CHANGELOG.md:${sectionLine}: ${label} summary is too short to explain user value`);
  }
}

function validateCategories(categories, label, sectionLine, errors) {
  const seen = new Set();
  for (const category of categories) {
    if (!CATEGORY_SET.has(category.name)) {
      errors.push(
        `CHANGELOG.md:${sectionLine}: ${label} uses non-standard category "### ${category.name}" (allowed: ${CANONICAL_CATEGORIES.join(', ')})`,
      );
    }
    if (seen.has(category.name)) {
      errors.push(`CHANGELOG.md:${sectionLine}: ${label} has duplicate category "### ${category.name}"`);
    }
    seen.add(category.name);
    if (category.body === '') {
      errors.push(`CHANGELOG.md:${sectionLine}: ${label} has empty category "### ${category.name}"`);
    }
  }
}

/**
 * Extract the release notes section for `tag` (e.g. `v1.2.3` or `1.2.3`).
 */
export function extractReleaseNotes(text, tag) {
  const version = normalizeVersion(tag);
  if (version === null) {
    throw new ChangelogError('TAG_INVALID', `invalid release tag or version: ${String(tag)}`);
  }
  const parsed = parseChangelog(text);
  const match = parsed.versions.find((entry) => entry.version === version);
  if (!match) {
    return { found: false, tag: `v${version}`, version, date: null, yanked: false, body: '', compareUrl: null };
  }
  return {
    found: true,
    tag: `v${version}`,
    version: match.version,
    date: match.date,
    yanked: match.yanked,
    body: match.body,
    compareUrl: parsed.links.get(match.version) ?? null,
  };
}

/** One line-ending rule for both the CHANGELOG section and the GitHub Release body. */
export function canonicalizeReleaseBody(text) {
  return String(text ?? '').replace(/\r\n?/gu, '\n').replace(/^\n+|\n+$/gu, '');
}

export function releaseBodySha256(text) {
  return createHash('sha256').update(canonicalizeReleaseBody(text), 'utf8').digest('hex');
}

/**
 * Strict source of truth for a draft Release body: exactly one released
 * CHANGELOG section, with no wrapper, generated provenance, or commit fallback.
 */
export function releaseNoteForTag(text, tag) {
  const checked = validateChangelog(text);
  if (!checked.ok) {
    throw new ChangelogError('CHANGELOG_INVALID', `CHANGELOG.md failed validation:\n- ${checked.errors.join('\n- ')}`);
  }
  const extracted = extractReleaseNotes(text, tag);
  if (!extracted.found) {
    throw new ChangelogError(
      'CHANGELOG_VERSION_MISSING',
      `CHANGELOG.md has no released section for ${extracted.tag}; draft Release generation never falls back to commits`,
    );
  }
  const body = canonicalizeReleaseBody(extracted.body);
  if (body === '') {
    throw new ChangelogError('CHANGELOG_VERSION_EMPTY', `CHANGELOG.md [${extracted.version}] is empty`);
  }
  return {
    tag: extracted.tag,
    version: extracted.version,
    date: extracted.date,
    yanked: extracted.yanked,
    body,
    bodySha256: releaseBodySha256(body),
    compareUrl: extracted.compareUrl,
  };
}

/**
 * Parse a single Conventional Commit subject into a Keep a Changelog category.
 */
export function parseConventionalCommit(subject, { includeInternal = false } = {}) {
  const raw = String(subject ?? '').trim();
  if (raw === '' || /^Merge (?:pull request|branch|remote-tracking branch)\b/iu.test(raw)) {
    return null;
  }
  const match = CONVENTIONAL_SUBJECT.exec(raw);
  if (!match) {
    return includeInternal ? { category: 'Changed', scope: null, breaking: false, summary: raw } : null;
  }
  const [, rawType, scope, bang, description] = match;
  const type = rawType.toLowerCase();
  const breaking = Boolean(bang) || /BREAKING CHANGE/iu.test(description);

  const map = {
    feat: 'Added',
    fix: 'Fixed',
    security: 'Security',
    sec: 'Security',
    deprecate: 'Deprecated',
    remove: 'Removed',
    perf: 'Changed',
    refactor: 'Changed',
    revert: 'Changed',
  };
  let category = map[type] ?? null;
  if (category === null) {
    if (!includeInternal && !breaking) return null;
    category = 'Changed';
  }
  return {
    category,
    scope: scope?.trim() || null,
    breaking,
    summary: description.trim(),
  };
}

/**
 * Group a list of commits into Keep a Changelog 2.0.0 Markdown subsections.
 */
export function draftFromCommits(commits, { includeInternal = false } = {}) {
  const buckets = new Map(CANONICAL_CATEGORIES.map((category) => [category, []]));
  for (const item of commits) {
    const subject = typeof item === 'string' ? item : item?.subject;
    const parsed = parseConventionalCommit(subject, { includeInternal });
    if (!parsed) continue;
    const scopePrefix = parsed.scope ? `**${parsed.scope}**：` : '';
    const breakingPrefix = parsed.breaking ? '**Breaking:** ' : '';
    buckets.get(parsed.category).push(`- ${breakingPrefix}${scopePrefix}${parsed.summary}`);
  }

  const blocks = [];
  for (const category of CANONICAL_CATEGORIES) {
    const entries = buckets.get(category);
    if (entries.length === 0) continue;
    blocks.push(`### ${category}\n\n${entries.join('\n')}`);
  }
  return blocks.join('\n\n');
}

/**
 * Parse a fragment filename in `changelog.d/` (`<stem>.<type>.md`).
 */
export function parseFragmentFilename(filename) {
  const match = FRAGMENT_FILENAME.exec(String(filename ?? ''));
  if (!match) return null;
  const [, stem, type] = match;
  return {
    filename: match[0],
    stem,
    type,
    category: FRAGMENT_TYPE_TO_CATEGORY[type],
  };
}

/**
 * Deterministically build a fragment filename from `--id`, optional `--slug`, and `--type`.
 */
export function formatFragmentFilename({ id, slug, type } = {}) {
  const cleanId = String(id ?? '').trim().toLowerCase();
  if (!FRAGMENT_TOKEN.test(cleanId)) {
    throw new ChangelogError(
      'FRAGMENT_ID_INVALID',
      `--id must be lowercase kebab-case alphanumeric (e.g. "1008" or "pr-1008"), got: ${String(id)}`,
    );
  }
  const cleanSlug = slug === undefined || String(slug).trim() === '' ? '' : String(slug).trim().toLowerCase();
  if (cleanSlug !== '' && !FRAGMENT_TOKEN.test(cleanSlug)) {
    throw new ChangelogError(
      'FRAGMENT_SLUG_INVALID',
      `--slug must be lowercase kebab-case alphanumeric (e.g. "network-zone-probe"), got: ${String(slug)}`,
    );
  }
  const cleanType = String(type ?? '').trim().toLowerCase();
  if (!(cleanType in FRAGMENT_TYPE_TO_CATEGORY)) {
    throw new ChangelogError(
      'FRAGMENT_TYPE_INVALID',
      `--type must be one of ${Object.keys(FRAGMENT_TYPE_TO_CATEGORY).join(', ')}, got: ${String(type)}`,
    );
  }
  const stem = cleanSlug ? `${cleanId}-${cleanSlug}` : cleanId;
  return `${stem}.${cleanType}.md`;
}

function compareCodePoints(left, right) {
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Validate and normalize a single fragment's Markdown body into bullet entries.
 */
export function normalizeFragmentBody(text, label = 'fragment') {
  const normalized = String(text ?? '').replace(/\r\n?/gu, '\n');
  if (normalized.trim() === '') {
    throw new ChangelogError('FRAGMENT_EMPTY', `${label}: fragment body must not be empty`);
  }
  const rawLines = normalized.split('\n');
  for (let i = 0; i < rawLines.length; i += 1) {
    if (rawLines[i] !== rawLines[i].trimEnd()) {
      throw new ChangelogError('FRAGMENT_WHITESPACE', `${label}:${i + 1}: trailing whitespace`);
    }
  }
  let start = 0;
  let end = rawLines.length;
  while (start < end && rawLines[start] === '') start += 1;
  while (end > start && rawLines[end - 1] === '') end -= 1;

  const outputLines = [];
  let hasListItem = false;
  for (let i = start; i < end; i += 1) {
    const line = rawLines[i];
    const trimmedStart = line.trimStart();
    const lineNo = i + 1;
    if (MERGE_CONFLICT_MARKER.test(trimmedStart)) {
      throw new ChangelogError('FRAGMENT_CONFLICT_MARKER', `${label}:${lineNo}: unresolved merge conflict marker`);
    }
    if (/^#{1,6}\s/u.test(trimmedStart)) {
      throw new ChangelogError('FRAGMENT_HEADING', `${label}:${lineNo}: markdown headings are not allowed inside fragments`);
    }
    if (/^[-*+]\s*$/u.test(trimmedStart)) {
      throw new ChangelogError('FRAGMENT_EMPTY_BULLET', `${label}:${lineNo}: empty list item is not allowed inside fragments`);
    }
    if (line === '') {
      outputLines.push('');
      continue;
    }
    if (/^[-*+]\s+/u.test(line)) {
      hasListItem = true;
      outputLines.push(line.replace(/^[*+]\s+/u, '- '));
    } else if (/^\s{2,}/u.test(line)) {
      if (!hasListItem) {
        throw new ChangelogError('FRAGMENT_INDENT', `${label}:${lineNo}: indented line must follow a list item`);
      }
      outputLines.push(line);
    } else if (/^\s+/u.test(line)) {
      throw new ChangelogError('FRAGMENT_INDENT', `${label}:${lineNo}: unexpected leading indentation`);
    } else {
      hasListItem = true;
      outputLines.push(`- ${line}`);
    }
  }
  return outputLines.join('\n').replace(/\n{3,}/gu, '\n\n');
}

/**
 * Validate a collection of `{ filename, content }` fragment entries.
 */
export function validateFragments(entries) {
  const errors = [];
  const fragments = [];
  const sorted = [...entries].sort((a, b) => compareCodePoints(a?.filename ?? '', b?.filename ?? ''));
  for (const entry of sorted) {
    const filename = String(entry?.filename ?? '');
    const parsedName = parseFragmentFilename(filename);
    if (!parsedName) {
      errors.push(
        `${DEFAULT_FRAGMENTS_DIR}/${filename}: invalid fragment filename; expected <id-or-slug>.<added|changed|deprecated|removed|fixed|security>.md`,
      );
      continue;
    }
    try {
      const body = normalizeFragmentBody(entry?.content, `${DEFAULT_FRAGMENTS_DIR}/${filename}`);
      fragments.push({
        ...parsedName,
        body,
      });
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  return { ok: errors.length === 0, errors, fragments };
}

function classifyFragmentChange(entry) {
  const normalizedPath = String(entry?.path ?? '').replace(/\\/gu, '/');
  const status = String(entry?.status ?? 'M').trim().toUpperCase();
  if (status.startsWith('D')) return null;
  const prefix = `${DEFAULT_FRAGMENTS_DIR}/`;
  if (!normalizedPath.startsWith(prefix)) return null;
  const relativeName = normalizedPath.slice(prefix.length);
  if (FRAGMENT_IGNORED_FILES.has(relativeName)) return null;
  if (relativeName.includes('/') || parseFragmentFilename(relativeName) === null) {
    return { valid: false, path: normalizedPath };
  }
  return { valid: true, path: normalizedPath };
}

function formatAddHint(prNumber) {
  const idToken = prNumber && /^\d+$/u.test(String(prNumber).trim()) ? String(prNumber).trim() : '<issue或pr编号>';
  const refToken = prNumber && /^\d+$/u.test(String(prNumber).trim()) ? `#${String(prNumber).trim()}` : '#编号';
  return `  pnpm changelog:add -- --id ${idToken} --slug <短slug> --type <added|changed|deprecated|removed|fixed|security> --text "<面向用户的中文条目（${refToken}）。>"`;
}

/**
 * Enforce PR changelog policy:
 *   1. Regular PRs must never edit `CHANGELOG.md` directly (prevents merge conflicts).
 *   2. Regular PRs must add or update at least one valid `changelog.d/<stem>.<type>.md`
 *      fragment, unless explicitly exempted by the `no-changelog` label or an auto-exempt
 *      bot author (e.g. `dependabot[bot]`).
 *   3. Release PRs (`release` label or `release/*` / `chore/release*` branch) are exempted
 *      so they can promote fragments into `CHANGELOG.md` and delete consumed fragments.
 */
export function checkPrChangelogPolicy({
  changedFiles = [],
  fileChanges = undefined,
  labels = [],
  branch = '',
  author = '',
  prNumber = '',
} = {}) {
  const changes = Array.isArray(fileChanges)
    ? fileChanges.map((item) => ({
      status: String(item?.status ?? 'M').trim().toUpperCase(),
      path: String(item?.path ?? '').replace(/\\/gu, '/'),
    }))
    : changedFiles.map((file) => ({
      status: 'M',
      path: String(file).replace(/\\/gu, '/'),
    }));

  const normalizedLabels = labels.map((label) => String(label).trim().toLowerCase());
  const trimmedBranch = String(branch).trim();
  const normalizedAuthor = String(author).trim().toLowerCase();
  const isReleaseLabel = normalizedLabels.includes(RELEASE_LABEL);
  const isReleaseBranch = /^(?:release\/|chore\/release(?:$|[/-]))/iu.test(trimmedBranch);
  const isReleasePr = isReleaseLabel || isReleaseBranch;
  const touchesChangelog = changes.some((item) => item.path === 'CHANGELOG.md');
  const addHint = formatAddHint(prNumber);

  if (touchesChangelog) {
    if (isReleaseLabel) {
      return { ok: true, allowed: true, reason: `exempted by ${RELEASE_LABEL} label`, fragments: [] };
    }
    if (isReleaseBranch) {
      return { ok: true, allowed: true, reason: `exempted by release branch "${trimmedBranch}"`, fragments: [] };
    }
    return {
      ok: false,
      allowed: false,
      code: 'PR_CHANGELOG_DIRECT_EDIT',
      error: [
        'Direct edits to CHANGELOG.md are blocked on regular PRs to prevent merge conflicts.',
        'Revert CHANGELOG.md and add a fragment under changelog.d/ instead:',
        addHint,
        `If this PR is a release promotion PR, add the "${RELEASE_LABEL}" label or use a "release/*" branch.`,
      ].join('\n'),
    };
  }

  if (isReleasePr) {
    return {
      ok: true,
      allowed: true,
      reason: isReleaseLabel ? `exempted by ${RELEASE_LABEL} label` : `exempted by release branch "${trimmedBranch}"`,
      fragments: [],
    };
  }

  const fragmentEntries = changes.map(classifyFragmentChange).filter(Boolean);
  const invalidFragments = fragmentEntries.filter((entry) => !entry.valid).map((entry) => entry.path);
  if (invalidFragments.length > 0) {
    return {
      ok: false,
      allowed: false,
      code: 'PR_CHANGELOG_FRAGMENT_INVALID',
      error: [
        `Invalid changelog fragment path(s): ${invalidFragments.join(', ')}`,
        'Expected flat lowercase kebab-case filename: changelog.d/<id-or-slug>.<added|changed|deprecated|removed|fixed|security>.md',
        'Generate a valid fragment with:',
        addHint,
      ].join('\n'),
    };
  }

  const fragmentPaths = fragmentEntries.map((entry) => entry.path);
  if (fragmentPaths.length > 0) {
    return {
      ok: true,
      allowed: true,
      reason: `changelog fragment provided (${fragmentPaths.join(', ')})`,
      fragments: fragmentPaths,
    };
  }

  if (normalizedLabels.includes(NO_CHANGELOG_LABEL)) {
    return {
      ok: true,
      allowed: true,
      reason: `exempted by ${NO_CHANGELOG_LABEL} label`,
      fragments: [],
    };
  }

  if (AUTO_EXEMPT_AUTHORS.has(normalizedAuthor)) {
    return {
      ok: true,
      allowed: true,
      reason: `exempted for automated author "${author}"`,
      fragments: [],
    };
  }

  return {
    ok: false,
    allowed: false,
    code: 'PR_CHANGELOG_FRAGMENT_MISSING',
    error: [
      'Every non-release PR must include at least one valid changelog fragment under changelog.d/.',
      'Create one with:',
      addHint,
      `For purely internal changes with no user or operator impact, add the "${NO_CHANGELOG_LABEL}" label to this PR.`,
    ].join('\n'),
  };
}

function buildPromotedBody(unreleasedSection, fragments, summaryOverride) {
  const hasFragments = Array.isArray(fragments) && fragments.length > 0;
  let trimmedSummary;
  if (summaryOverride !== undefined) {
    trimmedSummary = String(summaryOverride).trim();
    if (trimmedSummary === '') {
      throw new ChangelogError('SUMMARY_EMPTY', '--summary must not be empty or whitespace-only');
    }
  }

  if (!hasFragments && trimmedSummary === undefined) {
    return unreleasedSection.body;
  }

  const buckets = new Map(CANONICAL_CATEGORIES.map((category) => [category, []]));
  for (const category of unreleasedSection.categories) {
    if (buckets.has(category.name) && category.body !== '') {
      buckets.get(category.name).push(category.body);
    }
  }
  for (const fragment of fragments) {
    if (buckets.has(fragment.category) && fragment.body !== '') {
      buckets.get(fragment.category).push(fragment.body);
    }
  }

  const parts = [];
  const leadSummary = trimmedSummary ?? unreleasedSection.summary;
  if (leadSummary !== '') {
    parts.push(leadSummary);
  }
  if (trimmedSummary === undefined && unreleasedSection.extraParagraphs.length > 0) {
    parts.push(...unreleasedSection.extraParagraphs);
  }

  for (const category of CANONICAL_CATEGORIES) {
    const entries = buckets.get(category);
    if (entries.length === 0) continue;
    parts.push(`### ${category}\n\n${entries.join('\n')}`);
  }
  return parts.join('\n\n').trim();
}

/**
 * Promote `## [Unreleased]` (and optional `changelog.d/` fragments) to `## [X.Y.Z] - YYYY-MM-DD`
 * and update compare links.
 */
export function promoteUnreleased(
  text,
  { tag, date, repoUrl = DEFAULT_REPO_URL, allowEmpty = false, fragments = [], summary = undefined } = {},
) {
  const version = normalizeVersion(tag);
  if (version === null) {
    throw new ChangelogError('TAG_INVALID', `tag must be v<semver> or <semver>, got: ${String(tag)}`);
  }
  const releaseDate = date ?? new Date().toISOString().slice(0, 10);
  if (!isRealIsoDate(releaseDate)) {
    throw new ChangelogError('DATE_INVALID', `date must be a real YYYY-MM-DD calendar date, got: ${String(date)}`);
  }

  const normalized = String(text ?? '').replace(/\r\n/gu, '\n');
  const parsed = parseChangelog(normalized);
  if (parsed.unreleased === null) {
    throw new ChangelogError('UNRELEASED_MISSING', 'CHANGELOG.md does not contain "## [Unreleased]"');
  }
  if (parsed.versions.some((entry) => entry.version === version)) {
    throw new ChangelogError('VERSION_EXISTS', `CHANGELOG.md already contains version [${version}]`);
  }
  if (parsed.versions.length > 0 && compareSemver(version, parsed.versions[0].version) <= 0) {
    throw new ChangelogError(
      'VERSION_ORDER',
      `new version [${version}] must be greater than latest version [${parsed.versions[0].version}]`,
    );
  }

  const hasUnreleasedCategories = parsed.unreleased.categories.some((category) => category.body !== '');
  const hasFragmentEntries = Array.isArray(fragments) && fragments.some((fragment) => fragment && fragment.body !== '');
  const promotedBody = buildPromotedBody(parsed.unreleased, fragments, summary);
  if (!allowEmpty && ((!hasUnreleasedCategories && !hasFragmentEntries) || promotedBody === '')) {
    throw new ChangelogError(
      'UNRELEASED_EMPTY',
      '## [Unreleased] and changelog.d/ have no changelog entries; add fragments or pass --allow-empty',
    );
  }

  const cleanRepoUrl = repoUrl.replace(/\/+$/u, '');
  const previousVersion = parsed.versions[0]?.version ?? null;
  const newTag = `v${version}`;

  const lines = normalized.split('\n');
  const unreleasedIdx = parsed.unreleased.line - 1;
  const nextSectionIdx = parsed.versions.length > 0
    ? parsed.versions[0].line - 1
    : lines.findIndex((line, idx) => idx > unreleasedIdx && REF_LINK.test(line));
  const sliceEnd = nextSectionIdx === -1 ? lines.length : nextSectionIdx;

  const before = lines.slice(0, unreleasedIdx);
  const after = lines.slice(sliceEnd);

  const inserted = [
    '## [Unreleased]',
    '',
    `## [${version}] - ${releaseDate}`,
    '',
    ...(promotedBody ? promotedBody.split('\n') : []),
    '',
  ];

  // Update reference link footer
  const afterWithoutTargetLinks = after.filter((line) => {
    const match = REF_LINK.exec(line);
    return !match || (match[1] !== 'Unreleased' && match[1] !== version);
  });
  while (afterWithoutTargetLinks.length > 0 && afterWithoutTargetLinks[afterWithoutTargetLinks.length - 1].trim() === '') {
    afterWithoutTargetLinks.pop();
  }

  const firstRefIdx = afterWithoutTargetLinks.findIndex((line) => REF_LINK.test(line));
  const versionCompareUrl = previousVersion
    ? `${cleanRepoUrl}/compare/v${previousVersion}...${newTag}`
    : `${cleanRepoUrl}/releases/tag/${newTag}`;
  const newLinks = [
    `[Unreleased]: ${cleanRepoUrl}/compare/${newTag}...HEAD`,
    `[${version}]: ${versionCompareUrl}`,
  ];

  let tail;
  if (firstRefIdx === -1) {
    tail = [...afterWithoutTargetLinks, '', ...newLinks];
  } else {
    tail = [
      ...afterWithoutTargetLinks.slice(0, firstRefIdx),
      ...newLinks,
      ...afterWithoutTargetLinks.slice(firstRefIdx),
    ];
  }

  return `${[...before, ...inserted, ...tail].join('\n').replace(/\n{3,}/gu, '\n\n').trimEnd()}\n`;
}

/** Return only the exact released CHANGELOG body for a draft Release. */
export function renderReleaseChangelogSection({ tag, changelogText } = {}) {
  if (typeof changelogText !== 'string' || changelogText.trim() === '') {
    throw new ChangelogError('CHANGELOG_MISSING', 'CHANGELOG.md is required to generate a draft Release body');
  }
  return releaseNoteForTag(changelogText, tag).body;
}
