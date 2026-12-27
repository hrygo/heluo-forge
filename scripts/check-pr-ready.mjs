#!/usr/bin/env node
/**
 * Local PR readiness preflight: the same changelog policy used by CI plus the
 * current PR's Issue reference and head freshness. It is intentionally optional
 * for CI (CI runs its own authoritative policy job); local hooks and agent
 * workflows can call it before declaring a PR ready.
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateIssueReference } from './check-pr-issue.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function defaultRun(command, args, { cwd = ROOT, inherit = false } = {}) {
  return spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : 'pipe',
  });
}

/** Run the worktree changelog policy preflight used by `pnpm check:pr`. */
export function runChangelogPreflight({ root = ROOT, run = defaultRun } = {}) {
  return run(process.execPath, [resolve(root, 'scripts/changelog.mjs'), 'check-pr', '--worktree'], {
    cwd: root,
    inherit: true,
  });
}

/**
 * Check the current branch's open PR: the head must match local HEAD and the
 * body must contain a standalone closing or partial Issue reference to an
 * existing issue (not a pull request). Returns `{ ok, message }`.
 */
export async function checkPrReady({ root = ROOT, run = defaultRun } = {}) {
  const changelog = runChangelogPreflight({ root, run });
  if (changelog.error) return { ok: false, message: `无法运行 changelog 预检：${changelog.error.message}` };
  if (changelog.status !== 0) {
    return { ok: false, message: 'changelog PR 预检失败；按上方提示添加 changelog.d 碎片，或确认已设置 no-changelog 豁免。' };
  }

  const ghVersion = run('gh', ['--version']);
  if (ghVersion.error?.code === 'ENOENT' || ghVersion.status !== 0) {
    return { ok: false, message: '缺少可用的 gh CLI，无法核对当前 PR 的 Issue 引用。' };
  }

  const view = run('gh', ['pr', 'view', '--json', 'number,body,url,headRefOid']);
  if (view.status !== 0) {
    const detail = `${view.stdout ?? ''}${view.stderr ?? ''}`.trim();
    if (/no pull requests found|no open pull requests/iu.test(detail)) {
      return { ok: false, message: '当前分支还没有 PR；先用 pnpm check:pr 完成 changelog 预检，创建 PR 后再运行 pnpm pr:check。' };
    }
    return { ok: false, message: `无法读取当前分支的 PR：${detail || 'gh pr view 失败'}` };
  }
  let pr;
  try { pr = JSON.parse(view.stdout); } catch { return { ok: false, message: 'gh pr view 返回了无效 JSON。' }; }

  const head = run('git', ['rev-parse', 'HEAD']);
  if (head.status === 0 && typeof pr.headRefOid === 'string' && pr.headRefOid && head.stdout.trim() !== pr.headRefOid) {
    return { ok: false, message: `PR head ${pr.headRefOid.slice(0, 12)} 与本地 HEAD ${head.stdout.trim().slice(0, 12)} 不一致；请先推送并等待 PR head 更新。` };
  }

  const repoResult = run('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
  if (repoResult.status !== 0) return { ok: false, message: `无法确定仓库：${String(repoResult.stderr ?? '').trim() || 'gh repo view 失败'}` };
  const repo = repoResult.stdout.trim();
  if (!/^[^/]+\/[^/]+$/u.test(repo)) return { ok: false, message: 'gh repo view 返回的仓库标识无效。' };

  const cache = new Map();
  const lookup = async (number) => {
    if (cache.has(number)) return cache.get(number);
    const result = run('gh', ['api', `repos/${repo}/issues/${number}`]);
    let answer;
    if (result.status === 0) {
      try { answer = { ok: true, isPullRequest: Boolean(JSON.parse(result.stdout).pull_request) }; }
      catch { answer = null; }
    } else if (/HTTP 404|Not Found/iu.test(`${result.stdout ?? ''}${result.stderr ?? ''}`)) {
      answer = { ok: false };
    } else {
      answer = null;
    }
    if (answer === null) throw new Error(`查询 Issue #${number} 失败：${String(result.stderr ?? '').trim()}`);
    cache.set(number, answer);
    return answer;
  };

  let valid;
  try { valid = await validateIssueReference(pr.body, lookup); }
  catch (error) { return { ok: false, message: `Issue 引用校验失败：${error.message}` }; }
  if (!valid) {
    return { ok: false, message: `PR #${pr.number} 正文缺少独立行的 Closes #编号 或 Part of #编号，或引用的不是本仓库已有 Issue。` };
  }
  return { ok: true, message: `pr: ok (#${pr.number}, head 与本地一致，Issue 引用已核验)` };
}

async function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('用法：pnpm pr:check\n校验当前工作区的 changelog PR 预检、当前 PR head 与本地 HEAD 一致以及 PR 正文的 Issue 引用。');
    return 0;
  }
  const result = await checkPrReady();
  if (!result.ok) { console.error(`pr: ${result.message}`); return 1; }
  console.log(result.message);
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (error) => {
    console.error(`pr: ${error?.stack ?? error}`);
    process.exitCode = 1;
  });
}
