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
import { isAbsolute, normalize } from 'node:path';

export const CONTEXT_ACTION_FLAG = '--heluo-action';
export const CONTEXT_ACTIONS = Object.freeze(['file', 'folder']);
export const MAX_CONTEXT_ACTION_PATHS = 16;
export const MAX_CONTEXT_ACTION_PATH_LENGTH = 4096;

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;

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
 * @returns {{action: 'file'|'folder', paths: string[]} | null} null when no
 *   flag is present or the action is malformed
 */
export function parseContextAction(argv) {
  if (!Array.isArray(argv)) return null;
  const flagIndex = argv.findIndex((arg) => typeof arg === 'string'
    && (arg === CONTEXT_ACTION_FLAG || arg.startsWith(`${CONTEXT_ACTION_FLAG}=`)));
  if (flagIndex < 0) return null;

  let action;
  let index;
  const flag = argv[flagIndex];
  if (flag === CONTEXT_ACTION_FLAG) {
    action = argv[flagIndex + 1];
    index = flagIndex + 2;
  } else {
    action = flag.slice(CONTEXT_ACTION_FLAG.length + 1);
    index = flagIndex + 1;
  }
  if (typeof action !== 'string' || !CONTEXT_ACTIONS.includes(action)) return null;

  const rawPaths = [];
  for (; index < argv.length; index += 1) {
    const token = argv[index];
    if (typeof token !== 'string') return null;
    // A following option ends the path list; paths themselves never start with `--`.
    if (token.startsWith('--')) break;
    rawPaths.push(token);
  }
  if (rawPaths.length === 0 || rawPaths.length > MAX_CONTEXT_ACTION_PATHS) return null;
  // One folder per action: adding several workspaces at once has no agreed interaction.
  if (action === 'folder' && rawPaths.length !== 1) return null;

  const paths = [];
  for (const token of rawPaths) {
    if (token.length === 0 || token.length > MAX_CONTEXT_ACTION_PATH_LENGTH) return null;
    if (CONTROL_CHARACTERS.test(token)) return null;
    if (!isAbsolute(token)) return null;
    const normalized = stripTrailingSeparator(normalize(token));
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
