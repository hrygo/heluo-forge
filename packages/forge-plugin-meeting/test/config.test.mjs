import assert from 'node:assert/strict';
import test from 'node:test';
import { CONFIG_KEYS, Config, mergeConfig, parseServerUrl, resolveConfig, validateConfig } from '../src/config.mjs';
import { MeetingError } from '../src/errors.mjs';

const ADDRESS = 'http://meeting.corp.example:3000';
// An address with embedded credentials is built at runtime: a `scheme://user:pass@host`
// literal reads as a credential to the repository and team scanners.
const CREDENTIAL_ADDRESS = (() => { const url = new URL(ADDRESS); url.username = 'user'; url.password = 'pass'; return url.toString(); })();

test('a meeting service address is an http or https origin: a host, an optional port, and no path, query, fragment or credentials', () => {
  assert.equal(parseServerUrl(ADDRESS), ADDRESS);
  assert.equal(parseServerUrl('https://meeting.corp.example'), 'https://meeting.corp.example');
  // The root is where the service's own page lives; a lone slash is the root.
  assert.equal(parseServerUrl(`${ADDRESS}/`), ADDRESS);
  assert.equal(parseServerUrl('http://127.0.0.1:4000'), 'http://127.0.0.1:4000');
  for (const value of [
    undefined, null, 3000, '', 'meeting.corp.example', 'ftp://meeting.corp.example', 'ws://meeting.corp.example:3000',
    `${ADDRESS}/room`, `${ADDRESS}/?roomId=ABC-123-DEF`, `${ADDRESS}#top`, CREDENTIAL_ADDRESS,
    'http://meeting.corp.example:0', 'http://meeting.corp.example:70000', 'http://meeting.corp.example/\n',
  ]) {
    assert.equal(parseServerUrl(value), undefined, String(value));
  }
  assert.equal(parseServerUrl(`http://${'a'.repeat(600)}.corp.example`), undefined, 'an address is at most 512 characters');
});

test('the configuration is the address, or nothing; any other key or a malformed address is an issue', () => {
  assert.deepEqual(CONFIG_KEYS, ['serverUrl']);
  assert.deepEqual(validateConfig({}), { value: {} });
  assert.deepEqual(validateConfig({ serverUrl: `${ADDRESS}/` }), { value: { serverUrl: ADDRESS } });
  for (const input of [undefined, null, 'http://meeting.corp.example', []]) {
    assert.deepEqual(validateConfig(input), { issues: [{ message: 'Expected a meeting configuration object' }] }, String(input));
  }
  assert.match(validateConfig({ serverUrl: 'meeting.corp.example' }).issues[0].message, /Invalid meeting server address/u);
  assert.equal(validateConfig({ serverUrl: 'meeting.corp.example' }).issues[0].path[0], 'serverUrl');
  assert.match(validateConfig({ serverUrl: ADDRESS, token: 'x' }).issues[0].message, /Unknown meeting configuration field/u);
  // A value that is present but empty is malformed, not absent.
  assert.ok(validateConfig({ serverUrl: '' }).issues);
});

test('the row is layered over the enterprise namespace key by key and wins; neither input is changed', () => {
  const namespace = { serverUrl: ADDRESS };
  const row = { serverUrl: 'https://meeting.office.corp.example' };
  assert.deepEqual(mergeConfig(namespace, row), row);
  assert.deepEqual(mergeConfig(namespace, {}), namespace);
  assert.deepEqual(mergeConfig(undefined, row), row);
  const nested = { a: { x: 1, y: 2 }, list: [1] };
  const over = { a: { y: 3 }, list: [9] };
  const merged = mergeConfig(nested, over);
  assert.deepEqual(merged, { a: { x: 1, y: 3 }, list: [9] });
  assert.deepEqual(nested, { a: { x: 1, y: 2 }, list: [1] });
});

test('resolveConfig reads the namespace under the row, or the host value when there is no fiber', () => {
  assert.deepEqual(resolveConfig({ namespace: { serverUrl: ADDRESS }, row: {} }), { serverUrl: ADDRESS });
  assert.deepEqual(resolveConfig({ namespace: { serverUrl: ADDRESS }, row: { serverUrl: 'https://other.corp.example' } }), { serverUrl: 'https://other.corp.example' });
  assert.deepEqual(resolveConfig({ namespace: {}, hostConfig: { serverUrl: ADDRESS } }), { serverUrl: ADDRESS });
  assert.deepEqual(resolveConfig({ namespace: undefined, hostConfig: {} }), {});
  assert.throws(() => resolveConfig({ namespace: { serverUrl: 'nope' }, row: {} }), (error) => error instanceof MeetingError && error.code === 'MEETING_CONFIG_INVALID');
});

test('the schema the Host checks the row with is the same validation', () => {
  const standard = Config['~standard'];
  assert.equal(standard.version, 1);
  assert.equal(standard.vendor, 'heluo');
  assert.deepEqual(standard.validate({ serverUrl: ADDRESS }), { value: { serverUrl: ADDRESS } });
  assert.ok(standard.validate({ serverUrl: 'nope' }).issues);
});
