import test from 'node:test';
import assert from 'node:assert/strict';
import { fileIndex, catalogUpgradePreview } from '../lib/installation-records.js';
import { diffSkillMarkdown, diffText } from '../lib/text-diff.js';
import { uiLabel } from '../lib/ui-labels.js';
import { buildUpgradeConfirmDetail, parseUpgradeConfirmDetail, skillMdChangeSummary, splitRecommendedLabel, UPGRADE_CONFIRM_QUESTION_ID } from '../lib/upgrade-confirm.js';

const utf8 = text => new TextEncoder().encode(text);
const digest = bytes => fileIndex({ 'SKILL.md': bytes })[0].hash;
const change = (kind, path) => ({ kind, path });

/** 与对话工具相同的组装路径：真实 Diff 与资源变更经 catalogUpgradePreview，再由 buildUpgradeConfirmDetail 生成确认卡详情。 */
function confirmDetail({ localModified = false, fromVersion = '1.0.0', oldBody, newBody, fileChanges, skillMdDiff }) {
  const preview = catalogUpgradePreview(
    { fromId: 'nacos:' + 'a'.repeat(64), fromVersion, workspace: undefined, currentFiles: [{ path: 'SKILL.md', hash: digest(utf8(oldBody)) }], localSkillMd: oldBody === undefined ? undefined : utf8(oldBody), localModified, currentlyEnabled: true },
    { id: 'nacos:' + 'b'.repeat(64), version: '1.1.0', namespaceId: 'public', detail: { name: 'example-skill', digest: 'c'.repeat(64) }, files: { 'SKILL.md': utf8(newBody) }, fileDigests: [{ path: 'SKILL.md', hash: digest(utf8(newBody)) }] },
    'nacos-series:' + 'd'.repeat(64),
  );
  return buildUpgradeConfirmDetail({
    fromVersion, toVersion: '1.1.0', namespaceId: 'public', targetLabel: '全局技能（小原 Work DSH）', localModified,
    locations: { page: uiLabel('page'), discover: uiLabel('discover') },
    preview: { ...preview, fileChanges: fileChanges ?? preview.fileChanges, skillMdDiff: skillMdDiff ?? preview.skillMdDiff },
  });
}

test('对话升级确认卡详情：工具轴生成、客户端解析，摘要与 Diff 往返一致且标签不重复', () => {
  const detail = confirmDetail({
    localModified: true,
    oldBody: '---\nname: example-skill\n---\n\nOld step\nKeep\n',
    newBody: '---\nname: example-skill\n---\n\nNew step\nKeep\nAdded\n',
    fileChanges: [change('modified', 'SKILL.md'), change('added', 'references/guide.md')],
  });
  const parsed = parseUpgradeConfirmDetail(detail);
  assert.equal(parsed.hasDiffSection, true);
  assert.deepEqual(parsed.meta.map(row => row.label), ['当前版本', '目标位置', 'SKILL.md 变更', '资源文件变更']);
  assert.equal(parsed.meta[0].value, 'v1.0.0 → 目标版本：v1.1.0（命名空间：public）');
  assert.equal(parsed.meta[1].value, '全局技能（小原 Work DSH）');
  assert.equal(parsed.meta[2].value, '+2 / -1 行', 'SKILL.md 行只写增删行数，不再重复「SKILL.md 变更：」');
  assert.equal(parsed.meta[3].value, '新增 1 · 修改 1 · 删除 0');
  assert.equal(parsed.warningIsLocalModified, true);
  assert.match(parsed.warning, /^⚠ 检测到本地修改：批准后将覆盖当前本地修改/);
  // 上下文 3 行：改动前后各带一段原文，行号从第 2 行起。
  assert.deepEqual(parsed.diffLines.map(line => [line.kind, line.text]), [
    ['hunk', '@@ -2,5 +2,6 @@'],
    ['context', ' name: example-skill'],
    ['context', ' ---'],
    ['context', ' '],
    ['removed', '-Old step'],
    ['added', '+New step'],
    ['context', ' Keep'],
    ['added', '+Added'],
  ]);
  assert.deepEqual(parsed.fileChanges, [{ kind: 'modified', path: 'SKILL.md' }, { kind: 'added', path: 'references/guide.md' }]);
  assert.equal(skillMdChangeSummary(diffSkillMarkdown(utf8('a\nb\n'), utf8('a\nc\n'))), '+1 / -1 行');
});

test('对话升级确认卡详情：无本地修改时是普通说明；旧记录缺版本号、Diff 围栏与省略提示都能还原', () => {
  const safe = parseUpgradeConfirmDetail(confirmDetail({ oldBody: 'rule\n```\n', newBody: 'rule\n```\nadded\n' }));
  assert.equal(safe.warningIsLocalModified, false);
  assert.equal(safe.warning, '说明：升级采用备份替换，失败自动回滚原版本。');
  assert.ok(safe.diffLines.some(line => line.text === ' ```'), '正文里的三反引号作为上下文行保留，围栏自动加长');

  const legacy = parseUpgradeConfirmDetail(confirmDetail({ fromVersion: null, oldBody: 'a\n', newBody: 'b\n' }));
  assert.equal(legacy.meta[0].value, '旧版（未记录版本号） → 目标版本：v1.1.0（命名空间：public）');

  const long = confirmDetail({
    oldBody: Array.from({ length: 120 }, (_, i) => `old ${i}`).join('\n'),
    newBody: Array.from({ length: 120 }, (_, i) => `new ${i}`).join('\n'),
    fileChanges: Array.from({ length: 14 }, (_, i) => change('modified', `dir/file-${i}.txt`)),
  });
  const parsedLong = parseUpgradeConfirmDetail(long);
  assert.equal(parsedLong.diffLines.length, 80, '对话内最多展开 80 行');
  assert.equal(parsedLong.fileChanges.length, 12);
  // 240 行增删加 1 行块头，展示 80 行后其余 161 行省略。
  assert.deepEqual(parsedLong.diffNotices, [
    '…其余 161 行差异已省略，可在「技能管理」(Skills Manager) → 「发现技能」(Discover skills)查看完整 Diff。',
    '…另含 2 个文件',
  ]);
});

test('对话升级确认卡详情：超出对比上限或非文本时不报近似增删行数', () => {
  const tooLarge = { identical: false, addedLines: 0, removedLines: 0, contextLines: 0, hunks: [], truncated: true, omittedLines: 6002, fallbackReason: 'tooLarge' };
  const parsed = parseUpgradeConfirmDetail(confirmDetail({ skillMdDiff: tooLarge }));
  assert.equal(parsed.meta[2].value, '超出在线逐行对比上限，未统计增删行数');
  assert.deepEqual(parsed.diffLines, []);
  assert.equal(parsed.diffNotices[0], 'SKILL.md 超出在线逐行对比上限，无法逐行对比。');

  const binary = { identical: false, addedLines: 0, removedLines: 0, contextLines: 0, hunks: [], truncated: true, fallbackReason: 'binary' };
  assert.equal(parseUpgradeConfirmDetail(confirmDetail({ skillMdDiff: binary })).meta[2].value, '包含非 UTF-8 内容，无法逐行对比');
  assert.equal(skillMdChangeSummary({ ...binary, fallbackReason: 'tooManyChanges' }), '改动幅度较大，未统计增删行数');
  assert.equal(skillMdChangeSummary({ ...binary, fallbackReason: 'tooManyChanges', addedLines: 3001, removedLines: 3001 }), '改动幅度较大，未统计增删行数', '即便上游带了行数也不展示');

  // 本地缺 SKILL.md 时远端全文都是新增，行数是统计过的，照常展示并进入 Diff。
  const parsedMissing = parseUpgradeConfirmDetail(confirmDetail({ oldBody: undefined, newBody: 'a\nb\n' }));
  assert.equal(parsedMissing.meta[2].value, '本地副本缺少 SKILL.md，将写入远端 2 行');
  assert.deepEqual(parsedMissing.diffLines.map(line => line.text), ['@@ -0,0 +1,2 @@', '+a', '+b']);
});

test('行级 Diff 超出上限或编辑距离时不把文件行数当作增删行数', () => {
  const near = diffText('same\n'.repeat(3000) + 'x\n', 'same\n'.repeat(3000) + 'y\n', { maxLines: 1000 });
  assert.equal(near.fallbackReason, 'tooLarge');
  assert.deepEqual([near.addedLines, near.removedLines], [0, 0]);
  const rewritten = diffText(Array.from({ length: 40 }, (_, i) => `old-${i}`).join('\n'), Array.from({ length: 40 }, (_, i) => `new-${i}`).join('\n'), { maxEditDistance: 5 });
  assert.equal(rewritten.fallbackReason, 'tooManyChanges');
  assert.deepEqual([rewritten.addedLines, rewritten.removedLines], [0, 0]);
});

test('推荐后缀在比对与展示两侧按同一规则剥离，问题 ID 只有一处定义', () => {
  assert.deepEqual(splitRecommendedLabel('升级并保持启用（推荐）'), { text: '升级并保持启用', recommended: true });
  assert.deepEqual(splitRecommendedLabel('Keep enabled (Recommended)'), { text: 'Keep enabled', recommended: true });
  assert.deepEqual(splitRecommendedLabel('升级并安全停用'), { text: '升级并安全停用', recommended: false });
  assert.equal(UPGRADE_CONFIRM_QUESTION_ID, 'skills-manager-upgrade-enterprise');
});
