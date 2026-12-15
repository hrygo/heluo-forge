import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { parsePackageConfig, readPackageConfig, packageSkillsManager } from '../packages/forge-plugin-skills-manager/scripts/package.mjs';
import { buildBundle } from '../scripts/build-enterprise-bundle.mjs';
import { readBundleEntries } from '../scripts/lib/bundle-archive.mjs';
import { execNpm } from '../scripts/lib/bundle-rules.mjs';
import { checkNacosRelease } from '../scripts/lib/nacos-release.mjs';
import { verifyBundle } from '../scripts/verify-enterprise-bundle.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const configuration = (url = 'http://nacos.corp.example/nacos') => [
  `plugin.nacos.serverUrl=${url}`, 'plugin.nacos.namespaceId=public',
  'plugin.nacos.username=svc-preset-fixture', 'plugin.nacos.password=" synthetic password "',
].join('\n');
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const readPreset = text => ({ nacos: Object.fromEntries([...text.matchAll(/^\s+(serverUrl|namespaceId|username|password|credentialsRef|timeoutMs): (.+)$/gmu)].map(([, key, value]) => [key, JSON.parse(value)])) });

test('standalone preset requires all four Nacos fields and rejects unrelated inputs without values in errors', () => {
  assert.equal(parsePackageConfig(configuration()).nacos.password, ' synthetic password ');
  for (const field of ['serverUrl', 'namespaceId', 'username', 'password']) {
    assert.throws(() => parsePackageConfig(configuration().split('\n').filter(line => !line.startsWith(`plugin.nacos.${field}=`)).join('\n')), { code: 'CONFIG_INVALID' });
  }
  for (const line of ['plugin.iam.clientId=synthetic-hidden-value', 'plugin.iam.secrets.clientSecret=synthetic-hidden-value', 'HELUO_NACOS_USERNAME_ENV=synthetic-hidden-value', 'plugin.nacos.timeoutMs=synthetic-hidden-value', 'plugin.nacos.password=synthetic-hidden-value']) {
    assert.throws(() => parsePackageConfig(configuration() + '\n' + line), error => !error.message.includes('synthetic-hidden-value'));
  }
  const withUserInfo = new URL('http://nacos.corp.example');
  withUserInfo.username = 'svc-ci';
  withUserInfo.password = 'synthetic-hidden-value';
  for (const value of ['ftp://nacos.corp.example', withUserInfo.href, 'http://nacos.corp.example/?token=synthetic-hidden-value']) {
    assert.throws(() => parsePackageConfig(configuration(value)), { code: 'CONFIG_INVALID' });
  }
});

test('standalone runtime matching accepts its root runtime and rejects changed bytes', () => {
  const runtime = readFileSync(join(repo, 'packages/forge-plugin-skills-manager/lib/nacos.js'));
  const options = { installed: true, runtimePath: 'lib/nacos.js', fail };
  const result = checkNacosRelease([{ path: 'lib/nacos.js', content: runtime }], parsePackageConfig(configuration()), options);
  assert.deepEqual(result.embeddedSecrets, ['nacos.password']);
  assert.throws(() => checkNacosRelease([{ path: 'lib/nacos.js', content: Buffer.from('changed') }], parsePackageConfig(configuration()), options), { code: 'NACOS_RUNTIME_MISMATCH' });
});

test('the CLI reads a private file, supports dry-run, and never prints configuration values', () => {
  const work = mkdtempSync(join(tmpdir(), 'forge-skills-preset-cli-'));
  try {
    const file = join(work, 'private.env'); writeFileSync(file, configuration(), { mode: 0o600 });
    if (process.platform === 'win32') {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', String.raw`
$ErrorActionPreference='Stop'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=New-Object Security.AccessControl.FileSecurity
$acl.SetOwner($sid)
$acl.SetAccessRuleProtection($true,$false)
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($sid,'FullControl','Allow')))
Set-Acl -LiteralPath $env:FORGE_SKILLS_TEST_FILE -AclObject $acl
`], { env: { ...process.env, FORGE_SKILLS_TEST_FILE: file, PSModulePath: join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules') }, stdio: 'pipe', windowsHide: true });
    }
    assert.equal(readPackageConfig(file), configuration());
    const output = join(work, 'output');
    const text = execFileSync(process.execPath, [join(repo, 'packages/forge-plugin-skills-manager/scripts/package.mjs'), '--config', file, '--version', '0.1.0-cli.test', '--output', output, '--dry-run'], { encoding: 'utf8', stdio: 'pipe', timeout: 60000 });
    assert.equal(JSON.parse(text).written, false); assert.equal(existsSync(output), false);
    assert.equal(text.includes('synthetic password'), false); assert.equal(text.includes('http://nacos.corp.example'), false);
    assert.throws(() => packageSkillsManager({ configText: configuration(), output: join(repo, 'dist-preset-forbidden'), version: '0.1.0-cli.test' }), /outside/);
  } finally { rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 }); }
});

test('private TGZ carries Nacos credentials and installs offline with the exact external base', async () => {
  const work = mkdtempSync(join(tmpdir(), 'forge-skills-preset-test-'));
  const server = createServer(async (req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url.endsWith('/auth/user/login')) {
      let body = ''; for await (const chunk of req) body += chunk;
      const form = new URLSearchParams(body);
      assert.equal(form.get('username'), 'svc-preset-fixture'); assert.equal(form.get('password'), ' synthetic password ');
      res.end(JSON.stringify({ accessToken: 'synthetic-read-token', tokenTtl: 1000 }));
    } else { assert.equal(req.headers.authorization, 'Bearer synthetic-read-token'); res.end(JSON.stringify({ code: 0, data: { pageItems: [], totalCount: 0, pagesAvailable: 0, pageNumber: 1 } })); }
  });
  await new Promise(accept => server.listen(0, '127.0.0.1', accept));
  try {
    const configText = configuration(`http://127.0.0.1:${server.address().port}/nacos`);
    const output = join(work, 'private');
    const preview = packageSkillsManager({ configText, output, version: '0.1.0-corp.test', dryRun: true });
    assert.equal(preview.written, false); assert.equal(existsSync(output), false);
    const enterpriseBaseVersion = '0.1.1-corp.9';
    const made = packageSkillsManager({ configText, output, version: '0.1.0-corp.test', enterpriseBaseVersion });
    assert.equal(made.written, true); assert.equal(verifyBundle(made.tarball).ok, true);
    assert.equal(JSON.stringify(made).includes('synthetic password'), false);
    assert.equal(readFileSync(join(output, 'packaging-receipt.json'), 'utf8').includes('synthetic password'), false);
    const entries = readBundleEntries(made.tarball, { withContent: true });
    assert.equal(entries.find(entry => entry.path === 'lib/THIRD-PARTY-NOTICES.txt').content.toString('utf8'), readFileSync(join(repo, 'packages/forge-plugin-skills-manager/lib/THIRD-PARTY-NOTICES.txt'), 'utf8'));
    assert.ok(!entries.some(e => e.path.includes('forge-enterprise') || e.path.includes('forge-iam') || e.path.includes('.env')));
    const config = readPreset(entries.find(e => e.path === 'cordis.patch.yml').content.toString());
    const { username, password, ...connection } = parsePackageConfig(configText).nacos;
    for (const text of [JSON.stringify(preview), JSON.stringify(made), ...['packaging-receipt.json', 'bundle-manifest.json', 'SHA256SUMS'].map(name => readFileSync(join(output, name), 'utf8')),
      ...entries.filter(e => e.path !== 'private/nacos-credentials.json').map(e => e.content.toString('utf8'))]) {
      assert.ok(!text.includes(username)); assert.ok(!text.includes(password));
    }
    assert.deepEqual(config, { nacos: { ...connection, credentialsRef: 'bundled' } });
    assert.ok(!JSON.stringify(config).includes(username));
    assert.ok(!JSON.stringify(config).includes(password));
    const credentials = entries.find(e => e.path === 'private/nacos-credentials.json');
    assert.equal(credentials.mode, '0600');
    assert.deepEqual(JSON.parse(credentials.content), { username, password });
    const manifest = JSON.parse(entries.find(e => e.path === 'package.json').content);
    assert.equal(manifest.peerDependencies['@heluo/forge-enterprise-bundle'], enterpriseBaseVersion);
    assert.match(entries.find(e => e.path === 'cordis.patch.yml').content.toString(), /'forgeEnterpriseBase@0\.1\.1-corp\.9': true/u);
    assert.ok(manifest.files.includes('private/nacos-credentials.json'), 'repacking must retain the credential file');
    const neutral = buildBundle({ entry: '@heluo/forge-plugin-skills-manager', destination: join(work, 'neutral') });
    const before = readBundleEntries(neutral.tarball, { withContent: true });
    // Negative control: the former neutral-only flow fails the exact preset assertion.
    const oldConfig = readPreset(before.find(e => e.path === 'cordis.patch.yml').content.toString());
    assert.throws(() => assert.deepEqual(oldConfig, config), { code: 'ERR_ASSERTION' });
    for (const entry of before.filter(e => !['package.json', 'cordis.patch.yml'].includes(e.path))) {
      const after = entries.find(e => e.path === entry.path);
      assert.deepEqual(after.content, entry.content); assert.equal(after.mode, entry.mode);
    }
    const project = join(work, 'install'); mkdirSync(project);
    writeFileSync(join(work, 'empty-npmrc'), '');
    const base = buildBundle({ entry: '@heluo/forge-enterprise-bundle', destination: join(work, 'base'), version: enterpriseBaseVersion });
    const installation = execNpm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', base.tarball, made.tarball], {
      cwd: project, env: { ...process.env, npm_config_cache: join(work, 'empty-cache'), npm_config_userconfig: join(work, 'empty-npmrc'), npm_config_registry: 'http://127.0.0.1:9' }, stdio: 'pipe', timeout: 60000,
    });
    assert.ok(!String(installation).includes(username)); assert.ok(!String(installation).includes(password));
    const installed = join(project, 'node_modules', '@heluo', 'forge-plugin-skills-manager');
    assert.ok(existsSync(join(project, 'node_modules', '@heluo', 'forge-enterprise-bundle', 'package.json')));
    assert.equal(existsSync(join(installed, 'node_modules', '@heluo', 'forge-enterprise-bundle')), false);
    assert.equal(existsSync(join(project, 'node_modules', '@heluo', 'forge-core-iam')), false);
    assert.deepEqual(readPreset(readFileSync(join(installed, 'cordis.patch.yml'), 'utf8')), config);
    const { createNacosClient } = await import(pathToFileURL(join(installed, 'lib/nacos.js')).href);
    const client = createNacosClient(config.nacos);
    assert.deepEqual((await client.list()).items, []);
    assert.deepEqual(config, { nacos: { ...connection, credentialsRef: 'bundled' } }, 'runtime must not populate Host config with secrets');
    const oversized = join(work, 'oversized');
    assert.throws(() => packageSkillsManager({ configText: configText.replace(' synthetic password ', 'x'.repeat(16 << 10)), output: oversized, version: '0.1.0-corp.test' }), { code: 'CONFIG_INVALID' });
    assert.equal(existsSync(oversized), false);
    assert.throws(() => packageSkillsManager({ configText, output, version: '0.1.0-corp.test' }), { code: 'OUTPUT_EXISTS' });
    assert.throws(() => packageSkillsManager({ configText, output: join(work, 'same-version'), version: '0.1.0' }), { code: 'VERSION_UNCHANGED' });
    const unsafe = join(work, 'unsafe.env'); writeFileSync(unsafe, configText, { mode: 0o644 });
    assert.throws(() => readPackageConfig(unsafe), { code: 'CONFIG_PERMISSIONS' });
  } finally {
    server.closeAllConnections(); await new Promise(accept => server.close(accept));
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 });
  }
});
