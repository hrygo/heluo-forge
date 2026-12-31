import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { checkRepo } from '../scripts/lib/repo-rules.mjs';
import { auditReleaseClosure, auditTarball, binIsExecutable, npmExecutable, parsePackOutput, parsePatchLayer } from '../scripts/lib/bundle-rules.mjs';
import { buildValidRepo } from './check-repo.test.mjs';

function write(root, path, content) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'heluo-forge-bundle-'));
  buildValidRepo(root);
  return root;
}

function manifest(overrides = {}) {
  return `${JSON.stringify(
    {
      name: '@heluo/forge-sample',
      version: '0.1.0',
      private: true,
      type: 'module',
      engines: { dsh: '>=0.2.1-rc.2' },
      scripts: { test: 'node --test' },
      main: './src/index.mjs',
      exports: { '.': './src/index.mjs' },
      files: ['src', 'README.md'],
      ...overrides,
    },
    null,
    2,
  )}\n`;
}

function addPackage(root, name = 'forge-sample', overrides = {}) {
  write(root, `packages/${name}/README.md`, `# ${name}\n\n状态：可用\n`);
  write(root, `packages/${name}/src/index.mjs`, 'export const ok = true;\n');
  write(root, `packages/${name}/package.json`, manifest({ name: `@heluo/${name}`, ...overrides }));
}

function run(root) {
  return checkRepo(root).errors.filter((error) => error.startsWith('bundle:'));
}

const withFixture = (body) => {
  const root = fixture();
  try {
    body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

test('a closed package passes the closure rules', () => {
  withFixture((root) => {
    addPackage(root);
    assert.deepEqual(run(root), []);
  });
});

test('file list, entry points and engine pin are enforced', () => {
  withFixture((root) => {
    addPackage(root, 'forge-sample', {
      engines: { dsh: '*' },
      main: './src/missing.mjs',
      exports: { '.': './src/index.mjs', './locale/*.json': './locale/*.json' },
      files: ['src', 'README.md', 'docs'],
    });
    const errors = run(root);
    assert.ok(errors.some((error) => error.includes('engines.dsh')), errors.join('\n'));
    assert.ok(errors.some((error) => error.includes('main ./src/missing.mjs does not exist')), errors.join('\n'));
    assert.ok(errors.some((error) => error.includes('has no matching directory')), errors.join('\n'));
    assert.ok(errors.some((error) => error.includes('files entry docs does not exist')), errors.join('\n'));
  });
});

test('install-time builds and kernel dependencies are refused', () => {
  withFixture((root) => {
    addPackage(root, 'forge-sample', {
      scripts: { test: 'node --test', prepare: 'pnpm build' },
      dependencies: { '@deepseek-ai/dsh': '^0.2.1-rc.2' },
    });
    const errors = run(root);
    assert.ok(errors.some((error) => error.includes('install-time build scripts (prepare)')), errors.join('\n'));
    assert.ok(errors.some((error) => error.includes('must not depend on the DSH kernel')), errors.join('\n'));
  });
});

test('workspace dependency protocol and availability are enforced', () => {
  withFixture((root) => {
    addPackage(root, 'forge-sample', { dependencies: { '@heluo/forge-other': '^0.1.0' } });
    addPackage(root, 'forge-second', { dependencies: { '@heluo/forge-absent': 'workspace:*' } });
    const errors = run(root);
    assert.ok(errors.some((error) => error.includes('must use the workspace: protocol')), errors.join('\n'));
    assert.ok(errors.some((error) => error.includes('has no workspace package')), errors.join('\n'));
  });
});

test('cross-package source imports are refused', () => {
  withFixture((root) => {
    addPackage(root, 'forge-sample');
    write(root, 'packages/forge-sample/src/deep.mjs', "export { x } from '@heluo/forge-other/src/index.mjs';\n");
    write(root, 'packages/forge-second/README.md', '# forge-second\n\n状态：可用\n');
    write(root, 'packages/forge-second/src/index.mjs', "export { y } from '../../forge-sample/src/index.mjs';\n");
    write(root, 'packages/forge-second/package.json', manifest({ name: '@heluo/forge-second' }));
    const errors = run(root);
    assert.ok(errors.some((error) => error.includes('imports another package\u2019s source path') || error.includes("imports another package's source path")), errors.join('\n'));
    assert.ok(errors.filter((error) => error.includes('source path')).length === 2, errors.join('\n'));
  });
});

test('patch layers must ship, declare and resolve', () => {
  withFixture((root) => {
    addPackage(root, 'forge-sample');
    write(root, 'packages/forge-sample/cordis.patch.yml', '- insert:\n    - id: sample-row\n      name: "@heluo/forge-absent"\n');
    const undeclared = run(root);
    assert.ok(undeclared.some((error) => error.includes('must list cordis.patch.yml in files')), undeclared.join('\n'));
    assert.ok(undeclared.some((error) => error.includes('must declare dsh.bundle.patch')), undeclared.join('\n'));
    assert.ok(undeclared.some((error) => error.includes('inserts @heluo/forge-absent, which is not a workspace package')), undeclared.join('\n'));

    addPackage(root, 'forge-sample', {
      files: ['src', 'cordis.patch.yml', 'README.md'],
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    });
    const resolved = run(root);
    assert.ok(resolved.some((error) => error.includes('not a workspace package')), resolved.join('\n'));
    assert.equal(resolved.some((error) => error.includes('must list cordis.patch.yml')), false);
  });
});

test('extra patch layers (engineering overlay) are validated like the primary one', () => {
  withFixture((root) => {
    addPackage(root, 'forge-member');
    const fields = {
      files: ['src', 'cordis.patch.yml', 'README.md'],
      dsh: { bundle: { patch: './cordis.patch.yml' } },
      dependencies: { '@heluo/forge-member': 'workspace:*' },
    };
    addPackage(root, 'forge-combo', fields);
    write(root, 'packages/forge-combo/cordis.patch.yml', '- insert:\n    - id: member\n      name: "@heluo/forge-member"\n');
    write(root, 'packages/forge-combo/cordis.patch.engineering.yml', '- insert:\n    - id: ghost\n      name: "@heluo/forge-absent"\n');

    const unlisted = run(root);
    assert.ok(
      unlisted.some((error) => error.includes('files must list the extra patch layer cordis.patch.engineering.yml')),
      unlisted.join('\n'),
    );
    assert.ok(
      unlisted.some((error) => error.includes('cordis.patch.engineering.yml inserts @heluo/forge-absent, which is not a workspace package')),
      unlisted.join('\n'),
    );

    addPackage(root, 'forge-combo', { ...fields, files: [...fields.files, 'cordis.patch.engineering.yml'] });
    const listed = run(root);
    assert.equal(listed.some((error) => error.includes('files must list the extra patch layer')), false, listed.join('\n'));
    assert.ok(listed.some((error) => error.includes('not a workspace package')), listed.join('\n'));

    write(root, 'packages/forge-combo/cordis.patch.engineering.yml', '- insert:\n    - id: member\n      name: "@heluo/forge-member"\n');
    const duplicated = run(root);
    assert.ok(duplicated.some((error) => error.includes('already declared by cordis.patch.yml')), duplicated.join('\n'));
  });
});

test('a known workspace name is not a declared umbrella dependency', () => {
  withFixture((root) => {
    addPackage(root, 'forge-member');
    const fields = { files: ['src', 'cordis.patch.yml', 'README.md'], dsh: { bundle: { patch: './cordis.patch.yml' } } };
    addPackage(root, 'forge-combo', fields);
    write(root, 'packages/forge-combo/cordis.patch.yml', '- insert:\n    - id: member\n      name: "@heluo/forge-member"\n');
    assert.ok(run(root).some((error) => error.includes('without a declared build-time dependency')));
    addPackage(root, 'forge-combo', { ...fields, dependencies: { '@heluo/forge-member': 'workspace:*' } });
    assert.ok(!run(root).some((error) => error.includes('without a declared build-time dependency')));
    assert.ok(run(root).some((error) => error.includes('enterprise base must be a required peer')));
  });
});

test('the legacy market package may only mount itself', () => {
  withFixture((root) => {
    addPackage(root, 'forge-plugin-market', {
      files: ['src', 'cordis.patch.yml', 'README.md'],
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    });
    write(root, 'packages/forge-plugin-market/cordis.patch.yml', '- insert:\n    - id: forge-market\n      name: "@heluo/forge-plugin-market"\n');
    assert.deepEqual(run(root), []);

    addPackage(root, 'forge-combo', {
      files: ['src', 'cordis.patch.yml', 'README.md'],
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    });
    write(
      root,
      'packages/forge-combo/cordis.patch.yml',
      '- id: deepseek-account\n  disabled: true\n- insert:\n    - id: forge-market\n      name: "@heluo/forge-plugin-market"\n',
    );
    const errors = run(root);
    assert.ok(errors.some((error) => error.includes('must not mount the legacy market package')), errors.join('\n'));
  });
});

test('package name must match its directory and the namespace', () => {
  withFixture((root) => {
    addPackage(root, 'forge-sample', { name: '@heluo/forge-other' });
    addPackage(root, 'forge-second', { name: 'forge-second' });
    const errors = run(root);
    assert.ok(errors.some((error) => error.includes('must match @heluo/forge-*')), errors.join('\n'));
    assert.ok(errors.some((error) => error.includes('must match its directory name')), errors.join('\n'));
  });
});

test('locale files must ship both languages and be packaged', () => {
  withFixture((root) => {
    const zhMeta = { meta: { title: '示例', description: '说明', detail: 'docs/DETAIL.zh.md' } };
    const enMeta = { meta: { title: 'Sample', description: 'Desc', detail: 'docs/DETAIL.md' } };
    addPackage(root, 'forge-sample', { files: ['src', 'README.md'] });
    write(root, 'packages/forge-sample/locale/zh.json', `${JSON.stringify(zhMeta)}\n`);
    const zhOnlyErrors = run(root);
    assert.ok(zhOnlyErrors.some((error) => error.includes('must include the locale directory')), zhOnlyErrors.join('\n'));
    assert.ok(zhOnlyErrors.some((error) => error.includes('must ship both en.json and zh.json')), zhOnlyErrors.join('\n'));

    write(root, 'packages/forge-sample/locale/en.json', `${JSON.stringify(enMeta)}\n`);
    write(root, 'packages/forge-sample/docs/DETAIL.zh.md', '# 示例\n');
    write(root, 'packages/forge-sample/docs/DETAIL.md', '# Sample\n');
    addPackage(root, 'forge-sample', { files: ['src', 'locale', 'docs', 'README.md'] });
    assert.deepEqual(run(root), []);
  });
});

test('patch parsing reads inserted names and disabled rows', () => {
  const parsed = parsePatchLayer(
    [
      '# 注释',
      '- id: deepseek-account',
      '  disabled: true',
      '- id: llm-deepseek',
      '  disabled: false',
      '- insert:',
      '    - id: forge-market',
      "      name: '@heluo/forge-plugin-market'",
      '      inject: [tools]',
      '- insert:',
      '    - id: nameless',
    ].join('\n'),
  );
  assert.deepEqual(parsed.disabled, ['deepseek-account']);
  assert.deepEqual(parsed.inserted, [
    { id: 'forge-market', name: '@heluo/forge-plugin-market' },
    { id: 'nameless', name: undefined },
  ]);
});

test('tarball audit compares packed content with the declaration', () => {
  const manifest = {
    files: ['src', 'cordis.patch.yml', 'README.md'],
    main: './src/index.mjs',
    exports: { '.': './src/index.mjs', './locale/*.json': './locale/*.json' },
    bin: { 'forge-sample': './src/cli.mjs' },
  };
  const clean = [
    { path: 'package.json', mode: 0o644 },
    { path: 'README.md', mode: 0o644 },
    { path: 'cordis.patch.yml', mode: 0o644 },
    { path: 'src/index.mjs', mode: 0o644 },
    { path: 'src/cli.mjs', mode: 0o755 },
    { path: 'locale/en.json', mode: 0o644 },
    { path: 'locale/zh.json', mode: 0o644 },
  ];
  assert.deepEqual(auditTarball({ label: 'packages/forge-sample', manifest, packed: clean }), []);

  const dropped = auditTarball({
    label: 'packages/forge-sample',
    manifest,
    packed: [{ path: 'package.json', mode: 0o644 }, { path: 'src/index.mjs', mode: 0o644 }],
  });
  assert.ok(dropped.some((error) => error.includes('missing README.md')), dropped.join('\n'));
  assert.ok(dropped.some((error) => error.includes('dropped declared files entry README.md')), dropped.join('\n'));
  assert.ok(dropped.some((error) => error.includes('missing bin.forge-sample')), dropped.join('\n'));
  assert.ok(dropped.some((error) => error.includes('missing exports[./locale/*.json]')), dropped.join('\n'));
});

test('tarball audit refuses non-executable bins and shipped test files', () => {
  const manifest = { files: ['src', 'README.md'], main: './src/index.mjs', bin: { 'forge-sample': './src/cli.mjs' } };
  const packed = [
    { path: 'package.json', mode: 0o644 },
    { path: 'README.md', mode: 0o644 },
    { path: 'src/index.mjs', mode: 0o644 },
    { path: 'src/cli.mjs', mode: 0o644 },
    { path: 'src/gate.test.mjs', mode: 0o644 },
    { path: 'coverage/lcov.info', mode: 0o644 },
    { path: 'pnpm-lock.yaml', mode: 0o644 },
    { path: 'test/cli.test.mjs', mode: 0o644 },
  ];
  const errors = auditTarball({ label: 'packages/forge-sample', manifest, packed });
  assert.ok(errors.some((error) => error.includes('bin.forge-sample ./src/cli.mjs is not executable (mode 644)')), errors.join('\n'));
  assert.ok(errors.some((error) => error.includes('must not ship src/gate.test.mjs')), errors.join('\n'));
  assert.ok(errors.some((error) => error.includes('must not ship coverage/lcov.info')), errors.join('\n'));
  assert.ok(errors.some((error) => error.includes('must not ship pnpm-lock.yaml')), errors.join('\n'));
});

test('tarball audit keeps locale pairs together', () => {
  const manifest = { files: ['src', 'locale', 'README.md'], main: './src/index.mjs' };
  const errors = auditTarball({
    label: 'packages/forge-sample',
    manifest,
    packed: [
      { path: 'package.json', mode: 0o644 },
      { path: 'README.md', mode: 0o644 },
      { path: 'src/index.mjs', mode: 0o644 },
      { path: 'locale/en.json', mode: 0o644 },
    ],
  });
  assert.ok(errors.some((error) => error.includes('missing locale/zh.json')), errors.join('\n'));
});

test('bin executability on Windows answers from the git index, not NTFS', () => {
  withFixture((root) => {
    // NTFS cannot hold the bit: a checkout answers from the index entry.
    const base = join(root, 'packages/forge-sample');
    addPackage(root, 'forge-sample', {});
    write(root, 'packages/forge-sample/src/cli.mjs', '#!/usr/bin/env node\n');
    const gitStatus = (dir, target) => (target === './src/cli.mjs' ? '100755 packages/forge-sample/src/cli.mjs' : '100644 packages/forge-sample/src/cli.mjs');
    assert.equal(binIsExecutable(base, './src/cli.mjs', { platform: 'win32', gitStatus }), true, 'index 100755 counts as executable');
    const six = (dir, target) => '100644 packages/forge-sample/src/cli.mjs';
    assert.equal(binIsExecutable(base, './src/cli.mjs', { platform: 'win32', gitStatus: six }), false, 'index 100644 stays a problem');
    assert.equal(binIsExecutable(base, './src/cli.mjs', { platform: 'win32', gitStatus: () => null }), undefined, 'no git answer is unknown: the tarball audit owns the invariant there');
  });
});

test('release audit cannot misjudge a Windows stage outside any git repository', () => {
  withFixture((root) => {
    // buildBundle stages the release copy under the OS temp tree: no git index
    // answers there, and NTFS cannot hold the bit. The audit must not
    // manufacture a violation; the packed tarball mode stays the invariant.
    const stage = join(root, 'release', 'package');
    write(root, 'release/package/src/index.mjs', 'export const ok = true;\n');
    write(root, 'release/package/src/cli.mjs', '#!/usr/bin/env node\n');
    write(root, 'release/package/README.md', '# forge-sample\n\n状态：可用\n');
    write(root, 'release/package/package.json', manifest({ bin: { 'forge-sample': './src/cli.mjs' } }));
    const unknown = auditReleaseClosure(stage, { platform: 'win32' });
    assert.equal(unknown.some((error) => error.includes('must be executable')), false, unknown.join('\n'));
    // A git answer of 100644 is still a real violation: the win32 path stays armed.
    const denied = auditReleaseClosure(stage, { platform: 'win32', gitStatus: () => '100644 packages/forge-sample/src/cli.mjs' });
    assert.ok(denied.some((error) => error.includes('must be executable')), denied.join('\n'));
  });
});

test('bin targets must be executable in the working tree', () => {
  withFixture((root) => {
    addPackage(root, 'forge-sample', { bin: { 'forge-sample': './src/cli.mjs' } });
    write(root, 'packages/forge-sample/src/cli.mjs', '#!/usr/bin/env node\n');
    const before = run(root);
    assert.ok(before.some((error) => error.includes('must be executable')), before.join('\n'));
    chmodSync(join(root, 'packages/forge-sample/src/cli.mjs'), 0o755);
    assert.equal(run(root).some((error) => error.includes('must be executable')), false);
  });
});

test('the tarball checker CLI fails on a package that drops declared files', () => {
  const node = process.execPath;
  const script = join(process.cwd(), 'scripts/check-bundle-tarballs.mjs');
  const good = fixture();
  const bad = fixture();
  try {
    for (const root of [good, bad]) {
      write(root, 'packages/forge-sample/README.md', '# forge-sample\n\n状态：可用\n');
      write(root, 'packages/forge-sample/src/index.mjs', 'export const ok = true;\n');
      write(root, 'packages/forge-sample/package.json', manifest({ name: '@heluo/forge-sample' }));
    }
    write(bad, 'packages/forge-sample/package.json', manifest({ name: '@heluo/forge-sample', files: ['src', 'README.md', 'docs'] }));

    const success = spawnSync(node, [script, good], { encoding: 'utf8' });
    assert.equal(success.status, 0, success.stdout + success.stderr);
    assert.match(success.stdout, /bundles: 1 packed/);
    assert.match(success.stdout, /bundles: ok/);

    const failure = spawnSync(node, [script, bad], { encoding: 'utf8' });
    assert.equal(failure.status, 1, failure.stdout + failure.stderr);
    assert.match(failure.stderr, /dropped declared files entry docs/);
  } finally {
    rmSync(good, { recursive: true, force: true });
    rmSync(bad, { recursive: true, force: true });
  }
});

test('pack output parsing tolerates the duplicated JSON some npm versions print', () => {
  const document = JSON.stringify({ '@heluo/forge-sample': { files: [{ path: 'package.json', mode: 0o644 }] } });
  const expected = [{ path: 'package.json', mode: 0o644 }];
  assert.deepEqual(parsePackOutput(document), expected);
  assert.deepEqual(parsePackOutput(`${document}\n${document}`), expected);
  assert.deepEqual(parsePackOutput(JSON.stringify({ files: [{ path: 'src/index.mjs' }] })), [{ path: 'src/index.mjs' }]);
  assert.equal(parsePackOutput('npm notice\nnot json at all\n'), null);
});

test('parsePackOutput accepts both the object (npm 12) and array (npm 11) shapes', () => {
  const files = [{ path: 'src/index.mjs', size: 1, mode: 0o644 }];
  const npm12 = JSON.stringify({ 'pkg': { id: 'pkg@1.0.0', files } });
  const npm11 = JSON.stringify([{ id: 'pkg@1.0.0', files }]);
  assert.deepEqual(parsePackOutput(npm12), files);
  assert.deepEqual(parsePackOutput(npm11), files);
  // notices around the payload must not defeat the scan
  assert.deepEqual(parsePackOutput(`npm notice creating\n${npm11}\n`), files);
});

test('npmExecutable prefers the npm that ships with the running node', () => {
  const execPath = '/opt/node24/bin/node';
  assert.equal(npmExecutable(execPath, (path) => path === '/opt/node24/bin/npm'), '/opt/node24/bin/npm');
  assert.equal(npmExecutable(execPath, () => false), 'npm');
});
