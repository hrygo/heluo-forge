import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildBundle } from '../../scripts/build-enterprise-bundle.mjs';

export const HOST_TEST_BUNDLE_CONSUMERS = Object.freeze([
  'forge-engineering-bundle',
  'forge-plugin-devops',
  'forge-plugin-gitee',
  'forge-plugin-devops-workbench',
  'forge-plugin-skills-manager',
  'forge-plugin-experts',
]);

const legacyEntries = Object.freeze({
  'older-enterprise': 'forge-enterprise-bundle',
  'older-engineering': 'forge-engineering-bundle',
  'older-devops': 'forge-plugin-devops',
  'older-gitee': 'forge-plugin-gitee',
});

export const HOST_TEST_BUNDLE_KEYS = Object.freeze([
  ...HOST_TEST_BUNDLE_CONSUMERS,
  'forge-enterprise-bundle',
  'forge-plugin-xiaoyuan',
  ...Object.keys(legacyEntries),
]);

export function buildHostTestBundles(destination) {
  mkdirSync(destination, { recursive: true });
  return Object.fromEntries(HOST_TEST_BUNDLE_KEYS.map((name) => {
    const entry = legacyEntries[name] ?? name;
    const built = buildBundle({
      entry: `@heluo/${entry}`,
      destination: join(destination, name),
      ...(legacyEntries[name] === undefined ? {} : { version: '0.0.9' }),
    });
    return [name, { tarball: built.tarball, manifest: built.manifest }];
  }));
}

export function writeHostTestBundles(destination) {
  const bundles = buildHostTestBundles(destination);
  writeFileSync(join(destination, 'manifest.json'), `${JSON.stringify(bundles, null, 2)}\n`);
  return bundles;
}

export function readHostTestBundles(destination) {
  return JSON.parse(readFileSync(join(destination, 'manifest.json'), 'utf8'));
}
