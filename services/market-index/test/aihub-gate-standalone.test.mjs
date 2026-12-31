import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { buildAihubGate } from '../../../scripts/build-aihub-gate.mjs';
import { buildBundle } from '../../../scripts/build-enterprise-bundle.mjs';
import { discoverPackageSkills } from '../../../scripts/check-skills.mjs';
import { readBundleEntries } from '../../../scripts/lib/bundle-archive.mjs';
import { execNpm } from '../../../scripts/lib/bundle-rules.mjs';
import { writeZip } from '../../../tests/fixtures/zip-writer.mjs';
import { auditPluginEntries } from '../lib/gate-plugin.mjs';
import { auditSkillEntries } from '../lib/gate-skill.mjs';
import { loadGateDefaults } from '../lib/repo-defaults.mjs';

const MARKET_INDEX_DIR = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = resolve(MARKET_INDEX_DIR, '..', '..');
const FORBIDDEN_PACKAGES = new Set([
  '@heluo/forge-enterprise-bundle',
  '@heluo/forge-core-brand',
  '@heluo/forge-core-credentials-keychain',
  '@heluo/forge-core-iam',
  '@heluo/forge-core-policy',
  '@heluo/forge-plugin-market',
  '@heluo/forge-ui',
]);

function readDirForSkill(rootDir) {
  const entries = [];
  const walk = (dir, prefix) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const stat = lstatSync(full);
      if (stat.isDirectory()) walk(full, rel);
      else if (stat.isFile()) entries.push({ path: rel, bytes: new Uint8Array(readFileSync(full)), mode: stat.mode & 0o7777 });
    }
  };
  walk(rootDir, '');
  return entries;
}

test('独立产物构建（单文件 .mjs + 0755 .tgz + SHA256SUMS + npm 离线安装）脱离仓库独立运行', async () => {
  // 使用真实路径避免 macOS /var -> /private/var 符号链接掩盖 process.argv[1] 入口污染。
  const work = mkdtempSync(join(realpathSync(tmpdir()), 'aihub-gate-standalone-'));
  const outDir = join(work, 'artifacts');
  const isolatedDir = join(work, 'isolated');
  const npmDir = join(work, 'npm-consumer');
  const bundleDir = join(work, 'plugin-bundle');
  try {
    const built = await buildAihubGate({ output: outDir, version: '0.1.0' });
    // 严守 issue #12：不在仓库 services/market-index/ 下创建 package.json
    assert.equal(existsSync(join(MARKET_INDEX_DIR, 'package.json')), false);

    // 校验单文件与 .tgz 均不含 node:child_process 且 SHA256SUMS.txt / build-manifest.json 完整一致
    const singleBytes = readFileSync(built.singleFile);
    const singleText = singleBytes.toString('utf8');
    assert.equal(/node:child_process/u.test(singleText), false);
    const singleSha = createHash('sha256').update(singleBytes).digest('hex');
    const tarballBytes = readFileSync(built.tarballPath);
    const tarballSha = createHash('sha256').update(tarballBytes).digest('hex');
    const sumsText = readFileSync(built.sumsPath, 'utf8');
    assert.ok(sumsText.includes(`${singleSha}  aihub-gate.mjs`));
    assert.ok(sumsText.includes(`${tarballSha}  heluo-aihub-gate-0.1.0.tgz`));

    const manifest = JSON.parse(readFileSync(built.manifestPath, 'utf8'));
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.toolVersion, '0.1.0');
    assert.equal(manifest.nodeEngine, '>=20.11.0');
    // 溯源必须说明源树是否干净：HEAD 的 SHA 不足以代表未提交的改动
    const gitStatus = spawnSync('git', ['status', '--porcelain'], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(gitStatus.status, 0, gitStatus.stderr);
    assert.equal(manifest.sourceDirty, gitStatus.stdout.trim() !== '');
    assert.equal(manifest.artifacts.find((item) => item.name === 'aihub-gate.mjs')?.sha256, singleSha);
    assert.equal(manifest.artifacts.find((item) => item.name === 'heluo-aihub-gate-0.1.0.tgz')?.sha256, tarballSha);

    // 校验 .tgz 内 package/aihub-gate.mjs 权限为 0755 且不含 node:child_process
    const tgzEntries = readBundleEntries(built.tarballPath, { withContent: true });
    const binEntry = tgzEntries.find((entry) => entry.path === 'aihub-gate.mjs');
    assert.ok(binEntry, 'tarball must contain aihub-gate.mjs');
    assert.equal(binEntry.mode, '0755');
    assert.equal(/node:child_process/u.test(binEntry.content.toString('utf8')), false);

    // 复制到仓外空目录并脱仓执行三大子命令正反用例（涵盖 0 / 1 / 2 退出码与 --security-rules）
    const isolatedCli = join(isolatedDir, 'aihub-gate.mjs');
    mkdirSync(isolatedDir, { recursive: true });
    copyFileSync(built.singleFile, isolatedCli);

    const ver = spawnSync(process.execPath, [isolatedCli, '--version'], { cwd: isolatedDir, encoding: 'utf8' });
    assert.equal(ver.status, 0, ver.stderr);
    assert.match(ver.stdout, /^aihub-gate 0\.1\.0/u);

    const idxFile = join(isolatedDir, 'index.json');
    writeFileSync(idxFile, JSON.stringify({
      format: 1,
      title: { en: 'Enterprise' },
      description: { en: 'Curated by AIHUB' },
      plugins: [{
        name: '@heluo/demo',
        description: { en: 'Demo' },
        homepage: 'https://aihub.corp.example/plugins/demo',
        icon: 'data:image/png;base64,AAAA',
        versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'npm', registry: 'https://npm.corp.example/' } }],
      }],
    }), 'utf8');
    const idxOk = spawnSync(process.execPath, [
      isolatedCli, 'index', './index.json',
      '--base', 'https://aihub.corp.example/plugin-index.json',
      '--registry-allowlist', 'https://npm.corp.example/',
      '--homepage-host-allowlist', 'aihub.corp.example',
      '--json',
    ], { cwd: isolatedDir, encoding: 'utf8' });
    assert.equal(idxOk.status, 0, idxOk.stdout + idxOk.stderr);

    const badIdx = spawnSync(process.execPath, [
      isolatedCli, 'index', './index.json', '--registry-allowlist', 'https://other.corp.example/', '--json',
    ], { cwd: isolatedDir, encoding: 'utf8' });
    assert.equal(badIdx.status, 1);
    assert.equal(JSON.parse(badIdx.stdout).findings[0].code, 'INDEX_REGISTRY_NOT_ALLOWED');

    const missingAllowlist = spawnSync(process.execPath, [isolatedCli, 'index', './index.json', '--json'], { cwd: isolatedDir, encoding: 'utf8' });
    assert.equal(missingAllowlist.status, 2);

    const pluginBuilt = buildBundle({ entry: '@heluo/forge-plugin-experts', destination: bundleDir });
    const pluginOk = spawnSync(process.execPath, [isolatedCli, 'plugin', pluginBuilt.tarball, '--json'], { cwd: isolatedDir, encoding: 'utf8' });
    assert.equal(pluginOk.status, 0, pluginOk.stdout + pluginOk.stderr);

    const forbiddenPlugin = spawnSync(process.execPath, [isolatedCli, 'plugin', join(REPO_ROOT, 'packages', 'forge-ui'), '--json'], { cwd: isolatedDir, encoding: 'utf8' });
    assert.equal(forbiddenPlugin.status, 1);
    assert.ok(JSON.parse(forbiddenPlugin.stdout).findings.some((item) => item.code === 'PLUGIN_ROLE_FORBIDDEN'));

    const skillFile = join(isolatedDir, 'sample-1.0.zip');
    writeFileSync(skillFile, writeZip([{
      path: 'SKILL.md',
      content: '---\nname: sample-skill\ndescription: Standalone check\n---\n\n# Sample Skill\n\n## 示例\n\n```sh\necho hi\n```\n',
    }]));
    const skillOk = spawnSync(process.execPath, [isolatedCli, 'skill', './sample-1.0.zip', '--json'], { cwd: isolatedDir, encoding: 'utf8' });
    assert.equal(skillOk.status, 0, skillOk.stdout + skillOk.stderr);

    const realSkillDir = join(REPO_ROOT, 'packages', 'forge-plugin-mail', 'skills', 'xiaoyuan-mail');
    const rulesFile = join(isolatedDir, 'rules.json');
    writeFileSync(rulesFile, JSON.stringify({
      version: 1,
      rules: [{ id: 'DEMO_MATCH', severity: 'high', pattern: 'xiaoyuan-mail', flags: 'g', description: 'demo hit' }],
    }), 'utf8');
    const skillRuleHit = spawnSync(process.execPath, [isolatedCli, 'skill', realSkillDir, '--security-rules', rulesFile, '--json'], { cwd: isolatedDir, encoding: 'utf8' });
    assert.equal(skillRuleHit.status, 1);
    assert.ok(JSON.parse(skillRuleHit.stdout).findings.some((item) => item.code === 'SEC_CUSTOM_RULE_MATCH'));

    // 模拟 AIHUB 流水线离线安装 npm CLI .tgz，验证 bin 符号链接入口（realpathSync）可正常执行
    mkdirSync(npmDir, { recursive: true });
    writeFileSync(join(npmDir, 'package.json'), JSON.stringify({ name: 'aihub-npm-consumer', private: true }), 'utf8');
    execNpm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', built.tarballPath], {
      cwd: npmDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const installedEntry = join(npmDir, 'node_modules', '@heluo', 'aihub-gate', 'aihub-gate.mjs');
    assert.ok(existsSync(installedEntry));
    const viaInstalled = spawnSync(process.execPath, [installedEntry, '--version'], { cwd: npmDir, encoding: 'utf8' });
    assert.equal(viaInstalled.status, 0, viaInstalled.stderr);
    assert.match(viaInstalled.stdout, /^aihub-gate 0\.1\.0/u);
    if (process.platform !== 'win32') {
      const binLink = join(npmDir, 'node_modules', '.bin', 'aihub-gate');
      assert.ok(lstatSync(binLink).isSymbolicLink());
      const viaBin = spawnSync(process.execPath, [binLink, '--version'], { cwd: npmDir, encoding: 'utf8' });
      assert.equal(viaBin.status, 0, viaBin.stderr);
      assert.match(viaBin.stdout, /^aihub-gate 0\.1\.0/u);
      // 额外确认自定义符号链接入口同样正常解析
      const customLink = join(isolatedDir, 'aihub-gate-link');
      symlinkSync(isolatedCli, customLink);
      const viaCustomLink = spawnSync(process.execPath, [customLink, '--version'], { cwd: isolatedDir, encoding: 'utf8' });
      assert.equal(viaCustomLink.status, 0, viaCustomLink.stderr);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test('仓内全部可交付插件 .tgz、禁上架包与随包 Skill 全量自检', async () => {
  const defaults = await loadGateDefaults();
  const work = mkdtempSync(join(tmpdir(), 'aihub-gate-repo-matrix-'));
  try {
    const packagesDir = join(REPO_ROOT, 'packages');
    let deliverableCount = 0;
    let forbiddenCount = 0;

    for (const dir of readdirSync(packagesDir).sort()) {
      const pkgDir = join(packagesDir, dir);
      const manifestPath = join(pkgDir, 'package.json');
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));

      if (FORBIDDEN_PACKAGES.has(manifest.name)) {
        forbiddenCount += 1;
        const findings = auditPluginEntries(
          [{ path: 'package.json', bytes: new Uint8Array(readFileSync(manifestPath)) }],
          { expectedEnterpriseVersion: defaults.enterpriseVersion, protectedIds: defaults.protectedIds, protectedNames: defaults.protectedNames },
        );
        assert.ok(
          findings.some((item) => item.code === 'PLUGIN_ROLE_FORBIDDEN'),
          `expected PLUGIN_ROLE_FORBIDDEN for ${manifest.name}`,
        );
        continue;
      }

      deliverableCount += 1;
      const dest = join(work, dir);
      const built = buildBundle({ entry: manifest.name, destination: dest });
      const entries = readBundleEntries(built.tarball, { withContent: true }).map((entry) => ({
        path: entry.path,
        bytes: new Uint8Array(entry.content),
        mode: Number.parseInt(entry.mode, 8),
      }));
      const findings = auditPluginEntries(entries, {
        expectedEnterpriseVersion: defaults.enterpriseVersion,
        archive: true,
        protectedIds: defaults.protectedIds,
        protectedNames: defaults.protectedNames,
      });
      assert.deepEqual(findings, [], `expected 0 findings for ${manifest.name}, got ${JSON.stringify(findings)}`);
    }

    assert.equal(forbiddenCount, FORBIDDEN_PACKAGES.size);
    assert.ok(deliverableCount >= 13, `expected at least 13 deliverable plugins, got ${deliverableCount}`);

    const skillFiles = discoverPackageSkills(REPO_ROOT);
    assert.ok(skillFiles.length >= 5, `expected at least 5 package skills, got ${skillFiles.length}`);
    for (const skillMd of skillFiles) {
      const skillDir = dirname(skillMd);
      const rel = relative(REPO_ROOT, skillDir);
      const findings = auditSkillEntries(readDirForSkill(skillDir), {
        sourceKind: 'directory',
        dirName: skillDir.split(/[\\/]/u).at(-1),
      });
      assert.deepEqual(findings, [], `expected 0 findings for ${rel}, got ${JSON.stringify(findings)}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
