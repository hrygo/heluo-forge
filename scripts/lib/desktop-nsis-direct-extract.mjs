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
 * macro reads it, and the outcome is what tells: the application's executable
 * and the archive its code lives in have to be on disk afterwards. An
 * extraction that stops half way is not detected by this, as it is not by the
 * stock flow either.
 *
 * This module is preloaded into the electron-builder process
 * (`node --import <this file> <electron-builder> …`) by
 * `scripts/build-desktop-installer.mjs`, for the Windows target only. It wraps
 * the one method that assembles the NSIS script and swaps the stock
 * `installSection.nsh` for a copy with the extraction macro redefined. Nothing
 * else of electron-builder's is touched.
 *
 * Fail-closed: the stock templates must carry the lines this change is anchored
 * to, each exactly once — an electron-builder whose templates changed fails the
 * build here, instead of quietly installing the old way — and the build reads a
 * receipt this module writes when it made the substitution.
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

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

const occurrences = (text, part) => text.split(part).length - 1;

/** `text` with its one `before` replaced by `after`; anything but exactly one is a template this change is not anchored to. */
function replaceOnce(text, before, after, where) {
  const found = occurrences(text, before);
  if (found !== 1) {
    throw new TemplateChangedError(`${where}: expected exactly one ${JSON.stringify(before)}, found ${found}; electron-builder's NSIS templates changed, and the installer's extraction is no longer redirected`);
  }
  return text.replace(before, after);
}

/**
 * The stock extraction macro, redefined: the package goes straight into the
 * installation directory.
 *
 * @returns {string} NSIS source, to be placed where the stock macro is already defined
 */
export function directExtractMacro() {
  return [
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
    '!macroend',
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
 * The NSIS script electron-builder assembled, with the section it includes swapped for the adapted copy.
 *
 * @param {string} script what `computeFinalScript` returned
 * @param {{templates: string, directory: string}} input `templates` is electron-builder's `templates/nsis`; `directory` takes the adapted copy
 * @returns {string} the script to compile
 * @throws {TemplateChangedError} when the stock templates or the script are not what this change is anchored to; nothing is written then
 */
export function withDirectExtraction(script, { templates, directory }) {
  const stock = readStockTemplates(templates);
  checkStockTemplates(stock);
  const adapted = replaceOnce(script, '!include "installSection.nsh"', `!include "${join(directory, 'installSection.nsh')}"`, 'the NSIS script');
  const section = adaptInstallSection(stock.section);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'installSection.nsh'), section);
  return adapted;
}

/** Write the receipt: the extraction was redirected in a script electron-builder assembled. */
export function writeInstallerReceipt(path) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify({ schema: RECEIPT_SCHEMA, extraction: 'direct', stockMacro: 'extractUsing7za', destination: '$INSTDIR', outcome: ['${APP_EXECUTABLE_FILENAME}', 'resources/app.asar'] }, null, 2)}\n`);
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
 * Wrap electron-builder's assembly of the NSIS script so that the section it
 * includes extracts straight into the installation directory. Loading it twice
 * wraps once.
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
  const assemble = prototype.computeFinalScript;
  const wrapper = async function computeFinalScript(source, ...rest) {
    const script = await assemble.call(this, source, ...rest);
    const redirected = withDirectExtraction(script, { templates, directory: dirname(receipt) });
    writeInstallerReceipt(receipt);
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
