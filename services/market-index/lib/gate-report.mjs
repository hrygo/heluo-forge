// Deterministic GateReport builder, UTF-16 code-unit sorter, and renderers
// (CORP-DSH-DESIGN-044 §5.3). Never uses localeCompare.

import { PERSONAL_PATH } from '../../../scripts/lib/skill-format.mjs';
import { HOST_PATH } from '../../../scripts/lib/sensitive-patterns.mjs';

export const SCHEMA_VERSION = 1;

const SEVERITY_RANK = Object.freeze({ error: 0, warning: 1 });

/** The host and personal path rules the scanner reports, applied to every message instead of per rule. */
const SENSITIVE_PATHS = Object.freeze([HOST_PATH, PERSONAL_PATH].map((pattern) => new RegExp(pattern.source, 'gu')));
const PATH_TERMINATOR = /[\s"'`)<>=,;]/u;

/**
 * Replace every host or personal absolute path in a message with `<redacted>`.
 * A finding may quote the text it is about (a link target, a detail path); none of that may reach a CI log.
 */
export function redactSensitivePaths(message) {
  let text = String(message);
  for (const pattern of SENSITIVE_PATHS) {
    for (;;) {
      pattern.lastIndex = 0;
      const match = pattern.exec(text);
      if (match === null) break;
      // Both rules keep the character before the path as context; the path itself starts after it.
      const context = match[1] !== undefined ? match[1].length : /^[\s"'(<=>`]/u.test(match[0]) ? 1 : 0;
      const start = match.index + context;
      let end = start;
      while (end < text.length && !PATH_TERMINATOR.test(text[end])) end += 1;
      if (end === start) break;
      text = `${text.slice(0, start)}<redacted>${text.slice(end)}`;
    }
  }
  return text;
}

/** Strict UTF-16 code-unit comparison (locale-independent). */
export function compareCodeUnit(a, b) {
  const left = String(a ?? '');
  const right = String(b ?? '');
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Normalize a finding object and force POSIX separators on `file`. */
export function normalizeFinding(finding) {
  const normalized = {
    code: String(finding.code),
    severity: finding.severity === 'warning' ? 'warning' : 'error',
    file: String(finding.file ?? '').replaceAll('\\', '/'),
    message: redactSensitivePaths(finding.message),
  };
  if (Number.isInteger(finding.line) && finding.line > 0) {
    normalized.line = finding.line;
  }
  return normalized;
}

/** Sort findings deterministically by severity, file, numeric line, code, message. */
export function sortFindings(findings) {
  return findings.map(normalizeFinding).sort((a, b) => {
    const sev = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sev !== 0) return sev;
    const file = compareCodeUnit(a.file, b.file);
    if (file !== 0) return file;
    const line = (a.line ?? -1) - (b.line ?? -1);
    if (line !== 0) return line;
    const code = compareCodeUnit(a.code, b.code);
    if (code !== 0) return code;
    return compareCodeUnit(a.message, b.message);
  });
}

function cleanBaseline(raw) {
  if (!raw || typeof raw !== 'object') return undefined;
  const baseline = {};
  for (const key of ['enterprisePackage', 'enterpriseVersion', 'dshEngine', 'securityRulesCount']) {
    if (raw[key] !== undefined) baseline[key] = raw[key];
  }
  return Object.keys(baseline).length > 0 ? baseline : undefined;
}

/** Build a deterministic GateReport (schemaVersion: 1). */
export function buildReport({ toolVersion, gate, target, baseline, findings }) {
  const sorted = sortFindings(findings);
  let errors = 0;
  let warnings = 0;
  for (const item of sorted) {
    if (item.severity === 'error') errors += 1;
    else warnings += 1;
  }
  const cleanedBaseline = cleanBaseline(baseline);
  return {
    schemaVersion: SCHEMA_VERSION,
    toolVersion: String(toolVersion),
    gate,
    target: String(target),
    passed: errors === 0,
    ...(cleanedBaseline === undefined ? {} : { baseline: cleanedBaseline }),
    summary: { errors, warnings },
    findings: sorted,
  };
}

/** Render a concise human-readable report for terminal / CI logs. */
export function formatReportHuman(report) {
  const lines = [];
  const verdict = report.passed ? 'PASS' : 'BLOCK';
  lines.push(`${verdict}: ${report.gate} ${report.target} (errors=${report.summary.errors}, warnings=${report.summary.warnings})`);
  if (report.baseline) {
    const parts = [];
    if (report.baseline.enterprisePackage && report.baseline.enterpriseVersion) {
      parts.push(`${report.baseline.enterprisePackage}@${report.baseline.enterpriseVersion}`);
    }
    if (report.baseline.dshEngine) parts.push(`dsh=${report.baseline.dshEngine}`);
    if (report.baseline.securityRulesCount !== undefined) parts.push(`securityRules=${report.baseline.securityRulesCount}`);
    if (parts.length > 0) lines.push(`baseline: ${parts.join(', ')}`);
  }
  for (const finding of report.findings) {
    const location = finding.line !== undefined ? `${finding.file}:${finding.line}` : finding.file;
    lines.push(`- [${finding.severity}] ${finding.code} ${location}: ${finding.message}`);
  }
  return lines.join('\n');
}
