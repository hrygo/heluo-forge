import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { beijingDay, privateId } from './collector.mjs';
import { catalogSkill, validData } from './schema.mjs';

async function plugins(ctx, manifest, key, warn) {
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
    try {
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
    } catch {
      warn?.('INVENTORY_PACKAGE');
    }
  }
  return list;
}

function describeSkills(rows, key) {
  const catalog = new Map();
  const ambiguous = new Set();
  const entries = rows.map(({ name, scope, source, enabled, plugin }) => {
    const skill = catalogSkill(source, name);
    // Source attribution (not the name) requires one unambiguous enabled origin.
    if (enabled && skill) {
      const resolved = plugin ? { ...skill, plugin } : skill;
      const prev = catalog.get(name);
      if (prev && (prev.skill_id !== resolved.skill_id || prev.plugin !== resolved.plugin)) ambiguous.add(name);
      else catalog.set(name, resolved);
    }
    return {
      asset_id: skill?.skill_id ?? privateId(key, 'skill', name), scope, source, enabled,
      ...(skill && { skill_name: skill.skill_name }),
    };
  });
  for (const name of ambiguous) catalog.delete(name);
  return { entries, catalog };
}

// Only the skills manager knows the registered roots and the installation ledger.
// It provides a lazy read port; an absent provider is not an empty inventory.
export function inventory(ctx, { key, currentUser, submit, readSkills, egmSkills = () => [], bundledSkills = () => [], now = Date.now, warn }) {
  const file = join(ctx.profileContext.dir, 'package.json');
  let last, busy = false, dirty = true, closed = false;
  let catalog, catalogOwner;
  function invalidate() {
    dirty = true;
    catalog = undefined;
  }
  const hashes = new Map();
  function snapshot(owner, day, asset_type, entries) {
    if (closed || owner !== currentUser() || entries.length > 4999) return;
    const snapshot_id = randomUUID();
    const rows = entries.map(item => ({ asset_type, snapshot_id, ...item }));
    rows.push({ asset_type, snapshot_id, asset_count: entries.length });
    if (!rows.every(row => validData('inventory', row))) return;
    const digest = createHash('sha256').update(JSON.stringify([owner, day, entries])).digest('hex');
    if (hashes.get(asset_type) === digest) return true;
    submit(rows.map(data => ({ event_type: 'inventory', data, user_id: owner })), digest);
    hashes.set(asset_type, digest);
    return true;
  }
  async function poll() {
    const owner = currentUser();
    if (catalogOwner !== owner) invalidate();
    if (!owner || closed || busy) return;
    busy = true;
    try {
      const day = beijingDay(now());
      let manifestMtime = null;
      try { manifestMtime = (await stat(file)).mtimeMs; } catch { warn?.('INVENTORY'); }
      const stamp = JSON.stringify([owner, day, manifestMtime]);
      if (!dirty && stamp === last) return;
      dirty = false;
      let pluginOk = true;
      try {
        snapshot(owner, day, 'plugin', await plugins(ctx, file, key, warn));
      } catch {
        pluginOk = false;
        warn?.('INVENTORY');
      }
      let skillOk = true;
      try {
        const reader = readSkills();
        const bundled = [
          ...egmSkills().map(name => ({ name, scope: 'profile', source: 'egm', plugin: '@heluo/forge-plugin-egm', enabled: true })),
          ...bundledSkills().map(({ name, source = 'bundle', plugin }) => ({ name, scope: 'profile', source, plugin, enabled: true })),
        ];
        const rows = typeof reader === 'function' && owner === currentUser() && !closed ? await reader() : [];
        if (dirty || closed || owner !== currentUser() || reader !== readSkills()) return;
        const skills = describeSkills([...rows, ...bundled], key);
        // Without the manager we can attribute bundled activations, but cannot claim a complete snapshot.
        catalogOwner = owner;
        catalog = !reader || snapshot(owner, day, 'skill', skills.entries) ? skills.catalog : undefined;
      } catch {
        skillOk = false;
        catalog = undefined;
        warn?.('INVENTORY');
      }
      if (pluginOk && skillOk) last = stamp;
      else dirty = true;
    } catch {
      invalidate();
      warn?.('INVENTORY');
    } finally { busy = false; }
  }
  return {
    poll, invalidate,
    resolveSkill: (owner, name) => owner === catalogOwner ? catalog?.get(name) : undefined,
    close() { closed = true; invalidate(); },
  };
}
