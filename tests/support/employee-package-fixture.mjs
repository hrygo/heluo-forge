/**
 * Fixture helpers of the unified employee build.
 *
 * Shared by the build's own tests and by the contract test that feeds what the
 * build produces to the desktop shell, so both judge the same employee package.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeBundleTarball } from '../../scripts/lib/bundle-write.mjs';
import { GITEE_VALIDATOR_MODULES } from '../../scripts/lib/private-bundle.mjs';
import {
  DESKTOP_EXTENSION_CONFIG_PATHS, DESKTOP_EXTENSION_REGISTRY, DESKTOP_EXTENSIONS_PATH, DISABLED_EXTENSIONS_PATH,
  RELEASE_CONFIG_SECRET, desktopExtensionZonesPath, releaseDocumentText,
} from '../../scripts/lib/release-config.mjs';
import {
  EGM_UPSTREAM_LOCK_PATH,
  EGM_UPSTREAM_LOCK_SCHEMA,
  extractAndValidateUpstreamArchive,
} from '../../scripts/lib/egm-upstream.mjs';
import { EGM_SKILL_NAMES, writeSyntheticEgmSnapshot } from '../../packages/forge-plugin-egm/test/helpers/egm-fixture.mjs';

export const TOOL_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Every value is unique and unlike anything a manifest or a note could hold
// for its own reasons, so "the value is absent" is a real statement.
export const VALUES = Object.freeze({
  'plugin.iam.authMode': 'confidential',
  'plugin.iam.discoveryUrl': 'https://idp-7f3a.corp.example/.well-known/openid-configuration',
  'plugin.iam.revocationEndpoint': 'https://idp-7f3a.corp.example/oauth/revoke-9c1d',
  'plugin.iam.clientId': 'client-5b2e-8d7f',
  'plugin.iam.scopes': 'openid profile-4a6c',
  'plugin.iam.callbackPort': '17321',
  'plugin.iam.callbackAddress': '127.0.0.1',
  'plugin.iam.managedModels.baseURL': 'https://gw-3e9b.corp.example/v1',
  'plugin.iam.defaultProvider': 'route-6f1d-2a8c',
  'plugin.iam.allowInsecureHttp': 'true',
  'plugin.iam.clientAuthMethod': 'client_secret_post',
  'plugin.iam.clientSecretRef': 'desktop-ref-4d7a',
  'plugin.iam.secrets.clientSecret': 'synthetic-client-secret-9e2f-7b4c',
});

/**
 * The release configuration document of these values, as text. A document gives the license
 * itself; a `KEY=VALUE` file does not carry it, and a rehearsal passes it as an option.
 */
export const documentTextOf = (values) => releaseDocumentText({ 'common.build.publicLicense': 'Apache-2.0', ...values });
/** The environment of a rehearsal that hands the document over: the one variable the staging step reads. */
export const documentEnv = (values) => ({ [RELEASE_CONFIG_SECRET]: documentTextOf(values) });

// Free-form values: the ones whose presence elsewhere would be a disclosure.
export const FREE_FORM = Object.freeze(
  [
    'plugin.iam.discoveryUrl',
    'plugin.iam.revocationEndpoint',
    'plugin.iam.clientId',
    'plugin.iam.scopes',
    'plugin.iam.managedModels.baseURL',
    'plugin.iam.defaultProvider',
    'plugin.iam.clientSecretRef',
    'plugin.iam.secrets.clientSecret',
  ].map((key) => VALUES[key]),
);

/** The eight Skill Manager keys as an administrator saves them: dev/office endpoints and readonly credentials. */
export const SKILLS_MANAGER = Object.freeze({
  'plugin.skills-manager.dev.serverUrl': 'http://nacos-dev.corp.example:8848/nacos',
  'plugin.skills-manager.dev.namespaceId': 'dev-public',
  'plugin.skills-manager.dev.secrets.username': 'svc-nacos-dev',
  'plugin.skills-manager.dev.secrets.password': 'synthetic-nacos-dev-password',
  'plugin.skills-manager.office.serverUrl': 'https://nacos-oa.corp.example:8848/nacos',
  'plugin.skills-manager.office.namespaceId': 'oa-public',
  'plugin.skills-manager.office.secrets.username': 'svc-nacos-oa',
  'plugin.skills-manager.office.secrets.password': 'synthetic-nacos-oa-password',
});
export const SKILLS_MANAGER_SECRETS = Object.freeze([
  'plugin.skills-manager.dev.secrets.username',
  'plugin.skills-manager.dev.secrets.password',
  'plugin.skills-manager.office.secrets.username',
  'plugin.skills-manager.office.secrets.password',
]);
export const SKILLS_MANAGER_LISTED = Object.freeze({
  'common.build.desktopExtensions': 'forge-plugin-skills-manager',
  ...SKILLS_MANAGER,
});

/** The nine Xiaoyuan keys as an administrator saves them: seven that are not secrets and two tokens. */
export const XIAOYUAN = Object.freeze({
  'plugin.xiaoyuan.dev.apiBaseUrl': 'https://bind-dev.corp.example',
  'plugin.xiaoyuan.dev.brokerUrl': 'pulsar://dev.corp.example:6650',
  'plugin.xiaoyuan.dev.pulsarNamespace': 'dev-only',
  'plugin.xiaoyuan.dev.secrets.pulsarToken': 'synthetic-dev-credential',
  'plugin.xiaoyuan.office.apiBaseUrl': 'https://bind-oa.corp.example/gateway/aim-yai',
  'plugin.xiaoyuan.office.brokerUrl': 'pulsar+ssl://oa.corp.example:6651',
  'plugin.xiaoyuan.office.pulsarNamespace': 'oa-only',
  'plugin.xiaoyuan.office.secrets.pulsarToken': 'synthetic-oa-credential',
  'plugin.xiaoyuan.botName': '企业助手',
});
export const XIAOYUAN_TOKENS = Object.freeze(['plugin.xiaoyuan.dev.secrets.pulsarToken', 'plugin.xiaoyuan.office.secrets.pulsarToken']);
/** A configuration that lists Xiaoyuan, by its plugin directory, and gives the seven keys that are not tokens. */
export const XIAOYUAN_LISTED = Object.freeze({
  'common.build.desktopExtensions': 'forge-plugin-xiaoyuan',
  ...Object.fromEntries(Object.entries(XIAOYUAN).filter(([key]) => !XIAOYUAN_TOKENS.includes(key))),
});

/**
 * The extension keys of a values object, each under its path: what the build reads from the
 * repository's build configuration. A document never carries them, so a test that lists an
 * extension hands them to the build apart from its values.
 */
export const selectionOf = (values) => Object.fromEntries(
  DESKTOP_EXTENSION_CONFIG_PATHS.filter((path) => Object.hasOwn(values, path)).map((path) => [path, values[path]]));

/**
 * The same keys as the repository's build configuration is written, a `build` section: a rehearsal's
 * `--build-config <file>`. A zone key is written under the plugin's directory, as the file is written.
 */
export function buildConfigTextOf(values) {
  const selection = selectionOf(values);
  const zoned = DESKTOP_EXTENSION_REGISTRY.filter(({ directory }) => Object.hasOwn(selection, desktopExtensionZonesPath(directory)));
  return `${JSON.stringify({ build: {
    ...(Object.hasOwn(selection, DESKTOP_EXTENSIONS_PATH) ? { desktopExtensions: selection[DESKTOP_EXTENSIONS_PATH] } : {}),
    ...(zoned.length === 0 ? {} : { extensionZones: Object.fromEntries(zoned.map(({ directory }) => [directory, selection[desktopExtensionZonesPath(directory)]])) }),
    ...(Object.hasOwn(selection, DISABLED_EXTENSIONS_PATH) ? { disabledExtensions: selection[DISABLED_EXTENSIONS_PATH] } : {}),
  } }, null, 2)}\n`;
}

/**
 * The source of the extensions the employee build turns into `<role>-plugin/`, copied into a
 * source fixture: each plugin with the files its manifest says it ships.
 */
export function copyExtensionSources(root) {
  mkdirSync(join(root, 'packages', 'forge-enterprise-bundle'), { recursive: true });
  cpSync(join(TOOL_ROOT, 'packages', 'forge-enterprise-bundle', 'package.json'),
    join(root, 'packages', 'forge-enterprise-bundle', 'package.json'));
  for (const slug of ['forge-plugin-skills-manager', 'forge-plugin-experts', 'forge-plugin-xiaoyuan', 'forge-plugin-devops-workbench', 'forge-plugin-egm', 'forge-plugin-workspace-recency']) {
    const source = join(TOOL_ROOT, 'packages', slug);
    const destination = join(root, 'packages', slug);
    const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    mkdirSync(destination, { recursive: true });
    for (const name of [...manifest.files, 'package.json']) {
      cpSync(join(source, name), join(destination, name), { recursive: true });
    }
  }
}

export function temp(t, prefix) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/**
 * Create a deterministic synthetic upstream EGM `.tar.gz` archive structured
 * like a GitHub codeload tarball (`elephant-goldfish-model-<commit>/...`).
 */
export function writeSyntheticEgmArchive(t, {
  commit = 'a'.repeat(40),
  version = '0.2.0',
  license = 'Apache-2.0',
  skillNames = EGM_SKILL_NAMES,
  brokenLink = false,
  includeTestLeak = true,
} = {}) {
  const work = temp(t, 'forge-egm-archive-');
  const dir = writeSyntheticEgmSnapshot(join(work, 'tree'), {
    commit,
    version,
    license,
    skillNames,
    includeSourceJson: false,
  });
  if (brokenLink) {
    writeFileSync(
      join(dir, 'skills', 'egm', 'SKILL.md'),
      '---\nname: egm\ndescription: broken\n---\n[broken](../../resources/missing.md)\n',
    );
  }
  const files = [];
  const walk = (current, relPrefix = '') => {
    for (const name of readdirSync(current).sort()) {
      const full = join(current, name);
      const rel = relPrefix ? `${relPrefix}/${name}` : name;
      if (statSync(full).isDirectory()) walk(full, rel);
      else files.push({ path: rel, body: readFileSync(full), mode: 0o644 });
    }
  };
  walk(dir);
  if (includeTestLeak) {
    files.push({ path: 'tests/unit/test_ignore.py', body: 'assert True\n', mode: 0o644 });
    files.push({ path: 'skills/egm/unit.test.mjs', body: 'export const x = 1;\n', mode: 0o644 });
  }
  const archivePath = join(work, `egm-${commit.slice(0, 8)}.tar.gz`);
  const bytes = writeBundleTarball(files, { prefix: `elephant-goldfish-model-${commit}/` });
  writeFileSync(archivePath, bytes);
  return { archivePath, bytes, sha256: sha256Of(bytes), commit, version };
}

/** Point a fixture source checkout's EGM lock at a synthetic archive (offline build tests). */
export function setSyntheticEgmLock(root, archive) {
  const file = join(root, EGM_UPSTREAM_LOCK_PATH);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({
    schema: EGM_UPSTREAM_LOCK_SCHEMA,
    repository: 'google/elephant-goldfish-model',
    ref: 'main',
    commit: archive.commit,
    version: archive.version,
    archiveSha256: archive.sha256,
    license: 'Apache-2.0',
  }, null, 2)}\n`);
  return file;
}

/** Build-time EGM stager backed by a synthetic archive instead of the network. */
export function stageSyntheticEgmArchive(archive) {
  return ({ destination, lock }) => extractAndValidateUpstreamArchive({
    archiveBytes: archive.bytes,
    commit: lock.commit,
    archiveSha256: lock.archiveSha256,
    destination,
    ref: lock.ref,
    repository: lock.repository,
    expectedVersion: lock.version,
  });
}

/** A committed Git checkout with a pinned host version: what a tag is built from. */
export function sourceRepo(t) {
  const root = temp(t, 'forge-employee-source-');
  writeFileSync(join(root, '.dsh-version'), readFileSync(join(TOOL_ROOT, '.dsh-version')));
  writeFileSync(join(root, 'README.md'), '# Source fixture\n');
  const git = (...args) =>
    execFileSync('git', ['-C', root, '-c', 'user.name=Forge Test', '-c', 'user.email=forge-test', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  git('init', '--quiet', '--template=');
  git('-c', 'core.autocrlf=false', 'add', '--all');
  git('commit', '--quiet', '--no-gpg-sign', '-m', 'fixture');
  return { root, commit: git('rev-parse', 'HEAD') };
}

function neutralPatch({ skills = false } = {}) {
  return [
    '# fixture composition',
    '- insert:',
    '    - id: heluo-iam',
    "      name: '@heluo/forge-core-iam'",
    '    - id: heluo-gitee',
    "      name: '@heluo/forge-plugin-gitee'",
    '      config: {}',
    ...(skills ? [
      '    - id: heluo-skills-manager',
      "      name: '@heluo/forge-plugin-skills-manager'",
      '      config: {}',
    ] : []),
    '',
  ].join('\n');
}

/**
 * The tarball a real public build produces for `name`: neutral, verifier-matched, closable.
 * `extra` adds files a test wants to find inside the tarball the build ships.
 */
export function publicTarball(name = '@heluo/forge-enterprise-bundle', { skills = false, version = '0.1.0', cli = true, extra = [] } = {}) {
  const manifest = { name, version, license: 'Apache-2.0', dsh: { bundle: { patch: './cordis.patch.yml' } } };
  return writeBundleTarball([
    { path: 'package.json', body: `${JSON.stringify(manifest, null, 2)}\n` },
    { path: 'cordis.patch.yml', body: neutralPatch({ skills }) },
    { path: 'README.md', body: '# fixture\n' },
    ...(cli && name === '@heluo/forge-enterprise-bundle' ? [{
      path: 'node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs',
      body: 'export const fixture = true;\n',
    }] : []),
    ...(skills ? [{
      path: 'node_modules/@heluo/forge-plugin-skills-manager/lib/nacos.js',
      body: readFileSync(join(TOOL_ROOT, 'packages/forge-plugin-skills-manager/lib/nacos.js')),
    }] : []),
    ...['config.mjs', 'model-options.mjs', 'http-url.mjs', 'errors.mjs', 'header-contract.mjs'].map((module) => ({
      path: `node_modules/@heluo/forge-core-iam/src/${module}`,
      body: readFileSync(join(TOOL_ROOT, 'packages/forge-core-iam/src', module)),
    })),
    ...GITEE_VALIDATOR_MODULES.map((module) => ({
      path: `node_modules/@heluo/forge-plugin-gitee/src/${module}`,
      body: readFileSync(join(TOOL_ROOT, 'packages/forge-plugin-gitee/src', module)),
    })),
    ...extra,
  ]);
}

/** The platform headers written by the Go compiler, without executable code. */
export function fakeCliLauncherBytes(target) {
  if (target === 'darwin-arm64') {
    const header = Buffer.alloc(32);
    header.writeUInt32LE(0xfeedfacf, 0); // mach_header_64.magic
    header.writeUInt32LE(0x0100000c, 4); // CPU_TYPE_ARM64
    header.writeUInt32LE(2, 12); // MH_EXECUTE
    return header;
  }
  if (target === 'win32-x64') {
    const peOffset = 64;
    const header = Buffer.alloc(peOffset + 24 + 240);
    header.write('MZ', 0);
    header.writeUInt32LE(peOffset, 0x3c);
    header.write('PE\0\0', peOffset);
    header.writeUInt16LE(0x8664, peOffset + 4); // IMAGE_FILE_MACHINE_AMD64
    header.writeUInt16LE(240, peOffset + 20); // SizeOfOptionalHeader
    header.writeUInt16LE(0x0002, peOffset + 22); // IMAGE_FILE_EXECUTABLE_IMAGE
    header.writeUInt16LE(0x020b, peOffset + 24); // PE32+
    return header;
  }
  if (target === 'linux-x64' || target === 'linux-arm64') {
    const header = Buffer.alloc(64);
    Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]).copy(header); // ELF64, little endian, version 1
    header.writeUInt16LE(2, 16); // ET_EXEC
    header.writeUInt16LE(target === 'linux-x64' ? 62 : 183, 18);
    header.writeUInt32LE(1, 20); // EV_CURRENT
    header.writeUInt16LE(64, 52); // e_ehsize
    return header;
  }
  throw new Error(`unexpected fixture target ${target}`);
}

export function fakeCliLaunchers({ assetsRoot }) {
  return ['darwin-arm64', 'win32-x64', 'linux-x64', 'linux-arm64'].map((target) => {
    const file = `installer/cli/${target}/heluo-forge${target === 'win32-x64' ? '.exe' : ''}`;
    const body = fakeCliLauncherBytes(target);
    mkdirSync(dirname(join(assetsRoot, file)), { recursive: true });
    writeFileSync(join(assetsRoot, file), body, { mode: 0o755 });
    return { target, file, sha256: sha256Of(body) };
  });
}

/**
 * Stands in for `buildPublicRelease`: same output shape, no packing work.
 *
 * The real builder stamps every package in the artifact with the release version
 * the tag names, so the stand-in does too; a fixture that shipped `0.1.0` under
 * every tag would hide exactly the drift this versioning rule removes.
 */
export function fakePublicBuilder({ commit, calls = [], tag, cli, extra }) {
  return (input) => {
    calls.push(input);
    const name = input.entry ?? '@heluo/forge-enterprise-bundle';
    const version = input.pairedEnterpriseVersion ?? String(input.tag ?? tag ?? 'v0.1.0').replace(/^v/u, '');
    const bytes = publicTarball(name, { version, cli, extra });
    const tarballName = `heluo-${name.slice('@heluo/'.length)}-${version}.tgz`;
    mkdirSync(input.output, { recursive: true });
    const tarball = join(input.output, tarballName);
    const manifest = join(input.output, 'release-manifest.json');
    writeFileSync(tarball, bytes);
    writeFileSync(join(input.output, 'bundle-manifest.json'), `${JSON.stringify({ entry: { name, version }, tarball: tarballName }, null, 2)}\n`);
    writeFileSync(
      manifest,
      `${JSON.stringify({
        tag: tag ?? input.tag,
        commit,
        entry: { name, version },
        artifact: { name: tarballName, sha256: sha256Of(bytes), bytes: bytes.length },
      }, null, 2)}\n`,
    );
    return { output: input.output, tarball, sha256: sha256Of(bytes), version, manifest };
  };
}
