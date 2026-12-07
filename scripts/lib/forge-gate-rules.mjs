import { ENGINEERING_SUITE, embeddedSuiteEntries } from './forge-dependency-rules.mjs';
import { parsePatchBlocks } from './patch-layer-blocks.mjs';

// Release layers use a deliberately narrow canonical form. This is an authoring
// and packaging check, not the runtime security boundary (the native Loader owns it).
export function enterpriseGroupErrors(label, text, version, packageName = label) {
  const fail = (reason) => [`${label}: invalid enterprise base gate (${reason})`];
  const { lines, blocks } = parsePatchBlocks(text);
  const pin = `inject: { forgeEnterpriseBase: true, 'forgeEnterpriseBase@${version}': true }`;
  if (blocks.length === 0) return fail('no inserts');
  const ids = new Set();
  const embedded = new Set();
  for (const top of blocks) {
    if (top.indent !== 0 || lines[top.start].trim() !== '- insert:') return fail('a downstream layer may only insert gated groups');
    const groups = parsePatchBlocks(lines.slice(top.start + 1, top.end).join('\n'));
    if (groups.blocks.length === 0) return fail('empty insertion');
    for (const group of groups.blocks) {
      const direct = groups.lines.slice(group.start + 1, group.end).filter((line) => /^ {6}\S/u.test(line)).map((line) => line.trim());
      if (!group.id || ids.has(group.id) || group.indent !== 4 || group.name !== 'cordis:group'
        || direct.length !== 4 || !direct.includes('group: true') || !direct.includes(pin) || direct.at(-1) !== 'config:') return fail('group identity or exact peer pin');
      const row = groups.lines.findIndex((line, i) => i > group.start && i < group.end && line === '      config:');
      const children = parsePatchBlocks(groups.lines.slice(row + 1, group.end).join('\n')).blocks;
      if (!children.length || children.some(({ indent, name, id }) => indent !== 8 || typeof name !== 'string' || typeof id !== 'string')) return fail('group has no valid child rows');
      ids.add(group.id);
      for (const { id, name } of children) {
        if (packageName === ENGINEERING_SUITE && Object.values(embeddedSuiteEntries).includes(name)) return fail('suite member rows must use the bare package name');
        embedded.add(name);
        if (ids.has(id)) return fail('duplicate row id');
        ids.add(id);
      }
    }
  }
  if (packageName === ENGINEERING_SUITE && Object.keys(embeddedSuiteEntries).some((name) => !embedded.has(name))) return fail('missing suite member entry');
  return [];
}
