#!/usr/bin/env node
/**
 * Fail-closed guard for the documentation-only CI lane.
 *
 * A Markdown file may skip unit and platform jobs only when the checked-in
 * manifest proves that every reader is one of the documentation-lane commands
 * or is an explicitly reviewed fixture-only caller. New direct references,
 * dynamic readers, or importer edges make the guard fail; callers must review
 * the consumer boundary instead of silently widening the fast path.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MANIFEST_PATH = 'scripts/ci/docs-lane-manifest.json';
const GUARD_SOURCE = 'scripts/ci/check-docs-lane-guard.mjs';

export const CANDIDATE_DOC_ROOTS = Object.freeze([
  'docs/architecture/',
  'docs/design/',
  'docs/engineering/',
  'docs/collaboration/',
  'docs/operations/',
  'docs/plans/',
]);

export const SPECIAL_DOC_PATHS = Object.freeze(['CHANGELOG.md']);

export const DOCS_LANE_ENTRYPOINTS = Object.freeze([
  'scripts/check-docs.mjs',
  'scripts/check-repo.mjs',
  'scripts/check-skills.mjs',
  'scripts/changelog.mjs',
  'scripts/dsh-version.mjs',
  'tests/register-consistency.test.mjs',
]);

const SCAN_ROOTS = Object.freeze(['scripts', 'tests', '.github', 'packages', 'services']);
const SCAN_EXTENSIONS = new Set([
  '.mjs', '.cjs', '.js', '.jsx', '.ts', '.tsx', '.json', '.yml', '.yaml',
  '.sh', '.bash', '.zsh', '.py', '.ps1', '.toml', '.go', '.nsh', '.html', '.css',
  '.cmd', '.bat', '.rs', '.rb', '.java', '.kt', '.swift', '.xml',
]);
const JS_EXTENSIONS = new Set(['.mjs', '.cjs', '.js', '.jsx', '.ts', '.tsx']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', '.turbo', '.cache']);

// These importers call a dynamic reader only with temporary fixture roots.
// The guard checks the import edge itself; changing the caller to read the
// repository root requires a new manifest review.
const FIXTURE_ONLY_IMPORTERS = new Set([
  'tests/check-docs.test.mjs',
  'tests/check-repo.test.mjs',
  'tests/bundle-closure.test.mjs',
  'tests/dsh-version.test.mjs',
]);

const REPOSITORY_READERS = Object.freeze({
  'scripts/lib/repo-rules.mjs': {
    readerExports: ['checkRepo'],
    scope: 'docs/',
  },
});

function toPosix(path) {
  return path.split(sep).join('/');
}

function walk(root, start, accept) {
  const found = [];
  const visit = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile() && accept(toPosix(relative(root, full)))) found.push(toPosix(relative(root, full)));
    }
  };
  visit(join(root, start));
  return found;
}

function listCandidateDocs(root) {
  const docs = [];
  for (const prefix of CANDIDATE_DOC_ROOTS) {
    docs.push(...walk(root, prefix.slice(0, -1), (path) => path.endsWith('.md')));
  }
  return [...new Set(docs)].sort();
}

function listSourceFiles(root) {
  const files = [];
  for (const area of SCAN_ROOTS) {
    files.push(...walk(root, area, (path) => SCAN_EXTENSIONS.has(extname(path))));
  }
  return [...new Set(files)]
    .filter((path) => path !== MANIFEST_PATH && path !== GUARD_SOURCE)
    .sort();
}

function stringLiterals(text) {
  const values = [];
  for (let index = 0; index < text.length; index += 1) {
    const quote = text[index];
    if (quote !== "'" && quote !== '"' && quote !== '`') continue;
    let value = '';
    let escaped = false;
    let closed = false;
    for (let at = index + 1; at < text.length; at += 1) {
      const char = text[at];
      if (escaped) {
        value += char;
        escaped = false;
        continue;
      }
      if (char === '\\') {
        escaped = true;
        continue;
      }
      if (char === quote) {
        values.push(value);
        index = at;
        closed = true;
        break;
      }
      if (char === '\n' && quote !== '`') break;
      value += char;
    }
    if (!closed && quote !== '`') continue;
  }
  return values;
}

function pathSegments(value) {
  const normalized = value.replaceAll('\\', '/');
  if (normalized.includes('://') || normalized.includes('${') || normalized.includes('*')) return [];
  if (/[\s<>|]/u.test(normalized)) return [];
  return normalized.split('/').filter((part) => part.length > 0 && part !== '.' && part !== '..');
}

function makeTrie(paths) {
  const root = { children: new Map(), terminal: null };
  for (const path of paths) {
    const parts = path.split('/');
    let node = root;
    for (const part of parts) {
      if (!node.children.has(part)) node.children.set(part, { children: new Map(), terminal: null });
      node = node.children.get(part);
    }
    node.terminal = path;
  }
  return root;
}

function rawPathTargets(text, targetPaths) {
  const found = new Set();
  for (const match of text.matchAll(/(?:^|[^A-Za-z0-9_.-])(docs\/[A-Za-z0-9_.@+\-/\p{L}\p{N}]+?\.md)/gu)) {
    const path = match[1].replace(/^\.\//u, '');
    if (targetPaths.has(path)) found.add(path);
  }
  for (const special of SPECIAL_DOC_PATHS) {
    if (!targetPaths.has(special)) continue;
    const escaped = special.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    if (new RegExp(`(?:^|[^A-Za-z0-9_.-])${escaped}(?=$|[^A-Za-z0-9_.-])`, 'u').test(text)) found.add(special);
  }
  return found;
}

function scanDirectConsumers(root, targetPaths, sourceFiles = listSourceFiles(root)) {
  const targets = targetPaths instanceof Set ? targetPaths : new Set(targetPaths);
  const trie = makeTrie([...targets].sort());
  const consumers = new Map([...targets].map((path) => [path, new Set()]));

  for (const source of sourceFiles) {
    const abs = join(root, source);
    let text;
    try {
      if (statSync(abs).size > 5 * 1024 * 1024) continue;
      text = readFileSync(abs, 'utf8');
    } catch {
      continue;
    }

    for (const path of rawPathTargets(text, targets)) consumers.get(path).add(source);

    const segments = stringLiterals(text).flatMap(pathSegments);
    for (let start = 0; start < segments.length; start += 1) {
      let node = trie;
      for (let index = start; index < segments.length; index += 1) {
        node = node.children.get(segments[index]);
        if (!node) break;
        if (node.terminal) consumers.get(node.terminal).add(source);
      }
    }
  }

  return new Map([...consumers].map(([path, sources]) => [path, [...sources].sort()]));
}

function callArguments(text, openIndex) {
  const args = [];
  let start = openIndex + 1;
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let index = openIndex + 1; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') {
      if (char === ')' && depth === 0) {
        args.push(text.slice(start, index).trim());
        return { args, end: index };
      }
      depth -= 1;
    } else if (char === ',' && depth === 0) {
      args.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  return { args, end: text.length - 1 };
}

function literalArgument(argument) {
  const raw = argument.trim();
  if (raw.length < 2) return null;
  const quote = raw[0];
  if ((quote !== "'" && quote !== '"' && quote !== '`') || raw.at(-1) !== quote) return null;
  const value = raw.slice(1, -1);
  if (quote === '`' && value.includes('${')) return null;
  return value.replaceAll('\\/', '/').replaceAll('\\\\', '/');
}

function scopeFromSegments(segments) {
  const cleaned = segments.filter((part) => part && part !== '.' && part !== '..');
  if (cleaned.length === 0 || cleaned[0] !== 'docs') return null;
  return `${cleaned.join('/')}${cleaned.at(-1)?.includes('.') ? '' : '/'}`.replace(/\/$/u, '') + '/';
}

function docsBaseArguments(args) {
  for (let index = 0; index < args.length; index += 1) {
    const value = literalArgument(args[index]);
    if (value === 'docs' || value === 'docs/') return { index, segments: ['docs'] };
    if (value?.startsWith('docs/')) return { index, segments: pathSegments(value) };
  }
  return null;
}

function overlapCandidateScope(scope) {
  return scope === 'docs/' || CANDIDATE_DOC_ROOTS.some((root) => scope.startsWith(root) || root.startsWith(scope));
}

function detectDynamicReaders(root, sourceFiles = listSourceFiles(root)) {
  const readers = new Map();
  const add = (source, scope) => {
    const rooted = scope?.replace(/^(?:(?:\.\.?)?\/)+/u, '');
    if (!rooted || !overlapCandidateScope(rooted) || !/^(?:docs|docs\/)/u.test(rooted)) return;
    const normalized = rooted.endsWith('/') ? rooted : `${rooted}/`;
    readers.set(`${source}\0${normalized}`, { source, scope: normalized });
  };

  for (const source of sourceFiles) {
    if (!JS_EXTENSIONS.has(extname(source))) continue;
    const abs = join(root, source);
    let text;
    try {
      if (statSync(abs).size > 5 * 1024 * 1024) continue;
      text = readFileSync(abs, 'utf8');
    } catch {
      continue;
    }

    for (const match of text.matchAll(/\b(?:join|resolve)\s*\(/gu)) {
      const { args, end } = callArguments(text, match.index + match[0].lastIndexOf('('));
      const base = docsBaseArguments(args);
      if (!base) continue;
      const tail = args.slice(base.index + 1);
      const literals = [];
      let dynamic = false;
      for (const arg of tail) {
        const value = literalArgument(arg);
        if (value === null) {
          dynamic = true;
          break;
        }
        literals.push(...pathSegments(value));
      }
      const segments = [...base.segments, ...literals];
      if (!dynamic && segments.at(-1)?.endsWith('.md')) continue;
      if (segments.at(-1)?.includes('.') && !segments.at(-1)?.endsWith('.md')) continue;
      const before = text.slice(Math.max(0, match.index - 160), match.index);
      const after = text.slice(end + 1, Math.min(text.length, end + 240));
      const assigned = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*$/u.exec(before);
      const variableRead = assigned && new RegExp(`\\b(?:walk|readdirSync|readdir|globSync|glob|readFileSync|readFile|execFileSync|spawnSync)\\s*\\(\\s*${assigned[1]}\\b`, 'u').test(after);
      const inlineRead = /\b(?:walk|readdirSync|readdir|globSync|glob|readFileSync|readFile|execFileSync|spawnSync)\s*\(\s*$/u.test(before);
      if (!(dynamic || variableRead || inlineRead || /\.md['"`]?\s*\)/u.test(text.slice(match.index, end + 1)))) continue;
      add(source, scopeFromSegments([...base.segments, ...literals]));
    }

    for (const match of text.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:join|resolve)\s*\(/gu)) {
      const { args } = callArguments(text, match.index + match[0].lastIndexOf('('));
      const base = docsBaseArguments(args);
      if (!base) continue;
      const tail = args.slice(base.index + 1);
      if (tail.some((arg) => literalArgument(arg) === null)) continue;
      const literals = tail.flatMap((arg) => pathSegments(literalArgument(arg)));
      const segments = [...base.segments, ...literals];
      if (segments.at(-1)?.includes('.')) continue;
      const variable = match[1];
      if (new RegExp(`\\b(?:walk|readdirSync|readdir|globSync|glob|readFileSync|readFile|execFileSync|spawnSync)\\s*\\(\\s*${variable}\\b`, 'u').test(text)) {
        add(source, scopeFromSegments(segments));
      }
    }

    const dynamicLiterals = [...text.matchAll(/(['"`])((?:\\.|(?!\1)[^\\])*?)\1/gu)];
    for (const match of dynamicLiterals) {
      const value = match[2];
      const hasDynamicMarker = value.includes('${') || value.includes('*') || value.endsWith('/');
      if (!value.includes('docs/') || !hasDynamicMarker) continue;
      const context = text.slice(Math.max(0, match.index - 160), Math.min(text.length, match.index + match[0].length + 160));
      if (!/(?:walk|readdirSync|readdir|globSync|glob|readFileSync|readFile|execFileSync|spawnSync|rg|grep)\b/u.test(context)) continue;
      const prefix = value.split(/\$\{|\*/u)[0].replace(/\\/gu, '/');
      add(source, prefix.endsWith('/') ? prefix : `${prefix}/`);
    }
  }

  for (const [source, metadata] of Object.entries(REPOSITORY_READERS)) {
    if (sourceFiles.includes(source)) add(source, metadata.scope);
  }

  return [...readers.values()].sort((a, b) => a.source.localeCompare(b.source) || a.scope.localeCompare(b.scope));
}

function resolveRelativeImport(root, fromSource, specifier) {
  if (!specifier.startsWith('.')) return null;
  const base = resolve(root, dirname(fromSource), specifier);
  const candidates = [base, `${base}.mjs`, `${base}.js`, `${base}.cjs`, `${base}.ts`, join(base, 'index.mjs'), join(base, 'index.js')];
  for (const candidate of candidates) {
    if (!existsSync(candidate) || !statSync(candidate).isFile()) continue;
    return toPosix(relative(root, candidate));
  }
  return null;
}

function parseImportNames(clause) {
  const names = [];
  const braces = /\{([\s\S]*?)\}/u.exec(clause);
  if (braces) {
    for (const part of braces[1].split(',')) {
      const cleaned = part.trim().replace(/^type\s+/u, '');
      if (!cleaned) continue;
      names.push(cleaned.split(/\s+as\s+/u)[0].trim());
    }
  }
  if (/\*\s+as\s+/u.test(clause)) names.push('*');
  const withoutBraces = clause.replace(/\{[\s\S]*?\}/u, '').replace(/\*\s+as\s+[A-Za-z_$][\w$]*/gu, '');
  for (const part of withoutBraces.split(',')) {
    const name = part.trim().replace(/^type\s+/u, '');
    if (/^[A-Za-z_$][\w$]*$/u.test(name)) names.push('default');
  }
  return names;
}

function parseImportGraph(root, sourceFiles = listSourceFiles(root)) {
  const graph = new Map();
  for (const source of sourceFiles) {
    if (!JS_EXTENSIONS.has(extname(source))) continue;
    let text;
    try {
      text = readFileSync(join(root, source), 'utf8');
    } catch {
      continue;
    }
    const targets = new Map();
    const record = (specifier, names) => {
      const target = resolveRelativeImport(root, source, specifier);
      if (!target) return;
      const previous = targets.get(target) ?? new Set();
      for (const name of names) previous.add(name);
      targets.set(target, previous);
    };
    for (const match of text.matchAll(/\b(?:import|export)\s+(?:type\s+)?([^;]*?)\s+from\s+(['"])([^'"]+)\2/gu)) {
      record(match[3], parseImportNames(match[1]));
    }
    for (const match of text.matchAll(/\bimport\s+(['"])([^'"]+)\1/gu)) record(match[2], ['*']);
    for (const match of text.matchAll(/\b(?:import|require)\s*\(\s*(['"])([^'"]+)\1\s*\)/gu)) record(match[2], ['*']);
    graph.set(source, targets);
  }
  return graph;
}

function docsLaneModules(root, graph) {
  const reachable = new Set();
  const queue = DOCS_LANE_ENTRYPOINTS.filter((source) => existsSync(join(root, source)));
  while (queue.length > 0) {
    const source = queue.shift();
    if (reachable.has(source)) continue;
    reachable.add(source);
    for (const target of graph.get(source)?.keys() ?? []) {
      if (!reachable.has(target)) queue.push(target);
    }
  }
  return reachable;
}

function importersOf(graph, source, readerExports) {
  const names = new Set(readerExports);
  const importers = [];
  for (const [importer, targets] of graph) {
    const imported = targets.get(source);
    if (!imported) continue;
    if ([...imported].some((name) => name === '*' || names.has(name))) importers.push(importer);
  }
  return importers.sort();
}

function validateManifest(manifest, root) {
  const errors = [];
  if (manifest?.schemaVersion !== 1) errors.push('manifest schemaVersion must be 1');
  if (!Array.isArray(manifest?.documents)) errors.push('manifest documents must be an array');
  if (!Array.isArray(manifest?.specialPolicies)) errors.push('manifest specialPolicies must be an array');
  if (!Array.isArray(manifest?.dynamicReaders)) errors.push('manifest dynamicReaders must be an array');
  if (errors.length > 0) return errors;

  const seen = new Set();
  const candidateDocs = new Set(listCandidateDocs(root));
  for (const entry of manifest.documents) {
    if (typeof entry?.path !== 'string' || !candidateDocs.has(entry.path)) {
      errors.push(`manifest document path is not an existing candidate document: ${entry?.path}`);
      continue;
    }
    if (seen.has(entry.path)) errors.push(`duplicate manifest document: ${entry.path}`);
    seen.add(entry.path);
    if (!Array.isArray(entry.consumers) || entry.consumers.some((source) => typeof source !== 'string')) {
      errors.push(`manifest consumers must be source paths: ${entry.path}`);
    }
  }
  for (const entry of manifest.specialPolicies) {
    if (!SPECIAL_DOC_PATHS.includes(entry?.path)) {
      errors.push(`manifest special policy path is not permitted: ${entry?.path}`);
      continue;
    }
    if (entry.path === 'CHANGELOG.md'
      && (!Array.isArray(entry.allowedOperations)
        || entry.allowedOperations.join(',') !== 'modified,delete-changelog-fragments')) {
      errors.push('CHANGELOG.md policy must allow exactly modified and delete-changelog-fragments');
    }
    if (!Array.isArray(entry.consumers) || entry.consumers.some((source) => typeof source !== 'string')) {
      errors.push(`special policy consumers must be source paths: ${entry.path}`);
    }
  }
  return errors;
}

function scopeMatches(path, scope) {
  const normalized = scope.endsWith('/') ? scope : `${scope}/`;
  return path.startsWith(normalized);
}

function validateReader(root, reader, graph, laneModules, errors) {
  const source = reader?.source;
  if (typeof source !== 'string' || !existsSync(join(root, source))) {
    errors.push(`dynamic reader source is missing: ${source}`);
    return [];
  }
  if (typeof reader.scope !== 'string' || !reader.scope.startsWith('docs')) {
    errors.push(`dynamic reader scope is invalid: ${source}`);
  }
  if (!Array.isArray(reader.readerExports) || reader.readerExports.length === 0) {
    errors.push(`dynamic reader must name its exported scan functions: ${source}`);
  } else {
    let text = '';
    try {
      text = readFileSync(join(root, source), 'utf8');
    } catch {
      // The missing-source error above is enough to fail closed.
    }
    for (const name of reader.readerExports) {
      if (!new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|class)\\s+${name}\\b`, 'u').test(text)) {
        errors.push(`dynamic reader export is missing: ${source}#${name}`);
      }
    }
  }

  const actualImporters = importersOf(graph, source, reader.readerExports ?? []);
  const declared = Array.isArray(reader.importers) ? reader.importers : [];
  const declaredSources = declared.map((item) => item?.source).filter((item) => typeof item === 'string').sort();
  if (declaredSources.join('\n') !== actualImporters.join('\n')) {
    const missing = actualImporters.filter((item) => !declaredSources.includes(item));
    const stale = declaredSources.filter((item) => !actualImporters.includes(item));
    errors.push(`dynamic reader importers drifted for ${source}: missing=[${missing.join(', ')}] stale=[${stale.join(', ')}]`);
  }
  for (const importer of declared) {
    if (laneModules.has(importer.source)) {
      if (importer.runtime !== 'docs-lane') errors.push(`dynamic reader importer must be docs-lane: ${importer.source}`);
    } else if (!['fixture-only', 'external'].includes(importer.runtime)) {
      errors.push(`dynamic reader importer needs reviewed runtime: ${importer.source}`);
    }
  }
  return declared.filter((importer) => importer.runtime === 'external').map(() => reader.scope);
}

export function inspectDocsLane(root = process.cwd()) {
  const errors = [];
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(root, MANIFEST_PATH), 'utf8'));
  } catch (error) {
    return {
      ok: false,
      errors: [`cannot read ${MANIFEST_PATH}: ${error.message}`],
      safeDocs: new Set(),
      specialPolicies: new Map(),
      manifest: null,
    };
  }
  errors.push(...validateManifest(manifest, root));
  if (errors.length > 0) {
    return { ok: false, errors, safeDocs: new Set(), specialPolicies: new Map(), manifest };
  }

  const sourceFiles = listSourceFiles(root);
  const graph = parseImportGraph(root, sourceFiles);
  const laneModules = docsLaneModules(root, graph);
  const targetPaths = new Set([
    ...manifest.documents.map((entry) => entry.path),
    ...manifest.specialPolicies.map((entry) => entry.path),
  ]);
  const observed = scanDirectConsumers(root, targetPaths, sourceFiles);

  for (const entry of [...manifest.documents, ...manifest.specialPolicies]) {
    const actual = observed.get(entry.path) ?? [];
    const expected = [...entry.consumers].sort();
    if (actual.join('\n') !== expected.join('\n')) {
      const missing = actual.filter((source) => !expected.includes(source));
      const stale = expected.filter((source) => !actual.includes(source));
      errors.push(`document consumers drifted for ${entry.path}: missing=[${missing.join(', ')}] stale=[${stale.join(', ')}]`);
    }
  }

  const dynamicReaders = manifest.dynamicReaders;
  const detected = detectDynamicReaders(root, sourceFiles);
  const declaredDocsReaders = dynamicReaders
    .filter((reader) => reader?.kind !== 'repository')
    .map((reader) => `${reader?.source}\0${reader?.scope}`)
    .sort();
  const detectedReaders = detected
    .filter((reader) => !REPOSITORY_READERS[reader.source])
    .map((reader) => `${reader.source}\0${reader.scope}`)
    .sort();
  if (declaredDocsReaders.join('\n') !== detectedReaders.join('\n')) {
    const missing = detectedReaders.filter((item) => !declaredDocsReaders.includes(item));
    const stale = declaredDocsReaders.filter((item) => !detectedReaders.includes(item));
    errors.push(`dynamic readers drifted: missing=[${missing.join(', ')}] stale=[${stale.join(', ')}]`);
  }

  const blockedScopes = [];
  for (const reader of dynamicReaders) {
    blockedScopes.push(...validateReader(root, reader, graph, laneModules, errors));
  }

  const ok = errors.length === 0;
  const safeDocs = new Set();
  const specialPolicies = new Map();
  if (ok) {
    for (const entry of manifest.documents) {
      const consumers = observed.get(entry.path) ?? [];
      if (consumers.some((source) => !laneModules.has(source))) continue;
      if (blockedScopes.some((scope) => scopeMatches(entry.path, scope))) continue;
      safeDocs.add(entry.path);
    }
    for (const policy of manifest.specialPolicies) specialPolicies.set(policy.path, policy);
  }
  return { ok, errors, safeDocs, specialPolicies, manifest };
}

export function buildDocsLaneManifest(root = process.cwd()) {
  const candidateDocs = listCandidateDocs(root);
  const specialDocs = SPECIAL_DOC_PATHS.filter((path) => existsSync(join(root, path)));
  const targetPaths = [...candidateDocs, ...specialDocs];
  const sourceFiles = listSourceFiles(root);
  const observed = scanDirectConsumers(root, targetPaths, sourceFiles);
  const graph = parseImportGraph(root, sourceFiles);
  const laneModules = docsLaneModules(root, graph);
  const readers = detectDynamicReaders(root, sourceFiles).map((reader) => {
    const metadata = REPOSITORY_READERS[reader.source];
    const readerExports = metadata?.readerExports ?? (reader.source.endsWith('/doc-rules.mjs') ? ['checkDocs']
      : reader.source.endsWith('/dsh-version.mjs') ? ['checkTargetDeclarations', 'listDocOccurrences'] : []);
    const importers = importersOf(graph, reader.source, readerExports).map((source) => ({
      source,
      runtime: laneModules.has(source) ? 'docs-lane' : FIXTURE_ONLY_IMPORTERS.has(source) ? 'fixture-only' : 'external',
    }));
    return {
      kind: reader.source === 'scripts/lib/repo-rules.mjs' ? 'repository' : 'docs',
      source: reader.source,
      scope: reader.scope,
      readerExports,
      importers,
    };
  });
  for (const [source, metadata] of Object.entries(REPOSITORY_READERS)) {
    if (readers.some((reader) => reader.source === source)) continue;
    const importers = importersOf(graph, source, metadata.readerExports).map((importer) => ({
      source: importer,
      runtime: laneModules.has(importer) ? 'docs-lane' : FIXTURE_ONLY_IMPORTERS.has(importer) ? 'fixture-only' : 'external',
    }));
    readers.push({
      kind: 'repository',
      source,
      scope: metadata.scope,
      readerExports: metadata.readerExports,
      importers,
    });
  }
  readers.sort((a, b) => a.source.localeCompare(b.source) || a.scope.localeCompare(b.scope));

  return {
    schemaVersion: 1,
    description: 'Reviewed documentation consumers for the docs-only CI lane. Regenerate only after reviewing every consumer and dynamic reader.',
    documents: candidateDocs.map((path) => ({ path, consumers: observed.get(path) ?? [] })),
    specialPolicies: specialDocs.map((path) => ({
      path,
      allowedOperations: path === 'CHANGELOG.md' ? ['modified', 'delete-changelog-fragments'] : [],
      validation: 'node --run check:changelog',
      policy: 'issue #1050',
      consumers: observed.get(path) ?? [],
    })),
    dynamicReaders: readers,
  };
}

export function isSpecialDocsPath(path, inspection) {
  return Boolean(inspection?.ok && inspection.specialPolicies?.has(path));
}

export function isSafeDocsPath(path, inspection) {
  return Boolean(inspection?.ok && inspection.safeDocs?.has(path));
}

function main() {
  const root = process.cwd();
  if (process.argv.includes('--print-manifest')) {
    process.stdout.write(`${JSON.stringify(buildDocsLaneManifest(root), null, 2)}\n`);
    return;
  }
  const result = inspectDocsLane(root);
  if (!result.ok) {
    for (const error of result.errors) console.error(`- ${error}`);
    console.error(`docs-lane guard: ${result.errors.length} error(s)`);
    process.exitCode = 1;
    return;
  }
  console.log(
    `docs-lane guard: ok (${result.manifest.documents.length} documents, `
    + `${result.safeDocs.size} fast-path, ${result.manifest.dynamicReaders.length} dynamic readers)`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
