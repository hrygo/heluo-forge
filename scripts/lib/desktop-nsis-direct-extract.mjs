/**
 * The NSIS installer extracts its application package straight into the
 * installation directory, each file written once.
 *
 * electron-builder 26's stock installer extracts the package into a directory
 * under the plugins directory (`%TEMP%`) first, then copies every file from
 * there into the installation directory, so that an app holding its files does
 * not end up half overwritten. For an app of thousands of files that writes
 * each file twice and deletes it once. The stock macro's own last resort
 * extracts straight into the output directory, as every installer before 26
 * did; upstream's desktop installer replaces the same macro for a directory it
 * renames into place.
 *
 * What the plugin reports: nothing. `Nsis7z::Extract` takes the archive path
 * off the stack, extracts into the output directory and discards the result of
 * the extraction: it pushes nothing onto the stack and sets no error flag (its
 * `Extract` ignores what `DoExtract` returns; the stock macro relies on that
 * when it pops, after the call, the output directory it pushed before it). So
 * there is no plugin result to read. The error flag is read the way the stock
 * macro reads it, and the outcome is what tells:
 *
 *   - the application's executable and the archive its code lives in are on disk;
 *   - the installation directory holds at least as many files as the package
 *     does. The count is read off the archive electron-builder hands the
 *     installer, from 7-Zip's own listing of it, when the script is assembled,
 *     and written into the script as a constant. It is the archive that is
 *     counted, not the application directory it was packed from: electron-builder
 *     leaves files of already compressed formats (video, by a default list) out
 *     of the archive and writes them after the extraction, so that a complete
 *     extraction would fall short of the directory's count. Compared from below,
 *     never for equality: a complete extraction always reaches it, and whatever
 *     else lies in the directory (a previous installation, the installer's own
 *     files, an empty directory, which the count reads as a file) can only add
 *     to the count. An extraction that stops half way into an installation
 *     directory that did not already hold as much is caught this way; one that
 *     stops half way over a previous installation is not, as it is not by the
 *     stock flow. Nothing but the count is compared: a file written short is
 *     not detected.
 *
 * This module is preloaded into the electron-builder process
 * (`node --import <this file> <electron-builder> …`) by
 * `scripts/build-desktop-installer.mjs`, for the Windows target only. It wraps
 * the method that packs the application into its archive, to know which archive
 * the installer embeds, and the one that assembles the NSIS script, where it
 * swaps the stock `installSection.nsh` for a copy with the extraction macro
 * redefined. Nothing else of electron-builder's is touched.
 *
 * Fail-closed: the stock templates must carry the lines this change is anchored
 * to, each exactly once — an electron-builder whose templates changed fails the
 * build here, instead of quietly installing the old way — the script has to be
 * assembled for exactly the one application directory whose archive was
 * counted, and the build reads a receipt this module writes when it made the substitution.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** The receipt's schema: what the build reads back says the extraction was redirected in a script electron-builder assembled. */
export const RECEIPT_SCHEMA = 'heluo-nsis-direct-extract/1';
/** The environment variable that arms the preload: the path of the receipt to write. */
export const RECEIPT_VARIABLE = 'HELUO_NSIS_DIRECT_EXTRACT';
const PATCHED = Symbol.for('heluo.forge.desktop.nsisDirectExtract');

/** Thrown when the stock templates are not what this change is anchored to. */
export class TemplateChangedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TemplateChangedError';
    this.code = 'TEMPLATE_CHANGED';
  }
}

/** Thrown when electron-builder assembles the installer for anything but the one application directory whose files are compared. */
export class InstallerLayoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'InstallerLayoutError';
    this.code = 'INSTALLER_LAYOUT';
  }
}

const occurrences = (text, part) => text.split(part).length - 1;

/**
 * `text` with its one `before` replaced by `after`; anything but exactly one is a template this change is
 * not anchored to. `after` is passed as a function: it carries paths, and a `$` in a path is not a marker.
 */
function replaceOnce(text, before, after, where) {
  const found = occurrences(text, before);
  if (found !== 1) {
    throw new TemplateChangedError(`${where}: expected exactly one ${JSON.stringify(before)}, found ${found}; electron-builder's NSIS templates changed, and the installer's extraction is no longer redirected`);
  }
  return text.replace(before, () => after);
}

/**
 * The section refuses to compile without the package's file count. NSIS takes a
 * constant that was never defined for an empty one and warns, which would make
 * the comparison in the macro always false: a script that lacks the count would
 * install without the check instead of failing.
 *
 * @returns {string} NSIS source, for the front of the macro that compares
 */
export function countGuard() {
  return ['!ifndef HELUO_ARCHIVE_FILES', "  !error The package's file count (HELUO_ARCHIVE_FILES) is not defined: the extraction could not be checked for completeness", '!endif'];
}

/**
 * The stock extraction macro, redefined: the package goes straight into the
 * installation directory, and what it holds is counted afterwards.
 *
 * Needs `${HELUO_ARCHIVE_FILES}`, the package's file count, defined before the
 * section that expands it — it refuses to compile without it — and
 * `heluoCountFiles` (`countFilesScript`), defined anywhere in the script.
 *
 * @returns {string} NSIS source, to be placed where the stock macro is already defined
 */
export function directExtractMacro() {
  return [
    ...countGuard(),
    '; Each file is written once: straight into the installation directory, not extracted under the plugins directory and copied from there.',
    '; The plugin reports nothing, so there is no result to read: the error flag is read as the stock macro reads it, and the outcome is what is checked.',
    '!macroundef extractUsing7za',
    '!macro extractUsing7za FILE',
    '  ClearErrors',
    '  SetOutPath "$INSTDIR"',
    '  Nsis7z::Extract "${FILE}"',
    '  ${if} ${Errors}',
    '    MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK',
    '    SetErrorLevel 2',
    '    Quit',
    '  ${endif}',
    '  ; What the package holds has to be on disk: the application, and the archive its code lives in.',
    '  ${ifnot} ${FileExists} "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"',
    '  ${orifnot} ${FileExists} "$INSTDIR\\resources\\app.asar"',
    '    MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK',
    '    SetErrorLevel 2',
    '    Quit',
    '  ${endif}',
    '  ; And all of it: fewer files than the package holds means the extraction stopped. The directory is named with the \\\\?\\ prefix,',
    '  ; so that long paths are counted too. Whatever else lies in it can only add to the count, which is why it is compared from below.',
    '  Push "\\\\?\\$INSTDIR"',
    '  Call heluoCountFiles',
    '  Pop $R0',
    '  ${if} $R0 < ${HELUO_ARCHIVE_FILES}',
    '    MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)" /SD IDOK',
    '    SetErrorLevel 2',
    '    Quit',
    '  ${endif}',
    '!macroend',
  ].join('\n');
}

/**
 * A function for the installer script that counts the files below a directory,
 * with what it needs to run.
 *
 * The directory is named on the top of the stack; the count is left there. A
 * directory is told from a file by looking for something below it, which is
 * why an empty directory counts as a file — harmless, the count is only ever
 * compared from below. The function calls itself for every directory below the
 * first, saving and restoring what it uses, so that each level finds its own
 * enumeration where it left it.
 *
 * @returns {string} NSIS source, to be included where a function may be defined, after LogicLib and FileFunc
 */
export function countFilesScript() {
  return [
    'Var HELUO_COUNT_DIR',
    'Var HELUO_COUNT_HANDLE',
    'Var HELUO_COUNT_NAME',
    '',
    'Function heluoCountFiles',
    '  ; The directory comes off the stack into the variable, which keeps a place on the stack for what it held.',
    '  Exch $HELUO_COUNT_DIR',
    '  Push $HELUO_COUNT_HANDLE',
    '  Push $HELUO_COUNT_NAME',
    '  Push $R8',
    '  Push $R9',
    '  StrCpy $R8 0',
    '  ClearErrors',
    '  FindFirst $HELUO_COUNT_HANDLE $HELUO_COUNT_NAME "$HELUO_COUNT_DIR\\*.*"',
    '  heluoCountLoop:',
    '    StrCmp $HELUO_COUNT_NAME "" heluoCountDone',
    '    ${if} $HELUO_COUNT_NAME != "."',
    '    ${andif} $HELUO_COUNT_NAME != ".."',
    '      ${if} ${FileExists} "$HELUO_COUNT_DIR\\$HELUO_COUNT_NAME\\*.*"',
    '        Push "$HELUO_COUNT_DIR\\$HELUO_COUNT_NAME"',
    '        Call heluoCountFiles',
    '        Pop $R9',
    '        IntOp $R8 $R8 + $R9',
    '      ${else}',
    '        IntOp $R8 $R8 + 1',
    '      ${endif}',
    '    ${endif}',
    '    ClearErrors',
    '    FindNext $HELUO_COUNT_HANDLE $HELUO_COUNT_NAME',
    '    IfErrors heluoCountDone',
    '    Goto heluoCountLoop',
    '  heluoCountDone:',
    '    FindClose $HELUO_COUNT_HANDLE',
    '    ; Everything this level saved goes back where it came from, in the order it was saved, and the count is left where',
    '    ; the directory was. The closed handle keeps the count meanwhile; R9 ends holding the directory, which the caller',
    '    ; replaces with the count it takes off the stack.',
    '    StrCpy $HELUO_COUNT_HANDLE $R8',
    '    Pop $R9',
    '    Pop $R8',
    '    Pop $HELUO_COUNT_NAME',
    '    Exch $HELUO_COUNT_HANDLE',
    '    Exch',
    '    Exch $HELUO_COUNT_DIR',
    '    Pop $R9',
    'FunctionEnd',
    '',
  ].join('\n');
}

/**
 * The stock `installSection.nsh` with the extraction macro redefined right
 * after the include that defines it, and before the section expands it.
 *
 * @param {string} section the stock `installSection.nsh`, as `readStockTemplates` reads it
 * @returns {string} the adapted section
 * @throws {TemplateChangedError} when its first include is not where it was
 */
export function adaptInstallSection(section) {
  const include = '!include installer.nsh\n';
  return replaceOnce(section, include, `${include}${directExtractMacro()}\n`, 'installSection.nsh');
}

/**
 * The stock templates this change is anchored to, with line endings as LF.
 *
 * @param {string} templates electron-builder's `templates/nsis`
 * @returns {{installer: string, section: string, helpers: string, extract: string}} `installer.nsi`, `installSection.nsh`, `include/installer.nsh` and `include/extractAppPackage.nsh`
 */
export function readStockTemplates(templates) {
  const read = (name) => readFileSync(join(templates, ...name.split('/')), 'utf8').replaceAll('\r\n', '\n');
  return { installer: read('installer.nsi'), section: read('installSection.nsh'), helpers: read('include/installer.nsh'), extract: read('include/extractAppPackage.nsh') };
}

/**
 * Whether the stock templates still carry what this change relies on: the
 * section includes the helpers that define the extraction macro before it
 * expands the installation of the application files, which reaches the macro
 * once, for the one archive; and the installer includes the section once.
 *
 * @param {ReturnType<readStockTemplates>} stock
 * @throws {TemplateChangedError} naming the file whose line is missing or repeated
 */
export function checkStockTemplates(stock) {
  replaceOnce(stock.section, '!include installer.nsh\n', '', 'installSection.nsh');
  replaceOnce(stock.section, '!insertmacro installApplicationFiles', '', 'installSection.nsh');
  replaceOnce(stock.helpers, '!include "extractAppPackage.nsh"', '', 'include/installer.nsh');
  replaceOnce(stock.helpers, '!insertmacro extractEmbeddedAppPackage', '', 'include/installer.nsh');
  replaceOnce(stock.extract, '!macro extractUsing7za FILE', '', 'include/extractAppPackage.nsh');
  replaceOnce(stock.extract, '!insertmacro extractUsing7za "$PLUGINSDIR\\app-$packageArch.7z"', '', 'include/extractAppPackage.nsh');
  replaceOnce(stock.installer, '!include "installSection.nsh"', '', 'installer.nsi');
}

/**
 * How many files the package archive holds, from 7-Zip's own listing of it: what
 * `Nsis7z::Extract` is handed. A directory is not a file to 7-Zip, and not to
 * the function that counts the installation directory either. The summary is
 * the line electron-builder reads the package's size off; 7-Zip 16 and 21
 * differ in whether it is printed once or twice, under a date or not.
 *
 * @param {string} listing what `7za l <archive>` printed
 * @returns {number} the file count of the listing's summary
 * @throws {InstallerLayoutError} when the listing carries no summary: a 7-Zip that reports another way
 *   must not pass for a package of any size
 */
export function parseArchiveFiles(listing) {
  const summaries = [...listing.matchAll(/^\s*(?:\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\s+)?\d+\s+\d+\s+(\d+)\s+files\b/gm)];
  if (summaries.length === 0) {
    throw new InstallerLayoutError(`7-Zip's listing of the package carries no file count: ${JSON.stringify(listing.trim().split('\n').at(-1) ?? '')}`);
  }
  return Number(summaries.at(-1)[1]);
}

/**
 * The package's file count, read off the archive as the 7-Zip that packed it lists it.
 *
 * @param {string} archive the package electron-builder hands the installer
 * @param {string} sevenZip the 7-Zip binary electron-builder packs with
 * @returns {Promise<number>} the archive's file count
 * @throws {InstallerLayoutError} when 7-Zip cannot list it, or lists it without a summary
 */
export async function countArchiveFiles(archive, sevenZip) {
  let stdout;
  try {
    // Every entry is a line of the listing: a package of tens of thousands of files is well past the default limit.
    ({ stdout } = await run(sevenZip, ['l', archive], { maxBuffer: 64 * 1024 * 1024 }));
  } catch (error) {
    throw new InstallerLayoutError(`7-Zip could not list the package ${JSON.stringify(archive)}: ${error?.stderr?.trim().split('\n').at(-1) || error?.message}`);
  }
  return parseArchiveFiles(stdout);
}

/**
 * How many files the installer's package holds, so that the installation
 * directory can be compared with it: the archive electron-builder hands the
 * installer for the one application directory the script is assembled for.
 * The directory is not what is compared against. electron-builder leaves files
 * of already compressed formats (video, by a default list) out of the archive
 * and writes them after the extraction, and drops such files it finds under
 * `node_modules` or outside `resources` altogether: a complete extraction
 * falls short of the directory's count by as many.
 *
 * @param {Map<*, string>} archs the application directory by architecture
 * @param {{archives: Map<string, string>, count: (archive: string) => Promise<number>}} input `archives` is the
 *   package archive by application directory, as `buildAppPackage` returned it; `count` counts an archive
 * @returns {Promise<number>} at least one
 * @throws {InstallerLayoutError} for anything but one application directory that was packed into a package holding files
 */
export async function archiveFileCount(archs, { archives, count }) {
  if (!(archs instanceof Map) || archs.size !== 1) {
    throw new InstallerLayoutError(`electron-builder assembles the installer from ${archs instanceof Map ? archs.size : 'no'} application directories; the extraction is checked against exactly one`);
  }
  const appOutDir = archs.values().next().value;
  const archive = archives.get(appOutDir);
  if (archive === undefined) throw new InstallerLayoutError('electron-builder assembled the installer for an application directory it did not archive: there is no package to count');
  const files = await count(archive);
  if (files === 0) throw new InstallerLayoutError('the package electron-builder hands the installer holds no file to count');
  return files;
}

/**
 * The NSIS script electron-builder assembled, with the section it includes swapped for the adapted copy,
 * the package's file count as a constant, and the function that counts.
 *
 * @param {string} script what `computeFinalScript` returned
 * @param {{templates: string, directory: string, archiveFiles: number}} input `templates` is electron-builder's `templates/nsis`;
 *   `directory` takes the adapted copy and the function; `archiveFiles` is `archiveFileCount` of what was archived
 * @returns {string} the script to compile
 * @throws {TemplateChangedError} when the stock templates or the script are not what this change is anchored to,
 *   {InstallerLayoutError} when the file count is not a positive integer; nothing is written in either case
 */
export function withDirectExtraction(script, { templates, directory, archiveFiles }) {
  if (!Number.isSafeInteger(archiveFiles) || archiveFiles < 1) {
    throw new InstallerLayoutError(`the package's file count is ${JSON.stringify(archiveFiles)}, not a positive integer`);
  }
  const stock = readStockTemplates(templates);
  checkStockTemplates(stock);
  const adapted = replaceOnce(script, '!include "installSection.nsh"', `!include "${join(directory, 'installSection.nsh')}"`, 'the NSIS script');
  const section = adaptInstallSection(stock.section);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'installSection.nsh'), section);
  writeFileSync(join(directory, 'count-files.nsh'), countFilesScript());
  // The count is defined before the section that compares against it. A function is defined where LogicLib and
  // FileFunc are already included, at the end, and not for the uninstaller, which has no installation section.
  return `!define HELUO_ARCHIVE_FILES ${archiveFiles}\n${adapted}\n!ifndef BUILD_UNINSTALLER\n!include "${join(directory, 'count-files.nsh')}"\n!endif\n`;
}

/**
 * Write the receipt: the extraction was redirected in a script electron-builder assembled.
 *
 * @param {string} path
 * @param {{archiveFiles: number}} what the script compares the installed directory against
 */
export function writeInstallerReceipt(path, { archiveFiles }) {
  mkdirSync(dirname(path), { recursive: true });
  const receipt = { schema: RECEIPT_SCHEMA, extraction: 'direct', stockMacro: 'extractUsing7za', destination: '$INSTDIR', onDisk: ['${APP_EXECUTABLE_FILENAME}', 'resources/app.asar'], archiveFiles };
  writeFileSync(path, `${JSON.stringify(receipt, null, 2)}\n`);
}

/**
 * The receipt of the redirected extraction, or null when there is none that says so.
 *
 * @param {string} path
 * @returns {{schema: string, extraction: 'direct'}|null}
 */
export function readInstallerReceipt(path) {
  let receipt;
  try {
    receipt = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
  return receipt?.schema === RECEIPT_SCHEMA && receipt.extraction === 'direct' ? receipt : null;
}

/**
 * Wrap electron-builder's packing of the application and its assembly of the
 * NSIS script so that the section the script includes extracts straight into
 * the installation directory and is checked against the package that was
 * packed. Loading it twice wraps once.
 *
 * @param {{builderEntry: string, receipt: string}} input `builderEntry` is electron-builder's CLI, whose dependencies are resolved the way its own requires are; `receipt` is written when a script was redirected
 * @returns {Function} the wrapper, installed as `NsisTarget.prototype.computeFinalScript`
 */
export function installDirectExtraction({ builderEntry, receipt }) {
  // pnpm reaches packages through links: the entry's real path is where its dependencies resolve, as its own requires do.
  const require = createRequire(realpathSync(builderEntry));
  // The package entry initializes the platform classes before their mutually dependent leaves.
  require('app-builder-lib');
  const templates = join(dirname(require.resolve('app-builder-lib/package.json')), 'templates', 'nsis');
  const { NsisTarget } = require('app-builder-lib/out/targets/nsis/NsisTarget.js');
  const prototype = NsisTarget.prototype;
  if (typeof prototype[PATCHED] === 'function') return prototype[PATCHED];
  // The package is counted off the archive the installer embeds: which archive each application directory was
  // packed into is kept from what the packer itself hands back.
  const archives = new Map();
  const pack = prototype.buildAppPackage;
  prototype.buildAppPackage = async function buildAppPackage(appOutDir, arch) {
    const packed = await pack.call(this, appOutDir, arch);
    archives.set(appOutDir, packed?.path);
    return packed;
  };
  // Listed once: the uninstaller's script and the installer's are assembled against the same package.
  const listed = new Map();
  const count = async (archive) => {
    let files = listed.get(archive);
    if (files === undefined) {
      files = await countArchiveFiles(archive, await require('builder-util').getPath7za());
      listed.set(archive, files);
    }
    return files;
  };
  const assemble = prototype.computeFinalScript;
  const wrapper = async function computeFinalScript(source, isInstaller, archs) {
    const script = await assemble.call(this, source, isInstaller, archs);
    const archiveFiles = await archiveFileCount(archs, { archives, count });
    const redirected = withDirectExtraction(script, { templates, directory: dirname(receipt), archiveFiles });
    writeInstallerReceipt(receipt, { archiveFiles });
    return redirected;
  };
  Object.defineProperty(prototype, PATCHED, { value: wrapper, configurable: true });
  prototype.computeFinalScript = wrapper;
  return wrapper;
}

const receipt = process.env[RECEIPT_VARIABLE];
if (receipt !== undefined && process.argv[1] !== undefined) {
  try {
    installDirectExtraction({ builderEntry: process.argv[1], receipt });
  } catch (error) {
    process.stderr.write(`INSTALLER_EXTRACTION_NOT_REDIRECTED: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}
