/**
 * Native plugin-market index defaults for the enterprise profile.
 *
 * The values come from the profile's unified enterprise configuration (the `pluginMarket`
 * namespace), not from a row config: the official market bundle owns its own row. The namespace
 * groups index sources by the network zone the installer recorded (`dev` or `office`); the base
 * selects the current zone's array and a default is written only while the user has not saved an
 * index source of their own, so the market UI stays able to replace or clear it.
 */

import { NETWORK_ZONE_IDS } from './network.mjs';

/** Loader entry id of the official native plugin-market Host service. */
export const PLUGIN_MARKET_ROW = 'plugin-market';

/**
 * Pick the configured defaults for one network zone. With no determined zone, or no non-empty
 * array for that zone, there is no default to seed.
 *
 * @param {{ dev?: { indexes?: string[] }, office?: { indexes?: string[] } } | null | undefined} pluginMarket
 * @param {string | null | undefined} zone the installer's network zone (`dev` or `office`)
 * @returns {string[] | undefined}
 */
export function pluginMarketDefaultsForZone(pluginMarket, zone) {
  if (!NETWORK_ZONE_IDS.includes(zone)) return undefined;
  const indexes = pluginMarket?.[zone]?.indexes;
  return Array.isArray(indexes) && indexes.length > 0 ? indexes : undefined;
}

const hasUserIndexes = (settings) => {
  if (typeof settings?.describe !== 'function') return false;
  try {
    const descriptor = settings.describe().find(({ ns }) => ns === PLUGIN_MARKET_ROW);
    const user = descriptor?.user;
    return user !== null && typeof user === 'object' && !Array.isArray(user) && Object.hasOwn(user, 'indexes');
  } catch {
    // Without a settings view the running value below still decides; do not overwrite a configured source.
    return false;
  }
};

/**
 * Write the configured index sources when this profile has never chosen any.
 * @param {{ pluginMarket: { listIndexes: Function, setIndexes: Function }, settings?: { describe?: Function }, defaults: string[] }} input
 * @returns {Promise<'applied' | 'preserved' | 'none'>}
 */
export async function applyPluginMarketDefaults({ pluginMarket, settings, defaults }) {
  if (!Array.isArray(defaults) || defaults.length === 0) return 'none';
  if (hasUserIndexes(settings)) return 'preserved';
  const configured = pluginMarket.listIndexes();
  if (!Array.isArray(configured) || configured.length > 0) return 'preserved';
  await pluginMarket.setIndexes(defaults);
  return 'applied';
}
