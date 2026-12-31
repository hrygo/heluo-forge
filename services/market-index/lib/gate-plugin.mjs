// Pure-memory `plugin` gate kernel (CORP-DSH-DESIGN-044 §6.3).
// Reuses ADR-34 role/gate helpers, `HOST_PEERS` / `peerDependencyErrors`, `OFFICIAL_ROWS`, and `fileLink`.
// Row identities of a patch layer come from `parsePatchBlocks`, which is exact only on the layout
// `auditPatchGrammar` lets through. Zero `node:fs` and zero `node:child_process`.

import { posix } from 'node:path';

import { OFFICIAL_ROWS } from '../../../packages/forge-enterprise-bundle/src/reflow.mjs';
import { fileLink } from '../../../scripts/lib/skill-format.mjs';
import {
  ENGINEERING_SUITE,
  ENTERPRISE_BASE,
  INTERNAL_MEMBERS,
  LEGACY_MARKET,
  embeddedSuiteEntries,
  exactEnterpriseVersion,
  forgePackageRole,
} from '../../../scripts/lib/forge-dependency-rules.mjs';
import { enterpriseGroupErrors } from '../../../scripts/lib/forge-gate-rules.mjs';
import { parsePatchBlocks } from '../../../scripts/lib/patch-layer-blocks.mjs';
import { HOST_PEERS, peerDependencyErrors } from '../../../scripts/lib/peer-rules.mjs';
import { auditPatchGrammar } from './patch-grammar.mjs';
import { sortFindings } from './gate-report.mjs';

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/u;
/**
 * What an inserted row may mount. The runtime hands `name` to `import()` unchanged, so a URL or a
 * path would load code from outside the package: only a bare package specifier (optionally with a
 * subpath) or the group builtin is readable as a dependency of the bundle.
 */
const BARE_SPECIFIER = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(?:\/[A-Za-z0-9._~@-]+)*$/u;
const GROUP_BUILTIN = 'cordis:group';
const LIFECYCLE_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare'];
const DEP_FIELDS = ['dependencies', 'peerDependencies', 'optionalDependencies'];
const UNRESOLVED_SPEC = /^(?:workspace:|file:|link:|git\+|git:|https?:|ftp:|portal:|patch:|npm:)/iu;
const EXACT_DEP_VERSION = /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/u;
const KERNEL_PACKAGE = '@deepseek-ai/dsh';
const BUILD_SDK_PACKAGE = '@heluo/forge-ui';
const EXTRA_PATCH_RE = /^cordis\.patch\..+\.ya?ml$/u;
const SUITE_MEMBERS = new Set(Object.keys(embeddedSuiteEntries));

// Source: `packages/forge-plugin-market/src/validate.mjs` PROTECTED_IDS plus historical CUA rows.
export const HOST_RESERVED_IDS = Object.freeze([
  'forge-iam',
  'forge-policy',
  'dsh-credentials',
  'dsh-sandbox-policy',
  'dsh-permission-presets',
  'cua-macos',
  'cua-windows',
]);

function isSemverRange(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed === '*' || trimmed.startsWith('workspace:') || trimmed.includes('||')) return false;
  return trimmed.split(/\s+/u).every((token) => /^(?:\^|~|>=|<=|>|<|=)?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(token));
}

function isExactStableSemver(value, allowPrerelease = false) {
  if (!exactEnterpriseVersion(value)) return false;
  if (!allowPrerelease && value.includes('-')) return false;
  return true;
}

function decodeUtf8(bytes) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function normalizePath(raw) {
  return String(raw ?? '').replaceAll('\\', '/').replace(/^\.\//u, '');
}

/** Value of a YAML scalar as the runtime reads it: the text between matching quotes, else the text itself. */
function scalarValue(raw) {
  const value = raw.trim();
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}

/** The Loader disables a row on any truthy value, so only the YAML spellings of "false", zero and null are harmless. */
const isTruthyScalar = (value) => value !== '' && !/^(?:false|False|FALSE|~|null|Null|NULL|[+-]?0(?:\.0*)?)$/u.test(value);
const ROW_FLAG_KEYS = Object.freeze({ disabled: /^disabled:[ \t]*(.*)$/u, group: /^group:[ \t]*(.*)$/u });

/**
 * Recursively extract every block `id` and `name` from a `cordis.patch.yml` text
 * using `parsePatchBlocks` (fixes `parsePatchLayer` missing `!!js` / `config:` / `inject:` rows).
 * Exact only on text that passed `auditPatchGrammar`: the caller validates before relying on it.
 * `ownerName` / `ownerGroup` describe the row whose `config:` list holds a row; both are unset for inserted rows.
 */
export function extractPatchIdentities(text, { lineOffset = 0, isTopLevel = true, ownerName, ownerGroup = false } = {}) {
  const { lines, blocks } = parsePatchBlocks(text);
  const results = [];
  for (const block of blocks) {
    const startLine = block.start + 1 + lineOffset;
    const headTrimmed = lines[block.start].replace(/\r$/u, '').trim();
    const blockText = lines.slice(block.start, block.end).join('\n');
    const isInsertBlock = headTrimmed === '- insert:';

    if (isInsertBlock) {
      const innerText = lines.slice(block.start + 1, block.end).join('\n');
      results.push(...extractPatchIdentities(innerText, {
        lineOffset: lineOffset + block.start + 1,
        isTopLevel: false,
        ownerName,
      }));
      continue;
    }

    const childIndent = block.indent + 2;
    const flags = {};
    // `config:` may be the first key of the row (`- config:` with the list on the lines below it).
    let configStart = headTrimmed === '- config:' ? block.start : -1;
    for (let index = block.start + 1; index < block.end; index += 1) {
      const raw = lines[index].replace(/\r$/u, '');
      const trimmed = raw.trim();
      if (trimmed === '' || trimmed.startsWith('#')) continue;
      if (raw.length - raw.trimStart().length !== childIndent) continue;
      if (/^config:\s*$/u.test(trimmed)) configStart = index;
      for (const [flag, pattern] of Object.entries(ROW_FLAG_KEYS)) {
        const match = pattern.exec(trimmed);
        if (match !== null) flags[flag] = scalarValue(match[1]);
      }
    }

    results.push({
      id: block.id,
      name: block.name,
      line: startLine,
      isTopLevel,
      ownerName,
      ownerGroup,
      disabled: flags.disabled !== undefined && isTruthyScalar(flags.disabled),
      group: flags.group !== undefined && isTruthyScalar(flags.group),
      blockText,
    });

    if (configStart !== -1) {
      let configEnd = block.end;
      for (let index = configStart + 1; index < block.end; index += 1) {
        const raw = lines[index].replace(/\r$/u, '');
        const trimmed = raw.trim();
        if (trimmed === '' || trimmed.startsWith('#')) continue;
        const indent = raw.length - raw.trimStart().length;
        if (indent <= childIndent) {
          configEnd = index;
          break;
        }
      }
      const configLines = lines.slice(configStart + 1, configEnd);
      const firstMeaningful = configLines.find((line) => {
        const trimmed = line.replace(/\r$/u, '').trim();
        return trimmed !== '' && !trimmed.startsWith('#');
      });
      if (firstMeaningful && firstMeaningful.trimStart().startsWith('- ')) {
        results.push(...extractPatchIdentities(configLines.join('\n'), {
          lineOffset: lineOffset + configStart + 1,
          isTopLevel: false,
          ownerName: block.name,
          ownerGroup: flags.group !== undefined && isTruthyScalar(flags.group),
        }));
      }
    }
  }
  return results;
}

/**
 * Strip quoted scalar contents and trailing `#` comments so structural YAML checks
 * ignore punctuation inside string values (e.g., `"done!"`) while keeping tags,
 * anchors, aliases, merge keys, and flow syntax visible.
 */
function skeletonYamlLine(rawLine) {
  const line = rawLine.replace(/\r$/u, '');
  let out = '';
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (quote !== null) {
      if (quote === '"' && ch === '\\') {
        index += 1;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && line[index + 1] === "'") {
          index += 1;
          continue;
        }
        quote = null;
        out += ch;
      }
      continue;
    }
    if (ch === '#' && (index === 0 || /\s/u.test(line[index - 1]))) break;
    if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function stripYamlComment(rawLine) {
  const line = rawLine.replace(/\r$/u, '');
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (quote !== null) {
      if (quote === '"' && ch === '\\') {
        index += 1;
        continue;
      }
      if (ch === quote) {
        if (quote === "'" && line[index + 1] === "'") {
          index += 1;
          continue;
        }
        quote = null;
      }
      continue;
    }
    if (ch === '#' && (index === 0 || /\s/u.test(line[index - 1]))) {
      return line.slice(0, index);
    }
    if (ch === '"' || ch === "'") quote = ch;
  }
  return line;
}

function isProtectedPackageName(name, protectedNames) {
  if (typeof name !== 'string' || name === '' || name === GROUP_BUILTIN) return false;
  if (protectedNames.has(name)) return true;
  if (name.startsWith('@deepseek-ai/')) return true;
  if (name === ENTERPRISE_BASE || name.startsWith(`${ENTERPRISE_BASE}/`)) return true;
  if (INTERNAL_MEMBERS.some((member) => name === member || name.startsWith(`${member}/`))) return true;
  if (name === LEGACY_MARKET || name.startsWith(`${LEGACY_MARKET}/`)) return true;
  return false;
}

function isMountableName(name) {
  if (name === GROUP_BUILTIN) return true;
  if (typeof name !== 'string' || name === '' || !BARE_SPECIFIER.test(name)) return false;
  return name.split('/').every((segment) => segment !== '.' && segment !== '..');
}

function validatePatchFile(file, text, { protectedIds, protectedNames, findings }) {
  const lines = String(text).replace(/\r\n?/gu, '\n').split('\n');
  const firstMeaningful = lines.find((line) => {
    const trimmed = stripYamlComment(line).trim();
    return trimmed !== '';
  });
  if (!firstMeaningful || !firstMeaningful.startsWith('- ')) {
    findings.push({
      code: 'PATCH_NOT_ARRAY',
      severity: 'error',
      file,
      line: 1,
      message: 'cordis.patch.yml must be a top-level block-sequence YAML array starting with "- "',
    });
    return;
  }

  // The runtime parses every YAML spelling; the identity reader below is exact on one layout only.
  // Refuse the rest first, so a row can never mean something to the runtime that the reader did not see.
  const grammarProblems = auditPatchGrammar(String(text));
  const grammarReported = new Set(grammarProblems.map((problem) => problem.line));
  for (const problem of grammarProblems) {
    findings.push({
      code: 'PATCH_YAML_SYNTAX_FORBIDDEN',
      severity: 'error',
      file,
      line: problem.line,
      message: `patch layer is outside the supported YAML subset: ${problem.message}`,
    });
  }

  for (let index = 0; index < lines.length; index += 1) {
    const lineNo = index + 1;
    const uncommented = stripYamlComment(lines[index]);
    if (uncommented.trim() === '') continue;
    const skeleton = skeletonYamlLine(lines[index]);
    const trimmedSkel = skeleton.trim();
    // A line the grammar already explained is not reported twice; the checks below cover block-scalar
    // content, which the grammar deliberately leaves alone, and the shapes the grammar lets a value take.
    const unexplained = !grammarReported.has(lineNo);

    if (/^[\[{]/u.test(skeleton)) {
      findings.push({
        code: 'PATCH_NOT_ARRAY',
        severity: 'error',
        file,
        line: lineNo,
        message: 'top-level flow YAML syntax is forbidden; use block sequences',
      });
    } else if (unexplained && (/(?:^|[\s:,\[\]{}])!!?[A-Za-z0-9_<>.,-]+/u.test(skeleton) || /(?:^|[:\-[{,]\s+|\s+)!(?![=])/u.test(skeleton))) {
      findings.push({
        code: 'PATCH_YAML_SYNTAX_FORBIDDEN',
        severity: 'error',
        file,
        line: lineNo,
        message: 'YAML tags (! / !!) are forbidden in plugin patch layers',
      });
    } else if (unexplained && (/(?:^|[\s:,\[\]{}])[&*][A-Za-z0-9_-]+/u.test(skeleton) || /(?:^|\s)<<\s*:/u.test(skeleton))) {
      findings.push({
        code: 'PATCH_YAML_SYNTAX_FORBIDDEN',
        severity: 'error',
        file,
        line: lineNo,
        message: 'YAML anchors, aliases, and merge keys (&, *, <<:) are forbidden in plugin patch layers',
      });
    } else if (unexplained && /^\s*-\s*[\[{]/u.test(skeleton)) {
      findings.push({
        code: 'PATCH_YAML_SYNTAX_FORBIDDEN',
        severity: 'error',
        file,
        line: lineNo,
        message: 'flow-style sequence entries (- { ... } / - [ ... ]) are forbidden in plugin patch layers',
      });
    } else if (unexplained && /(?:^|\s)-?\s*insert\s*:\s*[\[{]/u.test(trimmedSkel)) {
      findings.push({
        code: 'PATCH_YAML_SYNTAX_FORBIDDEN',
        severity: 'error',
        file,
        line: lineNo,
        message: 'flow-style insert value is forbidden in plugin patch layers',
      });
    } else if (/^\s*config\s*:\s*\[/u.test(skeleton) || (/^\s*config\s*:\s*\{/u.test(skeleton) && !/^\s*config\s*:\s*\{\s*\}\s*$/u.test(trimmedSkel))) {
      findings.push({
        code: 'PATCH_YAML_SYNTAX_FORBIDDEN',
        severity: 'error',
        file,
        line: lineNo,
        message: 'flow-style config value (other than empty {}) is forbidden in plugin patch layers',
      });
    }

    if (uncommented.includes('cordis:include')) {
      findings.push({
        code: 'PATCH_INCLUDE_FORBIDDEN',
        severity: 'error',
        file,
        line: lineNo,
        message: 'cordis:include is forbidden in plugin patch layers',
      });
    }

    if (/(?:^|[\s'"=])(?:\.\.[/\\]|\/[^\s'"]|[A-Za-z]:[/\\])/u.test(uncommented)) {
      findings.push({
        code: 'PATCH_UNSAFE_PATH',
        severity: 'error',
        file,
        line: lineNo,
        message: 'patch layer must not reference parent (../), absolute, or Windows drive paths',
      });
    }
  }

  const identities = extractPatchIdentities(text);
  for (const entry of identities) {
    if (entry.isTopLevel && entry.disabled) {
      findings.push({
        code: 'PATCH_DISABLES_ROW',
        severity: 'error',
        file,
        line: entry.line,
        message: `plugin patch must not disable an existing row (disabled is truthy)${entry.id ? ` on row ${JSON.stringify(entry.id)}` : ''}`,
      });
    }
    if (entry.id !== undefined && protectedIds.has(entry.id)) {
      findings.push({
        code: 'PATCH_PROTECTED_ROW_OVERRIDE',
        severity: 'error',
        file,
        line: entry.line,
        message: `patch attempts to override or mount protected row id ${JSON.stringify(entry.id)}`,
      });
    }
    if (isProtectedPackageName(entry.name, protectedNames)) {
      findings.push({
        code: 'PATCH_PROTECTED_ROW_OVERRIDE',
        severity: 'error',
        file,
        line: entry.line,
        message: `patch attempts to mount protected package ${JSON.stringify(entry.name)}`,
      });
    }
    // Rows the Loader mounts: anything an `insert:` list adds, and the children of a group.
    const mounted = !entry.isTopLevel && (entry.ownerName === undefined || entry.ownerName === GROUP_BUILTIN || entry.ownerGroup === true);
    if (mounted && entry.name !== undefined && !isMountableName(entry.name)) {
      findings.push({
        code: 'PATCH_UNSAFE_PATH',
        severity: 'error',
        file,
        line: entry.line,
        message: 'an inserted row must mount a bare package name or cordis:group; paths and URLs are forbidden (value redacted)',
      });
    }
  }
}

function checkDetailDocs(pkg, fileMap, findings) {
  const hasEn = fileMap.has('locale/en.json');
  const hasZh = fileMap.has('locale/zh.json');
  if (!hasEn && !hasZh) return;
  if (hasEn !== hasZh) {
    findings.push({
      code: 'PLUGIN_LOCALE_INCOMPLETE',
      severity: 'error',
      file: hasEn ? 'locale/zh.json' : 'locale/en.json',
      message: 'locale/en.json and locale/zh.json must both be present',
    });
  }
  const detailSeverity = typeof pkg.name === 'string' && pkg.name.startsWith('@heluo/forge-') ? 'error' : 'warning';
  for (const lang of ['zh', 'en']) {
    const localePath = `locale/${lang}.json`;
    const entry = fileMap.get(localePath);
    if (!entry) continue;
    let parsed;
    try {
      parsed = JSON.parse(decodeUtf8(entry.bytes));
    } catch {
      findings.push({
        code: 'PLUGIN_LOCALE_INCOMPLETE',
        severity: 'error',
        file: localePath,
        message: `${localePath} is not valid UTF-8 JSON`,
      });
      continue;
    }
    const title = parsed?.meta?.title;
    const detail = parsed?.meta?.detail;
    if (typeof title !== 'string' || title.trim() === '' || typeof detail !== 'string' || detail.trim() === '') {
      findings.push({
        code: 'PLUGIN_DETAIL_DOC_INVALID',
        severity: detailSeverity,
        file: localePath,
        message: `${localePath} must declare non-empty meta.title and meta.detail`,
      });
      continue;
    }
    const rawDetail = detail.trim();
    if (rawDetail.includes('\\') || rawDetail.startsWith('/') || /^[A-Za-z]:/u.test(rawDetail)) {
      findings.push({
        code: 'PLUGIN_DETAIL_DOC_INVALID',
        severity: detailSeverity,
        file: localePath,
        message: `meta.detail (${JSON.stringify(rawDetail)}) must be a relative POSIX path inside the package`,
      });
      continue;
    }
    const normalizedDetail = posix.normalize(rawDetail.replace(/^\.\//u, ''));
    if (normalizedDetail === '..' || normalizedDetail.startsWith('../')) {
      findings.push({
        code: 'PLUGIN_DETAIL_DOC_INVALID',
        severity: detailSeverity,
        file: localePath,
        message: `meta.detail (${JSON.stringify(rawDetail)}) escapes the package root`,
      });
      continue;
    }
    if (/(?:^|\/)readme\.md$/iu.test(normalizedDetail)) {
      findings.push({
        code: 'PLUGIN_DETAIL_DOC_INVALID',
        severity: detailSeverity,
        file: localePath,
        message: 'meta.detail must point to a dedicated detail document, not README.md',
      });
      continue;
    }
    const detailEntry = fileMap.get(normalizedDetail);
    if (!detailEntry) {
      findings.push({
        code: 'PLUGIN_DETAIL_DOC_INVALID',
        severity: detailSeverity,
        file: localePath,
        message: `meta.detail target ${JSON.stringify(normalizedDetail)} is missing from the package`,
      });
      continue;
    }
    let detailText;
    try {
      detailText = decodeUtf8(detailEntry.bytes);
    } catch {
      findings.push({
        code: 'PLUGIN_DETAIL_DOC_INVALID',
        severity: detailSeverity,
        file: normalizedDetail,
        message: 'detail document is not valid UTF-8',
      });
      continue;
    }
    const [firstHeading] = detailText.split(/\r?\n/u, 1);
    if (firstHeading !== `# ${title}`) {
      findings.push({
        code: 'PLUGIN_DETAIL_DOC_INVALID',
        severity: detailSeverity,
        file: normalizedDetail,
        message: `first line of detail document must equal "# ${title}"`,
      });
    }
    const detailDir = posix.dirname(normalizedDetail);
    for (const match of detailText.matchAll(/!?\[[^\]\n]*\]\(([^)\n]+)\)/gu)) {
      const link = fileLink(match[1]);
      if (!link || link.path === '') continue;
      if (link.path.startsWith('/') || /^[A-Za-z]:/u.test(link.path) || /^(?:file:|~[\\/])/iu.test(link.path) || link.path.includes('\\')) {
        findings.push({
          code: 'PLUGIN_DETAIL_DOC_INVALID',
          severity: detailSeverity,
          file: normalizedDetail,
          message: `detail document link ${JSON.stringify(link.path)} must not escape the package`,
        });
        continue;
      }
      const target = posix.normalize(posix.join(detailDir, link.path));
      if (target === '..' || target.startsWith('../')) {
        findings.push({
          code: 'PLUGIN_DETAIL_DOC_INVALID',
          severity: detailSeverity,
          file: normalizedDetail,
          message: `detail document link ${JSON.stringify(link.path)} escapes the package root`,
        });
      }
    }
  }
}

/**
 * Audit a plugin package supplied as in-memory `VirtualFileEntry[]`.
 *
 * @param {Array<{ path: string, bytes: Uint8Array, mode?: number }>} entries
 * @param {{
 *   expectedEnterpriseVersion?: string,
 *   requireEnterprisePeer?: boolean,
 *   allowPrerelease?: boolean,
 *   archive?: boolean,
 *   protectedIds?: Iterable<string>,
 *   protectedNames?: Iterable<string>,
 * }} [options]
 */
export function auditPluginEntries(entries, options = {}) {
  const findings = [];
  const fileMap = new Map();
  for (const entry of entries) {
    const clean = normalizePath(entry.path);
    fileMap.set(clean, { path: clean, bytes: entry.bytes, mode: entry.mode });
  }
  const packedPaths = [...fileMap.keys()];
  const hasDir = (dir) => packedPaths.some((path) => path.startsWith(`${dir}/`));

  const configuredVersion = options.expectedEnterpriseVersion;
  const requireEnterprisePeerOpt = options.requireEnterprisePeer === true;
  const allowPrerelease = options.allowPrerelease === true;
  const isArchive = options.archive === true;
  const protectedIds = new Set([...OFFICIAL_ROWS, ...HOST_RESERVED_IDS, ...(options.protectedIds ?? [])]);
  const protectedNames = new Set(options.protectedNames ?? []);

  const manifestEntry = fileMap.get('package.json');
  if (!manifestEntry) {
    return sortFindings([{
      code: 'PLUGIN_MANIFEST_MISSING',
      severity: 'error',
      file: 'package.json',
      message: 'missing root package.json',
    }]);
  }
  let pkg;
  try {
    pkg = JSON.parse(decodeUtf8(manifestEntry.bytes));
  } catch (error) {
    return sortFindings([{
      code: 'PLUGIN_MANIFEST_MISSING',
      severity: 'error',
      file: 'package.json',
      message: `invalid package.json: ${error.message}`,
    }]);
  }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
    return sortFindings([{
      code: 'PLUGIN_MANIFEST_MISSING',
      severity: 'error',
      file: 'package.json',
      message: 'package.json must be a JSON object',
    }]);
  }

  const role = forgePackageRole(pkg);
  const isForbiddenForgeLibrary = typeof pkg.name === 'string'
    && (pkg.name === BUILD_SDK_PACKAGE || (pkg.name.startsWith('@heluo/forge-') && pkg.dsh === undefined));
  const roleForbidden = role === 'base' || role === 'internal' || role === 'historical' || isForbiddenForgeLibrary;
  if (roleForbidden) {
    findings.push({
      code: 'PLUGIN_ROLE_FORBIDDEN',
      severity: 'error',
      file: 'package.json',
      message: `package ${JSON.stringify(pkg.name)} (${role ?? 'library'}) cannot be published independently to AIHUB`,
    });
  }

  for (const field of ['name', 'version', 'description']) {
    if (typeof pkg[field] !== 'string' || pkg[field].trim() === '') {
      findings.push({
        code: 'PLUGIN_MISSING_FIELD',
        severity: 'error',
        file: 'package.json',
        message: `package.json requires a non-empty string field "${field}"`,
      });
    }
  }
  if (typeof pkg.name === 'string' && pkg.name.trim() !== '') {
    if (pkg.name.length > 214 || !PACKAGE_NAME.test(pkg.name)) {
      findings.push({
        code: 'PLUGIN_INVALID_NAME',
        severity: 'error',
        file: 'package.json',
        message: `invalid npm package name ${JSON.stringify(pkg.name)}`,
      });
    }
  }
  if (typeof pkg.version === 'string' && pkg.version.trim() !== '') {
    if (!isExactStableSemver(pkg.version, allowPrerelease)) {
      findings.push({
        code: 'PLUGIN_INVALID_VERSION',
        severity: 'error',
        file: 'package.json',
        message: allowPrerelease
          ? `version ${JSON.stringify(pkg.version)} must be an exact SemVer version`
          : `version ${JSON.stringify(pkg.version)} must be an exact stable SemVer version (prerelease requires --allow-prerelease)`,
      });
    }
  }
  if (!isSemverRange(pkg.engines?.dsh)) {
    findings.push({
      code: 'PLUGIN_MISSING_ENGINES_DSH',
      severity: 'error',
      file: 'package.json',
      message: `engines.dsh must be a concrete SemVer range (got ${JSON.stringify(pkg.engines?.dsh)})`,
    });
  }

  for (const script of LIFECYCLE_SCRIPTS) {
    if (typeof pkg.scripts?.[script] === 'string') {
      findings.push({
        code: 'PLUGIN_INSTALL_SCRIPT',
        severity: 'error',
        file: 'package.json',
        message: `lifecycle script "${script}" is forbidden in published plugins`,
      });
    }
  }

  const bundledList = [
    ...(Array.isArray(pkg.bundledDependencies) ? pkg.bundledDependencies : []),
    ...(Array.isArray(pkg.bundleDependencies) ? pkg.bundleDependencies : []),
  ];
  const bundledSet = new Set(bundledList.filter((name) => typeof name === 'string'));

  // Build-time static UI SDK must never remain at runtime.
  for (const field of DEP_FIELDS) {
    if (pkg[field]?.[BUILD_SDK_PACKAGE] !== undefined) {
      findings.push({
        code: 'PLUGIN_BUILD_SDK_RUNTIME_DEP',
        severity: 'error',
        file: 'package.json',
        message: `build-time static SDK ${BUILD_SDK_PACKAGE} must not appear in ${field}`,
      });
    }
  }
  if (bundledSet.has(BUILD_SDK_PACKAGE) || packedPaths.some((path) => path.includes(`node_modules/${BUILD_SDK_PACKAGE}/`))) {
    findings.push({
      code: 'PLUGIN_BUILD_SDK_RUNTIME_DEP',
      severity: 'error',
      file: 'package.json',
      message: `build-time static SDK ${BUILD_SDK_PACKAGE} must not be bundled into the runtime archive`,
    });
  }

  // Kernel package & @deepseek-ai/* bundling checks.
  for (const field of DEP_FIELDS) {
    if (pkg[field]?.[KERNEL_PACKAGE] !== undefined) {
      findings.push({
        code: 'PLUGIN_FORBIDDEN_KERNEL_DEP',
        severity: 'error',
        file: 'package.json',
        message: `must not depend directly on DSH kernel (${field}.${KERNEL_PACKAGE})`,
      });
    }
  }
  for (const bundled of bundledSet) {
    if (bundled.startsWith('@deepseek-ai/')) {
      findings.push({
        code: 'PLUGIN_FORBIDDEN_KERNEL_DEP',
        severity: 'error',
        file: 'package.json',
        message: `must not bundle upstream kernel package ${JSON.stringify(bundled)}`,
      });
    }
  }

  // Unresolved dependency protocols across all runtime dep fields.
  for (const field of DEP_FIELDS) {
    for (const [dep, spec] of Object.entries(pkg[field] ?? {})) {
      if (typeof spec === 'string' && UNRESOLVED_SPEC.test(spec.trim())) {
        findings.push({
          code: 'PLUGIN_UNRESOLVED_DEPENDENCY',
          severity: 'error',
          file: 'package.json',
          message: `${field}.${dep} uses unresolvable protocol spec ${JSON.stringify(spec)}`,
        });
      }
    }
  }

  // Enterprise base / internal member bundling rules (applies to ALL plugins including @corp-dev/*).
  if (!roleForbidden) {
    for (const field of ['dependencies', 'optionalDependencies', 'devDependencies']) {
      if (pkg[field]?.[ENTERPRISE_BASE] !== undefined) {
        findings.push({
          code: 'ADR34_BASE_OR_INTERNAL_BUNDLED',
          severity: 'error',
          file: 'package.json',
          message: `${ENTERPRISE_BASE} must never appear in ${field}`,
        });
      }
    }
    if (bundledSet.has(ENTERPRISE_BASE) || packedPaths.some((path) => path.includes(`node_modules/${ENTERPRISE_BASE}/`))) {
      findings.push({
        code: 'ADR34_BASE_OR_INTERNAL_BUNDLED',
        severity: 'error',
        file: 'package.json',
        message: `${ENTERPRISE_BASE} must never be bundled into another plugin`,
      });
    }
    for (const member of INTERNAL_MEMBERS) {
      const inFields = ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies'].some(
        (field) => pkg[field]?.[member] !== undefined,
      );
      if (inFields || bundledSet.has(member) || packedPaths.some((path) => path.includes(`node_modules/${member}/`))) {
        findings.push({
          code: 'ADR34_BASE_OR_INTERNAL_BUNDLED',
          severity: 'error',
          file: 'package.json',
          message: `must consume ${ENTERPRISE_BASE} service instead of depending on or bundling internal member ${member}`,
        });
      }
    }
    if (role === 'consumer') {
      const isSuite = pkg.name === ENGINEERING_SUITE;
      const forgeDeps = new Set([
        ...Object.keys(pkg.dependencies ?? {}),
        ...bundledSet,
      ]);
      for (const path of packedPaths) {
        const match = /^node_modules\/(@heluo\/forge-[^/]+)\//u.exec(path);
        if (match) forgeDeps.add(match[1]);
      }
      for (const name of forgeDeps) {
        if (!name.startsWith('@heluo/forge-')) continue;
        if (name === ENTERPRISE_BASE || INTERNAL_MEMBERS.includes(name)) continue;
        if (isSuite && SUITE_MEMBERS.has(name)) continue;
        findings.push({
          code: 'ADR34_BASE_OR_INTERNAL_BUNDLED',
          severity: 'error',
          file: 'package.json',
          message: `only ${ENGINEERING_SUITE} may bundle its approved suite members (found ${name})`,
        });
      }
    }
  }

  // ADR-34 peer + cordis:group gate checks.
  const declaresBasePeer = Object.hasOwn(pkg.peerDependencies ?? {}, ENTERPRISE_BASE);
  const requiresEnterprisePeer = !roleForbidden && (role === 'consumer' || requireEnterprisePeerOpt || declaresBasePeer);
  if (requiresEnterprisePeer) {
    const baseSpec = pkg.peerDependencies?.[ENTERPRISE_BASE];
    const baselineConfigured = isExactStableSemver(configuredVersion, allowPrerelease);
    if (baseSpec === undefined) {
      findings.push({
        code: 'ADR34_PEER_MISSING',
        severity: 'error',
        file: 'package.json',
        message: `missing required peerDependencies["${ENTERPRISE_BASE}"] pinned to ${configuredVersion ?? 'the expected enterprise version'}`,
      });
    } else if (!baselineConfigured) {
      // A gate without a baseline would otherwise confirm any peer; there is no built-in default.
      findings.push({
        code: 'ADR34_PEER_MISMATCH',
        severity: 'error',
        file: 'package.json',
        message: configuredVersion === undefined
          ? 'the gate has no expected enterprise version: build the baseline in or pass --enterprise-version'
          : `expected enterprise version ${JSON.stringify(configuredVersion)} contains a prerelease tag (requires --allow-prerelease)`,
      });
    } else if (!isExactStableSemver(baseSpec, allowPrerelease) || baseSpec !== configuredVersion) {
      findings.push({
        code: 'ADR34_PEER_MISMATCH',
        severity: 'error',
        file: 'package.json',
        message: `peerDependencies["${ENTERPRISE_BASE}"] must equal ${configuredVersion} (got ${JSON.stringify(baseSpec)})`,
      });
    }
    // Same predicate as `forgeDependencyErrors`: anything but an explicit `false` makes the peer optional.
    const optional = pkg.peerDependenciesMeta?.[ENTERPRISE_BASE]?.optional;
    if (optional !== undefined && optional !== false) {
      findings.push({
        code: 'ADR34_PEER_MISMATCH',
        severity: 'error',
        file: 'package.json',
        message: `peerDependencies["${ENTERPRISE_BASE}"] must not be marked optional (got ${JSON.stringify(optional)})`,
      });
    }
  }

  // Check remaining peerDependencies / optionalDependencies using shared `peerDependencyErrors`.
  // Strip already-validated `ENTERPRISE_BASE` so `@corp-dev/*` plugins declaring the base peer
  // are never falsely rejected due to `forgePackageRole(pkg) === undefined`.
  if (!roleForbidden) {
    const clonedPkg = { ...pkg };
    if (requiresEnterprisePeer && pkg.peerDependencies && Object.hasOwn(pkg.peerDependencies, ENTERPRISE_BASE)) {
      const nextPeers = { ...pkg.peerDependencies };
      delete nextPeers[ENTERPRISE_BASE];
      clonedPkg.peerDependencies = nextPeers;
    }
    for (const errText of peerDependencyErrors(pkg.name ?? 'plugin', clonedPkg, { prefix: '' })) {
      findings.push({
        code: 'PLUGIN_UNCLOSED_PEER_OR_OPTIONAL',
        severity: 'error',
        file: 'package.json',
        message: errText,
      });
    }
  }

  // Runtime dependencies & bundledDependencies consistency.
  for (const [dep, spec] of Object.entries(pkg.dependencies ?? {})) {
    if (typeof spec !== 'string' || UNRESOLVED_SPEC.test(spec.trim())) continue;
    if (role === 'consumer' || role === 'base') {
      if (!bundledSet.has(dep) || !EXACT_DEP_VERSION.test(spec)) {
        findings.push({
          code: 'PLUGIN_UNRESOLVED_DEPENDENCY',
          severity: 'error',
          file: 'package.json',
          message: `unclosed runtime dependency ${dep} (${JSON.stringify(spec)}) must be pinned exact SemVer and listed in bundledDependencies`,
        });
      }
    } else if (!isSemverRange(spec)) {
      findings.push({
        code: 'PLUGIN_UNRESOLVED_DEPENDENCY',
        severity: 'error',
        file: 'package.json',
        message: `runtime dependency ${dep} must use a valid SemVer range (got ${JSON.stringify(spec)})`,
      });
    }
  }
  for (const bundled of bundledSet) {
    if (pkg.dependencies?.[bundled] === undefined || !fileMap.has(`node_modules/${bundled}/package.json`)) {
      findings.push({
        code: 'PLUGIN_ENTRY_MISSING',
        severity: 'error',
        file: 'package.json',
        message: `bundled dependency ${JSON.stringify(bundled)} is missing from dependencies or node_modules/${bundled}/package.json`,
      });
    }
    if ((role === 'consumer' || role === 'base') && !bundled.startsWith('@heluo/forge-')) {
      findings.push({
        code: 'PLUGIN_UNRESOLVED_DEPENDENCY',
        severity: 'error',
        file: 'package.json',
        message: `forge bundle must not bundle external package ${JSON.stringify(bundled)}`,
      });
    }
  }

  // Entry points: main, bin (with executable bit), exports (recursive conditions).
  const checkEntryTarget = (value, where) => {
    if (typeof value !== 'string') return;
    if (value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/u.test(value)) {
      findings.push({
        code: 'PLUGIN_ENTRY_MISSING',
        severity: 'error',
        file: 'package.json',
        message: `${where} (${JSON.stringify(value)}) must be a relative POSIX path inside the package`,
      });
      return;
    }
    const clean = value.replace(/^\.\//u, '');
    if (clean.includes('*')) {
      const prefix = clean.slice(0, clean.indexOf('*'));
      const dir = (prefix.endsWith('/') ? prefix.slice(0, -1) : prefix.slice(0, Math.max(0, prefix.lastIndexOf('/')))).replace(/^\.\//u, '');
      const normalizedDir = dir === '' ? '' : posix.normalize(dir);
      if (normalizedDir === '..' || normalizedDir.startsWith('../')) {
        findings.push({
          code: 'PLUGIN_ENTRY_MISSING',
          severity: 'error',
          file: 'package.json',
          message: `${where} (${JSON.stringify(value)}) escapes the package root`,
        });
        return;
      }
      if (normalizedDir === '' ? packedPaths.length === 0 : !hasDir(normalizedDir)) {
        findings.push({
          code: 'PLUGIN_ENTRY_MISSING',
          severity: 'error',
          file: 'package.json',
          message: `${where} (${JSON.stringify(value)}) matches no packed directory`,
        });
      }
      return;
    }
    const normalized = posix.normalize(clean);
    if (normalized === '..' || normalized.startsWith('../')) {
      findings.push({
        code: 'PLUGIN_ENTRY_MISSING',
        severity: 'error',
        file: 'package.json',
        message: `${where} (${JSON.stringify(value)}) escapes the package root`,
      });
      return;
    }
    if (!fileMap.has(normalized)) {
      findings.push({
        code: 'PLUGIN_ENTRY_MISSING',
        severity: 'error',
        file: 'package.json',
        message: `${where} (${JSON.stringify(value)}) does not exist in package`,
      });
    }
    return normalized;
  };

  checkEntryTarget(pkg.main, 'main');
  const binEntries = typeof pkg.bin === 'string'
    ? [[pkg.name ?? 'bin', pkg.bin]]
    : pkg.bin && typeof pkg.bin === 'object' ? Object.entries(pkg.bin) : [];
  for (const [binName, target] of binEntries) {
    const resolvedTarget = checkEntryTarget(target, `bin.${binName}`);
    if (resolvedTarget && fileMap.has(resolvedTarget)) {
      const mode = fileMap.get(resolvedTarget).mode;
      if (isArchive && typeof mode === 'number' && (mode & 0o100) === 0) {
        findings.push({
          code: 'PLUGIN_BIN_NOT_EXECUTABLE',
          severity: 'error',
          file: resolvedTarget,
          message: `bin.${binName} must have executable mode bit set (got ${(mode & 0o777).toString(8)})`,
        });
      }
    }
  }
  const walkExports = (value, where) => {
    if (typeof value === 'string') checkEntryTarget(value, where);
    else if (value !== null && typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) walkExports(nested, `${where}[${key}]`);
    }
  };
  walkExports(pkg.exports, 'exports');

  // Locale parity & P10 detail doc checks.
  checkDetailDocs(pkg, fileMap, findings);

  // Forbidden files.
  for (const path of packedPaths) {
    if (path.includes('node_modules/@deepseek-ai/')) {
      findings.push({
        code: 'PLUGIN_FORBIDDEN_FILE',
        severity: 'error',
        file: path,
        message: 'archive must not ship node_modules/@deepseek-ai/*',
      });
    } else if (isArchive && (/(?:^|\/)(?:test|tests|coverage)\//u.test(path) || /(?:^|\/)pnpm-lock\.yaml$/u.test(path) || /\.test\.[^/]+$/u.test(path))) {
      findings.push({
        code: 'PLUGIN_FORBIDDEN_FILE',
        severity: 'error',
        file: path,
        message: 'archive must not ship test, coverage, or lockfile artifacts',
      });
    }
  }

  // Patch layers & ADR-34 gate validation.
  const extraLayers = packedPaths.filter((path) => EXTRA_PATCH_RE.test(path));
  if (role === 'consumer') {
    for (const extra of extraLayers) {
      findings.push({
        code: 'PATCH_EXTRA_LAYER_FORBIDDEN',
        severity: 'error',
        file: extra,
        message: 'downstream plugin must not ship extra cordis.patch.*.yml layers',
      });
    }
  }
  // `dsh.bundle.patch` is one package-relative path or an ordered list of them, and the runtime loads
  // every listed file: a non-`insert` entry overrides an existing row. So every listed file is checked.
  const bundle = pkg.dsh?.bundle;
  const bundleIsManifest = bundle !== null && typeof bundle === 'object' && !Array.isArray(bundle);
  const declaredRaw = bundleIsManifest ? bundle.patch : undefined;
  const declaredList = typeof declaredRaw === 'string'
    ? [declaredRaw]
    : Array.isArray(declaredRaw) && declaredRaw.length > 0 && declaredRaw.every((item) => typeof item === 'string' && item.trim() !== '')
      ? declaredRaw
      : null;
  const declaredPatches = declaredList === null ? [] : declaredList.map(normalizePath);
  const GATE_PATCH = 'cordis.patch.yml';
  const gateDeclared = declaredPatches.length === 1 && declaredPatches[0] === GATE_PATCH;
  const patchFilesToInspect = new Set();
  if (fileMap.has(GATE_PATCH)) patchFilesToInspect.add(GATE_PATCH);
  if (role !== 'consumer') {
    for (const extra of extraLayers) patchFilesToInspect.add(extra);
  }

  if (declaredRaw !== undefined && declaredList === null) {
    findings.push({
      code: requiresEnterprisePeer ? 'ADR34_GATE_INVALID' : 'PLUGIN_ENTRY_MISSING',
      severity: 'error',
      file: 'package.json',
      message: 'dsh.bundle.patch must be a non-empty package-relative path or a list of them',
    });
  }
  if (bundle !== undefined && !bundleIsManifest) {
    findings.push({
      code: 'PLUGIN_ENTRY_MISSING',
      severity: 'error',
      file: 'package.json',
      message: 'dsh.bundle must be an object that declares the patch layers',
    });
  }

  if (!requiresEnterprisePeer) {
    for (const [position, path] of declaredPatches.entries()) {
      const unsafe = path === '' || path.startsWith('/') || path.split('/').some((segment) => segment === '' || segment === '..');
      if (unsafe || !fileMap.has(path)) {
        findings.push({
          code: 'PLUGIN_ENTRY_MISSING',
          severity: 'error',
          file: 'package.json',
          message: `declared dsh.bundle.patch entry ${JSON.stringify(declaredList[position])} ${unsafe
            ? 'must be a relative path inside the package without ".."'
            : 'does not exist in the package'}`,
        });
        continue;
      }
      patchFilesToInspect.add(path);
    }
  } else {
    // Every row an enterprise-gated plugin adds must sit inside its own `cordis:group` gate. A second
    // declared layer could override rows or add ungated ones beside it, so the gate layer is the only one.
    for (const path of declaredPatches) {
      if (fileMap.has(path)) patchFilesToInspect.add(path);
    }
    if (!gateDeclared || !fileMap.has(GATE_PATCH)) {
      findings.push({
        code: 'ADR34_GATE_INVALID',
        severity: 'error',
        file: GATE_PATCH,
        message: `an enterprise-gated plugin must declare dsh.bundle.patch "./${GATE_PATCH}" as its only patch layer and ship that file (declared ${JSON.stringify(declaredRaw ?? null)}, file ${fileMap.has(GATE_PATCH) ? 'present' : 'missing'})`,
      });
    }
  }

  const unreadablePatches = new Set();
  // Without a configured baseline the pin cannot be read either; the ADR34 peer finding already says why.
  const pinVerifiable = isExactStableSemver(configuredVersion, allowPrerelease);
  const gateEntry = requiresEnterprisePeer && gateDeclared && pinVerifiable ? fileMap.get(GATE_PATCH) : undefined;
  if (gateEntry) {
    try {
      const gateText = decodeUtf8(gateEntry.bytes);
      for (const gateError of enterpriseGroupErrors(pkg.name ?? 'plugin', gateText, configuredVersion)) {
        findings.push({
          code: 'ADR34_GATE_INVALID',
          severity: 'error',
          file: GATE_PATCH,
          message: gateError,
        });
      }
    } catch {
      unreadablePatches.add(GATE_PATCH);
      findings.push({
        code: 'PATCH_YAML_SYNTAX_FORBIDDEN',
        severity: 'error',
        file: GATE_PATCH,
        message: 'patch file is not valid UTF-8',
      });
    }
  }

  for (const patchPath of patchFilesToInspect) {
    if (role === 'base' || unreadablePatches.has(patchPath)) continue;
    let patchText;
    try {
      patchText = decodeUtf8(fileMap.get(patchPath).bytes);
    } catch {
      findings.push({
        code: 'PATCH_YAML_SYNTAX_FORBIDDEN',
        severity: 'error',
        file: patchPath,
        message: 'patch file is not valid UTF-8',
      });
      continue;
    }
    validatePatchFile(patchPath, patchText, { protectedIds, protectedNames, findings });
  }

  // Presentation warnings.
  if (typeof pkg.icon !== 'string' || pkg.icon.trim() === '') {
    findings.push({
      code: 'PLUGIN_MISSING_ICON',
      severity: 'warning',
      file: 'package.json',
      message: 'package.json does not declare an icon field',
    });
  } else if (!/^(?:data:|https?:)/iu.test(pkg.icon.trim())) {
    const iconPath = posix.normalize(normalizePath(pkg.icon.trim()));
    if (!fileMap.has(iconPath)) {
      findings.push({
        code: 'PLUGIN_MISSING_ICON',
        severity: 'warning',
        file: 'package.json',
        message: `declared icon ${JSON.stringify(pkg.icon)} does not exist in package`,
      });
    }
  }
  if (!fileMap.has('README.md')) {
    findings.push({
      code: 'PLUGIN_MISSING_README',
      severity: 'warning',
      file: 'README.md',
      message: 'missing root README.md',
    });
  }

  return sortFindings(findings);
}

/** Re-export HOST_PEERS for callers/tests referencing this module. */
export { HOST_PEERS };
