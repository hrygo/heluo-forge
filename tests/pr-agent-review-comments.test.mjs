import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReviewComments, getReviewCommentMarker, planReviewComments } from '../scripts/pr-agent-review-comments.mjs';

const head = 'a'.repeat(40);
const modified = {
  filename: 'src/modified.js',
  status: 'modified',
  patch: '@@ -10,4 +10,4 @@ function check()\n context before\n-old behavior\n+new behavior\n context after\n final context',
};

function finding(header, overrides = {}) {
  return {
    issue_header: header,
    issue_content: 'The input changes the behavior of the check.',
    relevant_file: modified.filename,
    start_line: 11,
    end_line: 11,
    ...overrides,
  };
}

function locations(comments) {
  return comments.map(({ path, line, side }) => ({ path, line, side }));
}

test('resolved thread suppression requires the same finding, coordinates and author evidence', () => {
  const changed = { ...modified, patch: '@@ -11,3 +11,3 @@\n-before\n+after\n kept\n-other\n+changed' };
  const issues = [
    finding('[P1] [RIGHT] Same title'),
    finding('[P1] [RIGHT] Same title', { issue_content: 'An unrelated timeout rejects the completed check.' }),
    finding('[P1] [LEFT] Independent removal'),
    finding('[P1] [RIGHT] A second changed row', { start_line: 13, end_line: 13 }),
  ];
  const options = { issues, files: [changed], head };
  const comments = buildReviewComments(options);
  assert.equal(comments.length, 4);
  const thread = { path: modified.filename, side: 'RIGHT', start: 11, end: 11, originalHead: head, originalLine: 11,
    marker: getReviewCommentMarker(comments[0].body), priority: 'P1',
    resolved: true, outdated: false, lastReply: 'Previously verified.' };
  assert.deepEqual(buildReviewComments({ ...options, threads: [thread] }), comments.slice(1));
  for (const override of [{ outdated: true }, { resolved: false }, { lastReply: '' },
    { path: 'different-file.js' }, { originalHead: 'c'.repeat(40) }, { priority: 'P2' },
    { originalLine: null }, { marker: undefined }]) {
    assert.deepEqual(buildReviewComments({ ...options, threads: [{ ...thread, ...override }] }), comments);
  }
});

test('delta findings select only matching new rows even when a full hunk includes earlier changes', () => {
  const full = { ...modified, patch: '@@ -11,3 +11,3 @@\n-before\n+after\n kept\n-other\n+changed' };
  const delta = { ...modified, patch: '@@ -11,3 +11,3 @@\n after\n kept\n-original\n+changed' };
  const issues = [finding('[P1] [RIGHT] Range includes an older row', { end_line: 13 }),
    finding('[P1] [LEFT] Previous-head coordinates', { end_line: 13 })];
  assert.deepEqual(locations(buildReviewComments({ issues, files: [full], head, deltaFiles: [delta] })),
    [{ path: modified.filename, line: 13, side: 'RIGHT' }]);
});

test('an incremental range may span full hunks when both patches change the anchor', () => {
  const full = { ...modified, patch: '@@ -11 +11 @@\n-old first\n+first\n@@ -20 +20 @@\n-old last\n+last' };
  const unchanged = Array(8).fill(' restored context');
  const delta = { ...modified, patch: [
    '@@ -11,10 +11,10 @@', '-earlier first', '+first', ...unchanged, '-earlier last', '+last',
  ].join('\n') };
  const noSharedRows = { ...modified, patch: [
    '@@ -11,10 +11,10 @@', ' first', '-earlier middle', '+restored middle', ...unchanged.slice(1), ' last',
  ].join('\n') };
  const issues = [finding('[P1] [RIGHT] Both ends break the check', { end_line: 20 })];
  const options = { issues, files: [full], head };

  assert.deepEqual(locations(buildReviewComments({ ...options, deltaFiles: [delta] })),
    [{ path: modified.filename, line: 11, side: 'RIGHT' }]);
  const conflictingFirst = { ...delta, patch: delta.patch.replace('+first', '+different first') };
  assert.deepEqual(locations(buildReviewComments({ ...options, deltaFiles: [conflictingFirst] })),
    [{ path: modified.filename, line: 20, side: 'RIGHT' }]);
  assert.deepEqual(buildReviewComments({ ...options, deltaFiles: [noSharedRows] }), []);
  assert.deepEqual(buildReviewComments({ ...options, deltaFiles: [full] }), []);
  assert.deepEqual(buildReviewComments(options), []);
});

test('a resolved left comment needs a matching known base as well as the same head', () => {
  const base = 'd'.repeat(40);
  const options = { issues: [finding('[P1] [LEFT] Old-side evidence')], files: [modified], head, base };
  const [comment] = buildReviewComments(options);
  const thread = { path: modified.filename, side: 'LEFT', start: 11, end: 11, originalHead: head, originalBase: base,
    originalLine: 11, marker: getReviewCommentMarker(comment.body),
    priority: 'P1', resolved: true, outdated: false, lastReply: 'Verified within this revision.' };
  assert.match(comment.body, /heluo-forge-pr-agent-comment-base:v1/u);
  assert.deepEqual(buildReviewComments({ ...options, threads: [thread] }), []);
  const nextBase = { ...options, base: 'e'.repeat(40) };
  assert.deepEqual(buildReviewComments({ ...nextBase, threads: [thread] }), buildReviewComments(nextBase));
});

test('anchors explicitly sided findings to different diff sides at the same line number', () => {
  const issues = [finding('[P1] [LEFT] Keep the previous behavior'), finding('[P2] [RIGHT] Check the new behavior')];

  assert.deepEqual(locations(buildReviewComments({ issues, files: [modified], head })), [
    { path: modified.filename, line: 11, side: 'LEFT' },
    { path: modified.filename, line: 11, side: 'RIGHT' },
  ]);
});

test('anchors a deletion in an ordinary modified file with no added lines', () => {
  const file = { ...modified, patch: '@@ -10,2 +10 @@\n context\n-deleted guard\n\\ No newline at end of file\n' };
  const issues = [finding('[P0] [LEFT] Keep the guard'), finding('[P0] [RIGHT] Wrong side')];

  assert.deepEqual(locations(buildReviewComments({ issues, files: [file], head })), [
    { path: modified.filename, line: 11, side: 'LEFT' },
  ]);
});

test('does not guess a side for an untagged modified-file finding even with only one changed side', () => {
  const deletionOnly = { ...modified, patch: '@@ -10,2 +10 @@\n context\n-deleted guard' };
  const issues = [finding('[P1] The side is missing')];

  for (const file of [modified, deletionOnly]) {
    assert.deepEqual(buildReviewComments({ issues, files: [file], head }), []);
  }
});

test('requires the same-side range to be present in one hunk and picks its first changed row', () => {
  const file = {
    ...modified,
    patch: '@@ -10,5 +10,5 @@\n context\n-old one\n+new one\n same\n-old two\n+new two\n tail\n@@ -17 +17 @@\n-before\n+after',
  };
  const issues = [
    finding('[P2] [RIGHT] Range includes context', { start_line: 10, end_line: 14 }),
    finding('[P2] [RIGHT] Context only', { start_line: 14, end_line: 14 }),
    finding('[P2] [RIGHT] Cross-hunk range', { end_line: 17 }),
    finding('[P2] [LEFT] Starts outside the hunk', { start_line: 9 }),
  ];

  assert.deepEqual(locations(buildReviewComments({ issues, files: [file], head })), [
    { path: modified.filename, line: 11, side: 'RIGHT' },
  ]);
});

test('counts only same-side rows and accepts long changed lines and blank additions', () => {
  const file = {
    ...modified,
    patch: `@@ -10,4 +10,3 @@\n context\n-one\n-two\n+${'x'.repeat(16_000)}\n-previous tail\n+\n\\ No newline at end of file`,
  };
  const issues = [
    finding('[P3] [RIGHT] Long line'),
    finding('[P3] [RIGHT] Blank line', { start_line: 12, end_line: 12 }),
    finding('[P3] [RIGHT] Old-side endpoint', { end_line: 13 }),
  ];

  assert.deepEqual(locations(buildReviewComments({ issues, files: [file], head })), [
    { path: modified.filename, line: 11, side: 'RIGHT' },
    { path: modified.filename, line: 12, side: 'RIGHT' },
  ]);
});

test('infers sides only for added, removed and previous rename paths', () => {
  const added = { filename: 'src/added.js', status: 'added', patch: '@@ -0,0 +1 @@\n+created' };
  const removed = { filename: 'src/removed.js', status: 'removed', patch: '@@ -1 +0,0 @@\n-deleted' };
  const renamed = { ...modified, filename: 'src/current.js', status: 'renamed', previous_filename: 'src/old.js' };
  const issues = [
    finding('[P3] Added file', { relevant_file: added.filename, start_line: 1, end_line: 1 }),
    finding('[P3] Removed file', { relevant_file: removed.filename, start_line: 1, end_line: 1 }),
    finding('[P1] Previous name', { relevant_file: renamed.previous_filename }),
    finding('[P2] Current name without side', { relevant_file: renamed.filename }),
    finding('[P2] [LEFT] Old line with current name', { relevant_file: renamed.filename }),
    finding('[P2] [RIGHT] New line with current name', { relevant_file: renamed.filename }),
    finding('[P2] [RIGHT] New line with previous name', { relevant_file: renamed.previous_filename }),
    finding('[P2] [LEFT] Added with wrong side', { relevant_file: added.filename, start_line: 1, end_line: 1 }),
    finding('[P2] [RIGHT] Removed with wrong side', { relevant_file: removed.filename, start_line: 1, end_line: 1 }),
  ];

  assert.deepEqual(locations(buildReviewComments({ issues, files: [added, removed, renamed], head })), [
    { path: added.filename, line: 1, side: 'RIGHT' },
    { path: removed.filename, line: 1, side: 'LEFT' },
    { path: renamed.filename, line: 11, side: 'LEFT' },
    { path: renamed.filename, line: 11, side: 'LEFT' },
    { path: renamed.filename, line: 11, side: 'RIGHT' },
  ]);
});

test('leaves reused rename paths without an explicit side in the summary', () => {
  const renamed = { ...modified, filename: 'src/current.js', status: 'renamed', previous_filename: 'src/old.js' };
  const added = {
    filename: 'src/old.js',
    status: 'added',
    patch: `@@ -0,0 +1,11 @@\n${Array(11).fill('+new').join('\n')}`,
  };
  const issues = [
    finding('[P2] Ambiguous reused name', { relevant_file: added.filename }),
    finding('[P2] [RIGHT] Explicit new file', { relevant_file: added.filename }),
    finding('[P2] [LEFT] Explicit previous name', { relevant_file: added.filename }),
  ];

  assert.deepEqual(locations(buildReviewComments({ issues, files: [added, renamed], head })), [
    { path: added.filename, line: 11, side: 'RIGHT' },
    { path: renamed.filename, line: 11, side: 'LEFT' },
  ]);
});

test('rejects unusable patches and malformed locations', () => {
  const issue = finding('[P1] [RIGHT] Check the new behavior');
  for (const patch of [undefined, 'Binary files differ', '@@ -10,4 +10,4 @@\n context\n-old\n+new']) {
    assert.deepEqual(buildReviewComments({ issues: [issue], files: [{ ...modified, patch }], head }), []);
  }

  const issues = [
    null,
    { ...issue, relevant_file: 'src/unmodified.js' },
    { ...issue, start_line: 0 },
    { ...issue, start_line: '11' },
    { ...issue, end_line: 10 },
    { ...issue, issue_header: '[P1] [LEFT] [RIGHT] Conflicting sides' },
    { ...issue, issue_header: '[P1] [RIGHT]' },
    { ...issue, issue_content: ' ' },
  ];
  assert.deepEqual(buildReviewComments({ issues, files: [modified], head }), []);
});

test('deduplicates exact comment markers and includes revision, location, heading and content', () => {
  const issue = finding('[P1] [RIGHT] Check the new behavior');
  const options = { issues: [issue, { ...issue }], files: [modified], head };
  const comments = buildReviewComments(options);
  assert.equal(comments.length, 1);
  assert.deepEqual(planReviewComments(options), { comments, duplicates: 1, unanchored: 0 });
  const [{ body }] = comments;
  const marker = getReviewCommentMarker(body);
  assert.match(marker, /^<!-- heluo-forge-pr-agent-comment:v1 [a-f0-9]{64} -->$/u);
  assert.match(body, /\[P1\] Check the new behavior\*\*\n\nThe input changes the behavior of the check\./u);
  assert.equal(getReviewCommentMarker(`${body}\n`), marker);
  assert.equal(getReviewCommentMarker(`${body}\nnot an end marker`), undefined);
  assert.equal(getReviewCommentMarker(`same line ${marker}`), undefined);
  assert.deepEqual(buildReviewComments(options), comments);

  const moved = { ...modified, filename: 'src/moved.js' };
  for (const variation of [
    { head: 'b'.repeat(40) },
    { issues: [{ ...issue, issue_header: '[P1] [LEFT] Check the new behavior' }] },
    { issues: [{ ...issue, issue_header: '[P1] [RIGHT] Different heading' }] },
    { issues: [{ ...issue, issue_content: 'Different content' }] },
    { issues: [{ ...issue, relevant_file: moved.filename }], files: [moved] },
    {
      issues: [{ ...issue, start_line: 21, end_line: 21 }],
      files: [{ ...modified, patch: modified.patch.replace('-10,4 +10,4', '-20,4 +20,4') }],
    },
  ]) {
    const [comment] = buildReviewComments({ ...options, ...variation });
    assert.notEqual(getReviewCommentMarker(comment.body), marker);
  }
});
