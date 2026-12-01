import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const PUBLIC_RELEASE_SCHEMA = 'heluo-public-release-assets/1';
export const PUBLIC_RELEASE_CHANNEL = 'public-rehearsal';
const SHA256 = /^[a-f0-9]{64}$/u;
const TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const REPO = /^[A-Za-z0-9][A-Za-z0-9.-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/u;
const JOBS = new Set(['employee', 'plugin', 'desktop-mac', 'desktop-windows', 'desktop-linux-x64', 'desktop-linux-arm64']);

export class PublicReleaseError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function buildIdentity(env = process.env) {
  return {
    channel: env.HELUO_COREMAIL_BUILD_MODE === 'rehearsal' ? PUBLIC_RELEASE_CHANNEL : null,
    repo: env.GITHUB_REPOSITORY,
    tag: env.GITHUB_REF_NAME,
    commit: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
    lane: env.GITHUB_JOB,
  };
}

export function requirePublicBuild({ build, repo, tag }) {
  if (build?.channel !== PUBLIC_RELEASE_CHANNEL || !JOBS.has(build.lane) ||
      build.repo !== repo || !REPO.test(repo) || build.tag !== tag || !TAG.test(tag) ||
      !/^[a-f0-9]{40}$/u.test(build.commit) ||
      !/^[1-9]\d*$/u.test(build.runId) || !/^[1-9]\d*$/u.test(build.runAttempt)) {
    throw new PublicReleaseError('PUBLIC_RECEIPT_REQUIRED', 'a tagged public rehearsal build identity is required');
  }
}

export const releaseDigest = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function describePublicAssets(build, assets) {
  const version = build.tag.slice(1);
  const prefix = `heluo-forge-enterprise-${version}`;
  let target;
  let expected;
  switch (build.lane) {
    case 'employee':
      target = 'employee';
      expected = ['heluo-forge-employee-assets.zip'];
      break;
    case 'plugin': {
      target = 'dsh';
      const names = assets.map(({ name }) => name).sort();
      const enterprise = names.at(-1);
      const corp = enterprise?.startsWith(`${prefix}-corp.`) ? enterprise.slice(prefix.length) : '';
      if (!/^-corp\.[1-9]\d*\.tgz$/u.test(corp)) {
        throw new PublicReleaseError('PUBLIC_ASSETS_INVALID', 'the standalone lane requires the tagged enterprise tarball');
      }
      const engineering = names[0];
      expected = names.length === 2 && /^heluo-forge-engineering-\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\.tgz$/u.test(engineering)
        ? [engineering, enterprise] : [enterprise];
      break;
    }
    case 'desktop-mac':
      target = 'mac-arm64';
      expected = [`${prefix}-arm64.dmg`];
      break;
    case 'desktop-windows':
      target = 'win-x64';
      expected = [`${prefix}-setup-x64.exe`, `${prefix}-win-x64.zip`];
      break;
    default: {
      const arch = build.lane === 'desktop-linux-arm64' ? 'arm64' : 'x64';
      target = `linux-${arch}`;
      expected = [`${prefix}-${arch === 'x64' ? 'amd64' : 'arm64'}.deb`];
      break;
    }
  }
  if (assets.length !== expected.length || assets.some(({ name }, i) => name !== expected[i])) {
    throw new PublicReleaseError('PUBLIC_ASSETS_INVALID', 'the asset set differs from the public build lane');
  }
  return assets.map(({ name, bytes, body }) => {
    if (bytes === 0 || bytes !== body.length) {
      throw new PublicReleaseError('PUBLIC_ASSETS_INVALID', 'the candidate changed while it was read');
    }
    return { name, format: name.slice(name.lastIndexOf('.') + 1), target, bytes, sha256: releaseDigest(body) };
  });
}

export function publicReleaseReceipt(build, assets, notes) {
  return {
    schema: PUBLIC_RELEASE_SCHEMA,
    build,
    assets: describePublicAssets(build, assets),
    notesSha256: typeof notes === 'string' ? releaseDigest(notes) : null,
  };
}

/** The expected digest is delivered by the build step, independently of the receipt file. */
export function verifyPublicReleaseReceipt(input, assets) {
  const { build, receipt, expectReceiptSha256, notes } = input;
  requirePublicBuild(input);
  if (typeof receipt !== 'string' || !SHA256.test(expectReceiptSha256)) {
    throw new PublicReleaseError('PUBLIC_RECEIPT_REQUIRED', 'a receipt and its independent build digest are required');
  }

  try {
    const bytes = readFileSync(receipt);
    if (releaseDigest(bytes) === expectReceiptSha256) {
      const actual = JSON.parse(bytes.toString('utf8'));
      const expected = publicReleaseReceipt(build, assets, notes);
      // Build identity and asset objects are emitted in this canonical field order.
      if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    }
  } catch (error) {
    if (!(error instanceof PublicReleaseError) && !(error instanceof SyntaxError) && typeof error?.code !== 'string') throw error;
  }
  throw new PublicReleaseError('PUBLIC_RECEIPT_MISMATCH', 'the receipt does not authorize these assets, notes or build identity');
}
