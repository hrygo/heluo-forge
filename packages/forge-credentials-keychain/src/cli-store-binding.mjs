import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { createKeyPaths } from './key-paths.mjs';

export function directoryIdentity(path) {
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory() || info.ino === 0n) return null;
  return `${BigInt.asUintN(64, info.dev)}:${BigInt.asUintN(64, info.ino)}`;
}

function seal(path) {
  const physicalPath = realpathSync.native(path);
  const identity = directoryIdentity(path);
  if (identity === null || directoryIdentity(physicalPath) !== identity) {
    throw new Error('the credential directory cannot be bound');
  }
  return { path: physicalPath, identity };
}

/** Reserve directory identities before the managed Host opens its store. SQLite and keys remain lazy. */
export function prepareCliStore(directory) {
  const paths = createKeyPaths(directory);
  const keyring = paths.inspect();
  mkdirSync(paths.directory, { recursive: true, mode: 0o700 });
  if (keyring === undefined) paths.prepareNew();
  const dataDirectory = seal(paths.directory);
  const keyDirectory = seal(paths.keyDirectory);
  return { dataDirectory, keyDirectory };
}

export function matchesCliStore({ directory, dataDirectory, keyDirectory }) {
  const matches = (path, proof) => typeof proof?.path === 'string' && isAbsolute(proof.path)
    && typeof proof.identity === 'string' && /^\d+:\d+$/u.test(proof.identity)
    && directoryIdentity(path) === proof.identity && directoryIdentity(proof.path) === proof.identity;
  try {
    return typeof directory === 'string' && isAbsolute(directory) && matches(directory, dataDirectory)
      && matches(`${directory}.keys`, keyDirectory) && matches(`${dataDirectory.path}.keys`, keyDirectory);
  } catch {
    return false; // Missing or inaccessible directories cannot preserve the binding.
  }
}
