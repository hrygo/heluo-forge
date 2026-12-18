/**
 * What the packaged shell carries, and where each staged file ends up.
 *
 * The staged resources (`stage-desktop-payload.mjs`, `stage-primary-runtime.mjs`)
 * are one directory. The embedded runtime under `dsh/` goes into the app's
 * archive as one file: an installer that writes tens of thousands of small
 * files is slow, an installer that writes one archive is not. What the runtime
 * hands to the operating system is unpacked beside the archive, under the same
 * relative path (`services/forge-desktop/src/physical-paths.mjs`). The bundled
 * runtime travels as it was staged; the brand, the employee package and the
 * slimmed Pulsar SDK travel as their manifests hand them over. Licence and
 * notice documents are left out of the runtime's tree and of the primary
 * runtime, wherever in them they lie (`isLicenceDocument`); the brand, the
 * employee package and the Pulsar SDK are not that rule's.
 *
 * One rule, two projections. `isPackaged` and `isUnpacked` decide for a
 * `/`-separated path from the resources root; the filters and `ASAR_UNPACK` say
 * the same to electron-builder, which matches its patterns against real files.
 * `tests/build-desktop-installer.test.mjs` keeps the projections equal with
 * electron-builder's own matcher.
 *
 * electron-builder counts the path it matches from the app directory, and
 * refuses a file whose real location is outside the file set's source. That is
 * why the staged resources are staged inside the app directory: a tree elsewhere
 * is matched against a path with no meaning, and a link to it is refused.
 */
import { readdirSync, readlinkSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve, sep } from 'node:path';

import { DSH_ENTRY_PARTS, PRIMARY_RUNTIME_DIR } from '../../services/forge-desktop/src/layout.mjs';
import { isLicenceDocument } from './licence-documents.mjs';

/** The embedded runtime's tree, from the resources root. */
export const DSH_DIR = DSH_ENTRY_PARTS[0];
const RUNTIME_MODULES = `${DSH_DIR}/node_modules`;
const SCOPE_NAME = '@deepseek-ai';
const DEEPSEEK_SCOPE = `${RUNTIME_MODULES}/${SCOPE_NAME}`;

/**
 * File types the packaged runtime never reads. TypeScript sources and
 * declarations: the embedded Node refuses to strip types under node_modules
 * (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING) and nothing in the closure
 * compiles TypeScript. Source maps: the shell drops NODE_OPTIONS from every
 * child environment, so `--enable-source-maps` cannot reach the runtime. Debug
 * symbols: only a debugger opens them. electron-builder's own default excludes
 * apply to the app files, not to a file set of its own.
 */
const RUNTIME_EXCLUDED_EXTENSIONS = ['.ts', '.cts', '.mts', '.map', '.pdb', '.flow', '.c', '.cc', '.cpp', '.h', '.hpp', '.gyp', '.gypi', '.tsbuildinfo'];

/**
 * Third-party packages in the runtime's tree carry test suites, docs, examples
 * and changelogs that are never needed at runtime; license/notice files are
 * always preserved. A package is third-party wherever it lies (`withinFirstParty`):
 * beside the `@deepseek-ai` scope, nested in another package, or — a dependency
 * the first-party packages share — at the scope's own `node_modules`.
 */
const THIRD_PARTY_EXCLUDED_DIRS = [
  'test',
  'tests',
  '__tests__',
  'docs',
  'example',
  'examples',
  '.github',
  '.vscode',
  '.idea',
  'fixtures',
  '__fixtures__',
];
const THIRD_PARTY_EXCLUDED_DIR_SET = new Set(THIRD_PARTY_EXCLUDED_DIRS);
const THIRD_PARTY_EXCLUDED_DOC_EXTS = new Set(['.md', '.markdown']);
const THIRD_PARTY_EXCLUDED_DOC_PREFIXES = ['CHANGELOG', 'HISTORY'];
/**
 * The same document names for electron-builder's matcher, which is case-sensitive
 * where the rule reads a file's name without case: a class per letter.
 */
const anyCase = (word) => [...word].map((letter) => `[${letter.toLowerCase()}${letter.toUpperCase()}]`).join('');
const THIRD_PARTY_EXCLUDED_DOC_GLOBS = [...THIRD_PARTY_EXCLUDED_DOC_EXTS].map((extension) => `*.${anyCase(extension.slice(1))}`);
const THIRD_PARTY_EXCLUDED_DOC_PREFIX_GLOBS = THIRD_PARTY_EXCLUDED_DOC_PREFIXES.map((prefix) => `${anyCase(prefix)}*`);
/** What a third-party package keeps for its own toolchain, by file name: linter and formatter settings, build files, test and TypeScript configuration; and npm's own record of the tree it installed, which nothing but npm reads. */
const THIRD_PARTY_EXCLUDED_CONFIG_GLOBS = [
  '.eslintrc*',
  '.prettier*',
  '.editorconfig',
  '.npmignore',
  '.flowconfig',
  '.babelrc*',
  'tsconfig*.json',
  'binding.gyp',
  'Makefile',
  'CMakeLists.txt',
  'biome.json',
  'biome.jsonc',
  'jest.config.*',
  'vitest.config.*',
  '.package-lock.json',
  '.DS_Store',
  'Thumbs.db',
];

/** Whether `file`, by its name alone, is one of `THIRD_PARTY_EXCLUDED_CONFIG_GLOBS`. */
function isExcludedConfigFile(file) {
  if (
    file === '.editorconfig' ||
    file === '.npmignore' ||
    file === '.flowconfig' ||
    file === 'binding.gyp' ||
    file === 'Makefile' ||
    file === 'CMakeLists.txt' ||
    file === 'biome.json' ||
    file === 'biome.jsonc' ||
    file === '.package-lock.json' ||
    file === '.DS_Store' ||
    file === 'Thumbs.db'
  ) {
    return true;
  }
  if (
    file.startsWith('.eslintrc') ||
    file.startsWith('.prettier') ||
    file.startsWith('.babelrc') ||
    file.startsWith('jest.config.') ||
    file.startsWith('vitest.config.')
  ) {
    return true;
  }
  if (file.startsWith('tsconfig') && file.endsWith('.json')) return true;
  return false;
}

/**
 * The directory that travels exactly as it was staged: the dsh artifact
 * `runtime-lock.json` pins by digest. Everything else under `dsh/node_modules`
 * is the registry closure.
 */
const VERBATIM_DSH_DIR = `${DEEPSEEK_SCOPE}/${DSH_ENTRY_PARTS[3]}/`;

/**
 * Whether a path in the runtime's tree stays within packages of the first-party
 * scope: every `node_modules` in it is followed by one. Anything else in the
 * tree belongs to a third-party package, wherever it lies.
 */
function withinFirstParty(relativePath) {
  const segments = relativePath.split('/');
  return segments.every((segment, index) => segment !== 'node_modules' || segments[index + 1] === SCOPE_NAME);
}

/** The staged trees the licence rule reads, each by its `/`-separated path from the resources root. */
const LICENCE_FREE_TREES = Object.freeze([DSH_DIR, PRIMARY_RUNTIME_DIR]);

/**
 * Whether a staged file reaches the package. `relativePath` is `/`-separated
 * from the resources root; the filters say the same to electron-builder.
 *
 * A licence or notice document never does, in the runtime's tree or in the
 * primary runtime: staging removes it before the filters run, and the check
 * after packing refuses an archive that holds one. The slimmed Pulsar SDK is
 * handed over outside the archive with its own licence files kept. The filters
 * are not told about it — a pattern that names `LICENSE` also names a directory
 * so called, and the packager prunes what its patterns exclude.
 *
 * Beside the archive, the staged resources travel as they were staged. Inside
 * the runtime's tree, in order: the verbatim directory as it is; then the file
 * types the runtime never reads, whatever they are named — a type declaration
 * is not a notice file for being called `notice`; then what the third-party
 * packages carry for their own development.
 */
export function isPackaged(relativePath) {
  if (LICENCE_FREE_TREES.some((root) => relativePath.startsWith(`${root}/`)) && isLicenceDocument(relativePath)) return false;
  if (!relativePath.startsWith(`${DSH_DIR}/`)) return true;
  if (relativePath.startsWith(VERBATIM_DSH_DIR)) return true;
  if (RUNTIME_EXCLUDED_EXTENSIONS.includes(extname(relativePath))) return false;
  if (withinFirstParty(relativePath)) return true;
  const segments = relativePath.slice(`${RUNTIME_MODULES}/`.length).split('/');
  const file = segments.at(-1) ?? '';
  const upperFile = file.toUpperCase();
  if (segments.slice(0, -1).some((segment) => THIRD_PARTY_EXCLUDED_DIR_SET.has(segment))) {
    return false;
  }
  if (THIRD_PARTY_EXCLUDED_DOC_EXTS.has(extname(file).toLowerCase())) return false;
  if (THIRD_PARTY_EXCLUDED_DOC_PREFIXES.some((prefix) => upperFile.startsWith(prefix))) return false;
  if (isExcludedConfigFile(file)) return false;
  return true;
}

/** Native libraries and executables by the extension the loader knows them by. */
const NATIVE_SUFFIX = /\.(?:node|dll|exe|dylib|so)$/u;
/** A versioned shared object: `libfoo.so.1`, `libfoo.so.42.0.0`. */
const VERSIONED_SHARED_OBJECT = /\/[^/]*\.so\.\d[^/]*$/u;
/**
 * Programs without an extension, by where they are: node-pty's helper, the
 * ripgrep of its package, the Linux landlock sandbox helper of
 * `@deepseek-ai/node-addon-system-*`, and the launcher the `open` package runs
 * itself where the system has none.
 */
const EXTENSIONLESS_PROGRAM = /(?:^|\/)(?:spawn-helper|@vscode\/ripgrep[^/]*\/bin\/rg|@deepseek-ai\/node-addon-system[^/]*\/bin\/landlock-run|open\/xdg-open)$/u;
/**
 * Trees a native process reads by their path, each inside a package under
 * `@deepseek-ai/`: the Office engine of the target, and the Computer Use native
 * helpers of the locked DSH: `dsh-cua-macos` (the signed application bundle
 * LaunchServices opens, with `current.json` beside it), its companion
 * `dsh-cua-animations` (the animator and its build record), and
 * `dsh-cua-windows` (the executable with its DLLs and configuration). Their
 * native processes read files without a native suffix beside the executable,
 * such as `current.json`, `.metal` shader sources and `cua-helper.json`, so the
 * whole `native/bin` tree is unpacked. `name` recognises the package on disk
 * and `glob` names it for electron-builder; `tail` is the directory inside the
 * package, the whole package when empty.
 */
const UNPACKED_TREES = Object.freeze([
  { name: /^libreoffice-kit-(?:darwin|win32|linux)-[^/]+$/u, glob: 'libreoffice-kit-{darwin,win32,linux}-*', tail: '' },
  { name: /^dsh-cua-macos$/u, glob: 'dsh-cua-macos', tail: 'native/bin' },
  { name: /^dsh-cua-animations$/u, glob: 'dsh-cua-animations', tail: 'native/bin' },
  { name: /^dsh-cua-windows$/u, glob: 'dsh-cua-windows', tail: 'native/bin' },
]);
const UNPACKED_TREE_GLOBS = UNPACKED_TREES.map((tree) => `${tree.glob}${tree.tail === '' ? '' : `/${tree.tail}`}`);

/**
 * Whether a path from the resources root lies in a tree that is unpacked whole:
 * under `node_modules/@deepseek-ai/`, in a package a tree names, below the
 * tree's own directory.
 */
export function inUnpackedTree(relativePath) {
  const segments = relativePath.split('/');
  const scope = segments.lastIndexOf('@deepseek-ai');
  if (scope < 1 || segments[scope - 1] !== 'node_modules') return false;
  const tree = UNPACKED_TREES.find((candidate) => candidate.name.test(segments[scope + 1] ?? ''));
  if (tree === undefined) return false;
  const below = segments.slice(scope + 2);
  const tail = tree.tail === '' ? [] : tree.tail.split('/');
  return below.length > tail.length && tail.every((segment, index) => below[index] === segment);
}

/**
 * Whether a packaged file has to be a real file beside the archive: it is
 * handed to the operating system — loaded by the dynamic loader, started as a
 * program, or read by a native process — instead of being read by the runtime.
 * `relativePath` is `/`-separated from the resources root; `ASAR_UNPACK` says
 * the same to electron-builder.
 */
export function isUnpacked(relativePath) {
  if (NATIVE_SUFFIX.test(basename(relativePath)) || VERSIONED_SHARED_OBJECT.test(relativePath)) return true;
  if (EXTENSIONLESS_PROGRAM.test(relativePath)) return true;
  return inUnpackedTree(relativePath);
}

/**
 * `asarUnpack` for electron-builder: `isUnpacked` as patterns. They are matched
 * against each staged file's path counted from the app directory, so they say
 * how a path has to end and never where it starts.
 */
export const ASAR_UNPACK = Object.freeze([
  '**/*.{node,dll,exe,dylib,so}',
  '**/*.so.[0-9]*',
  '**/spawn-helper',
  '**/@vscode/ripgrep*/bin/rg',
  '**/@deepseek-ai/node-addon-system*/bin/landlock-run',
  '**/open/xdg-open',
  ...UNPACKED_TREE_GLOBS.map((glob) => `**/node_modules/@deepseek-ai/${glob}/**/*`),
]);

/**
 * Where a third-party package lies in the runtime's tree, as electron-builder's
 * matcher sees it: how a path continues after the root `node_modules`. A
 * package beside the first-party scope, or one nested under a package outside
 * the scope — the scope's own `node_modules` included, where their shared
 * dependencies sit.
 */
const THIRD_PARTY_ANCHORS = Object.freeze([`!(${SCOPE_NAME})`, `**/node_modules/!(${SCOPE_NAME})`]);
const thirdParty = (tail) => THIRD_PARTY_ANCHORS.map((anchor) => `!${RUNTIME_MODULES}/${anchor}/**/${tail}`);

/**
 * The archive's content, as the file set's filter: the runtime's tree minus the
 * trees that are unpacked whole, which travel as file sets of their own.
 * electron-builder applies its patterns in order and lets a later pattern
 * override an earlier one, so the order is the rule's: what the third-party
 * packages carry for their own development is excluded, the file types the
 * runtime never reads are excluded after that (a declaration is not a notice
 * for being named like one), the verbatim directory is kept whole, and the
 * unpacked trees are excluded last: a file inside one belongs to its tree
 * alone, not to both.
 */
export function payloadFilter() {
  return [
    `${DSH_DIR}/**`,
    ...THIRD_PARTY_EXCLUDED_DIRS.flatMap((dir) => [...thirdParty(dir), ...thirdParty(`${dir}/**`)]),
    ...THIRD_PARTY_EXCLUDED_DOC_GLOBS.flatMap(thirdParty),
    ...THIRD_PARTY_EXCLUDED_DOC_PREFIX_GLOBS.flatMap(thirdParty),
    ...THIRD_PARTY_EXCLUDED_CONFIG_GLOBS.flatMap(thirdParty),
    // npm's record sits at the root of the closure, where no package directory precedes it.
    `!${RUNTIME_MODULES}/.package-lock.json`,
    ...RUNTIME_EXCLUDED_EXTENSIONS.map((extension) => `!${DSH_DIR}/**/*${extension}`),
    `${VERBATIM_DSH_DIR}**`,
    ...UNPACKED_TREE_GLOBS.map((glob) => `!${DEEPSEEK_SCOPE}/${glob}/{,/**}`),
  ];
}

/**
 * What stays a real file beside the archive: the staged resources minus the
 * runtime's tree, which the file sets put into the archive instead. The
 * directory itself is excluded too, so nothing walks into it.
 */
export function resourcesFilter() {
  return ['**/*', `!${DSH_DIR}{,/**}`];
}

/**
 * A tree that is unpacked whole, as its own file set: what `isPackaged` lets
 * through, with paths counted from the tree.
 */
export function treeFilter() {
  return ['**/*', ...RUNTIME_EXCLUDED_EXTENSIONS.map((extension) => `!**/*${extension}`)];
}

/**
 * The unpacked trees the staged resources hold, each as the file set it
 * travels in: `from` the staged directory, `to` its path inside the archive.
 *
 * electron-builder 26 lists every unpacked file in one pattern for its matcher,
 * which refuses a pattern past 64 KiB; the Office engine alone is eight hundred
 * files. A file set whose every file is unpacked is passed as its directory
 * instead, so each of these trees is a file set of its own, and the rest of the
 * runtime lists its twenty-odd unpacked files. (From 26.17 on, electron-builder
 * marks each file itself and needs no such arrangement.)
 *
 * @param {string} resourcesDir the staged resources
 * @returns {Array<{from: string, to: string}>} in a stable order; none for a tree that is not staged
 */
export function unpackedTrees(resourcesDir) {
  const root = resolve(resourcesDir);
  let packages;
  try {
    packages = readdirSync(join(root, DEEPSEEK_SCOPE));
  } catch {
    return [];
  }
  const trees = [];
  for (const tree of UNPACKED_TREES) {
    for (const name of packages.filter((candidate) => tree.name.test(candidate)).sort()) {
      const path = `${DEEPSEEK_SCOPE}/${name}${tree.tail === '' ? '' : `/${tree.tail}`}`;
      const from = join(root, path);
      let stat;
      try {
        stat = statSync(from);
      } catch (error) {
        // A package can be staged without a generated native tree (the animator
        // is built by the official desktop package, not shipped in the npm
        // tarball). Its rule still applies when the tree is there.
        if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') continue;
        throw error;
      }
      if (stat.isDirectory()) trees.push({ from, to: path });
    }
  }
  return trees;
}

/**
 * What the staged resources amount to, and where the package puts them: the
 * numbers every build log keeps. `archive` is what the installer writes as one
 * file, `onDisk` what it writes file by file; together they are what the rule
 * lets through. Regular files only; links are copied as links and are not
 * counted.
 */
export function summarizeResources(resourcesDir) {
  const root = resolve(resourcesDir);
  const summary = { files: 0, bytes: 0, excluded: { files: 0, bytes: 0 }, archive: { files: 0, bytes: 0 }, onDisk: { files: 0, bytes: 0 } };
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const size = statSync(path).size;
    const relativePath = relative(root, path).split(sep).join('/');
    summary.files += 1;
    summary.bytes += size;
    if (!isPackaged(relativePath)) {
      summary.excluded.files += 1;
      summary.excluded.bytes += size;
      continue;
    }
    const target = relativePath.startsWith(`${DSH_DIR}/`) && !isUnpacked(relativePath) ? summary.archive : summary.onDisk;
    target.files += 1;
    target.bytes += size;
  }
  return summary;
}

/**
 * The staged files the archive has to account for, by path from `dsh/`: a
 * regular file's absolute path, or the target of a link.
 *
 * @returns {Map<string, {path: string, link?: string}>}
 */
export function stagedRuntime(resourcesDir) {
  const root = join(resolve(resourcesDir), DSH_DIR);
  const staged = new Map();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const path = join(entry.parentPath, entry.name);
    const relativePath = relative(root, path).split(sep).join('/');
    if (!isPackaged(`${DSH_DIR}/${relativePath}`)) continue;
    staged.set(relativePath, entry.isSymbolicLink() ? { path, link: readlinkSync(path).split(sep).join('/') } : { path });
  }
  return staged;
}
