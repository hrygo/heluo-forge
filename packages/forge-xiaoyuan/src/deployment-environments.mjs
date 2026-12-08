import { readFileSync } from 'node:fs';
import { ENVIRONMENTS, ENVIRONMENT_REFS, parseEnvironmentConfig, PRIVATE_ENVIRONMENTS_FILE } from './config.mjs';

function parseJson(text) {
  try { return JSON.parse(text); } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

function readSeed(path) {
  try { return { present: true, data: parseJson(readFileSync(path, 'utf8')) }; } catch (error) {
    if (error.code === 'ENOENT') return { present: false };
    if (typeof error.syscall === 'string') return { present: true, code: 'STORE_UNAVAILABLE' };
    throw error;
  }
}

export async function loadDeploymentEnvironments(credentials, path = new URL(`../${PRIVATE_ENVIRONMENTS_FILE}`, import.meta.url)) {
  const seed = readSeed(path);
  if (seed.code) return { profiles: {}, code: seed.code };
  if (seed.present) {
    const entries = ENVIRONMENTS.map((id) => [id, parseEnvironmentConfig(seed.data?.[id])]);
    if (entries.some(([, value]) => !value)) return { profiles: {}, code: 'CONFIG_INVALID' };
    if (typeof credentials?.set !== 'function' || typeof credentials?.resolve !== 'function') {
      return { profiles: {}, code: 'CREDENTIALS_UNAVAILABLE' };
    }
    try {
      for (const [id, value] of entries) {
        const key = ENVIRONMENT_REFS[id];
        const encoded = JSON.stringify(value);
        if ((await credentials.resolve(key))?.value !== encoded) await credentials.set(key, encoded);
      }
    } catch {
      return { profiles: {}, code: 'CREDENTIALS_UNAVAILABLE' };
    }
  }
  if (typeof credentials?.resolve !== 'function') return undefined;
  try {
    const values = await Promise.all(ENVIRONMENTS.map(async (id) => [id, await credentials.resolve(ENVIRONMENT_REFS[id])]));
    if (seed.present && values.some(([, value]) => value === undefined)) {
      return { profiles: {}, code: 'CREDENTIALS_UNAVAILABLE' };
    }
    if (!values.some(([, value]) => value !== undefined)) return undefined;
    const profiles = {};
    let invalid = false;
    for (const [id, value] of values) {
      if (value === undefined) continue;
      const profile = typeof value.value === 'string' && parseEnvironmentConfig(parseJson(value.value));
      if (profile) profiles[id] = profile;
      else invalid = true;
    }
    return { profiles, ...(invalid && { code: 'CONFIG_INVALID' }) };
  } catch {
    return { profiles: {}, code: 'CREDENTIALS_UNAVAILABLE' };
  }
}
