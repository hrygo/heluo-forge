/**
 * Select the host-probe checks requested by DSH_HOST_PROBE_ONLY.
 * A non-empty request must match every id and produce at least one check; an empty
 * report is never a successful probe run.
 *
 * @param {Array<{id: string}> | undefined} checks checks written by the probe
 * @param {string} rawOnly comma-separated ids from the environment
 * @returns {{ ids: string[], missing: string[], selected: Array<{id: string}>, empty: boolean }}
 */
export function selectProbeChecks(checks, rawOnly) {
  const available = Array.isArray(checks) ? checks : [];
  const ids = String(rawOnly ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  const known = new Set(available.map((check) => check.id));
  const missing = ids.filter((id) => !known.has(id));
  const selected = ids.length === 0 ? available : available.filter((check) => ids.includes(check.id));
  return { ids, missing, selected, empty: selected.length === 0 };
}
