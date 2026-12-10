import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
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

test('createGitRepoClient: falls back cleanly when legacy git lacks sparse-checkout and surfaces tier-3 timeout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-git-legacy-sparse-'));
  try {
    const { bareDir, commit } = await createBareSkillRepo(root, {
      'skills/alpha/SKILL.md': '---\nname: alpha-legacy\ndescription: Works without sparse-checkout\n---\n\nBody',
    });
    const managerHome = join(root, 'manager');
    const remoteUrl = 'https://git.corp.example/team/legacy.git';
    const base = makeLocalMirrorRunner(remoteUrl, bareDir);

    // 1) Simulate git < 2.25 where `git sparse-checkout` fails with default mapGitError code `error.repo.network`
    let sparseAttempted = false;
    const legacySparseRunner = async (args, cwd, opts) => {
      if (args[0] === 'sparse-checkout') {
        sparseAttempted = true;
        const err = new Error("git: 'sparse-checkout' is not a git command");
        err.code = 'error.repo.network';
        err.statusCode = 502;
        throw err;
      }
      return base.runner(args, cwd, opts);
    };
    const client = createGitRepoClient(undefined, { managerHomePath: () => managerHome, runner: legacySparseRunner });
    const admitted = client.parseAndAdmit({ url: 'https://git.corp.example/team/legacy' });
    const repo = { ...admitted.source, id: admitted.id, skills: [], commit: null, refreshedAt: null, error: null };
    const scanned = await client.fetchAndScan(repo);
    assert.equal(sparseAttempted, true);
    assert.equal(scanned.commit, commit);
    assert.equal(scanned.skills.length, 1);
    assert.equal(scanned.skills[0].name, 'alpha-legacy');
    await client.discardStage(scanned.stageDir);

    // 2) Tier-3 full fetch timeout must NOT be swallowed by tier-2's error.repo.network
    const timeoutTier3Runner = async (args, cwd, opts) => {
      if (args[0] === 'fetch') {
        if (args.includes('--filter=blob:none') || args.includes('--depth')) {
          const err = new Error('shallow fetch unsupported');
          err.code = 'error.repo.network';
          err.statusCode = 502;
          throw err;
        }
        const err = new Error('timed out on full fetch');
        err.code = 'error.repo.timeout';
        err.statusCode = 504;
        throw err;
      }
      return base.runner(args, cwd, opts);
    };
    const timeoutClient = createGitRepoClient(undefined, { managerHomePath: () => managerHome, runner: timeoutTier3Runner });
    await assert.rejects(() => timeoutClient.fetchAndScan(repo), { code: 'error.repo.timeout' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('second-pass review regressions: sibling stage preservation, missing cwd error mapping, unrelated symlink skip, SSH hijack block, and cache boundary checks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-git-repos-pass2-'));
  try {
    // B5: Repo with unrelated non-skill entries + valid skill
    const { bareDir, commit } = await createBareSkillRepo(root, {
      '.claude/external-link': { symlink: '/nonexistent/outside' },
      'skills/alpha/SKILL.md': '---\nname: alpha-clean\ndescription: Clean skill beside unrelated symlink\n---\n\n# Alpha',
    });
    const managerHome = join(root, 'manager');
    const remoteUrl = 'https://git.corp.example/team/symlinks.git';
    const { runner } = makeLocalMirrorRunner(remoteUrl, bareDir);
    const client = createGitRepoClient(undefined, { managerHomePath: () => managerHome, runner });
    const admitted = client.parseAndAdmit({ url: 'https://git.corp.example/team/symlinks' });
    const repo = { ...admitted.source, id: admitted.id, skills: [], commit: null, refreshedAt: null, error: null };

    // A3: Two active stage dirs for the same repo — commitStage on first must NOT wipe second sibling stage!
    const scan1 = await client.fetchAndScan(repo);
    const scan2 = await client.fetchAndScan(repo);
    assert.notEqual(scan1.stageDir, scan2.stageDir);

    const alpha = scan1.skills.find((s) => s.path === 'skills/alpha');
    assert.ok(alpha && alpha.valid === true, 'valid skill beside unrelated entry must scan cleanly');

    await client.commitStage(repo.id, scan1.commit, scan1.stageDir);
    // Sibling stage2 directory must still exist!
    assert.equal((await stat(scan2.stageDir)).isDirectory(), true, 'commitStage must not delete sibling active stage directories');
    await client.discardStage(scan2.stageDir);

    // B5 (OS-level symlink check): unrelated OS symlink outside skill dir is skipped, while OS symlink INSIDE skill dir is strictly rejected
    const symlinkOutsideClient = createGitRepoClient(undefined, {
      managerHomePath: () => managerHome,
      gitFetch: async (_r, dest) => {
        await mkdir(join(dest, '.claude'), { recursive: true });
        await symlink('/nonexistent/outside', join(dest, '.claude', 'external-link'));
        await mkdir(join(dest, 'skills', 'alpha'), { recursive: true });
        await writeFile(join(dest, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha-os\ndescription: Safe skill\n---\n\nBody');
        return { commit };
      },
    });
    const scannedWithOutsideLink = await symlinkOutsideClient.fetchAndScan(repo);
    assert.equal(scannedWithOutsideLink.skills.length, 1);
    assert.equal(scannedWithOutsideLink.skills[0].name, 'alpha-os');
    await symlinkOutsideClient.discardStage(scannedWithOutsideLink.stageDir);

    const symlinkInsideClient = createGitRepoClient(undefined, {
      managerHomePath: () => managerHome,
      gitFetch: async (_r, dest) => {
        await mkdir(join(dest, 'skills', 'bad-sym'), { recursive: true });
        await writeFile(join(dest, 'skills', 'bad-sym', 'SKILL.md'), '---\nname: bad-sym\ndescription: Bad\n---\n\nBody');
        await symlink('/etc/hosts', join(dest, 'skills', 'bad-sym', 'escape.txt'));
        return { commit };
      },
    });
    await assert.rejects(() => symlinkInsideClient.fetchAndScan(repo), { code: 'error.repo.invalid' });

    // A3: Missing cwd on defaultGitRunner must map to error.repo.state, NOT error.repo.noGit
    await assert.rejects(
      () => defaultGitRunner(['--version'], join(root, 'vanished-cwd'), { timeoutMs: 5_000, gitBinary: 'git' }),
      { code: 'error.repo.state' },
    );

    // B5: defaultGitRunner blocks SSH transport (including url.*.insteadOf hijack) via -c protocol.ssh.allow=never
    // Canary: if git attempted to invoke ssh at all, GIT_SSH_COMMAND would touch sshCanary — protocol.ssh.allow=never must block it before spawning ssh!
    const sshCanary = join(root, 'ssh-invoked-canary');
    const prevSshCmd = process.env.GIT_SSH_COMMAND;
    process.env.GIT_SSH_COMMAND = `touch "${sshCanary}" && false`;
    try {
      await assert.rejects(
        () => defaultGitRunner(['ls-remote', '--', 'ssh://git.corp.example/team/repo.git'], root, { timeoutMs: 10_000, gitBinary: 'git' }),
        { code: 'error.repo.network' },
      );
      await assert.rejects(() => stat(sshCanary), { code: 'ENOENT' });
    } finally {
      if (prevSshCmd === undefined) delete process.env.GIT_SSH_COMMAND;
      else process.env.GIT_SSH_COMMAND = prevSshCmd;
    }

    // B6: Axis boundary validation on repoId, commit, and skillPath + missing cache mapped to error.repo.cacheMissing
    const committedRepo = { ...repo, commit };
    await assert.rejects(() => client.readCachedSkill({ ...committedRepo, id: '../escape' }, alpha, 'skills/alpha'), { code: 'error.repo.invalid' });
    await assert.rejects(() => client.readCachedSkill({ ...committedRepo, commit: 'not-a-sha' }, alpha, 'skills/alpha'), { code: 'error.repo.cacheMissing' });
    await assert.rejects(() => client.readCachedSkill(committedRepo, alpha, '../outside'), { code: 'error.repo.invalid' });
    await assert.rejects(() => client.commitStage('../bad', commit, join(root, 'nope')), { code: 'error.repo.invalid' });
    await assert.rejects(() => client.removeCache('../bad'), { code: 'error.repo.invalid' });

    // Missing cached skill directory maps ENOENT -> error.repo.cacheMissing (409)
    await assert.rejects(
      () => client.readCachedSkill(committedRepo, { ...alpha, path: 'skills/gone' }, 'skills/gone'),
      (err) => err?.code === 'error.repo.cacheMissing' && err?.statusCode === 409,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// A process that never started emits "error" and then "close". The failed launch
// is classified from "error", which inspects the cwd asynchronously; a closure
// that settled first used to report the same spawn failure as error.repo.network.
// This drives that ordering deterministically: the fake child closes in the turn
// the error is emitted, long before the cwd inspection can resolve.
test('a launch that never started keeps its cwd diagnosis when close follows error', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-git-spawn-'));
  try {
    const launchProcess = () => {
      const child = new EventEmitter();
      child.pid = undefined;
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      queueMicrotask(() => {
        child.emit('error', Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT', syscall: 'spawn git' }));
        child.emit('close', -2);
      });
      return child;
    };
    const options = { timeoutMs: 5_000, gitBinary: 'git', launchProcess };
    // Missing cwd: the caller must see the 409 state and not a network failure.
    await assert.rejects(
      () => defaultGitRunner(['--version'], join(root, 'vanished-cwd'), options),
      { code: 'error.repo.state' },
    );
    // Intact cwd: ENOENT still means the binary is missing.
    await assert.rejects(
      () => defaultGitRunner(['--version'], root, options),
      { code: 'error.repo.noGit' },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('third-pass review regression: LFS .gitattributes repo checks out cleanly even when global git config sets filter.lfs.required=true', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forge-git-lfs-required-'));
  const prevGlobalCfg = process.env.GIT_CONFIG_GLOBAL;
  try {
    const { bareDir, commit } = await createBareSkillRepo(root, {
      '.gitattributes': '*.bin filter=lfs diff=lfs merge=lfs -text\n',
      'skills/lfs-demo/SKILL.md': '---\nname: lfs-demo\ndescription: Skill with LFS-tracked binary pointer\n---\n\n# LFS Demo',
      'skills/lfs-demo/a.bin': 'version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 4\n',
    });
    const lfsCanary = join(root, 'lfs-filter-invoked-canary');
    const globalGitConfig = join(root, 'gitconfig');
    await writeFile(
      globalGitConfig,
      [
        '[filter "lfs"]',
        '\trequired = true',
        `\tsmudge = touch "${lfsCanary}" && false`,
        `\tclean = touch "${lfsCanary}" && false`,
        `\tprocess = touch "${lfsCanary}" && false`,
        '',
      ].join('\n'),
    );
    process.env.GIT_CONFIG_GLOBAL = globalGitConfig;

    const managerHome = join(root, 'manager');
    const remoteUrl = 'https://git.corp.example/team/lfs-repo.git';
    const { runner } = makeLocalMirrorRunner(remoteUrl, bareDir);
    const client = createGitRepoClient(undefined, { managerHomePath: () => managerHome, runner });
    const admitted = client.parseAndAdmit({ url: 'https://git.corp.example/team/lfs-repo' });
    const repo = { ...admitted.source, id: admitted.id, skills: [], commit: null, refreshedAt: null, error: null };

    const scanned = await client.fetchAndScan(repo);
    assert.equal(scanned.commit, commit);
    assert.equal(scanned.skills.length, 1);
    assert.equal(scanned.skills[0].name, 'lfs-demo');
    assert.equal(scanned.skills[0].valid, true);
    assert.ok(scanned.skills[0].files.some((f) => f.path === 'a.bin'));
    // Canary must NEVER have been touched by git-lfs smudge/process filters
    await assert.rejects(() => stat(lfsCanary), { code: 'ENOENT' });
    await client.discardStage(scanned.stageDir);
  } finally {
    if (prevGlobalCfg === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = prevGlobalCfg;
    await rm(root, { recursive: true, force: true });
  }
});
