import { readEnterpriseConfig } from '@heluo/forge-core-iam/enterprise-config';

/**
 * The namespaces of the profile's unified enterprise configuration file, as the base
 * publishes them (CORP-DSH-ARCH-009 §7.2).
 *
 * The file is read with the one reader the run time has, the one IAM reads its own
 * section with, so the two never disagree on what a well-formed file is. The base checks
 * nothing beyond that structure and does not consult the declaration: each namespace is
 * published as it is, and the extension it belongs to validates it with its own
 * validator. `install` is the installer's section and is not published.
 *
 * A file that cannot be trusted withholds every namespace; a profile without a file has
 * none. Either way the caller sees the status and decides what to log.
 */
export function readEnterpriseNamespaces(profileDir) {
  const read = readEnterpriseConfig(profileDir);
  if (read.status !== 'ok') return read.reason === undefined ? { status: read.status } : { status: read.status, reason: read.reason };
  return { status: 'ok', namespaces: deepFreeze({ ...read.value.config }) };
}

/** Freeze an object and everything in it. The values come from one read of the file, so nothing else holds them. */
function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
