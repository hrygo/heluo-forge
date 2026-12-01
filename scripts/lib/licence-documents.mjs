/**
 * Licence and notice documents do not travel with the package.
 *
 * The decision is the project owner's, knowing what it gives up: the licences of
 * the software in the package (MIT, BSD, Apache-2.0, MPL-2.0 among them) ask
 * that their text and copyright notices accompany copies, and a distribution
 * without them does not meet that ask. The text is about two megabytes in a
 * package of nearly a gigabyte; what the removal buys is about seven hundred
 * files an installer would otherwise write. The third-party redistribution
 * licence review the packaging plan lists as open stays open.
 *
 * What counts is decided by the name alone (`isLicenceDocument`): a licence or
 * notice document wherever it lies, in first-party packages as in anyone's, and
 * never code — `packaging/licenses/__init__.py` and a `notice.js` module are
 * modules, not notices. The removal happens at staging (`pruneLicenceDocuments`),
 * file by file, because the packager's patterns cannot say it: a pattern that
 * names `LICENSE` also names a directory called `LICENSE`, and the packager
 * prunes a directory its patterns exclude. Electron's own two files are removed
 * after packing (`desktop-after-pack.mjs`), which also refuses a build whose
 * staged trees still hold one.
 *
 * The brand and the employee package are not this rule's: they travel as their
 * manifests hand them over.
 */
import { readdirSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

/** The words a licence or notice document is named with, wherever in its name they begin. */
const LICENCE_WORDS = ['license', 'licence', 'notice', 'copying', 'copyright'];
/** A directory named for licences or notices holds licence documents; code under one keeps its own name. */
const LICENCE_DIRECTORIES = ['license', 'licenses', 'licence', 'licences', 'notices', 'third_party_notices', 'third-party-notices', 'thirdpartynotices'];
/** What a licence document is written as; one of these has to end the name. */
const LICENCE_DOCUMENT_EXTENSIONS = ['', '.txt', '.md', '.markdown', '.rst', '.html', '.htm', '.rtf', '.pdf', '.lesser'];
/** A licence named after what it licences, as `LICENSE.APACHE` and `LICENCE.python` are. */
const LICENCE_QUALIFIERS = ['apache', 'bsd', 'mit', 'gpl', 'lgpl', 'mpl', 'python'];
const EXAMPLES = 5;

/**
 * Whether `path`, `/`-separated from the root of its tree, is a licence or
 * notice document. Nothing is opened: the name decides.
 *
 * @param {string} path
 * @returns {boolean}
 */
export function isLicenceDocument(path) {
  const segments = String(path).toLowerCase().split('/');
  const file = segments.at(-1) ?? '';
  const dot = file.lastIndexOf('.');
  const extension = dot > 0 ? file.slice(dot) : '';
  const stem = dot > 0 ? file.slice(0, dot) : file;
  if (!LICENCE_DOCUMENT_EXTENSIONS.includes(extension)) {
    return dot > 0 && ['license', 'licence'].includes(stem) && LICENCE_QUALIFIERS.includes(extension.slice(1));
  }
  return LICENCE_WORDS.some((word) => stem.startsWith(word)) || segments.slice(0, -1).some((segment) => LICENCE_DIRECTORIES.includes(segment));
}

/** Remove `directory` and each directory above it that the removal left empty, up to `root` and not it. */
function removeIfEmpty(directory, root) {
  for (let current = directory; current !== root && current.startsWith(`${root}${sep}`); current = dirname(current)) {
    try {
      if (readdirSync(current).length > 0) return;
      rmdirSync(current);
    } catch {
      return;
    }
  }
}

/**
 * Remove the licence and notice documents under `directory`, wherever they lie,
 * and the directories the removal leaves empty. A directory is never removed for
 * its name, only for being empty afterwards, and a link is removed as a link.
 * Nothing is opened.
 *
 * @param {string} directory the staged tree
 * @returns {{files: number, bytes: number, removed: string[], examples: string[]}} what was removed, by `/`-separated path
 *   from `directory`, in sorted order; `examples` are the first few, for the record
 */
export function pruneLicenceDocuments(directory) {
  const root = resolve(directory);
  const summary = { files: 0, bytes: 0, removed: [], examples: [] };
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (!entry.isFile() && !entry.isSymbolicLink()) continue;
      const removed = relative(root, path).split(sep).join('/');
      if (!isLicenceDocument(removed)) continue;
      if (entry.isFile()) summary.bytes += statSync(path).size;
      rmSync(path, { force: true });
      summary.files += 1;
      summary.removed.push(removed);
      removeIfEmpty(dirname(path), root);
    }
  };
  walk(root);
  summary.removed.sort();
  summary.examples = summary.removed.slice(0, EXAMPLES);
  return summary;
}
