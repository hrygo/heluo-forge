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
 *   node scripts/env-contract.mjs schema                 print the document's shape as a JSON Schema, checked in under docs/contracts
 *   node scripts/env-contract.mjs validate <file>        judge a document with the build's own rules, before it is saved
 *   node scripts/env-contract.mjs stage --output <file>  read the Secret from the environment, judge it and write it for the build
 *
 * `validate` and `stage` take `--build-config <file>`, the repository's build configuration of a
 * rehearsal: which extensions the package carries comes from `deploy/build.json` of this checkout,
 * and a document is judged against that list. The workflow names no file and reads the checkout's.
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BUILD_CONFIG_PATH,
  DECLARED_RELEASE_KEYS,
  DESKTOP_EXTENSION_REGISTRY,
  buildConfigFromJsonText,
  extensionZonesPath,
  LEGACY_RELEASE_KEYS,
  RELEASE_CONFIG_SECRET,
  RELEASE_DOCUMENT_KEYS,
  RELEASE_DOCUMENT_PARTS,
  RELEASE_DOCUMENT_SECTIONS,
  RELEASE_SECRETS,
  releaseConfigFromJsonText,
  releaseDocumentText,
  releaseEntryOf,
  releaseSectionPath,
} from './lib/release-config.mjs';

const BUILD_TITLE = 'scripts（统一构建自身的输入）';
const UNOWNED_TITLE = '没有归属的键：只供安装器探测，不属于任何插件';
/** What each part of the document holds, as the report's heading says. */
const PART_TITLES = Object.freeze({
  common: '不属于任何插件的取值：出包自己的输入、桌面壳的设置与网络判定入口',
  plugin: '插件自己的取值，一个插件一段',
});
/** Where the document's JSON Schema is checked in, and the command that writes it. */
export const SCHEMA_PATH = 'docs/contracts/release-config.schema.json';
/** The dialect the schema is written in: the current JSON Schema, which an editor completes and checks a document with. */
export const SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

/**
 * A value shorter than this is not registered as a mask: a mask of `true` or `stable` would strike
 * the word out of every later line of the job's log.
 */
const MASK_MIN_LENGTH = 8;

const declaredOrLegacy = (path) => DECLARED_RELEASE_KEYS.find((entry) => entry.path === path) ?? LEGACY_RELEASE_KEYS[path];
const isLegacy = (path) => Object.hasOwn(LEGACY_RELEASE_KEYS, path);
const carried = (section) => section.leaves.filter(({ ci }) => ci);

/** The contract as data: paths, kinds and descriptions, for a tool that reads it. */
export function contract() {
  return {
    schema: 'heluo-release-config-contract/5',
    secret: RELEASE_CONFIG_SECRET,
    buildConfig: BUILD_CONFIG_PATH,
    declared: DECLARED_RELEASE_KEYS.map(({ path, namespace, sensitivity, kind, required, ci, reason }) => ({
      path, namespace, sensitivity, kind, required, ci, ...(reason === undefined ? {} : { reason }),
    })),
    legacy: Object.entries(LEGACY_RELEASE_KEYS).map(([path, { namespace, ci, sensitivity }]) => ({ path, namespace, ci, sensitivity })),
    document: [...RELEASE_DOCUMENT_KEYS],
    parts: [...RELEASE_DOCUMENT_PARTS],
    sections: RELEASE_DOCUMENT_SECTIONS.map(({ under, name, namespace, owner, leaves }) => ({
      under, name, namespace, owner,
      leaves: leaves.map(({ path, ci, reason }) => ({ path, ci, ...(reason === undefined ? {} : { reason }) })),
    })),
    desktopExtensions: DESKTOP_EXTENSION_REGISTRY.map(({ role, package: packageName, directory, zoneKey }) => ({ role, package: packageName, directory, zoneKey })),
  };
}

const requiredKey = (path) => DECLARED_RELEASE_KEYS.find((entry) => entry.path === path)?.required === true;

/** The document's skeleton: every key the document may carry, with an empty value for the optional ones. */
export function template({ required = false } = {}) {
  const keys = RELEASE_DOCUMENT_KEYS.filter((path) => !required || requiredKey(path));
  return releaseDocumentText(Object.fromEntries(keys.map((path) => [path, requiredKey(path) ? '<required>' : ''])));
}

/**
 * The document's shape as a JSON Schema: every key the document may carry at its path, a string
 * with its description, and a required one in `required`. Nothing else may be written anywhere:
 * a typo, a key the document cannot carry and a value that is not a string are each marked. It is
 * generated from the declaration and checked in under `docs/contracts/`, for the administrator:
 * with `"$schema"` pointing at a copy of it, the editor completes the key names and checks the
 * document as it is written. It states the shape and the descriptions, no more. A value is judged
 * by `validate` with the build's own rules, and so is everything that depends on another key, as
 * the keys Xiaoyuan needs once the extension list names it, which are those of the networks its
 * zone key leaves it.
 *
 * Only the two parts and the sections are definitions; the groups inside a section are written
 * where they sit, so a section reads like the JSON it describes. A section says what it is, then
 * what owns it; a namespace that says nothing is titled by its owner alone.
 *
 * @param {{sections?: typeof RELEASE_DOCUMENT_SECTIONS}} [options] the sections to describe; a test hands in others
 */
export function schema({ sections = RELEASE_DOCUMENT_SECTIONS } = {}) {
  const sectionOf = (name) => sections.find((section) => section.name === name);
  /** How the secrets of a group reach the credential store: each under the reference that follows from its place, or the one a field of its owner's configuration names. */
  const deliveredBy = (section, leaves) => leaves.map(({ path }) => {
    const { ref, refField } = releaseEntryOf(path);
    return ref === undefined ? `安装时按 ${releaseSectionPath(section.namespace)}.${refField} 给出的引用名写入凭据库` : `安装时按引用 ${ref} 写入凭据库`;
  }).join('、');
  /** One object of the document: its leaves as string properties, its groups as objects, `secrets` last in every block. */
  const objectOf = (section, leaves, from) => {
    const properties = {};
    const required = [];
    const written = new Set();
    for (const leaf of leaves) {
      const step = leaf.steps[from];
      if (written.has(step)) continue;
      written.add(step);
      const here = leaves.filter((candidate) => candidate.steps[from] === step);
      if (leaf.steps.length === from + 1) {
        const { description, required: mandatory } = releaseEntryOf(leaf.path);
        properties[step] = {
          type: 'string',
          ...(mandatory ? { minLength: 1, pattern: '\\S' } : {}),
          description,
        };
        if (mandatory) required.push(step);
      } else {
        // Of the groups only `secrets` says what it is: a section does, in its own definition.
        const said = step === RELEASE_SECRETS
          ? { description: `这个分组的密钥：不进包内配置文件，随员工包以加密文件交付，${deliveredBy(section, here)}` }
          : {};
        const child = objectOf(section, here, from + 1);
        properties[step] = { type: 'object', ...said, ...child };
        if (child.required !== undefined) required.push(step);
      }
    }
    return { properties, ...(required.length === 0 ? {} : { required }), additionalProperties: false };
  };
  // The parts come first among the definitions, then each section in the order it is written.
  const definitions = Object.fromEntries(RELEASE_DOCUMENT_PARTS.map((part) => [part, null]));
  for (const part of RELEASE_DOCUMENT_PARTS) {
    const properties = {};
    const partRequired = [];
    for (const section of sections.filter((candidate) => candidate.under === part)) {
      // A section with nothing the document may carry is not in the document, so not in its shape.
      const carried = section.leaves.filter(({ ci }) => ci);
      if (carried.length === 0) continue;
      const { name, description, owner } = section;
      const title = description === undefined ? owner ?? '' : `${description}${owner === null ? '' : `（${owner}）`}`;
      const shape = objectOf(section, carried, 0);
      definitions[name] = { type: 'object', ...(title === '' ? {} : { description: title }), ...shape };
      properties[name] = { $ref: `#/$defs/${name}` };
      if (shape.required !== undefined) partRequired.push(name);
    }
    definitions[part] = {
      type: 'object',
      description: PART_TITLES[part],
      properties,
      ...(partRequired.length === 0 ? {} : { required: partRequired }),
      additionalProperties: false,
    };
  }
  const rootRequired = RELEASE_DOCUMENT_PARTS.filter((part) => definitions[part].required !== undefined);
  return {
    $schema: SCHEMA_DIALECT,
    title: 'Heluo Forge 发布配置文档',
    description: [
      'GitHub `release-bundle` 环境的 Secret `HELUO_RELEASE_CONFIG` 的取值，这里只有名称与说明，没有取值。',
      '分 `common` 与 `plugin` 两部分，一个命名空间一段，每个键一个字符串，写在 `required` 里的键必填；可选键不写即未配置，空白字符串与未写相同。',
      `由 \`node scripts/env-contract.mjs schema\` 从声明 \`services/forge-desktop/enterprise-config.mjs\` 生成，不手改：改声明，再运行 \`node scripts/env-contract.mjs schema > ${SCHEMA_PATH}\`。`,
      '要填写的骨架由 `node scripts/env-contract.mjs template` 给出。这里只有形状与说明：取值是否被接受由 `node scripts/env-contract.mjs validate <文件>` 按出包自己的规则判定，取决于别的键的规则也只在那里，如仓库构建配置文件 `deploy/build.json` 的 `build.desktopExtensions` 列出 `forge-plugin-xiaoyuan` 时小原的键必须齐全，几个键看它的 `extensionZones.forge-plugin-xiaoyuan`。哪些扩展随包写在那个文件里，不在这份文档里。',
      '密钥只写在所属分组的 `secrets` 里，排在各分组的最后：属于某个网络的放在那个网络里，如 `plugin.xiaoyuan.office.secrets.pulsarToken`；属于插件整体的放在它那一段里，如 `plugin.iam.secrets.clientSecret`。',
    ].join('\n\n'),
    type: 'object',
    properties: {
      $schema: {
        type: 'string',
        description: '这份文档自己形状的 JSON Schema 的地址，只给编辑器用：有了它，编辑器补全键名并标出写错的键与多出来的键。构建不读它，保存为 Secret 时可以留着。',
      },
      ...Object.fromEntries(RELEASE_DOCUMENT_PARTS.map((part) => [part, { $ref: `#/$defs/${part}` }])),
    },
    ...(rootRequired.length === 0 ? {} : { required: rootRequired }),
    additionalProperties: false,
    $defs: definitions,
  };
}

/** The schema as the command prints it and the repository keeps it. */
const schemaText = () => `${JSON.stringify(schema(), null, 2)}\n`;

/** The administrator's checklist: every section, every key at its path, and what it means. */
function report() {
  const lines = [
    'release configuration contract (names only, never values)',
    `The only entry is the ${RELEASE_CONFIG_SECRET} Secret of the release-bundle environment: one JSON document in two parts, common for what belongs to no plugin and plugin with a section per plugin, each key at its path.`,
    'Parts and sections follow the declaration; a key is written at <part>.<section>.<path>.',
    'A plugin\'s section is its configuration as the plugin itself names it: the package carries it as it is written, without the secrets, which travel in the secrets manifest.',
    'A secret sits in the secrets group of the block it belongs to, a network\'s token in that network, and nowhere else: the package delivers it under the reference that follows from its place, as dev.secrets.pulsarToken under xiaoyuan_dev_pulsar_token.',
    'A value that differs by network is written under its network, dev or office: the package carries both, and the plugin uses the one for the network the installer found.',
    `Which extensions the package carries is not a key of the document: it is the repository's build configuration, ${BUILD_CONFIG_PATH}, written by its plugin directory under packages/, as forge-plugin-xiaoyuan, or by its full package name. The zone keys are build.extensionZones.<plugin directory>. A document is judged against that list with the same rules. The values an extension needs stay in the document.`,
    `The shape of the document with every description is ${SCHEMA_PATH}, printed by: node scripts/env-contract.mjs schema`,
    'Write "$schema" at the top of the document, pointing at a copy of that file, and an editor completes the key names and marks what is out of shape.',
    `declared keys: ${DECLARED_RELEASE_KEYS.length}   legacy keys: ${Object.keys(LEGACY_RELEASE_KEYS).length}   keys the document may carry: ${RELEASE_DOCUMENT_KEYS.length}`,
    'Each row is the key at its path in the document, then its sensitivity, kind, whether it is required and where it may come from.',
    'A key has this one name: the document, a KEY=VALUE file of a local drill and every refusal name it by the same path.',
  ];
  for (const part of RELEASE_DOCUMENT_PARTS) {
    lines.push('', `${part} — ${PART_TITLES[part]}`);
    let first = true;
    for (const { under, name, namespace, owner, leaves } of RELEASE_DOCUMENT_SECTIONS) {
      if (under !== part) continue;
      const title = namespace === 'build' ? BUILD_TITLE : owner ?? UNOWNED_TITLE;
      lines.push(...(first ? [] : ['']), `  ${under}.${name} — ${title}`);
      first = false;
      if (leaves.every(({ path }) => isLegacy(path))) {
        lines.push('    legacy keys — declared with a legacy marker: the value is not a scalar yet, or it is not delivered through a credential reference');
      }
      for (const { path, ci, reason } of leaves) {
        const entry = declaredOrLegacy(path);
        lines.push(`    ${path.padEnd(44)} ${entry.sensitivity.padEnd(7)} ${String(entry.kind ?? '-').padEnd(8)} ${(entry.required ? 'required' : 'optional').padEnd(8)} ${ci ? 'document' : `not in document: ${reason}`}`);
        lines.push(`        ${entry.description}`);
      }
    }
  }
  lines.push('', `desktop extension registry — the plugins build.desktopExtensions of ${BUILD_CONFIG_PATH} may list, by their directory under packages/. Everything the package carries besides the enterprise base is one of these; the employee package builds it and no desktop job builds it again. A key of an extension the list leaves out is left out of the package, not refused.`);
  for (const { package: packageName, directory, zoneKey } of DESKTOP_EXTENSION_REGISTRY) {
    lines.push(`  ${directory.padEnd(28)} ${packageName.padEnd(40)} ${zoneKey ? `zones: build.${extensionZonesPath(directory)}` : 'runs in both networks'}`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Judge a document with the rules the build applies, without building anything. A bad document
 * stops here with the key's path in the document; the value is never part of what is printed.
 * It is judged against the extension list of the build configuration, as the build judges it.
 *
 * @returns {{values: Record<string, string>, extensions: string[], undelivered: string[]}} the keys set,
 *   the extensions the package carries, each by its plugin directory with its networks, and the paths the list leaves out
 */
async function judge(text, { buildConfig } = {}) {
  const values = releaseConfigFromJsonText(text);
  // Loaded here, not at the top: `report` and `template` answer from the declaration alone.
  const { judgeReleaseConfiguration } = await import('./build-employee-package.mjs');
  const { desktopExtensions, undelivered } = judgeReleaseConfiguration({ document: values, buildConfig });
  return {
    values,
    extensions: (desktopExtensions ?? []).map(({ directory, networkZones, disabled }) => `${directory}${networkZones === undefined ? '' : ` (${networkZones.join(', ')})`}${disabled === true ? ' (disabled)' : ''}`),
    undelivered,
  };
}

/** The build configuration a rehearsal names with `--build-config <file>`, or undefined to read the checkout's. */
function namedBuildConfig(path) {
  if (typeof path !== 'string' || path === '') {
    throw Object.assign(new Error('--build-config needs the path of a build configuration file'), { code: 'BAD_ARGUMENT' });
  }
  let text;
  try {
    text = readFileSync(resolve(path), 'utf8');
  } catch {
    throw Object.assign(new Error('cannot read the build configuration file; check that it exists and is accessible'), { code: 'CONFIG_UNREADABLE' });
  }
  return buildConfigFromJsonText(text);
}

async function validate(path, options) {
  if (typeof path !== 'string' || path === '') {
    throw Object.assign(new Error('validate needs the path of a release configuration document'), { code: 'BAD_ARGUMENT' });
  }
  let text;
  try {
    text = readFileSync(resolve(path), 'utf8');
  } catch {
    throw Object.assign(new Error('cannot read the release configuration document; check that it exists and is accessible'), { code: 'CONFIG_UNREADABLE' });
  }
  return judge(text, options);
}

/** The job summary, one row per section: which keys the document gave, at their paths. Names only. */
function summaryOf({ values, extensions, undelivered }) {
  const lines = [
    '## Release configuration', '',
    `The document gives ${Object.keys(values).length} of the ${RELEASE_DOCUMENT_KEYS.length} keys it may carry. Values are not shown.`,
    '', '| Section | Set | Not set |', '|---|---|---|',
  ];
  for (const { under, name, leaves } of RELEASE_DOCUMENT_SECTIONS) {
    const keys = carried({ leaves });
    if (keys.length === 0) continue;
    const set = keys.filter(({ path }) => Object.hasOwn(values, path));
    const paths = (list) => (list.length === 0 ? '—' : list.map(({ path }) => path).join(', '));
    lines.push(`| ${under}.${name} | ${paths(set)} | ${paths(keys.filter((leaf) => !set.includes(leaf)))} |`);
  }
  // The list is the repository's, and what it leaves out of the document is said here: a registered
  // extension whose values are in the document but which this tag does not ship is to be seen.
  lines.push('', `Extensions the package carries (${BUILD_CONFIG_PATH}): ${extensions.length === 0 ? 'none, the enterprise base alone' : extensions.join(', ')}.`);
  if (undelivered.length > 0) {
    lines.push('', `Not delivered, their extension not listed or limited to other networks: ${undelivered.join(', ')}.`);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The workflow's step before the build: read the Secret, judge it, and hand the build a file.
 * Only this step's process sees the whole document.
 */
function stage(output, options) {
  if (typeof output !== 'string' || output === '') throw Object.assign(new Error('stage needs --output <file>'), { code: 'BAD_ARGUMENT' });
  const text = process.env[RELEASE_CONFIG_SECRET];
  if (typeof text !== 'string' || text.trim() === '') {
    throw Object.assign(
      new Error(`${RELEASE_CONFIG_SECRET} is not set: save the release configuration document as this Secret of the release-bundle environment`),
      { code: 'CONFIG_UNREADABLE' },
    );
  }
  return judge(text, options).then((judged) => {
    const { values } = judged;
    // The runner masks the Secret as one whole string. A value that reached a log line on its own
    // would show, so each sensitive value is registered as a mask of its own: every secret
    // regardless of length, and any private value long enough not to strike common words. Public
    // values (such as the license identifier) are never masked.
    for (const [path, value] of Object.entries(values)) {
      const sensitivity = releaseEntryOf(path)?.sensitivity;
      if (sensitivity === 'public') continue;
      const minLength = sensitivity === 'secret' ? 1 : MASK_MIN_LENGTH;
      for (const form of new Set([value, value.trim()])) {
        if (form.length >= minLength) process.stdout.write(`::add-mask::${form}\n`);
      }
    }
    // The build reads the document in the shape the Secret has: two parts, a section per namespace.
    writeFileSync(resolve(output), releaseDocumentText(values), { mode: 0o600, flag: 'wx' });
    if (typeof process.env.GITHUB_STEP_SUMMARY === 'string') appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryOf(judged));
    console.log(`staged ${Object.keys(values).length} of ${RELEASE_DOCUMENT_KEYS.length} release configuration keys`);
  });
}

const argumentError = (message) => Object.assign(new Error(message), { code: 'BAD_ARGUMENT' });

/**
 * Parse a command's flags, valued options and positional arguments. A valued option takes the
 * next token — or the text after `=` — refusing a value that is itself a flag, and an option or
 * positional argument the command does not take.
 */
function parseCommandArguments(command, rest) {
  const flags = command === 'report' ? new Set(['--json'])
    : command === 'template' ? new Set(['--required']) : new Set();
  const valued = new Map(command === 'stage'
    ? [['--output', 'output'], ['--build-config', 'buildConfig']]
    : command === 'validate' ? [['--build-config', 'buildConfig']] : []);
  const options = {};
  const positionals = [];
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (flags.has(argument)) {
      options[argument.slice(2)] = true;
      continue;
    }
    const equals = argument.indexOf('=');
    const name = equals === -1 ? argument : argument.slice(0, equals);
    if (valued.has(name)) {
      const key = valued.get(name);
      let value;
      if (equals === -1) {
        value = rest[index + 1];
        if (value !== undefined && !value.startsWith('-')) index += 1;
      } else {
        value = argument.slice(equals + 1);
      }
      if (value === undefined || value === '' || value.startsWith('-')) {
        throw argumentError(name === '--build-config'
          ? '--build-config needs the path of a build configuration file'
          : '--output needs the path of a staged file');
      }
      if (Object.hasOwn(options, key)) throw argumentError(`${name} given more than once`);
      options[key] = key === 'buildConfig' ? namedBuildConfig(value) : value;
      continue;
    }
    if (argument.startsWith('-')) throw argumentError(`unknown argument ${argument}`);
    positionals.push(argument);
  }
  return { options, positionals };
}

function expectPositionals(positionals, most) {
  if (positionals.length > most) throw argumentError(`unexpected argument ${positionals[most]}`);
}

async function main(argv) {
  const [command, ...rest] = argv;
  if (command === 'report') {
    const { options, positionals } = parseCommandArguments(command, rest);
    expectPositionals(positionals, 0);
    if (options.json) process.stdout.write(`${JSON.stringify(contract(), null, 2)}\n`);
    else process.stdout.write(report());
    return;
  }
  if (command === 'template') {
    const { options, positionals } = parseCommandArguments(command, rest);
    expectPositionals(positionals, 0);
    process.stdout.write(template({ required: options.required === true }));
    return;
  }
  if (command === 'schema') {
    const { positionals } = parseCommandArguments(command, rest);
    expectPositionals(positionals, 0);
    process.stdout.write(schemaText());
    return;
  }
  if (command === 'validate') {
    const { options, positionals } = parseCommandArguments(command, rest);
    expectPositionals(positionals, 1);
    const { values } = await validate(positionals[0], options);
    console.log(`release configuration: ${Object.keys(values).length} of ${RELEASE_DOCUMENT_KEYS.length} keys set, none refused`);
    return;
  }
  if (command === 'stage') {
    const { options, positionals } = parseCommandArguments(command, rest);
    expectPositionals(positionals, 0);
    await stage(options.output, options);
    return;
  }
  console.error('usage: node scripts/env-contract.mjs report [--json] | template [--required] | schema | validate <file> [--build-config <file>] | stage --output <file> [--build-config <file>]');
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
