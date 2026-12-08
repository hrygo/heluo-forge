import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeRepoId,
  isValidRepoDomain,
  parseGitRepoUrl,
  resolveGitRepoConfig,
  safeGitSubpath,
  summarizeGitRepoConfig,
} from '../lib/git-url.js';

test('resolveGitRepoConfig: defaults and valid quota overrides', () => {
  const defaults = resolveGitRepoConfig(undefined);
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.binaryPath, 'git');
  assert.equal(defaults.maxRepositoryBytes, 256 << 20);
  assert.equal(defaults.maxTransientBytes, 512 << 20);
  assert.equal(defaults.timeoutMs, 120_000);
  assert.equal(defaults.probeTimeoutMs, 30_000);
  assert.deepEqual(summarizeGitRepoConfig(defaults), { enabled: true });

  const custom = resolveGitRepoConfig({
    enabled: true,
    maxRepositoryBytes: 128 << 20,
    maxTransientBytes: 256 << 20,
    timeoutMs: 60_000,
    probeTimeoutMs: 15_000,
  });
  assert.equal(custom.maxRepositoryBytes, 128 << 20);
  assert.equal(custom.maxTransientBytes, 256 << 20);
  assert.equal(custom.timeoutMs, 60_000);
  assert.equal(custom.probeTimeoutMs, 15_000);
});

test('resolveGitRepoConfig: rejects unknown keys (including removed allowlists) and invalid quotas', () => {
  assert.throws(() => resolveGitRepoConfig({ allowedHosts: ['github.com'] }), { code: 'error.repo.config' });
  assert.throws(() => resolveGitRepoConfig({ allowHttpHosts: ['git.corp.example'] }), { code: 'error.repo.config' });
  assert.throws(() => resolveGitRepoConfig({ maxRepositoryBytes: 100 << 20, maxTransientBytes: 50 << 20 }), { code: 'error.repo.config' });
  assert.throws(() => resolveGitRepoConfig({ timeoutMs: 1000 }), { code: 'error.repo.config' });
  assert.throws(() => resolveGitRepoConfig({ enabled: 'yes' }), { code: 'error.repo.config' });
  assert.throws(() => resolveGitRepoConfig({ binaryPath: 'git.cmd' }), { code: 'error.repo.config' });
});

test('isValidRepoDomain: validates DNS domain format and rejects IPs, localhost, and malformed hosts', () => {
  for (const good of ['github.com', 'gitee.com', 'gitlab.com', 'git.corp.example', 'code-01.my-org.cn', 'a.b.c.example.org', 'xn--bcher-kva.example']) {
    assert.equal(isValidRepoDomain(good), true, `expected valid domain: ${good}`);
  }
  for (const bad of [
    '',
    'localhost',
    'sub.localhost',
    'intranet',
    '127.0.0.1',
    '169.254.169.254',
    '192.0.2.1',
    '[::1]',
    '::1',
    '.github.com',
    'github.com.',
    'git..example.com',
    '-bad.example.com',
    'bad-.example.com',
    'bad_host.example.com',
    'example.123',
    `${'a'.repeat(64)}.example.com`,
    `${'a'.repeat(50)}.${'b'.repeat(50)}.${'c'.repeat(50)}.${'d'.repeat(50)}.${'e'.repeat(55)}.com`,
  ]) {
    assert.equal(isValidRepoDomain(bad), false, `expected invalid domain: ${bad}`);
  }
});

test('parseGitRepoUrl: supports HTTP and HTTPS across GitHub, Gitee, and any valid domain', () => {
  const shorthand = parseGitRepoUrl({ url: 'MichengAI/dsh-skills-manager' });
  assert.equal(shorthand.host, 'github.com');
  assert.equal(shorthand.source.owner, 'michengai');
  assert.equal(shorthand.source.name, 'dsh-skills-manager');
  assert.equal(shorthand.cloneUrl, 'https://github.com/michengai/dsh-skills-manager.git');
  assert.equal(shorthand.source.ref, '');
  assert.equal(shorthand.source.subdirectory, '');

  const githubHttps = parseGitRepoUrl({ url: 'https://github.com/MichengAI/dsh-skills-manager.git/' });
  assert.equal(githubHttps.id, shorthand.id);

  const githubHttp = parseGitRepoUrl({ url: 'http://github.com/org/skills-repo' });
  assert.equal(githubHttp.cloneUrl, 'http://github.com/org/skills-repo.git');
  assert.equal(githubHttp.source.url, 'http://github.com/org/skills-repo');
  assert.notEqual(githubHttp.id, parseGitRepoUrl({ url: 'https://github.com/org/skills-repo' }).id);

  const treeUrl = parseGitRepoUrl({ url: 'https://github.com/org/skills-repo/tree/main/skills/review' });
  assert.equal(treeUrl.source.ref, 'main');
  assert.equal(treeUrl.source.subdirectory, 'skills/review');
  assert.equal(treeUrl.cloneUrl, 'https://github.com/org/skills-repo.git');

  const blobSkill = parseGitRepoUrl({ url: 'https://github.com/org/skills-repo/blob/release-1/tools/lint/SKILL.md' });
  assert.equal(blobSkill.source.ref, 'release-1');
  assert.equal(blobSkill.source.subdirectory, 'tools/lint');

  const rootBlobSkill = parseGitRepoUrl({ url: 'https://github.com/org/skills-repo/blob/main/SKILL.md' });
  assert.equal(rootBlobSkill.source.ref, 'main');
  assert.equal(rootBlobSkill.source.subdirectory, '');

  const giteeHttp = parseGitRepoUrl({ url: 'http://gitee.com/corp-team/ai-skills' });
  assert.equal(giteeHttp.host, 'gitee.com');
  assert.equal(giteeHttp.source.owner, 'corp-team');
  assert.equal(giteeHttp.source.name, 'ai-skills');
  assert.equal(giteeHttp.cloneUrl, 'http://gitee.com/corp-team/ai-skills.git');

  const giteeNested = parseGitRepoUrl({ url: 'https://gitee.com/corp-team/sub-group/ai-skills/tree/dev/skills/demo' });
  assert.equal(giteeNested.source.owner, 'corp-team/sub-group');
  assert.equal(giteeNested.source.name, 'ai-skills');
  assert.equal(giteeNested.source.ref, 'dev');
  assert.equal(giteeNested.source.subdirectory, 'skills/demo');
  assert.equal(giteeNested.cloneUrl, 'https://gitee.com/corp-team/sub-group/ai-skills.git');

  // Arbitrary valid domain over HTTP with port (no allowlist needed)
  const selfHosted = parseGitRepoUrl({ url: 'http://git.corp.example:8080/platform/skills', ref: 'v1.0', subdirectory: 'ops/deploy' });
  assert.equal(selfHosted.host, 'git.corp.example:8080');
  assert.equal(selfHosted.cloneUrl, 'http://git.corp.example:8080/platform/skills.git');
  assert.equal(selfHosted.source.ref, 'v1.0');
  assert.equal(selfHosted.source.subdirectory, 'ops/deploy');

  const gitlab = parseGitRepoUrl({ url: 'https://gitlab.com/team/sub/skills/-/tree/main/tools' });
  assert.equal(gitlab.host, 'gitlab.com');
  assert.equal(gitlab.source.owner, 'team/sub');
  assert.equal(gitlab.source.name, 'skills');
  assert.equal(gitlab.source.ref, 'main');
  assert.equal(gitlab.source.subdirectory, 'tools');
});

test('parseGitRepoUrl: rejects invalid domains, IPs, localhost, local paths, SSH, ext protocol, credentials, and option injection', () => {
  // 带 userinfo 的地址天生形似邮箱，按仓库既有测试的做法由片段拼接，避免被敏感扫描的 email 规则命中。
  const withUser = (user, host, rest = '') => `${user}@${host}${rest}`;
  for (const [label, input] of [
    ['empty', { url: '' }],
    ['local unix path', { url: '/tmp/local-repo' }],
    ['relative path', { url: './skills-repo' }],
    ['windows path', { url: 'C:\\repos\\skills' }],
    ['file protocol', { url: 'file:///tmp/repo' }],
    ['ssh protocol', { url: `ssh://${withUser('git', 'github.com')}/org/repo.git` }],
    ['scp syntax', { url: withUser('git', 'github.com', ':org/repo.git') }],
    ['ext helper', { url: 'ext::sh -c id' }],
    ['ftp protocol', { url: 'ftp://git.corp.example/org/repo' }],
    ['embedded creds', { url: `https://${withUser('token:secret', 'github.com')}/org/repo` }],
    ['localhost', { url: 'http://localhost/org/repo' }],
    ['sub.localhost', { url: 'http://git.localhost:8080/org/repo' }],
    ['single-label host', { url: 'http://intranet/org/repo' }],
    ['IPv4 host', { url: 'http://127.0.0.1:8080/org/repo' }],
    ['metadata IP host', { url: 'https://169.254.169.254/latest/meta-data' }],
    ['IPv6 host', { url: 'http://[::1]:8080/org/repo' }],
    ['underscore host', { url: 'https://bad_host.example.com/org/repo' }],
    ['leading hyphen domain', { url: 'https://-bad.example.com/org/repo' }],
    ['option-like owner', { url: 'https://github.com/-evil/repo' }],
    ['option-like ref', { url: 'https://github.com/org/repo', ref: '--upload-pack=sh' }],
    ['traversal ref', { url: 'https://github.com/org/repo', ref: 'main..evil' }],
    ['traversal subdir', { url: 'https://github.com/org/repo', subdirectory: '../secrets' }],
    ['windows reserved subdir', { url: 'https://github.com/org/repo', subdirectory: 'skills/CON' }],
    ['blob non-skill file', { url: 'https://github.com/org/repo/blob/main/README.md' }],
    ['url with query', { url: 'https://github.com/org/repo?foo=bar' }],
    ['double colon', { url: 'https://github.com/org/repo::evil' }],
  ]) {
    assert.throws(() => parseGitRepoUrl(input), { code: 'error.repo.invalid' }, `should reject ${label}`);
  }
});

test('safeGitSubpath and computeRepoId: normalize paths and distinguish ref/subdir/host', () => {
  assert.equal(safeGitSubpath('skills/my-skill'), 'skills/my-skill');
  assert.equal(safeGitSubpath('', true), '');
  assert.throws(() => safeGitSubpath('skills/my-skill/'), { code: 'error.repo.invalid' });
  assert.throws(() => safeGitSubpath('/abs/path'), { code: 'error.repo.invalid' });
  assert.throws(() => safeGitSubpath('a\\b'), { code: 'error.repo.invalid' });

  const idA = computeRepoId({ url: 'https://github.com/org/repo', owner: 'org', name: 'repo', ref: '', subdirectory: '' });
  const idB = computeRepoId({ url: 'https://github.com/org/repo', owner: 'org', name: 'repo', ref: 'main', subdirectory: '' });
  const idC = computeRepoId({ url: 'https://gitee.com/org/repo', owner: 'org', name: 'repo', ref: '', subdirectory: '' });
  assert.notEqual(idA, idB);
  assert.notEqual(idA, idC);
  assert.match(idA, /^[a-f0-9]{24}$/);
});
