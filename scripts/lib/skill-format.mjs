/**
 * Pure, side-effect-free Agent Skill formatting and link helpers shared by
 * `scripts/check-skills.mjs`, `scripts/lib/resident-context-meter.mjs`, and
 * the standalone `aihub-gate` CLI (zero `node:fs`, zero `process.argv`).
 */
import { win32 } from 'node:path';

// Match filesystem tokens in prose and examples without matching URL paths.
// DSH_HOME is a portable product setting for the target host's profile path.
export const PERSONAL_PATH = /(?:^|[\s"'(<=>`])(?:\/(?:Users|home)\/|[A-Za-z]:[\\/][Uu]sers[\\/]|(?:~|\$(?:HOME|\{HOME\}))\/\.(?:agents|codex)\/|\$(?:CODEX_HOME|\{CODEX_HOME\})\/)/u;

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
    const isQuoted = rest.length >= 2
      && ((rest.startsWith('"') && rest.endsWith('"')) || (rest.startsWith("'") && rest.endsWith("'")));
    if (!isQuoted && /:(?:[ \t]|$)/u.test(rest)) {
      return { error: `frontmatter line ${index + 1} contains an unquoted ": " in scalar value (quote the value)` };
    }
    fields.set(key, unquote(rest));
    index += 1;
  }
  return { fields, body: lines.slice(close + 1).join('\n') };
}

export function isLocalOnlyLink(path) {
  return win32.isAbsolute(path) || /^(?:file:|[a-z]:|~[\\/])/iu.test(path);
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
export function fileLink(target) {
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
