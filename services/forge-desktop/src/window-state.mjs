import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** The stored shape of the main window's last geometry: schema 1, normal bounds plus the maximized flag. */
export const WINDOW_STATE_SCHEMA = 1;
/** The window never starts smaller than this, unless the work area itself is smaller. */
export const WINDOW_STATE_MIN = Object.freeze({ width: 960, height: 640 });
export const WINDOW_STATE_DEFAULT = Object.freeze({ width: 1280, height: 800 });

function positive(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function coordinate(value) {
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * The last main-window geometry, or null. Anything but a complete record of
 * the current schema is treated as no memory: positive safe-integer size,
 * finite integer position (a secondary display left of or above the primary
 * has negative coordinates, so the sign is free), and a boolean maximized.
 * Minimized and fullscreen are deliberately never part of the record.
 */
export function parseWindowState(text) {
  let record;
  try {
    record = JSON.parse(String(text));
  } catch {
    return null;
  }
  if (record === null || typeof record !== 'object' || Array.isArray(record) || record.schema !== WINDOW_STATE_SCHEMA) return null;
  const width = positive(record.width);
  const height = positive(record.height);
  const x = coordinate(record.x);
  const y = coordinate(record.y);
  if (width === null || height === null || x === null || y === null || typeof record.maximized !== 'boolean') return null;
  return { x, y, width, height, maximized: record.maximized };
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

// How much of the window must overlap a work area, and where its top (the
// drag strip the user grabs) must sit, for the remembered place to count as
// visible at all: a sliver in a corner is not a window anyone can find.
const MIN_VISIBLE_WIDTH = 200;
const MIN_VISIBLE_HEIGHT = 120;
const TITLEBAR_REACH = 60;
const TITLEBAR_TOLERANCE = 8;

function overlapOf(bounds, area) {
  return {
    width: Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x),
    height: Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y),
  };
}

function isVisibleOn(bounds, area) {
  const overlap = overlapOf(bounds, area);
  if (overlap.width < Math.min(MIN_VISIBLE_WIDTH, bounds.width)) return false;
  if (overlap.height < Math.min(MIN_VISIBLE_HEIGHT, bounds.height)) return false;
  return bounds.y >= area.y - TITLEBAR_TOLERANCE && bounds.y <= area.y + area.height - TITLEBAR_REACH;
}

/**
 * Whether bounds are reachable on any of the given work areas: enough of the
 * window overlaps one area, and its top edge sits where a title bar can be
 * grabbed. Used both for the remembered geometry at start-up and, with the
 * live bounds, for the hot-unplug check.
 */
export function isWindowVisible(bounds, workAreas) {
  if (bounds === null || typeof bounds !== 'object') return false;
  const width = positive(bounds.width);
  const height = positive(bounds.height);
  const x = coordinate(bounds.x);
  const y = coordinate(bounds.y);
  if (width === null || height === null || x === null || y === null) return false;
  const checked = { x, y, width, height };
  for (const value of workAreas ?? []) {
    const area = workAreaOf(value);
    if (area.width === 0 || area.height === 0) continue;
    if (isVisibleOn(checked, area)) return true;
  }
  return false;
}

/**
 * The first window: the remembered geometry while it is still visible on a
 * connected display, otherwise the default size centred on the primary work
 * area — the size clamped into the area, the place never carried over from a
 * display that is gone. A saved size still usable is kept even when the
 * place is not; a maximized flag is carried through either way, so the caller
 * can restore it over the normal geometry (see `window-controller.mjs`).
 *
 * @returns {{x: number, y: number, width: number, height: number, maximized: boolean}|null} null only when no display work area is usable at all
 */
export function resolveInitialBounds({ saved = null, displays = [], primaryDisplay = null, minWidth = WINDOW_STATE_MIN.width, minHeight = WINDOW_STATE_MIN.height, defaultWidth = WINDOW_STATE_DEFAULT.width, defaultHeight = WINDOW_STATE_DEFAULT.height } = {}) {
  const areas = (displays ?? []).map(workAreaOf).filter((area) => area.width > 0 && area.height > 0);
  const primary = workAreaOf(primaryDisplay);
  const fallbackArea = primary.width > 0 && primary.height > 0 ? primary : (areas[0] ?? null);
  if (fallbackArea === null) return null;

  const floorWidth = Math.min(minWidth, fallbackArea.width);
  const floorHeight = Math.min(minHeight, fallbackArea.height);
  const wanted = {
    width: positive(saved?.width) ?? defaultWidth,
    height: positive(saved?.height) ?? defaultHeight,
  };
  // The saved place is judged with the size the window would really be shown
  // at on each display: clamped into that display, never pre-clamped to the
  // primary — a window wider than the primary but at home on a wider
  // secondary must neither shrink nor be judged by a flattering overlap.
  let best = null;
  if (saved !== null && typeof saved === 'object') {
    for (const area of areas.length > 0 ? areas : [fallbackArea]) {
      const onArea = {
        width: clamp(wanted.width, Math.min(floorWidth, area.width), area.width),
        height: clamp(wanted.height, Math.min(floorHeight, area.height), area.height),
      };
      const placed = { x: saved.x, y: saved.y, ...onArea };
      if (!isVisibleOn(placed, area)) continue;
      const overlap = overlapOf(placed, area);
      const candidate = {
        area,
        onArea,
        score: Math.max(0, overlap.width) * Math.max(0, overlap.height),
      };
      if (best === null || isBetterCandidate(candidate, best, primary)) best = candidate;
    }
  }
  if (best === null) {
    const width = clamp(wanted.width, floorWidth, fallbackArea.width);
    const height = clamp(wanted.height, floorHeight, fallbackArea.height);
    return {
      x: fallbackArea.x + Math.floor((fallbackArea.width - width) / 2),
      y: fallbackArea.y + Math.floor((fallbackArea.height - height) / 2),
      width,
      height,
      maximized: saved?.maximized === true,
    };
  }
  // The display the saved geometry overlaps most wins, with its own clamped
  // size. Ties prefer the primary and then use the display bounds so the result
  // does not depend on the order of `getAllDisplays()`.
  return { x: saved.x, y: saved.y, ...best.onArea, maximized: saved.maximized === true };
}

function isSameArea(left, right) {
  return left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;
}

function isBetterCandidate(candidate, current, primary) {
  if (candidate.score !== current.score) return candidate.score > current.score;
  const candidatePrimary = primary.width > 0 && primary.height > 0 && isSameArea(candidate.area, primary);
  const currentPrimary = primary.width > 0 && primary.height > 0 && isSameArea(current.area, primary);
  if (candidatePrimary !== currentPrimary) return candidatePrimary;
  if (candidate.area.x !== current.area.x) return candidate.area.x < current.area.x;
  if (candidate.area.y !== current.area.y) return candidate.area.y < current.area.y;
  if (candidate.area.width !== current.area.width) return candidate.area.width < current.area.width;
  return candidate.area.height < current.area.height;
}

/**
 * The file the main window's geometry is remembered in. A missing file reads
 * as no memory; an unreadable file reports `WINDOW_STATE_UNREADABLE`, malformed
 * content `WINDOW_STATE_INVALID`, and a failed write `WINDOW_STATE_UNWRITABLE`
 * once through `onError`. Reporting never throws and changes nothing else.
 */
export function createWindowStateStore({ path, onError = () => {} } = {}) {
  const usable = typeof path === 'string' && path !== '';
  function report(code) {
    try {
      onError(code);
    } catch {
      // Reporting must never break the window.
    }
  }
  return {
    load() {
      if (!usable) return null;
      let text;
      try {
        text = readFileSync(path, 'utf8');
      } catch (error) {
        if (error?.code !== 'ENOENT') report('WINDOW_STATE_UNREADABLE');
        return null;
      }
      const state = parseWindowState(text);
      if (state === null) report('WINDOW_STATE_INVALID');
      return state;
    },
    save(state) {
      const width = positive(state?.width);
      const height = positive(state?.height);
      const x = coordinate(state?.x);
      const y = coordinate(state?.y);
      const maximized = typeof state?.maximized === 'boolean' ? state.maximized : null;
      if (!usable || width === null || height === null || x === null || y === null || maximized === null) return false;
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(temporary, `${JSON.stringify({ schema: WINDOW_STATE_SCHEMA, x, y, width, height, maximized })}\n`, { mode: 0o600 });
        renameSync(temporary, path);
        return true;
      } catch {
        try {
          rmSync(temporary, { force: true });
        } catch {
          // Report the write failure even if cleanup also fails.
        }
        report('WINDOW_STATE_UNWRITABLE');
        return false;
      }
    },
  };
}
