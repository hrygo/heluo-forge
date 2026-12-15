/** Skill Manager deployment rules shared by the maker and delivery preflight. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ENTERPRISE_CONFIG } from '../../services/forge-desktop/enterprise-config.mjs';

export const NACOS_RUNTIME_FILE = 'packages/forge-plugin-skills-manager/lib/nacos.js';
export const NACOS_PACKAGING_GUIDE = 'packages/forge-plugin-skills-manager/docs/packaging.md';
const NACOS_SECTION = `${ENTERPRISE_CONFIG.nacos.under}.${ENTERPRISE_CONFIG.nacos.section ?? 'nacos'}`;
/**
 * Path -> Nacos configuration field. The paths are declared once, with every other release
 * configuration key, in `services/forge-desktop/enterprise-config.mjs`; the field is the last
 * step of the path, as the Nacos keys do not come from the document.
 */
export const NACOS_KEYS = Object.freeze(Object.fromEntries(
  Object.keys(ENTERPRISE_CONFIG.nacos.keys).map((field) => [`${NACOS_SECTION}.${field}`, field]),
));

/** The Nacos configuration the record gives, with a problem per key that is set and not usable. */
export function parseNacosConfig(record, problems) {
  const nacos = {};
  for (const [path, field] of Object.entries(NACOS_KEYS)) {
    const raw = record[path];
    if (raw === undefined) continue;
    if (field === 'timeoutMs') {
      if (!/^\d+$/u.test(raw) || Number(raw) < 100 || Number(raw) > 120000) problems.push(`${path} must be an integer between 100 and 120000`);
      else nacos[field] = Number(raw);
    } else {
      nacos[field] = raw;
      if (field === 'namespaceId' && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(raw)) problems.push(`${path} must be a valid namespace ID of 1 to 128 characters`);
      if ((field === 'username' || field === 'password') && !raw.trim()) problems.push(`${path} must be non-empty`);
    }
  }
  if (Object.keys(nacos).length > 0) {
    let valid = false;
    try {
      const url = new URL(nacos.serverUrl);
      valid = ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
    } catch (error) {
      if (!(error instanceof TypeError && error.code === 'ERR_INVALID_URL')) throw error;
    }
    if (!valid) problems.push(`${NACOS_SECTION}.serverUrl is required and must be an http or https URL without userinfo/query/hash`);
  }
  return nacos;
}

export function assertNacosReleaseConfig(config, fail) {
  const missing = Object.entries(NACOS_KEYS)
    .filter(([, field]) => field !== 'timeoutMs')
    .filter(([, field]) => typeof config.nacos?.[field] !== 'string' || !config.nacos[field].trim())
    .map(([path]) => path);
  if (missing.length > 0) fail('CONFIG_INVALID', `formal release requires ${missing.join(', ')}`);
}

/** No runtime code from the downloaded artifact is executed by the maker. */
export function checkNacosRelease(entries, config, { installed, fail, toolRoot, runtimePath = 'node_modules/@heluo/forge-plugin-skills-manager/lib/nacos.js' } = {}) {
  if (!installed) {
    if (Object.keys(config.nacos ?? {}).length > 0) {
      fail('PUBLIC_TARBALL_INVALID', 'public tarball does not declare the Skill Manager insert row required by Nacos configuration');
    }
    return { nacosConfigured: false, embeddedSecrets: [], secretEmbedded: false };
  }
  assertNacosReleaseConfig(config, fail);
  const runtime = entries.find(entry => entry.path === runtimePath);
  const path = toolRoot === undefined ? new URL(`../../${NACOS_RUNTIME_FILE}`, import.meta.url) : join(toolRoot, NACOS_RUNTIME_FILE);
  let expected;
  try { expected = readFileSync(path); }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'EISDIR'].includes(error.code)) throw error;
    fail('NACOS_RUNTIME_MISMATCH', 'Nacos runtime is unavailable in the build checkout');
  }
  const normalize = content => Buffer.from(content.toString('latin1').replace(/\r\n/gu, '\n'), 'latin1');
  if (!runtime?.content || !normalize(expected).equals(normalize(runtime.content))) {
    fail('NACOS_RUNTIME_MISMATCH', 'Nacos runtime differs from the build checkout; build the artifact and the employee package from the same source commit');
  }
  return { nacosConfigured: true, embeddedSecrets: ['nacos.password'], secretEmbedded: true };
}
