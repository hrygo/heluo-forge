// Pure-memory `skill` gate kernel (CORP-DSH-DESIGN-044 §6.4).
// Zero `node:fs` calls and zero `node:child_process` imports (safe for #1191 build-time esbuild bundling).

import { posix, win32 } from 'node:path';

import { fileLink, parseFrontmatter } from '../../../scripts/lib/skill-format.mjs';
import { collectHeadingSlugsFromText, unfenced } from '../../../scripts/lib/doc-rules.mjs';
import { estimateWeightedV1Tokens } from '../../../scripts/lib/resident-context-meter.mjs';
import { sortFindings } from './gate-report.mjs';
import { MAX_TEXT_SCAN_BYTES, scanTextSecurity } from './security-rules.mjs';

export const SKILL_LIMITS = Object.freeze({
  archiveBytes: 10 * 1024 * 1024,
  totalBytes: 32 * 1024 * 1024,
  fileBytes: 10 * 1024 * 1024,
  skillMdBytes: 256 * 1024,
  skillMdSoftBytes: 32 * 1024,
  maxFiles: 1000,
  maxPathLength: 512,
  maxDepth: 64,
});

const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/u;
const SKILL_NAME_MAX = 64;
const SKILL_DESCRIPTION_MAX = 1024;
const TEXT_EXTENSIONS = new Set([
  '.md', '.sh', '.bash', '.zsh', '.py', '.js', '.ts', '.mjs', '.cjs', '.jsx', '.tsx',
  '.json', '.yaml', '.yml', '.txt', '.ps1', '.psm1', '.bat', '.cmd', '.toml', '.ini',
  '.env', '.xml', '.svg', '.html', '.css', '.sql',
]);
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;
const EXAMPLE_HEADING_RE = /(?:示例|example|usage|用法|场景)/iu;
const SCENARIO_ARROW_RE = /(?:^[-*]\s+.*(?:→|->)|^\|.*(?:→|->).*\|)/mu;
const BINARY_PROBE_BYTES = 8192;

function isLocalOnlyLink(targetPath) {
  return win32.isAbsolute(targetPath) || /^(?:file:|[a-z]:|~[\\/])/iu.test(targetPath);
}

function isKnownTextFile(path, bytes) {
  const ext = posix.extname(path).toLowerCase();
  if (TEXT_EXTENSIONS.has(ext)) return true;
  return bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21;
}

function checkPortablePath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath === '' || rawPath.includes('\0') || rawPath.includes('\\')) {
    return 'unsafe path separator or NUL byte';
  }
  if (rawPath.startsWith('/') || /^[A-Za-z]:/u.test(rawPath)) {
    return 'absolute or Windows drive path is forbidden';
  }
  if (/[\x00-\x1f\x7f]/u.test(rawPath)) {
    return 'path contains ASCII control characters';
  }
  const segments = rawPath.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      return 'path contains empty, ".", or ".." segment';
    }
    if (WINDOWS_RESERVED_NAME.test(segment)) {
      return `path segment ${JSON.stringify(segment)} is a Windows reserved device name`;
    }
  }
  return null;
}

function countH1(body) {
  let count = 0;
  for (const line of unfenced(body)) {
    if (/^#[ \t]+\S/u.test(line)) count += 1;
  }
  return count;
}

function hasFencedCode(body) {
  return /^\s*(?:`{3,}|~{3,})/mu.test(body);
}

function hasExampleHeading(body) {
  for (const line of unfenced(body)) {
    const heading = /^#{2,3}[ \t]+(.+?)\s*$/u.exec(line);
    if (heading && EXAMPLE_HEADING_RE.test(heading[1])) return true;
  }
  return false;
}

function rawFrontmatterText(text) {
  const normalized = text.replace(/\r\n?/gu, '\n');
  if (!normalized.startsWith('---\n')) return '';
  const lines = normalized.split('\n');
  const close = lines.indexOf('---', 1);
  if (close === -1) return '';
  return lines.slice(1, close).join('\n');
}

function decodeTextEntry(relPath, bytes, findings) {
  const knownText = isKnownTextFile(relPath, bytes);
  if (bytes.byteLength >= 2) {
    const isUtf16Le = bytes[0] === 0xff && bytes[1] === 0xfe;
    const isUtf16Be = bytes[0] === 0xfe && bytes[1] === 0xff;
    if (isUtf16Le || isUtf16Be) {
      if (!knownText) return { text: null, skip: true };
      findings.push({
        code: 'SKILL_TEXT_ENCODING_INVALID',
        severity: 'error',
        file: relPath,
        message: `text/script file uses ${isUtf16Le ? 'UTF-16LE' : 'UTF-16BE'} BOM; portable skills must use UTF-8 without NUL bytes`,
      });
      if (bytes.byteLength > MAX_TEXT_SCAN_BYTES) {
        findings.push({
          code: 'SKILL_TEXT_FILE_TOO_LARGE',
          severity: 'error',
          file: relPath,
          message: `text file size ${bytes.byteLength} bytes exceeds ${MAX_TEXT_SCAN_BYTES} bytes scan limit`,
        });
        return { text: null, skip: true };
      }
      // Still decode UTF-16 in memory so hidden security payloads are exposed.
      const body = bytes.subarray(2);
      const normalized = isUtf16Be ? swapBytePairs(body) : body;
      const decoded = new TextDecoder('utf-16le', { fatal: false }).decode(normalized);
      return { text: decoded, skip: false };
    }
  }

  if (knownText) {
    const hasNul = bytes.includes(0);
    if (hasNul) {
      findings.push({
        code: 'SKILL_TEXT_ENCODING_INVALID',
        severity: 'error',
        file: relPath,
        message: 'text/script file contains raw NUL bytes; portable skills must use UTF-8 without NUL bytes',
      });
      if (bytes.byteLength > MAX_TEXT_SCAN_BYTES) {
        findings.push({
          code: 'SKILL_TEXT_FILE_TOO_LARGE',
          severity: 'error',
          file: relPath,
          message: `text file size ${bytes.byteLength} bytes exceeds ${MAX_TEXT_SCAN_BYTES} bytes scan limit`,
        });
        return { text: null, skip: true };
      }
      return { text: new TextDecoder('utf-8', { fatal: false }).decode(bytes), skip: false };
    }
    if (bytes.byteLength > MAX_TEXT_SCAN_BYTES) {
      findings.push({
        code: 'SKILL_TEXT_FILE_TOO_LARGE',
        severity: 'error',
        file: relPath,
        message: `text file size ${bytes.byteLength} bytes exceeds ${MAX_TEXT_SCAN_BYTES} bytes scan limit`,
      });
      return { text: null, skip: true };
    }
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), skip: false };
    } catch {
      findings.push({
        code: 'SKILL_TEXT_ENCODING_INVALID',
        severity: 'error',
        file: relPath,
        message: 'text/script file is not valid UTF-8',
      });
      return { text: null, skip: true };
    }
  }

  // Non-text extension without `#!` shebang: skip binary assets detected by NUL in first 8 KiB.
  if (bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)) return { text: null, skip: true };
  if (bytes.byteLength > MAX_TEXT_SCAN_BYTES) {
    findings.push({
      code: 'SKILL_TEXT_FILE_TOO_LARGE',
      severity: 'error',
      file: relPath,
      message: `file size ${bytes.byteLength} bytes exceeds ${MAX_TEXT_SCAN_BYTES} bytes scan limit`,
    });
    return { text: null, skip: true };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), skip: false };
  } catch {
    return { text: null, skip: true };
  }
}

function swapBytePairs(bytes) {
  const even = bytes.length - (bytes.length % 2);
  const out = new Uint8Array(even);
  for (let i = 0; i < even; i += 2) {
    out[i] = bytes[i + 1];
    out[i + 1] = bytes[i];
  }
  return out;
}

function isFinderMetadata(path) {
  return path === '__MACOSX' || path.startsWith('__MACOSX/') || posix.basename(path) === '.DS_Store';
}

function resolveSkillLayout(entries, sourceKind) {
  const paths = entries.map((entry) => entry.path);
  if (paths.includes('SKILL.md')) {
    return { rootPrefix: '', topDir: null };
  }
  if (sourceKind === 'directory') {
    return null;
  }
  const topSegments = new Set(paths.map((p) => p.split('/')[0]));
  if (topSegments.size !== 1) return null;
  const [onlyTop] = topSegments;
  if (paths.includes(`${onlyTop}/SKILL.md`)) {
    return { rootPrefix: `${onlyTop}/`, topDir: onlyTop };
  }
  return null;
}

function checkMarkdownLinks(mdPath, mdText, allPaths, markdownTexts, slugCache, findings) {
  const dir = posix.dirname(mdPath);
  const lines = unfenced(mdText);
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx];
    for (const match of line.matchAll(/!?\[[^\]\n]*\]\(([^)\n]+)\)/gu)) {
      const link = fileLink(match[1]);
      if (!link) continue;
      const lineNo = lineIdx + 1;
      if (link.path !== '') {
        if (link.path.includes('\0') || link.path.includes('\\') || isLocalOnlyLink(link.path) || link.path.startsWith('/')) {
          findings.push({
            code: 'SKILL_BROKEN_LINK',
            severity: 'error',
            file: mdPath,
            line: lineNo,
            message: `link ${JSON.stringify(link.path)} escapes skill root or uses local-only path`,
          });
          continue;
        }
      }
      const target = link.path === ''
        ? mdPath
        : posix.normalize(posix.join(dir, link.path));
      if (target === '..' || target.startsWith('../') || target.startsWith('/')) {
        findings.push({
          code: 'SKILL_BROKEN_LINK',
          severity: 'error',
          file: mdPath,
          line: lineNo,
          message: `link ${JSON.stringify(link.path)} escapes the skill root`,
        });
        continue;
      }
      const existsFile = allPaths.has(target);
      const existsDir = !existsFile && [...allPaths].some((p) => p.startsWith(`${target}/`));
      if (!existsFile && !existsDir) {
        findings.push({
          code: 'SKILL_BROKEN_LINK',
          severity: 'error',
          file: mdPath,
          line: lineNo,
          message: `referenced path ${JSON.stringify(link.path)} does not exist`,
        });
        continue;
      }
      if (link.fragment !== '') {
        if (!target.endsWith('.md') || !markdownTexts.has(target)) {
          findings.push({
            code: 'SKILL_BROKEN_LINK',
            severity: 'error',
            file: mdPath,
            line: lineNo,
            message: `fragment "#${link.fragment}" targets a non-Markdown or unreadable file ${JSON.stringify(target)}`,
          });
          continue;
        }
        let slugs = slugCache.get(target);
        if (!slugs) {
          slugs = collectHeadingSlugsFromText(markdownTexts.get(target));
          slugCache.set(target, slugs);
        }
        if (!slugs.has(link.fragment)) {
          findings.push({
            code: 'SKILL_BROKEN_LINK',
            severity: 'error',
            file: mdPath,
            line: lineNo,
            message: `fragment "#${link.fragment}" matches no heading in ${JSON.stringify(target)}`,
          });
        }
      }
    }
  }
}

/**
 * Audit a Skill supplied as in-memory `VirtualFileEntry[]`.
 *
 * @param {Array<{ path: string, bytes: Uint8Array, mode?: number }>} entries
 * @param {{
 *   sourceKind?: 'directory' | 'zip',
 *   dirName?: string,
 *   expectedName?: string,
 *   urlAllowlist?: { hosts: Set<string>, prefixes: Array<{ origin: string, pathname: string }> },
 *   strictUrls?: boolean,
 *   securityRules?: object,
 *   maxBodyTokens?: number,
 *   maxBodyLines?: number,
 * }} [options]
 */
export function auditSkillEntries(entries, options = {}) {
  const findings = [];
  const sourceKind = options.sourceKind ?? 'zip';
  const maxBodyTokens = options.maxBodyTokens ?? 4000;
  const maxBodyLines = options.maxBodyLines ?? 500;
  const seenLower = new Map();
  let totalBytes = 0;
  let validPathEntries = [];

  if (entries.length > SKILL_LIMITS.maxFiles) {
    findings.push({
      code: 'ZIP_LIMIT_EXCEEDED',
      severity: 'error',
      file: '.',
      message: `entry count ${entries.length} exceeds the ${SKILL_LIMITS.maxFiles} file limit`,
    });
  }

  for (const entry of entries) {
    const rawPath = String(entry.path ?? '');
    const cleaned = rawPath.replace(/^\.\//u, '');
    const pathProblem = checkPortablePath(cleaned);
    if (pathProblem) {
      findings.push({
        code: 'ZIP_PATH_TRAVERSAL',
        severity: 'error',
        file: cleaned.replaceAll('\\', '/'),
        message: pathProblem,
      });
      continue;
    }
    if (cleaned.length > SKILL_LIMITS.maxPathLength) {
      findings.push({
        code: 'ZIP_LIMIT_EXCEEDED',
        severity: 'error',
        file: cleaned,
        message: `path length ${cleaned.length} exceeds ${SKILL_LIMITS.maxPathLength} characters`,
      });
    }
    const depth = cleaned.split('/').length - 1;
    if (depth > SKILL_LIMITS.maxDepth) {
      findings.push({
        code: 'ZIP_LIMIT_EXCEEDED',
        severity: 'error',
        file: cleaned,
        message: `directory depth ${depth} exceeds ${SKILL_LIMITS.maxDepth}`,
      });
    }
    const lower = cleaned.toLowerCase();
    if (seenLower.has(lower)) {
      findings.push({
        code: 'ZIP_PATH_TRAVERSAL',
        severity: 'error',
        file: cleaned,
        message: `case-insensitive duplicate path collides with ${JSON.stringify(seenLower.get(lower))}`,
      });
      continue;
    }
    seenLower.set(lower, cleaned);
    if (entry.bytes.byteLength > SKILL_LIMITS.fileBytes) {
      findings.push({
        code: 'ZIP_LIMIT_EXCEEDED',
        severity: 'error',
        file: cleaned,
        message: `file size ${entry.bytes.byteLength} bytes exceeds ${SKILL_LIMITS.fileBytes} bytes limit`,
      });
    }
    totalBytes += entry.bytes.byteLength;
    validPathEntries.push({ path: cleaned, bytes: entry.bytes, mode: entry.mode });
  }

  if (totalBytes > SKILL_LIMITS.totalBytes) {
    findings.push({
      code: 'ZIP_LIMIT_EXCEEDED',
      severity: 'error',
      file: '.',
      message: `total unpacked size ${totalBytes} bytes exceeds ${SKILL_LIMITS.totalBytes} bytes limit`,
    });
  }

  const effectiveEntries = sourceKind === 'zip'
    ? validPathEntries.filter((entry) => !isFinderMetadata(entry.path))
    : validPathEntries;
  const layout = resolveSkillLayout(effectiveEntries, sourceKind);
  if (!layout) {
    findings.push({
      code: 'SKILL_MD_MISSING',
      severity: 'error',
      file: 'SKILL.md',
      message: 'SKILL.md not found at root or inside a unique top-level directory',
    });
    return sortFindings(findings);
  }

  const normalizedEntries = effectiveEntries.map((entry) => ({
    path: layout.rootPrefix ? entry.path.slice(layout.rootPrefix.length) : entry.path,
    bytes: entry.bytes,
    mode: entry.mode,
  }));
  const allPaths = new Set(normalizedEntries.map((entry) => entry.path));
  const markdownTexts = new Map();
  const byteByPath = new Map();

  for (const entry of normalizedEntries) {
    byteByPath.set(entry.path, entry.bytes);
    const { text } = decodeTextEntry(entry.path, entry.bytes, findings);
    if (text === null) continue;
    if (entry.path.toLowerCase().endsWith('.md')) markdownTexts.set(entry.path, text);
    findings.push(...scanTextSecurity(text, entry.path, {
      securityRules: options.securityRules,
      urlAllowlist: options.urlAllowlist,
      strictUrls: options.strictUrls === true,
    }));
  }

  const skillMdBytes = byteByPath.get('SKILL.md');
  if (skillMdBytes.byteLength > SKILL_LIMITS.skillMdBytes) {
    findings.push({
      code: 'SKILL_MD_MISSING',
      severity: 'error',
      file: 'SKILL.md',
      message: `SKILL.md size ${skillMdBytes.byteLength} bytes exceeds ${SKILL_LIMITS.skillMdBytes} bytes limit`,
    });
    return sortFindings(findings);
  }

  const skillText = markdownTexts.get('SKILL.md');
  if (skillText === undefined) {
    return sortFindings(findings);
  }

  const rawFm = rawFrontmatterText(skillText);
  const descriptionUsesBlockScalar = /^description:[ \t]*[>|][+-]?[ \t]*$/mu.test(rawFm);
  const parsed = parseFrontmatter(skillText, { allowBlockScalars: true });
  if (parsed.error !== undefined) {
    findings.push({
      code: 'SKILL_FRONTMATTER_INVALID',
      severity: 'error',
      file: 'SKILL.md',
      line: 1,
      message: parsed.error,
    });
    return sortFindings(findings);
  }

  const name = parsed.fields.get('name');
  if (typeof name !== 'string' || name.length === 0) {
    findings.push({
      code: 'SKILL_NAME_INVALID',
      severity: 'error',
      file: 'SKILL.md',
      message: 'frontmatter requires a non-empty "name"',
    });
  } else if (name.length > SKILL_NAME_MAX) {
    findings.push({
      code: 'SKILL_NAME_INVALID',
      severity: 'error',
      file: 'SKILL.md',
      message: `name length ${name.length} exceeds ${SKILL_NAME_MAX} UTF-16 code units`,
    });
  } else if (!SKILL_NAME_PATTERN.test(name)) {
    findings.push({
      code: 'SKILL_NAME_INVALID',
      severity: 'error',
      file: 'SKILL.md',
      message: `name ${JSON.stringify(name)} must be lowercase kebab-case`,
    });
  } else {
    if (layout.topDir !== null && name !== layout.topDir) {
      findings.push({
        code: 'SKILL_NAME_INVALID',
        severity: 'error',
        file: 'SKILL.md',
        message: `name ${JSON.stringify(name)} does not match archive top-level directory ${JSON.stringify(layout.topDir)}`,
      });
    }
    if (sourceKind === 'directory') {
      const targetName = options.expectedName ?? options.dirName;
      if (targetName && name !== targetName) {
        findings.push({
          code: 'SKILL_NAME_INVALID',
          severity: 'error',
          file: 'SKILL.md',
          message: `name ${JSON.stringify(name)} does not match expected name ${JSON.stringify(targetName)}`,
        });
      }
    } else if (options.expectedName && name !== options.expectedName) {
      findings.push({
        code: 'SKILL_NAME_INVALID',
        severity: 'error',
        file: 'SKILL.md',
        message: `name ${JSON.stringify(name)} does not match --expected-name ${JSON.stringify(options.expectedName)}`,
      });
    }
  }

  const description = parsed.fields.get('description');
  if (descriptionUsesBlockScalar) {
    findings.push({
      code: 'SKILL_DESCRIPTION_INVALID',
      severity: 'error',
      file: 'SKILL.md',
      message: 'description must be a single logical line, not a YAML block scalar',
    });
  } else if (typeof description !== 'string' || description.trim().length === 0) {
    findings.push({
      code: 'SKILL_DESCRIPTION_INVALID',
      severity: 'error',
      file: 'SKILL.md',
      message: 'frontmatter requires a non-empty "description"',
    });
  } else if (description.length > SKILL_DESCRIPTION_MAX) {
    findings.push({
      code: 'SKILL_DESCRIPTION_INVALID',
      severity: 'error',
      file: 'SKILL.md',
      message: `description length ${description.length} exceeds ${SKILL_DESCRIPTION_MAX} UTF-16 code units`,
    });
  }

  const h1Count = countH1(parsed.body);
  if (h1Count !== 1) {
    findings.push({
      code: 'SKILL_H1_COUNT_INVALID',
      severity: 'error',
      file: 'SKILL.md',
      message: `expected exactly one H1 heading in SKILL.md body, found ${h1Count}`,
    });
  }

  const slugCache = new Map();
  for (const [mdPath, mdText] of markdownTexts) {
    checkMarkdownLinks(mdPath, mdText, allPaths, markdownTexts, slugCache, findings);
  }

  // Soft quality warnings.
  const bodyTokens = estimateWeightedV1Tokens(parsed.body);
  const nonEmptyLines = parsed.body.split(/\r?\n/u).filter((line) => line.trim() !== '').length;
  if (bodyTokens > maxBodyTokens || nonEmptyLines > maxBodyLines || skillMdBytes.byteLength > SKILL_LIMITS.skillMdSoftBytes) {
    findings.push({
      code: 'SKILL_BODY_OVER_BUDGET',
      severity: 'warning',
      file: 'SKILL.md',
      message: `SKILL.md body exceeds recommended budget (tokens=${bodyTokens}/${maxBodyTokens}, nonEmptyLines=${nonEmptyLines}/${maxBodyLines}, bytes=${skillMdBytes.byteLength}/${SKILL_LIMITS.skillMdSoftBytes}); consider splitting details into references/`,
    });
  }

  const hasPositiveExamples = /^positive_examples\s*:/mu.test(rawFm);
  const docsForExamples = [parsed.body];
  for (const [mdPath, mdText] of markdownTexts) {
    if (mdPath.startsWith('references/')) docsForExamples.push(mdText);
  }
  const hasExamples = hasPositiveExamples
    || docsForExamples.some((doc) => hasExampleHeading(doc) || hasFencedCode(doc) || SCENARIO_ARROW_RE.test(unfenced(doc).join('\n')));
  if (!hasExamples) {
    findings.push({
      code: 'SKILL_MISSING_EXAMPLES',
      severity: 'warning',
      file: 'SKILL.md',
      message: 'missing usage examples section, fenced code block, positive_examples, or scenario->tool mapping',
    });
  }

  return sortFindings(findings);
}
