/**
 * Native plugin-market index defaults for the enterprise profile.
 *
 * The values come from the profile's unified enterprise configuration (the `pluginMarket`
 * namespace in the common enterprise configuration), not from a row config: the official market
 * bundle owns its own row. The namespace groups index sources by the network zone the installer
 * recorded (`dev` or `office`); the base selects the current zone's array and writes it through
 * the native setter only while the profile has no index source chosen by the user.
 *
 * The native setter persists into Settings' user layer, so the base records the list it wrote in
 * a profile state file. That record distinguishes enterprise defaults from a user's own choice:
 * while the user layer still equals the recorded default, a new network zone updates or clears
 * it; once the user saves or explicitly clears an index source, their value is kept from then on.
 */

import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { NETWORK_ZONE_IDS } from './network.mjs';

/** Loader entry id of the official native plugin-market Host service. */
export const PLUGIN_MARKET_ROW = 'plugin-market';
/** The profile file that records the index list the base last wrote as an enterprise default. */
export const PLUGIN_MARKET_DEFAULTS_STATE_FILE = '.heluo-plugin-market-defaults.json';

const STATE_SCHEMA = 1;
const sameStrings = (left, right) => left.length === right.length && left.every((value, index) => value === right[index]);

/**
 * Pick the configured defaults for one network zone. With no determined zone there is no layer to
 * reconcile and the result is undefined. A determined zone returns its configured non-empty array,
 * or an empty array when the zone has no enterprise default: the base then clears a default it
 * wrote for an earlier zone instead of leaving that stale source in place.
 *
 * @param {{ dev?: { indexes?: string[] }, office?: { indexes?: string[] } } | null | undefined} pluginMarket
 * @param {string | null | undefined} zone the installer's network zone (`dev` or `office`)
 * @returns {string[] | undefined}
 */
export function pluginMarketDefaultsForZone(pluginMarket, zone) {
  if (!NETWORK_ZONE_IDS.includes(zone)) return undefined;
  const indexes = pluginMarket?.[zone]?.indexes;
  return Array.isArray(indexes) && indexes.length > 0 ? indexes : [];
}

/** Read the profile file recording the last enterprise-seeded index list, or null. */
export function readPluginMarketDefaultsState(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return null;
  let raw;
  try {
    raw = JSON.parse(readFileSync(join(profileDir, PLUGIN_MARKET_DEFAULTS_STATE_FILE), 'utf8'));
  } catch {
    return null;
  }
  if (raw?.schema !== STATE_SCHEMA || !Array.isArray(raw.seeded) || !raw.seeded.every((item) => typeof item === 'string')) return null;
  return Object.freeze([...raw.seeded]);
}

/** A file-backed state adapter for the profile directory; a runtime without one does not persist it. */
export function pluginMarketDefaultsState(profileDir) {
  if (typeof profileDir !== 'string' || profileDir === '') return null;
  const path = join(profileDir, PLUGIN_MARKET_DEFAULTS_STATE_FILE);
  return {
    read: () => readPluginMarketDefaultsState(profileDir),
    write: (seeded) => {
      const temporary = `${path}.${process.pid}.tmp`;
      try {
        writeFileSync(temporary, `${JSON.stringify({ schema: STATE_SCHEMA, seeded: [...seeded] }, null, 2)}\n`, { mode: 0o600 });
        renameSync(temporary, path);
      } catch (error) {
        try { unlinkSync(temporary); } catch {}
        throw error;
      }
    },
    clear: () => {
      try {
        unlinkSync(path);
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
    },
  };
}

/**
 * Read the market row's user layer. An unavailable settings view is not treated as an empty
 * layer: the caller must not overwrite a value it cannot inspect.
 */
function readSettingsIndexes(settings) {
  if (typeof settings?.describe !== 'function') return { status: 'unavailable' };
  let descriptor;
  try {
    descriptor = settings.describe().find(({ ns }) => ns === PLUGIN_MARKET_ROW);
  } catch {
    return { status: 'unavailable' };
  }
  const user = descriptor?.user;
  const hasIndexes = user !== null && typeof user === 'object' && !Array.isArray(user) && Object.hasOwn(user, 'indexes');
  if (!hasIndexes) return { status: 'ok', hasIndexes: false, indexes: [] };
  if (!Array.isArray(user.indexes) || !user.indexes.every((item) => typeof item === 'string')) return { status: 'unavailable' };
  return { status: 'ok', hasIndexes: true, indexes: [...user.indexes] };
}

/**
 * Reconcile the configured index sources with the current network zone and the user's choice.
 *
 * - Settings unreadable: do nothing (fail closed) and report `unavailable`.
 * - User layer equals the enterprise seed recorded in `state`: an enterprise default, so update it
 *   to the current zone's defaults or clear it with an empty list when this zone has none.
 * - User layer differs from the recorded seed (including an explicit clear): user choice is kept.
 * - No user layer: apply a non-empty default and record it, unless another configuration layer
 *   already supplies a source.
 *
 * @param {{ pluginMarket: { listIndexes: Function, setIndexes: Function }, settings?: { describe?: Function }, defaults?: string[] | null, state?: { read: Function, write: Function, clear: Function } | null }} input
 * @returns {Promise<'applied' | 'cleared' | 'preserved' | 'none' | 'unavailable'>}
 */
export async function applyPluginMarketDefaults({ pluginMarket, settings, defaults, state = null }) {
  if (!Array.isArray(defaults)) return 'none';
  const desired = [...defaults];
  const current = readSettingsIndexes(settings);
  if (current.status !== 'ok') return 'unavailable';
  const seeded = state?.read?.() ?? null;

  if (current.hasIndexes) {
    if (Array.isArray(seeded) && sameStrings(seeded, current.indexes)) {
      if (sameStrings(current.indexes, desired)) return 'none';
      await pluginMarket.setIndexes(desired);
      state?.write?.(desired);
      return desired.length === 0 ? 'cleared' : 'applied';
    }
    state?.clear?.();
    return 'preserved';
  }

  if (seeded !== null) state?.clear?.();
  let configured;
  try {
    configured = pluginMarket.listIndexes();
  } catch {
    return 'unavailable';
  }
  if (!Array.isArray(configured)) return 'unavailable';
  if (configured.length > 0) return 'preserved';
  if (desired.length === 0) return 'none';
  await pluginMarket.setIndexes(desired);
  state?.write?.(desired);
  return 'applied';
}
