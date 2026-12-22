/**
 * Shared fixtures for the employee package builder tests.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENTERPRISE_CONFIG_FILE, parseEnterpriseConfig } from '../../scripts/lib/enterprise-config-file.mjs';
import { PrivateBundleError } from '../../scripts/lib/private-bundle.mjs';
import { RELEASE_DOCUMENT_KEYS, releaseDocumentOf } from '../../scripts/lib/release-config.mjs';
import { NETWORK_ZONE_ENTRIES, PACKAGE_SOURCES, selectionOf, temp } from './employee-package-fixture.mjs';

/** The package sources as the fixture's package carries them in the install section: both networks, an npm registry and a Python index each. */
export const PACKAGE_SOURCES_SECTION = Object.freeze({
  dev: { npmRegistry: PACKAGE_SOURCES['common.packageSources.dev.npmRegistry'], pythonIndex: PACKAGE_SOURCES['common.packageSources.dev.pythonIndex'] },
  office: { npmRegistry: PACKAGE_SOURCES['common.packageSources.office.npmRegistry'], pythonIndex: PACKAGE_SOURCES['common.packageSources.office.pythonIndex'] },
});

/** The install section of a package built from the fixture's own zone entries. */
export const INSTALL_SECTION = Object.freeze({
  networkZones: { dev: NETWORK_ZONE_ENTRIES['common.networkZones.dev'], office: NETWORK_ZONE_ENTRIES['common.networkZones.office'] },
  packageSources: PACKAGE_SOURCES_SECTION,
});

export const TAG = 'v1.2.3';
export const ENTRY = '@heluo/forge-enterprise-bundle';
export const ENGINEERING = '@heluo/forge-engineering-bundle';
export const BASE_ONLY = {};

export const TELEMETRY = {
  'plugin.telemetry.clusterName': 'forge-test',
  'plugin.telemetry.dev.clusterNodes': 'https://es-dev.corp.example',
  'plugin.telemetry.office.clusterNodes': 'https://es-office.corp.example',
  'plugin.telemetry.secrets.username': 'synthetic-es-writer',
  'plugin.telemetry.secrets.password': 'synthetic-es-credential',
};

/** The unified configuration file of a built package, parsed. */
export const enterpriseConfigOf = (output) => {
  const parsed = parseEnterpriseConfig(readFileSync(join(output, ENTERPRISE_CONFIG_FILE), 'utf8'));
  assert.equal(parsed.ok, true, `the package's ${ENTERPRISE_CONFIG_FILE} is not well-formed: ${parsed.reason ?? ''}`);
  return parsed.value;
};

/** The release configuration document as the staging step hands it to the build: a mode-600 file. */
export function writeDocument(t, values, { text } = {}) {
  const file = join(temp(t, 'forge-employee-document-'), 'release-config.json');
  writeFileSync(file, text ?? `${JSON.stringify(values, null, 2)}\n`, { mode: 0o600 });
  return file;
}

/**
 * The document an administrator saves for these values: its two parts, a section per namespace,
 * and the keys it can carry at their paths and no other.
 */
export const documentOf = (values) => releaseDocumentOf(Object.fromEntries(Object.entries(values).filter(([key]) => RELEASE_DOCUMENT_KEYS.includes(key))));

/** A document with more leaves at their paths, declared or not: an administrator can write anything. */
export function withLeaves(text, leaves) {
  const document = JSON.parse(text);
  for (const [path, value] of Object.entries(leaves)) {
    const steps = path.split('.');
    let at = document;
    for (const step of steps.slice(0, -1)) at = at[step] ??= {};
    at[steps.at(-1)] = value;
  }
  return `${JSON.stringify(document, null, 2)}\n`;
}

/** The build configuration of a package that lists these plugin directories and nothing else: what the build reads from `deploy/build.json`, as a test states it to the build. */
export const listing = (...directories) => selectionOf({ 'common.build.desktopExtensions': directories.join(', ') });

export function expectCode(fn, code, pattern) {
  assert.throws(fn, (error) => {
    assert.equal(error instanceof PrivateBundleError || error?.name === 'EmployeePackageError', true, `expected a coded error, got ${error?.message}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    if (pattern !== undefined) assert.match(error.message, pattern);
    return true;
  });
}

/**
 * What `fn` refused with. The parser of the document states its refusals as errors that carry a
 * code and no class of their own, so a test that must read the message takes the error itself.
 */
export function refusalOf(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return assert.fail('expected a refusal');
}

/** Every file under `directory`, relative to it with forward slashes. */
export function filesUnder(directory) {
  const files = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else files.push(path.slice(directory.length + 1).split('\\').join('/'));
    }
  };
  walk(directory);
  return files.sort();
}
