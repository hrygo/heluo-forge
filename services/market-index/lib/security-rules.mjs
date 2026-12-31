// Pure-memory security scanning engine for `aihub-gate` (CORP-DSH-DESIGN-044 §6.4).
// Reuses frozen SECRETS / HOST_PATH / PERSONAL_PATH patterns and accepts external
// `{ version: 1, rules: [...] }` JSON rules without importing `scripts/sensitive-scan/lib.mjs`
// (zero `node:child_process`). Strictly ignores any inline self-exemption marker inside targets.

import { posix } from 'node:path';

import { PERSONAL_PATH } from '../../../scripts/lib/skill-format.mjs';
import { HOST_PATH, SECRETS } from '../../../scripts/lib/sensitive-patterns.mjs';
import { normalizeHostname, normalizeRegistryPrefix } from '../index-format.mjs';

export const MAX_TEXT_SCAN_BYTES = 1024 * 1024;
export const MAX_CUSTOM_RULE_PATTERN_LENGTH = 1024;

const ALLOWED_RULE_FLAGS = /^[gimsuy]*$/u;
const HIGH_SEVERITIES = new Set(['high', 'critical', 'error']);
const WARN_SEVERITIES = new Set(['medium', 'low', 'warning']);

const BEARER_PATTERN = /\bauthorization\s*[:=]\s*['"]?bearer\s+([A-Za-z0-9._~+/=-]{20,})/iu;
/**
 * A literal assigned to a secret-like key, with or without quotes (a `.env` line or a shell export has
 * none). The key may carry an environment-style prefix such as `AWS_SECRET_ACCESS_KEY`.
 */
const SECRET_KEY = String.raw`(?:[\w]+[_-])*(?:api[_-]?key|access[_-]?key|secret[_-]?key|secret[_-]?access[_-]?key|access[_-]?secret|client[_-]?secret|private[_-]?key|token|password|passwd|pwd|secret)`;
const SECRET_VALUE = String.raw`(?:"([^"\n]{16,})"|'([^'\n]{16,})'|([A-Za-z0-9._~+/!@#$%^&*=-]{16,}))`;
const HARDCODED_SECRET_PATTERN = new RegExp(String.raw`(?<!\w)(${SECRET_KEY})(?![\w-])\s*[:=]\s*${SECRET_VALUE}`, 'iu');
const PASSPHRASE_KEY = /(?:^|[_-])(?:password|passwd)$/iu;
/**
 * Whether a matched value reads as a credential rather than as what code and examples put next to the
 * same keys (`const token = readStoredToken(input)`, `token: 'fake-token-for-tests'`). Keys, tokens and
 * hashes mix letters with digits in some dot/underscore/hyphen-separated part; only a passphrase may not.
 */
function readsAsCredential(key, value, unquoted) {
  if (PASSPHRASE_KEY.test(key) && !unquoted) return true;
  return value.split(/[_.\s-]/u).some((part) => /[A-Za-z]/u.test(part) && /\d/u.test(part));
}

/** First segment of a dotted path that names a settings object rather than the secret itself. */
const REFERENCE_ROOTS = new Set([
  'app', 'args', 'config', 'configs', 'context', 'ctx', 'credentials', 'env', 'globalThis', 'inputs', 'keyring',
  'module', 'options', 'params', 'props', 'req', 'request', 'res', 'response', 'secrets', 'self', 'settings',
  'state', 'this', 'vault', 'vars', 'window',
]);

/** Commands whose output is remote content; PowerShell names are recognised by the keyword assist below. */
const DOWNLOAD_COMMANDS = new Set(['curl', 'wget', 'aria2c']);
const POWERSHELL_DOWNLOAD = /\b(?:iwr|irm|invoke-webrequest|invoke-restmethod|downloadstring|downloadfile|downloaddata|start-bitstransfer)\b/iu;
/** Commands that run whatever reaches them, from stdin or as code. */
const INTERPRETERS = new Set([
  'sh', 'bash', 'zsh', 'dash', 'ash', 'ksh', 'mksh', 'yash', 'fish', 'csh', 'tcsh', 'eval', 'source', '.',
  'python', 'python2', 'python3', 'node', 'nodejs', 'deno', 'bun', 'perl', 'ruby', 'php', 'lua', 'luajit',
  'tclsh', 'wish', 'rscript', 'osascript', 'cmd', 'cscript', 'wscript', 'powershell', 'pwsh', 'iex', 'invoke-expression',
]);
const PYTHON_VERSIONED = /^python\d+(?:\.\d+)*$/u;
/** First arguments with which an interpreter only reports or checks instead of running its input. */
const INERT_FIRST_ARGUMENTS = new Set(['--version', '-v', '-V', '--help', '-h', '-?', '--check']);
/** `-n` (no execution) is a shell option only: `php -n` and `node -n` still run their standard input. */
const SHELL_NOEXEC = new Set(['sh', 'bash', 'zsh', 'dash', 'ash', 'ksh', 'mksh', 'yash']);
/** Keywords that open and close a compound command; the whole compound is one pipeline element. */
const COMPOUND_OPENERS = new Set(['while', 'until', 'for', 'if', 'case', 'select', '[[']);
const COMPOUND_CLOSERS = new Set(['done', 'fi', 'esac', ']]']);
/**
 * Commands that only qualify the command after them. `valueFlags` / `longValueFlags` are options that
 * take the next word; `operands` is how many plain words precede the command; `shellFlags` make the
 * wrapper itself read stdin as a shell; `splitFlag` introduces a command line written as one string.
 */
const WRAPPERS = new Map(Object.entries({
  exec: {},
  command: { valueFlags: 'pvV' },
  builtin: {},
  '!': {},
  then: {},
  do: {},
  else: {},
  elif: {},
  nohup: { valueFlags: 'p' },
  time: { valueFlags: 'of', longValueFlags: ['format', 'output'] },
  env: { valueFlags: 'uC', assignments: true, splitFlag: 'S' },
  sudo: {
    valueFlags: 'ughpCrTtDU',
    longValueFlags: ['user', 'group', 'host', 'chdir', 'role', 'type', 'timeout', 'other-user', 'class', 'chroot', 'close-from'],
    assignments: true,
    shellFlags: 'is',
    longShellFlags: ['shell', 'login'],
  },
  doas: { valueFlags: 'uC', longValueFlags: ['user', 'config'] },
  nice: { valueFlags: 'n', longValueFlags: ['adjustment'] },
  timeout: { operands: 1, valueFlags: 'ks', longValueFlags: ['signal', 'kill-after'] },
  chroot: { operands: 1, longValueFlags: ['userspec', 'groups'] },
  flock: { operands: 1, valueFlags: 'wxonsuE', longValueFlags: ['timeout', 'conflict-exit-code'] },
  setsid: { valueFlags: 'wct', longValueFlags: ['wait', 'ctty'] },
  stdbuf: { valueFlags: 'ioe', longValueFlags: ['input', 'output', 'error'] },
  unbuffer: { valueFlags: 'p' },
  xargs: { valueFlags: 'InPsLdEe', longValueFlags: ['replace', 'max-args', 'max-procs', 'max-chars', 'max-lines', 'delimiter', 'eof'] },
  busybox: { operands: 1 },
}));

/** Shapes the token scanner cannot see into: a download whose result is executed without a pipe. */
const DANGEROUS_EXEC_PATTERNS = Object.freeze([
  [/\b(?:sh|bash|zsh|dash)\b[^\n;|&]*-c\s+["']?[^"'\n]*\$\(\s*(?<![\w.-])(?:curl|wget)\b/iu, 'shell command substitution executing remote download'],
  [/\b(?:sh|bash|zsh|dash|source|\.)\s+<\(\s*(?<![\w.-])(?:curl|wget)\b/iu, 'process substitution executing remote download'],
  [/\b(?:eval|exec|source|\.)\s+["'`]*\s*(?:\$\(|`)[^\n|]*?(?<![\w.-])(?:curl|wget)\b/iu, 'shell command substitution executing remote download'],
  [/\b(?:exec|eval)\s*\([^\n|;]*\b(?:urlopen|urlretrieve|requests\.get|httpx\.get|fetch)\s*\(/iu, 'interpreter executing an in-process download'],
  [/\bfetch\s*\([^\n|;]*\b(?:eval|new\s+Function)\s*\(/iu, 'interpreter executing an in-process download'],
  [/\b(?:powershell|pwsh)(?:\.exe)?\b[^\n;|&]*\s-(?:enc|encodedcommand)\s+[A-Za-z0-9+/=]{8,}/iu, 'PowerShell encoded command'],
  [/\b(?:curl|wget|aria2c)\b[^\n]*\|[^\n]*\bawk\b[^|\n]*\bsystem\s*\(/iu, 'awk system() executing piped input'],
]);

/** Download commands on a shell line, and the download APIs of Python, .NET and Windows. */
const DOWNLOAD_KEYWORDS = /(?<![\w.-])(?<!\/\/)(?:curl|wget|aria2c|invoke-webrequest|invoke-restmethod|iwr|irm)\b/giu;
const DOWNLOAD_API_PATTERNS = Object.freeze([
  /\b(?:urlopen|urlretrieve|downloadstring|downloadfile|downloaddata)\s*\(([^()\n]*)/gu,
  /\b(?:certutil\b[^|;&\n]*?-urlcache|bitsadmin\s+\/transfer|start-bitstransfer)\b([^|;&\n]*)/gu,
]);
const HTTP_URL_RE = /https?:\/\/[^\s"'`)<>]+/giu;
const OPERATOR = new Set(['|', '&', ';', '(', ')', '{', '}', '<', '>']);

function isPlaceholderSecret(value) {
  if (/^\$\{?[A-Za-z_][A-Za-z0-9_]*\}?$/u.test(value)) return true;
  if (/^<[^>]+>$/u.test(value)) return true;
  if (/^(?:\*+|x+|0+|_+|-+)$/iu.test(value)) return true;
  return /(?:example|placeholder|changeme|change[-_]?me|please[-_]?change|redacted|dummy|your[-_]?|replace[-_]?me|todo|sample|not[-_]?real|fake)/iu.test(value);
}

/** True when the value says where a secret comes from (a variable, a template, a settings path). */
function isSecretReference(value) {
  if (/^(?:\$|%[A-Za-z_][\w]*%$|\{\{|<[^>]*>$|`|@)/u.test(value)) return true;
  if (/\$env:|process\.env\b|os\.environ\b|getenv\(/u.test(value)) return true;
  const dotted = /^([A-Za-z_][\w-]*)(?:\.[\w-]+)+$/u.exec(value);
  return dotted !== null && REFERENCE_ROOTS.has(dotted[1]);
}

const isInterpreter = (name) => INTERPRETERS.has(name) || PYTHON_VERSIONED.test(name);

/** Command name as the shell would resolve it: a bare word, without a path prefix or a Windows suffix. */
function commandName(word) {
  return posix.basename(word.replaceAll('\\', '/').replace(/[,.:]+$/u, '')).replace(/\.(?:exe|cmd|bat)$/iu, '').toLowerCase();
}

/** Index just past the closer matching the opener at `open`, honouring nesting and quotes; -1 when unclosed. */
function matchCloser(text, open, openChar, closeChar) {
  let depth = 1;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === "'") {
      const end = text.indexOf("'", index + 1);
      if (end === -1) return -1;
      index = end;
    } else if (char === '"') {
      for (index += 1; index < text.length && text[index] !== '"'; index += 1) {
        if (text[index] === '\\') index += 1;
      }
      if (index >= text.length) return -1;
    } else if (char === openChar) {
      depth += 1;
    } else if (char === closeChar) {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/**
 * Split one shell line into words and operators. Quotes and escapes are removed from words, so
 * `'sh'` and `s\h` read as `sh`; a command or process substitution is scanned as a command of its own,
 * wrapped in parentheses; a redirection is one opaque token. A backslash stays literal inside a
 * Windows drive path, where it is a separator.
 */
function tokenizeShell(text) {
  const tokens = [];
  let nextGroup = 0;
  const scan = (source) => {
    let word = '';
    let started = false;
    const flush = () => {
      if (started) {
        tokens.push({ text: word, word: true });
        word = '';
        started = false;
      }
    };
    const escaped = (char) => {
      // `C:\…` and anything that already contains a separator is a Windows path, not an escape.
      if (/^[A-Za-z]:$/u.test(word) || word.includes('\\')) word += '\\';
      word += char;
      started = true;
    };
    const substitute = (open, close) => {
      flush();
      const group = { id: nextGroup, opener: tokens.length };
      nextGroup += 1;
      tokens.push({ text: '(', word: false, substitution: true, group: group.id });
      scan(source.slice(open, close === -1 ? source.length : close));
      tokens.push({ text: ')', word: false, substitution: true, group: group.id });
      tokens[group.opener].match = tokens.length - 1;
    };
    for (let index = 0; index < source.length; index += 1) {
      const char = source[index];
      if (char === '\\') {
        if (source[index + 1] === undefined) break;
        escaped(source[index + 1]);
        index += 1;
      } else if (char === "'") {
        const end = source.indexOf("'", index + 1);
        word += source.slice(index + 1, end === -1 ? source.length : end);
        started = true;
        index = end === -1 ? source.length : end;
      } else if (char === '"') {
        for (index += 1; index < source.length && source[index] !== '"'; index += 1) {
          const inner = source[index];
          if (inner === '\\') {
            if (source[index + 1] !== undefined) escaped(source[index + 1]);
            index += 1;
          } else if (inner === '`' || (inner === '$' && source[index + 1] === '(')) {
            const open = inner === '`' ? index + 1 : index + 2;
            const close = inner === '`' ? source.indexOf('`', open) : matchCloser(source, open, '(', ')');
            substitute(open, close);
            index = close === -1 ? source.length : close - 1;
          } else {
            word += inner;
            started = true;
          }
        }
      } else if (char === '`' || (char === '$' && source[index + 1] === '(') || (char === '<' && source[index + 1] === '(')) {
        const open = char === '`' ? index + 1 : index + 2;
        const close = char === '`' ? source.indexOf('`', open) : matchCloser(source, open, '(', ')');
        substitute(open, close);
        index = close === -1 ? source.length : close - 1;
      } else if (char === '$' && source[index + 1] === '{') {
        const end = source.indexOf('}', index + 2);
        word += source.slice(index, end === -1 ? source.length : end + 1);
        started = true;
        index = end === -1 ? source.length - 1 : end;
      } else if (/\s/u.test(char)) {
        flush();
      } else if (char === '#' && !started) {
        break;
      } else if (char === '<' || char === '>') {
        if (/^\d+$/u.test(word)) {
          word = '';
          started = false;
        }
        flush();
        let cursor = index;
        while (cursor < source.length && '<>&'.includes(source[cursor])) cursor += 1;
        while (cursor < source.length && /[ \t]/u.test(source[cursor])) cursor += 1;
        while (cursor < source.length && !/[\s|&;(){}<>]/u.test(source[cursor])) cursor += 1;
        tokens.push({ text: source.slice(index, cursor), word: false, redirection: true });
        index = cursor - 1;
      } else if ((char === '{' || char === '}') && (started || (char === '{' && !/(?:[\s|&;)}]|$)/su.test(source[index + 1] ?? '')))) {
        word += char;
        started = true;
      } else if (OPERATOR.has(char)) {
        flush();
        tokens.push({ text: char === '|' && source[index + 1] === '|' ? '||' : char, word: false });
        if ((char === '|' || char === '&') && (source[index + 1] === char || (char === '|' && source[index + 1] === '&'))) index += 1;
      } else {
        word += char;
        started = true;
      }
    }
    flush();
  };
  scan(text);
  // A download at command position inside a substitution marks that substitution and every enclosing one.
  const groups = new Map();
  const enclosing = [];
  let commandPosition = true;
  for (const token of tokens) {
    if (token.redirection) continue;
    if (!token.word) {
      if (token.substitution) {
        if (token.text === '(') enclosing.push(token.group);
        else enclosing.pop();
      }
      commandPosition = true;
      continue;
    }
    if (commandPosition && DOWNLOAD_COMMANDS.has(commandName(token.text))) {
      for (const id of enclosing) groups.set(id, true);
    }
    commandPosition = false;
  }
  return { tokens, downloadGroups: groups };
}

/**
 * The command a pipeline segment runs: walk past wrappers, their options and operands.
 * `shellFlag` is set when a wrapper was told to behave as a shell (`sudo -s`).
 */
function resolveCommand(tokens, start) {
  let index = start;
  let wrapper = null;
  let operands = 0;
  let split = false;
  let shellFlag = false;
  while (index < tokens.length) {
    const token = tokens[index];
    if (!token.word) break;
    if (token.redirection) {
      index += 1;
      continue;
    }
    let text = token.text;
    if (split) {
      text = text.split(/\s+/u)[0] ?? '';
      split = false;
    }
    if (wrapper?.assignments && /^[A-Za-z_]\w*=/u.test(text)) {
      index += 1;
      continue;
    }
    if (wrapper !== null && (text === '--' || /^--?[A-Za-z0-9]/u.test(text))) {
      const short = /^-([A-Za-z])(.*)$/su.exec(text);
      const name = short === null ? text.slice(2).split('=')[0] : short[1];
      const attached = short === null ? text.includes('=') : short[2] !== '';
      let takesValue = false;
      if (short === null) {
        takesValue = (wrapper.longValueFlags ?? []).includes(name);
        shellFlag ||= (wrapper.longShellFlags ?? []).includes(name);
      } else {
        takesValue = !attached && (wrapper.valueFlags ?? '').includes(name);
        shellFlag ||= (wrapper.shellFlags ?? '').includes(name);
        split ||= name === wrapper.splitFlag;
      }
      index += 1;
      if (!attached && takesValue && tokens[index]?.word) index += 1;
      continue;
    }
    const name = commandName(text);
    const spec = WRAPPERS.get(name);
    if (spec !== undefined) {
      wrapper = spec;
      operands = spec.operands ?? 0;
      index += 1;
      continue;
    }
    if (operands > 0 && !isInterpreter(name)) {
      operands -= 1;
      index += 1;
      continue;
    }
    const first = tokens[index + 1]?.word === true ? tokens[index + 1].text : undefined;
    const inert = INERT_FIRST_ARGUMENTS.has(first)
      || (first === '-n' && SHELL_NOEXEC.has(name))
      // `python -m json.tool` pretty-prints its input; any other module is code that may run it.
      || (first === '-m' && tokens[index + 2]?.word === true && tokens[index + 2].text === 'json.tool');
    return { name, index: index + 1, shellFlag, inert };
  }
  return { name: undefined, index, shellFlag };
}

/**
 * Whether the arguments of the command ending at `start` hold a command or process substitution
 * that downloads: `bash "$(curl …)"` runs the download without any pipe at all.
 */
function carriesDownload({ tokens, downloadGroups }, start) {
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token.redirection || token.word) continue;
    if (token.substitution && token.text === '(') {
      if (downloadGroups.has(token.group)) return true;
      index = token.match;
    } else if (token.text === '(' || token.text === '{') {
      depth += 1;
    } else if (token.text === ')' || token.text === '}') {
      if (depth === 0) return false;
      depth -= 1;
    } else if (depth === 0) {
      return false;
    }
  }
  return false;
}

/**
 * Whether remote content reaches an interpreter on this logical line: a download command anywhere
 * upstream of the pipe, through any number of pipes, wrappers and substitutions.
 */
function executionThreat(text) {
  const shell = tokenizeShell(text);
  const { tokens } = shell;
  let awaitingCommand = true;
  let downloadUpstream = false;
  let interpreterSeen = false;
  let depth = 0;
  /** `downloadUpstream` before each open substitution; a substitution has stdin of its own. */
  const suspended = [];
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token.redirection) {
      index += 1;
    } else if (!token.word) {
      if (token.text === '(' || token.text === '{') {
        // A group, a subshell or a substitution starts a nested element; only a substitution has its own stdin.
        depth += 1;
        if (token.substitution) {
          suspended.push(downloadUpstream);
          downloadUpstream = false;
        }
      } else if (token.text === ')' || token.text === '}') {
        // Closing a compound does not end the pipeline: `{ base64 -d; } | bash` still runs the download.
        depth = Math.max(0, depth - 1);
      } else if (token.text !== '|') {
        // `;`, `&&` and `||` end the element the download fed unless they sit inside a compound command.
        if (depth === 0) downloadUpstream = false;
      }
      if (token.substitution && token.text === ')') downloadUpstream = suspended.pop() ?? false;
      awaitingCommand = true;
      index += 1;
    } else if (!awaitingCommand) {
      index += 1;
    } else {
      const resolved = resolveCommand(tokens, index);
      index = resolved.index;
      awaitingCommand = false;
      const name = resolved.name;
      if (COMPOUND_OPENERS.has(name)) {
        // A `case` pattern list ends with `)`, so it opens two levels.
        depth += name === 'case' ? 2 : 1;
      } else if (COMPOUND_CLOSERS.has(name)) {
        depth = Math.max(0, depth - (name === 'esac' ? 2 : 1));
      } else {
        const runsCode = !resolved.inert && (resolved.shellFlag || (name !== undefined && isInterpreter(name)));
        const downloads = name !== undefined && (DOWNLOAD_COMMANDS.has(name) || carriesDownload(shell, index));
        interpreterSeen ||= runsCode;
        // `echo "$(curl …)" | bash` feeds the interpreter with the result of a download, not with a download command.
        if (runsCode && (downloadUpstream || downloads)) return true;
        if (downloads) downloadUpstream = true;
      }
    }
  }
  // PowerShell pipes objects, not text: an Invoke-Expression anywhere on a line that also downloads counts.
  return interpreterSeen && POWERSHELL_DOWNLOAD.test(text);
}

/**
 * Fold Shell backslash (`\\\n`) and PowerShell backtick (`` `\n ``) line
 * continuations into logical lines while tracking each line's 1-based start.
 */
export function foldContinuations(text) {
  const rawLines = String(text).replace(/\r\n?/gu, '\n').split('\n');
  const logical = [];
  let index = 0;
  while (index < rawLines.length) {
    const startLine = index + 1;
    let combined = rawLines[index];
    while (index + 1 < rawLines.length && /(?:\\|`)[ \t]*$/u.test(combined)) {
      combined = `${combined.replace(/(?:\\|`)[ \t]*$/u, '')} ${rawLines[index + 1].trimStart()}`;
      index += 1;
    }
    logical.push({ line: startLine, text: combined });
    index += 1;
  }
  return logical;
}

function compileRegexList(raw, fieldName, sourceLabel) {
  if (raw === undefined || raw === null) return [];
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : null;
  if (items === null) throw new Error(`${sourceLabel}: ${fieldName} must be a regex string or array of strings`);
  return items.map((entry, index) => {
    if (typeof entry !== 'string' || entry.length === 0) {
      throw new Error(`${sourceLabel}: ${fieldName}[${index}] must be a non-empty string`);
    }
    if (entry.length > MAX_CUSTOM_RULE_PATTERN_LENGTH) {
      throw new Error(`${sourceLabel}: ${fieldName}[${index}] exceeds max length ${MAX_CUSTOM_RULE_PATTERN_LENGTH}`);
    }
    try {
      return new RegExp(entry, 'u');
    } catch (error) {
      throw new Error(`${sourceLabel}: invalid regex in ${fieldName}[${index}]: ${error.message}`);
    }
  });
}

/**
 * Parse and validate an external `{ version: 1, rules: [...] }` security ruleset.
 * Throws on any invalid schema or regex so callers fail closed with exit code 2.
 */
export function compileSecurityRules(input, sourceLabel = 'security-rules') {
  let value = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch (error) {
      throw new Error(`${sourceLabel}: invalid JSON (${error.message})`);
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.version !== 1 || !Array.isArray(value.rules)) {
    throw new Error(`${sourceLabel}: expected { version: 1, rules: [...] }`);
  }
  const globalExclude = compileRegexList(value.exclude, 'exclude', sourceLabel);
  const rules = value.rules.map((rule, index) => {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
      throw new Error(`${sourceLabel}: rule ${index} must be an object`);
    }
    if (typeof rule.id !== 'string' || rule.id.trim() === '') {
      throw new Error(`${sourceLabel}: rule ${index} requires a non-empty id`);
    }
    if (typeof rule.pattern !== 'string' || rule.pattern.length === 0) {
      throw new Error(`${sourceLabel}: rule ${rule.id} requires a non-empty pattern`);
    }
    if (rule.pattern.length > MAX_CUSTOM_RULE_PATTERN_LENGTH) {
      throw new Error(`${sourceLabel}: rule ${rule.id} pattern exceeds max length ${MAX_CUSTOM_RULE_PATTERN_LENGTH}`);
    }
    const flags = rule.flags === undefined ? 'g' : rule.flags;
    if (typeof flags !== 'string' || !ALLOWED_RULE_FLAGS.test(flags)) {
      throw new Error(`${sourceLabel}: rule ${rule.id} has invalid regex flags ${JSON.stringify(flags)}`);
    }
    let regex;
    try {
      regex = new RegExp(rule.pattern, flags);
    } catch (error) {
      throw new Error(`${sourceLabel}: invalid regex for rule ${rule.id}: ${error.message}`);
    }
    const rawSeverity = String(rule.severity ?? 'medium').toLowerCase();
    let severity;
    if (HIGH_SEVERITIES.has(rawSeverity)) severity = 'error';
    else if (WARN_SEVERITIES.has(rawSeverity)) severity = 'warning';
    else throw new Error(`${sourceLabel}: rule ${rule.id} has unsupported severity ${JSON.stringify(rule.severity)}`);
    const paths = compileRegexList(rule.paths, `rules[${index}].paths`, sourceLabel);
    const exclude = compileRegexList(rule.exclude, `rules[${index}].exclude`, sourceLabel);
    return {
      id: rule.id.trim(),
      severity,
      regex,
      paths: paths.length > 0 ? paths : null,
      exclude,
      description: typeof rule.description === 'string' ? rule.description.trim() : '',
    };
  });
  return { version: 1, rules, exclude: globalExclude };
}

/**
 * Normalize `--url-allowlist` entries (each may be a bare hostname or an `http:`/`https:` URL prefix).
 */
export function normalizeUrlAllowlist(entries) {
  if (!entries || entries.length === 0) return { hosts: new Set(), prefixes: [] };
  const hosts = new Set();
  const prefixes = [];
  for (const raw of entries) {
    const trimmed = String(raw).trim();
    if (trimmed === '') throw new Error(`invalid url allowlist entry: ${JSON.stringify(raw)}`);
    if (trimmed.includes('://')) {
      prefixes.push(normalizeRegistryPrefix(trimmed));
    } else {
      hosts.add(normalizeHostname(trimmed));
    }
  }
  return { hosts, prefixes };
}

/**
 * Whether a download URL may be used. A URL that cannot be parsed cannot be checked, so it is
 * accepted only when the caller did not ask for the strict guarantee.
 */
function isAllowedDownloadUrl(rawUrl, allowlist, { strict = false } = {}) {
  const cleaned = rawUrl.replace(/[.,;:'"]+$/u, '');
  let url;
  try {
    url = new URL(cleaned);
  } catch {
    return !strict;
  }
  const host = url.hostname.toLowerCase();
  if (
    host === 'localhost'
    || host === '127.0.0.1'
    || host === '::1'
    || host === '[::1]'
    || host === 'example.com'
    || host === 'example.org'
    || host === 'example.net'
    || host.endsWith('.example')
    || host.endsWith('.example.com')
    || host.endsWith('.example.org')
    || host.endsWith('.example.net')
  ) {
    return true;
  }
  if (allowlist?.hosts?.has(host)) return true;
  const pathname = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  if (allowlist?.prefixes?.some((prefix) => url.origin === prefix.origin && pathname.startsWith(prefix.pathname))) {
    return true;
  }
  return false;
}

function hostnameOf(rawUrl) {
  try {
    return new URL(rawUrl.replace(/[.,;:'"]+$/u, '')).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * The arguments of every download command on a line: up to the end of its pipeline segment, or up to the
 * end of the inline code span it is written in (`` `curl` `` in prose is a mention, not a command).
 */
function* downloadArguments(text) {
  for (const match of text.matchAll(DOWNLOAD_KEYWORDS)) {
    let end = text.length;
    const segment = /[\n|;&]/u.exec(text.slice(match.index));
    if (segment !== null) end = match.index + segment.index;
    if (text[match.index - 1] === '`') {
      const span = text.indexOf('`', match.index);
      if (span !== -1) end = Math.min(end, span);
    }
    yield text.slice(match.index + match[0].length, end);
  }
  for (const pattern of DOWNLOAD_API_PATTERNS) {
    for (const match of text.matchAll(pattern)) yield match[1] ?? '';
  }
}

/** Report every non-allowlisted host a download command on this logical line references. */
function downloadUrlFindings(logicalText, line, file, { urlAllowlist, strictUrls }, findings) {
  const reported = new Set();
  const report = (key, message) => {
    if (reported.has(key)) return;
    reported.add(key);
    findings.push({
      code: 'SEC_UNTRUSTED_DOWNLOAD_URL',
      severity: strictUrls ? 'error' : 'warning',
      file,
      line,
      message,
    });
  };
  for (const args of downloadArguments(logicalText)) {
    let literals = 0;
    for (const urlMatch of args.matchAll(HTTP_URL_RE)) {
      literals += 1;
      if (isAllowedDownloadUrl(urlMatch[0], urlAllowlist, { strict: strictUrls })) continue;
      const host = hostnameOf(urlMatch[0]);
      if (host === null) {
        report('unresolved', 'download command uses a URL that cannot be resolved; write the host literally');
      } else {
        report(host, `download command references non-allowlisted host ${JSON.stringify(host)}`);
      }
    }
    // A URL built from a variable cannot be checked against the allowlist at all.
    if (strictUrls && literals === 0 && /[$`]/u.test(args)) {
      report('dynamic', 'download command uses a variable URL that cannot be checked against the allowlist');
    }
  }
}

function matchesAny(list, value) {
  for (const regex of list) {
    regex.lastIndex = 0;
    if (regex.test(value)) return true;
  }
  return false;
}

/**
 * Scan one decoded text file for personal/host paths, credentials, dangerous pipe
 * execution, untrusted download URLs, and external controlled security rules.
 * Never echoes matched secret or path values; never honors inline exemptions.
 */
export function scanTextSecurity(text, file, { securityRules, urlAllowlist, strictUrls = false } = {}) {
  const findings = [];
  const strict = strictUrls === true;
  const rawLines = String(text).replace(/\r\n?/gu, '\n').split('\n');

  for (let index = 0; index < rawLines.length; index += 1) {
    const lineNo = index + 1;
    const line = rawLines[index];
    if (PERSONAL_PATH.test(line) || HOST_PATH.test(line)) {
      findings.push({
        code: 'SEC_PERSONAL_PATH',
        severity: 'error',
        file,
        line: lineNo,
        message: 'contains a host-specific or personal absolute path (value redacted)',
      });
    }
    let credentialMatched = false;
    for (const [pattern, label] of SECRETS) {
      if (pattern.test(line)) {
        findings.push({
          code: 'SEC_CREDENTIAL_LEAK',
          severity: 'error',
          file,
          line: lineNo,
          message: `possible ${label} detected (value redacted)`,
        });
        credentialMatched = true;
      }
    }
    if (!credentialMatched) {
      const bearer = BEARER_PATTERN.exec(line);
      if (bearer && !isPlaceholderSecret(bearer[1]) && !isSecretReference(bearer[1])) {
        findings.push({
          code: 'SEC_CREDENTIAL_LEAK',
          severity: 'error',
          file,
          line: lineNo,
          message: 'possible plaintext Bearer token detected (value redacted)',
        });
        credentialMatched = true;
      }
    }
    if (!credentialMatched) {
      const hardcoded = HARDCODED_SECRET_PATTERN.exec(line);
      const unquoted = hardcoded?.[4] !== undefined;
      const value = hardcoded?.[2] ?? hardcoded?.[3] ?? hardcoded?.[4];
      if (value !== undefined && !isPlaceholderSecret(value) && !isSecretReference(value) && readsAsCredential(hardcoded[1], value, unquoted)) {
        findings.push({
          code: 'SEC_CREDENTIAL_LEAK',
          severity: 'error',
          file,
          line: lineNo,
          message: 'possible hardcoded secret literal detected (value redacted)',
        });
      }
    }
  }

  for (const { line, text: logicalText } of foldContinuations(text)) {
    let described = null;
    if (executionThreat(logicalText)) {
      described = 'remote download piped directly to an interpreter or shell';
    } else {
      for (const [pattern, description] of DANGEROUS_EXEC_PATTERNS) {
        if (pattern.test(logicalText)) {
          described = description;
          break;
        }
      }
    }
    if (described !== null) {
      findings.push({
        code: 'SEC_DANGEROUS_PIPE_EXEC',
        severity: 'error',
        file,
        line,
        message: `dangerous execution pattern: ${described}`,
      });
    }
    downloadUrlFindings(logicalText, line, file, { urlAllowlist, strictUrls }, findings);
  }

  if (securityRules && Array.isArray(securityRules.rules) && !matchesAny(securityRules.exclude ?? [], file)) {
    for (const rule of securityRules.rules) {
      if (rule.paths && !matchesAny(rule.paths, file)) continue;
      if (rule.exclude && matchesAny(rule.exclude, file)) continue;
      for (let index = 0; index < rawLines.length; index += 1) {
        rule.regex.lastIndex = 0;
        if (rule.regex.test(rawLines[index])) {
          findings.push({
            code: 'SEC_CUSTOM_RULE_MATCH',
            severity: rule.severity,
            file,
            line: index + 1,
            message: rule.description
              ? `matched security rule ${rule.id}: ${rule.description}`
              : `matched security rule ${rule.id} (value redacted)`,
          });
        }
      }
    }
  }

  return findings;
}
