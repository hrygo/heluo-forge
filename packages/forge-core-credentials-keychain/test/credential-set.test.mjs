import assert from 'node:assert/strict';
import { readFile, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import test from 'node:test';
import { apply, openCredentialReader, setCredential } from '../src/index.mjs';
import { outsideRepositoryTmpAsync } from './support/tmp.mjs';

const REF = 'xiaoyuan_dev_pulsar_token';
const namespace = { service: 'forge-fixture', accountPrefix: 'employee' };

function context() {
  const provided = new Map();
  return {
    provided,
    get(name) { return provided.get(name); },
    provide(name, value) { provided.set(name, value); return () => provided.delete(name); },
    effect(callback) { return callback(); },
  };
}

test('setCredential stores one reference where the plugin and the reader find it', async (t) => {
  const root = await outsideRepositoryTmpAsync('heluo-credential-set-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'data');
  const options = { directory, ...namespace };
  assert.deepEqual(await setCredential(REF, 'synthetic-token', options), { changed: true });
  // The stored envelope is what tells a write from a read: `--if-unchanged` leaves it
  // alone for the same value and replaces it for another; without the flag it always writes.
  const envelope = async () => {
    const reader = new DatabaseSync(join(directory, 'credentials.sqlite'));
    try { return reader.prepare('SELECT envelope FROM secret').all().map(({ envelope }) => envelope); }
    finally { reader.close(); }
  };
  const stored = await envelope();
  assert.equal(stored.length, 1);
  assert.doesNotMatch(readFileSync(join(directory, 'credentials.sqlite')).toString('latin1'), /synthetic-token/u, 'the value is not stored in plaintext');
  assert.deepEqual(await setCredential(REF, 'synthetic-token', { ...options, preserveIfUnchanged: true }), { changed: false });
  assert.deepEqual(await envelope(), stored);
  assert.deepEqual(await setCredential(REF, 'synthetic-replacement', { ...options, preserveIfUnchanged: true }), { changed: true });
  assert.notDeepEqual(await envelope(), stored);
  assert.deepEqual(await setCredential(REF, 'synthetic-replacement', options), { changed: true });
  // A reference of its own: the second one is stored beside the first.
  assert.deepEqual(await setCredential('xiaoyuan_office_pulsar_token', 'synthetic-other', options), { changed: true });
  assert.equal((await envelope()).length, 2);

  // What the administrator provisioned is what a plugin reads through `ctx.credentials`,
  // and what the read-only reader resolves.
  const ctx = context();
  const dispose = apply(ctx, { storeDirectory: directory, ...namespace });
  t.after(() => dispose());
  const credentials = ctx.provided.get('credentials');
  assert.deepEqual(await credentials.resolve(REF), { value: 'synthetic-replacement', source: 'file' });
  assert.deepEqual(await credentials.resolve('xiaoyuan_office_pulsar_token'), { value: 'synthetic-other', source: 'file' });
  await dispose();
  const reader = await openCredentialReader(options);
  t.after(() => reader.close());
  assert.equal((await reader.resolve(REF))?.value, 'synthetic-replacement');
});

test('setCredential refuses what the store could not read back before it opens a store', async (t) => {
  const root = await outsideRepositoryTmpAsync('heluo-credential-set-invalid-');
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'data');
  for (const [ref, value, code] of [
    ['2fa', 'synthetic-token', 'KEYCHAIN_REF_INVALID'],
    ['has-dash', 'synthetic-token', 'KEYCHAIN_REF_INVALID'],
    ['', 'synthetic-token', 'KEYCHAIN_REF_INVALID'],
    ['valid_ref', '', 'CRED_STORE_INVALID'],
    ['valid_ref', undefined, 'CRED_STORE_INVALID'],
  ]) {
    await assert.rejects(setCredential(ref, value, { directory, ...namespace }), { code });
  }
  await assert.rejects(readFile(join(directory, 'credentials.sqlite')), { code: 'ENOENT' });
});
