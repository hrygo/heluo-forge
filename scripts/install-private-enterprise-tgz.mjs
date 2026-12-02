#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readlinkSync, realpathSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

// The locked CLI uses these paths for both installation and pnpm recovery.
export const DEFAULT_HOST_VERSION = '0.2.2-rc.5';

const sameFile = (left, right) => left.dev === right.dev && left.ino === right.ino;

function macAclAllows(path, permissions) {
  if (process.platform !== 'darwin') return false;
  const listing = execFileSync('/bin/ls', ['-lde', path], { encoding: 'utf8', env: { LC_ALL: 'C' } });
  const entries = listing.split('\n').filter(line => /^\s*\d+:.*\ballow\b/u.test(line));
  return entries.some(line => permissions.test(line.slice(line.indexOf(' allow ') + ' allow '.length)));
}

function confinedHome(input, uid) {
  const path = resolve(input);
  const supplied = lstatSync(path);
  const home = realpathSync(path);
  const ancestors = [];
  for (let ancestor = dirname(home); ; ancestor = dirname(ancestor)) {
    ancestors.push(ancestor);
    if (ancestor === dirname(ancestor)) break;
  }
  for (const ancestor of ancestors.reverse()) {
    const parent = lstatSync(ancestor);
    const stickySystemDirectory = parent.uid === 0 && (parent.mode & 0o1000) !== 0;
    const writable = (parent.mode & 0o022) !== 0 && !stickySystemDirectory;
    const aclWrites = macAclAllows(ancestor, /\b(add_file|add_subdirectory|delete|delete_child|write|append|writesecurity|chown)\b/u);
    if (!parent.isDirectory() || (parent.uid !== 0 && parent.uid !== uid) || writable || aclWrites) {
      throw new Error('含密钥安装目录的上级目录可被其他账户替换。');
    }
  }
  const actual = lstatSync(home);
  if (!supplied.isDirectory() || !actual.isDirectory() || !sameFile(supplied, actual)
    || actual.uid !== uid || (actual.mode & 0o777) !== 0o700) {
    throw new Error('含密钥安装需要当前用户独占的 0700 目录，且解析前后须指向同一目录。');
  }
  // macOS extended ACLs can grant access beyond the POSIX mode.
  if (macAclAllows(home, /./u)) throw new Error('含密钥安装目录存在额外的 ACL 授权。');
  return home;
}

function requireDirectory(path, uid) {
  try {
    mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
  }
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== uid || realpathSync(path) !== path) {
    throw new Error('profile 或包管理器目录必须留在受限目录内。');
  }
}

function requireConfinedLinks(home) {
  const prefix = `${home}${sep}`;
  const isInside = path => path === home || path.startsWith(prefix);
  for (const entry of readdirSync(home, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const link = join(entry.parentPath, entry.name);
    const target = resolve(entry.parentPath, readlinkSync(link));
    if (!isInside(target) || !isInside(realpathSync.native(link))) {
      throw new Error('含密钥安装目录中的符号链接必须留在受限目录内。');
    }
  }
}

/** The same isolated DSH home and package-manager environment apply to install and Web boot. */
export function runPrivateEnterpriseTgz([action, root, archive, ...extra], { env = process.env, run = spawnSync } = {}) {
  if (!['linux', 'darwin'].includes(process.platform)) {
    throw new Error('此平台尚无经过验证的含密钥单包安装路径。');
  }
  const validCommand = (action === 'install' && archive) || (action === 'web' && archive === undefined);
  if (!root || !validCommand || extra.length) {
    throw new Error('用法为 install <受限目录> <TGZ> 或 web <受限目录>。');
  }
  const uid = process.getuid();
  const home = confinedHome(root, uid);
  let tgz;
  if (action === 'install') {
    const supplied = lstatSync(archive);
    tgz = realpathSync(archive);
    const source = lstatSync(tgz);
    if (!supplied.isFile() || !source.isFile() || !sameFile(supplied, source)
      || source.uid !== uid || dirname(tgz) !== home || !tgz.endsWith('.tgz')) {
      throw new Error('TGZ 须为受限目录中由当前用户持有的同一普通文件。');
    }
    if (source.nlink !== 1) throw new Error('TGZ 须为独立文件，请将硬链接替换为独立副本。');
    if ((source.mode & 0o777) !== 0o600 || macAclAllows(tgz, /./u)) {
      throw new Error('TGZ 须为当前用户独占的 0600 文件。');
    }
  }
  requireConfinedLinks(home);
  const values = {};
  for (const key of ['PATH', 'LANG', 'LC_ALL', 'TERM', 'CI', 'DSH_TELEMETRY_MODE', 'NODE_EXTRA_CA_CERTS']) {
    if (typeof env[key] === 'string') values[key] = env[key];
  }
  const directories = {
    DSH_HOME: join(home, 'dsh'),
    XDG_CACHE_HOME: join(home, 'cache'),
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_STATE_HOME: join(home, 'state'),
    PNPM_CONFIG_STORE_DIR: join(home, 'pnpm-store'),
    PNPM_CONFIG_CACHE_DIR: join(home, 'pnpm-cache'),
    TMPDIR: join(home, 'tmp'),
  };
  const mask = process.umask(0o077);
  try {
    for (const directory of Object.values(directories)) requireDirectory(directory, uid);
    const profiles = join(directories.DSH_HOME, 'profiles');
    requireDirectory(profiles, uid);
    const profile = join(profiles, 'web');
    requireDirectory(profile, uid);
    requireDirectory(join(profile, 'node_modules'), uid);
    requireDirectory(join(profile, 'node_modules', '.pnpm'), uid);
    const options = {
      cwd: home,
      env: { ...values, ...directories, HOME: home, PNPM_CONFIG_VIRTUAL_STORE_TYPE: 'project',
        PNPM_CONFIG_MODULES_DIR: 'node_modules', PNPM_CONFIG_VIRTUAL_STORE_DIR: 'node_modules/.pnpm' },
    };
    const version = run('dsh', ['--version'], { ...options, encoding: 'utf8', timeout: 10_000 });
    if (version.status !== 0 || version.stdout.trim() !== DEFAULT_HOST_VERSION) {
      throw new Error(`含密钥单包需要 DSH ${DEFAULT_HOST_VERSION}。`);
    }
    const commands = action === 'install'
      ? [['--profile', 'web', '--dump-config'], ['plugin', '--profile', 'web', 'add', tgz]]
      : [['--profile', 'web', '--host', '127.0.0.1', '--port', '0', '--no-open']];
    for (const args of commands) {
      const result = run('dsh', args, { ...options, stdio: args.includes('--dump-config') ? 'ignore' : 'inherit' });
      if (result.status !== 0) throw new Error('DSH 未完成含密钥单包操作。');
    }
  } finally {
    process.umask(mask);
  }
}

if (process.argv[1] === '-' || (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) {
  try {
    runPrivateEnterpriseTgz(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`heluo-install: ${error.message}\n`);
    process.exitCode = 1;
  }
}
