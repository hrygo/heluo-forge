import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { readBundleEntries } from './bundle-archive.mjs';
import { cliLauncherTarget } from './cli-launcher-architecture.mjs';
import { sha256 } from './release-support.mjs';

const ENTRY_PATH = 'node_modules/@heluo/forge-core-iam/bin/heluo-forge.mjs';
const TARGETS = [
  { target: 'darwin-arm64', goos: 'darwin', goarch: 'arm64' },
  { target: 'win32-x64', goos: 'windows', goarch: 'amd64' },
  { target: 'linux-x64', goos: 'linux', goarch: 'amd64' },
  { target: 'linux-arm64', goos: 'linux', goarch: 'arm64' },
];

const SAFE_BUILD_VERSION = /^[0-9A-Za-z._+-]{1,64}$/u;

export function buildCliLaunchers({ repoRoot, assetsRoot, version }) {
  const cwd = join(repoRoot, 'services', 'forge-cli-launcher');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HELUO_')));
  const trimmedVersion = typeof version === 'string' ? version.trim() : '';
  const ldflags = SAFE_BUILD_VERSION.test(trimmedVersion)
    ? `-s -w -X main.buildVersion=${trimmedVersion}`
    : '-s -w';
  for (const { target, goos, goarch } of TARGETS) {
    const output = resolve(assetsRoot, launcherFile(target));
    mkdirSync(dirname(output), { recursive: true });
    try {
      execFileSync('go', ['build', '-trimpath', '-buildvcs=false', `-ldflags=${ldflags}`, '-o', output, '.'], {
        cwd,
        env: {
          ...env,
          CGO_ENABLED: '0',
          GOOS: goos,
          GOARCH: goarch,
          GOENV: 'off',
          GOFLAGS: '',
          GOPROXY: 'off',
          GOTOOLCHAIN: 'local',
          GOWORK: 'off',
        },
        stdio: ['ignore', 'ignore', 'inherit'],
      });
    } catch {
      throw Object.assign(new Error(`could not build the employee CLI for ${target}; check Go and the launcher source`), {
        code: 'CLI_BUILD_FAILED',
      });
    }
  }
}

const launcherFile = (target) => `installer/cli/${target}/heluo-forge${target === 'win32-x64' ? '.exe' : ''}`;

export function assembleCliAssets({ repoRoot, assetsRoot, enterpriseTarball, version, buildCliLaunchersImpl = buildCliLaunchers }) {
  const entry = readBundleEntries(enterpriseTarball).find(({ path }) => path === ENTRY_PATH);
  if (entry === undefined) {
    throw Object.assign(new Error('the private enterprise tarball has no bundled IAM CLI entry'), { code: 'CLI_ENTRY_MISSING' });
  }
  buildCliLaunchersImpl({ repoRoot, assetsRoot, ...(version === undefined ? {} : { version }) });
  const binaries = TARGETS.map(({ target }) => {
    const file = launcherFile(target);
    const bytes = readFileSync(join(assetsRoot, file));
    if (cliLauncherTarget(bytes) !== target) {
      throw Object.assign(new Error(`CLI launcher has the wrong architecture for ${target}`), {
        code: 'CLI_ARCHITECTURE_MISMATCH',
      });
    }
    return { target, file, sha256: sha256(bytes) };
  });
  return { protocol: 1, entrySha256: entry.sha256, binaries };
}
