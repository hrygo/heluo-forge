#!/usr/bin/env node
// AIHUB plugin & Skill release gate CLI (`CORP-DSH-DESIGN-044`).
// Pure offline, zero external runtime dependencies, zero `node:child_process`.

import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ARCHIVE_LIMITS, ArchiveError, readBundleEntries } from '../../scripts/lib/bundle-archive.mjs';
import { ENTERPRISE_BASE, exactEnterpriseVersion } from '../../scripts/lib/forge-dependency-rules.mjs';
import { ZipError, readZipEntries } from '../../scripts/lib/zip-archive.mjs';
import { normalizeHostname, normalizeRegistryPrefix } from './index-format.mjs';
import { auditIndexBytes } from './lib/gate-index.mjs';
import { auditPluginEntries } from './lib/gate-plugin.mjs';
import { buildReport, formatReportHuman } from './lib/gate-report.mjs';
import { SKILL_LIMITS, auditSkillEntries } from './lib/gate-skill.mjs';
import { loadGateDefaults } from './lib/repo-defaults.mjs';
import { compileSecurityRules, normalizeUrlAllowlist } from './lib/security-rules.mjs';

const USAGE = [
  'Usage:',
  '  aihub-gate --version',
  '  aihub-gate --help',
  '  aihub-gate index <index.json> --registry-allowlist <url1,url2> [--base <url>] [--icon-host-allowlist <h1,h2>] [--homepage-host-allowlist <h1,h2>] [--allow-repository] [--json]',
  '  aihub-gate plugin <pkg-dir-or-tgz> [--enterprise-version <ver>] [--enterprise-pkg <path>] [--require-enterprise-peer] [--allow-prerelease] [--json]',
  '  aihub-gate skill <skill-dir-or-zip> [--expected-name <name>] [--url-allowlist <list>] [--strict-urls] [--security-rules <rules.json>] [--max-body-tokens <n>] [--max-body-lines <n>] [--json]',
].join('\n');

function splitAllowlistValues(rawValues, optionName) {
  const items = [];
  for (const raw of rawValues) {
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new Error(`${optionName} must not be empty`);
    }
    const parts = raw.split(',');
    let added = 0;
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed !== '') {
        items.push(trimmed);
        added += 1;
      }
    }
    if (added === 0) throw new Error(`${optionName} must not be empty`);
  }
  return items;
}

function parsePositiveInt(raw, optionName) {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/u.test(raw.trim())) {
    throw new Error(`${optionName} must be a positive integer (got ${JSON.stringify(raw)})`);
  }
  const value = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${optionName} must be a safe positive integer (got ${JSON.stringify(raw)})`);
  }
  return value;
}

function parseHttpBaseUrl(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error('--base must be an absolute http:// or https:// URL');
  let url;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error(`--base must be an absolute URL (got ${JSON.stringify(raw)})`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`--base must use http: or https: (got ${JSON.stringify(raw)})`);
  }
  if (url.username || url.password) {
    throw new Error('--base must not carry credentials');
  }
  return url.href;
}

function parseSubcommandArgs(argv, { valueFlags = [], boolFlags = [], multiValueFlags = [] } = {}) {
  const valueSet = new Set(valueFlags);
  const boolSet = new Set(boolFlags);
  const multiSet = new Set(multiValueFlags);
  const flags = {};
  const positionals = [];

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') return { help: true };
    if (multiSet.has(arg) || valueSet.has(arg)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`option ${arg} requires a value`);
      }
      index += 1;
      if (multiSet.has(arg)) {
        if (!flags[arg]) flags[arg] = [];
        flags[arg].push(value);
      } else {
        if (Object.hasOwn(flags, arg)) throw new Error(`option ${arg} may only be specified once`);
        flags[arg] = value;
      }
      continue;
    }
    if (boolSet.has(arg)) {
      flags[arg] = true;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`unknown option: ${arg}`);
    }
    positionals.push(arg);
  }
  return { help: false, flags, positionals };
}

function emitReport(report, json) {
  if (json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else process.stdout.write(`${formatReportHuman(report)}\n`);
  process.exitCode = report.passed ? 0 : 1;
}

function readDirectoryEntries(rootDir, { skipGit = true, maxFiles, maxTotalBytes, maxFileBytes, maxDepth, symlinkCode }) {
  const entries = [];
  let totalBytes = 0;
  let symlinkFinding = null;
  let limitFinding = null;

  const walk = (dir, relPrefix, depth) => {
    if (symlinkFinding || limitFinding) return;
    const names = readdirSync(dir).sort();
    for (const name of names) {
      if (symlinkFinding || limitFinding) return;
      if (skipGit && relPrefix === '' && name === '.git') continue;
      const full = join(dir, name);
      const rel = relPrefix === '' ? name : `${relPrefix}/${name}`;
      const stat = lstatSync(full);
      if (stat.isSymbolicLink()) {
        const hint = symlinkCode === 'PLUGIN_ARCHIVE_INVALID' && rel.split('/').includes('node_modules')
          ? ' (pass the packed .tgz artifact or a clean pre-pack directory without pnpm node_modules/ symlinks)'
          : '';
        symlinkFinding = {
          code: symlinkCode,
          severity: 'error',
          file: rel,
          message: `symlink is forbidden inside target directory: ${rel}${hint}`,
        };
        return;
      }
      if (stat.isDirectory()) {
        if (maxDepth !== undefined && depth + 1 > maxDepth) {
          limitFinding = {
            code: 'ZIP_LIMIT_EXCEEDED',
            severity: 'error',
            file: rel,
            message: `directory depth exceeds ${maxDepth}`,
          };
          return;
        }
        walk(full, rel, depth + 1);
        continue;
      }
      if (!stat.isFile()) {
        symlinkFinding = {
          code: symlinkCode,
          severity: 'error',
          file: rel,
          message: `non-regular file is forbidden inside target directory: ${rel}`,
        };
        return;
      }
      if (maxFiles !== undefined && entries.length + 1 > maxFiles) {
        limitFinding = {
          code: 'ZIP_LIMIT_EXCEEDED',
          severity: 'error',
          file: rel,
          message: `entry count exceeds ${maxFiles} files`,
        };
        return;
      }
      if (maxFileBytes !== undefined && stat.size > maxFileBytes) {
        limitFinding = {
          code: symlinkCode === 'ZIP_SYMLINK_FORBIDDEN' ? 'ZIP_LIMIT_EXCEEDED' : 'PLUGIN_ARCHIVE_INVALID',
          severity: 'error',
          file: rel,
          message: `file size ${stat.size} bytes exceeds ${maxFileBytes} bytes limit`,
        };
        return;
      }
      totalBytes += stat.size;
      if (maxTotalBytes !== undefined && totalBytes > maxTotalBytes) {
        limitFinding = {
          code: symlinkCode === 'ZIP_SYMLINK_FORBIDDEN' ? 'ZIP_LIMIT_EXCEEDED' : 'PLUGIN_ARCHIVE_INVALID',
          severity: 'error',
          file: '.',
          message: `total directory size ${totalBytes} bytes exceeds ${maxTotalBytes} bytes limit`,
        };
        return;
      }
      entries.push({ path: rel, bytes: readFileSync(full), mode: stat.mode & 0o7777 });
    }
  };

  walk(rootDir, '', 0);
  return { entries, errorFinding: symlinkFinding ?? limitFinding };
}

function readEnterprisePackageMeta(pkgPath) {
  let stat;
  try {
    stat = lstatSync(pkgPath);
  } catch (error) {
    throw new Error(`--enterprise-pkg cannot be read: ${error.message}`);
  }
  if (!stat.isFile()) throw new Error('--enterprise-pkg must point to a package.json or .tgz file');
  let manifest;
  if (pkgPath.toLowerCase().endsWith('.tgz') || pkgPath.toLowerCase().endsWith('.tar.gz')) {
    let entries;
    try {
      entries = readBundleEntries(pkgPath, { withContent: true });
    } catch (error) {
      throw new Error(`--enterprise-pkg tarball is invalid: ${error.message}`);
    }
    const pkgEntry = entries.find((entry) => entry.path === 'package.json');
    if (!pkgEntry) throw new Error('--enterprise-pkg tarball is missing package.json');
    try {
      manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(pkgEntry.content));
    } catch (error) {
      throw new Error(`--enterprise-pkg package.json is invalid JSON: ${error.message}`);
    }
  } else {
    try {
      manifest = JSON.parse(readFileSync(pkgPath, 'utf8'));
    } catch (error) {
      throw new Error(`--enterprise-pkg is not valid JSON: ${error.message}`);
    }
  }
  if (!exactEnterpriseVersion(manifest?.version)) {
    throw new Error(`--enterprise-pkg version must be an exact SemVer (got ${JSON.stringify(manifest?.version)})`);
  }
  return {
    enterprisePackage: typeof manifest.name === 'string' && manifest.name.trim() !== '' ? manifest.name : ENTERPRISE_BASE,
    enterpriseVersion: manifest.version,
    dshEngine: typeof manifest.engines?.dsh === 'string' ? manifest.engines.dsh : undefined,
  };
}

function mapZipError(error, fileLabel) {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ZipError) {
    if (error.code === 'ZIP_TOO_LARGE') return { code: 'ZIP_LIMIT_EXCEEDED', severity: 'error', file: fileLabel, message };
    if (message.includes('not a regular file')) return { code: 'ZIP_SYMLINK_FORBIDDEN', severity: 'error', file: fileLabel, message };
    if (message.includes('unsafe member path') || message.includes('duplicate member')) {
      return { code: 'ZIP_PATH_TRAVERSAL', severity: 'error', file: fileLabel, message };
    }
  }
  return { code: 'ZIP_INVALID_ARCHIVE', severity: 'error', file: fileLabel, message };
}

function runIndex(argv, defaults) {
  const parsed = parseSubcommandArgs(argv, {
    valueFlags: ['--base'],
    multiValueFlags: ['--registry-allowlist', '--icon-host-allowlist', '--homepage-host-allowlist'],
    boolFlags: ['--allow-repository', '--json'],
  });
  if (parsed.help) {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = 0;
    return;
  }
  if (parsed.positionals.length !== 1) throw new Error('index requires exactly one <index.json> path');
  if (!parsed.flags['--registry-allowlist']) throw new Error('index requires --registry-allowlist');
  const allowedRegistries = splitAllowlistValues(parsed.flags['--registry-allowlist'], '--registry-allowlist');
  for (const entry of allowedRegistries) normalizeRegistryPrefix(entry);
  const base = parsed.flags['--base'] !== undefined ? parseHttpBaseUrl(parsed.flags['--base']) : undefined;
  let allowedIconHosts;
  if (parsed.flags['--icon-host-allowlist']) {
    allowedIconHosts = splitAllowlistValues(parsed.flags['--icon-host-allowlist'], '--icon-host-allowlist').map(normalizeHostname);
  }
  let allowedHomepageHosts;
  if (parsed.flags['--homepage-host-allowlist']) {
    allowedHomepageHosts = splitAllowlistValues(parsed.flags['--homepage-host-allowlist'], '--homepage-host-allowlist').map(normalizeHostname);
  }

  const target = parsed.positionals[0];
  let stat;
  try {
    stat = lstatSync(target);
  } catch (error) {
    throw new Error(`cannot access target ${target}: ${error.message}`);
  }
  if (!stat.isFile()) throw new Error(`index target must be a regular file: ${target}`);
  const bytes = new Uint8Array(readFileSync(target));
  const findings = auditIndexBytes(bytes, {
    file: basename(target),
    base,
    allowedRegistries,
    allowedIconHosts,
    allowedHomepageHosts,
    allowRepository: parsed.flags['--allow-repository'] === true,
  });
  const report = buildReport({
    toolVersion: defaults.toolVersion,
    gate: 'index',
    target,
    findings,
  });
  emitReport(report, parsed.flags['--json'] === true);
}

function runPlugin(argv, defaults) {
  const parsed = parseSubcommandArgs(argv, {
    valueFlags: ['--enterprise-version', '--enterprise-pkg'],
    boolFlags: ['--require-enterprise-peer', '--allow-prerelease', '--json'],
  });
  if (parsed.help) {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = 0;
    return;
  }
  if (parsed.positionals.length !== 1) throw new Error('plugin requires exactly one <pkg-dir-or-tgz> path');

  let enterprisePackage = defaults.enterprisePackage ?? ENTERPRISE_BASE;
  let enterpriseVersion = defaults.enterpriseVersion;
  let dshEngine = defaults.dshEngine;
  if (parsed.flags['--enterprise-pkg'] !== undefined) {
    const meta = readEnterprisePackageMeta(parsed.flags['--enterprise-pkg']);
    enterprisePackage = meta.enterprisePackage;
    enterpriseVersion = meta.enterpriseVersion;
    if (meta.dshEngine !== undefined) dshEngine = meta.dshEngine;
  }
  if (parsed.flags['--enterprise-version'] !== undefined) {
    const override = parsed.flags['--enterprise-version'].trim();
    if (!exactEnterpriseVersion(override)) {
      throw new Error(`--enterprise-version must be an exact SemVer (got ${JSON.stringify(override)})`);
    }
    enterpriseVersion = override;
  }

  const target = parsed.positionals[0];
  let stat;
  try {
    stat = lstatSync(target);
  } catch (error) {
    throw new Error(`cannot access target ${target}: ${error.message}`);
  }
  const fileLabel = basename(target);
  let findings;
  if (stat.isSymbolicLink()) {
    findings = [{
      code: 'PLUGIN_ARCHIVE_INVALID',
      severity: 'error',
      file: fileLabel,
      message: 'target path must not be a symbolic link',
    }];
  } else if (stat.isDirectory()) {
    const { entries, errorFinding } = readDirectoryEntries(target, {
      skipGit: true,
      maxTotalBytes: ARCHIVE_LIMITS.totalBytes,
      maxFileBytes: ARCHIVE_LIMITS.fileBytes,
      symlinkCode: 'PLUGIN_ARCHIVE_INVALID',
    });
    findings = errorFinding
      ? [errorFinding]
      : auditPluginEntries(entries, {
        expectedEnterpriseVersion: enterpriseVersion,
        requireEnterprisePeer: parsed.flags['--require-enterprise-peer'] === true,
        allowPrerelease: parsed.flags['--allow-prerelease'] === true,
        archive: false,
        protectedIds: defaults.protectedIds,
        protectedNames: defaults.protectedNames,
      });
  } else if (stat.isFile()) {
    let rawBytes;
    try {
      if (stat.size > ARCHIVE_LIMITS.compressedBytes) {
        findings = [{
          code: 'PLUGIN_ARCHIVE_INVALID',
          severity: 'error',
          file: fileLabel,
          message: `archive size ${stat.size} bytes exceeds ${ARCHIVE_LIMITS.compressedBytes} bytes limit`,
        }];
      } else {
        rawBytes = readFileSync(target);
        const packed = readBundleEntries(rawBytes, { withContent: true });
        const entries = packed.map((entry) => ({
          path: entry.path,
          bytes: new Uint8Array(entry.content),
          mode: Number.parseInt(entry.mode, 8),
        }));
        findings = auditPluginEntries(entries, {
          expectedEnterpriseVersion: enterpriseVersion,
          requireEnterprisePeer: parsed.flags['--require-enterprise-peer'] === true,
          allowPrerelease: parsed.flags['--allow-prerelease'] === true,
          archive: true,
          protectedIds: defaults.protectedIds,
          protectedNames: defaults.protectedNames,
        });
      }
    } catch (error) {
      if (error instanceof ArchiveError) {
        findings = [{
          code: 'PLUGIN_ARCHIVE_INVALID',
          severity: 'error',
          file: fileLabel,
          message: error.message,
        }];
      } else {
        throw error;
      }
    }
  } else {
    throw new Error(`plugin target must be a directory or .tgz file: ${target}`);
  }

  const report = buildReport({
    toolVersion: defaults.toolVersion,
    gate: 'plugin',
    target,
    baseline: {
      enterprisePackage,
      enterpriseVersion,
      dshEngine,
    },
    findings,
  });
  emitReport(report, parsed.flags['--json'] === true);
}

function runSkill(argv, defaults) {
  const parsed = parseSubcommandArgs(argv, {
    valueFlags: ['--expected-name', '--security-rules', '--max-body-tokens', '--max-body-lines'],
    multiValueFlags: ['--url-allowlist'],
    boolFlags: ['--strict-urls', '--json'],
  });
  if (parsed.help) {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = 0;
    return;
  }
  if (parsed.positionals.length !== 1) throw new Error('skill requires exactly one <skill-dir-or-zip> path');

  let expectedName;
  if (parsed.flags['--expected-name'] !== undefined) {
    expectedName = parsed.flags['--expected-name'].trim();
    if (expectedName === '') throw new Error('--expected-name must not be empty');
  }
  let urlAllowlist;
  if (parsed.flags['--url-allowlist']) {
    urlAllowlist = normalizeUrlAllowlist(splitAllowlistValues(parsed.flags['--url-allowlist'], '--url-allowlist'));
  }
  let securityRules;
  if (parsed.flags['--security-rules'] !== undefined) {
    const rulesPath = parsed.flags['--security-rules'];
    let rulesText;
    try {
      rulesText = readFileSync(rulesPath, 'utf8');
    } catch (error) {
      throw new Error(`cannot read --security-rules ${rulesPath}: ${error.message}`);
    }
    securityRules = compileSecurityRules(rulesText, rulesPath);
  }
  const maxBodyTokens = parsed.flags['--max-body-tokens'] !== undefined
    ? parsePositiveInt(parsed.flags['--max-body-tokens'], '--max-body-tokens')
    : 4000;
  const maxBodyLines = parsed.flags['--max-body-lines'] !== undefined
    ? parsePositiveInt(parsed.flags['--max-body-lines'], '--max-body-lines')
    : 500;

  const target = parsed.positionals[0];
  let stat;
  try {
    stat = lstatSync(target);
  } catch (error) {
    throw new Error(`cannot access target ${target}: ${error.message}`);
  }
  const fileLabel = basename(target);
  let findings;
  if (stat.isSymbolicLink()) {
    findings = [{
      code: 'ZIP_SYMLINK_FORBIDDEN',
      severity: 'error',
      file: fileLabel,
      message: 'target path must not be a symbolic link',
    }];
  } else if (stat.isDirectory()) {
    const { entries, errorFinding } = readDirectoryEntries(target, {
      skipGit: true,
      maxFiles: SKILL_LIMITS.maxFiles,
      maxTotalBytes: SKILL_LIMITS.totalBytes,
      maxFileBytes: SKILL_LIMITS.fileBytes,
      maxDepth: SKILL_LIMITS.maxDepth,
      symlinkCode: 'ZIP_SYMLINK_FORBIDDEN',
    });
    findings = errorFinding
      ? [errorFinding]
      : auditSkillEntries(entries, {
        sourceKind: 'directory',
        dirName: basename(resolve(target)),
        expectedName,
        urlAllowlist,
        strictUrls: parsed.flags['--strict-urls'] === true,
        securityRules,
        maxBodyTokens,
        maxBodyLines,
      });
  } else if (stat.isFile()) {
    if (stat.size > SKILL_LIMITS.archiveBytes) {
      findings = [{
        code: 'ZIP_LIMIT_EXCEEDED',
        severity: 'error',
        file: fileLabel,
        message: `zip archive size ${stat.size} bytes exceeds ${SKILL_LIMITS.archiveBytes} bytes (10 MiB) limit`,
      }];
    } else {
      const rawBytes = readFileSync(target);
      try {
        const zipped = readZipEntries(rawBytes, {
          withContent: true,
          limits: {
            archiveBytes: SKILL_LIMITS.archiveBytes,
            totalBytes: SKILL_LIMITS.totalBytes,
            fileBytes: SKILL_LIMITS.fileBytes,
          },
        });
        const entries = zipped
          .filter((entry) => !entry.directory)
          .map((entry) => ({
            path: entry.path,
            bytes: new Uint8Array(entry.content),
            mode: Number.parseInt(entry.mode, 8),
          }));
        findings = auditSkillEntries(entries, {
          sourceKind: 'zip',
          expectedName,
          urlAllowlist,
          strictUrls: parsed.flags['--strict-urls'] === true,
          securityRules,
          maxBodyTokens,
          maxBodyLines,
        });
      } catch (error) {
        if (error instanceof ZipError) findings = [mapZipError(error, fileLabel)];
        else throw error;
      }
    }
  } else {
    throw new Error(`skill target must be a directory or .zip file: ${target}`);
  }

  const report = buildReport({
    toolVersion: defaults.toolVersion,
    gate: 'skill',
    target,
    baseline: securityRules ? { securityRulesCount: securityRules.rules.length } : undefined,
    findings,
  });
  emitReport(report, parsed.flags['--json'] === true);
}

export async function main(argv = process.argv.slice(2)) {
  const defaults = await loadGateDefaults();
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = argv.length === 0 ? 2 : 0;
    return;
  }
  if (argv[0] === '--version' || argv[0] === '-v') {
    process.stdout.write(`aihub-gate ${defaults.toolVersion} (${defaults.enterprisePackage}@${defaults.enterpriseVersion}, dsh=${defaults.dshEngine})\n`);
    process.exitCode = 0;
    return;
  }
  const [command, ...rest] = argv;
  try {
    if (command === 'index') runIndex(rest, defaults);
    else if (command === 'plugin') runPlugin(rest, defaults);
    else if (command === 'skill') runSkill(rest, defaults);
    else throw new Error(`unknown subcommand: ${command}`);
  } catch (error) {
    process.stderr.write(`aihub-gate error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  await main();
}
