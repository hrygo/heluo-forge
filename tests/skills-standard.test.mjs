import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkProjectSkillsMece, checkSkills, findUnroutedProjectSkills } from '../scripts/check-skills.mjs';
import { assembleEnterpriseSkills, loadClausePack } from '../packages/forge-engineering-bundle/src/skills.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

function tempRoot(t, prefix = 'forge-skills-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    assert.ok(root.startsWith(join(tmpdir(), prefix)));
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function put(root, path, value) {
  const target = join(root, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
}

function frontmatter(name, description = '演示技能') {
  return `---\nname: ${name}\ndescription: ${description}\n---\n`;
}

function writeSkill(root, { directory, name = directory, description = '演示技能', body = '# 演示技能\n\n正文。\n', raw = undefined }) {
  put(root, `.agents/skills/${directory}/SKILL.md`, raw ?? `${frontmatter(name, description)}${body}`);
}

test('the repository skill tree passes the standard', () => {
  const { errors, counts } = checkSkills(repoRoot);
  assert.deepEqual(errors, []);
  assert.ok(counts.skills >= 2, 'the enterprise clause and the release skill are both discovered');
});

test('a skill without frontmatter fails', (t) => {
  const root = tempRoot(t);
  writeSkill(root, { directory: 'plain-skill', raw: '# 纯正文\n' });
  const { errors } = checkSkills(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /missing YAML frontmatter/u);
});

test('a name that does not match its directory fails', (t) => {
  const root = tempRoot(t);
  writeSkill(root, { directory: 'demo-skill', name: 'other-skill' });
  const { errors } = checkSkills(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /does not match its directory/u);
});

test('an uppercase or underscored name fails', (t) => {
  for (const [index, name] of ['Demo-Skill', 'demo_skill'].entries()) {
    const root = tempRoot(t, `forge-skills-test-${index}-`);
    writeSkill(root, { directory: name });
    const { errors } = checkSkills(root);
    assert.equal(errors.length, 1, name);
    assert.match(errors[0], /lowercase kebab-case/u);
  }
});

test('a description over 1024 characters fails', (t) => {
  const root = tempRoot(t);
  writeSkill(root, { directory: 'long-skill', description: 'x'.repeat(1025) });
  const { errors } = checkSkills(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /above the 1024 limit/u);
});

test('a missing referenced path fails', (t) => {
  const root = tempRoot(t);
  writeSkill(root, {
    directory: 'linked-skill',
    body: '# 链接技能\n\n见 [参考](references/missing.md)。\n',
  });
  const { errors } = checkSkills(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /references\/missing\.md/u);
});

test('a valid minimal skill passes, including an existing reference, an anchor and a non-checked URL', (t) => {
  const root = tempRoot(t);
  writeSkill(root, {
    directory: 'valid-skill',
    body: '# 有效技能\n\n见 [参考](references/guide.md#用法) 与 [发布页](https://example.invalid/release) 以及 [锚点](#有效技能)。\n',
  });
  put(root, '.agents/skills/valid-skill/references/guide.md', '# 参考\n\n## 用法\n');
  const { errors, counts } = checkSkills(root);
  assert.deepEqual(errors, []);
  assert.equal(counts.skills, 1);
});

test('shared agent instructions reject personal paths and machine-only file links', (t) => {
  const root = tempRoot(t);
  put(root, 'AGENTS.md', '# 项目约定\n\n[手册](file:///tmp/personal-guide.md)\n[team](.agents/skills/team-skill/SKILL.md)\n');
  writeSkill(root, {
    directory: 'team-skill',
    body: '# 团队技能\n\n见 [手册](references/guide.md)。\n',
  });
  put(root, '.agents/skills/team-skill/references/guide.md', '# 手册\n\n见 [私有资料](/tmp/personal-guide.md)。\n');
  put(root, '.agents/skills/team-skill/agents/openai.yaml', 'interface:\n  default_prompt: "先读 ~/.codex/skills/user-only/SKILL.md"\n');
  const { errors } = checkSkills(root);
  assert.deepEqual(errors, [
    'AGENTS.md: file links must use repository-relative paths',
    '.agents/skills/team-skill/agents/openai.yaml: personal environment path in shared instructions',
    '.agents/skills/team-skill/references/guide.md: file links must use repository-relative paths',
  ]);
});

test('shared skills resolve links inside the repository on a fresh checkout', (t) => {
  const parent = tempRoot(t);
  const root = join(parent, 'repo');
  put(parent, 'external.md', '# External\n');
  put(root, 'docs/shared.md', '# 项目手册\n');
  writeSkill(root, {
    directory: 'team-skill',
    body: '# 团队技能\n\n[项目手册](../../../docs/shared.md)\n\n`$DSH_HOME/profiles/web`\n',
  });
  assert.deepEqual(checkSkills(root).errors, []);

  put(root, 'AGENTS.md', '# 项目约定\n\n[仓库外资料](../external.md)\n[team](.agents/skills/team-skill/SKILL.md)\n');
  assert.deepEqual(checkSkills(root).errors, ['AGENTS.md: file link points outside the repository']);
});

test('an anchor that matches no heading in the referenced document fails', (t) => {
  const root = tempRoot(t);
  writeSkill(root, {
    directory: 'anchored-skill',
    body: '# 锚点技能\n\n见 [参考](references/guide.md#缺失)。\n',
  });
  put(root, '.agents/skills/anchored-skill/references/guide.md', '# 参考\n');
  const { errors } = checkSkills(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /fragment "#缺失" matches no heading/u);
});

test('heading anchors skip suffixes already used by other headings', (t) => {
  const root = tempRoot(t);
  put(root, 'docs/headings.md', '# Foo\n\n## Foo\n\n## Foo 1\n\n## Foo 3\n\n## Foo\n\n## Foo\n');

  const links = [
    '[原始](docs/headings.md#foo)',
    '[重复](docs/headings.md#foo-1)',
    '[数字后缀](docs/headings.md#foo-1-1)',
    '[已占用后缀](docs/headings.md#foo-3)',
    '[再次重复](docs/headings.md#foo-2)',
    '[跳过已占用后缀](docs/headings.md#foo-4)',
  ].join('\n\n');
  put(root, 'AGENTS.md', `# 项目约定\n\n${links}\n`);
  assert.deepEqual(checkSkills(root).errors, []);

  put(root, 'AGENTS.md', '# 项目约定\n\n[不存在](docs/headings.md#foo-5)\n');
  assert.deepEqual(checkSkills(root).errors, [
    'AGENTS.md: fragment "#foo-5" matches no heading in "docs/headings.md"',
  ]);
});

test('a self anchor that matches no heading of the same document fails', (t) => {
  const root = tempRoot(t);
  writeSkill(root, {
    directory: 'self-anchor-skill',
    body: '# 锚点技能\n\n见 [锚点](#用途)。\n',
  });
  const { errors } = checkSkills(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /fragment "#用途" matches no heading/u);
});

test('a broken link inside a reference document fails', (t) => {
  const root = tempRoot(t);
  writeSkill(root, { directory: 'reference-skill', body: '# 参考技能\n' });
  put(root, '.agents/skills/reference-skill/references/guide.md', '# 参考\n\n见 [手册](../missing.md)。\n');
  const { errors } = checkSkills(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /\.\.\/missing\.md/u);
});

test('quoted frontmatter scalars are read like the clause loader', (t) => {
  const root = tempRoot(t);
  writeSkill(root, { directory: 'quoted-skill', name: '"quoted-skill"', description: '"带引号的描述"' });
  const { errors } = checkSkills(root);
  assert.deepEqual(errors, []);
});

test('duplicate names across roots and multiple H1 headings fail', (t) => {
  const root = tempRoot(t);
  writeSkill(root, { directory: 'demo-skill' });
  put(root, 'packages/demo/skills/demo-skill/SKILL.md', `${frontmatter('demo-skill')}# 另一个\n`);
  writeSkill(root, { directory: 'two-headings', body: '# 第一\n\n# 第二\n' });
  const { errors } = checkSkills(root);
  assert.ok(errors.some((error) => /duplicate skill name/u.test(error)));
  assert.ok(errors.some((error) => /exactly one H1/u.test(error)));
});

test('loadClausePack validates and strips frontmatter before registration', (t) => {
  const root = tempRoot(t);
  put(root, 'clauses.json', { version: 1, clauses: [{ id: 'demo', level: 'hard', body: 'demo-skill/SKILL.md' }] });
  put(root, 'demo-skill/SKILL.md', '---\nname: demo-skill\ndescription: 演示条款\n---\n# 演示标题\n\n正文。\n');
  const loaded = loadClausePack({ root });
  const clause = loaded.clauses[0];
  assert.equal(clause.body, '# 演示标题\n\n正文。\n');
  assert.doesNotMatch(clause.body, /---/u);
  assert.doesNotMatch(clause.body, /name:/u);
  const registrations = [];
  const assembled = assembleEnterpriseSkills(
    { skills: { register: (skill) => (registrations.push(skill), () => {}) } },
    { pack: loaded, systems: [] },
  );
  assert.deepEqual(assembled.registered.map((entry) => entry.name), ['enterprise-demo']);
  assert.equal(registrations[0].content, clause.body);
  assert.ok(registrations[0].content.startsWith('# 演示标题'));
});

test('loadClausePack refuses invalid frontmatter with a named error code', (t) => {
  const root = tempRoot(t);
  put(root, 'clauses.json', { version: 1, clauses: [{ id: 'demo', level: 'hard', body: 'demo-skill/SKILL.md' }] });
  const cases = [
    ['---\nname: demo-skill\n---\n# 缺少描述\n', /description/u],
    ['---\nname: other-skill\ndescription: 名称不符\n---\n# 名称不符\n', /does not match its directory/u],
    ['---\nname: demo-skill\ndescription: 未闭合\n', /not closed/u],
  ];
  for (const [text, expected] of cases) {
    put(root, 'demo-skill/SKILL.md', text);
    assert.throws(
      () => loadClausePack({ root }),
      (error) => error.code === 'ENTERPRISE_SKILL_FRONTMATTER_INVALID' && expected.test(error.message) && error.message.includes('"demo"'),
    );
  }
});

test('the enterprise issue-delivery pack still loads and registers under its skill name', () => {
  const registrations = [];
  const assembled = assembleEnterpriseSkills(
    { skills: { register: (skill) => (registrations.push(skill), () => {}) } },
    {
      root: join(repoRoot, 'packages/forge-engineering-bundle/skills'),
      systems: [{ name: 'teamflow' }, { name: 'gitee' }, { name: 'devops' }],
    },
  );
  assert.deepEqual(assembled.registered.map((entry) => entry.name), ['enterprise-issue-delivery']);
  assert.equal(registrations.length, 1);
  assert.ok(registrations[0].content.startsWith('# 单 Issue 可信待验收交付'));
  assert.doesNotMatch(registrations[0].content, /^---/u);
});

test('check-skills named exports and review-forge-pr FinOps routing link remain valid', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const { parseFrontmatter, PERSONAL_PATH, discoverPackageSkills } = await import('../scripts/check-skills.mjs');
  assert.equal(typeof parseFrontmatter, 'function');
  assert.ok(PERSONAL_PATH instanceof RegExp);
  const pkgSkills = discoverPackageSkills(repoRoot);
  assert.ok(pkgSkills.length >= 4);
  assert.ok(pkgSkills.every((p) => !p.includes('.agents/skills')));

  const reviewSkill = readFileSync(join(repoRoot, '.agents/skills/review-forge-pr/SKILL.md'), 'utf8');
  assert.match(reviewSkill, /resident-context-finops-conventions\.md/u);
  const resolvedTarget = resolve(join(repoRoot, '.agents/skills/review-forge-pr'), '../../../docs/engineering/resident-context-finops-conventions.md');
  assert.ok(existsSync(resolvedTarget), `missing routed conventions doc: ${resolvedTarget}`);
});

test('AGENTS.md, forge-ui README and project skills maintain bidirectional UI framework routing', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');

  const agentsMd = readFileSync(join(repoRoot, 'AGENTS.md'), 'utf8');
  for (const rel of [
    'docs/design/plugin-ui-framework.md',
    'docs/design/ui-design-guidelines.md',
    'packages/forge-ui/README.md',
    'scripts/lib/ui-registry.mjs',
  ]) {
    assert.ok(agentsMd.includes(`(${rel})`), `AGENTS.md missing link to ${rel}`);
    assert.ok(existsSync(resolve(repoRoot, rel)), `missing target referenced by AGENTS.md: ${rel}`);
  }

  const forgeUiReadme = readFileSync(join(repoRoot, 'packages/forge-ui/README.md'), 'utf8');
  assert.match(forgeUiReadme, /\(\.\.\/\.\.\/AGENTS\.md#32-专项规范深潜入口\)/u);
  assert.match(forgeUiReadme, /\(\.\.\/\.\.\/AGENTS\.md#5-dsh-插件高阶规范\)/u);

  const skillRequiredLinks = {
    'plan-forge-change': [
      '../../../docs/design/plugin-ui-framework.md',
      '../../../AGENTS.md#32-专项规范深潜入口',
    ],
    'add-forge-plugin': [
      '../../../docs/design/plugin-ui-framework.md',
      '../../../packages/forge-ui/README.md',
      '../../../scripts/lib/ui-registry.mjs',
      '../../../AGENTS.md#32-专项规范深潜入口',
    ],
    'implement-forge-integration': [
      '../../../docs/design/plugin-ui-framework.md',
      '../../../packages/forge-ui/README.md',
      '../../../scripts/lib/ui-registry.mjs',
      '../../../AGENTS.md#32-专项规范深潜入口',
    ],
    'review-forge-pr': [
      '../../../docs/design/plugin-ui-framework.md',
      '../../../docs/design/ui-design-guidelines.md',
      '../../../packages/forge-ui/README.md',
      '../../../scripts/lib/ui-registry.mjs',
    ],
  };
  for (const [skill, links] of Object.entries(skillRequiredLinks)) {
    const skillDir = join(repoRoot, '.agents/skills', skill);
    const content = readFileSync(join(skillDir, 'SKILL.md'), 'utf8');
    for (const rel of links) {
      assert.ok(content.includes(`(${rel})`), `${skill}/SKILL.md missing link to ${rel}`);
      const targetPath = rel.split('#')[0];
      assert.ok(existsSync(resolve(skillDir, targetPath)), `missing target referenced by ${skill}: ${rel}`);
    }
  }

  for (const skill of ['add-forge-plugin', 'review-forge-pr']) {
    const content = readFileSync(join(repoRoot, '.agents/skills', skill, 'SKILL.md'), 'utf8');
    assert.match(content, /P1–P13/u, `${skill}/SKILL.md must cover P1–P13`);
  }
});

test('parseFrontmatter keeps flat strictness by default and parses upstream YAML subset on demand', async () => {
  const { parseFrontmatter } = await import('../scripts/check-skills.mjs');
  const upstream = [
    '---',
    '# upstream comment',
    'name: egm-review',
    'license: Apache-2.0',
    'disable-model-invocation: true',
    'description: >-',
    '  Orchestrates the EGM Goldfish Review Protocol.',
    '  Executes five review phases with fresh-context reviewers.',
    'tags:',
    '  - ppt',
    '  - report',
    'metadata:',
    '  logo: assets/icon.svg',
    '  author:',
    '    name: demo',
    '---',
    '# /egm-review',
  ].join('\r\n');

  assert.ok(parseFrontmatter(upstream).error);
  assert.ok(parseFrontmatter('---\r\nname: flat\r\ndescription: crlf.\r\n---\r\n').error);
  assert.ok(parseFrontmatter('---\n# comment\nname: flat\ndescription: ok.\n---\n').error);
  assert.ok(parseFrontmatter('---\nname: flat\ndescription: ok.\ntags:\n  - a\n---\n').error);

  const parsed = parseFrontmatter(upstream, { allowBlockScalars: true });
  assert.equal(parsed.fields.get('name'), 'egm-review');
  assert.equal(
    parsed.fields.get('description'),
    'Orchestrates the EGM Goldfish Review Protocol. Executes five review phases with fresh-context reviewers.',
  );
  assert.equal(parsed.fields.get('metadata.logo'), 'assets/icon.svg');
  assert.equal(parsed.body, '# /egm-review');

  assert.ok(parseFrontmatter('---\nname: broken\ndescription: >-\nnot-indented\n---\n', { allowBlockScalars: true }).error);
  assert.ok(parseFrontmatter('# no frontmatter\n', { allowBlockScalars: true }).error);
  assert.ok(parseFrontmatter('---\nname: broken\ndescription: unclosed\n', { allowBlockScalars: true }).error);
});

test('checkSkills enforces AGENTS.md routing for every project skill including nested dirs', (t) => {
  assert.deepEqual(findUnroutedProjectSkills(repoRoot), []);

  const root = tempRoot(t, 'forge-skill-route-');
  put(root, 'AGENTS.md', [
    '# AGENTS',
    '',
    '### 3.1 项目技能路由',
    '',
    '[ok](.agents/skills/known-skill/SKILL.md)',
    '[anchored](./.agents/skills/anchored-skill/SKILL.md#section "title")',
    '```md',
    '[fenced](.agents/skills/fenced-skill/SKILL.md)',
    '```',
    '<!-- [commented](.agents/skills/commented-skill/SKILL.md) -->',
    '`[inline](.agents/skills/inline-skill/SKILL.md)`',
    '',
    '### 3.2 其他',
    '[elsewhere](.agents/skills/outside-section-skill/SKILL.md)',
    '',
  ].join('\n'));
  writeSkill(root, { directory: 'known-skill' });
  writeSkill(root, { directory: 'anchored-skill' });
  writeSkill(root, { directory: 'fenced-skill' });
  writeSkill(root, { directory: 'commented-skill' });
  writeSkill(root, { directory: 'inline-skill' });
  writeSkill(root, { directory: 'outside-section-skill' });
  writeSkill(root, { directory: 'group/nested-skill', name: 'nested-skill' });
  writeSkill(root, { directory: 'orphan-skill' });
  assert.deepEqual(findUnroutedProjectSkills(root), [
    '.agents/skills/commented-skill/SKILL.md',
    '.agents/skills/fenced-skill/SKILL.md',
    '.agents/skills/group/nested-skill/SKILL.md',
    '.agents/skills/inline-skill/SKILL.md',
    '.agents/skills/orphan-skill/SKILL.md',
    '.agents/skills/outside-section-skill/SKILL.md',
  ]);
  const { errors } = checkSkills(root);
  assert.ok(errors.some((e) => e.includes('orphan-skill/SKILL.md') && e.includes('not routed')));
  assert.ok(errors.some((e) => e.includes('group/nested-skill/SKILL.md') && e.includes('not routed')));
});

test('parseFrontmatter rejects unquoted ": " in scalar values while accepting quoted scalars and URLs', async () => {
  const { parseFrontmatter } = await import('../scripts/check-skills.mjs');
  const unquotedColon = '---\nname: demo\ndescription: 4-stage workflow: clarify scope\n---\n# Demo\n';
  assert.match(parseFrontmatter(unquotedColon).error ?? '', /unquoted ": "/u);
  assert.match(parseFrontmatter(unquotedColon, { allowBlockScalars: true }).error ?? '', /unquoted ": "/u);

  const quotedColon = '---\nname: demo\ndescription: "4-stage workflow: clarify scope"\n---\n# Demo\n';
  assert.equal(parseFrontmatter(quotedColon).error, undefined);
  assert.equal(parseFrontmatter(quotedColon).fields.get('description'), '4-stage workflow: clarify scope');

  const urlScalar = '---\nname: demo\ndescription: Check https://corp.example/docs for details.\n---\n# Demo\n';
  assert.equal(parseFrontmatter(urlScalar).error, undefined);
});

test('checkProjectSkillsMece validates the repository MECE skill suite and catches violations', (t) => {
  const repoResult = checkProjectSkillsMece(repoRoot);
  assert.deepEqual(repoResult.errors, []);
  assert.equal(repoResult.counts.projectSkills, 11);

  const root = tempRoot(t, 'forge-skill-mece-');
  put(root, 'AGENTS.md', [
    '# AGENTS',
    '',
    '### 3.1 项目技能路由',
    '',
    '[a](.agents/skills/good-skill/SKILL.md)',
    '[a-dup](.agents/skills/good-skill/SKILL.md)',
    '[b](.agents/skills/bad-desc/SKILL.md)',
    '[c](.agents/skills/no-openai/SKILL.md)',
    '[d](.agents/skills/bad-policy/SKILL.md)',
    '',
  ].join('\n'));
  writeSkill(root, { directory: 'good-skill', description: '用于演示任务；不用于其他场景。' });
  put(
    root,
    '.agents/skills/good-skill/agents/openai.yaml',
    'interface:\n  display_name: "好技能"\n  short_description: "演示用"\npolicy:\n  allow_implicit_invocation: true\n',
  );
  writeSkill(root, { directory: 'bad-desc', description: `${'长'.repeat(205)}` });
  put(
    root,
    '.agents/skills/bad-desc/agents/openai.yaml',
    'interface:\n  display_name: "超长"\n  short_description: "演示用"\npolicy:\n  allow_implicit_invocation: false\n',
  );
  writeSkill(root, { directory: 'no-openai', description: '用于演示任务；不用于其他场景。' });
  writeSkill(root, { directory: 'bad-policy', description: '用于演示任务；不用于其他场景。' });
  put(
    root,
    '.agents/skills/bad-policy/agents/openai.yaml',
    'interface:\n  display_name: "缺策略"\n  short_description: "演示用"\n',
  );

  const { errors } = checkProjectSkillsMece(root);
  assert.ok(errors.some((e) => e.includes('duplicate skill route ".agents/skills/good-skill/SKILL.md"')));
  assert.ok(errors.some((e) => e.includes('bad-desc/SKILL.md') && e.includes('above the 200 MECE limit')));
  assert.ok(errors.some((e) => e.includes('bad-desc/SKILL.md') && e.includes('explicit exclusion boundary')));
  assert.ok(errors.some((e) => e.includes('no-openai/SKILL.md') && e.includes('missing agents/openai.yaml')));
  assert.ok(errors.some((e) => e.includes('bad-policy/agents/openai.yaml') && e.includes('allow_implicit_invocation')));
});
