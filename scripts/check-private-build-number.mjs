#!/usr/bin/env node
/**
 * Refuse a private build number that is behind the one already delivered.
 *
 * A draft Release for the tag may already carry `-corp.2`. Re-running the same
 * tag with the default build number would rebuild `-corp.1` and replace the
 * same-named asset, so the draft would go back to an older version — and if the
 * configuration changed in between, the older version would carry new bytes.
 * The number only ever moves forward; an equal number is the operator's call
 * (a re-run of the same build), a lower one is never right.
 *
 * 用法：
 *   GH_TOKEN=<token> node scripts/check-private-build-number.mjs \
 *     --tag v1.2.3 --corp 2 [--repo owner/name] [--json]
 *
 * Exits 0 when the number is safe, 1 when it is behind (BUILD_NUMBER_BEHIND).
 */
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { GITHUB_API } from './upload-draft-release.mjs';

export class BuildNumberError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'BuildNumberError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new BuildNumberError(code, message);
};

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
const PER_PAGE = 100;
const MAX_PAGES = 100;
const CORPORATE_NAME = /^heluo-forge-enterprise-bundle-(.+)-corp\.(\d+)\.tgz$/u;

/**
 * The highest build number this tag's own plugin asset carries, or 0.
 *
 * Only `heluo-forge-enterprise-bundle-<tag>-corp.<n>.tgz` counts: an unrelated asset
 * (another tag's tarball left on the draft) must not raise the floor and block
 * every later build.
 *
 * @param {Array<{name?: string}>} assets
 * @param {string} tag the tag whose asset is being looked for, `v1.2.3`
 * @returns {number}
 */
export function buildNumberIn(assets, tag) {
  const version = String(tag ?? '').replace(/^v/u, '');
  let highest = 0;
  for (const asset of Array.isArray(assets) ? assets : []) {
    const match = CORPORATE_NAME.exec(String(asset?.name ?? ''));
    if (match === null || match[1] !== version) continue;
    const value = Number(match[2]);
    if (Number.isSafeInteger(value) && value > highest) highest = value;
  }
  return highest;
}

/**
 * @param {{tag: string, privateBuild: number, repo: string, token: string, fetchImpl?: typeof fetch, apiBase?: string}} input
 * @returns {Promise<{existing: number, behind: boolean}>} `existing` is 0 when there is no draft yet
 */
export async function checkPrivateBuildNumber(input) {
  if (typeof input?.token !== 'string' || input.token === '') fail('MISSING_TOKEN', 'GH_TOKEN is required to read the draft Release');
  if (typeof input?.repo !== 'string' || !REPO.test(input.repo)) fail('BAD_ARGUMENT', '--repo must look like owner/name');
  if (typeof input?.tag !== 'string' || input.tag === '') fail('BAD_ARGUMENT', '--tag is required');
  if (!Number.isSafeInteger(input?.privateBuild) || input.privateBuild < 1) fail('BAD_ARGUMENT', '--corp must be a positive integer');

  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const apiBase = input.apiBase ?? GITHUB_API;
  const headers = {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${input.token}`,
    'user-agent': 'heluo-forge-build-number',
    'x-github-api-version': '2022-11-28',
  };

  // `GET /releases/tags/{tag}` documents only published Releases, so a draft for
  // this tag answers 404 there. The list is the source that includes drafts.
  let release;
  let exhausted = false;
  for (let page = 1; page <= MAX_PAGES && release === undefined; page += 1) {
    const response = await fetchImpl(`${apiBase}/repos/${input.repo}/releases?per_page=${PER_PAGE}&page=${page}`, { headers });
    if (response.status !== 200) fail('RELEASE_READ_FAILED', `listing Releases answered HTTP ${response.status}`);
    const list = JSON.parse(await response.text());
    if (!Array.isArray(list)) fail('RELEASE_READ_FAILED', 'listing Releases answered 200 without an array');
    release = list.find((item) => item?.tag_name === input.tag);
    if (list.length < PER_PAGE) break;
    // The cap was hit with a full page: the tag may be further down, so "no
    // draft" would be a guess. Refusing to build is the safe answer.
    if (page === MAX_PAGES) exhausted = true;
  }
  if (release === undefined && exhausted) fail('RELEASE_READ_FAILED', `listing Releases did not finish within ${MAX_PAGES} pages`);
  // No Release for this tag yet: nothing to be behind.
  if (release === undefined) return { existing: 0, behind: false };
  const existing = buildNumberIn(release.assets, input.tag);
  if (existing > input.privateBuild) {
    fail('BUILD_NUMBER_BEHIND', `the draft already carries build ${existing}; raising it is required, --corp ${input.privateBuild} would roll the version back`);
  }
  return { existing, behind: false };
}

export async function runCli({ argv = process.argv.slice(2), env = process.env, stdout = process.stdout, fetchImpl } = {}) {
  const options = { tag: undefined, privateBuild: undefined, repo: undefined, json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--json') { options.json = true; continue; }
    if (argument === '--corp') {
      const value = argv[index + 1];
      if (value === undefined || !/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) fail('BAD_ARGUMENT', '--corp must be a positive integer');
      options.privateBuild = Number(value);
      index += 1;
      continue;
    }
    if (argument === '--tag' || argument === '--repo') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) fail('BAD_ARGUMENT', `${argument} requires a value`);
      options[argument.slice(2)] = value;
      index += 1;
      continue;
    }
    const name = /^--[A-Za-z][A-Za-z0-9-]*/u.exec(argument)?.[0];
    fail('BAD_ARGUMENT', name === undefined
      ? 'unexpected positional argument (the value is not echoed: it may be a credential)'
      : `unknown option ${name} (the value is not echoed: it may be a credential)`);
  }
  if (options.tag === undefined) fail('BAD_ARGUMENT', '--tag is required');
  if (options.privateBuild === undefined) fail('BAD_ARGUMENT', '--corp is required');
  const repo = options.repo ?? env.GITHUB_REPOSITORY;
  if (repo === undefined) fail('BAD_ARGUMENT', '--repo or GITHUB_REPOSITORY is required');
  const token = env.GH_TOKEN;
  if (token === undefined || token === '') fail('MISSING_TOKEN', 'GH_TOKEN is required to read the draft Release');

  const result = await checkPrivateBuildNumber({ tag: options.tag, privateBuild: options.privateBuild, repo, token, fetchImpl });
  stdout.write(options.json ? `${JSON.stringify({ ...result, requested: options.privateBuild }, null, 2)}\n` : `existing build number: ${result.existing}; requested: ${options.privateBuild}\n`);
  return result;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runCli().catch((error) => {
    const code = error instanceof BuildNumberError ? error.code : 'UNEXPECTED';
    const message = error instanceof BuildNumberError ? error.message : (error?.name ?? 'Error');
    process.stderr.write(`check-private-build-number: ${code}: ${message}\n`);
    process.exitCode = 1;
  });
}
