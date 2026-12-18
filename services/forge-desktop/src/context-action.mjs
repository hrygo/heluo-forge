/**
 * The command line action a system file manager hands to the shell:
 *
 *   <小原 Work> --heluo-action file|folder <path...>
 *
 * Every platform's context-menu entry uses the same form. Parsing is pure
 * and path handling never goes through a shell: the arguments arrive as an
 * array and only absolute paths without control characters are accepted.
 * Anything malformed is refused whole, so a partial action is never queued.
 */
import { posix, win32 } from 'node:path';

export const CONTEXT_ACTION_FLAG = '--heluo-action';
export const CONTEXT_ACTIONS = Object.freeze(['file', 'folder']);
export const MAX_CONTEXT_ACTION_PATHS = 16;
export const MAX_CONTEXT_ACTION_PATH_LENGTH = 4096;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
// Windows Explorer expands `"%1"` / `"%V"` on a drive root to `"C:\"`, which
// Win32 CommandLineToArgvW parses as a literal trailing quote (`C:"`).
const WINDOWS_ESCAPED_DRIVE_ROOT = /^([A-Za-z]):"$/u;

/**
 * Whether argv carries the action flag at all, even when it is malformed.
 * A launch that carried a broken action is still a launch that asked for the
 * app, so it opens the window instead of leaving silently on a cold start.
 */
export function hasContextActionFlag(argv) {
  return Array.isArray(argv) && argv.some((arg) => typeof arg === 'string'
    && (arg === CONTEXT_ACTION_FLAG || arg.startsWith(`${CONTEXT_ACTION_FLAG}=`)));
}

/**
 * Parse the action a launch carried.
 *
 * @param {readonly string[]} argv arguments after the executable (or the
 *   `second-instance` arguments, which start with the executable again)
 * @param {{platform?: string}} [options]
 * @returns {{action: 'file'|'folder', paths: string[]} | null} null when no
 *   flag is present or the action is malformed
 */
export function parseContextAction(argv, { platform = process.platform } = {}) {
  if (!Array.isArray(argv)) return null;
  const flagIndex = argv.findIndex((arg) => typeof arg === 'string'
    && (arg === CONTEXT_ACTION_FLAG || arg.startsWith(`${CONTEXT_ACTION_FLAG}=`)));
  if (flagIndex < 0) return null;

  let action;
  let index;
  const flag = argv[flagIndex];
  if (flag === CONTEXT_ACTION_FLAG) {
    // On Windows, Chromium's ProcessSingleton reorders `--...` switches ahead of
    // positional arguments and inserts internal flags (e.g. `--allow-file-access-from-files`)
    // between `--heluo-action` and its action/path tokens. Skip interleaved switches.
    index = flagIndex + 1;
    while (index < argv.length && typeof argv[index] === 'string' && argv[index].startsWith('--')) {
      index += 1;
    }
    action = argv[index];
    index += 1;
  } else {
    action = flag.slice(CONTEXT_ACTION_FLAG.length + 1);
    index = flagIndex + 1;
  }
  if (typeof action !== 'string' || !CONTEXT_ACTIONS.includes(action)) return null;

  const rawPaths = [];
  for (; index < argv.length; index += 1) {
    const token = argv[index];
    if (typeof token !== 'string') return null;
    if (token.startsWith('--')) {
      // Interleaved Chromium switches before the first path are skipped; a switch
      // appearing after paths have started still ends the path list.
      if (rawPaths.length === 0) continue;
      break;
    }
    rawPaths.push(token);
  }
  if (rawPaths.length === 0 || rawPaths.length > MAX_CONTEXT_ACTION_PATHS) return null;
  // One folder per action: adding several workspaces at once has no agreed interaction.
  if (action === 'folder' && rawPaths.length !== 1) return null;

  const pathApi = platform === 'win32' ? win32 : posix;
  const paths = [];
  for (const rawToken of rawPaths) {
    const token = platform === 'win32'
      ? rawToken.replace(WINDOWS_ESCAPED_DRIVE_ROOT, '$1:\\')
      : rawToken;
    if (token.length === 0 || token.length > MAX_CONTEXT_ACTION_PATH_LENGTH) return null;
    if (CONTROL_CHARACTERS.test(token)) return null;
    if (!pathApi.isAbsolute(token)) return null;
    const normalized = stripTrailingSeparator(pathApi.normalize(token));
    if (!paths.includes(normalized)) paths.push(normalized);
  }
  return { action, paths };
}

/** `/a/b/` becomes `/a/b`; roots (`/`, `C:\`) keep their form. */
export function stripTrailingSeparator(path) {
  if (typeof path !== 'string' || path.length <= 1) return path;
  // Keep the root separator: `/` stays `/`, `C:\` stays `C:\`.
  if (/^[A-Za-z]:[\\/]$/u.test(path)) return path;
  const trimmed = path.replace(/[\\/]+$/u, '');
  return trimmed === '' ? path : trimmed;
}

/**
 * One pending action as the shell queues it. The `id` is local only: it lets
 * the queue drop a duplicate of an action that is still waiting, and is not
 * written to the log.
 */
export function toPendingAction(request, sequence) {
  return Object.freeze({
    id: `context-action-${sequence}`,
    action: request.action,
    paths: Object.freeze([...request.paths]),
  });
}

/** Whether two pending actions would do the same thing. */
export function sameContextAction(a, b) {
  return a?.action === b?.action
    && Array.isArray(a?.paths)
    && Array.isArray(b?.paths)
    && a.paths.length === b.paths.length
    && a.paths.every((path, index) => path === b.paths[index]);
}
