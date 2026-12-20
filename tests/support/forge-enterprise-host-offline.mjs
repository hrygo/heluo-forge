import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { runInit } from '../../scripts/init-enterprise-plugin.mjs';
import { dsh } from './forge-enterprise-host-suite.mjs';

export function materializeDelivery(fixture, name, suite = false, destination) {
  const { tarball, manifest } = fixture.bundles[name];
  const directory = destination ?? dirname(tarball);
  const content = readFileSync(tarball);
  if (destination !== undefined) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, basename(tarball)), content);
  }
  writeFileSync(join(directory, suite ? 'bundle-manifest.json' : 'private-release.json'), JSON.stringify({
    schema: 'heluo-private-release/1', entry: { name: manifest.name, version: manifest.version },
    config: { secretEmbedded: false },
    tarball: { name: basename(tarball), bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') },
  }));
  return directory;
}

export function runEmployeeInit(fixture, release, ...flags) {
  return runInit({ argv: ['--release', release, '--profile', fixture.profile, '--dsh', dsh, '--json', ...flags], env: fixture.env, home: fixture.env.HOME });
}
