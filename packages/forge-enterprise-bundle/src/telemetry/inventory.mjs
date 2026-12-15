import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { privateId } from './collector.mjs';
import { validData } from './schema.mjs';

async function plugins(ctx, manifest, key) {
  const profile = JSON.parse(await readFile(manifest, 'utf8'));
  const selected = new Set(profile.dsh?.profile?.bundles ?? []);
  const entries = Array.from(ctx.loader?.entries?.() ?? [], entry => entry.options);
  const names = new Set(Object.keys(profile.dependencies ?? {}));
  const members = new Set();
  if (selected.has('@heluo/forge-engineering-bundle')) {
    for (const name of ['@heluo/forge-plugin-devops', '@heluo/forge-plugin-gitee']) {
      if (Object.hasOwn(profile.optionalDependencies ?? {}, name)) { names.add(name); members.add(name); }
    }
  }
  const list = [];
  for (const name of names) {
    if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u.test(name)) continue;
    const path = join(ctx.profileContext.dir, 'node_modules', name, 'package.json');
    const pkg = JSON.parse(await readFile(path, 'utf8'));
    if (pkg.name !== name) continue;
    const match = entries.filter(row => row?.name === name);
    const enabled = match.length ? match.some(row => row.disabled !== true) : selected.has(name) ? true : undefined;
    list.push({
      asset_id: privateId(key, 'plugin', name), scope: 'profile',
      source: members.has(name) ? 'suite' : selected.has(name) ? 'bundle' : 'unknown',
      ...(/^\d+\.\d+\.\d+(?:-(?:rc|corp)\.\d+)?$/u.test(pkg.version) ? { version: pkg.version } : {}),
      ...(enabled === undefined ? {} : { enabled }),
    });
  }
  return list;
}

// Only the skills manager knows the registered roots and the installation ledger.
// It provides a lazy read port; an absent provider is not an empty inventory.
export function inventory(ctx, { key, currentUser, submit, readSkills, now = Date.now, warn }) {
  const file = join(ctx.profileContext.dir, 'package.json');
  let last, busy = false, dirty = true, closed = false;
  const hashes = new Map();
  function snapshot(owner, day, asset_type, entries) {
    if (closed || owner !== currentUser() || entries.length > 4999) return;
    const snapshot_id = randomUUID();
    const rows = entries.map(item => ({ asset_type, snapshot_id, ...item }));
    rows.push({ asset_type, snapshot_id, asset_count: entries.length });
    if (!rows.every(row => validData('inventory', row))) return;
    const digest = createHash('sha256').update(JSON.stringify([owner, day, entries])).digest('hex');
    if (hashes.get(asset_type) === digest) return;
    submit(rows.map(data => ({ event_type: 'inventory', data, user_id: owner })), digest);
    hashes.set(asset_type, digest);
  }
  async function poll() {
    const owner = currentUser();
    if (!owner || closed || busy) return;
    busy = true;
    try {
      const day = new Date(now()).toISOString().slice(0, 10);
      const stamp = JSON.stringify([owner, day, (await stat(file)).mtimeMs]);
      if (!dirty && stamp === last) return;
      dirty = false;
      snapshot(owner, day, 'plugin', await plugins(ctx, file, key));
      const reader = readSkills();
      if (reader && owner === currentUser() && !closed) {
        const rows = await reader();
        if (reader === readSkills()) snapshot(owner, day, 'skill', rows.map(({ name, ...row }) => ({
          asset_id: privateId(key, 'skill', name), scope: row.scope, source: row.source, enabled: row.enabled,
        })));
      }
      last = stamp;
    } catch {
      dirty = true;
      warn('INVENTORY');
    } finally { busy = false; }
  }
  return { poll, invalidate() { dirty = true; }, close() { closed = true; } };
}
