import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { writeBundleTarball } from '../../../scripts/lib/bundle-write.mjs';
import { writeZip } from '../../../tests/fixtures/zip-writer.mjs';
import { buildReport, redactSensitivePaths } from '../lib/gate-report.mjs';

const CLI = fileURLToPath(new URL('../aihub-gate.mjs', import.meta.url));

test('任何 finding 的 message 都把个人路径与主机路径替换为 <redacted>', () => {
  const macHome = ['/Users', 'alice', 'private', 'key.txt'].join('/');
  const winHome = ['C:', 'Users', 'bob', 'secret.txt'].join('\\');
  assert.equal(redactSensitivePaths(`link "${macHome}" escapes the skill root`), 'link "<redacted>" escapes the skill root');
  assert.equal(redactSensitivePaths(`path ${winHome} is outside the package`), 'path <redacted> is outside the package');
  assert.equal(redactSensitivePaths('~/.agents/skills/demo/SKILL.md'), '<redacted>');
  assert.equal(redactSensitivePaths('$HOME/.codex/config.toml'), '<redacted>');
  assert.equal(redactSensitivePaths(`${macHome} then ${winHome}`), '<redacted> then <redacted>');
  // 只替换路径本身；不是路径的同类片段原样保留
  assert.equal(
    redactSensitivePaths('see https://oa.corp.example/docs/guide and ~/.config/app/settings.json'),
    'see https://oa.corp.example/docs/guide and ~/.config/app/settings.json',
  );

  const report = buildReport({
    toolVersion: '0.1.0',
    gate: 'skill',
    target: './demo',
    findings: [{ code: 'SKILL_BROKEN_LINK', severity: 'error', file: 'SKILL.md', line: 3, message: `link "${macHome}" escapes` }],
  });
  assert.equal(report.findings[0].message, 'link "<redacted>" escapes');
});
const runCli = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', cwd });

test('findings 严格按 severity / file / 数值 line / code / message 的 UTF-16 码元序排序', () => {
  const report = buildReport({
    toolVersion: '0.1.0',
    gate: 'skill',
    target: './demo',
    baseline: { securityRulesCount: 2, enterpriseVersion: undefined },
    findings: [
      { code: 'W1', severity: 'warning', file: 'a.md', message: 'w' },
      { code: 'E2', severity: 'error', file: 'b.md', line: 10, message: 'ten' },
      { code: 'E1', severity: 'error', file: 'b.md', line: 2, message: 'two' },
      { code: 'E0', severity: 'error', file: 'b.md', message: 'no-line' },
      { code: 'EA', severity: 'error', file: 'A.md', message: 'upper-before-lower' },
    ],
  });
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.passed, false);
  assert.deepEqual(report.baseline, { securityRulesCount: 2 });
  assert.deepEqual(report.summary, { errors: 4, warnings: 1 });
  assert.deepEqual(report.findings.map((f) => f.code), ['EA', 'E0', 'E1', 'E2', 'W1']);
});

test('CLI --help / --version 与参数错误（退出码 2）分流正确', () => {
  const help = runCli(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /aihub-gate index/u);

  const ver = runCli(['--version']);
  assert.equal(ver.status, 0);
  assert.match(ver.stdout, /@heluo\/forge-enterprise-bundle@/u);

  assert.equal(runCli(['unknown']).status, 2);
  assert.equal(runCli(['index', 'missing.json']).status, 2);
  assert.equal(runCli(['skill', 'missing-dir', '--max-body-tokens', '0']).status, 2);
  assert.equal(runCli(['plugin', 'missing-dir', '--enterprise-version', 'bad']).status, 2);
});

test('CLI 端到端覆盖 index/plugin/skill 退出码 0/1/2 与根直放 zip 忽略外部文件名', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aihub-gate-cli-'));
  try {
    // 1. index: 缺失 --registry-allowlist -> 2；含外链 icon 缺 --icon-host-allowlist -> 1；合法 -> 0
    const idxPath = join(dir, 'index.json');
    writeFileSync(idxPath, JSON.stringify({
      format: 1,
      title: { en: 'Market' },
      plugins: [{
        name: '@heluo/demo',
        description: { en: 'Demo' },
        icon: 'https://cdn.corp.example/icon.png',
        versions: [{ version: '1.0.0', publishTimestamp: 1, source: { type: 'npm', registry: 'https://npm.corp.example/' } }],
      }],
    }), 'utf8');
    assert.equal(runCli(['index', idxPath, '--json']).status, 2);

    const noIconAllow = runCli(['index', idxPath, '--registry-allowlist', 'https://npm.corp.example/', '--json']);
    assert.equal(noIconAllow.status, 1);
    assert.equal(JSON.parse(noIconAllow.stdout).findings[0].code, 'INDEX_ICON_HOST_NOT_ALLOWED');

    const idxPass = runCli(['index', idxPath, '--registry-allowlist', 'https://npm.corp.example/', '--icon-host-allowlist', 'cdn.corp.example', '--json']);
    assert.equal(idxPass.status, 0);
    const idxReport = JSON.parse(idxPass.stdout);
    assert.equal(idxReport.passed, true);
    assert.equal('baseline' in idxReport, false);

    // 2. skill: 根直放 zip 名带版本号（foo-0.1.0.zip）正常通过；含软链 zip / 目录被拦；非法 rules -> 2
    const skillZip = join(dir, 'foo-0.1.0-random.zip');
    writeFileSync(skillZip, writeZip([
      {
        path: 'SKILL.md',
        content: '---\nname: my-skill\ndescription: Works\n---\n\n# My Skill\n\n## 示例\n\n```sh\necho ok\n```\n',
      },
    ]));
    const skillOk = runCli(['skill', skillZip, '--json']);
    assert.equal(skillOk.status, 0, skillOk.stdout + skillOk.stderr);
    assert.equal(JSON.parse(skillOk.stdout).passed, true);

    const symZip = join(dir, 'sym.zip');
    writeFileSync(symZip, writeZip([
      { path: 'link', content: '/etc/passwd', mode: 0o120777 },
    ]));
    const symRes = runCli(['skill', symZip, '--json']);
    assert.equal(symRes.status, 1);
    assert.equal(JSON.parse(symRes.stdout).findings[0].code, 'ZIP_SYMLINK_FORBIDDEN');

    const encryptedZip = join(dir, 'enc.zip');
    writeFileSync(encryptedZip, writeZip([
      { path: 'SKILL.md', content: 'secret', flags: 0x01 },
    ]));
    const encRes = runCli(['skill', encryptedZip, '--json']);
    assert.equal(encRes.status, 1);
    assert.equal(JSON.parse(encRes.stdout).findings[0].code, 'ZIP_INVALID_ARCHIVE');

    const symDir = join(dir, 'sym-dir');
    symlinkSync(dir, symDir);
    assert.equal(runCli(['skill', symDir, '--json']).status, 1);
    assert.equal(runCli(['plugin', symDir, '--json']).status, 1);

    const badRules = join(dir, 'bad-rules.json');
    writeFileSync(badRules, '{not json', 'utf8');
    assert.equal(runCli(['skill', skillZip, '--security-rules', badRules, '--json']).status, 2);

    // 3. plugin: --enterprise-pkg（package.json 或 .tgz）覆盖默认基线，--enterprise-version 优先级更高
    const entPkg = join(dir, 'ent-package.json');
    writeFileSync(entPkg, JSON.stringify({ name: '@heluo/forge-enterprise-bundle', version: '0.2.0', engines: { dsh: '>=0.4.0' } }));
    const plugDir = join(dir, 'plug');
    mkdirSync(join(plugDir, 'src'), { recursive: true });
    writeFileSync(join(plugDir, 'package.json'), JSON.stringify({
      name: '@heluo/forge-plugin-demo',
      version: '1.0.0',
      description: 'Demo enterprise plugin',
      type: 'module',
      engines: { dsh: '>=0.3.0-rc.2' },
      main: './src/index.mjs',
      peerDependencies: { '@heluo/forge-enterprise-bundle': '0.1.0' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }), 'utf8');
    writeFileSync(join(plugDir, 'README.md'), '# Demo\n', 'utf8');
    writeFileSync(join(plugDir, 'src', 'index.mjs'), 'export function apply() {}\n', 'utf8');
    writeFileSync(join(plugDir, 'cordis.patch.yml'), [
      '- insert:',
      '    - id: demo-plugin-gate',
      '      name: cordis:group',
      '      group: true',
      "      inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@0.1.0': true }",
      '      config:',
      "        - id: demo-plugin",
      "          name: '@heluo/forge-plugin-demo'",
      '          config: {}',
      '',
    ].join('\n'), 'utf8');

    // 默认基线（构建期注入的底座版本）通过
    const byDefault = runCli(['plugin', plugDir, '--json']);
    assert.equal(byDefault.status, 0, byDefault.stdout + byDefault.stderr);

    // --enterprise-pkg 把基线换成 0.2.0：peer 与装配门 pin 都不再匹配，报告写明所用基线
    const overridden = runCli(['plugin', plugDir, '--enterprise-pkg', entPkg, '--json']);
    assert.equal(overridden.status, 1, overridden.stdout);
    const overriddenCodes = JSON.parse(overridden.stdout).findings.map((item) => item.code);
    assert.ok(overriddenCodes.includes('ADR34_PEER_MISMATCH'));
    assert.ok(overriddenCodes.includes('ADR34_GATE_INVALID'));
    assert.deepEqual(JSON.parse(overridden.stdout).baseline, {
      enterprisePackage: '@heluo/forge-enterprise-bundle',
      enterpriseVersion: '0.2.0',
      dshEngine: '>=0.4.0',
    });

    // --enterprise-version 优先于 --enterprise-pkg 的版本；engines.dsh 仍取自 --enterprise-pkg
    const priority = runCli(['plugin', plugDir, '--enterprise-pkg', entPkg, '--enterprise-version', '0.1.0', '--json']);
    assert.equal(priority.status, 0, priority.stdout + priority.stderr);
    assert.equal(JSON.parse(priority.stdout).baseline.enterpriseVersion, '0.1.0');
    assert.equal(JSON.parse(priority.stdout).baseline.dshEngine, '>=0.4.0');

    // --enterprise-pkg 也接受 npm 形态的 .tgz
    const entTgz = join(dir, 'ent-package.tgz');
    writeFileSync(entTgz, writeBundleTarball([{
      path: 'package.json',
      body: JSON.stringify({ name: '@heluo/forge-enterprise-bundle', version: '0.1.0', engines: { dsh: '>=0.3.0-rc.2' } }),
    }]));
    const fromTarball = runCli(['plugin', plugDir, '--enterprise-pkg', entTgz, '--json']);
    assert.equal(fromTarball.status, 0, fromTarball.stdout + fromTarball.stderr);
    assert.equal(JSON.parse(fromTarball.stdout).baseline.dshEngine, '>=0.3.0-rc.2');

    // --enterprise-pkg 必须给出精确版本；--enterprise-version 与 peer 不一致时阻断
    const rangedTgz = join(dir, 'ent-ranged.tgz');
    writeFileSync(rangedTgz, writeBundleTarball([{ path: 'package.json', body: JSON.stringify({ version: '^1.0.0' }) }]));
    assert.equal(runCli(['plugin', plugDir, '--enterprise-pkg', rangedTgz, '--json']).status, 2);
    const mismatched = runCli(['plugin', plugDir, '--enterprise-version', '0.3.0', '--json']);
    assert.equal(mismatched.status, 1);
    assert.ok(JSON.parse(mismatched.stdout).findings.some((item) => item.code === 'ADR34_PEER_MISMATCH'));

    // 参数异常与非归档目标
    assert.equal(runCli(['plugin', join(dir, 'missing-plug'), '--json']).status, 2);
    const notAnArchive = runCli(['plugin', entPkg, '--json']);
    assert.equal(notAnArchive.status, 1);
    assert.equal(JSON.parse(notAnArchive.stdout).findings[0].code, 'PLUGIN_ARCHIVE_INVALID');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
