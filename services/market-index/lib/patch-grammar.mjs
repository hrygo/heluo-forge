// Canonical grammar for plugin patch layers (CORP-DSH-CONTRACT-022 §5.2, `PATCH_YAML_SYNTAX_FORBIDDEN`).
//
// The runtime (dsh-app-boot, through `yaml`'s full parser) accepts all of YAML, while the gate reads
// row identities with a deliberately narrow line model (`parsePatchBlocks`): exactly one space after
// "-", plain unquoted keys, and a scalar that ends with its line. A construct outside that layout
// lets the two disagree about which row carries which id or package name, so it is refused here
// instead of guessed at. Zero `node:fs`, zero `node:child_process`.

/** `key:`, or `key:` followed by at least one blank and a single-line value. */
const KEY_LINE = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ \t]+(.*))?$/u;
/** `|`, `>`, with an optional indentation indicator and chomping indicator. */
const BLOCK_SCALAR_HEADER = /^[|>](?:[1-9][+-]?|[+-][1-9]?)?$/u;
const SINGLE_QUOTED = /^'(?:[^']|'')*'$/u;
/** Backslash escapes can spell a protected name one character at a time, so they are not read at all. */
const DOUBLE_QUOTED = /^"[^"\\]*"$/u;
/** Indicators a plain scalar can never start with. `- ? : #` are indicators only before a blank. */
const RESERVED_INDICATORS = new Set([',', '[', ']', '{', '}', '&', '*', '!', '|', '>', "'", '"', '%', '@', '`']);
const BLANK_INDICATORS = new Set(['-', '?', ':', '#']);
/** Keys the row reader takes the row identity from; their value has to be on the line itself. */
const ROW_KEYS = new Set(['id', 'name', 'group', 'disabled']);
/** A plain scalar that contains ": " or ends with ":" is not a scalar to the runtime. */
const KEY_SEPARATOR = /:(?:[ \t]|$)/u;

const indentOf = (line) => line.length - line.trimStart().length;

/** Index where an unquoted ` #` comment starts, or -1. Mirrors the scanner the gate already uses. */
function commentStart(line) {
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote !== null) {
      if (quote === '"' && char === '\\') {
        index += 1;
        continue;
      }
      if (char === quote) {
        if (quote === "'" && line[index + 1] === "'") {
          index += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (char === '#' && (index === 0 || line[index - 1] === ' ' || line[index - 1] === '\t')) return index;
    if (char === '"' || char === "'") quote = char;
  }
  return -1;
}

function checkScalar(value, line, fail) {
  const first = value[0];
  if (first === "'") {
    if (!SINGLE_QUOTED.test(value)) fail(line, 'single-quoted scalars must be closed on the same line');
    return;
  }
  if (first === '"') {
    if (!DOUBLE_QUOTED.test(value)) fail(line, 'double-quoted scalars must be closed on the same line and cannot use backslash escapes');
    return;
  }
  if (RESERVED_INDICATORS.has(first) || (BLANK_INDICATORS.has(first) && (value.length === 1 || /[ \t]/u.test(value[1])))) {
    fail(line, `a plain scalar cannot start with ${JSON.stringify(first)}; quote the value or drop the indicator`);
    return;
  }
  if (KEY_SEPARATOR.test(value)) fail(line, 'a plain scalar cannot contain ": " or end with ":"; quote the value');
}

/** A `{ … }` / `[ … ]` value on one line: balanced, quotes closed, no tag, anchor or alias. */
function checkFlow(value, line, fail) {
  let depth = 0;
  let quote = null;
  let closed = false;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (quote !== null) {
      if (quote === '"' && char === '\\') {
        fail(line, 'double-quoted scalars cannot use backslash escapes');
        return;
      }
      if (char === quote) {
        if (quote === "'" && value[index + 1] === "'") {
          index += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '{' || char === '[') {
      depth += 1;
      continue;
    }
    if (char === '}' || char === ']') {
      depth -= 1;
      if (depth < 0 || (depth === 0 && value.slice(index + 1).trim() !== '')) {
        fail(line, 'flow collections must be balanced on a single line');
        return;
      }
      closed = depth === 0;
      continue;
    }
    if ((char === '!' || char === '&' || char === '*') && (index === 0 || /[\s,[{]/u.test(value[index - 1]))) {
      fail(line, 'YAML tags, anchors and aliases are forbidden inside flow collections');
      return;
    }
  }
  if (!closed) fail(line, 'flow collections must be balanced on a single line');
}

/**
 * Report every line that falls outside the layout the gate can read exactly.
 *
 * @param {string} text patch layer as stored in the package
 * @returns {Array<{ line: number, message: string }>} 1-based line numbers
 */
export function auditPatchGrammar(text) {
  const lines = String(text).replace(/\r\n?/gu, '\n').split('\n');
  const problems = [];
  const fail = (line, message) => problems.push({ line, message });
  /** Column of the key owning the open block scalar; -1 when none is open. */
  let scalarColumn = -1;
  /** Block mappings currently open, innermost last. */
  const mappings = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = index + 1;
    const raw = lines[index];
    if (scalarColumn !== -1) {
      if (raw.trim() === '' || indentOf(raw) > scalarColumn) continue;
      scalarColumn = -1;
    }
    if (raw.trim() === '') continue;
    const comment = commentStart(raw);
    if (comment !== -1 && raw.slice(0, comment).trim() === '') continue;
    if (comment !== -1) fail(line, 'trailing comments are forbidden; write the comment on its own line');
    const code = comment === -1 ? raw : raw.slice(0, comment);
    const indent = indentOf(code);
    if (code[indent] === '\t') {
      fail(line, 'tab characters are forbidden in indentation');
      continue;
    }
    const rest = code.slice(indent);
    let column = indent;
    let body = rest;
    let entry = false;
    if (rest[0] === '-') {
      if (!rest.startsWith('- ') || rest.slice(2).trim() === '') {
        fail(line, 'sequence entries must be written as "- " followed by content on the same line');
        continue;
      }
      if (rest[2] === ' ' || rest[2] === '\t') {
        fail(line, 'exactly one space is allowed after "-"');
        continue;
      }
      entry = true;
      column = indent + 2;
      body = rest.slice(2);
    }
    const trimmed = body.trimEnd();
    const keyLine = KEY_LINE.exec(trimmed);
    if (keyLine === null) {
      if (trimmed[0] === '{' || trimmed[0] === '[') {
        fail(line, 'flow collections are forbidden as sequence items; write "- key: value" mappings');
      } else if (entry) checkScalar(trimmed, line, fail);
      else fail(line, 'every line must be a plain "key: value" entry: bare text and quoted or "?" keys are forbidden');
      continue;
    }
    const key = keyLine[1];
    const value = keyLine[2] ?? '';
    if (key === 'insert' && !(entry && indent === 0 && value === '')) {
      fail(line, '"insert" is only allowed as "- insert:" on a top-level entry without sibling keys');
    }
    if (value !== '') {
      if (BLOCK_SCALAR_HEADER.test(value)) {
        // A folded or stripped block scalar is one exact string to the runtime; the row reader only sees the indicator.
        if (ROW_KEYS.has(key)) fail(line, `"${key}" carries a row identity and must be written as a single-line scalar`);
        scalarColumn = column;
      } else if (value[0] === '{' || value[0] === '[') {
        checkFlow(value, line, fail);
      } else {
        checkScalar(value, line, fail);
      }
    }

    if (entry) {
      while (mappings.length > 0 && mappings.at(-1).indent >= column) mappings.pop();
      mappings.push({ indent: column, keys: new Set([key]), insertOnly: key === 'insert' });
      continue;
    }
    while (mappings.length > 0 && mappings.at(-1).indent > column) mappings.pop();
    const top = mappings.at(-1);
    if (top === undefined || top.indent < column) {
      mappings.push({ indent: column, keys: new Set([key]), insertOnly: false });
      continue;
    }
    if (top.keys.has(key)) fail(line, `duplicate key ${JSON.stringify(key)} in the same mapping`);
    top.keys.add(key);
    if (top.insertOnly) fail(line, 'an "insert" entry may not carry sibling keys');
  }
  return problems;
}
