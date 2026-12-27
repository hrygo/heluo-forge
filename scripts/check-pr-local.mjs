#!/usr/bin/env node
/** Local static-check entry for the PR changelog policy. GitHub Actions runs its
 * own authoritative classify-and-route policy job (with PR labels/author), so
 * the local preflight is skipped there to keep CI routing unchanged. */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { runChangelogPreflight } from './check-pr-ready.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

if (process.env.GITHUB_ACTIONS === 'true') {
  console.log('changelog: local PR preflight skipped on GitHub Actions; classify-and-route enforces PR policy');
} else {
  const result = runChangelogPreflight({ root: ROOT });
  if (result.error) {
    console.error(`changelog: 无法运行本地 PR 预检：${result.error.message}`);
    process.exitCode = 1;
  } else {
    process.exitCode = result.status ?? 1;
  }
}
