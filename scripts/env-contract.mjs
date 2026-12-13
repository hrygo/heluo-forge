#!/usr/bin/env node
/**
 * Release configuration contract (CORP-DSH-ENG-005 §4).
 *
 * Every release configuration key is declared once, in
 * `services/forge-desktop/enterprise-config.mjs`, and has exactly one entry: the
 * `HELUO_RELEASE_CONFIG` Secret of the GitHub `release-bundle` environment, a JSON document that
 * carries each key under its own name. This command shows that contract and moves the document.
 * It never prints a value: a declaration holds names, kinds and descriptions only.
 *
 *   node scripts/env-contract.mjs report [--json]        list every key with its description: the administrator's checklist
 *   node scripts/env-contract.mjs template [--required]  print the document's skeleton: every key with an empty value
 *   node scripts/env-contract.mjs validate <file>        judge a document with the build's own rules, before it is saved
 *   node scripts/env-contract.mjs stage --output <file>  read the Secret from the environment, judge it and write it for the build
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DECLARED_RELEASE_KEYS,
  DESKTOP_EXTENSION_CONFIG_KEYS,
  DESKTOP_EXTENSION_REGISTRY,
  LEGACY_RELEASE_KEYS,
  RELEASE_CONFIG_SECRET,
  RELEASE_DOCUMENT_KEYS,
  releaseConfigFromJsonText,
} from './lib/release-config.mjs';

const MODULES = Object.freeze({
  IAM: 'packages/forge-core-iam',
  GITEE: 'packages/forge-plugin-gitee',
  DESKTOP: 'services/forge-desktop',
  NETWORK_ZONE: 'scripts（统一构建写入员工包统一配置文件 install 段的输入）',
  BUILD: 'scripts（统一构建自身的输入）',
  XIAOYUAN: 'packages/forge-plugin-xiaoyuan',
  NACOS: 'packages/forge-plugin-skills-manager',
});

/**
 * A value shorter than this is not registered as a mask: a mask of `true` or `stable` would strike
 * the word out of every later line of the job's log.
 */
const MASK_MIN_LENGTH = 8;

/** The contract as data: names, kinds and descriptions, for a tool that reads it. */
export function contract() {
  return {
    schema: 'heluo-release-config-contract/1',
    secret: RELEASE_CONFIG_SECRET,
    declared: DECLARED_RELEASE_KEYS.map(({ key, module, sensitivity, kind, required, ci, reason }) => ({
      key, module, sensitivity, kind, required, ci, ...(reason === undefined ? {} : { reason }),
    })),
    legacy: Object.entries(LEGACY_RELEASE_KEYS).map(([key, { module, ci, sensitivity }]) => ({ key, module, ci, sensitivity })),
    document: [...RELEASE_DOCUMENT_KEYS],
    desktopExtensions: DESKTOP_EXTENSION_REGISTRY.map(({ role, package: packageName, zoneKey }) => ({ role, package: packageName, zoneKey })),
  };
}

const requiredKey = (key) => DECLARED_RELEASE_KEYS.find((entry) => entry.key === key)?.required === true;

/** The document's skeleton: every key the document may carry, with an empty value for the optional ones. */
export function template({ required = false } = {}) {
  const keys = RELEASE_DOCUMENT_KEYS.filter((key) => !required || requiredKey(key));
  return `${JSON.stringify(Object.fromEntries(keys.map((key) => [key, requiredKey(key) ? '<required>' : ''])), null, 2)}\n`;
}

/** The administrator's checklist: every key, whether the document carries it, and what it means. */
function report() {
  const lines = [
    'release configuration contract (names only, never values)',
    `The only entry is the ${RELEASE_CONFIG_SECRET} Secret of the release-bundle environment: one JSON document, each key under its own name.`,
    `declared keys: ${DECLARED_RELEASE_KEYS.length}   legacy keys: ${Object.keys(LEGACY_RELEASE_KEYS).length}   keys the document may carry: ${RELEASE_DOCUMENT_KEYS.length}`,
  ];
  let current = '';
  const row = (key, sensitivity, kind, required, source, description, module) => {
    if (module !== current) {
      current = module;
      lines.push('', `${module} — ${MODULES[module]}`);
    }
    lines.push(`  ${key.padEnd(46)} ${sensitivity.padEnd(7)} ${kind.padEnd(8)} ${required.padEnd(8)} ${source}`);
    lines.push(`      ${description}`);
  };
  for (const entry of DECLARED_RELEASE_KEYS) {
    row(entry.key, entry.sensitivity, entry.kind, entry.required ? 'required' : 'optional',
      entry.ci ? 'document' : `not in CI: ${entry.reason}`, entry.description, entry.module);
  }
  lines.push('', 'legacy keys — declared with a legacy marker: the value is not a scalar yet, or it is not delivered through a credential reference');
  for (const [key, entry] of Object.entries(LEGACY_RELEASE_KEYS)) {
    row(key, entry.sensitivity, '-', 'optional', 'not in CI: the employee build does not read it', entry.description, entry.module);
  }
  lines.push('', `desktop extension registry — the roles ${DESKTOP_EXTENSION_CONFIG_KEYS[0]} may list. Everything the package carries besides the enterprise base is one of these; the employee package builds it and no desktop job builds it again.`);
  for (const { role, package: packageName, zoneKey } of DESKTOP_EXTENSION_REGISTRY) {
    lines.push(`  ${role.padEnd(16)} ${packageName.padEnd(40)} ${zoneKey ? `zone key: ${DESKTOP_EXTENSION_CONFIG_KEYS.find((key) => key.endsWith(`_${role.replaceAll('-', '_').toUpperCase()}_ZONES`))}` : 'runs in both networks'}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Judge a document with the rules the build applies, without building anything. A bad document
 * stops here with the key's name; the value is never part of what is printed.
 */
async function judge(text) {
  const values = releaseConfigFromJsonText(text);
  // Loaded here, not at the top: `report` and `template` answer from the declaration alone.
  const { judgeReleaseConfiguration } = await import('./build-employee-package.mjs');
  judgeReleaseConfiguration({ document: values });
  return values;
}

async function validate(path) {
  if (typeof path !== 'string' || path === '') {
    throw Object.assign(new Error('validate needs the path of a release configuration document'), { code: 'BAD_ARGUMENT' });
  }
  let text;
  try {
    text = readFileSync(resolve(path), 'utf8');
  } catch {
    throw Object.assign(new Error('cannot read the release configuration document; check that it exists and is accessible'), { code: 'CONFIG_UNREADABLE' });
  }
  return judge(text);
}

/** The job summary, one row per module: which keys the document gave. Names only. */
function summaryOf(values) {
  const lines = [
    '## Release configuration', '',
    `The document gives ${Object.keys(values).length} of the ${RELEASE_DOCUMENT_KEYS.length} keys it may carry. Values are not shown.`,
    '', '| Module | Set | Not set |', '|---|---|---|',
  ];
  for (const module of Object.keys(MODULES)) {
    const keys = RELEASE_DOCUMENT_KEYS.filter((key) => DECLARED_RELEASE_KEYS.find((entry) => entry.key === key)?.module === module);
    if (keys.length === 0) continue;
    const set = keys.filter((key) => Object.hasOwn(values, key));
    const names = (list) => (list.length === 0 ? '—' : list.join(', '));
    lines.push(`| ${module} | ${names(set)} | ${names(keys.filter((key) => !set.includes(key)))} |`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The workflow's step before the build: read the Secret, judge it, and hand the build a file.
 * Only this step's process sees the whole document.
 */
function stage(output) {
  if (typeof output !== 'string' || output === '') throw Object.assign(new Error('stage needs --output <file>'), { code: 'BAD_ARGUMENT' });
  const text = process.env[RELEASE_CONFIG_SECRET];
  if (typeof text !== 'string' || text.trim() === '') {
    throw Object.assign(
      new Error(`${RELEASE_CONFIG_SECRET} is not set: save the release configuration document as this Secret of the release-bundle environment`),
      { code: 'CONFIG_UNREADABLE' },
    );
  }
  return judge(text).then((values) => {
    // The runner masks the Secret as one whole string. A value that reached a log line on its own
    // would show, so each one is registered as a mask of its own.
    for (const value of Object.values(values)) {
      for (const form of new Set([value, value.trim()])) {
        if (form.length >= MASK_MIN_LENGTH) process.stdout.write(`::add-mask::${form}\n`);
      }
    }
    writeFileSync(resolve(output), `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    if (typeof process.env.GITHUB_STEP_SUMMARY === 'string') appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryOf(values));
    console.log(`staged ${Object.keys(values).length} of ${RELEASE_DOCUMENT_KEYS.length} release configuration keys`);
  });
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === 'report') {
    if (rest.includes('--json')) process.stdout.write(`${JSON.stringify(contract(), null, 2)}\n`);
    else process.stdout.write(report());
    return;
  }
  if (command === 'template') {
    process.stdout.write(template({ required: rest.includes('--required') }));
    return;
  }
  if (command === 'validate') {
    const values = await validate(rest[0]);
    console.log(`release configuration: ${Object.keys(values).length} of ${RELEASE_DOCUMENT_KEYS.length} keys set, none refused`);
    return;
  }
  if (command === 'stage') {
    const at = rest.indexOf('--output');
    await stage(at === -1 ? undefined : rest[at + 1]);
    return;
  }
  console.error('usage: node scripts/env-contract.mjs report [--json] | template [--required] | validate <file> | stage --output <file>');
  process.exitCode = 1;
}

// The guard compares paths, not the module's URL: a file URL keeps a space
// percent-encoded and puts a slash before a Windows drive letter, and a command
// that compares against it exits 0 without running anything.
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`${error?.code ?? 'FAILED'}: ${error?.message ?? error}`);
    process.exitCode = 1;
  });
}
