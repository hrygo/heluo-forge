// The interface is tested through what ships: the bundle, handed to the Host's
// module loader the way the Host hands it over, in a page that has nothing but
// the loader and React. The framework the interface is written on is inside
// the bundle, as it is on a user's machine.
import * as React from 'react';
import { readFileSync } from 'node:fs';

const bundle = readFileSync(new URL('../../lib/client.js', import.meta.url), 'utf8');

export function loadClient() {
  let definition = null;
  const previous = globalThis.window;
  globalThis.window = { __ModuleLoader__: { load(value) { definition = value; } } };
  try {
    new Function('window', bundle)(globalThis.window);
  } finally {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  }
  if (!definition) throw new Error('the bundle does not register itself with the module loader');
  const required = [];
  const exported = definition.factory((id) => {
    required.push(id);
    if (id === 'react') return React;
    throw new Error(`Unexpected client require: ${id}`);
  });
  return { exported, required };
}
