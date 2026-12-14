#!/usr/bin/env node
/**
 * Release configuration contract (CORP-DSH-ENG-005 §4).
 *
 * Every release configuration key is declared once, in
 * `services/forge-desktop/enterprise-config.mjs`, and has exactly one entry: the
 * `HELUO_RELEASE_CONFIG` Secret of the GitHub `release-bundle` environment, a JSON document in
 * two parts, `common` and `plugin`, a section per namespace under its part and each key at the
 * path its declaration names. This command shows that
 * contract and moves the document. It never prints a value: a declaration holds names, kinds and
 * descriptions only.
 *
 *   node scripts/env-contract.mjs report [--json]        list every section and key with its description: the administrator's checklist
 *   node scripts/env-contract.mjs template [--required]  print the document's skeleton: every key with an empty value
 *   node scripts/env-contract.mjs types                  print the document's shape as a TypeScript declaration, checked in under docs/contracts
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
  RELEASE_DOCUMENT_PARTS,
  RELEASE_DOCUMENT_SECTIONS,
  RELEASE_SECRETS,
  releaseConfigFromJsonText,
  releaseDocumentPathOf,
  releaseDocumentText,
  releaseEntryOf,
} from './lib/release-config.mjs';

const BUILD_TITLE = 'scripts（统一构建自身的输入）';
const UNOWNED_TITLE = '没有归属的键：只供安装器探测，不属于任何插件';
/** What each part of the document holds, as the report's heading says. */
const PART_TITLES = Object.freeze({
  common: '不属于任何插件的取值：出包自己的输入、桌面壳的设置与网络判定入口',
  plugin: '插件自己的取值，一个插件一段',
});
/** Where the type declaration is checked in, and the command that writes it. */
export const TYPES_PATH = 'docs/contracts/release-config.d.ts';

/**
 * A value shorter than this is not registered as a mask: a mask of `true` or `stable` would strike
 * the word out of every later line of the job's log.
 */
const MASK_MIN_LENGTH = 8;

const declaredOrLegacy = (key) => DECLARED_RELEASE_KEYS.find((entry) => entry.key === key) ?? LEGACY_RELEASE_KEYS[key];
const isLegacy = (key) => DECLARED_RELEASE_KEYS.every(({ key: declared }) => declared !== key);
const carried = (section) => section.leaves.filter(({ ci }) => ci);

/** The contract as data: names, paths, kinds and descriptions, for a tool that reads it. */
export function contract() {
  const withPath = ({ key, ...entry }) => ({ key, ...(releaseDocumentPathOf(key) === undefined ? {} : { path: releaseDocumentPathOf(key) }), ...entry });
  return {
    schema: 'heluo-release-config-contract/3',
    secret: RELEASE_CONFIG_SECRET,
    declared: DECLARED_RELEASE_KEYS.map(({ key, module, sensitivity, kind, required, ci, reason }) => withPath({
      key, module, sensitivity, kind, required, ci, ...(reason === undefined ? {} : { reason }),
    })),
    legacy: Object.entries(LEGACY_RELEASE_KEYS).map(([key, { module, ci, sensitivity }]) => withPath({ key, module, ci, sensitivity })),
    document: [...RELEASE_DOCUMENT_KEYS],
    parts: [...RELEASE_DOCUMENT_PARTS],
    sections: RELEASE_DOCUMENT_SECTIONS.map(({ under, name, namespace, owner, leaves }) => ({
      under, name, namespace, owner,
      leaves: leaves.map(({ key, path, ci, reason }) => ({ key, path, ci, ...(reason === undefined ? {} : { reason }) })),
    })),
    desktopExtensions: DESKTOP_EXTENSION_REGISTRY.map(({ role, package: packageName, zoneKey }) => ({ role, package: packageName, zoneKey })),
  };
}

const requiredKey = (key) => DECLARED_RELEASE_KEYS.find((entry) => entry.key === key)?.required === true;

/** The document's skeleton: every key the document may carry, with an empty value for the optional ones. */
export function template({ required = false } = {}) {
  const keys = RELEASE_DOCUMENT_KEYS.filter((key) => !required || requiredKey(key));
  return releaseDocumentText(Object.fromEntries(keys.map((key) => [key, requiredKey(key) ? '<required>' : ''])));
}

/** A property as TypeScript writes it: an identifier as it is, any other name in quotes. */
const propertyName = (step) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(step) ? step : JSON.stringify(step));
/** A one-line documentation comment: a description cannot end it early or break it. */
const comment = (text) => `/** ${text.replaceAll('*/', '*\\/').replace(/\s*\n\s*/gu, ' ')} */`;
const SECRETS_TITLE = '这个分组的密钥：不进包内配置文件，随员工包以加密文件交付，安装时按引用名写入凭据库，引用名的得出见文件开头';

/**
 * The document's shape as a TypeScript declaration: every key the document may carry at its path,
 * each with its description, a required one without a question mark. It is generated from the
 * declaration and checked in under `docs/contracts/`, for the administrator and the developer to
 * read; nothing is type-checked with it, since the Secret is JSON and `validate` judges a value.
 * Only the two parts are named types: the rest is one tree, so it reads like the JSON it describes.
 * A section is titled by what the declaration says it is, then by what owns it; a namespace that
 * says nothing is titled by its owner alone.
 *
 * @param {{sections?: typeof RELEASE_DOCUMENT_SECTIONS}} [options] the sections to declare; a test hands in others
 */
export function types({ sections = RELEASE_DOCUMENT_SECTIONS } = {}) {
  const lines = [
    '/**',
    ' * 发布配置文档的形状（CORP-DSH-ENG-005 §4）。',
    ' *',
    ` * 由 \`node scripts/env-contract.mjs types\` 从声明 \`services/forge-desktop/enterprise-config.mjs\` 生成，不手改：`,
    ` * 改声明，再运行 \`node scripts/env-contract.mjs types > ${TYPES_PATH}\`。`,
    ' * 这里只有名称与说明，没有取值。取值是 GitHub `release-bundle` 环境的 Secret `HELUO_RELEASE_CONFIG`，',
    ' * 一份同形状的 JSON：分 `common` 与 `plugin` 两部分，每个键一个字符串，没有问号的键必填。',
    ' * 要填写的骨架由 `node scripts/env-contract.mjs template` 给出，保存前用',
    ' * `node scripts/env-contract.mjs validate <文件>` 核对。',
    ' *',
    ' * 密钥只写在所属分组的 `secrets` 里，排在各分组的最后：属于某个网络的放在那个网络里，如',
    ' * `plugin.xiaoyuan.office.secrets.pulsarToken`；属于插件整体的放在它那一段里，如 `plugin.iam.secrets.clientSecret`。',
    ' * 密钥不进包内的配置文件，随员工包以加密文件交付，安装时按引用名写入凭据库。引用名由路径得出：',
    ' * 去掉 `secrets` 是它在密钥清单里的名字，前面加上命名空间并改成小写下划线，就是引用名，',
    ' * 如 `xiaoyuan_office_pulsar_token`。',
    ' */',
    'export interface ReleaseConfig {',
  ];
  const emit = (leaves, from, depth) => {
    const pad = '  '.repeat(depth);
    const written = new Set();
    for (const leaf of leaves) {
      const step = leaf.steps[from];
      if (written.has(step)) continue;
      written.add(step);
      const here = leaves.filter((candidate) => candidate.steps[from] === step);
      const name = propertyName(step);
      if (leaf.steps.length === from + 1) {
        const { description, required } = releaseEntryOf(leaf.key);
        lines.push(`${pad}${comment(`${description}${required ? '（必填）' : ''}`)}`, `${pad}${name}${required ? '' : '?'}: string;`);
      } else {
        // Of the groups only `secrets` says what it is: a section does, below, where it opens.
        if (step === RELEASE_SECRETS) lines.push(`${pad}${comment(SECRETS_TITLE)}`);
        lines.push(`${pad}${name}?: {`);
        emit(here, from + 1, depth + 1);
        lines.push(`${pad}};`);
      }
    }
  };
  for (const part of RELEASE_DOCUMENT_PARTS) {
    lines.push(`  ${comment(PART_TITLES[part])}`, `  ${part}?: {`);
    for (const { name, leaves, description, owner } of sections.filter((section) => section.under === part)) {
      // A section with nothing the document may carry is not in the document, so not in its shape.
      const carried = leaves.filter(({ ci }) => ci);
      if (carried.length === 0) continue;
      const title = description === undefined ? owner ?? '' : `${description}${owner === null ? '' : `（${owner}）`}`;
      if (title !== '') lines.push(`    ${comment(title)}`);
      lines.push(`    ${propertyName(name)}?: {`);
      emit(carried, 0, 3);
      lines.push('    };');
    }
    lines.push('  };');
  }
  lines.push('}');
  return `${lines.join('\n')}\n`;
}

/** The administrator's checklist: every section, every key at its path, and what it means. */
function report() {
  const lines = [
    'release configuration contract (names only, never values)',
    `The only entry is the ${RELEASE_CONFIG_SECRET} Secret of the release-bundle environment: one JSON document in two parts, common for what belongs to no plugin and plugin with a section per plugin, each key at its path.`,
    'Parts and sections follow the declaration; a key is written at <part>.<section>.<path>.',
    'A plugin\'s section is its configuration as the plugin itself names it: the package carries it as it is written, without the secrets, which travel in the secrets manifest.',
    'A secret sits in the secrets group of the block it belongs to, a network\'s token in that network, and nowhere else: the package delivers it under the reference that follows from its place, as dev.secrets.pulsarToken under xiaoyuan_dev_pulsar_token.',
    'A value that differs by network is written under its network, dev or office: the package carries both, and the plugin uses the one for the network the installer found.',
    `The shape of the document with every description is ${TYPES_PATH}, printed by: node scripts/env-contract.mjs types`,
    `declared keys: ${DECLARED_RELEASE_KEYS.length}   legacy keys: ${Object.keys(LEGACY_RELEASE_KEYS).length}   keys the document may carry: ${RELEASE_DOCUMENT_KEYS.length}`,
    'Each row is the key at its path in the document, then its sensitivity, kind, whether it is required and where it may come from;',
    'the last line of a row names the HELUO_ key the environment and the KEY=VALUE file of a local drill still use.',
  ];
  for (const part of RELEASE_DOCUMENT_PARTS) {
    lines.push('', `${part} — ${PART_TITLES[part]}`);
    let first = true;
    for (const { under, name, namespace, owner, leaves } of RELEASE_DOCUMENT_SECTIONS) {
      if (under !== part) continue;
      const title = namespace === 'build' ? BUILD_TITLE : owner ?? UNOWNED_TITLE;
      lines.push(...(first ? [] : ['']), `  ${under}.${name} — ${title}`);
      first = false;
      if (leaves.every(({ key }) => isLegacy(key))) {
        lines.push('    legacy keys — declared with a legacy marker: the value is not a scalar yet, or it is not delivered through a credential reference');
      }
      for (const { key, path, ci, reason } of leaves) {
        const entry = declaredOrLegacy(key);
        lines.push(`    ${path.padEnd(44)} ${entry.sensitivity.padEnd(7)} ${String(entry.kind ?? '-').padEnd(8)} ${(entry.required ? 'required' : 'optional').padEnd(8)} ${ci ? 'document' : `not in document: ${reason}`}`);
        lines.push(`        ${entry.description}`);
        lines.push(`        key ${key}`);
      }
    }
  }
  const zonePath = (role) => releaseDocumentPathOf(DESKTOP_EXTENSION_CONFIG_KEYS.find((key) => key.endsWith(`_${role.replaceAll('-', '_').toUpperCase()}_ZONES`)));
  lines.push('', `desktop extension registry — the roles ${releaseDocumentPathOf(DESKTOP_EXTENSION_CONFIG_KEYS[0])} may list. Everything the package carries besides the enterprise base is one of these; the employee package builds it and no desktop job builds it again.`);
  for (const { role, package: packageName, zoneKey } of DESKTOP_EXTENSION_REGISTRY) {
    lines.push(`  ${role.padEnd(16)} ${packageName.padEnd(40)} ${zoneKey ? `zones: ${zonePath(role)}` : 'runs in both networks'}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Judge a document with the rules the build applies, without building anything. A bad document
 * stops here with the key's path in the document; the value is never part of what is printed.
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

/** The job summary, one row per section: which keys the document gave, at their paths. Names only. */
function summaryOf(values) {
  const lines = [
    '## Release configuration', '',
    `The document gives ${Object.keys(values).length} of the ${RELEASE_DOCUMENT_KEYS.length} keys it may carry. Values are not shown.`,
    '', '| Section | Set | Not set |', '|---|---|---|',
  ];
  for (const { under, name, leaves } of RELEASE_DOCUMENT_SECTIONS) {
    const keys = carried({ leaves });
    if (keys.length === 0) continue;
    const set = keys.filter(({ key }) => Object.hasOwn(values, key));
    const paths = (list) => (list.length === 0 ? '—' : list.map(({ path }) => path).join(', '));
    lines.push(`| ${under}.${name} | ${paths(set)} | ${paths(keys.filter((leaf) => !set.includes(leaf)))} |`);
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
    // The build reads the document in the shape the Secret has: two parts, a section per namespace.
    writeFileSync(resolve(output), releaseDocumentText(values), { mode: 0o600, flag: 'wx' });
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
  if (command === 'types') {
    process.stdout.write(types());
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
  console.error('usage: node scripts/env-contract.mjs report [--json] | template [--required] | types | validate <file> | stage --output <file>');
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
