import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  DEFAULT_PREFERENCES,
  PREFERENCES_SCHEMA,
  ZOOM_MAX,
  ZOOM_MIN,
  createPreferencesStore,
  isValidZoomFactor,
  parsePreferences,
} from '../src/preferences.mjs';

function temporary(t) {
  const directory = mkdtempSync(join(tmpdir(), 'heluo-preferences-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('defaults: zoom 100%, login item on, global hotkey off, schema 1', () => {
  assert.deepEqual(DEFAULT_PREFERENCES, {
    schema: PREFERENCES_SCHEMA,
    zoomFactor: 1,
    openAtLogin: true,
    globalHotkeyEnabled: false,
  });
  assert.equal(isValidZoomFactor(ZOOM_MIN), true);
  assert.equal(isValidZoomFactor(ZOOM_MAX), true);
  assert.equal(isValidZoomFactor(ZOOM_MIN - 0.1), false);
  assert.equal(isValidZoomFactor(ZOOM_MAX + 0.1), false);
  assert.equal(isValidZoomFactor('1'), false);
});

test('a complete current record is accepted and anything malformed falls back', () => {
  assert.deepEqual(
    parsePreferences(JSON.stringify({ schema: 1, zoomFactor: 1.2, openAtLogin: false, globalHotkeyEnabled: true })),
    { schema: 1, zoomFactor: 1.2, openAtLogin: false, globalHotkeyEnabled: true },
  );
  for (const text of [
    'not json',
    'null',
    '[]',
    JSON.stringify({ schema: 2, zoomFactor: 1, openAtLogin: true, globalHotkeyEnabled: false }),
    JSON.stringify({ schema: 1, zoomFactor: 1, openAtLogin: true }),
    JSON.stringify({ schema: 1, zoomFactor: 1.6, openAtLogin: true, globalHotkeyEnabled: false }),
    JSON.stringify({ schema: 1, zoomFactor: 0.75, openAtLogin: true, globalHotkeyEnabled: false }),
    JSON.stringify({ schema: 1, zoomFactor: 1, openAtLogin: 'yes', globalHotkeyEnabled: false }),
    JSON.stringify({ schema: 1, zoomFactor: 1, openAtLogin: true, globalHotkeyEnabled: 1 }),
  ]) {
    assert.equal(parsePreferences(text), null, text);
  }
});

test('store round-trips atomically with 0600 permissions', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'nested', 'preferences.json');
  const errors = [];
  const store = createPreferencesStore({ path, onError: (code) => errors.push(code) });
  assert.deepEqual(store.load(), DEFAULT_PREFERENCES);
  assert.deepEqual(errors, []);

  const saved = { schema: 1, zoomFactor: 1.3, openAtLogin: false, globalHotkeyEnabled: true };
  assert.equal(store.save(saved), true);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), saved);
  assert.deepEqual(store.load(), saved);
  assert.deepEqual(errors, []);
  // No temporary file is left behind after the rename.
  assert.deepEqual(existsSync(`${path}.tmp`), false);
});

test('corrupt or unreadable preferences report a controlled code and fall back', (t) => {
  const directory = temporary(t);
  const path = join(directory, 'preferences.json');
  const errors = [];
  const store = createPreferencesStore({ path, onError: (code) => errors.push(code) });
  writeFileSync(path, '{"schema":1,"zoomFactor":');
  assert.deepEqual(store.load(), DEFAULT_PREFERENCES);
  assert.deepEqual(errors, ['PREFERENCES_INVALID']);

  // A directory at the preferences path cannot be read as a file.
  const directoryPath = join(directory, 'preferences-dir');
  mkdirSync(directoryPath);
  const secondErrors = [];
  const second = createPreferencesStore({ path: directoryPath, onError: (code) => secondErrors.push(code) });
  assert.deepEqual(second.load(), DEFAULT_PREFERENCES);
  assert.deepEqual(secondErrors, ['PREFERENCES_UNREADABLE']);
});

test('save rejects invalid records or an unwritable path with a controlled error', (t) => {
  const directory = temporary(t);
  const errors = [];
  const store = createPreferencesStore({ path: directory, onError: (code) => errors.push(code) });
  assert.equal(store.save({ schema: 1, zoomFactor: 2, openAtLogin: true, globalHotkeyEnabled: false }), false);
  assert.deepEqual(errors, ['PREFERENCES_INVALID']);
  // A directory in place of the file makes the atomic rename fail.
  assert.equal(store.save({ schema: 1, zoomFactor: 1.2, openAtLogin: true, globalHotkeyEnabled: false }), false);
  assert.deepEqual(errors, ['PREFERENCES_INVALID', 'PREFERENCES_UNWRITABLE']);
});
