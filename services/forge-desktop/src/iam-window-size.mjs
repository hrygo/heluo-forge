import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** The stored shape of the authentication window's last user-selected size. */
export const IAM_WINDOW_SIZE_SCHEMA = 1;
/** Total gap kept between the window and the work area when there is room for it. */
export const IAM_WINDOW_MARGIN = 80;
// The window minimum is independent of the CSS layout target in iam-login.mjs.
export const IAM_WINDOW_MIN = Object.freeze({ width: 880, height: 640 });
export const IAM_WINDOW_PREFERRED = Object.freeze({ width: 1180, height: 840 });

function positive(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * The last size the user chose, or null. Anything but a complete record of the
 * current schema with positive safe integers is treated as no preference.
 */
export function parseWindowSize(text) {
  let record;
  try {
    record = JSON.parse(String(text));
  } catch {
    return null;
  }
  if (record === null || typeof record !== 'object' || record.schema !== IAM_WINDOW_SIZE_SCHEMA) return null;
  const width = positive(record.width);
  const height = positive(record.height);
  return width === null || height === null ? null : { width, height };
}

/**
 * The display the owner window is on, or the primary one where the platform
 * keeps windows there; null when Electron names none.
 */
export function ownerWorkArea(electron, owner, platform = process.platform) {
  try {
    if (platform !== 'linux' && typeof electron.screen?.getDisplayMatching === 'function') {
      const display = electron.screen.getDisplayMatching(owner.getBounds?.() ?? {});
      if (display?.workArea) return display.workArea;
    }
    return electron.screen?.getPrimaryDisplay?.().workArea ?? null;
  } catch {
    return null;
  }
}

/** The owner's own client area, for a window that has to be placed where no display names a work area. */
export function clientAreaOf(owner) {
  const [width, height] = owner.getContentSize();
  return { x: 0, y: 0, width: Math.max(width, 640), height: Math.max(height, 480) };
}

function clamp(value, lowest, highest) {
  return Math.min(Math.max(value, lowest), highest);
}

function workAreaOf(value) {
  const width = Number.isFinite(value?.width) ? Math.round(value.width) : 0;
  const height = Number.isFinite(value?.height) ? Math.round(value.height) : 0;
  return {
    x: Number.isFinite(value?.x) ? Math.round(value.x) : 0,
    y: Number.isFinite(value?.y) ? Math.round(value.y) : 0,
    width: width > 0 ? width : 0,
    height: height > 0 ? height : 0,
  };
}

/**
 * The first window size, its minimum and its place on the display: the largest
 * useful window inside the work area, centred there, with a remembered size
 * taking precedence while it still fits. A work area smaller than the ideal
 * window wins over both the margin and the preferred minimum.
 */
export function windowBounds({ workArea, saved = null } = {}) {
  const area = workAreaOf(workArea);
  if (area.width === 0 || area.height === 0) return null;

  const minWidth = Math.min(IAM_WINDOW_MIN.width, area.width);
  const minHeight = Math.min(IAM_WINDOW_MIN.height, area.height);
  const width = clamp(
    saved?.width ?? Math.min(IAM_WINDOW_PREFERRED.width, area.width - IAM_WINDOW_MARGIN),
    minWidth,
    area.width,
  );
  const height = clamp(
    saved?.height ?? Math.min(IAM_WINDOW_PREFERRED.height, area.height - IAM_WINDOW_MARGIN),
    minHeight,
    area.height,
  );
  return {
    width,
    height,
    x: area.x + Math.floor((area.width - width) / 2),
    y: area.y + Math.floor((area.height - height) / 2),
    minWidth,
    minHeight,
  };
}

/**
 * The file the size is remembered in. A missing, unreadable or malformed file
 * reads as no preference; a write that fails is reported once through
 * `onError` and changes nothing about the sign-in.
 */
export function createIamWindowSizeStore({ path, onError = () => {} } = {}) {
  const usable = typeof path === 'string' && path !== '';
  return {
    load() {
      if (!usable) return null;
      try {
        return parseWindowSize(readFileSync(path, 'utf8'));
      } catch {
        return null;
      }
    },
    save(size) {
      const width = positive(size?.width);
      const height = positive(size?.height);
      if (!usable || width === null || height === null) return false;
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(temporary, `${JSON.stringify({ schema: IAM_WINDOW_SIZE_SCHEMA, width, height })}\n`, { mode: 0o600 });
        renameSync(temporary, path);
        return true;
      } catch {
        try {
          rmSync(temporary, { force: true });
        } catch {
          // Report the write failure even if cleanup also fails.
        }
        try {
          onError('IAM_WINDOW_SIZE_UNWRITABLE');
        } catch {
          // Reporting must never break the sign-in.
        }
        return false;
      }
    },
  };
}