#!/usr/bin/env node
/**
 * Public release builder (issue #222 item ③).
 *
 * Builds one cross-platform plugin tarball from a tagged clean checkout, refuses
 * to publish it unless it is configuration-neutral and license-declared, and
 * bundles the exact maker/initializer toolchain the private flow requires.
 *
 * The output directory is a delivery directory, never a source of truth: every
 * digest in `release-manifest.json` is recomputed from the bytes written here.
 *
 * Usage:
 *   node scripts/build-public-release.mjs --output dist/public \
 *     [--tag <release-tag>] [--license Apache-2.0] [--repo-root <dir>] [--allow-dirty]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildBundle, writeBundleArtifacts } from './build-enterprise-bundle.mjs';
import { verifyBundle } from './verify-enterprise-bundle.mjs';
import { ARCHIVE_LIMITS, readBundleEntries } from './lib/bundle-archive.mjs';
import { ENTERPRISE_BASE, ENGINEERING_SUITE } from './lib/forge-dependency-rules.mjs';
import { writeBundleTarball } from './lib/bundle-write.mjs';
import { NACOS_RUNTIME_FILE, TOOL_NAME, TOOL_VERSION, assertIamValidatorMatches, assertNeutralPatch, patchEntriesOf, patchLayerProblems, requiredRowsForEntry, RELEASE_SUPPORT_FILES } from './lib/private-bundle.mjs';
import { NACOS_PACKAGING_GUIDE } from './lib/nacos-release.mjs';
import { baseNameOf, scanReleaseFiles, sha256, stableJson, versionFromTag } from './lib/release-support.mjs';

export const PUBLIC_RELEASE_SCHEMA = 'heluo-public-release/1';
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHA256 = /^[0-9a-f]{64}$/u;
const FORBIDDEN_SOURCE = /(^|\/)(\.env(\.|$)|\.npmrc$|id_rsa$|id_ed25519$|\.p12$|\.pfx$|\.key$|\.pem$)/u;
// The locally built Git archive also includes documentation and artwork.
const SOURCE_ARCHIVE_LIMITS = Object.freeze({ ...ARCHIVE_LIMITS, compressedBytes: 128 * 1024 * 1024 });

const fail = (code, message, details) => {
  const error = new Error(`${code}: ${message}`);
  error.code = code;
  error.details = details;
  throw error;
};

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function assertCleanTag(root, { tag, allowDirty }) {
  const gitDirectory = join(root, '.git');
  if (!existsSync(gitDirectory)) return { commit: null, tag: null, dirty: false, git: false };
  const status = git(root, ['status', '--porcelain']);
  if (status !== '' && !allowDirty) fail('WORKTREE_DIRTY', `refusing to build a public release from a dirty tree:\n${status}`);
  const commit = git(root, ['rev-parse', 'HEAD']);
  if (tag !== undefined) {
    let tagged;
    try {
      tagged = git(root, ['rev-parse', '--verify', `refs/tags/${tag}^{commit}`]);
    } catch {
      fail('TAG_MISSING', `tag ${tag} does not exist`);
    }
    if (tagged !== commit) fail('TAG_MISMATCH', `tag ${tag} points at ${tagged}, not at HEAD ${commit}`);
  }
  return { commit, tag: tag ?? null, dirty: status !== '', git: true };
}

/**
 * The release version a tag names, without the leading `v`.
 */
export function versionOfTag(tag) {
  const version = versionFromTag(tag);
  if (version === null) fail('TAG_INVALID', 'tag must be v<semver> without a private-build suffix, for example v1.2.3');
  return version;
}

function licenseOf(manifest) {
  const license = typeof manifest?.license === 'string' ? manifest.license.trim() : '';
  return license === '' || license === 'UNLICENSED' ? undefined : license;
}

function collectLicenseInventory(entries, declared) {
  const inventory = [];
  for (const entry of entries) {
    const isRoot = entry.path === 'package.json';
    const match = /^node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/u.exec(entry.path);
    if (!isRoot && match === null) continue;
    const manifest = JSON.parse(entry.content.toString('utf8'));
    inventory.push({
      name: manifest.name ?? match?.[1] ?? 'unknown',
      version: manifest.version ?? 'unknown',
      license: typeof manifest.license === 'string' && manifest.license.trim() !== '' ? manifest.license : null,
      entry: isRoot,
    });
  }
  inventory.sort((left, right) => (left.name === right.name ? left.version.localeCompare(right.version) : left.name.localeCompare(right.name)));
  const missing = inventory.filter((item) => item.license === null).map((item) => `${item.name}@${item.version}`);
  return { inventory, missing, declared };
}

function listFiles(root, relativeDirectory, filter = () => true) {
  const base = join(root, relativeDirectory);
  const files = [];
  const walk = (directory) => {
    for (const name of readdirSync(directory).sort()) {
      const full = join(directory, name);
      const info = statSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile()) {
        const path = relative(root, full).split('\\').join('/');
        if (filter(path)) files.push(path);
      }
    }
  };
  if (existsSync(base)) walk(base);
  return files;
}

// Required release tool sources. #253 dropped the native keyring helper
// (scripts/fetch-native-keyring.mjs) and its data file (scripts/native-keyring.json)
// from the public toolchain, so the manifest follows the real tree: a pinned list
// naming a removed file makes every release die with TOOLS_INCOMPLETE.
const RELEASE_TOOL_FILES = Object.freeze([
  '.node-version',
  'scripts/build-enterprise-bundle.mjs',
  'scripts/verify-enterprise-bundle.mjs',
  'scripts/build-public-release.mjs',
  'scripts/derive-brand-icons.mjs',
  'scripts/make-private-bundle.mjs',
  'scripts/init-enterprise-plugin.mjs',
  'scripts/release-delivery.mjs',
  NACOS_RUNTIME_FILE,
  NACOS_PACKAGING_GUIDE,
  'scripts/lib/nacos-release.mjs',
]);
const TOOL_SKILL_DIRECTORY = '.agents/skills/heluo-forge-release-bundle';
const TOOL_SKILL_ENTRY = `${TOOL_SKILL_DIRECTORY}/SKILL.md`;
const TOOL_SKILL_SOP = `${TOOL_SKILL_DIRECTORY}/references/sop.md`;
// The maker runs the plugins' own config validators and reads the release configuration
// declaration, so the released toolchain must carry the validators' complete local import
// closure and that one file (issue #253). The list lives with the maker, next to the
// imports it serves.

/**
 * Resolve the toolchain file list, failing closed on an incomplete tool tree.
 *
 * Required scripts, the validator and declaration closure and the skill and SOP must be
 * verified *before* any walk filters absent paths: the old
 * `roots.filter(existsSync)` turned `--tool-root` pointing at an empty directory
 * into a successful build whose tool archive held only the generated README
 * (`tools.files: 0`), and a missing skill directory produced an empty
 * `listFiles()` for the same reason.
 */
export function releaseToolFiles(root) {
  const missing = [...RELEASE_TOOL_FILES, ...RELEASE_SUPPORT_FILES, TOOL_SKILL_ENTRY, TOOL_SKILL_SOP]
    .filter((path) => !existsSync(join(root, path)));
  if (missing.length > 0) {
    fail('TOOLS_INCOMPLETE', `release toolchain is missing:\n- ${missing.join('\n- ')}`);
  }
  const libraries = listFiles(root, 'scripts/lib', (path) => path.endsWith('.mjs'));
  if (libraries.length === 0) fail('TOOLS_INCOMPLETE', 'release toolchain has no scripts/lib modules');
  return [...new Set([...RELEASE_TOOL_FILES, ...RELEASE_SUPPORT_FILES, ...libraries, ...listFiles(root, TOOL_SKILL_DIRECTORY)])].sort();
}

function sourceGate(root, tracked) {
  const problems = [];
  for (const path of tracked) {
    if (FORBIDDEN_SOURCE.test(path)) problems.push(`${path}: credential-like path may not be published in the source archive`);
  }
  return problems;
}

/**
 * Materialize the source archive a release publishes and read its entries back.
 *
 * The `git archive HEAD` invocation *is* the source manifest, so exporting this
 * one step lets `tests/release-scan-clean.test.mjs` scan exactly the bytes and
 * the same prefix the build scans instead of maintaining a second file list
 * (Greptile review 5872697951: a tracked fixture with a literal password URL
 * only surfaced as SOURCE_UNSAFE at publish time).
 *
 * @returns {{name: string, path: string, prefix: string,
 *   entries: Array<{path: string, content: Buffer}>}}
 */
export function createReleaseSource({ root, version, destination }) {
  const name = `heluo-forge-${version}-source.tar.gz`;
  const path = join(destination, name);
  const prefix = `heluo-forge-${version}/`;
  execFileSync('git', ['archive', '--format=tar.gz', `--prefix=${prefix}`, '-o', path, 'HEAD'], { cwd: root });
  const entries = readBundleEntries(path, { withContent: true, prefix, limits: SOURCE_ARCHIVE_LIMITS });
  return { name, path, prefix, entries };
}

/**
 * Build the public release directory.
 *
 * @param {{root?: string, toolRoot?: string, output: string, tag?: string, license?: string,
 *   allowDirty?: boolean, includeSource?: boolean, entry?: string, pairedEnterpriseVersion?: string}} input
 * `toolRoot` is where the maker/initializer toolchain is read from; it defaults to
 * the built checkout but tests (and a release captain assembling tools from a
 * separate verified tree) can point it elsewhere. It is never shipped as source.
 */
export function buildPublicRelease(input) {
  const entry = input.entry ?? ENTERPRISE_BASE;
  if (entry !== ENTERPRISE_BASE && entry !== ENGINEERING_SUITE) {
    fail('ENTRY_UNSUPPORTED', 'the full release supports only the enterprise base and engineering suite; use build-enterprise-bundle.mjs --entry --version for separately paired extensions');
  }
  const root = resolve(input.root ?? repo);
  const toolRoot = resolve(input.toolRoot ?? root);
  const output = resolve(input.output);
  if (!existsSync(join(root, 'package.json'))) fail('ROOT_INVALID', `${root} has no package.json`);
  if (existsSync(output) && readdirSync(output).length > 0) fail('OUTPUT_EXISTS', `output directory is not empty: ${output}`);

  const rootManifest = readJson(join(root, 'package.json'));
  const declaredLicense = input.license ?? licenseOf(rootManifest);
  if (declaredLicense === undefined) {
    fail('LICENSE_MISSING', 'a public release needs an explicit license: pass --license <SPDX> or set a non-UNLICENSED "license" in package.json');
  }
  if (!/^[A-Za-z0-9.+-]+$/u.test(declaredLicense)) fail('LICENSE_INVALID', `license "${declaredLicense}" is not an SPDX-like identifier`);

  // Validate the tool tree before any packing work: an incomplete toolchain is a
  // configuration error, not something to discover after the plugin artifact and
  // source archive have already been assembled.
  const toolFiles = releaseToolFiles(toolRoot);

  const gitState = assertCleanTag(root, { tag: input.tag, allowDirty: input.allowDirty === true });
  const tracked = gitState.git ? git(root, ['ls-tree', '-r', '--name-only', 'HEAD']).split('\n').filter(Boolean) : [];
  if (gitState.git) {
    const problems = sourceGate(root, tracked);
    if (problems.length > 0) fail('SOURCE_UNSAFE', `source tree failed the public gate:\n- ${problems.join('\n- ')}`);
  }

  const parent = dirname(output);
  mkdirSync(parent, { recursive: true });
  const staging = join(parent, `.heluo-public-${process.pid}-${Date.now().toString(36)}`);
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  try {
    const bundleDirectory = join(staging, 'artifact');
    // The tag names the release; every package in the artifact carries that one
    // version (CORP-DSH-PLAN-026 §7), so a member's name@version never means two
    // different byte sets across releases. Without a tag (the fallback path) the
    // source versions are kept as they are.
    const tagVersion = input.tag === undefined ? undefined : versionOfTag(input.tag);
    // Internal employee assembly may pair the neutral engineering bundle with
    // the private base version. The source tag is unchanged.
    const paired = input.pairedEnterpriseVersion;
    const pairedValid = paired === tagVersion
      || (typeof paired === 'string' && paired.startsWith(`${tagVersion}-corp.`) && /^[1-9]\d*$/u.test(paired.slice(tagVersion.length + 6)));
    if (paired !== undefined && (typeof paired !== 'string' || entry !== ENGINEERING_SUITE || input.includeSource !== false || tagVersion === undefined || !pairedValid)) {
      fail('VERSION_INVALID', 'the paired version must match the engineering source tag or its private enterprise build');
    }
    const releaseVersion = paired ?? tagVersion;
    const built = buildBundle({ root, entry, destination: bundleDirectory, version: releaseVersion });
    // Windows runners join with backslashes; extracting the name must survive
    // either separator or the whole absolute path becomes the "name" and the
    // rename below joins it into a nonexistent destination.
    const tarballName = baseNameOf(built.tarball);
    const tarballPath = join(staging, tarballName);
    renameSync(built.tarball, tarballPath);
    const entries = readBundleEntries(tarballPath, { withContent: true });
    const patchEntries = patchEntriesOf(entries);
    const shippedManifest = JSON.parse(String(entries.find((entry) => entry.path === 'package.json')?.content ?? '{}'));
    // 声明的默认层必须随包发出：缺了它装上也加载不到企业能力。
    const layerProblems = patchLayerProblems(shippedManifest, patchEntries);
    if (layerProblems.length > 0) {
      fail('ARTIFACT_INVALID', `public tarball has an incomplete patch layer set: ${layerProblems.join('; ')}`);
    }
    // A bundle may ship a base layer plus optional layers; neutrality is judged
    // on the set so a row that lives in an optional layer still counts.
    const neutral = assertNeutralPatch(patchEntries.map((entry) => entry.content.toString('utf8')), { required: requiredRowsForEntry(built.manifest.name) });
    if (neutral.length > 0) fail('ARTIFACT_NOT_NEUTRAL', `public tarball carries enterprise configuration:\n- ${neutral.join('\n- ')}`);
    if (entry === ENTERPRISE_BASE) assertIamValidatorMatches(entries, { toolRoot });
    const scan = scanReleaseFiles(entries.map((entry) => ({ path: entry.path, body: entry.content })), { publicOnly: true });
    if (scan.length > 0) fail('ARTIFACT_SENSITIVE', `public tarball failed the sensitive scan:\n- ${scan.join('\n- ')}`);

    const sidecar = writeBundleArtifacts({
      destination: staging,
      tarballPath,
      entry: { name: built.manifest.name, version: built.manifest.version },
      members: built.members,
      entries,
    });
    // Reuse the buyer's verifier on the artifact we are about to publish.
    const checked = verifyBundle(tarballPath, { manifestPath: sidecar.manifestPath });
    if (!checked.ok) fail('ARTIFACT_INVALID', `public tarball failed verification:\n- ${checked.errors.join('\n- ')}`);

    const licenses = collectLicenseInventory(entries, declaredLicense);
    if (licenses.inventory.find((item) => item.entry)?.license === 'UNLICENSED' && input.license === undefined) {
      fail('LICENSE_CONFLICT', 'package.json says UNLICENSED; pass --license to declare the release license explicitly');
    }
    const licensesText = stableJson({ schema: 'heluo-license-inventory/1', declared: declaredLicense, packages: licenses.inventory });
    writeFileSync(join(staging, 'LICENSES.json'), licensesText);

    let source = null;
    if (gitState.git && input.includeSource !== false) {
      const archive = createReleaseSource({ root, version: releaseVersion ?? rootManifest.version, destination: staging });
      // Read the bytes the archive actually holds rather than re-deriving the file
      // list: the gate below must judge what would be published.
      const sourceProblems = scanReleaseFiles(
        archive.entries.map((entry) => ({ path: entry.path, body: entry.content })),
        // Secrets only: `publicOnly` would also report host-path literals that the
        // source checker intentionally exempts on reviewed lines, which lives in
        // the scanner's own rules. `check:repo` stays the host-path gate.
        { publicOnly: false },
      );
      if (sourceProblems.length > 0) {
        fail('SOURCE_UNSAFE', `source archive failed the sensitive scan:\n- ${sourceProblems.join('\n- ')}`);
      }
      source = { name: archive.name, sha256: sha256(readFileSync(archive.path)), bytes: statSync(archive.path).size, commit: gitState.commit };
    }
    const toolPrefix = `${TOOL_NAME}-${TOOL_VERSION}/`;
    const toolBytes = writeBundleTarball(
      [
        ...toolFiles.map((path) => ({ path: `toolchain/${path}`, body: readFileSync(join(toolRoot, path)), mode: 0o644 })),
        {
          path: 'toolchain/README.md',
          mode: 0o644,
          body: Buffer.from(
            [
              `# ${TOOL_NAME} ${TOOL_VERSION}`,
              '',
              '解压后进入 `toolchain/`，使用 `.node-version` 锁定的 Node.js 版本。',
              `按[两段式制包回退 SOP](${TOOL_SKILL_SOP})核验公版、预览和制作员工 ZIP。`,
              '企业配置保存在仓库外权限为 `600` 的专用文件中，通过 `--config` 指定。',
              '包含技能管理器时，同时阅读 [技能管理器打包说明](packages/forge-plugin-skills-manager/docs/packaging.md)，补齐 Nacos 四项配置后再预检。',
              '终端凭据预置和受限交付条件见 SOP。个人 Key 和令牌由员工在目标终端使用。',
              '',
              `source commit: ${gitState.commit ?? 'not-a-git-checkout'}`,
              `plugin tarball: ${tarballName}`,
              '',
            ].join('\n'),
          ),
        },
      ],
      { prefix: toolPrefix },
    );
    const toolsName = `${TOOL_NAME}-${TOOL_VERSION}.tgz`;
    // The tool archive ships scripts and the skill to buyers, so it gets the same
    // content gate as the plugin artifact -- judged on the parsed entries, not on
    // the file list handed to the writer.
    const toolEntries = readBundleEntries(toolBytes, { withContent: true, prefix: toolPrefix });
    const toolProblems = scanReleaseFiles(
      toolEntries.map((entry) => ({ path: entry.path, body: entry.content })),
      { publicOnly: false },
    );
    if (toolProblems.length > 0) fail('TOOLS_SENSITIVE', `release toolchain failed the sensitive scan:\n- ${toolProblems.join('\n- ')}`);
    writeFileSync(join(staging, toolsName), toolBytes);
    const tools = { name: toolsName, sha256: sha256(toolBytes), bytes: toolBytes.length, files: toolFiles.length };

    const release = {
      schema: PUBLIC_RELEASE_SCHEMA,
      entry: { name: built.manifest.name, version: built.manifest.version },
      tag: gitState.tag,
      commit: gitState.commit,
      git: gitState.git,
      license: { declared: declaredLicense, packageJson: rootManifest.license ?? null },
      toolchain: { node: process.version, npm: 'repo-scripts' },
      tools,
      artifact: { name: tarballName, sha256: sha256(readFileSync(tarballPath)), bytes: statSync(tarballPath).size, files: entries.length },
      source,
      configNeutral: true,
    };
    const releaseText = stableJson(release);
    writeFileSync(join(staging, 'release-manifest.json'), releaseText);
    writeFileSync(
      join(staging, 'README.md'),
      [
        '# 公版发布制品',
        '',
        `插件包：${tarballName}`,
        `版本：${built.manifest.version}`,
        `许可：${declaredLicense}`,
        `提交：${gitState.commit ?? 'not-a-git-checkout'}`,
        '',
        '本目录只包含公版插件、制作工具与清单；不包含企业配置、密钥或个人数据。',
        '使用 `bundle-manifest.json` 与 `SHA256SUMS` 校验下载完整性后再交付员工或制作私版。',
        '',
      ].join('\n'),
    );

    // `writeBundleArtifacts` already wrote an artifact-level SHA256SUMS here;
    // the delivery-level file below replaces it, so it must not be hashed as a
    // sibling (that would record the old bytes and fail its own verification).
    const files = readdirSync(staging)
      .filter((name) => name !== 'artifact' && name !== 'SHA256SUMS')
      .sort()
      .map((name) => {
        const path = join(staging, name);
        return { name, sha256: sha256(readFileSync(path)), bytes: statSync(path).size };
      });
    const sums = `${files.map((file) => `${file.sha256}  ${file.name}`).join('\n')}\n`;
    writeFileSync(join(staging, 'SHA256SUMS'), sums);
    const dirScan = scanReleaseFiles(files.filter((file) => file.name.endsWith('.json') || file.name.endsWith('.md')).map((file) => ({ path: file.name, body: readFileSync(join(staging, file.name)) })), { publicOnly: true });
    if (dirScan.length > 0) fail('RELEASE_SENSITIVE', `release sidecars failed the sensitive scan:\n- ${dirScan.join('\n- ')}`);

    rmSync(bundleDirectory, { recursive: true, force: true });
    if (existsSync(output)) rmSync(output, { recursive: true, force: true });
    renameSync(staging, output);
    return {
      output,
      tarball: join(output, tarballName),
      version: built.manifest.version,
      sha256: release.artifact.sha256,
      manifest: join(output, 'release-manifest.json'),
      sums: join(output, 'SHA256SUMS'),
      tools: join(output, toolsName),
      source: source === null ? null : join(output, source.name),
      license: declaredLicense,
      neutral: true,
    };
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
}

function parseArguments(argv) {
  const options = { root: repo, entry: undefined, tag: undefined, license: undefined, allowDirty: false, includeSource: true };
  const valued = new Map([
    ['--output', 'output'],
    ['--entry', 'entry'],
    ['--tag', 'tag'],
    ['--license', 'license'],
    ['--repo-root', 'root'],
    ['--tool-root', 'toolRoot'],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--allow-dirty') {
      options.allowDirty = true;
      continue;
    }
    if (argument === '--no-source') {
      options.includeSource = false;
      continue;
    }
    const field = valued.get(argument);
    if (field === undefined) throw new Error(`unexpected argument ${argument}`);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${argument} needs a value`);
    options[field] = value;
    index += 1;
  }
  if (typeof options.output !== 'string' || options.output === '') throw new Error('--output is required');
  return options;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArguments(process.argv.slice(2));
    const result = buildPublicRelease(options);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

export { parseArguments, licenseOf };
