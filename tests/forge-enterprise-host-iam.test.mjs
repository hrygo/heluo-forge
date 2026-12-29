import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { NETWORK_ZONE_RECORD_FILE } from '../packages/forge-enterprise-bundle/src/network.mjs';

import {
  fileIam, fileDesktop, unifiedFile, options, setup, namedRow, profileEnterpriseConfig, observe, identityKeys,
} from './support/forge-enterprise-host-suite.mjs';

test('native Host: IAM runs with the unified file when its row names it, refuses without it, and a profile row that names it again overrides field by field', options, (t) => {
  const fx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  const file = join(fx.dir, profileEnterpriseConfig);
  const write = (text) => writeFileSync(file, text);
  // A row of the profile's own patch layer, above the base's.
  const profileRow = (config) => writeFileSync(join(fx.dir, 'cordis.patch.yml'), `${fx.patch}- id: heluo-iam\n  config:\n${config}`);

  // The row names the file, so the file is required. Without it IAM refuses to load, and the
  // base, which waits for IAM, publishes nothing: no silent fall-back to the public defaults.
  const missing = observe(fx);
  assert.equal(missing.base, null);
  assert.deepEqual(missing.clients, []);
  assert.deepEqual(missing.iamRow, { configFrom: 'unified-file' });
  // The Host reports the failure by the error's message alone; the message names the file and the repair.
  assert.match(fx.output.stderr, /heluo-iam \(@heluo\/forge-core-iam\): IamError: IAM configuration is invalid: config: this profile carries no \.heluo-enterprise-config\.json; rerun the employee installer/u);
  assert.match(fx.output.stderr, /heluo-enterprise-base \(@heluo\/forge-enterprise-bundle\): pending \(waiting for service: iam\)/u, 'the base waits for IAM and publishes nothing');

  // With the file, IAM runs with its section and the base publishes every namespace as written.
  write(unifiedFile({ iam: fileIam, desktop: fileDesktop }));
  const loaded = observe(fx);
  assert.equal(loaded.base?.contractVersion, 1);
  assert.deepEqual(Object.keys(loaded.base).sort(), [...identityKeys, 'desktop', 'iam'].sort());
  assert.deepEqual(loaded.base.iam, fileIam);
  assert.deepEqual(loaded.base.desktop, fileDesktop);
  assert.equal(loaded.registered(fileIam.redirectPath), true, 'the callback route sits where the file puts it');
  assert.equal(loaded.registered('/iam/callback'), false, "the schema's default does not reach it");

  // A profile row replaces the row's configuration wholesale on this Host. One that names the
  // file again overrides field by field, and what it spells out wins.
  profileRow('    configFrom: unified-file\n    redirectPath: /enterprise/callback\n');
  const overridden = observe(fx);
  assert.deepEqual(overridden.iamRow, { configFrom: 'unified-file', redirectPath: '/enterprise/callback' });
  assert.equal(overridden.registered('/enterprise/callback'), true);
  assert.equal(overridden.registered(fileIam.redirectPath), false);
  assert.deepEqual(overridden.base.iam, fileIam, 'the base publishes the file, not the row');
  // One that leaves the marker out turns the row back into the only source there is.
  profileRow('    redirectPath: /own/callback\n');
  const rowOnly = observe(fx);
  assert.deepEqual(rowOnly.iamRow, { redirectPath: '/own/callback' });
  assert.equal(rowOnly.registered('/own/callback'), true);
  assert.equal(rowOnly.registered(fileIam.redirectPath), false);
  assert.deepEqual(rowOnly.base.iam, fileIam, 'what the base publishes still follows the file');
  writeFileSync(join(fx.dir, 'cordis.patch.yml'), fx.patch);

  // A file IAM cannot run with refuses for the same reason as a missing one.
  for (const [text, of, reason] of [
    ['{not json', 'not well-formed', `config: this profile's ${profileEnterpriseConfig} cannot be trusted (invalid); rerun the employee installer`],
    [unifiedFile({ desktop: fileDesktop }), 'without an iam section', `config: ${profileEnterpriseConfig} carries no iam section; rerun the employee installer`],
    [unifiedFile({ iam: { ...fileIam, authMode: 'confidential' } }), 'whose iam section does not validate', 'authMode: confidential authentication requires an explicit method and reference'],
    [unifiedFile({ iam: { ...fileIam, scopes: ['profile'] } }), 'whose iam section does not validate', 'scopes: scopes must include openid'],
    [unifiedFile({ iam: { ...fileIam, redirectPath: 'callback' } }), 'whose iam section does not validate', 'redirectPath: redirectPath must start with /'],
  ]) {
    write(text);
    const refused = observe(fx);
    assert.equal(refused.base, null, `a file ${of}`);
    assert.deepEqual(refused.clients, [], `a file ${of}`);
    // The reason reaches the console, carried by the message the Host reports.
    assert.ok(fx.output.stderr.includes(`IamError: IAM configuration is invalid: ${reason}`), `a file ${of}: ${fx.output.stderr}`);
  }
});

test('native Host: IAM and the base use the same installer zone before and after a switch', options, (t) => {
  const fx = setup(t, { installed: [], selected: [], basePatch: namedRow });
  const entries = { dev: 'https://dev-dop.corp.example', office: 'https://office-dop.corp.example' };
  const iam = {
    ...fileIam, defaultProvider: 'enterprise',
    dev: { managedModels: { baseURL: 'https://dev-api.corp.example/v1' }, gatewayConsoleUrl: 'https://dev.corp.example/keys' },
    office: { managedModels: { baseURL: 'https://office-api.corp.example/v1' }, gatewayConsoleUrl: 'https://office.corp.example/keys' },
  };
  writeFileSync(join(fx.dir, profileEnterpriseConfig), unifiedFile({ iam }, { networkZones: entries }));
  const missing = fx.boot({ observeGateway: true });
  assert.equal(missing.before.base, null);
  assert.equal(missing.gateway, null);
  for (const zone of ['dev', 'office']) {
    writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone, entries, detectedAt: '2026-12-24T00:00:00Z' }));
    const { before, gateway } = fx.boot({ observeGateway: true });
    assert.equal(before.base.network.zone, zone);
    assert.deepEqual(gateway, { baseURL: iam[zone].managedModels.baseURL, consoleUrl: iam[zone].gatewayConsoleUrl });
  }
  // An editor changes only the office gateway and saves the profile with a BOM.
  iam.office.managedModels.baseURL = 'https://new-office.corp.example/v1';
  const edited = '\uFEFF' + unifiedFile({ iam }, { networkZones: entries }).replaceAll('\n', '\r\n');
  for (const encoding of ['utf8', 'utf16le']) {
    writeFileSync(join(fx.dir, profileEnterpriseConfig), edited, encoding);
    const { before, gateway } = fx.boot({ observeGateway: true });
    assert.deepEqual(before.base?.iam, iam);
    assert.deepEqual(gateway, { baseURL: iam.office.managedModels.baseURL, consoleUrl: iam.office.gatewayConsoleUrl });
  }
});

test('native Host: a row that does not name the file leaves IAM on its row, and the base publishes the file as it is, or nothing from one it cannot trust', options, (t) => {
  const fx = setup(t);
  const file = join(fx.dir, profileEnterpriseConfig);
  const write = (text) => writeFileSync(file, text);

  // The public edition's row carries no marker: IAM never reads the file, however it is configured.
  write(unifiedFile({ iam: fileIam, desktop: fileDesktop }));
  const row = observe(fx);
  assert.equal(row.base?.contractVersion, 1);
  assert.deepEqual(Object.keys(row.base).sort(), [...identityKeys, 'desktop', 'iam'].sort());
  assert.deepEqual(row.base.iam, fileIam);
  assert.deepEqual(row.base.desktop, fileDesktop);
  assert.equal(row.registered('/iam/callback'), true, "IAM runs on its row's defaults");
  assert.equal(row.registered(fileIam.redirectPath), false);

  assert.doesNotMatch(fx.output.stderr, /ENTERPRISE_CONFIG_INVALID/u, 'a file the base can trust is not reported');

  // The installer's section is not a namespace and is never published.
  write(unifiedFile({ iam: fileIam }, { networkZones: { dev: 'http://devops.corp.example' } }));
  const withInstall = observe(fx);
  assert.deepEqual(Object.keys(withInstall.base).sort(), [...identityKeys, 'iam'].sort());

  // A file that cannot be trusted withholds every namespace; the identity fields and the
  // network zone stay, and the base says so on the console: the Host prints no plugin log
  // record while it starts.
  for (const [text, reason] of [
    ['{not json', 'invalid'],
    [JSON.stringify({ schema: 'heluo-enterprise-config/2', config: { iam: fileIam } }), 'schema'],
    [unifiedFile({ iam: 'not a namespace' }), 'invalid'],
    [unifiedFile({ Desktop: fileDesktop }), 'namespace'],
  ]) {
    write(text);
    const untrusted = observe(fx);
    assert.equal(untrusted.base?.contractVersion, 1, text.slice(0, 50));
    assert.deepEqual(Object.keys(untrusted.base).sort(), identityKeys, text.slice(0, 50));
    // (The bare callback the route probe sends is refused and reported by IAM on the same console.)
    assert.ok(fx.output.stderr.includes(`forge-enterprise-base: ENTERPRISE_CONFIG_INVALID: ${profileEnterpriseConfig} in the profile is not well-formed (${reason}); no namespace is published`), `${text.slice(0, 50)}: ${fx.output.stderr}`);
  }
  rmSync(file);
  assert.deepEqual(Object.keys(observe(fx).base).sort(), identityKeys);
  assert.doesNotMatch(fx.output.stderr, /ENTERPRISE_CONFIG_INVALID/u);
});
