import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** The stored shape of the shell's user preferences: schema 1. */
export const PREFERENCES_SCHEMA = 1;
export const ZOOM_MIN = 0.8;
export const ZOOM_MAX = 1.5;
export const ZOOM_STEP = 0.1;

/**
 * The defaults for a fresh start. Login item is opt-out for the enterprise
 * desktop; the global hotkey is opt-in so a fresh install never grabs a key
 * another application may already own.
 */
export const DEFAULT_PREFERENCES = Object.freeze({
  schema: PREFERENCES_SCHEMA,
  zoomFactor: 1,
  openAtLogin: true,
  globalHotkeyEnabled: false,
});

export function defaultPreferences() {
  return { ...DEFAULT_PREFERENCES };
}

export function isValidZoomFactor(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= ZOOM_MIN && value <= ZOOM_MAX;
}

/**
 * A complete record of the current schema, or null. Missing fields, wrong
 * types, an unknown schema or an out-of-range zoom are all treated as an
 * invalid file: the caller falls back to the defaults rather than mixing the
 * stored and default values.
 */
export function parsePreferences(text) {
  let record;
  try {
    record = JSON.parse(String(text));
  } catch {
    return null;
  }
  if (record === null || typeof record !== 'object' || Array.isArray(record) || record.schema !== PREFERENCES_SCHEMA) return null;
  if (!isValidZoomFactor(record.zoomFactor)) return null;
  if (typeof record.openAtLogin !== 'boolean' || typeof record.globalHotkeyEnabled !== 'boolean') return null;
  return {
    schema: PREFERENCES_SCHEMA,
    zoomFactor: record.zoomFactor,
    openAtLogin: record.openAtLogin,
    globalHotkeyEnabled: record.globalHotkeyEnabled,
  };
}

/**
 * The file user preferences are remembered in. A missing file or an unusable
 * path reads as defaults; unreadable reports `PREFERENCES_UNREADABLE`,
 * malformed content `PREFERENCES_INVALID`, and a failed write
 * `PREFERENCES_UNWRITABLE` once through `onError`. Reporting never throws.
 */
export function createPreferencesStore({ path, onError = () => {} } = {}) {
  const usable = typeof path === 'string' && path !== '';
  function report(code) {
    try {
      onError(code);
    } catch {
      // Reporting must never break the shell.
    }
  }
  return {
    load() {
      if (!usable) return defaultPreferences();
      let text;
      try {
        text = readFileSync(path, 'utf8');
      } catch (error) {
        if (error?.code !== 'ENOENT') report('PREFERENCES_UNREADABLE');
        return defaultPreferences();
      }
      const preferences = parsePreferences(text);
      if (preferences === null) {
        report('PREFERENCES_INVALID');
        return defaultPreferences();
      }
      return preferences;
    },
    save(preferences) {
      if (!usable) return false;
      if (preferences === null || typeof preferences !== 'object'
        || !isValidZoomFactor(preferences.zoomFactor)
        || typeof preferences.openAtLogin !== 'boolean'
        || typeof preferences.globalHotkeyEnabled !== 'boolean') {
        report('PREFERENCES_INVALID');
        return false;
      }
      const temporary = `${path}.${randomUUID()}.tmp`;
      try {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(temporary, `${JSON.stringify({
          schema: PREFERENCES_SCHEMA,
          zoomFactor: preferences.zoomFactor,
          openAtLogin: preferences.openAtLogin,
          globalHotkeyEnabled: preferences.globalHotkeyEnabled,
        })}\n`, { mode: 0o600 });
        renameSync(temporary, path);
        return true;
      } catch {
        try {
          rmSync(temporary, { force: true });
        } catch {
          // Report the failure even if cleanup also fails.
        }
        report('PREFERENCES_UNWRITABLE');
        return false;
      }
    },
  };
}
