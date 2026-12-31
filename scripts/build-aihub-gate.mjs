#!/usr/bin/env node
/**
 * Build standalone, zero-dependency AIHUB gate artifacts (CORP-DSH-DESIGN-044 §10.1):
 *   1. single-file ESM CLI: `aihub-gate.mjs` (mode 0755, target node20)
 *   2. deterministic npm CLI tarball: `heluo-aihub-gate-<version>.tgz` (assembled in os.tmpdir(),
 *      modes normalized via `rewriteArchiveModes` so `package/aihub-gate.mjs` stays 0755)
 *   3. `SHA256SUMS.txt` and `build-manifest.json`
 *
 * Strictly NEVER writes `services/market-index/package.json` (issue #12 / check:repo).
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import esbuild from 'esbuild';

import { exactEnterpriseVersion } from './lib/forge-dependency-rules.mjs';
import { execNpm } from './lib/bundle-rules.mjs';
import { rewriteArchiveModes } from './lib/bundle-write.mjs';
import { readBundleEntries } from './lib/bundle-archive.mjs';
import { loadGateDefaults, TOOL_VERSION } from '../services/market-index/lib/repo-defaults.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUTPUT = join(REPO_ROOT, 'dist', 'aihub-gate');
const ENTRY = join(REPO_ROOT, 'services', 'market-index', 'aihub-gate.mjs');
const REPO_DEFAULTS_PATH = resolve(REPO_ROOT, 'services', 'market-index', 'lib', 'repo-defaults.mjs');

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function gitOutput(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * The commit the artifacts are built beside, and whether the working tree differs from it.
 * The bundle is read from the working tree, so a dirty build does not correspond to the commit;
 * when Git cannot answer, the tree counts as dirty.
 */
function readSourceState(root) {
  const status = gitOutput(root, ['status', '--porcelain']);
  return {
    commit: gitOutput(root, ['rev-parse', 'HEAD']) ?? 'unknown',
    dirty: status === null || status !== '',
  };
}

function parseArgs(argv) {
  let output = DEFAULT_OUTPUT;
  let version = TOOL_VERSION;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--output' || arg === '-o') {
      const next = argv[index + 1];
      if (!next) throw new Error(`${arg} requires a directory path`);
      output = resolve(next);
      index += 1;
    } else if (arg === '--version') {
      const next = argv[index + 1];
      if (!exactEnterpriseVersion(next)) throw new Error(`--version requires an exact SemVer (got ${JSON.stringify(next)})`);
      version = next;
      index += 1;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { output, version, help };
}

function inlineDefaultsPlugin(defaults) {
  return {
    name: 'inline-aihub-gate-defaults',
    setup(build) {
      build.onResolve({ filter: /repo-defaults\.mjs$/u }, (args) => {
        const candidate = resolve(args.resolveDir, args.path);
        if (candidate === REPO_DEFAULTS_PATH) {
          return { path: 'virtual:aihub-gate-defaults', namespace: 'aihub-gate' };
        }
        return null;
      });
      build.onLoad({ filter: /.*/, namespace: 'aihub-gate' }, () => ({
        contents: `export const TOOL_VERSION = ${JSON.stringify(defaults.toolVersion)};\nexport async function loadGateDefaults() { return ${JSON.stringify(defaults)}; }\n`,
        loader: 'js',
      }));
    },
  };
}

function verifyBundledCode(code) {
  if (/node:child_process/u.test(code) || /from\s+['"]child_process['"]/u.test(code)) {
    throw new Error('standalone bundle must not contain node:child_process');
  }
  const importMatches = [...code.matchAll(/\bimport\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/gu)];
  const nonNode = importMatches.map((match) => match[1]).filter((spec) => !spec.startsWith('node:'));
  if (nonNode.length > 0) {
    throw new Error(`standalone bundle must only import node:* builtins (found: ${nonNode.join(', ')})`);
  }
  const argvMatches = code.match(/\bprocess\.argv\[1\]/gu) ?? [];
  const ownMainBody = /function isMainModule\(\)\s*\{[\s\S]*?\n\}/u.exec(code)?.[0] ?? '';
  const ownMatches = ownMainBody.match(/\bprocess\.argv\[1\]/gu) ?? [];
  if (ownMatches.length === 0 || argvMatches.length !== ownMatches.length) {
    throw new Error(`standalone bundle contains unexpected process.argv[1] entry guard (${argvMatches.length} total, ${ownMatches.length} in isMainModule)`);
  }
}

export async function buildAihubGate({ output = DEFAULT_OUTPUT, version = TOOL_VERSION } = {}) {
  const outputDir = resolve(output);
  if (outputDir === join(REPO_ROOT, 'services', 'market-index') || outputDir.startsWith(`${join(REPO_ROOT, 'services', 'market-index')}/`)) {
    throw new Error('refusing to write build artifacts inside services/market-index/ (issue #12)');
  }
  if (!exactEnterpriseVersion(version)) {
    throw new Error(`version must be an exact SemVer (got ${JSON.stringify(version)})`);
  }

  const baseDefaults = await loadGateDefaults();
  const defaults = { ...baseDefaults, toolVersion: version };
  const source = readSourceState(REPO_ROOT);

  mkdirSync(outputDir, { recursive: true });
  const singleFile = join(outputDir, 'aihub-gate.mjs');
  const stage = mkdtempSync(join(tmpdir(), 'heluo-aihub-gate-'));
  const packedDir = join(stage, '_packed');

  try {
    const result = await esbuild.build({
      entryPoints: [ENTRY],
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node20',
      write: false,
      plugins: [inlineDefaultsPlugin(defaults)],
      logLevel: 'silent',
    });
    if (result.outputFiles.length !== 1) throw new Error('expected exactly one esbuild output file');
    const code = result.outputFiles[0].text;
    verifyBundledCode(code);
    const shebangCount = (code.match(/^#!\/usr\/bin\/env node$/gmu) ?? []).length;
    const finalCode = shebangCount >= 1 ? code : `#!/usr/bin/env node\n${code}`;
    writeFileSync(singleFile, finalCode, 'utf8');
    chmodSync(singleFile, 0o755);

    // Stage npm CLI package strictly in os.tmpdir() (never inside services/market-index/).
    const pkgDir = join(stage, 'pkg');
    mkdirSync(pkgDir, { recursive: true });
    mkdirSync(packedDir, { recursive: true });
    copyFileSync(singleFile, join(pkgDir, 'aihub-gate.mjs'));
    chmodSync(join(pkgDir, 'aihub-gate.mjs'), 0o755);
    writeFileSync(join(pkgDir, 'README.md'), [
      '# @heluo/aihub-gate',
      '',
      `Standalone offline release gate CLI for AIHUB plugin and Skill publishing (version \`${version}\`).`,
      '',
      `- Node.js requirement: \`>=20.11.0\``,
      `- Default enterprise baseline: \`${defaults.enterprisePackage}@${defaults.enterpriseVersion}\` (\`engines.dsh: ${defaults.dshEngine}\`)`,
      `- Source commit: \`${source.commit}\` (working tree: ${source.dirty ? 'has uncommitted changes' : 'clean'})`,
      '',
      '## Usage',
      '',
      '```sh',
      'aihub-gate index ./index.json --base https://aihub.corp.example/plugin-index.json --registry-allowlist https://artifactory.corp.example/artifactory/api/npm/ --icon-host-allowlist aihub.corp.example --json',
      `aihub-gate plugin ./candidate.tgz --enterprise-version ${defaults.enterpriseVersion} --json`,
      'aihub-gate skill ./candidate-skill.zip --json',
      '```',
      '',
    ].join('\n'), 'utf8');
    writeFileSync(join(pkgDir, 'package.json'), `${JSON.stringify({
      name: '@heluo/aihub-gate',
      version,
      description: 'Standalone offline CI gate CLI for AIHUB format-1 plugin indexes, enterprise plugins, and Skills',
      type: 'module',
      license: 'UNLICENSED',
      engines: { node: '>=20.11.0' },
      bin: { 'aihub-gate': './aihub-gate.mjs' },
      files: ['aihub-gate.mjs', 'README.md'],
      dependencies: {},
    }, null, 2)}\n`, 'utf8');

    execNpm(['pack', '--ignore-scripts', '--offline', '--pack-destination', packedDir], {
      cwd: pkgDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const packedFiles = readdirSync(packedDir).filter((name) => name.endsWith('.tgz'));
    if (packedFiles.length !== 1) throw new Error('npm pack did not produce exactly one tarball');
    const rawTarball = join(packedDir, packedFiles[0]);
    const normalizedBytes = rewriteArchiveModes(rawTarball, new Map([['aihub-gate.mjs', 0o755]]));
    const tarballName = `heluo-aihub-gate-${version}.tgz`;
    const tarballPath = join(outputDir, tarballName);
    writeFileSync(tarballPath, normalizedBytes);

    // Self-check packed executable bit and absence of unexpected files.
    const verifiedEntries = readBundleEntries(tarballPath, { withContent: true });
    const binEntry = verifiedEntries.find((entry) => entry.path === 'aihub-gate.mjs');
    if (!binEntry || (Number.parseInt(binEntry.mode, 8) & 0o111) === 0) {
      throw new Error(`packed aihub-gate.mjs lost executable mode bit (got ${binEntry?.mode})`);
    }
    verifyBundledCode(binEntry.content.toString('utf8'));

    const singleBytes = readFileSync(singleFile);
    const sums = [
      { name: 'aihub-gate.mjs', sha256: sha256(singleBytes) },
      { name: tarballName, sha256: sha256(normalizedBytes) },
    ].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const sumsPath = join(outputDir, 'SHA256SUMS.txt');
    writeFileSync(sumsPath, `${sums.map((item) => `${item.sha256}  ${item.name}`).join('\n')}\n`, 'utf8');

    const manifest = {
      schemaVersion: 1,
      toolVersion: version,
      sourceCommit: source.commit,
      sourceDirty: source.dirty,
      nodeEngine: '>=20.11.0',
      baseline: {
        enterprisePackage: defaults.enterprisePackage,
        enterpriseVersion: defaults.enterpriseVersion,
        dshEngine: defaults.dshEngine,
        lockedDshVersion: defaults.lockedDshVersion,
        protectedIdsCount: defaults.protectedIds.length,
        protectedNamesCount: defaults.protectedNames.length,
      },
      artifacts: sums.map((item) => ({
        name: item.name,
        sha256: item.sha256,
        bytes: item.name === 'aihub-gate.mjs' ? singleBytes.byteLength : normalizedBytes.byteLength,
      })),
    };
    const manifestPath = join(outputDir, 'build-manifest.json');
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    return { singleFile, tarballPath, sumsPath, manifestPath, manifest };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
      process.stdout.write('Usage: node scripts/build-aihub-gate.mjs [--output <dir>] [--version <semver>]\n');
    } else {
      const built = await buildAihubGate({ output: args.output, version: args.version });
      process.stdout.write(`${JSON.stringify({
        singleFile: basename(built.singleFile),
        tarball: basename(built.tarballPath),
        sums: basename(built.sumsPath),
        manifest: basename(built.manifestPath),
        outputDir: dirname(built.singleFile),
        version: built.manifest.toolVersion,
        sourceDirty: built.manifest.sourceDirty,
        enterpriseBaseline: `${built.manifest.baseline.enterprisePackage}@${built.manifest.baseline.enterpriseVersion}`,
      }, null, 2)}\n`);
    }
  } catch (error) {
    process.stderr.write(`build-aihub-gate error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
