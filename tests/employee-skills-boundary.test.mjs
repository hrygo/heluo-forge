import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ENTERPRISE_CONFIG } from '../services/forge-desktop/enterprise-config.mjs';
import {
  DECLARED_RELEASE_KEYS,
  RELEASE_DOCUMENT_KEYS,
  RELEASE_TOKEN_SECRET,
  credentialRefOf,
  releaseConfigFromJsonText,
} from '../scripts/lib/release-config.mjs';
import { readReleaseConfiguration, skillsManagerConfigOf } from '../scripts/build-employee-package.mjs';
import { SKILLS_MANAGER, SKILLS_MANAGER_LISTED, SKILLS_MANAGER_SECRETS, VALUES, recordOf, selectionOf, withoutZoneMechanism } from './support/employee-package-fixture.mjs';

const NETWORK_ZONES = {
  'common.networkZones.dev': 'http://devops-dev.corp.example',
  'common.networkZones.office': 'http://devops-oa.corp.example',
};

test('Skill Manager release config keys are declared under plugin.skills-manager with secrets by network', () => {
  const keys = Object.keys(ENTERPRISE_CONFIG.skillsManager.keys);
  assert.deepEqual(keys, [
    'dev.serverUrl', 'dev.namespaceId', 'dev.secrets.username', 'dev.secrets.password',
    'office.serverUrl', 'office.namespaceId', 'office.secrets.username', 'office.secrets.password',
  ]);
  for (const field of keys) {
    const path = `plugin.skills-manager.${field}`;
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(path), true, path);
    const entry = DECLARED_RELEASE_KEYS.find((item) => item.path === path);
    assert.ok(entry);
    if (SKILLS_MANAGER_SECRETS.includes(path)) {
      assert.equal(entry.sensitivity, 'secret');
      assert.equal(entry.ref, credentialRefOf('skillsManager', field.replace('secrets.', '')));
    } else {
      assert.equal(entry.sensitivity, 'private');
    }
  }
  assert.equal(RELEASE_DOCUMENT_KEYS.includes(RELEASE_TOKEN_SECRET), false);
});

test('legacy plugin.nacos keys are removed and refused by the release configuration parser', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release-bundle.yml', import.meta.url), 'utf8');
  assert.equal(workflow.includes('plugin.nacos'), false);
  for (const field of ['serverUrl', 'namespaceId', 'username', 'password', 'timeoutMs']) {
    const path = `plugin.nacos.${field}`;
    assert.equal(RELEASE_DOCUMENT_KEYS.includes(path), false, path);
    const text = JSON.stringify({ plugin: { iam: { clientId: VALUES['plugin.iam.clientId'] }, nacos: { [field]: 'synthetic' } } });
    assert.throws(() => releaseConfigFromJsonText(text), (error) => {
      assert.equal(error.code, 'CONFIG_UNKNOWN_KEY');
      assert.ok(error.message.includes('plugin.nacos'));
      assert.equal(error.message.includes('synthetic'), false);
      return true;
    });
  }
});

test('skillsManagerConfigOf permits empty configuration when listed, enforces completeness when started, and scopes unlisted or out-of-zone keys', () => {
  assert.equal(skillsManagerConfigOf({}, { listed: true }), null);
  assert.equal(skillsManagerConfigOf({}, { listed: false }), null);
  assert.equal(skillsManagerConfigOf({ ...SKILLS_MANAGER }, { listed: false }), null);

  const partial = { ...SKILLS_MANAGER };
  delete partial['plugin.skills-manager.office.secrets.password'];
  assert.throws(
    () => skillsManagerConfigOf(partial, { listed: true }),
    (error) => error.code === 'CONFIG_INVALID'
      && error.message.includes('deploy/build.json: build.desktopExtensions lists forge-plugin-skills-manager')
      && error.message.includes('plugin.skills-manager.office.secrets.password'),
  );

  assert.deepEqual(
    skillsManagerConfigOf({ ...NETWORK_ZONES, ...SKILLS_MANAGER }, { listed: true, networks: ['office'] }),
    {
      office: {
        serverUrl: SKILLS_MANAGER['plugin.skills-manager.office.serverUrl'],
        namespaceId: SKILLS_MANAGER['plugin.skills-manager.office.namespaceId'],
      },
    },
  );

  const unlisted = readReleaseConfiguration({ document: recordOf({ ...VALUES, ...SKILLS_MANAGER }), buildConfig: {} });
  assert.equal(unlisted.skillsManager, null);
  assert.deepEqual(unlisted.undelivered, Object.keys(SKILLS_MANAGER));

  // The fixture states the zone entries; the refusal is judged on a configuration without them.
  assert.throws(
    () => readReleaseConfiguration({
      document: recordOf({ ...withoutZoneMechanism(VALUES), ...SKILLS_MANAGER }),
      buildConfig: selectionOf(SKILLS_MANAGER_LISTED),
    }),
    (error) => error.code === 'CONFIG_INVALID' && error.message.includes('common.networkZones'),
  );

  assert.throws(
    () => skillsManagerConfigOf({ ...SKILLS_MANAGER, 'plugin.skills-manager.dev.serverUrl': 'http:nacos.corp.example:8848' }, { listed: true }),
    (error) => error.code === 'CONFIG_INVALID',
  );

  const officeOnly = readReleaseConfiguration({
    document: recordOf({ ...VALUES, ...NETWORK_ZONES, ...SKILLS_MANAGER }),
    buildConfig: selectionOf({ ...SKILLS_MANAGER_LISTED, 'common.build.extensionZones.forge-plugin-skills-manager': 'office' }),
  });
  assert.deepEqual(officeOnly.undelivered, Object.keys(SKILLS_MANAGER).filter((key) => key.startsWith('plugin.skills-manager.dev.')));
  assert.deepEqual(officeOnly.skillsManager, {
    office: {
      serverUrl: SKILLS_MANAGER['plugin.skills-manager.office.serverUrl'],
      namespaceId: SKILLS_MANAGER['plugin.skills-manager.office.namespaceId'],
    },
  });

  const parsed = skillsManagerConfigOf(SKILLS_MANAGER, { listed: true });
  assert.deepEqual(parsed, {
    dev: {
      serverUrl: SKILLS_MANAGER['plugin.skills-manager.dev.serverUrl'],
      namespaceId: SKILLS_MANAGER['plugin.skills-manager.dev.namespaceId'],
    },
    office: {
      serverUrl: SKILLS_MANAGER['plugin.skills-manager.office.serverUrl'],
      namespaceId: SKILLS_MANAGER['plugin.skills-manager.office.namespaceId'],
    },
  });
});
