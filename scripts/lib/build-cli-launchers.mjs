import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import { readBundleEntries } from './bundle-archive.mjs';
import { cliLauncherTarget } from './cli-launcher-architecture.mjs';
import { sha256 } from './release-support.mjs';

const ENTRY_PATH = 'node_modules/@heluo/forge-iam/bin/heluo-forge.mjs';
const TARGETS = [
  { target: 'darwin-arm64', goos: 'darwin', goarch: 'arm64' },
  { target: 'win32-x64', goos: 'windows', goarch: 'amd64' },
  { target: 'linux-x64', goos: 'linux', goarch: 'amd64' },
  { target: 'linux-arm64', goos: 'linux', goarch: 'arm64' },
];

export function buildCliLaunchers({ repoRoot, assetsRoot }) {
  const cwd = join(repoRoot, 'services', 'forge-cli-launcher');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('HELUO_')));
  for (const { target, goos, goarch } of TARGETS) {
    const output = resolve(assetsRoot, launcherFile(target));
    mkdirSync(dirname(output), { recursive: true });
    try {
      execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', output, '.'], {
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

export function assembleCliAssets({ repoRoot, toolRoot, assetsRoot, enterpriseTarball, buildCliLaunchersImpl = buildCliLaunchers }) {
  const entry = readBundleEntries(enterpriseTarball).find(({ path }) => path === ENTRY_PATH);
  if (entry === undefined) {
    throw Object.assign(new Error('the private enterprise tarball has no bundled IAM CLI entry'), { code: 'CLI_ENTRY_MISSING' });
  }
  buildCliLaunchersImpl({ repoRoot, assetsRoot });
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
  copyFileSync(join(toolRoot, 'scripts', 'lib', 'cli-registration.mjs'), join(assetsRoot, 'installer', 'cli-registration.mjs'));
  return { protocol: 1, entrySha256: entry.sha256, binaries };
}
