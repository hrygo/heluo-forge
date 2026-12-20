import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { NETWORK_ZONE_RECORD_FILE } from '../packages/forge-enterprise-bundle/src/network.mjs';

import {
  fileIam, unifiedFile, options, setup, profileEnterpriseConfig, xiaoyuan, control, identityKeys, fileXiaoyuan, xiaoyuanApi,
} from './support/forge-enterprise-host-suite.mjs';

test('native Host: the Xiaoyuan plugin runs on a row that only says it is on, over the namespace the base publishes; a profile row replaces that row wholesale', options, (t) => {
  const fx = setup(t, { installed: [xiaoyuan], selected: [xiaoyuan], xiaoyuanOn: true });
  const file = join(fx.dir, profileEnterpriseConfig);
  const look = () => {
    const { before, routes } = fx.boot({ probePaths: [xiaoyuanApi, control, {
      path: xiaoyuanApi,
      label: 'intent-without-credentials',
      headers: { 'x-forge-xiaoyuan-request': '1' },
    }] });
    const status = Object.fromEntries(routes.filter(({ label }) => label === undefined).map(({ path, status }) => [path, status]));
    // The plugin's route refuses a bare GET with 403; a path nobody registered gets the Host's own answer.
    // 插件路由按 0.3.0 语义显式匿名注册，因此未授权请求仍到达处理器并得到它自己的 403。
    assert.notEqual(status[control], 403);
    return {
      ...before,
      registered: status[xiaoyuanApi] === 403,
      // 意图头之后才进入 connection.admit；真实宿主在 rc.2 上无凭据回答 401。
      intentStatus: routes.find(({ label }) => label === 'intent-without-credentials')?.status,
    };
  };
  // What the Host reports of the plugin's own activation, one line per failure.
  const failures = () => fx.output.stderr.split('\n').filter((line) => /^heluo-xiaoyuan \(/u.test(line)).join('\n');

  // The row the employee package ships says nothing but that the plugin is on. The Host
  // takes it through the plugin's schema as it is, and without the namespace there is no
  // configuration to run with: the plugin applies nothing and the Host says why.
  const missing = look();
  assert.deepEqual(Object.keys(missing.base).sort(), identityKeys, 'no file, no namespace');
  assert.deepEqual(missing.xiaoyuanRow, { enabled: true });
  assert.equal(missing.registered, false);
  // The Host prints the error by its constructor's name and its message, the plugin's own text for the code.
  assert.match(failures(), /^heluo-xiaoyuan \(@heluo\/forge-plugin-xiaoyuan\): Error: 通道配置缺失或格式不正确$/mu);

  // With the namespace in the file the base publishes it as written, and the plugin runs on it.
  writeFileSync(file, unifiedFile({ iam: fileIam, xiaoyuan: fileXiaoyuan }));
  const loaded = look();
  assert.deepEqual(Object.keys(loaded.base).sort(), [...identityKeys, 'iam', 'xiaoyuan'].sort());
  assert.deepEqual(loaded.base.xiaoyuan, fileXiaoyuan);
  assert.equal(loaded.base.network.zone, null);
  assert.deepEqual(loaded.xiaoyuanRow, { enabled: true });
  assert.equal(loaded.registered, true);
  assert.equal(loaded.intentStatus, 401, 'the intent header reaches connection.admit and is refused without credentials');
  assert.equal(failures(), '', 'no zone record yet is not a failure to activate: the plugin waits for it');
  // The installer's zone record rides on the same object as the namespace. The plugin has both
  // connections there and uses the one of the zone the installer determined.
  const zoneEntries = { dev: 'http://devops.corp.example', office: 'http://devopsbg.corp.example' };
  writeFileSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE), JSON.stringify({ schema: 1, zone: 'dev', entries: zoneEntries, detectedAt: '2026-12-08T00:00:00.000Z' }));
  const zoned = look();
  assert.deepEqual(zoned.base.network, { zone: 'dev', source: 'install', entries: zoneEntries, entry: zoneEntries.dev });
  assert.deepEqual(zoned.base.xiaoyuan, fileXiaoyuan);
  assert.deepEqual(zoned.xiaoyuanRow, { enabled: true });
  assert.equal(zoned.registered, true);
  assert.equal(failures(), '');
  rmSync(join(fx.dir, NETWORK_ZONE_RECORD_FILE));

  // A profile row replaces the plugin's row wholesale on this Host: one that spells out a
  // field has to say the plugin is on again. What it spells out is what the plugin merges
  // under the namespace; the base still publishes the file, not the row.
  const profileRow = (config) => writeFileSync(join(fx.dir, 'cordis.patch.yml'), `${fx.patch}- id: heluo-xiaoyuan\n  config:\n${config}`);
  profileRow('    enabled: true\n    botName: dev-bot\n');
  const overridden = look();
  assert.deepEqual(overridden.xiaoyuanRow, { enabled: true, botName: 'dev-bot' });
  assert.deepEqual(overridden.base.xiaoyuan, fileXiaoyuan);
  assert.equal(overridden.registered, true);
  assert.equal(failures(), '');
  // With `enabled` left out the replaced row turns the plugin off, and nothing fails.
  profileRow('    botName: dev-bot\n');
  const off = look();
  assert.deepEqual(off.xiaoyuanRow, { botName: 'dev-bot' });
  assert.equal(failures(), '');

  // A development profile has no namespace to read: its row states a connection itself, and
  // the plugin runs on that.
  rmSync(file);
  const developmentRow = '    enabled: true\n    botName: dev-bot\n'
    + '    dev:\n      apiBaseUrl: https://bind-dev.corp.example\n      brokerUrl: pulsar://broker-dev.corp.example:6650\n      pulsarNamespace: dev-ns\n';
  profileRow(developmentRow);
  const development = look();
  assert.deepEqual(Object.keys(development.base).sort(), identityKeys);
  // The row as written: the `aim/` tenant is the plugin's to add when it reads the namespace.
  assert.deepEqual(development.xiaoyuanRow, {
    enabled: true, botName: 'dev-bot', dev: { ...fileXiaoyuan.dev, pulsarNamespace: 'dev-ns' },
  });
  assert.equal(development.registered, true);
  assert.equal(failures(), '');
  // A row an older package wrote carries the default environment of that time. The Host takes
  // it through the schema as it is, the field is left unread, and the plugin runs just the same.
  profileRow(developmentRow.replace('    botName: dev-bot\n', '    botName: dev-bot\n    defaultEnvironment: DEV\n'));
  const older = look();
  assert.deepEqual(older.xiaoyuanRow, {
    enabled: true, botName: 'dev-bot', defaultEnvironment: 'DEV', dev: { ...fileXiaoyuan.dev, pulsarNamespace: 'dev-ns' },
  });
  assert.equal(older.registered, true);
  assert.equal(failures(), '');

  // The two tokens are references of the profile's credential service, named as the plugin
  // reads them. With the enterprise base installed they come from that store alone, where
  // the installer writes them: nothing is read from `$DSH_HOME/.env` here.
  const refs = ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token'];
  const none = Object.fromEntries(refs.map((ref) => [ref, false]));
  const devOnly = { xiaoyuan_dev_pulsar_token: true, xiaoyuan_office_pulsar_token: false };
  writeFileSync(join(fx.env.DSH_HOME, '.env'), 'xiaoyuan_dev_pulsar_token=replace-with-dev-token\n');
  assert.deepEqual(fx.boot({ waitForReady: true, resolveRefs: refs }).resolved, none);
  assert.deepEqual(fx.boot({ waitForReady: true, setCredentials: [['xiaoyuan_dev_pulsar_token', 'synthetic-dev-token']], resolveRefs: refs }).resolved, devOnly);
  assert.deepEqual(fx.boot({ waitForReady: true, resolveRefs: refs }).resolved, devOnly, 'what was written is there on the next start');
});

test('native Host: the default local credential service resolves the Xiaoyuan token references from $DSH_HOME/.env', options, (t) => {
  // A profile without the enterprise base keeps the Host's own credential service: a
  // development terminal supplies a reference from `$DSH_HOME/.env`, one line per reference.
  const fx = setup(t, { installedBase: false, selectedBase: false, installed: [], selected: [] });
  const refs = ['xiaoyuan_dev_pulsar_token', 'xiaoyuan_office_pulsar_token'];
  const resolved = () => fx.boot({ waitForReady: true, resolveRefs: refs }).resolved;
  assert.deepEqual(resolved(), { xiaoyuan_dev_pulsar_token: false, xiaoyuan_office_pulsar_token: false });
  writeFileSync(join(fx.env.DSH_HOME, '.env'), 'xiaoyuan_dev_pulsar_token=replace-with-dev-token\n');
  assert.deepEqual(resolved(), { xiaoyuan_dev_pulsar_token: true, xiaoyuan_office_pulsar_token: false });
});
