#!/usr/bin/env node
/**
 * Build the profile template (#982): the `heluo-desktop` profile a first run
 * would install, assembled here so a first run can put it in place.
 *
 * The staged payload already carries everything the first run uses — the locked
 * dsh with its pnpm, and the employee package with its installer — so this runs
 * that installer, once, the way the desktop runs it, in a throwaway home:
 *
 *   node scripts/build-profile-template.mjs --resources <dir>/resources [--target <target>]
 *
 * What the installer installs there travels under `resources/profile-template/`:
 * one archive of the profile's regular files and `manifest.json` naming the
 * employee package and host it was made for, the directories of the build
 * machine the profile's text names, and the symbolic links the archive cannot
 * carry. The shell puts it in place before a first run that finds no profile
 * (`services/forge-desktop/src/profile-template.mjs`).
 *
 * Only what every machine gets is installed: the base, and the engineering suite
 * when the package carries one. Extensions and the Xiaoyuan archive depend on
 * the network zone a machine is in, so the first run adds them there. Nothing of
 * the enterprise travels: the IAM discovery and every other network request
 * fail, the client secret is left for the first run, and files naming this
 * machine's configuration are left out. A file that should never travel does
 * stop the build.
 *
 * It runs the staged runtime's own Node, so the target must be the machine's
 * own platform and architecture; otherwise it stops with
 * `PROFILE_TEMPLATE_CROSS_TARGET`. The exit code is 0 when the template is
 * written and 1 otherwise.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { locateEnterpriseAssets } from '../services/forge-desktop/src/first-run.mjs';
import {
  ASSETS_DIR, DSH_ENTRY_PARTS, PRIMARY_RUNTIME_PNPM_PARTS, PROFILE_TEMPLATE_DIR, PROFILE_TEMPLATE_MANIFEST_PARTS,
  primaryRuntimeNodeParts,
} from '../services/forge-desktop/src/layout.mjs';
import { packOfficeEngineArchive } from '../services/forge-desktop/src/office-engine.mjs';
import { PROFILE_TEMPLATE_ARCHIVE, PROFILE_TEMPLATE_SCHEMA, profileRootForms } from '../services/forge-desktop/src/profile-template.mjs';
import { runCommand } from '../services/forge-desktop/src/process.mjs';

const PROFILE = 'heluo-desktop';
const MODULES_FILE = join('node_modules', '.modules.yaml');
const TEXT_BYTES = 8 * 1024 * 1024;

/** What the profile holds for the machine it was made on: never part of the template. */
export const PROFILE_TEMPLATE_EXCLUDED = Object.freeze([
  '.plugin-manager',
  '.heluo-network-zone.json',
  '.heluo-iam-cli-target.json',
  '.heluo-enterprise-config.json',
  '.npmrc',
]);

/** What must never travel with the app; one of these stops the build. */
export const PROFILE_TEMPLATE_FORBIDDEN = Object.freeze([
  'enterprise-config.json',
  'private-release.json',
  'iam-client-secret.txt',
  'secrets',
]);

export class ProfileTemplateBuildError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'ProfileTemplateBuildError';
    this.code = code;
  }
}

const fail = (code, message, cause) => {
  throw new ProfileTemplateBuildError(code, message, cause === undefined ? undefined : { cause });
};

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

const TARGETS = Object.freeze({
  mac: 'darwin',
  win: 'win32',
  linux: 'linux',
});

/** The platform and architecture a staging target names, or null when it names none. */
export function platformOfTarget(target) {
  const match = /^(mac|win|linux)-(x64|arm64)$/u.exec(String(target ?? ''));
  return match === null ? null : { platform: TARGETS[match[1]], arch: match[2] };
}

const excluded = (rel) => rel.endsWith('.log')
  || PROFILE_TEMPLATE_EXCLUDED.includes(rel)
  || PROFILE_TEMPLATE_EXCLUDED.includes(rel.split('/')[0]);
const forbidden = (rel) => rel.split('/').some((part) => PROFILE_TEMPLATE_FORBIDDEN.includes(part));
const textOf = (bytes) => (bytes.length > TEXT_BYTES || bytes.subarray(0, Math.min(bytes.length, TEXT_BYTES)).includes(0) ? null : bytes.toString('utf8'));

/** Every entry below `root`, its path relative to it with `/` separators, and what it is. */
function* entriesOf(dir, root, prefix = '') {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* entriesOf(path, root, rel);
    else yield { rel, path, kind: entry.isSymbolicLink() ? 'link' : entry.isFile() ? 'file' : 'other' };
  }
}

/**
 * Turn an installed profile into the template that travels: the archive, the
 * links, and the manifest the shell checks before putting it in place.
 *
 * @param {{profileDir: string, outputDir: string, identity: {manifestDigest: string, dshVersion: string, platform: string},
 *   roots: Record<string, string>, format?: 'tar+zstd'|'tar+gzip', compressionLevel?: number}} input
 *   `roots` are the directories of this machine a path in the profile may name;
 *   the manifest keeps the ones the profile's text does name.
 * @returns {object} the written manifest
 */
export function captureProfileTemplate({ profileDir, outputDir, identity, roots, format = 'tar+zstd', compressionLevel = 19 }) {
  const root = resolve(profileDir);
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) fail('PROFILE_TEMPLATE_INCOMPLETE', 'there is no installed profile to capture');
  if (!existsSync(join(root, 'package.json')) || !existsSync(join(root, MODULES_FILE))) {
    fail('PROFILE_TEMPLATE_INCOMPLETE', 'the profile does not carry an installation');
  }
  const named = Object.entries(roots).filter(([, value]) => typeof value === 'string' && isAbsolute(value) && value !== dirname(value));
  const names = (text, value) => profileRootForms(value).some((form) => text.includes(form));

  const links = [];
  const relocatable = [];
  const files = [];
  const used = new Set();
  for (const entry of entriesOf(root, root)) {
    if (excluded(entry.rel)) continue;
    if (forbidden(entry.rel)) fail('PROFILE_TEMPLATE_FORBIDDEN_CONTENT', `the profile carries a file that must not travel: ${entry.rel}`);
    if (entry.kind === 'other') fail('PROFILE_TEMPLATE_INCOMPLETE', `the profile carries an entry that is neither a file nor a link: ${entry.rel}`);
    if (entry.kind === 'link') {
      const target = readlinkSync(entry.path);
      // What the shell refuses at the first run is refused here, where the build can still be fixed.
      if (isAbsolute(target)) fail('PROFILE_TEMPLATE_LINK_UNSAFE', `a link in the profile names an absolute path: ${entry.rel}`);
      const lands = resolve(dirname(entry.path), target);
      if (lands !== root && !lands.startsWith(`${root}${sep}`)) {
        fail('PROFILE_TEMPLATE_LINK_UNSAFE', `a link in the profile leaves the profile: ${entry.rel}`);
      }
      links.push({ path: entry.rel, target });
      continue;
    }
    const text = textOf(readFileSync(entry.path));
    if (text === null) {
      files.push(entry);
      continue;
    }
    for (const [key, value] of named) {
      if (names(text, value)) used.add(key);
    }
    if (named.some(([, value]) => names(text, value))) relocatable.push(entry.rel);
    files.push(entry);
  }
  if (used.size === 0) fail('PROFILE_TEMPLATE_INCOMPLETE', 'the installed profile names none of this machine\'s directories');

  // The archive carries the files alone: the format has no link entry, so links travel in the manifest,
  // each with a relative target that stays inside the profile.
  const copy = mkdtempSync(join(tmpdir(), 'forge-profile-template-pack-'));
  try {
    for (const { rel, path } of files) {
      const to = join(copy, ...rel.split('/'));
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(path, to);
      chmodSync(to, lstatSync(path).mode & 0o777);
    }
    mkdirSync(outputDir, { recursive: true });
    const packed = packOfficeEngineArchive(copy, join(outputDir, PROFILE_TEMPLATE_ARCHIVE), { format, compressionLevel });
    const manifest = {
      schema: PROFILE_TEMPLATE_SCHEMA,
      profile: basename(root),
      archive: PROFILE_TEMPLATE_ARCHIVE,
      format: packed.format,
      sha256: packed.sha256,
      compressedBytes: packed.compressedBytes,
      unpackedBytes: packed.unpackedBytes,
      fileCount: packed.fileCount,
      identity,
      roots: Object.fromEntries(named.filter(([key]) => used.has(key))),
      links,
      relocatable,
    };
    writeFileSync(join(outputDir, PROFILE_TEMPLATE_MANIFEST_PARTS.at(-1)), `${JSON.stringify(manifest, null, 2)}\n`);
    return manifest;
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}

/** One throwaway machine: its own home, dsh home, configuration directories and pnpm on PATH, and nothing inherited. */
function sandboxHome() {
  const dir = mkdtempSync(join(tmpdir(), 'forge-profile-template-'));
  return { dir, home: join(dir, 'home'), xdg: join(dir, 'xdg'), local: join(dir, 'home', 'AppData', 'Local') };
}

/**
 * Assemble the template with the staged payload's own runtime and installer.
 *
 * @param {{resourcesDir: string, target?: string, platform?: NodeJS.Platform, arch?: string}} input
 * @returns {Promise<object>} the written manifest
 */
export async function buildProfileTemplate({ resourcesDir, target, platform = process.platform, arch = process.arch }) {
  const named = target === undefined ? null : platformOfTarget(target);
  if (named !== null && (named.platform !== platform || named.arch !== arch)) {
    fail('PROFILE_TEMPLATE_CROSS_TARGET', `the profile template for ${target} cannot be assembled on ${platform}-${arch}`);
  }
  const resources = resolve(resourcesDir);
  const dshEntry = join(resources, ...DSH_ENTRY_PARTS);
  const nodeEntry = join(resources, ...primaryRuntimeNodeParts(platform));
  const pnpmEntry = join(resources, ...PRIMARY_RUNTIME_PNPM_PARTS);
  for (const path of [dshEntry, nodeEntry, pnpmEntry]) {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) fail('PROFILE_TEMPLATE_PAYLOAD_MISSING', 'the staged payload is missing its runtime');
  }
  const assets = locateEnterpriseAssets({ candidates: [join(resources, ASSETS_DIR)], platform });
  const installer = await import(pathToFileURL(assets.installerPath).href);
  const capabilities = new Set(Array.isArray(installer.CAPABILITIES) ? installer.CAPABILITIES : []);
  if (!capabilities.has('pnpm-from-host')) fail('PROFILE_TEMPLATE_PAYLOAD_MISSING', 'the employee package installer does not take the host pnpm');
  if (typeof installer.DEFAULT_HOST_VERSION !== 'string' || installer.DEFAULT_HOST_VERSION === '') {
    fail('PROFILE_TEMPLATE_PAYLOAD_MISSING', 'the employee package installer names no host version');
  }

  const { dir, home, xdg, local } = sandboxHome();
  const dshHome = join(home, '.dsh');
  for (const path of [dshHome, join(xdg, 'config'), join(xdg, 'data'), join(xdg, 'cache'), join(xdg, 'tmp'), local]) {
    mkdirSync(path, { recursive: true });
  }
  const npmrc = join(xdg, 'empty-npmrc');
  writeFileSync(npmrc, '', { mode: 0o600 });
  const shims = join(dir, 'bin');
  mkdirSync(shims);
  // dsh looks for pnpm on PATH; the one it finds is the payload's own, run by the payload's own Node.
  writeFileSync(join(shims, platform === 'win32' ? 'pnpm.cmd' : 'pnpm'), platform === 'win32'
    ? `@"${nodeEntry}" "${pnpmEntry}" %*\r\n`
    : `#!/bin/sh\nexec "${nodeEntry}" "${pnpmEntry}" "$@"\n`, { mode: 0o700 });
  const env = {
    PATH: `${shims}${delimiter}${dirname(nodeEntry)}${platform === 'win32' ? `${delimiter}${process.env.SystemRoot}\\System32` : ''}`,
    HOME: home, USERPROFILE: home,
    DSH_HOME: dshHome, DSH_TELEMETRY_DISABLED: '1',
    XDG_CONFIG_HOME: join(xdg, 'config'), XDG_DATA_HOME: join(xdg, 'data'), XDG_CACHE_HOME: join(xdg, 'cache'),
    LOCALAPPDATA: local, APPDATA: join(home, 'AppData', 'Roaming'),
    TMPDIR: join(xdg, 'tmp'), TEMP: join(xdg, 'tmp'), TMP: join(xdg, 'tmp'),
    npm_config_cache: join(xdg, 'npm-cache'), npm_config_userconfig: npmrc, npm_config_globalconfig: npmrc,
    pnpm_config_userconfig: npmrc, pnpm_config_globalconfig: npmrc, pnpm_config_offline: 'true', pnpm_config_ignore_scripts: 'true',
    ...(platform === 'win32' ? { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATHEXT: process.env.PATHEXT } : {}),
  };
  const offline = async () => {
    throw new Error('offline');
  };
  try {
    const flags = ['--pnpm-from-host'];
    if (capabilities.has('maintenance')) flags.push('--maintenance');
    if (capabilities.has('reinstall-on-store-mismatch')) flags.push('--reinstall-on-store-mismatch');
    if (capabilities.has('reinstall-without-rollback') && capabilities.has('maintenance')) flags.push('--reinstall-without-rollback');
    if (assets.engineeringDirectory && capabilities.has('engineering')) flags.push('--engineering', assets.engineeringDirectory);
    if (assets.engineeringDirectory && capabilities.has('preserve-engineering-state')) flags.push('--preserve-engineering-state');
    if (capabilities.has('network-zone')) flags.push('--network-zone', 'dev');
    const outcome = await installer.runInit({
      ...(capabilities.has('defer-iam-discovery') ? { deferIamDiscovery: true } : {}),
      ...(capabilities.has('defer-cli') ? { deferCli: true } : {}),
      ...(capabilities.has('defer-toolchain') ? { deferToolchain: true } : {}),
      ...(capabilities.has('extensions') ? { extensions: [] } : {}),
      ...(capabilities.has('timings') ? { timings: true } : {}),
      desktopArchiveDigest: assets.manifestDigest,
      argv: ['--release', assets.pluginDirectory, '--profile', PROFILE, '--dsh', nodeEntry, ...flags, '--json'],
      env,
      // The staged runtime, started the way the desktop starts it: this Node, that entry, the package's own pnpm.
      exec: (bin, args, options = {}) => runCommand(nodeEntry, [dshEntry, ...args], { ...options, env: { ...env, ...options.env } }),
      fetchImpl: offline,
      mailFetchImpl: offline,
    });
    const result = outcome?.result;
    if (outcome?.code !== 0 || result?.ok !== true || result?.verified?.foundation !== true) {
      fail('PROFILE_TEMPLATE_INSTALL_FAILED', `the installer did not complete the profile (${typeof result?.error?.code === 'string' ? result.error.code : 'UNKNOWN'})`);
    }
    const profileDir = join(dshHome, 'profiles', PROFILE);
    let storeDir = null;
    try {
      storeDir = JSON.parse(readFileSync(join(profileDir, ...MODULES_FILE.split('/')), 'utf8')).storeDir ?? null;
    } catch {
      // Named below as a missing store: a profile pnpm did not record cannot be relocated.
    }
    if (typeof storeDir !== 'string' || storeDir === '') fail('PROFILE_TEMPLATE_INCOMPLETE', 'the installed profile records no pnpm store');
    return captureProfileTemplate({
      profileDir,
      outputDir: join(resources, PROFILE_TEMPLATE_DIR),
      identity: { manifestDigest: assets.manifestDigest, dshVersion: installer.DEFAULT_HOST_VERSION, platform: `${platform}-${arch}` },
      roots: { home, dshHome, xdgData: env.XDG_DATA_HOME, localAppData: local, storeDir },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function parseArguments(argv) {
  const options = { resources: undefined, target: undefined, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--json') {
      options.json = true;
    } else if (argument === '--resources' || argument === '--target') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${argument} requires a value`);
      options[argument.slice(2)] = value;
      index += 1;
    } else {
      fail('BAD_ARGUMENT', `unknown argument ${argument}`);
    }
  }
  if (typeof options.resources !== 'string' || options.resources.trim() === '') fail('BAD_ARGUMENT', '--resources is required');
  if (options.target !== undefined && platformOfTarget(options.target) === null) fail('BAD_ARGUMENT', '--target must name mac-x64, mac-arm64, win-x64, linux-x64 or linux-arm64');
  return options;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const manifest = await buildProfileTemplate({ resourcesDir: options.resources, target: options.target });
  if (options.json) process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  else process.stdout.write(`profile template: ${join(resolve(options.resources), PROFILE_TEMPLATE_DIR)} (${manifest.fileCount} files, ${manifest.links.length} links, ${manifest.compressedBytes} B compressed)\n`);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof ProfileTemplateBuildError ? error.code : 'FAILED'}: ${error.message}\n`);
    process.exitCode = 1;
  });
}
