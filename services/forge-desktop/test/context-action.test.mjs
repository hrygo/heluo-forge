import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CONTEXT_ACTION_FLAG, hasContextActionFlag, parseContextAction, sameContextAction, stripTrailingSeparator, toPendingAction,
} from '../src/context-action.mjs';
import { until, toldOf, world } from './helpers/fake-electron.mjs';

test('parseContextAction accepts the one menu form every platform launches with', () => {
  assert.deepEqual(parseContextAction(['/apps/electron', CONTEXT_ACTION_FLAG, 'file', '/tmp/a.txt']), {
    action: 'file', paths: ['/tmp/a.txt'],
  });
  assert.deepEqual(parseContextAction([CONTEXT_ACTION_FLAG, 'folder', '/tmp/dir/']), {
    action: 'folder', paths: ['/tmp/dir'],
  });
  assert.deepEqual(parseContextAction([CONTEXT_ACTION_FLAG, 'file', '/tmp/a b.txt', '/tmp/c.txt']), {
    action: 'file', paths: ['/tmp/a b.txt', '/tmp/c.txt'],
  });
  assert.deepEqual(parseContextAction(['--other', `${CONTEXT_ACTION_FLAG}=folder`, '/tmp/dir', '--next']), {
    action: 'folder', paths: ['/tmp/dir'],
  });
  assert.deepEqual(parseContextAction([CONTEXT_ACTION_FLAG, 'file', '/tmp/a', '/tmp/b/', '/tmp/a']), {
    action: 'file', paths: ['/tmp/a', '/tmp/b'],
  });
  assert.equal(stripTrailingSeparator('/'), '/');
  assert.equal(stripTrailingSeparator('/tmp/dir///'), '/tmp/dir');
});

test('parseContextAction refuses malformed or partial actions whole', () => {
  for (const argv of [
    [],
    ['/apps/electron'],
    [CONTEXT_ACTION_FLAG],
    [CONTEXT_ACTION_FLAG, 'open', '/tmp/a'],
    [CONTEXT_ACTION_FLAG, 'file'],
    [CONTEXT_ACTION_FLAG, 'file', 'relative.txt'],
    [CONTEXT_ACTION_FLAG, 'folder', '/tmp/one', '/tmp/two'],
    [CONTEXT_ACTION_FLAG, 'file', '/tmp/a\u0000b'],
    [CONTEXT_ACTION_FLAG, 'file', '/tmp/a\nb'],
    [CONTEXT_ACTION_FLAG, 'file', `/tmp/${'x'.repeat(5000)}`],
    [CONTEXT_ACTION_FLAG, 'file', ...Array.from({ length: 17 }, (_, index) => `/tmp/${index}`)],
    [CONTEXT_ACTION_FLAG, 'file', 42],
  ]) {
    assert.equal(parseContextAction(argv), null, JSON.stringify(argv).slice(0, 120));
  }
  assert.equal(hasContextActionFlag(['app', CONTEXT_ACTION_FLAG, 'file']), true);
  assert.equal(hasContextActionFlag(['app', `${CONTEXT_ACTION_FLAG}=file`]), true);
  assert.equal(hasContextActionFlag(['app']), false);
});

test('pending action identity is by action and paths only', () => {
  const first = toPendingAction({ action: 'file', paths: ['/tmp/a'] }, 1);
  const second = toPendingAction({ action: 'file', paths: ['/tmp/a'] }, 2);
  assert.notEqual(first.id, second.id);
  assert.equal(sameContextAction(first, second), true);
  assert.equal(sameContextAction(first, { action: 'folder', paths: ['/tmp/a'] }), false);
  assert.equal(sameContextAction(first, { action: 'file', paths: ['/tmp/a', '/tmp/b'] }), false);
  assert.equal(Object.isFrozen(first.paths), true);
});

test('a cold launch queues its action and delivers it only after the workspace page loaded', async (t) => {
  const delivered = [];
  const fx = world(t, {
    argv: ['/apps/electron', CONTEXT_ACTION_FLAG, 'file', '/tmp/work/notes.md'],
    contextActionRetryDelayMs: 1,
    executeJavaScript: (expression) => {
      if (!expression.includes('__heluoDesktopAction')) return undefined;
      delivered.push(expression);
      return true;
    },
  });
  assert.deepEqual(await fx.shell.outcome, { started: true, origin: 'http://127.0.0.1:43210' });
  await until(() => toldOf(fx, 'context-action.delivered').length > 0, 'the action delivery');
  assert.equal(delivered.length >= 1, true);
  // Paths travel in the page payload only, never in the log.
  assert.match(delivered.at(-1), /"action":"file"/u);
  assert.match(delivered.at(-1), /"\/tmp\/work\/notes\.md"/u);
  assert.doesNotMatch(JSON.stringify(toldOf(fx, 'context-action.received')), /\/tmp\/work/u);
  assert.match(toldOf(fx, 'context-action.received').join('\n'), /"action":"file","count":1,"queued":true/u);
});

test('a warm action reaches the owner through second-instance, reveals the window and keeps one process', async (t) => {
  const accepted = [];
  const fx = world(t, {
    telemetry: { desktopAction: (...args) => accepted.push(args), record() {}, verified() {} },
    contextActionRetryDelayMs: 1,
    executeJavaScript: (expression) => (expression.includes('__heluoDesktopAction') ? true : undefined),
  });
  await fx.shell.outcome;
  const [window] = fx.windows;
  window.close();
  assert.equal(window.visible, false);
  fx.handlers['second-instance'][0]({}, ['/apps/electron', CONTEXT_ACTION_FLAG, 'folder', '/tmp/work/project']);
  await until(() => toldOf(fx, 'context-action.delivered').length > 0, 'the second-instance action');
  assert.deepEqual(accepted, [[]]);
  assert.equal(window.visible, true);
  assert.equal(fx.processes.length, 1);
  assert.match(toldOf(fx, 'context-action.received').join('\n'), /"action":"folder","count":1/u);
});

test('an invalid action is refused with a log entry and never reaches the page', async (t) => {
  let pageCalls = 0;
  const fx = world(t, {
    argv: ['/apps/electron', CONTEXT_ACTION_FLAG, 'file', 'relative/path.txt'],
    contextActionRetryDelayMs: 1,
    executeJavaScript: (expression) => {
      if (expression.includes('__heluoDesktopAction')) pageCalls += 1;
      return undefined;
    },
  });
  await fx.shell.outcome;
  assert.equal(toldOf(fx, 'context-action.rejected').length, 1);
  assert.match(toldOf(fx, 'context-action.rejected').join('\n'), /invalid-arguments/u);
  assert.equal(toldOf(fx, 'context-action.delivered').length, 0);
  // The window still opens for the broken launch.
  assert.equal(fx.windows.length, 1);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(pageCalls, 0);
});

test('rapid file actions from multiple launches merge into one deduplicated request capped at 16 paths', async (t) => {
  const delivered = [];
  const fx = world(t, {
    contextActionRetryDelayMs: 1,
    contextActionCoalesceMs: 25,
    executeJavaScript: (expression) => {
      if (!expression.includes('__heluoDesktopAction')) return undefined;
      delivered.push(expression);
      return true;
    },
  });
  await fx.shell.outcome;
  const paths = Array.from({ length: 19 }, (_, index) => `/tmp/work/file-${index}.md`);
  const launch = (path) => fx.handlers['second-instance'][0]({}, ['/apps/electron', CONTEXT_ACTION_FLAG, 'file', path]);
  for (const path of paths.slice(0, 17)) launch(path);
  launch(paths[0]);
  await until(() => toldOf(fx, 'context-action.delivered').length > 0, 'the merged file action');
  const calls = delivered.filter((expression) => expression.includes('__heluoDesktopAction'));
  assert.equal(calls.length, 1, 'one merged request reaches the page');
  const line = calls[0].split('\n').find((entry) => entry.includes('dispatch('));
  const payloadText = line.slice(line.indexOf('dispatch(') + 'dispatch('.length, line.lastIndexOf(') === true'));
  const payload = JSON.parse(payloadText);
  assert.equal(payload.action, 'file');
  assert.deepEqual(payload.paths, paths.slice(0, 16));
  assert.equal(new Set(payload.paths).size, 16);
  assert.match(toldOf(fx, 'context-action.delivered').join('\n'), /"action":"file","count":16/u);
});

test('a page that never accepts the action is told as undelivered after the bounded retry', async (t) => {
  const fx = world(t, {
    argv: ['/apps/electron', CONTEXT_ACTION_FLAG, 'file', '/tmp/a.txt'],
    contextActionRetryDelayMs: 1,
    contextActionMaxAttempts: 3,
    executeJavaScript: (expression) => (expression.includes('__heluoDesktopAction') ? false : undefined),
  });
  await fx.shell.outcome;
  await until(() => toldOf(fx, 'context-action.undelivered').length > 0, 'the timeout log line');
  assert.match(toldOf(fx, 'context-action.undelivered').join('\n'), /"action":"file","reason":"timeout"/u);
  assert.equal(toldOf(fx, 'context-action.delivered').length, 0);
});

test('parseContextAction survives Windows Chromium second-instance flag reordering and drive-root quote escaping', () => {
  assert.deepEqual(
    parseContextAction([
      'C:\\Program Files\\小原 Work\\小原 Work.exe',
      CONTEXT_ACTION_FLAG,
      '--allow-file-access-from-files',
      '--original-process-start-time=13350000000000000',
      'file',
      'C:\\Users\\alice\\Desktop\\report.pdf',
    ], { platform: 'win32' }),
    { action: 'file', paths: ['C:\\Users\\alice\\Desktop\\report.pdf'] },
  );
  assert.deepEqual(
    parseContextAction([
      'C:\\Program Files\\小原 Work\\小原 Work.exe',
      `${CONTEXT_ACTION_FLAG}=folder`,
      '--allow-file-access-from-files',
      'D:\\code\\project\\',
    ], { platform: 'win32' }),
    { action: 'folder', paths: ['D:\\code\\project'] },
  );
  // Windows Explorer expands `"%V"` on a drive root to `"C:\"`, which CommandLineToArgvW parses as `C:"`.
  assert.deepEqual(
    parseContextAction([
      'C:\\Program Files\\小原 Work\\小原 Work.exe',
      CONTEXT_ACTION_FLAG,
      '--allow-file-access-from-files',
      'folder',
      'C:"',
    ], { platform: 'win32' }),
    { action: 'folder', paths: ['C:\\'] },
  );
});

test('Windows warm second-instance prefers additionalData.argv and also falls back when Chromium reorders argv', async (t) => {
  const delivered = [];
  const fx = world(t, {
    electron: { platform: 'win32' },
    contextActionRetryDelayMs: 1,
    contextActionCoalesceMs: 5,
    executeJavaScript: (expression) => {
      if (!expression.includes('__heluoDesktopAction')) return undefined;
      delivered.push(expression);
      return true;
    },
  });
  await fx.shell.outcome;

  // Case 1: Chromium reordered argv without additionalData.
  fx.handlers['second-instance'][0]({}, [
    'C:\\Program Files\\小原 Work\\小原 Work.exe',
    CONTEXT_ACTION_FLAG,
    '--allow-file-access-from-files',
    '--original-process-start-time=13350000000000000',
    'file',
    'C:\\Users\\alice\\notes.md',
  ]);
  await until(() => delivered.length >= 1, 'reordered file action delivery');
  assert.match(delivered[0], /"action":"file"/u);
  assert.match(delivered[0], /C:\\\\Users\\\\alice\\\\notes\.md/u);

  // Case 2: Untouched argv passed via additionalData (preferred over mangled argv).
  fx.handlers['second-instance'][0](
    {},
    ['C:\\Program Files\\小原 Work\\小原 Work.exe', '--allow-file-access-from-files'],
    'C:\\Users\\alice',
    { argv: ['C:\\Program Files\\小原 Work\\小原 Work.exe', CONTEXT_ACTION_FLAG, 'folder', 'D:\\workspace\\demo'] },
  );
  await until(() => delivered.length >= 2, 'additionalData folder action delivery');
  assert.match(delivered[1], /"action":"folder"/u);
  assert.match(delivered[1], /D:\\\\workspace\\\\demo/u);
});
