/**
 * Resource layout of the packaged shell, shared with the staging and packaging
 * tools.
 *
 * These relative paths are the contract between `stage-desktop-payload.mjs`
 * and `stage-primary-runtime.mjs` (which fill `<resources>/`) and the shell
 * (which reads it once packed): a change on either side without the other
 * fails the layout contract test instead of a packaged app at first run.
 */

import { fileURLToPath } from 'node:url';

// Resolve the child entry without loading the child-only modules in the GUI.
export const EMBEDDED_ENTRY = fileURLToPath(new URL('./embedded-cli.mjs', import.meta.url));

/**
 * The archive the shell's own code and the embedded runtime travel in,
 * relative to the resources root. What the runtime hands to the operating
 * system — native libraries, programs, the directories a native process reads
 * — is unpacked beside it as `app.asar.unpacked`, under the same relative path.
 */
export const APP_ARCHIVE_PARTS = ['app.asar'];

/** The embedded runtime entry, relative to the archive root. */
export const DSH_ENTRY_PARTS = ['dsh', 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js'];

/**
 * The primary runtime the app ships, relative to the resources root: upstream's
 * relocatable payload of standalone Node.js, pnpm and CPython with the Office
 * libraries, under its own `runtime.json`. The shell names the directory to the
 * web profile through `PRIMARY_RUNTIME_VARIABLE`, and takes the package
 * manager's two entries out of it.
 */
export const PRIMARY_RUNTIME_DIR = 'primary-runtime';

/**
 * The pnpm of the primary runtime, relative to the resources root: the
 * `bin/pnpm.mjs` of the payload's pnpm package. Every dsh package operation
 * runs it with the payload's own Node, so none of them looks for a pnpm on
 * PATH and the app unpacks no pnpm of its own — the payload is the one copy.
 */
export const PRIMARY_RUNTIME_PNPM_PARTS = [PRIMARY_RUNTIME_DIR, 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'];

/**
 * The Node of the primary runtime, relative to the resources root: `node.exe`
 * on Windows, `node` elsewhere. The same interpreter the payload's own tools
 * run is the interpreter of every package operation.
 *
 * @param {NodeJS.Platform} [platform] defaults to the running platform
 */
export function primaryRuntimeNodeParts(platform = process.platform) {
  return [PRIMARY_RUNTIME_DIR, 'dependencies', 'node', 'bin', platform === 'win32' ? 'node.exe' : 'node'];
}

/**
 * The variable the web profile reads the payload's location from. Upstream's
 * own rows are keyed to this name, and the enterprise bundle's patch layer
 * unlocks them by it.
 */
export const PRIMARY_RUNTIME_VARIABLE = 'DSH_PRIMARY_RUNTIME';

/**
 * Non-`DSH_*` alias for the bundled primary runtime root. DSH strips
 * inherited `DSH_*` variables when spawning child processes (AI shell tools and
 * the built-in terminal), whereas `HELUO_*` survives into those children.
 */
export const HELUO_PRIMARY_RUNTIME_VARIABLE = 'HELUO_PRIMARY_RUNTIME';

/** The tray icon, relative to the resources root. */
export const TRAY_ICON_PARTS = ['brand', 'tray.png'];
/** Electron picks up the macOS Retina representation beside the base icon. */
export const TRAY_ICON_2X_PARTS = [TRAY_ICON_PARTS[0], TRAY_ICON_PARTS[1].replace(/\.png$/u, '@2x.png')];
/** Application window icon for Windows (multi-size ICO), staged beside the tray icon. */
export const WIN_APP_ICON_PARTS = ['brand', 'app-icon.ico'];
/** Application window icon for Linux (256px PNG), staged beside the tray icon. */
export const LINUX_APP_ICON_PARTS = ['brand', 'app-icon.png'];
/**
 * Platform window icon path parts, or null where the OS app bundle supplies the icon (macOS).
 *
 * @param {NodeJS.Platform} [platform] defaults to the running platform
 */
export function windowIconParts(platform = process.platform) {
  if (platform === 'win32') return WIN_APP_ICON_PARTS;
  if (platform === 'linux') return LINUX_APP_ICON_PARTS;
  return null;
}
/** Status-page XiaoYuan mascot marks (256px PNG), staged beside the tray icon for crisp HiDPI display. */
export const STATUS_MARK_PARTS = ['brand', 'xiaoyuan.png'];
export const STATUS_MARK_FAILED_PARTS = ['brand', 'xiaoyuan-failed.png'];

/** Prepended to every child's PATH; carries the staged toolchain when present. */
export const BIN_DIR = 'bin';

/** Where the first-run lookup probes for an employee package, resources-relative. */
export const ASSETS_DIR = 'enterprise-assets';

/** Windows desktop CLI cleanup code, resources-relative. */
export const CLI_MAINTENANCE_DIR = 'cli-maintenance';

/** Where the Xiaoyuan Host finds the bundled Pulsar SDK. */
export const PULSAR_SDK_DIR = 'pulsar-sdk';

/** The shell's own setup page, resources-relative: no preload, no links, no values. */
export const STATUS_PAGE_PARTS = ['brand', 'status.html'];
export const UPDATE_PAGE_PARTS = ['brand', 'update.html'];
/** The shell's own screen picker (`display-picker.mjs`), resources-relative: no preload, no links, no values. */
export const DISPLAY_PICKER_PAGE_PARTS = ['brand', 'display-picker.html'];

/**
 * Where the Windows single-archive Office engine travels, resources-relative:
 * `office-engine/manifest.json` and the compressed archive it names. Extracted
 * on first Office use into `%LOCALAPPDATA%\heluo-forge\office-engine\`.
 */
export const OFFICE_ENGINE_DIR = 'office-engine';
export const OFFICE_ENGINE_MANIFEST_PARTS = [OFFICE_ENGINE_DIR, 'manifest.json'];

/**
 * Where the profile the build pre-assembled travels, resources-relative:
 * `profile-template/manifest.json` and the archive it names. Put in place by
 * a first run that finds no profile; absent, the first run installs as before.
 */
export const PROFILE_TEMPLATE_DIR = 'profile-template';
export const PROFILE_TEMPLATE_MANIFEST_PARTS = [PROFILE_TEMPLATE_DIR, 'manifest.json'];

/**
 * Where the source of the Office engine is published, resources-relative: the
 * staging leaves the engine's sources out of the package, and this file names
 * the package that carries them. Nothing in the app reads it; it is for whoever
 * obtains the source.
 */
export const THIRD_PARTY_SOURCES_PARTS = ['THIRD-PARTY-SOURCES.txt'];
