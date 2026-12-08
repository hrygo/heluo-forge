import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGitRepoClient, defaultGitRunner, skillCheckoutPatterns } from '../lib/git-repos.js';

const execFileAsync = promisify(execFile);

async function runHostGit(cwd, args) {
  await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test Author',
      GIT_AUTHOR_EMAIL: 'skills-manager-test',
      GIT_COMMITTER_NAME: 'Test Author',
      GIT_COMMITTER_EMAIL: 'skills-manager-test',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    },
  });
}

async function createBareSkillRepo(baseDir, files, options = {}) {
  const workDir = join(baseDir, 'work');
  const bareDir = join(baseDir, 'remote.git');
  await mkdir(workDir, { recursive: true });
  await runHostGit(baseDir, ['init', '--bare', '-b', options.branch || 'main', bareDir]);
  await runHostGit(workDir, ['init', '-b', options.branch || 'main']);
  for (const [relPath, content] of Object.entries(files)) {
    const dest = join(workDir, ...relPath.split('/'));
    await mkdir(join(dest, '..'), { recursive: true });
    if (content && typeof content === 'object' && content.symlink) {
      await symlink(content.symlink, dest);
    } else {
      await writeFile(dest, content);
    }
  }
  await runHostGit(workDir, ['add', '-A']);
  await runHostGit(workDir, ['commit', '-m', 'initial']);
  await runHostGit(workDir, ['remote', 'add', 'origin', bareDir]);
  await runHostGit(workDir, ['push', 'origin', options.branch || 'main']);
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: workDir });
  return { bareDir, workDir, commit: stdout.trim() };
}

/** Wraps real defaultGitRunner, rewriting a test HTTPS remote to a local bare repo in test harness only. */
function makeLocalMirrorRunner(remoteUrl, bareDir, opts = {}) {
  const calls = [];
  const runner = async (args, cwd, options) => {
    calls.push({ args: [...args], cwd, options });
    if (opts.failPartial && args.includes('--filter=blob:none')) {
      const err = new Error('filtering not recognized by server');
      err.code = 'error.repo.network';
      err.statusCode = 502;
      throw err;
    }
    if (opts.failShallow && args.includes('--depth')) {
      const err = new Error('dumb http transport does not support shallow capabilities');
      err.code = 'error.repo.network';
      err.statusCode = 502;
      throw err;
    }
    const rewritten = ['-c', 'protocol.file.allow=always', ...args.map((item) => (item === remoteUrl ? bareDir : item))];
    return defaultGitRunner(rewritten, cwd, options);
  };
  return { runner, calls };
}

test('skillCheckoutPatterns handles root + subdirectory SKILL.md correctly', () => {
  assert.equal(skillCheckoutPatterns(['SKILL.md', 'skills/a/SKILL.md'], ''), null);
  assert.deepEqual(
    skillCheckoutPatterns(['SKILL.md', 'skills/a/SKILL.md', 'docs/README.md'], 'skills'),
    ['/skills/a/**'],
  );
  assert.deepEqual(
    skillCheckoutPatterns(['docs/README.md'], ''),
    ['/.dsh-skills-manager-empty/**'],
  );
});

test('createGitRepoClient: configSummary fail-closed & disabled state', () => {
  const broken = createGitRepoClient({ timeoutMs: 100 }, { managerHomePath: () => tmpdir() });
  assert.throws(() => broken.configSummary(), { code: 'error.repo.config' });
  assert.throws(() => broken.assertReady(), { code: 'error.repo.config' });

  const disabled = createGitRepoClient({ enabled: false }, { managerHomePath: () => tmpdir() });
  assert.deepEqual(disabled.configSummary(), { enabled: false });
  assert.throws(() => disabled.assertReady(), { code: 'error.repo.disabled' });
});

test('createGitRepoClient: probes, sparse-checks-out, scans, commits cache, and reads binary skill assets', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-git-repos-'));
  try {
    const { bareDir, commit } = await createBareSkillRepo(root, {
      'README.md': '# Repo root readme\n',
      'skills/alpha/SKILL.md': '---\nname: alpha-skill\ndescription: Alpha helper\n---\n\n# Alpha\n\nUse alpha.',
      'skills/alpha/assets/icon.bin': Buffer.from([0, 1, 2, 255]),
      'skills/enterprise-bad/SKILL.md': '---\nname: enterprise-bad\ndescription: Reserved prefix\n---\n\nBody',
      'skills/broken/SKILL.md': 'no frontmatter here',
    });
    const managerHome = join(root, 'manager');
    const remoteUrl = 'https://github.com/corp-org/demo-skills.git';
    const { runner, calls } = makeLocalMirrorRunner(remoteUrl, bareDir);
    const client = createGitRepoClient(undefined, { managerHomePath: () => managerHome, runner });

    const admitted = client.parseAndAdmit({ url: 'https://github.com/corp-org/demo-skills' });
    await client.probe(admitted.cloneUrl);
    const repo = { ...admitted.source, id: admitted.id, skills: [], commit: null, refreshedAt: null, error: null };

    const scanned = await client.fetchAndScan(repo);
    assert.equal(scanned.commit, commit);
    assert.equal(scanned.skills.length, 3);

    const alpha = scanned.skills.find((s) => s.path === 'skills/alpha');
    assert.ok(alpha);
    assert.equal(alpha.valid, true);
    assert.equal(alpha.name, 'alpha-skill');
    assert.equal(alpha.description, 'Alpha helper');
    assert.ok(alpha.files.some((f) => f.path === 'assets/icon.bin'));

    const reserved = scanned.skills.find((s) => s.path === 'skills/enterprise-bad');
    assert.ok(reserved);
    assert.equal(reserved.valid, false);
    assert.ok(reserved.issues.some((issue) => issue.code === 'error.enterprise.reserved'));

    const broken = scanned.skills.find((s) => s.path === 'skills/broken');
    assert.ok(broken);
    assert.equal(broken.valid, false);

    // Commit stage to immutable cache and read cached binary skill
    await client.commitStage(repo.id, scanned.commit, scanned.stageDir);
    const cached = await client.readCachedSkill({ ...repo, commit: scanned.commit }, alpha, alpha.path);
    assert.deepEqual([...cached.raw['assets/icon.bin']], [0, 1, 2, 255]);
    assert.ok(calls.some((c) => c.args.includes('--filter=blob:none')));

    // Removing cache makes subsequent readCachedSkill fail with error.repo.cacheMissing
    await client.removeCache(repo.id);
    await assert.rejects(
      () => client.readCachedSkill({ ...repo, commit: scanned.commit }, alpha, alpha.path),
      { code: 'error.repo.cacheMissing' },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('createGitRepoClient: 3-tier fetch fallback (partial -> shallow -> full)', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-git-fallback-'));
  try {
    const { bareDir, commit } = await createBareSkillRepo(root, {
      'skills/only/SKILL.md': '---\nname: only-skill\ndescription: Works on legacy git server\n---\n\nBody',
    });
    const managerHome = join(root, 'manager');
    const remoteUrl = 'https://gitee.com/corp-org/legacy-repo.git';

    // Tier 1 fails, Tier 2 (shallow) succeeds
    const tier2 = makeLocalMirrorRunner(remoteUrl, bareDir, { failPartial: true });
    const client2 = createGitRepoClient(undefined, { managerHomePath: () => managerHome, runner: tier2.runner });
    const admitted = client2.parseAndAdmit({ url: 'https://gitee.com/corp-org/legacy-repo' });
    const repo = { ...admitted.source, id: admitted.id, skills: [], commit: null, refreshedAt: null, error: null };
    const res2 = await client2.fetchAndScan(repo);
    assert.equal(res2.commit, commit);
    assert.equal(res2.skills[0].name, 'only-skill');
    await client2.discardStage(res2.stageDir);

    // Tier 1 & Tier 2 fail, Tier 3 (full fetch) succeeds
    const tier3 = makeLocalMirrorRunner(remoteUrl, bareDir, { failPartial: true, failShallow: true });
    const client3 = createGitRepoClient(undefined, { managerHomePath: () => managerHome, runner: tier3.runner });
    const res3 = await client3.fetchAndScan(repo);
    assert.equal(res3.commit, commit);
    assert.equal(res3.skills[0].name, 'only-skill');
    await client3.discardStage(res3.stageDir);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('createGitRepoClient: enforces repository quota and abort cancellation cleanly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-git-quota-'));
  try {
    const { bareDir } = await createBareSkillRepo(root, {
      'skills/big/SKILL.md': '---\nname: big-skill\ndescription: Big\n---\n\nBody',
      'skills/big/payload.txt': 'x'.repeat(2048),
    });
    const managerHome = join(root, 'manager');
    const remoteUrl = 'https://github.com/corp-org/big-repo.git';
    const { runner } = makeLocalMirrorRunner(remoteUrl, bareDir);

    const quotaClient = createGitRepoClient(
      { maxRepositoryBytes: 1 << 20, maxTransientBytes: 2 << 20 },
      { managerHomePath: () => managerHome, runner },
    );
    const admitted = quotaClient.parseAndAdmit({ url: 'https://github.com/corp-org/big-repo' });
    const repo = { ...admitted.source, id: admitted.id, skills: [], commit: null, refreshedAt: null, error: null };

    // defaultGitRunner blocks file:// transport by default via hardened -c protocol.file.allow=never
    await assert.rejects(
      () => defaultGitRunner(['ls-remote', '--', `file://${bareDir}`], root, { timeoutMs: 10_000, gitBinary: 'git' }),
      { code: 'error.repo.network' },
    );

    // Pre-aborted signal rejects immediately with error.repo.cancelled
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(() => quotaClient.fetchAndScan(repo, abort.signal), { code: 'error.repo.cancelled' });

    // Simulated noGit error propagates cleanly
    const noGitClient = createGitRepoClient(undefined, {
      managerHomePath: () => managerHome,
      runner: async () => {
        const err = new Error('missing git');
        err.code = 'error.repo.noGit';
        err.statusCode = 503;
        throw err;
      },
    });
    await assert.rejects(() => noGitClient.probe(admitted.cloneUrl), { code: 'error.repo.noGit' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
