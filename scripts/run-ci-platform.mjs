#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { machine, tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { run } from 'node:test';
import { execNpm } from './lib/bundle-rules.mjs';
import { linkWorkspace, REPO_ROOT } from './link-workspace.mjs';

const credentialPath = 'packages/forge-core-credentials-keychain';
const iamPath = 'packages/forge-core-iam';

function casesIn(file, ...cases) {
  return { file, cases };
}

const defaultStore = casesIn(`${credentialPath}/test/default-store-directory.test.mjs`,
  'Host and reader use the platform default with a sibling key directory');

const atomicRotation = casesIn(`${credentialPath}/test/keyring.test.mjs`,
  'a read survives another process atomically rotating the keyring');

const sqliteInitialization = casesIn(`${credentialPath}/test/sqlite-concurrent-init.test.mjs`,
  'two processes safely write during the first initialization',
  'interrupted initialization never regenerates a key or overwrites the database');

const sqliteSmoke = casesIn(`${credentialPath}/test/sqlite-store.test.mjs`,
  'values are individually encrypted and survive a new reader without plaintext in sqlite files');

const realCliBridge = casesIn(`${iamPath}/test/bridge-real-provider.test.mjs`,
  'fresh Host initializes the shared capability before a real CLI bridge request');

const callbackFile = `${iamPath}/test/callback-port.test.mjs`;
const callbackBinds = 'callbackPort: 0 binds an OS-assigned loopback port for the attempt';
const callbackReleases = 'callbackPort: a completed login releases the port and the response survives';
const callbackTaken = 'callbackPort: a taken pinned port refuses the sign-in and never falls back';
const callbackHung = 'callback listener: a client that never completes cannot hold the port';

const windowsCredentials = [
  defaultStore,
  atomicRotation,
  sqliteInitialization,
  casesIn(`${credentialPath}/test/sqlite-read-contention.test.mjs`,
    'an ordinary read waits for a short exclusive writer instead of reporting busy',
    'another process reclaims a finished live owner after a read blocks release'),
  casesIn(`${credentialPath}/test/cli-binding.test.mjs`,
    'prepareCliBinding publishes store-location receipt and cleans up superseded receipts',
    'prepareCliBinding still publishes when target marker or config files are absent or modified',
    'apply publishes store receipt immediately for built-in backend and never blocks startup on activation error',
    'withCliManagement validates management payload shape without static file-hash checks'),
];

const windowsIam = [
  casesIn(`${iamPath}/test/enterprise-config.test.mjs`,
    'profile encoding: IAM uses the edited gateway without rewriting a BOM-marked file',
    'profile encoding: malformed bytes, extra markers and oversized files fail closed'),
  casesIn('services/forge-desktop/test/compile-cache.test.mjs',
    'Host timing IPC accepts only bounded measurements once and drops untrusted fields',
    'the loaded Host keeps new bytecode on disk even after forced termination'),
  casesIn('services/forge-desktop/test/shell-boot.test.mjs',
    'daily startup publishes the CLI binding before spawn and exposes PATH only after the workspace loads',
    'Windows update waits for pending PATH before handing off and quits once',
    'daily startup does not publish PATH when the profile is refused',
    'the Windows status page can paint before automatic login item registration'),
  casesIn('services/forge-desktop/test/embedded-cli.test.mjs',
    'only the IPC workspace Host reports the entry import duration and actual compile cache state',
    'the paired workspace probe loads DSH once and runs both real CLI invocations in order'),
  casesIn('tests/init-enterprise-plugin.test.mjs',
    'paired verification preserves an early nonzero exit without exposing the configuration',
    'desktop verification uses one paired process and still rejects mismatches, incomplete dumps and changed trees'),
  casesIn(`${iamPath}/test/cli-reader.test.mjs`,
    'CLI opens the shared reader with its namespace, preserves output and closes it',
    'real CLI reports a conflicting key directory without exposing its path'),
  realCliBridge,
  casesIn(`${iamPath}/test/session-renewal-log.test.mjs`,
    'two processes preserve the same full generation when both approach rollover',
    'two processes preserve the same full generation through a redirected log directory',
    'aliased log files are preserved and block logging until the path is repaired'),
  casesIn(`${iamPath}/test/signout-sqlite-crash.test.mjs`,
    'SQLite restart fences sign-out interrupted during revoke until an explicit retry'),
  casesIn(callbackFile,
    callbackBinds,
    callbackReleases,
    'callbackPort: the next sign-in rebinds after a release',
    callbackTaken,
    {
      name: 'callback listener: IPv6 loopback uses a bracketed origin',
      skipReasons: ['IPv6 loopback is not available on this host'],
    },
    callbackHung),
];

const suites = {
  'linux-x64': { platform: 'linux', arches: ['x64'], tests: [defaultStore] },
  'linux-arm64': {
    platform: 'linux', arches: ['arm64'], installedCredential: true, tests: [sqliteInitialization],
  },
  'windows-x64': {
    platform: 'win32', arches: ['x64'], installedCredential: true, tests: [...windowsCredentials, ...windowsIam],
  },
  'windows-x64-credentials': {
    platform: 'win32', arches: ['x64'], installedCredential: true, tests: windowsCredentials,
  },
  'windows-x64-iam': { platform: 'win32', arches: ['x64'], tests: windowsIam },
  'macos-arm64': {
    platform: 'darwin', arches: ['arm64'], installedCredential: true,
    tests: [
      defaultStore,
      casesIn(atomicRotation.file, ...atomicRotation.cases, 'POSIX rejects permissive files and symlinks'),
      casesIn(sqliteSmoke.file,
        'rotation never activates a key while directory durability fails, including on retry',
        'POSIX rejects unsafe directory and database modes without repairing them'),
      realCliBridge,
      casesIn(callbackFile, callbackBinds, callbackReleases, callbackHung),
    ],
  },
  'openkylin-x64': {
    platform: 'linux', arches: ['x64'], openKylin: true, installedCredential: true, tests: [sqliteSmoke],
  },
  'openkylin-arm64': {
    platform: 'linux', arches: ['arm64'], openKylin: true, installedCredential: true, tests: [sqliteSmoke],
  },
  'windows-git': {
    platform: 'win32', arches: ['x64'], windowsGit: true,
    tests: [
      casesIn('tests/sensitive-scan-windows-paths.test.mjs',
        'Windows case variants enforce ignored and tracked secret checks without 8.3 aliases',
        {
          name: 'Windows 8.3 aliases enforce ignored and tracked secret checks',
          skipReasons: [
            'Windows volume does not expose a distinct directory 8.3 alias',
            'Windows volume does not expose a distinct file 8.3 alias',
          ],
        }),
      casesIn('tests/sensitive-scan-full-distribution.test.mjs',
        'complete package installs its own key and real-schema rules, then signs',
        'installed pre-push hook refuses an unsigned branch before it leaves the machine',
        'installed post-rewrite hook re-signs a rebased branch',
        'installed scanner refuses a common directory moved into a worktree'),
      casesIn('tests/sensitive-scan.test.mjs', 'installed hook runs through git commit on this platform'),
      casesIn('tests/sensitive-scan-parent-tree.test.mjs', 'team scanner handles literal special-character paths in immutable trees'),
      casesIn('tests/sensitive-scan-legacy-install.test.mjs', 'installs the original executable legacy hook when absent'),
    ],
  },
};

const machineArchitectures = { x64: ['x86_64', 'amd64'], arm64: ['arm64', 'aarch64'] };

function checkRuntime(name, suite) {
  const actual = `${process.platform}/${process.arch}`;
  const hardware = machine().toLowerCase();
  if (suite.platform !== process.platform || !suite.arches.includes(process.arch)
      || !machineArchitectures[process.arch]?.includes(hardware)) {
    throw new Error(`${name} requires ${suite.platform}/${suite.arches.join(' or ')}, found ${actual} (machine ${hardware})`);
  }
  const expectedNode = readFileSync(join(REPO_ROOT, '.node-version'), 'utf8').trim();
  if (process.versions.node !== expectedNode) {
    throw new Error(`${name} requires Node v${expectedNode}, found ${process.version}`);
  }
  if (suite.openKylin) {
    const release = readFileSync('/etc/os-release', 'utf8');
    if (!/^ID=(["']?)openkylin\1[ \t\r]*$/imu.test(release)) {
      throw new Error(`${name} requires ID=openkylin in /etc/os-release`);
    }
  }
  if (suite.windowsGit) {
    const git = execFileSync('git', ['--version'], { encoding: 'utf8' }).trim();
    if (!/\bwindows\.\d+\b/iu.test(git)) throw new Error(`${name} requires Git for Windows, found ${git}`);
    console.log(git);
  }
  console.log(`Platform suite ${name} on ${actual} (machine ${hardware}), Node ${process.version}`);
}

export async function runNamedTests(groups) {
  const expected = new Map();
  const names = new Set();
  for (const { file, cases } of groups) {
    const path = resolve(file);
    for (const entry of cases) {
      const { name, skipReasons = [] } = typeof entry === 'string' ? { name: entry } : entry;
      const key = `${path}\0${name}`;
      if (expected.has(key)) throw new Error(`duplicate declaration: ${file} :: ${name}`);
      expected.set(key, { label: `${file} :: ${name}`, skipReasons, seen: false });
      names.add(name);
    }
  }
  if (expected.size === 0) throw new Error('platform suite declares no test cases');

  const events = run({
    files: [...new Set(groups.map(({ file }) => resolve(file)))],
    testNamePatterns: [...names].map((name) => new RegExp(`^${RegExp.escape(name)}$`, 'u')),
    execArgv: [],
    concurrency: true,
    timeout: 120_000,
  });

  let passed = 0;
  let skipped = 0;
  let failed = 0;
  const stderr = new Map();
  function fail(label, reason) {
    failed += 1;
    console.error(`FAIL ${label} — ${reason}`);
  }

  for await (const { type, data } of events) {
    if (type === 'test:stderr') {
      const file = resolve(data.entryFile);
      stderr.set(file, (stderr.get(file) ?? '') + data.message);
      continue;
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;

    // The harness emits file-wrapper completions without entryFile. Only real
    // top-level cases can satisfy a selection, even when the wrapper passes.
    const item = data.nesting === 0 && data.entryFile
      ? expected.get(`${resolve(data.entryFile)}\0${data.name}`)
      : undefined;
    if (item?.seen) {
      fail(item.label, 'Node harness matched the name more than once');
      continue;
    }
    if (item) item.seen = true;

    const label = item?.label ?? `${relative(process.cwd(), data.entryFile ?? data.file)} :: ${data.name}`;
    if (type === 'test:fail') {
      const error = data.details.error;
      fail(label, error?.cause?.stack ?? error?.stack ?? String(error));
      if (!data.entryFile) process.stderr.write(stderr.get(resolve(data.file)) ?? '');
    } else if (data.nesting === 0 && data.entryFile && !item) {
      fail(label, 'Node harness ran an undeclared case');
    } else if (data.todo) {
      fail(label, 'unexpected TODO');
    } else if (data.skip) {
      if (!item?.skipReasons.includes(data.skip)) {
        fail(label, `unexpected skip (${data.skip === true ? 'no reason' : data.skip})`);
      } else {
        skipped += 1;
        console.log(`SKIP ${label} — ${data.skip}`);
      }
    } else if (item) {
      passed += 1;
      console.log(`PASS ${label}`);
    }
  }

  for (const item of expected.values()) {
    if (!item.seen) fail(item.label, 'Node harness did not execute the named case');
  }
  console.log(`Platform tests: ${passed} passed, ${skipped} capability skips, ${failed} failed`);
  return failed === 0;
}

function smokeInstalledCredential() {
  const directory = mkdtempSync(join(tmpdir(), 'forge-ci-platform-'));
  try {
    const artifacts = join(directory, 'artifacts');
    const install = join(directory, 'install');
    const userconfig = join(directory, 'user.npmrc');
    const globalconfig = join(directory, 'global.npmrc');
    mkdirSync(artifacts);
    writeFileSync(userconfig, '');
    writeFileSync(globalconfig, '');
    const options = { cwd: directory, stdio: 'inherit' };
    const offline = ['--offline', '--ignore-scripts', '--no-audit', '--no-fund',
      '--userconfig', userconfig, '--globalconfig', globalconfig, '--cache', join(directory, 'cache')];

    console.log('Pack the credentials package with npm');
    execNpm(['pack', join(REPO_ROOT, credentialPath), '--pack-destination', artifacts, ...offline], options);
    const archives = readdirSync(artifacts).filter((name) => name.endsWith('.tgz'));
    if (archives.length !== 1) throw new Error(`expected exactly one credentials tarball, found ${archives.length}`);

    console.log(`Install ${archives[0]} with npm offline`);
    execNpm(['install', '--prefix', install, join(artifacts, archives[0]), ...offline], options);
    execFileSync(process.execPath, [
      join(REPO_ROOT, 'scripts/probe/installed-credential-smoke.mjs'),
      join(install, 'node_modules', '@heluo', 'forge-core-credentials-keychain'),
    ], options);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function main(args) {
  const [, name] = args;
  if (args.length !== 2 || args[0] !== '--suite' || !Object.hasOwn(suites, name)) {
    throw new Error(`usage: node scripts/run-ci-platform.mjs --suite <${Object.keys(suites).join('|')}>`);
  }
  const suite = suites[name];
  checkRuntime(name, suite);
  process.chdir(REPO_ROOT);
  if (suite.tests.some(({ file }) => file.startsWith(`${iamPath}/`))) linkWorkspace();
  if (!await runNamedTests(suite.tests)) {
    process.exitCode = 1;
    return;
  }
  if (suite.installedCredential) smokeInstalledCredential();
}

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(`Platform suite failed: ${error.message}`);
    process.exitCode = 1;
  }
}
