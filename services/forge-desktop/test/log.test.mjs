/**
 * Tests of the shell's own log: one line per event in a file per day, what a
 * line never carries, how long files are kept, and what happens when the log
 * cannot be written.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_ROTATIONS,
  DEFAULT_RETAIN_DAYS,
  LOG_DIRECTORY_PARTS,
  LOG_LEVELS,
  captureProcessFailures,
  consoleLevel,
  createShellLog,
  isShellLogFileName,
  localStamp,
  shellLogDirectory,
  shellLogFileName,
  shellLogRotatedFileName,
  silentShellLog,
} from '../src/log.mjs';

const POSIX = process.platform !== 'win32';
/** A local time, so that the day of a file is the day the reader sees. */
const at = (text) => {
  const [year, month, day, hour = 0, minute = 0, second = 0, ms = 0] = text.split(/[-T:.]/u).map(Number);
  return new Date(year, month - 1, day, hour, minute, second, ms);
};
/** The offset every stamp of this machine ends with. */
const OFFSET = localStamp(new Date(0)).slice(23);
const LINE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3})([+-]\d{2}:\d{2}) (DEBUG|INFO |WARN |ERROR) ([A-Za-z0-9_.-]+)(?: (.*))?$/u;

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), 'forge-log-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

const lines = (path) => readFileSync(path, 'utf8').split('\n').filter((line) => line !== '');
/** What each line says, without the time it said it. */
const said = (path) => lines(path).map((line) => line.slice(29));

test('a line is the local time, the level, the event and its fields; levels below the threshold are not written', (t) => {
  const directory = join(temp(t), 'logs');
  let time = at('2026-12-04-09-30-05-123');
  const log = createShellLog({ directory, now: () => time });
  assert.equal(log.level, 'info');
  assert.equal(log.enabled, true);
  assert.equal(log.debug('runtime.detail', { hint: 'not kept at info' }), false);
  assert.equal(log.info('app.start', { version: '0.1.0', platform: 'darwin' }), true);
  time = at('2026-12-04-09-30-06-000');
  log.warn('update.check', { status: 'error' });
  log.error('app.failure', { code: 'START_TIMEOUT', message: 'the web profile did not announce its address within 60000 ms' });
  log.info('window.reveal');
  const written = lines(log.path());
  const expected = [
    `2026-12-04T09:30:05.123${OFFSET} INFO  app.start version=0.1.0 platform=darwin`,
    `2026-12-04T09:30:06.000${OFFSET} WARN  update.check status=error`,
    `2026-12-04T09:30:06.000${OFFSET} ERROR app.failure code=START_TIMEOUT message=the web profile did not announce its address within 60000 ms`,
    `2026-12-04T09:30:06.000${OFFSET} INFO  window.reveal`,
  ];
  assert.deepEqual(written, expected);
  // Every level is five columns wide, so the event starts in the same column on every line.
  for (const [line, wanted] of written.map((line, index) => [line, expected[index]])) {
    const match = LINE.exec(line);
    assert.ok(match, `a line is time, offset, level and event: ${line}`);
    assert.equal(`${match[1]}${match[2]}`, wanted.slice(0, 29));
  }

  const verbose = createShellLog({ directory, now: () => time, level: 'debug' });
  assert.equal(verbose.level, 'debug');
  assert.equal(verbose.debug('runtime.detail', { hint: 'kept at debug' }), true);
  assert.deepEqual(said(verbose.path()).at(-1), ' DEBUG runtime.detail hint=kept at debug');

  // A level that is not one of the levels is not a way to silence the log.
  const strict = createShellLog({ directory, now: () => time, level: 'verbose' });
  assert.equal(strict.level, 'info');
  assert.equal(strict.debug('runtime.detail'), false);
  assert.equal(strict.warn('update.check'), true);
  const quiet = createShellLog({ directory, now: () => time, level: 'error' });
  assert.equal(quiet.info('app.start'), false);
  assert.equal(quiet.error('app.failure', { code: 'X' }), true);
});

test('the file is the day of the clock, and a new day is a new file', (t) => {
  const userData = temp(t);
  const directory = shellLogDirectory(userData);
  assert.deepEqual([...LOG_DIRECTORY_PARTS], ['logs']);
  let time = at('2026-12-04-23-59-59-999');
  const log = createShellLog({ directory, now: () => time });
  log.info('app.start');
  assert.equal(log.path(), join(directory, 'shell-2026-12-04.log'));
  assert.equal(shellLogFileName(time), 'shell-2026-12-04.log');
  time = at('2026-12-05-00-00-00-000');
  log.info('app.quit');
  assert.equal(log.path(), join(directory, 'shell-2026-12-05.log'));
  assert.deepEqual(readdirSync(directory).sort(), ['shell-2026-12-04.log', 'shell-2026-12-05.log']);
  assert.deepEqual(said(join(directory, 'shell-2026-12-04.log')), [' INFO  app.start']);
  assert.deepEqual(said(join(directory, 'shell-2026-12-05.log')), [' INFO  app.quit']);
  if (POSIX) {
    assert.equal(statSync(join(directory, 'shell-2026-12-05.log')).mode & 0o777, 0o600, 'its owner reads it, nobody else');
    assert.equal(statSync(directory).mode & 0o777, 0o700);
  }
});

test('a line loses what it must never carry: the query of an address, the value of a token, a secret by its name, its other lines', (t) => {
  const directory = join(temp(t), 'logs');
  const log = createShellLog({ directory, now: () => at('2026-12-04-10-00-00-000') });
  log.info('iam.login', {
    target: 'http://127.0.0.1:30810/?token=process-token-7f3a9c#frag',
    note: `  line one\n\tline two  `,
    clientSecret: 'synthetic-client-secret-value',
    Authorization: 'Bearer synthetic-bearer',
    'api-key': 'synthetic-api-key',
    PASSWORD: 'synthetic-password',
    cookie: 'session=synthetic-session',
    'not a name!': 'kept, under a numbered field',
    code: 'IAM_UNREACHABLE',
    attempts: 2,
    empty: '',
    error: Object.assign(new Error('boom'), { code: 'E_FAIL' }),
    plain: new RangeError('out of range'),
    nested: { a: 1, list: ['x', 'y'] },
    unset: undefined,
  });
  // An event without fields ends its line there; an event that is not a name is still a line.
  log.warn('window.hide');
  log.error('an event with spaces', { 'token=': 'a key that is not a name is numbered before it is read as a secret' });
  const [line, bare, numbered] = lines(log.path());
  assert.equal(LINE.exec(line)[4], 'iam.login');
  const fields = LINE.exec(line)[5];
  assert.match(fields, /(?:^| )target=http:\/\/127\.0\.0\.1:30810\/\?… /u);
  assert.match(fields, / note=line one line two /u);
  for (const name of ['clientSecret', 'Authorization', 'api-key', 'PASSWORD', 'cookie']) {
    assert.match(fields, new RegExp(` ${name}=…(?: |$)`, 'u'), `${name} keeps its name and nothing else`);
  }
  assert.match(fields, / field7=kept, under a numbered field /u);
  assert.match(fields, / code=IAM_UNREACHABLE attempts=2 empty error=E_FAIL: boom plain=RangeError: out of range nested=\{"a":1,"list":\["x","y"\]\}$/u,
    'a name that is none of the secret words keeps its value; an empty value is its name alone');
  assert.doesNotMatch(line, /process-token-7f3a9c|frag|synthetic-|Bearer|line one\\n|unset/u);
  assert.deepEqual(said(log.path()).slice(1), [
    ' WARN  window.hide',
    ' ERROR event field0=a key that is not a name is numbered before it is read as a secret',
  ]);

  // A long value is cut to one bounded line, with the mark of having been cut, after what it would leak is removed.
  log.info('renderer.console', { text: `https://corp.example/a?x=1&token=secret-value ${'é'.repeat(3000)}` });
  const cut = lines(log.path()).at(-1);
  assert.equal(cut.length, 29 + 1 + 5 + 1 + 'renderer.console'.length + 1 + 'text='.length + 2000 + 1);
  assert.ok(cut.endsWith('…'), 'an ellipsis marks what was left out');
  assert.doesNotMatch(cut, /secret-value/u);
});

test('a log without a directory keeps nothing, and says so', () => {
  const log = silentShellLog();
  assert.equal(log.enabled, false);
  assert.equal(log.path(), null);
  assert.equal(log.info('app.start'), false);
  assert.equal(log.error('app.failure', { code: 'X' }), false);
  assert.deepEqual(log.prune(), []);
});

test('files of days before the kept ones are removed, and nothing else is', (t) => {
  const directory = join(temp(t), 'logs');
  mkdirSync(directory);
  const put = (name, content = 'old\n') => writeFileSync(join(directory, name), content);
  put('shell-2026-11-26.log', 'eight days before\n');
  put('shell-2026-11-27.log', 'seven days before\n');
  put('shell-2026-12-03.log');
  put('shell-2026-12-04.log');
  put('first-run.log', 'the first run\'s own log\n');
  put('shell-notes.txt');
  put('shell-2026-1-1.log');
  // A directory is never removed, whatever it is called.
  mkdirSync(join(directory, 'shell-2026-01-01.log'));
  const kept = ['first-run.log', 'shell-2026-1-1.log', 'shell-2026-11-27.log', 'shell-2026-12-03.log', 'shell-2026-12-04.log', 'shell-2026-01-01.log', 'shell-notes.txt'];

  const log = createShellLog({ directory, now: () => at('2026-12-04-10-00-00-000'), prune: false });
  assert.deepEqual(log.prune(), ['shell-2026-11-26.log']);
  assert.deepEqual(readdirSync(directory).sort(), kept.sort());
  assert.equal(readFileSync(join(directory, 'first-run.log'), 'utf8'), 'the first run\'s own log\n');
  assert.equal(readFileSync(join(directory, 'shell-2026-11-27.log'), 'utf8'), 'seven days before\n');
  assert.deepEqual(log.prune(), [], 'what was removed is not there to be removed again');

  // Creating a log removes the expired files itself.
  const fresh = join(temp(t), 'logs');
  mkdirSync(fresh);
  writeFileSync(join(fresh, 'shell-2025-01-01.log'), 'a year before\n');
  createShellLog({ directory: fresh, now: () => at('2026-12-04-10-00-00-000') });
  assert.deepEqual(readdirSync(fresh), []);

  // The span is the caller's: nothing before today, and a number that is not one keeps the default.
  const narrow = createShellLog({ directory, now: () => at('2026-12-04-10-00-00-000'), prune: false, retainDays: 0 });
  assert.deepEqual(narrow.prune().sort(), ['shell-2026-11-27.log', 'shell-2026-12-03.log']);
  // A number that is not one is no span: the default stands, so the day before yesterday stays and eight days ago goes.
  put('shell-2026-11-26.log');
  const nonsense = createShellLog({ directory, now: () => at('2026-12-04-10-00-00-000'), prune: false, retainDays: Number.NaN });
  assert.deepEqual(nonsense.prune(), ['shell-2026-11-26.log'], `${Number.NaN} is not a span: the default of ${DEFAULT_RETAIN_DAYS} days stands`);
  // A negative span is no span either: today is kept, and nothing before it.
  put('shell-2026-11-26.log');
  put('shell-2026-11-27.log');
  put('shell-2026-12-03.log');
  assert.deepEqual(
    createShellLog({ directory, now: () => at('2026-12-04-10-00-00-000'), prune: false, retainDays: -3 }).prune().sort(),
    ['shell-2026-11-26.log', 'shell-2026-11-27.log', 'shell-2026-12-03.log'],
  );
  assert.deepEqual(readdirSync(directory).sort(), ['first-run.log', 'shell-2026-01-01.log', 'shell-2026-1-1.log', 'shell-2026-12-04.log', 'shell-notes.txt'].sort());
});

test('a log that cannot be written does not throw, keeps saying so, and writes again once it can', (t) => {
  const root = temp(t);
  // A file where the directory should be: nothing can be made there.
  writeFileSync(join(root, 'logs'), 'not a directory\n');
  const log = createShellLog({ directory: join(root, 'logs'), now: () => at('2026-12-04-10-00-00-000'), echo: false });
  assert.equal(log.enabled, true);
  assert.equal(log.info('app.start'), false);
  assert.equal(log.error('app.failure', { code: 'X' }), false);
  assert.equal(readFileSync(join(root, 'logs'), 'utf8'), 'not a directory\n', 'what blocked the log is left as it was');
  rmSync(join(root, 'logs'));
  assert.equal(log.info('window.reveal'), true, 'the directory is made on the line that needs it');
  assert.deepEqual(said(log.path()), [' INFO  window.reveal']);

  // Removed while the app runs: the next line brings the log back.
  rmSync(join(root, 'logs'), { recursive: true });
  assert.equal(log.info('app.quit'), true);
  assert.deepEqual(said(log.path()), [' INFO  app.quit']);
});

test('echo receives every line as written, whether or not the file took it', (t) => {
  const root = temp(t);
  const echoed = [];
  const echo = (line) => echoed.push(line);
  const log = createShellLog({ directory: join(root, 'logs'), now: () => at('2026-12-04-10-00-00-000'), echo, level: 'debug' });
  log.debug('runtime.detail', { step: 1 });
  log.info('app.start');
  assert.deepEqual(echoed.map((line) => line.slice(29)), [' DEBUG runtime.detail step=1', ' INFO  app.start']);
  rmSync(join(root, 'logs'), { recursive: true });
  writeFileSync(join(root, 'logs'), 'not a directory\n');
  const failed = createShellLog({ directory: join(root, 'logs'), now: () => at('2026-12-04-10-00-00-000'), echo });
  assert.equal(failed.info('app.quit'), false);
  assert.deepEqual(echoed.map((line) => line.slice(29)), [' DEBUG runtime.detail step=1', ' INFO  app.start', ' INFO  app.quit']);
});

test('the local stamp carries the offset, so two machines\' logs read together are unambiguous', () => {
  const moment = new Date(Date.UTC(2026, 11, 4, 1, 2, 3, 4));
  const stamp = localStamp(moment);
  const offset = -moment.getTimezoneOffset();
  const total = Math.abs(offset);
  assert.equal(stamp.length, 29);
  assert.equal(stamp.slice(0, 23), new Date(moment.getTime() + offset * 60_000).toISOString().slice(0, 23), 'the clock of the machine');
  assert.equal(stamp.slice(23), `${offset < 0 ? '-' : '+'}${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`);
  assert.equal(OFFSET, stamp.slice(23));
});

test('an uncaught exception and an unhandled rejection are each one error entry; detached, they are not heard', () => {
  const entries = [];
  const log = { error: (...entry) => entries.push(entry) };
  const target = new EventEmitter();
  const detach = captureProcessFailures(log, { target });
  const failure = new TypeError('cannot read properties of undefined');
  target.emit('uncaughtException', failure);
  target.emit('unhandledRejection', { reason: 'a rejected value' });
  target.emit('unhandledRejection', 'a string');
  target.emit('uncaughtException', 'not an error');
  assert.deepEqual(entries.map(([event]) => event), [
    'process.uncaughtException', 'process.unhandledRejection', 'process.unhandledRejection', 'process.uncaughtException',
  ]);
  assert.equal(entries[0][1].message, failure.message);
  assert.equal(entries[0][1].stack, failure.stack);
  assert.deepEqual(entries[1][1], { message: '{"reason":"a rejected value"}' });
  assert.deepEqual(entries[2][1], { message: 'a string' });
  assert.deepEqual(entries[3][1], { message: 'not an error' });
  detach();
  assert.equal(target.listenerCount('uncaughtException'), 0);
  assert.equal(target.listenerCount('unhandledRejection'), 0);
  target.emit('uncaughtException', failure);
  assert.equal(entries.length, 4);
});

test('the level of a page\'s console message is read from the event or from the older positional number', () => {
  assert.equal(consoleLevel({ level: 'error' }), 'error');
  assert.equal(consoleLevel({ level: 'warning' }), 'warn');
  assert.equal(consoleLevel({ level: 'warn' }), 'warn');
  // What a page prints in the ordinary way is detail: none of it reaches a log at the default level.
  assert.equal(consoleLevel({ level: 'info' }), 'debug');
  assert.equal(consoleLevel({ level: 'debug' }), 'debug');
  assert.equal(consoleLevel({ level: 'verbose' }), 'debug');
  assert.equal(consoleLevel({ level: 'ERROR' }), 'error', 'the name is not case-sensitive');
  for (const [number, level] of [[0, 'debug'], [1, 'debug'], [2, 'warn'], [3, 'error']]) {
    assert.equal(consoleLevel({}, number), level);
  }
  assert.equal(consoleLevel(undefined, undefined), null);
  assert.equal(consoleLevel({ level: 'table' }), null, 'a level the log has no place for writes nothing');
  assert.equal(consoleLevel({}, 7), null);
  assert.equal(consoleLevel({}, 'no level'), null);
  assert.deepEqual([...LOG_LEVELS], ['debug', 'info', 'warn', 'error']);
});

/** The rotation step of one of this log's own names; a day's own file is step 0. */
const rotationOf = (name) => {
  const match = /^shell-\d{4}-\d{2}-\d{2}\.(\d{1,3})\.log$/u.exec(name);
  return match === null ? 0 : Number(match[1]);
};
/** This log's own files in `directory`, oldest first: by day, and within a day the oldest copy first. */
function chronological(directory) {
  return readdirSync(directory).filter(isShellLogFileName).sort((a, b) => {
    const byDay = a.slice(6, 16).localeCompare(b.slice(6, 16));
    return byDay !== 0 ? byDay : rotationOf(b) - rotationOf(a);
  });
}
/** What each line says, without the time it said it, over every file this log owns, oldest first. */
const saidAcross = (directory) => chronological(directory).flatMap((name) => said(join(directory, name)));

test('a shell that is never restarted still removes the expired days when it crosses midnight', (t) => {
  const directory = join(temp(t), 'logs');
  mkdirSync(directory);
  const put = (name) => writeFileSync(join(directory, name), 'old\n');
  put('shell-2026-11-20.log');
  put('shell-2026-11-28.log');
  put('shell-2026-12-03.log');
  put('first-run.log');
  put('shell-notes.txt');
  let time = at('2026-12-04-23-59-59-999');
  // Created on the 4th: the retention runs once, and the files of the kept days stay.
  const log = createShellLog({ directory, now: () => time });
  assert.deepEqual(readdirSync(directory).sort(), ['first-run.log', 'shell-2026-11-28.log', 'shell-2026-12-03.log', 'shell-notes.txt'].sort());
  log.info('app.start');
  // Two days pass while the app stays up; nothing is removed until a new day's file is opened.
  time = at('2026-12-06-00-00-00-000');
  assert.deepEqual(readdirSync(directory).sort(), ['first-run.log', 'shell-2026-11-28.log', 'shell-2026-12-03.log', 'shell-2026-12-04.log', 'shell-notes.txt'].sort());
  log.info('app.quit');
  assert.deepEqual(readdirSync(directory).sort(), ['first-run.log', 'shell-2026-12-03.log', 'shell-2026-12-04.log', 'shell-2026-12-06.log', 'shell-notes.txt'].sort(),
    'crossing midnight applies the retention again: what is older than the kept days goes');
  assert.equal(readFileSync(join(directory, 'first-run.log'), 'utf8'), 'old\n', 'another log\'s file is never touched');
  assert.equal(readFileSync(join(directory, 'shell-notes.txt'), 'utf8'), 'old\n');
  assert.deepEqual(said(join(directory, 'shell-2026-12-06.log')), [' INFO  app.quit']);

  // A log that was told not to prune does not prune on a new day either.
  const kept = join(temp(t), 'logs');
  mkdirSync(kept);
  writeFileSync(join(kept, 'shell-2025-01-01.log'), 'old\n');
  let quiet = at('2026-12-04-23-00-00-000');
  const silent = createShellLog({ directory: kept, now: () => quiet, prune: false });
  silent.info('app.start');
  quiet = at('2026-12-05-01-00-00-000');
  silent.info('app.quit');
  assert.deepEqual(readdirSync(kept).sort(), ['shell-2025-01-01.log', 'shell-2026-12-04.log', 'shell-2026-12-05.log']);
});

test('a day\'s file is rotated once it would pass maxFileBytes, keeping maxRotations copies of it and nothing else', (t) => {
  const directory = join(temp(t), 'logs');
  const time = at('2026-12-04-10-00-00-000');
  assert.equal(DEFAULT_MAX_FILE_BYTES, 10 * 1024 * 1024);
  assert.equal(DEFAULT_MAX_ROTATIONS, 3);
  const log = createShellLog({ directory, now: () => time, maxFileBytes: 200, maxRotations: 2 });
  const written = [];
  for (let index = 0; index < 12; index += 1) {
    log.info('event', { index });
    written.push(` INFO  event index=${index}`);
  }
  // No file of this log grew past the limit, and only the copies asked for exist.
  assert.deepEqual(chronological(directory), ['shell-2026-12-04.2.log', 'shell-2026-12-04.1.log', 'shell-2026-12-04.log']);
  for (const name of readdirSync(directory)) {
    assert.ok(statSync(join(directory, name)).size <= 200, `${name} stays within the limit`);
  }
  // What is kept is the newest end of what was written, in order, with the newest line in the day's own file.
  const kept = saidAcross(directory);
  assert.ok(kept.length > 0 && kept.length < written.length, 'the oldest lines were dropped');
  assert.deepEqual(kept, written.slice(-kept.length));
  assert.deepEqual(said(join(directory, 'shell-2026-12-04.log')).at(-1), written.at(-1));
  assert.ok(kept.join('\n').includes('index=11'), 'the last line written is kept');

  // A rotation touches only this log's own copies: a stranger's file beside them is left alone.
  const guarded = join(temp(t), 'logs');
  mkdirSync(guarded);
  writeFileSync(join(guarded, 'shell-2026-12-04.1.log.bak'), 'not ours\n');
  writeFileSync(join(guarded, 'first-run.log'), 'another log\n');
  const careful = createShellLog({ directory: guarded, now: () => time, maxFileBytes: 200, maxRotations: 1 });
  for (let index = 0; index < 12; index += 1) careful.info('event', { index });
  assert.deepEqual(readdirSync(guarded).sort(), ['first-run.log', 'shell-2026-12-04.1.log', 'shell-2026-12-04.1.log.bak', 'shell-2026-12-04.log'].sort());
  assert.equal(readFileSync(join(guarded, 'shell-2026-12-04.1.log.bak'), 'utf8'), 'not ours\n');
  assert.equal(readFileSync(join(guarded, 'first-run.log'), 'utf8'), 'another log\n');

  // No copies wanted: the file is truncated instead, and the line is still written.
  const truncated = join(temp(t), 'logs');
  const bare = createShellLog({ directory: truncated, now: () => time, maxFileBytes: 200, maxRotations: 0 });
  for (let index = 0; index < 12; index += 1) bare.info('event', { index });
  assert.deepEqual(readdirSync(truncated), ['shell-2026-12-04.log']);
  assert.deepEqual(said(join(truncated, 'shell-2026-12-04.log')), [' INFO  event index=11']);
  assert.ok(statSync(join(truncated, 'shell-2026-12-04.log')).size <= 200);
});

test('反向：轮转做不成时行照写，不把失败当成功，障碍解除后下一次写入立即轮转', (t) => {
  const directory = join(temp(t), 'logs');
  mkdirSync(directory);
  const blocked = join(directory, 'shell-2026-12-04.1.log');
  mkdirSync(blocked);
  const time = at('2026-12-04-10-00-00-000');
  const log = createShellLog({ directory, now: () => time, maxFileBytes: 200, maxRotations: 1 });
  for (let index = 0; index < 20; index += 1) assert.equal(log.info('event', { index }), true);
  const main = join(directory, 'shell-2026-12-04.log');
  assert.match(readFileSync(main, 'utf8'), /index=19\n$/u, 'every line still reaches the day\'s file');
  assert.ok(statSync(main).size > 200, 'the limit cannot be kept while the rotation target is blocked');
  rmSync(blocked, { recursive: true, force: true });
  assert.equal(log.info('event', { index: 20 }), true);
  const rotated = join(directory, 'shell-2026-12-04.1.log');
  assert.match(readFileSync(rotated, 'utf8'), /index=19\n$/u, 'the failed rotation was not counted as success');
  assert.match(readFileSync(main, 'utf8'), /index=20\n$/u);
  assert.ok(statSync(main).size <= 200);
});

test('the expired days take their rotated copies with them, and only this log\'s own names are removed', (t) => {
  const directory = join(temp(t), 'logs');
  mkdirSync(directory);
  const put = (name) => writeFileSync(join(directory, name), 'old\n');
  put('shell-2026-11-20.log');
  put('shell-2026-11-20.1.log');
  put('shell-2026-11-20.2.log');
  put('shell-2026-11-26.1.log');
  put('shell-2026-11-26.log');
  put('shell-2026-11-27.1.log');
  put('shell-2026-11-27.log');
  put('shell-2026-12-04.1.log');
  put('shell-2026-12-04.log');
  put('shell-2026-12-04.0.log');
  put('shell-2026-12-04.10x.log');
  put('shell-2026-12-04.log.1');
  put('first-run.1.log');
  put('shell-notes.txt');
  const log = createShellLog({ directory, now: () => at('2026-12-04-10-00-00-000'), prune: false });
  assert.deepEqual(log.prune().sort(), [
    'shell-2026-11-20.1.log', 'shell-2026-11-20.2.log', 'shell-2026-11-20.log',
    'shell-2026-11-26.1.log', 'shell-2026-11-26.log',
  ].sort());
  assert.deepEqual(readdirSync(directory).sort(), [
    'first-run.1.log', 'shell-2026-11-27.1.log', 'shell-2026-11-27.log', 'shell-2026-12-04.0.log', 'shell-2026-12-04.10x.log',
    'shell-2026-12-04.1.log', 'shell-2026-12-04.log', 'shell-2026-12-04.log.1', 'shell-notes.txt',
  ].sort());
});

test('a name is one of this log\'s own files only when it is a day\'s file or a rotated copy of one', () => {
  const day = at('2026-12-04-10-00-00-000');
  assert.equal(shellLogFileName(day), 'shell-2026-12-04.log');
  assert.equal(shellLogRotatedFileName(day, 1), 'shell-2026-12-04.1.log');
  for (const name of ['shell-2026-12-04.log', 'shell-2026-12-04.1.log', 'shell-2026-12-04.12.log', 'shell-2026-12-04.123.log']) {
    assert.equal(isShellLogFileName(name), true, name);
  }
  for (const name of [
    'shell-2026-1-1.log', 'shell-2026-12-04.0.log', 'shell-2026-12-04.1234.log', 'shell-2026-12-04.log.1', 'shell-2026-12-04.1.log.bak',
    'shell-2026-12-04.txt', 'first-run.log', 'first-run.1.log', 'shell-notes.txt', 'shell-2026-12-04.1.log/', '', undefined, null, 42,
  ]) {
    assert.equal(isShellLogFileName(name), false, String(name));
  }
});
